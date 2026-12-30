import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'

import { ensureDir, safeFileName, uniqueEntryName } from './util.js'
import { runNativeJsonAsync, runNativeJsonSync } from './native_core.js'

const INCOMPLETE_EXT_RE = /\.(baiduyun\.p\.downloading|downloading|crdownload|part|tmp|aria2|!qb|bt\.xltd|xltd|td|td\.cfg|quarktmp|downloading\.cfg|opdownload)$/i

const URL_IN_TEXT_RE = /https?:\/\/[^\s"'<>）)【】》」』]+/gi
const PWD_LABEL_RE = /(?:提取码|提取密码|访问码|分享码|密码|口令|pwd|passcode|code)\s*[:：=\s]\s*([A-Za-z0-9]{4,8})(?![A-Za-z0-9])/i
const ARCHIVE_PWD_RE = /(?:解压密码|压缩包密码|附件密码|zip\s*password|archive\s*password|rar\s*password)\s*[:：=\s]\s*([^\s,，;；。"'<>）)]{2,40})/gi
const FLAG_FMT_RE = /\b([A-Za-z0-9_-]{2,20}\{[^}\r\n]{1,40}\})|(?:flag\s*格式|格式)\s*[:：]\s*([^\r\n。；;]{3,60})/gi
const REMOTE_CMD_RE = /(?:nc|ncat|netcat|socat|ssh)\s+[^\r\n"'<>]{3,120}/gi
const BAD_PWD_WORDS = new Set(['http', 'https', 'html', 'none', 'null', 'true', 'false', 'flag', 'file', 'files', 'code', 'link', 'pass', 'test', 'demo', 'root', 'auto'])

const ATTACHMENT_EXT_RE = /\.(?:zip|7z|rar|tar\.gz|tgz|tar\.xz|tar\.bz2|tar|gz|bz2|xz|pcap|pcapng|png|jpe?g|gif|bmp|webp|wav|mp3|flac|ogg|pdf|docx?|xlsx?|pptx?|elf|exe|apk|ipa|bin|img|raw|vmem|dmp|pyc|jar|war|wasm|so|dll|sys|py|c|cpp|h|go|rs|js|ts|php|java|sol|onnx|pt|pth|safetensors|h5|pkl|csv|json|sqlite|db|pcapng|txt|mem|cap)$/i

const CLOUD_PROVIDER_RULES = [
  { provider: 'baidu', label: '百度网盘', test: (h, p) => /(?:^|\.)(?:pan|yun|eyun)\.baidu\.com$/.test(h) && (p.startsWith('/s/') || p.startsWith('/share/init')) },
  { provider: 'quark', label: '夸克网盘', test: (h) => /(?:^|\.)(?:pan\.)?quark\.cn$/.test(h) },
  { provider: 'alipan', label: '阿里云盘', test: (h) => /(?:^|\.)(?:alipan|aliyundrive)\.com$/.test(h) },
  { provider: '123pan', label: '123云盘', test: (h) => /(?:^|\.)(?:123pan\.(?:com|cn)|123684\.com|123865\.com|123912\.com|123592\.com)$/.test(h) },
  { provider: 'lanzou', label: '蓝奏云', test: (h) => /(?:lanzou[a-z0-9]*|lanzn|woozooo)\.com$/.test(h) },
  { provider: 'weiyun', label: '微云', test: (h) => /(?:^|\.)(?:share\.)?weiyun\.com$/.test(h) },
  { provider: '189cloud', label: '天翼云盘', test: (h) => /(?:^|\.)cloud\.189\.cn$/.test(h) },
  { provider: '139cloud', label: '移动云盘', test: (h) => /(?:^|\.)(?:caiyun|yun)\.139\.com$/.test(h) },
  { provider: 'uc', label: 'UC网盘', test: (h) => /(?:^|\.)(?:drive|fast)\.uc\.cn$/.test(h) },
  { provider: 'thunder', label: '迅雷云盘', test: (h) => /(?:^|\.)pan\.xunlei\.com$/.test(h) },
  { provider: 'pikpak', label: 'PikPak', test: (h) => /(?:^|\.)(?:mypikpak\.com|pikpak\.me)$/.test(h) },
  { provider: 'jianguoyun', label: '坚果云', test: (h) => /(?:^|\.)jianguoyun\.com$/.test(h) },
  { provider: 'ctfile', label: '城通网盘', test: (h) => /(?:^|\.)(?:ctfile\.com|474b\.com|545c\.com|pipipan\.com)$/.test(h) },
  { provider: 'wenshushu', label: '文叔叔', test: (h) => /(?:^|\.)(?:wenshushu\.cn|ws28\.cn)$/.test(h) },
  { provider: 'cowtransfer', label: '奶牛快传', test: (h) => /(?:^|\.)cowtransfer\.com$/.test(h) },
  { provider: 'feishu', label: '飞书云文档', test: (h, p) => /(?:^|\.)feishu\.cn$/.test(h) && /^\/(?:file|drive)\//.test(p) },
  { provider: 'qqdocs', label: '腾讯文档', test: (h) => /(?:^|\.)docs\.qq\.com$/.test(h) },
  { provider: 'kdocs', label: '金山文档', test: (h) => /(?:^|\.)kdocs\.cn$/.test(h) },
  { provider: 'mega', label: 'MEGA', test: (h) => /(?:^|\.)(?:mega\.nz|mega\.co\.nz)$/.test(h) },
  { provider: 'onedrive', label: 'OneDrive', test: (h) => /(?:^|\.)(?:1drv\.ms|onedrive\.live\.com)$/.test(h) || /\.sharepoint\.com$/.test(h) },
  { provider: 'mediafire', label: 'MediaFire', test: (h, p) => /(?:^|\.)mediafire\.com$/.test(h) && /^\/file/.test(p) },
  { provider: 'gofile', label: 'Gofile', test: (h, p) => /(?:^|\.)gofile\.io$/.test(h) && /^\/d\//.test(p) },
  { provider: 'send', label: '临时文件站', test: (h) => /(?:^|\.)(?:send\.vis\.ee|wormhole\.app)$/.test(h) },
  { provider: 'gdrive', label: 'Google Drive', test: (h, p) => h === 'drive.google.com' && p.includes('/folders/') },
]

const OBJECT_STORAGE_HOST_RE = /(?:\.aliyuncs\.com$|\.myqcloud\.com$|\.obs\.[^.]+\.myhuaweicloud\.com$|\.s3(?:[.-][^.]*)?\.amazonaws\.com$|\.r2\.dev$|\.qiniucdn\.com$|\.bkt\.clouddn\.com$|^files\.catbox\.moe$)/i

function stripTrailingPunct(raw) {
  return String(raw ?? '').replace(/[),.;:!?，。；：！？】》」』]+$/g, '')
}

function isPrivateOrLocalHost(hostname) {
  const h = String(hostname ?? '').toLowerCase()
  if (!h || h === 'localhost' || h.endsWith('.local') || h === '::1' || h === '[::1]') return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  if (a === 127 || a === 10 || a === 0) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  return false
}

export function isBaiduPanUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim())
    return /(?:^|\.)(?:pan|yun|eyun)\.baidu\.com$/i.test(parsed.hostname)
  } catch {
    return false
  }
}

export function matchCloudProvider(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim())
    const h = parsed.hostname.toLowerCase()
    const p = parsed.pathname
    for (const rule of CLOUD_PROVIDER_RULES) {
      if (rule.test(h, p)) return { provider: rule.provider, providerLabel: rule.label }
    }
    return null
  } catch {
    return null
  }
}

