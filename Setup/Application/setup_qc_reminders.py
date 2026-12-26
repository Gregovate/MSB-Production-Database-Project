"""Daily QC repair reminders; business selection only, existing SMTP transport.

#205 / #122: a claim moves a finding from the crew digest to its owner's
personal reminder. QC auditor assignment is not repair ownership. Source reads
use the existing authorized QC snapshot and People directory, never writes.
"""
from __future__ import annotations

import argparse
from datetime import date, datetime
import hashlib
from html import escape
import importlib.util
import json
import os
from pathlib import Path
import re
from zoneinfo import ZoneInfo

CENTRAL = ZoneInfo("America/Chicago")
CREW = "productioncrew@sheboyganlights.org"
SETUP = "https://my.sheboyganlights.org/setup/"
VERSION = "1.0.1"
ADDRESS = re.compile(r"[a-z0-9._%+\-]+@sheboyganlights[.]org")


def eligible_findings(snapshot):
    """Included QC areas only; signed-off and accepted findings need no repair."""
    active = {int(g['task_id']) for g in snapshot['final_gates']}
    signed = {int(s['setup_session_task_id']) for s in snapshot['signoffs']}
    return sorted((f for f in snapshot['findings']
                   if f['status'] in {'OPEN', 'CLAIMED'}
                   and not f.get('accepted_work_order_id')
                   and int(f['setup_session_task_id']) in active - signed),
                  key=lambda f: (str(f.get('stage_key') or ''),
                                 str(f.get('scene_name') or ''),
                                 int(f['qc_finding_id'])))


def plan_reminders(snapshot, people):
    """Partition once; missing owner/contact is held, never crew fallback.

    An OPEN finding retaining an owner remains personal. CLAIMED without an
    owner is inconsistent and must be reviewed, not advertised as unclaimed.
    Several People IDs sharing one address get one combined message.
    """
    directory = {int(p['person_id']): p for p in people}
    groups, held = {}, []
    for f in eligible_findings(snapshot):
        owner = f.get('claimed_by_person_id')
        if f['status'] == 'OPEN' and owner is None:
            recipient = CREW
        else:
            p = directory.get(int(owner)) if owner is not None else None
            recipient = str((p or {}).get('email') or '').strip().lower()
            if (not p or p.get('active_flag') is not True
                    or not ADDRESS.fullmatch(recipient) or recipient == CREW):
                held.append({'finding_id': int(f['qc_finding_id']),
                             'person_id': owner,
                             'reason': 'Claimant needs an active individual organizational email in People'})
                continue
        groups.setdefault(recipient, []).append(f)
    return groups, held


def description(f):
    """Use corrections and original full reports before the truncated title."""
    return (f.get('current_description') or next(
        (e.get('note') for e in f.get('events', []) if e.get('type') == 'REPORTED'),
        None) or f.get('title') or 'Description not recorded')


