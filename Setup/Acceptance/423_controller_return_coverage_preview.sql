-- #504 / #423: read-only controller return reconnaissance on a disposable
-- current-Production clone. The January 2027 takedown belongs to 2026.
-- Status, display wiring relationships and observations are REVIEW evidence,
-- not a verified return roster, permanent mounted host or winter Home.
BEGIN READ ONLY;

-- Identify actual trailer labels and their recorded storage codes. Never
-- assume a particular permanent ID is the Red Trailer from a description.
SELECT c.container_id, 'CONT:' || c.container_id AS label,
       c.description, c.location_code, c.container_type_id
FROM ref.container c
WHERE c.description ILIKE '%trailer%'
ORDER BY c.container_id;

-- Candidate coverage; year_deployed is not an annual membership flag.
-- Keep controllers from current inventory PLUS 2026 observations, even if
-- their inventory status has since changed. Count each physical ID once.
WITH observed AS (
    SELECT DISTINCT e.controller_id
    FROM ops.setup_movement_event e
    JOIN ops.setup_session ss USING (setup_session_id)
    WHERE ss.season_year = 2026 AND e.controller_id IS NOT NULL
)
SELECT cs.controller_status_name, c.is_display_attached,
       count(*) AS distinct_controller_count,
       count(o.controller_id) AS observed_in_2026_count,
       count(*) FILTER (WHERE o.controller_id IS NULL) AS without_2026_observation_count
FROM ref.controller c
JOIN ref.controller_status cs USING (controller_status_id)
LEFT JOIN observed o USING (controller_id)
WHERE cs.controller_status_name = 'DEPLOYED' OR o.controller_id IS NOT NULL
GROUP BY cs.controller_status_name, c.is_display_attached
ORDER BY cs.controller_status_name, c.is_display_attached;

-- One candidate per CTRL label. A controller may serve several Displays;
-- show those electrical assignments and their container links for review,
-- without claiming that any is its physical parent or packing destination.
-- Ordinary display storage Containers may have undocumented provisions for
-- controllers; their wiring assignments can inform, but never prove, Home.
SELECT c.controller_id, 'CTRL:' || c.controller_id AS label,
       cs.controller_status_name, c.year_deployed, c.is_display_attached,
       c.current_location_code AS inventory_location_code,
       COALESCE(a.assigned_displays, '[]'::jsonb) AS wiring_assignments,
       e.occurred_at AS last_2026_observation_at,
       s.stage_name AS last_observed_stage, e.destination_location_note,
       CASE WHEN c.is_display_attached IS TRUE THEN 'REVIEW_MOUNT'
            WHEN c.is_display_attached IS FALSE THEN 'REVIEW_STORAGE_CONTAINER_OR_RED_TRAILER'
            ELSE 'REVIEW_DESTINATION_UNKNOWN' END AS destination_review
FROM ref.controller c
JOIN ref.controller_status cs USING (controller_status_id)
LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
        'display_id', d.display_id, 'display_name', d.display_name,
        'display_container_id', d.container_id,
        'display_container_description', dc.description,
        'placement_note', cd.placement_note
    ) ORDER BY d.display_id) AS assigned_displays
    FROM ref.controller_display cd
    JOIN ref.display d USING (display_id)
    LEFT JOIN ref.container dc ON dc.container_id = d.container_id
    WHERE cd.controller_id = c.controller_id
) a ON TRUE
LEFT JOIN LATERAL (
    SELECT me.occurred_at, me.destination_stage_id, me.destination_location_note
    FROM ops.setup_movement_event me
    JOIN ops.setup_session ss USING (setup_session_id)
    WHERE me.controller_id = c.controller_id AND ss.season_year = 2026
    ORDER BY me.occurred_at DESC, me.setup_movement_event_id DESC
    LIMIT 1
) e ON TRUE
LEFT JOIN ref.stage s ON s.stage_id = e.destination_stage_id
WHERE cs.controller_status_name = 'DEPLOYED' OR e.occurred_at IS NOT NULL
ORDER BY c.controller_id;

ROLLBACK;
