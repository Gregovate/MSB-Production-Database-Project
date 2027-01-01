#!/usr/bin/env python3
"""#504: existing #37 controlled release; only a two-column reference read grant."""
import json
import os
import signal
import tempfile

import setup_maintenance_deploy as orchestrator
from setup_maintenance_deploy import require, SETUP, PYTHON
from setup_503_release import TakedownRelease, PICKER

CANDIDATE = '1eeddda507fade4a41fb65222ded6fa96742ccfa'
TREE = 'a3ea42d38e50bd8efebaa519e0d20328e6a81175'
OLD = '07a1c519d65007eb0c30a9a2f1a5cfcafdfb640f'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.155-compact-park-staging'
OLD_VERSION = 'V0.3.150-workshop-destination'
MIGRATION = 'Setup/Database/423_takedown_storage_location_read.sql'
MANIFEST = dict(profile='509-storage',release_tag='PR509-504',candidate=CANDIDATE,
                target=CANDIDATE,tree=TREE,old_setup=OLD,shared=SHARED,
                version=VERSION,old_version=OLD_VERSION,migrations=[MIGRATION])
TESTS = ('Setup/Application/test_423_record_location_season.py',
         'Setup/Application/test_423_park_staging.py',
         'Setup/Application/test_423_workshop_receiving.py',
         'Setup/Application/test_423_scan_pick.py',
         'Setup/Application/test_setup_88_pick_mode_contract.py',
         'Setup/Application/test_setup_dirty_edit_guard_contract.py',
         'Setup/Application/test_setup_production_contract.py')


