// Verifies the offline WSL2 setup path without invoking a real WSL import.
// Covers localized kernel detection, the import state machine, the UAC enable
// command, and the /app/sandbox/* host endpoints.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SandboxManager, buildHostBwrapArgs, parseWslKernelStatusOutput,
} from '../sandbox.mjs'
import { startHost } from '../server.mjs'

process.env.VANGUARD_SANDBOX = 'local'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const stamp = Date.now()
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vanguard-sandbox-setup-' + stamp))
let managerSeq = 0

function kernel(available = true) {
  return {
    platform: 'win32',
    isWindows: true,
    installed: true,
    available,
    kernelVersion: available ? '6.6.87.2-test' : '',
    wslVersion: '2.6.1.0',
    defaultVersion: 2,
    reason: available ? '' : 'wsl_not_installed',
    raw: '',
    command: '',
  }
}

function makeManager({ preferred = 'auto', withRootfs = true } = {}) {
  managerSeq += 1
  const forkRoot = path.join(tempRoot, 'fork-' + managerSeq)
  fs.mkdirSync(path.join(forkRoot, 'dsh-guosai-preset'), { recursive: true })
  if (withRootfs) {
    fs.mkdirSync(path.join(forkRoot, 'runtime'), { recursive: true })
    fs.writeFileSync(path.join(forkRoot, 'runtime', 'vanguard-rootfs.tar.gz'), Buffer.from('fake-rootfs-for-tests'))
  }
  const m = new SandboxManager({ forkRoot, preferredMode: 'local', home: path.join(tempRoot, 'home') })
  m.platform = 'win32'
  m.preferredMode = preferred
  m.info = { mode: 'local', reason: 'test_local' }
  const installDir = path.join(tempRoot, 'wsl-box-' + managerSeq)
  m.wslImportInstallDir = () => installDir
  return { m, forkRoot, installDir }
}

