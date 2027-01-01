import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, saveConfig } from '../config.mjs'
import { createHostContext } from '../context.mjs'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vanguard-reliability-'))
const file = path.join(home, 'providers.json')
// A test double, not an encryption implementation. No credentials or remote calls.
const secrets = new Map()
const vault = {
  isEncryptionAvailable: () => true,
  encryptString(value) {
    const ref = 'ref-' + secrets.size
    secrets.set(ref, value)
    return Buffer.from(ref)
  },
  decryptString(ref) { return secrets.get(ref.toString()) },
}
try {
  const config = loadConfig(home, vault)
  config.providers[0].apiKey = 'fixture-only'
  saveConfig(home, config, vault)
  const text = fs.readFileSync(file, 'utf8')
  assert.ok(!text.includes('fixture-only'))
  assert.throws(() => loadConfig(home), /密钥/)
  for (let i = 0; i < 3; i++) assert.deepEqual(loadConfig(home, vault), config)
  assert.throws(() => saveConfig(home, config, {isEncryptionAvailable: () => false}), /未保存/)
  assert.equal(fs.readFileSync(file, 'utf8'), text)
  const changed = JSON.parse(text)
  changed.providers[0].baseURL = 'https://example.invalid'
  fs.writeFileSync(file, JSON.stringify(changed))
  assert.throws(() => loadConfig(home, vault), /密钥/)
  fs.writeFileSync(file, '{')
  assert.throws(() => loadConfig(home, vault), /保留/)
  assert.equal(fs.readFileSync(file, 'utf8'), '{')
  fs.writeFileSync(file, text)
  const sessions = path.join(home, 'sessions')
  fs.mkdirSync(sessions)
  fs.writeFileSync(path.join(sessions, 'bad.json'), '{')
  const context = createHostContext({ home, vault })
  assert.match(context.sessionWarning, /无法读取/)
  const agent = {id:'test', appWorkspaceId:'test', sessionSnapshot: () => ({ text:'old' })}
  context.saveSession(agent)
  agent.sessionSnapshot = () => { throw new Error('simulated failure') }
  context.saveSession(agent)
  assert.match(context.sessionWarning, /未保存/)
  assert.equal(JSON.parse(fs.readFileSync(path.join(sessions, 'test.json'))).text, 'old')
  agent.sessionSnapshot = () => ({ text:'new' })
  context.saveSession(agent)
  assert.doesNotMatch(context.sessionWarning, /未保存/)
  console.log('RELIABILITY_PASS')
} finally {
  fs.rmSync(home, { recursive:true, force:true })
}
