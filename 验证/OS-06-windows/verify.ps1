# OS-06 Windows resilience native verification entry (ASCII-only for Windows PowerShell 5.1).
# Run with Windows PowerShell 5.1 from any directory using its full path.
# Parses TAP counts and explicit required test names: missing files/tests,
# skipped tests or failures can never report PASS.
param()
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Stop-Check([string]$message, [int]$code) {
  Write-Host ("FAIL: " + $message)
  exit $code
}

$isNativeWindows = ($env:OS -eq 'Windows_NT') -and ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
if (-not $isNativeWindows) {
  Write-Host 'NOT RUN: OS-06 Windows native tests require a native Windows host.'
  Write-Host 'Simulated/static and cross-platform checks on this host:'
  Write-Host ('  cd platform-core; bash ' + (Join-Path $PSScriptRoot 'verify-macos.sh'))
  exit 2
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$testDir = Join-Path $root 'core\test\platform\windows\resilience'
if (-not (Test-Path -LiteralPath $testDir -PathType Container)) {
  Stop-Check ("test directory missing: " + $testDir) 3
}
$requiredFiles = @(
  'simulation.test.js',
  'files.test.js',
  'transport.test.js',
  'recovery.test.js',
  'cooperation.test.js',
  'native.test.js',
  'static.test.js',
  'support.cjs',
  'probe.cjs',
  'stubborn-child.cjs'
)
foreach ($name in $requiredFiles) {
  $full = Join-Path $testDir $name
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Stop-Check ("required test file missing: " + $full) 7
  }
}
$sourceFiles = @(
  'core\l0\cli.mjs',
  'core\src\l0\daemon.js',
  'core\src\platform\windows\index.js',
  'core\src\platform\windows\adapter\index.js',
  'core\src\platform\windows\adapter\controller.js',
  'core\src\platform\windows\clients.js',
  'core\src\platform\windows\runtime\pipe.js',
  'core\src\platform\windows\runtime\process.js',
  'core\src\platform\windows\runtime\lock.js',
  'core\src\platform\windows\runtime\security.js',
  'skylore.ps1',
  'docs\platform\OS-06-windows.md'
)
foreach ($name in $sourceFiles) {
  $full = Join-Path $root $name
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Stop-Check ("required delivery file missing: " + $full) 7
  }
}
foreach ($name in @('README.md', 'verify.ps1', 'manifest.sha256')) {
  $full = Join-Path $PSScriptRoot $name
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Stop-Check ("required evidence file missing: " + $full) 7
  }
}

$expectedTests = 18
$expectedPass = 18
$requiredTests = @(
  'simulated Windows controllers: concurrent starts elect one owner and leave independent homes and processes parallel',
  'simulated Windows named pipe: lost frames, bad auth and partial writes keep one dispatch and clean ownership',
  'file alias conflicts exclude hard links, directory links and case aliases across project roots after index reload',
  'a caller lost after writing a request frame recovers only through its receipt',
  'projects and tasks stay isolated across worker restart with sessions and receipts preserved',
  'real fixture worker crash at accepted preserves delivery identity over two restarts',
  'real fixture worker crash at claimed preserves delivery identity over two restarts',
  'real fixture worker crash at received preserves delivery identity over two restarts',
  'real fixture worker crash at work-committed preserves delivery identity over two restarts',
  'early ACP exit after initialize preserves the unresolved attempt and its original session',
  'controller death disconnects its worker, reaps an unresponsive ACP client and preserves uncertainty',
  'scheduler serializes a shared file while a disjoint writer runs concurrently',
  'session permissions inherit project defaults and member overrides with no new tool or approval limits',
  'a scoped revision consumes the prior verified result without repeating an independent step',
  'native Windows: background single instance, ACL-protected records, named pipe auth and lock conflict',
  'native Windows: PowerShell source entry runs isolated fixture lifecycle and preserves completed results across restart',
  'OS-06 Windows verification entry stays ASCII and lists every delivered test',
  'OS-06 deliverable manifest matches current files without stale entries'
)

$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $nodeCommand) { $nodeCommand = Get-Command node -ErrorAction SilentlyContinue }
if (-not $nodeCommand) { Stop-Check 'node >=24 is required but node was not found in PATH' 4 }
$nodeExe = $nodeCommand.Path
if (-not $nodeExe) { $nodeExe = $nodeCommand.Source }
$nodeVersion = (& $nodeExe -p "process.versions.node").Trim()
$major = 0
[void][int]::TryParse(($nodeVersion.Split('.')[0]), [ref]$major)
if ($major -lt 24) { Stop-Check ("Node >=24 is required; found " + $nodeVersion) 5 }

$psVersion = $PSVersionTable.PSVersion.ToString()
if ($PSVersionTable.PSVersion.Major -lt 5) { Stop-Check ("Windows PowerShell 5.1+ is required; found " + $psVersion) 6 }

