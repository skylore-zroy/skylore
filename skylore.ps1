# Skylore Windows source entry. Runs this checkout's core/l0/cli.mjs with node.exe.
$ErrorActionPreference = 'Stop'
$cli = Join-Path $PSScriptRoot 'core\l0\cli.mjs'
if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) {
  [Console]::Error.WriteLine('Skylore: missing core\l0\cli.mjs')
  exit 127
}
$nodeCmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $nodeCmd) {
  [Console]::Error.WriteLine('Skylore: node.exe was not found in PATH')
  exit 127
}
$node = $nodeCmd.Path
if (-not $node) { $node = $nodeCmd.Source }
if (-not $node) {
  [Console]::Error.WriteLine('Skylore: node.exe path could not be resolved')
  exit 127
}
$previousOut = $null
try { $previousOut = [Console]::OutputEncoding } catch { $previousOut = $null }
$utf8 = New-Object System.Text.UTF8Encoding($false)
$code = 0
try {
  try { [Console]::OutputEncoding = $utf8 } catch {}
  if ($MyInvocation.ExpectingInput) {
    $previousInput = $OutputEncoding
    try {
      $OutputEncoding = $utf8
      $input | & $node $cli @args
      $code = $LASTEXITCODE
    } finally {
      $OutputEncoding = $previousInput
    }
  } else {
    & $node $cli @args
    $code = $LASTEXITCODE
  }
} finally {
  if ($null -ne $previousOut) {
    try { [Console]::OutputEncoding = $previousOut } catch {}
  }
}
exit $code
