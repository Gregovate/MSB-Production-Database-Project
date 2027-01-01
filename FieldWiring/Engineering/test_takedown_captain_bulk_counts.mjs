// #504 disposable PostgreSQL-compatible fixture. No Production connection.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const root=new URL('../../',import.meta.url);
const db=new PGlite();
await db.exec(`
CREATE ROLE fieldwiring_app; CREATE ROLE directus_app;
CREATE SCHEMA ops; CREATE SCHEMA ref;
CREATE TABLE ops.setup_session(setup_session_id bigint,season_year integer,session_status text);
CREATE TABLE ref.container(container_id integer, description text,container_type_id integer,location_code text);
CREATE TABLE ref.container_type(container_type_id integer,container_type_name text);
CREATE TABLE ref.display(display_id bigint,display_name text,color text,label_required boolean,container_id integer,display_status_id integer);
CREATE TABLE ref.display_status(display_status_id integer, display_status_name text);
CREATE TABLE ops.takedown_trailer_units(container_id integer);
CREATE TABLE ops.takedown_pack_groups(container_id integer,stage_id integer,stage_name text,display_ids integer[]);
CREATE TABLE ops.takedown_plan(setup_session_id bigint,task_id bigint,scheduled boolean,revision integer,captain_person_id bigint);
CREATE TABLE ref.person(person_id bigint,first_name text,last_name text);
CREATE TABLE ref.stage(stage_id integer,stage_name text);
CREATE TABLE ref.takedown_task(task_id bigint,stage_id integer);
CREATE TABLE ops.takedown_check(setup_session_id bigint,container_id integer,revision integer,state text,seen integer[],holds jsonb,issue text,pickup_spot text,checker integer,kit_confirmed boolean);
CREATE TABLE ops.takedown_check_event(setup_session_id bigint,container_id integer,revision integer,task_id bigint,event_type text,display_id integer,note text,actor bigint,actor_name text,occurred_at timestamptz);
CREATE TABLE ops.setup_movement_event(setup_session_id bigint,container_id integer,event_type text,notes text,destination_location_note text,setup_movement_event_id integer,occurred_at timestamptz);
CREATE TABLE ops.takedown_required(setup_session_id bigint,container_id integer,task_id bigint);
CREATE TABLE ops.takedown_recorded_stage(setup_session_id bigint,container_id integer,recorded_stage_id integer);
CREATE FUNCTION ref.setup_execution_actor(email text,person bigint) RETURNS TABLE(directus_user_id uuid,person_id bigint,display_name text) LANGUAGE sql AS $$
SELECT '12345678-1234-1234-1234-123456789012'::uuid,CASE WHEN email='captain@example.org' THEN 17 ELSE 18 END::bigint,email $$;
CREATE FUNCTION ref.setup_captain_person_list() RETURNS TABLE(person_id bigint) LANGUAGE sql AS $$ SELECT 17::bigint $$;
INSERT INTO ops.setup_session VALUES(2,2026,'PLANNING');
INSERT INTO ref.container VALUES(44,'Wraps',5,'RA'),(120,'Cones',5,'RA'),(14,'Panels',5,'RA');
INSERT INTO ref.container_type VALUES(5,'Wood Pallet');
INSERT INTO ref.display_status VALUES(1,'ACTIVE');
INSERT INTO ref.display VALUES(1,'Wrap red','Red',false,44,1),(2,'Wrap green','Green',false,44,1),(3,'Sign','White',true,44,1),(4,'Panel','White',true,14,1);
INSERT INTO ops.takedown_required VALUES(2,44,1),(2,120,1),(2,14,1);
INSERT INTO ops.takedown_plan VALUES(2,1,true,3,17),(2,2,true,1,18),(2,3,false,1,19);
INSERT INTO ref.person VALUES(17,'Assigned','Captain'),(18,'Shared','Captain'),(19,'Unscheduled','Captain');
INSERT INTO ref.stage VALUES(4,'04-Food Collection-FC'),(5,'05-Shared'),(6,'06-Unscheduled');
INSERT INTO ref.takedown_task VALUES(1,4),(2,5),(3,6);
INSERT INTO ops.takedown_required VALUES(2,44,2),(2,44,3);
INSERT INTO ops.takedown_check VALUES(2,44,1,'OPEN',ARRAY[3],'[]',NULL,NULL,NULL,false),
(2,120,1,'OPEN','{}','[]',NULL,NULL,NULL,false),(2,14,1,'OPEN',ARRAY[4],'[]',NULL,NULL,NULL,false);
`);
const base=fs.readFileSync(new URL('Setup/Database/423_takedown_loader_progress.sql',root),'utf8');
await db.exec(base.slice(base.indexOf('CREATE OR REPLACE VIEW ops.takedown_pack_status AS'),base.indexOf('-- Movement operators')));
await db.exec(fs.readFileSync(new URL('Setup/Database/423_takedown_captain_bulk_counts.sql',root),'utf8'));
const count=async(email,cid,rev,counts,mode='BULK')=>db.query(
  'SELECT ops.takedown_captain_count($1,2026,$2::jsonb)',[email,JSON.stringify({task_id:1,plan_revision:3,container_id:cid,check_revision:rev,count_mode:mode,counts})]);
