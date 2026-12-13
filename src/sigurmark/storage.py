"""User data locations and the active workspace."""

from contextlib import closing
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import sys
import time
from tempfile import NamedTemporaryFile, TemporaryDirectory


PROJECTS = 'projects_dir'
EXPORTS = 'exports_dir'


def user_data_dir(home):
    if sys.platform == 'darwin':
        return home / 'Library' / 'Application Support' / 'SigurMark'
    if os.name == 'nt':
        local = os.environ.get('LOCALAPPDATA') or home / 'AppData' / 'Local'
        return Path(local) / 'SigurMark'
    location = Path(os.environ.get('XDG_DATA_HOME', '')).expanduser()
    return (location if location.is_absolute() else home / '.local' / 'share') / 'sigurmark'


def write_json(path, value, *, sync=False):
    temporary_path = None
    try:
        with NamedTemporaryFile(dir=path.parent, encoding='utf-8', mode='w', delete=False) as output:
            temporary_path = Path(output.name)
            json.dump(value, output, ensure_ascii=False, indent=None if sync else 2)
            if sync:
                output.flush()
                os.fsync(output.fileno())
        temporary_path.replace(path)
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)


class WorkspacePaths:
    def __init__(self, project):
        self.project = project
        self.workspace = project / 'workspace'
        self.video = self.workspace / 'video'
        self.frames = self.workspace / 'extracted_frames'
        self.crops = self.workspace / 'crops'
        self.annotations = project / 'sigurmark_project.json'
        self.database = project / 'sigurmark_project.sqlite3'

    def create(self):
        for directory in (self.video, self.frames, self.crops):
            directory.mkdir(parents=True, exist_ok=True)


