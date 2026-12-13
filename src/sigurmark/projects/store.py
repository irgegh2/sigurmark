"""Persistence for the active annotation project."""

from contextlib import contextmanager
from hashlib import sha256
import json
import re
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import RLock
from urllib.parse import quote
from uuid import uuid4

from .database import ProjectDatabase
from ..services.media import IMAGE_FORMATS
from ..storage import write_json


EDITABLE_FRAME_FIELDS = {'shapes', 'user_notes', 'threat_status', 'summary', 'excluded', 'automation'}
REVIEW_STATES = ('proposals', 'empty', 'error', 'reviewed')
FRAME_REPLACEMENT_CONFLICT = (
    'У кадров этого видео есть разметка, заметки, исключения или результаты проверки. Они сохранены.'
)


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
                    or not isinstance(item.get('excluded', False), bool)
                    or any(not isinstance(shape, dict) for shape in item.get('shapes', []))):
                raise ValueError('Некорректные данные кадра.')
            ProjectStore.frame_name(item)

    def _video_for(self, data):
        legacy = 'video' not in (data or {})
        metadata = self.media.legacy_metadata() if legacy else data['video']
        return metadata, self.media.source(metadata, legacy=legacy)

    def _video_records(self, data):
        if 'videos' in data:
            return data['videos']
        metadata, file = self._video_for(data)
        if not metadata and not file:
            return []
        video = {**(metadata or {})}
        if file:
            video['source_name'] = file.name
            video['original_filename'] = video.get('original_filename') or file.name
        video['source_id'] = video.get('source_id') or Path(video.get('source_name') or 'source_video').stem
        return [video]

    def _active_source(self, data, videos):
        active = (data.get('video') or {}).get('source_id')
        return next((video for video in videos if video['source_id'] == active), videos[-1] if videos else None)

    def video_source(self, source_id=None, *, for_extraction=False):
        with self.database.transaction() as connection:
            current = self.database.metadata(connection) or {}
            videos = self._video_records(current)
            selected = (next((video for video in videos if video['source_id'] == source_id), None)
                        if source_id is not None else self._active_source(current, videos))
            if selected is None:
                return None, None
            if for_extraction:
                frames = (self.database.read(connection) or {}).get('images', [])
                legacy_id = selected['source_id'] if 'videos' not in current else None
                related = [frame for frame in frames
                           if self._frame_kind(frame, frame['name']) == 'video'
                           and frame.get('source_id', legacy_id) == selected['source_id']]
                if self._has_frame_edits(related):
                    raise ProjectConflict(FRAME_REPLACEMENT_CONFLICT)
            return selected['source_id'], self._video_path(selected, current)

    def source_video(self):
        return self.video_source()[1]

    def _video_path(self, video, current):
        # Only the single-source layout may have a file without a stored name.
        return self.media.source(video, legacy='videos' not in current and 'video' not in current)

    @staticmethod
    def frame_name(item):
        name = item.get('name')
        if (not isinstance(name, str) or name in ('', '.', '..')
                or Path(name).name != name or '\\' in name):
            raise ValueError('В проекте указан некорректный файл кадра.')
        return name

    def _frame_kind(self, item, name):
        kind = item.get('source_kind')
        if kind in ('video', 'image', 'demo'):
            return kind
        if not (self.workspace.frames / name).is_file() and (self.demo_directory / name).is_file():
            return 'demo'
        return 'video'

    @staticmethod
    def _managed_id(value):
        if not isinstance(value, str) or not re.fullmatch(r'[0-9a-f]{32}', value):
            raise ValueError('Некорректный идентификатор файла.')
        return value

    def frame_asset(self, item):
        name = self.frame_name(item)
        kind = self._frame_kind(item, name)
        if kind == 'image':
            suffix = item.get('image_suffix')
            if suffix not in IMAGE_FORMATS.values():
                raise ValueError('Неизвестный формат импортированного изображения.')
            return self.workspace.frames / (self._managed_id(item.get('id')) + suffix)
        if kind == 'demo':
            return self.demo_directory / name
        if 'media_batch' in item:
            return self.workspace.frames / self._managed_id(item['media_batch']) / name
        return self.workspace.frames / name

    def _frame(self, item, index, legacy_video=None):
        name = self.frame_name(item)
        if not isinstance(item.get('shapes', []), list):
            raise ValueError('Список объектов на кадре повреждён.')
        kind = self._frame_kind(item, name)
        frame_id = item.get('id') or f'{kind}:{name}'
        if kind == 'image' or 'media_batch' in item:
            url = '/frames/' + quote(frame_id, safe='')
        else:
            route = '/demo_dataset/' if kind == 'demo' else '/extracted_frames/'
            url = route + quote(name, safe='')
        frame = {
            **item, 'id': frame_id, 'sequence_idx': item.get('sequence_idx', index),
            'source_kind': kind, 'url': url, 'missing_media': not self.frame_asset(item).is_file(),
        }
        if legacy_video and kind == 'video' and 'source_id' not in frame:
            frame['source_id'] = legacy_video['source_id']
        return frame

    def resolve_frames(self, ids):
        with self.database.transaction() as connection:
            return {identity: self.frame_asset(frame)
                    for identity in ids if (frame := self.database.frame(connection, identity)) is not None}

    def proposal_input(self, identity):
        with self.database.transaction() as connection:
            frame = self.database.frame(connection, identity)
            if frame is None or frame.get('excluded'):
                raise ProjectConflict('Кадр больше не входит в рабочую выборку.')
            version = sha256(json.dumps([
                identity, frame.get('media_batch'), frame.get('shapes', []),
            ], sort_keys=True).encode()).hexdigest()
            return self.frame_asset(frame), version

    def export_selection(self, ids, revision, include_video):
        with self.database.transaction() as connection:
            project = self.database.metadata(connection) or {}
            self._require_revision(project, {'revision': revision})
            selected, warnings, sources = [], [], {}
            videos = {video['source_id']: video for video in self._video_records(project)} if include_video else {}
            legacy = next(iter(videos.values()), None) if 'videos' not in project else None
            for identity in ids:
                frame = self.database.frame(connection, identity)
                if frame is None or frame.get('excluded'):
                    warnings.append(f'Кадр {identity} исключён или отсутствует.')
                    continue
                label = frame.get('display_path') or frame['name']
                source = self.frame_asset(frame)
                if not source.is_file():
                    warnings.append(f'Файл кадра «{label}» недоступен.')
                    continue
                source_id = None
                if include_video and self._frame_kind(frame, frame['name']) == 'video':
                    source_id = frame.get('source_id') or (legacy['source_id'] if legacy else None)
                    if source_id and source_id not in sources:
                        video = videos.get(source_id)
                        video_path = self._video_path(video, project) if video else None
                        if video_path is None:
                            warnings.append(f'Исходное видео «{(video or {}).get("original_filename", source_id)}» недоступно.')
                        sources[source_id] = video_path
                    elif not source_id:
                        warnings.append(f'Исходное видео кадра «{label}» недоступно.')
                selected.append((frame, source, source_id))
            return selected, project.get('classes', []), sources, warnings

    def export_media(self, frames):
        with self.database.transaction() as connection:
            current = self.database.metadata(connection) or {}
            videos = {video['source_id']: video for video in self._video_records(current)}
            legacy = next(iter(videos.values()), None) if 'videos' not in current else None
            assets, sources = [], {}
            for entry in frames:
                if not isinstance(entry, dict):
                    raise ValueError('Некорректные данные кадра для экспорта.')
                identity = entry.get('id')
                saved = self.database.frame(connection, identity) if isinstance(identity, str) else None
                if saved is None and (entry.get('source_kind') == 'image' or 'media_batch' in entry):
                    raise ValueError('Кадр больше не входит в проект.')
                frame = saved or entry
                if frame.get('excluded'):
                    raise ValueError('Исключённый кадр не входит в экспорт.')
                path = self.frame_asset(frame)
                if not path.is_file():
                    raise ValueError(f'Файл кадра «{frame["name"]}» недоступен. Архив не создан.')
                source_id = (frame.get('source_id') or (legacy['source_id'] if legacy else None)
                             if self._frame_kind(frame, frame['name']) == 'video' else None)
                if source_id and source_id not in sources:
                    source = videos.get(source_id)
                    video_path = self._video_path(source, current) if source else None
                    if video_path is None:
                        name = source.get('original_filename', source_id) if source else source_id
                        raise ValueError(f'Исходное видео «{name}» недоступно. Архив не создан.')
                    sources[source_id] = video_path
                assets.append((path, source_id))
            return assets, sources

    def _fallback_frames(self):
        return [self._frame({'name': path.name}, index)
                for index, path in enumerate(sorted(self.workspace.frames.glob('frame_*.jpg')), 1)]

    def _ensure_current(self, connection):
        current = self.database.metadata(connection)
        if current is None:
            images = self._fallback_frames()
            if images:
                self.database.write(connection, {'images': images})
                current = self.database.metadata(connection)
        return current or {}

    def load(self):
        with self.media_lock, self.database.transaction() as connection:
            data = self.database.read(connection)
            videos = self._video_records(data or {})
            selected = self._active_source(data or {}, videos)
            source = self._video_path(selected, data or {}) if selected else None
            if data and data.get('reset') and not source:
                return {'project': None, 'revision': data['revision']}
            if data is None:
                images = self._fallback_frames()
                if not images and not source:
                    return {'project': None, 'revision': None}
                data = {'images': images}
            legacy = selected if 'videos' not in data else None
            restored = {
                **{key: value for key, value in data.items() if key != 'media_commit'},
                'images': [self._frame(item, index, legacy) for index, item in enumerate(data['images'], 1)],
                'video': {**selected, 'local_path': str(source) if source else None} if selected else None,
                'videos': videos,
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
            internal = {'reset', 'video', 'videos', 'project_id', 'requestId', 'last_request_id', 'media_commit'}
            snapshot = {key: value for key, value in data.items() if key not in internal}
            if current.get('project_id'):
                snapshot['project_id'] = current['project_id']
            for field in ('video', 'videos', 'media_commit'):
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
            if 'classes' in data:
                classes = data['classes']
                if not isinstance(classes, list) or not classes or any(
                    not isinstance(item, dict) or not isinstance(item.get('id'), str)
                    or not isinstance(item.get('name'), str) for item in classes
                ):
                    raise ValueError('Некорректный список классов.')
                ids = {item['id'] for item in classes}
                active = data.get('activeClassId')
                if len(ids) != len(classes) or not isinstance(active, str) or active not in ids:
                    raise ValueError('Некорректный активный класс.')
                current.update(classes=classes, activeClassId=active)
            for entry in data.get('frames', []):
                self._patch_frame(connection, entry)
            if 'activeFrameId' in data:
                active = data['activeFrameId']
                frame = self.database.frame(connection, active) if isinstance(active, str) else None
                if active is not None and (not frame or frame.get('excluded')):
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
            elif key == 'excluded':
                valid = isinstance(value, bool)
            elif key == 'automation':
                valid = value is None or (
                    isinstance(value, dict) and value.get('status') in REVIEW_STATES
                    and isinstance(value.get('proposals', []), list)
                    and all(isinstance(item, dict) for item in value.get('proposals', []))
                )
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
    def _has_frame_edits(frames):
        for frame in frames:
            if frame.get('shapes') or frame.get('user_notes') or frame.get('excluded'):
                return True
            automation = frame.get('automation')
            if isinstance(automation, dict) and (automation.get('proposals') or automation.get('status') == 'reviewed'):
                return True
        return False

    @contextmanager
    def _publish_media(self, staged, destination):
        with self.media_lock:
            moved = False
            try:
                with self.database.transaction(write=True) as connection:
                    if destination.exists():
                        raise ProjectConflict('Файл с этим идентификатором уже существует.')
                    yield connection
                    staged.rename(destination)
                    moved = True
            except (OSError, ValueError):
                if moved:
                    destination.rename(staged)
                raise

    def _write_metadata(self, connection, current):
        revision = uuid4().hex
        metadata = {key: value for key, value in current.items()
                    if key not in ('reset', 'images', 'last_request_id')}
        self.database.write_metadata(connection, {
            **metadata, 'revision': revision, 'schema_version': 1,
            'project_id': metadata.get('project_id') or uuid4().hex,
        })
        return revision

    def reconnect_image(self, staged, upload, identity, request):
        """Fill only a missing asset slot, retaining the frame id and annotations."""
        with self.media_lock, self.database.transaction(write=True) as connection:
            current = self.database.metadata(connection) or {}
            self._require_revision(current, request or {})
            frame = self.database.frame(connection, identity)
            if not frame:
                raise ProjectConflict('Кадр больше не входит в проект.')
            target = self.frame_asset(frame)
            if (not target.resolve().is_relative_to(self.workspace.frames.resolve())
                    or target.is_symlink() or target.exists()):
                raise ProjectConflict('Можно подключить только отсутствующее изображение проекта.')
            if any(frame.get(key) and frame[key] != upload[key] for key in ('width', 'height')):
                raise ProjectConflict('Размеры изображения не совпадают с исходным кадром.')
            suffix = target.suffix.lower().replace('.jpeg', '.jpg')
            if suffix != upload['image_suffix'].replace('.jpeg', '.jpg'):
                raise ProjectConflict('Выберите изображение в исходном формате.')
            target.parent.mkdir(parents=True, exist_ok=True)
            # Hard link publishes the fully verified upload without replacing an existing file.
            try:
                target.hardlink_to(staged)
            except FileExistsError:
                raise
            except OSError:
                # Removable volumes may not support hard links.
                with target.open('xb') as output:
                    try:
                        with staged.open('rb') as source:
                            shutil.copyfileobj(source, output)
                        output.flush()
                    except OSError:
                        output.close()
                        target.unlink(missing_ok=True)
                        raise
            return self._frame(frame, frame.get('sequence_idx', 1)), current.get('revision')

    def add_image(self, staged, frame, request=None):
        with self._publish_media(staged, self.frame_asset(frame)) as connection:
            current = self._ensure_current(connection)
            if request is not None:
                self._require_revision(current, request)
            payload = self.database.append_frame(connection, frame)
            current['activeFrameId'] = current.get('activeFrameId') or payload['id']
            revision = self._write_metadata(connection, current)
        return self._frame(payload, payload['sequence_idx']), revision

    def add_video(self, staged, video, request=None):
        with self._publish_media(staged, self.workspace.video / staged.name) as connection:
            current = self._ensure_current(connection)
            if request is not None:
                self._require_revision(current, request)
            videos = self._video_records(current)
            if videos and 'videos' not in current:
                previous = videos[0]['source_id']
                frames = self.database.read(connection) or {}
                for frame in frames.get('images', []):
                    if 'source_id' not in frame and self._frame_kind(frame, frame['name']) == 'video':
                        self.database.update_frame(connection, {**frame, 'source_id': previous})
            current.update(video=video, videos=[*videos, video])
            revision = self._write_metadata(connection, current)
        return video, revision

    def select_video(self, source_id, request):
        with self.database.transaction(write=True) as connection:
            current = self._ensure_current(connection)
            self._require_revision(current, request)
            selected = next((video for video in self._video_records(current)
                             if video['source_id'] == source_id), None)
            if not selected or self._video_path(selected, current) is None:
                raise ValueError('Источник видео недоступен.')
            current['video'] = selected
            return selected, self._write_metadata(connection, current)

    def continuation_index(self, source_id, identity):
        with self.database.transaction() as connection:
            frame = self.database.frame(connection, identity) if isinstance(identity, str) else None
            if (not frame or frame.get('source_id') != source_id or frame.get('source_kind') != 'video'
                    or type(frame.get('frame_idx')) is not int):
                raise ProjectConflict('Набор кадров изменился. Выберите видео заново.')
            return frame['frame_idx']

    def add_extracted_frames(self, frames, staged, source_id, source_path, request=None, *,
                             partial=False, resume_after=None):
        batch = uuid4().hex
        with self._publish_media(staged, self.workspace.frames / batch) as connection:
            self._ensure_current(connection)
            current = self.database.read(connection) or {}
            if request is not None:
                self._require_revision(current, request)
            videos = self._video_records(current)
            video = next((record for record in videos if record['source_id'] == source_id), None)
            if not video or self._video_path(video, current) != source_path:
                raise ProjectConflict('Источник видео изменился. Выберите его заново.')
            existing = current.get('images', [])
            selected = self._active_source(current, videos)
            legacy = selected if 'videos' not in current else None
            normalized = [self._frame(frame, index, legacy) if 'source_id' not in frame else frame
                          for index, frame in enumerate(existing, 1)]
            old_frames = [frame for frame in normalized
                          if frame.get('source_id') == source_id and frame.get('source_kind') == 'video']
            if resume_after is not None:
                if not old_frames or old_frames[-1]['id'] != resume_after:
                    raise ProjectConflict('Набор кадров изменился. Выберите видео заново.')
            elif partial and old_frames:
                raise ProjectConflict("Извлечение остановлено. Предыдущие кадры сохранены.")
            elif self._has_frame_edits(old_frames):
                raise ProjectConflict(FRAME_REPLACEMENT_CONFLICT)
            replaced_ids = set() if resume_after else {frame['id'] for frame in old_frames}
            retained = [frame for frame in normalized if frame['id'] not in replaced_ids]
            label = video.get('display_path') or video.get('original_filename') or video['source_name']
            inserted = [{**frame, 'source_id': source_id, 'media_batch': batch,
                         'display_path': f'{label} / {frame["name"]}'} for frame in frames]
            order = {frame['id']: index for index, frame in enumerate(normalized)}
            start = min((order[frame['id']] for frame in old_frames), default=len(retained))
            if resume_after:
                start = order[resume_after] + 1
            retained[start:start] = inserted
            saved = [{**frame, 'sequence_idx': index} for index, frame in enumerate(retained, 1)]
            snapshot = {key: val for key, val in current.items() if key not in ('last_request_id', 'reset')}
            snapshot.update(images=saved, video=video, videos=videos, activeFrameId=inserted[0]['id'])
            revision = self._write(connection, snapshot)
        previous_batches = {frame['media_batch'] for frame in old_frames if 'media_batch' in frame}
        retained_batches = {frame['media_batch'] for frame in saved if 'media_batch' in frame}
        with self.media_lock:
            for obsolete in previous_batches - retained_batches:
                folder = self.workspace.frames / self._managed_id(obsolete)
                shutil.rmtree(folder, ignore_errors=True)
        return [self._frame(frame, index) for index, frame in enumerate(saved, 1)], inserted[0]['id'], revision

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
