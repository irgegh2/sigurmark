"""Persistence for the active annotation project."""

import json
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import RLock
from urllib.parse import quote
from uuid import uuid4

from .database import ProjectDatabase
from ..storage import write_json


EDITABLE_FRAME_FIELDS = {'shapes', 'user_notes', 'threat_status', 'summary'}


class ProjectConflict(ValueError):
    """The project changed after the caller last read it."""


class ProjectStore:
    def __init__(self, workspace, demo_directory, media):
        self.workspace = workspace
        self.demo_directory = Path(demo_directory)
        self.media = media
        self.media_lock = RLock()
        self.database = ProjectDatabase(workspace.database, self._read_legacy)

    def _read_legacy(self):
        try:
            data = json.loads(self.workspace.annotations.read_text(encoding='utf-8'))
        except FileNotFoundError:
            return None
        self.validate_snapshot(data)
        if 'video' not in data:
            metadata = self.media.legacy_metadata()
            source = self.media.source(metadata, legacy=True)
            if metadata and source:
                data['video'] = {key: value for key, value in metadata.items() if key != 'local_path'}
                data['video']['source_name'] = source.name
        return data

    @staticmethod
    def validate_snapshot(data):
        if (not isinstance(data, dict) or data.get('schema_version', 1) != 1
                or not isinstance(data.get('images', []), list)
                or not isinstance(data.get('classes', []), list)
                or any(not isinstance(item, dict) for item in data.get('classes', []))):
            raise ValueError('Файл проекта имеет неподдерживаемый формат.')
        for item in data.get('images', []):
            if (not isinstance(item, dict) or not isinstance(item.get('shapes', []), list)
                    or any(not isinstance(shape, dict) for shape in item.get('shapes', []))):
                raise ValueError('Некорректные данные кадра.')
            ProjectStore.frame_name(item)

    def _video_for(self, data):
        legacy = 'video' not in (data or {})
        metadata = self.media.legacy_metadata() if legacy else data['video']
        return metadata, self.media.source(metadata, legacy=legacy)

    def source_video(self):
        with self.database.transaction() as connection:
            return self._video_for(self.database.metadata(connection))[1]

    @staticmethod
    def frame_name(item):
        name = item.get('name')
        if (not isinstance(name, str) or name in ('', '.', '..')
                or Path(name).name != name or '\\' in name):
            raise ValueError('В проекте указан некорректный файл кадра.')
        return name

    def _frame(self, item, index):
        name = self.frame_name(item)
        if not isinstance(item.get('shapes', []), list):
            raise ValueError('Список объектов на кадре повреждён.')
        kind = item.get('source_kind')
        if kind not in ('video', 'demo'):
            demo = self.demo_directory / name
            kind = 'demo' if not (self.workspace.frames / name).is_file() and demo.is_file() else 'video'
        folder, route = ((self.demo_directory, '/demo_dataset/') if kind == 'demo'
                         else (self.workspace.frames, '/extracted_frames/'))
        return {
            **item,
            'id': item.get('id') or f'{kind}:{name}',
            'sequence_idx': item.get('sequence_idx', index),
            'source_kind': kind,
            'url': route + quote(name),
            'missing_media': not (folder / name).is_file(),
        }

    def load(self):
        with self.media_lock, self.database.transaction() as connection:
            data = self.database.read(connection)
            video, source = self._video_for(data)
            if data and data.get('reset') and not source:
                return {'project': None, 'revision': data['revision']}
            if data is None:
                # Older versions could extract images without writing their list.
                images = [{'name': path.name} for path in sorted(self.workspace.frames.glob('frame_*.jpg'))]
                if not images and not source:
                    return {'project': None, 'revision': None}
                data = {'images': images}
            restored = {
                **{key: value for key, value in data.items() if key != 'media_commit'},
                'images': [self._frame(item, index) for index, item in enumerate(data['images'], 1)],
                'video': {**video, 'local_path': str(source)} if source and video else None,
            }
            return {'project': restored, 'revision': data.get('revision')}

    def _write(self, connection, data):
        revision = uuid4().hex
        self.database.write(connection, {**data, 'revision': revision, 'schema_version': 1})
        return revision

    def save(self, data, *, require_revision=False):
        self.validate_snapshot(data)
        request_id = self._request_id(data)
        with self.database.transaction(write=True) as connection:
            current = self.database.metadata(connection) or {}
            if request_id and request_id == current.get('last_request_id'):
                return current['revision']
            if require_revision:
                self._require_revision(current, data)
            internal = {'reset', 'video', 'project_id', 'requestId', 'last_request_id', 'media_commit'}
            snapshot = {key: value for key, value in data.items() if key not in internal}
            if current.get('project_id'):
                snapshot['project_id'] = current['project_id']
            for field in ('video', 'media_commit'):
                if field in current:
                    snapshot[field] = current[field]
            if request_id:
                snapshot['last_request_id'] = request_id
            return self._write(connection, snapshot)

    @staticmethod
    def _request_id(data):
        value = data.get('requestId')
        if value is not None and (not isinstance(value, str) or not 1 <= len(value) <= 128):
            raise ValueError('Некорректный идентификатор сохранения.')
        return value

    @staticmethod
    def _require_revision(current, data):
        if current.get('revision') != data.get('revision'):
            raise ProjectConflict('Проект уже изменился. Откройте его заново перед сохранением.')

    def patch(self, data):
        if not isinstance(data, dict) or not isinstance(data.get('frames', []), list):
            raise ValueError('Некорректные изменения проекта.')
        request_id = self._request_id(data)
        with self.database.transaction(write=True) as connection:
            current = self.database.metadata(connection)
            if not current or current.get('reset'):
                raise ProjectConflict('Рабочий проект изменился. Откройте его заново.')
            if request_id and request_id == current.get('last_request_id'):
                return current['revision']
            self._require_revision(current, data)
            for entry in data.get('frames', []):
                self._patch_frame(connection, entry)
            if 'activeFrameId' in data:
                active = data['activeFrameId']
                if active is not None and (not isinstance(active, str) or not self.database.frame(connection, active)):
                    raise ProjectConflict('Выбранный кадр больше недоступен.')
                current['activeFrameId'] = active
            current['revision'] = uuid4().hex
            current['last_request_id'] = request_id
            self.database.write_metadata(connection, current)
            return current['revision']

    def _patch_frame(self, connection, entry):
        if not isinstance(entry, dict) or not isinstance(entry.get('id'), str):
            raise ValueError('Некорректный кадр для сохранения.')
        changes = entry.get('changes')
        if not isinstance(changes, dict) or not changes or changes.keys() - EDITABLE_FRAME_FIELDS:
            raise ValueError('Некорректные изменения кадра.')
        for key, value in changes.items():
            if key == 'shapes':
                valid = isinstance(value, list) and all(isinstance(shape, dict) for shape in value)
            else:
                valid = isinstance(value, str)
            if not valid:
                raise ValueError('Некорректные данные кадра.')
        frame = self.database.frame(connection, entry['id'])
        if not frame:
            raise ProjectConflict('Кадр больше не входит в проект.')
        if 'shapes' in changes:
            changes = {**changes, 'shapes': self.database.ensure_ids(changes['shapes'])}
        self.database.update_frame(connection, {**frame, **changes})

    @staticmethod
    def _has_annotations(current):
        return any(isinstance(frame, dict) and (frame.get('shapes') or frame.get('user_notes'))
                   for frame in current.get('images', []))

    def has_annotations(self):
        with self.database.transaction() as connection:
            return self._has_annotations(self.database.read(connection) or {})

    @staticmethod
    def _without_frames(current):
        return {'classes': current.get('classes', []), 'activeClassId': current.get('activeClassId'),
                'images': [], 'activeFrameId': None}

    def replace_video(self, staged_path, metadata):
        installed_path = self.workspace.video / staged_path.name
        moved = False
        try:
            with self.database.transaction(write=True) as connection:
                current = self.database.read(connection) or {}
                if self._has_annotations(current):
                    raise ProjectConflict('Сначала завершите разметку и сбросьте текущий проект.')
                staged_path.rename(installed_path)
                moved = True
                revision = self._write(connection, {
                    **self._without_frames(current), 'video': metadata,
                    'media_commit': current.get('media_commit'),
                })
        except (OSError, ValueError):
            if moved:
                installed_path.rename(staged_path)
            raise
        return {**metadata, 'local_path': str(installed_path)}, revision

    def save_extraction(self, frames, staged_frames, source):
        with self.media_lock:
            try:
                with self.database.transaction(write=True) as connection:
                    current = self.database.read(connection) or {}
                    if self._has_annotations(current) or self._video_for(current)[1] != source:
                        raise ProjectConflict('Проект изменился во время раскадровки. Откройте его заново.')
                    snapshot = {**self._without_frames(current), 'images': frames,
                                'activeFrameId': frames[0]['id']}
                    if current.get('project_id'):
                        snapshot['project_id'] = current['project_id']
                    if 'video' in current:
                        snapshot['video'] = current['video']
                    self._mark_media_change(staged_frames.parent, 'extract')
                    snapshot['media_commit'] = staged_frames.parent.name
                    self.workspace.frames.rename(staged_frames.parent / 'previous_frames')
                    staged_frames.rename(self.workspace.frames)
                    revision = self._write(connection, snapshot)
            except (OSError, ValueError):
                self._restore_frames(staged_frames.parent)
                raise
        return revision

    def reset(self, *, request=None):
        with self.media_lock, TemporaryDirectory(dir=self.workspace.workspace, prefix='.reset-') as name:
            scratch = Path(name)
            moved = []
            try:
                with self.database.transaction(write=True) as connection:
                    if request is not None and 'revision' in request:
                        self._require_revision(self.database.metadata(connection) or {}, request)
                    self._mark_media_change(scratch, 'reset')
                    for directory in self._media_directories():
                        backup = scratch / directory.name
                        backup.mkdir()
                        for path in directory.iterdir():
                            if path.is_file() or path.is_symlink():
                                target = backup / path.name
                                path.rename(target)
                                moved.append((path, target))
                    revision = self._write(connection, {
                        'reset': True, 'video': None, 'media_commit': scratch.name,
                    })
            except (OSError, ValueError):
                for original, backup in reversed(moved):
                    backup.rename(original)
                raise
        return revision

    def _media_directories(self):
        return (self.workspace.frames, self.workspace.crops, self.workspace.video)

    @staticmethod
    def _mark_media_change(scratch, operation):
        write_json(scratch / 'media-change.json', {'operation': operation}, sync=True)

    def recover_media(self):
        """Recover media renamed before a SQLite transaction was interrupted."""
        journals = [
            journal
            for pattern in ('.extract-*/media-change.json', '.reset-*/media-change.json')
            for journal in self.workspace.workspace.glob(pattern)
        ]
        if not journals:
            return
        with self.database.transaction(write=True) as connection:
            current = self.database.metadata(connection) or {}
            for journal in journals:
                try:
                    operation = json.loads(journal.read_text(encoding='utf-8')).get('operation')
                except FileNotFoundError:
                    continue
                scratch = journal.parent
                if operation not in ('extract', 'reset') or not scratch.name.startswith(f'.{operation}-'):
                    raise ValueError('Не удалось определить прерванную операцию с файлами проекта.')
                if current.get('media_commit') != scratch.name:
                    if operation == 'extract':
                        self._restore_frames(scratch)
                    else:
                        self._restore_media(scratch)
                shutil.rmtree(scratch)

    def _restore_frames(self, scratch):
        backup = scratch / 'previous_frames'
        if not backup.is_dir():
            return
        staged = scratch / 'frames'
        if self.workspace.frames.is_dir():
            if staged.is_dir():
                # Storage may have recreated the empty directory during startup.
                self.workspace.frames.rmdir()
            else:
                self.workspace.frames.rename(staged)
        backup.rename(self.workspace.frames)

    def _restore_media(self, scratch):
        for directory in self._media_directories():
            backup = scratch / directory.name
            if backup.is_dir():
                for path in backup.iterdir():
                    path.rename(directory / path.name)
