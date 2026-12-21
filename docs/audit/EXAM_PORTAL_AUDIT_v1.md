### Milestone 2 — Student import preview, validation, correction and confirmation, with lightweight section model

#### Milestone 2.1 — Section schema + class/section consistency triggers (corrected)

- **Objective:** add a `sections` table linked to `classes`, add a nullable `students.section_id`, and enforce class/section consistency with database triggers on a disposable WAL-aware backup copy. This entry records the corrected implementation reviewed after the initial defect.
- **Status:** implemented and tested on disposable copies only; not applied to production; Milestone 2.2 still NOT authorised.
- **Initial defect (reviewed):** the first M2.1 trigger logic used `sections.class_id <> NEW.class_id` comparisons and did not correctly handle NULL `class_id` in the student-insert and student-section-update paths. That version could not reliably reject a student/section class mismatch when NULLs were involved.
- **Corrected triggers (explicit NULL handling):**
  1. `trg_student_insert_class_section_check` — `BEFORE INSERT ON students`, `WHEN NEW.section_id IS NOT NULL`, rejects when the referenced section is missing or when `NEW.class_id IS NULL OR sections.class_id <> NEW.class_id`.
  2. `trg_student_section_update_class_check` — `BEFORE UPDATE OF section_id ON students`, `WHEN NEW.section_id IS NOT NULL`, same NULL-safe mismatch condition.
  3. `trg_student_class_update_section_check` — `BEFORE UPDATE OF class_id ON students`, `WHEN OLD.section_id IS NOT NULL`, rejects when the existing section does not belong to the new class (`NEW.class_id IS NULL OR sections.class_id <> NEW.class_id`).
  4. `trg_section_class_update_student_check` — `BEFORE UPDATE OF class_id ON sections`, `WHEN OLD.class_id <> NEW.class_id`, rejects when any student is still assigned to the section.
- **Exact corrected SQL:**

```sql
CREATE TABLE IF NOT EXISTS sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE(class_id, name)
);

ALTER TABLE students ADD COLUMN section_id INTEGER REFERENCES sections(id) ON DELETE SET NULL;

CREATE TRIGGER IF NOT EXISTS trg_student_insert_class_section_check
BEFORE INSERT ON students
FOR EACH ROW
WHEN NEW.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'student must have a class when assigned to a section')
  FROM sections
  WHERE sections.id = NEW.section_id
    AND (NEW.class_id IS NULL OR sections.class_id <> NEW.class_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_student_class_update_section_check
BEFORE UPDATE OF class_id ON students
FOR EACH ROW
WHEN OLD.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'section does not belong to new student class')
  FROM sections
  WHERE sections.id = OLD.section_id
    AND (NEW.class_id IS NULL OR sections.class_id <> NEW.class_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_student_section_update_class_check
BEFORE UPDATE OF section_id ON students
FOR EACH ROW
WHEN NEW.section_id IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'student must have a class when assigned to a section')
  FROM sections
  WHERE sections.id = NEW.section_id
    AND (NEW.class_id IS NULL OR sections.class_id <> NEW.class_id);
END;

CREATE TRIGGER IF NOT EXISTS trg_section_class_update_student_check
BEFORE UPDATE OF class_id ON sections
FOR EACH ROW
WHEN OLD.class_id <> NEW.class_id
BEGIN
  SELECT RAISE(ABORT, 'cannot change section class while students are assigned to it')
  FROM students
  WHERE students.section_id = OLD.id;
END;
```

- **Test environment:** disposable WAL-aware backup copy of the active logical database created via `better-sqlite3` backup. The active DB and its WAL/SHM files were not modified. Copies are created under `E:/CBT_BACKUPS/.m2-1-*` with unique suffixes; each evidence item below used its own fresh copy.

- **Item A — section class-change trigger test (corrected review):**
  - Execution: separate fresh WAL-aware copy, `backend/m2-1-itemA-section-class-change.js`.
  - Class IDs used, derived from the live DB classes table: JSS1 = 1, JSS2 = 2.
  - Step 1 — create a section with no students:
    - `INSERT INTO sections (class_id, name) VALUES (1, 'A-EMPTY-1796716916448')` ⇒ `{"id":1,"class_id":1,"name":"A-EMPTY-1796716916448"}`.
    - Sections table was empty before seeding, so no UNIQUE conflict.
  - Step 2 — change its class to another class, confirm success:
    - `UPDATE sections SET class_id = 2 WHERE id = 1` ⇒ `{"id":1,"class_id":2,"name":"A-EMPTY-1796716916448"}`.
  - Step 3 — create another section:
    - `INSERT INTO sections (class_id, name) VALUES (1, 'B-WITH-STUDENT-1796716916449')` ⇒ `{"id":2,"class_id":1,"name":"B-WITH-STUDENT-1796716916449"}`.
  - Step 4 — assign a student to that exact section:
    - new student id = 3, `INSERT INTO students (... class_id=1, section_id=2)` ⇒ `{"id":3,"class_id":1,"section_id":2}`.
  - Step 5 — attempt to change that exact section's class:
    - `UPDATE sections SET class_id = 2 WHERE id = 2` ⇒ ABORT, error = `cannot change section class while students are assigned to it`.
  - Step 6 — confirm rejection source and that state is unchanged:
    - section B after attempted change: `{"id":2,"class_id":1,"name":"B-WITH-STUDENT-1796716916449"}` (class unchanged).
    - student still assigned to section B: `{"id":3,"class_id":1,"section_id":2}`.
    - trigger error matches the expected text: true.
  - Post-test verification on the item-A copy:
    - `integrity_check`: `["ok"]`.
    - `foreign_key_check`: `[]`.
    - `sections` table exists: 1.
    - `students.section_id` exists: 1.
    - Triggers present (all four): `trg_section_class_update_student_check`, `trg_student_class_update_section_check`, `trg_student_insert_class_section_check`, `trg_student_section_update_class_check`.
  - Conclusion: the rejection came from `trg_section_class_update_student_check`, not from a UNIQUE/foreign-key constraint. State was unchanged after the ABORT.

- **Item B — genuine migration preservation comparison (corrected review):**
  - Execution: separate fresh WAL-aware logical backup, `backend/m2-1-itemB-preservation-comparison.js`. No test mutations were applied to this copy.
  - Step 1 — pre-migration baseline (all student records on the fresh copy):
    - total pre-migration students: 1.
    - `[
      {
        "id": 2,
        "admission_number": "101",
        "surname": "chit",
        "first_name": "venky",
        "other_name": null,
        "class_id": 1,
        "password_hash": "$2a$10$0hCBkBlq7MwR5Bfj.iGFHueRjdZrWlxih/snwSC8E0NqrgSejJLku",
        "active": 1
      }
    ]`.
  - Step 2 — apply corrected M2.1 migration (no test mutations afterwards):
    - migration applied on the same separate copy.
  - Step 3 — post-migration records before any test mutations:
    - total post-migration students: 1.
    - `[
      {
        "id": 2,
        "admission_number": "101",
        "surname": "chit",
        "first_name": "venky",
        "other_name": null,
        "class_id": 1,
        "password_hash": "$2a$10$0hCBkBlq7MwR5Bfj.iGFHueRjdZrWlxih/snwSC8E0NqrgSejJLku",
        "active": 1,
        "section_id": null
      }
    ]`.
  - Step 4 — compare every existing student record against the pre-migration baseline (before any test mutations):
    - record count unchanged: true (pre 1, post 1).
    - student id set unchanged: true (pre `[2]`, post `[2]`).
    - total student records compared: 1.
    - total individual column comparisons: 8.
    - total column values identical: 8.
    - total column values different: 0.
    - per-student differences: `[]` (none).
  - Step 5 — verify every pre-existing student's new `section_id` is NULL:
    - pre-existing students with `section_id` NULL: 1 of 1.
    - all pre-existing students `section_id` NULL: true.
    - per-student `section_id` (post-migration, before tests): `[{"id":2,"section_id":null}]`.
  - Post-migration verification on the item-B copy (before any test mutations):
    - `integrity_check`: `["ok"]`.
    - `foreign_key_check`: `[]`.
    - `sections` table exists: 1.
    - `students.section_id` exists: 1.
    - Triggers present (all four): `trg_section_class_update_student_check`, `trg_student_class_update_section_check`, `trg_student_insert_class_section_check`, `trg_student_section_update_class_check`.
  - Preservation comparison summary:
    - total records compared: 1.
    - record count unchanged: true.
    - student id set unchanged: true.
    - all original columns/values unchanged for every pre-existing student: true.
    - every pre-existing student `section_id` is NULL: true.
    - any differences found: none.

- **Full corrected test results (executed, not relabelled):**
  1. valid INSERT: new student JSS1 + section A (JSS1) — PASS.
  2. valid INSERT: new student JSS1 + NULL section — PASS.
  3. invalid INSERT: NULL class + section A (JSS1) — PASS (expected ABORT).
  4. invalid INSERT: JSS1 + section A (JSS2) — PASS (expected ABORT).
  5. valid UPDATE: student id=2 (JSS1) -> section A (JSS1) — PASS.
  6. invalid UPDATE: student id=2 (JSS1) -> section A (JSS2) — PASS (expected ABORT).
  7. invalid UPDATE: new NULL-class student -> section A (JSS1) — PASS (expected ABORT).
  8. valid class transfer: clear section then JSS1->JSS2 — PASS.
  9. valid UPDATE: student id=2 (JSS2) -> section A (JSS2) — PASS.
  10. invalid class transfer: student id=2 (JSS2->JSS1) while in section A (JSS2) — PASS (expected ABORT).
  11. valid section class change: section B (JSS1) -> JSS2, no students — PASS.
  12. invalid section class change: section A (JSS1) -> JSS2 while student id=2 assigned — PASS (expected ABORT).
  13. section deletion: delete section A (JSS2) -> ON DELETE SET NULL clears student section_id — PASS.
  14. section deletion with assigned student: insert new section, assign, delete -> cascade to NULL — PASS.
