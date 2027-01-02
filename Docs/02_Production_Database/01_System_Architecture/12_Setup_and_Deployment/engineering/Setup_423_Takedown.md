# 2026 Takedown engineering contract

| Document control | Value |
|---|---|
| Owner | Setup and Deployment #122, Takedown #423 |
| Reviewed | 2026-12-29 |
| Status | Proposed for field review. Read-only review report first. No runtime acceptance or deployment. |

[Scheduling Board](Setup_Scheduling_Board_Contract_2026-09-17.md) governs shared planning.
[Movement](Setup_88_Pick_Mode_Movement_Design_2026-09-29.md) owns physical evidence.
For #423 the October 19 scan-each decision supersedes the October 7 proposal permitting bulk confirmation.

## Implementation decision · December 29

Retain the existing Setup Scheduling Board and Pick List architecture for Takedown. The HTML in the MSB Database shared drive under `takedown_testing` is a manager review copy only. Do not deploy it as a separate scheduler, picking application, scanner or system of record. Local edits do not synchronize. The 659 Display rows in that copy cannot establish complete inventories.

- Keep the familiar day, Captain, equipment and rescheduling controls in `Setup/Application/setup_scheduling_board.js` and the existing board repository. Keep `Setup/Application/pick_list.html`, the material readiness API and `SetupMaterialReadinessRepository` as the scheduled demand path under #206. The existing `season_year` request alone cannot distinguish both operations. Resolve the authorized operation and show season together on the server before reading or changing work, demand, overrides, cached results or queued events. Preserve existing Setup callers. Reject ambiguous or mismatched Takedown writes. Test both operations for 2026 on the same clone.
- A Captain schedules work once. Derive the Workshop list from that schedule. Use the established material resolver for Displays, direct Containers and kits. Group each physical unit once per pick while retaining all requesting tasks, Stages and ordered stops. Schedule delivery ahead of the work day when needed. If a task moves, recompute outstanding demand without erasing movement history or losing another crew's request. A unit already in the park needs its current position verified before deciding whether to move it.
- Show two independent answers. **Is it in place?** Compare the required stop with a verified physical observation. A planned drop, Home or old Setup scan alone cannot satisfy it. **Is it packed correctly?** Compare the selected physical Container and each actual removable Display with the canonical assignment. Keep discrepancies visible through Workshop receipt and testing. Neither scheduling nor delivery proves contents.
- Acceptance example: two scheduled tasks need C068. Show one kit with both reasons. Move one task to another day and preserve the remaining demand. Moving a task cannot mark the kit delivered. A confirmed kit drop cannot confirm a Display load.

## Automatic operation by show calendar

Tom and Mark should not choose Setup or Takedown. Resolve the active show season and operation on the server using the MSB local work date (America/Chicago). Display both in the existing Pick List. Use the annual opening milestone already calculated by setupAnnualMilestoneDates in Setup/Application/setup_next_pass.js as the default Setup cutoff, with a season-specific adjustment if needed. Keep the server and board dates consistent.

- From the scheduled Setup start until opening day, default to Setup.
- The show runs from opening night through December 31 inclusive. Track show status independently of the movement operation. Starting early Takedown must leave show dates, controls and unrelated Stages unchanged.
- Santa’s Station is eligible for Takedown after Christmas Eve, starting December 25 local time. Resolve its work and returns as Takedown even while the show runs. An early date alone does not establish that a unit belongs to Santa’s Station.
- Through December 31 allow other pre-Takedown work according to its scheduled scope, including December 30 advance staging. From December 26 default the material handling view to Takedown without releasing the whole park. Match the scheduled task, Stage or active trip for the scanned unit. Preserve the exceptions for unmanifested west lot arrivals and unexpected Workshop returns. Route ambiguous scans to review.
- General Takedown begins January 1 of the following calendar year and continues through closeout under the original show season. Keep the Food Collection release and individual task prerequisites in force.
- Outside these windows or if seasons conflict, flag the missing context for management. Do not silently default to Setup or assign an open-ended Takedown across seasons.

Calendar selection establishes the operation only. Use scan point and unit history to resolve direction. Recheck the date on a tablet left open overnight. Keep the original operation and season on offline scans during replay. Never reclassify a past scan by sync date.

Acceptance for the 2026 show covers November 26 (Setup), November 27 (opening), December 24 (Santa’s Station still active), December 25 (Santa’s Station eligible, unrelated Stage still active), December 30 (west lot arrival during the show), December 31 (final show and scoped early work), and January 1, 2027 (2026 general Takedown). Check a delayed Christmas Day scan and the next season's Setup start.

## Material handler scans in the existing Pick List

Tom and Mark use one Pick List. Set the physical scan point once per work session and keep it visible. At the Workshop both directions use the same entry field. Resolve the next action on the server from the authorized operation, current physical scan point and latest movement, contents and release evidence for that unit within the active operation and season. The schedule supplies destinations. Do not ask handlers to choose a direction or answer Setup unload questions. Manual ID entry follows the same logic.

### Setup · full to park, empty to Workshop

| Physical scan point and evidence | Handler sees | Effect of accepted scan |
|---|---|---|
| Workshop, full unit with scheduled Setup pick | Take to first assigned Stage | Record pick for park transport. Keep Stage arrival outstanding. |
| Park, scanned at first assigned Stage | Unload here and show any remaining stops | Record delivery. Keep unloading separate. Preserve shared loads through their remaining stops. |
| Park, unloaded and empty, loaded onto return transport | Return to Workshop | Keep the empty return outstanding until Workshop receipt. No additional trailer departure scan required. |
| Workshop, empty return from Setup | Receive empty and show Home | Record receipt once. Do not start a Takedown pick. |

### Takedown · empty to park, packed to Workshop

| Physical scan point and evidence | Handler sees | Effect of accepted scan |
|---|---|---|
| Workshop, empty for Takedown with an outstanding pick | Take to park and show the next scheduled stop | Record outbound pick once. Keep arrival outstanding. |
| Park holding area, empty physically unloaded | Show actual holding location and next Stage if known. Keep Stage delivery open. | Record temporary arrival. Accept arrival without a prior pick on every load. Keep the missing pick visible in history without interrupting the handler. |
| Assigned Stage, empty delivered | In place and show expected Display names and IDs for packing | Confirm placement only. |
| Park, packing open or unresolved | Hold and show discrepancies | No release or normal receipt. |
| Stage, final packing passed and unit released | Move to Food Collection for trailer loading | Add to ready queue. Release alone does not prove arrival at Food Collection. |
| Food Collection, packed and released | Staged for Workshop | Record actual staging time. Keep outstanding until received. |
| Workshop, packed and released or Captain released kit | Receive and show permanent Home prominently | Record loaded receipt once even if staging was skipped. Preserve contents and flag missing expected staging for review. Kits may return directly. |
| Workshop, already received | Already received and show Home | No repeat movement. Physical put-away remains separate. |

### Location precedence for Setup and Takedown

A pick is useful evidence, never a prerequisite for recording a physical location. Accept a valid Container or Kit observation at a known stop even if it was never picked, never scheduled or last seen somewhere else. Use the normal scanner with the current stop visible. One Start Scanning control serves all supported scan locations. Do not ask the handler to recreate a missed move.

The latest valid physical observation by capture time sets current location. Preserve earlier events, including delayed offline uploads, without letting them overwrite a later scan. Replaying one event ID cannot create another move. A later scan at a different stop is new evidence even when both stops have the same movement status. Keep the actual stop visible if it differs from the planned destination. Remove stale Workshop pickup demand for a unit already in the park, but retain unmet delivery stops. Location alone does not verify packing, release a unit, change Home or complete a task.

Acceptance: no pick, 08:45 west lot, 09:15 assigned Stage. Sync the 08:45 observation last. Both observations remain in history, the Stage stays current and no Workshop pick is invented. Repeat with a direct Stage scan without either earlier event and with two distinct holding stops.

### Direction and duplicate protection

Full and empty describe contents. Loading an empty container onto a trailer does not make the container full. A pick starts a scheduled trip and a receipt closes a return. Use the operation and open trip to distinguish those actions. Require fresh authorized demand to pick a previously received unit again. Test the same physical ID through Setup and Takedown in one season. Rescanning the empty Setup receipt or packed Takedown receipt must never start the opposite operation. Cover both direct Stage delivery and temporary holding, including a hold at Food Collection during Takedown that must never appear in the loaded return queue.

The initial unloaded assumption applies only to Takedown packing. It cannot override a later release, establish location, dispatch an unscheduled unit or turn a standalone Display into an empty pick. A valid release takes precedence over old empty flags and stale pick demand. A missing stop, contradictory evidence or revoked release needs review. Allow accountable exceptions for unexpected arrivals. Never guess a destination.

Test mixed direction on the same Workshop tablet, including a released unit with stale demand immediately followed by an empty scheduled unit. Repeat both scans, replay a delayed outbound event after receipt and verify that none reverse direction. Bind offline evidence to original point, operation, event identity and observed state. Show pending until acknowledged. A retry must never become a different action. No departure scan required.

## Single scanner candidate · V0.3.132-single-scanner

West lot arrival is available for the selected 2026 show without fixed calendar dates, including December 29 and January 2027. In the Pick List choose **Workshop** or **Food Collection · west lot** under **Scanning at** and press **Start Scanning**. The location stays fixed until Stop Scanner. Workshop uses existing Setup picks. At the west lot scan Container or Kit IDs as unloaded, including those without a pickup. Use Record for a printed ID. Stop Scanner leaves the stop. The server maps the scoped command to an #88 STAGED observation with a fixed location note and TAKEDOWN 2026 marker. An open 2026 session and movement access are required. This records location only. No manifest, contents verification, live Takedown dispatch list, loaded receipt, automatic routing or annual scheduling change is included in this increment.

### Disposable review and operator checks

- Use the established Setup disposable browser preview at its assigned port 8898. Verify matching client and server versions. Use the preview Pick List and Training / device test for a no-write rehearsal. Check printed ID and Zebra input with no write. Verify Stop Scanner and normal Workshop picks separately.
- On the disposable clone, test an unpicked Container and Kit, duplicate, unauthorized account, dropped connection and replay. Verify exactly one staging observation per accepted unit and unchanged Home, Display attachments and Stage completion. Check the movement event ID and actual named location independently. Reject a Display scan and wrong season. Stop on any mismatch.
- Rows are per screen. Pending sync is not a receipt. Keep the original device and operator, reconnect, inspect the queue and verify saved events. Independently tally physical units and use paper if unavailable. Do not clear app data. General Setup Record Location and Return Empty are separate workflows.
- Production remains gated on disposable review, explicit authorization and the current Server Management release procedure. Apply the loader progress migration described below before testing. Before acceptance, verify the current Setup session is open and tablet identities have movement access.

## December 30 readiness · first load to west lot

The first trailer is already loaded without pickup scans. Start with actual arrivals. Santa’s Station reconciliation is deferred and does not block readiness. Keep its historical exceptions out of this load.

