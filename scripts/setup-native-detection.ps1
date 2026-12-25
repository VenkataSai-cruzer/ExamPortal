# One-time native CCTV detection setup (no Docker).
#
# Run from the repo folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-native-detection.ps1
# (Plain .\scripts\setup-native-detection.ps1 fails on a default Windows
#  install with "running scripts is disabled on this system".)
#
# What it does, once:
#   1. Finds a real Python 3.10-3.13 (prefer 3.12) via PATH refreshed
#      from the registry, the PythonCore registry keys, the standard
#      per-user/all-users install folders, and the py launcher - so a
#      winget install done seconds ago is found without reopening
#      PowerShell. The Microsoft Store python.exe stub is rejected.
#   2. Creates services\detector\.venv and installs OpenCV + numpy INTO IT, so
#      no admin rights, no pip --user confusion, and Proctify always
#      spawns exactly this interpreter.
#   3. Downloads the YOLOX-Tiny model (~20 MB, Apache-2.0), resuming a
#      partial download and verifying its SHA256.
#   4. Proves the install: detector --check --load-model must pass.
# Re-running is safe. The Teacher installer will bundle all of this
# later so faculty never run scripts.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$detectorDir = if ($env:CBT_DETECTOR_SOURCE) { $env:CBT_DETECTOR_SOURCE } else { Join-Path $root 'services\detector' }
if (-not (Test-Path $detectorDir)) { $detectorDir = Join-Path $root 'detector' }
$detectorHome = if ($env:CBT_DETECTOR_HOME) { $env:CBT_DETECTOR_HOME } else { $detectorDir }
New-Item -ItemType Directory -Force -Path $detectorHome | Out-Null
$venvDir = Join-Path $detectorHome '.venv'
$venvPython = Join-Path $venvDir 'Scripts\python.exe'
$detectorScript = Join-Path $detectorDir 'proctify_detector.py'
$requirements = Join-Path $detectorDir 'requirements.txt'

function Invoke-Checked {
  param([string]$Exe, [string[]]$Arguments, [string]$What)
  & $Exe @Arguments
  # Windows PowerShell 5.1 does NOT stop on a native command's non-zero
  # exit code even with $ErrorActionPreference='Stop', so check it
  # explicitly or a failed pip/model step would still print "ready".
  if ($LASTEXITCODE -ne 0) {
    Write-Host "FAILED: $What (exit code $LASTEXITCODE). Fix the error above and re-run this script."
    exit 1
  }
}

