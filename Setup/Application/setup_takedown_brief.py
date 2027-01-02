"""GAL 2027-01-01 #512. Read-only 2026 Takedown brief for managers and mail."""
from contextlib import nullcontext
from datetime import date, timedelta
from html import escape
from math import ceil
from zoneinfo import ZoneInfo

CHICAGO = ZoneInfo("America/Chicago")
YEAR = 2026
LINKS = {
    "Manager Action Center": "https://my.sheboyganlights.org/setup/?view=action-center&season_year=2026#takedown-brief",
    "Scheduling Board": "https://my.sheboyganlights.org/setup/?view=td-board&season_year=2026",
    "Perform Work": "https://my.sheboyganlights.org/setup/?view=perform&season_year=2026",
    "Takedown Pick List": "https://my.sheboyganlights.org/setup/pick-list/?operation=TAKEDOWN&season_year=2026",
    "Pickup List": "https://my.sheboyganlights.org/setup/container-pickups/?season_year=2026",
}
PICK = "Picked at Workshop · Confirm location"
PICK_HELP = (
    "The Workshop pick is the last scan on file. Locate each container or kit. "
    "If it’s in the park, use Record Location → Takedown to scan it where it stands, "
    "confirm the location and save. If it’s still at the Workshop or on the truck, "
    "scan it after unloading. Check with a manager before moving a shared or unassigned unit."
)
LOAD = "Trailer loads awaiting Workshop receipt"
HEADINGS = (
    "Yesterday’s work", "Missing reports", "Today’s crews", "Technicians today",
    "Staffing gaps today", "Deliveries due or overdue", PICK, LOAD,
    "Packing holds and discrepancies", "Unverified loads for inventory review",
    "Ready for pickup",
)

# Match current physical state, including unscheduled units and offline replay.
# A later movement supersedes an earlier one even if the earlier one synced last.
CURRENT = """
SELECT c.container_id, c.description, e.occurred_at, e.destination_location_note,
       split_part(e.notes,' | ',2) AS action,
       ARRAY(SELECT DISTINCT s.stage_name
             FROM ref.setup_task_container_support k
             JOIN ref.setup_task t ON t.setup_task_id=k.setup_task_id AND t.active_flag
             JOIN ref.stage s ON s.stage_id=t.stage_id
             WHERE k.container_id=e.container_id ORDER BY s.stage_name) AS setup_stages
FROM ops.setup_container_state cs
JOIN ops.setup_movement_event e ON e.setup_movement_event_id=cs.last_movement_event_id
 AND e.container_id=cs.container_id AND e.setup_session_id=cs.setup_session_id
JOIN ref.container c ON c.container_id=cs.container_id
WHERE cs.setup_session_id=%s AND split_part(e.notes,' | ',1)='TAKEDOWN'
ORDER BY e.occurred_at,c.container_id
"""


def read_brief(dsn, now):
    """Reuse the board, dispatch and pickup rules in one consistent snapshot."""
    from psycopg2.extras import RealDictCursor
    from setup_scheduling_board_repository import SetupSchedulingBoardRepository
    from setup_movement_repository import SetupMovementRepository

    repo = SetupSchedulingBoardRepository(dsn)
    movements = SetupMovementRepository(dsn)
    with repo.connect() as conn:
        conn.set_session(readonly=True, isolation_level="REPEATABLE READ")
        # These private instances borrow the connection until the outer context closes.
        repo.connect = movements.connect = lambda: nullcontext(conn)
        board = repo.takedown_board(YEAR)
        session = board["session"]
        if not session or session["session_status"] in ("COMPLETE", "HISTORICAL_VERIFICATION"):
            raise ValueError("No open 2026 Takedown session")
        materials = repo.takedown_materials(YEAR, inquiry=True)
        pickups = movements.takedown_pickups(YEAR)
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(CURRENT, (session["setup_session_id"],))
            return summarize(now, board, materials, pickups, cur.fetchall())


def unit(row):
    return f"C{row['container_id']:03d} · {row['description']}"


