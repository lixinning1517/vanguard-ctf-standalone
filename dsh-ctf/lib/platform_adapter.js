/**
 * Generic multi-platform adapter engine for @local/dsh-ctf (1.6.1-vanguard).
 *
 * Pure Node.js (zero external deps):
 * - Read-only platform fingerprinter (CTFd, GZCTF, CyberRange/ADWorld, H1ve/CTFd-Plus, Generic SPA)
 * - Origin-pinned template rendering ({{contestId}}, {{platformId}}, {{challengeId}}, {{flag}}, {{action}})
 * - Declarative response classification for flag submissions & container lifecycle polling
 * - Secret-safe adapter sanitization and UI masking
 */

const PLATFORM_PROFILES = {
  ctfd: {
    family: 'ctfd',
    label: 'CTFd',
    authHint: 'API Token: `Authorization: Token <token>` (or Bearer / Session Cookie + `CSRF-Token` nonce)',
    apiHint: {
      listChallenges: 'GET /api/v1/challenges',
      challengeDetail: 'GET /api/v1/challenges/{id}',
      submitFlag: 'POST /api/v1/challenges/attempt  body: {"challenge_id": id, "submission": flag}',
      container: 'CTFd-Whale/Owl/Dynamic (if installed): /api/v1/plugins/ctfd-whale/container?challenge_id={id} or /api/v1/plugins/dynamic_challenges/...',
    },
    acceptHints: 'success === true && data.status === "correct" | "already_solved"',
  },
  gzctf: {
    family: 'gzctf',
    label: 'GZCTF',
    authHint: 'Session Cookie (GZCTF_Token) or JWT Cookie from POST /api/account/login',
    apiHint: {
      listGames: 'GET /api/game',
      listChallenges: 'GET /api/game/{gameId}/challenges',
      challengeDetail: 'GET /api/game/{gameId}/challenges/{challengeId}',
      submitFlag: 'POST /api/game/{gameId}/challenges/{challengeId}  body: {"flag": flag}',
      container: 'POST / DELETE /api/game/{gameId}/challenges/{challengeId}/container',
    },
    acceptHints: 'HTTP 200 and response status/result === "Accepted" | "Correct" (check actual JSON)',
  },
  cyberrange: {
    family: 'cyberrange',
    label: 'CyberRange / ADWorld',
    authHint: 'Login POST /api/mp/auth/login (may encrypt password via DES-ECB/RSA in frontend bundle) -> `Authorization: JWT <token>` AND `Cookie: cr_jwttoken=<token>`',
    apiHint: {
      listContests: 'GET /api/ct/web/jeopardy_race/race/?timeover=0',
      summary: 'GET /api/ct/web/jeopardy_race/race/{raceId}/summary/checkpoints/',
      listChallenges: 'GET /api/ct/web/jeopardy_race/race/{raceId}/checkpoints/?direction={dir}',
      challengeDetail: 'GET /api/ct/web/jeopardy_race/race/{raceId}/checkpoints/{checkpointId}/',
      submitFlag: 'POST /api/ct/web/jeopardy_race/race/{raceId}/flag/  body: {"checkpoint_id": id, "flag": flag}',
      containerStart: 'POST /api/ct/web/jeopardy_race/race/{raceId}/scenes/  body: {"checkpoint_id": id}',
      containerStop: 'DELETE /api/ct/web/jeopardy_race/race/{raceId}/scenes/  body: {"checkpoint_id": id}',
    },
    acceptHints: 'data.is_pass === true (check business `code` == "AD-000000", not just HTTP 200)',
  },
  h1ve: {
    family: 'h1ve',
    label: 'H1ve / CTFd-Plus / Domestic CTF',
    authHint: 'Check Cookie/CSRF-Token or Bearer JWT in browser network panel / JS bundle',
    apiHint: {
      listChallenges: 'GET /api/v1/challenges or platform REST endpoint',
      submitFlag: 'POST /api/v1/challenges/attempt or discovered submit endpoint',
      container: 'Discover dynamic container plugin endpoint (whale/owl/frog/k8s)',
    },
    acceptHints: 'Verify exact JSON fields on first submit and save via ctf_platform_save_adapter',
  },
  generic: {
    family: 'generic',
    label: 'Generic / Custom CTF Platform',
    authHint: 'Inspect login form/JS bundle once, save auth headers & cookie via ctf_platform_save_adapter',
    apiHint: {
      strategy: '1) Fetch SPA HTML + 1-2 main JS bundles once; 2) Login once & save auth + REST templates via ctf_platform_save_adapter; 3) Use ctf_download_attachment / ctf_platform_http (no repeated shell re-logins).',
    },
    acceptHints: 'Inspect first response JSON and save declarative acceptRules/rejectRules/authErrorCodes',
  },
}

