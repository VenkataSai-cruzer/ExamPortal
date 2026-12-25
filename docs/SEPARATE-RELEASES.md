# Separate Teacher / Student releases

Yes — this is how real products with two installers work (e.g. a
server app and its client agent): each component has its own version,
its own release, and its own auto-update channel. A kiosk-only fix
ships as a Student release and connects to the existing Teacher; a
Teacher-only fix ships alone. Compatibility is guaranteed by a
protocol handshake, not by forcing equal version numbers.

## Versions and tags

| Component | Packages (must match inside group) | Tag | Update channel |
|---|---|---|---|
| Teacher | `apps/teacher`, `apps/teacher-installer`, `services/backend` | `teacher-vX.Y.Z[-beta.N]` | `teacher` / `teacher-linux` |
| Student | `apps/student-kiosk`, `services/kiosk-agent` | `student-vX.Y.Z[-beta.N]` | `student` / `student-linux` |

```bash
node scripts/bump-version.js student 0.1.0-beta.6   # only student group
node scripts/bump-version.js --check student-v0.1.0-beta.6
# commit, CI green on main, THEN tag student-v0.1.0-beta.6
# after publish:
node apps/website/scripts/update-release-manifest.mjs student-v0.1.0-beta.6
```

Root / faculty-portal / website versions are independent and are not
bumped by this script. Legacy unified `vX` tags still validate
(both groups must match) for old releases.

## Compatibility handshake

Student agent sends `protocol_version` (currently `1`) plus its app
version on register and heartbeat. Teacher evaluates it in
`services/backend/src/utils/compatibility.js`:

- `compatible` — same protocol range: joins exams.
- `update-needed` — legacy agent without handshake: joins exams,
  Laboratory shows "Update recommended".
- `too-old` — protocol below minimum or app below
  `MIN_STUDENT_VERSION`: blocked from kiosk start/assignment with a
  clear "Update Student Kiosk on this PC" message in Laboratory.
- `too-new` — protocol above maximum: blocked with
  "Update Proctify Teacher" message.

Rules: bump `PROTOCOL_VERSION` only on incompatible wire changes;
keep accepting at least the previous student protocol
(`MIN_STUDENT_PROTOCOL`) so a lab never updates every PC the same day.

## Workflow changes still needed (browser/user — App cannot push workflows)

`.github/workflows/release.yml` must build only the tagged component.
Exact changes:

1. Trigger:
   ```yaml
   on:
     push:
       tags: ['teacher-v*', 'student-v*']
     workflow_dispatch:
       inputs:
         component:
           type: choice
           options: [teacher, student]
           required: true
   ```
2. Resolve component once (job output / env):
   ```yaml
   env:
     COMPONENT: ${{ inputs.component || (startsWith(github.ref_name, 'teacher-') && 'teacher') || 'student' }}
   ```
3. Test job version check per component:
   ```bash
   TAG="${GITHUB_REF_NAME#teacher-v}"; TAG="${TAG#student-v}"
   node scripts/bump-version.js --check "$GITHUB_REF_NAME"
   node scripts/validate-installers.js
   ```
4. Windows/Linux install steps: build teacher frontend/backend only
   for `teacher`, kiosk-agent only for `student`
   (`if: env.COMPONENT == 'teacher'` etc. on each step).
5. Build steps: Teacher steps `if: env.COMPONENT == 'teacher'`,
   Student steps `if: env.COMPONENT == 'student'`. Upload-artifact
   paths unchanged (missing component files simply absent — keep
   `if-no-files-found: warn` per component path group, or split
   artifacts per component).
6. Publish job: `if: startsWith(github.ref, 'refs/tags/teacher-v') || startsWith(github.ref, 'refs/tags/student-v')`,
   prerelease when tag contains `-`. Release contains only that
   component's installers + its `*.yml`/`*.blockmap` + `SHA256SUMS.txt`.
   Auto-update already reads per-component channels
   (`teacher.yml`/`student.yml`), so a student-only release updates
   student PCs and never touches Teacher.

Until the workflow edit lands, do NOT create `teacher-v*`/`student-v*`
tags (nothing would build). Legacy `v*` unified releases keep working.

## Website

`apps/website/src/lib/release-manifest.ts` holds one block per
component with its own latest version/assets. Downloads shows
"Teacher X · Student Kiosk Y". Updating one component's manifest
block never touches the other.

## Teacher not opening / white screen (Windows beta.5) — diagnosis

PR #82 fixed navigating before the backend answered (blank Chromium
error page). Remaining causes, in order:

1. **Backend never starts** — port already in use, corrupt DB,
   certificate generation failure, native module
   (`better-sqlite3`) load failure, missing VC++ runtime.
2. **Antivirus / Smart App Control** blocks the bundled
   `node-bin\node.exe` or the unsigned Teacher exe silently.
3. **Renderer/GPU crash** — window white, server actually running.
4. **First launch slow** — DB setup + cert generation on a slow lab PC.

Logs (per-user, survives reinstall):
`%APPDATA%\Proctify Teacher\backend.log`,
`%APPDATA%\Proctify Teacher\crash.log`,
`%APPDATA%\Proctify Teacher\startup-diagnostics.json`
(Linux: `~/.config/Proctify Teacher/`).

Next build behaviour: loading screen shows elapsed time, after 20s
shows the last backend log lines on screen and writes
`startup-diagnostics.json`; renderer crashes are logged and return
to the loading screen. Never a silent white window. If it still
fails, send `backend.log` tail + `startup-diagnostics.json`.
