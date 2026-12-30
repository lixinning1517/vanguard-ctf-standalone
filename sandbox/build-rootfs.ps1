param(
  [string]$Image = 'vanguard-ctf-sandbox:0.4',
  [string]$Output = '',
  [switch]$NoBuild,
  [switch]$NoExport
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not $Output) {
  $Output = Join-Path $root 'runtime\vanguard-rootfs.tar'
}
$docker = Get-Command docker -ErrorAction SilentlyContinue
if (-not $docker) {
  throw '未找到 docker。请先安装并启动 Docker Desktop，或改用本地执行模式（VANGUARD_SANDBOX=local）。'
}

if (-not $NoBuild) {
  Write-Output "构建镜像 $Image ..."
  & docker build -t $Image -f (Join-Path $PSScriptRoot 'Dockerfile.sandbox') $PSScriptRoot
  if ($LASTEXITCODE -ne 0) { throw "docker build 失败（exit $LASTEXITCODE）" }
}

if (-not $NoExport) {
  $outDir = Split-Path -Parent $Output
  if ($outDir) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
  $cid = (& docker create $Image) | Select-Object -Last 1
  if (-not $cid) { throw 'docker create 未返回容器 ID' }
  try {
    Write-Output "导出 WSL2 rootfs -> $Output"
    & docker export $cid -o $Output
    if ($LASTEXITCODE -ne 0) { throw "docker export 失败（exit $LASTEXITCODE）" }
  } finally {
    & docker rm $cid *> $null
  }
  if (-not (Test-Path -LiteralPath $Output)) { throw "导出文件不存在：$Output" }
  $sizeMb = [Math]::Round((Get-Item -LiteralPath $Output).Length / 1MB, 1)
  Write-Output "完成：$Output（$sizeMb MB）"
  Write-Output ''
  Write-Output '下一步请在 Windows 上创建专属 WSL2 分发版（仅首次需要）：'
  Write-Output "  wsl.exe --import vanguard-ctf-box `"$env:LOCALAPPDATA\VanguardCTF\wsl-box`" `"$Output`" --version 2"
  Write-Output '之后宿主会自动探测 vanguard-ctf-box，并以 WSL2+bwrap 作为沙盒后端。'
}
