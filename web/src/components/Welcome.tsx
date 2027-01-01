import { ArrowRight, Cpu, FolderOpen, Plus } from 'lucide-react'
import { errorMessage } from '../api'
import { Summit, VanguardMark } from './Brand'
import { formatDate } from '../format'
import { useApp } from '../store/AppStore'
import type { Workspace } from '../types'
import { Alert, Button, Spinner } from './ui'
import { WorkspaceGlyph } from './status'

interface WelcomeProps {
  onCreate: () => void
  onOpenExisting: () => void
  onOpenModelSettings: () => void
  onOpenWorkspaceSettings: (workspace: Workspace) => void
}

export function Welcome({ onCreate, onOpenExisting, onOpenModelSettings, onOpenWorkspaceSettings }: WelcomeProps) {
  const { workspaces, activateWorkspace, notify, modelConfigured, initialLoading, fatalError, recoveryWarning, settings } = useApp()
  const openWorkspaces = workspaces.filter(workspace => !workspace.archived)
  const archived = workspaces.filter(workspace => workspace.archived)

  async function resume(workspace: Workspace) {
    try {
      await activateWorkspace(workspace.id)
      window.location.hash = '#/'
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  if (initialLoading) {
    return <div className="welcome-loading"><Spinner size={24} /><span>正在准备工作台…</span></div>
  }

  return (
    <main className="welcome">
      <div className="welcome-inner">
        {fatalError ? <Alert kind="error">{fatalError}</Alert> : null}
        {recoveryWarning ? <Alert kind="warning">{recoveryWarning}</Alert> : null}
        <div className="welcome-hero">
          <div className="welcome-visual">
            <Summit />
            <div className="welcome-emblem-ring">
              <VanguardMark size={66} />
            </div>
          </div>
          <h1>欢迎使用 <span className="hero-brand-main">CUST</span> <span className="hero-brand-sub">CTF</span></h1>
          <p>为一场比赛或一次练习创建工作空间，集中管理题目、附件和解题记录。</p>
          <div className="welcome-actions">
            <Button variant="primary" size="lg" icon={<Plus size={17} />} onClick={onCreate}>{openWorkspaces.length || archived.length ? '新建工作空间' : '创建第一个工作空间'}</Button>
            <Button variant="secondary" size="lg" icon={<FolderOpen size={17} />} onClick={onOpenExisting}>打开已有工作空间</Button>
          </div>
          <div className="welcome-model-status">
            <span className={`model-health-dot ${modelConfigured ? 'ready' : ''}`} />
            {modelConfigured
              ? <span>模型已配置：{settings?.default.provider} / {settings?.default.model}</span>
              : <span>开始解题前，请先配置模型。</span>}
            {!modelConfigured ? <button type="button" onClick={onOpenModelSettings}><Cpu size={13} />配置模型</button> : null}
          </div>
        </div>

        {openWorkspaces.length > 0 ? (
          <section className="welcome-section">
            <div className="welcome-section-head">
              <h2>继续最近的工作空间</h2>
              <span>{openWorkspaces.length} 个工作空间</span>
            </div>
            <div className="resume-grid">
              {[...openWorkspaces].sort((a, b) => String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt))).slice(0, 4).map(workspace => (
                <button type="button" className="resume-card" key={workspace.id} onClick={() => { void resume(workspace) }}>
                  <span className="resume-glyph" style={{ color: workspace.color, background: `${workspace.color}1c` }}><WorkspaceGlyph icon={workspace.icon} size={18} /></span>
                  <span className="resume-text">
                    <strong>{workspace.name}</strong>
                    <small>{workspace.counts?.total ?? 0} 道题 · {workspace.counts?.solved ?? 0} 道已完成 · 最近使用 {formatDate(workspace.lastOpenedAt)}</small>
                  </span>
                  <ArrowRight size={16} className="resume-arrow" />
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {archived.length > 0 ? (
          <section className="welcome-section">
            <div className="welcome-section-head">
              <h2>已归档工作空间</h2>
              <span>{archived.length} 个</span>
            </div>
            <div className="resume-grid">
              {archived.slice(0, 4).map(workspace => (
                <button type="button" className="resume-card archived" key={workspace.id} onClick={() => onOpenWorkspaceSettings(workspace)}>
                  <span className="resume-glyph" style={{ color: workspace.color, background: `${workspace.color}16` }}><WorkspaceGlyph icon={workspace.icon} size={18} /></span>
                  <span className="resume-text">
                    <strong>{workspace.name}</strong>
                    <small>已归档 · {workspace.counts?.total ?? 0} 道题</small>
                  </span>
                  <ArrowRight size={16} className="resume-arrow" />
                </button>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </main>
  )
}
