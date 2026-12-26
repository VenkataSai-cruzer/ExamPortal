const db = require('../db/db');

// Release-time snapshots of an exam's configuration and question set.
//
// Why: a running attempt must be scored against exactly the questions
// and answer key the teacher released — never against whatever the
// question bank contains later. Existing freeze guards stop most edits
// (published exams, attempted exams), but exam config stays editable
// after publish until the first attempt, and the question-import path
// rewrites question rows that are already used by exams. A snapshot
// taken at release makes those late mutations irrelevant to every
// attempt bound to it. Attempts store snapshot_id; legacy attempts
// (created before snapshots existed) have none and fall back to the
// live tables, preserving old results byte-for-byte.

function buildSnapshotPayload(examId) {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(examId);
  if (!exam) return null;
  const rows = db.prepare(
    `SELECT eq.question_id, eq.marks, q.question_text, q.option_a, q.option_b, q.option_c, q.option_d,
            q.correct_option, q.difficulty, q.question_type, q.model_answer
     FROM exam_questions eq JOIN questions q ON q.id = eq.question_id
     WHERE eq.exam_id = ?
     ORDER BY eq.question_id`
  ).all(examId);
  const questions = rows.map((r) => ({
    id: r.question_id,
    question_text: r.question_text,
    options: { A: r.option_a, B: r.option_b, C: r.option_c, D: r.option_d },
    correct_option: r.correct_option,
    question_type: r.question_type || 'mcq',
    model_answer: r.model_answer || null,
    difficulty: r.difficulty || 'medium',
    marks: r.marks && r.marks > 0 ? r.marks : 1,
  }));
  return {
    exam: {
      id: exam.id,
      title: exam.title,
      duration_minutes: exam.duration_minutes,
      num_questions: exam.num_questions,
      pass_mark_percent: exam.pass_mark_percent,
      shuffle_questions: !!exam.shuffle_questions,
      shuffle_options: !!exam.shuffle_options,
      negative_marking: !!exam.negative_marking,
      adaptive: !!exam.adaptive,
      question_delivery: exam.question_delivery || 'same',
      instructions: exam.instructions || null,
    },
    questions,
  };
}

// Idempotent: the first release creates the snapshot; later calls reuse it
// so every attempt for this exam sees one immutable question set. The
// payload is stored verbatim; nothing re-reads the bank to rebuild it.
function ensureSnapshot(examId) {
  const existing = db.prepare('SELECT id, payload FROM exam_snapshots WHERE exam_id = ? ORDER BY id DESC LIMIT 1').get(examId);
  if (existing) return { id: existing.id, payload: JSON.parse(existing.payload) };
  const payload = buildSnapshotPayload(examId);
  if (!payload) return null;
  const info = db
    .prepare('INSERT INTO exam_snapshots (exam_id, payload, created_at) VALUES (?, ?, datetime(\'now\'))')
    .run(examId, JSON.stringify(payload));
  return { id: info.lastInsertRowid, payload };
}

function snapshotById(snapshotId) {
  if (!snapshotId) return null;
  const row = db.prepare('SELECT id, payload FROM exam_snapshots WHERE id = ?').get(snapshotId);
  return row ? { id: row.id, payload: JSON.parse(row.payload) } : null;
}

// Snapshot for a given attempt, or null for legacy attempts.
function snapshotForAttempt(attempt) {
  return attempt && attempt.snapshot_id ? snapshotById(attempt.snapshot_id) : null;
}

// Question lookup that prefers the snapshot and falls back to the live row
// for legacy attempts. Returns null when the question exists in neither.
function questionSource(snapshotPayload) {
  const map = new Map();
  if (snapshotPayload) {
    for (const q of snapshotPayload.questions) {
      map.set(q.id, {
        id: q.id,
        question_text: q.question_text,
        option_a: q.options.A,
        option_b: q.options.B,
        option_c: q.options.C,
        option_d: q.options.D,
        correct_option: q.correct_option,
        question_type: q.question_type || 'mcq',
        model_answer: q.model_answer || null,
        difficulty: q.difficulty,
        marks: q.marks,
      });
    }
    return (qid) => map.get(Number(qid)) || null;
  }
  return (qid) => db.prepare('SELECT * FROM questions WHERE id = ?').get(qid) || null;
}

// Marks map for an exam attempt: snapshot marks when present, otherwise the
// live exam_questions rows (legacy attempts).
function marksSource(snapshotPayload, examId) {
  const marks = {};
  if (snapshotPayload) {
    for (const q of snapshotPayload.questions) marks[q.id] = q.marks && q.marks > 0 ? q.marks : 1;
    return marks;
  }
  db.prepare('SELECT question_id, marks FROM exam_questions WHERE exam_id = ?').all(examId)
    .forEach((r) => { marks[r.question_id] = r.marks && r.marks > 0 ? r.marks : 1; });
  return marks;
}

// Answer-key correction after release: update every snapshot for this exam
// that still contains the old key, so regrades rescore attempts against
// the corrected key exactly as the live question row is corrected.
function applyKeyCorrection(examId, questionId, correctOption) {
  const rows = db.prepare('SELECT id, payload FROM exam_snapshots WHERE exam_id = ?').all(examId);
  const update = db.prepare('UPDATE exam_snapshots SET payload = ? WHERE id = ?');
  for (const row of rows) {
    const payload = JSON.parse(row.payload);
    const q = payload.questions.find((x) => x.id === Number(questionId));
    if (!q || q.correct_option === correctOption) continue;
    q.correct_option = correctOption;
    update.run(JSON.stringify(payload), row.id);
  }
  return rows.length;
}

// Back-to-Draft invalidation: publish-seating snapshots the question
// set, so if the teacher goes back to Draft, edits questions/config
// and re-publishes, ensureSnapshot must take a FRESH snapshot — reusing
// the pre-edit one silently serves/scores the old set. Snapshots an
// attempt is already bound to are never deleted: those attempts keep
// scoring against exactly what they were served.
function invalidateUnboundSnapshots(examId) {
  const info = db.prepare(`DELETE FROM exam_snapshots WHERE exam_id = ?
    AND id NOT IN (SELECT snapshot_id FROM exam_attempts
                   WHERE snapshot_id IS NOT NULL)`).run(examId);
  return info.changes;
}

module.exports = {
  buildSnapshotPayload,
  ensureSnapshot,
  invalidateUnboundSnapshots,
  snapshotById,
  snapshotForAttempt,
  questionSource,
  marksSource,
  applyKeyCorrection,
};