let host = null
try {
  // --- localized WSL output parsing ----------------------------------------
  const storeOutput = parseWslKernelStatusOutput('WSL version: 2.2.4.0\nKernel version: 5.15.153.1\nWSLg version: 1.0.61\nDefault Version: 2')
  assert(storeOutput.available && storeOutput.installed && storeOutput.kernelVersion === '5.15.153.1', 'English WSL --version output was not parsed: ' + JSON.stringify(storeOutput))
  assert(storeOutput.wslVersion === '2.2.4.0' && storeOutput.defaultVersion === 2, 'English WSL version fields missing')
  const inboxOutput = parseWslKernelStatusOutput('默认版本: 2\n适用于 Linux 的 Windows 子系统内核版本: 5.10.16.3\n')
  assert(inboxOutput.available && inboxOutput.kernelVersion === '5.10.16.3', 'Chinese inbox WSL status output was not parsed: ' + JSON.stringify(inboxOutput))
  const missingKernel = parseWslKernelStatusOutput('默认版本: 2\nWSL 2 需要更新其内核组件。\n')
  assert(!missingKernel.available && missingKernel.installed && missingKernel.reason === 'wsl_kernel_missing_or_outdated', 'missing WSL2 kernel was misclassified: ' + JSON.stringify(missingKernel))
  const notInstalled = parseWslKernelStatusOutput('未安装适用于 Linux 的 Windows 子系统。可通过运行 “wsl.exe --install” 进行安装。')
  assert(!notInstalled.available && !notInstalled.installed && notInstalled.reason === 'wsl_not_installed', 'WSL-not-installed output was misclassified: ' + JSON.stringify(notInstalled))

  // --- bwrap argv parity (no invalid uid/share-net flags) -------------------
  const offlineArgs = buildHostBwrapArgs({ workSource: '/tmp/work', presetSource: '/tmp/preset', innerCommand: 'id -u', allowNetwork: false })
  const onlineArgs = buildHostBwrapArgs({ workSource: '/tmp/work', presetSource: '/tmp/preset', innerCommand: 'id -u', allowNetwork: true })
  assert(offlineArgs.includes('--unshare-net') && !onlineArgs.includes('--unshare-net'), 'bwrap network policy must unshare only for offline commands')
  assert(!offlineArgs.includes('--share-net') && !onlineArgs.includes('--share-net'), 'invalid bwrap --share-net flag is still present')
  assert(!offlineArgs.includes('--uid') && !offlineArgs.includes('--gid'), 'bwrap --uid/--gid must be replaced by setpriv')
  assert(offlineArgs.includes('/usr/bin/setpriv') && offlineArgs.includes('--reuid=1000') && offlineArgs.includes('--regid=1000') && offlineArgs.includes('--clear-groups') && offlineArgs.includes('--no-new-privs'), 'bwrap argv missing the setpriv privilege drop')
  assert(offlineArgs.includes('--die-with-parent'), 'bwrap argv missing --die-with-parent')
  const homeIndex = offlineArgs.indexOf('HOME')
  assert(homeIndex > 0 && offlineArgs[homeIndex + 1] === '/tmp', 'bwrap argv HOME must be /tmp: ' + JSON.stringify(offlineArgs))
  const dshIndex = offlineArgs.indexOf('DSH_HOME')
  assert(dshIndex > 0 && offlineArgs[dshIndex + 1] === '/tmp/vanguard-home', 'bwrap argv DSH_HOME must be /tmp/vanguard-home')
  assert(offlineArgs.indexOf('/usr/bin/setpriv') > offlineArgs.indexOf('--unshare-net'), 'setpriv must run after all bwrap isolation options')

  // --- successful bundled import --------------------------------------------
  {
    const { m, installDir } = makeManager()
    const distros = []
    const spawnCalls = []
    m.listWslDistros = () => distros.slice()
    m.detectWslKernelStatus = () => kernel(true)
    m._spawnWslImport = async (args) => {
      spawnCalls.push(args)
      distros.push('vanguard-ctf-box')
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    const result = await m.ensureBundledWslImported({ trigger: 'test' })
    assert(result.ok && result.imported && result.mode === 'wsl', 'bundled import should succeed: ' + JSON.stringify(result))
    assert(m.info.mode === 'wsl' && m.info.distro === 'vanguard-ctf-box', 'sandbox mode was not switched to wsl after import: ' + JSON.stringify(m.info))
    assert(spawnCalls.length === 1, 'wsl import should be invoked once')
    const expected = ['--import', 'vanguard-ctf-box', installDir, path.join(m.forkRoot, 'runtime', 'vanguard-rootfs.tar.gz'), '--version', '2']
    assert(JSON.stringify(spawnCalls[0]) === JSON.stringify(expected), 'wsl --import arguments are wrong: ' + JSON.stringify(spawnCalls[0]))
    const status = m.sandboxStatus()
    assert(status.mode === 'wsl' && status.distroExists && status.import.ok === true && !status.import.inProgress, 'status after import is wrong: ' + JSON.stringify(status.import))
  }

  // --- already imported / disabled / missing kernel / missing rootfs -------
  {
    const { m } = makeManager()
    m.listWslDistros = () => ['vanguard-ctf-box']
    m.detectWslKernelStatus = () => kernel(true)
    const result = await m.ensureBundledWslImported()
    assert(result.ok && result.alreadyImported && m.info.mode === 'wsl', 'existing distro should switch mode without importing')
  }
  {
    const { m } = makeManager({ preferred: 'local' })
    m.listWslDistros = () => []
    m.detectWslKernelStatus = () => kernel(true)
    const result = await m.ensureBundledWslImported()
    assert(result.skipped && result.reason === 'sandbox_disabled_by_config', 'local mode must not auto-import: ' + JSON.stringify(result))
  }
  {
    const { m } = makeManager()
    m.listWslDistros = () => []
    m.detectWslKernelStatus = () => kernel(false)
    const result = await m.ensureBundledWslImported({ force: true })
    assert(result.skipped && result.reason === 'wsl_kernel_unavailable', 'missing WSL2 kernel should skip import: ' + JSON.stringify(result))
  }
  {
    const { m } = makeManager({ withRootfs: false })
    m.listWslDistros = () => []
    m.detectWslKernelStatus = () => kernel(true)
    const result = await m.ensureBundledWslImported({ force: true })
    assert(result.skipped && result.reason === 'bundled_rootfs_missing', 'missing bundled rootfs should skip import: ' + JSON.stringify(result))
  }

  // --- failure is reported, then retry works --------------------------------
  {
    const { m } = makeManager()
    const distros = []
    let attempts = 0
    m.listWslDistros = () => distros.slice()
    m.detectWslKernelStatus = () => kernel(true)
    m._spawnWslImport = async () => {
      attempts += 1
      if (attempts === 1) return { code: 1, stdout: '', stderr: 'synthetic import failure', timedOut: false }
      distros.push('vanguard-ctf-box')
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    const failed = await m.ensureBundledWslImported({ force: true })
    assert(!failed.ok && /synthetic import failure/.test(failed.error), 'import failure was not reported: ' + JSON.stringify(failed))
    const failedStatus = m.sandboxStatus()
    assert(failedStatus.import.ok === false && /synthetic import failure/.test(failedStatus.import.error) && m.info.mode === 'local', 'failed import state is wrong: ' + JSON.stringify(failedStatus.import))
    await Promise.resolve()
    const retried = await m.ensureBundledWslImported({ force: true })
    assert(retried.ok && retried.imported && m.info.mode === 'wsl', 'retry after a failed import did not succeed: ' + JSON.stringify(retried))
  }

  // --- UAC enable flow command ----------------------------------------------
  {
    const { m } = makeManager()
    m.detectWslKernelStatus = () => kernel(false)
    const scripts = []
    m._runPowerShell = async (script) => {
      scripts.push(script)
      return { code: 0, stdout: '', stderr: '', timedOut: false }
    }
    const result = await m.installWsl2Support()
    assert(result.ok && result.started && result.requiresRestart, 'installWsl2Support should start the elevated installer: ' + JSON.stringify(result))
    assert(scripts.length === 1 && scripts[0].includes("Start-Process wsl.exe -Verb RunAs -ArgumentList '--install --no-distribution'"), 'PowerShell enable command is wrong: ' + scripts[0])
  }
  {
    const { m } = makeManager()
    m.detectWslKernelStatus = () => kernel(true)
    let called = false
    m._runPowerShell = async () => { called = true; return { code: 0, stdout: '', stderr: '', timedOut: false } }
    const result = await m.installWsl2Support()
    assert(result.ok && result.alreadyAvailable && !called, 'available WSL2 kernel should not trigger UAC')
  }

  // --- host API endpoints ---------------------------------------------------
  const home = path.join(tempRoot, 'host-home')
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  const base = 'http://127.0.0.1:' + host.port
  const sandbox = host.context.sandbox
  const fakeStatus = {
    ok: true,
    platform: 'win32',
    isWindows: true,
    mode: 'local',
    reason: 'test_local',
    preferredMode: 'auto',
    distro: 'vanguard-ctf-box',
    distroExists: false,
    wslDistros: [],
    wsl: { available: false, installed: false, kernelVersion: '', wslVersion: '', defaultVersion: null, reason: 'wsl_not_installed' },
    bundledRootfs: { exists: true, path: 'C:/fake/vanguard-rootfs.tar.gz', filename: 'vanguard-rootfs.tar.gz', sizeBytes: 123, compressed: true },
    import: { inProgress: false, startedAt: null, finishedAt: null, ok: null, error: '', message: '', trigger: '', installDir: 'C:/fake/wsl-box' },
    setupRecommended: true,
    canEnableWsl2: true,
    canImportBundled: false,
  }
  sandbox.sandboxStatus = () => fakeStatus

  const statusResponse = await fetch(base + '/app/sandbox/status', { headers: { 'x-vanguard-token': host.token } }).then(r => r.json())
  assert(statusResponse.ok && statusResponse.isWindows && statusResponse.mode === 'local' && statusResponse.wsl.available === false, 'GET /app/sandbox/status response is wrong: ' + JSON.stringify(statusResponse))

  let enableCalled = false
  sandbox.installWsl2Support = async () => {
    enableCalled = true
    return { ok: true, started: true, requiresRestart: true, message: 'fake enable' }
  }
  const enableResponse = await fetch(base + '/app/sandbox/enable-wsl', { method: 'POST', headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' }, body: '{}' }).then(r => r.json())
  assert(enableCalled && enableResponse.ok && enableResponse.started && enableResponse.requiresRestart, 'POST /app/sandbox/enable-wsl did not call installWsl2Support: ' + JSON.stringify(enableResponse))

  const importOptions = []
  sandbox.ensureBundledWslImported = async (options) => {
    importOptions.push(options)
    return { ok: true, imported: true, mode: 'wsl', distro: 'vanguard-ctf-box' }
  }
  const importResponse = await fetch(base + '/app/sandbox/import-bundled', { method: 'POST', headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' }, body: '{}' }).then(r => r.json())
  assert(importResponse.ok && importResponse.imported && importOptions.length === 1 && importOptions[0].force === true && importOptions[0].trigger === 'manual', 'POST /app/sandbox/import-bundled did not start the forced import: ' + JSON.stringify({ importResponse, importOptions }))

  let releaseImport
  const pendingImport = new Promise(resolve => { releaseImport = resolve })
  sandbox.sandboxStatus = () => ({ ...fakeStatus, import: { ...fakeStatus.import, inProgress: true, startedAt: new Date().toISOString() } })
  sandbox.ensureBundledWslImported = () => pendingImport
  const startedResponse = await fetch(base + '/app/sandbox/import-bundled', { method: 'POST', headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' }, body: '{}' })
  const startedBody = await startedResponse.json()
  assert(startedResponse.status === 202 && startedBody.ok && startedBody.started, 'running import should return 202 started: ' + JSON.stringify({ status: startedResponse.status, startedBody }))
  releaseImport({ ok: true })

  console.log('SANDBOX_SETUP_PASS')
} finally {
  try { await host?.close?.() } catch { /* ignore */ }
  try { fs.rmSync(tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
}
