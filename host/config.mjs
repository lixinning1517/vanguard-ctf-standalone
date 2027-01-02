import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function appHome() {
  const raw = process.env.VANGUARD_HOME || path.join(os.homedir(), '.vanguard-ctf')
  const home = path.resolve(raw)
  fs.mkdirSync(home, { recursive: true })
  return home
}

/** Return the bundled Python executable when it exists, else an empty string. */
export function bundledPython(forkRoot) {
  const candidates = process.platform === 'win32'
    ? [path.join(forkRoot, 'runtime', 'python', 'python.exe')]
    : [path.join(forkRoot, 'runtime', 'python', 'bin', 'python3')]
  for (const candidate of candidates) {
    try { if (fs.existsSync(candidate)) return candidate } catch { /* ignore */ }
  }
  return ''
}

export function defaultPython(forkRoot) {
  const configured = String(process.env.VANGUARD_PYTHON || '').trim()
  if (configured) return configured
  const bundled = bundledPython(forkRoot)
  if (bundled) return bundled
  return process.platform === 'win32' ? 'python' : 'python3'
}

const DEFAULT_PROVIDERS = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    apiKey: '',
    brokerManaged: false,
    models: [
      { id: 'deepseek-chat', name: 'DeepSeek Chat' },
      { id: 'deepseek-reasoner', name: 'DeepSeek Reasoner' },
    ],
  },
  {
    id: 'zhipu',
    name: '智谱',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    apiKeyEnv: 'ZHIPU_API_KEY',
    apiKey: '',
    brokerManaged: false,
    models: [
      { id: 'glm-4.6', name: 'GLM-4.6' },
      { id: 'glm-4.5-air', name: 'GLM-4.5 Air' },
    ],
  },
  {
    id: 'openai-compatible',
    name: '自定义（OpenAI 兼容）',
    baseURL: '',
    apiKeyEnv: '',
    apiKey: '',
    brokerManaged: false,
    models: [],
  },
]

function normalizeProvider(raw, fallback) {
  const modelsRaw = Array.isArray(raw?.models) ? raw.models : []
  const models = modelsRaw
    .map(m => (typeof m === 'string' ? { id: m, name: m } : { id: String(m?.id ?? ''), name: String(m?.name ?? m?.id ?? '') }))
    .filter(m => m.id)
  return {
    id: String(raw?.id ?? fallback.id),
    name: String(raw?.name ?? fallback.name),
    baseURL: String(raw?.baseURL ?? fallback.baseURL ?? '').trim(),
    apiKeyEnv: String(raw?.apiKeyEnv ?? fallback.apiKeyEnv ?? '').trim(),
    apiKey: String(raw?.apiKey ?? '').trim(),
    brokerManaged: raw?.brokerManaged === true,
    models: models.length ? models : fallback.models,
  }
}

export function normalizeLimits(raw = {}) {
  const read = (key, fallback, min, max) => {
    const value = raw[key] === undefined ? fallback : raw[key]
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`${key} 需要填写 ${min} 到 ${max} 之间的整数`)
    }
    return value
  }
  return {
    sessionTokens: read('sessionTokens', 0, 0, 1e9),
    workspaceTokens: read('workspaceTokens', 0, 0, 1e9),
    timeoutSeconds: read('timeoutSeconds', 180, 1, 3600),
  }
}

export function ensureConfig(home, vault) {
  const file = path.join(home, 'providers.json')
  let stored = null
  try {
    stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(stored?.providers)) throw new Error()
    for (const p of stored.providers) {
      if (!p || typeof p.id !== 'string') throw new Error()
      if (p.sealedKey) {
        const saved = JSON.parse(vault.decryptString(Buffer.from(p.sealedKey, 'base64')))
        if (saved.id !== p.id || saved.url !== p.baseURL || !saved.key) throw new Error()
        p.apiKey = saved.key
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('无法读取模型配置或解密密钥，已保留原 providers.json。请检查当前用户、数据目录和系统凭据服务。')
    stored = null
  }
  const byId = new Map()
  const storedProviders = Array.isArray(stored?.providers) ? stored.providers : []
  for (const item of storedProviders) {
    if (item && typeof item.id === 'string') byId.set(item.id, item)
  }
  const providers = DEFAULT_PROVIDERS.map(p => normalizeProvider(byId.get(p.id), p))
  for (const [id, item] of byId) {
    if (providers.some(p => p.id === id)) continue
    providers.push(normalizeProvider(item, { id, name: id, baseURL: '', apiKeyEnv: '', models: [] }))
  }
  const wantedDefault = stored?.default && typeof stored.default === 'object' ? stored.default : null
  const defaultSelection = {
    provider: String(wantedDefault?.provider ?? providers[0].id),
    model: String(wantedDefault?.model ?? providers[0].models[0]?.id ?? ''),
  }
  if (!providers.some(p => p.id === defaultSelection.provider)) defaultSelection.provider = providers[0].id
  const prov = providers.find(p => p.id === defaultSelection.provider)
  if (!prov.models.some(m => m.id === defaultSelection.model)) defaultSelection.model = prov.models[0]?.id ?? ''
  const config = { default: defaultSelection, providers, limits: normalizeLimits(stored?.limits) }
  if (!stored) {
    saveConfig(home, config, vault)
  }
  return { config, file, existed: Boolean(stored) }
}

export function loadConfig(home, vault) {
  return ensureConfig(home, vault).config
}

export function saveConfig(home, config, vault) {
  const file = path.join(home, 'providers.json')
  const providers = config.providers.map(p => {
    if (!vault || !p.apiKey) return p
    if (!vault.isEncryptionAvailable() || (process.platform === 'linux' && vault.getSelectedStorageBackend?.() === 'basic_text')) {
      throw new Error('系统凭据服务不可用，密钥未保存。')
    }
    const payload = JSON.stringify({ id: p.id, url: p.baseURL, key: p.apiKey })
    return { ...p, apiKey: '', sealedKey: vault.encryptString(payload).toString('base64') }
  })
  fs.mkdirSync(home, { recursive: true })
  const temp = file + '.tmp-' + crypto.randomUUID()
  try {
    fs.writeFileSync(temp, JSON.stringify({ ...config, providers }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temp, file)
  } finally {
    fs.rmSync(temp, { force: true })
  }
  return file
}
