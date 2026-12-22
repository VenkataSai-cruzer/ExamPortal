#!/usr/bin/env node
// Lab simulation: prove the whole exam day works before entering the lab.
//
// Simulates N student PCs (default 60) against a running server:
// register+approve kiosks, seating, release, concurrent student login,
// forced password change, exam start, autosave of every answer,
// heartbeats, a crash-resume, tab-switch flags, teacher warning,
// concurrent submit, scoring, results, certificates, audit chain.
//
//   node scripts/lab-simulation.js
//   STUDENTS=30 EXAMPORTAL_URL=http://127.0.0.1:3000 ADMIN_PASS=... node scripts/lab-simulation.js
//
// Exit code 0 only if every student finishes with the expected score.

const BASE = (process.env.EXAMPORTAL_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || process.env.CBT_ADMIN_PASSWORD || 'admin123';
const N = Number(process.env.STUDENTS || 60);
const QUESTIONS = 10;
const latencies = [];
let failures = 0;

async function api(method, path, body, token, attempt = 0) {
  const started = Date.now();
  let res;
  try {
    res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // Real kiosks retry transient network failures; do the same.
    if (attempt < 4) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      return api(method, path, body, token, attempt + 1);
    }
    throw new Error(`${method} ${path} network failure: ${err.cause ? err.cause.code || err.cause.message : err.message}`);
  }
  latencies.push(Date.now() - started);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${data.error || ''}`);
  return data;
}

function check(name, condition, detail = '') {
  console.log(`${condition ? '  ✓' : '  ✗ FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures++;
}

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main() {
  console.log(`Lab simulation: ${N} student PCs against ${BASE}`);
  const t0 = Date.now();
  const admin = (await api('POST', '/api/auth/admin/login', { username: ADMIN_USER, password: ADMIN_PASS })).token;

  const stamp = Date.now().toString(36);
  const classId = (await api('POST', '/api/meta/classes', { name: `Sim Class ${stamp}` }, admin)).id;
  const subjectId = (await api('POST', '/api/meta/subjects', { name: `Sim Subject ${stamp}` }, admin)).id;

  const questionIds = [];
  for (let i = 0; i < QUESTIONS; i++) {
    const q = await api('POST', '/api/questions', {
      subject_id: subjectId, question_text: `Sim question ${i + 1}`,
      option_a: 'Right', option_b: 'Wrong', option_c: 'Wrong', option_d: 'Wrong',
      correct_option: 'A', difficulty: ['easy', 'medium', 'hard'][i % 3],
    }, admin);
    questionIds.push(q.id);
  }

  // Create students (sequential setup; the exam itself is concurrent)
  const students = [];
  for (let i = 0; i < N; i++) {
    const admission = `SIM${stamp}${String(i + 1).padStart(3, '0')}`.toUpperCase();
    const created = await api('POST', '/api/students', {
      admission_number: admission, surname: 'Sim', first_name: `Student${i + 1}`, class_id: classId,
    }, admin);
    students.push({ admission, tempPassword: created.temporaryPassword });
  }
  const allStudents = (await api('GET', '/api/students', null, admin)).students;
  for (const s of students) s.id = allStudents.find((x) => x.admission_number === s.admission).id;
  console.log(`Setup: class, subject, ${QUESTIONS} questions, ${N} students`);

  const exam = await api('POST', '/api/exams', {
    title: `Lab Simulation Exam ${stamp}`, subject_id: subjectId, class_id: classId,
    scheduled_date: new Date().toISOString().slice(0, 10), scheduled_time: '09:00',
    duration_minutes: 30, num_questions: QUESTIONS, question_ids: questionIds,
  }, admin);
  await api('POST', `/api/exams/${exam.id}/publish`, {}, admin);
  await api('POST', `/api/exams/${exam.id}/release`, {}, admin);

  // Register + approve N kiosk PCs
  const deviceIds = [];
  for (let i = 0; i < N; i++) {
    const deviceId = `sim-pc-${stamp}-${i + 1}`;
    const reg = await api('POST', '/api/kiosk/register', { device_id: deviceId, hostname: `LAB-PC-${i + 1}` });
    await api('POST', '/api/kiosk/heartbeat', {}, reg.device_token);
    deviceIds.push({ deviceId, token: reg.device_token });
  }
  const devices = (await api('GET', '/api/admin/kiosks/devices', null, admin)).devices;
  for (const d of deviceIds) {
    const row = devices.find((x) => x.device_id === d.deviceId);
    await api('PATCH', `/api/admin/kiosks/devices/${row.id}`, { approved: true, is_active: true }, admin);
    await api('POST', '/api/kiosk/heartbeat', {}, d.token);
  }
  console.log(`Kiosks: ${N} PCs registered + approved`);

  const plan = await api('POST', '/api/admin/seating/plans', {
    exam_id: exam.id, mode: 'random',
    student_ids: students.map((s) => s.id), device_ids: deviceIds.map((d) => d.deviceId),
  }, admin);
  await api('POST', `/api/admin/seating/plans/${plan.planId}/lock`, {}, admin);
  const kioskStart = await api('POST', '/api/admin/kiosks/start', { examId: exam.id, planId: plan.planId }, admin);
  check('exam pushed to all PCs', kioskStart.results.length === N, `${kioskStart.results.length}/${N}`);
  const tokenByStudent = {};
  for (const r of kioskStart.results) tokenByStudent[r.studentId || r.student_id] = r.assignmentToken;

  // Concurrent: every student logs in, changes password, starts, answers
  const examPhaseStart = Date.now();
  const sessions = [];
  const BATCH = 15;
  for (let i = 0; i < students.length; i += BATCH) {
    const batch = students.slice(i, i + BATCH);
    sessions.push(...await Promise.all(batch.map(async (s) => {
    const assignmentToken = tokenByStudent[s.id];
    const first = await api('POST', '/api/auth/student/login',
      { admissionNumber: s.admission, password: s.tempPassword, assignmentToken });
    await api('POST', '/api/auth/student/change-password',
      { currentPassword: s.tempPassword, newPassword: 'student-pass-123' }, first.token);
    const login = await api('POST', '/api/auth/student/login',
      { admissionNumber: s.admission, password: 'student-pass-123', assignmentToken });
    const start = await api('POST', `/api/exam-session/${exam.id}/start`, {}, login.token);
    return { ...s, token: login.token, attemptId: start.attemptId, questions: start.questions, assignmentToken };
    })));
    if (i + BATCH < students.length) await new Promise((r) => setTimeout(r, 2000));
  }
  check('all students logged in + started concurrently', sessions.length === N,
    `${Date.now() - examPhaseStart}ms for login+start wave`);

  await Promise.all(sessions.map(async (s, idx) => {
    for (const q of s.questions) {
      await api('POST', `/api/exam-session/attempt/${s.attemptId}/answer`,
        { questionId: q.id, selectedOption: 'A', clientUpdatedAt: Date.now() }, s.token);
    }
    await api('POST', `/api/exam-session/attempt/${s.attemptId}/heartbeat`,
      { tabSwitch: idx % 10 === 0 }, s.token);
  }));
  console.log(`Answers: ${N * QUESTIONS} autosaves done`);

  // Crash-resume: student 1 "restarts" — re-login + start must resume
  const crashed = sessions[0];
  const relogin = await api('POST', '/api/auth/student/login',
    { admissionNumber: crashed.admission, password: 'student-pass-123', assignmentToken: crashed.assignmentToken });
  const resumed = await api('POST', `/api/exam-session/${exam.id}/start`, {}, relogin.token);
  check('crash-resume returns same attempt', resumed.attemptId === crashed.attemptId);
  const answeredAfterResume = (resumed.questions || []).filter((q) => q.selectedOption || q.selected_option).length;
  check('answers survive crash', answeredAfterResume === QUESTIONS, `${answeredAfterResume}/${QUESTIONS} kept`);
  crashed.token = relogin.token;

  // Teacher view under load + a warning
  const live = await api('GET', `/api/admin/live/exams/${exam.id}`, null, admin);
  check('live grid sees everyone writing', live.summary.in_progress === N, `${live.summary.in_progress}/${N}`);
  check('tab-switch flags recorded', live.summary.flagged >= Math.floor(N / 10), `${live.summary.flagged} flagged`);
  await api('POST', `/api/admin/live/attempts/${sessions[1].attemptId}/warn`,
    { message: 'Eyes on your screen', reason: 'Simulation check' }, admin);
  await api('POST', `/api/admin/live/attempts/${sessions[1].attemptId}/extend`,
    { minutes: 5, reason: 'Simulation check' }, admin);
  console.log('Teacher: live grid + warning + extra time OK');

  // Concurrent submit + duplicate submit must not double-count
  await Promise.all(sessions.map((s) =>
    api('POST', `/api/exam-session/attempt/${s.attemptId}/submit`, {}, s.token)));
  await api('POST', `/api/exam-session/attempt/${sessions[2].attemptId}/submit`, {}, sessions[2].token)
    .catch(() => ({})); // duplicate: rejected or idempotent, either is safe

  const results = await api('GET', `/api/results/exam/${exam.id}`, null, admin);
  const rows = results.results || results.attempts || [];
  check('every student has a result', rows.length === N, `${rows.length}/${N}`);
  check('every score is perfect (all answered A)', rows.every((r) => Number(r.score) === QUESTIONS));
  await api('POST', `/api/exams/${exam.id}/publish-results`, {}, admin);

  const certs = await api('POST', '/api/certificates/generate', { examId: exam.id, issuerName: 'Principal' }, admin);
  console.log(`Certificates: generation responded (${JSON.stringify(certs).slice(0, 80)}…)`);
  const chain = await api('GET', '/api/admin/activity-log/verify', null, admin);
  check('audit hash chain valid after simulation', chain.valid === true, `${chain.checked} entries`);

  console.log(`\nRequests: ${latencies.length}, p50 ${percentile(latencies, 50)}ms, ` +
    `p95 ${percentile(latencies, 95)}ms, max ${Math.max(...latencies)}ms`);
  console.log(`Total simulation time: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (failures) {
    console.error(`\nLAB SIMULATION FAILED: ${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('\nLAB SIMULATION PASSED — ready for the real lab');
}

main().catch((err) => {
  console.error('Simulation error:', err.message);
  process.exit(1);
});
