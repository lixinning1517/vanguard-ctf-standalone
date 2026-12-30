import fs from 'node:fs'

export const SKILL_CATALOG = [
  { id: 'ctf-web', label: 'Web 综合利用', domain: 'Web' },
  { id: 'sqli-sql-injection', label: 'SQL 注入', domain: 'Web' },
  { id: 'ssrf-server-side-request-forgery', label: 'SSRF 内网/云探测', domain: 'Web' },
  { id: 'xss-cross-site-scripting', label: 'XSS / 客户端攻击', domain: 'Web' },
  { id: 'jwt-oauth-token-attacks', label: 'JWT / OAuth 伪造', domain: 'Web' },
  { id: 'authbypass-authentication-flaws', label: '认证绕过', domain: 'Web' },
  { id: 'waf-bypass-techniques', label: 'WAF 绕过', domain: 'Web' },
  { id: '401-403-bypass-techniques', label: '401/403 越权绕过', domain: 'Web' },
  { id: 'websocket-security', label: 'WebSocket 安全', domain: 'Web' },
  { id: 'api-sec', label: 'API 安全测试', domain: 'Web' },
  { id: 'code-audit', label: '白盒代码审计', domain: 'Web' },
  { id: 'injection-checking', label: '注入点分诊', domain: 'Web' },
  { id: 'business-logic-vulnerabilities', label: '业务逻辑漏洞', domain: 'Web' },
  { id: 'ctf-pwn', label: 'Pwn 二进制利用', domain: 'Pwn' },
  { id: 'ctf-reverse', label: '逆向工程', domain: 'Re' },
  { id: 'code-obfuscation-deobfuscation', label: '混淆还原/脱壳', domain: 'Re' },
  { id: 'ctf-mobile', label: 'Mobile / APK / Frida', domain: 'Mobile' },
  { id: 'android-pentesting-tricks', label: 'Android/APK 逆向', domain: 'Mobile' },
  { id: 'ctf-malware', label: '恶意样本分析', domain: 'Re' },
  { id: 'ctf-crypto', label: '密码学攻击', domain: 'Crypto' },
  { id: 'ctf-forensics', label: '数字取证/流量/内存', domain: 'Forensics' },
  { id: 'ctf-misc', label: 'Misc 隐写/编码/沙箱', domain: 'Misc' },
  { id: 'ctf-osint', label: 'OSINT 开源情报', domain: 'OSINT' },
  { id: 'ctf-ai-ml', label: 'AI / 大模型安全', domain: 'AI' },
  { id: 'awdp', label: 'AWDP 热修复/攻防', domain: 'AWDP' },
]

/**
 * Safely sniff magic headers (first 64 bytes) of up to 8 attachment files.
 */
export function sniffAttachmentMagic(absPaths = []) {
  const sigs = new Set()
  const list = Array.isArray(absPaths) ? absPaths.slice(0, 8) : []
  for (const p of list) {
    try {
      const fp = String(p ?? '').trim()
      if (!fp || !fs.existsSync(fp)) continue
      const stat = fs.statSync(fp)
      if (!stat.isFile() || stat.size < 4) continue
      const fd = fs.openSync(fp, 'r')
      try {
        const buf = Buffer.alloc(64)
        const n = fs.readSync(fd, buf, 0, 64, 0)
        const head = buf.subarray(0, n)
        if (head.length >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) sigs.add('elf')
        if (head.length >= 2 && head[0] === 0x4d && head[1] === 0x5a) sigs.add('pe')
        if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04) {
          sigs.add('zip')
          if (/\.apk$/i.test(fp)) sigs.add('apk_zip')
        }
        if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) sigs.add('png')
        if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) sigs.add('jpeg')
        if (head.length >= 4 && (
          head.subarray(0, 4).equals(Buffer.from([0xd4, 0xc3, 0xb2, 0xa1])) ||
          head.subarray(0, 4).equals(Buffer.from([0xa1, 0xb2, 0xc3, 0xd4]))
        )) sigs.add('pcap')
        if (head.length >= 4 && head.subarray(0, 4).equals(Buffer.from([0x0a, 0x0d, 0x0d, 0x0a]))) sigs.add('pcapng')
        if (head.length >= 16 && head.subarray(0, 15).toString('ascii') === 'SQLite format 3') sigs.add('sqlite')
        if (head.length >= 4 && head.subarray(0, 4).equals(Buffer.from([0x00, 0x61, 0x73, 0x6d]))) sigs.add('wasm')
        if (head.length >= 5 && head.subarray(0, 5).toString('ascii') === '%PDF-') sigs.add('pdf')
        if (head.length >= 12 && head.subarray(0, 4).toString('ascii') === 'RIFF' && head.subarray(8, 12).toString('ascii') === 'WAVE') sigs.add('wav')
        if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) sigs.add('gzip')
        if (head.length >= 6 && head.subarray(0, 4).toString('ascii') === 'Rar!') sigs.add('rar')
        if (head.length >= 6 && head.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) sigs.add('7z')
        if (head.length >= 4 && (
          head.subarray(0, 4).equals(Buffer.from([0xfe, 0xed, 0xfa, 0xce])) ||
          head.subarray(0, 4).equals(Buffer.from([0xfe, 0xed, 0xfa, 0xcf])) ||
          head.subarray(0, 4).equals(Buffer.from([0xce, 0xfa, 0xed, 0xfe])) ||
          head.subarray(0, 4).equals(Buffer.from([0xcf, 0xfa, 0xed, 0xfe]))
        )) sigs.add('macho')
        if (head.length >= 6 && head.subarray(0, 6).equals(Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]))) sigs.add('npy')
        if (/\.npz$/i.test(fp)) sigs.add('npz')
        if (/\.(onnx|safetensors|pth|pt|h5|pkl|npy|npz)$/i.test(fp)) sigs.add('onnx_or_safetensors')
      } finally {
        fs.closeSync(fd)
      }
    } catch { /* ignore unreadable file */ }
  }
  return [...sigs]
}

