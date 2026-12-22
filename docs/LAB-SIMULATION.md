# Lab simulation results

Run before entering the college lab, so lab time is spent confirming,
not debugging.

```bash
# terminal 1: server
cd backend && npm start
# terminal 2: simulate a full lab
STUDENTS=60 node scripts/lab-simulation.js
```

## What it proves

60 student PCs: kiosk register/approve, seating, exam push, concurrent
login + forced password change + start (in human-paced batches),
600 answer autosaves, heartbeats, tab-switch flags, crash-resume
(same attempt, answers kept), teacher live grid + warning + extra
time, concurrent submit, duplicate-submit safety, scoring, results
publishing, certificate generation, audit hash-chain verification.

## Result (2026-12-22, sandbox: 1.5 CPU)

- **PASSED** — 60/60 pushed, started, finished; all scores correct
- 1,291 requests; p50 47 ms, p95 2.4 s, max 6.3 s
- Login wave is the slow part (bcrypt password hashing). A real lab
  server PC (4+ cores) will be several times faster than this sandbox.
- Total simulation: 47 s

## Bug found and fixed by this simulation

Password hashing was synchronous (`bcrypt.compareSync`), so a whole
lab logging in at once blocked the server's event loop and froze
every screen, including health checks. Auth now uses async bcrypt.

## Lab-day guidance

- Let students log in as they sit down; don't start all 60 in the
  same second. The system handles it, but logins queue behind hashing.
- Server PC: any modern i3/i5 with 8 GB RAM is comfortably enough
  for 60 seats; wired Ethernet for the server if possible.
- Run this simulation once on the actual lab server before exam day:
  `STUDENTS=<your seat count> node scripts/lab-simulation.js`
