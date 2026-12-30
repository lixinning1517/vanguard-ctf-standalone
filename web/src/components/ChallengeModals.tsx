import { useEffect, useMemo, useRef, useState } from 'react'
import { FileUp, FolderOpen, Plus, Trash2, Upload, X } from 'lucide-react'
import { api, errorMessage } from '../api'
import { fileBaseName, formatBytes } from '../format'
import { useApp } from '../store/AppStore'
import type { Attachment, Challenge } from '../types'
import { Alert, Button, Checkbox, Field, IconButton, Modal, Select, TextArea, TextInput } from './ui'

const FALLBACK_CATEGORIES = ['Misc', 'Crypto', 'Web', 'Pwn', 'Reverse', 'Forensics', 'Mobile', 'AI', 'OSINT', 'Hardware', 'Cloud', 'AWDP']
const MAX_TOTAL_BYTES = 200 * 1024 * 1024

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error(`读取文件失败：${file.name}`))
    reader.readAsDataURL(file)
  })
}

function FileDropzone({ files, onFiles, disabled, compact = false }: {
  files: File[]; onFiles: (files: File[]) => void; disabled?: boolean; compact?: boolean
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  return (
    <div
      className={`dropzone ${compact ? 'compact' : ''} ${dragging ? 'dragging' : ''} ${disabled ? 'disabled' : ''}`}
      onDragOver={event => { event.preventDefault(); if (!disabled) setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={event => {
        event.preventDefault()
        setDragging(false)
        if (disabled) return
        const dropped = Array.from(event.dataTransfer.files || [])
        if (dropped.length) onFiles(dropped)
      }}
      onClick={() => { if (!disabled) inputRef.current?.click() }}
      role="button"
      tabIndex={0}
      onKeyDown={event => { if ((event.key === 'Enter' || event.key === ' ') && !disabled) inputRef.current?.click() }}
    >
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={event => {
          const picked = Array.from(event.target.files || [])
          event.target.value = ''
          if (picked.length) onFiles(picked)
        }}
      />
      <span className="dropzone-icon"><Upload size={compact ? 18 : 24} /></span>
      <div className="dropzone-text">
        <strong>{compact ? '添加附件' : '拖拽文件到这里，或点击选择文件'}</strong>
        <span>{compact ? '可多选；也可以先把文件拖到工作空间中' : '支持多文件、任意类型；多个附件默认归属于同一道题。单题附件上限 200 MB。'}</span>
      </div>
      {!compact ? <span className="dropzone-hint"><FileUp size={13} /> 文件只保存在本地题目目录</span> : null}
    </div>
  )
}

function AttachedFiles({ files, onRemove, disabled }: { files: File[]; onRemove: (index: number) => void; disabled?: boolean }) {
  if (!files.length) return null
  const total = files.reduce((sum, file) => sum + file.size, 0)
  return (
    <div className="file-list">
      {files.map((file, index) => (
        <div className="file-row" key={`${file.name}-${file.size}-${file.lastModified}-${index}`}>
          <span className="file-glyph"><FileUp size={15} /></span>
          <span className="file-info">
            <span className="file-name">{file.name}</span>
            <span className="file-meta">{formatBytes(file.size)} · {file.type || '未知类型'}</span>
          </span>
          <IconButton label={`移除 ${file.name}`} size="sm" disabled={disabled} onClick={() => onRemove(index)}><X size={14} /></IconButton>
        </div>
      ))}
      <div className="file-total">共 {files.length} 个文件 · {formatBytes(total)}</div>
    </div>
  )
}

interface ProgressState {
  current: number
  total: number
  label: string
}

export function ChallengeComposerModal({ initialFiles = [], initialMode = 'import', onClose, onOpenLegacy }: {
  initialFiles?: File[]
  initialMode?: 'import' | 'manual'
  onClose: () => void
  onOpenLegacy: () => void
}) {
  const { overview, refreshAll, notify } = useApp()
  const [mode, setMode] = useState<'import' | 'manual' | 'platform'>(initialMode)
  const [files, setFiles] = useState<File[]>(initialFiles)
  const [batchMode, setBatchMode] = useState(false)
  const [form, setForm] = useState({ title: '', category: 'Misc', description: '', points: '', tags: '', customNotes: '', remoteText: '', autoStart: true })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<ProgressState | null>(null)
  const [failures, setFailures] = useState<Array<{ name: string; error: string }>>([])
  const categories = useMemo(() => {
    const list = [...FALLBACK_CATEGORIES]
    for (const category of overview?.state?.categories || []) if (category && !list.includes(category)) list.push(category)
    return list
  }, [overview?.state?.categories])

  useEffect(() => {
    setFiles(initialFiles)
    if (initialFiles.length) setMode('import')
  }, [initialFiles])

  function addFiles(incoming: File[]) {
    setError('')
    setFiles(previous => {
      const merged = [...previous]
      for (const file of incoming) {
        if (!merged.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) merged.push(file)
      }
      const total = merged.reduce((sum, file) => sum + file.size, 0)
      if (total > MAX_TOTAL_BYTES) {
        setError(`附件总大小 ${formatBytes(total)} 超过单题 200 MB 上限，请移除部分文件后重试。`)
        return previous
      }
      return merged
    })
  }

  function update<K extends keyof typeof form>(key: K, value: typeof form[K]) {
    setForm(previous => ({ ...previous, [key]: value }))
  }

  function parsedTags(): string[] {
    return form.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean).slice(0, 12)
  }

  async function createOne(payload: {
    title: string
    files: File[]
    onStep?: () => void
  }): Promise<string> {
    const attachments = []
    for (const file of payload.files) {
      const dataBase64 = await readFileBase64(file)
      attachments.push({ name: file.name, dataBase64 })
      payload.onStep?.()
    }
    const points = form.points.trim() === '' ? null : Number(form.points)
    if (points !== null && (!Number.isFinite(points) || points < 0)) throw new Error('题目分值必须是非负数字')
    const result = await api.post<{ ok: boolean; challengeId: string }>('/host/challenge/create', {
      title: payload.title,
      category: form.category,
      description: form.description.trim(),
      points,
      tags: parsedTags(),
      customNotes: form.customNotes.trim(),
      remoteText: form.remoteText.trim(),
      attachments,
      startImmediately: form.autoStart,
    }, 320000)
    return result.challengeId
  }

  async function submit() {
    if (busy) return
    setError('')
    setFailures([])
    if (mode === 'platform') return
    if (mode === 'manual' && !form.title.trim()) {
      setError('请填写题目名称')
      return
    }
    if (mode === 'manual' && !form.description.trim()) {
      setError('手动创建题目时请填写题目描述')
      return
    }
    if (mode === 'import' && files.length === 0) {
      setError('请先选择或拖入附件；没有附件时可以切换到「手动创建」。')
      return
    }
    if (mode === 'import' && !batchMode && !form.title.trim() && files.length > 0) {
      update('title', fileBaseName(files[0].name))
    }
    if (!form.title.trim() && !batchMode && mode !== 'import') {
      setError('请填写题目名称')
      return
    }
    const runBatch = batchMode && mode === 'import' && files.length > 1
    const title = form.title.trim() || (files[0] ? fileBaseName(files[0].name) : '')
    const totalSteps = runBatch ? files.length * 2 : Math.max(1, files.length) + (mode === 'import' ? 1 : 0)
    let step = 0
    setBusy(true)
    try {
      if (!runBatch) {
        setProgress({ current: 0, total: totalSteps, label: mode === 'import' ? `读取 ${files.length || 0} 个附件` : '创建题目' })
        await createOne({
          title: title || '未命名题目',
          files: mode === 'import' ? files : [],
          onStep: () => { step += 1; setProgress({ current: step, total: totalSteps, label: '上传附件并创建题目工作区' }) },
        })
        step = totalSteps
        setProgress({ current: totalSteps, total: totalSteps, label: '完成' })
      } else {
        const failed: Array<{ name: string; error: string }> = []
        for (let index = 0; index < files.length; index += 1) {
          const file = files[index]
          setProgress({ current: step, total: totalSteps, label: `正在创建第 ${index + 1} / ${files.length} 题：${file.name}` })
          try {
            await createOne({
              title: fileBaseName(file.name) || `题目 ${index + 1}`,
              files: [file],
              onStep: () => { step += 1; setProgress({ current: step, total: totalSteps, label: `上传第 ${index + 1} / ${files.length} 题` }) },
            })
          } catch (failure) {
            failed.push({ name: file.name, error: errorMessage(failure) })
            step += 1
          }
        }
        if (failed.length) {
          setFailures(failed)
          setProgress(null)
          setBusy(false)
          await refreshAll()
          notify('warning', `已创建 ${files.length - failed.length} 道题，${failed.length} 道失败`)
          return
        }
        setProgress({ current: totalSteps, total: totalSteps, label: '全部创建完成' })
      }
      await refreshAll()
      notify('success', runBatch ? `已批量创建 ${files.length} 道题目` : '题目已创建，独立工作目录和会话已准备好')
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
      await refreshAll().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0
  const title = mode === 'manual' ? '手动创建题目' : mode === 'platform' ? '从比赛平台导入' : '导入题目'

  return (
    <Modal
      title={title}
      description={mode === 'platform'
        ? '比赛平台导入会作为独立模块在后续版本接入。'
        : '创建题目后会生成独立工作目录；默认立即启动一题一个 Agent 会话。'}
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      footer={mode === 'platform' ? (
        <>
          <Button variant="ghost" onClick={onClose}>取消</Button>
          <Button variant="primary" icon={<FolderOpen size={15} />} onClick={() => { onClose(); onOpenLegacy() }}>打开高级工作台</Button>
        </>
      ) : (
        <>
          {progress ? <span className="progress-label">{progress.label}</span> : null}
          <span className="footer-spacer" />
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" loading={busy} icon={mode === 'import' ? <Upload size={15} /> : <Plus size={15} />} onClick={submit}>
            {busy ? '处理中…' : batchMode && files.length > 1 ? `批量创建 ${files.length} 道题` : '创建题目'}
          </Button>
        </>
      )}
    >
      <div className="composer-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={mode === 'import'} className={mode === 'import' ? 'active' : ''} disabled={busy} onClick={() => setMode('import')}>本地附件导入</button>
        <button type="button" role="tab" aria-selected={mode === 'manual'} className={mode === 'manual' ? 'active' : ''} disabled={busy} onClick={() => setMode('manual')}>手动创建</button>
        <button type="button" role="tab" aria-selected={mode === 'platform'} className={mode === 'platform' ? 'active' : ''} disabled={busy} onClick={() => setMode('platform')}>比赛平台 <span className="soon-tag">预留</span></button>
      </div>

      {mode === 'platform' ? (
        <div className="platform-placeholder">
          <div className="platform-icon"><FolderOpen size={26} /></div>
          <h3>比赛平台导入入口</h3>
          <p>这里已经为后续的统一平台导入预留位置。当前版本优先完善本地附件导入和手动建题；已有的 PolarCTF 导入仍可在「高级工作台」中使用，不影响现有题目和会话。</p>
          <span className="platform-note">不会自动拉题，也不会在后台访问任何比赛平台。</span>
        </div>
      ) : (
        <div className="form-stack">
          {error ? <Alert kind="error">{error}</Alert> : null}
          {failures.length ? (
            <Alert kind="error">
              <strong>以下文件创建失败：</strong>
              <ul className="failure-list">
                {failures.map(item => <li key={item.name}>{item.name}：{item.error}</li>)}
              </ul>
              已成功的题目已经创建并保留；修复问题后可以只重试失败的文件。
            </Alert>
          ) : null}

          {mode === 'import' ? (
            <>
              <FileDropzone files={files} onFiles={addFiles} disabled={busy} />
              <AttachedFiles files={files} disabled={busy} onRemove={index => setFiles(list => list.filter((_, i) => i !== index))} />
              {files.length > 1 ? (
                <Checkbox
                  checked={batchMode}
                  disabled={busy}
                  onChange={value => {
                    setBatchMode(value)
                    if (value) update('autoStart', false)
                  }}
                  label="每个文件单独创建一道题（批量）"
                  hint="不勾选时，所有文件作为同一道题的多个附件。批量模式下题名默认使用文件名，创建后不再自动启动解题。"
                />
              ) : null}
            </>
          ) : (
            <div className="manual-files">
              <div className="manual-files-title">附件（可选）</div>
              <FileDropzone files={files} onFiles={addFiles} disabled={busy} compact />
              <AttachedFiles files={files} disabled={busy} onRemove={index => setFiles(list => list.filter((_, i) => i !== index))} />
            </div>
          )}

          {batchMode && mode === 'import' && files.length > 1 ? (
            <Alert kind="info">将按文件名依次创建 {files.length} 道题；题目名称使用文件名（不含扩展名），描述、分类、分值、标签和备注应用于每一道题。</Alert>
          ) : null}

          {!(batchMode && mode === 'import' && files.length > 1) ? (
            <div className="form-grid two">
              <Field label="题目名称" required={mode === 'manual'}>
                <TextInput
                  value={form.title}
                  onChange={event => update('title', event.target.value)}
                  placeholder={mode === 'import' && files[0] ? fileBaseName(files[0].name) : '例如 EasyWeb'}
                  maxLength={200}
                  disabled={busy}
                />
              </Field>
              <Field label="题目分类">
                <Select value={form.category} onChange={event => update('category', event.target.value)} disabled={busy}>
                  {categories.map(category => <option key={category} value={category}>{category}</option>)}
                </Select>
              </Field>
            </div>
          ) : (
            <Field label="题目分类">
              <Select value={form.category} onChange={event => update('category', event.target.value)} disabled={busy}>
                {categories.map(category => <option key={category} value={category}>{category}</option>)}
              </Select>
            </Field>
          )}

          <Field label="题目描述" hint={mode === 'manual' ? '支持 Markdown。' : '可以留空，创建后仍可在题目详情和对话中补充。'}>
            <TextArea
              value={form.description}
              onChange={event => update('description', event.target.value)}
              placeholder="粘贴题干，补充提示、格式要求或已知信息。"
              rows={6}
              disabled={busy}
            />
          </Field>

          <div className="form-grid three">
            <Field label="题目分值">
              <TextInput
                type="number"
                min={0}
                step="any"
                value={form.points}
                onChange={event => update('points', event.target.value)}
                placeholder="可选"
                disabled={busy}
              />
            </Field>
            <Field label="自定义标签" hint="用逗号分隔，最多 12 个。">
              <TextInput
                value={form.tags}
                onChange={event => update('tags', event.target.value)}
                placeholder="例如 web, 比赛, 待复现"
                disabled={busy}
              />
            </Field>
            <Field label="远程环境 / 容器地址">
              <TextInput
                value={form.remoteText}
                onChange={event => update('remoteText', event.target.value)}
                placeholder="可选，例如 http://target:8080"
                disabled={busy}
                spellCheck={false}
              />
            </Field>
          </div>

          <Field label="人工备注" hint="写给 Agent 的补充提示；不会出现在题面里，但会提供给解题会话。">
            <TextArea
              value={form.customNotes}
              onChange={event => update('customNotes', event.target.value)}
              placeholder="例如：先关注附件里的密码学实现，不要扫描平台。"
              rows={3}
              disabled={busy}
            />
          </Field>

          <div className="composer-options">
            <Checkbox
              checked={form.autoStart}
              disabled={busy}
              onChange={value => update('autoStart', value)}
              label="创建后自动开始解题"
              hint="每个题目启动独立 Agent 会话。取消勾选时题目会停留在「待开始」，可以先补充信息再开始。"
            />
          </div>

          {progress ? (
            <div className="import-progress">
              <div className="progress-head"><span>{progress.label}</span><span>{percent}%</span></div>
              <div className="progress-track"><div className="progress-bar" style={{ width: `${percent}%` }} /></div>
            </div>
          ) : null}
        </div>
      )}
    </Modal>
  )
}

export function EditChallengeModal({ challenge, onClose }: { challenge: Challenge; onClose: () => void }) {
  const { overview, refreshAll, notify } = useApp()
  const [form, setForm] = useState({
    title: challenge.title,
    category: challenge.category,
    description: challenge.description || '',
    points: challenge.points === null || challenge.points === undefined ? '' : String(challenge.points),
    tags: (challenge.tags || []).join(', '),
    customNotes: challenge.customNotes || '',
    remoteText: challenge.remoteText || '',
  })
  const [newFiles, setNewFiles] = useState<File[]>([])
  const [keep, setKeep] = useState<Set<string>>(() => new Set((challenge.attachments || []).map(item => item.file)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const categories = useMemo(() => {
    const list = [...FALLBACK_CATEGORIES]
    if (challenge.category && !list.includes(challenge.category)) list.push(challenge.category)
    for (const category of overview?.state?.categories || []) if (category && !list.includes(category)) list.push(category)
    return list
  }, [overview?.state?.categories, challenge.category])

  function update<K extends keyof typeof form>(key: K, value: typeof form[K]) {
    setForm(previous => ({ ...previous, [key]: value }))
  }

  function addFiles(incoming: File[]) {
    setError('')
    setNewFiles(previous => {
      const merged = [...previous]
      for (const file of incoming) {
        if (!merged.some(item => item.name === file.name && item.size === file.size && item.lastModified === file.lastModified)) merged.push(file)
      }
      const existingBytes = (challenge.attachments || []).filter(item => keep.has(item.file)).reduce((sum, item) => sum + item.size, 0)
      const total = merged.reduce((sum, file) => sum + file.size, 0) + existingBytes
      if (total > MAX_TOTAL_BYTES) {
        setError(`附件总大小 ${formatBytes(total)} 超过 200 MB 上限。`)
        return previous
      }
      return merged
    })
  }

  async function save() {
    if (busy) return
    if (!form.title.trim()) { setError('请填写题目名称'); return }
    if (!form.description.trim()) { setError('请填写题目描述，或保留原有描述。'); return }
    const points = form.points.trim() === '' ? null : Number(form.points)
    if (points !== null && (!Number.isFinite(points) || points < 0)) { setError('题目分值必须是非负数字'); return }
    setBusy(true)
    setError('')
    try {
      const addAttachments = []
      for (const file of newFiles) addAttachments.push({ name: file.name, dataBase64: await readFileBase64(file) })
      const removeAttachments = (challenge.attachments || []).map(item => item.file).filter(file => !keep.has(file))
      await api.post('/host/challenge/update', {
        challengeId: challenge.id,
        title: form.title.trim(),
        category: form.category,
        description: form.description.trim(),
        points,
        tags: form.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean).slice(0, 12),
        customNotes: form.customNotes.trim(),
        remoteText: form.remoteText.trim(),
        addAttachments,
        removeAttachments,
      }, 320000)
      await refreshAll()
      notify('success', challenge.solverRunning || challenge.sessionExists ? '题目已更新，远程地址等信息已同步给当前会话' : '题目信息已保存')
      onClose()
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title="编辑题目"
      description="修改会立即写入该题目的工作目录。正在运行的 Agent 会使用更新后的远程环境信息。"
      size="lg"
      onClose={onClose}
      dismissible={!busy}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" loading={busy} onClick={save}>保存修改</Button>
        </>
      )}
    >
      <div className="form-stack">
        {error ? <Alert kind="error">{error}</Alert> : null}
        <div className="form-grid two">
          <Field label="题目名称" required>
            <TextInput value={form.title} onChange={event => update('title', event.target.value)} maxLength={200} disabled={busy} />
          </Field>
          <Field label="题目分类">
            <Select value={form.category} onChange={event => update('category', event.target.value)} disabled={busy}>
              {categories.map(category => <option key={category} value={category}>{category}</option>)}
            </Select>
          </Field>
        </div>
        <Field label="题目描述" required>
          <TextArea value={form.description} onChange={event => update('description', event.target.value)} rows={7} disabled={busy} />
        </Field>
        <div className="form-grid two">
          <Field label="题目分值">
            <TextInput type="number" min={0} step="any" value={form.points} onChange={event => update('points', event.target.value)} placeholder="可选" disabled={busy} />
          </Field>
          <Field label="自定义标签" hint="用逗号分隔。">
            <TextInput value={form.tags} onChange={event => update('tags', event.target.value)} placeholder="web, 待复现" disabled={busy} />
          </Field>
        </div>
        <Field label="远程环境 / 容器地址" hint="填写后保存会通知当前解题会话；尚未开始时，启动提示会直接带上该地址。">
          <TextInput value={form.remoteText} onChange={event => update('remoteText', event.target.value)} placeholder="例如 http://target:8080 或 nc host 31337" disabled={busy} spellCheck={false} />
        </Field>
        <Field label="人工备注" hint="只提供给解题 Agent 的补充信息。">
          <TextArea value={form.customNotes} onChange={event => update('customNotes', event.target.value)} rows={3} disabled={busy} />
        </Field>

        <div className="edit-attachments">
          <div className="edit-attachments-head"><span>现有附件</span><span className="muted">{(challenge.attachments || []).length} 个</span></div>
          {(challenge.attachments || []).length === 0 ? <div className="muted small">这道题还没有附件。</div> : (
            <div className="file-list">
              {(challenge.attachments || []).map((attachment: Attachment) => {
                const kept = keep.has(attachment.file)
                return (
                  <div className={`file-row ${kept ? '' : 'removed'}`} key={attachment.file}>
                    <span className="file-glyph"><FileUp size={15} /></span>
                    <span className="file-info">
                      <span className="file-name">{attachment.name}</span>
                      <span className="file-meta">{formatBytes(attachment.size)}</span>
                    </span>
                    {kept ? (
                      <IconButton label={`移除 ${attachment.name}`} size="sm" disabled={busy} onClick={() => setKeep(previous => { const next = new Set(previous); next.delete(attachment.file); return next })}>
                        <Trash2 size={14} />
                      </IconButton>
                    ) : (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setKeep(previous => new Set(previous).add(attachment.file))}>撤销</Button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          <FileDropzone files={newFiles} onFiles={addFiles} disabled={busy} compact />
          <AttachedFiles files={newFiles} disabled={busy} onRemove={index => setNewFiles(list => list.filter((_, i) => i !== index))} />
        </div>
      </div>
    </Modal>
  )
}