const ARCHETYPE_RULES = [
  {
    id: 'web_sqli',
    category: 'Web',
    archetypeLabel: 'Web · SQL 注入',
    keywords: ['sqli', 'sql injection', 'sql注入', 'sql', 'select ', 'union ', 'sqlite', 'mysql', 'postgres', 'blind sql', 'sqlmap'],
    skills: ['sqli-sql-injection', 'ctf-web', 'waf-bypass-techniques'],
    references: ['web.md', 'web-deep-and-waf.md'],
    firstTools: ['web_quick_recon', 'web_fingerprint'],
    recommendedCompute: 'local',
    strategyHint: '先用 web_quick_recon 测基准与 WAF 指纹，再定位注入点（联合/报错/布尔/时间盲注）。',
  },
  {
    id: 'web_ssrf',
    category: 'Web',
    archetypeLabel: 'Web · SSRF / 云元数据 / 内网探测',
    keywords: ['ssrf', 'gopher', '169.254.169.254', '100.100.100.200', 'metadata', 'curl url', 'fetch url', 'redirect', '内网'],
    skills: ['ssrf-server-side-request-forgery', 'ctf-web'],
    references: ['web.md', 'cloud-and-benchmark-ops.md'],
    firstTools: ['web_quick_recon', 'cloud_config_audit'],
    recommendedCompute: 'remote_linux',
    strategyHint: '优先验证协议限制与解析差异（302/DNS 重绑定/gopher），需公网回连时切换远端 OOB 节点。',
  },
  {
    id: 'web_xss',
    category: 'Web',
    archetypeLabel: 'Web · XSS / Bot / 客户端漏洞',
    keywords: ['xss', 'bot', 'admin bot', 'puppeteer', 'playwright', 'csp', 'dompurify', 'cookie steal', 'csrf'],
    skills: ['xss-cross-site-scripting', 'ctf-web'],
    references: ['web.md', 'web-deep-and-waf.md'],
    firstTools: ['web_quick_recon', 'web_js_recon'],
    recommendedCompute: 'remote_linux',
    strategyHint: '先审计响应头 CSP 与 frontend JS（web_js_recon），外带 cookie 可使用远端 publicHost。',
  },
  {
    id: 'web_jwt_auth',
    category: 'Web',
    archetypeLabel: 'Web · JWT / OAuth / 会话伪造',
    keywords: ['jwt', 'oauth', 'oidc', 'saml', 'session', 'flask cookie', 'itsdangerous', 'django', 'bearer', 'alg none', 'jwk', 'sso', '越权', '未授权'],
    skills: ['jwt-oauth-token-attacks', 'authbypass-authentication-flaws', 'ctf-web'],
    references: ['web.md', 'web-deep-and-waf.md'],
    firstTools: ['jwt_inspect', 'web_session_audit', 'web_quick_recon'],
    recommendedCompute: 'local',
    strategyHint: '直接调用 jwt_inspect / web_session_audit 离线验签、查 alg:none/弱密钥及 kid/jku 注入。',
  },
  {
    id: 'web_ws_api',
    category: 'Web',
    archetypeLabel: 'Web · WebSocket / API / 业务逻辑',
    keywords: ['websocket', 'ws://', 'wss://', 'graphql', 'openapi', 'swagger', 'rest api', 'race condition', '条件竞争', 'coupon', '并发'],
    skills: ['websocket-security', 'api-sec', 'business-logic-vulnerabilities'],
    references: ['web.md', 'web-deep-and-waf.md'],
    firstTools: ['web_js_recon', 'web_quick_recon'],
    recommendedCompute: 'local',
    strategyHint: '先用 web_js_recon 恢复完整 API 路由与隐藏参数，再做竞态/越权/CSWSH 边界验证。',
  },
  {
    id: 'web_deep_vuln',
    category: 'Web',
    archetypeLabel: 'Web · SSTI / LFI / XXE / 文件上传 / 反序列化 / RCE',
    keywords: ['ssti', 'jinja', 'twig', 'freemarker', 'lfi', 'rfi', 'php://filter', '文件包含', 'xxe', 'dtd', 'upload', '文件上传', 'phar', 'unserialize', '反序列化', 'ysoserial', 'pickle', 'rce', '命令执行'],
    skills: ['ctf-web', 'code-audit', 'injection-checking'],
    references: ['web-deep-and-waf.md', 'web.md'],
    firstTools: ['web_quick_recon', 'web_session_audit', 'kb_lookup'],
    recommendedCompute: 'local',
    strategyHint: '先抓正常请求与 JS/响应头，再按漏洞类型查 offline_packs（ookini-ctf-skills 9 份专项中文手册）+ web-deep-and-waf.md。',
  },
  {
    id: 'web_audit_cve',
    category: 'Web',
    archetypeLabel: 'Web · 白盒代码审计 / CVE / 走私',
    keywords: ['php', 'flask', 'django', 'spring', 'springboot', 'shiro', 'fastjson', 'log4j', 'thymeleaf', 'pop chain', '源码', 'cve', 'smuggling', 'waf', 'next.js', 'node', 'express', 'java'],
    skills: ['code-audit', 'ctf-web', 'injection-checking'],
    references: ['code-audit-and-cve-triage.md', 'web-deep-and-waf.md'],
    firstTools: ['web_quick_recon', 'web_session_audit', 'web_fingerprint', 'kb_lookup'],
    recommendedCompute: 'local',
    strategyHint: '白盒先跑 audit（SAST+SCA）定位 Sink 与依赖版本，黑盒先 finger + kb_lookup 复核已知 CVE。',
  },
  {
    id: 'pwn_heap_linux',
    category: 'Pwn',
    archetypeLabel: 'Pwn · Linux 堆利用 / glibc',
    keywords: ['heap', 'uaf', 'tcache', 'fastbin', 'unsorted bin', 'house of', 'glibc', 'libc', 'malloc', 'free', 'chunk', 'io_file', 'io_uring', 'protobuf', 'libprotobuf', 'fsop', 'wfile', 'setcontext', 'build-id'],
    skills: ['ctf-pwn'],
    references: ['pwn.md'],
    firstTools: ['triage_file', 'wsl_safe_run'],
    recommendedCompute: 'wsl',
    strategyHint: '可按需 sync 到 WSL-Kali 用 checksec/patchelf 对齐 glibc + pwndbg 追踪堆原语与泄露源。',
  },
  {
    id: 'pwn_stack_fmt',
    category: 'Pwn',
    archetypeLabel: 'Pwn · 栈溢出 / ROP / 格式化字符串 / 内核',
    keywords: ['pwn', 'bof', 'buffer overflow', '栈溢出', 'rop', 'ret2libc', 'ret2win', 'srop', 'canary', 'seccomp', 'shellcode', 'format string', 'printf', 'qemu', 'kernel', 'bzimage', 'vmlinuz', 'io_uring', 'ebpf'],
    skills: ['ctf-pwn'],
    references: ['pwn.md'],
    firstTools: ['triage_file', 'wsl_safe_run'],
    recommendedCompute: 'wsl',
    strategyHint: '先在 WSL-Kali 跑 checksec + 逆向校验输入协议，定位泄露源后构造可复现 pwntools exp。',
    sigs: ['elf'],
  },
  {
    id: 'mobile_apk',
    category: 'Mobile',
    archetypeLabel: 'Mobile · Android APK / iOS 逆向',
    keywords: ['apk', 'android', 'dex', 'smali', 'jadx', 'frida', 'webview', 'ssl pinning', 'ipa', 'ios', 'flutter', 'kotlin'],
    skills: ['ctf-mobile', 'android-pentesting-tricks', 'ctf-reverse'],
    references: ['reverse.md', 'universal-ctf.md'],
    firstTools: ['triage_file', 'unpack_archive'],
    recommendedCompute: 'local',
    strategyHint: '先用 ctf-mobile 路线解包/反编译（jadx/apktool）搜关键字与导出组件；native .so 走 bininfo + IDA/Ghidra，加壳/运行时校验用 Frida hook 或卸载至远程 Windows 节点 `jadx`。',
    sigs: ['apk_zip'],
  },
  {
    id: 're_windows_pe',
    category: 'Re',
    archetypeLabel: 'Re · Windows PE / .NET / 反调试',
    keywords: ['.exe', '.dll', '.sys', 'windows', 'veh', 'seh', 'vectoredexception', 'isdebuggerpresent', 'overlapping', 'pe ', 'dnspy', '.net', 'csharp', 'mfc', 'win32', 'anti-debug', 'malware', '木马', '病毒'],
    skills: ['ctf-reverse', 'code-obfuscation-deobfuscation', 'ctf-malware'],
    references: ['reverse.md'],
    firstTools: ['triage_file', 'bin_inspect'],
    recommendedCompute: 'remote_windows',
    strategyHint: '先用 bin_analyze (bininfo) 查加壳/CLR(.NET)/TLS 回调/Overlay/VEH 反调试与密码常量；.NET/PE 动态与无头反编译可卸载至远程 Windows 节点（`dnSpy.Console`/`x64dbg`）。',
    sigs: ['pe'],
  },
  {
    id: 're_obf_vm',
    category: 'Re',
    archetypeLabel: 'Re · 混淆还原 / 自定义 VM / 字节码',
    keywords: ['reverse', '逆向', 'ida', 'ghidra', 'pyc', 'pyinstaller', 'nuitka', 'wasm', 'upx', 'vm', 'bytecode', 'godot', 'rust', 'go ', 'gopclntab', 'tracerpid', 'tea', 'rc4', 'luajit', 'nim', 'ollvm', 'flatten', '自解密', 'unpack', '脱壳'],
    skills: ['ctf-reverse', 'code-obfuscation-deobfuscation'],
    references: ['reverse.md'],
    firstTools: ['triage_file', 'bin_inspect', 'wsl_safe_run'],
    recommendedCompute: 'wsl',
    strategyHint: '先 bininfo 看运行时/密码常量，IDA 无头 F5 导伪代码；OLLVM/自定义 VM 先提取 opcode 表并做最小模拟。',
    sigs: ['wasm', 'macho'],
  },
  {
    id: 'crypto_lattice_rsa',
    category: 'Crypto',
    archetypeLabel: 'Crypto · 格密码 / RSA / ECC / 后量子',
    keywords: ['rsa', 'ecc', 'ecdsa', 'sm2', 'sm4', 'aes', 'des', 'chacha', 'lattice', 'lll', 'cvp', 'lwe', 'coppersmith', 'knapsack', 'dp', 'dq', 'wiener', 'hastad', 'pollard', 'pqc', 'kyber', 'dilithium', 'ckks', 'tenseal', 'homomorphic', 'small-order', 'small order', 'ctr reuse', 'crypto', '密码', 'prime', 'modulus', 'dlp'],
    skills: ['ctf-crypto'],
    references: ['crypto-misc.md'],
    firstTools: ['lattice_solve', 'triage_file'],
    recommendedCompute: 'local',
    strategyHint: '先辨原语与泄露量，可直接调 eager 工具 lattice_solve（32 子命令，含 batch-gcd/mod-sqrt/dlog-ph/stream-xor/small-order/rsa-pad-root/ckks-inspect/pollard-rho/rsa-dp-leak/lwe-solve）；大整数分解可卸载远程 Windows 节点 `yafu`/`gmpy2`，超高维格转 WSL `fpylll`。',
  },
  {
    id: 'crypto_prng_sca',
    category: 'Crypto',
    archetypeLabel: 'Crypto · PRNG / LFSR / 侧信道',
    keywords: ['lfsr', 'lcg', 'mt19937', 'random', 'prng', 'cpa', 'dpa', 'power trace', '侧信道', 'traces', '.npy', '.npz', 'berlekamp', 'otp', 'stream cipher', 'zuc'],
    skills: ['ctf-crypto'],
    references: ['crypto-misc.md'],
    firstTools: ['lattice_solve', 'triage_file'],
    recommendedCompute: 'local',
    strategyHint: '可用 lattice_solve（mt19937/lcg-crack/bm-lfsr/cpa-aes），并留存验证脚本。',
  },
  {
    id: 'forensics_pcap',
    category: 'Forensics',
    archetypeLabel: 'Forensics · 流量分析 / PCAP / VNC',
    keywords: ['pcap', 'pcapng', 'wireshark', 'tshark', '流量', '抓包', 'usb', 'keyboard', 'icmp', 'dns tunnel', 'vnc', 'rfb', 'kdbx', 'keepass', 'marshal', 'pcap magic', 'zlib', 'tls', 'http stream', 'webshell'],
    skills: ['ctf-forensics', 'ctf-misc'],
    references: ['misc-mastery.md', 'crypto-misc.md'],
    firstTools: ['misc_pcap_analyze', 'triage_file'],
    recommendedCompute: 'local',
    strategyHint: '可先用 misc_pcap_analyze（含 --vnc 哈希提取、USB 键鼠、ICMP/DNS、SQLi 盲注日志恢复）。',
    sigs: ['pcap', 'pcapng'],
  },
  {
    id: 'forensics_mem_disk',
    category: 'Forensics',
    archetypeLabel: 'Forensics · 内存/磁盘/数据库取证',
    keywords: ['volatility', '.vmem', '.raw', '.mem', '.dmp', '内存', '取证', 'forensics', 'evtx', 'registry', 'hive', 'mft', 'sqlite', 'wal', 'docker', 'etcd', 'git', 'disk', '磁盘', '镜像'],
    skills: ['ctf-forensics'],
    references: ['misc-mastery.md', 'crypto-misc.md'],
    firstTools: ['misc_forensics', 'wsl_safe_run', 'triage_file'],
    recommendedCompute: 'wsl',
    strategyHint: 'SQLite/WAL/EVTX/Docker/etcd/Git 直接用 misc_forensics；内存镜像同步至 WSL-Kali 跑 vol (Volatility 3)。',
    sigs: ['sqlite'],
  },
  {
    id: 'misc_img_stego',
    category: 'Misc',
    archetypeLabel: 'Misc · 图像隐写 / 二维码 / 盲水印',
    keywords: ['隐写', 'steg', 'lsb', 'zsteg', 'png', 'jpg', 'jpeg', 'bmp', 'gif', 'apng', 'qr', '二维码', 'barcode', 'blind watermark', 'blindwatermark', 'ihdr', 'idat', 'reversed jpg', '盲水印', 'fft', 'arnold', 'tupper', '像素'],
    skills: ['ctf-misc', 'ctf-forensics'],
    references: ['misc-mastery.md'],
    firstTools: ['misc_png_inspect', 'misc_img_deep', 'triage_file'],
    recommendedCompute: 'wsl',
    strategyHint: 'PNG 先 misc_png_inspect（自动修 CRC/宽高/倒序尾部），再 misc_img_deep 与 WSL zsteg/stegseek。',
    sigs: ['png', 'jpeg'],
  },
  {
    id: 'forensics_ir_sysmon',
    category: 'Forensics',
    archetypeLabel: 'Forensics · 企业 IR / Sysmon / C2 关联取证',
    keywords: ['sysmon', 'jsonl', 'edr', 'processguid', 'incident', 'c2', 'beacon', 'cobalt', 'apt', 'evtx', '溯源', '应急响应', 'dns exfil', '分片外传'],
    skills: ['ctf-forensics', 'ctf-misc', 'ctf-malware'],
    references: ['misc-mastery.md'],
    firstTools: ['misc_forensics', 'misc_pcap_analyze', 'triage_file'],
    recommendedCompute: 'local',
    strategyHint: '可先用 misc_forensics(kind="sysmon_ir") 去噪重建攻击链并核查 artifact_inventory（含 ZIP comment/PCAPNG comment），再配合 misc_pcap_analyze(frames=true) 对比真/诱饵会话。',
  },
  {
    id: 'misc_audio_asr',
    category: 'Misc',
    archetypeLabel: 'Misc · 语音增强 / 离线 ASR / 音频隐写',
    keywords: ['asr', 'whisper', '语音', '录音', '人声', '降噪', 'funasr', '音频识别', '听写', '背景音', '说话'],
    skills: ['ctf-misc'],
    references: ['misc-mastery.md'],
    firstTools: ['misc_audio_analyze', 'triage_file'],
    recommendedCompute: 'local',
    strategyHint: '可先用 misc_audio_analyze(enhance=true, asr=true, spectrogram=true) 导出带通/谱减/L-R/0.8x 变体与本地 ASR 转写，再辅以频谱与波形检查。',
  },
  {
    id: 'misc_jail_game',
    category: 'Misc',
    archetypeLabel: 'Misc · PyJail / Bash Jail / 交互游戏 / 编程',
    keywords: ['pyjail', 'bash jail', 'jail', 'sandbox escape', '沙箱逃逸', '受限shell', 'rbash', '迷宫', '棋盘', 'game', 'socket game', 'gilbert', '空间填充'],
    skills: ['ctf-misc'],
    references: ['universal-ctf.md', 'misc-mastery.md'],
    firstTools: ['triage_file', 'misc_image_deep'],
    recommendedCompute: 'local',
    strategyHint: '沙箱题先测字符/关键字过滤与可用对象链（__mro__/__globals__/builtins/Unicode 归一化）；交互题先写小脚本验证协议与状态转移。',
  },
  {
    id: 'blockchain_web3',
    category: 'Blockchain',
    archetypeLabel: 'Blockchain · Web3 / Solidity / 智能合约',
    keywords: ['solidity', 'ethereum', 'evm', 'smart contract', '智能合约', 'web3', 'defi', 'erc20', 'reentrancy', '重入', 'foundry', 'forge', 'cast', 'blockchain', '区块链', 'solana', 'zk-snark', 'circom'],
    skills: ['ctf-crypto', 'ctf-web'],
    references: ['universal-ctf.md'],
    firstTools: ['triage_file', 'kb_lookup'],
    recommendedCompute: 'local',
    strategyHint: '先通读合约权限/状态机/外部调用/精度舍入与预言机来源，按需检索离线 DeFi/GHSA 知识库并在本地复现验证。',
  },
  {
    id: 'hardware_iot_rf',
    category: 'Hardware',
    archetypeLabel: 'Hardware · 逻辑分析 / RF / SDR / 固件',
    keywords: ['uart', 'spi', 'i2c', 'can bus', 'logic analyzer', '逻辑分析仪', 'sigrok', 'saleae', 'rf', 'sdr', 'iq', 'fsk', 'afsk', 'ask', 'psk', 'pocsag', 'firmware', '固件', 'jtag', 'swd', 'iot'],
    skills: ['ctf-misc', 'ctf-reverse'],
    references: ['misc-mastery.md', 'universal-ctf.md'],
    firstTools: ['triage_file', 'wsl_safe_run'],
    recommendedCompute: 'wsl',
    strategyHint: '总线抓取先确认采样率、波特率与协议帧结构；无线电/音频调制可配合 WSL minimodem/multimon-ng/sox；固件先解包再转逆向分析。',
  },
  {
    id: 'misc_audio_text_zip',
    category: 'Misc',
    archetypeLabel: 'Misc · 音频/压缩包/文本编码',
    keywords: ['wav', 'mp3', 'flac', 'audio', '频谱', 'dtmf', 'morse', '摩斯', 'zip', 'rar', '7z', '伪加密', 'crc32', 'bkcrack', '明文攻击', 'base64', '零宽', 'snow', 'misc', '杂项', 'pdf', 'office', 'docx', 'xlsx', 'hashcat', '爆破'],
    skills: ['ctf-misc'],
    references: ['misc-mastery.md'],
    firstTools: ['unpack_archive', 'misc_zip_attack', 'misc_audio_analyze', 'misc_text_steg'],
    recommendedCompute: 'remote_linux',
    strategyHint: '压缩包先 unpack_archive / misc_zip_attack（--hashcat 自动识别模式），音频走 misc_audio_analyze；高强度 hashcat 可卸载远端 GPU。',
    sigs: ['zip', 'rar', '7z', 'wav', 'pdf', 'gzip'],
  },
  {
    id: 'ai_security',
    category: 'AI',
    archetypeLabel: 'AI 安全 · 模型取证 / 对抗样本 / LLM 攻防',
    keywords: ['ai', 'llm', 'prompt injection', '提示词注入', 'jailbreak', '越狱', 'rag', 'mcp', 'agent', 'model', 'onnx', 'pytorch', 'safetensors', 'tokenizer', 'lora', 'watermark', '水印', 'adversarial', '对抗样本', '模型', 'fgsm', 'pgd', 'pruning', 'fisher', 'neuron', 'logits', 'softmax', 'npz', 'audit_snapshot'],
    skills: ['ctf-ai-ml'],
    references: ['ai-security.md'],
    firstTools: ['ai_model_forensics', 'triage_file'],
    recommendedCompute: 'local',
    strategyHint: '权重/数据集先安全运行 ai_model_forensics（禁盲目 pickle.load），LLM 注入/越狱严格分离数据与指令边界。',
    sigs: ['onnx_or_safetensors'],
  },
  {
    id: 'osint',
    category: 'OSINT',
    archetypeLabel: 'OSINT · 开源情报 / 社工 / 定位',
    keywords: ['osint', '社工', '经纬度', '坐标', '定位', '地标', 'whois', '航班', '街景', 'exif', 'gps'],
    skills: ['ctf-osint'],
    references: ['universal-ctf.md'],
    firstTools: ['triage_file'],
    recommendedCompute: 'local',
    strategyHint: '先提取附件 EXIF/元数据与关键地标线索，结合公开检索交叉验证，避免凭空猜测。',
  },
  {
    id: 'awdp_defense',
    category: 'AWDP',
    archetypeLabel: 'AWDP · 攻防修补 / 热修复',
    keywords: ['awdp', 'awd', 'patch', '修复', 'update.sh', 'defense', '防御', 'tar.gz'],
    skills: ['awdp', 'code-audit'],
    references: ['universal-ctf.md', 'code-audit-and-cve-triage.md'],
    firstTools: ['web_session_audit', 'triage_file'],
    recommendedCompute: 'wsl',
    strategyHint: '先定位漏洞根因并验证 PoC，在 WSL-Kali 构建保留可执行权限的最小 patch 包并做回归测试。',
  },
]

