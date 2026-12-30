import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { ensureDir, safeFileName, uniqueEntryName } from './util.js'

const BINARY_EXTS = new Set([
  '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar',
  '.png', '.jpg', '.jpeg', '.pcap', '.pcapng',
  '.elf', '.exe', '.bin', '.pdf', '.docx',
  '.apk', '.so', '.img', '.raw', '.wav',
  '.mp3', '.mp4', '.pyc', '.jar', '.wasm',
])

const DEFAULT_MAX_BYTES = 200 * 1024 * 1024
const DEFAULT_USER_AGENT = 'VANGUARD-DSH-CTF/1.6.1'

function assertHttpUrl(rawUrl) {
  let parsed
  try {
    parsed = new URL(String(rawUrl ?? '').trim())
  } catch {
    throw new Error(`无效的 URL：${rawUrl}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http/https 协议：${parsed.protocol}`)
  }
  return parsed
}

function makeTimeoutSignal(timeoutMs) {
  const ms = Math.max(1000, Number(timeoutMs) || 45000)
  if (typeof AbortSignal?.timeout === 'function') {
    return { signal: AbortSignal.timeout(ms), clear: () => {} }
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error(`请求超时（${ms} ms）`)), ms)
  timer.unref?.()
  return { signal: ac.signal, clear: () => clearTimeout(timer) }
}

/**
 * Parse filename from Content-Disposition header (supports RFC 5987 filename*=UTF-8''...).
 */
export function parseContentDispositionFilename(headerValue) {
  const raw = String(headerValue ?? '').trim()
  if (!raw) return ''
  // Prefer RFC 5987 filename*
  const extMatch = /filename\*\s*=\s*([^;]+)/i.exec(raw)
  if (extMatch) {
    let val = extMatch[1].trim().replace(/^"(.*)"$/, '$1')
    const parts = /^([^']*)'[^']*'(.*)$/.exec(val)
    if (parts) val = parts[2]
    try {
      const decoded = decodeURIComponent(val)
      if (decoded.trim()) return decoded.trim()
    } catch {
      if (val.trim()) return val.trim()
    }
  }
  const stdMatch = /filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(raw)
  if (stdMatch) {
    const val = (stdMatch[1] !== undefined ? stdMatch[1].replace(/\\(.)/g, '$1') : stdMatch[2]).trim()
    if (val) return val
  }
  return ''
}

function originOf(rawUrl) {
  try {
    return assertHttpUrl(rawUrl).origin
  } catch {
    return null
  }
}

function buildHopHeaders(targetUrl, baseHeaders, credentials, adapterAuth = null) {
  const headers = {}
  const lowerKeys = new Set()
  if (baseHeaders && typeof baseHeaders === 'object') {
    for (const [k, v] of Object.entries(baseHeaders)) {
      if (v === undefined || v === null) continue
      const key = String(k).trim()
      if (!key) continue
      headers[key] = String(v)
      lowerKeys.add(key.toLowerCase())
    }
  }
  if (!lowerKeys.has('user-agent')) {
    headers['User-Agent'] = DEFAULT_USER_AGENT
  }
  const adapterOrigin = adapterAuth?.origin ? originOf(adapterAuth.origin) : null
  if (adapterOrigin && targetUrl.origin === adapterOrigin && !adapterAuth?.stale) {
    if (adapterAuth.headers && typeof adapterAuth.headers === 'object') {
      for (const [k, v] of Object.entries(adapterAuth.headers)) {
        if (v === undefined || v === null) continue
        const key = String(k).trim()
        const lk = key.toLowerCase()
        if (!key || lowerKeys.has(lk)) continue
        headers[key] = String(v)
        lowerKeys.add(lk)
      }
    }
    if (adapterAuth.cookie && !lowerKeys.has('cookie')) {
      headers['Cookie'] = String(adapterAuth.cookie)
      lowerKeys.add('cookie')
    }
  }
  const credOrigin = credentials?.url ? originOf(credentials.url) : null
  if (credOrigin && targetUrl.origin === credOrigin) {
    if (credentials.token && !lowerKeys.has('authorization')) {
      headers['Authorization'] = `Token ${credentials.token}`
    }
    if (credentials.cookie && !lowerKeys.has('cookie')) {
      headers['Cookie'] = String(credentials.cookie)
    }
  }
  return headers
}

/**
 * Fetch with manual redirect handling so Cookie/Authorization from credentials
 * or adapterAuth are only attached to hops matching their exact origin.
 */
export async function fetchWithOriginAuth(url, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body = undefined,
    credentials = null,
    adapterAuth = null,
    timeoutMs = 45000,
    maxRedirects = 5,
  } = options

  let currentUrl = assertHttpUrl(url)
  let currentMethod = String(method || 'GET').toUpperCase()
  let currentBody = body
  const redirects = []
  const { signal, clear } = makeTimeoutSignal(timeoutMs)

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const hopHeaders = buildHopHeaders(currentUrl, headers, credentials, adapterAuth)
      const fetchInit = {
        method: currentMethod,
        headers: hopHeaders,
        redirect: 'manual',
        signal,
      }
      if (currentBody !== undefined && currentBody !== null && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
        fetchInit.body = currentBody
      }
      const response = await fetch(currentUrl.href, fetchInit)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const loc = response.headers.get('location')
        if (!loc) return { response, finalUrl: currentUrl.href, redirects }
        if (hop >= maxRedirects) {
          throw new Error(`重定向次数超过上限（${maxRedirects}）`)
        }
        try { await response.body?.cancel?.() } catch { /* ignore */ }
        const nextUrl = assertHttpUrl(new URL(loc, currentUrl).href)
        redirects.push(nextUrl.href)
        currentUrl = nextUrl
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === 'POST')) {
          currentMethod = 'GET'
          currentBody = undefined
        }
        continue
      }
      return { response, finalUrl: currentUrl.href, redirects }
    }
    throw new Error(`重定向次数超过上限（${maxRedirects}）`)
  } finally {
    clear()
  }
}

