// DSH model catalog discovery, safe Cordis service lookup, real connectivity probing,
// cold+live session inspection, error/cooldown classification, and safe switching/failover
// for @local/dsh-ctf (1.9.0-vanguard).
// Zero external dependencies; never reads or exposes provider API keys or credentials.

import crypto from 'node:crypto'

const VALID_MODES = new Set(['follow_dsh', 'unified', 'per_role'])

function withTimeout(promise, ms, label = 'timeout') {
  let timer
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(label)
      err.code = 'TIMEOUT'
      reject(err)
    }, Math.max(100, ms))
    timer.unref?.()
    Promise.resolve(promise).then(
      (val) => {
        clearTimeout(timer)
        resolve(val)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

export function normalizeModelSelection(input) {
  if (!input || typeof input !== 'object') return null
  const provider = String(input.provider ?? '').trim()
  const model = String(input.model ?? '').trim()
  if (!provider || !model) return null
  const reasoningEffortRaw = input.reasoningEffort
  const reasoningEffort = reasoningEffortRaw === undefined || reasoningEffortRaw === null
    ? ''
    : String(reasoningEffortRaw).trim()
  return reasoningEffort
    ? { provider, model, reasoningEffort }
    : { provider, model }
}

export function modelKey(sel) {
  const norm = normalizeModelSelection(sel)
  return norm ? `${norm.provider}/${norm.model}` : ''
}

export function sameModelSelection(a, b) {
  const na = normalizeModelSelection(a)
  const nb = normalizeModelSelection(b)
  if (na === nb) return true
  if (!na || !nb) return false
  return na.provider === nb.provider
    && na.model === nb.model
    && String(na.reasoningEffort ?? '') === String(nb.reasoningEffort ?? '')
}

export function formatModelLabel(sel, { compact = false } = {}) {
  const norm = normalizeModelSelection(sel)
  if (!norm) return ''
  if (compact) {
    return norm.reasoningEffort
      ? `${norm.model} (${norm.reasoningEffort})`
      : norm.model
  }
  return norm.reasoningEffort
    ? `${norm.provider} / ${norm.model} · ${norm.reasoningEffort}`
    : `${norm.provider} / ${norm.model}`
}

export function normalizeModelControlSettings(input) {
  const raw = input && typeof input === 'object' ? input : {}
  const mode = VALID_MODES.has(raw.mode) ? raw.mode : 'follow_dsh'
  const unified = normalizeModelSelection(raw.unified)
  const rawRoles = raw.roles && typeof raw.roles === 'object' ? raw.roles : {}
  const roles = {
    platform: normalizeModelSelection(rawRoles.platform),
    solver: normalizeModelSelection(rawRoles.solver),
    theory: normalizeModelSelection(rawRoles.theory),
    report: normalizeModelSelection(rawRoles.report),
  }
  const fallbackModels = []
  const seen = new Set()
  if (Array.isArray(raw.fallbackModels)) {
    for (const item of raw.fallbackModels) {
      const norm = normalizeModelSelection(item)
      if (!norm) continue
      const k = `${norm.provider}/${norm.model}/${norm.reasoningEffort ?? ''}`
      if (seen.has(k)) continue
      seen.add(k)
      fallbackModels.push(norm)
      if (fallbackModels.length >= 8) break
    }
  }
  return {
    mode,
    unified,
    roles,
    fallbackModels,
    autoFailover: Boolean(raw.autoFailover),
    syncDshDefault: raw.syncDshDefault !== false,
  }
}

/**
 * Safely resolve a Cordis service without throwing AccessError on un-injected properties.
 */
export function safeGetService(ctx, name) {
  if (!ctx || !name) return null
  if (typeof ctx.get === 'function') {
    try {
      const svc = ctx.get(name)
      if (svc) return svc
    } catch { /* ignore */ }
  }
  try {
    return ctx[name] ?? null
  } catch {
    return null
  }
}

export function getDshLlmService(ctx) {
  return safeGetService(ctx, 'llm')
}

export function getDshDefaultModelService(ctx) {
  return safeGetService(ctx, 'agentDefaultModel')
}

export function getDshSessionQueryService(ctx) {
  return safeGetService(ctx, 'sessionQuery')
}

export function readDshDefaultSelection(ctx) {
  const svc = getDshDefaultModelService(ctx)
  if (!svc || typeof svc.currentSelection !== 'function') return null
  try {
    return normalizeModelSelection(svc.currentSelection())
  } catch {
    return null
  }
}

export async function readDshModelCatalog(ctx, { providerTimeoutMs = 8000 } = {}) {
  const fetchedAt = new Date().toISOString()
  const defaultSelection = readDshDefaultSelection(ctx)
  const llm = getDshLlmService(ctx)
  if (!llm || typeof llm.listProviders !== 'function') {
    return {
      available: false,
      fetchedAt,
      defaultSelection,
      providers: [],
      emptyProviders: [],
      flatModels: [],
      errors: ['DSH llm 服务未挂载'],
    }
  }

  let rawProviders = []
  const errors = []
  try {
    const listed = llm.listProviders()
    rawProviders = Array.isArray(listed) ? listed : []
  } catch (err) {
    return {
      available: false,
      fetchedAt,
      defaultSelection,
      providers: [],
      emptyProviders: [],
      flatModels: [],
      errors: [`读取 DSH 模型供应商失败：${err?.message ?? String(err)}`],
    }
  }

  const providerResults = await Promise.allSettled(rawProviders.map(async (p) => {
    const pid = String(p?.id ?? '').trim()
    if (!pid) return null
    const pname = String(p?.name ?? pid).trim() || pid
    const listedModels = typeof llm.listModels === 'function'
      ? await withTimeout(llm.listModels(pid), providerTimeoutMs, `读取供应商 ${pid} 模型列表超时`)
      : []
    const modelItems = (Array.isArray(listedModels) ? listedModels : []).filter(m => String(m?.id ?? '').trim())
    if (!modelItems.length) {
      return { id: pid, name: pname, models: [] }
    }
    const infoResults = await Promise.allSettled(modelItems.map((m) => {
      const mid = String(m.id).trim()
      if (typeof llm.resolveModelInfo !== 'function') return Promise.resolve(null)
      return withTimeout(llm.resolveModelInfo(pid, mid), providerTimeoutMs, `读取模型 ${pid}/${mid} 元信息超时`)
    }))
    const models = []
    for (let i = 0; i < modelItems.length; i += 1) {
      const m = modelItems[i]
      const mid = String(m.id).trim()
      const info = infoResults[i].status === 'fulfilled' ? infoResults[i].value : null
      const effortsRaw = Array.isArray(info?.reasoning?.efforts) ? info.reasoning.efforts : []
      models.push({
        provider: pid,
        providerName: pname,
        id: mid,
        name: String(m?.name ?? info?.name ?? mid).trim() || mid,
        description: String(m?.description ?? info?.description ?? ''),
        inputModalities: Array.isArray(m?.inputModalities)
          ? [...m.inputModalities]
          : (Array.isArray(info?.inputModalities) ? [...info.inputModalities] : []),
        contextWindow: Number.isInteger(info?.context?.contextWindow) ? info.context.contextWindow : null,
        defaultMaxTokens: Number.isSafeInteger(info?.defaultMaxTokens) ? info.defaultMaxTokens : null,
        reasoningEfforts: effortsRaw
          .filter(e => e && typeof e.id === 'string' && e.id.trim())
          .map(e => ({
            id: e.id.trim(),
            name: String(e.name ?? e.id).trim() || e.id.trim(),
            ...(typeof e.description === 'string' && e.description.trim() ? { description: e.description.trim() } : {}),
          })),
        defaultReasoningEffort: typeof info?.reasoning?.defaultEffort === 'string' && info.reasoning.defaultEffort.trim()
          ? info.reasoning.defaultEffort.trim()
          : null,
      })
    }
    return {
      id: pid,
      name: pname,
      models,
    }
  }))

  const providers = []
  const emptyProviders = []
  const flatModels = []
  for (let i = 0; i < providerResults.length; i += 1) {
    const res = providerResults[i]
    const pid = String(rawProviders[i]?.id ?? `provider-${i}`)
    if (res.status === 'fulfilled' && res.value) {
      if (res.value.models.length > 0) {
        providers.push(res.value)
        for (const m of res.value.models) flatModels.push(m)
      } else {
        emptyProviders.push({ id: res.value.id, name: res.value.name })
      }
    } else if (res.status === 'rejected') {
      errors.push(`供应商 ${pid} 模型读取失败：${res.reason?.message ?? String(res.reason)}`)
    }
  }

  return {
    available: true,
    fetchedAt,
    defaultSelection,
    providers,
    emptyProviders,
    flatModels,
    errors,
  }
}

function extractEmbeddedResetAtMs(message) {
  if (!message) return null
  const text = String(message)
  // Match JSON field "reset_at": 1798223384117 (or seconds)
  const m = text.match(/"reset_at"\s*:\s*(\d{10,13})/)
  if (m) {
    const raw = Number(m[1])
    if (Number.isFinite(raw) && raw > 0) {
      return raw >= 1e12 ? raw : raw * 1000
    }
  }
  const t = text.match(/"reset_at_text"\s*:\s*"([^"]+)"/)
  if (t) {
    const parsed = Date.parse(t[1].replace(/\//g, '-'))
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

/**
 * Unified LLM failure classifier for turn/end errors, llm/retry failures,
 * stream finish errors, and thrown Error/LlmError instances.
 */
export function classifyLlmFailure(errObj, fallbackMsg = '模型请求失败', { referenceTimeMs = Date.now() } = {}) {
  if (!errObj) return null
  const err = typeof errObj === 'object' ? errObj : { message: String(errObj) }
  const message = String(err.message ?? fallbackMsg).trim() || fallbackMsg
  const code = String(err.code ?? '').trim()
  const statusNum = Number(err.status)
  const status = Number.isFinite(statusNum) && statusNum > 0 ? Math.trunc(statusNum) : null
  const retryNum = Number(err.providerRetryAfterMs ?? err.retryAfterMs)
  let retryAfterMs = Number.isFinite(retryNum) && retryNum > 0 ? Math.trunc(retryNum) : null

  const embeddedResetMs = extractEmbeddedResetAtMs(message)
  const baseTs = Number.isFinite(Number(referenceTimeMs)) && Number(referenceTimeMs) > 0
    ? Number(referenceTimeMs)
    : Date.now()
  let cooldownUntilMs = null
  if (embeddedResetMs) {
    cooldownUntilMs = embeddedResetMs
    if (!retryAfterMs && embeddedResetMs > baseTs) {
      retryAfterMs = Math.trunc(embeddedResetMs - baseTs)
    }
  } else if (retryAfterMs) {
    cooldownUntilMs = baseTs + retryAfterMs
  }
  const cooldownUntil = cooldownUntilMs ? new Date(cooldownUntilMs).toISOString() : null

  const haystack = `${code} ${status ?? ''} ${message}`
  let category = 'other'
  let retryable = false
  let shortMessage = message.length > 72 ? `${message.slice(0, 72)}…` : message

  if (status === 429 || code === 'RATE_LIMIT' || /429|rate.?limit|routing_cooldown|too many requests|冷却期|限流/i.test(haystack)) {
    category = 'rate_limit'
    retryable = true
    shortMessage = `429 限流/冷却${retryAfterMs ? `（约 ${Math.ceil(retryAfterMs / 1000)}s）` : ''}`
  } else if (status === 401 || status === 402 || status === 403 || code === 'AUTH' || code === 'MISSING_CREDENTIAL' || code === 'INVALID_CREDENTIAL' || /unauthorized|invalid.*key|authentication_error|quota|insufficient|balance|余额|欠费/i.test(haystack)) {
    category = 'auth_or_quota'
    retryable = true
    shortMessage = `鉴权/余额异常${status ? ` (${status})` : ''}`
  } else if ((status !== null && status >= 500) || /500|502|503|504|bad gateway|service unavailable|overloaded|upstream/i.test(haystack)) {
    category = 'server_error'
    retryable = true
    shortMessage = `上游服务异常${status ? ` (${status})` : ''}`
  } else if (status === 404 || code === 'UNKNOWN_MODEL' || code === 'NO_ADAPTER' || /model.?unavailable|model.?not.?found|not supported/i.test(haystack)) {
    category = 'model_unavailable'
    retryable = true
    shortMessage = `模型不可用${status ? ` (${status})` : ''}`
  } else if (code === 'TIMEOUT' || code === 'ABORTED' || code === 'LLM_STREAM_IDLE_TIMEOUT' || /timeout|timed out|econnreset|econnrefused|fetch failed|socket|network|aborted/i.test(haystack)) {
    category = 'timeout_or_network'
    retryable = true
    shortMessage = '网络/请求超时'
  } else if (/context.?length|maximum context|too many tokens/i.test(haystack)) {
    category = 'context_length'
    retryable = false
    shortMessage = '上下文超长'
  }

  return {
    code,
    status,
    category,
    retryable,
    retryAfterMs,
    cooldownUntilMs,
    cooldownUntil,
    shortMessage,
    message: message.slice(0, 400),
    at: new Date(baseTs).toISOString(),
  }
}

export function classifyTurnError(reason, { referenceTimeMs } = {}) {
  if (!reason || typeof reason !== 'object' || reason.kind !== 'error') return null
  const err = reason.error && typeof reason.error === 'object' ? reason.error : reason
  return classifyLlmFailure(err, '模型请求失败', { referenceTimeMs })
}

export async function validateSelectionForLlm(ctx, selection, { allowEffortFallback = true } = {}) {
  let effective = normalizeModelSelection(selection)
  if (!effective) throw new Error('无效的模型配置：缺少 provider 或 model')
  let droppedReasoningEffort = false
  const llm = getDshLlmService(ctx)
  if (llm && typeof llm.resolveCallConfig === 'function') {
    try {
      const resolved = await llm.resolveCallConfig(effective)
      if (resolved && resolved.provider && resolved.model) {
        effective = normalizeModelSelection(resolved) ?? effective
      }
    } catch (err) {
      const errCode = String(err?.code ?? '')
      const errMsg = String(err?.message ?? err ?? '')
      if (effective.reasoningEffort && (errCode === 'UNSUPPORTED_REASONING_EFFORT' || /reasoning\s*effort/i.test(errMsg))) {
        if (!allowEffortFallback) {
          throw new Error(`模型 ${effective.provider}/${effective.model} 不支持思考推理等级 "${effective.reasoningEffort}"`)
        }
        effective = { provider: effective.provider, model: effective.model }
        droppedReasoningEffort = true
        const resolved = await llm.resolveCallConfig(effective)
        if (resolved && resolved.provider && resolved.model) {
          effective = normalizeModelSelection(resolved) ?? effective
        }
      } else {
        throw err
      }
    }
  }
  return { selection: effective, droppedReasoningEffort }
}

/**
 * Send a tiny live request through DSH's own llm.prepareCall().stream() to verify
 * whether a provider/model actually responds (detects 401/403/429 cooldowns/timeouts).
 */
export async function probeModelSelection(ctx, selection, { timeoutMs = 15000 } = {}) {
  const startedAt = Date.now()
  let effective = normalizeModelSelection(selection)
  const probedAt = new Date().toISOString()
  if (!effective) {
    return {
      ok: false,
      latencyMs: 0,
      selection: null,
      error: classifyLlmFailure({ code: 'INVALID_SELECTION', message: '缺少 provider 或 model' }),
      probedAt,
    }
  }

  try {
    const validated = await validateSelectionForLlm(ctx, effective)
    effective = validated.selection
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      selection: effective,
      error: classifyLlmFailure(err, '模型配置校验失败'),
      probedAt,
    }
  }

  const llm = getDshLlmService(ctx)
  if (!llm) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      selection: effective,
      error: classifyLlmFailure({ code: 'NO_LLM', message: 'DSH llm 服务未挂载' }),
      probedAt,
    }
  }
  if (typeof llm.prepareCall !== 'function') {
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      selection: effective,
      preview: 'validated (mock)',
      simulated: true,
      probedAt,
    }
  }

  const abortCtrl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try { abortCtrl.abort(new Error('probe timeout')) } catch { /* ignore */ }
  }, Math.max(1000, timeoutMs))
  timer.unref?.()

  try {
    const call = await llm.prepareCall(
      {
        provider: effective.provider,
        model: effective.model,
        maxTokens: 32,
        ...(effective.reasoningEffort ? { reasoningEffort: effective.reasoningEffort } : {}),
      },
      abortCtrl.signal,
    )
    const options = {
      ...call.config,
      messages: [{
        id: crypto.randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: 'Reply with OK.' }],
        source: { kind: 'dsh-ctf-model-probe' },
      }],
      system: 'Connectivity health probe. Reply with OK.',
      purpose: 'model-probe',
      signal: abortCtrl.signal,
    }

    let preview = ''
    let finishReason = null
    for await (const chunk of call.stream(options)) {
      if (abortCtrl.signal.aborted) break
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string' && preview.length < 60) {
        preview += chunk.text
      } else if (chunk.type === 'block-end' && chunk.block?.type === 'text' && !preview && typeof chunk.block.text === 'string') {
        preview = chunk.block.text.slice(0, 60)
      } else if (chunk.type === 'finish') {
        finishReason = chunk.reason ?? null
      }
    }

    const latencyMs = Date.now() - startedAt
    if (finishReason?.kind === 'error') {
      return {
        ok: false,
        latencyMs,
        selection: effective,
        error: classifyLlmFailure(finishReason.failure ?? finishReason, '上游返回错误'),
        probedAt: new Date().toISOString(),
      }
    }
    if (finishReason?.kind === 'aborted' || timedOut || abortCtrl.signal.aborted) {
      return {
        ok: false,
        latencyMs,
        selection: effective,
        error: classifyLlmFailure({
          code: 'TIMEOUT',
          message: timedOut ? `探测请求超时（>${Math.round(timeoutMs / 1000)}s）` : '探测请求已取消',
        }),
        probedAt: new Date().toISOString(),
      }
    }
    return {
      ok: true,
      latencyMs,
      selection: effective,
      preview: preview.replace(/\s+/g, ' ').trim().slice(0, 60) || 'OK',
      probedAt: new Date().toISOString(),
    }
  } catch (err) {
    const latencyMs = Date.now() - startedAt
    const isTimeout = timedOut || err?.name === 'AbortError' || err?.code === 'ABORTED'
    return {
      ok: false,
      latencyMs,
      selection: effective,
      error: classifyLlmFailure(
        isTimeout ? { code: 'TIMEOUT', message: `探测请求超时（>${Math.round(timeoutMs / 1000)}s）` } : err,
        '模型探测失败',
      ),
      probedAt: new Date().toISOString(),
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Inspect either a live agent session or a cold persisted session via DSH sessionQuery.
 * Always disposes the observation lease in finally to prevent memory/ref leaks.
 */
export async function inspectSessionState(ctx, sessionId) {
  const sid = String(sessionId ?? '').trim()
  if (!sid) {
    return {
      live: false,
      found: false,
      currentModel: null,
      hasHistory: false,
      lastTurnError: null,
      activeRetry: null,
      lastEventAt: null,
      switchedAfterError: false,
    }
  }

  let agent = null
  try {
    agent = ctx?.agents?.get?.(sid) ?? null
  } catch {
    agent = null
  }
  const live = Boolean(agent)
  let liveModel = null
  try {
    liveModel = normalizeModelSelection(agent?.model?.current?.())
  } catch {
    liveModel = null
  }

  let events = null
  let projectedModel = null
  let found = live
  const sessionQuery = getDshSessionQueryService(ctx)
  let obs = null
  try {
    if (sessionQuery && typeof sessionQuery.observeSession === 'function') {
      obs = await sessionQuery.observeSession(sid)
      if (obs) {
        found = true
        const ms = obs.projections?.modelSelection
        projectedModel = normalizeModelSelection(ms?.pending ?? ms?.lastUsed ?? null)
        if (Array.isArray(obs.events)) {
          events = obs.events
        }
      }
    }
  } catch {
    obs = null
  } finally {
    try { obs?.[Symbol.dispose]?.() } catch { /* ignore */ }
  }

  if (!events && agent?.session) {
    try {
      if (Array.isArray(agent.session.log)) {
        events = agent.session.log
      } else if (typeof agent.session.snapshotEvents === 'function' && Number.isInteger(agent.session.seq)) {
        events = agent.session.snapshotEvents(0, agent.session.seq)
      }
    } catch {
      events = null
    }
  }

  let currentModel = liveModel || projectedModel || null
  let hasHistory = false
  let lastTurnError = null
  let activeRetry = null
  let lastEventAt = null
  let switchedAfterError = false

  if (Array.isArray(events) && events.length > 0) {
    const tail = events[events.length - 1]
    if (Number.isFinite(Number(tail?.time)) && Number(tail.time) > 0) {
      lastEventAt = new Date(Number(tail.time)).toISOString()
    }

    let seenTurnEnd = false
    let seenStepOrRetryStart = false
    let latestSelectionIndex = -1
    let latestTurnEndIndex = -1
    let latestReqModel = null
    let latestSelectedModel = null

    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (!ev || typeof ev !== 'object') continue
      const t = ev.type
      const d = ev.data && typeof ev.data === 'object' ? ev.data : {}

      if (t === 'turn/start' || t === 'user/message') {
        hasHistory = true
      }

      if (t === 'model/selection') {
        if (latestSelectionIndex === -1) {
          latestSelectionIndex = i
          latestSelectedModel = normalizeModelSelection(d)
        }
      } else if (t === 'request/header') {
        if (!latestReqModel) {
          latestReqModel = normalizeModelSelection(d?.header?.config ?? d?.config)
        }
      }

      if (!seenTurnEnd) {
        if (t === 'step/start' || t === 'llm/retry-started') {
          seenStepOrRetryStart = true
        } else if (t === 'llm/retry' && !seenStepOrRetryStart && !activeRetry) {
          const evTime = Number.isFinite(Number(ev.time)) && Number(ev.time) > 0 ? Number(ev.time) : Date.now()
          const delayMs = Number.isFinite(Number(d.delayMs)) && Number(d.delayMs) > 0 ? Math.trunc(Number(d.delayMs)) : null
          const errInfo = classifyLlmFailure(d.failure ?? d, '上游重试中', { referenceTimeMs: evTime })
          activeRetry = {
            retry: Number(d.retry) || 1,
            maxRetries: Number.isFinite(Number(d.maxRetries)) ? Math.trunc(Number(d.maxRetries)) : null,
            delayMs,
            provider: String(d.provider ?? latestReqModel?.provider ?? ''),
            nextRetryAt: delayMs ? new Date(evTime + delayMs).toISOString() : null,
            at: new Date(evTime).toISOString(),
            shortMessage: errInfo?.shortMessage || '请求重试中',
            category: errInfo?.category || 'other',
            cooldownUntilMs: errInfo?.cooldownUntilMs ?? null,
            cooldownUntil: errInfo?.cooldownUntil ?? null,
            error: errInfo,
          }
        } else if (t === 'turn/end') {
          seenTurnEnd = true
          latestTurnEndIndex = i
          const evTime = Number.isFinite(Number(ev.time)) && Number(ev.time) > 0 ? Number(ev.time) : Date.now()
          const errInfo = classifyTurnError(d.reason, { referenceTimeMs: evTime })
          if (errInfo) {
            lastTurnError = {
              ...errInfo,
              turnEndTime: evTime,
              provider: '',
              model: '',
            }
          }
        }
      }

      // Stop scanning early once we have all key fields
      if (hasHistory && seenTurnEnd && (latestSelectedModel || latestReqModel) && (currentModel || latestSelectionIndex !== -1)) {
        break
      }
    }

    if (!currentModel) {
      currentModel = latestSelectedModel || latestReqModel || null
    }
    if (lastTurnError) {
      const errModel = latestReqModel || currentModel
      lastTurnError.provider = errModel?.provider || ''
      lastTurnError.model = errModel?.model || ''
      if (latestSelectionIndex > latestTurnEndIndex) {
        switchedAfterError = true
      }
    }
  } else if (live && Array.isArray(agent?.session?.log) && agent.session.log.length > 0) {
    hasHistory = true
  }

  return {
    live,
    found,
    currentModel,
    hasHistory,
    lastTurnError,
    activeRetry,
    lastEventAt,
    switchedAfterError,
  }
}

export async function applySelectionToAgent(
  ctx,
  agent,
  selection,
  { syncDefault = false, cancelRunning = false, idleTimeoutMs = 3000 } = {},
) {
  const { selection: effective, droppedReasoningEffort } = await validateSelectionForLlm(ctx, selection)
  if (cancelRunning && agent?.status === 'running') {
    try { agent.cancel?.({ kind: 'user' }) } catch { /* ignore */ }
    if (typeof agent.whenIdle === 'function') {
      await Promise.race([
        Promise.resolve(agent.whenIdle()).catch(() => {}),
        new Promise((resolve) => {
          const t = setTimeout(resolve, Math.max(200, idleTimeoutMs))
          t.unref?.()
        }),
      ])
    }
  }

  let applied = false
  if (agent?.model && typeof agent.model.select === 'function') {
    agent.model.select(effective)
    applied = true
  } else if (agent?.id && typeof ctx?.sessionController?.selectModel === 'function') {
    await ctx.sessionController.selectModel({ sessionId: agent.id, ...effective })
    applied = true
  }
  if (!applied) {
    throw new Error('目标会话不支持动态切换模型')
  }
  if (syncDefault) {
    const defSvc = getDshDefaultModelService(ctx)
    if (defSvc && typeof defSvc.saveSelection === 'function') {
      await defSvc.saveSelection(effective)
    }
  }
  let actual = null
  try {
    actual = normalizeModelSelection(agent?.model?.current?.())
  } catch {
    actual = null
  }
  return {
    ok: true,
    selection: effective,
    droppedReasoningEffort,
    actual: actual || effective,
  }
}
