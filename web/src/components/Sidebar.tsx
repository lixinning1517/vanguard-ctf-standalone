import { useEffect, useRef, useState } from 'react'
import {
  Archive, ArchiveRestore, ChevronDown, ChevronRight, Clock3, Cpu, FolderOpen, FolderPlus, PanelLeftClose,
  PanelLeftOpen, Plus, Settings2, Terminal,
} from 'lucide-react'
import { api, errorMessage } from '../api'
import { openWorkspaceDirectory } from '../desktop'
import { statusTextForSummary } from '../format'
import { useApp } from '../store/AppStore'
import { usePersistentState } from '../hooks'
import type { Workspace } from '../types'
import { ConfirmDialog, DropdownMenu, IconButton, Spinner } from './ui'
import { StatusDot, WorkspaceGlyph } from './status'

interface SidebarProps {
  activeChallengeId: string | null
  onNavigateHome: () => void
  onNavigateChallenge: (workspaceId: string, challengeId: string) => void
  onNewWorkspace: () => void
  onOpenExisting: () => void
  onOpenWorkspaceSettings: (workspace: Workspace) => void
  onOpenAppSettings: () => void
  onOpenModelSettings: () => void
  onOpenLegacy: () => void
}

export function Sidebar({
  activeChallengeId, onNavigateHome, onNavigateChallenge, onNewWorkspace, onOpenExisting, onOpenWorkspaceSettings,
  onOpenAppSettings, onOpenModelSettings, onOpenLegacy,
}: SidebarProps) {
  const { workspaces, activeId, activateWorkspace, refreshAll, notify, health, modelConfigured } = useApp()
  const [collapsed, setCollapsed] = usePersistentState('vanguard-sidebar-collapsed', false)
  const [width, setWidth] = usePersistentState('vanguard-sidebar-width', 276)
  const [expanded, setExpanded] = usePersistentState<string[]>('vanguard-expanded-workspaces', [])
  const [showArchived, setShowArchived] = usePersistentState('vanguard-show-archived', false)
  const [busyWorkspace, setBusyWorkspace] = useState<string | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<Workspace | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const dragRef = useRef({ active: false, startX: 0, startWidth: width })

  const open = workspaces.filter(workspace => !workspace.archived)
  const archived = workspaces.filter(workspace => workspace.archived)
  const recent = [...open].sort((a, b) => String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt))).slice(0, 3)
  const sorted = [...open].sort((a, b) => String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt)))
  const expandedSet = new Set(expanded)

  useEffect(() => {
    if (activeId && !expandedSet.has(activeId)) {
      setExpanded(list => (list.includes(activeId) ? list : [...list, activeId]))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId])

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!dragRef.current.active) return
      const next = Math.min(420, Math.max(236, dragRef.current.startWidth + event.clientX - dragRef.current.startX))
      setWidth(next)
    }
    const onUp = () => {
      if (!dragRef.current.active) return
      dragRef.current.active = false
      document.body.classList.remove('resizing')
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [setWidth])

  function startResize(event: React.MouseEvent) {
    dragRef.current = { active: true, startX: event.clientX, startWidth: width }
    document.body.classList.add('resizing')
  }

  function toggleExpanded(id: string) {
    setExpanded(list => list.includes(id) ? list.filter(item => item !== id) : [...list, id])
  }

  async function switchWorkspace(workspace: Workspace) {
    if (workspace.archived) {
      onOpenWorkspaceSettings(workspace)
      return
    }
    if (workspace.id === activeId) {
      onNavigateHome()
      return
    }
    if (busyWorkspace) return
    setBusyWorkspace(workspace.id)
    try {
      await activateWorkspace(workspace.id)
      onNavigateHome()
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusyWorkspace(null)
    }
  }

  async function openChallenge(workspace: Workspace, challengeId: string) {
    if (workspace.archived) {
      onOpenWorkspaceSettings(workspace)
      return
    }
    if (busyWorkspace) return
    try {
      if (workspace.id !== activeId) {
        setBusyWorkspace(workspace.id)
        await activateWorkspace(workspace.id)
      }
      onNavigateChallenge(workspace.id, challengeId)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setBusyWorkspace(null)
    }
  }

  async function archiveWorkspace() {
    if (!archiveTarget || archiveBusy) return
    setArchiveBusy(true)
    try {
      await api.post('/host/workspaces/archive', { id: archiveTarget.id, archived: true })
      const wasActive = archiveTarget.id === activeId
      await refreshAll()
      if (wasActive) onNavigateHome()
      notify('success', '工作空间已归档')
      setArchiveTarget(null)
    } catch (error) {
      notify('error', errorMessage(error))
      setArchiveTarget(null)
    } finally {
      setArchiveBusy(false)
    }
  }

  async function restoreWorkspace(workspace: Workspace) {
    try {
      await api.post('/host/workspaces/archive', { id: workspace.id, archived: false })
      await refreshAll()
      notify('success', '工作空间已恢复')
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  async function openDirectory(workspace: Workspace) {
    try {
      await openWorkspaceDirectory(workspace)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  if (collapsed) {
    return (
      <aside className="sidebar sidebar-collapsed" style={{ width: 58 }}>
        <div className="sidebar-brand compact">
          <div className="brand-mark"><VanguardMark /></div>
        </div>
        <div className="sidebar-rail">
          <IconButton label="展开侧边栏" onClick={() => setCollapsed(false)}><PanelLeftOpen size={17} /></IconButton>
          <IconButton label="新建工作空间" onClick={onNewWorkspace}><Plus size={17} /></IconButton>
          <div className="rail-separator" />
          {sorted.map(workspace => (
            <button
              key={workspace.id}
              type="button"
              className={`rail-workspace ${workspace.id === activeId ? 'active' : ''}`}
              style={{ color: workspace.color }}
              title={`${workspace.name}${workspace.id === activeId ? '（当前）' : ''}`}
              onClick={() => switchWorkspace(workspace)}
            >
              {busyWorkspace === workspace.id ? <Spinner size={15} /> : <WorkspaceGlyph icon={workspace.icon} size={16} />}
            </button>
          ))}
        </div>
        <div className="sidebar-bottom rail-bottom">
          <IconButton label="模型设置" onClick={onOpenModelSettings}><Cpu size={17} /></IconButton>
          <IconButton label="应用设置" onClick={onOpenAppSettings}><Settings2 size={17} /></IconButton>
          <IconButton label="高级工作台" onClick={onOpenLegacy}><Terminal size={17} /></IconButton>
        </div>
      </aside>
    )
  }

  return (
    <>
      <aside className="sidebar" style={{ width }}>
        <div className="sidebar-brand">
          <div className="brand-mark"><VanguardMark /></div>
          <div className="brand-text">
            <strong>VANGUARD</strong>
            <span>CTF WORKBENCH</span>
          </div>
          <IconButton label="折叠侧边栏" size="sm" onClick={() => setCollapsed(true)}><PanelLeftClose size={16} /></IconButton>
        </div>

        <div className="sidebar-action">
          <button type="button" className="new-workspace-btn" onClick={onNewWorkspace}>
            <Plus size={16} />
            <span>新建工作空间</span>
          </button>
          <IconButton label="打开已有工作空间" variant="outline" size="sm" onClick={onOpenExisting}>
            <FolderPlus size={16} />
          </IconButton>
        </div>

        <div className="sidebar-scroll">
          {open.length === 0 && archived.length === 0 ? (
            <div className="sidebar-note">
              <p>还没有工作空间。</p>
              <span>创建一个工作空间，开始整理你的 CTF 题目。</span>
            </div>
          ) : null}

          {recent.length > 1 ? (
            <section className="sidebar-section recent-section">
              <div className="sidebar-section-title"><Clock3 size={12} /><span>最近使用</span></div>
              {recent.map(workspace => (
                <button
                  type="button"
                  key={workspace.id}
                  className={`recent-item ${workspace.id === activeId ? 'active' : ''}`}
                  onClick={() => switchWorkspace(workspace)}
                >
                  <span className="recent-glyph" style={{ color: workspace.color }}><WorkspaceGlyph icon={workspace.icon} size={13} /></span>
                  <span className="recent-name">{workspace.name}</span>
                  <span className="recent-count">{workspace.counts?.total ?? workspace.challenges?.length ?? 0}</span>
                </button>
              ))}
            </section>
          ) : null}

          <section className="sidebar-section">
            <div className="sidebar-section-title"><span>工作空间</span><span className="section-count">{open.length}</span></div>
            {sorted.map(workspace => {
              const isOpen = expandedSet.has(workspace.id)
              const isActive = workspace.id === activeId
              const challenges = workspace.challenges || []
              const menuItems = [
                { label: '工作空间设置', icon: <Settings2 size={14} />, onSelect: () => onOpenWorkspaceSettings(workspace) },
                { label: '打开本地目录', icon: <FolderOpen size={14} />, onSelect: () => { void openDirectory(workspace) } },
                { label: '归档工作空间', icon: <Archive size={14} />, separatorBefore: true, onSelect: () => setArchiveTarget(workspace) },
              ]
              return (
                <div className={`workspace-node ${isActive ? 'active' : ''}`} key={workspace.id}>
                  <div className="workspace-row">
                    <button
                      type="button"
                      className="tree-toggle"
                      aria-label={isOpen ? '折叠题目列表' : '展开题目列表'}
                      onClick={() => toggleExpanded(workspace.id)}
                    >
                      {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    <button type="button" className="workspace-main" onClick={() => { void switchWorkspace(workspace) }} title={workspace.root}>
                      <span className="workspace-glyph" style={{ color: workspace.color, background: `${workspace.color}1c` }}>
                        {busyWorkspace === workspace.id ? <Spinner size={14} /> : <WorkspaceGlyph icon={workspace.icon} size={15} />}
                      </span>
                      <span className="workspace-text">
                        <span className="workspace-name">{workspace.name}</span>
                        <span className="workspace-sub">
                          {workspace.loadError ? '数据读取失败' : `${workspace.counts?.total ?? challenges.length} 题 · ${workspace.counts?.solved ?? 0} 已解`}
                        </span>
                      </span>
                    </button>
                    <DropdownMenu
                      align="left"
                      ariaLabel={`${workspace.name} 的操作`}
                      trigger={<IconButton label="工作空间操作" size="sm" className="workspace-more"><span className="more-dots">⋯</span></IconButton>}
                      items={menuItems}
                    />
                  </div>
                  {isOpen ? (
                    <div className="workspace-challenges">
                      {workspace.loadError ? (
                        <div className="tree-error">{workspace.loadError}</div>
                      ) : challenges.length === 0 ? (
                        <div className="tree-empty">暂无题目</div>
                      ) : (
                        challenges.map(challenge => {
                          const status = statusTextForSummary(challenge)
                          return (
                            <button
                              type="button"
                              key={challenge.id}
                              className={`challenge-tree-item ${isActive && activeChallengeId === challenge.id ? 'active' : ''}`}
                              onClick={() => { void openChallenge(workspace, challenge.id) }}
                              title={`${challenge.category} · ${challenge.title}`}
                            >
                              <StatusDot status={status} />
                              <span className="tree-challenge-title">{challenge.title}</span>
                              {challenge.solverRunning ? <span className="tree-running-dot" /> : null}
                            </button>
                          )
                        })
                      )}
                      {workspace.archivedCount ? <div className="tree-archived-count">{workspace.archivedCount} 道已归档题目</div> : null}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </section>

          {archived.length > 0 ? (
            <section className="sidebar-section archived-section">
              <button type="button" className="sidebar-section-title archive-toggle" onClick={() => setShowArchived(!showArchived)}>
                <span className="archive-title"><Archive size={12} /><span>已归档</span><span className="section-count">{archived.length}</span></span>
                {showArchived ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              {showArchived ? archived.map(workspace => (
                <div className="archived-row" key={workspace.id}>
                  <button type="button" className="workspace-main" onClick={() => onOpenWorkspaceSettings(workspace)} title={`归档于 ${workspace.name}`}>
                    <span className="workspace-glyph" style={{ color: workspace.color, background: `${workspace.color}16` }}>
                      <WorkspaceGlyph icon={workspace.icon} size={15} />
                    </span>
                    <span className="workspace-text">
                      <span className="workspace-name">{workspace.name}</span>
                      <span className="workspace-sub">{workspace.counts?.total ?? 0} 题 · 已归档</span>
                    </span>
                  </button>
                  <IconButton label="恢复工作空间" size="sm" onClick={() => { void restoreWorkspace(workspace) }}>
                    <ArchiveRestore size={14} />
                  </IconButton>
                </div>
              )) : null}
            </section>
          ) : null}
        </div>

        <div className="sidebar-bottom">
          <button type="button" className="sidebar-nav-item" onClick={onOpenModelSettings}>
            <Cpu size={16} />
            <span>模型设置</span>
            <span className={`model-dot ${modelConfigured ? 'ready' : ''}`} title={modelConfigured ? '模型已配置' : '模型尚未配置'} />
          </button>
          <button type="button" className="sidebar-nav-item" onClick={onOpenAppSettings}>
            <Settings2 size={16} />
            <span>应用设置</span>
          </button>
          <button type="button" className="sidebar-nav-item" onClick={onOpenLegacy}>
            <Terminal size={16} />
            <span>高级工作台</span>
          </button>
          <div className="sidebar-footer-meta">
            <span>Vanguard CTF</span>
            <span>v{health?.version || '—'}</span>
          </div>
        </div>
        <div className="sidebar-resizer" onMouseDown={startResize} title="拖动调整侧边栏宽度" />
      </aside>

      {archiveTarget ? (
        <ConfirmDialog
          title={`归档工作空间「${archiveTarget.name}」`}
          confirmLabel="归档"
          busy={archiveBusy}
          onCancel={() => setArchiveTarget(null)}
          onConfirm={archiveWorkspace}
        >
          <p>归档不会删除题目、会话或本地文件。{archiveTarget.id === activeId ? '它是当前工作空间，归档后会切换到最近使用的其他工作空间。' : ''}</p>
          <p className="muted">如果有任务正在运行，需要先等待结束或停止任务。</p>
        </ConfirmDialog>
      ) : null}
    </>
  )
}

function VanguardMark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M3.5 6.5 12 20l8.5-13.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M8 6.5h8" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" opacity="0.5" />
    </svg>
  )
}
