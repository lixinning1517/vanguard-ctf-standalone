import { api, errorMessage } from '../api'
import { useApp } from '../store/AppStore'
import { Alert, Button } from './ui'

export function LocalExecutionBanner({ onOpenModelSettings }: { onOpenModelSettings?: () => void }) {
  const { sandboxStatus: status, settings, refreshSandboxStatus, refreshSettings, notify } = useApp()
  if (!status || !['blocked', 'local'].includes(status.mode)) return null
  const savedCredentialsBlocking = Boolean(
    status.savedCredentialsPresent
    || settings?.savedCredentialsPresent
    || settings?.providers.some(item => item.hasSavedKey || item.keySource === 'saved'),
  )
  async function authorize() {
    if (!window.confirm('允许本次运行中的所有工作空间使用本机权限？命令和附件工具可读取、修改当前用户的文件并访问网络。仅限可信题目。重启应用后授权失效。')) return
    try {
      await api.post('/app/sandbox/authorize-local', { acceptHostFileAccess: true })
      await Promise.all([refreshSandboxStatus(), refreshSettings()])
    } catch (error) {
      await Promise.all([refreshSandboxStatus(), refreshSettings()]).catch(() => {})
      notify('error', errorMessage(error))
    }
  }
  return (
    <div className="execution-warning">
      <Alert kind="warning">
        {status.mode === 'blocked'
          ? <strong>任务已阻止 · 当前配置要求隔离执行，本版本仅支持本机执行。</strong>
          : <>
            <strong>本机执行 · 无隔离</strong>
            {status.localAuthorized ? (
              savedCredentialsBlocking ? (
                <>
                  　检测到本地配置含有已保存密钥，执行已暂停保护；请在模型设置中清除已保存的 Key。
                  {onOpenModelSettings ? <Button size="sm" variant="secondary" onClick={onOpenModelSettings}>打开模型设置</Button> : null}
                </>
              ) : '　命令可读写当前用户的文件并访问网络。本次运行已授权，仅处理可信题目。'
            ) : savedCredentialsBlocking ? (
              <>
                　检测到本地已保存 API Key（旧版磁盘模式），当前无法授权本机执行。请先在模型设置中清除已保存的 Key，改用「服务托管」或「仅本次使用」配置后再授权。
                {onOpenModelSettings ? <Button size="sm" variant="secondary" onClick={onOpenModelSettings}>前往模型设置</Button> : null}
                <Button size="sm" onClick={() => { void authorize() }}>确认风险并允许本地执行</Button>
              </>
            ) : (
              <>
                　命令可读写当前用户的文件并访问网络。
                <Button size="sm" onClick={() => { void authorize() }}>确认风险并允许本地执行</Button>
              </>
            )}
          </>}
      </Alert>
    </div>
  )
}
