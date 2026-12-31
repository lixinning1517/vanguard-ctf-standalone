import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, errorMessage } from '../api'
import type {
  HealthInfo, ModelSettings, Overview, SandboxStatus, SessionEventPayload, Theme, ToastMessage, Workspace, WorkspaceCreateInput,
  WorkspacesResponse,
} from '../types'

type SessionListener = (event: SessionEventPayload) => void

interface AppContextValue {
  workspaces: Workspace[]
  activeId: string | null
  activeWorkspace: Workspace | null
  overview: Overview | null
  overviewLoading: boolean
  initialLoading: boolean
  refreshing: boolean
  fatalError: string
  recoveryWarning: string
  health: HealthInfo | null
  sandboxStatus: SandboxStatus | null
  sandboxBusy: 'enable' | 'import' | null
  wslInstallStarted: boolean
  settings: ModelSettings | null
  settingsError: string
  modelConfigured: boolean
  sseConnected: boolean
  syncEpoch: number
  theme: Theme
  setTheme: (theme: Theme) => void
  toasts: ToastMessage[]
  notify: (kind: ToastMessage['kind'], text: string, durationMs?: number) => void
  dismissToast: (id: number) => void
  refreshAll: (options?: { initial?: boolean; quiet?: boolean }) => Promise<void>
  refreshSettings: () => Promise<void>
  refreshSandboxStatus: () => Promise<SandboxStatus | null>
  enableWslSupport: () => Promise<void>
  importBundledSandbox: () => Promise<void>
  activateWorkspace: (id: string) => Promise<void>
  createWorkspace: (input: WorkspaceCreateInput) => Promise<Workspace>
  subscribeSession: (listener: SessionListener) => () => void
}

const AppContext = createContext<AppContextValue | null>(null)

