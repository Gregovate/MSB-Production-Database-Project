"""#504 one-label return and missed-receipt release; reuse #88 source-only engine.

Authority: Setup_Source_Only_Application_Deployment_Runbook.md.
No schema, data migration, maintenance controller, or shared-service mutation.
"""
import ast
import json
from datetime import datetime, timezone
from pathlib import Path
import signal
import sys
import setup_88_report_source_only_deploy as engine

TARGET = '054004a89ee9ddc270c75f46a14b1db3eda3c052'
TREE = '24444488cc7f4a43ef63f1fb6831d01e115ef752'
OLD = '07a1c519d65007eb0c30a9a2f1a5cfcafdfb640f'
SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'
VERSION = 'V0.3.151-integral-display-load'
OLD_VERSION = 'V0.3.150-workshop-destination'
TESTS = [
    'Setup/Application/test_423_workshop_receiving.py',
    'Setup/Application/test_423_scan_pick.py',
    'Setup/Application/test_setup_88_pick_mode_contract.py',
    'Setup/Application/test_setup_production_contract.py',
    'Setup/Application/test_setup_dirty_edit_guard_contract.py',
]
require = engine.require


class ReceiptInstaller(engine.Installer):
    def __init__(self):
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        self.root = Path('/home/msbadmin/setup-deployment-reports') / ('PR509-504-' + stamp)
        self.root.mkdir(parents=True, exist_ok=False)
        self.log = (self.root/'report.txt').open('w', buffering=1)
        self.candidate = '/tmp/' + self.root.name
        self.advanced = self.worktree_created = False
        self.before = None

    def stage(self, message):
        print('STAGE '+message, flush=True)
        self.log.write('STAGE '+message+'\n')

    def fingerprint(self):
        # Preserve the existing #88 boundary and the annual Takedown evidence.
        base = super().fingerprint()
        tables = ('ops.takedown_check','ops.takedown_check_event','ops.takedown_override',
                  'ops.takedown_plan','ops.takedown_scan_picker')
        queries = [f"SELECT '{t}' name,jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text) v FROM {t} r" for t in tables]
        sql = "BEGIN READ ONLY; SELECT md5(string_agg(coalesce(v::text,'null'),'' ORDER BY name)) FROM (" + ' UNION ALL '.join(queries) + ") q; COMMIT;"
        digest = self.run(['sudo','docker','exec','-i','msb-postgres','psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','msbadmin','-d','msb'],input=sql)
        require(len(digest)==32 and all(c in '0123456789abcdef' for c in digest),'Unexpected Takedown fingerprint')
        return base + ':' + digest

    def report_read_probe(self):
        # The exact changed SELECT must compile under the actual read role.
        source = self.git('show', TARGET+':Setup/Application/setup_movement_repository.py')
        cls = next(n for n in ast.parse(source).body if isinstance(n,ast.ClassDef) and n.name=='SetupMovementRepository')
        fn = next(n for n in cls.body if isinstance(n,ast.FunctionDef) and n.name=='_receiving_unit')
        q = next(n.args[0].value for n in ast.walk(fn) if isinstance(n,ast.Call)
                 and isinstance(n.func,ast.Attribute) and n.func.attr=='execute')
        require(q.lstrip().startswith('SELECT') and q.count('%s')==2,'Receipt read query changed')
        sql = 'BEGIN READ ONLY; SET LOCAL ROLE fieldwiring_app;\n'
        for cid in (93,215):
            query=q.replace('%s','2026',1).replace('%s',str(cid),1)
            sql+='SELECT count(*) FROM ('+query+') AS probe;\n'
        sql+='ROLLBACK;'
        result=self.run(['sudo','docker','exec','-i','msb-postgres','psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','msbadmin','-d','msb'],input=sql)
        require(result.splitlines()==['1','1'],'Actual C093/C215 receipt projection not available')

    def deploy(self):
        self.stage('ONLINE source-only preflight')
        require(not self.run(['ss','-ltnH','sport = :8898']),'Dispose preview with CLEAN EXIT before release')
        require(self.git('rev-parse','HEAD',root=engine.LIVE)==OLD,'Unexpected live Setup SHA')
        require(self.git('rev-parse','HEAD')==SHARED,'Unexpected shared SHA')
        require(not self.git('status','--porcelain',root=engine.LIVE) and not self.git('status','--porcelain'),'Dirty working tree')
        require(not self.git('branch','--show-current',root=engine.LIVE),'Setup worktree must be detached')
        self.health(OLD_VERSION)
        self.log.write('Initial preflight fingerprint (field work may continue): '+self.fingerprint()+'\n')
        self.git('fetch','origin','+refs/heads/main:refs/remotes/origin/main')
        self.git('merge-base','--is-ancestor',TARGET,'origin/main')
        self.git('merge-base','--is-ancestor',OLD,TARGET)
        require(self.git('rev-parse',TARGET+'^{tree}')==TREE,'Accepted tree differs')
        paths=self.git('diff','--name-only',OLD,TARGET).splitlines()
        require(all(p.startswith(('Setup/Application/','Setup/Acceptance/','Docs/')) for p in paths),
                'Change outside application/acceptance/docs boundary')
        require(not self.git('diff','--name-only',OLD,TARGET,'--','Setup/Database'),'Database source changed')
        require('PRODUCTION_VERSION = "'+VERSION+'"' in self.git('show',TARGET+':Setup/Application/production_backend.py'),'Server version differs')
        require("CLIENT_BUILD = '"+VERSION+"'" in self.git('show',TARGET+':Setup/Application/setup_catalog_dirty_guard.js'),'Client version differs')
        self.git('worktree','add','--detach',self.candidate,TARGET)
        self.worktree_created=True
        self.run(['sudo','python3',self.candidate+'/Setup/Acceptance/check_setup_ui_update_date.py','--repository',engine.REPO,'--target',TARGET])
        self.regression(self.candidate,TESTS)
        self.report_read_probe()
        self.stage('candidate regression and actual-role read PASS; Production unchanged')
        # No pause while fetching/testing. Only the final before/after fingerprint
        # and service restart require a short period without legitimate writes.
        print('Pause Setup scans/edits now. Do not pause the database or other services.',flush=True)
        require(input('Type DEPLOY once ready: ').strip()=='DEPLOY','Operator ended before mutation')
        self.before=self.fingerprint()
        require(self.git('rev-parse','HEAD',root=engine.LIVE)==OLD and not self.git('status','--porcelain',root=engine.LIVE),'Live drift during preflight')
        self.log.write('Authority: Gregovate/MSB-Server-Management — docs/server/Setup_Source_Only_Application_Deployment_Runbook.md\nProcedure: Controlled Production Mutation\nThis step: advance only /opt/msb-setup from '+OLD+' to '+TARGET+'\n')
        self.stage('source promotion; no database maintenance')
        self.advanced=True
        self.git('checkout','--detach',TARGET,root=engine.LIVE)
        require(self.git('rev-parse','HEAD',root=engine.LIVE)==TARGET and not self.git('status','--porcelain',root=engine.LIVE),'Deployment identity differs')
        self.run(['sudo','systemctl','restart','msb-setup.service'])
        self.health(VERSION)
        # Focus on the receipt and API regression during the short edit pause.
        self.regression(engine.LIVE,[TESTS[0]])
        self.report_read_probe()
        require(self.git('rev-parse','HEAD')==SHARED,'Shared checkout moved')
        require(self.fingerprint()==self.before,'Fingerprint changed: inspect report; no database restore')
        (self.root/'result.json').write_text(json.dumps(dict(result='PASS',old_setup=OLD,target=TARGET,
            version=VERSION,fingerprint=self.before,migration=None,operator_production_check='PENDING'),indent=2)+'\n')
        self.stage('source-only PASS; resume Setup scans; protected live check pending')


def main():
    engine.TARGET,engine.EXPECTED_OLD,engine.SHARED=TARGET,OLD,SHARED
    engine.VERSION,engine.OLD_VERSION=VERSION,OLD_VERSION
    signal.signal(signal.SIGTERM,engine.interrupted)
    signal.signal(signal.SIGINT,engine.interrupted)
    with open('/home/msbadmin/.msb-production-deploy.lock','a') as lock:
        engine.fcntl.flock(lock,engine.fcntl.LOCK_EX|engine.fcntl.LOCK_NB)
        installer=ReceiptInstaller()
        status=0
        try:
            installer.deploy()
        except Exception as exc:
            installer.log.write('STOP '+repr(exc)+'\n')
            status=1
            try:
                installer.rollback()
            except Exception as err:
                installer.log.write('ROLLBACK CHECK FAILED '+repr(err)+'\n')
        finally:
            try:
                installer.cleanup()
            except Exception as err:
                installer.log.write('CLEANUP FAILED '+repr(err)+'\n')
                status=1
            installer.log.close()
        print(('STOP: do not retry; inspect report: ' if status else 'PASS: source-only release; resume Setup; retain report: ')+str(installer.root),flush=True)
        return status


if __name__=='__main__':
    sys.exit(main())
