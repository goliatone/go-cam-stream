import unittest

from worker import list_recordings


def recording(start, end):
    return {'recording': {'startTime': start, 'endTime': end}}


class Archive:
    def __init__(self, *rows):
        self.rows = list(rows)

    def getRecordingsUTC(self, *_args):
        return self.rows


class RecordingSearchTests(unittest.TestCase):
    def test_recent_stop_keeps_completed_segments_in_the_interval(self):
        archive = Archive(recording(6300, 9960))
        query = {'from': 6000, 'to': 10001, 'as_of': 10000, 'limit': 100, 'offset': 0}
        entries = list_recordings(archive, query)['recordings']
        self.assertEqual(len(entries), 60)
        self.assertEqual(entries[0], {'start': 9840, 'end': 9900})
        self.assertEqual(entries[-1], {'start': 6300, 'end': 6360})

    def test_cursor_is_stable_when_newer_entries_appear_or_expire(self):
        archive = Archive(recording(6300, 9900))
        query = {'from': 6000, 'to': 10001, 'as_of': 10000, 'limit': 50, 'offset': 0}
        first = list_recordings(archive, query)['recordings']
        self.assertEqual(len(first), 50)
        before = [first[-1]['start'], first[-1]['end']]
        second = list_recordings(archive, dict(query, before=before))['recordings']
        archive.rows = [recording(6300, 9780), recording(9900, 9940), recording(9940, 9960)]
        self.assertEqual(list_recordings(archive, dict(query, before=before))['recordings'], second)
        self.assertEqual(second[0]['start'], first[-1]['start'] - 60)
        self.assertEqual(len(second), 10)

    def test_cursor_resumes_at_the_next_end_time_for_a_tied_start(self):
        archive = Archive(recording(6300, 6350), recording(6300, 6340))
        query = {'from': 6300, 'to': 6301, 'as_of': 7000, 'limit': 1, 'offset': 0}
        first = list_recordings(archive, query)['recordings']
        self.assertEqual(first, [{'start': 6300, 'end': 6350}])
        second = list_recordings(archive, dict(query, before=[6300, 6350]))['recordings']
        self.assertEqual(second, [{'start': 6300, 'end': 6340}])
