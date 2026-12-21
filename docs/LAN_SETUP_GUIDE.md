# CBT Examination System — LAN Setup Guide

## Network Requirements

- All devices must be on the same LAN (Wi-Fi or Ethernet).
- No internet access is required.
- The server firewall must allow inbound connections on the configured port.
- Some routers isolate guest networks; use the main LAN.

## Server Binding

The backend binds to `0.0.0.0:3000` by default, allowing access from any device on the LAN.

Start the server and note the printed Network IP:

```text
Network:  http://192.168.1.100:3000  <-- share this with students
```

## Access URLs

- Staff Portal: `http://SERVER-IP:3000/`
- Student Kiosk: configured to `http://SERVER-IP:3000` and loads `/student-app/`
- Health check: `http://SERVER-IP:3000/api/health`
- Certificate verification: `http://SERVER-IP:3000/api/verify/:certificateNumber`

## Verification Checklist

1. From the server PC, open `http://localhost:3000/`.
2. From another LAN device, open `http://SERVER-IP:3000/`.
3. Confirm student kiosk launches and reaches the login screen.
4. Run a small pilot exam with a few students.
5. Confirm autosave and submission work.
6. Confirm certificate verification works from a LAN browser.

## Important

Do not claim full LAN validation until the system has been tested on at least two separate physical machines. The current development validation was performed on one machine.