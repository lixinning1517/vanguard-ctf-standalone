import { createExactKeyScrubber } from './llm-scrubber.mjs'
import { redactSensitiveText } from './redact.mjs'

export const BROKER_PROTOCOL_VERSION = 1
export const DEFAULT_WINDOWS_BROKER_PIPE = '\\\\.\\pipe\\CustCtfKeyBrokerV1'

export const ALLOWED_BROKER_PROVIDERS = Object.freeze(['deepseek', 'zhipu', 'openai-compatible'])
const ALLOWED_PROVIDER_SET = new Set(ALLOWED_BROKER_PROVIDERS)

export const ALLOWED_BROKER_METHODS = Object.freeze([
  'status',
  'setKey',
  'clearKey',
  'discoverModels',
  'chatCompletions',
])
const ALLOWED_METHOD_SET = new Set(ALLOWED_BROKER_METHODS)

export const HARD_BROKER_CEILING = Object.freeze({
  maxConcurrentRequests: 8,
  maxRequestsPerMinute: 120,
  maxRequestsPerDay: 5000,
  maxTokensPerRequest: 32768,
  maxTokensPerDay: 20_000_000,
})

export const DEFAULT_BROKER_QUOTA = Object.freeze({
  maxConcurrentRequests: 4,
  maxRequestsPerMinute: 30,
  maxRequestsPerDay: 600,
  maxTokensPerRequest: 8192,
  maxTokensPerDay: 2_000_000,
})

export const MAX_IPC_FRAME_BYTES = Math.floor(2.5 * 1024 * 1024)
export const MAX_CHAT_BODY_BYTES = 2 * 1024 * 1024
export const MAX_CATALOG_BYTES = 2 * 1024 * 1024
export const MAX_CATALOG_ITEMS = 2000

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export function brokerError(message, code = 'broker_error', statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode })
}

export function assertAllowedBrokerProvider(providerId) {
  const id = String(providerId ?? '').trim()
  if (!ALLOWED_PROVIDER_SET.has(id)) {
    throw brokerError(`托管凭据服务不支持供应商：${id || '空'}`, 'broker_invalid_provider', 400)
  }
  return id
}

export function assertAllowedBrokerMethod(method) {
  const name = String(method ?? '').trim()
  if (!ALLOWED_METHOD_SET.has(name)) {
    throw brokerError(`托管凭据服务拒绝未授权接口：${name || '未知'}`, 'broker_method_forbidden', 403)
  }
  return name
}

/**
 * Strict URL parser for the Key Broker.
 * Unlike general local development settings, the production Key Broker requires HTTPS by default
 * (`allowLoopbackHttp = false`). Loopback HTTP is only permitted when explicitly enabled in memory
 * by synthetic local test harnesses.
 */
export function parseBrokerBaseUrl(raw, { allowLoopbackHttp = false } = {}) {
  const address = String(raw ?? '').trim()
  if (!/^https?:\/\/[^/]/i.test(address) || /[\x00-\x1f\x7f]/.test(address) || address.split('/')[2].includes('@')) {
    throw brokerError('请填写完整且不含凭据的模型地址', 'broker_invalid_url', 400)
  }
  let base
  try {
    base = new URL(address)
  } catch {
    throw brokerError('请填写完整的 Base URL', 'broker_invalid_url', 400)
  }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password
    || base.search || base.hash || /[?#\\\s]/.test(address)) {
    throw brokerError('请使用不含凭据、参数和片段的 HTTPS 地址', 'broker_invalid_url', 400)
  }
  const segments = base.pathname.split('/').filter(Boolean)
  if (segments.some(seg => seg === '.' || seg === '..')) {
    throw brokerError('模型地址不能包含路径穿越片段', 'broker_invalid_url', 400)
  }
  if (base.protocol !== 'https:') {
    if (!allowLoopbackHttp || !LOOPBACK_HOSTS.has(base.hostname)) {
      throw brokerError('托管凭据服务仅支持已确认的 HTTPS 模型地址', 'broker_https_required', 400)
    }
  }
  return base
}

export function normalizeBrokerQuota(raw = {}) {
  const clamp = (key, min) => {
    const ceiling = HARD_BROKER_CEILING[key]
    const fallback = DEFAULT_BROKER_QUOTA[key]
    const num = raw[key] === undefined ? fallback : Number(raw[key])
    if (!Number.isSafeInteger(num) || num < min) return fallback
    return Math.min(num, ceiling)
  }
  return {
    maxConcurrentRequests: clamp('maxConcurrentRequests', 1),
    maxRequestsPerMinute: clamp('maxRequestsPerMinute', 1),
    maxRequestsPerDay: clamp('maxRequestsPerDay', 1),
    maxTokensPerRequest: clamp('maxTokensPerRequest', 16),
    maxTokensPerDay: clamp('maxTokensPerDay', 256),
  }
}

