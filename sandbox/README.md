# Vanguard CTF Linux 执行沙盒（0.3.1）

0.3.0 给独立宿主的**解题执行面**增加了可选的 Linux 沙盒：

- `bash` 工具在沙盒 `/work` 中执行（Docker 容器，或 WSL2 专属发行版 + bubblewrap）。
- 解题会话的 `vanguard_ctf_*` MCP 工具由**同一道题对应的沙盒内**独立 MCP 进程提供（`/opt/vanguard-venv/bin/python3 -I /opt/vanguard/tools/vanguard_mcp.py`），与 bash 共享 `/work` 文件系统。
- 控制面保持原样：Electron、Web UI、`host/server.mjs`、控制器、AES-256-GCM 凭据库（`.ctf/secrets`）和 LLM 调用仍在 Windows 宿主进程里。

如果机器上没有可用 Docker 镜像、也没有对应的 WSL2 发行版，宿主自动回退到原来的本地执行路径，并打印原因；现有本地测试仍可 100% 运行。

## 0.3.1 边界修复

- **WSL2 `/work` 可写**：drvfs 的 work 挂载改为 `-o rw,uid=1000,gid=1000`，与 `bwrap --uid 1000 --gid 1000` 对齐；preset 保持 `-o ro`。
- **跨题隔离与 `~`**：`bwrap` 在完成两个 drvfs 源绑定之后添加 `--tmpfs /run`，隐藏 `/run/vg-*-work|preset` 挂载点，避免一道题看到另一道题的宿主路径；`--tmpfs /home/ctf` 提供 home。bubblewrap 的 `--tmpfs` 默认权限是 0755，因此 `/tmp`、`/run`、`/home/ctf` 都显式加上 `--perms 01777`，否则 uid 1000 无法写 `/tmp` 或 `~`。
- **可写数据目录与身份**：`--setenv HOME /home/ctf`、`USER=ctf`、`LOGNAME=ctf` 对齐 bwrap 降权后的 uid 1000；`--setenv DSH_HOME /tmp/vanguard-home` 避免工具默认写入只读根文件系统。Docker 后端的每题 MCP 本就使用同一 DSH_HOME 路径。
- **镜像依赖**：Dockerfile 的 apt 列表加入 `cmake`，供 keystone-engine 等回退源码编译时使用。
- **资源回收**：单题删除、暂停（单题/全部）、冻结、归档，以及 solved 最终收尾队列排空后，控制器释放 `agent` 持有的每题 MCP 进程并调用 `sandbox.disposeChallenge(challenge.absDir)` 移除容器或 WSL2 临时挂载。仍在运行的会话会等空闲再释放；后续追问可按需重建。
- **自动解包后的路由**：`runAutoTriage` 解包成功后采集 `分析/unpack` 下前 8 个文件，刷新 `challenge.routing` 与 `agent.stallGuidance.primaryReference`；首步工具提示优先指向匹配的具体载荷（如 `分析/unpack/shell.exe`），找不到再回退原附件。

相关回归：`npm run test:sandbox` 检查本文中的 WSL 挂载/隔离参数与 Dockerfile 依赖；`npm run test:lifecycle` 检查自动解包后的路由与提示、`web_fetch` 策略以及 solved 收尾/暂停/冻结/删除时的资源回收。

## 启用与配置

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `VANGUARD_SANDBOX` | `auto` | `auto` 按 Docker → WSL2 → 本地顺序探测；也可显式设置 `docker` / `wsl` / `local`（或 `off`） |
| `VANGUARD_SANDBOX_IMAGE` | `vanguard-ctf-sandbox:0.3` | Docker 后端使用的镜像 |
| `VANGUARD_SANDBOX_WSL` | `vanguard-ctf-box` | WSL2 后端使用的专属发行版名 |

`/health` 的 `sandbox` 字段和启动日志会报告实际选中的模式与回退原因。

## Docker 后端

```powershell
# 1) 构建镜像（约需数分钟；会安装 Linux CTF 武库与 Python venv）
docker build -t vanguard-ctf-sandbox:0.3 -f sandbox\Dockerfile.sandbox sandbox\

# 2) 启动宿主（自动探测到镜像即启用 Docker 沙盒）
node host\main.mjs
```

每道题首次使用时启动一个 `vg_solver_<hash>` 容器（需要远程交互的题目与静态题使用不同的网络策略）：

