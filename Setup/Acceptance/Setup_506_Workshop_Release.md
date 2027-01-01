# PR506 emergency Workshop loading and printing (#504 / #423 / #122)

Accepted application `83fea4ce715def9b9a85deffd7469391b111a4f5`, tree
`1467ca60eba3ffe2be14f7c264d1dbaf2f86d476`, V0.3.149-takedown-workshop.
On 2027-01-01 Greg reported the desktop test worked, could not physically
test Mark's tablet scanner, and explicitly authorized the Production release
with that field check deferred. The actual Chromium PDF/content and HID/manual
tests and isolated PostgreSQL command tests cover the new paths. Do not mark
physical tablet or separate operator print acceptance completed until observed.

Reuse PR505/PR503 and the Server Management #37 controller: finish disposable
preview CLEAN EXIT, run `run_setup_506_release.ps1 -ReleaseSha <merged tooling SHA>`
for read-only ONLINE preflight, and retain PASS/report. Once that passes, use
the same wrapper with `-Deploy` under the existing authorized maintenance
window. The runner validates exact live baseline, scope, actual Mark grant
and least privilege, freezes writers, validates snapshot/hash, applies the
one new SECURITY DEFINER function and exact grant in a transaction, verifies
all existing business rows and existing function/relation privileges unchanged,
promotes only accepted Setup source and returns ONLINE. No seed, role change,
mail change or shared source promotion.

If STOP/HOLD, retain report/snapshot/controller state; do not retry, restore
or reopen blindly. After ONLINE verify V0.3.149 in protected browser, have
Mark refresh the tablet and verify the **next actual** Workshop pick; do not
create test Production movement records. Verify schedule and individual print.
Record actual PASS/remaining items in #504 and the deployment log.
