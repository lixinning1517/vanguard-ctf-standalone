# 工作台稳定性检查记录

每个阶段使用独立的 checkpoints 分支。它们用于源码回退，不代表 Windows 安装包已验收。测试仅使用合成数据、临时目录、模型替身和本地服务。

## 0.4.2 · 数据可靠性

- 会话与工作空间共享同一采样，模型每次结算触发刷新。之前界面一直优先读取轮次开始时的旧快照。
- 本地自报只产生候选，人工确认单独标记，历史本地自报重新进入待确认。修改地址不再自动唤醒待确认任务。
- 桌面端新保存的密钥由 Electron 系统凭据服务加密，绑定供应商与地址。保留本地模式互斥保护。原有明文配置在下次桌面保存时转换，命令行宿主不具备系统凭据服务。加密配置应通过桌面端读取。配置损坏时停止加载并保留文件。会话写入失败和损坏记录在界面警告。
- 已跑类型检查、前端构建、reliability-test、security-test、workspace-api-test、session-persist-test、ui-v2-test、ui-v2-controls-test、ui-v2-nomodel-test 和 macOS Electron 冒烟。测试发现并修正首次保存缺目录、修改地址覆盖待确认状态的问题。
- 凭据回读采用测试替身。Windows 实际系统凭据、安装升级、跨启动路径和用户反馈的具体丢失原因仍需实机检查。重启不会自动授权宿主执行。旧版确认来源无法还原时标为未知。

## 0.4.3 · 导入和对话

- 新题分类和人工备注初始为空，手动选择后可创建并开始，保留仅创建。折叠次要表单。缩小三栏字号、边距和控件，收起环境安装指引，保留本地执行风险提示。
- 主对话移除工具卡片，命令集中在执行记录。进展展示阶段、发现和计划，缺少数据时不编造结论。此项不重写模型主动在正文中输出的文字。
- 已跑类型检查、前端构建、ui-v2-test（包括 47 条工具记录回放）、ui-v2-controls-test、ui-v2-nomodel-test、ui-sandbox-setup-test、macOS Electron 冒烟。Windows 系统缩放和打包版仍待核验。

## 0.4.4 · 多工作空间只读概览（部分交付）

- 当前任务运行时，创建或打开另一目录可选择加入侧栏。只登记目录，不更换控制器或当前题目。点击其他空间查看题目、状态和累计用量。任务结束后再切换。未实现两个空间同时执行任务。
- 新登记目录禁止与已有空间嵌套，先解析已存在的上级目录再检查。保留运行中切换的服务端拦截。
- 已跑类型检查、前端构建、workspace-api-test、workspace-migration-test、ui-v2-test、ui-v2-controls-test。首次控制回归发现删除临时工作空间后误切到仅预览的目录，已区分登记与实际打开时间，并重跑控制、迁移及接口测试通过。

## 0.4.5 · 预算、超时与用量

- 模型设置新增单会话和工作空间累计 Token 上限。默认 0 表示仅在用量面板提醒，不限额。设置上限后在下次请求前检查，已在途的请求可能超额。使用已保留会话的累计数据，删除会话会改变工作空间汇总。不能代替供应商账单或账户限额。
- 单次模型请求默认 180 秒超时，支持 1 到 3600 秒。超时、空响应和同一工具连续三次相同错误会暂停，清理尚未执行的排队消息。暂停原因显示在会话中。
- 调用次数包含失败尝试。区分供应商上报、估算和未知，记录失败、超时和取消。缺少用量但有输出时，用含系统提示、历史消息及工具定义的请求估算。无用量也无输出时不虚构 Token。历史会话的未知来源无法补算。
- 已跑类型检查、前端构建、security-test、session-persist-test、workspace-api-test、agent-no-step-limit-test、reliability-test、budget-test、ui-v2-test、ui-v2-controls-test。模拟 429、500、取消、超时、空响应、重复错误及累计阈值，重启核对统计与配置。
- 未验证真实计费和真实供应商。金额、整轮时长上限、自动重试分类与上下文压缩未实现。

