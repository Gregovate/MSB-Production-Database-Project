"""Repository for Setup #205 rolling Scheduling Board.

The board reads annual task snapshots and writes only through narrow governed
commands installed by migration 050. Reusable Catalog rows remain source
knowledge; season-only work exists only as an annual Setup Session occurrence.
"""
from __future__ import annotations

from contextlib import contextmanager
from typing import Any, Iterator

from setup_management_metrics import management_metrics

import psycopg2
from psycopg2.extras import RealDictCursor


def attach_blocked_successors(tasks: list[dict], dependencies: list[dict]) -> None:
    """Expose existing unmet edges for review, without changing any task state."""
    by_id = {int(t['setup_session_task_id']): t for t in tasks}
    edges = {ident: set() for ident in by_id}
    for dep in dependencies:
        source = dep.get('prerequisite_setup_session_task_id')
        target = dep.get('setup_session_task_id')
        if source not in by_id or target not in by_id or source == target:
            continue
        parent, child = by_id[source], by_id[target]
        if (dep.get('prerequisite_complete') is not False or parent.get('effective_complete')
                or parent.get('execution_status') == 'COMPLETE' or child.get('effective_complete')
                or child.get('execution_status') in {'COMPLETE', 'DEFERRED'}):
            continue
        edges[source].add(target)
    for ident, task in by_id.items():
        task['blocked_next_tasks'] = [
            {'id': target, 'name': by_id[target].get('task_name') or f'Task #{target}'}
            for target in sorted(edges[ident])]


class SetupSchedulingBoardRepositoryError(RuntimeError):
    pass


