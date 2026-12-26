#!/usr/bin/env node
// Fake Student Kiosk window for the virtual lab simulation.
//
// The real background agent (services/kiosk-agent/agent.js) launches
// this exactly the way it launches the Electron kiosk: same argv
// (--assignment-token, --server-url, --stop-kiosk, --check-update),
// same env. It records every launch to $VIRTUAL_KIOSK_LOG (JSONL) so
// the simulation can prove the window opened once, with a token, and
// closed on Stop — without needing a display or Electron.
//
// A normal launch stays alive like a real kiosk window until the
// agent kills it (Stop Kiosk / End Exam) or the PC "reboots".
const fs = require('fs');
const path = require('path');

const logFile = process.env.VIRTUAL_KIOSK_LOG;
function record(event, extra = {}) {
  if (!logFile) return;
  const args = process.argv.slice(2);
  const tokenArg = args.find((a) => a.startsWith('--assignment-token='));
  const urlArg = args.find((a) => a.startsWith('--server-url='));
  const line = {
    event,
    pid: process.pid,
    at: new Date().toISOString(),
    hasAssignmentToken: !!tokenArg,
    assignmentToken: tokenArg ? tokenArg.slice('--assignment-token='.length) : null,
    serverUrl: urlArg ? urlArg.slice('--server-url='.length) : (process.env.CBT_SERVER_URL || null),
    ...extra,
  };
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    fs.appendFileSync(logFile, JSON.stringify(line) + '\n');
  } catch (e) { /* simulation log must never crash the window */ }
}

if (process.argv.includes('--check-update')) {
  record('check-update');
  // The real kiosk writes updater-status.json in the agent home; the
  // agent heartbeats it to Teacher -> Laboratory. Mirror that so the
  // simulation proves the update status round-trip.
  try {
    if (process.env.CBT_AGENT_HOME) {
      fs.writeFileSync(
        path.join(process.env.CBT_AGENT_HOME, 'updater-status.json'),
        JSON.stringify({ status: 'Up to date', at: new Date().toISOString() }),
      );
    }
  } catch (e) {}
  process.exit(0);
}

if (process.argv.includes('--stop-kiosk')) {
  record('stop-kiosk');
  process.exit(0);
}

record('open');
process.on('SIGTERM', () => { record('closed'); process.exit(0); });
process.on('SIGINT', () => { record('closed'); process.exit(0); });
// Stay open like a real kiosk window.
setInterval(() => {}, 1000);
