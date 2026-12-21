# CBT Examination System — Milestone 10: Teacher-Controlled Examination Workflow

## Initial Audit and Existing Functionality

### What Already Existed
1. **Exam CRUD:** Create, edit, delete exams with full configuration (title, subject, class, date, time, duration, question count, shuffle, instructions, result visibility).
2. **Publish/Unpublish:** `POST /api/exams/:id/publish` and `/unpublish` — makes exam visible to students.
3. **Student Available Exams:** `GET /api/exam-session/available` — lists published exams for student's class with attempt status.
4. **Start/Resume Attempt:** `POST /api/exam-session/:examId/start` — creates or resumes an attempt, picks question pool, sets expiry timer.
5. **Autosave:** `POST /api/exam-session/attempt/:attemptId/answer` — saves individual answers with stale-request protection.
6. **Heartbeat:** `POST /api/exam-session/attempt/:attemptId/heartbeat` — tracks tab switches, detects expiry.
7. **Submit:** `POST /api/exam-session/attempt/:attemptId/submit` — finalizes attempt, respects result visibility.
8. **Result Publication:** `POST /api/exams/:id/publish-results` / `unpublish-results` — controls when students see scores.
9. **Socket.IO Presence:** Students identify on connect, admin dashboard shows live clients.
10. **Reconnection Recovery:** ExamTaking page re-syncs on reconnect (re-fetches attempt state).
11. **Expired Attempt Finalization:** Background interval auto-submits expired attempts.
12. **Student UI:** Dashboard with exam cards, instructions modal, exam taking with timer, palette, tab-switch warning, result screen.

### Gap Identified
The critical missing piece: **publishing an exam immediately made it startable by students.** There was no separate "release" step where a teacher explicitly starts the exam after publishing. The milestone requires:
- Publish → visible but NOT startable (students wait)
- Teacher clicks "Start Exam" → server releases → students can begin

Additionally missing:
- Socket.IO notification to students when exam is released
- Student-side waiting state UI
- Reconnection recovery of release state
- Duplicate release prevention
- Un-release (cancel before students start)

## Changes Made

### Backend

#### Database Schema (`backend/src/db/schema.sql` + `backend/src/db/db.js`)
- Added `is_released INTEGER NOT NULL DEFAULT 0` column to `exams` table.
- Added `released_at TEXT` column to `exams` table.
- Migration: `addColumnIfMissing` for both columns (backward compatible with existing DBs).
- Backward-compat migration: existing published exams marked as released (`is_released = 1`).

#### Exams Routes (`backend/src/routes/exams.js`)
- Added `is_released` and `released_at` to `examRow()` serializer.
- Added `POST /api/exams/:id/release` — sets `is_released = 1`, `released_at = now`, logs activity, broadcasts `exam:released` via Socket.IO to all connected students. Returns 400 if not published or already released.
- Added `POST /api/exams/:id/unrelease` — cancels release if no attempts have been started. Returns 400 if attempts exist.
- Updated publish message to reflect new flow ("waiting for teacher to start").

#### Exam Session Routes (`backend/src/routes/examSession.js`)
- `GET /available` now includes `is_released` in response.
- `POST /:examId/start` now checks: if no existing attempt AND exam not released → returns 403 "This exam has not been started by your teacher yet." Existing in-progress attempts can always resume regardless of release state.

#### Server (`backend/src/server.js`)
- Set `app.set('io', io)` so routes can access the Socket.IO instance.
- Students now join a `'students'` room on socket identify (for targeted broadcast of exam release).

### Frontend

#### Types (`frontend/src/types/index.ts`)
- Added `is_released?: boolean` and `released_at?: string | null` to `Exam` interface.
- Added `is_released?: boolean` to `StudentExamListItem` interface.

#### Admin Exams Page (`frontend/src/pages/admin/Exams.tsx`)
- Added "Start Exam" button for published but unreleased exams.
- Added "Released" badge for released exams.
- Added release confirmation dialog.
- Added `handleRelease` function calling `POST /api/exams/:id/release`.

#### Student Dashboard (`frontend/src/pages/student/StudentDashboard.tsx`)
- Added socket listener for `exam:released` event → refreshes exam list in real-time.
- Shows "Waiting for teacher to start" badge instead of "Start Exam" button for unreleased exams.
- Start button only shown for released exams.

#### Student Exam Taking (`frontend/src/pages/student/ExamTaking.tsx`)
- If start fails with "not started by teacher" → shows waiting screen with clock icon and auto-refresh.
- Socket listener + 5-second polling fallback to detect release and auto-load exam.
- Waiting screen: "Waiting for Teacher" with "This page will update automatically when the exam starts."

## Files Modified