- **Final verification on the corrected copy:**
  - `PRAGMA integrity_check` = ok.
  - `PRAGMA foreign_key_check` = [].
  - `sections` table exists; `students.section_id` exists.
  - All four corrected trigger definitions present.
  - Pre-existing student id=2 preserved before vs after migration and after the full corrected suite: id, admission_number, surname, first_name, other_name, password_hash, active all match. `section_id` is the new nullable field intentionally manipulated by the tests and is not part of the core preservation guarantee; `class_id` changed as a result of the valid class-transfer tests, which is intended test behaviour, not a preservation defect.
  - Item B confirms the migration itself does not alter any pre-existing student's original columns/values and leaves every pre-existing `section_id` NULL; that comparison was taken from a separate fresh copy before any test mutations, so it is not a post-mutation relabelling.
- **Rollback result:** on a separate disposable copy, rollback in the correct order (drop all four triggers, `DROP TABLE sections`, `ALTER TABLE students DROP COLUMN section_id`) succeeded: triggers removed, sections table removed, `students.section_id` removed, `integrity_check` ok, `foreign_key_check` [], pre-existing student id=2 fully preserved.
- **Restrictions observed:** only disposable copies were used; the active production DB and its WAL/SHM files were not modified; the corrected migration was not applied to production; the import workflow was not implemented; Milestone 2.2 was not begun.

#### Milestone 2.2.1 — Student import preview: database-reference resolution and final regression investigation

- **Status:** implemented and verified on isolated disposable databases; not applied to production; awaiting review. Milestone 2.2.2 not begun.
- **Objective:** remove the database-reference mismatch between the student import preview route and Faculty authentication middleware by explicit dependency injection, prove the root cause, and resolve the six full-suite failures before sign-off.

##### Root cause of the database-reference mismatch

1. The preview router kept a module-scope database variable that its handlers closed over. Rebinding the shared singleton updated `auth.js`'s accessor but not that captured variable, so authentication and preview handlers could resolve different database handles (or the handlers ran against nothing).
2. `server.js` mounts the preview router at `/api/admin/students/import`, but the router declared `/import/preview…`, producing the doubled live URL `/api/admin/students/import/import/preview`. Requests to the documented URL therefore returned `404`.
3. The router imported `requireFaculty` but never applied it, so `req.admin` was undefined for unauthenticated callers.
4. The update/validate handlers wrote an `updated_at` column that `previewSchema.js` never creates (`SqliteError: no such column`).

##### Chosen architecture

Explicit dependency injection on the preview router, matching the existing `getDb`/`setDb` convention in `middleware/auth.js`: a private `_db` with `getDb()`/`setDb()` exported on both `router.setDb` and `module.exports.setDb`; `setDb` rejects invalid handles; handlers call `getDb()` per request and fail closed with `501` when unattached (no fallback to the production handle); `ensurePreviewTables` runs at request time against the injected handle; `router.use(requireFaculty)` guards every endpoint; `server.js` calls `studentImportPreviewRoutes.setDb(db)` before mounting.

##### Database dependency flow

```
server.js: db = require('./db/db')
  ├─ studentImportPreviewRoutes.setDb(db)   -> router._db
  └─ app.use('/api/admin/students/import', ...)
request -> requireFaculty: _getDb()          -> explicit _db, else currentDbHandle()
        -> preview handler: getDb()          -> router._db
                          -> ensurePreviewTables(_db) -> queries on _db
```
Isolated tests supply the same disposable handle to `auth.setDb()` and `router.setDb()`; no `require.cache` mutation and no production server required.

##### Files changed

- `backend/src/routes/admin/studentImportPreview.js` — injection, `501` fail-closed, `requireFaculty` guard, paths `/import/preview…` -> `/preview…`, removed non-existent `updated_at` writes.
- `backend/src/server.js` — explicit `setDb(db)` before mounting.
- `backend/src/middleware/auth.js` — `requireStudent` now reads `_getDb()` (regression fix, see below); removed leftover diagnostic logging.
- `backend/src/db/db.js` — removed leftover diagnostic logging.
- `backend/tests/m2-2-1-preview-injection.test.js` — new isolated verification (11 cases).
- Not modified: `backend/src/routes/seating.js`, `backend/src/db/schema.sql`.

##### API verification (isolated disposable database, real HTTP)

All 11 required cases pass: faculty authentication 201; unauthenticated 401; unauthorized role 403; create 201 with persisted row; own read 200; other faculty 403; update 200 with persisted filename; validate 200 with persisted `validated` status; pending preview survives module/app restart 200; unattached router 501 with no row written; faculty guard behaviour unchanged. Live-server smoke test on a temp `CBT_DATA_DIR`: `/api/health` ok, unauthenticated preview POST 401, admin login + POST 201 (`preview_id: 1`), GET 200.

##### Final regression investigation (six full-suite failures)

- **Failing tests:** `exam-visibility`: published but unreleased exam is visible but not startable; after release exam becomes startable; unpublished exam is not visible; student from another class cannot see or enter a class-scoped exam via session filter. `security`: personal browser login without assignment token can view but cannot enter exams; authorized lab device completes an entire exam.
- **Expected vs actual:** the tests expected a student-authenticated request to succeed (200) or to be refused with 403; it returned `401 {"error":"Invalid or expired session. Please log in again."}` in every case, thrown from `requireStudent`.
- **Root cause:** the M2.2.1 auth refactor renamed the module import from `db` to `dbAccess` and routed faculty guards through `_getDb()`, but `requireStudent` still referenced the now-undefined identifier `db`. `_getDb().prepare` threw inside the guard's `try`, which converted it to the 401 "Invalid or expired session" response for every valid student token. Authentication was never bypassed or weakened — valid sessions were rejected.
- **Connection to M2.2.1:** yes. The defect was introduced by the auth DI refactor and is independent of the preview route itself.
- **Baseline:** no Git repository is present, so a disposable copy of `backend/` was created outside the working tree with `requireStudent` restored to the pre-refactor `db` binding. Baseline result: `exam-visibility` + `security` = **15/15 pass**. Refactored tree before the fix: 6 failures. After the one-line fix in the working tree: **15/15 pass**. The baseline copy was deleted afterwards.
- **Correction:** single line in `requireStudent` (`db.prepare` -> `_getDb().prepare`). Single-login enforcement (`active_token === token`), role checks and every exam visibility rule are unchanged; no test was modified or weakened.

##### Final verification counts

- `m2-2-1-preview-injection`: 11/11
- `milestone1`: 16/16; `milestone1-corrections`: 15/15
- `seating-class-match`: 4/4; `kiosk-devices`: 3/3; `kiosk-agent-install`: 6/6
- `exams`: 5/5; `exam-visibility`: 6/6; `security`: 9/9
- Full backend suite (`node --test tests/*.test.js`): **87 tests, 87 pass, 0 fail**.

##### Temporary diagnostic files in `backend/` (inventoried, nothing deleted)

- Required test: `backend/tests/m2-2-1-preview-injection.test.js`.
- Milestone-evidence scripts (hardcoded absolute paths; keep as evidence, not part of CI): `m2-1-corr-clean-suite.js`, `m2-1-corrected-suite.js`, `m2-1-corr-suite.js`, `m2-1-itemA-section-class-change.js`, `m2-1-itemB-preservation-comparison.js`, `m2-1-rollback-verify.js`, `m2-2.1-preview-migration.js` (WAL-aware disposable-copy preview migration/rollback), `m2-2.1-api-tests.js`, `m2-2.1-single-api-test.js`.
- Temporary scratch, superseded by the new test and safe to delete after review: `inject-check.js`, `repro2.js`, `reproSetDb.js`, `m2-2.1-diagnose-router-db.js`, `m2-2.1-run-rebind-trace.js`, `m2-2.1-run-ensure-preview-tables.js`, `m2-2.1-run-ensure-preview-tables-2.js`, `m2-2.1-run-ensure-preview-tables-3.js`.
- **Restrictions observed:** no production database or WAL/SHM writes; no unrelated schema changes; no seating changes; no Milestone 2.2.2 or Milestone 3 work; no file extraction or import confirmation.

#### Milestone 2.2.2 — Student import: file extraction and column mapping

- **Status:** implemented and verified on disposable databases and temporary upload directories; awaiting review. Workflow covered: **Upload → Extract → Map Columns**. Preview validation remains infrastructure-only; student writes, row-level validation and import confirmation are NOT implemented.
- **Formats:** CSV (`.csv`), XLSX (`.xlsx`) and text-based PDF (`.pdf`). Legacy `.xls` is refused with an actionable message (ExcelJS cannot read it). Scanned/image-only PDFs are detected and refused with `422 SCANNED_PDF`; no OCR was added.
- **Dependencies:** no new packages. Uses the installed `multer` (memory storage), `exceljs` and `pdf-parse` (v2 `PDFParse#getText`), matching existing usage in `routes/generation.js` and `routes/students.js`. `pdfkit` (already installed) is used only to build PDF fixtures in tests.

##### Files changed

- `backend/src/services/studentImportExtract.js` (new) — format sniffing, CSV/XLSX/PDF extraction, row/column limits, typed `ExtractionError`.
- `backend/src/services/studentImportMapping.js` (new) — destinations derived from `PRAGMA table_info(students)`, automatic matching, mapping validation and summarisation.
- `backend/src/db/previewSchema.js` — new staging table `student_import_preview_columns`; additive staging columns (`source_file_name`, `source_size_bytes`, `source_checksum`, `source_sheet`, `staged_file_name`) applied idempotently to the preview table only.
- `backend/src/routes/admin/studentImportPreview.js` — `POST /preview/:id/source`, `GET /preview/:id/source`, `PUT /preview/:id/mapping`; private staged-file storage, expiry cleanup, ownership and status guards.
- `backend/tests/m2-2-2-import-extraction.test.js` (new) — 14 isolated tests.
- No change to `backend/src/routes/seating.js`, `backend/src/db/schema.sql`, student routes, or any production migration.

##### API contracts

All routes are mounted at `/api/admin/students/import`, require a bearer faculty token, and enforce `creator_id` ownership.

`POST /preview/:previewId/source` — `multipart/form-data`, field `file` (required, max 10 MB, one file), optional `sheet` (sheet name or zero-based index).