class Storage:
    def __init__(self, installation, data_dir=None, legacy_root=None):
        self.installation = installation.resolve()
        self.legacy_root = legacy_root or installation
        home = Path.home()
        self.data_dir = self._outside_installation(data_dir or user_data_dir(home))
        documents = self.data_dir if data_dir else home / 'Documents' / 'SigurMark'
        self.defaults = {PROJECTS: documents / 'Проекты', EXPORTS: documents / 'Экспорт'}
        for key, path in self.defaults.items():
            if path.resolve().is_relative_to(self.installation):
                self.defaults[key] = self._fallback_folder(key)
        self.preferences_file = self.data_dir / 'settings.json'
        self.temporary = self.data_dir / 'temp'
        self.warnings = []
        self.data_dir.mkdir(parents=True, exist_ok=True)

        first_launch = not self.preferences_file.exists()
        self.preferences = self._load_preferences()
        self.active_projects = self._available_folder(PROJECTS)
        self.next_projects = self.active_projects
        self.active_exports = self._available_folder(EXPORTS)
        self.project = WorkspacePaths(self.active_projects / 'current_project')
        self._validate_workspace(self.project)
        if first_launch:
            self._copy_legacy_project()
        self.project.create()
        if first_launch:
            write_json(self.preferences_file, {})

    def _outside_installation(self, path):
        path = Path(path).expanduser()
        if not path.is_absolute():
            raise ValueError('Укажите полный путь к папке.')
        path = path.resolve()
        if path.is_relative_to(self.installation):
            raise ValueError('Выберите папку за пределами установки SigurMark.')
        return path

    def _validate_workspace(self, workspace):
        for path in (workspace.project, workspace.workspace, workspace.video,
                     workspace.frames, workspace.crops, workspace.annotations, workspace.database):
            if not self._outside_installation(path).is_relative_to(workspace.project):
                raise ValueError('Файл проекта указывает за пределы его папки.')

    def _load_preferences(self):
        try:
            settings = json.loads(self.preferences_file.read_text(encoding='utf-8'))
            if not isinstance(settings, dict):
                raise ValueError('Expected settings object')
            return {key: value for key, value in settings.items()
                    if key in self.defaults and isinstance(value, str) and value}
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            self.warnings.append('Настройки папок не прочитались. Используются стандартные папки.')
            return {}

    def _folder(self, path, *, create):
        folder = self._outside_installation(path)
        if create:
            folder.mkdir(parents=True, exist_ok=True)
        if not folder.is_dir():
            raise ValueError(f'Папка недоступна: {folder}')
        with NamedTemporaryFile(dir=folder):
            pass
        return folder

    def _available_folder(self, key):
        configured = self.preferences.get(key)
        if configured:
            try:
                return self._folder(configured, create=False)
            except (OSError, ValueError):
                self.warnings.append(f'Нет доступа к выбранной папке: {configured}.')
        try:
            return self._folder(self.defaults[key], create=True)
        except (OSError, ValueError):
            fallback = self._fallback_folder(key)
            self.warnings.append(f'Стандартная папка недоступна. Сейчас используется {fallback}.')
            return self._folder(fallback, create=True)

    def _fallback_folder(self, key):
        return self.data_dir / ('projects' if key == PROJECTS else 'exports')

    def _copy_legacy_project(self):
        if self.project.project.exists():
            return

        from .projects.legacy import legacy_annotation, read_json_object
        from .projects.store import ProjectStore

        legacy = self.legacy_root / 'workspace'
        annotation = legacy_annotation(self.legacy_root)
        if annotation is not None:
            try:
                ProjectStore.validate_snapshot(read_json_object(annotation))
            except (OSError, ValueError):
                self.warnings.append('Старое сохранение не прочиталось. Исходный файл остался на месте.')
                annotation = None
        names = ('video', 'extracted_frames', 'crops')
        directories = [legacy / name for name in names
                       if (legacy / name).is_dir() and any((legacy / name).iterdir())]
        if not directories and annotation is None:
            return
        with TemporaryDirectory(dir=self.active_projects, prefix='.sigurmark-import-') as scratch:
            copy = WorkspacePaths(Path(scratch) / 'current_project')
            copy.create()
            for directory in directories:
                shutil.copytree(directory, copy.workspace / directory.name, dirs_exist_ok=True)
            if annotation is not None:
                shutil.copy2(annotation, copy.annotations)
            copy.project.rename(self.project.project)

    def update(self, changes):
        if not isinstance(changes, dict) or set(changes) - self.defaults.keys():
            raise ValueError('Некорректные настройки папок.')
        preferences = self.preferences.copy()
        folders = {}
        for key, value in changes.items():
            if value is not None and not isinstance(value, str):
                raise ValueError('Укажите полный путь к папке.')
            folder = self._folder(value or self.defaults[key], create=not value)
            if value:
                preferences[key] = str(folder)
            else:
                preferences.pop(key, None)
            folders[key] = folder
        next_projects = folders.get(PROJECTS, self.next_projects)
        next_exports = folders.get(EXPORTS, self.active_exports)
        self._validate_workspace(WorkspacePaths(next_projects / 'current_project'))
        if (next_exports.is_relative_to(next_projects / 'current_project')
                or next_exports.is_relative_to(self.project.project)):
            raise ValueError('Выберите папку экспорта вне рабочего каталога проекта.')
        write_json(self.preferences_file, preferences)
        self.preferences = preferences
        self.next_projects = next_projects
        self.active_exports = next_exports

    @staticmethod
    def _checked_appearance(value):
        required = {'theme', 'motion', 'labels', 'crosshair', 'thumbnails'}
        flags = required - {'theme'} | {'resume', 'confirmExclude', 'keepZoom', 'smooth', 'loop', 'preload'}
        choices = {
            'theme': ('light', 'dark', 'system'), 'language': ('ru', 'en'),
            'background': ('forest', 'black', 'gray'), 'zoomStep': (5, 15, 25),
            'stroke': (1, 1.5, 2, 3), 'fill': (0, 10, 25, 40),
            'fps': (1, 2, 5, 10, 15, 24, 30), 'keyLayout': ('both', 'en', 'ru'),
            'saveDelay': (250, 500, 1000, 2000), 'history': (20, 50, 100),
            'output': ('report', 'dataset'), 'document': ('pdf', 'txt'),
            'dataset': ('yolo', 'coco', 'voc'),
        }
        if (not isinstance(value, dict) or not required.issubset(value)
                or set(value) - flags - choices.keys() - {'hotkeys'}
                or any(type(value[key]) is not bool for key in flags.intersection(value))
                or any(type(value[k]) is bool or value[k] not in choices[k]
                       for k in choices.keys() & value.keys())):
            raise ValueError('Проверьте параметры интерфейса.')
        bindings = value.get('hotkeys', {})
        if not isinstance(bindings, dict) or len(bindings) > 24:
            raise ValueError('Проверьте сочетания клавиш.')
        for name, binding in bindings.items():
            if (not re.fullmatch(r'[a-zA-Z]{1,32}', name)
                    or not isinstance(binding, dict)
                    or binding.keys() != {'code', 'alt', 'ctrl', 'shift'}
                    or not isinstance(binding['code'], str)
                    or not re.fullmatch(r'[a-zA-Z0-9]{1,32}', binding['code'])
                    or any(type(binding[k]) is not bool for k in ('alt', 'ctrl', 'shift'))):
                raise ValueError('Проверьте сочетания клавиш.')
        return value

    def appearance(self):
        try:
            raw = (self.data_dir / 'appearance.json').read_text(encoding='utf-8')
            return self._checked_appearance(json.loads(raw))
        except (OSError, ValueError, RecursionError):
            return {}

    def save_appearance(self, value):
        write_json(self.data_dir / 'appearance.json', self._checked_appearance(value))

    def settings(self):
        return {
            'configured': self.preferences,
            'defaults': {key: str(path) for key, path in self.defaults.items()},
            'active': {PROJECTS: str(self.active_projects), EXPORTS: str(self.active_exports)},
            'project_restart_needed': self.next_projects != self.active_projects,
            'warnings': self.warnings,
        }

    def recent_projects(self, current):
        """Keep only display metadata. Never trust a history entry when opening a project."""
        file = self.data_dir / 'recent-projects.json'
        try:
            rows = json.loads(file.read_text(encoding='utf-8'))
        except (OSError, ValueError):
            rows = []
        path = str(self.active_projects)
        history = [row for row in (rows if isinstance(rows, list) else [])
                   if isinstance(row, dict) and isinstance(row.get('path'), str)
                   and isinstance(row.get('title'), str) and row['path'] != path][:11]
        title = current.get('title')
        if isinstance(title, str) and title.strip():
            row = {'path': path, 'title': title[:512], 'opened': int(time.time())}
            for key in ('count', 'position'):
                number = current.get(key)
                row[key] = number if type(number) is int and number >= 0 else 0
            write_json(file, [row, *history])
        return [{'available': (Path(row['path']) / 'current_project' / 'sigurmark_project.sqlite3').is_file(),
                 **row} for row in history]

    def select_project_folder(self, value):
        if not isinstance(value, str) or not value.strip():
            raise ValueError('Укажите полный путь к папке сохранённого проекта.')
        folder = self._outside_installation(value.strip())
        if folder.name == 'current_project' and (folder / 'sigurmark_project.sqlite3').is_file():
            folder = folder.parent
        workspace = WorkspacePaths(folder / 'current_project')
        self._validate_workspace(workspace)
        if not workspace.database.is_file():
            raise ValueError('В выбранной папке нет сохранённого проекта SigurMark.')
        from .projects.database import DATABASE_VERSION

        try:
            with closing(sqlite3.connect(workspace.database.as_uri() + '?mode=ro', uri=True)) as connection:
                version = connection.execute('PRAGMA user_version').fetchone()[0]
                table = connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project'").fetchone()
        except sqlite3.Error as error:
            raise ValueError('Не удалось прочитать файл проекта SigurMark.') from error
        if not table or not 1 <= version <= DATABASE_VERSION:
            raise ValueError('Эта версия файла проекта не поддерживается.')
        self.update({PROJECTS: str(folder)})
        return {'restart_needed': folder != self.active_projects}

    def export_destination(self, path):
        if not isinstance(path, str):
            raise ValueError('Укажите полный путь к файлу.')
        destination = self._outside_installation(path)
        if destination.is_relative_to(self.project.project):
            raise ValueError('Выберите путь вне рабочего каталога проекта.')
        return destination
