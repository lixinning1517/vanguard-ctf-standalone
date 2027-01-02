import { api, errorMessage } from '../api'
import { useApp } from '../store/AppStore'
import { Alert, Button } from './ui'

export function LocalExecutionBanner() {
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
    <div className="execution-warning">
      <Alert kind="warning">
        {status.mode === 'blocked'
          ? <strong>任务已阻止 · 当前配置要求隔离执行，本版本仅支持本机执行。</strong>
          : <>
            <strong>本机执行 · 无隔离</strong>　命令可读写当前用户的文件并访问网络。
            {status.localAuthorized ? '本次运行已授权，仅处理可信题目。' :
              <Button size="sm" onClick={() => { void authorize() }}>确认风险并允许本地执行</Button>}
          </>}
      </Alert>
    </div>
  )
}
