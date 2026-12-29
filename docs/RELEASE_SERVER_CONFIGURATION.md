> Retired in beta.10: the RELEASE_HOST release-server path was removed. Current truth is GitHub prerelease + Cloudflare update feed (proctify.pages.dev/updates). Kept for history only.

# Release Server Configuration (Milestone 16)

## Environment variables (college server)
- `RELEASE_HOST_URL` - base URL of private release hosting.
- `RELEASE_HOST_TOKEN` - bearer token for authenticated access.
- `CBT_APP_VERSION` - currently installed overall version.

## Behavior
- Periodic check via `POST /api/admin/releases/check` (manual) or scheduled.
- If hosting unavailable, existing exam system continues normally.
- Packages stored under `CBT_DATA_DIR/releases/`.
- No inbound public access required; server initiates outbound HTTPS.
EOF