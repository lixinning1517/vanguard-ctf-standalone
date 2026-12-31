# Vanguard CTF Linux 执行沙盒（0.4.0）

0.4.0 给独立宿主提供**免 Docker 开箱即用**的 Linux 执行面：

- `bash` 在沙盒 `/work` 中执行（Docker 容器，或 Windows 内置 WSL2 专属发行版 + bubblewrap）。
- 解题会话的 `vanguard_ctf_*` MCP 由**同一道题对应的沙盒内**独立进程提供（`/opt/vanguard-venv/bin/python3 -I /opt/vanguard/tools/vanguard_mcp.py`），与 bash 共享 `/work`。
- 控制面保持原样：Electron、Web UI、`host/server.mjs`、控制器、AES-256-GCM 凭据库和 LLM 调用仍在 Windows 宿主进程里。
- 本分支的 `auto` 依次检查 Docker 镜像和专用 WSL2 分发版，均不可用时等待用户授权本地执行。显式指定 `docker` 或 `wsl` 失败时阻止任务，不能在界面中改为本地运行。

## 0.4.0 沙盒镜像与离线 rootfs

`sandbox/Dockerfile.sandbox` 采用多阶段构建：

- **builder**：`build-essential`、`cmake`、`python3-dev/venv`、GMP/MPFR/MPC/OpenSSL/libffi 开发包，构建完整的 `/opt/vanguard-venv`。
- **runtime**：`debian:bookworm-slim`，只拷贝 venv，按定案安装运行期必需包（bash、curl、bubblewrap、util-linux/setpriv、gcc、gdb、radare2、binwalk、tshark、7zip 与 Python 运行库等；不包含 cmake、python3-dev 等 Python 构建依赖），并清理 apt 缓存、文档、man、locale 与全部 `__pycache__`。为满足 250 MiB 目标，额外移除 Unicorn 静态库、重复 Z3 库、Z3 CLI、Python 测试目录、wheel、GCC LTO 前端和 sanitizer 运行库；保留 pip/setuptools 与 `libc6-dev`，因此 `pip check` 和 `gcc` 编译 C 可用。不安装 `zbar-tools`，避免其拖入整个 ImageMagick/HEIF/X11 依赖栈；MCP 的 QR 解码本来走可选的 `zxingcpp`/`pyzbar` Python 库（不在本次 Python 清单中）。
- Debian bookworm 主仓没有 `radare2` 与 `upx-ucl`。`upx-ucl` 从 `bookworm-backports` 安装；`radare2` 已从 bookworm-backports 索引移除，因此镜像固定下载 Debian Snapshot 中最后一个官方 bookworm-backports 构建（`5.9.4+dfsg-1~bpo12+1`，含 `libradare2-5.0.0t64` 与 `libradare2-common`）并逐个校验 SHA-256。`exiftool` 的实际 Debian 包名是 `libimage-exiftool-perl`。
- 保留 `ctf`（uid/gid 1000）用户、`/work`、`/opt/vanguard`（运行时挂载工具目录）和 `/etc/wsl.conf`（`automount=false`、`interop=false`、`appendWindowsPath=false`、默认用户 `ctf`）。

Cloud CI 用真实镜像执行隔离测试后，以 `docker export | gzip -9` 生成 **`vanguard-rootfs.tar.gz`**（目标 ≤ ~250 MiB，并附 SHA-256）。把该文件放进应用的 `runtime/`（便携版与安装包会一并打包）：

```text
resources/app/runtime/vanguard-rootfs.tar.gz   # 便携版/安装版内的最终位置
```

