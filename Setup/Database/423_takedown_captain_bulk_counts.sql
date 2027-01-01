-- #504 Captain-owned bulk counts for unlabeled Displays, with no fabricated QR scans.
-- Use existing revisioned check ledger; count observations never record movement.
BEGIN;
CREATE OR REPLACE VIEW ops.takedown_bulk_groups AS
SELECT d.container_id,coalesce(nullif(btrim(d.color),''),'Unspecified') AS color,
       array_agg(d.display_id::integer ORDER BY d.display_id) AS ids
FROM ref.display d JOIN ref.display_status st USING(display_status_id)
JOIN ref.container c USING(container_id)
WHERE upper(st.display_status_name)='ACTIVE' AND NOT d.label_required
  AND c.container_type_id NOT IN (2,8)
GROUP BY d.container_id,coalesce(nullif(btrim(d.color),''),'Unspecified');
REVOKE ALL ON ops.takedown_bulk_groups FROM PUBLIC;
DO $acl$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='directus_app') THEN
  REVOKE ALL ON ops.takedown_bulk_groups FROM directus_app;
 END IF;
END $acl$;
GRANT SELECT ON ops.takedown_bulk_groups TO fieldwiring_app;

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
 ELSE cardinality(e.ids)>0 AND e.ids @> k.seen
  AND (evidence.note IS NULL OR evidence.note->>'mode' IS DISTINCT FROM 'INVENTORY_EXCEPTION')
  AND jsonb_array_length(h.holds)=0
  AND (CASE WHEN bulk.manifest='[]'::jsonb THEN k.seen @> e.ids
       ELSE (k.seen @> bulk.label_ids AND evidence.note->>'mode'='BULK'
        AND evidence.note->'manifest'=bulk.manifest AND evidence.note->'counts'=bulk.expected_counts)
       OR (evidence.note IS NULL AND k.state IN ('CHECKED','READY') AND k.seen @> e.ids) END)
  END,false) AS accurate,h.holds,
 bulk.manifest AS bulk_groups,evidence.note AS bulk_count_evidence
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
) h
CROSS JOIN LATERAL (
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('color',g.color,'quantity',cardinality(g.ids),
                    'display_ids',g.ids) ORDER BY g.color)
                    FROM ops.takedown_bulk_groups g WHERE g.container_id=c.container_id),'[]'::jsonb) AS manifest,
        coalesce((SELECT jsonb_object_agg(g.color,cardinality(g.ids))
                    FROM ops.takedown_bulk_groups g WHERE g.container_id=c.container_id),'{}'::jsonb) AS expected_counts,
        ARRAY(SELECT x FROM unnest(e.ids) x
              WHERE NOT EXISTS(SELECT FROM ops.takedown_bulk_groups g WHERE g.container_id=c.container_id
                                 AND x=ANY(g.ids))) AS label_ids
) bulk
LEFT JOIN LATERAL (
 SELECT ev.note::jsonb AS note FROM ops.takedown_check_event ev
 WHERE ev.setup_session_id=u.setup_session_id AND ev.container_id=u.container_id
   AND ev.event_type='BULK_COUNT' AND ev.revision<=k.revision
   AND NOT EXISTS (SELECT FROM ops.takedown_check_event reset
       WHERE reset.setup_session_id=ev.setup_session_id AND reset.container_id=ev.container_id
         AND reset.event_type='REOPEN' AND reset.revision>ev.revision AND reset.revision<=k.revision)
 ORDER BY ev.revision DESC LIMIT 1
) evidence ON true;


