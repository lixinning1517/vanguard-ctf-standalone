import { api } from './api'

export const isDesktop = Boolean(window.vanguardDesktop?.isDesktop)

export async function pickDirectory(): Promise<string | null> {
  if (window.vanguardDesktop?.selectDirectory) {
    try { return await window.vanguardDesktop.selectDirectory() } catch { return null }
  }
  return null
}

export async function openChallengeDirectory(challengeId: string): Promise<void> {
  await api.post('/host/open-dir', { challengeId })
}

export async function openWorkspaceDirectory(workspace: { id: string; root: string }): Promise<void> {
  if (window.vanguardDesktop?.openDirectory) {
    const result = await window.vanguardDesktop.openDirectory(workspace.root)
    if (!result.ok) throw new Error(result.error || '无法打开目录')
    return
  }
  await api.post('/host/open-dir', { workspaceId: workspace.id })
}

export async function openLegacyWorkbench(): Promise<void> {
  if (window.vanguardDesktop?.openLegacyWorkbench) {
    await window.vanguardDesktop.openLegacyWorkbench()
    return
  }
  window.open(window.vanguardHttp.legacyLink(), '_blank', 'noopener,noreferrer')
}

export function downloadTextFile(filename: string, content: string, mime = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime })
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 1000)
}
