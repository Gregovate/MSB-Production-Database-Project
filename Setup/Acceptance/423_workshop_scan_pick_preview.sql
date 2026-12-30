-- Disposable clone only. Verify the real grant independently of manager access.
-- Report one eligible label without creating a request or movement.
BEGIN READ ONLY;
DO $preview$
DECLARE
    email_address constant text := 'mhayon@sheboyganlights.org';
    operator_row record;
    candidate integer;
BEGIN
    SELECT * INTO STRICT operator_row FROM ref.setup_movement_actor(email_address);
    IF NOT EXISTS (
        SELECT FROM ops.takedown_scan_picker g JOIN ops.setup_session s USING(setup_session_id)
        JOIN ref.person p ON p.person_id=g.person_id AND p.directus_user_id=g.account_id
        WHERE s.season_year=2026 AND g.person_id=operator_row.person_id
          AND g.account_id=operator_row.directus_user_id AND p.active_flag AND g.enabled
    ) THEN
        RAISE EXCEPTION 'No matching 2026 Workshop grant for Mark Hayon. Check account and person mapping.';
    END IF;
    SELECT cs.container_id INTO candidate FROM ops.setup_container_state cs
      JOIN ops.setup_session s USING(setup_session_id)
     WHERE s.season_year=2026 AND cs.movement_status='RETURNED'
       AND ops.takedown_scan_pick(email_address,2026,cs.container_id,NULL,NULL,NULL) IS NOT NULL
     ORDER BY cs.container_id LIMIT 1;
    IF candidate IS NULL THEN
        RAISE WARNING 'Mark Hayon grant verified. No eligible unscheduled Workshop unit today.';
    ELSE
        RAISE NOTICE 'Mark Hayon grant verified. Workshop test label CONT:%',candidate;
    END IF;
    IF ops.takedown_scan_pick(email_address,2026,2,NULL,NULL,NULL,true) IS NOT NULL THEN
        RAISE NOTICE 'Scheduled Workshop confirmation available for CONT:2';
    ELSE
        RAISE NOTICE 'CONT:2 requires review. Workshop confirmation unavailable for this snapshot.';
    END IF;
END $preview$;
ROLLBACK;