const CATEGORY_FALLBACK = {
  Web: { skills: ['ctf-web'], references: ['web.md'], firstTools: ['web_quick_recon'], recommendedCompute: 'local', strategyHint: '先 web_quick_recon 测指纹与基准，再按漏洞面切入。' },
  Pwn: { skills: ['ctf-pwn'], references: ['pwn.md'], firstTools: ['triage_file', 'wsl_safe_run'], recommendedCompute: 'wsl', strategyHint: '同步至 WSL-Kali 做 checksec/gdb 动态分析与 pwntools 开发。' },
  Re: { skills: ['ctf-reverse'], references: ['reverse.md'], firstTools: ['bin_inspect', 'triage_file'], recommendedCompute: 'wsl', strategyHint: '先 bininfo 看架构/加壳/常量，再反编译或动态调试。' },
  Crypto: { skills: ['ctf-crypto'], references: ['crypto-misc.md'], firstTools: ['lattice_solve', 'triage_file'], recommendedCompute: 'local', strategyHint: '识别密码原语后优先调用 lattice_solve 精确求解。' },
  Misc: { skills: ['ctf-misc'], references: ['misc-mastery.md'], firstTools: ['triage_file', 'unpack_archive'], recommendedCompute: 'local', strategyHint: '先 triage_file 定型，按载体选用对应 MISC 专武。' },
  Forensics: { skills: ['ctf-forensics'], references: ['misc-mastery.md'], firstTools: ['misc_forensics', 'misc_pcap_analyze'], recommendedCompute: 'wsl', strategyHint: '按载体分流至 PCAP/SQLite/内存镜像（WSL Volatility 3）。' },
  Mobile: { skills: ['android-pentesting-tricks', 'ctf-reverse'], references: ['reverse.md'], firstTools: ['unpack_archive', 'triage_file'], recommendedCompute: 'local', strategyHint: '解包检查 Manifest、Java/Kotlin 逻辑与 native .so。' },
  OSINT: { skills: ['ctf-osint'], references: ['universal-ctf.md'], firstTools: ['triage_file'], recommendedCompute: 'local', strategyHint: '提取 EXIF/文本线索后用公开情报交叉印证。' },
  AI: { skills: ['ctf-ai-ml'], references: ['ai-security.md'], firstTools: ['ai_model_forensics'], recommendedCompute: 'local', strategyHint: '先静态检查模型/数据元信息，再做对抗或提示注入验证。' },
  Blockchain: { skills: ['ctf-crypto', 'ctf-web'], references: ['universal-ctf.md'], firstTools: ['triage_file', 'kb_lookup'], recommendedCompute: 'local', strategyHint: '先审计合约权限、外部调用、重入与数学精度漏洞。' },
  Hardware: { skills: ['ctf-misc', 'ctf-reverse'], references: ['misc-mastery.md'], firstTools: ['triage_file', 'wsl_safe_run'], recommendedCompute: 'wsl', strategyHint: '先确认采样率/协议/调制方式，固件先解包再逆向。' },
  Cloud: { skills: ['ctf-web'], references: ['cloud-and-benchmark-ops.md'], firstTools: ['cloud_config_audit', 'web_quick_recon'], recommendedCompute: 'local', strategyHint: '先审计 IAM/K8s/对象存储与 SSRF 元数据边界。' },
  AWDP: { skills: ['awdp'], references: ['universal-ctf.md'], firstTools: ['web_session_audit'], recommendedCompute: 'wsl', strategyHint: '定位漏洞后做最小安全热修复并验证业务可用性。' },
}

