import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { McpClient } from './mcp.mjs'
import { guestToHostPath, hostToGuestPath, resolveMcpPathArgs } from './paths.mjs'

const DEFAULT_IMAGE = 'vanguard-ctf-sandbox:0.4'
const DEFAULT_WSL_DISTRO = 'vanguard-ctf-box'
const WSL_IMPORT_TIMEOUT_MS = 20 * 60 * 1000
const WSL_KERNEL_CACHE_MS = 5000
const WSL_DISTRO_CACHE_MS = 5000
const BUNDLED_ROOTFS_NAMES = ['vanguard-rootfs.tar.gz', 'vanguard-rootfs.tar']

function shellQuote(value) {
  return "'" + String(value ?? '').replace(/'/g, "'\\''") + "'"
}

function decodeWslBuffer(buf) {
  if (typeof buf === 'string') return buf
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || [])
  return (raw.includes(0) ? raw.toString('utf16le') : raw.toString('utf8')).replace(/\u0000/g, '')
}

function normalizePreferredMode(value) {
  const raw = String(value || 'auto').trim().toLowerCase()
  if (!raw || raw === 'auto') return 'auto'
  if (['off', 'local', 'disabled', 'none'].includes(raw)) return 'local'
  if (raw === 'docker' || raw === 'wsl') return raw
  return 'invalid'
}

/**
 * Parse the localized output of `wsl.exe --version` / `wsl.exe --status`.
 * Returns a machine-readable status without throwing on missing WSL.
 */
export function parseWslKernelStatusOutput(input) {
  const text = String(input ?? '').replace(/\u0000/g, '').replace(/\r/g, '').trim()
  const kernelMatch = text.match(/(?:Kernel version|内核版本|WSL\s*2\s*内核版本)\s*[:：]\s*([^\n]+)/i)
  let kernelVersion = kernelMatch ? kernelMatch[1].trim().split(/\s+/)[0] : ''
  kernelVersion = kernelVersion.replace(/[),;]+$/g, '')
  const wslMatch = text.match(/(?:WSL version|WSL\s*版本|WSL版本)\s*[:：]\s*([0-9][0-9A-Za-z.+_-]*)/i)
  const defaultMatch = text.match(/(?:Default Version|默认版本)\s*[:：]\s*([0-9]+)/i)
  const defaultVersion = defaultMatch ? Number(defaultMatch[1]) : null
  const wslVersion = wslMatch ? wslMatch[1] : ''
  const unavailable = /(?:not installed|未安装|尚未安装)/i.test(text)
  const available = Boolean(kernelVersion) && !/(?:not installed|未安装|尚未安装)/i.test(kernelMatch?.[0] || '')
  let reason = ''
  if (!available) {
    if (unavailable) reason = 'wsl_not_installed'
    else if (/(?:kernel|内核)/i.test(text)) reason = 'wsl_kernel_missing_or_outdated'
    else reason = 'wsl_kernel_status_unavailable'
  }
  return {
    available,
    installed: Boolean(wslVersion || defaultVersion !== null || available || kernelVersion),
    kernelVersion,
    wslVersion,
    defaultVersion,
    reason,
    raw: text.slice(0, 2000),
  }
}

