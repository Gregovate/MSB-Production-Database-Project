"""The general browser clone grants read broadly; replay this one table from live evidence."""
from pathlib import Path
import os
import subprocess
import sys

import pytest

HERE = Path(__file__).parent


@pytest.mark.parametrize("grant", [
    "-- No existing storage-location SELECT grants",
    "GRANT SELECT (location_code) ON TABLE ref.storage_location TO fieldwiring_app;",
    "GRANT SELECT ON TABLE ref.storage_location TO fieldwiring_app;",
    "",
])
def test_storage_acl_replay_is_disposable_only(tmp_path, grant):
    script = (HERE / 'setup_disposable_browser_preview_server.sh').read_text()
    block = script.split('# Permission-sensitive #504 acceptance:', 1)[1].split(
        'echo "--- Apply candidate migrations', 1)[0]
    block = '# Permission-sensitive #504 acceptance:' + block
    shell = tmp_path / 'test.sh'
    shell.write_text('set -euo pipefail\n'
        'MIGRATIONS=("Setup/Database/423_takedown_storage_location_read.sql")\n'
        'PROD_CONTAINER=production; PROD_DB=msb; DB_ACTOR=msbadmin\n'
        'TEST_CONTAINER=msb-setup-browser-preview-test; TEST_DB=msb_setup_browser_preview\n'
        'psql_test() { printf "%s\\n" "$*" >> "$CALLS"; if [[ "$*" == "-q" ]]; then cat >> "$CALLS"; fi; }\n'
        + block)
    shim = tmp_path / 'sudo'
    shim.write_text('#!' + sys.executable + '\n' +
        'import os,sys\n'
        'assert sys.argv[1:4] == ["docker","exec","production"]\n'
        'sql=sys.argv[-1]\n'
        'assert "BEGIN READ ONLY;" in sql and "ROLLBACK;" in sql\n'
        'assert "has_column_privilege" in sql and "has_table_privilege" in sql\n'
        'assert "REVOKE" not in sql\n'
        'print(os.environ["GRANT"])\n')
    shim.chmod(0o755)
    calls = tmp_path / 'calls'
    r = subprocess.run(['bash', str(shell)], env=dict(os.environ,
        PATH=str(tmp_path)+os.pathsep+os.environ['PATH'], GRANT=grant, CALLS=str(calls)),
        text=True, capture_output=True)
    if not grant:
        assert r.returncode == 23 and not calls.exists()
    else:
        assert r.returncode == 0, r.stderr
        assert calls.read_text().splitlines() == [
            '-c REVOKE SELECT ON TABLE ref.storage_location FROM fieldwiring_app;', '-q', grant]
