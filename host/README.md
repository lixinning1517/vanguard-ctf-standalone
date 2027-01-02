# vanguard-ctf standalone host

## 0.5.3 / 0.5.4 / 0.5.5 桌面版执行方式、临时密钥与独立低权限凭据服务

桌面和命令行宿主通过 [LocalExecution](local-execution.mjs) 校验本机授权，不再装载 [开发用 SandboxManager](sandbox.mjs)。设置要求 Docker、WSL 或强制隔离时，执行会被拒绝。授权后命令拥有当前用户权限，仅限可信题目。配置文件 `providers.json` 存在旧版已保存的 API Key（含加密项）时不能授权本机执行，已授权时不能将密钥写入用户磁盘；应用不会自动删除或静默解密迁移已有磁盘密钥。

0.5.5 新增独立于登录用户的低权限凭据托管服务（[协议](key-broker-protocol.mjs)、[服务端引擎](key-broker-service.mjs)、[逐连接校验客户端](key-broker-client.mjs) 与 [Windows 原生服务](../installer/CustCtfKeyBroker.cs)）：在受管理员写保护目录（`Program Files\CUSTCTF`）与独立虚拟服务账户（`NT SERVICE\CustCtfKeyBroker`）启用后，密钥首次录入即由服务端 DPAPI + 绑定地址认证加密保管，并仅代发已确认 HTTPS 地址的 `/models` 与 `/chat/completions`（禁止重定向、限制单次 Token 与 24 小时调用/Token 配额、跨进程返回前精确脱敏密钥），客户端每次发请求前在当前管道句柄独立调用 `GetNamedPipeServerProcessId` 核验服务进程身份。重启桌面应用无需重输密钥，且可在每次启动明确确认风险后正常本机执行。未安装或未通过隔离校验的环境保持安全默认（禁用服务托管，故障关闭不退回明文），同时完整保留「仅本次使用」内存临时密钥模式。

[打包脚本](../scripts/stage-desktop.mjs) 单独复制 Python 环境，排除 Linux 镜像、沙盒管理器和测试目录。旧版安装和导入接口返回 HTTP 410。下文为原有架构及历史版本说明，涉及自动导入、启用 WSL 和容器执行的步骤不适用于本版。

独立宿主，用来替换 vanguard-ctf-dsh 对 DSH 的依赖。`dsh-ctf/` 与 `dsh-guosai-preset/` 保留自 vanguard-ctf-dsh，`host/` 提供 DSH 之后缺失的运行层：

- SSE/HTTP 服务与 `/ctf-plugin/api/*` 路由（直接加载 vanguard 原 `index.js`）
- `agents` / `sessionController` / `sessionTitle` / `approval` / `workspaceRegistry` / `llm` / `agentDefaultModel` / `webServer` 兼容层
- 独立 Agent 运行时：OpenAI 兼容 `/chat/completions` + 流式工具调用循环
- 内置工具：`bash`、`read_file`、`write_file`、`list_dir`、`web_fetch`、`skill`
- 控制器通过 `agent.ctx.tools.register()` 注册的 `ctf_*` 工具自动可用
- MCP：`host/mcp.mjs` 以 stdio 方式拉起 `vanguard_mcp.py`，桌面版不提供 `wsl_safe_run`
- skills：`skill({name})` 读取 `SKILL.md`，`skill({name, reference})` 读取参考卡（`guosai-2026` / `ctf-mobile`）

## 现代桌面工作台（0.3.x）

