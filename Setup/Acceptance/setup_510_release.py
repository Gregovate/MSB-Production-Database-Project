#!/usr/bin/env python3
"""#504: governed Captain count and inventory-review release; reuse #37."""
import json
import os
import signal
import tempfile

import setup_maintenance_deploy as orchestrator
from setup_maintenance_deploy import require, SETUP, PYTHON
from setup_503_release import TakedownRelease, PICKER

CANDIDATE = '5d3d2b95d2b09be7df9f6f42fe7fbf562f66d496'
TREE = '744fa5290aadca4a5a4f8fc7e89d751370f7b473'
OLD = '1eeddda507fade4a41fb65222ded6fa96742ccfa'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.156-bulk-trailer-load'
OLD_VERSION = 'V0.3.155-compact-park-staging'
MIGRATION = 'Setup/Database/423_takedown_captain_bulk_counts.sql'
MANIFEST = dict(profile='510-bulk-counts',release_tag='PR510-504',candidate=CANDIDATE,
                target=CANDIDATE,tree=TREE,old_setup=OLD,shared=SHARED,
                version=VERSION,old_version=OLD_VERSION,migrations=[MIGRATION])
TESTS = ('Setup/Application/test_423_record_location_season.py',
         'Setup/Application/test_423_park_staging.py',
         'Setup/Application/test_423_workshop_receiving.py',
         'Setup/Application/test_423_takedown_board.py',
         'Setup/Application/test_423_scan_pick.py',
         'Setup/Application/test_setup_88_pick_mode_contract.py',
         'Setup/Application/test_setup_dirty_edit_guard_contract.py',
         'Setup/Application/test_setup_production_contract.py')


