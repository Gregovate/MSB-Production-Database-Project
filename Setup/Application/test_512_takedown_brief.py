"""GAL 2027-01-01 #512. No database, timer installation or real mail."""
from datetime import datetime, date, timedelta
from pathlib import Path
import json
import sys

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent / "Acceptance" / "manager_mail_pilot"))
import setup_takedown_brief as brief
import takedown_manager_daily as sender
from render_takedown_timer import calendar

NOW = datetime(2027, 1, 2, 4, 0, tzinfo=brief.CHICAGO)


def sample():
    report = dict(actual_date="2027-01-01", actual_crew=3, minutes=90, percent_done=100)
    cargo = dict(container_id=1, description="<test>", ready=False, holds=[], issue="Mismatch",
                 seen=[2], expected=[dict(id=1, name="First")], unexpected=[dict(name="Second")])
    task = dict(task_id=1, active=True, scheduled=True, captain_display_name=None,
                captain_person_id=None, staffing_class="GENERAL", shift="AM", phase="CORDS",
                task_snapshot=dict(task_name="Pack", crew=3), planned_count=None, stage_name="Test",
                work_date="2027-01-02", units=[cargo], reports=[], packing_required=True,
                complete=False, progress=0)
    tasks = [task, dict(task, task_id=2, work_date="2027-01-01", units=[]),
             dict(task, task_id=3, staffing_class="TECHNICIAN", phase="NETWORK", units=[]),
             dict(task, task_id=4, reports=[report], progress=100)]
    return brief.summarize(NOW, dict(tasks=tasks, inventory_review=[dict(cargo,count_evidence="check")]),
                           dict(stages=[],items=[dict(cargo,route="WORKSHOP",stops=[
                               dict(stage_id=1,delivery_date="2027-01-01")])]),
                           [dict(cargo, loaded=True),dict(cargo, container_id=2,loaded=False,pickup_spot="Gate")], [])


def test_material_states():
    rows = [dict(action=a, container_id=i, description="Unit", destination_location_note=n,
                 occurred_at=NOW-timedelta(hours=2)) for i,(a,n) in enumerate([
                     ("WORKSHOP_PICK",None),("PARK_STAGING","GPS"),("TRAILER_LOAD","Return trailer"),
                     ("WORKSHOP_RECEIPT","Workshop receiving"),("WORKSHOP_RECEIPT","RC01")])]
    groups = brief.reconcile(rows, NOW)
    assert [len(g) for g in groups.values()] == [1,1]
    report = brief.summarize(NOW, dict(tasks=[], inventory_review=[]),
                             dict(stages=[], items=[]), [], rows)
    text, html = brief.render(report)
    for body in (text, html):
        assert "Workshop returns · 2" in body
        assert "awaiting storage" not in body
        assert "No tasks scheduled" in body
    assert "2h 00m" in groups[brief.PICK][0]
    assert "last_movement_event_id" in brief.CURRENT


def test_work_and_packing():
    report = sample()
    parts = [s["rows"] for s in report["sections"]]
    assert list(map(len,parts)) == [1,1,2,1,2,1,0,0,2,1,1]
    assert "Rich" in parts[3][0]
    text, html = brief.render(report)
    for term in ("4.50 person-hours", "awaiting release", "Not scanned — First", "Unexpected — Second"):
        assert term in text
    assert "<test>" not in html and "&lt;test&gt;" in html


def test_forecast():
    tasks = [dict(complete=True,reports=[dict(actual_date=f"2027-01-0{i}")]) for i in (1,2)]
    # Two completions on one day or a second date today do not establish a pace.
    for history in ([tasks[0], tasks[0]], tasks):
        message = brief.forecast(date(2027,1,2), history + [dict(complete=False)])
        assert "Insufficient data to estimate a finish date" in message
        assert "two different workdays before today" in message
    assert "Jan 04" in brief.forecast(date(2027,1,3),tasks+[dict(complete=False)])


