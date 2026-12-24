const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Regression: existing DBs created before PDF-flow columns
// (kiosk_devices.system_number/lab_row/lab_seat, exams.flow_state)
// crashed at startup with "no such column: system_number" because
// schema.sql created an index on the new column before db.js ran its
// addColumnIfMissing migrations.
test('startup migration upgrades pre-PDF-flow database', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-old-db-'));
  process.env.CBT_DATA_DIR = dataDir;

  // Simulate old database: kiosk_devices/exams without the new columns.
  const Database = require('better-sqlite3');
  const old = new Database(path.join(dataDir, 'cbt.db'));
  old.exec(`
    CREATE TABLE kiosk_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL UNIQUE,
      hostname TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO kiosk_devices (device_id, hostname) VALUES ('old-pc-1', 'LAB-OLD');
    CREATE TABLE exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      subject_id INTEGER,
      is_published INTEGER NOT NULL DEFAULT 1
    );
    INSERT INTO exams (subject_id) VALUES (NULL);
  `);
  old.close();

  // Startup: schema exec + migrations must not throw.
  const db = require('../src/db/db');

  const kioskCols = db.prepare('PRAGMA table_info(kiosk_devices)').all().map((c) => c.name);
  for (const col of ['system_number', 'lab_row', 'lab_seat']) {
    assert.ok(kioskCols.includes(col), `kiosk_devices.${col} added by migration`);
  }
  const examCols = db.prepare('PRAGMA table_info(exams)').all().map((c) => c.name);
  assert.ok(examCols.includes('flow_state'), 'exams.flow_state added by migration');

  // Unique index created after migration and enforced.
  const idx = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_kiosk_devices_system_number'"
  ).get();
  assert.ok(idx, 'system_number unique index exists');
  db.prepare("UPDATE kiosk_devices SET system_number='PC-001' WHERE device_id='old-pc-1'").run();
  assert.throws(
    () => db.prepare("INSERT INTO kiosk_devices (device_id, system_number) VALUES ('old-pc-2', 'PC-001')").run(),
    /UNIQUE/,
    'duplicate system_number rejected'
  );

  // Legacy published exam backfilled to seating_published.
  const exam = db.prepare('SELECT flow_state FROM exams').get();
  assert.strictEqual(exam.flow_state, 'seating_published');

  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
