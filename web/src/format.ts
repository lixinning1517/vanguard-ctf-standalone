import type { Challenge, StatusKey, TimelineEntry, TimelineTool, UsageValues } from './types'

export function deriveStatus(challenge: Pick<Challenge, 'status' | 'solverRunning' | 'awaitingAttention' | 'modelError' | 'error'>): StatusKey {
  if (challenge.status === 'solved') return 'solved'
  if (challenge.status === 'candidate') return 'candidate'
  if (challenge.error || challenge.modelError || challenge.status === 'error') return 'error'
  if (challenge.solverRunning) return 'running'
  if (challenge.status === 'waiting_remote') return 'waiting'
  if (challenge.awaitingAttention) return 'waiting'
  if (challenge.status === 'paused') return 'paused'
  if (challenge.status === 'queued') return 'queued'
  if (challenge.status === 'creating') return 'running'
  if (challenge.status === 'solving') return 'paused'
  return 'staged'
}

export const STATUS_META: Record<StatusKey, { label: string; tone: string }> = {
  staged: { label: '待开始', tone: 'neutral' },
  queued: { label: '排队中', tone: 'queued' },
  running: { label: '运行中', tone: 'running' },
  waiting: { label: '等待用户输入', tone: 'waiting' },
  paused: { label: '已暂停', tone: 'paused' },
  candidate: { label: '待确认', tone: 'candidate' },
  solved: { label: '已完成', tone: 'solved' },
  error: { label: '运行异常', tone: 'error' },
}

const TOOL_LABELS: Record<string, string> = {
  read_file: '读取文件',
  write_file: '写入文件',
  list_dir: '查看目录',
  bash: '执行命令',
  web_fetch: '访问网页',
  skill: '读取技能',
  ctf_report_flag: '上报 Flag',
  ctf_wait_for_remote: '等待远程环境',
  ctf_verify_flag: '验证 Flag',
  ctf_challenge_info: '查看题目信息',
  ctf_update_notes: '更新笔记',
  ctf_request_container: '申请靶机容器',
}

const MCP_LABELS: Record<string, string> = {
  triage_file: '识别文件',
  unpack_archive: '解包归档',
  misc_png_inspect: '检查 PNG',
  misc_zip_attack: '分析压缩包',
  misc_pcap_analyze: '分析流量',
  web_quick_recon: '网页侦察',
  web_js_recon: '分析前端脚本',
  wsl_safe_run: '执行 Linux 命令',
  protobuf_decode: '解析 Protobuf',
  lattice_solve: '格密码求解',
  misc_audio_analyze: '分析音频',
  misc_image_deep: '深度图片分析',
  misc_forensics: '文档取证',
  misc_text_decode: '解码文本',
  bin_analyze: '分析二进制',
  net_port_scan: '端口扫描',
}

export function toolLabel(name: string): string {
  if (TOOL_LABELS[name]) return TOOL_LABELS[name]
  const bare = name.startsWith('vanguard_ctf_') ? name.slice('vanguard_ctf_'.length) : name
  if (MCP_LABELS[bare]) return MCP_LABELS[bare]
  if (name.startsWith('vanguard_ctf_')) return bare.replaceAll('_', ' ')
  return name.replaceAll('_', ' ')
}

export function toolSummary(tool: Pick<TimelineTool, 'name' | 'arguments'>): string {
  let args: any = null
  try { args = JSON.parse(tool.arguments || '{}') } catch { /* keep raw */ }
  if (!args || typeof args !== 'object') return ''
  const primary = args.path || args.command || args.url || args.name || args.challenge_id || args.file || args.target
  if (typeof primary === 'string') return primary.length > 100 ? primary.slice(0, 100) + '…' : primary
  return ''
}

export function challengeProgressText(challenge: Challenge): string {
  const status = deriveStatus(challenge)
  const tool = challenge.activity?.lastTool
  const assistant = challenge.activity?.lastAssistant
  if (status === 'error') return challenge.error || challenge.modelError?.shortMessage || '任务运行出现异常'
  if (status === 'waiting') {
    if (challenge.status === 'waiting_remote') return challenge.remoteReason || '等待你提供远程环境地址'
    return '等待你补充信息或确认下一步'
  }
  if (status === 'candidate') return '发现候选结果，等待你确认'
  if (status === 'solved') return challenge.files?.hasWp ? '已解出，题解文档已生成' : '已解出，等待整理题解'
  if (status === 'paused') return challenge.status === 'solving' ? '任务已停止输出，可继续推进' : '任务已暂停，可继续推进'
  if (status === 'queued') return '等待可用的并发槽位'
  if (status === 'staged') return challenge.hasAttachments ? `${challenge.attachments.length} 个附件，尚未开始` : '尚未开始解题'
  if (status === 'running') {
    if (tool?.status === 'running') return `正在${toolLabel(tool.name)}…`
    if (tool?.status === 'done') return `最近完成：${toolLabel(tool.name)}`
    if (assistant?.text) return assistant.text.replace(/\s+/g, ' ').slice(0, 72)
    return '模型正在处理当前步骤'
  }
  return ''
}

