-- GAL 2027-01-01 #512 — physical Container Pack independent of scheduling.
-- Preserve task-specific commands and existing transfer/receipt evidence.
BEGIN;
ALTER TABLE ops.takedown_check_event DROP CONSTRAINT takedown_loader_event;
ALTER TABLE ops.takedown_check_event ADD CONSTRAINT takedown_loader_event CHECK (
 task_id IS NOT NULL OR (note IS NOT DISTINCT FROM 'Trailer Loading' AND display_id IS NOT NULL
 AND event_type IN ('SCAN','REMOVE','DUPLICATE'))
 OR (event_type='REMOVE' AND display_id IS NOT NULL AND note IS NOT NULL
     AND note ~ '^Scanned at assigned container C[0-9]+$')
 OR (note IS NOT DISTINCT FROM 'Dedicated trailer packing' AND display_id IS NULL
     AND event_type IN ('GROUP_CONFIRM','END_CHECK'))
 OR (note IS NOT DISTINCT FROM 'Physical container packing' AND display_id IS NOT NULL
     AND event_type IN ('SCAN','REMOVE','DUPLICATE'))
 OR (note IS NOT DISTINCT FROM 'Physical container packing' AND display_id IS NULL
     AND event_type IN ('BEGIN_CHECK','KIT','END_CHECK'))
 OR (note IS NOT NULL AND starts_with(note,'Physical container packing | ') AND display_id IS NULL
     AND event_type IN ('ISSUE','RESOLVE','REOPEN','READY'))
 OR (note IS NOT NULL AND note LIKE '%"context": "CONTAINER_PACK"%' AND display_id IS NULL
     AND event_type='BULK_COUNT'));

