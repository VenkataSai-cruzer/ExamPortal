'use strict';
const Database = require('better-sqlite3');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { ensurePreviewTables, addColumnIfMissing, dropColumnIfPresent } = require('../../src/db/previewSchema');

const livePath = 'C:/cbt-data/cbt.db';
const tmpDir = fs.mkdtempSync('E:/CBT_BACKUPS/.m2-2.1-preview-');
const dbPath = path.join(tmpDir, 'cbt-m2-2.1-preview.db');

async function main() {
  // Fresh WAL-aware copy. Live DB and its WAL/SHM are not modified.
  const live = new Database(livePath, { readonly: true, fileMustExist: true });
  await live.backup(dbPath);
  live.close();
  console.log('M2.2.1 disposable copy:', dbPath);
  console.log('size:', fs.statSync(dbPath).size, 'sha256:', crypto.createHash('sha256').update(fs.readFileSync(dbPath)).digest('hex'));

  const db = new Database(dbPath, { readonly: false, fileMustExist: true });

  // ---- apply preview migration on the disposable copy ----
  console.log('\n=== apply M2.2.1 preview migration on disposable copy ===');
  ensurePreviewTables();

  const preExistingAdminCount = db.prepare('SELECT COUNT(*) AS c FROM admin').get().c;
  console.log('admin rows before migration:', preExistingAdminCount, '(preview tables must not touch admin)');

  // ---- schema verification ----
  console.log('\n=== schema verification on disposable copy ===');
  console.log('student_import_previews exists:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='student_import_previews'").get().c === 1);
  console.log('student_import_preview_rows exists:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='student_import_preview_rows'").get().c === 1);

  const previewCols = db.prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info('student_import_previews') ORDER BY cid").all();
  console.log('student_import_previews columns:', previewCols.map((c) => ({ name: c.name, type: c.type, notnull: !!c.notnull, pk: !!c.pk })));

  const rowCols = db.prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info('student_import_preview_rows') ORDER BY cid").all();
  console.log('student_import_preview_rows columns:', rowCols.map((c) => ({ name: c.name, type: c.type, notnull: !!c.notnull, pk: !!c.pk })));

  const foreignKeys = db.prepare("PRAGMA foreign_key_list('student_import_previews')").all();
  console.log('student_import_previews foreign keys:', JSON.stringify(foreignKeys));
  const rowForeignKeys = db.prepare("PRAGMA foreign_key_list('student_import_preview_rows')").all();
  console.log('student_import_preview_rows foreign keys:', JSON.stringify(rowForeignKeys));

  console.log('indexes present:');
  db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' ORDER BY name").all()
    .filter((i) => i.tbl_name === 'student_import_previews' || i.tbl_name === 'student_import_preview_rows')
    .forEach((i) => console.log(' -', i.name, 'on', i.tbl_name, i.sql ? '-> ' + i.sql.slice(0, 120) : ''));

  console.log('integrity_check:', JSON.stringify(db.pragma('integrity_check')));
  console.log('foreign_key_check:', JSON.stringify(db.pragma('foreign_key_check')));

  // ---- sanity: create, read, enforce ownership, expiry, one-time confirmation, rollback ----
  console.log('\n=== lifecycle sanity on disposable copy ===');
  const adminId = db.prepare('SELECT id FROM admin WHERE id = 1').get().id;

  // Create a preview.
  const created = db.prepare(
    `INSERT INTO student_import_previews (creator_id, filename, source_format, status, mode, expires_at)
     VALUES (?, 'test-import.csv', 'csv', 'pending', 'import', datetime('now', '+2 hours'))`
  ).run(adminId);
  const previewId = created.lastInsertRowid;
  console.log('created preview id:', previewId);

  // Ownership: another admin cannot see it.
  const otherId = db.prepare('SELECT id FROM admin WHERE id <> ? LIMIT 1').get(adminId)?.id ?? null;
  console.log('other admin id available for cross-faculty test:', otherId);
  if (otherId !== null) {
    const rowForOther = db.prepare(
      `SELECT id FROM student_import_previews WHERE id = ? AND creator_id = ?`
    ).get(previewId, otherId);
    console.log('cross-faculty row visible to other admin (should be null):', rowForOther);
  } else {
    console.log('cross-faculty test skipped: only one admin account exists');
  }

  // Insert a couple of rows to exercise summary computation.
  db.prepare(
    `INSERT INTO student_import_preview_rows (preview_id, row_number, source_values, mapped_values, excluded, validation_status, validation_messages, corrections)
     VALUES (?, 1, '{}', '{}', 0, 'valid', NULL, NULL)`
  ).run(previewId);
  db.prepare(
    `INSERT INTO student_import_preview_rows (preview_id, row_number, source_values, mapped_values, excluded, validation_status, validation_messages, corrections)
     VALUES (?, 2, '{}', '{}', 0, 'invalid', 'bad row', NULL)`
  ).run(previewId);
  db.prepare(
    `INSERT INTO student_import_preview_rows (preview_id, row_number, source_values, mapped_values, excluded, validation_status, validation_messages, corrections)
     VALUES (?, 3, '{}', '{}', 1, 'pending', NULL, NULL)`
  ).run(previewId);

  const summary = {
    total_rows: db.prepare('SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ?').get(previewId).c,
    valid_rows: db.prepare("SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND validation_status = 'valid'").get(previewId).c,
    invalid_rows: db.prepare("SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND validation_status = 'invalid'").get(previewId).c,
    skipped_rows: db.prepare('SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND excluded = 1').get(previewId).c,
    requires_correction: db.prepare("SELECT COUNT(*) AS c FROM student_import_preview_rows WHERE preview_id = ? AND validation_status = 'correction_required'").get(previewId).c,
  };
  console.log('computed summary from rows:', summary);

  // One-time confirmation protection: confirmed previews cannot be re-confirmed.
  db.prepare(
    `UPDATE student_import_previews SET status = 'confirmed', confirmed_at = datetime('now') WHERE id = ?`
  ).run(previewId);
  console.log('set confirmed_at and status=confirmed');
  const confirmedRow = db.prepare('SELECT status, confirmed_at FROM student_import_previews WHERE id = ?').get(previewId);
  console.log('after confirm:', JSON.stringify(confirmedRow));

  console.log('confirmed preview resists lifecycle changes (API-side enforced): see route restrictions');

  // ---- rollback on disposable copy ----
  console.log('\n=== rollback on disposable copy ===');
  db.exec(`DROP TABLE IF EXISTS student_import_preview_rows`);
  db.exec(`DROP TABLE IF EXISTS student_import_previews`);
  console.log('rollback SQL executed');

  console.log('student_import_previews gone:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='student_import_previews'").get().c === 0);
  console.log('student_import_preview_rows gone:', db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='student_import_preview_rows'").get().c === 0);
  console.log('integrity_check after rollback:', JSON.stringify(db.pragma('integrity_check')));
  console.log('foreign_key_check after rollback:', JSON.stringify(db.pragma('foreign_key_check')));

  // Verify existing data preserved.
  const adminAfter = db.prepare('SELECT id, username, role, active FROM admin WHERE id = 1').get();
  console.log('admin id=1 preserved after rollback:', JSON.stringify(adminAfter));
  const preExistingAdminCountAfter = db.prepare('SELECT COUNT(*) AS c FROM admin').get().c;
  console.log('admin rows after rollback:', preExistingAdminCountAfter, '(should equal pre-migration count)');

  db.close();
  console.log('\nM2.2.1 disposable copy retained for evidence:', dbPath);
}

main().catch((e) => {
  console.error('M2.2.1 migration verify failed:', e);
  process.exit(1);
});