def render(recipient, findings, year, now):
    """Plain text plus escaped email HTML; never attach full audit histories."""
    audience = 'Unclaimed QC repairs' if recipient == CREW else 'Your claimed QC repairs'
    subject = f"MSB QC — {audience} — {now.astimezone(CENTRAL):%Y-%m-%d} ({len(findings)})"
    # Check current ownership before travel; a digest cannot coordinate live work.
    before_travel = (
        "Before heading to the park, log in to QC Repairs Needed to check what "
        "is still open and claim the repair you plan to handle. This email is "
        "a snapshot taken at 6:00 AM Central; someone may have already claimed "
        "or completed an item. Claiming it before you go helps prevent multiple "
        "people making a trip for the same repair."
        if recipient == CREW else
        "Before heading to the park, log in to QC Repairs Needed and check My "
        "Repairs to confirm your items still need attention. This email is a "
        "snapshot taken at 6:00 AM Central; an item may have been updated or "
        "completed since it was sent.")
    instructions = (
        "Open Setup → Perform Work → QC Repairs Needed. "
        + ("Choose Unclaimed and claim an existing issue before working on it. "
           if recipient == CREW else "Choose My Repairs to see your claimed issues. ")
        + "Search by the issue number or area shown below. After repairing a lighting "
        "issue, a direct-power test to confirm the affected lights illuminate is "
        "sufficient. If you need a test sequence, contact Greg or Rich Neerhof to "
        "turn it on remotely. Record what you fixed and how you checked it in "
        "Repair notes and click Mark Repaired. If it still fails, keep the issue "
        "open and add an observation. Update the existing issue; do not create "
        "another issue saying it was fixed. Marking a repair does not itself "
        "complete final area QC sign-off.")
    setup_url = SETUP + f'?view=perform&season_year={int(year)}'
    plain = [audience, f"Season {year} · {now.astimezone(CENTRAL):%b %d, %Y %I:%M %p %Z}",
             '', before_travel, '', instructions, '', 'Open Perform Work: ' + setup_url, '']
    rows = []
    for f in findings:
        area = str(f.get('stage_name') or f.get('stage_key') or 'Area not recorded')
        scene = str(f.get('scene_name') or 'Stage-level')
        ident = int(f['qc_finding_id'])
        problem = str(description(f))
        location = str(f.get('location_detail') or '')
        plain.append(f"Issue #{ident} · {area} · {scene}\n{problem}" +
                     (f"\nLocation: {location}" if location else '') + '\n')
        rows.append(f'<tr><td>#{ident}</td><td>{escape(area)}<br>{escape(scene)}</td>'
                    f'<td style="white-space:pre-wrap">{escape(problem)}' +
                    (f'<br>Location: {escape(location)}' if location else '') + '</td></tr>')
    html = ('<!doctype html><html><body style="font:16px Arial,sans-serif;color:#172033">'
            f'<h1 style="font-size:22px">{escape(audience)}</h1>'
            f'<p><strong>{escape(before_travel)}</strong></p><p>{escape(instructions)}</p>'
            f'<p><a href="{escape(setup_url, quote=True)}">Open Perform Work</a> '
            '→ QC Repairs Needed</p>'
            '<table border="1" cellpadding="8" cellspacing="0" style="border-collapse:collapse;width:100%">'
            '<thead><tr><th>Issue</th><th>Area / scene</th><th>Problem</th></tr></thead><tbody>'
            + ''.join(rows) + '</tbody></table></body></html>')
    return subject, '\n'.join(plain), html


def read_people(dsn, findings):
    """Read only relevant People IDs through the existing service identity."""
    owners = sorted({int(f['claimed_by_person_id']) for f in findings
                     if f.get('claimed_by_person_id') is not None})
    if not owners:
        return []
    import psycopg2
    from psycopg2.extras import RealDictCursor
    with psycopg2.connect(dsn) as conn:
        conn.set_session(readonly=True)
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SET LOCAL statement_timeout = '30s'")
            cur.execute('SELECT person_id,email,active_flag FROM ref.person WHERE person_id=ANY(%s)',
                        (owners,))
            return [dict(row) for row in cur.fetchall()]


def validate_config(config):
    """One explicit annual season; January belongs to the preceding season."""
    year = int(config['season_year'])
    start = date.fromisoformat(config['start_date'])
    stop = date(year + 1, 1, 1)
    if start.year != year or not 2026 <= year <= 2100:
        raise ValueError('Start date must be in the configured setup season')
    if config.get('crew_recipient') != CREW:
        raise ValueError('Production Crew audience differs from the approved address')
    reader = str(config.get('reader_email') or '').strip().lower()
    if not ADDRESS.fullmatch(reader) or reader == CREW:
        raise ValueError('An authorized individual Setup reader is required')
    return year, start, stop, reader


