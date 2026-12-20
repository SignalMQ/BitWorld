import pathlib
import tempfile
import unittest
import zipfile
import file_access

class FileAccessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        (self.root / 'docs').mkdir()
        (self.root / 'docs' / 'hello.txt').write_text('Привет', encoding='utf-8')
        (self.root / '.env').write_text('secret')
        (self.root / 'private.key').write_text('secret')
        (self.root / 'link').symlink_to('/etc/passwd')

    def tearDown(self):
        self.temp.cleanup()

    def test_listing_and_preview(self):
        self.assertEqual([e['name'] for e in file_access.entries(self.root)], ['docs'])
        self.assertEqual(file_access.preview(self.root, 'docs/hello.txt')['text'], 'Привет')

    def test_reject_paths(self):
        for path in ('../etc/passwd', '/etc/passwd', '.env', 'private.key', 'link', 'docs/../.env'):
            with self.subTest(path=path), self.assertRaises(ValueError):
                file_access.resolve(self.root, path)

    def test_archive_excludes_private_files(self):
        with file_access.archive(self.root, '') as stream, zipfile.ZipFile(stream) as z:
            self.assertEqual(z.namelist(), ['docs/hello.txt'])
            self.assertEqual(z.read('docs/hello.txt').decode(), 'Привет')

    def test_binary_preview(self):
        (self.root / 'data.bin').write_bytes(b'\x00\x01')
        self.assertEqual(file_access.preview(self.root, 'data.bin')['type'], 'binary')

if __name__ == '__main__':
    unittest.main()
