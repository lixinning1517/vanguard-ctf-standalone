import { CtfController } from './lib/controller.js'
import { localResourceTelemetry, readComputeConfig } from './lib/compute.js'

export const inject = ['webServer', 'agents', 'sessionController', 'sessionTitle', 'workspaceRegistry', 'approval', 'llm', 'agentDefaultModel']

const ROUTE_PREFIX = '/ctf-plugin/api'

function sendJson(res, status, value) {
  if (res.headersSent) return
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readJson(req, limit = 320 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > limit) {
      const error = new Error('请求内容过大')
      error.statusCode = 413
      throw error
    }
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw.trim()) return {}
  try {
    return JSON.parse(raw)
  } catch {
    const error = new Error('请求体不是有效的 JSON')
    error.statusCode = 400
    throw error
  }
}

export function apply(ctx) {
  const controller = new CtfController(ctx)
  ctx.controller = controller
  const sseClients = new Set()

  const onCreate = (payload) => {
    const agent = payload?.agent
    if (!agent) return
    controller.attachRole(agent)
  }
  ctx.on('agent/created', onCreate)
  ctx.on('session/event', (session, event) => {
    if (!event) return
    const sid = session?.id ?? ''
    if (event.type === 'user/message') {
      try {
        controller.onSolverUserMessage(sid, event.data)
      } catch (error) {
        controller.log('onSolverUserMessage failed', error)
      }
      return
    }
    if (event.type === 'turn/end') {
      try {
        controller.onSessionTurnEnd(sid, event.data)
      } catch (error) {
        controller.log('onSessionTurnEnd failed', error)
      }
      return
    }
    if (event.type === 'model/selection') {
      try {
        controller.onSessionModelSelection(sid, event.data)
      } catch (error) {
        controller.log('onSessionModelSelection failed', error)
      }
      return
    }
    if (event.type === 'request/header') {
      try {
        controller.onSessionRequestHeader(sid, event.data)
      } catch (error) {
        controller.log('onSessionRequestHeader failed', error)
      }
      return
    }
    if (event.type === 'llm/retry') {
      try {
        controller.onSessionLlmRetry(sid, event.data)
      } catch (error) {
        controller.log('onSessionLlmRetry failed', error)
      }
      return
    }
    if (event.type === 'step/start' || event.type === 'llm/retry-started') {
      try {
        controller.onSessionRetryCleared(sid)
      } catch (error) {
        controller.log('onSessionRetryCleared failed', error)
      }
    }
  })
  try {
    ctx.on?.('agent/error', (payload) => {
      try {
        const sid = payload?.agent?.id ?? ''
        controller.onAgentError(sid, payload?.error)
      } catch (error) {
        controller.log('onAgentError failed', error)
      }
    })
  } catch { /* optional event */ }
  try {
    ctx.on?.('workspace/session-stop', (req) => {
      try {
        const ids = Array.isArray(req?.sessionIds)
          ? req.sessionIds
          : (req?.sessionId ? [req.sessionId] : [])
        if (ids.length > 0) controller.onWorkspaceSessionsStop(ids)
      } catch (error) {
        controller.log('onWorkspaceSessionsStop failed', error)
      }
    })
  } catch { /* optional event */ }
  for (const catalogEvent of [
    'llm/adapters-updated',
    'llm/models-updated',
    'settings/document-updated',
    'credentials/record-updated',
    'credentials/reference-updated',
  ]) {
    try {
      ctx.on?.(catalogEvent, () => {
        try { controller.invalidateModelCatalog() } catch { /* ignore */ }
      })
    } catch { /* optional event */ }
  }
  for (const agent of ctx.agents.list()) {
    const role = controller.roleFor(agent.id)
    if (!role) continue
    try { ctx.approval.setPolicy(agent, 'never') } catch { /* ignore */ }
    controller.attachRole(agent)
  }

  const handler = async (req, res) => {
    try {
      if (!req.url) {
        sendJson(res, 400, { ok: false, error: '缺少 URL' })
        return
      }
      const parsedUrl = new URL(req.url, 'http://dsh.local')
      const pathname = parsedUrl.pathname
      const sub = pathname.startsWith(ROUTE_PREFIX) ? pathname.slice(ROUTE_PREFIX.length) : ''

      if (req.method === 'GET' && sub === '/state') {
        const clientRev = parsedUrl.searchParams.get('rev')
        const liveRev = controller.getLiveStateVersion()
        if (clientRev && clientRev === liveRev) {
          sendJson(res, 200, { ok: true, unchanged: true, rev: liveRev })
          return
        }
        sendJson(res, 200, { ok: true, rev: liveRev, ...controller.uiState() })
        return
      }

      if (req.method === 'GET' && sub === '/files') {
        sendJson(res, 200, { ok: true, files: await controller.filesUiAsync() })
        return
      }

      if (req.method === 'GET' && sub === '/vault') {
        sendJson(res, 200, { ok: true, items: controller.listVault() })
        return
      }

      if (req.method === 'GET' && sub === '/baidu/status') {
        const fresh = parsedUrl.searchParams.get('fresh') === '1'
        sendJson(res, 200, { ok: true, baidu: await controller.baiduUiAsync(fresh) })
        return
      }

      if (req.method === 'GET' && sub === '/baidu/scan') {
        const challengeId = parsedUrl.searchParams.get('challengeId') || ''
        sendJson(res, 200, { ok: true, ...(await controller.scanBaiduDownloadsAsync(challengeId)) })
        return
      }

      if (req.method === 'GET' && sub === '/compute/status') {
        const fresh = parsedUrl.searchParams.get('fresh') === '1'
        sendJson(res, 200, { ok: true, compute: await controller.computeUiAsync(fresh) })
        return
      }

      if (req.method === 'GET' && sub === '/compute/telemetry') {
        const telemetry = localResourceTelemetry(readComputeConfig(controller.home))
        sendJson(res, 200, { ok: true, telemetry })
        return
      }

      if (req.method === 'GET' && sub === '/models/catalog') {
        const fresh = parsedUrl.searchParams.get('fresh') === '1'
        const inspect = parsedUrl.searchParams.get('inspect') === '1'
        if (inspect && controller.initialized()) {
          try { await controller.inspectSessionsModelsAsync({ force: false }) } catch { /* ignore */ }
        }
        sendJson(res, 200, { ok: true, ...(await controller.getModelCatalogAsync(fresh)) })
        return
      }

      if (req.method === 'GET' && sub === '/events') {
        const MAX_SSE_CLIENTS = 32
        while (sseClients.size >= MAX_SSE_CLIENTS) {
          const oldest = sseClients.values().next().value
          if (typeof oldest === 'function') oldest()
          else break
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, rev: controller.getLiveStateVersion() })}\n\n`)
        const unsubscribe = controller.subscribeEvents((evt) => {
          if (res.writableEnded || res.destroyed) return
          try {
            const payload = evt.payload && typeof evt.payload === 'object'
              ? { ...evt.payload, rev: controller.getLiveStateVersion() }
              : evt.payload
            res.write(`event: ${evt.type}\ndata: ${JSON.stringify(payload)}\n\n`)
          } catch { /* ignore broken pipe */ }
        })
        const keepAlive = setInterval(() => {
          if (res.writableEnded || res.destroyed) return
          try { res.write(': ping\n\n') } catch { /* ignore */ }
        }, 20000)
        keepAlive.unref?.()
        let cleaned = false
        const cleanup = () => {
          if (cleaned) return
          cleaned = true
          clearInterval(keepAlive)
          unsubscribe()
          sseClients.delete(cleanup)
          try {
            if (!res.writableEnded) res.end()
          } catch { /* ignore */ }
        }
        sseClients.add(cleanup)
        req.on('close', cleanup)
        req.on?.('error', cleanup)
        res.on?.('close', cleanup)
        res.on?.('error', cleanup)
        return
      }

      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: '只支持 GET /state、/files、/vault、/events、/baidu/*、/compute/status、/compute/telemetry、/models/catalog 和 POST 操作' })
        return
      }

      if (sub === '/init') {
        const body = await readJson(req, 64 * 1024)
        const state = await controller.init(body.root)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/reset') {
        const state = controller.deactivate()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/settings') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.updateSettings(body)
        sendJson(res, 200, { ok: true, rev: controller.getLiveStateVersion(), ...state })
        return
      }

      if (sub === '/adapter/clear') {
        const state = controller.clearAdapterCache()
        sendJson(res, 200, { ok: true, rev: controller.getLiveStateVersion(), ...state })
        return
      }

      if (sub === '/challenge/create') {
        const body = await readJson(req)
        const state = await controller.createChallenge(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/analyze') {
        const body = await readJson(req, 256 * 1024)
        sendJson(res, 200, { ok: true, meta: controller.analyzeChallengeText(body) })
        return
      }

      if (sub === '/challenge/download-attachments') {
        const body = await readJson(req, 256 * 1024)
        const state = await controller.downloadChallengeAttachments(body.challengeId, body.urls)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/submit-now') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.submitChallengeNow(body.challengeId)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/update') {
        const body = await readJson(req)
        const state = controller.updateChallenge(body.challengeId, body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/start') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.startChallenge(body.challengeId, { force: Boolean(body.force) })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/stop') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.stopChallenge(body.challengeId)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/start-all') {
        const state = await controller.startAllChallenges()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/stop-all') {
        const state = controller.stopAllChallenges()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/delete') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.deleteChallenge(body.challengeId)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/container') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.requestContainerAction(body.challengeId, body.action || 'start', body.reason || '')
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/containers/sync-live') {
        const state = await controller.syncLiveContainersFromPlatform()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/remote') {
        const body = await readJson(req, 1024 * 1024)
        const state = await controller.provideRemote(body.challengeId, body.text)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/verify') {
        const body = await readJson(req, 1024 * 1024)
        const state = await controller.verifyFlag({ challengeId: body.challengeId, verdict: body.verdict })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/vault/save') {
        const body = await readJson(req, 256 * 1024)
        const item = controller.saveVaultEntry(body)
        sendJson(res, 200, { ok: true, item, items: controller.listVault(), ...controller.uiState() })
        return
      }

      if (sub === '/vault/delete') {
        const body = await readJson(req, 64 * 1024)
        controller.deleteVaultEntry(body.id)
        sendJson(res, 200, { ok: true, items: controller.listVault(), ...controller.uiState() })
        return
      }

      if (sub === '/vault/clear') {
        controller.clearVault()
        sendJson(res, 200, { ok: true, items: [], ...controller.uiState() })
        return
      }

      if (sub === '/vault/import-batch') {
        const body = await readJson(req, 512 * 1024)
        const resBatch = controller.importVaultBatch(body.text)
        sendJson(res, 200, { ok: true, ...resBatch, items: controller.listVault(), ...controller.uiState() })
        return
      }

      if (sub === '/baidu/dirs') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.setBaiduDownloadDirs(body.dirs)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/baidu/handoff') {
        const body = await readJson(req, 64 * 1024)
        const state = await controller.startBaiduHandoff(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/baidu/watch/stop') {
        const state = controller.stopBaiduWatch()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/baidu/import') {
        const body = await readJson(req, 128 * 1024)
        const state = await controller.importFromBaiduDownloads({
          challengeId: body.challengeId,
          sourcePaths: body.sourcePaths,
          fromWatch: false,
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/settings') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.updateComputeSettings(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/node/save') {
        const body = await readJson(req, 256 * 1024)
        const state = controller.saveComputeNode(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/node/delete') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.deleteComputeNode(body.id)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/node/import-batch') {
        const body = await readJson(req, 512 * 1024)
        const state = controller.importComputeNodesBatch(body.text)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/probe') {
        const body = await readJson(req, 64 * 1024)
        const state = await controller.probeCompute({
          target: body.target || 'wsl',
          distro: body.distro || '',
          nodeId: body.nodeId || '',
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/sync') {
        const body = await readJson(req, 128 * 1024)
        const state = await controller.syncChallengeToCompute({
          challengeId: body.challengeId,
          target: body.target || 'wsl',
          nodeId: body.nodeId || '',
          subdir: body.subdir || '',
          wake: body.wake !== false,
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/compute/pull') {
        const body = await readJson(req, 128 * 1024)
        const state = await controller.pullFromComputeToChallenge({
          challengeId: body.challengeId,
          target: body.target || 'wsl',
          nodeId: body.nodeId || '',
          remotePath: body.remotePath || '',
          localSubdir: body.localSubdir || '分析',
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/models/config') {
        const body = await readJson(req, 128 * 1024)
        const state = await controller.updateModelConfig(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/models/probe') {
        const body = await readJson(req, 64 * 1024)
        const result = await controller.probeModelsAsync(body)
        sendJson(res, 200, { ok: true, ...result })
        return
      }

      if (sub === '/models/inspect-sessions') {
        await controller.inspectSessionsModelsAsync({ force: true })
        sendJson(res, 200, { ok: true, rev: controller.getLiveStateVersion(), ...controller.uiState() })
        return
      }

      if (sub === '/models/switch-challenge') {
        const body = await readJson(req, 64 * 1024)
        const state = await controller.switchChallengeModel(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/models/resume-errored') {
        const body = await readJson(req, 64 * 1024)
        const state = await controller.resumeErroredWithModel(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/models/reasoning-effort') {
        const body = await readJson(req, 64 * 1024)
        const state = await controller.setReasoningEffort(body)
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/import/start') {
        const body = await readJson(req, 1024 * 1024)
        const state = await controller.startChallengeImport({
          url: body.url,
          account: body.account,
          password: body.password,
          token: body.token,
          cookie: body.cookie,
          authType: body.authType,
          vaultId: body.vaultId,
          saveToVault: Boolean(body.saveToVault),
          profileName: body.profileName,
          notes: body.notes,
          autoDownloadAttachments: body.autoDownloadAttachments,
          autoSubmit: body.autoSubmit,
          autoStartSolvers: body.autoStartSolvers,
          autoManageContainers: body.autoManageContainers,
          contestFlagFormat: body.contestFlagFormat,
          maxConcurrentAgents: body.maxConcurrentAgents,
          maxActiveContainers: body.maxActiveContainers,
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/import/retry') {
        const state = await controller.retryChallengeImport()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/import/sync') {
        const state = await controller.syncChallengeImport()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/challenge/import/auto-submit') {
        const body = await readJson(req, 64 * 1024)
        const state = controller.setAutoSubmit(Boolean(body.enabled))
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/file/reveal') {
        const body = await readJson(req, 64 * 1024)
        await controller.revealPath(body.path)
        sendJson(res, 200, { ok: true })
        return
      }

      if (sub === '/theory/start') {
        const body = await readJson(req, 1024 * 1024)
        const state = await controller.startTheory({
          url: body.url,
          account: body.account,
          password: body.password,
          token: body.token,
          cookie: body.cookie,
          authType: body.authType,
          vaultId: body.vaultId,
          saveToVault: Boolean(body.saveToVault),
          profileName: body.profileName,
          notes: body.notes,
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/theory/retry') {
        const state = await controller.retryTheory()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/report/start') {
        const body = await readJson(req)
        const state = await controller.startReport({
          templateName: body.templateName,
          templateBase64: body.templateBase64,
        })
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      if (sub === '/report/resume') {
        const state = await controller.resumeReportExport()
        sendJson(res, 200, { ok: true, ...state })
        return
      }

      sendJson(res, 404, { ok: false, error: '未知的 CTF 接口' })
    } catch (error) {
      const status = Number.isInteger(error?.statusCode) ? error.statusCode : 400
      controller.log('API error:', error?.message ?? String(error))
      sendJson(res, status, { ok: false, code: error?.code, error: error?.message ?? String(error) })
    }
  }

  ctx.effect(() => {
    const disposeRoute = ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler,
    })
    return () => {
      try { disposeRoute() } catch { /* ignore */ }
      for (const cleanup of [...sseClients]) {
        try { cleanup() } catch { /* ignore */ }
      }
      sseClients.clear()
      controller.dispose()
    }
  }, 'dsh-ctf: HTTP API and tool cleanup')

  if (controller.legacyJudgeRepair) {
    ctx.effect(() => {
      const timer = setTimeout(() => {
        void controller.repairLegacyTheoryJudging().catch(error => {
          controller.log('legacy judge migration failed', error)
        })
      }, 1200)
      timer.unref?.()
      return () => clearTimeout(timer)
    }, 'dsh-ctf: migrate legacy batched judge')
  }

  if (controller.solverRecoveryNeeded) {
    ctx.effect(() => {
      const timer = setTimeout(() => {
        void controller.recoverStalledTheorySolvers().catch(error => {
          controller.log('stalled theory solver recovery failed', error)
        })
      }, 1000)
      timer.unref?.()
      return () => clearTimeout(timer)
    }, 'dsh-ctf: recover stalled theory solvers')
  }

  ctx.effect(() => {
    const timer = setTimeout(() => {
      void controller.cleanupLegacyJudgeSessions().catch(error => {
        controller.log('legacy judge session cleanup failed', error)
      })
    }, 1600)
    timer.unref?.()
    return () => clearTimeout(timer)
  }, 'dsh-ctf: cleanup legacy batched judge sessions')

  ctx.effect(() => {
    const timer = setTimeout(() => {
      try {
        controller.recoverStaleAutoSubmit()
      } catch (error) {
        controller.log('stale auto-submit recovery failed', error)
      }
      try {
        controller.recoverStaleContainerOp()
        controller.reconcileContainers()
        if (controller.hasPendingPlatformWork()) controller.triggerPlatformPump()
      } catch (error) {
        controller.log('stale container recovery failed', error)
      }
      try {
        controller.recoverStaleReport()
      } catch (error) {
        controller.log('stale report recovery failed', error)
      }
      if (controller.initialized()) {
        void controller.inspectSessionsModelsAsync({ force: false }).catch(error => {
          controller.log('initial session model inspection failed', error)
        })
      }
    }, 2000)
    timer.unref?.()
    return () => clearTimeout(timer)
  }, 'dsh-ctf: recover stale auto-submit')
}
