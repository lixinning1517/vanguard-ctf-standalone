// Migration test: legacy single-root host data becomes a product workspace automatically.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHost } from '../server.mjs'

const home = path.join(os.tmpdir(), 'vanguard-migration-home-' + Date.now())
const root = path.join(os.tmpdir(), 'vanguard-legacy-root-' + Date.now())
let host = null
try {
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  await host.context.controller.init(root)
  await host.context.controller.createChallenge({
    title: 'Legacy Challenge',
    category: 'Misc',
    description: '这道题在旧版单根目录数据结构中创建。',
    startImmediately: false,
  })
  host.context.controller.saveState()
  await host.close()

  if (!fs.existsSync(path.join(root, '.ctf', 'state.json'))) throw new Error('legacy state was not created')
  if (!fs.existsSync(path.join(home, 'ctf-plugin.json'))) throw new Error('legacy pointer was not written')
  // Simulate a pre-0.2 data directory: only the old pointer + root state exist.
  fs.rmSync(path.join(home, 'app-workspaces.json'), { force: true })
  host = await startHost({ home, port: 0 })
  const list = await (await fetch(`http://127.0.0.1:${host.port}/host/workspaces`, { headers: { 'x-vanguard-token': host.token } })).json()
  if (!list.ok || list.workspaces.length !== 1 || list.activeId !== list.workspaces[0].id) throw new Error('legacy root was not registered as the active workspace')
  if (fs.realpathSync.native(list.workspaces[0].root).toLowerCase() !== fs.realpathSync.native(root).toLowerCase()) throw new Error('legacy workspace root mismatch')
  if (list.workspaces[0].name !== path.basename(root)) throw new Error('legacy workspace name should default to directory name')
  if (list.workspaces[0].challenges[0]?.title !== 'Legacy Challenge') throw new Error('legacy challenge did not survive migration')
  await host.close()

  // Corrupted product registry: keep a backup and recover the legacy root instead of crashing.
  fs.writeFileSync(path.join(home, 'app-workspaces.json'), '{ this is not json', 'utf8')
  host = await startHost({ home, port: 0 })
  const recovered = await (await fetch(`http://127.0.0.1:${host.port}/host/workspaces`, { headers: { 'x-vanguard-token': host.token } })).json()
  if (!recovered.workspaces.length) throw new Error('corrupted registry did not recover the legacy workspace')
  if (!recovered.recoveryWarning.includes('无法读取')) throw new Error('recovery warning was not reported')
  const backup = fs.readdirSync(home).find(name => name.startsWith('app-workspaces.json.corrupt-'))
  if (!backup) throw new Error('corrupted registry was not backed up')
  console.log('recoveryWarning:', recovered.recoveryWarning)
  console.log('WORKSPACE_MIGRATION_PASS')
} finally {
  try { if (host) await host.close() } catch { /* ignore */ }
  for (const dir of [home, root]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
