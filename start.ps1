# ER Agent - quick start for Windows, after setup.ps1 has been run once.
# Skips environment checks and installs; just binds config and launches.
$ErrorActionPreference = 'Continue'
Set-Location -Path $PSScriptRoot
$DIR = (Get-Location).Path
New-Item -ItemType Directory -Force -Path 'logs','workspace' | Out-Null

if (-not (Test-Path node_modules)) {
  Write-Host 'Dependencies are not installed yet. Run setup.ps1 first.'
  return
}

# Model config from .env
$Endpoint = ''; $ModelName = ''; $ModelAuth = 'bearer'; $ModelKey = ''
if (Test-Path .env) {
  foreach ($line in Get-Content .env) {
    if ($line -match '^\s*ER_AGENT_MODEL_([A-Z_]+)\s*=\s*(.*)$') {
      $k = $Matches[1]; $v = $Matches[2].Trim()
      switch ($k) {
        'ENDPOINT' { $Endpoint = $v }
        'NAME'     { $ModelName = $v }
        'AUTH'     { if ($v) { $ModelAuth = $v } }
        'API_KEY'  { $ModelKey = $v }
      }
    }
  }
}
if ($Endpoint -and $ModelName -and (($ModelAuth -ne 'bearer') -or $ModelKey)) {
  $env:ER_AGENT_MODEL_ENDPOINT = $Endpoint
  $env:ER_AGENT_MODEL_NAME = $ModelName
  $env:ER_AGENT_MODEL_AUTH = $ModelAuth
  $env:ER_AGENT_MODEL_API_KEY = $ModelKey
  $env:ER_AGENT_PROVIDER_CONFIGURATION_ID = 'pvd_er_agent_local_001'
  $env:ER_AGENT_MODEL_PROFILE_ID = 'mdl_er_agent_local_001'
} else {
  Write-Host '[note] Model not set in .env - the UI opens, but chat and analysis need a model.'
}

# Path bindings
$env:ER_AGENT_PROJECT_ROOT = Join-Path $DIR 'workspace'
$env:ER_AGENT_PROJECT_ID = 'prj_er_agent_local_001'
$env:ER_AGENT_AZ_ROOT = Join-Path $DIR 'external_repos\WHXisWH__AZ'
$env:ER_AGENT_AZ_PACK_ROOT = Join-Path $DIR 'external_repos\WHXisWH__AZ'
$env:ER_AGENT_DATASETS_ROOT = Join-Path $DIR 'datasets'
$rcmd = Get-Command Rscript -ErrorAction SilentlyContinue
if ($rcmd) { $env:ER_AGENT_RSCRIPT = $rcmd.Source }
else {
  $found = Get-ChildItem 'C:\Program Files\R\*\bin\x64\Rscript.exe','C:\Program Files\R\*\bin\Rscript.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $env:ER_AGENT_RSCRIPT = $found.FullName }
}

Write-Host 'Starting the ER Agent server and web UI...'
$server = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run server:dev > logs\server.log 2>&1' -PassThru -WindowStyle Hidden
$web = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run web:dev > logs\web.log 2>&1' -PassThru -WindowStyle Hidden

$WebUrl = 'http://127.0.0.1:5173'
Write-Host "[..] Waiting for the web UI at $WebUrl"
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest -Uri $WebUrl -UseBasicParsing -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep -Seconds 1 }
}
Start-Process $WebUrl

Write-Host "ER Agent is running.  Web UI: $WebUrl"
Read-Host 'Press Enter to stop the app'
Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $web.Id -Force -ErrorAction SilentlyContinue
Write-Host 'Stopped.'
