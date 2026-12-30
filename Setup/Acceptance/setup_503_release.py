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

CANDIDATE = '0c11190c335ca902ebebf4c3f3f7a0bcb0e78f23'
OLD = '6ca63d3333bb1029236a70a7ace9546d5e40462d'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.146-workshop-receiving'
MIGRATIONS = ('Setup/Database/423_takedown_loader_progress.sql',
              'Setup/Database/423_takedown_catalog.sql',
              'Setup/Database/423_takedown_scan_pick.sql')
TABLES = ('ref.takedown_task_resource', 'ref.takedown_prerequisite', 'ops.takedown_scan_picker')
VIEWS = ('ref.takedown_resource_list', 'ref.takedown_prerequisite_list',
         'ops.takedown_display_stages', 'ops.takedown_recorded_stage')
# Only the accepted grant may add a row. Require exactly one eligible account.
PICKER = """SELECT s.setup_session_id,p.person_id,u.id AS account_id
 FROM ops.setup_session s CROSS JOIN public.directus_users u
 JOIN ref.person p ON p.directus_user_id=u.id
 WHERE s.season_year=2026 AND s.session_status NOT IN ('COMPLETE','HISTORICAL_VERIFICATION')
 AND p.active_flag AND u.status='active' AND lower(btrim(u.email))='mhayon@sheboyganlights.org'
 AND lower(btrim(p.first_name))='mark' AND lower(btrim(p.last_name))='hayon'"""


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
            (SELECT md5((to_jsonb(t) - %L::text[])::text) AS h FROM %I.%I t) rows;$q$,
            n.nspname||'.'||c.relname,
            CASE n.nspname||'.'||c.relname WHEN 'ref.takedown_task' THEN '{catalog_position}'
              WHEN 'ops.takedown_override' THEN '{scan_picker_name}' ELSE '{}' END,
            n.nspname,c.relname)
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage') AND c.relkind IN ('r','p')
            AND (n.nspname||'.'||c.relname) NOT IN (""" + excluded + r""")
          ORDER BY n.nspname,c.relname
          \gexec
          ROLLBACK;""")

    def scripts(self):
        # Strip only the known outer transaction markers. Commit all three
        # reviewed migrations together or roll back the entire batch on error.
        scripts = []
        for path in MIGRATIONS:
            sql = self.git('show', CANDIDATE + ':' + path)
            require(re.findall(r'^(?:BEGIN|COMMIT|ROLLBACK);$',sql,re.M) == ['BEGIN;', 'COMMIT;']
                    and sql.endswith('COMMIT;'), 'Unexpected transaction boundaries')
            scripts.append(sql.split('BEGIN;',1)[1][:-7])
        return '\n'.join(scripts)

    def database_gate(self, installed):
        checks = ["to_regclass('ops.takedown_pack_status') IS NOT NULL",
                  "to_regprocedure('ops.takedown_field(text,integer,jsonb)') IS NOT NULL",
                  "1=(SELECT count(*) FROM (" + PICKER + ") eligible)"]
        for name in TABLES + VIEWS:
            checks.append("to_regclass('%s') IS %sNULL" % (name, 'NOT ' if installed else ''))
            if installed and name in VIEWS:
                checks.append("has_table_privilege('fieldwiring_app','%s','SELECT')" % name)
        for table, col in [('ref.takedown_task','catalog_position'),('ops.takedown_override','scan_picker_name')]:
            checks.append(("" if installed else "NOT ") + f"""EXISTS(SELECT FROM pg_attribute
                WHERE attrelid='{table}'::regclass AND attname='{col}' AND NOT attisdropped)""")
        if installed:
            checks.extend(["(SELECT count(*) FROM ops.takedown_scan_picker)=1",
                "EXISTS(SELECT FROM ops.takedown_scan_picker JOIN ("+PICKER+
                ") eligible USING(setup_session_id,person_id,account_id) WHERE enabled)",
                "NOT has_table_privilege('fieldwiring_app','ops.takedown_scan_picker','SELECT,INSERT,UPDATE,DELETE')"])
        source = self.scripts()
        grants = re.findall(r'^GRANT EXECUTE ON FUNCTION (\S+) TO fieldwiring_app;', source, re.M)
        bodies = re.findall(r'^CREATE OR REPLACE FUNCTION ([\w.]+)\(.*?AS (\$[a-z_]+\$)(.*?)\2;',source,re.M|re.S)
        require(len(grants)==len(bodies)==7, 'Unexpected function count')
        for sig, (name, tag, body) in zip(grants,bodies):
            require(name==sig.split('(')[0], 'Unexpected function order')
            if not installed:
                if name!='ops.takedown_field':
                    checks.append("to_regprocedure('%s') IS NULL" % sig)
                continue
            digest = hashlib.md5(body.encode()).hexdigest()
            security = 'NOT p.prosecdef' if tag=='$add$' else 'p.prosecdef'
            checks.append(f"""EXISTS(SELECT FROM pg_proc p
                WHERE p.oid=to_regprocedure('{sig}') AND {security}
                AND md5(p.prosrc)='{digest}' AND pg_get_userbyid(p.proowner)='msbadmin'
                AND EXISTS(SELECT FROM unnest(p.proconfig) s WHERE s LIKE 'search_path=pg_catalog,%')
                AND has_function_privilege('fieldwiring_app',p.oid,'EXECUTE')
                AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                               WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))""")
        require(self.sql('BEGIN READ ONLY; SELECT ' + ' AND '.join(checks) + '; ROLLBACK;') == 't',
                'Unexpected Takedown schema, loader, privileges or definition. Inspect the report.')

    def validate(self):
        self.database_gate(True)
        require(self.sql("""SELECT NOT EXISTS(SELECT FROM ref.takedown_task_resource)
          AND NOT EXISTS(SELECT FROM ref.takedown_prerequisite)
          AND NOT EXISTS(SELECT FROM ref.takedown_task WHERE catalog_position IS NOT NULL)
          AND NOT EXISTS(SELECT FROM ops.takedown_override WHERE scan_picker_name IS NOT NULL);""") == 't',
                'Unexpected task, order or pick data during maintenance')

    def apply_migrations(self):
        self.source_baseline()
        self.database_gate(False)
        self.sql("BEGIN;\n" + self.scripts() + "\nCOMMIT;")

    def preflight(self):
        require(self.m == {'profile':'503-takedown', 'release_tag':'PR503-423',
                'candidate':CANDIDATE, 'target':CANDIDATE, 'version':VERSION,
                'migrations':list(MIGRATIONS)}, 'Unreviewed release manifest')
        self.mark('ONLINE PR503 preflight')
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
        require(self.git('diff','--name-only',self.m['old_setup'],CANDIDATE,'--','Setup/Database') == '\n'.join(sorted(MIGRATIONS)),
                'Unexpected database delta; inspect baseline, do not deploy')
        require(self.source_version(CANDIDATE) == VERSION, 'Accepted server version differs')
        require("CLIENT_BUILD = '" + VERSION + "'" in self.git('show',CANDIDATE+':Setup/Application/setup_catalog_dirty_guard.js'),
                'Accepted client version differs')
        self.m['tree'] = self.git('rev-parse',CANDIDATE+'^{tree}')
        self.m['migration_blobs'] = {path:self.git('rev-parse',CANDIDATE+':'+path) for path in MIGRATIONS}
        self.journal()
        self.database_gate(installed=False)
        self.mail_preflight()
        self.worktree = tempfile.mkdtemp(prefix='msb-503-release-',dir='/tmp')
        os.chmod(self.worktree,0o755)
        self.git('worktree','add','--detach',self.worktree,CANDIDATE)
        self.regression(self.worktree)
        self.source_baseline()
        self.online()
        self.database_gate(installed=False)
        (self.root/'online-fingerprint-probe.jsonl').write_text(self.capture()+'\n')
        self.mark('PR503 preflight PASS; Production unchanged')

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
        print('PR503 rollback snapshot: '+snapshot['path'],flush=True)
        print('PR503 snapshot SHA256: '+snapshot['sha256'],flush=True)
        print('PR503 live Setup: '+CANDIDATE+' / '+VERSION,flush=True)


if __name__ == '__main__':
    def interrupted(sig, frame):
        raise KeyboardInterrupt('PR503 deployment interrupted '+str(sig))
    signal.signal(signal.SIGTERM,interrupted)
    signal.signal(signal.SIGHUP,interrupted)
    orchestrator.Deploy = TakedownRelease
    raise SystemExit(orchestrator.main())
