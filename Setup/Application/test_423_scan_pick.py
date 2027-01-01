"""Interim Workshop shortcut. Drive the real HID listener and protected API."""
import os
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from flask import Flask

import setup_api
import setup_movement_api as api

BASE = Path(__file__).parent
EMAIL = 'handler@example.invalid'
URL = '/api/setup/movements/takedown-scan-pick/68'
HEADERS = {'X-MSB-Setup-Command': '1'}


@pytest.fixture
def workshop(monkeypatch):
    calls = []
    access = dict(can_move_setup_assets=True, authenticated_email=EMAIL)

    def scan(email, year, cid, stage=None, event=None, device=None, *, verify=False, method="HID_SCAN"):
        calls.append((email, year, cid, stage, event, device, method))
        if event:
            return dict(asset_type='CONTAINER', asset_id=cid, movement_action='PICKED',
                        setup_movement_event_id=7)
        if cid == 144:
            return dict(container_id=cid, description='Unlinked fixture', unlinked=True, default_stage_id=4, stages=[
                dict(stage_id=i,stage_name='04-Food Collection-FC' if i==4 else f'Stage {i}') for i in range(1,9)])
        if verify:
            return dict(container_id=cid, description='Panels', verify_workshop=True,
                        stages=[dict(stage_id=2, stage_name='Entrance')])
        return dict(container_id=cid, description='Shared', stages=[
            dict(stage_id=42, stage_name='Highway'), dict(stage_id=2, stage_name='Entrance')])

    monkeypatch.setattr(api, 'repo', lambda: SimpleNamespace(scan_pick=scan))
    monkeypatch.setattr(setup_api, 'require_reader', lambda: (None, EMAIL, access))
    app = Flask(__name__)
    app.register_blueprint(api.setup_movement_api)
    return app.test_client(), calls, access


def test_scoped_command(workshop):
    client, calls, access = workshop
    body = dict(confirm_workshop=True, operation='TAKEDOWN', season_year=2026, stage_id=42, device_id='tablet',
                client_event_id=str(uuid4()), capture_method='HID_SCAN', captured_operator_email=EMAIL)
    for change in [dict(confirm_workshop=False), dict(operation='SETUP'), dict(stage_id=True), dict(capture_method='TOUCH_SELECT'),
                   dict(captured_operator_email='other@example.invalid'), dict(manager=True)]:
        assert client.post(URL, headers=HEADERS, json={**body, **change}).status_code == 403
    access['can_move_setup_assets'] = False
    assert client.post(URL, headers=HEADERS, json=body).status_code in (401, 403)
    assert not calls


