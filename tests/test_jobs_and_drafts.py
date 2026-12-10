from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from app import create_server


class LocalServerTests(unittest.TestCase):
    @contextmanager
    def server(self, data_dir):
        with create_server(0, data_dir) as server:
            thread = Thread(target=server.serve_forever, kwargs={'poll_interval': .01})
            thread.start()
            try:
                yield server
            finally:
                server.shutdown()
                thread.join()

    @staticmethod
    def request(server, path, body=None, headers=None):
        data = json.dumps(body).encode() if body is not None else None
        headers = {'Content-Type': 'application/json', **(headers or {})}
        request = Request(f'http://127.0.0.1:{server.server_port}{path}', data, headers)
        try:
            with urlopen(request, timeout=3) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def test_long_job_allows_reads_and_autosave_but_rejects_competing_media_write(self):
        started = Event()
        finish = Event()
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            revision = server.projects.save({'images': [{'id': 'frame', 'name': 'frame.jpg'}]})

            def detect(_):
                started.set()
                if not finish.wait(3):
                    raise AssertionError('The running job did not finish in time')
                return {'shapes': []}

            server.inference.detect = detect
            with ThreadPoolExecutor() as pool:
                task = pool.submit(self.request, server, '/api/ai/detect', {'frame_name': 'frame.jpg'})
                try:
                    self.assertTrue(started.wait(3))
                    self.assertEqual(self.request(server, '/api/status')[0], 200)
                    self.assertEqual(self.request(server, '/api/project/reset', {})[0], 503)
                    self.assertEqual(self.request(server, '/api/project/changes', {
                        'revision': revision, 'requestId': 'save-while-busy',
                        'frames': [{'id': 'frame', 'changes': {'user_notes': 'Запись во время задания'}}],
                    })[0], 200)
                    self.assertFalse(task.done())
                finally:
                    finish.set()
                self.assertEqual(task.result(), (200, {'status': 'ok', 'result': {'shapes': []}}))
            self.assertEqual(server.projects.load()['project']['images'][0]['user_notes'],
                             'Запись во время задания')

    def test_single_and_batch_detection_keep_existing_response_shape(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            (server.storage.project.frames / 'frame.jpg').touch()
            server.inference.detect_image = lambda _image: {'shapes': []}
            self.assertEqual(self.request(server, '/api/ai/detect', {'frame_name': 'frame.jpg'}),
                             (200, {'status': 'ok', 'result': {'shapes': []}}))
            self.assertEqual(self.request(server, '/api/ai/detect_batch', {
                'frame_names': ['frame.jpg', 'missing.jpg'],
            }), (200, {'status': 'ok', 'results': {'frame.jpg': {'shapes': []}}}))
            self.assertEqual(self.request(server, '/api/ai/detect', {'frame_name': 'missing.jpg'})[0], 404)

    def test_rejects_bad_request_shapes_and_oversized_payload_before_reading(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            self.assertEqual(self.request(server, '/api/video/extract', {'count': False})[0], 400)
            self.assertEqual(self.request(server, '/api/ai/detect_batch', {'frame_names': [None]})[0], 400)
            self.assertEqual(self.request(server, '/api/project/migration', {'state': []})[0], 400)
            self.assertEqual(self.request(server, '/api/storage', {}, {'Content-Length': '16385'})[0], 413)
            self.assertEqual(self.request(server, '/api/video/upload', {}, {'Content-Length': str(17 * 1024**3)})[0],
                             413)

    def test_journal_survives_new_server_and_is_scoped_to_workspace(self):
        draft = {
            'id': 'd8f36eb0-6a0d-4a2d-b1ab-f1ce377ca293',
            'state': {'revision': None, 'request': None,
                      'pending': {'full': {'images': [], 'classes': []}, 'frames': []}},
        }
        with TemporaryDirectory() as directory:
            data_dir = Path(directory)
            with self.server(data_dir) as server:
                self.assertEqual(self.request(server, '/api/project/draft', draft)[0], 200)
                self.assertEqual(self.request(server, '/api/project/draft',
                                              headers={'Origin': 'http://example.test'})[0], 403)
            with self.server(data_dir) as server:
                self.assertEqual(self.request(server, '/api/project/draft'), (200, {'drafts': [draft]}))
                self.assertEqual(self.request(server, '/api/project/draft', {**draft, 'state': None})[0], 200)
                self.assertEqual(self.request(server, '/api/project/draft'), (200, {'drafts': []}))
                self.request(server, '/api/project/draft', draft)
                alternative = data_dir / 'other-projects'
                alternative.mkdir()
                self.assertEqual(self.request(server, '/api/storage', {'projects_dir': str(alternative)})[0], 200)
            with self.server(data_dir) as server:
                self.assertEqual(self.request(server, '/api/project/draft'), (200, {'drafts': []}))
