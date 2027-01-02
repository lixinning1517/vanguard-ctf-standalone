import { ensureConfig, loadConfig, saveConfig } from './config.mjs'
import { parseProviderBaseUrl } from './model-catalog.mjs'
import { redactSensitiveText } from './redact.mjs'

function fail(message, extra = {}) {
  return Object.assign(new Error(message), extra)
}

function joinUrl(base, suffix) {
  return String(base || '').replace(/\/+$/, '') + suffix
}

function textOf(content) {
  if (Array.isArray(content)) {
    return content
      .filter(part => part && part.type === 'text' && typeof part.text === 'string')
      .map(part => part.text)
      .join('\n')
  }
  return String(content ?? '')
}

export class LocalLlm {
  #sessionKeys = new Map()

  constructor(home, vault) {
    this.vault = vault
    this.home = home
    this.config = ensureConfig(home, vault).config
    this.defaultSelection = { ...this.config.default }
  }

  reload() {
    this.config = loadConfig(this.home, this.vault)
    this.defaultSelection = { ...this.config.default }
    for (const [id, entry] of [...this.#sessionKeys]) {
      const current = this.provider(id)
      if (!current || String(current.baseURL ?? '').trim() !== entry.baseURL) {
        this.#sessionKeys.delete(id)
      }
    }
  }

  currentSelection() {
    return { ...this.defaultSelection }
  }

  async saveSelection(selection) {
    const effective = await this.resolveCallConfig(selection)
    this.defaultSelection = { provider: effective.provider, model: effective.model }
    this.config.default = { ...this.defaultSelection }
    saveConfig(this.home, this.config, this.vault)
    return { ...this.defaultSelection }
  }

  listProviders() {
    return this.config.providers.map(p => ({ id: p.id, name: p.name }))
  }

  provider(id) {
    return this.config.providers.find(p => p.id === id)
  }

  async listModels(providerId) {
    const provider = this.provider(providerId)
    if (!provider) throw fail(`未知供应商：${providerId}`, { code: 'UNKNOWN_PROVIDER' })
    return provider.models.map(m => ({ id: m.id, name: m.name || m.id }))
  }

  async resolveModelInfo(providerId, modelId) {
    const provider = this.provider(providerId)
    if (!provider) throw fail(`未知供应商：${providerId}`, { code: 'UNKNOWN_PROVIDER' })
    const model = provider.models.find(m => m.id === modelId)
    return {
      name: model?.name || modelId,
      description: model?.description || '',
      inputModalities: ['text'],
      context: { contextWindow: null },
      defaultMaxTokens: null,
      reasoning: { efforts: [], defaultEffort: null },
    }
  }

  async resolveCallConfig(selection) {
    const providerId = String(selection?.provider ?? '').trim()
    const modelId = String(selection?.model ?? '').trim()
    if (!providerId || !modelId) throw fail('无效的模型配置：缺少 provider 或 model', { code: 'INVALID_SELECTION' })
    const provider = this.provider(providerId)
    if (!provider) throw fail(`未知供应商：${providerId}`, { code: 'UNKNOWN_PROVIDER' })
    if (!provider.models.some(m => m.id === modelId)) {
      throw fail(`模型 ${providerId}/${modelId} 不在配置的模型列表中`, { code: 'UNKNOWN_MODEL' })
    }
    const effective = { provider: providerId, model: modelId }
    const effort = String(selection?.reasoningEffort ?? '').trim()
    if (effort) effective.reasoningEffort = effort
    return effective
  }

  #boundSessionKey(provider) {
    if (!provider || typeof provider.id !== 'string') return ''
    const entry = this.#sessionKeys.get(provider.id)
    if (!entry || !entry.apiKey) return ''
    const baseURL = String(provider.baseURL ?? '').trim()
    if (!baseURL || entry.baseURL !== baseURL) return ''
    return entry.apiKey
  }

  setSessionKey(providerId, baseURL, apiKey) {
    const id = String(providerId ?? '').trim()
    const address = String(baseURL ?? '').trim()
    const key = String(apiKey ?? '').trim()
    if (!id || !address || !key) {
      throw fail('仅本次使用的临时 Key 必须绑定供应商与完整的 Base URL', { code: 'INVALID_SESSION_KEY' })
    }
    parseProviderBaseUrl(address)
    if (!this.provider(id)) throw fail(`未知供应商：${id}`, { code: 'UNKNOWN_PROVIDER' })
    this.#sessionKeys.set(id, { baseURL: address, apiKey: key })
  }

  clearSessionKey(providerId) {
    return this.#sessionKeys.delete(String(providerId ?? '').trim())
  }

  clearAllSessionKeys() {
    this.#sessionKeys.clear()
  }

