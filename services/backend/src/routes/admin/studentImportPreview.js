'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { requireFaculty } = require('../../middleware/auth');
const { logActivity } = require('../../utils/activityLog');
const { extractTable, ExtractionError, MAX_ROWS } = require('../../services/studentImportExtract');
const {
  supportedFields,
  suggestMapping,
  validateMapping,
  summarizeMapping,
} = require('../../services/studentImportMapping');
const {
  stagingRoot,
  resolveStagedPath,
  removeStagedFile,
  sweepImportStaging,
} = require('../../services/importStaging');
const {
  MODES,
  validatePreview,
  impactSummary,
} = require('../../services/studentImportValidation');
const {
  beginImport,
  endImport,
  isPreviewConfirming,
} = require('../../services/importActivity');

function stagedFilePath(dbHandle, stagedFileName) {
  return resolveStagedPath(stagingRoot(dbHandle), stagedFileName);
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXTENSIONS = ['.csv', '.xlsx', '.pdf'];

const router = express.Router();
let _db;

function getDb() {
  if (!_db) throw new Error('Import preview router is not attached to a database. Call router.setDb(db) before mounting.');
  return _db;
}

function setDb(db) {
  if (!db || typeof db.prepare !== 'function') {
    throw new Error('setDb requires a valid database handle');
  }
  _db = db;
  return db;
}

// Export the setter so production startup and isolated tests can attach the
// initialized database explicitly before mounting the router.
router.setDb = setDb;
module.exports.setDb = setDb;

// Every preview endpoint requires an authenticated, active faculty member.
router.use(requireFaculty);

function safeDisplayName(originalName) {
  const base = path.basename(String(originalName || 'upload'));
  const cleaned = base.replace(/[^\w.\- ]+/g, '_').trim().slice(0, 120);
  return cleaned || 'upload';
}

// -----------------------------------------------------------------------------
// Error boundary: every import endpoint returns a consistent JSON error and
// never leaks stack traces, filesystem paths, SQL or raw exception text. This
// must not depend on NODE_ENV or Express production mode.
// -----------------------------------------------------------------------------
function logImportError(err, context) {
  try {
    const code = (err && (err.code || err.name)) || 'Error';
    const message = String((err && err.message) || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
    console.error(`[student-import] ${context} failed (${code}): ${message}`);
  } catch (e) {
    // Logging must never throw.
  }
}

function sendInternalError(res, err, context) {
  if (res.headersSent) return;
  // Expected, deliberate failures carry a status and a safe message.
  if (err && Number.isInteger(err.status) && ((err.status >= 400 && err.status < 500) || (err.status === 500 && err.code === 'IMPORT_FAILED'))) {
    return res.status(err.status).json({
      error: err.message,
      code: err.code || 'REQUEST_FAILED',
      ...(err.details ? { details: err.details } : {}),
    });
  }
  logImportError(err, context);
  res.status(500).json({
    error: 'The import operation could not be completed. Please try again.',
    code: 'INTERNAL_ERROR',
  });
}

function safe(context, handler) {
  return (req, res, next) => {
    try {
      const result = handler(req, res, next);
      if (result && typeof result.catch === 'function') {
        result.catch((err) => sendInternalError(res, err, context));
      }
    } catch (err) {
      sendInternalError(res, err, context);
    }
  };
}

// Registers a route with every handler protected by the import error boundary.
function register(method, routePath, context, ...handlers) {
  router[method](routePath, ...handlers.map((handler) => safe(context, handler)));
}

// Load a preview and enforce ownership + expiry on every source/mapping call.
function loadOwnedPreview(db, previewId, adminId) {
  const preview = db.prepare(
    `SELECT id, creator_id, filename, source_format, status, mode, import_mode, expires_at, staged_file_name,
            source_file_name, source_size_bytes, source_checksum, source_sheet, summary_total_rows,
            extraction_warnings, source_text_preview, validated_at, validation_snapshot, confirmed_at,
            confirmed_by, result_summary, import_id, confirmation_key
     FROM student_import_previews WHERE id = ?`
  ).get(previewId);
  if (!preview) return { error: { status: 404, body: { error: 'Preview not found.' } } };
  if (preview.creator_id !== adminId) {
    return { error: { status: 403, body: { error: 'You do not own this preview.' } } };
  }
  if (preview.expires_at && new Date(preview.expires_at) < new Date() && preview.status !== 'confirmed') {
    db.prepare("UPDATE student_import_previews SET status = 'expired' WHERE id = ?").run(preview.id);
    removeStagedFile(db, preview);
    return { error: { status: 410, body: { error: 'This preview has expired.' } } };
  }
  if (preview.status === 'expired') {
    removeStagedFile(db, preview);
    return { error: { status: 410, body: { error: 'This preview has expired.' } } };
  }
  return { preview };
}

function readColumns(db, previewId) {
  return db.prepare(
    'SELECT ordinal, source_header, destination_field, duplicate_header FROM student_import_preview_columns WHERE preview_id = ? ORDER BY ordinal ASC'
  ).all(previewId).map((c) => ({
    ordinal: c.ordinal,
    source_header: c.source_header,
    duplicate_header: !!c.duplicate_header,
    destination_field: c.destination_field || null,
  }));
}

function parseWarnings(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    return [];
  }
}

function mappingPayload(db, preview, columns) {
  const fields = supportedFields(db);
  const { missingRequired, unmapped, duplicateDestinations } = summarizeMapping(columns, fields);
  const warnings = parseWarnings(preview.extraction_warnings);
  return {
    preview_id: preview.id,
    source: {
      file_name: preview.source_file_name || null,
      format: preview.source_format,
      size_bytes: preview.source_size_bytes || null,
      checksum: preview.source_checksum || null,
      sheet: preview.source_sheet || null,
      total_rows: preview.summary_total_rows || 0,
      has_staged_file: !!preview.staged_file_name,
      text_preview: preview.source_text_preview || null,
    },
    fields,
    columns,
    missing_required: missingRequired,
    duplicate_destinations: duplicateDestinations,
    unmapped_columns: unmapped,
    warnings,
  };
}

// Normalized preview summary bucket computed from the rows table.
function computeSummary(db, previewId) {
  const total = db.prepare(
    'SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ?'
  ).get(previewId).c;
  const valid = db.prepare(
    "SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND validation_status = 'valid'"
  ).get(previewId).c;
  const invalid = db.prepare(
    "SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND validation_status = 'invalid'"
  ).get(previewId).c;
  const correctionRequired = db.prepare(
    "SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND validation_status = 'correction_required'"
  ).get(previewId).c;
  const skipped = db.prepare(
    'SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND excluded = 1'
  ).get(previewId).c;

  return { total_rows: total, valid_rows: valid, invalid_rows: invalid, skipped_rows: skipped, requires_correction: correctionRequired };
}

// Ensure the staging tables exist on first use of this router in a running
// server. This is idempotent and safe to call at startup once the router has
// been attached to a database.
function ensurePreviewTablesOnDb(db) {
  const { ensurePreviewTables } = require('../../db/previewSchema');
  ensurePreviewTables(db);
}

// POST /api/admin/students/import/preview
register('post', '/preview', 'create preview', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  ensurePreviewTablesOnDb(db);

  const tablesReady = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='student_import_previews'").get();
  if (!tablesReady) {
    return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' });
  }

  const { filename, source_format, expires_in_hours, mode } = req.body || {};
  if (!filename || typeof filename !== 'string' || !filename.trim()) {
    return res.status(400).json({ error: 'filename is required and must be a non-empty string.' });
  }
  const normalizedFilename = filename.trim();
  const normalizedSourceFormat = !source_format || typeof source_format !== 'string'
    ? 'unknown'
    : source_format.toLowerCase();
  if (!['csv','xlsx','xls','pdf','unknown'].includes(normalizedSourceFormat)) {
    return res.status(400).json({ error: 'source_format must be one of: csv, xlsx, xls, pdf, unknown.' });
  }
  const normalizedMode = !mode || typeof mode !== 'string' ? 'import' : mode.toLowerCase();
  if (normalizedMode !== 'import') {
    return res.status(400).json({ error: 'mode must be import.' });
  }

  let expiresAt = null;
  if (expires_in_hours !== undefined) {
    const n = Number(expires_in_hours);
    if (!Number.isFinite(n) || n < 1 || n > 168) {
      return res.status(400).json({ error: 'expires_in_hours must be a number between 1 and 168.' });
    }
    expiresAt = new Date(Date.now() + n * 3600000).toISOString();
  } else {
    // Default expiry: 24 hours.
    expiresAt = new Date(Date.now() + 24 * 3600000).toISOString();
  }

  // Prevent creating another preview if one is already pending/processing/ready/validated
  // for the same faculty member — this avoids duplicate abandoned work without breaking
  // the ability to create new previews after an old one is resolved.
  const existingActive = db.prepare(
    `SELECT id FROM student_import_previews WHERE creator_id = ? AND status IN ('pending','processing','ready','validated') ORDER BY id DESC LIMIT 1`
  ).get(req.admin.id);
  if (existingActive) {
    return res.status(409).json({
      error: 'An active preview already exists for this faculty member.',
      existing_preview_id: existingActive.id,
    });
  }

  const result = db.prepare(
    `INSERT INTO student_import_previews (creator_id, filename, source_format, status, mode, expires_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`
  ).run(req.admin.id, normalizedFilename, normalizedSourceFormat, normalizedMode, expiresAt);

  const previewId = result.lastInsertRowid;

  logActivity('admin', 'STUDENT_IMPORT_PREVIEW_CREATED', `preview_id=${previewId}, filename=${normalizedFilename}, source_format=${normalizedSourceFormat}`, req.ip);

  // A new preview means a fresh start: sweep staged files that belong to
  // expired or cancelled previews so they are not left behind. Best effort; a
  // cleanup failure must never block preview creation.
  try { sweepImportStaging({ db }); } catch (_) { /* cleanup is best effort */ }

  res.status(201).json({
    preview_id: previewId,
    filename: normalizedFilename,
    source_format: normalizedSourceFormat,
    mode: normalizedMode,
    status: 'pending',
    expires_at: expiresAt,
    summary: { total_rows: 0, valid_rows: 0, invalid_rows: 0, skipped_rows: 0, requires_correction: 0 },
  });
});

