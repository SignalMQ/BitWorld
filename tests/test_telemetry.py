import unittest
from telemetry import Telemetry, action_summary, usage_snapshot

class TelemetryTests(unittest.TestCase):
    def test_usage(self):
        data = usage_snapshot({'total_token_usage': {'input_tokens': 120, 'cached_input_tokens': 80,
                                                       'output_tokens': 20, 'total_tokens': 140},
                               'last_token_usage': {'total_tokens': 100},
                               'model_context_window': 200}, 'now')
        self.assertEqual(data['total']['total_tokens'], 140)
        self.assertEqual(data['last']['total_tokens'], 100)
        self.assertEqual(data['contextWindow'], 200)
        self.assertIsNone(usage_snapshot(None, 'now'))

    def test_public_actions(self):
        self.assertEqual(action_summary('exec', 'tools.exec_command({cmd: `ls -la`})')[0], 'files')
        self.assertEqual(action_summary('exec', 'tools.exec_command({cmd: "npm run build"})')[0], 'terminal')
        self.assertEqual(action_summary('exec', 'tools.apply_patch(...)')[0], 'files')

    def test_pending_and_completion(self):
        telemetry = Telemetry()
        telemetry.start('a', 'exec', 'tools.exec_command({cmd: `ls`})', 'now')
        self.assertEqual(telemetry.snapshot()['action']['state'], 'running')
        telemetry.finish('a')
        self.assertEqual(telemetry.snapshot()['action']['state'], 'completed')
        telemetry.start('b', 'exec', 'tools.apply_patch(...)', 'later')
        telemetry.stop()
        self.assertEqual(telemetry.snapshot()['action']['state'], 'completed')

if __name__ == '__main__':
    unittest.main()