export function isCloudShareUrl(rawUrl) {
  return Boolean(matchCloudProvider(rawUrl))
}

function extractPwdFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    const p = parsed.searchParams.get('pwd') || parsed.searchParams.get('code') || parsed.searchParams.get('password') || ''
    return /^[A-Za-z0-9]{4,8}$/.test(p) && !BAD_PWD_WORDS.has(p.toLowerCase()) ? p : ''
  } catch {
    return ''
  }
}

export function buildUrlWithPwd(rawUrl, pwd = '') {
  const cleanUrl = stripTrailingPunct(rawUrl)
  const cleanPwd = String(pwd ?? '').trim()
  if (!cleanPwd) return cleanUrl
  const info = matchCloudProvider(cleanUrl)
  if (!info || !['baidu', 'quark', '123pan', 'alipan'].includes(info.provider)) return cleanUrl
  try {
    const parsed = new URL(cleanUrl)
    if (!parsed.searchParams.get('pwd')) parsed.searchParams.set('pwd', cleanPwd)
    return parsed.href
  } catch {
    return cleanUrl
  }
}

function extractNearPwd(src, matchIndex, matchLen, provider) {
  let afterSlice = src.slice(matchIndex + matchLen, matchIndex + matchLen + 150)
  const nextUrlIdx = afterSlice.search(/https?:\/\//i)
  if (nextUrlIdx !== -1) afterSlice = afterSlice.slice(0, nextUrlIdx)
  let beforeSlice = src.slice(Math.max(0, matchIndex - 90), matchIndex)
  if (/https?:\/\//i.test(beforeSlice)) beforeSlice = ''
  const mAfter = PWD_LABEL_RE.exec(afterSlice)
  if (mAfter && !BAD_PWD_WORDS.has(mAfter[1].toLowerCase())) return mAfter[1]
  const mBefore = PWD_LABEL_RE.exec(beforeSlice)
  if (mBefore && !BAD_PWD_WORDS.has(mBefore[1].toLowerCase())) return mBefore[1]
  if (['baidu', 'quark', '123pan'].includes(provider)) {
    const shortAfter = /^[ \t]+([A-Za-z0-9]{4})(?![A-Za-z0-9])/.exec(afterSlice)
    if (shortAfter) {
      const tok = shortAfter[1]
      if (/[0-9]/.test(tok) && /[A-Za-z]/.test(tok) && !BAD_PWD_WORDS.has(tok.toLowerCase())) return tok
    }
  }
  return ''
}

/**
 * Extract 20+ domestic & international cloud-share links + extraction codes from free text.
 */
export function extractCloudLinks(text) {
  const src = String(text ?? '')
  if (!src) return []
  const byKey = new Map()
  URL_IN_TEXT_RE.lastIndex = 0
  let m
  while ((m = URL_IN_TEXT_RE.exec(src)) !== null) {
    const url = stripTrailingPunct(m[0])
    const info = matchCloudProvider(url)
    if (!info) continue
    let pwd = extractPwdFromUrl(url)
    if (!pwd) pwd = extractNearPwd(src, m.index, m[0].length, info.provider)
    const urlWithPwd = buildUrlWithPwd(url, pwd)
    const shareText = pwd ? `链接: ${urlWithPwd} 提取码: ${pwd}` : urlWithPwd
    let baseKey = url
    try {
      const u = new URL(url)
      u.hash = ''
      baseKey = `${u.origin}${u.pathname}${u.searchParams.get('surl') ? `?surl=${u.searchParams.get('surl')}` : ''}`
    } catch { /* keep raw */ }
    const existing = byKey.get(baseKey)
    if (!existing || (!existing.pwd && pwd)) {
      byKey.set(baseKey, {
        provider: info.provider,
        providerLabel: info.providerLabel,
        url,
        urlWithPwd,
        pwd,
        shareText,
      })
    }
  }
  return [...byKey.values()]
}

/**
 * Normalize a direct-download cloud/attachment URL if supported (GDrive, Dropbox, Pixeldrain, GitHub blob).
 */
export function normalizeDirectDownloadUrl(rawUrl) {
  const url = stripTrailingPunct(rawUrl)
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (isPrivateOrLocalHost(parsed.hostname)) return null
  if (isCloudShareUrl(url)) return null

  const h = parsed.hostname.toLowerCase()
  const p = parsed.pathname

  // Google Drive file URLs -> direct export download
  if (h === 'drive.google.com') {
    const mFile = /\/file\/d\/([A-Za-z0-9_-]{10,})/.exec(p)
    const idParam = parsed.searchParams.get('id')
    if (mFile) {
      return {
        provider: 'gdrive',
        providerLabel: 'Google Drive',
        originalUrl: url,
        url: `https://drive.google.com/uc?export=download&id=${mFile[1]}`,
        fallbackToCloud: true,
      }
    }
    if ((p === '/open' || p === '/uc') && idParam && /^[A-Za-z0-9_-]{10,}$/.test(idParam)) {
      return {
        provider: 'gdrive',
        providerLabel: 'Google Drive',
        originalUrl: url,
        url: `https://drive.google.com/uc?export=download&id=${idParam}`,
        fallbackToCloud: true,
      }
    }
    return null
  }

  // Dropbox -> dl=1
  if (/(?:^|\.)dropbox\.com$/.test(h) && (p.startsWith('/s/') || p.startsWith('/scl/fi/'))) {
    parsed.searchParams.set('dl', '1')
    return {
      provider: 'dropbox',
      providerLabel: 'Dropbox',
      originalUrl: url,
      url: parsed.href,
      fallbackToCloud: true,
    }
  }

  // Pixeldrain -> /api/file/<id>
  if (h === 'pixeldrain.com') {
    const mPd = /^\/u\/([A-Za-z0-9_-]+)/.exec(p)
    if (mPd) {
      return {
        provider: 'pixeldrain',
        providerLabel: 'Pixeldrain',
        originalUrl: url,
        url: `https://pixeldrain.com/api/file/${mPd[1]}`,
        fallbackToCloud: false,
      }
    }
  }

  // GitHub blob -> raw.githubusercontent.com
  if (h === 'github.com') {
    const mBlob = /^\/([^/]+)\/([^/]+)\/blob\/([^/]+)\/(.+)$/.exec(p)
    if (mBlob) {
      return {
        provider: 'github',
        providerLabel: 'GitHub',
        originalUrl: url,
        url: `https://raw.githubusercontent.com/${mBlob[1]}/${mBlob[2]}/${mBlob[3]}/${mBlob[4]}`,
        fallbackToCloud: false,
      }
    }
    if (/^\/[^/]+\/[^/]+\/releases\/download\//.test(p)) {
      return {
        provider: 'github',
        providerLabel: 'GitHub Release',
        originalUrl: url,
        url,
        fallbackToCloud: false,
      }
    }
  }
  if (h === 'raw.githubusercontent.com') {
    return {
      provider: 'github',
      providerLabel: 'GitHub Raw',
      originalUrl: url,
      url,
      fallbackToCloud: false,
    }
  }

  // Gitee raw / releases
  if (h === 'gitee.com' && (/\/raw\//.test(p) || /\/releases\/download\//.test(p))) {
    return {
      provider: 'gitee',
      providerLabel: 'Gitee',
      originalUrl: url,
      url,
      fallbackToCloud: false,
    }
  }

  // Object storage / Catbox direct links
  if (OBJECT_STORAGE_HOST_RE.test(h) && p.length > 1) {
    return {
      provider: 'oss',
      providerLabel: '对象存储直链',
      originalUrl: url,
      url,
      fallbackToCloud: false,
    }
  }

  // Any public URL with an explicit CTF attachment extension
  if (ATTACHMENT_EXT_RE.test(p)) {
    return {
      provider: 'direct',
      providerLabel: '直链附件',
      originalUrl: url,
      url,
      fallbackToCloud: false,
    }
  }

  return null
}

/**
 * Extract auto-downloadable direct cloud/attachment links from free text.
 */
export function extractDirectAttachmentUrls(text) {
  const src = String(text ?? '')
  if (!src) return []
  const seen = new Set()
  const out = []
  URL_IN_TEXT_RE.lastIndex = 0
  let m
  while ((m = URL_IN_TEXT_RE.exec(src)) !== null) {
    const norm = normalizeDirectDownloadUrl(m[0])
    if (!norm) continue
    if (seen.has(norm.url)) continue
    seen.add(norm.url)
    out.push(norm)
    if (out.length >= 20) break
  }
  return out
}

function inferChallengeCategory({ title = '', description = '', filenames = [] }) {
  const blob = `${title}\n${description}\n${(filenames || []).join(' ')}`.toLowerCase()
  const scores = { Web: 0, Pwn: 0, Re: 0, Crypto: 0, Misc: 0, Forensics: 0, Mobile: 0, OSINT: 0 }
  const bump = (cat, words, w = 2) => {
    for (const kw of words) {
      if (blob.includes(kw)) scores[cat] += w
    }
  }
  bump('Pwn', ['pwn', 'bof', 'buffer overflow', 'heap', 'glibc', 'libc', 'rop', 'ret2', 'shellcode', 'format string', 'uaf', 'seccomp', 'canary', 'nc ', 'ncat ', 'qemu', 'kernel'], 2)
  bump('Web', ['web', 'sql', 'sqli', 'xss', 'ssrf', 'ssti', 'xxe', 'php', 'flask', 'django', 'spring', 'node', 'cookie', 'jwt', 'upload', 'lfi', 'rce', 'api', 'http://', 'https://', 'waf', 'csrf'], 2)
  bump('Re', ['reverse', '逆向', '.exe', '.dll', '.sys', 'pe ', 'elf', 'ida', 'ghidra', 'pyc', 'pyinstaller', 'wasm', 'upx', 'veh', 'unpack', 'vm', 'bytecode', 'godot', 'rust', 'nuitka'], 2)
  bump('Crypto', ['crypto', '密码', 'rsa', 'aes', 'des', 'sm2', 'sm4', 'ecc', 'ecdsa', 'lattice', 'lll', 'lwe', 'coppersmith', 'lfsr', 'lcg', 'mt19937', 'ckks', 'bfv', 'mod ', 'prime', 'cipher', 'hash'], 2)
  bump('Forensics', ['forensics', '取证', 'volatility', '.vmem', '.raw', '.mem', '.evtx', '.pcap', '.pcapng', 'wireshark', 'tshark', 'sqlite', 'wal', 'registry', 'hive', 'disk', 'mft', 'vnc'], 2)
  bump('Misc', ['misc', '杂项', '隐写', 'steg', 'lsb', 'zsteg', 'png', 'jpg', 'bmp', 'wav', 'audio', 'qr', 'barcode', 'base64', 'zip', '伪加密', '盲水印', 'watermark', 'osint'], 1.5)
  bump('Mobile', ['apk', 'android', 'ios', 'ipa', 'frida', 'jadx', 'smali', 'webview', 'dex', 'flutter'], 3)
  bump('OSINT', ['osint', '社工', '经纬度', '坐标', '定位', '地标', 'whois', '航班', '街景'], 3)
  if (/\.pcap|\.pcapng/.test(blob)) scores.Forensics += 2
  if (/\.apk|\.ipa/.test(blob)) scores.Mobile += 4
  if (/\.exe|\.dll|\.sys/.test(blob)) scores.Re += 2
  if (/\b(?:libc|ld-linux)\b/.test(blob)) scores.Pwn += 4

  let bestCat = ''
  let bestScore = 0
  let total = 0
  for (const [k, v] of Object.entries(scores)) {
    total += v
    if (v > bestScore) {
      bestScore = v
      bestCat = k
    }
  }
  if (bestScore < 2) return null
  return { category: bestCat, confidence: Number(Math.min(0.98, bestScore / Math.max(4, total)).toFixed(2)) }
}

/**
 * Universal challenge metadata auto-recognizer (cloud links, direct URLs, remote endpoints, archive passwords, flag format, category).
 */
export function extractChallengeMetadata({ title = '', description = '', filenames = [] } = {}) {
  const text = String(description ?? '')
  const cloudLinks = extractCloudLinks(text)
  const directUrls = extractDirectAttachmentUrls(text)

  const archivePasswords = []
  ARCHIVE_PWD_RE.lastIndex = 0
  let pm
  while ((pm = ARCHIVE_PWD_RE.exec(text)) !== null) {
    const val = stripTrailingPunct(pm[1]).trim()
    if (val && !archivePasswords.includes(val)) archivePasswords.push(val)
    if (archivePasswords.length >= 10) break
  }

  let flagFormat = ''
  FLAG_FMT_RE.lastIndex = 0
  let fm
  while ((fm = FLAG_FMT_RE.exec(text)) !== null) {
    const cand = (fm[1] || fm[2] || '').trim()
    if (cand && cand.length >= 5) {
      flagFormat = cand
      break
    }
  }

  const remoteEndpoints = []
  const seenRemote = new Set()
  REMOTE_CMD_RE.lastIndex = 0
  let rm
  while ((rm = REMOTE_CMD_RE.exec(text)) !== null) {
    const val = rm[0].trim()
    if (!seenRemote.has(val)) {
      seenRemote.add(val)
      remoteEndpoints.push(val)
    }
  }
  URL_IN_TEXT_RE.lastIndex = 0
  let um
  while ((um = URL_IN_TEXT_RE.exec(text)) !== null) {
    const u = stripTrailingPunct(um[0])
    if (isCloudShareUrl(u) || normalizeDirectDownloadUrl(u)) continue
    try {
      const parsed = new URL(u)
      if ((parsed.port && !['80', '443'].includes(parsed.port)) || isPrivateOrLocalHost(parsed.hostname)) {
        if (!seenRemote.has(u)) {
          seenRemote.add(u)
          remoteEndpoints.push(u)
        }
      }
    } catch { /* ignore */ }
  }

  return {
    cloudLinks,
    directUrls,
    remoteEndpoints: remoteEndpoints.slice(0, 10),
    suggestNeedsRemote: remoteEndpoints.length > 0,
    archivePasswords,
    flagFormat,
    inferredCategory: inferChallengeCategory({ title, description: text, filenames }),
  }
}

export function isIncompleteDownloadName(name) {
  const n = String(name ?? '')
  if (!n || n.startsWith('.')) return true
  return INCOMPLETE_EXT_RE.test(n)
}

function findInPath(cmdName) {
  const envPath = String(process.env.PATH ?? '')
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue
    for (const ext of exts) {
      const candidate = path.join(dir, `${cmdName}${ext}`)
      try {
        if (fs.statSync(candidate).isFile()) return candidate
      } catch { /* ignore */ }
    }
  }
  return null
}

function realDirOrNull(dir) {
  try {
    const p = path.resolve(String(dir ?? '').trim())
    if (!p) return null
    if (fs.statSync(p).isDirectory()) return fs.realpathSync.native(p)
  } catch { /* ignore */ }
  return null
}

function queryRegProtocolExe(proto) {
  if (process.platform !== 'win32') return { registered: false, exe: null }
  try {
    const out = execFileSync('reg', ['query', `HKCR\\${proto}\\shell\\open\\command`, '/ve'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    if (out.includes('REG_')) {
      const m = /"([^"]+\.exe)"/i.exec(out) || /([A-Za-z]:\\[^\r\n]+?\.exe)/i.exec(out)
      return { registered: true, exe: m ? m[1] : null }
    }
  } catch { /* not installed */ }
  return { registered: false, exe: null }
}

function firstExistingFile(paths) {
  for (const c of paths) {
    if (!c) continue
    try {
      if (fs.statSync(c).isFile()) return c
    } catch { /* ignore */ }
  }
  return null
}

/**
 * Detect ALL installed local cloud-drive desktop clients & download directories (Baidu, Quark, AliyunDrive, OneDrive, 123pan, Thunder, Browser Downloads).
 */
function _buildDetectCloudArgs(customDirs = []) {
  const args = ['detect-cloud']
  for (const d of Array.isArray(customDirs) ? customDirs : []) {
    const s = String(d ?? '').trim()
    if (s) args.push('--custom-dir', s)
  }
  return args
}

export async function detectLocalCloudClientsAsync(customDirs = []) {
  const native = await runNativeJsonAsync(_buildDetectCloudArgs(customDirs), 5000)
  if (native && native.clients) return native
  return detectLocalCloudClients(customDirs)
}

export function detectLocalCloudClients(customDirs = []) {
  const native = runNativeJsonSync(_buildDetectCloudArgs(customDirs), 4000)
  if (native && native.clients) return native
  const appData = process.env.APPDATA || ''
  const localAppData = process.env.LOCALAPPDATA || ''

  const specs = [
    {
      provider: 'baidu',
      label: '百度网盘',
      protos: ['baiduyunguanjia', 'bdnetdisk'],
      envExe: process.env.DSH_BAIDU_NETDISK_EXE || '',
      siblingExe: 'BaiduNetdisk.exe',
      fallbacks: [
        'E:\\百度网盘\\BaiduNetdisk\\BaiduNetdisk.exe',
        'D:\\BaiduNetdisk\\BaiduNetdisk.exe',
        'C:\\Program Files\\Baidu\\BaiduNetdisk\\BaiduNetdisk.exe',
        'C:\\Program Files (x86)\\Baidu\\BaiduNetdisk\\BaiduNetdisk.exe',
        appData ? path.join(appData, 'baidu', 'BaiduNetdisk', 'BaiduNetdisk.exe') : '',
      ],
    },
    {
      provider: 'quark',
      label: '夸克网盘',
      protos: ['quarkclouddrive', 'quark'],
      siblingExe: 'quark_cloud_drive.exe',
      fallbacks: [
        'D:\\QuarkCloudDrive\\quark_cloud_drive.exe',
        'E:\\QuarkCloudDrive\\quark_cloud_drive.exe',
        'C:\\Program Files\\QuarkCloudDrive\\quark_cloud_drive.exe',
        localAppData ? path.join(localAppData, 'Programs', 'QuarkCloudDrive', 'quark_cloud_drive.exe') : '',
      ],
    },
    {
      provider: 'alipan',
      label: '阿里云盘',
      protos: ['smartdrive', 'aliyundrive', 'alipan'],
      siblingExe: 'aDrive.exe',
      fallbacks: [
        'D:\\阿里云盘\\aDrive\\aDrive.exe',
        'E:\\阿里云盘\\aDrive\\aDrive.exe',
        localAppData ? path.join(localAppData, 'Programs', 'aDrive', 'aDrive.exe') : '',
      ],
    },
    {
      provider: '123pan',
      label: '123云盘',
      protos: ['pan123'],
      siblingExe: '123pan.exe',
      fallbacks: [
        localAppData ? path.join(localAppData, 'Programs', '123pan', '123pan.exe') : '',
        'D:\\123pan\\123pan.exe',
      ],
    },
    {
      provider: 'onedrive',
      label: 'OneDrive',
      protos: ['odopen'],
      siblingExe: 'OneDrive.exe',
      fallbacks: [
        'C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe',
        localAppData ? path.join(localAppData, 'Microsoft', 'OneDrive', 'OneDrive.exe') : '',
      ],
    },
  ]

  const clients = {}
  const installedClients = []
  for (const spec of specs) {
    let registered = false
    const cands = []
    if (spec.envExe) cands.push(spec.envExe)
    for (const pr of spec.protos) {
      const r = queryRegProtocolExe(pr)
      if (r.registered) registered = true
      if (r.exe) {
        if (spec.siblingExe) cands.push(path.join(path.dirname(r.exe), spec.siblingExe))
        cands.push(r.exe)
      }
    }
    cands.push(...spec.fallbacks)
    const exePath = firstExistingFile(cands)
    const installed = Boolean(exePath || registered)
    clients[spec.provider] = { provider: spec.provider, label: spec.label, installed, exePath, protocolRegistered: registered }
    if (installed) installedClients.push(clients[spec.provider])
  }

  const normalizedCustom = []
  const seen = new Set()
  const allDirs = []
  const pushDir = (d, isCustom = false) => {
    const real = realDirOrNull(d)
    if (!real) return
    const key = process.platform === 'win32' ? real.toLowerCase() : real
    if (seen.has(key)) return
    seen.add(key)
    allDirs.push(real)
    if (isCustom) normalizedCustom.push(real)
  }

  for (const d of Array.isArray(customDirs) ? customDirs : []) pushDir(d, true)
  if (process.platform === 'win32') {
    for (const d of [
      'E:\\BaiduNetdiskDownload', 'D:\\BaiduNetdiskDownload', 'C:\\BaiduNetdiskDownload',
      'D:\\夸克下载', 'E:\\夸克下载', 'D:\\QuarkCloudDriveDownload', 'E:\\QuarkCloudDriveDownload',
      'D:\\aDriveDownload', 'E:\\aDriveDownload', 'D:\\AliyunDriveDownload', 'E:\\AliyunDriveDownload',
      'D:\\123panDownload', 'E:\\123panDownload',
      'E:\\迅雷下载', 'D:\\迅雷下载',
      path.join(os.homedir(), 'Downloads', 'BaiduNetdiskDownload'),
      path.join(os.homedir(), 'Downloads'),
    ]) pushDir(d)
    // Safe bounded top-level check for browser download dirs on C/D/E
    for (const drive of ['C:\\', 'D:\\', 'E:\\']) {
      try {
        for (const entry of fs.readdirSync(drive, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          if (/(?:火狐下载|浏览器下载|chromedownload|edgedownload|quarkdownload)/i.test(entry.name)) {
            pushDir(path.join(drive, entry.name))
          }
        }
      } catch { /* ignore unreadable drive */ }
    }
  } else {
    pushDir(path.join(os.homedir(), 'Downloads'))
  }

  const cliTool = findInPath('BaiduPCS-Go') || findInPath('baidupcs-go') || findInPath('bypy') || null
  const bd = clients.baidu || { installed: false, exePath: null, protocolRegistered: false }

  return {
    installed: bd.installed,
    exePath: bd.exePath,
    protocolRegistered: bd.protocolRegistered,
    clients,
    installedClients,
    downloadDirs: allDirs,
    customDirs: normalizedCustom,
    primaryDownloadDir: allDirs[0] || null,
    cliTool,
  }
}

export function detectLocalBaiduNetdisk(customDirs = []) {
  return detectLocalCloudClients(customDirs)
}

function folderStatsBounded(dirPath, depth = 0) {
  let size = 0
  let hasIncomplete = false
  let fileCount = 0
  if (depth > 2) return { size, hasIncomplete, fileCount }
  let entries = []
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return { size, hasIncomplete, fileCount }
  }
  for (const entry of entries.slice(0, 120)) {
    if (isIncompleteDownloadName(entry.name)) {
      if (!entry.name.startsWith('.')) hasIncomplete = true
      continue
    }
    const full = path.join(dirPath, entry.name)
    try {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '__pycache__') continue
        const sub = folderStatsBounded(full, depth + 1)
        size += sub.size
        fileCount += sub.fileCount
        if (sub.hasIncomplete) hasIncomplete = true
      } else if (entry.isFile()) {
        size += fs.statSync(full).size
        fileCount += 1
      }
    } catch { /* ignore */ }
  }
  return { size, hasIncomplete, fileCount }
}