// GET /api/admin/students/import/preview/:previewId
register('get', '/preview/:previewId', 'read preview', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const previewId = parseInt(req.params.previewId, 10);
  if (!Number.isInteger(previewId) || previewId < 1) {
    return res.status(400).json({ error: 'Invalid preview ID.' });
  }

  const preview = db.prepare(
    `SELECT id, creator_id, filename, source_format, status, mode, import_mode, expires_at, confirmed_at, created_at,
            validated_at, result_summary, import_id,
            summary_total_rows, summary_valid_rows, summary_invalid_rows, summary_skipped_rows, summary_requires_correction
     FROM student_import_previews WHERE id = ?`
  ).get(previewId);

  if (!preview) {
    return res.status(404).json({ error: 'Preview not found.' });
  }
  if (preview.creator_id !== req.admin.id) {
    return res.status(403).json({ error: 'You do not own this preview.' });
  }

  if (preview.status === 'expired') {
    return res.status(410).json({ error: 'This preview has expired.', preview: toPreviewBody(preview) });
  }

  res.json({ preview: toPreviewBody(preview) });
});

// PUT /api/admin/students/import/preview/:previewId
register('put', '/preview/:previewId', 'update preview', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const previewId = parseInt(req.params.previewId, 10);
  if (!Number.isInteger(previewId) || previewId < 1) {
    return res.status(400).json({ error: 'Invalid preview ID.' });
  }

  const preview = db.prepare(
    `SELECT id, creator_id, filename, source_format, status, mode, import_mode, expires_at, confirmed_at, created_at, validated_at FROM student_import_previews WHERE id = ?`
  ).get(previewId);

  if (!preview) {
    return res.status(404).json({ error: 'Preview not found.' });
  }
  if (preview.creator_id !== req.admin.id) {
    return res.status(403).json({ error: 'You do not own this preview.' });
  }
  if (preview.status === 'expired') {
    return res.status(410).json({ error: 'This preview has expired.' });
  }
  if (preview.status === 'confirmed') {
    return res.status(409).json({ error: 'This preview has already been confirmed and cannot be modified.' });
  }
  if (preview.status === 'processing' || preview.status === 'validated') {
    return res.status(409).json({ error: 'This preview is not in a modifiable state.' });
  }

  const { filename, source_format, mode, expires_in_hours } = req.body || {};
  if (filename !== undefined) {
    if (typeof filename !== 'string' || !filename.trim()) {
      return res.status(400).json({ error: 'filename must be a non-empty string.' });
    }
  }
  if (source_format !== undefined) {
    if (typeof source_format !== 'string' || !['csv','xlsx','xls','pdf','unknown'].includes(source_format.toLowerCase())) {
      return res.status(400).json({ error: 'source_format must be one of: csv, xlsx, xls, pdf, unknown.' });
    }
  }
  if (mode !== undefined) {
    if (typeof mode !== 'string' || mode.toLowerCase() !== 'import') {
      return res.status(400).json({ error: 'mode must be import.' });
    }
  }
  if (expires_in_hours !== undefined) {
    const n = Number(expires_in_hours);
    if (!Number.isFinite(n) || n < 1 || n > 168) {
      return res.status(400).json({ error: 'expires_in_hours must be a number between 1 and 168.' });
    }
  }

  db.prepare(
    `UPDATE student_import_previews SET filename = ?, source_format = ?, mode = ?, expires_at = ?
     WHERE id = ?`
  ).run(
    filename !== undefined ? filename.trim() : preview.filename,
    source_format !== undefined ? source_format.toLowerCase() : preview.source_format,
    mode !== undefined ? 'import' : preview.mode,
    expires_in_hours !== undefined ? new Date(Date.now() + Number(expires_in_hours) * 3600000).toISOString() : preview.expires_at,
    previewId
  );

  logActivity('admin', 'STUDENT_IMPORT_PREVIEW_UPDATED', `preview_id=${previewId}`, req.ip);

  const refreshed = db.prepare(
    `SELECT id, creator_id, filename, source_format, status, mode, import_mode, expires_at, confirmed_at, created_at,
            validated_at, result_summary, import_id,
            summary_total_rows, summary_valid_rows, summary_invalid_rows, summary_skipped_rows, summary_requires_correction
     FROM student_import_previews WHERE id = ?`
  ).get(previewId);

  res.json({ preview: toPreviewBody(refreshed) });
});