const status=async cid=>(await db.query('SELECT * FROM ops.takedown_pack_status WHERE container_id=$1',[cid])).rows[0];
assert.equal((await status(14)).accurate,true);
assert.equal((await status(44)).accurate,false);
await db.exec("UPDATE ops.takedown_check SET seen=ARRAY[1,2,3],state='READY' WHERE container_id=44");
assert.equal((await status(44)).accurate,true); // preserve previously verified release
await db.exec("UPDATE ops.takedown_check SET seen=ARRAY[3],state='OPEN' WHERE container_id=44");
await assert.rejects(count('loader@example.org',44,1,{Red:1,Green:1}),/assigned Captain/i);
await count('captain@example.org',44,1,{Red:0,Green:1});
assert.equal((await status(44)).accurate,false);
assert.deepEqual((await status(44)).bulk_count_evidence.counts,{Red:0,Green:1});
await assert.rejects(count('captain@example.org',44,1,{Red:1,Green:1}),/Packing changed/i);
await count('captain@example.org',44,2,{Red:1,Green:1});
assert.equal((await status(44)).accurate,true);
assert.deepEqual((await status(44)).seen,[3]); // no fictitious individual scans
// Compile exact runtime projection statements against the new view.
const movement=fs.readFileSync(new URL('Setup/Application/setup_movement_repository.py',root),'utf8');
const q1=movement.slice(movement.indexOf('SELECT c.container_id,c.description,c.container_type_id=2 AS kit,',movement.indexOf('def _receiving_unit')),movement.indexOf('""", (year,cid))',movement.indexOf('def _receiving_unit'))).replace('%s','2026').replace('%s','44');
const receipt=(await db.query(q1)).rows[0];
assert.equal(receipt.can_verify,false);
assert.equal(receipt.bulk_count_evidence.counts.Red,1);
assert.deepEqual(receipt.packing_captains,[
  {name:'Assigned Captain',stage:'04-Food Collection-FC'},
  {name:'Shared Captain',stage:'05-Shared'}
]);
const scheduling=fs.readFileSync(new URL('Setup/Application/setup_scheduling_board_repository.py',root),'utf8');
const pos=scheduling.indexOf('SELECT r.task_id,r.container_id,k.description');
const q2=scheduling.slice(pos,scheduling.indexOf('""",(sid,))',pos)).replace('%s','2');
assert.equal((await db.query(q2)).rows.find(r=>r.container_id===44).bulk_count_evidence.counts.Red,1);
await db.exec("UPDATE ops.takedown_check SET seen='{}' WHERE container_id=44");
assert.equal((await status(44)).accurate,false); // sponsor sign still requires QR
await db.exec("UPDATE ops.takedown_check SET seen=ARRAY[3] WHERE container_id=44");
await db.exec("UPDATE ref.display SET color='Blue' WHERE display_id=1");
assert.equal((await status(44)).accurate,false); // canonical group changed
await count('captain@example.org',120,1,{'Actual items':47},'INVENTORY_EXCEPTION');
assert.equal((await status(120)).accurate,false);
assert.equal((await status(120)).bulk_count_evidence.counts['Actual items'],47);
await count('captain@example.org',14,1,{'Actual items':8},'INVENTORY_EXCEPTION');
assert.equal((await status(14)).accurate,false);
assert.deepEqual((await db.query("SELECT has_function_privilege('fieldwiring_app','ops.takedown_captain_count(text,integer,jsonb)','EXECUTE') AS allowed,has_function_privilege('directus_app','ops.takedown_captain_count(text,integer,jsonb)','EXECUTE') AS denied")).rows[0],{allowed:true,denied:false});
await db.close();
console.log('Captain count fixture PASS — unauthorized, stale, mismatch, labels, manifest change, missing inventory, ACL');
