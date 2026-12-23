#!/usr/bin/env bash
# One-time native CCTV detection setup (no Docker): OpenCV/numpy +
# YOLOX-Tiny model (~20 MB, Apache-2.0) downloaded once.
set -euo pipefail
cd "$(dirname "$0")/.."
PY="${CBT_PYTHON:-python3}"
command -v "$PY" >/dev/null || { echo "Python 3 not found. Install python3 + pip, then re-run."; exit 1; }
"$PY" -m pip install -r detector/requirements.txt
"$PY" detector/proctify_detector.py --download-model
"$PY" detector/proctify_detector.py --check
echo 'Native detection ready. Open Proctify CCTV and press "Start detection (no Docker)".'
