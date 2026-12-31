# 工具使用审计复核（0.2.1 实测数据）与 0.3.0/0.3.1 改进映射

本文件复核 2026-12-31 的 PolarCTF 三题实测（Vanguard CTF Standalone **0.2.1** 源码基线、运行期 `/health` 为 0.2.0 旧包，模型 `deepseek-chat` → 实际 `deepseek-flash`，三题均本地解出，未提交平台）。原始数据来自：

- `RUN-REPORT-2026-12-31.json` / `.md`
- `tool-calls-2026-12-31.csv`
- 三题会话的 `usage` 与 `toolCalls` 记录

> 这是 **0.2.1 历史运行** 的审计复核。0.3.0 的改进已在本地自动化中验证，**尚未完成 0.3.0 的真实 DeepSeek 复测**，也尚未在装有 Docker/WSL2 后端的机器上完成真实沙盒隔离验收。

## 1. 核心问题的明确答案

210 次模型调用中，**15 次（7.14%）真正发起了 Vanguard 独有工具的调用**；其中 **9 次（4.29%）执行成功**。按“是否产生实质贡献”的人工判断，为 **6~7 次（2.86%~3.33%）**：

| 口径 | 次数 / 210 次模型调用 | 说明 |
| --- | ---: | --- |
| 发起 Vanguard 独有工具调用 | **15（7.14%）** | `vanguard_ctf_*` MCP 12 次 + `ctf_report_flag` 3 次；`skill` 0 次 |
| Vanguard 独有工具调用成功 | **9（4.29%）** | MCP 6 次成功 + `ctf_report_flag` 3 次成功；MCP 6 次失败 |
| 刚性实质有效（审计判断） | **6（2.86%）** | `ctf_report_flag`×3（交付闭环）+ `unpack_archive`×2 + `bin_analyze`×1 |
| 含边缘排除（审计判断） | **6~7（2.86%~3.33%）** | 另加 `misc_text_decode`×1（排除隐写，但高分候选有误导） |
| 不含 `ctf_report_flag` 的分析类专武 | **12 次尝试（5.71%）/ 6 次成功（2.86%）/ 3~4 次实质有效** | 分析类刚性有效：`unpack_archive`×2 + `bin_analyze`×1；另 1 次边缘 |

来源：204 条工具调用逐条统计；模型调用 = 189 次通用工具步骤（90.00%）+ 15 次 Vanguard 专用工具步骤（7.14%）+ 6 次纯文本结轮（2.86%），合计 210。每个工具步骤均只有 1 次工具调用。

## 2. 分工具统计

| 类别 | 暴露种数 | 实际用到种数 | 调用次数 | 占 204 次工具调用 | 占 210 次模型调用 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 通用工具 | 5 | 3 | 189 | 92.65% | 90.00% |
| ↳ `bash` | 1 | 1 | 156 | 76.47% | 74.29% |
| ↳ `write_file` | 1 | 1 | 28 | 13.73% | 13.33% |
| ↳ `web_fetch` | 1 | 1 | 5 | 2.45% | 2.38% |
| ↳ `read_file` / `list_dir` | 2 | 0 | 0 | 0% | 0% |
| Vanguard 专用工具 | 32 | **8** | 15 | 7.35% | 7.14% |
| ↳ MCP `vanguard_ctf_*` | 28 | **7** | 12 | 5.88% | 5.71% |
| ↳ 控制器 `ctf_report_flag` | 3 中的 1 | 1 | 3 | 1.47% | 1.43% |
| ↳ `skill` | 1 | 0 | 0 | 0% | 0% |
| 合计 | 37 | **11（29.73%）** | 204 | 100% | 97.14%（余 2.86% 为纯文本） |

MCP 工具逐项：`unpack_archive`×3、`wsl_safe_run`×3、`misc_pcap_analyze`×2、`bin_analyze`×1、`misc_text_decode`×1、`doctor_arsenal`×1、`remote_server_ops`×1。**未调用的 MCP 工具为 21 / 28（75.00%）**。`bash` 参数中没有直接调用 `ctfkit.py` / `lattice_math.py` / `misckit.py` / `kbkit.py` / `reconkit.py` 的命令（0 次）。

## 3. 对外部审计的修正

外部审计报告（0.2.1 版本）在 §2.2 表中把“实际触发的 MCP 工具”写为 6 种、把全部实际使用工具写为 10 种（27.03%）；其 §3.1 脚注已改口为 7 种 MCP 工具，但表格与总数未同步。根据原始 JSON 逐条核对：

