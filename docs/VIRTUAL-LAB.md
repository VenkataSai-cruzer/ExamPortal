# Virtual Lab Simulation

An automated stand-in for the two-laptop manual test: the **real**
Teacher backend plus **3 real kiosk agents** (`services/kiosk-agent/agent.js`),
each with its own identity home, hostname (`LAB-PC-01..03`) and a fake
kiosk window, talking over real HTTP + Socket.IO on localhost — the
same LAN protocol the lab uses, minus Electron and physical PCs.

## Run it

```bash
cd services/backend
npm ci
npm run test:virtual-lab
```

It also runs in CI as part of the backend test suite
(`services/backend/tests/virtual-lab.test.js`), so every PR proves
these flows before merge — no laptops needed.

## What one run proves (one whole lab day)

1. Student PCs switched on **before** Teacher come online by
   themselves when Teacher appears (nobody opens anything).
2. New PCs wait for approval; approve + layout `PC-001..PC-003`.
3. Class / students / questions / exam created (offline local route).
4. **Start Kiosk** opens every window exactly once (socket + heartbeat
   dedupe), with assignment token and Teacher URL.
5. Students log in on their seated PC; lobby presence confirms.
6. **Stop Kiosk** closes windows; agents stay online in background.
7. **Second Start Kiosk** reopens every window.
8. A PC **reboots** in the lobby: agent returns by itself, same
   identity, no duplicate row, Start Kiosk reopens its window,
   exactly one live window per PC.
9. **Start Exam** readiness gate, answers autosave, answer key never
   reaches the student PC, tab-switch flagged in Live Monitor, submit.
10. **End Exam** closes kiosks, results correct, certificates generated.
11. **Update all student PCs** reaches every PC; update status is
    reported back per PC to Laboratory.
12. **Teacher restart**: PCs reconnect by themselves, approval and
    system numbers preserved, no duplicates.

## How it works

- Harness: `services/backend/tests/helpers/virtualLab.js`
  (`VirtualLab` class — Teacher spawn/restart, PC spawn/reboot,
  wait-for with agent + Teacher log tails on timeout).
- Fake window: `services/backend/tests/helpers/fakeKiosk.js` — the
  agent launches it with the same argv/env as the Electron kiosk
  (`--assignment-token`, `--server-url`, `--stop-kiosk`,
  `--check-update`) and it records every launch as JSONL.
- Each virtual PC gets `CBT_AGENT_HOSTNAME=LAB-PC-0n` (agent env
  override; real PCs leave it unset) so virtual PCs register as
  distinct lab PCs instead of merging into one hostname+IP identity.
- `socket.io-client` is a backend **devDependency** so CI can run the
  real agent; production installs still ship the agent's own copy.

## What it does NOT prove (still needs real hardware)

- Electron window rendering, fullscreen lockdown, Alt+Tab behaviour.
- Windows installer, UAC, SmartScreen, per-user migration.
- UDP discovery broadcast on a real lab switch (unit-tested;
  simulation uses the saved-Teacher-address path).
- CCTV detection, Ubuntu lab, lab-scale load (30+ PCs).

Rule: a flow is "working" when the virtual lab proves it **and**,
for the items above, it has been observed once on real hardware.
Never claim the second from the first.
