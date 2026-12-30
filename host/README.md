# vanguard-ctf standalone host

独立宿主，用来替换 vanguard-ctf-dsh 对 DSH 的依赖。`dsh-ctf/` 与 `dsh-guosai-preset/` 保留自 vanguard-ctf-dsh，`host/` 提供 DSH 之后缺失的运行层：

- SSE/HTTP 服务与 `/ctf-plugin/api/*` 路由（直接加载 vanguard 原 `index.js`）
- `agents` / `sessionController` / `sessionTitle` / `approval` / `workspaceRegistry` / `llm` / `agentDefaultModel` / `webServer` 兼容层
- 独立 Agent 运行时：OpenAI 兼容 `/chat/completions` + 流式工具调用循环
- 内置工具：`bash`、`read_file`、`write_file`、`list_dir`、`web_fetch`、`skill`
- 控制器通过 `agent.ctx.tools.register()` 注册的 `ctf_*` 工具自动可用
- MCP：`host/mcp.mjs` 以 stdio 方式拉起 `vanguard_mcp.py`，暴露 28 个 `vanguard_ctf_*` 工具
- skills：`skill({name})` 读取 `SKILL.md`，`skill({name, reference})` 读取参考卡（`guosai-2026` / `ctf-mobile`）

## 运行

```powershell
# 1) 配模型：环境变量或 ~/.vanguard-ctf/providers.json
$env:DEEPSEEK_API_KEY = '...'
# 或 $env:ZHIPU_API_KEY = '...'

# 2) 启动宿主（数据目录默认 ~/.vanguard-ctf，可用 VANGUARD_HOME 覆盖）
node host/main.mjs            # http://127.0.0.1:17333
```

宿主把 `DSH_HOME` 指向自己的数据目录，不会读写真实 DSH 的数据。

## 本地 mock 平台

```powershell
node host/mock/ctfd-server.mjs 18080
```

内置 4 道题（warmup / simple-math / base64-basic / web-warmup），Token 鉴权，Token 为 `mock-token`。

## 最小 API 调用（PowerShell）

```powershell
$base = 'http://127.0.0.1:17333/ctf-plugin/api'
$root = 'C:\temp\ctf-root'   # 请用 ASCII 路径，避免 PS 5.1 非 UTF-8 请求体问题

Invoke-RestMethod -Method Post -Uri "$base/init" -ContentType 'application/json' `
  -Body (@{ root = $root } | ConvertTo-Json)

Invoke-RestMethod -Method Post -Uri "$base/challenge/import/start" -ContentType 'application/json' `
  -Body (@{
    url='http://127.0.0.1:18080'; authType='token'; account='mock-player'; token='mock-token';
    saveToVault=$false; autoDownloadAttachments=$true;
    autoStartSolvers=$true; autoSubmit=$true; autoManageContainers=$false
  } | ConvertTo-Json)
```

然后轮询 `GET $base/state` 查看 `ctfImport` 与 `challenges`。

## 界面

打开 `http://127.0.0.1:17333/` 是卡片网格主界面（`host/ui/`）：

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
- 题目只在模型自己结束本轮、用户点击「停止」或模型异常时停下；「继续」/「一键开始」调用 `/host/challenge/start`、`/host/challenge/start-all` 恢复调度，同时清零该 Agent 的用量计数（仅用于统计，不影响解题）。
- 历史评测记录中出现的“预算耗尽暂停”是 0.1.5 及更早版本的行为。

## 应用内模型配置（顶栏「设置」）

- 模型：选择默认供应商与默认模型；为 DeepSeek / 智谱填写 API Key（已配置的 Key 不会在接口中回显，留空保持原值）；保存后写入 `<VANGUARD_HOME>/providers.json`。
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
# 产物：release\VanguardCTF\VanguardCTF.exe

# 构建安装包（先打包便携版，再压缩并嵌入安装器）
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
# 产物：dist\VanguardCTF-Setup-0.1.7.exe

# 静默安装（可选）
dist\VanguardCTF-Setup-0.1.7.exe /S /DIR=C:\path\to\VanguardCTF /NOSHORTCUT
```

说明：
- 同一台机器上 `ELECTRON_RUN_AS_NODE=1` 会让 Electron 被当成普通 Node 进程启动；如果从某些终端环境启动失败，先移除该环境变量。
- 如果 Electron 二进制下载失败，可用镜像：
  `$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'; node node_modules\electron\install.js`
- 安装器默认安装到 `%LOCALAPPDATA%\Programs\VanguardCTF`，创建桌面快捷方式、开始菜单项，并可选安装后启动。
- 安装器安全约定：永不删除用户选择的目标目录。若选择的是非空普通文件夹，会自动安装到其下的 `VanguardCTF` 子目录；只有目标本身已是本程序安装目录时才原地覆盖，且在程序运行时拒绝覆盖。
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

- 顶栏「导入附件」：可多选本地文件，填写标题（留空用第一个附件名）、方向、题干、人工补充提示、远程环境/容器地址，创建后自动建立题目工作区 `CTF/<方向>/<标题>/`（`附件/`、`分析/`、`解题脚本/`、`题目描述.md`）。
- 默认勾选「创建后自动开始解题」：创建后为该题启动一个独立解题会话（一题一 Agent）；取消则先停留在待开始，可补充信息后再点「开始」。
- 每题独立会话：启动后所有对话/工具调用属于该题自己的 Agent；历史跨重启持久化，聊天抽屉可查看。
- 卡片「编辑」：修改标题/方向/题干/人工补充提示、追加附件、填写远程环境或容器地址。
  - 如果该题已有活跃解题会话，保存远程地址后会通过控制器 `provideRemote()` 发送给会话并继续解题；
  - 如果尚未启动，地址保存在题目的 `remoteText` 中，启动时解题提示会直接带上该地址并提示无需调用 `ctf_wait_for_remote`。
- 接口：`POST /host/challenge/create`（base64 附件或空附件）、`POST /host/challenge/update`（可含 `addAttachments`、`remoteText` 等）。
- 已验证（Playwright 真实浏览器）：导入 `sample.txt` 创建题目成功（附件落盘、状态 staged），随后编辑保存 `remoteText=http://127.0.0.1:9999`，题目变为 `needsRemote=true`，0 控制台错误。