/** Probe whether the Windows WSL2 kernel is available (safe on non-Windows). */
export function detectWslKernelStatus({ timeoutMs = 8000 } = {}) {
  const base = {
    platform: process.platform,
    isWindows: process.platform === 'win32',
    installed: false,
    available: false,
    kernelVersion: '',
    wslVersion: '',
    defaultVersion: null,
    reason: 'not_windows',
    raw: '',
    command: '',
  }
  if (process.platform !== 'win32') return base
  const attempts = []
  for (const args of [['--version'], ['--status']]) {
    let code = 0
    let text = ''
    try {
      const raw = execFileSync('wsl.exe', args, {
        timeout: timeoutMs,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      text = decodeWslBuffer(raw)
    } catch (error) {
      code = Number.isInteger(error?.status) ? error.status : -1
      const parts = [decodeWslBuffer(error?.stdout), decodeWslBuffer(error?.stderr)]
      if (!parts.some(Boolean)) parts.push(String(error?.message ?? error ?? ''))
      text = parts.filter(Boolean).join('\n')
    }
    const parsed = parseWslKernelStatusOutput(text)
    attempts.push({ args, code, text, parsed })
    if (parsed.available) {
      return {
        ...base,
        ...parsed,
        platform: 'win32',
        isWindows: true,
        installed: true,
        command: 'wsl.exe ' + args.join(' '),
      }
    }
  }
  const installed = attempts.some(item => item.parsed.installed)
  const reasons = attempts.map(item => item.parsed.reason).filter(Boolean)
  const firstKernel = attempts.find(item => item.parsed.kernelVersion)
  const noWsl = attempts.some(item => /(?:not installed|未安装|尚未安装)/i.test(item.text))
  return {
    ...base,
    platform: 'win32',
    isWindows: true,
    installed,
    available: false,
    kernelVersion: firstKernel?.parsed.kernelVersion || '',
    wslVersion: attempts.map(item => item.parsed.wslVersion).find(Boolean) || '',
    defaultVersion: attempts.map(item => item.parsed.defaultVersion).find(value => value !== null) ?? null,
    reason: noWsl && !installed
      ? 'wsl_not_installed'
      : (reasons.includes('wsl_kernel_missing_or_outdated') ? 'wsl_kernel_missing_or_outdated' : 'wsl_kernel_status_unavailable'),
    raw: attempts.map(item => item.text.trim()).filter(Boolean).join('\n---\n').slice(0, 2000),
    command: 'wsl.exe --version / --status',
  }
}

/** List registered WSL distributions; never throws when WSL is absent. */
export function listInstalledWslDistros({ timeoutMs = 5000 } = {}) {
  if (process.platform !== 'win32') return []
  try {
    const raw = execFileSync('wsl.exe', ['-l', '-q'], {
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return decodeWslBuffer(raw)
      .split(/\r?\n/)
      .map(line => line.trim().replace(/^\uFEFF/, ''))
      .filter(Boolean)
      .filter(line => !/^(?:Windows Subsystem for Linux|适用于 Linux|wsl\.exe|未安装)/i.test(line))
  } catch {
    return []
  }
}

/**
 * Build the exact bubblewrap argv used by the WSL2 backend. Exported so the
 * Linux CI can run the same bwrap + setpriv arguments natively (only the
 * drvfs sources and outer WSL wrapper differ).
 */
export function buildHostBwrapArgs({
  workSource,
  presetSource,
  innerCommand = '',
  allowNetwork = true,
  shell = 'bash',
} = {}) {
  if (!workSource || !presetSource) throw new Error('workSource and presetSource are required')
  const program = shell === 'python'
    ? ['/opt/vanguard-venv/bin/python3', '-I', '/opt/vanguard/tools/vanguard_mcp.py']
    : ['/bin/bash', '-lc', innerCommand]
  return [
    'bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    // Bubblewrap's --tmpfs defaults to root-owned 0755; HOME is /tmp, so the
    // sticky 1777 mode is required for uid 1000 to write temporary files.
    '--perms', '01777', '--tmpfs', '/tmp',
    '--ro-bind', presetSource, '/opt/vanguard',
    '--bind', workSource, '/work',
    // Bind both drvfs sources before covering /run with an empty tmpfs. This
    // hides every challenge's /run/vg-*-work|preset mount point from solvers.
    '--perms', '01777', '--tmpfs', '/run',
    '--perms', '01777', '--tmpfs', '/home/ctf',
    '--setenv', 'HOME', '/tmp',
    '--setenv', 'USER', 'ctf',
    '--setenv', 'LOGNAME', 'ctf',
    '--setenv', 'DSH_HOME', '/tmp/vanguard-home',
    '--die-with-parent',
    '--chdir', '/work',
    '--unshare-pid', '--unshare-ipc', '--unshare-uts',
    ...(allowNetwork ? [] : ['--unshare-net']),
    // Do not pass --uid/--gid without --unshare-user. Drop privileges after
    // bubblewrap has finished setting up the rootfs.
    '/usr/bin/setpriv', '--reuid=1000', '--regid=1000', '--clear-groups', '--no-new-privs',
    ...program,
  ]
}

/** Capture raw child output and decode UTF-16LE WSL/PowerShell text when needed. */
function spawnCaptureRaw(file, args, { timeoutMs = 30000, env = process.env } = {}) {
  return new Promise(resolve => {
    let child
    try {
      child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env })
    } catch (error) {
      resolve({ code: -1, timedOut: false, stdout: '', stderr: String(error?.message ?? error) })
      return
    }
    const out = []
    const err = []
    let timedOut = false
    let settled = false
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({
        code,
        timedOut,
        stdout: decodeWslBuffer(Buffer.concat(out)),
        stderr: decodeWslBuffer(Buffer.concat(err)),
      })
    }
    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill() } catch { /* ignore */ }
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', chunk => out.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    child.stderr?.on('data', chunk => err.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    child.on('error', error => {
      err.push(Buffer.from(String(error?.message ?? error)))
      finish(-1)
    })
    child.on('close', code => finish(code ?? -1))
  })
}

