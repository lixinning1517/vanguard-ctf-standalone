import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import path from 'node:path'
import { McpClient } from './mcp.mjs'
import { guestToHostPath, hostToGuestPath, resolveMcpPathArgs } from './paths.mjs'

const DEFAULT_IMAGE = 'vanguard-ctf-sandbox:0.3'
const DEFAULT_WSL_DISTRO = 'vanguard-ctf-box'

function shellQuote(value) {
  return "'" + String(value ?? '').replace(/'/g, "'\\''") + "'"
}

function decodeWslBuffer(buf) {
  if (typeof buf === 'string') return buf
  const raw = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || [])
  return (raw.includes(0) ? raw.toString('utf16le') : raw.toString('utf8')).replace(/\u0000/g, '')
}

/** Pick docker -> wsl (self-managed distro) -> local fallback. */
export function detectSandboxMode(preferred = process.env.VANGUARD_SANDBOX || 'auto') {
  const choice = String(preferred || 'auto').trim().toLowerCase()
  if (!choice || choice === 'auto') {
    // continue to auto-detection
  } else if (['off', 'local', 'disabled', 'none'].includes(choice)) {
    return { mode: 'local', reason: 'disabled_by_config' }
  }
  const image = process.env.VANGUARD_SANDBOX_IMAGE || DEFAULT_IMAGE
  if (choice === 'docker' || choice === 'auto') {
    try {
      execFileSync('docker', ['image', 'inspect', image], { stdio: 'ignore', timeout: 2500, windowsHide: true })
      return { mode: 'docker', image, reason: '' }
    } catch {
      if (choice === 'docker') return { mode: 'local', reason: `docker_image_missing:${image}` }
    }
  }
  const distro = process.env.VANGUARD_SANDBOX_WSL || DEFAULT_WSL_DISTRO
  if (process.platform === 'win32' && (choice === 'wsl' || choice === 'auto')) {
    try {
      const raw = execFileSync('wsl.exe', ['-l', '-q'], {
        timeout: 2500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const distros = decodeWslBuffer(raw).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      if (distros.some(name => name.toLowerCase() === distro.toLowerCase())) return { mode: 'wsl', distro, reason: '' }
      if (choice === 'wsl') return { mode: 'local', reason: `wsl_distro_missing:${distro}` }
    } catch {
      if (choice === 'wsl') return { mode: 'local', reason: 'wsl_unavailable' }
    }
  }
  return { mode: 'local', reason: 'no_sandbox_backend_ready' }
}

export class SandboxManager {
  constructor({ forkRoot, preferredMode = process.env.VANGUARD_SANDBOX || 'auto', home = '' } = {}) {
    this.forkRoot = forkRoot
    this.presetDir = path.join(forkRoot, 'dsh-guosai-preset')
    this.home = home
    this.preferredMode = preferredMode
    this.info = detectSandboxMode(preferredMode)
    this.containers = new Map()
    this.wslMounts = new Map()
  }

  isSandboxed() {
    return this.info.mode === 'docker' || this.info.mode === 'wsl'
  }

  describe() {
    return { ...this.info, presetDir: this.presetDir, image: this.info.image || '', distro: this.info.distro || '' }
  }

  _challengeKey(challengeRoot) {
    return crypto.createHash('sha1').update(path.resolve(challengeRoot).toLowerCase()).digest('hex').slice(0, 12)
  }

  _containerName(challengeRoot, allowNetwork) {
    return 'vg_solver_' + this._challengeKey(challengeRoot) + (allowNetwork ? '' : '_offline')
  }

  dockerRunArgs(challengeRoot, { allowNetwork = true, allowPtrace = true, name = '' } = {}) {
    const root = path.resolve(challengeRoot)
    return [
      'run', '-d', '--rm', '--name', name || this._containerName(root, allowNetwork),
      '--cpus', '2', '--memory', '4g', '--pids-limit', '256',
      '--security-opt', 'no-new-privileges',
      '--cap-drop', 'ALL',
      ...(allowPtrace ? ['--cap-add', 'SYS_PTRACE', '--security-opt', 'seccomp=unconfined'] : []),
      '--network', allowNetwork ? 'bridge' : 'none',
      '-v', `${root}:/work:rw`,
      '-v', `${this.presetDir}:/opt/vanguard:ro`,
      '-w', '/work',
      this.info.image || DEFAULT_IMAGE,
      'sleep', 'infinity',
    ]
  }

  ensureDockerContainer(challengeRoot, { allowNetwork = true, allowPtrace = true } = {}) {
    if (this.info.mode !== 'docker') throw new Error('Docker sandbox backend is not active')
    const root = path.resolve(challengeRoot)
    const key = root.toLowerCase() + '|' + (allowNetwork ? 'net' : 'off')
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
    const name = this._containerName(root, allowNetwork)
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
    const bwrapArgs = [
      'bwrap', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
      // Bubblewrap's --tmpfs defaults to mode 0755 (root-owned). Set the
      // sticky world-writable mode explicitly so uid 1000 can use /tmp,
      // runtime dirs and its home directory. --perms applies to the next op.
      '--perms', '01777', '--tmpfs', '/tmp',
      '--ro-bind', mounts.presetMount, '/opt/vanguard',
      '--bind', mounts.workMount, '/work',
      // Bind both drvfs sources before covering /run with an empty tmpfs.
      // Otherwise the bwrap source paths would be replaced by the tmpfs and
      // the solver could see other challenges' /run/vg-*-work mount points.
      '--perms', '01777', '--tmpfs', '/run',
      // Provide a writable ~ without exposing the real (read-only) rootfs home.
      '--perms', '01777', '--tmpfs', '/home/ctf',
      '--setenv', 'HOME', '/home/ctf',
      '--setenv', 'USER', 'ctf',
      '--setenv', 'LOGNAME', 'ctf',
      '--setenv', 'DSH_HOME', '/tmp/vanguard-home',
      '--chdir', '/work',
      '--unshare-pid', '--unshare-ipc', '--unshare-uts',
      allowNetwork ? '--share-net' : '--unshare-net',
      '--uid', '1000', '--gid', '1000',
      ...(shell === 'python'
        ? ['/opt/vanguard-venv/bin/python3', '-I', '/opt/vanguard/tools/vanguard_mcp.py']
        : ['/bin/bash', '-lc', innerCommand]),
    ]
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
