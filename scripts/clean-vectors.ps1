param(
  [switch]$Apply
)

$ErrorActionPreference = 'Stop'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw 'Node.js is not installed or not in PATH. Install Node.js 22.13 or newer.'
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$winRunner = Join-Path $projectRoot 'node_modules\.bin\tsx.cmd'
$unixRunner = Join-Path $projectRoot 'node_modules/.bin/tsx'
$runner = if (Test-Path -LiteralPath $winRunner -PathType Leaf) {
  $winRunner
} elseif (Test-Path -LiteralPath $unixRunner -PathType Leaf) {
  $unixRunner
} else {
  $null
}

if (-not $runner) {
  throw 'Dependencies are missing. Run npm ci in the LLMCP project root first.'
}

$cliArgs = @('server/maintenance/clean-vector-db.ts')
if ($Apply) {
  $cliArgs += '--apply'
}

Push-Location -LiteralPath $projectRoot
try {
  & $runner @cliArgs
  $cleanExitCode = $LASTEXITCODE
} finally {
  Pop-Location
}
exit $cleanExitCode
