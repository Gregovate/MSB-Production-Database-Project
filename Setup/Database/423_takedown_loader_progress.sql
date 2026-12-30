-- #423. Apply after 423_takedown_planning.sql. Trailer scans can precede task assignment.
BEGIN;
ALTER TABLE ops.takedown_check_event ALTER COLUMN task_id DROP NOT NULL;
ALTER TABLE ops.takedown_check_event DROP CONSTRAINT IF EXISTS takedown_loader_event;
ALTER TABLE ops.takedown_check_event ADD CONSTRAINT takedown_loader_event CHECK (
 task_id IS NOT NULL OR (note IS NOT DISTINCT FROM 'Trailer Loading' AND display_id IS NOT NULL
 AND event_type IN ('SCAN','REMOVE','DUPLICATE'))
 OR (event_type='REMOVE' AND display_id IS NOT NULL AND note IS NOT NULL
     AND note ~ '^Scanned at assigned container C[0-9]+$'));
CREATE OR REPLACE VIEW ops.takedown_pack_status AS
WITH units AS (
 SELECT DISTINCT setup_session_id,container_id FROM ops.takedown_required WHERE container_id IS NOT NULL
 UNION SELECT setup_session_id,container_id FROM ops.takedown_check
 -- An unscheduled destination needs the warning before its own first scan.
 UNION SELECT k.setup_session_id,d.container_id FROM ops.takedown_check k
 JOIN ref.display d ON d.display_id=ANY(k.seen) WHERE d.container_id IS NOT NULL
), expected AS (
 SELECT d.container_id,array_agg(d.display_id::integer ORDER BY d.display_id) AS ids,
 jsonb_agg(jsonb_build_object('id',d.display_id,'name',d.display_name) ORDER BY d.display_id) AS contents
 FROM ref.display d JOIN ref.display_status st USING(display_status_id)
 WHERE upper(st.display_status_name)='ACTIVE' GROUP BY d.container_id
)
SELECT u.setup_session_id,c.container_id,c.description,c.container_type_id=2 AS kit,
 coalesce(e.ids,'{}'::integer[]) AS expected_ids,coalesce(e.contents,'[]'::jsonb) AS expected,
 coalesce(k.revision,0) AS revision,coalesce(k.state,'NEW') AS state,coalesce(k.seen,'{}'::integer[]) AS seen,
 k.issue,k.pickup_spot,k.checker,k.kit_confirmed,
 coalesce(k.issue IS NULL AND CASE WHEN c.container_type_id=2 THEN k.kit_confirmed
 ELSE cardinality(e.ids)>0 AND k.seen @> e.ids AND e.ids @> k.seen
  AND jsonb_array_length(h.holds)=0
  END,false) AS accurate,h.holds
FROM units u JOIN ref.container c USING(container_id)
LEFT JOIN expected e USING(container_id) LEFT JOIN ops.takedown_check k USING(setup_session_id,container_id)
CROSS JOIN LATERAL (
 -- Show the actual conflicting unit. A removal requires new evidence only for that display.
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',x.did,'container',x.cid) ORDER BY x.did,x.cid),'[]') AS holds
 FROM (
  SELECT d.did,other.container_id AS cid FROM unnest(e.ids) d(did)
  JOIN ops.takedown_check other ON other.setup_session_id=u.setup_session_id
   AND other.container_id<>u.container_id AND d.did=ANY(other.seen)
  UNION
  SELECT removal.display_id,NULL::integer FROM ops.takedown_check_event removal
  WHERE removal.setup_session_id=u.setup_session_id AND removal.event_type='REMOVE'
   AND removal.display_id=ANY(e.ids)
   AND NOT EXISTS(SELECT FROM ops.takedown_check_event scan WHERE scan.setup_session_id=u.setup_session_id
      AND scan.container_id=u.container_id AND scan.display_id=removal.display_id AND scan.event_type IN ('SCAN','DUPLICATE')
      AND scan.occurred_at>removal.occurred_at)
 ) x
) h;