const FIRST_TOOL_ALIASES = {
  bin_inspect: 'bin_analyze',
  misc_img_deep: 'misc_image_deep',
  misc_text_steg: 'misc_text_decode',
}

/**
 * The standalone build registers MCP tools under the `vanguard_ctf_` prefix.
 * Route definitions stay readable with short names; convert them at the output
 * boundary so every prompt/API consumer sees the names the model can call.
 */
export function normalizeStandaloneFirstTools(tools = []) {
  const out = []
  for (const raw of Array.isArray(tools) ? tools : []) {
    const short = String(raw ?? '').trim()
    if (!short) continue
    const target = FIRST_TOOL_ALIASES[short] || short
    const name = target.startsWith('vanguard_ctf_') ? target : `vanguard_ctf_${target}`
    if (!out.includes(name)) out.push(name)
  }
  return out
}

/**
 * The standalone preset only ships `guosai-2026` (18 references) and
 * `ctf-mobile`. Convert legacy DSH skill ids into that real skill set.
 */
export function normalizeSkillNames(input = [], category = '') {
  const list = Array.isArray(input) ? input : []
  const mobile = /mobile/i.test(String(category || ''))
    || list.some(name => /mobile|android|ios|apk|frida/i.test(String(name)))
  const out = []
  if (mobile) out.push('ctf-mobile')
  out.push('guosai-2026')
  return out
}

