'use strict';
const db = require('./db');

// M2.2.1 preview staging tables.
// This module is imported only by the preview routes and by disposable-copy
// migration/rollback scripts. It is intentionally NOT imported by db.js so
// the live bootstrap path stays unchanged and M2.1 remains separate.

const CREATE_PRE_VIEW_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS student_import_previews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_id INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  source_format TEXT NOT NULL CHECK (source_format IN ('csv','xlsx','xls','pdf','unknown')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','validated','expired','confirmed','cancelled')),
  mode TEXT NOT NULL DEFAULT 'import' CHECK (mode IN ('import')),
  expires_at TEXT NOT NULL,
  confirmed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  summary_total_rows INTEGER NOT NULL DEFAULT 0,
  summary_valid_rows INTEGER NOT NULL DEFAULT 0,
  summary_invalid_rows INTEGER NOT NULL DEFAULT 0,
  summary_skipped_rows INTEGER NOT NULL DEFAULT 0,
  summary_requires_correction INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS student_import_preview_rows (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preview_id INTEGER NOT NULL REFERENCES student_import_previews(id) ON DELETE CASCADE,
  row_number INTEGER NOT NULL,
  source_values TEXT NOT NULL,
  mapped_values TEXT,
  excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0,1)),
  validation_status TEXT NOT NULL DEFAULT 'pending' CHECK (validation_status IN ('pending','valid','invalid','correction_required')),
  validation_messages TEXT,
  corrections TEXT,
  UNIQUE(preview_id, row_number)
);

CREATE TABLE IF NOT EXISTS student_import_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preview_id INTEGER NOT NULL REFERENCES student_import_previews(id) ON DELETE CASCADE,
  faculty_id INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  confirmation_key TEXT NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS student_import_preview_columns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preview_id INTEGER NOT NULL REFERENCES student_import_previews(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  source_header TEXT NOT NULL DEFAULT '',
  destination_field TEXT,
  duplicate_header INTEGER NOT NULL DEFAULT 0 CHECK (duplicate_header IN (0,1)),
  UNIQUE(preview_id, ordinal)
);

