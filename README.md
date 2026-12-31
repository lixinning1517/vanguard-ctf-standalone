<div align="center">

# VANGUARD CTF for DeepSeek Harness (DSH)

**全赛制通用 CTF 极速解题 Agent 预设 + 全自动竞赛工作台插件**

简体中文 | [English](README.en.md)

[![Standalone](https://img.shields.io/badge/standalone-0.4.0-2563eb)](docs/UI_V2.md)
[![Release](https://img.shields.io/badge/release-v2026.29.0-2563eb)](#版本与更新)
[![Plugin](https://img.shields.io/badge/dsh--ctf-1.10.0--vanguard-0ea5e9)](#二次开发声明)
[![DSH Compatibility](https://img.shields.io/badge/DSH-0.4.0--rc.1%20%7C%200.3.0--rc.2%2B-10b981)](docs/DSH_COMPATIBILITY.md)
[![MCP Tools](https://img.shields.io/badge/MCP-28%20Eager%20Tools-8b5cf6)](docs/ARCHITECTURE.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b)](LICENSE)
[![Based on CarpSec/awesome_dshCTF](https://img.shields.io/badge/based%20on-CarpSec%2Fawesome__dshCTF-111827)](https://github.com/CarpSec/awesome_dshCTF/)
[![CI](https://img.shields.io/badge/CI-smoke%20%2B%20plugin%20tests-22c55e)](.github/workflows/ci.yml)

</div>

> [!NOTE]
> **独立桌面应用 Vanguard CTF Standalone 0.4.0**
>
> 本分支正在开发 [v0.4.1 安全修复](docs/V0.4.1_SECURITY_REVIEW.md)。显式指定的沙盒不可用时阻止执行。本地运行需要单独授权，仍可访问当前用户的文件。浏览器请使用本次启动打印的完整链接。
>
> 本仓库当前同时是独立的 Windows 桌面应用源码：Electron 外壳 + 自带 Agent 运行时与内嵌 Python，不依赖 DSH。0.2.0 新增现代化三栏工作台、多工作空间隔离、本地附件导入/批量建题、独立题目会话、SSE 实时时间线、文件预览、进展/题解/用量面板、深浅主题；0.2.1 移除解题 Agent 的默认每轮步数上限；0.3.0 增加工具使用增强（MCP 相对路径解析与错误引导、Router 名称/技能对齐、启动环境实况探针、生产级解题提示词、0 步自动预分诊、停滞唤醒），并加入可选的 Linux 执行沙盒（Docker 或 WSL2+bwrap，本地执行平滑回退）；0.3.1 修复 WSL2 沙盒的 `/work` 属主和 `/run`、`/home/ctf` 隔离，补齐 `cmake`，并增加单题沙盒回收、离线静态题的 `web_fetch` 禁用与搜索引擎硬拦截、以及自动解包后的路由和首步载荷提示刷新；0.4.0 将沙盒镜像改为多阶段瘦身构建，离线内置 `runtime/vanguard-rootfs.tar.gz`，首次启动自动静默导入 WSL2，实现免 Docker 开箱即用，并新增 WSL2 内核检测/一键启用入口、`/app/sandbox/*` 接口与 GitHub Actions 云端真实隔离构建。
>
> 新界面说明与验收见 **[docs/UI_V2.md](docs/UI_V2.md)**，独立宿主运行/打包/旧数据迁移见 **[host/README.md](host/README.md)**，沙盒构建与安全边界见 **[sandbox/README.md](sandbox/README.md)**，工具使用审计复核见 **[docs/TOOL_USAGE_AUDIT.md](docs/TOOL_USAGE_AUDIT.md)**。
>
> 下文主要描述被本应用保留为「高级工作台」与核心引擎的 `dsh-ctf/` 插件及 `dsh-guosai-preset/` 解题预设；其中高级功能在桌面版 `/legacy` 中继续可用。

> [!IMPORTANT]
> **二次开发声明（Derived From）**  
> 本仓库中的工作台插件 **`dsh-ctf/`**（`@local/dsh-ctf`）基于 **[CarpSec/awesome_dshCTF](https://github.com/CarpSec/awesome_dshCTF/)**（MIT License，Copyright © 2026 CarpSec）**深度二次开发**而来。我们在保留原项目轻量 DSH CTF 模式理念与 MIT 许可声明的基础上，新增了 AES-256-GCM 凭据托管库、6 层防环境争抢调度、按方向配额、只读在线环境同步、Rust 原生加速内核、SSE 事件驱动、DSH 模型直读调控与测活容灾、WSL/SSH 双模算力联动、24 类网盘识别，以及配套的 **`dsh-guosai-preset/`** 解题 Agent 本体。完整第三方署名与许可协议请参见 **[NOTICE.md](NOTICE.md)**。

> [!TIP]
> **DSH 版本适配说明**  
> - **推荐 / 实测**：**DeepSeek Harness (DSH) `0.4.0-rc.1`**（原生支持 `promoteOnTimeout` 自动转后台、`/goal` 长程续跑、`tool-document` 按需渲染、`compaction-basic` 0.4.0 检查点引用、`workspaceRegistry.deleteSession`、Environment-v3 `resolveByPath`/`mainDirectory`、`workspace/session-stop`）。  
> - **向下兼容**：**DSH `0.3.0-rc.2` ~ `0.3.0-rc.4`**（`engines.dsh: "^0.3.0-rc.2 || ^0.4.0-rc.1"`，自动回退 `Workspace.path` 与 `archiveSession`）。  
> - **不支持**：`< 0.3.0-rc.2`。详见 **[docs/DSH_COMPATIBILITY.md](docs/DSH_COMPATIBILITY.md)**。

---

## 近期实战战绩与实拍截图

以下数据与截图均来自 **第二十届全国大学生信息安全竞赛（创新实践能力赛）暨第四届“长城杯”网数智安全大赛（防护赛）初赛** 单日实战运行记录（未对解题率做任何美化或删减）：

| 指标 | 实测结果 | 备注 |
| :--- | :--- | :--- |
| **总解题进度** | **34 / 45（75.6%）** | 单模型全程锁定实战跑分 |
| **Crypto** | **3 / 3（100% AK）** | 全清 |
| **Reverse** | **7 / 8（87.5%）** | 含高分硬题突破 |
| **PWN** | **12 / 14（85.7%）** | 覆盖栈/堆/沙箱/浏览器与虚拟化等题型 |
| **AI 安全** | **4 / 6（66.7%）** | 模型取证/对抗/黑盒分析 |
| **Web** | **8 / 13（61.5%）** | 多阶段利用链与组件审计 |
| **Misc** | **0 / 1** | 赛后 `v2026.29.0` 已针对性补齐 Sysmon IR / 帧协议 / Gilbert / 音频增强与 ASR / ZIP&PCAPNG 注释分诊 |
| **API 请求次数** | **30,893 次** | 08:00–17:00 持续高并发实战 |
| **总 Token 消耗** | **9,482,610,608（≈9.48B）** | 界面实测 KV 缓存命中率高达 **99.6%**（270 tok/s，单主控会话 120 轮 990 步） |
| **当日 API 费用** | **¥451.07 CNY** | 折合平均约 **¥13.27 / 题** |

### 1. 赛场榜单实拍（34 / 45）

![第二十届全国大学生信息安全竞赛暨第四届长城杯初赛解题实拍 34/45](docs/images/ciscn2026-scoreboard-34of45.jpg)

### 2. 当日 API 调用与 Token 消耗统计（¥451.07 · 30,893 次 · 9.48B Tokens）

![当日 API 调用次数、Token 消耗与费用统计图](docs/images/api-usage-9.48b-tokens.png)

### 3. DSH CTF 工作台运行实拍（Agent0 平台主控 · 防争抢模式 · Rust 原生内核 · 29 份 WP 索引）

![VANGUARD DSH CTF 工作台实际运行界面（设置中心、防抢容器模式、WP 索引与目录树）](docs/images/workbench-live-ui.jpg)

### 4. DSH 模型调控与容灾中心（直读 11 供应商 / 25 模型 · 思考等级 · 一键迁移与备用容灾）

![DSH 模型调控与容灾中心实际界面](docs/images/model-control-center.png)

### 5. 算力联动中心（动态性能调控 · WSL-Kali · 远程 Linux / Windows SSH/WinRM 节点）

![算力联动中心实际界面（动态性能调控、WSL-Kali 与远程服务器）](docs/images/compute-linkage-center.png)

### 6. 平台账号加密托管库（AES-256-GCM · 永不回显明文 · 解题会话物理隔离）

![平台账号加密托管库（AES-256-GCM）实际界面](docs/images/credential-vault-aes256.png)

> **关于截图脱敏**：所有截图仅用于展示真实解题进度与插件交互状态，不含 API Key、Cookie、账号密码或明文 Flag，本地路径与无关背景信息已作打码/裁剪处理。

---

## 与上游 `CarpSec/awesome_dshCTF` 的核心差异

| 维度 | 上游 `CarpSec/awesome_dshCTF` | 本项目 `VANGUARD CTF (v2026.29.0)` |
| :--- | :--- | :--- |
| **交付形态** | 单插件（CTF 模式工作台） | **双包一体**：`@local/dsh-guosai-preset`（解题本体）+ `@local/dsh-ctf`（工作台插件） |
| **DSH 版本适配** | 早期 DSH 版本 | **DSH `0.4.0-rc.1` 原生适配 + 兼容 `0.3.0-rc.2+`** |
| **解题核心与工具** | 依赖会话自带能力 | **18 份按需参考 + 42 子命令 `ctfkit` + 32 子命令 `lattice_math` + 28 eager MCP 工具** |
| **平台凭据安全** | 常规存储 | **AES-256-GCM 加密库 + 内存态 `adapter.auth` + 解题会话 `tools.guard()` 硬边界拦截** |
| **并发与防争抢** | 基础队列 | **不限并发一题一 Agent + 6 层防环境争抢 + 按方向配额 + 只读一键同步平台在线环境** |
| **前端与性能** | 标准 JS 轮询 | **零依赖 Rust 原生内核（`dsh-ctf-core.exe`）+ SSE 事件驱动 + `46B` `?rev=` 短路心跳 + 零 `window.confirm`** |
| **模型调度与容灾** | 跟随宿主 | **直读 DSH 模型目录、真实测活 Probe、思考等级调控、429 冷却解析、自动备用切换与一键续跑** |
| **算力与网盘联动** | 单机 | **WSL-Kali + Linux/Windows 双模 SSH/SFTP 算力联动 + 24 类网盘自动识别归档** |
| **题目管理** | 创建与查看 | **完整增删改（标题/方向/描述重写/附件增删/冻结隔离/安全删除与会话清理）** |
| **赛后沉淀** | 题解导出 | **Markdown / Word（`.docx` 模板）/ PDF 一键总题解导出与侧栏 WP 索引** |

---

## DSH 版本适配矩阵

| DSH 版本 | 状态 | 说明 |
| :--- | :---: | :--- |
| **`0.4.0-rc.1`** | ✅ **推荐 / 实测** | 完整适配 Environment-v3、`deleteSession`、`workspace/session-stop`、`sessionController.rename`、`promoteOnTimeout`、`wakeup`、`/goal`、`tool-document`、`compaction-basic` 0.4.0 |
| **`0.3.0-rc.2 ~ 0.3.0-rc.4`** | ✅ **向下兼容** | `engines.dsh` 已放行，插件自动回退 `Workspace.path` / `archiveSession`；若在 `0.3.x` 使用 preset，参见 [docs/DSH_COMPATIBILITY.md](docs/DSH_COMPATIBILITY.md) |
| **`< 0.3.0-rc.2`** | ❌ 不支持 | 缺少必要 Host 服务与预设插件契约 |

---

## 系统架构

```mermaid
flowchart LR
  User["选手 / 裁判"] --> UI["DSH CTF 工作台 UI (client.js)"]
  UI -->|"SSE + ?rev= 心跳"| Host["@local/dsh-ctf Host (index.js / controller.js)"]
  Host --> Core["Rust 原生加速核心 (dsh-ctf-core.exe / JS 回落)"]
  Host --> Vault["AES-256-GCM 凭据库 & 内存态 Auth"]
  Host --> Agent0["Agent0 平台主控 (拉题/下载/同步/提交)"]
  Host --> Solvers["一题一独立 Agent (不限并发, guosai2026 预设)"]
  Solvers -->|"tools.guard() 隔离平台密钥/API"| MCP["vanguard_ctf MCP (28 Eager Tools)"]
  MCP --> Local["本机工具链 (ctfkit 42 + lattice_math 32 + misckit)"]
  MCP --> Compute["WSL-Kali / Linux & Windows SSH/SFTP"]
```

更深入的模块边界、防争抢状态机与 MCP 工具说明见 **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**。

### 核心特性一览
- **全赛制 13 大方向覆盖**：`Web` / `Pwn` / `Re` / `Crypto` / `Misc` / `Forensics` / `AI` / `Mobile` / `OSINT` / `Blockchain` / `Hardware` / `Cloud` / `AWDP`。
- **单模型全程锁定**：预设显式设置 `modelSelection: false`、`modelDiscovery: false`，默认全程使用你在 DSH 里选定的同一模型（不强制切模）。
- **深度 MISC 强化（v2026.29.0）**：`triage` 深度解析 ZIP 注释 / PCAPNG 选项注释 / Sysmon JSONL；`misckit` 新增 Gilbert 任意矩形像素解混淆、音频带通降噪增强与 ASR、重复二进制 C2 帧探测、`sysmon_ir` 噪声过滤与 DNS Base32 重组。
- **6 层防环境争抢调度**：运行态 `adapter.auth` 仅驻内存、解题会话 `tools.guard()` 硬拦截平台 API 与密钥路径、`仅同步(防抢)` / `自动` / `手动` 三档容器模式、按方向配额上限、冷却退避重试与只读一键同步平台在线容器。
- **动态资源调控**：支持 `auto` / `eco` / `balanced` / `turbo` 本机内存压力感知调度，自动缩放并发线程并在高压力下回收闲置 Worker。

---

## 30 秒快速安装

### 环境要求
- **DeepSeek Harness (DSH) `0.4.0-rc.1`**（推荐）或 `0.3.0-rc.2 ~ 0.3.0-rc.4`（至少打开过一次以生成 `DSH_HOME`）
- **Python 3.10+**（Windows 安装时勾选 `Add Python to PATH`）
- 可选：`WSL-Kali`、`rustc`（仅非 Windows 平台需要自行编译 Rust 内核）、`Chrome / Edge`（用于 PDF 导出）、`IDA Pro` / `JADX`

### Windows 一键安装（推荐）
1. 下载或克隆本仓库到任意无特殊字符目录。
2. 双击 **`一键安装.bat`**（自动检测 `DSH_HOME` 与 Python，自动渲染本机 `cordis.patch.yml` 并执行自检）。
   - 或在 PowerShell 中执行：
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -SetDefault
     ```

### macOS / Linux / 自定义路径
```bash
python3 -X utf8 install.py --dsh-home ~/.dsh --profile desktop --set-default
```
> 追加 `--install-deps` 可一并安装 `requirements.txt` 中的可选增强库（密码学、图像处理、Word 导出、SSH 等）。

### 安装后 3 步开打
1. **彻底退出并重启 DSH Desktop**（系统托盘也要退出；若升级后插件列表显示已禁用，重新启用 `@local/dsh-ctf` 即可）。
2. 在 DSH「设置 → 模型」中配置你自己的模型供应商与 API Key。
3. 新建会话选择 **`VANGUARD · 全赛制 CTF 通用版（DSH 原生）`**，点击左下角 **`⚑ CTF 模式`**，选择空白比赛根目录即可开始。

完整图文配置、环境变量与 FAQ 请见 **[docs/INSTALL_AND_USAGE.md](docs/INSTALL_AND_USAGE.md)**。

---

## 目录结构

```text
vanguard-ctf-dsh/
├── dsh-guosai-preset/          # Agent 解题本体（@local/dsh-guosai-preset）
│   ├── build.py                # 可移植配置渲染与 round-trip 校验
│   ├── persona.template.md     # 薄常驻人设模板（渲染后 <4,200 字符）
│   ├── cordis.patch.template.yml
│   ├── skills/                 # guosai-2026（含 18 份参考卡）+ ctf-mobile
│   └── tools/                  # ctfkit / lattice_math / misckit / reconkit / remote_exec / vanguard_mcp 等
├── dsh-ctf/                    # CTF 工作台插件（@local/dsh-ctf，基于 CarpSec/awesome_dshCTF 二开）
│   ├── index.js                # Host 服务与 HTTP/SSE API
│   ├── client.js               # DSH 原生 UI 与零 confirm 交互
│   ├── lib/                    # vault / controller / model_control / platform_adapter / baidupan / compute 等
│   ├── bin/dsh-ctf-core.exe    # 零依赖 Rust 原生加速核心（Windows，204 KB）
│   ├── native/dsh_ctf_core.rs  # Rust 核心源码（跨平台可重编，缺省自动回落 JS）
│   └── scripts/export_docx.py  # Word/PDF 总题解导出脚本
├── docs/
│   ├── images/                 # 实战榜单、API 消耗与工作台实拍截图
│   ├── DSH_COMPATIBILITY.md    # DSH 0.4.0-rc.1 与 0.3.x 适配详解
│   ├── ARCHITECTURE.md         # 系统架构与安全边界
│   └── INSTALL_AND_USAGE.md    # 完整安装与实战使用手册
├── tests/
│   ├── smoke_oss.py            # 隐私/密钥/链接/MCP 28 工具/语法全量 CI 门禁
│   └── test_ctf_plugin.mjs     # 工作台插件端到端与 DSH 0.4.0 兼容单测
├── .github/                    # GitHub Actions CI 与 Issue/PR 模板
├── install.py / install.ps1 / 一键安装.bat / uninstall.py
├── NOTICE.md                   # 第三方项目署名与许可协议全文
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── LICENSE                     # MIT License（保留 CarpSec 版权声明）
```

---

## 本地自检与开发

```bash
# 1) 开源仓库静态/隐私/MCP 28 工具/链接全量自检
python3 -X utf8 tests/smoke_oss.py

# 2) @local/dsh-ctf 插件集成与 DSH 0.4.0 兼容性测试
node tests/test_ctf_plugin.mjs
```

如需参与贡献、反馈问题或提交安全漏洞，请分别阅读 [CONTRIBUTING.md](CONTRIBUTING.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 与 [SECURITY.md](SECURITY.md)。

---

## 合规与免责声明

本项目**仅用于授权的 CTF 竞赛、安全研究、教学演练与合法防御测试**。使用者必须严格遵守所在国家/地区法律法规及目标比赛平台规则；严禁用于未经授权的渗透、攻击或数据窃取。作者及贡献者不对任何滥用行为承担责任。

---

## 致谢与开源协议

- **主上游项目**：**[CarpSec/awesome_dshCTF](https://github.com/CarpSec/awesome_dshCTF/)**（MIT License）—— 本项目 `dsh-ctf/` 的二开基础。
- **架构灵感与参考**：
  - **[Minglink/dsh-infinite-gen-n](https://github.com/Minglink/dsh-infinite-gen-n)**（非商业开源公益许可协议，仅借鉴角色化分兵思路并独立重写，完整许可文本见 [NOTICE.md](NOTICE.md)）。
  - **[ljagiello/ctf-skills](https://github.com/ljagiello/ctf-skills)** 与 **[ookini-kawaii/ctf-skills](https://github.com/ookini-kawaii/ctf-skills)**（方法论参考）。
- **本仓库协议**：[MIT License](LICENSE)（Copyright © 2026 CarpSec & VANGUARD-CTF Contributors；其中 `NOTICE.md` 列明的第三方参考协议按原条款适用）。