- 新的主界面位于 `/`，技术栈为 React 18 + TypeScript + Vite，源码在 `web/`，构建产物在 `host/ui/app/`。旧工作台保留在 `/legacy`，左侧栏的「高级工作台」会在独立的 Electron 窗口打开它。
- 产品层工作空间注册表保存在 `<VANGUARD_HOME>/app-workspaces.json`；每个工作空间选择的本地目录仍然保存 vanguard 的 `.ctf/state.json`、`CTF/`、`理论题/`、`最终题解wp/`。旧版单根目录 pointer + state 数据会自动迁移为默认工作空间。
- 新 UI 的宿主 API：`/host/workspaces*`、`/host/overview`、`/host/events`（SSE）、`/host/session*`、`/host/challenge/files|file|export|archive|delete|stop|remote`、`/host/open-dir`。原有 `/ctf-plugin/api/*` 与旧页面继续保留。
- 独立会话工作目录通过兼容服务 `workingDirectory` 绑定并按 Agent 持久化；时间线、流式事件、输入/输出 Token、活跃时长、题目活动摘要和会话模型都来自真实运行数据。
- 工作空间切换采用安全策略：有运行中/启动中任务时拒绝切换并保持任务运行；不跨工作空间并发执行。删除工作空间时可选择只移除应用记录，或输入名称确认后删除 Vanguard 受管目录（不删除工作空间根目录）。
- 从 0.2.1 起，解题 Agent **默认没有每轮步数上限**：不再在 80 次模型调用后自动结束本轮；只有模型自行结束、用户暂停/停止或模型异常时才停下。仅在显式设置 `VANGUARD_MAX_STEPS` 时启用测试用途的步数护栏。
- 从 0.3.0 起提供工具使用增强与可选 Linux 执行沙盒，见下文；本分支的本地执行需要单独授权，详见下方运行说明。
- 从 0.3.1 起增加沙盒资源回收、`web_fetch` 代码级网络策略和自动解包后的路由/提示刷新，见下文「0.3.1 边界修复」。
- 从 0.4.0 起支持离线内置 WSL2 rootfs、首次启动自动静默导入和一键启用 Windows 内置 WSL2；免 Docker 开箱即用，见下文「0.4.0 免 Docker 离线沙盒」。
- 详细设计、API、迁移说明、已知边界与完整截图见 [docs/UI_V2.md](../docs/UI_V2.md)。

## 工具使用增强（0.3.0）

- **启动环境实况探针**：宿主启动后实测 MCP、Python `-I` 依赖、WSL 分发版、远端节点、离线武器库，结果写入 `/health` 的 `env` 字段并注入解题系统提示。WSL、远端节点和武器库未就绪时不再向模型宣称可用。
- **MCP 相对路径与错误引导**：`vanguard_ctf_*` 的 `file/out/out_dir/dir/stage/script/pull_dst/wordlist/...` 参数会按当前题目目录解析为绝对路径（并拒绝越界）；缺可选库或 WSL 不可用时，错误回执附带明确的替代路径提示。
- **Router 修正**：`bin_inspect → bin_analyze`、`misc_img_deep → misc_image_deep`、`misc_text_steg → misc_text_decode`，所有 `firstTools` 输出为 `vanguard_ctf_*`；外部 DSH 技能名归一化为真实存在的 `guosai-2026` / `ctf-mobile`。
- **独立解题提示词**：挑战型 Agent 使用 `dsh-guosai-preset/persona.standalone-solver.md`（与 DSH 共享人设分离），挑战首轮提示词包含目录契约、专武确定的参数示例、真实参考卡调用、公平竞赛边界与“先上报 Flag、后整理 wp”的交付顺序。
- **0 步自动预分诊**：首次启动带附件的题目时，宿主在首个模型调用前真实调用 `triage_file`，压缩包还会调用 `unpack_archive`（输出到 `分析/unpack`）；结果截断后注入首轮题面。
- **停滞唤醒**：连续 12 / 28 步只使用 `bash` 或 `write_file`、尚未读 `skill` 且未上报 Flag 时，宿主在工具结果末尾追加战术督导提醒，建议读参考卡并用 `case_board` 记录已排除假设；同一会话最多两次。
- **本地 PowerShell 输出**：`bash` 的 PowerShell 包装关闭 Progress 流并剥离 CLIXML，减少进度噪声与假报错；WSL 错误输出按 UTF-16LE 正确解码。

Linux 执行沙盒（Docker / WSL2+bwrap / local 回退）、`/work` 路径、断网策略与构建方法见 [sandbox/README.md](../sandbox/README.md)。

> 工具审计复核（包括对 0.2.1 实测统计中“MCP 6 种 / 全部 10 种工具”的修正）见 [docs/TOOL_USAGE_AUDIT.md](../docs/TOOL_USAGE_AUDIT.md)。

