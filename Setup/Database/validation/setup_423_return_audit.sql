-- #423 / #88. Single read-only query. Select the whole statement.
-- The day is local to the park. Do not restrict by Stage, asset or season:
-- receipts can lack Stage and an unload can belong to the Display alone.
WITH audit_day AS (
    SELECT DATE '2026-12-28' AS day, 'America/Chicago' AS zone
), events AS (
    SELECT 'Movement' AS source, e.setup_movement_event_id AS event_id,
           e.setup_session_id, e.event_type::text AS action,
           e.container_id, e.controller_id, e.occurred_at, e.received_at,
           e.device_id, e.offline_captured, e.client_event_id,
           e.destination_stage_id AS stage_id, e.destination_location_note AS location_note,
           e.notes
    FROM ops.setup_movement_event e CROSS JOIN audit_day a
    WHERE (e.occurred_at AT TIME ZONE a.zone)::date = a.day
       OR (e.received_at AT TIME ZONE a.zone)::date = a.day
    UNION ALL
    SELECT 'Pickup', p.pickup_event_id, p.setup_session_id, p.action,
           p.container_id, NULL, p.requested_at, NULL,
           NULL, NULL, p.client_event_id, p.stage_id, p.location_note, NULL
    FROM ops.setup_container_pickup_event p CROSS JOIN audit_day a
    WHERE (p.requested_at AT TIME ZONE a.zone)::date = a.day
)
SELECT a.day AS audit_day, s.season_year, e.source, e.event_id, e.action,
       CASE WHEN e.event_id IS NULL THEN 'No matching movement or pickup events'
            WHEN e.source = 'Pickup' THEN 'Pickup only'
            WHEN e.notes LIKE '%inferred_unload=true%' THEN 'Inferred unload'
            WHEN e.action = 'RETURNED' THEN 'Setup return - verify physically'
            WHEN e.notes LIKE '%contents_review_required=true%' THEN 'Review contents'
            ELSE 'Other movement' END AS review,
       e.occurred_at AT TIME ZONE a.zone AS occurred_local,
       e.received_at AT TIME ZONE a.zone AS received_local,
       e.container_id, c.description, c.location_code AS current_home,
       e.controller_id, e.stage_id, e.location_note,
       (SELECT string_agg(concat(md.display_id, ' ', d.display_name, ' [', md.movement_effect, ']'),
                          ' | ' ORDER BY md.display_id)
        FROM ops.setup_movement_event_display md
        LEFT JOIN ref.display d ON d.display_id = md.display_id
        WHERE e.source = 'Movement' AND md.setup_movement_event_id = e.event_id
       ) AS display_effects,
       e.device_id, e.offline_captured, e.client_event_id, e.notes
FROM audit_day a LEFT JOIN events e ON true
LEFT JOIN ops.setup_session s ON s.setup_session_id = e.setup_session_id
LEFT JOIN ref.container c ON c.container_id = e.container_id
ORDER BY occurred_local, e.source, e.event_id;