const DEFAULT_AUTH_ERROR_STATUSES = [401, 403]
const DEFAULT_AUTH_ERROR_CODES = ['AD-002003', 'AD-002004', 'AD-002005', 'AD-002006', 'MP-401', 'MP-000401', 'UNAUTHORIZED', 'TOKEN_EXPIRED']
const DEFAULT_AUTH_ERROR_RE = /(unauthorized|token[\s_-]*expired|invalid[\s_-]*token|not[\s_-]*logged|please[\s_-]*log\s*in|未登录|登录失效|登录已过期|身份验证失败|令牌失效)/i
const DEFAULT_QUOTA_ERROR_CODES = ['AD-071003', 'QUOTA_EXCEEDED', 'SCENE_LIMIT']
const DEFAULT_QUOTA_ERROR_RE = /(场景数量.*上限|场景.*上限|已达.*上限|达到上限|请关闭其他场景|number\s+of\s+scenes.*(?:maximum|limit)|reached\s+the\s+maximum|please\s+close\s+other\s+scenes|container\s*limit|instance\s*limit|too\s*many\s*(containers?|instances?|scenes?)|quota\s*exceeded)/i
const NON_ENDPOINT_URL_RE = /(\/practice_attachment\/|\/static\/|\.(?:zip|tar|tgz|gz|7z|rar|png|jpe?g|gif|webp|svg|js|css|pdf|docx?|xlsx?|pcapng?)(?:[?#]|$))/i

export function isQuotaFullText(text) {
  return DEFAULT_QUOTA_ERROR_RE.test(String(text ?? ''))
}

export function parseQuotaLimit(text) {
  const s = String(text ?? '')
  const m1 = /(?:场景数量|number\s+of\s+scenes)\s*\[\s*(\d+)\s*\]/i.exec(s)
  if (m1) {
    const n = Number(m1[1])
    if (Number.isInteger(n) && n > 0 && n <= 99) return n
  }
  const m1b = /\[\s*(\d+)\s*\]\s*(?:has\s+reached|达到上限|已达上限)/i.exec(s)
  if (m1b) {
    const n = Number(m1b[1])
    if (Number.isInteger(n) && n > 0 && n <= 99) return n
  }
  const m2 = /(?:上限|limit|max)[^\d]{0,8}(\d{1,2})\b/i.exec(s)
  if (m2) {
    const n = Number(m2[1])
    if (Number.isInteger(n) && n > 0 && n <= 99) return n
  }
  return null
}

function extractRaceContestId(urlTemplate) {
  const s = String(urlTemplate ?? '')
  const m1 = /\/race\/([a-z0-9_-]{4,})\//i.exec(s)
  if (m1 && !/^\{\{/.test(m1[1]) && !/^(scenes|flag|checkpoints|summary|info)$/i.test(m1[1])) return m1[1]
  const m2 = /\/api\/game\/([^/{}\s?#]+)\/challenges\//i.exec(s)
  if (m2 && !/^\{\{/.test(m2[1])) return m2[1]
  return ''
}

export function inferDefaultContainerConfig(family, submitSpec = null, contestId = '') {
  const fam = String(family ?? '').trim().toLowerCase()
  const submitUrl = String(submitSpec?.urlTemplate ?? '')
  const effectiveContestId = String(contestId ?? '').trim() || extractRaceContestId(submitUrl)

  if (fam === 'cyberrange' || /\/api\/ct\/web\/jeopardy_race\/race\//i.test(submitUrl)) {
    const raceSeg = effectiveContestId ? '{{contestId}}' : null
    if (!raceSeg) return null
    return {
      mode: 'http',
      inferred: true,
      start: {
        urlTemplate: '/api/ct/web/jeopardy_race/race/{{contestId}}/scenes/',
        method: 'POST',
        headers: {},
        bodyTemplate: { checkpoint_id: '{{platformId}}' },
        codePath: 'code',
        successCode: 'AD-000000',
        idPath: 'data.scene_inst_id',
        quotaErrorCodes: ['AD-071003'],
      },
      stop: {
        urlTemplate: '/api/ct/web/jeopardy_race/race/{{contestId}}/scenes/',
        method: 'DELETE',
        headers: {},
        bodyTemplate: { checkpoint_id: '{{platformId}}' },
        codePath: 'code',
        successCode: 'AD-000000',
      },
      status: {
        urlTemplate: '/api/ct/web/jeopardy_race/race/{{contestId}}/checkpoints/{{platformId}}/',
        method: 'GET',
        headers: {},
        codePath: 'code',
        successCode: 'AD-000000',
        sceneIdPath: 'data.scene_config.id',
        connectionUrlTemplate: '/api/ct/public/service/scene/{{sceneInstId}}/connection/',
        solvedPath: 'data.is_solved',
        hasInstancePath: 'data.with_scene_inst',
        endpointPaths: [
          'data.scene_config.access_modes.0.url',
          'data.access_modes.0.url',
          'data.connect_url',
          'data.endpoint',
        ],
      },
      pollIntervalMs: 1200,
      pollTimeoutMs: 75000,
    }
  }

  if (fam === 'gzctf' || /\/api\/game\/.*\/challenges\//i.test(submitUrl)) {
    if (!effectiveContestId) return null
    return {
      mode: 'http',
      inferred: true,
      start: {
        urlTemplate: '/api/game/{{contestId}}/challenges/{{platformId}}/container',
        method: 'POST',
        headers: {},
        bodyTemplate: {},
      },
      stop: {
        urlTemplate: '/api/game/{{contestId}}/challenges/{{platformId}}/container',
        method: 'DELETE',
        headers: {},
      },
      status: {
        urlTemplate: '/api/game/{{contestId}}/challenges/{{platformId}}',
        method: 'GET',
        headers: {},
      },
      pollIntervalMs: 1200,
      pollTimeoutMs: 60000,
    }
  }

  return null
}

function makeTimeoutSignal(timeoutMs) {
  const ms = Math.max(1000, Number(timeoutMs) || 10000)
  if (typeof AbortSignal?.timeout === 'function') {
    return { signal: AbortSignal.timeout(ms), clear: () => {} }
  }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(new Error(`探测超时（${ms} ms）`)), ms)
  timer.unref?.()
  return { signal: ac.signal, clear: () => clearTimeout(timer) }
}

function assertHttpOrigin(rawUrl) {
  const parsed = new URL(String(rawUrl ?? '').trim())
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http/https 协议：${parsed.protocol}`)
  }
  return parsed
}

async function safeGet(url, timeoutMs = 10000, expectedOrigin = null) {
  const { signal, clear } = makeTimeoutSignal(timeoutMs)
  try {
    let cur = assertHttpOrigin(url)
    for (let hop = 0; hop < 3; hop += 1) {
      if (expectedOrigin && cur.origin !== expectedOrigin) {
        return { ok: false, status: 0, headers: {}, text: '', url: cur.href, skippedCrossOrigin: true }
      }
      const res = await fetch(cur.href, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { 'User-Agent': 'VANGUARD-DSH-CTF/1.6.1', 'Accept': 'application/json, text/html, */*' },
      })
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get('location')
        try { await res.body?.cancel?.() } catch { /* ignore */ }
        if (!loc) return { ok: false, status: res.status, headers: Object.fromEntries(res.headers.entries()), text: '', url: cur.href }
        cur = assertHttpOrigin(new URL(loc, cur).href)
        continue
      }
      const ct = String(res.headers.get('content-type') || '')
      const raw = await res.text()
      return {
        ok: res.ok,
        status: res.status,
        contentType: ct,
        headers: Object.fromEntries(res.headers.entries()),
        text: raw.slice(0, 65536),
        url: cur.href,
      }
    }
    return { ok: false, status: 0, headers: {}, text: '', url: String(url) }
  } catch (err) {
    return { ok: false, status: 0, headers: {}, text: '', url: String(url), error: err?.message ?? String(err) }
  } finally {
    clear()
  }
}

function extractScriptSrcs(html, baseUrl) {
  const out = []
  const seen = new Set()
  const re = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi
  let m
  while ((m = re.exec(String(html || ''))) !== null) {
    try {
      const resolved = new URL(m[1], baseUrl).href
      if (!seen.has(resolved)) {
        seen.add(resolved)
        out.push(resolved)
      }
    } catch { /* ignore */ }
    if (out.length >= 20) break
  }
  return out
}

function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''))
  return m ? m[1].replace(/\s+/g, ' ').trim().slice(0, 200) : ''
}

function extractContestIdHint(urlStr) {
  const m1 = /\/contest\/flag\/([a-f0-9-]{8,})/i.exec(urlStr)
  if (m1) return m1[1]
  const m2 = /\/games?\/(\d+|[a-f0-9-]{8,})/i.exec(urlStr)
  if (m2) return m2[1]
  return ''
}

/**
 * Fast read-only platform fingerprinter (safe GET only, origin-pinned).
 */
export async function detectPlatformFingerprint(rawUrl, options = {}) {
  const timeoutMs = Math.max(1500, Number(options.timeoutMs) || 8000)
  const parsed = assertHttpOrigin(rawUrl)
  const origin = parsed.origin

  const [rootRes, ctfdRes, gzctfRes, cyberRes] = await Promise.all([
    safeGet(parsed.href, timeoutMs, origin),
    safeGet(`${origin}/api/v1/challenges`, timeoutMs, origin),
    safeGet(`${origin}/api/game`, timeoutMs, origin),
    safeGet(`${origin}/api/ct/web/jeopardy_race/race/?timeover=0`, timeoutMs, origin),
  ])

  const html = rootRes.text || ''
  const htmlLower = html.toLowerCase()
  const hdrBlob = JSON.stringify(rootRes.headers || {}).toLowerCase()
  const scripts = extractScriptSrcs(html, parsed.href)
  const title = extractTitle(html)
  const contestIdHint = extractContestIdHint(parsed.href)

  const hits = {
    rootStatus: rootRes.status,
    ctfdChallengesStatus: ctfdRes.status,
    gzctfGameStatus: gzctfRes.status,
    cyberRaceStatus: cyberRes.status,
  }

  let family = 'generic'
  let confidence = 0.25
  const evidence = []

  // CyberRange / ADWorld / 长城杯 Vue SPA
  const cyberJson = (() => { try { return JSON.parse(cyberRes.text || '') } catch { return null } })()
  const cyberProbeHit = cyberRes.status > 0 && cyberRes.status !== 404 && (
    (cyberJson && (typeof cyberJson.code === 'string' && /^(AD|MP)-/i.test(cyberJson.code))) ||
    (cyberJson && ('success' in cyberJson || 'detail' in cyberJson) && cyberRes.status === 401)
  )
  if (
    /\/page\/ct\//i.test(parsed.pathname) ||
    /\/page\/mg\/login/i.test(html) ||
    /cyber\.\w+\.js/i.test(html) ||
    cyberProbeHit
  ) {
    family = 'cyberrange'
    confidence = cyberProbeHit ? 0.96 : 0.85
    if (/\/page\/ct\//i.test(parsed.pathname)) evidence.push('URL contains /page/ct/')
    if (/cyber\.\w+\.js/i.test(html)) evidence.push('HTML loads cyber.*.js bundle')
    if (cyberProbeHit) evidence.push(`/api/ct/web/jeopardy_race/race/ responded HTTP ${cyberRes.status}`)
  }

  // CTFd
  if (family === 'generic' || confidence < 0.7) {
    const ctfdJson = (() => { try { return JSON.parse(ctfdRes.text || '') } catch { return null } })()
    const ctfdProbeHit = (ctfdRes.status === 200 && ctfdJson && typeof ctfdJson === 'object' && ('success' in ctfdJson) && Array.isArray(ctfdJson.data)) ||
      (ctfdRes.status === 401 || ctfdRes.status === 403) && String(ctfdRes.contentType || '').includes('json') && (ctfdJson && ('success' in ctfdJson || 'message' in ctfdJson))
    const ctfdHtml = htmlLower.includes('/themes/core/') || htmlLower.includes('csrfnonce') || htmlLower.includes('ctfd')
    if (ctfdProbeHit || ctfdHtml) {
      family = 'ctfd'
      confidence = (ctfdProbeHit && ctfdHtml) ? 0.98 : ctfdProbeHit ? 0.9 : 0.75
      if (ctfdHtml) evidence.push('HTML matches CTFd markers (/themes/core/ or csrfNonce)')
      if (ctfdProbeHit) evidence.push(`/api/v1/challenges responded HTTP ${ctfdRes.status} JSON`)
      if (htmlLower.includes('h1ve') || htmlLower.includes('ctfd-plus') || htmlLower.includes('ctfd-whale')) {
        family = 'h1ve'
        evidence.push('Detected H1ve / CTFd-Plus / dynamic container plugin marker')
      }
    }
  }

  // GZCTF
  if (family === 'generic' || confidence < 0.7) {
    const gzJson = (() => { try { return JSON.parse(gzctfRes.text || '') } catch { return null } })()
    const gzProbeHit = gzctfRes.status === 200 && (
      (Array.isArray(gzJson) && (gzJson.length === 0 || ('title' in (gzJson[0] || {}) && 'start' in (gzJson[0] || {})))) ||
      (gzJson && typeof gzJson === 'object' && ('data' in gzJson || 'title' in gzJson))
    ) && String(gzctfRes.contentType || '').includes('json')
    const gzHtml = htmlLower.includes('gzctf') || hdrBlob.includes('gzctf') || /gzctf/i.test(title)
    if (gzHtml || (gzProbeHit && (gzctfRes.headers?.['x-powered-by']?.toLowerCase?.()?.includes('aspnet') || htmlLower.includes('gz')))) {
      family = 'gzctf'
      confidence = (gzHtml && gzProbeHit) ? 0.98 : gzHtml ? 0.9 : 0.78
      if (gzHtml) evidence.push('HTML/headers match GZCTF marker')
      if (gzProbeHit) evidence.push(`/api/game responded HTTP ${gzctfRes.status} JSON`)
    }
  }

  // Domestic aliases (BUUCTF / NSSCTF / DASCTF / PolarCTF / XCTF)
  if (family === 'generic') {
    for (const [kw, label] of [
      ['h1ve', 'H1ve'],
      ['buuctf', 'BUUCTF'],
      ['nssctf', 'NSSCTF'],
      ['dasctf', 'DASCTF'],
      ['polarctf', 'PolarCTF'],
    ]) {
      if (htmlLower.includes(kw) || parsed.hostname.toLowerCase().includes(kw)) {
        family = 'h1ve'
        confidence = 0.7
        evidence.push(`Matched platform marker: ${label}`)
        break
      }
    }
  }

  const profile = PLATFORM_PROFILES[family] || PLATFORM_PROFILES.generic
  return {
    ok: true,
    origin,
    url: parsed.href,
    family: profile.family,
    label: profile.label,
    confidence,
    title,
    contestIdHint,
    evidence,
    probes: hits,
    scripts,
    authHint: profile.authHint,
    apiHint: profile.apiHint,
    acceptHints: profile.acceptHints,
  }
}

/**
 * Recursively render {{var}} placeholders inside strings, arrays, or plain objects.
 */
export function renderTemplateValue(template, vars = {}) {
  if (typeof template === 'string') {
    const exactMatch = /^\{\{\s*([a-zA-Z0-9_]+)\s*\}\}$/.exec(template)
    if (exactMatch && Object.prototype.hasOwnProperty.call(vars, exactMatch[1])) {
      return vars[exactMatch[1]]
    }
    return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key) => {
      if (!Object.prototype.hasOwnProperty.call(vars, key)) return ''
      const v = vars[key]
      return v === null || v === undefined ? '' : String(v)
    })
  }
  if (Array.isArray(template)) {
    return template.map(item => renderTemplateValue(item, vars))
  }
  if (template && typeof template === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(template)) {
      out[k] = renderTemplateValue(v, vars)
    }
    return out
  }
  return template
}

/**
 * Render a URL template and pin strictly to the allowed origin.
 */
export function renderUrlTemplate(urlTemplate, origin, vars = {}) {
  const allowedOrigin = assertHttpOrigin(origin).origin
  const rendered = String(renderTemplateValue(String(urlTemplate ?? '').trim(), vars) ?? '').trim()
  if (!rendered) throw new Error('模板 URL 渲染结果为空')
  const parsed = /^https?:\/\//i.test(rendered)
    ? assertHttpOrigin(rendered)
    : assertHttpOrigin(new URL(rendered, allowedOrigin).href)
  if (parsed.origin !== allowedOrigin) {
    throw new Error(`安全拦截：渲染后的地址 origin (${parsed.origin}) 与平台 (${allowedOrigin}) 不一致`)
  }
  return parsed.href
}

/**
 * Safe dot-path reader supporting numeric array indices (e.g. "data.items.0.endpoint").
 */
export function getByDotPath(obj, dotPath) {
  if (!dotPath || obj === null || obj === undefined) return undefined
  const parts = String(dotPath).split('.').filter(Boolean)
  let cur = obj
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
    if (Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part]
    } else if (Array.isArray(cur) && /^\d+$/.test(part)) {
      cur = cur[Number(part)]
    } else {
      return undefined
    }
  }
  return cur
}

function matchSingleRule(payload, httpStatus, rule) {
  if (!rule || typeof rule !== 'object') return false
  if (rule.httpStatus !== undefined && Number(rule.httpStatus) !== Number(httpStatus)) {
    return false
  }
  if (rule.path === undefined) {
    return rule.httpStatus !== undefined
  }
  const val = getByDotPath(payload, rule.path)
  if (Object.prototype.hasOwnProperty.call(rule, 'equals')) {
    return val === rule.equals
  }
  if (Object.prototype.hasOwnProperty.call(rule, 'notEquals')) {
    return val !== undefined && val !== rule.notEquals
  }
  if (Array.isArray(rule.in)) {
    return rule.in.includes(val)
  }
  if (rule.contains !== undefined) {
    return val !== undefined && String(val).toLowerCase().includes(String(rule.contains).toLowerCase())
  }
  if (rule.regex !== undefined) {
    try {
      return val !== undefined && new RegExp(String(rule.regex), 'i').test(String(val))
    } catch {
      return false
    }
  }
  if (rule.truthy === true) {
    return Boolean(val)
  }
  if (rule.truthy === false) {
    return val !== undefined && !val
  }
  return false
}

export function evaluateRuleList(payload, httpStatus, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return false
  return rules.some(rule => matchSingleRule(payload, httpStatus, rule))
}

function extractMessage(payload, textSnippet, paths = []) {
  for (const p of [...paths, 'message', 'msg', 'detail', 'error', 'data.message', 'data.msg']) {
    const v = getByDotPath(payload, p)
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 400)
  }
  if (typeof textSnippet === 'string' && textSnippet.trim()) {
    return textSnippet.replace(/\s+/g, ' ').trim().slice(0, 240)
  }
  return ''
}

function isAuthExpired(httpRes, spec = {}) {
  const status = Number(httpRes?.status || 0)
  const statuses = Array.isArray(spec?.authErrorStatuses) && spec.authErrorStatuses.length > 0
    ? spec.authErrorStatuses.map(Number)
    : DEFAULT_AUTH_ERROR_STATUSES
  if (statuses.includes(status)) return true
  const payload = httpRes?.json
  const codes = new Set([
    ...DEFAULT_AUTH_ERROR_CODES,
    ...(Array.isArray(spec?.authErrorCodes) ? spec.authErrorCodes.map(String) : []),
  ].map(s => s.toUpperCase()))
  const code = getByDotPath(payload, spec?.codePath || 'code')
  if (code !== undefined && codes.has(String(code).trim().toUpperCase())) return true
  const msg = extractMessage(payload, httpRes?.textSnippet)
  if (status >= 400 && DEFAULT_AUTH_ERROR_RE.test(msg)) return true
  if (payload && payload.success === false && DEFAULT_AUTH_ERROR_RE.test(msg)) return true
  return false
}

/**
 * Classify a platform flag submission HTTP response into accepted / rejected / auth_expired / unknown.
 */
export function classifySubmitResponse(httpRes, submitSpec = {}) {
  const status = Number(httpRes?.status || 0)
  const payload = httpRes?.json ?? null
  const snippet = String(httpRes?.textSnippet || '')
  const msgPath = submitSpec?.messagePath ? [submitSpec.messagePath] : []
  const rawMsg = extractMessage(payload, snippet, msgPath)
  const shortPrefix = `HTTP ${status}${getByDotPath(payload, 'code') !== undefined ? ` · code=${getByDotPath(payload, 'code')}` : ''}`

  if (isAuthExpired(httpRes, submitSpec)) {
    return {
      outcome: 'auth_expired',
      duplicate: false,
      message: `${shortPrefix} 登录状态已失效${rawMsg ? `：${rawMsg}` : ''}`,
    }
  }

  // If platform returned an error code field mismatch, do not misclassify as accepted/rejected
  if (submitSpec?.successCode !== undefined && payload && typeof payload === 'object') {
    const actualCode = getByDotPath(payload, submitSpec.codePath || 'code')
    if (actualCode !== undefined && String(actualCode) !== String(submitSpec.successCode)) {
      return {
        outcome: 'unknown',
        duplicate: false,
        message: `${shortPrefix}${rawMsg ? `：${rawMsg}` : ''}`,
      }
    }
  }

  const hasAcceptRules = Array.isArray(submitSpec?.acceptRules) && submitSpec.acceptRules.length > 0
  const hasRejectRules = Array.isArray(submitSpec?.rejectRules) && submitSpec.rejectRules.length > 0

  if (hasAcceptRules && evaluateRuleList(payload, status, submitSpec.acceptRules)) {
    const dup = submitSpec.duplicatePath ? Boolean(getByDotPath(payload, submitSpec.duplicatePath)) : Boolean(getByDotPath(payload, 'data.is_duplicate'))
    const score = getByDotPath(payload, 'data.score')
    const parts = [shortPrefix, '平台已接受']
    if (dup) parts.push('重复提交')
    if (typeof score === 'number') parts.push(`score=${score}`)
    if (rawMsg && rawMsg.toLowerCase() !== 'ok' && rawMsg.toLowerCase() !== 'success') parts.push(rawMsg)
    return { outcome: 'accepted', duplicate: dup, message: parts.join('，') }
  }

  if (hasRejectRules && evaluateRuleList(payload, status, submitSpec.rejectRules)) {
    return {
      outcome: 'rejected',
      duplicate: false,
      message: `${shortPrefix}，平台判定错误${rawMsg ? `：${rawMsg}` : ''}`,
    }
  }

  // Safe built-in fallback classifications when declarative rules are omitted
  if (!hasAcceptRules && !hasRejectRules && payload && typeof payload === 'object' && status >= 200 && status < 300) {
    const isPass = getByDotPath(payload, 'data.is_pass')
    if (isPass === true) {
      const dup = Boolean(getByDotPath(payload, 'data.is_duplicate'))
      const score = getByDotPath(payload, 'data.score')
      return {
        outcome: 'accepted',
        duplicate: dup,
        message: `${shortPrefix}，平台已接受${dup ? '（重复）' : ''}${typeof score === 'number' ? `，score=${score}` : ''}`,
      }
    }
    if (isPass === false) {
      return { outcome: 'rejected', duplicate: false, message: `${shortPrefix}，平台判定错误${rawMsg ? `：${rawMsg}` : ''}` }
    }
    const ctfdStatus = String(getByDotPath(payload, 'data.status') ?? '').toLowerCase()
    if (payload.success === true && (ctfdStatus === 'correct' || ctfdStatus === 'already_solved')) {
      return {
        outcome: 'accepted',
        duplicate: ctfdStatus === 'already_solved',
        message: `${shortPrefix}，${ctfdStatus === 'already_solved' ? '已解出（重复）' : '平台已接受'}${rawMsg ? `：${rawMsg}` : ''}`,
      }
    }
    if (payload.success === true && ctfdStatus === 'incorrect') {
      return { outcome: 'rejected', duplicate: false, message: `${shortPrefix}，平台判定错误${rawMsg ? `：${rawMsg}` : ''}` }
    }
    const gzStatus = String(getByDotPath(payload, 'status') ?? getByDotPath(payload, 'data.result') ?? '').toLowerCase()
    if (['accepted', 'correct', 'alreadysolved', 'already_solved'].includes(gzStatus)) {
      return {
        outcome: 'accepted',
        duplicate: gzStatus.includes('already'),
        message: `${shortPrefix}，平台已接受${rawMsg ? `：${rawMsg}` : ''}`,
      }
    }
    if (['wrong', 'incorrect', 'wronganswer', 'wrong_answer', 'rejected'].includes(gzStatus)) {
      return { outcome: 'rejected', duplicate: false, message: `${shortPrefix}，平台判定错误${rawMsg ? `：${rawMsg}` : ''}` }
    }
  }

  return {
    outcome: 'unknown',
    duplicate: false,
    message: `${shortPrefix}，无法自动判定${rawMsg ? `：${rawMsg}` : '，交由 agent0 复核'}`,
  }
}

function extractHostFromEndpoint(ep) {
  const s = String(ep ?? '').trim()
  if (!s) return ''
  try {
    if (/^https?:\/\//i.test(s)) return new URL(s).hostname.toLowerCase()
    const m = /^([^:/\s]+)(?::\d+)?/.exec(s)
    return m ? m[1].toLowerCase() : ''
  } catch {
    return ''
  }
}

function isPrivateIp(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(host ?? '').trim())
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

function scoreEndpointCandidate(ep, preferredHost = '') {
  const s = String(ep ?? '').trim()
  if (!s || NON_ENDPOINT_URL_RE.test(s)) return -1000
  const host = extractHostFromEndpoint(s)
  const pref = String(preferredHost ?? '').trim().toLowerCase()
  let score = 0
  if (/^https?:\/\//i.test(s)) score += 10
  if (/:\d{2,5}\b/.test(s)) score += 20
  if (pref && host === pref) score += 100
  else if (isPrivateIp(host)) score -= 40
  return score
}

function endpointFromHostPortObj(obj) {
  if (!obj || typeof obj !== 'object') return ''
  const host = String(obj.host ?? obj.ip ?? obj.domain ?? '').trim()
  const port = String(obj.port ?? '').trim()
  if (!host || !port || !/^\d{1,5}$/.test(port)) return ''
  const proto = String(obj.protocol ?? obj.scheme ?? obj.type ?? '').trim().toLowerCase()
  if (proto === 'http' || proto === 'https') return `${proto}://${host}:${port}`
  return `${host}:${port}`
}

function collectEndpointsInObject(obj, depth = 0, out = []) {
  if (depth > 6 || obj === null || obj === undefined || out.length >= 24) return out
  if (typeof obj === 'string') {
    const s = obj.trim()
    const urlM = /(https?:\/\/[^\s"'<>]+:\d+[^\s"'<>]*|https?:\/\/[^\s"'<>]+)/i.exec(s)
    if (urlM && !NON_ENDPOINT_URL_RE.test(urlM[1])) {
      out.push(urlM[1])
      return out
    }
    const ncM = /\b(?:nc\s+)?((?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)[:\s]+(\d{2,5})\b/i.exec(s)
    if (ncM && Number(ncM[2]) > 0 && Number(ncM[2]) <= 65535) {
      out.push(`${ncM[1]}:${ncM[2]}`)
    }
    return out
  }
  if (Array.isArray(obj)) {
    for (const item of obj) {
      collectEndpointsInObject(item, depth + 1, out)
      if (out.length >= 24) break
    }
    return out
  }
  if (typeof obj === 'object') {
    for (const key of ['endpoint', 'entry', 'url', 'access_url', 'connection', 'addr', 'address', 'target', 'entry_url', 'connect_url']) {
      if (Object.prototype.hasOwnProperty.call(obj, key) && typeof obj[key] === 'string' && obj[key].trim()) {
        collectEndpointsInObject(obj[key], depth + 1, out)
      }
    }
    const hp = endpointFromHostPortObj(obj)
    if (hp) out.push(hp)
    for (const listKey of ['access_modes', 'connections']) {
      if (Array.isArray(obj[listKey])) {
        for (const item of obj[listKey]) {
          collectEndpointsInObject(item, depth + 1, out)
        }
      }
    }
    for (const [k, v] of Object.entries(obj)) {
      if (/desc|hint|name|title|message|token|cookie|avatar|icon|image|attachment|logo|cover/i.test(k)) continue
      if (['access_modes', 'connections'].includes(k)) continue
      collectEndpointsInObject(v, depth + 1, out)
      if (out.length >= 24) break
    }
  }
  return out
}

function findEndpointInObject(obj, depth = 0, preferredHost = '') {
  const candidates = collectEndpointsInObject(obj, depth, [])
  if (!candidates.length) return ''
  let best = ''
  let bestScore = -999
  for (const cand of candidates) {
    const sc = scoreEndpointCandidate(cand, preferredHost)
    if (sc > bestScore) {
      bestScore = sc
      best = cand
    }
  }
  return bestScore > -500 ? best : ''
}

function extractSceneInstId(payload, statusSpec = {}) {
  for (const p of [
    statusSpec?.idPath,
    statusSpec?.sceneIdPath,
    'data.scene_inst_id',
    'data.scene_config.id',
    'data.scene_id',
    'data.id',
  ].filter(Boolean)) {
    const val = getByDotPath(payload, p)
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (typeof val === 'number' && Number.isFinite(val)) return String(val)
  }
  return ''
}

/**
 * Extract container running/stopped/pending/quota_full/already_solved/auth_expired status and endpoint from HTTP response.
 */
export function extractContainerStatus(httpRes, statusSpec = {}, options = {}) {
  const status = Number(httpRes?.status || 0)
  const payload = httpRes?.json ?? null
  const msg = extractMessage(payload, httpRes?.textSnippet)
  const preferredHost = String(options?.preferredHost ?? '').trim()

  if (isAuthExpired(httpRes, statusSpec)) {
    return { state: 'auth_expired', endpoint: '', sceneInstId: '', hasInstance: undefined, quotaLimit: null, message: `登录状态已失效${msg ? `：${msg}` : ''}` }
  }

  const codePath = statusSpec?.codePath || 'code'
  const actualCode = getByDotPath(payload, codePath)
  const quotaCodes = new Set([
    ...DEFAULT_QUOTA_ERROR_CODES,
    ...(Array.isArray(statusSpec?.quotaErrorCodes) ? statusSpec.quotaErrorCodes.map(String) : []),
  ].map(s => s.trim().toUpperCase()))

  const isQuotaCode = actualCode !== undefined && quotaCodes.has(String(actualCode).trim().toUpperCase())
  if (isQuotaCode || isQuotaFullText(msg)) {
    return {
      state: 'quota_full',
      endpoint: '',
      sceneInstId: '',
      hasInstance: undefined,
      quotaLimit: parseQuotaLimit(msg),
      message: msg || `平台容器槽位已满${actualCode !== undefined ? ` (${actualCode})` : ''}`,
    }
  }

  const sceneInstId = extractSceneInstId(payload, statusSpec)
  const rawHasInst = statusSpec?.hasInstancePath ? getByDotPath(payload, statusSpec.hasInstancePath) : undefined
  const hasInstance = typeof rawHasInst === 'boolean' ? rawHasInst : undefined

  if (statusSpec?.solvedPath && getByDotPath(payload, statusSpec.solvedPath) === true) {
    return {
      state: 'already_solved',
      endpoint: '',
      sceneInstId,
      hasInstance,
      quotaLimit: null,
      message: msg || '平台已标记本题解出',
    }
  }

  if (statusSpec?.successCode !== undefined && payload && typeof payload === 'object') {
    if (actualCode !== undefined && String(actualCode) !== String(statusSpec.successCode)) {
      return {
        state: 'error',
        endpoint: '',
        sceneInstId,
        hasInstance,
        quotaLimit: null,
        message: `业务错误 code=${actualCode}${msg ? `：${msg}` : ''}`,
      }
    }
  }

  // Check explicit endpointPaths first (preferring preferredHost if multiple exist)
  const explicitCandidates = []
  if (Array.isArray(statusSpec?.endpointPaths)) {
    for (const p of statusSpec.endpointPaths) {
      const val = getByDotPath(payload, p)
      if (typeof val === 'string' && val.trim() && !NON_ENDPOINT_URL_RE.test(val.trim())) {
        explicitCandidates.push(val.trim())
      }
      // If path targets element 0 of an access_modes/connections list, also inspect sibling entries for preferredHost
      const arrMatch = /^(.*\.(?:access_modes|connections))\.\d+\.(.+)$/.exec(String(p))
      if (arrMatch) {
        const list = getByDotPath(payload, arrMatch[1])
        if (Array.isArray(list)) {
          for (const item of list) {
            const sub = getByDotPath(item, arrMatch[2])
            if (typeof sub === 'string' && sub.trim() && !NON_ENDPOINT_URL_RE.test(sub.trim())) {
              explicitCandidates.push(sub.trim())
            }
          }
        }
      }
    }
  }
  if (statusSpec?.hostPath && statusSpec?.portPath) {
    const h = getByDotPath(payload, statusSpec.hostPath)
    const pt = getByDotPath(payload, statusSpec.portPath)
    if (h && pt) explicitCandidates.push(`${String(h).trim()}:${String(pt).trim()}`)
  }
  let endpoint = ''
  let bestScore = -999
  if (explicitCandidates.length) {
    for (const cand of explicitCandidates) {
      const sc = scoreEndpointCandidate(cand, preferredHost)
      if (sc > bestScore) {
        bestScore = sc
        endpoint = cand
      }
    }
  }
  // If explicit match is a non-preferred private IP, allow heuristic search to find a preferredHost endpoint
  if (endpoint && preferredHost && isPrivateIp(extractHostFromEndpoint(endpoint)) && extractHostFromEndpoint(endpoint) !== preferredHost.toLowerCase() && statusSpec?.allowHeuristicEndpoint !== false) {
    const fallback = findEndpointInObject(payload, 0, preferredHost)
    if (fallback && scoreEndpointCandidate(fallback, preferredHost) > bestScore) {
      endpoint = fallback
    }
  }

  if (Array.isArray(statusSpec?.readyRules) && statusSpec.readyRules.length > 0 && evaluateRuleList(payload, status, statusSpec.readyRules)) {
    if (!endpoint) endpoint = findEndpointInObject(payload, 0, preferredHost)
    return {
      state: endpoint ? 'running' : 'pending',
      endpoint,
      sceneInstId,
      hasInstance,
      quotaLimit: null,
      message: msg || (endpoint ? '容器已就绪' : '容器状态已就绪，等待连接地址'),
    }
  }

  if (Array.isArray(statusSpec?.stoppedRules) && statusSpec.stoppedRules.length > 0 && evaluateRuleList(payload, status, statusSpec.stoppedRules)) {
    return { state: 'stopped', endpoint: '', sceneInstId, hasInstance, quotaLimit: null, message: msg || '容器已关闭' }
  }

  if (status >= 200 && status < 300) {
    if (!endpoint && statusSpec?.allowHeuristicEndpoint !== false) {
      endpoint = findEndpointInObject(payload, 0, preferredHost)
    }
    if (endpoint) return { state: 'running', endpoint, sceneInstId, hasInstance, quotaLimit: null, message: msg || '容器已就绪' }
    return { state: 'pending', endpoint: '', sceneInstId, hasInstance, quotaLimit: null, message: msg || '容器正在初始化…' }
  }

  return { state: 'error', endpoint: '', sceneInstId, hasInstance, quotaLimit: null, message: `HTTP ${status}${msg ? `：${msg}` : ''}` }
}

function sanitizeHeaders(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k ?? '').trim()
    if (!key || v === undefined || v === null) continue
    if (/^(host|content-length|connection)$/i.test(key)) continue
    out[key] = String(v).trim()
  }
  return out
}

function sanitizeHttpStep(raw, fallbackMethod = 'POST') {
  if (!raw || typeof raw !== 'object') return null
  const urlTemplate = String(raw.urlTemplate ?? raw.url ?? '').trim()
  if (!urlTemplate) return null
  const method = String(raw.method || fallbackMethod).trim().toUpperCase()
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
    throw new Error(`不支持的 HTTP 方法：${method}`)
  }
  return {
    urlTemplate,
    method,
    headers: sanitizeHeaders(raw.headers),
    bodyTemplate: raw.bodyTemplate !== undefined ? raw.bodyTemplate : (raw.body !== undefined ? raw.body : undefined),
    codePath: raw.codePath ? String(raw.codePath).trim() : '',
    successCode: raw.successCode !== undefined ? raw.successCode : undefined,
    messagePath: raw.messagePath ? String(raw.messagePath).trim() : '',
    duplicatePath: raw.duplicatePath ? String(raw.duplicatePath).trim() : '',
    authErrorStatuses: Array.isArray(raw.authErrorStatuses) ? raw.authErrorStatuses.map(Number).filter(n => Number.isFinite(n)) : undefined,
    authErrorCodes: Array.isArray(raw.authErrorCodes) ? raw.authErrorCodes.map(String) : undefined,
    acceptRules: Array.isArray(raw.acceptRules) ? raw.acceptRules.slice(0, 12) : undefined,
    rejectRules: Array.isArray(raw.rejectRules) ? raw.rejectRules.slice(0, 12) : undefined,
    readyRules: Array.isArray(raw.readyRules) ? raw.readyRules.slice(0, 12) : undefined,
    stoppedRules: Array.isArray(raw.stoppedRules) ? raw.stoppedRules.slice(0, 12) : undefined,
    endpointPaths: Array.isArray(raw.endpointPaths) ? raw.endpointPaths.map(String).slice(0, 10) : undefined,
    hostPath: raw.hostPath ? String(raw.hostPath).trim() : '',
    portPath: raw.portPath ? String(raw.portPath).trim() : '',
    idPath: raw.idPath ? String(raw.idPath).trim() : '',
    sceneIdPath: raw.sceneIdPath ? String(raw.sceneIdPath).trim() : '',
    connectionUrlTemplate: raw.connectionUrlTemplate ? String(raw.connectionUrlTemplate).trim() : '',
    solvedPath: raw.solvedPath ? String(raw.solvedPath).trim() : '',
    hasInstancePath: raw.hasInstancePath ? String(raw.hasInstancePath).trim() : '',
    quotaErrorCodes: Array.isArray(raw.quotaErrorCodes) ? raw.quotaErrorCodes.map(String).slice(0, 12) : undefined,
    allowHeuristicEndpoint: raw.allowHeuristicEndpoint !== undefined ? Boolean(raw.allowHeuristicEndpoint) : undefined,
  }
}

/**
 * Validate and normalize an adapter config saved by agent0, pinned to allowedOrigin.
 */
export function sanitizeAdapterConfig(raw, allowedOrigin, existing = null) {
  const origin = assertHttpOrigin(allowedOrigin).origin
  if (raw?.origin) {
    const providedOrigin = assertHttpOrigin(raw.origin).origin
    if (providedOrigin !== origin) {
      throw new Error(`安全拦截：adapter.origin (${providedOrigin}) 与当前平台 (${origin}) 不一致`)
    }
  }
  const base = existing && typeof existing === 'object' ? existing : {}
  const prevAuth = base.auth && typeof base.auth === 'object' ? base.auth : { headers: {}, cookie: '' }
  const nextAuth = raw?.auth && typeof raw.auth === 'object'
    ? {
        headers: raw.auth.headers !== undefined ? sanitizeHeaders(raw.auth.headers) : (prevAuth.headers || {}),
        cookie: raw.auth.cookie !== undefined ? String(raw.auth.cookie ?? '').trim() : (prevAuth.cookie || ''),
        refreshedAt: new Date().toISOString(),
        stale: false,
      }
    : { ...prevAuth }

  const familyRaw = String(raw?.platformFamily ?? base.platformFamily ?? 'generic').trim().toLowerCase()
  const platformFamily = Object.prototype.hasOwnProperty.call(PLATFORM_PROFILES, familyRaw) ? familyRaw : 'generic'
  const rawContestId = raw?.contestId !== undefined ? String(raw.contestId ?? '').trim() : String(base.contestId ?? '')

  const prevSubmit = base.submit && typeof base.submit === 'object' ? base.submit : { mode: 'agent' }
  let nextSubmit = prevSubmit
  if (raw?.submit && typeof raw.submit === 'object') {
    const mode = raw.submit.mode === 'http' ? 'http' : 'agent'
    if (mode === 'http') {
      const step = sanitizeHttpStep(raw.submit, 'POST')
      if (!step) throw new Error('submit.mode="http" 时必须提供 urlTemplate')
      renderUrlTemplate(step.urlTemplate, origin, { contestId: rawContestId || '0', platformId: '0', challengeId: '0', flag: 'test' })
      nextSubmit = { mode: 'http', ...step }
    } else {
      nextSubmit = { mode: 'agent' }
    }
  }

  const contestId = rawContestId || extractRaceContestId(nextSubmit?.urlTemplate || '')

  const prevContainer = base.container && typeof base.container === 'object' ? base.container : { mode: 'agent' }
  let nextContainer = prevContainer
  if (raw?.container && typeof raw.container === 'object') {
    const mode = raw.container.mode === 'http' ? 'http' : 'agent'
    if (mode === 'http') {
      const prevHttp = prevContainer.mode === 'http' ? prevContainer : {}
      const start = raw.container.start !== undefined
        ? (raw.container.start ? sanitizeHttpStep(raw.container.start, 'POST') : null)
        : (prevHttp.start || null)
      const stop = raw.container.stop !== undefined
        ? (raw.container.stop ? sanitizeHttpStep(raw.container.stop, 'DELETE') : null)
        : (prevHttp.stop || null)
      const status = raw.container.status !== undefined
        ? (raw.container.status ? sanitizeHttpStep(raw.container.status, 'GET') : null)
        : (prevHttp.status || null)
      const dummyVars = { contestId: contestId || '0', platformId: '0', challengeId: '0', sceneInstId: '0' }
      if (start) renderUrlTemplate(start.urlTemplate, origin, dummyVars)
      if (stop) renderUrlTemplate(stop.urlTemplate, origin, dummyVars)
      if (status) {
        renderUrlTemplate(status.urlTemplate, origin, dummyVars)
        if (status.connectionUrlTemplate) {
          renderUrlTemplate(status.connectionUrlTemplate, origin, dummyVars)
        }
      }
      nextContainer = {
        mode: 'http',
        inferred: false,
        start,
        stop,
        status,
        pollIntervalMs: Math.max(800, Math.min(10000, Number(raw.container.pollIntervalMs ?? prevHttp.pollIntervalMs) || 1200)),
        pollTimeoutMs: Math.max(5000, Math.min(180000, Number(raw.container.pollTimeoutMs ?? prevHttp.pollTimeoutMs) || 75000)),
      }
    } else {
      nextContainer = { mode: 'agent' }
    }
  }

  if (nextContainer.mode !== 'http') {
    const inferred = inferDefaultContainerConfig(platformFamily, nextSubmit, contestId)
    if (inferred) {
      const dummyVars = { contestId: contestId || '0', platformId: '0', challengeId: '0', sceneInstId: '0' }
      if (inferred.start) renderUrlTemplate(inferred.start.urlTemplate, origin, dummyVars)
      if (inferred.stop) renderUrlTemplate(inferred.stop.urlTemplate, origin, dummyVars)
      if (inferred.status) {
        renderUrlTemplate(inferred.status.urlTemplate, origin, dummyVars)
        if (inferred.status.connectionUrlTemplate) {
          renderUrlTemplate(inferred.status.connectionUrlTemplate, origin, dummyVars)
        }
      }
      nextContainer = inferred
    }
  }

  return {
    version: 1,
    origin,
    platformFamily,
    contestId,
    auth: nextAuth,
    submit: nextSubmit,
    container: nextContainer,
    meta: {
      ...(base.meta && typeof base.meta === 'object' ? base.meta : {}),
      ...(raw?.meta && typeof raw.meta === 'object' ? raw.meta : {}),
      updatedAt: new Date().toISOString(),
    },
  }
}

/**
 * Strip all secrets (headers/cookies) from an adapter object before exposing to UI.
 */
export function maskAdapterForUi(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    return {
      configured: false,
      platformFamily: '',
      contestId: '',
      hasAuth: false,
      authStale: false,
      fastSubmitReady: false,
      fastContainerStartReady: false,
      fastContainerStopReady: false,
      refreshedAt: null,
    }
  }
  const hasAuth = Boolean(
    !adapter.auth?.stale &&
    ((adapter.auth?.cookie && String(adapter.auth.cookie).trim()) ||
      (adapter.auth?.headers && Object.keys(adapter.auth.headers).length > 0)),
  )
  return {
    configured: true,
    platformFamily: adapter.platformFamily || 'generic',
    contestId: adapter.contestId || '',
    hasAuth,
    authStale: Boolean(adapter.auth?.stale),
    fastSubmitReady: Boolean(hasAuth && adapter.submit?.mode === 'http' && adapter.submit?.urlTemplate),
    fastContainerStartReady: Boolean(hasAuth && adapter.container?.mode === 'http' && adapter.container?.start?.urlTemplate),
    fastContainerStopReady: Boolean(hasAuth && adapter.container?.mode === 'http' && adapter.container?.stop?.urlTemplate),
    refreshedAt: adapter.auth?.refreshedAt || null,
  }
}

export { PLATFORM_PROFILES }
