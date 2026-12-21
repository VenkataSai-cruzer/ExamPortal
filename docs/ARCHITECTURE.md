# Architecture

- Frontend: React + Vite (admin portal). Student app is Electron (electron-student/) served at /student-app.
- Backend: Node/Express + better-sqlite3 (SQLite), JWT auth, Socket.IO for kiosk control.
- Kiosk agent: Node service running on Windows kiosk PCs, registers device, maintains socket + heartbeat.
- Data: SQLite file at backend/data/cbt.db (excluded from VCS).
- Exam flow: admin creates exam (wizard) -> publishes (requires pool size >= num_questions) -> assigns students -> kiosk start/stop commands via socket.
- Student experience exists only in the Electron kiosk (browser student portal removed).
