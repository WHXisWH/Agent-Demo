# ER Agent - one-shot local setup + launch for Windows (PowerShell).
# Non-blocking: missing pieces (API key, R, packages) are collected and shown
# at the end as remaining steps instead of stopping the run.
# Run:  right-click -> "Run with PowerShell", or:  powershell -ExecutionPolicy Bypass -File setup.ps1

$ErrorActionPreference = 'Continue'
Set-Location -Path $PSScriptRoot
$DIR = (Get-Location).Path
New-Item -ItemType Directory -Force -Path 'logs','workspace' | Out-Null

$Remaining = New-Object System.Collections.Generic.List[string]
function Add-Remaining([string]$m) { $Remaining.Add($m) }
function HR { Write-Host ('-' * 60) }

HR; Write-Host 'ER Agent - local setup'; Write-Host "Folder: $DIR"; HR

# ---------------------------------------------------------------- Node + npm
$NodeOk = $false
if ((Get-Command node -ErrorAction SilentlyContinue) -and (Get-Command npm -ErrorAction SilentlyContinue)) {
  $NodeOk = $true
  Write-Host "[ok] Node $(node -v), npm $(npm -v)"
} else {
  Write-Host '[missing] Node.js / npm'
  Add-Remaining 'Install Node.js 20+ from https://nodejs.org , then re-run setup.ps1 (required to run anything).'
}

# ---------------------------------------------------------------- R / Rscript
$Rscript = ''
$rcmd = Get-Command Rscript -ErrorAction SilentlyContinue
if ($rcmd) { $Rscript = $rcmd.Source }
if (-not $Rscript) {
  $found = Get-ChildItem 'C:\Program Files\R\*\bin\x64\Rscript.exe','C:\Program Files\R\*\bin\Rscript.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($found) { $Rscript = $found.FullName }
}
if ($Rscript) {
  Write-Host "[ok] R found: $Rscript"
} else {
  Write-Host '[missing] R / Rscript'
  Add-Remaining 'Install R from https://cran.r-project.org (needed for Core 1-6 analysis; chat and data search work without it).'
}

# ---------------------------------------------------------------- npm install
if ($NodeOk) {
  Write-Host '[..] Installing Node dependencies (npm install)'
  cmd /c "npm install > logs\npm-install.log 2>&1"
  if ($LASTEXITCODE -eq 0) { Write-Host '[ok] Node dependencies installed' }
  else { Write-Host '[warn] npm install reported problems (see logs\npm-install.log)'; Add-Remaining "Run 'npm install' manually and check logs\npm-install.log." }
}

# ---------------------------------------------------------------- R packages
if ($Rscript) {
  Write-Host '[..] Checking / installing required R packages (may take a while)'
  $rcode = @'
req <- c("tidyverse","haven","binom","patchwork","ggh4x","survival","survminer","flextable","officer","table1","ggpubr","broom")
miss <- req[!req %in% rownames(installed.packages())]
if (length(miss)) install.packages(miss, repos="https://cloud.r-project.org")
still <- req[!req %in% rownames(installed.packages())]
if (length(still)) { cat("MISSING_R_PACKAGES:", paste(still, collapse=","), "\n"); quit(status=3) }
cat("ALL_REQUIRED_R_PACKAGES_PRESENT\n")
'@
  $rcode | & $Rscript - *> logs\r-packages.log
  if ($LASTEXITCODE -eq 0) { Write-Host '[ok] Required R packages present' }
  else { Write-Host '[warn] Some R packages are missing (see logs\r-packages.log)'; Add-Remaining "Install missing R packages (see logs\r-packages.log). In R: install.packages(c('tidyverse','haven','binom','patchwork','ggh4x','survival','survminer','flextable','officer','table1','ggpubr','broom'))." }
}

# ---------------------------------------------------------------- Model config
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

$ModelOk = $false
if ($Endpoint -and $ModelName -and (($ModelAuth -ne 'bearer') -or $ModelKey)) {
  $env:ER_AGENT_MODEL_ENDPOINT = $Endpoint
  $env:ER_AGENT_MODEL_NAME = $ModelName
  $env:ER_AGENT_MODEL_AUTH = $ModelAuth
  $env:ER_AGENT_MODEL_API_KEY = $ModelKey
  $env:ER_AGENT_PROVIDER_CONFIGURATION_ID = 'pvd_er_agent_local_001'
  $env:ER_AGENT_MODEL_PROFILE_ID = 'mdl_er_agent_local_001'
  $ModelOk = $true
  Write-Host "[ok] Model configured: $ModelName"
} else {
  Write-Host '[pending] Model not fully configured in .env'
  Add-Remaining 'Edit .env and set ER_AGENT_MODEL_ENDPOINT, ER_AGENT_MODEL_NAME and ER_AGENT_MODEL_API_KEY, then re-run setup.ps1. The UI opens without them, but chat and analysis need a model.'
}

