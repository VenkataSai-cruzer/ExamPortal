// Load services/backend/.env regardless of the folder the server is
// started from (repo root, backend folder, installer) — a cwd-only
// lookup silently ignored the pairing setup block pasted there.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
require('dotenv').config(); // cwd .env may add, never override above
const express = require('express');
const http = require('http');
const https = require('https');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');

const db = require('./db/db'); // initializes DB on first import
require('./utils/crashLog').installCrashHandlers(db.DATA_DIR);
const { getLocalIPs, getPrimaryLocalIP } = require('./utils/network');
const clientTracker = require('./utils/clientTracker');
const { finalizeExpiredAttempts } = require('./utils/finalizeAttempt');
const { JWT_SECRET, hashToken } = require('./middleware/auth');
const { gzipStatic } = require('./utils/staticGzip');
const apiLatency = require('./utils/apiLatency');

const authRoutes = require('./routes/auth');
const studentRoutes = require('./routes/students');
const questionRoutes = require('./routes/questions');
const examRoutes = require('./routes/exams');
const examSessionRoutes = require('./routes/examSession');
const resultRoutes = require('./routes/results');
const reportRoutes = require('./routes/reports');
const metaRoutes = require('./routes/meta');
const adminRoutes = require('./routes/admin');
const studentImportPreviewRoutes = require('./routes/admin/studentImportPreview');
const cctvRoutes = require('./routes/cctv');
const staffRoutes = require('./routes/staff');
const generationRoutes = require('./routes/generation');
const certificateRoutes = require('./routes/certificates');
const certificateTemplatesRoutes = require('./routes/certificateTemplates');
const verifyRoutes = require('./routes/verify');
const kiosksRoutes = require('./routes/kiosks');
const kioskDeviceRoutes = require('./routes/kioskDevice');
const seatingRoutes = require('./routes/seating');
const releasesRoutes = require('./routes/releases');
const liveRoutes = require('./routes/live');
const importRoutes = require('./routes/import');
const syncRoutes = require('./routes/sync');
const labReadinessRoutes = require('./routes/labReadiness');
const { errorHandler, apiNotFound } = require('./middleware/errorHandler');

