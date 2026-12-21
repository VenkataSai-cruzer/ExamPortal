'use strict';

/**
 * M2.2.4 / M2.2.5 — import modes, transactional student writes and idempotent
 * confirmation.
 *
 * Guarantees:
 * - Existing students keep their id, password hash, password-reset flag,
 *   active flag, active token/login information, created timestamp and all
 *   linked history. Only profile fields present in the import are updated.
 * - The whole import runs in one SQLite transaction; any failure rolls it back
 *   and records a failed run.
 * - A confirmation key can only ever produce one run (persistent replay).
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { logActivity } = require('../utils/activityLog');
const {
  MODES,
  validatePreview,
  snapshotHash,
  impactSummary,
  supportsSections,
  importableFields,
} = require('./studentImportValidation');
const { removeStagedFile } = require('./importStaging');

function httpError(status, code, message, extra) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  if (extra) Object.assign(err, extra);
  return err;
}

const PASSWORD_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
function generateTempPassword() {
  const cryptoMod = require('crypto');
  // Cryptographically secure generation with guaranteed character classes.
  const length = 12;
  const required = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ',
    'abcdefghijkmnpqrstuvwxyz',
    '23456789',
  ];
  const chars = required.join('');
  const out = [];
  // guarantee at least one char from each required class
  for (const cls of required) {
    const idx = cryptoMod.randomInt(0, cls.length);
    out.push(cls.charAt(idx));
  }
  while (out.length < length) {
    const idx = cryptoMod.randomInt(0, chars.length);
    out.push(chars.charAt(idx));
  }
  // Fisher-Yates shuffle using secure randomness
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = cryptoMod.randomInt(0, i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}

function confirmationKeyFrom(req) {
  const body = req.body || {};
  const candidates = [body.idempotency_key, body.confirmation_key, req.get('Idempotency-Key')];
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    const key = String(candidate).trim();
    if (key) return key;
  }
  return null;
}

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed === null ? fallback : parsed;
  } catch (_) {
    return fallback;
  }
}

function runPayload(run) {
  const summary = parseJson(run.summary, {});
  return {
    import_id: summary.import_id || null,
    run_id: run.id,
    preview_id: run.preview_id,
    mode: run.mode,
    status: run.status,
    inserted: run.inserted_count,
    updated: run.updated_count,
    skipped: run.skipped_count,
    excluded: run.excluded_count,
    failed: run.failed_count,
    completed_at: run.completed_at,
    attempt_number: run.attempt_number || 1,
    error: run.status === 'failed' ? run.error_message : undefined,
    review: summary.review || undefined,
    replayed: !!summary.replayed,
  };
}

/**
 * Confirm and execute an import preview.
 * Returns { statusCode, body } and never throws to the route boundary for
 * expected failures; unexpected errors are thrown after the rollback.
 */
// Hash concurrency keeps bcrypt off the critical path in short chunks so the
// event loop can serve other requests (including exam traffic) during hashing.
const HASH_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.CBT_IMPORT_HASH_CONCURRENCY) || 4));

async function mapWithConcurrency(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

function attemptNumberFor(db, key) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM student_import_runs WHERE confirmation_key = ?').get(key);
  return (row ? row.n : 0) + 1;
}

/**
 * A live examination blocks the import write. Releasing an exam and importing
 * profiles at the same time would compete for the same synchronous database and
 * could disturb in-flight attempts.
 */
function activeExamActivity(db) {
  const attempts = db.prepare("SELECT COUNT(*) AS n FROM exam_attempts WHERE status = 'in_progress'").get().n;
  const deviceSessions = db.prepare("SELECT COUNT(*) AS n FROM device_sessions WHERE status = 'active'").get().n;
  return { inProgressAttempts: attempts, activeDeviceSessions: deviceSessions, active: attempts > 0 || deviceSessions > 0 };
}

