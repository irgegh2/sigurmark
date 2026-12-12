from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from sigurmark.paths import DEMO_IMAGES
from zipfile import ZipFile
from PIL import Image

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
            self.assertEqual(set(report.namelist()), {'1.jpg', '1.txt'})
            self.assertIn('Ручная заметка', report.read('1.txt').decode())
            self.assertTrue(report.read('1.jpg').startswith(b'\xff\xd8'))

    def test_missing_video_frame_does_not_fall_back_to_same_named_demo(self):
        body = {'doc_format': 'txt', 'frames': [{'name': 'city_traffic_01.jpg', 'source_kind': 'video'}]}
        with self.assertRaisesRegex(ExportInputError, 'недоступен'):
            self.exporter.create(body)
        self.assertEqual(list(self.storage.active_exports.iterdir()), [])
        self.assertEqual(list(self.storage.temporary.iterdir()), [])

    def test_dataset_keeps_rotated_jpeg_bytes_and_remaps_coordinates_to_raw_pixels(self):
        stream = BytesIO()
        image = Image.new('RGB', (32, 24), 'white')
        exif = image.getexif()
        exif[274] = 6
        image.save(stream, 'JPEG', exif=exif)
        path = self.storage.project.frames / 'кадр.jpg'
        path.write_bytes(stream.getvalue())
        revision = self.exporter.projects.save({'images': [{
            'id': 'rotated', 'name': path.name,
            'shapes': [{'id': 'bbox', 'type': 'bbox', 'x': 2, 'y': 3, 'width': 9, 'height': 7}],
        }]})
        archive, _ = self.exporter.create_selection({
            'mode': 'dataset', 'frame_ids': ['rotated'], 'revision': revision, 'dataset_format': 'coco',
        })
        with ZipFile(archive) as result:
            data = json.loads(result.read('annotations/instances.json'))
            self.assertEqual(data['annotations'][0]['bbox'], [3, 13, 7, 9])
            self.assertEqual(result.read(data['images'][0]['file_name']), stream.getvalue())

    def test_rar_unavailable_retains_zip_and_reports_the_actual_format(self):
        self.exporter.rar_command = None
        revision = self.exporter.projects.save({'images': [
            {'id': 'demo', 'name': 'city_traffic_01.jpg', 'source_kind': 'demo'}
        ]})
        save, result = self.exporter.create_selection({
            'mode': 'report', 'frame_ids': ['demo'], 'revision': revision, 'doc_format': 'txt',
            'archive_format': 'rar',
        })
        self.assertEqual(save.suffix, '.zip')
        self.assertEqual(result['archive_format'], 'zip')
        self.assertIn('RAR недоступен. Сохранён ZIP.', result['warnings'])
        self.assertEqual(list(self.storage.active_exports.glob('.sigurmark-*')), [])


if __name__ == '__main__':
    unittest.main()
