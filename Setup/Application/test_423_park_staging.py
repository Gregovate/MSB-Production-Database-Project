"""#423 Record Location park observations are separate from contents and delivery."""
import os
from pathlib import Path

import pytest
from setup_scheduling_board_repository import takedown_routes


def test_staging_remains_a_park_move():
    unit = dict(container_id=80, movement_status="CONTAINER_MOVE", manual=False,
                last_movement_at="2026-12-30", current_stage_id=None, park_staging=True)
    demands = [dict(container_id=80, stage_id=4)]
    assert takedown_routes([unit], demands)[0]['route'] == 'PARK'
    assert not takedown_routes([unit], [])
    unit.update(park_staging=False, current_stage_id=4)
    assert takedown_routes([unit], demands)[0]['route'] == 'IN_PLACE'


def test_park_browser():
    pw = pytest.importorskip('playwright.sync_api')
    root = Path(__file__).parent
    posted, errors, contents = [], [], []

    def respond(route):
        url = route.request.url.split('?')[0]
        if url.endswith('/record-location/'):
            return route.fulfill(path=root/'record_location.html')
        if '/assets/' in url:
            return route.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/access'):
            return route.fulfill(json={'access': dict(can_move_setup_assets=True, authenticated_email='test@example.org')})
        if url.endswith('/state'):
            return route.fulfill(json={'state': dict(label='Sponsor signs')})
        if url.endswith('/container-contents'):
            contents.append(url)
            return route.fulfill(json={'contents': dict(label='Sponsor signs', displays=[], reconciliation_allowed=True)})
        if route.request.method == 'POST':
            posted.append(route.request.post_data_json)
            return route.fulfill(json={'movement': {}})
        route.fulfill(json={})

    with pw.sync_playwright() as engine:
        exe = os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip('Chromium unavailable')
        browser = engine.chromium.launch(executable_path=exe)
        p = browser.new_page(permissions=['geolocation'], geolocation=dict(latitude=43.75, longitude=-87.7),
                             service_workers='block', viewport=dict(width=820, height=1024))
        p.set_default_timeout(3000)
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.route('**/*', respond)
        p.goto('https://test.invalid/setup/record-location/?season_year=2026')
        p.select_option('#movement-mode', 'park')
        def scan(code):
            p.fill('#movement-manual-input', code)
            p.click('#movement-manual-go')
        scan('DISP:42')
        assert p.is_hidden('#movement-pending')
        scan('CONT:80')
        p.click('#movement-record-here')
        assert p.is_hidden('#movement-return-home')
        assert 'GPS' in p.inner_text('#movement-review-body')
        p.click('#movement-review-cancel')
        assert not posted
        p.click('#movement-record-here')
        p.click('#movement-review-confirm')
        p.wait_for_selector('#movement-pending', state='hidden')
        assert posted[0]['gps_latitude'] == 43.75
        assert p.is_enabled('#movement-mode')
        p.click('#movement-gps-toggle')
        scan('CONT:80')
        p.wait_for_selector('#movement-pending')
        assert p.is_disabled('#movement-record-here')
        p.click('.location-note-details summary')
        p.fill('#movement-location-note', 'Food Collection west lot')
        p.click('#movement-record-here')
        p.click('#movement-review-confirm')
        p.wait_for_selector('#movement-pending', state='hidden')
        assert 'gps_latitude' not in posted[1]
        assert 'Food Collection west lot' in posted[1]['destination_location_note']
        assert not contents and len(posted) == 2
        for event in posted:
            assert event['movement_action'] == 'CONTAINER_MOVE'
            assert event['notes'].startswith('TAKEDOWN | PARK_STAGING')
            assert not event['unloaded_display_ids']
            assert 'reconciliation' not in event and 'destination_stage_id' not in event
        p.select_option('#movement-mode', 'normal')
        scan('CONT:80')
        p.wait_for_selector('#movement-pending')
        assert contents and 'Empty' in p.inner_text('#movement-unload-groups')
        p.click('#movement-clear-pending')
        p.select_option('#movement-mode', 'park')
        p.click('#movement-scanner-toggle')
        p.keyboard.type('CONT:80')
        p.keyboard.press('Enter')
        p.wait_for_selector('#movement-pending')
        assert 'Empty' not in p.inner_text('#movement-pending')
        assert len(posted) == 2
        assert not errors
        browser.close()
