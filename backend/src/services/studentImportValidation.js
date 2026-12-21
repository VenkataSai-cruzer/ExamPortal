'use strict';

/**
 * M2.2.3 — row-level validation for student import previews.
 *
 * Behaviour:
 * - Source values are never modified. Faculty corrections are appended to the
 *   row's `corrections` history and replayed on top of the source row.
 * - Every row keeps its normalization result, field-level errors/warnings, the
 *   matched student (if any) and the row number from the uploaded file.
 * - Class/section names resolve to real records; nothing is guessed.
 */

const crypto = require('crypto');
const { sanitizeText } = require('../utils/sanitize');

const MODES = ['add_only', 'update_only', 'add_update'];
const IDENTIFIER_FIELDS = ['admission_number'];
const REQUIRED_FIELDS = ['admission_number', 'surname', 'first_name'];
const TEXT_DESTINATIONS = ['admission_number', 'surname', 'first_name', 'other_name', 'class', 'section'];
const LIMITS = { admission_number: 32, surname: 100, first_name: 100, other_name: 100, class: 120, section: 120 };

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try {
    return JSON.parse(value);
  } catch (_) {
    return fallback;
  }
}

function supportsSections(db) {
  const columns = db.prepare('PRAGMA table_info(students)').all().map((c) => c.name);
  return columns.includes('section_id');
}

function currentClasses(db) {
  return db.prepare('SELECT id, name FROM classes ORDER BY name').all();
}

function currentSections(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sections'").all();
  if (!tables.length) return [];
  return db.prepare('SELECT id, class_id, name FROM sections ORDER BY name').all();
}

function knownDestinations() {
  return TEXT_DESTINATIONS.slice();
}

function normalizeText(value) {
  if (value === null || value === undefined) return null;
  const text = sanitizeText(String(value)).replace(/\s+/g, ' ').trim();
  return text === '' ? null : text;
}

function normalizeField(field, value) {
  const text = normalizeText(value);
  if (field === 'admission_number' && text) return text.toUpperCase();
  return text;
}

function effectiveValues(sourceValues, columns, corrections) {
  const values = {};
  for (const column of columns) {
    if (!column.destination_field) continue;
    values[column.destination_field] = sourceValues[column.ordinal] ?? null;
  }
  for (const correction of corrections) {
    if (!correction || !correction.values) continue;
    for (const [field, value] of Object.entries(correction.values)) {
      if (knownDestinations().includes(field)) values[field] = value;
    }
  }
  return values;
}

function validateFormat(field, value, errors, warnings) {
  if (value === null) return;
  if (typeof value !== 'string') {
    errors.push({ field, code: 'INVALID_TYPE', message: `${field} must be text.` });
    return;
  }
  if (value.length > LIMITS[field]) {
    errors.push({ field, code: 'FIELD_TOO_LONG', message: `${field} exceeds ${LIMITS[field]} characters.` });
  }
  if (field === 'admission_number' && !/^[A-Z0-9][A-Z0-9._/-]*$/.test(value)) {
    errors.push({ field, code: 'INVALID_ADMISSION_NUMBER', message: 'Admission number may contain letters, digits, ".", "_", "/" and "-" only.' });
  }
  if (['surname', 'first_name', 'other_name'].includes(field) && /\d/.test(value)) {
    warnings.push({ field, code: 'NAME_CONTAINS_DIGITS', message: `${field} contains digits; please confirm the spelling.` });
  }
}

/**
 * Validate every row of a preview against the current database state and
 * persist the results. Returns the summary and the validated rows.
 */
