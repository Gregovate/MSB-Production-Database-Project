-- PR506 failure reconstruction; disposable browser clone ONLY.
-- The standard preview restores with --no-acl. Mirror the live function
-- default evidenced by Greg's 2027-01-01 \ddp output so the migration will
-- be tested against the exact inherited grant. Never run on Production.
BEGIN;
DO $fixture$
BEGIN
    IF current_database() <> 'msb_setup_browser_preview' OR current_user <> 'msbadmin'
       OR EXISTS (SELECT FROM pg_roles WHERE rolname='directus_app') THEN
        RAISE EXCEPTION 'Workshop ACL fixture requires an untouched disposable Setup browser clone';
    END IF;
    CREATE ROLE directus_app NOLOGIN;
    ALTER DEFAULT PRIVILEGES FOR ROLE msbadmin IN SCHEMA ops GRANT EXECUTE ON FUNCTIONS TO directus_app;
END
$fixture$;
COMMIT;
