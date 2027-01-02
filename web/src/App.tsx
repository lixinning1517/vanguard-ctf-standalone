import { VanguardMark } from './components/Brand'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { errorMessage } from './api'
import { openLegacyWorkbench } from './desktop'
import { useApp } from './store/AppStore'
import type { Challenge, RightTab, Workspace } from './types'
import { Sidebar } from './components/Sidebar'
import { Overview } from './components/Overview'
import { SessionPage } from './components/SessionPage'
import { Welcome } from './components/Welcome'
import { ChallengeComposerModal, EditChallengeModal } from './components/ChallengeModals'
import { AppSettingsModal, ModelSettingsModal } from './components/SettingsModals'
import { WorkspaceCreateModal, WorkspaceSettingsModal } from './components/WorkspaceModals'
import { Alert, Spinner, ToastViewport } from './components/ui'
import { LocalExecutionBanner } from './components/LocalExecutionBanner'

type Route =
  | { view: 'workspace' }
  | { view: 'challenge'; challengeId: string; tab?: RightTab }

const TAB_IDS: RightTab[] = ['details', 'progress', 'files', 'results', 'usage']

function parseRoute(): Route {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [pathPart, queryPart] = raw.split('?')
  const match = /^challenge\/([^/]+)/.exec(pathPart || '')
  if (!match) return { view: 'workspace' }
  let challengeId = match[1]
  try { challengeId = decodeURIComponent(match[1]) } catch { /* keep raw */ }
  const params = new URLSearchParams(queryPart || '')
  const tab = params.get('tab') as RightTab | null
  return { view: 'challenge', challengeId, tab: tab && TAB_IDS.includes(tab) ? tab : undefined }
}

function routeHash(challengeId: string, tab?: RightTab): string {
  return `#/challenge/${encodeURIComponent(challengeId)}${tab ? `?tab=${tab}` : ''}`
}

