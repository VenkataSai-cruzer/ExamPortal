# One-time native CCTV detection setup (no Docker).
#
# Run from the repo folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-native-detection.ps1
# (Plain .\scripts\setup-native-detection.ps1 fails on a default Windows
#  install with "running scripts is disabled on this system".)
#
# What it does, once:
#   1. Finds a real Python 3.10-3.13 (prefer 3.12). The Microsoft Store
#      python.exe stub is detected and rejected.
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

function Test-PythonCandidate {
  param([string]$Exe, [string[]]$Prefix)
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

# --- 1. Find Python ---------------------------------------------------
# NOTE: candidates are objects, not nested arrays: slicing a 1-element
# array with [1..0] in PowerShell yields indices 1,0 and corrupts the
# argument list (the old script's `python` fallback never worked).
$candidates = @(
  @{ Exe = 'py'; Prefix = @('-3.12') },
  @{ Exe = 'py'; Prefix = @('-3.11') },
  @{ Exe = 'py'; Prefix = @('-3.13') },
  @{ Exe = 'py'; Prefix = @('-3.10') },
  @{ Exe = 'py'; Prefix = @('-3') },
  @{ Exe = 'python'; Prefix = @() },
  @{ Exe = 'python3'; Prefix = @() }
)
if ($env:CBT_PYTHON) {
  $candidates = @(@{ Exe = $env:CBT_PYTHON; Prefix = @() }) + $candidates
}
$py = $null
foreach ($candidate in $candidates) {
  $py = Test-PythonCandidate -Exe $candidate.Exe -Prefix $candidate.Prefix
  if ($py) { break }
}
if (-not $py -and (Get-Command winget -ErrorAction SilentlyContinue)) {
  Write-Host 'Python not found. Installing Python 3.12 automatically (one time)...'
  & winget install --id Python.Python.3.12 -e --silent --accept-package-agreements --accept-source-agreements
  foreach ($candidate in $candidates) { $py = Test-PythonCandidate -Exe $candidate.Exe -Prefix $candidate.Prefix; if ($py) { break } }
}
if (-not $py) {
  Write-Host 'No usable Python 3.10-3.13 found (the Microsoft Store stub does not count).'
  Write-Host 'Fix, in order:'
  Write-Host '  1. Install Python 3.12 from https://www.python.org/downloads/'
  Write-Host '     and tick "Add python.exe to PATH" in the installer.'
  Write-Host '     (Or: winget install Python.Python.3.12)'
  Write-Host '  2. If typing `python` opens the Microsoft Store: Windows Settings >'
  Write-Host '     Apps > Advanced app settings > App execution aliases > turn OFF'
  Write-Host '     python.exe and python3.exe.'
  Write-Host '  3. Close and reopen PowerShell, then re-run this script.'
  exit 1
}
Write-Host "Using Python $($py.Version): $($py.Executable)"

# --- 2. Virtual environment ------------------------------------------
if (Test-Path $venvPython) {
  $existing = Test-PythonCandidate -Exe $venvPython -Prefix @()
  if (-not $existing) {
    Write-Host 'Existing services\detector\.venv is broken; recreating it.'
    # Guarded: only ever delete the exact venv folder under detector\.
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
Write-Host 'Installing OpenCV + numpy into services\detector\.venv (one-time, ~110 MB download) ...'
Invoke-Checked -Exe $venvPython -Arguments @('-m', 'ensurepip', '--upgrade') -What 'ensuring pip in services\detector\.venv'
Invoke-Checked -Exe $venvPython -Arguments @('-m', 'pip', 'install', '--disable-pip-version-check', '-r', $requirements) -What 'pip install detector\requirements.txt'

# --- 4. Model + proof --------------------------------------------------
Write-Host 'Downloading/verifying the detection model (~20 MB, resumes if interrupted) ...'
Invoke-Checked -Exe $venvPython -Arguments @($detectorScript, '--download-model') -What 'downloading the YOLOX-Tiny model'
Write-Host 'Verifying the detector environment and that the model loads ...'
Invoke-Checked -Exe $venvPython -Arguments @($detectorScript, '--check', '--load-model') -What 'detector --check --load-model'

Write-Host ''
Write-Host 'Native detection ready. Next, in order:'
Write-Host '  1. Start Proctify and open the CCTV page.'
Write-Host '  2. Save Camera 1 (phone IP Webcam: http://<phone-ip>:8080/video).'
Write-Host '  3. Press "Start detection (no Docker)" and watch the panel: it must'
Write-Host '     show frames flowing, fps and persons - not just "running".'
Write-Host '  4. If Windows Firewall asks about python.exe, allow it on Private networks.'
