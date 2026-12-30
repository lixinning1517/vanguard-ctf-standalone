import fs from 'node:fs'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN_NAME = process.platform === 'win32' ? 'dsh-ctf-core.exe' : 'dsh-ctf-core'
const BIN_PATH = path.resolve(HERE, '..', 'bin', BIN_NAME)

let cachedInfo = null

/**
 * Inspect native Rust helper availability once and cache in memory (zero recurring I/O).
 */
export function getNativeEngineInfo() {
  if (cachedInfo) return cachedInfo
  try {
    const st = fs.statSync(BIN_PATH)
    if (st.isFile()) {
      let version = '1.9.0-vanguard'
      let arch = `${process.arch}-${process.platform}`
      try {
        const out = execFileSync(BIN_PATH, ['version'], {
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
        const parsed = JSON.parse(out)
        if (parsed?.ok) {
          version = parsed.version || version
          arch = parsed.arch || arch
        }
      } catch { /* fall back to defaults */ }
      cachedInfo = {
        available: true,
        engine: 'rust-native',
        binaryName: BIN_NAME,
        binaryPath: BIN_PATH,
        bytes: st.size,
        version,
        arch,
      }
      return cachedInfo
    }
  } catch { /* unavailable */ }
  cachedInfo = {
    available: false,
    engine: 'js-fallback',
    binaryName: BIN_NAME,
    binaryPath: BIN_PATH,
    bytes: 0,
    version: '1.9.0-vanguard',
    arch: `${process.arch}-${process.platform}`,
  }
  return cachedInfo
}

/**
 * Run native Rust core asynchronously (non-blocking, windowsHide: true).
 * Returns parsed JSON object or null if binary missing / fails.
 */
export function runNativeJsonAsync(args, timeoutMs = 5000) {
  if (!getNativeEngineInfo().available) return Promise.resolve(null)
  return new Promise((resolve) => {
    try {
      execFile(
        BIN_PATH,
        args,
        {
          encoding: 'utf8',
          timeout: timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
        },
        (err, stdout) => {
          if (err || !stdout) {
            resolve(null)
            return
          }
          try {
            const parsed = JSON.parse(stdout.trim())
            resolve(parsed?.ok ? parsed : null)
          } catch {
            resolve(null)
          }
        },
      )
    } catch {
      resolve(null)
    }
  })
}

/**
 * Run native Rust core synchronously (only for legacy sync helpers).
 * Returns parsed JSON object or null if binary missing / fails.
 */
export function runNativeJsonSync(args, timeoutMs = 4000) {
  if (!getNativeEngineInfo().available) return null
  try {
    const out = execFileSync(BIN_PATH, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (!out) return null
    const parsed = JSON.parse(out)
    return parsed?.ok ? parsed : null
  } catch {
    return null
  }
}
