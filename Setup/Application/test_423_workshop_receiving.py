"""#423 Workshop receiving uses physical labels and never clears contents."""
import os
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from flask import Flask
import setup_api
import setup_movement_api as api


def test_receipt_guard(monkeypatch):
    access = dict(can_move_setup_assets=True)
    saved = []
    monkeypatch.setattr(setup_api, 'require_reader', lambda: (None, 'crew@example.org', access))
    monkeypatch.setattr(api, 'repo', lambda: SimpleNamespace(
        receive_workshop=lambda *args: saved.append(args) or dict(received=True)))
    app = Flask(__name__)
    app.register_blueprint(api.setup_movement_api)
    client = app.test_client()
    path = '/api/setup/movements/workshop/80'
    data = dict(season_year=2026, capture_method='HID_SCAN', device_id='tablet',
                client_event_id=str(uuid4()), revision=3, home='A', exception='')

    def post(**changes):
        return client.post(path, json={**data, **changes}, headers={'X-MSB-Setup-Command':'1'})

    assert client.post(path,json=data).status_code >= 400
    assert post(unloaded_display_ids=[4]).status_code >= 400
    assert post(capture_method='MANUAL_ENTRY').status_code >= 400
    assert post(exception='Unrecorded load').status_code >= 400
    access['can_move_setup_assets'] = False
    assert post().status_code >= 400
    assert not saved
    access.update(can_move_setup_assets=True, can_manage_setup=True)
    assert post(exception='Unrecorded load').status_code == 200
    assert saved[0][:3] == (2026,80,'crew@example.org')


def test_workshop_scanner():
    pw = pytest.importorskip('playwright.sync_api')
    root = Path(__file__).parent
    posted, errors = [], []

    def respond(route):
        url = route.request.url.split('?')[0]
        if url.endswith('/record-location/'):
            return route.fulfill(path=root/'record_location.html')
        if '/assets/' in url:
            return route.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/access'):
            return route.fulfill(json={'access': dict(can_move_setup_assets=True, authenticated_email='test@example.org')})
        if '/expected/' in url:
            return route.fulfill(json=dict(unit=dict(description='Packed unit',kit=False,expected=[])))
        if url.endswith('/state'):
            return route.fulfill(json=dict(state=dict(home_location_code='A-12',current_location_note='Workshop receiving')))
        if route.request.method == 'POST':
            posted.append(route.request.post_data_json)
        if '/workshop/' in url:
            cid = int(url.split('/')[-1])
            return route.fulfill(json=dict(manager=False,unit=dict(container_id=cid,description='Kit',
                last_id='123',at_receiving=len(posted)==1,stored=len(posted)==2,
                last_location='A-12' if len(posted)==2 else 'Workshop receiving',
                ready=cid==80,received=bool(posted) and cid==80,revision=4,home='A-12' if cid==80 else None)))
        route.fulfill(json={})

    with pw.sync_playwright() as engine:
        exe = os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip('Chromium unavailable')
        browser = engine.chromium.launch(executable_path=exe)
        p = browser.new_page(service_workers='block',viewport=dict(width=820,height=1024))
        p.set_default_timeout(3000)
        p.on('pageerror',lambda e: errors.append(str(e)))
        p.route('**/*',respond)
        p.goto('https://test.invalid/setup/record-location/?season_year=2026')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=receive]')
        p.wait_for_selector("#movement-mode:disabled")

        def scan(code):
            p.keyboard.type(code)
            p.keyboard.press('Enter')

        scan('DISP:2')
        scan('CONT:80')
        p.wait_for_selector('[data-receive]')
        assert 'A-12' in p.inner_text('#container-tool') and not posted
        p.click('[data-receive]')
        p.wait_for_selector('#movement-feedback:has-text("scan next")')
        scan('CONT:80')
        p.wait_for_selector('#container-tool:has-text("Already received")')
        p.fill('[data-location]', 'B-34')
        p.click('[data-receive]')
        p.wait_for_selector('#container-tool:has-text("does not match Home")')
        assert len(posted)==1
        p.fill('[data-location]', 'a-12')
        p.click('[data-receive]')
        p.wait_for_selector('#movement-feedback:has-text("stored at A-12")')
        assert posted[1]['placement']==dict(location='A-12',last_id='123')
        scan('CONT:80')
        p.wait_for_selector('#container-tool:has-text("Last recorded · A-12")')
        assert not p.locator('[data-receive]').count()
        p.click('[data-close]')
        p.wait_for_selector('#movement-feedback:has-text("scan a Container")')
        scan('CONT:81')
        p.wait_for_selector('#container-tool:has-text("Missing — ask Manager")')
        assert not p.locator('[data-receive]').count()
        p.click('[data-close]')
        p.wait_for_selector('#movement-feedback:has-text("scan a Container")')
        p.click('#movement-scanner-toggle')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=inquiry]')
        p.wait_for_selector('#movement-mode:disabled')
        scan('CONT:80')
        p.wait_for_selector('#container-tool:has-text("Last recorded · Workshop receiving")')
        assert 'Assigned Home · A-12' in p.inner_text('#container-tool')
        assert len(posted)==2 and posted[0]['capture_method']=='HID_SCAN'
        assert 'unloaded_display_ids' not in posted[0] and not errors
        browser.close()
