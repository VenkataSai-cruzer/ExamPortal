const axios = require('axios');
const fs = require('fs');
const BASE = 'http://127.0.0.1:3000';

async function main() {
  const state = JSON.parse(fs.readFileSync('recovery-test-state.json', 'utf8'));
  const headers = { Authorization: 'Bearer ' + state.token };

  // Submit first time
  const r1 = await axios.post(`${BASE}/api/exam-session/attempt/${state.attemptId}/submit`, { auto: false }, { headers });
  console.log('First submit resultAvailable:', r1.data.resultAvailable);

  // Submit second time
  const r2 = await axios.post(`${BASE}/api/exam-session/attempt/${state.attemptId}/submit`, { auto: false }, { headers });
  console.log('Second submit resultAvailable:', r2.data.resultAvailable);

  // Check DB
  const db = require('./backend/src/db/db');
  const count = db.prepare('SELECT COUNT(*) as c FROM exam_attempts WHERE id = ?').get(state.attemptId);
  console.log('Attempt count in DB:', count.c);

  const attempt = db.prepare('SELECT status, score FROM exam_attempts WHERE id = ?').get(state.attemptId);
  console.log('Attempt status:', attempt.status, 'score:', attempt.score);
}

main().catch(err => console.error('Error:', err.response ? err.response.data : err.message));
