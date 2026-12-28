# Teammate Guide — Using Muse on Proctify

Welcome. This guide is for Batch 16A teammates who want to use Muse to
improve Proctify or fix bugs. Follow it exactly so the working product
does not break.

## 1. Before you start

1. You need your own Muse account and your own GitHub account.
2. Ask Venkata to add your GitHub account as a collaborator on
   `VenkataSai-cruzer/ExamPortal`. Do not start without repo access.
3. In Muse, connect GitHub (Connectors → GitHub) and select the
   `ExamPortal` repository when Muse asks which repositories it may access.
4. Read `docs/REPO-RULES.md` in this repo before your first change.

## 2. The golden rules (never break these)

- **Working areas are frozen.** Do not touch code that already works.
  Change only the files your task needs.
- **One bug / one feature = one branch = one PR.** Never mix two things.
- **Never push directly to `main`.** Always branch + pull request.
- **Never merge your own PR.** Venkata reviews and merges.
- **No release, no version bump, no tag** without Venkata's approval.
- **No secrets in chat, code, or screenshots** — no passwords, API keys,
  `.env` values. Ever.
- **No new paid services.** Free solutions only; if something costs money,
  stop and ask Venkata first.
- **Do not change product direction:** no online student mode, no student
  phone/QR attendance, no lab slot calendar, no Google Apps Script.

## 3. How to give Muse a task

Copy this template and fill it in. Vague tasks break products.

```text
Project: Proctify (repo VenkataSai-cruzer/ExamPortal).
Task: <one bug or one small feature, in one line>
Where I saw it: <page / screen / steps to reproduce>
Expected: <what should happen>
Actual: <what happens now, exact error text or screenshot>

Rules:
- First find and prove the root cause. Do not guess.
- Touch only the files needed for this task. Do not refactor working areas.
- Add or update a regression test that fails before the fix and passes after.
- Run the related tests and the build. Show me the results.
- Create a branch named fix/<short-name> or feat/<short-name>, open a PR,
  and do NOT merge it. I will get it reviewed.
- If the fix needs a database change, a new dependency, or touching a
  working flow, stop and tell me before doing it.
```

## 4. What a good PR looks like

- Title says the bug/feature in plain words.
- Description has: root cause, files changed and why, test evidence
  (command + result), and what was NOT tested.
- CI is green. If CI is red, fix it before asking for review.
- Small diff. If your PR changes many files, you probably touched too much.

## 5. Testing standard

- A button existing is not proof. A build passing is not proof.
- Run the actual flow end to end for the area you changed.
- Backend: `cd services/backend && npm test`
- Teacher app build and student bundle must still build.
- If you cannot test on a real Windows/Ubuntu lab PC, say so plainly in
  the PR — "unproven on lab hardware" is an honest, acceptable line.
  Claiming it works without proof is not.

## 6. Areas and who should touch them

| Area | Path | Note |
| --- | --- | --- |
| Teacher app UI | `apps/teacher/` | Simple UI, one primary button per step |
| Student kiosk | `apps/student-kiosk/` | Fullscreen lockdown must never weaken |
| Backend / LAN | `services/backend/` | LAN communication is the core; extra care |
| Kiosk agent | `services/kiosk-agent/` | Discovery/heartbeat/commands |
| CCTV detector | `services/detector/` | Native detection, no Docker for faculty |
| Website / Faculty Portal | `apps/website/`, `apps/faculty-portal/` | Public name is Proctify |
| Installers / release | `apps/teacher-installer/`, workflows | Venkata approval required |

## 7. Design standard

Professional, real-product look — never AI-generated looking. No navy
gradients, no glow, no pill badges, no saturated blue. White/charcoal,
near-black text, one deep blue `#1d4e89`. Compact layouts, honest counts,
only necessary information in the main view, technical details under
Advanced.

## 8. When you are stuck

Stop and ask Venkata with: what you tried, the exact error, and the PR or
branch link. Do not keep retrying the same failing approach, and do not
work around a rule in this guide because it is faster.
