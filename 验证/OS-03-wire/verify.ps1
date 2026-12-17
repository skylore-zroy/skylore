# OS-03-wire native Windows verification entry (ASCII-only for Windows PowerShell 5.1).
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
  Write-Host 'NOT RUN: OS-03-wire native tests require a native Windows host.'
  Write-Host 'Simulated/static tests on this host:'
  Write-Host '  cd platform-core; node --test --test-concurrency=1 core/test/platform/windows/contract/*.test.js'
  exit 2
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$testDir = Join-Path $root 'core\test\platform\windows\contract'
if (-not (Test-Path -LiteralPath $testDir -PathType Container)) {
  Stop-Check ("test directory missing: " + $testDir) 3
}
$requiredFiles = @(
  'entry.test.js',
  'lifecycle.test.js',
  'errors.test.js',
  'native.test.js',
  'support.cjs',
  'fixtures\controller-exit.cjs'
)
foreach ($name in $requiredFiles) {
  $full = Join-Path $testDir $name
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Stop-Check ("required test file missing: " + $full) 7
  }
}
$sourceFiles = @(
  'core\src\platform\windows\index.js',
  'core\src\platform\windows\adapter\index.js',
  'core\src\platform\windows\adapter\controller.js',
  'core\src\platform\windows\adapter\client.js',
  'core\src\platform\windows\adapter\record.js',
  'docs\platform\OS-03-wire.md'
)
foreach ($name in $sourceFiles) {
  $full = Join-Path $root $name
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Stop-Check ("required delivery file missing: " + $full) 7
  }
}

$expectedTests = 13
$expectedPass = 13
$requiredTests = @(
  'Windows entry flat-exports the full OS-01 contract and OS-05 clients without this binding',
  'Windows platform modules never load shared local, Store, Host or connect modules',
  'public selector loads windows/index.js on win32 and only falls back when it is absent',
  'wired entry launch spawns the daemon detached with only the supplied environment',
  'authentication failures reject wrong secret/instance and malformed requests before dispatch',
  'endpoint and controller identity checks reject tampering, dead/reused or unconfirmable owners before connect',
  'missing or corrupt endpoint records fail before any connection',
  'stop never deletes a modified or unverifiable lock and reports release failure',
  'wired controller starts, serves receipt/status requests and quits releasing lock and endpoint',
  'contending controller fails LOCKED without deleting valid lock or killing unrelated processes',
  'controller process exit cleanup removes only its own endpoint and lock',
  'native Windows: wired controller start/request/receipt/status/quit with identity checks',
  'native Windows: shared CLI start/status/hello/quit uses the public Windows entry'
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
if ($files.Count -ne 4) { Stop-Check ("expected 4 test files in " + $testDir + ", found " + $files.Count) 7 }

Write-Host ("CHECKPOINT 1/4 native Windows confirmed (OS=" + $env:OS + ")")
Write-Host ("CHECKPOINT 2/4 node=" + $nodeVersion + " powershell=" + $psVersion + " testFiles=" + $files.Count + " requiredTests=" + $requiredTests.Count)
Write-Host 'CHECKPOINT 3/4 running OS-03-wire simulated + native Windows tests (TAP)...'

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
  Stop-Check ("OS-03-wire test process exited with code " + $testCode) $exitCode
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

Write-Host ("CHECKPOINT 4/4 PASS: tests=" + $tests + " pass=" + $pass + " fail=" + $fail + " skipped=" + $skipped + " cancelled=" + $cancelled + " todo=" + $todo + " requiredTests=" + $requiredTests.Count + " on native Windows")
exit 0
