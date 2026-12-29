# Starts VoltTrade: builds what changed, runs the backend and the pages, and opens the browser.
# Closing this window stops both.
$ErrorActionPreference = 'Stop'
$be = Split-Path $PSScriptRoot -Parent
$fe = Join-Path (Split-Path $be -Parent) 'VoltTrade-FE'
$url = 'http://127.0.0.1:3100'

function Test-Url($address) {
  try { (Invoke-WebRequest $address -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $false }
}
function Test-Port($port) {
  [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
}
# Builds if a source file is newer than the last build that finished. The marker is written last, so a build that was cut off does not count.
function Update-Build($folder, $marker, $sources, $message) {
  $path = Join-Path $folder $marker
  if (-not (Test-Stale $folder $path $sources)) { return }
  Write-Host $message
  Invoke-Npm $folder @('run', 'build')
  Set-Content $path 'finished'
}
function Test-Stale($folder, $path, $sources) {
  if (-not (Test-Path $path)) { return $true }
  $time = (Get-Item $path).LastWriteTime
  $paths = $sources | ForEach-Object { Join-Path $folder $_ } | Where-Object { Test-Path $_ }
  [bool](Get-ChildItem $paths -Recurse -File | Where-Object { $_.LastWriteTime -gt $time } | Select-Object -First 1)
}
function Invoke-Npm($folder, $arguments) {
  Push-Location $folder
  try { & npm.cmd @arguments; if ($LASTEXITCODE) { throw "npm $arguments failed in $folder" } } finally { Pop-Location }
}

$processes = @()
try {
  if (Test-Url "$url/api/health") { Write-Host 'VoltTrade is already running.'; Start-Process $url; return }
  foreach ($port in 4000, 3100) { if (Test-Port $port) { throw "Another program uses port $port. Close it, then try again." } }

  foreach ($folder in $be, $fe) { if (-not (Test-Path (Join-Path $folder 'node_modules'))) { Write-Host "Installing packages in $folder"; Invoke-Npm $folder @('ci') } }
  Update-Build $be 'dist\volttrade-built' @('src', 'package.json') 'Preparing the backend'
  Update-Build $fe '.next\volttrade-built' @('src', 'public', 'package.json', 'next.config.ts') 'Preparing the pages'

  $processes += Start-Process node -ArgumentList 'dist/main' -WorkingDirectory $be -NoNewWindow -PassThru
  $processes += Start-Process node -ArgumentList 'node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', '3100' -WorkingDirectory $fe -NoNewWindow -PassThru
  for ($i = 0; -not (Test-Url "$url/api/health"); $i++) {
    if ($i -ge 60 -or ($processes | Where-Object HasExited)) { throw 'VoltTrade did not start. The messages above say why.' }
    Start-Sleep 1
  }
  if (-not $env:VOLTTRADE_NO_BROWSER) { Start-Process $url }
  Write-Host "`nVoltTrade is running at $url`nKeep this window open. Close it to stop VoltTrade.`n"
  while (-not ($processes | Where-Object HasExited)) { Start-Sleep 2 }
  throw 'A part of VoltTrade stopped. The messages above say why.'
} catch {
  Write-Host "`n$_" -ForegroundColor Red
  if (-not $env:VOLTTRADE_NO_BROWSER) { Read-Host 'Press Enter to close' }
  exit 1
} finally {
  $processes | Where-Object { -not $_.HasExited } | ForEach-Object { Stop-Process -Id $_.Id -Force }
}
