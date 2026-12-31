-- #504: independent reusable material selection. Install after PR503 migrations.
BEGIN;

ALTER TABLE ref.takedown_task ADD COLUMN IF NOT EXISTS material_explicit boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS ref.takedown_task_material (
 task_id bigint NOT NULL REFERENCES ref.takedown_task,
 container_id integer NOT NULL REFERENCES ref.container,
 PRIMARY KEY(task_id,container_id)
);
-- Annual selections are separate from operational evidence. NULL in the array
-- represents an active Display without a Container, not a physical unit.
CREATE TABLE IF NOT EXISTS ops.takedown_plan_material (
 setup_session_id bigint NOT NULL,
 task_id bigint NOT NULL,
 container_ids integer[] NOT NULL,
 material_explicit boolean NOT NULL,
 PRIMARY KEY(setup_session_id,task_id),
 FOREIGN KEY(setup_session_id,task_id) REFERENCES ops.takedown_plan
);
REVOKE ALL ON ref.takedown_task_material,ops.takedown_plan_material FROM PUBLIC;
GRANT SELECT ON ops.takedown_plan_material TO fieldwiring_app;

-- Resolve exactly the same Display material authority as Setup #206:
-- explicit task Display relationships PLUS real Scene membership or the
-- Stage-level LOR group union. A null Scene does not mean no materials.
-- The reusable Setup field_context owns material scope; the selected annual
-- session only determines which Setup tasks were included. Never change Home.
CREATE OR REPLACE VIEW ops.takedown_setup_display_scope AS
WITH source AS (
 SELECT a.setup_session_id,t.stage_id,t.setup_task_id,t.lor_scene_id,
        t.requires_display_material,
        (btrim(coalesce(ls.scene_name,'')) ~ '^[0-9]{2}[A-Za-z]?-.+$'
         AND btrim(coalesce(ls.scene_name,'')) !~ '-[A-Za-z]{2}$') AS real_scene
 FROM ref.setup_task t JOIN ops.setup_session_task a USING(setup_task_id)
 LEFT JOIN ref.lor_scene ls ON ls.lor_scene_id=t.lor_scene_id
 WHERE a.included_flag AND t.active_flag
), display_tasks AS (
 SELECT * FROM source WHERE requires_display_material AND stage_id IS NOT NULL
), displays AS (
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM display_tasks s
 JOIN ref.setup_task_display d USING(setup_task_id)
 UNION
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM display_tasks s
 JOIN ref.lor_scene_display d USING(lor_scene_id) WHERE s.real_scene
 UNION
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM display_tasks s
 JOIN ref.lor_scene ls ON ls.stage_id=s.stage_id
 JOIN ref.lor_scene_display d ON d.lor_scene_id=ls.lor_scene_id
 WHERE NOT s.real_scene
 AND NOT (btrim(coalesce(ls.scene_name,'')) ~ '^[0-9]{2}[A-Za-z]?-.+$'
          AND btrim(coalesce(ls.scene_name,'')) !~ '-[A-Za-z]{2}$')
)
SELECT DISTINCT a.setup_session_id,a.stage_id,a.display_id,d.container_id
FROM displays a JOIN ref.display d USING(display_id)
JOIN ref.display_status st USING(display_status_id) WHERE upper(st.display_status_name)='ACTIVE';

-- Same source for routes, material controls and issued physical requirements.
CREATE OR REPLACE VIEW ops.takedown_display_stages AS
SELECT DISTINCT a.setup_session_id,a.display_id,s.stage_id,s.stage_name
FROM ops.takedown_setup_display_scope a JOIN ref.stage s USING(stage_id);

CREATE OR REPLACE VIEW ops.takedown_stage_material AS
WITH source AS (
 SELECT a.setup_session_id,t.stage_id,t.setup_task_id
 FROM ref.setup_task t JOIN ops.setup_session_task a USING(setup_task_id)
 WHERE a.included_flag AND t.active_flag
)
SELECT s.setup_session_id,s.stage_id,k.container_id FROM source s
JOIN ref.setup_task_container_support k USING(setup_task_id)
UNION
SELECT a.setup_session_id,a.stage_id,a.container_id FROM ops.takedown_setup_display_scope a
UNION
-- Reuse actual active expected-source Containers already assigned in Setup.
SELECT s.setup_session_id,s.stage_id,src.container_id::integer FROM source s
JOIN ref.setup_task_extra_material tm USING(setup_task_id)
JOIN ref.setup_extra_material m USING(setup_extra_material_id)
JOIN ref.setup_task_extra_material_source src USING(setup_task_extra_material_id)
WHERE tm.active_flag AND m.active_flag AND src.active_flag AND src.container_id IS NOT NULL;

CREATE OR REPLACE VIEW ops.takedown_catalog_required AS
SELECT l.setup_session_id,t.task_id,l.container_id
FROM ops.takedown_stage_material l LEFT JOIN ref.container c USING(container_id)
JOIN ref.takedown_task t ON t.stage_id=l.stage_id
 AND t.phase=CASE WHEN c.container_type_id=2 THEN 'CORDS' ELSE 'PANELS' END
