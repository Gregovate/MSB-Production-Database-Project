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
        save_loader_scan=lambda *args: saved.append(args) or dict(revision=4),
        save_trailer_check=lambda *args: saved.append(args) or dict(revision=4),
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
    for invalid in ([],[1,1],[True],['1'],None):
        assert post(verified_display_ids=invalid).status_code >= 400
    access['can_manage_setup']=False
    assert post(verified_display_ids=[7,8]).status_code == 200
    path = '/api/setup/movements/workshop/80'
    assert post(verified_display_ids=[7,8]).status_code >= 400
    assert saved[0][:3] == (2026,80,'crew@example.org')
    # A physical missed receipt is a narrow movement action, not a manager role.
    from setup_movement_repository import MISSED_RECEIPT
    assert post(exception=MISSED_RECEIPT, observed_storage='RA02-B-01').status_code == 200
    assert post(exception='Unrecorded load', observed_storage='RA02-B-01').status_code >= 400
    assert post(observed_storage='RA02-B-01').status_code >= 400
    assert post(exception=MISSED_RECEIPT, observed_storage='').status_code >= 400
    path = '/api/setup/movements/trailer/80/scan'
    data = dict(season_year=2026,revision=3,display_id=670,action='SCAN',capture_method='HID_SCAN')
    assert post(action='READY').status_code >= 400
    assert post(display_id=True).status_code >= 400
    assert post(capture_method='MANUAL_ENTRY').status_code >= 400
    assert post(seen=[670]).status_code >= 400
    assert post().status_code == 200
    assert saved[-1] == (2026,80,'crew@example.org',3,670,'SCAN')
    data=dict(season_year=2026,revision=3,capture_method='HID_SCAN',action='GROUP_CONFIRM',
              groups=[dict(stage_id=5,display_ids=[7,8])])
    assert post().status_code == 200
    assert saved[-1] == (2026,80,'crew@example.org',3,'GROUP_CONFIRM',data['groups'])
    assert post(groups=[dict(stage_id=5,display_ids=[7,7])]).status_code >= 400
    assert post(task_id=42).status_code >= 400
    assert post(capture_method='MANUAL_ENTRY').status_code >= 400
    data.pop('groups'); data['action']='FINISH_TRAILER_PACK'
    assert post().status_code == 200
    assert saved[-1] == (2026,80,'crew@example.org',3,'FINISH_TRAILER_PACK',None)
    access['can_move_setup_assets']=False
    assert post().status_code >= 400