export function initialTheme(): Theme {
  const stored = window.localStorage.getItem('vanguard-theme')
  return stored === 'dark' ? 'dark' : 'light'
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [overview, setOverview] = useState<Overview | null>(null)
  const [overviewLoading, setOverviewLoading] = useState(false)
  const [initialLoading, setInitialLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [fatalError, setFatalError] = useState('')
  const [recoveryWarning, setRecoveryWarning] = useState('')
  const [health, setHealth] = useState<HealthInfo | null>(null)
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null)
  const [sandboxBusy, setSandboxBusy] = useState<'enable' | 'import' | null>(null)
  const [wslInstallStarted, setWslInstallStarted] = useState(false)
  const [settings, setSettings] = useState<ModelSettings | null>(null)
  const [settingsError, setSettingsError] = useState('')
  const [sseConnected, setSseConnected] = useState(false)
  const [syncEpoch, setSyncEpoch] = useState(0)
  const [theme, setThemeState] = useState<Theme>(initialTheme)
  const [toasts, setToasts] = useState<ToastMessage[]>([])
  const activeIdRef = useRef<string | null>(null)
  const refreshSeqRef = useRef(0)
  const refreshTimerRef = useRef<number | null>(null)
  const toastIdRef = useRef(1)
  const sessionListenersRef = useRef(new Set<SessionListener>())
  const refreshAllRef = useRef<(options?: { initial?: boolean; quiet?: boolean }) => Promise<void>>(async () => {})

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('vanguard-theme', theme)
  }, [theme])

  const setTheme = useCallback((next: Theme) => setThemeState(next), [])

  const dismissToast = useCallback((id: number) => {
    setToasts(list => list.filter(toast => toast.id !== id))
  }, [])

  const notify = useCallback((kind: ToastMessage['kind'], text: string, durationMs = 5200) => {
    const id = toastIdRef.current++
    setToasts(list => [...list.slice(-4), { id, kind, text }])
    window.setTimeout(() => setToasts(list => list.filter(toast => toast.id !== id)), durationMs)
  }, [])

  const refreshSettings = useCallback(async () => {
    try {
      const result = await api.settings()
      setSettings(result.model)
      setSettingsError('')
    } catch (error) {
      setSettingsError(errorMessage(error))
    }
  }, [])

  const refreshSandboxStatus = useCallback(async () => {
    try {
      const next = await api.sandboxStatus()
      setSandboxStatus(next)
      if (next?.wsl?.available) setWslInstallStarted(false)
      return next
    } catch {
      // The host may still be starting; keep the last known status.
      return null
    }
  }, [])

  const enableWslSupport = useCallback(async () => {
    if (sandboxBusy) return
    setSandboxBusy('enable')
    try {
      const result = await api.enableWsl2Support()
      setWslInstallStarted(true)
      notify('success', result.message || '已发起 WSL2 安装/启用，请在 UAC 提示中确认；完成后重启电脑。')
      await refreshSandboxStatus()
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSandboxBusy(null)
    }
  }, [sandboxBusy, notify, refreshSandboxStatus])

  const importBundledSandbox = useCallback(async () => {
    if (sandboxBusy) return
    setSandboxBusy('import')
    try {
      const result = await api.importBundledSandbox()
      notify(result.started ? 'info' : 'success', result.message || (result.alreadyImported ? '已检测到离线 WSL2 沙盒并切换。' : '离线 WSL2 沙盒已就绪。'))
      await refreshSandboxStatus()
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setSandboxBusy(null)
    }
  }, [sandboxBusy, notify, refreshSandboxStatus])

  const refreshAll = useCallback(async (options: { initial?: boolean; quiet?: boolean } = {}) => {
    const seq = ++refreshSeqRef.current
    if (options.initial) setInitialLoading(true)
    if (!options.quiet) setRefreshing(true)
    setOverviewLoading(true)
    try {
      const [workspaceData, overviewData] = await Promise.all([
        api.workspaces(),
        api.overview().catch(error => ({ ok: false, initialized: false, activeWorkspace: null, state: null, error: errorMessage(error) } as Overview)),
      ])
      if (seq !== refreshSeqRef.current) return
      const nextActiveId = overviewData.activeWorkspace?.id || workspaceData.activeId || null
      setWorkspaces(workspaceData.workspaces || [])
      setRecoveryWarning(workspaceData.recoveryWarning || '')
      setOverview(overviewData)
      setActiveId(nextActiveId)
      activeIdRef.current = nextActiveId
      if (overviewData.error) setFatalError(overviewData.error)
      else setFatalError('')
    } catch (error) {
      if (seq !== refreshSeqRef.current) return
      const message = errorMessage(error)
      setFatalError(message)
    } finally {
      if (seq === refreshSeqRef.current) {
        setOverviewLoading(false)
        setRefreshing(false)
        setInitialLoading(false)
      }
    }
  }, [])
  refreshAllRef.current = refreshAll

  const scheduleRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) return
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null
      void refreshAllRef.current({ quiet: true })
    }, 260)
  }, [])

  const subscribeSession = useCallback((listener: SessionListener) => {
    sessionListenersRef.current.add(listener)
    return () => { sessionListenersRef.current.delete(listener) }
  }, [])

  const activateWorkspace = useCallback(async (id: string) => {
    if (id === activeIdRef.current) return
    await api.post('/host/workspaces/activate', { id })
    await refreshAllRef.current({ quiet: true })
  }, [])

  const createWorkspace = useCallback(async (input: WorkspaceCreateInput) => {
    const result = await api.post<{ ok: boolean; workspace: Workspace }>('/host/workspaces/create', input)
    await refreshAllRef.current({ quiet: true })
    return result.workspace
  }, [])

  useEffect(() => {
    void refreshAllRef.current({ initial: true })
    void refreshSettings()
    void refreshSandboxStatus()
    api.health().then(setHealth).catch(() => {})
  }, [refreshAll, refreshSettings, refreshSandboxStatus])

  const sandboxImporting = Boolean(sandboxStatus?.import?.inProgress)
  const sandboxPreparing = Boolean(
    sandboxStatus?.isWindows
    && sandboxStatus.setupRecommended
    && ['local', 'blocked'].includes(sandboxStatus.mode)
    && sandboxStatus.wsl?.available
    && sandboxStatus.bundledRootfs?.exists
    && !sandboxStatus.distroExists
    && !sandboxStatus.import?.inProgress
    && sandboxStatus.import?.ok !== false
    && !sandboxStatus.import?.finishedAt
  )
  useEffect(() => {
    if (!sandboxImporting && !sandboxPreparing) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshSandboxStatus()
    }, sandboxImporting ? 2000 : 4000)
    return () => window.clearInterval(timer)
  }, [sandboxImporting, sandboxPreparing, refreshSandboxStatus])

  // SSE: state notifications trigger a debounced overview fetch; session events are incremental.
  useEffect(() => {
    let disposed = false
    let source: EventSource | null = null
    let reconnectTimer: number | null = null
    const connect = () => {
      if (disposed) return
      source?.close()
      source = new window.vanguardHttp.Events('/host/events')
      source.addEventListener('ready', () => {
        setSseConnected(true)
        setSyncEpoch(value => value + 1)
        scheduleRefresh()
      })
      source.addEventListener('state', () => {
        scheduleRefresh()
      })
      source.addEventListener('session', event => {
        try {
          const payload = JSON.parse((event as MessageEvent).data) as SessionEventPayload
          const owner = payload.appWorkspaceId
          if (owner && activeIdRef.current && owner !== activeIdRef.current) return
          for (const listener of [...sessionListenersRef.current]) listener(payload)
          if (payload.event?.type && payload.event.type !== 'llm/delta') scheduleRefresh()
        } catch { /* malformed frame */ }
      })
      source.onopen = () => {
        setSseConnected(true)
      }
      source.onerror = () => {
        setSseConnected(false)
        if (source?.readyState === EventSource.CLOSED && !disposed) {
          source.close()
          reconnectTimer = window.setTimeout(connect, 2500)
        }
      }
    }
    connect()
    return () => {
      disposed = true
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer)
      source?.close()
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
    }
  }, [scheduleRefresh])

  // Polling remains as a fallback when SSE is unavailable and as a low-frequency safety net.
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshAllRef.current({ quiet: true })
    }, sseConnected ? 30000 : 6000)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') scheduleRefresh()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [sseConnected, scheduleRefresh])

  const activeWorkspace = useMemo(() => {
    if (overview?.activeWorkspace) return overview.activeWorkspace
    return workspaces.find(workspace => workspace.id === activeId) || null
  }, [overview?.activeWorkspace, workspaces, activeId])

  const modelConfigured = useMemo(() => {
    if (overview?.model) return overview.model.configured
    if (!settings) return false
    const provider = settings.providers.find(item => item.id === settings.default.provider)
    return Boolean(provider?.hasKey)
  }, [overview?.model, settings])

  const value = useMemo<AppContextValue>(() => ({
    workspaces,
    activeId,
    activeWorkspace,
    overview,
    overviewLoading,
    initialLoading,
    refreshing,
    fatalError,
    recoveryWarning,
    health,
    sandboxStatus,
    sandboxBusy,
    wslInstallStarted,
    settings,
    settingsError,
    modelConfigured,
    sseConnected,
    syncEpoch,
    theme,
    setTheme,
    toasts,
    notify,
    dismissToast,
    refreshAll,
    refreshSettings,
    refreshSandboxStatus,
    enableWslSupport,
    importBundledSandbox,
    activateWorkspace,
    createWorkspace,
    subscribeSession,
  }), [
    workspaces, activeId, activeWorkspace, overview, overviewLoading, initialLoading, refreshing, fatalError,
    recoveryWarning, health, sandboxStatus, sandboxBusy, wslInstallStarted, settings, settingsError, modelConfigured, sseConnected, syncEpoch, theme, setTheme,
    toasts, notify, dismissToast, refreshAll, refreshSettings, refreshSandboxStatus, enableWslSupport, importBundledSandbox, activateWorkspace, createWorkspace, subscribeSession,
  ])
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext)
  if (!context) throw new Error('useApp must be used inside AppProvider')
  return context
}
