"""Limits and request shapes shared by the local HTTP routes."""

from dataclasses import dataclass
import json
from typing import BinaryIO, Literal


MIB = 1024 * 1024
MAX_VIDEO_BYTES = 16 * 1024 * MIB
JSON_LIMITS = {
    '/api/appearance': 4096,
    '/api/storage': 16 * 1024,
    '/api/project/draft': 128 * MIB,
    '/api/project/changes': 64 * MIB,
    '/api/save_annotations': 64 * MIB,
    '/api/project/migration': 64 * MIB,
    '/api/export_dossier': 64 * MIB,
    '/api/frames/purge_empty': 64 * MIB,
}


class RequestError(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def json_body(stream: BinaryIO, length: int, endpoint: str) -> dict:
    if length > JSON_LIMITS.get(endpoint, MIB):
        raise RequestError('Запрос превышает допустимый размер.', 413)
    if not length:
        return {}
    raw = stream.read(length)
    if len(raw) != length:
        raise RequestError('Запрос получен не полностью.')
    try:
        body = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as error:
        raise RequestError('Ожидается JSON-объект.') from error
    if not isinstance(body, dict):
        raise RequestError('Ожидается JSON-объект.')
    return body


def extraction_count(body: dict) -> int | Literal['all']:
    count = body.get('count', body.get('target_count', 'all'))
    if count == 'all':
        return 'all'
    if isinstance(count, str) and count.isascii() and count.isdigit() and len(count) <= 9:
        count = int(count)
    if isinstance(count, int) and not isinstance(count, bool) and count >= 1:
        return count
    raise RequestError('Укажите положительное число кадров или выберите «Все».')


def frame_names(body: dict) -> list[str]:
    names = body.get('frame_names', [])
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise RequestError('Ожидается список имён кадров.')
    return names


@dataclass(frozen=True)
class MigrationInput:
    path: str | None
    state: dict | None

    @classmethod
    def parse(cls, body: dict) -> 'MigrationInput':
        path, state = body.get('path'), body.get('state')
        if path is not None and not isinstance(path, str):
            raise RequestError('Укажите путь к старому проекту.')
        if state is not None and not isinstance(state, dict):
            raise RequestError('Некорректное сохранение старого проекта.')
        return cls(path, state)
