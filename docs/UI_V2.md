# Vanguard CTF 0.4.x — 工作空间、题目与独立会话工作台

> **0.2.1**：移除解题 Agent 的默认每轮步数上限。默认情况下 Agent 会持续运行到模型自行结束、用户暂停/停止或模型异常；`VANGUARD_MAX_STEPS` 仅作为开发/测试可选的显式护栏，未设置时不限步。

> **0.3.0**：增加工具使用增强（启动环境实况探针、MCP 相对路径解析与错误提示、Router 名称/技能对齐、独立解题人设与提示词、0 步自动预分诊、停滞唤醒）和可选 Linux 执行沙盒（Docker / WSL2+bwrap，失败时本地回退）。详见 [TOOL_USAGE_AUDIT.md](TOOL_USAGE_AUDIT.md) 与 [../sandbox/README.md](../sandbox/README.md)。

> **0.3.1**：修复 WSL2 沙盒 `/work` 的 uid/gid 与 `/run`、`/home/ctf` 隔离，设置可写 `DSH_HOME`；Dockerfile 加入 `cmake`；增加单题沙盒回收（删除/暂停/冻结/归档/solved 收尾空闲）；solver 离线时禁用并隐藏 `web_fetch`，联网时在代码层硬拦截通用搜索引擎及重定向；自动解包后刷新路由、停滞参考卡和首轮载荷提示。

> **0.4.0**：多阶段瘦身沙盒镜像；Cloud CI 构建并导出离线 `vanguard-rootfs.tar.gz`；Windows 首次启动自动静默导入 WSL2；新增 WSL2 内核检测、一键开启（UAC）与 `/app/sandbox/*` 接口；前端顶部/设置页显示 Linux 沙盒状态与首次运行入口。详见 [../sandbox/README.md](../sandbox/README.md)。

本次升级保留独立宿主、Agent 运行时、Electron 外壳和 vanguard 高级能力，新增了产品级的工作空间层与一套 React + TypeScript + Vite 桌面工作台。旧工作台仍可通过 `/legacy` 或「高级工作台」入口打开。

## 1. 新信息架构

```text
工作空间 Workspace（用户产品层，独立数据目录）
  └── 题目 Challenge（独立目录 / 独立 solverSessionId / 独立状态）
        └── Agent 会话 Session（历史、工具过程、用量、文件产出）
```

- 用户级工作空间注册表：`<VANGUARD_HOME>/app-workspaces.json`。
- 工作空间目录中的数据仍由 vanguard 控制器管理：`<root>/.ctf/state.json`、`CTF/`、`理论题/`、`最终题解wp/`。
- 每个题目目录：`CTF/<方向>/<标题>/`，其中包含 `附件/`、`分析/`、`解题脚本/`、`题目描述.md`，解题 Agent 写入 `wp.md`、`本题flag.txt` 等文件。
- 每个解题 Agent 固定绑定到题目目录（`workingDirectory` 服务 + `agent.workingDir` 持久化），内置 `bash/read_file/write_file/list_dir` 以题目目录为工作目录，而不是共享的 `CTF/` 根目录。
- Agent 会话保存在 `<VANGUARD_HOME>/sessions/<sessionId>.json`。0.2.0 新增 `timeline`、`usage`、`appWorkspaceId`、`workingDir`，并兼容读取 0.1.x 的 `budget` 与纯消息历史。

## 2. 界面与交互

### 工作空间总览

- 左侧可折叠/拖拽宽度的导航栏：品牌、新建/打开工作空间、最近使用、工作空间列表（可展开查看题目状态）、已归档、模型设置、应用设置、高级工作台、版本。
- 总览顶部：工作空间名称、本地路径、工作空间设置、导入题目、新建题目。
- 紧凑统计：题目总数、运行中、待处理、待确认、已完成、真实完成进度、Token 用量。
- 搜索（标题/描述/标签）、分类筛选、状态筛选、5 种排序、卡片/列表视图、已归档视图。
- 题目卡片：分类、分值、标题、状态图标+文字、真实进展摘要、标签、模型、活跃时长、附件数、最近更新时间；右上更多菜单包含查看详情、编辑、打开本地目录、导出题解、归档/取消归档、删除。
- 空工作空间展示拖拽引导区；向工作空间任意位置拖入文件会打开导入面板。

### 题目导入与编辑

- 本地附件：拖拽或文件选择，多文件，同一道题多个附件；`每个文件单独创建一道题（批量）`模式；展示文件大小/类型；读取与上传进度；逐项失败原因。
- 手动建题；比赛平台导入保留为独立预留页，已有 PolarCTF 导入仍在高级工作台。
- 字段：名称、分类、描述、分值、附件、备注、自定义标签、远程环境/容器地址、创建后是否自动开始。
- 编辑题目：修改全部字段、追加/移除附件、更新远程地址；运行中/待继续的会话会通过控制器 `provideRemote()` 收到新地址。
- 会话输入区：追加附件、补充题目信息、切换当前会话模型、Enter 发送/Shift+Enter 换行、暂停、继续、停止、发送；运行中发送的消息会排队，并明确提示。