def pick_destination(item, setup_stages=()):
    """Inquiry keeps the issued route distinct from all intended packing Stages."""
    if item.get("route") == "HOLD":
        return "HOLD · " + (item.get("route_note") or "Check with a manager before moving")
    stops = list(dict.fromkeys(s.get("stage_name") or "Stage unknown" for s in item.get("stops", [])))
    linked = list(dict.fromkeys(s["stage_name"] for s in item.get("stages", []) if s.get("stage_name")))
    parts = []
    if stops:
        if item.get("route") == "SHARED":
            parts.append("Confirm stop order · " + " / ".join(stops))
        else:
            parts.append(("Next stop · " if len(stops) > 1 or linked != stops else "Destination Stage · ") + stops[0])
            if len(stops) > 1:
                parts.append("Other stops · " + " / ".join(stops[1:]))
    # A display may add a non-delivery link, such as an Elf animation.
    # Never repeat a planned stop or turn that extra link into a second delivery.
    extra = [stage for stage in (linked or setup_stages or ()) if stage not in stops]
    if extra:
        if stops:
            prefix = "Inquiry only · " if linked else "Setup reference only · "
        elif linked:
            prefix = "Packing Stage · " if len(extra) == 1 else "Packing Stages · "
        else:
            prefix = "Setup Stage · " if len(extra) == 1 else "Setup Stages · Confirm order · "
        parts.append(prefix + " / ".join(extra))
    return " · ".join(parts) or "Stage unassigned · Ask a manager before moving"


def reconcile(rows, now, destinations=None):
    groups = {PICK: [], LOAD: []}
    for row in rows:
        location = row["destination_location_note"]
        kind = row["action"]
        if kind == "WORKSHOP_PICK":
            group = PICK
            location = pick_destination((destinations or {}).get(row["container_id"], {}), row.get("setup_stages"))
        elif kind == "TRAILER_LOAD":
            group, location = LOAD, location or "Return trailer"
        else:
            continue
        stamp = row["occurred_at"]
        minutes = int((now.timestamp() - stamp.timestamp()) / 60)
        age = f"{minutes//60}h {minutes%60:02d}m ago" if minutes >= 0 else "Check device clock"
        groups[group].append(f"{unit(row)} · {location} · {stamp.astimezone(CHICAGO):%b %d %H:%M} · {age}")
    return groups


def forecast(today, tasks):
    # Estimate by current completions with dated final labor. Sundays are off.
    remaining = sum(not t["complete"] for t in tasks)
    if not remaining:
        return "All work complete" if tasks else "No tasks"
    dates = [date.fromisoformat(t["reports"][-1]["actual_date"]) for t in tasks
             if t["complete"] and t["reports"] and t["reports"][-1]["actual_date"] < str(today)]
    if len(set(dates)) < 2 or all(d.weekday() == 6 for d in dates):
        return ("Insufficient data to estimate a finish date. "
                "The forecast uses completed tasks from at least two different workdays before today.")
    start = min(dates)
    days = sum((start + timedelta(days=i)).weekday() != 6 for i in range((today-start).days))
    needed = ceil(remaining * days / len(dates))
    finish = today - timedelta(days=1)
    while needed:
        finish += timedelta(days=1)
        needed -= finish.weekday() != 6
    return f"{finish:%b %d, %Y} at the average task pace, excluding Sundays"


def short_name(name):
    words = (name or "").split()
    return f"{words[0]} {words[-1][0]}" if len(words) > 1 else "".join(words)


def specialist(t):
    issued = t["task_snapshot"] if t["scheduled"] else t
    name = (issued.get("specialist") or "").strip()
    # The 2026 network snapshot stores only the configured first name.
    if t["phase"] == "NETWORK" and name in ("", "Rich"):
        return "Rich N"
    return "" if name.lower() in ("unassigned", "tbd", "technician tbd") else name


def daily_labels(tasks):
    """Follow the full board's day order before sorting report rows by shift."""
    groups = {}
    labels = {}
    for t in tasks:
        if not t["scheduled"]:
            continue
        tech = t["staffing_class"] == "TECHNICIAN"
        role = "Technician" if tech else "Captain"
        key = specialist(t) if tech else t["captain_person_id"]
        roster = groups.setdefault((t["work_date"], role), {})
        letter = roster.setdefault(key, chr(65 + len(roster)))
        name = short_name(key if tech else t["captain_display_name"])
        labels[t["task_id"]] = f"{role} {letter} – {name or 'TBD'}"
    return labels


