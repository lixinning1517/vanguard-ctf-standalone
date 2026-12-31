import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive, ArrowDownWideNarrow, LayoutGrid, List, Plus, RefreshCw, Search,
  Settings, SlidersHorizontal, Upload, X,
} from 'lucide-react'
import { api, errorMessage } from '../api'
import { downloadTextFile, openChallengeDirectory } from '../desktop'
import {
  STATUS_META, deriveStatus, formatNumber, formatTokens, statsFor,
} from '../format'
import { usePersistentState } from '../hooks'
import { useApp } from '../store/AppStore'
import type { Challenge, RightTab, SortKey, StatusKey, ViewMode } from '../types'
import { Summit } from './Brand'
import { ChallengeCard } from './ChallengeCard'
import {
  Alert, Button, ConfirmDialog, EmptyState, IconButton, SegmentedControl, Select, Spinner, TextInput,
} from './ui'

interface OverviewProps {
  onOpenChallenge: (challengeId: string, tab?: RightTab) => void
  onImportFiles: (files: File[]) => void
  onNewChallenge: () => void
  onEditChallenge: (challenge: Challenge) => void
  onOpenWorkspaceSettings: () => void
  onOpenModelSettings: () => void
}

const STATUS_ORDER: StatusKey[] = ['running', 'waiting', 'error', 'queued', 'paused', 'staged', 'candidate', 'solved']

