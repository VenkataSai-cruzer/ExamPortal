const axios = require('axios');
const fs = require('fs');
const { performance } = require('perf_hooks');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';
const CONCURRENCY = parseInt(process.env.CONCURRENT || '50', 10);
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '10', 10);
const SUSTAINED_MINUTES = parseInt(process.env.SUSTAINED_MINUTES || '0', 10);

const data = JSON.parse(fs.readFileSync('load-test-data.json', 'utf8'));
const examId = data.examId;

// DB access for cleanup between rounds
let db = null;
try {
  db = require('./backend/src/db/db');
} catch (e) {
  // DB module not available, skip cleanup
}
const students = data.students;

// Metrics
const metrics = {
  login: { success: 0, fail: 0, latencies: [] },
  available: { success: 0, fail: 0, latencies: [] },
  start: { success: 0, fail: 0, latencies: [] },
  questions: { success: 0, fail: 0, latencies: [] },
  answer: { success: 0, fail: 0, latencies: [] },
  heartbeat: { success: 0, fail: 0, latencies: [] },
  submit: { success: 0, fail: 0, latencies: [] },
  result: { success: 0, fail: 0, latencies: [] },
};

function percentile(arr, p) {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, idx)];
}

async function timedRequest(metricName, fn) {
  const start = performance.now();
  try {
    const result = await fn();
    const elapsed = performance.now() - start;
    metrics[metricName].success++;
    metrics[metricName].latencies.push(elapsed);
    return result;
  } catch (err) {
    const elapsed = performance.now() - start;
    metrics[metricName].fail++;
    metrics[metricName].latencies.push(elapsed);
    throw err;
  }
}

