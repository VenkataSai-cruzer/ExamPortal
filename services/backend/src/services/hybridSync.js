const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const registry = require('./canonicalRegistry');
const { physicalOrder, seatingDevices, isDeviceOnline, deviceLabel } = require('../utils/labDevices');

const DATA_DIR = process.env.CBT_DATA_DIR || path.join(__dirname, '..', '..', 'data');

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort()
      .map((k) => JSON.stringify(k) + ':' + canonical(v[k] === undefined ? null : v[k]))
      .join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}
function sha(v) {
  return crypto.createHash('sha256').update(typeof v === 'string' ? v : canonical(v)).digest('hex');
}
function ensureTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sync_packages(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package_id TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK(kind IN('exam','results')),
    direction TEXT NOT NULL CHECK(direction IN('export','import')),
    exam_id INTEGER REFERENCES exams(id) ON DELETE SET NULL,
    checksum TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ready',
    summary TEXT,
    created_at TEXT NOT NULL DEFAULT(datetime('now')))`);
  // Exam identity column for DBs created before external_ref existed
  // (db.js migration does the same at server start).
  const cols = db.prepare('PRAGMA table_info(exams)').all().map((c) => c.name);
  if (cols.length && !cols.includes('external_ref')) {
    db.exec('ALTER TABLE exams ADD COLUMN external_ref TEXT');
  }
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_exams_external_ref
      ON exams(external_ref) WHERE external_ref IS NOT NULL`);
  } catch { /* duplicate legacy refs: lookup below still resolves one */ }
}
// Package-key sources, in order:
//   1. Cached key auto-retrieved from Supabase for this lab's pairing
//      (lab_get_package_key RPC, see supabaseSync.ensurePackageKey) —
//      the normal paired-lab path, no hand-typed key on the lab PC.
//   2. CBT_SYNC_PACKAGE_KEY env — legacy fallback for pairings created
//      before the portal stored a key, and for service-key labs.
//   3. A lab-local generated key file — unpaired/local export-import
//      only; a Faculty Portal package never verifies against it.
// The cached key lives in memory only: never written to disk, logged,
// or returned by any API.
let cachedPackageKey = null;
function parsePackageKey(value, source) {
  const text = String(value || '').trim();
  const b = /^[0-9a-f]{64}$/i.test(text) ? Buffer.from(text, 'hex') : Buffer.from(text, 'base64');
  if (b.length !== 32) throw new Error(`${source} must be 32 bytes (64 hex or base64).`);
  return b;
}
function setCachedPackageKey(value) {
  cachedPackageKey = value ? parsePackageKey(value, 'Package key from lab pairing') : null;
  return !!cachedPackageKey;
}
function hasCachedPackageKey() { return !!cachedPackageKey; }
function packageKey() {
  if (cachedPackageKey) return Buffer.from(cachedPackageKey);
  const env = process.env.CBT_SYNC_PACKAGE_KEY;
  if (env) return parsePackageKey(env, 'CBT_SYNC_PACKAGE_KEY');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const f = path.join(DATA_DIR, 'sync-package-key');
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'base64');
}
// Mismatch guidance names the key source actually in use: a paired lab
// must not be told to hand-edit .env for a key it never typed.
function packageKeyMismatch(detail) {
  return cachedPackageKey
    ? `${detail} — the package key auto-retrieved for this lab pairing does not match. `
      + 'In the Faculty Portal, publish again from the account that created this lab pairing, '
      + 'then pull the new package. If it still fails, recreate the lab pairing in the portal '
      + 'and update CBT_LAB_PAIRING_TOKEN in services/backend/.env, then restart Proctify.'
    : `${detail}. In Faculty Portal Publish, use the same package key as CBT_SYNC_PACKAGE_KEY in services/backend/.env on this lab PC; if you change the lab key, restart Proctify. Then publish again and pull the new package.`;
}
function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', packageKey(), iv);
  const data = Buffer.concat([c.update(canonical(obj), 'utf8'), c.final()]);
  return {
    alg: 'AES-256-GCM', key_id: sha(packageKey()).slice(0, 16),
    iv: iv.toString('base64url'), tag: c.getAuthTag().toString('base64url'),
    data: data.toString('base64url'),
  };
}
function hmacStreamDecrypt(enc) {
  const key = packageKey();
  const keyId = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  if (enc.key_id !== keyId) throw new Error(packageKeyMismatch('Answer-key encryption key does not match this lab server'));
  const iv = Buffer.from(enc.iv, 'base64url');
  const data = Buffer.from(enc.data, 'base64url');
  const tag = crypto.createHmac('sha256', key).update(Buffer.concat([Buffer.from('proctify-tag:'), iv, data])).digest('base64url');
  if (!crypto.timingSafeEqual(Buffer.from(tag), Buffer.from(String(enc.tag || '')))) throw new Error('Answer-key decryption failed — package was changed or key is wrong.');
  const out = Buffer.alloc(data.length);
  for (let off = 0, counter = 0; off < data.length; off += 32, counter++) {
    const block = crypto.createHmac('sha256', key)
      .update(Buffer.concat([Buffer.from('proctify-stream:'), iv, Buffer.from(String(counter))])).digest();
    for (let i = 0; i < 32 && off + i < data.length; i++) out[off + i] = data[off + i] ^ block[i];
  }
  return JSON.parse(out.toString('utf8'));
}
function decrypt(enc) {
  if (!enc) return null;
  if (enc.alg === 'HMAC-STREAM-V1') return hmacStreamDecrypt(enc);
  if (enc.key_id !== sha(packageKey()).slice(0, 16)) {
    throw new Error(packageKeyMismatch('Answer-key encryption key does not match this lab server'));
  }
  const d = crypto.createDecipheriv('aes-256-gcm', packageKey(), Buffer.from(enc.iv, 'base64url'));
  d.setAuthTag(Buffer.from(enc.tag, 'base64url'));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(enc.data, 'base64url')), d.final()]).toString('utf8'));
}
function signing() {
  const f = path.join(DATA_DIR, 'cert-signing-key.pem');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let priv;
  if (fs.existsSync(f)) priv = crypto.createPrivateKey(fs.readFileSync(f, 'utf8'));
  else {
    priv = crypto.generateKeyPairSync('ed25519').privateKey;
    fs.writeFileSync(f, priv.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const pub = crypto.createPublicKey(priv).export({ type: 'spki', format: 'pem' });
  return { priv, pub, keyId: sha(pub).slice(0, 16) };
}
function signPackage(payload) {
  const checksum = sha(payload);
  const s = signing();
  const signature = crypto.sign(null, Buffer.from(canonical({ ...payload, checksum })), s.priv).toString('base64url');
  // HMAC only with a key the portal also holds (auto-retrieved pairing
  // key or legacy env key) — never with the lab-local generated key,
  // which the portal could not verify.
  const hmac_signature = (cachedPackageKey || process.env.CBT_SYNC_PACKAGE_KEY)
    ? crypto.createHmac('sha256', packageKey()).update(canonical({ ...payload, checksum })).digest('base64url')
    : undefined;
  return { ...payload, checksum, signature, signing_key_id: s.keyId, signing_public_key: s.pub, ...(hmac_signature?{hmac_signature}:{}) };
}
function verifyPackage(pkg) {
  if (!pkg || pkg.format !== 'proctify-sync-v1') throw new Error('Not a Proctify sync package.');
  const { checksum, signature, signing_public_key, signing_key_id, signature_alg, hmac_signature, ...rest } = pkg;
  if (sha(rest) !== checksum) throw new Error('Package checksum mismatch — the package was changed or corrupted after publishing. Do not edit it; ask faculty to publish it again in the Faculty Portal, then pull the new package.');
  const trusted = process.env.CBT_SYNC_TRUSTED_PUBLIC_KEY;
  if (trusted && trusted.trim() !== String(signing_public_key || '').trim()) {
    throw new Error('Package signer is not trusted by this lab server. Check CBT_SYNC_TRUSTED_PUBLIC_KEY on this PC, or ask faculty to publish from the trusted Faculty Portal account, then pull again.');
  }
  if (signature_alg === 'HMAC-SHA256') {
    const expected = crypto.createHmac('sha256', packageKey())
      .update(canonical({ ...rest, checksum })).digest('base64url');
    const a = Buffer.from(expected); const b = Buffer.from(String(signature || ''));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error(packageKeyMismatch('Package signature verification failed — the package key does not match')
        + ' If the keys already match, the package was changed after publishing — publish it again.');
    }
    return true;
  }
  let ok = false;
  try {
    ok = crypto.verify(null, Buffer.from(canonical({ ...rest, checksum })),
      crypto.createPublicKey(signing_public_key), Buffer.from(signature, 'base64url'));
  } catch { /* handled below */ }
  if (!ok) throw new Error('Package signature verification failed — the package was changed after publishing or came from another signer. Ask faculty to publish it again in the Faculty Portal, then pull the new package; do not edit the package file.');
  return true;
}
function record(db, pkg, direction, examId, status = 'ready', summary = pkg.summary || {}) {
  ensureTable(db);
  db.prepare(`INSERT INTO sync_packages(package_id,kind,direction,exam_id,checksum,status,summary)
    VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(package_id) DO UPDATE SET direction=excluded.direction,
      exam_id=excluded.exam_id,status=excluded.status,summary=excluded.summary`)
    .run(pkg.package_id, pkg.kind, direction, examId || null, pkg.checksum, status, JSON.stringify(summary));
}

// Teacher language is Normal / Toast. The database/package store
// Normal as "normal" and Toast as "random".
function normalizeSeatingMode(mode, fallback = 'normal') {
  const value = String(mode || '').trim().toLowerCase();
  if (['toast', 'random'].includes(value)) return 'random';
  if (value === 'normal') return 'normal';
  return fallback === 'random' ? 'random' : 'normal';
}
function seatingModeLabel(mode) {
  return normalizeSeatingMode(mode) === 'random' ? 'Toast (random)' : 'Normal (roll-number order)';
}
function admissionOrder(a, b) {
  return String(a.admission_number).localeCompare(
    String(b.admission_number), undefined, { numeric: true });
}
// A lab's own physical layout decides where seats are: row, then seat,
// then permanent system number (physicalOrder from labDevices). This is
// deliberately local to the lab importing the package, so the same
// package works in another lab.
// Toast must be random between labs but stable if the same package is
// re-imported into the same lab before Start Kiosk. Seed it from the
// package plus this lab's device set; another lab has different devices
// and therefore gets its own allocation.
function seededShuffle(items, seedText) {
  const out = [...items];
  let state = crypto.createHash('sha256').update(seedText).digest().readUInt32LE(0) || 1;
  const next = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function buildExamPackage(db, examId, options = {}) {
  ensureTable(db);
  registry.ensureCanonicalRegistry(db);
  const exam = db.prepare(`SELECT e.*,s.name subject_name,s.canonical_code subject_code,
      s.aliases subject_aliases,c.name class_name,c.canonical_code class_code,
      c.aliases class_aliases
    FROM exams e JOIN subjects s ON s.id=e.subject_id
    LEFT JOIN classes c ON c.id=e.class_id WHERE e.id=?`).get(examId);
  if (!exam) throw Object.assign(new Error('Exam not found.'), { status: 404 });
  const questions = db.prepare(`SELECT q.id external_id,q.question_text,q.option_a,q.option_b,
      q.option_c,q.option_d,q.correct_option,q.model_answer,q.question_type,q.difficulty,
      q.image_path,eq.marks,
      qs.name subject_name,qs.canonical_code subject_code,qs.aliases subject_aliases,
      qc.name class_name,qc.canonical_code class_code,qc.aliases class_aliases
    FROM exam_questions eq JOIN questions q ON q.id=eq.question_id
    JOIN subjects qs ON qs.id=q.subject_id
    LEFT JOIN classes qc ON qc.id=q.class_id
    WHERE eq.exam_id=? ORDER BY eq.id`).all(examId)
    .map((q) => ({
      ...q,
      subject_aliases: registry.parseAliases(q.subject_aliases),
      class_aliases: registry.parseAliases(q.class_aliases),
      // A question with no class of its own belongs to the exam's class.
      class_name: q.class_name || exam.class_name,
      class_code: q.class_code || exam.class_code,
    }));
  const students = (exam.class_id
    ? db.prepare(`SELECT st.admission_number,st.surname,st.first_name,st.other_name,st.active,
          c.name class_name,c.canonical_code class_code,c.aliases class_aliases
        FROM students st LEFT JOIN classes c ON c.id=st.class_id
        WHERE st.class_id=? ORDER BY st.admission_number`).all(exam.class_id)
    : []).map((st) => ({ ...st, class_aliases: registry.parseAliases(st.class_aliases) }));
  const registrySnapshot = registry.registrySnapshot(db);
  const plan = db.prepare(`SELECT * FROM seating_plans WHERE exam_id=?
    ORDER BY(status='locked') DESC,id DESC LIMIT 1`).get(examId);
  const mode = normalizeSeatingMode(options.seatingMode || options.seating_mode, plan?.mode || 'normal');
  const includePreferredAssignments = options.includePreferredAssignments === true
    || options.include_preferred_assignments === true
    || options.preferAssignments === true;
  // Default packages are lab-agnostic: they carry the teacher's seating
  // choice, not this room's PCs. Exact assignments are an explicit
  // single-lab option, retained for compatibility.
  const preferredAssignments = includePreferredAssignments && plan
    ? db.prepare(`SELECT st.admission_number,sa.seat_position,kd.system_number,kd.lab_row,kd.lab_seat
        FROM seating_assignments sa JOIN students st ON st.id=sa.student_id
        LEFT JOIN kiosk_devices kd ON kd.device_id=sa.device_id
        WHERE sa.plan_id=? ORDER BY sa.seat_position`).all(plan.id)
    : [];
  const answerKey = questions.map((q) => ({
    external_id: q.external_id, correct_option: q.correct_option, model_answer: q.model_answer,
  }));
  const expectedStudents = students.filter((s) => s.active !== 0).length;
  const payload = {
    format: 'proctify-sync-v1', kind: 'exam', package_id: crypto.randomUUID(),
    created_at: new Date().toISOString(), source: 'faculty-preparation',
    online_student_mode: false,
    // Canonical registry travels with the package: the lab upserts these
    // entries by code (alias/name fallback) before tallying students, so
    // both sides agree on what III-CSE-A / DATA-STRUCTURES mean.
    registry: registrySnapshot,
    exam: {
      external_ref: exam.external_ref || `exam-${exam.id}`, title: exam.title,
      subject_name: exam.subject_name, subject_code: exam.subject_code,
      subject_canonical_code: exam.subject_code,
      subject_aliases: registry.parseAliases(exam.subject_aliases),
      class_name: exam.class_name, class_code: exam.class_code,
      class_canonical_code: exam.class_code,
      class_aliases: registry.parseAliases(exam.class_aliases),
      scheduled_date: exam.scheduled_date, scheduled_time: exam.scheduled_time,
      duration_minutes: exam.duration_minutes, num_questions: exam.num_questions,
      pass_mark_percent: exam.pass_mark_percent,
      shuffle_questions: exam.shuffle_questions, shuffle_options: exam.shuffle_options,
      instructions: exam.instructions, description: exam.description,
      negative_marking: exam.negative_marking, adaptive: exam.adaptive,
      question_delivery: exam.question_delivery, is_practice: exam.is_practice,
      results_visibility: exam.results_visibility,
    },
    questions: questions.map(({ correct_option, model_answer, ...q }) => q),
    answer_key_encrypted: encrypt(answerKey),
    students,
    seating: {
      mode,
      mode_label: seatingModeLabel(mode),
      lab_agnostic: !includePreferredAssignments,
      prefer_assignments: includePreferredAssignments,
      // Empty by default. The importing lab generates assignments from
      // its own approved systems and physical layout.
      assignments: preferredAssignments,
    },
    summary: {
      questions: questions.length, students: students.length,
      expected_students: expectedStudents, seating_mode: mode,
      lab_agnostic: !includePreferredAssignments,
      subject_code: exam.subject_code, class_code: exam.class_code,
      registry: {
        classes: registrySnapshot.classes.length,
        subjects: registrySnapshot.subjects.length,
      },
    },
  };
  const pkg = signPackage(payload);
  record(db, pkg, 'export', examId, 'exported');
  return pkg;
}

// Registry upsert tally: how each package entry landed in this lab
// (created, matched by code/alias/name, or adopted the package code).
function emptyRegistryTally() {
  return { created: 0, matched_by_code: 0, matched_by_alias: 0, matched_by_name: 0, adopted_code: 0, dropped_aliases: [] };
}
function tallyRegistryEntry(tally, entry) {
  if (entry.created) tally.created++;
  else if (entry.matched_by === 'code') tally.matched_by_code++;
  else if (entry.matched_by === 'alias') tally.matched_by_alias++;
  else if (entry.matched_by === 'name') tally.matched_by_name++;
  if (entry.adopted_code) tally.adopted_code++;
  for (const alias of entry.dropped_aliases || []) tally.dropped_aliases.push(alias);
}
function upsertRegistryEntry(db, kind, entry, tally) {
  if (!entry || (!entry.name && !entry.canonical_code && !entry.code)) return null;
  const result = registry.upsertCanonical(db, kind, {
    name: entry.name,
    canonical_code: entry.canonical_code || entry.code,
    aliases: entry.aliases,
  });
  if (tally) tallyRegistryEntry(tally, result);
  return result;
}
function studentSummary(s) {
  return {
    admission_number: s.admission_number,
    name: [s.surname, s.first_name, s.other_name].filter(Boolean).join(' ').trim(),
  };
}

function importExamPackage(db, pkg) {
  ensureTable(db);
  verifyPackage(pkg);
  if (pkg.kind !== 'exam') throw new Error('Package is not an exam package.');
  const key = decrypt(pkg.answer_key_encrypted);
  const keyMap = new Map((key || []).map((x) => [String(x.external_id), x]));
  const mode = normalizeSeatingMode(pkg.seating?.mode);
  // Identity validation: duplicate admission numbers or questions
  // without an answer key must fail loudly, never silently overwrite
  // a student or default the key to 'A'.
  const seenAdmissions = new Set();
  for (const st of pkg.students || []) {
    if (!st?.admission_number) throw new Error('Package has a student without admission number. Fix in Faculty Portal and publish again.');
    const key = String(st.admission_number).trim().toLowerCase();
    if (seenAdmissions.has(key)) throw new Error(`Package has duplicate admission number ${st.admission_number}. Fix in Faculty Portal and publish again.`);
    seenAdmissions.add(key);
    if (!st.surname && !st.first_name) throw new Error(`Package student ${st.admission_number} has no name. Fix in Faculty Portal and publish again.`);
  }
  for (const q of pkg.questions || []) {
    const k = keyMap.get(String(q.external_id));
    const type = q.question_type || 'mcq';
    if (type === 'mcq' && !(k && ['A','B','C','D'].includes(k.correct_option))) {
      throw new Error('Package has a question without a valid answer key (A-D). Fix in Faculty Portal and publish again.');
    }
    if (!q.question_text || !q.option_a || !q.option_b) {
      throw new Error('Package has an incomplete question (text/options missing). Fix in Faculty Portal and publish again.');
    }
  }
  const packageStudents = [...(pkg.students || [])]
    .filter((s) => s?.admission_number)
    .sort(admissionOrder);
  const expectedStudents = packageStudents.filter((s) => s.active !== 0);

  return db.transaction(() => {
    registry.ensureCanonicalRegistry(db);
    // Tally against the lab's one-time setup BEFORE importing the roster.
    // The lab class is found by canonical code first, then alias, then
    // name — a lab that calls it "3 CSE A" still tallies against the
    // package's III-CSE-A. Missing package students are then added from
    // the package; extra students already in the lab class are reported,
    // never deleted or silently seated for an exam they are not in.
    const existingClass = registry.resolveCanonical(db, 'class', {
      code: pkg.exam.class_code || pkg.exam.class_canonical_code,
      name: pkg.exam.class_name,
      aliases: pkg.exam.class_aliases,
    });
    const existingClassId = existingClass?.id || null;
    const labClassBefore = existingClassId
      ? db.prepare('SELECT * FROM students WHERE class_id=? AND active=1').all(existingClassId)
      : [];
    const labBeforeByAdmission = new Map(labClassBefore.map((s) => [String(s.admission_number), s]));
    const expectedAdmissions = new Set(expectedStudents.map((s) => String(s.admission_number)));
    const matchedBefore = expectedStudents.filter((s) => labBeforeByAdmission.has(String(s.admission_number)));
    const missingBefore = expectedStudents.filter((s) => !labBeforeByAdmission.has(String(s.admission_number)));
    const extraBefore = labClassBefore.filter((s) => !expectedAdmissions.has(String(s.admission_number)));

    // Upsert the package registry by code (alias/name fallback, adopting
    // the package code), then the exam's own subject/class the same way.
    // Older packages without a registry/codes fall back to name upsert
    // and get deterministic codes derived locally.
    const registryTally = { classes: emptyRegistryTally(), subjects: emptyRegistryTally() };
    for (const entry of pkg.registry?.classes || []) {
      upsertRegistryEntry(db, 'class', entry, registryTally.classes);
    }
    for (const entry of pkg.registry?.subjects || []) {
      upsertRegistryEntry(db, 'subject', entry, registryTally.subjects);
    }
    const subjectEntry = upsertRegistryEntry(db, 'subject', {
      name: pkg.exam.subject_name,
      canonical_code: pkg.exam.subject_code || pkg.exam.subject_canonical_code,
      aliases: pkg.exam.subject_aliases,
    }, registryTally.subjects);
    const classEntry = upsertRegistryEntry(db, 'class', {
      name: pkg.exam.class_name,
      canonical_code: pkg.exam.class_code || pkg.exam.class_canonical_code,
      aliases: pkg.exam.class_aliases,
    }, registryTally.classes);
    const subjectId = subjectEntry?.id || null;
    const classId = classEntry?.id || null;
    const studentClassCache = new Map();
    const classIdForStudent = (s) => {
      const code = s.class_code || s.class_canonical_code;
      if (!code && !s.class_name) return classId;
      if (code && classEntry && registry.normalizeCode(code) === classEntry.canonical_code) return classId;
      const cacheKey = `${code || ''}|${s.class_name || ''}`;
      if (!studentClassCache.has(cacheKey)) {
        const entry = upsertRegistryEntry(db, 'class', {
          name: s.class_name, canonical_code: code, aliases: s.class_aliases,
        }, registryTally.classes);
        studentClassCache.set(cacheKey, entry?.id || classId);
      }
      return studentClassCache.get(cacheKey);
    };
    const studentIds = new Map();
    for (const s of packageStudents) {
      const studentClassId = classIdForStudent(s);
      let row = db.prepare('SELECT id FROM students WHERE admission_number=?').get(s.admission_number);
      if (row) {
        // Sync class/active too: a student who moved section (or was
        // deactivated in the lab) must match the package, otherwise they
        // are seated below but login/exam-start reject them (inactive /
        // wrong class). Deactivation clears any live student token.
        const active = s.active ?? 1;
        db.prepare(`UPDATE students SET surname=?,first_name=?,other_name=?,class_id=?,active=?,
          active_token=CASE WHEN ?=0 THEN NULL ELSE active_token END WHERE id=?`)
          .run(s.surname, s.first_name, s.other_name || null, studentClassId, active, active, row.id);
      } else {
        row = {
          id: db.prepare(`INSERT INTO students
            (admission_number,surname,first_name,other_name,class_id,password_hash,active)
            VALUES(?,?,?,?,?,?,?)`)
            .run(s.admission_number, s.surname, s.first_name, s.other_name || null,
              studentClassId, bcrypt.hashSync(crypto.randomUUID(), 10), s.active ?? 1).lastInsertRowid,
        };
      }
      studentIds.set(String(s.admission_number), row.id);
    }

    // Exam identity is the draft external_ref, never title+subject+class:
    // renaming a draft and republishing updates the SAME lab exam, and
    // two drafts with the same title never overwrite each other. Legacy
    // packages without external_ref fall back to title match only when
    // it is unambiguous (exactly one candidate).
    const externalRef = String(pkg.exam.external_ref || '').trim() || null;
    let exam = externalRef
      ? db.prepare('SELECT id,flow_state FROM exams WHERE external_ref=? ORDER BY id DESC LIMIT 1')
          .get(externalRef)
      : null;
    if (!exam && !externalRef) {
      const candidates = db.prepare(`SELECT id,flow_state FROM exams
        WHERE title=? AND subject_id=? AND class_id IS ? ORDER BY id DESC`)
        .all(pkg.exam.title, subjectId, classId);
      if (candidates.length > 1) {
        throw new Error('This package has no exam identity and matches more than one lab exam with the same title. Publish again from Faculty Portal so the package carries its exam identity.');
      }
      exam = candidates[0] || null;
    }
    // Capture the existing locked seating BEFORE anything deletes it:
    // re-receiving the same exam must keep students on their PCs.
    const previousPlan = exam
      ? db.prepare(`SELECT * FROM seating_plans WHERE exam_id=?
          ORDER BY(status='locked') DESC,id DESC LIMIT 1`).get(exam.id)
      : null;
    const previousAssignments = previousPlan
      ? db.prepare(`SELECT st.admission_number,sa.device_id
          FROM seating_assignments sa JOIN students st ON st.id=sa.student_id
          WHERE sa.plan_id=?`).all(previousPlan.id)
      : [];
    if (exam && ['kiosk_lobby', 'live', 'ended'].includes(exam.flow_state)) {
      throw new Error('This exam is already in lobby/live/ended on the lab server; package import is locked.');
    }
    if (exam) {
      const attempts = db.prepare('SELECT COUNT(*) c FROM exam_attempts WHERE exam_id=?').get(exam.id).c;
      if (attempts > 0) throw new Error('Students already have attempts for this exam; package import is locked.');
    }
    const e = pkg.exam;
    const examValues = [
      e.title, subjectId, classId,
      e.scheduled_date || new Date().toISOString().slice(0, 10),
      e.scheduled_time || '09:00', e.duration_minutes || 60, e.num_questions || 20,
      e.pass_mark_percent ?? 40, e.shuffle_questions ?? 1, e.shuffle_options ?? 1,
      e.instructions || null, e.description || null, e.negative_marking || 0,
      e.adaptive || 0, e.question_delivery || 'same', e.is_practice || 0,
      e.results_visibility || 'manual',
    ];
    if (!exam) {
      exam = {
        id: db.prepare(`INSERT INTO exams
          (external_ref,title,subject_id,class_id,scheduled_date,scheduled_time,duration_minutes,
           num_questions,pass_mark_percent,shuffle_questions,shuffle_options,instructions,
           description,negative_marking,adaptive,question_delivery,is_practice,
           results_visibility,flow_state)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft')`)
          .run(externalRef, ...examValues).lastInsertRowid,
      };
    } else {
      db.prepare(`UPDATE exams SET external_ref=COALESCE(?,external_ref),title=?,subject_id=?,class_id=?,scheduled_date=?,
          scheduled_time=?,duration_minutes=?,num_questions=?,pass_mark_percent=?,
          shuffle_questions=?,shuffle_options=?,instructions=?,description=?,
          negative_marking=?,adaptive=?,question_delivery=?,is_practice=?,
          results_visibility=? WHERE id=?`).run(externalRef, ...examValues, exam.id);
    }

    db.prepare('DELETE FROM exam_questions WHERE exam_id=?').run(exam.id);
    try{db.prepare('DELETE FROM exam_snapshots WHERE exam_id=?').run(exam.id);}catch{}
    const qids = new Map();
    const questionRegistryCache = new Map();
    const registryIdFor = (kind, name, code, aliases, fallbackId, fallbackCode) => {
      if (!code && !name) return fallbackId;
      if (code && fallbackCode && registry.normalizeCode(code) === fallbackCode) return fallbackId;
      const cacheKey = `${kind}|${code || ''}|${name || ''}`;
      if (!questionRegistryCache.has(cacheKey)) {
        const entry = upsertRegistryEntry(db, kind, { name, canonical_code: code, aliases },
          kind === 'class' ? registryTally.classes : registryTally.subjects);
        questionRegistryCache.set(cacheKey, entry?.id || fallbackId);
      }
      return questionRegistryCache.get(cacheKey);
    };
    for (const q of pkg.questions || []) {
      const k = keyMap.get(String(q.external_id)) || {};
      const qSubjectId = registryIdFor('subject', q.subject_name,
        q.subject_code || q.subject_canonical_code, q.subject_aliases,
        subjectId, subjectEntry?.canonical_code);
      const qClassId = registryIdFor('class', q.class_name,
        q.class_code || q.class_canonical_code, q.class_aliases,
        classId, classEntry?.canonical_code);
      let row = db.prepare('SELECT id FROM questions WHERE subject_id=? AND question_text=?')
        .get(qSubjectId, q.question_text);
      if (!row) {
        row = {
          id: db.prepare(`INSERT INTO questions
            (subject_id,class_id,question_text,option_a,option_b,option_c,option_d,
             correct_option,question_type,model_answer,difficulty,image_path)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
            .run(qSubjectId, qClassId, q.question_text, q.option_a, q.option_b, q.option_c,
              q.option_d, k.correct_option || null, q.question_type || 'mcq',
              k.model_answer || null, q.difficulty || 'medium', q.image_path || null).lastInsertRowid,
        };
      } else {
        db.prepare('UPDATE questions SET class_id=?,option_a=?,option_b=?,option_c=?,option_d=?,correct_option=?,question_type=?,model_answer=?,difficulty=?,image_path=? WHERE id=?')
          .run(qClassId,q.option_a,q.option_b,q.option_c,q.option_d,k.correct_option||'A',q.question_type||'mcq',k.model_answer||null,q.difficulty||'medium',q.image_path||null,row.id);
      }
      qids.set(q.external_id, row.id);
      db.prepare('INSERT OR IGNORE INTO exam_questions(exam_id,question_id,marks) VALUES(?,?,?)')
        .run(exam.id, row.id, q.marks || 0);
    }

    // Auto-seat in THIS lab, only on approved systems with a system
    // number that are online now. Layout comes from the importing
    // lab's one-time setup, never from the preparation room, unless
    // exact assignments were explicitly chosen.
    const partition = seatingDevices(db);
    const devices = partition.eligible;
    const preferAssignments = pkg.seating?.prefer_assignments === true
      && Array.isArray(pkg.seating?.assignments) && pkg.seating.assignments.length > 0;
    let pairs = [];
    let unmapped = 0;
    if (preferAssignments) {
      const bySystem = new Map(devices.filter((d) => d.system_number)
        .map((d) => [String(d.system_number).toLowerCase(), d]));
      const usedDevices = new Set();
      for (const a of [...pkg.seating.assignments].sort((x, y) => (x.seat_position || 9999) - (y.seat_position || 9999))) {
        const student = expectedStudents.find((s) => String(s.admission_number) === String(a.admission_number));
        if (!student) continue;
        const dev = a.system_number ? bySystem.get(String(a.system_number).toLowerCase()) : null;
        if (!dev || usedDevices.has(dev.device_id)) { unmapped++; continue; }
        usedDevices.add(dev.device_id);
        pairs.push({ student, device: dev });
      }
      pairs.sort((a, b) => physicalOrder(a.device, b.device));
    } else {
      // Seating stability on re-receive: keep every previous assignment
      // whose student is still expected and whose PC is still approved,
      // active and layout-assigned — even if that PC is momentarily
      // offline (readiness names it as blocker; students do not shuffle
      // because one PC blinked). Only new/unseated students take the
      // remaining online PCs. A mode change (Normal<->Toast) is an
      // explicit faculty choice and reseats from scratch.
      const approvedById = new Map(partition.approved
        .filter((d) => d.system_number).map((d) => [d.device_id, d]));
      const expectedByAdmission = new Map(expectedStudents
        .map((st) => [String(st.admission_number), st]));
      const preserved = [];
      if (previousPlan && previousPlan.mode === mode) {
        const used = new Set();
        for (const a of previousAssignments) {
          const student = expectedByAdmission.get(String(a.admission_number));
          const device = approvedById.get(a.device_id);
          if (!student || !device || used.has(device.device_id)) continue;
          if (preserved.some((x) => x.student === student)) continue;
          used.add(device.device_id);
          preserved.push({ student, device });
        }
      }
      const preservedAdmissions = new Set(preserved.map((x) => String(x.student.admission_number)));
      const preservedDevices = new Set(preserved.map((x) => x.device.device_id));
      const remainingStudents = expectedStudents
        .filter((st) => !preservedAdmissions.has(String(st.admission_number)));
      const remainingDevices = devices.filter((d) => !preservedDevices.has(d.device_id));
      // Toast seed is the exam identity + roster, never package_id or
      // the online device set: republishing must not reshuffle.
      const orderedStudents = mode === 'random'
        ? seededShuffle(remainingStudents,
          `${externalRef || pkg.exam.title}|${[...expectedAdmissions].sort().join(',')}`)
        : remainingStudents;
      pairs = [...preserved,
        ...orderedStudents.slice(0, remainingDevices.length)
          .map((student, i) => ({ student, device: remainingDevices[i] }))]
        .sort((a, b) => physicalOrder(a.device, b.device));
    }
    const seatedAdmissions = new Set(pairs.map((p) => String(p.student.admission_number)));
    const unseated = expectedStudents.filter((s) => !seatedAdmissions.has(String(s.admission_number)));
    const usedDeviceIds = new Set(pairs.map((p) => p.device.device_id));
    const spareDevices = devices.filter((d) => !usedDeviceIds.has(d.device_id));
    const preservedCount = pairs.filter((p) => !devices.some((d) => d.device_id === p.device.device_id)).length;

    db.prepare('DELETE FROM seating_plans WHERE exam_id=?').run(exam.id);
    const planId = db.prepare(`INSERT INTO seating_plans(exam_id,mode,status,locked_at)
      VALUES(?,?,'locked',datetime('now'))`).run(exam.id, mode).lastInsertRowid;
    const insertAssignment = db.prepare(`INSERT INTO seating_assignments
      (plan_id,student_id,device_id,seat_position) VALUES(?,?,?,?)`);
    pairs.forEach((pair, i) => {
      insertAssignment.run(planId, studentIds.get(String(pair.student.admission_number)),
        pair.device.device_id, i + 1);
    });
    const seatingComplete = expectedStudents.length > 0 && unseated.length === 0 && unmapped === 0;
    if (seatingComplete) {
      db.prepare(`UPDATE exams SET flow_state='seating_published',is_published=1,
        is_released=0,published_at=datetime('now') WHERE id=?`).run(exam.id);
    } else {
      // Do not pretend the lab is ready with too few systems. The plan
      // still records the teacher's mode; approve more PCs, then
      // re-import or regenerate seating before Publish/Start Kiosk.
      db.prepare(`UPDATE exams SET flow_state='draft',is_published=0,is_released=0 WHERE id=?`)
        .run(exam.id);
    }

    const tally = {
      class_name: classEntry?.name || pkg.exam.class_name || null,
      class_code: classEntry?.canonical_code || null,
      class_matched_by: existingClass?.matched_by || (classEntry?.created ? 'created' : classEntry?.matched_by || null),
      subject_name: subjectEntry?.name || pkg.exam.subject_name || null,
      subject_code: subjectEntry?.canonical_code || null,
      subject_matched_by: subjectEntry?.created ? 'created' : subjectEntry?.matched_by || null,
      registry: registryTally,
      package_students: expectedStudents.length,
      lab_students_before_import: labClassBefore.length,
      matched: matchedBefore.length,
      missing_in_lab_before_import: missingBefore.map(studentSummary),
      added_from_package: missingBefore.length,
      extra_in_lab: extraBefore.map(studentSummary),
    };
    const seating = {
      mode, mode_label: seatingModeLabel(mode),
      lab_agnostic: !preferAssignments,
      prefer_assignments: preferAssignments,
      plan_id: planId,
      seated: pairs.length,
      expected_students: expectedStudents.length,
      unseated_students: unseated.map(studentSummary),
      approved_systems: partition.approved.length,
      online_systems: devices.length,
      offline_systems: partition.offlineAssigned.map((d) => d.system_number),
      spare_systems: spareDevices.length,
      preserved_offline_systems: preservedCount,
      assignments: pairs.map((pair, i) => ({
        admission_number: pair.student.admission_number,
        system_number: pair.device.system_number || null,
        hostname: pair.device.hostname || null,
        lab_row: pair.device.lab_row ?? null,
        lab_seat: pair.device.lab_seat ?? null,
        seat_position: i + 1,
      })),
    };
    const importSummary = {
      ...(pkg.summary || {}),
      expected_students: expectedStudents.length,
      expected_admissions: [...expectedAdmissions],
      seating_mode: mode,
      lab_agnostic: !preferAssignments,
      tally,
      class_code: classEntry?.canonical_code || null,
      subject_code: subjectEntry?.canonical_code || null,
      registry: registryTally,
      seating: {
        seated: pairs.length, unseated: unseated.length,
        approved_systems: partition.approved.length,
        online_systems: devices.length,
        offline_systems: partition.offlineAssigned.map((d) => d.system_number),
        spare_systems: spareDevices.length,
      },
    };
    const status = !seatingComplete
      ? 'imported_seating_incomplete'
      : extraBefore.length ? 'imported_with_tally_warning' : 'imported';
    record(db, pkg, 'import', exam.id, status, importSummary);
    return {
      exam_id: exam.id,
      subject_code: subjectEntry?.canonical_code || null,
      class_code: classEntry?.canonical_code || null,
      canonical: { subject: subjectEntry, class: classEntry, registry: registryTally },
      registry: registryTally,
      questions: qids.size,
      students: studentIds.size,
      expected_students: expectedStudents.length,
      seated: pairs.length,
      unseated: unseated.length,
      unseated_students: seating.unseated_students,
      unmapped_seats: unmapped,
      spare_systems: spareDevices.length,
      seating_mode: mode,
      seating,
      tally,
      readiness: readiness(db, exam.id),
    };
  })();
}

function readiness(db, examId) {
  ensureTable(db);
  registry.ensureCanonicalRegistry(db);
  const exam = db.prepare(`SELECT e.*,s.name subject_name,s.canonical_code subject_code,
      s.aliases subject_aliases,c.name class_name,c.canonical_code class_code,
      c.aliases class_aliases
    FROM exams e JOIN subjects s ON s.id=e.subject_id
    LEFT JOIN classes c ON c.id=e.class_id WHERE e.id=?`).get(examId);
  if (!exam) return null;
  const q = db.prepare('SELECT COUNT(*) c FROM exam_questions WHERE exam_id=?').get(examId).c;
  const labStudents = exam.class_id
    ? db.prepare('SELECT admission_number,surname,first_name,other_name FROM students WHERE class_id=? AND active=1').all(exam.class_id)
    : [];
  const plan = db.prepare(`SELECT * FROM seating_plans WHERE exam_id=?
    ORDER BY(status='locked') DESC,id DESC LIMIT 1`).get(examId);
  const seatedRows = plan ? db.prepare(`SELECT st.admission_number,st.class_id,st.active
      FROM seating_assignments sa JOIN students st ON st.id=sa.student_id
      WHERE sa.plan_id=?`).all(plan.id) : [];
  const seatedTotal = seatedRows.length;
  const unmapped = plan
    ? db.prepare(`SELECT COUNT(*) c FROM seating_assignments sa
        LEFT JOIN kiosk_devices kd ON kd.device_id=sa.device_id
          AND kd.approved=1 AND kd.is_active=1
        WHERE sa.plan_id=? AND kd.device_id IS NULL`).get(plan.id).c : 0;
  // Online = every active PC with a fresh heartbeat (approved or not),
  // so online = ready + online-unassigned + other online PCs adds up.
  const online = db.prepare(`SELECT COUNT(*) c FROM kiosk_devices
    WHERE is_active=1 AND last_heartbeat IS NOT NULL
      AND last_heartbeat>=datetime('now','-20 seconds')`).get().c;
  const approved = db.prepare(`SELECT COUNT(*) c FROM kiosk_devices
    WHERE approved=1 AND is_active=1`).get().c;
  const cameras = db.prepare('SELECT COUNT(*) c FROM cctv_cameras WHERE enabled=1').get().c;
  const pkg = db.prepare(`SELECT * FROM sync_packages WHERE exam_id=? AND direction='import'
    ORDER BY id DESC LIMIT 1`).get(examId)
    || db.prepare('SELECT * FROM sync_packages WHERE exam_id=? ORDER BY id DESC LIMIT 1').get(examId)
    || null;
  // Only an IMPORTED package means "exam received". A package exported
  // from this same PC (Advanced -> Export) must not make an unpaired
  // lab look like faculty sent the exam, nor supply its student list.
  const pkgReceived = pkg?.direction === 'import';
  let importSummary = {};
  try { importSummary = pkgReceived ? JSON.parse(pkg?.summary || '{}') : {}; } catch { importSummary = {}; }
  const expectedAdmissions = Array.isArray(importSummary.expected_admissions)
    ? importSummary.expected_admissions.map(String) : null;
  const labAdmissions = new Set(labStudents.map((s) => String(s.admission_number)));
  const expected = expectedAdmissions ? expectedAdmissions.length : labStudents.length;
  // Seated counts only expected students: seating an extra/other-class
  // student must not inflate seated past the expected total.
  const seated = expectedAdmissions
    ? seatedRows.filter((r) => expectedAdmissions.includes(String(r.admission_number))).length
    : seatedRows.filter((r) => r.class_id === exam.class_id && r.active === 1).length;
  const missingNow = expectedAdmissions
    ? expectedAdmissions.filter((a) => !labAdmissions.has(a)) : [];
  const extraNow = expectedAdmissions
    ? labStudents.filter((s) => !expectedAdmissions.includes(String(s.admission_number))) : [];
  const mode = plan?.mode || importSummary.seating_mode || 'normal';
  // Self-heal imported exams stuck in Draft (imported before auto-seating
  // published flow, or PCs approved after import): complete locked seating
  // for every package student means seating is published, Start Kiosk next.
  if (pkg?.direction === 'import' && exam.flow_state === 'draft'
    && plan?.status === 'locked' && expected > 0 && seated >= expected
    && unmapped === 0 && missingNow.length === 0) {
    db.prepare(`UPDATE exams SET flow_state='seating_published',is_published=1,
      is_released=0,published_at=COALESCE(published_at,datetime('now')) WHERE id=?`).run(exam.id);
    exam.flow_state = 'seating_published';
  }
  const seatedDevices = plan ? db.prepare(`SELECT kd.system_number,kd.hostname,
      kd.lab_row,kd.lab_seat,kd.approved,kd.is_active,
      kd.last_heartbeat>=datetime('now','-20 seconds') AS online
    FROM seating_assignments sa JOIN kiosk_devices kd ON kd.device_id=sa.device_id
    WHERE sa.plan_id=? ORDER BY sa.seat_position`).all(plan.id) : [];
  const offlineSeated = seatedDevices.filter((d) => !d.online);
  const partition = seatingDevices(db);
  const offlineAssigned = partition.offlineAssigned;
  // A PC is ready to use only when approved, online AND assigned a
  // permanent system number, lab row and seat. An online PC missing
  // any of those is not an available system: it is excluded from the
  // ready/spare counts below and named in the lab_assignment check,
  // instead of silently inflating "online" and "spare".
  const missingAssignment = (d) => !String(d.system_number || '').trim() || !d.lab_row || !d.lab_seat;
  const allActive = db.prepare('SELECT * FROM kiosk_devices WHERE is_active=1').all();
  const readySystems = allActive.filter((d) => d.approved && isDeviceOnline(d) && !missingAssignment(d)).length;
  const onlineUnassignedDevices = allActive.filter((d) => isDeviceOnline(d) && missingAssignment(d));
  const onlineUnassigned = onlineUnassignedDevices.length;
  const seatedUnassigned = seatedDevices.filter(missingAssignment);
  const seatedReady = seatedDevices.filter((d) => d.approved && d.is_active && d.online && !missingAssignment(d)).length;
  const nameList = (list) => {
    const names = list.map(deviceLabel);
    return names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
  };
  // Online-but-unassigned PCs block readiness when seating is short
  // (they could seat the remaining students once assigned); when every
  // student is already seated they are a clear warning, not a block.
  const assignmentBlocks = onlineUnassigned > 0 && expected > 0 && seated < expected;
  const assignmentWarns = !assignmentBlocks && (onlineUnassigned > 0 || seatedUnassigned.length > 0);
  const canonicalConflicts = registry.findConflicts(db);
  const registrySnapshot = registry.registrySnapshot(db);
  const registryCounts = {
    classes: registrySnapshot.classes.length,
    subjects: registrySnapshot.subjects.length,
  };
  // Spare = ready systems beyond the seated ones; offline, unapproved
  // or unassigned PCs never count as spares (approved - seated did).
  const onlineSpare = Math.max(0, readySystems - seatedReady);
  const spare = onlineSpare;
  const checks = [
    {
      key: 'package', label: 'Exam received', ok: pkgReceived,
      detail: !pkg ? 'No exam received from the Faculty Portal yet'
        : !pkgReceived ? 'Only an exam file exported from this lab PC exists — receive/import the faculty exam first'
        : pkg.status === 'imported_seating_incomplete' ? 'Exam received, but seating is not complete yet'
        : 'Exam received from the Faculty Portal',
    },
    {
      key: 'questions', label: 'Questions ready', ok: exam.num_questions > 0 && q >= exam.num_questions,
      detail: `${q} question(s) available · ${exam.num_questions} per student`,
    },
    {
      key: 'students', label: 'Students ready', ok: expected > 0 && missingNow.length === 0,
      detail: `${expected} student(s) expected in ${exam.class_name || 'this class'} · ${labStudents.length} in this lab`,
    },
    {
      key: 'class_tally', label: 'Student list match',
      // Extra students already in the lab class are a warning only: they
      // are not seated for this exam, so they must not block Start Kiosk
      // when every package student is present and seated. Missing package
      // students remain a blocker.
      ok: !!expectedAdmissions && missingNow.length === 0,
      status: !expectedAdmissions || missingNow.length > 0
        ? 'fail' : extraNow.length > 0 ? 'warn' : 'pass',
      warning: extraNow.length > 0,
      detail: expectedAdmissions
        ? `${expected - missingNow.length} of ${expected} exam students are in this lab class`
          + (extraNow.length > 0 ? ` · ${extraNow.length} extra student(s) in the lab class` : '')
          + (missingNow.length > 0
            ? ` · missing: ${missingNow.join(', ')}`
            : extraNow.length > 0
              ? ' · warning only — extra students are not seated for this exam'
              : '')
        : 'Receive the exam first so the student list can be checked',
    },
    {
      key: 'seating', label: 'Seating complete',
      ok: expected > 0 && seated >= expected && unmapped === 0,
      detail: `${seatingModeLabel(mode)} · ${seated} of ${expected} students seated in this lab`
        + (unmapped > 0 ? ` · ${unmapped} seated student(s) have no usable PC` : '')
        + ` · ${onlineSpare} spare system(s) ready`,
    },
    {
      key: 'pcs', label: 'Lab PCs ready',
      ok: seated > 0 && seated >= expected && offlineSeated.length === 0,
      detail: offlineSeated.length
        ? `Seated system(s) are offline: ${offlineSeated.map((d) => d.system_number || d.hostname).join(', ')} — switch those PCs on and start the kiosk agent, then Refresh`
        : seated < expected && offlineAssigned.length
          ? `Assigned system(s) are offline: ${offlineAssigned.map((d) => d.system_number).join(', ')} — seating uses ready online systems only; switch those PCs on and start the kiosk agent, then receive the exam again or redo seating`
          : `${readySystems} system(s) ready to use · ${onlineSpare} spare`
            + (onlineUnassigned > 0 ? ` · ${onlineUnassigned} online PC(s) not assigned, not counted` : ''),
    },
    {
      key: 'lab_assignment', label: 'Lab PCs assigned',
      ok: !assignmentBlocks,
      status: assignmentBlocks ? 'fail' : assignmentWarns ? 'warn' : 'pass',
      warning: assignmentWarns,
      detail: onlineUnassigned > 0
        ? `${onlineUnassigned} PC(s) are online but are missing a system number, row or seat (${nameList(onlineUnassignedDevices)}), so they cannot be used for seating or as spares. `
          + 'Open Laboratory, choose Assign system for each PC, then '
          + (assignmentBlocks ? 'receive the exam again so seating can use them.' : 'they will be ready for the next exam.')
        : seatedUnassigned.length > 0
          ? `Seated PC(s) are missing a system number, row or seat (${nameList(seatedUnassigned)}). Open Laboratory and choose Assign system for each PC.`
          : 'Every online lab PC has a system number, row and seat.',
    },
    {
      key: 'cameras', label: 'Cameras', ok: cameras > 0,
      detail: cameras > 0 ? `${cameras} camera(s) switched on` : 'No camera switched on (exam can still run)',
    },
    {
      key: 'canonical_subject', label: 'Subject',
      ok: !!exam.subject_code
        && registry.resolveCanonical(db, 'subject', { code: exam.subject_code })?.id === exam.subject_id,
      detail: exam.subject_code
        ? `${exam.subject_name} (${exam.subject_code})`
        : `${exam.subject_name} has no subject code yet`,
    },
    {
      key: 'canonical_class', label: 'Class',
      ok: !exam.class_id || (!!exam.class_code
        && registry.resolveCanonical(db, 'class', { code: exam.class_code })?.id === exam.class_id),
      detail: exam.class_id
        ? (exam.class_code ? `${exam.class_name} (${exam.class_code})` : `${exam.class_name} has no class code yet`)
        : 'No class assigned to this exam',
    },
    {
      key: 'canonical_registry', label: 'Class and subject list',
      ok: canonicalConflicts.length === 0,
      detail: canonicalConflicts.length
        ? `${canonicalConflicts.length} duplicate class/subject name(s) need fixing before the exam can start.`
        : `${registryCounts.classes} class(es) and ${registryCounts.subjects} subject(s), no duplicates`,
    },
    {
      key: 'flow', label: 'Exam step',
      ok: ['seating_published', 'kiosk_lobby', 'live', 'ended'].includes(exam.flow_state),
      detail: ({
        draft: 'Not started — seating is not ready yet',
        seating_published: 'Seating ready — next, start the kiosk',
        kiosk_lobby: 'Students are in the lobby — next, start the exam',
        live: 'Exam is running',
        ended: 'Exam ended — next, send the results',
      })[exam.flow_state] || 'Not started yet',
    },
  ];
  const ready = checks.filter((c) => c.key !== 'cameras').every((c) => c.ok);
  const blockers = checks.filter((c) => c.key !== 'cameras' && !c.ok)
    .map((c) => ({ key: c.key, label: c.label, detail: c.detail }));
  const warnings = checks.filter((c) => c.warning)
    .map((c) => ({ key: c.key, label: c.label, detail: c.detail }));
  const canonical = {
    subject: {
      id: exam.subject_id, name: exam.subject_name,
      canonical_code: exam.subject_code, code: exam.subject_code,
      aliases: registry.parseAliases(exam.subject_aliases),
    },
    class: exam.class_id ? {
      id: exam.class_id, name: exam.class_name,
      canonical_code: exam.class_code, code: exam.class_code,
      aliases: registry.parseAliases(exam.class_aliases),
    } : null,
    registry: registryCounts,
    conflicts: canonicalConflicts,
  };
  // One-glance pre-exam preview: everything the teacher confirms before
  // Start Kiosk, in one summary object (plus a plain-language line).
  const preExamPreview = {
    exam_id: exam.id,
    title: exam.title,
    subject: canonical.subject,
    class: canonical.class,
    subject_code: exam.subject_code,
    class_code: exam.class_code,
    flow_state: exam.flow_state,
    scheduled_date: exam.scheduled_date,
    scheduled_time: exam.scheduled_time,
    duration_minutes: exam.duration_minutes,
    questions: q,
    questions_per_student: exam.num_questions,
    expected_students: expected,
    lab_students: labStudents.length,
    missing_students: missingNow.length,
    extra_students: extraNow.length,
    seating_mode: mode,
    seating_mode_label: seatingModeLabel(mode),
    seated,
    seated_total: seatedTotal,
    unseated: Math.max(0, expected - seated),
    unmapped,
    approved_systems: approved,
    online_systems: online,
    // Ready = approved + online + system number/row/seat assigned.
    // Online-but-unassigned PCs are reported separately, never as ready.
    ready_systems: readySystems,
    online_unassigned_systems: onlineUnassigned,
    spare_systems: spare,
    ready_spare_systems: onlineSpare,
    cameras,
    package_status: pkg ? pkg.status : null,
    package_direction: pkg ? pkg.direction : null,
    exam_received: pkgReceived,
    ready,
    ready_to_start_kiosk: ready && exam.flow_state === 'seating_published',
    blockers,
    warnings,
    summary: `${exam.title} · ${exam.subject_name} (${exam.subject_code || 'no code'})`
      + ` · ${exam.class_name || 'no class'}${exam.class_code ? ` (${exam.class_code})` : ''}`
      + ` · ${q} question(s), ${expected} expected student(s), ${seated} seated`
      + ` (${seatingModeLabel(mode)}), ${onlineSpare} spare system(s) ready`
      + (onlineUnassigned > 0 ? `, ${onlineUnassigned} online PC(s) not assigned` : '')
      // "READY" only means ready to Start Kiosk; in lobby/live/ended
      // say the actual step instead of implying start again.
      + ` · ${exam.flow_state !== 'seating_published'
        ? ({ draft: 'not ready: seating is not published', kiosk_lobby: 'students in lobby',
            live: 'exam running', ended: 'exam ended' })[exam.flow_state] || 'not started'
        : ready
          ? warnings.length ? `READY with warning: ${warnings.map((w) => w.label).join(', ')}` : 'READY'
          : `not ready: ${blockers.map((b) => b.label).join(', ')}`}`,
  };
  return {
    exam: {
      id: exam.id, title: exam.title, subject_name: exam.subject_name,
      subject_code: exam.subject_code,
      class_name: exam.class_name, class_code: exam.class_code,
      flow_state: exam.flow_state,
    },
    ready,
    ready_to_start_kiosk: ready && exam.flow_state === 'seating_published',
    exam_received: pkgReceived,
    checks,
    blockers,
    warnings,
    canonical,
    pre_exam_preview: preExamPreview,
    counts: {
      questions: q, students: labStudents.length, expected_students: expected,
      missing_students: missingNow.length, extra_students: extraNow.length,
      seated, seated_total: seatedTotal, unmapped, online, approved, spare, online_spare: onlineSpare, cameras,
      ready_systems: readySystems, online_unassigned: onlineUnassigned,
    },
    seating_mode: mode,
    seating_mode_label: seatingModeLabel(mode),
    tally: {
      expected_students: expected,
      lab_students: labStudents.length,
      missing_in_lab: missingNow,
      extra_in_lab: extraNow.map(studentSummary),
      import_tally: importSummary.tally || null,
    },
    package: pkg,
  };
}

function buildResultsPackage(db, examId) {
  ensureTable(db);
  registry.ensureCanonicalRegistry(db);
  const exam = db.prepare(`SELECT e.*,s.name subject_name,s.canonical_code subject_code,
      s.aliases subject_aliases,c.name class_name,c.canonical_code class_code,
      c.aliases class_aliases
    FROM exams e JOIN subjects s ON s.id=e.subject_id
    LEFT JOIN classes c ON c.id=e.class_id WHERE e.id=?`).get(examId);
  if (!exam) throw Object.assign(new Error('Exam not found.'), { status: 404 });
  const attempts = db.prepare(`SELECT a.*,st.admission_number,st.surname,st.first_name
    FROM exam_attempts a JOIN students st ON st.id=a.student_id
    WHERE a.exam_id=? ORDER BY st.admission_number`).all(examId);
  for (const a of attempts) {
    a.answers = db.prepare(`SELECT question_id,selected_option,is_skipped,is_flagged,
      text_answer,manual_marks,manual_feedback,answered_at
      FROM attempt_answers WHERE attempt_id=?`).all(a.id);
  }
  const certificates = db.prepare(`SELECT certificate_number,attempt_id,student_id,score,
    total_questions,percentage,passed,issued_at,status,signature,signing_key_id
    FROM certificates WHERE exam_id=?`).all(examId);
  const payload = {
    format: 'proctify-sync-v1', kind: 'results', package_id: crypto.randomUUID(),
    created_at: new Date().toISOString(), source: 'lab-server', online_student_mode: false,
    registry: registry.registrySnapshot(db),
    exam: {
      external_ref: exam.external_ref || `exam-${exam.id}`, title: exam.title,
      subject_name: exam.subject_name, subject_code: exam.subject_code,
      subject_canonical_code: exam.subject_code,
      subject_aliases: registry.parseAliases(exam.subject_aliases),
      class_name: exam.class_name, class_code: exam.class_code,
      class_canonical_code: exam.class_code,
      class_aliases: registry.parseAliases(exam.class_aliases),
      flow_state: exam.flow_state,
    },
    attempts, certificates,
    summary: {
      subject_code: exam.subject_code, class_code: exam.class_code,
      attempts: attempts.length,
      submitted: attempts.filter((a) => ['submitted', 'auto_submitted'].includes(a.status)).length,
      certificates: certificates.length,
    },
  };
  const pkg = signPackage(payload);
  record(db, pkg, 'export', examId, 'results_exported');
  return pkg;
}
function syncStatus(db) {
  ensureTable(db);
  return {
    model: 'faculty-prepare-online-lab-execute-offline',
    online_student_mode: false,
    packages: db.prepare(`SELECT package_id,kind,direction,exam_id,checksum,status,summary,created_at
      FROM sync_packages ORDER BY id DESC LIMIT 50`).all(),
    counts: db.prepare(`SELECT direction,kind,COUNT(*) c FROM sync_packages
      GROUP BY direction,kind`).all(),
    // The Sync page resumes THIS exam's preview/conduct steps; it must
    // not guess the newest-scheduled exam in the lab.
    latest_imported_exam_id: db.prepare(`SELECT exam_id FROM sync_packages
      WHERE direction='import' AND kind='exam' AND exam_id IS NOT NULL
      ORDER BY id DESC LIMIT 1`).get()?.exam_id ?? null,
  };
}

module.exports = {
  buildExamPackage, importExamPackage, buildResultsPackage, readiness, syncStatus,
  verifyPackage, ensureTable, canonical, sha, normalizeSeatingMode, physicalOrder,
  setCachedPackageKey, hasCachedPackageKey,
};
