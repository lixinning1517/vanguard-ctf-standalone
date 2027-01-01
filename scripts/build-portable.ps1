# Build a portable Windows folder for CUST CTF.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = if ($pkg.version) { [string]$pkg.version } else { '0.5.1' }
$out = Join-Path $root 'release\CUSTCTF'

# Build the React/TypeScript UI into host\ui\app before copying host sources.
Push-Location -LiteralPath $root
try {
    & npm.cmd run build:web
    if ($LASTEXITCODE -ne 0) { throw 'web UI build failed' }
} finally {
    Pop-Location
}

if (Test-Path -LiteralPath $out) {
    $resolved = (Resolve-Path -LiteralPath $out).Path
    if ($resolved -ne $out) { throw "unexpected output path: $resolved" }
    Remove-Item -LiteralPath $out -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $out | Out-Null

# 1. Electron runtime, renamed to CUSTCTF.exe with the university emblem icon when rcedit is available.
$electronDist = Join-Path $root 'node_modules\electron\dist'
if (!(Test-Path (Join-Path $electronDist 'electron.exe'))) {
    throw 'Electron binary is missing. Run: node node_modules\electron\install.js (set ELECTRON_MIRROR if needed)'
}
Copy-Item -Path (Join-Path $electronDist '*') -Destination $out -Recurse -Force
$oldExe = Join-Path $out 'electron.exe'
$newExe = Join-Path $out 'CUSTCTF.exe'
if (Test-Path $newExe) { Remove-Item -LiteralPath $newExe -Force }
Rename-Item -LiteralPath $oldExe -NewName 'CUSTCTF.exe'

$icoPath = Join-Path $root 'host\assets\cust-emblem.ico'
$rceditCandidates = @(
    $env:RCEDIT_EXE,
    (Join-Path $root 'build\rcedit-x64.exe')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
if ($rceditCandidates.Count -gt 0 -and (Test-Path -LiteralPath $icoPath)) {
    & $rceditCandidates[0] $newExe `
        --set-icon $icoPath `
        --set-version-string 'ProductName' 'CUST CTF' `
        --set-version-string 'FileDescription' 'CUST CTF 解题工作台' `
        --set-version-string 'CompanyName' 'Changchun University of Science and Technology' `
        --set-file-version $version `
        --set-product-version $version
    if ($LASTEXITCODE -ne 0) { throw 'rcedit failed to stamp CUSTCTF.exe icon/version' }
    Write-Output 'stamped CUSTCTF.exe with CUST emblem icon and PE metadata'
}

# 2. Application sources.
$app = Join-Path $out 'resources\app'
New-Item -ItemType Directory -Force -Path $app | Out-Null
Copy-Item -LiteralPath (Join-Path $root 'package.json') -Destination (Join-Path $app 'package.json') -Force
foreach ($dir in 'host', 'dsh-ctf', 'dsh-guosai-preset', 'sandbox') {
    Copy-Item -LiteralPath (Join-Path $root $dir) -Destination (Join-Path $app $dir) -Recurse -Force
}
$runtime = Join-Path $root 'runtime'
$rootfs = $null
foreach ($candidate in 'vanguard-rootfs.tar.gz', 'vanguard-rootfs.tar') {
    $candidatePath = Join-Path $runtime $candidate
    if (Test-Path -LiteralPath $candidatePath) {
        $rootfs = Get-Item -LiteralPath $candidatePath
        break
    }
}
if (Test-Path -LiteralPath $runtime) {
    Copy-Item -LiteralPath $runtime -Destination (Join-Path $app 'runtime') -Recurse -Force
    Write-Output 'bundled Python runtime included'
    if ($rootfs) {
        $copiedRootfs = Join-Path $app "runtime\$($rootfs.Name)"
        if (!(Test-Path -LiteralPath $copiedRootfs)) {
            throw "bundled WSL2 rootfs was not copied: $copiedRootfs"
        }
        Write-Output ("bundled WSL2 rootfs included: $($rootfs.Name) (" + [math]::Round($rootfs.Length / 1MB, 1) + ' MB)')
    } else {
        Write-Warning 'runtime\vanguard-rootfs.tar.gz (or .tar) not found; offline WSL2 auto-import will be unavailable'
    }
} else {
    Write-Warning 'runtime/ not found; the portable build will require a system Python'
}
foreach ($file in 'LICENSE', 'NOTICE.md', 'README.md') {
    $src = Join-Path $root $file
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $app $file) -Force }
}

# Remove development-only data that may have been copied from host/.
$hostDst = Join-Path $app 'host'
if (Test-Path -LiteralPath $hostDst) {
    foreach ($name in 'node_modules', '.dev-home', '.dev-home-mcp', '.dev-home3') {
        $target = Join-Path $hostDst $name
        if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
    }
    Get-ChildItem -LiteralPath $hostDst -Force -Directory -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -like '.dev-home*' } |
        ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
}

# 3. Browser-side React UMD files.
$nm = Join-Path $app 'node_modules'
New-Item -ItemType Directory -Force -Path $nm | Out-Null
foreach ($pkgName in 'react', 'react-dom', 'scheduler', 'loose-envify', 'js-tokens') {
    $src = Join-Path $root "node_modules\$pkgName"
    if (Test-Path -LiteralPath $src) {
        Copy-Item -LiteralPath $src -Destination (Join-Path $nm $pkgName) -Recurse -Force
    }
}

Write-Output "portable build: $out"
Write-Output "executable: $newExe"