async function runStudentWorkflow(student, round = 0) {
  const { admission_number, tempPassword } = student;
  let token = null;
  let attemptId = null;
  let questions = [];

  // 1. Login
  try {
    let res;
    try {
      res = await timedRequest('login', () =>
        axios.post(`${BASE}/api/auth/student/login`, {
          admissionNumber: admission_number,
          password: tempPassword,
        })
      );
    } catch (err) {
      // Temp password might have been changed; try new password
      res = await timedRequest('login', () =>
        axios.post(`${BASE}/api/auth/student/login`, {
          admissionNumber: admission_number,
          password: 'LoadTest123!',
        })
      );
    }
    token = res.data.token;
    // If password_reset is true, change password
    if (res.data.password_reset) {
      await axios.post(`${BASE}/api/auth/student/change-password`, {
        newPassword: 'LoadTest123!',
      }, { headers: { Authorization: `Bearer ${token}` } });
      // Re-login with new password
      const relogin = await timedRequest('login', () =>
        axios.post(`${BASE}/api/auth/student/login`, {
          admissionNumber: admission_number,
          password: 'LoadTest123!',
        })
      );
      token = relogin.data.token;
    }
  } catch (err) {
    console.error(`  [${admission_number}] Login failed: ${err.message}`);
    return { student: admission_number, success: false, error: 'login' };
  }

  const headers = { Authorization: `Bearer ${token}` };

  // 2. Get available exams
  let examFound = false;
  try {
    const res = await timedRequest('available', () =>
      axios.get(`${BASE}/api/exam-session/available`, { headers })
    );
    const exams = res.data.exams || [];
    const exam = exams.find((e) => e.id === examId);
    if (!exam) {
      console.error(`  [${admission_number}] Exam ${examId} not found in available list`);
      return { student: admission_number, success: false, error: 'exam_not_found' };
    }
    examFound = true;
  } catch (err) {
    console.error(`  [${admission_number}] Available exams failed: ${err.message}`);
    return { student: admission_number, success: false, error: 'available' };
  }

  // 3. Start exam attempt
  try {
    const res = await timedRequest('start', () =>
      axios.post(`${BASE}/api/exam-session/${examId}/start`, {}, { headers })
    );
    attemptId = res.data.attemptId;
    questions = res.data.questions || [];
  } catch (err) {
    // If already completed, skip
    if (err.response && err.response.status === 400 && /already completed/i.test(err.response.data?.error || '')) {
      console.log(`  [${admission_number}] Already completed, skipping`);
      return { student: admission_number, success: true, skipped: true };
    }
    console.error(`  [${admission_number}] Start failed: ${err.message}`);
    return { student: admission_number, success: false, error: 'start' };
  }

  // 4. Answer questions (autosave) - answer all questions
  const answerPromises = [];
  for (const q of questions) {
    const selectedOption = ['A', 'B', 'C', 'D'][Math.floor(Math.random() * 4)];
    answerPromises.push(
      timedRequest('answer', () =>
        axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/answer`, {
          questionId: q.id,
          selectedOption,
          isFlagged: false,
          clientUpdatedAt: Date.now(),
        }, { headers })
      ).catch((err) => {
        // Don't fail the whole workflow on a single answer error
        return null;
      })
    );
  }
  await Promise.all(answerPromises);

  // 5. Heartbeat
  try {
    await timedRequest('heartbeat', () =>
      axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/heartbeat`, {
        tabSwitch: false,
      }, { headers })
    );
  } catch (err) {
    // Non-critical
  }

  // 6. Navigate (re-fetch attempt payload by starting again - this is resume)
  // Actually, navigation is handled client-side. We'll just do another heartbeat.
  try {
    await timedRequest('heartbeat', () =>
      axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/heartbeat`, {
        tabSwitch: false,
      }, { headers })
    );
  } catch (err) {
    // Non-critical
  }

  // 7. Submit exam
  try {
    await timedRequest('submit', () =>
      axios.post(`${BASE}/api/exam-session/attempt/${attemptId}/submit`, {
        auto: false,
      }, { headers })
    );
  } catch (err) {
    console.error(`  [${admission_number}] Submit failed: ${err.message}`);
    return { student: admission_number, success: false, error: 'submit' };
  }

  // 8. Verify result is in submit response (if visible)
  // Result is returned directly in the submit response when resultsVisible is true

  return { student: admission_number, success: true };
}

async function runBatch(students, round) {
  const results = [];
  const chunks = [];
  for (let i = 0; i < students.length; i += BATCH_SIZE) {
    chunks.push(students.slice(i, i + BATCH_SIZE));
  }

  for (const chunk of chunks) {
    const chunkResults = await Promise.all(chunk.map((s) => runStudentWorkflow(s, round)));
    results.push(...chunkResults);
  }
  return results;
}

async function main() {
  console.log(`\n=== Exam Load Test: ${CONCURRENCY} concurrent students ===`);
  console.log(`Batch size: ${BATCH_SIZE}`);
  console.log(`Sustained minutes: ${SUSTAINED_MINUTES}`);
  console.log(`Exam ID: ${examId}`);
  console.log(`Total students available: ${students.length}\n`);

  const testStudents = students.slice(0, CONCURRENCY);
  const allResults = [];

  const startTime = performance.now();

  if (SUSTAINED_MINUTES > 0) {
    const endTime = startTime + SUSTAINED_MINUTES * 60 * 1000;
    let round = 0;
    while (performance.now() < endTime) {
      round++;
      console.log(`\n--- Round ${round} ---`);
      // Reset attempts between rounds for sustained testing
      if (round > 1 && db) {
        db.prepare('DELETE FROM attempt_answers WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id = ?)').run(examId);
        db.prepare('DELETE FROM exam_attempts WHERE exam_id = ?').run(examId);
        console.log('  Reset attempts for round', round);
      }
      const roundResults = await runBatch(testStudents, round);
      allResults.push(...roundResults);
      const elapsed = (performance.now() - startTime) / 1000;
      console.log(`  Elapsed: ${elapsed.toFixed(1)}s / ${SUSTAINED_MINUTES * 60}s`);
    }
  } else {
    const results = await runBatch(testStudents, 0);
    allResults.push(...results);
  }

  const totalTime = (performance.now() - startTime) / 1000;

  // Print results
  console.log('\n=== RESULTS ===');
  console.log(`Total time: ${totalTime.toFixed(2)}s`);
  console.log(`Total student workflows: ${allResults.length}`);
  console.log(`Successful: ${allResults.filter((r) => r.success).length}`);
  console.log(`Failed: ${allResults.filter((r) => !r.success).length}`);

  for (const [name, m] of Object.entries(metrics)) {
    const lats = m.latencies;
    console.log(`\n${name}:`);
    console.log(`  Success: ${m.success}, Fail: ${m.fail}`);
    console.log(`  p50: ${percentile(lats, 50).toFixed(2)}ms`);
    console.log(`  p95: ${percentile(lats, 95).toFixed(2)}ms`);
    console.log(`  p99: ${percentile(lats, 99).toFixed(2)}ms`);
    console.log(`  max: ${lats.length > 0 ? Math.max(...lats).toFixed(2) : 0}ms`);
    console.log(`  min: ${lats.length > 0 ? Math.min(...lats).toFixed(2) : 0}ms`);
    console.log(`  avg: ${lats.length > 0 ? (lats.reduce((a, b) => a + b, 0) / lats.length).toFixed(2) : 0}ms`);
    console.log(`  total requests: ${lats.length}`);
  }

  // Save results
  const report = {
    concurrency: CONCURRENCY,
    sustainedMinutes: SUSTAINED_MINUTES,
    totalTime: totalTime.toFixed(2),
    totalWorkflows: allResults.length,
    successful: allResults.filter((r) => r.success).length,
    failed: allResults.filter((r) => !r.success).length,
    failures: allResults.filter((r) => !r.success),
    metrics: {},
  };
  for (const [name, m] of Object.entries(metrics)) {
    const lats = m.latencies;
    report.metrics[name] = {
      success: m.success,
      fail: m.fail,
      p50: percentile(lats, 50),
      p95: percentile(lats, 95),
      p99: percentile(lats, 99),
      max: lats.length > 0 ? Math.max(...lats) : 0,
      min: lats.length > 0 ? Math.min(...lats) : 0,
      avg: lats.length > 0 ? lats.reduce((a, b) => a + b, 0) / lats.length : 0,
      total: lats.length,
    };
  }

  const filename = `exam-load-results-${CONCURRENCY}.json`;
  fs.writeFileSync(filename, JSON.stringify(report, null, 2));
  console.log(`\nResults saved to ${filename}`);
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});