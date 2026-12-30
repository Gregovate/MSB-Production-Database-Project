-- #423. Apply after the Takedown planning and loader migrations.
-- This grant follows a specific person/account pair, not a tablet or role name.
BEGIN;
ALTER TABLE ops.takedown_override ADD COLUMN IF NOT EXISTS scan_picker_name text;
CREATE TABLE IF NOT EXISTS ops.takedown_scan_picker (
    setup_session_id bigint REFERENCES ops.setup_session,
    person_id integer REFERENCES ref.person,
    account_id uuid NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    granted_at timestamptz NOT NULL DEFAULT now(),
    granted_by text NOT NULL DEFAULT current_user,
    PRIMARY KEY(setup_session_id,person_id)
);
REVOKE ALL ON ops.takedown_scan_picker FROM PUBLIC,fieldwiring_app;

-- Bind the unique active MSB account once. Reapplication cannot undo revocation.
DO $grant_picker$
DECLARE account uuid; person integer; sid bigint;
BEGIN
    SELECT s.setup_session_id,p.person_id,u.id INTO STRICT sid,person,account
      FROM ops.setup_session s CROSS JOIN public.directus_users u
      JOIN ref.person p ON p.directus_user_id=u.id
     WHERE s.season_year=2026 AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
       AND p.active_flag AND u.status='active' AND lower(btrim(u.email))='mhayon@sheboyganlights.org'
       AND lower(btrim(p.first_name))='mark' AND lower(btrim(p.last_name))='hayon';
    INSERT INTO ops.takedown_scan_picker(setup_session_id,person_id,account_id)
        VALUES(sid,person,account) ON CONFLICT DO NOTHING;
EXCEPTION WHEN no_data_found OR too_many_rows THEN
    RAISE WARNING 'No unique active 2026 scan picker mapping. Check the MSB person and account before rollout.';
END $grant_picker$;

