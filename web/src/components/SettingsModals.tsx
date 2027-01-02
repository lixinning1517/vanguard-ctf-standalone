import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, RefreshCw, Cpu, ExternalLink, HardDrive, KeyRound, Moon, Sun, Terminal, Zap } from 'lucide-react'
import { api, errorMessage } from '../api'
import { useApp } from '../store/AppStore'
import type { ModelSettings, ProviderInfo, Theme } from '../types'
import { Alert, Button, Checkbox, Field, Modal, Select, TextInput } from './ui'

type Catalog = {
  available?: string[]
  manual?: string[]
  partial?: boolean
  replace?: boolean
  error?: string
}

function catalogIds(catalog?: Catalog) {
  return new Set([...(catalog?.available ?? []), ...(catalog?.manual ?? [])])
}

// Keep the saved list unless the user explicitly requests a full replacement.
function mergeModels(provider: ProviderInfo, catalog?: Catalog) {
  const ids = catalogIds(catalog)
  const models = new Map(provider.models.filter(m => !catalog?.replace || ids.has(m.id)).map(m => [m.id, m]))
  for (const id of ids) {
    if (!models.has(id)) models.set(id, { id, name: id })
  }
  return Array.from(models.values())
}

function ModelChoices({ item, catalog, selected, disabled, onSelect, onAdd, onReplace }: {
  item: ProviderInfo; catalog?: Catalog; selected: string; disabled: boolean
  onSelect: (id: string) => void; onAdd: (id: string) => void; onReplace: (replace: boolean) => void
}) {
  const [query, setQuery] = useState('')
  const [manual, setManual] = useState(false)
  const [value, setValue] = useState('')
  const ids = catalogIds(catalog)
  const available = catalog?.available
  const models = available ? Array.from(ids, id => ({ id })) : mergeModels(item, catalog)
  const missing = available ? item.models.filter(model => !ids.has(model.id)).length : 0
  useEffect(() => { setQuery('') }, [available])
  const match = models.filter(model => model.id.toLowerCase().includes(query.trim().toLowerCase()))
  const id = value.trim()
  const valid = id && !/[\s<>\x00-\x1f\x7f]/.test(id)
  function add() {
    if (!valid || disabled) return
    onAdd(id)
    setValue('')
    setQuery('')
    setManual(false)
  }
  return (
    <>
      {catalog?.error && <Alert kind="error">{catalog.error}</Alert>}
      {available && (
        <span className="muted" role="status">
          已获取 {available.length} 个模型{catalog?.partial ? '（仅首批）' : ''}
          {ids.size > available.length ? `，另有 ${ids.size - available.length} 个手动添加项` : ''}。
        </span>
      )}
      {missing > 0 && !catalog?.partial && (
        <Checkbox checked={Boolean(catalog?.replace)} onChange={onReplace} disabled={disabled}
          label={`保存时移除本次未列出的 ${missing} 个旧模型`}
          hint="默认保留。移除后，使用旧模型的会话需要重新选择模型。" />
      )}
      {(models.length > 8 || query) && <TextInput type="search" placeholder="搜索模型 ID" value={query} onChange={e => setQuery(e.target.value)} />}
      <div className="provider-models">
        {match.map(model => (
          <button type="button" className="model-chip" key={model.id} disabled={disabled}
            aria-pressed={selected === model.id} title={`将 ${model.id} 设为默认模型`}
            onClick={() => onSelect(model.id)}>{model.id}</button>
        ))}
        {!match.length && <span className="muted">{query ? '暂无匹配模型' : '填写地址和密钥后获取，或手动添加模型。'}</span>}
      </div>
      {manual ? (
        <div className="input-row">
          <TextInput autoFocus value={value} placeholder="填写模型 ID" maxLength={256} disabled={disabled}
            onChange={e => setValue(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) add() }} />
          <Button size="sm" disabled={!valid || disabled} onClick={add}>添加并选用</Button>
          <Button size="sm" variant="ghost" onClick={() => setManual(false)}>取消</Button>
        </div>
      ) : <button type="button" className="catalog-manual" disabled={disabled} onClick={() => setManual(true)}>手动添加模型</button>}
    </>
  )
}