For December 30 use one arrival list per load. The current Setup Pick List sends PICKED for park transport and cannot certify west lot arrival. Until the Takedown receipt path is deployed and verified, use a sheet headed with date, load number and Food Collection west lot. One handler calls out the printed Container or Kit ID as each unit is set down. The other records ID, local time, initials and any exception. Count physical units separately and compare with distinct recorded IDs. Note unreadable tags and any units left aboard separately. Resolve duplicates and retain the original sheet for reconciliation. Never invent a Workshop scan to fill the gap.

The next distribution list must use the west lot as the source for observed arrivals, with the assigned Stage still outstanding. Check these IDs against later Workshop picks before loading again.

Three field priorities are outbound delivery, packing verification and loaded Workshop receiving. On the morning of December 30, 2026 some Workshop kits and containers go to the **west side of the Food Collection parking lot**. This is temporary staging for empty units before the January 1 release. It does not authorize general Stage distribution. Separate this stop from the loaded return queue even when both use Food Collection.

Use existing #206 material demand and #88 movement identity in the live implementation. Preserve planned work date, future Stage stops, permanent Home and contents. Identify each physical unit at Workshop pickup and separately at west lot arrival. Keep units with no arrival outstanding. Duplicate scans must not advance a unit. Suppress repeat Workshop picks and direct the next distribution from the west lot. Do not infer final delivery, change contents, require unload answers, record a return or mark a task done. Test both kits and Containers, early arrivals, interrupted work and repeated scans. Until deployed, any local review file or paper manifest is independent evidence for later reconciliation, never proof of database synchronization.

## First shift

Friday January 1, 2027 belongs to **show season 2026, Takedown**. Meet at the Workshop at 8:30 AM, leave at 8:45. Clear the road by removing the car counter arches. Record where the arches are set aside, clear of staging and trailer access. Leave the car counter huts (C159 and C160) in place. Release Food Collection once the road, staging area and trailer loading access are clear. Keep C034 collection outstanding until Who House returns and the Arch Trailer is reconfigured. Verify the staged arches at loading. A Captain must confirm the area is usable before releasing distribution. The 11:30 to noon target depends on staffing. Stage empty containers and kits for January 2 onward. Skip Sundays. Plan by day and Captain, reschedule for weather and attendance. Do not schedule collection based on a guessed drop.

## Workshop access order

After the Captain clears Food Collection, take down the Front Entrance Arch and put it away at the back of the Workshop first. Return Magic Igloo next. The dependency is physical arch storage before igloo return. Do not treat the arch arrival scan as storage confirmation or block unrelated preparation work. Keep this separate from C034 and the Food Collection car counter arches.

Carry the order into editable task prerequisites. Verify the candidate DS, MD and PS entrance arch references C151, C152 and C153 before approving links. Their names alone do not prove assignments. C202 is the Magic Igloo trailer. Distinguish the trailer from kits and other materials. Test out-of-order return handling, correct order, rescheduling and persistence. The shared HTML is a review scaffold with provisional dates. Implement inside Setup after workflow review.

## January 1 park-wide redistribution

Empty Containers supporting sponsor signs must move to the places where crews need them. First remove the LED sign display lights, then scan each empty Container at the sign. A Setup sign task link is neither necessary nor sufficient to identify the support. Show scheduled work and proposed drops, record pickup location, resolve missing or conflicting destinations with the Captain, and confirm the actual drop separately. Do not send a park unit back to the Workshop merely because it has a Home.

The Daily Pick List must combine work-day demand, advance delivery dates and in-park redistribution. Retain one physical row with all reasons and separate later pickups. Show January 2 staging demand on January 1 unless explicitly planned otherwise. Keep unscheduled references visibly separate. A park scan can introduce a Container with no task that day. Test it across offline resume, rescheduling, duplicate scans and final arrival. Never infer packing, a Workshop pick or a release from a scan alone.

## Manager review before conversion

Run [the review query](../../../../../Setup/Database/validation/setup_423_takedown_review.sql) as a single SELECT in a read-only session. Export all result rows as UTF-8 CSV with headers. Treat as internal data. The output is a planning aid, never a dispatch authorization. Review Food Collection first, then common trailers, missing assignments and other work. Compare totals to the active Catalog and included season-only work. Keep every exclusion visible. Source group names are evidence only. Use Setup's real Scene classifier. Explicit Display assignments alone cannot establish all material demand. Reconcile active Displays without active owners against the existing material resolver before releasing picks. Check shared and unassigned kits separately. Home indicates where to look after a confirmed return. Verify actual stock, stale park observations and intended drops independently.

### December 29 review · planning and manual demand

The new catalog must show starter work before the first save. Stage pairs come from active Setup Stages, network work covers each Stage, and optional controller work stays opt-in. One governed Manager command initializes missing defaults without changing existing definitions or creating assignments. Show ten working days from January 1 excluding Sundays plus any explicitly planned dates, AM and PM including empty slots. Dates are proposed until scheduled.

Preserve #206 Setup behavior. Expose Takedown Manager override from both the Pick List and Material Status. Store one versioned override per physical unit and season with Stage, Pick By and reason. A manual request has no required work date. Keep actual scheduled work dates independent. Use Pick By for manual date filtering when no work date exists. A cancellation preserves scheduled reasons. Use #88 latest recorded location separately from Home. No demand action generates a scan or marks an item packed. Keep the existing Pickup List independent.

### Catalog and scheduling implementation · #423 under #205

Name the existing library **Reusable Setup Task Catalog**. Add **Reusable Takedown Task Catalog** and **Takedown Scheduling Board** in the same application with the shared season selector, authorization, navigation and board presentation. Store reusable Takedown definitions in ref.takedown_task and separately versioned annual plans in ops.takedown_plan keyed to the existing session and task. Use explicit Takedown routes on the board blueprint and repository. Never use Setup task IDs as Takedown commands. The server validates management authority again in a governed PostgreSQL function. Installation targets a disposable clone first.

Classify NETWORK and CONTROLLERS as Technician work, separate from general volunteer labor. These are distinct specialties. Managers may add controller work at applicable Stages and leave the technician unassigned. Never infer that Rich is responsible for controllers. Use People Manager capability records for any future individual matching. Do not invent person IDs, change formal qualifications or grant access from a planning classification.

Every Stage also requires a separate NETWORK task for specialist removal. For 2026 Rich handles network cabling and RJ45 connectors. Store the specialist requirement with the reusable phase. Show Rich on this season's board without inventing a person ID, granting access or treating a Captain as the specialist. Do not allocate volunteer labor to network removal or allow the standard task to be duplicated as general work. Keep the specialist lane separate from general assignments. Explicitly exclude network cable and connectors from volunteer cord collection. No new panel dependency or mass disconnect is implied. Keep active show infrastructure in service until released. Managers can initialize all network tasks in one action, preserving previous edits.

Start with editable Stage pairs suggested from active Setup Stages. Show cords first as a planning preference. Cords and panels may be scheduled in either order, separately or simultaneously. Moving or unscheduling one must leave the other assignment intact. Do not copy hookup or locate work. Permit custom tasks, estimates, structured equipment requirements, additional notes and procedures. Schedule dated AM/PM work with a Captain and delivery date. Keep an annual snapshot, require explicit replanning for revised defaults, guard stale edits and keep both assignments independent. Never derive a movement from a date. Existing Setup scheduling and Pick List behavior remains in place until Takedown material routing has separate acceptance.

Seed an independent reusable Takedown Catalog once from reviewed Setup knowledge. Preserve source IDs across merges and splits. Never insert Takedown rows into the unfiltered Setup launch set or reuse its 2026 estimate triggers. Full Manager editing must include create, duplicate, retire, scope, ordering, descriptions, procedures, resources, estimates, dependencies, Displays, containers and kits after scheduling starts. Carry corrections into 2027 Takedown. Keep day, Captain, actuals, one-off work and completed history seasonal. Never rerun conversion over edits. Review dependency direction and cycles after exclusions and consolidation. Eliminate locates and hookup details. Retain disconnect work. Return Who House before reconfiguring the Arch Trailer, then allow remaining pickups. One trailer cannot serve two crews simultaneously.

## 2026 Takedown opening balance · operator decision December 29

Treat every Container as unloaded of removable Displays at the start of 2026 Takedown. Some physical unloads were never recorded in Setup. Do not require retroactive unloads. Derive an empty observed load for each Container when no Takedown evidence exists, even if Setup shows attached cargo. Do not copy Setup attachment state, use it to suppress pick demand, or create synthetic empty events. Preserve Setup history, permanent Display assignments, integral bases, standalone identity, kit links and Home Locations. Last movement is only a location clue. This assumption is neither a verified physical inspection nor a Workshop receipt.

List expected Display IDs and names from the normal material relationships. Only this Takedown's verification and removal events determine checked contents. Never reset them on a rescan, day change, session resume, redeployment or offline replay. A zero opening balance never releases a unit for pickup. Test a stale attached Display, a partially loaded shared Container, a previously removed item, and a resumed check. The 2026 decision does not set a blanket rule for later sessions.

## Check Packing · December 29 operator sequence

This clarifies the timing of the scan-each requirement for #423. Use the existing Scan and Perform Work infrastructure. At the Stage, scanning the empty Container opens the expected loading list with the printed Display ID and human-readable Display name together on each row. Lookups do not record packed contents. Let the crew fill the unit. The final verification pass is the last physical contents check before release. The designated checker then scans the Container and each removable Display physically on it. Match against authoritative contents. Keep the Container selected through rapid scans and preserve duplicate, missing, damaged, unreadable and unexpected evidence. Show the intended Container when known. A physical scan on the assigned container clears wrong placements on open units automatically. Record the removal and destination scan together. Explicit removal at the source remains optional and requires a later destination scan for credit. Never change permanent assignments.

For a filled kit, the Captain scans its label and confirms the repacked kit as a whole. No cord or kit inventory item scans. Both flows support notes, explicit exception disposition, ending the check and reopening a held check. Ending a check never dispatches the unit. Partial stops on a shared trailer remain resumable. Require a reconciled final check, responsible operator and pickup spot before a separate Ready for Food Collection action. Reopening a check withdraws stale readiness. Verify Captain authority on the server and protect against duplicate releases and concurrent edits.

Show ready units once on the pickup list. Actual Food Collection staging and Workshop receipt remain distinct scans. Preserve the approved direct kit return exception when applicable. A partial review export cannot certify production readiness. Test wrong scan, physical removal, rescan, missing items, interrupted checks, kits, role denial and replay before live use.

## Field acceptance contract

