// One-time installation for the CBT Kiosk Agent on student lab PCs.
// Usage:
//   node deployment/scripts/kiosk-agent-install.js --server-url http://SERVER-IP:3000 [--kiosk-exe "C:\\path\\kiosk.exe"]
// What it does:
//  - creates %APPDATA%\\cbt-agent
//  - writes config.json (serverUrl, optional kioskExe)
//  - creates a unique device id (device-id.txt) if missing
//  - registers the device with the server and stores the device token (device-token.txt)
//  - on Windows, creates a logon scheduled task so the agent starts automatically
//    (the agent does NOT launch the student kiosk; the kiosk only opens on a
//    teacher-issued kiosk:start command).
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}
function usage() {
  console.error('Usage: node kiosk-agent-install.js --server-url <url> [--kiosk-exe <path>]');
  process.exit(1);
}

const serverUrlArg = argValue('--server-url') || process.env.CBT_AGENT_SERVER_URL || null;
const kioskExeArg = argValue('--kiosk-exe') || process.env.CBT_KIOSK_EXE || null;

const APPDATA = process.env.APPDATA || os.homedir();
const CFG_DIR = path.join(APPDATA, 'cbt-agent');
const CONFIG_FILE = path.join(CFG_DIR, 'config.json');
const DEVICE_ID_FILE = path.join(CFG_DIR, 'device-id.txt');
const DEVICE_TOKEN_FILE = path.join(CFG_DIR, 'device-token.txt');

function readTextFile(file) {
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch (e) { return null; }
}

function writeConfig(serverUrl, kioskExe) {
  fs.mkdirSync(CFG_DIR, { recursive: true });
  if (fs.existsSync(CONFIG_FILE)) {
    console.log('Config already exists:', CONFIG_FILE);
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  }
  const cfg = { serverUrl: serverUrl.replace(/\/+$/, ''), agentVersion: 'agent-1.0.0' };
  if (kioskExe) cfg.kioskExe = kioskExe;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  console.log('Config written:', CONFIG_FILE);
  return cfg;
}

function getOrCreateDeviceId() {
  fs.mkdirSync(CFG_DIR, { recursive: true });
  let deviceId = readTextFile(DEVICE_ID_FILE);
  if (deviceId) return deviceId;
  deviceId = (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));
  fs.writeFileSync(DEVICE_ID_FILE, deviceId, 'utf8');
  console.log('Device id created:', deviceId);
  return deviceId;
}

function hasDeviceToken(token) {
  return typeof token === 'string' && token.trim().length > 0;
}

