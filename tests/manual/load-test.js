// Load test script for CBT Examination System
// Verifies system stability under concurrent load
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';
const CONCURRENT_USERS = parseInt(process.env.CONCURRENT || '10');
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '5'); // concurrent requests per batch

async function runLoadTest() {
  const results = {
    successfulLogins: 0,
    failedLogins: 0,
    healthChecks: 0,
    failedHealthChecks: 0,
    latencySamples: [],
    errors: [],
  };

  // Step 1: Create test students directly in database with unique admission numbers
  console.log(`\n=== Step 1: Create ${CONCURRENT_USERS} test students in DB ===`);
  const testStudents = [];
  const baseAdmission = 200; // Start from 200 to avoid conflict with existing student 101
  for (let i = 1; i <= CONCURRENT_USERS; i++) {
    const admissionNum = baseAdmission + i;
    const tempPwd = `TempPass${String(i).padStart(2, '0')}`;
    const passwordHash = bcrypt.hashSync(tempPwd, 10);
    
    const db = require('./backend/src/db/db');
    const result = db.prepare(
      `INSERT INTO students (admission_number, surname, first_name, other_name, class_id, password_hash, password_reset) 
       VALUES (?, ?, ?, ?, ?, ?, 1)`
    ).run(`${admissionNum}`, `TestStudent${i}`, `Test`, null, 1, passwordHash);
    
    testStudents.push({
      admissionNumber: `${admissionNum}`,
      tempPassword: tempPwd,
    });
  }
  console.log(`${testStudents.length} students created in database`);

  // Step 2: Student logins with temp passwords (batches)
  console.log('\n=== Step 2: Student Logins with temp passwords ===');
  for (let batch = 0; batch < CONCURRENT_USERS; batch += BATCH_SIZE) {
    const batchStudents = testStudents.slice(batch, batch + BATCH_SIZE);
    const promises = batchStudents.map(student => 
      axios.post(`${BASE_URL}/api/auth/student/login`, {
        admissionNumber: student.admissionNumber,
        password: student.tempPassword
      }).then(() => {
        results.successfulLogins++;
      }).catch((err) => {
        results.failedLogins++;
        results.errors.push(`Login error for ${student.admissionNumber}: ${err.response?.data?.error || err.message}`);
      })
    );
    await Promise.all(promises);
  }
  console.log(`${results.successfulLogins}/${testStudents.length} logins successful`);

  // Step 3: Concurrent health checks (the core load test)
  console.log('\n=== Step 3: Concurrent Health Checks (stress test) ===');
  const totalHealthChecks = CONCURRENT_USERS * 5; // 5x the users
  const batches = Math.ceil(totalHealthChecks / BATCH_SIZE);
  
  for (let batch = 0; batch < batches; batch++) {
    const promises = [];
    const batchCount = Math.min(BATCH_SIZE, totalHealthChecks - batch * BATCH_SIZE);
    
    for (let i = 0; i < batchCount; i++) {
      promises.push(
        axios.get(`${BASE_URL}/api/health`).then((res) => {
          const latency = Date.now() - (res.request.time || Date.now());
          results.latencySamples.push(latency);
          results.healthChecks++;
        }).catch((err) => {
          results.failedHealthChecks++;
          results.errors.push(`Health check error: ${err.message}`);
        })
      );
    }
    await Promise.all(promises);
  }
  console.log(`${results.healthChecks}/${totalHealthChecks} health checks successful`);

  // Step 4: Summary
  console.log('\n=== Load Test Summary ===');
  console.log(`Students created: ${CONCURRENT_USERS}`);
  console.log(`Successful logins: ${results.successfulLogins}/${CONCURRENT_USERS}`);
  console.log(`Failed logins: ${results.failedLogins}/${CONCURRENT_USERS}`);
  console.log(`Health checks: ${results.healthChecks}/${totalHealthChecks}`);
  console.log(`Failed health checks: ${results.failedHealthChecks}`);
  
  if (results.latencySamples.length > 0) {
    const sorted = [...results.latencySamples].sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length * 0.5)];
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    const p99 = sorted[Math.floor(sorted.length * 0.99)];
    const avg = results.latencySamples.reduce((a, b) => a + b, 0) / results.latencySamples.length;
    console.log(`\nLatency percentiles:`);
    console.log(`  p50: ${p50}ms`);
    console.log(`  p95: ${p95}ms`);
    console.log(`  p99: ${p99}ms`);
    console.log(`  Average: ${Math.round(avg)}ms`);
    console.log(`\nMax latency: ${Math.max(...sorted)}ms`);
    console.log(`\nTarget 100ms threshold: ${Math.max(...sorted) > 100 ? 'FAILED' : 'PASSED'}`);
  }

  if (results.errors.length > 0) {
    console.log(`\nErrors (showing first 5):`);
    results.errors.slice(0, 5).forEach(e => console.log(`  - ${e}`));
  }

  // Write results to file
  const outputPath = path.join(process.cwd(), 'load-test-results.json');
  fs.writeFileSync(outputPath, JSON.stringify(results, null, 2));
  console.log(`\nResults written to: ${outputPath}`);
}

runLoadTest().catch(err => {
  console.error('Load test failed:', err);
  process.exit(1);
});
