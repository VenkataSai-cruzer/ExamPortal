# Repository Rules — Proctify (ExamPortal)

These rules apply to everyone working in this repo, human or AI agent.
They exist because this product is tested on real lab systems where access
is scarce — a broken merge costs a lab visit.

## Branching and merging

1. `main` is protected by process: no direct pushes for feature/bug work.
   Every change goes through a branch and a pull request.
2. Branch names: `fix/<short-name>`, `feat/<short-name>`, `docs/<short-name>`.
3. One bug or one feature per PR. No mixed PRs, no drive-by refactors.
4. The author never merges their own PR. Venkata reviews and merges.
5. CI must be green before merge. A red CI is the author's problem to fix,
   not the reviewer's to ignore.

## Scope discipline

6. Working areas are frozen. Touch only the files the task needs.
7. Every bug fix states the proven root cause in the PR. "Probably" is not
   a root cause. Fix the cause, not the symptom.
8. Every bug fix includes a regression test that fails before and passes
   after the fix.
9. Database schema changes, new dependencies, and changes to working
   flows (Start Kiosk, exam conduct, results, updates) need Venkata's
   approval before the PR is opened.

## Product rules (do not reintroduce)

10. No online student mode. Students write only in the offline lab kiosk.
11. No student phone/QR attendance. No lab slot calendar.
12. No Google Apps Script anywhere.
13. Faculty never manually install Docker or detection components;
    installation is automatic with the Teacher app.
14. Kiosk fullscreen lockdown must never be weakened for testing.
15. Public branding is **Proctify**. Local/repo names stay ExamPortal
    unless Venkata says to rename. No visible GitHub link on the website.

## Releases

16. No version bump, tag, or release without Venkata's explicit approval.
17. Beta prereleases only until stable is approved. Batch fixes into one
    release; do not publish a new beta per bug.
18. A release is proven only when the installed package runs the full
    cycle on real systems — not localhost, not simulation alone.

## Security and data

19. No secrets in code, chat, screenshots, or PRs: passwords, API keys,
    `.env` values, tokens. If one leaks, tell Venkata immediately so it
    can be rotated.
20. No database files, student data, or personal files in the repo.
21. Free solutions only. Anything paid needs Venkata's approval first,
    with the free alternative stated.

## Proof standard

22. Never claim "done" from a build, a button, or code reading. State
    exactly what was tested, how, and what remains unproven.
23. Simulation and automated tests find bugs early; they do not replace
    real Windows/Ubuntu lab proof.
