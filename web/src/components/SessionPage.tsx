import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, ArrowLeft, Archive, ArchiveRestore, ArrowUp, Clock3, Cpu, Download, FolderOpen, Paperclip, Pause,
  Pencil, Play, PanelRightClose, PanelRightOpen, RefreshCw, Square, Trash2, WifiOff,
} from 'lucide-react'
import { ApiError, api, errorMessage } from '../api'
import { downloadTextFile, openChallengeDirectory } from '../desktop'
import { deriveStatus, emptyUsage, formatClock, formatNumber, formatTokens, statusTextForSummary } from '../format'
import { useLiveDuration, usePersistentState } from '../hooks'
import { useApp } from '../store/AppStore'
import type {
  Challenge, RightTab, SessionEventPayload, SessionSnapshot, TimelineEntry, TimelineTool,
} from '../types'
import { EditChallengeModal } from './ChallengeModals'
import { RIGHT_TABS, SessionPanels } from './SessionPanels'
import { SessionTimeline } from './SessionTimeline'
import { StatusBadge } from './status'
import {
  Alert, Button, ConfirmDialog, DropdownMenu, EmptyState, IconButton, Select, Spinner,
} from './ui'

const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024

function delay(ms: number) {
  return new Promise(resolve => window.setTimeout(resolve, ms))
}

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

function fallbackEntriesFromMessages(snapshot: SessionSnapshot): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  let seq = 0
  const tools = new Map<string, TimelineTool>()
  for (const message of snapshot.messages || []) {
    if (message.role === 'user') {
      if (!/^你是 DSH CTF 模式中的独立解题会话。|^你是 Vanguard CTF 独立解题会话|^请基于本会话已有分析继续推进解题|^flag 已记录为本题解出/.test(message.content || '')) {
        entries.push({ kind: 'user', seq: ++seq, at: '', id: `legacy_user_${seq}`, text: message.content || '' })
      }
    } else if (message.role === 'assistant') {
      if ((message.content || '').trim()) {
        entries.push({ kind: 'assistant', seq: ++seq, at: '', id: `legacy_asst_${seq}`, text: message.content })
      }
      for (const call of message.tool_calls || []) {
        const tool: TimelineTool = {
          kind: 'tool', seq: ++seq, at: '', id: call.id, name: call.name, arguments: call.arguments,
          status: 'done', step: undefined,
        }
        tools.set(call.id, tool)
        entries.push(tool)
      }
    } else if (message.role === 'tool') {
      const tool = tools.get(message.tool_call_id || '')
      if (tool) {
        tool.result = message.content
        tool.isError = /^工具执行失败：|^参数解析失败：|^工具执行被取消|^命令超时|^工具返回错误：/m.test(message.content)
          || /^退出码 [1-9]\d*/m.test(message.content)
        tool.status = tool.isError ? 'error' : 'done'
      }
    }
  }
  return entries
}

interface SessionPageProps {
  challengeId: string
  initialTab?: RightTab
  onBack: () => void
  onOpenModelSettings: () => void
}

