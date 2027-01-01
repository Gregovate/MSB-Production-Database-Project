-- Current-production disposable clone only. Read-only: no loading is recorded.
BEGIN READ ONLY;
DO $preview$
DECLARE offer jsonb; email_address constant text := 'mhayon@sheboyganlights.org'; actor record;
BEGIN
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
