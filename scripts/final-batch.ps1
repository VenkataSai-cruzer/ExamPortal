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
Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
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
  Write-Host 'Skipped (-SkipCctv). Teacher page CCTV > Set up detection does the same later.'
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
  Start-Process powershell -ArgumentList @(
    '-NoExit', '-Command', "Set-Location '$backendDir'; npm start"
  ) | Out-Null
  Start-Process powershell -ArgumentList @(
    '-NoExit', '-Command', "`$env:CBT_KIOSK_WINDOWED='1'; Set-Location '$agentDir'; npm start"
  ) | Out-Null

  Write-Host 'Waiting for backend health (up to 60s)...'
  $healthy = $false
  foreach ($i in 1..30) {
    Start-Sleep -Seconds 2
    try {
      $r = Invoke-RestMethod -Uri 'http://localhost:3000/api/health' -TimeoutSec 3
      if ($r) { $healthy = $true; break }
    } catch { }
  }
  if ($healthy) {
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