function titleMatches(name, challengeTitle) {
  const title = String(challengeTitle ?? '').trim().toLowerCase()
  if (!title) return false
  const n = String(name ?? '').toLowerCase()
  if (n.includes(title)) return true
  const tokens = title.split(/[\s_\-/:·()[\]]+/).filter(t => t.length >= 2)
  return tokens.some(tok => n.includes(tok))
}

export async function scanBaiduDownloadDirsAsync(dirs, { limit = 30, challengeTitle = '' } = {}) {
  const list = Array.isArray(dirs) ? dirs.map(d => String(d ?? '').trim()).filter(Boolean) : []
  if (!list.length) return []
  const args = ['scan-downloads', '--dirs-json', JSON.stringify(list), '--limit', String(Math.max(1, Number(limit) || 30))]
  if (challengeTitle) args.push('--title', String(challengeTitle))
  const native = await runNativeJsonAsync(args, 6000)
  if (native && Array.isArray(native.items)) return native.items
  return scanBaiduDownloadDirs(list, { limit, challengeTitle })
}

export function scanBaiduDownloadDirs(dirs, { limit = 30, challengeTitle = '' } = {}) {
  const items = []
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    const realRoot = realDirOrNull(dir)
    if (!realRoot) continue
    let entries = []
    try {
      entries = fs.readdirSync(realRoot, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (isIncompleteDownloadName(entry.name)) continue
      const full = path.join(realRoot, entry.name)
      try {
        const st = fs.statSync(full)
        const isDir = st.isDirectory()
        if (!isDir && !st.isFile()) continue
        let size = st.size
        let hasIncomplete = false
        let fileCount = 1
        if (isDir) {
          const fsb = folderStatsBounded(full, 0)
          size = fsb.size
          hasIncomplete = fsb.hasIncomplete
          fileCount = fsb.fileCount
        }
        if (hasIncomplete) continue
        items.push({
          name: entry.name,
          path: full,
          dirRoot: realRoot,
          isDir,
          fileCount,
          size,
          mtimeMs: st.mtimeMs,
          mtimeIso: new Date(st.mtimeMs).toISOString(),
          matchesTitle: titleMatches(entry.name, challengeTitle),
        })
      } catch { /* ignore */ }
    }
  }
  items.sort((a, b) => (Number(b.matchesTitle) - Number(a.matchesTitle)) || (b.mtimeMs - a.mtimeMs))
  return items.slice(0, Math.max(1, Number(limit) || 30))
}