// POST /api/admin/students/import/preview/:previewId/validate
// Row-level validation against the current database state (M2.2.3). Can be run
// repeatedly; corrections and exclusions are preserved.
register('post', '/preview/:previewId/validate', 'validate preview', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);
  if (loaded.preview.status === 'confirmed') {
    return res.status(409).json({ error: 'This preview has already been confirmed.' });
  }
  if (loaded.preview.status === 'cancelled') {
    return res.status(409).json({ error: 'This preview was cancelled.', code: 'PREVIEW_CANCELLED' });
  }

  const columns = readColumns(db, previewId);
  if (columns.length === 0) {
    // Lifecycle-only validation (no source uploaded yet): keeps the preview
    // state machine usable without inventing row data.
    const counts = computeSummary(db, previewId);
    db.prepare("UPDATE student_import_previews SET status = 'validated', validated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), previewId);
    const refreshed = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
    return res.json({
      preview: toPreviewBody(refreshed),
      summary: {
        total_rows: counts.total_rows,
        valid_rows: counts.valid_rows,
        warning_rows: 0,
        invalid_rows: counts.invalid_rows,
        excluded_rows: counts.skipped_rows,
        duplicate_admission_rows: 0,
        existing_student_rows: 0,
        new_student_rows: 0,
        missing_required_mappings: ['admission_number', 'surname', 'first_name'],
      },
      impact: impactSummary(db, refreshed, refreshed.import_mode),
      rows: [],
    });
  }

  const { preview, summary } = validatePreview(db, previewId);
  syncPreviewSummary(db, previewId, summary);

  logActivity('admin', 'STUDENT_IMPORT_PREVIEW_VALIDATED', `preview_id=${previewId}, total=${summary.total_rows}, valid=${summary.valid_rows}, warning=${summary.warning_rows}, invalid=${summary.invalid_rows}, excluded=${summary.excluded_rows}`, req.ip);

  res.json({
    preview: toPreviewBody(preview),
    summary,
    impact: impactSummary(db, preview, preview.import_mode),
    rows: previewRows(db, previewId).slice(0, 50),
  });
});

