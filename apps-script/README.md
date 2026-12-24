# Proctify Apps Script hybrid

Faculty prepare in their **own** Google Sheet/Drive. No online student
mode — students write only in the lab kiosk, offline.

Files:

- `Code.gs` — paste into the faculty workbook's Apps Script project.
- `appsscript.json` — manifest (scopes + web app). If using clasp, copy
  both files; otherwise paste `Code.gs` only and set deployment options
  in the UI.
- Template workbook: generate with
  `node scripts/generate-apps-script-template.js`
  (writes `apps-script/Proctify-Faculty-Template.xlsx`), upload to the
  faculty Drive, open with Google Sheets.

Exact deploy steps, security and quotas:
`docs/APPS-SCRIPT-DRIVE-HYBRID.md`.
