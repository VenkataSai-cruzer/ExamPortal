# Native CCTV detection — no Docker

Detection can run directly on the teacher/server PC. Docker/Frigate is
now optional/advanced; the default path is the bundled native detector.

## How it works

```text
Camera 1/2 (RTSP lab camera or phone MJPEG)
  -> detector/proctify_detector.py (Python + OpenCV DNN, CPU)
  -> YOLOX-Tiny ONNX (person + cell phone, COCO)
  -> centroid/IoU tracking IDs, zones, count, movement rules
  -> POST /api/cctv/events/webhook (shared secret, JPEG snapshot)
  -> CCTV page + Live Monitor pop-up/sound (teacher review only)
```

The Proctify backend spawns/stops the detector from the CCTV page
(**Start detection (no Docker)** / **Stop detection**, speed 2/5/10 fps).
Camera config, including passwords, is passed over the child's stdin —
never written to a file or shown in process arguments. Detector status
and the last log lines are shown on the CCTV page.

## One-time setup (home / development)

1. Install **Python 3.11+** from python.org (Windows: tick
   "Add python.exe to PATH").
2. From the repo folder, once:

   ```powershell
   .\scripts\setup-native-detection.ps1
   ```

   Linux/Mint: `./scripts/setup-native-detection.sh`

   This installs `detector/requirements.txt` (OpenCV headless + numpy)
   and downloads the model once to `detector/models/yolox_tiny.onnx`
   (~20 MB). Re-running is safe; the model is not re-downloaded.
3. Start Proctify, save Camera 1 (phone `/video` URL at home, RTSP in
   the lab), press **Start detection (no Docker)**.
4. Walk in front of the camera and hold a phone up. Expected: person
   zone/count/phone alerts in CCTV + Live Monitor with snapshots.

No camera/model handy? Synthetic pipeline test:

```powershell
py -3 detector\proctify_detector.py --mock
```

(with `PROCTIFY_CCTV_SECRET` set to the server webhook secret; the
backend-spawned detector gets its secret automatically.)

## Model and licence

- **YOLOX-Tiny**, Megvii, **Apache-2.0** (code and weights), COCO
  pretrained, 416x416, ~20 MB ONNX, COCO mAP ~32.8. Downloaded from the
  upstream YOLOX GitHub release `0.1.1rc0`. Not committed to this repo
  (`.gitignore`d); the Teacher installer will bundle it.
- OpenCV (Apache-2.0) and numpy (BSD) via pip wheels.

## Honest accuracy / CPU limits

- Small CPU model: a clear person in view is detected reliably enough
  for alerts; a **small phone at distance, under a desk, or in poor
  light will often be missed**. Treat phone alerts as a bonus signal,
  not a guarantee.
- Tracking follows bodies, not identities; occlusion merges/swaps IDs,
  so counts can be wrong when students overlap.
- Standing vs sitting cannot be distinguished from a bounding box;
  door-zone entry, zone crossings and path length are proxies.
- CPU: 1 camera at 5 fps is OK on a modern laptop; 2 cameras at 5 fps
  roughly doubles detector CPU. Use 2 fps on weak server PCs. MJPEG
  phone streams add decode load. No GPU is used.
- Person-count mismatch only fires when one camera (or a full-room
  preset) is expected to see everyone and the count is stable; with
  two partial views, counts would double-count.
- Alerts are evidence for teacher review. No marks deduction, no
  automatic disqualification.

## Installer plan (Teacher app)

Faculty must never run scripts. The Teacher installer will bundle an
embeddable Python, the OpenCV/numpy wheels, and
`detector/models/yolox_tiny.onnx`, then Proctify starts/stops the
detector itself. Student kiosk PCs need none of this. Frigate/Docker
remains an advanced option for sites that already run it.
