# Vanguard CTF Linux 执行沙盒（0.3.0）

0.3.0 给独立宿主的**解题执行面**增加了可选的 Linux 沙盒：

- `bash` 工具在沙盒 `/work` 中执行（Docker 容器，或 WSL2 专属发行版 + bubblewrap）。
- 解题会话的 `vanguard_ctf_*` MCP 工具由**同一道题对应的沙盒内**独立 MCP 进程提供（`/opt/vanguard-venv/bin/python3 -I /opt/vanguard/tools/vanguard_mcp.py`），与 bash 共享 `/work` 文件系统。
- 控制面保持原样：Electron、Web UI、`host/server.mjs`、控制器、AES-256-GCM 凭据库（`.ctf/secrets`）和 LLM 调用仍在 Windows 宿主进程里。

如果机器上没有可用 Docker 镜像、也没有对应的 WSL2 发行版，宿主自动回退到原来的本地执行路径，并打印原因；现有本地测试仍可 100% 运行。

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

镜像内的 `/etc/wsl.conf` 默认关闭 `automount` 与 `interop`，因此这个专属发行版不会自动挂载宿主 `C:\`、`D:\`。宿主会以 root 只在 `/run/vg-<hash>-*` 临时挂载本题目录与只读预设，再用 `bwrap` 把工作区绑定为 `/work`、把预设绑定为 `/opt/vanguard`，降权到 uid/gid 1000 后执行。

## 路径与网络语义

- 模型看到的题目工作目录是 `/work`；`read_file`、`write_file`、`list_dir` 等宿主文件工具的路径解析同时接受 `/work/...` 与相对路径。
- `vanguard_ctf_*` 的文件参数在发往沙盒内 MCP 之前自动改写为 `/work/...`；在路由提示中使用的相对路径仍以题目目录为基准。
- 静态题没有远程交互时，**沙盒内 bash 的网络被禁用**。宿主内置的 `web_fetch` 仍是宿主网络工具；禁止在搜索引擎检索本题/历届公开 WP 的规则由解题提示词和行为规范约束，不是网络层保证。

## 自检与回退验证

```powershell
npm run test:sandbox
```

`host/mock/sandbox-smoke-test.mjs` 始终检查：

- 本地/关闭模式可稳定回退；
- Docker run 参数只挂载题目目录与只读预设，且静态题使用 `--network none`；
- WSL2+bwrap 命令组合包含 `/work`、`/opt/vanguard`、只读预设、`/opt/vanguard-venv` 和正确断网；
- 自定义 MCP 启动器（`docker exec` / 非默认命令路径）能完成 initialize、tools/list 与 tools/call。

若本机存在可用 Docker 镜像或 `vanguard-ctf-box` 发行版，还会额外执行真实隔离验收：`/work` 文件可见性、宿主盘符不可见、沙盒写入同步回宿主机、沙盒 venv 导入 `dpkt/lief/unicorn/capstone/gmpy2/z3`，以及沙盒内 MCP 的 `triage_file` 调用。没有后端时该部分会明确打印 `SKIPPED`，但仍通过本地回退测试。
