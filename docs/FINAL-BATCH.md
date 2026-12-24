# Proctify final batch (one click, teacher laptop)

Everything that needs the physical laptop, in one script. Run once in
PowerShell from the repo root (`E:\Projects\ExamPortal`):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\final-batch.ps1
```

## What it does (stops at first real failure, safe to re-run)

1. **Pull main** — refuses a dirty working tree, never discards work.
2. **`supabase db push`** — applies Faculty Portal migrations (uses the
   Supabase CLI, or `npx supabase` if the CLI is not installed). If it
   asks to link/login first: `supabase login`, `supabase link`, re-run.
3. **Install + build** — `npm ci` for backend, kiosk agent and Teacher;
   builds Teacher admin + student bundles. Needs Node 22+.
4. **CCTV setup** — native detection, no Docker
   (`scripts/setup-native-detection.ps1`). Failure here does not block
   exams; the CCTV page's one-click setup does the same later.
5. **Start** — backend and windowed kiosk agent in their own windows,
   waits for `http://localhost:3000/api/health`, opens the Teacher app.
   Approve this PC once in **Laboratory** if it shows as pending.
6. **Tunnel (optional)** — prints the exact command for remote testing:
   `cloudflared tunnel --url http://localhost:3000`. Send Muse the
   `trycloudflare.com` URL; **stop the tunnel (Ctrl+C) after testing**.
   Never share `.env` or secrets.
7. **Release tag** — asks first (default No). `vX.Y.Z` triggers GitHub
   Actions to build Teacher + Student installers (Windows/Linux),
   SHA256SUMS and the GitHub Release; the website Downloads page then
   shows them automatically. See `docs/INSTALLERS.md`.

## After the script (browser only, once)

1. Faculty Portal → **Labs** → revoke the old pairing, create a new one.
2. Enter the 6-digit code in Teacher → Receive Exam.
   **No package key to copy** — pairing shares it automatically.
3. Faculty Portal → Publish exam (lab auto-selected) → Teacher app
   **Receive Exam → Receive exam & do seating** → Preview READY →
   Start Kiosk → identity present → Start Exam → answer/submit →
   End Exam → Results PDF/Excel + certificate → Push results →
   Faculty Portal shows results.
4. CCTV page → save Camera 1 (phone IP Webcam:
   `http://<phone-ip>:8080/video`) → **Start detection** (first start
   sets up automatically) → panel must
   show frames/fps/persons; walk past / hold a phone → alert appears.

## Options

```powershell
.\scripts\final-batch.ps1 -SkipSupabase   # migrations already applied
.\scripts\final-batch.ps1 -SkipCctv       # set up cameras later
.\scripts\final-batch.ps1 -NoStart        # build only, start manually
.\scripts\final-batch.ps1 -ReleaseTag v1.0.0
```

## If something fails

The script stops and names the exact step. Send Muse that exact error
(text or photo) — do not improvise fixes. Common ones: port 3000 busy
(old backend window still open), Node older than 22, Supabase not
linked, Python missing for CCTV (exams unaffected).
