"""Behavioral tests for audience separation, season boundaries and no replay."""
from datetime import datetime
import json
from unittest.mock import Mock
from zoneinfo import ZoneInfo

import pytest
from setup_qc_reminders import CREW, dispatch, plan_reminders, render, run

TZ = ZoneInfo('America/Chicago')
NOW = datetime(2026, 12, 24, 6, 0, tzinfo=TZ)
CONFIG = {'season_year': 2026, 'start_date': '2026-09-17',
          'crew_recipient': CREW, 'reader_email': 'gliebig@sheboyganlights.org',
          'enabled': True}


def finding(ident, status='OPEN', owner=None, **extra):
    return dict(qc_finding_id=ident, setup_session_task_id=100, status=status,
                claimed_by_person_id=owner, stage_key='14', stage_name='Icicle Tunnel',
                scene_name='Arches', title='Lights out', **extra)


def snapshot(*rows, signed=False):
    return {'findings': list(rows), 'final_gates': [{'task_id': 100}],
            'signoffs': [{'setup_session_task_id': 100}] if signed else []}


def person(ident, email='rick@sheboyganlights.org', active=True):
    return {'person_id': ident, 'email': email, 'active_flag': active}


def test_auditor_claim_does_not_hide_unclaimed_repair():
    s = snapshot(finding(1), finding(2, 'CLAIMED', 4))
    s['auditors'] = [{'setup_session_task_id': 100, 'person_id': 4}]
    groups, held = plan_reminders(s, [person(4)])
    assert [f['qc_finding_id'] for f in groups[CREW]] == [1]
    assert [f['qc_finding_id'] for f in groups['rick@sheboyganlights.org']] == [2]
    assert held == []


@pytest.mark.parametrize('status', ['AWAITING_RETEST', 'VERIFIED'])
def test_repaired_and_verified_excluded(status):
    assert plan_reminders(snapshot(finding(1, status, 4)), [person(4)]) == ({}, [])


def test_accepted_retired_and_signed_off_excluded():
    assert plan_reminders(snapshot(finding(1, accepted_work_order_id=446)), []) == ({}, [])
    s = snapshot(finding(1)); s['final_gates'] = []
    assert plan_reminders(s, []) == ({}, [])
    assert plan_reminders(snapshot(finding(1), signed=True), []) == ({}, [])


@pytest.mark.parametrize('directory', [[], [person(4, '')], [person(4, active=False)],
                                      [person(4, CREW)], [person(4, 'bad\naddress')]])
def test_claimant_address_failure_never_falls_back_to_crew(directory):
    groups, held = plan_reminders(snapshot(finding(2, 'CLAIMED', 4)), directory)
    assert groups == {}
    assert held[0]['finding_id'] == 2


def test_inconsistent_claim_is_held_and_open_with_owner_is_personal():
    groups, held = plan_reminders(snapshot(finding(1, 'CLAIMED'), finding(2, owner=4)), [person(4)])
    assert CREW not in groups
    assert groups['rick@sheboyganlights.org'][0]['qc_finding_id'] == 2
    assert held[0]['finding_id'] == 1


def test_shared_email_is_one_message_and_corrected_text_is_escaped():
    groups, _ = plan_reminders(snapshot(finding(1, 'CLAIMED', 4), finding(2, 'CLAIMED', 5)),
                               [person(4), person(5)])
    assert len(groups) == 1 and len(next(iter(groups.values()))) == 2
    _, plain, html = render(CREW, [finding(1, current_description='<script>fixed?</script>')], 2026, NOW)
    assert '<script>fixed?</script>' in plain
    assert '<script>' not in html and '&lt;script&gt;' in html
    assert 'direct-power test' in plain and 'Greg or Rich Neerhof' in plain
    assert 'normal show sequence' not in plain


def test_preview_does_not_send_or_create_receipts(tmp_path):
    delivery = Mock()
    result = run(CONFIG, NOW, lambda *_: snapshot(finding(1)), lambda _: [],
                 tmp_path, delivery)
    assert result['status'] == 'PREVIEW_ONLY'
    assert result['messages'][0]['to'] == CREW
    delivery.assert_not_called()
    assert list(tmp_path.iterdir()) == []


