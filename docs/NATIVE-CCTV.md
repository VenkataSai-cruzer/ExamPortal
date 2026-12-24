# Native CCTV detection — no Docker

Detection runs directly on the teacher/server PC. Docker/Frigate is
optional/advanced; the default path is the bundled native detector.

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
(**Start detection** / **Stop detection**, speed 2/5/10
fps). Camera config, including passwords, is passed over the child's
stdin — never written to a file or shown in process arguments, and
credentials are stripped from detector log lines before the UI sees
them.

**"Running" is not "detecting".** The detector sends a heartbeat
every 2 seconds (frames processed, actual fps, persons in view, last
frame, last detection). The CCTV panel only says **ON — frames
flowing** when frames arrived in the last 10 seconds; a running
process with no frames says so and lists what to check. If the
detector crashes, the panel shows the exit code and last log lines,
and the backend auto-restarts it with backoff (2s, 5s, 10s, 20s,
30s, then stops and asks you to fix the error). Pressing **Stop
detection** never auto-restarts.

## Exact steps — Windows home test (Android IP Webcam)

Do these in order. Steps 1–2 are one-time; steps 3–7 are every test.

1. **Install Python 3.12** from <https://www.python.org/downloads/>.
   In the installer tick **"Add python.exe to PATH"**. (3.10–3.13
   work; prefer 3.12. Do not use the Microsoft Store Python.)
   Check in a new PowerShell: `py -3.12 --version`
