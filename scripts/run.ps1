param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('install', 'build', 'lint', 'test', 'preview', 'clean')]
  [string]$Action
)

$ErrorActionPreference = 'Stop'

$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) {
  $npm = Get-Command npm -ErrorAction SilentlyContinue
}
if (-not $npm) {
  throw 'npm is not installed or not in PATH. Install Node.js 22.13 or newer.'
}

$projectRoot = Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectRoot
try {
  if ($Action -eq 'install') {
    & $npm.Source ci
  } elseif ($Action -eq 'test') {
    & $npm.Source test
  } else {
    & $npm.Source run $Action
  }
  $commandExitCode = $LASTEXITCODE
} finally {
  Pop-Location
}
exit $commandExitCode
