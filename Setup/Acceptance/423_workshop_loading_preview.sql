-- Current-production disposable clone only. Exercise actual C144 pick and roll back.
BEGIN;
DO $preview$
DECLARE offer jsonb; email_address constant text := 'mhayon@sheboyganlights.org'; actor record; picked jsonb; event_id uuid := gen_random_uuid(); target_stage integer;
BEGIN
    IF current_database() <> 'msb_setup_browser_preview' THEN
        RAISE EXCEPTION 'Disposable clone required';
    END IF;
    IF NOT EXISTS(SELECT FROM pg_proc p JOIN pg_trigger t ON t.tgfoid=p.oid
      WHERE p.oid='ops.enforce_setup_movement_event_session_year()'::regprocedure
        AND md5(p.prosrc)='8788fca0bf955a97a69ec284261a29ec'
        AND t.tgname='trg_setup_movement_event_session_year' AND t.tgenabled='O') THEN
        RAISE EXCEPTION 'Corrected Takedown calendar guard missing';
    END IF;
    -- The preview-only ACL fixture mirrors the Production default grant.
    IF NOT EXISTS (SELECT FROM pg_default_acl d WHERE d.defaclrole='msbadmin'::regrole
       AND d.defaclnamespace='ops'::regnamespace AND d.defaclobjtype='f'
       AND d.defaclacl::text='{directus_app=X/msbadmin}') THEN
        RAISE EXCEPTION 'Production-equivalent Workshop default ACL fixture missing';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text)')
       AND p.prosecdef AND pg_get_userbyid(p.proowner)='msbadmin'
       AND md5(p.prosrc)='22f4547ac5e6f8b6f52321960484c867'
       AND EXISTS (SELECT FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,ops,ref')
       AND has_function_privilege('fieldwiring_app',p.oid,'EXECUTE')
       AND NOT EXISTS (SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
           WHERE a.grantee NOT IN (p.proowner,'fieldwiring_app'::regrole::oid) AND a.privilege_type='EXECUTE')) THEN
        RAISE EXCEPTION 'Workshop scoped ACL or function definition failed';
    END IF;
    RAISE NOTICE 'Workshop corrected default ACL and exact function validation PASS';
    SELECT * INTO STRICT actor FROM ref.setup_movement_actor(email_address);
    IF NOT EXISTS (SELECT FROM ops.takedown_scan_picker g JOIN ops.setup_session s USING(setup_session_id)
        JOIN ref.person p ON p.person_id=g.person_id AND p.directus_user_id=g.account_id
        WHERE s.season_year=2026 AND g.person_id=actor.person_id AND g.account_id=actor.directus_user_id
          AND g.enabled AND p.active_flag) THEN
        RAISE EXCEPTION 'Mark Hayon has no enabled Workshop Add & Pick grant.';
    END IF;
    offer := ops.takedown_workshop_pick(email_address,2026,144,NULL,NULL,NULL,false,'HID_SCAN');
    RAISE NOTICE 'Mark Hayon CONT:144 Workshop decision: %',offer;
    target_stage := (offer->>'default_stage_id')::integer;
    IF offer IS NULL OR offer->>'blocked_reason' IS NOT NULL OR target_stage IS NULL
        OR NOT EXISTS(SELECT FROM ref.stage s WHERE s.stage_id=target_stage AND s.stage_key='04') THEN
        RAISE EXCEPTION 'Off-list Workshop default unavailable: %',offer;
    END IF;
    picked := ops.takedown_workshop_pick(email_address,2026,144,target_stage,event_id,'disposable-acceptance',false,'HID_SCAN');
    IF picked->>'movement_action' IS DISTINCT FROM 'PICKED'
       OR NOT EXISTS(SELECT FROM ops.setup_movement_event e
           WHERE e.client_event_id=event_id AND e.container_id=144 AND e.captured_operator_person_id=actor.person_id
             AND e.notes='TAKEDOWN | WORKSHOP_PICK'
             AND (e.occurred_at AT TIME ZONE 'America/Chicago')::date=(statement_timestamp() AT TIME ZONE 'America/Chicago')::date)
       OR NOT EXISTS(SELECT FROM ops.takedown_override o JOIN ops.setup_session s USING(setup_session_id)
           WHERE s.season_year=2026 AND o.container_id=144 AND o.stage_id=target_stage AND o.active)
       OR NOT EXISTS(SELECT FROM ops.setup_container_state c JOIN ops.setup_session s USING(setup_session_id)
           WHERE s.season_year=2026 AND c.container_id=144 AND c.movement_status='PICKED') THEN
        RAISE EXCEPTION 'Mark actual C144 movement / Food Collection destination validation failed: %',picked;
    END IF;
    RAISE NOTICE 'PASS: Mark C144 actual cross-year Workshop pick, Food Collection default, captured actor, movement and override; rolling back';
END $preview$;
ROLLBACK;