## 0.5.0 · 内部回归候选

### 源码定位和回退

| 分支 | 固定提交 | 重点 |
| --- | --- | --- |
| checkpoints/v0.4.2 | 32f2b52562f92f390ece8a44dcf776c6ef801505 | 结果、会话、用量及凭据 |
| checkpoints/v0.4.3 | 46445221fb79509ddce2995a8e4005e3776ef846 | 导入、三栏和执行记录 |
| checkpoints/v0.4.4 | 0a70312fb2a2ab0ca6f33659d7fb54f50e6ddbc1 | 独立目录和只读预览 |
| checkpoints/v0.4.5 | 6c6ebb3b6be04fbbc059fc8bae590e9b76df0ec0 | 请求统计和预算保护 |
| checkpoints/v0.5.0 | 当前分支首个 0.5.0 提交 | 合成回归及 Windows 复测入口 |

每个分支包含前一阶段的修改。为了保留当前工作树，可在仓库内用下列命令把某次提交单独检出。示例使用 0.4.3。

```sh
git fetch origin
git worktree add --detach ../vanguard-review-043 46445221fb79509ddce2995a8e4005e3776ef846
```

检出只还原源码。不要让不同版本复用真实配置、会话目录和比赛文件。新版本写入的加密凭据和确认状态可能无法由旧版读取。测试使用独立临时目录。

### 复测

在检出的目录内安装锁定依赖，使用可运行 Electron 的图形会话。浏览器测试默认寻找 Windows Edge 或 macOS Chrome，其他安装位置用 EDGE_PATH 指定浏览器可执行文件。先退出其他 Vanguard 桌面实例。

```sh
npm ci
npm run typecheck:web
npm run build:web
npm run test:stability
```

[测试入口](../host/mock/stability-suite.mjs) 只运行列出的合成脚本。使用临时数据目录和本地测试模式，不调用真实模型测试。终端打印测试输出目录，其中含 results.json、截图和分项日志。日志应保留在本机，分享前先移除路径和令牌。失败时退出码非零，部分执行和跳过需单独检查。

### Windows 与内部试用待验清单

- [ ] 在 Windows 同一用户下运行 [凭据回归](../host/mock/windows-vault-test.mjs)。合成凭据只保存一次，完全退出后再启动三次，逐次核对已保存标记、加密字段和输入框清空。不点测试连接。另测打包版升级和启动路径变化。
- [ ] Windows 缩放 100%、125%、150% 下检查三栏、弹窗底部、暂停和停止按钮。未启用 WSL2 时检查安装区域默认折叠，禁止更改虚拟化配置。
- [ ] 在旧版数据的脱敏副本上检查候选结果、分类、用量和中断恢复。两工作空间使用同名合成题，核对预览不会写入另一目录。后台执行限当前空间。
- [ ] 在已配置的隔离测试机另验真实沙盒。当前合成套件不验证真实 Docker、WSL2 和系统隔离。
- [ ] 协会小范围试用和长时间运行尚未进行。复测记录注明提交、系统、缩放、复现步骤和实际结果。使用合成数据，禁止真实密钥和比赛账号。

### 本轮结果

macOS、Node.js 24.22.3、Chrome 和开发版 Electron。类型检查、前端构建及脚本语法检查通过。构建有单个 JS 文件超过 500 kB 的提示。首轮旧生命周期测试仍按自动成功断言而失败。已补充候选、显式确认、人工确认来源三项断言，保留空闲后释放资源的检查。全套重跑共 18 组，16 组通过，0 组失败，1 组部分执行，1 组跳过。

| 结果 | 脚本（省略 .mjs） |
| --- | --- |
| 通过 | security-test（5 个子测试）、reliability-test、session-persist-test、budget-test |
| 通过 | workspace-api-test、workspace-migration-test、agent-no-step-limit-test |
| 通过 | sandbox-lifecycle-test、sandbox-setup-test、tool-enhancement-test、mcp-skill-test |
| 通过 | ui-v2-nomodel-test、ui-v2-controls-test、ui-v2-test、ui-sandbox-setup-test、electron-v2-smoke |
| 部分执行 | sandbox-smoke-test 完成本地模拟和参数检查，跳过真实隔离验证 |
| 跳过 | windows-vault-test 需要 Windows 实机 |