function urlBasename(rawUrl) {
  try {
    const p = new URL(rawUrl).pathname
    const base = path.posix.basename(p)
    if (!base || base === '/' || base === '.') return ''
    try {
      return decodeURIComponent(base)
    } catch {
      return base
    }
  } catch {
    return ''
  }
}

/**
 * Stream an attachment URL into targetDir safely with size cap, atomic rename, SHA-256,
 * origin-scoped authentication, and text/html login-page warning detection.
 */
export async function downloadAttachmentToDir(options = {}) {
  const {
    url,
    targetDir,
    filename = '',
    headers = {},
    credentials = null,
    adapterAuth = null,
    maxBytes = DEFAULT_MAX_BYTES,
    timeoutMs = 45000,
  } = options

  assertHttpUrl(url)
  if (!targetDir) throw new Error('缺少目标目录 targetDir')

  const { response, finalUrl } = await fetchWithOriginAuth(url, {
    method: 'GET',
    headers,
    credentials,
    adapterAuth,
    timeoutMs,
  })

  if (!response.ok) {
    try { await response.body?.cancel?.() } catch { /* ignore */ }
    throw new Error(`下载附件失败：HTTP ${response.status} (${url})`)
  }

  const contentLengthRaw = response.headers.get('content-length')
  if (contentLengthRaw) {
    const declared = Number(contentLengthRaw)
    if (Number.isFinite(declared) && declared > maxBytes) {
      try { await response.body?.cancel?.() } catch { /* ignore */ }
      throw new Error(`附件大小 ${declared} 字节超过上限（${maxBytes} 字节）`)
    }
  }

  const contentType = String(response.headers.get('content-type') ?? '').trim()
  const cdName = parseContentDispositionFilename(response.headers.get('content-disposition'))
  const rawName = String(filename || '').trim() || cdName || urlBasename(finalUrl) || urlBasename(url) || 'attachment.bin'
  const cleanOriginal = safeFileName(rawName, 'attachment.bin')

  ensureDir(targetDir)
  const finalName = uniqueEntryName(targetDir, cleanOriginal, { file: true })
  const destPath = path.join(targetDir, finalName)
  const tmpPath = `${destPath}.${process.pid}.${Date.now()}.part`

  const hash = crypto.createHash('sha256')
  let size = 0
  let fd = null

  try {
    fd = fs.openSync(tmpPath, 'w')
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || !value.byteLength) continue
        size += value.byteLength
        if (size > maxBytes) {
          try { await reader.cancel?.() } catch { /* ignore */ }
          throw new Error(`附件大小超过上限（${maxBytes} 字节）`)
        }
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
        hash.update(buf)
        fs.writeSync(fd, buf)
      }
    } else {
      const ab = await response.arrayBuffer()
      const buf = Buffer.from(ab)
      size = buf.byteLength
      if (size > maxBytes) {
        throw new Error(`附件大小超过上限（${maxBytes} 字节）`)
      }
      hash.update(buf)
      fs.writeSync(fd, buf)
    }
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmpPath, destPath)
  } catch (error) {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpPath, { force: true }) } catch { /* ignore */ }
    throw error
  }

  const sha256 = hash.digest('hex')
  const extFromName = path.extname(cleanOriginal).toLowerCase()
  const extFromUrl = path.extname(urlBasename(url)).toLowerCase()
  const looksBinary = BINARY_EXTS.has(extFromName) || BINARY_EXTS.has(extFromUrl)
  const warning = (contentType.toLowerCase().includes('text/html') && looksBinary)
    ? `警告：返回类型为 ${contentType}，但文件扩展名为 ${extFromName || extFromUrl}，可能是登录页或错误页`
    : null

  return {
    ok: true,
    url: String(url),
    finalUrl,
    path: destPath,
    file: finalName,
    originalName: cleanOriginal,
    size,
    sha256,
    contentType,
    warning,
  }
}