/**
 * Turn bare MCP tool mentions in a route hint into the actual tool names
 * exposed by the standalone host. `tools` is the list of short MCP names
 * (for example "web_quick_recon").
 */
export function prefixKnownToolMentions(text, tools = []) {
  let out = String(text ?? '')
  const names = new Set((Array.isArray(tools) ? tools : []).map(String).filter(Boolean))
  if (!names.size) return out
  for (const [alias, target] of Object.entries(FIRST_TOOL_ALIASES)) {
    if (!names.has(target)) continue
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_])${alias}(?![A-Za-z0-9_])`, 'g'), target)
  }
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g'), `vanguard_ctf_${name}`)
  }
  return out
}

function normalizeRouteOutput(route, category) {
  return {
    ...route,
    category,
    skills: normalizeSkillNames(route.skills, category),
    firstTools: normalizeStandaloneFirstTools(route.firstTools),
    strategyHint: String(route.strategyHint || '').replace(/\b(bin_inspect|misc_img_deep|misc_text_steg)\b/g, match => FIRST_TOOL_ALIASES[match] || match),
  }
}

/**
 * Deep challenge classifier & optimal skill/tool/compute router.
 */
export function classifyAndRouteChallenge({
  title = '',
  description = '',
  category = '',
  filenames = [],
  attachmentPaths = [],
} = {}) {
  const blob = `${title}\n${description}\n${(filenames || []).join(' ')}`.toLowerCase()
  const magic = sniffAttachmentMagic(attachmentPaths)
  const magicSet = new Set(magic)

  let bestRule = null
  let bestScore = 0
  let totalScore = 0

  for (const rule of ARCHETYPE_RULES) {
    let sc = 0
    for (const kw of rule.keywords) {
      if (blob.includes(kw)) sc += kw.length >= 5 ? 3 : 2
    }
    if (Array.isArray(rule.sigs)) {
      for (const s of rule.sigs) {
        if (magicSet.has(s)) sc += 3
      }
    }
    // Slight bonus when explicit category aligns with rule category
    if (category && category !== '未分类' && category.toLowerCase() === rule.category.toLowerCase()) {
      sc += 2
    }
    totalScore += sc
    if (sc > bestScore) {
      bestScore = sc
      bestRule = rule
    }
  }

  const explicitCat = String(category ?? '').trim()
  const useExplicit = Boolean(explicitCat && explicitCat !== '未分类')

  if (bestRule && bestScore >= 2) {
    const outCat = useExplicit ? explicitCat : bestRule.category
    const confidence = Number(Math.min(0.99, bestScore / Math.max(4, totalScore * 0.6)).toFixed(2))
    return normalizeRouteOutput({
      category: outCat,
      archetypeId: bestRule.id,
      archetypeLabel: bestRule.archetypeLabel,
      skills: [...bestRule.skills],
      references: [...bestRule.references],
      firstTools: [...bestRule.firstTools],
      recommendedCompute: bestRule.recommendedCompute,
      strategyHint: bestRule.strategyHint,
      detectedMagic: magic,
      confidence,
    }, outCat)
  }

  const fallbackCat = useExplicit ? explicitCat : 'Misc'
  const fb = CATEGORY_FALLBACK[fallbackCat] || CATEGORY_FALLBACK.Misc
  return normalizeRouteOutput({
    category: fallbackCat,
    archetypeId: 'generic',
    archetypeLabel: `${fallbackCat} · 通用分诊`,
    skills: [...fb.skills],
    references: [...fb.references],
    firstTools: [...fb.firstTools],
    recommendedCompute: fb.recommendedCompute,
    strategyHint: fb.strategyHint,
    detectedMagic: magic,
    confidence: 0.3,
  }, fallbackCat)
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Soft validator for contest/challenge Flag formats (e.g. "flag{}", "DASCTF{}", "CISCN{uuid}", "/^flag\\{[a-f0-9]{32}\\}$/i").
 */
export function validateFlagFormat(flag, formatSpec = '') {
  const f = String(flag ?? '').trim()
  const spec = String(formatSpec ?? '').trim()
  if (!spec) {
    return { configured: false, matched: true, expected: '', warning: '' }
  }
  let re = null
  const slashMatch = /^\/(.+)\/([gimsuy]*)$/.exec(spec)
  if (slashMatch) {
    try {
      re = new RegExp(slashMatch[1], slashMatch[2])
    } catch {
      return { configured: true, matched: true, expected: spec, warning: `格式正则无效：${spec}` }
    }
  } else {
    const braceMatch = /^([A-Za-z0-9_.-]+)\{([^}]*)\}$/.exec(spec)
    if (braceMatch) {
      const prefix = escapeRegExp(braceMatch[1])
      const inner = braceMatch[2].trim().toLowerCase()
      if (inner === 'uuid') {
        re = new RegExp(`^${prefix}\\{(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{32})\\}$`)
      } else if (inner === 'md5') {
        re = new RegExp(`^${prefix}\\{[0-9a-fA-F]{32}\\}$`)
      } else {
        re = new RegExp(`^${prefix}\\{[^}\\r\\n]+\\}$`)
      }
    } else if (spec.endsWith('{}')) {
      const prefix = escapeRegExp(spec.slice(0, -2))
      re = new RegExp(`^${prefix}\\{[^}\\r\\n]+\\}$`)
    } else {
      const prefix = escapeRegExp(spec)
      re = new RegExp(`^${prefix}`)
    }
  }
  const matched = re.test(f)
  return {
    configured: true,
    matched,
    expected: spec,
    warning: matched ? '' : `与赛制格式 ${spec} 不符（已保留候选，建议核对后再提交）`,
  }
}

/**
 * Parse batch platform credential imports (JSON array OR pipe-delimited lines).
 * Pipe format: name | url | authType | account | secret
 */
export function parseBatchVaultInput(rawText) {
  const txt = String(rawText ?? '').trim()
  if (!txt) return []
  if (txt.startsWith('[')) {
    const parsed = JSON.parse(txt)
    if (!Array.isArray(parsed)) throw new Error('JSON 批量导入必须为数组格式')
    return parsed
  }
  const items = []
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split('|').map(s => s.trim())
    if (parts.length < 2) continue
    const [name, url, rawAuth = 'password', account = '', secret = '', notes = ''] = parts
    const authType = ['password', 'token', 'cookie', 'password_and_token'].includes(rawAuth) ? rawAuth : 'password'
    const entry = { name, url, authType, account, notes }
    if (authType === 'token') entry.token = secret || account
    else if (authType === 'cookie') entry.cookie = secret || account
    else entry.password = secret
    items.push(entry)
  }
  return items
}

/**
 * Parse batch remote server imports (JSON array OR pipe-delimited lines).
 * Pipe format: name | osType | host | port | user | authType | secret | publicHost | tags
 */
export function parseBatchNodesInput(rawText) {
  const txt = String(rawText ?? '').trim()
  if (!txt) return []
  if (txt.startsWith('[')) {
    const parsed = JSON.parse(txt)
    if (!Array.isArray(parsed)) throw new Error('JSON 批量导入必须为数组格式')
    return parsed
  }
  const items = []
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split('|').map(s => s.trim())
    if (parts.length < 3) continue
    const [name, rawOs = 'linux', host = '', port = '', user = '', rawAuth = 'ssh_key', secret = '', publicHost = '', tags = ''] = parts
    const authType = ['ssh_key', 'password', 'ssh_config', 'winrm'].includes(rawAuth.toLowerCase()) ? rawAuth.toLowerCase() : 'ssh_key'
    const osType = authType === 'winrm' ? 'windows' : (['linux', 'windows', 'auto'].includes(rawOs.toLowerCase()) ? rawOs.toLowerCase() : 'linux')
    const defaultPort = authType === 'winrm' ? 5985 : 22
    const entry = {
      name,
      osType,
      host,
      port: Number(port) || defaultPort,
      user: user || (osType === 'windows' ? 'Administrator' : 'root'),
      authType,
      alias: authType === 'ssh_config' ? host : '',
      publicHost,
      tags,
      workdir: osType === 'windows' ? 'C:/ctf-work' : '/tmp/ctf-work',
    }
    if (authType === 'password' || authType === 'winrm') entry.password = secret
    else if (authType === 'ssh_key' && secret) entry.identityFile = secret
    items.push(entry)
  }
  return items
}