const app = express();
const { loadTlsOptions } = require('./utils/tls');
const tlsOptions = loadTlsOptions();
const server = tlsOptions ? https.createServer(tlsOptions, app) : http.createServer(app);
const PROTOCOL = tlsOptions ? 'https' : 'http';
if (tlsOptions) {
  app.use((req, res, next) => {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
}
function isAllowedOrigin(origin) {
  if (!origin) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  if (/^https?:\/\/(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)\d+\.\d+(?::\d+)?$/i.test(origin)) return true;
  return false;
}
function socketCorsOrigin(origin, callback) {
  callback(null, isAllowedOrigin(origin));
}
const io = new Server(server, { cors: { origin: socketCorsOrigin, credentials: true } });
app.set('io', io);

const PORT = process.env.PORT || 3000;

app.use(cors({ origin: (origin, callback) => callback(null, isAllowedOrigin(origin)), credentials: true }));
// LAN hardening (Teacher portal stays reachable on the lab LAN by
// design): stop clickjacking/MIME-sniffing of the admin UI, and never
// let a shared lab browser cache API responses (questions, answer
// key, results) for the next student on that PC.
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(apiLatency.apiLatencyMiddleware);

// -------------------- API routes --------------------
app.use('/api/auth', authRoutes);
app.use('/api/students', studentRoutes);
app.use('/api/questions', questionRoutes);
app.use('/api/exams', examRoutes);
app.use('/api/exam-session', examSessionRoutes);
app.use('/api/results', resultRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/meta', metaRoutes);
app.use('/api/admin', adminRoutes);
// Attach the initialized database explicitly instead of relying on a
// module-load capture of the shared singleton.
studentImportPreviewRoutes.setDb(db);
app.use('/api/admin/students/import', studentImportPreviewRoutes);
app.use('/api/cctv', cctvRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/generate', generationRoutes);
app.use('/api/certificates', certificateRoutes);
app.use('/api/certificate-templates', certificateTemplatesRoutes);
app.use('/api/verify', verifyRoutes);
app.use('/api/admin/kiosks', kiosksRoutes);
app.use('/api/kiosk', kioskDeviceRoutes);
app.use('/api/admin/seating', seatingRoutes);
app.use('/api/admin/releases', releasesRoutes);
app.use('/api/admin/live', liveRoutes);
app.use('/api/import', importRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/admin/lab-readiness', labReadinessRoutes);

// -------------------- Student import staging cleanup --------------------
// Runs once after database initialization and then periodically. It only ever
// touches the private staging directory; expired previews keep their records
// (retention rules) while their staged files are removed.
const { sweepImportStaging } = require('./services/importStaging');
// Preview staging tables are created on demand by the router; create them before
// the first sweep so a fresh database can clean up orphaned staged files too.
try {
  require('./db/previewSchema').ensurePreviewTables(db);
} catch (err) {
  console.error('[student-import] preview staging schema unavailable:', (err && (err.code || err.name)) || 'Error');
}
function runImportStagingCleanup() {
  try {
    const result = sweepImportStaging({ db });
    if (result.removedFiles || result.removedDirectories || result.markedExpired) {
      console.log(`[student-import] staged cleanup: files=${result.removedFiles}, directories=${result.removedDirectories}, expired=${result.markedExpired}`);
    }
  } catch (err) {
    console.error('[student-import] staged cleanup failed:', (err && (err.code || err.name)) || 'Error');
  }
}
runImportStagingCleanup();
const importCleanupInterval = Math.max(
  60 * 1000,
  Number(process.env.CBT_IMPORT_CLEANUP_INTERVAL_MS) || 15 * 60 * 1000
);
const importCleanupTimer = setInterval(runImportStagingCleanup, importCleanupInterval);
if (typeof importCleanupTimer.unref === 'function') importCleanupTimer.unref();

// Daily local DB backup (retention-pruned, same folder as Admin ->
// Backup) so preparation-only weeks still have a recent copy, not
// just exam days. Never blocks startup or an exam.
try {
  const { logActivity } = require('./utils/activityLog');
  require('./services/labReadiness').startDailyBackupScheduler({
    db, dataDir: db.DATA_DIR, logActivity,
  });
} catch (err) {
  console.error('[backup] daily backup scheduler unavailable:', err.message);
}

app.get('/api/health', (req, res) => {
  let dbOk = true;
  // The Teacher Electron shell gates its update restart on this: never
  // restart the lab server under a live exam. No exam title/id here —
  // health is reachable from the whole LAN.
  let liveExam = { active: false, flowState: null, inProgressAttempts: 0 };
  try {
    const db = require('./db/db');
    // Health must be O(1): it gates the Teacher dashboard load, the
    // kiosk load retry and a 5s Teacher poll. The old integrity pragma
    // is a full-database scan run synchronously (better-sqlite3), so
    // every health call blocked the whole server for as long as the
    // scan took -- on a grown lab DB that alone made loading crawl
    // and could exceed the shell's 3s health timeout, looping the
    // loading screen. Full integrity still runs in diagnostics /
    // backup paths, where it belongs.
    db.prepare('SELECT 1 AS ok').get();
    dbOk = true;
    const live = require('./utils/liveExam').liveExamState(db);
    liveExam = { active: live.active, flowState: live.flowState,
      inProgressAttempts: live.inProgressAttempts };
  } catch (e) {
    dbOk = false;
    liveExam = { active: true, flowState: null, inProgressAttempts: 0, unknown: true };
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json({ service: 'proctify-teacher', status: dbOk ? 'ok' : 'degraded', db: dbOk ? 'ok' : 'error', localIPs: getLocalIPs(), primaryIP: getPrimaryLocalIP(), port: PORT, tls: !!tlsOptions, version: require('../package.json').version, frontendBuild: frontendBuildId(), uptimeSeconds: Math.floor(process.uptime()), apiLatency: apiLatency.snapshot(), liveExam });
});

// Unknown /api/* is a JSON 404 (registered after /api/health above,
// before static/SPA serving so it can never return index.html).
app.use('/api', apiNotFound);

// -------------------- Sample import templates (downloadable from the UI) --------------------
const samplesDir = [process.env.CBT_SAMPLES_DIR,
  path.join(__dirname, '..', '..', 'samples'), // packaged: resources/samples
  path.join(__dirname, '..', '..', '..', 'samples'), // repo root samples/
].find((d) => d && fs.existsSync(d));
if (samplesDir) {
  app.use('/samples', express.static(samplesDir));
}

// -------------------- Serve built frontend (production / Electron mode) --------------------
// Root cause of "export still broken after update": index.html was
// cacheable, so browsers kept loading the OLD hashed JS bundle (with
// the old export code) after a rebuild. Fix: index.html is never
// cached, hashed assets are immutable, and /api/health reports the
// exact frontend build being served so stale UI is visible at once.
// Repo layout: apps/teacher/dist. Packaged Teacher: resources/frontend/dist
// (backend lives in resources/backend). Without this the installed app
// served the API only and the dashboard was a 404.
function resolveDist(envValue, packagedRel, repoRel) {
  const candidates = [envValue,
    path.join(__dirname, '..', '..', packagedRel),
    path.join(__dirname, '..', '..', '..', repoRel)];
  return candidates.find((d) => d && fs.existsSync(path.join(d, 'index.html'))) || candidates[1];
}
const frontendDist = resolveDist(process.env.CBT_FRONTEND_DIST,
  path.join('frontend', 'dist'), path.join('apps', 'teacher', 'dist'));
let frontendBuildCache = { mtimeMs: 0, id: null };
function frontendBuildId() {
  // Called on every /api/health: cache by index.html mtime instead of
  // re-reading and re-scanning the file each time.
  try {
    const indexPath = path.join(frontendDist, 'index.html');
    const { mtimeMs } = fs.statSync(indexPath);
    if (frontendBuildCache.mtimeMs === mtimeMs) return frontendBuildCache.id;
    const html = fs.readFileSync(indexPath, 'utf8');
    const m = html.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/);
    frontendBuildCache = { mtimeMs, id: m ? m[1] : null };
    return frontendBuildCache.id;
  } catch (e) { return null; }
}
function staticCacheHeaders(res, filePath) {
  if (filePath.endsWith('index.html')) {
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
  } else if (/assets[/\\][^/\\]+-[A-Za-z0-9_-]{6,}\.(js|css)$/.test(filePath)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}
if (fs.existsSync(frontendDist)) {
  app.use(gzipStatic(frontendDist));
  app.use(express.static(frontendDist, { setHeaders: staticCacheHeaders }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    if (req.path.startsWith('/student-app')) return next();
    if (req.path.startsWith('/samples')) return next();
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

// Student-only kiosk frontend build (isolated from admin UI).
const studentDist = resolveDist(process.env.CBT_STUDENT_DIST,
  path.join('frontend', 'dist-student'), path.join('apps', 'teacher', 'dist-student'));
if (fs.existsSync(studentDist)) {
  app.use(gzipStatic(studentDist, '/student-app'));
  app.use('/student-app', express.static(studentDist, { setHeaders: staticCacheHeaders }));
  app.get('/student-app/*', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, must-revalidate');
    res.sendFile(path.join(studentDist, 'index.html'));
  });
}

// Global error handler: malformed JSON / oversized bodies / sync
// route throws answer JSON instead of Express's HTML stack page.
app.use(errorHandler);

// -------------------- Socket.io: real-time LAN presence --------------------
// Students connect a socket once logged in, so the admin dashboard can show
// live connection counts, active exam-takers, and disconnect notices.
io.on('connection', (socket) => {
  socket.on('student:identify', (payload) => {
    try {
      if (!payload || typeof payload.token !== 'string') return;
      const decoded = jwt.verify(payload.token, JWT_SECRET);
      if (decoded.role !== 'student') return;

      const student = db.prepare('SELECT * FROM students WHERE id = ?').get(decoded.id);
      if (!student) return;
      // Same single-session check as REST: a force-logged-out (or
      // superseded) token must not rejoin presence / the student room.
      if (!student.active_token || (student.active_token !== payload.token && student.active_token !== hashToken(payload.token))) return;

      clientTracker.addClient(socket.id, {
        studentId: student.id,
        admissionNumber: student.admission_number,
        name: `${student.surname} ${student.first_name}`,
        ip: socket.handshake.address,
        examId: payload.examId || null,
      });

      socket.data.studentId = student.id;
      socket.studentId = student.id;
      socket.join('students');
      socket.join(`student:${student.id}`);

      io.to('admins').emit('admin:clientsUpdated', {
        count: clientTracker.getCount(),
        clients: clientTracker.getUniqueClients(),
      });
    } catch (err) {
      // invalid token - ignore silently, REST auth still governs real actions
    }
  });

  // End Exam phase 1: client flushed pending answers, then acks.
  // Ack is accepted only for that student's own in-progress attempt.
  socket.on('exam:flush-ack', (payload) => {
    try {
      const studentId = socket.data.studentId;
      if (!studentId || !payload) return;
      const attempt = db.prepare(
        'SELECT id, exam_id FROM exam_attempts WHERE id = ? AND student_id = ?'
      ).get(Number(payload.attemptId), studentId);
      if (!attempt || attempt.exam_id !== Number(payload.examId)) return;
      require('./utils/endFlush').ackFlush({
        flushId: payload.flushId, examId: payload.examId,
        attemptId: attempt.id, studentId,
      });
    } catch (err) {}
  });

  socket.on('student:examStarted', (payload) => {
    if (!payload || typeof payload !== 'object') return;
    clientTracker.updateClient(socket.id, { examId: payload.examId, examTitle: payload.examTitle });
    io.to('admins').emit('admin:clientsUpdated', { count: clientTracker.getCount(), clients: clientTracker.getUniqueClients() });
  });

  socket.on('admin:identify', (payload) => {
    try {
      const token = payload && payload.token;
      if (!token) return;
      const decoded = jwt.verify(token, JWT_SECRET);
      // Accept any active faculty identity (admin, teacher, or faculty) for the
      // admins room. Student identities are rejected. This mirrors the
      // requireFaculty permission model used by the REST API.
      if (decoded.role !== 'admin' && decoded.role !== 'teacher' && decoded.role !== 'faculty') return;
      // Reconnection repeats authorization: a deactivated account cannot
      // re-enter the admins room.
      const staff = db.prepare('SELECT active FROM admin WHERE id = ?').get(decoded.id);
      if (!staff || !staff.active) return;
      socket.join('admins');
      socket.emit('admin:clientsUpdated', { count: clientTracker.getCount(), clients: clientTracker.getUniqueClients() });
    } catch (err) {
      // ignore invalid token; REST auth still governs real actions
    }
  });

  // Device (background agent) identification -> join device room
  socket.on('device:identify', (payload) => {
    try {
      const token = payload && payload.token;
      if (!token) { socket.emit('device:identify-failed', { reason: 'missing-token' }); return; }
      // verify by hashing against db
      const crypto = require('crypto');
      const hash = crypto.createHash('sha256').update(String(token)).digest('hex');
      const { findDeviceByTokenHash, mergeDuplicateDevices } = require('./utils/labDevices');
      const found = findDeviceByTokenHash(db, hash);
      if (!found) { socket.emit('device:identify-failed', { reason: 'unknown-device' }); return; }
      // update heartbeat, then heal any duplicate row for this PC so the
      // agent joins the canonical (approved, system-numbered) room.
      db.prepare(`UPDATE kiosk_devices SET last_heartbeat = datetime('now'), last_seen_ip = ?, updated_at = datetime('now') WHERE device_id = ?`).run(socket.handshake.address, found.device_id);
      const dev = mergeDuplicateDevices(db,
        db.prepare('SELECT * FROM kiosk_devices WHERE device_id = ?').get(found.device_id));
      socket.join(`device:${dev.device_id}`);
      socket.deviceId = dev.device_id;
      socket.emit('device:identified', { deviceId: dev.device_id });

      // Reconcile commands that were sent while this device was offline.
      // The device was offline, so these commands were not received; deliver them now.
      const pending = db.prepare(`SELECT * FROM device_commands WHERE device_id = ? AND status = 'sent' ORDER BY id`).all(dev.device_id);
      for (const cmd of pending) {
        if (cmd.command === 'START_KIOSK') {
          let payloadObj = {};
          try { payloadObj = cmd.payload ? JSON.parse(cmd.payload) : {}; } catch (e) {}
          // Late PC: it missed the publish-time launch. The stored
          // payload has no assignment token (by design), so mint a
          // fresh session/token and open kiosk mode now, provided the
          // exam is still published and the student has not submitted.
          const exam = payloadObj.examId
            ? db.prepare('SELECT * FROM exams WHERE id = ?').get(payloadObj.examId) : null;
          const submitted = payloadObj.studentId && payloadObj.examId
            ? db.prepare(`SELECT id FROM exam_attempts WHERE exam_id = ? AND student_id = ?
                          AND status IN ('submitted','auto_submitted')`).get(payloadObj.examId, payloadObj.studentId)
            : null;
          const plan = exam
            ? db.prepare(`SELECT * FROM seating_plans WHERE exam_id = ? AND status = 'locked' ORDER BY id DESC LIMIT 1`).get(exam.id)
            : null;
          const seatStillMatches = plan && payloadObj.studentId && db.prepare(
            'SELECT id FROM seating_assignments WHERE plan_id = ? AND student_id = ? AND device_id = ?'
          ).get(plan.id, payloadObj.studentId, dev.device_id);
          if (exam && exam.is_published && ['kiosk_lobby', 'live'].includes(exam.flow_state) && !submitted && plan && seatStillMatches) {
            const { startKiosksForPlan } = require('./utils/kioskLaunch');
            startKiosksForPlan({
              examId: exam.id, planId: plan.id, io,
              serverUrl: `${socket.handshake.secure ? 'https' : 'http'}://${socket.handshake.headers.host}`,
              actorId: null, ip: socket.handshake.address, onlyDeviceId: dev.device_id,
            });
            db.prepare(`UPDATE device_commands SET status = 'acked', acked_at = datetime('now') WHERE id = ?`).run(cmd.id);
          } else {
            // Stale launch (exam ended/stopped or student moved to a spare):
            // cancel it so this PC never opens the wrong student's exam.
            db.prepare(`UPDATE device_commands SET status = 'acked', acked_at = datetime('now') WHERE id = ?`).run(cmd.id);
          }
        } else if (cmd.command === 'STOP_EXAM') {
          let payloadObj = { examId: undefined };
          try { if (cmd.payload) payloadObj = JSON.parse(cmd.payload); } catch (e) {}
          io.to(socket.id).emit('kiosk:stop', { commandId: cmd.id, ...payloadObj });
        } else if (cmd.command === 'CHECK_UPDATE') {
          io.to(socket.id).emit('kiosk:update-check', { commandId: cmd.id });
        }
      }
    } catch (err) {}
  });

  socket.on('device:ack', (payload) => {
    try {
      if (!socket.deviceId) return;
      const cmdId = payload && payload.commandId;
      if (cmdId) {
        // 'received' is progress, not completion: the command stays
        // open until window_open ('started') / failed, so heartbeat
        // redelivery and launch retry keep working exactly as before.
        const ackStatus = payload && payload.status;
        const { setLaunchState } = require('./utils/launchState');
        if (ackStatus === 'received') setLaunchState(db, cmdId, 'received');
        else {
          db.prepare(`UPDATE device_commands SET status = ?, acked_at = datetime('now') WHERE id = ? AND device_id = ?`)
            .run(ackStatus === 'failed' ? 'failed' : 'acked', cmdId, socket.deviceId);
          if (ackStatus === 'failed') setLaunchState(db, cmdId, 'failed', 'Kiosk failed to open on this PC.');
          else if (ackStatus === 'started') setLaunchState(db, cmdId, 'window_open');
        }
      }
      io.to('admins').emit('kiosk:ack', { deviceId: socket.deviceId, commandId: cmdId, status: payload && payload.status });
    } catch (err) {}
  });

  socket.on('disconnect', () => {
    clientTracker.removeClient(socket.id);
    io.to('admins').emit('admin:clientsUpdated', { count: clientTracker.getCount(), clients: clientTracker.getUniqueClients() });
  });
});

// Periodically finalize expired attempts even if clients are disconnected.
setInterval(() => {
  try { finalizeExpiredAttempts(); } catch (err) { console.error('Expired attempt finalization failed:', err); }
}, 30000);
try { finalizeExpiredAttempts(); } catch (err) { console.error(err); }

// Graceful shutdown for service managers / restarts.
function gracefulShutdown(signal) {
  try { require('./utils/nativeDetector').stop(); } catch (e) {}
  console.log(`Received ${signal}; shutting down gracefully...`);
  try { finalizeExpiredAttempts(); } catch (e) {}
  server.close(() => {
    try { db.close && db.close(); } catch (e) {}
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Start scheduled private GitHub release checks (graceful: never blocks exam system).
try {
  if (typeof releasesRoutes.startReleaseScheduler === 'function') releasesRoutes.startReleaseScheduler();
  // initial delayed check
  setTimeout(() => { releasesRoutes.checkGitHubReleases().catch(() => {}); }, 5000);
} catch (e) { console.error('Release scheduler start failed:', e.message); }

const { startDiscoveryResponder } = require('./utils/discovery');
const { startFrigatePoller } = require('./utils/frigatePoller');
startFrigatePoller(app);
startDiscoveryResponder({ protocol: PROTOCOL, port: PORT });

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLocalIPs();
  console.log('');
  console.log('================================================================');
  console.log('  CBT Server is running');
  console.log(`  Local:    ${PROTOCOL}://localhost:${PORT}`);
  ips.forEach((ip) => console.log(`  Network:  ${PROTOCOL}://${ip}:${PORT}  <-- share this with students`));
  if (!tlsOptions) {
    console.log('  WARNING: running over plain HTTP. Passwords/tokens are visible on the LAN.');
    console.log('           Enable TLS: node scripts/generate-lan-cert.js (see README).');
  }
  console.log('================================================================');
  console.log('');
  // One-time CCTV setup: resume detection automatically if it was
  // enabled before (deliberate Stop is respected). Delayed so the
  // server is fully answering before the detector posts alerts.
  setTimeout(() => {
    if (cctvRoutes.resumeNativeDetection) {
      cctvRoutes.resumeNativeDetection(PORT).catch((e) =>
        console.error('CCTV auto-resume error:', e.message));
    }
  }, 2000);
});

module.exports = { app, server, io };
