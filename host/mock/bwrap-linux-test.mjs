// Linux-only parity test for the exact bwrap + setpriv argv built by
// buildHostBwrapArgs() (the same builder used by _wslInvocation).
// Requires root: sudo env "PATH=$PATH" node host/mock/bwrap-linux-test.mjs
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { buildHostBwrapArgs } from '../sandbox.mjs'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

if (process.platform !== 'linux') {
  throw new Error('bwrap-linux-test is Linux-only')
}
if (typeof process.getuid === 'function' && process.getuid() !== 0) {
  throw new Error('bwrap-linux-test must run as root (use: sudo env "PATH=$PATH" node host/mock/bwrap-linux-test.mjs)')
}
for (const [file, args] of [['bwrap', ['--version']], ['/usr/bin/setpriv', ['--version']], ['curl', ['--version']]]) {
  const probe = spawnSync(file, args, { encoding: 'utf8' })
  if (probe.status !== 0) throw new Error(`required binary missing: ${file}`)
}

const createdTargets = []
for (const dir of ['/work', '/opt/vanguard', '/home/ctf']) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
    createdTargets.push(dir)
  }
}
fs.mkdirSync('/var/tmp', { recursive: true })
const temp = fs.mkdtempSync(path.join('/var/tmp', 'vg-bwrap-parity-'))
const workDir = path.join(temp, 'work')
const presetDir = path.join(temp, 'preset')
const sentinel = '/run/vg-parity-sentinel'
let server = null

// The online HTTP fixture lives in this Node process, so bwrap must run
// asynchronously; spawnSync would block the event loop and starve the server.
function runBwrap(args, timeoutMs = 60000) {
  return new Promise((resolve) => {
    const child = spawn(args[0], args.slice(1), { windowsHide: true, env: process.env })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ stdout, stderr, ...result })
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      finish({ status: null, error: new Error(`bwrap timed out after ${timeoutMs}ms`) })
    }, timeoutMs)
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', error => finish({ status: null, error }))
    child.on('close', code => finish({ status: code ?? -1 }))
  })
}

try {
  fs.mkdirSync(workDir)
  fs.mkdirSync(presetDir)
  const workSeed = path.join(workDir, 'seed.txt')
  const presetFile = path.join(presetDir, 'preset.txt')
  fs.writeFileSync(workSeed, 'seed\n')
  fs.writeFileSync(presetFile, 'preset\n')
  fs.chownSync(workDir, 1000, 1000)
  fs.chownSync(presetDir, 1000, 1000)
  fs.chownSync(workSeed, 1000, 1000)
  fs.chownSync(presetFile, 1000, 1000)
  fs.chmodSync(presetFile, 0o444)
  fs.writeFileSync(sentinel, 'must-be-hidden\n')

  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end('parity-net-ok')
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const probeUrl = `http://127.0.0.1:${port}/parity`

  const offlineCommand = [
    'echo "UID=$(id -u)"',
    'echo "GID=$(id -g)"',
    'echo "USER=$USER"',
    'echo "HOME=$HOME"',
    'echo "DSH_HOME=$DSH_HOME"',
    'test -w /work && echo WORK_WRITABLE || echo WORK_NOT_WRITABLE',
    'echo work-ok > /work/parity-write.txt && cat /work/parity-write.txt',
    'test -r /opt/vanguard/preset.txt && echo PRESET_VISIBLE || echo PRESET_MISSING',
    'echo should-fail > /opt/vanguard/should-fail.txt 2>/dev/null && echo PRESET_WRITABLE || echo PRESET_READONLY',
    'rm -f /opt/vanguard/should-fail.txt 2>/dev/null || true',
    'echo home-ok > ~/parity-home.txt && cat ~/parity-home.txt',
    'mkdir -p "$DSH_HOME" && echo dsh-ok > "$DSH_HOME/parity.txt" && cat "$DSH_HOME/parity.txt"',
    'test ! -e /run/vg-parity-sentinel && echo RUN_HIDDEN || echo RUN_LEAK',
    'grep -Eq "^NoNewPrivs:[[:space:]]+1$" /proc/self/status && echo NNP_OK || echo NNP_FAIL',
    `curl -sS --max-time 4 ${JSON.stringify(probeUrl)} >/dev/null 2>&1 && echo NET_LEAK || echo NET_BLOCKED`,
    'echo PARITY_OFFLINE_DONE',
  ].join('; ')

  const offlineArgs = buildHostBwrapArgs({
    workSource: workDir,
    presetSource: presetDir,
    innerCommand: offlineCommand,
    allowNetwork: false,
    shell: 'bash',
  })
  assert(offlineArgs.includes('/usr/bin/setpriv') && offlineArgs.includes('--die-with-parent'), 'argv missing setpriv/die-with-parent')
  assert(!offlineArgs.includes('--share-net') && !offlineArgs.includes('--uid') && !offlineArgs.includes('--gid'), 'argv contains invalid legacy flags')
  const offline = await runBwrap(offlineArgs)
  assert(offline.status === 0, 'offline bwrap failed: ' + String(offline.error || offline.stderr || offline.stdout).slice(0, 800))
  const out = String(offline.stdout || '')
  for (const marker of [
    'UID=1000', 'GID=1000', 'USER=ctf', 'HOME=/tmp', 'DSH_HOME=/tmp/vanguard-home',
    'WORK_WRITABLE', 'work-ok', 'PRESET_VISIBLE', 'PRESET_READONLY', 'home-ok', 'dsh-ok',
    'RUN_HIDDEN', 'NNP_OK', 'NET_BLOCKED', 'PARITY_OFFLINE_DONE',
  ]) {
    assert(out.includes(marker), `offline bwrap missing marker ${marker}: ${out.slice(0, 1500)}`)
  }
  assert(!out.includes('RUN_LEAK') && !out.includes('PRESET_WRITABLE') && !out.includes('NET_LEAK'), 'offline bwrap violated an isolation invariant: ' + out.slice(0, 1500))
  assert(fs.readFileSync(path.join(workDir, 'parity-write.txt'), 'utf8').trim() === 'work-ok', 'uid-1000 /work write did not reach the host')

  const onlineCommand = `curl -sS --max-time 6 ${JSON.stringify(probeUrl)} 2>/dev/null && echo __NET_ONLINE_OK__ || echo __NET_ONLINE_FAIL__`
  const onlineArgs = buildHostBwrapArgs({
    workSource: workDir,
    presetSource: presetDir,
    innerCommand: onlineCommand,
    allowNetwork: true,
    shell: 'bash',
  })
  const online = await runBwrap(onlineArgs)
  assert(online.status === 0, 'online bwrap failed: ' + String(online.error || online.stderr || online.stdout).slice(0, 800))
  assert(String(online.stdout || '').includes('__NET_ONLINE_OK__'), 'online bwrap could not reach the host loopback server: ' + String(online.stderr || online.stdout).slice(0, 800))

  console.log('BWRAP_PARITY_PASS')
} finally {
  try { server?.close?.() } catch { /* ignore */ }
  try { fs.rmSync(sentinel, { force: true }) } catch { /* ignore */ }
  try { fs.rmSync(temp, { recursive: true, force: true }) } catch { /* ignore */ }
  for (const dir of createdTargets.reverse()) {
    try { fs.rmdirSync(dir) } catch { /* not empty or already gone */ }
  }
}
