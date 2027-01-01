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

    partial = dict(container_id=80, seen=[7], scheduled_stages=[2], expected=[
        dict(id=7, stages=[dict(stage_id=1, stage_name='Packed Stage')]),
        dict(id=8, stages=[dict(stage_id=2, stage_name='Next Stage')]),
        dict(id=9, stages=[dict(stage_id=3, stage_name='Unscheduled Stage')])])
    def respond(route):
        url = route.request.url.split('?')[0]
        if url.endswith('/record-location/'):
            return route.fulfill(path=root/'record_location.html')
        if '/assets/' in url:
            return route.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/seasons'):
            return route.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if url.endswith('/access'):
            return route.fulfill(json={'access': dict(can_move_setup_assets=True, authenticated_email='test@example.org')})
        if url.endswith('/locate/references'):
            return route.fulfill(json=dict(data_mode='postgres',format_version=1,revision=1,
                sources=dict(gpx=dict(sha256='test')),waypoints=[dict(id=1,label='A5-14/16',
                geometry=dict(type='Point',coordinates=[-87.7,43.75]))]))
        if url.endswith('/stages'):
            return route.fulfill(json=dict(stages=[dict(stage_name='04-Food Collection-FC'),dict(stage_name='02-Triangle-TR')]))
        if url.endswith('/state'):
            return route.fulfill(json={'state': dict(label='Sponsor signs',packing=partial)})
        if url.endswith('/container-contents'):
            contents.append(url)
            return route.fulfill(json={'container': dict(label='Sponsor signs', packing=partial, displays=[], reconciliation_allowed=True)})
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
        p.wait_for_selector('#movement-known-reference option[value="A5-14/16"]',state='attached')
        p.select_option('#movement-mode', 'park')
        p.wait_for_selector('#movement-known-reference option[value="04-Food Collection-FC"]',state='attached')
        assert 'A5-14/16' not in p.inner_text('#movement-known-reference')
        p.evaluate('''document.body.insertAdjacentHTML("afterbegin",'<div id="msb-preview-warning" style="position:fixed;bottom:0;height:60px">Test</div>')''')
        def scan(code):
            p.fill('#movement-manual-input', code)
            p.click('#movement-manual-go')
        scan('DISP:42')
        assert p.is_hidden('#movement-pending')
        p.fill('#movement-manual-input', 'cont:80')
        p.press('#movement-manual-input', 'Enter')
        p.wait_for_selector('#packing-progress:has-text("1 of 3 packed")')
        assert 'Next stop · Next Stage' in p.inner_text('#packing-progress')
        assert '1 left · Unscheduled' in p.inner_text('#packing-progress')
        assert not posted
        # A location-only move must never reserve a fixed footer or separate the action
        # from its evidence, even when the preview banner occupies the viewport bottom.
        assert p.locator('.record-dock').evaluate("e=>getComputedStyle(e).position==='static'")
        assert not p.locator('body.record-location-dock-visible').count()
        assert p.locator('.record-dock').evaluate(
            "e=>e.getBoundingClientRect().top-document.querySelector('#movement-review-location').getBoundingClientRect().bottom<=24")
        assert p.locator('#movement-record-here').is_visible()
        assert not p.locator('#movement-gps-candidate-buttons button').count()
        p.click('#movement-record-here')
        assert p.is_hidden('#movement-return-home')
        assert 'GPS' in p.inner_text('#movement-review-body')
        p.click('#movement-review-cancel')
        assert not posted
        p.click('#movement-record-here')
        p.click('#movement-review-confirm')
        p.wait_for_selector('#movement-pending', state='hidden')
        assert p.is_hidden('#packing-progress')
        assert posted[0]['gps_latitude'] == 43.75
        assert p.is_enabled('#movement-mode')
        p.click('#movement-gps-toggle')
        scan('CONT:80')
        p.wait_for_selector('#movement-pending')
        assert p.is_disabled('#movement-record-here')
        p.select_option('#movement-known-reference','04-Food Collection-FC')
        assert p.is_enabled('#movement-record-here')
        assert p.locator('.record-dock').evaluate("e=>getComputedStyle(e).position==='static'")
        p.click('.location-note-details summary')
        p.fill('#movement-location-note', 'Food Collection west lot')
        p.click('#movement-record-here')
        p.click('#movement-review-confirm')
        p.wait_for_selector('#movement-pending', state='hidden')
        assert 'gps_latitude' not in posted[1]
        assert posted[1]['destination_location_note']=='Park staging · 04-Food Collection-FC · Food Collection west lot'
        assert posted[1]['notes']=='TAKEDOWN | PARK_STAGING | park_stage=04-Food Collection-FC'
        assert not contents and len(posted) == 2
        for event in posted:
            assert event['movement_action'] == 'CONTAINER_MOVE'
            assert event['notes'].startswith('TAKEDOWN | PARK_STAGING')
            assert not event['unloaded_display_ids']
            assert 'reconciliation' not in event and 'destination_stage_id' not in event
        p.select_option('#movement-mode', 'normal')
        assert 'A5-14/16' in p.inner_text('#movement-known-reference')
        scan('CONT:80')
        p.wait_for_selector('#movement-pending')
        assert contents and 'Empty' in p.inner_text('#movement-unload-groups')
        assert p.locator('.record-dock').evaluate("e=>getComputedStyle(e).position==='fixed'")
        assert p.locator('body.record-location-dock-visible').count() == 1
        p.click('#packing-progress button:has-text("Record current location")')
        p.wait_for_selector('#packing-progress:has-text("Confirm the actual location")')
        assert p.input_value('#movement-mode')=='park' and len(posted)==2
        p.click('#packing-progress button:has-text("Cancel")')
        p.select_option('#movement-mode', '')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=cancel]')
        assert p.inner_text('#movement-scanner-toggle') == 'Start Scanner'
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=park]')
        p.wait_for_selector('#running-mode')
        assert p.is_disabled('#movement-mode')
        assert 'TAKEDOWN' in p.inner_text('#active-mode')
        # Stage-first, GPS off. No scheduled task at Triangle. Use the same
        # physical label twice and keep the partial packing history untouched.
        if p.inner_text('#movement-gps-toggle') == 'Stop GPS':
            p.click('#movement-gps-toggle')
        # A typed ID must behave like Use even with the handheld scanner running.
        for key in ('Enter', 'NumpadEnter', 'Go', 'Use'):
            p.select_option('#movement-known-reference', '02-Triangle-TR')
            field = p.locator('#movement-manual-input')
            field.fill('cont:1')
            if key == 'Use':
                p.click('#movement-manual-go')
            elif key == 'Go':
                field.evaluate('input => input.form.requestSubmit()')
            else:
                field.press(key)
            p.wait_for_selector('#park-review:enabled')
            assert 'CONT:1 → 02-Triangle-TR' in p.inner_text('#park-next-text')
            assert len(posted) == 2
            p.click('#movement-clear-pending')
        for count, stage in enumerate(('04-Food Collection-FC', '02-Triangle-TR'), start=2):
            p.select_option('#movement-known-reference',stage)
            assert 'Scan the Container or Kit now' in p.inner_text('#park-next-text')
            assert p.is_hidden('#park-review') and len(posted)==count
            p.keyboard.type('cont:002')
            p.keyboard.press('Enter')
            p.wait_for_selector('#park-review:enabled')
            assert 'CONT:2 → ' + stage in p.inner_text('#park-next-text')
            p.click('#park-review')
            assert stage in p.inner_text('#movement-review-body')
            p.click('#movement-review-cancel')
            assert len(posted)==count
            p.click('#park-review')
            p.click('#movement-review-confirm')
            p.wait_for_selector('#movement-pending',state='hidden')
            assert stage in p.inner_text('#movement-feedback')
            assert p.is_hidden('#park-next')
            assert posted[-1]['asset_id']==2 and posted[-1]['movement_action']=='CONTAINER_MOVE'
            assert posted[-1]['notes']=='TAKEDOWN | PARK_STAGING | park_stage='+stage
            assert not posted[-1]['unloaded_display_ids'] and 'reconciliation' not in posted[-1]
        assert posted[-1]['client_event_id'] != posted[-2]['client_event_id']
        for code in ('CONT:80', 'CONT:81'):
            p.keyboard.type(code)
            p.keyboard.press('Enter')
            p.wait_for_selector('#movement-pending')
            assert 'Empty' not in p.inner_text('#movement-pending')
            assert p.is_hidden('#choose-mode')
            p.click('#movement-clear-pending')
        p.click('#movement-scanner-toggle')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=normal]')
        p.wait_for_selector('#running-mode')
        assert p.is_disabled('#movement-mode')
        assert 'SETUP' in p.inner_text('#active-mode')
        assert len(posted) == 4
        assert not errors
        browser.close()