## 0.5.1 · 获取第三方模型列表

在主工作台的「模型设置」里选择供应商卡片，填写服务商给出的 OpenAI 兼容 Base URL 和 API Key，点击「获取模型」。例如基础地址末尾是 /v1 时，应用会请求 /v1/models。不要填写完整的聊天接口地址。原地址可以直接使用已保存的密钥或已绑定的环境变量。

- 下方显示本次查询到的模型 ID，超过 8 个时显示搜索框。点选模型即可设为待保存的默认值。「保存模型配置」会合并新旧 ID，保留已配置模型。关闭弹窗会丢弃未保存的改动。
- 点击获取时才查询一次。此操作不创建会话，不发送题目内容，不调用聊天接口。列表只代表接口返回的模型，无法确认每个模型的聊天权限、工具调用支持和剩余额度。保存后可以单独测试连接，连接测试会发起模型请求。
- 默认 12 秒超时。仅允许 HTTPS 和本机回环 HTTP，拒绝重定向。更改地址需填写新密钥并确认，旧凭据不会自动发送给新地址。原有本机执行授权与密钥保存互斥规则继续生效。
- 目前只读第一批，接口声明还有更多时显示「仅首批」。超出 2 MiB 或 2000 个有效 ID 时拒绝导入。列表为空或接口不兼容时可以手动添加模型 ID。