export function Overview({ onOpenChallenge, onImportFiles, onNewChallenge, onEditChallenge, onOpenWorkspaceSettings, onOpenModelSettings }: OverviewProps) {
  const { overview, activeWorkspace, activeId, refreshAll, notify, modelConfigured, overviewLoading, initialLoading, fatalError } = useApp()
  const challenges = overview?.state?.challenges || []
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [statusFilter, setStatusFilter] = useState<'all' | StatusKey>('all')
  const [sort, setSort] = useState<SortKey>('updated')
  const [view, setView] = usePersistentState<ViewMode>('vanguard-view-mode', 'list')
  const [showArchived, setShowArchived] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Challenge | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)

  useEffect(() => {
    setSearch('')
    setCategory('all')
    setStatusFilter('all')
    setShowArchived(false)
  }, [activeId])

  const stats = useMemo(() => statsFor(challenges), [challenges])
  const scoped = useMemo(() => challenges.filter(item => Boolean(item.archived) === showArchived), [challenges, showArchived])

  const categories = useMemo(() => {
    const counts = new Map<string, number>()
    for (const challenge of scoped) counts.set(challenge.category, (counts.get(challenge.category) || 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
  }, [scoped])

  useEffect(() => {
    if (category !== 'all' && !categories.some(([name]) => name === category)) setCategory('all')
  }, [categories, category])

  const visible = useMemo(() => {
    const query = search.trim().toLowerCase()
    const list = scoped.filter(challenge => {
      if (category !== 'all' && challenge.category !== category) return false
      if (statusFilter !== 'all' && deriveStatus(challenge) !== statusFilter) return false
      if (!query) return true
      const haystack = [challenge.title, challenge.category, challenge.description, ...(challenge.tags || [])].join('\n').toLowerCase()
      return haystack.includes(query)
    })
    const sorted = [...list]
    sorted.sort((a, b) => {
      if (sort === 'updated') return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
      if (sort === 'created') return String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
      if (sort === 'points') return (b.points ?? -1) - (a.points ?? -1)
      if (sort === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      return STATUS_ORDER.indexOf(deriveStatus(a)) - STATUS_ORDER.indexOf(deriveStatus(b))
    })
    return sorted
  }, [scoped, search, category, statusFilter, sort])

  const filtersActive = search.trim() !== '' || category !== 'all' || statusFilter !== 'all'
  const resetFilters = () => {
    setSearch('')
    setCategory('all')
    setStatusFilter('all')
  }

  async function openDirectory(challenge: Challenge) {
    try {
      await openChallengeDirectory(challenge.id)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  async function exportWriteup(challenge: Challenge) {
    try {
      const result = await api.exportWp(challenge.id)
      downloadTextFile(result.filename, result.content)
      notify('success', '题解文档已导出')
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  async function archiveChallenge(challenge: Challenge, archived: boolean) {
    try {
      await api.post('/host/challenge/archive', { challengeId: challenge.id, archived })
      await refreshAll()
      notify('success', archived ? '题目已归档' : '题目已取消归档')
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || deleteBusy) return
    if (deleteTarget.solverRunning) {
      setDeleteError('该题任务正在运行。请先暂停或停止任务，再删除题目。')
      return
    }
    setDeleteBusy(true)
    setDeleteError('')
    try {
      await api.post('/host/challenge/delete', { challengeId: deleteTarget.id, confirm: true })
      await refreshAll()
      notify('success', '题目及其工作目录已删除')
      setDeleteTarget(null)
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleteBusy(false)
    }
  }

  function handleDragEnter(event: React.DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }
  function handleDragLeave(event: React.DragEvent) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  function handleDragOver(event: React.DragEvent) {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
  }
  function handleDrop(event: React.DragEvent) {
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const files = Array.from(event.dataTransfer.files || [])
    if (files.length) onImportFiles(files)
  }

  if (!activeWorkspace) return null

  if ((initialLoading && !overview) || (overviewLoading && !overview)) {
    return (
      <div className="page-loading"><Spinner size={22} /><span>正在加载工作空间…</span></div>
    )
  }

  const noChallenges = challenges.length === 0
  const archivedTotal = stats.archived

  return (
    <main
      className="overview"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {dragging ? (
        <div className="drop-overlay">
          <div className="drop-overlay-card">
            <span className="drop-overlay-icon"><Upload size={30} /></span>
            <strong>松开以导入题目附件</strong>
            <span>文件会进入导入面板，确认后才创建题目</span>
          </div>
        </div>
      ) : null}

      <header className="overview-header">
        <div className="overview-title">
          <h1 title={activeWorkspace.root}>{activeWorkspace.name}</h1>
          {activeWorkspace.archived ? <span className="mini-badge">已归档</span> : null}
        </div>
        <div className="overview-actions">
          <IconButton label="刷新工作空间数据" onClick={() => { void refreshAll() }} disabled={overviewLoading}>
            <RefreshCw size={16} className={overviewLoading ? 'spin' : ''} />
          </IconButton>
          <IconButton label="工作空间设置" onClick={onOpenWorkspaceSettings}><Settings size={17} /></IconButton>
          <Button variant="secondary" icon={<Upload size={15} />} onClick={() => onImportFiles([])}>导入题目</Button>
          <Button variant="primary" icon={<Plus size={15} />} onClick={onNewChallenge}>新建题目</Button>
        </div>
      </header>

      {fatalError ? <Alert kind="error" action={<Button size="sm" variant="secondary" onClick={() => { void refreshAll() }}>重试</Button>}>{fatalError}</Alert> : null}
      {overview?.error && !fatalError ? <Alert kind="error" action={<Button size="sm" variant="secondary" onClick={() => { void refreshAll() }}>重试</Button>}>{overview.error}</Alert> : null}
      {!modelConfigured ? (
        <Alert kind="warning" action={<Button size="sm" variant="secondary" onClick={onOpenModelSettings}>配置模型</Button>}>
          还没有配置可用的模型供应商。可以先导入题目，开始解题前再配置 API Key。
        </Alert>
      ) : null}

      {!noChallenges ? (
        <section className="workspace-summary" aria-label="工作空间统计">
          <span className="completion" title={`整体进度 ${stats.percent}%`}>
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
              <circle cx="10" cy="10" r="8" stroke="var(--border)" strokeWidth="3" />
              <circle cx="10" cy="10" r="8" stroke="var(--accent)" strokeWidth="3" pathLength="100"
                strokeDasharray={`${stats.percent} 100`} transform="rotate(-90 10 10)" />
            </svg>
            已完成 <b>{stats.completed} / {stats.total}</b>
          </span>
          <span>运行中 <b>{stats.running}</b></span>
          <span>待处理 <b>{stats.pending}</b></span>
          <span>待确认 <b>{stats.review}</b></span>
          <span className="summary-usage">{formatTokens(overview?.usage?.totalTokens)} Token · {formatNumber(overview?.usage?.modelCalls)} 次调用</span>
        </section>
      ) : null}

      {noChallenges ? (
        <section className="empty-workspace">
          <Summit />
          <EmptyState
            title="把第一道题放进这个工作空间"
            description="把附件拖到窗口即可导入。每道题都有自己的文件夹和对话。"
            actions={(
              <>
                <Button variant="primary" icon={<Upload size={15} />} onClick={() => onImportFiles([])}>选择附件导入</Button>
                <Button variant="secondary" icon={<Plus size={15} />} onClick={onNewChallenge}>手动创建题目</Button>
              </>
            )}
          />
        </section>
      ) : (
        <>
          <section className="workspace-toolbar">
            <div className="category-tabs" role="group" aria-label="按方向筛选">
              <button type="button" aria-pressed={category === 'all'} className={category === 'all' ? 'active' : ''} onClick={() => setCategory('all')}>
                {showArchived ? '全部归档' : '全部'}<span>{scoped.length}</span>
              </button>
              {categories.map(([name, count]) => (
                <button type="button" key={name} aria-pressed={category === name} className={category === name ? 'active' : ''} onClick={() => setCategory(name)}>
                  {name}<span>{count}</span>
                </button>
              ))}
            </div>
            <div className="toolbar-row">
              <div className="search-box">
                <Search size={15} />
                <TextInput
                  value={search}
                  onChange={event => setSearch(event.target.value)}
                  placeholder="搜索题目、描述、标签…"
                  aria-label="搜索题目"
                />
                {search ? <IconButton label="清空搜索" size="sm" onClick={() => setSearch('')}><X size={14} /></IconButton> : null}
              </div>
              <div className="filter-select">
                <SlidersHorizontal size={14} />
                <Select value={statusFilter} onChange={event => setStatusFilter(event.target.value as 'all' | StatusKey)} aria-label="按状态筛选">
                  <option value="all">全部状态</option>
                  {(Object.keys(STATUS_META) as StatusKey[]).map(key => <option key={key} value={key}>{STATUS_META[key].label}</option>)}
                </Select>
              </div>
              <div className="filter-select">
                <ArrowDownWideNarrow size={15} />
                <Select value={sort} onChange={event => setSort(event.target.value as SortKey)} aria-label="排序方式">
                  <option value="updated">最近更新</option>
                  <option value="created">创建时间</option>
                  <option value="points">分值从高到低</option>
                  <option value="title">题目名称</option>
                  <option value="status">按状态分组</option>
                </Select>
              </div>
              {archivedTotal > 0 || showArchived ? (
                <button
                  type="button"
                  className={`archived-toggle ${showArchived ? 'active' : ''}`}
                  onClick={() => setShowArchived(value => !value)}
                  title="查看已归档题目"
                >
                  <Archive size={14} />
                  <span>已归档</span>
                  <span className="count">{archivedTotal}</span>
                </button>
              ) : null}
              <span className="toolbar-spacer" />
              <SegmentedControl<ViewMode>
                ariaLabel="视图切换"
                value={view}
                onChange={setView}
                options={[
                  { value: 'grid', label: '', icon: <LayoutGrid size={15} />, title: '卡片视图' },
                  { value: 'list', label: '', icon: <List size={15} />, title: '列表视图' },
                ]}
              />
            </div>
          </section>

          {showArchived && archivedTotal === 0 ? (
            <EmptyState icon={<Archive size={26} />} title="还没有归档题目" description="题目归档后会出现在这里，取消归档即可回到工作空间总览。" compact />
          ) : !showArchived && scoped.length === 0 ? (
            <EmptyState
              icon={<Archive size={26} />}
              title="当前没有未归档题目"
              description={`这个工作空间有 ${archivedTotal} 道已归档题目。`}
              actions={<Button variant="secondary" icon={<Archive size={15} />} onClick={() => setShowArchived(true)}>查看已归档</Button>}
              compact
            />
          ) : visible.length === 0 ? (
            <EmptyState
              icon={<Search size={26} />}
              title="没有符合条件的题目"
              description="尝试清空搜索或调整筛选条件。"
              actions={<Button variant="secondary" onClick={resetFilters}>清除筛选</Button>}
              compact
            />
          ) : (
            <section className={`challenge-collection view-${view}`} aria-live="polite">
              {filtersActive || overview?.state?.agentStats?.queued ? (
                <div className="collection-head">
                  <span>{visible.length} 道题目</span>
                  {overview?.state?.agentStats?.queued ? <span>{overview.state.agentStats.queued} 排队中</span> : null}
                </div>
              ) : null}
              <div className="challenge-grid">
                {visible.map(challenge => (
                  <ChallengeCard
                    key={challenge.id}
                    challenge={challenge}
                    view={view}
                    onOpen={(item, tab) => onOpenChallenge(item.id, tab)}
                    onEdit={onEditChallenge}
                    onOpenDirectory={challengeItem => { void openDirectory(challengeItem) }}
                    onExport={challengeItem => { void exportWriteup(challengeItem) }}
                    onArchive={(challengeItem, archived) => { void archiveChallenge(challengeItem, archived) }}
                    onDelete={challenge => { setDeleteError(''); setDeleteTarget(challenge) }}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {deleteTarget ? (
        <ConfirmDialog
          title={`删除题目「${deleteTarget.title}」`}
          confirmLabel="删除题目"
          danger
          busy={deleteBusy}
          onCancel={() => { if (!deleteBusy) { setDeleteTarget(null); setDeleteError('') } }}
          onConfirm={confirmDelete}
        >
          <div className="form-stack">
            <p>删除题目会移除题目记录、对应的独立会话，以及整个题目工作目录（包括附件、分析文件、解题脚本和题解）。此操作不可撤销。</p>
            {deleteTarget.solverRunning ? <Alert kind="warning">该题任务正在运行。请先暂停或停止任务，再删除题目。</Alert> : null}
            {deleteError ? <Alert kind="error">{deleteError}</Alert> : null}
          </div>
        </ConfirmDialog>
      ) : null}
    </main>
  )
}