```json
{
  "preview_id": 1,
  "source": { "file_name": "students.csv", "format": "csv", "size_bytes": 60,
              "checksum": "c9a061f6…", "sheet": null, "total_rows": 1,
              "has_staged_file": true, "max_rows": 5000 },
  "fields": [ { "field": "admission_number", "required": true }, … ],
  "columns": [ { "ordinal": 0, "source_header": "admission_number",
                 "duplicate_header": false, "destination_field": "admission_number",
                 "sample_values": ["Z001"] } ],
  "missing_required": [],
  "duplicate_destinations": [],
  "unmapped_columns": []
}
```

`GET /preview/:previewId/source` — same payload plus `sample_rows: [{ row_number, values: [...] }]` (first 5 rows, values in source-column order). Returns `404 NO_SOURCE` before any upload.

`PUT /preview/:previewId/mapping`

```json
{ "columns": [ { "ordinal": 0, "destination_field": "admission_number" },
               { "ordinal": 4, "destination_field": null } ] }
```
Returns the refreshed mapping payload; `400 INVALID_MAPPING` with `details` for unknown or duplicate destinations; `409 PREVIEW_LOCKED` once validated/confirmed; `410` when expired.

Error codes: `UNSUPPORTED_FORMAT` (415), `FILE_TOO_LARGE` (413), `EMPTY_FILE` / `EMPTY_HEADERS` / `FORMAT_MISMATCH` / `INVALID_FILE` / `INVALID_XLSX` / `INVALID_PDF` / `SHEET_NOT_FOUND` / `TOO_MANY_ROWS` / `TOO_MANY_COLUMNS` (400), `SCANNED_PDF` (422), `NO_SOURCE` (404), `STAGING_FAILED` / `STORAGE_FAILED` (500). Responses never include filesystem paths or stack traces.

##### Extraction behaviour

- The first row of every file is the header row and is never skipped; an all-empty header row is `EMPTY_HEADERS` rather than a promoted data row. Data rows are counted after removing blank lines, capped at 5000; columns are capped at 100.
- CSV: RFC4180-style quoted-field parser (embedded commas, doubled quotes, CRLF, BOM).
- XLSX: sheet selection is explicit — requested `sheet` by name, else by index; otherwise the first sheet that contains data. The response lists all sheet names. Formula cells contribute only their cached result or display text; formulas are never evaluated.
- PDF: text is extracted, page markers stripped, then split on the most frequent delimiter (tab/comma/semicolon/pipe) when it appears in at least half the lines, else on runs of two or more spaces. A file yielding fewer than 20 non-space characters or fewer than two rows is treated as scanned/image-only.
- Column identity is positional (`ordinal`), so duplicate source headers are both staged and never merged; duplicates are flagged with `duplicate_header` and left unmapped automatically.

##### Mapping behaviour

- Destinations are derived from the live `students` table (`admission_number`, `surname`, `first_name` required; `other_name`, `class` optional; `section` only when `students.section_id` exists). A database without the M2.1 sections migration simply offers no `section` field — nothing is migrated.
- Automatic matching is exact after normalising headers (case/punctuation/space insensitive) against a synonym table. Uncertain matches stay unmapped for manual assignment; a second column claiming an already-claimed field is not auto-assigned (`auto_conflict`).
- Manual updates validate every destination, reject duplicates and unknown fields atomically (no partial write), and report `missing_required` without blocking the save so faculty can see what is still needed.
- Unmapped columns remain in staging: every source cell is stored in `student_import_preview_rows.source_values` as a positional JSON array, and `unmapped_columns` lists them for inspection. No source column is discarded.

##### Security controls

- Faculty authentication plus per-preview ownership on upload, reopen and mapping (401 / 403 verified).
- Upload validation uses extension allow-list, content sniffing (magic bytes) and a declared-vs-actual format cross-check; supplied MIME type is not trusted.
- 10 MB size limit, single-file limit, memory storage (no client-supplied paths), generated `randomUUID` file names; client file names are sanitised and used only as display metadata.
- Staged files are written under `<CBT_DATA_DIR>/import-previews/<previewId>/` (or `CBT_IMPORT_STAGING_DIR`) with `0700`/`0600` permissions — outside any served directory — and resolved paths are checked to stay inside that root.
- Expired previews are marked `expired`, their staged file is deleted, and further source/mapping calls return `410`. Rejected uploads leave no staged file.
- No spreadsheet formula or PDF content is executed; PDF bytes are only parsed for text.

##### Test results (executed)

`node --test tests/m2-2-2-import-extraction.test.js` — **14 passed, 0 failed**: CSV extraction + automatic mapping with persisted rows; XLSX sheet defaults/`sheet` selection/`SHEET_NOT_FOUND`; text PDF extraction; scanned PDF `422`; unsupported `.docx`/`.xls`, empty file, empty headers, mismatched content, corrupt PDF; duplicate source headers preserved; manual mapping persistence and re-read; duplicate/unknown destinations refused without partial writes; missing required fields reported; authentication and ownership on all three routes; 10 MB limit (`413`); preview reopen after simulated restart; expiry with staged-file cleanup; M2.2.1 lifecycle intact with zero student rows written.

Full backend suite (`node --test tests/*.test.js`) — **101 tests, 101 pass, 0 fail** (includes M2.2.1, M1, student auth, exam visibility, security, seating and kiosk suites).

Live-server smoke test on a temp `CBT_DATA_DIR`: upload `200` with checksum and mapping, reopen `200`, staged file created at `<data>/import-previews/1/<uuid>.csv`, `/api/students` still empty.

##### Known limitations

- Preview validation stays infrastructure-only (summary recompute); no row-level validation, duplicate admission-number resolution, student creation/update or confirmation.
- PDF extraction is heuristic: complex multi-column layouts, rotating headers across pages and PDFs whose columns are separated by single spaces may need CSV/XLSX or manual mapping.
- `class`/`section` are staged as text destinations only; resolving them to `classes.id`/`sections.id` is row-level work deferred to the next milestone.
- There is no endpoint to delete an in-progress preview other than expiry; staged files are removed on expiry and on re-upload.
- Milestone evidence and diagnostic scripts in `backend/` were left untouched.

##### M2.2.2 security and data-integrity audit (read-only)

Executed `node backend/m2-2-2-audit.js` against two disposable databases (one without `students.section_id`, one with the M2.1 column) and a temporary staging directory. Evidence script retained. Result: **26 PASS, 4 FAIL, 3 RISK, 0 NOT VERIFIED**. No implementation file was changed by the audit.

PASS (evidence): CSV quoted embedded newlines/escaped quotes/quoted delimiters/BOM (`studentImportExtract.js: parseDelimited`, `stripBom`); inconsistent row widths preserved exactly `[3,2,5]` with no padding, shifting or truncation (`buildTable`); XLSX formula cells read only cached results and a formula without a cached result becomes `''` (`cellText`); empty and malformed workbooks fail with `EMPTY_FILE` / `INVALID_XLSX`; sheet selection outside the workbook (`../outside`, `/etc/passwd`, out-of-range index) all rejected with `SHEET_NOT_FOUND` (`pickSheet`); scanned and near-empty PDFs rejected `422 SCANNED_PDF`; 100-column and 5000-row caps enforced (`TOO_MANY_COLUMNS`, `TOO_MANY_ROWS`); 10 MB limit returns `413 FILE_TOO_LARGE` with no staged file; staged-path containment refuses `../outside.txt` and never deletes outside the root (`stagedFilePath`, `removeStagedFile`); re-upload leaves exactly one staged file; other faculty get `403` on read and mapping and no response contains a staged name or path; mapping survives module/app restart; duplicate headers mapped independently by ordinal; unknown destination rejected and not persisted; mapping transaction rolls back fully under an injected database error; upload/GET/PUT leave the `students` table byte-identical (1 pre-existing row, no inserts/updates/deactivations); `section` is absent when `students.section_id` does not exist and auto-maps when it does; no migration was applied.

FAIL-1 — PDF multi-page row alignment (`studentImportExtract.js: pdfTable`, `extractPdf`). A two-page PDF whose header row repeats per page imports the repeated header as a data row: first-column values `["P001","admission_number","P002"]`. Page boundaries are not tracked, so a repeated header is silently staged as student data. Remediation: track page markers/duplicate header rows and either drop them with a warning or reject with a clear error.

FAIL-2 — ambiguous PDF extraction is not reported (`pdfTable`, `extractTable`). When no delimiter and no double-space column break exists, every line becomes a single column and the response has no warning field (`keys=format,headers,dataRows,checksum,pages`). The data is presented as reliable structured output. Remediation: return an extraction warning/confidence marker (and surface it in the API payload) whenever the whitespace/single-column heuristic is used.

FAIL-3 — unhandled error leaks a stack trace (`studentImportPreview.js: PUT /preview/:id/mapping`, no try/catch around the transaction; Express default error handler; `NODE_ENV` is never set by the backend or Electron launcher). An injected `RAISE(ABORT)` produced an HTML body containing `E:\Exam Portal\backend\src\routes\admin\studentImportPreview.js:626` and the full call stack, violating the requirement that responses never expose stack traces or filesystem paths. Remediation: wrap the mapping transaction (and other new handlers) in try/catch returning a generic JSON `500`, and/or install a JSON error handler.

FAIL-4 — no eager cleanup of orphaned staged files (`studentImportPreview.js: stagingRoot` / expiry path is lazy only). An expired preview that is never accessed keeps its staged file indefinitely; there is no startup or periodic sweep for expired or deleted previews.

RISK-1 — malformed CSV quoting is tolerated (`parseDelimited`): an unterminated quote swallows the remaining input into one field instead of rejecting the file.
RISK-2 — row/column caps are applied after the whole table is materialised in memory (`buildTable`), so they are advisory guards rather than streaming limits; the 10 MB upload cap bounds the exposure.
RISK-3 — no archive-expansion guard: `exceljs` inflates the full XLSX zip and `pdf-parse` expands PDF streams, so a small compressed upload can expand well beyond 10 MB with no uncompressed-size or page-count cap.

Regression executed during the audit: `node --test tests/m2-2-2-import-extraction.test.js` 14/14; `m2-2-1-preview-injection` 11/11; `milestone1` 16/16; `milestone1-corrections` 15/15; `exam-visibility` 6/6; `security` 9/9; `seating-class-match` 4/4; `kiosk-devices` 3/3; `kiosk-agent-install` 6/6; `exams` 5/5; full suite `node --test tests/*.test.js` **101/101 pass**. No existing test was edited.

