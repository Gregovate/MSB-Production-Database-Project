# Takedown morning brief | #423 · #512

**Review candidate. No end date approved. Keep delivery off.** No migration,
historical replay or change to the Setup timer is required.

## Review

Use the existing reusable disposable browser preview. Open Manager Action
Center in the 2026 session. Compare a shared unit, a late offline event,
a pending release, an unstaffed shift and a returned unit with the physical
logs. Check the Pick List and Pickup List links. Review the administrator
email preview and current People list. Managers without administrator rights
receive no roster in the browser. Test an unauthorized account. Compare the
Setup view with the previous version. End preview with clean exit.

Counts reflect the current snapshot. Yesterday uses actual work dates and
the last report per task that day, with current release status. Person-hours
include every report. Crew entries can repeat people. Missing reports refer
to past assignments still on the board. The estimate needs two completed
work dates and uses the current task inventory, including unscheduled tasks.
Location age alone never proves a missed scan.

## Governed release and independent mail approval

1. After browser approval, use the existing Setup maintenance procedure for
   the reviewed source. Confirm both Application and Acceptance/manager_mail_pilot
   files are at the reviewed revision. Verify protected live views first.
2. Follow the #205 seasonal mail procedure with the existing fieldwiring account,
   protected Setup environment, .pgpass, relay, and private attempt ledger.
   Keep the old Setup units and receipts unchanged. Create a root-only
   /etc/msb-setup/takedown_manager_2026.env with the separately reviewed
   MSB_SETUP_MANAGER_PILOT_APPROVED_ROSTER and approved MSB_TAKEDOWN_START
   and MSB_TAKEDOWN_END in YYYY-MM-DD Chicago dates. Leave both send flags
   off. Run takedown_manager_daily.py without arguments under the service
   environment. Check the roster match and body privately.
3. After explicit send authorization only, use render_takedown_timer.py START END
   with those same inclusive dates. Review every generated 04:00 Chicago day,
   including Sundays. Install the reviewed service and rendered timer as
   msb-takedown-manager-2026.service and msb-takedown-manager-2026.timer.
   Verify the units and next local execution. Only in the protected Takedown
   environment enable MSB_TAKEDOWN_MANAGER_SEND=APPROVED_2026_TAKEDOWN and
   SETUP_NOTIFICATION_SMTP_SEND_ENABLED=1. Reload systemd and enable just
   the timer. No manual service start or late catch-up.
4. Verify the first journal run, one takedown-2026 receipt per manager and
   actual inbox receipt. Never delete or replay an uncertain attempt. On a
   hold disable the Takedown timer, turn off its send flags and inspect
   receipts. Preserve all evidence. Retire the timer after the final morning.