### 独立题目会话

采用「全局侧栏（工作空间/题目导航）+ 中央会话 + 右侧信息面板」三栏布局。

- 顶部面包屑：返回工作空间、工作空间/分类/题目标题、状态、当前模型、活跃时长、更多菜单、右栏折叠。
- 中央时间线：用户消息、Agent 回复（Markdown、GFM 表格、代码高亮、复制、长文折叠）、可折叠工具调用（参数/结果/错误/耗时/文件变更）、回合结束、异常、最终输出、流式回复。
- 控制器内部提示词（初始题目 prompt、自动收尾提示等）不会作为用户消息展示；它们仍保留给模型和 Agent 历史。旧会话回填时也会过滤已知内部提示。
- 右侧 Tab：
  - **详情**：题目信息、描述、附件、用户备注、远程环境、打开本地目录；
  - **进展**：真实状态、正在进行的工具、已完成工具、待处理事项、关键工作节点、异常/等待原因、运行统计；不生成虚假百分比；
  - **文件**：可展开文件树、刷新、打开本地目录、文本/Markdown/代码/图片/二进制预览、文件不存在提示；
  - **题解**：候选/确认结果、候选依据、确认/驳回到控制器 `verifyFlag`、`wp.md` Markdown 预览与导出；
  - **用量**：调用数、输入/输出/总 Token、活跃时长、当前模型、工作空间历史累计与统计口径。
- 右侧栏可折叠为图标轨、可拖拽宽度；会话滚动位置按题目保存在 sessionStorage，返回会话会恢复历史与滚动位置。
- 工作空间可切换、编辑名称/图标/颜色、归档/恢复、删除。删除时区分：
  - 仅删除应用内记录与会话历史，保留本地文件；
  - 同时删除本地 Vanguard 数据，需输入工作空间全名二次确认，且只删除 `.ctf`、`CTF`、`理论题`、`最终题解wp` 四个受管目录，**不删除工作空间根目录或其他文件**。

## 3. 实时同步

- 新增宿主 SSE：`GET /host/events`。
  - `event: ready` 在连接/重连时发送；
  - `event: state` 来自控制器事件订阅，只作为通知；前端 260ms 去抖后拉取一次 `/host/overview`，避免高频全量刷新；
  - `event: session` 推送增量会话事件（用户消息、assistant 文本、工具调用/结果、token、回合结束），前端按 `seq` 去重并检测缺口；发生缺口或重连时自动重新拉取该会话快照并重放缓冲事件。
- Agent 流式文本（`llm/delta`）和工具事件都带递增事件序号；会话快照包含 `eventSeq` 与当前 `streaming` 文本，重连可恢复。
- EventSource 自动重连；断开时界面提示并切换到 6 秒轮询兜底，恢复后回到 30 秒低频兜底。
- 运行中的任务在切换题目或页面时保持运行；返回题目会恢复时间线和滚动位置。
- 共用 store：侧栏、总览统计、题目卡片和会话页全部读取同一份 `/host/overview` + `/host/session` 数据。

## 4. 数据持久化与迁移

- 每次保存工作空间注册表采用临时文件 + rename；损坏时备份为 `app-workspaces.json.corrupt-<timestamp>.json` 并在界面给出恢复提示。
- 旧版单根目录数据（`<VANGUARD_HOME>/ctf-plugin.json` + `<root>/.ctf/state.json`）首次启动会自动注册为默认工作空间，名称取目录名，并恢复题目。
- 修复了 Windows 短路径（8.3）与真实长路径比较不一致的问题（`sameDirectory` 使用 native realpath + 大小写归一化），避免合法旧状态被误隔离。
- `workingDirectory` 固定在 Agent 快照中，重启后继续对话时不会回退到共享目录。
- 旧会话无 `timeline` 时由历史消息回填为只读时间线，并过滤已知控制器内部 prompt。
- 用量计数不再在「继续/一键开始」时清零，成为真实的会话累计；强制预算仍然是 0.1.6 起已移除的行为。