def reported_owner(t, report, owner, people):
    if t["staffing_class"] == "TECHNICIAN":
        return owner
    captain = report.get("captain_person_id")
    if t["scheduled"] and captain == t["captain_person_id"] and report.get("work_date") == t["work_date"]:
        return owner
    return "Captain – " + (people.get(captain) or (f"Person {captain}" if captain else "TBD"))


def summarize(now, board, materials, pickups, movements):
    now = now.astimezone(CHICAGO)
    today = now.date()
    yesterday = str(today - timedelta(days=1))
    groups = {key: [] for key in HEADINGS}
    groups.update(reconcile(movements, now, {u["container_id"]: u for u in materials["items"]}))
    tasks = [t for t in board["tasks"] if t["active"] or t["scheduled"] or t["reports"]]
    done = sum(t["complete"] for t in tasks)
    scheduled = sum(bool(t["scheduled"]) for t in tasks)
    total_minutes = day_minutes = headcounts = 0
    finished = partial = pending = 0
    labels = daily_labels(tasks)
    people = {p["person_id"]: short_name(p["display_name"]) for p in board.get("captains", [])}
    seen_units = set()
    for t in sorted(tasks, key=lambda t: (t["shift"] or "", t["captain_display_name"] or "",
                                           t.get("shift_position") or 0, t["task_id"])):
        issued = t["task_snapshot"] if t["scheduled"] else t
        name = f"{t['stage_name']} · {issued['task_name']} (#{t['task_id']})"
        tech = t["staffing_class"] == "TECHNICIAN"
        owner = labels.get(t["task_id"])
        if not owner:
            owner = "Technician – " + (short_name(specialist(t)) or "TBD") if tech else "Captain TBD"
        label = f"{t['shift']} · {owner} · {name}"
        prior = [r for r in t["reports"] if r["actual_date"] == yesterday]
        for r in t["reports"]:
            minutes = r["actual_crew"] * r["minutes"]
            total_minutes += minutes
            if r["actual_date"] == yesterday:
                day_minutes += minutes
                headcounts += r["actual_crew"]
        if prior:
            last = prior[-1]
            detail = f"{last['percent_done']}%"
            if last["percent_done"] == 100:
                finished += int(t["complete"])
                pending += int(not t["complete"])
                detail += " · complete" if t["complete"] else " · awaiting release"
            else:
                partial += 1
            owners = " / ".join(dict.fromkeys(reported_owner(t, r, owner, people) for r in prior))
            groups[HEADINGS[0]].append(f"{owners} · {name} · {detail} · {sum(r['minutes']*r['actual_crew'] for r in prior)/60:.2f} person-hours")
        if t["scheduled"] and not t["complete"]:
            if t["work_date"] < str(today) and not any(
                r["work_date"] == t["work_date"] and r["shift"] == t["shift"]
                and r["captain_person_id"] == t["captain_person_id"] for r in t["reports"]
            ):
                groups[HEADINGS[1]].append(f"{t['work_date']} · {label}")
            if t["work_date"] == str(today):
                minimum = issued.get("crew")
                staff = t["planned_count"]
                detail = f"{label} · minimum {minimum or 'TBD'}"
                if not tech:
                    detail += f" · crew with captain {staff or 'TBD'}"
                groups[HEADINGS[3 if tech else 2]].append(detail)
                if (tech and not specialist(t)) or (not tech and (
                        not t["captain_person_id"] or not staff or (minimum and staff < minimum))):
                    groups[HEADINGS[4]].append(detail)
        if t["progress"] == 100 and not t["complete"] and t["packing_required"]:
            groups[HEADINGS[8]].append(f"{owner} · {name} · work reported, packing release pending")
        for u in t["units"]:
            cid = u["container_id"]
            if not cid or cid in seen_units or u["ready"]:
                continue
            seen_units.add(cid)
            issues = [str(u["issue"])] if u["issue"] else []
            if u["holds"]:
                issues.append(f"{len(u['holds'])} hold(s)")
            if u["seen"] or u["issue"] or u["holds"] or u["state"] not in ("NEW", None):
                missing = [d["name"] for d in u["expected"] or [] if d["id"] not in (u["seen"] or [])]
                if missing:
                    issues.append("Not scanned — " + ", ".join(missing))
                if u["unexpected"]:
                    issues.append("Unexpected — " + ", ".join(d["name"] for d in u["unexpected"]))
            if issues:
                groups[HEADINGS[8]].append(unit(u) + " · " + " · ".join(issues))
    for u in materials["items"]:
        due = [s for s in u["stops"] if (s["delivery_date"] or s["needed_date"] or "9999") <= str(today)]
        if due and u["route"] != "IN_PLACE":
            stops = dict.fromkeys(s.get("stage_name") or "Verify stage" for s in due)
            groups[HEADINGS[5]].append(f"{unit(u)} · {u['route'].replace('_',' ').title()} · {', '.join(stops)}")
    groups[HEADINGS[9]] = [f"{unit(u)} · {u['count_evidence']}" for u in board["inventory_review"]]
    groups[HEADINGS[10]] = [f"{unit(u)} · {u['pickup_spot']}" for u in pickups if not u["loaded"]]
    # Standard Workshop receipts have no rack field. Never infer pending put-away.
    received = sum(row["action"] == "WORKSHOP_RECEIPT" for row in movements)
    daily = [t for t in tasks if t["scheduled"] and t["work_date"] == str(today)]
    day_done = sum(t["complete"] for t in daily)
    summary = [
        f"Overall Takedown · {done} of {len(tasks)} tasks complete ({100*done/len(tasks):.0f}%) · {len(tasks)-done} remaining" if tasks else "Overall Takedown · No tasks",
        f"{scheduled} scheduled · {len(tasks)-scheduled} outside the schedule · {total_minutes/60:.2f} person-hours to date",
        "Estimated finish · " + forecast(today, tasks),
        f"Today ({today}) · {day_done} of {len(daily)} scheduled tasks complete · {len(daily)-day_done} remaining"
        if daily else f"Today ({today}) · No tasks scheduled",
        f"Yesterday ({yesterday}) reports · {finished} complete · {partial} partial · {pending} awaiting release",
        f"{yesterday} · {day_minutes/60:.2f} person-hours · {headcounts} crew entries including captains (people can repeat across reports)",
        f"Workshop returns · {received} containers or kits with receipt as the latest scan",
        "Last scans show recorded movements. Verify physical location before correcting an exception.",
    ]
    return dict(subject=f"MSB Takedown · 2026 show · {today:%a %b %d, %Y}",
                as_of=f"{now:%Y-%m-%d %H:%M %Z}", summary=summary,
                sections=[dict(title=k, rows=v, help=PICK_HELP if k == PICK else "") for k,v in groups.items()], links=LINKS)


