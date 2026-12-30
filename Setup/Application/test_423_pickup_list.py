"""#423 Separate empty Setup requests from released and loaded Takedown units."""
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from flask import Flask
import setup_movement_api as api


def test_pickup_list_reader(monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(api.setup_movement_api)
    readers = []
    monkeypatch.setattr(api, "require_reader", lambda: readers.append(True))
    monkeypatch.setattr(api, "repo", lambda: SimpleNamespace(
        pickup_list=lambda year: {"containers": [year]},
        takedown_pickups=lambda year: [year]))
    url = "/api/setup/container-pickups?season_year=2026"
    with app.test_client() as client:
        assert client.get(url).json == {"containers": [2026]}
        response = client.get(url + "&operation=TAKEDOWN")
        assert response.json == {"units": [2026]}
        assert response.cache_control.no_store
        assert len(readers) == 2


def test_packed_return_instructions_and_lists():
    pw = pytest.importorskip("playwright.sync_api")
    html = Path(__file__).with_name("container_pickups.html").read_text(encoding="utf-8")
    units = [dict(container_id=71, kit=True, stage_name="00-HWY 42-HW",
                  pickup_spot="Hwy 42", description="Kit including spacers", loaded=False)]
    writes = []

    def respond(route):
        url = route.request.url
        if route.request.method != "GET":
            writes.append(url)
        if "container-pickups?" in url:
            if "operation=TAKEDOWN" in url:
                return route.fulfill(json={"units": units})
            return route.fulfill(json={"containers": [], "stages": []})
        if "movements/state" in url:
            return route.fulfill(json={"state": {"label": "Empty"}})
        route.fulfill(content_type="text/html", body=html)

    with pw.sync_playwright() as engine:
        binary = os.getenv("MSB_TEST_CHROMIUM")
        if not binary and not Path(engine.chromium.executable_path).exists():
            pytest.skip("Chromium unavailable")
        browser = engine.chromium.launch(executable_path=binary)
        page = browser.new_page(viewport={"width": 360, "height": 740})
        page.route("**/*", respond)
        url = "https://msb.test/pickups/?season_year=2026&operation=TAKEDOWN"
        page.goto(url)
        page.wait_for_selector("#td-ready tbody tr")
        assert "C071 · Kit" in page.inner_text("#td-ready")
        assert "Hwy 42" in page.inner_text("#td-ready")
        for medium in ("print", "screen"):
            page.emulate_media(media=medium)
            visible = page.inner_text("body")
            assert "Returned to Home Location" not in visible
            assert "Food Collection" in visible and "Trailer Loading" in visible
            assert "Workshop Receiving" in visible and "No second scan" in visible
        units[0]["loaded"] = True
        page.click("#reload")
        page.wait_for_selector("#td-loaded tbody tr")
        assert not page.locator("#td-ready tbody tr").count()
        units.clear()
        page.click("#reload")
        page.wait_for_selector("#td-loaded tbody tr", state="detached")
        page.click("#setup-tab")
        page.wait_for_selector("#setup-list")
        assert "Returned to Home Location" in page.inner_text("body")
        assert "Trailer Loading" not in page.inner_text("body")
        page.goto(url + "&asset=CONT:95")
        page.wait_for_selector("#request")
        assert page.is_hidden("#td-guide")
        assert not writes
        browser.close()
