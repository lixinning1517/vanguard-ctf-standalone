# Build a portable Windows folder for CUST CTF.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = if ($pkg.version) { [string]$pkg.version } else { '0.5.5' }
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
    $installScript = Join-Path $root 'node_modules\electron\install.js'
    if (Test-Path -LiteralPath $installScript) {
        Write-Output 'Downloading Electron Windows runtime...'
        & node $installScript
    }
}
if (!(Test-Path (Join-Path $electronDist 'electron.exe'))) {
    throw 'Electron binary is missing. Run: node node_modules\electron\install.js (set ELECTRON_MIRROR if needed)'
}
Copy-Item -Path (Join-Path $electronDist '*') -Destination $out -Recurse -Force
$oldExe = Join-Path $out 'electron.exe'
$newExe = Join-Path $out 'CUSTCTF.exe'
if (Test-Path $newExe) { Remove-Item -LiteralPath $newExe -Force }
Rename-Item -LiteralPath $oldExe -NewName 'CUSTCTF.exe'

$icoPath = Join-Path $root 'host\assets\cust-emblem.ico'
$localRcedit = Join-Path $root 'build\rcedit-x64.exe'
$rceditExe = $null
if ($env:RCEDIT_EXE -and (Test-Path -LiteralPath $env:RCEDIT_EXE)) {
    $rceditExe = $env:RCEDIT_EXE
} elseif (Test-Path -LiteralPath $localRcedit) {
    $rceditExe = $localRcedit
}
if ($rceditExe -and (Test-Path -LiteralPath $icoPath)) {
    $ver4 = if ($version -match '^\d+\.\d+\.\d+$') { "$version.0" } else { '0.5.5.0' }
    & $rceditExe $newExe `
        --set-icon $icoPath `
        --set-version-string 'ProductName' 'CUST CTF' `
        --set-version-string 'FileDescription' 'CUST CTF Workbench' `
        --set-version-string 'CompanyName' 'Changchun University of Science and Technology' `
        --set-file-version $ver4 `
        --set-product-version $ver4
    if ($LASTEXITCODE -ne 0) { throw "rcedit failed with exit code $LASTEXITCODE" }
    Write-Output "stamped CUSTCTF.exe with CUST emblem icon ($rceditExe)"
}

# 2. Application sources.
$app = Join-Path $out 'resources\app'
New-Item -ItemType Directory -Force -Path $app | Out-Null
& node (Join-Path $PSScriptRoot 'stage-desktop.mjs') $app
if ($LASTEXITCODE -ne 0) { throw 'desktop application staging failed' }

# 3. Browser-side React UMD files.
$nm = Join-Path $app 'node_modules'
New-Item -ItemType Directory -Force -Path $nm | Out-Null
foreach ($pkgName in 'react', 'react-dom', 'scheduler', 'loose-envify', 'js-tokens') {
    $src = Join-Path $root "node_modules\$pkgName"
    if (Test-Path -LiteralPath $src) {
        Copy-Item -LiteralPath $src -Destination (Join-Path $nm $pkgName) -Recurse -Force
    }
}

# 4. Compile independent low-privilege Windows Key Broker service & client pipe verifier (CustCtfKeyBroker.exe).
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$brokerSource = Join-Path $root 'installer\CustCtfKeyBroker.cs'
$brokerExe = Join-Path $out 'CustCtfKeyBroker.exe'
if (!(Test-Path -LiteralPath $csc)) {
    throw "csc.exe missing at $csc"
}
$brokerArgs = @(
    '/nologo', '/codepage:65001', '/platform:x64', '/target:exe', '/optimize+',
    "/out:$brokerExe",
    "/win32icon:$icoPath",
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/reference:System.Security.dll',
    '/reference:System.ServiceProcess.dll',
    '/reference:System.Web.Extensions.dll',
    '/reference:System.Net.Http.dll',
    $brokerSource
)
& $csc @brokerArgs
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $brokerExe)) {
    throw 'CustCtfKeyBroker.exe compile failed'
}

Write-Output "portable build: $out"
Write-Output "executable: $newExe"
Write-Output "key broker: $brokerExe"
