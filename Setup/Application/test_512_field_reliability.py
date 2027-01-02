"""GAL 2027-01-01 #512 field read-cache and input safeguards."""
from pathlib import Path
import os

import pytest
from setup_scheduling_board_repository import staging_inquiry_items, takedown_routes

APP = Path(__file__).parent

def test_unscheduled_container_keeps_all_stage_links_and_home_separate():
    units = [dict(container_id=111, description="LED lights", container_type_id=1,
                  location_code="RB00-A", current_stage="Last observed",
                  current_location_note="Old observation", last_movement_at="2026-12-30",
                  manual=False, movement_status=None, linked_stage_ids=[1,2], secret="not exposed")]
    stages = [dict(stage_id=1,stage_name="Food Collection"),dict(stage_id=2,stage_name="Santa's Station")]
    displays = [dict(container_id=111,id=42,name="LED",stages=[stages[0]])]
    result = staging_inquiry_items(takedown_routes(units,[],True,2026),stages,displays)[0]
    assert result["route"] == "UNSCHEDULED"
    assert result["stages"] == stages and result["stops"] == []
    assert result["expected"] == [dict(id=42,name="LED",stages=[stages[0]])]
    assert result["home"] == "RB00-A" and result["current_stage"] == "Last observed"
    assert "secret" not in result


def test_hold_is_preserved_and_planned_stops_are_not_actual_location():
    u=dict(container_id=134,description="Volunteer trailer power",container_type_id=2,
           location_code="RC01-A",current_stage=None,current_location_note=None,
           last_movement_at=None,manual=True,stage_id=1,reason="private",
           delivery_date="2027-01-02",needed_date="2027-01-02",movement_status=None)
    stage=dict(stage_id=1,stage_name="Food Collection")
    item=staging_inquiry_items(takedown_routes([u],[],True,2026),[stage],[])[0]
    assert item["route"]=="HOLD" and item["kit"]
    assert item["stops"]==[dict(stage_id=1,stage_name="Food Collection",
                              delivery_date="2027-01-02",needed_date="2027-01-02")]
    assert "reason" not in item["stops"][0] and item["current_stage"] is None


def test_read_only_cache_and_queue_export_contract():
    app=(APP/"setup_record_location.js").read_text()
    api=(APP/"setup_movement_api.py").read_text()
    sw=(APP/"setup_record_location_sw.js").read_text()
    assert '@setup_movement_api.get("/api/setup/movements/inquiry-snapshot")' in api
    assert "int(raw_year), inquiry=True" in api
    assert "snapshot.operator_email" in app and "snapshot.session?.setup_session_id" in app
    assert "OFFLINE · downloaded reference only" in app
    export=app.split("el('queue-export').onclick=",1)[1].split("el('queue-retry')",1)[0]
    assert "JSON.stringify(backup,null,2)" in export
    assert all(x not in export for x in ["deleteQueue(", "putQueue(", "postMovement("])
    assert "if (!response.ok || response.redirected) return false" in sw
    assert "V0.3.158-container-pack" in sw
    assert 'camera barcode' in (APP/"setup_pack_scanner.js").read_text().lower()


