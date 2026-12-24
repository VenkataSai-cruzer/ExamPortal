<#
.SYNOPSIS
  Proctify one-click final batch (Windows PowerShell).

.DESCRIPTION
  Run ONCE on the teacher laptop, from the repo root:

    powershell -ExecutionPolicy Bypass -File .\scripts\final-batch.ps1

  It does, in order, stopping at the first real failure:
    1. git checkout main + git pull --ff-only   (refuses a dirty tree)
    2. supabase db push --remote                          (Faculty Portal migrations)
    3. npm ci + build Teacher (admin + student bundles), backend, agent
    4. CCTV native detection setup (no Docker)
    5. Starts backend + kiosk agent (windowed) in their own windows,
       waits for /api/health, opens http://localhost:3000
    6. Prints the exact Cloudflare tunnel command (only if you want
       Muse to test this laptop remotely; stop it after testing)
    7. Asks before creating/pushing the release tag (vX.Y.Z) that
       triggers the installer GitHub Release. Default answer: No.

  No package key to copy: pairing shares it automatically.
  Re-running is safe. Use -SkipSupabase / -SkipCctv / -NoStart /
  -ReleaseTag v1.0.0 to control individual steps.
#>
[CmdletBinding()]
param(
  [switch]$SkipSupabase,
  [switch]$SkipCctv,
  [switch]$NoStart,
  [string]$ReleaseTag = ''
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step([string]$Text) { Write-Host "`n=== $Text ===" -ForegroundColor Cyan }
function Invoke-Checked {
  param([string]$Cmd, [string[]]$CmdArgs, [string]$What)
  & $Cmd @CmdArgs
  if ($LASTEXITCODE -ne 0) {
    throw "FAILED: $What (exit code $LASTEXITCODE). Fix the error above, then re-run this script."
  }
}
function Require-Command([string]$Name, [string]$Hint) {
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "$Name not found on PATH. $Hint"
  }
}
function Update-PathFromRegistry {
  # This shell may have been opened before Python/Node was installed;
  # winget updates the registry PATH, not running shells. Refresh so
  # CCTV setup and the backend/agent windows started below inherit a
  # PATH that can actually find python/py.
  $seen = @{}
  $merged = @()
  foreach ($source in @(
      [Environment]::GetEnvironmentVariable('Path', 'Machine'),
      [Environment]::GetEnvironmentVariable('Path', 'User'),
      $env:Path)) {
    if (-not $source) { continue }
    foreach ($entry in ($source -split ';')) {
      $trimmed = $entry.Trim()
      if ($trimmed -and -not $seen.ContainsKey($trimmed.ToLowerInvariant())) {
        $seen[$trimmed.ToLowerInvariant()] = $true
        $merged += $trimmed
      }
    }
  }
  if ($merged.Count) { $env:Path = $merged -join ';' }
}
function Stop-BackendOnPort3000 {
  # Kill ALL node backends listening on 3000, not just the first owner:
  # an old backend left running serves the STALE dist (old asset hash,
  # exports without downloadAuthenticated) while health still answers,
  # and also locks better-sqlite3 during npm ci. Loop until the port
  # is really free; refuse to continue if something else holds it.
  foreach ($attempt in 1..10) {
    $owners = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue |
      Select-Object -ExpandProperty OwningProcess -Unique)
    if (-not $owners.Count) { return }
    foreach ($ownerId in $owners) {
      $proc = Get-Process -Id $ownerId -ErrorAction SilentlyContinue
      if (-not $proc) { continue }
      if ($proc.ProcessName -ne 'node') {
        throw "Port 3000 is held by $($proc.ProcessName) (PID $ownerId), not the Proctify backend. Close it, then re-run."
      }
      Write-Host "Stopping old backend node PID $ownerId on port 3000..."
      & taskkill.exe /PID $ownerId /T /F 2>$null | Out-Null
      Stop-Process -Id $ownerId -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Seconds 1
  }
  $left = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue)
  if ($left.Count) { throw 'Port 3000 is still busy after stopping old backends. Close the old backend window, then re-run.' }
}
function Test-ServedBuildIsCurrent {
  # Prove the backend now answering on 3000 serves THIS build, not a
  # stale dist from an old backend: served index must reference the
  # same hashed JS asset as apps\teacher\dist\index.html, that asset
  # must contain the authenticated-download code (the
  # downloadAuthenticated marker strings that survive minification:
  # 'content-disposition' + 'Export failed'), and /api/health version
  # must match services\backend\package.json.
  $distIndex = Join-Path $root 'apps\teacher\dist\index.html'
  if (-not (Test-Path $distIndex)) { return 'apps\teacher\dist\index.html missing - build did not produce dist' }
  $localHtml = Get-Content $distIndex -Raw
  if ($localHtml -notmatch 'assets/(index-[A-Za-z0-9_-]+\.js)') { return 'no hashed JS asset in local dist\index.html' }
  $localAsset = $Matches[1]
  try {
    $servedHtml = (Invoke-WebRequest -Uri 'http://localhost:3000/' -UseBasicParsing -TimeoutSec 5).Content
  } catch { return "served index fetch failed: $($_.Exception.Message)" }
  if ($servedHtml -notmatch 'assets/(index-[A-Za-z0-9_-]+\.js)') { return 'no hashed JS asset in served index' }
  $servedAsset = $Matches[1]
  if ($servedAsset -ne $localAsset) {
    return "stale build served: backend serves $servedAsset, this build is $localAsset"
  }
  try {
    $servedJs = (Invoke-WebRequest -Uri "http://localhost:3000/assets/$servedAsset" -UseBasicParsing -TimeoutSec 10).Content
  } catch { return "served asset fetch failed: $($_.Exception.Message)" }
  if ($servedJs -notmatch 'content-disposition' -or $servedJs -notmatch 'Export failed') {
    return "served $servedAsset lacks downloadAuthenticated export code (stale dist)"
  }
  try {
    $health = Invoke-RestMethod -Uri 'http://localhost:3000/api/health' -TimeoutSec 5
  } catch { return "health fetch failed: $($_.Exception.Message)" }
  $backendVersion = (Get-Content (Join-Path $root 'services\backend\package.json') -Raw | ConvertFrom-Json).version
  if ($health.version -ne $backendVersion) {
    return "stale backend version: health reports $($health.version), package.json is $backendVersion"
  }
  Write-Host "Served build verified: $servedAsset (downloadAuthenticated present), backend v$backendVersion."
  return $null
}

