param(
  [int]$FromPage = 1,
  [int]$ToPage = 33,
  [switch]$Regenerate
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$BundledNode = "C:\Users\51329\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
$NodeCommand = Get-Command node -ErrorAction SilentlyContinue
$NodeExe = if ($NodeCommand) { $NodeCommand.Source } elseif (Test-Path -LiteralPath $BundledNode) { $BundledNode } else { throw "Node.js 20+ was not found." }
$Agent = Join-Path $Root "hiesg-content-agent.mjs"
$Generator = Join-Path $Root "generate-draft-plan.mjs"
$Plan = Join-Path $Root "hiesg-auto-plan.json"
$Pages = Join-Path $Root "hiesg-pages.json"
$RunLog = Join-Path $Root "auto-fill-console.log"

Set-Location -LiteralPath $Root

function Run-Step {
  param([string]$Title, [string[]]$Arguments)
  Write-Host "`n=== $Title ===" -ForegroundColor Cyan
  "`n=== $(Get-Date -Format s) $Title ===" | Tee-Object -FilePath $RunLog -Append
  $PreviousErrorActionPreference = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  & $NodeExe @Arguments 2>&1 | Tee-Object -FilePath $RunLog -Append
  $NativeExitCode = $LASTEXITCODE
  $ErrorActionPreference = $PreviousErrorActionPreference
  if ($NativeExitCode -ne 0) {
    throw "$Title failed with exit code $NativeExitCode. Fix the error and rerun to resume."
  }
}

if (-not (Test-Path -LiteralPath $Pages)) {
  throw "hiesg-pages.json is missing. Run .\run-agent.ps1 inspect first."
}

if ($Regenerate -or -not (Test-Path -LiteralPath $Plan)) {
  Run-Step "Generate draft plan" @($Generator)
}

Run-Step "Validate execution plan" @($Agent, "validate", "--plan", $Plan)
Run-Step "Offline preflight" @($Agent, "preflight", "--plan", $Plan)

$PlanObject = Get-Content -Raw -Encoding UTF8 -LiteralPath $Plan | ConvertFrom-Json
$TargetPages = $PlanObject.operations |
  Where-Object { $_.enabled -eq $true -and $_.pageIndex -ge $FromPage -and $_.pageIndex -le $ToPage } |
  Select-Object -ExpandProperty pageIndex -Unique |
  Sort-Object

if (-not $TargetPages) {
  Write-Host "No enabled operations were found in the selected range." -ForegroundColor Yellow
  exit 0
}

foreach ($Page in $TargetPages) {
  Run-Step "Apply page $Page" @(
    $Agent, "run", "--plan", $Plan,
    "--apply", "--save", "--from-page", "$Page", "--to-page", "$Page"
  )
}

Write-Host "`nSelected range completed. Refresh HiESG to verify the count. The tool does not submit or publish." -ForegroundColor Green
