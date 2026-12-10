from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from sigurmark.paths import DEMO_IMAGES
from zipfile import ZipFile

from sigurmark.services.exports import DossierExporter, ExportInputError
from sigurmark.services.media import VideoFiles
from sigurmark.projects.store import ProjectStore
from sigurmark.storage import Storage


class DossierTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name).resolve()
        installation = root / 'SigurMark.app'
        installation.mkdir()
        self.demo = DEMO_IMAGES
        self.storage = Storage(installation, root / 'data')
        media = VideoFiles(self.storage.project)
        projects = ProjectStore(self.storage.project, self.demo, media)
        self.exporter = DossierExporter(self.storage, projects)

    def test_txt_export_contains_original_demo_frame_and_note(self):
        archive, result = self.exporter.create({
            'archive_format': 'zip',
            'doc_format': 'txt',
            'frames': [{'name': 'city_traffic_01.jpg', 'source_kind': 'demo', 'user_notes': 'Ручная заметка'}],
        })
        self.assertEqual(archive.parent, self.storage.active_exports)
        self.assertEqual(result['saved_to'], str(archive))
        with ZipFile(archive) as report:
            self.assertEqual(set(report.namelist()), {'1.jpg', '1.txt', 'source_video.mp4'})
            self.assertIn('Ручная заметка', report.read('1.txt').decode())
            self.assertTrue(report.read('1.jpg').startswith(b'\xff\xd8'))

    def test_missing_video_frame_does_not_fall_back_to_same_named_demo(self):
        body = {'doc_format': 'txt', 'frames': [{'name': 'city_traffic_01.jpg', 'source_kind': 'video'}]}
        with self.assertRaisesRegex(ExportInputError, 'недоступен'):
            self.exporter.create(body)
        self.assertEqual(list(self.storage.active_exports.iterdir()), [])
        self.assertEqual(list(self.storage.temporary.iterdir()), [])


if __name__ == '__main__':
    unittest.main()