代码入口依次为 [模型设置](../web/src/components/SettingsModals.tsx)、[宿主路由](../host/server.mjs) 和 [列表请求](../host/model-catalog.mjs)。请求遵循 [OpenAI List models 协议](https://developers.openai.com/api/reference/resources/models/methods/list)。使用 [本地模拟服务和浏览器回归](../host/mock/model-catalog-test.mjs) 可复测获取、搜索、选用、失败处理、保存与重启。单独运行 npm run test:catalog 时请先构建前端，非默认 Edge 安装路径需设置 EDGE_PATH。

本轮 macOS 验证通过类型检查、构建和脚本语法检查。首次全套测试中，快速填写新地址时未出现预期的密钥提醒。已等配置读取完成再开放编辑，加入模拟延迟测试。独立复测进一步统一了获取、保存与模型调用的非回环 HTTPS 及地址字符校验，修正了连续刷新重置搜索过滤、手动添加与获取列表状态同步、更换地址后自动选用新列表模型以及 1024×680 下顶部提示浮层避让弹窗底栏按钮。专项与全套 19 组回归重跑通过（17 组通过，0 组失败，sandbox-smoke-test 仅执行本地部分，windows-vault-test 跳过）。真实第三方接口、Windows 打包版和凭据回读尚未验证。构建仍提示单个 JS 文件超过 500 kB。

## 0.5.2 · 第三方模型设置复核

Antigravity 测试的版本是 `f696837`。本地以合成数据复核了 2 项 P2 和 3 项 P3。合并前发现 `b9799dc` 已修复其中多处，因此本次以 `b3afc57` 为基础，保留 CUST CTF 界面和安装器改动。

| 复核项 | 复现现象与回归要求 |
| --- | --- |
| P2 搜索 | 从 9 个结果里筛选第 8 个，再刷新成 5 个，原先列表空白。刷新后应清空过滤并显示全部 5 个，消失的临时选择切换到有效项。 |
| P2 弹窗 | 1024×680 窗口下保存提示曾遮挡底部按钮。沿用上游顶部提示，显示期间检查「关闭」和「保存模型配置」中心实际命中的元素，并点击关闭。 |
| P3 手动添加 | 获取前后分别手动新增，列表应同时显示查询结果和本次新增项。重复 ID 只保留一份，手动添加数量单列。 |
| P3 供应商与旧模型 | 独立的「自定义（OpenAI 兼容）」可单独配置，无需覆盖预置服务。新地址获取成功后检查默认模型。刷新遇到 401 时清除未保存的查询结果，保留手动项与已保存配置。重启宿主后复查各供应商的模型和默认选择。 |
| P3 地址校验 | 原版本获取列表会拒绝的地址仍可能保存并进入聊天请求。继续使用上游共用的地址检查，补齐缺失双斜线、空凭据标记、控制字符、空地址及重复提交旧配置等情况。用替身验证非法地址在请求发出前被拒绝，配置文件保持原样。 |

[模型设置](../web/src/components/SettingsModals.tsx)默认合并保存。只有本次获取成功且服务未声明 `has_more: true` 时，才可勾选移除未列出的旧模型。旧列表中曾手动录入的 ID 也可能被移除，需要保留时可在本次重新添加。若服务端分页却未声明，无法保证结果完整，建议保留默认选项。获取列表不能验证聊天权限。

[服务地址检查](../host/model-catalog.mjs)要求远程地址使用 HTTPS，仅本机回环地址支持 HTTP。旧配置中不合规的地址需修正后再保存。[回归脚本](../host/mock/model-catalog-test.mjs)使用本机模拟服务、合成密钥和临时数据目录。本轮未更改沙盒选择、本机执行授权或系统虚拟化配置。

macOS 验证结果为脚本语法、前端类型检查及构建通过，构建提示主 JS 超过 500 kB。`npm run test:stability` 共 19 组，17 组通过，0 组失败。`sandbox-smoke-test` 只运行了本机部分，真实隔离未验证。`windows-vault-test` 跳过。安装器仅核对显示版本号，未在 Windows 上打包、安装或测试 DPI 和系统凭据回读，未连接真实第三方模型。

## 0.5.3 · 桌面版仅提供本机执行

- [宿主](../host/context.mjs)只加载[本机授权检查](../host/local-execution.mjs)。安装和导入接口返回 HTTP 410。原有状态和授权接口保留路径兼容。启动和工作台刷新跳过 WSL 探测，关闭 WSL 联动工具。新版主界面和设置中移除安装入口，保留本机权限说明。Electron 网页进程自身的隔离设置保持启用。
- 默认和 auto 都需要本次启动明确授权。授权覆盖本次运行的所有工作空间，应用重启后失效。显式要求 Docker、WSL、强制隔离或模式拼错时阻止执行。已保存密钥（含加密项）与本机授权互斥。应用不自动删除密钥、卸载旧环境或修改系统虚拟化设置。
- 本机命令拥有登录用户权限。停止软件内置沙盒调度不会阻止任意本机进程自行启动已安装的程序。仅限可信任务，不能假设陌生附件会被隔离。
- [开发用管理器](../host/sandbox.mjs)、[镜像构建源码](../sandbox/)及开发测试留在仓库。原安装界面和完整接入代码在检查点 `checkpoints/v0.5.2`（`58c3cb3`）。[打包脚本](../scripts/stage-desktop.mjs)排除管理器、镜像、安装脚本和测试目录，保留内嵌 Python。Windows 工作流检查安装后的文件并上传测试产物，本分支不自动发布 Release。
- [桌面版回归](../host/mock/desktop-local-test.mjs)用合成文件检查打包范围，从移除管理器的实际应用目录启动宿主，校验缺省模式、明确要求隔离、未授权、重启和密钥保护。另有浏览器回归模拟旧状态，确认不会出现安装入口。
- macOS 本地通过脚本语法、类型检查、构建和 Electron 冒烟。初次回归发现测试脚本局部变量重名，修复后全套复跑 20 组，18 组通过，0 组失败。开发用 `sandbox-smoke-test` 只跑了本机部分，`windows-vault-test` 跳过。构建仍提示主 JS 超过 500 kB。Windows 安装结果以对应提交的 Actions 日志为准。

## 0.5.4 · 模型仅本次使用临时密钥与本机授权兼容

- [模型运行层](../host/llm.mjs)增加仅驻留主进程私有内存的「仅本次使用」临时密钥，严格绑定供应商 ID 与当前 Base URL。临时密钥绝不写入 `providers.json`、会话快照、日志文件或子进程环境变量，亦不回显到前端响应；在收到模型响应后、传给界面或历史前，针对实际使用的密钥做精确脱敏（覆盖非流式正文/工具调用、跨 SSE 事件切分的正文与工具参数片段、用量及结束原因，以及上游错误回显），不干扰普通文本、流式输出和正常工具调用；宿主关闭或应用重启后立即失效，界面支持一键「清除本次 Key」。
- 保留显式本机执行授权与既有磁盘密钥互斥边界：当 `providers.json` 含有已保存密钥（明文或系统加密项）或无法安全读取时，[本机权限检查](../host/local-execution.mjs)继续拦截授权与命令执行；应用不会自动删除、解密迁移或绕过已有磁盘密钥。已授权本机执行后，[模型设置](../web/src/components/SettingsModals.tsx)自动锁定为「仅本次使用」并禁用落盘保存；未授权时同时提供「仅本次使用」与「保存到本机」切换，并在顶部[本机执行横幅](../web/src/components/LocalExecutionBanner.tsx)及设置弹窗清楚提示当前状态和下一步操作。
- 保留预置供应商与独立「自定义（OpenAI 兼容）」的列表获取、手动添加模型、更改地址二次确认及连接测试能力。确认更换 Base URL 时会同步解除旧磁盘密钥、环境变量绑定及内存临时密钥。
- 新增[合成回归脚本](../host/mock/session-key-test.mjs)覆盖：已授权本机执行下配置第三方临时密钥并完成获取列表、测试连接与命令环境隔离校验；主动清除失效；更换地址解绑；重启宿主后临时密钥与本机授权同步失效（非敏感地址与模型列表保留）；全目录文件/日志/接口响应/错误回显零泄露；既有磁盘已保存密钥继续阻止本机授权，显式清除后方可授权。
- macOS 本地通过脚本语法、前端类型检查及构建（构建仍提示主 JS 超过 500 kB）。`npm run test:stability` 共 21 组，19 组通过，0 组失败；开发用 `sandbox-smoke-test` 仅执行本机部分，`windows-vault-test` 跳过。Windows 实机系统凭据、安装器打包与真实第三方模型接口尚未在本机验证。

## 0.5.5 · 独立低权限密钥托管服务与重启免重输

- **独立低权限凭据服务与逐连接身份核验**：新增 [托管协议](../host/key-broker-protocol.mjs)、[Node 服务端引擎](../host/key-broker-service.mjs)、[客户端连接器](../host/key-broker-client.mjs) 与 [Windows 原生服务及管道核验程序](../installer/CustCtfKeyBroker.cs)。API Key 首次录入后加密保存在独立于当前登录用户的服务专属目录中，并由服务端代发限定接口（`GET .../models` 与 `POST .../chat/completions`，`redirect: 'error'`，生产默认强制 HTTPS）；不提供导出、任意 URL 转发或命令执行接口，也不会把可复用凭据写入用户可读写文件、命令行、日志、环境变量、会话快照或前端存储。
- **双向默认拒绝（Fail-Closed）与零明文降级**：客户端绝不信任管道自报的 `isolationVerified`，每次发送密钥或请求前均在**同一个已连接管道句柄**上独立核实服务端身份（Windows 下调用 `GetNamedPipeServerProcessId` 核对服务控制管理器中 `NT SERVICE\CustCtfKeyBroker` 的实时运行 PID、服务账户与只读安装目录 ACL；校验缺失或不匹配时在写出任何字节前立即断开）。服务端使用 `PIPE_REJECT_REMOTE_CLIENTS` 拒绝远端访问，核实客户端真实登录用户 SID、受保护路径下客户端程序路径与 SHA-256 哈希及启动环境（拦截 `ELECTRON_RUN_AS_NODE` / `--inspect` 等注入标志）；主密钥必须经服务账户密钥保护器（Windows DPAPI）封装为 `master.key.dpapi` / `master.key.sealed`，严禁降级为明文 `master.key`。
- **防泄露与防滥用能力边界**：
  - **防泄露（硬隔离边界）**：密钥在首次录入后永不返回给界面、主程序、Agent 或解题子进程，且服务端在跨进程返回流式/非流式响应前先对实际密钥做精确脱敏；同登录用户进程无法读取密钥明文，修改本地 `providers.json` 地址也会被服务端绑定地址校验（`409 broker_url_mismatch`）直接拦截，无法改投泄露。
  - **防滥用（受控配额边界）**：本机执行模式下解题进程与桌面客户端共享同一交互用户会话；服务端通过调用方程序完整性核验、固定供应商与已确认 HTTPS 地址、单次 `max_tokens` 上限、并发与每分钟速率限制及跨客户端重启持久化的 24 小时调用次数/Token 配额上限阻止无限盗刷，但同用户会话内的恶意进程理论上仍可能在配额上限内触发原绑定地址的对话消耗，建议同时在模型供应商后台设置 Key 额度上限。
- **新旧界面区分与既有安全边界保留**：[新版模型设置](../web/src/components/SettingsModals.tsx) 与 [旧版高级工作台](../host/ui/standalone.js) 均清晰区分「服务托管」「仅本次使用」和「保存到本机（旧版磁盘）」，保留临时模式、清除与撤销、离线本地解绑提示、模型获取、连接测试与每次启动的本机执行明确授权；同步更新 [`/host/overview`](../host/app-api.mjs) 的 `model.configured` 实时托管状态判断。旧 `providers.json` 含 `apiKey` 或 `sealedKey` 时继续阻止本机授权，不自动删除或静默迁移旧密钥；服务不可用或隔离未验证时保持安全默认并拒绝托管调用，绝不退回明文或环境变量密钥。
- **安装/升级/卸载权限提示与 CI 配置**：[Windows 安装器](../installer/VanguardInstaller.cs) 默认保持无需管理员权限的普通用户安装（不注册系统服务）；仅当用户显式勾选独立密钥托管服务或传入 `/INSTALLBROKER` 时明确说明管理员权限（UAC）用途，将应用与服务部署到非管理员只读的 `Program Files\CUSTCTF`，注册低权限虚拟账户 `NT SERVICE\CustCtfKeyBroker` 并锁定 `%ProgramData%\CUSTCTF\KeyBroker` 专属 ACL，同时支持服务升级与 `/UNINSTALL`（含 `/PURGEBROKERDATA`）清理。[Windows 工作流](../.github/workflows/windows-installer.yml) 仅构建与合成测试安装包并上传构建产物，不发布 Release，并包含独立服务安装、重启、凭据持久化、跨客户端拒绝、清除与卸载的临时 CI 合成验收脚本 [windows-broker-ci-e2e.mjs](../host/mock/windows-broker-ci-e2e.mjs)。
- **本轮 macOS 验证与 Windows 未验证项说明**：macOS 本地通过所有脚本语法检查、前端类型检查、前端构建及 [key-broker-test](../host/mock/key-broker-test.mjs) 与全套 `npm run test:stability`（共 22 组：20 组通过，0 组失败，`sandbox-smoke-test` 部分执行，`windows-vault-test` 跳过）。**以下 Windows 专属项目无法在 macOS 验证，本地未标记为通过**，需在临时 Windows CI（`windows-installer.yml`）或 Windows 测试机验收：`csc.exe` 编译 `CustCtfKeyBroker.exe` 与 `CUST-CTF-Setup-0.5.5.exe`、`NT SERVICE\CustCtfKeyBroker` 虚拟服务账户注册与重启、`GetNamedPipeServerProcessId` / `PIPE_REJECT_REMOTE_CLIENTS` 原生命名管道双向核验、`Program Files` 与 `ProgramData` NTFS DACL 实机权限、服务账户 DPAPI 跨重启解封及 Windows 卸载清理。
