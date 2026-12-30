#!/usr/bin/env python3
"""#423 Takedown scheduling, using the installed #37 controller and PR496 checks."""
import hashlib
import json
import os
import re
import signal
import tempfile
import time

import setup_maintenance_deploy as orchestrator
from setup_maintenance_deploy import require, SETUP
from setup_496_release import MAIL_SERVICE, QcRelease

CANDIDATE = '0af0e7ac19331c53ef820874492f9d339498896a'
OLD = '86a9904b0a31b3203ee1e6c3430312899f29710e'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.143-takedown-work'
MIGRATIONS = ('Setup/Database/423_takedown_planning.sql',)
# These are evidence/fixture files. Never pass them to Production psql.
REVIEW_FILES = ('Setup/Database/validation/setup_423_return_audit.sql',
                'Setup/Database/validation/setup_423_takedown_fixture.sql',
                'Setup/Database/validation/setup_423_takedown_review.sql')
TABLES = ('ref.takedown_task', 'ops.takedown_plan', 'ops.takedown_override',
          'ops.takedown_staff', 'ops.takedown_report', 'ops.takedown_check',
          'ops.takedown_check_event')
VIEWS = ('ops.takedown_required', 'ops.takedown_pack_status')
COMMANDS = ('ref.schedule_captain_ids()', 'ops.plan_takedown(text,integer,jsonb)',
            'ops.takedown_field(text,integer,jsonb)')


