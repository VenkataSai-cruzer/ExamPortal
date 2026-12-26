# Proctify end-to-end tests (Playwright)

Browser smoke tests for the three surfaces that can run anywhere —
including CI — with no lab hardware:

| Surface | App | Preview URL |
| --- | --- | --- |
| Website (landing + Downloads) | `apps/website` | http://127.0.0.1:4173 |
| Faculty Portal login | `apps/faculty-portal` | http://127.0.0.1:4174 |
| Teacher admin login | `apps/teacher` | http://127.0.0.1:4175 |

Each app is built for production and served with `vite preview` by
Playwright's `webServer` config, so the tests exercise the shipped
bundle shape, not the dev server. The Faculty Portal is built with
placeholder Supabase env values so its login page renders in the
production shape (Continue with Google); no real account is used and
the tests never click through to Google. The Downloads test reads the
current Teacher/Student versions from
`apps/website/src/lib/release-manifest.ts` and asserts the page renders
them, so a release does not require editing the test.

## Run locally

Install dependencies once (Node 22+):

```bash
cd apps/website && npm ci
cd ../faculty-portal && npm ci
cd ../teacher && npm ci
cd ../../e2e && npm install
npx playwright install chromium   # add --with-deps on Linux if needed
```

Then:

```bash
cd e2e
npm test            # builds + serves all three apps, runs the suite
npm run test:headed # same, with a visible browser
npm run report      # open the HTML report of the last run
```

## CI

The `e2e` job in `.github/workflows/ci.yml` runs this suite on every
push to `main` and every pull request, and must pass. On failure it
uploads the Playwright HTML report (with traces/screenshots) as a
workflow artifact.

## What this does not prove

Playwright here only covers browser rendering of the website, Faculty
Portal login and Teacher admin login. It does **not** prove:

- the Windows/Ubuntu installers, UAC prompts, or silent install;
- background auto-update arriving on lab PCs;
- the student kiosk lockdown, seating, or exam flow on a real lab LAN;
- CCTV detection, Supabase publish/receive, or Google OAuth sign-in.

Those still need the real laptops and the college lab.