class SetupSchedulingBoardRepository:
    def __init__(self, dsn: str):
        self.dsn = (dsn or "").strip()
        if not self.dsn:
            raise SetupSchedulingBoardRepositoryError("Setup PostgreSQL DSN is required")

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
            raise SetupSchedulingBoardRepositoryError(message)
        return dict(row)

    def board(self, season_year: int) -> dict[str, Any]:
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT ss.setup_session_id, ss.season_year, ss.session_status, ss.notes
                FROM ops.setup_session ss
                WHERE ss.season_year = %s
                """,
                (season_year,),
            )
            session = cur.fetchone()
            if session is None:
                return {
                    "session": None,
                    "work_days": [],
                    "crews": [],
                    "captain_candidates": [],
                    "work_orders": [],
                    "tasks": [],
                    "assignments": [],
                    "dependencies": [],
                }

            cur.execute(
                """
                SELECT
                    wd.setup_work_day_id,
                    wd.setup_session_id,
                    wd.setup_day_number,
                    wd.work_date::text AS work_date,
                    upper(to_char(wd.work_date, 'Dy')) AS day_of_week,
                    extract(isodow FROM wd.work_date)::integer AS iso_day_of_week,
                    wd.day_status,
                    wd.weather_note,
                    wd.volunteer_note,
                    wd.notes
                FROM ops.setup_work_day wd
                WHERE wd.setup_session_id = %s
                ORDER BY wd.work_date, wd.setup_day_number, wd.setup_work_day_id
                """,
                (session["setup_session_id"],),
            )
            work_days = [dict(row) for row in cur.fetchall()]

            cur.execute(
                """
                SELECT
                    c.setup_work_day_crew_id,
                    c.setup_work_day_id,
                    c.crew_number,
                    c.crew_code,
                    c.am_planned_crew_count,
                    c.pm_planned_crew_count,
                    c.captain_person_id,
                    coalesce(
                        nullif(btrim(pg_catalog.concat_ws(' ', cp.first_name, cp.last_name)), ''),
                        nullif(btrim(cp.email), '')
                    ) AS captain_display_name
                FROM ops.setup_work_day_crew c
                JOIN ops.setup_work_day wd
                  ON wd.setup_work_day_id = c.setup_work_day_id
                LEFT JOIN ref.person cp
                  ON cp.person_id = c.captain_person_id
                WHERE wd.setup_session_id = %s
                ORDER BY wd.work_date, c.crew_number
                """,
                (session["setup_session_id"],),
            )
            crews = [dict(row) for row in cur.fetchall()]

            cur.execute(
                """
                SELECT person_id, display_name, email
                FROM ref.setup_captain_person_list()
                JOIN ref.schedule_captain_ids() USING (person_id)
                ORDER BY display_name, person_id
                """
            )
            captain_candidates = [dict(row) for row in cur.fetchall()]

            cur.execute(
                """
                SELECT
                    wo.work_order_id,
                    wo.problem,
                    wo.date_completed,
                    CASE
                        WHEN wo.date_completed IS NULL THEN 'OPEN'
                        ELSE 'COMPLETE'
                    END AS work_order_status
                FROM ops.setup_scheduling_work_order_gate wo
                WHERE wo.date_completed IS NULL
                ORDER BY wo.work_order_id DESC
                """
            )
            work_orders = [dict(row) for row in cur.fetchall()]

            cur.execute(
                """
                SELECT
                    st.setup_session_task_id,
                    st.setup_session_id,
                    st.setup_task_id,
                    st.task_origin,
                    st.included_flag,
                    st.qc_check_flag,
                    st.execution_status,
                    st.planned_order,
                    st.planned_date::text AS planned_date,
                    st.plan_change_reason,
                    st.annual_notes,
                    st.actual_started_at,
                    st.actual_completed_at,
                    /* Use the physical work date from a completion-marked report,
                       not recorded_at or the often-NULL annual audit timestamp. */
                    CASE
                        WHEN st.execution_status = 'COMPLETE'
                            THEN progress.completed_performed_on::text
                        WHEN st.linked_work_order_gate
                             AND st.linked_work_order_id IS NOT NULL
                             AND wo.date_completed IS NOT NULL
                            THEN wo.date_completed::date::text
                        ELSE NULL
                    END AS completion_work_date,
                    CASE
                        WHEN st.execution_status = 'COMPLETE'
                             AND progress.completed_performed_on IS NOT NULL
                            THEN 'REPORTED_PERFORMED_ON'
                        WHEN st.linked_work_order_gate
                             AND st.linked_work_order_id IS NOT NULL
                             AND wo.date_completed IS NOT NULL
                            THEN 'WORK_ORDER_COMPLETED'
                        ELSE 'UNVERIFIED'
                    END AS completion_date_source,
                    st.actual_crew_count,
                    st.actual_duration_minutes,
                    st.completion_note,
                    st.completed_by_person_id,
                    st.annual_task_name AS task_name,
                    st.annual_task_action_type AS task_action_type,
                    st.annual_stage_id AS stage_id,
                    s.stage_key,
                    s.stage_name,
                    st.annual_lor_scene_id AS lor_scene_id,
                    ls.scene_name,
                    st.annual_normal_crew_min AS normal_crew_min,
                    st.annual_normal_crew_max AS normal_crew_max,
                    st.annual_expected_duration_minutes AS expected_duration_minutes,
                    st.annual_effort_level AS effort_level,
                    st.annual_completion_point AS completion_point,
                    st.annual_readiness_note AS readiness_note,
                    st.annual_readiness_state AS readiness_state,
                    st.annual_weather_note AS weather_note,
                    coalesce(captains.captain_person_ids, ARRAY[]::integer[]) AS reusable_captain_person_ids,
                    rt.display_order,
                    rt.baseline_plan_order,
                    rt.reusable_notes,
                    rt.created_at AS reusable_created_at,
                    rt.created_by AS reusable_created_by,
                    rt.created_by_person_id AS reusable_created_by_person_id,
                    coalesce(
                        nullif(btrim(created_actor.preferred_name), ''),
                        nullif(btrim(pg_catalog.concat_ws(' ', created_actor.first_name, created_actor.last_name)), ''),
                        nullif(btrim(created_actor.email), ''),
                        rt.created_by
                    ) AS reusable_created_by_display,
                    rt.updated_at AS reusable_updated_at,
                    rt.updated_by AS reusable_updated_by,
                    rt.updated_by_person_id AS reusable_updated_by_person_id,
                    coalesce(
                        nullif(btrim(updated_actor.preferred_name), ''),
                        nullif(btrim(pg_catalog.concat_ws(' ', updated_actor.first_name, updated_actor.last_name)), ''),
                        nullif(btrim(updated_actor.email), ''),
                        rt.updated_by
                    ) AS reusable_updated_by_display,
                    rt.active_flag AS reusable_active_flag,
                    coalesce(rt.requires_display_material, false) AS requires_display_material,
                    coalesce(resources.resource_count, 0) AS resource_count,
                    resources.resource_summary,
                    coalesce(support.support_container_count, 0) AS support_container_count,
                    support.support_container_summary,
                    coalesce(extra.extra_material_count, 0) AS extra_material_count,
                    coalesce(extra.extra_material_review_count, 0) AS extra_material_review_count,
                    extra.extra_material_summary,
                    st.linked_work_order_id,
                    st.linked_work_order_gate,
                    wo.problem AS linked_work_order_problem,
                    wo.date_completed AS linked_work_order_completed_at,
                    CASE
                        WHEN st.execution_status = 'COMPLETE' THEN true
                        WHEN st.linked_work_order_gate
                             AND st.linked_work_order_id IS NOT NULL
                             AND wo.date_completed IS NOT NULL THEN true
                        ELSE false
                    END AS effective_complete,
                    coalesce(dep.prerequisite_count, 0) AS prerequisite_count,
                    coalesce(dep.prerequisites_complete, true) AS prerequisites_complete,
                    coalesce(sched.future_assignment_count, 0) AS future_assignment_count,
                    coalesce(sched.unworked_assignment_count, 0) AS unworked_assignment_count,
                    coalesce(sched.historical_assignment_count, 0) AS historical_assignment_count,
                    latest_report.evidence AS latest_work_report,
                    coalesce(progress.progress_entries, 0) AS progress_entries,
                    coalesce(progress.reported_person_minutes, 0) AS reported_person_minutes,
                    coalesce(progress.labor_missing_reports, 0) AS labor_missing_reports,
                    coalesce(progress.completed_quantity, 0) AS completed_quantity,
                    CASE WHEN st.execution_status='COMPLETE' AND st.annual_task_name ~*
                         'plug[[:space:]]+in[[:space:]]+network[[:space:]]+to[[:space:]]+controller.*2[[:space:]]+minute[[:space:]]+test[[:space:]]+show' THEN 100
                         ELSE coalesce(progress.percent_complete, 0) END AS percent_complete,
                    CASE
                        WHEN st.execution_status = 'COMPLETE'
                             OR (
                                 st.linked_work_order_gate
                                 AND st.linked_work_order_id IS NOT NULL
                                 AND wo.date_completed IS NOT NULL
                             )
                            THEN 'COMPLETE'
                        WHEN st.execution_status = 'DEFERRED'
                            THEN 'DEFERRED'
                        WHEN st.linked_work_order_gate
                             AND st.linked_work_order_id IS NOT NULL
                             AND wo.date_completed IS NULL
                            THEN 'WAITING_ON_WORK_ORDER'
                        WHEN coalesce(sched.future_assignment_count, 0) > 0
                            THEN 'SCHEDULED'
                        WHEN st.execution_status = 'IN_PROGRESS'
                             AND coalesce(sched.future_assignment_count, 0) = 0
                            THEN 'NEEDS_SCHEDULING_AGAIN'
                        WHEN coalesce(sched.unworked_assignment_count, 0) > 0
                            THEN 'SCHEDULED'
                        WHEN coalesce(dep.prerequisites_complete, true) IS NOT TRUE
                            THEN 'BLOCKED'
                        WHEN st.annual_readiness_state = 'NOT_READY'
                            THEN 'BLOCKED'
                        ELSE 'READY_TO_SCHEDULE'
                    END AS board_status
                FROM ops.setup_session_task st
                LEFT JOIN ref.setup_task rt
                  ON rt.setup_task_id = st.setup_task_id
                LEFT JOIN ref.person created_actor
                  ON created_actor.person_id = rt.created_by_person_id
                LEFT JOIN ref.person updated_actor
                  ON updated_actor.person_id = rt.updated_by_person_id
                LEFT JOIN ref.stage s
                  ON s.stage_id = st.annual_stage_id
                LEFT JOIN ref.lor_scene ls
                  ON ls.lor_scene_id = st.annual_lor_scene_id
                LEFT JOIN ref.person completed_by
                  ON completed_by.person_id = st.completed_by_person_id
                LEFT JOIN LATERAL (
                    SELECT array_agg(c.person_id ORDER BY c.sort_order, c.person_id) AS captain_person_ids
                    FROM ref.setup_task_captain c
                    WHERE c.setup_task_id = st.setup_task_id
                      AND c.captain_role = 'CAPTAIN'
                ) captains ON true
                LEFT JOIN ops.setup_scheduling_work_order_gate wo
                  ON wo.work_order_id = st.linked_work_order_id
                LEFT JOIN LATERAL (
                    SELECT
                        count(*) AS resource_count,
                        string_agg(
                            r.resource_name
                            || CASE
                                WHEN tr.quantity_required > 1
                                    THEN ' x' || tr.quantity_required::text
                                ELSE ''
                               END
                            || CASE
                                WHEN tr.requirement_type = 'PREFERRED'
                                    THEN ' (preferred)'
                                ELSE ''
                               END,
                            ', ' ORDER BY
                                CASE tr.requirement_type WHEN 'REQUIRED' THEN 0 ELSE 1 END,
                                r.display_order,
                                r.resource_name
                        ) AS resource_summary
                    FROM ref.setup_task_resource tr
                    JOIN ref.setup_resource r
                      ON r.setup_resource_id = tr.setup_resource_id
                    WHERE tr.setup_task_id = st.setup_task_id
                      AND r.active_flag
                ) resources ON true
                LEFT JOIN LATERAL (
                    SELECT
                        count(*) AS support_container_count,
                        string_agg(
                            'C' || lpad(tc.container_id::text, 3, '0')
                            || coalesce(' · ' || nullif(btrim(c.description), ''), ''),
                            ', ' ORDER BY
                                CASE tc.relationship_type
                                    WHEN 'REQUIRED_CONTAINER' THEN 0
                                    ELSE 1
                                END,
                                tc.container_id
                        ) AS support_container_summary
                    FROM ref.setup_task_container_support tc
                    JOIN ref.container c
                      ON c.container_id = tc.container_id
                    WHERE tc.setup_task_id = st.setup_task_id
                ) support ON true
                LEFT JOIN LATERAL (
                    SELECT
                        count(*) AS extra_material_count,
                        count(*) FILTER (
                            WHERE tm.verification_state <> 'VERIFIED'
                               OR m.active_flag IS NOT TRUE
                        ) AS extra_material_review_count,
                        string_agg(
                            m.material_name
                            || CASE
                                WHEN tm.quantity_required IS NOT NULL
                                    THEN ' ' || trim(to_char(tm.quantity_required, 'FM999999990.###'))
                                         || ' ' || tm.quantity_uom
                                ELSE ''
                               END,
                            ', ' ORDER BY m.display_order, m.material_name,
                                tm.setup_task_extra_material_id
                        ) AS extra_material_summary
                    FROM ref.setup_task_extra_material tm
                    JOIN ref.setup_extra_material m
                      ON m.setup_extra_material_id = tm.setup_extra_material_id
                    WHERE tm.setup_task_id = st.setup_task_id
                      AND tm.active_flag
                ) extra ON true
                LEFT JOIN LATERAL (
                    WITH required AS (
                        /* Reusable-origin annual tasks follow the CURRENT reusable
                           prerequisite graph. The 2025 annual baseline snapshot can
                           be stale after Manager prerequisite corrections. */
                        SELECT pst.setup_session_task_id AS prerequisite_setup_session_task_id
                        FROM ref.setup_task_dependency rd
                        LEFT JOIN ops.setup_session_task pst
                          ON pst.setup_session_id = st.setup_session_id
                         AND pst.setup_task_id = rd.prerequisite_setup_task_id
                        WHERE st.task_origin = 'REUSABLE'
                          AND rd.setup_task_id = st.setup_task_id

                        UNION ALL

                        /* Preserve season-only and explicit annual-only edges.
                           Ignore stale REUSABLE_BASELINE copies for reusable tasks. */
                        SELECT ad.prerequisite_setup_session_task_id
                        FROM ops.setup_session_task_dependency ad
                        LEFT JOIN ops.setup_session_task apst
                          ON apst.setup_session_task_id = ad.prerequisite_setup_session_task_id
                        WHERE ad.setup_session_task_id = st.setup_session_task_id
                          AND (
                              st.task_origin = 'SEASON_ONLY'
                              OR (
                                  ad.dependency_origin = 'ANNUAL'
                                  AND NOT EXISTS (
                                      SELECT 1
                                      FROM ref.setup_task_dependency rd
                                      WHERE rd.setup_task_id = st.setup_task_id
                                        AND rd.prerequisite_setup_task_id = apst.setup_task_id
                                  )
                              )
                          )
                    )
                    SELECT
                        count(*) AS prerequisite_count,
                        bool_and(
                            CASE
                                WHEN pst.execution_status = 'COMPLETE' THEN true
                                WHEN pst.linked_work_order_gate
                                     AND pst.linked_work_order_id IS NOT NULL
                                     AND pwo.date_completed IS NOT NULL THEN true
                                ELSE false
                            END
                        ) AS prerequisites_complete
                    FROM required r
                    LEFT JOIN ops.setup_session_task pst
                      ON pst.setup_session_task_id = r.prerequisite_setup_session_task_id
                    LEFT JOIN ops.setup_scheduling_work_order_gate pwo
                      ON pwo.work_order_id = pst.linked_work_order_id
                ) dep ON true
                LEFT JOIN LATERAL (
                    SELECT
                        count(*) FILTER (
                            WHERE wd.day_status <> 'CANCELLED'
                              AND wd.work_date >= (now() AT TIME ZONE 'America/Chicago')::date
                              AND NOT (
                                  wdt.actual_crew_count IS NOT NULL
                                  OR wdt.started_at IS NOT NULL
                                  OR wdt.completed_at IS NOT NULL
                                  OR EXISTS (
                                      SELECT 1
                                      FROM ops.setup_task_progress p2
                                      WHERE p2.setup_work_day_task_id = wdt.setup_work_day_task_id
                                         OR (
                                             p2.setup_work_day_task_id IS NULL
                                             AND p2.setup_work_day_id = wdt.setup_work_day_id
                                             AND p2.setup_session_task_id = wdt.setup_session_task_id
                                             AND p2.shift_code = wdt.shift_code
                                         )
                                  )
                              )
                        ) AS future_assignment_count,
                        count(*) FILTER (
                            WHERE wd.day_status <> 'CANCELLED'
                              AND NOT (
                                  wdt.actual_crew_count IS NOT NULL
                                  OR wdt.started_at IS NOT NULL
                                  OR wdt.completed_at IS NOT NULL
                                  OR EXISTS (
                                      SELECT 1
                                      FROM ops.setup_task_progress p4
                                      WHERE p4.setup_work_day_task_id = wdt.setup_work_day_task_id
                                         OR (
                                             p4.setup_work_day_task_id IS NULL
                                             AND p4.setup_work_day_id = wdt.setup_work_day_id
                                             AND p4.setup_session_task_id = wdt.setup_session_task_id
                                             AND p4.shift_code = wdt.shift_code
                                         )
                                  )
                              )
                        ) AS unworked_assignment_count,
                        count(*) FILTER (
                            WHERE wdt.actual_crew_count IS NOT NULL
                               OR wdt.started_at IS NOT NULL
                               OR wdt.completed_at IS NOT NULL
                               OR EXISTS (
                                   SELECT 1
                                   FROM ops.setup_task_progress p3
                                   WHERE p3.setup_work_day_task_id = wdt.setup_work_day_task_id
                                      OR (
                                          p3.setup_work_day_task_id IS NULL
                                          AND p3.setup_work_day_id = wdt.setup_work_day_id
                                          AND p3.setup_session_task_id = wdt.setup_session_task_id
                                          AND p3.shift_code = wdt.shift_code
                                      )
                               )
                        ) AS historical_assignment_count
                    FROM ops.setup_work_day_task wdt
                    JOIN ops.setup_work_day wd
                      ON wd.setup_work_day_id = wdt.setup_work_day_id
                    WHERE wdt.setup_session_task_id = st.setup_session_task_id
                ) sched ON true
                LEFT JOIN LATERAL (
                    SELECT
                        count(*) AS progress_entries,
                        sum(p.crew_count * p.duration_minutes) AS reported_person_minutes,
                        count(*) FILTER (WHERE p.crew_count IS NULL OR p.duration_minutes IS NULL) AS labor_missing_reports,
                        sum(coalesce(p.completed_quantity, 0)) AS completed_quantity,
                        max(p.percent_complete) AS percent_complete,
                        /* Current full-completion work evidence, one date per annual task. */
                        max(p.performed_on) FILTER (
                            WHERE p.percent_complete = 100
                        ) AS completed_performed_on
                    FROM ops.setup_task_progress p
                    WHERE p.setup_session_task_id = st.setup_session_task_id
                ) progress ON true
                LEFT JOIN LATERAL (
                    SELECT jsonb_build_object(
                        'setup_task_progress_id', p.setup_task_progress_id,
                        'setup_work_day_task_id', p.setup_work_day_task_id,
                        'performed_on', p.performed_on,
                        'percent_complete', p.percent_complete,
                        'progress_note', p.progress_note,
                        'recorded_at', p.recorded_at,
                        'updated_at', p.updated_at,
                        'recorded_by', coalesce(nullif(btrim(concat_ws(' ', a.first_name, a.last_name)), ''), a.email),
                        'updated_by', coalesce(nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email)
                    ) AS evidence
                    FROM ops.setup_task_progress p
                    LEFT JOIN ref.person a ON a.person_id = p.created_by_person_id
                    LEFT JOIN ref.person u ON u.person_id = p.updated_by_person_id
                    WHERE p.setup_session_task_id = st.setup_session_task_id
                    ORDER BY p.performed_on DESC NULLS LAST,
                             p.recorded_at DESC, p.setup_task_progress_id DESC
                    LIMIT 1
                ) latest_report ON true
                WHERE st.setup_session_id = %s
                  AND st.included_flag
                ORDER BY
                    st.planned_order NULLS LAST,
                    rt.baseline_plan_order NULLS LAST,
                    st.setup_session_task_id
                """,
                (session["setup_session_id"],),
            )
            tasks = [dict(row) for row in cur.fetchall()]

            cur.execute(
                """
                SELECT
                    wdt.setup_work_day_task_id,
                    wdt.setup_work_day_id,
                    wd.setup_day_number,
                    wd.work_date::text AS work_date,
                    upper(to_char(wd.work_date, 'Dy')) AS day_of_week,
                    extract(isodow FROM wd.work_date)::integer AS iso_day_of_week,
                    wd.day_status,
                    wdt.setup_session_task_id,
                    wdt.shift_code,
                    wdt.setup_work_day_crew_id,
                    coalesce(c.crew_code, wdt.crew_lane) AS crew_lane,
                    c.crew_number,
                    c.am_planned_crew_count,
                    c.pm_planned_crew_count,
                    wdt.sort_order,
                    wdt.planned_crew_count,
                    wdt.actual_crew_count,
                    coalesce((
                        SELECT sum(p.crew_count * p.duration_minutes)
                        FROM ops.setup_task_progress p
                        WHERE p.setup_work_day_task_id = wdt.setup_work_day_task_id
                           OR (
                               p.setup_work_day_task_id IS NULL
                               AND p.setup_work_day_id = wdt.setup_work_day_id
                               AND p.setup_session_task_id = wdt.setup_session_task_id
                               AND p.shift_code = wdt.shift_code
                           )
                    ), 0)::integer AS actual_person_minutes,
                    (SELECT count(*) FROM ops.setup_task_progress p
                     WHERE p.setup_work_day_task_id = wdt.setup_work_day_task_id
                        OR (p.setup_work_day_task_id IS NULL
                            AND p.setup_work_day_id = wdt.setup_work_day_id
                            AND p.setup_session_task_id = wdt.setup_session_task_id
                            AND p.shift_code = wdt.shift_code))::integer AS work_report_count,
                    (SELECT max(p.percent_complete) FROM ops.setup_task_progress p
                     WHERE p.setup_work_day_task_id = wdt.setup_work_day_task_id
                        OR (p.setup_work_day_task_id IS NULL
                            AND p.setup_work_day_id = wdt.setup_work_day_id
                            AND p.setup_session_task_id = wdt.setup_session_task_id
                            AND p.shift_code = wdt.shift_code)) AS reported_percent_complete,
                    wdt.started_at,
                    wdt.completed_at,
                    wdt.notes,
                    st.task_origin,
                    st.setup_task_id,
                    st.annual_task_name AS task_name,
                    st.annual_task_action_type AS task_action_type,
                    st.annual_stage_id AS stage_id,
                    s.stage_key,
                    s.stage_name,
                    st.annual_lor_scene_id AS lor_scene_id,
                    ls.scene_name,
                    st.annual_normal_crew_min AS normal_crew_min,
                    st.annual_normal_crew_max AS normal_crew_max,
                    st.annual_expected_duration_minutes AS expected_duration_minutes,
                    st.annual_effort_level AS effort_level,
                    st.linked_work_order_id,
                    st.linked_work_order_gate,
                    wo.date_completed AS linked_work_order_completed_at,
                    CASE
                        WHEN wdt.actual_crew_count IS NOT NULL
                          OR wdt.started_at IS NOT NULL
                          OR wdt.completed_at IS NOT NULL
                          OR EXISTS (
                              SELECT 1
                              FROM ops.setup_task_progress p
                              WHERE p.setup_work_day_task_id = wdt.setup_work_day_task_id
                                 OR (
                                     p.setup_work_day_task_id IS NULL
                                     AND p.setup_work_day_id = wdt.setup_work_day_id
                                     AND p.setup_session_task_id = wdt.setup_session_task_id
                                     AND p.shift_code = wdt.shift_code
                                 )
                          )
                        THEN true
                        ELSE false
                    END AS historical_locked
                FROM ops.setup_work_day_task wdt
                JOIN ops.setup_work_day wd
                  ON wd.setup_work_day_id = wdt.setup_work_day_id
                JOIN ops.setup_session_task st
                  ON st.setup_session_task_id = wdt.setup_session_task_id
                LEFT JOIN ops.setup_work_day_crew c
                  ON c.setup_work_day_crew_id = wdt.setup_work_day_crew_id
                LEFT JOIN ref.stage s
                  ON s.stage_id = st.annual_stage_id
                LEFT JOIN ref.lor_scene ls
                  ON ls.lor_scene_id = st.annual_lor_scene_id
                LEFT JOIN ops.setup_scheduling_work_order_gate wo
                  ON wo.work_order_id = st.linked_work_order_id
                WHERE wd.setup_session_id = %s
                ORDER BY
                    wd.setup_day_number,
                    CASE wdt.shift_code
                        WHEN 'MORNING' THEN 1
                        WHEN 'AFTERNOON' THEN 2
                        ELSE 3
                    END,
                    coalesce(c.crew_number, 999999),
                    wdt.sort_order,
                    wdt.setup_work_day_task_id
                """,
                (session["setup_session_id"],),
            )
            assignments = [dict(row) for row in cur.fetchall()]

            cur.execute(
                """
                WITH reusable_current AS (
                    SELECT
                        st.setup_session_task_id,
                        pst.setup_session_task_id AS prerequisite_setup_session_task_id,
                        'REUSABLE_CURRENT'::text AS dependency_origin,
                        rd.dependency_note,
                        rd.sort_order,
                        pt.task_name AS prerequisite_task_name,
                        'REUSABLE'::text AS prerequisite_task_origin,
                        pst.execution_status AS prerequisite_execution_status,
                        pst.linked_work_order_id AS prerequisite_work_order_id,
                        pwo.date_completed AS prerequisite_work_order_completed_at,
                        CASE
                            WHEN pst.execution_status = 'COMPLETE' THEN true
                            WHEN pst.linked_work_order_gate
                                 AND pst.linked_work_order_id IS NOT NULL
                                 AND pwo.date_completed IS NOT NULL THEN true
                            ELSE false
                        END AS prerequisite_complete
                    FROM ops.setup_session_task st
                    JOIN ref.setup_task_dependency rd
                      ON rd.setup_task_id = st.setup_task_id
                    JOIN ref.setup_task pt
                      ON pt.setup_task_id = rd.prerequisite_setup_task_id
                    LEFT JOIN ops.setup_session_task pst
                      ON pst.setup_session_id = st.setup_session_id
                     AND pst.setup_task_id = rd.prerequisite_setup_task_id
                    LEFT JOIN ops.setup_scheduling_work_order_gate pwo
                      ON pwo.work_order_id = pst.linked_work_order_id
                    WHERE st.setup_session_id = %s
                      AND st.task_origin = 'REUSABLE'
                ),
                annual_explicit AS (
                    SELECT
                        ad.setup_session_task_id,
                        ad.prerequisite_setup_session_task_id,
                        ad.dependency_origin,
                        ad.dependency_note,
                        ad.sort_order,
                        pst.annual_task_name AS prerequisite_task_name,
                        pst.task_origin AS prerequisite_task_origin,
                        pst.execution_status AS prerequisite_execution_status,
                        pst.linked_work_order_id AS prerequisite_work_order_id,
                        pwo.date_completed AS prerequisite_work_order_completed_at,
                        CASE
                            WHEN pst.execution_status = 'COMPLETE' THEN true
                            WHEN pst.linked_work_order_gate
                                 AND pst.linked_work_order_id IS NOT NULL
                                 AND pwo.date_completed IS NOT NULL THEN true
                            ELSE false
                        END AS prerequisite_complete
                    FROM ops.setup_session_task_dependency ad
                    JOIN ops.setup_session_task st
                      ON st.setup_session_task_id = ad.setup_session_task_id
                    JOIN ops.setup_session_task pst
                      ON pst.setup_session_task_id = ad.prerequisite_setup_session_task_id
                    LEFT JOIN ops.setup_scheduling_work_order_gate pwo
                      ON pwo.work_order_id = pst.linked_work_order_id
                    WHERE st.setup_session_id = %s
                      AND (
                          st.task_origin = 'SEASON_ONLY'
                          OR (
                              ad.dependency_origin = 'ANNUAL'
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM ref.setup_task_dependency rd
                                  WHERE rd.setup_task_id = st.setup_task_id
                                    AND rd.prerequisite_setup_task_id = pst.setup_task_id
                              )
                          )
                      )
                )
                SELECT * FROM reusable_current
                UNION ALL
                SELECT * FROM annual_explicit
                ORDER BY setup_session_task_id, sort_order,
                         prerequisite_setup_session_task_id NULLS LAST
                """,
                (session["setup_session_id"], session["setup_session_id"]),
            )
            dependencies = [dict(row) for row in cur.fetchall()]
            attach_blocked_successors(tasks, dependencies)

        return {
            "management_metrics": management_metrics(tasks),
            "session": dict(session),
            "work_days": work_days,
            "crews": crews,
            "captain_candidates": captain_candidates,
            "work_orders": work_orders,
            "tasks": tasks,
            "assignments": assignments,
            "dependencies": dependencies,
        }

    def upsert_work_day(
        self,
        *,
        email: str,
        season_year: int,
        work_date: str,
        setup_day_number: int | None,
        status: str,
        weather_note: str | None,
        volunteer_note: str | None,
        notes: str | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.upsert_setup_work_day(
                    %s,%s,%s::date,%s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    season_year,
                    work_date,
                    setup_day_number,
                    status,
                    weather_note,
                    volunteer_note,
                    notes,
                ),
            )
            result = self._one(cur, "Setup work-day command returned no result")
            conn.commit()
            return result

    def add_historical_work_day(
        self,
        *,
        email: str,
        season_year: int,
        work_date: str,
        note: str | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.add_historical_setup_work_day(
                    %s,%s,%s::date,%s
                )
                """,
                (email, season_year, work_date, note),
            )
            result = self._one(cur, "Historical Setup work-day command returned no result")
            conn.commit()
            return result

    def remove_work_day(
        self,
        *,
        email: str,
        work_day_id: int,
        note: str | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.remove_empty_setup_work_day(%s,%s,%s)",
                (email, work_day_id, note),
            )
            result = self._one(cur, "Remove empty Setup work day returned no result")
            conn.commit()
            return result

    def add_crew(self, *, email: str, work_day_id: int) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.add_setup_work_day_crew(%s,%s)",
                (email, work_day_id),
            )
            result = self._one(cur, "Add Setup work-day crew returned no result")
            conn.commit()
            return result

    def add_crew_with_tasks(
        self, *, email: str, work_day_id: int, items: list[dict[str, Any]],
        captain_person_id: int | None = None,
        assignment_shift: str | None = None,
        existing_crew_id: int | None = None,
        staffing_shift: str | None = None,
        am_planned_crew_count: int | None = None,
        pm_planned_crew_count: int | None = None,
    ) -> dict[str, Any]:
        """Create destination crew AND place all tasks in one transaction.

        Reuses the authorized, audited Setup crew/assignment SQL functions.
        If any task cannot move (real progress, duplicate, wrong Session),
        rollback removes the new crew and preserves ALL old placements.
        """
        if existing_crew_id is not None and (
            type(existing_crew_id) is not int or existing_crew_id < 1
            or staffing_shift not in ("MORNING", "AFTERNOON")
            or len(items) != 1
        ):
            raise SetupSchedulingBoardRepositoryError("Choose one task and AM or PM for an existing crew")
        if not (1 <= len(items) <= 25):
            raise SetupSchedulingBoardRepositoryError(
                "Drop one to 25 scheduled or unscheduled tasks into a new crew"
            )
        if assignment_shift is not None and (
            assignment_shift not in ("MORNING", "AFTERNOON")
            or len(items) != 1 or items[0].get("kind") != "assignment"
        ):
            raise SetupSchedulingBoardRepositoryError(
                "Choose AM or PM for one existing assignment"
            )
        if existing_crew_id is not None and staffing_shift != (
            items[0].get("shift") if items[0].get("kind") == "task" else assignment_shift
        ):
            raise SetupSchedulingBoardRepositoryError("Staffing and assignment work periods must match")
        for count in (am_planned_crew_count, pm_planned_crew_count):
            if count is not None and (type(count) is not int or count < 1):
                raise SetupSchedulingBoardRepositoryError(
                    "Crew size must be a whole number of at least 1, or blank if unknown"
                )
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT setup_session_id, day_status FROM ops.setup_work_day "
                "WHERE setup_work_day_id = %s",
                (work_day_id,),
            )
            day = self._one(cur, "Destination Setup workday was not found")
            if str(day["day_status"]).upper() == "CANCELLED":
                raise SetupSchedulingBoardRepositoryError(
                    "Cannot create a crew on a cancelled Setup workday"
                )
            if existing_crew_id is not None:
                # Read current staffing; all writes still use the governed SQL command.
                cur.execute(
                    "SELECT * FROM ops.setup_work_day_crew "
                    "WHERE setup_work_day_crew_id = %s AND setup_work_day_id = %s",
                    (existing_crew_id, work_day_id),
                )
                crew = self._one(cur, "Crew does not belong to the selected Setup day")
                new_crew_id = existing_crew_id
                am = am_planned_crew_count if staffing_shift == "MORNING" else crew["am_planned_crew_count"]
                pm = pm_planned_crew_count if staffing_shift == "AFTERNOON" else crew["pm_planned_crew_count"]
                cur.execute(
                    "SELECT * FROM ops.update_setup_work_day_crew(%s,%s,%s,%s,%s)",
                    (email, new_crew_id, am, pm, crew["captain_person_id"]),
                )
                crew = self._one(cur, "Unable to update crew staffing")
            else:
                cur.execute(
                    "SELECT * FROM ops.add_setup_work_day_crew(%s,%s)",
                    (email, work_day_id),
                )
                crew = self._one(cur, "New Setup workday crew was not created")
                new_crew_id = int(crew["setup_work_day_crew_id"])
                if any(value is not None for value in (captain_person_id, am_planned_crew_count, pm_planned_crew_count)):
                    self._check_captain(cur, captain_person_id)
                    # Preserve Captain identity in the same transaction as crew creation
                    # and assignment moves. Failure rolls back the entire operation.
                    cur.execute(
                        "SELECT * FROM ops.update_setup_work_day_crew(%s,%s,%s,%s,%s)",
                        (email, new_crew_id, am_planned_crew_count, pm_planned_crew_count, captain_person_id),
                    )
                    crew = self._one(cur, "Unable to assign the destination Captain")
            placed = []
            for index, item in enumerate(items):
                kind = item["kind"]
                if kind == "assignment":
                    assignment_id = int(item["id"])
                    # For group moves, rely on the original database AM/PM
                    # assignment, not the shift of the drop destination cell.
                    cur.execute(
                        "SELECT shift_code FROM ops.setup_work_day_task "
                        "WHERE setup_work_day_task_id = %s",
                        (assignment_id,),
                    )
                    original = self._one(
                        cur, "An assignment in the selected group no longer exists"
                    )
                    shift = original["shift_code"]
                    if shift not in ("MORNING", "AFTERNOON"):
                        raise SetupSchedulingBoardRepositoryError(
                            "Legacy All Day assignments require individual review"
                        )
                    # Explicit single-task dialog moves may choose a new work period.
                    # Group/day drops continue to preserve the database shift.
                    shift = assignment_shift or shift
                    cur.execute(
                        "SELECT * FROM ops.update_setup_work_day_assignment("
                        "%s,%s,%s,%s,%s,%s)",
                        (email, assignment_id, work_day_id, shift,
                         new_crew_id, (int(item.get("sort_order", 10)) if existing_crew_id is not None else (index + 1) * 10)),
                    )
                elif kind == "task":
                    session_task_id = int(item["id"])
                    shift = item["shift"]
                    if shift not in ("MORNING", "AFTERNOON"):
                        raise SetupSchedulingBoardRepositoryError(
                            "Choose AM or PM for the newly scheduled task"
                        )
                    cur.execute(
                        "SELECT execution_status, annual_task_action_type "
                        "FROM ops.setup_session_task "
                        "WHERE setup_session_task_id = %s AND setup_session_id = %s",
                        (session_task_id, day["setup_session_id"]),
                    )
                    task = self._one(cur, "Task does not belong to this annual Setup Session")
                    if task["execution_status"] in ("COMPLETE", "DEFERRED") or (
                        task["annual_task_action_type"] == "GATE"
                    ):
                        raise SetupSchedulingBoardRepositoryError(
                            "Completed, deferred and gate tasks cannot be newly scheduled"
                        )
                    cur.execute(
                        "SELECT * FROM ops.create_setup_work_day_assignment("
                        "%s,%s,%s,%s,%s,%s)",
                        (email, work_day_id, session_task_id, shift,
                         new_crew_id, (int(item.get("sort_order", 10)) if existing_crew_id is not None else (index + 1) * 10)),
                    )
                else:
                    raise SetupSchedulingBoardRepositoryError("Unsupported dragged task kind")
                placed.append(dict(self._one(
                    cur, "Atomic crew-and-task placement returned no assignment"
                )))
            conn.commit()
            return {"crew": crew, "assignments": placed}

    @staticmethod
    def _check_captain(cur, captain_id, crew_id=None):
        """Reject stale picker submissions without blocking a staffing-only edit."""
        if captain_id is None:
            return
        cur.execute("""
            SELECT 1 FROM ref.schedule_captain_ids() WHERE person_id=%s
            UNION ALL
            SELECT 1 FROM ops.setup_work_day_crew
            WHERE setup_work_day_crew_id=%s AND captain_person_id=%s
        """, (captain_id, crew_id, captain_id))
        if not cur.fetchone():
            raise SetupSchedulingBoardRepositoryError("Select a current Captain candidate or TBD")

    def update_crew(
        self,
        *,
        email: str,
        crew_id: int,
        am_planned_crew_count: int | None,
        pm_planned_crew_count: int | None,
        captain_person_id: int | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            self._check_captain(cur, captain_person_id, crew_id)
            cur.execute(
                "SELECT * FROM ops.update_setup_work_day_crew(%s,%s,%s,%s,%s)",
                (
                    email,
                    crew_id,
                    am_planned_crew_count,
                    pm_planned_crew_count,
                    captain_person_id,
                ),
            )
            result = self._one(cur, "Update Setup work-day crew returned no result")
            conn.commit()
            return result

    def remove_crew(self, *, email: str, crew_id: int) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.remove_setup_work_day_crew(%s,%s)",
                (email, crew_id),
            )
            result = self._one(cur, "Remove Setup work-day crew returned no result")
            conn.commit()
            return result

    def create_assignment(
        self,
        *,
        email: str,
        work_day_id: int,
        session_task_id: int,
        shift: str,
        crew_id: int,
        sort_order: int,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.create_setup_work_day_assignment(
                    %s,%s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    work_day_id,
                    session_task_id,
                    shift,
                    crew_id,
                    sort_order,
                ),
            )
            result = self._one(cur, "Setup assignment command returned no result")
            conn.commit()
            return result

    def update_assignment(
        self,
        *,
        email: str,
        assignment_id: int,
        work_day_id: int,
        shift: str,
        crew_id: int,
        sort_order: int,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.update_setup_work_day_assignment(
                    %s,%s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    assignment_id,
                    work_day_id,
                    shift,
                    crew_id,
                    sort_order,
                ),
            )
            result = self._one(cur, "Setup assignment update returned no result")
            conn.commit()
            return result

    def bulk_reschedule_unworked(
        self, *, email: str, work_day_id: int, crew_id: int,
        assignment_ids: list[int]
    ) -> list[dict[str, Any]]:
        """All-or-nothing Manager move of no-work occurrences into one crew.

        Existing ops.update_setup_work_day_assignment enforces actual-work
        locks and writes an actor-stamped ASSIGNMENT_MOVED event (migration 069)
        inside the same transaction. Original AM/PM shifts are preserved.
        """
        if not (1 <= len(assignment_ids) <= 25):
            raise SetupSchedulingBoardRepositoryError(
                "Select one to 25 unworked assignments to reschedule"
            )
        if len(assignment_ids) != len(set(assignment_ids)):
            raise SetupSchedulingBoardRepositoryError("Duplicate assignment IDs are not allowed")
        moved = []
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            for index, assignment_id in enumerate(assignment_ids):
                cur.execute(
                    "SELECT shift_code FROM ops.setup_work_day_task "
                    "WHERE setup_work_day_task_id = %s",
                    (assignment_id,),
                )
                row = self._one(cur, "An assignment no longer exists")
                shift = str(row["shift_code"])
                if shift not in ("MORNING","AFTERNOON"):
                    raise SetupSchedulingBoardRepositoryError(
                        "Legacy All Day assignments require individual review"
                    )
                cur.execute(
                    "SELECT * FROM ops.update_setup_work_day_assignment("
                    "%s,%s,%s,%s,%s,%s)",
                    (email,assignment_id,work_day_id,shift,crew_id,(index + 1)*10),
                )
                moved.append(dict(self._one(cur, "Workday reassignment failed")))
            conn.commit()
        return moved

    def remove_assignment(self, *, email: str, assignment_id: int) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.remove_setup_work_day_assignment(%s,%s)",
                (email, assignment_id),
            )
            result = self._one(cur, "Setup assignment removal returned no result")
            conn.commit()
            return result

    def create_season_task(
        self,
        *,
        email: str,
        season_year: int,
        task_name: str,
        stage_id: int | None,
        scene_id: int | None,
        action_type: str,
        planned_order: int | None,
        crew_min: int | None,
        crew_max: int | None,
        expected_duration_minutes: int | None,
        effort_level: str | None,
        completion_point: str | None,
        readiness_note: str | None,
        weather_note: str | None,
        linked_work_order_id: int | None,
        linked_work_order_gate: bool,
        annual_notes: str | None,
        prerequisite_session_task_id: int | None,
        downstream_session_task_id: int | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.create_setup_season_task(
                    %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    season_year,
                    task_name,
                    stage_id,
                    scene_id,
                    action_type,
                    planned_order,
                    crew_min,
                    crew_max,
                    expected_duration_minutes,
                    effort_level,
                    completion_point,
                    readiness_note,
                    weather_note,
                    linked_work_order_id,
                    linked_work_order_gate,
                    annual_notes,
                ),
            )
            result = self._one(cur, "Season-only Setup task command returned no result")
            session_task_id = int(result["setup_session_task_id"])

            if prerequisite_session_task_id is not None:
                cur.execute(
                    "SELECT * FROM ops.set_setup_session_task_dependency(%s,%s,%s,%s,%s)",
                    (email, session_task_id, prerequisite_session_task_id, None, True),
                )
                self._one(cur, "Annual Setup prerequisite command returned no result")

            if downstream_session_task_id is not None:
                cur.execute(
                    "SELECT * FROM ops.set_setup_session_task_dependency(%s,%s,%s,%s,%s)",
                    (email, downstream_session_task_id, session_task_id, None, True),
                )
                self._one(cur, "Annual Setup downstream command returned no result")

            conn.commit()
            return result

    def delete_season_task(
        self,
        *,
        email: str,
        session_task_id: int,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.delete_unworked_setup_season_task(%s,%s)",
                (email, session_task_id),
            )
            result = self._one(cur, "Season-only Setup task delete returned no result")
            conn.commit()
            return result

    def update_annual_task(
        self,
        *,
        email: str,
        session_task_id: int,
        task_name: str,
        stage_id: int | None,
        scene_id: int | None,
        action_type: str,
        crew_min: int | None,
        crew_max: int | None,
        expected_duration_minutes: int | None,
        effort_level: str | None,
        completion_point: str | None,
        readiness_note: str | None,
        weather_note: str | None,
        linked_work_order_id: int | None,
        linked_work_order_gate: bool,
        annual_notes: str | None,
        previous_prerequisite_session_task_id: int | None,
        prerequisite_session_task_id: int | None,
        previous_downstream_session_task_id: int | None,
        downstream_session_task_id: int | None,
        planned_order: int | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT task_origin
                FROM ops.setup_session_task
                WHERE setup_session_task_id = %s
                """,
                (session_task_id,),
            )
            target = self._one(cur, "Season-only Setup task was not found")
            if target["task_origin"] != "SEASON_ONLY":
                raise SetupSchedulingBoardRepositoryError(
                    "Season-task editor can only update season-only annual work."
                )

            cur.execute(
                """
                SELECT * FROM ops.update_setup_annual_task_definition(
                    %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    session_task_id,
                    task_name,
                    stage_id,
                    scene_id,
                    action_type,
                    crew_min,
                    crew_max,
                    expected_duration_minutes,
                    effort_level,
                    completion_point,
                    readiness_note,
                    weather_note,
                    linked_work_order_id,
                    linked_work_order_gate,
                    annual_notes,
                ),
            )
            result = self._one(cur, "Annual Setup task update returned no result")

            def set_edge(dependent_id: int, prerequisite_id: int, active: bool) -> None:
                cur.execute(
                    "SELECT * FROM ops.set_setup_session_task_dependency(%s,%s,%s,%s,%s)",
                    (email, dependent_id, prerequisite_id, None, active),
                )
                self._one(cur, "Annual Setup dependency command returned no result")

            if (
                previous_prerequisite_session_task_id is not None
                and previous_prerequisite_session_task_id != prerequisite_session_task_id
            ):
                set_edge(session_task_id, previous_prerequisite_session_task_id, False)
            if (
                prerequisite_session_task_id is not None
                and prerequisite_session_task_id != previous_prerequisite_session_task_id
            ):
                set_edge(session_task_id, prerequisite_session_task_id, True)

            if (
                previous_downstream_session_task_id is not None
                and previous_downstream_session_task_id != downstream_session_task_id
            ):
                set_edge(previous_downstream_session_task_id, session_task_id, False)
            if (
                downstream_session_task_id is not None
                and downstream_session_task_id != previous_downstream_session_task_id
            ):
                set_edge(downstream_session_task_id, session_task_id, True)

            if planned_order is not None:
                cur.execute(
                    "SELECT * FROM ops.set_setup_session_task_planned_order(%s,%s,%s,%s)",
                    (email, session_task_id, planned_order, "Season-only Work Order/gate placement"),
                )
                self._one(cur, "Setup planned-order command returned no result")

            conn.commit()
            return result

    def update_planning_info(
        self,
        *,
        email: str,
        session_task_id: int,
        crew_min: int | None,
        crew_max: int | None,
        expected_duration_minutes: int | None,
        effort_level: str | None,
        readiness_note: str | None,
        weather_note: str | None,
        completion_point: str | None,
        reusable_notes: str | None,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.update_setup_scheduling_task_planning_info(
                    %s,%s,%s,%s,%s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    session_task_id,
                    crew_min,
                    crew_max,
                    expected_duration_minutes,
                    effort_level,
                    readiness_note,
                    weather_note,
                    completion_point,
                ),
            )
            result = self._one(cur, "Scheduling planning-info update returned no result")

            # Reusable Notes are durable Catalog knowledge. Reuse the existing
            # governed ref.update_setup_task() command instead of adding broad
            # table DML or a second notes authority.
            if result.get("task_origin") == "REUSABLE":
                cur.execute(
                    """
                    SELECT task_name, stage_id, task_action_type, display_order,
                           active_flag, normal_crew_min, normal_crew_max,
                           expected_duration_minutes, completion_point,
                           readiness_note, weather_note
                    FROM ref.setup_task
                    WHERE setup_task_id = %s
                    """,
                    (result["setup_task_id"],),
                )
                current = self._one(cur, "Reusable Setup task was not found")
                cur.execute(
                    """
                    SELECT * FROM ref.update_setup_task(
                        %s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s
                    )
                    """,
                    (
                        email,
                        result["setup_task_id"],
                        current["task_name"],
                        current["stage_id"],
                        current["task_action_type"],
                        current["display_order"],
                        current["active_flag"],
                        current["normal_crew_min"],
                        current["normal_crew_max"],
                        current["expected_duration_minutes"],
                        current["completion_point"],
                        current["readiness_note"],
                        current["weather_note"],
                        reusable_notes,
                    ),
                )
                self._one(cur, "Reusable Notes update returned no result")

            conn.commit()
            return result

    def promote_crew_captain_to_task(
        self,
        *,
        email: str,
        session_task_id: int,
        crew_id: int,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.add_setup_crew_captain_to_reusable_task(%s,%s,%s)",
                (email, session_task_id, crew_id),
            )
            result = self._one(cur, "Crew Captain knowledge update returned no result")
            conn.commit()
            return result

    def set_annual_hold(
        self,
        *,
        email: str,
        session_task_id: int,
        ready: bool,
        readiness_note: str | None,
    ) -> dict[str, Any]:
        """Update annual-only readiness through the governed database command."""
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.set_setup_annual_hold(%s,%s,%s,%s)",
                (email, session_task_id, ready, readiness_note),
            )
            result = self._one(cur, "Annual Setup readiness command returned no result")
            conn.commit()
            return result

    def reconcile_season_task_placement(
        self,
        *,
        email: str,
        session_task_id: int,
        previous_prerequisite_session_task_id: int | None,
        prerequisite_session_task_id: int | None,
        previous_downstream_session_task_id: int | None,
        downstream_session_task_id: int | None,
        planned_order: int | None,
    ) -> dict[str, Any]:
        """Atomically reposition one season-only task while preserving unrelated annual edges."""
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT setup_session_id, task_origin
                FROM ops.setup_session_task
                WHERE setup_session_task_id = %s
                """,
                (session_task_id,),
            )
            target = self._one(cur, "Season-only Setup task was not found")
            if target["task_origin"] != "SEASON_ONLY":
                raise SetupSchedulingBoardRepositoryError(
                    "Season-task placement editor can only reposition season-only annual work."
                )

            def set_edge(
                dependent_id: int,
                prerequisite_id: int,
                active: bool,
            ) -> None:
                cur.execute(
                    """
                    SELECT * FROM ops.set_setup_session_task_dependency(
                        %s,%s,%s,%s,%s
                    )
                    """,
                    (email, dependent_id, prerequisite_id, None, active),
                )
                self._one(cur, "Annual Setup dependency command returned no result")

            if (
                previous_prerequisite_session_task_id is not None
                and previous_prerequisite_session_task_id != prerequisite_session_task_id
            ):
                set_edge(
                    session_task_id,
                    previous_prerequisite_session_task_id,
                    False,
                )
            if (
                prerequisite_session_task_id is not None
                and prerequisite_session_task_id != previous_prerequisite_session_task_id
            ):
                set_edge(
                    session_task_id,
                    prerequisite_session_task_id,
                    True,
                )

            if (
                previous_downstream_session_task_id is not None
                and previous_downstream_session_task_id != downstream_session_task_id
            ):
                set_edge(
                    previous_downstream_session_task_id,
                    session_task_id,
                    False,
                )
            if (
                downstream_session_task_id is not None
                and downstream_session_task_id != previous_downstream_session_task_id
            ):
                set_edge(
                    downstream_session_task_id,
                    session_task_id,
                    True,
                )

            if planned_order is not None:
                cur.execute(
                    "SELECT * FROM ops.set_setup_session_task_planned_order(%s,%s,%s,%s)",
                    (
                        email,
                        session_task_id,
                        planned_order,
                        "Season-only Work Order/gate placement",
                    ),
                )
                self._one(cur, "Setup planned-order command returned no result")

            conn.commit()
            return {
                "setup_session_task_id": session_task_id,
                "prerequisite_setup_session_task_id": prerequisite_session_task_id,
                "downstream_setup_session_task_id": downstream_session_task_id,
                "planned_order": planned_order,
            }

    def set_readiness(
        self,
        *,
        email: str,
        session_task_id: int,
        ready: bool,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                "SELECT * FROM ops.set_setup_annual_task_readiness(%s,%s,%s)",
                (email, session_task_id, ready),
            )
            result = self._one(cur, "Annual Setup readiness command returned no result")
            conn.commit()
            return result

    def set_dependency(
        self,
        *,
        email: str,
        session_task_id: int,
        prerequisite_session_task_id: int,
        note: str | None,
        active: bool,
    ) -> dict[str, Any]:
        with self.write_connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT * FROM ops.set_setup_session_task_dependency(
                    %s,%s,%s,%s,%s
                )
                """,
                (
                    email,
                    session_task_id,
                    prerequisite_session_task_id,
                    note,
                    active,
                ),
            )
            result = self._one(cur, "Annual Setup dependency command returned no result")
            conn.commit()
            return result


    def takedown_board(self, year: int, *, catalog: bool = False) -> dict[str, Any]:
        """#423: keep reusable knowledge distinct from the selected year's plan."""
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("""
                SELECT setup_session_id, season_year, session_status
                FROM ops.setup_session WHERE season_year=%s
            """, (year,))
            session = cur.fetchone()
            cur.execute("""
                SELECT s.stage_id,s.stage_name, count(t.setup_task_id) AS source_count
                FROM ref.stage s LEFT JOIN ref.setup_task t ON t.stage_id=s.stage_id AND t.active_flag
                GROUP BY s.stage_id,s.stage_name ORDER BY s.stage_name
            """)
            stages = [dict(row) for row in cur.fetchall()]
            cur.execute("""
                SELECT person_id,display_name FROM ref.setup_captain_person_list()
                JOIN ref.schedule_captain_ids() USING (person_id)
                ORDER BY display_name,person_id
            """)
            captains = [dict(row) for row in cur.fetchall()]
            cur.execute("""
                SELECT coalesce(l.resources,'[]'::jsonb) AS resources,
                       coalesce(d.prerequisites,'[]'::jsonb) AS prerequisites,
                       t.task_id,t.task_name,t.stage_id,s.stage_name,t.phase,t.staffing_class,t.instructions,
                       t.crew,t.minutes,t.equipment,t.active,t.revision,t.material_explicit,
                       pm.material_explicit AS issued_material_explicit,
                       coalesce(p.revision,0) AS plan_revision,p.scheduled,p.task_snapshot,p.shift_position,
                       to_char(p.work_date,'YYYY-MM-DD') AS work_date,p.shift,
                       to_char(p.delivery_date,'YYYY-MM-DD') AS delivery_date,p.captain_person_id,
                       nullif(btrim(concat_ws(' ',cp.first_name,cp.last_name)), '') AS captain_display_name
                FROM ref.takedown_task t JOIN ref.stage s USING(stage_id)
                LEFT JOIN ref.takedown_resource_list l USING(task_id)
                LEFT JOIN ref.takedown_prerequisite_list d USING(task_id)
                LEFT JOIN ops.takedown_plan p ON p.task_id=t.task_id AND p.setup_session_id=%s
                LEFT JOIN ops.takedown_plan_material pm ON pm.setup_session_id=p.setup_session_id AND pm.task_id=p.task_id
                LEFT JOIN ref.person cp ON cp.person_id=p.captain_person_id
                ORDER BY s.stage_name,t.catalog_position,t.phase='PANELS',t.phase<>'CORDS',t.task_name,t.task_id
            """, (session["setup_session_id"] if session else None,))
            tasks = [dict(row) for row in cur.fetchall()]
            sid = session["setup_session_id"] if session else None
            cur.execute("SELECT * FROM ops.takedown_staff WHERE setup_session_id=%s", (sid,))
            staffing = {(str(r["work_date"]),r["shift"],r["captain_key"]):r for r in cur.fetchall()}
            cur.execute("""
                SELECT task_id,report_id,actual_date::text,actual_crew,minutes,percent_done,notes,reporter_name,
                       work_date::text,shift,captain_person_id,reported_at::text
                FROM ops.takedown_report WHERE setup_session_id=%s ORDER BY report_id
            """,(sid,))
            reports = {}
            for row in cur.fetchall():
                reports.setdefault(row["task_id"], []).append(dict(row))
            cur.execute("""
                SELECT r.task_id,r.container_id,k.description,k.kit,k.expected,k.seen,k.holds,k.issue,k.pickup_spot,
                       k.kit_confirmed,k.state,k.revision,k.accurate,k.bulk_groups,k.bulk_count_evidence,location.recorded_stage_id,
                       coalesce((SELECT jsonb_agg(jsonb_build_object('stage_id',g.stage_id,
                           'stage_name',g.stage_name,'display_ids',g.display_ids) ORDER BY g.stage_name,g.stage_id)
                         FROM ops.takedown_pack_groups g WHERE g.container_id=r.container_id),'[]'::jsonb) AS pack_groups,
                       EXISTS (SELECT 1 FROM ops.setup_movement_event e
                         WHERE e.setup_session_id=r.setup_session_id AND e.container_id=r.container_id
                         AND e.event_type='CONTAINER_MOVE'
                         AND split_part(e.notes,' | ',1)='TAKEDOWN'
                         AND split_part(e.notes,' | ',2)='TRAILER_LOAD'
                         AND split_part(e.notes,' | ',3)=k.revision::text) AS trailer_loaded,
                       EXISTS (SELECT 1 FROM ops.setup_movement_event e
                         WHERE e.setup_session_id=r.setup_session_id AND e.container_id=r.container_id
                         AND e.event_type='CONTAINER_MOVE'
                         AND split_part(e.notes,' | ',1)='TAKEDOWN'
                         AND split_part(e.notes,' | ',2)='WORKSHOP_RECEIPT'
                         AND split_part(e.notes,' | ',3)=k.revision::text) AS workshop_received,
                       EXISTS (SELECT 1 FROM ops.setup_movement_event e
                         WHERE e.setup_session_id=r.setup_session_id AND e.container_id=r.container_id
                         AND e.event_type='CONTAINER_MOVE'
                         AND starts_with(e.notes,'TAKEDOWN | TRAILER_LOAD | ' || k.revision::text ||
                           ' | UNVERIFIED | Inventory review required | ')) AS unverified_load,
                       ((k.state='READY' AND k.accurate AND k.pickup_spot IS NOT NULL)
                         OR (k.issue IS NULL AND k.holds='[]'::jsonb AND cardinality(k.expected_ids)>0 AND EXISTS (
                           SELECT 1 FROM ops.setup_movement_event e
                           WHERE e.setup_session_id=r.setup_session_id AND e.container_id=r.container_id
                             AND e.event_type='CONTAINER_MOVE'
                             AND e.notes='TAKEDOWN | TRAILER_LOAD | ' || k.revision::text ||
                               ' | VERIFIED | ' || array_to_string(k.expected_ids,',')))
) AS ready,
                       ARRAY(SELECT jsonb_build_object('id',d.display_id,'name',d.display_name,'home',d.container_id)
                         FROM ref.display d WHERE d.display_id=ANY(k.seen) AND NOT d.display_id=ANY(k.expected_ids)) AS unexpected
                FROM ops.takedown_required r LEFT JOIN ops.takedown_pack_status k USING(setup_session_id,container_id)
                LEFT JOIN ops.takedown_recorded_stage location USING(setup_session_id,container_id)
                WHERE r.setup_session_id=%s ORDER BY r.task_id,r.container_id
            """,(sid,))
            units = {}
            for row in cur.fetchall():
                units.setdefault(row["task_id"], []).append(dict(row))
            # Match the season's Setup assignments, including unscheduled stops.
            # Preserve ambiguous mappings so operators never get a guessed route.
            cur.execute("""
                SELECT display_id,stage_id,stage_name FROM ops.takedown_display_stages
                WHERE setup_session_id=%s ORDER BY stage_name,stage_id
            """, (sid,))
            assignments = {}
            for row in cur.fetchall():
                assignments.setdefault(row["display_id"], []).append(dict(row))
            for group in units.values():
                for unit in group:
                    for display in unit.get("expected") or []:
                        display["stages"] = assignments.get(display["id"], [])
            # Inventory-review observations must remain discoverable even
            # for unscheduled units and after Workshop receipt.
            cur.execute("""
                SELECT DISTINCT ON (e.container_id) e.container_id,c.description,e.occurred_at::text,
                       split_part(e.notes,' | ',6) AS count_evidence
                FROM ops.setup_movement_event e JOIN ref.container c USING(container_id)
                WHERE e.setup_session_id=%s AND e.event_type='CONTAINER_MOVE'
                  AND split_part(e.notes,' | ',1)='TAKEDOWN'
                  AND split_part(e.notes,' | ',2)='TRAILER_LOAD'
                  AND split_part(e.notes,' | ',4)='UNVERIFIED'
                  AND split_part(e.notes,' | ',5)='Inventory review required'
                ORDER BY e.container_id,e.setup_movement_event_id DESC
            """,(sid,))
            inventory_review = [dict(row) for row in cur.fetchall()]
            # A trailer is discoverable even before any task has been scheduled.
            cur.execute("""
                SELECT c.container_id,c.description,
                       coalesce(k.seen,'{}'::integer[]) AS seen,
                       coalesce(k.holds,'[]'::jsonb) AS holds,
                       coalesce(k.state,'NEW') AS state,k.issue,
                       coalesce((SELECT jsonb_agg(jsonb_build_object(
                           'stage_id',g.stage_id,'stage_name',g.stage_name,'display_ids',g.display_ids,
                           'displays',(SELECT jsonb_agg(jsonb_build_object('id',d.display_id,'name',d.display_name)
                                                     ORDER BY d.display_id)
                                       FROM ref.display d WHERE d.display_id=ANY(g.display_ids)))
                           ORDER BY g.stage_name,g.stage_id)
                         FROM ops.takedown_pack_groups g WHERE g.container_id=c.container_id),'[]'::jsonb) AS pack_groups
                FROM ops.takedown_group_pack_units c
                LEFT JOIN ops.takedown_pack_status k ON k.container_id=c.container_id AND k.setup_session_id=%s
                ORDER BY c.container_id
            """, (sid,))
            group_trailers = [dict(row) for row in cur.fetchall()]
            catalog_units = {}
            cur.execute("""
                SELECT r.task_id,r.container_id,c.description,c.container_type_id=2 AS kit
                FROM ops.takedown_catalog_required r LEFT JOIN ref.container c USING(container_id)
                WHERE r.setup_session_id=%s ORDER BY r.task_id,r.container_id
            """, (sid,))
            for row in cur.fetchall():
                catalog_units.setdefault(row["task_id"], []).append(dict(row))
            material_options, stage_materials, setup_tasks, automatic_units, stage_gaps = [], {}, {}, {}, {}
            if catalog:
                # Only the Manager catalog loads the full selectable physical inventory.
                cur.execute("""
                    SELECT c.container_id,c.description,c.container_type_id=2 AS kit,
                           EXISTS (SELECT FROM ref.display d JOIN ref.display_status st USING(display_status_id)
                             WHERE d.container_id=c.container_id AND upper(st.display_status_name)='ACTIVE') AS has_manifest
                    FROM ref.container c ORDER BY c.container_id
                """)
                material_options = [dict(row) for row in cur.fetchall()]
                cur.execute("""
                    SELECT t.task_id,l.container_id,c.description,c.container_type_id=2 AS kit
                    FROM ops.takedown_stage_material l LEFT JOIN ref.container c USING(container_id)
                    JOIN ref.takedown_task t ON t.stage_id=l.stage_id
                      AND t.phase=CASE WHEN c.container_type_id=2 THEN 'CORDS' ELSE 'PANELS' END
                    WHERE l.setup_session_id=%s ORDER BY t.task_id,l.container_id
                """, (sid,))
                for row in cur.fetchall():
                    automatic_units.setdefault(row["task_id"], []).append(dict(row))
                cur.execute("""
                    SELECT stage_id,container_id FROM ops.takedown_stage_material
                    WHERE setup_session_id=%s ORDER BY stage_id,container_id
                """, (sid,))
                for row in cur.fetchall():
                    stage_materials.setdefault(takedown_stage_key(row["stage_id"]), []).append(row["container_id"])
                cur.execute("""
                    SELECT t.stage_id,t.setup_task_id,t.task_name,t.requires_display_material
                    FROM ref.setup_task t JOIN ops.setup_session_task a USING(setup_task_id)
                    WHERE a.setup_session_id=%s AND a.included_flag AND t.active_flag
                    ORDER BY t.stage_id,t.setup_task_id
                """, (sid,))
                for row in cur.fetchall():
                    setup_tasks.setdefault(takedown_stage_key(row["stage_id"]), []).append(dict(row))
                # Name the actual missing or multiply assigned Displays; do not
                # silently convert ambiguity to a material destination.
                cur.execute("""
                    WITH counts AS (
                        SELECT display_id,count(DISTINCT stage_id) AS stage_count
                        FROM ops.takedown_display_stages WHERE setup_session_id=%s GROUP BY display_id
                    )
                    SELECT a.stage_id,d.display_id,d.display_name,d.container_id,c.stage_count
                    FROM ops.takedown_display_stages a JOIN counts c USING(display_id)
                    JOIN ref.display d USING(display_id) JOIN ref.display_status st USING(display_status_id)
                    WHERE a.setup_session_id=%s AND upper(st.display_status_name)='ACTIVE'
                      AND (d.container_id IS NULL OR c.stage_count>1)
                    ORDER BY a.stage_id,d.display_name,d.display_id
                """, (sid,sid))
                for row in cur.fetchall():
                    stage_gaps.setdefault(takedown_stage_key(row["stage_id"]), []).append(dict(row))
            for task in tasks:
                task["catalog_units"] = catalog_units.get(task["task_id"], [])
                if catalog:
                    task["automatic_units"] = automatic_units.get(task["task_id"], [])
                key = (task["work_date"],task["shift"],task["captain_person_id"] or 0)
                staff = staffing.get(key,{}) if task["staffing_class"]=="GENERAL" else {}
                task.update(planned_count=staff.get("headcount"),staff_revision=staff.get("revision",0),
                            reports=reports.get(task["task_id"],[]),units=units.get(task["task_id"],[]))
                takedown_completion(task)
            return dict(session=session,stages=stages,captains=captains,tasks=tasks,
                        material_catalog_loaded=catalog,material_options=material_options,stage_materials=stage_materials,
                        setup_tasks=setup_tasks,stage_gaps=stage_gaps,group_trailers=group_trailers,inventory_review=inventory_review,
                        staffing=[dict(day=day,shift=shift,captain=key,count=r["headcount"],revision=r["revision"])
                                  for (day,shift,key),r in staffing.items()])

    def takedown_field(self, email: str, year: int, data: dict) -> None:
        """Bind the authenticated operator and exact assignment at the database boundary."""
        from psycopg2.extras import Json
        with self.write_connect() as conn, conn.cursor() as cur:
            if data.get("container_id"):
                cur.execute("SELECT pg_advisory_xact_lock(%s::integer,0)", (-year,))
            # Serialize a pending park scan with the loader's final verification.
            # A stale tablet must not overwrite the revision that identifies a loaded unit.
            if data.get("action") not in ("REPORT","STAFF","REOPEN") and data.get("container_id"):
                cid = data["container_id"]
                cur.execute("SELECT pg_advisory_xact_lock(%s::integer,%s::integer)",(-year,cid))
                cur.execute("""SELECT 1 FROM ops.setup_session s
                    JOIN ops.setup_movement_event e USING(setup_session_id)
                    WHERE s.season_year=%s AND e.container_id=%s AND e.event_type='CONTAINER_MOVE'
                    AND split_part(e.notes,' | ',1)='TAKEDOWN'
                    AND split_part(e.notes,' | ',2)='TRAILER_LOAD'
                    AND split_part(e.notes,' | ',3)=%s::integer::text
                    AND split_part(e.notes,' | ',4) IN ('VERIFIED','UNVERIFIED')
                    LIMIT 1""",(year,cid,data.get("check_revision")))
                if cur.fetchone():
                    raise SetupSchedulingBoardRepositoryError("Recorded on trailer. Refresh before continuing.")
            if data.get("action") == "CAPTAIN_COUNT":
                cur.execute("SELECT ops.takedown_captain_count(%s,%s,%s::jsonb)", (email,year,Json(data)))
            elif data.get("action") == "REPORT_UNSCHEDULED_NETWORK":
                cur.execute("SELECT ops.report_takedown_unscheduled_network(%s,%s,%s::jsonb)",
                            (email,year,Json(data)))
            elif data.get("action") == "GROUP_CONFIRM":
                cur.execute("SELECT ops.takedown_confirm_groups(%s,%s,%s::jsonb)", (email,year,Json(data)))
            elif data.get("action") == "SCAN":
                cur.execute("SELECT ops.takedown_scan_display(%s,%s,%s::jsonb,true)", (email,year,Json(data)))
            else:
                cur.execute("SELECT ops.takedown_field(%s,%s,%s::jsonb)",(email,year,Json(data)))
            conn.commit()



    def plan_takedown(self, email: str, year: int, data: dict) -> None:
        """All writes go through the Manager command, never direct table DML."""
        from psycopg2.extras import Json
        with self.write_connect() as conn, conn.cursor() as cur:
            if data.get("action") == "CATALOG_ORDER":
                cur.execute("SELECT ops.order_takedown_catalog(%s,%s,%s::jsonb)", (email,year,Json(data)))
            elif data.get("action") in ("CREATE","EDIT","SCHEDULE","REVIEW_MATERIALS"):
                cur.execute("SELECT ops.plan_takedown_materials(%s,%s,%s::jsonb)", (email,year,Json(data)))
            elif data.get("action") == "PREREQUISITES":
                cur.execute("SELECT ops.plan_takedown_resources(%s,%s,%s::jsonb)", (email,year,Json(data)))
            else:
                cur.execute("SELECT ops.plan_takedown(%s,%s,%s::jsonb)", (email,year,Json(data)))
            conn.commit()

    def takedown_materials(self, year: int, *, manager: bool = False, inquiry: bool = False) -> dict[str, Any]:
        """#423 material demand. Never borrow Setup's manual requests or treat Home as a scan."""
        with self.connect() as conn, conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute("SELECT setup_session_id,season_year,session_status FROM ops.setup_session WHERE season_year=%s", (year,))
            session = cur.fetchone()
            if not session or (inquiry and session["session_status"] in ("COMPLETE", "HISTORICAL_VERIFICATION")):
                return dict(session=None,items=[],stages=[])
            sid = session["setup_session_id"]
            cur.execute("SELECT stage_id,stage_name FROM ref.stage ORDER BY stage_name")
            stages = [dict(row) for row in cur.fetchall()]
            cur.execute("""
                SELECT c.container_id,c.description,c.container_type_id,c.location_code,
                       cs.current_stage_id,s.stage_name AS current_stage,cs.current_location_note,
                       cs.movement_status,cs.last_movement_at,
                       (ev.event_type='CONTAINER_MOVE' AND split_part(ev.notes,' | ',2)='PARK_STAGING'
                        AND split_part(ev.notes,' | ',1)='TAKEDOWN') AS park_staging,
                       (ev.event_type='PICKED' AND ev.notes='TAKEDOWN | WORKSHOP_PICK') AS takedown_pick,
                       coalesce(o.revision,0) AS revision,o.active AS manual,o.stage_id,
                       CASE WHEN o.active AND o.revision=1 THEN to_jsonb(o)->>'scan_picker_name' END AS scan_picker_name,
                       to_char(o.delivery_date,'YYYY-MM-DD') AS delivery_date,
                       to_char(o.needed_date,'YYYY-MM-DD') AS needed_date,o.reason
                FROM ref.container c
                LEFT JOIN ops.setup_container_state cs ON cs.container_id=c.container_id AND cs.setup_session_id=%s
                LEFT JOIN ref.stage s ON s.stage_id=cs.current_stage_id
                LEFT JOIN ops.setup_movement_event ev ON ev.setup_movement_event_id=cs.last_movement_event_id
                  AND ev.setup_session_id=cs.setup_session_id AND ev.container_id=c.container_id
                LEFT JOIN ops.takedown_override o ON o.container_id=c.container_id AND o.setup_session_id=%s
                ORDER BY c.container_id
            """,(sid,sid))
            units = [dict(row) for row in cur.fetchall()]
            # The same effective requirement view drives Pack, completion and demand.
            # Keep unassigned Stage links visible in manager filtering without
            # turning them into scheduled stops or inventing a physical pick.
            cur.execute("""
                WITH required AS (
                    SELECT r.container_id,t.stage_id,p.task_snapshot->>'task_name' AS reason,
                           to_char(p.delivery_date,'YYYY-MM-DD') AS delivery_date,
                           to_char(p.work_date,'YYYY-MM-DD') AS needed_date
                    FROM ops.takedown_required r JOIN ref.takedown_task t USING(task_id)
                    LEFT JOIN ops.takedown_plan p ON p.task_id=r.task_id
                      AND p.setup_session_id=r.setup_session_id AND p.scheduled
                    WHERE r.setup_session_id=%s AND r.container_id IS NOT NULL
                )
                SELECT * FROM required
                UNION ALL
                SELECT l.container_id,l.stage_id,NULL,NULL,NULL
                FROM ops.takedown_stage_material l WHERE l.setup_session_id=%s AND l.container_id IS NOT NULL
                  AND NOT EXISTS (SELECT FROM required r WHERE r.container_id=l.container_id AND r.stage_id=l.stage_id)
                ORDER BY delivery_date,needed_date,stage_id,container_id
            """,(sid,sid))
            # A Stage link supports filtering before scheduling. Only an annual
            # assignment creates demand. Never create a stop from a link alone.
            links = [dict(row) for row in cur.fetchall()]
            reasons = [row for row in links if row["needed_date"]]
            if manager or inquiry:
                linked = {}
                for row in links:
                    if row["stage_id"] is not None:
                        linked.setdefault(row["container_id"], set()).add(row["stage_id"])
                for unit in units:
                    unit["linked_stage_ids"] = sorted(linked.get(unit["container_id"], ()))
            if inquiry:
                # GAL 2027-01-01 #512: include every active assigned Display,
                # even when none of its packing tasks has been scheduled.
                cur.execute("""
                    SELECT d.container_id,d.display_id AS id,d.display_name AS name,
                           coalesce(jsonb_agg(DISTINCT jsonb_build_object(
                               'stage_id',a.stage_id,'stage_name',a.stage_name))
                               FILTER (WHERE a.stage_id IS NOT NULL),'[]'::jsonb) AS stages
                    FROM ref.display d JOIN ref.display_status st USING(display_status_id)
                    LEFT JOIN ops.takedown_display_stages a
                      ON a.display_id=d.display_id AND a.setup_session_id=%s
                    WHERE d.container_id IS NOT NULL AND upper(st.display_status_name)='ACTIVE'
                    GROUP BY d.container_id,d.display_id,d.display_name
                    ORDER BY d.container_id,d.display_id
                """,(sid,))
                contents = [dict(row) for row in cur.fetchall()]
                return dict(session=dict(session),items=staging_inquiry_items(
                    takedown_routes(units,reasons,True,year),stages,contents))
        return dict(session=session,stages=stages,items=takedown_routes(units,reasons,manager,year))


