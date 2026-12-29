-- #423: independent definitions and annual snapshots. No changes to Setup tasks or movements.
BEGIN;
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
BEGIN
    SELECT a.directus_user_id INTO actor FROM ref.setup_management_actor(p_email,false) a;
    IF actor IS NULL THEN RAISE EXCEPTION 'Manager required' USING ERRCODE='42501'; END IF;
    PERFORM set_config('app.directus_user_uuid',actor::text,true);
    SELECT setup_session_id INTO STRICT sid FROM ops.setup_session
      WHERE season_year=p_year AND session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
      FOR SHARE;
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
    -- Serialize the two tasks together so simultaneous edits cannot reverse their order.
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
          (v_stage,'PANELS','Take down and pack panels','After cords, match each Display to its assigned Container and verify packing.')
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
    IF action='UNSCHEDULE' THEN
        UPDATE ops.takedown_plan SET scheduled=false,revision=revision+1
        WHERE setup_session_id=sid AND task_id=t.task_id;
    ELSIF action='SCHEDULE' AND t.active THEN
        workday := (p_data->>'work_date')::date;
        delivery := coalesce((p_data->>'delivery_date')::date,workday);
        captain := (p_data->>'captain_person_id')::integer;
        IF captain IS NOT NULL AND NOT EXISTS(SELECT FROM ref.setup_captain_person_list() WHERE person_id=captain) THEN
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
          task_snapshot=excluded.task_snapshot,scheduled=true,revision=dest.revision+1;
    ELSE RAISE EXCEPTION 'Unsupported action or inactive task' USING ERRCODE='22023';
    END IF;
    -- Same shift is permitted, with cords listed first. A moved or removed prerequisite
    -- must not leave panels scheduled earlier than the cords.
    IF EXISTS (
        SELECT FROM ops.takedown_plan p JOIN ref.takedown_task pt USING(task_id)
        WHERE p.setup_session_id=sid AND p.scheduled AND pt.stage_id=v_stage AND pt.phase='PANELS'
        AND NOT EXISTS (
            SELECT FROM ops.takedown_plan c JOIN ref.takedown_task ct USING(task_id)
            WHERE c.setup_session_id=sid AND c.scheduled AND ct.stage_id=v_stage AND ct.phase='CORDS'
            AND (c.work_date,c.shift)<=(p.work_date,p.shift))) THEN
        RAISE EXCEPTION 'Schedule cords before panels. Move or unschedule panels first if needed.' USING ERRCODE='22023';
    END IF;
END $fn$;
REVOKE ALL ON FUNCTION ops.plan_takedown(text,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.plan_takedown(text,integer,jsonb) TO fieldwiring_app;
GRANT SELECT ON ref.takedown_task,ops.takedown_plan TO fieldwiring_app;
COMMIT;