def test_workshop_hid(workshop):
    pw = pytest.importorskip('playwright.sync_api')
    client, calls, _ = workshop
    with pw.sync_playwright() as engine:
        if not os.getenv('MSB_TEST_CHROMIUM') and not Path(engine.chromium.executable_path).exists():
            pytest.skip('Set MSB_TEST_CHROMIUM to run the browser fixture')
        browser = engine.chromium.launch(executable_path=os.getenv('MSB_TEST_CHROMIUM'))
        page = browser.new_page(viewport={'width': 820, 'height': 900}, service_workers='block')
        page.set_default_timeout(3500)

        def route(r):
            name = r.request.url.split('?')[0].split('/')[-1]
            if name == '12':
                target = URL[:-2] + '12?intent=verify-workshop'
                if 'intent=verify-workshop' not in r.request.url:
                    return r.abort()
                res = (client.post(target, headers=HEADERS, json=r.request.post_data_json)
                       if r.request.method == 'POST' else client.get(target + '&season_year=2026'))
                return r.fulfill(status=res.status_code, json=res.json)
            if name in ('68','144'):
                target = URL.rsplit('/',1)[0]+'/'+name
                res = (client.post(target, headers=HEADERS, json=r.request.post_data_json)
                       if r.request.method == 'POST' else client.get(target + '?season_year=2026'))
                return r.fulfill(status=res.status_code, json=res.json)
            if name == 'access':
                return r.fulfill(json=dict(access=dict(can_move_setup_assets=True, authenticated_email=EMAIL)))
            if name == 'materials':
                # Only the server-confirmed pick belongs in the live count.
                verified = any(call[2] == 12 and call[4] for call in calls)
                items = [dict(container_id=12, description='Other unit', route='IN_TRANSIT' if verified else 'VERIFY',
                              stops=[dict(stage_id=2, delivery_date='2026-12-30', reason='Scheduled')])]
                if any(call[4] for call in calls):
                    items.append(dict(container_id=68, description='Shared', route='IN_TRANSIT',
                                      manual=True, scan_picker_name='Test Handler',
                                      stops=[dict(stage_id=2, delivery_date='2026-12-30', reason='Scan')]))
                return r.fulfill(json=dict(materials=dict(session=dict(season_year=2026), items=items,
                                                         stages=[dict(stage_id=2, stage_name='Entrance')])))
            if name in ('setup_pick_list.js', 'setup_pick_mode.js', 'setup_pick_mode.css', 'setup_pick_list.css'):
                return r.fulfill(path=BASE / name)
            if name == '':
                return r.fulfill(path=BASE / 'pick_list.html')
            r.abort()

        def scan():
            page.keyboard.type('CONT:68')
            page.keyboard.press('Enter')

        page.route('**/*', route)
        page.goto('https://test.invalid/pick-list/?operation=TAKEDOWN')
        page.select_option('#scan-point', 'WORKSHOP')
        page.click('#start-pick-mode')
        scan()
        page.locator('dialog').wait_for()
        scan()
        page.click('dialog button:text("Cancel")')
        page.get_by_text('Cancelled · scan next', exact=False).first.wait_for()
        counter = page.locator('#pick-mode-containers-picked')
        assert counter.inner_text() == '0'
        assert len(calls) == 1 and calls[0][3] is None
        scan()
        page.click('dialog button:text("Add & Pick · Entrance")')
        page.get_by_text('Added and picked', exact=False).first.wait_for()
        assert len(calls) == 3 and calls[-1][:4] == (EMAIL, 2026, 68, 2)
        assert calls[-1][4] and calls[-1][5]
        page.locator('#td-sources').filter(has_text='Material Handler Override · 1').wait_for()
        assert counter.inner_text() == '1'
        # The tablet shortcut and summary cards must not issue movement commands.
        page.click('#td-view-transit')
        assert page.locator('.pick-record').count() == 1
        assert page.locator('.identity').inner_text() == 'C068'
        assert page.is_visible('#stop-pick-mode')
        page.click('#td-view-transit')
        assert page.locator('.pick-record').count() == 2
        page.click('#stop-pick-mode')
        page.click('button[data-route="IN_TRANSIT"]')
        assert page.locator('#pick-status-filter').input_value() == 'IN_TRANSIT'
        assert page.locator('.identity').inner_text() == 'C068'
        page.click('button[data-route=""]')
        assert page.locator('.pick-record').count() == 2
        verify = page.locator('#td-verify-list')
        assert not verify.is_visible()
        page.emulate_media(media='print')
        assert verify.is_visible()
        page.emulate_media(media='screen')
        page.click('#td-toggle-verify')
        assert verify.is_visible()
        page.click('#td-toggle-verify')
        assert not verify.is_visible()
        page.click('button[data-route="VERIFY"]')
        assert verify.is_visible()
        assert page.locator('.identity').inner_text() == 'C012'
        assert len(calls) == 3
        page.click('button[data-route=""]')
        page.select_option('#scan-point', 'WORKSHOP')
        page.click('#start-pick-mode')
        for action in ['Cancel', 'Confirm Workshop & Pick']:
            page.keyboard.type('CONT:12')
            page.keyboard.press('Enter')
            page.get_by_text('C012 · Scheduled · Verify location').wait_for()
            page.locator('dialog button').filter(has_text=action).click()
            if action == 'Cancel':
                page.get_by_text('Cancelled · scan next', exact=False).first.wait_for()
                assert counter.inner_text() == '1'
        page.get_by_text('Workshop confirmed and picked', exact=False).first.wait_for()
        page.locator('#pick-mode-containers-picked').filter(has_text='2').wait_for()
        assert len(calls) == 6 and calls[-1][:4] == (EMAIL, 2026, 12, 2)
        page.keyboard.type('CONT:12')
        page.keyboard.press('Enter')
        page.get_by_text('Already in transit', exact=False).first.wait_for()
        assert len(calls) == 6
        # Screenshot reproduction: enter an off-list C144 in the visible scanner
        # field, then confirm; preserve manual provenance instead of faking HID.
        page.fill('#movement-manual-input','CONT:144')
        page.click('#movement-manual-go')
        page.get_by_text('Add C144 to the Pick List?').wait_for()
        assert page.locator('dialog select').input_value() == '4'
        assert page.locator('dialog button:text("Add & Pick")').is_enabled()
        page.click('dialog button:text("Add & Pick")')
        page.get_by_text('Added and picked', exact=False).first.wait_for()
        assert calls[-1][:4] == (EMAIL,2026,144,4)
        assert calls[-1][-1] == 'MANUAL_ENTRY'
        browser.close()
