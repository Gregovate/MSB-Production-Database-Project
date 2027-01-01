"""Pinned governed release and fail-closed gate tests; no Production access."""
import json
from pathlib import Path
import sys
import pytest
HERE=Path(__file__).parent
sys.path.insert(0,str(HERE))
import setup_510_release as release
from setup_maintenance_deploy import Deploy, Stop


def test_release_scope():
    assert json.loads((HERE/'setup_510_release.json').read_text())==release.MANIFEST
    assert release.BulkCountRelease.deploy is Deploy.deploy
    assert release.BulkCountRelease.promote_source is Deploy.promote_source
    assert release.MANIFEST['migrations']==[release.MIGRATION]
    assert release.OLD=='1eeddda507fade4a41fb65222ded6fa96742ccfa'
    migration=(HERE.parents[1]/release.MIGRATION).read_text()
    assert migration.count('BEGIN;')==migration.count('COMMIT;')==1
    assert 'REVOKE ALL ON FUNCTION ops.takedown_captain_count' in migration
    assert 'GRANT EXECUTE ON FUNCTION ops.takedown_captain_count' in migration
    assert release.CANDIDATE in (HERE/'run_setup_510_release.ps1').read_text()


def test_database_and_fingerprint_gates():
    obj=object.__new__(release.BulkCountRelease)
    calls=[]
    obj.sql=lambda q:calls.append(q) or ('100\n25' if 'SET LOCAL ROLE' in q else 't')
    obj.database_gate(False)
    assert "NOT (to_regprocedure('ops.takedown_captain_count" in calls[-1]
    obj.database_gate(True)
    assert "NOT has_function_privilege('directus_app'" in calls[-2]
    assert 'SET LOCAL ROLE fieldwiring_app' in calls[-1]
    obj.capture()
    assert '\\gexec' in calls[-1]
    assert "c.relname='takedown_bulk_groups'" in calls[-1]
    assert "p.proname='takedown_captain_count'" in calls[-1]
    assert 'pg_default_acl' in calls[-1]
    obj.sql=lambda q:'f'
    with pytest.raises(Stop): obj.database_gate(False)
    with pytest.raises(Stop): obj.database_gate(True)
