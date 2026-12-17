# OS-03 native Windows verification entry (ASCII-only for Windows PowerShell 5.1).
# Run this file with Windows PowerShell 5.1 from any directory using its full path.
# The script parses the TAP summary and explicit required test names: a missing
# required file/test, a skipped test, or a failing test can never report PASS.
param()
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

function Stop-Check([string]$message, [int]$code) {
  Write-Host ("FAIL: " + $message)
  exit $code
}

$isNativeWindows = ($env:OS -eq 'Windows_NT') -and ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
if (-not $isNativeWindows) {
  Write-Host 'NOT RUN: OS-03 native tests require a native Windows host.'
  Write-Host 'Simulated/static tests on this host:'
  Write-Host '  cd platform-core; node --test --test-concurrency=1 core/test/platform/windows/runtime/*.test.js'
  exit 2
}

$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$testDir = Join-Path $root 'core\test\platform\windows\runtime'
if (-not (Test-Path -LiteralPath $testDir -PathType Container)) {
  Stop-Check ("test directory missing: " + $testDir) 3
}

$requiredFiles = @(
  'background.test.js',
  'contract.test.js',
  'lock.test.js',
  'native.test.js',
  'paths.test.js',
  'pipe.test.js',
  'process.test.js',
  'scripts.test.js',
  'security.test.js'
)
foreach ($name in $requiredFiles) {
  $full = Join-Path $testDir $name
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
    Stop-Check ("required test file missing: " + $full) 7
  }
}

$expectedTests = 71
$expectedPass = 71
$requiredTests = @(
  'native Windows: private directories, files and ACL verification',
  'native Windows: lock contention, crash stale verification and orphan preservation',
  'native Windows: named pipe auth, framing and concurrent requests',
  'native Windows: background start, process tree reclaim and unrelated process protection',
  'native Windows: OS-01 contract adapter surface',
  'concurrent stale takeover: only one OS process wins and a new live lock is never moved',
  'stale takeover claim left by a dead reaper is superseded without deleting the lock',
  'contract exclusively binds home, instance id and process creation time',
  'contract launch spawns the daemon detached and hidden with only the supplied env',
  'contract tracks first creation time and reclaims the held tree without partial success',
  'verifyController checks lock home, instance, PID and CreationDate before credentials',
  'a lock with malformed CreationDate evidence is never treated as stale or reclaimed',
  'terminateTree fails closed when a descendant CreationDate is missing and kills nothing',
  'terminateTree reclaims a descendant that appears in the final pre-root snapshot',
  'simulated ACL model does not depend on POSIX process.getuid or mode bits'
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
if ($files.Count -lt $requiredFiles.Count) { Stop-Check ("expected at least " + $requiredFiles.Count + " test files in " + $testDir + ", found " + $files.Count) 7 }

Write-Host ("CHECKPOINT 1/4 native Windows confirmed (OS=" + $env:OS + ")")
Write-Host ("CHECKPOINT 2/4 node=" + $nodeVersion + " powershell=" + $psVersion + " testFiles=" + $files.Count + " requiredTests=" + $requiredTests.Count)
Write-Host 'CHECKPOINT 3/4 running OS-03 static/simulated + native Windows tests (TAP)...'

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
  Stop-Check ("OS-03 test process exited with code " + $testCode) $exitCode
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