@pytest.fixture
def gated(monkeypatch,tmp_path):
    for name,value in dict(MSB_TAKEDOWN_START="2027-01-02",MSB_TAKEDOWN_END="2027-01-10",
                           MSB_TAKEDOWN_MANAGER_SEND="APPROVED_2026_TAKEDOWN",
                           SETUP_NOTIFICATION_SMTP_SEND_ENABLED="1",
                           MSB_SETUP_MANAGER_PILOT_APPROVED_ROSTER="test@sheboyganlights.org").items():
        monkeypatch.setenv(name,value)
    monkeypatch.setattr(sender,"LEDGER",tmp_path)
    monkeypatch.setattr(sender.mail,"accepted_setup_dsn",lambda:"fixture")
    monkeypatch.setattr(sender.mail,"chicago_now",lambda:NOW)
    monkeypatch.setattr(sender.mail,"manager_directory",lambda d:[dict(email="test@sheboyganlights.org",send_eligible=True)])
    monkeypatch.setattr(sender,"read_brief",lambda d,n:sample())
    calls = []
    monkeypatch.setattr(sender.mail,"deliver",lambda *args:calls.append(args) or "SMTP_ACCEPTED_NOT_DELIVERED")
    return calls


def test_preview_then_once(gated,tmp_path):
    sender.run()
    assert not gated and not list(tmp_path.iterdir())
    sender.run(True)
    with pytest.raises(sender.mail.PilotStop):
        sender.run(True)
    assert len(gated)==1


def test_failure_no_replay(gated,tmp_path,monkeypatch):
    def failed(*args):
        gated.append(args)
        raise TimeoutError()
    monkeypatch.setattr(sender.mail,"deliver",failed)
    for _ in range(2):
        with pytest.raises(sender.mail.PilotStop):
            sender.run(True)
    assert len(gated)==1
    assert json.loads(next(tmp_path.iterdir()).read_text())["status"] == "UNKNOWN_NO_AUTORETRY"


@pytest.mark.parametrize("key",["MSB_TAKEDOWN_MANAGER_SEND","SETUP_NOTIFICATION_SMTP_SEND_ENABLED",
                                "MSB_SETUP_MANAGER_PILOT_APPROVED_ROSTER"])
def test_refuse(gated,monkeypatch,key):
    monkeypatch.delenv(key)
    with pytest.raises(sender.mail.PilotStop):
        sender.run(True)
    assert not gated


def test_dates(gated):
    for delta in (-1440,-1,30,9*1440):
        with pytest.raises(sender.mail.PilotStop):
            sender.window(NOW+timedelta(minutes=delta))
    sender.window(NOW+timedelta(days=8))
    timer = calendar(date(2026,12,31),date(2027,1,1))
    assert timer.count("04:00:00 America/Chicago")==2 and "Persistent=false" in timer


def test_roles_and_safe_preview(monkeypatch):
    from flask import Flask
    import setup_api
    import setup_manager_mail_admin_api as admin
    app = Flask(__name__)
    app.register_blueprint(admin.setup_manager_mail_admin_api)
    client = app.test_client()
    url = "/api/setup/notifications/takedown"

    def denied():
        raise setup_api.SetupCommandError("denied")

    monkeypatch.setattr(admin,"require_admin",denied)
    monkeypatch.setattr(setup_api,"require_manager",denied)
    assert client.get(url).status_code == client.get(url+"-preview").status_code == 403
    assert client.post(url).status_code == 405
    monkeypatch.setattr(setup_api,"require_manager",lambda: None)
    monkeypatch.setattr(admin,"setup_database_dsn",lambda: "isolated")
    monkeypatch.setattr(brief,"read_brief",lambda d,n:sample())
    result = client.get(url)
    assert result.status_code == 200 and "no-store" in result.headers["Cache-Control"]
    assert "roster" not in result.json
    assert client.get(url+"-preview").status_code == 403
    monkeypatch.setattr(admin,"require_admin",lambda: None)
    monkeypatch.setattr(admin,"_piloted_digest_module",lambda: sender.mail)
    monkeypatch.setattr(sender.mail,"manager_directory",lambda d:[])
    preview = client.get(url+"-preview")
    assert preview.status_code == 200 and b"&lt;test&gt;" in preview.data
    assert "no-store" in preview.headers["Cache-Control"]