// GET /api/admin/students/import/preview/:previewId/rows
register('get', '/preview/:previewId/rows', 'read rows', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });
  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);

  const filter = String(req.query.status || '').toLowerCase();
  const allowedFilters = ['valid', 'invalid', 'warning', 'excluded'];
  if (filter && !allowedFilters.includes(filter)) {
    return res.status(400).json({ error: `status must be one of: ${allowedFilters.join(', ')}.` });
  }
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.page_size, 10) || 100));

  let rows = previewRows(db, previewId);
  if (filter === 'valid') rows = rows.filter((r) => r.status === 'valid');
  if (filter === 'invalid') rows = rows.filter((r) => r.status === 'invalid');
  if (filter === 'warning') rows = rows.filter((r) => r.status === 'valid' && r.warnings.length > 0);
  if (filter === 'excluded') rows = rows.filter((r) => r.excluded);

  const total = rows.length;
  res.json({
    preview_id: previewId,
    mode: loaded.preview.import_mode,
    page,
    page_size: pageSize,
    total,
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
  });
});

// PUT /api/admin/students/import/preview/:previewId/rows/:rowNumber
// Faculty correction. The source row is preserved; the correction is appended
// to the row's history and replayed during validation.
register('put', '/preview/:previewId/rows/:rowNumber', 'correct row', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const previewId = parsePreviewId(req.params.previewId);
  const rowNumber = parseInt(req.params.rowNumber, 10);
  if (!previewId || !Number.isInteger(rowNumber)) return res.status(400).json({ error: 'Invalid preview or row identifier.' });

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);
  if (loaded.preview.status === 'confirmed') {
    return res.status(409).json({ error: 'This preview has already been confirmed.' });
  }

  const row = db.prepare('SELECT id, row_number, corrections, excluded FROM student_import_preview_rows WHERE preview_id = ? AND row_number = ?').get(previewId, rowNumber);
  if (!row) return res.status(404).json({ error: 'Row not found in this preview.' });
  if (row.excluded) return res.status(409).json({ error: 'Restore the row before correcting it.', code: 'ROW_EXCLUDED' });

  const body = req.body || {};
  const values = body.values || {};
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return res.status(400).json({ error: 'Provide a values object of field → corrected value.', code: 'INVALID_CORRECTION' });
  }

  const { knownDestinations } = require('../../services/studentImportValidation');
  const allowed = new Set([...knownDestinations(), 'class_id', 'section_id']);
  const unknown = Object.keys(values).filter((field) => !allowed.has(field));
  if (unknown.length > 0) {
    return res.status(400).json({ error: `Unknown field(s): ${unknown.join(', ')}.`, code: 'UNKNOWN_FIELD' });
  }

  const patch = {};
  for (const [field, value] of Object.entries(values)) {
    if (field === 'class_id' || field === 'section_id') {
      const id = value === null || value === '' ? null : Number(value);
      if (id !== null && (!Number.isInteger(id) || id < 1)) return res.status(400).json({ error: `${field} must be a positive integer or null.` });
      if (field === 'class_id') {
        const cls = id === null ? null : db.prepare('SELECT id, name FROM classes WHERE id = ?').get(id);
        if (id !== null && !cls) return res.status(400).json({ error: 'Unknown class.', code: 'UNKNOWN_CLASS' });
        patch.class = cls ? cls.name : null;
      } else {
        const section = id === null ? null : db.prepare('SELECT id, class_id, name FROM sections WHERE id = ?').get(id);
        if (id !== null && !section) return res.status(400).json({ error: 'Unknown section.', code: 'UNKNOWN_SECTION' });
        patch.section = section ? section.name : null;
      }
      continue;
    }
    patch[field] = value === null || value === undefined ? null : String(value).slice(0, 200);
  }

  const history = parseWarnings(row.corrections);
  history.push({ at: new Date().toISOString(), by: req.admin.id, values: patch });

  const { validatePreview: runValidation, impactSummary: computeImpact } = require('../../services/studentImportValidation');
  db.transaction(() => {
    db.prepare('UPDATE student_import_preview_rows SET corrections = ?, excluded = 0 WHERE id = ?').run(JSON.stringify(history), row.id);
    const result = runValidation(db, previewId);
    syncPreviewSummary(db, previewId, result.summary);
  })();

  logActivity('admin', 'STUDENT_IMPORT_ROW_CORRECTED', `preview_id=${previewId}, row=${rowNumber}, fields=${Object.keys(patch).join(',')}`, req.ip);

  const refreshed = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
  res.json({
    preview: toPreviewBody(refreshed),
    row: previewRows(db, previewId).find((r) => r.row_number === rowNumber) || null,
    impact: computeImpact(db, refreshed, refreshed.import_mode),
  });
});

