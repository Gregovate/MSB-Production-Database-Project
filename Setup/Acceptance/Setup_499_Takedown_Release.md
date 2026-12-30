# PR499 • 2026 Takedown phased release

Application candidate `0af0e7ac19331c53ef820874492f9d339498896a` (V0.3.143-takedown-work). The release tooling commit follows the app. Use a merge that retains both commits. Keep #423 and #122 open.

## Operator review

Use the existing disposable browser runner on port 8898 with the current branch head and only `Setup/Database/423_takedown_planning.sql`. Check the Captain candidate list, January dates, and two tasks in a single shift. Reverse them using arrows or drag, refresh and verify both Perform Work and print. Report one task at 100 percent and confirm that Check Packing remains visible while collapsed. A missing Display blocks check completion. After a successful check, verify that the Captain must explicitly release with a pickup spot. Verify that the ready queue still shows the unit when completed tasks are hidden. Finish with CLEAN EXIT. The clone is discarded.

## Release scope

Initial operational use is scheduling, staffing and reviewing Workshop picks and park moves. Only the application and migration ship together. Field controls are present. The Captain and scanner rehearsal must pass before relying on field release. No production assignments, scans or default work days are inserted by the release. Managers initialize missing tasks once and enter the real schedule after the protected browser check. No automatic transport, pickup integration or offline packing is implied.

## Production operator

Follow Server Management #37 with the existing maintenance controller. The operator-reported revisions are Setup `86a9904b0a31b3203ee1e6c3430312899f29710e` and shared `b463f10d852d30b24aacf8e9657622ef93ed08de`. Confirm browser and operator acceptance before promotion. Run `Setup/Acceptance/run_setup_499_release.ps1 -ReleaseSha <merged tooling commit>` without switches for the ONLINE preflight after merge. Review the report. Only during the authorized maintenance window run the same command with `-Deploy`. Preserve the deployment report, validated snapshot and hash. Use the protected live session to verify the version, Setup and Takedown schedules, Captain choices and planning Pick List. Do not generate test movements in Production.

A HOLD or STOP requires inspecting the retained journal, controller and snapshot with the established Server Management recovery procedure. Do not retry, restore, or reopen automatically. No role changes, mail installation, shared checkout promotion or separate SQL import. Follow-up upgrades must preserve live Takedown rows. This first-install profile refuses an existing Takedown schema.

## Elapsed Setup mail timer

PR499-423-20261230T040915Z stopped online before maintenance or migration. The operator verified that both 2026 Setup calendar rules ended November 27 at 04:00 Chicago. Require exact elapsed timer evidence and an inactive sender. Keep the one-hour exclusion for running schedules. Preserve timer configuration, receipts and sender files. No Takedown mail is authorized. Use the updated tooling commit for a new online preflight and retain the previous report.
