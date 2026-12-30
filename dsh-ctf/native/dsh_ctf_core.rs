//! Pure-Rust zero-dependency native core for @local/dsh-ctf (1.9.0-vanguard).
//!
//! Zero external crates (std-only + direct Win32 advapi32.dll FFI on Windows).
//! Eliminates reg.exe subprocess spawns, accelerates directory/file-tree scanning,
//! and computes FIPS 180-4 SHA-256 + 64-byte magic headers natively.

use std::collections::HashSet;
use std::env;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const VERSION: &str = "1.9.0-vanguard";

// ---------------- JSON helpers (zero external deps) ----------------

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn json_opt_str(v: &Option<String>) -> String {
    match v {
        Some(s) => json_escape(s),
        None => "null".to_string(),
    }
}

fn json_str_array(items: &[String]) -> String {
    let mut out = String::from("[");
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&json_escape(item));
    }
    out.push(']');
    out
}

/// Minimal JSON string-array parser (handles standard UTF-8 arrays with escaped chars).
fn parse_json_str_array(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '"' {
            i += 1;
            let mut buf = String::new();
            while i < chars.len() {
                match chars[i] {
                    '\\' if i + 1 < chars.len() => {
                        i += 1;
                        match chars[i] {
                            '"' => buf.push('"'),
                            '\\' => buf.push('\\'),
                            '/' => buf.push('/'),
                            'n' => buf.push('\n'),
                            'r' => buf.push('\r'),
                            't' => buf.push('\t'),
                            'b' => buf.push('\x08'),
                            'f' => buf.push('\x0c'),
                            'u' if i + 4 < chars.len() => {
                                let hex: String = chars[i + 1..=i + 4].iter().collect();
                                if let Ok(code) = u32::from_str_radix(&hex, 16) {
                                    if let Some(c) = char::from_u32(code) {
                                        buf.push(c);
                                    }
                                }
                                i += 4;
                            }
                            other => buf.push(other),
                        }
                    }
                    '"' => {
                        i += 1;
                        break;
                    }
                    other => buf.push(other),
                }
                i += 1;
            }
            if !buf.is_empty() {
                out.push(buf);
            }
        } else {
            i += 1;
        }
    }
    out
}

// ---------------- Time / ISO-8601 (pure std) ----------------

fn sys_time_ms(t: SystemTime) -> u64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn format_iso_utc(ms: u64) -> String {
    let secs = (ms / 1000) as i64;
    let millis = (ms % 1000) as u64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;

    // Howard Hinnant's civil_from_days
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        year, m, d, hh, mm, ss, millis
    )
}

// ---------------- Path helpers ----------------

fn strip_verbatim_prefix(p: PathBuf) -> String {
    let s = p.to_string_lossy().to_string();
    #[cfg(windows)]
    {
        if let Some(rest) = s.strip_prefix("\\\\?\\UNC\\") {
            return format!("\\\\{}", rest);
        }
        if let Some(rest) = s.strip_prefix("\\\\?\\") {
            return rest.to_string();
        }
    }
    s
}

fn real_dir_or_none(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = Path::new(trimmed);
    let meta = fs::metadata(p).ok()?;
    if !meta.is_dir() {
        return None;
    }
    fs::canonicalize(p).ok().map(strip_verbatim_prefix)
}

