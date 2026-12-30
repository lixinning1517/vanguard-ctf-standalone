import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { ensureDir, nowIso, randomId, readJsonOrUndefined, writeJsonAtomic, writeTextAtomic } from './util.js'

const VAULT_FILE = 'vanguard-ctf-vault.enc.json'
const KEY_FILE = '.vanguard-ctf-vault.key'
const ENC_FORMAT = 'vanguard-aes-256-gcm-v1'
const VALID_AUTH_TYPES = new Set(['password', 'token', 'cookie', 'password_and_token'])

function normalizeHttpUrl(raw) {
  const s = String(raw ?? '').trim()
  if (!s) throw new Error('平台地址不能为空')
  let parsed
  try {
    parsed = new URL(s)
  } catch {
    throw new Error('平台地址必须是有效的 http/https URL')
  }
  if (!/^https?:$/.test(parsed.protocol)) {
    throw new Error('平台地址仅支持 http/https 协议')
  }
  return parsed.href
}

export class CredentialVault {
  constructor(homeDir) {
    this.homeDir = homeDir
    this.keyPath = path.join(homeDir, KEY_FILE)
    this.vaultPath = path.join(homeDir, VAULT_FILE)
    this._keyCache = null
    this._entriesCache = null
    this._maskedCache = null
    this._vaultStatSig = ''
  }

  _statSig(filePath) {
    try {
      const st = fs.statSync(filePath)
      return `${st.mtimeMs}:${st.size}`
    } catch {
      return 'missing'
    }
  }