def render(report):
    """Use only escaped text and fixed application links for the HTML alternative."""
    lines = [report["subject"], report["as_of"], *report["summary"]]
    html = ['<div style="max-width:760px;margin:auto;font:16px/1.5 Arial,sans-serif;color:#17283b;background:white;padding:16px">'
            '<div style="background:#103957;color:white;padding:16px"><img width="177" alt="Making Spirits Bright" '
            'src="https://webassets.sheboyganlights.org/images/branding/msb-white-logo-600-plain.png">'
            '<h2>'+escape(lines[0])+'</h2></div>', *('<p>'+escape(x)+'</p>' for x in lines[1:])]
    for s in report["sections"]:
        heading = f"{s['title']} ({len(s['rows'])})"
        lines.extend(["", heading])
        html.append('<h3 style="background:#edf4f8;padding:8px;border-left:4px solid #12658a">'+escape(heading)+"</h3>")
        if s.get("help"):
            lines.append(s["help"])
            html.append("<p>"+escape(s["help"])+"</p>")
        lines.extend(s["rows"])
        if s["rows"]:
            html.append("<ul>"+''.join("<li>"+escape(x)+"</li>" for x in s["rows"])+"</ul>")
    for name, url in report["links"].items():
        lines.append(f"{name} — {url}")
        html.append(f'<p><a href="{escape(url)}">{escape(name)}</a></p>')
    html.append("</div>")
    return "\n".join(lines), "\n".join(html)