# --- 1. Pull latest main ----------------------------------------------
Step '1/7 Pull latest main'
Require-Command 'git' 'Install Git for Windows, reopen PowerShell, re-run.'
# Tracked changes only: untracked scratch files must not block the batch.
$dirty = & git status --porcelain --untracked-files=no
if ($dirty) {
  Write-Host $dirty
  throw 'Tracked files have uncommitted changes. Commit/stash them first - this script never discards your work.'
}
Invoke-Checked 'git' @('checkout', 'main') 'git checkout main'
Invoke-Checked 'git' @('pull', '--ff-only') 'git pull --ff-only'
Write-Host "Now at: $(& git log -1 --oneline)"

# --- 2. Supabase migrations -------------------------------------------
Step '2/7 Supabase migrations (supabase db push --remote)'
if ($SkipSupabase) {
  Write-Host 'Skipped (-SkipSupabase).'
} else {
  $supabase = Get-Command 'supabase' -ErrorAction SilentlyContinue
  if ($supabase) {
    Invoke-Checked 'supabase' @('db', 'push', '--remote') 'supabase db push --remote'
  } elseif (Get-Command 'npx' -ErrorAction SilentlyContinue) {
    Write-Host 'Supabase CLI not installed; using npx supabase (one-time download).'
    Invoke-Checked 'npx' @('-y', 'supabase', 'db', 'push', '--remote') 'npx supabase db push --remote'
  } else {
    throw 'Neither supabase nor npx found. Install Node 22 (includes npx), reopen PowerShell, re-run.'
  }
  Write-Host 'Migrations applied. (If it asked to link/login first: supabase login, then supabase link, then re-run.)'
}

# --- 3. Install + build ------------------------------------------------
Step '3/7 Install dependencies and build Teacher'
Stop-BackendOnPort3000
Require-Command 'node' 'Install Node 22 from https://nodejs.org, reopen PowerShell, re-run.'
Require-Command 'npm.cmd'  'Install Node 22 from https://nodejs.org, reopen PowerShell, re-run.'
$nodeMajor = [int]((& node -p 'process.versions.node.split(String.fromCharCode(46))[0]'))
if ($nodeMajor -lt 22) { throw "Node $nodeMajor found; Proctify needs Node 22+. Upgrade, reopen PowerShell, re-run." }

Push-Location (Join-Path $root 'services\backend')
try {
  # better-sqlite3 13.2.0 ships a Windows prebuild; --ignore-scripts stops
  # npm's implicit node-gyp rebuild (which would demand Visual Studio).
  Invoke-Checked 'npm.cmd' @('ci', '--ignore-scripts') 'npm ci (backend, prebuild)'
  Invoke-Checked 'node' @('scripts/check-native.js') 'better-sqlite3 prebuild check'
} finally { Pop-Location }

Push-Location (Join-Path $root 'services\kiosk-agent')
try { Invoke-Checked 'npm.cmd' @('ci') 'npm ci (kiosk agent)' } finally { Pop-Location }

Push-Location (Join-Path $root 'apps\teacher')
try {
  Invoke-Checked 'npm.cmd' @('ci') 'npm ci (teacher)'
  Invoke-Checked 'npm.cmd' @('run', 'build') 'teacher admin build'
  Invoke-Checked 'npm.cmd' @('run', 'build:student') 'teacher student build'
} finally { Pop-Location }
Write-Host 'Builds OK.'

