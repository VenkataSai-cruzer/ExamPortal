-- ============================================================
-- CBT Examination System - SQLite Schema
-- ============================================================

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------
-- Administrator (single account, enforced at application level)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,
  role            TEXT NOT NULL DEFAULT 'admin',   -- 'admin' or 'teacher'
  active          INTEGER NOT NULL DEFAULT 1,      -- 1 = active, 0 = deactivated
  full_name       TEXT NOT NULL DEFAULT 'Administrator',
  school_name     TEXT NOT NULL DEFAULT 'My College',
  school_logo     TEXT,                       -- base64 or file path
  totp_secret_enc TEXT,
  totp_enabled    INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------
-- Academic Sessions (e.g. 2025/2026, Term 1)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS academic_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,               -- "2025/2026"
  term            TEXT,                        -- "First Term"
  is_active       INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------
-- Sections (e.g. III CSE-A, II ECE-B)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS classes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE,
  canonical_code  TEXT,                        -- stable registry code, e.g. III-CSE-A
  aliases         TEXT                         -- JSON array of alternate names/codes
);
-- NOTE: unique index on canonical_code is created in db.js after the
-- column migration + backfill (existing DBs predate the column).

-- ---------------------------------------------------------
-- Subjects
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS subjects (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE,
  canonical_code  TEXT,                        -- stable registry code, e.g. DATA-STRUCTURES
  aliases         TEXT                         -- JSON array, e.g. ["DSA"]
);

-- Faculty -> subject assignment (multi-faculty labs)
CREATE TABLE IF NOT EXISTS faculty_subjects (
  admin_id   INTEGER NOT NULL REFERENCES admin(id) ON DELETE CASCADE,
  subject_id INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  PRIMARY KEY (admin_id, subject_id)
);

-- ---------------------------------------------------------
-- Students
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS students (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  admission_number  TEXT NOT NULL UNIQUE,
  surname           TEXT NOT NULL,
  first_name        TEXT NOT NULL,
  other_name        TEXT,
  class_id          INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  password_hash     TEXT NOT NULL,             -- defaults to hashed surname
  password_reset    INTEGER NOT NULL DEFAULT 0, -- 1 if admin has manually reset it
  active            INTEGER NOT NULL DEFAULT 1,  -- 1 = active, 0 = deactivated
  active_token       TEXT,                      -- current session token (single-login enforcement)
  active_login_at    TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);

-- ---------------------------------------------------------
-- Questions
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS questions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_id      INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  class_id        INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  question_text   TEXT NOT NULL,
  option_a        TEXT NOT NULL,
  option_b        TEXT NOT NULL,
  option_c        TEXT NOT NULL,
  option_d        TEXT NOT NULL,
  correct_option  TEXT NOT NULL CHECK (correct_option IN ('A','B','C','D')),
  question_type   TEXT NOT NULL DEFAULT 'mcq' CHECK (question_type IN ('mcq','descriptive')),
  model_answer    TEXT,                       -- descriptive only; teacher marking guide, never sent to students
  difficulty      TEXT DEFAULT 'medium' CHECK (difficulty IN ('easy','medium','hard')),
  image_path      TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_questions_subject ON questions(subject_id);
CREATE INDEX IF NOT EXISTS idx_questions_class ON questions(class_id);