## 0.3.1 边界修复

- **WSL2 沙盒挂载**：`workMount` 使用 `-o rw,uid=1000,gid=1000`，让 `bwrap` 降权到 uid 1000 后仍可写 `/work`。`bwrap` 在完成 drvfs 源绑定后添加 `--tmpfs /run` 与 `--tmpfs /home/ctf`，隐藏 `/run/vg-*-work|preset` 并提供可写 home；由于 `--tmpfs` 默认权限是 0755，`/tmp`、`/run`、`/home/ctf` 都显式使用 `--perms 01777`，确保 uid 1000 可写。同时通过 `--setenv HOME /home/ctf`、`USER=ctf`、`LOGNAME=ctf` 对齐降权后的用户身份，并设置 `DSH_HOME=/tmp/vanguard-home` 避免默认写入只读根目录。
- **镜像构建**：`sandbox/Dockerfile.sandbox` 的 apt 列表加入 `cmake`，为 `keystone-engine` 等可能回退源码编译的依赖提供构建工具。
- **单题沙盒回收**：删除题目、暂停题目（单题与全部）、冻结/归档题目、以及解题会话完成 solved 最终收尾轮次并排空队列后，控制器调用 `agent.dispose()` 与 `ctx.sandbox?.disposeChallenge(challenge.absDir)` 释放容器、WSL2 挂载和每题 MCP 进程。冻结/归档若遇到仍在运行的会话会等其空闲再释放；之后用户继续追问时可按需重建沙盒。
- **`web_fetch` 公平竞赛策略**：解题会话处于离线静态题（`needsRemote === false`）时，`web_fetch` 从 `_toolSpecs` 移除且执行入口直接拒绝；即使允许联网，也在代码层拦截 Google、Bing、Baidu、DuckDuckGo、Sogou、Yandex 等通用搜索引擎及其子域，并在 solver 模式下逐跳检查重定向目标（最多 5 跳）。非 solver 角色不受此限制。
- **自动解包后的路由刷新**：`runAutoTriage` 在 `unpack_archive` 成功后从宿主机读取 `分析/unpack` 下前 8 个文件（路径+文件名），重新调用 `classifyAndRouteChallenge` 刷新 `challenge.routing` 与 `agent.stallGuidance.primaryReference`；首轮题面列出解压产物，`_firstToolCallHint` 按工具类型优先指向具体载荷（PE/ELF、PCAP、图片、音频、压缩包、模型、文本等），找不到再回退原附件。

新增回归：`npm run test:lifecycle`（`SANDBOX_LIFECYCLE_PASS`）覆盖自动解包刷新、按类型选择载荷提示、`web_fetch` 离线禁用与搜索引擎/重定向拦截、solved 收尾后释放资源，以及暂停、冻结、归档、删除时的释放；`test:sandbox` 增加对 WSL 挂载权限、`/run`、`/home/ctf`、`DSH_HOME` 与 Dockerfile `cmake` 的断言。

## 0.4.0 免 Docker 离线沙盒

