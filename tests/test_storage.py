import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from sigurmark.projects.database import ProjectDatabase
from sigurmark.storage import EXPORTS, PROJECTS, Storage, write_json


class StorageTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.installation = self.root / 'SigurMark.app'
        self.installation.mkdir()
        self.data = self.root / 'App data'

    def open(self):
        return Storage(self.installation, self.data)

    def folder(self, name):
        path = self.root / name
        path.mkdir()
        return path

    def test_appearance_is_separate_from_projects_and_storage_paths(self):
        store = self.open()
        self.assertEqual(store.appearance(), {})
        values = dict(theme='system', motion=True, labels=True, crosshair=False, thumbnails=True)
        store.save_appearance(values)
        store.update({EXPORTS: str(self.folder('Out'))})
        self.assertEqual(self.open().appearance(), values)
        for invalid in [dict(values, theme='x'), dict(values, motion=1), {}, dict(values, other=True)]:
            with self.assertRaises(ValueError):
                store.save_appearance(invalid)
        self.assertEqual(store.appearance(), values)
        (store.data_dir / 'appearance.json').write_text('broken')
        self.assertEqual(self.open().appearance(), {})

    def test_editor_preferences_preserve_previous_schema_and_reject_invalid_values(self):
        store = self.open()
        basic = dict(theme='dark', motion=True, labels=True, crosshair=False, thumbnails=True)
        store.save_appearance(basic)
        self.assertEqual(self.open().appearance(), basic)
        new = dict(basic, language='en', zoomStep=15, fps=24, history=50, fill=25, stroke=1.5,
                   output='dataset', dataset='coco', document='pdf', resume=True, loop=True,
                   keyLayout='both', saveDelay=500, preload=True, background='gray', confirmExclude=True,
                   keepZoom=False, smooth=True)
        store.save_appearance(new)
        for key, invalid in [('fps', True), ('history', 0), ('language', 'xx'), ('preload', 1),
                             ('saveDelay', -1), ('stroke', []), ('dataset', 'bad')]:
            with self.assertRaises(ValueError):
                store.save_appearance({**new, key: invalid})
        self.assertEqual(self.open().appearance(), new)

    def test_custom_hotkeys_survive_reopening_and_validate_modifiers(self):
        store = self.open()
        binding = dict(code='KeyJ', ctrl=False, shift=True, alt=False)
        settings = dict(theme='light', motion=True, labels=True, crosshair=False, thumbnails=True,
                        hotkeys={'toolBbox': binding})
        store.save_appearance(settings)
        for invalid in [[], {'test': {}}, {'toolBbox': dict(binding, alt=1)},
                        {'toolBbox': dict(binding, code='')}, {'toolBbox': dict(binding, extra=True)}]:
            with self.assertRaises(ValueError):
                store.save_appearance(dict(settings, hotkeys=invalid))
        self.assertEqual(self.open().appearance(), settings)

    def test_native_defaults_use_user_directories(self):
        home = self.folder('Home')
        with patch.object(Path, 'home', return_value=home):
            storage = Storage(self.installation)
        documents = home / 'Documents' / 'SigurMark'
        self.assertEqual(storage.active_projects, documents / 'Проекты')
        self.assertEqual(storage.active_exports, documents / 'Экспорт')
        self.assertFalse(storage.data_dir.is_relative_to(self.installation))
        self.assertTrue(storage.preferences_file.is_file())

    def test_defaults_do_not_write_to_a_checkout_in_documents(self):
        home = self.folder('Home')
        installation = home / 'Documents' / 'SigurMark'
        installation.mkdir(parents=True)
        with patch.object(Path, 'home', return_value=home):
            storage = Storage(installation)
        self.assertTrue(storage.active_projects.is_relative_to(storage.data_dir))
        self.assertTrue(storage.active_exports.is_relative_to(storage.data_dir))
        self.assertEqual(list(installation.iterdir()), [])

    def test_export_changes_now_and_project_changes_after_restart(self):
        storage = self.open()
        projects = self.folder('Мои проекты')
        exports = self.folder('Готовые отчёты')
        previous = storage.project
        write_json(previous.annotations, {'notes': 'Сохранить'})

        storage.update({PROJECTS: str(projects), EXPORTS: str(exports)})
        self.assertIs(storage.project, previous)
        self.assertEqual(storage.active_exports, exports)
        self.assertTrue(storage.settings()['project_restart_needed'])

        restarted = self.open()
        self.assertEqual(restarted.active_projects, projects)
        self.assertEqual(restarted.active_exports, exports)
        self.assertFalse(restarted.settings()['project_restart_needed'])
        self.assertTrue(restarted.project.frames.is_dir())
        self.assertEqual(json.loads(previous.annotations.read_text())['notes'], 'Сохранить')

        restarted.update({PROJECTS: None, EXPORTS: None})
        restored = self.open()
        self.assertEqual(restored.project.annotations, previous.annotations)
        self.assertEqual(restored.active_exports, restored.defaults[EXPORTS])

    def test_copies_legacy_project_once_and_preserves_originals(self):
        video = self.installation / 'workspace' / 'video'
        frames = self.installation / 'workspace' / 'extracted_frames'
        video.mkdir(parents=True)
        frames.mkdir()
        (video / 'source_video.mp4').write_bytes(b'old media')
        (frames / 'frame_0001.jpg').write_bytes(b'old frame')
        legacy = self.installation / 'sigurmark_project.json'
        write_json(legacy, {'notes': 'Старая заметка'})

        storage = self.open()
        self.assertEqual((storage.project.video / 'source_video.mp4').read_bytes(), b'old media')
        self.assertEqual((storage.project.frames / 'frame_0001.jpg').read_bytes(), b'old frame')
        self.assertEqual(storage.project.annotations.read_bytes(), legacy.read_bytes())
        write_json(storage.project.annotations, {'notes': 'Новая заметка'})
        self.assertNotEqual(self.open().project.annotations.read_bytes(), legacy.read_bytes())
        self.assertTrue((video / 'source_video.mp4').is_file())

    def test_corrupt_legacy_json_remains_untouched_and_does_not_replace_empty_project(self):
        old = self.installation / 'sigurmark_project.json'
        old.write_text('{broken', encoding='utf-8')
        storage = self.open()
        self.assertTrue(storage.settings()['warnings'])
        self.assertFalse(storage.project.annotations.exists())
        self.assertEqual(old.read_text(encoding='utf-8'), '{broken')

    def test_rejects_bad_locations_without_partially_saving(self):
        storage = self.open()
        exports = self.folder('Reports')
        for projects in ('relative', str(self.installation), str(self.root / 'missing')):
            with self.subTest(projects=projects):
                with self.assertRaises(ValueError):
                    storage.update({EXPORTS: str(exports), PROJECTS: projects})
                self.assertEqual(storage.settings()['configured'], {})
                self.assertEqual(storage.active_exports, storage.defaults[EXPORTS])
        with self.assertRaises(ValueError):
            storage.update({EXPORTS: str(storage.project.frames)})

    def test_selects_saved_project_folder_for_next_start(self):
        storage = self.open()
        source = self.folder('Сохранённые данные')
        chosen = source / 'current_project'
        chosen.mkdir()
        database = ProjectDatabase(chosen / 'sigurmark_project.sqlite3', lambda: None)
        with database.transaction(write=True) as connection:
            database.write(connection, {'images': [], 'classes': []})

        with self.assertRaises(ValueError):
            storage.select_project_folder(str(source.parent))
        self.assertEqual(storage.settings()['configured'], {})
        self.assertEqual(storage.select_project_folder(str(chosen)), {'restart_needed': True})
        self.assertNotEqual(storage.active_projects, source)
        reopened = self.open()
        with reopened.project.database.open('rb') as selected:
            self.assertEqual(selected.read(16), b'SQLite format 3\x00')
        self.assertEqual(reopened.active_projects, source)

    def test_unavailable_custom_location_uses_default_and_keeps_preference(self):
        storage = self.open()
        exports = self.folder('External drive')
        storage.update({EXPORTS: str(exports)})
        exports.rmdir()

        fallback = self.open()
        self.assertEqual(fallback.active_exports, fallback.defaults[EXPORTS])
        self.assertEqual(fallback.settings()['configured'][EXPORTS], str(exports))
        self.assertTrue(fallback.settings()['warnings'])
        self.assertFalse(exports.exists())

    def test_failed_json_write_preserves_previous_file(self):
        path = self.open().project.annotations
        write_json(path, {'notes': 'Сохранено'})
        with self.assertRaises(TypeError):
            write_json(path, {'notes': object()})
        self.assertEqual(json.loads(path.read_text())['notes'], 'Сохранено')


if __name__ == '__main__':
    unittest.main()
