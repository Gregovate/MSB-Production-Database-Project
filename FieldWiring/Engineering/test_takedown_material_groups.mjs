// #504: execute the existing Phase 2 SQL and both Phase 3 migrations on an
// isolated synthetic database. The fixture supplies identities/actors only.
import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const db=new PGlite();
const sql=path=>db.exec(fs.readFileSync(path,'utf8'));
const q=async(text,params=[]) => (await db.query(text,params)).rows;
const year=2026;
const command=(name,data,email='manager@example.invalid')=>q(
  'SELECT ops.'+name+'($1,$2,$3::jsonb)',[email,year,JSON.stringify(data)]);
try{
  await sql('Setup/Acceptance/setup_88_reconciliation_fixture.sql');
  // Minimal additions for the actual planning commands and authorization.
  await db.exec(`
   CREATE TABLE ref.person(person_id integer PRIMARY KEY,active_flag boolean,first_name text,last_name text);
   INSERT INTO ref.person VALUES(1,true,'Fixture','Manager'),(2,true,'Fixture','Captain'),(3,true,'Fixture','Volunteer');
   CREATE TABLE ref.person_setup_role(person_id integer,active_flag boolean,setup_role text);
   INSERT INTO ref.person_setup_role VALUES(2,true,'CAPTAIN_CANDIDATE');
   CREATE FUNCTION ref.set_actor_on_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
   CREATE FUNCTION ref.set_actor_on_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
   CREATE FUNCTION ref.setup_management_actor(email text,flag boolean) RETURNS TABLE(directus_user_id uuid)
    LANGUAGE sql AS $$ SELECT '88000000-0000-4000-8000-000000000001'::uuid WHERE email='manager@example.invalid' $$;
   CREATE FUNCTION ref.setup_execution_actor(email text,assignment bigint) RETURNS TABLE(directus_user_id uuid,person_id integer,display_name text,can_manage_setup boolean)
    LANGUAGE sql AS $$ SELECT '88000000-0000-4000-8000-000000000001'::uuid,
     CASE email WHEN 'manager@example.invalid' THEN 1 WHEN 'captain@example.invalid' THEN 2 ELSE 3 END,
     email,email='manager@example.invalid' $$;
   CREATE FUNCTION ref.setup_captain_person_list() RETURNS TABLE(person_id integer) LANGUAGE sql AS $$ SELECT 2 $$;
   CREATE TABLE ref.setup_task(setup_task_id bigint PRIMARY KEY,task_name text,stage_id integer,lor_scene_id bigint,active_flag boolean,requires_display_material boolean);
   CREATE TABLE ops.setup_session_task(setup_session_id bigint,setup_task_id bigint,included_flag boolean);
   CREATE TABLE ref.setup_task_display(setup_task_id bigint,display_id bigint);
   CREATE TABLE ref.setup_task_container_support(setup_task_id bigint,container_id integer);
   ALTER TABLE ref.lor_scene ADD COLUMN scene_name text;
   CREATE TABLE ref.setup_extra_material(setup_extra_material_id bigint PRIMARY KEY,active_flag boolean);
   CREATE TABLE ref.setup_task_extra_material(setup_task_extra_material_id bigint PRIMARY KEY,setup_task_id bigint,setup_extra_material_id bigint,active_flag boolean);
   CREATE TABLE ref.setup_task_extra_material_source(setup_task_extra_material_id bigint,container_id integer,active_flag boolean);
   CREATE TABLE ref.setup_resource(setup_resource_id bigint PRIMARY KEY,resource_name text,display_order integer,active_flag boolean);
   INSERT INTO ref.stage VALUES(25,'25','Racing Arches'),(4,'04','Food Collection'),(26,'26','Magic Igloo'),(40,'40','Antenna fixture A'),(41,'41','Antenna fixture B'),(44,'44','Lollipop fixture A'),(45,'45','Lollipop fixture B');
   INSERT INTO ref.container_type VALUES(8,'Trailer');
   INSERT INTO ref.container VALUES(34,8,'HOME34','Arch Trailer'),(131,8,'HOME131','Antenna Trailer'),(186,8,'HOME186','Lollipop Trailer'),(206,8,'HOME206','Controllers Trailer'),(202,8,'HOME202','Magic Igloo Trailer'),(71,2,'HOME71','Kit');
   INSERT INTO ref.display VALUES(101,34,1,'Race A'),(102,34,1,'Race B'),(103,34,1,'Food A'),
     (108,34,1,'Race C'),(104,34,1,'Unassigned'),(105,34,1,'Ambiguous'),(106,34,2,'Retired'),(107,202,1,'Igloo skin fixture'),(111,131,1,'Fixture A'),(112,131,1,'Fixture B'),(113,131,1,'Fixture C'),(114,186,1,'Lollipop A'),(115,186,1,'Lollipop B');
   INSERT INTO ref.lor_scene VALUES(25,25,'25-Racing Arches-RA'),(4,4,'04-Food Collection-FC'),(26,26,'26-Magic Igloo-MI'),(40,40,'40-Antenna-AF'),(41,41,'41-Antenna-BF'),(44,44,'44-Lollipop-A'),(45,45,'45-Lollipop-B');
   INSERT INTO ref.lor_scene_display VALUES(25,101),(25,102),(25,108),(4,103),(25,105),(4,105),(25,106),(26,107),(40,111),(40,112),(41,113),(44,114),(45,115);
   INSERT INTO ref.setup_task VALUES(36,'Race work',25,25,true,true),(37,'Food work',4,4,true,true),(38,'Igloo work',26,26,true,true),(40,'Antenna fixture A',40,40,true,true),(41,'Antenna fixture B',41,41,true,true);
   INSERT INTO ops.setup_session_task VALUES(2,36,true),(2,37,true),(2,38,true),(2,40,true),(2,41,true);
   INSERT INTO ref.setup_task_container_support VALUES(38,71);
   INSERT INTO ref.setup_task_display VALUES(36,101),(36,102),(36,108),(37,103),(38,107),(40,111),(40,112),(41,113),(44,114),(45,115);
   -- Real Setup Stage-only material, real child Scene, explicit additive link,
   -- and extra material source. None of these are manual Takedown assignments.
   INSERT INTO ref.stage VALUES(42,'42','Stage-only fixture'),(43,'43','Protected fixture');
   INSERT INTO ref.container VALUES(701,1,'HOME701','Stage-level panel box'),(702,1,'HOME702','Scene panel box'),
     (703,1,'HOME703','Explicit panel box'),(704,2,'HOME704','Extra material kit'),(705,1,'HOME705','Protected panel box'),(706,1,'HOME706','Not-required panel box');
   INSERT INTO ref.display VALUES(501,701,1,'Stage-only panel'),(502,702,1,'Child Scene panel'),
     (503,703,1,'Explicit panel'),(505,705,1,'Protected panel'),(506,706,1,'Not-required panel');
   INSERT INTO ref.lor_scene VALUES(42,42,'42-Stage-only-ST'),(420,42,'42-Child Scene'),(43,43,'43-Protected-PF');
   INSERT INTO ref.lor_scene_display VALUES(42,501),(420,502),(43,505);
   INSERT INTO ref.setup_task VALUES(42,'Stage-only work',42,NULL,true,true),
     (420,'Child Scene work',42,420,true,true),(43,'Protected Stage-only work',43,NULL,true,true),
     (421,'No display material',42,420,true,false);
   INSERT INTO ops.setup_session_task VALUES(2,42,true),(2,420,true),(2,43,true),(2,421,true);
   INSERT INTO ref.setup_task_display VALUES(420,503),(421,506);
   INSERT INTO ref.setup_extra_material VALUES(501,true);
   INSERT INTO ref.setup_task_extra_material VALUES(501,42,501,true);
   INSERT INTO ref.setup_task_extra_material_source VALUES(501,704,true),(501,705,false);

  `);
  await sql('Setup/Database/423_takedown_planning.sql');
  await sql('Setup/Database/423_takedown_loader_progress.sql');
  await sql('Setup/Database/423_takedown_catalog.sql');
  // The release starts from fully installed PR503, including the existing
  // Workshop scan-picker grant. Synthetic identity only; not a real account.
  await db.exec(`ALTER TABLE ref.person ADD COLUMN directus_user_id uuid;
    CREATE TABLE public.directus_users(id uuid PRIMARY KEY,status text,email text);
    INSERT INTO public.directus_users VALUES('88000000-0000-4000-8000-000000000004','active','mhayon@sheboyganlights.org');
    INSERT INTO ref.person VALUES(4,true,'Mark','Hayon','88000000-0000-4000-8000-000000000004');`);
  await sql('Setup/Database/423_takedown_scan_pick.sql');
  const plan=d=>command('plan_takedown',d);
  for(const stage_id of [25,4,26,40,41,42,43])await plan({action:'PAIR',stage_id});
  await plan({action:'CREATE',stage_id:26,task_name:'Store frame'});
  const task=async(stage,phase)=>(await q('SELECT * FROM ref.takedown_task WHERE stage_id=$1 AND phase=$2',[stage,phase]))[0];
  const race=await task(25,'PANELS'),food=await task(4,'PANELS'),igloo=await task(26,'OTHER');
  const schedule=async(t,writer='plan_takedown_materials')=>{
    const prior=(await q('SELECT revision FROM ops.takedown_plan WHERE setup_session_id=2 AND task_id=$1',[t.task_id]))[0];
    return command(writer,{action:'SCHEDULE',task_id:t.task_id,stage_id:t.stage_id,revision:t.revision,
      plan_revision:prior?.revision||0,work_date:'2027-01-02',shift:'AM',captain_person_id:t.staffing_class==='TECHNICIAN'?null:2});
  };
  await schedule(race,'plan_takedown_resources');
  const required=async(t,view='takedown_required')=>(await q('SELECT container_id FROM ops.'+view+' WHERE setup_session_id=2 AND task_id=$1 ORDER BY container_id',[t.task_id])).map(x=>x.container_id);
  assert.deepEqual(await required(race),[34]);
  const stageOnly=await task(42,'PANELS'),stageKit=await task(42,'CORDS'),protectedTask=await task(43,'PANELS');
  await schedule(stageOnly,'plan_takedown_resources');
  await schedule(stageKit,'plan_takedown_resources');
  await schedule(protectedTask,'plan_takedown_resources');
  const priorStage=await q('SELECT revision,work_date,shift,captain_person_id FROM ops.takedown_plan WHERE setup_session_id=2 AND task_id=$1',[stageOnly.task_id]);
  // The former query cannot resolve the Stage-only panel or extra source.
  assert.deepEqual(await required(stageOnly),[703,706]); // old resolver suppressed the real Scene and leaked unchecked material
  assert.deepEqual(await required(stageKit),[]);
  assert.deepEqual(await required(protectedTask),[]);
  // Do not rewrite a protected pre-existing issued scope.
  await db.exec(`INSERT INTO ops.takedown_check(setup_session_id,container_id) VALUES(2,705)`);
  // The migration derives the corrected Setup materials for unstarted work.
  const canonicalHomes=await q('SELECT display_id,container_id FROM ref.display ORDER BY display_id');
  // Exercise the actual PR505 release schema and initial seed gates on the
  // same synthetic pre-Phase3 state, with rollback before the original tests.
  const releaseBridge='Setup/Acceptance/test_setup_505_release.py';
  const python=process.env.MSB_TEST_PYTHON||'python';
  const release=JSON.parse(execFileSync(python,[releaseBridge],{encoding:'utf8'}));
  const post=release.post.replaceAll("pg_get_userbyid(p.proowner)='msbadmin'","pg_get_userbyid(p.proowner)=current_user");
  assert.equal((await q('SELECT '+release.pre+' AS ok'))[0].ok,true);
  const prior=Object.values((await q(release.prior))[0])[0];
  const seed=execFileSync(python,[releaseBridge,'--seed'],{encoding:'utf8',input:JSON.stringify(prior)}).trim();
  await db.exec('BEGIN;'+release.scripts);
  assert.equal((await q('SELECT '+post+' AS ok'))[0].ok,true);
  assert.equal((await q('SELECT '+seed+' AS ok'))[0].ok,true);
  // A changed issued scope or unauthorized policy is detected before reopening.
  await db.exec("UPDATE ops.takedown_plan_material SET container_ids=ARRAY[999] WHERE task_id="+race.task_id);
  assert.equal((await q('SELECT '+seed+' AS ok'))[0].ok,false);
  await db.exec('ROLLBACK;');
  assert.equal((await q('SELECT '+release.pre+' AS ok'))[0].ok,true);
  console.log('PR505 exact release pre/post schema and seed gate PASS (rolled back)');

  await sql('Setup/Database/423_takedown_materials.sql');
  await sql('Setup/Database/423_takedown_group_pack.sql');
  // #504: reproduce the Production default ACL that stopped PR506, using
  // the exact release predicates. Do not change global defaults to fix it.
  await db.exec(`CREATE ROLE directus_app;
    ALTER DEFAULT PRIVILEGES IN SCHEMA ops GRANT EXECUTE ON FUNCTIONS TO directus_app;
    CREATE FUNCTION ref.setup_browser_capabilities(text) RETURNS TABLE(can_manage_setup boolean,can_move_setup_assets boolean)
      LANGUAGE sql AS $$ SELECT $1='manager@example.invalid', $1 IN ('manager@example.invalid','mhayon@sheboyganlights.org') $$;
    CREATE FUNCTION ops.workshop_acl_existing_fixture() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;`);
  // Install the exact pre-existing guard omitted in the small synthetic fixture.
  // Reproduce Greg's actual ref.season columns and operational dates.
  await db.exec(`CREATE TABLE ref.season(season_year integer PRIMARY KEY,season_start_date date,season_end_date date,active_flag boolean);
    INSERT INTO ref.season VALUES(2025,NULL,DATE '2026-01-16',false),(2026,DATE '2026-01-16',NULL,true);`);
  const oldGuard=fs.readFileSync('Setup/Database/017_enforce_setup_session_year_and_admin_promotion.sql','utf8')
      .match(/CREATE OR REPLACE FUNCTION ops\.enforce_setup_movement_event_session_year\(\)[\s\S]*?REVOKE ALL ON FUNCTION ops\.enforce_setup_movement_event_session_year\(\) FROM fieldwiring_app;/)[0];
  await db.exec(oldGuard);
  const guardAcl=()=>q("SELECT proacl::text FROM pg_proc WHERE oid='ops.enforce_setup_movement_event_session_year()'::regprocedure");
  const priorGuardAcl=await guardAcl();
  const workshopRelease=JSON.parse(execFileSync(python,['Setup/Acceptance/test_setup_506_release.py'],{encoding:'utf8'}));
  const workshopPre=workshopRelease.pre.replaceAll("pg_get_userbyid(p.proowner)='msbadmin'","pg_get_userbyid(p.proowner)=current_user");
  const workshopPost=workshopRelease.post.replaceAll("pg_get_userbyid(p.proowner)='msbadmin'","pg_get_userbyid(p.proowner)=current_user");
  const signature='ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text)';
  const acl=()=>q(`SELECT has_function_privilege('directus_app',$1,'EXECUTE') AS directus,
    has_function_privilege('fieldwiring_app',$1,'EXECUTE') AS fieldwiring`,[signature]);
  const defaults=()=>q('SELECT defaclacl::text FROM pg_default_acl ORDER BY oid');
  const priorDefaults=await defaults();
  assert.equal((await q('SELECT '+workshopPre+' AS ok'))[0].ok,true);
  await db.exec('BEGIN;'+workshopRelease.scripts.replace('FROM PUBLIC, directus_app;', 'FROM PUBLIC;'));
  assert.deepEqual(await acl(),[{directus:true,fieldwiring:true}]);
  assert.equal((await q('SELECT '+workshopPost+' AS ok'))[0].ok,false);
  await db.exec('ROLLBACK;');
  assert.equal((await q('SELECT '+workshopPre+' AS ok'))[0].ok,true);
  await db.exec('BEGIN;'+workshopRelease.scripts);
  assert.deepEqual(await acl(),[{directus:false,fieldwiring:true}]);
  assert.equal((await q('SELECT '+workshopPost+' AS ok'))[0].ok,true);
  assert.deepEqual(await defaults(),priorDefaults);
  assert.deepEqual(await guardAcl(),priorGuardAcl);
  assert.equal((await q("SELECT has_function_privilege('directus_app','ops.workshop_acl_existing_fixture()','EXECUTE') AS ok"))[0].ok,true);
  // Any other unauthorized grantee must still be rejected by the release gate.
  await db.exec('GRANT EXECUTE ON FUNCTION '+signature+' TO PUBLIC;');
  assert.equal((await q('SELECT '+workshopPost+' AS ok'))[0].ok,false);
  await db.exec('ROLLBACK;');
  console.log('PR506 ACL failure reproduced; scoped revoke, exact gate and unchanged existing grants PASS');

  // Emergency Workshop pick: real database command, no existing material link
  // or location required. Confirmed loading, not an invented home return.
  // Keep the calendar-limited production function deterministic after this season.
  await db.exec(fs.readFileSync('Setup/Database/423_takedown_workshop_loading.sql','utf8')
    .replace("(statement_timestamp() AT TIME ZONE 'America/Chicago')::date","DATE '2027-01-01'")
    .replace("picked_at := clock_timestamp();","picked_at := timestamptz '2027-01-01 09:00 America/Chicago';"));
  await db.exec("BEGIN;");
  await db.exec(`CREATE OR REPLACE FUNCTION ref.setup_movement_actor(text)
    RETURNS TABLE(directus_user_id uuid,person_id integer,display_name text) LANGUAGE sql AS $$
      SELECT CASE $1 WHEN 'mhayon@sheboyganlights.org' THEN '88000000-0000-4000-8000-000000000004'::uuid
      ELSE '88000000-0000-4000-8000-000000000001'::uuid END,
      CASE $1 WHEN 'mhayon@sheboyganlights.org' THEN 4 WHEN 'manager@example.invalid' THEN 1 ELSE 3 END,$1 $$;
    INSERT INTO ref.container VALUES(144,1,'HOME144','Off-list fixture'),(145,1,'HOME145','Stale fixture');
    INSERT INTO ops.setup_container_state(setup_session_id,container_id,current_stage_id,movement_status,last_movement_at)
      VALUES(2,145,25,'DELIVERED','2026-11-20 12:00Z');`);
  const workshopPick=async(email,cid,stage=null,event=null,method='HID_SCAN')=>
    (await q('SELECT ops.takedown_workshop_pick($1,2026,$2,$3,$4::uuid,$5,false,$6) AS offer',
      [email,cid,stage,event,event?'fixture-tablet':null,method]))[0].offer;
  const mark='mhayon@sheboyganlights.org';
  const offered=await workshopPick(mark,144);
  assert.equal(offered.unlinked,true);
  assert.equal(offered.default_stage_id,4);
  assert.ok(offered.stages.some(x=>x.stage_id===4));
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_override WHERE container_id=144'))[0].n,0);
  assert.match((await workshopPick('volunteer@example.invalid',144)).blocked_reason,/permission/);
  assert.match((await workshopPick(mark,95)).blocked_reason,/Protected/);
  await db.exec('SAVEPOINT invalid_destination');
  await assert.rejects(()=>workshopPick(mark,144,999,'aaaaaaaa-0000-4000-8000-000000000001'),/destination/);
  await db.exec('ROLLBACK TO SAVEPOINT invalid_destination');
  // Old year guard would reject the actual Jan 1 pick. With the replaced guard,
  // ordinary Setup remains rejected and only the Takedown schedule is accepted.
  for(const [when,note,status] of [
    ['2027-01-01 09:00 America/Chicago','ordinary Setup','ACTIVE'],
    ['2028-01-01 09:00 America/Chicago','TAKEDOWN | WORKSHOP_PICK','ACTIVE'],
    ['2027-01-01 09:00 America/Chicago','TAKEDOWN | WORKSHOP_PICK','COMPLETE']]) {
    await db.exec('SAVEPOINT guard_reject');
    await q('UPDATE ops.setup_session SET session_status=$1 WHERE setup_session_id=2',[status]);
    await assert.rejects(()=>q("INSERT INTO ops.setup_movement_event(setup_session_id,event_type,container_id,occurred_at,notes) VALUES(2,'PICKED',144,$1::timestamptz,$2)",[when,note]),/Setup movement occurrence/);
    await db.exec('ROLLBACK TO SAVEPOINT guard_reject');
  }
  // A closed or inactive season must not authorize following-year movements,
  // even though the annual plan still exists.
  for(const change of ["UPDATE ref.season SET season_end_date=DATE '2026-12-31' WHERE season_year=2026",
                       "UPDATE ref.season SET active_flag=false WHERE season_year=2026"]) {
    await db.exec('SAVEPOINT closed_season');
    await db.exec(change);
    assert.match((await workshopPick(mark,144)).blocked_reason,/season dates/);
    await assert.rejects(()=>q("INSERT INTO ops.setup_movement_event(setup_session_id,event_type,container_id,occurred_at,notes) VALUES(2,'PICKED',144,'2027-01-01 09:00 America/Chicago','TAKEDOWN | WORKSHOP_PICK')"),/Setup movement occurrence/);
    await db.exec('ROLLBACK TO SAVEPOINT closed_season');
  }
  const picked=await workshopPick(mark,144,4,'aaaaaaaa-0000-4000-8000-000000000002','MANUAL_ENTRY');
  assert.equal(picked.movement_action,'PICKED');
  assert.equal((await q("SELECT (occurred_at AT TIME ZONE 'America/Chicago')::date::text AS day FROM ops.setup_movement_event WHERE container_id=144"))[0].day,'2027-01-01');
  assert.deepEqual(await q('SELECT stage_id,scan_picker_name FROM ops.takedown_override WHERE container_id=144'),[{stage_id:4,scan_picker_name:'Mark Hayon'}]);
  assert.deepEqual(await q('SELECT capture_method,source_location_code,event_type FROM ops.setup_movement_event WHERE container_id=144'),[{capture_method:'MANUAL_ENTRY',source_location_code:'WORKSHOP',event_type:'PICKED'}]);
  assert.match((await workshopPick(mark,144)).blocked_reason,/already exists/);
  assert.equal((await workshopPick('manager@example.invalid',145)).unlinked,true);
  assert.equal((await workshopPick('manager@example.invalid',145,25,'aaaaaaaa-0000-4000-8000-000000000003')).movement_action,'PICKED');
  assert.deepEqual(await q('SELECT display_id,container_id FROM ref.display ORDER BY display_id'),canonicalHomes);
  console.log('Off-list Workshop loading: Mark, manager, manual/HID, stale/no observation, hold, duplicate and master data PASS');
  await db.exec("ROLLBACK;");
  assert.deepEqual(await required(race),[34]);
  assert.deepEqual(await required(stageOnly,'takedown_catalog_required'),[701,702,703]);
  assert.deepEqual(await required(stageKit,'takedown_catalog_required'),[704]);
  // The unstarted Stage panels and kit inherit without a manual reschedule.
  assert.deepEqual(await required(stageOnly),[701,702,703]);
  assert.deepEqual(await required(stageKit),[704]);
  assert.deepEqual(await q('SELECT display_id,container_id FROM ref.display ORDER BY display_id'),canonicalHomes);
  assert.deepEqual(await required(protectedTask),[]);
  assert.deepEqual(await required(protectedTask,'takedown_catalog_required'),[705]);
  assert.deepEqual(await q('SELECT revision,work_date,shift,captain_person_id FROM ops.takedown_plan WHERE setup_session_id=2 AND task_id=$1',[stageOnly.task_id]),priorStage);
  assert.deepEqual((await q('SELECT display_id FROM ops.takedown_display_stages WHERE setup_session_id=2 AND stage_id=42 ORDER BY display_id')).map(x=>Number(x.display_id)),[501,502,503]);
  await db.exec(`DELETE FROM ops.takedown_check WHERE setup_session_id=2 AND container_id=705`); // synthetic fixture only

  const edit=async(t,material_ids,email='manager@example.invalid')=>command('plan_takedown_materials',{
    action:'EDIT',task_id:t.task_id,stage_id:t.stage_id,revision:t.revision,task_name:t.task_name,
    instructions:'',equipment:'',active:true,material_ids},email);
  await assert.rejects(()=>edit(igloo,[202],'volunteer@example.invalid'),/Manager required/);
  await assert.rejects(()=>edit(igloo,[202,202]),/each existing/);
  await assert.rejects(()=>edit(igloo,[55555]),/each existing/);
  await edit(igloo,[202,71]);
  assert.deepEqual(await required(igloo),[71,202]);
  const edited=await task(26,'OTHER');
  await schedule(edited);
  await edit(edited,[]);
  assert.deepEqual(await required(igloo),[71,202]); // issued set not changed by catalog edit
  assert.deepEqual(await required(igloo,'takedown_catalog_required'),[]);
  await schedule(await task(26,'OTHER'));
  assert.deepEqual(await required(igloo),[]); // no physical evidence: replan applies
  await edit(await task(26,'OTHER'),null);
  assert.equal((await task(26,'OTHER')).material_explicit,false);
  await command('plan_takedown_materials',{action:'CREATE',stage_id:26,task_name:'Custom kit step',material_ids:[71]});
  assert.equal((await q("SELECT count(*)::int n FROM ref.takedown_task WHERE task_name='Custom kit step' AND material_explicit"))[0].n,1);
  await schedule(food);
  const iglooPanels=await task(26,'PANELS');await schedule(iglooPanels);
  // The Manager can fix an unstarted issued assignment without rescheduling.
  const repair=await task(26,'CORDS'); await schedule(repair);
  const readPlan=async t=>(await q('SELECT * FROM ops.takedown_plan WHERE setup_session_id=2 AND task_id=$1',[t.task_id]))[0];
  const repairCommand=async(t,material_ids,apply_issued=true,email='manager@example.invalid',extra={})=>
    command('plan_takedown_materials',{action:'REVIEW_MATERIALS',task_id:t.task_id,revision:t.revision,
      plan_revision:(await readPlan(t)).revision,material_ids,apply_issued,...extra},email);
  const before=await readPlan(repair);
  await assert.rejects(()=>repairCommand(repair,[71],true,'volunteer@example.invalid'),/Manager required/);
  await assert.rejects(()=>repairCommand(repair,[71],true,'manager@example.invalid',{plan_revision:0}),/Schedule changed/);
  await repairCommand(repair,[]);
  assert.deepEqual(await required(repair),[]);
  const after=await readPlan(repair);
  for(const field of ['work_date','delivery_date','shift','captain_person_id','shift_position'])
    assert.deepEqual(after[field],before[field]);
  assert.equal(after.revision,before.revision+1);
  assert.equal(after.task_snapshot.instructions,before.task_snapshot.instructions);
  await repairCommand(await task(26,'CORDS'),[71]);
  assert.deepEqual(await required(repair),[71]);
  assert.deepEqual((await q('SELECT container_id FROM ops.takedown_group_pack_units ORDER BY container_id')).map(r=>r.container_id),[34,131,186]);
  // Run the application's real read query, including the unscheduled antenna.
  const projection=fs.readFileSync('Setup/Application/setup_scheduling_board_repository.py','utf8')
    .split('# A trailer is discoverable')[1].split('cur.execute("""')[1].split('"""')[0].replace('%s','$1');
  const trailers=await q(projection,[2]);
  assert.deepEqual(trailers.map(r=>r.container_id),[34,131,186]);
  assert.equal(trailers[1].pack_groups.length,2);
  assert.deepEqual(trailers[1].seen,[]);
  assert.equal(trailers[1].pack_groups.flatMap(g=>g.displays).length,3);

  // Groups mirror Setup's unique-LOR-Stage classification; no retired or ambiguous members.
  const groups=await q('SELECT stage_id,display_ids FROM ops.takedown_pack_groups WHERE container_id=34 ORDER BY stage_id');
  assert.deepEqual(groups,[{stage_id:4,display_ids:[103]},{stage_id:25,display_ids:[101,102,108]}]);
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_pack_groups WHERE container_id=202'))[0].n,0);
  const field=async(t,action,cid=34,extra={},email='captain@example.invalid')=>{
    const p=(await q('SELECT revision FROM ops.takedown_plan WHERE setup_session_id=2 AND task_id=$1',[t.task_id]))[0];
    const k=(await q('SELECT revision FROM ops.takedown_check WHERE setup_session_id=2 AND container_id=$1',[cid]))[0];
    return command(action==='GROUP_CONFIRM'?'takedown_confirm_groups':action==='SCAN'?'takedown_scan_display_fixture':'takedown_field',
      {action,task_id:t.task_id,plan_revision:p.revision,container_id:cid,check_revision:k?.revision||0,...extra},email);
  };
  await db.exec(`CREATE FUNCTION ops.takedown_scan_display_fixture(email text,yr integer,data jsonb)
   RETURNS void LANGUAGE sql AS $$ SELECT ops.takedown_scan_display(email,yr,data,true) $$`);
  await field(iglooPanels,'BEGIN_CHECK',202);
  await assert.rejects(()=>field(iglooPanels,'GROUP_CONFIRM',202,{groups:[{stage_id:26,display_ids:[107]}]}),/not enabled/);
  await field(race,'BEGIN_CHECK');
  await field(race,'SCAN',34,{display_id:101});
  const confirm=(t,groups,extra={},email='captain@example.invalid')=>field(t,'GROUP_CONFIRM',34,{groups,...extra},email);
  await assert.rejects(()=>confirm(race,[groups[1]],{},'volunteer@example.invalid'),/Captain or Manager/);
  await assert.rejects(()=>confirm(race,[{stage_id:25,display_ids:[101]}]),/membership changed/);
  await assert.rejects(()=>confirm(race,[groups[1]],{check_revision:0}),/changed or is closed/);
  // A wrong placement is never superseded by a bulk confirmation.
  await db.exec(`INSERT INTO ops.takedown_check(setup_session_id,container_id,seen) VALUES(2,216,ARRAY[102]);`);
  await assert.rejects(()=>confirm(race,[groups[1]]),/Rescan flagged/);
  await field(race,'SCAN',34,{display_id:102}); // normal individual correction
  // Multiple selected groups are atomic if one group fails validation.
  await assert.rejects(()=>confirm(race,[groups[1],{stage_id:4,display_ids:[999]}]),/membership changed/);
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_group_pack_event'))[0].n,0);
  await confirm(race,[groups[1]]); // one new group member + two direct scans
  await confirm(food,[groups[0]]); // resume another scheduled group on same unit
  await assert.rejects(()=>confirm(food,[groups[0]]),/already confirmed/);
  let pack=(await q('SELECT * FROM ops.takedown_pack_status WHERE setup_session_id=2 AND container_id=34'))[0];
  assert.deepEqual(pack.seen,[101,102,103,108]);
  assert.equal(pack.accurate,false); // unassigned + ambiguous still need individual physical scans
  await assert.rejects(()=>field(food,'END_CHECK'),/Reconcile/);
  // Manager repair is atomic and cannot discard a physically checked trailer.
  const raceBeforeRepair=await task(25,'PANELS');
  await assert.rejects(()=>repairCommand(raceBeforeRepair,[]),/protected by labor or physical evidence/);
  assert.deepEqual(await required(race),[34]);
  assert.equal((await task(25,'PANELS')).revision,raceBeforeRepair.revision);
  // Editing the issued Race task cannot discard a checked shared trailer.
  await edit(await task(25,'PANELS'),[]);
  await schedule(await task(25,'PANELS'));
  assert.deepEqual(await required(race),[34]);
  await field(food,'SCAN',34,{display_id:104});
  await field(food,'SCAN',34,{display_id:105});
  await field(food,'END_CHECK');
  await field(food,'READY',34,{notes:'Food Collection'});
  pack=(await q('SELECT * FROM ops.takedown_pack_status WHERE setup_session_id=2 AND container_id=34'))[0];
  assert.equal(pack.state,'READY');assert.equal(pack.accurate,true);
  const events=await q("SELECT e.event_type,e.actor,g.stage_id,g.display_ids FROM ops.takedown_check_event e JOIN ops.takedown_group_pack_event g USING(setup_session_id,container_id,revision) ORDER BY e.revision");
  assert.deepEqual(events,[{event_type:'GROUP_CONFIRM',actor:2,stage_id:25,display_ids:[101,102,108]},
    {event_type:'GROUP_CONFIRM',actor:2,stage_id:4,display_ids:[103]}]);
  assert.equal((await q("SELECT count(*)::int n FROM ops.takedown_check_event WHERE event_type='SCAN' AND display_id IN (103,108)"))[0].n,0);
  assert.equal((await q('SELECT count(*)::int n FROM ops.setup_movement_event'))[0].n,0);
  // The Antenna Trailer uses identical Stage-group rules and no separate workflow.
  assert.deepEqual(await q('SELECT container_id FROM ref.takedown_group_pack_container WHERE enabled ORDER BY container_id'),[{container_id:34},{container_id:131},{container_id:186}]);
  const antennaA=await task(40,'PANELS'),antennaB=await task(41,'PANELS');
  await schedule(antennaA);await schedule(antennaB);
  assert.deepEqual(await required(antennaA),[131]);
  const antennaGroups=await q('SELECT stage_id,display_ids FROM ops.takedown_pack_groups WHERE container_id=131 ORDER BY stage_id');
  assert.deepEqual(antennaGroups,[{stage_id:40,display_ids:[111,112]},{stage_id:41,display_ids:[113]}]);
  await field(antennaA,'BEGIN_CHECK',131);
  await assert.rejects(()=>field(antennaA,'GROUP_CONFIRM',131,{groups:[groups[0]]}),/membership changed/);
  await field(antennaA,'GROUP_CONFIRM',131,{groups:[antennaGroups[0]]});
  await assert.rejects(()=>field(antennaA,'END_CHECK',131),/Reconcile/);
  await field(antennaB,'GROUP_CONFIRM',131,{groups:[antennaGroups[1]]});
  await field(antennaB,'END_CHECK',131);
  await field(antennaB,'READY',131,{notes:'Food Collection'});
  const antennaPack=(await q('SELECT * FROM ops.takedown_pack_status WHERE setup_session_id=2 AND container_id=131'))[0];
  assert.equal(antennaPack.state,'READY');assert.deepEqual(antennaPack.seen,[111,112,113]);
  assert.equal((await q('SELECT count(*)::int n FROM ops.setup_movement_event'))[0].n,0);
  // Reapplication does not reset approved policy, catalog edits or issued checks.
  await sql('Setup/Database/423_takedown_materials.sql');await sql('Setup/Database/423_takedown_group_pack.sql');
  assert.deepEqual(await required(race),[34]);
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_group_pack_event'))[0].n,4);
  // Type 8 is canonical regardless of the description. Controllers and Igloo
  // do not acquire invented display membership or bulk-confirmation policy.
  assert.deepEqual((await q('SELECT container_id FROM ops.takedown_trailer_units ORDER BY container_id')).map(r=>r.container_id),[34,131,186,202,206]);
  const lollipopGroups=await q('SELECT stage_id,display_ids FROM ops.takedown_pack_groups WHERE container_id=186 ORDER BY stage_id');
  assert.deepEqual(lollipopGroups,[{stage_id:44,display_ids:[114]},{stage_id:45,display_ids:[115]}]);
  const loader=(cid,action,check_revision,groups)=>command('takedown_trailer_check',{container_id:cid,action,check_revision,...(groups?{groups}:{})});
  await assert.rejects(()=>loader(701,'FINISH_TRAILER_PACK',0),/not enabled/);
  await assert.rejects(()=>loader(202,'GROUP_CONFIRM',0,[{stage_id:26,display_ids:[107]}]),/not enabled/);
  await assert.rejects(()=>loader(186,'FINISH_TRAILER_PACK',0),/Reconcile/);
  await assert.rejects(()=>loader(186,'GROUP_CONFIRM',0,[{stage_id:44,display_ids:[114,999]}]),/membership changed/);
  await loader(186,'GROUP_CONFIRM',0,[lollipopGroups[0]]);
  await assert.rejects(()=>loader(186,'FINISH_TRAILER_PACK',1),/Reconcile/);
  await assert.rejects(()=>loader(186,'GROUP_CONFIRM',0,[lollipopGroups[1]]),/changed or is closed/);
  await loader(186,'GROUP_CONFIRM',1,[lollipopGroups[1]]);
  await loader(186,'FINISH_TRAILER_PACK',2);
  const lollipopPack=(await q('SELECT * FROM ops.takedown_pack_status WHERE setup_session_id=2 AND container_id=186'))[0];
  assert.equal(lollipopPack.state,'CHECKED'); assert.equal(lollipopPack.accurate,true); assert.deepEqual(lollipopPack.seen,[114,115]);
  assert.deepEqual(await q('SELECT task_id,event_type FROM ops.takedown_check_event WHERE container_id=186 ORDER BY revision'),
    [{task_id:null,event_type:'GROUP_CONFIRM'},{task_id:null,event_type:'GROUP_CONFIRM'},{task_id:null,event_type:'END_CHECK'}]);
  assert.equal((await q('SELECT count(*)::int n FROM ops.setup_movement_event'))[0].n,0);
  // A scheduled report survives the new migration. Network work can then
  // be reported without a fabricated plan, with optimistic continuation.
  await field(food,'REPORT',34,{actual_date:'2027-01-02',actual_crew:2,minutes:30,percent_done:50});
  await sql('Setup/Database/423_takedown_unscheduled_network.sql');
  await plan({action:'NETWORK_ALL'});
  const network=await task(25,'NETWORK');
  const report=async(t,pct,rev=0,extra={})=>command('report_takedown_unscheduled_network',{
    task_id:t.task_id,task_revision:t.revision,plan_revision:0,report_revision:rev,
    actual_date:'2027-01-01',actual_crew:1,minutes:20,percent_done:pct,notes:'Network fixture',...extra
  },'captain@example.invalid');
  await assert.rejects(()=>report(race,50),/Only active network/);
  await report(network,50);
  const first=(await q('SELECT * FROM ops.takedown_report WHERE task_id=$1',[network.task_id]))[0];
  assert.equal(first.plan_revision,null);assert.equal(first.work_date,null);assert.equal(first.shift,null);
  assert.equal(first.captain_person_id,null);assert.equal(first.reporter,2);
  assert.equal(first.task_snapshot.task_name,network.task_name);
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_plan WHERE task_id=$1',[network.task_id]))[0].n,0);
  await assert.rejects(()=>report(network,100),/Network report changed/);
  await assert.rejects(()=>report(network,20,first.report_id),/cannot reduce/);
  await report(network,100,first.report_id);
  await assert.rejects(()=>schedule(network),/Reported work is protected/);
  const networkScheduled=await task(40,'NETWORK');
  await schedule(networkScheduled);
  await assert.rejects(()=>report(networkScheduled,50),/assignment changed/);
  await field(networkScheduled,'REPORT',34,{actual_date:'2027-01-02',actual_crew:1,minutes:15,percent_done:100});
  await sql('Setup/Database/423_takedown_unscheduled_network.sql');
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_report WHERE plan_revision IS NULL'))[0].n,2);
  assert.equal((await q('SELECT count(*)::int n FROM ops.takedown_report WHERE plan_revision IS NOT NULL'))[0].n,2);
  console.log('Network reports: existing scheduled history, unscheduled actuals, stale revisions and completion PASS');
  // The read-only controller coverage report describes candidates, not a
  // confirmed Home map. Fixture-only controller inventory and observations.
  await db.exec(`
    CREATE TABLE ref.controller_status(controller_status_id integer PRIMARY KEY,controller_status_name text);
    INSERT INTO ref.controller_status VALUES(1,'DEPLOYED'),(2,'AVAILABLE'),(3,'REPAIR');
    CREATE TABLE ref.controller(controller_id bigint PRIMARY KEY,controller_status_id integer,year_deployed integer,
      is_display_attached boolean,current_location_code text);
    INSERT INTO ref.controller VALUES(1001,1,2024,true,'RACK-FIXTURE'),(1002,1,2025,false,NULL),
      (1003,3,2026,NULL,NULL),(1004,2,2025,NULL,NULL);
    CREATE TABLE ref.controller_display(controller_id bigint,display_id bigint,placement_note text);
    INSERT INTO ref.controller_display VALUES(1001,101,'mount review'),(1001,102,'served display'),
      (1002,111,'storage provision unknown');
    ALTER TABLE ops.setup_movement_event RENAME CONSTRAINT fixture_event_type TO ck_setup_movement_event_type;
  `);
  await sql('Setup/Database/077_add_setup_controller_location.sql');
  await db.exec(`
    INSERT INTO ops.setup_movement_event(setup_session_id,event_type,controller_id,destination_stage_id,occurred_at,controller_request)
      VALUES(2,'CONTROLLER_MOVE',1001,25,'2026-10-01T15:00:00Z','[]'),(2,'CONTROLLER_MOVE',1001,4,'2026-11-01T15:00:00Z','[]'),
      (2,'CONTROLLER_MOVE',1003,40,'2026-11-01T15:00:00Z','[]');
  `);
  const coverage=await sql('Setup/Acceptance/423_controller_return_coverage_preview.sql');
  const roster=coverage.find(r=>r.rows?.some(x=>x.destination_review))?.rows;
  assert.deepEqual(roster.map(x=>Number(x.controller_id)),[1001,1002,1003]); // one each, even multiple assignments/observations
  assert.equal(roster[0].wiring_assignments.length,2);
  assert.equal(roster[0].last_observed_stage,'Food Collection');
  assert.equal(roster[1].destination_review,'REVIEW_STORAGE_CONTAINER_OR_RED_TRAILER');
  assert.equal(roster[1].last_2026_observation_at,null);
  assert.equal(roster[2].destination_review,'REVIEW_DESTINATION_UNKNOWN');
  assert.equal((await q('SELECT count(*)::int n FROM ops.setup_movement_event'))[0].n,3);
  console.log('Controller candidate coverage: read-only; distinct IDs, no inferred Home, current-season evidence PASS');
  console.log('Phase 3 actual SQL: explicit/default/empty materials, issued snapshots, protected work, grouped pack authorization, membership, holds, Arch and Antenna Trailer release and audit PASS');
}finally{await db.close();}
