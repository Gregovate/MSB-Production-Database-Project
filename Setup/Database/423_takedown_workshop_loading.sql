-- #504 Emergency Workshop loading: a physical confirmation is new evidence,
-- not a new permanent assignment or a fabricated return to Home.
BEGIN;
-- #504: The show season is not the calendar year of Takedown. Keep the
-- original Setup rule, and allow only recognized Takedown movement commands
-- in the existing ref.season operational date window. No task/container assignment
-- is required for an authorized material handler's movement.
CREATE OR REPLACE FUNCTION ops.enforce_setup_movement_event_session_year()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, ops
AS $function$
DECLARE
    v_year integer;
    v_status text;
    v_day date;
BEGIN
    SELECT ss.season_year, ss.session_status
      INTO v_year, v_status
    FROM ops.setup_session ss
    WHERE ss.setup_session_id = NEW.setup_session_id;

    IF v_year IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '23503',
            MESSAGE = 'Setup movement event references an unknown Setup Session';
    END IF;

    v_day := (NEW.occurred_at AT TIME ZONE 'America/Chicago')::date;
    IF v_day IS NOT NULL AND extract(year FROM v_day)::integer <> v_year THEN
        -- Preserve recorded local date and restrict the following-year exception
        -- to the established Takedown commands and the same active ref.season.
        IF extract(year FROM v_day)::integer = v_year + 1
           AND v_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
           AND (
              (NEW.event_type='PICKED' AND NEW.notes='TAKEDOWN | WORKSHOP_PICK')
              OR (NEW.event_type='CONTAINER_MOVE' AND split_part(NEW.notes,' | ',1)='TAKEDOWN'
                  AND split_part(NEW.notes,' | ',2) IN ('PARK_STAGING','TRAILER_LOAD','WORKSHOP_RECEIPT'))
              OR (NEW.event_type='STAGED' AND NEW.notes=format('TAKEDOWN %s | WEST_LOT_ARRIVAL | temporary hold',v_year))
           )
           AND EXISTS (
               SELECT FROM ref.season s WHERE s.season_year=v_year AND s.active_flag
                 AND s.season_start_date IS NOT NULL AND v_day>=s.season_start_date
                 AND (s.season_end_date IS NULL OR v_day<=s.season_end_date)
           ) THEN
            RETURN NEW;
        END IF;

        RAISE EXCEPTION USING ERRCODE = '22023',
            MESSAGE = format(
                'Setup movement occurrence must be in active Setup Session year %s (Takedown uses the active ref.season dates)',
                v_year
            );
    END IF;

    RETURN NEW;
END;
$function$;
-- CREATE OR REPLACE retains the existing owner, ACL, trigger and configuration.

