#!/usr/bin/env python3
"""#504 urgent Workshop pick and printing: use PR505/#37 without reseeding data."""
import hashlib
import json
import os
import re
import signal
import tempfile

import setup_maintenance_deploy as orchestrator
from setup_maintenance_deploy import require, SETUP
from setup_503_release import TakedownRelease, PICKER

CANDIDATE = '07a1c519d65007eb0c30a9a2f1a5cfcafdfb640f'
TREE = 'ee3d694eb6693430f75a2860f7c5199d35b29a81'
OLD = '9d2357505e5fbe0930acad276e3bbe00a1a0018f'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.150-workshop-destination'
OLD_VERSION = 'V0.3.147-takedown-materials'
MIGRATION = 'Setup/Database/423_takedown_workshop_loading.sql'
PREVIEW_FIXTURE = 'Setup/Database/validation/423_workshop_acl_preview_fixture.sql'
SIGNATURE = 'ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text)'
CALENDAR_SIGNATURE = 'ops.enforce_setup_movement_event_session_year()'
CALENDAR_BASELINE = 'Setup/Database/017_enforce_setup_session_year_and_admin_promotion.sql'
MANIFEST = dict(profile='506-workshop',release_tag='PR507-504',candidate=CANDIDATE,
                target=CANDIDATE,tree=TREE,old_setup=OLD,shared=SHARED,
                version=VERSION,old_version=OLD_VERSION,migrations=[MIGRATION])