function validatePreview(db, previewId) {
  const preview = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
  if (!preview) {
    const err = new Error('Preview not found.');
    err.status = 404;
    err.code = 'PREVIEW_NOT_FOUND';
    throw err;
  }
  const columns = db
    .prepare('SELECT ordinal, source_header, destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal')
    .all(previewId);
  const rows = db.prepare('SELECT * FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number').all(previewId);

  const sectionsSupported = supportsSections(db);
  const classes = currentClasses(db);
  const sections = sectionsSupported ? currentSections(db) : [];
  const classByName = new Map(classes.map((c) => [c.name.trim().toLowerCase(), c]));
  const sectionByKey = new Map(sections.map((s) => [`${s.class_id}:${s.name.trim().toLowerCase()}`, s]));
  const students = db
    .prepare(`SELECT id, admission_number, surname, first_name, other_name, class_id${sectionsSupported ? ', section_id' : ''}, active FROM students`)
    .all();
  const studentByAdmission = new Map(students.map((s) => [String(s.admission_number).trim().toUpperCase(), s]));

  const mapped = new Set(columns.map((c) => c.destination_field).filter(Boolean));
  const missingRequiredMappings = REQUIRED_FIELDS.filter((field) => !mapped.has(field));

  const errorKey = (row) => normalizeField('admission_number', row.values.admission_number);
  const seenAdmissions = new Map();
  for (const row of rows) {
    const values = effectiveValues(parseJson(row.source_values, []), columns, parseJson(row.corrections, []));
    const key = errorKey({ values });
    if (!key) continue;
    if (!seenAdmissions.has(key)) seenAdmissions.set(key, []);
    seenAdmissions.get(key).push(row.row_number);
  }

  const summary = {
    total_rows: rows.length,
    valid_rows: 0,
    warning_rows: 0,
    invalid_rows: 0,
    excluded_rows: 0,
    duplicate_admission_rows: 0,
    existing_student_rows: 0,
    new_student_rows: 0,
    missing_required_mappings: missingRequiredMappings,
    class_resolution: { resolved: 0, unknown: 0, missing: 0 },
    section_resolution: sectionsSupported ? { resolved: 0, unknown: 0, missing: 0 } : { supported: false },
  };

  const now = new Date().toISOString();
  const update = db.prepare(`
    UPDATE student_import_preview_rows
       SET normalized_values = ?, field_errors = ?, field_warnings = ?, matched_student_id = ?,
           validation_status = ?, validation_updated_at = ?, source_row_number = COALESCE(source_row_number, row_number)
     WHERE id = ?
  `);

  const validated = [];
  const run = db.transaction(() => {
    for (const row of rows) {
      const corrections = parseJson(row.corrections, []);
      const values = effectiveValues(parseJson(row.source_values, []), columns, corrections);
      const normalized = {};
      const errors = [];
      const warnings = [];

      for (const field of knownDestinations()) {
        normalized[field] = normalizeField(field, values[field]);
      }

      for (const field of REQUIRED_FIELDS) {
        if (missingRequiredMappings.includes(field)) continue;
        if (!normalized[field]) {
          errors.push({ field, code: 'REQUIRED_FIELD_MISSING', message: `${field.replace('_', ' ')} is required.` });
        }
      }
      for (const field of knownDestinations()) {
        if (!mapped.has(field) && !corrections.some((c) => c && c.values && c.values[field] !== undefined)) continue;
        validateFormat(field, normalized[field], errors, warnings);
      }

      let classRecord = null;
      if (normalized.class) {
        classRecord = classByName.get(normalized.class.toLowerCase()) || null;
        if (!classRecord) {
          errors.push({ field: 'class', code: 'UNKNOWN_CLASS', message: `Class "${normalized.class}" does not exist.` });
          summary.class_resolution.unknown += 1;
        } else {
          summary.class_resolution.resolved += 1;
        }
      } else {
        if (mapped.has('class')) summary.class_resolution.missing += 1;
        warnings.push({ field: 'class', code: 'MISSING_CLASS', message: 'No class given; the student will be created without a class.' });
      }

      let sectionRecord = null;
      if (normalized.section) {
        if (!sectionsSupported) {
          warnings.push({ field: 'section', code: 'SECTION_UNSUPPORTED', message: 'This database does not support sections; the section value will be ignored.' });
        } else if (!classRecord) {
          errors.push({ field: 'section', code: 'SECTION_WITHOUT_CLASS', message: 'A section cannot be assigned without a valid class.' });
          summary.section_resolution.unknown += 1;
        } else {
          sectionRecord = sectionByKey.get(`${classRecord.id}:${normalized.section.toLowerCase()}`) || null;
          if (!sectionRecord) {
            errors.push({ field: 'section', code: 'SECTION_NOT_IN_CLASS', message: `Section "${normalized.section}" is not part of ${classRecord.name}.` });
            summary.section_resolution.unknown += 1;
          } else {
            summary.section_resolution.resolved += 1;
          }
        }
      } else if (sectionsSupported && mapped.has('section')) {
        summary.section_resolution.missing += 1;
        warnings.push({ field: 'section', code: 'MISSING_SECTION', message: 'No section given for a class that supports sections.' });
      }

      normalized.class_id = classRecord ? classRecord.id : null;
      normalized.section_id = sectionRecord ? sectionRecord.id : null;

      const admissionKey = normalized.admission_number;
      if (admissionKey && (seenAdmissions.get(admissionKey) || []).length > 1) {
        errors.push({
          field: 'admission_number',
          code: 'DUPLICATE_ADMISSION_IN_FILE',
          message: `Admission number ${admissionKey} appears on rows ${seenAdmissions.get(admissionKey).join(', ')}.`,
        });
        summary.duplicate_admission_rows += 1;
      }

      const existing = admissionKey ? studentByAdmission.get(admissionKey) || null : null;
      if (existing) {
        summary.existing_student_rows += 1;
        warnings.push({ field: 'admission_number', code: 'EXISTING_STUDENT', message: `Admission number ${admissionKey} already belongs to student #${existing.id}.` });
      } else if (admissionKey) {
        summary.new_student_rows += 1;
      }

      const excluded = !!row.excluded;
      let status = 'valid';
      if (!excluded) {
        if (errors.length) status = 'invalid';
        else if (warnings.length) summary.warning_rows += 1;
      }
      if (excluded) summary.excluded_rows += 1;
      else if (status === 'invalid') summary.invalid_rows += 1;
      else summary.valid_rows += 1;

      update.run(
        JSON.stringify(normalized),
        JSON.stringify(errors),
        JSON.stringify(warnings),
        existing ? existing.id : null,
        excluded ? 'correction_required' : status,
        now,
        row.id
      );
      validated.push({
        row_number: row.row_number,
        source_row_number: row.source_row_number || row.row_number,
        source_values: parseJson(row.source_values, []),
        values: normalized,
        errors,
        warnings,
        excluded,
        status: excluded ? 'excluded' : status,
        matched_student_id: existing ? existing.id : null,
        corrections,
      });
    }
  });
  run();

  const snapshot = snapshotHash(db, previewId);
  db.prepare("UPDATE student_import_previews SET status = 'validated', validated_at = ?, validation_snapshot = ? WHERE id = ?").run(now, snapshot, previewId);

  return { preview: db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId), summary, rows: validated, snapshot };
}

