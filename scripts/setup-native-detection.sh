#!/usr/bin/env bash
# One-time native CCTV detection setup (no Docker).
#
#   ./scripts/setup-native-detection.sh
#
# Finds Python 3.10-3.13 (prefer 3.12), creates services/detector/.venv and
# installs OpenCV + numpy INTO IT (system pip on Mint/Ubuntu is
# externally-managed and refuses plain `pip install`), downloads the
# YOLOX-Tiny model (~20 MB, Apache-2.0, resumed + SHA256-verified),
# then proves the install with detector --check --load-model.
# Re-running is safe.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
DET="${CBT_DETECTOR_SOURCE:-$ROOT/services/detector}"; [ -d "$DET" ] || DET="$ROOT/detector"
HOME_DIR="${CBT_DETECTOR_HOME:-$DET}"; mkdir -p "$HOME_DIR"
VENV="$HOME_DIR/.venv"
VENV_PY="$VENV/bin/python"

usable_python() {
  # $1 = command; succeeds only for Python 3.10-3.13.
  "$1" -c 'import sys; raise SystemExit(0 if (3,10) <= sys.version_info[:2] <= (3,13) else 1)' 2>/dev/null
}

echo "STEP 1/4: Finding Python"
PY=""
for candidate in "$VENV_PY" "${CBT_PYTHON:-}" python3.12 python3.11 python3.13 python3.10 python3 python; do
  [ -n "$candidate" ] || continue
  if command -v "$candidate" >/dev/null 2>&1 && usable_python "$candidate"; then
    PY="$candidate"
    break
  fi
done
if [ -z "$PY" ]; then
  echo "No usable Python 3.10-3.13 found. Install Python 3.12 (python.org or your distro), then re-run this script." >&2
  exit 1
fi
echo "Using Python: $("$PY" -c 'import sys; print(sys.executable, sys.version.split()[0])')"

echo "STEP 2/4: Preparing detector environment"
# Self-heal half-finished runs: a venv folder with no python, or a
# python that no longer runs (base Python moved/removed), is recreated.
if [ -d "$VENV" ] && { [ ! -x "$VENV_PY" ] || ! usable_python "$VENV_PY"; }; then
  echo "Existing detector environment is incomplete/broken; recreating it."
  rm -rf "$VENV"
fi
if [ ! -x "$VENV_PY" ]; then
  echo "Creating detector environment ..."
  if ! "$PY" -m venv "$VENV"; then
    echo "Could not create the venv. On Mint/Ubuntu install it once:" >&2
    echo "  sudo apt install python3-venv" >&2
    echo "then re-run this script." >&2
    exit 1
  fi
fi

echo "STEP 3/4: Installing OpenCV + numpy (one-time, ~110 MB download)"
# pip inside a half-created venv can be missing: heal by recreating
# the venv once instead of failing the whole setup.
if ! "$VENV_PY" -m pip --version >/dev/null 2>&1; then
  "$VENV_PY" -m ensurepip --upgrade >/dev/null 2>&1 || true
fi
if ! "$VENV_PY" -m pip --version >/dev/null 2>&1; then
  echo "pip missing in detector environment; recreating it."
  rm -rf "$VENV"
  "$PY" -m venv "$VENV"
  "$VENV_PY" -m ensurepip --upgrade
fi
# Retry transient network/SSL/antivirus interruptions; pip resumes
# from its cache, so a retry is cheap. Then prove cv2 really imports:
# a half-installed wheel can look "satisfied" to pip.
install_packages() {
  "$VENV_PY" -m pip install --disable-pip-version-check --retries 5 --timeout 60 "$@"
}
attempt=1
until install_packages -r "$DET/requirements.txt"; do
  if [ "$attempt" -ge 3 ]; then
    echo "Package download failed after 3 attempts. Check internet, then press Start detection again (it resumes)." >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  echo "Download interrupted; retrying ($attempt/3) ..."
  sleep 3
done
if ! "$VENV_PY" -c 'import cv2, numpy' >/dev/null 2>&1; then
  echo "OpenCV install incomplete; force-reinstalling once ..."
  install_packages --force-reinstall -r "$DET/requirements.txt"
fi

echo "STEP 4/4: Downloading/verifying detection model (~20 MB, resumes if interrupted)"
"$VENV_PY" "$DET/proctify_detector.py" --download-model
echo "Verifying the detector environment and that the model loads ..."
"$VENV_PY" "$DET/proctify_detector.py" --check --load-model

echo
echo "Native detection ready. Next, in order:"
echo "  1. Start Proctify and open the CCTV page."
echo "  2. Save Camera 1 (phone IP Webcam: http://<phone-ip>:8080/video)."
echo "  3. Press \"Start detection\" and watch the panel: it must"
echo "     show frames flowing, fps and persons - not just \"running\"."
