import pathlib
import tempfile
import unittest
from activity import ActivityLog, command_paths, patch_paths, redact, relative_path, string_argument

class ActivityTests(unittest.TestCase):
    def setUp(self):
        self.root = pathlib.Path('/workspace')
        self.log = ActivityLog(self.root)

    def test_command_lifecycle(self):
        self.log.start('c1', 'exec', 'tools.exec_command({cmd: `ls -la`})', 'now')
        self.assertEqual(self.log.snapshot()[0]['state'], 'running')
        self.log.completed_item({'type': 'CommandExecution', 'command': 'ls -la', 'exit_code': 0,
                                 'aggregated_output': 'hello',
                                 'parsed_cmd': [{'type': 'list_files', 'path': '/workspace/src'}]}, 'now')
        self.log.finish('c1')
        row = self.log.snapshot()[0]
        self.assertEqual(len(self.log.snapshot()), 1)
        self.assertEqual(row['output'], 'hello')
        self.assertEqual(row['files'][0]['relativePath'], 'src')
        self.assertEqual(row['state'], 'completed')

    def test_file_diff(self):
        self.log.start('p1', 'exec', 'tools.apply_patch(`*** Update File: src/a.ts`)','now')
        self.log.completed_item({'type': 'FileChange', 'changes': {
            '/workspace/src/a.ts': {'type': 'update', 'unified_diff': '@@\n-old\n+new'}}}, 'now')
        self.log.finish('p1')
        row = self.log.snapshot()[0]
        self.assertEqual(row['files'][0]['relativePath'], 'src/a.ts')
        self.assertIn('+new', row['files'][0]['diff'])

    def test_plugin_and_redaction(self):
        self.log.start('m1', 'exec', 'tools.mcp__example__lookup({query: "abc"})', 'now')
        self.log.completed_item({'type': 'McpToolCall', 'tool': 'lookup', 'pluginId': 'example',
                                 'arguments': {'token': 'secret', 'query': 'abc'},
                                 'result': {'ok': True}}, 'now')
        self.log.finish('m1')
        row = self.log.snapshot()[0]
        self.assertEqual(row['kind'], 'plugin')
        self.assertNotIn('secret', row['arguments'])
        self.assertIn('true', row['output'])
        self.assertNotIn('abc', redact('token="abc"'))

    def test_ignores_tool_names_in_strings(self):
        self.log.start('c2', 'exec', 'text("tools.mcp__fake__call()"); tools.exec_command({cmd:"pwd"})', 'now')
        self.assertEqual([r['kind'] for r in self.log.snapshot()], ['command'])

    def test_paths_and_failed_commands(self):
        self.assertIsNone(relative_path('/workspace/../etc/passwd', self.root))
        self.assertIsNone(relative_path('/etc/passwd', self.root))
        self.log.completed_item({'type': 'CommandExecution', 'command': 'cat > src/a.ts',
                                 'exit_code': 1}, 'now')
        self.assertEqual(self.log.snapshot()[0]['state'], 'failed')
        self.assertEqual(self.log.snapshot()[0]['files'][0]['operation'], 'write')

    def test_live_file_focus(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            (root / 'src').mkdir()
            (root / 'src' / 'a.ts').write_text('hello')
            paths = command_paths("sed -n '1,20p' src/a.ts", root)
            self.assertEqual(paths[0]['relativePath'], 'src/a.ts')
            self.assertEqual(paths[0]['operation'], 'read')
            self.assertEqual(command_paths('cat /etc/passwd', root), [])
            self.assertEqual(command_paths('cat > src/new.ts', root)[0]['operation'], 'write')
            self.assertEqual(command_paths('cat ../outside', root), [])

    def test_patch_preview_and_escaped_arguments(self):
        changes = patch_paths('*** Begin Patch\\n*** Update File: src/a.ts\\n@@\\n-old\\n+new\\n*** End Patch', self.root)
        self.assertEqual(changes[0]['relativePath'], 'src/a.ts')
        self.assertIn('+new', changes[0]['diff'])
        self.assertEqual(string_argument('{cmd: "echo \\"hello\\""}', 'cmd'), 'echo "hello"')

if __name__ == '__main__':
    unittest.main()
