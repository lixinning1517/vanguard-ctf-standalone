// Isolated Windows desktop profile, no provider connection or host execution.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'win32') {
  console.log('SKIP Windows credential storage requires Windows')
  process.exit(0)
}
const require = createRequire(import.meta.url)
const { _electron } = require('playwright-core')
const root = fileURLToPath(new URL('../../', import.meta.url))
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanguard-vault-'))
const home = path.join(dir, 'home')
const env = { ...process.env, VANGUARD_HOME: home, DSH_HOME: home, VANGUARD_PORT: '0', VANGUARD_SANDBOX: 'local' }
for (const name of ['DEEPSEEK_API_KEY', 'ZHIPU_API_KEY', 'ELECTRON_RUN_AS_NODE']) delete env[name]
const fixture = 'fixture-' + randomUUID()
const file = path.join(home, 'providers.json')
try {
  for (let boot = 0; boot < 4; boot++) {
    const app = await _electron.launch({
      executablePath: require('electron'), cwd: root, env,
      args: ['--user-data-dir=' + path.join(dir, 'profile'), path.join(root, 'host', 'electron', 'main.mjs')],
    })
    try {
      const page = await app.firstWindow()
      await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
      const card = page.locator('.provider-card').first()
      await card.waitFor()
      assert.ok(fs.existsSync(file), 'Test profile missing')
      if (!boot) {
        await card.locator('input[type=password]').fill(fixture)
        await page.getByRole('button', { name: '保存模型配置' }).click()
      }
      await card.getByText('已保存 Key').waitFor({ timeout: 10000 })
      const stored = fs.readFileSync(file, 'utf8')
      assert.ok(!stored.includes(fixture))
      assert.ok(JSON.parse(stored).providers[0].sealedKey)
      assert.equal(await card.locator('input[type=password]').inputValue(), '')
    } finally {
      await app.close()
    }
  }
  console.log('WINDOWS_VAULT_PASS')
} finally {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