-- ---------------------------------------------------------
-- Exams
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS exams (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  external_ref        TEXT,
  title               TEXT NOT NULL,
  subject_id          INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
  class_id            INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  session_id          INTEGER REFERENCES academic_sessions(id) ON DELETE SET NULL,
  scheduled_date      TEXT NOT NULL,           -- 'YYYY-MM-DD'
  scheduled_time      TEXT NOT NULL,           -- 'HH:MM'
  duration_minutes    INTEGER NOT NULL DEFAULT 60,
  num_questions       INTEGER NOT NULL DEFAULT 20,
  pass_mark_percent   REAL NOT NULL DEFAULT 50,
  shuffle_questions   INTEGER NOT NULL DEFAULT 1,
  shuffle_options     INTEGER NOT NULL DEFAULT 1,
  instructions        TEXT,
  description         TEXT,
  negative_marking    INTEGER NOT NULL DEFAULT 0,
  adaptive            INTEGER NOT NULL DEFAULT 0,  -- 1 = adaptive difficulty (easy start, step up/down)
  question_delivery   TEXT NOT NULL DEFAULT 'same' CHECK (question_delivery IN ('same','random')),
  is_practice         INTEGER NOT NULL DEFAULT 0,  -- 1 = practice/dry-run, no certificates
  is_published        INTEGER NOT NULL DEFAULT 0,
  published_at        TEXT,
  is_released         INTEGER NOT NULL DEFAULT 0,
  released_at         TEXT,
  results_visibility  TEXT NOT NULL DEFAULT 'manual'
                      CHECK (results_visibility IN ('immediate','manual')),
  results_published   INTEGER NOT NULL DEFAULT 0,
  results_published_at TEXT,
  flow_state          TEXT NOT NULL DEFAULT 'draft'
                      CHECK (flow_state IN ('draft','seating_published','kiosk_lobby','live','ended')),
  paused_at           TEXT,                   -- non-NULL while a live exam is teacher-paused (timer frozen)
  pause_reason        TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_exams_subject ON exams(subject_id);
-- idx_exams_external_ref is created by db.js AFTER the external_ref
-- column migration, so existing DBs (table without the column) boot.
CREATE INDEX IF NOT EXISTS idx_exams_published ON exams(is_published);

-- Which specific questions belong to an exam (fixed pool the exam draws from)
CREATE TABLE IF NOT EXISTS exam_questions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id       INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  question_id   INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  marks         INTEGER NOT NULL DEFAULT 0,
  UNIQUE(exam_id, question_id)
);
-- Release-time snapshot of an exam's config + full question set.
-- Attempts bind to a snapshot (exam_attempts.snapshot_id) so later edits to
-- the question bank or exam config can never change a running/finished attempt.
CREATE TABLE IF NOT EXISTS exam_snapshots (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id     INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  payload     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_exam_snapshots_exam ON exam_snapshots(exam_id);

-- ---------------------------------------------------------
-- Exam Attempts (one per student per exam)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS exam_attempts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id           INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id        INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  question_order    TEXT NOT NULL,            -- JSON array of question_ids in the order shown
  option_order      TEXT,                     -- JSON map: question_id -> [option order]
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at        TEXT NOT NULL,             -- started_at + duration
  submitted_at      TEXT,
  status            TEXT NOT NULL DEFAULT 'in_progress'
                      CHECK (status IN ('in_progress','submitted','auto_submitted','disconnected')),
  score             REAL,
  total_questions   INTEGER,
  correct_count     INTEGER,
  wrong_count       INTEGER,
  skipped_count     INTEGER,
  percentage        REAL,
  passed            INTEGER,
  tab_switch_count  INTEGER NOT NULL DEFAULT 0,
  current_difficulty TEXT NOT NULL DEFAULT 'easy',
  difficulty_reached TEXT NOT NULL DEFAULT 'easy',
  device_id         TEXT,
  device_session_id INTEGER,
  snapshot_id       INTEGER REFERENCES exam_snapshots(id) ON DELETE SET NULL,
  marking_status    TEXT NOT NULL DEFAULT 'not_required'
                      CHECK (marking_status IN ('not_required','pending','complete')),
  total_marks       REAL,
  last_seen_at      TEXT,
  UNIQUE(exam_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_attempts_exam ON exam_attempts(exam_id);

-- Live monitoring event feed (teacher grid / projector mode).
-- Append-only evidence for human review; never automatic punishment.
CREATE TABLE IF NOT EXISTS exam_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id     INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  attempt_id  INTEGER REFERENCES exam_attempts(id) ON DELETE CASCADE,
  student_id  INTEGER REFERENCES students(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  detail      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_exam_events_exam ON exam_events(exam_id, id);

-- Lobby presence/attendance: automatic when the assigned lab PC shows
-- the student's lobby; faculty may mark absent (undoable, never
-- auto-overridden). No row = not in lobby yet. Absent rows are
-- excluded from expected-
-- present counts (CCTV person count, preflight, live summary).
CREATE TABLE IF NOT EXISTS exam_presence (
  exam_id      INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  status       TEXT NOT NULL CHECK (status IN ('confirmed','absent')),
  confirmed_at TEXT,
  absent_at    TEXT,
  marked_by    INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  device_id    TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (exam_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_exam_presence_exam ON exam_presence(exam_id, status);
CREATE INDEX IF NOT EXISTS idx_attempts_student ON exam_attempts(student_id);
CREATE INDEX IF NOT EXISTS idx_attempts_status ON exam_attempts(status);
CREATE INDEX IF NOT EXISTS idx_attempts_expires ON exam_attempts(expires_at, status);
CREATE INDEX IF NOT EXISTS idx_attempts_exam_student ON exam_attempts(exam_id, student_id);

-- Individual answers within an attempt (auto-saved as student progresses)
CREATE TABLE IF NOT EXISTS attempt_answers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id      INTEGER NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  question_id     INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  selected_option TEXT CHECK (selected_option IN ('A','B','C','D', NULL)),
  is_skipped      INTEGER NOT NULL DEFAULT 0,
  is_flagged      INTEGER NOT NULL DEFAULT 0,
  answered_at     TEXT,
  client_updated_at TEXT,
  text_answer       TEXT,                     -- descriptive answer (student-written)
  manual_marks      REAL,                     -- teacher-awarded marks for descriptive; NULL = not yet marked
  manual_feedback   TEXT,
  marked_by         INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  marked_at         TEXT,
  locked            INTEGER NOT NULL DEFAULT 0,  -- adaptive mode: answer finalised
  UNIQUE(attempt_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_answers_attempt ON attempt_answers(attempt_id);
CREATE INDEX IF NOT EXISTS idx_answers_question ON attempt_answers(question_id);

-- ---------------------------------------------------------
-- CCTV Cameras (Staff-only monitoring configuration)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS cctv_cameras (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  hall          TEXT,
  protocol      TEXT NOT NULL CHECK (protocol IN ('mjpeg','snapshot','hls','webrtc','rtsp','onvif')),
  host          TEXT NOT NULL,
  port          INTEGER,
  path          TEXT,
  username      TEXT,
  password_enc  TEXT,
  bridge_url    TEXT,
  slot          INTEGER,
  zone_preset   TEXT NOT NULL DEFAULT 'rows',
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- AI detection events from the CCTV sidecar (Frigate): person / cell phone.
CREATE TABLE IF NOT EXISTS cctv_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  source        TEXT NOT NULL DEFAULT 'frigate',
  external_id   TEXT,
  camera        TEXT,
  label         TEXT NOT NULL,
  alert_type    TEXT,
  zone          TEXT,
  detail        TEXT,
  person_count  INTEGER,
  expected_people INTEGER,
  snapshot_path TEXT,
  acknowledged_at TEXT,
  score         REAL,
  exam_id       INTEGER REFERENCES exams(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_cctv_events_created ON cctv_events(created_at);
-- slot unique index is created in db.js after column migration (existing DBs)
CREATE TABLE IF NOT EXISTS cctv_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  sound_enabled INTEGER NOT NULL DEFAULT 1,
  popup_enabled INTEGER NOT NULL DEFAULT 1,
  expected_people_override INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO cctv_settings (id) VALUES (1);

-- ---------------------------------------------------------
-- Digital Certificates
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS certificates (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  certificate_number  TEXT NOT NULL UNIQUE,
  attempt_id          INTEGER NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  exam_id             INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id          INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  score               REAL,
  total_questions     INTEGER,
  percentage          REAL,
  passed              INTEGER,
  issued_at           TEXT NOT NULL DEFAULT (datetime('now')),
  issued_by           INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  issuer_name         TEXT,
  issuer_designation  TEXT,
  qr_payload          TEXT,
  signature           TEXT,  -- Ed25519 signature over signed_payload
  signed_payload      TEXT,  -- canonical JSON that was signed
  signing_key_id      TEXT,
  status              TEXT NOT NULL DEFAULT 'issued'
                      CHECK (status IN ('issued','revoked')),
  revoked_at          TEXT,
  revoke_reason       TEXT,
  reissued_from       INTEGER REFERENCES certificates(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_certificates_exam ON certificates(exam_id);
CREATE INDEX IF NOT EXISTS idx_certificates_student ON certificates(student_id);
CREATE INDEX IF NOT EXISTS idx_certificates_attempt ON certificates(attempt_id);
CREATE INDEX IF NOT EXISTS idx_certificates_number ON certificates(certificate_number);
CREATE INDEX IF NOT EXISTS idx_certificates_status ON certificates(status);

-- ---------------------------------------------------------
-- Admin Activity Log
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS activity_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  actor         TEXT NOT NULL,                -- 'admin' or admission number
  action        TEXT NOT NULL,
  details       TEXT,
  ip_address    TEXT,
  prev_hash     TEXT,  -- hash chain: tamper-evident audit log
  entry_hash    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---------------------------------------------------------
-- Connected clients (in-memory data persisted for reporting)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS client_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  student_id      INTEGER REFERENCES students(id) ON DELETE CASCADE,
  socket_id       TEXT,
  ip_address      TEXT,
  connected_at    TEXT NOT NULL DEFAULT (datetime('now')),
  disconnected_at TEXT
);

-- ---------------------------------------------------------
-- Kiosk Devices (Milestone 15)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_devices (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id         TEXT NOT NULL UNIQUE,        -- client-generated UUID, NOT IP
  hostname          TEXT,
  device_label      TEXT,
  ip_address        TEXT,
  app_version       TEXT,
  os_info           TEXT,
  device_token      TEXT,                        -- stored hashed token for heartbeat auth
  system_number     TEXT,                        -- permanent lab number, e.g. PC-001
  lab_row           INTEGER,                     -- physical row in lab layout
  lab_seat          INTEGER,                     -- physical seat within row
  mac_address       TEXT,                        -- NIC MAC for Wake-on-LAN (AA:BB:...)
  is_active         INTEGER NOT NULL DEFAULT 1,  -- admin activation
  approved          INTEGER NOT NULL DEFAULT 0,  -- admin approval required for exam eligibility
  registration_status TEXT NOT NULL DEFAULT 'pending'
                      CHECK (registration_status IN ('pending','registered','deactivated')),
  last_heartbeat    TEXT,
  last_seen_ip      TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One physical PC runs agent + Electron kiosk; each component holds its
-- own token for the same canonical device row (duplicate-PC fix).
CREATE TABLE IF NOT EXISTS kiosk_device_tokens (
  token_hash   TEXT PRIMARY KEY,
  device_id    TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_kiosk_device_tokens_device ON kiosk_device_tokens(device_id);

CREATE INDEX IF NOT EXISTS idx_kiosk_devices_device_id ON kiosk_devices(device_id);
CREATE INDEX IF NOT EXISTS idx_kiosk_devices_active ON kiosk_devices(is_active);
-- NOTE: idx_kiosk_devices_system_number is created in db.js AFTER the
-- addColumnIfMissing migration. Creating it here crashes startup on
-- existing databases whose kiosk_devices table predates system_number
-- (CREATE TABLE IF NOT EXISTS does not add columns to existing tables).

-- ---------------------------------------------------------
-- Kiosk Releases (approved Electron installers) (Milestone 15)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_releases (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  version       TEXT NOT NULL UNIQUE,
  filename      TEXT NOT NULL,
  filepath      TEXT NOT NULL,
  checksum      TEXT NOT NULL,                  -- sha256
  size_bytes    INTEGER,
  is_approved   INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  uploaded_by   INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  uploaded_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_kiosk_releases_approved ON kiosk_releases(is_approved);

-- ---------------------------------------------------------
-- Kiosk Update Results (Milestone 15)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS kiosk_update_results (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id     TEXT NOT NULL,
  from_version  TEXT,
  to_version    TEXT,
  status        TEXT NOT NULL CHECK (status IN ('started','success','failed')),
  details       TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_kiosk_update_results_device ON kiosk_update_results(device_id);

-- ---------------------------------------------------------
-- Deployments (centralized release history) (Milestone 15)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS deployments (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  version           TEXT NOT NULL,
  release_notes     TEXT,
  package_path      TEXT,
  package_checksum  TEXT,
  status            TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','validated','backed_up','installed','migrated','healthy','failed','rolled_back')),
  performed_by      INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  performer_name    TEXT,
  backup_ref        TEXT,
  migration_status  TEXT,
  health_result     TEXT,
  rollback_status   TEXT,
  error_message     TEXT,
  started_at        TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at       TEXT
);

CREATE INDEX IF NOT EXISTS idx_deployments_started ON deployments(started_at);

-- ---------------------------------------------------------
-- Seating plans (Milestone 15 on-demand)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS seating_plans (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id         INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  mode            TEXT NOT NULL CHECK (mode IN ('normal','random')),
  status          TEXT NOT NULL DEFAULT 'draft'
                  CHECK (status IN ('draft','locked')),
  generated_by    INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  locked_by       INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  locked_at       TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Sections (Milestone 2)
CREATE TABLE IF NOT EXISTS sections (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id        INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  UNIQUE(class_id, name)
);


CREATE TABLE IF NOT EXISTS seating_assignments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  plan_id         INTEGER NOT NULL REFERENCES seating_plans(id) ON DELETE CASCADE,
  student_id      INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  device_id       TEXT NOT NULL,
  seat_position   INTEGER,
  UNIQUE(plan_id, student_id),
  UNIQUE(plan_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_seating_assignments_plan ON seating_assignments(plan_id);

-- ---------------------------------------------------------
-- Device exam sessions (student-to-device binding)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS device_sessions (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id           TEXT NOT NULL,
  exam_id             INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  student_id          INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  assignment_token    TEXT NOT NULL,          -- stored hashed
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','active','stopped','expired','quarantined')),
  expires_at          TEXT NOT NULL,
  created_by          INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  stopped_at          TEXT
);

CREATE INDEX IF NOT EXISTS idx_device_sessions_device ON device_sessions(device_id);
CREATE INDEX IF NOT EXISTS idx_device_sessions_exam ON device_sessions(exam_id);

-- ---------------------------------------------------------
-- Device commands (audit/ack)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS device_commands (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id     TEXT NOT NULL,
  command       TEXT NOT NULL,
  payload       TEXT,
  status        TEXT NOT NULL DEFAULT 'sent'
                CHECK (status IN ('sent','acked','failed','expired')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  acked_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_device_commands_device ON device_commands(device_id);

-- ---------------------------------------------------------
-- Milestone 16: Centralized release management
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS releases (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id    TEXT NOT NULL UNIQUE,
  version       TEXT NOT NULL,
  release_date  TEXT,
  release_notes TEXT,
  manifest_json TEXT NOT NULL,
  manifest_sig  TEXT,
  status        TEXT NOT NULL DEFAULT 'detected'
                CHECK (status IN ('detected','downloaded','verified','staged','installing','installed','failed','rolled_back')),
  published_by  TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS release_components (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id    TEXT NOT NULL,
  component     TEXT NOT NULL,
  version       TEXT NOT NULL,
  filename      TEXT NOT NULL,
  size_bytes    INTEGER,
  sha256        TEXT NOT NULL,
  min_version   TEXT,
  FOREIGN KEY (release_id) REFERENCES releases(release_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS release_packages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id    TEXT NOT NULL,
  component     TEXT NOT NULL,
  filename      TEXT NOT NULL,
  filepath      TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  downloaded_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (release_id) REFERENCES releases(release_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS server_update_history (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id    TEXT NOT NULL,
  version       TEXT NOT NULL,
  status        TEXT NOT NULL,
  performed_by  INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  performer_name TEXT,
  backup_ref    TEXT,
  previous_version TEXT,
  started_at    TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at   TEXT,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS device_update_jobs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id    TEXT NOT NULL,
  device_id     TEXT NOT NULL,
  component     TEXT NOT NULL,
  target_version TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','available','downloading','downloaded','waiting','installing','updated','failed','offline')),
  last_error    TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(release_id, device_id, component)
);

CREATE TABLE IF NOT EXISTS device_update_reports (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  device_id     TEXT NOT NULL,
  release_id    TEXT,
  component     TEXT NOT NULL,
  installed_version TEXT NOT NULL,
  status        TEXT NOT NULL,
  details       TEXT,
  reported_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS update_approvals (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  release_id    TEXT NOT NULL,
  approved_by   INTEGER REFERENCES admin(id) ON DELETE SET NULL,
  approved_at   TEXT NOT NULL DEFAULT (datetime('now')),
  notes         TEXT
);

-- Certificate templates
CREATE TABLE IF NOT EXISTS certificate_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  exam_type TEXT,
  is_active INTEGER NOT NULL DEFAULT 0,
  background_image TEXT,
  signature_image TEXT,
  seal_image TEXT,
  logo_override TEXT,
  title_text TEXT NOT NULL DEFAULT 'CERTIFICATE OF ACHIEVEMENT',
  body_template TEXT NOT NULL DEFAULT 'This is to certify that {{recipient_name}} ({{admission_number}}) has successfully passed {{exam_name}} ({{subject_name}}) with {{marks}} marks ({{grade}}). Issued on {{issue_date}}.',
  footer_text TEXT DEFAULT 'This certificate is digitally verifiable on the local network. No internet access is required.',
  font_family TEXT DEFAULT 'Helvetica',
  accent_color TEXT DEFAULT '#1e3a8a',
  created_by INTEGER REFERENCES admin(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_cert_templates_active ON certificate_templates(is_active);

-- ---------------------------------------------------------
-- Data retention policies (configuration only; no automatic purge)
-- ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS retention_policies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL UNIQUE,
  retention_days INTEGER NOT NULL DEFAULT 365,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);


-- Hybrid sync: faculty prepare online, lab executes offline (no online student mode)
CREATE TABLE IF NOT EXISTS sync_packages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  package_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('exam','results')),
  direction TEXT NOT NULL CHECK (direction IN ('export','import')),
  exam_id INTEGER REFERENCES exams(id) ON DELETE SET NULL,
  checksum TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  summary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
