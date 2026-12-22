# Milestone Tracker

| Milestone | Status | Notes |
|---|---|---|
| 1 Source audit | Complete | MILESTONE_1_AUDIT.md (legacy) |
| 2 Kiosk agent repair | Complete | kiosk-agent/agent.js rewritten; retry registration; lock cleanup |
| 3 Windows service / Admin launcher | Partial | Scripts hardened (ONSTART/ONLOGON, watchdog run mode, cwd/env); needs Windows host validation |
| 4 Integrated exam creation wizard | Complete | ExamCreationWizard.tsx + Exams.tsx wiring; backend marks/negative marking; grading updated |
| 5 Remove browser Student Portal | Complete | App.tsx/RoleSelect.tsx/client.ts; backend exam-session requires device binding; access-separation test 11/11 |
| 6 Workflow audit | Partial | Code checks pass (full test suite, builds, 120-seat simulation); pending manual end-to-end in the lab |
| 7 Centralized exam operations | Partial | Backend commands implemented |
| 8 Regression tests | Complete | security.test.js 9/9; wizard-scenarios 20/20; builds pass |
| 9 GitHub security prep | Partial | .gitignore updated; secrets excluded |
| 10-17 | See legacy reports | docs/milestones/legacy/ |

Legacy detailed reports are in docs/milestones/legacy/.

| 6 Full CBT exam E2E lifecycle | Complete (simulated) | tests/manual/e2e-exam.test.js 18/18; agent reconnect; watchdog | 

| 7 Certificate module enhancement | Complete (simulated) | Template engine, storage, verify/revoke/reissue, 19/19 |

| Workflow audit | Complete (simulated) | Delete guards + health check; all tests pass |

| Exam review & data governance | Complete (simulated) | Review endpoints + retention preview; 17/17 test |
