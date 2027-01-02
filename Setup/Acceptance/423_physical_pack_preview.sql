-- GAL 2027-01-01 #512. Disposable browser clone ONLY.
-- C111 was verified in Production as eight individually labelled active Displays,
-- no scheduled task, and no packing status. Exercise that exact case first.
-- Separately simulate two unlabelled items on the CLONE, then roll back every
-- test write. Neither test creates a schedule or records a physical movement.
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'msb_setup_browser_preview' THEN
   RAISE EXCEPTION 'Disposable browser preview only';
 END IF;
END $guard$;
-- Never alter existing physical evidence to manufacture a successful test.
DO $fixture$
DECLARE sid bigint;
BEGIN
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=2026
   AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION');
 IF NOT EXISTS(SELECT FROM ref.container WHERE container_id=111 AND container_type_id=1)
   OR ARRAY(SELECT d.display_id::integer FROM ref.display d JOIN ref.display_status st USING(display_status_id)
            WHERE d.container_id=111 AND upper(st.display_status_name)='ACTIVE' AND d.label_required
            ORDER BY d.display_id) IS DISTINCT FROM ARRAY[653,678,681,726,736,745,1147,1148]
   OR EXISTS(SELECT FROM ops.takedown_bulk_groups WHERE container_id=111)
   OR EXISTS(SELECT FROM ops.takedown_check WHERE setup_session_id=sid AND container_id=111)
   OR EXISTS(SELECT FROM ops.takedown_required r JOIN ops.takedown_plan p USING(setup_session_id,task_id)
         WHERE r.setup_session_id=sid AND r.container_id=111 AND p.scheduled)
   OR EXISTS(SELECT FROM ops.takedown_trailer_units WHERE container_id=111)
   OR EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=111
         AND e.event_type='CONTAINER_MOVE' AND split_part(e.notes,' | ',1)='TAKEDOWN'
         AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT'))
 THEN RAISE EXCEPTION 'C111 actual field fixture changed; review current manifest, assignment and prior evidence'; END IF;
END $fixture$;

SAVEPOINT before_labelled_check;
-- Application commands execute with the actual application role.
SET LOCAL ROLE fieldwiring_app;
DO $verify_labelled$
DECLARE y integer:=2026; sid bigint; cid integer:=111; did integer;
        rev integer:=0; before_moves bigint; before_plans bigint;
        status record; stage text; email text:='gliebig@sheboyganlights.org';
        data jsonb; expected integer[]:=ARRAY[653,678,681,726,736,745,1147,1148];
BEGIN
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=y
   AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION');
 SELECT count(*) INTO before_moves FROM ops.setup_movement_event WHERE setup_session_id=sid;
 SELECT count(*) INTO before_plans FROM ops.takedown_plan WHERE setup_session_id=sid AND scheduled;
 SELECT stage_name INTO STRICT stage FROM ref.stage WHERE stage_key='04';
 data:=jsonb_build_object('container_id',cid,'container_capture_method','HID_SCAN');
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','BEGIN_CHECK','check_revision',rev));
 rev:=rev+1;
 -- Seven correct lights are insufficient even though the Container was scanned.
 FOREACH did IN ARRAY expected[1:7] LOOP
   PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','SCAN','check_revision',rev,'display_id',did));
   rev:=rev+1;
 END LOOP;
 BEGIN
   PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','END_CHECK','check_revision',rev));
   RAISE EXCEPTION 'Missing labelled Display allowed end check';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 BEGIN
   PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','READY','check_revision',rev,'notes',stage));
   RAISE EXCEPTION 'Missing labelled Display allowed release';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 -- Last physical QR scan completes canonical membership; not a count shortcut.
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','SCAN','check_revision',rev,'display_id',expected[8]));
 rev:=rev+1;
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','END_CHECK','check_revision',rev));
 rev:=rev+1;
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','READY','check_revision',rev,'notes',stage));
 rev:=rev+1;
 SELECT * INTO STRICT status FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF status.state IS DISTINCT FROM 'READY' OR status.accurate IS DISTINCT FROM true
    OR status.revision IS DISTINCT FROM rev OR status.pickup_spot IS DISTINCT FROM stage
    OR NOT (status.seen @> expected AND expected @> status.seen)
    OR (SELECT count(*) FROM ops.takedown_check_event e WHERE e.setup_session_id=sid
         AND e.container_id=cid AND e.event_type='SCAN' AND e.task_id IS NULL)<>8
    OR NOT EXISTS(SELECT FROM ops.takedown_check_event e WHERE e.setup_session_id=sid AND e.container_id=cid
         AND e.revision=rev AND e.task_id IS NULL AND e.event_type='READY' AND e.actor IS NOT NULL)
    OR before_moves<>(SELECT count(*) FROM ops.setup_movement_event WHERE setup_session_id=sid)
    OR before_plans<>(SELECT count(*) FROM ops.takedown_plan WHERE setup_session_id=sid AND scheduled)
 THEN RAISE EXCEPTION 'C111 labelled physical packing ledger or movement isolation failed'; END IF;
 RAISE NOTICE 'PASS C111: eight actual labelled IDs, missing scan blocks release, no new movement or plan';
END $verify_labelled$;
ROLLBACK TO SAVEPOINT before_labelled_check;
RESET ROLE;

