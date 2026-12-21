# CBT Examination System — Milestone 12A: Remove Adaptive Difficulty and Restore Fixed Examination Flow

## Summary

All adaptive examination difficulty functionality added in Milestone 12 has been removed. The examination system is restored to its original fixed-question workflow. No existing data was deleted.

## Database Changes

### Schema (`backend/src/db/schema.sql`)

Removed from `exams`:
- `adaptive_difficulty`
- `initial_difficulty`
- `step_up_threshold`
- `step_down_threshold`

Removed from `exam_attempts`:
- `adaptive_state`
- `adaptive_enabled`

### Safe Migration (`backend/src/db/db.js`)

Existing databases are migrated at startup using `ALTER TABLE ... DROP COLUMN` (supported by SQLite 3.49.2). A `dropColumnIfPresent` helper checks `PRAGMA table_info` before dropping, so the migration is idempotent and safe for databases that never had the columns. No tables were recreated and no records were deleted.

Verified resulting columns:
- `exams`: id, title, subject_id, class_id, session_id, scheduled_date, scheduled_time, duration_minutes, num_questions, pass_mark_percent, shuffle_questions, shuffle_options, instructions, is_published, published_at, created_at, updated_at, results_visibility, results_published, results_published_at, is_released, released_at
- `exam_attempts`: id, exam_id, student_id, question_order, option_order, started_at, expires_at, submitted_at, status, score, total_questions, correct_count, wrong_count, skipped_count, percentage, passed, tab_switch_count, last_seen_at

## Backend Changes

- Removed `POST /api/exam-session/attempt/:attemptId/next`.
- Removed adaptive pool grouping, difficulty transitions, fallback selection, and adaptive state management.
- Restored original fixed exam question loading in `POST /api/exam-session/:examId/start`.
- Removed adaptive fields from exam create/update APIs and validation.
- `buildAttemptPayload` restored to original implementation (no adaptive flag).
- Server-side answer validation preserved; `correct_option` and `difficulty` remain hidden from student responses.

## Admin Frontend Changes

- Removed adaptive difficulty toggle, initial difficulty selector, step-up/step-down threshold inputs, and Adaptive badge from `frontend/src/pages/admin/Exams.tsx`.
- Restored original exam creation/editing form.

## Student Frontend Changes

- Removed dynamic adaptive question fetching and adaptive pool-exhaustion handling from `frontend/src/pages/student/ExamTaking.tsx`.
- Restored original fixed-question navigation flow (Next/Skip/Previous/palette).

## Types and Cleanup

- Removed adaptive-only fields from `frontend/src/types/index.ts` (`Exam.adaptive_difficulty`, `initial_difficulty`, `step_up_threshold`, `step_down_threshold`, `AttemptSession.adaptive`).
- Removed adaptive helper functions from `backend/src/routes/examSession.js`.
- Normal question `difficulty` field and teacher difficulty filtering remain intact.

## Regression Verification

Tests performed:
1. New exam creation works (verified via API).
2. Existing exams remain accessible (schema migration preserved records).
3. All exam questions load through normal workflow (5 questions returned on start).
4. Students cannot receive correct answers or answer keys (payload checked for absence of `difficulty` and `correct_option`).
5. Answer saving and navigation work (autosave + Next/Previous verified).
6. Resume after refresh works (resume returned same 5 questions).
7. Manual submission works (submission returned score/percentage/passed).
8. Automatic submission logic unchanged (`finalizeAttempt` / expired attempt finalization preserved).
9. Result calculation and publication unchanged.
10. Certificate generation unchanged (no code touched).
11. Existing database records preserved (migration only dropped columns).
12. No adaptive endpoint or UI references remain (source grep clean except migration references).

Additional checks:
- `POST /api/exam-session/attempt/:id/next` now returns 404.
- Backend syntax checks passed.
- Admin frontend build passed.
- Student frontend build passed.

## Build Results

| Check | Status |
|-------|--------|
| Backend syntax (`node --check`) | PASS |
| Admin frontend build (`npm run build`) | PASS |
| Student frontend build (`npm run build:student`) | PASS |

## Remaining Limitations

- No automated test suite exists in the repository; regression verification was performed via API scripts and builds.
- Historical Milestone 12 audit document remains for reference but contains no active code.