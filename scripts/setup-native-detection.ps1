# One-time native CCTV detection setup (no Docker).
# Installs OpenCV/numpy for Python 3 and downloads the YOLOX-Tiny model
# (~20 MB, Apache-2.0) once. After this, start/stop detection from the
# Proctify CCTV page. The Teacher installer will bundle all of this later.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$py = $null
foreach ($candidate in @(@('py', '-3'), @('python'), @('python3'))) {
  try {
    & $candidate[0] @($candidate[1..($candidate.Length - 1)]) --version *> $null
    if ($LASTEXITCODE -eq 0) { $py = $candidate; break }
  } catch { }
}
if (-not $py) {
  Write-Host 'Python 3 not found. Install Python 3.11+ from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then re-run this script.'
  exit 1
}
$pyExe = $py[0]
$pyArgs = @($py[1..($py.Length - 1)])
Write-Host "Using Python: $pyExe $pyArgs"
& $pyExe @pyArgs -m pip install --upgrade pip
& $pyExe @pyArgs -m pip install -r detector/requirements.txt
& $pyExe @pyArgs detector/proctify_detector.py --download-model
& $pyExe @pyArgs detector/proctify_detector.py --check
Write-Host 'Native detection ready. Open Proctify CCTV and press "Start detection (no Docker)".'
