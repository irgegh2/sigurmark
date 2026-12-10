"""Read JSON from the formats supported by the legacy import."""

import json


LEGACY_NAMES = ('sigurmark_project.json', 'sodo_project.json')
SNAPSHOT_LIMIT = 64 * 1024 * 1024


def legacy_annotation(root):
    return next((root / name for name in LEGACY_NAMES if (root / name).is_file()), None)


def read_json_object(path, limit=SNAPSHOT_LIMIT):
    with path.open('rb') as source:
        payload = source.read(limit + 1)
    if len(payload) > limit:
        raise ValueError('Файл старого проекта слишком большой.')
    try:
        result = json.loads(payload)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError('Не удалось прочитать JSON старого проекта.') from error
    if not isinstance(result, dict):
        raise ValueError('Ожидается JSON старого проекта.')
    return result
