const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const mod = require('../../../deployment/scripts/kiosk-agent-install.js');

test('scheduled task command quotes paths with spaces', () => {
  const cmd = mod.buildScheduledTaskCommand(
    'C:\\Program Files\\nodejs\\node.exe',
    'E:\\Exam Portal\\kiosk-agent\\agent.js'
  );
  assert.strictEqual(cmd, '"C:\\Program Files\\nodejs\\node.exe" "E:\\Exam Portal\\kiosk-agent\\agent.js"');
});

test('scheduled task args quote task name and command', () => {
  const args = mod.buildScheduledTaskArgs({
    taskName: 'CBT Kiosk Agent',
    command: mod.buildScheduledTaskCommand('C:\\Program Files\\nodejs\\node.exe', 'E:\\Exam Portal\\kiosk-agent\\agent.js'),
  });
  const tnIndex = args.indexOf('/TN');
  const trIndex = args.indexOf('/TR');
  assert.strictEqual(args[tnIndex + 1], 'CBT Kiosk Agent');
  assert.strictEqual(args[trIndex + 1], '"C:\\Program Files\\nodejs\\node.exe" "E:\\Exam Portal\\kiosk-agent\\agent.js"');
});

test('createScheduledTask reports success when schtasks succeeds', () => {
  let called = false;
  let capturedArgs = null;
  const exec = (file, args) => {
    called = true;
    capturedArgs = args;
    return '';
  };
  const result = mod.createScheduledTask({
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    agentPath: 'E:\\Exam Portal\\kiosk-agent\\agent.js',
    taskName: 'CBT Kiosk Agent',
    execFileSyncImpl: exec,
  });
  assert.strictEqual(result.created, true);
  assert.strictEqual(called, true);
  assert.strictEqual(capturedArgs[capturedArgs.indexOf('/TN') + 1], 'CBT Kiosk Agent');
});

test('createScheduledTask reports clear elevation error when access is denied', () => {
  const exec = () => { throw new Error('ERROR: Access is denied.'); };
  const result = mod.createScheduledTask({
    nodePath: 'C:\\Program Files\\nodejs\\node.exe',
    agentPath: 'E:\\Exam Portal\\kiosk-agent\\agent.js',
    taskName: 'CBT Kiosk Agent',
    execFileSyncImpl: exec,
  });
  assert.strictEqual(result.created, false);
  assert.match(result.error, /Administrator privileges are required/i);
});

test('taskExists uses Task Scheduler query', () => {
  let queried = false;
  const exec = (file, args) => {
    queried = true;
    if (args[0] !== '/Query' || args[2] !== 'CBT Kiosk Agent') throw new Error('bad query');
    return '';
  };
  assert.strictEqual(mod.taskExists('CBT Kiosk Agent', exec), true);
  assert.strictEqual(queried, true);

  const failingExec = () => { throw new Error('missing'); };
  assert.strictEqual(mod.taskExists('CBT Kiosk Agent', failingExec), false);
});

test('registerDevice preserves existing token and does not call server', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cbt-agent-test-'));
  const tokenFile = path.join(dir, 'device-token.txt');
  fs.writeFileSync(tokenFile, 'existing-token', 'utf8');

  let fetchCalled = false;
  const fetchImpl = async () => { fetchCalled = true; throw new Error('should not be called'); };
  const token = await mod.registerDevice({
    serverUrl: 'http://127.0.0.1:9999',
    deviceId: 'device-1',
    tokenFile,
    fetchImpl,
  });

  assert.strictEqual(token, 'existing-token');
  assert.strictEqual(fetchCalled, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
