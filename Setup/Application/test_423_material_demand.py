"""Takedown planning regression with physical identities and simulated API responses."""
from pathlib import Path
import os
import pytest
from setup_scheduling_board_repository import takedown_routes


def test_staging_not_delivery_and_override_preserves_demand():
    request = dict(container_id=68,stage_id=15,reason='Cords',delivery_date='2026-12-30',needed_date='2027-01-02')
    unit = dict(container_id=68,manual=False,current_stage_id=None,current_location_note=None,
                movement_status='RETURNED',last_movement_at='2026-11-03',location_code='HOME')
    def route(**fields):
        return takedown_routes([{**unit,**fields}],[request])[0]
    assert route()['route']=='WORKSHOP'
    assert route(movement_status=None)['route']=='VERIFY'
    assert route(movement_status='STAGED',current_location_note='Food Collection parking lot — west side')['route']=='PARK'
    assert route(movement_status='CONTAINER_MOVE',current_stage_id=15)['route']=='IN_PLACE'
    assert route(movement_status='CONTAINER_MOVE',current_stage_id=3)['route']=='PARK'
    assert len(route(**request,manual=True)['stops'])==2
    assert len(route(**request,manual=False)['stops'])==1
    assert takedown_routes([unit],[])==[]


def test_pick_to_manager_and_back():
    pw=pytest.importorskip('playwright.sync_api')
    root=Path(__file__).parent
    stage=dict(stage_id=15,stage_name='Church')
    session=dict(session_status='PLANNING',season_year=2026)
    u=dict(container_id=68,description='Power kit',needed_date=None,linked_stage_ids=[15],container_type_id=2,revision=0,manual=False,location_code='A-01',
           movement_status='RETURNED',last_movement_at='2026-11-20',current_stage_id=None,current_location_note=None)
    writes=[]
    def respond(r):
        key=r.request.url.split('?')[0].split('/')[-1]
        if key=='':
            return r.fulfill(path=root/('material_status.html' if 'material-status/' in r.request.url else 'pick_list.html'))
        if key.endswith(('.css','.js')):
            return r.fulfill(path=root/key) if (root/key).exists() else r.abort()
        if key=='materials':
            items=takedown_routes([dict(u),dict(container_id=10,description='Other',manual=False,movement_status=None,linked_stage_ids=[])],[],manager='manager=1' in r.request.url)
            return r.fulfill(json=dict(materials=dict(session=session,items=items,stages=[stage])))
        if r.request.method=='POST':
            d=r.request.post_data_json
            writes.append(d)
            if key=='takedown':
                u.update(d,manual=d['action']=='OVERRIDE')
                u['revision']+=1
                return r.fulfill(json={'saved':True})
            return r.fulfill(json={'movement':dict(asset_type='CONTAINER',asset_id=68,setup_movement_event_id=1,movement_action='PICKED')})
        return r.fulfill(json=dict(access=dict(authenticated_email='manager@example.invalid',can_manage_setup=True,can_move_setup_assets=True),
                      material_status=dict(session=session,items=[],unresolved_requirements=[],summary={})))
    with pw.sync_playwright() as engine:
        if not os.getenv('MSB_TEST_CHROMIUM') and not Path(engine.chromium.executable_path).exists():
            pytest.skip('Set MSB_TEST_CHROMIUM for full page review')
        browser=engine.chromium.launch(executable_path=os.getenv('MSB_TEST_CHROMIUM'))
        p=browser.new_page(service_workers='block')
        p.set_default_timeout(3000)
        p.route('**/*',respond)
        p.goto('https://test.invalid/pick-list/?season_year=2026&operation=TAKEDOWN')
        p.click('#td-manage')
        p.wait_for_selector('[data-unit="68"]')
        assert p.locator('.material-row').count()==2
        p.select_option('#stage-filter','15')
        assert p.locator('.material-row').count()==1
        p.select_option('#scene-filter','Container')
        assert p.locator('.material-row').count()==0
        p.select_option('#scene-filter','Kit')
        p.fill('#search-filter','C010')
        assert p.locator('.material-row').count()==0
        p.fill('#search-filter','C068')
        assert p.evaluate("document.querySelector('[data-unit]').getBoundingClientRect().right <= innerWidth")
        p.click('[data-unit="68"]')
        assert p.input_value('#override-destination')=='15'
        p.fill('#override-pick-by','2026-12-30')
        assert not p.is_visible('#override-needed-for')
        p.fill('#override-reason','Early delivery')
        p.click('#override-submit')
        p.get_by_text('Saved for Takedown',exact=False).wait_for()
        p.select_option('#status-filter','MANUAL')
        assert p.locator('.material-row').count()==1
        p.click('#production-report-button')
        p.wait_for_selector('.pick-record')
        assert 'needed_date' not in writes[0]
        p.select_option('#date-filter','2026-12-30')
        assert p.locator('.pick-record').count()==1
        assert not p.is_visible('.delayed-filter')
        p.select_option('#pick-status-filter','PARK')
        assert p.locator('.pick-record').count()==0
        p.select_option('#pick-status-filter','WORKSHOP')
        assert 'Early delivery' in p.inner_text('#pick-list')
        assert 'Workshop picks' in p.inner_text('#pick-list')
        p.select_option('#scan-point','WORKSHOP')
        p.click('#start-pick-mode')
        p.fill('#movement-manual-input','CONT:68')
        p.click('#movement-manual-go')
        p.wait_for_function("document.querySelector('#pick-mode-feedback').innerText.includes('PICKED FOR PARK')")
        assert [d['action'] if 'action' in d else d['movement_action'] for d in writes]==['OVERRIDE','TAKEDOWN_PICK']
        browser.close()


def test_arch_segments_prior_picks_and_shared_stages():
    def route(cid, stages, **kw):
        unit = dict(container_id=cid, manual=False, movement_status='PICKED',
                    last_movement_at='2026-11-02', **kw)
        reasons = [dict(container_id=cid, stage_id=stage) for stage in stages]
        return takedown_routes([unit], reasons, season_year=2026)[0]

    for cid in (151, 152, 153):
        assert route(cid, [1])['route'] == 'HOLD'
    assert route(72, [2])['route'] == 'VERIFY'
    assert route(72, [2], takedown_pick=True)['route'] == 'IN_TRANSIT'
    assert route(1, [1, 2])['route'] == 'SHARED'
    assert route(157, [2, 2])['route'] == 'VERIFY'
