"""Render only approved days. No installation, service control or SMTP."""
import argparse
from datetime import date, timedelta
from pathlib import Path


def calendar(start, end):
    if not date(2026, 12, 24) <= start <= end <= date(2027, 12, 31):
        raise ValueError("Check 2026 Takedown dates")
    template = Path(__file__).with_name("msb-takedown-manager-2026.timer.in").read_text()
    days = (start + timedelta(days=i) for i in range((end-start).days + 1))
    return template.replace("@CALENDAR@", "\n".join(
        f"OnCalendar={day} 04:00:00 America/Chicago" for day in days))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("start", type=date.fromisoformat)
    parser.add_argument("end", type=date.fromisoformat)
    args = parser.parse_args()
    print(calendar(args.start, args.end))
