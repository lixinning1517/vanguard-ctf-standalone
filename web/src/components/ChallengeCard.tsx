import { Archive, ArchiveRestore, Blocks, Cpu, Fingerprint, Globe, LockKeyhole, Smartphone, Terminal, Download, Eye, FolderOpen, Paperclip, Pencil, Trash2 } from 'lucide-react'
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

const CATEGORY_ICONS = new Map<string, typeof Globe>([
  ['web', Globe], ['crypto', LockKeyhole], ['pwn', Terminal], ['reverse', Cpu],
  ['forensics', Fingerprint], ['mobile', Smartphone],
])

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
  const category = challenge.category.toLowerCase()
  const color = Object.prototype.hasOwnProperty.call(CATEGORY_COLORS, category) ? CATEGORY_COLORS[category] : '#599694'
  const Icon = CATEGORY_ICONS.get(category) || Blocks
  const files = challenge.attachments?.length || 0
  const safety = sandboxStatus?.mode === 'local' ? '本地 · 非沙盒' : sandboxStatus?.mode === 'blocked' ? '沙盒不可用' : ''
  const modelName = challenge.currentModel?.model || ''
  const usage = [
    challenge.currentModel ? `${challenge.currentModel.provider} / ${modelName}` : '尚未选择模型',
    `活跃时长 ${formatClock(duration)}`,
    `${formatTokens(challenge.usage?.totalTokens)} Token · ${challenge.usage?.modelCalls || 0} 次调用`,
  ].join('\n')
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
        if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return
        event.preventDefault()
        onOpen(challenge)
      }}
    >
      <span className="category-icon" style={{ color, backgroundColor: `${color}19` }}><Icon size={19} /></span>
      <div className="card-name">
        <h3 className="card-title" title={challenge.title}>{challenge.title}</h3>
        <div className="card-subtitle">
          {challenge.archived ? '已归档 · ' : ''}{challenge.category}
          {challenge.points != null ? ` · ${challenge.points} 分` : ''}
          {challenge.tags?.length ? <span>　{challenge.tags.map(tag => `#${tag}`).join('  ')}</span> : null}
        </div>
      </div>
      <div className="card-status" title={[progress, safety].filter(Boolean).join('\n')}>
        <StatusBadge challenge={challenge} compact />
      </div>
      {view === 'grid' ? <div className="card-progress" title={progress}>{progress}</div> : null}
      <span className="card-files" title={`${files} 个附件`}><Paperclip size={14} />{files}</span>
      <span className="card-usage" title={usage}>
        {view === 'grid' && modelName ? `${modelName} · ` : ''}{duration ? formatClock(duration) : '—'}
      </span>
      <span className="card-updated" title={[challenge.updatedAt, usage].join('\n')}>{formatRelative(challenge.updatedAt)}</span>
      <DropdownMenu items={items} ariaLabel={`${challenge.title} 的更多操作`} />
    </article>
  )
}
