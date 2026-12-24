# Contributing

Thanks for helping make ExamPortal better for colleges everywhere.

## Setup

- Node.js 22+ (see `.nvmrc`)
- `cp services/backend/.env.example services/backend/.env` and set `JWT_SECRET` +
  `CBT_ADMIN_PASSWORD`
- `npm run install:all`

## Before you open a pull request

```bash
cd services/backend && npm test                 # full backend test suite
cd ../../apps/teacher && npm run build        # admin app
npm run build:student                  # student kiosk bundle
node ../scripts/check-student-bundle.js
```

CI runs the same checks on every push and pull request.

## Guidelines

- **Exam integrity first.** Answer keys must never reach student clients;
  scoring is server-side; exams with attempts are frozen.
- **Roles matter.** Admin-only operations (backups, restore, releases,
  CCTV credentials, staff) must use the admin guard, not the faculty guard.
  Teachers manage their exams and results.
- **Offline by default.** New features must work on a LAN with no internet.
  Anything that calls an external service must be opt-in and clearly labelled.
- **No secrets in git.** `.env`, databases, keys and backups are gitignored;
  keep it that way. Use `services/backend/.env.example` for new configuration.
- Keep pull requests focused, describe the change and how you tested it,
  and add tests for behaviour changes.
