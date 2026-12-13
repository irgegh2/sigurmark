"""Import and repair copies of projects from SigurMark and SODO."""

import json
from hashlib import sha256
from pathlib import Path
import re
import shutil
from tempfile import NamedTemporaryFile, TemporaryDirectory
from uuid import uuid4

from ..services.media import VideoError, VideoFiles
from ..storage import PROJECTS, WorkspacePaths, write_json
from .legacy import legacy_annotation, read_json_object
from .store import ProjectStore


IMPORT_FOLDER = 'Импорт'
REPORT_FILE = 'migration-report.json'
FRAME_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.webp', '.bmp'}


class LegacyMigration:
    def __init__(self, storage, demo_directory):
        self.storage = storage
        self.demo_directory = demo_directory

    def _import_root(self):
        projects = self.storage.active_projects
        return projects.parent if projects.parent.name == IMPORT_FOLDER else projects / IMPORT_FOLDER

    def _target(self, import_id):
        if not isinstance(import_id, str) or not re.fullmatch(r'[0-9a-f]{24}', import_id):
            raise ValueError('Не удалось найти импортированный проект.')
        root = self._import_root()
        target = root / import_id
        if target.is_symlink() or not target.resolve().is_relative_to(root.resolve()):
            raise ValueError('Папка импорта указывает за пределы каталога проектов.')
        return target

    @staticmethod
    def _resolve_path(value):
        if not isinstance(value, str) or not Path(value).expanduser().is_absolute():
            raise ValueError('Укажите полный путь к старому проекту или папке с файлами.')
        return Path(value).expanduser().resolve()

    def import_copy(self, source_path, browser_state=None):
        path = self._resolve_path(source_path) if source_path else self.storage.legacy_root.resolve()
        if path.is_file() and browser_state is None:
            annotation, root = path, path.parent
        elif path.is_dir():
            annotation, root = legacy_annotation(path), path
        else:
            raise ValueError('Папка или JSON старого проекта недоступны.')
        state = browser_state
        source = 'browser'
        if state is None and annotation:
            state = read_json_object(annotation)
            source = 'json'
        metadata = state['video'] if isinstance(state, dict) and 'video' in state else self._legacy_video_metadata(root)
        if state is None:
            names = next((items for folder in self._media_dirs(root, 'extracted_frames')
                          if (items := sorted(f.name for f in folder.glob('frame_*')
                                             if f.is_file() and f.suffix.lower() in FRAME_EXTENSIONS))), [])
            state = {'images': [{'name': name} for name in names]}
            source = 'workspace'
            if not names and not metadata and not self._find_video(root, None):
                raise ValueError('В выбранном месте не найден старый проект.')
        ProjectStore.validate_snapshot(state)
        if metadata is not None and not isinstance(metadata, dict):
            raise ValueError('Повреждены сведения об исходном видео.')

        fingerprint = json.dumps([str(path), source, state, metadata], ensure_ascii=False, sort_keys=True)
        import_id = sha256(fingerprint.encode()).hexdigest()[:24]
        target = self._target(import_id)
        if target.is_dir():
            return {**self._report(target), 'reused': True}

        target.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=target.parent, prefix='.import-') as name:
            staging = Path(name) / import_id
            paths = WorkspacePaths(staging / 'current_project')
            paths.create()
            write_json(staging / 'legacy-backup.json', state, sync=True)
            video = self._copy_video(root, metadata, paths)
            frames = [
                self._copy_frame(root, frame, paths) for frame in state.get('images', [])
            ]
            active_id = next((frame['id'] for frame in frames
                              if frame.get('id') and frame['id'] == state.get('activeFrameId')), None)
            snapshot = {
                'schema_version': 1,
                'revision': uuid4().hex,
                'activeFrameId': active_id,
                'activeClassId': state.get('activeClassId'),
                'classes': state.get('classes', []),
                'images': frames,
                'video': video,
            }
            write_json(paths.annotations, snapshot, sync=True)
            store = self._store(paths)
            store.load()
            report = {'id': import_id, 'source': source, 'original': str(path)}
            report.update(self._media_report(store))
            write_json(staging / REPORT_FILE, report, sync=True)
            try:
                staging.rename(target)
            except OSError:
                if not (target / REPORT_FILE).is_file():
                    raise
                return {**self._report(target), 'reused': True}
        return self._report(target)

    def report(self, import_id):
        return self._report(self._target(import_id))

    def relink(self, import_id, source_path):
        target = self._target(import_id)
        root = self._resolve_path(source_path)
        if not root.is_dir():
            raise ValueError('Папка с исходными файлами недоступна.')
        self._report(target)
        paths = WorkspacePaths(target / 'current_project')
        store = self._store(paths)
        with store.media_lock, store.database.transaction(write=True) as connection:
            state = store.database.read(connection) or {}
            for frame in state.get('images', []):
                if frame.get('source_kind') != 'demo' and not (paths.frames / frame['name']).is_file():
                    self._copy_frame(root, frame, paths)
            metadata = state.get('video')
            if metadata and not store.media.source(metadata, legacy=False):
                source = self._find_video(root, metadata)
                if source is not None:
                    self._copy_media(source, paths.video / self._video_name(metadata, source))
        result = self._report(target)
        write_json(target / REPORT_FILE, {key: value for key, value in result.items()
                                          if key not in ('path', 'reused')}, sync=True)
        return result

    def activate(self, import_id):
        target = self._target(import_id)
        self._report(target)
        self.storage.update({PROJECTS: str(target)})
        return self.storage.settings()

    def _store(self, paths):
        return ProjectStore(paths, self.demo_directory, VideoFiles(paths))

    def _report(self, target):
        try:
            report = read_json_object(target / REPORT_FILE)
        except FileNotFoundError as error:
            raise ValueError('Импортированный проект не найден.') from error
        paths = WorkspacePaths(target / 'current_project')
        store = self._store(paths)
        return {**report, **self._media_report(store), 'path': str(target), 'reused': False}

    def _media_report(self, store):
        with store.database.transaction() as connection:
            state = store.database.read(connection)
        if state is None or state.get('reset'):
            images = []
            metadata = None
        else:
            images, metadata = state['images'], state.get('video')
        missing = [frame['name'] for frame in images if store._frame(frame, 0)['missing_media']]
        return {
            'frames': len(images),
            'shapes': sum(len(frame.get('shapes') or []) for frame in images),
            'notes': sum(bool(frame.get('user_notes')) for frame in images),
            'missing_frames': missing,
            'missing_video': bool(metadata and not store.media.source(metadata, legacy=False)),
        }

    @staticmethod
    def _media_dirs(root, kind):
        return root / 'workspace' / kind, root / kind, root

    def _legacy_video_metadata(self, root):
        for folder in self._media_dirs(root, 'video'):
            path = folder / 'video_info.json'
            if path.is_file():
                return read_json_object(path)
        return None

    def _find_video(self, root, metadata):
        directories = self._media_dirs(root, 'video')
        expected = set()
        if metadata:
            for field in ('source_name', 'local_path', 'original_filename'):
                value = metadata.get(field)
                if not isinstance(value, str):
                    continue
                name = value.replace('\\', '/').rsplit('/', 1)[-1]
                if name in ('', '.', '..'):
                    continue
                extension = Path(name).suffix.lower()
                if extension:
                    expected.add(extension)
                match = next((folder / name for folder in directories if (folder / name).is_file()), None)
                if match is not None:
                    return match
        candidates = {
            file.resolve() for folder in directories for file in folder.glob('source_video*')
            if file.is_file() and file.suffix.lower() not in ('', '.json')
            and (not expected or file.suffix.lower() in expected)
        }
        return next(iter(candidates)) if len(candidates) == 1 else None

    @staticmethod
    def _video_name(metadata, source=None):
        name = (metadata or {}).get('source_name')
        if isinstance(name, str) and re.fullmatch(r'source_video[\w.-]*\.[a-zA-Z0-9]{1,10}', name):
            return name
        suffix = source.suffix if source else Path(str((metadata or {}).get('original_filename', ''))).suffix
        return 'source_video' + (suffix if re.fullmatch(r'\.[a-zA-Z0-9]{1,10}', suffix) else '.mp4')

    def _copy_video(self, root, metadata, paths):
        source = self._find_video(root, metadata)
        if source is None and metadata is None:
            return None
        name = self._video_name(metadata, source)
        if source is not None:
            self._copy_media(source, paths.video / name)
        if metadata is None:
            try:
                metadata = VideoFiles.probe(paths.video / name, source.name)
            except VideoError:
                metadata = {'original_filename': source.name}
        return {**{key: value for key, value in metadata.items() if key != 'local_path'}, 'source_name': name}

    def _copy_frame(self, root, frame, paths):
        name = ProjectStore.frame_name(frame)
        candidates = self._media_dirs(root, 'extracted_frames')
        exact = next((folder / name for folder in candidates if (folder / name).is_file()), None)
        demo = frame.get('source_kind') == 'demo' or (frame.get('source_kind') != 'video'
                                                     and exact is None and (self.demo_directory / name).is_file())
        if not demo and exact is not None:
            self._copy_media(exact, paths.frames / name)
        return {**{key: value for key, value in frame.items() if key not in ('url', 'missing_media')},
                'source_kind': 'demo' if demo else 'video'}

    @staticmethod
    def _copy_media(source, destination):
        if destination.exists():
            return
        temporary = None
        try:
            with NamedTemporaryFile(dir=destination.parent, delete=False) as ff:
                temporary = Path(ff.name)
                with source.open('rb') as stream:
                    shutil.copyfileobj(stream, ff)
            temporary.replace(destination)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
