import fs from 'node:fs'
import path from 'node:path'

// Shared permission checks. Only the development manager can provide isolation.
export class LocalPermissions {
  constructor(home) {
    this.home = home
    this.localAuthorized = false
  }

  // Permission belongs to this running host only. Never restore it from a workspace.
  authorizeLocal() {
    if (this.info.mode !== 'local') {
      throw Object.assign(new Error('当前模式不允许本地执行'), { code: 'local_mode_disabled', statusCode: 409 })
    }
    this.checkLocalConfig()
    this.localAuthorized = true
  }

  localCredentialsBlocked() {
    const file = path.join(this.home, 'providers.json')
    try {
      const config = JSON.parse(fs.readFileSync(file, 'utf8'))
      return !(Array.isArray(config.providers) && config.providers.every(p => !p.apiKey && !p.sealedKey))
    } catch (error) {
      return error.code !== 'ENOENT'
    }
  }

  checkLocalConfig() {
    // A shell running as the user can read any plaintext credentials on disk.
    // Refuse local execution even with consent if our config contains a key.
    if (this.localCredentialsBlocked()) {
      throw Object.assign(new Error('providers.json 含有密钥或无法安全读取。本机执行与保存密钥互斥：请在「模型设置」中清除已保存的 Key 并保存，改用「仅本次使用」临时配置或环境变量后再授权本机执行。'), {
        code: 'local_credentials_present', statusCode: 403,
      })
    }
  }

  assertExecutionAllowed() {
    if (this.info.mode !== 'local') {
      throw Object.assign(new Error('当前版本无法满足指定的隔离要求，已阻止执行（' + this.info.reason + '）。请修复配置并重启应用。'), {
        code: 'sandbox_unavailable', statusCode: 409,
      })
    }
    if (!this.localAuthorized) {
      throw Object.assign(new Error('本机执行没有隔离。请先确认风险，仅处理可信题目。'), {
        code: 'local_consent_required', statusCode: 403,
      })
    }
    this.checkLocalConfig()
  }
}

// The desktop host never loads the development manager or probes for a backend.
// An explicit isolation requirement must never silently become a local grant.
export class LocalExecution extends LocalPermissions {
  constructor(home, env = process.env) {
    super(home)
    const mode = String(env.VANGUARD_SANDBOX || '').trim().toLowerCase()
    const blocked = env.VANGUARD_REQUIRE_SANDBOX === '1'
      || !['', 'auto', 'off', 'local', 'disabled', 'none'].includes(mode)
    this.info = blocked
      ? { mode: 'blocked', reason: 'isolation_required' }
      : { mode: 'local', reason: 'local_only' }
  }

  isSandboxed() { return false }
  describe() { return { ...this.info } }
  sandboxStatus() {
    return {
      ...this.describe(),
      localAuthorized: this.info.mode === 'local' && this.localAuthorized,
      savedCredentialsPresent: this.localCredentialsBlocked(),
    }
  }
}