- 实际使用 MCP 工具 **7 / 28（25.00%）**，调用 12 次；未使用 **21 种**（不是 22 种）。
- 实际使用 Vanguard 专用工具 **8 / 32**（7 个 MCP + `ctf_report_flag`）。
- 实际使用全部工具 **11 / 37（29.73%）**（另 3 个通用工具：`bash`、`write_file`、`web_fetch`）。
- 原审计中的 210 次模型调用、204 次工具调用、27 条工具级错误、177 条成功、6 次纯文本结轮，以及 15 次专用调用、9 次成功的统计与原始数据一致。
- 15 次专用调用中 MCP 为 12 次：6 成功 / 6 失败（成功率 50.00%）；控制器 `ctf_report_flag` 3 次全部成功。

## 4. Skill 与知识库

- `skill` 工具 **0 次**；`SKILL.md` 或参考卡的直接文件读取 **0 次**；`bash` 绕过 `skill` 读取技能目录 **0 次**。
- `kb_lookup`/CVE/PoC/Nuclei/知识库检索 **0 次**；`doctor_arsenal(view="arsenal")` **1 次**，返回可用 0 / 共 77（外部工具未配置）。
- 宿主确实在系统提示中注入了 `guosai-2026`（18 份参考卡）与 `ctf-mobile`，但 Agent 没有读取。

## 5. 成功率与异常率

| 分组 | 调用 | 成功 | 错误 | 成功率 | 异常率 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全部工具 | 204 | 177 | 27 | 86.76% | 13.24% |
| 通用工具 | 189 | 168 | 21 | 88.89% | 11.11% |
| Vanguard 专用工具 | 15 | 9 | 6 | 60.00% | 40.00% |
| ↳ MCP | 12 | 6 | 6 | 50.00% | 50.00% |
| ↳ `ctf_report_flag` | 3 | 3 | 0 | 100.00% | 0% |

27 条错误全部是工具级错误，模型级错误 0 条、宿主 stderr 0 字节；三题均在后续步骤恢复并解出。外部审计把这些错误按工程根因重新归类（宿主/运行时缺陷 14、环境探测 2、模型脚本试错/网络 11）；该归类属于分析判断，不是原始字段。0.2.1 的原始 error 分类为脚本运行异常、PowerShell 非零退出、WSL、路径、Python 语法和网络抓取等。

## 6. 0.3.0 的针对性改进

对应外部审计与《改进框架》的四项 P0 和 P1：

| 问题 | 0.3.0 改动 |
| --- | --- |
| MCP 子进程 cwd 不匹配导致相对路径失败 | `host/paths.mjs` 在 Agent 转发 `vanguard_ctf_*` 前将本地路径参数解析为题目目录内绝对路径；沙盒模式下再改写为 `/work/...` |
| 相对路径/缺库/WSL 失败后直接弃用专武 | MCP 错误回执追加缺库与 WSL 不可用提示；错误不会移除其他专武的可用性 |
| 模型不知道环境真实能力 | 启动环境探针实测 WSL、远端节点、武器库、Python 依赖并注入 `/health` 和系统提示；不可用能力不再被当作可用能力描述 |
| Router 幽灵工具名和外部技能名 | Router 输出统一的 `vanguard_ctf_*` 名称与 `guosai-2026` / `ctf-mobile`；提示词给出精确的参数示例和参考卡调用 |
| 模型一开局全手写 | 独立解题系统提示要求“专武定型 → 手写收口 → 受阻读卡”；首轮题面给出首步动作、目录契约与真实工具调用 |
| 长程只刷 bash / Python | 连续 12 / 28 步通用步骤后追加停滞提醒，建议读参考卡并用 case board 排重；同一会话最多 2 次 |
| MCP 依赖不全 | 可选 Linux 沙盒镜像内置 `/opt/vanguard-venv`（dpkt/lief/unicorn/capstone/gmpy2/z3 等），沙盒内 MCP 与 bash 共享 `/work`；宿主模式继续探测并提示缺库 |
| PowerShell/CLIXML 噪声、WSL 乱码 | PowerShell 关闭进度流并清理 CLIXML；WSL 子进程输出按 UTF-16LE/UTF-8 自动解码 |
| 静态题搜索风险 | 系统与首轮提示词明确禁止搜索引擎检索本题/历届公开 WP；静态题的 Linux 沙盒 bash 断网；0.3.0 的 `web_fetch` 仍是宿主工具，由行为规则约束（0.3.1 起改为代码级禁用与搜索引擎硬拦截，见下节） |

实现入口：`host/agent.mjs`、`host/context.mjs`、`host/env-probe.mjs`、`host/paths.mjs`、`host/mcp.mjs`、`host/sandbox.mjs`、`dsh-ctf/lib/router.js`、`dsh-ctf/lib/controller.js`、`dsh-guosai-preset/persona.standalone-solver.md`。

## 7. 0.3.0 验证状态

已通过（本机，`VANGUARD_SANDBOX=local`）：

