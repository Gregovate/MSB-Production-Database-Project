# Shared crew tablets • January 2, 2027

Review build only. People V0.2.4-crew, Setup V0.3.160-crew and People migration 007 must be reviewed together. No live change is implied by the branch.

| Tablet | Cloudflare account | Deployment |
| --- | --- | --- |
| 01–05 | tablet-01 through tablet-05 at sheboyganlights.org | Existing shared fleet, including 04 |
| 06 | tablet-06@sheboyganlights.org | Rich's former configuration. Pending reset and shared provisioning |
| 07 | Reserved for Rick H. | Deferred. Preserve current setup. Excluded from badge login |

Before resetting 06, reconcile any local offline work with server receipts. Preserve files and scanner profiles off-device. Confirm access to existing accounts and device management. Remove the former Google account from the device before using Android Settings to reset. Set up 06 with its own device identity. Check Chrome, Cloudflare identity, scanner suffix and camera permissions against a known working tablet. Never record unlock codes or personal PINs here.

## Workflow

1. A People manager opens Crew badges. Active Production Crew members qualify regardless of Captain Candidate. Include miscellaneous active candidates with existing movement permission. Missing links and denied accounts require review. A badge cannot create or promote a Directus account.
2. Issue a badge with the person present to set a six-digit personal PIN. Print selected badges together in the browser. Reprint retains the identifier. Revoke and reissue for loss or PIN replacement. The QR contains an opaque identifier, never a PIN. Printing currently targets browser sheets. Brother queue integration is pending.
3. Open /setup/operator?screen=record-location on an authorized tablet. Scan with a keyboard scanner, enter the PIN and confirm the name. Use Switch captain online before handoff. The device stays authenticated with Cloudflare. The provisional session limit is 12 hours. Reauthentication requires connectivity.
4. Keep both browser queues intact. A new operator must not submit someone else's scans. Verify event receipts before clearing storage. A zero queue by itself does not establish delivery or attribution.

## Release checks

Use a disposable database for migration and role review. Check actual People and Setup deployment versions against the pinned candidates. Review existing identity bootstrap changes separately. Check that only the trusted proxy can supply Cloudflare identity. Validate Access policy and session duration across a full shift. The application does not prolong Cloudflare login. No generic account should receive human Directus privileges.

Test two operators and a queued movement across two tabs, session expiry, revoked credentials, permissions lost, offline recovery, and shared scanner focus with a real device. Verify the original movement actor plus device against shift history. Test that personal computer access is unchanged. Confirm a printed sample scans before the batch. Keep 07 deferred. No migration or production deployment until acceptance.