async function confirmImport(db, { previewId, adminId, mode, idempotencyKey, ip, logger }) {
  const key = idempotencyKey === undefined || idempotencyKey === null ? '' : String(idempotencyKey).trim();
  if (!key || key.length > 128) {
    throw httpError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Provide a confirmation key (idempotency_key) between 1 and 128 characters.');
  }

  const preview = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
  if (!preview) throw httpError(404, 'PREVIEW_NOT_FOUND', 'Preview not found.');
  if (preview.creator_id !== adminId) throw httpError(403, 'FORBIDDEN', 'You do not own this preview.');

  // Only a COMPLETED run reserves the key. Failed attempts stay in the audit
  // history (they are permanent evidence) and never block a safe retry.
  const completedRun = db.prepare(
    "SELECT * FROM student_import_runs WHERE confirmation_key = ? AND status = 'completed' ORDER BY id DESC LIMIT 1"
  ).get(key);
  if (completedRun) {
    if (completedRun.preview_id !== preview.id) {
      throw httpError(409, 'IDEMPOTENCY_KEY_REUSED', 'This confirmation key was already used for a different preview.');
    }
    return { statusCode: 200, body: { ...runPayload(completedRun), replayed: true } };
  }

  if (preview.status === 'expired' || (preview.expires_at && new Date(preview.expires_at) < new Date())) {
    try { removeStagedFile(db, preview); } catch (_) { /* best effort */ }
    db.prepare("UPDATE student_import_previews SET status = 'expired' WHERE id = ?").run(preview.id);
    throw httpError(410, 'PREVIEW_EXPIRED', 'This preview has expired. Upload the file again to continue.');
  }
  if (preview.status === 'cancelled') {
    throw httpError(409, 'PREVIEW_CANCELLED', 'This preview was cancelled and cannot be confirmed.');
  }
  if (preview.status === 'confirmed' || preview.confirmed_at) {
    throw httpError(409, 'ALREADY_CONFIRMED', 'This import has already been confirmed.');
  }
  if (!preview.validated_at) {
    throw httpError(409, 'NOT_VALIDATED', 'Validate the rows before confirming the import.');
  }

  const effectiveMode = mode || preview.import_mode || 'add_only';
  if (!MODES.includes(effectiveMode)) {
    throw httpError(400, 'INVALID_MODE', 'mode must be add_only, update_only or add_update.');
  }

  // Staleness: validation must reflect the latest database state.
  if (preview.validation_snapshot !== snapshotHash(db, preview.id)) {
    throw httpError(409, 'STALE_PREVIEW', 'School records changed since this preview was validated. Revalidate before confirming.');
  }

  // Fresh validation immediately before writing.
  const validation = validatePreview(db, preview.id);
  if (validation.snapshot !== snapshotHash(db, preview.id)) {
    throw httpError(409, 'STALE_PREVIEW', 'School records changed while validating. Please revalidate and try again.');
  }
  const impact = impactSummary(db, preview, effectiveMode);
  if (impact.blocked_count > 0) {
    throw httpError(409, 'VALIDATION_ERRORS', `${impact.blocked_count} row(s) still have validation errors. Correct or exclude them first.`, {
      details: { blocked_count: impact.blocked_count },
    });
  }
  if (impact.conflict_count > 0) {
    throw httpError(409, 'CONFLICTS_PRESENT', `${impact.conflict_count} row(s) already exist. Choose add-and-update, or exclude them.`, {
      details: { conflict_count: impact.conflict_count },
    });
  }

  // Import writes must not run during a live examination.
  const examActivity = activeExamActivity(db);
  if (examActivity.active) {
    throw httpError(409, 'EXAM_IN_PROGRESS', 'An examination is in progress right now. Import students after the exam session ends.', {
      details: examActivity,
    });
  }

  const sections = supportsSections(db);
  const fields = importableFields(db);
  const mappedDestinations = db
    .prepare('SELECT destination_field FROM student_import_preview_columns WHERE preview_id = ?')
    .all(preview.id)
    .map((c) => c.destination_field)
    .filter(Boolean);
  const presentFields = new Set(mappedDestinations);
  const rows = db
    .prepare('SELECT row_number, normalized_values, excluded, matched_student_id, validation_status FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number')
    .all(preview.id);

  // Hash the temporary passwords BEFORE the write transaction. bcrypt is the
  // only slow part of an import; running it asynchronously here keeps the HTTP
  // server responsive and leaves a short, fast, fully atomic write window.
  const insertRows = rows.filter((row) => impact.row_actions.get(row.row_number) === 'insert');
  const credentials = new Map();
  await mapWithConcurrency(insertRows, HASH_CONCURRENCY, async (row) => {
    const temporaryPassword = generateTempPassword();
    const passwordHash = await bcrypt.hash(temporaryPassword, 10);
    credentials.set(row.row_number, { temporaryPassword, passwordHash });
  });

  const importId = crypto.randomUUID();
  const insertedStudents = [];
  const attemptNumber = attemptNumberFor(db, key);

  const apply = db.transaction(() => {
    const claim = db.prepare(
      "UPDATE student_import_previews SET status = 'confirmed', confirmed_by = ?, confirmation_key = ?, import_id = ? WHERE id = ? AND status = 'validated'"
    ).run(adminId, key, importId, preview.id);
    if (claim.changes !== 1) {
      // The preview changed while hashing (cancelled, expired, or confirmed by a
      // parallel request). Nothing below has run yet, so returning here commits
      // nothing; the caller reports the real reason.
      const current = db.prepare('SELECT status FROM student_import_previews WHERE id = ?').get(preview.id);
      const winningRun = db.prepare(
        "SELECT * FROM student_import_runs WHERE confirmation_key = ? AND status = 'completed' ORDER BY id DESC LIMIT 1"
      ).get(key);
      return { kind: 'not-claimed', status: current ? current.status : null, completedRun: winningRun || null };
    }

    const insertStudent = db.prepare(
      sections
        ? 'INSERT INTO students (admission_number, surname, first_name, other_name, class_id, section_id, password_hash, password_reset) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'
        : 'INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset) VALUES (?, ?, ?, ?, ?, ?, 1)'
    );
    // Build the update statement dynamically so columns absent from the uploaded
    // file preserve the existing database value instead of being overwritten.
    const updateSet = [];
    if (presentFields.has('surname')) updateSet.push('surname = ?');
    if (presentFields.has('first_name')) updateSet.push('first_name = ?');
    if (presentFields.has('other_name')) updateSet.push('other_name = ?');
    if (presentFields.has('class')) updateSet.push('class_id = ?');
    if (sections && presentFields.has('section')) updateSet.push('section_id = ?');
    updateSet.push("updated_at = datetime('now')");
    const updateSql = `UPDATE students SET ${updateSet.join(', ')} WHERE id = ? AND admission_number = ?`;
    const updateStudent = db.prepare(updateSql);

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let excluded = 0;
    let failed = 0;

    for (const row of rows) {
      const action = impact.row_actions.get(row.row_number);
      if (action === 'excluded') { excluded += 1; continue; }
      if (action === 'skipped') { skipped += 1; continue; }
      if (action !== 'insert' && action !== 'update') { failed += 1; continue; }

      const values = parseJson(row.normalized_values, {});
      const classId = values.class_id === undefined ? null : values.class_id;
      const sectionId = values.section_id === undefined ? null : values.section_id;

      if (action === 'insert') {
        const prepared = credentials.get(row.row_number);
        if (!prepared) {
          throw httpError(500, 'IMPORT_FAILED', 'The import could not be completed. Please try again.');
        }
        const result = sections
          ? insertStudent.run(values.admission_number, values.surname, values.first_name, values.other_name || null, classId, sectionId, prepared.passwordHash)
          : insertStudent.run(values.admission_number, values.surname, values.first_name, values.other_name || null, classId, prepared.passwordHash);
        inserted += 1;
        insertedStudents.push({ admission_number: values.admission_number, student_id: Number(result.lastInsertRowid), temporary_password: prepared.temporaryPassword });
      } else {
        const params = [];
        if (presentFields.has('surname')) params.push(values.surname === undefined ? null : (values.surname === null ? null : values.surname));
        if (presentFields.has('first_name')) params.push(values.first_name === undefined ? null : values.first_name);
        if (presentFields.has('other_name')) params.push(values.other_name === undefined || values.other_name === '' ? null : values.other_name);
        if (presentFields.has('class')) params.push(classId);
        if (sections && presentFields.has('section')) params.push(sectionId);
        params.push(row.matched_student_id, values.admission_number);
        const result = updateStudent.run(...params);
        if (result.changes !== 1) {
          throw httpError(409, 'STUDENT_CHANGED', 'A matched student changed during the import. Please revalidate.');
        }
        updated += 1;
      }
    }

    const review = {
      import_id: importId,
      mode: effectiveMode,
      rows: rows.length,
      inserted,
      updated,
      skipped,
      excluded,
      blocked: 0,
      fields_imported: fields,
      inserted_admission_numbers: insertedStudents.map((s) => s.admission_number),
    };
    const completedAt = new Date().toISOString();
    const runInsert = db.prepare(
      `INSERT INTO student_import_runs (preview_id, faculty_id, mode, confirmation_key, attempt_number, status, inserted_count, updated_count, skipped_count, excluded_count, failed_count, summary, completed_at)
       VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, 0, ?, ?)`
    ).run(preview.id, adminId, effectiveMode, key, attemptNumber, inserted, updated, skipped, excluded, JSON.stringify({ import_id: importId, review }), completedAt);

    db.prepare(
      'UPDATE student_import_previews SET confirmed_at = ?, result_summary = ?, summary_valid_rows = ?, summary_skipped_rows = ? WHERE id = ?'
    ).run(completedAt, JSON.stringify({ import_id: importId, inserted, updated, skipped, excluded, mode: effectiveMode, run_id: Number(runInsert.lastInsertRowid) }), inserted + updated, excluded, preview.id);

    return { runId: Number(runInsert.lastInsertRowid), completedAt, review, inserted, updated, skipped, excluded };
  });

  let outcome;
  try {
    outcome = apply();
  } catch (err) {
    // The transaction rolled back: no student record was changed. Record a safe
    // failure run so faculty (and audit) can see the attempt.
    try {
      db.prepare(
        `INSERT INTO student_import_runs (preview_id, faculty_id, mode, confirmation_key, attempt_number, status, failed_count, error_message, completed_at)
         VALUES (?, ?, ?, ?, ?, 'failed', ?, ?, ?)`
      ).run(preview.id, adminId, effectiveMode, key, attemptNumber, impact.insert_count + impact.update_count, `${err.code || 'IMPORT_FAILED'}: import rolled back`, new Date().toISOString());
    } catch (recordError) {
      if (logger && logger.warn) logger.warn('[student-import] could not record failed run');
    }
    logActivity('admin', 'STUDENT_IMPORT_FAILED', `preview_id=${preview.id}, mode=${effectiveMode}, code=${err.code || 'IMPORT_FAILED'}`, ip, db);
    if (err.status) throw err;
    throw httpError(500, 'IMPORT_FAILED', 'The import failed and was rolled back. No student records were changed.');
  }

  if (outcome.kind === 'not-claimed') {
    // A parallel confirmation won the claim. Same key on this preview means the
    // caller should see that result (replay), not a conflict.
    if (outcome.completedRun && outcome.completedRun.preview_id === preview.id) {
      return { statusCode: 200, body: { ...runPayload(outcome.completedRun), replayed: true } };
    }
    if (outcome.status === 'cancelled') {
      throw httpError(409, 'PREVIEW_CANCELLED', 'This preview was cancelled and cannot be confirmed.');
    }
    if (outcome.status === 'expired') {
      throw httpError(410, 'PREVIEW_EXPIRED', 'This preview has expired. Upload the file again to continue.');
    }
    throw httpError(409, 'ALREADY_CONFIRMED', 'This import has already been confirmed.');
  }

  logActivity(
    'admin',
    'STUDENT_IMPORT_COMPLETED',
    `preview_id=${preview.id}, import_id=${importId}, mode=${effectiveMode}, inserted=${outcome.inserted}, updated=${outcome.updated}, skipped=${outcome.skipped}, excluded=${outcome.excluded}`,
    ip,
    db
  );

  return {
    statusCode: 200,
    body: {
      import_id: importId,
      run_id: outcome.runId,
      preview_id: preview.id,
      mode: effectiveMode,
      status: 'completed',
      inserted: outcome.inserted,
      updated: outcome.updated,
      skipped: outcome.skipped,
      excluded: outcome.excluded,
      failed: 0,
      completed_at: outcome.completedAt,
      review: outcome.review,
      temporary_passwords: insertedStudents.map((s) => ({ admission_number: s.admission_number, password: s.temporary_password })),
      replayed: false,
    },
  };
}

module.exports = {
  confirmImport,
  confirmationKeyFrom,
  runPayload,
  generateTempPassword,
  activeExamActivity,
  httpError,
};
