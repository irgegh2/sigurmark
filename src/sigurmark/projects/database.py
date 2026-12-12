"""SQLite storage for the active project's metadata and ordered frames."""

from contextlib import closing, contextmanager
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from uuid import uuid4


DATABASE_VERSION = 4


class ProjectDatabase:
    def __init__(self, path, read_legacy):
        self.path = path
        self.read_legacy = read_legacy

    @contextmanager
    def transaction(self, *, write=False):
        try:
            with closing(sqlite3.connect(self.path, isolation_level=None)) as connection:
                version = connection.execute('PRAGMA user_version').fetchone()[0]
                connection.execute('BEGIN IMMEDIATE' if write or version < DATABASE_VERSION else 'BEGIN')
                try:
                    version = connection.execute('PRAGMA user_version').fetchone()[0]
                    if version == 0:
                        self._initialize(connection)
                    elif version in (1, 2, 3):
                        self._backup_before_upgrade(version)
                        if version < 3:
                            legacy = self.read(connection)
                            if legacy is not None:
                                self.write(connection, legacy)
                        self._index_frames(connection)
                        connection.execute(f'PRAGMA user_version = {DATABASE_VERSION}')
                    elif version != DATABASE_VERSION:
                        raise ValueError('Версия базы проекта не поддерживается.')
                    yield connection
                    connection.commit()
                except Exception:
                    connection.rollback()
                    raise
        except sqlite3.Error as error:
            raise OSError('Не удалось открыть или записать базу проекта.') from error

    def _backup_before_upgrade(self, version):
        destination = self.path.with_name(f'{self.path.stem}.before-v{version}-upgrade.sqlite3')
        if destination.is_file():
            return
        with TemporaryDirectory(dir=self.path.parent, prefix='.db-backup-') as directory:
            copy = Path(directory) / destination.name
            with closing(sqlite3.connect(self.path)) as source, closing(sqlite3.connect(copy)) as backup:
                source.backup(backup)
            copy.replace(destination)

    def _initialize(self, connection):
        connection.execute('''
            CREATE TABLE project (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                payload TEXT NOT NULL
            )
        ''')
        connection.execute('''
            CREATE TABLE frames (
                frame_key TEXT PRIMARY KEY NOT NULL,
                position INTEGER NOT NULL,
                payload TEXT NOT NULL
            )
        ''')
        self._index_frames(connection)
        legacy = self.read_legacy()
        if legacy is not None:
            self.write(connection, legacy)
        connection.execute(f'PRAGMA user_version = {DATABASE_VERSION}')

    @staticmethod
    def _index_frames(connection):
        connection.execute('CREATE INDEX IF NOT EXISTS frame_position ON frames (position)')

    @staticmethod
    def append_frame(connection, frame):
        position = connection.execute('SELECT COALESCE(MAX(position), -1) + 1 FROM frames').fetchone()[0]
        payload = {**frame, 'sequence_idx': position + 1}
        connection.execute('INSERT INTO frames VALUES (?, ?, ?)',
                           (frame['id'], position, json.dumps(payload, ensure_ascii=False)))
        return payload

    @staticmethod
    def metadata(connection):
        row = connection.execute('SELECT payload FROM project WHERE id = 1').fetchone()
        return json.loads(row[0]) if row else None

    @classmethod
    def read(cls, connection):
        project = cls.metadata(connection)
        if project is None:
            return None
        project['images'] = [json.loads(payload) for (payload,) in connection.execute(
            'SELECT payload FROM frames ORDER BY position'
        )]
        return project

    @staticmethod
    def write_metadata(connection, metadata):
        connection.execute('''
            INSERT INTO project (id, payload) VALUES (1, ?)
            ON CONFLICT(id) DO UPDATE SET payload = excluded.payload
        ''', (json.dumps(metadata, ensure_ascii=False),))

    @staticmethod
    def frame(connection, frame_id):
        row = connection.execute('SELECT payload FROM frames WHERE frame_key = ?',
                                 (frame_id,)).fetchone()
        return json.loads(row[0]) if row else None

    @staticmethod
    def update_frame(connection, frame):
        payload = json.dumps(frame, ensure_ascii=False)
        connection.execute('UPDATE frames SET payload = ? WHERE frame_key = ? AND payload <> ?',
                           (payload, frame['id'], payload))

    @staticmethod
    def ensure_ids(records):
        used = set()
        normalized = []
        for record in records:
            if not isinstance(record, dict):
                raise ValueError('В проекте повреждены данные объекта, класса или кадра.')
            identity = record.get('id')
            if not isinstance(identity, str) or not identity or identity in used:
                identity = uuid4().hex
            used.add(identity)
            normalized.append({**record, 'id': identity})
        return normalized

    @classmethod
    def write(cls, connection, data):
        metadata = {key: value for key, value in data.items() if key != 'images'}
        metadata['project_id'] = metadata.get('project_id') or uuid4().hex
        if 'classes' in metadata:
            metadata['classes'] = cls.ensure_ids(metadata['classes'])
        video = metadata.get('video')
        if isinstance(video, dict) and not video.get('source_id') and isinstance(video.get('source_name'), str):
            metadata['video'] = {**video, 'source_id': Path(video['source_name']).stem}
        existing = {key for (key,) in connection.execute('SELECT frame_key FROM frames')}
        frames = cls.ensure_ids(data.get('images', []))
        used = {frame['id'] for frame in frames}
        rows = []
        for position, frame in enumerate(frames):
            original = data['images'][position]
            legacy_id = f"{original.get('source_kind', 'video')}:{original.get('name')}"
            if metadata.get('activeFrameId') == legacy_id and legacy_id not in used:
                metadata['activeFrameId'] = frame['id']
            if 'shapes' in frame:
                frame['shapes'] = cls.ensure_ids(frame['shapes'])
            rows.append((frame['id'], position, json.dumps(frame, ensure_ascii=False)))
        cls.write_metadata(connection, metadata)
        connection.executemany('DELETE FROM frames WHERE frame_key = ?',
                               ((key,) for key in existing - used))
        connection.executemany('''
            INSERT INTO frames (frame_key, position, payload) VALUES (?, ?, ?)
            ON CONFLICT(frame_key) DO UPDATE SET position = excluded.position, payload = excluded.payload
            WHERE frames.position <> excluded.position OR frames.payload <> excluded.payload
        ''', rows)
