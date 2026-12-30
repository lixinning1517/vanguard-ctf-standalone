import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { bundledPython, defaultPython } from './config.mjs'
import { listWslDistrosAsync, readComputeConfig } from '../dsh-ctf/lib/compute.js'

const CORE_LIBRARIES = [
  'dpkt', 'lief', 'unicorn', 'capstone', 'pefile', 'scapy',
  'z3', 'Crypto', 'sympy', 'gmpy2', 'PIL', 'py7zr',
]

function localTime(iso = new Date().toISOString()) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

function shortError(error) {
  const text = String(error?.stderr || error?.stdout || error?.message || error || '').trim()
  return text.replace(/\s+/g, ' ').slice(0, 400)
}

function probePython(pythonExe) {
  const code = [
    'import importlib.util as u, json, sys',
    `names = ${JSON.stringify(CORE_LIBRARIES)}`,
    'print(json.dumps({"version": sys.version.split()[0], "libraries": {n: bool(u.find_spec(n)) for n in names}}, ensure_ascii=False))',
  ].join('\n')
  try {
    const stdout = execFileSync(pythonExe, ['-I', '-c', code], {
      timeout: 15000,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    }).trim()
    const parsed = JSON.parse(stdout)
    const libraries = parsed?.libraries && typeof parsed.libraries === 'object' ? parsed.libraries : {}
    const available = CORE_LIBRARIES.filter(name => libraries[name] === true)
    const missing = CORE_LIBRARIES.filter(name => libraries[name] !== true)
    return { ok: true, exe: pythonExe, version: parsed?.version || '', libraries, available, missing }
  } catch (error) {
    return {
      ok: false,
      exe: pythonExe,
      version: '',
      libraries: {},
      available: [],
      missing: [...CORE_LIBRARIES],
      error: shortError(error),
    }
  }
}

async function probeWsl(home) {
  const cfg = readComputeConfig(home)
  const configuredDistro = String(cfg.wslDistro || 'Kali-Linux').trim() || 'Kali-Linux'
  if (process.platform !== 'win32') {
    return { enabled: Boolean(cfg.wslEnabled), available: false, distro: configuredDistro, distros: [], reason: 'not-windows' }
  }
  let distros = []
  try { distros = await listWslDistrosAsync() } catch { distros = [] }
  const names = distros.map(item => item.name).filter(Boolean)
  const match = distros.find(item => String(item.name || '').toLowerCase() === configuredDistro.toLowerCase())
  let reason = ''
  if (!cfg.wslEnabled) reason = '算力配置已关闭 WSL 联动'
  else if (!match) reason = names.length ? `未找到配置的 ${configuredDistro}（检测到：${names.join('、')}）` : '未检测到任何 WSL 分发版'
  return {
    enabled: Boolean(cfg.wslEnabled),
    available: Boolean(cfg.wslEnabled && match),
    distro: configuredDistro,
    state: match?.state || null,
    distros: names,
    reason,
  }
}

function probeRemote(controller, home) {
  const cfg = readComputeConfig(home)
  let saved = []
  try { saved = controller?.computeStore?.listMasked?.() || [] } catch { saved = [] }
  let discovered = []
  if (cfg.discoverSshConfig) {
    try {
      if (typeof controller?._cachedSshConfigHosts === 'function') discovered = controller._cachedSshConfigHosts(false) || []
    } catch { discovered = [] }
  }
  const enabledNodes = [...saved, ...discovered].filter(node => node && node.enabled !== false)
  return {
    enabled: cfg.remoteExecEnabled !== false,
    count: enabledNodes.length,
    names: enabledNodes.slice(0, 8).map(node => node.name || node.id || 'node'),
    sshDiscovered: discovered.length,
  }
}

function parseLooseJson(text) {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  try { return JSON.parse(raw) } catch { /* try a wider slice */ }
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)) } catch { return null }
  }
  return null
}

async function probeArsenal(mcp) {
  if (!mcp?.ready) return { ok: false, ready: false, available: null, total: null, error: 'MCP 未就绪' }
  try {
    const result = await mcp.callTool('doctor_arsenal', { view: 'arsenal' }, AbortSignal.timeout(20000))
    const data = parseLooseJson(result.text)
    const available = Number(data?.available)
    const total = Number(data?.total)
    return {
      ok: Boolean(data?.ok !== false && !result.isError),
      ready: true,
      available: Number.isFinite(available) ? available : null,
      total: Number.isFinite(total) ? total : null,
      error: result.isError ? shortError(result.text) : '',
    }
  } catch (error) {
    return { ok: false, ready: true, available: null, total: null, error: shortError(error) }
  }
}

