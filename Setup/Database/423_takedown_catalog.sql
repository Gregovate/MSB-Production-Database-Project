-- #423. Reuse the Setup equipment catalog, with independent Takedown requirements.
BEGIN;
CREATE TABLE IF NOT EXISTS ref.takedown_task_resource (
 task_id bigint NOT NULL REFERENCES ref.takedown_task,
 setup_resource_id bigint NOT NULL REFERENCES ref.setup_resource,
 quantity_required integer NOT NULL CHECK (quantity_required > 0),
 requirement_type text NOT NULL CHECK (requirement_type IN ('REQUIRED','PREFERRED')),
 notes text NOT NULL DEFAULT '',
 PRIMARY KEY (task_id,setup_resource_id)
);
REVOKE ALL ON ref.takedown_task_resource FROM PUBLIC;
CREATE OR REPLACE VIEW ref.takedown_resource_list AS
 SELECT tr.task_id,jsonb_agg(jsonb_build_object(
  'setup_resource_id',r.setup_resource_id,'resource_name',r.resource_name,'active_flag',r.active_flag,
  'quantity_required',tr.quantity_required,'requirement_type',tr.requirement_type,'notes',tr.notes
 ) ORDER BY r.display_order,r.resource_name,r.setup_resource_id) AS resources
 FROM ref.takedown_task_resource tr JOIN ref.setup_resource r USING(setup_resource_id)
 GROUP BY tr.task_id;
GRANT SELECT ON ref.takedown_resource_list TO fieldwiring_app;

-- Keep the original Manager check, task audit, revision lock and schedule rules.
-- A failed resource validation rolls back the entire task edit.
CREATE OR REPLACE FUNCTION ops.plan_takedown_resources(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $resources$
DECLARE
 action text:=p_data->>'action';
 tid bigint:=(p_data->>'task_id')::bigint;
 item jsonb;
 rid bigint;
 seen bigint[]:='{}';
BEGIN
 IF action IS NULL OR action NOT IN ('CREATE','EDIT','SCHEDULE') THEN
  RAISE EXCEPTION 'Choose a task or schedule action' USING ERRCODE='22023';
 END IF;
 PERFORM ops.plan_takedown(p_email,p_year,p_data);
 IF action='SCHEDULE' THEN
  -- Preserve the equipment names and quantities the crew was assigned that day.
  IF EXISTS(SELECT FROM ref.takedown_task_resource tr JOIN ref.setup_resource r USING(setup_resource_id)
            WHERE tr.task_id=tid AND NOT r.active_flag) THEN
   RAISE EXCEPTION 'Replace inactive equipment before scheduling.' USING ERRCODE='22023';
  END IF;
  UPDATE ops.takedown_plan p SET task_snapshot=p.task_snapshot || jsonb_build_object(
    'resources',coalesce((SELECT l.resources FROM ref.takedown_resource_list l WHERE l.task_id=tid),'[]'::jsonb))
   FROM ops.setup_session s WHERE p.setup_session_id=s.setup_session_id AND s.season_year=p_year AND p.task_id=tid;
  RETURN;
 END IF;
 IF NOT p_data ? 'resources' THEN RETURN; END IF;
 IF jsonb_typeof(p_data->'resources') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Expected a list of equipment.' USING ERRCODE='22023';
 END IF;
 IF action='CREATE' THEN
  -- The original manager command has just inserted this identity in our session.
  tid:=currval(pg_get_serial_sequence('ref.takedown_task','task_id'));
 END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(p_data->'resources') LOOP
  IF jsonb_typeof(item->'setup_resource_id') IS DISTINCT FROM 'number'
   OR jsonb_typeof(item->'quantity_required') IS DISTINCT FROM 'number'
   OR (item->>'quantity_required') !~ '^[1-9][0-9]{0,8}$'
   OR coalesce(item->>'requirement_type','') NOT IN ('REQUIRED','PREFERRED')
   OR length(item->>'notes')>500 THEN
   RAISE EXCEPTION 'Check equipment, quantity and requirement.' USING ERRCODE='22023';
  END IF;
  rid:=(item->>'setup_resource_id')::bigint;
  PERFORM 1 FROM ref.setup_resource WHERE setup_resource_id=rid AND active_flag FOR SHARE;
  IF NOT FOUND OR rid=ANY(seen) THEN
   RAISE EXCEPTION 'Choose each active equipment item once.' USING ERRCODE='22023';
  END IF;
  seen:=array_append(seen,rid);
  INSERT INTO ref.takedown_task_resource VALUES(tid,rid,(item->>'quantity_required')::integer,
    item->>'requirement_type',coalesce(item->>'notes',''))
   ON CONFLICT (task_id,setup_resource_id) DO UPDATE SET quantity_required=excluded.quantity_required,
    requirement_type=excluded.requirement_type,notes=excluded.notes;
 END LOOP;
 DELETE FROM ref.takedown_task_resource WHERE task_id=tid AND NOT setup_resource_id=ANY(seen);
END $resources$;
REVOKE ALL ON FUNCTION ops.plan_takedown_resources(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.plan_takedown_resources(text,integer,jsonb) TO fieldwiring_app;

-- Catalog order is permanent and independent of annual dispatch order. Keep
-- existing Cords-first ordering until the first manual move within a Stage.
ALTER TABLE ref.takedown_task ADD COLUMN IF NOT EXISTS catalog_position integer;
CREATE OR REPLACE FUNCTION ops.order_takedown_catalog(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $order$
DECLARE
 actor uuid;
 stage integer:=(p_data->>'stage_id')::integer;
 prior bigint[];
 requested bigint[];
BEGIN
 SELECT a.directus_user_id INTO actor FROM ref.setup_management_actor(p_email,false) a;
 IF actor IS NULL THEN RAISE EXCEPTION 'Manager required' USING ERRCODE='42501'; END IF;
 PERFORM set_config('app.directus_user_uuid',actor::text,true);
 PERFORM 1 FROM ops.setup_session WHERE season_year=p_year
  AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 IF NOT FOUND OR stage IS NULL OR jsonb_typeof(p_data->'rows') IS DISTINCT FROM 'array' THEN
  RAISE EXCEPTION 'Check the Stage and open season.' USING ERRCODE='22023';
 END IF;
 PERFORM pg_advisory_xact_lock(423,stage);
 SELECT array_agg(t.task_id ORDER BY t.catalog_position,t.phase='PANELS',t.phase<>'CORDS',t.task_name,t.task_id)
 INTO prior FROM (SELECT * FROM ref.takedown_task WHERE stage_id=stage ORDER BY task_id FOR UPDATE) t;
 requested:=ARRAY(SELECT value::bigint FROM jsonb_array_elements_text(p_data->'rows'));
 IF prior IS NULL OR to_jsonb(prior) IS DISTINCT FROM p_data->'previous'
  OR cardinality(prior)<>cardinality(requested) OR NOT prior <@ requested THEN
  RAISE EXCEPTION 'Stage order changed. Refresh before moving tasks.' USING ERRCODE='23505';
 END IF;
 -- An order-only change leaves previously scheduled instructions valid.
 UPDATE ref.takedown_task t SET catalog_position=r.pos*10
 FROM unnest(requested) WITH ORDINALITY r(id,pos)
 WHERE t.task_id=r.id AND t.stage_id=stage AND t.catalog_position IS DISTINCT FROM r.pos*10;
END $order$;
REVOKE ALL ON FUNCTION ops.order_takedown_catalog(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.order_takedown_catalog(text,integer,jsonb) TO fieldwiring_app;
COMMIT;