// POST /api/admin/students/import/preview/:previewId/rows/:rowNumber/(exclude|include)
for (const action of ['exclude', 'include']) {
  register('post', `/preview/:previewId/rows/:rowNumber/${action}`, `${action} row`, (req, res) => {
    let db;
    try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }
    const previewId = parsePreviewId(req.params.previewId);
    const rowNumber = parseInt(req.params.rowNumber, 10);
    if (!previewId || !Number.isInteger(rowNumber)) return res.status(400).json({ error: 'Invalid preview or row identifier.' });

    const loaded = loadOwnedPreview(db, previewId, req.admin.id);
    if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);
    if (loaded.preview.status === 'confirmed') return res.status(409).json({ error: 'This preview has already been confirmed.' });

    const row = db.prepare('SELECT id FROM student_import_preview_rows WHERE preview_id = ? AND row_number = ?').get(previewId, rowNumber);
    if (!row) return res.status(404).json({ error: 'Row not found in this preview.' });

    const { validatePreview: runValidation, impactSummary: computeImpact } = require('../../services/studentImportValidation');
    db.transaction(() => {
      db.prepare('UPDATE student_import_preview_rows SET excluded = ? WHERE id = ?').run(action === 'exclude' ? 1 : 0, row.id);
      const result = runValidation(db, previewId);
      syncPreviewSummary(db, previewId, result.summary);
    })();

    logActivity('admin', `STUDENT_IMPORT_ROW_${action.toUpperCase()}D`, `preview_id=${previewId}, row=${rowNumber}`, req.ip);
    const refreshed = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
    res.json({
      preview: toPreviewBody(refreshed),
      row: previewRows(db, previewId).find((r) => r.row_number === rowNumber) || null,
      impact: computeImpact(db, refreshed, refreshed.import_mode),
    });
  });
}

// PUT /api/admin/students/import/preview/:previewId/mode
register('put', '/preview/:previewId/mode', 'set import mode', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);
  if (loaded.preview.status === 'confirmed') return res.status(409).json({ error: 'This preview has already been confirmed.' });

  const mode = String((req.body || {}).mode || '').toLowerCase();
  if (!MODES.includes(mode)) {
    return res.status(400).json({ error: 'mode must be add_only, update_only or add_update.', code: 'INVALID_MODE' });
  }
  db.prepare('UPDATE student_import_previews SET import_mode = ? WHERE id = ?').run(mode, previewId);
  const refreshed = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
  res.json({ preview: toPreviewBody(refreshed), impact: impactSummary(db, refreshed, mode) });
});

// GET /api/admin/students/import/preview/:previewId/summary?mode=
register('get', '/preview/:previewId/summary', 'read import summary', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);

  const mode = req.query.mode ? String(req.query.mode).toLowerCase() : loaded.preview.import_mode;
  if (!MODES.includes(mode)) return res.status(400).json({ error: 'mode must be add_only, update_only or add_update.', code: 'INVALID_MODE' });

  res.json({
    preview: toPreviewBody(loaded.preview),
    impact: impactSummary(db, loaded.preview, mode),
    classes: db.prepare('SELECT id, name FROM classes ORDER BY name').all(),
    section_support: require('../../services/studentImportValidation').supportsSections(db),
    sections: require('../../services/studentImportValidation').supportsSections(db)
      ? db.prepare('SELECT id, class_id, name FROM sections ORDER BY name').all()
      : [],
  });
});

