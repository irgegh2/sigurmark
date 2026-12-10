"""Recoverable autosave requests, scoped to a single workspace."""

import json
from hashlib import sha256
from threading import Lock
from uuid import UUID

from ..storage import write_json


class ProjectDrafts:
    def __init__(self, data_dir, workspace):
        key = sha256(str(workspace.resolve()).encode()).hexdigest()
        self.directory = data_dir / 'drafts' / key
        self.lock = Lock()

    def save(self, payload):
        if not isinstance(payload, dict) or not isinstance(payload.get('id'), str):
            raise ValueError('Некорректный черновик.')
        draft_id = UUID(payload['id'])
        path = self.directory / f'{draft_id}.json'
        state = payload.get('state')
        with self.lock:
            if state is None:
                path.unlink(missing_ok=True)
            elif self._valid_state(state):
                self.directory.mkdir(parents=True, exist_ok=True)
                write_json(path, {'id': str(draft_id), 'state': state}, sync=True)
            else:
                raise ValueError('Некорректный черновик.')

    def load(self):
        drafts = []
        with self.lock:
            for path in self._newest_first():
                try:
                    draft = json.loads(path.read_text(encoding='utf-8'))
                except FileNotFoundError:
                    continue
                if isinstance(draft, dict) and self._valid_state(draft.get('state')):
                    drafts.append(draft)
        return drafts

    @staticmethod
    def _valid_state(state):
        if not isinstance(state, dict) or 'revision' not in state:
            return False
        request = state.get('request')
        pending = state.get('pending')
        return bool(
            (request or pending)
            and (request is None or (
                isinstance(request, dict)
                and request.get('url') in ('/api/project/changes', '/api/save_annotations')
                and isinstance(request.get('data'), dict)
                and isinstance(request['data'].get('requestId'), str)
            ))
            and (pending is None or (
                isinstance(pending, dict)
                and isinstance(pending.get('frames'), list)
                and (pending.get('full') is None or isinstance(pending['full'], dict))
            ))
        )

    def _newest_first(self):
        files = []
        for path in self.directory.glob('*.json'):
            try:
                files.append((path.stat().st_mtime_ns, path))
            except FileNotFoundError:
                continue
        return [path for _, path in sorted(files, reverse=True)]