- **多阶段瘦身镜像**（`sandbox/Dockerfile.sandbox`）：builder 阶段编译完整 `/opt/vanguard-venv`，runtime 阶段只保留运行期包和 venv，清掉 apt 缓存、文档、man、locale 与全部 `__pycache__`。默认镜像标签为 `vanguard-ctf-sandbox:0.4`。
- **离线 rootfs**：Cloud CI 真实构建镜像、执行 Docker 隔离测试后用 `docker export | gzip -9` 生成 `vanguard-rootfs.tar.gz`（目标 ≤ ~250 MiB）并附 SHA-256。把 Actions Artifact 或 Release 资产放进 `<应用目录>/runtime/vanguard-rootfs.tar.gz`，便携版和安装包会一并打包；`scripts/build-portable.ps1` 会检查该文件并打印大小。
- **启动自动静默导入**：Windows 首次启动时，宿主在后台执行 `wsl.exe --import vanguard-ctf-box "%LOCALAPPDATA%\VanguardCTF\wsl-box" "<bundledRootfsPath>" --version 2`。只有同时满足「WSL2 内核可用、分发版尚未存在、离线 rootfs 存在、沙盒未被显式关闭/不是 Docker」才自动执行；不需要管理员权限、联网或用户操作。导入成功后立即把 `SandboxManager` 切到 `mode:'wsl'`，后续解题会话直接使用 WSL2+bwrap。
- **后端接口**：`GET /app/sandbox/status`（模式、WSL2 内核、分发版、离线 rootfs、导入进度/错误）、`POST /app/sandbox/enable-wsl`（PowerShell `Start-Process wsl.exe -Verb RunAs -ArgumentList '--install --no-distribution'`，仅首次 UAC 提权）与 `POST /app/sandbox/import-bundled`（强制/手动后台导入）。这些接口只监听本机回环地址。
- **前端入口**：Windows 上 WSL2 内核不可用时，页面顶部显示「一键开启 Windows 内置 Linux 沙盒支持（仅首次需重启电脑）」按钮；应用设置 →「Linux 沙盒」展示当前模式、内核/分发版/rootfs 状态、导入进度，并复用同一组操作。首次导入期间页面会轮询状态并在完成后自动隐藏横幅。
- **WSL2 执行细节**：工作区 drvfs 使用 `-o rw,uid=1000,gid=1000`；bwrap 先绑定 preset/work 源，再以 `--tmpfs /run`、`--tmpfs /home/ctf` 隐藏宿主挂载点；`/tmp`、`/run`、`/home/ctf` 使用 `--perms 01777`，`HOME=/tmp`、`DSH_HOME=/tmp/vanguard-home`，并启用 `--die-with-parent`。移除了无效的 `--share-net` 和缺少 `--unshare-user` 的 `--uid/--gid`，改为末尾 `setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs`；仅离线题追加 `--unshare-net`。
- **云端验证**：`.github/workflows/sandbox-rootfs.yml` 在 `ubuntu-24.04` 上构建镜像、以 `VANGUARD_SANDBOX=docker npm run test:sandbox` 跑真实隔离（缺失后端即失败，不允许 SKIPPED），再安装 bubblewrap 运行真实 `bwrap + setpriv` 对等测试。成功后导出 rootfs、校验大小/哈希、上传 Artifact；推送 `v*` 标签时自动附加到 GitHub Release。固定 24.04 是为了避开 Ubuntu 26.04 宿主 bubblewrap 的 AppArmor 限制。

新增本地回归：

- `npm run test:sandbox-setup`（`SANDBOX_SETUP_PASS`）：WSL 内核/发行版输出解析、离线 rootfs 导入状态机与精确 `wsl --import` 参数、UAC 启用命令，以及三个 `/app/sandbox/*` 接口。
- `npm run test:ui:sandbox`（`UI_SANDBOX_SETUP_PASS`）：模拟 Windows 未启用 WSL2，验证顶部按钮、设置页状态段、共享的「已发起安装」状态与 `/app/sandbox/enable-wsl` 调用；使用测试桩，不会触发真实 UAC。
- 2026-12-31 UTC tag `v0.4.0` 触发的云端 GitHub Actions run [52909880244](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/52909880244)（head `dc9f020`）全步骤成功，包含 tag Release 发布；Artifact `vanguard-rootfs`（ID `18307760831`）与 Release 中的 rootfs 为 245,252,682 字节（233.9 MiB），SHA-256 `4fcf8d32ddea6c06dad5bee112ac1e1bd8a554a4ace2f3d9eebb1104c3e2fe3a`。`VanguardCTF-Setup-0.4.0.exe` 已用该 tag 云端 rootfs 重新打包：469,033,472 字节，SHA-256 `892ec1967c8378acb9628eb493aa467e2db7968f300e27feffeb0ad09bd56e34`；静默安装后 rootfs 哈希匹配，安装版 Electron E2E 在 auto/local 模式通过。真实 Windows/WSL2 导入未在该 Linux 节点验证。
- 无后端的本机 `test:sandbox` 仍会打印 `SKIPPED`，但 workflow 中请求 `docker` 时缺失后端会直接失败。

## 运行

