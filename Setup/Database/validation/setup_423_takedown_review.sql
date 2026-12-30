-- #423 / #122. Run this single read-only statement and export all rows with headers.
-- Planning evidence only. No inferred locations, approvals, scans or task writes.
WITH annual AS (
    SELECT a.*
    FROM ops.setup_session_task a JOIN ops.setup_session s USING (setup_session_id)
    WHERE s.season_year = 2026
), tasks AS (
    -- Include all active reusable tasks, even if absent from the annual board.
    SELECT t.setup_task_id AS id, t.task_name AS name, t.stage_id, t.lor_scene_id,
           t.task_action_type AS action, t.normal_crew_min, t.normal_crew_max,
           t.expected_duration_minutes, t.requires_display_material,
           a.setup_session_task_id AS annual_id, a.included_flag, a.qc_check_flag,
           'CATALOG' AS origin
    FROM ref.setup_task t LEFT JOIN annual a USING (setup_task_id)
    WHERE t.active_flag
    UNION ALL
    SELECT NULL, annual_task_name, annual_stage_id, annual_lor_scene_id,
           NULL, NULL, NULL, NULL, NULL, setup_session_task_id, included_flag,
           qc_check_flag, 'SEASON_ONLY'
    FROM annual WHERE task_origin = 'SEASON_ONLY' AND included_flag
), displays AS (
    SELECT d.display_id, d.display_name, d.container_id,
           upper(ds.display_status_name) = 'ACTIVE' AS active
    FROM ref.display d JOIN ref.display_status ds USING (display_status_id)
), owners AS (
    SELECT DISTINCT td.setup_task_id, d.*
    FROM ref.setup_task_display td JOIN displays d USING (display_id)
    JOIN ref.setup_task t USING (setup_task_id)
    WHERE t.active_flag
), links AS (
    -- Keep the assignment source. Never multiply physical units by Display count.
    SELECT setup_task_id, container_id, relationship_type AS reason
    FROM ref.setup_task_container_support
    UNION
    SELECT setup_task_id, container_id, 'DISPLAY'
    FROM owners WHERE active AND container_id IS NOT NULL
), units AS (
    SELECT c.container_id, c.container_type_id, c.description, c.location_code,
           m.event_type, m.occurred_at, m.destination_stage_id, m.destination_location_note,
           ARRAY(SELECT DISTINCT l.setup_task_id FROM links l
                 JOIN ref.setup_task t USING (setup_task_id)
                 WHERE l.container_id = c.container_id AND t.active_flag
                 ORDER BY l.setup_task_id) AS task_ids
    FROM ref.container c
    LEFT JOIN LATERAL (
        -- Raw event only. Later Display actions and corrections can affect interpretation.
        SELECT e.event_type, e.occurred_at, e.destination_stage_id, e.destination_location_note
        FROM ops.setup_movement_event e JOIN ops.setup_session s USING (setup_session_id)
        WHERE e.container_id = c.container_id AND s.season_year = 2026
        ORDER BY e.occurred_at DESC, e.setup_movement_event_id DESC LIMIT 1
    ) m ON true
), draft AS (
    SELECT t.*, s.stage_name, sc.scene_name AS source_group,
           CASE WHEN btrim(sc.scene_name) ~ '^[0-9]{2}[A-Za-z]?-.+'
                  AND btrim(sc.scene_name) !~ '-[A-Za-z]{2}$'
                THEN sc.scene_name END AS scene,
           CASE
             WHEN qc_check_flag OR name ~* '\mQC\M|quality control' THEN 'REVIEW STAGE CLOSEOUT'
             WHEN name ~* '\mlocates?\M' THEN 'REVIEW OMIT LOCATES'
             WHEN name ~* '\mhook[ -]?up\M' THEN 'REVIEW DISCONNECT ONLY'
             WHEN name ~* 'who[ -]?house|trailer|reconfigur' THEN 'REVIEW TRAILER ORDER'
             WHEN action = 'UNLOAD_CONTAINER' OR name ~* '\munload\M' THEN 'PACK AND VERIFY'
             WHEN name ~* 'deliver|stag(e|ing) (kit|container)|pick list' THEN 'STAGE EMPTIES'
             WHEN name ~* 'power|network|wiring|electrical|cabl(e|ing)|cords?' THEN 'DISCONNECT AND COLLECT'
             WHEN name ~* '\m(install|assemble|erect|set[ -]?up)\M' THEN 'DISMANTLE'
             ELSE 'MANUAL REVIEW'
           END AS suggestion
    FROM tasks t LEFT JOIN ref.stage s USING (stage_id)
    LEFT JOIN ref.lor_scene sc USING (lor_scene_id)
), report AS (
    SELECT CASE WHEN concat_ws(' ',stage_name,scene,name) ~* 'food[ -]*collection' THEN 1
                WHEN suggestion = 'REVIEW TRAILER ORDER' THEN 2 ELSE 3 END AS review_order,
           origin AS kind, coalesce(id,annual_id) AS source_id,
           stage_name, scene, name AS source_name, suggestion,
           CASE WHEN origin = 'CATALOG' AND included_flag AND suggestion IN
                     ('DISMANTLE','DISCONNECT AND COLLECT','PACK AND VERIFY','STAGE EMPTIES')
                THEN concat_ws(' — ', suggestion, coalesce(scene,stage_name),
                     regexp_replace(name,'^(install|assemble|erect|set[ -]?up|unload|deliver)\s+','','i'))
           END AS draft_name,
           concat_ws(' | ',
             CASE WHEN origin = 'SEASON_ONLY' THEN 'Do not promote automatically'
                  WHEN annual_id IS NULL THEN 'Absent from 2026 schedule'
                  WHEN NOT included_flag THEN 'Excluded in 2026' END,
             CASE WHEN stage_id IS NULL THEN 'Verify Stage' END,
             CASE WHEN requires_display_material AND NOT EXISTS
                (SELECT FROM owners o WHERE o.setup_task_id = d.id AND active)
                THEN 'Resolve inherited or missing Display assignments' END
           ) AS review_notes,
           normal_crew_min, normal_crew_max, expected_duration_minutes,
           ARRAY(SELECT DISTINCT l.container_id FROM links l WHERE l.setup_task_id=d.id
                 ORDER BY l.container_id) AS container_ids,
           jsonb_build_object(
             'annual_id',annual_id,'source_group',source_group,'action',action,
             'stage_id',stage_id,'source_group_id',lor_scene_id,
             'resources',(SELECT jsonb_agg(jsonb_build_array(r.setup_resource_id,r.resource_name,
                          tr.quantity_required,tr.requirement_type) ORDER BY r.setup_resource_id)
                          FROM ref.setup_task_resource tr JOIN ref.setup_resource r USING(setup_resource_id)
                          WHERE tr.setup_task_id=d.id),
             'setup_prerequisites',(SELECT jsonb_agg(prerequisite_setup_task_id ORDER BY prerequisite_setup_task_id)
                          FROM ref.setup_task_dependency WHERE setup_task_id=d.id),
             'assignments',(SELECT jsonb_agg(jsonb_build_array(container_id,reason) ORDER BY container_id,reason)
                          FROM links WHERE setup_task_id=d.id)
           ) AS evidence
    FROM draft d
    UNION ALL
    -- Every physical reference ID appears once, including kits with no active task.
    SELECT 4, CASE WHEN container_type_id=2 THEN 'KIT' ELSE 'CONTAINER' END,
           container_id,NULL,NULL,description,'VERIFY BEFORE DISPATCH',NULL,
           concat_ws(' | ',CASE WHEN cardinality(task_ids)=0 THEN 'No active explicit task'
                                WHEN cardinality(task_ids)>1 THEN 'Shared across tasks' END,
                      CASE WHEN event_type IS NULL THEN 'No 2026 movement'
                           WHEN event_type='RETURNED' THEN 'Check Home first'
                           ELSE 'Verify physical position' END,
                      CASE WHEN nullif(btrim(location_code),'') IS NULL THEN 'Missing Home' END),
           NULL,NULL,NULL,ARRAY[container_id],to_jsonb(u)
    FROM units u
    UNION ALL
    SELECT 5,'DISPLAY',p.display_id,NULL,NULL,p.display_name,'REVIEW PACKING',NULL,
           concat_ws(' | ',CASE WHEN p.container_id IS NULL THEN 'No assigned Container' END,
                     CASE WHEN cardinality(a.ids)=0 THEN 'Check inherited ownership'
                          WHEN cardinality(a.ids)>1 THEN 'Multiple explicit tasks' END),
           NULL,NULL,NULL,array_remove(ARRAY[p.container_id],NULL),
           jsonb_build_object('explicit_task_ids',a.ids)
    FROM displays p CROSS JOIN LATERAL (
        SELECT ARRAY(SELECT setup_task_id FROM owners o WHERE o.display_id=p.display_id
                     ORDER BY setup_task_id) AS ids
    ) a WHERE p.active
)
SELECT 2026 AS show_season, DATE '2027-01-01' AS takedown_start,
       kind, source_id, stage_name, scene, source_name, suggestion, draft_name,
       review_notes, normal_crew_min, normal_crew_max, expected_duration_minutes,
       container_ids, evidence
FROM report
ORDER BY review_order,stage_name,scene,kind,source_id;