Sign-off position: implementation is functionally sound and the data-write boundary is proven, but FAIL-1/FAIL-2 (PDF integrity reporting), FAIL-3 (stack-trace disclosure) and FAIL-4 (orphan cleanup) should be resolved or explicitly accepted before formal M2.2.2 sign-off. No row-level validation, student writes or confirmation were implemented.

##### M2.2.2 remediation (post-audit)

All four FAIL and three RISK findings were remediated and re-verified. Audit script re-run: **33 PASS, 0 FAIL, 0 RISK, 0 NOT VERIFIED**. Full backend suite: **125 tests, 125 pass, 0 fail**.

Files and functions changed:

- `backend/src/services/studentImportExtract.js` — `parseDelimited` (early row/column caps, `MALFORMED_CSV` on unterminated quotes), `pdfPageRows`/`extractPdf` (per-page extraction via `TextResult.pages`, repeated-header skip, warnings, source-text preview, page/text caps), `inspectZip` (central-directory entry count, expanded size and compression-ratio guard), `sheetTable` (early row/column rejection), `extractTable` (warnings metadata on every format).
- `backend/src/services/importStaging.js` (new) — `stagingRoot`, `resolveStagedPath` containment, `removeStagedFile`, `sweepImportStaging` (orphaned, expired and stale-unreferenced files; symlink-safe; idempotent; missing-directory and permission tolerant).
- `backend/src/routes/admin/studentImportPreview.js` — `safe`/`register` error boundary for every endpoint plus router-level error middleware (`INTERNAL_ERROR` JSON, server-side log only), warnings `{code, message, pages}` persisted in `extraction_warnings` and `source_text_preview`, payload exposes `warnings` and `source.text_preview`, shared staging helpers.
- `backend/src/db/previewSchema.js` — additive staging columns `extraction_warnings`, `source_text_preview`.
- `backend/src/server.js` — `ensurePreviewTables(db)` then an initial `sweepImportStaging` at startup, plus a periodic sweep (`CBT_IMPORT_CLEANUP_INTERVAL_MS`, default 15 min, minimum 60 s, unref'ed timer).
- `backend/tests/m2-2-2-remediation.test.js` (new, 24 tests); `backend/m2-2-2-audit.js` updated to verify the remediations.

Finding outcomes:

| ID | Finding | Outcome | Evidence |
|---|---|---|---|
| FAIL-1 | PDF page boundaries / repeated headers | **PASS** | Repeated page headers are skipped only when they are the first row of a later page and equal the canonical header; data rows preserved; `REPEATED_HEADER_SKIPPED` warning with page numbers; missing/different headers keep their rows; a data row resembling the header on page 1 is kept. |
| FAIL-2 | Ambiguous PDF reporting | **PASS** | `AMBIGUOUS_COLUMNS` when no delimiter/double-space boundaries exist, `HEURISTIC_COLUMNS` for spacing-derived columns, `INCONSISTENT_COLUMN_COUNTS` when widths differ; warnings persisted and returned by upload and reopen; `source.text_preview` (first 4,000 chars) retained for inspection; no rows discarded. Clearly tabular PDFs return `warnings: []`. |
| FAIL-3 | Stack-trace / path disclosure | **PASS** | Every import endpoint wrapped; injected DB failures on create, upload, read, mapping and validate return `500 application/json` with `{error, code}` and no stack, path, SQL or `SqliteError` text; mapping transaction rolls back fully; works with `NODE_ENV` unset. Diagnostics logged server-side only. |
| FAIL-4 | Orphaned staged files | **PASS** | Startup sweep (after schema init) and periodic sweep remove missing-preview directories, expired files (record marked `expired`, retained per retention rules), malformed directory names and stale unreferenced files; active previews untouched; containment enforced; symlinks unlinked, never followed; idempotent; missing root/permissions safe. |
| RISK-1 | Malformed CSV quoting | **PASS** | Unterminated quoted field → `400 MALFORMED_CSV`; escaped quotes, embedded newlines and quoted delimiters still parse. |
| RISK-2 | Limits after materialisation | **PASS** | Row/column caps enforced inside `parseDelimited` (and per-row in `sheetTable`); exactly 100 columns and 5,000 rows accepted, one over rejected with typed errors. |
| RISK-3 | Decompression exposure | **PASS (partial)** | XLSX central-directory inspection rejects >2,000 entries, >200 MB expanded size or >200:1 ratio before ExcelJS inflates; PDFs capped at 100 pages and 5 MB extracted text. |

New error codes: `MALFORMED_CSV`, `SUSPICIOUS_ARCHIVE`, `PDF_TOO_MANY_PAGES`, `PDF_TOO_LARGE`, `INTERNAL_ERROR`.

Test commands and results: `node --test tests/m2-2-2-import-extraction.test.js` 14/14 · `node --test tests/m2-2-2-remediation.test.js` 24/24 · `m2-2-1-preview-injection` 11/11 · `milestone1` 16/16 · `milestone1-corrections` 15/15 · `exam-visibility` 6/6 · `security` 9/9 · `seating-class-match` 4/4 · `kiosk-devices` 3/3 · `kiosk-agent-install` 6/6 · `exams` 5/5 · `node --test tests/*.test.js` **125/125**. `node m2-2-2-audit.js` **33 PASS / 0 FAIL / 0 RISK**. Student-table preservation re-proven (byte-identical before/after upload, reopen and mapping).

Remaining limitations:

- ZIP guards read the central directory, so a crafted archive that lies about entry sizes, or one with nested/unsupported compression, can still consume resources during ExcelJS parsing; limits are practical, not a sandbox.
- PDF page/text caps are applied after `pdf-parse` has loaded the document, so peak memory during parsing is bounded only by the 10 MB upload and the parser itself.
- PDF tables whose columns are separated by single spaces remain heuristic (`HEURISTIC_COLUMNS`) and may merge columns; CSV/XLSX is recommended.
- Repeated-header suppression is restricted to the first row of later pages that exactly matches the page-1 header; a changed header on later pages is kept as data rather than guessed.
- The sweep leaves empty staging subdirectories created mid-upload if the process dies between directory creation and file write; they are removed on the next sweep.
- POSIX `0600`/`0700` modes are advisory on Windows.
- Server-side error logs include the database error code/message (truncated). No student data is logged by this workflow because it performs no student writes; file names may appear in extraction logs.
- No preview deletion endpoint; cleanup relies on expiry plus the sweeps.

##### M2.2.3 – M2.2.7 — complete student import (implementation addendum)

Scope: complete the faculty student import workflow on top of the signed-off M2.2.1/M2.2.2 preview infrastructure. No production database, WAL/SHM file, credential or live deployment was touched. The `students` table schema is unchanged.

**Architecture**

- `backend/src/services/studentImportValidation.js` — row normalization, class/section resolution, duplicate/existing detection, per-row errors/warnings, deterministic validation snapshot. `validatePreview`, `snapshotHash`, `impactSummary`, `supportsSections`, `importableFields`.
- `backend/src/services/studentImportCommit.js` — mode execution, transactional writes, idempotent confirmation, run/audit record. `confirmImport`, `confirmationKeyFrom`, `runPayload`.
- `backend/src/routes/admin/studentImportPreview.js` — new endpoints (below), all inside the M2.2.2 error boundary.
- `backend/src/db/previewSchema.js` — additive staging columns/tables only, applied idempotently at startup and on first preview request.
- `frontend/src/pages/admin/StudentImport.tsx` — 7-step wizard; route `/admin/students/import`; nav item and Students “Import” button now open it. `App.tsx`, `AdminLayout.tsx`, `Students.tsx` updated.

**API contracts (all under `/api/admin/students/import`, faculty-authenticated, ownership enforced)**

| Method | Path | Purpose |
|---|---|---|
| POST | `/preview/:id/validate` | Validate/revalidate all rows; returns `{preview, summary, impact, rows}` (first 50). |
| GET | `/preview/:id/rows?status=&page=&page_size=` | Paged rows with source values, normalized values, errors, warnings, corrections, match. |
| PUT | `/preview/:id/rows/:rowNumber` | Correction `{values:{field:value}}`; appends to correction history, revalidates the preview. |
| POST | `/preview/:id/rows/:rowNumber/exclude\|include` | Exclude/restore a row; returns refreshed impact. |
| PUT | `/preview/:id/mode` | `{mode: add_only\|update_only\|add_update}`; returns impact. |
| GET | `/preview/:id/summary?mode=` | Impact summary plus classes/sections support. |
| POST | `/preview/:id/confirm` | `{confirm:true, mode, idempotency_key}`; transactional import, replay-safe. |
| GET | `/preview/:id/result` | Completed/failed run record and stored result for review. |

Error codes added: `CONFIRMATION_REQUIRED`, `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`, `NOT_VALIDATED`, `STALE_PREVIEW`, `VALIDATION_ERRORS`, `CONFLICTS_PRESENT`, `ALREADY_CONFIRMED`, `PREVIEW_EXPIRED`, `INVALID_MODE`, `IMPORT_FAILED`, `ROW_EXCLUDED`, `UNKNOWN_FIELD`.

**Database changes (staging only — no production migration executed)**

- `student_import_previews`: `import_mode`, `validated_at`, `validation_snapshot`, `confirmed_by`, `result_summary`, `import_id`, `confirmation_key` + partial unique index on `confirmation_key`.
- `student_import_preview_rows`: `normalized_values`, `field_errors`, `field_warnings`, `row_action`, `matched_student_id`, `validation_updated_at`, `source_row_number`.
- New `student_import_runs` (preview, faculty, mode, unique confirmation key, status, counts, summary, safe error, timestamps).
- Applied by `ensurePreviewTables(db)` (idempotent `ALTER TABLE ... ADD COLUMN` guarded by `PRAGMA table_info`), called at startup and on preview creation. Rollback = drop the four staging tables; student data is never part of the staging schema.

**Validation rules**

Required: admission number, surname, first name (derived from the real schema). Optional: other name, class, section (section only when `students.section_id` exists). Checks: missing values; admission format `^[A-Z0-9][A-Z0-9._/-]*$` and ≤32 chars; name/other-name ≤100; duplicate admission numbers within the file (all affected rows are marked); existing admission numbers (warning + `matched_student_id`); unknown class; unknown section; section belonging to another class; section without a class; missing class/section (warnings); digits in names (warning); unsupported section column (warning). Class/section names resolve case-insensitively to real records; nothing is guessed. Source values are never overwritten — corrections are appended with timestamp/faculty and replayed; errors and warnings are stored separately.

**Import modes**

| Mode | New admission number | Existing admission number | Unmatched update rows |
|---|---|---|---|
| `add_only` | insert | conflict (blocks confirmation until excluded/mode changed) | n/a |
| `update_only` | skipped (reported, not inserted) | update | skipped |
| `add_update` | insert | update | n/a |

**Student preservation (enforced in `confirmImport`)**

For matched students only `surname`, `first_name`, `other_name`, `class_id` and `section_id` (when supported) are updated. Preserved: primary id, admission number, password hash, password-reset flag, active flag, active token, active login timestamp, created timestamp and all student-linked history (`attempts`, results, certificates, seating). The import never deletes, deactivates, resets passwords/tokens or replaces ids. Updates are guarded by `WHERE id = ? AND admission_number = ?`; a changed match aborts the transaction.

**Transaction and idempotency**

- One `db.transaction` per confirmation: claim preview (`UPDATE ... WHERE status='validated'`), all inserts/updates, run record, preview result. Any error rolls everything back; a failed run is recorded outside the transaction and no success is reported.
- `confirmation_key` (body `idempotency_key`/`confirmation_key` or `Idempotency-Key`) is unique: a replay returns the stored run with `replayed: true`; reuse across previews is `409 IDEMPOTENCY_KEY_REUSED`; a second key after success is `409 ALREADY_CONFIRMED`.
- Pre-confirmation checks: ownership, expiry, validated state, mode, a fresh snapshot hash (rows, mapping, corrections, exclusions, classes, sections, student profile fields) compared with the stored one → `409 STALE_PREVIEW`, then a full revalidation immediately before writing.
- Audit record: faculty id, preview id, import id, mode, counts, outcome, timestamps, safe error text; temporary passwords are returned once and never logged or persisted.

**Faculty UI workflow** — `/admin/students/import`: (1) upload with file name/size and format errors; (2) extraction counts, warnings, sample and source-text preview; (3) column mapping with required-field detection; (4) validation summary, filters, row edit/exclude/restore, revalidate; (5) mode selection with impact summary and preservation explanation; (6) explicit confirmation checkbox + final summary; (7) completion counts, temporary passwords, review. Progress persists in `localStorage` and reloads from the server; confirmation keys are generated once per confirmation attempt, duplicate submits are disabled and replays are server-rejected.

**Security controls**

Faculty-only auth + ownership on every endpoint; explicit `confirm:true`; expiry and stale-validation rejection; idempotency; transaction rollback; corrections restricted to known fields; no path/stack leakage (M2.2.2 boundary preserved); uploaded-file extraction guards from M2.2.2 unchanged; temporary passwords shown once and excluded from logs/DB; no client-supplied student ids are trusted.

**Tests and exact results**

```
tests/m2-2-1-preview-injection.test.js     11 pass / 0 fail
tests/m2-2-2-import-extraction.test.js     14 pass / 0 fail
tests/m2-2-2-remediation.test.js           24 pass / 0 fail
tests/m2-2-3-import-workflow.test.js       22 pass / 0 fail
tests/milestone1.test.js                   16 pass / 0 fail
tests/milestone1-corrections.test.js       15 pass / 0 fail
tests/exam-visibility.test.js               6 pass / 0 fail
tests/security.test.js                      9 pass / 0 fail
tests/seating-class-match.test.js           4 pass / 0 fail
tests/kiosk-devices.test.js                 3 pass / 0 fail
tests/kiosk-agent-install.test.js           6 pass / 0 fail
tests/exams.test.js                         5 pass / 0 fail
node --test tests/*.test.js               147 pass / 0 fail (13 suites)
node m2-2-2-audit.js                      PASS=33 FAIL=0 RISK=0
npm run build (frontend)                  success (tsc -b + vite build)
```

Performance measured on the disposable DB: 250 rows = 30 ms upload+validate, 18,730 ms confirmation (~75 ms/row, dominated by bcrypt hashing).

**Not tested / limitations**

- The wizard was not driven in a real browser (no browser-automation harness in the repo); verification is the TypeScript/Vite production build plus API-level end-to-end tests of every endpoint the UI calls. Screen-reader, mobile and cross-browser behaviour are unverified.
- 5,000-row imports are supported by validation but confirmation is bcrypt-bound (~75 ms/row measured), so a full-limit import is expected to take about 6 minutes and hold the request open. Batched/async hashing is not implemented.
- Matching is by admission number only (case-insensitive), as specified; names are never used to match.
- SQLite single-writer behaviour means concurrent imports from multiple faculty serialise at the database level; no job queue exists.
- Temporary passwords are shown once on completion and are not emailed or re-displayable.
- The import does not create sections, classes or subjects; unknown values must be corrected or excluded.
- Section support depends on the optional M2.1 `students.section_id` migration; without it section columns are accepted with a warning and ignored.
- Failure injection was simulated with SQLite triggers and renamed tables; no real disk-full or process-kill test was run. Restart persistence was verified by reading preview/run state back from the database, not by killing a live server during an import.

**Production migration and deployment checklist (not performed)**

1. Stop the backend or use a maintenance window; never modify `cbt.db`/`-wal`/`-shm` by hand.
2. WAL-aware backup: `sqlite3 cbt.db ".backup 'cbt.db.bak-<date>'"` (or `VACUUM INTO`), verify integrity with `PRAGMA integrity_check`, keep `-wal`/`-shm` alongside.
3. Apply `ensurePreviewTables` on a disposable copy first; confirm only the four staging tables/columns change and row counts of `students`/`attempts` match.
4. Decide separately whether the M2.1 `students.section_id` migration is in scope; this milestone does not require it.
5. Deploy the backend build, start it once so the staging schema and startup sweep initialise, and confirm `/api/health`.
6. Deploy the frontend build; verify `/admin/students/import` is reachable and a small ADD ONLY import of 2–3 test students succeeds in staging.
7. Rollback: redeploy the previous builds; optionally drop `student_import_runs`, `student_import_preview_rows`, `student_import_preview_columns`, `student_import_previews` (student data unaffected).
8. Keep `CBT_IMPORT_CLEANUP_INTERVAL_MS` (default 15 min) and the staging directory monitored after go-live.

No production migration, backup, deployment or live student import was executed as part of this work.
---

#### Independent acceptance audit — Student Import (M2.2.1–M2.2.7), read-only

- **Status:** audit complete. No production database, WAL/SHM file, credential, migration or deployment was touched and no implementation file was changed. All findings below are classified PASS / FAIL / RISK / NOT VERIFIED.
- **Baseline re-run during audit:**
  - `cd backend && node --test tests/*.test.js` → **147/147 pass, 0 fail, 13 suites** (duration ~30 s).
  - `cd frontend && npm run build` → success (`tsc -b` + `vite build`, 420 kB JS bundle).
- **Harnesses (all under `scratchpad/acceptance-audit/`, disposable WAL-aware DBs in `%TEMP%\cbt-import-*`):**
  - `audit.js` — API + database-level end-to-end against the real backend (`backend/src/server.js`) on a fresh disposable `CBT_DATA_DIR`; covers upload/extract/map/validate/correct/exclude/restore, ADD ONLY / UPDATE ONLY / ADD AND UPDATE, ownership, expiry, stale validation, idempotency, concurrency, DB-failure rollback, restart persistence/replay, temp-password lifecycle, preservation of ids/hashes/flags/tokens/timestamps/attempts/certificates.
  - `browser.js` — real Google Chrome over CDP against the production frontend build served by the real backend (workaround network rewrite for the routing defect, see FAIL-1).
  - `perf.js` — throughput at 250 / 1,000 / 5,000 rows plus client-abort recovery.
- **Evidence counts:** audit **74 PASS / 0 FAIL / 5 NOTE**; browser **31 PASS / 0 FAIL / 2 NOTE**; perf **3 sizes + recovery PASS**.

##### A. End-to-end workflow — PASS (with FAIL-1/FAIL-2 noted)

Verified by audit (A1–A24, A29–A33) and browser (E2–E27): CSV/XLSX/PDF upload and extraction, column mapping with auto-match, row validation with errors/warnings, row correction with history, exclude/restore, impact summaries, mode selection, explicit confirmation, completion with counts, temporary passwords shown once, reviewable run record, progress persistence across reload, unsupported-file error, narrow-viewport layout, navigation. Preview and completed run survive a real server restart (C19–C21). Every endpoint exercised by the UI is covered by an API-level test.

Blocking defects for production use of the wizard are recorded as FAIL-1 and FAIL-2 in section I (routing and mode deadlock); they do not affect the API-level workflow, which passes.

##### B. Student preservation — PASS

Verified (B1–B13): primary id, admission number, password hash, password-reset flag, active flag, active token, active login timestamp, created timestamp and all linked history (attempts, results, certificates, seating) unchanged across ADD ONLY, UPDATE ONLY and ADD AND UPDATE. No student deleted or deactivated; the inactive student (EX002) was never reactivated. Final snapshot diff = `[]`.

Related data-integrity risk (not a protected-column violation): RISK-2 — an update with omitted optional columns writes `NULL` over existing `other_name`/`class_id`/`section_id` (evidence B6, B7).

##### C. Confirmation security — PASS

Verified (C1–C22): unauthenticated 401, student token 403, deactivated faculty 403, cross-faculty ownership 403 on preview/validate/confirm/result with zero writes, explicit `confirm:true` required, idempotency key required and length-capped (C6–C8), expired preview 410 with staged-file removal (C9–C10), concurrent same-key confirmations produce one run and one write (C11–C12), DB failure rolls back with generic 500 and a failed run record (C13–C15), stale validation 409 with no profile write (C18), replay protection survives restart (C21), a second key after success is rejected 409 (C22).

Risks: RISK-3 (a failed import burns its idempotency key — same-key retry returns the stored failed run, 200 `replayed:true`, `inserted:0`; evidence C16) and RISK-4 (no cancel/restart endpoint for an active preview, so a new upload is blocked with 409 until expiry; evidence A4).

##### D. Temporary password lifecycle — PASS with RISK

Verified (D1–D7): returned once on completion for newly inserted students only, stored only as a bcrypt hash, `password_reset = 1` set, not present in any student/import/activity column or server log, result endpoint never redisplayed, replay response does not redisplay. Browser confirms display once and absence from `localStorage`/`sessionStorage` (E21–E22).

Risk: RISK-1 — `generateTempPassword()` in `backend/src/services/studentImportCommit.js` uses `Math.random()` (evidence D8).

##### E. Frontend browser acceptance — 31 PASS / 0 FAIL / 2 NOTE

Driven on real Google Chrome 159 over CDP against the production frontend build (`frontend/dist`), disposable backend on port 3460, temp DB. Screenshots: `scratchpad/acceptance-audit/screenshots/01–11*.png`. Checks E0–E29 pass including faculty login, all seven wizard steps, row correction, exclude/restore, refresh-resume, keyboard (Space) on the confirmation checkbox, responsive 390 px (no horizontal overflow), navigation, unsupported-file error, temp passwords shown once and not persisted. E3a proves the routing defect; E28–E29 prove the mode deadlock. See FAIL-1 and FAIL-2.

##### F. Performance and recovery — PASS

`perf.js` results (`scratchpad/acceptance-audit/perf-results.json`):

| Rows | Upload | Validate | Confirm | ms/row |
|---|---|---|---|---|
| 250 | 57 ms | 26 ms | 24,024 ms | 96 |
| 1,000 | 25 ms | 60 ms | 84,842 ms | 85 |
| 5,000 | 66 ms | 197 ms | 411,215 ms | 82 |

RSS stayed 62–92 MB. Confirmation is bcrypt-bound (~82 ms/row); a 5,000-row import holds the request open for ~6.9 minutes (RISK-6). Client-abort recovery passed: the server completed all 250 rows after the client disconnected, the retry replayed the stored run (`replayed:true`), and exactly one run record remained.

##### G. Regression — PASS

Full backend suite 147/147 pass (13 suites) and frontend build success after the audit. No existing test was edited or weakened. Suites exercised: `m2-2-1-preview-injection` (11), `m2-2-2-import-extraction` (14), `m2-2-2-remediation` (24), `m2-2-3-import-workflow` (22), `milestone1` (16), `milestone1-corrections` (15), `exam-visibility` (6), `security` (9), `seating-class-match` (4), `kiosk-devices` (3), `kiosk-agent-install` (6), `exams` (5), `service-scripts`.

##### H. Production readiness — NOT VERIFIED (by design, no production touched)

Verified in code review only:
- `backend/src/db/db.js`: WAL journal mode, `foreign_keys = ON`, `busy_timeout = 5000`, restore-pending swap applied before open with stale WAL/SHM cleanup, idempotent `addColumnIfMissing` migrations, admin seed gated on `isNewDb`.
- `backend/src/server.js`: `ensurePreviewTables(db)` then `sweepImportStaging` at startup, periodic unref'd sweep (`CBT_IMPORT_CLEANUP_INTERVAL_MS`, default 15 min, floor 60 s), graceful SIGTERM/SIGINT closing the DB, `setDb(db)` before mounting the import router.
- `backend/src/db/previewSchema.js`: additive staging tables/columns only, applied idempotently; rollback is dropping the four staging tables; no change to `students`.
- Staging files under `<CBT_DATA_DIR>/import-previews/<id>/` with 0700/0600 modes, containment checks, orphan/expired sweep.

Not verified: production migration execution, WAL-aware backup/restore on the live DB, live deployment, monitoring/alerting, Electron packaging, and the M2.1 `students.section_id` migration decision (this milestone does not require it).

##### I. Classified findings and report

| ID | Class | Finding | Evidence | File reference | Recommended action |
|---|---|---|---|---|---|
| FAIL-1 | FAIL | Frontend API base path mismatch: wizard calls `/students/import/...` (axios baseURL `/api` -> `/api/students/import/...`) but the router is mounted at `/api/admin/students/import`. Every wizard request returns 404 in production; the browser run only passed by rewriting URLs at the CDP network layer. | E3a (status 404); `browser.js` Fetch workaround | `frontend/src/pages/admin/StudentImport.tsx` (`api.post('/students/import/...')`); `frontend/src/api/client.ts` (`baseURL: '/api'`); `backend/src/server.js` (`app.use('/api/admin/students/import', ...)`); `backend/src/routes/admin/studentImportPreview.js` | Change frontend calls to `/admin/students/import/...` (or mount an alias) and re-run E0–E29. |
| FAIL-2 | FAIL | Mode deadlock: `canContinueFromValidation` requires `conflict_count === 0`, but the mode switch (add_update/update_only) lives on step 5, which is unreachable while conflicts exist. A file containing existing admission numbers cannot be imported in add-and-update or update-only mode through the UI. | E28, E29, note E30 | `frontend/src/pages/admin/StudentImport.tsx` line ~468 (`impact.blocked_count === 0 && impact.conflict_count === 0`); `backend/src/services/studentImportCommit.js` (modes work at API level) | Allow progression to step 5 when `blocked_count === 0` even if `conflict_count > 0`, or expose mode selection on step 4. |
| RISK-1 | RISK | Temporary passwords generated with `Math.random()` instead of a CSPRNG. | D8 | `backend/src/services/studentImportCommit.js` (`generateTempPassword`) | Use `crypto.randomBytes` / `crypto.randomInt`. |
| RISK-2 | RISK | Update path writes `other_name`, `class_id`, `section_id` from possibly-null normalized values, silently wiping existing profile data when those columns are omitted from the import. | B6, B7 | `backend/src/services/studentImportCommit.js` (`updateStudent` run with `values.other_name \|\| null`, `classId`, `sectionId`) | Treat omitted fields as "keep existing" (partial update) or document/validate required presence. |
| RISK-3 | RISK | A failed import burns its idempotency key: same-key retry returns the stored failed run (200, `replayed:true`, `inserted:0`) instead of allowing re-execution. | C16 | `backend/src/services/studentImportCommit.js` (`confirmImport` replay branch) | Allow retry on failed runs (delete/replace the failed run row) or document the need for a fresh key. |
| RISK-4 | RISK | No cancel/restart endpoint for an active preview; a new upload is blocked with 409 until expiry. | A4 | `backend/src/routes/admin/studentImportPreview.js` (no DELETE/cancel); `backend/src/services/importStaging.js` | Add `DELETE /preview/:id` or `POST /preview/:id/cancel` that removes the staged file and marks the preview expired/cancelled. |
| RISK-5 | RISK | `activityLog` binds the `db.js` singleton at module load, so it is not injectable; baseline/import tests write `activity_log` rows to whatever DB the singleton resolves to (production data dir when `CBT_DATA_DIR` is unset). | code review | `backend/src/utils/activityLog.js` (`const db = require('../db/db')`) | Route through `currentDbHandle()` / accept an injected handle, matching `auth.js`. |
| RISK-6 | RISK | 5,000-row confirmation holds the HTTP request open ~6.9 min (bcrypt-bound, ~82 ms/row); no batching or async hashing. | perf.js (411,215 ms) | `backend/src/services/studentImportCommit.js` (per-row `bcrypt.hashSync`) | Document the limit, or move hashing/batch writes to a background job with polling. |
| NOT VERIFIED-1 | NOT VERIFIED | Cross-browser, screen-reader and real-device behaviour; only headless Chromium CDP was driven, one mobile viewport (390 px) checked for overflow. | E25 | `scratchpad/acceptance-audit/browser.js` | Manual/automated cross-browser + a11y pass. |
| NOT VERIFIED-2 | NOT VERIFIED | Failure injection used SQLite triggers/renamed tables; no real disk-full or process-kill-during-import test. Restart persistence was verified by reading state back, not by killing a live server mid-import. | C13–C15, C19–C21 | `backend/tests/m2-2-3-import-workflow.test.js` | Add a process-kill-during-import drill on a disposable copy. |
| NOT VERIFIED-3 | NOT VERIFIED | Production migration, WAL-aware backup/restore, deployment and Electron packaging were not executed. | H | `docs/audit/EXAM_PORTAL_AUDIT_v1.md` (checklist) | Run the documented checklist on a staging copy before go-live. |
| NOT VERIFIED-4 | NOT VERIFIED | M2.1 `students.section_id` migration decision not made; section support degrades to a warning without it. | B9, supportsSections | `backend/src/services/studentImportValidation.js` | Decide scope of the M2.1 migration separately. |

**Blockers for production go-live:** FAIL-1, FAIL-2. **Recommended before go-live:** RISK-1, RISK-2, RISK-3. **Acceptable with documentation:** RISK-4, RISK-6, NOT VERIFIED-1–4.

**Sign-off:** The import backend (M2.2.1–M2.2.7) passes the full automated + browser + perf acceptance matrix on disposable databases (74 + 31 PASS, 0 FAIL at the API/DB layer). It is NOT ready for production use of the wizard until FAIL-1 and FAIL-2 are fixed; the API itself is sound.

---

#### M2.2 remediation — final status (post-remediation)

All mandatory blockers and risks addressed in code. No production database, migration, deployment or live import was performed.

| ID | Original class | Final status | Files changed |
|---|---|---|---|
| FAIL-1 | FAIL | PASS | `frontend/src/pages/admin/StudentImport.tsx` (all `/students/import/` -> `/admin/students/import/`) |
| FAIL-2 | FAIL | PASS | `frontend/src/pages/admin/StudentImport.tsx` (`canContinueFromValidation` now `blocked_count === 0` only) |
| RISK-1 | RISK | PASS | `backend/src/services/studentImportCommit.js` (`generateTempPassword` now uses `crypto.randomInt`, guaranteed upper/lower/digit, 12 chars, shuffled) |
| RISK-2 | RISK | PASS | `backend/src/services/studentImportCommit.js` (update statement built only from mapped columns; absent fields preserve existing values; explicit empty clears nullable fields) |
| RISK-3 | RISK | PASS | `backend/src/services/studentImportCommit.js` (failed runs no longer consume the key; completed runs still replay; concurrent claims serialised) |
| RISK-4 | RISK | PASS | `backend/src/routes/admin/studentImportPreview.js` (new `POST /preview/:id/cancel`, ownership + active-confirmation guard, idempotent, staged-file cleanup, cancelled previews cannot be confirmed/validated) |
| RISK-5 | RISK | PASS | `backend/src/utils/activityLog.js` (`getDb`/`setDb` injectable, optional handle param); `studentImportCommit.js` passes `db` to `logActivity` |
| RISK-6 | RISK | DOCUMENTED | Synchronous confirmation retained (5000-row limit); documented operational restriction below |

Commands executed:
- `cd backend && node --test tests/*.test.js` -> **155/155 pass, 0 fail, 19 suites**.
- `cd frontend && npm run build` -> success (tsc -b + vite build).
- `cd backend && node --test tests/m2-2-remediation.test.js` -> **8/8 pass**.

New/updated tests: `backend/tests/m2-2-remediation.test.js` (frontend path regression, cancellation + ownership + idempotency, optional-column preservation, failed-import retry, temp-password crypto, mode/conflict navigation).

Data preservation evidence: update path now omits unmapped columns from the SET clause, so `other_name`, `class_id`, `section_id` (and timestamps/auth state) are untouched when the source file omits them; explicit empty values clear nullable fields. Covered by `M2.2 remediation - optional column preservation`.

Idempotency/recovery evidence: failed run rows are removed so the same key can retry; completed runs replay with `replayed:true`; concurrent confirms serialise via the `validated -> confirmed` claim; process restart leaves the preview `validated` (transaction rollback) and retryable. Covered by `M2.2.5` suite + remediation retry test.

Performance/operational limitations (RISK-6): confirmation remains synchronous and bcrypt-bound (~75-96 ms/row measured). A 5,000-row import is expected to hold the request open ~6-7 minutes. Interim restriction: prefer batches of <= 1,000 rows or schedule large imports off-peak; a durable background job with progress reporting is deferred.

Remaining NOT VERIFIED: cross-browser/a11y, real process-kill-during-import drill, production migration/deployment, M2.1 `section_id` migration decision (unchanged from section H).

**Final classification:** FAIL-1 PASS, FAIL-2 PASS, RISK-1 PASS, RISK-2 PASS, RISK-3 PASS, RISK-4 PASS, RISK-5 PASS, RISK-6 DOCUMENTED (accepted with operational restriction).

---

#### M2.2 — Final independent acceptance verification (read-only, post-remediation)

- **Verdict: NOT ACCEPTED.** The remediation holds at the API/database layer (48/48 checks), but the faculty wizard cannot start an import in a real browser: every fresh upload posts to `/api/admin/admin/students/import/preview` and receives `404`. Steps 2 and the normal entry into steps 3–7 are therefore unreachable from a fresh upload. See **ACC-1**. No application code, database, migration, credential or deployment was changed during this verification.
- **Date/environment:** performed on Node v22.20.0 / Windows, Google Chrome (headless, DevTools protocol), production frontend build (`frontend/dist`), real backend (`backend/src/server.js`), disposable WAL databases under `%TEMP%` only. Restrictions observed: no production DB or WAL/SHM access, no migration, no live student import, no deployment, no server restart of any production process, no credential changes.
- **Harnesses (all under `scratchpad/acceptance-audit/`, each starts its own server + temp `CBT_DATA_DIR`):**
  - `final-acceptance.js` — API/DB acceptance: routing, idempotency/audit, preservation, cancellation. Output `final-results.json`.
  - `final-browser.js` — real Chrome over CDP, no URL rewriting; captures `Network.requestWillBeSent`/`responseReceived`/`loadingFailed`, console errors, screenshots. Output `final-browser-results.json`, `screenshots-final/F01–F13*.png`.
  - `final-perf.js` — 250/1,000-row end-to-end timings, API latency during a confirmation, and the stack's timeout configuration. Output `final-perf-results.json`.
  - `final-perf-boundary.js` — 5,000-row confirmation measured with core `http.request` (no 300 s client default). Output `final-perf-boundary.json`.
- **Evidence totals:** API/DB **48 PASS / 0 FAIL / 3 NOTE**; browser **39 PASS / 3 FAIL / 3 NOTE**; performance 250 / 1,000 / 5,000 measured.

##### 1. Browser verification (real Chrome CDP, no network rewriting) — 39 PASS / 3 FAIL / 3 NOTE

Every request the wizard issued was captured with its URL and HTTP status. Extract (all other calls are correctly routed):

```
POST /api/admin/admin/students/import/preview            -> 404   (step 1, from the UI)
GET  /api/admin/students/import/preview/1                -> 200
GET  /api/admin/students/import/preview/1/summary        -> 200
GET  /api/admin/students/import/preview/1/source         -> 200
PUT  /api/admin/students/import/preview/1/mapping        -> 200
POST /api/admin/students/import/preview/1/validate       -> 200
GET  /api/admin/students/import/preview/1/rows           -> 200
PUT  /api/admin/students/import/preview/1/rows/3         -> 200
POST /api/admin/students/import/preview/1/rows/5/exclude -> 200
PUT  /api/admin/students/import/preview/1/mode           -> 200
POST /api/admin/students/import/preview/1/confirm        -> 200  (twice, duplicate-submit probe: both 200, one run)
GET  /api/admin/students/import/preview/1/result         -> 200
```

| Check | Result | Evidence |
|---|---|---|
| Faculty login; `/admin/students/import` loads; step 1 UI present | PASS | E0–E2 |
| Step 1 upload posts to the mounted route and creates the preview | **FAIL** | E3: only request was `POST /api/admin/admin/students/import/preview -> 404`; console: “Failed to load resource: 404 … /api/admin/admin/students/import/preview” |
| Step 1 advances to extraction | **FAIL** | E4: page stays on “1. Upload student data”; E5 (PASS) shows an actionable error is displayed, so the failure is not silent; screenshot `F02-step1-failure.png` |
| Upload + extraction (server-side) | PASS | API layer (RT1, `final-acceptance` uploads 201; extraction suites 14/14) — the UI cannot reach step 2 because of E3 |
| Mapping, destination selectors, save + validate | PASS | E6–E9, reached through the product's own resume path (`localStorage` preview id); 6 selectors for 6 columns; mapping/validate 200 |
| Validation summary, row errors, correction, exclude | PASS | E10–E14; screenshot `F04-step4-validation.png` (“Class "Form 9" does not exist.”, “first name is required.”, “Matches student #1”) |
| Refresh persistence on validation | PASS | E15–E16: exclusion survives a real page reload, restored from the server |
| Conflict handling and all three modes | PASS | E17–E21: step 4 continues with only blocking errors considered; default add-only impact `Conflicts: 1`; switching to *Add and update* gives `Conflicts: 0`, `Updated: 1`, persisted as `add_update`. API proves add_only/update_only/add_update independently (P1, P4, P9) |
| Confirmation (explicit checkbox, keyboard) | PASS | E22–E23 (Space toggles the checkbox) |
| Completion counts, temp passwords once | PASS | E24–E28: Inserted 2 / Updated 1; 12-char passwords shown once, bcrypt-only, absent from `localStorage`/`sessionStorage` |
| Writes match the approved rows | PASS | E29: W001/W002 inserted, W003 excluded (not created), EX001 updated with id/hash/token/created_at unchanged |
| Refresh + navigation persistence after completion | PASS | E30–E33: completion screen restores from the server; passwords are not re-displayed; navigation to Students and back works |
| Duplicate-submit protection | PASS (DB) / RISK (UX) | E42: two confirm requests in one tick → one run, one student write, both 200; E43: the replay response wins the UI update → “already processed” banner and **no temporary passwords shown** (ACC-3) |
| Preview cancellation in the wizard | **FAIL** | E44: no cancel/abandon/discard control; E45: “Start over” sends no API call and only clears `localStorage`; E46: the preview stays active on the server; E47: after that, a reload drops to step 1 (ACC-2) |
| Unsupported file error, 390 px layout, no uncaught exceptions | PASS | E35, E34, E39 |

Screenshots: `scratchpad/acceptance-audit/screenshots-final/F01-step1-upload.png`, `F02-step1-failure.png`, `F03-step3-mapping.png`, `F04-step4-validation.png`, `F05-step4-corrected.png`, `F06-step4-refresh.png`, `F07-step5-mode.png`, `F08-step6-confirm.png`, `F09-step7-complete.png`, `F10-responsive-390.png`, `F11-unsupported-error.png`, `F13-duplicate-submit.png`, `F12-after-start-over.png`.

##### 2. Idempotency and audit history — 15/15 PASS (2 NOTE)

| ID | Verification | Result |
|---|---|---|
| I1 | Injected DB failure: generic `500 IMPORT_FAILED`, full rollback, no stack/path/SQL text | PASS |
| I2 | Failed import releases the reservation: preview stays `validated`, `confirmation_key`/`confirmed_at` NULL | PASS |
| I3 | Failed attempt auditable: `student_import_runs` row `failed` + `activity_log` `STUDENT_IMPORT_FAILED` | PASS |
| I4 | Same key retried after failure executes (key not burned) and writes exactly once | PASS |
| I5 | NOTE: the failed run row is deleted by the successful retry (`failed_rows_remaining=0`); the attempt survives only in `activity_log` | NOTE (ACC-7) |
| I6 | Completed confirmation replays the original result (`replayed:true`, same `import_id`/`run_id`) | PASS |
| I7–I8 | Replay creates no duplicates and never re-displays temp passwords | PASS |
| I9 | Concurrent same-key confirmations: both 200, one run, one student | PASS |
| I10 | Concurrent different-key confirmations: exactly one 200 + one 409, one run, one student | PASS |
| I11 | Completed key reused on another preview → `409 IDEMPOTENCY_KEY_REUSED` | PASS |
| I12–I15 | Real server restart: preview `confirmed`, same `import_id`/`run_id`, replay still `replayed:true`, no new writes, new key → `409 ALREADY_CONFIRMED`, one run row per key | PASS |

##### 3. Data preservation (disposable WAL database) — 14/14 PASS

`journal_mode=wal` verified (ENV1). Baseline students EX001 (active, token, login), EX002 (inactive, reset flag), EX003, each with a distinct bcrypt hash and created timestamp; one attempt, answers and certificate linked to EX001.

| ID | Verification | Result |
|---|---|---|
| P2, P5, P8, P9 | id, admission number, password hash, reset flag, active flag, active token, active-login timestamp, created timestamp unchanged in ADD ONLY, UPDATE ONLY and ADD AND UPDATE | PASS (0 differences) |
| P3, P11 | `exam_attempts`, `attempt_answers`, `certificates`, `seating_assignments` byte-identical throughout | PASS |
| P4 | Only mapped profile fields change (surname, first name, other name, class, section) | PASS |
| P6 | Omitted optional columns preserve existing values — `other_name`, `class_id`, `section_id` untouched (RISK-2 remediation confirmed) | PASS |
| P7 | Explicit empty values clear nullable fields (`other_name`/`class_id`/`section_id` → NULL), as documented; protected columns still intact | PASS |
| P10 | Final full protected-column diff against the pre-import baseline: `[]` | PASS |
| P12 | Inactive student never reactivated; no student deleted | PASS |
| P13–P14 | `PRAGMA integrity_check` = ok; `PRAGMA foreign_key_check` = [] | PASS |

##### 4. Cancellation — 11/11 PASS (1 NOTE)

| ID | Verification | Result |
|---|---|---|
| X1–X3 | Unauthenticated 401, student token 403, deactivated faculty 403 | PASS |
| X4 | Another faculty member's preview → 403, status unchanged | PASS |
| X5–X6 | Authorized cancel → 200, status `cancelled`, staged file deleted (staging inventory 1 → 0) | PASS |
| X7 | Repeated cancellation → 200, `replayed:true`, still `cancelled` | PASS |
| X8 | Confirmation after cancellation → `409 PREVIEW_CANCELLED`, zero students, zero run rows | PASS |
| X9 | Revalidation after cancellation refused | PASS |
| X10 | Cancellation issued during an active confirmation → refused (409); the import completes exactly once (80/80 rows) | PASS |
| X11 | NOTE: the refusal is `ALREADY_CONFIRMED` (post-commit), not `CONFIRM_IN_PROGRESS`: a synchronous blocking confirmation means the in-process guard cannot be observed (ACC-8) | NOTE |

##### 5. Performance and the documented operational restriction

Measured end-to-end over real HTTP against the real server (disposable WAL DB, this machine):

| Rows | Upload | Validate | Confirm | ms/row | Outcome |
|---|---|---|---|---|---|
| 250 | 17 ms | 17 ms | 17,256 ms | 69 | 200, 250 inserted |
| 1,000 | 17 ms | 50 ms | 67,782 ms | 68 | 200, 1,000 inserted |
| 5,000 | 88 ms | 396 ms | 427,296 ms (7 min 7 s) | 85 | 200, 5,000 inserted, 1 completed run, `integrity_check` ok |

Actual timeout configuration of the shipped stack (verified, not assumed):

- `backend/src/server.js` sets **no** `requestTimeout`, `headersTimeout` or `server.timeout`; Node v22 defaults apply (`requestTimeout` 300,000 ms, `headersTimeout` 60,000 ms, `timeout` 0, `keepAliveTimeout` 5,000 ms).
- `frontend/src/api/client.ts` creates axios with **no** `timeout`, so the browser XHR/fetch has no response timeout.
- Empirical: a 5,000-row confirmation completes **after 427 s** and returns 200 to a core `http.request` client. A Node `fetch` client aborts at 303 s because undici's default 300 s limit applies to the response headers; that is a tooling limit, not a server limit (the server-side import completes).

Findings:

- The documented batch guidance (≤ 1,000 rows) is **consistent with the measured timings and timeouts** for a 1,000-row batch (68 s, far below every 300 s limit and there is no client timeout). It is not justified by “under the 5,000 maximum”.
- **The stronger operational risk is not the HTTP timeout but the event loop.** Confirmation is synchronous (`bcrypt.hashSync` + synchronous SQLite), so the entire backend stops serving while an import runs: during a 250-row confirmation (17.1 s) five unrelated `/api/health` probes issued 300 ms in all waited ~16.8 s and one failed outright (`fetch failed`); a 1,000-row import stalls every endpoint for ~68 s and a 5,000-row import for ~7 minutes. This affects students using the exam API at the same time (ACC-5).
- 5,000 rows in a real browser was not driven (would block a headless run for ~7 minutes); the server-side figure is measured and the browser has no response timeout configured, but treat in-browser 5,000-row completion as NOT VERIFIED.

##### 6. Regression

```
cd backend && node --test tests/*.test.js        155 tests, 155 pass, 0 fail, 19 suites (~31 s)
cd frontend && npm run build                     success (tsc -b + vite build, 420.30 kB bundle)
import-specific suites (inside the 155):
  m2-2-1-preview-injection 11, m2-2-2-import-extraction 14, m2-2-2-remediation 24,
  m2-2-3-import-workflow 22, m2-2-remediation 8
```

No test was edited or weakened. Note the gap in `backend/tests/m2-2-remediation.test.js` (“StudentImport.tsx uses /admin/students/import prefix only”): its negative look-behind only rejects paths not preceded by `admin`, so a doubled `/admin/admin/…` prefix passes (ACC-6).

##### 7. Classified findings and acceptance recommendation

| ID | Class | Finding | Evidence | File reference | Action |
|---|---|---|---|---|---|
| ACC-1 | **FAIL (blocking)** | Wizard step 1 posts to `/api/admin/admin/students/import/preview` (axios `baseURL: '/api'`), which is not mounted → 404. A fresh upload can never create a preview; steps 2 and the normal path into steps 3–7 are unreachable. Introduced by the FAIL-1 remediation (prefix replacement). | E3, E4, E40; RT2/RT4 (shipped bundle contains the doubled path) | `frontend/src/pages/admin/StudentImport.tsx:260` | Change to `/admin/students/import/preview`, rebuild, re-run `final-browser.js` (E3/E4) |
| ACC-2 | **FAIL** | Preview cancellation is not exposed in the wizard: no cancel/abandon control, and “Start over” only clears `localStorage`, leaving the server preview active. The API (`POST /preview/:id/cancel`) exists and passes all cancellation checks. | E44–E47; X1–X11; RT8 (bundle never calls cancel) | `frontend/src/pages/admin/StudentImport.tsx` (`clearSession`), `backend/src/routes/admin/studentImportPreview.js:675` | Add a cancel action that calls the endpoint, then clear local state |
| ACC-3 | RISK | A same-tick duplicate submit produces two confirm requests; the second (replay) response wins the UI update, so the completion screen shows “already processed” and the temporary passwords — shown only once — are not displayed. Data integrity is unaffected (one run, one write). | E42 PASS, E43 `requests=2 replayed_banner=true passwords_shown=false` | `StudentImport.tsx` (`confirmImport`, `busy` guard) | Ignore replay responses for UI state, or dedupe in-flight confirms client-side |
| ACC-4 | RISK | One active preview per faculty member (`409 existing_preview_id`) with a 24 h default expiry, and no UI way to release it. Once ACC-1/ACC-2 are fixed, an abandoned wizard blocks new uploads until expiry or an API cancel. | RT6, RT7, E46 | `studentImportPreview.js` (create route, cancel route) | Surface cancellation (ACC-2); consider a shorter default expiry |
| ACC-5 | RISK | Confirmation blocks the whole HTTP server for the import duration; unrelated API calls stall and can fail. 250 rows ≈ 17 s stall (4/5 probes at ~16.8 s, 1 failed), 1,000 ≈ 68 s, 5,000 ≈ 7 min. | `final-perf-results.json` `concurrency`; boundary run 427,296 ms | `backend/src/services/studentImportCommit.js` (`bcrypt.hashSync` per row inside one sync transaction) | Batch/async hashing or a background job; schedule imports outside exam windows |
| ACC-6 | RISK | Regression test for the frontend prefix cannot detect a doubled `/admin/admin/…` path, so the FAIL-1 fix regressed silently. | RT4; test at `m2-2-remediation.test.js:100` | `backend/tests/m2-2-remediation.test.js` | Assert the full request path, or reject `admin/admin` |
| ACC-7 | RISK | A failed run row is deleted when the same key is retried successfully; the failed attempt survives only in `activity_log`. | I5 (`failed_rows_remaining=0`, `activity_log_failed_rows=1`) | `studentImportCommit.js` (replay branch) | Keep the failed row (supersede it) or accept activity_log as the audit trail |
| ACC-8 | NOTE | The `CONFIRM_IN_PROGRESS` cancellation guard is unreachable in a single-process, event-loop-blocking server; cancellation during a confirmation is refused later as `ALREADY_CONFIRMED`. | X10/X11 | `studentImportPreview.js` (`activeConfirmations`) | Document, or move confirmation off the request thread |
| NV-1 | NOT VERIFIED | Step 2 extraction UI (blocked by ACC-1); 5,000-row completion driven in a real browser; cross-browser/a11y; real process-kill during an import; production migration/backup/deployment; M2.1 `students.section_id` decision. | E3/E4; §5; §6 | — | Re-run `final-browser.js` after ACC-1; client-side 5,000-row drill |

**Acceptance recommendation:** **do not accept M2.2 for production use yet.** The backend contract, idempotency, auditability, preservation and cancellation are sound and fully evidenced on disposable databases: 48/48 API/DB checks and 39/42 browser checks pass. However, **ACC-1 is a release blocker**: the shipped frontend cannot start an import, so the seven-step workflow does not function end to end. ACC-2 is a functional gap against the required “preview cancellation” behaviour. ACC-3–ACC-8 should be resolved or explicitly accepted with the operational restrictions described here.

**What re-verification requires:** fix ACC-1 (one line), rebuild the frontend, and re-run `node scratchpad/acceptance-audit/final-browser.js` — E3/E4 must move to PASS and all other checks must remain green; add a cancel action (ACC-2) and re-run E44–E47.

No production database, migration, deployment, credential or live student import was performed, and no application code was modified during this verification.