- Use existing Setup and Scan. Show each physical unit once. Confirm pallets already in the park by scan. Keep a Home, last observed position and approved destination separate. Plan successive stops or a central pickup. Hold ambiguous shared units for review.
- One designated operator per active container initially. Retain context through rapid Zebra scans, offline restart and controlled handoff. Persist locally before acknowledgement. Replay once by event identity. Show pending and conflicting records. Require each removable Display scan. Handle damaged, unreadable, missing, wrong and duplicate items explicitly. Never infer packed contents or rewrite permanent membership. A standalone unit counts once. An integral base stays attached while removable cargo is verified.
- Track physical kits only. Repack original kits, flag Ready to Return with pickup location, permit direct Workshop receipt. Inventory contents in spring. For loaded containers record Food Collection staging and separate Workshop receipt. Outstanding means staged without receipt. No trailer departure action or inferred loads. Show Home prominently on receipt. Receipt alone cannot prove put-away or testing.
- Provide verified contents and unresolved exceptions to #231 testing for 2027 preparation and link genuine repairs to #419. Simple Stage inspection with notes and optional spring recovery remains open for follow-up independently of winter closeout.

## Santa’s Station · deferred December 28 reconciliation

After current readiness, review actual returns without reconstructing unobserved trips. For future seasons retain the full early workflow in the reusable catalog, including scheduled demand for empty Containers and kits, delivery to Santa’s Station before packing, verification, release and Workshop receipt.

The operator reported the Setup Empty / Not Empty / Not Sure prompts at Workshop receipt. Setup Return Empty requires EMPTY and can infer Display unloads. Never use that command for loaded Takedown receipts. A separate Workshop Receiving action must select a physical unit, display Home, preserve contents and record actual loaded receipt. Permit accountable exception review for legacy returns without a preceding packing or staging record. No false empty, inferred unload, invented scan, duplicate return or automatic put-away.

Use the [read-only return audit](../../../../../Setup/Database/validation/setup_423_return_audit.sql) to review the entire local day across Stages. Check event time and receipt time independently, including late sync, Display-only events and generated unloads. A pickup request is not a receipt. Preserve pending queues on the original devices. Neither a missing row nor an empty queue proves a scan was never attempted. Review any corrections separately under #70 and #88.

## December 29 operator review of #205 scheduling

Use the Setup sticky day indicator and edge scrolling. Both AM and PM on an existing row accept work across the entire cell, including over another assignment. Inherit the destination Captain and shift. A new crew still needs Captain selection. Keep technician work separate. Retain the visible day and filters across a save and surface rejected moves without discarding the original assignment. Exercise both shifts on existing crews, including rescheduling and the click alternative, before operator review.

## Takedown staffing and Perform Work

Use the existing AM/PM crew rows and Perform Work activity tabs. Planned counts include the Captain and belong to one show, day, Captain and shift. Count a crew once across its tasks. Keep technician effort separate. An unknown headcount is unstaffed. Managers maintain plans.

Use #061 execution identity for Report Work. Retain the scheduled day, shift, Stage task, Captain, actual work date, actual crew including the Captain, elapsed minutes, cumulative percentage, notes and reporting identity for each report. A partial report leaves the task open. Preserve reports on continuation. Explicit 100 percent records physical work and protects its assignment. For cords and panels, keep the task open until every linked kit or container has a current accurate check and an explicit pickup release. Missing links, unresolved contents and reopened checks keep work open. Recompute status for every Stage sharing the unit. Technician and custom work without material requirements can close on 100 percent. Show completed work on request. Preserve both unscheduled tasks and outstanding packing checks. No report verifies contents, changes location, releases material, or completes a Stage inspection implicitly.

Use the #206 Stage material links and a single check per seasonal physical unit. Preserve scan, exception, physical removal, whole-kit confirmation, check end, explicit release with pickup spot, and reopen evidence. Require current operator authority and revision. A held check is never a pickup. Do not invent item scans for kits. Show the ready queue and keep transport separate.

## December 29 browser review • staffing and location evidence

Enter planned people including the Captain on the scheduling dialog. Use one headcount per season, date, shift and Captain (including TBD). Show existing staffing and distinguish unknown from zero. Save assignment and staffing atomically with stale edit protection. Blank leaves staffing unchanged. Show the count on each assigned card, counting each crew once in summaries.

Show the route on each Pick List row and name the requested Stages on shared stops. A Setup pick alone does not prove Takedown transit. Use the current movement's Takedown Workshop pick marker. Keep unconfirmed positions in Verify location. For 2026 Entrance Arch C151, C152 and C153 the Display and Container labels identify the same physical segment. Suppress empty dispatch, preserve verification and return tracking. Retain general identity normalization for off-season review.

## December 29 • elapsed time and Check Packing

Use separate whole Hours and Minutes (0–59) for Takedown estimates and reports. Keep the existing total minutes contract and 1–1440 minute report bounds. Show elapsed time in hours and minutes.
Launch packing scanner mode from the scheduled task or its unit row. Accept the existing scanner keyboard labels and permanent URLs. Require the assigned Container or Kit label before any item. Show expected Display IDs and names with progress. Only verified complete contents allow End check. A Kit uses whole-kit confirmation. Cancel exits without ending a check or releasing a unit, retaining acknowledged observations for resumption. Keep pickup release explicit. Do not alter movement history or issue a movement from packing.

## Scheduling Captain eligibility • People Manager

Both annual scheduling boards must offer Captain TBD and active people with an active CAPTAIN_CANDIDATE role in ref.person_setup_role. An Advisor or volunteer role alone is insufficient. The candidate list does not require an email, Directus identity or policy. Use one shared scheduling rule and validate new selections at save. Retain existing assignments and names if eligibility changes. Preserve the broader active-person lookup for identity, training and reusable knowledge. No role changes, account provisioning or new access rights.

## Takedown dates during delayed Setup refresh

The Setup year guard must preserve the same Takedown year window as ops.plan_takedown and ops.takedown_field when a dialog is already open. Use the show season and following calendar year for Takedown dates only. Leave Setup year restrictions intact.

## December 29 operator review • Perform Work and sequence

Use Setup work status colors on collapsed assignments. Show Report Work and Check Packing directly. Distinguish holds, missing checks, checked units awaiting Captain release, and released units. Release still requires the assigned Captain or Manager, accurate contents, and pickup spot. Keep the park-wide ready count visible when completed work is hidden.

Within the same Captain, day, shift and staffing class, a manager may change the presentation order of annual tasks by drag or arrows. Use one atomic order operation against the current assignments and their revisions. Sorting must never rewrite reusable instructions, change prerequisites, schedule times, staffing, material demand or work reports. Perform Work and print follow saved order.

Phase one is scheduling and material planning. Release does not establish physical acceptance of scanning or completion of transport. Before maintenance verify the installed Setup and shared revisions under the existing deployment procedure.

## Release boundary

The report creates no catalog, assignments, movements or mail. Validate SQL on an isolated fixture and current disposable clone. Before operational release require role checks, annual isolation and rollover tests, shared trailer ordering, duplicate/offline replay, physical exception cases, glove and scanner rehearsal, operator SOP and acceptance. Follow existing Server Management runbooks for authorized deployment and recovery. Keep #423 open.

## Park staging in Record Location · December 29

Workshop picks stay in Pick List. In Record Location the operator may explicitly choose Park Staging for a Container or Kit, including an unscheduled arrival. Start GPS and accept a fresh fix or a confirmed park reference or location note. Review and record through #88 CONTAINER_MOVE with a park staging marker and no contents decision or unload. Preserve the observed location and existing queue, training, identity and access rules. Another observation may replace it by event time. Never infer final Stage delivery, packing, release or return. Keep Setup reconciliation available in the ordinary mode. Verify with a disposable preview before live promotion.

## Four scanner modes · December 29

Choose Setup, Takedown, Pack or Inquiry once per scanner session. Keep the mode visible. Setup retains its contents workflow. Takedown captures temporary park locations only. Pack uses the existing online assignment, revision, Captain, kit, exception and release gates from Perform Work. Require selection on shared tasks. Inquiry uses read-only expected display names and IDs from active container assignments, plus expected kit materials when listed, regardless of scheduling. No location or packing write on inquiry. Follow the release procedure below.

## Perform Work default · Captain assignments

Match Setup's signed-in Captain workflow. On initial Takedown Work display, use the login's resolved captain_person_id when scheduled. Allow deliberate All scheduled work, other Captain, technician and unassigned choices. Retain the choice on refresh for that operator and season. Keep pickup visibility park-wide. This is a presentation filter only. There is no new access grant or notification delivery.

## December 30 · Workshop Receiving is required

Verify the physical rack and its packed contents at the park as part of packing and loading the trailer. Use the existing packing check and Ready for pickup release. A release records packing evidence and the pickup spot. It does not timestamp trailer departure.

For shared units, choose Pause for next Stage after saved scans. Move the same physical container, record the new location in Takedown, and resume Pack at the next scheduled Stage. Keep the packing check open. Reopen is a correction command that resets prior scans. End the check and release only after all required contents are accounted for.

At Food Collection select Record Location → Start Scanner → Trailer Loading. Scan each released Container or Kit once as loaded. Wait for the unit ID and load acknowledgement before scanning the next label. Refresh Takedown Work to see loaded units awaiting Workshop receipt. Duplicate scans are checked against the same season, container and packing revision. The existing #88 movement records the observed load on the return trailer. An unloaded or missed scan is never inferred from a Workshop receipt.

For a missed packing check, select Verify now. Pack and Trailer Loading share the same season and container revision across Stages, operators and tablets. Wait for Saved, then Pause / Set Aside to keep partial checks without a load. Scan only missing or flagged displays. When a display was scanned elsewhere, place it on the assigned container and scan it there. No source visit or extra confirmation is required. Protect closed checks, loads and receipts for manager review. Preserve other checks and the audit history. A duplicate counts once. Only a complete, accurate manifest permits Verify and load. Stale tablets must rescan the container before continuing. Prior browser-only observations cannot be recovered.

The server rechecks the current manifest, outstanding issues, conflicting placements and packing revision. Kits, empty manifests, active holds and already received units cannot use this exception. A valid load records the exact sorted display IDs on the existing #88 trailer movement with its operator and time. This provides loading evidence for the board and Workshop receipt without fabricating a Captain release, generating unloads or requiring an assignment. If a scan was missed, never record trailer departure or shelf placement by inference.

At Workshop unloading, use Record Location → Start Scanner → Workshop Receiving for the correct show season. Scan each returning Container or Kit once. A valid release records arrival automatically. Leave Home and the unit identity prominent until the next scan. The material handler puts the unit away at the displayed Home. No confirmation tap, second scan or rack code entry is required. A repeat scan shows Home again without a duplicate receipt. A missing Home requires storage guidance. Never select Setup Return Empty for loaded returns.

Inquiry displays assigned Home and last recorded location independently. Workshop receipt is the final routine movement in this workflow. Physical verification of a rack in the park and verification of its storage position in the Workshop are separate facts. Do not claim a shelf scan or reassign Home. Future location-first barcode verification remains separate.