-- Second scenario: simulate a mixed individually-labelled / bulk unit on the
-- disposable copy ONLY. Two known clone Display rows become unlabelled for the
-- second test; the first case has been rolled back. These are not data fixes.
DO $seed_bulk$
DECLARE actor uuid; changed integer;
BEGIN
 IF current_database() <> 'msb_setup_browser_preview' THEN RAISE EXCEPTION 'Disposable preview only'; END IF;
 SELECT directus_user_id INTO STRICT actor FROM ref.setup_execution_actor('gliebig@sheboyganlights.org',NULL::bigint);
 PERFORM set_config('app.directus_user_uuid',actor::text,true);
 UPDATE ref.display SET label_required=false WHERE container_id=111 AND display_id IN (1147,1148) AND label_required;
 GET DIAGNOSTICS changed=ROW_COUNT;
 IF changed<>2 OR (SELECT sum(cardinality(ids)) FROM ops.takedown_bulk_groups WHERE container_id=111) IS DISTINCT FROM 2::bigint
 THEN RAISE EXCEPTION 'Clone-only mixed bulk fixture creation failed'; END IF;
END $seed_bulk$;
SET LOCAL ROLE fieldwiring_app;
DO $verify$
DECLARE y integer:=2026; sid bigint; cid integer; counts jsonb; bad jsonb;
        item record; rev integer:=0; before_moves bigint; before_plans bigint;
        status record; stage text; email text:='gliebig@sheboyganlights.org';
        data jsonb;
BEGIN
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=y
   AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION');
 -- Fixture is the same physical unit with two deliberately simulated
 -- unlabelled items. No prior check or movement was removed to make it usable.
 cid:=111;
 SELECT count(*) INTO before_moves FROM ops.setup_movement_event WHERE setup_session_id=sid;
 SELECT count(*) INTO before_plans FROM ops.takedown_plan WHERE setup_session_id=sid AND scheduled;
 SELECT jsonb_object_agg(g.color,cardinality(g.ids)) INTO counts FROM ops.takedown_bulk_groups g WHERE g.container_id=cid;
 SELECT stage_name INTO STRICT stage FROM ref.stage WHERE stage_key='04';
 data:=jsonb_build_object('container_id',cid,'container_capture_method','HID_SCAN');
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','BEGIN_CHECK','check_revision',rev));
 rev:=rev+1;
 BEGIN
   PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','READY','check_revision',rev,'notes',stage));
   RAISE EXCEPTION 'Early release unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 BEGIN
   PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','END_CHECK','check_revision',0));
   RAISE EXCEPTION 'Stale revision unexpectedly succeeded';
 EXCEPTION WHEN SQLSTATE '23505' THEN NULL; END;
 -- Scan individually labelled members, then intentionally make a bad count.
 FOR item IN SELECT unnest(k.expected_ids) AS id FROM ops.takedown_pack_status k
   WHERE k.setup_session_id=sid AND k.container_id=cid
 LOOP
   IF NOT EXISTS(SELECT FROM ops.takedown_bulk_groups g WHERE g.container_id=cid AND item.id=ANY(g.ids)) THEN
     PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','SCAN','check_revision',rev,'display_id',item.id));
     rev:=rev+1;
   END IF;
 END LOOP;
 SELECT counts||jsonb_build_object(key,(value::text::integer)+1) INTO bad FROM jsonb_each(counts) LIMIT 1;
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','CAPTAIN_COUNT','check_revision',rev,'count_mode','BULK','counts',bad));
 rev:=rev+1;
 IF EXISTS(SELECT FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid AND accurate)
 THEN RAISE EXCEPTION 'Incorrect count was accepted'; END IF;
 BEGIN
   PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','END_CHECK','check_revision',rev));
   RAISE EXCEPTION 'Incorrect count allowed end check';
 EXCEPTION WHEN SQLSTATE '22023' THEN NULL; END;
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','CAPTAIN_COUNT','check_revision',rev,'count_mode','BULK','counts',counts));
 rev:=rev+1;
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','END_CHECK','check_revision',rev));
 rev:=rev+1;
 PERFORM ops.takedown_container_pack(email,y,data||jsonb_build_object('action','READY','check_revision',rev,'notes',stage));
 rev:=rev+1;
 SELECT * INTO STRICT status FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF status.state IS DISTINCT FROM 'READY' OR status.accurate IS DISTINCT FROM true
   OR status.revision IS DISTINCT FROM rev OR status.pickup_spot IS DISTINCT FROM stage
   OR EXISTS(SELECT FROM ops.takedown_check_event e JOIN ops.takedown_bulk_groups g
      ON g.container_id=e.container_id AND e.display_id=ANY(g.ids)
      WHERE e.setup_session_id=sid AND e.container_id=cid AND e.event_type='SCAN')
   OR NOT EXISTS(SELECT FROM ops.takedown_check_event e WHERE e.setup_session_id=sid AND e.container_id=cid
     AND e.revision=rev AND e.task_id IS NULL AND e.event_type='READY' AND e.actor IS NOT NULL)
   OR before_moves<>(SELECT count(*) FROM ops.setup_movement_event WHERE setup_session_id=sid)
   OR before_plans<>(SELECT count(*) FROM ops.takedown_plan WHERE setup_session_id=sid AND scheduled)
 THEN RAISE EXCEPTION 'Physical packing ledger or movement isolation failed'; END IF;
 RAISE NOTICE 'PASS unscheduled physical packing C%, actual expected counts %, stale and incorrect count blocked, no new movement or plan',cid,counts;
END $verify$;
ROLLBACK;
