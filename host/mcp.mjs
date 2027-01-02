import { toolEnvironment } from './tool-env.mjs'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** Minimal stdio MCP client (newline-delimited JSON-RPC 2.0). */
export class McpClient {
  constructor({ script, python, home, logFile, timeoutMs = 180000, command, args, cwd, env }) {
    this.script = script
    this.python = python || 'python'
    this.command = command || ''
    this.args = Array.isArray(args) ? args : null
    this.cwd = cwd || ''
    this.customEnv = env && typeof env === 'object' ? env : null
    this.home = home
    this.logFile = logFile
    this.timeoutMs = timeoutMs
    this.child = null
    this.nextId = 1
    this.pending = new Map()
    this.tools = []
    this.ready = false
    this._starting = null
    this._buffer = ''
  }

  log(text) {
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true })
      fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] ${text}\n`)
    } catch { /* ignore */ }
  }

  start() {
    if (this.ready) return Promise.resolve(this)
    if (this._starting) return this._starting
    this._starting = this._launch().then(() => this).catch(error => {
      this._starting = null
      throw error
    })
    return this._starting
  }

  _launch() {
    return new Promise((resolve, reject) => {
      let settled = false
      const custom = Boolean(this.command || this.args)
      const command = this.command || this.python
      const args = this.args || ['-I', this.script]
      const child = spawn(command, args, {
        cwd: this.cwd || (this.script ? path.dirname(this.script) : undefined),
        env: custom
          ? { ...process.env, ...(this.customEnv || {}) }
          : { ...toolEnvironment(), DSH_HOME: this.home },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      this.child = child
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', chunk => this._onData(chunk))
      child.stderr.on('data', chunk => this.log('stderr: ' + String(chunk).slice(0, 2000)))
      child.on('error', error => {
        this.log('spawn error: ' + (error?.message ?? error))
        if (!settled) { settled = true; reject(error) }
        this._failAll(error)
      })
      child.on('exit', (code, signal) => {
        this.log(`exit code=${code} signal=${signal}`)
        this.ready = false
        this.child = null
        const error = new Error('MCP 服务已退出')
        if (!settled) { settled = true; reject(error) }
        this._failAll(error)
      })
      ;(async () => {
        try {
          await this._request('initialize', {
            protocolVersion: '2024-11-05',
            capabilities: {},
            clientInfo: { name: 'vanguard-ctf-standalone', version: '0.1.0' },
          }, 15000)
          this._notify('notifications/initialized', {})
          const result = await this._request('tools/list', {}, 15000)
          this.tools = Array.isArray(result?.tools) ? result.tools.filter(tool => tool.name !== 'wsl_safe_run') : []
          this.ready = true
          if (!settled) { settled = true; resolve(this) }
        } catch (error) {
          this.log('initialize failed: ' + (error?.message ?? error))
          if (!settled) { settled = true; reject(error) }
          this.ready = false
          try { child.kill() } catch { /* ignore */ }
        }
      })()
    })
  }

  _onData(chunk) {
    this._buffer += chunk
    let newline
    while ((newline = this._buffer.indexOf('\n')) >= 0) {
      const line = this._buffer.slice(0, newline).trim()
      this._buffer = this._buffer.slice(newline + 1)
      if (!line) continue
      let message
      try { message = JSON.parse(line) } catch { this.log('bad line: ' + line.slice(0, 200)); continue }
      if (!message || !Object.prototype.hasOwnProperty.call(message, 'id')) continue
      const pending = this.pending.get(message.id)
      if (!pending) continue
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      try { pending.cleanup?.() } catch { /* ignore */ }
      if (message.error) pending.reject(new Error(message.error.message || 'MCP error'))
      else pending.resolve(message.result)
    }
  }

  _send(payload) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) throw new Error('MCP 服务未运行')
    this.child.stdin.write(JSON.stringify(payload) + '\n')
  }

  _notify(method, params) {
    try { this._send({ jsonrpc: '2.0', method, params: params || {} }) } catch (error) { this.log('notify failed: ' + error.message) }
  }

  _request(method, params, timeout, signal) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      let cleanup = null
      const onAbort = () => {
        this.pending.delete(id)
        clearTimeout(timer)
        try { cleanup?.() } catch { /* ignore */ }
        reject(new Error('已取消'))
      }
      if (signal) {
        if (signal.aborted) { reject(new Error('已取消')); return }
        signal.addEventListener('abort', onAbort, { once: true })
        cleanup = () => signal.removeEventListener('abort', onAbort)
      }
      const timer = setTimeout(() => {
        this.pending.delete(id)
        try { cleanup?.() } catch { /* ignore */ }
        reject(new Error(`MCP ${method} 超时`))
      }, timeout || this.timeoutMs)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer, cleanup })
      try {
        this._send({ jsonrpc: '2.0', id, method, params: params || {} })
      } catch (error) {
        this.pending.delete(id)
        clearTimeout(timer)
        try { cleanup?.() } catch { /* ignore */ }
        reject(error)
      }
    })
  }

  _failAll(error) {
    for (const [id, pending] of [...this.pending]) {
      this.pending.delete(id)
      clearTimeout(pending.timer)
      try { pending.cleanup?.() } catch { /* ignore */ }
      pending.reject(error)
    }
  }

  async callTool(name, args, signal) {
    if (name === 'wsl_safe_run') throw new Error('当前版本不提供 WSL 联动')
    if (!this.ready) await this.start()
    const result = await this._request('tools/call', { name, arguments: args || {} }, this.timeoutMs, signal)
    const text = Array.isArray(result?.content)
      ? result.content.filter(part => part && part.type === 'text').map(part => part.text).join('\n')
      : JSON.stringify(result ?? null)
    return { text: text || '(空结果)', isError: Boolean(result?.isError) }
  }

  dispose() {
    this.ready = false
    try { this.child?.kill() } catch { /* ignore */ }
    this.child = null
    this._failAll(new Error('MCP 客户端已关闭'))
  }
}
