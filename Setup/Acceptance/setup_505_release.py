#!/usr/bin/env python3
"""Phase 3 #504: exact accepted application; reuse PR503/#37 maintenance gates."""
import hashlib
import json
import os
import re
import signal
import tempfile

import setup_maintenance_deploy as orchestrator
from setup_maintenance_deploy import require, SETUP
from setup_503_release import TakedownRelease

CANDIDATE = '9d2357505e5fbe0930acad276e3bbe00a1a0018f'
TREE = 'd5be415d6a5d8fc62a100d67c2fc01edae6a6397'
OLD = '0c11190c335ca902ebebf4c3f3f7a0bcb0e78f23'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.147-takedown-materials'
OLD_VERSION = 'V0.3.146-workshop-receiving'
MIGRATIONS = ('Setup/Database/423_takedown_materials.sql',
              'Setup/Database/423_takedown_group_pack.sql',
              'Setup/Database/423_takedown_unscheduled_network.sql')
NEW_TABLES = ('ref.takedown_task_material', 'ops.takedown_plan_material',
              'ref.takedown_group_pack_container', 'ops.takedown_group_pack_event')
NEW_VIEWS = ('ops.takedown_setup_display_scope', 'ops.takedown_catalog_required',
             'ops.takedown_trailer_units', 'ops.takedown_pack_groups', 'ops.takedown_group_pack_units')
FUNCTIONS = (
    ('ops.plan_takedown_materials(text,integer,jsonb)', True),
    ('ops.takedown_group_check(text,integer,jsonb,boolean)', False),
    ('ops.takedown_confirm_groups(text,integer,jsonb)', True),
    ('ops.takedown_trailer_check(text,integer,jsonb)', True),
    ('ops.report_takedown_unscheduled_network(text,integer,jsonb)', True),
)
MANIFEST = dict(profile='505-takedown', release_tag='PR505-504',
                candidate=CANDIDATE, target=CANDIDATE, tree=TREE,
                old_setup=OLD, shared=SHARED, version=VERSION,
                old_version=OLD_VERSION, migrations=list(MIGRATIONS))

# Freeze the *old* issued requirement sets before replacing the resolver. Null
# is meaningful (a missing permanent container assignment) and is retained.
PRIOR_SQL = """SELECT coalesce(json_agg(row_to_json(p) ORDER BY p.setup_session_id,p.task_id),'[]')
 FROM (SELECT p.setup_session_id,p.task_id,
       ARRAY(SELECT r.container_id FROM ops.takedown_required r
             WHERE r.setup_session_id=p.setup_session_id AND r.task_id=p.task_id ORDER BY r.container_id) AS prior
       FROM ops.takedown_plan p WHERE p.scheduled) p;"""


def initial_snapshot_condition(prior):
    """Verify the entire new issued snapshot, not just the number of rows."""
    # Only server-derived JSON numeric IDs/arrays from the frozen read enter SQL.
    literal = json.dumps(prior, separators=(',', ':')).replace("'", "''")
    return f"""NOT EXISTS (
      WITH prior AS (SELECT * FROM jsonb_to_recordset('{literal}'::jsonb)
                       AS p(setup_session_id bigint,task_id bigint,prior integer[])),
      inputs AS (
        SELECT p.*,ARRAY(SELECT r.container_id FROM ops.takedown_catalog_required r
          WHERE r.setup_session_id=p.setup_session_id AND r.task_id=p.task_id
          ORDER BY r.container_id) AS desired FROM prior p
      ), expected AS (
        SELECT i.setup_session_id,i.task_id,
          CASE WHEN EXISTS(SELECT FROM ops.takedown_report r WHERE r.setup_session_id=i.setup_session_id AND r.task_id=i.task_id)
            OR EXISTS(SELECT FROM ops.takedown_check k WHERE k.setup_session_id=i.setup_session_id AND k.container_id=ANY(i.prior||i.desired))
            OR EXISTS(SELECT FROM ops.setup_movement_event e WHERE e.setup_session_id=i.setup_session_id
              AND e.container_id=ANY(i.prior||i.desired) AND starts_with(e.notes,'TAKEDOWN'))
          THEN i.prior ELSE i.desired END AS container_ids,false AS material_explicit
        FROM inputs i
      )
      (SELECT * FROM expected EXCEPT ALL SELECT * FROM ops.takedown_plan_material)
      UNION ALL
      (SELECT * FROM ops.takedown_plan_material EXCEPT ALL SELECT * FROM expected)
    )"""


def initial_seed_condition(prior):
    return """NOT EXISTS(SELECT FROM ref.takedown_task_material)
      AND NOT EXISTS(SELECT FROM ops.takedown_group_pack_event)
      AND NOT EXISTS(SELECT FROM ref.takedown_task WHERE material_explicit)
      AND NOT EXISTS(SELECT FROM ops.takedown_report WHERE task_snapshot IS NOT NULL
        OR planned_task_id IS DISTINCT FROM task_id OR plan_revision IS NULL)
      AND (SELECT array_agg(container_id ORDER BY container_id) FROM ref.takedown_group_pack_container
        WHERE enabled)=ARRAY[34,131,186]
      AND (SELECT count(*) FROM ref.takedown_group_pack_container)=3
      AND """ + initial_snapshot_condition(prior)