function Update-PathFromRegistry {
  # A shell opened before Python was installed keeps the old PATH, so
  # `py`/`python` stay invisible even though winget just installed
  # Python 3.12. Re-read Machine + User PATH from the registry and
  # merge (keeping any entries this process already had).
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

function Test-PythonCandidate {
  param([string]$Exe, [string[]]$Prefix)
  if ($null -eq $Prefix) { $Prefix = @() }
  if ($Exe -match '[\\/]' -and -not (Test-Path -LiteralPath $Exe)) { return $null }
  # Prints "<executable>|<major>.<minor>" only for a usable Python.
  $probe = 'import sys; print(sys.executable + "|" + str(sys.version_info[0]) + "." + str(sys.version_info[1]))'
  try {
    $out = & $Exe @Prefix -c $probe 2>$null
  } catch {
    return $null
  }
  if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
  $parts = ($out | Select-Object -Last 1) -split '\|'
  if ($parts.Length -ne 2) { return $null }
  $executable = $parts[0]
  # Microsoft Store app-execution alias: not a real Python.
  if ($executable -match 'WindowsApps') { return $null }
  $version = $parts[1] -split '\.'
  $major = [int]$version[0]; $minor = [int]$version[1]
  if ($major -ne 3 -or $minor -lt 10 -or $minor -gt 13) { return $null }
  return @{ Exe = $Exe; Prefix = $Prefix; Executable = $executable; Version = $parts[1] }
}

Write-Host 'STEP 1/4: Finding Python'
# --- 1. Find Python ---------------------------------------------------
# NOTE: candidates are objects, not nested arrays: slicing a 1-element
# array with [1..0] in PowerShell yields indices 1,0 and corrupts the
# argument list (the old script's `python` fallback never worked).
# The candidate list is rebuilt on every search: after a winget
# install the PATH, registry keys and install folders all change, and
# this same shell must see the new Python without being reopened.
function Get-PythonCandidates {
  Update-PathFromRegistry
  # Script scope: the nested Add-Candidate helper must append to the
  # same list this function returns (a plain $list would be local).
  $script:candidateList = @()
  $seen = @{}
  function Add-Candidate([string]$Exe, [string[]]$Prefix) {
    if (-not $Exe) { return }
    if ($null -eq $Prefix) { $Prefix = @() }
    $key = ($Exe + ' ' + ($Prefix -join ' ')).ToLowerInvariant()
    if ($seen.ContainsKey($key)) { return }
    $seen[$key] = $true
    $script:candidateList += @{ Exe = $Exe; Prefix = $Prefix }
  }
  if ($env:CBT_PYTHON) { Add-Candidate $env:CBT_PYTHON @() }

  $versions = @('3.12', '3.11', '3.13', '3.10')
  # 1. Registry: where the python.org / winget installer registered
  #    itself, even when PATH was never updated for this shell.
  foreach ($version in $versions) {
    foreach ($hive in @('HKCU:', 'HKLM:')) {
      foreach ($view in @('', 'WOW6432Node\')) {
        $keyPath = "$hive\SOFTWARE\${view}Python\PythonCore\$version\InstallPath"
        $installPath = Get-ItemPropertyValue -Path $keyPath -Name '(Default)' -ErrorAction SilentlyContinue
        if ($installPath) {
          Add-Candidate (Join-Path $installPath 'python.exe') @()
        }
        $executablePath = Get-ItemPropertyValue -Path $keyPath -Name 'ExecutablePath' -ErrorAction SilentlyContinue
        if ($executablePath) { Add-Candidate $executablePath @() }
      }
    }
  }
  # 2. Standard install folders: winget per-user installs land in
  #    %LOCALAPPDATA%\Programs\Python\Python312, all-users installs in
  #    Program Files, and neither is on this shell's stale PATH.
  #    winget/elevation may also have installed under a DIFFERENT
  #    profile than this shell's %LOCALAPPDATA% (e.g. C:\Users\Admin
  #    while setup runs as another user), so search EVERY profile:
  #    C:\Users\*\AppData\Local\Programs\Python\Python312 etc.,
  #    own profile first.
  $pythonRoots = @()
  if ($env:LOCALAPPDATA) { $pythonRoots += Join-Path $env:LOCALAPPDATA 'Programs\Python' }
  $usersRoots = @()
  if ($env:SystemDrive) { $usersRoots += "$env:SystemDrive\Users" }
  if ($env:LOCALAPPDATA -match '^([A-Za-z]:\\Users)\\') { $usersRoots += $Matches[1] }
  if (-not $usersRoots.Count) { $usersRoots += 'C:\Users' }
  foreach ($usersRoot in ($usersRoots | Select-Object -Unique)) {
    $profiles = Get-ChildItem -LiteralPath $usersRoot -Directory -ErrorAction SilentlyContinue
    foreach ($profile in $profiles) {
      if ($profile.Name -match '^(Public|Default|Default User|All Users)$') { continue }
      $pythonRoots += Join-Path $profile.FullName 'AppData\Local\Programs\Python'
    }
  }
  $roots = @($pythonRoots | Select-Object -Unique)
  if ($env:ProgramFiles) { $roots += $env:ProgramFiles }
  if (${env:ProgramFiles(x86)}) { $roots += ${env:ProgramFiles(x86)} }
  foreach ($version in $versions) {
    $folder = 'Python' + ($version -replace '\.', '')
    foreach ($rootDir in $roots) {
      Add-Candidate (Join-Path $rootDir "$folder\python.exe") @()
    }
    Add-Candidate "C:\$folder\python.exe" @()
  }
  # 3. py launcher by full path (any profile's Launcher folder /
  #    System32), then whatever PATH now resolves.
  $launchers = @()
  foreach ($pythonRoot in ($pythonRoots | Select-Object -Unique)) {
    $launchers += Join-Path $pythonRoot 'Launcher\py.exe'
  }
  if ($env:SystemRoot) { $launchers += Join-Path $env:SystemRoot 'py.exe' }
  $launchers += 'py'
  foreach ($launcher in $launchers) {
    foreach ($version in $versions) { Add-Candidate $launcher @("-$version") }
    Add-Candidate $launcher @('-3')
  }
  Add-Candidate 'python' @()
  Add-Candidate 'python3' @()
  return $script:candidateList
}

function Find-Python {
  foreach ($candidate in (Get-PythonCandidates)) {
    $found = Test-PythonCandidate -Exe $candidate.Exe -Prefix $candidate.Prefix
    if ($found) { return $found }
  }
  return $null
}

# Existing detector venv first: it is the interpreter the backend
# probes first, so setup must never claim "no Python" while a usable
# venv exists (it can be repaired in place below).
$py = $null
if (Test-Path $venvPython) { $py = Test-PythonCandidate -Exe $venvPython -Prefix @() }
if (-not $py) { $py = Find-Python }
function Find-Winget {
  # winget.exe lives in %LOCALAPPDATA%\Microsoft\WindowsApps, which a
  # stale PATH (shell/backend opened before App Installer existed)
  # may not contain. Search every profile by full path, like Python.
  $cmd = Get-Command winget -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  $roots = @()
  if ($env:LOCALAPPDATA) { $roots += $env:LOCALAPPDATA }
  $usersRoot = if ($env:SystemDrive) { "$env:SystemDrive\Users" } else { 'C:\Users' }
  foreach ($profile in (Get-ChildItem -LiteralPath $usersRoot -Directory -ErrorAction SilentlyContinue)) {
    if ($profile.Name -match '^(Public|Default|Default User|All Users)$') { continue }
    $roots += Join-Path $profile.FullName 'AppData\Local'
  }
  foreach ($rootDir in ($roots | Select-Object -Unique)) {
    $candidate = Join-Path $rootDir 'Microsoft\WindowsApps\winget.exe'
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  return $null
}
$winget = if (-not $py) { Find-Winget } else { $null }
if (-not $py -and $winget) {
  Write-Host 'Python not found. Installing Python 3.12 automatically (one time)...'
  # Per-user scope first: no admin prompt, installs where the search
  # above looks. Fall back to default scope if that is refused.
  & $winget install --id Python.Python.3.12 -e --scope user --silent --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) {
    & $winget install --id Python.Python.3.12 -e --silent --accept-package-agreements --accept-source-agreements
  }
  # winget may report "already installed" and change nothing, or may
  # have installed into %LOCALAPPDATA%\Programs\Python\Python312
  # without touching this shell's PATH. Either way, search again from
  # scratch (refreshed PATH + registry + install folders).
  $py = Find-Python
}
if (-not $py) {
  Write-Host 'No usable Python 3.10-3.13 found (the Microsoft Store stub does not count).'
  Write-Host 'Searched: refreshed PATH, Python registry keys,'
  Write-Host '  C:\Users\*\AppData\Local\Programs\Python\Python312 (every profile),'
  Write-Host '  Program Files, py launcher.'
  Write-Host 'Fix, in order:'
  Write-Host '  1. Install Python 3.12 from https://www.python.org/downloads/'
  Write-Host '     and tick "Add python.exe to PATH" in the installer.'
  Write-Host '     (Or: winget install Python.Python.3.12)'
  Write-Host '  2. If typing `python` opens the Microsoft Store: Windows Settings >'
  Write-Host '     Apps > Advanced app settings > App execution aliases > turn OFF'
  Write-Host '     python.exe and python3.exe.'
  Write-Host '  3. Re-run this script (no need to reopen PowerShell).'
  exit 1
}
Write-Host "Using Python $($py.Version): $($py.Executable)"

Write-Host 'STEP 2/4: Preparing detector environment'
# --- 2. Virtual environment ------------------------------------------
if (Test-Path $venvDir) {
  $existing = if (Test-Path $venvPython) { Test-PythonCandidate -Exe $venvPython -Prefix @() } else { $null }
  if (-not $existing) {
    Write-Host 'Existing detector environment is incomplete/broken; recreating it.'
    # Guarded: only ever delete the exact venv folder under detector home.
    if ($venvDir -eq (Join-Path $detectorHome '.venv')) {
      Remove-Item -Recurse -Force $venvDir
    }
  }
}
if (-not (Test-Path $venvPython)) {
  Write-Host 'Creating services\detector\.venv ...'
  Invoke-Checked -Exe $py.Exe -Arguments (@($py.Prefix) + @('-m', 'venv', $venvDir)) -What 'creating services\detector\.venv'
}
if (-not (Test-Path $venvPython)) {
  Write-Host "FAILED: $venvPython was not created. Re-run this script; if it persists, delete services\detector\.venv and retry."
  exit 1
}

# --- 3. Packages (into the venv only) ---------------------------------
Write-Host 'STEP 3/4: Installing OpenCV + numpy (one-time, ~110 MB download)'
& $venvPython -m pip --version 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  & $venvPython -m ensurepip --upgrade
}
& $venvPython -m pip --version 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) {
  # pip cannot be healed in place (half-created venv): recreate once.
  Write-Host 'pip missing in detector environment; recreating it.'
  if ($venvDir -eq (Join-Path $detectorHome '.venv')) {
    Remove-Item -Recurse -Force $venvDir
  }
  Invoke-Checked -Exe $py.Exe -Arguments (@($py.Prefix) + @('-m', 'venv', $venvDir)) -What 'recreating detector environment'
  Invoke-Checked -Exe $venvPython -Arguments @('-m', 'ensurepip', '--upgrade') -What 'ensuring pip in detector environment'
}
function Install-Packages {
  param([string[]]$Extra)
  # Retry transient network/SSL/antivirus interruptions; pip resumes
  # from cache so a retry is cheap.
  for ($attempt = 1; $attempt -le 3; $attempt++) {
    & $venvPython -m pip install --disable-pip-version-check --retries 5 --timeout 60 @Extra -r $requirements
    if ($LASTEXITCODE -eq 0) { return }
    if ($attempt -lt 3) {
      Write-Host "Download interrupted; retrying ($($attempt + 1)/3) ..."
      Start-Sleep -Seconds 3
    }
  }
  Write-Host 'FAILED: package download after 3 attempts. Check internet, then press Start detection again (it resumes safely).'
  exit 1
}
Install-Packages -Extra @()
& $venvPython -c 'import cv2, numpy' 2>$null
if ($LASTEXITCODE -ne 0) {
  # Half-installed wheel can look "satisfied" to pip: force once.
  Write-Host 'OpenCV install incomplete; force-reinstalling once ...'
  Install-Packages -Extra @('--force-reinstall')
}

# --- 4. Model + proof --------------------------------------------------
Write-Host 'STEP 4/4: Downloading/verifying detection model (~20 MB, resumes if interrupted)'
Invoke-Checked -Exe $venvPython -Arguments @($detectorScript, '--download-model') -What 'downloading the YOLOX-Tiny model'
Write-Host 'Verifying the detector environment and that the model loads ...'
Invoke-Checked -Exe $venvPython -Arguments @($detectorScript, '--check', '--load-model') -What 'detector --check --load-model'

Write-Host ''
Write-Host 'Native detection ready. Next, in order:'
Write-Host '  1. Start Proctify and open the CCTV page.'
Write-Host '  2. Save Camera 1 (phone IP Webcam: http://<phone-ip>:8080/video).'
Write-Host '  3. Press "Start detection" and watch the panel: it must'
Write-Host '     show frames flowing, fps and persons - not just "running".'
Write-Host '  4. If Windows Firewall asks about python.exe, allow it on Private networks.'