// POST /api/admin/students/import/preview/:previewId/confirm
// Explicit, idempotent confirmation (M2.2.5).
register('post', '/preview/:previewId/confirm', 'confirm import', async (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  const {
    confirmImport,
    confirmationKeyFrom,
  } = require('../../services/studentImportCommit');

  const body = req.body || {};
  if (body.confirm !== true) {
    return res.status(400).json({ error: 'Confirmation must be explicit: send { "confirm": true }.', code: 'CONFIRMATION_REQUIRED' });
  }

  beginImport(previewId);
  try {
    const { statusCode, body: payload } = await confirmImport(db, {
      previewId,
      adminId: req.admin.id,
      mode: String(body.mode || '').toLowerCase() || undefined,
      idempotencyKey: confirmationKeyFrom(req),
      ip: req.ip,
      logger: console,
    });
    res.status(statusCode).json(payload);
  } finally {
    endImport(previewId);
  }
});

// POST /api/admin/students/import/preview/:previewId/cancel
// Safe cancellation of an in-progress preview (RISK-4).
register('post', '/preview/:previewId/cancel', 'cancel preview', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  const preview = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
  if (!preview) return res.status(404).json({ error: 'Preview not found.' });
  if (preview.creator_id !== req.admin.id) return res.status(403).json({ error: 'You do not own this preview.' });
  if (isPreviewConfirming(previewId)) {
    return res.status(409).json({ error: 'Cannot cancel an import while it is being confirmed.', code: 'CONFIRM_IN_PROGRESS' });
  }
  if (preview.status === 'confirmed') {
    return res.status(409).json({ error: 'This preview has already been confirmed and cannot be cancelled.', code: 'ALREADY_CONFIRMED' });
  }
  if (preview.status === 'cancelled') {
    // Idempotent repeated cancellation.
    try { removeStagedFile(db, preview); } catch (_) { /* best effort */ }
    return res.json({ preview_id: preview.id, status: 'cancelled', cancelled: true, replayed: true });
  }

  try { removeStagedFile(db, preview); } catch (_) { /* best effort */ }
  db.prepare("UPDATE student_import_previews SET status = 'cancelled' WHERE id = ?").run(preview.id);
  try { logActivity('admin', 'STUDENT_IMPORT_CANCELLED', `preview_id=${preview.id}`, req.ip, db); } catch (_) {}
  const updated = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(preview.id);
  res.json({ preview_id: updated.id, status: updated.status, cancelled: true });
});

// GET /api/admin/students/import/preview/:previewId/result
// Review a completed import (and its run record).
register('get', '/preview/:previewId/result', 'read import result', (req, res) => {
  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  const preview = db.prepare('SELECT * FROM student_import_previews WHERE id = ?').get(previewId);
  if (!preview) return res.status(404).json({ error: 'Preview not found.' });
  if (preview.creator_id !== req.admin.id) return res.status(403).json({ error: 'You do not own this preview.' });

  // Failed attempts are kept for the audit trail, so prefer the completed run.
  const run = db.prepare(
    "SELECT * FROM student_import_runs WHERE preview_id = ? ORDER BY (status = 'completed') DESC, id DESC LIMIT 1"
  ).get(previewId);
  if (!run && preview.status !== 'confirmed') {
    return res.status(404).json({ error: 'This import has not been confirmed yet.', code: 'NOT_CONFIRMED' });
  }
  const { runPayload } = require('../../services/studentImportCommit');
  res.json({
    preview: toPreviewBody(preview),
    result: run ? runPayload(run) : null,
    summary: safeParseObject(preview.result_summary),
  });
});

// -------------------- M2.2.2 — file source, extraction and column mapping --------------------

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(String(file.originalname || '')).toLowerCase();
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return cb(new ExtractionError(415, 'UNSUPPORTED_FORMAT', 'Unsupported file type. Upload a .csv, .xlsx or text-based .pdf file.'));
    }
    cb(null, true);
  },
});

function uploadSingle(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `File is too large. The maximum upload size is ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`,
          code: 'FILE_TOO_LARGE',
        });
      }
      return res.status(400).json({ error: 'Upload failed. Send exactly one file in the "file" field.', code: err.code });
    }
    if (err instanceof ExtractionError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return res.status(400).json({ error: 'Upload failed.', code: 'UPLOAD_FAILED' });
  });
}

