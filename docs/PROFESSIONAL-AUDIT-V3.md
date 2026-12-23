# Professional Audit V3 — UI/UX + Remaining Development

Date: 2026-12-23. Base: main `46e84f1` (CCTV). Branch: `fix/professional-v3`.
Method: four parallel area audits (layout, teacher pages, student/accessibility,
PDF-spec remainder), integrated with conflict resolution favouring union of
features, then builds + backend tests. No live browser/lab click-through yet —
that remains the user's visual pass before the lab visit.

## 1. Layout / scrolling (root cause fixed)

Root cause: `AdminLayout` used `min-h-screen`, so tall content grew the whole
document and `<main className="overflow-y-auto">` never constrained — sidebar
and topbar scrolled away with the page.

Fixed:
- App shell is `h-dvh overflow-hidden`; `html.admin-shell` locks document
  scroll only while admin is mounted (student kiosk unaffected).
- Sidebar nav and main content scroll internally; scroll resets per route.
- Sticky page headers (title + primary actions) on all admin pages; sticky
  tab bars (Settings/Results/Laboratory) stack under the header; wizard
  summary/action bars stick.
- Tables scroll internally both axes with sticky headers; modals and command
  palette cap to viewport height with internal body scroll.
- Responsive: mobile drawer always labelled, Escape closes, tab bars scroll-x.

## 2. Teacher pages

Fixed across Dashboard, Exams, Wizard, Questions, Students, Seating,
Laboratory, Live Monitor, Results, Certificates, CCTV, Settings:
- Silent failures that lied ("No X found", fake CCTV defaults, skeletons
  forever) now show error + retry; filtered-empty vs truly-empty states.
- Destructive actions confirm (delete/unapprove/rollback/revoke/regenerate/
  force-logout/restore); `prompt()`/`confirm()` replaced with modals;
  ConfirmDialog busy state prevents double-submit.
- Bugs: certificate revoke reason hidden behind modal; seating plans never
  loaded on exam select; CCTV expected-people saved per keystroke; 2FA errors
  shown as green success; wizard question-total warning was dead code;
  Dashboard duplicate setup checklist removed, "New exam" deep-links to wizard.
- Search/filter/counts on Exams, Live, Laboratory, Results, activity log;
  pagination clamp after delete; one primary button per view; inline form
  validation (password, logo, stream URL, duplicate options, control modal).

## 3. Student lobby / exam / accessibility

- Identity (name + Roll No. + class) in header, waiting, loading, submitted.
- Timer h:mm:ss, amber ≤10 min, red <2 min, calm one-time 10/5/1-min warnings.
- Palette: answered+flagged+current all visible at once, composite aria-labels,
  legend, 44px targets, progress bar; descriptive text counts as answered.
- Autosave always visible ("Saving… / All answers saved / N waiting to sync"),
  Connected/Offline pill, calm offline banner, reconnect toast.
- Submit confirm lists answered/unanswered (with question numbers)/flagged;
  safe choice focused first. Success page: identity, time, skipped count.
- Options are native radios (arrow keys), Modal focus trap + restore,
  violation/teacher warnings are calm alertdialogs (no auto-submit threat),
  contrast fixes, heading hierarchy, live regions.
- Bugs: dashboard spinner replaced list every poll; Skip erased chosen answer
  (now separate Clear answer); logout mid-exam confirms.

## 4. Remaining PDF spec — implemented

- **Pause/Resume:** teacher pause freezes timer and locks answers server-side
  (409 EXAM_PAUSED), student paused screen, resume extends every attempt and
  device session by exactly the paused duration; audit + socket + heartbeat.
- **Descriptive/manual marking:** descriptive question type with teacher-only
  model answer (never sent to students), textarea autosave, marking UI in
  Results (marks + feedback, half marks), marking-pending blocks publish
  results and certificates until complete; exports/student review show pending.
  Adaptive stays MCQ-only; random delivery works under equal-marks rule.

## Remaining / honest limits

- No live browser visual pass yet: check Students long table, wizard, Settings
  tabs, narrow/mobile width, student keyboard flow on a lab PC.
- Sticky header includes subtitle (~90px desktop); compact later if it feels
  heavy. Long tables have nested scroll inside page scroll (intended).
- Descriptive questions cannot be created via Excel/CSV import or wizard inline
  "New question" (MCQ-only there); create in Questions, select in wizard.
- Pause is exam-level only (no per-student pause); pause reason optional.
- Exams edit modal still has a dead create path (wizard is the create flow).
- Certificates "Verify" opens raw QR payload.
- Palette tabs through every question (no roving tabindex yet).
- Installers + first GitHub Release, real lab cameras/RTSP tuning, load test at
  seat count, and independent security review remain separate work.
- Pre-existing backend test failures in this environment (`publish-launch`
  preflight, `m2-2-1-preview-injection`) reproduce on clean base; not from V3.
