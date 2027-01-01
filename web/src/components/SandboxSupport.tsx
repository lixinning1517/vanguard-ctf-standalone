import { Download, Zap } from 'lucide-react'
import { api, errorMessage } from '../api'
import { useApp } from '../store/AppStore'
import { Alert, Button, Spinner } from './ui'

const ENABLE_WSL_LABEL = '一键开启 Windows 内置 Linux 沙盒支持（仅首次需重启电脑）'

function formatMb(bytes: number): string {
  const mb = Number(bytes || 0) / 1024 / 1024
  return mb >= 10 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`
}

function reasonLabel(reason: string): string {
  if (!reason) return ''
  if (reason === 'disabled_by_config') return '已通过环境变量关闭沙盒'
  if (reason === 'no_sandbox_backend_ready') return '未检测到 Docker 镜像或专用 WSL2 分发版'
  if (reason === 'wsl_unavailable') return 'WSL 不可用'
  if (reason.startsWith('docker_image_missing:')) return '未找到 Docker 镜像'
  if (reason.startsWith('wsl_distro_missing:')) return '专用 WSL2 分发版尚未导入'
  return reason
}

function EnableWslButton({ busy, started, onEnable }: { busy: boolean; started: boolean; onEnable: () => void }) {
  return (
    <div className="sandbox-setup-row">
      <Button
        variant="primary"
        size="sm"
        icon={<Zap size={14} />}
        className="sandbox-enable-btn"
        loading={busy}
        disabled={started}
        onClick={onEnable}
      >
        {started ? '已发起安装，等待重启电脑' : ENABLE_WSL_LABEL}
      </Button>
    </div>
  )
}

function ImportBundledButton({ busy, retry, onImport }: { busy: boolean; retry?: boolean; onImport: () => void }) {
  return (
    <div className="sandbox-setup-row">
      <Button variant="primary" size="sm" icon={<Download size={14} />} loading={busy && !retry} disabled={busy} onClick={onImport}>
        {retry ? '重试导入离线 Linux 沙盒' : '立即导入离线 Linux 沙盒'}
      </Button>
    </div>
  )
}

/** Compact global banner shown above the workspace when one-time setup is needed. */
export function SandboxSupportBanner() {
  const { sandboxStatus: status, refreshSandboxStatus, notify } = useApp()
  if (!status || !['blocked', 'local'].includes(status.mode)) return null
  async function authorize() {
    if (!window.confirm('允许本次运行中的所有工作空间使用本机权限？命令和附件工具可读取、修改当前用户的文件并访问网络。仅限可信题目。重启应用后授权失效。')) return
    try {
      await api.post('/app/sandbox/authorize-local', { acceptHostFileAccess: true })
      await refreshSandboxStatus()
    } catch (error) { notify('error', errorMessage(error)) }
  }
  return (
    <>
      <div className="execution-warning">
        <Alert kind="warning">
          {status.mode === 'blocked'
            ? <strong>任务已阻止 · {reasonLabel(status.reason || '')}。请修复沙盒配置后重启应用。</strong>
            : <>
              <strong>本地执行 · 非沙盒</strong>　命令可访问当前用户的文件。
              {status.localAuthorized ? '本次运行已授权，仅处理可信题目。' :
                <Button size="sm" onClick={() => { void authorize() }}>确认风险并允许本地执行</Button>}
            </>}
        </Alert>
      </div>
      {status.isWindows && status.setupRecommended ? (
        <details className="setup-details">
          <summary>隔离环境设置</summary>
          <SetupBanner />
        </details>
      ) : null}
    </>
  )
}

function SetupBanner() {
  const {
    sandboxStatus: status, sandboxBusy, wslInstallStarted, enableWslSupport, importBundledSandbox,
  } = useApp()
  if (!status || !status.isWindows || !status.setupRecommended) return null

  if (!status.wsl.available) {
    return (
      <div className="sandbox-setup-banner">
        <Alert kind="warning">
          <strong>Windows 内置 Linux 沙盒尚未启用</strong>
          <div>启用后可免 Docker 使用完整的离线 Linux CTF 工具链。仅首次需要安装 WSL2 并重启电脑，过程中会弹出 UAC 确认。</div>
          {wslInstallStarted ? <div className="sandbox-setup-message">已发起安装。请在 UAC 提示中确认；安装完成后重启电脑，之后会自动导入离线沙盒。</div> : null}
          <EnableWslButton busy={sandboxBusy === 'enable'} started={wslInstallStarted} onEnable={() => { void enableWslSupport() }} />
        </Alert>
      </div>
    )
  }

  if (status.import.inProgress) {
    return (
      <div className="sandbox-setup-banner">
        <Alert kind="info">
          <strong className="sandbox-setup-inline"><Spinner size={12} /> 正在导入离线 Linux 沙盒（首次启动一次性操作）…</strong>
          <div>分发版：{status.distro}。无需联网、管理员权限或用户干预；完成后会自动切换到 WSL2 沙盒。</div>
        </Alert>
      </div>
    )
  }

  if (status.distroExists) return null

  if (status.import.ok === false && status.import.finishedAt) {
    return (
      <div className="sandbox-setup-banner">
        <Alert kind="warning">
          <strong>离线 Linux 沙盒导入失败</strong>
          <div className="sandbox-setup-error">{status.import.error || '未知错误'}</div>
          <ImportBundledButton busy={sandboxBusy === 'import'} retry onImport={() => { void importBundledSandbox() }} />
        </Alert>
      </div>
    )
  }

  if (!status.bundledRootfs.exists) return null

  return (
    <div className="sandbox-setup-banner">
      <Alert kind="info">
        <strong>检测到内置离线 Linux 沙盒</strong>
        <div>将导入 {status.distro}（{formatMb(status.bundledRootfs.sizeBytes)}），无需 Docker、联网或管理员权限。</div>
        <ImportBundledButton busy={sandboxBusy === 'import'} onImport={() => { void importBundledSandbox() }} />
      </Alert>
    </div>
  )
}

/** Sandbox status + first-run controls shown in the application settings modal. */
export function SandboxSettingsSection() {
  const {
    sandboxStatus: status, sandboxBusy, wslInstallStarted, enableWslSupport, importBundledSandbox,
  } = useApp()
  if (!status) {
    return (
      <section className="settings-section">
        <div className="settings-section-title">Linux 沙盒</div>
        <div className="sandbox-setup-message">正在读取沙盒状态…</div>
      </section>
    )
  }

  const modeText = status.mode === 'docker'
    ? `Docker 沙盒（${status.image || 'vanguard-ctf-sandbox'}）`
    : status.mode === 'wsl'
      ? `WSL2 沙盒（${status.distro}）`
      : status.mode === 'blocked' ? '任务已阻止 · ' + reasonLabel(status.reason || '')
      : `本地执行（未启用沙盒）${status.reason ? ` · ${reasonLabel(status.reason)}` : ''}`

  return (
    <section className="settings-section">
      <div className="settings-section-title">Linux 沙盒</div>
      <dl className="info-list">
        <div><dt>执行模式</dt><dd>{modeText}</dd></div>
        {status.isWindows ? (
          <>
            <div>
              <dt>WSL2 内核</dt>
              <dd>
                {status.wsl.available
                  ? `可用${status.wsl.kernelVersion ? ` · Kernel ${status.wsl.kernelVersion}` : ''}${status.wsl.wslVersion ? ` · WSL ${status.wsl.wslVersion}` : ''}`
                  : (status.wsl.installed ? 'WSL 已安装，但 WSL2 内核不可用或需要更新' : '未安装或未启用 WSL2')}
              </dd>
            </div>
            <div><dt>专用分发版</dt><dd>{status.distroExists ? `${status.distro} 已导入` : `${status.distro} 尚未导入`}</dd></div>
            <div>
              <dt>离线 rootfs</dt>
              <dd>{status.bundledRootfs.exists ? `${status.bundledRootfs.filename}（${formatMb(status.bundledRootfs.sizeBytes)}）` : '未内置离线 rootfs'}</dd>
            </div>
            {status.import.inProgress ? (
              <div><dt>导入状态</dt><dd><span className="sandbox-setup-inline"><Spinner size={12} /> 正在导入…</span></dd></div>
            ) : status.import.ok === false && status.import.finishedAt ? (
              <div><dt>导入状态</dt><dd className="sandbox-setup-error">导入失败：{status.import.error || '未知错误'}</dd></div>
            ) : status.import.ok === true ? (
              <div><dt>导入状态</dt><dd>{status.import.message || '已导入'}</dd></div>
            ) : null}
          </>
        ) : (
          <div><dt>WSL2</dt><dd>仅 Windows 支持内置 WSL2 沙盒。</dd></div>
        )}
      </dl>

      {status.isWindows && !status.wsl.available ? (
        <>
          <div className="sandbox-setup-message">
            {wslInstallStarted
              ? '已发起 WSL2 安装/启用。请在 UAC 提示中确认；安装完成后重启电脑，之后会自动导入离线沙盒。'
              : '一键开启后会请求一次 UAC 管理员确认，仅用于安装 Windows 内置 WSL2 组件；完成后需要重启电脑。'}
          </div>
          <EnableWslButton busy={sandboxBusy === 'enable'} started={wslInstallStarted} onEnable={() => { void enableWslSupport() }} />
        </>
      ) : null}

      {status.isWindows && status.canImportBundled ? (
        <>
          <div className="sandbox-setup-message">导入过程不需要管理员权限或联网，完成后会自动切换到 WSL2 沙盒。</div>
          <ImportBundledButton
            busy={sandboxBusy === 'import'}
            retry={status.import.ok === false && Boolean(status.import.finishedAt)}
            onImport={() => { void importBundledSandbox() }}
          />
        </>
      ) : null}

      {status.isWindows && status.wsl.available && status.bundledRootfs.exists && !status.distroExists && !status.import.inProgress && !status.canImportBundled ? (
        <div className="sandbox-setup-message">检测到可用的 WSL2 内核与离线 rootfs，但当前沙盒模式由环境变量控制。</div>
      ) : null}
      {status.isWindows && status.wsl.available && !status.bundledRootfs.exists ? (
        <div className="sandbox-setup-message">当前安装包未内置离线 rootfs；请检查沙盒配置。</div>
      ) : null}
    </section>
  )
}
