import fs from 'node:fs'
import path from 'node:path'

/**
 * Resolve a host path for an Agent tool and keep it inside the workspace.
 * Internal helper; guestToHostPath adds sandbox /work compatibility.
 */
function resolveHostPath(root, relative, allowRoot = false) {
  const normalizedRoot = path.resolve(String(root ?? ''))
  const rel = String(relative ?? '').replaceAll('/', path.sep).replaceAll('\\', path.sep)
  // Challenge prompts sometimes contain absolute paths inside the workspace.
  // Keep allowing those, while rejecting paths that escape the workspace.
  const full = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(normalizedRoot, rel)
  const suffix = path.relative(normalizedRoot, full)
  if (path.isAbsolute(suffix) || suffix === '..' || suffix.startsWith('..' + path.sep)) {
    throw new Error('路径超出了工作目录')
  }
  if (!allowRoot && !suffix) throw new Error('请指定文件路径')
  // Check each existing component, including dangling links and Windows junctions.
  // Checking realpath on the final file alone misses writes to a new child.
  let current = normalizedRoot
  for (const part of ['', ...suffix.split(path.sep).filter(Boolean)]) {
    current = path.join(current, part)
    const stat = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!stat) break
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink > 1)) {
      throw new Error('禁止通过链接访问工作目录文件')
    }
  }
  return full
}

/**
 * Accept both host paths/relative paths and the sandbox-visible /work/...
 * form, returning a host absolute path under root.
 */
export function guestToHostPath(root, relative, allowRoot = false) {
  let rel = String(relative ?? '')
  if (rel === '/work' || rel === '/work/') rel = '.'
  else if (rel.startsWith('/work/')) rel = rel.slice('/work/'.length)
  return resolveHostPath(root, rel, allowRoot)
}

export function resolveInside(root, relative, allowRoot = false) {
  return guestToHostPath(root, relative, allowRoot)
}

/** Convert a host absolute path inside root to the Linux sandbox /work path. */
export function hostToGuestPath(root, inputPath, allowRoot = true) {
  const hostAbs = guestToHostPath(root, inputPath, allowRoot)
  const rel = path.relative(path.resolve(root), hostAbs)
  if (!rel || rel === '.') return '/work'
  return '/work/' + rel.split(path.sep).join('/')
}

// Fields that are local paths for one or more vanguard_ctf_* MCP tools.
// File arguments are resolved against the current challenge directory so the
// MCP child process (whose cwd is dsh-guosai-preset/tools/) behaves like the
// built-in file tools and bash.
const MCP_PATH_KEYS = new Set([
  'file',
  'out',
  'out_dir',
  'dir',
  // `target` is conditional; handled separately below.
  'stage',
  'pull_dst',
  'script',
  'wordlist',
  'nested_out',
  'orig',
  'qr_dir',
  'xor_with',
  'fix_pcap',
  'tls_keylog',
  'dump_idat',
  'extract_apng',
  'snapshot',
  'ssh_config',
  'suspect_file',
  'compare_file',
  'test_file',
])

// `target` means different things across tools. Only resolve it for tools where
// it can denote a local file/directory, and only when the value actually looks
// local (URLs, hostnames and hex payloads are left untouched).
const MCP_TARGET_LOCAL_TOOLS = new Set([
  'cloud_config_audit',
  'web_js_recon',
  'web_session_audit',
  'protobuf_decode',
])

function looksRemote(value) {
  const text = String(value ?? '').trim()
  if (!text) return true
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return true
  if (/^(?:mailto|tel|data|ssh|file):/i.test(text)) return true
  return false
}

function looksLikeLocalTarget(toolName, value, args, root) {
  const text = String(value ?? '').trim()
  if (!text || looksRemote(text)) return false
  if (toolName === 'web_session_audit' && String(args?.action ?? '').toLowerCase() !== 'audit') return false
  if (toolName === 'protobuf_decode' && (args?.hex === true || args?.hex === 'true')) return false
  if (/^[A-Za-z]:[\\/]/.test(text) || /^[\\/]/.test(text) || /^\.{1,2}[\\/]/.test(text)) return true
  if (text.includes('/') || text.includes('\\')) return true
  // A bare long hex/base64 token is likely protobuf data or a session value, not a file name.
  if (/^[A-Za-z0-9+/=_-]{16,}$/.test(text) && !/\.[A-Za-z0-9]{1,8}$/.test(text)) return false
  try { return fs.existsSync(path.join(root, text)) } catch { return false }
}

export function resolveMcpPathArgs(toolName, rawArgs, root, { toGuest = false } = {}) {
  const input = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
  const args = { ...input }
  const mapPath = (value) => {
    const hostAbs = guestToHostPath(root, value, false)
    return toGuest ? hostToGuestPath(root, hostAbs, false) : hostAbs
  }
  for (const key of MCP_PATH_KEYS) {
    if (key === 'target') continue
    const value = args[key]
    if (typeof value === 'string' && value.trim()) {
      args[key] = mapPath(value)
    }
  }
  if (MCP_TARGET_LOCAL_TOOLS.has(toolName) && typeof args.target === 'string'
    && looksLikeLocalTarget(toolName, args.target, args, root)) {
    args.target = mapPath(args.target)
  }
  return args
}

/** Tool names which are real MCP names, used to canonicalise route hints. */
export function normalizeToolMentionMap(toolNames = []) {
  const map = new Map()
  for (const name of toolNames) map.set(name, name)
  map.set('bin_inspect', 'bin_analyze')
  map.set('misc_img_deep', 'misc_image_deep')
  map.set('misc_text_steg', 'misc_text_decode')
  return map
}

/** Prefix unqualified MCP tool names mentioned in route hints. */
export function prefixMcpToolMentions(text, toolNames = []) {
  let out = String(text ?? '')
  const canonical = new Set(toolNames.filter(Boolean))
  for (const [alias, target] of normalizeToolMentionMap([...canonical])) {
    if (!canonical.has(target) && !canonical.has(alias)) continue
    const re = new RegExp(`(?<![A-Za-z0-9_])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g')
    out = out.replace(re, target)
  }
  const names = [...canonical].sort((a, b) => b.length - a.length)
  for (const name of names) {
    const re = new RegExp(`(?<![A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`, 'g')
    out = out.replace(re, `vanguard_ctf_${name}`)
  }
  return out
}