CREATE INDEX IF NOT EXISTS idx_preview_columns_preview ON student_import_preview_columns(preview_id);
CREATE INDEX IF NOT EXISTS idx_import_runs_preview ON student_import_runs(preview_id);
CREATE INDEX IF NOT EXISTS idx_import_runs_key ON student_import_runs(confirmation_key);
CREATE INDEX IF NOT EXISTS idx_preview_rows_preview ON student_import_preview_rows(preview_id);
CREATE INDEX IF NOT EXISTS idx_preview_rows_status ON student_import_preview_rows(preview_id, validation_status);
CREATE INDEX IF NOT EXISTS idx_previews_creator ON student_import_previews(creator_id);
CREATE INDEX IF NOT EXISTS idx_previews_status_expires ON student_import_previews(status, expires_at);
`.trim();

// Idempotent: safe to run on a database that already has the tables.
// Additive staging-table columns introduced by M2.2.2 are applied here so an
// existing staging table (from M2.2.1) can be extended without a production
// schema migration.
function ensurePreviewTables(targetDb) {
  const handle = targetDb || db;
  handle.exec(CREATE_PRE_VIEW_TABLES_SQL);
  const previewColumns = handle.prepare('PRAGMA table_info(student_import_previews)').all().map((c) => c.name);
  const additions = [
    ['source_file_name', 'TEXT'],
    ['source_size_bytes', 'INTEGER'],
    ['source_checksum', 'TEXT'],
    ['source_sheet', 'TEXT'],
    ['staged_file_name', 'TEXT'],
    ['extraction_warnings', 'TEXT'],
    ['source_text_preview', 'TEXT'],
    ['import_mode', "TEXT NOT NULL DEFAULT 'add_only'"],
    ['validated_at', 'TEXT'],
    ['validation_snapshot', 'TEXT'],
    ['confirmed_by', 'INTEGER'],
    ['result_summary', 'TEXT'],
    ['import_id', 'TEXT'],
    ['confirmation_key', 'TEXT'],
  ];
  for (const [column, definition] of additions) {
    if (!previewColumns.includes(column)) {
      handle.exec(`ALTER TABLE student_import_previews ADD COLUMN ${column} ${definition}`);
    }
  }

  // Row-level validation state (M2.2.3). Additive on the staging table only.
  const rowColumns = handle.prepare('PRAGMA table_info(student_import_preview_rows)').all().map((c) => c.name);
  const rowAdditions = [
    ['normalized_values', 'TEXT'],
    ['field_errors', 'TEXT'],
    ['field_warnings', 'TEXT'],
    ['row_action', 'TEXT'],
    ['matched_student_id', 'INTEGER'],
    ['validation_updated_at', 'TEXT'],
    ['source_row_number', 'INTEGER'],
  ];
  for (const [column, definition] of rowAdditions) {
    if (!rowColumns.includes(column)) {
      handle.exec(`ALTER TABLE student_import_preview_rows ADD COLUMN ${column} ${definition}`);
    }
  }
  handle.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_preview_confirmation_key ON student_import_previews(confirmation_key) WHERE confirmation_key IS NOT NULL");

  // M2.2 final remediation: a failed attempt must remain auditable, so a key
  // may appear on several run rows; only a COMPLETED row reserves the key.
  // Older staging tables declared confirmation_key UNIQUE, which would block
  // the second attempt. The reservation is rebuilt here (staging data only).
  const runIndexes = handle.prepare('PRAGMA index_list(student_import_runs)').all();
  const hasLegacyUniqueIndex = runIndexes.some(
    (index) => index.unique && /^sqlite_autoindex_student_import_runs/i.test(String(index.name))
  );
  if (hasLegacyUniqueIndex) {
    rebuildImportRuns(handle);
    // A table rebuild drops its indexes, so recreate the run indexes now.
    handle.exec('CREATE INDEX IF NOT EXISTS idx_import_runs_preview ON student_import_runs(preview_id)');
    handle.exec('CREATE INDEX IF NOT EXISTS idx_import_runs_key ON student_import_runs(confirmation_key)');
  }
  handle.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_import_runs_completed_key ON student_import_runs(confirmation_key) WHERE status = 'completed'");
}

const IMPORT_RUN_COLUMNS = [
  'id', 'preview_id', 'faculty_id', 'mode', 'confirmation_key', 'status',
  'inserted_count', 'updated_count', 'skipped_count', 'excluded_count',
  'failed_count', 'summary', 'error_message', 'started_at', 'completed_at',
];

// Rebuild the staging run table without the legacy UNIQUE(confirmation_key)
// constraint. Only staging rows are touched; student data is never involved.
function rebuildImportRuns(handle) {
  const existing = handle.prepare('PRAGMA table_info(student_import_runs)').all().map((c) => c.name);
  const copyable = IMPORT_RUN_COLUMNS.filter((c) => existing.includes(c));
  const rebuild = handle.transaction(() => {
    handle.exec('DROP TABLE IF EXISTS student_import_runs_rebuild');
    handle.exec(`
CREATE TABLE student_import_runs_rebuild (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  preview_id INTEGER NOT NULL REFERENCES student_import_previews(id) ON DELETE CASCADE,
  faculty_id INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  confirmation_key TEXT NOT NULL,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('completed','failed')),
  inserted_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  excluded_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
    `.trim());
    // attempt_number: later rows for the same key are later attempts.
    handle.exec(
      `INSERT INTO student_import_runs_rebuild (${copyable.join(', ')}, attempt_number)
       SELECT ${copyable.join(', ')},
              (SELECT COUNT(*) FROM student_import_runs r2
                WHERE r2.confirmation_key = student_import_runs.confirmation_key
                  AND r2.id <= student_import_runs.id)
         FROM student_import_runs ORDER BY id`
    );
    handle.exec('DROP TABLE student_import_runs');
    handle.exec('ALTER TABLE student_import_runs_rebuild RENAME TO student_import_runs');
  });
  rebuild();
}

// Lightweight migration helpers used by disposable-copy scripts only.
// They operate on a db handle passed in, so they never touch the live bootstrap.
function addColumnIfMissing(table, column, definition, dbHandle) {
  const cols = dbHandle.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    dbHandle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function dropColumnIfPresent(table, column, dbHandle) {
  const cols = dbHandle.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(column)) {
    dbHandle.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

module.exports = {
  ensurePreviewTables,
  CREATE_PRE_VIEW_TABLES_SQL,
  addColumnIfMissing,
  dropColumnIfPresent,
};