```powershell
# 1) 配模型：环境变量或 ~/.vanguard-ctf/providers.json
$env:DEEPSEEK_API_KEY = '...'
# 或 $env:ZHIPU_API_KEY = '...'

# 2) 启动宿主（数据目录默认 ~/.vanguard-ctf，可用 VANGUARD_HOME 覆盖）
node host/main.mjs            # 使用终端显示的完整工作台链接
```

宿主把 `DSH_HOME` 指向自己的数据目录。Electron 自动获取令牌。浏览器请打开本次启动打印的完整链接，包含 `#access=` 和随机令牌。链接等同于本机控制权限，不要转发、截图或上传启动日志。重启后需使用新链接。开发服务器 `npm run dev:web` 使用 `http://127.0.0.1:5173/ui/app/` 和相同的片段，代理到默认宿主端口 17333。

本地模式需要在顶部确认风险，授权仅限本次宿主进程的全部工作空间。命令仍有当前用户的文件和网络权限。当前 `providers.json` 存有密钥时不允许本地执行，授权期间也禁止写入新密钥。保留已存密钥时请使用沙盒。更改模型服务地址会解除旧密钥和环境变量绑定。详见[安全说明](../docs/V0.4.1_SECURITY_REVIEW.md)。

## 本地 mock 平台

```powershell
node host/mock/ctfd-server.mjs 18080
```

内置 4 道题（warmup / simple-math / base64-basic / web-warmup），Token 鉴权，Token 为 `mock-token`。

## 最小 API 调用（PowerShell）

```powershell
$base = 'http://127.0.0.1:17333/ctf-plugin/api'
$headers = @{ 'X-Vanguard-Token' = (Read-Host '输入本次链接中 #access= 后面的令牌') }
$root = 'C:\temp\ctf-root'   # 请用 ASCII 路径，避免 PS 5.1 非 UTF-8 请求体问题

Invoke-RestMethod -Method Post -Headers $headers -Uri "$base/init" -ContentType 'application/json' `
  -Body (@{ root = $root } | ConvertTo-Json)

Invoke-RestMethod -Method Post -Headers $headers -Uri "$base/challenge/import/start" -ContentType 'application/json' `
  -Body (@{
    url='http://127.0.0.1:18080'; authType='token'; account='mock-player'; token='mock-token';
    saveToVault=$false; autoDownloadAttachments=$true;
    autoStartSolvers=$true; autoSubmit=$true; autoManageContainers=$false
  } | ConvertTo-Json)
```

然后用相同的请求头轮询 `GET $base/state` 查看 `ctfImport` 与 `challenges`。

## 界面

从主界面侧栏打开「高级工作台」即可进入旧版卡片网格界面（`/legacy`）。

- 顶栏：已解数量、平台导入状态、`导入平台`、`一键开始`、`停止全部`、`原工作台` 抽屉。
- 题目卡片：分类、状态、分值、耗时、当前模型、Flag、`开始/继续/停止`、`对话`、`WP`。
- `对话`：查看该题解题会话的历史消息和工具调用；可以继续给 Agent 发消息。`waiting_remote` 状态下发送的内容会作为远程环境交给控制器。
- `WP`：查看 `wp.md` 与题目描述。
- `原工作台`：打开 vanguard 原来的 `client.js` 侧栏，原有弹窗（设置、托管库、模型、算力、网盘、理论题等）全部保留。

前端依赖 `react` / `react-dom`（已在 `host/package.json` 中），页面由 `host/main.mjs` 静态托管，原始 `dsh-ctf/client.js` 通过 `host/ui/standalone.js` 里的轻量 DSH 客户端兼容层加载。

## 本地解题模式（不提交平台）

- 控制器默认 `submitToPlatform` 为 `false`：`autoSubmitEnabled()` 恒为 false，`ctf_report_flag` 直接把题目置为 `solved`、写入 `finalFlag` 与 `本题flag.txt`，界面显示 Flag。
- 手动提交入口同样被拦截；不会调用平台的 attempt 接口。
- 如需恢复提交能力，可在 `state.settings` 中显式设置 `submitToPlatform: true` 并打开 `autoSubmitFlag`（当前界面不暴露该开关）。

## 已实测（本地 mock CTFd + DeepSeek）

