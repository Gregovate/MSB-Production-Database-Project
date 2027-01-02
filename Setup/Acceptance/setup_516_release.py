#!/usr/bin/env python3
"""#516 Accepted Setup source only. Reuse #502 preservation and #88 rollback."""
from datetime import datetime, timezone
import fcntl
from pathlib import Path
import signal
import sys

import setup_502_release as previous
from setup_502_release import source, require

# Both builds report the same version. Exact detached commit checks are essential.
CANDIDATE = '1ed4bb3011a8b713bf031332f037e0a8c7730e61'
OLD = '3908a628b193206b75bdfb78367a241bb5d57341'
VERSION = 'V0.3.158-container-pack'
previous.OLD = source.EXPECTED_OLD = OLD
source.TARGET = CANDIDATE
source.OLD_VERSION = source.VERSION = VERSION


class Release(previous.Release):
    def __init__(self):
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        self.root = Path('/home/msbadmin/setup-deployment-reports') / ('PR516-source-' + stamp)
        self.root.mkdir(parents=True)
        self.log = (self.root / 'report.txt').open('w', buffering=1)
        self.candidate = '/tmp/' + self.root.name
        self.advanced = self.worktree_created = self.mail_advanced = False
        self.before = None
        self.mail_before = {}

    def focused_regression(self, root):
        super().focused_regression(root)
        # Isolate the brief fixtures from the production host monkey patches.
        self.regression(root, ['Setup/Application/test_512_takedown_brief.py',
                               'Setup/Application/test_512_field_reliability.py'])

    def deploy(self):
        source.SHARED = self.git('rev-parse', 'HEAD')
        require(source.SHARED == 'b463f10d852d30b24aacf8e9657622ef93ed08de', 'Shared checkout changed')
        require(self.git('rev-parse', 'HEAD', root=source.LIVE) == OLD, 'Unexpected live Setup')
        self.mail_preflight()
        print('STAGE PR516 source-only preflight; Production unchanged', flush=True)
        source.Installer.deploy(self)
        self.mail_validate()
        print('STAGE PR516 live Setup ' + CANDIDATE + ' / ' + VERSION, flush=True)


def main():
    signal.signal(signal.SIGTERM, source.interrupted)
    signal.signal(signal.SIGINT, source.interrupted)
    with open('/home/msbadmin/.msb-production-deploy.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        release = Release()
        status = 0
        try:
            release.deploy()
        except Exception as exc:
            release.log.write('STOP ' + repr(exc) + '\n')
            status = 1
            try:
                release.rollback()
            except Exception as recovery:
                release.log.write('ROLLBACK FAILED ' + repr(recovery) + '\n')
        finally:
            try:
                release.cleanup()
            except Exception as exc:
                release.log.write('CLEANUP FAILED ' + repr(exc) + '\n')
                status = 1
            release.log.close()
        print(('STOP: inspect retained report; do not retry' if status else
               'PASS: PR516 scanner and manager brief installed; mail service unchanged; no email sent; protected live check pending')
              + '; report: ' + str(release.root), flush=True)
        return status


if __name__ == '__main__':
    sys.exit(main())
