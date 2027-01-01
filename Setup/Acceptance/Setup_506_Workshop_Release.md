# PR507 emergency Workshop loading and printing (#504 / #423 / #122)

Accepted application `07a1c519d65007eb0c30a9a2f1a5cfcafdfb640f`, tree
`ee3d694eb6693430f75a2860f7c5199d35b29a81`, V0.3.150-workshop-destination.
PR506 failed closed during migration and was recovered to V0.3.147 ONLINE.
The PR507 correction revokes the unintended inherited Directus grant on only
the new function, retains the existing trigger privileges, and corrects the legacy year guard using Greg's authoritative ref.season operational dates. The 2026 season is active from 2026-01-16 with no end date. The corrected offer defaults to Food Collection without requiring scheduled demand.
The wrapper retains its existing `run_setup_506_release.ps1` filename.
Before maintenance, prove the exact live default function ACL and freeze-time
ACL fingerprint; the existing disposable preview applies `423_workshop_acl_preview_fixture.sql`
first to reproduce the exact observed grant, then the actual migration and
`423_workshop_loading_preview.sql`. Do not deploy the preview-only fixture.

On 2027-01-01 Greg reported the earlier desktop test worked before the legacy cross-year guard was discovered, could not physically
test Mark's tablet scanner, and explicitly authorized the Production release
with that field check deferred. The replacement preview must execute the actual C144 pick as Mark and roll it back, and desktop confirmation must use the default Food Collection destination. The actual Chromium PDF/content and HID/manual
tests and isolated PostgreSQL command tests cover the new paths. Do not mark
physical tablet or separate operator print acceptance completed until observed.

Reuse PR505/PR503 and the Server Management #37 controller: finish disposable
preview CLEAN EXIT, run `run_setup_506_release.ps1 -ReleaseSha <merged tooling SHA>`
for read-only ONLINE preflight, and retain PASS/report. Once that passes, use
the same wrapper with `-Deploy` under the existing authorized maintenance
window. The runner validates exact live baseline, scope, actual Mark grant
and least privilege, freezes writers, validates snapshot/hash, applies the
one new SECURITY DEFINER function and the narrowly authorized replacement of the existing calendar trigger function in a transaction, verifies
all existing business rows, existing trigger definitions and existing function/relation privileges unchanged,
promotes only accepted Setup source and returns ONLINE. No seed, role change,
mail change or shared source promotion.

If STOP/HOLD, retain report/snapshot/controller state; do not retry, restore
or reopen blindly. After ONLINE verify V0.3.150 in protected browser, have
Mark refresh the tablet and verify the **next actual** Workshop pick; do not
create test Production movement records. Verify schedule and individual print.
Record actual PASS/remaining items in #504 and the deployment log.

2027-01-01: PR507 ONLINE preflight stopped before maintenance, migration or promotion. Greg's live read-only query proved the existing #017 calendar function has MD5 9328f7d7ae7ef1c16234628fa1803eda, exactly the CRLF representation of the repository body (LF 6416c8f0e732467a2a9883325a0f68b1). The release tooling accepts only these exact pre-existing hashes, still verifies the exact new installed body, and preserves owner, ACL, search path and enabled trigger gates. No change to accepted application, database migration or preview acceptance.