export function errorDetail(challenge: Challenge): string {
  if (challenge.error) return challenge.error
  if (challenge.modelError) return challenge.modelError.shortMessage || challenge.modelError.message || '模型异常'
  if (challenge.status === 'waiting_remote') return challenge.remoteReason || '等待远程环境地址'
  return ''
}

export function formatBytes(bytes?: number | null): string {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function formatNumber(value?: number | null): string {
  return new Intl.NumberFormat('zh-CN').format(Math.max(0, Number(value) || 0))
}

export function formatTokens(value?: number | null): string {
  const n = Math.max(0, Number(value) || 0)
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}K`
  return `${(n / 1_000_000).toFixed(2)}M`
}

/** Compact duration for cards: 03:27 / 1:02:11. */
export function formatClock(ms?: number | null): string {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function formatDuration(ms?: number | null): string {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 1000) return `${value}ms`
  if (value < 60_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}s`
  if (value < 3_600_000) {
    const minutes = Math.floor(value / 60_000)
    const seconds = Math.floor((value % 60_000) / 1000)
    return `${minutes}m ${seconds}s`
  }
  const hours = Math.floor(value / 3_600_000)
  const minutes = Math.floor((value % 3_600_000) / 60_000)
  return `${hours}h ${minutes}m`
}

export function formatRelative(iso?: string | null): string {
  if (!iso) return '—'
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return '—'
  const diff = Date.now() - time
  if (diff < 0) return formatDateTime(iso)
  if (diff < 45_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  return formatDate(iso)
}

export function formatDate(iso?: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function formatTime(iso?: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function emptyUsage(): UsageValues {
  return { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, activeMs: 0 }
}

export function addUsage(a: UsageValues, b: UsageValues): UsageValues {
  return {
    modelCalls: (a.modelCalls || 0) + (b.modelCalls || 0),
    inputTokens: (a.inputTokens || 0) + (b.inputTokens || 0),
    outputTokens: (a.outputTokens || 0) + (b.outputTokens || 0),
    totalTokens: (a.totalTokens || 0) + (b.totalTokens || 0),
    activeMs: (a.activeMs || 0) + (b.activeMs || 0),
  }
}

export function statsFor(challenges: Challenge[]) {
  const list = challenges.filter(item => !item.archived)
  const statuses = list.map(deriveStatus)
  const running = statuses.filter(status => status === 'running').length
  const review = statuses.filter(status => status === 'candidate').length
  const completed = statuses.filter(status => status === 'solved').length
  const pending = statuses.filter(status => status !== 'running' && status !== 'candidate' && status !== 'solved').length
  const total = list.length
  return {
    total,
    running,
    pending,
    review,
    completed,
    percent: total ? Math.round((completed / total) * 100) : 0,
    archived: challenges.filter(item => item.archived).length,
  }
}

export function statusTextForSummary(summary: { status: string; solverRunning: boolean; awaitingAttention: boolean }): StatusKey {
  if (summary.status === 'solved') return 'solved'
  if (summary.status === 'candidate') return 'candidate'
  if (summary.solverRunning) return 'running'
  if (summary.status === 'waiting_remote') return 'waiting'
  if (summary.awaitingAttention) return 'waiting'
  if (summary.status === 'paused') return 'paused'
  if (summary.status === 'queued') return 'queued'
  if (summary.status === 'creating') return 'running'
  if (summary.status === 'solving') return 'paused'
  if (summary.status === 'error') return 'error'
  return 'staged'
}

export function formatToolArgs(argumentsText: string): string {
  try {
    return JSON.stringify(JSON.parse(argumentsText || '{}'), null, 2)
  } catch {
    return argumentsText || ''
  }
}

export function timelineFromSnapshotMessages(timeline: TimelineEntry[] | undefined): TimelineEntry[] {
  return Array.isArray(timeline) ? timeline : []
}

export function baseName(filePath: string): string {
  const parts = filePath.replaceAll('\\', '/').split('/')
  return parts[parts.length - 1] || filePath
}

export function fileBaseName(fileName: string): string {
  const index = fileName.lastIndexOf('.')
  return index > 0 ? fileName.slice(0, index) : fileName
}
