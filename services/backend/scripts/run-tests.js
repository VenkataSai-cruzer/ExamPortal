// Runs the backend suite and, on failure in CI, emits the failing-test
// summary as a GitHub annotation so the exact failure is visible without
// downloading job logs.
const { spawn } = require('child_process');
const path = require('path');

const child = spawn(process.execPath,
  ['--test', '--test-concurrency=2', 'tests/*.test.js'],
  { cwd: path.join(__dirname, '..'), env: process.env });
let out = '';
child.stdout.on('data', (d) => { out += d; process.stdout.write(d); });
child.stderr.on('data', (d) => { out += d; process.stderr.write(d); });
child.on('close', (code) => {
  if (code !== 0 && process.env.GITHUB_ACTIONS) {
    const bad = out.split('\n').filter((l) => /^not ok /.test(l)).join('\n');
    const idx = out.lastIndexOf('failing tests:');
    const summary = ((bad ? bad + '\n' : '') + (idx >= 0 ? out.slice(idx, idx + 2000) : out.slice(-2000))).slice(0, 3000)
      .replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    console.log(`::error title=Backend test failures::${summary}`);
  }
  process.exit(code ?? 1);
});
