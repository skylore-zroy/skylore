# One-click native Windows verification for OS-05 (source entries, client
# discovery/launch, PowerShell installer/uninstaller, installed entry and
# isolated fixture lifecycle). Refuses non-Windows hosts instead of reporting
# simulated results. ASCII-only for Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
try { [Console]::OutputEncoding = $utf8 } catch {}
$OutputEncoding = $utf8

function Fail([string]$message, [int]$code = 1) {
  Write-Output ('FAIL: ' + $message)
  exit $code
}

if ([System.Environment]::OSVersion.Platform -ne [System.PlatformID]::Win32NT -or $env:OS -ne 'Windows_NT') {
  Fail 'native Windows is required; simulated macOS tests are documented separately' 2
}
Write-Output 'CHECKPOINT 1/4 native Windows confirmed (OS=Windows_NT)'

$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
Set-Location -LiteralPath $root
$testDir = Join-Path $root 'core\test\platform\windows'
$requiredFiles = @(
  'clients\clients.test.js',
  'clients\native.test.js',
  'clients\install.test.js',
  'installation\static.test.js',
  'installation\native.test.js'
)
$requiredTests = @(
  'Windows entry flat-exports OS-03 contract and three client methods without this binding',
  'Windows native executables are callable while unsafe command scripts are skipped',
  'simulated Windows PATH parsing handles quotes, env expansion and native-first candidates',
  'recognised npm command shims dispatch to node with exact argv and reject unsafe shapes',
  'spawnClient preserves spawn options, forces shell:false and ignores group on Windows',
  'native PE dispatch runs a real isolated child with unmodified argv, cwd, env and stdio',
  'native Windows: discovery distinguishes PE programs, safe npm shims and other scripts',
  'native Windows: spawnClient launches a native PE child with exact argv, cwd, env and stdio',
  'native Windows: PowerShell installer is idempotent, links Skill and preserves conflicts',
  'native Windows: installed entry drives isolated fixture lifecycle, stdin JSON, restart and quit',
  'native Windows: uninstaller removes only verified entries and conflicts fail closed',
  'OS-05 Windows source entry wrappers stay ASCII and preserve args, stdin and exit codes',
  'OS-05 installer and uninstaller keep encoding, preflight ordering and user-data boundaries',
  'OS-05 Windows Skill reference and docs cover entries, isolation and client probing',
  'OS-05 native verify entry matches test files, titles, expected count and ASCII constraints',
  'OS-05 missing dependencies fail closed and Chinese/space discovery stays isolated',
  'OS-05 deliverable manifest matches current files without stale entries',
  'native Windows: root source entries run isolated fixture lifecycle with Chinese paths and UTF-8 stdin',
  'native Windows: installer rejects missing node.exe before writing and uninstall preserves unrelated data'
)
$expectedTests = 19
$files = New-Object System.Collections.ArrayList
foreach ($name in $requiredFiles) {
  $path = Join-Path $testDir $name
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { Fail ('missing test file: ' + $path) }
  [void]$files.Add($path)
}
foreach ($tool in @('skylore.ps1', 'skylore.cmd', 'core\tools\windows\install-entry.ps1',
    'core\tools\windows\uninstall-entry.ps1', 'core\skills\skylore\references\windows.md')) {
  if (-not (Test-Path -LiteralPath (Join-Path $root $tool) -PathType Leaf)) { Fail ('missing OS-05 file: ' + $tool) }
}
$nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd) { Fail 'node.exe was not found in PATH' }
$node = $nodeCmd.Path
if (-not $node) { $node = $nodeCmd.Source }
$nodeVersion = ((& $node -p 'process.versions.node') -join '').Trim()
if ($LASTEXITCODE -ne 0 -or -not $nodeVersion) { Fail 'node.exe could not be executed' }
$nodeMajor = 0
try { $nodeMajor = [int]($nodeVersion.Split('.')[0]) } catch { $nodeMajor = 0 }
if ($nodeMajor -lt 24) { Fail ('Node.js >= 24 is required, found ' + $nodeVersion) }
$systemPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $systemPowerShell -PathType Leaf)) { Fail 'Windows PowerShell 5.1 was not found' }
$psVersion = ((& $systemPowerShell -NoLogo -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()') -join '').Trim()
if ($LASTEXITCODE -ne 0 -or -not $psVersion.StartsWith('5.1')) { Fail ('Windows PowerShell 5.1 is required, found ' + $psVersion) }
Write-Output ('CHECKPOINT 2/4 node=' + $nodeVersion + ' powershell=' + $psVersion + ' testFiles=' + $files.Count + ' requiredTests=' + $requiredTests.Count)

Write-Output 'CHECKPOINT 3/4 running OS-05 Windows source-entry/client/installer/fixture tests (TAP)...'
$fileArgs = @()
foreach ($file in $files) { $fileArgs += [string]$file }
$nodeArgs = @('--test', '--test-concurrency=1', '--test-reporter=tap') + $fileArgs
$previousErrorAction = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$tapLines = & $node @nodeArgs 2>&1 | ForEach-Object { [string]$_ }
$exitCode = $LASTEXITCODE
$ErrorActionPreference = $previousErrorAction
$tap = $tapLines -join "`n"
$counts = @{}
foreach ($key in @('tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo')) {
  $match = [regex]::Match($tap, '(?m)^# ' + $key + ' (\d+)[ \t]*$')
  if ($match.Success) { $counts[$key] = [int]$match.Groups[1].Value }
}
if ($counts.Count -lt 6) { Fail ('TAP summary missing' + "`n" + $tap) }
$passed = New-Object System.Collections.Generic.HashSet[string]
foreach ($line in $tapLines) {
  $match = [regex]::Match($line, '^ok \d+ - (.+)$')
  if ($match.Success) {
    $name = $match.Groups[1].Value
    if ($name -notmatch '# SKIP') { [void]$passed.Add($name.Trim()) }
  }
}
$missing = @()
foreach ($name in $requiredTests) { if (-not $passed.Contains($name)) { $missing += $name } }
Write-Output ('TAP parsed counts: tests=' + $counts['tests'] + ' pass=' + $counts['pass'] + ' fail=' + $counts['fail'] + ' skipped=' + $counts['skipped'] + ' cancelled=' + $counts['cancelled'] + ' todo=' + $counts['todo'])
if ($exitCode -ne 0) { Fail ('test command exited ' + $exitCode + "`n" + $tap) }
if ($missing.Count -gt 0) { Fail ('missing required passed tests: ' + ($missing -join '; ') + "`n" + $tap) }
if ($counts['tests'] -ne $expectedTests -or $counts['pass'] -ne $expectedTests -or $counts['fail'] -ne 0 -or
    $counts['skipped'] -ne 0 -or $counts['cancelled'] -ne 0 -or $counts['todo'] -ne 0) {
  Fail ('counts do not match expected native run: tests=' + $expectedTests + ' pass=' + $expectedTests + ' fail=0 skipped=0 cancelled=0 todo=0' + "`n" + $tap)
}
Write-Output ('CHECKPOINT 4/4 PASS: tests=' + $expectedTests + ' pass=' + $expectedTests + ' fail=0 skipped=0 cancelled=0 todo=0 requiredTests=' + $requiredTests.Count + ' on native Windows')
exit 0