class BulkCountRelease(TakedownRelease):
    """Reuse the established maintenance, snapshot, promotion and recovery gates."""
    def source_baseline(self, promoted=False):
        expected=CANDIDATE if promoted else OLD
        require(self.git('rev-parse','HEAD',root=SETUP)==expected
                and not self.git('status','--porcelain',root=SETUP),'Unexpected/dirty Setup source')
        require(self.git('rev-parse','HEAD')==SHARED
                and not self.git('status','--porcelain'),'Unexpected/dirty shared source')

    def database_gate(self, installed):
        # Only the new read projection and restricted command may appear.
        checks = [
            "to_regclass('ops.takedown_pack_status') IS NOT NULL",
            "to_regprocedure('ops.takedown_field(text,integer,jsonb)') IS NOT NULL",
            "has_column_privilege('fieldwiring_app','ref.storage_location','location_code','SELECT')",
        ]
        existence = "to_regprocedure('ops.takedown_captain_count(text,integer,jsonb)') IS NOT NULL"
        projection = "to_regclass('ops.takedown_bulk_groups') IS NOT NULL"
        if installed:
            checks += [existence, projection,
                "has_function_privilege('fieldwiring_app','ops.takedown_captain_count(text,integer,jsonb)','EXECUTE')",
                "NOT has_function_privilege('directus_app','ops.takedown_captain_count(text,integer,jsonb)','EXECUTE')",
                "has_table_privilege('fieldwiring_app','ops.takedown_bulk_groups','SELECT')",
                "NOT has_table_privilege('fieldwiring_app','ops.takedown_bulk_groups','INSERT,UPDATE,DELETE')",
                "EXISTS(SELECT FROM pg_proc p WHERE p.oid='ops.takedown_captain_count(text,integer,jsonb)'::regprocedure AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, ops, ref'])"]
        else:
            checks += ["NOT ("+existence+")","NOT ("+projection+")"]
        require(self.sql('BEGIN READ ONLY; SELECT '+' AND '.join(checks)+'; ROLLBACK;')=='t',
                'Unexpected Captain count or Takedown baseline; inspect, do not retry')
        if installed:
            out=self.sql("""BEGIN READ ONLY; SET LOCAL ROLE fieldwiring_app;
              SELECT count(*) FROM ops.takedown_bulk_groups;
              SELECT count(*) FROM (SELECT bulk_groups,bulk_count_evidence,accurate FROM ops.takedown_pack_status) p;
              ROLLBACK;""")
            require(len(out.splitlines())==2 and all(v.isdigit() for v in out.splitlines()),
                    'Captain count projections unavailable to actual Setup role')

    def capture(self):
        # All existing business rows, function bodies and ACLs stay identical.
        # Only the new explicitly validated view and function are excluded.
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
          WHERE n.nspname IN ('ref','ops','stage') AND NOT (n.nspname='ops' AND c.relname='takedown_bulk_groups');
          SELECT json_build_object('column_acl',md5(coalesce(string_agg(
            c.oid::text||':'||a.attnum||':'||x.grantor||':'||x.grantee||':'||x.privilege_type||':'||x.is_grantable,
            ',' ORDER BY c.oid,a.attnum,x.grantor,x.grantee,x.privilege_type,x.is_grantable),'')))
          FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          CROSS JOIN LATERAL aclexplode(a.attacl) x
          WHERE n.nspname IN ('ref','ops','stage') AND a.attnum>0 AND NOT a.attisdropped
            AND NOT (n.nspname='ops' AND c.relname='takedown_bulk_groups');
          SELECT json_build_object('function_acl_and_body',md5(coalesce(string_agg(
              p.oid::regprocedure::text||':'||p.proowner||':'||coalesce(p.proacl::text,'')||':'||md5(p.prosrc)
                ||':'||p.prosecdef::text||':'||coalesce(p.proconfig::text,''),',' ORDER BY p.oid),'')))
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname IN ('ref','ops','stage') AND NOT (n.nspname='ops' AND p.proname='takedown_captain_count');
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
        require(self.m==MANIFEST,'Unreviewed Captain count release manifest')
        self.mark('ONLINE PR510 preflight')
        self.online()
        self.source_baseline()
        self.health(OLD_VERSION)
        require(not self.run(['ss','-ltnH','sport = :8898']),'Preview still active; finish CLEAN EXIT')
        self.git('fetch','origin','+refs/heads/main:refs/remotes/origin/main')
        self.git('merge-base','--is-ancestor',CANDIDATE,'origin/main')
        self.git('merge-base','--is-ancestor',OLD,CANDIDATE)
        require(self.git('rev-parse',CANDIDATE+'^{tree}')==TREE,'Accepted candidate tree differs')
        require(self.git('diff','--name-only',OLD,CANDIDATE,'--','Setup/Database')==MIGRATION,
                'Unexpected database delta; only the Captain count migration is approved')
        require(self.source_version(CANDIDATE)==VERSION and "CLIENT_BUILD = '"+VERSION+"'"
                in self.git('show',CANDIDATE+':Setup/Application/setup_catalog_dirty_guard.js'),'Version differs')
        self.m['migration_blobs']={MIGRATION:self.git('rev-parse',CANDIDATE+':'+MIGRATION)}
        self.journal()
        self.database_gate(False)
        self.mail_preflight()
        self.worktree=tempfile.mkdtemp(prefix='msb-510-release-',dir='/tmp')
        os.chmod(self.worktree,0o755)
        self.git('worktree','add','--detach',self.worktree,CANDIDATE)
        self.run(['sudo','python3',self.worktree+'/Setup/Acceptance/check_setup_ui_update_date.py',
                  '--repository',orchestrator.REPO,'--target',CANDIDATE])
        self.regression(self.worktree)
        self.source_baseline()
        self.online()
        self.database_gate(False)
        (self.root/'online-fingerprint-probe.jsonl').write_text(self.capture()+'\n')
        self.mark('PR510 preflight PASS; Production unchanged')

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
        print('PR510 rollback snapshot: '+snapshot['path'],flush=True)
        print('PR510 snapshot SHA256: '+snapshot['sha256'],flush=True)
        print('PR510 live Setup: '+CANDIDATE+' / '+VERSION,flush=True)


if __name__=='__main__':
    def interrupted(sig,frame):
        raise KeyboardInterrupt('PR510 deployment interrupted '+str(sig))
    signal.signal(signal.SIGTERM,interrupted)
    signal.signal(signal.SIGHUP,interrupted)
    orchestrator.Deploy=BulkCountRelease
    raise SystemExit(orchestrator.main())
