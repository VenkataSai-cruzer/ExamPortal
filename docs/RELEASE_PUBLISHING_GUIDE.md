> Retired in beta.10: the RELEASE_HOST release-server path was removed. Current truth is GitHub prerelease + Cloudflare update feed (proctify.pages.dev/updates). Kept for history only.

# Release Publishing Guide (Milestone 16)

## Developer workflow
1. Modify source.
2. Run tests.
3. `npm run release:build` (builds frontends, generates `release-output/manifest.json`).
4. Complete package zipping and SHA-256 hashing (see manifest components).
5. Sign the manifest (private key; store key outside repo).
6. `npm run release:verify release-output/manifest.json`.
7. `RELEASE_HOST_URL=... RELEASE_HOST_TOKEN=... npm run release:publish`.

## Private hosting
- Recommended: private GitHub repository with GitHub Releases.
- Keep `RELEASE_HOST_URL` and `RELEASE_HOST_TOKEN` in developer environment only.
- Never commit tokens or private keys.

## Manifest format
See `release-output/manifest.json`: release_id, version, release_date, release_notes, published_by, components[] (component, version, filename, size_bytes, sha256, min_version).

## Component independence
A release includes only changed components (server, student-frontend, electron, agent). Frontend-only changes do not reinstall Electron/Agent.
EOF