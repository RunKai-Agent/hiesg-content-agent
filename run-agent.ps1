param(
  [Parameter(Position = 0)]
  [ValidateSet("doctor", "validate", "preflight", "inspect", "plan", "apply")]
  [string]$Command = "doctor",
  [int]$FromPage = 0,
  [int]$ToPage = 0,
  [switch]$KeepOpen
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$Entry = Join-Path $ScriptDir "hiesg-content-agent.mjs"

$NodeCommand = Get-Command node -ErrorAction SilentlyContinue
$BundledNode = "C:\Users\51329\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if ($NodeCommand) {
  $NodeExe = $NodeCommand.Source
} elseif (Test-Path -LiteralPath $BundledNode) {
  $NodeExe = $BundledNode
} else {
  throw "未找到 Node.js。请先安装 Node.js 20 或更高版本。"
}

if (-not (Test-Path (Join-Path $ScriptDir "node_modules\playwright"))) {
  Write-Host "首次运行前请安装依赖：" -ForegroundColor Yellow
  Write-Host "  cd `"$ScriptDir`""
  Write-Host "  npm install"
  exit 2
}

$CliArgs = @($Entry)
switch ($Command) {
  "doctor" { $CliArgs += "doctor" }
  "validate" { $CliArgs += "validate" }
  "preflight" { $CliArgs += "preflight" }
  "inspect" { $CliArgs += "inspect" }
  "plan" { $CliArgs += "run" }
  "apply" { $CliArgs += @("run", "--apply", "--save") }
}
if ($FromPage -gt 0) { $CliArgs += @("--from-page", "$FromPage") }
if ($ToPage -gt 0) { $CliArgs += @("--to-page", "$ToPage") }
if ($KeepOpen) { $CliArgs += "--keep-open" }

Push-Location $ScriptDir
try {
  & $NodeExe @CliArgs
  exit $LASTEXITCODE
} finally {
  Pop-Location
}