- `npm run test:tools`：Router/路径/环境探针/自动预分诊/提示词/停滞唤醒/MCP 集成（`TOOL_ENHANCEMENT_PASS`）。
- `npm run test:sandbox`：本地回退、Docker run 挂载与断网参数、WSL2+bwrap 命令组合、自定义 MCP 启动器（`SANDBOX_SMOKE_LOCAL_FALLBACK_PASS`）。
- 既有回归：`test:mcp`、`test:no-limit`、`test:workspaces`、`test:migration`、会话持久化、`typecheck:web` 与三项浏览器 E2E 均通过。

**未完成/需在具备后端的机器上验证**：

- 本机没有 Docker 镜像，也没有 WSL 分发版；`npm run test:sandbox` 的真实隔离部分明确显示 `SKIPPED`。需要 `docker build -t vanguard-ctf-sandbox:0.3 -f sandbox/Dockerfile.sandbox sandbox/` 或导入 `vanguard-ctf-box` 后再跑一遍，验证 `/work` 可见、宿主盘符不可见、沙盒 venv 依赖完整和沙盒内 MCP 调用。
- 0.3.0 尚未重新用真实 DeepSeek 跑三题；因此不能声称新版本已经达到“MCP 成功率 >95%、步数显著下降”的复测指标。0.3.0 的自动化测试仅验证逻辑与参数，不替代真实模型行为测试。

## 8. 0.3.1 边界补丁（0.3.0 审阅后）

0.3.0 审阅通过后，在构建真实沙盒镜像与 DeepSeek 真题复测之前补了 5 个边界修复：

| 问题 | 0.3.1 改动 |
| --- | --- |
| WSL2 下 `/work` 在降权到 uid 1000 后不可写 | work drvfs 挂载改为 `-o rw,uid=1000,gid=1000`；preset 保持 `-o ro` |
| 跨题可见 `/run/vg-*-work|preset`，且 `~` 不可写 | `bwrap` 先完成 preset/work 源绑定，再用 `--tmpfs /run` 隐藏 /run，并用 `--tmpfs /home/ctf` 提供 home；因 `--tmpfs` 默认 0755，`/tmp`、`/run`、`/home/ctf` 均加 `--perms 01777` |
| 工具默认写只读根文件系统；UID 降权后 HOME/USER 仍指向 root | `--setenv DSH_HOME /tmp/vanguard-home`；`--setenv HOME /home/ctf`、`USER=ctf`、`LOGNAME=ctf` |
| `keystone-engine` 等源码编译缺构建工具 | `sandbox/Dockerfile.sandbox` 的 apt 列表加入 `cmake` |
| 单题容器/MCP 与 WSL 挂载长期不回收 | 删除、暂停、冻结/归档、solved 收尾空闲后调用 `agent.dispose()` + `ctx.sandbox?.disposeChallenge(challenge.absDir)` |
| 离线静态题仍可调用 `web_fetch`，联网可搜公开 WP | solver 且离线时从 `_toolSpecs` 移除并拒绝执行；联网时在代码层拦截 Google/Bing/Baidu/DuckDuckGo/Sogou/Yandex/Yahoo 等及子域，solver 模式逐跳检查重定向 |
| 解包后路由与首步提示仍指向压缩包 | `runAutoTriage` 采集 `分析/unpack` 下前 8 个文件，刷新 `challenge.routing` 与 `agent.stallGuidance.primaryReference`，首步提示按工具类型指向匹配载荷（如 `分析/unpack/shell.exe`） |

0.3.1 新增验证（本机，`VANGUARD_SANDBOX=local`）：

- `npm run test:lifecycle`（`SANDBOX_LIFECYCLE_PASS`）：真实 MCP 自动解包后的前 8 文件采集/路由/参考卡/首步提示、按类型选择载荷与回退、搜索引擎与重定向拦截、离线 `web_fetch` 移除与拒绝、solved 收尾与暂停/冻结/归档/删除时的资源回收。
- `npm run test:sandbox`（`SANDBOX_SMOKE_LOCAL_FALLBACK_PASS`）：新增 WSL 挂载权限、`/run`、`/home/ctf`、`DSH_HOME`、绑定顺序与 Dockerfile `cmake` 断言；真实隔离检查仍为 `SKIPPED`。
- 既有回归与构建结果见 `docs/UI_V2.md` 的 0.3.1 验收记录。

仍然未完成：

- 本机没有 Docker 镜像或 `vanguard-ctf-box` 分发版，因此 0.3.1 的真实沙盒隔离（包括 WSL uid 1000 写入、`/run` 隐藏和 `DSH_HOME`）尚未实跑；仍需在有后端的机器上构建并执行 `npm run test:sandbox`。
- 0.3.1 尚未用真实 DeepSeek 复测三题；0.3.0/0.3.1 的自动化只验证逻辑、参数和脚本化模型流程，不替代真实模型行为测试。

