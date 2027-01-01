import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Activity, Archive, Check, ChevronDown, CircleAlert, CircleCheck, CircleDashed, Clock3, Copy, Cpu, Download,
  FileCheck2, FileText, FolderOpen, FolderTree, Info, ListChecks, Pencil, PlayCircle, RefreshCw, RotateCcw,
  ShieldAlert, Square, XCircle,
} from 'lucide-react'
import { api, errorMessage } from '../api'
import { downloadTextFile } from '../desktop'
import {
  STATUS_META, deriveStatus, errorDetail, formatClock, formatDateTime, formatDuration, formatNumber, formatRelative,
  formatTokens,
} from '../format'
import { useLiveDuration } from '../hooks'
import { useApp } from '../store/AppStore'
import type { Challenge, RightTab, SessionSnapshot, TimelineEntry, UsageValues, WpResponse } from '../types'
import { Alert, Button, EmptyState, IconButton, Spinner } from './ui'
import { CopyButton, Markdown } from './Markdown'
import { FilePanel } from './FilePanel'
import { StatusBadge } from './status'

export const RIGHT_TABS: Array<{ id: RightTab; label: string; icon: ReactNode }> = [
  { id: 'details', label: '详情', icon: <Info size={14} /> },
  { id: 'progress', label: '进展', icon: <Activity size={14} /> },
  { id: 'files', label: '文件', icon: <FolderTree size={14} /> },
  { id: 'results', label: '题解', icon: <FileCheck2 size={14} /> },
  { id: 'usage', label: '用量', icon: <Cpu size={14} /> },
]