- 自动识别 CTFd（`ctf_platform_detect`）
- Token 鉴权拉取题目列表与详情、下载附件、发布 4 道题
- 自动保存 submit 适配器（`fastSubmitReady=true`）
- 本地模式自动发车解题：3 道题由模型调用工具解出并直接显示 Flag（状态 `solved`），无任何平台提交调用；`web-warmup` 停在 `waiting_remote`
- 调试事件写入 `<VANGUARD_HOME>/logs/session-events.jsonl`（已脱敏 Token/Cookie/密码）
- 无头 Edge 冒烟测试通过：卡片网格、原工作台抽屉、导入弹窗、WP 弹窗，0 控制台错误

## PolarCTF 直连导入（真实平台已测）

PolarCTF（https://www.polarctf.com）是 CTFd 风格的自研 SPA 平台，登录需要图片验证码。当前流程：

1. 在浏览器登录 PolarCTF，完成图片验证码。
2. 从开发者工具复制登录后的 Cookie；访问 `https://www.polarctf.com/token`，把返回 JSON 里的 `data` 作为 CSRF Token。
3. 打开工作台「导入平台」，URL 填 `https://www.polarctf.com`。识别到 polarctf.com 后弹窗会切换为「Polar 直连导入」，填入 Cookie / CSRF Token，以及可选题目 ID（或多个 ID）或数量上限。
4. 后端调用 `POST /host/import/polar`：拉取 `/api/v1/challenges?money=0` 与 `/api/v1/challenges/{id}`，下载 `files[]` 附件（带签名 URL + Cookie/CSRF 头），用 vanguard 的 `createChallenge` 建题；勾选自动解题后会调用 `startAllChallenges()`。
5. 只本地显示 Flag，不提交平台。

实测（DeepSeek）：导入题目 107/108/109（均 MISC）成功，5 个附件正确落盘；`0和255` 自动解出并显示 `flag{<redacted>}`；`01`、`100RGB` 在测试时限内仍在解题中。

说明：
- 目前登录验证码需要人工完成一次；Cookie/CSRF 需手动粘贴，尚未做应用内登录助手。
- `/host/import/polar` 是直连导入通道，不经过 agent0；其他平台仍走原有的 agent0 导入流程。
- 重启宿主后会从控制器状态重建工作区（`workspaces.json` + `ensureWorkspaces()`），修复了“重启后启动解题提示工作区不存在”的问题。

## 已知限制

- 对话历史以明文 JSON 保存在 `<VANGUARD_HOME>/sessions/` 下（仅当前 Windows 用户可访问）；平台接入（agent0）会话不持久化，避免把平台凭据写入磁盘
- 真实比赛平台：目前只用本地 mock CTFd 验证过完整流程，还需要用真实平台实测适配器
- 内嵌 Python 未包含 `pwntools`、`z3-solver` 等可选重型库；需要时可 `pip install --target runtime/python/Lib/site-packages <pkg>`
- 安装包未做代码签名，Windows SmartScreen 可能提示未知发布者

## 对话上下文跨重启持久化

- 每个解题/理论题 Agent 的历史消息、模型选择、用量计数（调用次数/Token/活跃时长）和标题在每轮工具调用后及回合结束时写入 `<VANGUARD_HOME>/sessions/<sessionId>.json`；写入采用临时文件 + rename。
- 宿主启动时加载这些会话并注册回 `ctx.agents`，vanguard 控制器会重新挂上角色工具；重启后点击「继续」会在原上下文上接着解题，聊天抽屉也能看到历史。
- 安全：`challenge-platform` / `theory-platform` 会话（可能包含平台凭据）不落盘，只留在内存；解题会话的工具 guard 仍会拦截对平台密钥/接口的访问。
- 回归测试：`node host/mock/session-persist-test.mjs` 验证历史、模型、用量计数在重建宿主后恢复且可继续对话；已用真实题目验证重启后 `/host/session` 返回 3 条历史消息。

## 用量统计（不限制预算）