The first implementation requires connectivity. On a failed acknowledgement, reconnect and rescan to check the receipt. Leave pending queues on their original devices. The application uses #88 CONTAINER_MOVE at Workshop receiving with a TAKEDOWN | WORKSHOP_RECEIPT marker and the packing revision. It preserves packed contents and Home, suppresses pickup for the received revision and leaves completion evidence intact. A manager must document an exception when there is no valid packing release. Do not infer Food Collection scans or trailer departures. Food Collection staging reconciliation and offline receiving remain open.

Before deployment, rehearse a packed Container and a Kit on a disposable clone. Verify simultaneous duplicate scans, missing release, authorization, missing Home, failed acknowledgement, unchanged contents, updated pickup list, unchanged completion and a later packing release. Test C003 across two operators and Stages. Scan 670, 729 and 739, then a wrong DISP:339. Pause and reopen on another tablet. Confirm 3 of 6 plus the unresolved wrong item, then check 339 on its assigned unit. Confirm the warning names C003. Scan DISP:339 on C012 without clearing C003 first. Expect 1 of 21, no confirmation and three unrelated checks retained on C003. Repeat with prior removal at C003. Test stale requests, duplicates and no load before explicit confirmation.

For #503 apply Setup/Database/423_takedown_loader_progress.sql and Setup/Database/423_takedown_catalog.sql after the Phase 1 schema using the existing disposable preview migration option. The nullable task reference is restricted to audited loader observations, including unscheduled units. For live promotion use the #37 maintenance procedure with verified snapshot, migration and matching source after authorization. Rehearse rollback before promotion. Restore the matched snapshot before reopening on failed cutover. Preserve subsequent field events and reconcile them before any rollback after reopening.

## Winter rack labels and storage verification · planned under #230 and #113

Workshop receipt does not establish put-away. Provide a separate location-first workflow in Record Location. Scan the labeled rack location, then scan each Container or Kit placed there. Show the scanned location and assigned Home together. Default to verification. Report a match or mismatch without changing Home. Keep the active location conspicuous and allow changing or clearing it between racks.

For deliberate relocation offer a separate authorized Move action. Show old and proposed Home before confirmation. Recheck current occupancy, side-by-side slots and stacking support at commit. The lower Container must support what is above it. Record operator, time, old and new placement. Never reassign Home on a mismatch alone.

Before bulk printing, reconcile the label identifier with the canonical storage records and existing scanner and label services. Pilot a human-readable rack code and machine-readable identity on actual hardware. Verify shared slots, stacked holders, unknown labels and an occupied destination. Use the approved #88 / #113 compact LOC:<location_code> payload from the generated storage code. For example, a confirmed RC04-D-02 location encodes LOC:RC04-D-02. Record Location still needs the LOC reader and verification workflow.

## Required controller accountability · December 30 (Phase 3 follow-up)

Reconcile every physical controller deployed in the park for the show year during technician pickup. Use existing CTRL labels and the permanent controller_id. Count each controller once, including multiple devices on one display and devices serving multiple displays. Review the season deployment roster against Controller Inventory, assignments and park observations. Surface missing deployment evidence and unexpected scans for review. A partial set of recorded moves cannot establish the denominator or certify completion.

- Removable units confirmed not to have a dedicated storage Container have the Red Trailer as Home. Select the identified Red Trailer, then scan each physical controller as it is loaded. Show the active destination throughout. Reject or flag wrong-parent scans. Keep loaded, received at Workshop and stored distinct. Scan the Workshop floor LOC and the Red Trailer when parked. Show the resulting location chain for verified contents without changing their Home to the floor.
- Use Controller Inventory's is_display_attached field to identify review candidates. This also covers normal storage or movement with a Display. For standalone displays, maintain an explicit permanent mount relationship to the physical host. Scan the host and each mounted controller QR in place. Confirm it remains attached, with no removal or Red Trailer transfer. Do not infer a mount from a wiring assignment. Support a combined Display and Container as one physical host. Follow its verified location through receipt and put-away.
- Some removable controllers belong in particular kits; other ordinary
  storage Containers have provisions for storing controllers which have not
  been documented. Both are the same physical-parent relationship as a
  storage trailer: the labeled Container is the winter Home, not a separate
  controller-storage master or a type-specific workflow. Scan the Container
  (including kits) then each separately labeled CTRL as it is physically
  packed, before closing the unit. Support recording the previously
  undocumented destination in the field at that time. The assigned Display's
  Container is useful evidence for review, not proof of the storage provision.
  This is controller accountability, not mandatory cord or general kit-item
  counting. Keep the expected controller association visible in the same
  packing context. A Container, kit or Display group confirmation does not
  establish controller presence. Use individual CTRL evidence regardless of
  whether the parent is an attached Display, a storage Container, a kit or the
  Red Trailer. A shared controller is counted only once.
- Keep planned winter Home and current physical location separate. A wiring
  assignment or matching floor/rack location does not establish a physical
  mount or storage Container parent. The technician may record an observed destination when
  none is assigned; keep that actual scan evidence separate from pending
  permanent Home approval. The reusable approved relationship carries into
  future Setup/Takedown; do not require a full inventory of ordinary contents.
  Unknown, contradictory or wrong-parent records stay visible until resolved
  through Controller Inventory's authorized correction process. Never default
  an unknown controller to the Red Trailer just because it is not attached.
  A reported loaded controller follows only its verified host through receipt
  and put-away; do not certify placement from host arrival alone. Distinguish
  controller completion from ordinary kit packing release, so an unknown kit
  inventory does not force false controller confirmation.
- An unscanned controller stays outstanding even when the host moves or arrives. A scan at the wrong host, a duplicate, a missing QR, a missing host, a repair diversion and an unexpected controller each need visible handling. Preserve who, when, season and scan evidence. No bulk completion from trailer arrival. Record corrections with history and require a documented resolution for exceptions.
- Provide counts and drill-down by expected Stage, controller identity, expected host, last verified location and operator. Use distinct expected controllers for progress, list outstanding IDs separately from unexpected scans, and show pickup and Workshop arrival separately. Recheck a controller removed after verification. Test mixed trailer, ordinary Container, kit and mounted returns, duplicate/replayed scans, missing devices and movement between hosts.

Implementation boundary. The #077 controller observation records a location only. Its constraint excludes simultaneous controller_id and container_id. The current state projection aliases current_location_code as Home. Neither proves a permanent mount, nested storage or a pickup check. Review the authoritative Red Trailer identity, Workshop floor location, mounted-device mapping, storage Container/kit assignments and 2026 deployed roster with Controller Inventory before enabling this workflow. Reuse #88 history with governed parent and verification evidence. No controller reconciliation is implemented by the Workshop Receiving or
shared-trailer group packing change. For Phase 3, run the read-only
`Setup/Acceptance/423_controller_return_coverage_preview.sql` in the existing
disposable 2026 clone. Review actual trailer identity, inventory status,
attachment flag, wiring assignments and dated park observations. The report
is candidate coverage, not a certified season roster or Home map. Verify
observed/unobserved controllers with the technician, including ordinary
Container, kit and mounted destinations, before authorizing new Controller Inventory parent relationships
or seasonal reconciliation commands. No new permanent records from this report.

## Shared resource catalog and reusable Stage order

Use one equipment catalog across systems. The existing ref.setup_resource identity and authorized catalog editor own names, types, active status and catalog notes. Setup and Takedown share the search, selection and management controls. Only task IDs, resource IDs, quantities, Required or Preferred and task-specific notes belong in Takedown assignments. A scheduled snapshot keeps the equipment list in effect at assignment. Replan to refresh it. These are requirements, not reservations. Future consumers should reference the same IDs without creating parallel lists or gaining catalog edit authority.

Drag a reusable task before another row in the same Stage, drop in the open area to append, or use the arrows. Save the full Stage sequence even when filtered. Reject stale or incomplete order submissions. Keep annual dispatch order, scheduled dates, crew and previously issued instructions unchanged. Moving a task between Stages changes material relationships and is outside this ordering command.

The disposable Setup preview marks documents and dialogs in orange and identifies test tabs. Confirm that the warning remains visible in Record Location and the Takedown catalog. Repeat a lift search, quantity change, removal, catalog reorder and reload before acceptance. Verify the ordinary production entry does not inject the preview warning.

## Takedown catalog prerequisites

Hold Ctrl or Shift before dragging the later task onto the task that must happen first. Both shortcuts are shown under Reorder. This saves a requirement without moving either row. The same gesture works in Setup. Links stay within their own catalog. Managers can also open a Takedown task, add prerequisites and notes, reorder the list for review, or remove a link and save. Reject cycles, self-links, duplicate prerequisites, inactive targets and stale revisions.

Catalog edits apply when scheduled or rescheduled. The annual snapshot lists the requirements on scheduling cards and in Perform Work. Warn when a prerequisite is unscheduled or planned for a later shift. The warning does not change dispatch order, dates, completion or packing release. Same-shift order remains a crew decision. Verify Ctrl, Shift and plain drag in the disposable preview before live acceptance.

## Pickup Stage selection

On a checked unit the Captain or Manager checks the large Pickup Stage selector and taps Ready for pickup. A single scheduled Stage is preselected. For a shared unit with multiple scheduled Stages, choose the actual pickup Stage before release. Other Stages are available from the same list. A landmark is optional. Store the Stage name and any detail together in the existing pickup spot and show it in the park-wide queue. Selection alone never releases a unit, changes its assigned Home, or records a movement. Only a separate reason can reopen a check.

Test a one-tap kit release without typing, an alternate Stage, a shared unit with no preselection, an optional landmark, and an empty reopen reason. Verify both Record Location and Perform Work.


### Pickup List and return instructions

Use Pickup List → Takedown · Packed returns for the selected season. The list defaults to Takedown from December 26 of that season. Setup asset links still open the empty-container request. Keep the two sets of instructions separate on screen and in print.

- Collect ready kits and containers at the listed pickup spot and take them to Food Collection.
- Scan each unit in Trailer Loading as it goes onto the trailer. Check that it moves from Ready for pickup to On return trailer, including when the loader completes missed verification.
- Scan once in Workshop Receiving during unloading. Store at the displayed Home. The unit leaves the list. Returned to Home Location belongs only to Setup empty returns.

Verify C071 appears once even if shared, loading moves it to the trailer section, and only receipt for the current packing revision clears it. Opening, switching and printing the lists must never record movements.

### Wrong display in Pack

Show the unexpected display and its assigned container directly below the scan field in Record Location and Perform Work. After physically removing it, tap Physically removed. No note is required or generated. The event retains operator, display, container, assignment, time and revision. Preserve valid checks and return focus to the scanner. Exception reporting, resolution and reopening still require notes. A scan at the assigned destination can still clear an earlier wrong placement.

Reapply 423_takedown_loader_progress.sql on the disposable database before testing. On C001 with four valid scans, scan DISP:339. Verify C012 appears above the manifest, remove 339 with a blank note, and verify 4 of 18 remain after reopening.


