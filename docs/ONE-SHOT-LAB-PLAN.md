# One-shot lab plan

Lab access may come only once or twice. This plan makes that visit
count: every step has a check, and every failure has a fallback that
keeps the exam running. Nothing here needs internet.

## Before entering the lab (do at home)

- [ ] `git pull` on the server laptop; confirm `main` includes PR #1.
- [ ] Node 22 installed (`node -v`), `npm install` done in backend + frontend.
- [ ] Frontend built: `cd frontend && npm run build && npm run build:student`
- [ ] `backend/.env` ready: `JWT_SECRET`, `CBT_ADMIN_PASSWORD`, `PORT=3000`.
- [ ] Kiosk agent + Electron kiosk installer copied to a pen drive.
- [ ] Students list (roll numbers) ready as Excel/CSV for import.
- [ ] Camera IPs + RTSP usernames/passwords noted (for Frigate config).

## In the lab, in order (about 45 minutes)

1. **Server up.** Start backend. Open `http://<server-ip>:3000`.
   - Fail: check Node version, `.env`, port already in use.
2. **Readiness check.** `ADMIN_PASS=... node scripts/lab-readiness.js`
   Fix every FAIL line; each prints its fix. Do not publish until READY
   (CCTV/Frigate FAIL is optional — exam works without it).
3. **One student PC first.** Install agent + kiosk on ONE PC.
   It should auto-discover the server and appear in Kiosks page.
   - No discovery: Windows Firewall UDP 41234, same LAN/subnet.
     Fallback: enter server IP manually in kiosk setup — exam still works.
4. **Approve the PC**, create/import students, assign faculty subjects.
5. **Publish a practice exam.** Kiosk must open full-screen on that PC.
   Student logs in, forced password change, answers, submits.
   - Kiosk does not open: agent running? PC approved + online in
     Kiosks page? Use Kiosks -> Start manually. Check Live Monitoring.
   - Login fails: temporary password from Students page; assignment
     is seat-bound, so the student must sit at their assigned PC.
6. **Teacher checks.** Live Monitoring shows the student; send a
   warning; grant +5 minutes; projector mode shows admission number.
7. **Crash test.** Kill the kiosk / restart the PC mid-exam. Agent
   relaunches; answers and timer must be intact.
8. **Roll out to all PCs.** Install agent everywhere, approve all,
   re-run readiness, publish the real exam.
9. **Cameras (if time).** Fill RTSP URLs in
   `deployment/cctv/config/config.yml`, `docker compose up -d`,
   set `CBT_FRIGATE_URL`, restart server, hold a phone up and watch
   Live Monitoring for the alert. Exam does not depend on this.
10. **Finish.** All submit -> Live Monitoring "End exam & close all
    kiosks" -> publish results -> generate one certificate, scan QR.

## Capture evidence (for demo + fixes)

Screenshots: Dashboard, Exams (preflight dialog), Live Monitoring,
student kiosk screen, projector mode. Note exact error text for
anything that fails — with that, fixes happen here, not in the lab.

## If something breaks mid-exam

- Server PC dies: restart server; students resume with answers intact
  (autosave + crash-resume). Timer is server-authoritative.
- One PC dies: move student to a spare PC, Kiosks -> Start there.
- Network drops: answers queue offline on the kiosk and sync on reconnect.
- Wrong answer key found: Results -> item analysis flags it; admin
  regrades with reason; audit log records it.