fn first_existing_file(cands: &[String]) -> Option<String> {
    for c in cands {
        let t = c.trim();
        if t.is_empty() {
            continue;
        }
        if let Ok(m) = fs::metadata(t) {
            if m.is_file() {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn find_in_path(cmd: &str) -> Option<String> {
    let path_var = env::var_os("PATH")?;
    #[cfg(windows)]
    let exts: &[&str] = &[".exe", ".cmd", ".bat", ""];
    #[cfg(not(windows))]
    let exts: &[&str] = &[""];

    for dir in env::split_paths(&path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for ext in exts {
            let candidate = dir.join(format!("{}{}", cmd, ext));
            if let Ok(m) = fs::metadata(&candidate) {
                if m.is_file() {
                    return Some(candidate.to_string_lossy().to_string());
                }
            }
        }
    }
    None
}

// ---------------- Win32 Registry FFI (0 reg.exe spawns) ----------------

#[cfg(windows)]
mod winreg {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    type HKEY = isize;
    type LONG = i32;
    type DWORD = u32;
    type LPWSTR = *mut u16;
    type LPCWSTR = *const u16;

    const HKEY_CLASSES_ROOT: HKEY = 0x8000_0000u32 as i32 as isize;
    const KEY_READ: DWORD = 0x20019;
    const ERROR_SUCCESS: LONG = 0;
    const REG_SZ: DWORD = 1;
    const REG_EXPAND_SZ: DWORD = 2;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hKey: HKEY,
            lpSubKey: LPCWSTR,
            ulOptions: DWORD,
            samDesired: DWORD,
            phkResult: *mut HKEY,
        ) -> LONG;
        fn RegQueryValueExW(
            hKey: HKEY,
            lpValueName: LPCWSTR,
            lpReserved: *mut DWORD,
            lpType: *mut DWORD,
            lpData: *mut u8,
            lpcbData: *mut DWORD,
        ) -> LONG;
        fn RegCloseKey(hKey: HKEY) -> LONG;
    }

    pub fn query_hkcr_default_command(proto: &str) -> (bool, Option<String>) {
        let subkey_str = format!("{}\\shell\\open\\command", proto);
        let subkey: Vec<u16> = OsStr::new(&subkey_str)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut hkey: HKEY = 0;
        let rc = unsafe { RegOpenKeyExW(HKEY_CLASSES_ROOT, subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
        if rc != ERROR_SUCCESS || hkey == 0 {
            return (false, None);
        }
        let mut val_type: DWORD = 0;
        let mut size: DWORD = 0;
        let rc_size = unsafe {
            RegQueryValueExW(hkey, ptr::null(), ptr::null_mut(), &mut val_type, ptr::null_mut(), &mut size)
        };
        if rc_size != ERROR_SUCCESS || size == 0 || size > 16_384 || (val_type != REG_SZ && val_type != REG_EXPAND_SZ) {
            unsafe { RegCloseKey(hkey) };
            return (rc_size == ERROR_SUCCESS, None);
        }
        let mut buf = vec![0u8; size as usize];
        let mut actual = size;
        let rc_val = unsafe {
            RegQueryValueExW(hkey, ptr::null(), ptr::null_mut(), &mut val_type, buf.as_mut_ptr(), &mut actual)
        };
        unsafe { RegCloseKey(hkey) };
        if rc_val != ERROR_SUCCESS {
            return (true, None);
        }
        let u16_len = (actual as usize) / 2;
        let words: Vec<u16> = buf[..u16_len * 2]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        let text = String::from_utf16_lossy(&words)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        let exe = extract_exe_path(&text);
        (true, exe)
    }

    fn extract_exe_path(cmd: &str) -> Option<String> {
        let s = cmd.trim();
        if let Some(rest) = s.strip_prefix('"') {
            if let Some(end) = rest.find('"') {
                let cand = rest[..end].trim();
                if cand.to_ascii_lowercase().ends_with(".exe") {
                    return Some(cand.to_string());
                }
            }
        }
        let lower = s.to_ascii_lowercase();
        if let Some(idx) = lower.find(".exe") {
            let candidate = s[..idx + 4].trim();
            if candidate.len() >= 6 && candidate.as_bytes().get(1) == Some(&b':') {
                return Some(candidate.to_string());
            }
        }
        let _ = 0 as LPWSTR;
        None
    }
}

#[cfg(not(windows))]
mod winreg {
    pub fn query_hkcr_default_command(_proto: &str) -> (bool, Option<String>) {
        (false, None)
    }
}

// ---------------- FIPS 180-4 SHA-256 (zero external deps) ----------------

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

struct Sha256 {
    h: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Sha256 {
    fn new() -> Self {
        Self {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    fn compress(h: &mut [u32; 8], block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = *h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K256[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    fn update(&mut self, mut data: &[u8]) {
        self.total_len += data.len() as u64;
        if self.buf_len > 0 {
            let take = data.len().min(64 - self.buf_len);
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                Self::compress(&mut self.h, &self.buf);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let block: &[u8; 64] = data[..64].try_into().unwrap();
            Self::compress(&mut self.h, block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    fn finalize_hex(mut self) -> String {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            Self::compress(&mut self.h, &self.buf);
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        Self::compress(&mut self.h, &self.buf);
        let mut out = String::with_capacity(64);
        for word in &self.h {
            out.push_str(&format!("{:08x}", word));
        }
        out
    }
}

// ---------------- Subcommands ----------------

fn cmd_version() {
    let arch = format!("{}-{}", env::consts::ARCH, env::consts::OS);
    println!(
        "{{\"ok\":true,\"engine\":\"rust-native\",\"version\":{},\"arch\":{}}}",
        json_escape(VERSION),
        json_escape(&arch)
    );
}

struct ClientSpec<'a> {
    provider: &'a str,
    label: &'a str,
    protos: &'a [&'a str],
    env_exe: Option<String>,
    sibling_exe: &'a str,
    fallbacks: Vec<String>,
}

fn cmd_detect_cloud(args: &[String]) {
    let mut custom_dirs: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--custom-dir" && i + 1 < args.len() {
            custom_dirs.push(args[i + 1].clone());
            i += 2;
        } else {
            i += 1;
        }
    }

    let app_data = env::var("APPDATA").unwrap_or_default();
    let local_app_data = env::var("LOCALAPPDATA").unwrap_or_default();
    let home = env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .unwrap_or_default();

    let mut baidu_fb = vec![
        "E:\\百度网盘\\BaiduNetdisk\\BaiduNetdisk.exe".to_string(),
        "D:\\BaiduNetdisk\\BaiduNetdisk.exe".to_string(),
        "C:\\Program Files\\Baidu\\BaiduNetdisk\\BaiduNetdisk.exe".to_string(),
        "C:\\Program Files (x86)\\Baidu\\BaiduNetdisk\\BaiduNetdisk.exe".to_string(),
    ];
    if !app_data.is_empty() {
        baidu_fb.push(format!("{}\\baidu\\BaiduNetdisk\\BaiduNetdisk.exe", app_data));
    }

    let mut quark_fb = vec![
        "D:\\QuarkCloudDrive\\quark_cloud_drive.exe".to_string(),
        "E:\\QuarkCloudDrive\\quark_cloud_drive.exe".to_string(),
        "C:\\Program Files\\QuarkCloudDrive\\quark_cloud_drive.exe".to_string(),
    ];
    if !local_app_data.is_empty() {
        quark_fb.push(format!("{}\\Programs\\QuarkCloudDrive\\quark_cloud_drive.exe", local_app_data));
    }

    let mut ali_fb = vec![
        "D:\\阿里云盘\\aDrive\\aDrive.exe".to_string(),
        "E:\\阿里云盘\\aDrive\\aDrive.exe".to_string(),
    ];
    if !local_app_data.is_empty() {
        ali_fb.push(format!("{}\\Programs\\aDrive\\aDrive.exe", local_app_data));
    }

    let mut pan123_fb = vec!["D:\\123pan\\123pan.exe".to_string()];
    if !local_app_data.is_empty() {
        pan123_fb.push(format!("{}\\Programs\\123pan\\123pan.exe", local_app_data));
    }

    let mut od_fb = vec!["C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe".to_string()];
    if !local_app_data.is_empty() {
        od_fb.push(format!("{}\\Microsoft\\OneDrive\\OneDrive.exe", local_app_data));
    }

    let specs = vec![
        ClientSpec {
            provider: "baidu",
            label: "百度网盘",
            protos: &["baiduyunguanjia", "bdnetdisk"],
            env_exe: env::var("DSH_BAIDU_NETDISK_EXE").ok().filter(|s| !s.is_empty()),
            sibling_exe: "BaiduNetdisk.exe",
            fallbacks: baidu_fb,
        },
        ClientSpec {
            provider: "quark",
            label: "夸克网盘",
            protos: &["quarkclouddrive", "quark"],
            env_exe: None,
            sibling_exe: "quark_cloud_drive.exe",
            fallbacks: quark_fb,
        },
        ClientSpec {
            provider: "alipan",
            label: "阿里云盘",
            protos: &["smartdrive", "aliyundrive", "alipan"],
            env_exe: None,
            sibling_exe: "aDrive.exe",
            fallbacks: ali_fb,
        },
        ClientSpec {
            provider: "123pan",
            label: "123云盘",
            protos: &["pan123"],
            env_exe: None,
            sibling_exe: "123pan.exe",
            fallbacks: pan123_fb,
        },
        ClientSpec {
            provider: "onedrive",
            label: "OneDrive",
            protos: &["odopen"],
            env_exe: None,
            sibling_exe: "OneDrive.exe",
            fallbacks: od_fb,
        },
    ];

    let mut clients_json = String::from("{");
    let mut installed_json = String::from("[");
    let mut installed_count = 0usize;
    let mut bd_installed = false;
    let mut bd_exe: Option<String> = None;
    let mut bd_proto = false;

    for (idx, spec) in specs.iter().enumerate() {
        let mut registered = false;
        let mut cands: Vec<String> = Vec::new();
        if let Some(ref ee) = spec.env_exe {
            cands.push(ee.clone());
        }
        for pr in spec.protos {
            let (reg, exe_opt) = winreg::query_hkcr_default_command(pr);
            if reg {
                registered = true;
            }
            if let Some(exe) = exe_opt {
                if let Some(parent) = Path::new(&exe).parent() {
                    cands.push(parent.join(spec.sibling_exe).to_string_lossy().to_string());
                }
                cands.push(exe);
            }
        }
        cands.extend(spec.fallbacks.iter().cloned());
        let exe_path = first_existing_file(&cands);
        let installed = exe_path.is_some() || registered;
        let obj = format!(
            "{{\"provider\":{},\"label\":{},\"installed\":{},\"exePath\":{},\"protocolRegistered\":{}}}",
            json_escape(spec.provider),
            json_escape(spec.label),
            if installed { "true" } else { "false" },
            json_opt_str(&exe_path),
            if registered { "true" } else { "false" },
        );
        if idx > 0 {
            clients_json.push(',');
        }
        clients_json.push_str(&json_escape(spec.provider));
        clients_json.push(':');
        clients_json.push_str(&obj);
        if installed {
            if installed_count > 0 {
                installed_json.push(',');
            }
            installed_json.push_str(&obj);
            installed_count += 1;
        }
        if spec.provider == "baidu" {
            bd_installed = installed;
            bd_exe = exe_path;
            bd_proto = registered;
        }
    }
    clients_json.push('}');
    installed_json.push(']');

    let mut seen: HashSet<String> = HashSet::new();
    let mut all_dirs: Vec<String> = Vec::new();
    let mut norm_custom: Vec<String> = Vec::new();
    let mut push_dir = |d: &str, is_custom: bool| {
        if let Some(real) = real_dir_or_none(d) {
            #[cfg(windows)]
            let key = real.to_lowercase();
            #[cfg(not(windows))]
            let key = real.clone();
            if seen.insert(key) {
                all_dirs.push(real.clone());
                if is_custom {
                    norm_custom.push(real);
                }
            }
        }
    };

    for d in &custom_dirs {
        push_dir(d, true);
    }

    #[cfg(windows)]
    {
        let mut defaults = vec![
            "E:\\BaiduNetdiskDownload".to_string(),
            "D:\\BaiduNetdiskDownload".to_string(),
            "C:\\BaiduNetdiskDownload".to_string(),
            "D:\\夸克下载".to_string(),
            "E:\\夸克下载".to_string(),
            "D:\\QuarkCloudDriveDownload".to_string(),
            "E:\\QuarkCloudDriveDownload".to_string(),
            "D:\\aDriveDownload".to_string(),
            "E:\\aDriveDownload".to_string(),
            "D:\\AliyunDriveDownload".to_string(),
            "E:\\AliyunDriveDownload".to_string(),
            "D:\\123panDownload".to_string(),
            "E:\\123panDownload".to_string(),
            "E:\\迅雷下载".to_string(),
            "D:\\迅雷下载".to_string(),
        ];
        if !home.is_empty() {
            defaults.push(format!("{}\\Downloads\\BaiduNetdiskDownload", home));
            defaults.push(format!("{}\\Downloads", home));
        }
        for d in &defaults {
            push_dir(d, false);
        }
        for drive in &["C:\\", "D:\\", "E:\\"] {
            if let Ok(rd) = fs::read_dir(drive) {
                for entry in rd.flatten() {
                    if let Ok(ft) = entry.file_type() {
                        if !ft.is_dir() {
                            continue;
                        }
                    } else {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().to_string();
                    let nl = name.to_lowercase();
                    if name.contains("火狐下载")
                        || name.contains("浏览器下载")
                        || nl.contains("chromedownload")
                        || nl.contains("edgedownload")
                        || nl.contains("quarkdownload")
                    {
                        push_dir(&entry.path().to_string_lossy(), false);
                    }
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        if !home.is_empty() {
            push_dir(&format!("{}/Downloads", home), false);
        }
    }

    let cli_tool = find_in_path("BaiduPCS-Go")
        .or_else(|| find_in_path("baidupcs-go"))
        .or_else(|| find_in_path("bypy"));
    let primary = all_dirs.first().cloned();

    println!(
        "{{\"ok\":true,\"engine\":\"rust-native\",\"installed\":{},\"exePath\":{},\"protocolRegistered\":{},\"clients\":{},\"installedClients\":{},\"downloadDirs\":{},\"customDirs\":{},\"primaryDownloadDir\":{},\"cliTool\":{}}}",
        if bd_installed { "true" } else { "false" },
        json_opt_str(&bd_exe),
        if bd_proto { "true" } else { "false" },
        clients_json,
        installed_json,
        json_str_array(&all_dirs),
        json_str_array(&norm_custom),
        json_opt_str(&primary),
        json_opt_str(&cli_tool),
    );
}

fn is_incomplete_name(name: &str) -> bool {
    if name.is_empty() || name.starts_with('.') {
        return true;
    }
    let lower = name.to_lowercase();
    const EXTS: &[&str] = &[
        ".downloading",
        ".baiduyun.p.downloading",
        ".baiduyun.uploading.cfg",
        ".xltd",
        ".xltd.cfg",
        ".quarktmp",
        ".crdownload",
        ".part",
        ".tmp",
        ".aria2",
        ".utpart",
        ".bc!",
        ".!qb",
        ".fdmdownload",
        ".td",
        ".td.cfg",
        ".opdownload",
    ];
    EXTS.iter().any(|ext| lower.ends_with(ext))
}

fn folder_stats_bounded(dir: &Path, depth: u8) -> (u64, bool, usize) {
    if depth > 2 {
        return (0, false, 0);
    }
    let mut size: u64 = 0;
    let mut has_incomplete = false;
    let mut file_count: usize = 0;
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return (0, false, 0),
    };
    for entry in rd.flatten().take(120) {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_incomplete_name(&name) {
            if !name.starts_with('.') {
                has_incomplete = true;
            }
            continue;
        }
        let path = entry.path();
        let meta = match fs::metadata(&path) {
            Ok(m) => m,
            Err(_) => continue,
        };
        if meta.is_dir() {
            if name == "node_modules" || name == "__pycache__" {
                continue;
            }
            let (ss, hi, fc) = folder_stats_bounded(&path, depth + 1);
            size += ss;
            file_count += fc;
            if hi {
                has_incomplete = true;
            }
        } else if meta.is_file() {
            size += meta.len();
            file_count += 1;
        }
    }
    (size, has_incomplete, file_count)
}

fn title_matches(name: &str, title: &str) -> bool {
    let t = title.trim().to_lowercase();
    if t.is_empty() {
        return false;
    }
    let n = name.to_lowercase();
    if n.contains(&t) {
        return true;
    }
    t.split(|c: char| c.is_whitespace() || matches!(c, '_' | '-' | '/' | ':' | '·' | '(' | ')' | '[' | ']'))
        .filter(|tok| tok.chars().count() >= 2)
        .any(|tok| n.contains(tok))
}

struct ScanItem {
    name: String,
    path: String,
    dir_root: String,
    is_dir: bool,
    file_count: usize,
    size: u64,
    mtime_ms: u64,
    matches_title: bool,
}

fn cmd_scan_downloads(args: &[String]) {
    let mut dirs_json = String::from("[]");
    let mut title = String::new();
    let mut limit: usize = 30;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--dirs-json" if i + 1 < args.len() => {
                dirs_json = args[i + 1].clone();
                i += 2;
            }
            "--title" if i + 1 < args.len() => {
                title = args[i + 1].clone();
                i += 2;
            }
            "--limit" if i + 1 < args.len() => {
                limit = args[i + 1].parse().unwrap_or(30).clamp(1, 200);
                i += 2;
            }
            _ => i += 1,
        }
    }
    let dirs = parse_json_str_array(&dirs_json);
    let mut items: Vec<ScanItem> = Vec::new();
    for dir in &dirs {
        let real_root = match real_dir_or_none(dir) {
            Some(r) => r,
            None => continue,
        };
        let rd = match fs::read_dir(&real_root) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_incomplete_name(&name) {
                continue;
            }
            let full = entry.path();
            let meta = match fs::metadata(&full) {
                Ok(m) => m,
                Err(_) => continue,
            };
            let is_dir = meta.is_dir();
            if !is_dir && !meta.is_file() {
                continue;
            }
            let mut size = meta.len();
            let mut file_count = 1usize;
            if is_dir {
                let (ss, hi, fc) = folder_stats_bounded(&full, 0);
                if hi {
                    continue;
                }
                size = ss;
                file_count = fc;
            }
            let mtime_ms = meta.modified().map(sys_time_ms).unwrap_or(0);
            items.push(ScanItem {
                matches_title: title_matches(&name, &title),
                name,
                path: full.to_string_lossy().to_string(),
                dir_root: real_root.clone(),
                is_dir,
                file_count,
                size,
                mtime_ms,
            });
        }
    }
    items.sort_by(|a, b| {
        b.matches_title
            .cmp(&a.matches_title)
            .then_with(|| b.mtime_ms.cmp(&a.mtime_ms))
    });
    items.truncate(limit);

    let mut out = String::from("{\"ok\":true,\"items\":[");
    for (idx, it) in items.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str(&format!(
            "{{\"name\":{},\"path\":{},\"dirRoot\":{},\"isDir\":{},\"fileCount\":{},\"size\":{},\"mtimeMs\":{},\"mtimeIso\":{},\"matchesTitle\":{}}}",
            json_escape(&it.name),
            json_escape(&it.path),
            json_escape(&it.dir_root),
            if it.is_dir { "true" } else { "false" },
            it.file_count,
            it.size,
            it.mtime_ms,
            json_escape(&format_iso_utc(it.mtime_ms)),
            if it.matches_title { "true" } else { "false" },
        ));
    }
    out.push_str("]}");
    println!("{}", out);
}

fn build_tree_node(abs: &Path, name: &str, depth: i32, max_entries: usize) -> String {
    let mut out = format!(
        "{{\"name\":{},\"path\":{},\"type\":\"directory\"",
        json_escape(name),
        json_escape(&abs.to_string_lossy()),
    );
    if depth < 0 {
        out.push('}');
        return out;
    }
    let rd = match fs::read_dir(abs) {
        Ok(r) => r,
        Err(_) => {
            out.push('}');
            return out;
        }
    };
    let mut entries: Vec<(bool, String, PathBuf)> = Vec::new();
    for entry in rd.flatten() {
        let ename = entry.file_name().to_string_lossy().to_string();
        if ename.starts_with('.') || ename == "__pycache__" || ename == "node_modules" {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        entries.push((is_dir, ename, entry.path()));
    }
    entries.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase()))
    });
    let truncated = entries.len() > max_entries;
    out.push_str(",\"children\":[");
    for (idx, (is_dir, ename, epath)) in entries.into_iter().take(max_entries).enumerate() {
        if idx > 0 {
            out.push(',');
        }
        if is_dir {
            out.push_str(&build_tree_node(&epath, &ename, depth - 1, max_entries));
        } else {
            out.push_str(&format!(
                "{{\"name\":{},\"path\":{},\"type\":\"file\"}}",
                json_escape(&ename),
                json_escape(&epath.to_string_lossy()),
            ));
        }
    }
    out.push(']');
    if truncated {
        out.push_str(",\"truncated\":true");
    }
    out.push('}');
    out
}

fn cmd_file_tree(args: &[String]) {
    let mut root_str = String::new();
    let mut max_entries: usize = 80;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--root" if i + 1 < args.len() => {
                root_str = args[i + 1].clone();
                i += 2;
            }
            "--max-entries" if i + 1 < args.len() => {
                max_entries = args[i + 1].parse().unwrap_or(80).clamp(1, 500);
                i += 2;
            }
            _ => i += 1,
        }
    }
    if root_str.is_empty() {
        println!("{{\"ok\":false,\"error\":\"missing --root\"}}");
        std::process::exit(1);
    }
    let root = Path::new(&root_str);
    let root_name = root
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| root_str.clone());
    let theory = build_tree_node(&root.join("理论题"), "理论题", 0, max_entries);
    let ctf = build_tree_node(&root.join("CTF"), "CTF", 3, max_entries);
    let report = build_tree_node(&root.join("最终题解wp"), "最终题解wp", 1, max_entries);
    println!(
        "{{\"ok\":true,\"tree\":{{\"name\":{},\"path\":{},\"type\":\"directory\",\"children\":[{},{},{}]}}}}",
        json_escape(&root_name),
        json_escape(&root_str),
        theory,
        ctf,
        report,
    );
}

fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn cmd_hash_magic(args: &[String]) {
    let mut out = String::from("{\"ok\":true,\"files\":[");
    for (idx, p_str) in args.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        let path = Path::new(p_str);
        match File::open(path) {
            Ok(mut f) => {
                let mut hasher = Sha256::new();
                let mut buf = [0u8; 65_536];
                let mut magic = [0u8; 64];
                let mut magic_len = 0usize;
                let mut total: u64 = 0;
                loop {
                    match f.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if magic_len < 64 {
                                let take = (64 - magic_len).min(n);
                                magic[magic_len..magic_len + take].copy_from_slice(&buf[..take]);
                                magic_len += take;
                            }
                            hasher.update(&buf[..n]);
                            total += n as u64;
                        }
                        Err(e) => {
                            out.push_str(&format!(
                                "{{\"path\":{},\"ok\":false,\"error\":{}}}",
                                json_escape(p_str),
                                json_escape(&e.to_string())
                            ));
                            total = u64::MAX;
                            break;
                        }
                    }
                }
                if total != u64::MAX {
                    out.push_str(&format!(
                        "{{\"path\":{},\"ok\":true,\"size\":{},\"sha256\":{},\"magicHex\":{}}}",
                        json_escape(p_str),
                        total,
                        json_escape(&hasher.finalize_hex()),
                        json_escape(&to_hex(&magic[..magic_len])),
                    ));
                }
            }
            Err(e) => {
                out.push_str(&format!(
                    "{{\"path\":{},\"ok\":false,\"error\":{}}}",
                    json_escape(p_str),
                    json_escape(&e.to_string())
                ));
            }
        }
    }
    out.push_str("]}");
    println!("{}", out);
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let cmd = args.first().map(|s| s.as_str()).unwrap_or("version");
    let rest = if args.len() > 1 { &args[1..] } else { &[] };
    match cmd {
        "version" => cmd_version(),
        "detect-cloud" => cmd_detect_cloud(rest),
        "scan-downloads" => cmd_scan_downloads(rest),
        "file-tree" => cmd_file_tree(rest),
        "hash-magic" => cmd_hash_magic(rest),
        _ => {
            println!(
                "{{\"ok\":false,\"error\":{}}}",
                json_escape(&format!("unknown subcommand: {}", cmd))
            );
            std::process::exit(1);
        }
    }
}