def staging_inquiry_items(units, stages, contents):
    """Read-only projection; do not expose Manager-only override metadata."""
    names = {s["stage_id"]: s["stage_name"] for s in stages}
    by_id = {}
    for d in contents:
        by_id.setdefault(d["container_id"], []).append({
            "id": d["id"], "name": d["name"], "stages": d["stages"]})
    result = []
    for u in units:
        expected = by_id.get(u["container_id"], [])
        linked = set(u.get("linked_stage_ids", []))
        linked.update(s["stage_id"] for d in expected for s in d["stages"])
        result.append({
            "container_id": u["container_id"], "description": u["description"],
            "kit": u["container_type_id"] == 2, "expected": expected,
            "home": u["location_code"], "current_stage": u["current_stage"],
            "current_location_note": u["current_location_note"],
            "last_movement_at": u["last_movement_at"],
            "stages": [{"stage_id": k, "stage_name": names[k]} for k in
                       sorted(linked,key=lambda k: names.get(k,"")) if k in names],
            "stops": [{"stage_id": s["stage_id"], "stage_name": names.get(s["stage_id"]),
                       "needed_date": s["needed_date"], "delivery_date": s["delivery_date"]}
                      for s in u["stops"]],
            "route": u["route"], "route_note": u.get("route_note")
        })
    return result


