-- GAL 2027-01-02 | A badge identifies a person. It never grants permissions.
BEGIN;
CREATE TABLE ref.crew_badge (
    badge_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    person_id integer NOT NULL REFERENCES ref.person(person_id),
    linked_user uuid NOT NULL,
    pin_hash text NOT NULL, failures integer NOT NULL DEFAULT 0, attempted timestamptz,
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    issued_by integer NOT NULL REFERENCES ref.person(person_id),
    revoked_at timestamptz,
    revoked_by integer REFERENCES ref.person(person_id),
    CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX crew_badge_one_current ON ref.crew_badge(person_id) WHERE revoked_at IS NULL;
REVOKE ALL ON ref.crew_badge FROM PUBLIC, people_app, fieldwiring_app;

-- Include unresolved candidates for review. An email match cannot substitute
-- for a verified person link. Never issue to a device or service account.
CREATE FUNCTION ref.crew_badge_roster(p_manager text)
RETURNS TABLE(person_id integer, person_name text, crew boolean, candidate boolean,
              reason text, badge_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ref AS $$
BEGIN
    PERFORM 1 FROM ref.people_browser_capabilities(p_manager) c WHERE c.can_manage_people;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
    RETURN QUERY
    WITH roster AS (
        SELECT p.person_id AS pid, concat_ws(' ',p.first_name,p.last_name) AS label,
               p.active_flag, p.directus_user_id, u.id AS uid, u.status,
               coalesce(c.role_name='Production Crew' OR 'Production Crew'=ANY(c.policy_names),false) AS is_crew,
               coalesce(r.active_flag,false) AS is_candidate,
               c.can_move_setup_assets AS can_move, b.badge_id AS current_id, b.linked_user,
               lower(p.email) AS addr
        FROM ref.person p
        LEFT JOIN ref.person_setup_role r ON r.person_id=p.person_id AND r.setup_role='CAPTAIN_CANDIDATE'
        LEFT JOIN public.directus_users u ON u.id=p.directus_user_id AND lower(u.email)=lower(p.email)
        LEFT JOIN LATERAL ref.setup_browser_capabilities(p.email) c ON true
        LEFT JOIN ref.crew_badge b ON b.person_id=p.person_id AND b.revoked_at IS NULL
    )
    SELECT x.pid,x.label,x.is_crew,x.is_candidate,
        CASE WHEN x.active_flag IS NOT TRUE THEN 'Inactive person'
             WHEN x.addr LIKE 'tablet-%' OR x.addr IN ('production-1@sheboyganlights.org','printservice@sheboyganlights.org') THEN 'Device or service account'
             WHEN x.uid IS NULL OR x.status IS DISTINCT FROM 'active' THEN 'Check Directus link and account'
             WHEN (SELECT count(*) FROM ref.person pp WHERE lower(pp.email)=x.addr) <> 1
               OR (SELECT count(*) FROM public.directus_users du WHERE lower(du.email)=x.addr) <> 1 THEN 'Ambiguous identity'
             WHEN NOT (x.is_crew OR x.is_candidate) OR x.can_move IS NOT TRUE THEN 'Setup movement access required'
             WHEN x.linked_user IS NOT NULL AND x.linked_user<>x.uid THEN 'Revoke previous badge first'
        END, x.current_id
    FROM roster x WHERE x.is_crew OR x.is_candidate OR x.current_id IS NOT NULL
    ORDER BY x.label,x.pid;
END $$;

-- Lock the person and compare the printed ID so a stale tab cannot revoke
-- a replacement. Printing the same badge never changes the active ID.
CREATE FUNCTION ref.manage_crew_badge(p_manager text,p_person integer,p_action text,p_expected uuid,p_pin_hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ref AS $$
DECLARE actor integer; linked uuid; current_id uuid; blocked text;
BEGIN
    SELECT a.person_id INTO STRICT actor FROM ref.people_management_actor(p_manager) a;
    IF actor IS NULL THEN RAISE insufficient_privilege; END IF;
    SELECT p.directus_user_id INTO linked FROM ref.person p WHERE p.person_id=p_person FOR UPDATE;
    SELECT r.badge_id,r.reason INTO current_id,blocked FROM ref.crew_badge_roster(p_manager) r WHERE r.person_id=p_person;
    IF NOT FOUND OR current_id IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Reload badge roster'; END IF;
    IF p_action='revoke' AND current_id IS NOT NULL THEN
        UPDATE ref.crew_badge SET revoked_by=actor,revoked_at=clock_timestamp() WHERE badge_id=current_id;
        RETURN NULL;
    ELSIF p_action='issue' AND current_id IS NULL AND blocked IS NULL THEN
        INSERT INTO ref.crew_badge(person_id,linked_user,issued_by,pin_hash) VALUES(p_person,linked,actor,p_pin_hash)
        RETURNING badge_id INTO current_id;
        RETURN current_id;
    END IF;
    RAISE EXCEPTION 'Badge action unavailable';
END $$;
REVOKE ALL ON FUNCTION ref.crew_badge_roster(text),ref.manage_crew_badge(text,integer,text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ref.crew_badge_roster(text),ref.manage_crew_badge(text,integer,text,uuid,text) TO people_app;
-- GAL 2027-01-02 | Only these six Cloudflare identities can initiate a shift.
-- Tablet-06 is assigned to Rich and uses the same handoff.
CREATE TABLE ref.crew_tablet (
    device text PRIMARY KEY, tries integer NOT NULL DEFAULT 0, attempt_start timestamptz,
    shift_hash text, badge uuid REFERENCES ref.crew_badge(badge_id), expires timestamptz
);
INSERT INTO ref.crew_tablet(device)
SELECT 'tablet-0'||n||'@sheboyganlights.org' FROM generate_series(1,6) n;
CREATE TABLE ref.crew_shift_event (
    event_at timestamptz NOT NULL DEFAULT clock_timestamp(), device text NOT NULL,
    badge uuid NOT NULL REFERENCES ref.crew_badge(badge_id), action text NOT NULL
);
REVOKE ALL ON ref.crew_tablet,ref.crew_shift_event FROM PUBLIC,people_app,fieldwiring_app;

-- A tablet must still present its own session and an active linked human
-- on every request. No role is ever copied onto the device account.
CREATE FUNCTION ref.current_crew_member(p_badge uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ref AS $$
    SELECT lower(p.email) FROM ref.crew_badge b
    JOIN ref.person p ON p.person_id=b.person_id AND p.directus_user_id=b.linked_user
    JOIN public.directus_users u ON u.id=b.linked_user AND lower(u.email)=lower(p.email)
    JOIN LATERAL ref.setup_browser_capabilities(p.email) c ON c.can_move_setup_assets
    WHERE b.badge_id=p_badge AND b.revoked_at IS NULL AND u.status='active' AND p.active_flag
      AND lower(p.email) NOT LIKE 'tablet-%'
      AND lower(p.email) NOT IN ('production-1@sheboyganlights.org','printservice@sheboyganlights.org')
      AND (SELECT count(*) FROM ref.person pp WHERE lower(pp.email)=lower(p.email))=1
      AND (SELECT count(*) FROM public.directus_users du WHERE lower(du.email)=lower(p.email))=1
      AND (c.role_name='Production Crew' OR 'Production Crew'=ANY(c.policy_names)
        OR EXISTS(SELECT FROM ref.person_setup_role r WHERE r.person_id=p.person_id
                  AND r.setup_role='CAPTAIN_CANDIDATE' AND r.active_flag))
$$;
CREATE FUNCTION ref.crew_shift_identity(p_device text,p_hash text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,ref AS $$
    SELECT ref.current_crew_member(t.badge) FROM ref.crew_tablet t
    WHERE t.device=p_device AND t.shift_hash=p_hash AND t.expires>now()
$$;

-- Serialize attempts per device and badge. Commit failed attempts too.
CREATE FUNCTION ref.crew_attempt(p_device text,p_badge uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ref AS $$
DECLARE result text;
BEGIN
    UPDATE ref.crew_tablet SET
      tries=CASE WHEN attempt_start>now()-interval '15 minutes' THEN tries+1 ELSE 1 END,
      attempt_start=CASE WHEN attempt_start>now()-interval '15 minutes' THEN attempt_start ELSE now() END
      WHERE device=p_device AND (tries<10 OR attempt_start<=now()-interval '15 minutes');
    IF NOT FOUND THEN RETURN NULL; END IF;
    UPDATE ref.crew_badge SET
      failures=CASE WHEN attempted>now()-interval '15 minutes' THEN failures+1 ELSE 1 END,
      attempted=CASE WHEN attempted>now()-interval '15 minutes' THEN attempted ELSE now() END
      WHERE badge_id=p_badge AND revoked_at IS NULL AND (failures<5 OR attempted<=now()-interval '15 minutes')
      RETURNING pin_hash INTO result;
    RETURN result;
END $$;

CREATE FUNCTION ref.change_crew_shift(p_device text,p_badge uuid,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,ref AS $$
DECLARE old_badge uuid;
BEGIN
    SELECT badge INTO old_badge FROM ref.crew_tablet
      WHERE device=p_device AND (p_badge IS NOT NULL OR shift_hash=p_hash) FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF p_badge IS NOT NULL AND (ref.current_crew_member(p_badge) IS NULL OR length(p_hash)<>64) THEN RETURN false; END IF;
    IF old_badge IS NOT NULL THEN
        INSERT INTO ref.crew_shift_event(device,badge,action) VALUES(p_device,old_badge,'end');
    END IF;
    IF p_badge IS NULL THEN
        UPDATE ref.crew_tablet SET badge=NULL,shift_hash=NULL,expires=NULL WHERE device=p_device;
    ELSE
        UPDATE ref.crew_badge SET failures=0,attempted=NULL WHERE badge_id=p_badge;
        UPDATE ref.crew_tablet SET badge=p_badge,shift_hash=p_hash,expires=now()+interval '12 hours',
            tries=0,attempt_start=NULL WHERE device=p_device;
        INSERT INTO ref.crew_shift_event(device,badge,action) VALUES(p_device,p_badge,'start');
    END IF;
    RETURN true;
END $$;
REVOKE ALL ON FUNCTION ref.current_crew_member(uuid),ref.crew_attempt(text,uuid),
    ref.change_crew_shift(text,uuid,text),ref.crew_shift_identity(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ref.crew_attempt(text,uuid),ref.change_crew_shift(text,uuid,text),
    ref.crew_shift_identity(text,text) TO fieldwiring_app;
COMMIT;
