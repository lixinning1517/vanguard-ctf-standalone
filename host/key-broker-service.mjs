import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createExactKeyScrubber, scrubObjectStrings } from './llm-scrubber.mjs'
import {
  ALLOWED_BROKER_PROVIDERS,
  BROKER_PROTOCOL_VERSION,
  MAX_CATALOG_BYTES,
  MAX_CATALOG_ITEMS,
  assertAllowedBrokerMethod,
  assertAllowedBrokerProvider,
  attachNdjsonReader,
  brokerError,
  estimatePayloadTokens,
  normalizeBrokerQuota,
  parseBrokerBaseUrl,
  sanitizeBrokerChatPayload,
  scrubWithExactKey,
  writeNdjsonFrame,
} from './key-broker-protocol.mjs'

const SUSPICIOUS_FLAGS = [
  'electron_run_as_node',
  '--inspect',
  '--inspect-brk',
  '--inspect-port',
  '--remote-debugging-port',
  '--remote-debugging-pipe',
  '--gpu-launcher',
  '--eval',
]

function joinUrl(base, suffix) {
  return String(base || '').replace(/\/+$/, '') + suffix
}

function normalizeExePath(p, platform = process.platform) {
  const value = String(p ?? '').trim()
  if (!value) return ''
  const resolved = path.resolve(value)
  return platform === 'win32' ? resolved.toLowerCase() : resolved
}

function aadFor(ownerSid, providerId, boundBaseURL) {
  return Buffer.from(`cust-ctf-broker-v1|${ownerSid}|${providerId}|${boundBaseURL}`, 'utf8')
}

function encryptSecret(masterKey, ownerSid, providerId, boundBaseURL, apiKey) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv)
  cipher.setAAD(aadFor(ownerSid, providerId, boundBaseURL))
  const ciphertext = Buffer.concat([cipher.update(String(apiKey), 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ct: ciphertext.toString('base64'),
  }
}

function decryptSecret(masterKey, ownerSid, providerId, boundBaseURL, envelope) {
  if (!envelope || envelope.alg !== 'aes-256-gcm' || !envelope.iv || !envelope.tag || !envelope.ct) {
    throw brokerError('托管密钥存储记录格式异常，已拒绝解密', 'broker_store_corrupted', 500)
  }
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      masterKey,
      Buffer.from(envelope.iv, 'base64'),
    )
    decipher.setAAD(aadFor(ownerSid, providerId, boundBaseURL))
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'))
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.ct, 'base64')),
      decipher.final(),
    ]).toString('utf8')
    if (!plain) throw new Error('empty')
    return plain
  } catch {
    throw brokerError('托管密钥完整性或绑定校验失败，已拒绝使用', 'broker_store_corrupted', 500)
  }
}

function writeAtomicJson(file, data) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = `${file}.tmp-${crypto.randomUUID()}`
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(tmp, file)
  } finally {
    fs.rmSync(tmp, { force: true })
  }
}

async function readCatalogJson(response) {
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > MAX_CATALOG_BYTES) throw new RangeError('oversize')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function verifyKeyProtector(protector) {
  if (!protector || typeof protector.seal !== 'function' || typeof protector.unseal !== 'function') {
    throw brokerError(
      '缺少服务账户密钥保护器（DPAPI），严禁降级为明文主密钥',
      'broker_protector_missing',
      503,
    )
  }
  const probe = crypto.randomBytes(32)
  let sealed
  let roundTrip
  try {
    sealed = protector.seal(probe)
    if (!Buffer.isBuffer(sealed) || sealed.length < 32) throw new Error('invalid_sealed_buffer')
    if (sealed.includes(probe)) throw new Error('plaintext_passthrough_detected')
    roundTrip = protector.unseal(sealed)
  } catch (error) {
    throw brokerError(
      `服务账户密钥保护器校验失败（${error?.message || 'error'}），已拒绝启动密钥托管`,
      'broker_protector_invalid',
      503,
    )
  }
  if (!Buffer.isBuffer(roundTrip) || roundTrip.length !== 32 || !crypto.timingSafeEqual(probe, roundTrip)) {
    throw brokerError('服务账户密钥保护器加解密自检失败，已拒绝启动密钥托管', 'broker_protector_invalid', 503)
  }
}

function checkPosixStorePerm(dirPath) {
  if (process.platform === 'win32') return true
  try {
    const mode = fs.statSync(dirPath).mode & 0o777
    return (mode & 0o077) === 0
  } catch {
    return false
  }
}

/**
 * Independent Low-Privilege Credential Broker Service.
 * Default-deny design:
 * - Requires a real `keyProtector` (never writes or falls back to a plaintext `master.key`).
 * - Requires explicit `inspectPeer`, `storeAclVerified === true`, `servicePathsProtected === true`,
 *   pinned `allowedClientExePath` + `allowedClientSha256`, and non-user-writable client path.
 * - Rejects remote callers (`isRemote === true`) and cross-user / tampered callers.
 * - Never returns raw keys; scrubs exact key across streaming and non-streaming upstream responses.
 */