const ALLOWED_CHAT_KEYS = new Set([
  'model',
  'messages',
  'stream',
  'tools',
  'tool_choice',
  'max_tokens',
  'reasoning_effort',
  'temperature',
  'top_p',
  'stop',
])

export function sanitizeBrokerChatPayload(raw, maxTokensCeiling = DEFAULT_BROKER_QUOTA.maxTokensPerRequest) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw brokerError('模型请求格式无效', 'broker_invalid_payload', 400)
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_CHAT_KEYS.has(key)) {
      throw brokerError(`托管凭据服务拒绝未允许的请求字段：${key}`, 'broker_invalid_payload', 400)
    }
  }
  const model = String(raw.model ?? '').trim()
  if (!model || model.length > 256 || /[\x00-\x1f\x7f]/.test(model)) {
    throw brokerError('缺少有效的模型 ID', 'broker_invalid_payload', 400)
  }
  if (!Array.isArray(raw.messages) || raw.messages.length === 0 || raw.messages.length > 4096) {
    throw brokerError('缺少有效的对话消息列表', 'broker_invalid_payload', 400)
  }
  const ceiling = Math.max(16, Math.min(Number(maxTokensCeiling) || DEFAULT_BROKER_QUOTA.maxTokensPerRequest, HARD_BROKER_CEILING.maxTokensPerRequest))
  let maxTokens = ceiling
  if (raw.max_tokens !== undefined && raw.max_tokens !== null) {
    const wanted = Number(raw.max_tokens)
    if (!Number.isSafeInteger(wanted) || wanted < 1) {
      throw brokerError('max_tokens 必须为正整数', 'broker_invalid_payload', 400)
    }
    maxTokens = Math.min(wanted, ceiling)
  }
  const clean = {
    model,
    messages: raw.messages,
    stream: raw.stream !== false,
    max_tokens: maxTokens,
  }
  if (Array.isArray(raw.tools) && raw.tools.length) clean.tools = raw.tools
  if (raw.tool_choice !== undefined) clean.tool_choice = raw.tool_choice
  if (typeof raw.reasoning_effort === 'string' && raw.reasoning_effort.trim()) {
    clean.reasoning_effort = raw.reasoning_effort.trim().slice(0, 32)
  }
  if (typeof raw.temperature === 'number' && Number.isFinite(raw.temperature)) clean.temperature = raw.temperature
  if (typeof raw.top_p === 'number' && Number.isFinite(raw.top_p)) clean.top_p = raw.top_p
  if (raw.stop !== undefined) clean.stop = raw.stop
  const serialized = JSON.stringify(clean)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_CHAT_BODY_BYTES) {
    throw brokerError('单次模型请求内容过大', 'broker_payload_too_large', 413)
  }
  return { payload: clean, serialized }
}

export function estimatePayloadTokens(serializedBody, outputChars = 0) {
  const inputChars = typeof serializedBody === 'string' ? serializedBody.length : 0
  return Math.max(1, Math.ceil((inputChars + Math.max(0, outputChars)) / 4))
}

export function scrubWithExactKey(apiKey, text) {
  const scrubber = createExactKeyScrubber(apiKey)
  return redactSensitiveText(scrubber.scrub(String(text ?? '')))
}

export function attachNdjsonReader(stream, onFrame, onError) {
  let buffer = ''
  stream.setEncoding('utf8')
  stream.on('data', chunk => {
    buffer += chunk
    if (Buffer.byteLength(buffer, 'utf8') > MAX_IPC_FRAME_BYTES) {
      buffer = ''
      onError?.(brokerError('本地凭据服务通信帧超出大小上限', 'broker_frame_too_large', 413))
      try { stream.destroy() } catch { /* ignore */ }
      return
    }
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (!line) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        onError?.(brokerError('本地凭据服务收到非法 JSON 帧', 'broker_bad_frame', 400))
        continue
      }
      Promise.resolve(onFrame(parsed)).catch(err => onError?.(err))
    }
  })
}

export function writeNdjsonFrame(stream, frame) {
  if (!stream || stream.destroyed || stream.writableEnded) return false
  try {
    stream.write(JSON.stringify(frame) + '\n')
    return true
  } catch {
    return false
  }
}
