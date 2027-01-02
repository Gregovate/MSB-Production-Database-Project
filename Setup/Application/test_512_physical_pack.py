"""GAL 2027-01-01 #512: physical Container pack is not a scheduled task."""
from pathlib import Path
from types import SimpleNamespace

import pytest
from flask import Flask
import setup_api
import setup_movement_api as api

APP = Path(__file__).parent

def test_physical_pack_command_contract(monkeypatch):
    calls = []
    reader = lambda: (None, 'captain@example.org', dict(can_read_setup=True, can_manage_setup=True))
    monkeypatch.setattr(setup_api, 'require_reader', reader)
    monkeypatch.setattr(api, 'require_reader', reader)
    monkeypatch.setattr(api, 'repo', lambda: SimpleNamespace(
        physical_pack_unit=lambda *args: dict(unit=dict(container_id=111), stages=[]),
        save_physical_pack=lambda *args: calls.append(args) or dict(unit=dict(container_id=111), stages=[])))
    app = Flask(__name__)
    app.register_blueprint(api.setup_movement_api)
    client = app.test_client()
    path = '/api/setup/movements/physical-pack/111'
    body = dict(season_year=2026, check_revision=0, action='BEGIN_CHECK',
                display_id=None, notes=None, container_capture_method='HID_SCAN')
    headers = {'X-MSB-Setup-Command':'1'}
    assert client.get(path+'?season_year=2026').headers['Cache-Control']=='no-store'
    assert client.post(path,json=body).status_code>=400
    def post(**changes):
        return client.post(path,json={**body,**changes},headers=headers)
    for changes in [dict(container_capture_method='MANUAL_ENTRY'),dict(task_id=42),
                    dict(check_revision=True),dict(action=[]),dict(action='SCAN'),
                    dict(action='CAPTAIN_COUNT',count_mode='BULK',counts={'LED':True}),
                    dict(action='CAPTAIN_COUNT',count_mode='BULK',counts={'LED':-1})]:
        assert post(**changes).status_code>=400
    assert not calls
    assert post().status_code==200
    assert post(action='CAPTAIN_COUNT',check_revision=1,count_mode='BULK',counts={'LED':8}).status_code==200
    assert calls[-1][:3]==(2026,111,'captain@example.org')
    assert calls[-1][3]['counts']=={'LED':8}

def test_physical_pack_shared_ledger_and_no_movement_writer():
    sql=(APP.parent/'Database'/'423_takedown_container_pack.sql').read_text()
    assert 'ops.takedown_pack_status' in sql
    assert 'ops.takedown_check_event' in sql and 'rev+1,NULL,op' in sql
    assert "op='READY' AND k.state='CHECKED' AND pack.accurate" in sql
    assert "op='END_CHECK' AND pack.accurate" in sql
    assert 'k.revision IS DISTINCT FROM rev' in sql
    assert 'p.scheduled' in sql and 'captain_or_manager' in sql
    assert 'ops.takedown_trailer_units' in sql
    assert 'INSERT INTO ops.setup_movement_event' not in sql
    assert 'INSERT INTO ops.takedown_plan' not in sql
    assert 'FROM PUBLIC' in sql and 'TO fieldwiring_app' in sql
    js=(APP/'setup_record_location.js').read_text()
    assert 'physical-pack/' in js and 'physicalPack:true' in js
    assert 'openPackingScanner(null,id' in js


