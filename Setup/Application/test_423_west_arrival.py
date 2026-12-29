"""#423 advance arrivals. Exercise the protected handler without a live database."""
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4
import os

import pytest
from flask import Flask

import setup_api
import setup_movement_api as api

EMAIL = "handler@example.invalid"
BASE = Path(__file__).parent


@pytest.fixture
def fixture(monkeypatch, request):
    commands = []

    class LocalClock(datetime):
        @classmethod
        def now(cls, tz=None):
            day = getattr(request, "param", "2026-12-30")
            return cls.fromisoformat(day + "T17:00:00+00:00").astimezone(tz)

    def record(**kwargs):
        commands.append(kwargs)
        return dict(setup_movement_event_id=len(commands), asset_id=kwargs["asset_id"],
                    movement_action=kwargs["movement_action"], asset_type=kwargs["asset_type"])

    monkeypatch.setattr(api, "datetime", LocalClock)
    monkeypatch.setattr(api, "repo", lambda: SimpleNamespace(record_event=record))
    access = dict(can_move_setup_assets=True, authenticated_email=EMAIL)
    monkeypatch.setattr(setup_api, "require_reader", lambda: (None, EMAIL, access))
    app = Flask(__name__)
    app.register_blueprint(api.setup_movement_api)
    client = app.test_client()

    def post(body):
        return client.post("/api/setup/movements", json=body, headers={"X-MSB-Setup-Command": "1"})

    return post, commands, access


def test_arrival_contract(fixture):
    post, commands, access = fixture
    data = dict(operation="TAKEDOWN", season_year=2026, movement_action="WEST_LOT_ARRIVAL",
                asset_type="CONTAINER", asset_id=68, occurred_at="2026-12-30T15:00:00Z",
                client_event_id=str(uuid4()), captured_operator_email=EMAIL,
                capture_method="HID_SCAN", offline_captured=False)
    access["can_move_setup_assets"] = False
    assert post(data).status_code == 403
    access["can_move_setup_assets"] = True
    for change in [dict(operation="SETUP"), dict(season_year=2027), dict(asset_type="DISPLAY"),
                   dict(unloaded_display_ids=[1]), dict(destination_stage_id=4), dict(training=True),
                   dict(reconciliation={"decision": "EMPTY"}), dict(movement_action="PICKED"),
                   dict(captured_operator_email="other@example.invalid"),
                   dict(occurred_at="2026-12-30T04:00:00Z"), dict(occurred_at="2027-01-01T14:00:00Z")]:
        assert post({**data, **change}).status_code == 403
    assert not commands
    assert post(data).status_code == 201
    row, = commands
    assert row["movement_action"] == "STAGED" and row["destination_stage_id"] is None
    assert "west side" in row["destination_location_note"]
    assert not row["unloaded_display_ids"] and row["reconciliation"] is None
    # A legitimate late upload retains the original local capture time.
    late = dict(data, client_event_id=str(uuid4()), offline_captured=True,
                occurred_at="2026-12-29T16:00:00Z")
    assert post(late).status_code == 201
    assert commands[-1]["occurred_at"] == late["occurred_at"]


@pytest.mark.parametrize("fixture", ["2026-12-29", "2026-12-30", "2027-01-04"], indirect=True)
def test_scanner_and_queue(fixture, request):
    """Use actual Pick Mode and Flask route. Stub identity, catalog and SQL boundary."""
    pw = pytest.importorskip("playwright.sync_api")
    post, commands, _ = fixture
    with pw.sync_playwright() as engine:
        if not os.getenv("MSB_TEST_CHROMIUM") and not Path(engine.chromium.executable_path).exists():
            pytest.skip("Set MSB_TEST_CHROMIUM to run the browser fixture")
        browser = engine.chromium.launch(executable_path=os.getenv("MSB_TEST_CHROMIUM"))
        page = browser.new_page(viewport={"width": 820, "height": 900}, service_workers="block")
        page.set_default_timeout(4000)
        day = request.node.callspec.params["fixture"]
        page.clock.set_fixed_time(day + "T15:00:00Z")

        def route(r):
            name = r.request.url.split("?")[0].split("/")[-1]
            if name == "movements":
                data = r.request.post_data_json
                if data["asset_id"] == 99:
                    return r.fulfill(status=200, body="Login required")
                result = post(data)
                return r.fulfill(status=result.status_code, json=result.json)
            if name == "setup_pick_list.js":
                return r.fulfill(content_type="application/javascript", body="""
                    document.querySelector('#season-select').add(new Option('2026','2026'));
                    window.MSBSetupPickList = {access:()=>({can_move_setup_assets:true,
                        authenticated_email:'handler@example.invalid'}),reload:async()=>{}};
                """)
            if name in ("setup_pick_mode.js", "setup_pick_mode.css", "setup_pick_list.css"):
                return r.fulfill(path=BASE / name)
            if name == "":
                return r.fulfill(path=BASE / "pick_list.html")
            r.abort()

        page.route("**/*", route)
        url = "https://test.invalid/pick-list/"
        page.goto(url + "?training=1")
        assert page.locator("#west-arrival").count() == 0
        page.select_option("#scan-point", "WEST")
        page.click("#start-pick-mode")

        def scan(label):
            page.keyboard.type(label)
            page.keyboard.press("Enter")

        scan("CONT:88")
        page.get_by_text("TRAINING · NOT RECORDED", exact=False).first.wait_for()
        assert not commands
        page.goto(url)
        page.click("#start-pick-mode")
        assert not page.is_visible("#pick-mode-panel")
        page.select_option("#scan-point", "WORKSHOP")
        page.click("#start-pick-mode")
        assert "WORKSHOP PICK" in page.inner_text("#pick-mode-title")
        page.click("#stop-pick-mode")
        assert page.input_value("#scan-point") == ""
        page.select_option("#scan-point", "WEST")
        page.click("#start-pick-mode")
        assert page.is_disabled("#scan-point")
        assert "WEST LOT" in page.inner_text("#pick-mode-title")
        scan("DISP:12")
        scan("CONT:68")
        scan("CONT:68")
        scan("https://test.invalid/scan/CONT/37")
        page.fill("#movement-manual-input", "C034")
        page.click("#movement-manual-go")
        page.wait_for_function("document.querySelectorAll('#west-rows li').length === 3")
        page.wait_for_function("document.querySelectorAll('#west-rows li').length === 3 && [...document.querySelectorAll('#west-rows li')].every(li=>li.innerText.includes('recorded'))")
        assert all(c["season_year"] == 2026 and c["occurred_at"].startswith(day) for c in commands)
        assert sorted(c["asset_id"] for c in commands) == [34, 37, 68]
        page.context.set_offline(True)
        page.fill("#movement-manual-input", "051")
        page.click("#movement-manual-go")
        page.locator("#west-rows").get_by_text("Pending sync", exact=False).wait_for()
        assert len(commands) == 3
        page.context.set_offline(False)
        page.locator("#west-rows").get_by_text("C051 · West lot recorded", exact=True).wait_for()
        assert commands[-1]["offline_captured"] and len(commands) == 4
        page.fill("#movement-manual-input", "099")
        page.click("#movement-manual-go")
        page.locator("#west-rows").get_by_text("C099 · Pending sync", exact=True).wait_for()
        assert len(commands) == 4
        browser.close()