本地打包命令：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-portable.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-installer.ps1
```

`build-portable.ps1` 会打印根文件系统大小；若缺少 `runtime\vanguard-rootfs.tar.gz`（或 `.tar`）会给出警告，构建仍可用于 Docker/本地模式。

## WSL2 自动导入（首次启动静默完成）

Windows 上首次启动时，如果同时满足：

1. 没有可用的 Docker 镜像（`auto` 模式）/当前未被 `VANGUARD_SANDBOX=local` 或 `docker` 显式禁用；
2. WSL2 内核可用（检测 `wsl.exe --version` / `wsl.exe --status`）；
3. 还没有 `vanguard-ctf-box` 分发版；
4. 应用内存在 `runtime/vanguard-rootfs.tar.gz` 或 `.tar`；

宿主会在后台自动执行（无需管理员权限、无需联网、无需用户点击）：

```powershell
wsl.exe --import vanguard-ctf-box "$env:LOCALAPPDATA\VanguardCTF\wsl-box" "<bundledRootfsPath>" --version 2
```

成功后会立即将 `SandboxManager` 切换为 `mode: 'wsl'`；下一次解题会话直接进入 WSL2+bwrap。导入状态（进行中、错误、完成）会出现在 `GET /app/sandbox/status` 和前端；顶部横幅/设置页会在导入期间轮询状态并在完成后自动隐藏。失败后可在界面重试或调用 `POST /app/sandbox/import-bundled`。

### WSL2 内核尚未开启时

如果 Windows 还没有可用的 WSL2 内核：

- 前端顶部（在自动模式下）和应用设置 →「Linux 沙盒」显示按钮
  **「一键开启 Windows 内置 Linux 沙盒支持（仅首次需重启电脑）」**。
- 点击后宿主调用 PowerShell：

  ```powershell
  Start-Process wsl.exe -Verb RunAs -ArgumentList "--install --no-distribution"
  ```

  弹出一次 UAC；安装完成后重启电脑。重启后宿主会自动导入离线 rootfs。
- 对应接口：`POST /app/sandbox/enable-wsl`；状态：`GET /app/sandbox/status`；手动导入：`POST /app/sandbox/import-bundled`。接口只绑定 `127.0.0.1`，无参数、无命令注入面。

可通过环境变量控制：

| 环境变量 | 默认 | 说明 |
| --- | --- | --- |
| `VANGUARD_SANDBOX` | `auto` | `auto` 按 Docker → WSL2 → 本地探测；可显式 `docker` / `wsl` / `local`（或 `off`） |
| `VANGUARD_SANDBOX_IMAGE` | `vanguard-ctf-sandbox:0.4` | Docker 后端镜像 |
| `VANGUARD_SANDBOX_WSL` | `vanguard-ctf-box` | 专用 WSL2 分发版名 |

## Docker 后端

```powershell
docker build -t vanguard-ctf-sandbox:0.4 -f sandbox\Dockerfile.sandbox sandbox\
```

若本机网络对 `deb.debian.org` 有代理或镜像同步异常，可追加 `--build-arg APT_MIRROR=mirrors.aliyun.com`（或其它 Debian 镜像域名）重试；默认值仍是 `deb.debian.org`，不影响发布 CI。

每道题首次使用时启动一个 `vg_solver_<hash>` 容器：

- `-v <题目目录>:/work:rw`、`-v <应用目录>/dsh-guosai-preset:/opt/vanguard:ro`；不挂载 `.ctf/`、密钥或宿主盘符。
- `--cpus 2 --memory 4g --pids-limit 256 --cap-drop ALL --security-opt no-new-privileges`。默认不添加 `SYS_PTRACE`，不覆盖 Docker 默认 seccomp。只有内部调用显式传入 `allowPtrace: true` 才单独申请该能力，并使用独立容器名、保留默认 seccomp、输出调试警告。常规解题不会打开它。
- 离线静态题（`needsRemote === false`）使用 `--network none`；远程交互题使用 bridge。
- 删除/暂停/冻结/归档及 solved 收尾空闲后，控制器调用 `agent.dispose()` 与 `sandbox.disposeChallenge(challenge.absDir)` 释放容器和挂载。

## WSL2 + bwrap 运行细节

宿主以 root 在 `/run/vg-<hash>-work|preset` 临时挂载题目目录与只读工具目录，然后执行：

```text
bwrap --ro-bind / / --dev /dev --proc /proc
      --perms 01777 --tmpfs /tmp
      --ro-bind /run/vg-<hash>-preset /opt/vanguard
      --bind   /run/vg-<hash>-work   /work
      --perms 01777 --tmpfs /run
      --perms 01777 --tmpfs /home/ctf
      --setenv HOME /tmp --setenv USER ctf --setenv LOGNAME ctf
      --setenv DSH_HOME /tmp/vanguard-home
      --die-with-parent --chdir /work
      --unshare-pid --unshare-ipc --unshare-uts
      [仅离线题 --unshare-net]
      /usr/bin/setpriv --reuid=1000 --regid=1000 --clear-groups --no-new-privs
      /bin/bash -lc <command>    # 或 python3 -I vanguard_mcp.py