/**
 * Submit a flag candidate via HTTP with origin pinning and credential isolation.
 */
export async function submitFlagHttp(options = {}) {
  const {
    url,
    method = 'POST',
    body = undefined,
    headers = {},
    credentials = null,
    adapterAuth = null,
    allowedOrigin = null,
    timeoutMs = 20000,
  } = options

  const parsed = assertHttpUrl(url)
  if (allowedOrigin && parsed.origin !== allowedOrigin) {
    throw new Error(`安全拦截：提交地址 origin (${parsed.origin}) 与当前平台 (${allowedOrigin}) 不一致`)
  }

  const reqHeaders = { ...(headers && typeof headers === 'object' ? headers : {}) }
  const lowerKeys = new Set(Object.keys(reqHeaders).map(k => k.toLowerCase()))
  let payload = undefined
  if (body !== undefined && body !== null) {
    if (typeof body === 'object') {
      payload = JSON.stringify(body)
      if (!lowerKeys.has('content-type')) {
        reqHeaders['Content-Type'] = 'application/json'
      }
    } else {
      payload = String(body)
    }
  }

  const { response } = await fetchWithOriginAuth(parsed.href, {
    method: String(method || 'POST').toUpperCase(),
    headers: reqHeaders,
    body: payload,
    credentials,
    adapterAuth,
    timeoutMs,
  })

  const contentType = String(response.headers.get('content-type') ?? '').trim()
  const rawText = await response.text()
  const trimmed = rawText.slice(0, 65536)
  let json = null
  if (contentType.toLowerCase().includes('json') || /^\s*[{[]/.test(trimmed)) {
    try {
      json = JSON.parse(trimmed)
    } catch {
      json = null
    }
  }

  return {
    ok: response.ok,
    status: response.status,
    contentType,
    json,
    textSnippet: rawText.slice(0, 4000),
  }
}
