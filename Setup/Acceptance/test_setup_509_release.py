"""Production release scope and failure gates; no actual production connections."""
import json
from pathlib import Path
import sys

import pytest

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import setup_509_release as release
from setup_maintenance_deploy import Deploy, Stop


def test_release_scope():
    assert json.loads((HERE/'setup_509_release.json').read_text()) == release.MANIFEST
    assert release.StorageRelease.deploy is Deploy.deploy
    assert release.StorageRelease.promote_source is Deploy.promote_source
    assert release.MANIFEST['migrations'] == [release.MIGRATION]
    migration = (HERE.parents[1]/release.MIGRATION).read_text()
    assert 'GRANT SELECT (location_code, is_active)' in migration
    assert migration.count('BEGIN;') == migration.count('COMMIT;') == 1
    assert release.CANDIDATE in (HERE/'run_setup_509_release.ps1').read_text()


def test_database_gates_and_fingerprint():
    obj = object.__new__(release.StorageRelease)
    calls = []
    obj.sql = lambda query: calls.append(query) or ('100' if 'SET LOCAL ROLE' in query else 't')
    obj.database_gate(False)
    assert 'NOT (has_column_privilege' in calls[-1]
    assert 'ops.takedown_scan_picker g' in calls[-1]
    obj.database_gate(True)
    assert 'SET LOCAL ROLE fieldwiring_app' in calls[-1]
    assert 'WHERE is_active ORDER BY location_code' in calls[-1]
    obj.capture()
    assert '\\gexec' in calls[-1]
    assert "a.attname IN ('location_code','is_active')" in calls[-1]
    assert "x.privilege_type='SELECT' AND NOT x.is_grantable" in calls[-1]
    assert 'pg_default_acl' in calls[-1]
    obj.sql = lambda query: 'f'
    with pytest.raises(Stop):
        obj.database_gate(False)
    with pytest.raises(Stop):
        obj.database_gate(True)