def load_transport(path):
    """Reuse the installed Setup sender's TLS/SMTP policy; no copied transport."""
    spec = importlib.util.spec_from_file_location('qc_existing_setup_mail', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def dispatch(groups, year, now, ledger, deliver):
    """Exclusive per-season/date/recipient attempts survive crashes and reruns.

    Existing SMTP helper retries connection preparation only. Once an attempt
    is claimed here it is never automatically resubmitted, including failures.
    Separate result files preserve the original immutable attempt record.
    """
    if not ledger.is_dir():
        raise ValueError('Protected QC receipt directory is missing')
    results = []
    for recipient, findings in sorted(groups.items()):
        if not findings:
            continue
        key = hashlib.sha256(recipient.encode('ascii')).hexdigest()[:24]
        stem = f"qc-{year}-{now.astimezone(CENTRAL):%Y-%m-%d}-{key}"
        claim = ledger / (stem + '.attempt.json')
        receipt = {'version': VERSION, 'recipient': recipient,
                   'finding_ids': [int(f['qc_finding_id']) for f in findings],
                   'at': now.isoformat(), 'status': 'ATTEMPTED_UNCONFIRMED'}
        # Render before claiming: malformed business content must not consume a send.
        subject, body, html = render(recipient, findings, year, now)
        try:
            fd = os.open(claim, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            results.append({'status': 'SKIPPED_EXISTING_ATTEMPT'})
            continue
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(receipt, stream)
            stream.flush()
            os.fsync(stream.fileno())
        # Persist the directory entry before any external submission can happen.
        directory_fd = os.open(ledger, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
        try:
            receipt['status'] = deliver(recipient, subject, body, html)
        except Exception as exc:
            receipt['status'] = ('FAILED_BEFORE_SUBMISSION'
                                 if getattr(exc, 'uncertain', True) is False
                                 else 'UNKNOWN_NO_AUTORETRY')
            receipt['error_class'] = type(exc).__name__
        with (ledger / (stem + '.result.json')).open('x', encoding='utf-8') as stream:
            os.chmod(stream.name, 0o600)
            json.dump(receipt, stream)
            stream.flush()
            os.fsync(stream.fileno())
        results.append(receipt)
    return results


def run(config, now, snapshot_reader, people_reader, ledger, deliver, *, send=False):
    """Preview shares selection/rendering with dispatch but creates no receipts."""
    year, start, stop, reader = validate_config(config)
    local = now.astimezone(CENTRAL)
    if not start <= local.date() <= stop:
        return {'status': 'OUTSIDE_SEASON', 'messages': []}
    if send and (local.hour != 6 or local.minute > 30):
        raise ValueError('Daily send window is 06:00–06:30 America/Chicago; no catch-up')
    if send and config.get('enabled') is not True:
        raise ValueError('QC reminder activation is disabled')
    snapshot = snapshot_reader(reader, year)
    findings = eligible_findings(snapshot)
    groups, held = plan_reminders(snapshot, people_reader(findings))
    if not groups:
        return {'status': 'HELD' if held else 'NO_ELIGIBLE_ITEMS', 'messages': [], 'held': held}
    if not send:
        return {'status': 'PREVIEW_ONLY', 'held': held,
                'messages': [{'to': recipient, 'finding_ids': [f['qc_finding_id'] for f in rows],
                              'subject': render(recipient, rows, year, now)[0],
                              'text': render(recipient, rows, year, now)[1],
                              'html': render(recipient, rows, year, now)[2]}
                             for recipient, rows in sorted(groups.items())]}
    results = dispatch(groups, year, now, ledger, deliver)
    failed = held or any(r['status'] not in {'SMTP_ACCEPTED_NOT_DELIVERED',
                                            'SKIPPED_EXISTING_ATTEMPT'} for r in results)
    return {'status': 'HELD' if failed else 'DISPATCH_COMPLETE',
            'results': results, 'held': held}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True)
    modes = parser.add_mutually_exclusive_group(required=True)
    modes.add_argument('--preview', action='store_true')
    modes.add_argument('--send', action='store_true')
    parser.add_argument('--transport', type=Path,
                        default=Path('/opt/msb-setup-manager-pilot/manager_mail_pilot.py'))
    parser.add_argument('--ledger', type=Path, default=Path('/var/lib/msb-setup-qc-mail'))
    args = parser.parse_args(argv)
    try:
        config = json.loads(args.config.read_text(encoding='utf-8'))
        if args.send and os.environ.get('SETUP_NOTIFICATION_SMTP_SEND_ENABLED') != '1':
            raise ValueError('SMTP activation is disabled')
        if args.send and (args.transport != Path('/opt/msb-setup-manager-pilot/manager_mail_pilot.py')
                          or args.ledger != Path('/var/lib/msb-setup-qc-mail')):
            raise ValueError('Live transport and receipt locations cannot be overridden')
        transport = load_transport(args.transport)
        dsn = transport.accepted_setup_dsn()
        from setup_qc_repository import SetupQcRepository
        repo = SetupQcRepository(dsn)
        result = run(config, datetime.now(CENTRAL), repo.snapshot,
                     lambda rows: read_people(dsn, rows), args.ledger,
                     transport.deliver, send=args.send)
        print(json.dumps(result, ensure_ascii=False))
        return 2 if result['status'] == 'HELD' else 0
    except Exception as exc:
        # Do not expose DSNs, driver diagnostics, or protected configuration.
        print(json.dumps({'status': 'HOLD', 'error_class': type(exc).__name__}))
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