### Shared container stops on pause and rescan

On Pause, keep the saved count by Stage and the next action visible until the operator closes the summary or resumes Pack. On rescan, show remaining locations before assignment selection. Keep packed assignments under Review completed stops while work remains. A packed Stage does not release the container or report task completion. When all displays match, finish the check and release separately.

Use active included Setup tasks for the season, explicit display links first and scene links only when no explicit links exist. Count a display once. Mark unscheduled stops and ask the Captain about missing or ambiguous assignments. Never route by label prefix. Multiple scheduled destinations are choices, with no assumed route order. The selected Stage identifies the current packing assignment, not a recorded physical move.

Reapply the loader progress migration. Test one completed Stage, a remaining scheduled Stage, an unscheduled Stage, missing assignments, resuming at the current Stage, and the final stop. Pause and rescan must preserve checks and never write a movement.

### First scan of a partially packed container

During Takedown, scan the container to see Not ready for pickup, the checked count, remaining assigned locations, and any unscheduled or unclear stops. Pack, Takedown, Setup, Inquiry, Trailer Loading and Workshop Receiving use the same Stage rules. A location scan alone does not mean a container was packed or released.

- In Takedown, confirm the actual park location even if it differs from the planned stop. Saved display checks stay with the unit. From Setup, choose Record current location in Takedown for a park move.
- After a physical scan, authorized packing staff can use Resume Packing from the location screen. Cancel / Scan next clears the pending selection. Manual search does not authorize Pack.
- Inquiry only shows the evidence. Trailer Loading still requires verification or release. Workshop exceptions still require manager authorization. Never use a cached route for offline directions.

Test with partial, released and outbound units. Confirm a park move leaves the packing revision intact and warnings clear on the next scan. Check the shared unit selector after Resume Packing.

### Inquiry location evidence

When only the scan timestamp is available, show “Previous scan recorded — location unknown” and the date and time. Prefer the available location note, Stage or GPS coordinates. Keep Home separate. A lookup failure is distinct from having no recorded location. This display change does not rewrite historical movements.

Count the remaining assigned locations when several scheduled choices exist. Reserve assignment selection prompts for the actual Pack selector. Show the Workshop manager instruction separately from the exception reason.

### Park Staging location choices

Start Scanner, select Takedown · Park Staging and scan the container. Under Current Stage, choose the actual Stage from the shared Stage catalog. An optional note can describe the exact spot. GPS coordinates and a manual location remain available independently. Review and confirm the move. Choosing a Stage here records location evidence only and does not deliver or unpack the container.

Do not populate Park Staging with GIS electrical waypoints or offer nearby receptacles as drop locations. If the catalog is unavailable use GPS or a note. The Setup reference picker keeps its existing GIS behavior. Check the disposable banner clears the record buttons.

### Last recorded Stage in the packing stops

Highlight the matching row and label it Last recorded Stage in the shared packing summary. Selected assignment identifies the task the operator opened. Selecting a task, pausing and resuming must never change the physical location. Read the last movement event selected by the container state, including offline ordering. Require an unambiguous Stage from the Park Staging selector. GPS alone, a free-text note or a later transfer must not carry an old highlight forward. Preserve the packed counts and completed status.

Reapply the loader progress migration in the disposable preview. Record two different Stages and then a GPS-only move. Confirm that only the matching stop is highlighted and the final scan shows no stale marker.

## Interim Workshop loading permission for the 2026 show

After the loader progress and catalog migrations, apply Setup/Database/423_takedown_scan_pick.sql. Check for a unique active Mark Hayon account mapped to an active person with existing movement permission. A missing or ambiguous mapping raises a warning and creates no grant. Verify as the deployment owner before field use.

```sql
SELECT s.season_year, p.first_name, p.last_name, g.enabled, c.can_move_setup_assets
FROM ops.takedown_scan_picker g JOIN ops.setup_session s USING(setup_session_id)
JOIN ref.person p ON p.person_id=g.person_id AND p.active_flag AND p.directus_user_id=g.account_id
JOIN public.directus_users u ON u.id=g.account_id AND u.status='active'
CROSS JOIN LATERAL ref.setup_browser_capabilities(u.email) c
WHERE s.season_year=2026;
```

Expect one row for Mark with both flags true. The grant follows the account and person for this season. To retire the shortcut, set enabled=false for that pair and session. Reapplying the migration preserves revocation. Managers retain their existing authority. No scheduling or Manager access is granted.

Use Pick List → Takedown → Workshop → Start Scanning. With the scanner online, scan an unscheduled container or kit recorded as returned with a linked Stage. Cancel writes nothing. Scan again and tap Add & Pick for the destination. Check for one In transit row and one movement. The heading separates Scheduled Demand, Manual Override and Material Handler Override. Mark's row shows his name. A later manager revision counts as Manual Override. Manager testing alone cannot verify Mark's grant.

Training, manual entry, offline scans, special holds, prior overrides, packing checks, Sunday and uncertain location require the normal workflow or review. Never add the same unit twice. Check rejected users, conflicting changes and repeat scans. The server rechecks authorization and demand during confirmation and uses the existing movement and audit history in the same transaction.

For a disposable check, keep the required Manager preview login and pass Setup/Acceptance/423_workshop_scan_pick_preview.sql in ValidationPaths. It checks the actual mapped movement actor and grant in a read-only transaction and reports an eligible Workshop label if available. A confirmed scan from the Manager browser counts as Manual Override. Only the designated account produces Material Handler Override. Never infer eligibility from the assigned Home alone.

While scanning, verify all three source totals remain visible. Cancel must leave Containers picked unchanged. Add & Pick must increase the current In transit count once without stopping the scanner. Check the destination and source on the row.

Use the status counts to filter Takedown on the Pick List. During scanning, View in transit and Show all leave the scanner running. In transit follows Workshop picks. In All material, Verify location starts collapsed and remains on the printed list. Verify location reflects uncertain current movement evidence. A destination or an old note alone cannot authorize a Workshop pick.

## Confirm an old Setup location at the Workshop

For the 2026 show only, a manager or enabled Workshop scan picker with movement access can confirm a scheduled Verify location unit when physically loading it. Require an online Workshop scan, a pre-December 24 Setup observation, exactly one scheduled Stage, no later movement evidence, no Takedown activity, no protected hold and no override. Review the destination before tapping Confirm Workshop & Pick. Cancel leaves the unit unchanged. Physical confirmation is the new evidence. No return to the assigned rack is inferred.

The seven-argument scan command rechecks the Stage and locked state. The ordinary #88 pick disallows these old movement states, so this narrow path writes one audited PICKED event with WORKSHOP as its source and updates the same current-state row atomically. It creates no override or synthetic return. The six-argument path retains Add & Pick. Verify the scheduled source remains unchanged and a repeat scan reports Already in transit. For an ineligible record, ask the manager to verify the physical location.

## Park staging without a scheduled task

Record Location → Takedown accepts a physical Stage independently of scheduling. Selecting a Stage alone saves nothing. Scan the container or kit, review the label and chosen Stage together, then confirm. If the Stage is selected first, the panel prompts for a scan. The same location-only writer handles both entry orders.

Check Packing shows the last recorded Stage in the heading, with the scheduled task separately identified. Test Food Collection followed by an unscheduled Triangle observation with GPS off. Verify saved scans survive, the physical heading follows the move, and the work assignment is unchanged. Confirm the pickup Stage explicitly when the assigned and recorded Stages differ. Packing authorization and release controls remain in force.

## Change mode without stopping the handheld scanner

Use Change Mode while the scanner is running. Cancel keeps the current job. Finish or clear a pending location before changing jobs. The preselection dropdown remains available when the scanner is off. Mode selection never submits a movement.

After a confirmed physical park scan, tap Pack this unit, Move to another Stage, or scan the next unit. To move during Pack, pause and tap Move to another Stage. Confirm the new Stage before resuming. These actions reuse the same physical label only for park moves and Pack. They do not carry the label into Trailer Loading or Workshop Receiving. Manual entry, offline queues and training do not grant access to these shortcuts.

Disposable test route for C002: Food Collection → Triangle → Welcome Area → Food Collection. Check the recorded Stage at each stop, retain display scans, finish packing and release. Close Pack, change to Trailer Loading and check that nothing loads before a new physical scan. Keep the existing hold and verification workflow for incomplete units.

## Phase 3 · Reusable task materials (#504)

The Material control is independent of Equipment and the Setup task namespace.
In the selected show season, the existing included Setup links supply automatic
defaults: kits to CORDS, other Containers to PANELS. Show the actual identities
and descriptions, not just the category. An explicit list (including an empty
list) replaces the defaults for a reusable Takedown task; selecting Automatic
restores the rules. A missing active Display destination remains a visible
PANELS hold even when its material list is customized. Do not infer physical
contents from the list.

Use one effective requirement view for Board, Perform Work, Workshop picks,
manual scan destination choices and Pack. Keep one physical unit per pick and
all task/Stage reasons. Preserve Setup links as evidence for Stage coverage,
including links not assigned to any Takedown task and shared links. A non-kit
with no active Display manifest is a review gap, not verified packing.

**Annual protection:** preserve existing scheduled material sets on installation,
without editing task, schedule, movement or packing records. Catalog edits do
not silently alter issued work. Scheduling takes a snapshot; rescheduling
refreshes it only if neither task reports nor checks/Takedown movements exist
for the earlier or proposed units. Otherwise keep the issued set and show the
difference in the catalog/schedule. Previously recorded physical checks and
pickup releases stay visible independent of demand. Managers may review the
catalog at any time; corrections affecting physical evidence require separate
governed reconciliation. Explicit no-material tasks can complete on labor
evidence unless a missing Display destination remains. Automatic CORDS/PANELS
with no linked units remain held for review.

Review Magic Igloo (26-Magic Igloo-MI) on the selected 2026 season: existing
tasks 91, 27, 92 and 115, Setup tasks 36–38, order and 115 → 92 prerequisite.
C202 is a dedicated trailer, not an assumed complete pack list. No automatic
C202 assignment, new kit inventory, or verification of Igloo pieces is implied.
The Manager must select actual required units using the current data; review
unassigned and missing links before changing the catalog. Do not write test
events into Production. Use the existing disposable browser runner and
migration validation before authorizing any release.

### Operator decision · December 30 — reverse the Setup shared-trailer groups

Greg authorizes C034 Arch Trailer and C131 Antenna Trailer to be packed
using the same Stage groups used to unload them in Setup. The controlled
Setup Mixed-Stage Container Unload Contract (2026-09-09) identifies both;
the Setup #206 material authority checkpoint confirms C131 identity. This is a narrow exception to the October 19
scan-each rule, not a blanket relaxation for ordinary Containers. Reuse Setup's
active Display-to-Container and LOR Scene Stage grouping: one unambiguous
Stage per Display. A group can be checked only after its complete listed
membership is physically on the scanned trailer. Show group counts, expandable
names, selected groups, and remaining groups; confirm one or several groups
in one action. Individual scans remain available for partial groups, unreadable
or ambiguous membership, wrong-item reconciliation and other exceptions.
Ambiguous/unassigned Displays never contribute to a bulk confirmation.

