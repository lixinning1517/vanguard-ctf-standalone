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

本轮 macOS 验证通过类型检查、构建和脚本语法检查。首次全套测试中，快速填写新地址时未出现预期的密钥提醒。已等配置读取完成再开放编辑，加入模拟延迟测试。专项连续两次通过。全套重跑 19 组，17 组通过，0 组失败。sandbox-smoke-test 仅执行本地部分，windows-vault-test 跳过。真实第三方接口、Windows 打包版和凭据回读尚未验证。构建仍提示单个 JS 文件超过 500 kB。