class WorkshopRelease(TakedownRelease):
    # No new controller, snapshot, transport or recovery path. This profile
    # only narrows PR505's migration and updates the exact accepted identities.
    def source_baseline(self, promoted=False):
        expected = CANDIDATE if promoted else OLD
        require(self.git('rev-parse','HEAD',root=SETUP)==expected
                and not self.git('status','--porcelain',root=SETUP), 'Unexpected or dirty Setup source')
        require(self.git('rev-parse','HEAD')==SHARED
                and not self.git('status','--porcelain'), 'Unexpected or dirty shared source')

    def default_acl_gate(self):
        # Actual \\ddp evidence from Production, 2027-01-01. Check before
        # maintenance and again during the fence without altering defaults.
        require(self.sql("""BEGIN READ ONLY;
            SELECT current_user='msbadmin' AND count(*)=1 AND coalesce(bool_and(
                d.defaclnamespace='ops'::regnamespace AND
                d.defaclacl::text='{directus_app=X/msbadmin}'),false)
            FROM pg_default_acl d WHERE d.defaclrole='msbadmin'::regrole
                AND d.defaclobjtype='f' AND d.defaclnamespace IN (0,'ops'::regnamespace::oid);
            ROLLBACK;""")=='t', 'Workshop default function ACL differs from reviewed live baseline')

    def capture(self):
        # Function-only migration: ALL business rows, not just a subset, and
        # existing table/function ACLs must be preserved during the fence.
        return self.sql(r"""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
          SELECT format($q$SELECT json_build_object('table',%L,'digest',
            md5(coalesce(string_agg(h,'' ORDER BY h),''))) FROM
            (SELECT md5(to_jsonb(t)::text) AS h FROM %I.%I t) rows;$q$,
            n.nspname||'.'||c.relname,n.nspname,c.relname)
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage') AND c.relkind IN ('r','p')
          ORDER BY n.nspname,c.relname
          \gexec
          SELECT json_build_object('existing_relation_acl',md5(coalesce(string_agg(
              n.nspname||'.'||c.relname||':'||c.relowner||':'||coalesce(c.relacl::text,''),',' ORDER BY n.nspname,c.relname),'')))
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage');
          SELECT json_build_object('existing_function_acl_and_definition',md5(coalesce(string_agg(
              p.oid::regprocedure::text||':'||p.proowner||':'||coalesce(p.proacl::text,'')||':'||CASE WHEN p.oid=to_regprocedure('ops.enforce_setup_movement_event_session_year()')
                    THEN 'AUTHORIZED-CALENDAR-BODY' ELSE md5(p.prosrc) END
                 ||':'||p.prosecdef::text||':'||coalesce(p.proconfig::text,''),',' ORDER BY p.oid),'')))
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname IN ('ref','ops','stage') AND p.oid IS DISTINCT FROM
            to_regprocedure('ops.takedown_workshop_pick(text,integer,integer,integer,uuid,text,boolean,text)');
          SELECT json_build_object('existing_trigger_definitions',md5(coalesce(string_agg(
              t.tgrelid::regclass::text||':'||t.tgname||':'||t.tgenabled::text||':'||pg_get_triggerdef(t.oid),
              ',' ORDER BY t.oid),'')))
          FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage') AND NOT t.tgisinternal;
          SELECT json_build_object('default_acl',md5(coalesce(string_agg(
              d.defaclrole::text||':'||d.defaclnamespace::text||':'||d.defaclobjtype::text||':'||d.defaclacl::text,
              ',' ORDER BY d.defaclrole,d.defaclnamespace,d.defaclobjtype),'')))
          FROM pg_default_acl d;
          ROLLBACK;""")

    def scripts(self):
        source=self.git('show',CANDIDATE+':'+MIGRATION)
        require(re.findall(r'^(?:BEGIN|COMMIT|ROLLBACK);$',source,re.M)==['BEGIN;','COMMIT;']
                and source.endswith('COMMIT;'), 'Unexpected migration boundaries')
        return source.split('BEGIN;',1)[1][:-7]

    def database_conditions(self, installed):
        checks=["to_regclass('ops.takedown_plan_material') IS NOT NULL",
                "to_regclass('ops.takedown_stage_material') IS NOT NULL",
                "to_regclass('ops.takedown_group_pack_event') IS NOT NULL",
                "to_regclass('ops.takedown_scan_picker') IS NOT NULL",
                "to_regprocedure('ops.takedown_scan_pick(text,integer,integer,integer,uuid,text,boolean)') IS NOT NULL",
                "1=(SELECT count(*) FROM ("+PICKER+") eligible)",
                "EXISTS(SELECT FROM ops.takedown_scan_picker g JOIN ("+PICKER+
                ") eligible USING(setup_session_id,person_id,account_id) WHERE g.enabled)",
                "EXISTS(SELECT FROM ref.setup_browser_capabilities('mhayon@sheboyganlights.org') c WHERE c.can_move_setup_assets)",
                "NOT has_table_privilege('fieldwiring_app','ops.takedown_scan_picker','SELECT,INSERT,UPDATE,DELETE')"]
        # Pin both the old and new calendar body; retain the existing trigger,
        # owner, ACL and configuration (checked also by the fenced fingerprint).
        calendar_source=self.scripts() if installed else self.git('show',OLD+':'+CALENDAR_BASELINE)
        calendar_body=re.search(r'CREATE OR REPLACE FUNCTION ops\.enforce_setup_movement_event_session_year\(\).*?AS (\$function\$)(.*?)\1;',calendar_source,re.S)
        require(calendar_body is not None,'Existing calendar guard definition missing')
        body=calendar_body.group(2)
        calendar_digest=hashlib.md5(body.encode()).hexdigest()
        # Production #017 was installed with Windows CRLF line endings
        # (verified live hash 9328f7d7ae7ef1c16234628fa1803eda). Permit only the
        # two exact representations of the OLD function. The new installed
        # body remains pinned to the exact accepted migration bytes.
        calendar_digests=[calendar_digest]
        if not installed:
            calendar_digests.append(hashlib.md5(body.replace('\n','\r\n').encode()).hexdigest())
        allowed_digests=','.join("'" + digest + "'" for digest in calendar_digests)
        checks.append(f"""EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('{CALENDAR_SIGNATURE}')
                    AND p.prosecdef AND md5(p.prosrc) IN ({allowed_digests}) AND pg_get_userbyid(p.proowner)='msbadmin'
                    AND EXISTS(SELECT FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,ops')
                    AND EXISTS(SELECT FROM pg_trigger t WHERE t.tgfoid=p.oid
                      AND t.tgrelid='ops.setup_movement_event'::regclass
                      AND t.tgname='trg_setup_movement_event_session_year' AND t.tgenabled='O'))""")
        # Do not grant broad mutation rights to make the browser command work.
        for table in ('ops.takedown_override','ops.setup_container_state','ops.setup_movement_event','ref.display','ref.container'):
            checks.append("NOT has_table_privilege('fieldwiring_app','%s','INSERT,UPDATE,DELETE,TRUNCATE')" % table)
        if not installed:
            checks.append(f"to_regprocedure('{SIGNATURE}') IS NULL")
        else:
            body=re.search(r'CREATE OR REPLACE FUNCTION ops\.takedown_workshop_pick\(.*?AS (\$picker\$)(.*?)\1;',self.scripts(),re.S)
            require(body is not None,'Accepted Workshop function missing')
            digest=hashlib.md5(body.group(2).encode()).hexdigest()
            checks.append(f"""EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('{SIGNATURE}')
                AND p.prosecdef AND md5(p.prosrc)='{digest}' AND pg_get_userbyid(p.proowner)='msbadmin'
                AND EXISTS(SELECT FROM unnest(p.proconfig) s WHERE replace(s,' ','')='search_path=pg_catalog,ops,ref')
                AND has_function_privilege('fieldwiring_app',p.oid,'EXECUTE')
                AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                  WHERE a.grantee NOT IN (p.proowner,(SELECT oid FROM pg_roles WHERE rolname='fieldwiring_app'))
                    AND a.privilege_type='EXECUTE'))""")
        return ' AND '.join(checks)

    def database_gate(self, installed):
        require(self.sql('BEGIN READ ONLY; SELECT '+self.database_conditions(installed)+'; ROLLBACK;')=='t',
                'Unexpected Workshop grant, function, role or Phase 3 baseline')

    def validate(self):
        self.database_gate(True)

    def apply_migrations(self):
        self.source_baseline()
        self.database_gate(False)
        self.default_acl_gate()
        self.sql('BEGIN;\n'+self.scripts()+'\nDO $release$ BEGIN IF ('+
                 self.database_conditions(True)+') IS NOT TRUE THEN RAISE EXCEPTION '+
                 "'Workshop function validation failed'; END IF; END $release$;\nCOMMIT;")

    def preflight(self):
        require(self.m==MANIFEST,'Unreviewed Workshop release manifest')
        self.mark('ONLINE PR507 preflight')
        self.online()
        self.source_baseline()
        self.health(OLD_VERSION)
        require(not self.run(['ss','-ltnH','sport = :8898']),'Preview still active; finish CLEAN EXIT')
        self.git('fetch','origin','+refs/heads/main:refs/remotes/origin/main')
        self.git('merge-base','--is-ancestor',CANDIDATE,'origin/main')
        self.git('merge-base','--is-ancestor',OLD,CANDIDATE)
        require(self.git('rev-parse',CANDIDATE+'^{tree}')==TREE,'Accepted candidate tree differs')
        # Only the real function migration is deployed. The explicitly named
        # fixture is guarded to the disposable clone; it cannot enter scripts().
        require(set(self.git('diff','--name-only',OLD,CANDIDATE,'--','Setup/Database').splitlines())
                == {MIGRATION,PREVIEW_FIXTURE}, 'Unexpected database delta; do not deploy')
        require(self.source_version(CANDIDATE)==VERSION and
                "CLIENT_BUILD = '"+VERSION+"'" in self.git('show',CANDIDATE+':Setup/Application/setup_catalog_dirty_guard.js'),
                'Accepted server/client version differs')
        self.m['migration_blobs']={MIGRATION:self.git('rev-parse',CANDIDATE+':'+MIGRATION)}
        self.journal()
        self.database_gate(False)
        self.default_acl_gate()
        self.mark('verified Workshop default function ACL PASS')
        self.mail_preflight()
        self.worktree=tempfile.mkdtemp(prefix='msb-506-release-',dir='/tmp')
        os.chmod(self.worktree,0o755)
        self.git('worktree','add','--detach',self.worktree,CANDIDATE)
        self.regression(self.worktree)
        self.source_baseline()
        self.online()
        self.database_gate(False)
        self.default_acl_gate()
        (self.root/'online-fingerprint-probe.jsonl').write_text(self.capture()+'\n')
        self.mark('PR507 preflight PASS; Production unchanged')

    def live_validation(self):
        self.source_baseline(promoted=True)
        self.health(VERSION)
        self.database_gate(True)
        self.regression(SETUP)
        self.mail_validate()

    def after_reopen(self):
        snapshot=json.loads((self.root/'snapshot.json').read_text())
        print('PR507 rollback snapshot: '+snapshot['path'],flush=True)
        print('PR507 snapshot SHA256: '+snapshot['sha256'],flush=True)
        print('PR507 live Setup: '+CANDIDATE+' / '+VERSION,flush=True)


if __name__=='__main__':
    def interrupted(sig,frame):
        raise KeyboardInterrupt('PR507 deployment interrupted '+str(sig))
    signal.signal(signal.SIGTERM,interrupted)
    signal.signal(signal.SIGHUP,interrupted)
    orchestrator.Deploy=WorkshopRelease
    raise SystemExit(orchestrator.main())
