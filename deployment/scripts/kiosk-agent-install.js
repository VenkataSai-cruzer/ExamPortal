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
// Teacher serves HTTPS with a self-signed lab certificate; without
// this, registration from this installer always fails on HTTPS.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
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

// Must match services/kiosk-agent/agent.js exactly, or the config and
// token written here are invisible to the agent (on Linux this script
// used ~/cbt-agent while the agent reads ~/.config/cbt-agent).
function resolveCfgDir(env = process.env, platform = process.platform, homeDir = os.homedir()) {
  if (env.CBT_AGENT_HOME) return env.CBT_AGENT_HOME;
  if (platform === 'win32') return path.join(env.APPDATA || homeDir, 'cbt-agent');
  if (platform === 'linux') return path.join(env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'cbt-agent');
  return path.join(homeDir, 'cbt-agent');
}
const CFG_DIR = resolveCfgDir();
const CONFIG_FILE = path.join(CFG_DIR, 'config.json');
const DEVICE_ID_FILE = path.join(CFG_DIR, 'device-id.txt');
const DEVICE_TOKEN_FILE = path.join(CFG_DIR, 'device-token.txt');

function readTextFile(file) {
  try { return fs.readFileSync(file, 'utf8').trim() || null; } catch (e) { return null; }
}

function writeConfig(serverUrl, kioskExe, configFile = CONFIG_FILE) {
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {}; } catch (e) {}
  // Re-running the installer with a new --server-url/--kiosk-exe must
  // actually apply it (the usual reason to re-run is a moved Teacher);
  // previously the existing config silently won and nothing changed.
  if (serverUrl) cfg.serverUrl = serverUrl.replace(/\/+$/, '');
  if (kioskExe) cfg.kioskExe = kioskExe;
  if (!cfg.agentVersion) cfg.agentVersion = 'agent-1.0.0';
  const tmp = `${configFile}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, configFile);
  console.log('Config written:', configFile);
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
      signal: AbortSignal.timeout(8000),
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
      const tmp = `${tokenFile}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, token, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, tokenFile);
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
  return ['/Create', '/TN', taskName, '/TR', command, '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F'];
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
  resolveCfgDir,
  writeConfig,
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
