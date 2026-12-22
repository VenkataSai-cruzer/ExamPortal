@echo off
cd /d e:\ExamPortal
"C:\Program Files\nodejs\node.exe" deployment\scripts\cbt-server-service.js restart
pause