## 5. 关键新增/修改接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/host/workspaces` | 产品工作空间列表、活动空间、每空间题目摘要、用量、加载/恢复错误 |
| POST | `/host/workspaces/create` | 创建或打开工作空间并激活（支持 `openExisting`） |
| POST | `/host/workspaces/activate` | 切换活动工作空间；有运行中/启动中任务时返回 409，任务不被中断 |
| POST | `/host/workspaces/update` | 修改名称/图标/颜色 |
| POST | `/host/workspaces/archive` | 归档/恢复；归档活动空间时安全切换 |
| POST | `/host/workspaces/delete` | 删除记录/受管目录；支持仅移除、删除受管目录 + 名称二次确认 |
| GET | `/host/overview` | 总览统一数据源（控制器状态 + 题目活动 + 会话用量 + 模型配置） |
| GET | `/host/events` | 新 UI 的宿主 SSE |
| GET | `/host/session` | 会话快照：时间线、流式文本、usage、模型、消息；未启动时 HTTP 200 + `code=session_not_started` |
| POST | `/host/session/send` | 用户消息；running 时进入队列，waiting_remote 时走 `provideRemote` |
| POST | `/host/session/model` | 切换当前会话模型（不改变全局默认） |
| POST | `/host/challenge/stop` | `mode=pause` 暂停保留队列；`mode=stop` 同时清空队列 |
| POST | `/host/challenge/archive` | 题目归档/取消归档（运行中禁止归档） |
| POST | `/host/challenge/delete` | 删除题目（运行中拒绝，避免竞态） |
| GET | `/host/challenge/files` | 题目目录树（深度/节点/符号链接限制） |
| GET | `/host/challenge/file` | 安全文件预览（文本/Markdown/代码/图片/二进制提示，大小限制） |
| GET | `/host/challenge/export` | 读取真实 `wp.md` 供前端下载 |
| POST | `/host/open-dir` | 用系统文件管理器打开题目或工作空间目录 |
| GET/POST | `/host/settings...` | 保留模型配置与测试连接 |

宿主同时保留原有 `/ctf-plugin/api/*` 原生控制器路由，旧工作台继续使用。

## 6. 工程结构

```text
web/
  index.html
  src/
    main.tsx / App.tsx
    api.ts / types.ts / format.ts / hooks.ts / desktop.ts / styles.css
    store/AppStore.tsx
    components/
      Sidebar.tsx Overview.tsx ChallengeCard.tsx ChallengeModals.tsx
      SessionPage.tsx SessionTimeline.tsx SessionPanels.tsx FilePanel.tsx
      WorkspaceModals.tsx SettingsModals.tsx Welcome.tsx Markdown.tsx
      ui.tsx status.tsx
vite.config.ts
host/
  workspaces.mjs     产品工作空间存储、安全迁移/删除目录清单
  app-api.mjs        工作空间/总览/会话/文件/导出等宿主 API
  redact.mjs         展示前凭据脱敏
  server.mjs         新静态入口、SSE、IPC 对应路由、启动对齐
  electron/main.mjs + preload.cjs  桌面目录选择、打开目录、旧工作台窗口
  ui/app/            Vite 构建产物（每次 build:web 覆盖）
```

## 7. 回归与验收

