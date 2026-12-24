# Apps Script + Faculty Drive Hybrid

No online student mode. Faculty prepare anywhere; students write only in lab kiosk.

## Ownership/storage
- Each faculty owns a Drive folder: drafts, question/student sheets, published packages, results.
- College/lab shared folder contains only published packages and lab pairing metadata.
- Lab server pulls a published package, imports/tallys/auto-seats, runs offline, pushes signed results to the faculty folder.

## Canonical registry (no spelling sync issues)
Classes/subjects are selected by canonical code, never free-typed for sync.
Examples: `III-CSE-A`, `DATA-STRUCTURES`, `DBMS`.
Aliases (`3 CSE A`, `DSA`) resolve to the same code. Packages carry registry
snapshot + class/subject codes; lab tally is by code first, alias/name fallback.

## Template workbook tabs
### Registry_Classes
`canonical_code | canonical_name | aliases`
### Registry_Subjects
`canonical_code | canonical_name | aliases`
### Students
`registration_number | name | class_code | class_name`
### Questions
`subject_code | subject_name | class_code | class_name | question_text | option_a | option_b | option_c | option_d | correct_answer | difficulty`
### Exam_Draft
`title | subject_code | class_code | duration_minutes | questions_per_student | question_delivery | seating_mode | pass_mark_percent | instructions`
Seating mode: `normal` or `toast`. Question delivery: `same` or `random`.
### Results (written back)
`registration_number | name | class_code | subject_code | score | total | percentage | passed | submitted_at`

Use data-validation dropdowns from registry tabs for every `*_code` column.

## Apps Script flow
1. `validateDraft()` checks codes exist in registry tabs, counts students/questions, duplicates.
2. `publishPackage()` writes signed/encrypted package JSON to faculty `Published/` and shared lab folder; answer key encrypted, never plaintext in Sheet/package.
3. Lab Teacher app polls/downloads published package with lab pairing key, imports, shows pre-exam preview/readiness.
4. Teacher confirms preview, Start Kiosk, Start/Pause/End Exam in lab.
5. `receiveResults()` / lab push writes results package + Results sheet rows to faculty folder.

## Security/quotas
- Least-privilege Drive sharing; lab account cannot read faculty private drafts.
- Pairing key + package signature/checksum; rotate on staff/lab change.
- Apps Script quotas/runtime and Drive storage are faculty/college account limits; suitable pilot/small scale. Same package format can migrate to Supabase/website later.
- CCTV video stays lab-local; only alert snapshots/metadata sync if enabled.

## Built implementation

- `apps-script/Code.gs` — menu (Set up workbook / Validate draft /
  Publish package), canonical dropdowns, package builder, web-app
  endpoint (`list` / `pull` / `results`, pairing-key gated), results
  writer (Results tab + Drive JSON).
- `scripts/generate-apps-script-template.js` — template `.xlsx` with
  registry tabs, dropdown validation, seed rows, Instructions tab.
- Lab backend: `backend/src/services/appsScriptSync.js` +
  `/api/sync/apps-script/status|packages|pull|push-results/:examId`,
  Hybrid Sync page panel (Pull latest package / Push results).
- Package format is the existing `proctify-sync-v1`. Apps Script has no
  Ed25519/AES-GCM, so its packages are HMAC-SHA256 signed and the answer
  key is HMAC-stream encrypted (encrypt-then-MAC); the lab verifies and
  decrypts both. Lab-exported packages keep Ed25519 + AES-256-GCM.
  Answer keys are never plaintext in a published package.

## Exact deploy steps

Faculty (once, own Google account):
1. Generate/upload template: `node scripts/generate-apps-script-template.js`,
   upload `apps-script/Proctify-Faculty-Template.xlsx` to Drive, open
   with Google Sheets. Keep it in the faculty's own Drive folder.
2. Extensions → Apps Script → paste `apps-script/Code.gs`.
3. Project Settings → Script Properties, add:
   - `PROCTIFY_PAIRING_KEY` — long random key (lab pairing).
   - `PROCTIFY_PACKAGE_KEY` — 64 hex chars (32 bytes). Generate locally,
     e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
   Never put keys in Sheet cells; never share with students.
4. Deploy → New deployment → Web app → Execute as **Me**, access
   **Anyone with the link**. Copy the `/exec` URL. (The pairing key,
   not link secrecy, gates lab calls; every action checks it.)
5. Fill Students / Questions / one Exam_Draft row — always select
   class/subject **codes from dropdowns**. Proctify menu → Validate
   draft → Publish package to Drive (`Proctify Published` folder).

Lab server (once):
6. In `backend/.env` set `CBT_APPS_SCRIPT_URL=<.../exec>`,
   `CBT_APPS_SCRIPT_PAIRING_KEY=<same pairing key>`, and
   `CBT_SYNC_PACKAGE_KEY=<same 64-hex package key>`. Restart Proctify.
7. Hybrid Sync page → **Pull latest package from faculty Drive** →
   check import tally + pre-exam preview → Confirm & Start Kiosk →
   Start/Pause/End Exam offline → **Push results to faculty Sheet**.

Same package, another lab: publish once; the free lab pulls it and
auto-seats on its own systems (Normal/Toast from the package).

## Security

- Least privilege: script scopes are current-spreadsheet + drive.file;
  it only touches the faculty workbook and files it creates. Lab server
  never gets Drive access — only the pairing-key web-app endpoint.
- Pairing key + HMAC package signature + encrypted answer key; rotate
  both keys on staff/lab change (update Script Properties + lab `.env`,
  republish). Treat the `/exec` URL as non-secret, keys as secret.
- Results push is accepted only with the pairing key; results JSON is
  also stored in faculty Drive for audit.
- CCTV video stays lab-local; only results sync.

## Quotas / limits (honest)

- Apps Script consumer quotas apply (URL fetch / script runtime /
  Drive storage of the faculty/college account). One publish/pull/push
  per exam is tiny; suitable for pilot and single-college scale.
- Package size: questions/students JSON is KBs–low MBs. Very large
  question banks should be split per subject/exam.
- Sync needs internet at publish/pull/push moments only; the exam
  itself runs offline. If Drive is unreachable, the file package
  export/import on the Hybrid Sync page is the fallback — same format.
- Same package format can migrate to Supabase/website later without
  changing the lab flow.