def test_workshop_scanner():
    pw = pytest.importorskip('playwright.sync_api')
    root = Path(__file__).parent
    posted, errors, loads = [], [], []

    holds = [dict(id=670,container=12)]
    progress = []
    partial = dict(container_id=80, seen=[7], scheduled_stages=[2], expected=[
        dict(id=7, stages=[dict(stage_id=1, stage_name='Packed Stage')]),
        dict(id=8, stages=[dict(stage_id=2, stage_name='Next Stage')]),
        dict(id=9, stages=[dict(stage_id=3, stage_name='Unscheduled Stage')])])
    revision = 4
    def respond(route):
        nonlocal revision
        url = route.request.url.split('?')[0]
        if url.endswith('/record-location/'):
            return route.fulfill(path=root/'record_location.html')
        if '/assets/' in url:
            return route.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/seasons'):
            return route.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if url.endswith('/access'):
            return route.fulfill(json={'access': dict(can_move_setup_assets=True, authenticated_email='test@example.org')})
        if '/expected/' in url:
            return route.fulfill(json=dict(unit=dict(container_id=int(url.rsplit('/',1)[-1]),description='Packed unit',kit=False,expected=[])))
        if url.endswith('/state'):
            return route.fulfill(json=dict(state=dict(home_location_code='A-12',current_location_note='Workshop receiving',packing=partial)))
        if '/trailer/' in url:
            cid = int(url.split('/trailer/')[1].split('/')[0])
            if url.endswith('/scan'):
                data = route.request.post_data_json
                assert data['revision']==revision and cid==3
                if holds and data['display_id']==670:
                    assert data['action']=='SCAN' and 'source_id' not in data
                    holds.clear()
                revision += 1
                if data['action']=='REMOVE':
                    progress.remove(data['display_id'])
                elif data['display_id'] not in progress:
                    progress.append(data['display_id'])
            elif route.request.method == 'POST':
                if cid == 3:
                    assert route.request.post_data_json['verified_display_ids']==[670,729]
                loads.append(cid)
            return route.fulfill(json=dict(manager=True,unit=dict(container_id=cid,description='Kit',
                packing=dict(partial,container_id=cid) if cid==3 else None,ready=cid not in [3,81],received=cid==79,can_verify=cid==3,
                expected=[dict(id=670,name='East'),dict(id=729,name='West')],trailer_loaded=cid in loads,revision=revision,seen=progress,holds=holds,accurate=sorted(progress)==[670,729],home='A-12')))
        if '/workshop/' in url:
            cid = int(url.split('/')[-1])
            if route.request.method == 'POST':
                posted.append((cid,route.request.post_data_json))
            return route.fulfill(json=dict(manager=False,unit=dict(container_id=cid,description='Kit',
                packing=dict(partial,container_id=cid) if cid==81 else None,ready=cid!=81,received=any(i==cid for i,_ in posted),revision=4,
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
        p.wait_for_selector('#running-mode')
        assert p.is_disabled('#movement-mode')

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
        scan('CONT:3')
        p.wait_for_selector('#container-tool [data-stops]:has-text("1 of 3 packed")')
        p.click('[data-verify]')
        assert 'Previously scanned on C012' in p.inner_text('[data-wrong]')
        scan('DISP:670')
        p.wait_for_selector('[data-count]:has-text("1 of 2")')
        assert 'C012' not in p.inner_text('[data-wrong]')
        assert 'Earlier placement cleared' in p.inner_text('#container-tool [role=alert]')
        scan('DISP:999')
        p.wait_for_selector('[data-removed]')
        p.click('[data-close]')
        p.wait_for_selector('#movement-feedback:has-text("scan a Container")')
        assert loads==[80] and not posted
        scan('CONT:3')
        p.click('[data-verify]')
        p.wait_for_selector('[data-count]:has-text("1 of 2")')
        p.wait_for_selector('[data-removed="999"]')
        # A gloved tap on the title or list must not require refocusing the input.
        p.click('#tool-heading')
        scan('DISP:670')
        assert '1 of 2' in p.inner_text('#container-tool [data-count]')
        p.click('#container-tool .td-manifest div:first-child')
        scan('DISP:670')
        p.wait_for_selector('#container-tool [role=alert]:has-text("Duplicate")')
        assert p.is_disabled('[data-load-verified]')
        scan('DISP:999')
        p.locator('#container-tool [data-close]').focus()
        p.keyboard.type('https://test.invalid/scan/DISP/729')
        p.keyboard.press('Tab')
        p.wait_for_selector('[data-count]:has-text("2 of 2")')
        assert p.is_disabled('[data-load-verified]')
        p.click('[data-removed]')
        p.wait_for_selector('[data-load-verified]:enabled')
        p.focus('[data-load-verified]')
        scan('DISP:729')
        p.wait_for_selector('#container-tool [role=alert]:has-text("Duplicate")')
        assert loads==[80]
        p.click('[data-load-verified]')
        expect_home('Loaded on return trailer')
        scan('CONT:3')
        expect_home('Already loaded')
        assert loads==[80,3] and not posted
        p.click('#movement-scanner-toggle')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=receive]')
        p.wait_for_selector('#running-mode')
        assert p.is_disabled('#movement-mode')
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
        p.wait_for_selector('#container-tool p:has-text("Manager review required")')
        assert p.is_hidden('#workshop-home')
        assert 'Next stop · Next Stage' in p.inner_text('#container-tool [data-stops]')
        assert not p.locator('[data-receive]').count()
        p.click('[data-close]')
        p.wait_for_selector('#movement-feedback:has-text("scan a Container")')
        p.click('#movement-scanner-toggle')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=inquiry]')
        p.wait_for_selector('#running-mode')
        assert p.is_disabled('#movement-mode')
        scan('CONT:80')
        p.wait_for_selector('#container-tool:has-text("Last recorded · Workshop receiving")')
        assert 'Not ready for pickup' in p.inner_text('#container-tool [data-stops]')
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
    unit.update(ready=True,trailer_loaded=True,dedicated_trailer=True)
    with pytest.raises(SetupMovementConflictError,match='trailer itself'):
        load()
    unit['dedicated_trailer']=False
    assert load()['trailer_loaded']
    unit.update(received=True)
    with pytest.raises(SetupMovementConflictError):
        load()
    unit.update(received=False,revision=6)
    with pytest.raises(SetupMovementConflictError):
        load()
    conn.commit.assert_not_called()


def test_loader_verification_requires_current_exact_manifest():
    """Bypassing the browser cannot waive conflicts or supply partial scans."""
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository, SetupMovementConflictError
    repo = SetupMovementRepository('fixture')
    conn = MagicMock()
    repo.write_connect = MagicMock()
    repo.write_connect.return_value.__enter__.return_value = conn
    unit = dict(ready=False,received=False,trailer_loaded=False,revision=0,home='A',
                expected=[dict(id=7),dict(id=8)],seen=[7,8],accurate=True,can_verify=True)
    repo._receiving_unit = MagicMock(return_value=unit)
    def load(ids):
        return repo.receive_workshop(2026,3,'loader@example.org',uuid4(),'HID_SCAN','tablet',
                                     0,'A','',loading=True,verified_ids=ids)
    for ids in ([],[7],[7,7],[7,9],[7,8,9]):
        with pytest.raises(SetupMovementConflictError):
            load(ids)
    unit['accurate']=False
    with pytest.raises(SetupMovementConflictError):
        load([7,8])
    unit['accurate']=True
    unit['can_verify']=False
    with pytest.raises(SetupMovementConflictError):
        load([7,8])
    conn.commit.assert_not_called()
    unit['can_verify']=True
    repo._receiving_unit.side_effect=[unit,dict(unit,ready=True,verified_load=True,trailer_loaded=True)]
    repo._one=MagicMock(return_value=dict(duplicate_event=False))
    assert load([8,7])['trailer_loaded']
    assert conn.cursor.return_value.__enter__.return_value.execute.call_args.args[1][-1]=='TAKEDOWN | TRAILER_LOAD | 0 | VERIFIED | 7,8'
    conn.commit.assert_called_once()

@pytest.mark.parametrize("cid,description",[(34,"Arch Trailer"),(131,"Antenna Trailer"),(186,"Lollipop Trailer")])
def test_direct_trailer_loading(cid,description):
    """A physical dedicated trailer scan opens groups, not ordinary transfer."""
    pw=pytest.importorskip('playwright.sync_api')
    root=Path(__file__).parent
    writes,errors=[],[]
    unit=dict(container_id=cid,description=description,dedicated_trailer=True,
              seen=[],expected=[dict(id=7,name='First'),dict(id=8,name='Second'),dict(id=9,name='Loose')],
              pack_groups=[dict(stage_id=4,stage_name='Food Collection',display_ids=[7]),
                           dict(stage_id=25,stage_name='Racing Arches',display_ids=[8])],
              ready=False,received=False,trailer_loaded=False,revision=0,holds=[],
              accurate=False,can_verify=True,state='NEW',home='A')
    def route(r):
        url=r.request.url.split('?')[0]
        if url.endswith('/record-location/'): return r.fulfill(path=root/'record_location.html')
        if '/assets/' in url: return r.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if url.endswith('/access'):
            return r.fulfill(json={'access':dict(can_move_setup_assets=True,authenticated_email='fixture@example.org')})
        if '/trailer/' in url:
            if r.request.method=='POST':
                assert url.endswith('/scan'), 'Dedicated trailer must never record a general trailer load'
                data=r.request.post_data_json
                assert data['revision']==unit['revision']
                writes.append(data)
                if data['action']=='GROUP_CONFIRM':
                    for g in data['groups']: unit['seen'].extend(g['display_ids'])
                    unit['revision']+=len(data['groups'])
                    unit['state']='OPEN'
                elif data['action']=='SCAN':
                    unit['seen'].append(data['display_id']); unit['revision']+=1
                elif data['action']=='FINISH_TRAILER_PACK':
                    assert unit['accurate']
                    unit['revision']+=1; unit['state']='CHECKED'
                unit['accurate']=sorted(unit['seen'])==[7,8,9]
            return r.fulfill(json=dict(manager=False,unit=unit))
        assert r.request.method!='POST'
        return r.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe=os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists(): pytest.skip('Chromium unavailable')
        browser=engine.chromium.launch(executable_path=exe)
        page=browser.new_page(service_workers='block',viewport=dict(width=820,height=1024))
        page.set_default_timeout(4000)
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.route('**/*',route)
        page.goto('https://test.invalid/setup/record-location/?season_year=2026')
        page.click('#movement-scanner-toggle')
        page.click('#choose-mode button[value=load]')
        page.wait_for_selector('#running-mode')
        def scan(code):
            page.keyboard.type(code);page.keyboard.press('Enter')
        scan(f'CONT:{cid}')
        page.wait_for_selector('[data-pack-groups]')
        assert not page.locator('[data-verify]').count()
        assert page.locator('[data-load-verified]').is_disabled()
        assert 'Loose' in page.inner_text('.td-manifest')
        assert 'First' not in page.inner_text('.td-manifest')
        page.check('[data-group-stage="4"]')
        page.click('[data-confirm-groups]')
        page.wait_for_selector('[data-count]:has-text("1 of 3")')
        assert writes[0]['groups']==[dict(stage_id=4,display_ids=[7])]
        page.click('[data-close]')
        page.wait_for_selector('#movement-feedback:has-text("scan a Container")')
        scan(f'CONT:{cid}')
        page.wait_for_selector('[data-count]:has-text("1 of 3")')
        page.click('[data-select-groups]')
        page.click('[data-confirm-groups]')
        page.wait_for_selector('[data-count]:has-text("2 of 3")')
        scan('DISP:9')
        page.wait_for_selector('[data-load-verified]:enabled')
        page.click('[data-load-verified]')
        page.wait_for_selector('#workshop-home:has-text("Trailer packing verified")')
        assert [w['action'] for w in writes]==['GROUP_CONFIRM','GROUP_CONFIRM','SCAN','FINISH_TRAILER_PACK']
        assert not errors, errors
        browser.close()


def test_integral_label_load_transaction():
    """C215 and DISP:668 are one object. The label produces one audited load."""
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository, SetupMovementConflictError
    repo = SetupMovementRepository('fixture')
    conn = MagicMock()
    repo.write_connect = MagicMock()
    repo.write_connect.return_value.__enter__.return_value = conn
    cursor = conn.cursor.return_value.__enter__.return_value
    unit = dict(container_id=215,ready=False,received=False,trailer_loaded=False,revision=0,home='A',
                expected=[dict(id=668,name='CF50')],seen=[],holds=[],accurate=False,can_verify=True,
                integral_display_id=668,single_label_load=True)
    checked = dict(unit,revision=1,seen=[668],accurate=True)
    loaded = dict(checked,ready=True,verified_load=True,trailer_loaded=True)
    repo._receiving_unit = MagicMock(side_effect=[unit,checked,loaded])
    repo._one = MagicMock(return_value=dict(duplicate_event=False))
    result = repo.receive_workshop(2026,215,'loader@example.org',uuid4(),'HID_SCAN','tablet',0,'A','',loading=True)
    assert result['trailer_loaded']
    commands=cursor.execute.call_args_list
    check=commands[-2]
    assert 'ops.takedown_scan_display' in check.args[0]
    assert check.args[1][2].adapted == dict(container_id=215,check_revision=0,display_id=668,action='SCAN')
    assert 'ops.record_setup_movement_event' in commands[-1].args[0]
    assert commands[-1].args[1][-1]=='TAKEDOWN | TRAILER_LOAD | 1 | VERIFIED | 668'
    conn.commit.assert_called_once()

    # A normal pallet with one removable Display is not eligible. Holds,
    # wrong items, missing identity and stale reviews likewise cannot bypass.
    for rejected in (dict(unit,integral_display_id=None,single_label_load=False),
                     dict(unit,holds=[dict(id=668,container=85)],single_label_load=False),
                     dict(unit,revision=1),dict(unit,seen=[999],single_label_load=False)):
        conn.commit.reset_mock()
        cursor.execute.reset_mock()
        repo._receiving_unit.side_effect=None
        repo._receiving_unit.return_value=rejected
        with pytest.raises(SetupMovementConflictError):
            repo.receive_workshop(2026,215,'loader@example.org',uuid4(),'HID_SCAN','tablet',0,'A','',loading=True)
        conn.commit.assert_not_called()
        assert not any('takedown_scan_display' in c.args[0] for c in cursor.execute.call_args_list)

    # A physical verification that changes identity during the write cannot commit.
    repo._receiving_unit.side_effect=[unit,dict(checked,integral_display_id=669)]
    with pytest.raises(SetupMovementConflictError,match='Integral Display'):
        repo.receive_workshop(2026,215,'loader@example.org',uuid4(),'HID_SCAN','tablet',0,'A','',loading=True)
    conn.commit.assert_not_called()


@pytest.mark.parametrize("mode", ["load", "receive"])
def test_integral_label_browser_one_scan(mode):
    """No physical or synthetic DISP: barcode is required on the integral object."""
    pw=pytest.importorskip('playwright.sync_api')
    root=Path(__file__).parent
    calls=[]
    unit=dict(container_id=215,description='FC lane flood CF50',ready=False,received=False,
              trailer_loaded=False,revision=0,home='A',expected=[dict(id=668,name='CF50')],
              seen=[],holds=[],accurate=False,can_verify=True,integral_display_id=668,single_label_load=True)
    def respond(r):
        url=r.request.url.split('?')[0]
        if url.endswith('/record-location/'): return r.fulfill(path=root/'record_location.html')
        if '/assets/' in url: return r.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if url.endswith('/access'): return r.fulfill(json={'access':dict(can_move_setup_assets=True,authenticated_email='loader@example.org')})
        if ('/trailer/' if mode=='load' else '/workshop/') in url:
            assert url.endswith('/215'), 'No second synthetic Display scan request'
            if r.request.method=='POST':
                data=r.request.post_data_json
                assert data['capture_method']=='HID_SCAN' and 'verified_display_ids' not in data
                calls.append(data)
                if mode=='load':
                    unit.update(ready=True,trailer_loaded=True,revision=1,seen=[668],accurate=True)
                else:
                    unit.update(received=True)
            return r.fulfill(json=dict(manager=False,unit=unit))
        return r.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe=os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists(): pytest.skip('Chromium unavailable')
        browser=engine.chromium.launch(executable_path=exe)
        page=browser.new_page(service_workers='block',viewport=dict(width=820,height=1024))
        page.set_default_timeout(4000)
        page.route('**/*',respond)
        page.goto('https://test.invalid/setup/record-location/?season_year=2026')
        page.click('#movement-scanner-toggle')
        page.click(f'#choose-mode button[value={mode}]')
        page.wait_for_selector('#running-mode')
        page.keyboard.type('CONT:215');page.keyboard.press('Enter')
        page.wait_for_selector('#workshop-home:has-text("' + ('Loaded on return trailer' if mode=='load' else 'Received at Workshop') + '")')
        if mode=='receive':
            assert 'Home · A' in page.inner_text('#workshop-home')
        assert len(calls)==1
        assert page.is_hidden('#container-tool')
        page.keyboard.type('CONT:215');page.keyboard.press('Enter')
        page.wait_for_selector('#workshop-home:has-text("' + ('Already loaded' if mode=='load' else 'Already received') + '")')
        assert len(calls)==1
        browser.close()


def test_integral_workshop_receipt_without_load():
    """An actual integral-object receipt does not invent a trailer loading scan."""
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository, SetupMovementConflictError
    repo = SetupMovementRepository('fixture')
    conn = MagicMock()
    repo.write_connect = MagicMock()
    repo.write_connect.return_value.__enter__.return_value = conn
    cur = conn.cursor.return_value.__enter__.return_value
    unit = dict(container_id=215,ready=False,received=False,trailer_loaded=False,revision=0,home='A',
                expected=[dict(id=668,name='CF50')],seen=[],holds=[],accurate=False,can_verify=True,
                integral_display_id=668,single_label_load=True)
    repo._one = MagicMock(return_value=dict(duplicate_event=False))
    repo._receiving_unit = MagicMock(side_effect=[unit,dict(unit,received=True)])
    result=repo.receive_workshop(2026,215,'loader@example.org',uuid4(),'HID_SCAN','tablet',0,'A','')
    assert result['received'] and not result['trailer_loaded']
    assert cur.execute.call_args_list[-1].args[1][-1]=='TAKEDOWN | WORKSHOP_RECEIPT | 0 | Received | INTEGRAL | 668'
    assert not any('takedown_scan_display' in c.args[0] for c in cur.execute.call_args_list)
    conn.commit.assert_called_once()
    conn.commit.reset_mock()
    repo._receiving_unit.side_effect=None
    repo._receiving_unit.return_value=dict(unit,holds=[dict(id=668,container=82)],single_label_load=False)
    with pytest.raises(SetupMovementConflictError,match='Manager review'):
        repo.receive_workshop(2026,215,'loader@example.org',uuid4(),'HID_SCAN','tablet',0,'A','')
    conn.commit.assert_not_called()


def test_missed_storage_receipt_transaction():
    """C093 may be reconciled by a non-manager with the actual storage location."""
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository, SetupMovementConflictError, MISSED_RECEIPT
    repo = SetupMovementRepository('fixture')
    conn = MagicMock()
    repo.write_connect = MagicMock()
    repo.write_connect.return_value.__enter__.return_value = conn
    cur = conn.cursor.return_value.__enter__.return_value
    unit = dict(container_id=93,ready=False,received=False,trailer_loaded=False,revision=0,home='A',
                receipt_without_release=True,expected=[],seen=[],holds=[],accurate=False,can_verify=False)
    repo._one = MagicMock(return_value=dict(duplicate_event=False))
    repo._storage_locations = MagicMock(return_value=['A','B'])
    repo._receiving_unit = MagicMock(side_effect=[unit,dict(unit,received=True,receipt_storage='B')])
    result=repo.receive_workshop(2026,93,'handler@example.org',uuid4(),'HID_SCAN','tablet',0,'A',MISSED_RECEIPT,observed_storage='B')
    assert result['received'] and not result['trailer_loaded'] and result['home']=='A'
    assert cur.execute.call_args_list[-1].args[1][-2:] == ('B','TAKEDOWN | WORKSHOP_RECEIPT | 0 | Exception: '+MISSED_RECEIPT+' | STORAGE')
    assert not any('takedown_scan_display' in c.args[0] for c in cur.execute.call_args_list)
    conn.commit.assert_called_once()
    conn.commit.reset_mock()
    repo._receiving_unit.side_effect=None
    repo._receiving_unit.return_value=unit
    with pytest.raises(SetupMovementConflictError,match='valid active storage location'):
        repo.receive_workshop(2026,93,'handler@example.org',uuid4(),'HID_SCAN','tablet',0,'A',MISSED_RECEIPT,observed_storage='INVALID')
    conn.commit.assert_not_called()
    repo._receiving_unit.return_value=dict(unit,receipt_without_release=False)
    with pytest.raises(SetupMovementConflictError,match='Packing evidence changed'):
        repo.receive_workshop(2026,93,'handler@example.org',uuid4(),'HID_SCAN','tablet',0,'A',MISSED_RECEIPT,observed_storage='B')
    conn.commit.assert_not_called()


def test_missed_storage_receipt_browser():
    """The physical label is sufficient and neither rack needs a barcode."""
    pw=pytest.importorskip('playwright.sync_api')
    root=Path(__file__).parent
    calls=[]
    unit=dict(container_id=93,description="Kits for inside Santa's Station",ready=False,
              received=False,trailer_loaded=False,revision=0,home='RA01-B-01',
              receipt_without_release=True,storage_locations=['RA01-B-01','RA01-C-01','RB02-C-02','Z-BLDG-C'])
    def respond(r):
        url=r.request.url.split('?')[0]
        if url.endswith('/record-location/'): return r.fulfill(path=root/'record_location.html')
        if '/assets/' in url: return r.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/seasons'):
            return r.fulfill(json=dict(seasons=[dict(season_year=2026, active_flag=True, setup_session_id=2, session_status='PLANNING')]))
        if url.endswith('/access'): return r.fulfill(json={'access':dict(can_move_setup_assets=True,authenticated_email='handler@example.org')})
        if '/workshop/' in url:
            assert url.endswith('/93')
            if r.request.method=='POST':
                data=r.request.post_data_json
                assert data['capture_method']=='HID_SCAN'
                assert data['observed_storage']=='RB02-C-02'
                calls.append(data)
                unit.update(received=True,receipt_storage=data['observed_storage'])
            return r.fulfill(json=dict(manager=False,unit=unit))
        return r.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe=os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists(): pytest.skip('Chromium unavailable')
        browser=engine.chromium.launch(executable_path=exe)
        page=browser.new_page(service_workers='block',viewport=dict(width=820,height=1024))
        page.set_default_timeout(4000)
        page.route('**/*',respond)
        page.goto('https://test.invalid/setup/record-location/?season_year=2026')
        page.click('#movement-scanner-toggle')
        page.click('#choose-mode button[value=receive]')
        page.wait_for_selector('#running-mode')
        page.keyboard.type('CONT:93');page.keyboard.press('Enter')
        page.wait_for_selector('[data-actual-storage]')
        assert 'RA01-B-01' in page.inner_text('#container-tool')
        assert not calls
        assert page.is_disabled('[data-store]')
        assert page.input_value('[data-storage-rack]')=='RA01'
        assert page.input_value('[data-actual-storage]')==''
        assert page.locator('[data-actual-storage] option').count()==3
        page.select_option('[data-storage-rack]','Z')
        assert page.locator('[data-actual-storage] option').count()==2
        assert page.locator('[data-actual-storage] option').last.get_attribute('value')=='Z-BLDG-C'
        page.select_option('[data-storage-rack]','RB02')
        assert page.is_disabled('[data-store]')
        assert page.locator('[data-actual-storage] option').count()==2
        page.select_option('[data-actual-storage]','RB02-C-02')
        assert page.is_enabled('[data-store]')
        page.click('[data-store]')
        page.wait_for_selector('#workshop-home:has-text("RB02-C-02")')
        assert 'Different from Home' in page.inner_text('#workshop-home')
        assert len(calls)==1
        page.keyboard.type('CONT:93');page.keyboard.press('Enter')
        page.wait_for_selector('#workshop-home:has-text("Already received")')
        assert len(calls)==1
        browser.close()


def test_inventory_review_load_preserves_captain_count_and_receipt():
    """A loader can record actual movement, never Captain count evidence."""
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository, SetupMovementConflictError
    repo=SetupMovementRepository('fixture')
    conn=MagicMock()
    repo.write_connect=MagicMock()
    repo.write_connect.return_value.__enter__.return_value=conn
    cur=conn.cursor.return_value.__enter__.return_value
    unit=dict(ready=False,received=False,trailer_loaded=False,revision=4,home='A',inventory_exception_allowed=False)
    repo._receiving_unit=MagicMock(return_value=unit)
    repo._one=MagicMock(return_value=dict(duplicate_event=False))
    args=(2026,44,'tom@example.org',uuid4(),'HID_SCAN','tablet',4,'A','')
    with pytest.raises(SetupMovementConflictError,match='usable manifest'):
        repo.receive_workshop(*args,loading=True,unverified_load=True)
    conn.commit.assert_not_called()
    # A missing Captain count may be recorded as transport, never verification.
    pending=dict(unit,inventory_exception_allowed=True)
    pending_loaded=dict(pending,trailer_loaded=True,unverified_load=True)
    repo._receiving_unit.side_effect=[pending,pending_loaded]
    result=repo.receive_workshop(*args,loading=True,unverified_load=True)
    assert not result['ready'] and result['trailer_loaded']
    assert cur.execute.call_args.args[1][-1]=='TAKEDOWN | TRAILER_LOAD | 4 | UNVERIFIED | Inventory review required | Captain inventory count pending'
    counted=dict(unit,inventory_exception_allowed=True,bulk_count_evidence={'counts':{'Red':7,'Green':8}})
    loaded=dict(counted,trailer_loaded=True,unverified_load=True)
    repo._receiving_unit.side_effect=[counted,loaded]
    result=repo.receive_workshop(*args,loading=True,unverified_load=True)
    assert not result['ready'] and result['trailer_loaded']
    assert cur.execute.call_args.args[1][-1]=='TAKEDOWN | TRAILER_LOAD | 4 | UNVERIFIED | Inventory review required | Captain counted: {"Green": 8, "Red": 7}'
    assert all('takedown_scan_display' not in x.args[0] for x in cur.execute.call_args_list)
    repo._receiving_unit.side_effect=[loaded,dict(loaded,received=True)]
    received=repo.receive_workshop(*args)
    assert received['received'] and not received['ready']
    assert cur.execute.call_args.args[1][-1]=='TAKEDOWN | WORKSHOP_RECEIPT | 4 | Received | UNVERIFIED_LOAD'


def test_inventory_exception_policy_uses_canonical_manifest():
    from unittest.mock import MagicMock
    from setup_movement_repository import SetupMovementRepository
    cur=MagicMock()
    base=dict(ready=False,verified_load=False,holds=[],integral_display_id=None,
              can_verify=True,seen=[],dedicated_trailer=False,state='NEW',
              trailer_loaded=False,received=False,expected=[dict(id=1)],bulk_items=[])
    def allowed(**changes):
        cur.fetchone.return_value=dict(base,**changes)
        return SetupMovementRepository._receiving_unit(cur,2026,44)['inventory_exception_allowed']
    assert not allowed()
    assert not allowed(can_verify=False,issue='Unresolved packing issue')
    assert allowed(bulk_items=[dict(id=1)],can_verify=False)
    assert allowed(expected=[],can_verify=False)
    assert allowed(bulk_count_evidence={'mode':'INVENTORY_EXCEPTION','counts':{'Actual items':3}})
    assert not allowed(dedicated_trailer=True,bulk_items=[dict(id=1)])
    assert not allowed(ready=True,bulk_items=[dict(id=1)])
    assert not allowed(integral_display_id=1,bulk_items=[dict(id=1)])


def test_bulk_captain_gate_and_inventory_exception_browser():
    pw=pytest.importorskip('playwright.sync_api')
    root=Path(__file__).parent
    writes=[]
    units={
        44:dict(description='Section A wraps',bulk_items=[dict(id=1,color='Red')],inventory_exception_allowed=True,can_verify=False,expected=[dict(id=1,name='Wrap')],packing_captains=[dict(name='Rick Hoffmann',stage='04-Food Collection-FC'),dict(name='Another Captain',stage='05-Stage')]),
        120:dict(description='Cones',bulk_items=[],inventory_exception_allowed=True,can_verify=False,expected=[]),
        14:dict(description='Labelled panels',bulk_items=[],inventory_exception_allowed=False,can_verify=True,expected=[dict(id=2,name='Panel')]),
    }
    def route(r):
        url=r.request.url.split('?')[0]
        if url.endswith('/record-location/'):return r.fulfill(path=root/'record_location.html')
        if '/assets/' in url:return r.fulfill(path=root/url.split('/')[-1])
        if url.endswith('/seasons'):return r.fulfill(json=dict(seasons=[dict(season_year=2026,active_flag=True,setup_session_id=2,session_status='PLANNING')]))
        if url.endswith('/access'):return r.fulfill(json=dict(access=dict(can_move_setup_assets=True,authenticated_email='tom@example.org')))
        if '/trailer/' in url:
            cid=int(url.split('/trailer/')[-1])
            if r.request.method=='POST':
                data=r.request.post_data_json
                assert cid in (44,120) and data['unverified_load'] is True and 'observed_count' not in data
                writes.append(cid)
            return r.fulfill(json=dict(unit=dict(container_id=cid,**units[cid],ready=False,received=False,
                revision=0,home='A',trailer_loaded=cid in writes,unverified_load=cid in writes),manager=True))
        return r.fulfill(json={})
    with pw.sync_playwright() as engine:
        exe=os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():pytest.skip('Chromium unavailable')
        browser=engine.chromium.launch(executable_path=exe)
        p=browser.new_page(service_workers='block',viewport=dict(width=820,height=1024))
        p.set_default_timeout(3000)
        p.route('**/*',route)
        p.goto('https://test.invalid/setup/record-location/?season_year=2026')
        p.click('#movement-scanner-toggle')
        p.click('#choose-mode button[value=load]')
        def scan(code):
            # Both mode selection and tool close complete asynchronously. A hidden
            # dialog alone does not mean the close handler has reset the scanner.
            p.wait_for_function("""() =>
                document.getElementById('movement-scanner-status').textContent.includes('Scanner ready') &&
                !document.getElementById('container-tool').open &&
                !document.getElementById('change-mode').disabled &&
                document.getElementById('movement-manual-input').value === '' &&
                !document.activeElement.matches('input, textarea, select, [contenteditable=true]')
            """)
            p.keyboard.type(code)
            p.keyboard.press('Enter')
        scan('CONT:44')
        p.wait_for_selector('#container-tool:has-text("Captain count pending")')
        assert 'Rick Hoffmann · 04-Food Collection-FC' in p.inner_text('#container-tool')
        assert 'Another Captain · 05-Stage' in p.inner_text('#container-tool')
        assert p.locator('[data-unusable-inventory]').count()==1
        assert not writes
        p.click('[data-close]')
        p.wait_for_selector('#container-tool',state='hidden')
        assert not writes
        scan('CONT:44')
        p.click('[data-unusable-inventory]')
        assert not p.locator('[data-observed-count]').count()
        p.click('[data-confirm-unverified]')
        p.wait_for_selector('#workshop-home:has-text("Inventory review required")')
        assert writes==[44]
        scan('CONT:14')
        p.wait_for_selector('[data-verify]')
        assert not p.locator('[data-unusable-inventory]').count()
        p.click('[data-close]')
        p.wait_for_selector('#container-tool',state='hidden')
        scan('CONT:120')
        p.wait_for_selector('#container-tool:has-text("No scheduled packing Captain found")')
        p.click('[data-unusable-inventory]')
        assert not p.locator('[data-observed-count]').count()
        p.click('[data-confirm-unverified]')
        p.wait_for_selector('#workshop-home:has-text("Inventory review required")')
        assert writes==[44,120]
        browser.close()

