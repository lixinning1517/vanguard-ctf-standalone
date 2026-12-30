import {
  Archive, BadgeCheck, BookOpen, Bug, CircleAlert, CircleCheck, CircleDashed, CircleHelp, Clock3, Code2, Flag,
  FlaskConical, Folder, Globe2, Hand, ListOrdered, LoaderCircle, Pause, Rocket, Shield, Target, Terminal, Trophy,
} from 'lucide-react'
import type { Challenge, StatusKey } from '../types'
import { STATUS_META, deriveStatus } from '../format'
import { Spinner } from './ui'

export function StatusIcon({ status, size = 14 }: { status: StatusKey; size?: number }) {
  if (status === 'running') return <Spinner size={size} className="status-spin" />
  const Icon = status === 'solved' ? CircleCheck
    : status === 'candidate' ? CircleHelp
      : status === 'waiting' ? Hand
        : status === 'paused' ? Pause
          : status === 'queued' ? ListOrdered
            : status === 'error' ? CircleAlert
              : CircleDashed
  return <Icon size={size} aria-hidden />
}

export function StatusBadge({ challenge, compact = false }: { challenge: Pick<Challenge, 'status' | 'solverRunning' | 'awaitingAttention' | 'modelError' | 'error'>; compact?: boolean }) {
  const status = deriveStatus(challenge)
  const meta = STATUS_META[status]
  return (
    <span className={`status-badge tone-${meta.tone} ${compact ? 'compact' : ''}`} data-status={status}>
      <StatusIcon status={status} size={compact ? 12 : 13} />
      <span>{meta.label}</span>
    </span>
  )
}

export function StatusDot({ status }: { status: StatusKey }) {
  return (
    <span className={`status-dot tone-${STATUS_META[status].tone}`} title={STATUS_META[status].label}>
      <StatusIcon status={status} size={13} />
    </span>
  )
}

const WORKSPACE_ICONS: Record<string, typeof Folder> = {
  folder: Folder, shield: Shield, flag: Flag, target: Target, bug: Bug, terminal: Terminal,
  book: BookOpen, flask: FlaskConical, rocket: Rocket, trophy: Trophy, globe: Globe2, code: Code2,
}

export function WorkspaceGlyph({ icon, size = 15 }: { icon: string; size?: number }) {
  const Icon = WORKSPACE_ICONS[icon] || Folder
  return <Icon size={size} aria-hidden />
}

export function AgentMark({ size = 18 }: { size?: number }) {
  return (
    <span className="agent-mark" style={{ width: size + 10, height: size + 10 }} aria-hidden>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <path d="M5 18V6l7 8 7-8v12" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

export function ResultIcon({ kind, size = 14 }: { kind: 'solved' | 'review' | 'none'; size?: number }) {
  const Icon = kind === 'solved' ? BadgeCheck : kind === 'review' ? Clock3 : Archive
  return <Icon size={size} aria-hidden />
}
