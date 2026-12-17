# OS-07 one-click native Windows verification entry (ASCII-only for Windows
# PowerShell 5.1). Run from the platform-core root or any directory:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\verify-windows.ps1
# It refuses non-Windows hosts instead of reporting simulated results, runs
# the shared test catalog, OS-06 resilience, OS-07 regression and the installed
# full business chain, and writes redacted evidence with explicit exit codes.
[CmdletBinding()]
param(
  [string]$EvidenceDir = ''
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $utf8NoBom } catch {}
$OutputEncoding = $utf8NoBom

$isNativeWindows = ($env:OS -eq 'Windows_NT') -and ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
if (-not $isNativeWindows) {
  Write-Host 'NOT RUN: OS-07 native Windows verification requires a native Windows host.'
  Write-Host 'Native Windows tests, installer/uninstaller and named-pipe checks were not executed.'
  Write-Host 'No simulated result is reported as native Windows passing.'
  Write-Host 'Local macOS host verification (static, simulated and shared-path; native skipped):'
  $verifyLabel = [string]([char]0x9A8C) + [string]([char]0x8BC1)
  Write-Host ('  cd platform-core; bash ' + $verifyLabel + '/OS-07-windows/verify-macos.sh')
  exit 2
}

$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$verifyDirName = [string]([char]0x9A8C) + [string]([char]0x8BC1)
$verifyParent = Join-Path $root $verifyDirName
$evidenceParent = Join-Path $verifyParent 'OS-07-windows'

$script:RootPath = $root
$script:StartedAt = (Get-Date).ToString('o')
$script:Checkpoint = 'CHECKPOINT 1/6'
$script:Checks = New-Object System.Collections.ArrayList
$script:Suites = New-Object System.Collections.ArrayList
$script:Failure = $null
$script:Info = @{ host = 'native-windows'; osVersion = [System.Environment]::OSVersion.VersionString }
if ($EvidenceDir) {
  $script:EvidenceDir = [System.IO.Path]::GetFullPath($EvidenceDir)
} else {
  if (-not (Test-Path -LiteralPath $evidenceParent -PathType Container)) {
    [void](New-Item -ItemType Directory -Path $evidenceParent -Force)
  }
  $suffix = ([guid]::NewGuid().ToString('N')).Substring(0, 6)
  while (Test-Path -LiteralPath (Join-Path $evidenceParent ('run.' + $suffix))) {
    $suffix = ([guid]::NewGuid().ToString('N')).Substring(0, 6)
  }
  $script:EvidenceDir = Join-Path $evidenceParent ('run.' + $suffix)
}
[void](New-Item -ItemType Directory -Path $script:EvidenceDir -Force)

$requiredDeliveryFiles = @(
  'verify-windows.ps1',
  'skylore.ps1',
  'skylore.cmd',
  'core/l0/cli.mjs',
  'core/src/l0/daemon.js',
  'core/src/l0/worker.js',
  'core/src/l0/worker-guard.js',
  'core/src/l0/supervisor.js',
  'core/src/platform/index.js',
  'core/src/platform/windows/index.js',
  'core/src/platform/windows/clients.js',
  'core/src/platform/windows/adapter/index.js',
  'core/src/platform/windows/adapter/controller.js',
  'core/src/platform/windows/adapter/client.js',
  'core/src/platform/windows/adapter/record.js',
  'core/src/platform/windows/runtime/index.js',
  'core/src/platform/windows/runtime/pipe.js',
  'core/src/platform/windows/runtime/lock.js',
  'core/src/platform/windows/runtime/process.js',
  'core/src/platform/windows/runtime/security.js',
  'core/src/platform/windows/runtime/contract.js',
  'core/src/platform/windows/runtime/adapters.js',
  'core/src/platform/windows/runtime/background.js',
  'core/src/platform/windows/runtime/paths.js',
  'core/src/platform/windows/runtime/powershell.js',
  'core/src/platform/windows/runtime/scripts.js',
  'core/src/platform/windows/runtime/errors.js',
  'core/tools/windows/install-entry.ps1',
  'core/tools/windows/uninstall-entry.ps1',
  'core/skills/skylore/references/windows.md',
  'core/tools/test/run.cjs',
  'core/tools/test/catalog.cjs',
  'core/tools/test/results.cjs',
  'core/tools/test/platform.tsv',
  'core/tools/test/os01.tsv',
  'core/test/platform/common/lifecycle.test.js',
  'core/test/platform/common/scheduling.test.js',
  'core/test/platform/windows/installation/static.test.js',
  'core/test/platform/windows/installation/native.test.js',
  'core/test/platform/windows/clients/clients.test.js',
  'core/test/platform/windows/clients/native.test.js',
  'core/test/platform/windows/clients/install.test.js',
  'core/test/platform/windows/contract/entry.test.js',
  'core/test/platform/windows/contract/lifecycle.test.js',
  'core/test/platform/windows/contract/errors.test.js',
  'core/test/platform/windows/contract/native.test.js',
  'core/test/platform/windows/runtime/background.test.js',
  'core/test/platform/windows/runtime/contract.test.js',
  'core/test/platform/windows/runtime/lock.test.js',
  'core/test/platform/windows/runtime/native.test.js',
  'core/test/platform/windows/runtime/paths.test.js',
  'core/test/platform/windows/runtime/pipe.test.js',
  'core/test/platform/windows/runtime/process.test.js',
  'core/test/platform/windows/runtime/scripts.test.js',
  'core/test/platform/windows/runtime/security.test.js',
  'docs/platform/OS-07-windows.md'
)