Use an explicit, reusable Container policy opt-in, initially C034 and C131; no
assumed eligibility from a name, mixed Stage membership or a task category.
C202 has no approved inventory and is not opted in. A future dedicated
trailer with several groups within one Stage needs verified group
membership before enabling its packing list. The current Setup UI lists
groups by Stage key; do not infer that it enforces the documented physical
access order. Reverse physical loading order for C034 is planning guidance,
not a new automatic dispatch rule. Respect the existing Who House return
and trailer reconfiguration prerequisite.

Require an assigned Captain or Manager, the open scheduled assignment and
current packing revision. Validate the exact displayed group membership
against the canonical manifest at commit. Do not bulk clear an existing
wrong-placement or removal hold; resolve those via existing individual scans.
Record each confirmed group as an auditable GROUP_CONFIRM event with the
whole set of actual Display IDs and explicit actor/time; do not synthesize
individual SCAN events. The same shared check accumulates confirmed IDs
from groups and individual scans, so previous partial work, exceptions,
pickup release, transport and receipt remain distinct. Stale, duplicate
or conflicting groups fail without changes. No group confirmation itself
records a movement, ends a check, dispatches a trailer or proves storage.

Test both C034 and C131 with two groups, partial pack across assigned Stages,
selective and remaining group confirmation, a previously individually scanned
member, duplicate/stale membership and revision, holds, ambiguous membership,
non-opted-in Container, unauthorized actor, final check and pickup release.
Preserve existing Setup unload behavior and individual scan paths.


### Phase 3 scheduling and technician reporting · operator correction

Successful Scheduling Board drag/drop, reschedule, unschedule and shift
reorder must repaint immediately from committed server state, preserving
filters, board scroll and tablet pane without a browser reload. Request
a fresh authoritative board in the successful planning command response;
if that read fails after commit, distinguish saved work from failed refresh,
and use an uncached refresh without replaying the command.

Expose Crew work and Technician work as visible queue choices, plus a
Technician AM/PM row even on a day with no technician assignments. Do not
assign technician tasks to volunteer crews. Scheduling technician work is
optional; the progress summary must not imply that all network removals
require an assignment.

Greg clarified that network cables can be removed without scheduled work.
Perform Work > Takedown Work > Technicians must show active reusable NETWORK
tasks with no scheduled annual assignment, including partial reports and
completed work on request. Record actual date, people, elapsed minutes,
progress, notes and authenticated operator in the existing annual work
report history. Preserve a task snapshot and optimistic report/catalog
revision; do not invent a planned date, shift, Captain or material
movement. Scheduled network reports use the existing assignment path.
Other unscheduled task types (including controller packing pending its
separate design) remain governed by existing rules. Keep direct writes
through the existing authenticated execution-actor boundary; no new
specialist identity or permission is inferred from a name. Board and
Perform Work show cumulative network progress whether scheduled or not.

Phase 3 operator preview finding: label the existing Setup board **Setup
Scheduling Board**, not Plan / Schedule. Leave the schedule route and annual
Setup behavior intact. Retain Takedown Scheduling Board as its separate tab.


### December 30 disposable operator review · corrections for #505

The browser review confirmed immediate drag/drop repaint. It exposed a real
catalog HTTP 500: mixed numeric and null Stage keys fail Flask's sorted JSON
serialization. Serialize Stage keys consistently and retain Stage-less Setup
evidence under a visible "Setup records without a Stage" review, rather than
silently dropping it. The reusable preview runner must GET both Takedown
work and the Manager catalog against the migrated Production clone before READY.

Perform Work > Takedown Work has three visible choices: Scheduled work,
Technician Work (including the remaining unscheduled network tasks), and
Shared trailer loading · Stage groups. Display both approved trailer identities
and their actual Stage groups before scheduling/scan; use a linked scheduled
packing task, scan the trailer and confirm only physically loaded groups.
If no linked work exists, Managers can review materials of a scheduled
PANELS task for a matching Stage; do not infer which task owns the trailer.
Individual non-group scanning is unchanged.

Distinguish "Needs material review" (missing assigned material/manifest)
from "Packing hold" (physical mismatch, exception or invalidated check).
For Managers provide Review materials directly on affected scheduled work.
Show Setup evidence, current catalog and issued units; the Manager may
explicitly select none only when no material is required. Save reusable
materials and optionally apply them to the unstarted issued task atomically.
Preserve assignment dates, Captain, crew, order and instructions. Check both
catalog and plan revisions; reject the entire change when work reports,
checks or Takedown movement evidence affect either material set. Managers
can save reusable changes separately; existing physical evidence requires
governed reconciliation. Missing Display destinations and non-kit units
without a manifest still require correction in authoritative inventory and
must not be declared packed merely to clear a warning. No assumed Igloo or
controller inventory is created.


### December 30 operator correction · inherit Setup material truth

Greg confirmed Technician Work is reportable and the Setup Scheduling Board
rename passes. Remaining operator blockers: material controls did not enable
actual Takedown work and reusable task details failed to open. The attached
operator screenshots were unavailable in the review environment; do not claim
visual acceptance until a protected disposable review succeeds.

**Data ownership is not changing.** Directus Display/Container forms maintain
`ref.display.container_id` and the canonical identities, one relationship
regardless of which form is used. LOR controls programming membership and
Stage/Scene placement; reconciliation and future LOR imports must preserve
stable Display identity and must never change its Container assignment (see the
protected-field policy in LOR2DB/02_Reconciliation/reconciliation/LOR_Display_Reconciliation_SQL_Design.md).
The post-Takedown #230 maintenance and LOR reconciliation review must demonstrate
before/after preservation of existing Display IDs and Container IDs for renames,
UUID changes and unchanged imports.
Display, Container and Location Manager maintenance UI remains deferred until
after Takedown, as agreed; the working Directus forms remain the maintenance
authority. Takedown reads these existing relationships and records physical
packing/movement evidence, not permanent inventory changes. Do not require
the operator to recreate any Display/Container links in Takedown.

The Phase 2 material query followed explicit task Display links or a single
LOR Scene only when no explicit links existed. It omitted Stage-level group
membership and Setup Extra Material expected-source Containers. Correct the
projection to mirror the accepted Setup material resolver: honor the
requires-display-material flag; retain explicit task links in addition to
exact real Scene membership or Stage-level LOR groups; use only active
Displays and existing support/Kit and active extra-material source links.
Use the same Display-to-Stage projection for shared packing stops. Preserve
ordinary Setup behavior and physical Home identity.

At the initial Phase 3 snapshot, unstarted scheduled work inherits the
corrected automatic material set with no change to schedule, Captain or
instructions. Existing labor or physical packing/movement evidence on either
old or corrected set protects the earlier issued set; display its difference
for governed reconciliation. The migration is idempotent and does not replace
an already issued Phase 3 snapshot. The reusable Material control changes only
which existing units a Takedown task handles when a Manager deliberately
customizes it; it is not a replacement for inventory assignment or Setup
maintenance. The default is inherited Setup truth.

The focused Material dialog must open independently of task equipment and
prerequisites. A failing optional editor must not make task details
inaccessible, nor erase saved values. Show an actionable failure and preserve
the affected field. Test a Stage-only no-Scene task, a real child Scene plus an
explicit link, no-material task, assigned extra source, unstarted snapshot
repair, protected evidence, and opening task/material details without the
hidden Setup resource panel. Existing technician reporting is a regression
gate; acceptance still requires the actual Production-copy operator review.

### Disposable laptop review · preserve the working Setup catalog layout

Greg reported that the reusable Takedown catalog did not fit the laptop screen;
resetting browser zoom did not help. The existing Setup catalog fits and remains
unchanged. Reproduced in the actual Production HTML with a synthetic Stage of
40 inherited units and long inventory labels: the old Takedown task row was
44,006 CSS pixels wide at a 1,440-pixel viewport. Takedown had incorrectly put
all material descriptions in the shared, non-wrapping action cell, which the
working Setup five-column template reserves for buttons.

Use the existing Setup catalog row structure: order, task, prerequisite,
Material and action buttons. Display a bounded summary in the Material column;
expand for the full list or use the existing Material dialog. Allow wrapping
and a narrow-screen single content column, keep Open and Material inside the
Stage, and contain the existing task/dialog body and Save/Cancel footer within
the viewport. No change to Setup markup, master-data ownership, material
projection, command semantics, database migrations or production records.

Regression uses the real Production page with a synthetic large Stage, long
names and notes, and the disposable dialog warning. It checks visible controls,
expanded material details and bounded scrollable Material/Open dialogs at
1440×900, 1366×768, 1024×768, 820×900 and 600×800. Reuse the existing Setup #205
CI browser job and already-installed Chromium for this check. A new disposable
Production-copy review is still required; no operator acceptance inferred from
the fixture.

### Phase 3 operator acceptance · dedicated trailers and task search

Greg supplied the existing Container Type list: `ref.container.container_type_id=8`
is Trailer. That stable reference identity, not a description or a new master
classification, distinguishes a trailer from cargo on the general return
trailer. The Lollipop Trailer C186 is approved for the same combined-storage
Stage-group packing as C034 and C131. Existing active Displays and their unique
LOR Stages determine group membership. C202 Magic Igloo inventory and C206 Red
Controllers Trailer controller storage destinations remain unverified. Do not
infer or write permanent assignments; Directus remains the master authority.

Record Location → Trailer Loading opens the packing workflow directly after
scanning the dedicated Trailer label. An authorized movement operator may
confirm exact Stage groups or individual Displays and finish the shared check
without a fictitious schedule or general-trailer load. A scheduled assigned
Captain/Manager may also use the existing Perform Work Pack path; release still
requires the existing authorized Captain/Manager action. No group observation or
end-check is a transfer, and no dedicated trailer can be placed on the ordinary
return trailer by this command. This supersedes the earlier requirement for an
open scheduled assignment for *every* group observation; scheduled Pack and
release retain their existing authorization. Numeric task searches, including
`40` and `Task 40`, match the actual reusable task identity and hide unrelated
Stage-less references during the search.

Disposable operator review of accepted application
`9d2357505e5fbe0930acad276e3bbe00a1a0018f`: Task 40 and Material opened;
C240 Matrix signs correctly linked; C055 and C071 linked to Task 39; eight new
HW floodlights genuinely lack a permanent Container. C034 showed 121 Displays
and six groups; C131 showed seven Displays and three groups and completed
packing verification (Captain release pending); C186 showed 19 Displays in two
groups, 16 Candyland and three Santa's Workshop. Operator acceptance for these
screens is PASS. The Mega Cube cord kit, Igloo inventory, controller destinations
and existing non-Display packing inventory gaps remain separate follow-up.