-- A preview has no event ID and makes no changes. Confirm rechecks all state
-- and records both the new demand and the ordinary #88 pick in one transaction.
CREATE OR REPLACE FUNCTION ops.takedown_scan_pick(
    p_email text,p_year integer,p_cid integer,p_stage integer,p_event uuid,p_device text,p_verify boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $picker$
DECLARE
    picked_at timestamptz; picked_id bigint;
    picker text; actor record; sid bigint; choices jsonb; description text; movement record;
    today date := (statement_timestamp() AT TIME ZONE 'America/Chicago')::date;
BEGIN
    SELECT * INTO STRICT actor FROM ref.setup_movement_actor(p_email);
    IF p_year IS DISTINCT FROM 2026 OR p_cid IS NULL OR p_cid<=0 OR
       (p_event IS NULL)<>(p_stage IS NULL) THEN
        RAISE EXCEPTION 'Invalid scan pick request' USING ERRCODE='22023';
    END IF;
    SELECT s.setup_session_id INTO STRICT sid FROM ops.setup_session s
     WHERE s.season_year=p_year AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION');
    SELECT concat_ws(' ',p.first_name,p.last_name) INTO picker
      FROM ops.takedown_scan_picker g JOIN ref.person p USING(person_id)
      WHERE p.active_flag AND p.directus_user_id=g.account_id AND g.setup_session_id=sid
                   AND g.person_id=actor.person_id AND g.account_id=actor.directus_user_id AND g.enabled;
    IF picker IS NULL AND NOT EXISTS (SELECT FROM ref.setup_browser_capabilities(p_email) c WHERE c.can_manage_setup) THEN
        IF p_event IS NULL THEN RETURN NULL; END IF;
        RAISE EXCEPTION 'Scan pick permission required' USING ERRCODE='42501';
    END IF;
    IF p_event IS NOT NULL THEN
        -- Serialize with planning changes, including competing Manager overrides.
        PERFORM 1 FROM ops.setup_session WHERE setup_session_id=sid
          AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Season closed' USING ERRCODE='23505'; END IF;
        PERFORM 1 FROM ops.setup_container_state WHERE setup_session_id=sid AND container_id=p_cid FOR UPDATE;
        IF EXISTS (SELECT FROM ops.setup_movement_event e WHERE e.client_event_id=p_event) THEN
            RAISE EXCEPTION 'Scan already submitted. Refresh the Pick List.' USING ERRCODE='23505';
        END IF;
    END IF;
    -- A scheduled verification is distinct from adding demand. Only an old
    -- Setup observation with a single scheduled destination can be reconciled.
    IF p_verify THEN
        SELECT c.description, jsonb_build_array(jsonb_build_object(
               'stage_id',s.stage_id,'stage_name',s.stage_name))
          INTO description,choices
          FROM ref.container c
          JOIN ops.setup_container_state cs ON cs.container_id=c.container_id AND cs.setup_session_id=sid
          JOIN ref.stage s ON s.stage_id=(
              SELECT min(t.stage_id) FROM ops.takedown_required r
              JOIN ops.takedown_plan p USING(setup_session_id,task_id)
              JOIN ref.takedown_task t USING(task_id)
              WHERE r.setup_session_id=sid AND r.container_id=p_cid AND p.scheduled
              HAVING count(DISTINCT t.stage_id)=1 AND bool_and(t.active))
         WHERE c.container_id=p_cid AND p_cid NOT IN (94,95,99,100,134,151,152,153)
           AND extract(year FROM today) IN (p_year,p_year+1) AND extract(dow FROM today)<>0
           AND cs.last_movement_at < timestamptz '2026-12-24 00:00 America/Chicago'
           AND cs.movement_status IS DISTINCT FROM 'RETURNED'
           AND (cs.current_stage_id IS NULL OR cs.movement_status IN ('PICKED','LOADED','IN_TRANSIT'))
           AND NOT EXISTS (SELECT FROM ops.takedown_override o WHERE o.setup_session_id=sid AND o.container_id=p_cid)
           AND NOT EXISTS (SELECT FROM ops.takedown_check k WHERE k.setup_session_id=sid AND k.container_id=p_cid)
           AND NOT EXISTS (SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid
                           AND e.container_id=p_cid AND (e.notes LIKE 'TAKEDOWN%'
                           OR e.occurred_at >= timestamptz '2026-12-24 00:00 America/Chicago'));
        IF p_event IS NULL THEN
            IF choices IS NULL THEN RETURN NULL; END IF;
            RETURN jsonb_build_object('container_id',p_cid,'description',description,
                                      'stages',choices,'verify_workshop',true);
        END IF;
        IF choices IS NULL OR (choices->0->>'stage_id')::integer IS DISTINCT FROM p_stage
           OR nullif(btrim(p_device),'') IS NULL THEN
            RAISE EXCEPTION 'Refresh and verify the scheduled Workshop unit' USING ERRCODE='23505';
        END IF;
        -- The ordinary pick requires a prior Home return. Record the actual
        -- Workshop observation and pick together without inventing a rack visit.
        PERFORM set_config('app.directus_user_uuid',actor.directus_user_id::text,true);
        picked_at := clock_timestamp();
        INSERT INTO ops.setup_movement_event(setup_session_id,event_type,container_id,occurred_at,
            notes,client_event_id,received_at,device_id,captured_operator_email,captured_operator_person_id,
            capture_method,offline_captured,gps_quality,source_location_code)
        VALUES(sid,'PICKED',p_cid,picked_at,'TAKEDOWN | WORKSHOP_PICK',p_event,picked_at,
            p_device,p_email,actor.person_id,'HID_SCAN',false,'UNASSESSED','WORKSHOP')
        RETURNING setup_movement_event_id INTO picked_id;
        UPDATE ops.setup_container_state SET current_stage_id=NULL,current_location_note=NULL,
            last_movement_event_id=picked_id,movement_status='PICKED',last_movement_at=picked_at
          WHERE setup_session_id=sid AND container_id=p_cid;
        IF NOT FOUND THEN RAISE EXCEPTION 'Workshop state changed' USING ERRCODE='23505'; END IF;
        RETURN jsonb_build_object('setup_movement_event_id',picked_id,'asset_type','CONTAINER',
                                  'asset_id',p_cid,'movement_action','PICKED','movement_status','PICKED');
    END IF;
    -- Same holds, workshop evidence and Sunday exclusion as the ordinary list.
    SELECT c.description INTO description FROM ref.container c
      JOIN ops.setup_container_state cs ON cs.container_id=c.container_id AND cs.setup_session_id=sid
     WHERE c.container_id=p_cid AND cs.movement_status='RETURNED' AND cs.last_movement_at<=clock_timestamp()
       AND p_cid NOT IN (94,95,99,100,134,151,152,153)
       AND extract(year FROM today) IN (p_year,p_year+1) AND extract(dow FROM today)<>0
       AND NOT EXISTS (SELECT FROM ops.takedown_override o WHERE o.setup_session_id=sid AND o.container_id=p_cid)
       AND NOT EXISTS (SELECT FROM ops.takedown_check k WHERE k.setup_session_id=sid AND k.container_id=p_cid)
       AND NOT EXISTS (SELECT FROM ops.takedown_required r JOIN ops.takedown_plan p USING(setup_session_id,task_id)
                       WHERE r.setup_session_id=sid AND r.container_id=p_cid AND p.scheduled);
    IF FOUND THEN
        SELECT jsonb_agg(jsonb_build_object('stage_id',s.stage_id,'stage_name',s.stage_name)
                         ORDER BY s.stage_name) INTO choices
          FROM ref.stage s WHERE EXISTS (
            SELECT FROM ops.takedown_required r JOIN ref.takedown_task t USING(task_id)
             WHERE r.setup_session_id=sid AND r.container_id=p_cid AND t.active AND t.stage_id=s.stage_id);
    END IF;
    IF p_event IS NULL THEN
        IF choices IS NULL THEN RETURN NULL; END IF;
        RETURN jsonb_build_object('container_id',p_cid,'description',description,'stages',choices);
    END IF;
    IF choices IS NULL OR NOT (choices @> jsonb_build_array(jsonb_build_object('stage_id',p_stage))) THEN
        RAISE EXCEPTION 'Check location, assignment or existing demand. Refresh the Pick List.' USING ERRCODE='23505';
    END IF;
    PERFORM set_config('app.directus_user_uuid',actor.directus_user_id::text,true);
    INSERT INTO ops.takedown_override(setup_session_id,container_id,stage_id,delivery_date,reason,scan_picker_name)
        VALUES(sid,p_cid,p_stage,today,'Workshop scan · added while loading for park',picker);
    SELECT * INTO STRICT movement FROM ops.record_setup_movement_event(
        p_email,p_year,p_event,'CONTAINER',p_cid::bigint,'PICKED',clock_timestamp(),
        p_device,p_email,'HID_SCAN',false,NULL,NULL,NULL,NULL,NULL,'TAKEDOWN | WORKSHOP_PICK',
        ARRAY[]::bigint[],NULL,NULL,'UNASSESSED',NULL);
    IF movement.duplicate_event OR movement.movement_action IS DISTINCT FROM 'PICKED' THEN
        RAISE EXCEPTION 'Pick not confirmed. Refresh the Pick List.' USING ERRCODE='23505';
    END IF;
    RETURN to_jsonb(movement);
END $picker$;
REVOKE ALL ON FUNCTION ops.takedown_scan_pick(text,integer,integer,integer,uuid,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_scan_pick(text,integer,integer,integer,uuid,text,boolean) TO fieldwiring_app;
-- Keep the six-argument preview and previous clients on the add-only path.
CREATE OR REPLACE FUNCTION ops.takedown_scan_pick(
    p_email text,p_year integer,p_cid integer,p_stage integer,p_event uuid,p_device text)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,ops AS $add$
    SELECT ops.takedown_scan_pick($1,$2,$3,$4,$5,$6,false)
$add$;
REVOKE ALL ON FUNCTION ops.takedown_scan_pick(text,integer,integer,integer,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_scan_pick(text,integer,integer,integer,uuid,text) TO fieldwiring_app;
COMMIT;