$resilienceFiles = @(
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

$regressionFiles = @(
  'chain.test.js',
  'native.test.js',
  'static.test.js',
  'support.cjs',
  'probe.cjs'
)

$requiredResilienceTests = @(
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

$requiredRegressionTests = @(
  'fixture CLI chain runs concurrent starts, isolated projects, dispatch, item review, revise, delivery, restart and quit',
  'native Windows: installed entry runs full isolated chain with install, concurrent start, pipe probe, clients, dispatch, review revise, delivery, quit and uninstall',
  'OS-07 Windows verification entry stays ASCII and lists every delivered test and required business steps',
  'OS-07 full-chain tests isolate temporary installs, Chinese paths and owned process cleanup',
  'OS-07 deliverable manifest matches current files without stale entries'
)

function Replace-TextIgnoreCase([string]$text, [string]$needle, [string]$replacement) {
  if (-not $needle) { return $text }
  return [regex]::Replace($text, [regex]::Escape($needle), $replacement,
    [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
}

function Redact-Text([string]$text) {
  if ($null -eq $text) { return '' }
  $value = $text
  $value = [regex]::Replace($value, '(?i)("secret"\s*:\s*")[0-9a-f]{16,}(")', '$1[REDACTED]$2')
  $value = [regex]::Replace($value, '(?i)\b(secret|auth|token|password|credential|authorization)\b(\s*[:=]\s*)["'']?[A-Za-z0-9._-]{12,}["'']?', '$1$2[REDACTED]')
  if ($env:LOCALAPPDATA) { $value = Replace-TextIgnoreCase $value $env:LOCALAPPDATA '<LOCALAPPDATA>' }
  if ($env:APPDATA) { $value = Replace-TextIgnoreCase $value $env:APPDATA '<APPDATA>' }
  if ($env:TEMP) { $value = Replace-TextIgnoreCase $value $env:TEMP '<TEMP>' }
  if ($env:TMP) { $value = Replace-TextIgnoreCase $value $env:TMP '<TEMP>' }
  if ($env:USERPROFILE) { $value = Replace-TextIgnoreCase $value $env:USERPROFILE '<USERPROFILE>' }
  if ($env:HOME) { $value = Replace-TextIgnoreCase $value $env:HOME '<HOME>' }
  if ($script:RootPath) { $value = Replace-TextIgnoreCase $value $script:RootPath '<REPO>' }
  return $value
}

function Get-Sha256Hex([string]$path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($path)
    try { $bytes = $sha.ComputeHash($stream) } finally { $stream.Dispose() }
    return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
  } finally {
    $sha.Dispose()
  }
}

function Save-EvidenceText([string]$name, [string]$text) {
  $safe = Redact-Text $text
  $target = Join-Path $script:EvidenceDir $name
  [System.IO.File]::WriteAllText($target, $safe, $utf8NoBom)
}

function Add-Check([string]$name, [bool]$ok, [string]$detail = '') {
  [void]$script:Checks.Add(@{ name = $name; ok = $ok; detail = (Redact-Text $detail) })
}

function Invoke-CapturedProcess([string]$file, [string[]]$arguments) {
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $raw = @()
  $exitCode = 0
  try {
    $raw = & $file @arguments 2>&1
    $exitCode = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $previous
  }
  $lines = New-Object System.Collections.Generic.List[string]
  foreach ($item in @($raw)) {
    if ($null -eq $item) { continue }
    if ($item -is [System.Management.Automation.ErrorRecord]) {
      [void]$lines.Add($item.ToString())
    } else {
      [void]$lines.Add([string]$item)
    }
  }
  return [pscustomobject]@{ Code = $exitCode; Lines = $lines.ToArray() }
}

function Get-TempNames {
  $temp = [System.IO.Path]::GetTempPath()
  $patterns = @('skylore-os03-*', 'skylore-os03w-*', 'skylore-os05-*', 'skylore-os06-*',
    'skylore-os06w-*', 'skylore-os07-*', 'sky07-*')
  $found = @{}
  foreach ($pattern in $patterns) {
    Get-ChildItem -LiteralPath $temp -Filter $pattern -Force -ErrorAction SilentlyContinue |
      ForEach-Object { $found[$_.Name] = $true }
  }
  return $found
}

function Get-CategorySummary {
  $staticTests = 0
  $simulatedTests = 0
  $sharedHostTests = 0
  $nativeWindowsTests = 0
  $catalogCommon = 0
  $catalogSim = 0
  $catalogNative = 0
  foreach ($suite in @($script:Suites)) {
    if ($suite.name -eq 'catalog') {
      $catalogCommon = [int]$suite.layers.common.passed
      $catalogSim = [int]$suite.layers.windowsSim.passed
      $catalogNative = [int]$suite.layers.windows.passed
      continue
    }
    foreach ($title in @($suite.passedTitles)) {
      if ($title -match '^native Windows:') { $nativeWindowsTests++ }
      elseif ($title -match '^OS-0[567] ') { $staticTests++ }
      elseif ($title -match '^simulated Windows') { $simulatedTests++ }
      else { $sharedHostTests++ }
    }
  }
  $checkTotal = @($script:Checks).Count
  $checkPassed = @($script:Checks | Where-Object { $_.ok }).Count
  return [ordered]@{
    staticChecks = [ordered]@{ total = $checkTotal; passed = $checkPassed; failed = ($checkTotal - $checkPassed) }
    staticTests = [ordered]@{ total = $staticTests; passed = $staticTests; failed = 0 }
    simulatedTests = [ordered]@{ total = ($simulatedTests + $catalogSim); passed = ($simulatedTests + $catalogSim); failed = 0; note = 'includes catalog windows-sim layer (simulated and static checks)' }
    sharedHostTests = [ordered]@{ total = ($sharedHostTests + $catalogCommon); passed = ($sharedHostTests + $catalogCommon); failed = 0 }
    nativeWindowsTests = [ordered]@{ total = ($nativeWindowsTests + $catalogNative); passed = ($nativeWindowsTests + $catalogNative); failed = 0 }
    skipped = [ordered]@{ total = 0; reportedAsPassed = 0 }
    notRun = [ordered]@{ total = 0; reportedAsPassed = 0 }
  }
}

function Write-EvidenceSummary {
  if (-not $script:EvidenceDir) { return }
  $status = 'pass'
  if ($script:Failure) { $status = 'fail' }
  $summary = [ordered]@{
    kind = 'skylore-os07-windows-verification'
    status = $status
    checkpoint = $script:Checkpoint
    startedAt = $script:StartedAt
    finishedAt = (Get-Date).ToString('o')
    host = $script:Info
    repoRoot = '<REPO>'
    evidenceDir = '<EVIDENCE>'
    checks = @($script:Checks)
    suites = @($script:Suites)
    categories = Get-CategorySummary
    skipped = @()
    notRun = @()
    failure = $script:Failure
    redaction = 'secret/auth/token values and user profile/temp/repo paths are redacted; no credentials or raw message bodies are recorded'
  }
  $json = $summary | ConvertTo-Json -Depth 8
  [System.IO.File]::WriteAllText((Join-Path $script:EvidenceDir 'summary.json'), $json, $utf8NoBom)
}

function Stop-Check([string]$message, [int]$code) {
  $script:Failure = @{ checkpoint = $script:Checkpoint; message = (Redact-Text $message); code = $code }
  Write-Host ('FAIL: ' + $script:Checkpoint + ' ' + $message)
  try { Write-EvidenceSummary } catch {}
  Write-Host ('Evidence: ' + $script:EvidenceDir)
  exit $code
}

function Invoke-DirectSuite([string]$name, [string]$directory, [string[]]$files,
  [int]$expectedTests, [string[]]$requiredTests, [int]$failCode) {
  $paths = @()
  foreach ($file in $files) {
    $full = Join-Path $directory $file
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Stop-Check ('missing suite file: ' + $file) 7
    }
    $paths += $full
  }
  $nodeArgs = @('--test', '--test-concurrency=1', '--test-reporter=tap') + $paths
  $result = Invoke-CapturedProcess $nodeExe $nodeArgs
  Save-EvidenceText ($name + '.tap') ($result.Lines -join "`n")
  $tapText = $result.Lines -join "`n"
  $counts = @{}
  foreach ($key in @('tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo')) {
    $match = [regex]::Match($tapText, '(?m)^# ' + [regex]::Escape($key) + ' (\d+)\s*$')
    if (-not $match.Success) {
      Stop-Check ('suite ' + $name + ' TAP summary missing # ' + $key + ' <count>') 14
    }
    $counts[$key] = [int]$match.Groups[1].Value
  }
  $passedNames = @{}
  $skippedNames = @{}
  foreach ($line in $result.Lines) {
    $match = [regex]::Match($line, '^ok \d+ - (.+?)(?: # (SKIP|TODO)(?: .*)?)?\s*$')
    if (-not $match.Success) { continue }
    $title = $match.Groups[1].Value.Trim()
    if ($match.Groups[2].Success) { $skippedNames[$title] = $true }
    else { $passedNames[$title] = $true }
  }
  $record = @{
    name = $name
    directory = $name
    files = @($files)
    exitCode = $result.Code
    tests = $counts['tests']
    pass = $counts['pass']
    fail = $counts['fail']
    skipped = $counts['skipped']
    cancelled = $counts['cancelled']
    todo = $counts['todo']
    passedTitles = @($passedNames.Keys)
    evidence = ($name + '.tap')
  }
  [void]$script:Suites.Add($record)
  if ($result.Code -ne 0 -or $counts['fail'] -ne 0 -or $counts['cancelled'] -ne 0 -or $counts['todo'] -ne 0) {
    foreach ($line in $result.Lines) {
      if ($line -match '^not ok ') { Write-Host $line }
    }
    Stop-Check ('suite ' + $name + ' failed: exit=' + $result.Code + ' tests=' + $counts['tests'] +
      ' pass=' + $counts['pass'] + ' fail=' + $counts['fail'] + ' skipped=' + $counts['skipped'] +
      ' cancelled=' + $counts['cancelled'] + ' todo=' + $counts['todo']) $failCode
  }
  if ($counts['skipped'] -ne 0) {
    Stop-Check ('suite ' + $name + ' reported skipped=' + $counts['skipped'] +
      '; native Windows requires 0 skipped') 13
  }
  if ($counts['tests'] -ne $expectedTests) {
    Stop-Check ('suite ' + $name + ' expected tests=' + $expectedTests +
      ' but TAP reported tests=' + $counts['tests']) 14
  }
  if ($counts['pass'] -ne $expectedTests -or $counts['pass'] -ne $counts['tests']) {
    Stop-Check ('suite ' + $name + ' expected pass=' + $expectedTests +
      ' but TAP reported pass=' + $counts['pass'] + ' tests=' + $counts['tests']) 14
  }
  $missing = @()
  foreach ($required in $requiredTests) {
    if (-not $passedNames.ContainsKey($required)) {
      $why = 'missing or failed'
      if ($skippedNames.ContainsKey($required)) { $why = 'skipped' }
      $missing += ($why + ': ' + $required)
    }
  }
  if ($missing.Count -gt 0) {
    Stop-Check ('suite ' + $name + ' required tests not passed: ' + ($missing -join '; ')) 15
  }
  return $record
}

Push-Location -LiteralPath $root
try {
  $nodeCommand = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $nodeCommand) { $nodeCommand = Get-Command node -ErrorAction SilentlyContinue }
  if (-not $nodeCommand) { Stop-Check 'node >=24 is required but node was not found in PATH' 4 }
  $nodeExe = $nodeCommand.Path
  if (-not $nodeExe) { $nodeExe = $nodeCommand.Source }
  $nodeVersion = (& $nodeExe -p 'process.versions.node' 2>$null | Out-String).Trim()
  if ($LASTEXITCODE -ne 0 -or -not $nodeVersion) { Stop-Check 'node could not be executed' 4 }
  $nodeMajor = 0
  [void][int]::TryParse(($nodeVersion.Split('.')[0]), [ref]$nodeMajor)
  if ($nodeMajor -lt 24) { Stop-Check ('Node >=24 is required; found ' + $nodeVersion) 5 }

  $hostPsVersion = $PSVersionTable.PSVersion.ToString()
  if ($PSVersionTable.PSVersion.Major -lt 5) {
    Stop-Check ('Windows PowerShell 5.1+ is required; found ' + $hostPsVersion) 6
  }
  $systemRootDir = $env:SystemRoot
  if (-not $systemRootDir) { $systemRootDir = 'C:\Windows' }
  $systemPs = Join-Path $systemRootDir 'System32\WindowsPowerShell\v1.0\powershell.exe'
  if (-not (Test-Path -LiteralPath $systemPs -PathType Leaf)) {
    Stop-Check 'Windows PowerShell 5.1 was not found' 6
  }
  $systemPsVersion = ((& $systemPs -NoLogo -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()') -join '').Trim()
  if ($LASTEXITCODE -ne 0 -or -not $systemPsVersion.StartsWith('5.1')) {
    Stop-Check ('Windows PowerShell 5.1 is required; found ' + $systemPsVersion) 6
  }
  $script:Info.node = $nodeVersion
  $script:Info.powershell = $hostPsVersion
  $script:Info.systemPowerShell = $systemPsVersion
  Write-Host ('CHECKPOINT 1/6 native Windows confirmed node=' + $nodeVersion + ' powershell=' + $systemPsVersion)
  $script:Checkpoint = 'CHECKPOINT 2/6'

  foreach ($relative in $requiredDeliveryFiles) {
    $full = Join-Path $root ($relative -replace '/', '\')
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      Stop-Check ('required delivery file missing: ' + $relative) 7
    }
  }
  $resilienceDir = Join-Path $root 'core\test\platform\windows\resilience'
  $regressionDir = Join-Path $root 'core\test\platform\windows\regression'
  if (-not (Test-Path -LiteralPath $resilienceDir -PathType Container)) {
    Stop-Check ('test directory missing: ' + $resilienceDir) 3
  }
  if (-not (Test-Path -LiteralPath $regressionDir -PathType Container)) {
    Stop-Check ('test directory missing: ' + $regressionDir) 3
  }
  foreach ($file in $resilienceFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $resilienceDir $file) -PathType Leaf)) {
      Stop-Check ('required OS-06 test file missing: ' + $file) 7
    }
  }
  foreach ($file in $regressionFiles) {
    if (-not (Test-Path -LiteralPath (Join-Path $regressionDir $file) -PathType Leaf)) {
      Stop-Check ('required OS-07 test file missing: ' + $file) 7
    }
  }
  foreach ($name in @('README.md', 'verify-macos.sh', 'manifest.sha256')) {
    if (-not (Test-Path -LiteralPath (Join-Path $evidenceParent $name) -PathType Leaf)) {
      Stop-Check ('required evidence file missing: ' + $name) 7
    }
  }
  $resilienceTestFiles = @(Get-ChildItem -LiteralPath $resilienceDir -Filter '*.test.js' | Sort-Object Name)
  $regressionTestFiles = @(Get-ChildItem -LiteralPath $regressionDir -Filter '*.test.js' | Sort-Object Name)
  if ($resilienceTestFiles.Count -ne 7) {
    Stop-Check ('expected 7 resilience test files, found ' + $resilienceTestFiles.Count) 7
  }
  if ($regressionTestFiles.Count -ne 3) {
    Stop-Check ('expected 3 regression test files, found ' + $regressionTestFiles.Count) 7
  }
  Write-Host ('PREFLIGHT files confirmed resilienceTests=' +
    $resilienceTestFiles.Count + ' regressionTests=' + $regressionTestFiles.Count)

  $beforeTemp = Get-TempNames
  $script:Info.tempBeforeCount = $beforeTemp.Count
  $env:SKYLORE_OS07_EVIDENCE = $script:EvidenceDir

  $psScripts = @()
  foreach ($candidate in @(
    (Join-Path $root 'verify-windows.ps1'),
    (Join-Path $root 'skylore.ps1'),
    (Join-Path $root 'core\tools\windows\install-entry.ps1'),
    (Join-Path $root 'core\tools\windows\uninstall-entry.ps1'))) {
    if (Test-Path -LiteralPath $candidate -PathType Leaf) { $psScripts += $candidate }
  }
  if (Test-Path -LiteralPath $verifyParent -PathType Container) {
    $psScripts += @(Get-ChildItem -LiteralPath $verifyParent -Recurse -Filter '*.ps1' -File |
      Where-Object { $_.FullName -notlike ($script:EvidenceDir + '*') } |
      ForEach-Object { $_.FullName })
  }
  $asciiFailures = @()
  foreach ($file in ($psScripts | Sort-Object -Unique)) {
    $text = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
    if ([regex]::IsMatch($text, '[^\x00-\x7F]')) { $asciiFailures += (Split-Path -Leaf $file) }
  }
  Add-Check 'powershell-ASCII' ($asciiFailures.Count -eq 0) ('checked=' + @($psScripts | Sort-Object -Unique).Count + ' nonAscii=' + ($asciiFailures -join ','))
  if ($asciiFailures.Count -gt 0) {
    Stop-Check ('PowerShell scripts must stay ASCII: ' + ($asciiFailures -join ', ')) 8
  }

  $jsFiles = New-Object System.Collections.ArrayList
  foreach ($dir in @($resilienceDir, $regressionDir)) {
    foreach ($item in @(Get-ChildItem -LiteralPath $dir -File | Where-Object { $_.Extension -eq '.js' -or $_.Extension -eq '.cjs' })) {
      [void]$jsFiles.Add($item.FullName)
    }
  }
  $windowsSrc = Join-Path $root 'core\src\platform\windows'
  if (Test-Path -LiteralPath $windowsSrc -PathType Container) {
    foreach ($item in @(Get-ChildItem -LiteralPath $windowsSrc -Recurse -File -Filter '*.js')) {
      [void]$jsFiles.Add($item.FullName)
    }
  }
  [void]$jsFiles.Add((Join-Path $root 'core\l0\cli.mjs'))
  $syntaxFailures = @()
  foreach ($file in @($jsFiles | Sort-Object -Unique)) {
    $check = Invoke-CapturedProcess $nodeExe @('--check', $file)
    if ($check.Code -ne 0) { $syntaxFailures += ((Split-Path -Leaf $file) + ': ' + ($check.Lines -join ' ')) }
  }
  Add-Check 'js-syntax' ($syntaxFailures.Count -eq 0) ('checked=' + @($jsFiles | Sort-Object -Unique).Count + ' failures=' + $syntaxFailures.Count)
  if ($syntaxFailures.Count -gt 0) {
    Stop-Check ('JavaScript syntax check failed: ' + ($syntaxFailures -join '; ')) 8
  }

  $manifestPath = Join-Path $evidenceParent 'manifest.sha256'
  $manifestText = [System.IO.File]::ReadAllText($manifestPath, [System.Text.Encoding]::UTF8)
  $manifestKeys = @{}
  $manifestFailures = @()
  $manifestCount = 0
  foreach ($line in ($manifestText -split '\r?\n')) {
    if (-not $line.Trim()) { continue }
    $match = [regex]::Match($line, '^([0-9a-f]{64})  (.+)$')
    if (-not $match.Success) { $manifestFailures += ('malformed line: ' + $line); continue }
    $hash = $match.Groups[1].Value
    $relative = $match.Groups[2].Value
    $manifestKeys[$relative] = $true
    $manifestCount++
    $full = Join-Path $root ($relative -replace '/', '\')
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { $manifestFailures += ('missing: ' + $relative); continue }
    if ((Get-Sha256Hex $full) -ne $hash) { $manifestFailures += ('hash mismatch: ' + $relative) }
  }
  foreach ($must in @('verify-windows.ps1', 'docs/platform/OS-07-windows.md')) {
    if (-not $manifestKeys.ContainsKey($must)) { $manifestFailures += ('manifest omits: ' + $must) }
  }
  foreach ($file in $regressionFiles) {
    $key = 'core/test/platform/windows/regression/' + $file
    if (-not $manifestKeys.ContainsKey($key)) { $manifestFailures += ('manifest omits: ' + $key) }
  }
  Add-Check 'manifest-sha256' ($manifestFailures.Count -eq 0) ('entries=' + $manifestCount + ' failures=' + $manifestFailures.Count)
  if ($manifestFailures.Count -gt 0) {
    Stop-Check ('manifest check failed: ' + ($manifestFailures -join '; ')) 8
  }

  Add-Check 'delivery-files' $true ('files=' + $requiredDeliveryFiles.Count + ' resilienceFiles=' + $resilienceFiles.Count + ' regressionFiles=' + $regressionFiles.Count)
  Add-Check 'test-inventory' $true ('resilienceTests=7 regressionTests=3')
  Write-Host 'CHECKPOINT 2/6 static checks passed: ASCII, syntax, manifest, required files and test inventory'
  $script:Checkpoint = 'CHECKPOINT 3/6'

  $catalogScript = Join-Path $root 'core\tools\test\run.cjs'
  $catalog = Invoke-CapturedProcess $nodeExe @($catalogScript, 'windows')
  Save-EvidenceText 'catalog-run.log' ($catalog.Lines -join "`n")
  $outDir = $null
  foreach ($line in $catalog.Lines) {
    $candidate = ([string]$line).Trim()
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Container)) {
      if ((Split-Path -Leaf $candidate) -like 'skylore-os07-*') { $outDir = $candidate; break }
    }
  }
  if (-not $outDir) {
    Stop-Check ('catalog runner output directory was not found; exit=' + $catalog.Code) 10
  }
  $summaryPath = Join-Path $outDir 'summary.json'
  if (-not (Test-Path -LiteralPath $summaryPath -PathType Leaf)) {
    Stop-Check ('catalog summary.json missing under ' + (Split-Path -Leaf $outDir)) 10
  }
  $catalogSummaryText = [System.IO.File]::ReadAllText($summaryPath, [System.Text.Encoding]::UTF8)
  $catalogSummary = $catalogSummaryText | ConvertFrom-Json
  foreach ($name in @('summary.json', 'coverage.tsv', 'legacy.tap', 'platform.tap', 'windows.tap')) {
    $source = Join-Path $outDir $name
    if (Test-Path -LiteralPath $source -PathType Leaf) {
      $target = 'catalog-' + $name
      Save-EvidenceText $target ([System.IO.File]::ReadAllText($source, [System.Text.Encoding]::UTF8))
    }
  }
  $issues = @($catalogSummary.issues)
  $selected = $catalogSummary.selected
  $layers = $catalogSummary.layers
  $catalogRecord = @{
    name = 'catalog'
    runner = 'core/tools/test/run.cjs windows'
    exitCode = $catalog.Code
    tests = [int]$selected.total
    pass = [int]$selected.passed
    fail = [int]$selected.failed
    skipped = [int]$selected.skipped
    cancelled = [int]$selected.cancelled
    todo = [int]$selected.todo
    notRun = [int]$selected.not_run
    layers = @{
      common = @{ tests = [int]$layers.common.total; passed = [int]$layers.common.passed; failed = [int]$layers.common.failed; skipped = [int]$layers.common.skipped }
      windowsSim = @{ tests = [int]$layers.'windows-sim'.total; passed = [int]$layers.'windows-sim'.passed; failed = [int]$layers.'windows-sim'.failed; skipped = [int]$layers.'windows-sim'.skipped }
      windows = @{ tests = [int]$layers.windows.total; passed = [int]$layers.windows.passed; failed = [int]$layers.windows.failed; skipped = [int]$layers.windows.skipped }
    }
    evidence = 'catalog-summary.json'
  }
  [void]$script:Suites.Add($catalogRecord)
  $issueText = ($issues | Select-Object -First 8) -join '; '
  if ($issues.Count -gt 0 -or $catalog.Code -ne 0) {
    $code = 10
    if ($issueText -match '(^|;\s*)skipped:') { $code = 13 }
    Stop-Check ('catalog suite failed: exit=' + $catalog.Code + ' issues=' + $issueText) $code
  }
  if ([int]$selected.failed -ne 0 -or [int]$selected.skipped -ne 0 -or
      [int]$selected.cancelled -ne 0 -or [int]$selected.todo -ne 0 -or
      [int]$selected.not_run -ne 0 -or [int]$selected.passed -ne [int]$selected.total) {
    $code = 14
    if ([int]$selected.skipped -ne 0) { $code = 13 }
    Stop-Check ('catalog suite counts invalid: tests=' + $selected.total + ' pass=' + $selected.passed +
      ' fail=' + $selected.failed + ' skipped=' + $selected.skipped + ' cancelled=' + $selected.cancelled +
      ' todo=' + $selected.todo + ' not_run=' + $selected.not_run) $code
  }
  foreach ($layerName in @('common', 'windows-sim', 'windows')) {
    $property = $layers.PSObject.Properties[$layerName]
    if (-not $property) {
      Stop-Check ('catalog layer missing: ' + $layerName) 14
    }
    $layer = $property.Value
    if ([int]$layer.failed -ne 0 -or [int]$layer.skipped -ne 0 -or
        [int]$layer.passed -ne [int]$layer.total -or [int]$layer.total -le 0) {
      Stop-Check ('catalog layer ' + $layerName + ' invalid: tests=' + $layer.total +
        ' pass=' + $layer.passed + ' fail=' + $layer.failed + ' skipped=' + $layer.skipped) 14
    }
  }
  if ([int]$layers.windows.total -le 0) {
    Stop-Check 'catalog native Windows layer had no executed tests' 14
  }
  $outputFull = [System.IO.Path]::GetFullPath($outDir)
  $tempFull = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
  if ($outputFull.StartsWith($tempFull, [System.StringComparison]::OrdinalIgnoreCase) -and
      (Split-Path -Leaf $outputFull) -like 'skylore-os07-*') {
    try { [System.IO.Directory]::Delete($outputFull, $true) } catch {}
  }
  Write-Host ('CHECKPOINT 3/6 catalog suite passed: common=' + $layers.common.passed + '/' + $layers.common.total +
    ' windows-sim=' + $layers.'windows-sim'.passed + '/' + $layers.'windows-sim'.total +
    ' native-windows=' + $layers.windows.passed + '/' + $layers.windows.total +
    ' total=' + $selected.passed + '/' + $selected.total + ' issues=0')

  $script:Checkpoint = 'CHECKPOINT 4/6'
  $resilienceRecord = Invoke-DirectSuite 'resilience' $resilienceDir @($resilienceFiles | Where-Object { $_ -like '*.test.js' }) 18 $requiredResilienceTests 11
  Write-Host ('CHECKPOINT 4/6 OS-06 resilience suite passed: tests=' + $resilienceRecord.tests +
    ' pass=' + $resilienceRecord.pass + ' skipped=' + $resilienceRecord.skipped +
    ' requiredTests=' + $requiredResilienceTests.Count)

  $script:Checkpoint = 'CHECKPOINT 5/6'
  $regressionRecord = Invoke-DirectSuite 'regression' $regressionDir @($regressionFiles | Where-Object { $_ -like '*.test.js' }) 5 $requiredRegressionTests 12
  Write-Host ('CHECKPOINT 5/6 OS-07 regression and full-chain suite passed: tests=' + $regressionRecord.tests +
    ' pass=' + $regressionRecord.pass + ' skipped=' + $regressionRecord.skipped +
    ' requiredTests=' + $requiredRegressionTests.Count)

  $script:Checkpoint = 'CHECKPOINT 6/6'
  $afterTemp = Get-TempNames
  $leftover = @()
  foreach ($name in $afterTemp.Keys) {
    if (-not $beforeTemp.ContainsKey($name)) { $leftover += $name }
  }
  $leftover = @($leftover | Sort-Object)
  Add-Check 'temporary-cleanup' ($leftover.Count -eq 0) ('newLeftovers=' + $leftover.Count + ' names=' + ($leftover -join ','))
  if ($leftover.Count -gt 0) {
    Stop-Check ('temporary directories were not cleaned up: ' + ($leftover -join ', ')) 16
  }
  $categories = Get-CategorySummary
  Write-Host ('CATEGORY staticChecks=' + $categories.staticChecks.passed + '/' + $categories.staticChecks.total)
  Write-Host ('CATEGORY staticTests=' + $categories.staticTests.passed + '/' + $categories.staticTests.total)
  Write-Host ('CATEGORY simulatedTests=' + $categories.simulatedTests.passed + '/' + $categories.simulatedTests.total)
  Write-Host ('CATEGORY sharedHostTests=' + $categories.sharedHostTests.passed + '/' + $categories.sharedHostTests.total)
  Write-Host ('CATEGORY nativeWindowsTests=' + $categories.nativeWindowsTests.passed + '/' + $categories.nativeWindowsTests.total)
  Write-Host 'CATEGORY skipped=0 notRun=0'
  Write-EvidenceSummary
  $totalTests = $categories.staticTests.total + $categories.simulatedTests.total +
    $categories.sharedHostTests.total + $categories.nativeWindowsTests.total
  Write-Host ('Evidence: ' + $script:EvidenceDir)
  Write-Host ('CHECKPOINT 6/6 PASS: tests=' + $totalTests + ' staticChecks=' + $categories.staticChecks.passed +
    '/' + $categories.staticChecks.total + ' skipped=0 notRun=0 on native Windows')
  exit 0
} finally {
  try { Pop-Location } catch {}
}
