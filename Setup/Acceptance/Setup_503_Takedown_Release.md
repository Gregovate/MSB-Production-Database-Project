# PR503 • Takedown Phase 2

Application 0c11190c335ca902ebebf4c3f3f7a0bcb0e78f23 (V0.3.146-workshop-receiving). Retain this commit and the tooling commit in main. Keep #423 and #122 open. Follow the Server Management Production Database Change Deployment Runbook and #37 maintenance controller. This release leaves the shared checkout and installed mail sources alone.

## Before maintenance

Finish the disposable preview with CLEAN EXIT. Verify the exact candidate on a current clone using the three migrations in setup_503_release.json in order and Setup/Acceptance/423_workshop_scan_pick_preview.sql only on that clone. Confirm the 2026 Mark Hayon account. Check ordering after refresh, two tablets using the same container, incomplete trailer holds, pickup refresh and manager exception handling. Verify that the operator sees the Stage above the review button. Use a physical container scan for Pack and a fresh scan for trailer loading. Enter a display only at Scan each Display. The earlier DISP:917 screenshot shows Park Staging rejecting a display, as intended. Prior field review covered earlier commits. Record outstanding checks separately from automated results.

From the repository root use Setup/Acceptance/run_setup_503_release.ps1 -ReleaseSha <merged tooling SHA> first, without -Deploy. Inspect the ONLINE report and verify the old Setup and shared revisions, database checks, absence of preview, mail state and application regression. Confirm the maintenance window and operator acceptance before using the same command with -Deploy. The controller freezes writes and verifies the snapshot and hash before migration. All three SQL scripts share a transaction. Existing task and movement records must match the frozen snapshot. The only seed is the single approved 2026 picker grant.

## Recovery and closeout

On HOLD or STOP retain the journal, report and controller status. Do not retry, force ONLINE or switch only the application after a database commit. Follow the server runbook with the verified pre-change snapshot and recorded old Setup revision for matched recovery while fenced. After reopening, preserve later writes and escalate any recovery decision. Save the snapshot path, SHA256 and report. Check the protected application version, catalog order, Pick List, Pickup List, Record Location and Workshop Receiving access without creating test movements in Production.
