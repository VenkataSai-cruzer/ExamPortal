# CBT Examination System — Milestone 12: Adaptive Examination Difficulty — Initial Audit

## 1. Existing Implementation Findings

### 1.1 Question Schema and Difficulty Field

**File:** `backend/src/db/schema.sql` (lines 80-90)

The `questions` table already includes a `difficulty` column:

```sql
difficulty TEXT DEFAULT 'medium' CHECK (difficulty IN ('easy','medium','hard'))
```

- **Supported values:** `easy`, `medium`, `hard` (CHECK constraint enforced at DB level).
- **Default:** `medium`.
- **Indexed?** No dedicated index on `difficulty`. Only indexes on `subject_id` and `class_id`.

**Findings:**
- ✅ Easy, Medium, and Hard are already supported at the schema level.
- Difficulty is stored per question and is editable via the question bank CRUD (`PUT /api/questions/:id`).
- Generation endpoints (Cloze and OpenAI) accept a `difficulty` parameter and persist it.
- CSV/Excel import maps a `difficulty` column (optional, defaults to `medium`).
- **No exam-level difficulty configuration exists.** The difficulty field is question-level only.

### 1.2 Exam Creation and Configuration

**File:** `backend/src/routes/exams.js`

Exams are configured with:
- `num_questions` (how many questions per attempt)
- `shuffle_questions` (randomize order)
- `shuffle_options` (randomize answer options)
- `pass_mark_percent`
- `duration_minutes`
- `subject_id`, `class_id`

**There is NO difficulty-related field on the `exams` table.** Exams do not specify:
- Initial difficulty
- Adaptive difficulty toggle
- Difficulty progression rules
- Difficulty distribution (e.g., 7 easy + 7 medium + 6 hard)

### 1.3 Question Selection and Randomization

**File:** `backend/src/routes/examSession.js` (`POST /:examId/start`)

