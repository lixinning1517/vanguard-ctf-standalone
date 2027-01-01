import { useMemo, useState } from 'react'
import { Archive, ArchiveRestore, FolderOpen, HardDrive, Plus, ShieldAlert, Trash2 } from 'lucide-react'
import { api, errorMessage } from '../api'
import { isDesktop, openWorkspaceDirectory, pickDirectory } from '../desktop'
import { formatDate, formatTokens } from '../format'
import { useApp } from '../store/AppStore'
import type { Workspace } from '../types'
import { Alert, Button, Checkbox, ConfirmDialog, Field, IconButton, Modal, TextInput } from './ui'
import { WorkspaceGlyph } from './status'

export const WORKSPACE_ICON_OPTIONS = ['folder', 'shield', 'flag', 'target', 'bug', 'terminal', 'book', 'flask', 'rocket', 'trophy', 'globe', 'code']
export const WORKSPACE_COLOR_OPTIONS = ['#5b8cff', '#8b7cf6', '#e06c9f', '#e2a04b', '#3fb68b', '#4aa8c2', '#c66b5b', '#9aa4b2']

function WorkspaceVisualPicker({ icon, color, onIcon, onColor }: { icon: string; color: string; onIcon: (icon: string) => void; onColor: (color: string) => void }) {
  return (
    <div className="visual-picker">
      <div className="visual-picker-group">
        <span className="field-label">图标</span>
        <div className="icon-options">
          {WORKSPACE_ICON_OPTIONS.map(name => (
            <button
              type="button"
              key={name}
              className={`icon-option ${icon === name ? 'active' : ''}`}
              aria-label={name}
              title={name}
              onClick={() => onIcon(name)}
            >
              <WorkspaceGlyph icon={name} size={17} />
            </button>
          ))}
        </div>
      </div>
      <div className="visual-picker-group">
        <span className="field-label">颜色</span>
        <div className="color-options">
          {WORKSPACE_COLOR_OPTIONS.map(value => (
            <button
              type="button"
              key={value}
              className={`color-option ${color === value ? 'active' : ''}`}
              style={{ background: value }}
              aria-label={`颜色 ${value}`}
              onClick={() => onColor(value)}
            />
          ))}
        </div>
      </div>
      <div className="workspace-preview" style={{ borderColor: color }}>
        <span className="workspace-glyph" style={{ color, background: `${color}1f` }}><WorkspaceGlyph icon={icon} size={17} /></span>
        <span>工作空间预览</span>
      </div>
    </div>
  )
}

export function WorkspaceCreateModal({ mode, onClose }: { mode: 'create' | 'open'; onClose: () => void }) {
  const { createWorkspace, notify, workspaces } = useApp()
  const registerOnly = workspaces.some(ws => ws.switchLocked)
  const [name, setName] = useState('')
  const [root, setRoot] = useState('')
  const [icon, setIcon] = useState('folder')
  const [color, setColor] = useState(WORKSPACE_COLOR_OPTIONS[0])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function chooseDirectory() {
    const picked = await pickDirectory()
    if (picked) setRoot(picked)
  }

  async function submit() {
    if (busy) return
    if (!root.trim()) {
      setError('请填写或选择本地工作目录')
      return
    }
    setBusy(true)
    setError('')
    try {
      await createWorkspace({
        name: name.trim() || undefined,
        root: root.trim(),
        icon,
        color,
        registerOnly,
        openExisting: mode === 'open',
      })
      if (!registerOnly) window.location.hash = '#/'
      notify('success', registerOnly ? '已加入侧栏，当前任务继续运行' : mode === 'open' ? '已打开工作空间' : '工作空间已创建')
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={mode === 'open' ? '打开已有工作空间' : '新建工作空间'}
      description={mode === 'open'
        ? '选择以前使用过的本地目录。如果目录里已有 .ctf/state.json，会直接恢复其中的题目和会话。'
        : '每个工作空间拥有独立的题目、附件、会话和文件目录，互相隔离。'}
      onClose={onClose}
      dismissible={!busy}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>取消</Button>
          <Button variant="primary" loading={busy} icon={mode === 'open' ? <FolderOpen size={15} /> : <Plus size={15} />} onClick={submit}>
            {registerOnly ? '加入侧栏' : mode === 'open' ? '打开工作空间' : '创建工作空间'}
          </Button>
        </>
      )}
    >
      <div className="form-stack">
        {registerOnly ? <Alert kind="info">当前有任务运行。加入侧栏后可以浏览概览，任务结束后可切换。</Alert> : null}
        {error ? <Alert kind="error">{error}</Alert> : null}
        <Field
          label="本地工作目录"
          required
          hint={isDesktop ? '工作空间数据会保存在该目录下的 CTF/、理论题/ 和 .ctf/ 中。' : '在桌面应用中可以直接选择目录；浏览器模式请粘贴本地绝对路径。'}
        >
          <div className="input-row">
            <TextInput
              value={root}
              onChange={event => setRoot(event.target.value)}
              placeholder="例如 D:\\CTF\\2026-国赛初赛"
              autoFocus
              spellCheck={false}
            />
            {isDesktop ? <Button icon={<FolderOpen size={15} />} onClick={chooseDirectory} disabled={busy}>选择目录</Button> : null}
          </div>
        </Field>
        <Field label="工作空间名称" hint="留空时使用目录名。">
          <TextInput
            value={name}
            onChange={event => setName(event.target.value)}
            placeholder="例如 2026 国赛初赛"
            maxLength={60}
          />
        </Field>
        <details className="form-extra">
          <summary>图标与颜色</summary>
          <WorkspaceVisualPicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />
        </details>
        {mode === 'open' ? (
          <Alert kind="info">仅读取并恢复该目录中的 Vanguard 数据；不会移动、覆盖目录中的其他文件。</Alert>
        ) : null}
      </div>
    </Modal>
  )
}

