# CUST CTF

**面向校内训练和授权竞赛的 Windows 桌面工作台。** 按比赛建立工作空间，每道题拥有独立的目录和会话。赛后打开一道题，就能找到当时的附件、对话、执行记录和题解。

[下载 Windows x64 测试包](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/53288100352/artifacts/18462205742) · [查看 v0.5.5 源码](https://github.com/lixinning1517/vanguard-ctf-standalone/tree/checkpoints/v0.5.5) · [查看 Windows 验收记录](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/53288100352)

> [!IMPORTANT]
> 默认分支 `main` 保留 v0.4.0 代码。本文介绍的 **CUST CTF v0.5.5** 位于 [`checkpoints/v0.5.5`](https://github.com/lixinning1517/vanguard-ctf-standalone/tree/checkpoints/v0.5.5)。下载源码或参与开发时，请选择这个分支。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/session-dark.png">
  <img src="docs/readme/session-light.png" alt="CUST CTF 会话页。左侧列出春季训练营的题目，中间展示时间线，右侧提示候选结果仍待确认。" width="100%">
</picture>

*图为 v0.5.5 的「消失的两分钟」演示会话。题目、日志及模型回复均为合成数据。*

## 从一道题开始

图中的两份材料记录了设备重启和校时。记录中断了多久？校时影响计算吗？用这道小题走一遍从导入到复盘的过程。

<details>
<summary>展开示例，复制成两个文本文件即可试用</summary>

`events.txt`

```text
09:00:00 开始记录，随后设备离线
09:02:00 重启结束，恢复记录
09:03:00 系统完成校时
```

`clock.txt`

```text
前两个时间戳使用同一时钟。
从开始记录到重启结束相隔多久？以秒为单位，答案格式为 flag{秒数}。
```

</details>

1. **整理题目。** 新建「春季训练营」工作空间，选择一个专用的本地目录。点「导入题目」，拖入两个文件，填写题名，手动选择 `Misc`。只想整理材料时，选「仅创建」。
2. **说明目标。** [配好模型](#安装与首次配置)后，在题目描述里写下「请按时间排列事件，说明校时是否影响结果，把计算过程写进题解」。准备好后点「创建并开始」。会话中可以继续补充材料。
3. **检查过程。** 主对话显示分析和结论。「进展」显示当前发现和下一步。想核对具体操作时，打开「执行记录」。「文件」里能查看输出，「用量」里能查看本题模型调用和 Token 消耗。
4. **复核答案。** 模型给出的 `flag{120}` 会先标为「待确认」。打开「题解」对照原始时间戳，核实后点「确认正确」。如果证据有误，点「标记不正确」让 Agent 继续检查。

工作空间按目录分别保存。任务运行时可以预览其他工作空间，切换执行前要先结束或停止当前任务。**v0.5.5 暂不支持跨工作空间同时执行。**

## 安装与首次配置

Windows x64 安装包自带桌面运行环境和 Python，无需另装 DeepSeek Harness、Docker 或 WSL。

1. 登录 GitHub，下载上方的构建产物，解压 ZIP，运行 `CUST-CTF-Setup-0.5.5.exe`。这是测试构建，GitHub Actions 预计保留到 **2027 年 2 月 1 日（UTC）**。过期后可查看 [Windows 构建记录](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/53288100352) 和[对应源码](https://github.com/lixinning1517/vanguard-ctf-standalone/tree/de740c6f7ae3831be8d4418d309140652c8e41d2)。
2. 想让 API Key 在重启后继续可用，同时保留本机执行能力，安装时勾选 **「启用独立低权限密钥托管服务」**，确认 Windows 管理员权限提示。临时试用可直接按默认选项安装。
3. 打开「模型设置」，选择 DeepSeek、智谱或「自定义（OpenAI 兼容）」。接入第三方服务时先核对 Base URL，再选择密钥模式并输入 API Key。
4. 点击「获取模型」并选择模型。若服务商不提供模型列表，可点「手动添加模型」填写模型 ID。点击「保存模型配置」，再点「测试连接」。能获取模型列表，不代表该账号有权调用每个模型。

<details>
<summary>校验安装包完整性</summary>

在解压目录里用 PowerShell 运行以下命令，将结果与下方的 SHA-256 对照。校验对象是解压后的 EXE 文件。

```powershell
Get-FileHash .\CUST-CTF-Setup-0.5.5.exe -Algorithm SHA256
```

```text
b0c5b25cd6d78c12aee611868dbe77f629a01944bf709c97bd8d70a84026ee64
```

</details>

### 选哪种密钥模式？

| 模型设置 | 重启应用后 | 能否授权本机执行 |
| --- | --- | --- |
| **服务托管** | 由 Windows 独立服务保管，免重输 | 可以，需已安装服务并通过校验 |
| **仅本次使用** | 主进程退出后失效，需要重新输入 | 可以，适合临时试用 |
| **保存到本机** | 旧版桌面配置保留密钥 | 不可以，保留旧版密钥时会阻止授权 |

**切换了模式，仍然无法授权？** 检查所有供应商是否还留有旧版已保存密钥。先确认自己能重新取得密钥，再逐项清除旧版密钥并保存，随后用选定的新模式重新录入。应用不会自动迁移旧密钥。服务不可用时，托管请求会停止。

> [!WARNING]
> **本机执行没有沙盒隔离。** 授权后的命令能以当前用户权限读写文件、访问网络。授权覆盖本次启动的所有工作空间，退出重启后需要重新确认。密钥托管只负责保管凭据和代发模型请求。请仅处理可信、获授权的材料，并遵守比赛对 AI 辅助的规定。
>
> 使用第三方模型时，题面、对话和工具输出可能发送到所选服务商。提交前请脱敏，避免在题面或对话里粘贴密钥。用量面板供复盘参考，实际费用以服务商账单为准。

## 从源码运行

以下命令使用 v0.5.5 分支。开发环境可使用 Node.js 22 LTS、npm 和 Python 3。源码启动不会安装 Windows 密钥托管服务。

```bash
git clone --branch checkpoints/v0.5.5 --single-branch https://github.com/lixinning1517/vanguard-ctf-standalone.git
cd vanguard-ctf-standalone
npm ci
node node_modules/electron/install.js
npm run build:web
npm run desktop
```

### 读懂一次会话

| 想了解什么 | 建议从这里开始 |
| --- | --- |
| 应用如何启动、窗口怎样连接本地服务 | [Electron 入口](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/host/electron/main.mjs) → [本地服务](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/host/server.mjs) |
| 题目、进展和用量怎样显示 | [会话页面](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/web/src/components/SessionPage.tsx) → [右侧面板](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/web/src/components/SessionPanels.tsx) |
| 模型列表从哪里来，如何发出请求 | [模型设置](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/web/src/components/SettingsModals.tsx) → [模型列表](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/host/model-catalog.mjs) → [模型调用](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/host/llm.mjs) |
| 为什么授权会被阻止，密钥交给谁 | [本机权限检查](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/host/local-execution.mjs) · [Windows 托管服务](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/installer/CustCtfKeyBroker.cs) |

提交改动前可运行 `npm run typecheck:web` 和 `npm run test:stability`。浏览器用例需要 Edge 或 Chrome，可用 `EDGE_PATH` 指定浏览器可执行文件。单独验证密钥托管逻辑可运行 `npm run test:key-broker`。

[本地回归记录](https://github.com/lixinning1517/vanguard-ctf-standalone/blob/checkpoints/v0.5.5/docs/STABILITY_CHECKPOINTS.md) 区分通过、部分执行和跳过的项目。[Windows CI](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/53288100352) 验证了安装、桌面启动、服务重启后的密钥复用、清除和卸载。托管测试使用合成密钥和本地模拟服务，未验证真实供应商账号。

## 项目来源与许可

CUST CTF 在 **VANGUARD CTF for DeepSeek Harness** 的基础上开发，保留了 `dsh-ctf/` 工作台插件和 `dsh-guosai-preset/` 预设。本仓库提供独立的 Node.js 宿主、Electron 桌面程序、React 界面和 Windows 安装器。

工作台插件源自 [CarpSec/awesome_dshCTF](https://github.com/CarpSec/awesome_dshCTF)。感谢 CarpSec、VANGUARD-CTF 贡献者及相关开源项目。项目采用 [MIT 许可](LICENSE)，第三方署名和授权条款见 [NOTICE.md](NOTICE.md)。