class TakedownRelease(QcRelease):
    # Reuse ONLINE, source/health, preview exclusion, mail protection, frozen
    # snapshot, promotion and post-deployment regression mechanisms.
    def mail_idle(self):
        # Only the verified, finite Setup season may have an active timer
        # without a next run. Keep the inherited one-hour guard for live timers.
        timer = MAIL_SERVICE.replace('.service', '.timer')
        if self.run(['systemctl', 'show', timer, '--property=SubState', '--value']) != 'elapsed':
            return super().mail_idle()

        fields = 'LoadState,ActiveState,SubState,TimersCalendar,TimersMonotonic,NextElapseUSecRealtime,LastTriggerUSec'
        rows = self.run(['systemctl', 'show', timer, '--property=' + fields]).splitlines()
        # Compare every row, including repeated calendar keys. A new rule,
        # missing property, or nonempty next trigger must stop the release.
        expected = [
            'LoadState=loaded', 'ActiveState=active', 'SubState=elapsed',
            'NextElapseUSecRealtime=', 'LastTriggerUSec=Fri 2026-11-27 10:00:00 UTC',
            *['TimersCalendar={ OnCalendar=' + dates + ' 04:00:00 America/Chicago ; next_elapse=(null) }'
              for dates in ('2026-10-19..31', '2026-11-01..27')]
        ]
        require(sorted(rows) == sorted(expected) and time.time() > 1795773600,
                'Unverified elapsed Setup timer. Inspect the retained report.')
        require(self.run(['systemctl', 'show', MAIL_SERVICE, '--property=ActiveState', '--value']) == 'inactive',
                'Manager sender is running or failed; inspect before deployment')

    def source_baseline(self, promoted=False):
        expected = CANDIDATE if promoted else self.m['old_setup']
        require(self.git('rev-parse', 'HEAD', root=SETUP) == expected,
                'Setup baseline drift; inspect retained journal')
        require(not self.git('status', '--porcelain', root=SETUP), 'Setup checkout dirty')
        require(self.git('rev-parse', 'HEAD') == self.m['shared']
                and not self.git('status', '--porcelain'), 'Shared checkout drift')

    def capture(self):
        # New tables are separately checked for emptiness before reopening.
        excluded = ','.join("'" + t + "'" for t in TABLES)
        return self.sql(r"""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
          SELECT format($q$SELECT json_build_object('table',%L,'digest',
            md5(coalesce(string_agg(h,'' ORDER BY h),''))) FROM
            (SELECT md5(to_jsonb(t)::text) AS h FROM %I.%I t) rows;$q$,
            n.nspname||'.'||c.relname,n.nspname,c.relname)
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage') AND c.relkind IN ('r','p')
            AND (n.nspname||'.'||c.relname) NOT IN (""" + excluded + r""")
          ORDER BY n.nspname,c.relname
          \gexec
          ROLLBACK;""")

    def database_gate(self, installed):
        checks = ["to_regclass('ref.person_setup_role') IS NOT NULL",
                  "to_regprocedure('ref.setup_execution_actor(text,bigint)') IS NOT NULL",
                  "to_regprocedure('ref.setup_captain_person_list()') IS NOT NULL",
                  "to_regprocedure('ref.setup_management_actor(text,boolean)') IS NOT NULL"]
        source = self.git('show', CANDIDATE + ':' + MIGRATIONS[0])
        for name in TABLES + VIEWS:
            checks.append("to_regclass('%s') IS %sNULL" % (name, 'NOT ' if installed else ''))
            if installed and name != 'ops.takedown_check':
                checks.append("has_table_privilege('fieldwiring_app','%s','SELECT')" % name)
        for sig in COMMANDS:
            if not installed:
                checks.append("to_regprocedure('%s') IS NULL" % sig)
                continue
            name = sig.split('(')[0]
            match = re.search(r'CREATE OR REPLACE FUNCTION '+re.escape(name)+r'\(.*?AS (\$[a-z_]+\$)(.*?)\1;',source,re.S)
            require(match is not None,'Missing accepted function: '+sig)
            digest = hashlib.md5(match.group(2).encode()).hexdigest()
            checks.append(f"""EXISTS(SELECT FROM pg_proc p
                WHERE p.oid=to_regprocedure('{sig}') AND p.prosecdef
                AND md5(p.prosrc)='{digest}' AND pg_get_userbyid(p.proowner)='msbadmin'
                AND EXISTS(SELECT FROM unnest(p.proconfig) s WHERE s LIKE 'search_path=pg_catalog,%')
                AND has_function_privilege('fieldwiring_app',p.oid,'EXECUTE')
                AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                               WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))""")
        require(self.sql('BEGIN READ ONLY; SELECT ' + ' AND '.join(checks) + '; ROLLBACK;') == 't',
                'Unexpected Takedown schema, privileges or definition. Inspect the deployment journal.')

    def validate(self):
        self.database_gate(True)
        require(self.sql('SELECT ' + ' AND '.join('NOT EXISTS(SELECT FROM '+name+')' for name in TABLES)+';') == 't',
                'Unexpected business data in new Takedown tables')

    def apply_migrations(self):
        self.source_baseline()
        self.database_gate(False)
        # This single reviewed file owns its transaction. No fixtures or task seeds.
        self.sql(self.git('show',CANDIDATE+':'+MIGRATIONS[0]))

    def preflight(self):
        require(self.m == {'profile':'499-takedown', 'release_tag':'PR499-423',
                'candidate':CANDIDATE, 'target':CANDIDATE, 'version':VERSION,
                'migrations':list(MIGRATIONS)}, 'Unreviewed release manifest')
        self.mark('ONLINE PR499 preflight')
        self.online()
        # Capture current source evidence, then pin it for this one execution.
        # Ancestry and the exact database delta below reject an unknown baseline.
        self.m['old_setup'] = self.git('rev-parse', 'HEAD', root=SETUP)
        require(self.m['old_setup']==OLD,'Unexpected live Setup baseline; do not deploy')
        self.m['shared'] = self.git('rev-parse', 'HEAD')
        require(self.m['shared']==SHARED,'Unexpected shared baseline; do not deploy')
        self.m['old_version'] = self.source_version(self.m['old_setup'])
        self.journal()
        self.source_baseline()
        self.health(self.m['old_version'])
        require(not self.run(['ss','-ltnH','sport = :8898']), 'Preview still active; finish CLEAN EXIT')
        self.git('fetch','origin','+refs/heads/main:refs/remotes/origin/main')
        self.git('merge-base','--is-ancestor',CANDIDATE,'origin/main')
        self.git('merge-base','--is-ancestor',self.m['old_setup'],CANDIDATE)
        require(self.git('diff','--name-only',self.m['old_setup'],CANDIDATE,'--','Setup/Database') == '\n'.join(MIGRATIONS+REVIEW_FILES),
                'Unexpected database delta; inspect baseline, do not deploy')
        require(self.source_version(CANDIDATE) == VERSION, 'Accepted server version differs')
        require("CLIENT_BUILD = '" + VERSION + "'" in self.git('show',CANDIDATE+':Setup/Application/setup_catalog_dirty_guard.js'),
                'Accepted client version differs')
        self.m['tree'] = self.git('rev-parse',CANDIDATE+'^{tree}')
        self.m['migration_blobs'] = {path:self.git('rev-parse',CANDIDATE+':'+path) for path in MIGRATIONS}
        self.journal()
        self.database_gate(installed=False)
        self.mail_preflight()
        self.worktree = tempfile.mkdtemp(prefix='msb-499-release-',dir='/tmp')
        os.chmod(self.worktree,0o755)
        self.git('worktree','add','--detach',self.worktree,CANDIDATE)
        self.regression(self.worktree)
        self.source_baseline()
        self.online()
        self.database_gate(installed=False)
        (self.root/'online-fingerprint-probe.jsonl').write_text(self.capture()+'\n')
        self.mark('PR499 preflight PASS; Production unchanged')

    def before_reopen(self, baseline):
        self.frozen(self.controller('status'))
        self.source_baseline(promoted=True)
        self.validate()
        self.mail_validate()
        require(self.capture() == baseline, 'Business rows changed before ONLINE')

    def live_validation(self):
        self.source_baseline(promoted=True)
        self.health(VERSION)
        self.database_gate(installed=True)
        self.regression(SETUP)
        self.mail_validate()

    def after_reopen(self):
        snapshot = json.loads((self.root/'snapshot.json').read_text())
        print('PR499 rollback snapshot: '+snapshot['path'],flush=True)
        print('PR499 snapshot SHA256: '+snapshot['sha256'],flush=True)
        print('PR499 live Setup: '+CANDIDATE+' / '+VERSION,flush=True)


if __name__ == '__main__':
    def interrupted(sig, frame):
        raise KeyboardInterrupt('PR499 deployment interrupted '+str(sig))
    signal.signal(signal.SIGTERM,interrupted)
    signal.signal(signal.SIGHUP,interrupted)
    orchestrator.Deploy = TakedownRelease
    raise SystemExit(orchestrator.main())
