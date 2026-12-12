from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from sigurmark.services.media import VideoFiles
from sigurmark.projects.store import ProjectConflict, ProjectStore
from sigurmark.storage import WorkspacePaths


class ProjectStoreTests(unittest.TestCase):
    def setUp(self):
        scratch = TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        root = Path(scratch.name)
        self.workspace = WorkspacePaths(root / 'project')
        self.workspace.create()
        self.demo = root / 'demo'
        self.demo.mkdir()
        self.store = self.open()
        self.frame = {
            'name': 'frame_0001.jpg',
            'shapes': [{'id': 'manual', 'type': 'bbox'}],
            'user_notes': 'Ручная заметка',
        }

    def open(self):
        return ProjectStore(self.workspace, self.demo, VideoFiles(self.workspace))

    def test_roundtrip_rebuilds_frame_url_with_saved_geometry_and_note(self):
        (self.workspace.frames / self.frame['name']).write_bytes(b'frame')
        revision = self.store.save({'images': [self.frame], 'classes': [{'id': 'original'}]})
        restored = self.open().load()
        self.assertEqual(restored['revision'], revision)
        self.assertEqual(restored['project']['classes'], [{'id': 'original'}])
        frame = restored['project']['images'][0]
        self.assertEqual(frame['shapes'], self.frame['shapes'])
        self.assertEqual(frame['user_notes'], self.frame['user_notes'])
        self.assertEqual(frame['url'], '/extracted_frames/frame_0001.jpg')
        self.assertFalse(frame['missing_media'])

    def test_legacy_snapshot_preserves_entries_for_missing_frames(self):
        original = json.dumps({'images': [self.frame]})
        self.workspace.annotations.write_text(original)
        restored = self.store.load()
        self.assertIsNone(restored['revision'])
        frame = restored['project']['images'][0]
        self.assertTrue(frame['missing_media'])
        self.assertEqual(frame['user_notes'], self.frame['user_notes'])
        self.assertTrue(self.workspace.database.read_bytes().startswith(b'SQLite format 3\x00'))
        self.assertEqual(self.workspace.annotations.read_text(), original)
        self.store.save({'images': []})
        self.assertEqual(self.open().load()['project']['images'], [])
        self.assertEqual(self.workspace.annotations.read_text(), original)

    def test_legacy_frames_without_snapshot_are_recovered(self):
        frame = self.workspace.frames / self.frame['name']
        frame.write_bytes(b'frame')
        self.assertEqual(self.store.load()['project']['images'][0]['name'], frame.name)
        self.store.save({'images': []})
        self.assertEqual(self.store.load()['project']['images'], [])

    def test_revision_prevents_stale_overwrite_and_resurrection_after_reset(self):
        revision = self.store.save({'images': [self.frame], 'revision': None}, require_revision=True)
        with self.assertRaises(ProjectConflict):
            self.store.save({'images': [], 'revision': None}, require_revision=True)
        reset_revision = self.store.reset()
        self.assertEqual(self.store.load(), {'project': None, 'revision': reset_revision})
        with self.assertRaises(ProjectConflict):
            self.store.save({'images': [self.frame], 'revision': revision}, require_revision=True)

    def test_newest_selected_video_resolves_inside_workspace(self):
        old = self.workspace.video / 'source_video.mp4'
        new = self.workspace.video / 'source_video.mov'
        old.touch()
        new.touch()
        (self.workspace.video / 'video_info.json').write_text(json.dumps({
            'local_path': '/old/location/source_video.mov', 'total_frames': 30,
        }))
        self.assertEqual(self.store.source_video(), new)
        self.assertEqual(self.store.load()['project']['video']['local_path'], str(new))

    def test_failed_extraction_save_restores_previous_frames(self):
        old = self.workspace.frames / self.frame['name']
        old.write_bytes(b'old frame')
        with TemporaryDirectory(dir=self.workspace.workspace) as scratch:
            staged = Path(scratch) / 'frames'
            staged.mkdir()
            (staged / old.name).write_bytes(b'new frame')
            source = self.workspace.video / 'source_video.mp4'
            source.write_bytes(b'old source')
            self.store.save({'images': [{'id': 'old', 'name': old.name}]})
            with patch.object(self.store.database, 'write', side_effect=OSError('disk error')):
                with self.assertRaises(OSError):
                    self.store.add_extracted_frames([{'id': 'frame_1', 'name': old.name}],
                                                    staged, 'source_video', source)
            self.assertEqual(old.read_bytes(), b'old frame')
            self.assertEqual(self.store.load()['project']['images'][0]['id'], 'old')

    def test_failed_reset_keeps_project_files(self):
        old = self.workspace.frames / self.frame['name']
        old.write_bytes(b'old frame')
        self.store.save({'images': [self.frame]})
        with patch.object(self.store.database, 'write', side_effect=OSError('disk error')):
            with self.assertRaises(OSError):
                self.store.reset()
        self.assertTrue(old.is_file())
        self.assertEqual(self.store.load()['project']['images'][0]['user_notes'], self.frame['user_notes'])

    def test_corrupt_snapshot_cannot_be_overwritten_by_autosave(self):
        self.workspace.annotations.write_text('{broken json')
        with self.assertRaises(ValueError):
            self.store.save({'images': [self.frame]}, require_revision=True)
        self.assertEqual(self.workspace.annotations.read_text(), '{broken json')

    def test_only_one_concurrent_save_can_replace_a_revision(self):
        revision = self.store.save({'images': [self.frame]})

        def update(note):
            try:
                self.open().save({'images': [{**self.frame, 'user_notes': note}], 'revision': revision},
                                 require_revision=True)
                return note
            except ProjectConflict:
                return None

        with ThreadPoolExecutor(max_workers=2) as pool:
            succeeded = [result for result in pool.map(update, ['Первая', 'Вторая']) if result]
        self.assertEqual(len(succeeded), 1)
        self.assertEqual(self.open().load()['project']['images'][0]['user_notes'], succeeded[0])

    def test_note_change_updates_only_its_frame_row(self):
        frames = [{**self.frame, 'id': 'a'}, {**self.frame, 'id': 'b', 'name': 'frame_0002.jpg'}]
        revision = self.store.save({'images': frames})
        with self.store.database.transaction(write=True) as connection:
            connection.execute('CREATE TABLE changed_frames (frame_key TEXT)')
            connection.execute('''
                CREATE TRIGGER record_frame_update AFTER UPDATE ON frames
                BEGIN INSERT INTO changed_frames VALUES (NEW.frame_key); END
            ''')
        frames[1]['user_notes'] = 'Новая заметка'
        self.store.save({'images': frames, 'revision': revision}, require_revision=True)
        with self.store.database.transaction() as connection:
            changed = connection.execute('SELECT frame_key FROM changed_frames').fetchall()
        self.assertEqual(changed, [('b',)])

    def test_patch_preserves_other_frames_and_can_be_retried(self):
        first = {**self.frame, 'id': 'first'}
        second = {**self.frame, 'id': 'second', 'name': 'frame_0002.jpg'}
        revision = self.store.save({'images': [first, second]})
        before = self.store.load()['project']
        changes = {'revision': revision, 'requestId': 'one-change', 'activeFrameId': 'second',
                   'frames': [{'id': 'second', 'changes': {'user_notes': 'Новая заметка'}}]}
        new_revision = self.store.patch(changes)
        self.assertEqual(self.store.patch(changes), new_revision)
        after = self.open().load()['project']
        self.assertEqual(after['project_id'], before['project_id'])
        self.assertEqual(after['images'][0], before['images'][0])
        self.assertEqual(after['images'][1]['shapes'], second['shapes'])
        self.assertEqual(after['images'][1]['user_notes'], 'Новая заметка')
        self.assertEqual(after['activeFrameId'], 'second')
        self.assertEqual(after['revision'], new_revision)

    def test_rejected_patch_rolls_back_all_frames(self):
        revision = self.store.save({'images': [{**self.frame, 'id': 'existing'}]})
        before = self.store.load()
        with self.assertRaises(ProjectConflict):
            self.store.patch({
                'revision': revision, 'frames': [
                    {'id': 'existing', 'changes': {'user_notes': 'Не записывать'}},
                    {'id': 'deleted', 'changes': {'user_notes': 'Недоступный кадр'}},
                ],
            })
        self.assertEqual(self.store.load(), before)

    def test_exclusion_and_class_reassignment_keep_files_and_other_frame_fields(self):
        first = {**self.frame, 'id': 'first', 'shapes': [{'id': 'manual', 'classId': 'a'}]}
        second = {'id': 'second', 'name': 'frame_0002.jpg', 'shapes': [], 'user_notes': 'Соседний кадр'}
        classes = [{'id': 'a', 'name': 'Старый'}, {'id': 'b', 'name': 'Новый'}]
        media = self.workspace.frames / first['name']
        media.write_bytes(b'image')
        revision = self.store.save({'images': [first, second], 'classes': classes, 'activeFrameId': 'first'})
        excluded = {
            'revision': revision, 'activeFrameId': 'second', 'classes': classes[1:], 'activeClassId': 'b',
            'frames': [{'id': 'first', 'changes': {'excluded': True, 'shapes': [{'id': 'manual', 'classId': 'b'}]}}],
        }
        with self.assertRaises(ProjectConflict):
            self.store.patch({**excluded, 'activeFrameId': 'first'})
        self.assertEqual(self.store.load()['revision'], revision)
        revision = self.store.patch(excluded)
        state = self.open().load()['project']
        self.assertEqual(state['classes'], classes[1:])
        self.assertEqual(state['activeFrameId'], 'second')
        self.assertTrue(state['images'][0]['excluded'])
        self.assertEqual(state['images'][0]['user_notes'], first['user_notes'])
        self.assertEqual(state['images'][1]['user_notes'], second['user_notes'])
        self.assertTrue(media.is_file())
        with self.assertRaisesRegex(ValueError, 'Исключённый кадр'):
            self.store.export_media([first])
        self.store.patch({
            'revision': revision, 'activeFrameId': 'first', 'classes': classes, 'activeClassId': 'a',
            'frames': [{'id': 'first', 'changes': {'excluded': False, 'shapes': first['shapes']}}],
        })
        self.assertEqual(self.store.export_media([first]), ([(media, None)], {}))

    def test_existing_database_gains_stable_ids_without_losing_legacy_edits(self):
        with sqlite3.connect(self.workspace.database) as connection:
            connection.execute('CREATE TABLE project (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)')
            connection.execute('CREATE TABLE frames (frame_key TEXT PRIMARY KEY, position INTEGER, payload TEXT)')
            connection.execute('INSERT INTO project (id, payload) VALUES (1, ?)', ('{"revision":"legacy"}',))
            connection.execute('INSERT INTO frames VALUES (?, ?, ?)', ('old-key', 0, json.dumps(self.frame)))
            connection.execute('PRAGMA user_version = 1')
        first = self.open().load()
        second = self.open().load()
        before = first['project']['images'][0]
        self.assertEqual(first, second)
        self.assertEqual(first['revision'], 'legacy')
        self.assertTrue(first['project']['project_id'])
        self.assertTrue(before['id'])
        self.assertEqual(before['user_notes'], self.frame['user_notes'])
        self.store.patch({'revision': 'legacy', 'frames': [{'id': before['id'], 'changes': {'user_notes': 'Сохранено'}}]})
        self.assertEqual(self.open().load()['project']['images'][0]['user_notes'], 'Сохранено')

    def test_recover_frames_after_interrupted_extraction_swap(self):
        old = self.workspace.frames / self.frame['name']
        old.write_bytes(b'old frame')
        revision = self.store.save({'images': [self.frame]})
        scratch = self.workspace.workspace / '.extract-interrupted'
        staged = scratch / 'frames'
        staged.mkdir(parents=True)
        (staged / old.name).write_bytes(b'new frame')
        self.store._mark_media_change(scratch, 'extract')
        self.workspace.frames.rename(scratch / 'previous_frames')
        staged.rename(self.workspace.frames)
        restarted = self.open()
        restarted.recover_media()
        self.assertEqual(old.read_bytes(), b'old frame')
        self.assertEqual(restarted.load()['revision'], revision)
        self.assertFalse(scratch.exists())

    def test_recover_partial_reset_without_undoing_committed_extraction(self):
        scratch = self.workspace.workspace / '.extract-committed'
        staged = scratch / 'frames'
        staged.mkdir(parents=True)
        old = self.workspace.frames / self.frame['name']
        old.write_bytes(b'old frame')
        (staged / old.name).write_bytes(b'new frame')
        self.store._mark_media_change(scratch, 'extract')
        self.workspace.frames.rename(scratch / 'previous_frames')
        staged.rename(self.workspace.frames)
        with self.store.database.transaction(write=True) as connection:
            revision = self.store._write(connection, {
                'images': [{'id': 'frame', 'name': old.name}], 'media_commit': scratch.name,
            })
        revision = self.store.save({'images': [{'id': 'frame', 'name': old.name}],
                                    'revision': revision}, require_revision=True)
        interrupted = self.workspace.workspace / '.reset-interrupted'
        backup = interrupted / self.workspace.frames.name
        backup.mkdir(parents=True)
        self.store._mark_media_change(interrupted, 'reset')
        old.rename(backup / old.name)
        restarted = self.open()
        restarted.recover_media()
        self.assertEqual(old.read_bytes(), b'new frame')
        self.assertEqual(restarted.load()['revision'], revision)
        self.assertFalse(scratch.exists())
        self.assertFalse(interrupted.exists())

    def test_normalizes_missing_object_and_class_ids_only_once(self):
        self.workspace.annotations.write_text(json.dumps({
            'images': [{'name': self.frame['name'], 'shapes': [{'type': 'bbox'}]}],
            'classes': [{'name': 'Legacy class'}],
        }))
        first = self.store.load()['project']
        self.assertTrue(first['classes'][0]['id'])
        self.assertTrue(first['images'][0]['shapes'][0]['id'])
        self.assertEqual(first, self.open().load()['project'])

    def test_failed_video_publish_preserves_current_project(self):
        source = self.workspace.video / 'source_video.mp4'
        source.write_bytes(b'old source')
        with TemporaryDirectory(dir=self.workspace.workspace) as scratch:
            staged = Path(scratch) / 'source_video_new.mp4'
            staged.write_bytes(b'new source')
            with patch.object(self.store.database, 'write_metadata', side_effect=OSError('disk error')):
                with self.assertRaises(OSError):
                    self.store.add_video(staged, {'source_name': staged.name, 'source_id': 'source_video_new'})
            self.assertTrue(staged.is_file())
            self.assertFalse((self.workspace.video / staged.name).exists())
        self.assertEqual(self.open().source_video(), source)


if __name__ == '__main__':
    unittest.main()