# ---------------------------------------------------------------- Path bindings
$env:ER_AGENT_PROJECT_ROOT = Join-Path $DIR 'workspace'
$env:ER_AGENT_PROJECT_ID = 'prj_er_agent_local_001'
$env:ER_AGENT_AZ_ROOT = Join-Path $DIR 'external_repos\WHXisWH__AZ'
$env:ER_AGENT_AZ_PACK_ROOT = Join-Path $DIR 'external_repos\WHXisWH__AZ'
$env:ER_AGENT_DATASETS_ROOT = Join-Path $DIR 'datasets'
if ($Rscript) { $env:ER_AGENT_RSCRIPT = $Rscript }

# ---------------------------------------------------------------- AZ pack self-heal
# The app verifies the pinned AZ pack with git, and Windows built-in unzip can
# break the pack's symlink (marketplace\plugins\ERcoding -> ..\..), which makes
# the git worktree look modified and blocks startup. Restore it before launch.
$azRoot = $env:ER_AGENT_AZ_ROOT
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Add-Remaining 'Install Git for Windows from https://git-scm.com (the app uses git to verify the pinned AZ analysis pack), then re-run setup.ps1.'
} else {
  $dirty = git -C $azRoot status --porcelain 2>$null
  if ($dirty) {
    Write-Host '[..] Restoring the AZ pack (extraction altered it)'
    git -C $azRoot checkout -- . 2>$null | Out-Null
    $link = Join-Path $azRoot 'marketplace\plugins\ERcoding'
    $item = Get-Item $link -Force -ErrorAction SilentlyContinue
    $isLink = $item -and (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)
    if (-not $isLink) {
      try {
        if (Test-Path $link) { Remove-Item $link -Recurse -Force -ErrorAction SilentlyContinue }
        New-Item -ItemType SymbolicLink -Path $link -Target '..\..' -ErrorAction Stop | Out-Null
      } catch {}
    }
    $dirty = git -C $azRoot status --porcelain 2>$null
    if ($dirty) {
      Add-Remaining 'The AZ pack could not be fully restored (extraction likely broke the marketplace symlink). Re-extract the package with 7-Zip (which keeps symlinks), or run PowerShell as Administrator / enable Windows Developer Mode, then re-run setup.ps1.'
    } else {
      Write-Host '[ok] AZ pack restored and consistent'
    }
  }
}

# ---------------------------------------------------------------- Report
Write-Host ''; HR; Write-Host 'Setup summary'; HR
if ($Remaining.Count -eq 0) {
  Write-Host 'Everything is ready. Nothing left to do.'
} else {
  Write-Host "Remaining steps ($($Remaining.Count)):"
  for ($i = 0; $i -lt $Remaining.Count; $i++) { Write-Host ("  {0}. {1}" -f ($i + 1), $Remaining[$i]) }
}
HR; Write-Host ''

# ---------------------------------------------------------------- Launch
if (-not $NodeOk) {
  Write-Host 'Cannot start the app until Node.js is installed. Re-run setup.ps1 afterwards.'
  return
}

Write-Host 'Starting the ER Agent server and web UI...'
$server = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run server:dev > logs\server.log 2>&1' -PassThru -WindowStyle Hidden
$web = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c npm run web:dev > logs\web.log 2>&1' -PassThru -WindowStyle Hidden

$WebUrl = 'http://127.0.0.1:5173'
Write-Host "[..] Waiting for the web UI at $WebUrl"
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-WebRequest -Uri $WebUrl -UseBasicParsing -TimeoutSec 2 | Out-Null; $ready = $true; break } catch { Start-Sleep -Seconds 1 }
}
if ($ready) { Write-Host '[ok] Web UI is up.'; Start-Process $WebUrl }
else { Write-Host "[warn] Web UI did not respond yet; check logs\web.log and open $WebUrl manually." }

HR
Write-Host 'ER Agent is running.'
Write-Host "  Web UI : $WebUrl"
Write-Host '  Logs   : logs\server.log , logs\web.log'
HR
Read-Host 'Press Enter to stop the app'
Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
Stop-Process -Id $web.Id -Force -ErrorAction SilentlyContinue
Write-Host 'Stopped.'
