-- #504: reversible Stage-group packing, for the approved combined-storage trailers.
-- Apply after the Phase 2 and #504 material migrations, on the disposable clone first.
BEGIN;
CREATE TABLE IF NOT EXISTS ref.takedown_group_pack_container (
 container_id integer PRIMARY KEY REFERENCES ref.container,
 enabled boolean NOT NULL DEFAULT true
);
REVOKE ALL ON ref.takedown_group_pack_container FROM PUBLIC;
-- The existing Directus Container Type is the authority for physical trailer
-- identity. The group policy below is only eligibility for bulk confirmation.
CREATE OR REPLACE VIEW ops.takedown_trailer_units AS
SELECT c.container_id,c.description FROM ref.container c JOIN ref.container_type t USING(container_type_id)
WHERE t.container_type_id=8;
GRANT SELECT ON ops.takedown_trailer_units TO fieldwiring_app;

-- Operator-approved permanent IDs within the existing Trailer type.
DO $policy$
BEGIN
 IF NOT EXISTS (SELECT FROM ref.container_type WHERE container_type_id=8 AND lower(btrim(container_type_name))='trailer') THEN
  RAISE EXCEPTION 'Review existing Container Type 8 Trailer identity';
 END IF;
 IF NOT EXISTS (SELECT FROM ops.takedown_trailer_units WHERE container_id=34 AND lower(description) LIKE '%arch%trailer%') THEN
  RAISE EXCEPTION 'Review C034 Arch Trailer identity before enabling group packing';
 END IF;
 IF NOT EXISTS (SELECT FROM ops.takedown_trailer_units WHERE container_id=131 AND lower(description) LIKE '%antenna%trailer%') THEN
  RAISE EXCEPTION 'Review C131 Antenna Trailer identity before enabling group packing';
 END IF;
 IF NOT EXISTS (SELECT FROM ops.takedown_trailer_units WHERE container_id=186) THEN
  RAISE EXCEPTION 'Review C186 Lollipop Trailer identity before enabling group packing';
 END IF;
 INSERT INTO ref.takedown_group_pack_container(container_id) VALUES(34),(131),(186) ON CONFLICT DO NOTHING;
END $policy$;

-- Exactly the same grouping basis as Setup container_contents: current active
-- Displays, one unique LOR Scene Stage, never a guessed or ambiguous group.
CREATE OR REPLACE VIEW ops.takedown_pack_groups AS
WITH members AS (
 SELECT d.container_id,d.display_id,min(ls.stage_id) AS stage_id
 FROM ref.takedown_group_pack_container policy
 JOIN ops.takedown_trailer_units trailer USING(container_id)
 JOIN ref.display d USING(container_id)
 JOIN ref.display_status st USING(display_status_id)
 JOIN ref.lor_scene_display lsd USING(display_id)
 JOIN ref.lor_scene ls USING(lor_scene_id)
 WHERE policy.enabled AND upper(st.display_status_name)='ACTIVE'
 GROUP BY d.container_id,d.display_id
 HAVING count(DISTINCT ls.stage_id)=1
)
SELECT m.container_id,m.stage_id,s.stage_name,
 array_agg(m.display_id::integer ORDER BY m.display_id) AS display_ids
FROM members m JOIN ref.stage s USING(stage_id)
GROUP BY m.container_id,m.stage_id,s.stage_name;
-- Discover approved combined-storage trailers independently of annual task demand.
CREATE OR REPLACE VIEW ops.takedown_group_pack_units AS
SELECT c.container_id,c.description FROM ref.takedown_group_pack_container policy
JOIN ops.takedown_trailer_units c USING(container_id) WHERE policy.enabled;
GRANT SELECT ON ops.takedown_pack_groups,ops.takedown_group_pack_units TO fieldwiring_app;

-- Immutable group membership as observed at confirmation. Actor, assignment,
-- timestamp and revision are held by the existing parent check event.
CREATE TABLE IF NOT EXISTS ops.takedown_group_pack_event (
 setup_session_id bigint NOT NULL,
 container_id integer NOT NULL,
 revision integer NOT NULL,
 stage_id integer NOT NULL REFERENCES ref.stage,
 display_ids integer[] NOT NULL CHECK(cardinality(display_ids)>0),
 PRIMARY KEY(setup_session_id,container_id,revision),
 FOREIGN KEY(setup_session_id,container_id,revision) REFERENCES ops.takedown_check_event
);
REVOKE ALL ON ops.takedown_group_pack_event FROM PUBLIC;
GRANT SELECT ON ops.takedown_group_pack_event TO fieldwiring_app;

