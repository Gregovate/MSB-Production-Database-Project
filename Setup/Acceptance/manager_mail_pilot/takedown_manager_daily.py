"""GAL 2027-01-01 #512. Independent finite 2026 Takedown window, #205 transport."""
import argparse
from datetime import date
import hashlib
import json
import os
from pathlib import Path

import manager_mail_pilot as mail
from setup_takedown_brief import read_brief, render

LEDGER = Path("/var/lib/msb-setup-manager-mail-pilot")


def window(now):
    local = now.astimezone(mail.CHICAGO)
    start = date.fromisoformat(os.environ["MSB_TAKEDOWN_START"])
    stop = date.fromisoformat(os.environ["MSB_TAKEDOWN_END"])
    if not (date(2026, 12, 24) <= start <= local.date() <= stop <= date(2027, 12, 31)
            and local.hour == 4 and local.minute < 30):
        raise mail.PilotStop("Outside approved Takedown window")
    if (os.environ.get("MSB_TAKEDOWN_MANAGER_SEND") != "APPROVED_2026_TAKEDOWN"
            or os.environ.get("SETUP_NOTIFICATION_SMTP_SEND_ENABLED") != "1"):
        raise mail.PilotStop("Takedown SMTP disabled")


def attempt(address, report, bodies, now):
    """Use the #205 exclusive claim convention. Never replay a prior attempt."""
    digest = hashlib.sha256(address.encode("ascii")).hexdigest()[:24]
    path = LEDGER / f"takedown-2026-{now.date()}-{digest}.json"
    receipt = dict(recipient=address, purpose="TAKEDOWN_MANAGER_DAILY",
                   at=now.isoformat(), status="ATTEMPTED_UNCONFIRMED")
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        stream.write(json.dumps(receipt) + "\n")
        stream.flush()
        os.fsync(stream.fileno())
    try:
        receipt["status"] = mail.deliver(address, report["subject"], *bodies)
    except Exception as exc:
        receipt.update(status="UNKNOWN_NO_AUTORETRY", error_class=type(exc).__name__)
        path.write_text(json.dumps(receipt)+"\n", encoding="utf-8")
        return False
    receipt["accepted_at"] = mail.chicago_now().isoformat()
    path.write_text(json.dumps(receipt)+"\n", encoding="utf-8")
    return True


def run(daily=False):
    now = mail.chicago_now()
    if daily:
        window(now)
    dsn = mail.accepted_setup_dsn()
    roster = mail.manager_directory(dsn)
    managers = [p for p in roster if p["send_eligible"]]
    if not managers:
        raise mail.PilotStop("Empty manager audience")
    mail.enforce_approved_manager_audience(managers, roster)
    report = read_brief(dsn, now)
    bodies = render(report)
    if not daily:
        print(f"Preview · {len(managers)} approved managers · no mail sent")
        print(bodies[0])
        return
    held = 0
    for person in managers:
        window(mail.chicago_now())
        if not attempt(person["email"], report, bodies, now):
            held += 1
    if held:
        raise mail.PilotStop("Existing or uncertain attempt. Inspect protected receipts.")
    print(f"SMTP accepted {len(managers)} Takedown briefs. Check inbox separately.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--daily", action="store_true")
    args = parser.parse_args()
    try:
        run(args.daily)
    except Exception as exc:
        raise SystemExit(f"HOLD {type(exc).__name__}. Inspect configuration and receipts before retry.") from None