def test_inquiry_and_shared_pack_browser():
    """Inquiry has no movement side effects. Shared packs require task selection."""
    pw = pytest.importorskip("playwright.sync_api")
    root = Path(__file__).parent
    writes, errors = [], []
    unit = dict(container_id=80, description="Sponsor signs", kit=False, state="NEW",
                expected=[dict(id=7, name="Sponsor A",stages=[dict(stage_id=2,stage_name="Stage 2")]),
                          dict(id=8,name="Sponsor B",stages=[dict(stage_id=1,stage_name="Stage 1")])], seen=[], revision=0, accurate=False)
    tasks = [dict(task_id=i, stage_id=i, task_snapshot=dict(task_name="Panels"), stage_name="Stage "+str(i),
                  scheduled=True, plan_revision=2, units=[unit], work_date="2027-01-02", shift="AM")
             for i in (1, 2)]

    def respond(r):
        path = r.request.url.split('?')[0]
        if path.endswith('/record-location/'):
            return r.fulfill(path=root/'record_location.html')
        if '/assets/' in path:
            return r.fulfill(path=root/path.split('/')[-1])
        if path.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if path.endswith('/access'):
            return r.fulfill(json={'access': dict(can_read_setup=True, can_manage_setup=True, can_move_setup_assets=True)})
        if path.endswith('/state'):
            return r.fulfill(json=dict(state=dict(label='Sponsor signs',**history,packing=(
                dict(unit,scheduled_stages=[1,2]) if unit['seen'] else None))))
        if '/expected/' in path:
            return r.fulfill(json=dict(unit=unit))
        if path.endswith('/extra-materials'):
            return r.fulfill(json=dict(contents=[dict(material_name="Cord", expected_quantity=8)]))
        if path.endswith('/takedown'):
            return r.fulfill(json=dict(board=dict(session=dict(season_year=2026, session_status='PLANNING'), tasks=tasks, stages=[dict(stage_name='Food Collection'),dict(stage_id=3,stage_name='02-Triangle-TR')])))
        if r.request.method == 'POST':
            data = r.request.post_data_json
            writes.append((path.split('/')[-1], data.get('task_id'), data.get('action')))
            unit.update(state='OPEN', revision=unit['revision']+1)
            if data.get('action') == 'SCAN':
                unit['seen'].append(data['display_id'])
                unit['accurate']=len(unit['seen'])==2
            if data['action']=='END_CHECK':
                unit['state']='CHECKED'
            if data['action']=='READY':
                unit.update(state='READY',pickup_spot=data['notes'])
            return r.fulfill(json=dict(saved=True))
        r.fulfill(json={})

    with pw.sync_playwright() as engine:
        exe = os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():
            pytest.skip("Chromium unavailable")
        browser = engine.chromium.launch(executable_path=exe)
        p = browser.new_page(service_workers="block", viewport=dict(width=768,height=1024))
        p.set_default_timeout(3000)
        p.on("pageerror", lambda e: errors.append(str(e)))
        p.route("**/*", respond)
        p.goto('https://test.invalid/setup/record-location/?season_year=2026')
        def scan(mode):
            p.click('#movement-scanner-toggle')
            p.click('#choose-mode button[value='+mode+']')
            p.wait_for_selector('#running-mode')
            assert p.is_disabled('#movement-mode')
            p.keyboard.type('CONT:80')
            p.keyboard.press('Enter')
        def close():
            p.click('#container-tool [data-close]')
            p.wait_for_selector('#container-tool',state='hidden')
            p.click('#movement-scanner-toggle')
        history=dict(last_movement_at='2026-10-17T12:27:26Z',current_location_note='  ')
        scan('inquiry')
        p.wait_for_selector('li:text("Display 7 · Sponsor A")')
        assert p.is_hidden('.location-panel')
        assert 'Previous scan recorded — location unknown · ' in p.inner_text('#container-tool')
        assert 'No location recorded' not in p.inner_text('#container-tool')
        close()
        history.update(current_location_note='Food Collection')
        unit.update(kit=True)
        scan('inquiry')
        p.wait_for_selector('li:text("Cord · 8")')
        assert 'Last recorded · Food Collection' in p.inner_text('#container-tool')
        close()
        unit.update(kit=False)
        scan('pack')
        p.wait_for_selector('#container-tool button:text("Stage 2")')
        assert not writes
        assert 'Packing incomplete · 2 locations remaining' in p.inner_text('[data-stops]')
        p.click('#container-tool button:text("Stage 2")')
        p.wait_for_selector('#container-tool label:text("Scan each Display")')
        p.focus('#container-tool [data-note]')
        p.keyboard.type('DISP:7')
        assert p.input_value('#container-tool [data-note]')=='DISP:7'
        assert p.input_value('#container-tool [data-scan]')==''
        p.fill('#container-tool [data-note]','')
        p.click('#container-tool .td-manifest div:first-child')
        p.keyboard.type("DISP:7")
        p.keyboard.press("Enter")
        p.wait_for_selector('#container-tool:has-text("1 of 2 Displays scanned")')
        assert not p.locator('[data-command=END_CHECK]').count()
        p.click('[data-pause]')
        assert 'Next stop · Stage 1' in p.inner_text('[data-stops]')
        assert 'Stage 2 · 1/1 · Complete' in p.inner_text('[data-stops]')
        p.click('[data-resume]')
        assert p.locator('[data-scan]').evaluate('e=>e===document.activeElement')
        p.click('[data-pause]')
        close()
        # Assignment selection never implies a move. Only the recorded stop is marked.
        unit['recorded_stage_id']=1
        scan('inquiry')
        p.wait_for_selector('[data-recorded-stage]')
        assert 'Stage 1 · 0/1 · 1 left' in p.inner_text('[data-recorded-stage]')
        close()
        unit['recorded_stage_id']=2
        # A physical park scan can resume Pack without a second container scan.
        scan('park')
        p.click('#packing-progress button:has-text("Resume Packing")')
        p.wait_for_selector('#container-tool button:text("Stage 1")')
        assert p.input_value('#movement-mode')=='pack'
        assert p.is_hidden('#packing-progress')
        assert '1 of 2 packed' in p.inner_text('#container-tool [data-stops]')
        assert p.locator('[data-recorded-stage]').count()==1
        assert 'Stage 2 · 1/1 · Complete' in p.inner_text('[data-recorded-stage]')
        p.click('#container-tool button:text("Stage 1")')
        assert 'Selected assignment' in p.inner_text('[data-stops]')
        assert 'Stage 2' in p.inner_text('[data-recorded-stage]')
        assert len(writes)==2
        close()
        # Only one task is scheduled. A different unscheduled location still
        # owns the heading and never silently becomes the scheduled task.
        tasks[1]['scheduled']=False
        unit['recorded_stage_id']=3
        scan('pack')
        p.wait_for_selector('#container-tool [data-pack-assignment]')
        assert 'Last recorded Stage · 02-Triangle-TR' in p.inner_text('#container-tool h2')
        assert 'Stage 1' not in p.inner_text('#container-tool h2')
        assert 'Scheduled task · Stage 1' in p.inner_text('[data-pack-assignment]')
        assert '1 of 2 Displays scanned' in p.inner_text('#container-tool')
        p.click('[data-pause]')
        assert '02-Triangle-TR' in p.inner_text('#container-tool h2')
        assert len(writes)==2
        close()
        tasks[1]['scheduled']=True
        unit['recorded_stage_id']=None
        # The sole remaining Stage can be unscheduled. Do not infer a stop
        # from the display name when its assignment is missing or ambiguous.
        tasks[0]['scheduled']=False
        scan('pack')
        p.wait_for_selector('[data-stops]:has-text("More stops · none scheduled")')
        assert not p.locator('[data-recorded-stage]').count()
        assert 'Stage 1 · 0/1 · 1 left · Unscheduled' in p.inner_text('[data-stops]')
        close()
        tasks[0]['scheduled']=True
        stages=unit['expected'][1].pop('stages')
        scan('pack')
        p.wait_for_selector('[data-stops]:has-text("Next stop unknown")')
        assert 'DISP:8' in p.inner_text('[data-stops]')
        close()
        unit['expected'][1]['stages']=stages
        scan('pack')
        p.wait_for_selector('#container-tool button:text("Stage 1")')
        assert 'Stage 1 · 0/1 · 1 left' in p.inner_text('[data-stops]')
        assert p.is_hidden('#container-tool button:text("Stage 2")')
        assert 'Stage 2 · 1/1 · Complete' in p.inner_text('[data-stops]')
        p.click('#container-tool button:text("Stage 1")')
        p.wait_for_selector('#container-tool:has-text("1 of 2 Displays scanned")')
        assert 'No other stops' in p.inner_text('[data-stops]')
        p.focus('#container-tool [data-pause]')
        p.keyboard.type('DISP:8')
        p.keyboard.press('Enter')
        p.wait_for_selector('#container-tool button:text("End check")')
        assert 'No more packing stops' in p.inner_text('[data-stops]')
        assert not p.locator('[data-pause]').count()
        close()
        assert writes == [('field',2,'BEGIN_CHECK'),('field',2,'SCAN'),('field',1,'SCAN')]
        # A shared container requires a real choice. No keyboard or note needed.
        scan('pack')
        p.click('#container-tool button:text("Stage 1")')
        p.click('[data-command=END_CHECK]')
        p.wait_for_selector('[data-pickup-stage]')
        assert p.is_disabled('[data-command=READY]')
        p.select_option('[data-pickup-stage]',label='Food Collection')
        p.click('[data-command=READY]')
        p.wait_for_selector('#container-tool p:has-text("Pickup location")')
        assert unit['pickup_spot']=='Food Collection'
        close()
        # A single-Stage kit releases at the assigned Stage with one tap.
        tasks.pop()
        unit.update(kit=True,kit_confirmed=True,state='CHECKED',pickup_spot=None,seen=[],expected=[])
        scan('pack')
        p.wait_for_selector('[data-pickup-stage]')
        assert p.input_value('[data-pickup-stage]')=='Stage 1'
        p.click('#container-tool summary:has-text("Reopen check")')
        p.click('[data-command=REOPEN]')
        assert 'reason to reopen' in p.inner_text('#container-tool [role=alert]')
        p.click('[data-command=READY]')
        p.wait_for_selector('#container-tool p:has-text("Pickup location")')
        assert unit['pickup_spot']=='Stage 1'
        close()
        assert not errors
        browser.close()
