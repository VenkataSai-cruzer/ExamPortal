const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

// Database lives in backend/data so it's easy to find/back up.
// When packaged with Electron, DATA_DIR is overridden to the app's userData folder.
const DATA_DIR = process.env.CBT_DATA_DIR || path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'cbt.db');

// If a restore was staged via the admin "Restore backup" feature, swap it in now
// (done at startup, before the db is opened, to avoid corrupting a live connection).
const restorePendingPath = DB_PATH + '.restore-pending';
if (fs.existsSync(restorePendingPath)) {
  console.log('Pending database restore detected — applying it now...');
  fs.copyFileSync(restorePendingPath, DB_PATH);
  fs.unlinkSync(restorePendingPath);
  // Clean up any stale WAL/SHM files from the previous database so the restored file loads cleanly
  ['-wal', '-shm'].forEach((suffix) => {
    const p = DB_PATH + suffix;
    if (fs.existsSync(p)) fs.unlinkSync(p);
  });
  console.log('Database restore applied successfully.');
}

// Expose setters so test runners can rebind the database handle used by every
// module that has already cached require('./src/db/db'). This is intentionally
// not part of the production surface; it is only used by disposable-copy
// verification scripts and API test runners.
let dbHandle;
function setDbHandle(h) {
  if (!h || typeof h.prepare !== 'function') throw new Error('setDbHandle requires a valid database handle');
  dbHandle = h;
}

const isNewDb = !fs.existsSync(DB_PATH);

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

// After the real database handle exists, point the rebinding helpers at it so
// they shadow the cached module's prepare/exec/pragma/transaction accessors.
dbHandle = db;

// Run schema (idempotent - uses IF NOT EXISTS everywhere)
const schemaPath = path.join(__dirname, 'schema.sql');
const schema = fs.readFileSync(schemaPath, 'utf8');
db.exec(schema);