def test_offline_stage_inquiry_and_device_preference_browser():
    pw=pytest.importorskip("playwright.sync_api")
    reachable=True
    stage=dict(stage_id=4,stage_name="04-Food Collection-FC")
    unit=dict(container_id=111,description="Eight LED lights",kit=False,
              stages=[stage],expected=[dict(id=44,name="LED",stages=[stage])],
              stops=[],route="UNSCHEDULED",home="RB00-A",current_stage="Earlier Stage",
              current_location_note=None,last_movement_at="2027-01-01T21:00:00Z")
    snapshot=dict(format_version=1,operator_email="test@example.org",
                  generated_at="2027-01-01T22:00:00Z",
                  session=dict(season_year=2026,setup_session_id=2,session_status="PLANNING"),
                  items=[unit])
    posts=[]
    def reply(route):
        path=route.request.url.split("?")[0]
        if path.endswith("/record-location/"):
            return route.fulfill(path=APP/"record_location.html")
        if "/assets/" in path:
            return route.fulfill(path=APP/path.rsplit("/",1)[-1])
        if route.request.method=="POST":posts.append(path)
        if not reachable:return route.abort("internetdisconnected")
        if path.endswith("/access"):
            return route.fulfill(json=dict(access=dict(can_read_setup=True,authenticated_email="test@example.org")))
        if path.endswith("/seasons"):
            return route.fulfill(json=dict(seasons=[dict(**snapshot["session"],active_flag=True)]))
        if path.endswith("/inquiry-snapshot"):
            return route.fulfill(json=dict(snapshot=snapshot))
        if "/expected/" in path:return route.fulfill(json=dict(unit=unit))
        if path.endswith("/state"):return route.fulfill(json=dict(state=dict(home_location_code="RB00-A",stage_name="Earlier Stage")))
        return route.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe=os.getenv("MSB_TEST_CHROMIUM") or engine.chromium.executable_path
        if not Path(exe).exists():pytest.skip("Chromium unavailable")
        browser=engine.chromium.launch(executable_path=exe)
        p=browser.new_page(service_workers="block",viewport=dict(width=768,height=1024))
        p.set_default_timeout(10000)
        p.route("**/*",reply)
        p.goto("https://test.invalid/setup/record-location/?season_year=2026")
        p.wait_for_function("Object.keys(localStorage).some(k=>k.startsWith('msb.setup.inquiry.v1.'))")
        assert p.input_value("#scan-preference")=="CAMERA_SCAN"
        p.evaluate("document.querySelector('#scan-preference').value='HID_SCAN';document.querySelector('#scan-preference').onchange()")
        # Reload under failed API connectivity with a previously verified show.
        reachable=False
        p.reload()
        p.wait_for_selector('#movement-mode:not([disabled])')
        assert p.input_value("#scan-preference")=="HID_SCAN"
        p.select_option("#movement-mode","inquiry")
        p.fill("#movement-manual-input","CONT:111")
        p.click("#movement-manual-go")
        p.wait_for_selector("#container-tool:has-text('OFFLINE · downloaded reference only')")
        assert "04-Food Collection-FC" in p.inner_text("#container-tool")
        assert "Assigned Home · RB00-A" in p.inner_text("#container-tool")
        assert "Last recorded · Earlier Stage" in p.inner_text("#container-tool")
        assert not posts
        browser.close()


