# Daily QC repair reminders

| Document control | Value |
|---|---|
| Owner | Setup #205 / #122; shared delivery Server Management #97 |
| Status | Candidate; no Production activation or email sent |
| Reviewed | 2026-12-23 |

## Agreed behavior

Greg requested a recurring report to Production Crew and then separate reminders to claimants. Send at 06:00 America/Chicago from setup through January 1 of the following calendar year, inclusive. Empty audiences receive no message. Activation uses an explicit annual start date and season year; do not silently select a new season on January 1 or send catch-up mail. For an already-started season, activation starts with the next normal morning run. Future setup seasons receive their own reviewed configuration.

- Production Crew (productioncrew@sheboyganlights.org): OPEN findings with no repair claimant.
- Each claimant: only that person's unfinished assigned findings. Read the current email and active status from ref.person. Multiple People records sharing an address produce one combined message. Missing, inactive, invalid or group addresses are held for correction, not sent to Production Crew. The existing transport accepts organizational addresses; other addresses need review rather than silent transport substitution.
- An auditor claiming an area is distinct from a person claiming its repair. Auditor assignment alone does not remove unclaimed repairs from the group report.
- Exclude repaired/awaiting-retest, verified, accepted-for-season, signed-off, and excluded/retired QC areas. An OPEN record with a retained repair claimant goes to that claimant, not the group. CLAIMED without an owner is held.
- Read fresh status every morning. The email reflects its read time; a change made after that snapshot takes effect on the next run.
- Email contains issue number, stage/scene, current full description, location when present, and the existing Perform Work link. It explains how to select QC Repairs Needed and find the issue. The link does not pretend to open an individual finding or grant access.

## Repair verification wording

After repairing a lighting issue, a direct-power test to confirm the affected lights illuminate is sufficient. If a test sequence is needed, contact Greg or Rich Neerhof to turn it on remotely. Record what was repaired and how it was checked in Repair notes, then Mark Repaired. If it still fails, keep the issue open and add an observation. Update the existing issue.

This is the reminder's repair guidance. It does not change the final area sign-off command, fabricate test evidence, or mark work complete. The older final-QC two-minute attestation is not changed by this mail-only candidate.

## Implementation and boundaries

[Business selection and rendering](../../../../../Setup/Application/setup_qc_reminders.py) consumes the existing authorized ops.setup_qc_snapshot read through SetupQcRepository. Its final_gates enumerate included QC tasks. The configured individual reader must retain Setup access; the mailing group is not impersonated as an application actor. Only relevant ref.person IDs are read. No database writes/migration or new QC grants.

The worker imports deliver and accepted_setup_dsn from the existing installed manager_mail_pilot.py compatibility sender. It does not copy SMTP, add a provider, invoke the old Manager daily send mode, reuse its recipients, or extend its opening-night cutoff. Shared transport remains owned by [Server Management](https://github.com/Gregovate/MSB-Server-Management/blob/main/docs/server/MSB_Email_System_Engineering.md).

A distinct QC receipt namespace protects each season/date/recipient once. An exclusive durable attempt is written before SMTP; immutable attempt evidence and separate outcomes survive restarts. Any existing attempt blocks automatic replay, including a crash with no outcome. One recipient's failure does not prevent other recipients. Connection retries remain solely in the existing transport. SMTP acceptance is not Inbox proof. Missing People addresses and failed/uncertain results cause a nonzero service exit for operator attention.

Preview uses the same reads, selection and rendering, but sends nothing and creates no receipts. Preview output includes recipient addresses and messages and must stay in the private deployment report. Runtime service, schedule, protected configuration, activation, monitoring and rollback belong to Server Management #97. A separate QC timer must not alter the existing Manager or Work Orders timers.

## Verification and next step

Offline regression covers audience separation, repair versus auditor ownership, held contacts, state exclusions, corrected descriptions/HTML escaping, January 1 inclusive cutoff, Central time, no catch-up, preview/no-empty-send, changed claims between days, recipient deduplication, immutable claims, uncertain outcomes and independent recipients.

No current Production report has yet been read. Runtime preflight must verify People read permissions, configured reader access, installed sender compatibility, and a real no-send preview. Review the actual group and personal audiences before enabling the timer. Preserve prior mail receipts and all unrelated services. Deployment requires the Server Management runbook and a bounded activation receipt; code tests alone do not establish delivery.

## Related documents

- [Setup engineering](README.md)
- [Email integration](../../Email_System_Integration.md)
- [Shared email authority](https://github.com/Gregovate/MSB-Server-Management/blob/main/docs/server/MSB_Email_System_Engineering.md)

## 2026-12-26 snapshot/travel clarification

Production Crew inbox delivery at 06:00 confirmed by Greg. Three people traveled to repair items from the same snapshot. Both text and HTML now lead with instructions to check live status before traveling; crew recipients must claim their intended repair first. Personal reminders direct claimants to My Repairs. Selection, recipients, receipt keys and schedule remain unchanged. Source-only update; no resend.
