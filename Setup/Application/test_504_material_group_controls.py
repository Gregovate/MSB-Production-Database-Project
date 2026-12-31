"""#504 browser and completion contracts using synthetic data only."""
from pathlib import Path
import os
import pytest
from setup_scheduling_board_repository import takedown_completion

APP = Path(__file__).parent


def test_material_completion_distinguishes_explicit_empty_and_unresolved():
    def task(phase, units, explicit=False):
        result = dict(phase=phase, scheduled=True, units=units, issued_material_explicit=explicit,
                      reports=[dict(percent_done=100)])
        takedown_completion(result)
        return result
    assert not task('PANELS', [])['complete']
    assert task('PANELS', [], True)['complete']
    assert not task('OTHER', [dict(ready=False)], True)['complete']
    assert task('OTHER', [dict(ready=True)], True)['complete']
    assert not task('PANELS', [dict(container_id=None, ready=False)], True)['complete']


@pytest.mark.parametrize("container_id,description", [(34, "Arch Trailer"), (131, "Antenna Trailer"), (186,"Lollipop Trailer")])
def test_group_pack_scanner_browser(container_id, description):
    pw = pytest.importorskip('playwright.sync_api')
    with pw.sync_playwright() as engine:
        executable = os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(executable).exists():
            pytest.skip('Chromium unavailable')
        browser = engine.chromium.launch(executable_path=executable)
        page = browser.new_page(viewport={'width':820, 'height':900})
        page.set_default_timeout(4000)
        page.set_content('''<dialog><h2>Trailer work</h2><div data-fields></div>
            <p role="alert"></p><button type="button" data-close>Close</button></dialog>''')
        page.add_script_tag(path=APP/'setup_pack_scanner.js')
        page.evaluate("""({containerId,description}) => {
            const dialog=document.querySelector('dialog'),get=q=>document.querySelector(q);
            const stage1={stage_id:25,stage_name:'Racing Arches'},stage2={stage_id:4,stage_name:'Food Collection'};
            const u={container_id:containerId,description,state:'NEW',kit:false,expected:[
                {id:101,name:'Race A',stages:[stage1]}, {id:102,name:'Race B',stages:[stage1]},
                {id:103,name:'Food A',stages:[stage2]}],seen:[],holds:[],unexpected:[],revision:0,
                pack_groups:[{...stage1,display_ids:[101,102]},{...stage2,display_ids:[103]}]};
            const tasks=[{task_id:1,...stage1,scheduled:true,captain_person_id:2,units:[u]},
                         {task_id:2,...stage2,scheduled:true,captain_person_id:2,units:[u]}];
            window.writes=[];
            window.openPack=(tid,scanned=false,manager=true)=>{
                get('h2').textContent=description+' work';dialog.showModal();
                get('[data-close]').onclick=()=>dialog.close();
                openPackingScanner(tid,containerId,{dialog,fields:get('[data-fields]'),error:get('[role=alert]'),get,
                    getBoard:()=>({tasks,stages:[stage1,stage2]}),manager,access:{captain_person_id:manager?2:3},
                    canWrite:true,esc:x=>String(x),code:n=>'C'+String(n).padStart(3,'0'),
                    unitText:x=>x.state,current:()=>true,year:2026,containerScanned:scanned,
                    tdFieldSave:async(year,t,action,data)=>{
                        writes.push({year,task_id:t.task_id,action,...data});
                        if(action==='BEGIN_CHECK')u.state='OPEN';
                        if(action==='GROUP_CONFIRM')for(const g of data.groups)for(const id of g.display_ids)
                            if(!u.seen.includes(id))u.seen.push(id);
                        if(action==='SCAN'&&!u.seen.includes(data.display_id))u.seen.push(data.display_id);
                        if(action==='END_CHECK')u.state='CHECKED';
                        if(action==='READY'){u.state='READY';u.pickup_spot=data.notes;}
                        u.revision++;u.accurate=u.seen.length===u.expected.length;
                    },load:async()=>{},render:()=>{}});
            };
            openPack(1);
        }""", {"containerId": container_id, "description": description})
        # No group action until a physical Container scan establishes context.
        assert page.locator('[data-pack-groups]').is_visible()
        assert 'Scan the trailer first' in page.inner_text('[data-pack-groups]')
        assert not page.locator('[data-confirm-groups]').count()
        assert not page.evaluate('writes.length')
        page.fill('[data-scan]', f'CONT:{container_id}')
        page.press('[data-scan]', 'Enter')
        page.wait_for_selector('[data-confirm-groups]')
        page.click('[data-pack-groups] details:first-of-type summary')
        assert page.get_by_text('Race A', exact=False).first.is_visible()
        page.check('[data-group-stage="25"]')
        page.click('[data-confirm-groups]')
        page.wait_for_selector('[data-pack-groups]:has-text("2/2 confirmed")')
        assert page.evaluate('writes[1].groups') == [{'stage_id':25,'display_ids':[101,102]}]
        assert page.evaluate('writes[1].action') == 'GROUP_CONFIRM'
        assert page.evaluate('writes[1].container_id') == container_id
        assert not page.locator('[data-command="END_CHECK"]').count()
        page.click('[data-close]')
        page.evaluate('openPack(2,true)')
        assert page.locator('[data-group-stage="25"]').count()==0
        page.click('[data-select-groups]')
        page.click('[data-confirm-groups]')
        page.wait_for_selector('[data-command="END_CHECK"]')
        assert page.evaluate('writes[2].groups') == [{'stage_id':4,'display_ids':[103]}]
        page.click('[data-command="END_CHECK"]')
        page.wait_for_selector('[data-command="READY"]')
        assert page.evaluate('writes.map(w=>w.action)')==['BEGIN_CHECK','GROUP_CONFIRM','GROUP_CONFIRM','END_CHECK']
        page.select_option('[data-pickup-stage]','Food Collection')
        page.click('[data-command="READY"]')
        page.wait_for_selector('text=Pickup location')
        assert page.evaluate('writes.map(w=>w.action)')[-1]=='READY'
        browser.close()

