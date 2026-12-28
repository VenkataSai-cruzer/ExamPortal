# Bug-prevention tooling

Each tool is adopted for the bug class it actually catches. No tool here
proves the real lab works; simulation and CI find bugs earlier, the
two-laptop and lab tests remain the proof.

## In place

| Tool | Catches | Does not catch |
|---|---|---|
| Backend + virtual-lab tests (CI) | Logic, LAN protocol, 30-PC launch states | Electron window, installer, real switch |
| Playwright browser e2e (CI) | Teacher portal flows in a real browser | Electron window, fullscreen |
| Playwright Electron smoke (`electron-smoke.yml`) | Kiosk window opens, no white screen | Lockdown, Alt+Tab, real Teacher |
| Windows installer test (`windows-installer.yml`) | NSIS build, silent install/uninstall, per-user paths | UAC, SmartScreen, auto-update, old-copy migration |
| Gitleaks (`gitleaks.yml`) | Secrets committed in new PRs | Old history (assessed separately) |
| CI cache + PR concurrency | Slow feedback, queue pile-up | — |

CI speed notes: npm caches on every job, Playwright browser cache, and
superseded PR runs are cancelled. There is deliberately no `paths-ignore`:
required checks must always report or merges wait on a skipped job.
Path-filtered workflows (installer, Electron) are separate, non-required
checks, so skipping them on unrelated PRs is safe.

## CodeRabbit (needs account install — not done in code)

CodeRabbit is a GitHub App, not something that can be added from the repo.
Free for public repositories. To enable:

1. Go to coderabbit.ai and sign in with the GitHub account that owns
   `VenkataSai-cruzer/ExamPortal`.
2. Install the CodeRabbit GitHub App on that repository only.
3. It then reviews every new pull request automatically.

It is a second code reviewer: it can flag logic and security issues in a
diff. It cannot catch LAN timing, Electron window, installer, or lab
environment bugs.

## Later phases (one at a time, product unchanged)

- Dependabot / Renovate for dependency updates.
- CodeQL / Semgrep for security patterns.
- k6 load test against the Teacher backend; network impairment
  (delay/packet loss) for reconnect behaviour.
- Crash reporting and uptime monitoring after lab proof, before launch.
