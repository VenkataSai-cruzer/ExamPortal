// Virtual lab simulation harness.
//
// Boots the REAL Teacher backend and N REAL kiosk agents
// (services/kiosk-agent/agent.js), each with its own identity home,
// hostname and fake kiosk window (helpers/fakeKiosk.js), talking over
// real HTTP + Socket.IO on localhost — the same LAN protocol the lab
// uses, minus Electron and physical PCs.
//
// This exists so full flows (student PCs on before Teacher, approve,
// Start Kiosk, Stop, Start again, reboot a PC, Teacher restart,
// Update-all, exam, results) are proven by automated tests instead of
// by hand on two laptops after every release. It does NOT prove:
// Electron window rendering/fullscreen, Windows UAC/installers,
// UDP discovery broadcast on a real switch, or lab load.
const { spawn } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const axios = require('axios');
const testSpawnEnv = require('./spawnEnv');

const BACKEND_DIR = path.join(__dirname, '..', '..');
const AGENT_JS = path.join(BACKEND_DIR, '..', 'kiosk-agent', 'agent.js');
const FAKE_KIOSK_JS = path.join(__dirname, 'fakeKiosk.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

class VirtualLab {
  constructor({ pcCount = 3 } = {}) {
    this.pcCount = pcCount;
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), 'proctify-virtual-lab-'));
    this.dataDir = path.join(this.root, 'teacher-data');
    this.teacher = null;
    this.teacherLog = '';
    this.pcs = [];
    for (let i = 1; i <= pcCount; i++) {
      const home = path.join(this.root, `pc-${i}`);
      fs.mkdirSync(home, { recursive: true });
      this.pcs.push({
        index: i,
        hostname: `LAB-PC-0${i}`,
        home,
        agentHome: path.join(home, 'agent'),
        kioskLog: path.join(home, 'kiosk.jsonl'),
        agent: null,
        deviceId: null,
      });
    }
  }

  async init() {
    this.port = await freePort();
    this.base = `http://127.0.0.1:${this.port}`;
    // One fake-kiosk executable per PC (agent spawns it directly).
    for (const pc of this.pcs) {
      pc.kioskExe = path.join(pc.home, 'fake-kiosk');
      fs.writeFileSync(pc.kioskExe,
        `#!/bin/sh\nexec "${process.execPath}" "${FAKE_KIOSK_JS}" "$@"\n`, { mode: 0o755 });
    }
    return this;
  }

  // ---- Teacher ----
  async startTeacher() {
    this.teacher = spawn(process.execPath, ['src/server.js'], {
      cwd: BACKEND_DIR,
      env: {
        ...testSpawnEnv(),
        CBT_DATA_DIR: this.dataDir,
        PORT: String(this.port),
        CBT_ADMIN_PASSWORD: 'admin123',
        CBT_DISCOVERY: '0', // saved-address path; UDP discovery is unit-tested
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.teacher.stdout.on('data', (d) => { this.teacherLog += d; });
    this.teacher.stderr.on('data', (d) => { this.teacherLog += d; });
    await this.waitFor(async () => {
      try { return (await axios.get(`${this.base}/api/health`)).data.status === 'ok'; }
      catch { return false; }
    }, 30000, 'Teacher backend health');
    const login = await axios.post(`${this.base}/api/auth/admin/login`,
      { username: 'admin', password: 'admin123' });
    this.admin = { Authorization: `Bearer ${login.data.token}` };
  }

  async stopTeacher() {
    if (!this.teacher) return;
    const proc = this.teacher;
    this.teacher = null;
    proc.kill('SIGTERM');
    await Promise.race([
      new Promise((r) => proc.on('exit', r)),
      sleep(5000).then(() => { try { proc.kill('SIGKILL'); } catch (e) {} }),
    ]);
    await sleep(300);
  }

  // ---- Student PCs (real agent process per PC) ----
  startPc(pc) {
    if (pc.agent) throw new Error(`${pc.hostname} agent already running`);
    pc.agent = spawn(process.execPath, [AGENT_JS], {
      env: {
        ...process.env,
        CBT_AGENT_HOME: pc.agentHome,
        CBT_AGENT_SERVER_URL: this.base,
        CBT_AGENT_HOSTNAME: pc.hostname,
        CBT_AGENT_VERSION: '2.0.0-beta.2',
        CBT_KIOSK_EXE: pc.kioskExe,
        VIRTUAL_KIOSK_LOG: pc.kioskLog,
        // The agent's only dependency; in a real install it ships
        // beside agent.js, in the repo it is a backend devDependency.
        NODE_PATH: path.join(BACKEND_DIR, 'node_modules'),
      },
      stdio: 'ignore',
    });
    pc.agent.on('exit', () => { pc.agent = null; });
  }

  startAllPcs() { for (const pc of this.pcs) this.startPc(pc); }

  // Reboot = agent AND kiosk window die, identity home survives.
  async rebootPc(pc) {
    const open = this.kioskEvents(pc).filter((e) => e.event === 'open');
    const windowPid = open.length ? open[open.length - 1].pid : null;
    if (windowPid && pidAlive(windowPid)) {
      try { process.kill(windowPid, 'SIGKILL'); } catch (e) {}
    }
    if (pc.agent) {
      const proc = pc.agent;
      proc.kill('SIGTERM');
      await Promise.race([new Promise((r) => proc.on('exit', r)), sleep(5000)]);
      pc.agent = null;
    }
    await sleep(300);
    this.startPc(pc);
  }

  kioskEvents(pc) {
    try {
      return fs.readFileSync(pc.kioskLog, 'utf8').trim().split('\n')
        .filter(Boolean).map((l) => JSON.parse(l));
    } catch { return []; }
  }

  windowOpen(pc) {
    const open = this.kioskEvents(pc).filter((e) => e.event === 'open');
    if (!open.length) return false;
    return pidAlive(open[open.length - 1].pid);
  }

  agentLogTail(pc) {
    try {
      return fs.readFileSync(path.join(pc.agentHome, 'agent.log'), 'utf8')
        .trim().split('\n').slice(-15).join('\n');
    } catch { return '(no agent log)'; }
  }

  // ---- Teacher API helpers ----
  async devices() {
    return (await axios.get(`${this.base}/api/admin/kiosks/devices`,
      { headers: this.admin })).data.devices;
  }

  deviceFor(pc, devices) {
    return devices.find((d) => d.hostname === pc.hostname);
  }

  async waitFor(fn, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    let lastErr;
    while (Date.now() < deadline) {
      try { if (await fn()) return; } catch (e) { lastErr = e; }
      await sleep(250);
    }
    const pcLogs = this.pcs.map((pc) => `--- ${pc.hostname} agent.log ---\n${this.agentLogTail(pc)}`).join('\n');
    throw new Error(
      `Virtual lab timeout (${timeoutMs}ms): ${label}` +
      (lastErr ? `\nlast error: ${lastErr.message}` : '') +
      `\n--- teacher log tail ---\n${this.teacherLog.trim().split('\n').slice(-15).join('\n')}` +
      `\n${pcLogs}`);
  }

  async waitAllOnline(timeoutMs = 45000) {
    await this.waitFor(async () => {
      const devices = await this.devices();
      return this.pcs.every((pc) => {
        const d = this.deviceFor(pc, devices);
        return d && d.online;
      });
    }, timeoutMs, 'all virtual PCs online in Laboratory');
  }

  async shutdown() {
    for (const pc of this.pcs) {
      const open = this.kioskEvents(pc).filter((e) => e.event === 'open');
      for (const e of open) {
        if (pidAlive(e.pid)) { try { process.kill(e.pid, 'SIGKILL'); } catch (err) {} }
      }
      if (pc.agent) { try { pc.agent.kill('SIGKILL'); } catch (e) {} pc.agent = null; }
    }
    await this.stopTeacher();
    await sleep(300);
    try { fs.rmSync(this.root, { recursive: true, force: true }); } catch (e) {}
  }
}

module.exports = { VirtualLab, sleep, pidAlive };
