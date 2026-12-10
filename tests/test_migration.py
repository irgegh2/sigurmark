import json
from pathlib import Path
import shutil
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from sigurmark.paths import DEMO_IMAGES, DEMO_VIDEO
from sigurmark.projects.migration import LegacyMigration
from sigurmark.projects.store import ProjectStore
from sigurmark.services.media import VideoFiles
from sigurmark.storage import Storage, WorkspacePaths


class LegacyMigrationTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.old = root / 'Старая установка'
        self.old.mkdir()
        self.data = root / 'App data'
        self.storage = Storage(root / 'installation', self.data, legacy_root=self.old)
        self.migration = LegacyMigration(self.storage, DEMO_IMAGES)
        self.shape = {'id': 'shape-1', 'type': 'bbox', 'classId': 'class-1',
                      'x': 10, 'y': 15, 'width': 25, 'height': 30}
        self.state = {
            'activeClassId': 'class-1', 'activeFrameId': 'frame-1',
            'classes': [{'id': 'class-1', 'name': 'Мой класс', 'color': '#abcdef'}],
            'images': [{'id': 'frame-1', 'name': 'frame_0001.jpg', 'shapes': [self.shape],
                        'user_notes': 'Ручная заметка', 'timecode': '00:01.100',
                        'threat_status': 'clear', 'sequence_idx': 1}],
        }

    def test_import_copies_project_and_media_instead_of_overwriting_active_project(self):
        old_frames = self.old / 'workspace' / 'extracted_frames'
        old_video = self.old / 'workspace' / 'video'
        old_frames.mkdir(parents=True)
        old_video.mkdir(parents=True)
        shutil.copyfile(DEMO_IMAGES / 'city_traffic_01.jpg', old_frames / 'frame_0001.jpg')
        shutil.copyfile(DEMO_VIDEO, old_video / 'source_video.mp4')
        snapshot = self.old / 'sodo_project.json'
        snapshot.write_text(json.dumps(self.state), encoding='utf-8')
        active = ProjectStore(self.storage.project, DEMO_IMAGES, VideoFiles(self.storage.project))
        before = active.save({'images': [], 'classes': [{'id': 'current'}]})
        report = self.migration.import_copy(str(self.old))
        self.assertEqual(active.load()['revision'], before)
        imported = WorkspacePaths(Path(report['path']) / 'current_project')
        restored = ProjectStore(imported, DEMO_IMAGES, VideoFiles(imported)).load()['project']
        frame = restored['images'][0]
        self.assertEqual(frame['shapes'], [self.shape])
        self.assertEqual(frame['user_notes'], 'Ручная заметка')
        self.assertEqual(frame['timecode'], '00:01.100')
        self.assertEqual(restored['activeFrameId'], 'frame-1')
        self.assertEqual(restored['classes'], self.state['classes'])
        self.assertEqual(restored['video']['total_frames'], 30)
        self.assertFalse(report['missing_frames'])
        self.assertFalse(report['missing_video'])
        self.assertEqual(json.loads(snapshot.read_text(encoding='utf-8')), self.state)
        self.assertEqual(json.loads((Path(report['path']) / 'legacy-backup.json').read_text(encoding='utf-8')),
                         self.state)
        self.assertTrue(self.migration.import_copy(str(self.old))['reused'])
        self.migration.activate(report['id'])
        reopened = Storage(self.storage.installation, self.data, legacy_root=self.old)
        self.assertEqual(reopened.project.project, imported.project)
        self.assertTrue(LegacyMigration(reopened, DEMO_IMAGES).import_copy(str(self.old))['reused'])
        self.assertEqual(active.load()['revision'], before)

    def test_browser_snapshot_reports_missing_frame_and_relinks_copy(self):
        report = self.migration.import_copy(None, self.state)
        self.assertEqual(report['source'], 'browser')
        self.assertEqual(report['missing_frames'], ['frame_0001.jpg'])
        target = Path(report['path'])
        on_disk = json.loads((target / 'migration-report.json').read_text(encoding='utf-8'))
        self.assertEqual(on_disk['missing_frames'], ['frame_0001.jpg'])
        recovery = self.old.parent / 'Карты памяти'
        recovery.mkdir()
        jpeg = recovery / 'frame_0001.jpg'
        shutil.copyfile(DEMO_IMAGES / 'city_traffic_01.jpg', jpeg)
        resolved = self.migration.relink(report['id'], str(recovery))
        self.assertFalse(resolved['missing_frames'])
        imported = WorkspacePaths(target / 'current_project')
        self.assertEqual((imported.frames / jpeg.name).read_bytes(), jpeg.read_bytes())
        self.assertTrue(jpeg.is_file())
        self.assertFalse((self.old / jpeg.name).exists())
        self.assertTrue(self.migration.import_copy(None, self.state)['reused'])

    def test_missing_video_is_preserved_in_report_until_original_is_relinked(self):
        state = {**self.state, 'video': {'local_path': 'C:\\SODO\\source_video.mp4', 'total_frames': 30}}
        report = self.migration.import_copy(None, state)
        self.assertTrue(report['missing_video'])
        recovery = self.old.parent / 'Съёмка'
        recovery.mkdir()
        shutil.copyfile(DEMO_VIDEO, recovery / 'source_video.mp4')
        relinked = self.migration.relink(report['id'], str(recovery))
        self.assertFalse(relinked['missing_video'])
        self.assertTrue(relinked['missing_frames'])

    def test_workspace_only_import_uses_available_frames(self):
        frames = self.old / 'extracted_frames'
        frames.mkdir()
        shutil.copyfile(DEMO_IMAGES / 'city_traffic_01.jpg', frames / 'frame_0001.jpg')
        report = self.migration.import_copy(str(self.old))
        self.assertEqual(report['source'], 'workspace')
        self.assertEqual(report['frames'], 1)
        self.assertFalse(report['missing_frames'])

    def test_invalid_snapshot_cannot_publish_partial_project(self):
        with self.assertRaises(ValueError):
            self.migration.import_copy(None, {'images': [{'name': '../outside.jpg'}]})
        self.assertFalse((self.storage.active_projects / 'Импорт').exists())

    def test_sqlite_upgrade_preserves_pre_upgrade_database(self):
        paths = self.storage.project
        with sqlite3.connect(paths.database) as connection:
            connection.executescript(
                "CREATE TABLE project (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);"
                "CREATE TABLE frames (frame_key TEXT PRIMARY KEY, position INTEGER, payload TEXT);"
                "PRAGMA user_version=1;"
            )
            connection.execute('INSERT INTO project VALUES (1, ?)', ('{"revision":"pre-upgrade"}',))
        store = ProjectStore(paths, DEMO_IMAGES, VideoFiles(paths))
        self.assertEqual(store.load()['revision'], 'pre-upgrade')
        backup = paths.database.with_name('sigurmark_project.before-v1-upgrade.sqlite3')
        self.assertTrue(backup.is_file())
        with sqlite3.connect(backup) as copy:
            self.assertEqual(copy.execute('PRAGMA user_version').fetchone()[0], 1)
            self.assertEqual(copy.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