async function registerDevice({ serverUrl, deviceId, tokenFile = DEVICE_TOKEN_FILE, fetchImpl = fetch }) {
  let token = readTextFile(tokenFile);
  // Preserve an existing valid token; do not create a duplicate registration.
  if (hasDeviceToken(token)) {
    console.log('Device token loaded for', deviceId);
    return token;
  }

  try {
    const res = await fetchImpl(`${serverUrl}/api/kiosk/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        device_id: deviceId,
        hostname: os.hostname(),
        device_label: os.hostname(),
        app_version: 'agent-1.0.0',
        os_info: `${process.platform} ${os.release()}`,
      }),
    });
    if (res.status === 403) {
      token = readTextFile(tokenFile);
      if (hasDeviceToken(token)) console.log('Device token loaded for', deviceId);
      return token;
    }
    if (!res.ok) {
      console.warn('Registration failed (status ' + res.status + '). The agent will retry.');
      return null;
    }
    const data = await res.json();
    if (data && data.device_token) {
      token = data.device_token;
      fs.writeFileSync(tokenFile, token, 'utf8');
      console.log('Device registered:', deviceId);
      console.log('Device token loaded for', deviceId);
    }
    return token;
  } catch (e) {
    console.warn('Could not reach server (' + e.message + '). The agent will retry.');
    return null;
  }
}

function isElevated() {
  if (process.platform !== 'win32') return true;
  try {
    execFileSync('net', ['session'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function buildScheduledTaskCommand(nodePath, agentPath) {
  // Quote both paths so spaces such as "C:\\Program Files" and "E:\\Exam Portal" are preserved.
  return `"${nodePath}" "${agentPath}"`;
}

function buildScheduledTaskArgs({ taskName, command }) {
  return ['/Create', '/TN', taskName, '/TR', command, '/SC', 'ONLOGON', '/RL', 'HIGHEST', '/F'];
}

function createScheduledTask({ nodePath, agentPath, taskName = 'CBT Kiosk Agent', execFileSyncImpl = execFileSync, command } = {}) {
  const cmd = command || buildScheduledTaskCommand(nodePath, agentPath);
  try {
    execFileSyncImpl('schtasks.exe', buildScheduledTaskArgs({ taskName, command: cmd }), { stdio: 'ignore' });
    return { created: true, taskName, command: cmd };
  } catch (e) {
    const message = e && e.message ? e.message : String(e);
    if (/access is denied/i.test(message)) {
      return {
        created: false,
        taskName,
        command: cmd,
        error: 'Administrator privileges are required to create the scheduled task. Run this installer from an elevated (Administrator) Command Prompt or PowerShell, then rerun it; existing configuration and device credentials will be preserved.',
      };
    }
    return {
      created: false,
      taskName,
      command: cmd,
      error: 'Scheduled task creation failed: ' + message,
    };
  }
}

function taskExists(taskName = 'CBT Kiosk Agent', execFileSyncImpl = execFileSync) {
  // The platform guard only applies to the real schtasks.exe; an injected
  // implementation (tests) should run on any platform.
  if (process.platform !== 'win32' && execFileSyncImpl === execFileSync) return false;
  try {
    execFileSyncImpl('schtasks.exe', ['/Query', '/TN', taskName], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

async function install() {
  if (!serverUrlArg) usage();
  const serverUrl = serverUrlArg;
  const kioskExe = kioskExeArg;

  const cfg = writeConfig(serverUrl, kioskExe);
  const resolvedServerUrl = (cfg && cfg.serverUrl) || serverUrl.replace(/\/+$/, '');
  const deviceId = getOrCreateDeviceId();
  const token = await registerDevice({ serverUrl: resolvedServerUrl, deviceId });

  const result = {
    config: true,
    deviceId,
    registered: hasDeviceToken(token),
    taskCreated: false,
    taskError: null,
  };

  const agentCandidates = [
    path.join(__dirname, '..', '..', 'services', 'kiosk-agent', 'agent.js'),
    path.join(process.cwd(), 'services', 'kiosk-agent', 'agent.js'),
    path.join(process.cwd(), 'agent.js'),
  ];
  const agentPath = agentCandidates.find((p) => fs.existsSync(p)) || agentCandidates[0];

  if (process.platform === 'win32') {
    if (!isElevated()) {
      result.taskError = 'Administrator privileges are required to create the scheduled task. Run this installer from an elevated (Administrator) Command Prompt or PowerShell, then rerun it; existing configuration and device credentials will be preserved.';
      console.error(result.taskError);
    } else {
      const taskResult = createScheduledTask({
        nodePath: process.execPath,
        agentPath,
        taskName: 'CBT Kiosk Agent',
      });
      result.taskCreated = taskResult.created;
      result.taskError = taskResult.error || null;
      if (taskResult.created) {
        console.log('Scheduled task created: ' + taskResult.taskName);
      } else {
        console.error(taskResult.error);
      }
    }
  } else {
    console.log('Not Windows - skipping scheduled task creation.');
  }

  console.log('Installation status:', JSON.stringify({
    config: result.config,
    deviceId: result.deviceId,
    registered: result.registered,
    taskCreated: result.taskCreated,
  }));

  return result;
}

module.exports = {
  buildScheduledTaskCommand,
  buildScheduledTaskArgs,
  buildTaskCommand: buildScheduledTaskCommand,
  createScheduledTask,
  installScheduledTask: createScheduledTask,
  taskExists,
  isElevated,
  hasDeviceToken,
  registerDevice,
  install,
};

if (require.main === module) {
  if (!serverUrlArg) usage();
  install().then((result) => {
    if (process.platform === 'win32' && !result.taskCreated) process.exitCode = 1;
  }).catch((e) => {
    console.error(e && e.message ? e.message : e);
    process.exit(1);
  });
}
