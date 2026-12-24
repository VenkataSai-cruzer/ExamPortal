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