Current flow:
1. Load all `question_id`s from `exam_questions` (the exam's pool).
2. If `shuffle_questions`, Fisher-Yates shuffle the pool, then `.slice(0, num_questions)`.
3. If not shuffled, take first `num_questions` in insertion order.
4. Persist `question_order` as JSON array in `exam_attempts`.
5. Create `attempt_answers` rows for each selected question.

**Key observations:**
- Selection is **single-pass, fixed at attempt start**. All questions are selected before the student begins.
- Randomization is **static** — no dynamic question selection during the exam.
- The pool is pre-defined by the teacher (via `exam_questions` table).
- There is no concept of "next question" being chosen based on performance.

### 1.4 Question Pool Handling

**File:** `backend/src/routes/exams.js` (`POST /`)

At exam creation:
- Teacher can pass explicit `question_ids`.
- If not provided, auto-picks ALL questions matching `subject_id` (and `class_id` if set) from the question bank.
- Pool size must be ≥ `num_questions` (validated at publish time).

**Findings:**
- The pool includes questions of all difficulties (no filtering).
- Pool is static — cannot change mid-exam.
- No per-difficulty quotas or minimum counts.

### 1.5 Student Answer Submission and Scoring

**File:** `backend/src/routes/examSession.js` (`POST /attempt/:attemptId/answer`, `POST /attempt/:attemptId/submit`)

- Answers are autosaved individually as the student progresses.
- `finalizeAttempt` (in `backend/src/utils/finalizeAttempt.js`) computes score at submission:
  - Counts correct/wrong/skipped from `attempt_answers`.
  - Percentage = (correct / total) × 100.
  - Pass/fail based on `exam.pass_mark_percent`.
- Scoring is **post-hoc** — no real-time score tracking during the exam.

### 1.6 Attempt and Answer Persistence

**Tables:** `exam_attempts`, `attempt_answers`

- `exam_attempts.question_order` stores the full question list as JSON.
- `exam_attempts.option_order` stores option shuffle mapping.
- `attempt_answers` tracks per-question selected option, skip, flag, timestamps.
- UNIQUE constraint on `(exam_id, student_id)` — one attempt per student per exam.
- Resume supported: re-starting loads existing attempt with same question order.

### 1.7 Timer, Autosave, Resume, Submission

- Timer: `expires_at` = `started_at` + `duration_minutes`. Client-side countdown with server heartbeat sync.
- Autosave: per-answer POST with `client_updated_at` staleness guard.
- Resume: `POST /start` returns existing in-progress attempt with same questions.
- Offline resilience: localStorage pending answers, retry on reconnect, sync on resume.
- Auto-submit on timeout via `finalizeAttempt(id, true)`.

### 1.8 Security: Difficulty Without Exposing Answers

**File:** `backend/src/routes/examSession.js` (`buildAttemptPayload`)

The payload sent to students includes:
- `id`, `question_text`, `options` (shuffled), `selected_option`, `is_flagged`
- **Does NOT include:** `correct_option`, `difficulty`, `image_path` (except question_text)

Wait — let me check if difficulty is included... Looking at `buildAttemptPayload`, it maps question fields but does NOT include `difficulty`. Good.

However, the `questions` table's `difficulty` column is readable by admin only. The student-facing API never exposes difficulty. This is good for security.

**Finding:** Difficulty can be changed on the backend without student exposure, since:
- `buildAttemptPayload` does not include `difficulty` in the response.
- Students never see question difficulty during the exam.

## 2. Gaps

### 2.1 No Adaptive Configuration on Exams

The `exams` table has no columns for:
- `adaptive_difficulty` (boolean toggle)
- `initial_difficulty` (easy/medium/hard)
- `difficulty_step_up_rule` (e.g., "2 consecutive correct → step up")
- `difficulty_step_down_rule` (e.g., "1 wrong → step down")
- `difficulty_bounds` (min/max allowed)

### 2.2 No Dynamic Question Selection

Current selection is fixed at attempt start. Adaptive requires:
- Selecting questions **one at a time** (or in batches) based on performance.
- Maintaining a pool of unused questions per difficulty level.
- Potentially selecting questions not in the original `exam_questions` pool (or pre-categorizing the pool).

### 2.3 No Per-Student Difficulty State

`exam_attempts` has no field to track:
- Current difficulty level
- Consecutive correct/wrong counts
- Difficulty history
- Performance metrics used for adaptation

### 2.4 No Real-Time Score Tracking

Scoring happens at submission. Adaptive needs:
- Immediate correctness feedback after each answer (or after a batch).
- The backend must know which answer is correct to determine next difficulty.

### 2.5 Frontend Has No Adaptive UI

- `ExamTaking.tsx` renders a fixed question list (`session.questions`).
- No concept of "next question" being dynamically fetched.
- Navigation is by index into a pre-loaded array.

### 2.6 Reconnect/Resume Assumes Fixed Question Order

- Resume loads `question_order` from DB.
- If adaptive questions are added dynamically, the `question_order` array must be appendable.
- Current `attempt_answers` creation assumes all questions exist at attempt start.

## 3. Proposed Adaptive Algorithm

### 3.1 Overview

**Goal:** When adaptive difficulty is enabled for an exam, the difficulty of each subsequent question is determined by the student's recent performance, following deterministic rules.

**Core principle:** The question set is NOT fully pre-selected. Instead, questions are drawn from the exam's pool in real-time as the student progresses, one at a time, based on a difficulty state machine.

### 3.2 Difficulty State Machine

```
States: easy, medium, hard

Transition rules (configurable per exam):
- Step UP: After N consecutive correct answers at current difficulty → move to next higher difficulty.
- Step DOWN: After M consecutive wrong answers at current difficulty → move to next lower difficulty.
- Stay: Otherwise, remain at current difficulty.

Bounds: Cannot exceed 'hard' or go below 'easy'.
```

**Configurable parameters:**
- `initial_difficulty`: Starting difficulty (default: medium)
- `step_up_threshold`: Consecutive correct answers needed to step up (default: 2)
- `step_down_threshold`: Consecutive wrong answers needed to step down (default: 1)
- `adaptive_mode`: 'performance' (rule-based) — future: 'irt' (item response theory)

### 3.3 Question Selection Flow

```
1. Attempt starts:
   - Load full pool from exam_questions.
   - Group pool by difficulty: { easy: [...], medium: [...], hard: [...] }
   - Shuffle each group.
   - Set current difficulty = initial_difficulty.
   - Select first question from current difficulty group.
   - Persist: question_order = [first_qid], difficulty_state = { level, consecutive_correct, consecutive_wrong, difficulty_history: [level] }

2. Student answers question Q at difficulty D:
   - Evaluate correctness (server-side, against questions.correct_option).
   - Update consecutive counters.
   - Apply transition rules to determine next difficulty D'.
   - Select next question from D' group (if available; else try adjacent difficulty).
   - Append to question_order.
   - Persist updated state.

3. If no questions remain at any difficulty:
   - Mark attempt as "pool exhausted" — exam ends early or student submits.

4. On resume:
   - Load difficulty_state from exam_attempts.
   - Continue from where left off.
```

### 3.4 Pool Exhaustion Handling

- If the current difficulty group is exhausted, try the next available difficulty (up then down).
- If all groups are exhausted, the exam ends (auto-submit or show "no more questions").
- Total questions served ≤ `num_questions` (exam config).
- The exam may end before `num_questions` if pool is smaller than configured.

### 3.5 Determinism and Fairness

- All transition rules are deterministic and configurable by the teacher.
- No randomness in difficulty selection (only in question selection within a difficulty group).
- Question selection within a difficulty group is shuffled at attempt start (not per-question), ensuring reproducibility for resume.
- The same pool and rules apply to all students (exam-level config).
- Correctness evaluation uses server-side `correct_option` comparison — never exposed to client.

## 4. Required Minimal Changes

### 4.1 Database Changes (Minimal Additive)

**`exams` table — add columns:**
```sql
adaptive_difficulty INTEGER NOT NULL DEFAULT 0,
initial_difficulty TEXT NOT NULL DEFAULT 'medium' CHECK (initial_difficulty IN ('easy','medium','hard')),
step_up_threshold INTEGER NOT NULL DEFAULT 2,
step_down_threshold INTEGER NOT NULL DEFAULT 1
```

**`exam_attempts` table — add columns:**
```sql
adaptive_state TEXT,  -- JSON: { level, consecutive_correct, consecutive_wrong, difficulty_history, pool_by_difficulty: { easy: [...], medium: [...], hard: [...] } }
adaptive_enabled INTEGER NOT NULL DEFAULT 0
```

**No changes to:** `questions`, `exam_questions`, `attempt_answers`, `students`, `subjects`, `classes`.

### 4.2 API Changes (Minimal)

**Exam creation/update (`exams.js`):**
- Accept `adaptive_difficulty`, `initial_difficulty`, `step_up_threshold`, `step_down_threshold` in POST/PUT.
- Validate: if adaptive, ensure pool has questions at multiple difficulty levels (or warn).
- Publish validation: if adaptive, pool must have ≥ `num_questions` total (same as before).

**Exam start (`examSession.js`):**
- If `exam.adaptive_difficulty`:
  - Group pool by difficulty.
  - Select first question based on `initial_difficulty`.
  - Persist `adaptive_state` in `exam_attempts`.
  - Return only the first question (not all `num_questions`).
- If not adaptive: existing flow unchanged.

**New endpoint: `POST /exam-session/attempt/:attemptId/next`**
- Called after student answers a question (or on navigation).
- Evaluates last answer correctness.
- Applies transition rules.
- Selects next question from appropriate difficulty group.
- Returns next question payload (or `{ done: true }` if pool exhausted).
- Updates `adaptive_state` and `question_order`.

**Answer submission (`examSession.js`):**
- Existing autosave endpoint unchanged (saves selected option).
- Correctness evaluation happens in the `next` endpoint (server-side).

**Submit (`examSession.js`):**
- Existing `finalizeAttempt` unchanged — scores all answered questions in `attempt_answers`.
- Works identically for adaptive and non-adaptive.

### 4.3 Frontend Changes (Minimal)

**Admin Exams page:**
- Add toggle: "Adaptive Difficulty" (checkbox).
- If enabled: show initial difficulty selector, step-up threshold, step-down threshold.
- If disabled: existing form unchanged.

**Student ExamTaking:**
- If `session.adaptive` is true:
  - Render one question at a time (no palette with all questions — or show progress counter instead).
  - After answering, call `next` endpoint to get the next question.
  - "Next" button triggers `next` (not just index increment).
  - Show progress: "Question X of Y (approximately)" or "Question X".
- If not adaptive: existing UI unchanged.

**Types (`types/index.ts`):**
- Add `adaptive?: boolean` to `AttemptSession`.
- Add `AdaptiveConfig` to `Exam` type.

### 4.4 Backend Route Logic Summary

```
POST /exam-session/:examId/start
  if adaptive:
    pool = load exam_questions
    groups = groupBy(pool, difficulty)
    shuffle each group
    state = { level: initial, consecutive_correct: 0, consecutive_wrong: 0, history: [initial], groups: { easy: [...], medium: [...], hard: [...] }, served: 0 }
    firstQ = pop from groups[initial]
    state.served = 1
    persist question_order = [firstQ], adaptive_state = JSON(state)
    return payload with [firstQ] + adaptive: true
  else: existing flow

POST /exam-session/attempt/:attemptId/next
  if not adaptive: return 400 "Not an adaptive exam"
  load state from exam_attempts.adaptive_state
  if state.served >= num_questions: return { done: true }
  evaluate last answer correctness (from attempt_answers)
  update consecutive counters
  apply transition rules → new level
  select next question from groups[newLevel] (or adjacent if empty)
  if none available: return { done: true }
  append to question_order, update state
  return payload with [nextQ]
```

## 5. Security and Fairness Considerations

### 5.1 Answer Confidentiality

- **Difficulty must never be sent to the student.** The `buildAttemptPayload` must NOT include `difficulty` in the question payload.
- **Correctness evaluation is server-side only.** The `next` endpoint evaluates the last answer against `questions.correct_option` internally. The client never receives correctness feedback during the exam (only at final submission).
- **No question-bank data exposed.** Students only see questions already assigned to their attempt.

### 5.2 Adaptive State Integrity

- `adaptive_state` is stored server-side. Students cannot manipulate difficulty transitions.
- The `next` endpoint validates that the attempt belongs to the requesting student (`requireStudent` middleware).
- Transition rules are exam-level config (set by teacher, not student).

### 5.3 Fairness

- **Equal opportunity:** All students in the same exam use the same transition rules and pool.
- **No gaming:** Since correctness is not revealed during the exam, students cannot deliberately answer wrong to get easier questions (they don't know if they're right/wrong).
- **Pool fairness:** Question selection within a difficulty group is shuffled at attempt start. Each student gets a different random order (same as current `shuffle_questions` behavior).
- **Deterministic rules:** Teachers can predict and audit the difficulty progression for any answer pattern.

### 5.4 Resume/Reconnect Safety

- `adaptive_state` is persisted in the DB after each question transition.
- On resume, the state is loaded and the exam continues from the correct difficulty.
- If the `next` call fails (network), the client can retry — the endpoint is idempotent if called with the same "last answered" state (need to handle duplicate calls).

### 5.5 Anti-Cheat

- The adaptive system does not weaken existing anti-cheat measures.
- Tab-switch tracking, fullscreen, copy/paste blocking remain unchanged.
- The `next` endpoint is rate-limited by the same auth middleware.

## 6. Test Plan

### 6.1 Backend Unit Tests

| # | Test | Expected |
|---|------|----------|
| 1 | Create exam with `adaptive_difficulty=1` | Exam created with adaptive columns set |
| 2 | Create exam with `adaptive_difficulty=0` (default) | Non-adaptive, existing behavior |
| 3 | Publish adaptive exam with insufficient pool | 400 error (same as before) |
| 4 | Start adaptive exam | First question returned, `adaptive: true`, pool grouped by difficulty |
| 5 | Start non-adaptive exam | All questions returned at once (existing behavior) |
| 6 | Answer correctly → `next` returns higher difficulty | Difficulty transitions up after threshold |
| 7 | Answer incorrectly → `next` returns lower difficulty | Difficulty transitions down after threshold |
| 8 | Consecutive correct below threshold → same difficulty | No premature step-up |
| 9 | Pool exhausted → `next` returns `{ done: true }` | No more questions |
| 10 | Resume adaptive attempt | Loads state, returns next question correctly |
| 11 | `difficulty` not in student payload | Security check |
| 12 | `correct_option` not in student payload | Security check |
| 13 | Finalize adaptive attempt | Score computed correctly from all answers |
| 14 | Non-adaptive exam unaffected | Regression test |

### 6.2 Integration Tests

| # | Test | Expected |
|---|------|----------|
| 15 | Full adaptive exam flow (start → answer 5 → submit) | Correct score, difficulty history tracked |
| 16 | Adaptive exam with only one difficulty in pool | Graceful degradation (stays at that difficulty) |
| 17 | Reconnect during adaptive exam | Resume works, no question duplication |
| 18 | Auto-submit on timeout during adaptive exam | finalizeAttempt scores correctly |

### 6.3 Frontend Tests (Manual/Browser)

| # | Test | Expected |
|---|------|----------|
| 19 | Admin creates adaptive exam | Toggle visible, config fields appear |
| 20 | Admin creates non-adaptive exam | No adaptive fields shown (or hidden) |
| 21 | Student takes adaptive exam | One question at a time, progress indicator |
| 22 | Student takes non-adaptive exam | Existing UI unchanged |
| 23 | Student resumes adaptive exam | Correct question displayed |

## 7. Recommendation on Feasibility

### Verdict: ✅ FEASIBLE with minimal changes

**Rationale:**

1. **Difficulty field already exists** on questions (`easy`/`medium`/`hard`). No question schema changes needed.
2. **Exam pool already exists** (`exam_questions`). Adaptive just groups the pool by difficulty instead of selecting all at once.
3. **Answer persistence already exists** (`attempt_answers`). Scoring is post-hoc and works for any question set.
4. **Resume already works** via `question_order` JSON. Adaptive just appends to it dynamically.
5. **Security is already sound** — `buildAttemptPayload` does not expose `difficulty` or `correct_option`.

**Minimal changes required:**
- 4 new columns on `exams` (adaptive config)
- 2 new columns on `exam_attempts` (adaptive state + flag)
- 1 new API endpoint (`POST /next`)
- Modified `start` endpoint (conditional logic)
- Modified admin Exams form (toggle + config fields)
- Modified student ExamTaking (conditional rendering)

**Risk assessment:**
- **Low risk:** Non-adaptive exams are completely unaffected (all new logic is behind `adaptive_difficulty` flag).
- **Medium risk:** Dynamic question selection adds complexity to resume/reconnect. Mitigated by persisting `adaptive_state` after each transition.
- **Medium risk:** Pool exhaustion edge cases (e.g., all questions at one difficulty). Mitigated by fallback to adjacent difficulties.

**Estimated effort:** 2-3 development sessions (backend + frontend + testing).

**Recommendation:** Proceed with implementation after approval. Start with backend (DB migrations + API), then frontend (admin form + student UI), then testing.

---

*Audit completed — December 2026. Awaiting approval before implementation.*