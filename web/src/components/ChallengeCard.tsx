import { Archive, ArchiveRestore, Clock3, Cpu, Download, Eye, FolderOpen, Paperclip, Pencil, Trash2 } from 'lucide-react'
import { challengeProgressText, deriveStatus, formatClock, formatRelative, formatTokens } from '../format'
import { useLiveDuration } from '../hooks'
import { useApp } from '../store/AppStore'
import type { Challenge, RightTab, ViewMode } from '../types'
import { DropdownMenu, type MenuItem } from './ui'
import { StatusBadge } from './status'

const CATEGORY_COLORS: Record<string, string> = {
  web: '#5b8cff', crypto: '#a78bfa', pwn: '#e06c75', reverse: '#e2a04b', misc: '#4aa8c2',
  forensics: '#3fb68b', mobile: '#e06c9f', ai: '#8b7cf6', osint: '#5fa8d3', hardware: '#c66b5b',
  cloud: '#64b5f6', awdp: '#c084fc', blockchain: '#f0b429',
}

function categoryColor(category: string): string {
  const normalized = category.toLowerCase()
  if (CATEGORY_COLORS[normalized]) return CATEGORY_COLORS[normalized]
  let hash = 0
  for (let index = 0; index < category.length; index += 1) hash = (hash * 31 + category.charCodeAt(index)) | 0
  const palette = ['#5b8cff', '#8b7cf6', '#e06c9f', '#e2a04b', '#3fb68b', '#4aa8c2', '#c66b5b', '#9aa4b2']
  return palette[Math.abs(hash) % palette.length]
}

interface ChallengeCardProps {
  challenge: Challenge
  view: ViewMode
  onOpen: (challenge: Challenge, tab?: RightTab) => void
  onEdit: (challenge: Challenge) => void
  onOpenDirectory: (challenge: Challenge) => void
  onExport: (challenge: Challenge) => void
  onArchive: (challenge: Challenge, archived: boolean) => void
  onDelete: (challenge: Challenge) => void
}

export function ChallengeCard({ challenge, view, onOpen, onEdit, onOpenDirectory, onExport, onArchive, onDelete }: ChallengeCardProps) {
  const { sandboxStatus } = useApp()
  const status = deriveStatus(challenge)
  const duration = useLiveDuration(challenge.usage)
  const progress = challengeProgressText(challenge)
  const color = categoryColor(challenge.category)
  const modelName = challenge.currentModel?.model || ''
  const items: MenuItem[] = [
    { label: '查看详情', icon: <Eye size={14} />, onSelect: () => onOpen(challenge, 'details') },
    { label: '编辑题目', icon: <Pencil size={14} />, onSelect: () => onEdit(challenge) },
    { label: '打开本地目录', icon: <FolderOpen size={14} />, onSelect: () => onOpenDirectory(challenge) },
    { label: challenge.files?.hasWp ? '导出题解' : '导出题解（尚未生成）', icon: <Download size={14} />, onSelect: () => onExport(challenge) },
    {
      label: challenge.archived ? '取消归档' : '归档题目',
      icon: challenge.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />,
      separatorBefore: true,
      onSelect: () => onArchive(challenge, !challenge.archived),
    },
    { label: '删除题目', icon: <Trash2 size={14} />, danger: true, onSelect: () => onDelete(challenge) },
  ]

  return (
    <article
      className={`challenge-card view-${view} ${status === 'running' ? 'is-running' : ''} ${status === 'solved' ? 'is-solved' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`打开题目 ${challenge.title}`}
      onClick={() => onOpen(challenge)}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.target as HTMLElement).closest('.menu-anchor') === null) onOpen(challenge)
      }}
    >
      <div className="card-head">
        <span className="category-badge" style={{ color, background: `${color}1a`, borderColor: `${color}42` }}>
          <span className="category-dot" style={{ background: color }} />
          {challenge.category}
        </span>
        {challenge.points !== null && challenge.points !== undefined ? <span className="points">{challenge.points} 分</span> : null}
        {challenge.archived ? <span className="archived-mark"><Archive size={12} />已归档</span> : null}
        {sandboxStatus?.mode === 'local' ? <span className="archived-mark">本地 · 非沙盒</span> : null}
        {sandboxStatus?.mode === 'blocked' ? <span className="archived-mark">沙盒不可用</span> : null}
        <span className="card-head-spacer" />
        <DropdownMenu items={items} ariaLabel={`${challenge.title} 的更多操作`} />
      </div>

      <h3 className="card-title" title={challenge.title}>{challenge.title}</h3>

      <div className="card-progress">
        <StatusBadge challenge={challenge} compact />
        <span className="progress-summary" title={progress}>{progress}</span>
      </div>

      {challenge.tags?.length ? (
        <div className="card-tags">
          {challenge.tags.slice(0, 3).map(tag => <span key={tag} className="tag">#{tag}</span>)}
          {challenge.tags.length > 3 ? <span className="tag tag-more">+{challenge.tags.length - 3}</span> : null}
        </div>
      ) : null}

      <div className="card-footer">
        <span className="card-meta" title={challenge.currentModel ? `${challenge.currentModel.provider} / ${challenge.currentModel.model}` : '尚未选择模型'}>
          <Cpu size={13} /><span>{modelName || '未启动模型'}</span>
        </span>
        <span className="card-meta" title={`活跃解题时长（累计）${formatClock(duration)}`}>
          <Clock3 size={13} /><span>{formatClock(duration)}</span>
        </span>
        <span className="card-meta" title={`${challenge.attachments?.length || 0} 个附件`}>
          <Paperclip size={13} /><span>{challenge.attachments?.length || 0}</span>
        </span>
        <span className="card-meta card-updated" title={`最近更新：${challenge.updatedAt || '—'}`}>
          {formatRelative(challenge.updatedAt)}
        </span>
      </div>
      {view === 'list' ? (
        <div className="card-list-extra">
          <span>{formatTokens(challenge.usage?.totalTokens)} Token</span>
          <span>{challenge.usage?.modelCalls || 0} 次调用</span>
          <span>{challenge.attachments?.length || 0} 个附件</span>
        </div>
      ) : null}
    </article>
  )
}