def test_park_scan_destination_without_inquiry_switch():
    """GAL #516. C070 override and actual Food Collection scan are independent."""
    pw = pytest.importorskip("playwright.sync_api")
    sled = dict(stage_name="11-Sledders-SL")
    bear = dict(stage_name="21-Polar Bear Playground-PB")
    food = dict(stage_name="04-Food Collection-FC")
    unit = dict(container_id=70, description="Sledders Kit including spacers",
                stages=[sled, bear], stops=[sled, sled, bear], route="IN_TRANSIT")
    session = dict(season_year=2026, active_flag=True, setup_session_id=2, session_status="PLANNING")
    snapshot = dict(format_version=1, operator_email="test@example.org", session=session,
                    generated_at="2027-01-01T22:00:00Z", items=[unit,
                        dict(unit, container_id=25, route="SHARED"),
                        dict(unit, container_id=134, route="HOLD"),
                        dict(unit, container_id=144, stages=[], stops=[food])])
    posts = []
    def reply(route):
        path = route.request.url.split("?")[0]
        if path.endswith("/record-location/"):
            return route.fulfill(path=APP/"record_location.html")
        if "/assets/" in path:
            return route.fulfill(path=APP/path.rsplit("/", 1)[-1])
        if route.request.method == "POST":
            posts.append(route.request.post_data_json)
            return route.fulfill(json={"movement": {}})
        data = {"access":dict(access=dict(can_move_setup_assets=True,authenticated_email="test@example.org")),
                "seasons":dict(seasons=[session]), "inquiry-snapshot":dict(snapshot=snapshot),
                "stages":dict(stages=[food,sled,bear]), "state":dict(state={"label":"Sledders Kit including spacers"})}
        return route.fulfill(json=data.get(path.rsplit("/",1)[-1], {}))

    with pw.sync_playwright() as engine:
        exe = os.getenv("MSB_TEST_CHROMIUM") or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip("Chromium unavailable")
        browser = engine.chromium.launch(executable_path=exe)
        p = browser.new_page(service_workers="block", viewport=dict(width=768, height=1024))
        p.set_default_timeout(4000)
        p.route("**/*", reply)
        p.goto("https://test.invalid/setup/record-location/?season_year=2026")
        p.wait_for_function("Object.keys(localStorage).some(k=>k.startsWith('msb.setup.inquiry.v1.'))")
        p.select_option("#movement-mode","park")
        def scan(cid):
            p.fill("#movement-manual-input",f"CONT:{cid}")
            p.click("#movement-manual-go")
            p.wait_for_selector("#movement-pending")
            return p.inner_text("#park-target")
        p.click("#movement-scanner-toggle")
        p.keyboard.type("CONT:070")
        p.keyboard.press("Enter")
        p.wait_for_selector("#movement-pending")
        assert p.inner_text("#park-target") == "Next stop · 11-Sledders-SL"
        assert p.locator("#park-target").evaluate("e=>e.getBoundingClientRect().top>=0 && e.getBoundingClientRect().bottom<=innerHeight")
        assert p.inner_text("#park-route-detail") == "Also needed at 21-Polar Bear Playground-PB"
        assert not posts and not p.input_value("#movement-known-reference")
        p.select_option("#movement-known-reference", food["stage_name"])
        p.click("#movement-record-here")
        p.click("#movement-review-confirm")
        p.wait_for_selector("#movement-pending", state="hidden")
        assert len(posts)==1 and "04-Food Collection-FC" in posts[0]["notes"]
        assert "destination_stage_id" not in posts[0] and "Sledders" not in str(posts[0])
        assert "11-Sledders-SL" in p.inner_text("#park-target")
        p.click("#movement-scanner-toggle")
        p.select_option("#movement-mode", "park")
        p.context.set_offline(True)
        assert scan(70) == "Next stop · 11-Sledders-SL"
        assert "Offline copy" in p.inner_text("#park-route-time")
        for cid, expected in [(25,"Confirm next stop"),(134,"HOLD"),(144,"Next stop · 04-Food"),(99,"Destination unavailable")]:
            p.click("#movement-clear-pending")
            assert p.is_hidden("#park-destination")
            assert expected in scan(cid)
        assert len(posts)==1 and p.input_value("#movement-mode")=="park"
        browser.close()


def test_setup_panel_preserves_manager_choice_during_takedown():
    """Exercise the actual tab markup and refresh handler against a disposable board."""
    pw = pytest.importorskip("playwright.sync_api")
    js = (APP / "setup_next_pass.js").read_text(encoding="utf-8")
    markup = js[js.index("  const management = document.createElement('section');"):js.index("  const perform = document.createElement('section');", js.index("  const management = document.createElement('section');"))]
    loaders = js[js.index("async function loadTakedownBrief()"):js.index("function setup205WireManagementNavigation(")]
    with pw.sync_playwright() as engine:
        exe = os.getenv("MSB_TEST_CHROMIUM") or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip("Chromium unavailable")
        browser = engine.chromium.launch(executable_path=exe)
        page = browser.new_page()
        page.set_content("<main></main>")
        page.add_script_tag(content="""
            const main = document.querySelector('main');
            const appState = {seasonYear:2026, access:{can_manage_setup:true}};
            const api = async () => ({summary:[], links:{}, sections:[], as_of:'Today'});
            const setup205WireActionCenter = () => {};
            const setup205ManagementReportHtml = () => '<div data-setup-counts="260 of 262 complete · 2 remaining">Progress</div>';
            const setup205ActionCenterHtml = () => '<button>Review readiness</button>';
        """ + markup + loaders)
        page.evaluate("loadSetup205ActionCenter()")
        panel = page.locator("#setup205-panel")
        actions = page.get_by_text("Review readiness")
        assert page.locator("#takedown-brief").is_visible()
        assert "2 remaining" in panel.inner_text() and actions.is_hidden()
        panel.locator("summary").click()
        page.click("#setup205-actions-refresh")
        assert actions.is_visible()
        panel.locator("summary").press("Enter")
        page.click("#setup205-actions-refresh")
        assert actions.is_hidden()
        page.evaluate("appState.seasonYear=2027; loadSetup205ActionCenter()")
        assert actions.is_visible() and page.locator("#takedown-brief").is_hidden()
        browser.close()
