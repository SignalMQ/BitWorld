import unittest
from server import Terminal

class TerminalHistoryTests(unittest.TestCase):
    def test_split_prompt_marker(self):
        terminal = Terminal()
        record = {'command': 'echo hello', 'state': 'submitted'}
        terminal.history.append(record)
        terminal.pending.append(record)
        terminal.prompt_seen = True
        terminal.consume_output('bitworld $ echo hello\r\nhello\r\n\x1b]777;bit')
        terminal.consume_output('world;0;/workspace\x07bitworld $ ')
        self.assertEqual(record['state'], 'completed')
        self.assertEqual(record['exitCode'], 0)
        self.assertEqual(record['output'], 'hello\n')
        self.assertEqual(terminal.cwd, '/workspace')
        self.assertNotIn('777;bitworld', terminal.output)

if __name__ == '__main__':
    unittest.main()
