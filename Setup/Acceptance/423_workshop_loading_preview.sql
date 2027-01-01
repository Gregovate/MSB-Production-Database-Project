-- Current-production disposable clone only. Read-only: no loading is recorded.
BEGIN READ ONLY;
DO $preview$
DECLARE offer jsonb; email_address constant text := 'mhayon@sheboyganlights.org'; actor record;
BEGIN
    -- The preview-only ACL fixture mirrors the Production default grant.
    IF NOT EXISTS (SELECT FROM pg_default_acl d WHERE d.defaclrole='msbadmin'::regrole
       AND d.defaclnamespace='ops'::regnamespace AND d.defaclobjtype='f'
       AND d.defaclacl::text='{directus_app=X/msbadmin}') THEN
        RAISE EXCEPTION 'Production-equivalent Workshop default ACL fixture missing';
    END IF;
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text)')
       AND p.prosecdef AND pg_get_userbyid(p.proowner)='msbadmin'
       AND md5(p.prosrc)='c7687e5ac5aac6c315d3dd12e7ce27ef'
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
    IF offer IS NULL THEN RAISE EXCEPTION 'Off-list Workshop decision not returned.'; END IF;
END $preview$;
ROLLBACK;