  hasSessionKey(provider) {
    return Boolean(this.#boundSessionKey(provider))
  }

  keySource(provider) {
    if (this.hasSessionKey(provider)) return 'session'
    if (String(provider?.apiKey || '').trim()) return 'saved'
    if (String(provider?.apiKeyEnv ? process.env[provider.apiKeyEnv] || '' : '').trim()) return 'environment'
    return 'none'
  }

  apiKey(provider) {
    return String(
      this.#boundSessionKey(provider)
      || provider?.apiKey
      || (provider?.apiKeyEnv ? process.env[provider.apiKeyEnv] : '')
      || '',
    ).trim()
  }

  async prepareCall(selection, signal) {
    const effective = await this.resolveCallConfig(selection)
    return {
      config: { ...effective },
      stream: options => this.stream(effective, options),
    }
  }

  async *stream(selection, options = {}) {
    const effective = await this.resolveCallConfig(selection)
    const provider = this.provider(effective.provider)
    if (!provider) throw fail(`未知供应商：${effective.provider}`, { code: 'UNKNOWN_PROVIDER' })
    const apiKey = this.apiKey(provider)
    if (!apiKey) throw fail(`未配置供应商 ${provider.name} 的 API Key（环境变量 ${provider.apiKeyEnv || '未指定'} 或 providers.json）`, { code: 'NO_API_KEY' })
    if (!provider.baseURL) throw fail(`供应商 ${provider.name} 缺少 baseURL`, { code: 'NO_BASE_URL' })
    const endpoint = parseProviderBaseUrl(provider.baseURL)
    endpoint.pathname = joinUrl(endpoint.pathname, '/chat/completions')
    const wire = []
    if (typeof options.system === 'string' && options.system.trim()) {
      wire.push({ role: 'system', content: options.system })
    }
    for (const m of options.messages || []) {
      if (!m) continue
      const role = String(m.role || 'user')
      if (role === 'tool') {
        wire.push({ role: 'tool', tool_call_id: m.tool_call_id, content: textOf(m.content) })
      } else if (role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        wire.push({
          role: 'assistant',
          content: textOf(m.content),
          tool_calls: m.tool_calls.map(c => ({
            id: c.id,
            type: 'function',
            function: { name: c.function?.name || '', arguments: c.function?.arguments || '{}' },
          })),
        })
      } else {
        wire.push({ role, content: textOf(m.content) })
      }
    }
    const body = {
      model: effective.model,
      messages: wire,
      stream: true,
    }
    if (Array.isArray(options.tools) && options.tools.length) body.tools = options.tools
    if (options.maxTokens) body.max_tokens = options.maxTokens
    const effort = options.reasoningEffort || effective.reasoningEffort
    if (effort) body.reasoning_effort = effort
    if (options.extraBody && typeof options.extraBody === 'object') Object.assign(body, options.extraBody)

    const scrubSecret = value => {
      const raw = String(value ?? '')
      return redactSensitiveText(apiKey ? raw.replaceAll(apiKey, '<redacted>') : raw)
    }

    let response
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: options.signal,
      })
    } catch (error) {
      if (error?.name === 'AbortError') {
        yield { type: 'finish', reason: { kind: 'aborted' } }
        return
      }
      throw fail(`连接模型服务失败：${scrubSecret(error?.message ?? error)}`, { code: 'NETWORK_ERROR' })
    }
    if (!response.ok) {
      let detail = ''
      try {
        const text = await response.text()
        try {
          const parsed = JSON.parse(text)
          detail = parsed?.error?.message || parsed?.message || text
        } catch {
          detail = text
        }
      } catch { /* ignore */ }
      const cleanDetail = detail ? scrubSecret(detail).slice(0, 400) : ''
      throw fail(`模型服务返回 HTTP ${response.status}${cleanDetail ? '：' + cleanDetail : ''}`, {
        status: response.status,
        code: `HTTP_${response.status}`,
      })
    }

    const contentType = String(response.headers.get('content-type') || '')
    if (!contentType.includes('text/event-stream')) {
      let data
      try {
        data = await response.json()
      } catch {
        throw fail('模型返回了无法解析的响应', { code: 'BAD_RESPONSE' })
      }
      if (data?.usage) yield { type: 'usage', usage: data.usage }
      const message = data?.choices?.[0]?.message || {}
      if (typeof message.content === 'string' && message.content) {
        yield { type: 'text-delta', text: message.content }
      }
      if (Array.isArray(message.tool_calls)) {
        for (const [index, call] of message.tool_calls.entries()) {
          yield {
            type: 'tool-call-delta',
            index,
            id: call.id || `call_${index}`,
            name: call.function?.name || '',
            arguments: call.function?.arguments || '{}',
          }
        }
      }
      const finish = data?.choices?.[0]?.finish_reason
      yield { type: 'finish', reason: finish === 'length' ? { kind: 'length' } : { kind: 'completed', stopReason: finish || 'stop' } }
      return
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let finish = null
    let done = false
    try {
      while (!done) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        let newline
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim()
          buffer = buffer.slice(newline + 1)
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (!payload) continue
          if (payload === '[DONE]') { done = true; break }
          let json
          try { json = JSON.parse(payload) } catch { continue }
          if (json?.error) {
            throw fail(scrubSecret(json.error.message || '模型返回错误'), { code: json.error.code || 'MODEL_ERROR' })
          }
          if (json?.usage) yield { type: 'usage', usage: json.usage }
          const choice = json?.choices?.[0]
          if (!choice) continue
          const delta = choice.delta || choice.message || {}
          if (typeof delta.content === 'string' && delta.content) {
            yield { type: 'text-delta', text: delta.content }
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const call of delta.tool_calls) {
              yield {
                type: 'tool-call-delta',
                index: Number.isInteger(call.index) ? call.index : 0,
                id: call.id || '',
                name: call.function?.name || '',
                arguments: call.function?.arguments || '',
              }
            }
          }
          if (choice.finish_reason) finish = choice.finish_reason
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        yield { type: 'finish', reason: { kind: 'aborted' } }
        return
      }
      throw error
    } finally {
      try { reader.releaseLock() } catch { /* ignore */ }
    }
    yield { type: 'finish', reason: finish === 'length' ? { kind: 'length' } : { kind: 'completed', stopReason: finish || 'stop' } }
  }
}
