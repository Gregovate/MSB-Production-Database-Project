"""Repository for Setup #88 explicit physical movement capture."""
from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Iterator
from uuid import UUID

import psycopg2
from psycopg2.extras import RealDictCursor, Json


# A bounded movement-only exception for a physically present unit with no
# earlier packing observations. It is not permission to release packing.
MISSED_RECEIPT = "Packing release not recorded; physical receipt confirmed"


class SetupMovementRepositoryError(RuntimeError):
    pass


class SetupMovementConflictError(RuntimeError):
    pass


class SetupMovementRepository:
    def __init__(self, dsn: str):
        self.dsn = (dsn or "").strip()
        if not self.dsn:
            raise SetupMovementRepositoryError("Setup PostgreSQL DSN is required")

    @contextmanager
    def connect(self) -> Iterator[Any]:
        conn = psycopg2.connect(self.dsn)
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def write_connect(self) -> Iterator[Any]:
        conn = psycopg2.connect(self.dsn)
        try:
            conn.set_session(readonly=False, autocommit=False)
            yield conn
        finally:
            conn.close()

    @staticmethod
    def _one(cur: Any, message: str) -> dict[str, Any]:
        row = cur.fetchone()
        if row is None:
            raise SetupMovementRepositoryError(message)
        return dict(row)

    def scan_pick(self, email, year, cid, stage=None, event=None, device=None, *, verify=False, method="HID_SCAN"):
        """Never queue a permission-sensitive addition. Commit only a verified pick."""
        connect = self.write_connect if event else self.connect
        with connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT ops.takedown_workshop_pick(%s,%s,%s,%s,%s::uuid,%s,%s,%s)",
                        (email,year,cid,stage,str(event) if event else None,device,verify,method))
            result = cur.fetchone()[0]
            if event:
                if (not result or result.get("asset_id") != cid or result.get("asset_type") != "CONTAINER"
                        or result.get("movement_action") != "PICKED" or not result.get("setup_movement_event_id")):
                    raise SetupMovementConflictError("Workshop pick not confirmed. Refresh and scan again.")
                conn.commit()
            return result

    def record_event(
        self,
        *,
        email: str,
        season_year: int,
        client_event_id: UUID,
        asset_type: str,
        asset_id: int,
        movement_action: str,
        occurred_at: str,
        device_id: str | None,
        captured_operator_email: str,
        capture_method: str,
        offline_captured: bool,
        gps_latitude: float | None,
        gps_longitude: float | None,
        gps_accuracy_m: float | None,
        destination_stage_id: int | None,
        destination_location_note: str | None,
        notes: str | None,
        unloaded_display_ids: list[int] | None,
        gps_fix_at: str | None,
        gps_fix_age_ms: int | None,
        gps_quality: str,
        gps_quality_note: str | None,
        reconciliation: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            command = ("ops.record_setup_controller_location" if asset_type == "CONTROLLER"
                       else "ops.record_setup_container_reconciliation" if reconciliation
                       else "ops.record_setup_movement_event")
            extra_placeholder = ",%s::jsonb" if reconciliation else ""
            cur.execute(
                f"""
                SELECT *
                FROM {command}(
                    %s,%s,%s::uuid,%s,%s,%s,%s::timestamptz,
                    %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,
                    %s,%s,%s,%s,%s{extra_placeholder}
                )
                """,
                (
                    email,
                    season_year,
                    str(client_event_id),
                    asset_type,
                    asset_id,
                    movement_action,
                    occurred_at,
                    device_id,
                    captured_operator_email,
                    capture_method,
                    offline_captured,
                    gps_latitude,
                    gps_longitude,
                    gps_accuracy_m,
                    destination_stage_id,
                    destination_location_note,
                    notes,
                    unloaded_display_ids or [],
                    gps_fix_at,
                    gps_fix_age_ms,
                    gps_quality,
                    gps_quality_note,
                ) + ((Json(reconciliation),) if reconciliation else ()),
            )
            result = self._one(cur, "Setup movement command returned no result")
            conn.commit()
            return result

    def expected_contents(self, container_id: int) -> dict[str, Any] | None:
        """Read the same active display assignments as packing, even before scheduling."""
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT c.container_id, c.description, c.container_type_id=2 AS kit,
                       coalesce((SELECT jsonb_agg(jsonb_build_object(
                            'id',d.display_id,'name',d.display_name) ORDER BY d.display_id)
                        FROM ref.display d JOIN ref.display_status st USING(display_status_id)
                        WHERE d.container_id=c.container_id AND upper(st.display_status_name)='ACTIVE'),
                        '[]'::jsonb) AS expected
                FROM ref.container c WHERE c.container_id=%s
            """, (container_id,))
            row = cur.fetchone()
            return dict(row) if row else None

    @staticmethod
    def _packing_progress(cur, year, cid):
        """Read active checks only. An outbound empty has no packing warning."""
        cur.execute("""
            SELECT k.container_id,k.kit,k.state,k.expected,k.seen,k.holds,k.accurate,
                   k.issue IS NOT NULL AS blocked,location.recorded_stage_id,
                   coalesce((SELECT jsonb_agg(jsonb_build_object('stage_id',g.stage_id,'stage_name',g.stage_name,
                         'display_ids',g.display_ids) ORDER BY g.stage_name,g.stage_id)
                       FROM ops.takedown_pack_groups g WHERE g.container_id=k.container_id),'[]'::jsonb) AS pack_groups,
                   ARRAY(SELECT DISTINCT t.stage_id
                     FROM ops.takedown_required r JOIN ref.takedown_task t USING(task_id)
                     JOIN ops.takedown_plan p USING(setup_session_id,task_id)
                     WHERE r.setup_session_id=k.setup_session_id AND r.container_id=k.container_id
                       AND p.scheduled) AS scheduled_stages,
                   ARRAY(SELECT jsonb_build_object('id',d.display_id,'stage_id',d.stage_id,
                                                   'stage_name',d.stage_name)
                     FROM ops.takedown_display_stages d
                     WHERE d.setup_session_id=k.setup_session_id
                       AND d.display_id=ANY(k.expected_ids)) AS assignments
            FROM ops.takedown_pack_status k JOIN ops.setup_session s USING(setup_session_id)
            LEFT JOIN ops.takedown_recorded_stage location
              ON location.setup_session_id=k.setup_session_id AND location.container_id=k.container_id
            WHERE s.season_year=%s AND k.container_id=%s AND k.revision>0
              AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
              AND NOT (k.state='READY' AND k.accurate AND k.pickup_spot IS NOT NULL)
              AND NOT EXISTS (
                SELECT FROM ops.setup_movement_event e
                WHERE e.setup_session_id=k.setup_session_id AND e.container_id=k.container_id
                  AND e.event_type='CONTAINER_MOVE'
                  AND split_part(e.notes,' | ',1)='TAKEDOWN'
                  AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
                  AND split_part(e.notes,' | ',3)=k.revision::text)
        """, (year, cid))
        row = cur.fetchone()
        if not row:
            return None
        progress = dict(row)
        assignments = {}
        for item in progress.pop("assignments"):
            assignments.setdefault(item["id"], []).append(item)
        for display in progress["expected"]:
            display["stages"] = assignments.get(display["id"], [])
        return progress

    def container_contents(
        self,
        *,
        season_year: int,
        container_id: int,
    ) -> dict[str, Any] | None:
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT
                    ss.setup_session_id,
                    c.container_id,
                    c.description AS label,
                    c.location_code AS home_location_code,
                    ct.container_type_name,
                    cs.movement_status,
                    cs.last_movement_at,
                    cs.current_stage_id,
                    cs.current_location_note,
                    cs.last_movement_event_id
                FROM ref.container AS c
                JOIN ref.container_type AS ct USING (container_type_id)
                LEFT JOIN ops.setup_session AS ss
                  ON ss.season_year = %s
                 AND ss.session_status NOT IN ('COMPLETE', 'HISTORICAL_VERIFICATION')
                LEFT JOIN ops.setup_container_state AS cs
                  ON cs.setup_session_id = ss.setup_session_id
                 AND cs.container_id = c.container_id
                WHERE c.container_id = %s
                """,
                (season_year, container_id),
            )
            container = cur.fetchone()
            if container is None:
                return None

            cur.execute(
                """
                WITH active_session AS (
                    SELECT setup_session_id
                    FROM ops.setup_session
                    WHERE season_year = %s
                      AND session_status NOT IN ('COMPLETE', 'HISTORICAL_VERIFICATION')
                    LIMIT 1
                ),
                display_stage AS (
                    SELECT
                        d.display_id,
                        d.display_name,
                        coalesce(ds.position_mode, 'WITH_CONTAINER') AS position_mode,
                        coalesce(
                            array_agg(DISTINCT ls.stage_id)
                                FILTER (WHERE ls.stage_id IS NOT NULL),
                            ARRAY[]::integer[]
                        ) AS stage_ids
                    FROM ref.display AS d
                    JOIN ref.display_status AS status
                      ON status.display_status_id = d.display_status_id
                    LEFT JOIN active_session AS ss ON true
                    LEFT JOIN ops.setup_display_state AS ds
                      ON ds.setup_session_id = ss.setup_session_id
                     AND ds.display_id = d.display_id
                    LEFT JOIN ref.lor_scene_display AS lsd
                      ON lsd.display_id = d.display_id
                    LEFT JOIN ref.lor_scene AS ls
                      ON ls.lor_scene_id = lsd.lor_scene_id
                    WHERE d.container_id = %s
                      AND upper(status.display_status_name) = 'ACTIVE'
                    GROUP BY
                        d.display_id,
                        d.display_name,
                        coalesce(ds.position_mode, 'WITH_CONTAINER')
                )
                SELECT
                    ds.display_id,
                    ds.display_name,
                    ds.position_mode,
                    ds.stage_ids,
                    s.stage_id,
                    s.stage_key,
                    s.stage_name
                FROM display_stage AS ds
                LEFT JOIN ref.stage AS s
                  ON cardinality(ds.stage_ids) = 1
                 AND s.stage_id = ds.stage_ids[1]
                ORDER BY ds.display_name, ds.display_id
                """,
                (season_year, container_id),
            )
            rows = [dict(row) for row in cur.fetchall()]

            packing = self._packing_progress(cur, season_year, container_id)

        groups: dict[str, dict[str, Any]] = {}
        detached_count = 0
        remaining_count = 0
        for row in rows:
            if str(row.get("position_mode") or "WITH_CONTAINER").upper() == "DETACHED":
                detached_count += 1
                continue
            remaining_count += 1
            stage_ids = list(row.get("stage_ids") or [])
            if len(stage_ids) == 1 and row.get("stage_id") is not None:
                key = f"STAGE:{int(row['stage_id'])}"
                group = groups.setdefault(
                    key,
                    {
                        "group_key": key,
                        "stage_id": int(row["stage_id"]),
                        "stage_key": row.get("stage_key"),
                        "stage_name": row.get("stage_name"),
                        "label": " — ".join(
                            value
                            for value in (
                                str(row.get("stage_key") or "").strip(),
                                str(row.get("stage_name") or "").strip(),
                            )
                            if value
                        ) or f"Stage {row['stage_id']}",
                        "bulk_selectable": True,
                        "displays": [],
                    },
                )
            else:
                key = "AMBIGUOUS" if len(stage_ids) > 1 else "UNASSIGNED"
                group = groups.setdefault(
                    key,
                    {
                        "group_key": key,
                        "stage_id": None,
                        "stage_key": None,
                        "stage_name": None,
                        "label": (
                            "Multiple Stage memberships — scan Display individually"
                            if key == "AMBIGUOUS"
                            else "No Stage grouping — scan Display individually"
                        ),
                        "bulk_selectable": False,
                        "displays": [],
                    },
                )
            group["displays"].append(
                {
                    "display_id": int(row["display_id"]),
                    "display_name": row.get("display_name"),
                }
            )

        ordered_groups = sorted(
            groups.values(),
            key=lambda group: (
                1 if not group["bulk_selectable"] else 0,
                str(group.get("stage_key") or ""),
                str(group.get("label") or ""),
            ),
        )
        for group in ordered_groups:
            group["display_count"] = len(group["displays"])
            group["display_ids"] = [
                int(display["display_id"]) for display in group["displays"]
            ]

        result = dict(container)
        if packing:
            result["packing"] = packing
        result["groups"] = ordered_groups
        result["displays"] = [dict(row) for row in rows if row["position_mode"] == "WITH_CONTAINER"]
        result["reconciliation_allowed"] = not (
            result.get("container_type_name") == "Standalone Display" or
            (result.get("container_type_name") in {"Display Pallet", "Display-Pallet"} and len(rows) == 1)
        )
        # Read event history so legacy NULL state (C095) is corrected without
        # changing immutable observations or treating Home metadata as field truth.
        result["prior_location"] = self.effective_container_location(
            season_year=season_year, container_id=container_id)

        result["active_display_count"] = len(rows)
        result["remaining_with_container_count"] = remaining_count
        result["detached_display_count"] = detached_count
        result["mixed_stage"] = (
            sum(1 for group in ordered_groups if group["bulk_selectable"]) > 1
        )
        return result

    def effective_container_location(self, *, season_year: int, container_id: int) -> dict[str, Any] | None:
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT e.*, named.destination_location_note AS named_context,
                       named.setup_movement_event_id AS named_context_event_id
                FROM ops.setup_movement_event e
                JOIN ops.setup_session ss USING (setup_session_id)
                LEFT JOIN LATERAL (
                    SELECT n.destination_location_note, n.setup_movement_event_id
                    FROM ops.setup_movement_event n
                    WHERE n.setup_session_id=e.setup_session_id AND n.container_id=e.container_id
                      AND (n.occurred_at,n.setup_movement_event_id)<=(e.occurred_at,e.setup_movement_event_id)
                      AND nullif(btrim(n.destination_location_note),'') IS NOT NULL
                      AND NOT EXISTS (SELECT 1 FROM ops.setup_movement_event r
                        WHERE r.setup_session_id=e.setup_session_id AND r.container_id=e.container_id
                          AND r.event_type='RETURNED' AND r.occurred_at>=n.occurred_at AND r.occurred_at<=e.occurred_at)
                    ORDER BY n.occurred_at DESC,n.setup_movement_event_id DESC LIMIT 1
                ) named ON true
                WHERE ss.season_year=%s AND e.container_id=%s
                  AND (e.event_type='RETURNED' OR e.gps_latitude IS NOT NULL OR e.destination_stage_id IS NOT NULL
                       OR nullif(btrim(e.destination_location_note),'') IS NOT NULL)
                ORDER BY e.occurred_at DESC,e.setup_movement_event_id DESC LIMIT 1
            """, (season_year, container_id))
            row=cur.fetchone()
            if row is None:
                return None
            result=dict(row)
            if result["event_type"] == "RETURNED":
                # The event's immutable note can be NULL; the canonical destination
                # is available from the current explicit RETURNED state only.
                result["named_context"] = None
            return result

    def controller_observations(self, setup_session_id: int) -> list[dict[str, Any]]:
        """Read latest dated controller observations for the existing park map."""
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT e.*,c.controller_id,
                       coalesce(nullif(concat_ws(' · ', names.display_names,
                         nullif(concat_ws(' / ', nullif(btrim(c.lor_network), ''),
                           CASE WHEN c.lor_uid_start IS NOT NULL THEN
                             upper(lpad(to_hex(c.lor_uid_start::integer),2,'0')) END), '')), ''),
                         'Controller') AS name,
                       s.stage_key,s.stage_name,
                       nullif(btrim(concat_ws(' ',p.first_name,p.last_name)), '') AS recorded_by_name
                FROM ref.controller c
                -- Assignment names identify the controller without multiplying
                -- its latest observation when it serves multiple displays.
                LEFT JOIN LATERAL (
                    SELECT string_agg(DISTINCT d.display_name, ', ' ORDER BY d.display_name) AS display_names
                    FROM ref.controller_display cd JOIN ref.display d USING(display_id)
                    WHERE cd.controller_id=c.controller_id
                ) names ON true
                LEFT JOIN LATERAL (
                    SELECT me.* FROM ops.setup_movement_event me
                    WHERE me.controller_id=c.controller_id AND me.setup_session_id=%s
                    ORDER BY me.occurred_at DESC,me.setup_movement_event_id DESC LIMIT 1
                ) e ON true
                LEFT JOIN ref.stage s ON s.stage_id=e.destination_stage_id
                LEFT JOIN ref.person p ON p.person_id=e.captured_operator_person_id
                ORDER BY c.controller_id
            """, (setup_session_id,))
            return [dict(row) for row in cur.fetchall()]

    def search_assets(
        self,
        *,
        query: str,
        limit: int = 30,
    ) -> list[dict[str, Any]]:
        text = str(query or "").strip()
        if not text:
            return []
        like = f"%{text}%"
        numeric_id = int(text) if text.isdigit() else None
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                WITH matches AS (
                    SELECT
                        'CONTAINER'::text AS asset_type,
                        c.container_id::bigint AS asset_id,
                        'CONT:' || c.container_id::text AS identity,
                        coalesce(nullif(btrim(c.description), ''), 'Container ' || c.container_id::text) AS label,
                        CASE
                            WHEN %s::bigint IS NOT NULL AND c.container_id = %s::bigint THEN 0
                            ELSE 2
                        END AS rank_order
                    FROM ref.container AS c
                    WHERE (%s::bigint IS NOT NULL AND c.container_id = %s::bigint)
                       OR c.description ILIKE %s

                    UNION ALL

                    SELECT
                        'DISPLAY'::text AS asset_type,
                        d.display_id::bigint AS asset_id,
                        'DISP:' || d.display_id::text AS identity,
                        coalesce(nullif(btrim(d.display_name), ''), 'Display ' || d.display_id::text) AS label,
                        CASE
                            WHEN %s::bigint IS NOT NULL AND d.display_id = %s::bigint THEN 0
                            ELSE 1
                        END AS rank_order
                    FROM ref.display AS d
                    WHERE (%s::bigint IS NOT NULL AND d.display_id = %s::bigint)
                       OR d.display_name ILIKE %s
                    UNION ALL
                    SELECT 'CONTROLLER'::text,c.controller_id::bigint,
                           'CTRL:' || c.controller_id::text,
                           'Controller ' || c.controller_id::text,
                           1 AS rank_order
                    FROM ref.controller c
                    WHERE c.controller_id::text ILIKE %s
                )
                SELECT asset_type, asset_id, identity, label
                FROM matches
                ORDER BY rank_order, label, asset_id
                LIMIT %s
                """,
                (
                    numeric_id,
                    numeric_id,
                    numeric_id,
                    numeric_id,
                    like,
                    numeric_id,
                    numeric_id,
                    numeric_id,
                    numeric_id,
                    like,
                    like,
                    limit,
                ),
            )
            return [dict(row) for row in cur.fetchall()]

    def current_state(
        self,
        *,
        season_year: int,
        asset_type: str,
        asset_id: int,
    ) -> dict[str, Any] | None:
        asset_type = str(asset_type or "").strip().upper()
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            if asset_type == "CONTAINER":
                cur.execute(
                    """
                    SELECT
                        ss.setup_session_id,
                        'CONTAINER'::text AS asset_type,
                        c.container_id::bigint AS asset_id,
                        c.description AS label,
                        c.location_code AS home_location_code,
                        cs.movement_status,
                        cs.last_movement_at,
                        cs.current_stage_id,
                        s.stage_key,
                        s.stage_name,
                        cs.current_location_note,
                        cs.last_movement_event_id,
                        me.event_type AS last_event_type,
                        me.occurred_at AS last_observed_at,
                        me.gps_latitude,
                        me.gps_longitude,
                        me.gps_accuracy_m,
                        me.gps_fix_at,
                        me.gps_fix_age_ms,
                        me.gps_quality,
                        me.gps_quality_note,
                        me.capture_method,
                        me.offline_captured
                    FROM ops.setup_session ss
                    JOIN ref.container c ON c.container_id = %s
                    LEFT JOIN ops.setup_container_state cs
                      ON cs.setup_session_id = ss.setup_session_id
                     AND cs.container_id = c.container_id
                    LEFT JOIN ref.stage s ON s.stage_id = cs.current_stage_id
                    LEFT JOIN ops.setup_movement_event me
                      ON me.setup_movement_event_id = cs.last_movement_event_id
                     AND me.setup_session_id = ss.setup_session_id
                    WHERE ss.season_year = %s
                    """,
                    (asset_id, season_year),
                )
            elif asset_type == "DISPLAY":
                cur.execute(
                    """
                    SELECT
                        ss.setup_session_id,
                        'DISPLAY'::text AS asset_type,
                        d.display_id::bigint AS asset_id,
                        d.display_name AS label,
                        d.container_id,
                        ct.container_type_name,
                        (SELECT count(*) FROM ref.display child JOIN ref.display_status st USING(display_status_id)
                         WHERE child.container_id=c.container_id AND upper(st.display_status_name)='ACTIVE') AS active_container_display_count,
                        c.location_code AS home_location_code,
                        ds.movement_status,
                        ds.last_movement_at,
                        ds.position_mode,
                        ds.current_stage_id,
                        s.stage_key,
                        s.stage_name,
                        ds.current_location_note,
                        ds.last_movement_event_id,
                        me.event_type AS last_event_type,
                        me.occurred_at AS last_observed_at,
                        me.gps_latitude,
                        me.gps_longitude,
                        me.gps_accuracy_m,
                        me.gps_fix_at,
                        me.gps_fix_age_ms,
                        me.gps_quality,
                        me.gps_quality_note,
                        me.capture_method,
                        me.offline_captured
                    FROM ops.setup_session ss
                    JOIN ref.display d ON d.display_id = %s
                    LEFT JOIN ref.container c ON c.container_id = d.container_id
                    LEFT JOIN ref.container_type ct USING(container_type_id)
                    LEFT JOIN ops.setup_display_state ds
                      ON ds.setup_session_id = ss.setup_session_id
                     AND ds.display_id = d.display_id
                    LEFT JOIN ref.stage s ON s.stage_id = ds.current_stage_id
                    LEFT JOIN ops.setup_movement_event me
                      ON me.setup_movement_event_id = ds.last_movement_event_id
                     AND me.setup_session_id = ss.setup_session_id
                    WHERE ss.season_year = %s
                    """,
                    (asset_id, season_year),
                )
            elif asset_type == "CONTROLLER":
                # Latest observation wins, not latest offline arrival. No topology,
                # inventory home or Display/Container state is modified.
                cur.execute("""
                    SELECT ss.setup_session_id,'CONTROLLER'::text AS asset_type,
                           c.controller_id::bigint AS asset_id,
                           'Controller ' || c.controller_id::text AS label,
                           c.current_location_code AS home_location_code,
                           me.event_type AS movement_status,me.occurred_at AS last_movement_at,
                           me.destination_stage_id AS current_stage_id,s.stage_key,s.stage_name,
                           me.destination_location_note AS current_location_note,
                           me.setup_movement_event_id AS last_movement_event_id,
                           me.event_type AS last_event_type,me.occurred_at AS last_observed_at,
                           me.gps_latitude,me.gps_longitude,me.gps_accuracy_m,
                           me.gps_fix_at,me.gps_fix_age_ms,me.gps_quality,me.gps_quality_note,
                           me.capture_method,me.offline_captured
                    FROM ops.setup_session ss
                    JOIN ref.controller c ON c.controller_id=%s
                    LEFT JOIN LATERAL (
                        SELECT e.* FROM ops.setup_movement_event e
                        WHERE e.setup_session_id=ss.setup_session_id AND e.controller_id=c.controller_id
                        ORDER BY e.occurred_at DESC,e.setup_movement_event_id DESC LIMIT 1
                    ) me ON true
                    LEFT JOIN ref.stage s ON s.stage_id=me.destination_stage_id
                    WHERE ss.season_year=%s
                """, (asset_id,season_year))
            else:
                raise SetupMovementRepositoryError(
                    "Movement asset type must be CONTAINER, DISPLAY or CONTROLLER"
                )
            row = cur.fetchone()
            result = dict(row) if row is not None else None
            if result is not None and asset_type == "CONTAINER":
                packing = self._packing_progress(cur, season_year, asset_id)
                if packing:
                    result["packing"] = packing
            if result is not None and asset_type == "DISPLAY":
                # LOR assignments are suggestions, never physical placement evidence.
                cur.execute(
                    """
                    SELECT s.stage_id, s.stage_key, s.stage_name,
                           EXISTS (SELECT 1 FROM ref.lor_scene_display lsd
                                   JOIN ref.lor_scene ls USING(lor_scene_id)
                                   WHERE lsd.display_id=%s AND ls.stage_id=s.stage_id) AS assigned
                    FROM ref.stage s
                    ORDER BY s.stage_key, s.stage_id
                    """,
                    (asset_id,),
                )
                result["placement_stages"] = [dict(stage) for stage in cur.fetchall()]
        if result is not None and asset_type == "DISPLAY":
            result["can_detach"] = not (result.get("container_type_name") == "Standalone Display" or
                (result.get("container_type_name") in {"Display Pallet", "Display-Pallet"} and result.get("active_container_display_count") == 1))
        if result is not None and asset_type == "CONTAINER":
            location = self.effective_container_location(season_year=season_year, container_id=asset_id)
            if location and location.get("event_type") != "RETURNED":
                result["current_location_note"] = result.get("current_location_note") or location.get("named_context")
                result["named_context_event_id"] = location.get("named_context_event_id")
                result["location_observed_at"] = location.get("occurred_at")
                for key in ("gps_latitude", "gps_longitude", "gps_accuracy_m", "gps_fix_at", "gps_fix_age_ms", "gps_quality", "gps_quality_note"):
                    result[key] = location.get(key)
        return result

    def pickup_list(self, season_year: int) -> dict[str, Any]:
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT * FROM ops.setup_container_pickup_list WHERE season_year=%s ORDER BY stage_key,container_id", (season_year,))
            rows = [dict(row) for row in cur.fetchall()]
            cur.execute("SELECT stage_id,stage_key,stage_name FROM ref.stage ORDER BY stage_key,stage_id")
            return {"containers": rows, "stages": [dict(row) for row in cur.fetchall()]}

    def takedown_pickups(self, season_year: int) -> list[dict[str, Any]]:
        """Read one physical unit per current check, independent of crew and Stage filters."""
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            # Use the actual release event to identify the Stage on a shared unit.
            # A load without a prior Captain release can also be awaiting receipt.
            cur.execute("""
                WITH transfers AS (
                    SELECT e.setup_session_id,e.container_id,split_part(e.notes,' | ',3) AS revision,
                           bool_or(split_part(e.notes,' | ',2)='TRAILER_LOAD') AS loaded,
                           bool_or(split_part(e.notes,' | ',2)='WORKSHOP_RECEIPT') AS received
                    FROM ops.setup_movement_event e
                    JOIN ops.setup_session s USING(setup_session_id)
                    WHERE s.season_year=%s AND e.event_type='CONTAINER_MOVE'
                      AND split_part(e.notes,' | ',1)='TAKEDOWN'
                      AND split_part(e.notes,' | ',2) IN ('TRAILER_LOAD','WORKSHOP_RECEIPT')
                    GROUP BY e.setup_session_id,e.container_id,split_part(e.notes,' | ',3)
                )
                SELECT k.container_id,k.description,k.kit,k.pickup_spot,st.stage_name,
                       coalesce(x.loaded,false) AS loaded
                FROM ops.takedown_pack_status k
                JOIN ops.setup_session s USING(setup_session_id)
                LEFT JOIN ops.takedown_check_event a
                  ON a.setup_session_id=k.setup_session_id AND a.container_id=k.container_id
                 AND a.revision=k.revision AND a.event_type='READY'
                LEFT JOIN ref.takedown_task t ON t.task_id=a.task_id
                LEFT JOIN ref.stage st ON st.stage_id=t.stage_id
                LEFT JOIN transfers x ON x.setup_session_id=k.setup_session_id
                 AND x.container_id=k.container_id AND x.revision=k.revision::text
                WHERE s.season_year=%s AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
                  AND NOT coalesce(x.received,false)
                  AND (x.loaded OR (k.state='READY' AND k.accurate AND k.pickup_spot IS NOT NULL))
                ORDER BY k.pickup_spot,st.stage_name,k.container_id
            """, (season_year,season_year))
            return [dict(row) for row in cur.fetchall()]

    def record_pickup(self, *, email, season_year, client_event_id, container_id, action, stage_id, location_note, empty_confirmed):
        with self.write_connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT ops.record_setup_container_pickup(%s,%s,%s::uuid,%s,%s,%s,%s,%s)",
                        (email, season_year, str(client_event_id), container_id, action, stage_id, location_note, empty_confirmed))
            event_id = cur.fetchone()[0]
            conn.commit()
            return event_id

    @staticmethod
    def _receiving_unit(cur, year, cid):
        """Use the current packing revision so a later release can be received again."""
        cur.execute("""
            SELECT c.container_id,c.description,c.container_type_id=2 AS kit,
                   nullif(btrim(c.location_code),'') AS home,
                   coalesce(k.revision,0) AS revision,coalesce(k.state,'NEW') AS state,
                   EXISTS (SELECT FROM ops.takedown_trailer_units tr WHERE tr.container_id=c.container_id) AS dedicated_trailer,
                   coalesce((SELECT jsonb_agg(jsonb_build_object('stage_id',g.stage_id,'stage_name',g.stage_name,
                     'display_ids',g.display_ids) ORDER BY g.stage_name,g.stage_id)
                     FROM ops.takedown_pack_groups g WHERE g.container_id=c.container_id),'[]'::jsonb) AS pack_groups,
                   -- Use the same scheduled assignments/People identity as Perform Work.
                   -- Shared containers may have more than one responsible Captain.
                   coalesce((SELECT jsonb_agg(jsonb_build_object('name',a.name,'stage',a.stage)
                                               ORDER BY a.stage,a.name)
                             FROM (SELECT DISTINCT
                                     nullif(btrim(concat_ws(' ',cp.first_name,cp.last_name)),'') AS name,
                                     st.stage_name AS stage
                                   FROM ops.takedown_required r
                                   JOIN ops.takedown_plan p USING(setup_session_id,task_id)
                                   JOIN ref.takedown_task t USING(task_id)
                                   JOIN ref.stage st ON st.stage_id=t.stage_id
                                   LEFT JOIN ref.person cp ON cp.person_id=p.captain_person_id
                                   WHERE r.setup_session_id=s.setup_session_id AND r.container_id=c.container_id
                                     AND p.scheduled) a),'[]'::jsonb) AS packing_captains,
                   manifest.expected,manifest.bulk_items,k.bulk_groups,k.bulk_count_evidence,coalesce(k.seen,'{}'::integer[]) AS seen,
                   CASE WHEN cardinality(manifest.ids)=1 AND
                       ct.container_type_name IN ('Standalone Display','Display Pallet','Display-Pallet')
                        THEN manifest.ids[1] END AS integral_display_id,
                   coalesce(k.holds,'[]'::jsonb) AS holds,coalesce(k.accurate,false) AS accurate,k.issue,
                   (c.container_type_id IS DISTINCT FROM 2 AND cardinality(manifest.ids)>0
                    AND cardinality(manifest.bulk_ids)=0 AND k.issue IS NULL AND (coalesce(k.state,'NEW') IN ('NEW','OPEN')
                      OR (k.state='CHECKED' AND k.accurate))) AS can_verify,
                   EXISTS (SELECT 1 FROM ops.setup_movement_event e
                     WHERE e.setup_session_id=s.setup_session_id AND e.container_id=c.container_id
                     AND e.event_type='CONTAINER_MOVE'
                     AND e.notes='TAKEDOWN | TRAILER_LOAD | ' || coalesce(k.revision,0)::text ||
                       ' | VERIFIED | ' || array_to_string(manifest.ids,',')) AS verified_load,
                   EXISTS (SELECT 1 FROM ops.setup_movement_event e
                     WHERE e.setup_session_id=s.setup_session_id AND e.container_id=c.container_id
                     AND e.event_type='CONTAINER_MOVE'
                     AND starts_with(e.notes,'TAKEDOWN | TRAILER_LOAD | ' || coalesce(k.revision,0)::text ||
                       ' | UNVERIFIED | Inventory review required | ')) AS unverified_load,
                   coalesce(k.state='READY' AND k.accurate AND k.pickup_spot IS NOT NULL,false) AS ready,
                   EXISTS (SELECT 1 FROM ops.setup_movement_event e
                     WHERE e.setup_session_id=s.setup_session_id AND e.container_id=c.container_id
                     AND e.event_type='CONTAINER_MOVE'
                     AND split_part(e.notes,' | ',1)='TAKEDOWN'
                     AND split_part(e.notes,' | ',2)='TRAILER_LOAD'
                     AND split_part(e.notes,' | ',3)=coalesce(k.revision,0)::text) AS trailer_loaded,
                   EXISTS (SELECT 1 FROM ops.setup_movement_event e
                     WHERE e.setup_session_id=s.setup_session_id AND e.container_id=c.container_id
                     AND e.event_type='CONTAINER_MOVE'
                     AND split_part(e.notes,' | ',1)='TAKEDOWN'
                     AND split_part(e.notes,' | ',2)='WORKSHOP_RECEIPT'
                     AND split_part(e.notes,' | ',3)=coalesce(k.revision,0)::text) AS received,
                   (SELECT e.destination_location_note FROM ops.setup_movement_event e
                    WHERE e.setup_session_id=s.setup_session_id AND e.container_id=c.container_id
                      AND e.event_type='CONTAINER_MOVE'
                      AND e.notes='TAKEDOWN | WORKSHOP_RECEIPT | ' || coalesce(k.revision,0)::text ||
                         ' | Exception: Packing release not recorded; physical receipt confirmed | STORAGE'
                    ORDER BY e.setup_movement_event_id DESC LIMIT 1) AS receipt_storage
            FROM ops.setup_session s CROSS JOIN ref.container c
            LEFT JOIN ref.container_type ct ON ct.container_type_id=c.container_type_id
            LEFT JOIN ops.takedown_pack_status k USING(setup_session_id,container_id)
            -- Unscheduled units may have no packing row. Use the same active manifest as Pack.
            CROSS JOIN LATERAL (
                SELECT coalesce(array_agg(d.display_id::integer ORDER BY d.display_id),'{}'::integer[]) AS ids,
                       coalesce(jsonb_agg(jsonb_build_object('id',d.display_id,'name',d.display_name)
                                         ORDER BY d.display_id),'[]'::jsonb) AS expected,
                       coalesce(jsonb_agg(jsonb_build_object('id',d.display_id,'name',d.display_name,'color',d.color)
                          ORDER BY d.display_id) FILTER (WHERE NOT d.label_required),'[]'::jsonb) AS bulk_items,
                       coalesce(array_agg(d.display_id::integer ORDER BY d.display_id)
                           FILTER (WHERE NOT d.label_required AND c.container_type_id NOT IN (2,8)), '{}'::integer[]) AS bulk_ids
                FROM ref.display d JOIN ref.display_status st USING(display_status_id)
                WHERE d.container_id=c.container_id AND upper(st.display_status_name)='ACTIVE'
            ) manifest
            WHERE s.season_year=%s AND c.container_id=%s
              AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
        """, (year,cid))
        row = cur.fetchone()
        if not row:
            raise SetupMovementConflictError("Unknown Container or closed season.")
        unit = dict(row)
        # The actual loaded manifest is separate evidence from a Captain's park release.
        unit['ready'] = unit['ready'] or (unit['verified_load'] and not unit['holds'])
        # Reuse Setup #88's integral physical identity, not a hard-coded list
        # of Container IDs. Only one active Display, with no conflicting
        # observations or open issues, can be verified by its Container label.
        did = unit.get('integral_display_id')
        unit['single_label_load'] = bool(
            did is not None and unit['can_verify'] and not unit['holds']
            and all(seen == did for seen in unit['seen']) and not unit['dedicated_trailer']
        )
        # A missing record and a conflicting record are different. Only the
        # former can be reconciled by a movement operator without a manager.
        # Bulk counts remain Captain-owned even when the crew has left.
        # Physical transport may proceed with an explicit inventory-review
        # observation. A usable labelled manifest still requires verification;
        # only an actual Captain inventory exception can declare it unusable.
        count_evidence = unit.get('bulk_count_evidence') or {}
        declared_unusable = count_evidence.get('mode') == 'INVENTORY_EXCEPTION'
        unit['inventory_exception_allowed'] = bool(
            not unit['dedicated_trailer'] and not unit['ready'] and
            not unit.get('integral_display_id') and
            (bool(unit.get('bulk_items')) or not unit.get('expected') or declared_unusable))
        unit['receipt_without_release'] = bool(
            not unit['ready'] and not unit['trailer_loaded'] and not unit['received']
            and unit['state'] in ('NEW', 'OPEN') and not unit['seen']
            and not unit['holds'] and not unit.get('issue')
        )
        return unit

    @staticmethod
    def _storage_locations(cur):
        """Use the canonical active rack/zone codes, including empty slots."""
        cur.execute("""
            SELECT location_code FROM ref.storage_location
            WHERE is_active ORDER BY location_code
        """)
        return [row['location_code'] for row in cur.fetchall()]

    def receiving_unit(self, year, cid, *, include_storage=False):
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            unit = self._receiving_unit(cur, year, cid)
            if not (unit["ready"] or unit["received"] or unit["trailer_loaded"]):
                unit["packing"] = self._packing_progress(cur, year, cid)
            if include_storage and unit['receipt_without_release']:
                unit['storage_locations'] = self._storage_locations(cur)
            return unit

    @classmethod
    def _physical_pack_unit(cls, cur, year, cid):
        """GAL 2027-01-01 #512: live manifest, not a manufactured task."""
        unit = cls._receiving_unit(cur, year, cid)
        cur.execute("""
            SELECT s.setup_session_id,k.kit_confirmed,k.pickup_spot,l.recorded_stage_id,
                   EXISTS(SELECT FROM ops.takedown_required r JOIN ops.takedown_plan p
                       USING(setup_session_id,task_id)
                       WHERE r.setup_session_id=s.setup_session_id AND r.container_id=%s
                         AND p.scheduled) AS scheduled
            FROM ops.setup_session s LEFT JOIN ops.takedown_pack_status k
              ON k.setup_session_id=s.setup_session_id AND k.container_id=%s
            LEFT JOIN ops.takedown_recorded_stage l
              ON l.setup_session_id=s.setup_session_id AND l.container_id=%s
            WHERE s.season_year=%s AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
        """,(cid,cid,cid,year))
        ctx=cls._one(cur,"Active packing season unavailable.")
        unit.update(kit_confirmed=bool(ctx["kit_confirmed"]),pickup_spot=ctx["pickup_spot"],
                    recorded_stage_id=ctx["recorded_stage_id"],scheduled=ctx["scheduled"],
                    workshop_received=unit["received"])
        cur.execute("""
            SELECT display_id,stage_id,stage_name FROM ops.takedown_display_stages
            WHERE setup_session_id=%s AND display_id=ANY(%s::integer[])
            ORDER BY stage_name,stage_id
        """,(ctx["setup_session_id"],[d["id"] for d in unit["expected"]]))
        linked={}
        for row in cur.fetchall():
            linked.setdefault(row["display_id"],[]).append(
                {"stage_id":row["stage_id"],"stage_name":row["stage_name"]})
        for d in unit["expected"]:
            d["stages"]=linked.get(d["id"],[])
        cur.execute("""
            SELECT display_id AS id,display_name AS name,container_id AS home
            FROM ref.display WHERE display_id=ANY(%s::integer[])
        """,([d for d in unit["seen"] if d not in {x["id"] for x in unit["expected"]}],))
        unit["unexpected"]=[dict(row) for row in cur.fetchall()]
        cur.execute("SELECT stage_id,stage_name FROM ref.stage ORDER BY stage_name")
        stages=[dict(row) for row in cur.fetchall()]
        return dict(unit=unit,stages=stages)

    def physical_pack_unit(self, year, cid):
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            return self._physical_pack_unit(cur,year,cid)

    def save_physical_pack(self, year, cid, email, data):
        """Only the governed taskless command changes shared check evidence."""
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT ops.takedown_container_pack(%s,%s,%s::jsonb)",
                        (email,year,Json(dict(data,container_id=cid))))
            result=self._physical_pack_unit(cur,year,cid)
            conn.commit()
            return result

    def save_loader_scan(self, year, cid, email, revision, display_id, action):
        """Save one observation, never a location change or release."""
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            if action == "SCAN":
                from psycopg2.extras import Json
                data = dict(container_id=cid, check_revision=revision, display_id=display_id, action=action)
                cur.execute("SELECT ops.takedown_scan_display(%s,%s,%s::jsonb,false)", (email, year, Json(data)))
            else:
                cur.execute("SELECT ops.takedown_loader_scan(%s,%s,%s,%s,%s,%s)",
                            (email, year, cid, revision, display_id, action))
            unit = self._receiving_unit(cur, year, cid)
            conn.commit()
            return unit

    def save_trailer_check(self, year, cid, email, revision, action, groups=None):
        """Dedicated trailer group observations and end-check, never a transfer."""
        from psycopg2.extras import Json
        data = dict(container_id=cid, check_revision=revision, action=action)
        if groups is not None:
            data['groups'] = groups
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT ops.takedown_trailer_check(%s,%s,%s::jsonb)", (email, year, Json(data)))
            unit = self._receiving_unit(cur, year, cid)
            conn.commit()
            return unit

    def receive_workshop(self, year, cid, email, event_id, method, device, revision, home, exception, *, loading=False, verified_ids=None, observed_storage=None, unverified_load=False):
        """Serialize double scans across tablets. #88 records location only, never an unload."""
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            # A competing scan may affect a different container in the same season.
            cur.execute("SELECT pg_advisory_xact_lock(%s::integer,0)", (-year,))
            cur.execute("SELECT pg_advisory_xact_lock(%s::integer,%s::integer)", (-year,cid))
            unit = self._receiving_unit(cur, year, cid)
            if loading and unit.get('dedicated_trailer'):
                raise SetupMovementConflictError("This is the trailer itself. Confirm its packing, not a load onto the return trailer.")
            if revision != unit['revision'] or home != unit['home']:
                raise SetupMovementConflictError("Packing or Home changed. Scan again.")
            # Physical arrival can be recorded despite an absent earlier check.
            # The fixed exception is not a manager override for discrepancies.
            # A storage location is an observation, never an assignment update.
            missed = exception == MISSED_RECEIPT
            if observed_storage is not None and (loading or not missed or not isinstance(observed_storage,str)
                    or not observed_storage.strip() or len(observed_storage)>120
                    or any(ord(ch)<32 for ch in observed_storage)):
                raise SetupMovementConflictError("Enter the actual storage location.")
            if missed and (loading or (not unit.get('receipt_without_release') and not unit['received'])):
                raise SetupMovementConflictError("Packing evidence changed. Rescan and review.")
            if missed and method not in ('HID_SCAN','CAMERA_SCAN'):
                raise SetupMovementConflictError("Scan the physical Container label.")
            if observed_storage is not None:
                # Never trust a client-supplied option. Recheck the same live
                # reference list immediately before recording physical storage.
                observed_storage = observed_storage.strip()
                if observed_storage not in self._storage_locations(cur):
                    raise SetupMovementConflictError("Select a valid active storage location. Rescan to refresh the list.")
            # Bulk confirmation is an explicit count/whole-group observation,
            # never a fabricated individual Display scan. An unverified load
            # records only actual transport and keeps packing review open.
            if unverified_load:
                if (not loading or exception or verified_ids is not None
                        or method not in ('HID_SCAN','CAMERA_SCAN')):
                    raise SetupMovementConflictError("Invalid physical load confirmation.")
            if loading and unit['received']:
                raise SetupMovementConflictError("Already received at Workshop. Check the unit.")
            if loading and unit['trailer_loaded']:
                return unit
            if unverified_load and not unit.get('inventory_exception_allowed', False):
                raise SetupMovementConflictError("A usable manifest must be verified before loading.")
            if unverified_load and unit['ready']:
                raise SetupMovementConflictError("Packing is already released. Rescan for normal loading.")
            integral_id = None
            # The integral object has one physical barcode (the Container).
            # Derive the Display from live canonical type/manifest, not the
            # client's assertion. Make the existing loader observation and
            # physical load one transaction; a failed transfer rolls back both.
            if loading and not unit['ready'] and not unit['received'] and not unit['trailer_loaded'] and (
                    verified_ids is None and not unverified_load and unit.get('single_label_load') and not exception):
                did = integral_id = unit['integral_display_id']
                if method not in ('HID_SCAN', 'CAMERA_SCAN'):
                    raise SetupMovementConflictError("Scan the physical Container label.")
                if not unit['accurate']:
                    cur.execute("SELECT ops.takedown_scan_display(%s,%s,%s::jsonb,false)",
                                (email, year, Json(dict(container_id=cid, check_revision=revision,
                                                       display_id=did, action='SCAN'))))
                    unit = self._receiving_unit(cur, year, cid)
                    if (unit['revision'] != revision + 1 or unit['home'] != home
                            or unit.get('integral_display_id') != did or not unit.get('single_label_load')):
                        raise SetupMovementConflictError("Integral Display or packing changed. Rescan the Container.")
                    revision = unit['revision']
                verified_ids = [did]
            if verified_ids is not None:
                expected = [d['id'] for d in unit['expected']]
                if (not loading or not unit['can_verify'] or not expected
                        or not unit["accurate"] or sorted(unit["seen"]) != expected
                        or sorted(verified_ids) != expected):
                    raise SetupMovementConflictError("Display list changed or incomplete. Verify again.")
            if loading:
                if unit['received']:
                    raise SetupMovementConflictError("Already received at Workshop. Check the unit.")
                if (not unit['ready'] and verified_ids is None and not unverified_load) or exception:
                    raise SetupMovementConflictError("A current packing release is required for loading.")
                if unit['trailer_loaded']:
                    return unit
            elif unit['received']:
                return unit
            if not loading and not unit['ready'] and not exception and not unit.get('unverified_load') and unit.get('single_label_load'):
                # An integral object's actual arrival is independently verifiable
                # by its one label. Never reconstruct a missed trailer load or
                # create a fictitious Trailer Loading check at the Workshop.
                if method not in ('HID_SCAN', 'CAMERA_SCAN'):
                    raise SetupMovementConflictError("Scan the physical Container label.")
                integral_id = unit['integral_display_id']
            if not loading and not unit['ready'] and not exception and integral_id is None and not (unit.get('unverified_load') and unit['trailer_loaded']):
                raise SetupMovementConflictError("Manager review required for missing packing release.")
            # A load is a physical observation, not a trailer departure or inferred receipt.
            if loading:
                destination = "Return trailer"
                evidence = "Loaded" if verified_ids is None else "VERIFIED | " + ",".join(map(str,expected))
                if unverified_load:
                    import json
                    captain_count = (unit.get('bulk_count_evidence') or {}).get('counts')
                    evidence = "UNVERIFIED | Inventory review required | " + (
                        "Captain counted: " + json.dumps(captain_count,sort_keys=True) if captain_count is not None
                        else "Captain inventory count pending")
                note = f"TAKEDOWN | TRAILER_LOAD | {revision} | {evidence}"
            else:
                destination = observed_storage.strip() if observed_storage is not None else "Workshop receiving"
                marker = f"TAKEDOWN | WORKSHOP_RECEIPT | {revision} | "
                note = marker + ("Exception: " + exception if exception else
                                 f"Received | INTEGRAL | {integral_id}" if integral_id is not None else
                                 "Received | UNVERIFIED_LOAD" if unit.get("unverified_load") else "Received")
                if observed_storage is not None:
                    note += " | STORAGE"
            cur.execute("""
                SELECT * FROM ops.record_setup_movement_event(
                    %s,%s,%s::uuid,'CONTAINER',%s,'CONTAINER_MOVE',clock_timestamp(),
                    %s,%s,%s,false,NULL,NULL,NULL,NULL,%s,%s,
                    ARRAY[]::bigint[],NULL,NULL,'UNASSESSED',NULL)
            """, (email,year,str(event_id),cid,device,email,method,destination,note))
            result = self._one(cur, "No transfer recorded")
            if result.get('duplicate_event'):
                raise SetupMovementConflictError("Event already used. Rescan to check receipt.")
            saved = self._receiving_unit(cur, year, cid)
            if integral_id is not None and (saved.get('integral_display_id') != integral_id or not saved.get('single_label_load')):
                raise SetupMovementConflictError("Integral Display identity changed. Rescan the Container.")
            if verified_ids is not None and not (saved['verified_load'] and saved['can_verify']):
                raise SetupMovementConflictError("Packing changed during verification. Scan again.")
            if unverified_load and not saved.get('unverified_load'):
                raise SetupMovementConflictError("Physical load unconfirmed. Scan again.")
            if loading and not unverified_load and not saved['ready']:
                raise SetupMovementConflictError("Release changed. Check packing again.")
            if not saved['trailer_loaded' if loading else 'received'] or saved['revision'] != revision or saved['home'] != home:
                raise SetupMovementConflictError("Transfer changed during save. Scan again.")
            if observed_storage is not None and saved.get('receipt_storage') != observed_storage.strip():
                raise SetupMovementConflictError("Storage receipt unconfirmed. Scan again.")
            conn.commit()
            return saved

