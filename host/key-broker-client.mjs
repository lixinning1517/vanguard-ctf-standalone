import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_WINDOWS_BROKER_PIPE,
  attachNdjsonReader,
  brokerError,
  writeNdjsonFrame,
} from './key-broker-protocol.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

function resolveDefaultWindowsHelperExe() {
  // In packaged portable / Program Files layout:
  // <installRoot>/CUSTCTF.exe
  // <installRoot>/CustCtfKeyBroker.exe
  // <installRoot>/resources/app/host/key-broker-client.mjs
  const candidates = [
    path.resolve(here, '..', '..', '..', 'CustCtfKeyBroker.exe'),
    path.resolve(here, '..', 'CustCtfKeyBroker.exe'),
  ]
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch { /* ignore */ }
  }
  return ''
}

/**
 * Client for the independent low-privilege Key Broker service.
 *
 * Security invariants:
 * 1. NEVER read pipe paths, helper paths, or reusable credentials from environment variables,
 *    CLI arguments, or user-writable config files.
 * 2. NEVER trust `isolationVerified` self-reported by the pipe server alone.
 * 3. Every single request (not just a preceding `status` probe!) independently verifies the
 *    server identity and protected executable path ON THE EXACT CONNECTED PIPE HANDLE BEFORE
 *    writing the request frame or API key:
 *    - Production Windows (`win32` without programmatic test socket): invokes the bundled
 *      `CustCtfKeyBroker.exe --client-request` helper, which checks its own non-user-writable
 *      NTFS DACL, connects to `\\.\pipe\CustCtfKeyBrokerV1` with `TokenImpersonationLevel.Identification`,
 *      and calls Win32 `GetNamedPipeServerProcessId(pipe.SafePipeHandle, out serverPid)` + SCM
 *      `CustCtfKeyBroker` PID/service-account check + server binary DACL check on THAT handle
 *      before transmitting a single byte of the request!
 *    - Programmatic socket transport (synthetic tests): requires an explicit `verifyServerPeer(socket)`
 *      that runs on THAT exact connected `socket` right after `connect` and BEFORE writing any
 *      request frame. Missing or unverified `verifyServerPeer` defaults to DENY (destroys socket
 *      before writing a single byte).
 */
