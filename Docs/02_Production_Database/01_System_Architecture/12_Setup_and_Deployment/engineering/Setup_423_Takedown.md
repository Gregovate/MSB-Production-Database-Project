# 2026 Takedown engineering contract

| Document control | Value |
|---|---|
| Owner | Setup and Deployment #122, Takedown #423 |
| Reviewed | 2026-12-28 |
| Status | Proposed for field review. Read-only review report first. No runtime acceptance or deployment. |

[Scheduling Board](Setup_Scheduling_Board_Contract_2026-09-17.md) governs shared planning.
[Movement](Setup_88_Pick_Mode_Movement_Design_2026-09-29.md) owns physical evidence.
For #423 the October 19 scan-each decision supersedes the October 7 proposal permitting bulk confirmation.

## First shift

Friday January 1, 2027 belongs to **show season 2026, Takedown**. Meet at the Workshop at 8:30 AM, leave at 8:45. Clear Food Collection first. A Captain must confirm the area is usable before releasing distribution. The 11:30 to noon target depends on staffing. Stage empty containers and kits for January 2 onward. Skip Sundays. Plan by day and Captain, reschedule for weather and attendance. Do not schedule collection based on a guessed drop.

## Manager review before conversion

Run [the review query](../../../../../Setup/Database/validation/setup_423_takedown_review.sql) as a single SELECT in a read-only session. Export all result rows as UTF-8 CSV with headers. Treat as internal data. The output is a planning aid, never a dispatch authorization. Review Food Collection first, then common trailers, missing assignments and other work. Compare totals to the active Catalog and included season-only work. Keep every exclusion visible. Source group names are evidence only. Use Setup's real Scene classifier. Explicit Display assignments alone cannot establish all material demand. Reconcile active Displays without active owners against the existing material resolver before releasing picks. Check shared and unassigned kits separately. Home indicates where to look after a confirmed return. Verify actual stock, stale park observations and intended drops independently.

Seed an independent reusable Takedown Catalog once from reviewed Setup knowledge. Preserve source IDs across merges and splits. Never insert Takedown rows into the unfiltered Setup launch set or reuse its 2026 estimate triggers. Full Manager editing must include create, duplicate, retire, scope, ordering, descriptions, procedures, resources, estimates, dependencies, Displays, containers and kits after scheduling starts. Carry corrections into 2027 Takedown. Keep day, Captain, actuals, one-off work and completed history seasonal. Never rerun conversion over edits. Review dependency direction and cycles after exclusions and consolidation. Eliminate locates and hookup details. Retain disconnect work. Return Who House before reconfiguring the Arch Trailer, then allow remaining pickups. One trailer cannot serve two crews simultaneously.

## Field acceptance contract

- Use existing Setup and Scan. Show each physical unit once. Confirm pallets already in the park by scan. Keep a Home, last observed position and approved destination separate. Plan successive stops or a central pickup. Hold ambiguous shared units for review.
- One designated operator per active container initially. Retain context through rapid Zebra scans, offline restart and controlled handoff. Persist locally before acknowledgement. Replay once by event identity. Show pending and conflicting records. Require each removable Display scan. Handle damaged, unreadable, missing, wrong and duplicate items explicitly. Never infer packed contents or rewrite permanent membership. A standalone unit counts once. An integral base stays attached while removable cargo is verified.
- Track physical kits only. Repack original kits, flag Ready to Return with pickup location, permit direct Workshop receipt. Inventory contents in spring. For loaded containers record Food Collection staging and separate Workshop receipt. Outstanding means staged without receipt. No trailer departure action or inferred loads. Show Home prominently on receipt. Receipt alone cannot prove put-away or testing.
- Provide verified contents and unresolved exceptions to #231 testing for 2027 preparation and link genuine repairs to #419. Simple Stage inspection with notes and optional spring recovery remains open for follow-up independently of winter closeout.

## Release boundary

The report creates no catalog, assignments, movements or mail. Validate SQL on an isolated fixture and current disposable clone. Before operational release require role checks, annual isolation and rollover tests, shared trailer ordering, duplicate/offline replay, physical exception cases, glove and scanner rehearsal, operator SOP and acceptance. Follow existing Server Management runbooks for authorized deployment and recovery. Keep #423 open.
