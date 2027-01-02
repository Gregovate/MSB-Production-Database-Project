-- GAL 2027-01-01 #512. Disposable browser clone ONLY. Simulate physical
-- counts against current canonical membership and roll back all test writes.
BEGIN;
DO $guard$
BEGIN
 IF current_database() <> 'msb_setup_browser_preview' THEN
   RAISE EXCEPTION 'Disposable browser preview only';
 END IF;
END $guard$;
-- Execute with the actual application role, not a privileged table writer.
SET LOCAL ROLE fieldwiring_app;
DO $verify$
DECLARE y integer:=2026; sid bigint; cid integer; counts jsonb; bad jsonb;
        item record; rev integer:=0; before_moves bigint; before_plans bigint;
        status record; stage text; email text:='gliebig@sheboyganlights.org';
        data jsonb;
BEGIN
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=y
   AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION');
 -- Prefer actual C111 if this clone still has the reported unscheduled
 -- bulk case. Never reset existing observations to manufacture a fixture.
 SELECT c.container_id INTO cid FROM ref.container c
 WHERE c.container_type_id<>2
   AND EXISTS(SELECT FROM ops.takedown_bulk_groups g WHERE g.container_id=c.container_id)
   AND NOT EXISTS(SELECT FROM ops.takedown_check_event e WHERE e.setup_session_id=sid AND e.container_id=c.container_id)
   AND NOT EXISTS(SELECT FROM ops.takedown_required r JOIN ops.takedown_plan p USING(setup_session_id,task_id)
        WHERE r.setup_session_id=sid AND r.container_id=c.container_id AND p.scheduled)
   AND NOT EXISTS(SELECT FROM ops.takedown_trailer_units tr WHERE tr.container_id=c.container_id)
   AND NOT EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=c.container_id
         AND e.event_type='CONTAINER_MOVE' AND split_part(e.notes,' | ',1)='TAKEDOWN'
         AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT'))
   AND NOT EXISTS(SELECT FROM ops.takedown_pack_status k WHERE k.setup_session_id=sid AND k.container_id=c.container_id
         AND (k.state<>'NEW' OR jsonb_array_length(k.holds)>0))
 ORDER BY (c.container_id=111) DESC,c.container_id LIMIT 1;
 IF cid IS NULL THEN RAISE EXCEPTION 'No untouched unscheduled bulk packing fixture in clone'; END IF;
 SELECT count(*) INTO before_moves FROM ops.setup_movement_event WHERE setup_session_id=sid;
 SELECT count(*) INTO before_plans FROM ops.takedown_plan WHERE setup_session_id=sid AND scheduled;
 SELECT jsonb_object_agg(g.color,cardinality(g.ids)) INTO counts FROM ops.takedown_bulk_groups g WHERE g.container_id=cid;
 SELECT stage_name INTO STRICT stage FROM ref.stage ORDER BY stage_id LIMIT 1;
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
 IF status.state<>'READY' OR NOT status.accurate OR status.revision<>rev OR status.pickup_spot<>stage
   OR NOT EXISTS(SELECT FROM ops.takedown_check_event e WHERE e.setup_session_id=sid AND e.container_id=cid
     AND e.revision=rev AND e.task_id IS NULL AND e.event_type='READY' AND e.actor IS NOT NULL)
   OR before_moves<>(SELECT count(*) FROM ops.setup_movement_event WHERE setup_session_id=sid)
   OR before_plans<>(SELECT count(*) FROM ops.takedown_plan WHERE setup_session_id=sid AND scheduled)
 THEN RAISE EXCEPTION 'Physical packing ledger or movement isolation failed'; END IF;
 RAISE NOTICE 'PASS unscheduled physical packing C%, actual expected counts %, stale and incorrect count blocked, no new movement or plan',cid,counts;
END $verify$;
ROLLBACK;