/**
 * Copy share link + extraction code to clipboard, open URL in default browser (with auto-fill pwd when supported),
 * and wake the matching local cloud-drive client (Baidu / Quark / AliyunDrive / 123pan).
 */
export function openCloudShareInLocalClient({ url, pwd = '', provider = '', exePath = null, clients = null } = {}) {
  const resolvedProvider = provider || matchCloudProvider(url)?.provider || 'cloud'
  const urlWithPwd = buildUrlWithPwd(url, pwd)
  let parsed
  try {
    parsed = new URL(urlWithPwd)
  } catch {
    throw new Error(`无效的网盘链接：${url}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http/https 网盘链接：${parsed.protocol}`)
  }
  const shareText = pwd ? `链接: ${parsed.href} 提取码: ${pwd}` : parsed.href
  const targetExe = (clients && clients[resolvedProvider]?.exePath) || (resolvedProvider === 'baidu' ? exePath : null)

  if (process.platform === 'win32') {
    try {
      const clipChild = spawn('powershell.exe', ['-NoProfile', '-Command', 'Set-Clipboard -Value ([Console]::In.ReadToEnd().TrimEnd("`r","`n"))'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        detached: true,
        windowsHide: true,
      })
      clipChild.on('error', () => {})
      clipChild.stdin.end(shareText, 'utf8')
      clipChild.unref()
    } catch { /* best effort */ }
    try {
      const openChild = spawn('cmd.exe', ['/c', 'start', '', parsed.href], {
        stdio: 'ignore',
        detached: true,
        windowsHide: true,
      })
      openChild.on('error', () => {})
      openChild.unref()
    } catch { /* best effort */ }
    if (targetExe && fs.existsSync(targetExe)) {
      try {
        const clientChild = spawn(targetExe, [], {
          stdio: 'ignore',
          detached: true,
        })
        clientChild.on('error', () => {})
        clientChild.unref()
      } catch { /* best effort */ }
    }
  } else {
    const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open'
    try {
      const openChild = spawn(cmd, [parsed.href], { stdio: 'ignore', detached: true })
      openChild.on('error', () => {})
      openChild.unref()
    } catch { /* best effort */ }
  }
  return { opened: true, provider: resolvedProvider, launchedClient: Boolean(targetExe), urlWithPwd: parsed.href, shareText }
}