WHERE NOT t.material_explicit OR l.container_id IS NULL
UNION
SELECT s.setup_session_id,t.task_id,m.container_id
FROM ref.takedown_task t JOIN ref.takedown_task_material m USING(task_id)
CROSS JOIN ops.setup_session s WHERE t.material_explicit;

-- Correct the old narrower Stage resolver when issuing the initial snapshot.
-- Unstarted assignments inherit the authoritative Setup set without a manual
-- material reassignment. Preserve the earlier issued set when labor or any
-- physical evidence on either set already exists; review such differences.
-- Installing/reapplying the migration never rewrites an existing snapshot.
WITH inputs AS (
 SELECT p.setup_session_id,p.task_id,t.material_explicit,
 ARRAY(SELECT r.container_id FROM ops.takedown_required r
       WHERE r.setup_session_id=p.setup_session_id AND r.task_id=p.task_id ORDER BY r.container_id) AS prior,
 ARRAY(SELECT r.container_id FROM ops.takedown_catalog_required r
       WHERE r.setup_session_id=p.setup_session_id AND r.task_id=p.task_id ORDER BY r.container_id) AS desired
 FROM ops.takedown_plan p JOIN ref.takedown_task t USING(task_id)
 WHERE p.scheduled
)
INSERT INTO ops.takedown_plan_material
SELECT i.setup_session_id,i.task_id,
 CASE WHEN EXISTS(SELECT FROM ops.takedown_report r WHERE r.setup_session_id=i.setup_session_id AND r.task_id=i.task_id)
    OR EXISTS(SELECT FROM ops.takedown_check k WHERE k.setup_session_id=i.setup_session_id AND k.container_id=ANY(i.prior||i.desired))
    OR EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=i.setup_session_id
       AND e.container_id=ANY(i.prior||i.desired) AND starts_with(e.notes,'TAKEDOWN'))
 THEN i.prior ELSE i.desired END,
 i.material_explicit
FROM inputs i ON CONFLICT DO NOTHING;

CREATE OR REPLACE VIEW ops.takedown_required AS
SELECT r.setup_session_id,r.task_id,r.container_id
FROM ops.takedown_catalog_required r
WHERE NOT EXISTS (SELECT FROM ops.takedown_plan p JOIN ops.takedown_plan_material m USING(setup_session_id,task_id)
 WHERE p.scheduled AND p.setup_session_id=r.setup_session_id AND p.task_id=r.task_id)
UNION ALL
SELECT p.setup_session_id,p.task_id,u.container_id
FROM ops.takedown_plan p JOIN ops.takedown_plan_material m USING(setup_session_id,task_id)
CROSS JOIN LATERAL unnest(m.container_ids) u(container_id) WHERE p.scheduled;
GRANT SELECT ON ops.takedown_stage_material,ops.takedown_catalog_required TO fieldwiring_app;