// ---- Lightweight migrations for existing databases ----
function addColumnIfMissing(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
addColumnIfMissing('exams', 'results_visibility', "TEXT NOT NULL DEFAULT 'manual'");
addColumnIfMissing('exams', 'results_published', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exams', 'results_published_at', 'TEXT');
addColumnIfMissing('exams', 'is_released', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exams', 'released_at', 'TEXT');
addColumnIfMissing('exams', 'common_ends_at', 'TEXT');
// Per-PC Start Kiosk launch state (queued/sent/received/window_open/
// loading/lobby_ready/failed) + batched dispatch time. Additive only.
addColumnIfMissing('device_commands', 'launch_state', 'TEXT');
addColumnIfMissing('device_commands', 'launch_state_at', 'TEXT');
addColumnIfMissing('device_commands', 'launch_detail', 'TEXT');
addColumnIfMissing('device_commands', 'deliver_at', 'TEXT');
// Rollback: remove adaptive columns added by Milestone 12 (safe, preserves data)
function dropColumnIfPresent(table, column) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}
dropColumnIfPresent('exams', 'adaptive_difficulty');
dropColumnIfPresent('exams', 'initial_difficulty');
dropColumnIfPresent('exams', 'step_up_threshold');
dropColumnIfPresent('exams', 'step_down_threshold');
dropColumnIfPresent('exam_attempts', 'adaptive_state');
dropColumnIfPresent('exam_attempts', 'adaptive_enabled');
addColumnIfMissing('exams', 'description', 'TEXT');
addColumnIfMissing('exams', 'negative_marking', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exam_questions', 'marks', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('attempt_answers', 'client_updated_at', 'TEXT');
addColumnIfMissing('exams', 'adaptive', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('exams', 'is_practice', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('admin', 'totp_secret_enc', 'TEXT');
addColumnIfMissing('admin', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('activity_log', 'prev_hash', 'TEXT');
addColumnIfMissing('activity_log', 'entry_hash', 'TEXT');
addColumnIfMissing('exam_attempts', 'current_difficulty', "TEXT NOT NULL DEFAULT 'easy'");
addColumnIfMissing('exam_attempts', 'difficulty_reached', "TEXT NOT NULL DEFAULT 'easy'");
addColumnIfMissing('attempt_answers', 'locked', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('certificates', 'signature', 'TEXT');
addColumnIfMissing('certificates', 'signed_payload', 'TEXT');
addColumnIfMissing('certificates', 'signing_key_id', 'TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS faculty_subjects (
  admin_id INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (admin_id, subject_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS cctv_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL DEFAULT 'frigate',
  external_id TEXT, camera TEXT, label TEXT NOT NULL, score REAL,
  exam_id INTEGER REFERENCES exams(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source, external_id))`);
addColumnIfMissing('cctv_cameras', 'slot', 'INTEGER');
addColumnIfMissing('cctv_cameras', 'zone_preset', "TEXT NOT NULL DEFAULT 'rows'");
addColumnIfMissing('cctv_events', 'alert_type', 'TEXT');
addColumnIfMissing('cctv_events', 'zone', 'TEXT');
addColumnIfMissing('cctv_events', 'detail', 'TEXT');
addColumnIfMissing('cctv_events', 'person_count', 'INTEGER');
addColumnIfMissing('cctv_events', 'expected_people', 'INTEGER');
addColumnIfMissing('cctv_events', 'snapshot_path', 'TEXT');
addColumnIfMissing('cctv_events', 'acknowledged_at', 'TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS cctv_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sound_enabled INTEGER NOT NULL DEFAULT 1,
  popup_enabled INTEGER NOT NULL DEFAULT 1,
  expected_people_override INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')) )`);
db.prepare('INSERT OR IGNORE INTO cctv_settings (id) VALUES (1)').run();
addColumnIfMissing('cctv_settings', 'native_fps', 'INTEGER NOT NULL DEFAULT 5');
// One-time CCTV setup: remember detection was enabled so it resumes
// automatically on every Teacher/backend start; a deliberate Stop
// clears it. Auto-start setting defaults ON.
addColumnIfMissing('cctv_settings', 'native_enabled', 'INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('cctv_settings', 'native_auto_start', 'INTEGER NOT NULL DEFAULT 1');
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cctv_cameras_slot ON cctv_cameras(slot) WHERE slot IS NOT NULL'); } catch (e) {}
addColumnIfMissing('admin', 'role', "TEXT NOT NULL DEFAULT 'admin'");
addColumnIfMissing('admin', 'active', 'INTEGER NOT NULL DEFAULT 1');

// PDF-spec lifecycle (2026-12-23): Draft -> SeatingPublished -> KioskLobby
// -> Live -> Ended. Backfill from legacy flags once; do NOT auto-release
// published exams on startup, or the kiosk-lobby state would be destroyed.
addColumnIfMissing('exams', 'flow_state', "TEXT NOT NULL DEFAULT 'draft'");
addColumnIfMissing('exams', 'question_delivery', "TEXT NOT NULL DEFAULT 'same'");
addColumnIfMissing('kiosk_devices', 'system_number', 'TEXT');
addColumnIfMissing('kiosk_devices', 'lab_row', 'INTEGER');
addColumnIfMissing('kiosk_devices', 'lab_seat', 'INTEGER');
addColumnIfMissing('kiosk_devices', 'update_status', 'TEXT');
addColumnIfMissing('kiosk_devices', 'protocol_version', 'INTEGER'); // compatibility handshake
addColumnIfMissing('kiosk_devices', 'mac_address', 'TEXT'); // Wake-on-LAN
// Old all-users (per-machine) Student Kiosk copy still present on the PC,
// reported by the agent heartbeat so Laboratory can flag it for removal
// (it causes UAC prompts and duplicate autostart). NULL = not reported yet.
addColumnIfMissing('kiosk_devices', 'legacy_copy', 'INTEGER');
try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_kiosk_devices_system_number ON kiosk_devices(system_number) WHERE system_number IS NOT NULL'); } catch (e) {}
db.prepare(`UPDATE exams SET flow_state = CASE
  WHEN is_released = 1 THEN 'live'
  WHEN is_published = 1 THEN 'seating_published'
  ELSE 'draft' END
  WHERE flow_state = 'draft' AND (is_published = 1 OR is_released = 1)`).run();
// Fallback reassignment quarantines a stuck system for that exam so it is
// not offered again as a spare. Existing DBs need the status CHECK widened.
try {
  const sessionSql = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='device_sessions'"
  ).get()?.sql || '';
  if (sessionSql && !sessionSql.includes("'quarantined'")) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(`CREATE TABLE device_sessions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_id TEXT NOT NULL,
        exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
        student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        assignment_token TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending','active','stopped','expired','quarantined')),
        expires_at TEXT NOT NULL,
        created_by INTEGER REFERENCES admin(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        stopped_at TEXT
      )`);
      db.exec(`INSERT INTO device_sessions_new
        (id, device_id, exam_id, student_id, assignment_token, status, expires_at, created_by, created_at, stopped_at)
        SELECT id, device_id, exam_id, student_id, assignment_token, status, expires_at, created_by, created_at, stopped_at
        FROM device_sessions`);
      db.exec('DROP TABLE device_sessions');
      db.exec('ALTER TABLE device_sessions_new RENAME TO device_sessions');
      db.exec('CREATE INDEX IF NOT EXISTS idx_device_sessions_device ON device_sessions(device_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_device_sessions_exam ON device_sessions(exam_id)');
    })();
    db.pragma('foreign_keys = ON');
  }
} catch (e) {
  try { db.pragma('foreign_keys = ON'); } catch (_) {}
  throw e;
}
addColumnIfMissing('students', 'active', 'INTEGER NOT NULL DEFAULT 1');
try {
  db.exec(`CREATE TABLE IF NOT EXISTS exam_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    attempt_id INTEGER REFERENCES exam_attempts(id) ON DELETE CASCADE,
    student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_exam_events_exam ON exam_events(exam_id, id)');
} catch (e) {}

// Certificate storage + templates
addColumnIfMissing('certificates', 'template_id', 'INTEGER');

// Retention policies table seed (idempotent)
try {
  db.exec(`CREATE TABLE IF NOT EXISTS retention_policies (id INTEGER PRIMARY KEY AUTOINCREMENT, entity TEXT NOT NULL UNIQUE, retention_days INTEGER NOT NULL DEFAULT 365, enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT (datetime('now')))`.trim());
  const seed = db.prepare('INSERT OR IGNORE INTO retention_policies (entity, retention_days) VALUES (?, ?)');
  [['exam_attempts', 365], ['activity_log', 180], ['kiosk_update_results', 90], ['client_sessions', 90]].forEach(([e, d]) => seed.run(e, d));
} catch (e) {}
addColumnIfMissing('certificates', 'file_path', 'TEXT');
addColumnIfMissing('certificates', 'reissued_from', 'INTEGER');

// Milestone 15 on-demand: agent/kiosk version tracking on devices
try {
  addColumnIfMissing('kiosk_devices', 'agent_version', 'TEXT');
  addColumnIfMissing('kiosk_devices', 'kiosk_version', 'TEXT');
  addColumnIfMissing('kiosk_devices', 'approved', 'INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing('exam_attempts', 'device_id', 'TEXT');
  addColumnIfMissing('exam_attempts', 'device_session_id', 'INTEGER');
} catch (e) {}

// Release-time exam snapshots (see utils/examSnapshot.js). Existing
// databases gain the table and the attempt binding column; attempts created
// before this change keep their legacy live-table scoring path.
db.exec(`CREATE TABLE IF NOT EXISTS exam_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')))`);
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_exam_snapshots_exam ON exam_snapshots(exam_id)');
} catch (e) {}
addColumnIfMissing('exam_attempts', 'snapshot_id', 'INTEGER');

// Pause/resume + descriptive manual marking. Descriptive questions keep
// empty options and a dummy correct_option ('A') so existing NOT NULL /
// CHECK constraints and MCQ code paths stay untouched; question_type is
// the source of truth everywhere it matters.
addColumnIfMissing('questions', 'question_type', "TEXT NOT NULL DEFAULT 'mcq'");
addColumnIfMissing('questions', 'model_answer', 'TEXT');
addColumnIfMissing('exams', 'paused_at', 'TEXT');
addColumnIfMissing('exams', 'pause_reason', 'TEXT');
addColumnIfMissing('exam_attempts', 'marking_status', "TEXT NOT NULL DEFAULT 'not_required'");
addColumnIfMissing('exam_attempts', 'total_marks', 'REAL');
addColumnIfMissing('attempt_answers', 'text_answer', 'TEXT');
addColumnIfMissing('attempt_answers', 'manual_marks', 'REAL');
addColumnIfMissing('attempt_answers', 'manual_feedback', 'TEXT');
addColumnIfMissing('attempt_answers', 'marked_by', 'INTEGER');
addColumnIfMissing('attempt_answers', 'marked_at', 'TEXT');

// Lobby identity/attendance (see utils/presence.js). Existing DBs gain
// the table here; fresh DBs already have it from schema.sql.
db.exec(`CREATE TABLE IF NOT EXISTS exam_presence (
  exam_id INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('confirmed','absent')),
  confirmed_at TEXT, absent_at TEXT,
  marked_by INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  device_id TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (exam_id, student_id))`);
try { db.exec('CREATE INDEX IF NOT EXISTS idx_exam_presence_exam ON exam_presence(exam_id, status)'); } catch (e) {}

// Seed the admin account whenever the admin table is EMPTY — not only
// when the DB file is new. A first run that died after creating the
// file (e.g. missing CBT_ADMIN_PASSWORD) or a restored DB with no
// admin rows otherwise left the install with no way to log in, ever:
// isNewDb was false on every later start, so seeding never retried.
// An existing admin row is never touched (env password does not reset
// it). Password must be provided securely via env.
const adminCount = db.prepare('SELECT COUNT(*) AS c FROM admin').get().c;
if (adminCount === 0) {
  const adminUsername = (process.env.CBT_ADMIN_USERNAME || 'admin').trim();
  const adminPassword = process.env.CBT_ADMIN_PASSWORD;
  if (!adminPassword || adminPassword.length < 8) {
    throw new Error('CBT_ADMIN_PASSWORD must be set to a strong password (at least 8 characters) before first run.');
  }
  const hash = bcrypt.hashSync(adminPassword, 10);
  db.prepare(
    `INSERT INTO admin (username, password_hash, full_name, school_name) VALUES (?, ?, ?, ?)`
  ).run(adminUsername, hash, 'Administrator', (process.env.CBT_SCHOOL_NAME || '').trim() || 'My College');

  // Fresh install = clean product: no dummy classes/subjects/students.
  // Faculty creates their own class/subject (or imports) in setup.
  // Starter registry only on a brand-new DB and only when explicitly
  // requested (test harness) — an admin reseed on an existing DB must
  // not inject dummy registry rows into real data.
  if (isNewDb && process.env.CBT_SEED_STARTER === '1') {
    const insertClass = db.prepare(`INSERT OR IGNORE INTO classes (name) VALUES (?)`);
    ['I CSE-A', 'I CSE-B', 'II CSE-A', 'II CSE-B', 'III CSE-A', 'III CSE-B', 'IV CSE-A', 'IV CSE-B', 'III ECE-A', 'III EEE-A', 'III MECH-A', 'III CIVIL-A'].forEach((c) => insertClass.run(c));
    const insertSubject = db.prepare(`INSERT OR IGNORE INTO subjects (name) VALUES (?)`);
    ['Data Structures', 'DBMS', 'Operating Systems', 'Computer Networks', 'OOP through Java', 'Python Programming', 'Machine Learning', 'Engineering Mathematics', 'Digital Electronics', 'Signals and Systems'].forEach((s) => insertSubject.run(s));
  }

  console.log('==============================================');
  console.log(isNewDb ? ' First-time setup complete.' : ' Admin account seeded (admin table was empty).');
  console.log(` Admin login -> username: ${adminUsername}`);
  console.log(' IMPORTANT: Keep this password secure and change it if needed.');
  console.log('==============================================');
}

// Canonical registry: classes/subjects canonical_code + aliases columns,
// deterministic backfill for existing rows, unique code indexes. Runs
// after the first-run seed so seeded classes/subjects get codes too.
require('../services/canonicalRegistry').ensureCanonicalRegistry(db);

module.exports = db;

module.exports.DATA_DIR = DATA_DIR;
module.exports.DB_PATH = DB_PATH;

// Test-only surface: rebind the active database handle used by every module that
// has already cached require('./src/db/db'). Production code should use
// setDbHandle() only at startup.
function currentDbHandle() {
  return dbHandle || db;
}

module.exports.__dbHandle = dbHandle;
module.exports.currentDbHandle = currentDbHandle;
module.exports.setDbHandle = setDbHandle;
