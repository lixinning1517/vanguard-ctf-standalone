// OpenAI-compatible catalogue lookup. Never pass provider bodies or request errors to the renderer.
const maxBytes = 2 * 1024 * 1024
const maxItems = 2000
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])

export function parseProviderBaseUrl(raw) {
  const address = String(raw ?? '').trim()
  if (!/^https?:\/\/[^/]/i.test(address) || /[\x00-\x1f\x7f]/.test(address) || address.split('/')[2].includes('@')) {
    throw new Error('请填写完整且不含凭据的模型地址')
  }
  let base
  try { base = new URL(address) } catch { throw new Error('请填写完整的 Base URL') }
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password
    || base.search || base.hash || /[?#\\\s]/.test(address)) {
    throw new Error('请使用不含凭据、参数和片段的 HTTP(S) 地址')
  }
  if (base.protocol !== 'https:' && !loopbackHosts.has(base.hostname)) {
    throw new Error('模型服务需要 HTTPS，只有本机回环地址可使用 HTTP')
  }
  return base
}

async function readCatalog(response) {
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > maxBytes) throw new RangeError()
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export async function discoverModels(llm, body, timeoutMs = 12000) {
  const provider = llm.provider(body?.provider)
  if (!provider) throw new Error('找不到供应商，请重新打开模型设置')
  const address = String(body.baseURL ?? provider.baseURL).trim()
  const base = parseProviderBaseUrl(address)
  const changed = address !== provider.baseURL
  const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (changed && (!key || body.confirmPreviousBaseURL !== provider.baseURL)) {
    throw new Error('地址已改变，请重新填写 API Key 并确认新地址')
  }
  const useBroker = body.useBroker === true
    || (!key && provider.brokerManaged === true && !llm.hasSessionKey?.(provider))
  if (useBroker) {
    if (typeof llm.discoverModelsViaBroker !== 'function') {
      throw Object.assign(new Error('当前宿主不支持独立密钥托管列表查询'), { statusCode: 503 })
    }
    return llm.discoverModelsViaBroker({
      provider: provider.id,
      baseURL: address,
      ...(key ? { apiKey: key } : {}),
      confirmPreviousBaseURL: body.confirmPreviousBaseURL,
      timeoutMs,
    })
  }
  const credential = key || llm.apiKey(provider)
  if (!credential) throw new Error('请先填写 API Key')
  base.pathname = base.pathname.replace(/\/+$/, '') + '/models'
  const signal = AbortSignal.timeout(timeoutMs)
  let payload
  try {
    const response = await fetch(base, {
      headers: { accept: 'application/json', authorization: 'Bearer ' + credential },
      redirect: 'error', signal,
    })
    if (!response.ok) {
      await response.body?.cancel()
      const tips = {
        401: '请检查 API Key',
        403: '当前密钥无权列出模型',
        404: '请检查 Base URL，或手动添加模型',
        429: '请求过于频繁，请稍后再试',
      }
      return { ok: false, error: `获取失败（HTTP ${response.status}）· ${tips[response.status] || '请稍后再试'}` }
    }
    payload = await readCatalog(response)
  } catch (error) {
    if (signal.aborted) throw new Error('获取模型超时，请稍后重试')
    if (error instanceof RangeError) throw new Error('模型列表过大，请手动添加')
    if (error instanceof SyntaxError) throw new Error('接口未返回 JSON，请检查 Base URL')
    throw new Error('无法连接模型列表接口，请检查地址、网络或重定向')
  }
  const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.models
  if (!Array.isArray(rows)) throw new Error('该接口未提供兼容的模型列表，请手动添加')
  const ids = new Set()
  for (const row of rows) {
    const value = typeof row === 'string' ? row : row?.id
    const id = typeof value === 'string' ? value.trim() : ''
    if (!id || id.length > 256 || /[\s\x00-\x1f\x7f<>\u202a-\u202e\u2066-\u2069]/u.test(id)
      || id === credential || (credential.length >= 6 && id.includes(credential))) continue
    ids.add(id)
    if (ids.size > maxItems) throw new Error('模型数量过多，请手动添加')
  }
  if (!ids.size) throw new Error('未获取到模型，请确认密钥权限或手动添加')
  return { ok: true, ids: [...ids].sort(), partial: payload?.has_more === true }
}