-- Movement operators may record observations only. Captain release and physical loading stay separate.
CREATE OR REPLACE FUNCTION ops.takedown_loader_scan(
 p_email text,p_year integer,cid integer,rev integer,did integer,op text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $loader$
DECLARE a record; sid bigint; k record; conflict_id integer;
BEGIN
 SELECT * INTO STRICT a FROM ref.setup_movement_actor(p_email);
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
  AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 PERFORM pg_advisory_xact_lock(-p_year,0);
 PERFORM pg_advisory_xact_lock(-p_year,cid);
 IF did IS NULL OR did<=0 OR NOT EXISTS(SELECT FROM ref.display WHERE display_id=did) THEN
  RAISE EXCEPTION 'Unknown display. Check label before continuing.' USING ERRCODE='22023';
 END IF;
 INSERT INTO ops.takedown_check(setup_session_id,container_id) VALUES(sid,cid) ON CONFLICT DO NOTHING;
 SELECT * INTO STRICT k FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF k.revision IS DISTINCT FROM rev OR k.kit OR k.state<>'OPEN' OR k.issue IS NOT NULL
 OR cardinality(k.expected_ids)=0 OR EXISTS(SELECT FROM ops.setup_movement_event e
  WHERE e.setup_session_id=sid AND e.container_id=cid AND e.event_type='CONTAINER_MOVE'
   AND split_part(e.notes,' | ',1)='TAKEDOWN' AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
   AND split_part(e.notes,' | ',3)=rev::text) THEN
  RAISE EXCEPTION 'Packing changed or closed. Rescan the container.' USING ERRCODE='23505';
 END IF;
 IF op='SCAN' THEN
  SELECT other.container_id INTO conflict_id FROM ops.takedown_check other
   WHERE other.setup_session_id=sid AND other.container_id<>cid AND did=ANY(other.seen)
   ORDER BY other.container_id LIMIT 1;
  IF did=ANY(k.expected_ids) AND conflict_id IS NOT NULL THEN
   RAISE EXCEPTION 'DISP:% already scanned on C%. Refresh and scan at the assigned container.',did,
    lpad(conflict_id::text,greatest(3,length(conflict_id::text)),'0') USING ERRCODE='22023';
  END IF;
  IF did=ANY(k.seen) THEN op:='DUPLICATE'; ELSE k.seen:=array_append(k.seen,did); END IF;
 ELSIF op='REMOVE' AND did=ANY(k.seen) AND NOT did=ANY(k.expected_ids) THEN
  k.seen:=array_remove(k.seen,did);
 ELSE RAISE EXCEPTION 'Check the wrong display before confirming removal.' USING ERRCODE='22023'; END IF;
 UPDATE ops.takedown_check SET seen=k.seen,revision=revision+1
  WHERE setup_session_id=sid AND container_id=cid AND revision=rev;
 IF NOT FOUND THEN RAISE EXCEPTION 'Rescan the container.' USING ERRCODE='23505'; END IF;
 INSERT INTO ops.takedown_check_event VALUES(sid,cid,rev+1,NULL,op,did,'Trailer Loading',a.person_id,a.display_name,clock_timestamp());
END $loader$;
REVOKE ALL ON FUNCTION ops.takedown_loader_scan(text,integer,integer,integer,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_loader_scan(text,integer,integer,integer,integer,text) TO fieldwiring_app;

-- A physical scan at the assigned container is the evidence for clearing a
-- previous wrong placement. No client-supplied source, release or extra tap.
CREATE OR REPLACE FUNCTION ops.takedown_scan_display(
 p_email text,p_year integer,p_data jsonb,p_pack boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $scan$
DECLARE
 sid bigint; a record; src record;
 dest integer:=(p_data->>'container_id')::integer;
 did integer:=(p_data->>'display_id')::integer;
 rev integer:=(p_data->>'check_revision')::integer;
BEGIN
 IF p_data->>'action' IS DISTINCT FROM 'SCAN' OR dest IS NULL OR did IS NULL OR rev IS NULL OR p_pack IS NULL THEN
  RAISE EXCEPTION 'Scan a display at its destination.' USING ERRCODE='22023';
 END IF;
 IF p_pack THEN
  SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 ELSE
  SELECT * INTO STRICT a FROM ref.setup_movement_actor(p_email);
 END IF;
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 PERFORM pg_advisory_xact_lock(-p_year,0);
 PERFORM pg_advisory_xact_lock(-p_year,dest);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
  AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 -- Lock the assignment through both writes. A different wrong scan must never
 -- take credit away from the correct unit or erase evidence on another unit.
 PERFORM 1 FROM ref.display d JOIN ref.display_status st USING(display_status_id)
  WHERE d.display_id=did AND d.container_id=dest AND upper(st.display_status_name)='ACTIVE' FOR SHARE OF d,st;
 IF FOUND THEN
  FOR src IN SELECT k.* FROM ops.takedown_check k WHERE k.setup_session_id=sid
    AND k.container_id<>dest AND did=ANY(k.seen) ORDER BY k.container_id FOR UPDATE
  LOOP
   IF src.state<>'OPEN' OR EXISTS(
    SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid
     AND e.container_id=src.container_id AND e.event_type='CONTAINER_MOVE'
     AND split_part(e.notes,' | ',1)='TAKEDOWN'
     AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
     AND split_part(e.notes,' | ',3)=src.revision::text)
   THEN RAISE EXCEPTION 'Previous container closed. Ask a manager to review.' USING ERRCODE='23505'; END IF;
   UPDATE ops.takedown_check SET seen=array_remove(seen,did),revision=revision+1
    WHERE setup_session_id=sid AND container_id=src.container_id;
   INSERT INTO ops.takedown_check_event VALUES(sid,src.container_id,src.revision+1,NULL,'REMOVE',did,
    'Scanned at assigned container C'||lpad(dest::text,greatest(3,length(dest::text)),'0'),
    a.person_id,a.display_name,clock_timestamp());
  END LOOP;
 END IF;
 -- Existing role, assignment, stale revision and loading checks still apply.
 -- A rejected destination scan rolls back every source change above.
 IF p_pack THEN
  PERFORM ops.takedown_field(p_email,p_year,p_data);
 ELSE
  PERFORM ops.takedown_loader_scan(p_email,p_year,dest,rev,did,'SCAN');
 END IF;
END $scan$;
REVOKE ALL ON FUNCTION ops.takedown_scan_display(text,integer,jsonb,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_scan_display(text,integer,jsonb,boolean) TO fieldwiring_app;
-- Upgrade the Phase 1 Pack command in place for existing installations.
CREATE OR REPLACE FUNCTION ops.takedown_field(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $field$
DECLARE
 sid bigint; a record; t ref.takedown_task%ROWTYPE; p ops.takedown_plan%ROWTYPE;
 op text:=p_data->>'action'; pct integer; prior integer;
 cid integer:=(p_data->>'container_id')::integer; did integer:=(p_data->>'display_id')::integer;
 note text:=nullif(btrim(p_data->>'notes'),''); k ops.takedown_check%ROWTYPE; pack record;
BEGIN
 SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
 AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 SELECT * INTO STRICT t FROM ref.takedown_task WHERE task_id=(p_data->>'task_id')::bigint;
 SELECT * INTO STRICT p FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=t.task_id AND scheduled FOR UPDATE;
 IF p.revision IS DISTINCT FROM (p_data->>'plan_revision')::integer THEN
  RAISE EXCEPTION 'Assignment changed. Refresh before recording.' USING ERRCODE='23505';
 END IF;
 IF op='STAFF' THEN
  IF NOT coalesce(a.can_manage_setup,false) OR t.staffing_class='TECHNICIAN' THEN RAISE EXCEPTION 'Manager and volunteer crew required' USING ERRCODE='42501'; END IF;
  INSERT INTO ops.takedown_staff AS s(setup_session_id,work_date,shift,captain_key,headcount,revision,changed_by)
  VALUES(sid,p.work_date,p.shift,coalesce(p.captain_person_id,0),(p_data->>'headcount')::integer,1,a.person_id)
  ON CONFLICT(setup_session_id,work_date,shift,captain_key) DO UPDATE SET headcount=excluded.headcount,
   revision=s.revision+1,changed_by=a.person_id,changed_at=now() WHERE s.revision=(p_data->>'staff_revision')::integer;
  IF NOT FOUND THEN RAISE EXCEPTION 'Staffing changed. Refresh first.' USING ERRCODE='23505'; END IF;
  RETURN;
 END IF;
 IF op='REPORT' THEN
  pct:=(p_data->>'percent_done')::integer;
  SELECT coalesce(max(percent_done),0) INTO prior FROM ops.takedown_report WHERE setup_session_id=sid AND task_id=t.task_id;
  IF prior=100 OR pct IS NULL OR pct NOT BETWEEN 1 AND 100 OR pct<prior OR
    (p_data->>'actual_date')::date IS NULL OR extract(year FROM (p_data->>'actual_date')::date) NOT IN (p_year,p_year+1)
    OR length(note)>2000 THEN RAISE EXCEPTION 'Check work date and cumulative progress. Reports cannot reduce completed work.' USING ERRCODE='22023'; END IF;
  INSERT INTO ops.takedown_report(setup_session_id,task_id,plan_revision,work_date,shift,captain_person_id,actual_date,
   actual_crew,minutes,percent_done,notes,reporter,reporter_name)
  VALUES(sid,t.task_id,p.revision,p.work_date,p.shift,p.captain_person_id,(p_data->>'actual_date')::date,
    (p_data->>'actual_crew')::integer,(p_data->>'minutes')::integer,pct,coalesce(note,''),a.person_id,a.display_name);
  UPDATE ops.takedown_plan SET revision=revision+1 WHERE setup_session_id=sid AND task_id=t.task_id;
  RETURN;
 END IF;
 IF cid IS NULL OR NOT EXISTS(SELECT FROM ops.takedown_required r WHERE r.setup_session_id=sid AND r.task_id=t.task_id AND r.container_id=cid)
 THEN RAISE EXCEPTION 'Unit does not belong to this assignment' USING ERRCODE='22023'; END IF;
 IF op IN ('KIT','READY','RESOLVE','REOPEN') AND NOT (coalesce(a.can_manage_setup,false) OR EXISTS(
   SELECT FROM ref.setup_captain_person_list() c WHERE c.person_id=a.person_id AND c.person_id=p.captain_person_id))
 THEN RAISE EXCEPTION 'Assigned Captain or Manager required' USING ERRCODE='42501'; END IF;
 IF op='BEGIN_CHECK' THEN
  INSERT INTO ops.takedown_check(setup_session_id,container_id) VALUES(sid,cid) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO STRICT k FROM ops.takedown_check WHERE setup_session_id=sid AND container_id=cid FOR UPDATE;
 IF k.revision IS DISTINCT FROM (p_data->>'check_revision')::integer THEN
  RAISE EXCEPTION 'Packing check changed. Refresh before continuing.' USING ERRCODE='23505';
 END IF;
 SELECT * INTO STRICT pack FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF op='REOPEN' AND k.state IN ('CHECKED','READY') AND note IS NOT NULL THEN
  k.state:='OPEN'; k.seen:='{}'; k.kit_confirmed:=false; k.pickup_spot:=NULL; k.checker:=NULL;
 ELSIF op='READY' AND k.state='CHECKED' AND pack.accurate AND note IS NOT NULL THEN
  k.state:='READY'; k.pickup_spot:=note;
 ELSIF k.state='OPEN' THEN
  IF op='BEGIN_CHECK' AND k.revision=0 THEN NULL;
  ELSIF op='KIT' AND pack.kit THEN k.kit_confirmed:=true;
  ELSIF op='SCAN' AND NOT pack.kit AND did>0 THEN
   IF did=ANY(pack.expected_ids) AND EXISTS(SELECT FROM ops.takedown_check other
     WHERE other.setup_session_id=sid AND other.container_id<>cid AND did=ANY(other.seen)) THEN
    RAISE EXCEPTION 'Remove this Display from the wrong Container before rescanning.' USING ERRCODE='22023';
   END IF;
   IF did=ANY(k.seen) THEN op:='DUPLICATE'; ELSE k.seen:=array_append(k.seen,did); END IF;
  -- A physical removal is its own audited event. Protect valid scans.
  ELSIF op='REMOVE' AND NOT pack.kit AND did=ANY(k.seen) AND NOT did=ANY(pack.expected_ids) THEN
   k.seen:=array_remove(k.seen,did);
  ELSIF op='ISSUE' AND k.issue IS NULL AND note IS NOT NULL THEN k.issue:=note;
  ELSIF op='RESOLVE' AND k.issue IS NOT NULL AND note IS NOT NULL THEN k.issue:=NULL;
  ELSIF op='END_CHECK' AND pack.accurate THEN k.state:='CHECKED'; k.checker:=a.person_id;
  ELSE RAISE EXCEPTION 'Reconcile missing or unexpected items and exceptions before ending the check.' USING ERRCODE='22023'; END IF;
 ELSE RAISE EXCEPTION 'Check the current packing status, notes and pickup spot.' USING ERRCODE='22023'; END IF;
 UPDATE ops.takedown_check SET state=k.state,seen=k.seen,kit_confirmed=k.kit_confirmed,issue=k.issue,
  pickup_spot=k.pickup_spot,checker=k.checker,revision=revision+1 WHERE setup_session_id=sid AND container_id=cid;
 INSERT INTO ops.takedown_check_event VALUES(sid,cid,k.revision+1,t.task_id,op,did,note,a.person_id,a.display_name,clock_timestamp());
END $field$;
REVOKE ALL ON FUNCTION ops.takedown_field(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_field(text,integer,jsonb) TO fieldwiring_app;

-- Keep the display-to-Stage evidence behind takedown_required before its
-- container grouping. An unscheduled Stage is still a physical packing stop.
CREATE OR REPLACE VIEW ops.takedown_display_stages AS
WITH source AS (
 SELECT a.setup_session_id,t.stage_id,t.setup_task_id,t.lor_scene_id
 FROM ref.setup_task t JOIN ops.setup_session_task a USING(setup_task_id)
 WHERE a.included_flag AND t.active_flag
), displays AS (
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM source s JOIN ref.setup_task_display d USING(setup_task_id)
 UNION
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM source s JOIN ref.lor_scene_display d USING(lor_scene_id)
 WHERE NOT EXISTS(SELECT FROM ref.setup_task_display x WHERE x.setup_task_id=s.setup_task_id)
)
SELECT DISTINCT d.setup_session_id,d.display_id,s.stage_id,s.stage_name
FROM displays d JOIN ref.stage s USING(stage_id);
GRANT SELECT ON ops.takedown_display_stages TO fieldwiring_app;
-- Follow the movement writer's current event, including offline ordering.
-- A GPS-only move, free text or trailer scan supersedes a prior named Stage.
-- Never use the operator's selected packing task as physical evidence.
CREATE OR REPLACE VIEW ops.takedown_recorded_stage AS
SELECT c.setup_session_id,c.container_id,min(s.stage_id) AS recorded_stage_id
FROM ops.setup_container_state c
JOIN ops.setup_movement_event e ON e.setup_movement_event_id=c.last_movement_event_id
 AND e.setup_session_id=c.setup_session_id AND e.container_id=c.container_id
JOIN ref.stage s ON e.notes='TAKEDOWN | PARK_STAGING | park_stage=' || btrim(s.stage_name)
WHERE e.event_type='CONTAINER_MOVE' AND nullif(btrim(s.stage_name),'') IS NOT NULL
GROUP BY c.setup_session_id,c.container_id HAVING count(*)=1;
GRANT SELECT ON ops.takedown_recorded_stage TO fieldwiring_app;
COMMIT;
