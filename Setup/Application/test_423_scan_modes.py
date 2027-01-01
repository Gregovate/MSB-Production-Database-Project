"""One scanner session from park staging to the physical return-trailer scan."""
import os
from pathlib import Path

import pytest


def test_shared_round_trip():
    pw = pytest.importorskip("playwright.sync_api")
    root = Path(__file__).parent
    stages = [dict(stage_id=i, stage_name=name) for i, name in [
        (4, '04-Food Collection-FC'), (2, '02-Triangle-TR'), (3, '03-Welcome Area-WA')]]
    unit = dict(container_id=2, description='Shared unit', state='OPEN', kit=False, revision=1,
                accurate=False, seen=[], expected=[dict(id=i, name=str(i), stages=[s])
                                                  for i, s in enumerate(stages, 1)])
    task = dict(**stages[0], task_id=48, scheduled=True, task_snapshot=dict(task_name='Panels'),
                plan_revision=1, units=[unit], work_date='2027-01-01', shift='PM')
    moves, checks, trailer, errors = [], [], [], []

    def respond(r):
        path = r.request.url.split('?')[0]
        if path.endswith('/record-location/'):
            return r.fulfill(path=root/'record_location.html')
        if '/assets/' in path:
            return r.fulfill(path=root/path.split('/')[-1])
        if path.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if path.endswith('/access'):
            return r.fulfill(json=dict(access=dict(can_manage_setup=True, can_move_setup_assets=True,
                                                   authenticated_email='test@example.org')))
        if path.endswith('/stages'):
            return r.fulfill(json=dict(stages=stages))
        if path.endswith('/state'):
            return r.fulfill(json=dict(state=dict(label=unit['description'])))
        if path.endswith('/movements'):
            data = r.request.post_data_json
            assert data['asset_id'] == 2 and data['movement_action'] == 'CONTAINER_MOVE'
            stage = next(s for s in stages if data['notes'].endswith('=' + s['stage_name']))
            moves.append(stage['stage_id'])
            unit['recorded_stage_id'] = moves[-1]
            return r.fulfill(json=dict(movement=dict(asset_id=2, movement_action='CONTAINER_MOVE',
                                                     setup_movement_event_id=len(moves))))
        if path.endswith('/takedown'):
            return r.fulfill(json=dict(board=dict(session=dict(season_year=2026), tasks=[task], stages=stages)))
        if path.endswith('/takedown/field'):
            data = r.request.post_data_json
            checks.append(data['action'])
            if data['action'] == 'SCAN':
                unit['seen'].append(data['display_id'])
                unit['accurate'] = len(unit['seen']) == 3
            if data['action'] == 'END_CHECK':
                unit['state'] = 'CHECKED'
            if data['action'] == 'READY':
                unit.update(state='READY', ready=True, pickup_spot=data['notes'])
            unit['revision'] += 1
            return r.fulfill(json=dict(saved=True))
        if '/trailer/' in path:
            trailer.append(r.request.method)
            return r.fulfill(json=dict(unit=dict(unit, trailer_loaded=r.request.method == 'POST')))
        r.fulfill(json={})

    with pw.sync_playwright() as engine:
        exe = os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip('Chromium unavailable')
        browser = engine.chromium.launch(executable_path=exe)
        p = browser.new_page(viewport=dict(width=768, height=900), service_workers='block')
        p.set_default_timeout(4000)
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.route('**/*', respond)
        p.goto('https://test.invalid/setup/record-location/?season_year=2026')

        def scan(label):
            p.keyboard.type(label)
            p.keyboard.press('Enter')

        def mode(value):
            p.click('#change-mode')
            p.click('#choose-mode button[value='+value+']')
            p.wait_for_selector('#change-mode:enabled')
            assert p.inner_text('#movement-scanner-toggle') == 'Stop Scanner'

        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=park]')
        p.wait_for_selector('#running-mode')
        p.click('#change-mode')
        scan('CONT:2')
        assert p.is_visible('#choose-mode') and not trailer and not moves
        p.click('#choose-mode button[value=cancel]')
        p.wait_for_selector('#change-mode:enabled')
        mode('inquiry')
        mode('park')
        mode('cancel')
        assert p.input_value('#movement-mode') == 'park'
        scan('CONT:2')
        for i, stage in enumerate(stages + [stages[0]]):
            p.wait_for_selector('#movement-pending')
            assert p.is_disabled('#change-mode')
            p.select_option('#movement-known-reference', stage['stage_name'])
            # Check before click, since Playwright scrolls targets into view.
            assert p.locator('#park-review').evaluate("""button => {
                const rect = button.getBoundingClientRect();
                return rect.top >= document.querySelector('.compact-status-shell').getBoundingClientRect().bottom
                    && rect.bottom <= document.querySelector('.record-dock').getBoundingClientRect().top;
            }""")
            assert len(moves) == i
            p.click('#park-review')
            p.click('#movement-review-confirm')
            p.wait_for_selector('#park-actions')
            assert moves[-1] == stage['stage_id']
            if i == 0:
                p.click('#park-move')
                continue
            p.click('#park-pack')
            p.wait_for_selector('#container-tool [data-scan]')
            assert stage['stage_name'] in p.inner_text('#tool-heading')
            scan('DISP:'+str(i))
            p.wait_for_selector('#container-tool:has-text("' + str(i) + ' of 3 Displays scanned")')
            if i < 3:
                p.click('[data-pause]')
                p.click('[data-move-stage]')
        assert moves == [4, 2, 3, 4]
        assert unit['seen'] == [1, 2, 3]
        p.click('[data-command=END_CHECK]')
        p.click('[data-command=READY]')
        p.wait_for_selector('#container-tool:has-text("Pickup location")')
        p.click('#container-tool [data-close]')
        mode('load')
        assert not trailer
        assert p.is_hidden('#park-actions')
        assert p.input_value('#movement-manual-input') == ''
        assert checks == ['SCAN'] * 3 + ['END_CHECK', 'READY']
        scan('CONT:2')
        p.wait_for_selector('#workshop-home:has-text("Loaded on return trailer")')
        assert trailer == ['GET', 'POST']
        assert not errors
        browser.close()