function buildSummary(probe) {
  const lines = []
  lines.push(`- 启动实况探测（${probe.generatedAtLocal}，实际环境为准）：MCP ${probe.mcp.ready ? `就绪（${probe.mcp.tools} 个工具）` : '未就绪'}。`)
  lines.push(`- 工具箱目录：${probe.toolsDir}；参考卡目录：${probe.refsDir}（${probe.referenceCards} 份参考卡）。`)
  if (probe.python.ok) {
    if (probe.python.missing.length) {
      lines.push(`- MCP Python：${probe.python.exe}（${probe.python.version}，-I 隔离）。缺少可选库：${probe.python.missing.join('、')}。需要这些库时，请在 bash 中改用系统完整 Python（不要使用 -I）或采用标准库实现；受影响的 MCP 子命令报 ModuleNotFoundError 属于环境限制，不代表题目无解。`)
    } else {
      lines.push(`- MCP Python：${probe.python.exe}（${probe.python.version}，-I 隔离），核心可选库齐全。`)
    }
  } else {
    lines.push(`- MCP Python：${probe.python.exe}；依赖探测失败（${probe.python.error || '未知错误'}），可按工具实际返回判断。`)
  }
  if (probe.wsl.available) {
    lines.push(`- WSL：${probe.wsl.distro} 可用（状态 ${probe.wsl.state || '未知'}）；需要 Linux 工具链时可用 vanguard_ctf_wsl_safe_run。`)
  } else {
    lines.push(`- WSL：不可用${probe.wsl.reason ? `（${probe.wsl.reason}）` : ''}；不要调用 vanguard_ctf_wsl_safe_run，也不要假设 Kali 工具可用。`)
  }
  if (probe.remote.enabled && probe.remote.count > 0) {
    lines.push(`- 远端算力节点：${probe.remote.count} 个已启用（${probe.remote.names.join('、')}）；确需重算力时可用 remote_server_ops。`)
  } else {
    lines.push('- 远端算力节点：0 个已启用；不要尝试用 remote_server_ops 做算力调度。')
  }
  if (probe.arsenal.available != null && probe.arsenal.total != null) {
    lines.push(`- 离线武器库：${probe.arsenal.available}/${probe.arsenal.total} 可用${probe.arsenal.available === 0 ? '（未配置外部工具；doctor_arsenal 仅作巡检）' : ''}。`)
  } else if (probe.arsenal.error) {
    lines.push(`- 离线武器库：本次巡检失败（${probe.arsenal.error}）；不要依赖 doctor_arsenal 的武器库结论。`)
  }
  return lines.join('\n')
}

/**
 * Run the host's real-environment probe once at startup. All probes are
 * best-effort: a failure is recorded as unavailable rather than breaking the host.
 */
export async function probeHostEnvironment({ forkRoot, home, python, mcp, controller } = {}) {
  const started = Date.now()
  const generatedAt = new Date().toISOString()
  const toolsDir = path.join(forkRoot, 'dsh-guosai-preset', 'tools')
  const refsDir = path.join(forkRoot, 'dsh-guosai-preset', 'skills', 'guosai-2026', 'references')
  const pythonExe = python || defaultPython(forkRoot)
  let referenceCards = 0
  try { referenceCards = fs.readdirSync(refsDir).filter(name => name.endsWith('.md')).length } catch { referenceCards = 0 }
  const wslTask = probeWsl(home).catch(error => ({
    enabled: false, available: false, distro: '', distros: [], reason: shortError(error),
  }))
  const arsenalTask = probeArsenal(mcp)
  const [wsl, arsenal] = await Promise.all([wslTask, arsenalTask])
  const probe = {
    generatedAt,
    generatedAtLocal: localTime(generatedAt),
    durationMs: Date.now() - started,
    forkRoot,
    toolsDir,
    refsDir,
    referenceCards,
    python: { ...probePython(pythonExe), bundled: Boolean(bundledPython(forkRoot)) && path.resolve(pythonExe).toLowerCase() === path.resolve(bundledPython(forkRoot)).toLowerCase() },
    mcp: { ready: Boolean(mcp?.ready), tools: Array.isArray(mcp?.tools) ? mcp.tools.length : 0 },
    wsl,
    remote: probeRemote(controller, home),
    arsenal,
  }
  probe.summary = buildSummary(probe)
  return probe
}