class StorageRelease(TakedownRelease):
    """Reuse the established maintenance, snapshot, promotion and recovery gates."""
    def source_baseline(self, promoted=False):
        expected=CANDIDATE if promoted else OLD
        require(self.git('rev-parse','HEAD',root=SETUP)==expected
                and not self.git('status','--porcelain',root=SETUP),'Unexpected/dirty Setup source')
        require(self.git('rev-parse','HEAD')==SHARED
                and not self.git('status','--porcelain'),'Unexpected/dirty shared source')

    def database_gate(self, installed):
        # No table-wide privileges, extra column reads or any writes. Allow a
        # previously granted one of the two narrow columns, but reject an
        # already complete grant before opening an unnecessary maintenance window.
        necessary = """has_column_privilege('fieldwiring_app','ref.storage_location','location_code','SELECT')
            AND has_column_privilege('fieldwiring_app','ref.storage_location','is_active','SELECT')"""
        checks = [
            "to_regclass('ops.takedown_pack_status') IS NOT NULL",
            "to_regclass('ops.takedown_scan_picker') IS NOT NULL",
            "1=(SELECT count(*) FROM ("+PICKER+") eligible)",
            "EXISTS(SELECT FROM ops.takedown_scan_picker g JOIN ("+PICKER+
                ") eligible USING(setup_session_id,person_id,account_id) WHERE g.enabled)",
            "EXISTS(SELECT FROM ref.setup_browser_capabilities('mhayon@sheboyganlights.org') c WHERE c.can_move_setup_assets)",
            "NOT has_table_privilege('fieldwiring_app','ref.storage_location','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')",
            """NOT EXISTS(SELECT FROM pg_attribute a
                WHERE a.attrelid='ref.storage_location'::regclass AND a.attnum>0 AND NOT a.attisdropped
                AND (has_column_privilege('fieldwiring_app','ref.storage_location',a.attname,'INSERT,UPDATE,REFERENCES')
                 OR (a.attname NOT IN ('location_code','is_active')
                     AND has_column_privilege('fieldwiring_app','ref.storage_location',a.attname,'SELECT'))))""",
            '('+necessary+')' if installed else 'NOT ('+necessary+')',
        ]
        require(self.sql('BEGIN READ ONLY; SELECT '+' AND '.join(checks)+'; ROLLBACK;')=='t',
                'Unexpected storage reference ACL or Takedown baseline; inspect, do not retry')
        if installed:
            # Exactly the runtime query, tested under the runtime role. Only
            # aggregate the allowed codes before logging; no mutation.
            out=self.sql("""BEGIN READ ONLY; SET LOCAL ROLE fieldwiring_app;
            SELECT count(*) FROM (SELECT location_code FROM ref.storage_location
                                    WHERE is_active ORDER BY location_code) locations;
            ROLLBACK;""")
            require(out.isdigit() and int(out)>0,'No active location options available to Setup')

    def capture(self):
        # ALL existing business rows and other catalog permissions remain
        # identical across the fence. Ignore precisely the authorized non-
        # grantable column SELECT entries, not any relation or whole ACL list.
        return self.sql(r"""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
          SELECT format($q$SELECT json_build_object('table',%L,'digest',
            md5(coalesce(string_agg(h,'' ORDER BY h),''))) FROM
            (SELECT md5(to_jsonb(t)::text) AS h FROM %I.%I t) rows;$q$,
            n.nspname||'.'||c.relname,n.nspname,c.relname)
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage') AND c.relkind IN ('r','p')
          ORDER BY n.nspname,c.relname
          \gexec
          SELECT json_build_object('relation_acl',md5(coalesce(string_agg(
            n.nspname||'.'||c.relname||':'||c.relowner||':'||coalesce(c.relacl::text,''),',' ORDER BY c.oid),'')))
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage');
          SELECT json_build_object('column_acl',md5(coalesce(string_agg(
            c.oid::text||':'||a.attnum||':'||x.grantor||':'||x.grantee||':'||x.privilege_type||':'||x.is_grantable,
            ',' ORDER BY c.oid,a.attnum,x.grantor,x.grantee,x.privilege_type,x.is_grantable),'')))
          FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          CROSS JOIN LATERAL aclexplode(a.attacl) x
          WHERE n.nspname IN ('ref','ops','stage') AND a.attnum>0 AND NOT a.attisdropped
            AND NOT (c.oid='ref.storage_location'::regclass AND a.attname IN ('location_code','is_active')
                AND x.grantee='fieldwiring_app'::regrole AND x.privilege_type='SELECT' AND NOT x.is_grantable);
          SELECT json_build_object('function_acl_and_body',md5(coalesce(string_agg(
              p.oid::regprocedure::text||':'||p.proowner||':'||coalesce(p.proacl::text,'')||':'||md5(p.prosrc)
                ||':'||p.prosecdef::text||':'||coalesce(p.proconfig::text,''),',' ORDER BY p.oid),'')))
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname IN ('ref','ops','stage');
          SELECT json_build_object('default_acl',md5(coalesce(string_agg(
              d.defaclrole::text||':'||d.defaclnamespace::text||':'||d.defaclobjtype::text||':'||d.defaclacl::text,
              ',' ORDER BY d.defaclrole,d.defaclnamespace,d.defaclobjtype),''))) FROM pg_default_acl d;
          ROLLBACK;""")

    def regression(self, path):
        self.run(['sudo','-u','fieldwiring','-H','env','PYTHONDONTWRITEBYTECODE=1','bash','-c',
                  'cd '+path+' && '+PYTHON+' -m pytest -q -p no:cacheprovider '+' '.join(TESTS)],timeout=300)

    def apply_migrations(self):
        self.source_baseline()
        self.database_gate(False)
        require(self.git('rev-parse',CANDIDATE+':'+MIGRATION)==self.m['migration_blobs'][MIGRATION],
                'Exact migration changed')
        self.sql(self.git('show',CANDIDATE+':'+MIGRATION))

    def validate(self):
        self.database_gate(True)

    def preflight(self):
        require(self.m==MANIFEST,'Unreviewed location read release manifest')
        self.mark('ONLINE PR509 preflight')
        self.online()
        self.source_baseline()
        self.health(OLD_VERSION)
        require(not self.run(['ss','-ltnH','sport = :8898']),'Preview still active; finish CLEAN EXIT')
        self.git('fetch','origin','+refs/heads/main:refs/remotes/origin/main')
        self.git('merge-base','--is-ancestor',CANDIDATE,'origin/main')
        self.git('merge-base','--is-ancestor',OLD,CANDIDATE)
        require(self.git('rev-parse',CANDIDATE+'^{tree}')==TREE,'Accepted candidate tree differs')
        require(self.git('diff','--name-only',OLD,CANDIDATE,'--','Setup/Database')==MIGRATION,
                'Unexpected database delta; only the reference grant is approved')
        require(self.source_version(CANDIDATE)==VERSION and "CLIENT_BUILD = '"+VERSION+"'"
                in self.git('show',CANDIDATE+':Setup/Application/setup_catalog_dirty_guard.js'),'Version differs')
        self.m['migration_blobs']={MIGRATION:self.git('rev-parse',CANDIDATE+':'+MIGRATION)}
        self.journal()
        self.database_gate(False)
        self.mail_preflight()
        self.worktree=tempfile.mkdtemp(prefix='msb-509-release-',dir='/tmp')
        os.chmod(self.worktree,0o755)
        self.git('worktree','add','--detach',self.worktree,CANDIDATE)
        self.run(['sudo','python3',self.worktree+'/Setup/Acceptance/check_setup_ui_update_date.py',
                  '--repository',orchestrator.REPO,'--target',CANDIDATE])
        self.regression(self.worktree)
        self.source_baseline()
        self.online()
        self.database_gate(False)
        (self.root/'online-fingerprint-probe.jsonl').write_text(self.capture()+'\n')
        self.mark('PR509 preflight PASS; Production unchanged')

    def before_reopen(self, baseline):
        self.frozen(self.controller('status'))
        self.source_baseline(promoted=True)
        self.validate()
        self.mail_validate()
        require(self.capture()==baseline,'Rows or unapproved ACL changed before ONLINE')

    def live_validation(self):
        self.source_baseline(promoted=True)
        self.health(VERSION)
        self.database_gate(True)
        self.regression(SETUP)
        self.mail_validate()

    def after_reopen(self):
        snapshot=json.loads((self.root/'snapshot.json').read_text())
        print('PR509 rollback snapshot: '+snapshot['path'],flush=True)
        print('PR509 snapshot SHA256: '+snapshot['sha256'],flush=True)
        print('PR509 live Setup: '+CANDIDATE+' / '+VERSION,flush=True)


if __name__=='__main__':
    def interrupted(sig,frame):
        raise KeyboardInterrupt('PR509 deployment interrupted '+str(sig))
    signal.signal(signal.SIGTERM,interrupted)
    signal.signal(signal.SIGHUP,interrupted)
    orchestrator.Deploy=StorageRelease
    raise SystemExit(orchestrator.main())