```

要点：

- **先绑定源，后覆盖 `/run`**：`--tmpfs /run` 必须在 preset/work 的 `--ro-bind/--bind` 之后，否则 bwrap 源路径被隐藏；覆盖后一道题看不到另一道题的 `/run/vg-*` 挂载点。
- **tmpfs 权限**：bubblewrap 的 `--tmpfs` 默认是 root-owned `0755`；`/tmp`、`/run`、`/home/ctf` 必须显式 `--perms 01777`，否则 uid 1000 无法写临时文件和 `$HOME`（`HOME=/tmp`）。
- **降权**：不使用无效的 `--share-net`，也不在无 `--unshare-user` 时使用 `--uid/--gid`；在 bwrap 完成挂载后用 `setpriv` 降权并设置 `--no-new-privs`。
- 删除/暂停/冻结/归档/solved 收尾空闲后，`agent.dispose()` 关闭每题 MCP，`disposeChallenge()` 卸载并删除 WSL 临时挂载。

## 路径与网络语义

- 模型看到的题目工作目录是 `/work`；相对路径在宿主侧按题目目录解析，`vanguard_ctf_*` 参数自动改写为 `/work/...`。
- 离线静态题（`needsRemote === false`）的沙盒网络在 Docker 用 `--network none`、WSL2 用 `--unshare-net`；solver 的 `web_fetch` 同时从工具清单移除并在宿主被拒绝。
- 即使允许联网，solver 的 `web_fetch` 也在代码层拦截 Google/Bing/Baidu/DuckDuckGo/Sogou/Yandex/Yahoo 等通用搜索引擎及子域，并逐跳检查重定向（最多 5 跳）。
- 代码级搜索引擎拦截只覆盖 `web_fetch`；在线题中 bash/curl 的联网仍由解题提示词与行为规范约束。

## Cloud CI：真实构建、隔离测试与 rootfs 发布

`.github/workflows/sandbox-rootfs.yml`（`ubuntu-24.04`，与本地真实验证基线一致；Ubuntu 26.04 宿主 bubblewrap 的 AppArmor 限制会阻断 `setpriv` 降权）执行：

1. 真实构建 `sandbox/Dockerfile.sandbox`；
2. `VANGUARD_SANDBOX=docker npm run test:sandbox`，缺失后端会直接失败（不允许 SKIPPED）；覆盖 `/work` 可见/可写、宿主盘符不可见、**断网**（`curl` 不通）、`gcc` 编译 C、r2/7z 等 CLI、`pip check` 以及沙盒内 MCP 的 `triage_file` / `misc_png_inspect` / `bin_analyze` 专武调用；
3. 安装 bubblewrap，用真实 `bwrap + setpriv` 跑一遍与 `_wslInvocation` 共用 `buildHostBwrapArgs()` 的隔离/写入/断网测试（含 `NoNewPrivs`、preset 只读、`/run` 隐藏、uid 1000）；
4. `docker export` + `gzip -9` 生成 `dist/vanguard-rootfs.tar.gz`，校验 ≤ 250 MiB 并输出 SHA-256；
5. 上传 GitHub Actions Artifact；推送到 `v*` 标签时由 `softprops/action-gh-release` 自动附加到 GitHub Release。

下载 Artifact/Release 后把 `vanguard-rootfs.tar.gz` 放入 `runtime\` 再重建便携版/安装包，即可实现离线一包分发与首次启动自动导入。

## 本地模式的权限

即使显式配置了 `local` 或 `off`，也需要在界面确认后才能启动任务。授权覆盖本次运行的全部工作空间，重启即失效。当前数据目录的 `providers.json` 存有明文密钥时禁止本地执行。进程环境白名单不会隔离用户文件、网络或系统中的其他凭据。处理不可信附件时请使用隔离环境。

## 自检与回退

```powershell
npm run test:sandbox          # 环境变量 VANGUARD_SANDBOX=docker 时要求真实后端；local 时验证本地回退
npm run test:sandbox-setup    # 内核/发行版解析、导入状态机、wsl --import 参数、UAC 命令、/app/sandbox/* 接口
npm run test:lifecycle        # 自动解包路由/提示、web_fetch 策略、solved 收尾与暂停/冻结/删除资源回收
npm run test:ui:sandbox       # 模拟 WSL2 未启用时的顶部按钮与设置页状态（测试桩，不触发真实 UAC）
```

`host/mock/sandbox-smoke-test.mjs` 在存在真实后端时检查：

- `/work` 文件可见与宿主侧同步；
- 宿主盘符/密钥目录不可见；
- 离线容器/命名空间无外网；
- 沙盒 venv 导入 `dpkt/lief/unicorn/capstone/gmpy2/z3`；
- `gcc` 编译并运行 C 程序、`r2` 执行、`7z/tshark/gdb/upx/binwalk/exiftool` 存在、`pip check` 无缺依赖；
- 每题 MCP 能调用 `triage_file` 以及 `misc_png_inspect` / `bin_analyze`。

本地 Windows 没有 Docker 或 `vanguard-ctf-box` 分发版时，`test:sandbox` 会明确打印 `SKIPPED` 并验证本地回退；Workflow 中显式设置 `VANGUARD_SANDBOX=docker` 时，缺失后端会抛错而不是跳过。

2026-12-30/31 UTC 完成本地 Ubuntu 24.04 节点验证与 GitHub Actions 云端实跑：本地 `SANDBOX_SMOKE_PASS`、`BWRAP_PARITY_PASS`；tag `v0.4.0` 触发的 run [52909880244](https://github.com/lixinning1517/vanguard-ctf-standalone/actions/runs/52909880244)（head `dc9f020`）全部步骤成功，并完成 tag Release 发布。Artifact `vanguard-rootfs`（ID `18307760831`）及 [Release](https://github.com/lixinning1517/vanguard-ctf-standalone/releases/tag/v0.4.0) 中的 `vanguard-rootfs.tar.gz` 为 **245,252,682 字节（233.9 MiB）**，SHA-256 `4fcf8d32ddea6c06dad5bee112ac1e1bd8a554a4ace2f3d9eebb1104c3e2fe3a`。0.4.0 安装包已用该 tag 云端 rootfs 重新打包（447.3 MB），静默安装后的 rootfs 哈希匹配，Electron E2E（auto/local）通过。云端 CI 固定 `ubuntu-24.04`，移除可选 `# syntax` 指令以避免额外拉取 Dockerfile 前端，并为镜像构建加入有限重试。真实 Windows/WSL2 首次导入和真实 DeepSeek 模型复测仍未执行，需要具备 WSL2/模型凭据的机器完成。
