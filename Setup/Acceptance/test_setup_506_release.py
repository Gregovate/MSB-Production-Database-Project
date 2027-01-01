"""PR506 exact-profile release contract (no source/DB writes in these tests)."""
import json
from pathlib import Path
import sys

import pytest

HERE=Path(__file__).parent
sys.path.insert(0,str(HERE))
import setup_506_release as release
from setup_maintenance_deploy import Deploy, Stop


def runner():
    obj=object.__new__(release.WorkshopRelease)
    obj.git=lambda *a:(HERE.parents[1]/a[1].split(':',1)[1]).read_text().strip()
    return obj


def test_exact_manifest_and_reuse():
    assert json.loads((HERE/'setup_506_release.json').read_text())==release.MANIFEST
    assert release.WorkshopRelease.deploy is Deploy.deploy
    assert release.WorkshopRelease.promote_source is Deploy.promote_source
    assert release.WorkshopRelease.before_reopen is release.TakedownRelease.before_reopen
    wrapper=(HERE/'run_setup_506_release.ps1').read_text()
    assert release.CANDIDATE in wrapper and 'merge-base' in wrapper
    assert 'if ($Deploy)' in wrapper and 'setup_503_release.py' in wrapper


def test_function_gate_and_transaction():
    obj=runner()
    pre,post=obj.database_conditions(False),obj.database_conditions(True)
    assert f"to_regprocedure('{release.SIGNATURE}') IS NULL" in pre
    # Exact Production CRLF body and exact repository LF body; no wildcard,
    # no arbitrary whitespace rewriting, no relaxation of the post gate.
    assert "md5(p.prosrc) IN ('6416c8f0e732467a2a9883325a0f68b1','9328f7d7ae7ef1c16234628fa1803eda')" in pre
    assert "9328f7d7ae7ef1c16234628fa1803eda" not in post
    assert "6416c8f0e732467a2a9883325a0f68b1" not in post
    assert 'md5(p.prosrc)' in post and "can_move_setup_assets" in post
    assert "has_function_privilege('fieldwiring_app',p.oid,'EXECUTE')" in post
    assert 'aclexplode' in post and 'NOT has_table_privilege' in post
    calls=[]
    obj.sql=lambda s:calls.append(s) or 't'
    obj.source_baseline=lambda:None
    obj.apply_migrations()
    assert calls[-1].count('BEGIN;')==1 and calls[-1].count('COMMIT;')==1
    assert 'Workshop function validation failed' in calls[-1]
    assert any('directus_app=X/msbadmin' in sql for sql in calls[:-1])
    assert release.PREVIEW_FIXTURE not in release.MANIFEST['migrations']
    obj.capture()
    assert 'to_jsonb(t)::text' in calls[-1] and 'existing_function_acl_and_definition' in calls[-1]
    assert 'default_acl' in calls[-1] and 'pg_default_acl' in calls[-1]
    obj.sql=lambda s:'f'
    with pytest.raises(Stop):
        obj.database_gate(True)
    with pytest.raises(Stop,match='default function ACL'):
        obj.default_acl_gate()


if __name__ == '__main__':
    # Exercise the actual deployment predicates in the existing isolated SQL fixture.
    obj = runner()
    print(json.dumps(dict(pre=obj.database_conditions(False),
                          post=obj.database_conditions(True), scripts=obj.scripts())))
