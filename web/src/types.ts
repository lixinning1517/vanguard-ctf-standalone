export type Theme = 'dark' | 'light'
export type ViewMode = 'grid' | 'list'
export type SortKey = 'updated' | 'created' | 'points' | 'title' | 'status'
export type StatusKey = 'staged' | 'queued' | 'running' | 'waiting' | 'paused' | 'candidate' | 'solved' | 'error'
export type RightTab = 'details' | 'progress' | 'files' | 'results' | 'usage'

export type ModelSelection = { provider: string; model: string; reasoningEffort?: string }

export interface Attachment {
  name: string
  file: string
  size: number
  sha256?: string
}

export interface UsageValues {
  requestStats?: { reported: number; estimated: number; failed: number; timedOut: number; cancelled: number; updatedAt?: string }
  modelCalls: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  activeMs: number
  running?: boolean
  sessions?: number
}

export interface ToolActivity {
  id: string
  name: string
  status: 'running' | 'done' | 'error'
  at: string
  durationMs?: number
}

export interface SessionActivity {
  running: boolean
  lastTool: ToolActivity | null
  lastAssistant: { at: string; text: string } | null
  lastEventAt: string | null
  lastEventSeq: number
}

export interface Challenge {
  id: string
  category: string
  title: string
  dirName: string
  relativeDir: string
  description: string
  status: string
  needsRemote: boolean | null
  hasAttachments: boolean
  attachments: Attachment[]
  source: string
  platformId: string | null
  points: number | null
  tags: string[]
  archived: boolean
  solverSessionId: string | null
  solverRunning: boolean
  solverStartedAt: string | null
  awaitingAttention: boolean
  candidateFlag: string | null
  candidateEvidence: string | null
  candidateAt: string | null
  finalFlag: string | null
  confirmedBy?: string | null
  submissionStatus?: string | null
  solvedAt: string | null
  remoteRequired: boolean
  remoteText: string | null
  remoteReason: string | null
  customNotes: string
  currentModel: ModelSelection | null
  modelError: { shortMessage?: string; message?: string } | null
  error: string | null
  createdAt: string
  updatedAt: string
  files: { hasWp?: boolean; hasScripts?: boolean; hasFlag?: boolean }
  usage: UsageValues | null
  activity: SessionActivity | null
  sessionExists: boolean
  appWorkspaceId?: string | null
}

export interface AppState {
  initialized: boolean
  root: string
  updatedAt?: string
  categories: string[]
  challenges: Challenge[]
  engine?: { sseEnabled?: boolean; rev?: string; pluginVersion?: string }
  agentStats?: { running?: number; queued?: number; staged?: number; paused?: number; total?: number; maxConcurrentAgents?: number }
}

export interface WorkspaceChallengeSummary {
  id: string
  title: string
  category: string
  status: string
  solverRunning: boolean
  awaitingAttention: boolean
  archived: boolean
  updatedAt: string | null
}

export interface Workspace {
  id: string
  name: string
  root: string
  icon: string
  color: string
  archived: boolean
  createdAt: string
  lastOpenedAt: string
  active?: boolean
  switchLocked?: boolean
  loadError?: string
  archivedCount?: number
  challenges?: WorkspaceChallengeSummary[]
  counts?: { total: number; solved: number; running: number }
  usage?: UsageValues
}

export interface Overview {
  ok: boolean
  initialized: boolean
  activeWorkspace: Workspace | null
  state: AppState | null
  usage?: UsageValues | null
  model?: { selection: ModelSelection; configured: boolean }
  error?: string
  serverTime?: string
}

export interface WorkspacesResponse {
  ok: boolean
  activeId: string | null
  workspaces: Workspace[]
  recoveryWarning?: string
}

export interface WorkspaceCreateInput {
  name?: string
  root: string
  icon?: string
  color?: string
  openExisting?: boolean
  registerOnly?: boolean
}

export interface TimelineUser {
  kind: 'user'
  seq: number
  at: string
  id: string
  text: string
  source?: { kind?: string; [key: string]: unknown }
}

export interface TimelineAssistant {
  kind: 'assistant'
  seq: number
  at: string
  id: string
  text: string
  step?: number
  toolCalls?: Array<{ id: string; name: string }>
}