function parsePreviewId(raw) {
  const id = parseInt(raw, 10);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// POST /api/admin/students/import/preview/:previewId/source
// Upload a CSV/XLSX/text-PDF, extract the table and propose a column mapping.
register('post', '/preview/:previewId/source', 'upload source', uploadSingle, async (req, res) => {
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);
  const { preview } = loaded;

  if (preview.status === 'confirmed') {
    return res.status(409).json({ error: 'This preview is no longer accepting a source file.', code: 'PREVIEW_LOCKED' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Attach the student data file in the "file" field.', code: 'NO_FILE' });
  }

  let table;
  try {
    table = await extractTable({
      filename: req.file.originalname,
      buffer: req.file.buffer,
      sheet: req.body ? req.body.sheet : undefined,
    });
  } catch (err) {
    if (err instanceof ExtractionError) {
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return res.status(400).json({ error: 'The uploaded file could not be read.', code: 'EXTRACTION_FAILED' });
  }

  const fields = supportedFields(db);
  const columns = suggestMapping(table.headers, fields);
  const displayName = safeDisplayName(req.file.originalname);
  const extension = path.extname(displayName).toLowerCase();
  const stagedRelative = path.join(String(previewId), `${crypto.randomUUID()}${extension}`);
  const absoluteStaged = stagedFilePath(db, stagedRelative);

  try {
    fs.mkdirSync(path.dirname(absoluteStaged), { recursive: true, mode: 0o700 });
    fs.writeFileSync(absoluteStaged, req.file.buffer, { mode: 0o600 });
  } catch (err) {
    return res.status(500).json({ error: 'The upload could not be stored. Please try again.', code: 'STORAGE_FAILED' });
  }

  try {
    const previous = preview.staged_file_name;
    const write = db.transaction(() => {
      db.prepare('DELETE FROM student_import_preview_columns WHERE preview_id = ?').run(previewId);
      db.prepare('DELETE FROM student_import_preview_rows WHERE preview_id = ?').run(previewId);

      const insertColumn = db.prepare(
        'INSERT INTO student_import_preview_columns (preview_id, ordinal, source_header, destination_field, duplicate_header) VALUES (?, ?, ?, ?, ?)'
      );
      for (const column of columns) {
        insertColumn.run(previewId, column.ordinal, column.source_header, column.destination_field, column.duplicate_header ? 1 : 0);
      }

      const insertRow = db.prepare(
        `INSERT INTO student_import_preview_rows (preview_id, row_number, source_values, mapped_values, excluded, validation_status)
         VALUES (?, ?, ?, NULL, 0, 'pending')`
      );
      table.dataRows.forEach((values, index) => {
        insertRow.run(previewId, index + 2, JSON.stringify(values));
      });

      db.prepare(
        `UPDATE student_import_previews
            SET filename = ?, source_format = ?, source_file_name = ?, source_size_bytes = ?, source_checksum = ?,
                source_sheet = ?, staged_file_name = ?, summary_total_rows = ?,
                extraction_warnings = ?, source_text_preview = ?
          WHERE id = ?`
      ).run(
        displayName,
        table.format,
        displayName,
        req.file.size,
        table.checksum,
        table.selected_sheet || null,
        stagedRelative.split(path.sep).join('/'),
        table.dataRows.length,
        JSON.stringify(table.warnings || []),
        table.source_text_preview || null,
        previewId
      );
    });
    write();
    if (previous && previous !== stagedRelative.split(path.sep).join('/')) {
      try { fs.unlinkSync(stagedFilePath(db, previous)); } catch (err) { /* best effort */ }
    }
  } catch (err) {
    try { fs.unlinkSync(absoluteStaged); } catch (cleanupError) { /* best effort */ }
    return res.status(500).json({ error: 'The extracted data could not be saved.', code: 'STAGING_FAILED' });
  }

  logActivity('admin', 'STUDENT_IMPORT_SOURCE_EXTRACTED',
    `preview_id=${previewId}, format=${table.format}, rows=${table.dataRows.length}, columns=${columns.length}`, req.ip);

  const refreshed = db.prepare(
    `SELECT id, creator_id, filename, source_format, status, mode, expires_at, source_file_name, source_size_bytes,
            source_checksum, source_sheet, staged_file_name, summary_total_rows,
            extraction_warnings, source_text_preview
       FROM student_import_previews WHERE id = ?`
  ).get(previewId);

  const withSamples = columns.map((column) => ({
    ...column,
    sample_values: table.dataRows.slice(0, 3).map((row) => (row[column.ordinal] === undefined ? '' : row[column.ordinal])),
  }));

  const payload = mappingPayload(db, refreshed, columns);
  res.status(201).json({
    ...payload,
    source: {
      ...payload.source,
      sheets: table.sheets || undefined,
      pages: table.pages === undefined ? undefined : table.pages,
      max_rows: MAX_ROWS,
    },
    columns: withSamples,
  });
});

// GET /api/admin/students/import/preview/:previewId/source
// Reopen a persisted extraction (survives server restart) and its mapping state.
register('get', '/preview/:previewId/source', 'read source', (req, res) => {
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);

  const columns = readColumns(db, previewId);
  if (columns.length === 0) {
    return res.status(404).json({ error: 'No source file has been uploaded for this preview.', code: 'NO_SOURCE' });
  }

  const rowRecords = db.prepare(
    'SELECT row_number, source_values FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number ASC LIMIT 5'
  ).all(previewId);
  const sampleRows = rowRecords.map((row) => {
    let values = [];
    try { values = JSON.parse(row.source_values); } catch (err) { values = []; }
    return { row_number: row.row_number, values };
  });

  res.json({ ...mappingPayload(db, loaded.preview, columns), sample_rows: sampleRows });
});

// PUT /api/admin/students/import/preview/:previewId/mapping
// Manual mapping update. Duplicate destinations and unknown fields are refused;
// unmapped source columns are preserved, never dropped.
register('put', '/preview/:previewId/mapping', 'update mapping', (req, res) => {
  const previewId = parsePreviewId(req.params.previewId);
  if (!previewId) return res.status(400).json({ error: 'Invalid preview ID.' });

  let db;
  try { db = getDb(); } catch (e) { return res.status(501).json({ error: 'Import preview infrastructure is not initialized.' }); }

  const loaded = loadOwnedPreview(db, previewId, req.admin.id);
  if (loaded.error) return res.status(loaded.error.status).json(loaded.error.body);

  if (loaded.preview.status === 'confirmed') {
    return res.status(409).json({ error: 'This preview has already been confirmed and cannot be re-mapped.', code: 'PREVIEW_LOCKED' });
  }

  const existing = readColumns(db, previewId);
  if (existing.length === 0) {
    return res.status(404).json({ error: 'No source file has been uploaded for this preview.', code: 'NO_SOURCE' });
  }

  const body = req.body || {};
  const requested = Array.isArray(body.columns) ? body.columns : body.mapping;
  if (!Array.isArray(requested)) {
    return res.status(400).json({ error: 'Provide a columns array of { ordinal, destination_field } objects.', code: 'INVALID_MAPPING' });
  }

  const fields = supportedFields(db);
  const headers = existing.map((c) => ({ ordinal: c.ordinal, source_header: c.source_header, duplicate_header: c.duplicate_header }));
  const { columns, errors } = validateMapping(headers, requested, fields);
  if (errors.length > 0) {
    return res.status(400).json({ error: 'The mapping is invalid.', code: 'INVALID_MAPPING', details: errors });
  }

  const update = db.transaction(() => {
    const statement = db.prepare('UPDATE student_import_preview_columns SET destination_field = ? WHERE preview_id = ? AND ordinal = ?');
    for (const column of columns) {
      statement.run(column.destination_field, previewId, column.ordinal);
    }
  });
  update();

  logActivity('admin', 'STUDENT_IMPORT_MAPPING_UPDATED', `preview_id=${previewId}, columns=${columns.length}`, req.ip);

  const refreshed = db.prepare(
    `SELECT id, creator_id, filename, source_format, status, mode, expires_at, source_file_name, source_size_bytes,
            source_checksum, source_sheet, staged_file_name, summary_total_rows,
            extraction_warnings, source_text_preview
       FROM student_import_previews WHERE id = ?`
  ).get(previewId);

  res.json(mappingPayload(db, refreshed, columns));
});

function toPreviewBody(preview) {
  return {
    preview_id: preview.id,
    creator_id: preview.creator_id,
    filename: preview.filename,
    source_format: preview.source_format,
    status: preview.status,
    mode: preview.mode,
    import_mode: preview.import_mode || 'add_only',
    expires_at: preview.expires_at,
    validated_at: preview.validated_at || null,
    confirmed_at: preview.confirmed_at || null,
    import_id: preview.import_id || null,
    result_summary: preview.result_summary ? safeParseObject(preview.result_summary) : null,
    created_at: preview.created_at,
    summary: {
      total_rows: preview.summary_total_rows ?? 0,
      valid_rows: preview.summary_valid_rows ?? 0,
      invalid_rows: preview.summary_invalid_rows ?? 0,
      skipped_rows: preview.summary_skipped_rows ?? 0,
      requires_correction: preview.summary_requires_correction ?? 0,
      extracted_rows: preview.summary_total_rows ?? 0,
    },
  };
}

function safeParseObject(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (_) {
    return null;
  }
}

function previewRows(db, previewId) {
  return db.prepare('SELECT * FROM student_import_preview_rows WHERE preview_id = ? ORDER BY row_number').all(previewId).map((row) => ({
    row_number: row.row_number,
    source_row_number: row.source_row_number || row.row_number,
    source_values: parseWarnings(row.source_values),
    values: row.normalized_values ? safeParseObject(row.normalized_values) : null,
    errors: parseWarnings(row.field_errors),
    warnings: parseWarnings(row.field_warnings),
    excluded: !!row.excluded,
    status: row.excluded ? 'excluded' : (row.validation_status === 'invalid' ? 'invalid' : 'valid'),
    matched_student_id: row.matched_student_id || null,
    corrections: parseWarnings(row.corrections),
    validated_at: row.validation_updated_at || null,
  }));
}

function syncPreviewSummary(db, previewId, summary) {
  db.prepare(
    `UPDATE student_import_previews SET summary_total_rows = ?, summary_valid_rows = ?, summary_invalid_rows = ?,
            summary_skipped_rows = ?, summary_requires_correction = ? WHERE id = ?`
  ).run(
    summary.total_rows,
    summary.valid_rows,
    summary.invalid_rows,
    summary.excluded_rows,
    summary.invalid_rows,
    previewId
  );
}

// Final error boundary for this router: covers middleware failures (including
// multer) and anything that bypassed a handler wrapper. Always JSON, never a
// stack trace or internal detail.
router.use((err, req, res, next) => {
  logImportError(err, 'import route middleware');
  if (res.headersSent) return next(err);
  res.status(500).json({
    error: 'The import operation could not be completed. Please try again.',
    code: 'INTERNAL_ERROR',
  });
});

module.exports = router;
