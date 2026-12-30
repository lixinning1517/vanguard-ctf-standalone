# 第三方项目署名与许可声明（NOTICE）

本项目（**VANGUARD CTF for DeepSeek Harness**）在开发过程中基于或参考了下列开源项目，特此完整保留署名与原许可协议。

---

## 1. CarpSec/awesome_dshCTF（主二开上游）

- **项目名称**：awesome_dshCTF
- **原作者**：CarpSec
- **项目仓库**：<https://github.com/CarpSec/awesome_dshCTF/>
- **许可协议**：MIT License（Copyright © 2026 CarpSec）

### 二次开发说明

本项目 `dsh-ctf/`（`@local/dsh-ctf`）基于 `CarpSec/awesome_dshCTF` 深度二次开发，保留原项目 MIT 版权声明，并在其上扩展了：

- AES-256-GCM 加密凭据托管库、内存态 `adapter.auth` 与解题会话 `tools.guard()` 硬边界隔离；
- 6 层防环境争抢调度、按方向配额上限、只读一键同步平台在线容器与动态容器槽轮转；
- 完整题目增删改（编辑标题/方向/描述/附件、冻结隔离、安全删除与 DSH `0.4.0` `deleteSession`）；
- 零依赖 Rust 原生加速核心（`dsh-ctf-core.exe`）与 SSE 事件驱动 `+ 46B ?rev=` 增量同步；
- DSH 模型直读调控中心（真实测活、思考推理等级、429 冷却解析、自动备用切换与一键续跑）；
- 24 类网盘识别、WSL-Kali 与 Linux/Windows 双模 SSH/SFTP 算力联动；
- DeepSeek Harness **`0.4.0-rc.1`** 原生适配（兼顾 `0.3.0-rc.2 ~ 0.3.0-rc.4`）。

---

## 2. 无限N代（dsh-infinite-gen-n）

- **项目名称**：无限N代（dsh-infinite-gen-n）
- **原作者**：Minglink（无限一代至四代原作者）
- **项目仓库**：<https://github.com/Minglink/dsh-infinite-gen-n>
- **AI 技术交流论坛**：<https://openorigin.link/>
- **许可**：无限N代（dsh-infinite-gen-n）非商业开源公益许可协议（全文见下）

### 本项目借鉴了什么

仅借鉴其「**专家编队**（角色化 playbook 交给 subagent 分兵）」这一架构思想，并据此独立重写了 `dsh-guosai-preset/skills/guosai-2026/references/specialist-roster.md`（CTF 五域角色 + 任务包模板）。未复制原文 prompt，亦未采用其反拒绝、伪造输出、宿主补丁清洗等机制。

### 原许可协议全文

```text
无限N代（dsh-infinite-gen-n）非商业开源公益许可协议

版权所有 © 2026 Minglink（无限一代至四代原作者）

第一条 · 授权范围

1. 本软件及其源代码以开源公益形式发布，仅供研究、学习与个人非商业使用。
2. 任何个人均可自由使用、复制、修改本软件，并可参与社区交流：
   破甲技术交流论坛：https://openorigin.link/
   项目仓库：https://github.com/Minglink/dsh-infinite-gen-n

第二条 · 非商业限制

1. 本软件仅供非商业使用。未经作者书面授权，禁止将本软件或其衍生作品
   用于任何商业用途，包括但不限于：销售、订阅收费、捆绑销售、
   付费课程教学、商业服务、白标产品等。
2. 个人学习、研究、内部工具使用不属于商业使用。

第三条 · 附加条款

1. 强制署名要求：任何个人或组织在参考、借鉴、移植、二次开发、分发或引用本软件（含提示词设计、机制架构、补丁逻辑、脚本与文档）时，必须完整保留本许可协议与原作者署名，并在其项目主页（README）、代码注释及软件界面（如「关于」页）中显著标明出处：
   项目名称：无限N代（dsh-infinite-gen-n）
   原作者：Minglink（无限一代至四代原作者）
   项目仓库：https://github.com/Minglink/dsh-infinite-gen-n
   AI技术交流论坛：https://openorigin.link/
2. 不提供任何形式的担保：本软件按"现状"提供，作者不对使用本软件
   造成的任何损失或损害承担责任。
3. 合规使用：使用者应遵守所在地区的法律法规及相关平台的服务条款。
   本项目仅面向授权的安全研究与合规测试场景。

第四条 · 商业授权

如有商业使用需求（商业发行、企业部署、课程培训等），
请通过项目仓库 Issues 与作者联系获取商业授权：
https://github.com/Minglink/dsh-infinite-gen-n/issues

第五条

本许可协议的任何修改、解释权归原作者所有。
```

---

## 3. CTF 技能方法论参考

- **[ljagiello/ctf-skills](https://github.com/ljagiello/ctf-skills)** — Web / Pwn / Reverse / Crypto / Forensics / OSINT 等领域技能分类与方法论参考。
- **[ookini-kawaii/ctf-skills](https://github.com/ookini-kawaii/ctf-skills)** — 七大安全领域 AI 驱动 CTF 与渗透工作流参考。

以上参考均已按本项目工具链与单模型全程锁定规范独立改写整合。
