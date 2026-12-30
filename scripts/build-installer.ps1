# Build the Windows installer from the portable folder.
# Requires scripts/build-portable.ps1 (run automatically if portable output is missing).
param([switch]$SkipPortable)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$portable = Join-Path $root 'release\VanguardCTF'
$portableExe = Join-Path $portable 'VanguardCTF.exe'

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
$version = '0.2.1'
$installer = Join-Path $dist "VanguardCTF-Setup-$version.exe"
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $root 'installer\VanguardInstaller.cs'
$cscArgs = @(
    '/nologo', '/codepage:65001', '/platform:x64', '/target:winexe', '/optimize+',
    "/out:$installer",
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.IO.Compression.dll',
    '/reference:System.IO.Compression.FileSystem.dll',
    "/resource:$payload,payload.zip",
    $source
)
& $csc @cscArgs
if ($LASTEXITCODE -ne 0) { throw 'installer compile failed' }

Write-Output "installer: $installer"
Write-Output ("installer MB: " + [math]::Round((Get-Item -LiteralPath $installer).Length / 1MB, 1))
Write-Output ("payload MB: " + [math]::Round((Get-Item -LiteralPath $payload).Length / 1MB, 1))