Release uses the existing #37 and #122 governed deployment process and the
exact accepted application, with separately reviewed PR505 release tooling.
No test events are promoted. The three migrations commit together; frozen
existing business data must remain identical except for the new columns, whose
expected initial values are checked, and the new tables, whose initial seed
rows are validated exactly. Retain the snapshot, hash, maintenance journal,
ONLINE proof and protected live read-only browser check.

### January 1 field defect · Print Schedule and Captain task cover sheets

Greg's Production screenshots on V0.3.147 show a populated Takedown
Scheduling Board filtered to Rick Hoffmann, followed by a one-page print
preview containing only Rolling Work Days/footer. The existing global print
styles target Setup's schedule view, not the Takedown board. The expanded
Perform Work > Takedown Work assignment also lacks Setup's Print Task action.

Use the established #205 schedulable report and #175 Task Cover Sheet print
isolation (body-level print-only sheets, cleanup on afterprint); do not
print or resize the live scrollable board. Print Schedule produces a compact
letter-size report from the exact rendered day/task selection, grouped by
day, Captain/technicians and AM/PM in saved shift order. Honor the current
Stage/search filters and Empty days setting; show an actionable no-matches
message rather than a blank page. Include task IDs, scopes, issued task
instructions, prerequisites, equipment, issued materials, status and crew.
Task Print Task belongs in each expanded Takedown Perform Work assignment,
as in Setup. Render a portrait Takedown Task Cover Sheet with the selected
show identity, issued dates/shift, Captain or technician, task ID, crew,
estimated duration, instructions, requirements and equipment; include issued
material identities and packing status/holds, existing work reports and
space for field notes. Unscheduled network tasks are explicitly marked as
unscheduled. The report must not claim unavailable material or a physical
packing release. Printing does not change the assignment, complete work,
record movement, or query a different season. It is available to readers and
does not change any Setup print code or database state.

Regression: run real Production HTML/CSS against read-only synthetic
assignments in the existing Takedown #205 browser fixture. Generate actual
Chromium PDFs and extract their text (Poppler): filtered Rick schedule
contains both dates including off-screen work, excludes another Captain,
uses issued rather than updated catalog instructions; unfiltered schedule
spans pages and retains the final task. No-match print is blocked. The
individual task cover sheet contains its assigned material, instructions,
Captain, date, shift, crew, estimated duration and notes; it excludes other
assignments. The unscheduled network cover sheet is explicit. Verify
afterprint cleanup restores the screen and no write requests occur.
Release candidate V0.3.148-takedown-printing is source-only. Reuse the
existing disposable preview on port 8898 and the governed source-only
Setup deployment mechanism after browser/operator acceptance; no migration,
database maintenance window, report mail or Production data changes.

## January 1 emergency: missing Workshop pick offer

The captain's print correction and Workshop override are released together to avoid two service interruptions. The `CONT:144` field report exposed the earlier HID-only and returned/linked-only restrictions. The online Workshop scanner now offers Add & Pick for a valid off-list Container or Kit to the authorized 2026 material handler or manager, including a typed permanent identity. The destination is selected from issued scheduled stops or existing Stage links; if neither exists, choose the actual Stage from the catalog. No schedule or permanent Display/Container relationship is created. The server must return an explicit reason instead of silently rejecting an eligible scan.

The new `ops.takedown_workshop_pick` command requires physical confirmation and records exactly one audited PICKED event with the true capture method and WORKSHOP source. It atomically adds only the seasonal transport demand if necessary and updates current movement evidence, even when the prior Setup observation is stale or absent. Existing scheduled single-stop and active manual demand is preserved. Multiple scheduled stops retain later requests; choosing the next stop is a seasonal override. Manager-cancelled demand, protected display/power Holds, existing Takedown packing/movement or conflicting recent evidence and unauthorized accounts remain blocked with an actionable reason. No offline or training override; no broad role or direct table permission granted. The prior migration and commands are retained for rollback.

Disposable acceptance: apply `Setup/Database/423_takedown_workshop_loading.sql` with `Setup/Acceptance/423_workshop_loading_preview.sql` to verify the actual Mark account and read the decision for CONT:144. In the browser scan an eligible off-list unit, cancel, rescan, choose Stage and Add & Pick; verify one In transit row with the correct source, then repeat scan. Test typed identity as well as HID. This must not affect Setup or release a protected hold. Use PR505 maintenance/freeze/snapshot/validation safeguards for the new function-only migration.

### January 1 PR506 release failure and ACL correction

The governed release stopped at `Workshop function validation failed` before
transaction commit. The new function was absent after rollback. Recovery
verified the frozen baseline and returned the original V0.3.147 service ONLINE
at 14:55:37 UTC; all seven writer services healthy, PostgreSQL writable.
Retain report `PR506-504-20270101T144651Z` and its validated snapshot. The
original application and physical records remain authoritative; do not restore
or reapply the unsuccessful release.

The live `\\ddp` result confirms `msbadmin | ops | function |
directus_app=X/msbadmin`; the disposable browser restore uses `--no-acl`,
so the earlier clone acceptance did not reproduce this default privilege.
The fix revokes EXECUTE from PUBLIC and directus_app **only on the new
Workshop SECURITY DEFINER function**, retaining its fieldwiring_app grant
and all existing database ACLs and default privileges. Do not loosen the
release gate. The existing isolated PostgreSQL test now recreates the exact
Production default privilege, demonstrates the old migration fails the actual
release predicate, and proves the corrected migration passes while preserving
an existing function grant and the default ACL. It also retests Mark's off-list
and manual/HID workflow, protected holds, duplicate rejection, and unchanged
Display/Container master assignments. The already accepted UI/function body
and V0.3.149 identity are unchanged; pin the corrected candidate separately.

For the corrected current-Production browser clone, run the existing preview
with `Setup/Database/validation/423_workshop_acl_preview_fixture.sql` first
and the actual Workshop migration second, then the existing
`Setup/Acceptance/423_workshop_loading_preview.sql` validation. The fixture
is explicitly guarded to the disposable preview database and recreates the
observed default function ACL because the standard restore strips it.
Validation checks function definition/owner/search path/exact grants and
Mark's real account before the preview opens. Never include the fixture in
the Production migration manifest.


### 2027-01-01 emergency Workshop loading

PR506 stopped without committing at the inherited Directus function ACL gate; Production returned to V0.3.147 ONLINE. The real disposable clone subsequently proved that the original #017 calendar-year trigger rejected an actual January 2027 movement for the 2026 show. Preserve the recorded local timestamp and the existing season identity (ops.setup_session references ref.season). Greg confirmed ref.season is the authoritative operational calendar: 2025 ended 2026-01-16 and is inactive; 2026 began 2026-01-16, has no end date, and is active. For following-calendar-year Takedown use that active season's start/end dates (null end = still open), and retain the existing Takedown following-year scope. Do not use an individual Container/task schedule or hard-coded January date. Recognize only existing Takedown movement types/markers, retain the ordinary Setup year guard, and do not write any new season/calendar records. The Workshop offer resolves Food Collection by the existing Stage identity, retaining scheduled and existing override destinations. Mark retains his limited Workshop scan-picker grant; no Manager promotion.

### January 1 · Integral Display labels at return transport and Workshop

C215 / DISP:668 is one physical object, with only the Container label. Apply the existing Setup #88 integral identity classification (Standalone Display, or Display Pallet with exactly one active Display) generically, with precisely one active assigned Display in either case. One physical Container scan at Trailer Loading verifies the integral Display and records the observed load in one transaction. A second Display barcode is not required. At Workshop Receiving the same Container label independently records actual arrival and displays Home, even when a prior load scan was missed; the receipt names the integral Display rather than creating a fictitious trailer-load or Captain-release event. The ordinary missed-packing manager-exception policy remains unchanged for removable cargo. Conflicting observations, open issues, stale revisions and ambiguous assignments cannot use this shortcut. Dedicated trailers, kits and multi-Display manifests retain their existing verification. No change to assignments, labels, schema or historical evidence.

Santa's Station reconciliation (C093 example): a movement-authorized handler may confirm the actual Workshop arrival of a unit whose earlier release and packing observations are absent. A known unresolved issue, prior observed cargo, contradictory placement or active hold still requires manager review. Record the receipt as an explicit missing-packing exception, not a release or inferred load. For units already physically in storage, show assigned Home, offer an explicit physically-at-Home confirmation or a dropdown of actual active rack/storage locations, and save the observed location using the existing movement command. No rack barcode is required. No fabricated contents or retroactive movement, and no master Home edit through Setup. Report a mismatch for permanent reassignment through the authoritative Directus maintenance process if needed; that separate process does not block the physical receipt.

Storage dropdown correction: query the live canonical ref.storage_location location_code and is_active columns for every missed-receipt reconciliation, sorted by code and including empty/unassigned slots. Validate the selected code against the same active catalog on POST. The reviewed read-only two-column grant is the only database prerequisite; no table-wide SELECT, write access, permanent Home modification or master data copy.

For the tablet, group active location codes by their canonical physical rack prefix (e.g. RC02) and a separate zone group. Preselect the assigned Home's rack when available, never the actual shelf/slot. Require deliberate selection of the actual full code or the separate physically-at-Home confirmation. Changing the rack clears the selected slot.

### January 1 · Record Location show-season selection

Record Location previously defaulted to the Chicago calendar year when a bookmark or direct QR route did not include a season. That is not a valid Takedown season rule. Resolve the current show from the existing read-only Setup seasons endpoint (ref.season + ops.setup_session); prefer an explicitly requested, eligible Setup Session or the single active eligible show. An unavailable explicit season (e.g. 2027 on January 1 during the active 2026 show) selects the actual active show and updates the page URL and visible season. Historic/complete sessions are not selectable for active field movement. Present an explicit season dropdown before scanning and lock season while scanning, capturing, or reviewing an asset. No calendar-year guess; if no active eligible show is resolvable, require a deliberate season selection. Offline startup requires the explicit season and a previously verified season catalog; pending events keep their original season. No database calendar, schedule, material or master identity changes. Park Staging scans are direct physical observations and do not require a previous West Lot or unload scan.

### Park Staging confirmation layout (2027-01-01)

Park Staging places Record/Clear immediately beneath the location evidence, removing its fixed dock and reserved footer space. Setup retains the existing fixed dock for its contents checklist. Existing Stage selection, GPS evidence, and movement semantics are unchanged.

### 2027-01-01 — Captain-owned bulk count and inventory-review transport (#504)

