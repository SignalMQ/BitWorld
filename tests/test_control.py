import pathlib
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from server import Workspace, validate_settings, dispatch_chat
from codex_bridge import ActiveWriterError, CodexBridge


class FakeBridge:
    def call(self, method, params):
        return {'data': [{'model': 'test-model', 'supportedReasoningEfforts': [{'reasoningEffort': 'high'}]}]}


class ControlTests(unittest.TestCase):
    def test_workspace_without_initial_thread(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            w = Workspace('', root)
            try:
                self.assertEqual(w.current()[1].snapshot()['thread'], '')
                self.assertFalse(w.current()[1].snapshot()['connected'])
                w.select('00000000-0000-0000-0000-000000000001', root)
                self.assertTrue(w.current()[1].thread)
            finally:
                w.close()

    def test_validate_settings(self):
        bridge = FakeBridge()
        self.assertEqual(validate_settings(bridge, {}), (None, None))
        self.assertEqual(validate_settings(bridge, {'model': 'test-model', 'effort': 'high'}), ('test-model', 'high'))
        for settings in ({'model': 'unknown'}, {'model': 'test-model', 'effort': 'invalid'}, {'effort': 'high'}):
            with self.assertRaises(ValueError):
                validate_settings(bridge, settings)

    def test_workspace_isolation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            other = root / 'other'
            other.mkdir()
            first = '00000000-0000-0000-0000-000000000001'
            second = '00000000-0000-0000-0000-000000000002'
            w = Workspace(first, root)
            first_terminal = w.current()[2]
            w.select(second, other)
            self.assertIsNot(w.current()[2], first_terminal)
            self.assertEqual(w.current()[1].thread, second)
            w.select(first, root)
            self.assertIs(w.current()[2], first_terminal)
            with self.assertRaises(ValueError):
                w.select('invalid', root)
            w.close()

    def test_external_thread_uses_queue_without_resuming(self):
        w = Mock()
        w.settings_for.return_value = {}
        w.bridge.lock = threading.Lock()
        w.bridge.loaded = set()
        session = Mock(thread='thread', running=False)
        with patch('server.queue_message', return_value='queued') as queue:
            self.assertEqual(dispatch_chat(w, session, pathlib.Path('/tmp'), 'hello'), 'queued')
        queue.assert_called_once_with('thread', 'hello', pathlib.Path('/tmp'))
        w.bridge.send.assert_not_called()

    def test_writer_conflict_requires_explicit_fallback(self):
        w = Mock()
        w.settings_for.return_value = {'model': 'example', 'effort': 'high'}
        w.bridge.lock = threading.Lock()
        w.bridge.loaded = set()
        w.bridge.send.side_effect = ActiveWriterError('active writer')
        session = Mock(thread='thread', running=False)
        with patch('server.queue_message', return_value='queued') as queue:
            with self.assertRaises(ActiveWriterError):
                dispatch_chat(w, session, pathlib.Path('/tmp'), 'hello')
            queue.assert_not_called()
            self.assertEqual(dispatch_chat(w, session, pathlib.Path('/tmp'), 'hello', True), 'queued')
            queue.assert_called_once()

    def test_approval_requires_diff(self):
        bridge = CodexBridge()
        bridge.approvals['1'] = {'id': 1, 'method': 'item/fileChange/requestApproval',
                                 'params': {'threadId': 't', 'itemId': 'i'}}
        with self.assertRaises(ValueError):
            bridge.decide('1', 'accept')
        self.assertEqual(len(bridge.approvals_snapshot()), 1)


if __name__ == '__main__':
    unittest.main()
