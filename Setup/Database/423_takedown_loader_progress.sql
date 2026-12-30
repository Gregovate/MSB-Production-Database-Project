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
COMMIT;
