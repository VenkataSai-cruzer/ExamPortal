# Kiosk Device Management Guide (Milestone 15)

## Registration
Each kiosk generates a unique device ID (UUID, stored locally) on first run and calls `POST /api/kiosk/register` with hostname, label, version, and OS info. The server returns a device token used for all subsequent authenticated calls. IP address is stored for display only and is not the identifier.

## Admin page
Staff Portal → Kiosks (system nav) shows:
- Registered devices, online/offline status (heartbeat within 90s).
- Device name/label, IP, installed version, last heartbeat.
- Approved releases and upload/approve/delete controls.
- Deployment history with backup reference, status, and rollback action.

## Device actions
- Set label: `PATCH /api/admin/kiosks/devices/:id` with `{ device_label }`.
- Activate/deactivate: `{ is_active }`. Deactivated devices receive 403 on heartbeat and cannot receive updates.
- Delete: `DELETE /api/admin/kiosks/devices/:id`.

## Security
- All device-management endpoints require admin auth (`requireAdmin`).
- Device endpoints require a valid device token (`requireDevice`).
- Student tokens cannot access kiosk management APIs (verified: 403).
- No student passwords or answer data are exposed through device APIs.
- Deactivated devices stop heartbeating and are marked offline.

## Update history
`GET /api/admin/kiosks/devices/:id` returns the device plus its last 20 update results (started/success/failed with details).
EOF