export function ModelSettingsModal({ onClose }: { onClose: () => void }) {
  const { refreshSettings, refreshAll, refreshSandboxStatus, sandboxStatus, notify } = useApp()
  const [data, setData] = useState<ModelSettings | null>(null)
  const [loading, setLoading] = useState(true)
  const [providerId, setProviderId] = useState('')
  const [modelId, setModelId] = useState('')
  const [limits, setLimits] = useState<ModelSettings['limits'] | null>(null)
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [keyMode, setKeyMode] = useState<'session' | 'saved'>('saved')
  const [baseURLs, setBaseURLs] = useState<Record<string, string>>({})
  const [clearKeys, setClearKeys] = useState<Set<string>>(new Set())
  const [saving, setSaving] = useState(false)
  const [fetching, setFetching] = useState('')
  const [catalogs, setCatalogs] = useState<Record<string, Catalog>>({})
  const busy = saving || Boolean(fetching)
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
      if (result.model.localAuthorized) setKeyMode('session')
    }).catch(failure => { if (!cancelled) setError(errorMessage(failure)) }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  const localAuthorized = Boolean(data?.localAuthorized || sandboxStatus?.localAuthorized)
  const effectiveKeyMode: 'session' | 'saved' = localAuthorized ? 'session' : keyMode
  const savedKeyProviders = useMemo(
    () => data?.providers.filter(item => (item.hasSavedKey || item.keySource === 'saved') && !clearKeys.has(item.id)) || [],
    [data, clearKeys],
  )
  const hasPendingTypedKeys = Object.values(keys).some(value => Boolean(value.trim()))
  const provider = useMemo(() => data?.providers.find(item => item.id === providerId) || data?.providers[0], [data, providerId])
  const models = provider ? mergeModels(provider, catalogs[provider.id]) : []
  const dirty = Boolean(data) && (
    providerId !== data?.default.provider || modelId !== data?.default.model
    || (limits !== null && JSON.stringify(limits) !== JSON.stringify(data?.limits))
    || data?.providers.some(item => catalogs[item.id]?.replace || mergeModels(item, catalogs[item.id]).length > item.models.length)
    || hasPendingTypedKeys || clearKeys.size > 0
    || Object.entries(baseURLs).some(([id, value]) => value !== data?.providers.find(item => item.id === id)?.baseURL)
  )

  function chooseProvider(id: string) {
    setProviderId(id)
    const next = data?.providers.find(item => item.id === id)
    const choices = next ? mergeModels(next, catalogs[id]) : []
    const catalog = catalogs[id]
    if (next && catalog?.available && baseURLs[id]?.trim() !== next.baseURL && !catalog.partial) {
      if (!catalogIds(catalog).has(modelId)) setModelId(catalog.available[0])
    } else if (!choices.some(model => model.id === modelId)) setModelId(choices[0]?.id || '')
    setTestResult(null)
    setMessage('')
  }

  function selectModel(item: ProviderInfo, id: string) {
    setProviderId(item.id)
    setModelId(id)
    setTestResult(null)
    setMessage('')
  }

  function resetCatalog(item: ProviderInfo, error?: string) {
    const manual = catalogs[item.id]?.manual || []
    setCatalogs(old => ({ ...old, [item.id]: { manual, error } }))
    if (providerId === item.id && !manual.includes(modelId) && !item.models.some(model => model.id === modelId)) {
      setModelId(item.models[0]?.id || '')
    }
    setTestResult(null)
    setMessage('')
  }

  async function fetchCatalog(item: ProviderInfo) {
    const baseURL = baseURLs[item.id]?.trim()
    const apiKey = keys[item.id]?.trim()
    const changed = baseURL !== item.baseURL
    const previous = catalogs[item.id]
    function showError(error: string) {
      resetCatalog(item, error)
    }
    if (!baseURL) return showError('请填写 Base URL')
    if (changed && !apiKey) return showError('地址已更改，请为新地址重新填写 API Key')
    if (changed && !window.confirm(`确认向以下地址发送刚填写的 API Key 以获取模型？\n${baseURL}\n此操作不会保存配置。`)) return
    setFetching(item.id)
    setTestResult(null)
    setMessage('')
    try {
      const result = await api.discoverModels({ provider: item.id, baseURL, apiKey, confirmPreviousBaseURL: item.baseURL })
      const next = { available: result.ids, manual: previous?.manual, partial: result.partial }
      if (providerId === item.id && !catalogIds(next).has(modelId)
        && ((changed && !result.partial) || !item.models.some(model => model.id === modelId))) {
        setModelId(result.ids[0])
      }
      setCatalogs(old => ({ ...old, [item.id]: next }))
    } catch (failure) {
      showError(errorMessage(failure))
    } finally {
      setFetching('')
    }
  }

  async function clearSessionKeyNow(item: ProviderInfo) {
    if (busy || testing) return
    setSaving(true)
    setError('')
    setMessage('')
    setTestResult(null)
    try {
      const result = await api.saveModelSettings({
        providers: [{ id: item.id, clearSessionKey: true }],
      })
      setData(result.model)
      await Promise.all([refreshSettings(), refreshAll({ quiet: true }), refreshSandboxStatus()])
      setMessage(`已清除 ${item.name} 的本次临时 Key（主进程内存已释放）。`)
      notify('info', `已清除 ${item.name} 的临时 Key`)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  async function save() {
    if (!data || busy) return
    if (data.providers.some(item => !baseURLs[item.id]?.trim() && (item.baseURL || keys[item.id]?.trim() || catalogIds(catalogs[item.id]).size))) {
      setError('请填写服务商的 Base URL')
      return
    }
    if (!providerId || !modelId) { setError('请选择默认供应商和模型'); return }
    if (data.providers.some(item => clearKeys.has(item.id) && keys[item.id]?.trim())) {
      setError('不能同时填写并清除同一个供应商的 Key')
      return
    }
    setSaving(true)
    setError('')
    setMessage('')
    try {
      const usedSessionKey = hasPendingTypedKeys && effectiveKeyMode === 'session'
      const hadClearDiskKey = clearKeys.size > 0
      const payload = {
        providers: data.providers.map(item => {
          const typedKey = keys[item.id]?.trim()
          return {
            id: item.id,
            baseURL: baseURLs[item.id]?.trim() || item.baseURL,
            confirmPreviousBaseURL: item.baseURL,
            ...(catalogIds(catalogs[item.id]).size ? { models: mergeModels(item, catalogs[item.id]) } : {}),
            ...(typedKey ? (effectiveKeyMode === 'session' ? { sessionKey: typedKey } : { apiKey: typedKey }) : {}),
            ...(clearKeys.has(item.id) ? { clearKey: true } : {}),
          }
        }),
        default: { provider: providerId, model: modelId },
        limits: limits ?? data.limits,
      }
      const changed = payload.providers.filter(item => item.baseURL !== item.confirmPreviousBaseURL)
      if (changed.length) {
        const changes = changed.map(item => item.id + '  ' + item.confirmPreviousBaseURL + ' → ' + item.baseURL).join('\n')
        if (!window.confirm('确认更改模型服务地址？\n' + changes + '\n旧密钥（含本次临时密钥）和环境变量绑定将移除。新填写的密钥及题目内容会发送到新地址。')) return
      }
      const result = await api.saveModelSettings(payload)
      setData(result.model)
      setKeyStateAfterSave(result.model)
      await Promise.all([refreshSettings(), refreshAll({ quiet: true }), refreshSandboxStatus()])
      const stillBlockedByDiskKey = Boolean(
        result.model.savedCredentialsPresent
        || result.model.providers.some(item => item.hasSavedKey || item.keySource === 'saved'),
      )
      if (usedSessionKey) {
        setMessage(
          stillBlockedByDiskKey
            ? '模型配置已保存，之后的会话将使用新的默认模型。本次临时 Key 已在主进程内存生效，但本地磁盘仍存在已保存密钥；清除磁盘密钥后才可授权本机执行。'
            : result.model.localAuthorized
              ? '模型配置已保存，之后的会话将使用新的默认模型。本次临时 Key 仅在主进程内存生效（未写入磁盘，重启失效），可直接测试连接或开始解题。'
              : '模型配置已保存，之后的会话将使用新的默认模型。本次临时 Key 仅在主进程内存生效（未写入磁盘，重启失效）；下一步请在顶部点击「确认风险并允许本地执行」。',
        )
      } else if (hadClearDiskKey && !stillBlockedByDiskKey && !result.model.localAuthorized) {
        setMessage('模型配置已保存，之后的会话将使用新的默认模型。已清除本地保存的密钥，下一步可选择「仅本次使用」填写临时 Key，或在顶部授权本机执行。')
      } else {
        setMessage('模型配置已保存，之后的会话将使用新的默认模型。')
      }
      notify('success', usedSessionKey ? '模型配置已保存（临时 Key 仅本次生效）' : '模型配置已保存')
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setSaving(false)
    }
  }

  function setKeyStateAfterSave(next: ModelSettings) {
    setProviderId(next.default.provider)
    setModelId(next.default.model)
    setKeys({})
    setCatalogs({})
    setClearKeys(new Set())
    setBaseURLs(Object.fromEntries(next.providers.map(item => [item.id, item.baseURL])))
    if (next.localAuthorized) setKeyMode('session')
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
      description="支持「仅本次使用」临时密钥（仅存主进程内存，兼容本机执行）与「保存到本机」（系统加密，与本机执行互斥）。"
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      footer={(
        <>
          <Button variant="secondary" icon={<Zap size={15} />} loading={testing} disabled={busy || !modelId || dirty} title={dirty ? "先保存配置再测试连接" : undefined} onClick={test}>测试连接</Button>
          <span className="footer-spacer" />
          <Button variant="ghost" onClick={onClose} disabled={busy}>关闭</Button>
          <Button variant="primary" loading={saving} disabled={busy || testing || !dirty} onClick={save}>保存模型配置</Button>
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
          {savedKeyProviders.length > 0 ? (
            <Alert kind="warning">
              检测到本地已保存密钥（{savedKeyProviders.map(item => item.name).join('、')}）。应用不会自动删除或迁移既有密钥，当前无法授权本机执行。下一步：如需使用本机执行，请先点击对应卡片的「清除」并保存配置，再改用「仅本次使用」填写临时 Key，随后前往顶部横幅确认授权。
            </Alert>
          ) : data.savedCredentialsPresent ? (
            <Alert kind="warning">
              检测到 providers.json 仍含有密钥或无法安全读取，当前无法授权本机执行。请检查本地数据目录中的配置文件。
            </Alert>
          ) : null}
          <div className="form-grid two">
            <Field label="默认供应商">
              <Select value={providerId} onChange={event => chooseProvider(event.target.value)} disabled={busy}>
                {data.providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </Select>
            </Field>
            <Field label="默认模型">
              <Select value={modelId} onChange={event => { setModelId(event.target.value); setTestResult(null) }} disabled={busy}>
                {!models.length && <option value="">请获取或手动添加模型</option>}
                {models.map(model => <option key={model.id} value={model.id}>{model.name === model.id ? model.id : `${model.name} · ${model.id}`}</option>)}
              </Select>
            </Field>
          </div>

          <div className="key-mode-bar">
            <div className="key-mode-copy">
              <strong>新填写密钥的生效方式</strong>
              <small>
                {localAuthorized
                  ? '当前已授权本机执行：本次运行禁止将密钥写入磁盘，新填写的 API Key 仅保存在主进程内存中（绑定供应商与地址，重启失效）。'
                  : effectiveKeyMode === 'session'
                    ? '仅保存在主进程内存中，绑定当前供应商与地址，不写入任何本地文件，重启应用后失效；保存后可授权本机执行。'
                    : '写入本地配置文件（桌面端使用系统加密）；注意：磁盘存有密钥时无法授权本机执行，解题建议切换为「仅本次使用」。'}
              </small>
            </div>
            <div className="segmented" role="group" aria-label="密钥生效方式">
              <button
                type="button"
                aria-pressed={effectiveKeyMode === 'session'}
                className={effectiveKeyMode === 'session' ? 'active' : ''}
                disabled={busy}
                onClick={() => setKeyMode('session')}
              >
                <span>仅本次使用</span>
              </button>
              <button
                type="button"
                aria-pressed={effectiveKeyMode === 'saved'}
                className={effectiveKeyMode === 'saved' ? 'active' : ''}
                disabled={busy || localAuthorized}
                title={localAuthorized ? '已授权本机执行，本次运行禁止将密钥写入磁盘' : undefined}
                onClick={() => setKeyMode('saved')}
              >
                <span>保存到本机</span>
              </button>
            </div>
          </div>
          {!localAuthorized && hasPendingTypedKeys && effectiveKeyMode === 'saved' ? (
            <Alert kind="warning" action={<Button size="sm" variant="secondary" disabled={busy} onClick={() => setKeyMode('session')}>改为仅本次使用</Button>}>
              当前选择「保存到本机」：密钥写入磁盘后将无法授权本机执行。若准备在本机运行解题任务，请切换为「仅本次使用」。
            </Alert>
          ) : null}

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
              const changed = baseURLs[item.id]?.trim() !== item.baseURL
              const hasSavedKey = Boolean(item.hasSavedKey || item.keySource === 'saved')
              const hasSessionKey = Boolean(item.hasSessionKey || item.keySource === 'session')
              const configuredSaved = hasSavedKey && !clearKeys.has(item.id) && !changed
              const configuredSession = hasSessionKey && !changed
              const configuredEnv = item.keySource === 'environment' && !changed
              const configured = configuredSaved || configuredSession || configuredEnv
              return (
                <div className={`provider-card ${item.id === providerId ? 'active' : ''}`} key={item.id}>
                  <div className="provider-head">
                    <div className="provider-title">
                      <span className="provider-icon"><Cpu size={16} /></span>
                      <div>
                        <strong>{item.name}</strong>
                        <span className={`provider-status ${configured ? 'ready' : ''}`}>
                          {keys[item.id]?.trim()
                            ? (effectiveKeyMode === 'session' ? '已填写 · 仅本次使用' : '已填写，待保存')
                            : clearKeys.has(item.id)
                              ? '保存后清除'
                              : configuredSession && configuredSaved
                                ? <><Check size={12} /> 仅本次使用（磁盘仍存旧 Key）</>
                                : configuredSession
                                  ? <><Check size={12} /> 仅本次使用（内存生效）</>
                                  : configuredSaved
                                    ? <><Check size={12} /> 已保存 Key</>
                                    : configuredEnv
                                      ? <><Check size={12} /> 环境变量提供</>
                                      : '尚未配置 Key'}
                        </span>
                      </div>
                    </div>
                    <Button size="sm" icon={<RefreshCw size={13} />} loading={fetching === item.id}
                      disabled={busy || testing || clearKeys.has(item.id)} onClick={() => fetchCatalog(item)}>获取模型</Button>
                  </div>
                  <div className="form-grid two">
                    <Field label="API Key" hint={!changed && item.apiKeyEnv ? `也可以设置环境变量 ${item.apiKeyEnv}` : undefined}>
                      <div className="input-row">
                        <TextInput
                          type="password"
                          value={keys[item.id] || ''}
                          onChange={event => {
                            const value = event.target.value
                            resetCatalog(item)
                            setKeys(previous => ({ ...previous, [item.id]: value }))
                            if (value) setClearKeys(previous => { const next = new Set(previous); next.delete(item.id); return next })
                          }}
                          placeholder={
                            clearKeys.has(item.id)
                              ? '保存后将清除已存 Key'
                              : configuredSession
                                ? '本次运行已在内存生效，留空保持不变'
                                : configured
                                  ? '已配置，留空保持不变'
                                  : effectiveKeyMode === 'session'
                                    ? '输入临时 API Key（仅存内存）'
                                    : '输入 API Key'
                          }
                          autoComplete="off"
                          spellCheck={false}
                          disabled={busy || clearKeys.has(item.id)}
                        />
                        {configuredSession ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<KeyRound size={14} />}
                            disabled={busy || testing}
                            onClick={() => { void clearSessionKeyNow(item) }}
                          >
                            清除本次 Key
                          </Button>
                        ) : null}
                        {configuredSaved ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<KeyRound size={14} />}
                            disabled={busy}
                            onClick={() => {
                              resetCatalog(item)
                              setClearKeys(previous => new Set(previous).add(item.id))
                              setKeys(previous => ({ ...previous, [item.id]: '' }))
                            }}
                          >
                            {configuredSession ? '清除磁盘 Key' : '清除'}
                          </Button>
                        ) : clearKeys.has(item.id) ? (
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setClearKeys(previous => { const next = new Set(previous); next.delete(item.id); return next })}>撤销</Button>
                        ) : null}
                      </div>
                    </Field>
                    <Field label="Base URL" hint="使用 HTTPS，仅本机回环地址允许 HTTP。">
                      <TextInput
                        placeholder="https://example.com/v1"
                        value={baseURLs[item.id] || ''}
                        onChange={event => {
                          resetCatalog(item)
                          setBaseURLs(previous => ({ ...previous, [item.id]: event.target.value }))
                        }}
                        spellCheck={false}
                        disabled={busy}
                      />
                    </Field>
                  </div>
                  <ModelChoices item={item} catalog={catalogs[item.id]} disabled={busy}
                    selected={providerId === item.id ? modelId : ''} onSelect={id => selectModel(item, id)}
                    onReplace={replace => {
                      const next = { ...catalogs[item.id], replace }
                      setCatalogs(old => ({ ...old, [item.id]: next }))
                      if (replace && providerId === item.id && !catalogIds(next).has(modelId)) {
                        selectModel(item, next.available?.[0] ?? '')
                      }
                    }}
                    onAdd={id => {
                      setCatalogs(old => {
                        const previous = old[item.id]
                        const manual = Array.from(new Set([...(previous?.manual || []), id]))
                        const next = { ...previous, manual }
                        const ids = catalogIds(next)
                        if (item.models.every(model => ids.has(model.id))) next.replace = false
                        return { ...old, [item.id]: next }
                      })
                      selectModel(item, id)
                    }} />
                </div>
              )
            })}
          </div>
          <Alert kind="info">获取模型只读取供应商列表。保存后可测试所选模型的对话权限。更换地址会解除原密钥（含本次临时密钥）绑定。</Alert>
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
            <div><dt>应用版本</dt><dd><span className="brand-inline-title">CUST <small>CTF</small></span> v{health?.version || '—'}</dd></div>
            <div><dt>本地数据目录</dt><dd><HardDrive size={13} /><span>{health?.home || '—'}</span></dd></div>
            <div><dt>MCP 工具</dt><dd>{health?.mcp?.ready ? `已就绪 · ${health.mcp.tools} 个工具` : health?.mcp ? '尚未就绪' : '—'}</dd></div>
            <div><dt>本地优先</dt><dd>题目、附件、会话与模型配置均保存在本机；工作空间切换不会上传数据。</dd></div>
          </dl>
        </section>
      </div>
    </Modal>
  )
}