@pytest.mark.parametrize("bulk",[False,True],ids=["C111-labelled","unlabelled-bulk"])
def test_unscheduled_container_browser(bulk):
    """Real Pack dialog verifies labelled scans or bulk counts without a task/movement."""
    import os
    pw=pytest.importorskip('playwright.sync_api')
    stage=dict(stage_id=4,stage_name='04-Food Collection-FC')
    ids=[653,678,681,726,736,745,1147,1148]  # verified actual C111 canonical assignment
    unit=dict(container_id=111,description='Eight LED lights',kit=False,revision=0,
              state='NEW',seen=[],expected=[dict(id=i,name=f'FC-SponsorSign {i}',stages=[stage]) for i in ids],
              bulk_groups=[dict(color='White',quantity=8,display_ids=ids)] if bulk else [],
              accurate=False,ready=False,scheduled=False,recorded_stage_id=4,
              holds=[],unexpected=[],pack_groups=[],kit_confirmed=False)
    session=dict(season_year=2026,active_flag=True,setup_session_id=2,session_status='PLANNING')
    posts=[]
    def reply(r):
        url=r.request.url.split('?')[0]
        if url.endswith('/record-location/'):
            return r.fulfill(path=APP/'record_location.html')
        if '/assets/' in url:
            return r.fulfill(path=APP/url.rsplit('/',1)[-1])
        if url.endswith('/access'):
            return r.fulfill(json=dict(access=dict(can_read_setup=True,can_manage_setup=True,
                can_move_setup_assets=True,authenticated_email='manager@example.org')))
        if url.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[session]))
        if url.endswith('/scheduling-board/takedown'):
            return r.fulfill(json=dict(board=dict(session=session,tasks=[],stages=[stage])))
        if url.endswith('/physical-pack/111'):
            if r.request.method=='POST':
                body=r.request.post_data_json
                posts.append(body)
                assert body['check_revision']==unit['revision']
                unit['revision']+=1
                if body['action']=='BEGIN_CHECK':unit['state']='OPEN'
                if body['action']=='SCAN':
                    assert not bulk and body['display_id'] in ids
                    unit['seen']=sorted(set(unit['seen']+[body['display_id']]))
                    unit['accurate']=unit['seen']==ids
                if body['action']=='CAPTAIN_COUNT':
                    unit['bulk_count_evidence']=dict(mode='BULK',counts=body['counts'])
                    unit['accurate']=body['counts']=={'White':8}
                if body['action']=='END_CHECK':unit['state']='CHECKED'
                if body['action']=='READY':
                    unit.update(state='READY',ready=True,pickup_spot=body['notes'])
            return r.fulfill(json=dict(unit=unit,stages=[stage],saved=True))
        assert r.request.method!='POST',url
        return r.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe=os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():pytest.skip('Chromium unavailable')
        browser=engine.chromium.launch(executable_path=exe)
        p=browser.new_page(service_workers='block',viewport=dict(width=768,height=1024))
        p.set_default_timeout(10000)
        p.route('**/*',reply)
        p.goto('https://test.invalid/setup/record-location/?season_year=2026')
        p.wait_for_selector('#movement-scanner-toggle:not([disabled])')
        p.evaluate("document.querySelector('#scan-preference').value='HID_SCAN';document.querySelector('#scan-preference').onchange()")
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=pack]')
        p.wait_for_selector('#running-mode')
        p.keyboard.type('CONT:111')
        p.keyboard.press('Enter')
        p.wait_for_selector('[data-scan]')
        p.wait_for_selector('text=Scan each Display')
        assert 'no scheduled assignment' in p.inner_text('[data-pack-assignment]')
        assert not p.locator('[data-command=END_CHECK]').count()
        if bulk:
            p.wait_for_selector('[data-captain-count]')
            p.fill('[data-captain-count]','7')
            p.click('[data-captain-bulk]')
            p.wait_for_selector('text=Count discrepancy')
            assert not p.locator('[data-command=END_CHECK]').count()
            p.fill('[data-captain-count]','8')
            p.click('[data-captain-bulk]')
        else:
            assert not p.locator('[data-captain-count]').count()
            for n,did in enumerate(ids,1):
                p.keyboard.type(f'DISP:{did}')
                p.keyboard.press('Enter')
                p.wait_for_selector(f'text={n} of 8 Displays scanned')
                if n<8:
                    assert not p.locator('[data-command=END_CHECK]').count()
            assert 'Choose an assignment to finish' not in p.inner_text('[data-stops]')
        p.click('[data-command=END_CHECK]')
        p.select_option('[data-pickup-stage]',stage['stage_name'])
        p.click('[data-command=READY]')
        p.wait_for_selector('text=Pickup location')
        expected_actions=['BEGIN_CHECK']+(['CAPTAIN_COUNT']*2 if bulk else ['SCAN']*8)+['END_CHECK','READY']
        assert [x['action'] for x in posts]==expected_actions
        assert all('task_id' not in x for x in posts)
        browser.close()