def takedown_routes(units, reasons, manager=False, season_year=None):
    """One physical ID, all reasons. Overrides set the next stop without erasing later work."""
    by_id = {}
    for reason in reasons:
        by_id.setdefault(reason["container_id"], []).append(reason)
    rows = []
    for original in units:
        u = dict(original)
        stops = list(by_id.get(u["container_id"], []))
        if u["manual"]:
            stops.insert(0, {key:u[key] for key in ("stage_id","reason","delivery_date","needed_date")})
        if not stops and not manager:
            continue
        u["stops"] = stops
        state = u["movement_status"]
        u["route"] = "VERIFY"
        if not stops:
            u["route"] = "UNSCHEDULED"
        elif state == "RETURNED" and u["last_movement_at"]:
            u["route"] = "WORKSHOP"
        elif state in ("PICKED","LOADED","IN_TRANSIT"):
            # Setup may have ended with a pick and no park observation.
            if u.get("takedown_pick"):
                u["route"] = "IN_TRANSIT"
            else:
                u["route_note"] = "Earlier movement only · verify physical location"
        elif state == "CONTAINER_MOVE" and u.get("park_staging"):
            # A staging observation never satisfies delivery, even near the destination.
            u["route"] = "PARK"
        elif state and u["last_movement_at"] and u["current_stage_id"]:
            u["route"] = "IN_PLACE" if u["current_stage_id"] == stops[0]["stage_id"] else "PARK"
        elif state == "STAGED" and u["current_location_note"] == "Food Collection parking lot — west side":
            u["route"] = "PARK"
        # Known standalone Angels and the volunteer trailer feed are never
        # ordinary empty deliveries. Leave other unusual assignments for review.
        if season_year == 2026 and u["container_id"] in (94,95,99,100,134,151,152,153):
            u["route"] = "HOLD"
            u["route_note"] = ("Leave power in place until Takedown ends" if u["container_id"] == 134
                               else "Display and Container are one unit · no empty delivery")
        elif len({s["stage_id"] for s in stops}) > 1 and not u["manual"]:
            u["route"] = "SHARED"
        if not manager:
            for key in ("reason","stage_id","delivery_date","needed_date","revision"):
                u.pop(key,None)
        rows.append(u)
    return rows


def takedown_stage_key(stage_id):
    """JSON object keys must be homogeneous; preserve unassigned Setup evidence."""
    return "unassigned" if stage_id is None else str(stage_id)


def takedown_completion(task):
    """A report is labor evidence. Release is checked live, including shared units."""
    progress = task["reports"][-1]["percent_done"] if task["reports"] else 0
    # A custom task with material is also a packing task. An explicit
    # empty list differs from a missing automatic assignment.
    explicit = task.get("issued_material_explicit") if task["scheduled"] else task.get("material_explicit")
    required = bool(task["units"]) or (not explicit and task["phase"] in ("PANELS","CORDS"))
    ready = bool(task["units"]) and all(u.get("ready") for u in task["units"])
    task.update(progress=progress,packing_required=required,
                complete=bool((task["scheduled"] or task["phase"]=="NETWORK") and progress==100 and (not required or ready)))