-- A dedicated trailer is itself the load destination. Permit the same shared
-- check ledger to capture movement-operator group observations and an end
-- check without inventing a task assignment or a general-trailer movement.
ALTER TABLE ops.takedown_check_event DROP CONSTRAINT IF EXISTS takedown_loader_event;
ALTER TABLE ops.takedown_check_event ADD CONSTRAINT takedown_loader_event CHECK (
 task_id IS NOT NULL OR (note IS NOT DISTINCT FROM 'Trailer Loading' AND display_id IS NOT NULL
 AND event_type IN ('SCAN','REMOVE','DUPLICATE'))
 OR (event_type='REMOVE' AND display_id IS NOT NULL AND note IS NOT NULL
     AND note ~ '^Scanned at assigned container C[0-9]+$')
 OR (note IS NOT DISTINCT FROM 'Dedicated trailer packing' AND display_id IS NULL
     AND event_type IN ('GROUP_CONFIRM','END_CHECK')));

-- Internal shared implementation. Public entry points select the authorization
-- path; the client cannot switch permissions with a supplied flag.
CREATE OR REPLACE FUNCTION ops.takedown_group_check(p_email text,p_year integer,p_data jsonb,p_loader boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $groups$
DECLARE
 a record; sid bigint; tid bigint:=(p_data->>'task_id')::bigint;
 cid integer:=(p_data->>'container_id')::integer;
 p ops.takedown_plan%ROWTYPE; k ops.takedown_check%ROWTYPE; pack record;
 item jsonb; stage integer; ids integer[]; current_ids integer[]; stages integer[]:='{}';
BEGIN
 IF p_loader IS NULL OR cid IS NULL OR cid<=0 OR
    (p_data->>'action' IS DISTINCT FROM 'GROUP_CONFIRM' AND
     NOT (p_loader AND p_data->>'action' IS NOT DISTINCT FROM 'FINISH_TRAILER_PACK')) THEN
  RAISE EXCEPTION 'Choose a dedicated trailer packing action.' USING ERRCODE='22023';
 END IF;
 IF p_data->>'action'='GROUP_CONFIRM' AND
    (jsonb_typeof(p_data->'groups') IS DISTINCT FROM 'array' OR
     jsonb_array_length(p_data->'groups') NOT BETWEEN 1 AND 100) THEN
  RAISE EXCEPTION 'Select at least one physically loaded Stage group.' USING ERRCODE='22023';
 END IF;
 IF p_loader THEN
  IF tid IS NOT NULL THEN RAISE EXCEPTION 'Do not invent a task for trailer packing.' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT a FROM ref.setup_movement_actor(p_email);
 ELSE
  SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 END IF;
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 PERFORM pg_advisory_xact_lock(-p_year,0);
 PERFORM pg_advisory_xact_lock(-p_year,cid);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
  AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 IF NOT EXISTS(SELECT FROM ops.takedown_trailer_units t WHERE t.container_id=cid) OR
    (p_data->>'action'='GROUP_CONFIRM' AND NOT EXISTS(SELECT FROM ops.takedown_group_pack_units g WHERE g.container_id=cid)) THEN
  RAISE EXCEPTION 'Group packing is not enabled for this unit.' USING ERRCODE='22023';
 END IF;
 IF p_loader THEN
  -- Scanning the dedicated trailer is sufficient context, as for the ordinary
  -- loader scan; no annual task or artificial transfer is required.
  INSERT INTO ops.takedown_check(setup_session_id,container_id) VALUES(sid,cid) ON CONFLICT DO NOTHING;
 ELSE
  SELECT * INTO STRICT p FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=tid AND scheduled FOR UPDATE;
  IF p.revision IS DISTINCT FROM (p_data->>'plan_revision')::integer THEN
   RAISE EXCEPTION 'Assignment changed. Refresh before continuing.' USING ERRCODE='23505';
  END IF;
  IF NOT (coalesce(a.can_manage_setup,false) OR EXISTS (
   SELECT FROM ref.setup_captain_person_list() c WHERE c.person_id=a.person_id AND c.person_id=p.captain_person_id)) THEN
   RAISE EXCEPTION 'Assigned Captain or Manager required.' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS(SELECT FROM ops.takedown_required r WHERE r.setup_session_id=sid AND r.task_id=tid AND r.container_id=cid) THEN
   RAISE EXCEPTION 'Group packing is not enabled for this assigned unit.' USING ERRCODE='22023';
  END IF;
 END IF;
 -- Lock the same revision as single-display packing and loader verification.
 SELECT * INTO STRICT k FROM ops.takedown_check WHERE setup_session_id=sid AND container_id=cid FOR UPDATE;
 IF k.revision IS DISTINCT FROM (p_data->>'check_revision')::integer OR k.state<>'OPEN'
  OR EXISTS (SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=cid
   AND e.event_type='CONTAINER_MOVE' AND split_part(e.notes,' | ',1)='TAKEDOWN'
   AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
   AND split_part(e.notes,' | ',3)=k.revision::text) THEN
  RAISE EXCEPTION 'Packing changed or is closed. Refresh before continuing.' USING ERRCODE='23505';
 END IF;
 -- Lock canonical membership while checking the manifest.
 PERFORM 1 FROM ref.display d WHERE d.container_id=cid FOR SHARE;
 SELECT * INTO STRICT pack FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF pack.kit OR k.issue IS NOT NULL OR NOT k.seen <@ pack.expected_ids THEN
  RAISE EXCEPTION 'Resolve the packing exception before confirming a group.' USING ERRCODE='22023';
 END IF;
 IF p_loader AND p_data->>'action'='FINISH_TRAILER_PACK' THEN
  IF NOT pack.accurate THEN RAISE EXCEPTION 'Reconcile missing or unexpected Displays before finishing the trailer check.' USING ERRCODE='22023'; END IF;
  UPDATE ops.takedown_check SET state='CHECKED',checker=a.person_id,revision=k.revision+1
    WHERE setup_session_id=sid AND container_id=cid;
  INSERT INTO ops.takedown_check_event VALUES(sid,cid,k.revision+1,NULL,'END_CHECK',NULL,
    'Dedicated trailer packing',a.person_id,a.display_name,clock_timestamp());
  RETURN;
 END IF;
 -- Re-resolve from the server; never trust a client-supplied set of Display IDs.
 FOR item IN SELECT value FROM jsonb_array_elements(p_data->'groups') LOOP
  stage:=(item->>'stage_id')::integer;
  IF stage IS NULL OR stage=ANY(stages) OR jsonb_typeof(item->'display_ids') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Choose each Stage group once.' USING ERRCODE='22023';
  END IF;
  SELECT g.display_ids INTO current_ids FROM ops.takedown_pack_groups g WHERE g.container_id=cid AND g.stage_id=stage;
  ids:=ARRAY(SELECT value::integer FROM jsonb_array_elements_text(item->'display_ids') ORDER BY value::integer);
  IF current_ids IS NULL OR ids IS DISTINCT FROM current_ids OR NOT ids <@ pack.expected_ids THEN
   RAISE EXCEPTION 'Group membership changed or is ambiguous. Refresh and scan exceptions individually.' USING ERRCODE='23505';
  END IF;
  IF ids <@ k.seen THEN RAISE EXCEPTION 'Group already confirmed. Refresh before continuing.' USING ERRCODE='23505'; END IF;
  IF EXISTS (SELECT FROM jsonb_array_elements(pack.holds) h WHERE (h->>'id')::integer=ANY(ids)) THEN
   RAISE EXCEPTION 'Rescan flagged Displays individually before confirming this group.' USING ERRCODE='22023';
  END IF;
  stages:=array_append(stages,stage);
  k.seen:=ARRAY(SELECT DISTINCT v FROM unnest(k.seen||ids) v ORDER BY v);
  k.revision:=k.revision+1;
  INSERT INTO ops.takedown_check_event VALUES(sid,cid,k.revision,tid,'GROUP_CONFIRM',NULL,
   CASE WHEN p_loader THEN 'Dedicated trailer packing' ELSE 'Physically loaded Stage group' END,a.person_id,a.display_name,clock_timestamp());
  INSERT INTO ops.takedown_group_pack_event VALUES(sid,cid,k.revision,stage,ids);
 END LOOP;
 UPDATE ops.takedown_check SET seen=k.seen,revision=k.revision WHERE setup_session_id=sid AND container_id=cid;
END $groups$;
REVOKE ALL ON FUNCTION ops.takedown_group_check(text,integer,jsonb,boolean) FROM PUBLIC,fieldwiring_app;
CREATE OR REPLACE FUNCTION ops.takedown_confirm_groups(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $$
 SELECT ops.takedown_group_check(p_email,p_year,p_data,false)
$$;
REVOKE ALL ON FUNCTION ops.takedown_confirm_groups(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_confirm_groups(text,integer,jsonb) TO fieldwiring_app;
CREATE OR REPLACE FUNCTION ops.takedown_trailer_check(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $$
 SELECT ops.takedown_group_check(p_email,p_year,p_data,true)
$$;
REVOKE ALL ON FUNCTION ops.takedown_trailer_check(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_trailer_check(text,integer,jsonb) TO fieldwiring_app;
COMMIT;