export function openBaiduShareInLocalClient(opts = {}) {
  return openCloudShareInLocalClient({ ...opts, provider: opts.provider || 'baidu' })
}

function isInsideRoot(targetPath, rootPath) {
  const rel = path.relative(rootPath, targetPath)
  if (!rel) return true
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

function collectFilesRecursive(dirPath, depth = 0, out = []) {
  if (depth > 3 || out.length >= 100) return out
  let entries = []
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (isIncompleteDownloadName(entry.name)) continue
    if (entry.name === 'node_modules' || entry.name === '__pycache__') continue
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) collectFilesRecursive(full, depth + 1, out)
    else if (entry.isFile()) out.push(full)
    if (out.length >= 100) break
  }
  return out
}

export function copyLocalItemsToChallengeDir(sourcePaths, allowedDirs, attachDir, maxBytes = 200 * 1024 * 1024) {
  const allowedRoots = []
  for (const d of Array.isArray(allowedDirs) ? allowedDirs : []) {
    const real = realDirOrNull(d)
    if (real) allowedRoots.push(real)
  }
  if (!allowedRoots.length) {
    throw new Error('没有可用的本地网盘下载目录')
  }
  const sources = Array.isArray(sourcePaths) ? sourcePaths : [sourcePaths]
  if (!sources.length) throw new Error('请选择至少一个要导入的文件或文件夹')

  const filesToCopy = []
  for (const rawSrc of sources) {
    const candidate = path.resolve(String(rawSrc ?? '').trim())
    if (!candidate) continue
    let real
    try {
      real = fs.realpathSync.native(candidate)
    } catch {
      throw new Error(`找不到源文件或目录：${rawSrc}`)
    }
    const allowed = allowedRoots.some(root => isInsideRoot(real, root))
    if (!allowed) {
      throw new Error(`安全拦截：路径不在已授权的网盘下载目录内（${rawSrc}）`)
    }
    const st = fs.statSync(real)
    if (st.isFile()) {
      if (isIncompleteDownloadName(path.basename(real))) {
        throw new Error(`文件仍在下载中，请等待完成：${path.basename(real)}`)
      }
      filesToCopy.push(real)
    } else if (st.isDirectory()) {
      collectFilesRecursive(real, 0, filesToCopy)
    }
  }

  if (!filesToCopy.length) {
    throw new Error('所选条目中没有可导入的已完成文件')
  }

  ensureDir(attachDir)
  let totalBytes = 0
  const imported = []
  for (const srcFile of filesToCopy) {
    const st = fs.statSync(srcFile)
    if (totalBytes + st.size > maxBytes) {
      throw new Error(`导入文件总大小超过上限（${maxBytes} 字节）`)
    }
    const origName = path.basename(srcFile)
    const destName = uniqueEntryName(attachDir, safeFileName(origName, 'attachment.bin'), { file: true })
    const destPath = path.join(attachDir, destName)
    fs.copyFileSync(srcFile, destPath)
    const sha256 = crypto.createHash('sha256').update(fs.readFileSync(destPath)).digest('hex')
    totalBytes += st.size
    imported.push({
      name: origName,
      file: destName,
      size: st.size,
      sha256,
      importedFrom: srcFile,
    })
  }
  return imported
}

