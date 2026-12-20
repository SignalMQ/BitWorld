import json
import unittest
from perception import PerceptionLog, output_blocks


class PerceptionTests(unittest.TestCase):
    def test_recorded_command_output_is_readable(self):
        blocks = output_blocks([
            {'type': 'input_text', 'text': 'Script completed\nWall time 0.2 seconds\nOutput:\n'},
            {'type': 'input_text', 'text': json.dumps({'output': 'one\ntwo\n', 'exit_code': 0})},
            {'type': 'reasoning', 'text': 'never show'},
        ])
        self.assertEqual(blocks, [{'type': 'text', 'text': 'one\ntwo\n', 'truncated': False}])

    def test_images_and_secrets(self):
        blocks = output_blocks([
            {'type': 'input_image', 'image_url': 'data:image/png;base64,YWJj'},
            {'type': 'input_image', 'image_url': 'https://example.com/image.png'},
            {'type': 'input_text', 'text': 'token="secretvalue" Bearer abcdefgh'},
        ])
        self.assertEqual(blocks[0]['type'], 'image')
        self.assertNotIn('https://', blocks[1]['text'])
        self.assertNotIn('secretvalue', blocks[2]['text'])
        self.assertNotIn('abcdefgh', blocks[2]['text'])

    def test_lifecycle_and_diff(self):
        log = PerceptionLog()
        activity = {'kind': 'file', 'title': 'Edit', 'files': [{'path': 'a.ts', 'operation': 'update', 'diff': '+new'}]}
        log.start('call', 'apply_patch', 'now', [activity])
        log.finish('call', [{'type': 'input_text', 'text': 'Done'}])
        summary = log.summaries()[0]
        detail = log.detail(summary['id'])
        self.assertEqual(summary['kind'], 'file')
        self.assertEqual(detail['activities'][0]['files'][0]['diff'], '+new')
        self.assertEqual(detail['blocks'][0]['text'], 'Done')
        self.assertIsNone(log.detail('missing'))

    def test_interrupted_and_limits(self):
        log = PerceptionLog()
        for i in range(110):
            log.start(str(i), 'tool', 'now', [])
        log.stop()
        self.assertEqual(len(log.summaries()), 100)
        self.assertEqual(log.summaries()[-1]['state'], 'interrupted')


if __name__ == '__main__':
    unittest.main()