function Section({ title, action, children, className = '' }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel-section ${className}`}>
      <div className="panel-section-head"><h3>{title}</h3>{action}</div>
      {children}
    </section>
  )
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="meta-row"><dt>{label}</dt><dd>{children}</dd></div>
}

function pendingItems(challenge: Challenge, status: ReturnType<typeof deriveStatus>): string[] {
  const items: string[] = []
  if (challenge.archived) items.push('题目已归档；取消归档后可继续使用')
  if (status === 'staged') items.push('点击「开始任务」启动独立 Agent 会话')
  if (status === 'queued') items.push('等待可用的并发槽位，题目开始后会自动运行')
  if (status === 'paused') items.push('继续任务以恢复 Agent 会话')
  if (challenge.status === 'waiting_remote') items.push('在输入框里提供远程环境地址或连接说明')
  else if (status === 'waiting') items.push('查看会话中的问题并补充信息')
  if (status === 'candidate') items.push('在「题解」页确认或驳回候选结果')
  if (status === 'error') items.push('查看异常原因，修复模型/网络后继续任务')
  if (status === 'running') items.push('等待下一步计划')
  if (status === 'solved') items.push('查看题解文档和输出文件')
  if (!challenge.hasAttachments && status === 'staged') items.push('如有附件，可通过「编辑题目」追加')
  return items
}

function candidateEvidenceText(evidence: any): string {
  if (evidence === null || evidence === undefined || evidence === '') return ''
  if (typeof evidence === 'string') return evidence
  try { return JSON.stringify(evidence, null, 2) } catch { return String(evidence) }
}

export function SessionPanels({
  tab, onTab, onCollapse, challenge, snapshot, timeline, workspaceUsage, sampledAt, refreshKey, verifying, onVerify, onEdit,
  onOpenDirectory, verifyingError,
}: {
  tab: RightTab
  onTab: (tab: RightTab) => void
  onCollapse: () => void
  challenge: Challenge
  snapshot: SessionSnapshot | null
  timeline: TimelineEntry[]
  sampledAt?: string
  workspaceUsage?: UsageValues | null
  refreshKey: number
  verifying: boolean
  verifyingError: string
  onVerify: (verdict: 'correct' | 'incorrect') => void
  onEdit: () => void
  onOpenDirectory: () => void
}) {
  const { notify, settings } = useApp()
  const status = deriveStatus(challenge)
  const meta = STATUS_META[status]
  const usage = challenge.usage || snapshot?.usage || { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, activeMs: 0 }
  const stats = usage.requestStats
  const sessionLimit = settings?.limits?.sessionTokens || 0
  const workspaceLimit = settings?.limits?.workspaceTokens || 0
  const budgetMessage = (used: number, limit: number) => limit
    ? `${formatNumber(limit)} Token${used >= limit ? ' · 已到上限' : used >= limit * 0.8 ? ' · 已用超过 80%' : ''}`
    : used >= 1e6 ? '已用至少 100 万 Token，建议设置上限' : '仅提醒'
  const liveUsage = { ...usage, running: challenge.solverRunning }
  const duration = useLiveDuration(liveUsage)
  const model = snapshot?.model || challenge.currentModel
  const toolEntries = timeline.filter((entry): entry is Extract<TimelineEntry, { kind: 'tool' }> => entry.kind === 'tool')
  const runningTools = challenge.solverRunning ? toolEntries.filter(tool => tool.status === 'running') : []
  const doneTools = toolEntries.filter(tool => tool.status === 'done')
  const failedTools = toolEntries.filter(tool => tool.status === 'error')
  const activeTool = runningTools.at(-1)
  const phase = activeTool ? ({
    list_dir: '正在查看目录', read_file: '正在读取文件', write_file: '正在保存文件',
  } as Record<string, string>)[activeTool.name] || '正在处理当前操作' : '正在等待模型回复'
  const completed = new Map<string, number>()
  for (const tool of doneTools) {
    const label = ({ list_dir: '查看目录', read_file: '读取文件', write_file: '保存文件' } as Record<string, string>)[tool.name] || '其他操作'
    completed.set(label, (completed.get(label) || 0) + 1)
  }
  const notes = pendingItems(challenge, status)
  const exception = errorDetail(challenge) || (challenge.status === 'waiting_remote' ? '等待远程环境地址' : '')

  // Results
  const [wp, setWp] = useState<WpResponse | null>(null)
  const [wpLoading, setWpLoading] = useState(false)
  const [wpError, setWpError] = useState('')
  const [exporting, setExporting] = useState(false)

  async function loadWp(silent = false) {
    if (!silent) setWpLoading(true)
    setWpError('')
    try {
      setWp(await api.wp(challenge.id))
    } catch (error) {
      setWpError(errorMessage(error))
    } finally {
      setWpLoading(false)
    }
  }

  useEffect(() => {
    if (tab === 'results') void loadWp()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, challenge.id, refreshKey])

  async function exportWriteup() {
    if (exporting) return
    setExporting(true)
    try {
      const result = await api.exportWp(challenge.id)
      downloadTextFile(result.filename, result.content)
      notify('success', '题解文档已导出')
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="right-panel-inner">
      <div className="right-tabs" role="tablist" aria-label="题目信息面板">
        {RIGHT_TABS.map(item => (
          <button
            type="button"
            key={item.id}
            role="tab"
            aria-label={item.label}
            title={item.label}
            aria-selected={tab === item.id}
            className={tab === item.id ? 'active' : ''}
            onClick={() => onTab(item.id)}
          >
            {item.icon}<span>{item.label}</span>
          </button>
        ))}
        <IconButton label="收起右侧信息栏" size="sm" onClick={onCollapse}><XCircle size={15} /></IconButton>
      </div>
      <div className="right-panel-body">
        {tab === 'details' ? (
          <div className="panel-scroll">
            <Section
              title="题目信息"
              action={<Button size="sm" variant="ghost" icon={<Pencil size={13} />} onClick={onEdit}>编辑</Button>}
            >
              <div className="detail-title-row">
                <h2>{challenge.title}</h2>
                <StatusBadge challenge={challenge} />
              </div>
              <dl className="meta-list">
                <MetaRow label="分类"><span className="pill subtle">{challenge.category}</span></MetaRow>
                <MetaRow label="分值">{challenge.points !== null && challenge.points !== undefined ? `${challenge.points} 分` : '未设置'}</MetaRow>
                <MetaRow label="标签">{challenge.tags?.length ? <span className="tag-row">{challenge.tags.map(tag => <span className="tag" key={tag}>#{tag}</span>)}</span> : '无'}</MetaRow>
                <MetaRow label="来源">{challenge.source === 'platform' ? '比赛平台' : '本地导入 / 手动创建'}</MetaRow>
                <MetaRow label="更新时间">{formatDateTime(challenge.updatedAt)}</MetaRow>
                <MetaRow label="工作目录"><button type="button" className="link-button" onClick={onOpenDirectory}><FolderOpen size={13} />打开本地目录</button></MetaRow>
              </dl>
            </Section>

            <Section title="题目描述">
              {challenge.description?.trim()
                ? <Markdown content={challenge.description} className="detail-description" />
                : <div className="muted small">还没有填写题目描述，点击右上角「编辑」补充。</div>}
            </Section>

            <Section title={`附件 (${challenge.attachments?.length || 0})`}>
              {challenge.attachments?.length ? (
                <div className="attachment-list">
                  {challenge.attachments.map(attachment => (
                    <div className="attachment-row" key={attachment.file}>
                      <span className="attachment-icon"><FileText size={15} /></span>
                      <span className="attachment-info">
                        <span className="attachment-name">{attachment.name}</span>
                        <span className="attachment-meta">{(attachment.size / 1024).toFixed(attachment.size < 10240 ? 1 : 0)} KB</span>
                      </span>
                    </div>
                  ))}
                </div>
              ) : <div className="muted small">这道题还没有附件。</div>}
            </Section>

            <Section title="用户备注">
              {challenge.customNotes?.trim()
                ? <div className="note-box">{challenge.customNotes}</div>
                : <div className="muted small">没有补充备注。</div>}
            </Section>

            <Section title="远程环境 / 容器地址">
              {challenge.remoteText?.trim()
                ? <div className="remote-box"><code>{challenge.remoteText}</code></div>
                : <div className="muted small">尚未提供远程环境地址。需要时可以在「编辑」中补充，保存后会通知当前会话。</div>}
            </Section>
          </div>
        ) : null}

        {tab === 'progress' ? (
          <div className="panel-scroll">
            <div className={`progress-status-card tone-${meta.tone}`}>
              <div className="progress-status-top">
                <StatusBadge challenge={challenge} />
                {challenge.solverStartedAt ? <span>开始于 {formatDateTime(challenge.solverStartedAt)}</span> : null}
              </div>
              {status === 'running' ? <p>{phase}</p> : null}
              {challenge.error ? <Alert kind="error">{challenge.error}</Alert> : null}
              {challenge.modelError?.shortMessage ? <Alert kind="error">{challenge.modelError.shortMessage}</Alert> : null}
              {challenge.awaitingAttention && !challenge.error ? <Alert kind="warning">Agent 已停下，正在等待你的补充或确认。</Alert> : null}
            </div>

            <Section title="已完成">
              {[...completed].map(([label, count]) => (
                <div className="progress-item" key={label}><CircleCheck size={14} />{label} · {count} 次</div>
              ))}
              {!completed.size ? <div className="panel-note">暂无已完成的操作</div> : null}
              {failedTools.length ? <p className="panel-note">{failedTools.length} 次操作失败，详情见「执行记录」。</p> : null}
            </Section>
            <Section title="当前发现">
              <div className="progress-summary-text">
                {challenge.finalFlag ? '已确认结果，详见题解。' : challenge.candidateFlag ? '已有候选结果，尚未确认。' : '暂无已确认的结果。'}
                {challenge.files?.hasWp ? ' 题解文件已生成。' : ''}
              </div>
            </Section>
            <Section title="下一步">
              {notes.map(note => <div key={note} className="progress-summary-text">{note}</div>)}
              {!notes.length ? <p className="panel-note">等待下一步计划</p> : null}
            </Section>
            {exception || challenge.awaitingAttention ? (
              <Section title="需要你处理">
                <p>请检查任务状态并查看对话中的提示。</p>
              </Section>
            ) : null}
          </div>
        ) : null}

        {tab === 'files' ? <FilePanel challengeId={challenge.id} refreshKey={refreshKey} /> : null}

        {tab === 'results' ? (
          <div className="panel-scroll">
            <Section title="结果确认">
              {challenge.finalFlag ? (
                <div className="result-box solved">
                  <div className="result-box-head"><span><CircleCheck size={15} /> 已确认结果 · {challenge.confirmedBy === 'user' ? '用户确认' : challenge.confirmedBy === 'platform' ? '平台回执' : '历史记录，来源未知'}</span><span>{challenge.solvedAt ? formatDateTime(challenge.solvedAt) : ''}</span></div>
                  <div className="flag-line"><code>{challenge.finalFlag}</code><CopyButton text={challenge.finalFlag} label="复制" /></div>
                </div>
              ) : challenge.candidateFlag ? (
                <div className="result-box candidate">
                  <div className="result-box-head"><span><ShieldAlert size={15} /> 候选结果 · 待确认</span><span>{challenge.candidateAt ? formatDateTime(challenge.candidateAt) : ''}</span></div>
                  <div className="flag-line"><code>{challenge.candidateFlag}</code><CopyButton text={challenge.candidateFlag} label="复制" /></div>
                  {challenge.candidateEvidence ? (
                    <details className="candidate-evidence"><summary>查看候选依据</summary><pre>{candidateEvidenceText(challenge.candidateEvidence)}</pre></details>
                  ) : null}
                  <div className="verify-actions">
                    <Button variant="primary" size="sm" icon={<Check size={14} />} loading={verifying} onClick={() => onVerify('correct')}>确认正确</Button>
                    <Button variant="secondary" size="sm" icon={<RotateCcw size={14} />} disabled={verifying} onClick={() => onVerify('incorrect')}>标记不正确</Button>
                  </div>
                  <p className="muted small">确认后结果会记为已完成；标记不正确会让题目回到运行中，并让 Agent 继续检查。</p>
                  {verifyingError ? <Alert kind="error">{verifyingError}</Alert> : null}
                </div>
              ) : (
                <EmptyState compact icon={<CircleDashed size={22} />} title="尚无结果" description="Agent 找到候选 Flag 后会显示在这里，由你确认。结果状态和候选依据都来自真实会话。" />
              )}
            </Section>

            <Section
              title="题解文档"
              action={(
                <div className="section-actions">
                  <IconButton label="刷新题解" size="sm" onClick={() => { void loadWp() }}><RefreshCw size={14} className={wpLoading ? 'spin' : ''} /></IconButton>
                  <Button size="sm" variant="secondary" icon={<Download size={13} />} disabled={!wp?.hasWp || exporting} loading={exporting} onClick={exportWriteup}>导出</Button>
                </div>
              )}
            >
              {wpLoading && !wp ? <div className="panel-loading"><Spinner size={15} /> 正在读取题解…</div> : null}
              {wpError ? <Alert kind="error" action={<Button size="sm" variant="secondary" onClick={() => { void loadWp() }}>重试</Button>}>{wpError}</Alert> : null}
              {wp && !wp.hasWp ? (
                <EmptyState compact icon={<FileCheck2 size={22} />} title="还没有题解文档" description="题解文件位于题目目录下的 wp.md。Agent 完成解题或你让它整理题解后，这里会显示 Markdown 预览。" />
              ) : null}
              {wp?.hasWp ? (
                <div className="wp-preview"><Markdown content={wp.wp} /></div>
              ) : null}
            </Section>
          </div>
        ) : null}

        {tab === 'usage' ? (
          <div className="panel-scroll">
            <Section title="本题会话用量">
              <p className="panel-note">采样时间 {sampledAt ? formatDateTime(sampledAt) : '暂无'} · 不含工具调用次数</p>
              <div className="usage-grid">
                <div className="usage-tile"><span>模型调用次数</span><strong>{formatNumber(usage.modelCalls)}</strong><small>次</small></div>
                <div className="usage-tile"><span>输入 Token</span><strong>{formatNumber(usage.inputTokens)}</strong><small>prompt</small></div>
                <div className="usage-tile"><span>输出 Token</span><strong>{formatNumber(usage.outputTokens)}</strong><small>completion</small></div>
                <div className="usage-tile accent"><span>总 Token 消耗</span><strong>{formatNumber(usage.totalTokens)}</strong><small>{formatTokens(usage.totalTokens)}</small></div>
              </div>
              <div className="usage-time-row"><Clock3 size={15} /><span>活跃时长</span><strong>{formatClock(duration)}</strong><span className="muted">({formatDuration(duration)})</span></div>
              <dl className="meta-list usage-meta">
                <MetaRow label="当前模型">{model ? `${model.provider} / ${model.model}` : '未启动会话'}</MetaRow>
                <MetaRow label="会话状态">{challenge.solverRunning ? '运行中，计数持续累加' : snapshot?.running ? '运行中' : '空闲'}</MetaRow>
                {stats && <>
                  <MetaRow label="用量来源">接口 {stats.reported} 次 · 估算 {stats.estimated} 次 · 待定或未知 {Math.max(0, usage.modelCalls - stats.reported - stats.estimated)} 次</MetaRow>
                  <MetaRow label="请求异常">失败 {stats.failed} · 超时 {stats.timedOut} · 取消 {stats.cancelled}</MetaRow>
                  <MetaRow label="最近结算">{stats.updatedAt ? formatDateTime(stats.updatedAt) : '暂无'}</MetaRow>
                </>}
                <MetaRow label="会话上限">{budgetMessage(usage.totalTokens, sessionLimit)}</MetaRow>
                <MetaRow label="统计范围">该题独立 Agent 会话的累计用量，不会因重启或切换工作空间而重置</MetaRow>
              </dl>
            </Section>

            <Section title="工作空间累计">
              <div className="workspace-usage-row">
                <div><span>历史累计 Token</span><strong>{formatNumber(workspaceUsage?.totalTokens)}</strong></div>
                <div><span>累计模型调用</span><strong>{formatNumber(workspaceUsage?.modelCalls)} 次</strong></div>
                <div><span>累计活跃时长</span><strong>{formatClock(workspaceUsage?.sessions === 1 && challenge.usage && workspaceUsage?.activeMs === challenge.usage.activeMs ? duration : workspaceUsage?.activeMs)}</strong></div>
                <div><span>会话数量</span><strong>{formatNumber(workspaceUsage?.sessions)}</strong></div>
              </div>
              <p className="panel-note">工作空间累计来自该工作空间下所有 Agent 会话（包括理论题和报告等高级工作台会话），含估算。上限 {budgetMessage(workspaceUsage?.totalTokens || 0, workspaceLimit)}。</p>
            </Section>

            <Section title="统计口径">
              <ul className="usage-notes">
                <li>优先使用模型接口返回的 <code>usage</code>（输入、输出 Token）；未返回时按输入/输出字符数 ÷ 4 估算。</li>
                <li>活跃时长累计模型调用与工具执行时间，空闲等待不计入。</li>
                <li>可在模型设置里设定累计上限。达到后暂停后续请求，已发出的请求可能超额。</li>
              </ul>
            </Section>
          </div>
        ) : null}
      </div>
    </div>
  )
}