# --- 4. CCTV native detection ------------------------------------------
Step '4/7 CCTV native detection setup (no Docker)'
Update-PathFromRegistry
if ($SkipCctv) {
  Write-Host 'Skipped (-SkipCctv). Teacher page CCTV > Start detection sets up automatically later.'
} else {
  & powershell -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\setup-native-detection.ps1')
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'CCTV setup did not finish (see above). Exams still work; fix CCTV later from the CCTV page.' -ForegroundColor Yellow
  }
}

# --- 5. Start backend + agent ------------------------------------------
Step '5/7 Start backend + kiosk agent'
# CCTV setup may have just installed Python; refresh again so the
# backend window inherits the new PATH.
Update-PathFromRegistry
if ($NoStart) {
  Write-Host 'Skipped (-NoStart). Start manually:'
  Write-Host '  cd services\backend; npm start'
  Write-Host '  $env:CBT_KIOSK_WINDOWED="1"; cd services\kiosk-agent; npm start'
} else {
  $backendDir = Join-Path $root 'services\backend'
  $agentDir   = Join-Path $root 'services\kiosk-agent'
  # Nothing old may answer on 3000 (CCTV setup takes minutes; an old
  # backend could have been restarted meanwhile and would serve the
  # stale dist while the new one fails with EADDRINUSE).
  Stop-BackendOnPort3000
  $startBackend = {
    Start-Process powershell -ArgumentList @(
      '-NoExit', '-Command', "Set-Location '$backendDir'; npm start"
    ) | Out-Null
  }
  $waitHealthy = {
    foreach ($i in 1..30) {
      Start-Sleep -Seconds 2
      try {
        $r = Invoke-RestMethod -Uri 'http://localhost:3000/api/health' -TimeoutSec 3
        if ($r) { return $true }
      } catch { }
    }
    return $false
  }
  & $startBackend
  Start-Process powershell -ArgumentList @(
    '-NoExit', '-Command', "`$env:CBT_KIOSK_WINDOWED='1'; Set-Location '$agentDir'; npm start"
  ) | Out-Null

  Write-Host 'Waiting for backend health (up to 60s)...'
  $healthy = & $waitHealthy
  if ($healthy) {
    $stale = Test-ServedBuildIsCurrent
    if ($stale) {
      Write-Host "Served build check failed ($stale). Killing all backends on 3000 and restarting once..." -ForegroundColor Yellow
      Stop-BackendOnPort3000
      & $startBackend
      $healthy = & $waitHealthy
      if ($healthy) { $stale = Test-ServedBuildIsCurrent }
    }
    if (-not $healthy -or $stale) {
      throw "Backend on port 3000 is not serving this build ($stale). Close every old backend window, then re-run."
    }
    Write-Host 'Backend healthy: http://localhost:3000'
    Start-Process 'http://localhost:3000'
  } else {
    Write-Host 'Backend did not answer yet - read the backend window for the exact error (port 3000 busy = old server still running).' -ForegroundColor Yellow
  }
  Write-Host 'Agent runs windowed on this PC (Alt+Tab works). Approve this PC once in Laboratory if it appears as pending.'
}

# --- 6. Tunnel instructions (optional, for remote testing) -------------
Step '6/7 Optional: Cloudflare tunnel for remote testing'
Write-Host 'Only if Muse must test THIS laptop. In a new PowerShell window run:'
Write-Host '  cloudflared tunnel --url http://localhost:3000'
Write-Host 'Send Muse the https://....trycloudflare.com URL it prints.'
Write-Host 'STOP the tunnel (Ctrl+C) as soon as testing is done. Never share .env or secrets.'

# --- 7. Release tag (asks first, default No) ----------------------------
Step '7/7 Release tag for installers'
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$tag = $ReleaseTag
if (-not $tag) {
  $answer = Read-Host "Create and push release tag v$version now? This builds Teacher + Student installers on GitHub. [y/N]"
  if ($answer -match '^[Yy]') { $tag = "v$version" }
}
if ($tag) {
  if ($tag -notmatch '^v\d+\.\d+\.\d+$') { throw "Release tag must look like v1.0.0 (got '$tag')." }
  $existing = & git tag --list $tag
  if ($existing) { throw "Tag $tag already exists. Bump version in package.json files first, or delete the tag deliberately." }
  Invoke-Checked 'git' @('tag', $tag) "git tag $tag"
  Invoke-Checked 'git' @('push', 'origin', $tag) "git push origin $tag"
  Write-Host "Tag $tag pushed. GitHub Actions builds Windows/Linux installers + SHA256SUMS;"
  Write-Host 'website Downloads page shows them automatically when the release is published.'
} else {
  Write-Host "No tag created. When ready: git tag v$version; git push origin v$version"
}

Write-Host "`nFINAL BATCH DONE." -ForegroundColor Green
Write-Host 'Next in the browser: Faculty Portal > Labs > revoke old pairing, create new pairing,'
Write-Host 'enter the 6-digit code in Teacher Hybrid, Publish > lab Pull. No env paste.'
Write-Host 'No package key to copy - pairing shares it automatically.'