测试根目录：`D:\Chat-gpt\CTF智能体开发\vanguard-ctf-standalone`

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
npm run test:llm:real   # 需要 DEEPSEEK_API_KEY
```

纯本地回归建议先设置 `$env:VANGUARD_SANDBOX='local'`；否则安装并构建了沙盒镜像的机器会自动启用沙盒。

本次实际结果（2026-12-30 至 2026-12-31）：

- 0.2.1 最终代码复跑（2026-12-31）：`typecheck:web`、`test:workspaces`、`test:migration`、`test:no-limit`、三项浏览器 E2E 与打包版 Electron 冒烟全部通过。
- 0.3.0 工具增强复跑：`typecheck:web`、`test:mcp`、`test:workspaces`、`test:no-limit`、`test:migration`、`test:tools`、`test:sandbox`（本机无 Docker/WSL 后端，真实隔离检查显示 SKIPPED）、会话持久化与三项浏览器 E2E 均通过；新增测试的覆盖内容见下文与 [TOOL_USAGE_AUDIT.md](TOOL_USAGE_AUDIT.md)。
- 0.3.1 边界补丁复跑：`test:tools`、`test:sandbox`（真实隔离仍 SKIPPED）、`test:lifecycle`、`test:mcp`、`test:workspaces`、`test:no-limit`、`test:migration`、会话持久化、`typecheck:web`、三项浏览器 E2E（0 控制台错误）与打包版 Electron 冒烟均通过；详见下文「0.3.1 边界补丁」。
- `tsc --noEmit`：通过。
- `test:workspaces`：通过。覆盖双工作空间、真实并发保护、输入/输出 Token、SSE ready/state、重启恢复、题目导出、归档、删除工作空间与本地受管目录。
- `test:no-limit`：通过。模拟 85 次工具调用后给出最终回答（共 86 次模型调用），默认配置下没有被 80 步上限截断；`VANGUARD_MAX_STEPS` 只在显式配置时启用。
- `test:migration`：通过。旧 pointer+state 自动迁移，损坏注册表自动备份并恢复默认空间。
- `test:ui:v2`：通过，0 控制台错误。真实浏览器覆盖欢迎页、空状态、拖拽导入多附件、创建后启动 Agent（测试中使用脚本化 LLM，工具/文件/会话均为真实）、追加附件、编辑题目、文件树与 Markdown 预览、题解导出、运行后追问、搜索、卡片/列表切换、第二工作空间隔离、返回会话恢复历史、工作空间/模型设置、深浅主题、宿主重启并重载页面后的恢复，以及同一页面断网后 SSE 自动重连并继续发送/接收消息。
- `test:ui:controls`：通过，0 控制台错误。覆盖运行中→暂停→切换模型→继续→清空排队并停止、候选结果确认、题目归档/取消归档、删除当前工作空间并删除本地受管目录。
- `test:ui:nomodel`：通过，0 控制台错误。无 API Key 时显示模型未配置提醒；开始任务会引导到模型设置，并显示「尚未配置 Key」。
- `test:electron:v2`：开发态、打包后的便携版 `release/VanguardCTF/VanguardCTF.exe`、以及静默安装到临时目录的安装版均通过。Electron 窗口加载、preload 桥接（选择目录/打开目录/打开旧工作台）、创建工作空间和题目、旧高级工作台新窗口均可工作，0 控制台错误；安装版临时目录在测试后已清理。0.2.1 打包版于 2026-12-31 复跑通过（`ELECTRON_V2_PASS`，0 控制台错误）。
- `scripts/build-installer.ps1`：成功构建 `dist/VanguardCTF-Setup-0.2.1.exe`（约 216.4 MB，SHA-256 `05ECC81DE32797209F962A78B000D32ACB15271E4096E89F3121CFD526FCA8CB`），便携版与安装包均包含新 UI 和桌面 preload。
- `scripts/build-installer.ps1`：0.3.0 成功构建 `dist/VanguardCTF-Setup-0.3.0.exe`（约 216.4 MB，SHA-256 `F80A3F4FB553525A13C3DAE573A882F71E0D5EC40DFB3929F15A3F5AAE46BA97`）；便携版 `release/VanguardCTF` 的版本为 0.3.0，`resources/app/sandbox` 已包含 Dockerfile/README/build-rootfs 脚本。打包版 Electron 冒烟通过（`ELECTRON_V2_PASS`，0 控制台错误，`docs/screenshots/17-electron-desktop.png` 已更新）。
- `scripts/build-installer.ps1`：0.3.1 成功构建 `dist/VanguardCTF-Setup-0.3.1.exe`（约 216.4 MB，SHA-256 `F0E3BB87E81BA579532CD1AA4BD3706EB55BBE104E010ED135A55663163CDE4A`）；便携版 `release/VanguardCTF` 的版本为 0.3.1，`resources/app/sandbox` 已包含 Dockerfile/README/build-rootfs 脚本，`resources/app/host/mock` 包含新增生命周期测试。打包版 Electron 冒烟通过（`ELECTRON_V2_PASS`，0 控制台错误，`docs/screenshots/17-electron-desktop.png` 已更新）。
- `real-llm-smoke.mjs`（真实 DeepSeek，可选）：通过。用一道合成 Base64 题目确认真实模型、工具调用、flag 上报、时间线、输入/输出 Token 统计在 0.2.x 下均正常；该测试只生成临时工作空间，不接触真实比赛数据。自动化 UI 截图仍来自脚本化模型以保持可重复和零额度消耗。

### 0.2.1 取消步数上限的真实题目验证

2026-12-31 用全新隔离工作空间从 PolarCTF 导入 3 道静态附件题，使用真实 DeepSeek `deepseek-chat` 运行，未向平台提交 Flag：

- 0.2.0 的 80 步上限下：Misc #121 在第 18 次累计调用时上报 Flag（初始解题轮 21 次调用，自动收尾后总调用 24 次）；Crypto #179 与 Reverse #234 达到 `max_steps` 暂停，当时本地未解出。
- 移除默认步数上限并用新代码继续原会话后：`keyboard2.0` 在第 85 次累计调用时上报 Flag（自动收尾后总调用 95 次），`shell` 在第 84 次累计调用时上报 Flag（自动收尾后总调用 91 次），并各自补齐 `wp.md` 与 `解题脚本/`。
- 最终 3/3 本地解出；累计 210 次模型调用，输入 8,204,212 Token、输出 47,260 Token、总计 8,251,472 Token，活跃时长约 425.7 秒。
- 独立复验：Misc 的题解、`本题flag.txt` 与重组流一致；Crypto 的 `solve.py` 重新计算得到已记录 Flag；Reverse 的 `unpack_and_find_flag.py --native` 复跑通过（输入 Flag 时程序输出 `success`）。
- 结论：不设步数上限后，两个原本被 80 步截断的会话在保留历史上下文的情况下继续推进并完成。结果仅本地判定，未提交 PolarCTF。
- 逐题工具调用、Skill 读取（三道题均为 0 次）、耗时、Token/费用估算与错误日志见实测目录中的脱敏运行报告 `RUN-REPORT-2026-12-31.md`（完整明细另存为同名 JSON 与 `tool-calls-2026-12-31.csv`）；结果摘要见同目录 `EVALUATION-0.2.1.md`。

### 0.3.0 工具使用增强与 Linux 沙盒

针对 0.2.1 审计中暴露的“专用工具低使用率、MCP 相对路径失败、缺库后弃用、提示词错名、0 步没有预分诊”等问题，0.3.0 落地了：

- 启动环境实况探针（`host/env-probe.mjs`）：实测 MCP、Python `-I` 依赖、WSL、远端节点与离线武器库；不可用能力不写入提示词，结果同时暴露在 `/health` 的 `env` 字段。
- MCP 路径与错误提示：`host/agent.mjs` 转发前调用 `host/paths.mjs` 解析题目内路径；缺可选库、WSL 不可用等情况追加替代方案提示。
- Router 输出统一为真实 `vanguard_ctf_*` 工具名与 `guosai-2026` / `ctf-mobile` 技能；外部审计中“MCP 6 种 / 全部 10 种工具”的误记已复核修正为 **7 种 MCP（7/28）、8 种专用工具（8/32）、11 种全部工具（11/37）**，详见 [TOOL_USAGE_AUDIT.md](TOOL_USAGE_AUDIT.md)。
- 挑战型 Agent 使用独立人设 `dsh-guosai-preset/persona.standalone-solver.md`；首轮题面给出首步动作、精确工具调用示例、真实参考卡调用与交付顺序。
- 首次启动带附件的题目时，宿主 0 模型步自动运行 `triage_file`（压缩包另跑 `unpack_archive` 到 `分析/unpack`）并将截断结果注入首轮题面。
- 连续 12 / 28 步只使用通用 bash/write_file、未读 skill 且未上报 Flag 时，工具结果末尾追加停滞唤醒提醒（同一会话最多 2 次）。
- 可选 Linux 沙盒（`host/sandbox.mjs`）：Docker（默认镜像 `vanguard-ctf-sandbox:0.3`）或 WSL2 专属发行版 + bwrap；bash 与每道题的 `vanguard_ctf_*` MCP 在同一 `/work` 命名空间；只挂载题目目录与只读预设，静态题断网；两后端不可用时回退本地执行。构建与安全边界见 [../sandbox/README.md](../sandbox/README.md)。

0.3.0 自动化新增：

- `test:tools`（`TOOL_ENHANCEMENT_PASS`）：Router 归一化、MCP 路径与缺库提示、启动探针、真实 MCP 自动预分诊（含 ZIP 解包）、新系统/首轮提示词、停滞唤醒 12/28 阈值，以及沙盒模式提示词显示 `/work`。
- `test:sandbox`：验证本地回退、Docker/WSL 命令与挂载参数、自定义 MCP 启动器。**本机没有 Docker 镜像或 WSL 分发版，真实隔离检查明确跳过**；需在具备后端的机器上补跑 `sandbox-smoke-test.mjs` 的真实 `/work` 可见性、宿主盘符不可见、沙盒 venv 依赖和沙盒内 MCP 调用。
- 0.3.0 **尚未**重新用真实 DeepSeek 运行三道 PolarCTF 题；0.2.1 的真实运行数据见前文与 `EVALUATION-0.2.1.md`，不能把 0.2.1 的指标当作 0.3.0 的复测结果。

### 0.3.1 边界补丁

在构建真实沙盒镜像与 DeepSeek 真题复测前，修复 5 个边界问题：

1. **WSL2+bwrap 挂载与隔离**（`host/sandbox.mjs`）：work 的 drvfs 挂载改为 `-o rw,uid=1000,gid=1000`；在完成 preset/work 两个 drvfs 源绑定后添加 `--tmpfs /run` 与 `--tmpfs /home/ctf`，避免跨题看到 `/run/vg-*-work|preset` 并使 `~` 可写；设置 `HOME=/home/ctf`、`USER=ctf`、`LOGNAME=ctf` 与 `DSH_HOME=/tmp/vanguard-home`。bubblewrap 的 `--tmpfs` 默认权限是 0755，因此 `/tmp`、`/run`、`/home/ctf` 都显式使用 `--perms 01777`（bookworm 的 bubblewrap 0.8.0 支持 `--perms`），否则 uid 1000 无法写临时目录和 `~`。必须保留「先绑定源、后覆盖 `/run`」的顺序，否则 bwrap 源路径会不可用。
2. **镜像构建**（`sandbox/Dockerfile.sandbox`）：apt 列表加入 `cmake`，防止 `keystone-engine` 等依赖回退源码编译时因缺少 CMake 失败。
3. **单题沙盒回收**（`dsh-ctf/lib/controller.js`）：删除、暂停（单题/全部）、冻结（`excludeFromAuto`）与归档题目时释放；solver 的 solved 最终收尾轮次完成并排空 Agent 队列后释放。释放动作为 `agent.dispose()` + `ctx.sandbox?.disposeChallenge(challenge.absDir)`；冻结/归档/收尾使用空闲等待，不在运行中拆卸沙盒。
4. **`web_fetch` 代码级策略**（`host/agent.mjs`）：solver 且 `needsRemote === false` 时从 `_toolSpecs` 移除 `web_fetch` 并在 `_executeTool` 直接拒绝。solver 联网时仍硬拦截 Google/Bing/Baidu/DuckDuckGo/Sogou/Yandex/Yahoo 等通用搜索引擎及子域；solver 模式下以 `redirect: 'manual'` 逐跳检查（最多 5 跳），因此重定向到搜索引擎也会在发请求前被拒绝。非 solver 角色不受影响。
5. **自动解包后的路由/提示刷新**（`dsh-ctf/lib/controller.js`）：`runAutoTriage` 在 `unpack_archive` 成功后从宿主机采集 `分析/unpack` 下前 8 个文件（路径与文件名，写入 `autoTriage.unpackedFiles`）；用原附件与解压载荷重新调用 `classifyAndRouteChallenge`，刷新 `challenge.routing` 与 `agent.stallGuidance.primaryReference`；首轮题面列出解压产物；`_firstToolCallHint` 按工具类型（PE/ELF/脚本二进制、PCAP、图片、音频、压缩包、模型、取证载体、文本等）选择具体载荷路径，匹配不到时回退原附件。

新增/更新测试：

- `host/mock/sandbox-lifecycle-test.mjs`（`npm run test:lifecycle` → `SANDBOX_LIFECYCLE_PASS`）：真实 MCP 解包一个带 PE 载荷的 ZIP，断言 `unpackedFiles`、路由切换、`stallGuidance` 与首轮提示中的 `分析/unpack/shell.exe`；校验 8 文件上限、按类型选择载荷与回退；用假 `fetch` 断言所有指定搜索引擎（含子域）在零网络请求下被拒绝，重定向到 Baidu 在发出第二跳前被拒绝，合法 URL 与形似域名不被误伤；断言离线静态题移除并拒绝 `web_fetch`；用 fake LLM 调 `ctf_report_flag` + 收尾轮次，断言 solved 空闲后回收，随后验证暂停、冻结、归档、删除均触发回收且删除前已释放目录。
- `host/mock/sandbox-smoke-test.mjs`：新增 WSL work 挂载选项、`/run`、`/home/ctf`、`DSH_HOME`、绑定顺序与 Dockerfile `cmake` 断言。
- `npm run test:sandbox` 仍因本机无 Docker/WSL2 后端而将真实隔离检查标为 `SKIPPED`；**尚未实际构建 0.3.1 镜像或导入 WSL rootfs，也未用真实 DeepSeek 复测**，这些仍需在有后端的机器上完成。

### 0.4.0 免 Docker 离线沙盒与云端构建

- **多阶段瘦身镜像**：`sandbox/Dockerfile.sandbox` 分为 builder（build-essential/cmake/python3-dev + GMP/MPFR/MPC/OpenSSL/libffi 开发包，构建完整 `/opt/vanguard-venv`）和 runtime（只保留运行期工具包、ctf 用户、`/work`、`/opt/vanguard`、`wsl.conf` 与 venv），清理 apt 缓存、文档、man、locale 与全部 `__pycache__`。runtime 再裁掉 Unicorn 静态库、重复 Z3 库、Z3 CLI、Python 测试目录、wheel、GCC LTO 前端和 sanitizer 运行库，保留 pip/setuptools 与 `libc6-dev` 以支持 `pip check` 和 `gcc` 编译 C；为避免拖入 ImageMagick/HEIF 栈，runtime 不安装 `zbar-tools`。默认镜像 `vanguard-ctf-sandbox:0.4`。
- `upx-ucl` 从 `bookworm-backports` 安装；`radare2` 已从 backports 索引移除，镜像改为下载 Debian Snapshot 中最后一个官方 bookworm-backports 构建（带固定 SHA-256）；`exiftool` 由 `libimage-exiftool-perl` 提供。
- **离线 rootfs**：GitHub Actions 真实构建镜像 → Docker 隔离测试 → `docker export | gzip -9` → `dist/vanguard-rootfs.tar.gz`（目标 ≤ ~250 MiB，附 `.sha256`）→ Artifact；`v*` tag 自动发布到 GitHub Release。把 rootfs 放入 `runtime/` 后，`build-portable.ps1` 会把它随 `runtime/` 一并复制进便携版与安装包。
- **首次启动自动导入**：Windows 上如 WSL2 内核可用、尚无 `vanguard-ctf-box`、`runtime/vanguard-rootfs.tar.gz` 存在且未被 `local`/Docker 配置排除，`SandboxManager.ensureBundledWslImported()` 在后台执行 `wsl.exe --import vanguard-ctf-box "%LOCALAPPDATA%\VanguardCTF\wsl-box" "<rootfs>" --version 2`；成功后立即切到 `mode:'wsl'`，无需管理员权限、联网或用户点击。
- **WSL2 内核检测与一键启用**：`detectWslKernelStatus()` 解析中英文 `wsl --version`/`--status` 输出；若 Windows 尚未启用 WSL2 内核，前端顶部/设置页显示「一键开启 Windows 内置 Linux 沙盒支持（仅首次需重启电脑）」按钮，调用 `POST /app/sandbox/enable-wsl` → PowerShell `Start-Process wsl.exe -Verb RunAs -ArgumentList "--install --no-distribution"`（仅一次 UAC）。
- **新增接口**：`GET /app/sandbox/status`、`POST /app/sandbox/enable-wsl`、`POST /app/sandbox/import-bundled`；前端应用设置新增「Linux 沙盒」状态段，显示模式、内核/分发版、离线 rootfs、导入进度与错误，并复用同一组操作。
- **bwrap 真实执行修正**：drvfs work 挂载 `-o rw,uid=1000,gid=1000`；bwrap 先绑定 preset/work 源，再以 `--perms 01777 --tmpfs` 覆盖 `/tmp`、`/run`、`/home/ctf`；`HOME=/tmp`、`DSH_HOME=/tmp/vanguard-home`、`--die-with-parent`；移除 `--share-net` 和无 `--unshare-user` 的 `--uid/--gid`，仅离线题传 `--unshare-net`，末尾用 `setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs` 降权。
- **云端验证**：`.github/workflows/sandbox-rootfs.yml` 在 `ubuntu-24.04` 上强制 `VANGUARD_SANDBOX=docker npm run test:sandbox`（无真实后端即失败，不允许 SKIPPED），并运行 Linux 真实 `bwrap + setpriv` 对等测试（`host/mock/bwrap-linux-test.mjs`）。固定在 24.04 是为了避开 Ubuntu 26.04 宿主 bubblewrap 的 AppArmor 限制；WSL 的 Debian rootfs 不受该限制。
- **本地新增验证**：`test:sandbox-setup`（内核输出解析、导入状态机与参数、UAC 命令、`/app/sandbox/*` 接口）、`test:ui:sandbox`（模拟未启用 WSL2 时的顶部按钮/设置页状态与共享 started 状态）、`test:sandbox` 的断网、C 编译、r2/7z/pip check 与 MCP 专武（`triage_file` / `misc_png_inspect` / `bin_analyze`）断言、`test:lifecycle` 等既有回归。

**0.4.0 验收记录（本地 Ubuntu 24.04 节点 + GitHub Actions，2026-12-30/31 UTC）**

- 构建环境：Ubuntu 24.04.5、Docker 29.1.3、Node v22.24.0。VM 的 Docker 未装 buildx，使用 `DOCKER_BUILDKIT=0` 执行同一多阶段 Dockerfile；构建通过 `--network host --build-arg APT_MIRROR=<本地 HTTPS 转发>` 绕开该 VM 的透明 HTTP 缓存，Dockerfile/CI 默认仍使用 `deb.debian.org`。
- `pip check`：`No broken requirements found.`；Dockerfile 中 25 个 Python 发行包全部可导入。
- `VANGUARD_SANDBOX=docker npm run test:sandbox`：`SANDBOX_SMOKE_PASS`。覆盖 `/work` 同步、离线 `curl 1.1.1.1` 被阻断、`gcc` 编译运行 C、`r2` 执行、`7z/tshark/gdb/upx/binwalk/exiftool` 存在、`pip check`，以及沙盒内 MCP `triage_file` / `misc_png_inspect` / `bin_analyze`。
- `sudo env "PATH=$PATH" node host/mock/bwrap-linux-test.mjs`：`BWRAP_PARITY_PASS`。覆盖 uid/gid 1000、`HOME=/tmp`、`DSH_HOME`、`/run` 隐藏、preset 只读、`NoNewPrivs`、离线断网与在线访问宿主 loopback。测试的 HTTP 夹具在同一 Node 进程内，故 bwrap 改为异步子进程，避免 `spawnSync` 阻塞事件循环。
- 离线 rootfs（内置最终版来自 `v0.4.0` tag 云构建）：`vanguard-rootfs.tar.gz` 为 **245,252,682 字节（233.9 MiB）**，低于 250 MiB；SHA-256 `4fcf8d32ddea6c06dad5bee112ac1e1bd8a554a4ace2f3d9eebb1104c3e2fe3a`。
- 安装包：`dist\VanguardCTF-Setup-0.4.0.exe` 为 **469,033,472 字节（447.3 MB）**，SHA-256 `892ec1967c8378acb9628eb493aa467e2db7968f300e27feffeb0ad09bd56e34`。静默安装 `/S /DIR=<临时目录> /NOSHORTCUT` 退出码 0；安装目录中的 rootfs 哈希与 tag 云构建 Artifact 一致，`package.json` 版本为 0.4.0。
- 安装后的 `VanguardCTF.exe` 以 `VANGUARD_SANDBOX=local` 运行 Electron E2E：`ELECTRON_V2_PASS`，创建/打开真实工作空间、题目卡片与 legacy 工作台正常，0 控制台错误。
- 本机 Windows 实际探测为 `wsl_not_installed`、无分发版、rootfs 已识别；安装版以默认 `auto` 模式再运行一次 Electron E2E 仍为 `ELECTRON_V2_PASS`，顶部显示「Windows 内置 Linux 沙盒尚未启用」与「一键开启 Windows 内置 Linux 沙盒支持（仅首次需重启电脑）」按钮，0 控制台错误且未触发导入。
- **云端实跑与 Release**：tag `v0.4.0` 触发的 GitHub Actions run [52909880244](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/52909880244)（head `dc9f020`，`ubuntu-24.04`）于 2026-12-31 05:41 UTC 成功，构建、`pip check`、真实 Docker 隔离、真实 bwrap 对等测试、rootfs 导出、Artifact 上传与 tag Release 发布步骤全部通过；Artifact `vanguard-rootfs`（ID `18307760831`）即最终安装包与 [GitHub Release](https://github.com/lixinning1517/vanguard-ctf-standalone/releases/tag/v0.4.0) 内置的 rootfs。此前分支 run [52906563395](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/52906563395) 也已完整通过。
- CI 调优记录：受 GitHub runner 分配事故影响，run 4 曾长时间排队；恢复后在 Ubuntu 26.04 上又因宿主 `bwrap` 的 AppArmor 限制导致 `setpriv` 降权失败，run 5 因 Docker Hub 的 `docker/dockerfile:1` 前端返回 500 失败。最终固定 `ubuntu-24.04`、移除可选 `# syntax` 指令改用 Docker 内建 Dockerfile 前端，并给镜像构建加入有限重试，run 6、run 7 均通过。

仍未验证：真实 Windows/WSL2 对 `vanguard-ctf-box` 的首次导入与一键开启 UAC 流程（当前仅有状态机/接口/UI 桩测试）；真实 DeepSeek 三题复测仍需模型凭据。

### 关于测试数据

为了让验收可重复且不消耗真实模型额度，浏览器/Electron 测试中的 LLM 是**测试进程内脚本化的假模型**。工作空间注册表、控制器、题目工作目录、附件、工具执行（`list_dir`、`write_file`、`ctf_report_flag`）、会话持久化、SSE、文件预览、导出和 Electron 窗口都是真实运行路径。测试题目、Flag、文件名均为合成的演示数据（如 `flag{ui_demo}`、`flag{candidate_demo}`），不包含任何真实比赛 Flag 或密钥。候选确认流程的验收使用测试夹具将题目置为 candidate 状态，然后通过真实界面和 `verifyFlag` 控制器完成确认。

## 8. 截图

截图位于 [docs/screenshots](screenshots)，拍摄自真实浏览器/Electron：

| 文件 | 内容 |
| --- | --- |
| `01-welcome-dark.png` | 首次启动欢迎页 |
| `02-empty-workspace-dark.png` | 空工作空间与拖拽引导 |
| `03-overview-solved-dark.png` | 完成状态题目卡片 |
| `04-session-progress-dark.png` | 独立会话三栏：时间线/工具调用/进展/运行统计 |
| `05-session-files-dark.png` | 文件树与 Markdown 预览 |
| `06-session-result-solved-dark.png` | 题解与确认结果 |
| `07-session-usage-dark.png` | 用量与工作空间累计 |
| `08-session-followup-dark.png` | 追问与最终输出 |
| `09-overview-solved-dark.png` | 返回总览的状态同步 |
| `10-second-workspace-dark.png` | 第二个独立工作空间 |
| `11-session-restored-dark.png` | 切换后返回的会话历史 |
| `12-workspace-settings-dark.png` | 工作空间设置、归档、删除入口 |
| `13-model-settings-dark.png` | 模型设置与连接测试 |
| `14-overview-light.png` | 浅色主题总览 |
| `15-session-light.png` | 浅色主题会话 |
| `16-after-restart-light.png` | 宿主重启后的会话恢复 |
| `17-electron-desktop.png` | Electron 桌面窗口 |
| `18-no-model-model-settings.png` | 无模型配置状态引导 |

## 9. 已知边界与后续

- **不跨工作空间并发运行**：vanguard 控制器当前是单活动根目录设计。为避免旧 Agent 的工具调用写入错误目录，切换工作空间时如存在运行中或启动中的任务，会明确拒绝并返回 409；任务不会被打断。用户可等待任务结束或先暂停/停止再切换。切换题目不受影响。
- 切换工作空间时，需要等当前活动根目录停止后才更换；未实现同一进程内多个控制器并行。
- 比赛平台的新统一导入入口只做了预留页；原 PolarCTF 导入与高级能力保留在旧工作台。
- 运行中发送的消息在 Agent 当前步骤结束后才进入历史/时间线；界面会显示“已发送，步骤结束后处理”的提示，而不是伪造一条已处理消息。
- 真实大附件导入受控制器单题 200 MB 限制；浏览器端使用 base64 上传。
- 耗时任务与真实模型链路仍建议在真实比赛前用实际题目验收一遍；本次自动化验证使用脚本化模型。
