param([switch]$BuildExe)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Venv = Join-Path $Root ".venv-gui"
$BundledPython = "C:\Users\51329\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
$PythonCommand = Get-Command python -ErrorAction SilentlyContinue
$PythonExe = if ($PythonCommand) { $PythonCommand.Source } elseif (Test-Path -LiteralPath $BundledPython) { $BundledPython } else { throw "Python 3.10+ was not found." }

Set-Location -LiteralPath $Root
if (-not (Test-Path -LiteralPath (Join-Path $Venv "Scripts\python.exe"))) {
  & $PythonExe -m venv $Venv
}
$VenvPython = Join-Path $Venv "Scripts\python.exe"
& $VenvPython -m pip install --upgrade pip
& $VenvPython -m pip install -r (Join-Path $Root "requirements-gui.txt")

$RuntimeDir = Join-Path $Root "runtime"
New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
$NodeCandidates = @(@(
  (Get-Command node -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -ErrorAction SilentlyContinue),
  "C:\Program Files\nodejs\node.exe",
  "C:\Users\51329\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
if ($NodeCandidates) {
  $NodeSource = (Resolve-Path -LiteralPath $NodeCandidates[0]).Path
  $NodeTarget = Join-Path $RuntimeDir "node.exe"
  $ResolvedTarget = if (Test-Path -LiteralPath $NodeTarget) { (Resolve-Path -LiteralPath $NodeTarget).Path } else { $NodeTarget }
  if ($NodeSource -ne $ResolvedTarget) {
    try {
      Copy-Item -LiteralPath $NodeSource -Destination $NodeTarget -Force
    } catch {
      if (-not (Test-Path -LiteralPath $NodeTarget)) { throw }
      Write-Warning "The bundled Node.js is currently in use; keeping the existing runtime."
    }
  }
}

 # Playwright npm packages do not include browser binaries.
if (Test-Path -LiteralPath ".\runtime\node.exe") {
  if (Test-Path -LiteralPath ".\node_modules\playwright\cli.js") {
    Write-Host "Installing Playwright Chromium runtime..." -ForegroundColor Cyan
    & ".\runtime\node.exe" ".\node_modules\playwright\cli.js" install chromium
  }
}

if ($BuildExe) {
  $Dist = Join-Path $Root "dist"
  & $VenvPython -m PyInstaller --noconfirm --clean --onefile --windowed `
    --name "HiESG-AutoFill" `
    --hidden-import win32cred `
    --distpath $Dist `
    --workpath (Join-Path $Root "build") `
    --specpath (Join-Path $Root "build") `
    (Join-Path $Root "hiesg_gui.py")
  $BuiltExe = Join-Path $Dist "HiESG-AutoFill.exe"
  $TargetExe = Join-Path $Root "HiESG-AutoFill.exe"
  try {
    Copy-Item -LiteralPath $BuiltExe -Destination $TargetExe -Force
    Write-Host "Updated $TargetExe" -ForegroundColor Green
  } catch {
    $FallbackExe = $null
    foreach ($Version in 2..20) {
      $Candidate = Join-Path $Root "HiESG-AutoFill-v$Version.exe"
      try {
        Copy-Item -LiteralPath $BuiltExe -Destination $Candidate -Force
        $FallbackExe = $Candidate
        break
      } catch {
        # The candidate is probably running; try the next versioned filename.
      }
    }
    if (-not $FallbackExe) { throw "Could not save the new EXE because all target files are in use." }
    Write-Warning "A previous EXE is in use. The new build was saved as $FallbackExe"
  }
}

Write-Host "GUI environment is ready." -ForegroundColor Green
