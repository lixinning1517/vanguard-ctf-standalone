import type { FilePreview, FileTreeResponse, HealthInfo, ModelSettings, Overview, SandboxStatus, SessionSnapshot, WorkspacesResponse, WpResponse } from './types'

export class ApiError extends Error {
  status: number
  code?: string
  data?: any

  constructor(message: string, status: number, code?: string, data?: any) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.data = data
  }
}

async function request<T>(path: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs ?? 30000)
  try {
    const response = await window.vanguardHttp.request(path, {
      ...options,
      headers: {
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
      signal: controller.signal,
    })
    let data: any = null
    try { data = await response.json() } catch { /* non-JSON error */ }
    if (!response.ok || data?.ok === false) {
      const message = data?.error || data?.message || `请求失败（HTTP ${response.status}）`
      throw new ApiError(message, response.status, data?.code, data)
    }
    return data as T
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError('请求超时，请稍后重试', 408, 'timeout')
    }
    throw new ApiError(error instanceof Error ? error.message : String(error), 0, 'network')
  } finally {
    window.clearTimeout(timeout)
  }
}

export const api = {
  get<T>(path: string, timeoutMs?: number) {
    return request<T>(path, { timeoutMs })
  },
  post<T>(path: string, body: unknown = {}, timeoutMs?: number) {
    return request<T>(path, { method: 'POST', body: JSON.stringify(body), timeoutMs })
  },
  workspaces() {
    return request<WorkspacesResponse>('/host/workspaces')
  },
  overview() {
    return request<Overview>('/host/overview')
  },
  session(id: string) {
    return request<SessionSnapshot>(`/host/session?id=${encodeURIComponent(id)}`)
  },
  health() {
    return request<HealthInfo>('/health')
  },
  sandboxStatus() {
    return request<SandboxStatus>('/app/sandbox/status')
  },
  enableWsl2Support() {
    return request<{
      ok: boolean
      started?: boolean
      alreadyAvailable?: boolean
      requiresRestart?: boolean
      message?: string
      status?: SandboxStatus
    }>('/app/sandbox/enable-wsl', { method: 'POST', body: JSON.stringify({}), timeoutMs: 240000 })
  },
  importBundledSandbox() {
    return request<{
      ok: boolean
      started?: boolean
      imported?: boolean
      alreadyImported?: boolean
      message?: string
      error?: string
      status?: SandboxStatus
    }>('/app/sandbox/import-bundled', { method: 'POST', body: JSON.stringify({}), timeoutMs: 60000 })
  },
  settings() {
    return request<{ ok: boolean; model: ModelSettings }>('/host/settings')
  },
  saveModelSettings(payload: unknown) {
    return request<{ ok: boolean; model: ModelSettings }>('/host/settings/model', { method: 'POST', body: JSON.stringify(payload) })
  },
  discoverModels(payload: { provider: string; baseURL: string; apiKey?: string; confirmPreviousBaseURL?: string }) {
    return request<{ ok: boolean; ids: string[]; partial: boolean }>('/host/settings/model/discover', {
      method: 'POST', body: JSON.stringify(payload), timeoutMs: 15000,
    })
  },
  testModel(payload: { provider: string; model: string }) {
    return request<{ ok: boolean; preview?: string; latencyMs?: number; error?: string }>('/host/settings/model/test', {
      method: 'POST', body: JSON.stringify(payload), timeoutMs: 30000,
    })
  },
  files(challengeId: string) {
    return request<FileTreeResponse>(`/host/challenge/files?challengeId=${encodeURIComponent(challengeId)}`)
  },
  file(challengeId: string, filePath: string) {
    return request<FilePreview>(`/host/challenge/file?challengeId=${encodeURIComponent(challengeId)}&path=${encodeURIComponent(filePath)}`)
  },
  wp(challengeId: string) {
    return request<WpResponse>(`/host/challenge/wp?id=${encodeURIComponent(challengeId)}`)
  },
  exportWp(challengeId: string) {
    return request<{ ok: boolean; filename: string; content: string }>(`/host/challenge/export?challengeId=${encodeURIComponent(challengeId)}`)
  },
  verifyFlag(challengeId: string, verdict: 'correct' | 'incorrect') {
    return request<{ ok: boolean }>('/ctf-plugin/api/challenge/verify', {
      method: 'POST', body: JSON.stringify({ challengeId, verdict }),
    })
  },
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