class Phase3Release(TakedownRelease):
    # All maintenance, validated snapshot, source promotion, mail-idle protection,
    # final fence/ONLINE proof and STOP recovery are the existing PR503/#37 runner.
    def source_baseline(self, promoted=False):
        expected = CANDIDATE if promoted else OLD
        require(self.git('rev-parse','HEAD',root=SETUP)==expected
                and not self.git('status','--porcelain',root=SETUP), 'Unexpected or dirty Setup source')
        require(self.git('rev-parse','HEAD')==SHARED
                and not self.git('status','--porcelain'), 'Unexpected or dirty shared source')

    def capture(self):
        # The four new tables and three new columns are validated separately.
        # Every existing business column, including canonical relationships,
        # existing labor, issued plans and physical observations, must match.
        excluded = ','.join("'" + t + "'" for t in NEW_TABLES)
        return self.sql(r"""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
          SELECT format($q$SELECT json_build_object('table',%L,'digest',
            md5(coalesce(string_agg(h,'' ORDER BY h),''))) FROM
            (SELECT md5((to_jsonb(t) - %L::text[])::text) AS h FROM %I.%I t) rows;$q$,
            n.nspname||'.'||c.relname,
            CASE n.nspname||'.'||c.relname WHEN 'ref.takedown_task' THEN '{material_explicit}'
              WHEN 'ops.takedown_report' THEN '{task_snapshot,planned_task_id}' ELSE '{}' END,
            n.nspname,c.relname)
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('ref','ops','stage') AND c.relkind IN ('r','p')
            AND (n.nspname||'.'||c.relname) NOT IN (""" + excluded + r""")
          ORDER BY n.nspname,c.relname
          \gexec
          ROLLBACK;""")

    def scripts(self):
        # Strip only each reviewed outer wrapper; the three migrations commit
        # together, including the validation of initial data, or none do.
        scripts=[]
        for path in MIGRATIONS:
            source=self.git('show',CANDIDATE+':'+path)
            require(re.findall(r'^(?:BEGIN|COMMIT|ROLLBACK);$',source,re.M)==['BEGIN;','COMMIT;']
                    and source.endswith('COMMIT;'),'Unexpected migration boundaries')
            scripts.append(source.split('BEGIN;',1)[1][:-7])
        return '\n'.join(scripts)

    def database_conditions(self, installed):
        checks=["to_regclass('ops.takedown_pack_status') IS NOT NULL",
                "to_regclass('ops.takedown_required') IS NOT NULL",
                "to_regclass('ref.takedown_task_resource') IS NOT NULL",
                "to_regclass('ops.takedown_scan_picker') IS NOT NULL",
                "to_regprocedure('ops.plan_takedown_resources(text,integer,jsonb)') IS NOT NULL",
                "EXISTS(SELECT FROM ref.container_type WHERE container_type_id=8 AND lower(btrim(container_type_name))='trailer')",
                "3=(SELECT count(*) FROM ref.container WHERE container_id IN (34,131,186) AND container_type_id=8)"]
        for name in NEW_TABLES+NEW_VIEWS:
            checks.append("to_regclass('%s') IS %sNULL" % (name,'NOT ' if installed else ''))
        for table,col in [('ref.takedown_task','material_explicit'),('ops.takedown_report','task_snapshot'),
                          ('ops.takedown_report','planned_task_id')]:
            checks.append(("" if installed else "NOT ") + f"""EXISTS(SELECT FROM pg_attribute
                WHERE attrelid='{table}'::regclass AND attname='{col}' AND NOT attisdropped)""")
        # Match exact committed function definitions and privileges; the internal
        # group writer must never be executable by the application role.
        source=self.scripts()
        for sig,allowed in FUNCTIONS:
            if not installed:
                checks.append(f"to_regprocedure('{sig}') IS NULL")
                continue
            name=sig.split('(')[0]
            body=re.search(r'CREATE OR REPLACE FUNCTION '+re.escape(name)+r'\(.*?AS (\$[a-z_]*\$)(.*?)\1;',source,re.S)
            require(body is not None,'Reviewed function missing: '+name)
            digest=hashlib.md5(body.group(2).encode()).hexdigest()
            checks.append(f"""EXISTS(SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('{sig}')
                AND p.prosecdef AND md5(p.prosrc)='{digest}' AND pg_get_userbyid(p.proowner)='msbadmin'
                AND EXISTS(SELECT FROM unnest(p.proconfig) s WHERE s LIKE 'search_path=pg_catalog,%')
                AND has_function_privilege('fieldwiring_app',p.oid,'EXECUTE') IS {str(allowed).upper()}
                AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
                  WHERE a.grantee=0 AND a.privilege_type='EXECUTE'))""")
        if installed:
            for name in NEW_TABLES:
                checks.append(f"NOT has_table_privilege('fieldwiring_app','{name}','INSERT,UPDATE,DELETE,TRUNCATE')")
            for name in ('ops.takedown_plan_material','ops.takedown_group_pack_event','ops.takedown_catalog_required',
                         'ops.takedown_stage_material','ops.takedown_trailer_units','ops.takedown_pack_groups','ops.takedown_group_pack_units'):
                checks.append(f"has_table_privilege('fieldwiring_app','{name}','SELECT')")
            checks.append("""3=(SELECT count(*) FROM pg_attribute WHERE attrelid='ops.takedown_report'::regclass
                AND attname IN ('plan_revision','work_date','shift') AND NOT attnotnull AND NOT attisdropped)""")
            checks.append("""5=(SELECT count(*) FROM pg_constraint WHERE convalidated AND
              ((conrelid='ops.takedown_report'::regclass AND conname IN ('takedown_report_season_fk',
                'takedown_report_task_fk','takedown_report_plan_fk','takedown_report_planning_context'))
               OR (conrelid='ops.takedown_check_event'::regclass AND conname='takedown_loader_event')))""")
        return ' AND '.join(checks)

    def database_gate(self, installed):
        require(self.sql('BEGIN READ ONLY; SELECT '+self.database_conditions(installed)+'; ROLLBACK;')=='t',
                'Unexpected Phase 3 database schema, function or privilege')

    def validate(self):
        self.database_gate(True)
        require(self.sql('BEGIN READ ONLY; SELECT '+initial_seed_condition(self.m['frozen_prior'])+'; ROLLBACK;')=='t',
                'Unexpected initial material snapshot, group policy or event')

    def apply_migrations(self):
        self.source_baseline()
        self.database_gate(False)
        self.m['frozen_prior']=json.loads(self.sql(PRIOR_SQL))
        self.journal()
        # Validate seed rows before COMMIT, while the controller is still fenced.
        self.sql('BEGIN;\n'+self.scripts()+ '\nDO $release$ BEGIN IF ('+
                 initial_seed_condition(self.m['frozen_prior'])+') IS NOT TRUE THEN RAISE EXCEPTION '+
                 "'Phase 3 seed validation failed'; END IF; END $release$;\nCOMMIT;")

    def preflight(self):
        require(self.m==MANIFEST,'Unreviewed Phase 3 release manifest')
        self.mark('ONLINE PR505 preflight')
        self.online()
        self.source_baseline()
        self.health(OLD_VERSION)
        require(not self.run(['ss','-ltnH','sport = :8898']),'Preview still active; finish CLEAN EXIT')
        self.git('fetch','origin','+refs/heads/main:refs/remotes/origin/main')
        self.git('merge-base','--is-ancestor',CANDIDATE,'origin/main')
        self.git('merge-base','--is-ancestor',OLD,CANDIDATE)
        require(self.git('rev-parse',CANDIDATE+'^{tree}')==TREE,'Accepted candidate tree differs')
        require(self.git('diff','--name-only',OLD,CANDIDATE,'--','Setup/Database')=='\n'.join(sorted(MIGRATIONS)),
                'Unexpected database delta; do not deploy')
        require(self.source_version(CANDIDATE)==VERSION and
                "CLIENT_BUILD = '"+VERSION+"'" in self.git('show',CANDIDATE+':Setup/Application/setup_catalog_dirty_guard.js'),
                'Accepted server/client version differs')
        self.m['migration_blobs']={path:self.git('rev-parse',CANDIDATE+':'+path) for path in MIGRATIONS}
        self.journal()
        self.database_gate(False)
        self.mail_preflight()
        self.worktree=tempfile.mkdtemp(prefix='msb-505-release-',dir='/tmp')
        os.chmod(self.worktree,0o755)
        self.git('worktree','add','--detach',self.worktree,CANDIDATE)
        self.regression(self.worktree)
        self.source_baseline()
        self.online()
        self.database_gate(False)
        (self.root/'online-fingerprint-probe.jsonl').write_text(self.capture()+'\n')
        self.mark('PR505 preflight PASS; Production unchanged')

    def live_validation(self):
        self.source_baseline(promoted=True)
        self.health(VERSION)
        self.database_gate(True)
        self.regression(SETUP)
        self.mail_validate()

    def after_reopen(self):
        snapshot=json.loads((self.root/'snapshot.json').read_text())
        print('PR505 rollback snapshot: '+snapshot['path'],flush=True)
        print('PR505 snapshot SHA256: '+snapshot['sha256'],flush=True)
        print('PR505 live Setup: '+CANDIDATE+' / '+VERSION,flush=True)


if __name__=='__main__':
    def interrupted(sig,frame):
        raise KeyboardInterrupt('PR505 deployment interrupted '+str(sig))
    signal.signal(signal.SIGTERM,interrupted)
    signal.signal(signal.SIGHUP,interrupted)
    orchestrator.Deploy=Phase3Release
    raise SystemExit(orchestrator.main())