- `-v <题目目录>:/work:rw`
- `-v <应用目录>/dsh-guosai-preset:/opt/vanguard:ro`
- 不挂载工作空间根目录、`.ctf/`、`.ctf/secrets` 或 Windows 盘符。
- 静态附件题（`needsRemote === false`）使用 `--network none`；需要远程交互的题目使用 bridge 网络。
- 容器设置 `--cpus 2 --memory 4g --pids-limit 256 --cap-drop ALL --security-opt no-new-privileges`，逆向题额外开启 `SYS_PTRACE` 供 gdb/strace 使用。
- 退出宿主时清理本进程创建的容器与 WSL2 挂载。

## WSL2 + bwrap 后端（免 Docker 运行）

先由同一个镜像导出一个 rootfs：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File sandbox\build-rootfs.ps1
# 产物：runtime\vanguard-rootfs.tar

# 首次导入（仅一次）
wsl.exe --import vanguard-ctf-box "$env:LOCALAPPDATA\VanguardCTF\wsl-box" runtime\vanguard-rootfs.tar --version 2
```

镜像内的 `/etc/wsl.conf` 默认关闭 `automount` 与 `interop`，因此这个专属发行版不会自动挂载宿主 `C:\`、`D:\`。宿主会以 root 只在 `/run/vg-<hash>-*` 临时挂载本题目录（`rw,uid=1000,gid=1000`）与只读预设，再用 `bwrap` 把工作区绑定为 `/work`、把预设绑定为 `/opt/vanguard`，随后以 `--perms 01777` 的 tmpfs 覆盖 `/tmp`、`/run` 和 `/home/ctf`，降权到 uid/gid 1000 后执行。每题有独立的挂载哈希，回收时卸载并删除临时目录。

## 路径与网络语义

- 模型看到的题目工作目录是 `/work`；`read_file`、`write_file`、`list_dir` 等宿主文件工具的路径解析同时接受 `/work/...` 与相对路径。
- `vanguard_ctf_*` 的文件参数在发往沙盒内 MCP 之前自动改写为 `/work/...`；在路由提示中使用的相对路径仍以题目目录为基准。
- 静态题（`needsRemote === false`）没有远程交互时，**沙盒内 bash 的网络被禁用**。解题会话的 `web_fetch` 也会从工具清单移除并由宿主拒绝执行。
- 即使题目允许联网，solver 会话的 `web_fetch` 仍会在宿主代码层拦截 Google、Bing、Baidu、DuckDuckGo、Sogou、Yandex、Yahoo 等通用搜索引擎域名及其子域，并逐跳检查重定向目标；允许访问题目靶机、RFC/算法文档与公开组件源码。这里的代码拦截只覆盖 `web_fetch`，在线题中通过 bash/curl 访问网络仍由解题提示词与行为规范约束。

## 自检与回退验证

```powershell
npm run test:sandbox
npm run test:lifecycle
```

`host/mock/sandbox-smoke-test.mjs` 始终检查：

- 本地/关闭模式可稳定回退；
- Docker run 参数只挂载题目目录与只读预设，且静态题使用 `--network none`；
- WSL2+bwrap 命令组合包含 `/work`、`/opt/vanguard`、只读预设、`/opt/vanguard-venv` 和正确断网；work 挂载为 `rw,uid=1000,gid=1000`；`bwrap` 先绑定 drvfs 源再以 `--perms 01777 --tmpfs` 隔离 `/tmp`、`/run` 和 `/home/ctf`，并设置 `DSH_HOME`；
- Dockerfile 包含 `cmake`；
- 自定义 MCP 启动器（`docker exec` / 非默认命令路径）能完成 initialize、tools/list 与 tools/call。

若本机存在可用 Docker 镜像或 `vanguard-ctf-box` 发行版，还会额外执行真实隔离验收：`/work` 文件可见性、宿主盘符不可见、沙盒写入同步回宿主机、沙盒 venv 导入 `dpkt/lief/unicorn/capstone/gmpy2/z3`，以及沙盒内 MCP 的 `triage_file` 调用。没有后端时该部分会明确打印 `SKIPPED`，但仍通过本地回退测试。

`test:lifecycle` 使用脚本化模型与本地回退后端检查：自动解包前 8 个文件采集与路由/参考卡刷新、按类型选择载荷提示、solver 离线时 `web_fetch` 从工具清单移除并被拒绝、搜索引擎与重定向拦截，以及 solved 收尾、暂停、冻结、删除时的沙盒回收调用。它不替代真实 Docker/WSL2 隔离验收，也不替代真实 DeepSeek 复测。