CREATE OR REPLACE FUNCTION ops.takedown_container_pack(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $physical$
DECLARE
 a record; sid bigint; k ops.takedown_check%ROWTYPE; pack record; src record; item record;
 cid integer:=(p_data->>'container_id')::integer;
 did integer:=(p_data->>'display_id')::integer;
 rev integer:=(p_data->>'check_revision')::integer;
 op text:=p_data->>'action';
 note text:=nullif(btrim(p_data->>'notes'),'');
 event_note text:='Physical container packing';
 counts jsonb:=p_data->'counts'; mode text:=p_data->>'count_mode'; expected_counts jsonb;
 captain_or_manager boolean;
BEGIN
 IF cid IS NULL OR cid<=0 OR rev IS NULL OR rev<0 OR op IS NULL OR op NOT IN
    ('BEGIN_CHECK','SCAN','REMOVE','END_CHECK','READY','KIT','ISSUE','RESOLVE','REOPEN','CAPTAIN_COUNT')
    OR (op IN ('SCAN','REMOVE') AND (did IS NULL OR did<=0))
    OR (op NOT IN ('SCAN','REMOVE') AND did IS NOT NULL)
    OR length(note)>500 THEN
   RAISE EXCEPTION 'Check the physical Container, action and revision.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 captain_or_manager:=coalesce(a.can_manage_setup,false) OR EXISTS(
    SELECT FROM ref.setup_captain_person_list() cp WHERE cp.person_id=a.person_id);
 IF op IN ('KIT','READY','RESOLVE','REOPEN','CAPTAIN_COUNT') AND NOT captain_or_manager THEN
   RAISE EXCEPTION 'Park Captain or Manager required.' USING ERRCODE='42501';
 END IF;
 -- Existing packing and issued-material commands share these locks.
 PERFORM pg_advisory_xact_lock(-p_year,0);
 PERFORM pg_advisory_xact_lock(-p_year,cid);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
 AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 PERFORM 1 FROM ref.container c WHERE c.container_id=cid FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Unknown Container.' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT FROM ops.takedown_trailer_units tr WHERE tr.container_id=cid) THEN
   RAISE EXCEPTION 'Use the existing dedicated trailer packing workflow.' USING ERRCODE='22023';
 END IF;
 IF EXISTS(SELECT FROM ops.takedown_required r JOIN ops.takedown_plan p USING(setup_session_id,task_id)
    WHERE r.setup_session_id=sid AND r.container_id=cid AND p.scheduled) THEN
   RAISE EXCEPTION 'A scheduled packing assignment now exists. Rescan and use that assignment.' USING ERRCODE='23505';
 END IF;
 -- Guard before creating a row, including a missed-receipt at revision zero.
 IF EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=cid
   AND e.event_type='CONTAINER_MOVE' AND split_part(e.notes,' | ',1)='TAKEDOWN'
   AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
   AND split_part(e.notes,' | ',3)=rev::text) THEN
   RAISE EXCEPTION 'Already loaded or received. Ask a Manager to review.' USING ERRCODE='23505';
 END IF;
 IF op='BEGIN_CHECK' THEN
   INSERT INTO ops.takedown_check(setup_session_id,container_id) VALUES(sid,cid) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO STRICT k FROM ops.takedown_check WHERE setup_session_id=sid AND container_id=cid FOR UPDATE;
 IF k.revision IS DISTINCT FROM rev THEN
   RAISE EXCEPTION 'Packing check changed. Rescan the Container.' USING ERRCODE='23505';
 END IF;
 -- Lock current membership during verification and cross-container correction.
 PERFORM 1 FROM ref.display d WHERE d.container_id=cid OR d.display_id=did FOR SHARE OF d;
 SELECT * INTO STRICT pack FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF op='REOPEN' AND k.state IN ('CHECKED','READY') AND note IS NOT NULL THEN
   k.state:='OPEN'; k.seen:='{}'; k.kit_confirmed:=false; k.pickup_spot:=NULL; k.checker:=NULL;
   event_note:=event_note||' | '||note;
 ELSIF op='READY' AND k.state='CHECKED' AND pack.accurate AND note IS NOT NULL THEN
   k.state:='READY'; k.pickup_spot:=note; event_note:=event_note||' | '||note;
 ELSIF k.state='OPEN' THEN
   IF op='BEGIN_CHECK' AND rev=0 THEN NULL;
   ELSIF op='KIT' AND pack.kit THEN k.kit_confirmed:=true;
   ELSIF op='SCAN' AND NOT pack.kit AND EXISTS(SELECT FROM ref.display WHERE display_id=did) THEN
     IF EXISTS(SELECT FROM ops.takedown_bulk_groups g WHERE g.container_id=cid AND did=ANY(g.ids)) THEN
       RAISE EXCEPTION 'Unlabelled contents must be counted.' USING ERRCODE='22023';
     END IF;
     IF did=ANY(pack.expected_ids) THEN
       -- Only a scan at the currently assigned Container can correct a
       -- previous open wrong-placement event. Never erase closed evidence.
       FOR src IN SELECT other.* FROM ops.takedown_check other
         WHERE other.setup_session_id=sid AND other.container_id<>cid AND did=ANY(other.seen)
         ORDER BY other.container_id FOR UPDATE
       LOOP
         IF src.state<>'OPEN' OR EXISTS(SELECT FROM ops.setup_movement_event e
           WHERE e.setup_session_id=sid AND e.container_id=src.container_id
             AND e.event_type='CONTAINER_MOVE' AND split_part(e.notes,' | ',1)='TAKEDOWN'
             AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
             AND split_part(e.notes,' | ',3)=src.revision::text) THEN
           RAISE EXCEPTION 'Previous Container closed. Ask a Manager to review.' USING ERRCODE='23505';
         END IF;
         UPDATE ops.takedown_check SET seen=array_remove(seen,did),revision=revision+1
           WHERE setup_session_id=sid AND container_id=src.container_id;
         INSERT INTO ops.takedown_check_event VALUES(sid,src.container_id,src.revision+1,NULL,'REMOVE',did,
           'Scanned at assigned container C'||lpad(cid::text,greatest(3,length(cid::text)),'0'),
           a.person_id,a.display_name,clock_timestamp());
       END LOOP;
     END IF;
     IF did=ANY(k.seen) THEN op:='DUPLICATE'; ELSE k.seen:=array_append(k.seen,did); END IF;
   ELSIF op='REMOVE' AND NOT pack.kit AND did=ANY(k.seen) AND NOT did=ANY(pack.expected_ids) THEN
     k.seen:=array_remove(k.seen,did);
   ELSIF op='ISSUE' AND k.issue IS NULL AND note IS NOT NULL THEN k.issue:=note; event_note:=event_note||' | '||note;
   ELSIF op='RESOLVE' AND k.issue IS NOT NULL AND note IS NOT NULL THEN k.issue:=NULL; event_note:=event_note||' | '||note;
   ELSIF op='CAPTAIN_COUNT' AND NOT pack.kit THEN
     IF mode IS NULL OR mode NOT IN ('BULK','INVENTORY_EXCEPTION') OR jsonb_typeof(counts) IS DISTINCT FROM 'object'
       OR counts='{}'::jsonb THEN RAISE EXCEPTION 'Enter actual whole-item counts.' USING ERRCODE='22023'; END IF;
     FOR item IN SELECT * FROM jsonb_each(counts) LOOP
       IF jsonb_typeof(item.value)<>'number' OR item.value::text !~ '^[0-9]{1,6}$'
          OR item.value::text::integer>100000 THEN
         RAISE EXCEPTION 'Counts must be whole numbers from 0 to 100000.' USING ERRCODE='22023';
       END IF;
     END LOOP;
     IF mode='BULK' THEN
       SELECT coalesce(jsonb_object_agg(g.color,cardinality(g.ids)),'{}'::jsonb) INTO expected_counts
         FROM ops.takedown_bulk_groups g WHERE g.container_id=cid;
       IF expected_counts='{}'::jsonb OR ARRAY(SELECT key FROM jsonb_object_keys(counts) key ORDER BY key)
          IS DISTINCT FROM ARRAY(SELECT key FROM jsonb_object_keys(expected_counts) key ORDER BY key)
       THEN RAISE EXCEPTION 'Bulk manifest changed. Refresh before counting.' USING ERRCODE='23505'; END IF;
     ELSIF NOT(counts ? 'Actual items') OR (SELECT count(*) FROM jsonb_object_keys(counts))<>1 THEN
       RAISE EXCEPTION 'Enter the actual inventory count.' USING ERRCODE='22023';
     END IF;
     event_note:=jsonb_build_object('context','CONTAINER_PACK','mode',mode,'manifest',pack.bulk_groups,'counts',counts)::text;
     op:='BULK_COUNT';
   ELSIF op='END_CHECK' AND pack.accurate THEN k.state:='CHECKED'; k.checker:=a.person_id;
   ELSE RAISE EXCEPTION 'Reconcile missing or unexpected items and exceptions before ending the check.' USING ERRCODE='22023'; END IF;
 ELSE RAISE EXCEPTION 'Check the current packing status, notes and pickup spot.' USING ERRCODE='22023'; END IF;
 UPDATE ops.takedown_check SET state=k.state,seen=k.seen,kit_confirmed=k.kit_confirmed,issue=k.issue,
   pickup_spot=k.pickup_spot,checker=k.checker,revision=revision+1
 WHERE setup_session_id=sid AND container_id=cid AND revision=rev;
 IF NOT FOUND THEN RAISE EXCEPTION 'Packing check changed.' USING ERRCODE='23505'; END IF;
 INSERT INTO ops.takedown_check_event VALUES(sid,cid,rev+1,NULL,op,did,event_note,a.person_id,a.display_name,clock_timestamp());
