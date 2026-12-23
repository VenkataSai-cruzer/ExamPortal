# Home camera test — prove CCTV before the lab visit

Goal: at home, with one phone, prove (1) Proctify can reach a camera on
your Wi-Fi, and (2) alerts reach the teacher with pop-up, sound, Live
Monitor entry and snapshot. Real person/phone **detection** runs in
Frigate on the lab server; the mock alerts below prove everything after
detection, so the lab visit only has to verify the two real cameras.

## 0. Start Proctify

```powershell
cd E:\Projects\ExamPortal
npm start
```

Open `http://localhost:3000`, log in as admin, open **CCTV** in the
sidebar (System section, under Laboratory / Seating Plans).

## 1. Mock alert first (2 minutes, no camera)

1. CCTV page → **Alerts** → press **Mock: phone**.
2. Expected: toast "Mock alert sent", alert appears under **Recent
   alerts** with a snapshot placeholder and a **Reviewed** button.
3. Open **Live Monitor** in another tab, press **Mock: standing/leaving**
   on the CCTV tab.
4. Expected in Live Monitor: amber **CCTV alert** pop-up banner + short
   beep (if sound/pop-up toggles are on) and the alert listed under
   **CCTV alerts**.
5. Try **Mock: count mismatch** and **Mock: wandering** too.
6. Toggle pop-up/sound off in CCTV → Alerts and send one more mock:
   no banner/beep, alert still listed. Toggle back on.

If this works, the alert pipeline is proven. Everything below is only
about camera reachability.

## 2. Phone as Camera 1

Phone and laptop must be on the **same Wi-Fi**. Plug the phone in and
keep its screen awake; place it high in a corner, like a lab camera.

### Android

1. Install a free IP-webcam app (e.g. **IP Webcam**).
2. Start the server in the app. It shows an address like
   `http://192.168.1.50:8080`.
3. In Proctify CCTV → Camera 1, paste `http://192.168.1.50:8080/video`
   (use your phone's actual address), zone preset **Student rows**.
4. Press **Test connection**. Expected: "Phone/camera stream reachable."
5. Press **Save Camera 1**. Expected: badge changes to **Saved**, and
   the setup checklist ticks "Camera 1 saved".

### iPhone

1. Install a free IP-camera app that shows an RTSP or MJPEG URL
   (e.g. **IP Camera Lite**).
2. Start streaming; copy the URL the app shows
   (like `rtsp://192.168.1.50:8554/live` or an `http://…` MJPEG URL).
3. Paste it as Camera 1 in Proctify, press **Test connection**, then
   **Save Camera 1**. Expected: reachable message, then **Saved**.

### If Test connection fails

- Same Wi-Fi on phone and laptop? (Mobile data off / not on guest Wi-Fi.)
- IP-webcam app still open and streaming? Screen locked stops many apps.
- Correct IP? Re-check the address shown in the app — it changes when
  the phone reconnects.
- Windows Firewall prompt for Node? Allow private networks.
- Public/internet URLs are rejected on purpose — LAN addresses only.

## 3. What the phone test does and does not prove

| Proven at home | Still needs the lab |
| --- | --- |
| Camera reachable on LAN, saved as Camera 1 | Both lab cameras' RTSP URLs + passwords |
| Mock alerts → CCTV list, Live Monitor pop-up/sound, snapshot slot, Reviewed flow | Frigate running on the lab server (`deployment/cctv`, `CBT_FRIGATE_URL`) |
| Zone preset + expected-people settings saved | Real detection: person tracking, phone, door/teacher-desk zones tuned to the room |
| Person-count mismatch alert shape | Count accuracy with a full class (occlusion merges tracks) |

## 4. Lab day (2 cameras)

1. Get each camera's RTSP URL (brand paths are listed in
   `deployment/cctv/config/config.yml` comments).
2. CCTV page: save Camera 1 (zone **Student rows**) and Camera 2
   (zone **Door / exit** or **Full room**), Test connection each.
   Expected: "Camera reachable on the LAN."
3. Start Frigate: `cd deployment/cctv`, put the RTSP URLs in
   `config/config.yml`, adjust the `rows` / `door` / `teacher_desk`
   zone coordinates to the room, `docker compose up -d`.
4. Set `CBT_FRIGATE_URL=http://127.0.0.1:5000` in `backend/.env`,
   restart Proctify. CCTV badge should read
   **Frigate detection connected**.
5. Walk test: one person walks to the door, one holds up a phone,
   one extra person enters. Expected alerts in Live Monitor within a
   few seconds: standing/leaving proxy, phone, count mismatch —
   each with a Frigate snapshot.

## Honest limits

- Alerts are **evidence for teacher review only**. No marks are deducted
  and nobody is disqualified automatically.
- Tracking follows **people, not identities** — it cannot say which
  student moved.
- Standing up cannot be distinguished reliably from sitting by a
  bounding box; door-zone entry and zone crossings are the proxies.
- A phone under a desk is invisible; occlusion can merge two students
  into one track, so counts can be wrong in a full room.
- CPU-only Frigate handles 2 cameras at 5 fps on a modern server;
  a Coral USB or Intel iGPU makes it faster (optional, not required).


## Preview vs detection (important)

Saving a reachable phone/camera now shows **live video preview** at the top
of its Camera card (Android IP Webcam root URL `http://phone:8080` is
auto-converted to `/video` MJPEG, snapshot `/shot.jpg`). Use **Fullscreen**
for a lab TV/projector check.

Preview is **not** detection. The CCTV page shows **Detection ON/OFF**
explicitly: person/phone/movement detection only runs when Frigate is
running and reachable (`cd deployment/cctv && docker compose up -d`, then
`CBT_FRIGATE_URL=http://127.0.0.1:5000` in `backend/.env`, restart
Proctify). Without Frigate there are no real detections — only mock alerts,
which are labelled TEST. RTSP lab cameras preview via Frigate's latest
frame once Frigate is connected.

## 5. Turn ON real detection at home (Frigate + Docker)

Preview is not detection. Detection (person/phone/movement) runs in
Frigate, which needs Docker:

1. Install **Docker Desktop** (free): https://www.docker.com/products/docker-desktop/
   Start it and wait until it says running. Check in PowerShell:
   `docker --version`
2. Proctify → CCTV → **Download Frigate config**. It is generated from
   your saved Camera 1/2 (Android `/video` MJPEG or lab RTSP). It may
   contain camera passwords — do not share or commit it.
3. One command from the repo folder (backs up any existing config,
   starts Frigate + Mosquitto, health-checks Frigate):

   ```powershell
   .\scripts\start-cctv-detection.ps1 -ConfigFile "$env:USERPROFILE\Downloads\config.yml"
   ```

   Linux/Mint: `./scripts/start-cctv-detection.sh ~/Downloads/config.yml`
4. Add `CBT_FRIGATE_URL=http://127.0.0.1:5000` to `backend/.env`,
   restart Proctify (`npm start`). CCTV page polls every 5 seconds and
   flips to **Detection ON**. Open `http://127.0.0.1:5000` to see boxes.
5. Walk in front of the phone / hold up a phone: alerts should appear
   on the CCTV page and in Live Monitor.

CPU honesty: the default CPU detector handles 1 phone camera at 5 fps
on a modern laptop (MJPEG transcoding adds load). Two lab cameras may
lag without a Google Coral USB TPU or Intel iGPU (OpenVINO). First
Frigate start downloads a large image — give it several minutes.