-- Captain count evidence is scoped to the live scheduled assignment and exact
-- packing revision. The existing END_CHECK and READY commands remain gates.
CREATE OR REPLACE FUNCTION ops.takedown_captain_count(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $count$
DECLARE
 a record; sid bigint; cid integer:=(p_data->>'container_id')::integer;
 tid bigint:=(p_data->>'task_id')::bigint; p ops.takedown_plan%ROWTYPE;
 k ops.takedown_check%ROWTYPE; pack record; item record;
 counts jsonb:=p_data->'counts'; mode text:=p_data->>'count_mode';
 expected_counts jsonb; evidence jsonb;
BEGIN
 IF cid IS NULL OR cid<=0 OR mode IS NULL OR mode NOT IN ('BULK','INVENTORY_EXCEPTION')
    OR jsonb_typeof(counts) IS DISTINCT FROM 'object' OR counts='{}'::jsonb THEN
   RAISE EXCEPTION 'Enter the actual counts.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 PERFORM pg_advisory_xact_lock(-p_year,0);
 PERFORM pg_advisory_xact_lock(-p_year,cid);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
   AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 SELECT * INTO STRICT p FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=tid AND scheduled FOR UPDATE;
 IF p.revision IS DISTINCT FROM (p_data->>'plan_revision')::integer
    OR NOT EXISTS(SELECT FROM ops.takedown_required r WHERE r.setup_session_id=sid AND r.task_id=tid AND r.container_id=cid)
 THEN RAISE EXCEPTION 'Assignment changed. Refresh before counting.' USING ERRCODE='23505'; END IF;
 IF p.captain_person_id IS DISTINCT FROM a.person_id OR NOT EXISTS(
     SELECT FROM ref.setup_captain_person_list() cp WHERE cp.person_id=a.person_id)
 THEN RAISE EXCEPTION 'Only the assigned Captain may verify counts.' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT k FROM ops.takedown_check WHERE setup_session_id=sid AND container_id=cid FOR UPDATE;
 IF k.revision IS DISTINCT FROM (p_data->>'check_revision')::integer OR k.state<>'OPEN'
    OR EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=cid
      AND e.event_type='CONTAINER_MOVE' AND split_part(e.notes,' | ',1)='TAKEDOWN'
      AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
      AND split_part(e.notes,' | ',3)=k.revision::text)
 THEN RAISE EXCEPTION 'Packing changed or unit already moved. Refresh.' USING ERRCODE='23505'; END IF;
 PERFORM 1 FROM ref.display d WHERE d.container_id=cid FOR SHARE;
 SELECT * INTO STRICT pack FROM ops.takedown_pack_status s WHERE s.setup_session_id=sid AND s.container_id=cid;
 IF pack.kit OR EXISTS(SELECT FROM ops.takedown_trailer_units tr WHERE tr.container_id=cid)
 THEN RAISE EXCEPTION 'Use the existing kit or trailer check.' USING ERRCODE='22023'; END IF;
 FOR item IN SELECT * FROM jsonb_each(counts) LOOP
  IF jsonb_typeof(item.value)<>'number' OR item.value::text !~ '^[0-9]{1,6}$'
     OR item.value::text::integer>100000 THEN
   RAISE EXCEPTION 'Counts must be whole numbers from 0 to 100000.' USING ERRCODE='22023';
  END IF;
 END LOOP;
 IF mode='BULK' THEN
  SELECT coalesce(jsonb_object_agg(g.color,cardinality(g.ids)),'{}'::jsonb) INTO expected_counts
    FROM ops.takedown_bulk_groups g WHERE g.container_id=cid;
  IF expected_counts='{}'::jsonb OR
     ARRAY(SELECT key FROM jsonb_object_keys(counts) key ORDER BY key) IS DISTINCT FROM
     ARRAY(SELECT key FROM jsonb_object_keys(expected_counts) key ORDER BY key)
  THEN RAISE EXCEPTION 'Bulk manifest changed. Refresh before counting.' USING ERRCODE='23505'; END IF;
 ELSE
  -- An inaccurate or missing manifest is not a release. Preserve the observed
  -- total and the Captain's declaration for Workshop inventory reconciliation.
  IF NOT (counts ? 'Actual items') OR (SELECT count(*) FROM jsonb_object_keys(counts))<>1
   THEN RAISE EXCEPTION 'Enter the actual inventory count.' USING ERRCODE='22023'; END IF;
 END IF;
 evidence:=jsonb_build_object('mode',mode,'manifest',pack.bulk_groups,'counts',counts);
 UPDATE ops.takedown_check SET revision=revision+1 WHERE setup_session_id=sid AND container_id=cid;
 INSERT INTO ops.takedown_check_event
 VALUES(sid,cid,k.revision+1,tid,'BULK_COUNT',NULL,evidence::text,a.person_id,a.display_name,clock_timestamp());
END $count$;
REVOKE ALL ON FUNCTION ops.takedown_captain_count(text,integer,jsonb) FROM PUBLIC;
DO $acl$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='directus_app') THEN
  REVOKE ALL ON FUNCTION ops.takedown_captain_count(text,integer,jsonb) FROM directus_app;
 END IF;
END $acl$;
GRANT EXECUTE ON FUNCTION ops.takedown_captain_count(text,integer,jsonb) TO fieldwiring_app;
DO $validate$ BEGIN
 IF NOT has_function_privilege('fieldwiring_app','ops.takedown_captain_count(text,integer,jsonb)','EXECUTE')
    OR NOT has_table_privilege('fieldwiring_app','ops.takedown_bulk_groups','SELECT')
    OR EXISTS(SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
              WHERE p.oid='ops.takedown_captain_count(text,integer,jsonb)'::regprocedure
              AND a.grantee=0 AND a.privilege_type='EXECUTE')
 THEN RAISE EXCEPTION 'Captain count command boundary validation failed'; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='directus_app') THEN
  IF has_function_privilege('directus_app','ops.takedown_captain_count(text,integer,jsonb)','EXECUTE')
  THEN RAISE EXCEPTION 'Directus must not execute the Captain count command'; END IF;
 END IF;
END $validate$;
COMMIT;