* The assigned Park Captain records actual bulk quantities in Check Packing; no individual QR evidence is invented for active Displays with `label_required=false`. Groups use the canonical Container assignment and color (wood/plastic material does not define policy). Labelled items on the same Container retain their normal scan checks.
* Count observations use the existing revisioned `ops.takedown_check_event` ledger, with an explicitly authorized `BULK_COUNT` command and exact expected membership, actor, task and actual counts. A changed manifest, shortage, missing required label or existing packing hold prevents release. Reopening invalidates the prior count. Normal kits and dedicated Stage-group trailers retain existing behavior.
* C044/C045 are separate physical pallets (Food Collection North/South); C020/C021 contain unlabelled stands plus individually labelled sponsor signs. C111 and C120 have unusable/incomplete inventory; the Captain may record an actual quantity for inventory review, not falsely verify the manifest.
* Tom records physical trailer loading. For bulk inventory without Captain verification/release, Tom may pause/set aside or deliberately record an unverified physical load when the Captain cannot complete checking before transport. Loading holds display the scheduled Captain(s) and Stage(s), allowing a radio call without inventing an assignment. For bulk or missing/unusable inventory the inventory-review load records only transport, preserves any Captain count and remains unverified after Workshop arrival. A usable labelled manifest without a Captain-declared inventory exception cannot bypass its normal packing check. The Perform Work board lists such observations even if the Container was not scheduled. A normal manifest remains on the usual Verify and Load path.
* No master inventory assignments, quantities, storage locations or display label flags are changed by this release. The new view and Captain-only database function require governed deployment and disposable acceptance; field tablet and protected live validation remain required.

* Captain task print sheets include a separate writable checklist per outstanding Container: canonical bulk color counts, labelled Display names and IDs, and whole-Kit confirmation. Actual Stage group/membership scopes the labelled checklist; shared or unknown assignments remain explicit and other-Stage counts are noted. Already loaded or received units are separated and never treated as verified based on transport. The disposable preview warning prints inside the named report page instead of creating a standalone warning page. Perform Work groups previously transported units under a collapsed section with an inventory-review count, makes the automatic/selected issued material source visible, and exposes manager review for all scheduled packing tasks. Stage-wide Setup defaults remain planning evidence only; actual task membership must be reviewed by a manager. No issued material set with physical evidence is silently changed.

### 2027-01-01 — Phase 4 field reliability (#512)

The January 1 field incident, including the 30 recovered Tablet-02 observations, establishes the following urgent requirements for January 2. Keep the accepted Workshop Receiving path and its database contract unchanged.

* Inquiry is read-only and works when the park connection fails. Provide an explicitly downloaded, account- and show-season-scoped snapshot of every physical Container/Kit (including unscheduled units), its active assigned Displays, authoritative Takedown Stage links, scheduled/override stops, last recorded location and assigned Home. Use the existing effective requirements, Stage material and display-stage projections, with no new authoritative assignment. Display the intended packing Stage(s) separately from planned stops and last recorded location/Home. Multiple links are shown, not silently reduced to a guessed destination. HOLD remains HOLD. Show snapshot timestamp and offline/stale status; do not interpret it as confirmation of a movement or release. Never use cached data after explicit access denial; never queue packing or transport on the basis of a snapshot. Retain the existing detailed live Inquiry/kit inventory when reachable. A read-only local snapshot and cached Record Location shell are distinct from the durable movement queue.
* Give operators an on-device queue review/export showing pending counts, immutable client event IDs, original capture times/show seasons and rejection reason; export the original local records in JSON. No automatic rewrite, discard, resubmission under another season or clearing an unconfirmed event. Preserve chronological replay and existing server idempotency; failed event remains visible, retry uses the existing sync command. A browser network indicator is not evidence of successful API reachability.
* Camera and keyboard-wedge scans share the same physical label parsing, packing command and ordered save protection. Device input preference is local to the tablet/browser (camera or handheld), not inferred from Bluetooth pairing. Tablet-01 currently uses ER, Tablet-02 HD, other tablets and volunteer phones use camera. Hardware connection itself cannot be established by keyboard input alone. A successful barcode proves input at that moment, not permanent connection. The camera is available inside Pack, including Perform Work, when the browser supports the existing camera detection API; show an explicit unsupported/permission error rather than fake a scan. Stop camera on close, pause or when no scan is expected. Never convert typed entries to physical scans. Dedicated scanners retain their focusless wedge path.
* Container-driven physical packing must not require a scheduled assignment. This is a separate database-authority change: design and test task-independent check commands against canonical active membership, check revision, actual actor, existing placement/hold and release boundaries, bulk counts and kit checks. No fabricated scheduled task or trailer-load observation, no broad permission grants. Existing scheduled Captain authorization and transport/receipt behavior must remain intact. Until the governed command is accepted, keep the existing scheduled packing gate and label the limitation honestly.

Reference data correction RB00-A (shared floor storage) belongs to #230 after critical fixes; no location or master inventory mutations are part of this release.

### January 1 — Task-independent physical packing authority (#512, Greg confirmed)

Mark's Add & Pick authorizes delivery and creates a material override, not a scheduled packing assignment. Do not require a schedule before opening Pack on a physically identified Container; C111's correct eight active LED lights must be verifiable against the current master membership even when no assignment is scheduled. A scheduled work assignment remains a labor/ownership record, not a manifest. Use the existing scheduled path where a scheduled assignment does exist; for no scheduled assignment provide an explicitly task-independent check, never invent a task or plan revision. The read model uses the canonical active Display manifest (including unlabelled groups and current Stage links), one shared check per show-season/container, real prior scan/hold/transfer evidence, and actual pickup location. The new check command revalidates absence of a scheduled effective requirement, active season, exact check revision, actual authenticated execution actor, known label identity, and existing transfer/placement/hold gates under the shared year/container locks. If scheduling changes, reload into the scheduled flow. Authorized Production Crew can begin/check labelled contents and mark an exception, as in normal Pack. **Greg confirmed any authorized Park Captain or Manager** can verify unscheduled bulk quantities or a kit, resolve/reopen and release a valid check; scheduled Captain count authority remains unchanged. Canonical bulk quantities and group/color membership must exactly match before release; incorrect/missing/unusable inventory remains unverified. Require explicit actual pickup Stage or specific current pickup spot, not a scheduled default. Record taskless events with explicit physical-Container-Pack provenance, actor/time/revision in the existing ledger. Wrong placement correction remains transactional and only a scan at the current canonical assignment can clear an OPEN earlier wrong observation; closed/transferred prior unit requires review. No fabricated trailer, movement, schedule, master assignment, or historical scan. Dedicated trailer Group Pack, integral labels/transport and Workshop Receiving keep existing boundaries. Provide a separate governed migration, least-privilege EXECUTE and negative/disposable tests; do not apply to Production until exact candidate acceptance.

### January 1 — C111 field evidence and corrected disposable acceptance (#512)

After the Manager removed the two incorrectly assigned Santa's Station sign lights, the read-only Production diagnostic confirmed C111 has eight ACTIVE, individually labelled Displays: 653, 678, 681, 726, 736, 745, 1147 and 1148. Greg confirmed all eight have physical Display QR labels. There are zero bulk groups, zero scheduled requirements and no packing-status row for the active 2026 season. This supersedes the earlier C111 incomplete-inventory example; do not change label flags or accept a count in place of the eight required scans. The prior preview stopped before browser launch because it incorrectly required a pristine unscheduled bulk group. The migration committed in the disposable clone only; Production fingerprint and live checkout remained unchanged, report Setup_Disposable_Browser_Preview_20270102T015029.txt retained.

The corrected acceptance validates the real C111 membership and task-independent physical QR sequence under the actual application role: seven correctly scanned Displays cannot end/release; the eighth permits End Check and authorized Ready for pickup with explicit Food Collection location; verify the audited taskless events and prove no movement or schedule writes. Roll back this test to a savepoint, then simulate a mixed labelled/bulk fixture by toggling two label flags **only inside the guarded disposable clone transaction**. Verify the separate Captain count gates, stale revision rejection, exact quantity, no fabricated scans and no schedule/movement. Roll back the whole transaction before browser launch. Those two simulated flag changes are acceptance fixtures, never Production data fixes or migrations. The browser regression covers both the real eight labelled IDs and the bulk-count case; an accurate physical check must not prompt for an assignment. Existing scheduled packing, transport and receiving retain their authority. Re-run the corrected exact candidate using the existing governed preview; the original failure cannot be resumed.

## Phase 4 daily Takedown manager brief | 2026 show | GAL 2027-01-01

For #423 and #512, reuse the #205 Manager Action Center, protected preview,
People eligibility and approved roster, SMTP relay and private attempt ledger.
A single read-only report supplies both the live Manager view and the daily
email. Use Chicago dates across New Year and an independent, finite 04:00
timer with explicit start and end dates. No catch-up, automatic resend,
Setup reactivation or production activation during review.

Include yesterday's actual work, unresolved reports, today's crews, technician
work and due materials. Count actual person-hours from crew times elapsed time.
Task headcounts cannot establish unique attendance. Distinguish issued work
from catalog backlog, current completion from reported labor and pickup from
physical storage. Forecast only with dated evidence. Show shared units once.
Use the current movement pointer across the season, including unscheduled
units. Display scan age and evidence for outstanding picks, trailer loads
and outstanding returns. A Workshop receipt closes the return even without a rack code.
Count current receipts as information. Keep unverified inventory visible after receipt.
Separate overall task progress from work scheduled today and reports for yesterday.
Never correct history or infer a missed scan from elapsed time.

Use the governed Setup deployment and existing seasonal manager service
pattern. Review the protected preview, authorized roster and bounded dates
before separately approving activation. Verify the timer, recipient receipts
and inbox delivery. Disable only the Takedown timer to suspend future sends.

### Workshop picks needing location confirmation | #516

Explain what to do below the heading in both manager views. A pick with
no later movement establishes only the last scan. Use the #512 Inquiry
projection for intended packing Stages and separate planned stops, including
overrides, even when no delivery is due today. Preserve holds and shared
destinations. Never derive a Stage from Home, GPS or the description. If no
destination is known, ask a manager before moving. Scan at the actual park
location using Record Location in Takedown mode. No new movement command.

### Named crews and reusable Setup assignments | #516

Use the unfiltered day board's first-seen captain order across both shifts.
Show the assigned first name and surname initial alongside the crew letter.
Number technicians separately by issued specialist per day. Preserve TBD.
The 2026 network specialist Rich is Rich N. Keep historical labor associated
with its reported captain even after a schedule change.

When Inquiry has no packing Stage, show the active reusable Setup task's
container support links as Setup references, including tasks outside this
annual plan. Show all such links. Never override issued stops, create demand,
bypass a hold or use the last recorded location as a destination.

### Phase 4 correction · destination at the point of scan

In Takedown Park Staging, display the scoped Inquiry reference on the first
Container or Kit scan, including when offline. Preserve the destination after
saving until the next scan, clear, stop or mode change. Show the reference
timestamp. Use the first planned stop for a directed route and keep the other
stops visible. Show unresolved shared routes, holds and missing data explicitly.
Never choose the observed Stage from the plan, record a delivery automatically,
or make location capture wait for a destination lookup. Preserve #512 queue,
GPS, confirmation, packing and receipt behavior.
