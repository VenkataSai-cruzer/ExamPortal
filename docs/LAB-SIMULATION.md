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

N student PCs: kiosk register/approve, seating, exam push, concurrent
kiosk login (assignment token) + start, N×10 answer autosaves,
heartbeats, tab-switch flags, crash-resume (same attempt, answers
kept), teacher live grid + warning + extra time, concurrent submit,
duplicate-submit safety, scoring, results publishing, certificate
generation, audit hash-chain verification.

## Result (2026-12-22, local HTTPS server, 120 seats = 2× default)

- **PASSED** — 120/120 pushed, started, finished; all scores correct
- 2,311 requests (1,200 autosaves); p50 123 ms, p95 212 ms, max 2.05 s
- Login + start wave: 14.7 s for 120 kiosk logins in batches of 15
- Total simulation: 20.6 s

## Bugs found and fixed by this simulation

- Password hashing was synchronous (`bcrypt.compareSync`), so a whole
  lab logging in at once blocked the server's event loop and froze
  every screen, including health checks. Auth now uses async bcrypt.
- Kiosk logins (assignment token only) shared one per-IP rate-limit
  bucket, so 11+ seats behind NAT were blocked. The limiter now keys
  token logins by a token digest.
- The simulation script still used the removed password login flow;
  it now logs in the same way as the Electron kiosk.

## Lab-day guidance

- Let students log in as they sit down; don't start all at the
  same second. The system handles 120 at once, but a calm start is
  easier for invigilators.
- Server PC: any modern i3/i5 with 8 GB RAM is comfortably enough
  for 60 seats; 120 seats also passed here. Wired Ethernet for the
  server if possible.
- Run this simulation once on the actual lab server before exam day:
  `STUDENTS=<your seat count> node scripts/lab-simulation.js`