export function WorkspaceSettingsModal({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const { activeId, refreshAll, notify } = useApp()
  const [name, setName] = useState(workspace.name)
  const [icon, setIcon] = useState(workspace.icon)
  const [color, setColor] = useState(workspace.color)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteFiles, setDeleteFiles] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [busy, setBusy] = useState(false)
  const isActive = workspace.id === activeId
  const changed = name.trim() !== workspace.name || icon !== workspace.icon || color !== workspace.color

  async function save() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await api.post('/host/workspaces/update', { id: workspace.id, name, icon, color })
      await refreshAll()
      notify('success', '工作空间信息已更新')
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function archive(archived: boolean) {
    setBusy(true)
    setError('')
    try {
      await api.post('/host/workspaces/archive', { id: workspace.id, archived })
      await refreshAll()
      if (isActive) window.location.hash = '#/'
      notify('success', archived ? '工作空间已归档' : '工作空间已恢复')
      setArchiveOpen(false)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setArchiveOpen(false)
    } finally {
      setBusy(false)
    }
  }

  async function handleOpenDirectory() {
    try {
      await openWorkspaceDirectory(workspace)
    } catch (err) {
      notify('error', errorMessage(err))
    }
  }

  const canDelete = !deleteFiles || confirmName.trim() === workspace.name

  async function removeWorkspace() {
    if (!canDelete || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await api.post<{ ok: boolean; failedDirs?: Array<{ name: string }>; removedSessions?: number }>('/host/workspaces/delete', {
        id: workspace.id,
        deleteFiles,
        confirm: true,
        confirmName: deleteFiles ? confirmName.trim() : undefined,
      })
      await refreshAll()
      if (isActive) window.location.hash = '#/'
      if (result.failedDirs?.length) {
        notify('warning', `工作空间已移除，但部分本地目录未删除：${result.failedDirs.map(item => item.name).join('、')}`)
      } else {
        notify('success', deleteFiles ? '工作空间及其 Vanguard 本地数据已删除' : '已从应用中移除工作空间，本地文件保留')
      }
      setDeleteOpen(false)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setDeleteOpen(false)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Modal
        title="工作空间设置"
        description={workspace.root}
        size="lg"
        onClose={onClose}
        footer={(
          <>
            <Button variant="ghost" icon={<FolderOpen size={15} />} onClick={handleOpenDirectory}>打开本地目录</Button>
            <span className="footer-spacer" />
            <Button variant="ghost" onClick={onClose}>取消</Button>
            <Button variant="primary" disabled={!changed} loading={saving} onClick={save}>保存</Button>
          </>
        )}
      >
        <div className="form-stack">
          {error ? <Alert kind="error">{error}</Alert> : null}
          {workspace.loadError ? <Alert kind="warning">{workspace.loadError}</Alert> : null}
          <div className="workspace-settings-top">
            <div>
              <div className="ws-settings-name">{workspace.name}</div>
              <div className="ws-settings-meta">
                {workspace.archived ? '已归档' : isActive ? '当前工作空间' : '未打开'} · 最近使用 {formatDate(workspace.lastOpenedAt)}
              </div>
            </div>
            <div className="ws-settings-stats">
              <span><strong>{workspace.counts?.total ?? workspace.challenges?.length ?? 0}</strong> 题目</span>
              <span><strong>{formatTokens(workspace.usage?.totalTokens)}</strong> Token</span>
            </div>
          </div>
          <Field label="工作空间名称" required>
            <TextInput value={name} onChange={event => setName(event.target.value)} maxLength={60} />
          </Field>
          <div className="path-display">
            <HardDrive size={14} /><span>{workspace.root}</span>
          </div>
          <WorkspaceVisualPicker icon={icon} color={color} onIcon={setIcon} onColor={setColor} />
          <div className="settings-danger-zone">
            <div className="danger-zone-title">管理</div>
            <div className="danger-zone-row">
              <div>
                <strong>{workspace.archived ? '恢复工作空间' : '归档工作空间'}</strong>
                <p>{workspace.archived ? '恢复后可以重新打开并使用其中的题目。' : '归档会隐藏工作空间，但不会删除题目、会话或本地文件。运行中的任务需要先结束。'}</p>
              </div>
              <Button variant="secondary" icon={workspace.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />} onClick={() => setArchiveOpen(true)}>
                {workspace.archived ? '恢复' : '归档'}
              </Button>
            </div>
            <div className="danger-zone-row danger">
              <div>
                <strong>删除工作空间</strong>
                <p>可以只移除应用内记录并保留本地文件，也可以同时删除 Vanguard 管理的目录。该操作不可撤销。</p>
              </div>
              <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => setDeleteOpen(true)}>删除</Button>
            </div>
          </div>
        </div>
      </Modal>

      {deleteOpen ? (
        <Modal
          title={`删除工作空间「${workspace.name}」`}
          size="md"
          onClose={() => { if (!busy) setDeleteOpen(false) }}
          dismissible={!busy}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setDeleteOpen(false)} disabled={busy}>取消</Button>
              <Button variant="danger" icon={<Trash2 size={15} />} loading={busy} disabled={!canDelete} onClick={removeWorkspace}>
                {deleteFiles ? '永久删除工作空间与本地数据' : '移除工作空间'}
              </Button>
            </>
          )}
        >
          <div className="form-stack">
            <Alert kind="warning">
              {deleteFiles
                ? '将永久删除该工作空间下的 Vanguard 本地数据。工作空间根目录本身和其他文件会保留。'
                : '只移除应用内的记录和会话历史，题目附件、题解等本地文件会保留。'}
            </Alert>
            <div className="delete-options">
              <label className={`delete-option ${!deleteFiles ? 'active' : ''}`}>
                <input type="radio" name="delete-mode" checked={!deleteFiles} onChange={() => setDeleteFiles(false)} />
                <div>
                  <strong>仅从应用中移除</strong>
                  <p>删除应用内的工作空间记录和会话历史；本地文件全部保留。</p>
                </div>
              </label>
              <label className={`delete-option ${deleteFiles ? 'active' : ''}`}>
                <input type="radio" name="delete-mode" checked={deleteFiles} onChange={() => { setDeleteFiles(true); setConfirmName('') }} />
                <div>
                  <strong>同时删除 Vanguard 本地数据</strong>
                  <p>只删除根目录下的 .ctf、CTF、理论题、最终题解wp；根目录和其他内容不会删除。</p>
                </div>
              </label>
            </div>
            {deleteFiles ? (
              <>
                <Alert kind="error"><ShieldAlert size={14} /> 此操作不可撤销。其他文件即使位于这些目录内也会一起被删除。</Alert>
                <div className="delete-paths">
                  {['.ctf', 'CTF', '理论题', '最终题解wp'].map(dir => <code key={dir}>{workspace.root}\\{dir}</code>)}
                </div>
                <Field label={`请输入工作空间名称「${workspace.name}」以确认`} required error={confirmName && confirmName.trim() !== workspace.name ? '名称不匹配' : undefined}>
                  <TextInput value={confirmName} onChange={event => setConfirmName(event.target.value)} autoFocus placeholder={workspace.name} />
                </Field>
              </>
            ) : null}
            {isActive ? <Alert kind="info">这是当前正在使用的工作空间。删除后会切换到最近使用的其他工作空间；如果没有可切换的工作空间，会回到欢迎页。</Alert> : null}
          </div>
        </Modal>
      ) : null}

      {archiveOpen ? (
        <ConfirmDialog
          title={workspace.archived ? '恢复工作空间' : '归档工作空间'}
          confirmLabel={workspace.archived ? '恢复' : '归档'}
          busy={busy}
          onCancel={() => setArchiveOpen(false)}
          onConfirm={() => archive(!workspace.archived)}
        >
          {workspace.archived
            ? <p>恢复后可以在工作空间列表中重新打开「{workspace.name}」，原有题目和会话不会改变。</p>
            : <p>归档「{workspace.name}」不会删除题目、会话或本地文件。如果是当前工作空间，归档后会切换到最近使用的其他工作空间。运行中的任务不会被中断；有任务在运行时需先停止或等待结束。</p>}
        </ConfirmDialog>
      ) : null}
    </>
  )
}
