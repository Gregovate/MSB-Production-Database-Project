"""#423 protected Takedown planning: capability and full page browser fixtures."""
from pathlib import Path
import os
from types import SimpleNamespace

import pytest
from flask import Flask
import setup_scheduling_board_api as board_api
from setup_api import SetupCommandError


def test_manager_boundary(monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(board_api.setup_scheduling_board_api)
    posted = []
    monkeypatch.setattr(board_api, "repo", lambda: SimpleNamespace(plan_takedown=lambda *args: posted.append(args)))
    command = dict(operation="TAKEDOWN", season_year=2026, action="NETWORK_ALL")
    def deny():
        raise SetupCommandError("Manager only")
    monkeypatch.setattr(board_api, "require_manager", deny)
    def submit(data):
        return app.test_client().post("/api/setup/scheduling-board/takedown", json=data,
                                      headers={"X-MSB-Setup-Command":"1"}).status_code
    assert submit(command) == 403
    monkeypatch.setattr(board_api, "require_manager", lambda: (None, "manager@example.invalid", {}))
    assert submit(dict(command, operation="SETUP")) == 403
    assert not posted
    assert submit(command) == 200
    assert posted == [("manager@example.invalid",2026,command)]


def test_planning_save_returns_committed_board_without_replaying(monkeypatch):
    app = Flask(__name__)
    app.register_blueprint(board_api.setup_scheduling_board_api)
    posted = []
    result = {"tasks": [{"task_id": 5, "scheduled": True}]}
    class Repo:
        def plan_takedown(self, email, year, data):
            posted.append((email,year,data.copy()))
        def takedown_board(self, year):
            assert posted and year == 2026
            return result
    monkeypatch.setattr(board_api, "repo", Repo)
    monkeypatch.setattr(board_api, "require_manager", lambda: (None,"manager@example.invalid",{}))
    command=dict(operation="TAKEDOWN",season_year=2026,action="SCHEDULE",return_board=True)
    client=app.test_client()
    def post():
        return client.post("/api/setup/scheduling-board/takedown",json=command,
                           headers={"X-MSB-Setup-Command":"1"})
    response=post()
    assert response.json=={"saved":True,"board":result}
    assert response.headers["Cache-Control"]=="no-store"
    assert len(posted)==1 and "return_board" not in posted[0][2]
    def failed_read(*args):
        raise RuntimeError("fixture read failure")
    monkeypatch.setattr(Repo,"takedown_board",failed_read)
    response=post()
    assert response.status_code==200 and response.json=={"saved":True,"board_refresh_error":True}
    assert len(posted)==2 # no retry of either successful write


def test_board_browser():
    """Run the production HTML and scripts against local fixtures, with no live writes."""
    pw = pytest.importorskip("playwright.sync_api")
    root = Path(__file__).resolve().parent
    session = dict(season_year=2026,setup_session_id=11,active_flag=True,session_status="PLANNING")
    stage = dict(stage_id=15,source_count=4,stage_name="15-Church-Bells-CH",stage_key="CH")
    tasks = []
    writes = []
    board_reads = []
    inventory=[dict(container_id=80,description='Panels',kit=False,has_manifest=True),
               dict(container_id=202,description='Dedicated trailer',kit=False,has_manifest=False)]
    def board():
        return dict(session=session,stages=[stage],captains=[dict(person_id=4,display_name="Captain One")],tasks=tasks,
                    material_catalog_loaded=True,material_options=inventory,stage_materials={15:[80],"unassigned":[202]},
                    setup_tasks={15:[],"unassigned":[dict(setup_task_id=999,task_name="Stage-less Setup task",requires_display_material=True)]},
                    group_trailers=[
                        dict(container_id=34,description="Arch Trailer",seen=[],holds=[],pack_groups=[
                            dict(stage_id=15,stage_name=stage["stage_name"],display_ids=[22],displays=[dict(id=22,name="Panel 22")])]),
                        dict(container_id=131,description="Antenna Trailer",seen=[],holds=[],pack_groups=[])])
    def route(r):
        path = r.request.url.split("?")[0].split("/")[-1]
        if not r.request.url.startswith("https://test.invalid/"):
            return r.abort()
        if path.endswith((".css",".js",".html")):
            return r.fulfill(path=root / path)
        if path=='field':
            from setup_scheduling_board_repository import takedown_completion
            data=r.request.post_data_json
            t=next(t for t in tasks if t['task_id']==data['task_id'])
            unit=t.setdefault('units',[dict(container_id=80,description='Panels',state='NEW',kit=False,
                expected=[dict(id=22,name='Panel 22'),dict(id=23,name='Panel 23')],seen=[],unexpected=[],revision=0,ready=False)])[0]
            t.setdefault('reports',[])
            action=data['action']
            if action=='STAFF':
                t['planned_count']=data['headcount']
            elif action in ('REPORT','REPORT_UNSCHEDULED_NETWORK'):
                if action=='REPORT_UNSCHEDULED_NETWORK':
                    assert not t.get('scheduled') and t['phase']=='NETWORK'
                    assert data['report_revision']==(t['reports'][-1]['report_id'] if t['reports'] else 0)
                    t['units']=[]
                t['reports'].append(dict(**data,reporter_name='Captain One',report_id=len(t['reports'])+1))
                t['reports'][-1]['percent_done']=int(data['percent_done'])
            elif action=='BEGIN_CHECK':
                unit['state']='OPEN'
            elif action=='SCAN':
                assert data['display_id'] in (22,23,339)
                if data['display_id']==339:
                    unit['unexpected']=[dict(id=339,name='SledPanel',home=12)]
                if data['display_id'] not in unit['seen']:
                    unit['seen'].append(data['display_id'])
                unit.update(accurate=set(unit['seen'])=={22,23})
            elif action=='REMOVE':
                assert data['display_id']==339 and data.get('notes') is None
                unit['seen'].remove(339)
                unit['unexpected']=[]
            elif action=='END_CHECK':
                unit['state']='CHECKED'
            elif action=='READY':
                assert data['notes']==stage['stage_name']+' · North end'
                unit.update(ready=True,state='READY',pickup_spot=data['notes'])
            takedown_completion(t)
            return r.fulfill(json={'saved':True})
        if path in ('resources','resource-catalog'):
            return r.fulfill(json={'resources':[dict(setup_resource_id=10,resource_name='Boom lift',resource_type='Lift',active_flag=True)]})
        if path == "takedown":
            if r.request.method == "POST":
                data = r.request.post_data_json
                writes.append(data)
                if data["action"] == "NETWORK_ALL":
                    tasks.append(dict(**stage,task_id=3,phase="NETWORK",staffing_class="TECHNICIAN",active=True,task_name="Remove network cables",
                                      revision=1,plan_revision=0,crew=1))
                elif data["action"] == "CONTROLLERS":
                    tasks.append(dict(**stage,task_id=4,phase="CONTROLLERS",staffing_class="TECHNICIAN",
                                      active=True,task_name="Remove controllers",revision=1,plan_revision=0))
                elif data["action"] == "PAIR":
                    for i,phase in enumerate(["CORDS","PANELS"],1):
                        tasks.append(dict(**stage,task_id=i,phase=phase,active=True,task_name=phase.title(),
                                          revision=1,plan_revision=0,
                                          material_explicit=False,catalog_units=[inventory[0]] if phase=="PANELS" else [],
                                          automatic_units=[inventory[0]] if phase=="PANELS" else []))
                elif data["action"] == "EDIT":
                    t=next(t for t in tasks if t["task_id"]==data["task_id"])
                    t.update(resources=[dict(r, resource_name="Boom lift") for r in data["resources"]],equipment=data["equipment"])
                    if "material_ids" in data:
                        t["material_explicit"]=data["material_ids"] is not None
                        t["catalog_units"]=(t["automatic_units"] if data["material_ids"] is None else
                                            [u for u in inventory if u["container_id"] in data["material_ids"]])
                elif data["action"] == "REVIEW_MATERIALS":
                    from setup_scheduling_board_repository import takedown_completion
                    t=next(t for t in tasks if t["task_id"]==data["task_id"])
                    assert data["revision"]==t["revision"]
                    assert data["plan_revision"]==t["plan_revision"]
                    selected=data["material_ids"]
                    t["material_explicit"]=selected is not None
                    t["catalog_units"]=(t.get("automatic_units",[]) if selected is None else
                                        [u for u in inventory if u["container_id"] in selected])
                    if data["apply_issued"]:
                        assert t.get("scheduled")
                        t.update(issued_material_explicit=t["material_explicit"],units=t["catalog_units"])
                        takedown_completion(t)
                elif data["action"] == "PREREQUISITES":
                    t=next(t for t in tasks if t["task_id"]==data["task_id"])
                    assert data["revision"]==t["revision"]
                    t["revision"]+=1
                    t["prerequisites"]=[dict(d,stage_name=stage["stage_name"],
                        task_name=next(x["task_name"] for x in tasks if x["task_id"]==d["id"])) for d in data["prerequisites"]]
                elif data["action"] == "CATALOG_ORDER":
                    assert data["previous"]==[t["task_id"] for t in tasks]
                    tasks.sort(key=lambda t:data["rows"].index(t["task_id"]))
                elif data["action"] == "REORDER":
                    for pos,item in enumerate(data['rows'],1):
                        next(t for t in tasks if t['task_id']==item['id'])['shift_position']=pos
                elif data["action"] == "UNSCHEDULE":
                    next(t for t in tasks if t["task_id"]==data["task_id"]).update(scheduled=False)
                elif data["action"] == "SCHEDULE":
                    t = next(t for t in tasks if t["task_id"]==data["task_id"])
                    if data.get('headcount'):
                        t['planned_count']=int(data['headcount'])
                    t.update(scheduled=True,captain_person_id=int(data.get('captain_person_id') or 0) or None,work_date=data["work_date"],shift=data["shift"],
                             delivery_date=data["work_date"],task_snapshot=t.copy())
                return r.fulfill(json={"saved":True, **({"board":board()} if data.get('return_board') else {})})
            board_reads.append(r.request.url)
            return r.fulfill(json={"board":board()})
        if r.request.method != "GET":
            return r.abort()
        return r.fulfill(json=dict(version="V0.3.156-bulk-trailer-load",access=dict(can_read_setup=True,
            can_manage_setup=True,captain_person_id=4,authenticated_email="one@example.invalid"),seasons=[session],tasks=[],stages=[stage],
            board=dict(session=session,crews=[],tasks=[],work_days=[],dependencies=[],assignments=[],captain_candidates=[])))
    with pw.sync_playwright() as engine:
        if not os.getenv("MSB_TEST_CHROMIUM") and not Path(engine.chromium.executable_path).exists():
            pytest.skip("Set MSB_TEST_CHROMIUM for full page review")
        browser = engine.chromium.launch(executable_path=os.getenv("MSB_TEST_CHROMIUM"))
        p = browser.new_page()
        p.set_default_timeout(7000)
        p.route("**/*",route)
        p.goto("https://test.invalid/production.html?view=td-catalog")
        p.wait_for_selector('#td-catalog-view [data-td="PAIR"]')
        assert p.inner_text('[data-view="library"]') == "Reusable Setup Task Catalog"
        assert 'Save 3 missing tasks' in p.inner_text('#td-catalog-view')
        assert 'Setup records without a Stage' in p.inner_text('#td-catalog-view')
        assert not writes
        for action in ("NETWORK_ALL" ,"CONTROLLERS","PAIR"):
            p.click(f'#td-catalog-view [data-td="{action}"]')
            if action != "NETWORK_ALL":
                p.select_option("dialog[open] select[name=stage_id]","15")
            p.click("dialog[open] [type=submit]")
            p.wait_for_selector("dialog[open]",state="detached")
        assert p.locator('#td-catalog-view .library-stage .next-scope-group .library-task').count()==4
        p.click('#td-catalog-view [data-td="EDIT"][data-key="2"]')
        p.wait_for_selector('#td-resource-save:enabled')
        p.click('#td-resource-catalog-toggle')
        p.wait_for_selector('dialog[open] #setup-resource-catalog-select option[value="10"]',state='attached')
        p.click('dialog[open] #setup-resource-catalog-close')
        p.wait_for_selector('#td-resource-save:enabled')
        p.fill('#td-resource-search','boom')
        p.select_option('#td-resource-select','10')
        p.fill('#td-resource-quantity','2')
        p.select_option('#td-resource-requirement','PREFERRED')
        p.fill('#td-resource-notes','West access')
        p.click('#td-resource-save')
        p.fill('dialog[open] [name=equipment]','Retain old notes')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('dialog[open]',state='detached')
        assert writes[-1]['resources']==[dict(setup_resource_id=10,quantity_required=2,
                                               requirement_type='PREFERRED',notes='West access')]
        p.locator('#td-catalog-view [data-td-row="2"]:has-text("Boom lift × 2 (preferred) · West access")').wait_for()
        p.click('#td-catalog-view [data-td="EDIT"][data-key="2"]')
        p.wait_for_selector('#td-resource-save:enabled')
        assert p.input_value('#td-resource-quantity')=='2'
        p.keyboard.press('Escape')
        # Task details remain usable even if the hidden Setup details panel
        # was not initialized or was removed by navigation.
        p.evaluate("""() => {
            window.detachedSetupSections=['setup-resource-section','detail-dependencies'].map(id=>{
                const node=document.getElementById(id);
                if(!node)return null;
                const anchor=document.createComment(id);
                node.before(anchor);node.remove();return {node,anchor};
            });
        }""")
        p.click('#td-catalog-view [data-td="EDIT"][data-key="2"]')
        p.wait_for_selector('dialog[open] [data-materials]')
        assert p.is_visible('dialog[open] [name="task_name"]')
        assert p.is_visible('dialog[open] #td-resource-select')
        p.keyboard.press('Escape')
        p.evaluate("window.detachedSetupSections.filter(Boolean).forEach(({node,anchor})=>anchor.replaceWith(node))")
        # Manager edits physical material independent of resource and phase.
        assert 'material_ids' not in writes[-1]
        p.click('#td-catalog-view [data-td="MATERIAL"][data-key="2"]')
        assert not p.locator('dialog[open] [data-equipment]').count()
        assert 'Inherited from Setup' in p.inner_text('dialog[open] [data-issued]')
        p.check('dialog[open] [data-custom]')
        p.click('dialog[open] [data-material-remove="80"]')
        p.fill('dialog[open] [data-material-search]','C202')
        p.select_option('dialog[open] [data-material-options]','202')
        p.click('dialog[open] [data-material-add]')
        assert 'No active Display manifest' in p.inner_text('dialog[open] [data-selected]')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('dialog[open]',state='detached')
        assert writes[-1]['material_ids']==[202]
        p.wait_for_selector('[data-td-row="2"]:has-text("C202")')
        p.click('#td-catalog-view [data-td="MATERIAL"][data-key="2"]')
        p.uncheck('dialog[open] [data-custom]')
        assert 'C080' in p.inner_text('dialog[open] [data-selected]')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('dialog[open]',state='detached')
        assert writes[-1]['material_ids'] is None
        p.wait_for_selector('[data-td-row="2"]:has-text("C080")')
        hint=p.inner_text('#td-catalog-view [data-td-shortcuts]')
        assert 'Ctrl + drag' in hint and 'Shift + drag' in hint and 'must happen first' in hint
        # The same pointer gesture links the later task without moving either row.
        for key,first in [('Control',1),('Shift',3)]:
            p.keyboard.down(key)
            p.drag_and_drop('[data-td-row="2"] .next-task-main',f'[data-td-row="{first}"] .next-task-main')
            p.keyboard.up(key)
            name=next(t['task_name'] for t in tasks if t['task_id']==first)
            p.wait_for_selector(f'[data-td-row="2"] [data-td-requires]:has-text("{name}")')
            assert writes[-1]['action']=='PREREQUISITES' and writes[-1]['task_id']==2
            assert writes[-1]['prerequisites'][-1]['id']==first
            assert [t['task_id'] for t in tasks]==[3,4,1,2]
        p.click('#td-catalog-view [data-td="EDIT"][data-key="2"]')
        assert p.locator('dialog[open] [data-dep-index]').count()==2
        p.click('dialog[open] [data-dep-index="1"] [data-dep="up"]')
        p.click('dialog[open] [data-dep-index="0"] [data-dep="remove"]')
        assert 'Cords' in p.inner_text('dialog[open] [data-dep-index="0"]')
        p.keyboard.press('Escape')
        p.drag_and_drop('[data-td-row="2"]','[data-td-row="3"]')
        p.wait_for_function("document.querySelector('[data-td-row]').dataset.tdRow==='2'")
        assert writes[-1]['action']=='CATALOG_ORDER' and writes[-1]['rows']==[2,3,4,1]
        p.click('[data-td-row="2"] [data-td-nudge="1"]')
        p.wait_for_function("document.querySelector('[data-td-row]').dataset.tdRow==='3'")
        p.drag_and_drop('[data-td-row="2"]','[data-last]')
        p.wait_for_function("document.querySelectorAll('[data-td-row]')[3].dataset.tdRow==='2'")
        p.click('[data-td="COLLAPSE"]')
        assert not p.locator('#td-catalog-view .library-stage[open]').count()
        p.click('[data-td="EXPAND"]')
        p.fill('#td-catalog-view [data-query]','controllers')
        assert p.locator('#td-catalog-view .library-task').count()==1
        p.click('#td-catalog-view [data-td="CLEAR"]')
        assert p.locator('[data-view="schedule"]').inner_text()=='Setup Scheduling Board'
        assert p.locator('[data-view="td-board"]').inner_text()=='Takedown Scheduling Board'
        p.click('[data-view="td-board"]')
        p.set_viewport_size({'width':820,'height':900})
        p.click('[data-td-pane="tasks"]')
        p.wait_for_selector('#td-board-view .setup-board205-task-card')
        p.click('[data-td-pane="board"]')
        p.wait_for_selector('#td-board-view .setup-board205-grid')
        p.set_viewport_size({'width':1280,'height':900})
        # Empty technician rows and visible queue work with no prior technician assignment.
        p.click('#td-board-view [data-td="TECH_WORK"]')
        p.get_by_text("Technician · Controllers · Unassigned",exact=True).last.wait_for()
        p.get_by_text("Technician · Network cables · Rich",exact=True).last.wait_for()
        tech='[data-slot="2027-01-02"][data-crew="TECH"][data-shift="AM"]'
        p.wait_for_selector(tech+' [data-add-slot]')
        p.click(tech+' [data-add-slot]')
        assert [o.get_attribute('value') for o in p.locator('dialog[open] [name=choice] option').all()]==['3','4']
        p.click('dialog[open] [data-close]')
        before_reads=len(board_reads)
        p.drag_and_drop('#td-board-view aside [data-drag="3"]',tech)
        p.wait_for_selector(tech+' [data-drag="3"]')
        assert len(board_reads)==before_reads # committed POST redraw, no browser reload or stale GET
        assert writes[-1]["season_year"]==2026 and writes[-1]["work_date"]=="2027-01-02"
        assert writes[-1].get("captain_person_id") is None
        assert p.input_value('#td-board-view [data-td-work-type]')=='TECH'
        p.select_option('#td-board-view [data-td-work-type]','CREW')
        assert p.locator("#td-board-view aside .td-task").count()==2
        assert p.locator('[data-work-day]').count()==10
        assert not p.locator('[data-work-day="2027-01-03"]').count()
        p.wait_for_selector('[data-work-day="2027-01-02"] [data-drag="3"]')
        # Panels can be the first assignment. Never invent a matching cord assignment.
        before=len(writes)
        p.fill('#td-board-view [data-query]','Panels')
        p.click('aside [data-key="2"]')
        assert '15-Church-Bells-CH · Task 2' in p.inner_text('dialog[open] h2')
        p.fill('dialog[open] [name=work_date]','2027-01-08')
        p.select_option('dialog[open] [name=captain_person_id]','4')
        # Force the delayed year guard to run while this dialog is open.
        p.evaluate('setupYearGuardApplyDateInputs()')
        assert p.locator('dialog[open] [name=work_date]').evaluate('(el)=>el.checkValidity()')
        assert p.get_attribute('dialog[open] [name=delivery_date]', 'max')=='2027-12-31'
        assert p.evaluate('''() => {
            const el=document.createElement('input');
            el.type='date';
            document.body.append(el);
            setupYearGuardApplyDateInputs();
            el.value='2027-01-08';
            const blocked=!el.checkValidity();
            el.remove();
            return blocked;
        }''')
        p.fill('dialog[open] [name=headcount]','6')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector("dialog[open]",state="detached")
        p.wait_for_selector('[data-work-day="2027-01-08"] [data-drag="2"]')
        assert len(writes)==before+1 and writes[-1]['task_id']==2
        assert writes[-1]['staff_revision']==0
        assert 'Unscheduled prerequisite · Cords' in p.inner_text('[data-work-day="2027-01-08"] [data-drag="2"]')
        assert 'Planned crew incl. Captain · 6' in p.inner_text('[data-work-day="2027-01-08"] [data-drag="2"]')
        assert p.input_value('[data-count-for="2"]')=='6'
        assert not tasks[-2].get('scheduled')
        p.click('[data-work-day="2027-01-08"] [data-td="UNSCHEDULE"]')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('aside [data-drag="2"]')
        p.fill('#td-board-view [data-query]','')
        p.click('[data-slot="2027-01-01"][data-shift="PM"]')
        p.select_option('dialog[open] select[name="choice"]','1')
        p.click('dialog[open] [type=submit]')
        assert p.input_value('dialog[open] [name=work_date]')=='2027-01-01'
        assert p.input_value('dialog[open] [name=shift]')=='PM'
        p.select_option('dialog[open] [name=captain_person_id]','4')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector("dialog[open]",state="detached")
        assert writes[-1]['task_id']==1 and writes[-1]['season_year']==2026
        # Target real existing cells, including the empty opposite shift and a nested card.
        p.set_viewport_size({'width':1490,'height':1080})
        cell='[data-slot="2027-01-01"][data-crew="4"]'
        am=cell+'[data-shift="AM"]'
        pm=cell+'[data-shift="PM"]'
        p.wait_for_selector(pm+' [data-drag="1"]')
        p.click('aside [data-key="2"]')
        p.fill('dialog[open] [name=work_date]','2027-01-01')
        assert p.is_enabled('dialog[open] [type=submit]')
        p.select_option('dialog[open] [name=shift]','PM')
        assert p.is_enabled('dialog[open] [type=submit]')
        p.click('dialog[open] [data-close]')
        before_reads=len(board_reads)
        p.drag_and_drop(pm+' [data-drag="1"]',am)
        p.wait_for_selector(am+' [data-drag="1"]')
        assert len(board_reads)==before_reads
        p.click(pm+' [data-add-slot]')
        p.select_option('dialog[open] select[name="choice"]','2')
        p.click('dialog[open] [type=submit]')
        assert p.input_value('dialog[open] [name=shift]')=='PM'
        assert p.input_value('dialog[open] [name=captain_person_id]')=='4'
        p.click('dialog[open] [data-close]')
        p.drag_and_drop('aside [data-drag="2"]',pm)
        p.wait_for_selector(pm+' [data-drag="2"]')
        assert writes[-1]['shift']=='PM' and writes[-1]['captain_person_id']==4
        p.drag_and_drop(pm+' [data-drag="2"]',am+' [data-drag="1"] strong')
        p.wait_for_selector(am+' [data-drag="2"]')
        assert writes[-1]['shift']=='AM' and writes[-1]['captain_person_id']==4
        p.click(am+' [data-drag="2"] [data-step="-1"]')
        p.wait_for_selector(am+' article:first-of-type[data-drag="2"]')
        assert writes[-1]['action']=='REORDER'
        p.drag_and_drop(am+' [data-drag="2"]',am+' [data-drag="1"] strong')
        p.wait_for_selector(am+' article:first-of-type[data-drag="1"]')
        assert writes[-1]['action']=='REORDER'
        p.click(am+' [data-key="1"][data-td="UNSCHEDULE"]')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('aside [data-drag="1"]')
        assert p.locator(am+' [data-drag="2"]').count()==1
        pane='#td-board-view .setup-board205-board'
        p.eval_on_selector(pane,"e=>e.scrollTop=e.scrollHeight")
        p.wait_for_function("!document.querySelector('[data-current-day]').textContent.includes('DAY 1 ·')")
        assert p.eval_on_selector(pane,"e=>Math.abs(e.querySelector('.setup-board205-board-heading').getBoundingClientRect().top-e.getBoundingClientRect().top)<5")
        # Crew size belongs to a shift, and 100% never releases a unit.
        p.fill('[data-count-for="2"]','5')
        p.press('[data-count-for="2"]','Tab')
        p.wait_for_function("document.querySelector('[data-work-day] .td-staff')?.textContent.includes('5 volunteers')")
        # A second Captain's assignment should appear only when the filter is broadened.
        tasks.append(dict(**stage,task_id=80,phase='CUSTOM',active=True,scheduled=True,
                          captain_person_id=8,captain_display_name='Other Captain',work_date='2027-01-01',
                          shift='AM',task_snapshot=dict(task_name='Other work'),units=[],progress=0))
        tasks.append(dict(**stage,task_id=81,phase='CORDS',staffing_class='GENERAL',active=True,scheduled=True,
                          captain_person_id=4,work_date='2027-01-01',shift='AM',revision=1,plan_revision=1,
                          task_name='Missing kits',task_snapshot=dict(task_name='Missing kits'),units=[],catalog_units=[],
                          packing_required=True,progress=0,reports=[]))
        p.click('#td-board-view [data-td="WORK"]')
        captain='#td-execution [data-filter]'
        p.wait_for_selector('[data-job="2"]')
        assert p.input_value(captain)=='4'
        assert not p.locator('[data-job="80"]').count()
        # Explicit trailer entry point; an unscheduled trailer's groups remain visible.
        p.click('#td-execution [data-td-work-mode="TRAILERS"]')
        assert p.is_visible('[data-trailer="34"]')
        assert p.is_visible('[data-trailer="131"]')
        assert '15-Church-Bells-CH · 0/1 confirmed' in p.inner_text('[data-trailer="34"]')
        assert 'No scheduled packing task' in p.inner_text('[data-trailer="34"]')
        p.click('#td-execution [data-td-work-mode="GENERAL"]')
        assert p.is_visible('[data-job="81"] [data-review-materials]')
        assert 'Needs material review' in p.inner_text('[data-job="81"] summary')
        p.click('[data-job="81"] [data-review-materials]')
        p.wait_for_selector('[data-material-apply]')
        p.check('dialog[open] [data-custom]')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('[data-job="81"] summary:has-text("Scheduled")')
        assert writes[-1]['action']=='REVIEW_MATERIALS' and writes[-1]['material_ids']==[]
        assert not p.locator('[data-job="81"] [data-review-materials]').count()

        p.select_option(captain,'')
        p.click('#td-execution [data-reload]')
        p.wait_for_selector('[data-job="80"]')
        assert p.input_value(captain)==''
        p.select_option(captain,'4')
        p.click('[data-job="2"] summary')
        p.click('[data-job="2"] [data-report]')
        p.evaluate('setupYearGuardApplyDateInputs()')
        assert p.locator('#td-execution [name=actual_date]').evaluate('(el)=>el.checkValidity()')
        for field,value in [('actual_crew','4'),('hours','1'),('minutes','60'),('percent_done','100')]:
            p.fill(f'#td-execution [name="{field}"]',value)
        assert not p.locator('#td-execution [name=minutes]').evaluate('(el)=>el.checkValidity()')
        p.fill('#td-execution [name=minutes]','30')
        p.click('#td-execution [type=submit]')
        p.wait_for_selector('[data-job="2"] summary:has-text("awaiting packing")')
        assert p.is_visible('[data-state="PACK"]:not([open]) summary [data-pack]')
        p.click('[data-job="2"] summary')
        assert '1 hr 30 min' in p.inner_text('[data-job="2"]')
        p.click('[data-job="2"] [data-pack=""]')
        def scan(code):
            p.fill('[data-scan]',code)
            p.press('[data-scan]','Enter')
        scan('DISP:22')
        scan('CONT:81')
        assert not p.locator('[data-command]').count()
        p.get_by_role('button',name='Cancel',exact=True).click()
        p.click('[data-job="2"] [data-pack=""]')
        p.click('#td-execution dialog h2')
        p.keyboard.type('CONT:80')
        p.keyboard.press('Enter')
        p.wait_for_selector('[data-command="ISSUE"]')
        assert not p.locator('[data-command="END_CHECK"]').count()
        p.click('#td-execution .td-manifest div:first-child')
        p.keyboard.type('DISP:22')
        p.keyboard.press('Tab')
        p.get_by_text('1 of 2 Displays scanned',exact=True).wait_for()
        assert not p.locator('[data-command="END_CHECK"]').count()
        # The warning precedes even a long manifest. No exception note is needed.
        scan('DISP:339')
        remove=p.locator('[data-remove="339"]')
        remove.wait_for()
        assert remove.bounding_box()['y'] < p.locator('dialog .td-manifest').bounding_box()['y']
        assert 'C012' in p.inner_text('dialog [role=alert]:has([data-remove])')
        assert not p.locator('[data-command="END_CHECK"]').count()
        remove.click()
        remove.wait_for(state='detached')
        assert p.get_by_text('1 of 2 Displays scanned',exact=True).is_visible()
        assert p.locator('[data-scan]').evaluate('e=>e===document.activeElement')
        p.click('#td-execution [data-close]')
        p.click('[data-job="2"] summary')
        p.click('[data-pack="80"]')
        scan('CONT:80')
        scan('https://test.invalid/scan/DISP/23')
        p.click('[data-command="END_CHECK"]')
        p.wait_for_selector('[data-command="READY"]')
        assert 'awaiting pickup release' in p.inner_text('[data-job="2"] summary')
        assert p.input_value('[data-pickup-stage]')==stage['stage_name']
        p.click('dialog[open] summary:has-text("Add pickup details")')
        p.fill('[data-pickup-detail]','North end')
        p.click('[data-command="READY"]')
        p.wait_for_selector('[data-ready] summary:has-text("1 park-wide")')
        p.click('#td-execution [data-close]')
        assert p.is_visible('[data-ready] details[open] p:has-text("North end")')
        assert not p.locator('[data-job="2"]').count()
        p.check('#td-execution [data-completed]')
        assert 'Complete' in p.inner_text('[data-job="2"] summary')
        released=next(t for t in tasks if t['task_id']==2)['units'][0]
        released['trailer_loaded']=True
        p.click('#td-execution [data-reload]')
        p.wait_for_selector('[data-ready] summary:has-text("1 awaiting Workshop receipt")')
        assert '0 park-wide' in p.inner_text('[data-ready]')
        released['workshop_received']=True
        p.click('#td-execution [data-reload]')
        p.wait_for_selector('[data-ready] summary:has-text("1 awaiting Workshop receipt")',state='detached')
        assert '0 park-wide' in p.inner_text('[data-ready]')
        # Network removal is reportable from technician work without a plan.
        p.click('[data-view="td-board"]')
        p.wait_for_selector('[data-work-day="2027-01-02"] [data-drag="3"]')
        p.click('[data-work-day="2027-01-02"] [data-drag="3"] [data-td="UNSCHEDULE"]')
        p.click('dialog[open] [type=submit]')
        p.wait_for_selector('[data-work-day="2027-01-02"] [data-drag="3"]',state='detached')
        p.click('#td-board-view [data-td="WORK"]')
        p.wait_for_selector('#td-execution [data-td-work-mode="TECH"]')
        # Perform Work can still contain the prior rendered DOM while the new GET completes.
        # Wait for the committed count, not merely an already-present mode button.
        p.locator('#td-execution [data-count]').filter(has_text='1 unscheduled network tasks').wait_for()
        assert '1 unscheduled network tasks' in p.inner_text('#td-execution [data-count]')
        p.click('#td-execution [data-td-work-mode="TECH"]')
        p.wait_for_selector('[data-job="3"] [data-report]')
        assert p.input_value(captain)=='TECH'
        assert 'Network removal · no schedule required' in p.inner_text('#td-execution [data-work]')
        p.uncheck('#td-execution [data-completed]')
        p.click('[data-job="3"] [data-report]')
        p.fill('#td-execution [name="actual_date"]','2027-01-02')
        for field,value in [('actual_crew','1'),('hours','0'),('minutes','20'),('percent_done','100')]:
            p.fill(f'#td-execution [name="{field}"]',value)
        p.click('#td-execution dialog [type=submit]')
        p.wait_for_selector('#td-execution [data-job="3"]',state='detached')
        assert not next(t for t in tasks if t['task_id']==3)['scheduled']
        p.check('#td-execution [data-completed]')
        assert 'Complete' in p.inner_text('[data-job="3"]')
        p.click('#next-qc-work-tab')
        assert not p.is_visible('#td-execution')
        browser.close()


def test_shared_unit_reopening_and_unknown_assignments():
    from setup_scheduling_board_repository import takedown_completion
    shared = {"ready": True}
    other = {"ready": False}
    def complete(units, progress=100, phase="PANELS"):
        task = dict(phase=phase, scheduled=True, reports=[dict(percent_done=progress)], units=units)
        takedown_completion(task)
        return task["complete"]
    assert not complete([]) and not complete([{"ready": None}])
    assert complete([shared]) and not complete([shared, other])
    assert not complete([shared], 75)
    assert complete([shared], phase="CORDS")
    other["ready"] = True
    assert complete([shared, other])
    shared["ready"] = False
    assert not complete([shared]) and not complete([shared, other])
    assert complete([], phase="NETWORK")


def test_captain_picker_scope_and_stale_setup_choice():
    from unittest.mock import Mock
    from setup_scheduling_board_repository import (
        SetupSchedulingBoardRepository as Repository, SetupSchedulingBoardRepositoryError,
    )
    root = Path(__file__).parent
    sql = (root.parent / "Database/423_takedown_planning.sql").read_text()
    eligibility = sql.split("AS $eligible$")[1].split("$eligible$")[0]
    assert "p.active_flag AND r.active_flag" in eligibility
    assert "r.setup_role='CAPTAIN_CANDIDATE'" in eligibility
    assert "directus" not in eligibility and "email" not in eligibility
    assert (root / "setup_scheduling_board_repository.py").read_text().count(
        "JOIN ref.schedule_captain_ids() USING (person_id)") == 2
    cur = Mock()
    Repository._check_captain(cur, None)
    cur.execute.assert_not_called()
    cur.fetchone.return_value = None
    with pytest.raises(SetupSchedulingBoardRepositoryError):
        Repository._check_captain(cur, 42, 3)
    assert cur.execute.call_args.args[1] == (42, 3, 42)


def test_catalog_responsive_with_long_inherited_material_lists():
    """The production catalog must keep Material / Open in view, not clip wide rows."""
    pw = pytest.importorskip("playwright.sync_api")
    root = Path(__file__).resolve().parent
    session = dict(season_year=2026, setup_session_id=11, active_flag=True, session_status="PLANNING")
    # Synthetic large Stage, not a claim about actual Magic Igloo inventory.
    stage = dict(stage_id=26, source_count=40, stage_name="26-Magic Igloo-MI", stage_key="MI")
    materials = [dict(container_id=200+i, description=f"Fixture display storage container {i} " + "LongLabelWithoutSpaces"*5,
                      kit=i % 3 == 0, has_manifest=True) for i in range(40)]
    tasks = [dict(**stage, task_id=92, phase="PANELS", active=True, task_name="Take down and pack skins",
                  revision=1, plan_revision=0, material_explicit=False, catalog_units=materials, automatic_units=materials,
                  prerequisites=[dict(id=91, stage_name=stage['stage_name'], task_name="Remove bungees and lighting", note="LongNote"*30)]),
             dict(**stage, task_id=91, phase="CORDS", active=True, task_name="Remove bungees and lighting",
                  revision=1, plan_revision=0, material_explicit=False, catalog_units=[], automatic_units=[])]
    board = dict(session=session, stages=[stage], captains=[], tasks=tasks, material_catalog_loaded=True,
                 material_options=materials, stage_materials={26:[u['container_id'] for u in materials]},
                 setup_tasks={26:[],"unassigned":[dict(setup_task_id=1,task_name="Stage-less fixture")]}, stage_gaps={}, group_trailers=[])
    def route(r):
        path = r.request.url.split('?')[0].split('/')[-1]
        if not r.request.url.startswith('https://test.invalid/'):
            return r.abort()
        if path.endswith(('.css', '.js', '.html')):
            return r.fulfill(path=root / path)
        assert r.request.method == 'GET'  # this is a read-only layout review
        if path == 'takedown':
            return r.fulfill(json={'board':board})
        if path in ('resources', 'resource-catalog'):
            return r.fulfill(json={'resources':[]})
        return r.fulfill(json=dict(version='V0.3.156-bulk-trailer-load', access=dict(can_read_setup=True,
            can_manage_setup=True, captain_person_id=4, authenticated_email='one@example.invalid'), seasons=[session],
            tasks=[], stages=[stage], board=dict(session=session, crews=[], tasks=[], work_days=[], dependencies=[],
            assignments=[], captain_candidates=[])))
    with pw.sync_playwright() as engine:
        if not os.getenv('MSB_TEST_CHROMIUM') and not Path(engine.chromium.executable_path).exists():
            pytest.skip('Set MSB_TEST_CHROMIUM for full page review')
        browser = engine.chromium.launch(executable_path=os.getenv('MSB_TEST_CHROMIUM'))
        page = browser.new_page(viewport={'width':1366,'height':768})
        page.route('**/*', route)
        page.goto('https://test.invalid/production.html?view=td-catalog')
        row = page.locator('#td-catalog-view [data-td-row="92"]')
        row.wait_for()
        # Both numeric and explicit Task ID search should find the row and hide unrelated Setup records.
        query=page.locator('#td-catalog-view [data-query]')
        for term in ('92','Task 92'):
            query.fill(term)
            assert row.is_visible()
            assert page.locator('#td-catalog-view [data-td-row]').count()==1
            assert not page.get_by_text('Setup records without a Stage',exact=True).count()
        query.fill('')
        # Match the disposable review's sticky dialog notice and bottom bar.
        page.add_style_tag(content="""body { padding-bottom:60px!important; }
          html { scroll-padding-bottom:60px; }
          dialog[open]::before { content:'TEST DATABASE — CHANGES WILL BE DISCARDED';
            position:sticky; top:0; z-index:1000; display:block; padding:7px 4px;
            font:800 15px/1.25 system-ui,sans-serif; text-align:center; background:#ff921f; }
        """)
        for width, height in [(1440,900),(1366,768),(1024,768),(820,900),(600,800)]:
            page.set_viewport_size({'width':width,'height':height})
            # A clipped grid may not cause document overflow; check the actual controls.
            metrics = row.evaluate("""row => {
              const b=row.getBoundingClientRect(), scope=row.closest('.next-scope-group').getBoundingClientRect();
              const controls=[...row.querySelectorAll('button')].map(e=>({text:e.textContent,right:e.getBoundingClientRect().right,left:e.getBoundingClientRect().left}));
              return {rowRight:b.right,scopeRight:scope.right,controls,viewport:innerWidth};
            }""")
            assert metrics['rowRight'] <= min(metrics['scopeRight'], width)+1, metrics
            assert all(c['left'] >= 0 and c['right'] <= min(metrics['rowRight'], width)+1 for c in metrics['controls']), metrics
            # A read-only viewer can expand the whole list without spreading the row.
            summary=row.locator('.td-catalog-material-list summary')
            assert summary.inner_text() == '40 linked units'
            summary.click()
            last=row.locator('.td-catalog-material-list li').last
            assert 'Fixture display storage container 39' in last.inner_text()
            assert last.bounding_box()['x']+last.bounding_box()['width'] <= width+1
            summary.click()
            # Opening a long Material list or task detail must fit without zoom.
            for action in ('MATERIAL','EDIT'):
                row.locator(f'[data-td="{action}"]').click()
                dialog=page.locator('#td-catalog-view dialog[open]')
                dialog.wait_for()
                assert dialog.locator('[data-selected]').get_by_text('Fixture display storage container 39', exact=False).count()==1
                bounds=dialog.evaluate("""d=>({x:d.getBoundingClientRect().left,right:d.getBoundingClientRect().right,
                    bottom:d.getBoundingClientRect().bottom,top:d.getBoundingClientRect().top,
                    scroll:d.scrollWidth,client:d.clientWidth})""")
                assert 0 <= bounds['x'] and bounds['right'] <= width+1 and 0 <= bounds['top'] and bounds['bottom'] <= height+1, bounds
                assert bounds['scroll'] <= bounds['client']+1, bounds
                # Save/Cancel must stay in the modal's visible footer, even before scrolling.
                footer=dialog.locator('menu').bounding_box()
                assert bounds['top'] <= footer['y'] and footer['y']+footer['height'] <= bounds['bottom']+1, footer
                dialog.locator('[data-close]').click()
                dialog.wait_for(state='hidden')
        browser.close()


def test_takedown_prints_real_filtered_schedule_and_task_cover(tmp_path):
    """Exercise printing from production HTML/CSS against synthetic data only."""
    import ast
    import re
    import shutil
    import subprocess
    root=Path(__file__).resolve().parent
    pw = pytest.importorskip("playwright.sync_api")
    pdftotext = shutil.which("pdftotext")
    if not pdftotext:
        if os.getenv("MSB_TEST_CHROMIUM"):
            pytest.fail("Browser acceptance requires pdftotext (poppler-utils)")
        pytest.skip("Poppler required for verifying actual print output")
    session = dict(season_year=2026, setup_session_id=11, active_flag=True, session_status="PLANNING")
    stage = dict(stage_id=4, source_count=3, stage_name="04-Food Collection-FC", stage_key="FC")
    people = [dict(person_id=4, display_name="Rick Hoffmann"), dict(person_id=8, display_name="Other Captain")]
    kit = dict(container_id=68, description="FC Kit", kit=True, expected=[], ready=False, state="NEW")
    panel = dict(container_id=34, description="Arch Trailer", kit=False,
                 expected=[dict(id=1, name="Fixture panel",stages=[dict(stage_id=4)]),
                           dict(id=2,name="Different Stage display",stages=[dict(stage_id=8)])],
                 pack_groups=[dict(stage_id=4,display_ids=[1]),dict(stage_id=8,display_ids=[2])],
                 ready=False, state="NEW")
    wraps=dict(container_id=45,description="Food Collection Wraps South Side B",kit=False,
               expected=[dict(id=100,name="Red wrap"),dict(id=101,name="Green wrap"),dict(id=102,name="Labelled stand")],
               bulk_groups=[dict(color="Red",quantity=1,display_ids=[100]),dict(color="Green",quantity=1,display_ids=[101])],
               ready=False,state="NEW")
    received=dict(container_id=44,description="Food Collection Wraps North Side A",kit=False,
                  expected=[dict(id=103,name="Wrap")],ready=False,state="NEW",
                  trailer_loaded=True,workshop_received=True,unverified_load=True)
    # Make the current catalog differ from the issued task to prove that
    # printed field assignments reflect the issued—not newly edited—details.
    def scheduled(tid, name, owner, day, shift, unit, notes):
        return dict(**stage, task_id=tid, phase="CORDS" if tid==47 else "PANELS", staffing_class="GENERAL",
                    active=True, scheduled=True, captain_person_id=owner, work_date=day, shift=shift,
                    planned_count=4, task_name="Changed catalog "+name, revision=2, plan_revision=1,
                    task_snapshot=dict(task_name=name, instructions=notes, minutes=90, revision=1, crew=3,
                                       prerequisites=[], resources=[], equipment="Gloves"),
                    units=[unit], packing_required=True, progress=0, reports=[], complete=False,
                    delivery_date=day, shift_position=tid)
    tasks = [
        scheduled(47,"Collect cords",4,"2027-01-01","AM",kit,"Return power cords to original Stage kits."),
        scheduled(48,"Pack panels and wraps",4,"2027-01-02","PM",panel,"Match displays to assigned containers."),
        scheduled(49,"Other captain assignment",8,"2027-01-01","AM",panel,"Not part of Rick's filtered schedule."),
        dict(**stage,task_id=50,phase="NETWORK",staffing_class="TECHNICIAN",active=True,scheduled=False,
             task_name="Remove network cables",instructions="Leave controllers for Rich.",revision=1,progress=0,
             reports=[],complete=False,units=[],crew=1),
    ]
    tasks[1]["units"] += [wraps,received]
    # Use the actual disposable UI decoration, not a simplified imitation.
    preview=ast.parse((root.parent/"Acceptance"/"setup_session_browser_preview_entry.py").read_text())
    notice=next(ast.literal_eval(n.value) for n in preview.body if isinstance(n,ast.Assign) and any(
        isinstance(x,ast.Name) and x.id=="PREVIEW_NOTICE" for x in n.targets))
    banner=next(ast.literal_eval(n.value.func.value).replace("NOTICE",notice) for n in preview.body if isinstance(n,ast.Assign) and any(
        isinstance(x,ast.Name) and x.id=="PREVIEW_BANNER" for x in n.targets))
    # A long unfiltered report must span pages without losing offscreen work.
    tasks.extend(scheduled(100+i,f"Extra fixture task {i:02d}",8,"2027-01-02","PM",panel,
                           "Match displays to the issued container.") for i in range(30))
    board = dict(session=session, stages=[stage], captains=people, tasks=tasks, group_trailers=[])
    writes = []
    def route(r):
        path = r.request.url.split("?")[0].split("/")[-1]
        if not r.request.url.startswith("https://test.invalid/"):
            return r.abort()
        if path=="production.html":
            html=(root/path).read_text()
            match=re.search(r"<body\b[^>]*>",html,re.I)
            html=html[:match.end()]+banner+html[match.end():]
            return r.fulfill(body=html,content_type="text/html")
        if path.endswith((".css", ".js", ".html")):
            return r.fulfill(path=root/path)
        if r.request.method != "GET":
            writes.append(r.request.url)
            return r.abort()
        if path == "takedown":
            return r.fulfill(json={"board":board})
        return r.fulfill(json=dict(version="V0.3.156-bulk-trailer-load",
            access=dict(can_read_setup=True,can_manage_setup=True,captain_person_id=4,
                        authenticated_email="captain@example.invalid"),
            seasons=[session],tasks=[],stages=[stage],
            board=dict(session=session,crews=[],tasks=[],work_days=[],dependencies=[],assignments=[],captain_candidates=[])))
    with pw.sync_playwright() as engine:
        executable = os.getenv("MSB_TEST_CHROMIUM") or engine.chromium.executable_path
        if not Path(executable).exists():
            pytest.skip("Set MSB_TEST_CHROMIUM for full page review")
        browser = engine.chromium.launch(executable_path=executable)
        p = browser.new_page(viewport={"width":1095,"height":805})
        p.set_default_timeout(7000)
        p.route("**/*",route)
        p.add_init_script("window.printCalls=0;window.print=()=>window.printCalls++;")
        p.goto("https://test.invalid/production.html?view=td-board")
        p.wait_for_selector('#td-board-view [data-drag="47"]')
        p.uncheck("#td-board-view [data-empty]")
        p.fill("#td-board-view [data-find]","hoffmann")
        assert p.locator('#td-board-view [data-drag="49"]').count()==0
        # The second day may be offscreen; the report must include it anyway.
        p.click('#td-board-view [data-td="PRINT"]')
        assert p.evaluate("printCalls")==1
        assert not p.is_visible("#setup-board205-schedulable-print-sheet")
        def pdf_text(name,selector):
            p.emulate_media(media="print")
            assert p.is_visible(selector)
            assert not p.is_visible("main")
            path=tmp_path/(name+".pdf")
            p.pdf(path=str(path),prefer_css_page_size=True)
            p.emulate_media(media="screen")
            p.evaluate("window.dispatchEvent(new Event('afterprint'))")
            assert p.locator(selector).count()==0
            assert p.is_visible("main")
            return subprocess.check_output([pdftotext,"-layout",str(path),"-"],text=True)
        report=pdf_text("schedule","#setup-board205-schedulable-print-sheet")
        assert "Takedown Schedule" in report.split("\f")[0]
        assert notice in report.split("\f")[0]
        for phrase in ("Takedown Schedule","2027-01-01","2027-01-02","Rick Hoffmann","Task 47",
                       "Collect cords","Task 48","Pack panels and wraps","C068","C034","AM","PM"):
            assert phrase in report,report
        assert "Other captain assignment" not in report
        assert "Changed catalog" not in report
        assert "Reschedule" not in report
        p.fill("#td-board-view [data-find]","")
        p.click('#td-board-view [data-td="PRINT"]')
        full=pdf_text("full-schedule","#setup-board205-schedulable-print-sheet")
        assert "Other captain assignment" in full
        assert "Extra fixture task 29" in full
        assert full.count("\f")>1
        p.fill("#td-board-view [data-find]","no matching captain")
        alerts=[]
        p.on("dialog",lambda d:(alerts.append(d.message),d.accept()))
        p.click('#td-board-view [data-td="PRINT"]')
        assert alerts==["No scheduled Takedown tasks match the current filters."]
        assert p.evaluate("printCalls")==2
        p.fill("#td-board-view [data-find]","hoffmann")
        p.click('#td-board-view [data-td="WORK"]')
        p.wait_for_selector('#td-execution [data-job="47"]')
        p.click('#td-execution [data-job="47"] summary')
        p.click('#td-execution [data-job="47"] [data-print-task]')
        assert p.evaluate("printCalls")==3
        task=pdf_text("task","#setup-perform-print-sheet")
        assert "Takedown Task Cover Sheet" in task.split("\f")[0]
        assert notice in task.split("\f")[0]
        assert len([x for x in task.split("\f") if x.strip()])==1,task
        for phrase in ("Takedown Task Cover Sheet","Collect cords","04-Food Collection-FC","2027-01-01",
                       "Rick Hoffmann","Task ID: 47","Planned crew: 4","1 hr 30 min","Return power cords",
                       "C068","FC Kit","Gloves","Field notes"):
            assert phrase in task,task
        for wrong in ("Other captain assignment","Pack panels and wraps","Changed catalog","Report Work","Print Task"):
            assert wrong not in task
        assert p.locator('#td-execution [data-job="47"]').evaluate("d=>d.open")
        # Incomplete bulk remains in the active checklist; earlier movement
        # remains visible under a collapsed audit list, including exceptions.
        p.click('#td-execution [data-job="48"] summary')
        assert p.is_visible('#td-execution [data-job="48"] [data-pack="45"]')
        assert not p.is_visible('#td-execution [data-job="48"] [data-pack="44"]')
        assert "1 inventory review" in p.inner_text('#td-execution [data-job="48"] .td-handled-units summary')
        assert p.is_visible('#td-execution [data-job="48"] [data-review-materials]')
        p.click('#td-execution [data-job="48"] [data-print-task]')
        bulk=pdf_text("bulk-task","#setup-perform-print-sheet")
        assert "Takedown Task Cover Sheet" in bulk.split("\f")[0]
        for phrase in ("C045","Captain count","Red","Green","Expected: 1","Actual:","Labelled stand",
                       "Already loaded / received","C044","Inventory review required","Fixture panel","DISP:1",
                       "assigned to other Stage(s)","Exceptions / missing items"):
            assert phrase in bulk,bulk
        assert "Different Stage display" not in bulk
        # Unscheduled network reporting also has a read-only print sheet.
        p.click('#td-execution [data-td-work-mode="TECH"]')
        p.click('#td-execution [data-job="50"] summary')
        p.click('#td-execution [data-job="50"] [data-print-task]')
        tech=pdf_text("network","#setup-perform-print-sheet")
        assert "Network removal · no schedule required" in tech
        assert "Remove network cables" in tech
        assert not writes,writes
        browser.close()


def test_assigned_captain_counts_bulk_in_pack_scanner():
    """Exercise real shared Pack UI: actual counts, shortage and labelled sign."""
    pw=pytest.importorskip('playwright.sync_api')
    root=Path(__file__).parent
    with pw.sync_playwright() as engine:
        exe=os.getenv('MSB_TEST_CHROMIUM') or engine.chromium.executable_path
        if not Path(exe).exists():pytest.skip('Chromium unavailable')
        browser=engine.chromium.launch(executable_path=exe)
        p=browser.new_page()
        p.set_default_timeout(4000)
        p.set_content('<dialog><h2>Bulk Captain check</h2><div id="fields"></div><div role="alert"></div><button data-close>Cancel</button></dialog>')
        p.add_script_tag(path=root/'setup_pack_scanner.js')
        p.evaluate("""() => {
          window.commands=[];
          const unit={container_id:20,description:'Stands for FC wraps',state:'OPEN',kit:false,seen:[],holds:[],unexpected:[],
            expected:[{id:7,name:'Stand',stages:[{stage_id:4,stage_name:'Food Collection'}]},{id:8,name:'Sponsor sign',stages:[{stage_id:4,stage_name:'Food Collection'}]}],
            bulk_groups:[{color:'White',quantity:1,display_ids:[7]}],accurate:false,revision:0};
          const t={task_id:1,captain_person_id:4,scheduled:true,stage_id:4,stage_name:'Food Collection',units:[unit]};
          const dialog=document.querySelector('dialog');dialog.showModal();
          const get=q=>dialog.querySelector(q);
          openPackingScanner(1,20,{dialog,get,fields:get('#fields'),error:get('[role=alert]'),getBoard:()=>({tasks:[t],stages:[]}),
            manager:false,access:{captain_person_id:4},canWrite:true,esc:s=>String(s??''),code:n=>'C'+String(n).padStart(3,'0'),
            unitText:()=>'',current:()=>true,year:2026,render:()=>{},load:async()=>{},
            tdFieldSave:async(y,t,action,data)=>{
              commands.push({action,...data});unit.revision++;
              if(action==='CAPTAIN_COUNT')unit.bulk_count_evidence={mode:data.count_mode,counts:data.counts};
              if(action==='SCAN')unit.seen.push(data.display_id);
              unit.accurate=unit.seen.includes(8)&&unit.bulk_count_evidence?.counts.White===1;
            }});
        }""")
        p.keyboard.type('CONT:20')
        p.keyboard.press('Enter')
        p.wait_for_selector('[data-captain-count]')
        p.fill('[data-captain-count]','0')
        p.click('[data-captain-bulk]')
        p.wait_for_selector('#fields:has-text("Count discrepancy")')
        assert not p.locator('[data-command="END_CHECK"]').count()
        p.fill('[data-captain-count]','1')
        p.click('[data-captain-bulk]')
        p.wait_for_selector('#fields:has-text("Captain counts match")')
        assert not p.locator('[data-command="END_CHECK"]').count()
        p.keyboard.type('DISP:8')
        p.keyboard.press('Enter')
        p.wait_for_selector('[data-command="END_CHECK"]')
        commands=p.evaluate('commands')
        assert [c['action'] for c in commands]==['CAPTAIN_COUNT','CAPTAIN_COUNT','SCAN']
        assert commands[0]['counts']=={'White':0}
        assert commands[1]['counts']=={'White':1}
        assert commands[2]['display_id']==8
        browser.close()