- 每个 Agent 会话仍统计模型调用次数、Token 用量、活跃时长（模型调用 + 工具执行，跨多轮累计；空闲时间不计）；Token 优先使用模型返回的 `usage.total_tokens`，没有 usage 时按输入/输出字符数 ÷ 4 估算。
- **强制预算已取消（0.1.6）**：不再因为调用次数/Token/时长自动暂停题目，也不再提供预算设置界面；`budget.json` 与 `/host/settings/budget` 已移除。
- 题目只在模型自己结束本轮、用户点击「暂停/停止」或模型异常时停下；「继续」/「一键开始」调用 `/host/challenge/start`、`/host/challenge/start-all` 恢复调度。用量计数现在按会话持续累计，不再因继续而清零；新版界面会在「用量」页同时展示本题会话累计和工作空间历史累计。默认没有每轮模型调用步数上限；`VANGUARD_MAX_STEPS` 仅在显式设为正整数时生效（开发/自动化测试）。
- 历史评测记录中出现的“预算耗尽暂停”是 0.1.5 及更早版本的行为。

## 应用内模型配置（新版左侧栏「模型设置」/ 旧版顶栏「设置」）

- 模型：选择默认供应商与默认模型；为 DeepSeek / 智谱填写 API Key（接口不回显已配置的 Key，地址不变且未清除时留空保持原值）；保存后写入 `<VANGUARD_HOME>/providers.json`。
- 测试连接：`/host/settings/model/test` 发一条 maxTokens=16 的探活请求，返回预览与延迟。
- 相关接口：`GET /host/settings`、`POST /host/settings/model`、`POST /host/settings/model/test`。
- 已验证：设置弹窗渲染正常，0 控制台错误。

## Python 运行时

- 内嵌运行时位于 `runtime/python/`（Python 3.10.11 嵌入式发行版，已安装 `requirements.txt` 中的依赖）。
- `host/server.mjs` 启动时会优先使用 `forkRoot/runtime/python/python.exe` 并把它加入 `PATH`，没有内嵌运行时才回退到系统 `python`。
- 可用 `VANGUARD_PYTHON` 环境变量强制指定 Python 路径。

## 桌面窗口与打包

```powershell
# 开发模式启动 Electron 窗口（自动起随机本地端口）
npm run desktop

# 构建免安装便携版
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-portable.ps1
# 产物：release\CUSTCTF\CUSTCTF.exe

# 构建安装包（先打包便携版，再压缩并嵌入安装器）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
# 产物：dist\CUST-CTF-Setup-0.5.1.exe

# 静默安装（可选）
dist\CUST-CTF-Setup-0.5.1.exe /S /DIR=C:\path\to\CUSTCTF /NOSHORTCUT
```

说明：
- 同一台机器上 `ELECTRON_RUN_AS_NODE=1` 会让 Electron 被当成普通 Node 进程启动；如果从某些终端环境启动失败，先移除该环境变量。
- 如果 Electron 二进制下载失败，可用镜像：
  `$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'; node node_modules\electron\install.js`
- 安装器默认安装到 `%LOCALAPPDATA%\Programs\CUSTCTF`，创建桌面快捷方式 `CUST CTF.lnk`、开始菜单项，并可选安装后启动。
- 安装器安全约定：永不删除用户选择的目标目录。若选择的是非空普通文件夹，会自动安装到其下的 `CUSTCTF` 子目录；只有目标本身已是本程序安装目录时才原地覆盖，且在程序运行时拒绝覆盖。
- 已验证：在精简 `PATH`（无系统 Python）下启动打包版/安装版，MCP 仍为 `ready=true, 28 tools`。

## PolarCTF 动态容器题（CTFd-Whale）

- 直连导入时识别 `type=dynamic_docker` / `type_data.id=dynamic_docker`，把题目设为 `needsRemote=true`，并把平台 Cookie/CSRF 通过 vanguard 凭据库加密写入当前工作区的 `.ctf/secrets/challenges.enc.json`（不落明文）。
- 宿主每 4 秒运行一次容器泵：当某题状态为 `waiting_remote` 且平台是 polarctf.com 时，调用 `/api/v1/plugins/ctfd-whale/container?challenge_id=...`——已有容器复用，否则 POST 创建并轮询 GET 直到拿到 `user_access`，再调用控制器 `provideRemote()` 把靶机地址交给解题会话。
- 已实测：GET-POST 的容器可以由宿主自动创建并返回 `user_access`，解题会话被正确唤醒继续解题。
- 已知缺口：尚未检测靶机是否真正就绪（容器会先返回“实例正在启动中，请稍后”占位页）；PolarCTF 同一用户仅允许 1 个容器，容器泵还没实现槽位排队/抢占，多道动态题并发时可能报 `Container started but not from this challenge (...)`。

