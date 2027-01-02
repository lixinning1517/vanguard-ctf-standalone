// Boot the actual staged files without a sandbox module or a VM. No model or shell task.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stageDesktop } from '../../scripts/stage-desktop.mjs'
import { LocalExecution } from '../local-execution.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ctf-desktop-'))
const app = path.join(tmp, 'app')
const home = path.join(tmp, 'home')
let host
try {
  for (const env of [
    { VANGUARD_SANDBOX: 'wsl' }, { VANGUARD_SANDBOX: 'docker' },
    { VANGUARD_SANDBOX: 'typo' }, { VANGUARD_SANDBOX: 'local', VANGUARD_REQUIRE_SANDBOX: '1' },
  ]) {
    const policy = new LocalExecution(home, env)
    assert.equal(policy.sandboxStatus().mode, 'blocked')
    assert.throws(() => policy.authorizeLocal(), { code: 'local_mode_disabled' })
    assert.throws(() => policy.assertExecutionAllowed(), { code: 'sandbox_unavailable' })
  }

  const fixture = path.join(tmp, 'fixture')
  const excluded = ['sandbox/install.ps1', 'host/sandbox.mjs', 'host/mock/test.mjs', 'host/.dev-home/key',
    'runtime/vanguard-rootfs.tar', 'runtime/vanguard-rootfs.tar.gz']
  const included = ['package.json', 'host/local-execution.mjs', 'runtime/python/python.exe',
    'dsh-ctf/index.js', 'dsh-guosai-preset/tools/example.py']
  for (const item of [...included, ...excluded]) {
    const file = path.join(fixture, item)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'synthetic')
  }
  const output = path.join(tmp, 'output')
  stageDesktop(fixture, output)
  for (const item of excluded) assert.ok(!fs.existsSync(path.join(output, item)), item)
  for (const item of included) assert.ok(fs.existsSync(path.join(output, item)), item)

  stageDesktop(root, app)
  assert.ok(!fs.existsSync(path.join(app, 'host/sandbox.mjs')))
  assert.ok(!fs.existsSync(path.join(app, 'sandbox')))
  delete process.env.VANGUARD_SANDBOX
  delete process.env.VANGUARD_REQUIRE_SANDBOX
  delete process.env.DEEPSEEK_API_KEY
  delete process.env.ZHIPU_API_KEY
  const { startHost } = await import(pathToFileURL(path.join(app, 'host/server.mjs')))
  host = await startHost({ home, port: 0 })
  const { sandbox, controller, mcp } = host.context
  assert.equal(sandbox.sandboxStatus().mode, 'local')
  assert.equal(sandbox.isSandboxed(), false)
  assert.equal(sandbox.ensureBundledWslImported, undefined)
  assert.equal(sandbox.execBash, undefined)
  assert.throws(() => sandbox.assertExecutionAllowed(), { code: 'local_consent_required' })
  assert.equal(host.context.envProbe.wsl.available, false)
  controller._refreshWslDistrosAsync = () => assert.fail('unexpected WSL probe')
  assert.deepEqual(controller.computeUi(true).wslDistros, [])
  assert.equal((await controller.computeUiAsync(true)).wslEnabled, false)
  await assert.rejects(controller.probeCompute({ target: 'wsl' }), /不支持 WSL/)
  assert.ok(mcp.ready)
  assert.ok(!mcp.tools.some(tool => tool.name === 'wsl_safe_run'))
  await assert.rejects(mcp.callTool('wsl_safe_run', {}), /不提供 WSL/)
  sandbox.authorizeLocal()
  sandbox.assertExecutionAllowed()
  assert.equal(new LocalExecution(home, { VANGUARD_SANDBOX: 'auto' }).localAuthorized, false)
  fs.writeFileSync(host.configFile, JSON.stringify({ providers: [{ sealedKey: 'test' }] }))
  assert.throws(() => sandbox.assertExecutionAllowed(), { code: 'local_credentials_present' })
  console.log('DESKTOP_LOCAL_PASS')
} finally {
  await host?.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