@pytest.mark.parametrize('when, expected', [
    ('2026-09-16T06:00:00-05:00', 'OUTSIDE_SEASON'),
    ('2026-09-17T06:00:00-05:00', 'PREVIEW_ONLY'),
    ('2027-01-01T06:00:00-06:00', 'PREVIEW_ONLY'),
    ('2027-01-02T06:00:00-06:00', 'OUTSIDE_SEASON')])
def test_season_bounds(when, expected, tmp_path):
    result = run(CONFIG, datetime.fromisoformat(when), lambda *_: snapshot(finding(1)),
                 lambda _: [], tmp_path, Mock())
    assert result['status'] == expected


def test_utc_converts_to_six_am_central_and_no_empty_email(tmp_path):
    deliver = Mock(return_value='SMTP_ACCEPTED_NOT_DELIVERED')
    now = datetime.fromisoformat('2026-12-24T12:00:00+00:00')
    result = run(CONFIG, now, lambda *_: snapshot(), lambda _: [], tmp_path, deliver, send=True)
    assert result['status'] == 'NO_ELIGIBLE_ITEMS'
    deliver.assert_not_called()
    assert list(tmp_path.iterdir()) == []


def test_no_catch_up_or_disabled_send(tmp_path):
    for config, now in [(CONFIG, NOW.replace(hour=7)), ({**CONFIG, 'enabled': False}, NOW)]:
        read = Mock()
        with pytest.raises(ValueError):
            run(config, now, read, Mock(), tmp_path, Mock(), send=True)
        read.assert_not_called()


def test_claim_between_days_removes_group_and_starts_personal_reminder(tmp_path):
    delivery = Mock(return_value='SMTP_ACCEPTED_NOT_DELIVERED')
    for now, row in [(NOW, finding(1)), (NOW.replace(day=25), finding(1, 'CLAIMED', 4))]:
        run(CONFIG, now, lambda *_: snapshot(row), lambda _: [person(4)], tmp_path, delivery, send=True)
    assert [call.args[0] for call in delivery.call_args_list] == [CREW, 'rick@sheboyganlights.org']


def test_duplicate_attempt_and_crash_claim_are_never_replayed(tmp_path):
    delivery = Mock(return_value='SMTP_ACCEPTED_NOT_DELIVERED')
    groups = {CREW: [finding(1)]}
    dispatch(groups, 2026, NOW, tmp_path, delivery)
    original = {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    assert dispatch(groups, 2026, NOW, tmp_path, delivery)[0]['status'] == 'SKIPPED_EXISTING_ATTEMPT'
    delivery.assert_called_once()
    assert original == {p.name: p.read_bytes() for p in tmp_path.iterdir()}
    # Missing outcome after crash remains a claim; it is not permission to resend.
    next(tmp_path.glob('*.result.json')).unlink()
    dispatch(groups, 2026, NOW, tmp_path, delivery)
    delivery.assert_called_once()


def test_one_uncertain_recipient_does_not_suppress_other(tmp_path):
    delivery = Mock(side_effect=[TimeoutError(), 'SMTP_ACCEPTED_NOT_DELIVERED'])
    groups = {CREW: [finding(1)], 'rick@sheboyganlights.org': [finding(2, 'CLAIMED', 4)]}
    results = dispatch(groups, 2026, NOW, tmp_path, delivery)
    assert [r['status'] for r in results] == ['UNKNOWN_NO_AUTORETRY', 'SMTP_ACCEPTED_NOT_DELIVERED']
    assert delivery.call_count == 2
    assert len(list(tmp_path.glob('*.attempt.json'))) == 2
    for path in tmp_path.glob('*.attempt.json'):
        assert json.loads(path.read_text())['status'] == 'ATTEMPTED_UNCONFIRMED'

@pytest.mark.parametrize("recipient", [CREW, "rick@sheboyganlights.org"])
def test_travel_warning_precedes_repair_instructions_in_both_formats(recipient):
    _, plain, html = render(recipient, [finding(60)], 2026, NOW)
    for body in (plain, html):
        assert body.index("Before heading to the park") < body.index("Open Setup")
        assert "snapshot taken at 6:00 AM Central" in body
    if recipient == CREW:
        assert "claim the repair you plan to handle" in plain
        assert "multiple people making a trip" in html
    else:
        assert "check My Repairs" in plain
