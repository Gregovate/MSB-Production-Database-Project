"""Exercise the PR499 preflight without invoking systemd or sending mail."""
import unittest
from unittest.mock import Mock, patch

from setup_499_release import TakedownRelease
from setup_maintenance_deploy import Stop


EVIDENCE = """LoadState=loaded
TimersCalendar={ OnCalendar=2026-11-01..27 04:00:00 America/Chicago ; next_elapse=(null) }
TimersCalendar={ OnCalendar=2026-10-19..31 04:00:00 America/Chicago ; next_elapse=(null) }
NextElapseUSecRealtime=
LastTriggerUSec=Fri 2026-11-27 10:00:00 UTC
ActiveState=active
SubState=elapsed"""


class TimerTest(unittest.TestCase):
    def check_timer(self, replies, now=1795773700):
        release = object.__new__(TakedownRelease)
        release.run = Mock(side_effect=replies)
        with patch('time.time', return_value=now):
            release.mail_idle()

    def test_verified_end(self):
        self.check_timer(['elapsed', EVIDENCE, 'inactive'])

    def test_unproven_end(self):
        for evidence in (EVIDENCE.replace('27 04', '28 04'), EVIDENCE + '\nTimersMonotonic=extra',
                         EVIDENCE.replace('Realtime=', 'Realtime=tomorrow'),
                         EVIDENCE.replace('10:00:00', '09:00:00'), EVIDENCE.replace('loaded', 'failed'),
                         EVIDENCE.replace('elapsed', 'waiting'), EVIDENCE.replace('active', 'inactive'),
                         EVIDENCE + '\n' + EVIDENCE.splitlines()[1]):
            with self.subTest(evidence=evidence), self.assertRaises(Stop):
                self.check_timer(['elapsed', evidence, 'inactive'])
        with self.assertRaises(Stop):
            self.check_timer(['elapsed', EVIDENCE, 'inactive'], 1795773599)

    def test_sender_not_idle(self):
        for state in ('active', 'failed'):
            with self.assertRaises(Stop):
                self.check_timer(['elapsed', EVIDENCE, state])

    def test_existing_window(self):
        for due in ('', 'soon'):
            with self.assertRaises(Stop):
                self.check_timer(['waiting', 'inactive', 'active', due, '1795777300'])
        self.check_timer(['waiting', 'inactive', 'active', 'later', '1795777301'])