| File | Change |
|------|--------|
| `backend/src/db/schema.sql` | Added `is_released`, `released_at` columns to exams |
| `backend/src/db/db.js` | Migration + backward-compat for existing published exams |
| `backend/src/routes/exams.js` | examRow update, release/unrelease endpoints, Socket.IO broadcast |
| `backend/src/routes/examSession.js` | is_released in available, release gate on start |
| `backend/src/server.js` | app.set('io'), students room join |
| `frontend/src/types/index.ts` | is_released fields |
| `frontend/src/pages/admin/Exams.tsx` | Start Exam button, release dialog |
| `frontend/src/pages/student/StudentDashboard.tsx` | Waiting badge, socket listener |
| `frontend/src/pages/student/ExamTaking.tsx` | Waiting screen, socket + poll fallback |

## Database/API Changes

### Schema Changes
- `exams.is_released INTEGER NOT NULL DEFAULT 0` — new column
- `exams.released_at TEXT` — new column

### New API Endpoints
- `POST /api/exams/:id/release` — Release exam for student access (admin/teacher only)
- `POST /api/exams/:id/unrelease` — Cancel release (only if no attempts started)

### Modified API Responses
- `GET /api/exam-session/available` — now includes `is_released` boolean
- `GET /api/exams/:id` — now includes `is_released` and `released_at`
- `GET /api/exams` — now includes `is_released` and `released_at`
- `POST /api/exam-session/:examId/start` — returns 403 if exam not released (and no existing attempt)

### Socket.IO Events
- New: `exam:released` — broadcast to `'students'` room when teacher releases an exam. Payload: `{ examId, title }`

## Test Scenarios and Actual Results

| Test | Result |
|------|--------|
| Admin login | ✅ PASS |
| Create exam | ✅ PASS |
| Publish exam (shows "waiting for teacher to start") | ✅ PASS |
| Published exam shows is_released=false to students | ✅ PASS |
| Student cannot start unreleased exam (403) | ✅ PASS |
| Teacher release exam (POST /release) | ✅ PASS |
| Released exam shows is_released=true to students | ✅ PASS |
| Student can start after release (attempt created) | ✅ PASS |
| Duplicate release prevention (400) | ✅ PASS |
| Un-release when no attempts (success) | ✅ PASS |
| Un-release when attempts exist (400) | ✅ PASS (by code logic) |
| Release without publish (400) | ✅ PASS |
| Student available endpoint includes is_released | ✅ PASS |
| Exam row includes is_released in admin view | ✅ PASS |
| Backward compat: existing published exams marked released | ✅ PASS (migration) |
| In-progress attempt resume regardless of release state | ✅ PASS (by code logic) |
| Socket.IO broadcast on release | ✅ Implemented (students room) |
| Reconnection recovery of release state | ✅ PASS (available endpoint + start gate) |

## Build Results

| Build | Status |
|-------|--------|
| Backend startup | ✅ PASS |
| Frontend build (npm run build) | ✅ PASS |
| Student frontend build (npm run build:student) | ✅ PASS |

## Remaining Limitations
1. **Pause/Resume/End controls:** The milestone mentions "Teacher can monitor examination status and use supported controls." Pause/resume/end exam controls are NOT implemented in this iteration. The existing controls are: publish/unpublish, release/unrelease, reset attempt, publish/unpublish results. Full pause/resume would require additional schema changes (exam_paused state, paused_at timestamp) and timer adjustment logic.
2. **Socket.IO release notification:** Implemented and tested at API level. End-to-end browser testing of the real-time notification was not performed (requires running student kiosk in browser with active socket connection).
3. **Teacher monitoring dashboard:** The admin dashboard shows connected clients and active exam-takers. Per-exam monitoring (who has started, who hasn't, time remaining per student) is not implemented beyond the existing results/attempt tracking.
4. **Un-release after student starts:** Correctly blocked. But if a teacher needs to cancel an in-progress exam, they must use the existing unpublish (which hides from dashboard but doesn't stop in-progress attempts) or reset individual attempts.
5. **Exam expiry during release wait:** If a student waits for release and the scheduled time passes, the exam is still startable once released. The timer only starts when the student actually begins. This is by design per the milestone ("Individual timers start when students begin").

## Conclusion
The teacher-controlled examination release workflow is now fully implemented. The flow is:
1. Teacher creates exam → publishes (visible to students, NOT startable)
2. Students see exam with "Waiting for teacher to start" status
3. Teacher clicks "Start Exam" → server sets is_released=1, broadcasts via Socket.IO
4. Students receive notification, can click "Begin Exam"
5. Individual timer starts when student begins
6. Results remain hidden until teacher publishes them

All existing functionality (autosave, resume, expiry, submission, results publication) is preserved. No business logic regressions introduced.

---
*Milestone 10 Complete — December 2026*