  ensureKey() {
    ensureDir(this.homeDir)
    const sig = this._statSig(this.keyPath)
    if (this._keyCache && sig !== 'missing' && this._keyCache.sig === sig) {
      return this._keyCache.key
    }
    if (sig !== 'missing') {
      const hex = fs.readFileSync(this.keyPath, 'utf8').trim()
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        const key = Buffer.from(hex, 'hex')
        this._keyCache = { sig, key }
        return key
      }
      throw new Error('托管库密钥文件格式异常，请检查 .vanguard-ctf-vault.key')
    }
    const key = crypto.randomBytes(32)
    writeTextAtomic(this.keyPath, key.toString('hex') + '\n', 0o600)
    try { fs.chmodSync(this.keyPath, 0o600) } catch { /* ignore on Windows */ }
    this._keyCache = { sig: this._statSig(this.keyPath), key }
    return key
  }

  encryptSecretObject(obj) {
    const key = this.ensureKey()
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
    const plaintext = Buffer.from(JSON.stringify(obj ?? {}), 'utf8')
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()])
    const tag = cipher.getAuthTag()
    return {
      format: ENC_FORMAT,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: encrypted.toString('base64'),
      updatedAt: nowIso(),
    }
  }

  decryptSecretObject(payload) {
    if (!payload || typeof payload !== 'object' || payload.format !== ENC_FORMAT) {
      throw new Error('加密凭据格式不受支持')
    }
    const key = this.ensureKey()
    const iv = Buffer.from(String(payload.iv ?? ''), 'base64')
    const tag = Buffer.from(String(payload.tag ?? ''), 'base64')
    const ciphertext = Buffer.from(String(payload.ciphertext ?? ''), 'base64')
    if (iv.length !== 12 || tag.length !== 16) {
      throw new Error('加密凭据 IV 或认证标签长度无效')
    }
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    return JSON.parse(plaintext.toString('utf8'))
  }

  loadEntries() {
    const sig = this._statSig(this.vaultPath)
    if (sig === 'missing') {
      this._vaultStatSig = 'missing'
      this._entriesCache = []
      this._maskedCache = []
      return []
    }
    if (this._entriesCache && this._vaultStatSig === sig) {
      return this._entriesCache
    }
    const envelope = readJsonOrUndefined(this.vaultPath)
    if (!envelope) return []
    const data = this.decryptSecretObject(envelope)
    const entries = Array.isArray(data?.entries) ? data.entries : []
    this._vaultStatSig = sig
    this._entriesCache = entries
    this._maskedCache = entries.map(entry => ({
      id: entry.id,
      name: entry.name,
      url: entry.url,
      authType: entry.authType,
      account: entry.account || '',
      hasPassword: Boolean(entry.password),
      hasToken: Boolean(entry.token),
      hasCookie: Boolean(entry.cookie),
      notes: entry.notes || '',
      createdAt: entry.createdAt || null,
      updatedAt: entry.updatedAt || null,
    }))
    return entries
  }

  saveEntries(entries) {
    ensureDir(this.homeDir)
    const envelope = this.encryptSecretObject({ entries })
    writeJsonAtomic(this.vaultPath, envelope, 0o600)
    try { fs.chmodSync(this.vaultPath, 0o600) } catch { /* ignore on Windows */ }
    this._vaultStatSig = this._statSig(this.vaultPath)
    this._entriesCache = entries
    this._maskedCache = entries.map(entry => ({
      id: entry.id,
      name: entry.name,
      url: entry.url,
      authType: entry.authType,
      account: entry.account || '',
      hasPassword: Boolean(entry.password),
      hasToken: Boolean(entry.token),
      hasCookie: Boolean(entry.cookie),
      notes: entry.notes || '',
      createdAt: entry.createdAt || null,
      updatedAt: entry.updatedAt || null,
    }))
  }

  listMasked() {
    try {
      const sig = this._statSig(this.vaultPath)
      if (sig === 'missing') {
        this._vaultStatSig = 'missing'
        this._entriesCache = []
        this._maskedCache = []
        return []
      }
      if (this._maskedCache && this._vaultStatSig === sig) {
        return this._maskedCache
      }
      this.loadEntries()
      return this._maskedCache || []
    } catch {
      return []
    }
  }

  getSecret(id) {
    const targetId = String(id ?? '').trim()
    if (!targetId) return undefined
    const entry = this.loadEntries().find(item => item.id === targetId)
    if (!entry) return undefined
    return {
      id: entry.id,
      name: entry.name,
      url: entry.url,
      authType: entry.authType,
      account: entry.account || '',
      password: entry.password || '',
      token: entry.token || '',
      cookie: entry.cookie || '',
      notes: entry.notes || '',
    }
  }

  upsert(input) {
    const entries = this.loadEntries()
    const idInput = String(input?.id ?? '').trim()
    const existingIdx = idInput ? entries.findIndex(item => item.id === idInput) : -1
    const existing = existingIdx >= 0 ? entries[existingIdx] : null

    const url = normalizeHttpUrl(input?.url ?? existing?.url)
    const defaultName = (() => {
      try { return new URL(url).host } catch { return 'CTF 平台' }
    })()
    const name = String(input?.name ?? existing?.name ?? defaultName).trim().slice(0, 80) || defaultName
    const rawAuth = String(input?.authType ?? existing?.authType ?? 'password').trim()
    const authType = VALID_AUTH_TYPES.has(rawAuth) ? rawAuth : 'password'
    const account = String(input?.account ?? existing?.account ?? '').trim().slice(0, 160)
    const notes = String(input?.notes ?? existing?.notes ?? '').trim().slice(0, 400)

    const password = input?.clearPassword
      ? ''
      : (typeof input?.password === 'string' && input.password.length > 0 ? input.password : (existing?.password ?? ''))
    const token = input?.clearToken
      ? ''
      : (typeof input?.token === 'string' && input.token.length > 0 ? input.token : (existing?.token ?? ''))
    const cookie = input?.clearCookie
      ? ''
      : (typeof input?.cookie === 'string' && input.cookie.length > 0 ? input.cookie : (existing?.cookie ?? ''))

    if (!password && !token && !cookie) {
      throw new Error('密码、Token 或 Cookie 至少需要填写一项')
    }
    if ((authType === 'password' || authType === 'password_and_token') && !account && password) {
      throw new Error('使用账号+密码认证时，账号不能为空')
    }

    const now = nowIso()
    const record = {
      id: existing ? existing.id : randomId('vault_'),
      name,
      url,
      authType,
      account,
      password,
      token,
      cookie,
      notes,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (existingIdx >= 0) entries[existingIdx] = record
    else entries.unshift(record)
    this.saveEntries(entries)
    return {
      id: record.id,
      name: record.name,
      url: record.url,
      authType: record.authType,
      account: record.account,
      hasPassword: Boolean(record.password),
      hasToken: Boolean(record.token),
      hasCookie: Boolean(record.cookie),
      notes: record.notes,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  remove(id) {
    const targetId = String(id ?? '').trim()
    if (!targetId) throw new Error('缺少托管账号 id')
    const entries = this.loadEntries()
    const next = entries.filter(item => item.id !== targetId)
    if (next.length === entries.length) throw new Error('未找到指定的托管账号')
    this.saveEntries(next)
    return { removed: true, id: targetId }
  }

  clearAll() {
    this.saveEntries([])
    return { cleared: true }
  }

  upsertMany(list) {
    const imported = []
    const errors = []
    for (const [idx, item] of (Array.isArray(list) ? list : []).entries()) {
      try {
        imported.push(this.upsert(item))
      } catch (err) {
        errors.push({ index: idx, error: err?.message ?? String(err) })
      }
    }
    return { imported, errors }
  }
}
