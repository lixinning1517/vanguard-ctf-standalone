import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, Cpu, ExternalLink, HardDrive, KeyRound, Moon, Sun, Terminal, Zap } from 'lucide-react'
import { api, errorMessage } from '../api'
import { useApp } from '../store/AppStore'
import type { ModelSettings, Theme } from '../types'
import { Alert, Button, Field, Modal, Select, TextInput } from './ui'
import { SandboxSettingsSection } from './SandboxSupport'

export function ModelSettingsModal({ onClose }: { onClose: () => void }) {
  const { settings: cachedSettings, refreshSettings, refreshAll, notify } = useApp()
  const [data, setData] = useState<ModelSettings | null>(cachedSettings)
  const [loading, setLoading] = useState(!cachedSettings)
  const [providerId, setProviderId] = useState(cachedSettings?.default.provider || '')
  const [modelId, setModelId] = useState(cachedSettings?.default.model || '')
  const [limits, setLimits] = useState<ModelSettings['limits'] | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [baseURLs, setBaseURLs] = useState<Record<string, string>>({})
  const [clearKeys, setClearKeys] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    api.settings().then(result => {
      if (cancelled) return
      setData(result.model)
      setProviderId(result.model.default.provider)
      setModelId(result.model.default.model)
      setBaseURLs(Object.fromEntries(result.model.providers.map(provider => [provider.id, provider.baseURL])))
    }).catch(failure => { if (!cancelled) setError(errorMessage(failure)) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const provider = useMemo(() => data?.providers.find(item => item.id === providerId) || data?.providers[0], [data, providerId])
  const models = provider?.models || []
  const dirty = Boolean(data) && (
    providerId !== data?.default.provider || modelId !== data?.default.model
    || (limits !== null && JSON.stringify(limits) !== JSON.stringify(data?.limits))
    || Object.values(keys).some(value => value.trim()) || clearKeys.size > 0
    || Object.entries(baseURLs).some(([id, value]) => value !== data?.providers.find(item => item.id === id)?.baseURL)
  )

  function chooseProvider(id: string) {
    setProviderId(id)
    const next = data?.providers.find(item => item.id === id)
    if (next && !next.models.some(model => model.id === modelId)) setModelId(next.models[0]?.id || '')
    setTestResult(null)
    setMessage('')
  }

  async function save() {
    if (!data || busy) return
    if (!providerId || !modelId) { setError('请选择默认供应商和模型'); return }
    if (clearKeys.has(providerId) && keys[providerId]?.trim()) { setError('不能同时填写并清除同一个供应商的 Key'); return }
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const payload = {
        providers: data.providers.map(item => ({
          id: item.id,
          baseURL: baseURLs[item.id]?.trim() || item.baseURL,
          confirmPreviousBaseURL: item.baseURL,
          ...(keys[item.id]?.trim() ? { apiKey: keys[item.id].trim() } : {}),
          ...(clearKeys.has(item.id) ? { clearKey: true } : {}),
        })),
        default: { provider: providerId, model: modelId },
        limits: limits ?? data.limits,
      }
      const changed = payload.providers.filter(item => item.baseURL !== item.confirmPreviousBaseURL)
      if (changed.length) {
        const changes = changed.map(item => item.id + '  ' + item.confirmPreviousBaseURL + ' → ' + item.baseURL).join('\n')
        if (!window.confirm('确认更改模型服务地址？\n' + changes + '\n旧密钥和环境变量绑定将移除。新填写的密钥及题目内容会发送到新地址。')) return
      }
      const result = await api.saveModelSettings(payload)
      setData(result.model)
      setKeyStateAfterSave(result.model)
      await refreshSettings()
      await refreshAll({ quiet: true })
      setMessage('模型配置已保存，之后的会话将使用新的默认模型。')
      notify('success', '模型配置已保存')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  function setKeyStateAfterSave(next: ModelSettings) {
    setProviderId(next.default.provider)
    setModelId(next.default.model)
    setKeys({})
    setClearKeys(new Set())
    setBaseURLs(Object.fromEntries(next.providers.map(item => [item.id, item.baseURL])))
  }

  async function test() {
    if (!providerId || !modelId || testing) return
    setTesting(true)
    setTestResult(null)
    try {
      const result = await api.testModel({ provider: providerId, model: modelId })
      setTestResult({
        ok: Boolean(result.ok),
        text: result.ok ? `连接成功 · ${result.latencyMs ?? 0} ms · 返回「${result.preview || 'OK'}」` : result.error || '连接失败',
      })
    } catch (failure) {
      setTestResult({ ok: false, text: errorMessage(failure) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <Modal
      title="模型设置"
      description="桌面端新保存的密钥使用系统加密。环境变量只在当前进程能读取时有效。本机执行授权与保存密钥互斥。"
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      footer={(
        <>
          <Button variant="secondary" icon={<Zap size={15} />} loading={testing} disabled={busy || !modelId} onClick={test}>测试连接</Button>
          <span className="footer-spacer" />
          <Button variant="ghost" onClick={onClose} disabled={busy}>关闭</Button>
          <Button variant="primary" loading={busy} disabled={!dirty && !clearKeys.size} onClick={save}>保存模型配置</Button>
        </>
      )}
    >
      {loading ? (
        <div className="settings-loading">正在读取模型配置…</div>
      ) : !data ? (
        <Alert kind="error">{error || '无法读取模型配置'}</Alert>
      ) : (
        <div className="form-stack">
          {error ? <Alert kind="error">{error}</Alert> : null}
          {message ? <Alert kind="success">{message}</Alert> : null}
          {testResult ? <Alert kind={testResult.ok ? 'success' : 'error'}>{testResult.text}</Alert> : null}
          <div className="form-grid two">
            <Field label="默认供应商">
              <Select value={providerId} onChange={event => chooseProvider(event.target.value)} disabled={busy}>
                {data.providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </Select>
            </Field>
            <Field label="默认模型">
              <Select value={modelId} onChange={event => setModelId(event.target.value)} disabled={busy}>
                {models.map(model => <option key={model.id} value={model.id}>{model.name} · {model.id}</option>)}
              </Select>
            </Field>
          </div>

          <details className="form-extra">
            <summary>会话预算与超时</summary>
            <div className="form-grid three">
              {(['sessionTokens', 'workspaceTokens', 'timeoutSeconds'] as const).map(key => (
                <Field key={key} label={{sessionTokens: '单会话 Token', workspaceTokens: '工作空间 Token', timeoutSeconds: '请求超时（秒）'}[key]}>
                  <TextInput type="number" min={key === 'timeoutSeconds' ? 1 : 0} max={key === 'timeoutSeconds' ? 3600 : 1e9}
                    value={(limits ?? data.limits)[key]} disabled={busy}
                    onChange={e => setLimits({ ...(limits ?? data.limits), [key]: Number(e.target.value) })} />
                </Field>
              ))}
            </div>
            <p className="panel-note">Token 上限为 0 时仅提醒。按累计用量在下次请求前检查，已发出的请求可能超出上限。请求超时可设 1 至 3600 秒。</p>
          </details>
          <div className="model-providers">
            {data.providers.map(item => {
              const configured = item.hasKey && !clearKeys.has(item.id)
              return (
                <div className={`provider-card ${item.id === providerId ? 'active' : ''}`} key={item.id}>
                  <div className="provider-head">
                    <div className="provider-title">
                      <span className="provider-icon"><Cpu size={16} /></span>
                      <div>
                        <strong>{item.name}</strong>
                        <span className={`provider-status ${configured ? 'ready' : ''}`}>
                          {configured ? <><Check size={12} /> {item.keySource === 'environment' ? '环境变量提供' : '已保存 Key'}</> : '尚未配置 Key'}
                        </span>
                      </div>
                    </div>
                    <code className="provider-id">{item.id}</code>
                  </div>
                  <div className="form-grid two">
                    <Field label="API Key" hint={item.apiKeyEnv ? `也可以设置环境变量 ${item.apiKeyEnv}` : undefined}>
                      <div className="input-row">
                        <TextInput
                          type="password"
                          value={keys[item.id] || ''}
                          onChange={event => {
                            const value = event.target.value
                            setKeys(previous => ({ ...previous, [item.id]: value }))
                            if (value) setClearKeys(previous => { const next = new Set(previous); next.delete(item.id); return next })
                          }}
                          placeholder={clearKeys.has(item.id) ? '保存后将清除已存 Key' : configured ? '已配置，留空保持不变' : '输入 API Key'}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={busy || clearKeys.has(item.id)}
                        />
                        {configured ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<KeyRound size={14} />}
                            disabled={busy}
                            onClick={() => {
                              setClearKeys(previous => new Set(previous).add(item.id))
                              setKeys(previous => ({ ...previous, [item.id]: '' }))
                            }}
                          >
                            清除
                          </Button>
                        ) : clearKeys.has(item.id) ? (
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setClearKeys(previous => { const next = new Set(previous); next.delete(item.id); return next })}>撤销</Button>
                        ) : null}
                      </div>
                    </Field>
                    <Field label="Base URL" hint="OpenAI 兼容接口的基础地址。">
                      <TextInput
                        value={baseURLs[item.id] || ''}
                        onChange={event => setBaseURLs(previous => ({ ...previous, [item.id]: event.target.value }))}
                        spellCheck={false}
                        disabled={busy}
                      />
                    </Field>
                  </div>
                  <div className="provider-models">
                    {item.models.map(model => <span key={model.id} className="model-chip">{model.id}</span>)}
                  </div>
                </div>
              )
            })}
          </div>
          <Alert kind="info">测试连接使用已保存的配置。更改 Base URL 会解除旧密钥和环境变量绑定，请确认新地址可信。</Alert>
        </div>
      )}
    </Modal>
  )
}

export function AppSettingsModal({ onClose, onOpenLegacy }: { onClose: () => void; onOpenLegacy: () => void }) {
  const { theme, setTheme, health, notify } = useApp()
  const themes: Array<{ id: Theme; icon: ReactNode; title: string; description: string }> = [
    { id: 'dark', icon: <Moon size={18} />, title: '深色', description: '适合光线较暗的环境' },
    { id: 'light', icon: <Sun size={18} />, title: '浅色', description: '默认主题，适合明亮环境' },
  ]
  return (
    <Modal
      title="应用设置"
      size="md"
      onClose={onClose}
      footer={<><span className="footer-spacer" /><Button variant="secondary" onClick={onClose}>关闭</Button></>}
    >
      <div className="form-stack">
        <section className="settings-section">
          <div className="settings-section-title">外观</div>
          <div className="theme-options">
            {themes.map(item => (
              <button
                type="button"
                key={item.id}
                className={`theme-option ${theme === item.id ? 'active' : ''}`}
                onClick={() => { setTheme(item.id); notify('info', `已切换到${item.title}主题`) }}
              >
                <span className={`theme-swatch swatch-${item.id}`}><span /><span /><span /></span>
                <span className="theme-option-icon">{item.icon}</span>
                <span className="theme-option-text"><strong>{item.title}</strong><small>{item.description}</small></span>
              </button>
            ))}
          </div>
        </section>
        <SandboxSettingsSection />
        <section className="settings-section">
          <div className="settings-section-title">高级功能</div>
          <div className="settings-row">
            <div>
              <strong><Terminal size={15} /> 高级工作台</strong>
              <p>原来的完整工作台仍可使用：报告、理论题、模型容灾、凭据与算力等高级功能保留在旧界面中。</p>
            </div>
            <Button variant="secondary" icon={<ExternalLink size={15} />} onClick={() => { onClose(); onOpenLegacy() }}>打开高级工作台</Button>
          </div>
        </section>
        <section className="settings-section">
          <div className="settings-section-title">数据与版本</div>
          <dl className="info-list">
            <div><dt>应用版本</dt><dd>Vanguard CTF v{health?.version || '—'}</dd></div>
            <div><dt>本地数据目录</dt><dd><HardDrive size={13} /><span>{health?.home || '—'}</span></dd></div>
            <div><dt>MCP 工具</dt><dd>{health?.mcp?.ready ? `已就绪 · ${health.mcp.tools} 个工具` : health?.mcp ? '尚未就绪' : '—'}</dd></div>
            <div><dt>本地优先</dt><dd>题目、附件、会话与模型配置均保存在本机；工作空间切换不会上传数据。</dd></div>
          </dl>
        </section>
      </div>
    </Modal>
  )
}