## 9. 0.4.0 免 Docker 闭环（云端构建 → 离线 rootfs → 自动导入）

0.4.0 把 0.3.x 的“本机手建镜像”改为闭环分发：

- `sandbox/Dockerfile.sandbox` 采用 builder/runtime 多阶段构建，最终镜像清理 apt 文档、locale 与全部 `__pycache__`；默认镜像标签 `vanguard-ctf-sandbox:0.4`。runtime 还移除 Unicorn 静态库、重复 Z3 库、Z3 CLI、测试目录、wheel、GCC LTO 前端与 sanitizer 运行库；保留 pip/setuptools 和 `libc6-dev`，验证 `pip check` 与 `gcc` 编译 C 可用。为控制体积，runtime 不安装 `zbar-tools`（其 ImageMagick 依赖栈不在本次清单内）。
- `.github/workflows/sandbox-rootfs.yml` 在 `ubuntu-24.04` 上真实构建镜像，强制 `VANGUARD_SANDBOX=docker npm run test:sandbox`（缺失后端即失败，不允许 SKIPPED），再执行 Linux 真实 `bwrap + setpriv` 对等测试；随后导出 `vanguard-rootfs.tar.gz`（≤ ~250 MiB，附 SHA-256）并上传 Artifact，`v*` tag 时自动发布 GitHub Release。固定 24.04 以避免 Ubuntu 26.04 宿主 bubblewrap 的 AppArmor 限制阻断 `setpriv` 降权。
- Windows 首次启动自动把随包的 `runtime/vanguard-rootfs.tar.gz` 静默导入为 `vanguard-ctf-box`（`wsl --import ... --version 2`），成功即切换 `mode:'wsl'`；无需 Docker、管理员权限或联网。
- `detectWslKernelStatus()` 检测 WSL2 内核；未启用时前端顶部/设置页显示一键启用按钮，经 PowerShell `Start-Process wsl.exe -Verb RunAs -ArgumentList "--install --no-distribution"` 完成一次 UAC 安装，重启后自动导入。
- WSL bwrap 改用 `setpriv` 降权、`HOME=/tmp`、`DSH_HOME=/tmp/vanguard-home`、`--die-with-parent` 和正确的 `--unshare-net`（仅离线），解决 `--share-net`/无用户命名空间的 `--uid/--gid` 无效问题。
- 新增本地回归：`test:sandbox-setup`、`test:ui:sandbox`；`test:sandbox` 增加断网、C 编译、r2/7z/pip check 与 `misc_png_inspect`、`bin_analyze` 的沙盒内断言；主流程与浏览器 E2E 继续通过。
- bwrap 对等测试改为异步启动子进程，修复 HTTP 夹具与 `spawnSync` 同进程导致的在线可达误报；真实 Ubuntu 24.04 节点上 `BWRAP_PARITY_PASS`。

2026-12-30/31 UTC 在 Ubuntu 24.04 构建节点完成本地等价真实构建，并在 GitHub Actions 上完成云端真实构建：

- `pip check` 无冲突，Dockerfile 内 25 个 Python 发行包全部可导入。
- `VANGUARD_SANDBOX=docker npm run test:sandbox`：`SANDBOX_SMOKE_PASS`；`sudo node host/mock/bwrap-linux-test.mjs`：`BWRAP_PARITY_PASS`。
- 云端 run [52909880244](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/52909880244)（tag `v0.4.0`，head `dc9f020`）成功，包含 tag Release 发布步骤；Artifact `vanguard-rootfs`（ID `18307760831`）中的 `vanguard-rootfs.tar.gz`：245,252,682 字节（233.9 MiB），SHA-256 `4fcf8d32ddea6c06dad5bee112ac1e1bd8a554a4ace2f3d9eebb1104c3e2fe3a`。
- 0.4.0 安装包：469,033,472 字节（447.3 MB），SHA-256 `892ec1967c8378acb9628eb493aa467e2db7968f300e27feffeb0ad09bd56e34`；已用该 tag 云构建 rootfs 重新打包，静默安装后的 rootfs 哈希与 Artifact 匹配，Electron E2E 在 auto/local 模式均 `ELECTRON_V2_PASS`，0 控制台错误。
- 本机 Windows 实际状态为 `wsl_not_installed`、无分发版、rootfs 已识别；安装版以默认 `auto` 模式运行的 Electron E2E 通过，真实显示一键开启入口且不触发导入。

仍未完成：真实 Windows/WSL2 的 `vanguard-ctf-box` 首次导入与一键开启 UAC 流程未在 Linux 节点执行；真实 DeepSeek 三题复测需要模型凭据。
