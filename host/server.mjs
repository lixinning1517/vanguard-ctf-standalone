import http from 'node:http'
import { createHttpSecurity } from './http-security.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { appHome, ensureConfig, bundledPython, saveConfig, normalizeLimits } from './config.mjs'
import { parseBrokerBaseUrl } from './key-broker-protocol.mjs'
import { discoverModels, parseProviderBaseUrl } from './model-catalog.mjs'
import { createHostContext } from './context.mjs'
import { createAppApi } from './app-api.mjs'
import { redactSensitiveText, redactValue } from './redact.mjs'

/**
 * Start the standalone vanguard host (HTTP + API + agent runtime + MCP).
 * Used by both the CLI entry (main.mjs) and the Electron shell.
 */
export async function startHost(options = {}) {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const forkRoot = path.resolve(here, '..')
  let appVersion = ''
  try { appVersion = JSON.parse(fs.readFileSync(path.join(forkRoot, 'package.json'), 'utf8')).version || '' } catch { /* ignore */ }
  // Prefer the bundled Python runtime (portable build) over any system Python.
  const bundled = bundledPython(forkRoot)
  if (bundled) {
    if (!process.env.VANGUARD_PYTHON) process.env.VANGUARD_PYTHON = bundled
    process.env.PATH = `${path.dirname(bundled)}${path.delimiter}${process.env.PATH || ''}`
    if (!process.env.PYTHONIOENCODING) process.env.PYTHONIOENCODING = 'utf-8'
    if (!process.env.PYTHONUTF8) process.env.PYTHONUTF8 = '1'
  }
  const home = options.home || appHome()
  const configInfo = ensureConfig(home, options.vault)

  // vanguard's controller keeps its state (ctf-plugin.json, vault, adapters) under DSH_HOME.
  // The standalone host redirects that to its own data directory so it never touches a real DSH install.
  process.env.DSH_HOME = home

  const security = createHttpSecurity()
  const requestedPort = options.port !== undefined
    ? Number(options.port)
    : Number(process.env.VANGUARD_PORT || 17333)
  const context = createHostContext({ home, vault: options.vault, broker: options.broker })
  await context.llm.refreshBrokerStatus()

  // Lightweight local debug log for agent tool calls and turn endings.
  // Never write credentials or API keys here.
  const logDir = path.join(home, 'logs')
  try { fs.mkdirSync(logDir, { recursive: true }) } catch { /* ignore */ }
  const eventLog = path.join(logDir, 'session-events.jsonl')
  function redactLogText(text) {
    return String(text)
      .replace(/(Bearer|Token)\s+[A-Za-z0-9._\-]{4,}/gi, '$1 <redacted>')
      .replace(/("?(?:api[_-]?key|token|password|cookie|authorization|secret)"?\s*[:=]\s*"?)[^",}\s\\]+/gi, '$1<redacted>')
  }
  context.on('session/event', (session, event) => {
    if (!event) return
    const type = String(event.type || '')
    if (type !== 'tool/call' && type !== 'tool/result' && type !== 'turn/end') return
    let data = event.data
    if (type === 'tool/result' && data && typeof data.content === 'string' && data.content.length > 4000) {
      data = { ...data, content: data.content.slice(0, 4000) + '...[truncated]' }
    }
    try {
      const line = JSON.stringify({
        time: new Date().toISOString(),
        sessionId: session?.id || '',
        type,
        data,
      })
      fs.appendFileSync(eventLog, redactLogText(line) + '\n')
    } catch { /* ignore */ }
  })

  const pluginEntry = path.join(forkRoot, 'dsh-ctf', 'index.js')
  const plugin = await import(pathToFileURL(pluginEntry).href)
  plugin.apply(context)

  // Restore the last opened product workspace (migrating the legacy single-root pointer on first run).
  const appApi = createAppApi({ context, home, json, readBody })
  try {
    await appApi.bootActiveWorkspace()
  } catch (error) {
    console.error('[host] restore active workspace failed:', error?.message ?? error)
  }

  try {
    await context.mcp.start()
    console.log(`[host] MCP vanguard_ctf ready: ${context.mcp.tools.length} tools`)
  } catch (error) {
    console.error('[host] MCP vanguard_ctf failed to start:', error?.message ?? error)
  }
  try {
    const probe = await context.refreshEnvProbe()
    console.log(`[host] env probe: remoteNodes=${probe.remote.count} arsenal=${probe.arsenal.available ?? '?'}/${probe.arsenal.total ?? '?'} pythonMissing=${probe.python.missing.join(',') || 'none'}`)
  } catch (error) {
    console.error('[host] env probe failed:', error?.message ?? error)
  }
  console.log(`[host] execution: ${context.sandbox?.describe?.().mode || 'local'}${context.sandbox?.describe?.().reason ? ' (' + context.sandbox.describe().reason + ')' : ''}`)

  function json(res, status, value) {
    if (res.headersSent) return
    const body = JSON.stringify(value)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(body)
  }

  async function readBody(req, limit = 2 * 1024 * 1024) {
    const parts = []
    let total = 0
    for await (const part of req) {
      total += part.length
      if (total > limit) throw Object.assign(new Error('请求内容过大'), { statusCode: 413 })
      parts.push(part)
    }
    const raw = Buffer.concat(parts).toString('utf8')
    if (!raw.trim()) return {}
    return JSON.parse(raw)
  }

  function resolveUiAsset(name, relative) {
    const candidates = [
      path.join(here, 'node_modules', name, relative),
      path.join(forkRoot, 'node_modules', name, relative),
    ]
    return candidates.find(candidate => fs.existsSync(candidate)) || candidates[0]
  }
  const uiFiles = new Map([
    ['/ui/security.js', path.join(here, 'ui', 'security.js')],
    ['/ui/react.js', resolveUiAsset('react', path.join('umd', 'react.production.min.js'))],
    ['/ui/react-dom.js', resolveUiAsset('react-dom', path.join('umd', 'react-dom.production.min.js'))],
    ['/ui/client.js', path.join(forkRoot, 'dsh-ctf', 'client.js')],
    ['/ui/standalone.js', path.join(here, 'ui', 'standalone.js')],
  ])
  const uiTypes = {
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.map': 'application/json; charset=utf-8',
  }
  function serveFile(res, file) {
    let body
    try { body = fs.readFileSync(file) } catch { json(res, 404, { ok: false, error: 'Not found' }); return }
    res.writeHead(200, {
      'content-type': uiTypes[path.extname(file)] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store',
    })
    res.end(body)
  }

  async function importPolar(body = {}) {
    const controller = context.controller
    if (!controller || typeof controller.createChallenge !== 'function') throw new Error('控制器尚未就绪')
    controller.assertInitialized()
    let parsed
    try { parsed = new URL(String(body.url || 'https://www.polarctf.com/')) } catch { throw new Error('平台地址无效') }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('平台地址必须是 http/https')
    const origin = parsed.origin
    const cookie = String(body.cookie || '').trim()
    const csrfToken = String(body.csrfToken || '').trim()
    if (!cookie || !csrfToken) throw new Error('缺少 Cookie 或 CSRF Token，请先在浏览器登录 PolarCTF 后复制')
    const headers = {
      cookie,
      'csrf-token': csrfToken,
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/plain, */*',
      referer: origin + '/',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    }
    async function getJson(pathname) {
      const response = await fetch(origin + pathname, { headers })
      const text = await response.text()
      let data = null
      try { data = JSON.parse(text) } catch { /* not JSON */ }
      if (!data) throw new Error(`平台接口 ${pathname} 返回非 JSON（HTTP ${response.status}），登录可能已失效`)
      if (data.success === false) throw new Error(String(data.message || '平台接口返回失败'))
      if (!response.ok) throw new Error(`平台接口 ${pathname} 返回 HTTP ${response.status}`)
      return data
    }
    const listPayload = await getJson('/api/v1/challenges?money=0')
    const list = Array.isArray(listPayload.data)
      ? listPayload.data
      : (Array.isArray(listPayload.data?.challenges) ? listPayload.data.challenges : [])
    if (!list.length) throw new Error('平台没有返回任何可见题目')
    const ids = Array.isArray(body.ids)
      ? body.ids.map(value => Number(value)).filter(Number.isFinite).slice(0, 50)
      : []
    let selected
    if (ids.length) {
      selected = list.filter(item => ids.includes(Number(item.id)))
    } else {
      let filtered = list
      if (body.category) filtered = filtered.filter(item => String(item.category || '').toLowerCase() === String(body.category).toLowerCase())
      if (body.keyword) filtered = filtered.filter(item => String(item.name || '').toLowerCase().includes(String(body.keyword).toLowerCase()))
      const limit = Math.max(1, Math.min(50, Math.floor(Number(body.limit) || 5)))
      selected = filtered.slice(0, limit)
    }
    if (!selected.length) throw new Error('没有匹配的题目')
    // Store platform credentials encrypted in the workspace so the container pump can work
    // across host restarts without writing cookies/CSRF tokens in plaintext.
    try {
      controller.writeContestCredentials('challenges', {
        url: origin + '/',
        account: 'polarctf',
        authType: 'cookie',
        password: '',
        token: csrfToken,
        cookie,
        notes: 'PolarCTF direct import',
        vaultId: null,
      })
    } catch { /* ignore */ }
    const CATEGORY_MAP = {
      misc: 'Misc', crypto: 'Crypto', web: 'Web', pwn: 'Pwn', reverse: 'Reverse', re: 'Reverse',
      mobile: 'Mobile', forensics: 'Forensics', ai: 'AI', osint: 'OSINT', blockchain: 'Blockchain',
      web3: 'Blockchain', hardware: 'Hardware', iot: 'Hardware', cloud: 'Cloud', awdp: 'AWDP',
    }
    const imported = []
    const failed = []
    for (const item of selected) {
      try {
        const detailPayload = await getJson('/api/v1/challenges/' + encodeURIComponent(String(item.id)))
        const detail = detailPayload.data || {}
        const title = String(detail.name || item.name || ('#' + item.id)).trim()
        const remote = String(detail.connection_info || '').trim()
        const challengeType = String(detail.type || item.type || '')
        const typeDataId = String(detail.type_data?.id || item.type_data?.id || '')
        const dynamic = challengeType === 'dynamic_docker' || typeDataId === 'dynamic_docker'
        let description = String(detail.description || '').trim()
        if (!description) {
          description = remote
            ? '远程环境：' + remote
            : (dynamic ? '（动态容器题：需要远程靶机，宿主会自动启动容器并提供地址）' : '（平台未提供题干，请查看附件或平台页面）')
        }
        else if (remote && !description.includes(remote)) description += '\n\n远程环境：' + remote
        const files = Array.isArray(detail.files) ? detail.files : []
        const attachmentUrls = files.map(file => ({
          url: new URL(String(file), origin + '/').href,
          headers: { Cookie: cookie, 'CSRF-Token': csrfToken },
        }))
        const rawCategory = String(detail.category || item.category || '').trim()
        const category = CATEGORY_MAP[rawCategory.toLowerCase()] || rawCategory || 'Misc'
        await controller.createChallenge({
          title,
          category,
          description,
          needsRemote: dynamic || Boolean(remote),
          points: Number(detail.value ?? item.value) || null,
          source: 'platform',
          platformId: String(item.id),
          attachmentUrls,
          startImmediately: false,
        })
        imported.push({ platformId: String(item.id), title, category: rawCategory, files: files.length, remote: dynamic || Boolean(remote), dynamic })
      } catch (error) {
        failed.push({ platformId: String(item.id), error: error?.message || String(error) })
      }
    }
    let autoStarted = false
    if (body.autoStartSolvers !== false && imported.length) {
      try {
        await controller.startAllChallenges()
        autoStarted = true
      } catch (error) {
        failed.push({ platformId: '*', error: '启动解题失败：' + (error?.message || String(error)) })
      }
    }
    try { controller.saveState() } catch { /* ignore */ }
    return { ok: true, imported, failed, autoStarted }
  }

  function maskedModelSettings() {
    const llm = context.llm
    const brokerInfo = llm.brokerSummary()
    return {
      default: llm.currentSelection(),
      limits: llm.config.limits,
      localAuthorized: Boolean(context.sandbox?.sandboxStatus?.().localAuthorized),
      savedCredentialsPresent: Boolean(context.sandbox?.localCredentialsBlocked?.()),
      broker: {
        supported: Boolean(brokerInfo.supported),
        available: Boolean(brokerInfo.available),
        isolationVerified: Boolean(brokerInfo.isolationVerified),
        reason: String(brokerInfo.reason || ''),
        detail: String(brokerInfo.detail || ''),
        serviceAccount: String(brokerInfo.serviceAccount || ''),
        httpsOnly: brokerInfo.httpsOnly !== false,
        quota: brokerInfo.quota || null,
        usage: brokerInfo.usage || null,
      },
      providers: llm.listProviders().map(item => {
        const provider = llm.provider(item.id)
        const brokerRecord = llm.brokerProviderRecord(provider)
        return {
          id: provider.id,
          name: provider.name,
          baseURL: provider.baseURL,
          apiKeyEnv: provider.apiKeyEnv,
          hasKey: llm.hasConfiguredKey(provider),
          hasSavedKey: Boolean(String(provider.apiKey || '').trim()),
          hasSessionKey: llm.hasSessionKey(provider),
          brokerManaged: Boolean(provider.brokerManaged),
          hasBrokerKey: llm.hasBrokerKey(provider),
          brokerIssue: llm.brokerIssue(provider),
          brokerBoundURL: String(brokerRecord?.boundBaseURL || ''),
          brokerOrphaned: Boolean(!provider.brokerManaged && brokerRecord?.configured),
          keySource: llm.keySource(provider),
          models: (provider.models || []).map(model => ({ id: model.id, name: model.name || model.id })),
        }
      }),
    }
  }

  // ------------------------------------------------------------- host SSE
  // One shared event stream for the new UI: coarse "state changed" notifications and incremental
  // session timeline events. The frontend only fetches the overview for state notifications.
  const sseClients = new Set()
  function writeSse(res, event, data) {
    if (res.writableEnded || res.destroyed) return
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    } catch { /* broken pipe; close handler cleans up */ }
  }
  function broadcastSse(event, data) {
    for (const client of [...sseClients]) writeSse(client.res, event, data)
  }
  function activeAppWorkspaceId() {
    try { return context.appWorkspaces?.activeId?.() || null } catch { return null }
  }
  const unsubscribeStateSse = context.controller?.subscribeEvents?.((evt) => {
    if (!evt) return
    const payload = evt.payload && typeof evt.payload === 'object' ? evt.payload : {}
    broadcastSse('state', redactValue({
      eventType: evt.type || 'state_changed',
      ...payload,
      rev: context.controller.getLiveStateVersion?.(),
      activeWorkspaceId: activeAppWorkspaceId(),
      at: new Date().toISOString(),
    }))
  }) || (() => {})
  const unsubscribeSessionSse = context.on('session/event', (session, event) => {
    if (!event) return
    const agent = session?.id ? context.agents.get(session.id) : null
    let appWorkspaceId = null
    try { appWorkspaceId = agent ? context.resolveAppWorkspaceId(agent) : null } catch { appWorkspaceId = agent?.appWorkspaceId || null }
    broadcastSse('session', {
      sessionId: session?.id || '',
      challengeId: context.controller?.roleFor?.(session?.id)?.challengeId || null,
      appWorkspaceId,
      event: redactValue(event),
      at: new Date().toISOString(),
    })
  })

  // --------------------------------------------------------- PolarCTF container pump
  // PolarCTF dynamic_docker challenges use the CTFd-Whale plugin. When a solver asks for a
  // remote environment (status waiting_remote), start its container and hand back the URL.
  const whaleState = new Map()
  let whaleTimer = null

  async function whaleContainerRequest(origin, creds, platformId, method) {
    const response = await fetch(`${origin}/api/v1/plugins/ctfd-whale/container?challenge_id=${encodeURIComponent(platformId)}`, {
      method,
      headers: {
        cookie: creds.cookie,
        'csrf-token': creds.token,
        'x-requested-with': 'XMLHttpRequest',
        accept: 'application/json, text/plain, */*',
        'content-type': 'application/json',
        referer: origin + '/',
      },
      body: method === 'POST' ? '{}' : undefined,
    })
    const text = await response.text()
    let data = null
    try { data = JSON.parse(text) } catch { /* not JSON */ }
    if (!response.ok || !data || data.success === false) {
      throw new Error(`Whale ${method} 失败（HTTP ${response.status}）：${String(data?.message || text || '').slice(0, 200)}`)
    }
    return data
  }

  async function ensureWhaleContainer(origin, creds, platformId) {
    let data = await whaleContainerRequest(origin, creds, platformId, 'GET')
    if (data?.data?.user_access) return data.data
    await whaleContainerRequest(origin, creds, platformId, 'POST')
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 2000))
      data = await whaleContainerRequest(origin, creds, platformId, 'GET')
      if (data?.data?.user_access) return data.data
    }
    throw new Error('容器启动超时（60 秒内未拿到 user_access）')
  }

  async function pumpPolarContainers() {
    try {
      const controller = context.controller
      if (!controller || typeof controller.initialized !== 'function' || !controller.initialized()) return
      const creds = controller.readContestCredentials?.('challenges')
      if (!creds || !creds.cookie || !creds.token || !creds.url) return
      let origin = ''
      let hostname = ''
      try {
        const parsed = new URL(creds.url)
        origin = parsed.origin
        hostname = parsed.hostname
      } catch { return }
      if (!/(^|\.)polarctf\.com$/i.test(hostname)) return
      for (const challenge of Object.values(controller.state.challenges || {})) {
        if (!challenge || challenge.source !== 'platform' || !challenge.platformId) continue
        const state = whaleState.get(challenge.id) || {}
        if (challenge.status === 'solved' && state.started && !state.stopped && !state.busy) {
          whaleState.set(challenge.id, { ...state, busy: true })
          try {
            await whaleContainerRequest(origin, creds, String(challenge.platformId), 'DELETE')
          } catch { /* ignore cleanup failures */ }
          whaleState.set(challenge.id, { ...state, busy: false, stopped: true })
          continue
        }
        if (challenge.needsRemote !== true || challenge.status !== 'waiting_remote') continue
        if (state.busy) continue
        whaleState.set(challenge.id, { ...state, busy: true })
        try {
          const info = await ensureWhaleContainer(origin, creds, String(challenge.platformId))
          const endpoint = String(info.user_access || '').trim()
          if (!endpoint) throw new Error('容器接口没有返回 user_access')
          if (challenge.status === 'waiting_remote') {
            await controller.provideRemote(challenge.id, endpoint, 'agent0')
            const live = controller.state.challenges?.[challenge.id]
            if (live) {
              live.container = {
                ...(live.container || {}),
                status: 'running',
                endpoint,
                startedAt: new Date().toISOString(),
                message: '平台容器已自动启动',
              }
              controller.saveState()
            }
          }
          whaleState.set(challenge.id, { ...state, busy: false, started: true, stopped: false, endpoint })
        } catch (error) {
          console.error('[host] polar container pump:', error?.message || error)
          whaleState.set(challenge.id, { ...state, busy: false })
        }
      }
    } catch (error) {
      console.error('[host] polar container pump failed:', error?.message || error)
    }
  }

  whaleTimer = setInterval(() => { void pumpPolarContainers() }, 4000)
  whaleTimer.unref?.()

  // One writer per host. An async broker request must never overlap local consent.
  let savingModel = false
  const rejectBusy = res => json(res, 409, { ok: false, code: 'model_save_busy', error: '正在保存模型设置，请稍后重试' })
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
      res.setHeader('Referrer-Policy', 'no-referrer')
      const denied = security.check(req, url)
      if (denied) {
        json(res, denied, { ok: false, error: denied === 401 ? '授权失效，请使用本次启动的工作台链接重新打开。' : '拒绝不受信任的请求或格式' })
        return
      }
      if (req.method === 'POST' && url.pathname === '/app/sandbox/authorize-local') {
        const body = await readBody(req)
        if (body.acceptHostFileAccess !== true) {
          json(res, 403, { ok: false, code: 'local_consent_required', error: '需要确认宿主文件访问风险' })
          return
        }
        if (savingModel) return rejectBusy(res)
        context.sandbox.authorizeLocal()
        json(res, 200, { ok: true })
        return
      }
      if (req.method === 'GET' && url.pathname === '/host/events') {
        if (sseClients.size >= 32) {
          const oldest = sseClients.values().next().value
          try { oldest?.res?.end() } catch { /* ignore */ }
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        res.write(`retry: 2000\n\n`)
        writeSse(res, 'ready', {
          ok: true,
          rev: context.controller?.getLiveStateVersion?.() || null,
          activeId: activeAppWorkspaceId(),
          at: new Date().toISOString(),
        })
        const client = { res }
        sseClients.add(client)
        const keepAlive = setInterval(() => {
          if (res.writableEnded || res.destroyed) return
          try { res.write(': ping\n\n') } catch { /* ignore */ }
        }, 20000)
        keepAlive.unref?.()
        const cleanup = () => {
          clearInterval(keepAlive)
          sseClients.delete(client)
        }
        res.on?.('close', cleanup)
        res.on?.('error', cleanup)
        return
      }
      if (await appApi.handle(req, res, url)) return
      if (req.method === 'GET' && url.pathname === '/') {
        const appIndex = path.join(here, 'ui', 'app', 'index.html')
        serveFile(res, fs.existsSync(appIndex) ? appIndex : path.join(here, 'ui', 'index.html'))
        return
      }
      if (req.method === 'GET' && (url.pathname === '/legacy' || url.pathname === '/legacy/')) {
        serveFile(res, path.join(here, 'ui', 'index.html'))
        return
      }
      if (req.method === 'GET' && url.pathname.startsWith('/ui/app/')) {
        const appDir = path.join(here, 'ui', 'app')
        const rel = decodeURIComponent(url.pathname.slice('/ui/app/'.length))
        const target = path.resolve(appDir, rel)
        if (target !== appDir && !target.startsWith(appDir + path.sep)) {
          json(res, 403, { ok: false, error: 'Forbidden' })
          return
        }
        serveFile(res, target)
        return
      }
      if (req.method === 'GET' && uiFiles.has(url.pathname)) {
        serveFile(res, uiFiles.get(url.pathname))
        return
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        const env = context.envProbe
        json(res, 200, {
          ok: true,
          name: 'vanguard-ctf-standalone',
          version: appVersion,
          home,
          config: configInfo.file,
          routes: context.routes.map(r => r.path),
          model: context.llm.currentSelection(),
          mcp: { ready: context.mcp.ready, tools: context.mcp.tools.length },
          sandbox: context.sandbox?.describe?.() || null,
          env: env ? {
            wslAvailable: Boolean(env.wsl.available),
            wslDistro: env.wsl.distro,
            remoteNodes: env.remote.count,
            arsenalAvailable: env.arsenal.available,
            arsenalTotal: env.arsenal.total,
            pythonMissing: env.python.missing,
            mcpReady: Boolean(env.mcp.ready),
            probedAt: env.generatedAt,
          } : null,
        })
        return
      }
      if (req.method === 'GET' && url.pathname === '/host/session') {
        const id = url.searchParams.get('id') || ''
        const agent = context.agents.get(id) || (await context.sessionController.resolveAgent(id))?.agent
        if (!agent) { json(res, 404, { ok: false, error: '会话不存在或尚未启动' }); return }
        json(res, 200, { ok: true, ...agent.chatSnapshot() })
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/session/send') {
        const body = await readBody(req)
        context.sandbox.assertExecutionAllowed()
        const sessionId = String(body.sessionId || '')
        const text = String(body.text || '').trim()
        if (!sessionId || !text) { json(res, 400, { ok: false, error: '缺少 sessionId 或 text' }); return }
        const controller = context.controller
        const role = controller?.roleFor?.(sessionId)
        const challenge = role?.kind === 'challenge-solver' && controller?.state
          ? controller.state.challenges?.[role.challengeId]
          : null
        const trimmed = text.slice(0, 20000)
        if (challenge && challenge.status === 'waiting_remote' && typeof controller.provideRemote === 'function') {
          // While a solver is waiting for an environment, the message channel is how the user supplies it.
          await controller.provideRemote(challenge.id, trimmed, 'user')
        } else if (controller && typeof controller.wakeSession === 'function') {
          const agent = context.agents.get(sessionId)
          if (!agent && challenge) {
            json(res, 404, { ok: false, error: '会话尚未启动，请先点击「开始任务」', code: 'session_not_started' })
            return
          }
          if (challenge && !challenge.solverRunning && !['solved', 'candidate', 'creating'].includes(challenge.status)
            && typeof controller.markSolverActive === 'function') {
            controller.markSolverActive(challenge.id)
          }
          await controller.wakeSession(sessionId, trimmed, 'user')
        } else {
          const agent = context.agents.get(sessionId)
          if (!agent) throw new Error('会话不存在')
          agent.followup({ role: 'user', content: [{ type: 'text', text: trimmed }], source: { kind: 'user' } })
        }
        json(res, 200, { ok: true })
        return
      }
      if (req.method === 'GET' && url.pathname === '/host/challenge/wp') {
        const id = url.searchParams.get('id') || ''
        const challenge = context.controller?.state?.challenges?.[id]
        if (!challenge) { json(res, 404, { ok: false, error: '题目不存在' }); return }
        const read = name => { try { return fs.readFileSync(path.join(challenge.absDir, name), 'utf8') } catch { return '' } }
        const wp = read('wp.md')
        json(res, 200, {
          ok: true,
          challengeId: id,
          title: challenge.title,
          flag: challenge.finalFlag || challenge.candidateFlag || '',
          wp,
          hasWp: Boolean(wp.trim()),
          description: read('题目描述.md'),
        })
        return
      }
      if (req.method === 'GET' && url.pathname === '/favicon.ico') {
        const icoFile = path.join(here, 'assets', 'cust-emblem.ico')
        if (fs.existsSync(icoFile)) { serveFile(res, icoFile); return }
        res.writeHead(204)
        res.end()
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/import/polar') {
        try {
          const body = await readBody(req)
          const result = await importPolar(body)
          json(res, 200, result)
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, code: error.code, error: error?.message || String(error) })
        }
        return
      }
      if (req.method === 'GET' && url.pathname === '/host/settings') {
        await context.llm.refreshBrokerStatus()
        json(res, 200, { ok: true, model: maskedModelSettings() })
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/settings/model') {
        const body = await readBody(req)
        if (savingModel) return rejectBusy(res)
        savingModel = true
        try {
          const llm = context.llm
          await llm.refreshBrokerStatus()
          const brokerState = llm.brokerSummary()
          // Validate the entire edit before changing the live provider, calling the broker, or saving to disk.
          const next = structuredClone(llm.config)
          if (body.limits !== undefined) {
            if (!body.limits || typeof body.limits !== 'object' || Array.isArray(body.limits)) throw new Error('预算格式无效')
            next.limits = normalizeLimits({ ...next.limits, ...body.limits })
          }
          const changed = []
          const sessionOps = []
          const brokerOps = []
          const providers = Array.isArray(body.providers) ? body.providers : []
          for (const item of providers) {
            if (!item || typeof item.id !== 'string') continue
            const target = next.providers.find(p => p.id === item.id)
            if (!target) continue
            const existingBrokerRec = llm.brokerProviderRecord(target)
            const persistentKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : ''
            const ephemeralKey = typeof item.sessionKey === 'string' ? item.sessionKey.trim() : ''
            const hostedKey = typeof item.brokerKey === 'string' ? item.brokerKey.trim() : ''
            const providedCount = [Boolean(persistentKey), Boolean(ephemeralKey), Boolean(hostedKey)].filter(Boolean).length
            if (providedCount > 1) {
              throw new Error('同一个供应商每次只能选择一种密钥保存或托管方式')
            }
            if (persistentKey && item.clearKey === true) {
              throw new Error('不能同时填写并清除已保存的密钥')
            }
            if (ephemeralKey && item.clearSessionKey === true) {
              throw new Error('不能同时填写并清除仅本次使用的密钥')
            }
            if (hostedKey && (item.clearBrokerKey === true || item.unbindBrokerLocal === true)) {
              throw new Error('不能同时填写并清除或解绑服务托管密钥')
            }
            const address = typeof item.baseURL === 'string' && item.baseURL.trim()
            if (item.baseURL !== undefined && !address && target.baseURL) throw new Error('请填写完整的模型地址')
            const addressChanged = address && address !== target.baseURL
            // A local reset or unlink does not authorize replacing the service's other binding.
            if (existingBrokerRec?.configured && existingBrokerRec.boundBaseURL !== target.baseURL &&
                (hostedKey || (addressChanged && !item.unbindBrokerLocal))) {
              json(res, 409, { ok: false, code: 'broker_binding_conflict', error: '服务仍绑定其他地址，请先单独清除旧托管密钥并保存，再设置新地址。' })
              return
            }
            if (addressChanged) {
              if (item.confirmPreviousBaseURL !== target.baseURL) {
                json(res, 409, { ok: false, code: 'confirm_base_url', error: '请核对并确认模型地址变更。' })
                return
              }
              const url = parseProviderBaseUrl(address)
              changed.push({ id: target.id, origin: url.origin })
              target.baseURL = address
              target.apiKey = ''
              target.apiKeyEnv = ''
              sessionOps.push({ action: 'clear', id: target.id })
              if ((target.brokerManaged || existingBrokerRec?.configured) && !hostedKey) {
                if (item.unbindBrokerLocal === true) {
                  target.brokerManaged = false
                } else {
                  brokerOps.push({ action: 'clear', id: target.id })
                  target.brokerManaged = false
                }
              }
            }
            if (item.clearKey === true) target.apiKey = ''
            if (item.clearSessionKey === true) sessionOps.push({ action: 'clear', id: target.id })
            if (item.clearBrokerKey === true) {
              brokerOps.push({ action: 'clear', id: target.id })
              target.brokerManaged = false
            } else if (item.unbindBrokerLocal === true) {
              target.brokerManaged = false
            }
            if (persistentKey) {
              if (context.sandbox.localAuthorized) {
                throw new Error('已授权本地执行，本次运行不能将密钥写入磁盘。请选择「服务托管」或「仅本次使用」，或重启应用并保持本机执行未授权后再保存到本机。')
              }
              target.apiKey = persistentKey
              if (target.brokerManaged) {
                if (brokerState.available && brokerState.isolationVerified) {
                  brokerOps.push({ action: 'clear', id: target.id })
                }
                target.brokerManaged = false
              }
              sessionOps.push({ action: 'clear', id: target.id })
            }
            if (ephemeralKey) {
              if (!target.baseURL) throw new Error('请先填写完整的模型地址，再设置仅本次使用的密钥')
              parseProviderBaseUrl(target.baseURL)
              sessionOps.push({ action: 'set', id: target.id, baseURL: target.baseURL, apiKey: ephemeralKey })
            }
            if (hostedKey) {
              if (!target.baseURL) throw new Error('请先填写完整的模型地址，再设置服务托管密钥')
              parseBrokerBaseUrl(target.baseURL, { allowLoopbackHttp: brokerState.httpsOnly === false })
              if (!llm.broker || !llm.broker.supported || !brokerState.available || !brokerState.isolationVerified) {
                throw Object.assign(
                  new Error(brokerState.detail || '独立密钥托管服务不可用或隔离校验未通过，已拒绝托管（不会退回明文保存）'),
                  { code: brokerState.reason || 'broker_unavailable', statusCode: 503 },
                )
              }
              brokerOps.push({
                action: 'set',
                id: target.id,
                baseURL: target.baseURL,
                apiKey: hostedKey,
                confirmPreviousBaseURL: item.confirmPreviousBaseURL || '',
              })
              target.brokerManaged = true
              sessionOps.push({ action: 'clear', id: target.id })
            }
            if (Array.isArray(item.models)) {
              const models = item.models
                .map(value => (typeof value === 'string'
                  ? { id: value.trim(), name: value.trim() }
                  : { id: String(value?.id ?? '').trim(), name: String(value?.name ?? value?.id ?? '').trim() }))
                .filter(model => model.id)
              if (models.length) target.models = models
            }
            // Allow an unused custom slot, but validate even unchanged URLs from older settings.
            if (!addressChanged && (target.baseURL || target.apiKey || ephemeralKey || hostedKey || target.brokerManaged || target.models.length)) {
              parseProviderBaseUrl(target.baseURL)
            }
          }
          if (body.default && typeof body.default === 'object') {
            const provider = String(body.default.provider || '').trim()
            const model = String(body.default.model || '').trim()
            if (provider && model) {
              if (!next.providers.find(p => p.id === provider)?.models.some(m => m.id === model)) {
                throw new Error('所选供应商或模型不可用')
              }
              next.default = { provider, model }
            }
          }
          if (brokerOps.length) {
            if (!llm.broker || !llm.broker.supported) {
              throw Object.assign(
                new Error('独立密钥托管服务当前不可用，无法确认托管密钥操作。如需仅解除本地关联，请选择「仅本地解绑」。'),
                { code: 'broker_unavailable', statusCode: 503 },
              )
            }
            for (const op of brokerOps) {
              if (op.action === 'clear') {
                await llm.broker.clearKey({ provider: op.id })
              } else if (op.action === 'set') {
                await llm.broker.setKey({
                  provider: op.id,
                  baseURL: op.baseURL,
                  apiKey: op.apiKey,
                  confirmPreviousBaseURL: op.confirmPreviousBaseURL,
                })
              }
            }
          }
          if (context.sandbox.localAuthorized && providers.some(p => p?.apiKey?.trim?.())) {
            throw new Error('本机执行已授权，无法保存旧版磁盘密钥')
          }
          const diskChanged = JSON.stringify(next) !== JSON.stringify(llm.config)
          if (diskChanged) {
            saveConfig(home, next, options.vault)
            llm.config = next
            llm.defaultSelection = { ...next.default }
          }
          for (const op of sessionOps) {
            if (op.action === 'clear') llm.clearSessionKey(op.id)
            else if (op.action === 'set') llm.setSessionKey(op.id, op.baseURL, op.apiKey)
          }
          await llm.refreshBrokerStatus()
          if (changed.length) {
            try {
              fs.appendFileSync(path.join(logDir, 'provider-changes.jsonl'), JSON.stringify({ at: new Date().toISOString(), changed }) + '\n')
            } catch { console.warn('[host] 模型地址变更记录写入失败') }
          }
          json(res, 200, { ok: true, model: maskedModelSettings() })
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, code: error.code, error: error?.message || String(error) })
        } finally {
          savingModel = false
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/settings/model/discover') {
        try {
          const body = await readBody(req)
          json(res, 200, await discoverModels(context.llm, body))
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, error: error instanceof SyntaxError ? '请求格式错误' : error.message })
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/settings/model/test') {
        try {
          const body = await readBody(req)
          const llm = context.llm
          const selection = { provider: String(body.provider || '').trim(), model: String(body.model || '').trim() }
          const started = Date.now()
          const abort = new AbortController()
          const timer = setTimeout(() => { try { abort.abort() } catch { /* ignore */ } }, 20000)
          timer.unref?.()
          let preview = ''
          try {
            const call = await llm.prepareCall(selection, abort.signal)
            for await (const chunk of call.stream({
              system: 'Connectivity health probe. Reply with OK.',
              messages: [{ role: 'user', content: 'Reply with OK.' }],
              maxTokens: 16,
              signal: abort.signal,
            })) {
              if (chunk.type === 'text-delta') preview += chunk.text
              if (chunk.type === 'finish') {
                if (chunk.reason?.kind === 'aborted') throw new Error('测试请求超时')
                if (chunk.reason?.kind === 'error') throw new Error(chunk.reason.error?.message || '模型返回错误')
                break
              }
            }
          } finally {
            clearTimeout(timer)
          }
          json(res, 200, { ok: true, preview: preview.trim().slice(0, 80) || 'OK', latencyMs: Date.now() - started })
        } catch (error) {
          json(res, 200, { ok: false, error: error?.message || String(error) })
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/challenge/start') {
        try {
          const body = await readBody(req)
          const controller = context.controller
          const challengeId = String(body.challengeId || '')
          const challenge = controller?.state?.challenges?.[challengeId]
          if (!challenge) { json(res, 404, { ok: false, error: '题目不存在' }); return }
          await controller.startChallenge(challengeId, { force: false })
          json(res, 200, { ok: true })
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, code: error.code, error: error?.message || String(error) })
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/challenge/start-all') {
        try {
          const controller = context.controller
          await controller.startAllChallenges()
          json(res, 200, { ok: true })
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, code: error.code, error: error?.message || String(error) })
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/challenge/create') {
        try {
          const body = await readBody(req, 320 * 1024 * 1024)
          const controller = context.controller
          if (!controller || !controller.initialized()) throw new Error('CTF 模式尚未初始化')
          if (body.startImmediately === true) context.sandbox.assertExecutionAllowed()
          const before = new Set(Object.keys(controller.state.challenges || {}))
          const remoteText = String(body.remoteText || '').trim()
          const title = String(body.title || '').trim() || '未命名题目'
          let description = String(body.description || '').trim()
          if (!description) description = '（未提供题干，请分析附件）'
          await controller.createChallenge({
            title,
            category: String(body.category || 'Misc').trim() || 'Misc',
            description,
            customNotes: String(body.customNotes || '').slice(0, 2000),
            tags: Array.isArray(body.tags) ? body.tags : [],
            points: body.points === null || body.points === undefined || body.points === '' ? null : Number(body.points),
            needsRemote: Boolean(remoteText) || Boolean(body.needsRemote),
            attachments: Array.isArray(body.attachments) ? body.attachments : [],
            startImmediately: false,
          })
          const challengeId = Object.keys(controller.state.challenges || {}).find(id => !before.has(id))
          if (!challengeId) throw new Error('题目创建失败：未找到新题目')
          if (remoteText) controller.updateChallenge(challengeId, { remoteText })
          if (body.startImmediately === true) await controller.startChallenge(challengeId, { force: false })
          json(res, 200, { ok: true, challengeId })
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, code: error.code, error: error?.message || String(error) })
        }
        return
      }
      if (req.method === 'POST' && url.pathname === '/host/challenge/update') {
        try {
          const body = await readBody(req, 320 * 1024 * 1024)
          const controller = context.controller
          const challengeId = String(body.challengeId || '')
          const challenge = controller?.state?.challenges?.[challengeId]
          if (!challenge) throw new Error('题目不存在')
          const patch = {}
          for (const key of ['title', 'category', 'description', 'customNotes', 'remoteText', 'points', 'tags', 'archived']) {
            if (body[key] !== undefined) patch[key] = body[key]
          }
          if (Array.isArray(body.addAttachments)) patch.addAttachments = body.addAttachments
          if (Array.isArray(body.removeAttachments)) patch.removeAttachments = body.removeAttachments
          if (Object.keys(patch).length > 0) controller.updateChallenge(challengeId, patch)
          const remoteText = String(body.remoteText || '').trim()
          if (remoteText) {
            const live = challenge.solverSessionId ? context.agents.get(challenge.solverSessionId) : null
            if (live && challenge.status !== 'solved' && challenge.status !== 'candidate') {
              try { await controller.provideRemote(challengeId, remoteText, 'user') } catch { /* keep saved information */ }
            }
          }
          json(res, 200, { ok: true })
        } catch (error) {
          json(res, error.statusCode || 400, { ok: false, code: error.code, error: error?.message || String(error) })
        }
        return
      }
      for (const route of [...context.routes]) {
        if (route.kind === 'prefix' && url.pathname.startsWith(route.path)) {
          await route.handler(req, res)
          return
        }
      }
      json(res, 404, { ok: false, error: 'Not found' })
    } catch (error) {
      if (error.statusCode) return json(res, error.statusCode, { ok: false, code: error.code, error: error.message })
      console.error('[host] request failed:', error)
      json(res, 500, { ok: false, error: error?.message ?? String(error) })
    }
  })

  await new Promise((resolve, reject) => {
    const onError = error => reject(error)
    server.once('error', onError)
    server.listen(requestedPort, '127.0.0.1', () => {
      server.off('error', onError)
      resolve()
    })
  })
  const port = server.address().port

  console.log(`[host] vanguard-ctf-standalone listening on http://127.0.0.1:${port}`)
  console.log(`[host] data dir (DSH_HOME): ${home}`)
  console.log(`[host] provider config: ${configInfo.file}`)
  const llm = context.llm
  for (const p of llm.listProviders()) {
    const configured = llm.hasConfiguredKey(llm.provider(p.id))
    console.log(`[host] provider ${p.id} (${p.name}): ${configured ? 'API key ready' : 'API key missing — set ' + (llm.provider(p.id).apiKeyEnv || 'apiKey in providers.json')}`)
  }
  console.log(`[host] default model: ${llm.currentSelection().provider}/${llm.currentSelection().model}`)
  if (!fs.existsSync(path.join(home, 'README.txt'))) {
    try {
      fs.writeFileSync(path.join(home, 'README.txt'), 'Vanguard CTF standalone data directory.\nSet provider API keys in providers.json or via DEEPSEEK_API_KEY / ZHIPU_API_KEY.\n')
    } catch { /* ignore */ }
  }

  return {
    server,
    token: security.token,
    context,
    home,
    port,
    configFile: configInfo.file,
    async close() {
      if (whaleTimer) { clearInterval(whaleTimer); whaleTimer = null }
      try { unsubscribeStateSse() } catch { /* ignore */ }
      try { unsubscribeSessionSse() } catch { /* ignore */ }
      for (const client of [...sseClients]) {
        try { client.res.end() } catch { /* ignore */ }
      }
      sseClients.clear()
      try { context.contextDispose() } catch { /* ignore */ }
      try { context.mcp.dispose() } catch { /* ignore */ }
      await new Promise(resolve => {
        // Let pending responses finish, but bound the wait if a renderer
        // reconnected an event stream during shutdown.
        const timer = setTimeout(() => server.closeAllConnections(), 1500)
        timer.unref()
        server.close(() => { clearTimeout(timer); resolve() })
      })
    },
  }
}