export default function App() {
  const {
    activeId, activeWorkspace, workspaces, overview, initialLoading, fatalError, recoveryWarning, notify, toasts, dismissToast,
  } = useApp()
  const [route, setRoute] = useState<Route>(parseRoute)
  const [workspaceModal, setWorkspaceModal] = useState<'create' | 'open' | null>(null)
  const [settingsModal, setSettingsModal] = useState<'model' | 'app' | null>(null)
  const [workspaceSettings, setWorkspaceSettings] = useState<Workspace | null>(null)
  const [composer, setComposer] = useState<{ initialFiles: File[]; initialMode: 'import' | 'manual'; key: number } | null>(null)
  const [editId, setEditId] = useState<string | null>(null)

  useEffect(() => {
    const onHash = () => setRoute(parseRoute())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const navigateHome = useCallback(() => {
    if (window.location.hash !== '#/' && window.location.hash !== '') window.location.hash = '#/'
    else setRoute({ view: 'workspace' })
    window.scrollTo({ top: 0 })
  }, [])

  const openChallenge = useCallback((challengeId: string, tab?: RightTab) => {
    window.location.hash = routeHash(challengeId, tab)
  }, [])

  const openOverviewTab = useCallback((id: string, tab?: RightTab) => {
    openChallenge(id, tab)
  }, [openChallenge])

  useEffect(() => {
    if (!initialLoading && !activeId && route.view === 'challenge') navigateHome()
  }, [initialLoading, activeId, route.view, navigateHome])

  const activeChallenge = useMemo(() => {
    if (route.view !== 'challenge' || !overview?.state) return null
    return overview.state.challenges.find(item => item.id === route.challengeId) || null
  }, [route, overview?.state])

  useEffect(() => {
    if (activeChallenge) document.title = `${activeChallenge.title} · CUST CTF`
    else if (activeWorkspace) document.title = `${activeWorkspace.name} · CUST CTF`
    else document.title = 'CUST CTF'
  }, [activeChallenge, activeWorkspace])

  function openExistingWorkspaceSettings(workspace: Workspace) {
    setWorkspaceSettings(workspaces.find(item => item.id === workspace.id) || workspace)
  }

  function openComposer(files: File[], mode: 'import' | 'manual') {
    setComposer({ initialFiles: files, initialMode: mode, key: Date.now() })
  }

  async function openLegacy() {
    try { await openLegacyWorkbench() } catch (error) { notify('error', errorMessage(error)) }
  }

  const editTarget: Challenge | null = editId ? overview?.state?.challenges.find(item => item.id === editId) || null : null
  const currentSummary = workspaces.find(item => item.id === activeId) || activeWorkspace

  if (initialLoading && !overview) {
    return (
      <div className="app-loading">
        <VanguardMark size={46} />
        <strong className="brand-inline-title">CUST <small>CTF</small></strong>
        <span className="app-loading-text"><Spinner size={15} /> 正在载入工作空间与会话…</span>
      </div>
    )
  }

  return (
    <div className="app-shell">
      <Sidebar
        activeChallengeId={route.view === 'challenge' ? route.challengeId : null}
        onNavigateHome={navigateHome}
        onNavigateChallenge={(_workspaceId, challengeId) => openChallenge(challengeId)}
        onNewWorkspace={() => setWorkspaceModal('create')}
        onOpenExisting={() => setWorkspaceModal('open')}
        onOpenWorkspaceSettings={openExistingWorkspaceSettings}
        onOpenAppSettings={() => setSettingsModal('app')}
        onOpenModelSettings={() => setSettingsModal('model')}
        onOpenLegacy={() => { void openLegacy() }}
      />
      <div className="app-main">
        <LocalExecutionBanner onOpenModelSettings={() => setSettingsModal('model')} />
        {activeId && recoveryWarning ? <Alert kind="warning">{recoveryWarning}</Alert> : null}
        <div className="app-main-content">
          {fatalError && !activeId ? (
            <div className="app-fatal">
              <ShieldAlert size={28} />
              <strong>无法读取工作空间数据</strong>
              <p>{fatalError}</p>
              <button type="button" onClick={() => window.location.reload()}>重新加载应用</button>
            </div>
          ) : activeId && route.view === 'challenge' ? (
            <SessionPage
              key={route.challengeId}
              challengeId={route.challengeId}
              initialTab={route.tab}
              onBack={navigateHome}
              onOpenModelSettings={() => setSettingsModal('model')}
            />
          ) : activeId ? (
            <Overview
              onOpenChallenge={openOverviewTab}
              onImportFiles={files => openComposer(files, 'import')}
              onNewChallenge={() => openComposer([], 'manual')}
              onEditChallenge={challenge => setEditId(challenge.id)}
              onOpenWorkspaceSettings={() => { if (currentSummary) setWorkspaceSettings(currentSummary) }}
              onOpenModelSettings={() => setSettingsModal('model')}
            />
          ) : (
            <Welcome
              onCreate={() => setWorkspaceModal('create')}
              onOpenExisting={() => setWorkspaceModal('open')}
              onOpenModelSettings={() => setSettingsModal('model')}
              onOpenWorkspaceSettings={openExistingWorkspaceSettings}
            />
          )}
        </div>
      </div>

      {workspaceModal ? <WorkspaceCreateModal mode={workspaceModal} onClose={() => setWorkspaceModal(null)} /> : null}
      {workspaceSettings ? <WorkspaceSettingsModal workspace={workspaceSettings} onClose={() => setWorkspaceSettings(null)} /> : null}
      {settingsModal === 'model' ? <ModelSettingsModal onClose={() => setSettingsModal(null)} /> : null}
      {settingsModal === 'app' ? <AppSettingsModal onClose={() => setSettingsModal(null)} onOpenLegacy={() => { void openLegacy() }} /> : null}
      {composer ? (
        <ChallengeComposerModal
          key={composer.key}
          initialFiles={composer.initialFiles}
          initialMode={composer.initialMode}
          onClose={() => setComposer(null)}
          onOpenLegacy={() => { setComposer(null); void openLegacy() }}
        />
      ) : null}
      {editTarget ? <EditChallengeModal key={editTarget.id + editTarget.updatedAt} challenge={editTarget} onClose={() => setEditId(null)} /> : null}
      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}