const detectWslKernelStatusUncached = detectWslKernelStatus

/** Pick docker -> wsl (self-managed distro) -> local fallback. */
export function detectSandboxMode(preferred = process.env.VANGUARD_SANDBOX || 'auto', run = execFileSync) {
  const choice = normalizePreferredMode(preferred)
  if (choice === 'invalid') return { mode: 'blocked', reason: 'invalid_sandbox_mode' }
  if (choice === 'local') {
    return { mode: 'local', reason: 'disabled_by_config' }
  }
  const image = process.env.VANGUARD_SANDBOX_IMAGE || DEFAULT_IMAGE
  if (choice === 'docker' || choice === 'auto') {
    try {
      run('docker', ['image', 'inspect', image], { stdio: 'ignore', timeout: 2500, windowsHide: true })
      return { mode: 'docker', image, reason: '' }
    } catch {
      if (choice === 'docker') return { mode: 'blocked', reason: `docker_image_missing:${image}` }
    }
  }
  const distro = process.env.VANGUARD_SANDBOX_WSL || DEFAULT_WSL_DISTRO
  if (process.platform === 'win32' && (choice === 'wsl' || choice === 'auto')) {
    try {
      const raw = run('wsl.exe', ['-l', '-q'], {
        timeout: 2500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const distros = decodeWslBuffer(raw).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      if (distros.some(name => name.toLowerCase() === distro.toLowerCase())) return { mode: 'wsl', distro, reason: '' }
      if (choice === 'wsl') return { mode: 'blocked', reason: `wsl_distro_missing:${distro}` }
    } catch {
      if (choice === 'wsl') return { mode: 'blocked', reason: 'wsl_unavailable' }
    }
  }
  if (choice === 'wsl') return { mode: 'blocked', reason: 'wsl_unavailable' }
  return { mode: 'local', reason: 'no_sandbox_backend_ready' }
}

export class SandboxManager {
  constructor({ forkRoot, preferredMode = process.env.VANGUARD_SANDBOX || 'auto', home = '', platform = process.platform } = {}) {
    this.forkRoot = forkRoot
    this.presetDir = path.join(forkRoot, 'dsh-guosai-preset')
    this.home = home
    this.preferredMode = preferredMode
    this.platform = platform
    this.wslDistro = process.env.VANGUARD_SANDBOX_WSL || DEFAULT_WSL_DISTRO
    this.info = detectSandboxMode(preferredMode)
    this.localAuthorized = false
    this.containers = new Map()
    this.wslMounts = new Map()
    this._wslKernelCache = null
    this._wslDistrosCache = null
    this._wslImportPromise = null
    this.wslImport = {
      inProgress: false,
      startedAt: null,
      finishedAt: null,
      ok: null,
      error: '',
      message: '',
      trigger: '',
    }
  }

  isSandboxed() {
    return this.info.mode === 'docker' || this.info.mode === 'wsl'
  }

  // Permission belongs to this running host only. Never restore it from a workspace.
  authorizeLocal() {
    if (this.info.mode !== 'local') {
      throw Object.assign(new Error('当前模式不允许本地执行'), { code: 'local_mode_disabled', statusCode: 409 })
    }
    this.checkLocalConfig()
    this.localAuthorized = true
  }

  checkLocalConfig() {
    // A shell running as the user can read any plaintext credentials on disk.
    // Refuse local execution even with consent if our config contains a key.
    const file = path.join(this.home, 'providers.json')
    let safe = false
    try {
      const config = JSON.parse(fs.readFileSync(file, 'utf8'))
      safe = Array.isArray(config.providers) && config.providers.every(p => !p.apiKey && !p.sealedKey)
    } catch (error) { safe = error.code === 'ENOENT' }
    if (!safe) {
      throw Object.assign(new Error('providers.json 含有密钥或无法安全读取。请使用沙盒，或清除已保存的密钥并改用环境变量。'), {
        code: 'local_credentials_present', statusCode: 403,
      })
    }
  }

  assertExecutionAllowed() {
    if (this.isSandboxed()) return
    if (this.info.mode !== 'local') {
      throw Object.assign(new Error('指定沙盒不可用，已阻止执行（' + this.info.reason + '）。请修复配置并重启应用。'), {
        code: 'sandbox_unavailable', statusCode: 409,
      })
    }
    if (!this.localAuthorized) {
      throw Object.assign(new Error('本地执行没有沙盒隔离。请先确认风险，或启用沙盒。'), {
        code: 'local_consent_required', statusCode: 403,
      })
    }
    this.checkLocalConfig()
  }

  describe() {
    return { ...this.info, presetDir: this.presetDir, image: this.info.image || '', distro: this.info.distro || '' }
  }

  preferredKind() {
    return normalizePreferredMode(this.preferredMode)
  }

  detectWslKernelStatus({ force = false } = {}) {
    const now = Date.now()
    if (!force && this._wslKernelCache && now - this._wslKernelCache.at < WSL_KERNEL_CACHE_MS) {
      return this._wslKernelCache.value
    }
    const value = this.platform === 'win32'
      ? detectWslKernelStatusUncached()
      : {
        platform: this.platform,
        isWindows: false,
        installed: false,
        available: false,
        kernelVersion: '',
        wslVersion: '',
        defaultVersion: null,
        reason: 'not_windows',
        raw: '',
        command: '',
      }
    this._wslKernelCache = { at: now, value }
    return value
  }

  listWslDistros({ force = false } = {}) {
    const now = Date.now()
    if (!force && this._wslDistrosCache && now - this._wslDistrosCache.at < WSL_DISTRO_CACHE_MS) {
      return this._wslDistrosCache.value
    }
    const value = this.platform === 'win32' ? listInstalledWslDistros() : []
    this._wslDistrosCache = { at: now, value }
    return value
  }

  /** Locate the offline WSL2 rootfs shipped next to the app. */
  bundledRootfsInfo() {
    const runtimeDir = path.join(this.forkRoot || '', 'runtime')
    for (const name of BUNDLED_ROOTFS_NAMES) {
      const candidate = path.join(runtimeDir, name)
      try {
        const stat = fs.statSync(candidate)
        if (stat.isFile() && stat.size > 0) {
          return {
            exists: true,
            path: candidate,
            filename: name,
            sizeBytes: stat.size,
            compressed: name.endsWith('.gz'),
          }
        }
      } catch { /* try the next candidate */ }
    }
    return { exists: false, path: '', filename: '', sizeBytes: 0, compressed: false }
  }

  wslImportInstallDir() {
    const localAppData = process.env.LOCALAPPDATA
      || (process.env.USERPROFILE
        ? path.join(process.env.USERPROFILE, 'AppData', 'Local')
        : path.join(os.homedir(), 'AppData', 'Local'))
    return path.join(localAppData, 'VanguardCTF', 'wsl-box')
  }

  /** Complete UI/API status snapshot for sandbox setup and offline import. */
  sandboxStatus() {
    const kernel = this.detectWslKernelStatus()
    const distros = this.listWslDistros()
    const distroName = this.wslDistro
    const distroExists = distros.some(name => String(name).toLowerCase() === distroName.toLowerCase())
    const rootfs = this.bundledRootfsInfo()
    const preferred = this.preferredKind()
    const mode = this.info.mode
    const importing = Boolean(this.wslImport.inProgress)
    const setupRecommended = this.platform === 'win32' && ['local', 'blocked'].includes(mode)
      && (preferred === 'auto' || preferred === 'wsl')
    return {
      ok: true,
      platform: this.platform,
      isWindows: this.platform === 'win32',
      mode,
      localAuthorized: mode === 'local' && this.localAuthorized,
      reason: this.info.reason || '',
      preferredMode: preferred,
      image: this.info.image || '',
      distro: distroName,
      distroExists,
      wslDistros: distros,
      wsl: {
        available: Boolean(kernel.available),
        installed: Boolean(kernel.installed),
        kernelVersion: kernel.kernelVersion || '',
        wslVersion: kernel.wslVersion || '',
        defaultVersion: kernel.defaultVersion ?? null,
        reason: kernel.reason || '',
        raw: kernel.raw || '',
      },
      bundledRootfs: {
        exists: Boolean(rootfs.exists),
        path: rootfs.path || '',
        filename: rootfs.filename || '',
        sizeBytes: rootfs.sizeBytes || 0,
        compressed: Boolean(rootfs.compressed),
      },
      import: {
        inProgress: importing,
        startedAt: this.wslImport.startedAt || null,
        finishedAt: this.wslImport.finishedAt || null,
        ok: this.wslImport.ok,
        error: this.wslImport.error || '',
        message: this.wslImport.message || '',
        trigger: this.wslImport.trigger || '',
        installDir: this.wslImportInstallDir(),
      },
      setupRecommended,
      canEnableWsl2: this.platform === 'win32' && !kernel.available,
      canImportBundled: setupRecommended && Boolean(kernel.available)
        && Boolean(rootfs.exists) && !distroExists && !importing,
    }
  }

  _checkBundledWslImport({ force = false } = {}) {
    const failed = (reason, message, extra = {}) => ({ ok: false, reason, message, ...extra })
    if (this.platform !== 'win32') {
      return failed('not_windows', '离线 WSL2 沙盒仅支持 Windows。')
    }
    if (this.info.mode === 'wsl') {
      return {
        ok: true,
        alreadyImported: true,
        distro: this.wslDistro,
        rootfs: this.bundledRootfsInfo(),
        installDir: this.wslImportInstallDir(),
      }
    }
    if (!force && this.info.mode === 'docker') {
      return failed('docker_active', 'Docker 沙盒已启用；未自动导入 WSL2 分发版。')
    }
    if (!['auto', 'wsl'].includes(this.preferredKind())) {
      return failed('sandbox_disabled_by_config', '沙盒已被环境变量关闭；未自动导入 WSL2 分发版。')
    }
    const distros = this.listWslDistros({ force: true })
    if (distros.some(name => String(name).toLowerCase() === this.wslDistro.toLowerCase())) {
      return {
        ok: true,
        alreadyImported: true,
        distro: this.wslDistro,
        rootfs: this.bundledRootfsInfo(),
        installDir: this.wslImportInstallDir(),
      }
    }
    const kernel = this.detectWslKernelStatus({ force: true })
    if (!kernel.available) {
      return failed('wsl_kernel_unavailable', '当前 Windows 尚未启用/安装 WSL2 内核，无法导入离线沙盒。请先开启 Windows 内置 Linux 沙盒支持。', { kernel })
    }
    const rootfs = this.bundledRootfsInfo()
    if (!rootfs.exists) {
      return failed('bundled_rootfs_missing', '未找到内置离线 WSL2 rootfs（runtime/vanguard-rootfs.tar.gz 或 .tar）。')
    }
    return {
      ok: true,
      alreadyImported: false,
      distro: this.wslDistro,
      rootfs,
      kernel,
      installDir: this.wslImportInstallDir(),
    }
  }

  /**
   * Import the bundled rootfs into a user-scoped WSL2 distribution. Safe to
   * call at startup: preconditions run synchronously and the import itself
   * runs in the background. No admin rights, network access or user action are
   * required.
   */
  ensureBundledWslImported({ force = false, trigger = 'auto' } = {}) {
    if (this._wslImportPromise) return this._wslImportPromise
    const check = this._checkBundledWslImport({ force })
    if (!check.ok) {
      return Promise.resolve({ ...check, skipped: true, status: this.sandboxStatus() })
    }
    if (check.alreadyImported) {
      if (this.info.mode !== 'wsl') {
        this.info = { mode: 'wsl', distro: check.distro, reason: '' }
        this._wslKernelCache = null
        this._wslDistrosCache = null
        console.log(`[sandbox] switched to existing WSL2 distro: ${check.distro}`)
      }
      return Promise.resolve({
        ok: true,
        alreadyImported: true,
        skipped: true,
        distro: check.distro,
        mode: this.info.mode,
        status: this.sandboxStatus(),
      })
    }
    this.wslImport = {
      inProgress: true,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      ok: null,
      error: '',
      message: `正在导入离线 WSL2 沙盒（${check.distro}，首次导入需要一些时间）…`,
      trigger,
    }
    console.log(`[sandbox] importing bundled WSL2 rootfs (${check.rootfs.filename}) -> ${check.distro} at ${check.installDir}`)
    const promise = this._runBundledWslImport(check)
    this._wslImportPromise = promise
    promise.finally(() => {
      if (this._wslImportPromise === promise) this._wslImportPromise = null
    }).catch(() => {})
    return promise
  }

  async _runBundledWslImport(check) {
    const started = Date.now()
    try {
      fs.mkdirSync(check.installDir, { recursive: true })
      const result = await this._spawnWslImport([
        '--import', check.distro, check.installDir, check.rootfs.path, '--version', '2',
      ], { timeoutMs: WSL_IMPORT_TIMEOUT_MS })
      if (result.timedOut) {
        throw new Error(`wsl --import 超时（${Math.round(WSL_IMPORT_TIMEOUT_MS / 60000)} 分钟）`)
      }
      if (result.code !== 0) {
        const detail = [result.stderr, result.stdout]
          .map(text => String(text || '').trim())
          .filter(Boolean)
          .join('\n')
          .slice(0, 1200)
        throw new Error(detail || `wsl --import 退出码 ${result.code}`)
      }
      const distros = this.listWslDistros({ force: true })
      if (!distros.some(name => String(name).toLowerCase() === check.distro.toLowerCase())) {
        throw new Error(`wsl --import 已结束，但未检测到 WSL 分发版 ${check.distro}`)
      }
      this.info = { mode: 'wsl', distro: check.distro, reason: '' }
      this._wslKernelCache = null
      this._wslDistrosCache = null
      this.wslImport = {
        ...this.wslImport,
        inProgress: false,
        finishedAt: new Date().toISOString(),
        ok: true,
        error: '',
        message: `离线 WSL2 沙盒已导入：${check.distro}（${check.rootfs.filename}）`,
      }
      console.log(`[sandbox] bundled WSL2 rootfs imported in ${((Date.now() - started) / 1000).toFixed(1)}s; mode=wsl distro=${check.distro}`)
      return { ok: true, imported: true, mode: 'wsl', distro: check.distro, durationMs: Date.now() - started }
    } catch (error) {
      const message = String(error?.message ?? error)
      this.wslImport = {
        ...this.wslImport,
        inProgress: false,
        finishedAt: new Date().toISOString(),
        ok: false,
        error: message.slice(0, 2000),
        message: '离线 WSL2 沙盒导入失败',
      }
      console.error('[sandbox] bundled WSL2 import failed:', message)
      return { ok: false, error: message, durationMs: Date.now() - started }
    }
  }

  _spawnWslImport(args, { timeoutMs = WSL_IMPORT_TIMEOUT_MS } = {}) {
    return spawnCaptureRaw('wsl.exe', args, { timeoutMs })
  }

  _runPowerShell(script, { timeoutMs = 180000 } = {}) {
    return spawnCaptureRaw('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script,
    ], { timeoutMs })
  }

  /** Launch the Windows built-in WSL2 enable/install flow with one UAC prompt. */
  async installWsl2Support() {
    if (this.platform !== 'win32') throw new Error('WSL2 仅支持 Windows')
    const kernel = this.detectWslKernelStatus({ force: true })
    if (kernel.available) {
      return { ok: true, alreadyAvailable: true, message: 'WSL2 内核已可用，无需重复安装。' }
    }
    const script = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      "$ErrorActionPreference = 'Stop'",
      'try {',
      "  Start-Process wsl.exe -Verb RunAs -ArgumentList '--install --no-distribution'",
      '} catch {',
      '  [Console]::Error.WriteLine($_.Exception.Message)',
      '  exit 1',
      '}',
    ].join('\n')
    const result = await this._runPowerShell(script, { timeoutMs: 180000 })
    if (result.timedOut) throw new Error('等待 Windows 提权确认超时（180 秒）')
    if (result.code !== 0) {
      const detail = [result.stderr, result.stdout]
        .map(text => String(text || '').trim())
        .filter(Boolean)
        .join('\n')
        .slice(0, 1200)
      throw new Error(detail || `PowerShell 启动失败（exit ${result.code}）`)
    }
    this._wslKernelCache = null
    return {
      ok: true,
      started: true,
      requiresRestart: true,
      message: '已发起 WSL2 安装/启用。请在 UAC 提示中确认；安装完成后重启电脑，届时会自动导入离线 Linux 沙盒。',
    }
  }

  _challengeKey(challengeRoot) {
    return crypto.createHash('sha1').update(path.resolve(challengeRoot).toLowerCase()).digest('hex').slice(0, 12)
  }

  _containerName(challengeRoot, allowNetwork) {
    return 'vg_solver_' + this._challengeKey(challengeRoot) + (allowNetwork ? '' : '_offline')
  }

  dockerRunArgs(challengeRoot, { allowNetwork = true, allowPtrace = false, name = '' } = {}) {
    const root = path.resolve(challengeRoot)
    return [
      'run', '-d', '--rm', '--name', name || this._containerName(root, allowNetwork) + (allowPtrace === true ? '_debug' : ''),
      '--cpus', '2', '--memory', '4g', '--pids-limit', '256',
      '--security-opt', 'no-new-privileges',
      '--cap-drop', 'ALL',
      ...(allowPtrace === true ? ['--cap-add', 'SYS_PTRACE'] : []),
      '--network', allowNetwork ? 'bridge' : 'none',
      '-v', `${root}:/work:rw`,
      '-v', `${this.presetDir}:/opt/vanguard:ro`,
      '-w', '/work',
      this.info.image || DEFAULT_IMAGE,
      'sleep', 'infinity',
    ]
  }

  ensureDockerContainer(challengeRoot, { allowNetwork = true, allowPtrace = false } = {}) {
    if (this.info.mode !== 'docker') throw new Error('Docker sandbox backend is not active')
    const root = path.resolve(challengeRoot)
    const debug = allowPtrace === true
    const key = root.toLowerCase() + '|' + (allowNetwork ? 'net' : 'off') + (debug ? '|debug' : '')
    const existing = this.containers.get(key)
    if (existing) {
      try {
        const out = execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', existing.name], {
          encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
        if (out === 'true') return existing.name
      } catch { /* recreate below */ }
      this.containers.delete(key)
    }
    const name = this._containerName(root, allowNetwork) + (debug ? '_debug' : '')
    if (debug) console.warn('[sandbox] explicit SYS_PTRACE requested for ' + name)
    try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 10000, windowsHide: true }) } catch { /* ignore stale container */ }
    const args = this.dockerRunArgs(root, { allowNetwork, allowPtrace, name })
    execFileSync('docker', args, { stdio: 'ignore', timeout: 20000, windowsHide: true })
    this.containers.set(key, { name, allowNetwork, challengeRoot: root })
    return name
  }

  _wslMountspec(challengeRoot) {
    const hash = this._challengeKey(challengeRoot)
    return {
      hash,
      workMount: `/run/vg-${hash}-work`,
      presetMount: `/run/vg-${hash}-preset`,
      winWork: path.resolve(challengeRoot).replaceAll('\\', '/'),
      winPreset: this.presetDir.replaceAll('\\', '/'),
    }
  }

  _wslInvocation(challengeRoot, innerCommand, { allowNetwork = true, shell = 'bash' } = {}) {
    if (this.info.mode !== 'wsl') throw new Error('WSL sandbox backend is not active')
    const mounts = this._wslMountspec(challengeRoot)
    this.wslMounts.set(mounts.hash, mounts)
    const bwrapArgs = buildHostBwrapArgs({
      workSource: mounts.workMount,
      presetSource: mounts.presetMount,
      innerCommand,
      allowNetwork,
      shell,
    })
    const bwrap = bwrapArgs.map(shellQuote).join(' ')
    const script = [
      `mkdir -p ${shellQuote(mounts.workMount)} ${shellQuote(mounts.presetMount)}`,
      `mountpoint -q ${shellQuote(mounts.presetMount)} || mount -t drvfs ${shellQuote(mounts.winPreset)} ${shellQuote(mounts.presetMount)} -o ro`,
      `mountpoint -q ${shellQuote(mounts.workMount)} || mount -t drvfs ${shellQuote(mounts.winWork)} ${shellQuote(mounts.workMount)} -o rw,uid=1000,gid=1000`,
      `exec ${bwrap}`,
    ].join(' && ')
    return { command: 'wsl.exe', args: ['-d', this.info.distro, '-u', 'root', '--', '/bin/bash', '-c', script] }
  }

  _spawnCollect(file, args, timeoutMs, signal) {
    return new Promise((resolve) => {
      const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false
      const finish = (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { signal?.removeEventListener('abort', onAbort) } catch { /* ignore */ }
        resolve({ code, stdout, stderr, timedOut })
      }
      const onAbort = () => { try { child.kill() } catch { /* ignore */ } }
      const timer = setTimeout(() => { timedOut = true; try { child.kill() } catch { /* ignore */ } }, timeoutMs)
      timer.unref?.()
      signal?.addEventListener('abort', onAbort, { once: true })
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', chunk => { if (stdout.length < 400000) stdout += chunk })
      child.stderr?.on('data', chunk => { if (stderr.length < 200000) stderr += chunk })
      child.on('error', error => { stderr += String(error?.message ?? error); finish(-1) })
      child.on('close', code => finish(code ?? -1))
    })
  }

  /** Execute a bash command inside the per-challenge sandbox. */
  execBash(challengeRoot, command, { timeoutMs = 120000, signal, allowNetwork = true } = {}) {
    if (this.info.mode === 'docker') {
      const container = this.ensureDockerContainer(challengeRoot, { allowNetwork })
      return this._spawnCollect('docker', ['exec', '-i', '-w', '/work', container, '/bin/bash', '-lc', command], timeoutMs, signal)
    }
    if (this.info.mode === 'wsl') {
      const invocation = this._wslInvocation(challengeRoot, command, { allowNetwork, shell: 'bash' })
      return this._spawnCollect(invocation.command, invocation.args, timeoutMs, signal)
    }
    throw new Error('Sandbox is not active; the caller should use the local executor')
  }

  /** Spawn configuration for a per-challenge MCP stdio process inside the sandbox. */
  mcpLaunchSpec(challengeRoot, { allowNetwork = true } = {}) {
    if (this.info.mode === 'docker') {
      const container = this.ensureDockerContainer(challengeRoot, { allowNetwork })
      return {
        command: 'docker',
        args: [
          'exec', '-i', '-w', '/work', '-e', 'DSH_HOME=/tmp/vanguard-home',
          container, '/opt/vanguard-venv/bin/python3', '-I', '/opt/vanguard/tools/vanguard_mcp.py',
        ],
      }
    }
    if (this.info.mode === 'wsl') {
      const invocation = this._wslInvocation(challengeRoot, '', { allowNetwork, shell: 'python' })
      return { command: invocation.command, args: invocation.args }
    }
    throw new Error('Sandbox is not active; use the host-wide MCP server')
  }

  createMcpClientFor(challengeRoot, { allowNetwork = true, home = this.home, logFile = '' } = {}) {
    const launch = this.mcpLaunchSpec(challengeRoot, { allowNetwork })
    return new McpClient({ ...launch, home, logFile: logFile || path.join(home || '.', 'logs', 'mcp-sandbox.log') })
  }

  disposeChallenge(challengeRoot) {
    const root = path.resolve(challengeRoot)
    for (const [key, container] of [...this.containers]) {
      if (container.challengeRoot.toLowerCase() !== root.toLowerCase()) continue
      this.containers.delete(key)
      try { execFileSync('docker', ['rm', '-f', container.name], { stdio: 'ignore', timeout: 10000, windowsHide: true }) } catch { /* ignore */ }
    }
    if (this.info.mode === 'wsl') {
      const mounts = this._wslMountspec(root)
      if (this.wslMounts.has(mounts.hash)) {
        this.wslMounts.delete(mounts.hash)
        try {
          execFileSync('wsl.exe', ['-d', this.info.distro, '-u', 'root', '--', '/bin/bash', '-c',
            `umount ${shellQuote(mounts.workMount)} 2>/dev/null || true; umount ${shellQuote(mounts.presetMount)} 2>/dev/null || true; rmdir ${shellQuote(mounts.workMount)} ${shellQuote(mounts.presetMount)} 2>/dev/null || true`,
          ], { stdio: 'ignore', timeout: 10000, windowsHide: true })
        } catch { /* ignore */ }
      }
    }
  }

  disposeAll() {
    for (const key of [...this.containers.keys()]) {
      const container = this.containers.get(key)
      this.containers.delete(key)
      if (!container) continue
      try { execFileSync('docker', ['rm', '-f', container.name], { stdio: 'ignore', timeout: 10000, windowsHide: true }) } catch { /* ignore */ }
    }
    if (this.info.mode === 'wsl') {
      for (const mounts of this.wslMounts.values()) {
        try {
          execFileSync('wsl.exe', ['-d', this.info.distro, '-u', 'root', '--', '/bin/bash', '-c',
            `umount ${shellQuote(mounts.workMount)} 2>/dev/null || true; umount ${shellQuote(mounts.presetMount)} 2>/dev/null || true; rmdir ${shellQuote(mounts.workMount)} ${shellQuote(mounts.presetMount)} 2>/dev/null || true`,
          ], { stdio: 'ignore', timeout: 10000, windowsHide: true })
        } catch { /* ignore */ }
      }
      this.wslMounts.clear()
    }
  }
}

export { guestToHostPath, hostToGuestPath, resolveMcpPathArgs }