def test_stage_keys_serialize_with_real_flask_provider(monkeypatch):
    """Exercise the catalog endpoint with real repository projection and Stage-less rows."""
    from contextlib import nullcontext
    from flask import Flask
    from setup_scheduling_board_repository import SetupSchedulingBoardRepository
    import setup_scheduling_board_api as api

    class Cursor:
        def execute(self, sql, params=()):
            self.sql = " ".join(sql.split())
        def fetchone(self):
            return dict(setup_session_id=2, season_year=2026, session_status="PLANNING")
        def fetchall(self):
            if self.sql.startswith("SELECT stage_id,container_id FROM ops.takedown_stage_material"):
                return [dict(stage_id=15, container_id=34), dict(stage_id=None, container_id=131)]
            if self.sql.startswith("SELECT t.stage_id,t.setup_task_id"):
                return [dict(stage_id=15, setup_task_id=1), dict(stage_id=None, setup_task_id=2)]
            if self.sql.startswith("WITH counts AS"):
                return [dict(stage_id=15, display_id=1), dict(stage_id=None, display_id=2)]
            return []

    r = SetupSchedulingBoardRepository("fixture")
    class Connection:
        def cursor(self, **kwargs):
            return nullcontext(Cursor())
    monkeypatch.setattr(r, "connect", lambda: nullcontext(Connection()))
    monkeypatch.setattr(api, "repo", lambda: r)
    monkeypatch.setattr(api, "require_reader", lambda: None)
    monkeypatch.setattr(api, "require_manager", lambda: None)
    app = Flask(__name__)
    app.register_blueprint(api.setup_scheduling_board_api)
    response = app.test_client().get("/api/setup/scheduling-board/takedown?season_year=2026&catalog=1")
    assert response.status_code == 200
    board = response.json["board"]
    assert board["stage_materials"] == {"15": [34], "unassigned": [131]}
    assert board["setup_tasks"]["unassigned"][0]["setup_task_id"] == 2
    assert board["stage_gaps"]["unassigned"][0]["display_id"] == 2
