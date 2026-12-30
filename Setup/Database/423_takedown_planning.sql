-- #423: independent definitions and annual snapshots. No changes to Setup tasks or movements.
BEGIN;
-- #205/#423: People owns eligibility. Expose only eligible IDs to the scheduling
-- service. Training, existing assignments and login keep their own lookups.
CREATE OR REPLACE FUNCTION ref.schedule_captain_ids()
RETURNS TABLE(person_id integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ref
AS $eligible$
    SELECT p.person_id
    FROM ref.person p JOIN ref.person_setup_role r ON r.person_id=p.person_id
    WHERE p.active_flag AND r.active_flag AND r.setup_role='CAPTAIN_CANDIDATE'
$eligible$;
REVOKE ALL ON FUNCTION ref.schedule_captain_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ref.schedule_captain_ids() TO fieldwiring_app;

CREATE TABLE IF NOT EXISTS ref.takedown_task (
    task_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stage_id integer NOT NULL REFERENCES ref.stage(stage_id),
    phase text NOT NULL CHECK (phase IN ('CORDS','PANELS','NETWORK','CONTROLLERS','OTHER')),
    -- A work requirement, never a user account, permission or qualification.
    staffing_class text GENERATED ALWAYS AS (CASE WHEN phase IN ('NETWORK','CONTROLLERS')
        THEN 'TECHNICIAN' ELSE 'GENERAL' END) STORED,
    task_name text NOT NULL CHECK (length(btrim(task_name)) BETWEEN 1 AND 180),
    instructions text NOT NULL DEFAULT '',
    equipment text NOT NULL DEFAULT '',
    crew integer CHECK (crew > 0),
    minutes integer CHECK (minutes > 0),
    active boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    created_by text NOT NULL DEFAULT current_user, updated_by text NOT NULL DEFAULT current_user,
    created_by_person_id integer REFERENCES ref.person, updated_by_person_id integer REFERENCES ref.person
);
CREATE UNIQUE INDEX IF NOT EXISTS takedown_one_pair
    ON ref.takedown_task(stage_id,phase) WHERE phase <> 'OTHER';
CREATE UNIQUE INDEX IF NOT EXISTS takedown_named_work
    ON ref.takedown_task(stage_id,lower(btrim(task_name))) WHERE active;

CREATE TABLE IF NOT EXISTS ops.takedown_plan (
    setup_session_id bigint NOT NULL REFERENCES ops.setup_session,
    task_id bigint NOT NULL REFERENCES ref.takedown_task,
    PRIMARY KEY (setup_session_id,task_id),
    work_date date NOT NULL CHECK (extract(dow FROM work_date) <> 0),
    shift text NOT NULL CHECK (shift IN ('AM','PM')),
    captain_person_id integer REFERENCES ref.person,
    delivery_date date NOT NULL CHECK (delivery_date <= work_date AND extract(dow FROM delivery_date) <> 0),
    task_snapshot jsonb NOT NULL,
    scheduled boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    created_by text NOT NULL DEFAULT current_user, updated_by text NOT NULL DEFAULT current_user,
    created_by_person_id integer REFERENCES ref.person, updated_by_person_id integer REFERENCES ref.person
);
-- Annual presentation order, independent of the reusable catalog and material stops.
ALTER TABLE ops.takedown_plan ADD COLUMN IF NOT EXISTS shift_position integer;
COMMENT ON TABLE ref.takedown_task IS 'Reusable Takedown work independent of the Setup catalog.';
COMMENT ON TABLE ops.takedown_plan IS 'Annual Takedown planning only. Never evidence of material movement or completion.';
-- Seasonal Manager demand is independent of October Setup overrides.
CREATE TABLE IF NOT EXISTS ops.takedown_override (
    setup_session_id bigint NOT NULL REFERENCES ops.setup_session,
    container_id integer NOT NULL REFERENCES ref.container(container_id),
    stage_id integer NOT NULL REFERENCES ref.stage(stage_id),
    delivery_date date NOT NULL,
    needed_date date CHECK (needed_date >= delivery_date),
    reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
    active boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1,
    PRIMARY KEY (setup_session_id,container_id),
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    created_by text NOT NULL DEFAULT current_user, updated_by text NOT NULL DEFAULT current_user,
    created_by_person_id integer REFERENCES ref.person, updated_by_person_id integer REFERENCES ref.person
);
-- Manual demand has a Pick By date. Do not invent a work date for it.
ALTER TABLE ops.takedown_override ALTER COLUMN needed_date DROP NOT NULL;
REVOKE ALL ON ops.takedown_override FROM PUBLIC;
GRANT SELECT ON ops.takedown_override TO fieldwiring_app;
DO $audit$
DECLARE rel regclass;
BEGIN
    FOREACH rel IN ARRAY ARRAY['ref.takedown_task'::regclass, 'ops.takedown_plan'::regclass,'ops.takedown_override'::regclass] LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS takedown_insert_actor ON %s',rel);
        EXECUTE format('DROP TRIGGER IF EXISTS takedown_update_actor ON %s',rel);
        EXECUTE format('CREATE TRIGGER takedown_insert_actor BEFORE INSERT ON %s FOR EACH ROW EXECUTE FUNCTION ref.set_actor_on_insert()',rel);
        EXECUTE format('CREATE TRIGGER takedown_update_actor BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION ref.set_actor_on_update()',rel);
    END LOOP;
END $audit$;

-- Counts belong to the shift. Zero is the reserved Captain TBD key.
CREATE TABLE IF NOT EXISTS ops.takedown_staff (
 setup_session_id bigint REFERENCES ops.setup_session, work_date date, shift text CHECK(shift IN ('AM','PM')),
 captain_key integer, headcount integer CHECK(headcount>0), revision integer NOT NULL,
 changed_by integer NOT NULL REFERENCES ref.person, changed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(setup_session_id,work_date,shift,captain_key)
);
-- Work evidence is append-only. Preserve the original assignment on continuation.
CREATE TABLE IF NOT EXISTS ops.takedown_report (
 report_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, setup_session_id bigint NOT NULL, task_id bigint NOT NULL,
 plan_revision integer NOT NULL, work_date date NOT NULL, shift text NOT NULL, captain_person_id integer,
 actual_date date NOT NULL, actual_crew integer NOT NULL CHECK(actual_crew>0),
 minutes integer NOT NULL CHECK(minutes BETWEEN 1 AND 1440), percent_done integer NOT NULL CHECK(percent_done BETWEEN 1 AND 100),
 notes text NOT NULL, reporter integer NOT NULL REFERENCES ref.person, reporter_name text NOT NULL, reported_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(setup_session_id,task_id,plan_revision),
 FOREIGN KEY(setup_session_id,task_id) REFERENCES ops.takedown_plan
);
-- The one physical record is shared by every Stage using this unit.
CREATE TABLE IF NOT EXISTS ops.takedown_check (
 setup_session_id bigint REFERENCES ops.setup_session, container_id integer REFERENCES ref.container,
 revision integer NOT NULL DEFAULT 0, state text NOT NULL DEFAULT 'OPEN' CHECK(state IN ('OPEN','CHECKED','READY')),
 seen integer[] NOT NULL DEFAULT '{}', kit_confirmed boolean NOT NULL DEFAULT false,
 issue text, pickup_spot text, checker integer REFERENCES ref.person, PRIMARY KEY(setup_session_id,container_id)
);
CREATE TABLE IF NOT EXISTS ops.takedown_check_event (
 setup_session_id bigint, container_id integer, revision integer, task_id bigint NOT NULL REFERENCES ref.takedown_task,
 event_type text NOT NULL, display_id integer, note text, actor integer NOT NULL REFERENCES ref.person,
 actor_name text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(setup_session_id,container_id,revision),
 FOREIGN KEY(setup_session_id,container_id) REFERENCES ops.takedown_check
);
-- Same active Stage links as #206. A missing Display destination cannot pass silently.
CREATE OR REPLACE VIEW ops.takedown_required AS
WITH source AS (
 SELECT a.setup_session_id,t.stage_id,t.setup_task_id,t.lor_scene_id
 FROM ref.setup_task t JOIN ops.setup_session_task a USING(setup_task_id)
 WHERE a.included_flag AND t.active_flag
), displays AS (
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM source s JOIN ref.setup_task_display d USING(setup_task_id)
 UNION
 SELECT s.setup_session_id,s.stage_id,d.display_id FROM source s JOIN ref.lor_scene_display d USING(lor_scene_id)
 WHERE NOT EXISTS(SELECT FROM ref.setup_task_display x WHERE x.setup_task_id=s.setup_task_id)
), links AS (
 SELECT s.setup_session_id,s.stage_id,k.container_id FROM source s JOIN ref.setup_task_container_support k USING(setup_task_id)
 UNION
 SELECT a.setup_session_id,a.stage_id,d.container_id FROM displays a JOIN ref.display d USING(display_id)
 JOIN ref.display_status st USING(display_status_id) WHERE upper(st.display_status_name)='ACTIVE'
)
SELECT l.setup_session_id,t.task_id,l.container_id
FROM links l LEFT JOIN ref.container c USING(container_id)
JOIN ref.takedown_task t ON t.stage_id=l.stage_id AND t.phase=CASE WHEN c.container_type_id=2 THEN 'CORDS' ELSE 'PANELS' END;

CREATE INDEX IF NOT EXISTS takedown_event_display ON ops.takedown_check_event(setup_session_id,display_id,event_type);
CREATE OR REPLACE VIEW ops.takedown_pack_status AS
WITH units AS (
 SELECT DISTINCT setup_session_id,container_id FROM ops.takedown_required WHERE container_id IS NOT NULL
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
 ELSE cardinality(e.ids)>0 AND k.seen @> e.ids AND e.ids @> k.seen
  AND NOT EXISTS(SELECT FROM ops.takedown_check other
   WHERE other.setup_session_id=u.setup_session_id AND other.container_id<>u.container_id AND other.seen && e.ids)
  -- A physical removal on another unit invalidates earlier verification of that item.
  AND NOT EXISTS(SELECT FROM ops.takedown_check_event removal
   WHERE removal.setup_session_id=u.setup_session_id AND removal.event_type='REMOVE' AND removal.display_id=ANY(e.ids)
   AND NOT EXISTS(SELECT FROM ops.takedown_check_event scan WHERE scan.setup_session_id=u.setup_session_id
      AND scan.container_id=u.container_id AND scan.display_id=removal.display_id AND scan.event_type IN ('SCAN','DUPLICATE')
      AND scan.occurred_at>removal.occurred_at))
  END,false) AS accurate
FROM units u JOIN ref.container c USING(container_id)
LEFT JOIN expected e USING(container_id) LEFT JOIN ops.takedown_check k USING(setup_session_id,container_id);

REVOKE ALL ON ops.takedown_staff,ops.takedown_report,ops.takedown_check,ops.takedown_check_event FROM PUBLIC;
GRANT SELECT ON ops.takedown_staff,ops.takedown_report,ops.takedown_check_event,ops.takedown_required,ops.takedown_pack_status TO fieldwiring_app;

CREATE OR REPLACE FUNCTION ops.takedown_field(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $field$
DECLARE
 sid bigint; a record; t ref.takedown_task%ROWTYPE; p ops.takedown_plan%ROWTYPE;
 op text:=p_data->>'action'; pct integer; prior integer;
 cid integer:=(p_data->>'container_id')::integer; did integer:=(p_data->>'display_id')::integer;
 note text:=nullif(btrim(p_data->>'notes'),''); k ops.takedown_check%ROWTYPE; pack record;
BEGIN
 SELECT * INTO STRICT a FROM ref.setup_execution_actor(p_email,NULL::bigint);
 PERFORM set_config('app.directus_user_uuid',a.directus_user_id::text,true);
 SELECT setup_session_id INTO STRICT sid FROM ops.setup_session WHERE season_year=p_year
 AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION') FOR SHARE;
 SELECT * INTO STRICT t FROM ref.takedown_task WHERE task_id=(p_data->>'task_id')::bigint;
 SELECT * INTO STRICT p FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=t.task_id AND scheduled FOR UPDATE;
 IF p.revision IS DISTINCT FROM (p_data->>'plan_revision')::integer THEN
  RAISE EXCEPTION 'Assignment changed. Refresh before recording.' USING ERRCODE='23505';
 END IF;
 IF op='STAFF' THEN
  IF NOT coalesce(a.can_manage_setup,false) OR t.staffing_class='TECHNICIAN' THEN RAISE EXCEPTION 'Manager and volunteer crew required' USING ERRCODE='42501'; END IF;
  INSERT INTO ops.takedown_staff AS s(setup_session_id,work_date,shift,captain_key,headcount,revision,changed_by)
  VALUES(sid,p.work_date,p.shift,coalesce(p.captain_person_id,0),(p_data->>'headcount')::integer,1,a.person_id)
  ON CONFLICT(setup_session_id,work_date,shift,captain_key) DO UPDATE SET headcount=excluded.headcount,
   revision=s.revision+1,changed_by=a.person_id,changed_at=now() WHERE s.revision=(p_data->>'staff_revision')::integer;
  IF NOT FOUND THEN RAISE EXCEPTION 'Staffing changed. Refresh first.' USING ERRCODE='23505'; END IF;
  RETURN;
 END IF;
 IF op='REPORT' THEN
  pct:=(p_data->>'percent_done')::integer;
  SELECT coalesce(max(percent_done),0) INTO prior FROM ops.takedown_report WHERE setup_session_id=sid AND task_id=t.task_id;
  IF prior=100 OR pct IS NULL OR pct NOT BETWEEN 1 AND 100 OR pct<prior OR
    (p_data->>'actual_date')::date IS NULL OR extract(year FROM (p_data->>'actual_date')::date) NOT IN (p_year,p_year+1)
    OR length(note)>2000 THEN RAISE EXCEPTION 'Check work date and cumulative progress. Reports cannot reduce completed work.' USING ERRCODE='22023'; END IF;
  INSERT INTO ops.takedown_report(setup_session_id,task_id,plan_revision,work_date,shift,captain_person_id,actual_date,
   actual_crew,minutes,percent_done,notes,reporter,reporter_name)
  VALUES(sid,t.task_id,p.revision,p.work_date,p.shift,p.captain_person_id,(p_data->>'actual_date')::date,
    (p_data->>'actual_crew')::integer,(p_data->>'minutes')::integer,pct,coalesce(note,''),a.person_id,a.display_name);
  UPDATE ops.takedown_plan SET revision=revision+1 WHERE setup_session_id=sid AND task_id=t.task_id;
  RETURN;
 END IF;
 IF cid IS NULL OR NOT EXISTS(SELECT FROM ops.takedown_required r WHERE r.setup_session_id=sid AND r.task_id=t.task_id AND r.container_id=cid)
 THEN RAISE EXCEPTION 'Unit does not belong to this assignment' USING ERRCODE='22023'; END IF;
 IF op IN ('KIT','READY','RESOLVE','REOPEN') AND NOT (coalesce(a.can_manage_setup,false) OR EXISTS(
   SELECT FROM ref.setup_captain_person_list() c WHERE c.person_id=a.person_id AND c.person_id=p.captain_person_id))
 THEN RAISE EXCEPTION 'Assigned Captain or Manager required' USING ERRCODE='42501'; END IF;
 IF op='BEGIN_CHECK' THEN
  INSERT INTO ops.takedown_check(setup_session_id,container_id) VALUES(sid,cid) ON CONFLICT DO NOTHING;
 END IF;
 SELECT * INTO STRICT k FROM ops.takedown_check WHERE setup_session_id=sid AND container_id=cid FOR UPDATE;
 IF k.revision IS DISTINCT FROM (p_data->>'check_revision')::integer THEN
  RAISE EXCEPTION 'Packing check changed. Refresh before continuing.' USING ERRCODE='23505';
 END IF;
 SELECT * INTO STRICT pack FROM ops.takedown_pack_status WHERE setup_session_id=sid AND container_id=cid;
 IF op='REOPEN' AND k.state IN ('CHECKED','READY') AND note IS NOT NULL THEN
  k.state:='OPEN'; k.seen:='{}'; k.kit_confirmed:=false; k.pickup_spot:=NULL; k.checker:=NULL;
 ELSIF op='READY' AND k.state='CHECKED' AND pack.accurate AND note IS NOT NULL THEN
  k.state:='READY'; k.pickup_spot:=note;
 ELSIF k.state='OPEN' THEN
  IF op='BEGIN_CHECK' AND k.revision=0 THEN NULL;
  ELSIF op='KIT' AND pack.kit THEN k.kit_confirmed:=true;
  ELSIF op='SCAN' AND NOT pack.kit AND did>0 THEN
   IF did=ANY(pack.expected_ids) AND EXISTS(SELECT FROM ops.takedown_check other
     WHERE other.setup_session_id=sid AND other.container_id<>cid AND did=ANY(other.seen)) THEN
    RAISE EXCEPTION 'Remove this Display from the wrong Container before rescanning.' USING ERRCODE='22023';
   END IF;
   IF did=ANY(k.seen) THEN op:='DUPLICATE'; ELSE k.seen:=array_append(k.seen,did); END IF;
  ELSIF op='REMOVE' AND did=ANY(k.seen) AND note IS NOT NULL THEN k.seen:=array_remove(k.seen,did);
  ELSIF op='ISSUE' AND k.issue IS NULL AND note IS NOT NULL THEN k.issue:=note;
  ELSIF op='RESOLVE' AND k.issue IS NOT NULL AND note IS NOT NULL THEN k.issue:=NULL;
  ELSIF op='END_CHECK' AND pack.accurate THEN k.state:='CHECKED'; k.checker:=a.person_id;
  ELSE RAISE EXCEPTION 'Reconcile missing or unexpected items and exceptions before ending the check.' USING ERRCODE='22023'; END IF;
 ELSE RAISE EXCEPTION 'Check the current packing status, notes and pickup spot.' USING ERRCODE='22023'; END IF;
 UPDATE ops.takedown_check SET state=k.state,seen=k.seen,kit_confirmed=k.kit_confirmed,issue=k.issue,
  pickup_spot=k.pickup_spot,checker=k.checker,revision=revision+1 WHERE setup_session_id=sid AND container_id=cid;
 INSERT INTO ops.takedown_check_event VALUES(sid,cid,k.revision+1,t.task_id,op,did,note,a.person_id,a.display_name,clock_timestamp());
END $field$;
REVOKE ALL ON FUNCTION ops.takedown_field(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.takedown_field(text,integer,jsonb) TO fieldwiring_app;

CREATE OR REPLACE FUNCTION ops.plan_takedown(p_email text,p_year integer,p_data jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ops,ref AS $fn$
DECLARE
    actor uuid;
    sid bigint;
    action text := p_data->>'action';
    v_stage integer := (p_data->>'stage_id')::integer;
    t ref.takedown_task%ROWTYPE;
    plan ops.takedown_plan%ROWTYPE;
    workday date;
    delivery date;
    captain integer;
    ordered_ids bigint[];
    locked_ids bigint[];
BEGIN
    SELECT a.directus_user_id INTO actor FROM ref.setup_management_actor(p_email,false) a;
    IF actor IS NULL THEN RAISE EXCEPTION 'Manager required' USING ERRCODE='42501'; END IF;
    PERFORM set_config('app.directus_user_uuid',actor::text,true);
    SELECT setup_session_id INTO STRICT sid FROM ops.setup_session
      WHERE season_year=p_year AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
      FOR SHARE;
    IF action='REORDER' THEN
        -- Lock the complete crew in a stable order. Reject stale, duplicated,
        -- partial or mixed-crew requests before changing any row.
        SELECT * INTO STRICT plan FROM ops.takedown_plan
        WHERE setup_session_id=sid AND scheduled AND task_id=(p_data->>'task_id')::bigint;
        SELECT array_agg(x.task_id ORDER BY x.task_id) INTO locked_ids FROM (
            SELECT p.task_id FROM ops.takedown_plan p
            WHERE p.setup_session_id=sid AND p.scheduled AND p.work_date=plan.work_date
              AND p.shift=plan.shift AND p.captain_person_id IS NOT DISTINCT FROM plan.captain_person_id
              AND p.task_snapshot->>'staffing_class'=plan.task_snapshot->>'staffing_class'
            ORDER BY p.task_id FOR UPDATE
        ) x;
        SELECT array_agg(p.task_id ORDER BY j.pos) INTO ordered_ids
        FROM jsonb_array_elements(p_data->'rows') WITH ORDINALITY j(item,pos)
        JOIN ops.takedown_plan p ON p.setup_session_id=sid AND p.task_id=(j.item->>'id')::bigint
         AND p.revision=(j.item->>'revision')::integer;
        IF locked_ids IS NULL OR NOT (plan.task_id=ANY(locked_ids))
           OR cardinality(locked_ids) IS DISTINCT FROM jsonb_array_length(p_data->'rows')
           OR locked_ids IS DISTINCT FROM ARRAY(SELECT v FROM unnest(ordered_ids) v ORDER BY v)
        THEN RAISE EXCEPTION 'Crew or order changed. Refresh first.' USING ERRCODE='23505'; END IF;
        UPDATE ops.takedown_plan p SET shift_position=array_position(ordered_ids,p.task_id),
          revision=p.revision+1 WHERE p.setup_session_id=sid AND p.task_id=ANY(ordered_ids);
        RETURN;
    END IF;
    -- A single Manager action covers even Stages without scheduled Setup work.
    -- The phase is immutable so edits cannot convert it into volunteer work.
    IF action='INITIALIZE' THEN
        -- Reuse the exact same templates and attribution as individual edits.
        PERFORM ops.plan_takedown(p_email,p_year,jsonb_build_object('action','NETWORK_ALL'));
        FOR v_stage IN SELECT DISTINCT st.stage_id FROM ref.setup_task st
            WHERE st.active_flag AND st.stage_id IS NOT NULL ORDER BY st.stage_id LOOP
            PERFORM ops.plan_takedown(p_email,p_year,jsonb_build_object('action','PAIR','stage_id',v_stage));
        END LOOP;
        RETURN;
    END IF;
    IF action IN ('OVERRIDE','CANCEL_OVERRIDE') THEN
        IF action='CANCEL_OVERRIDE' THEN
            UPDATE ops.takedown_override SET active=false,revision=revision+1
            WHERE setup_session_id=sid AND container_id=(p_data->>'container_id')::integer
                AND revision=(p_data->>'revision')::integer AND active;
        ELSE
            workday := nullif(p_data->>'needed_date','')::date;
            delivery := (p_data->>'delivery_date')::date;
            IF delivery IS NULL OR delivery>workday OR
                extract(year FROM delivery) NOT IN (p_year,p_year+1) OR
                extract(year FROM workday) NOT IN (p_year,p_year+1) OR
                extract(dow FROM delivery)=0 OR extract(dow FROM workday)=0 OR
                nullif(btrim(p_data->>'reason'),'') IS NULL THEN
                RAISE EXCEPTION 'Check the reason, Pick By and Sunday exclusion' USING ERRCODE='22023';
            END IF;
            INSERT INTO ops.takedown_override AS dest
                (setup_session_id,container_id,stage_id,delivery_date,needed_date,reason)
            SELECT sid,(p_data->>'container_id')::integer,v_stage,delivery,workday,btrim(p_data->>'reason')
            WHERE (p_data->>'revision')::integer=0 OR EXISTS (
                SELECT FROM ops.takedown_override o WHERE o.setup_session_id=sid
                AND o.container_id=(p_data->>'container_id')::integer)
            ON CONFLICT(setup_session_id,container_id) DO UPDATE SET
                stage_id=excluded.stage_id,delivery_date=excluded.delivery_date,needed_date=excluded.needed_date,
                reason=excluded.reason,active=true,revision=dest.revision+1
            WHERE dest.revision=(p_data->>'revision')::integer;
        END IF;
        IF NOT FOUND THEN RAISE EXCEPTION 'Override changed. Refresh before editing.' USING ERRCODE='23505'; END IF;
        RETURN;
    END IF;
    IF action='NETWORK_ALL' THEN
        INSERT INTO ref.takedown_task(stage_id,phase,task_name,instructions,crew)
          SELECT stage_id,'NETWORK','Remove network cables',
                 'Network specialist only. Confirm release before disconnecting. Protect RJ45 connectors during removal and storage.',1
          FROM ref.stage ORDER BY stage_id
          ON CONFLICT (stage_id,phase) WHERE phase <> 'OTHER' DO NOTHING;
        RETURN;
    END IF;
    IF v_stage IS NULL OR NOT EXISTS (SELECT FROM ref.stage WHERE stage_id=v_stage) THEN
        RAISE EXCEPTION 'Select a Stage' USING ERRCODE='22023';
    END IF;
    -- Serialize Stage edits to protect simultaneous catalog initialization.
    PERFORM pg_advisory_xact_lock(423,v_stage);
    IF action='CONTROLLERS' THEN
        INSERT INTO ref.takedown_task(stage_id,phase,task_name,instructions)
        VALUES(v_stage,'CONTROLLERS','Remove controllers',
          'Controller technician only. Confirm release before removal. Keep controller identification intact.')
        ON CONFLICT (stage_id,phase) WHERE phase <> 'OTHER' DO NOTHING;
        RETURN;
    ELSIF action='PAIR' THEN
        INSERT INTO ref.takedown_task(stage_id,phase,task_name,instructions) VALUES
          (v_stage,'CORDS','Collect cords','Return power cords to the original Stage kits. Leave network cables, RJ45 connectors and controllers for technicians. Leave the volunteer trailer power cord in place until Takedown is complete.'),
          (v_stage,'PANELS','Take down and pack panels','Match each Display to its assigned Container and verify packing.')
        ON CONFLICT (stage_id,phase) WHERE phase <> 'OTHER' DO NOTHING;
        RETURN;
    ELSIF action='CREATE' THEN
        INSERT INTO ref.takedown_task(stage_id,phase,task_name,instructions,equipment,crew,minutes)
        VALUES(v_stage,'OTHER',btrim(p_data->>'task_name'),coalesce(p_data->>'instructions',''),
          coalesce(p_data->>'equipment',''),(p_data->>'crew')::integer,(p_data->>'minutes')::integer);
        RETURN;
    END IF;
    SELECT * INTO STRICT t FROM ref.takedown_task
      WHERE task_id=(p_data->>'task_id')::bigint AND stage_id=v_stage FOR UPDATE;
    IF t.revision IS DISTINCT FROM (p_data->>'revision')::integer THEN
        RAISE EXCEPTION 'Catalog changed. Refresh before editing.' USING ERRCODE='23505';
    END IF;
    IF t.staffing_class='TECHNICIAN' AND action='SCHEDULE' AND p_data->>'captain_person_id' IS NOT NULL THEN
        RAISE EXCEPTION 'Technician work cannot be assigned to a volunteer crew' USING ERRCODE='22023';
    END IF;
    IF action='EDIT' THEN
        UPDATE ref.takedown_task SET task_name=btrim(p_data->>'task_name'),
          instructions=coalesce(p_data->>'instructions',''),equipment=coalesce(p_data->>'equipment',''),
          crew=(p_data->>'crew')::integer,minutes=(p_data->>'minutes')::integer,
          active=(p_data->>'active')::boolean,revision=revision+1 WHERE task_id=t.task_id;
        RETURN;
    END IF;
    SELECT * INTO plan FROM ops.takedown_plan WHERE setup_session_id=sid AND task_id=t.task_id FOR UPDATE;
    IF coalesce(plan.revision,0) IS DISTINCT FROM (p_data->>'plan_revision')::integer THEN
        RAISE EXCEPTION 'Schedule changed. Refresh before editing.' USING ERRCODE='23505';
    END IF;
    IF EXISTS(SELECT FROM ops.takedown_report r WHERE r.setup_session_id=sid AND r.task_id=t.task_id
        AND (action='UNSCHEDULE' OR r.percent_done=100)) THEN
        RAISE EXCEPTION 'Reported work is protected. Reschedule only incomplete work.' USING ERRCODE='22023';
    END IF;
    IF action='UNSCHEDULE' THEN
        UPDATE ops.takedown_plan SET scheduled=false,revision=revision+1
        WHERE setup_session_id=sid AND task_id=t.task_id;
    ELSIF action='SCHEDULE' AND t.active THEN
        workday := (p_data->>'work_date')::date;
        delivery := coalesce((p_data->>'delivery_date')::date,workday);
        captain := (p_data->>'captain_person_id')::integer;
        IF captain IS NOT NULL
           AND NOT (coalesce(plan.scheduled,false) AND plan.captain_person_id IS NOT DISTINCT FROM captain)
           AND NOT EXISTS(SELECT FROM ref.schedule_captain_ids() WHERE person_id=captain) THEN
            RAISE EXCEPTION 'Select a current Captain' USING ERRCODE='22023';
        END IF;
        IF workday IS NULL OR extract(year FROM workday) NOT IN (p_year,p_year+1)
           OR extract(year FROM delivery) NOT IN (p_year,p_year+1)
           OR delivery>workday OR extract(dow FROM workday)=0 OR extract(dow FROM delivery)=0 THEN
            RAISE EXCEPTION 'Check the season, Sunday exclusion and delivery date' USING ERRCODE='22023';
        END IF;
        INSERT INTO ops.takedown_plan AS dest(setup_session_id,task_id,work_date,shift,
            delivery_date,captain_person_id,task_snapshot)
        VALUES(sid,t.task_id,workday,p_data->>'shift',delivery,captain,
          jsonb_build_object('task_name',t.task_name,'instructions',t.instructions,'equipment',t.equipment,
                             'crew',t.crew,'minutes',t.minutes,'revision',t.revision,
                             'staffing_class',t.staffing_class,'phase',t.phase,
                             'specialist',CASE WHEN t.staffing_class='TECHNICIAN' THEN
                                CASE WHEN t.phase='NETWORK' AND p_year=2026 THEN 'Rich' ELSE 'Unassigned' END END))
        ON CONFLICT (setup_session_id,task_id) DO UPDATE SET work_date=excluded.work_date,
          shift=excluded.shift,delivery_date=excluded.delivery_date,captain_person_id=excluded.captain_person_id,
          shift_position=CASE WHEN dest.scheduled AND dest.work_date=excluded.work_date AND dest.shift=excluded.shift
            AND dest.captain_person_id IS NOT DISTINCT FROM excluded.captain_person_id THEN dest.shift_position END,
          task_snapshot=excluded.task_snapshot,scheduled=true,revision=dest.revision+1
        RETURNING * INTO plan;
        -- Use the same manager guard and optimistic lock as inline staffing.
        -- A conflicting crew edit rolls back this assignment as well.
        IF p_data->>'headcount' IS NOT NULL THEN
            PERFORM ops.takedown_field(p_email,p_year,jsonb_build_object(
                'action','STAFF','task_id',t.task_id,'plan_revision',plan.revision,
                'headcount',p_data->>'headcount','staff_revision',p_data->>'staff_revision'));
        END IF;
    ELSE RAISE EXCEPTION 'Unsupported action or inactive task' USING ERRCODE='22023';
    END IF;
    -- Cords first is a display preference. Neither assignment constrains the other.
END $fn$;
REVOKE ALL ON FUNCTION ops.plan_takedown(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.plan_takedown(text,integer,jsonb) TO fieldwiring_app;
GRANT SELECT ON ref.takedown_task,ops.takedown_plan TO fieldwiring_app;
COMMIT;