export function createKeyBrokerClient(options = {}) {
  const platform = options.platform || process.platform
  const explicitPipe = typeof options.pipePath === 'string' ? options.pipePath.trim() : ''
  const verifyServerPeer = typeof options.verifyServerPeer === 'function' ? options.verifyServerPeer : null
  const windowsHelperExe = !explicitPipe && platform === 'win32'
    ? (typeof options.helperExePath === 'string' ? options.helperExePath.trim() : resolveDefaultWindowsHelperExe())
    : ''

  const useWindowsNativeBridge = Boolean(!explicitPipe && platform === 'win32' && windowsHelperExe)
  const useVerifiedSocket = Boolean(explicitPipe)
  const supported = useWindowsNativeBridge || useVerifiedSocket
  const pipePath = explicitPipe || (platform === 'win32' ? DEFAULT_WINDOWS_BROKER_PIPE : '')
  const connectTimeoutMs = Math.max(100, Number(options.connectTimeoutMs) || 3000)

  function unavailableSummary(reason = 'unavailable', detail = '') {
    return {
      supported,
      available: false,
      isolationVerified: false,
      clientServerVerified: false,
      reason,
      detail,
      serviceAccount: '',
      httpsOnly: true,
      quota: null,
      usage: null,
      providers: {},
    }
  }

  async function verifySocketServerIdentity(socket, method) {
    if (!verifyServerPeer) {
      throw brokerError(
        '缺少客户端独立的服务端进程身份校验器，已默认拒绝发送请求',
        'broker_server_verifier_missing',
        503,
      )
    }
    let result
    try {
      result = await verifyServerPeer(socket, { method, pipePath })
    } catch (error) {
      throw brokerError(
        error?.message || '客户端独立核实凭据服务身份失败，已中止连接',
        error?.code || 'broker_server_unverified',
        error?.statusCode || 503,
      )
    }
    const serverSid = String(result?.serverSid ?? '').trim()
    const clientSid = String(result?.clientSid ?? '').trim()
    const verified = result?.verified === true
      && Boolean(serverSid)
      && Boolean(clientSid)
      && serverSid !== clientSid
      && result?.serverPathProtected === true
    if (!verified) {
      throw brokerError(
        result?.reason || '客户端独立核实服务端身份或受保护目录失败，已中止发送密钥与请求',
        'broker_server_unverified',
        503,
      )
    }
    return { serverSid, clientSid }
  }

  async function openVerifiedSocket(method, timeoutMs = connectTimeoutMs) {
    if (!useVerifiedSocket || !pipePath) {
      throw brokerError(
        '当前环境未启用受验证的独立密钥托管服务连接',
        'broker_unsupported_platform',
        503,
      )
    }
    const socket = await new Promise((resolve, reject) => {
      const sock = net.createConnection(pipePath)
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        try { sock.destroy() } catch { /* ignore */ }
        reject(brokerError('连接托管凭据服务超时，请确认服务正在运行', 'broker_unavailable', 503))
      }, timeoutMs)
      timer.unref?.()

      sock.once('connect', () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(sock)
      })
      sock.once('error', err => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const code = err?.code === 'EACCES' || err?.code === 'EPERM'
          ? 'broker_client_forbidden'
          : 'broker_unavailable'
        const msg = code === 'broker_client_forbidden'
          ? '托管凭据服务拒绝了当前客户端进程的本地连接权限'
          : '托管凭据服务未运行或不可用，已安全拒绝托管密钥操作'
        reject(brokerError(msg, code, code === 'broker_client_forbidden' ? 403 : 503))
      })
    })

    // CRITICAL: Verify server identity ON THIS EXACT SOCKET HANDLE before writing a single byte!
    try {
      const peerCheck = await verifySocketServerIdentity(socket, method)
      return { socket, peerCheck }
    } catch (error) {
      try { socket.destroy() } catch { /* ignore */ }
      throw error
    }
  }

  /**
   * Windows native bridge transport (`CustCtfKeyBroker.exe --client-request`).
   * Inside C#, it connects `NamedPipeClientStream` (`TokenImpersonationLevel.Identification`),
   * verifies `GetNamedPipeServerProcessId(pipe.SafePipeHandle)` against SCM `CustCtfKeyBroker`
   * service PID/account and NTFS non-user-writable DACLs BEFORE reading or forwarding the request
   * frame onto the pipe!
   */
  function spawnWindowsVerifiedBridge() {
    if (!useWindowsNativeBridge || !windowsHelperExe || !fs.existsSync(windowsHelperExe)) {
      throw brokerError('未找到受保护的 Windows 凭据服务校验组件，已默认拒绝调用', 'broker_helper_missing', 503)
    }
    const cleanEnv = {
      SystemRoot: process.env.SystemRoot || 'C:\\Windows',
      WINDIR: process.env.WINDIR || 'C:\\Windows',
    }
    return spawn(windowsHelperExe, ['--client-request'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: cleanEnv,
    })
  }

  async function callUnaryViaWindowsBridge(method, params = {}, timeoutMs = 15000) {
    const child = spawnWindowsVerifiedBridge()
    const id = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      let settled = false
      let stderrText = ''
      const finish = (fn, val) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { child.kill() } catch { /* ignore */ }
        fn(val)
      }
      const timer = setTimeout(() => {
        finish(reject, brokerError('托管凭据服务校验或响应超时', 'broker_timeout', 504))
      }, timeoutMs)
      timer.unref?.()

      child.stderr.setEncoding('utf8')
      child.stderr.on('data', chunk => {
        if (stderrText.length < 1024) stderrText += chunk
      })

      attachNdjsonReader(
        child.stdout,
        frame => {
          if (!frame || frame.id !== id || frame.type !== 'response') return
          if (frame.ok) {
            if (frame.clientServerVerified !== true) {
              finish(
                reject,
                brokerError(
                  '客户端未完成 GetNamedPipeServerProcessId 独立服务端校验，已拒绝信任响应',
                  'broker_server_unverified',
                  503,
                ),
              )
              return
            }
            finish(resolve, { result: frame.result, clientServerVerified: true })
          } else {
            const err = frame.error || {}
            finish(
              reject,
              brokerError(
                err.message || '托管凭据服务请求被拒绝',
                err.code || 'broker_error',
                err.statusCode || 400,
              ),
            )
          }
        },
        err => finish(reject, err),
      )

      child.once('error', err => {
        finish(reject, brokerError(`无法启动本地凭据管道校验组件：${err?.message || err}`, 'broker_unavailable', 503))
      })
      child.once('close', code => {
        if (!settled) {
          const detail = stderrText.trim().slice(0, 240)
          finish(
            reject,
            brokerError(
              detail || `托管凭据服务连接关闭（退出码 ${code ?? 'unknown'}）`,
              'broker_unavailable',
              503,
            ),
          )
        }
      })

      writeNdjsonFrame(child.stdin, { id, type: 'request', method, params })
    })
  }

  async function callUnary(method, params = {}, timeoutMs = 15000) {
    if (useWindowsNativeBridge) {
      return callUnaryViaWindowsBridge(method, params, timeoutMs)
    }
    const { socket } = await openVerifiedSocket(method, Math.min(connectTimeoutMs, timeoutMs))
    const id = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (fn, val) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try { socket.end() } catch { /* ignore */ }
        try { socket.destroy() } catch { /* ignore */ }
        fn(val)
      }
      const timer = setTimeout(() => {
        finish(reject, brokerError('托管凭据服务响应超时', 'broker_timeout', 504))
      }, timeoutMs)
      timer.unref?.()

      attachNdjsonReader(
        socket,
        frame => {
          if (!frame || frame.id !== id || frame.type !== 'response') return
          if (frame.ok) {
            finish(resolve, { result: frame.result, clientServerVerified: true })
          } else {
            const err = frame.error || {}
            finish(
              reject,
              brokerError(
                err.message || '托管凭据服务请求被拒绝',
                err.code || 'broker_error',
                err.statusCode || 400,
              ),
            )
          }
        },
        err => finish(reject, err),
      )

      socket.once('error', err => {
        finish(reject, brokerError(`托管凭据服务连接中断：${err?.message || err}`, 'broker_unavailable', 503))
      })
      socket.once('close', () => {
        if (!settled) {
          finish(reject, brokerError('托管凭据服务已关闭连接', 'broker_unavailable', 503))
        }
      })

      writeNdjsonFrame(socket, { id, type: 'request', method, params })
    })
  }

  async function status() {
    if (!supported) {
      return unavailableSummary('unsupported_platform', '独立密钥托管服务仅在受保护安装的 Windows 服务环境启用。')
    }
    try {
      const { result, clientServerVerified } = await callUnary('status', {}, 3500)
      // NEVER trust pipe self-reported isolationVerified unless clientServerVerified independently succeeded!
      const verified = clientServerVerified === true && result?.isolationVerified === true
      return {
        supported: true,
        available: verified,
        serviceReachable: true,
        clientServerVerified: clientServerVerified === true,
        isolationVerified: verified,
        reason: verified ? 'ready' : String(result?.isolationReason || 'isolation_unverified'),
        detail: verified
          ? ''
          : '凭据服务身份、受保护安装目录或专属存储 ACL 校验未通过，已保持安全默认并禁用服务托管。',
        serviceAccount: String(result?.serviceAccount || ''),
        httpsOnly: result?.httpsOnly !== false,
        quota: result?.quota || null,
        usage: result?.usage || null,
        providers: verified && result?.providers && typeof result.providers === 'object' ? result.providers : {},
      }
    } catch (error) {
      return unavailableSummary(
        error?.code || 'broker_unavailable',
        error?.message || '托管凭据服务未启动或无法通过身份核验。',
      )
    }
  }

  async function setKey({ provider, baseURL, apiKey, confirmPreviousBaseURL }) {
    // Same-connection verification happens inside callUnary BEFORE writing `apiKey` to the pipe/socket!
    const { result } = await callUnary(
      'setKey',
      { provider, baseURL, apiKey, confirmPreviousBaseURL },
      10000,
    )
    return result
  }

  async function clearKey({ provider }) {
    const { result } = await callUnary('clearKey', { provider }, 10000)
    return result
  }

  async function discoverModels({ provider, baseURL, apiKey, confirmPreviousBaseURL, timeoutMs = 12000 }) {
    // Same-connection verification happens inside callUnary BEFORE writing `apiKey` to the pipe/socket!
    const { result } = await callUnary(
      'discoverModels',
      { provider, baseURL, ...(apiKey ? { apiKey } : {}), confirmPreviousBaseURL, timeoutMs },
      timeoutMs + 5000,
    )
    return result
  }

  async function* streamChatViaWindowsBridge({ provider, baseURL, body, signal }) {
    const child = spawnWindowsVerifiedBridge()
    const id = crypto.randomUUID()
    const queue = []
    let wake = null
    let closed = false
    let terminalError = null

    const notify = () => {
      if (wake) {
        const fn = wake
        wake = null
        fn()
      }
    }
    const onAbort = () => {
      writeNdjsonFrame(child.stdin, { id, type: 'abort' })
    }
    if (signal) {
      if (signal.aborted) {
        try { child.kill() } catch { /* ignore */ }
        yield { type: 'finish', reason: { kind: 'aborted' } }
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    attachNdjsonReader(
      child.stdout,
      frame => {
        if (!frame || frame.id !== id) return
        if (frame.type === 'chunk' && frame.chunk) {
          if (frame.clientServerVerified !== true) {
            terminalError = brokerError('客户端未核实流式凭据服务身份', 'broker_server_unverified', 503)
            closed = true
            notify()
            return
          }
          queue.push(frame.chunk)
          notify()
          return
        }
        if (frame.type === 'response') {
          if (!frame.ok) {
            const err = frame.error || {}
            terminalError = brokerError(
              err.message || '托管凭据服务代发模型请求失败',
              err.code || 'broker_error',
              err.statusCode || 502,
            )
          } else if (frame.clientServerVerified !== true) {
            terminalError = brokerError('客户端未核实凭据服务身份', 'broker_server_unverified', 503)
          }
          closed = true
          notify()
        }
      },
      err => {
        terminalError = err
        closed = true
        notify()
      },
    )

    child.once('error', err => {
      if (!closed && !terminalError) {
        terminalError = brokerError(`本地凭据校验组件异常：${err?.message || err}`, 'broker_unavailable', 503)
      }
      closed = true
      notify()
    })
    child.once('close', () => {
      if (!closed && !terminalError) {
        terminalError = brokerError('托管凭据服务连接在流式响应完成前关闭', 'broker_unavailable', 503)
      }
      closed = true
      notify()
    })

    writeNdjsonFrame(child.stdin, {
      id,
      type: 'request',
      method: 'chatCompletions',
      params: { provider, baseURL, body },
    })

    try {
      while (true) {
        while (queue.length > 0) {
          yield queue.shift()
        }
        if (terminalError) throw terminalError
        if (closed) break
        await new Promise(resolve => { wake = resolve })
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort)
      try { child.stdin.end() } catch { /* ignore */ }
      try { child.kill() } catch { /* ignore */ }
    }
  }

  async function* streamChat({ provider, baseURL, body, signal }) {
    if (useWindowsNativeBridge) {
      yield* streamChatViaWindowsBridge({ provider, baseURL, body, signal })
      return
    }
    // Same-connection verification happens on `socket` BEFORE writing the request!
    const { socket } = await openVerifiedSocket('chatCompletions')
    const id = crypto.randomUUID()
    const queue = []
    let wake = null
    let closed = false
    let terminalError = null

    const notify = () => {
      if (wake) {
        const fn = wake
        wake = null
        fn()
      }
    }

    const onAbort = () => {
      writeNdjsonFrame(socket, { id, type: 'abort' })
    }
    if (signal) {
      if (signal.aborted) {
        try { socket.destroy() } catch { /* ignore */ }
        yield { type: 'finish', reason: { kind: 'aborted' } }
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    attachNdjsonReader(
      socket,
      frame => {
        if (!frame || frame.id !== id) return
        if (frame.type === 'chunk' && frame.chunk) {
          queue.push(frame.chunk)
          notify()
          return
        }
        if (frame.type === 'response') {
          if (!frame.ok) {
            const err = frame.error || {}
            terminalError = brokerError(
              err.message || '托管凭据服务代发模型请求失败',
              err.code || 'broker_error',
              err.statusCode || 502,
            )
          }
          closed = true
          notify()
        }
      },
      err => {
        terminalError = err
        closed = true
        notify()
      },
    )

    socket.once('error', err => {
      if (!closed && !terminalError) {
        terminalError = brokerError(
          `托管凭据服务连接中断：${err?.message || err}`,
          'broker_unavailable',
          503,
        )
      }
      closed = true
      notify()
    })
    socket.once('close', () => {
      if (!closed && !terminalError) {
        terminalError = brokerError('托管凭据服务在响应完成前关闭连接', 'broker_unavailable', 503)
      }
      closed = true
      notify()
    })

    writeNdjsonFrame(socket, {
      id,
      type: 'request',
      method: 'chatCompletions',
      params: { provider, baseURL, body },
    })

    try {
      while (true) {
        while (queue.length > 0) {
          yield queue.shift()
        }
        if (terminalError) throw terminalError
        if (closed) break
        await new Promise(resolve => { wake = resolve })
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort)
      try { socket.end() } catch { /* ignore */ }
      try { socket.destroy() } catch { /* ignore */ }
    }
  }

  return {
    supported,
    pipePath,
    status,
    setKey,
    clearKey,
    discoverModels,
    streamChat,
  }
}