export function SessionPage({ challengeId, initialTab, onBack, onOpenModelSettings }: SessionPageProps) {
  const {
    overview, activeWorkspace, refreshAll, notify, subscribeSession, syncEpoch, sseConnected, settings, modelConfigured,
  } = useApp()
  const challenge = overview?.state?.challenges.find(item => item.id === challengeId) || null
  const sessionId = challenge?.solverSessionId || null
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null)
  const [entries, setEntries] = useState<TimelineEntry[]>([])
  const [streaming, setStreaming] = useState('')
  const [sessionError, setSessionError] = useState('')
  const [sessionCode, setSessionCode] = useState('')
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState<RightTab>(initialTab || ((challenge?.sessionExists || challenge?.solverRunning) ? 'progress' : 'details'))
  const [rightOpen, setRightOpen] = usePersistentState('vanguard-right-open', true)
  const [rightWidth, setRightWidth] = usePersistentState('vanguard-right-width', 388)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [starting, setStarting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [verifyError, setVerifyError] = useState('')
  const [actionError, setActionError] = useState('')
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleting, setDeleting] = useState(false)

  const sessionIdRef = useRef<string | null>(sessionId)
  const snapshotRef = useRef<SessionSnapshot | null>(null)
  const lastSeqRef = useRef(0)
  const bufferingRef = useRef(false)
  const pendingEventsRef = useRef<SessionEventPayload[]>([])
  const fetchSeqRef = useRef(0)
  const fetchSessionRef = useRef<(silent?: boolean) => Promise<void>>(async () => {})
  const applyEventRef = useRef<(payload: SessionEventPayload) => void>(() => {})
  const scrollRef = useRef<HTMLDivElement>(null)
  const restoreDoneRef = useRef(false)
  const stickRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const attachInputRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)
  const dragRef = useRef({ active: false, startX: 0, startWidth: rightWidth })
  sessionIdRef.current = sessionId

  // ------------------------------------------------------------- session sync
  const applyEvent = useCallback((payload: SessionEventPayload) => {
    if (payload.sessionId !== sessionIdRef.current) return
    if (!snapshotRef.current) {
      void fetchSessionRef.current(true)
      return
    }
    const event = payload.event
    if (!event) return
    const type = event.type
    const data = (event.data || {}) as Record<string, any>
    const seq = Number(data.seq) || 0
    if (seq) {
      if (seq <= lastSeqRef.current) return
      if (lastSeqRef.current && seq > lastSeqRef.current + 1) {
        void fetchSessionRef.current(true)
        return
      }
      lastSeqRef.current = seq
    }
    if (type === 'llm/delta') {
      setStreaming(previous => previous + String(data.text || ''))
      return
    }
    const at = String(data.at || payload.at || '')
    if (type === 'user/message') {
      if (data.source?.kind && data.source.kind !== 'user') return
      const userText = Array.isArray(data.content)
        ? data.content.filter((part: any) => part?.type === 'text').map((part: any) => part.text).join('\n')
        : String(data.content || '')
      setEntries(previous => [...previous, { kind: 'user', seq, at, id: String(data.id || `user_${seq}`), text: userText, source: data.source }])
      return
    }
    if (type === 'assistant/message') {
      setEntries(previous => [...previous, {
        kind: 'assistant', seq, at, id: String(data.id || `asst_${seq}`), text: String(data.text || ''),
        step: data.step, toolCalls: data.toolCalls,
      }])
      setStreaming('')
      return
    }
    if (type === 'tool/call') {
      setEntries(previous => {
        if (previous.some(entry => entry.kind === 'tool' && entry.id === data.id)) return previous
        return [...previous, {
          kind: 'tool', seq, at, id: String(data.id || `call_${seq}`), name: String(data.name || ''),
          arguments: String(data.arguments || '{}'), step: data.step, status: 'running', startedAt: at,
        } as TimelineTool]
      })
      return
    }
    if (type === 'tool/result') {
      const isError = Boolean(data.isError)
      setEntries(previous => {
        const index = previous.findIndex(entry => entry.kind === 'tool' && entry.id === data.id)
        if (index < 0) {
          window.setTimeout(() => { void fetchSessionRef.current(true) }, 0)
          return previous
        }
        const next = [...previous]
        const tool = { ...(next[index] as TimelineTool) }
        tool.status = isError ? 'error' : 'done'
        tool.isError = isError
        tool.result = String(data.content || '')
        tool.durationMs = Number(data.durationMs) || undefined
        tool.finishedAt = at
        if (!isError && tool.name === 'write_file') {
          try {
            const args = JSON.parse(tool.arguments || '{}')
            if (args?.path) tool.fileChanges = [{ path: String(args.path), action: 'write' }]
          } catch { /* ignore */ }
        }
        next[index] = tool
        return next
      })
      return
    }
    if (type === 'turn/end') {
      setEntries(previous => [...previous, { kind: 'turn-end', seq, at, reason: data.reason || null }])
      setStreaming('')
      setSnapshot(previous => {
        if (!previous) return previous
        const next = { ...previous, running: false, status: 'idle', eventSeq: seq }
        if (data.counters) next.usage = { ...previous.usage, ...data.counters, running: false }
        snapshotRef.current = next
        return next
      })
      window.setTimeout(() => { void fetchSessionRef.current(true) }, 300)
    }
  }, [])
  applyEventRef.current = applyEvent

  const fetchSession = useCallback(async (silent = false) => {
    const sid = sessionIdRef.current
    if (!sid) return
    const request = ++fetchSeqRef.current
    bufferingRef.current = true
    pendingEventsRef.current = []
    if (!silent || !snapshotRef.current) setLoading(true)
    try {
      const result = await api.session(sid)
      if (request !== fetchSeqRef.current) return
      lastSeqRef.current = result.eventSeq || 0
      let normalized = result
      if ((!result.timeline || result.timeline.length === 0) && result.messages?.length) {
        normalized = { ...result, timeline: fallbackEntriesFromMessages(result) }
      }
      snapshotRef.current = normalized
      setSnapshot(normalized)
      setEntries(normalized.timeline || [])
      setStreaming(normalized.streaming || '')
      setSessionError('')
      setSessionCode('')
      setActionError('')
    } catch (error) {
      if (request !== fetchSeqRef.current) return
      if (error instanceof ApiError && error.code === 'session_not_started') {
        snapshotRef.current = null
        setSnapshot(null)
        setEntries([])
        setStreaming('')
        setSessionError('')
        setSessionCode('session_not_started')
      } else {
        setSessionError(errorMessage(error))
        if (!snapshotRef.current) setSessionCode('session_unavailable')
      }
    } finally {
      if (request === fetchSeqRef.current) {
        setLoading(false)
        bufferingRef.current = false
        const pending = pendingEventsRef.current
        pendingEventsRef.current = []
        for (const event of pending) applyEventRef.current(event)
      }
    }
  }, [])
  fetchSessionRef.current = fetchSession

  useEffect(() => {
    const unsubscribe = subscribeSession(payload => {
      if (payload.sessionId !== sessionIdRef.current) return
      if (bufferingRef.current) {
        pendingEventsRef.current.push(payload)
        return
      }
      applyEventRef.current(payload)
    })
    return unsubscribe
  }, [subscribeSession])

  useEffect(() => {
    setSessionError('')
    if (!sessionId) {
      setLoading(false)
      setSessionCode('session_not_started')
      return
    }
    if (!challenge?.sessionExists) {
      if (!snapshotRef.current) {
        setLoading(false)
        setSessionCode('session_not_started')
      }
      return
    }
    void fetchSession()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, challenge?.sessionExists, syncEpoch, fetchSession])

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab)
      setRightOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab])

  // Keep the textarea height in sync with multi-line input.
  useEffect(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(180, Math.max(24, element.scrollHeight))}px`
  }, [text])

  // --------------------------------------------------------------- scroll
  const scrollKey = `vanguard-scroll:${challengeId}`
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const onScroll = () => {
      stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 110
      try { sessionStorage.setItem(scrollKey, String(element.scrollTop)) } catch { /* ignore */ }
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      element.removeEventListener('scroll', onScroll)
      try { sessionStorage.setItem(scrollKey, String(element.scrollTop)) } catch { /* ignore */ }
    }
  }, [scrollKey])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element) return
    if (!restoreDoneRef.current) {
      if (loading) return
      if (!snapshot && (sessionCode === 'session_not_started' || sessionError)) {
        restoreDoneRef.current = true
        return
      }
      if (!snapshot) return
      let saved = 0
      try { saved = Number(sessionStorage.getItem(scrollKey) || 0) } catch { saved = 0 }
      element.scrollTop = Number.isFinite(saved) && saved > 0 ? saved : element.scrollHeight
      restoreDoneRef.current = true
      stickRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 110
      return
    }
    if (stickRef.current) element.scrollTop = element.scrollHeight
  }, [entries.length, streaming, loading, snapshot, sessionCode, sessionError, scrollKey])

  const running = Boolean(challenge?.solverRunning)
  const status = challenge ? deriveStatus(challenge) : 'staged'
  const usage = snapshot?.usage || challenge?.usage || emptyUsage()
  const timerUsage = { ...usage, running }
  const liveDuration = useLiveDuration(timerUsage)
  const currentModel = snapshot?.model || challenge?.currentModel || null
  const refreshKey = entries.filter(entry => entry.kind === 'turn-end').length
  const canContinue = Boolean(challenge && !challenge.archived && challenge.sessionExists && ['paused', 'error'].includes(status))
  const canStartNew = Boolean(challenge && !challenge.archived && !challenge.sessionExists && ['staged', 'error', 'paused'].includes(status) && !starting)
  const hasSession = Boolean(snapshot || challenge?.sessionExists)
  const canSend = Boolean(hasSession && challenge && !challenge.archived && !starting && !sending)

  const modelOptions = useMemo(() => {
    if (!settings) return [] as Array<{ provider: string; providerName: string; models: Array<{ id: string; name: string }> }>
    return settings.providers.map(provider => ({
      provider: provider.id, providerName: provider.name,
      models: provider.models.map(model => ({ id: model.id, name: model.name })),
    }))
  }, [settings])
  const currentModelValue = currentModel ? `${currentModel.provider}::${currentModel.model}` : ''
  const hasCurrentModelOption = modelOptions.some(group => group.provider === currentModel?.provider && group.models.some(model => model.id === currentModel?.model))

  // --------------------------------------------------------------- actions
  async function startTask() {
    if (!challenge || starting) return
    if (challenge.archived) {
      notify('warning', '题目已归档，请先取消归档再开始任务')
      return
    }
    if (!modelConfigured) {
      notify('warning', '还没有配置可用的模型 API Key，请先在模型设置中完成配置。')
      onOpenModelSettings()
      return
    }
    setStarting(true)
    setActionError('')
    try {
      await api.post('/host/challenge/start', { challengeId: challenge.id })
      await refreshAll({ quiet: true })
      for (let attempt = 0; attempt < 12; attempt += 1) {
        await delay(300)
        await fetchSession(true)
        if (snapshotRef.current) break
      }
      notify(snapshotRef.current ? 'success' : 'info', snapshotRef.current ? '任务已开始' : '任务已提交，正在建立独立会话')
    } catch (error) {
      notify('error', errorMessage(error))
      await refreshAll({ quiet: true }).catch(() => {})
    } finally {
      setStarting(false)
    }
  }

  async function stopTask(mode: 'pause' | 'stop') {
    if (!challenge || stopping) return
    setStopping(true)
    setActionError('')
    try {
      await api.post('/host/challenge/stop', { challengeId: challenge.id, mode })
      await refreshAll({ quiet: true })
      window.setTimeout(() => { void fetchSession(true) }, 500)
      notify('success', mode === 'stop' ? '任务已停止，排队消息已清空' : '已暂停任务；当前会话和上下文会保留')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setStopping(false)
    }
  }

  async function sendMessage() {
    const value = text.trim()
    if (!value || sending) return
    if (!hasSession) {
      notify('info', '请先开始任务，再发送消息。')
      return
    }
    if (!sessionId) return
    setSending(true)
    setActionError('')
    setText('')
    try {
      await api.post('/host/session/send', { sessionId, text: value })
      if (challenge?.solverRunning) notify('info', '消息已发送，会在当前步骤结束后交给 Agent。')
      if (!sseConnected) window.setTimeout(() => { void fetchSession(true) }, 550)
    } catch (error) {
      setText(value)
      setActionError(errorMessage(error))
      notify('error', errorMessage(error))
      if (error instanceof ApiError && error.code === 'session_not_started') await refreshAll({ quiet: true }).catch(() => {})
    } finally {
      setSending(false)
      textareaRef.current?.focus()
    }
  }

  async function changeModel(value: string) {
    if (!snapshot || !sessionId || modelBusy) return
    const [provider, ...rest] = value.split('::')
    const model = rest.join('::')
    if (!provider || !model) return
    setModelBusy(true)
    try {
      await api.post('/host/session/model', { sessionId, provider, model })
      setSnapshot(previous => previous ? { ...previous, model: { provider, model } } : previous)
      await refreshAll({ quiet: true })
      notify('success', `当前会话已切换模型：${model}`)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setModelBusy(false)
    }
  }

  async function addAttachments(files: File[]) {
    if (!challenge || !files.length || attaching) return
    const total = files.reduce((sum, file) => sum + file.size, 0)
    if (total > MAX_ATTACHMENT_BYTES) {
      notify('error', `附件总大小超过 200 MB 上限（${(total / 1024 / 1024).toFixed(1)} MB）`)
      return
    }
    setAttaching(true)
    try {
      const attachments = []
      for (const file of files) attachments.push({ name: file.name, dataBase64: await readFileBase64(file) })
      await api.post('/host/challenge/update', { challengeId: challenge.id, addAttachments: attachments }, 320000)
      await refreshAll({ quiet: true })
      notify('success', `已追加 ${files.length} 个附件。如需让 Agent 立即查看，请在输入框里说明。`)
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setAttaching(false)
      if (attachInputRef.current) attachInputRef.current.value = ''
    }
  }

  async function exportWriteup() {
    if (!challenge) return
    try {
      const result = await api.exportWp(challenge.id)
      downloadTextFile(result.filename, result.content)
      notify('success', '题解文档已导出')
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  async function openDirectory() {
    if (!challenge) return
    try { await openChallengeDirectory(challenge.id) } catch (error) { notify('error', errorMessage(error)) }
  }

  async function archiveChallenge(archived: boolean) {
    if (!challenge) return
    try {
      await api.post('/host/challenge/archive', { challengeId: challenge.id, archived })
      await refreshAll({ quiet: true })
      notify('success', archived ? '题目已归档' : '题目已取消归档')
      if (archived) onBack()
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  async function confirmDelete() {
    if (!challenge || deleting) return
    if (challenge.solverRunning) {
      setDeleteError('该题任务正在运行。请先暂停或停止任务，再删除题目。')
      return
    }
    setDeleting(true)
    setDeleteError('')
    try {
      await api.post('/host/challenge/delete', { challengeId: challenge.id, confirm: true })
      await refreshAll({ quiet: true })
      notify('success', '题目及其工作目录已删除')
      setDeleteOpen(false)
      onBack()
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  async function verify(verdict: 'correct' | 'incorrect') {
    if (!challenge || verifying) return
    setVerifying(true)
    setVerifyError('')
    try {
      await api.verifyFlag(challenge.id, verdict)
      await refreshAll({ quiet: true })
      notify('success', verdict === 'correct' ? '已确认结果，题目标记为已完成' : '已标记候选结果不正确，Agent 将继续检查')
      window.setTimeout(() => { void fetchSession(true) }, 300)
    } catch (error) {
      setVerifyError(errorMessage(error))
    } finally {
      setVerifying(false)
    }
  }

  // ---------------------------------------------------------- right panel resize
  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!dragRef.current.active) return
      const next = Math.min(620, Math.max(320, dragRef.current.startWidth - (event.clientX - dragRef.current.startX)))
      setRightWidth(next)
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
  }, [setRightWidth])

  function startRightResize(event: React.MouseEvent) {
    dragRef.current = { active: true, startX: event.clientX, startWidth: rightWidth }
    document.body.classList.add('resizing')
  }

  if (!challenge) {
    return (
      <div className="session-missing">
        <EmptyState
          icon={<AlertCircle size={28} />}
          title="找不到这道题目"
          description="它可能已经被删除，或者当前打开的是另一个工作空间。"
          actions={<Button variant="primary" icon={<ArrowLeft size={15} />} onClick={onBack}>返回工作空间</Button>}
        />
      </div>
    )
  }

  const moreItems = [
    { label: '编辑题目', icon: <Pencil size={14} />, onSelect: () => setEditOpen(true) },
    { label: '打开本地目录', icon: <FolderOpen size={14} />, onSelect: () => { void openDirectory() } },
    { label: '导出题解', icon: <Download size={14} />, onSelect: () => { void exportWriteup() } },
    {
      label: challenge.archived ? '取消归档' : '归档题目',
      icon: challenge.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />,
      disabled: Boolean(challenge.solverRunning) && !challenge.archived,
      hint: challenge.solverRunning ? '任务运行中，先暂停或停止后再归档' : undefined,
      separatorBefore: true,
      onSelect: () => { void archiveChallenge(!challenge.archived) },
    },
    { label: '删除题目', icon: <Trash2 size={14} />, danger: true, onSelect: () => { setDeleteError(''); setDeleteOpen(true) } },
  ]

  const statusText = statusTextForSummary({
    status: challenge.status, solverRunning: challenge.solverRunning, awaitingAttention: challenge.awaitingAttention,
  })
  const startDisabledReason = challenge.archived ? '题目已归档' : starting ? '正在启动' : ''
  const startingSession = starting || (challenge.sessionExists && !snapshot && loading)
  const sessionUnavailable = !snapshot && !challenge.sessionExists && !startingSession
  const composerDisabled = Boolean(challenge.archived) || !hasSession || starting
  const statusHint = challenge.archived
    ? '题目已归档。取消归档后可以继续对话。'
    : running
      ? `Agent 正在工作${status === 'running' ? '，当前步骤实时可见' : ''}。可以补充信息、暂停或停止任务。`
      : status === 'waiting'
        ? challenge.status === 'waiting_remote' ? 'Agent 正在等待远程环境地址。可以直接在输入框里提供，保存后会自动继续。' : 'Agent 正在等待你的补充或确认。'
        : status === 'paused'
          ? '任务已暂停，会话上下文已保留。点击「继续任务」或直接发送补充信息。'
          : status === 'error'
            ? '上一次运行出现异常。修复后点击「继续任务」。'
            : status === 'candidate'
              ? '发现候选结果，等待你在「题解」页确认。'
              : status === 'solved'
                ? '题目已完成。你仍可以继续向 Agent 提问或整理题解。'
                : status === 'queued'
                  ? '正在等待可用的并发槽位。'
                  : hasSession ? '会话已就绪，可以发送消息。' : '还没有开始任务。'

  const displayTimeline = entries.length ? entries : (snapshot ? fallbackEntriesFromMessages(snapshot) : [])

  return (
    <div className="session-page">
      <header className="session-header">
        <div className="session-header-left">
          <IconButton label="返回工作空间" onClick={onBack}><ArrowLeft size={17} /></IconButton>
          <nav className="session-breadcrumb" aria-label="面包屑">
            <button type="button" className="crumb-workspace" onClick={onBack} title="返回工作空间">
              {activeWorkspace?.name || '工作空间'}
            </button>
            <span className="crumb-sep">/</span>
            <span className="crumb-category">{challenge.category}</span>
            <span className="crumb-sep">/</span>
            <strong className="crumb-title" title={challenge.title}>{challenge.title}</strong>
          </nav>
        </div>
        <div className="session-header-right">
          <span className="header-chip status-chip"><StatusBadge challenge={challenge} /></span>
          <span className="header-chip model-chip" title={currentModel ? `${currentModel.provider} / ${currentModel.model}` : '尚未选择模型'}>
            <Cpu size={13} /><span>{currentModel?.model || '未启动模型'}</span>
          </span>
          <span className="header-chip time-chip" title="活跃解题时长"><Clock3 size={13} /><span>{formatClock(liveDuration)}</span></span>
          <DropdownMenu items={moreItems} ariaLabel="题目更多操作" />
          <IconButton label={rightOpen ? '收起右侧信息栏' : '展开右侧信息栏'} onClick={() => setRightOpen(value => !value)}>
            {rightOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
          </IconButton>
        </div>
      </header>

      <div className="session-body">
        <section className="chat-column">
          {!sseConnected ? (
            <div className="live-banner"><WifiOff size={14} /><span>实时连接中断，正在自动重连；会话仍可运行，恢复后会补齐遗漏的事件。</span></div>
          ) : null}
          <div className="session-context-strip">
            <span className={`context-dot tone-${status}`} />
            <span>{challenge.archived ? '题目已归档' : startingSession ? '正在启动独立会话…' : hasSession ? '独立 Agent 会话' : '会话尚未开始'}</span>
            {challenge.sessionExists && entries.length ? <span className="context-count">{entries.filter(entry => entry.kind === 'tool').length} 次工具调用</span> : null}
            {challenge.remoteText && challenge.solverRunning ? <span className="context-remote"><FolderOpen size={12} />远程环境已提供</span> : null}
          </div>

          {sessionError ? (
            <Alert kind="error" action={<Button size="sm" variant="secondary" icon={<RefreshCw size={13} />} onClick={() => { void fetchSession() }}>重试</Button>}>
              会话同步失败：{sessionError}
            </Alert>
          ) : null}
          {actionError ? <Alert kind="error">{actionError}</Alert> : null}
          {challenge.archived ? <Alert kind="warning">这道题已归档。取消归档后可以继续对话和运行任务。</Alert> : null}

          <div className="session-scroll" ref={scrollRef}>
            {!hasSession && !startingSession && sessionUnavailable ? (
              <div className="session-start-card">
                <div className="session-start-icon"><Play size={26} /></div>
                <h2>{status === 'queued' ? '正在等待可用槽位' : challenge.archived ? '题目已归档' : '开始这道题的独立会话'}</h2>
                <p>
                  {status === 'queued'
                    ? '当前并发槽位已满，任务会在槽位释放后自动开始。'
                    : challenge.archived
                      ? '取消归档后，可以重新开始或继续本任务的 Agent 会话。'
                      : '开始后会在该题自己的工作目录中运行 Agent。对话、工具调用、工作进展和产出文件都会保存在这道题下。'}
                </p>
                {!challenge.archived ? (
                  <Button
                    variant="primary"
                    size="lg"
                    icon={<Play size={16} />}
                    loading={starting}
                    disabled={Boolean(startDisabledReason) || status === 'queued'}
                    onClick={() => { void startTask() }}
                  >
                    {starting ? '正在启动…' : status === 'queued' ? '排队中' : '开始任务'}
                  </Button>
                ) : null}
                {!modelConfigured ? <span className="session-start-note">开始前需要配置模型 API Key。</span> : null}
              </div>
            ) : !snapshot && (startingSession || loading) ? (
              <div className="session-loading"><Spinner size={20} /><span>正在建立独立会话…</span></div>
            ) : (
              <SessionTimeline entries={displayTimeline} streaming={streaming} running={running} />
            )}
          </div>

          <div className={`composer ${composerDisabled ? 'disabled' : ''}`}>
            <div className="composer-status">
              <span className="composer-status-left">
                {running ? <Spinner size={12} /> : status === 'waiting' ? <AlertCircle size={13} /> : status === 'error' ? <AlertCircle size={13} /> : null}
                <span>{startingSession ? '正在启动会话…' : statusHint}</span>
              </span>
              {hasSession ? <span className="composer-shortcut" title="Enter 发送，Shift + Enter 换行">Enter 发送 · Shift+Enter 换行</span> : null}
            </div>
            <div className="composer-input-wrap">
              <textarea
                ref={textareaRef}
                className="composer-input"
                value={text}
                onChange={event => setText(event.target.value)}
                onCompositionStart={() => { composingRef.current = true }}
                onCompositionEnd={() => { composingRef.current = false }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && !event.shiftKey && !composingRef.current && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    void sendMessage()
                  }
                }}
                placeholder={!hasSession
                  ? '先开始任务，再与 Agent 对话…'
                  : challenge.archived
                    ? '题目已归档，取消归档后可继续对话…'
                    : challenge.status === 'waiting_remote'
                      ? '填写远程环境地址或连接说明，发送后会交给 Agent…'
                      : status === 'waiting'
                        ? '补充信息，或回答 Agent 的问题…'
                        : '补充信息或发送消息…'}
                rows={1}
                disabled={composerDisabled || sending}
                aria-label="发送消息"
              />
              <div className="composer-toolbar">
                <div className="composer-tools-left">
                  <input
                    ref={attachInputRef}
                    type="file"
                    multiple
                    hidden
                    onChange={event => {
                      const files = Array.from(event.target.files || [])
                      if (files.length) void addAttachments(files)
                    }}
                  />
                  <IconButton label="追加附件到题目" size="sm" disabled={attaching || challenge.archived} onClick={() => attachInputRef.current?.click()}>
                    {attaching ? <Spinner size={14} /> : <Paperclip size={15} />}
                  </IconButton>
                  <Button variant="ghost" size="sm" icon={<Pencil size={14} />} disabled={challenge.archived} onClick={() => setEditOpen(true)}>补充信息</Button>
                  <span className="composer-model-select" title={!snapshot ? '开始任务后可以切换当前会话的模型' : '切换当前会话的模型'}>
                    <Cpu size={13} />
                    <Select
                      value={currentModelValue}
                      disabled={!snapshot || modelBusy}
                      onChange={event => { void changeModel(event.target.value) }}
                      aria-label="切换模型"
                    >
                      {!currentModel ? <option value="">选择模型</option> : null}
                      {currentModel && !hasCurrentModelOption ? <option value={currentModelValue}>{currentModel.model}</option> : null}
                      {modelOptions.map(group => (
                        <optgroup label={group.providerName} key={group.provider}>
                          {group.models.map(model => <option key={`${group.provider}::${model.id}`} value={`${group.provider}::${model.id}`}>{model.name}</option>)}
                        </optgroup>
                      ))}
                    </Select>
                  </span>
                </div>
                <div className="composer-tools-right">
                  {running ? (
                    <>
                      <Button variant="ghost" size="sm" icon={<Pause size={14} />} loading={stopping} disabled={stopping} onClick={() => { void stopTask('pause') }} title="暂停当前任务，保留会话和排队消息">暂停</Button>
                      <IconButton label="停止任务并清空排队消息" size="sm" disabled={stopping} onClick={() => { void stopTask('stop') }}><Square size={13} /></IconButton>
                    </>
                  ) : null}
                  {!running && canContinue ? (
                    <Button variant="secondary" size="sm" icon={<Play size={14} />} loading={starting} disabled={starting} onClick={() => { void startTask() }}>继续任务</Button>
                  ) : null}
                  {!running && canStartNew ? (
                    <Button variant="primary" size="sm" icon={<Play size={14} />} loading={starting} disabled={starting || status === 'queued'} onClick={() => { void startTask() }}>
                      {status === 'queued' ? '排队中' : '开始任务'}
                    </Button>
                  ) : null}
                  <button
                    type="button"
                    className="send-btn"
                    aria-label="发送消息"
                    title="发送消息（Enter）"
                    disabled={!canSend || !text.trim()}
                    onClick={() => { void sendMessage() }}
                  >
                    {sending ? <Spinner size={15} /> : <ArrowUp size={17} />}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {rightOpen ? (
          <>
            <div className="right-resizer" onMouseDown={startRightResize} title="拖动调整右侧信息栏宽度" />
            <aside className="session-right" style={{ width: rightWidth }} aria-label="题目信息面板">
              <SessionPanels
                tab={tab}
                onTab={setTab}
                onCollapse={() => setRightOpen(false)}
                challenge={challenge}
                snapshot={snapshot}
                timeline={displayTimeline}
                workspaceUsage={overview?.usage}
                refreshKey={refreshKey}
                verifying={verifying}
                verifyingError={verifyError}
                onVerify={verdict => { void verify(verdict) }}
                onEdit={() => setEditOpen(true)}
                onOpenDirectory={() => { void openDirectory() }}
              />
            </aside>
          </>
        ) : (
          <aside className="right-rail" aria-label="收起的信息面板">
            <button type="button" className="rail-expand" aria-label="展开右侧信息栏" title="展开右侧信息栏" onClick={() => setRightOpen(true)}>
              <PanelRightOpen size={16} />
            </button>
            {RIGHT_TABS.map(item => (
              <button
                type="button"
                key={item.id}
                className="rail-tab"
                title={item.label}
                aria-label={item.label}
                onClick={() => { setTab(item.id); setRightOpen(true) }}
              >
                {item.icon}
              </button>
            ))}
          </aside>
        )}
      </div>

      {editOpen ? <EditChallengeModal challenge={challenge} onClose={() => setEditOpen(false)} /> : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={`删除题目「${challenge.title}」`}
          confirmLabel="删除题目"
          danger
          busy={deleting}
          onCancel={() => { if (!deleting) { setDeleteOpen(false); setDeleteError('') } }}
          onConfirm={confirmDelete}
        >
          <div className="form-stack">
            <p>删除题目会移除题目记录、对应的独立会话，以及整个题目工作目录（包括附件、分析文件、解题脚本和题解）。此操作不可撤销。</p>
            {challenge.solverRunning ? <Alert kind="warning">该题任务正在运行。请先暂停或停止任务，再删除题目。</Alert> : null}
            {deleteError ? <Alert kind="error">{deleteError}</Alert> : null}
          </div>
        </ConfirmDialog>
      ) : null}
    </div>
  )
}
