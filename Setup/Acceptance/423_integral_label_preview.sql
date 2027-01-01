-- #504 source-only review; no production mutation or schema change.
BEGIN READ ONLY;
DO $check$
BEGIN
    IF current_database() <> 'msb_setup_browser_preview' THEN
        RAISE EXCEPTION 'Disposable preview only';
    END IF;
    IF NOT EXISTS (
        SELECT FROM ref.container c JOIN ref.container_type t USING(container_type_id)
        WHERE c.container_id=215 AND t.container_type_name IN ('Standalone Display','Display Pallet','Display-Pallet')
          AND ARRAY(SELECT d.display_id::integer FROM ref.display d JOIN ref.display_status s USING(display_status_id)
              WHERE d.container_id=c.container_id AND upper(s.display_status_name)='ACTIVE' ORDER BY d.display_id)=ARRAY[668]
    ) THEN
        RAISE EXCEPTION 'C215/DISP:668 is not the expected canonical integral identity; inspect actual classification';
    END IF;
    IF NOT EXISTS (SELECT FROM ref.container WHERE container_id=93) THEN
        RAISE EXCEPTION 'C093 missing from preview clone';
    END IF;
END $check$;
SET LOCAL ROLE fieldwiring_app;
SELECT c.container_id,c.description,t.container_type_name,c.location_code,
       ARRAY(SELECT d.display_id FROM ref.display d JOIN ref.display_status s USING(display_status_id)
             WHERE d.container_id=c.container_id AND upper(s.display_status_name)='ACTIVE' ORDER BY d.display_id) active_displays
FROM ref.container c JOIN ref.container_type t USING(container_type_id)
WHERE c.container_id IN (93,215) ORDER BY c.container_id;
SELECT count(*) AS active_location_options FROM ref.storage_location WHERE is_active;
SELECT location_code FROM ref.storage_location WHERE is_active AND location_code='RC02-B-01';
ROLLBACK;