-- A single authorized transaction saves the task and its material selection.
-- Preserve all resource, prerequisite, audit and optimistic revision rules.
CREATE OR REPLACE FUNCTION ops.plan_takedown_materials(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $materials$
DECLARE
 action text:=p_data->>'action';
 tid bigint:=(p_data->>'task_id')::bigint;
 sid bigint;
 ids integer[]:='{}';
 prior integer[];
 item jsonb;
 cid integer;
 actor uuid;
 explicit boolean;
 task ref.takedown_task%ROWTYPE;
 issued ops.takedown_plan%ROWTYPE;
 apply_issued boolean:=coalesce((p_data->>'apply_issued')::boolean,false);
BEGIN
 SELECT a.directus_user_id INTO actor FROM ref.setup_management_actor(p_email,false) a;
 IF actor IS NULL THEN RAISE EXCEPTION 'Manager required' USING ERRCODE='42501'; END IF;
 IF action IS NULL OR action NOT IN ('CREATE','EDIT','SCHEDULE','REVIEW_MATERIALS') THEN
  RAISE EXCEPTION 'Choose a task or schedule action' USING ERRCODE='22023';
 END IF;
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
 AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 -- Serialize with packing, trailer verification and Workshop scan-pick.
 PERFORM pg_advisory_xact_lock(-p_year,0);
 IF action='REVIEW_MATERIALS' THEN
  -- Material correction is not a reschedule. Preserve all issued instructions,
  -- dates, crew and position; revision guards apply to both records.
  PERFORM set_config('app.directus_user_uuid',actor::text,true);
  PERFORM pg_advisory_xact_lock(423,-151);
  SELECT * INTO STRICT task FROM ref.takedown_task WHERE task_id=tid FOR UPDATE;
  IF task.revision IS DISTINCT FROM (p_data->>'revision')::integer OR NOT p_data ? 'material_ids' THEN
   RAISE EXCEPTION 'Catalog changed. Refresh before reviewing materials.' USING ERRCODE='23505';
  END IF;
  IF apply_issued THEN
   SELECT * INTO STRICT issued FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=tid AND scheduled FOR UPDATE;
   IF issued.revision IS DISTINCT FROM (p_data->>'plan_revision')::integer THEN
    RAISE EXCEPTION 'Schedule changed. Refresh before reviewing materials.' USING ERRCODE='23505';
   END IF;
   SELECT container_ids INTO prior FROM ops.takedown_plan_material WHERE setup_session_id=sid AND task_id=tid;
  END IF;
 ELSE
  PERFORM ops.plan_takedown_resources(p_email,p_year,p_data);
 END IF;
 IF action='CREATE' THEN
  tid:=currval(pg_get_serial_sequence('ref.takedown_task','task_id'));
 END IF;
 IF action='SCHEDULE' THEN
  SELECT container_ids INTO prior FROM ops.takedown_plan_material WHERE setup_session_id=sid AND task_id=tid;
  SELECT t.material_explicit INTO explicit FROM ref.takedown_task t WHERE t.task_id=tid;
  ids:=ARRAY(SELECT r.container_id FROM ops.takedown_catalog_required r
             WHERE r.setup_session_id=sid AND r.task_id=tid ORDER BY r.container_id);
  -- Do not replace an issued material set if either set has physical evidence
  -- (including shared units), or labor has already been reported.
  IF prior IS NOT NULL AND (
    EXISTS(SELECT FROM ops.takedown_report r WHERE r.setup_session_id=sid AND r.task_id=tid)
    OR EXISTS(SELECT FROM ops.takedown_check k WHERE k.setup_session_id=sid AND k.container_id=ANY(prior||ids))
    OR EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=ANY(prior||ids)
       AND starts_with(e.notes,'TAKEDOWN'))
  ) THEN RETURN; END IF;
  INSERT INTO ops.takedown_plan_material VALUES(sid,tid,ids,explicit)
  ON CONFLICT(setup_session_id,task_id) DO UPDATE
   SET container_ids=excluded.container_ids,material_explicit=excluded.material_explicit;
  RETURN;
 END IF;
 IF NOT p_data ? 'material_ids' THEN RETURN; END IF;
 -- Omitted leaves the prior choice alone; null restores automatic defaults.
 explicit:=jsonb_typeof(p_data->'material_ids') IS DISTINCT FROM 'null';
 IF explicit THEN
  IF jsonb_typeof(p_data->'material_ids') IS DISTINCT FROM 'array' THEN
   RAISE EXCEPTION 'Choose Automatic or a list of material units' USING ERRCODE='22023';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_data->'material_ids') LOOP
   IF jsonb_typeof(item) IS DISTINCT FROM 'number' OR item::text !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'Invalid material identity' USING ERRCODE='22023';
   END IF;
   cid:=item::text::integer;
   PERFORM 1 FROM ref.container WHERE container_id=cid FOR SHARE;
   IF NOT FOUND OR cid=ANY(ids) THEN
    RAISE EXCEPTION 'Choose each existing material unit once' USING ERRCODE='22023';
   END IF;
   ids:=array_append(ids,cid);
  END LOOP;
 END IF;
 UPDATE ref.takedown_task SET material_explicit=explicit WHERE task_id=tid;
 DELETE FROM ref.takedown_task_material WHERE task_id=tid;
 INSERT INTO ref.takedown_task_material SELECT tid,unnest(ids);
 IF action='REVIEW_MATERIALS' THEN
  UPDATE ref.takedown_task SET revision=revision+1 WHERE task_id=tid;
  IF apply_issued THEN
   ids:=ARRAY(SELECT r.container_id FROM ops.takedown_catalog_required r
       WHERE r.setup_session_id=sid AND r.task_id=tid ORDER BY r.container_id);
   -- Never replace issued scope after labor or any shared-unit physical
   -- evidence. An error rolls back the catalog change too.
   IF EXISTS(SELECT FROM ops.takedown_report r WHERE r.setup_session_id=sid AND r.task_id=tid)
    OR EXISTS(SELECT FROM ops.takedown_check k WHERE k.setup_session_id=sid AND k.container_id=ANY(coalesce(prior,'{}')||ids))
    OR EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=sid AND e.container_id=ANY(coalesce(prior,'{}')||ids)
          AND starts_with(e.notes,'TAKEDOWN')) THEN
    RAISE EXCEPTION 'Issued material set is protected by labor or physical evidence. Keep the existing check; save reusable materials only or request reconciliation.' USING ERRCODE='22023';
   END IF;
   INSERT INTO ops.takedown_plan_material VALUES(sid,tid,ids,explicit)
   ON CONFLICT(setup_session_id,task_id) DO UPDATE SET container_ids=excluded.container_ids,material_explicit=excluded.material_explicit;
   UPDATE ops.takedown_plan SET revision=revision+1,
    task_snapshot=CASE WHEN task_snapshot->>'revision'=task.revision::text
      THEN jsonb_set(task_snapshot,'{revision}',to_jsonb(task.revision+1)) ELSE task_snapshot END
   WHERE setup_session_id=sid AND task_id=tid;
  END IF;
 END IF;
END $materials$;
REVOKE ALL ON FUNCTION ops.plan_takedown_materials(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.plan_takedown_materials(text,integer,jsonb) TO fieldwiring_app;
COMMIT;
