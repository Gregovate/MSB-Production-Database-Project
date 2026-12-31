-- #504: network removal does not require an annual schedule. Preserve one
-- report authority, actual work evidence and all existing scheduled reports.
BEGIN;
ALTER TABLE ops.takedown_report ALTER COLUMN plan_revision DROP NOT NULL;
ALTER TABLE ops.takedown_report ALTER COLUMN work_date DROP NOT NULL;
ALTER TABLE ops.takedown_report ALTER COLUMN shift DROP NOT NULL;
ALTER TABLE ops.takedown_report ADD COLUMN IF NOT EXISTS task_snapshot jsonb;
-- Keep the existing plan FK semantics for scheduled reports only; annual
-- unscheduled reports reference the existing season and reusable task.
ALTER TABLE ops.takedown_report ADD COLUMN IF NOT EXISTS planned_task_id bigint
 GENERATED ALWAYS AS (CASE WHEN plan_revision IS NOT NULL THEN task_id END) STORED;
DO $constraints$
BEGIN
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='ops.takedown_report'::regclass
            AND conname='takedown_report_setup_session_id_task_id_fkey') THEN
  ALTER TABLE ops.takedown_report DROP CONSTRAINT takedown_report_setup_session_id_task_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='ops.takedown_report'::regclass AND conname='takedown_report_season_fk') THEN
  ALTER TABLE ops.takedown_report ADD CONSTRAINT takedown_report_season_fk FOREIGN KEY(setup_session_id) REFERENCES ops.setup_session;
  ALTER TABLE ops.takedown_report ADD CONSTRAINT takedown_report_task_fk FOREIGN KEY(task_id) REFERENCES ref.takedown_task;
  ALTER TABLE ops.takedown_report ADD CONSTRAINT takedown_report_plan_fk FOREIGN KEY(setup_session_id,planned_task_id) REFERENCES ops.takedown_plan;
  ALTER TABLE ops.takedown_report ADD CONSTRAINT takedown_report_planning_context CHECK(
   (plan_revision IS NOT NULL AND work_date IS NOT NULL AND shift IS NOT NULL)
   OR (plan_revision IS NULL AND work_date IS NULL AND shift IS NULL AND captain_person_id IS NULL AND task_snapshot IS NOT NULL));
 END IF;
END $constraints$;

CREATE OR REPLACE FUNCTION ops.report_takedown_unscheduled_network(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $network$
DECLARE
 sid bigint; a record; t ref.takedown_task%ROWTYPE; p ops.takedown_plan%ROWTYPE;
 latest bigint; prior integer; pct integer:=(p_data->>'percent_done')::integer;
 actual date:=(p_data->>'actual_date')::date; note text:=coalesce(btrim(p_data->>'notes'),'');
BEGIN
 SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
 AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 -- Serialize against schedule/catalog edits and competing unscheduled reports.
 PERFORM pg_advisory_xact_lock(-p_year,0);
 SELECT * INTO STRICT t FROM ref.takedown_task WHERE task_id=(p_data->>'task_id')::bigint FOR UPDATE;
 IF t.phase<>'NETWORK' OR NOT t.active THEN
  RAISE EXCEPTION 'Only active network removal can be reported without scheduling' USING ERRCODE='22023';
 END IF;
 SELECT * INTO p FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=t.task_id FOR UPDATE;
 IF coalesce(p.scheduled,false) OR coalesce(p.revision,0) IS DISTINCT FROM (p_data->>'plan_revision')::integer
    OR t.revision IS DISTINCT FROM (p_data->>'task_revision')::integer THEN
  RAISE EXCEPTION 'Network task or assignment changed. Refresh before reporting.' USING ERRCODE='23505';
 END IF;
 SELECT coalesce(max(report_id),0),coalesce(max(percent_done),0) INTO latest,prior
 FROM ops.takedown_report WHERE setup_session_id=sid AND task_id=t.task_id;
 IF latest IS DISTINCT FROM (p_data->>'report_revision')::bigint THEN
  RAISE EXCEPTION 'Network report changed. Refresh before reporting.' USING ERRCODE='23505';
 END IF;
 IF prior=100 OR pct IS NULL OR pct NOT BETWEEN 1 AND 100 OR pct<prior OR
    actual IS NULL OR extract(year FROM actual) NOT IN (p_year,p_year+1) OR length(note)>2000 THEN
  RAISE EXCEPTION 'Check actual work date and cumulative progress. Reports cannot reduce completed work.' USING ERRCODE='22023';
 END IF;
 INSERT INTO ops.takedown_report(setup_session_id,task_id,plan_revision,work_date,shift,captain_person_id,
   actual_date,actual_crew,minutes,percent_done,notes,reporter,reporter_name,task_snapshot)
 VALUES(sid,t.task_id,NULL,NULL,NULL,NULL,actual,(p_data->>'actual_crew')::integer,
   (p_data->>'minutes')::integer,pct,note,a.person_id,a.display_name,
   jsonb_build_object('task_name',t.task_name,'revision',t.revision,'stage_id',t.stage_id,
     'phase',t.phase,'instructions',t.instructions,'crew',t.crew,'minutes',t.minutes,'equipment',t.equipment));
END $network$;
REVOKE ALL ON FUNCTION ops.report_takedown_unscheduled_network(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.report_takedown_unscheduled_network(text,integer,jsonb) TO fieldwiring_app;
COMMIT;
