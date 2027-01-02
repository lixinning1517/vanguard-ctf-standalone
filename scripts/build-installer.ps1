# Build the Windows installer (CUST-CTF-Setup-<version>.exe) from the portable folder.
# Requires scripts/build-portable.ps1 (run automatically if portable output is missing).
param([switch]$SkipPortable)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = if ($pkg.version) { [string]$pkg.version } else { '0.5.5' }
$portable = Join-Path $root 'release\CUSTCTF'
$portableExe = Join-Path $portable 'CUSTCTF.exe'

if ($SkipPortable -ne $true -or !(Test-Path -LiteralPath $portableExe)) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\build-portable.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'portable build failed' }
}
if (!(Test-Path -LiteralPath $portableExe)) { throw "portable exe missing: $portableExe" }

$build = Join-Path $root 'build'
New-Item -ItemType Directory -Force -Path $build | Out-Null
$payload = Join-Path $build 'payload.zip'
if (Test-Path -LiteralPath $payload) { Remove-Item -LiteralPath $payload -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
Write-Output 'compressing portable payload...'
[System.IO.Compression.ZipFile]::CreateFromDirectory(
    $portable,
    $payload,
    [System.IO.Compression.CompressionLevel]::Optimal,
    $false)

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$installer = Join-Path $dist "CUST-CTF-Setup-$version.exe"
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $root 'installer\VanguardInstaller.cs'
$ico = Join-Path $root 'host\assets\cust-emblem.ico'
$png = Join-Path $root 'host\assets\cust-emblem.png'

$cscArgs = @(
    '/nologo', '/codepage:65001', '/platform:x64', '/target:winexe', '/optimize+',
    "/out:$installer",
    "/win32icon:$ico",
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.ServiceProcess.dll',
    '/reference:System.IO.Compression.dll',
    '/reference:System.IO.Compression.FileSystem.dll',
    "/resource:$ico,cust-emblem.ico",
    "/resource:$png,cust-emblem.png",
    "/resource:$payload,payload.zip",
    $source
)
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw 'installer compile failed' }

$hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$installer.sha256" -Value "$hash  $(Split-Path -Leaf $installer)" -Encoding ASCII

Write-Output "installer: $installer"
Write-Output "sha256: $hash"
Write-Output ("installer MB: " + [math]::Round((Get-Item -LiteralPath $installer).Length / 1MB, 1))
Write-Output ("payload MB: " + [math]::Round((Get-Item -LiteralPath $payload).Length / 1MB, 1))
