# Skylore Windows user-level uninstaller (OS-05).
# Removes only entries and skill junctions recorded in install.json after
# verifying their current content/target still matches. It never stops running
# instances, never touches unrelated files and never removes user directories
# other than an emptied install directory. ASCII-only for PowerShell 5.1.
[CmdletBinding()]
param(
  [string]$InstallDir = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# Output contract: stdout JSON and stderr are UTF-8 without BOM. PowerShell 5.1
# otherwise uses the OEM/ANSI code page for redirected output, corrupting
# Chinese/space paths. Interactive output switches the console code page to
# UTF-8; redirected output writes raw UTF-8 bytes to the standard handle.
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $utf8NoBom } catch {}
$OutputEncoding = $utf8NoBom

function Write-Utf8Output([string]$text) {
  if ([Console]::IsOutputRedirected) {
    $bytes = $utf8NoBom.GetBytes($text + [Environment]::NewLine)
    $stream = [Console]::OpenStandardOutput()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
  } else {
    [Console]::Out.WriteLine($text)
  }
}

function Write-Utf8Error([string]$text) {
  if ([Console]::IsErrorRedirected) {
    $bytes = $utf8NoBom.GetBytes($text + [Environment]::NewLine)
    $stream = [Console]::OpenStandardError()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Flush()
  } else {
    [Console]::Error.WriteLine($text)
  }
}

function Fail([string]$message) {
  Write-Utf8Error ('Skylore uninstall: ' + $message)
  exit 1
}
if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT) {
  Write-Utf8Error 'Skylore uninstall: native Windows is required'
  exit 2
}
if (-not $InstallDir) {
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  $InstallDir = Join-Path $base 'Skylore\bin'
}
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$manifestPath = Join-Path $InstallDir 'install.json'
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { Fail 'no install manifest at ' + $manifestPath }

try {
  $manifest = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
} catch { Fail 'install manifest is unreadable' }
if ($manifest.kind -ne 'skylore-windows-install' -or [int]$manifest.version -ne 1) {
  Fail 'install manifest has an unexpected format'
}

function Get-Sha256Hex([byte[]]$bytes) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return ([BitConverter]::ToString($sha.ComputeHash($bytes))).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}
function Get-ExistingItem([string]$path) {
  return Get-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
}
function Normalize-PathKey([string]$value) {
  $text = ([string]$value).TrimEnd('\')
  if ($text.StartsWith('\\?\UNC\', [System.StringComparison]::OrdinalIgnoreCase)) {
    $text = '\\' + $text.Substring(8)
  } elseif ($text.StartsWith('\\?\', [System.StringComparison]::OrdinalIgnoreCase)) {
    $text = $text.Substring(4)
  }
  try { return [System.IO.Path]::GetFullPath($text).TrimEnd('\') } catch { return $text }
}

$allowedNames = @('skylore-team.cmd', 'skylore-team.mjs', 'skylore-team.ps1')
$entries = @($manifest.entries)
$skills = @($manifest.skills)
$conflicts = New-Object System.Collections.ArrayList
$presentEntries = New-Object System.Collections.ArrayList
$presentSkills = New-Object System.Collections.ArrayList

foreach ($entry in $entries) {
  $name = [string]$entry.name
  if ($allowedNames -notcontains $name) { [void]$conflicts.Add('unexpected entry name in manifest: ' + $name); continue }
  if ([string]$entry.sha256 -notmatch '^[0-9a-f]{64}$') { [void]$conflicts.Add('invalid entry hash in manifest: ' + $name); continue }
  $target = Join-Path $InstallDir $name
  $item = Get-ExistingItem $target
  if (-not $item) { continue }
  if ($item.PSIsContainer) { [void]$conflicts.Add('entry became a directory: ' + $target); continue }
  $hash = Get-Sha256Hex ([System.IO.File]::ReadAllBytes($target))
  if ($hash -ne [string]$entry.sha256) { [void]$conflicts.Add('entry was modified: ' + $target); continue }
  [void]$presentEntries.Add($target)
}

foreach ($skill in $skills) {
  $target = [string]$skill.path
  $expectedTarget = Normalize-PathKey ([string]$skill.target)
  if (-not [System.IO.Path]::IsPathRooted($target)) { [void]$conflicts.Add('skill path is not absolute: ' + $target); continue }
  if (-not $expectedTarget) { [void]$conflicts.Add('skill target is empty: ' + $target); continue }
  $item = Get-ExistingItem $target
  if (-not $item) { continue }
  $reparse = ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
  if (-not $reparse) { [void]$conflicts.Add('skill entry is no longer a junction: ' + $target); continue }
  $current = @($item.Target) | Select-Object -First 1
  if (-not $current) { [void]$conflicts.Add('skill junction target is unreadable: ' + $target); continue }
  $current = [string]$current
  if (-not [System.IO.Path]::IsPathRooted($current)) {
    $current = Join-Path (Split-Path -Parent $target) $current
  }
  try { $current = Normalize-PathKey $current } catch { [void]$conflicts.Add('skill junction target is invalid: ' + $target); continue }
  if ($current -ine $expectedTarget) { [void]$conflicts.Add('skill junction points elsewhere: ' + $target); continue }
  [void]$presentSkills.Add($target)
}

if ($conflicts.Count -gt 0) {
  foreach ($conflict in $conflicts) { Write-Utf8Error ('Skylore uninstall conflict: ' + $conflict) }
  exit 1
}

$removed = New-Object System.Collections.ArrayList
foreach ($target in $presentEntries) {
  [System.IO.File]::Delete($target)
  [void]$removed.Add($target)
}
foreach ($target in $presentSkills) {
  [System.IO.Directory]::Delete($target, $false)
  [void]$removed.Add($target)
}
[System.IO.File]::Delete($manifestPath)
[void]$removed.Add($manifestPath)
if ([System.IO.Directory]::Exists($InstallDir)) {
  if (@([System.IO.Directory]::GetFileSystemEntries($InstallDir)).Count -eq 0) {
    [System.IO.Directory]::Delete($InstallDir, $false)
  }
}
$result = [ordered]@{ ok = $true; installDir = $InstallDir; removed = @($removed) }
Write-Utf8Output (ConvertTo-Json -InputObject $result -Depth 4 -Compress)
exit 0
