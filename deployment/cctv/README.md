# AI CCTV for the exam lab (Frigate)

ExamPortal integrates with [Frigate](https://frigate.video), an open-source
NVR with local AI object detection, as a sidecar on the exam server. It is
tuned here for a lab with **2 IP cameras**: Frigate detects **people** and
**cell phones**, and ExamPortal surfaces those events in Live Monitoring,
projector mode, and the CCTV page as evidence for the teacher.

Why Frigate: 100% local (no footage leaves the lab), MIT-licensed, bundles
go2rtc for sub-second WebRTC live view, records event clips/snapshots, and
its model already knows the `person` and `cell phone` classes — no custom
model training needed.

## Setup (on the exam server)

1. Install Docker.
2. Edit `config/config.yml`: set your two cameras' RTSP URLs (examples for
   Hikvision, Dahua/CP Plus and Tapo are in the file). Set the camera
   password in `docker-compose.yml` (`FRIGATE_RTSP_PASSWORD`).
3. Start it:

   ```bash
   cd deployment/cctv
   docker compose up -d
   ```

4. Open `http://<server-ip>:5000` — you should see both cameras with
   detection boxes. Hold up a phone: a `cell phone` event should appear.
5. Connect ExamPortal: add to `backend/.env` and restart the server:

   ```bash
   CBT_FRIGATE_URL=http://127.0.0.1:5000
   ```

   ExamPortal polls Frigate every 5 seconds (`CBT_FRIGATE_POLL_MS` to
   change) and mirrors new events into the live exam feed.

## Hardware notes

- **CPU only** works for 2 cameras at 5 fps on a modern server, but uses
  roughly a core per camera.
- **Google Coral USB TPU** (best value) or an **Intel iGPU via OpenVINO**
  makes detection near-instant and frees the CPU. Uncomment the matching
  `devices:` lines in `docker-compose.yml` and switch the detector in
  `config/config.yml` per the Frigate docs.
- Point cameras to cover the room from opposite corners, high enough to
  see desks; phone detection needs the phone reasonably visible — treat
  alerts as "look here", not proof.

## Alternatives / webhook

Any other detector can POST events to ExamPortal directly:

```bash
curl -X POST http://<server>:3000/api/cctv/events/webhook \
  -H 'Content-Type: application/json' \
  -H 'x-cctv-secret: <CBT_CCTV_WEBHOOK_SECRET>' \
  -d '{"camera":"lab_cam_1","label":"cell phone","score":0.87}'
```

Set `CBT_CCTV_WEBHOOK_SECRET` in `backend/.env` to enable it. Frigate's
MQTT event shape (`{ "after": { ... } }`) is also accepted, so an MQTT
bridge can forward `frigate/events` for near-instant alerts.

## Privacy

Keep the Frigate UI/API (port 5000) on the lab LAN only — it is
unauthenticated by default. Recordings retain 7 days in this config;
adjust to your institution's policy and inform students that the lab is
monitored during exams.

## Proctify CCTV page

Save the same two RTSP URLs in Proctify under **CCTV → Camera 1 / Camera 2**
(zone presets: student rows, door/exit, teacher desk, full room) and use
**Test connection** there. Zone coordinates in `config/config.yml`
(`rows`, `door`, `teacher_desk`) turn person tracks into teacher-review
alerts: phone, person-count mismatch, standing/leaving proxy (door zone),
wandering proxy (zone crossings), teacher-desk movement. Alerts appear in
Live Monitor with pop-up/sound and a snapshot; they never deduct marks or
disqualify anyone automatically. Home phone test first:
`docs/HOME-CAMERA-TEST.md`.