$files = @(Get-ChildItem -LiteralPath $testDir -Filter '*.test.js' | Sort-Object Name | ForEach-Object { $_.FullName })
if ($files.Count -ne 7) { Stop-Check ("expected 7 test files in " + $testDir + ", found " + $files.Count) 7 }

$tempRoot = [System.IO.Path]::GetTempPath()
$beforeTemp = @(Get-ChildItem -LiteralPath $tempRoot -Filter 'skylore-os06w-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })

Write-Host ("CHECKPOINT 1/5 native Windows confirmed (OS=" + $env:OS + ")")
Write-Host ("CHECKPOINT 2/5 node=" + $nodeVersion + " powershell=" + $psVersion + " testFiles=" + $files.Count + " requiredTests=" + $requiredTests.Count)
Write-Host 'CHECKPOINT 3/5 running OS-06 Windows resilience tests (TAP)...'

$rawOutput = @()
$testCode = 0
$previousPreference = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
  $rawOutput = & $nodeExe --test --test-concurrency=1 --test-reporter=tap @files 2>&1
  $testCode = $LASTEXITCODE
} finally {
  $ErrorActionPreference = $previousPreference
}
$lines = @()
foreach ($item in @($rawOutput)) {
  if ($null -eq $item) { continue }
  if ($item -is [System.Management.Automation.ErrorRecord]) {
    $lines += $item.ToString()
  } else {
    $lines += [string]$item
  }
}
foreach ($line in $lines) { Write-Host $line }

if ($testCode -ne 0) {
  $exitCode = 10
  if ($testCode -gt 0 -and $testCode -lt 256) { $exitCode = $testCode }
  Stop-Check ("OS-06 Windows resilience test process exited with code " + $testCode) $exitCode
}

$tapText = ($lines -join "`n")
$counts = @{}
foreach ($key in @('tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo')) {
  $match = [regex]::Match($tapText, '(?m)^# ' + [regex]::Escape($key) + ' (\d+)\s*$')
  if (-not $match.Success) {
    Stop-Check ("TAP summary missing '# " + $key + " <count>'; cannot verify results") 11
  }
  $counts[$key] = [int]$match.Groups[1].Value
}
$tests = $counts['tests']
$pass = $counts['pass']
$fail = $counts['fail']
$cancelled = $counts['cancelled']
$skipped = $counts['skipped']
$todo = $counts['todo']
Write-Host ("TAP parsed counts: tests=" + $tests + " pass=" + $pass + " fail=" + $fail + " skipped=" + $skipped + " cancelled=" + $cancelled + " todo=" + $todo)

if ($fail -ne 0 -or $cancelled -ne 0 -or $todo -ne 0) {
  Stop-Check ("tests did not all pass: fail=" + $fail + " cancelled=" + $cancelled + " todo=" + $todo) 12
}
if ($skipped -ne 0) {
  Stop-Check ("tests were skipped: skipped=" + $skipped + "; native Windows requires 0 skipped") 13
}
if ($tests -ne $expectedTests) {
  Stop-Check ("expected " + $expectedTests + " tests but TAP reported tests=" + $tests) 14
}
if ($pass -ne $expectedPass -or $pass -ne $tests) {
  Stop-Check ("expected " + $expectedPass + " passing tests but TAP reported pass=" + $pass + " tests=" + $tests) 15
}

$passedNames = @{}
$skippedNames = @{}
foreach ($line in $lines) {
  $match = [regex]::Match($line, '^ok \d+ - (.+?)(?: # (SKIP|TODO)(?: .*)?)?\s*$')
  if (-not $match.Success) { continue }
  $name = $match.Groups[1].Value.Trim()
  if ($match.Groups[2].Success) {
    $skippedNames[$name] = $true
  } else {
    $passedNames[$name] = $true
  }
}
foreach ($name in $requiredTests) {
  if (-not $passedNames.ContainsKey($name)) {
    $why = 'missing or failed'
    if ($skippedNames.ContainsKey($name)) { $why = 'skipped' }
    Stop-Check ("required test not passed (" + $why + "): " + $name) 16
  }
}

$afterTemp = @(Get-ChildItem -LiteralPath $tempRoot -Filter 'skylore-os06w-*' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
$leftover = @()
foreach ($name in $afterTemp) {
  if ($beforeTemp -notcontains $name) { $leftover += $name }
}
if ($leftover.Count -ne 0) {
  Stop-Check ("temporary runner directories were not cleaned up: " + ($leftover -join ', ')) 17
}
Write-Host ("CHECKPOINT 4/5 temporary runner directories cleaned: newLeftovers=0")

Write-Host ("CHECKPOINT 5/5 PASS: tests=" + $tests + " pass=" + $pass + " fail=" + $fail + " skipped=" + $skipped + " cancelled=" + $cancelled + " todo=" + $todo + " requiredTests=" + $requiredTests.Count + " on native Windows")
exit 0
