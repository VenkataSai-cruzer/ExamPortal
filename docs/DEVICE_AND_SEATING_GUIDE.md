# Device and Seating Guide (Milestone 15)

## Device registration
- Each PC generates a unique device ID (UUID) on first agent run.
- Register via `POST /api/kiosk/register`; admin approves in Staff Portal → Kiosks.
- Heartbeat every 15s; offline after 45s without heartbeat.

## Seating modes
- Normal: teacher assigns students to devices (saved assignment).
- Random: server shuffles selected students across selected devices; preview, regenerate, lock before activation.

## APIs
- `POST /api/admin/seating/plans` { examId, mode, student_ids, device_ids, assignments }
- `GET /api/admin/seating/plans?examId=`
- `GET /api/admin/seating/plans/:id`
- `POST /api/admin/seating/plans/:id/regenerate`
- `POST /api/admin/seating/plans/:id/lock`
- `POST /api/admin/seating/plans/:id/reassign` { student_id, new_device_id }
- `POST /api/admin/kiosks/start` { examId, planId }
- `POST /api/admin/kiosks/stop` { examId }

## Staff Portal workflow
- Open Staff Portal → System → Seating.
- Select a published exam and class, then choose eligible active students and approved/active devices.
- Use Normal mode for manual one-student/one-device assignment, or Random mode for server-side shuffling.
- Create the plan, review assignments, then lock it. Locked plans cannot be regenerated.
- Start Kiosk only after the plan is locked; this creates device sessions and assignment tokens.
- Students log in through the Electron kiosk using the issued assignment token.

## Student-to-device binding
- Start Kiosk creates a short-lived signed assignment token per device/student.
- Token passed to agent → kiosk → student login; backend validates student matches assignment.
- Unauthorized login on an assigned device is rejected.

## Exam visibility and start lifecycle
- Published exams are visible to eligible students in the same class through the assigned kiosk binding.
- A published but unreleased exam is shown as waiting for the teacher to start; students cannot enter it.
- Releasing the exam makes it startable for eligible, seated students.
- Starting an attempt still requires valid authentication, approved device, seating assignment, device binding, and assignment token.
- Students outside the exam's class cannot see or enter the exam.

## Stop exam
- Finalizes in-progress attempts, preserves submitted, broadcasts STOP_EXAM, tracks acks.
- Offline devices recover on reconnect via agent.
EOF