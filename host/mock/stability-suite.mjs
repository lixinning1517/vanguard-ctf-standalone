// Only explicitly selected synthetic tests. Never glob host/mock (it contains live probes).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vanguard-checks-'))
const shots = path.join(out, 'shots')
fs.mkdirSync(shots)
const tests = [
  'security-test', 'reliability-test', 'session-persist-test', 'budget-test',
  'workspace-api-test', 'workspace-migration-test', 'agent-no-step-limit-test',
  'desktop-local-test', 'sandbox-lifecycle-test', 'sandbox-setup-test', 'sandbox-smoke-test',
  'tool-enhancement-test', 'mcp-skill-test', 'ui-v2-nomodel-test',
  'ui-v2-controls-test', 'ui-v2-test', 'ui-sandbox-setup-test',
  'model-catalog-test', 'session-key-test', 'key-broker-test', 'electron-v2-smoke', 'windows-vault-test',
]
const results = []
console.log('Test output', out)
for (const test of tests) {
  const home = path.join(out, test)
  fs.mkdirSync(home)
  const env = {
    ...process.env, VANGUARD_SHOTS: shots, VANGUARD_HOME: home, DSH_HOME: home,
    VANGUARD_SANDBOX: 'local', VANGUARD_PORT: '0',
  }
  for (const key of Object.keys(env)) {
    if (/API_KEY|SECRET|PASSWORD|TOKEN|^VANGUARD_(REQUIRE_SANDBOX|MAX_STEPS|MAX_TOKENS|ELECTRON_EXE|DEV_ELECTRON)$/i.test(key)) delete env[key]
  }
  if (!env.EDGE_PATH && process.platform === 'darwin') env.EDGE_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const args = [path.join(root, 'host', 'mock', test + '.mjs')]
  if (test === 'electron-v2-smoke') args.push(path.join(shots, 'electron.png'))
  const start = Date.now()
  const run = spawnSync(process.execPath, args, { cwd: root, env, timeout: 240000, encoding: 'utf8', maxBuffer: 8 << 20 })
  const log = [run.stdout, run.stderr, run.error?.message].filter(Boolean).join('\n')
  fs.writeFileSync(path.join(out, test + '.log'), log, { mode: 0o600 })
  const status = run.error || run.status !== 0 ? 'FAIL'
    : /^SKIP /m.test(log) ? 'SKIP'
    : /real isolation checks SKIPPED|skipped [1-9]/i.test(log) ? 'PARTIAL' : 'PASS'
  results.push({ test, status, ms: Date.now() - start })
  console.log(status, test)
  if (status === 'FAIL') {
    console.error(log.slice(-1200))
    process.exitCode = 1
  }
}
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
for (const state of ['PASS', 'FAIL', 'PARTIAL', 'SKIP']) console.log(state, results.filter(r => r.status === state).length)