def test_daily_and_overall_use_different_scopes():
    text, html = brief.render(sample())
    for body in (text, html):
        assert "Overall Takedown · 0 of 4 tasks complete" in body
        assert "Today (2027-01-02) · 0 of 3 scheduled tasks complete" in body
        assert "Yesterday (2027-01-01) reports" in body


def test_pick_route_and_scan_instructions():
    row = dict(action="WORKSHOP_PICK", container_id=12, description="Shared kit",
               destination_location_note="Home rack", occurred_at=NOW)
    def stop(name):
        return dict(stage_name=name, delivery_date="2027-01-10")
    item = dict(container_id=12, route="IN_TRANSIT", stages=[stop("A"),stop("B")],
                stops=[stop("Override"),stop("A"),stop("A")])
    report = brief.summarize(NOW, dict(tasks=[], inventory_review=[]), dict(items=[item]), [], [row])
    for body in brief.render(report):
        assert "Record Location → Takedown" in body
        assert "Next stop · Override · Other stops · A · Inquiry only · B" in body
        assert "Home rack" not in body
    assert report["sections"][6]["help"] == brief.PICK_HELP
    assert "Confirm stop order" in brief.pick_destination(dict(item,route="SHARED"))
    assert "Next stop" not in brief.pick_destination(dict(item,route="SHARED"))
    assert "HOLD" in brief.pick_destination(dict(item,route="HOLD"))
    assert "Packing Stage · A" == brief.pick_destination(dict(stages=[stop("A")]))
    assert "Ask a manager" in brief.pick_destination({})


def test_labels_follow_board_and_retain_reported_person():
    base = dict(task_id=1, scheduled=True, captain_display_name="Rick Hoffmann",
                captain_person_id=15, work_date="2027-01-02", staffing_class="GENERAL")
    tech = dict(base, task_id=3, staffing_class="TECHNICIAN", phase="NETWORK",
                task_snapshot={"specialist": "Rich"})
    labels = brief.daily_labels([base, dict(base, task_id=2, captain_person_id=7,
                               captain_display_name="Fred Engelhardt"), tech, dict(base, task_id=4),
                               dict(tech, task_id=5, phase="CONTROLLER", task_snapshot={"specialist":"Unassigned"})])
    assert labels[1] == labels[4] == "Captain A – Rick H"
    assert labels[2] == "Captain B – Fred E"
    assert labels[3] == "Technician A – Rich N"
    assert labels[5] == "Technician B – TBD"
    assert brief.reported_owner(base, dict(captain_person_id=7), labels[1], {7:"Fred E"}) == "Captain – Fred E"


def test_reusable_setup_stage_without_issued_task():
    assert "ref.setup_task_container_support" in brief.CURRENT
    row = dict(action="WORKSHOP_PICK", container_id=70, description="Sledders Kit",
               occurred_at=NOW, destination_location_note=None, setup_stages=["11-Sledders-SL"])
    assert "Setup Stage · 11-Sledders-SL" in brief.reconcile([row], NOW)[brief.PICK][0]
    assert "Confirm order" in brief.pick_destination({}, ["Stage A","Stage B"])
    assert "Stage A" not in brief.pick_destination({"route":"HOLD"}, ["Stage A"])
    assert "Stage B" not in brief.pick_destination({"stages":[{"stage_name":"Stage A"}]}, ["Stage B"])
    assert "Next stop · Override" in brief.pick_destination({"stops":[{"stage_name":"Override"}]}, ["Stage B"])

def test_january_pick_destinations():
    def route(stops, links):
        return brief.pick_destination(dict(route="IN_TRANSIT",
            stops=[dict(stage_name=x) for x in stops], stages=[dict(stage_name=x) for x in links]))
    assert route(["Sledders", "Sledders", "Polar Bear"], ["Sledders", "Polar Bear"]) == (
        "Next stop · Sledders · Other stops · Polar Bear")
    assert route(["Food Collection"], []) == "Next stop · Food Collection"
    assert route(["Elf Choir"], ["Elf Choir", "Animation"]) == "Next stop · Elf Choir · Inquiry only · Animation"
