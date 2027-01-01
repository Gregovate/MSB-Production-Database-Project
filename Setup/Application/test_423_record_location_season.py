"""#504: January scanners use the authoritative show season and direct Stage observations."""
import os
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest


@pytest.mark.parametrize("query", ["", "?season_year=2027", "?season_year=2026"])
def test_direct_stage_scan_uses_active_show_season(query):
    pw = pytest.importorskip('playwright.sync_api')
    root = Path(__file__).parent
    reads, writes = [], []
    def respond(r):
        url = urlsplit(r.request.url)
        path = url.path
        if path.endswith('/record-location/'):
            return r.fulfill(path=root/'record_location.html')
        if '/assets/' in path:
            return r.fulfill(path=root/path.split('/')[-1])
        if path.endswith('/access'):
            return r.fulfill(json=dict(access=dict(can_read_setup=True, can_move_setup_assets=True,
                                                   authenticated_email='handler@example.org')))
        if path.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[
                dict(season_year=2027, active_flag=False, setup_session_id=None, session_status=None),
                dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING'),
                dict(season_year=2025, active_flag=False, setup_session_id=1, session_status='HISTORICAL_VERIFICATION')]))
        if path.endswith('/stages'):
            return r.fulfill(json=dict(stages=[dict(stage_id=4, stage_name='04-Food Collection-FC')]))
        if path.endswith('/state'):
            reads.append(parse_qs(url.query))
            # The unit is in the master catalog but has no previous movement at all.
            return r.fulfill(json=dict(state=dict(label='Direct trailer delivery',
                asset_id=144, asset_type='CONTAINER', movement_status=None, last_movement_event_id=None)))
        if path.endswith('/movements') and r.request.method == 'POST':
            writes.append(r.request.post_data_json)
            return r.fulfill(json=dict(movement=dict(asset_id=144, movement_action='CONTAINER_MOVE',
                                                     setup_movement_event_id=1)))
        return r.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe = os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip('Chromium unavailable')
        browser = engine.chromium.launch(executable_path=exe)
        page = browser.new_page(viewport=dict(width=768,height=900), service_workers='block')
        page.set_default_timeout(5000)
        page.route('**/*', respond)
        page.goto('https://test.invalid/setup/record-location/'+query)
        page.wait_for_function("document.getElementById('movement-season').value === '2026'")
        assert 'season_year=2026' in page.url
        assert page.locator('#movement-season option').all_text_contents() == [
            'Select show season…','2026 — Active']
        page.click('#movement-scanner-toggle')
        page.click('#choose-mode button[value=park]')
        page.wait_for_selector('#movement-known-reference option[value="04-Food Collection-FC"]', state='attached')
        page.select_option('#movement-known-reference','04-Food Collection-FC')
        page.keyboard.type('CONT:144')
        page.keyboard.press('Enter')
        page.wait_for_selector('#park-review:enabled')
        assert reads == [dict(season_year=['2026'],asset_type=['CONTAINER'],asset_id=['144'])]
        page.click('#park-review')
        page.click('#movement-review-confirm')
        page.wait_for_selector('#movement-pending',state='hidden')
        assert len(writes) == 1
        assert writes[0]['season_year'] == 2026
        assert writes[0]['movement_action'] == 'CONTAINER_MOVE'
        assert writes[0]['notes'].startswith('TAKEDOWN | PARK_STAGING')
        assert '04-Food Collection-FC' in writes[0]['destination_location_note']
        assert writes[0]['unloaded_display_ids'] == []
        assert 'reconciliation' not in writes[0]
        browser.close()
