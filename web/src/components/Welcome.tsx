import { ArrowRight, Check, Cpu, FolderOpen, Plus, Shield, Terminal, Upload } from 'lucide-react'
import { errorMessage } from '../api'
import { openLegacyWorkbench } from '../desktop'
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
          <div className="welcome-brand"><span className="welcome-logo"><Shield size={22} /></span> VANGUARD CTF</div>
          <h1>把每一道题，<br />变成一次清晰的工作过程。</h1>
          <p>一个工作空间收纳一场比赛或一段练习；每道题拥有独立的附件目录、上下文和 Agent 会话。工作状态、文件与产出都在同一个地方。</p>
          <div className="welcome-actions">
            <Button variant="primary" size="lg" icon={<Plus size={17} />} onClick={onCreate}>创建第一个工作空间</Button>
            <Button variant="secondary" size="lg" icon={<FolderOpen size={17} />} onClick={onOpenExisting}>打开已有工作空间</Button>
          </div>
          <div className="welcome-model-status">
            <span className={`model-health-dot ${modelConfigured ? 'ready' : ''}`} />
            {modelConfigured
              ? <span>模型已配置：{settings?.default.provider} / {settings?.default.model}</span>
              : <span>尚未配置模型 API Key，可以先创建工作空间，之后再配置。</span>}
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

        <section className="welcome-section">
          <div className="welcome-section-head"><h2>工作方式</h2></div>
          <div className="welcome-steps">
            <div className="welcome-step">
              <span className="step-index">01</span>
              <span className="step-icon"><Upload size={18} /></span>
              <strong>导入或创建题目</strong>
              <p>拖入本地附件，多个文件可以属于同一道题；也可以手动填写题干、分值、标签和远程地址。</p>
            </div>
            <div className="welcome-step">
              <span className="step-index">02</span>
              <span className="step-icon"><Cpu size={18} /></span>
              <strong>一题一个 Agent 会话</strong>
              <p>开始任务后，Agent 在题目自己的目录里分析、执行和写文件。上下文跨重启持久化。</p>
            </div>
            <div className="welcome-step">
              <span className="step-index">03</span>
              <span className="step-icon"><Check size={18} /></span>
              <strong>跟进真实进展与产出</strong>
              <p>工具调用、文件变更、候选结果、题解和用量都来自真实运行事件，不模拟进度。</p>
            </div>
          </div>
        </section>

        <footer className="welcome-footer">
          <span>本地优先 · 题目和会话保存在你的电脑上</span>
          <button type="button" onClick={async () => { try { await openLegacyWorkbench() } catch (error) { notify('error', errorMessage(error)) } }}>
            <Terminal size={14} />打开高级工作台
          </button>
        </footer>
      </div>
    </main>
  )
}
