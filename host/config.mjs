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
    models: [
      { id: 'glm-4.6', name: 'GLM-4.6' },
      { id: 'glm-4.5-air', name: 'GLM-4.5 Air' },
    ],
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
    models: models.length ? models : fallback.models,
  }
}

export function ensureConfig(home) {
  const file = path.join(home, 'providers.json')
  let stored = null
  try { stored = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { stored = null }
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
  const config = { default: defaultSelection, providers }
  if (!stored) {
    try { fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 }) } catch { /* ignore */ }
  }
  return { config, file, existed: Boolean(stored) }
}

export function loadConfig(home) {
  return ensureConfig(home).config
}

export function saveConfig(home, config) {
  const file = path.join(home, 'providers.json')
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 })
  return file
}
