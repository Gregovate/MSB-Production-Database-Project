-- #504 Workshop reconciliation: expose only active-status and location-code
-- reference columns. Directus remains the only permanent assignment owner.
-- Apply through the existing governed database-change controller.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
DO $preflight$
BEGIN
    IF to_regclass('ref.storage_location') IS NULL
        OR NOT EXISTS (SELECT FROM pg_roles WHERE rolname='fieldwiring_app') THEN
        RAISE EXCEPTION 'Canonical storage catalog and Setup runtime role required';
    END IF;
    IF has_table_privilege('fieldwiring_app','ref.storage_location','INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
        RAISE EXCEPTION 'Unexpected storage catalog mutation privilege';
    END IF;
END $preflight$;
GRANT SELECT (location_code, is_active)
    ON TABLE ref.storage_location TO fieldwiring_app;
DO $validation$
BEGIN
    IF NOT has_column_privilege('fieldwiring_app','ref.storage_location','location_code','SELECT')
        OR NOT has_column_privilege('fieldwiring_app','ref.storage_location','is_active','SELECT')
        OR has_table_privilege('fieldwiring_app','ref.storage_location','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR EXISTS (SELECT FROM pg_attribute a WHERE a.attrelid='ref.storage_location'::regclass
                   AND a.attnum>0 AND NOT a.attisdropped
                   AND (has_column_privilege('fieldwiring_app','ref.storage_location',a.attname,'INSERT,UPDATE,REFERENCES')
                       OR (a.attname NOT IN ('location_code','is_active')
                           AND has_column_privilege('fieldwiring_app','ref.storage_location',a.attname,'SELECT')))) THEN
        RAISE EXCEPTION 'Storage dropdown least privilege validation failed';
    END IF;
END $validation$;
COMMIT;
