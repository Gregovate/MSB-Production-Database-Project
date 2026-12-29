-- #423. EMPTY disposable PostgreSQL database only. Existing schemas fail closed.
-- From this folder on Linux, use psql -X -f setup_423_takedown_fixture.sql
-- Load the report without modifying its SELECT or relying on nested query buffers.
\set ON_ERROR_STOP on
\set report `cat setup_423_takedown_review.sql`
BEGIN;
CREATE SCHEMA ref;
CREATE SCHEMA ops;
CREATE TABLE ref.setup_task(setup_task_id bigint, task_name text, stage_id int,
    lor_scene_id bigint, task_action_type text, normal_crew_min int, normal_crew_max int,
    expected_duration_minutes int, requires_display_material boolean, active_flag boolean);
CREATE TABLE ref.stage(stage_id int, stage_name text);
CREATE TABLE ref.lor_scene(lor_scene_id bigint, scene_name text);
CREATE TABLE ref.setup_task_dependency(setup_task_id bigint, prerequisite_setup_task_id bigint);
CREATE TABLE ref.setup_task_resource(setup_task_id bigint, setup_resource_id int,
    quantity_required int, requirement_type text);
CREATE TABLE ref.setup_resource(setup_resource_id int,resource_name text);
CREATE TABLE ref.setup_task_display(setup_task_id bigint,display_id bigint);
CREATE TABLE ref.setup_task_container_support(setup_task_id bigint,container_id int,relationship_type text);
CREATE TABLE ref.container(container_id int,container_type_id int,description text,location_code text);
CREATE TABLE ref.display(display_id bigint,display_name text,container_id int,display_status_id int);
CREATE TABLE ref.display_status(display_status_id int,display_status_name text);
CREATE TABLE ops.setup_session(setup_session_id bigint,season_year int);
CREATE TABLE ops.setup_session_task(setup_session_id bigint,setup_session_task_id bigint,
    setup_task_id bigint,included_flag boolean,qc_check_flag boolean,task_origin text,
    annual_task_name text,annual_stage_id int,annual_lor_scene_id bigint);
CREATE TABLE ops.setup_movement_event(setup_session_id bigint,setup_movement_event_id bigint,
    container_id int,event_type text,occurred_at timestamptz,destination_stage_id int,
    destination_location_note text);
INSERT INTO ops.setup_session VALUES (8,2026),(9,2027);
INSERT INTO ref.stage VALUES (1,'Food Collection'),(2,'Arches');
INSERT INTO ref.lor_scene VALUES (1,'01-Food-FC'),(2,'02-Arch Entry');
INSERT INTO ref.setup_task VALUES
    (1,'Install sign',1,1,'WORK',2,4,60,true,true),
    (2,'Unload Arch Trailer',2,2,'UNLOAD_CONTAINER',2,3,40,true,true),
    (3,'Locates',2,NULL,'WORK',1,1,5,false,true),
    (4,'Retired',1,NULL,'WORK',1,1,10,false,false),
    (5,'Hookup',2,NULL,'WORK',1,1,20,false,true);
INSERT INTO ops.setup_session_task VALUES
    (8,11,1,true,false,'REUSABLE',NULL,NULL,NULL),
    (8,12,2,true,false,'REUSABLE',NULL,NULL,NULL),
    (8,13,NULL,true,true,'SEASON_ONLY','Final check',1,NULL),
    (9,14,1,true,true,'REUSABLE',NULL,NULL,NULL);
INSERT INTO ref.setup_task_dependency VALUES (1,2);
INSERT INTO ref.setup_resource VALUES (1,'Lift');
INSERT INTO ref.setup_task_resource VALUES (1,1,2,'REQUIRED');
INSERT INTO ref.container VALUES (7,2,'Kit','A1'),(8,2,'Shared kit',NULL),(34,1,'Arch Trailer','B2');
INSERT INTO ref.setup_task_container_support VALUES
    (1,7,'KIT'),(2,34,'REQUIRED_CONTAINER'),(1,34,'SUPPORT');
INSERT INTO ref.display_status VALUES (1,'Active'),(2,'Retired');
INSERT INTO ref.display VALUES (1,'Sign',34,1),(2,'Unassigned',NULL,1),(3,'Old',7,2);
INSERT INTO ref.setup_task_display VALUES (1,1),(4,2),(1,3);
INSERT INTO ops.setup_movement_event VALUES
    (8,1,7,'PICKED','2026-10-01',1,NULL),(8,2,7,'RETURNED','2026-10-01',NULL,NULL),
    (9,3,7,'PICKED','2027-01-02',1,NULL);

CREATE TEMP VIEW review AS
:report
;
DO $check$
BEGIN
    IF (SELECT count(*) FROM review) <> 10
       OR EXISTS (SELECT FROM review WHERE show_season<>2026 OR takedown_start<>DATE '2027-01-01')
       OR NOT EXISTS (SELECT FROM review WHERE kind='CATALOG' AND source_id=1 AND scene IS NULL
            AND suggestion='DISMANTLE' AND container_ids=ARRAY[7,34]
            AND evidence->'setup_prerequisites'='[2]'::jsonb AND evidence#>>'{resources,0,1}'='Lift')
       OR NOT EXISTS (SELECT FROM review WHERE scene='02-Arch Entry'
            AND suggestion='REVIEW TRAILER ORDER' AND review_notes LIKE 'Resolve%')
       OR NOT EXISTS (SELECT FROM review WHERE kind='KIT' AND source_id=7 AND review_notes='Check Home first')
       OR NOT EXISTS (SELECT FROM review WHERE kind='KIT' AND source_id=8 AND review_notes LIKE '%Missing Home%')
       OR NOT EXISTS (SELECT FROM review WHERE kind='CONTAINER' AND review_notes LIKE 'Shared%')
       OR NOT EXISTS (SELECT FROM review WHERE kind='DISPLAY' AND source_id=2 AND review_notes LIKE '%inherited%')
       OR NOT EXISTS (SELECT FROM review WHERE kind='SEASON_ONLY' AND suggestion='REVIEW STAGE CLOSEOUT')
       OR NOT EXISTS (SELECT FROM review WHERE suggestion='REVIEW OMIT LOCATES' AND draft_name IS NULL)
       OR NOT EXISTS (SELECT FROM review WHERE suggestion='REVIEW DISCONNECT ONLY' AND draft_name IS NULL)
    THEN RAISE EXCEPTION 'Takedown review regression';
    END IF;
END $check$;
ROLLBACK;