export async function startKeyBrokerService(options = {}) {
  const pipePath = String(options.pipePath || '').trim()
  const storeDir = String(options.storeDir || '').trim()
  if (!pipePath || !storeDir) {
    throw new Error('startKeyBrokerService requires pipePath and storeDir')
  }
  const userHomeToExclude = options.userHome ? path.resolve(String(options.userHome)) : ''
  const resolvedStoreDir = path.resolve(storeDir)
  if (userHomeToExclude && (
    resolvedStoreDir === userHomeToExclude
    || resolvedStoreDir.startsWith(userHomeToExclude + path.sep)
  )) {
    throw brokerError('托管凭据存储目录禁止位于当前登录用户目录下', 'broker_unprotected_store', 503)
  }

  // Mandatory sealed master key protection — never degrade to plaintext master.key.
  verifyKeyProtector(options.keyProtector)

  fs.mkdirSync(resolvedStoreDir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(resolvedStoreDir, 0o700) } catch { /* Windows ACL managed by service installer */ }

  const serviceSid = String(options.serviceSid ?? '').trim()
  if (!serviceSid) {
    throw brokerError('缺少托管服务运行账户标识，已拒绝启动', 'broker_service_identity_missing', 503)
  }
  const allowLoopbackHttp = options.allowLoopbackHttp === true
  // Default-deny for every ACL and path protection flag when omitted.
  const storeAclVerified = options.storeAclVerified === true && checkPosixStorePerm(resolvedStoreDir)
  const servicePathsProtected = options.servicePathsProtected === true
  const allowedOwnerSids = Array.isArray(options.allowedOwnerSids) && options.allowedOwnerSids.length
    ? new Set(options.allowedOwnerSids.map(s => String(s).trim()).filter(Boolean))
    : null
  const allowedClientExe = options.allowedClientExePath
    ? normalizeExePath(options.allowedClientExePath, options.platform)
    : ''
  const allowedClientSha256 = options.allowedClientSha256
    ? String(options.allowedClientSha256).trim().toLowerCase()
    : ''
  const quota = normalizeBrokerQuota(options.quota)
  const fetchImpl = options.fetchImpl || globalThis.fetch

  if (typeof options.inspectPeer !== 'function') {
    throw brokerError('缺少客户端真实身份核验器（inspectPeer），默认拒绝启动', 'broker_peer_verifier_missing', 503)
  }

  const sealedMasterFile = path.join(resolvedStoreDir, 'master.key.sealed')
  const legacyPlainMaster = path.join(resolvedStoreDir, 'master.key')
  if (fs.existsSync(legacyPlainMaster)) {
    throw brokerError('检测到未受保护的明文 master.key 文件，已安全中止启动', 'broker_plaintext_master_rejected', 503)
  }

  let masterKey
  if (fs.existsSync(sealedMasterFile)) {
    const rawSealed = fs.readFileSync(sealedMasterFile)
    let unsealed
    try {
      unsealed = options.keyProtector.unseal(rawSealed)
    } catch {
      throw brokerError('无法使用服务账户凭据解封托管主密钥，已拒绝启动', 'broker_master_unseal_failed', 503)
    }
    if (!Buffer.isBuffer(unsealed) || unsealed.length !== 32) {
      throw brokerError('解封后的托管主密钥长度无效', 'broker_master_unseal_failed', 503)
    }
    masterKey = Buffer.from(unsealed)
  } else {
    masterKey = crypto.randomBytes(32)
    const sealed = options.keyProtector.seal(masterKey)
    if (!Buffer.isBuffer(sealed) || sealed.includes(masterKey)) {
      throw brokerError('主密钥封装结果不安全，已拒绝落盘', 'broker_protector_invalid', 503)
    }
    const tmp = `${sealedMasterFile}.tmp-${crypto.randomUUID()}`
    try {
      fs.writeFileSync(tmp, sealed, { mode: 0o600, flag: 'wx' })
      fs.renameSync(tmp, sealedMasterFile)
    } finally {
      fs.rmSync(tmp, { force: true })
    }
  }

  const storeFile = path.join(resolvedStoreDir, 'credentials.v1.json')
  const quotaFile = path.join(resolvedStoreDir, 'quota.v1.json')
  const auditFile = path.join(resolvedStoreDir, 'audit.jsonl')

  function appendAudit(event, details = {}) {
    try {
      const line = JSON.stringify({
        at: new Date().toISOString(),
        event,
        ...details,
      })
      fs.appendFileSync(auditFile, line + '\n', { mode: 0o600 })
    } catch { /* ignore audit write errors */ }
  }

  let storeData = { version: 1, owners: {} }
  if (fs.existsSync(storeFile)) {
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
    } catch {
      throw new Error('无法解析托管凭据存储文件 credentials.v1.json')
    }
    if (!parsed || typeof parsed.owners !== 'object' || Array.isArray(parsed.owners)) {
      throw new Error('托管凭据存储文件结构损坏')
    }
    storeData = { version: 1, owners: parsed.owners }
  }

  function persistStore() {
    writeAtomicJson(storeFile, storeData)
  }

  let quotaData = { version: 1, owners: {} }
  if (fs.existsSync(quotaFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(quotaFile, 'utf8'))
      if (parsed && typeof parsed.owners === 'object' && !Array.isArray(parsed.owners)) {
        quotaData = { version: 1, owners: parsed.owners }
      }
    } catch { /* reset damaged quota ledger */ }
  }

  function persistQuota() {
    try { writeAtomicJson(quotaFile, quotaData) } catch { /* ignore */ }
  }

  const activeByOwner = new Map()
  const recentHitsByOwner = new Map()

  function currentMinuteBucket(nowMs = Date.now()) {
    return Math.floor(nowMs / 60000)
  }

  function pruneAndSummarizeUsage(ownerSid, nowMs = Date.now()) {
    const cutoffMinute = currentMinuteBucket(nowMs) - 1440
    let entry = quotaData.owners[ownerSid]
    if (!entry || !Array.isArray(entry.buckets)) {
      entry = { buckets: [] }
      quotaData.owners[ownerSid] = entry
    }
    entry.buckets = entry.buckets.filter(
      b => b && Number.isInteger(b.minute) && b.minute > cutoffMinute,
    )
    let calls24h = 0
    let tokens24h = 0
    for (const b of entry.buckets) {
      calls24h += Math.max(0, Number(b.calls) || 0)
      tokens24h += Math.max(0, Number(b.tokens) || 0)
    }
    const recent = (recentHitsByOwner.get(ownerSid) || []).filter(ts => nowMs - ts < 60000)
    recentHitsByOwner.set(ownerSid, recent)
    return {
      activeRequests: activeByOwner.get(ownerSid) || 0,
      callsLastMinute: recent.length,
      calls24h,
      tokens24h,
    }
  }

  function acquireRequestSlot(ownerSid, { checkTokenBudget = false } = {}) {
    const nowMs = Date.now()
    const summary = pruneAndSummarizeUsage(ownerSid, nowMs)
    if (summary.activeRequests >= quota.maxConcurrentRequests) {
      appendAudit('rate_limited', { ownerSid, reason: 'max_concurrent' })
      throw brokerError(
        `托管凭据服务并发请求已达上限（${quota.maxConcurrentRequests}），请等待当前请求完成`,
        'broker_rate_limited',
        429,
      )
    }
    if (summary.callsLastMinute >= quota.maxRequestsPerMinute) {
      appendAudit('rate_limited', { ownerSid, reason: 'requests_per_minute' })
      throw brokerError(
        `托管凭据服务请求过于频繁（上限 ${quota.maxRequestsPerMinute} 次/分钟），请稍后重试`,
        'broker_rate_limited',
        429,
      )
    }
    if (summary.calls24h >= quota.maxRequestsPerDay) {
      appendAudit('quota_exceeded', { ownerSid, reason: 'requests_per_day', calls24h: summary.calls24h })
      throw brokerError(
        `托管凭据服务 24 小时累计调用次数已达安全上限（${quota.maxRequestsPerDay} 次），已阻止无限调用`,
        'broker_quota_exceeded',
        429,
      )
    }
    if (checkTokenBudget && summary.tokens24h >= quota.maxTokensPerDay) {
      appendAudit('quota_exceeded', { ownerSid, reason: 'tokens_per_day', tokens24h: summary.tokens24h })
      throw brokerError(
        `托管凭据服务 24 小时累计 Token 已达安全上限（${quota.maxTokensPerDay}），已暂停代发`,
        'broker_quota_exceeded',
        429,
      )
    }

    activeByOwner.set(ownerSid, summary.activeRequests + 1)
    const recent = recentHitsByOwner.get(ownerSid) || []
    recent.push(nowMs)
    recentHitsByOwner.set(ownerSid, recent)

    const minute = currentMinuteBucket(nowMs)
    const entry = quotaData.owners[ownerSid]
    let bucket = entry.buckets.find(b => b.minute === minute)
    if (!bucket) {
      bucket = { minute, calls: 0, tokens: 0 }
      entry.buckets.push(bucket)
    }
    bucket.calls += 1
    persistQuota()

    let released = false
    return {
      recordTokens(tokens) {
        const amount = Math.max(0, Math.ceil(Number(tokens) || 0))
        if (!amount) return
        const m = currentMinuteBucket()
        pruneAndSummarizeUsage(ownerSid)
        const ownerEntry = quotaData.owners[ownerSid]
        let b = ownerEntry.buckets.find(item => item.minute === m)
        if (!b) {
          b = { minute: m, calls: 0, tokens: 0 }
          ownerEntry.buckets.push(b)
        }
        b.tokens += amount
        persistQuota()
      },
      release() {
        if (released) return
        released = true
        const current = activeByOwner.get(ownerSid) || 1
        if (current <= 1) activeByOwner.delete(ownerSid)
        else activeByOwner.set(ownerSid, current - 1)
      },
    }
  }

  async function inspectAndVerifyPeer(socket) {
    const peer = await options.inspectPeer(socket)
    if (!peer || typeof peer !== 'object') {
      appendAudit('rejected_peer', { reason: 'missing_peer_info' })
      throw brokerError('无法核实本地调用方进程与账户身份，已默认拒绝访问', 'broker_client_forbidden', 403)
    }
    if (peer.isRemote === true) {
      appendAudit('rejected_peer', { reason: 'remote_pipe_client' })
      throw brokerError('托管凭据服务禁止远端网络访问', 'broker_remote_client_forbidden', 403)
    }
    const ownerSid = String(peer.ownerSid ?? '').trim()
    if (!ownerSid) {
      appendAudit('rejected_peer', { reason: 'missing_owner_sid' })
      throw brokerError('无法核实本地调用方系统账户身份，已拒绝访问凭据服务', 'broker_client_forbidden', 403)
    }
    if (allowedOwnerSids && !allowedOwnerSids.has(ownerSid)) {
      appendAudit('rejected_peer', { ownerSid, reason: 'sid_not_allowed' })
      throw brokerError('当前登录账户无权访问此凭据托管实例', 'broker_client_forbidden', 403)
    }
    // Client binary path & SHA-256 & non-user-writable path protection are mandatory (default-deny).
    if (!allowedClientExe || !allowedClientSha256) {
      appendAudit('rejected_peer', { ownerSid, reason: 'client_policy_unconfigured' })
      throw brokerError('托管凭据服务缺少受信任客户端程序绑定配置，已默认拒绝访问', 'broker_client_policy_missing', 503)
    }
    const actualExe = normalizeExePath(peer.exePath, options.platform)
    if (!actualExe || actualExe !== allowedClientExe) {
      appendAudit('rejected_peer', { ownerSid, reason: 'exe_mismatch', actualExe })
      throw brokerError('调用进程不是受信任的 CUST CTF 客户端程序，已拒绝访问托管密钥', 'broker_client_forbidden', 403)
    }
    const actualHash = String(peer.exeSha256 ?? '').trim().toLowerCase()
    if (!actualHash || actualHash !== allowedClientSha256) {
      appendAudit('rejected_peer', { ownerSid, reason: 'sha256_mismatch' })
      throw brokerError('客户端程序完整性校验未通过，已拒绝访问托管密钥', 'broker_client_forbidden', 403)
    }
    if (peer.clientPathProtected !== true) {
      appendAudit('rejected_peer', { ownerSid, reason: 'client_path_user_writable' })
      throw brokerError('客户端程序或脚本依赖位于普通用户可写目录，已拒绝访问托管密钥', 'broker_unprotected_install_path', 403)
    }

    const combinedFlags = [
      ...(Array.isArray(peer.args) ? peer.args : []),
      ...(Array.isArray(peer.envFlags) ? peer.envFlags : []),
    ].map(item => String(item ?? '').toLowerCase())
    if (combinedFlags.some(flag => SUSPICIOUS_FLAGS.some(bad => flag === bad || flag.startsWith(bad + '=')))) {
      appendAudit('rejected_peer', { ownerSid, reason: 'suspicious_flags' })
      throw brokerError('检测到客户端处于脚本模式或调试注入模式，已拒绝访问托管密钥', 'broker_client_untampered_required', 403)
    }

    const distinctAccount = ownerSid !== serviceSid
    const isolationVerified = Boolean(
      distinctAccount
      && storeAclVerified
      && servicePathsProtected
      && peer.clientPathProtected === true,
    )
    const isolationReason = !distinctAccount
      ? 'same_account_as_client'
      : !storeAclVerified
        ? 'store_acl_unverified'
        : !servicePathsProtected
          ? 'service_paths_unprotected'
          : 'verified_service_isolation'

    return {
      ownerSid,
      isolationVerified,
      isolationReason,
    }
  }

  function assertIsolationReady(peerInfo) {
    if (!peerInfo.isolationVerified) {
      throw brokerError(
        `托管凭据服务隔离或目录权限校验未通过（${peerInfo.isolationReason}），已默认拒绝托管密钥操作`,
        'broker_isolation_unverified',
        503,
      )
    }
  }

  function ownerRecords(ownerSid, create = false) {
    let map = storeData.owners[ownerSid]
    if (!map && create) {
      map = {}
      storeData.owners[ownerSid] = map
    }
    return map || {}
  }

  function buildStatusForOwner(peerInfo) {
    const records = ownerRecords(peerInfo.ownerSid, false)
    const providers = {}
    for (const id of ALLOWED_BROKER_PROVIDERS) {
      const rec = records[id]
      providers[id] = rec && rec.boundBaseURL && rec.envelope
        ? {
            configured: true,
            boundBaseURL: rec.boundBaseURL,
            updatedAt: rec.updatedAt || null,
          }
        : {
            configured: false,
            boundBaseURL: '',
            updatedAt: null,
          }
    }
    const usage = pruneAndSummarizeUsage(peerInfo.ownerSid)
    return {
      protocolVersion: BROKER_PROTOCOL_VERSION,
      available: peerInfo.isolationVerified,
      isolationVerified: peerInfo.isolationVerified,
      isolationReason: peerInfo.isolationReason,
      serviceAccount: serviceSid,
      httpsOnly: !allowLoopbackHttp,
      quota,
      usage,
      providers,
    }
  }

  async function handleSetKey(peerInfo, params = {}) {
    assertIsolationReady(peerInfo)
    const providerId = assertAllowedBrokerProvider(params.provider)
    const address = String(params.baseURL ?? '').trim()
    const parsedUrl = parseBrokerBaseUrl(address, { allowLoopbackHttp })
    const apiKey = typeof params.apiKey === 'string' ? params.apiKey.trim() : ''
    if (!apiKey) {
      throw brokerError('请填写有效的 API Key', 'broker_missing_key', 400)
    }
    if (apiKey.length > 4096 || /[\r\n\x00]/.test(apiKey)) {
      throw brokerError('API Key 包含非法控制字符或长度异常', 'broker_invalid_key', 400)
    }
    const records = ownerRecords(peerInfo.ownerSid, true)
    const existing = records[providerId]
    if (existing && existing.boundBaseURL && existing.boundBaseURL !== address) {
      if (params.confirmPreviousBaseURL !== existing.boundBaseURL) {
        throw brokerError('托管地址发生变更，请先核对并确认原绑定地址', 'broker_confirm_url', 409)
      }
    }
    const envelope = encryptSecret(masterKey, peerInfo.ownerSid, providerId, address, apiKey)
    records[providerId] = {
      boundBaseURL: address,
      updatedAt: new Date().toISOString(),
      envelope,
    }
    persistStore()
    appendAudit('set_key', { ownerSid: peerInfo.ownerSid, providerId, origin: parsedUrl.origin })
    return {
      provider: providerId,
      configured: true,
      boundBaseURL: address,
      status: buildStatusForOwner(peerInfo),
    }
  }

  async function handleClearKey(peerInfo, params = {}) {
    assertIsolationReady(peerInfo)
    const providerId = assertAllowedBrokerProvider(params.provider)
    const records = ownerRecords(peerInfo.ownerSid, false)
    const existed = Boolean(records[providerId])
    if (existed) {
      delete records[providerId]
      persistStore()
      appendAudit('clear_key', { ownerSid: peerInfo.ownerSid, providerId })
    }
    return {
      provider: providerId,
      cleared: existed,
      status: buildStatusForOwner(peerInfo),
    }
  }

  async function handleDiscoverModels(peerInfo, params = {}) {
    assertIsolationReady(peerInfo)
    const providerId = assertAllowedBrokerProvider(params.provider)
    const address = String(params.baseURL ?? '').trim()
    const base = parseBrokerBaseUrl(address, { allowLoopbackHttp })
    const typedKey = typeof params.apiKey === 'string' ? params.apiKey.trim() : ''
    const records = ownerRecords(peerInfo.ownerSid, false)
    const stored = records[providerId]

    let credential = ''
    if (typedKey) {
      if (stored && stored.boundBaseURL && stored.boundBaseURL !== address) {
        if (params.confirmPreviousBaseURL !== stored.boundBaseURL) {
          throw brokerError('地址已改变，请重新填写 API Key 并确认新地址', 'broker_confirm_url', 409)
        }
      }
      credential = typedKey
    } else {
      if (!stored || !stored.envelope || !stored.boundBaseURL) {
        throw brokerError('托管凭据服务尚未保存该供应商的 API Key，请先填写密钥', 'broker_key_missing', 404)
      }
      if (address !== stored.boundBaseURL) {
        appendAudit('url_mismatch', { ownerSid: peerInfo.ownerSid, providerId, action: 'discoverModels' })
        throw brokerError(
          '请求地址与托管服务绑定的已确认地址不一致，已拒绝代发以防密钥改投泄露',
          'broker_url_mismatch',
          409,
        )
      }
      credential = decryptSecret(masterKey, peerInfo.ownerSid, providerId, stored.boundBaseURL, stored.envelope)
    }

    const slot = acquireRequestSlot(peerInfo.ownerSid, { checkTokenBudget: false })
    const timeoutMs = Math.max(50, Math.min(Number(params.timeoutMs) || 12000, 20000))
    const endpoint = new URL(base.href)
    endpoint.pathname = joinUrl(endpoint.pathname, '/models')
    const signal = AbortSignal.timeout(timeoutMs)
    try {
      let payload
      try {
        const response = await fetchImpl(endpoint, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            authorization: 'Bearer ' + credential,
          },
          redirect: 'error',
          signal,
        })
        if (!response.ok) {
          await response.body?.cancel()
          const tips = {
            401: '请检查 API Key',
            403: '当前密钥无权列出模型',
            404: '请检查 Base URL，或手动添加模型',
            429: '请求过于频繁，请稍后再试',
          }
          return {
            ok: false,
            error: `获取失败（HTTP ${response.status}）· ${tips[response.status] || '请稍后再试'}`,
          }
        }
        payload = await readCatalogJson(response)
      } catch (error) {
        if (signal.aborted) throw brokerError('获取模型超时，请稍后重试', 'broker_upstream_timeout', 504)
        if (error instanceof RangeError) throw brokerError('模型列表过大，请手动添加', 'broker_catalog_too_large', 413)
        if (error instanceof SyntaxError) throw brokerError('接口未返回 JSON，请检查 Base URL', 'broker_bad_upstream_json', 502)
        throw brokerError('无法连接模型列表接口，请检查地址、网络或重定向', 'broker_upstream_unreachable', 502)
      }
      const rows = Array.isArray(payload) ? payload : payload?.data ?? payload?.models
      if (!Array.isArray(rows)) {
        throw brokerError('该接口未提供兼容的模型列表，请手动添加', 'broker_incompatible_catalog', 502)
      }
      const ids = new Set()
      for (const row of rows) {
        const value = typeof row === 'string' ? row : row?.id
        const id = typeof value === 'string' ? value.trim() : ''
        if (!id || id.length > 256 || /[\s\x00-\x1f\x7f<>\u202a-\u202e\u2066-\u2069]/u.test(id)
          || id === credential || (credential.length >= 6 && id.includes(credential))) {
          continue
        }
        ids.add(id)
        if (ids.size > MAX_CATALOG_ITEMS) {
          throw brokerError('模型数量过多，请手动添加', 'broker_catalog_too_large', 413)
        }
      }
      if (!ids.size) {
        throw brokerError('未获取到模型，请确认密钥权限或手动添加', 'broker_empty_catalog', 400)
      }
      return { ok: true, ids: [...ids].sort(), partial: payload?.has_more === true }
    } finally {
      credential = ''
      slot.release()
    }
  }

  async function handleChatCompletions(peerInfo, params = {}, emitChunk, abortSignal) {
    assertIsolationReady(peerInfo)
    if (params.apiKey !== undefined) {
      throw brokerError('对话代发接口禁止直接传入明文密钥，请先注册到托管服务', 'broker_raw_key_rejected', 400)
    }
    const providerId = assertAllowedBrokerProvider(params.provider)
    const address = String(params.baseURL ?? '').trim()
    const base = parseBrokerBaseUrl(address, { allowLoopbackHttp })
    const records = ownerRecords(peerInfo.ownerSid, false)
    const stored = records[providerId]
    if (!stored || !stored.envelope || !stored.boundBaseURL) {
      throw brokerError('托管凭据服务中未找到该供应商的密钥，请先在模型设置中录入', 'broker_key_missing', 404)
    }
    if (address !== stored.boundBaseURL) {
      appendAudit('url_mismatch', { ownerSid: peerInfo.ownerSid, providerId, action: 'chatCompletions' })
      throw brokerError(
        '当前模型地址与托管服务绑定的已确认地址不一致，已拒绝代发以防密钥改投泄露',
        'broker_url_mismatch',
        409,
      )
    }

    const { serialized } = sanitizeBrokerChatPayload(params.body, quota.maxTokensPerRequest)
    const slot = acquireRequestSlot(peerInfo.ownerSid, { checkTokenBudget: true })

    let apiKey = ''
    let reportedTokens = 0
    let emittedChars = 0
    try {
      apiKey = decryptSecret(masterKey, peerInfo.ownerSid, providerId, stored.boundBaseURL, stored.envelope)
      const keyScrubber = createExactKeyScrubber(apiKey)
      const scrubSecret = value => scrubWithExactKey(apiKey, value)
      const endpoint = new URL(base.href)
      endpoint.pathname = joinUrl(endpoint.pathname, '/chat/completions')

      let response
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer ' + apiKey,
          },
          body: serialized,
          signal: abortSignal,
        })
      } catch (error) {
        if (error?.name === 'AbortError' || abortSignal?.aborted) {
          emitChunk({ type: 'finish', reason: { kind: 'aborted' } })
          return
        }
        throw brokerError(`连接模型服务失败：${scrubSecret(error?.message ?? error)}`, 'NETWORK_ERROR', 502)
      }

      if (!response.ok) {
        let detail = ''
        try {
          const text = await response.text()
          try {
            const parsed = JSON.parse(text)
            detail = parsed?.error?.message || parsed?.message || text
          } catch {
            detail = text
          }
        } catch { /* ignore */ }
        const cleanDetail = detail ? scrubSecret(detail).slice(0, 400) : ''
        throw brokerError(
          `模型服务返回 HTTP ${response.status}${cleanDetail ? '：' + cleanDetail : ''}`,
          `HTTP_${response.status}`,
          response.status,
        )
      }

      const contentType = String(response.headers.get('content-type') || '')
      if (!contentType.includes('text/event-stream')) {
        let data
        try {
          data = await response.json()
        } catch {
          throw brokerError('模型返回了无法解析的响应', 'BAD_RESPONSE', 502)
        }
        if (data?.usage) {
          const cleanUsage = scrubObjectStrings(data.usage, keyScrubber.scrub)
          if (Number(cleanUsage?.total_tokens) > 0) reportedTokens = Number(cleanUsage.total_tokens)
          emitChunk({ type: 'usage', usage: cleanUsage })
        }
        const message = data?.choices?.[0]?.message || {}
        if (typeof message.content === 'string' && message.content) {
          const safeText = keyScrubber.scrub(message.content)
          if (safeText) {
            emittedChars += safeText.length
            emitChunk({ type: 'text-delta', text: safeText })
          }
        }
        if (Array.isArray(message.tool_calls)) {
          for (const [index, call] of message.tool_calls.entries()) {
            const safeArgs = keyScrubber.scrub(call.function?.arguments || '{}')
            emittedChars += safeArgs.length
            emitChunk({
              type: 'tool-call-delta',
              index,
              id: keyScrubber.scrub(call.id || `call_${index}`),
              name: keyScrubber.scrub(call.function?.name || ''),
              arguments: safeArgs,
            })
          }
        }
        const finish = data?.choices?.[0]?.finish_reason ? keyScrubber.scrub(data.choices[0].finish_reason) : null
        emitChunk({
          type: 'finish',
          reason: finish === 'length' ? { kind: 'length' } : { kind: 'completed', stopReason: finish || 'stop' },
        })
        return
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finish = null
      let done = false
      const textScrubber = createExactKeyScrubber(apiKey)
      const toolArgScrubbers = new Map()
      const argScrubberFor = index => {
        let item = toolArgScrubbers.get(index)
        if (!item) {
          item = createExactKeyScrubber(apiKey)
          toolArgScrubbers.set(index, item)
        }
        return item
      }
      try {
        while (!done) {
          const chunk = await reader.read()
          if (chunk.done) {
            buffer += decoder.decode()
            if (buffer.trim()) buffer += '\n'
          } else {
            buffer += decoder.decode(chunk.value, { stream: true })
          }
          let newline
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline).trim()
            buffer = buffer.slice(newline + 1)
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (!payload) continue
            if (payload === '[DONE]') { done = true; break }
            let json
            try { json = JSON.parse(payload) } catch { continue }
            if (json?.error) {
              const errCode = json.error.code ? keyScrubber.scrub(json.error.code) : 'MODEL_ERROR'
              throw brokerError(scrubSecret(json.error.message || '模型返回错误'), errCode, 502)
            }
            if (json?.usage) {
              const cleanUsage = scrubObjectStrings(json.usage, keyScrubber.scrub)
              if (Number(cleanUsage?.total_tokens) > 0) reportedTokens = Number(cleanUsage.total_tokens)
              emitChunk({ type: 'usage', usage: cleanUsage })
            }
            const choice = json?.choices?.[0]
            if (!choice) continue
            const delta = choice.delta || choice.message || {}
            if (typeof delta.content === 'string' && delta.content) {
              const safeText = textScrubber.push(delta.content)
              if (safeText) {
                emittedChars += safeText.length
                emitChunk({ type: 'text-delta', text: safeText })
              }
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const call of delta.tool_calls) {
                const index = Number.isInteger(call.index) ? call.index : 0
                const safeId = call.id ? keyScrubber.scrub(call.id) : ''
                const safeName = call.function?.name ? keyScrubber.scrub(call.function.name) : ''
                const rawArgs = typeof call.function?.arguments === 'string' ? call.function.arguments : ''
                const safeArgs = rawArgs ? argScrubberFor(index).push(rawArgs) : ''
                if (safeId || safeName || safeArgs) {
                  emittedChars += safeArgs.length
                  emitChunk({
                    type: 'tool-call-delta',
                    index,
                    id: safeId,
                    name: safeName,
                    arguments: safeArgs,
                  })
                }
              }
            }
            if (choice.finish_reason) finish = keyScrubber.scrub(choice.finish_reason)
          }
          if (chunk.done) break
        }
      } catch (error) {
        if (error?.name === 'AbortError' || abortSignal?.aborted) {
          emitChunk({ type: 'finish', reason: { kind: 'aborted' } })
          return
        }
        if (apiKey && typeof error?.message === 'string' && error.message.includes(apiKey)) {
          throw brokerError(scrubSecret(error.message), error.code || 'MODEL_ERROR', error.statusCode || 502)
        }
        throw error
      } finally {
        try { reader.releaseLock() } catch { /* ignore */ }
      }

      const tailText = textScrubber.flush()
      if (tailText) {
        emittedChars += tailText.length
        emitChunk({ type: 'text-delta', text: tailText })
      }
      for (const [index, scrubber] of toolArgScrubbers.entries()) {
        const tailArgs = scrubber.flush()
        if (tailArgs) {
          emittedChars += tailArgs.length
          emitChunk({
            type: 'tool-call-delta',
            index,
            id: '',
            name: '',
            arguments: tailArgs,
          })
        }
      }
      emitChunk({
        type: 'finish',
        reason: finish === 'length' ? { kind: 'length' } : { kind: 'completed', stopReason: finish || 'stop' },
      })
    } finally {
      apiKey = ''
      slot.recordTokens(reportedTokens > 0 ? reportedTokens : estimatePayloadTokens(serialized, emittedChars))
      slot.release()
    }
  }

  if (process.platform !== 'win32' && !pipePath.startsWith('\\\\.\\pipe\\')) {
    try { fs.rmSync(pipePath, { force: true }) } catch { /* ignore */ }
    fs.mkdirSync(path.dirname(pipePath), { recursive: true, mode: 0o700 })
  }

  const sockets = new Set()
  const server = net.createServer(socket => {
    sockets.add(socket)
    const inflightAborts = new Map()
    socket.on('close', () => {
      sockets.delete(socket)
      for (const controller of inflightAborts.values()) {
        try { controller.abort() } catch { /* ignore */ }
      }
      inflightAborts.clear()
    })
    socket.on('error', () => {})

    let peerPromise = null
    const getPeer = () => {
      if (!peerPromise) peerPromise = inspectAndVerifyPeer(socket)
      return peerPromise
    }

    attachNdjsonReader(
      socket,
      async frame => {
        if (!frame || typeof frame !== 'object') return
        const id = String(frame.id ?? '')
        if (frame.type === 'abort') {
          const ctrl = inflightAborts.get(id)
          if (ctrl) {
            try { ctrl.abort() } catch { /* ignore */ }
          }
          return
        }
        if (frame.type !== 'request' || !id) return
        try {
          const peerInfo = await getPeer()
          const method = assertAllowedBrokerMethod(frame.method)
          const params = frame.params && typeof frame.params === 'object' ? frame.params : {}
          if (method === 'status') {
            writeNdjsonFrame(socket, { id, type: 'response', ok: true, result: buildStatusForOwner(peerInfo) })
            return
          }
          if (method === 'setKey') {
            const result = await handleSetKey(peerInfo, params)
            writeNdjsonFrame(socket, { id, type: 'response', ok: true, result })
            return
          }
          if (method === 'clearKey') {
            const result = await handleClearKey(peerInfo, params)
            writeNdjsonFrame(socket, { id, type: 'response', ok: true, result })
            return
          }
          if (method === 'discoverModels') {
            const result = await handleDiscoverModels(peerInfo, params)
            writeNdjsonFrame(socket, { id, type: 'response', ok: true, result })
            return
          }
          if (method === 'chatCompletions') {
            const abort = new AbortController()
            inflightAborts.set(id, abort)
            try {
              await handleChatCompletions(
                peerInfo,
                params,
                chunk => { writeNdjsonFrame(socket, { id, type: 'chunk', chunk }) },
                abort.signal,
              )
              writeNdjsonFrame(socket, { id, type: 'response', ok: true, result: { done: true } })
            } finally {
              inflightAborts.delete(id)
            }
            return
          }
        } catch (error) {
          writeNdjsonFrame(socket, {
            id,
            type: 'response',
            ok: false,
            error: {
              message: error?.message || '托管凭据服务处理失败',
              code: error?.code || 'broker_error',
              statusCode: error?.statusCode || 400,
            },
          })
        }
      },
      err => {
        writeNdjsonFrame(socket, {
          id: '',
          type: 'response',
          ok: false,
          error: {
            message: err?.message || '通信帧异常',
            code: err?.code || 'broker_bad_frame',
            statusCode: err?.statusCode || 400,
          },
        })
      },
    )
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(pipePath, () => {
      server.off('error', reject)
      if (process.platform !== 'win32' && !pipePath.startsWith('\\\\.\\pipe\\')) {
        try { fs.chmodSync(pipePath, 0o600) } catch { /* ignore */ }
      }
      resolve()
    })
  })

  return {
    pipePath,
    storeDir: resolvedStoreDir,
    sealedMasterFile,
    storeFile,
    quotaFile,
    auditFile,
    serviceSid,
    async close() {
      for (const s of [...sockets]) {
        try { s.destroy() } catch { /* ignore */ }
      }
      sockets.clear()
      await new Promise(resolve => server.close(() => resolve()))
      if (process.platform !== 'win32' && !pipePath.startsWith('\\\\.\\pipe\\')) {
        try { fs.rmSync(pipePath, { force: true }) } catch { /* ignore */ }
      }
    },
  }
}