export interface TimelineTool {
  kind: 'tool'
  seq: number
  at: string
  id: string
  name: string
  arguments: string
  step?: number
  status: 'running' | 'done' | 'error'
  startedAt?: string
  finishedAt?: string
  durationMs?: number
  result?: string
  isError?: boolean
  fileChanges?: Array<{ path: string; action: string }>
}

export interface TimelineTurnEnd {
  kind: 'turn-end'
  seq: number
  at: string
  reason: { kind?: string; note?: string; error?: { message?: string }; [key: string]: unknown } | null
}

export type TimelineEntry = TimelineUser | TimelineAssistant | TimelineTool | TimelineTurnEnd

export interface ChatMessage {
  role: string
  content: string
  tool_call_id?: string
  tool_calls?: Array<{ id: string; name: string; arguments: string }>
}

export interface SessionSnapshot {
  ok: boolean
  id: string
  title: string
  status: string
  running: boolean
  model: ModelSelection
  usage: UsageValues
  timeline: TimelineEntry[]
  eventSeq: number
  streaming: string
  messages: ChatMessage[]
  challengeId?: string | null
  appWorkspaceId?: string | null
  budget?: { modelCalls?: number; totalTokens?: number; activeMs?: number }
}

export interface SessionEventPayload {
  sessionId: string
  challengeId: string | null
  appWorkspaceId: string | null
  event: { type: string; data: Record<string, any> }
  at: string
}

export interface ToastMessage {
  id: number
  kind: 'info' | 'success' | 'error' | 'warning'
  text: string
}

export interface FileNode {
  name: string
  path: string
  type: 'dir' | 'file'
  size?: number
  extension?: string
  kind?: 'text' | 'image' | 'binary'
  children?: FileNode[]
}

export interface FileTreeResponse {
  ok: boolean
  root: string
  title: string
  nodes: FileNode[]
  count: number
  truncated: boolean
  generatedAt: string
}

export type FilePreview =
  | { ok: true; type: 'text'; name: string; path: string; size: number; truncated: boolean; language: string; content: string }
  | { ok: true; type: 'image'; name: string; path: string; size: number; mime: string; dataBase64: string }
  | { ok: true; type: 'binary'; name: string; path: string; size: number; reason: string }

export interface WpResponse {
  ok: boolean
  title: string
  flag: string
  wp: string
  hasWp: boolean
  description: string
}

export interface HealthInfo {
  ok: boolean
  version?: string
  home?: string
  mcp?: { ready: boolean; tools: number }
  model?: ModelSelection
}

export interface SandboxStatus {
  ok: boolean
  mode: 'local' | 'blocked'
  localAuthorized: boolean
  savedCredentialsPresent?: boolean
  reason?: string
}

export interface BrokerQuotaInfo {
  maxConcurrentRequests: number
  maxRequestsPerMinute: number
  maxRequestsPerDay: number
  maxTokensPerRequest: number
  maxTokensPerDay: number
}

export interface BrokerUsageInfo {
  activeRequests: number
  callsLastMinute: number
  calls24h: number
  tokens24h: number
}

export interface BrokerInfo {
  supported: boolean
  available: boolean
  isolationVerified: boolean
  reason: string
  detail: string
  serviceAccount: string
  httpsOnly: boolean
  quota: BrokerQuotaInfo | null
  usage: BrokerUsageInfo | null
}

export interface ProviderInfo {
  id: string
  name: string
  baseURL: string
  apiKeyEnv?: string
  keySource?: 'broker' | 'session' | 'saved' | 'environment' | 'none'
  hasKey: boolean
  hasSavedKey?: boolean
  hasSessionKey?: boolean
  brokerManaged?: boolean
  hasBrokerKey?: boolean
  brokerIssue?: string
  brokerBoundURL?: string
  brokerOrphaned?: boolean
  models: Array<{ id: string; name: string }>
}

export interface ModelSettings {
  limits: { sessionTokens: number; workspaceTokens: number; timeoutSeconds: number }
  default: ModelSelection
  localAuthorized?: boolean
  savedCredentialsPresent?: boolean
  broker?: BrokerInfo
  providers: ProviderInfo[]
}

declare global {
  interface Window {
    vanguardDesktop?: {
      isDesktop: boolean
      selectDirectory: () => Promise<string | null>
      openDirectory: (target: string) => Promise<{ ok: boolean; error?: string }>
      openLegacyWorkbench: () => Promise<{ ok: boolean }>
    }
  }
}