function snapshotDirEntries(dirs) {
  const map = new Map()
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    const realRoot = realDirOrNull(dir)
    if (!realRoot) continue
    let entries = []
    try {
      entries = fs.readdirSync(realRoot, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (isIncompleteDownloadName(entry.name)) continue
      const full = path.join(realRoot, entry.name)
      try {
        const st = fs.statSync(full)
        if (!st.isFile() && !st.isDirectory()) continue
        let size = st.size
        let hasIncomplete = false
        if (st.isDirectory()) {
          const fsb = folderStatsBounded(full, 0)
          size = fsb.size
          hasIncomplete = fsb.hasIncomplete
        }
        map.set(full, { size, mtimeMs: st.mtimeMs, isDir: st.isDirectory(), hasIncomplete })
      } catch { /* ignore */ }
    }
  }
  return map
}

export class BaiduDownloadWatcher {
  constructor({ dirs, onReady, intervalMs = 1500, ttlMs = 20 * 60 * 1000 }) {
    this.dirs = Array.isArray(dirs) ? dirs : []
    this.onReady = typeof onReady === 'function' ? onReady : () => {}
    this.intervalMs = Math.max(50, Number(intervalMs) || 1500)
    this.ttlMs = Math.max(1000, Number(ttlMs) || 20 * 60 * 1000)
    this.baseline = snapshotDirEntries(this.dirs)
    this.startedAt = Date.now()
    this.stability = new Map()
    this.importedPaths = new Set()
    this.timer = null
    this.stopped = false
    this.start()
  }

