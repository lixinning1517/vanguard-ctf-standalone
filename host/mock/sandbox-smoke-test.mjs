// Linux sandbox smoke test.
// Always runs: local-fallback detection, WSL command composition, custom MCP launch.
// If Docker or the vanguard-ctf-box WSL2 distro is available, also verifies real
// /work mount visibility, host-filesystem isolation, Python CTF dependencies and
// a per-challenge MCP tool call. Without a backend the isolation part is skipped.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpClient } from '../mcp.mjs'
import { SandboxManager, detectSandboxMode } from '../sandbox.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const forkRoot = path.resolve(here, '..', '..')
const tempDir = path.join(os.tmpdir(), 'vanguard-sandbox-smoke-' + Date.now())
const home = path.join(tempDir, 'home')
const challenge = path.join(tempDir, 'challenge')
fs.mkdirSync(path.join(challenge, '附件'), { recursive: true })
fs.mkdirSync(path.join(challenge, '分析'), { recursive: true })
fs.writeFileSync(path.join(challenge, '题目描述.md'), '# synthetic sandbox test\n')
fs.writeFileSync(path.join(challenge, '附件', 'test.bin'), Buffer.from([0x4d, 0x5a, 0x00, 0x00, 0xde, 0xad, 0xbe, 0xef]))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}
function shellQuote(value) { return "'" + String(value).replace(/'/g, "'\\''") + "'" }

let manager = null
let mcp = null
try {
  // 1) Local selection is always deterministic and requires no backend.
  assert(detectSandboxMode('local').mode === 'local', 'local mode must be selectable')
  assert(detectSandboxMode('off').mode === 'local', 'off mode must fall back to local')
  assert(fs.existsSync(path.join(forkRoot, 'sandbox', 'Dockerfile.sandbox')), 'sandbox Dockerfile missing')
  assert(fs.existsSync(path.join(forkRoot, 'sandbox', 'build-rootfs.ps1')), 'sandbox rootfs build script missing')
  const dockerfile = fs.readFileSync(path.join(forkRoot, 'sandbox', 'Dockerfile.sandbox'), 'utf8')
  assert(/\bcmake\b/.test(dockerfile), 'sandbox Dockerfile must install cmake for keystone-engine source builds')

  // 2) The custom MCP launcher path must work even without Docker.
  const fakeServer = path.join(tempDir, 'fake-mcp.mjs')
  fs.writeFileSync(fakeServer, [
    "import readline from 'node:readline'",
    'const rl = readline.createInterface({ input: process.stdin })',
    'rl.on(\'line\', line => {',
    '  let m; try { m = JSON.parse(line) } catch { return }',
    '  if (m.id === undefined) return',
    '  let result = {}',
    '  if (m.method === \'initialize\') result = { protocolVersion: \'2024-11-05\', capabilities: {}, serverInfo: { name: \'fake\' } }',
    '  else if (m.method === \'tools/list\') result = { tools: [{ name: \'echo\', description: \'fake echo\', inputSchema: { type: \'object\', properties: { text: { type: \'string\' } } } }] }',
    '  else if (m.method === \'tools/call\') result = { content: [{ type: \'text\', text: \'FAKE:\' + String(m.params?.arguments?.text ?? \'\') }] }',
    '  process.stdout.write(JSON.stringify({ jsonrpc: \'2.0\', id: m.id, result }) + \'\\n\')',
    '})',
  ].join('\n'))
  const customClient = new McpClient({ command: process.execPath, args: [fakeServer], home, logFile: path.join(tempDir, 'mcp-custom.log') })
  await customClient.start()
  assert(customClient.ready && customClient.tools.length === 1 && customClient.tools[0].name === 'echo', 'custom MCP launch did not load tools')
  const echo = await customClient.callTool('echo', { text: 'sandbox' })
  assert(!echo.isError && echo.text === 'FAKE:sandbox', 'custom MCP callTool failed: ' + JSON.stringify(echo))
  customClient.dispose()

  // 3) WSL+bwrap command composition is checked without invoking wsl.exe.
  const wslComposition = new SandboxManager({ forkRoot, home, preferredMode: 'local' })
  wslComposition.info = { mode: 'wsl', distro: 'vanguard-ctf-box', reason: '' }
  const invocation = wslComposition._wslInvocation(challenge, 'echo hello', { allowNetwork: false, shell: 'bash' })
  const composed = `${invocation.command} ${invocation.args.join(' ')}`
  assert(invocation.command === 'wsl.exe' && composed.includes('vanguard-ctf-box'), 'WSL invocation wrong')
  assert(composed.includes('bwrap') && composed.includes('--unshare-net') && composed.includes('/work') && composed.includes('/opt/vanguard'), 'WSL bwrap composition missing required isolation/mount options')
  assert(composed.includes(shellQuote('echo hello')), 'WSL inner command was not shell-quoted')
  assert(composed.includes('-o ro') && composed.includes('-o rw,uid=1000,gid=1000'), 'WSL work mount must be rw and owned by uid/gid 1000 while preset stays ro')
  assert(composed.includes("'--tmpfs' '/run'") && composed.includes("'--tmpfs' '/home/ctf'"), 'WSL bwrap must hide /run and provide a writable /home/ctf')
  assert(composed.includes("'--perms' '01777' '--tmpfs' '/tmp'"), 'WSL bwrap /tmp tmpfs must be world-writable (default mode is 0755)')
  assert(composed.includes("'--perms' '01777' '--tmpfs' '/run'") && composed.includes("'--perms' '01777' '--tmpfs' '/home/ctf'"), 'WSL bwrap /run and /home/ctf tmpfs must be world-writable')
  assert(composed.includes("'--setenv' 'HOME' '/home/ctf'") && composed.includes("'--setenv' 'USER' 'ctf'") && composed.includes("'--setenv' 'LOGNAME' 'ctf'"), 'WSL bwrap must expose the uid 1000 identity and writable HOME')
  assert(composed.includes("'--setenv' 'DSH_HOME' '/tmp/vanguard-home'"), 'WSL bwrap must set DSH_HOME to a writable path')
  assert(composed.indexOf("'--bind'") < composed.indexOf("'--tmpfs' '/run'"), 'WSL bwrap must bind drvfs sources before covering /run with a tmpfs')
  const mcpInvocation = wslComposition._wslInvocation(challenge, '', { allowNetwork: true, shell: 'python' })
  const mcpComposed = `${mcpInvocation.command} ${mcpInvocation.args.join(' ')}`
  assert(mcpComposed.includes('/opt/vanguard-venv/bin/python3') && mcpComposed.includes('/opt/vanguard/tools/vanguard_mcp.py'), 'WSL MCP invocation missing venv/python paths')
  assert(mcpComposed.includes("'--setenv' 'DSH_HOME' '/tmp/vanguard-home'"), 'WSL MCP invocation missing DSH_HOME')
  wslComposition.wslMounts.clear()

  // Docker run arguments: no secret directory, only the challenge + read-only preset mounts.
  const dockerComposition = new SandboxManager({ forkRoot, home, preferredMode: 'local' })
  dockerComposition.info = { mode: 'docker', image: 'vanguard-ctf-sandbox:test', reason: '' }
  const dockerArgs = dockerComposition.dockerRunArgs(challenge, { allowNetwork: false })
  const dockerJoined = dockerArgs.join(' ')
  assert(dockerArgs.includes('--network') && dockerArgs.includes('none'), 'offline Docker run must use --network none')
  assert(dockerJoined.includes(`${path.resolve(challenge)}:/work:rw`), 'Docker run must bind the challenge directory to /work')
  assert(dockerJoined.includes(`${dockerComposition.presetDir}:/opt/vanguard:ro`), 'Docker run must mount the preset read-only')
  assert(!dockerJoined.includes('.ctf') && dockerArgs.filter(arg => arg === '-v').length === 2, 'Docker run mounted an unexpected host path')
  assert(dockerArgs.includes('--cap-drop') && dockerArgs.includes('--security-opt') && dockerArgs.includes('no-new-privileges'), 'Docker run missing isolation flags')

  // 4) If a real backend is available, exercise actual isolation and per-challenge MCP.
  manager = new SandboxManager({ forkRoot, home, preferredMode: process.env.VANGUARD_SANDBOX || 'auto' })
  if (!manager.isSandboxed()) {
    console.log('SANDBOX_SMOKE: backend unavailable (' + (manager.describe().reason || 'no backend') + '); real isolation checks SKIPPED')
    console.log('SANDBOX_SMOKE_LOCAL_FALLBACK_PASS')
  } else {
    console.log('SANDBOX_SMOKE: backend=' + manager.describe().mode)
    const res = await manager.execBash(challenge, 'pwd; test -f /work/题目描述.md && echo WORK_VISIBLE; test -d /work/附件 && echo ATTACH_VISIBLE; mkdir -p /work/分析 && echo from-sandbox > /work/分析/test.txt', { allowNetwork: false, timeoutMs: 30000 })
    assert(res.code === 0, 'sandbox bash failed: ' + res.stderr.slice(0, 400))
    assert(res.stdout.includes('/work') && res.stdout.includes('WORK_VISIBLE') && res.stdout.includes('ATTACH_VISIBLE'), 'expected files not visible in /work: ' + res.stdout.slice(0, 300))
    assert(fs.readFileSync(path.join(challenge, '分析', 'test.txt'), 'utf8').trim() === 'from-sandbox', 'sandbox -> host file bridge failed')
    const hidden = await manager.execBash(challenge, 'for p in /mnt/c /mnt/d ../.ctf/secrets; do ls "$p" >/dev/null 2>&1 && echo LEAK:$p || true; done; echo __ISOLATION_DONE__', { allowNetwork: false, timeoutMs: 30000 })
    assert(hidden.code === 0 && !hidden.stdout.includes('LEAK:'), 'host filesystem leaked into sandbox: ' + hidden.stdout.slice(0, 300))
    const deps = await manager.execBash(challenge, '/opt/vanguard-venv/bin/python3 -I -c "import dpkt, lief, unicorn, capstone, gmpy2, z3; print(\'SANDBOX_DEPS_OK\')"', { allowNetwork: false, timeoutMs: 30000 })
    assert(deps.code === 0 && deps.stdout.includes('SANDBOX_DEPS_OK'), 'sandbox venv missing CTF deps: ' + (deps.stderr || deps.stdout).slice(0, 400))
    if (manager.describe().mode === 'wsl') {
      const homeChecks = await manager.execBash(challenge, 'test -w "$HOME" && echo HOME_WRITABLE; echo home-ok > ~/home-write-test && cat ~/home-write-test; mkdir -p "$DSH_HOME" && echo dsh-ok > "$DSH_HOME/probe" && cat "$DSH_HOME/probe"; if ls /run/vg-* >/dev/null 2>&1; then echo RUN_LEAK; fi; echo __WSL_031_DONE__', { allowNetwork: false, timeoutMs: 30000 })
      assert(homeChecks.code === 0 && homeChecks.stdout.includes('HOME_WRITABLE') && homeChecks.stdout.includes('home-ok') && homeChecks.stdout.includes('dsh-ok') && !homeChecks.stdout.includes('RUN_LEAK'), 'WSL uid-1000 home/DSH_HOME or /run isolation check failed: ' + (homeChecks.stderr || homeChecks.stdout).slice(0, 400))
    }
    mcp = manager.createMcpClientFor(challenge, { allowNetwork: false, home, logFile: path.join(tempDir, 'mcp-sandbox.log') })
    await mcp.start()
    assert(mcp.ready && mcp.tools.length >= 20, 'per-challenge MCP did not start inside sandbox')
    const triage = await mcp.callTool('triage_file', { file: '/work/附件/test.bin' }, AbortSignal.timeout(30000))
    assert(!triage.isError, 'sandbox MCP triage_file failed: ' + String(triage.text).slice(0, 300))
    console.log('SANDBOX_SMOKE_PASS')
  }
} finally {
  try { mcp?.dispose() } catch { /* ignore */ }
  try { manager?.disposeAll() } catch { /* ignore */ }
  try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
}