2. **One-time setup.** In PowerShell, from the repo folder
   (the folder containing `scripts\`):

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\setup-native-detection.ps1
   ```

   Plain `.\scripts\setup-native-detection.ps1` fails on default
   Windows ("running scripts is disabled") — use the command above.
   It creates `detector\.venv`, installs OpenCV + numpy into it
   (~110 MB one-time download; no admin rights needed), downloads
   the model (~20 MB, resumes if interrupted, SHA256-verified), and
   ends with a JSON line containing `"ready": true` plus
   `Native detection ready.` If it prints `FAILED: ...`, fix that
   step and re-run — re-running is safe.
3. **Phone:** open **IP Webcam**, tap **Start server**, note the
   address it shows, e.g. `http://192.168.1.50:8080`. Keep the phone
   plugged in, screen awake, on the **same Wi-Fi** as the laptop,
   placed high in a corner. The video URL is that address + `/video`.
4. **Start Proctify**, open **CCTV**, paste
   `http://192.168.1.50:8080/video` as Camera 1 (pasting just
   `http://192.168.1.50:8080` also works — `/video` is added),
   press **Test connection** (live preview must appear), then
   **Save Camera 1**.
5. Press **Start detection** (first start sets up automatically). If Windows Firewall asks
   about `python.exe`, allow it on **Private** networks.
6. **Verify frames, not just "running":** within ~10 seconds the
   panel must show **ON — frames flowing** with fps (~5), persons
   in view, and "last frame 0–2s ago". If it stays on "waiting for
   camera frames", use the troubleshooting table below — detection
   is not working yet.
7. **Verify alerts:** walk across the view (door/teacher-desk zones
   are the top corners), hold a phone up clearly to the camera.
   Expected: alerts with snapshots in CCTV + Live Monitor. Person
   alerts are the reliable signal; phone detection is best-effort.

Linux/Mint: same, with `./scripts/setup-native-detection.sh` in
step 2 (if it asks, `sudo apt install python3-venv` once).

Lab (2 RTSP cameras): save both RTSP URLs as Camera 1/2, start
detection, verify **both** cameras show frames flowing. RTSP is
forced over TCP with a 5s timeout, so a wrong IP fails fast and
retries with backoff instead of hanging. Use 2 fps if the server PC
is weak; 2 cameras at 5 fps roughly doubles detector CPU.

No camera/model handy? Synthetic pipeline test (posts mock alerts
to a running server; set the secret to `CBT_CCTV_WEBHOOK_SECRET`):

```powershell
$env:PROCTIFY_CCTV_SECRET = "<server webhook secret>"
detector\.venv\Scripts\python.exe detector\proctify_detector.py --mock
```

## Troubleshooting (symptom → fix)

| Symptom | Fix |
|---|---|
| `running scripts is disabled on this system` | Use `powershell -ExecutionPolicy Bypass -File .\scripts\setup-native-detection.ps1` |
| Typing `python` opens the Microsoft Store / "Python was not found" | That is the Store stub, not Python. Install Python 3.12 from python.org (tick "Add to PATH"), then Settings → Apps → Advanced app settings → App execution aliases → turn OFF `python.exe` and `python3.exe`. Reopen PowerShell, re-run setup |
| Setup: `No usable Python 3.10-3.13 found` | Setup already searches refreshed PATH, the Python registry keys, `C:\Users\*\AppData\Local\Programs\Python\Python312` (every profile, in case winget installed under another user), Program Files and the py launcher, so no need to reopen PowerShell. Install Python 3.12 (or `winget install Python.Python.3.12`) and re-run setup. A newer Python (3.14+) may have no OpenCV wheel yet |
| Setup fails at pip install (network/proxy) | Check internet, re-run setup — the venv is reused. ~110 MB one-time download |
| Setup fails at model download | Check internet, re-run setup — the partial download resumes and is SHA256-verified; a corrupt file is re-downloaded automatically |
| CCTV panel: "Setup needed: Python found but OpenCV/numpy missing" | Run the one-time setup (step 2). Proctify uses `detector\.venv`, not system pip |
| Panel: "running — waiting for camera frames" | Phone/camera app not streaming, different Wi-Fi, saved IP changed (hotspot IPs change every session — re-save the URL the app shows now), or Firewall blocked python.exe (allow Private). Check the detector log line under the panel |
| Preview works but no detection | Preview ≠ detection. Press **Start detection** and check "frames flowing" + persons count. If frames flow but persons stay 0, improve light/distance — see accuracy limits |
| Worked yesterday, dead today (home) | The phone's IP almost certainly changed. Open IP Webcam, read the new address, re-save Camera 1 with the new `/video` URL, Start again |
| Detector exited, code shown, auto-restarting | Read the last log lines in the panel; fix that error (usually camera URL/model), or press Stop then Start after fixing. After 5 crashes it stops restarting on purpose |
| Alerts stopped but frames flow | Check "last detection" age in the panel; walk into view. Zone/count/phone alerts have 60–120s cooldowns per person, so they do not repeat every frame |
| High CPU / laptop fan | Drop speed to 2 fps. 1 camera at 5 fps is fine on a modern laptop; 2 cameras double it. No GPU is used |
| RTSP camera never opens in lab | Verify the RTSP URL in VLC first (same PC), check camera password/path, same LAN/VLAN, and that the camera allows a second RTSP client. The log shows the masked URL it tried |

## Model and licence

- **YOLOX-Tiny**, Megvii, **Apache-2.0** (code and weights), COCO
  pretrained, 416x416, 20,219,662 bytes ONNX, COCO mAP ~32.8.
  Downloaded from the upstream YOLOX GitHub release `0.1.1rc0` and
  verified against pinned SHA256
  `427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7`.
  Not committed to this repo (`.gitignore`d); the Teacher installer
  will bundle it.
- OpenCV (Apache-2.0) and numpy (BSD) via pip wheels, installed
  into `detector/.venv` by the setup script.

## Honest accuracy / CPU limits

- Small CPU model: a clear person in view is detected reliably
  enough for alerts; a **small phone at distance, under a desk, or
  in poor light will often be missed**. Treat phone alerts as a
  bonus signal, not a guarantee.
- Tracking follows bodies, not identities; occlusion merges/swaps
  IDs, so counts can be wrong when students overlap.
- Standing vs sitting cannot be distinguished from a bounding box;
  door-zone entry, zone crossings and path length are proxies.
  Zones are fixed fractions of the frame (door = top-right,
  teacher desk = top-left, rows = lower area) — point the camera
  so those areas match, or alerts will be mislabelled.
- Person-count mismatch only fires when one camera (or a full-room
  preset) is expected to see everyone and the count is stable for
  ~2 seconds; with two partial views, counts would double-count.
- Alerts are evidence for teacher review. No marks deduction, no
  automatic disqualification.

## Installer plan (Teacher app)

Faculty must never run scripts. The Teacher installer will bundle
an embeddable Python, the OpenCV/numpy wheels, and
`detector/models/yolox_tiny.onnx`, then Proctify starts/stops the
detector itself. Student kiosk PCs need none of this.
Frigate/Docker remains an advanced option for sites that already
run it.


## One-click setup
CCTV page → **Start detection**. Setup is automatic; no terminal. Runtime venv/model live in writable app data; release installer bundles the verified model.