CREATE OR REPLACE FUNCTION ops.takedown_workshop_pick(
    p_email text,p_year integer,p_cid integer,p_stage integer,p_event uuid,p_device text,
    p_verify boolean,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $picker$
DECLARE
    actor record; sid bigint; picker text; description text; choices jsonb;
    state record; prior_override record; scheduled_stages integer[]; linked_stages integer[];
    retain_demand boolean := false; default_stage integer; blocked text; picked_at timestamptz; picked_id bigint;
    today date := (statement_timestamp() AT TIME ZONE 'America/Chicago')::date;
BEGIN
    SELECT * INTO STRICT actor FROM ref.setup_movement_actor(p_email);
    IF p_year IS DISTINCT FROM 2026 OR p_cid IS NULL OR p_cid<=0 OR
       (p_event IS NULL)<>(p_stage IS NULL) OR p_method IS NULL OR p_method NOT IN ('HID_SCAN','MANUAL_ENTRY') THEN
        RAISE EXCEPTION 'Invalid Workshop pick request' USING ERRCODE='22023';
    END IF;
    SELECT s.setup_session_id INTO STRICT sid FROM ops.setup_session s
      WHERE s.season_year=p_year AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION');
    SELECT concat_ws(' ',p.first_name,p.last_name) INTO picker
      FROM ops.takedown_scan_picker g JOIN ref.person p USING(person_id)
      WHERE p.active_flag AND p.directus_user_id=g.account_id AND g.setup_session_id=sid
        AND g.person_id=actor.person_id AND g.account_id=actor.directus_user_id AND g.enabled;
    IF picker IS NULL AND NOT EXISTS(SELECT FROM ref.setup_browser_capabilities(p_email) c WHERE c.can_manage_setup) THEN
        blocked := 'Workshop Add & Pick permission required. Contact a manager.';
    END IF;
    IF p_event IS NOT NULL THEN
        PERFORM 1 FROM ops.setup_session WHERE setup_session_id=sid
            AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'Season closed' USING ERRCODE='23505'; END IF;
        -- Also serialize an absent annual state row using the canonical container.
        PERFORM 1 FROM ref.container WHERE container_id=p_cid FOR UPDATE;
        PERFORM 1 FROM ops.setup_container_state WHERE setup_session_id=sid AND container_id=p_cid FOR UPDATE;
    END IF;
    SELECT c.description INTO description FROM ref.container c WHERE c.container_id=p_cid;
    SELECT * INTO state FROM ops.setup_container_state WHERE setup_session_id=sid AND container_id=p_cid;
    SELECT * INTO prior_override FROM ops.takedown_override WHERE setup_session_id=sid AND container_id=p_cid;
    IF description IS NULL THEN blocked := coalesce(blocked,'Container not found. Check the label.'); END IF;
    IF p_cid IN (94,95,99,100,134,151,152,153) THEN
        blocked := coalesce(blocked,'Protected display or power hold. Do not load this as an empty container.');
    END IF;
    IF extract(year FROM today) NOT IN (p_year,p_year+1) OR extract(dow FROM today)=0
       OR (extract(year FROM today)=p_year+1 AND NOT EXISTS (
         SELECT FROM ref.season s WHERE s.season_year=p_year AND s.active_flag
           AND s.season_start_date IS NOT NULL AND today>=s.season_start_date
           AND (s.season_end_date IS NULL OR today<=s.season_end_date)
       )) THEN
        blocked := coalesce(blocked,'Workshop loading is outside the active Takedown season dates.');
    END IF;
    IF state.last_movement_at > clock_timestamp() OR EXISTS (
       SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=p_cid
        AND (e.notes LIKE 'TAKEDOWN%' OR (state.movement_status IS DISTINCT FROM 'RETURNED'
             AND e.occurred_at >= timestamptz '2026-12-24 00:00 America/Chicago')))
       OR EXISTS(SELECT FROM ops.takedown_check k WHERE k.setup_session_id=sid AND k.container_id=p_cid) THEN
        blocked := coalesce(blocked,'Current Takedown movement or packing already exists. Check status before loading again.');
    END IF;
    IF prior_override.active IS FALSE THEN blocked := coalesce(blocked,'Manager cancelled this pick. Review before loading.'); END IF;
    IF blocked IS NOT NULL THEN
        IF p_event IS NULL THEN RETURN jsonb_build_object('container_id',p_cid,'blocked_reason',blocked); END IF;
        RAISE EXCEPTION '%',blocked USING ERRCODE='23505';
    END IF;
    SELECT array_agg(DISTINCT t.stage_id) FILTER (WHERE t.stage_id IS NOT NULL) INTO scheduled_stages
      FROM ops.takedown_required r JOIN ops.takedown_plan p USING(setup_session_id,task_id)
      JOIN ref.takedown_task t USING(task_id)
      WHERE r.setup_session_id=sid AND r.container_id=p_cid AND p.scheduled AND t.active;
    SELECT array_agg(DISTINCT l.stage_id) FILTER (WHERE l.stage_id IS NOT NULL) INTO linked_stages
      FROM ops.takedown_stage_material l WHERE l.setup_session_id=sid AND l.container_id=p_cid;
    IF prior_override.active THEN
        linked_stages := ARRAY[prior_override.stage_id]; retain_demand := true;
    ELSIF cardinality(scheduled_stages)=1 THEN
        linked_stages := scheduled_stages; retain_demand := true;
    ELSIF cardinality(scheduled_stages)>1 THEN
        linked_stages := scheduled_stages; -- choose next stop, preserving subsequent scheduled demand
    END IF;
    -- Greg's Workshop trailer unloads at Food Collection by default. For new
    -- off-list demand offer that actual Stage even if another Stage has a
    -- material link. Preserve every existing scheduled/manual destination.
    IF NOT coalesce(prior_override.active,false) AND coalesce(cardinality(scheduled_stages),0)=0 THEN
        SELECT CASE WHEN count(*)=1 THEN min(s.stage_id) END INTO default_stage
          FROM ref.stage s WHERE s.stage_name='04-Food Collection-FC'
            OR (s.stage_key='04' AND lower(s.stage_name) LIKE '%food collection%');
        IF default_stage IS NOT NULL AND cardinality(linked_stages)>0 AND
           NOT (default_stage=ANY(linked_stages)) THEN
            linked_stages := array_prepend(default_stage,linked_stages);
        END IF;
    END IF;
    -- No permanent display or kit assignment is modified by transport demand.
    SELECT jsonb_agg(jsonb_build_object('stage_id',s.stage_id,'stage_name',s.stage_name) ORDER BY s.stage_name)
      INTO choices FROM ref.stage s WHERE coalesce(cardinality(linked_stages),0)=0 OR s.stage_id=ANY(linked_stages);
    IF choices IS NULL THEN
        IF p_event IS NULL THEN RETURN jsonb_build_object('container_id',p_cid,'blocked_reason','No Stage is available. Contact a manager.'); END IF;
        RAISE EXCEPTION 'No destination available' USING ERRCODE='23505';
    END IF;
    IF p_event IS NULL THEN
        RETURN jsonb_build_object('container_id',p_cid,'description',description,'stages',choices,
            'verify_workshop',p_verify,'retain_demand',retain_demand,'default_stage_id',default_stage,'unlinked',coalesce(cardinality(linked_stages),0)=0);
    END IF;
    IF nullif(btrim(p_device),'') IS NULL OR NOT choices @> jsonb_build_array(jsonb_build_object('stage_id',p_stage))
       OR EXISTS (SELECT FROM ops.setup_movement_event e WHERE e.client_event_id=p_event) THEN
        RAISE EXCEPTION 'Refresh and confirm the Workshop unit and destination' USING ERRCODE='23505';
    END IF;
    PERFORM set_config('app.directus_user_uuid',actor.directus_user_id::text,true);
    IF NOT retain_demand THEN
        INSERT INTO ops.takedown_override(setup_session_id,container_id,stage_id,delivery_date,reason,scan_picker_name)
            VALUES(sid,p_cid,p_stage,today,'Workshop scan · added while loading for park',picker);
    END IF;
    -- Explicit confirmation establishes physical Workshop presence, even when
    -- last year's scan was missing/stale. No RETURNED event or rack is invented.
    picked_at := clock_timestamp();
    INSERT INTO ops.setup_movement_event(setup_session_id,event_type,container_id,occurred_at,
        notes,client_event_id,received_at,device_id,captured_operator_email,captured_operator_person_id,
        capture_method,offline_captured,gps_quality,source_location_code)
    VALUES(sid,'PICKED',p_cid,picked_at,'TAKEDOWN | WORKSHOP_PICK',p_event,picked_at,
        p_device,p_email,actor.person_id,p_method,false,'UNASSESSED','WORKSHOP') RETURNING setup_movement_event_id INTO picked_id;
    INSERT INTO ops.setup_container_state(setup_session_id,container_id,current_stage_id,current_location_note,
        last_movement_event_id,movement_status,last_movement_at)
    VALUES(sid,p_cid,NULL,NULL,picked_id,'PICKED',picked_at)
    ON CONFLICT ON CONSTRAINT pk_setup_container_state DO UPDATE SET current_stage_id=NULL,current_location_note=NULL,
        last_movement_event_id=picked_id,movement_status='PICKED',last_movement_at=picked_at;
    RETURN jsonb_build_object('setup_movement_event_id',picked_id,'asset_type','CONTAINER',
        'asset_id',p_cid,'movement_action','PICKED','movement_status','PICKED');
END $picker$;
-- Production's msbadmin/ops default ACL also grants EXECUTE to directus_app.
-- Override it ONLY for this SECURITY DEFINER command; keep schema defaults and
-- all pre-existing Directus privileges untouched.
REVOKE ALL ON FUNCTION ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text) FROM PUBLIC, directus_app;
GRANT EXECUTE ON FUNCTION ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text) TO fieldwiring_app;
COMMIT;
