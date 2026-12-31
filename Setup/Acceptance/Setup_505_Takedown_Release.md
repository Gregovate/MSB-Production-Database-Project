# PR505 · Takedown Phase 3 release (#504 / #423 / #122)

Accepted application `9d2357505e5fbe0930acad276e3bbe00a1a0018f`,
tree `d5be415d6a5d8fc62a100d67c2fc01edae6a6397`, V0.3.147-takedown-materials.
The six operator screenshots verify Task 40 search/Material and the Arch,
Antenna and Lollipop Trailer group screens; C131 packing check completed with
Captain release pending. Greg authorized Production release following this
review. Do not treat disposable operations as actual physical work. The
accepted application and the subsequently reviewed release tooling must both
be retained on main (do not squash away the application SHA).

## Preflight and maintenance

1. End the disposable preview with CLEAN EXIT; port 8898 must be closed.
2. From a clean or existing registered MSB repository, run
   `Setup/Acceptance/run_setup_505_release.ps1 -ReleaseSha <merged tooling SHA>`.
   This invokes the established PR503 release transport and the installed #37
   controller in read-only ONLINE mode. Retain PASS and report. Verify the
   exact PR503 Setup source, shared checkout, accepted application tree,
   ordered three SQL files, database baseline, mail/timer and regression.
3. Only after the read-only preflight PASS and release authorization, run the
   same command with `-Deploy`. Follow the Server Management Production Database
   Change Deployment Runbook. The controller freezes writes, validates the
   snapshot and hash, applies the three migrations in one transaction, checks
   the exact new issued snapshots (retaining previous issued sets when reports,
   packing or movement evidence exists), exact C034/C131/C186 opt-in policy,
   no events or explicit assignments, unchanged existing business columns,
   functions and grants. Promote only the accepted application while fenced;
   verify ONLINE and live health. Do not install or send mail or update the
   shared FieldWiring source.

## Recovery and closeout

STOP/HOLD is not authorization to retry, restore or reopen. Retain state,
snapshot path and hash, report and controller status; inspect under #122.
After ONLINE, do not restore a prior database without reconciling subsequent
legitimate writes. Verify the protected Production version, Task 40 read-only
Material details, Takedown Work and scanner entry points, but do not create
test physical observations in Production. Capture operator acceptance and
deployment receipt in #504; leave #423 and #122 open. Controller storage,
C202 inventory, Mega Cube shared cord kit, and permanent floodlight
assignments remain separate follow-up.
