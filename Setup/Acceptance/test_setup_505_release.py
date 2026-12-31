"""Release harness contracts; the PGlite Takedown suite executes the generated SQL."""
import json
from pathlib import Path
import sys

import pytest

HERE=Path(__file__).parent
sys.path.insert(0,str(HERE))
import setup_505_release as release
from setup_maintenance_deploy import Deploy, Stop


def runner():
    obj=object.__new__(release.Phase3Release)
    def git(*args):
        assert args[0]=='show' and args[1].startswith(release.CANDIDATE+':')
        return (HERE.parents[1]/args[1].split(':',1)[1]).read_text().strip()
    obj.git=git
    obj.m={}
    return obj


def test_release_manifest_and_existing_orchestrator():
    assert json.loads((HERE/'setup_505_release.json').read_text())==release.MANIFEST
    assert release.Phase3Release.deploy is Deploy.deploy
    assert release.Phase3Release.promote_source is Deploy.promote_source
    assert release.Phase3Release.before_reopen is release.TakedownRelease.before_reopen
    wrapper=(HERE/'run_setup_505_release.ps1').read_text()
    assert release.CANDIDATE in wrapper
    assert 'merge-base' in wrapper and "if ($Deploy)" in wrapper
    assert 'setup_503_release.py' in wrapper


def test_migration_transaction_guard_and_function_privileges():
    obj=runner()
    source=obj.scripts()
    assert '\nCOMMIT;' not in source
    assert 'CREATE OR REPLACE FUNCTION ops.takedown_trailer_check' in source
    pre,post=obj.database_conditions(False),obj.database_conditions(True)
    for name in release.NEW_TABLES+release.NEW_VIEWS:
        assert f"to_regclass('{name}') IS NULL" in pre
        assert f"to_regclass('{name}') IS NOT NULL" in post
    assert post.count('md5(p.prosrc)')==5
    assert post.count("has_function_privilege('fieldwiring_app',p.oid,'EXECUTE') IS FALSE")==1
    assert post.count("has_function_privilege('fieldwiring_app',p.oid,'EXECUTE') IS TRUE")==4
    obj.git=lambda *args:'BEGIN;\nCOMMIT;\nBEGIN;\nCOMMIT;'
    with pytest.raises(Stop,match='transaction|boundaries'):
        obj.scripts()


def test_frozen_preservation_and_precommit_validation():
    obj=runner()
    calls=[]
    prior=[dict(setup_session_id=2,task_id=8,prior=[34,None])]
    obj.sql=lambda s: calls.append(s) or (json.dumps(prior) if s==release.PRIOR_SQL else 't')
    obj.source_baseline=lambda:None
    obj.journal=lambda:None
    obj.apply_migrations()
    assert obj.m['frozen_prior']==prior
    assert calls[-1].count('\nCOMMIT;')==1 and calls[-1].count('BEGIN;')==1
    assert 'Phase 3 seed validation failed' in calls[-1]
    assert 'EXCEPT ALL' in calls[-1] and '[34,null]' in calls[-1]
    obj.capture()
    for name in release.NEW_TABLES:
        assert name in calls[-1]
    assert '{material_explicit}' in calls[-1] and '{task_snapshot,planned_task_id}' in calls[-1]
    assert 'ref.display' not in calls[-1]  # generic digest includes every existing ref table
    obj.validate()
    obj.sql=lambda s:'f'
    with pytest.raises(Stop):
        obj.database_gate(True)


if __name__=='__main__':
    # Reuse the exact SQL generator in the existing isolated PGlite fixture.
    obj=runner()
    if len(sys.argv)>1 and sys.argv[1]=='--seed':
        print(release.initial_seed_condition(json.load(sys.stdin)))
    else:
        print(json.dumps(dict(prior=release.PRIOR_SQL,pre=obj.database_conditions(False),
                              post=obj.database_conditions(True),scripts=obj.scripts())))
