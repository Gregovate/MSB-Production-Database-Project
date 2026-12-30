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
        receive_workshop=lambda *args, **kwargs: saved.append(args) or dict(received=True)))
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
    path = '/api/setup/movements/trailer/80'
    assert post(exception='Bypass release').status_code >= 400
    assert post().status_code == 200
    assert len(saved)==2
    assert saved[0][:3] == (2026,80,'crew@example.org')


def test_workshop_scanner():
    pw = pytest.importorskip('playwright.sync_api')
    root = Path(__file__).parent
    posted, errors, loads = [], [], []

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
        if '/trailer/' in url:
            cid = int(url.split('/')[-1])
            if route.request.method == 'POST':
                loads.append(cid)
            return route.fulfill(json=dict(manager=True,unit=dict(container_id=cid,description='Kit',
                ready=cid!=81,received=cid==79,trailer_loaded=cid in loads,revision=4,home='A-12')))
        if '/workshop/' in url:
            cid = int(url.split('/')[-1])
            if route.request.method == 'POST':
                posted.append((cid,route.request.post_data_json))
            return route.fulfill(json=dict(manager=False,unit=dict(container_id=cid,description='Kit',
                ready=cid!=81,received=any(i==cid for i,_ in posted),revision=4,
                home={80:'A-12',82:'B-04'}.get(cid))))
        assert route.request.method != 'POST'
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
        p.click('#choose-mode button[value=load]')
        p.wait_for_selector("#movement-mode:disabled")

        def scan(code):
            p.keyboard.type(code)
            p.keyboard.press('Enter')

        scan('DISP:2')
        scan('CONT:80')
        def expect_home(label):
            p.wait_for_selector('#workshop-home:visible')
            p.wait_for_function("() => !document.getElementById('container-tool').open")
            assert label in p.inner_text('#workshop-home')
            assert p.is_hidden('#container-tool')
            assert p.is_disabled('#movement-mode')

        expect_home('Loaded on return trailer')
        scan('CONT:80')
        expect_home('Already loaded')
        for cid,message in [(81,'Hold for packing release'),(79,'Already received at Workshop')]:
            scan('CONT:'+str(cid))
            p.wait_for_selector('#container-tool:has-text("'+message+'")')
            assert not p.locator('[data-receive]').count()
            p.click('[data-close]')
            p.wait_for_selector('#movement-feedback:has-text("scan a Container")')
        assert loads==[80] and not posted
        p.click('#movement-scanner-toggle')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=receive]')
        p.wait_for_selector("#movement-mode:disabled")
        scan('CONT:80')
        expect_home('A-12')
        assert len(posted)==1
        scan('CONT:82')
        expect_home('B-04')
        assert 'A-12' not in p.inner_text('#workshop-home')
        scan('CONT:80')
        expect_home('Already received')
        assert 'A-12' in p.inner_text('#workshop-home')
        assert len(posted)==2
        scan('CONT:83')
        expect_home('Home missing')
        scan('CONT:81')
        p.wait_for_selector('#container-tool:has-text("Manager review required")')
        assert p.is_hidden('#workshop-home')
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
        assert [i for i,_ in posted]==[80,82,83]
        assert all(row['capture_method']=='HID_SCAN' and 'placement' not in row
                   and 'unloaded_display_ids' not in row for _,row in posted)
        assert not errors
        browser.close()


def test_transfer_guards():
    """Exercise the write boundary directly, including out-of-order and stale scans."""
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository, SetupMovementConflictError
    repo = SetupMovementRepository('fixture')
    conn = MagicMock()
    repo.write_connect = MagicMock()
    repo.write_connect.return_value.__enter__.return_value = conn
    unit = dict(ready=False,received=False,trailer_loaded=False,revision=5,home='A')
    repo._receiving_unit = MagicMock(return_value=unit)
    def load():
        return repo.receive_workshop(2026,80,'crew@example.org',uuid4(),'HID_SCAN','tablet',5,'A','',loading=True)

    with pytest.raises(SetupMovementConflictError):
        load()
    unit.update(ready=True,trailer_loaded=True)
    assert load()['trailer_loaded']
    unit.update(received=True)
    with pytest.raises(SetupMovementConflictError):
        load()
    unit.update(received=False,revision=6)
    with pytest.raises(SetupMovementConflictError):
        load()
    conn.commit.assert_not_called()