END $physical$;
REVOKE ALL ON FUNCTION ops.takedown_container_pack(text,integer,jsonb) FROM PUBLIC;
DO $acl$
BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='directus_app') THEN
   REVOKE ALL ON FUNCTION ops.takedown_container_pack(text,integer,jsonb) FROM directus_app;
 END IF;
END $acl$;
GRANT EXECUTE ON FUNCTION ops.takedown_container_pack(text,integer,jsonb) TO fieldwiring_app;
DO $validate$
BEGIN
 IF NOT has_function_privilege('fieldwiring_app','ops.takedown_container_pack(text,integer,jsonb)','EXECUTE')
    OR has_table_privilege('fieldwiring_app','ops.takedown_check','INSERT,UPDATE,DELETE')
    OR has_table_privilege('fieldwiring_app','ops.takedown_check_event','INSERT,UPDATE,DELETE')
    OR EXISTS(SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
       WHERE p.oid='ops.takedown_container_pack(text,integer,jsonb)'::regprocedure
       AND a.grantee=0 AND a.privilege_type='EXECUTE')
 THEN RAISE EXCEPTION 'Physical packing privilege boundary failed.'; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='directus_app') THEN
   IF has_function_privilege('directus_app','ops.takedown_container_pack(text,integer,jsonb)','EXECUTE')
   THEN RAISE EXCEPTION 'Directus must not execute the physical packing command.'; END IF;
 END IF;
END $validate$;
COMMIT;