## 真实多题型评测

- 2026-12-30 在 PolarCTF 上按方向选了 4 道 100 分题（CRYPTO 187 / REVERSE 237 / WEB 257 / PWN 293）测试：
  - CRYPTO 187 解出：`flag{<redacted>}`
  - REVERSE 237 达到 15 次调用预算暂停（已接近出 flag）
  - WEB 257 达到预算暂停（容器启动占位页耗掉了预算）
  - PWN 293 在 13 次调用时遇到模型网络超时，已写 `exp.py` 并完成静态分析
- 详细记录、失败原因与下一步改进见 [EVALUATION.md](EVALUATION.md)。

## 本地附件导入与题目编辑

- 新版顶部「导入题目」：可拖拽/多选本地文件，填写标题（留空用第一个附件名）、方向、题干、分值、自定义标签、人工备注、远程环境/容器地址，创建后自动建立题目工作区 `CTF/<方向>/<标题>/`（`附件/`、`分析/`、`解题脚本/`、`题目描述.md`）。「新建题目」支持手动创建；多文件可批量每题建一道。
- 默认勾选「创建后自动开始解题」：创建后为该题启动一个独立解题会话（一题一 Agent）；取消则先停留在待开始，可补充信息后再点「开始」。
- 每题独立会话：启动后所有对话/工具调用属于该题自己的 Agent；会话通过宿主 SSE 实时显示工具调用、结果、最终输出和用量，跨重启持久化。
- 可从题目卡片更多菜单、右侧详情或会话输入区的「补充信息」编辑：修改标题/方向/题干/人工备注/标签/远程环境地址，追加或移除附件。会话输入区也支持直接追加附件。
  - 如果该题已有活跃解题会话，保存远程地址后会通过控制器 `provideRemote()` 发送给会话并继续解题；
  - 如果尚未启动，地址保存在题目的 `remoteText` 中，启动时解题提示会直接带上该地址并提示无需调用 `ctf_wait_for_remote`。
- 接口：`POST /host/challenge/create`（base64 附件或空附件）、`POST /host/challenge/update`（可含 `addAttachments`、`remoteText` 等）。
- 旧版 `/legacy` 工作台仍保留原先的「导入附件」和卡片「编辑」入口。
- 新版已验证（Playwright 真实浏览器）：拖拽/多选导入、追加附件、编辑远程地址、文件树、题解导出、双工作空间隔离、会话恢复均通过，0 控制台错误。测试细节见 [docs/UI_V2.md](../docs/UI_V2.md)。

## 新版工作台回归命令

```powershell
npm run typecheck:web
npm run build:web
npm run test:workspaces
npm run test:no-limit
npm run test:tools
npm run test:sandbox
npm run test:lifecycle
npm run test:sandbox-setup
npm run test:migration
npm run test:ui:v2
npm run test:ui:controls
npm run test:ui:nomodel
npm run test:ui:sandbox
npm run test:electron:v2
npm run test:llm:real   # 需要 DEEPSEEK_API_KEY；使用合成题目的可选真实模型冒烟
```

需要复现纯本地回归时设置 `$env:VANGUARD_SANDBOX='local'`；否则 0.4.x 会在检测到 Docker 镜像或 `vanguard-ctf-box` WSL2 发行版时启用沙盒。`test:sandbox` 在没有后端的机器上会明确跳过真实隔离检查，但始终验证 Docker/WSL 参数组成与本地回退。离线 WSL2 首次启动会更进一步自动导入随包 rootfs（仅 Windows）。

构建便携版/安装包时，`scripts/build-portable.ps1` 会先运行 `npm run build:web`，再把 `host/ui/app` 一起放入产物。
