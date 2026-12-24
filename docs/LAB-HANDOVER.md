# Lab handover — one simple page

Venkata does the physical installing and follows these exact steps;
Muse tests live, fixes, and proves every flow. Labs are homogeneous:
**Windows Lab** (Windows teacher + Windows students) or **Ubuntu Lab**
(Ubuntu teacher + Ubuntu students). Same exam package works in either.

## Phase 1 — Test with Venkata's Windows laptop as Teacher server
1. Laptop on the **same lab LAN** as student PCs (wired if possible),
   plugged in, **sleep off**, Teacher running.
2. Allow the Teacher/backend port (3000) through Windows Firewall on
   the Private network when Windows asks.
3. Keep the laptop IP stable during testing (same network, don't
   switch Wi-Fi/hotspot mid-test). Student agents auto-discover it.
4. Start the tunnel for Muse (`cloudflared` to `localhost:3000`) and
   send Muse the tunnel URL. Internet is only for the tunnel and
   Faculty sync — the exam itself runs on the LAN, offline.
5. **Student PCs:** install Student Kiosk once per PC (share the
   installer over LAN/USB). The hidden agent starts at login, finds
   the laptop server, and registers. Teacher → **Laboratory**: approve
   each PC once, set PC-001 number + row/seat, mark spares.
6. **Start with 2–3 student PCs first.** If they register and open the
   kiosk, the lab network is fine. If not, the network may block PCs
   from each other (client isolation/firewall) — tell Muse the exact
   error before installing on all PCs. Then install on the rest.

### What Muse can and cannot do in Phase 1
- **Can (via tunnel):** drive Teacher UI/API, check the database,
  Receive/create, seating, Start Kiosk/Exam/End, Live Monitor,
  results/certificates, fix code, push/merge.
- **Cannot:** install on or control student desktops, or see kiosk
  screens. For kiosk-side proof, Venkata sends a photo/screenshot.
- Fix loop: Muse fixes → pushes/merges → Venkata pulls/reinstalls
  **one batch** → retest the same flow. Send exact error/screenshot
  if anything fails; no step-by-step manual work in between.

## Phase 2 — Move to the real lab server PC (after Phase 1 passes)
1. Install Teacher on the lab server PC (Windows `.exe` or Ubuntu
   `.deb` double-click), finish first-run with the same admin login.
2. On the laptop Teacher: Settings → Backup & Restore → **Create
   Backup** → **Download** the `.db` file.
3. On the lab Teacher: Settings → Backup & Restore → choose that
   `.db` → **Upload & Stage** → restart Teacher. This carries exams,
   students, results, PC registry/layout and seating — no manual
   database file surgery.
4. Check counts match the laptop (students, PCs approved, exams,
   results). Re-pair with Faculty only if Receive Exam asks for a
   code; student PCs rediscover the new server automatically — if a
   PC does not appear, restart it once and check Laboratory.
5. Run one practice exam end to end on the lab server before demo day.

## Live-demo readiness (rehearse every flow, no fake buttons)
- [ ] Faculty: prepare → Publish to lab → Teacher Receive → preview
- [ ] Seating: Normal roll order **and** Toast random (faculty PDF)
- [ ] Start Kiosk → students verify identity in lobby
- [ ] Start Exam → answer, autosave, submit
- [ ] Live Monitor: pause/resume, warn, +time, reassign to spare PC
- [ ] CCTV: Start detection → frames/persons showing, alert appears
- [ ] End Exam → results PDF + Excel, certificates, Send results
- [ ] Counts reconcile at every step (students/attempts/results/certs)
- [ ] Database backup taken before demo; test data cleaned/separated;
      demo class + exam ready; one spare PC approved
- [ ] Fallback ready: if network/camera fails, exam continues offline
      on LAN; CCTV is optional and never blocks the exam

## Database rules (always)
- **Backup first** before any database change/migration. No backup,
  no change.
- **Test data separate** and cleaned up; never mixed with real data.
- **Real data by preview:** imports go editable preview → check → Save.
- **Never delete real results**; corrections use regrade/fix tools.
- **Verify counts after** every change; they must reconcile.