/**
 * Deterministic hash over everything that can make a validated preview stale:
 * source data, corrections, mapping and the relevant database records.
 */
function snapshotHash(db, previewId) {
  const columns = db
    .prepare('SELECT ordinal, destination_field FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal')
    .all(previewId);
  const rows = db
    .prepare('SELECT row_number, source_values, corrections, excluded FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number')
    .all(previewId)
    .map((r) => [r.row_number, r.source_values, r.corrections, !!r.excluded]);
  const classes = currentClasses(db).map((c) => [c.id, c.name]);
  const sections = supportsSections(db) ? currentSections(db).map((s) => [s.id, s.class_id, s.name]) : [];
  const studentColumns = db.prepare('PRAGMA table_info(students)').all().map((c) => c.name);
  const fields = ['id', 'admission_number', 'surname', 'first_name', 'other_name', 'class_id', 'active'];
  if (studentColumns.includes('section_id')) fields.push('section_id');
  const students = db
    .prepare(`SELECT ${fields.join(', ')} FROM students ORDER BY id`)
    .all()
    .map((s) => fields.map((f) => (typeof s[f] === 'string' ? s[f].trim() : s[f])));
  const payload = JSON.stringify({ columns, rows, classes, sections, students });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

function rowCounts(previewId, db) {
  return db.prepare('SELECT COUNT(*) AS n FROM student_import_preview_rows WHERE preview_id = ?').get(previewId).n;
}

/**
 * Impact of confirming this preview under `mode`. Adds a row action
 * (insert/update/conflict/skipped/blocked/excluded) to each row and counts them.
 */
function impactSummary(db, preview, mode) {
  const effectiveMode = MODES.includes(mode) ? mode : preview.import_mode || 'add_only';
  const rows = db
    .prepare('SELECT row_number, validation_status, excluded, matched_student_id, field_errors, field_warnings, normalized_values FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number')
    .all(preview.id);
  const counts = { insert: 0, update: 0, conflict: 0, skipped: 0, blocked: 0, excluded: 0 };
  const byRow = new Map();
  for (const row of rows) {
    const errors = parseJson(row.field_errors, []);
    let action;
    if (row.excluded) action = 'excluded';
    else if (row.validation_status === 'invalid' || errors.length) action = 'blocked';
    else if (row.matched_student_id) action = effectiveMode === 'add_only' ? 'conflict' : 'update';
    else action = effectiveMode === 'update_only' ? 'skipped' : 'insert';
    counts[action] += 1;
    byRow.set(row.row_number, action);
  }
  return {
    mode: effectiveMode,
    total_rows: rows.length,
    insert_count: counts.insert,
    update_count: counts.update,
    conflict_count: counts.conflict,
    skipped_count: counts.skipped,
    blocked_count: counts.blocked,
    excluded_count: counts.excluded,
    can_confirm: counts.blocked === 0 && counts.conflict === 0,
    row_actions: byRow,
  };
}

function importableFields(db) {
  const base = ['surname', 'first_name', 'other_name', 'class_id'];
  if (supportsSections(db)) base.push('section_id');
  return base;
}

module.exports = {
  MODES,
  REQUIRED_FIELDS,
  LIMITS,
  TEXT_DESTINATIONS,
  supportsSections,
  knownDestinations,
  normalizeField,
  effectiveValues,
  parseJson,
  rowCounts,
  validatePreview,
  snapshotHash,
  impactSummary,
  importableFields,
};