  start() {
    if (this.timer || this.stopped) return
    this.timer = setInterval(() => {
      void this.tick().catch(() => {})
    }, this.intervalMs)
    this.timer.unref?.()
  }

  async tick() {
    if (this.stopped) return
    if (Date.now() - this.startedAt > this.ttlMs) {
      this.stop()
      return
    }
    const current = snapshotDirEntries(this.dirs)
    const ready = []
    for (const [fullPath, info] of current.entries()) {
      if (this.importedPaths.has(fullPath)) continue
      if (info.hasIncomplete) {
        this.stability.delete(fullPath)
        continue
      }
      const prevBase = this.baseline.get(fullPath)
      const isNew = !prevBase
      const isUpdated = prevBase && (info.mtimeMs > prevBase.mtimeMs + 1 || info.size !== prevBase.size)
      if (!isNew && !isUpdated) continue
      const prevTrack = this.stability.get(fullPath)
      if (prevTrack && prevTrack.size === info.size && prevTrack.mtimeMs === info.mtimeMs) {
        prevTrack.ticks += 1
      } else {
        this.stability.set(fullPath, { size: info.size, mtimeMs: info.mtimeMs, ticks: 1 })
      }
      const tracked = this.stability.get(fullPath)
      if (tracked && tracked.ticks >= 2 && (info.isDir || info.size >= 0)) {
        this.importedPaths.add(fullPath)
        ready.push(fullPath)
      }
    }
    if (ready.length > 0) {
      this.stop()
      try {
        await this.onReady(ready)
      } catch { /* caller handles logging */ }
    }
  }

  stop() {
    this.stopped = true
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
