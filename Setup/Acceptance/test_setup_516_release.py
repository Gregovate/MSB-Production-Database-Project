"""No Production, systemd, or mail access in these release tests."""
from unittest.mock import Mock, patch
import pytest
import setup_516_release as release

SHARED = 'b463f10d852d30b24aacf8e9657622ef93ed08de'


def test_pinned_source_and_rollback():
    assert release.source.TARGET == '1ed4bb3011a8b713bf031332f037e0a8c7730e61'
    assert release.previous.OLD == release.source.EXPECTED_OLD == '3908a628b193206b75bdfb78367a241bb5d57341'
    assert release.source.OLD_VERSION == release.source.VERSION == 'V0.3.158-container-pack'
    assert release.Release.rollback is release.source.Installer.rollback


@pytest.mark.parametrize('shared,live', [('drift', release.OLD), (SHARED, 'drift')])
def test_drift_stops_before_deploy(shared,live):
    runner = Mock()
    runner.git.side_effect = [shared, live]
    with patch.object(release.source.Installer, 'deploy') as install:
        with pytest.raises(RuntimeError):
            release.Release.deploy(runner)
        install.assert_not_called()
        runner.mail_preflight.assert_not_called()


def test_mail_preservation_surrounds_source_install():
    runner = Mock()
    runner.git.side_effect = [SHARED, release.OLD]
    events = []
    runner.mail_preflight.side_effect = lambda: events.append('before')
    runner.mail_validate.side_effect = lambda: events.append('after')
    with patch.object(release.source.Installer, 'deploy', lambda self: events.append('source')):
        release.Release.deploy(runner)
    assert events == ['before', 'source', 'after']
