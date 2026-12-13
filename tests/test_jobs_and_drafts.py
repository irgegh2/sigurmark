from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from io import BytesIO
import json
from pathlib import Path
import socket
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import Request, urlopen
from xml.etree import ElementTree
from zipfile import ZipFile

import cv2
import numpy as np
from PIL import Image

from app import create_server
from sigurmark.paths import DEMO_VIDEO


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
        data = body if isinstance(body, bytes) else json.dumps(body).encode() if body is not None else None
        headers = {'Content-Type': 'application/json', **(headers or {})}
        request = Request(f'http://127.0.0.1:{server.server_port}{path}', data, headers)
        try:
            with urlopen(request, timeout=3) as response:
                return response.status, json.load(response)
        except HTTPError as error:
            with error:
                return error.code, json.load(error)

    def test_reconnect_only_matching_missing_frame(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            data = self._image_bytes('green')
            _, uploaded = self._import_media(server, 'pallet.jpg', data)
            identity = uploaded['frame']['id']
            path = server.projects.frame_asset(uploaded['frame'])
            headers = {'Content-Type': 'application/octet-stream', 'X-Media-Kind': 'image',
                       'X-Missing-Frame': identity, 'X-File-Name': 'pallet.jpg',
                       'X-Project-Revision': uploaded['revision']}
            self.assertEqual(self.request(server, '/api/media/import', data, headers)[0], 409)
            path.unlink()
            self.assertEqual(self.request(server, '/api/media/import', self._image_bytes('red','PNG'), headers)[0], 409)
            self.assertFalse(path.exists())
            status, restored = self.request(server, '/api/media/import', data, headers)
            self.assertEqual(status, 200)
            self.assertEqual(restored['frame']['id'], identity)
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(len(server.projects.load()['project']['images']), 1)

    def test_recent_projects_use_the_active_path_and_skip_duplicates(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            for title in ['A', 'B']:
                status, result = self.request(server, '/api/project/recent',
                                              {'title': title, 'path': 'ignored', 'position': 1})
                self.assertEqual((status, result), (200, {'projects': []}))
            rows = json.loads((Path(directory) / 'recent-projects.json').read_text())
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['title'], 'B')
            self.assertEqual(rows[0]['path'], str(server.storage.active_projects))

    def test_stopped_extraction_keeps_first_batch_and_protects_existing_frames(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            _, demo = self.request(server, '/api/video/demo_load?scene=terminal')
            video = demo['video']
            source = server.projects.source_video()
            for attempt in range(2):
                def stopped():
                    return server.media.extraction_progress[0] == 2

                with server.media.stage_frames(source, 8, stopped) as (frames, staged):
                    self.assertEqual(len(frames), 2)
                    if attempt:
                        from sigurmark.projects.store import ProjectConflict
                        with self.assertRaises(ProjectConflict):
                            server.projects.add_extracted_frames(
                                frames, staged, video['source_id'], source, partial=True)
                    else:
                        server.projects.add_extracted_frames(frames, staged, video['source_id'], source, partial=True)
                        first = frames[0]['id']
                self.assertEqual(server.projects.load()['project']['images'][0]['id'], first)

            last = server.projects.load()['project']['images'][-1]['id']
            status, state = self.request(server, '/api/project/changes', {
                'revision': server.projects.load()['revision'], 'requestId': 'keep-resumed-note',
                'frames': [{'id': first, 'changes': {'user_notes': 'Старт'}}],
            })
            self.assertEqual(status, 200)
            status, resumed = self.request(server, '/api/video/extract', {
                'count': 8, 'source_id': video['source_id'], 'resume_after': last, 'revision': state['revision']})
            self.assertEqual(status, 200, resumed)
            self.assertEqual(resumed['total_extracted'], 6)
            self.assertEqual(resumed['frames'][0]['user_notes'], 'Старт')
            self.assertEqual(len({f['frame_idx'] for f in resumed['frames']}), 8)
            self.assertTrue(all(server.projects.frame_asset(f).is_file() for f in resumed['frames']))

    def test_only_matching_export_can_stop_and_it_does_not_publish_an_archive(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            _, image = self._import_media(server, 'pallet.jpg', self._image_bytes('green'))
            started, release = Event(), Event()
            tracked = server.exporter._tracked

            def pause(frames):
                started.set()
                release.wait(timeout=2)
                yield from tracked(frames)

            server.exporter._tracked = pause
            payload = {'mode': 'dataset', 'job': 'archive', 'revision': image['revision'],
                       'frame_ids': [image['frame']['id']]}
            with ThreadPoolExecutor(1) as pool:
                result = pool.submit(self.request, server, '/api/export', payload)
                self.assertTrue(started.wait(timeout=2))
                for job, expected in [('wrong', False), ('archive', True)]:
                    self.assertEqual(self.request(server, '/api/export/cancel', {'job': job})[1],
                                     {'cancelled': expected})
                release.set()
                self.assertEqual(result.result(), (200, {'cancelled': True}))
            self.assertFalse(list(server.storage.active_exports.glob('*.zip')))

    def test_video_preview_and_extraction_progress(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            status, data = self.request(server, '/api/video/demo_load?scene=terminal')
            self.assertEqual(status, 200)
            video = data['video']
            self.assertEqual(video['total_frames'], 96)
            identity = quote(video['source_id'], safe='')
            base = f'http://127.0.0.1:{server.server_port}'
            with urlopen(f'{base}/video-preview/{identity}', timeout=3) as response:
                self.assertEqual(response.headers.get_content_type(), 'image/jpeg')
                with Image.open(BytesIO(response.read())) as preview:
                    self.assertLessEqual(preview.width, 490)
                    self.assertLessEqual(preview.height, 276)
            with self.assertRaises(HTTPError) as error:
                urlopen(f'{base}/video-preview/unknown', timeout=3)
            self.assertEqual(error.exception.code, 404)
            with server.media.stage_frames(server.projects.source_video(), 3):
                self.assertEqual(self.request(server, '/api/video/progress')[1], {'done': 3, 'total': 3})
            self.assertEqual(self.request(server, '/api/video/progress')[1], {'done': 0, 'total': 0})

    def test_timeline_thumbnail_does_not_replace_original(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            upload = BytesIO()
            Image.new('RGB', (1600, 900), '#185b4a').save(upload, 'PNG')
            original = upload.getvalue()
            status, data = self.request(server, '/api/media/import', original, {
                'Content-Type': 'application/octet-stream', 'X-Media-Kind': 'image', 'X-File-Name': 'terminal.png',
            })
            self.assertEqual(status, 200)
            identity = quote(data['frame']['id'], safe='')
            base = f'http://127.0.0.1:{server.server_port}'
            with urlopen(f'{base}/thumbnails/{identity}', timeout=3) as response:
                self.assertEqual(response.headers.get_content_type(), 'image/jpeg')
                with Image.open(BytesIO(response.read())) as thumbnail:
                    self.assertEqual(thumbnail.size, (192, 108))
            with urlopen(f'{base}/frames/{identity}', timeout=3) as response:
                self.assertEqual(response.read(), original)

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

    def _import_media(self, server, filename, data, kind='image', relative=None, revision=None):
        headers = {'Content-Type': 'application/octet-stream', 'X-Media-Kind': kind,
                   'X-File-Name': quote(filename), 'X-Relative-Path': quote(relative or filename),
                   'X-Project-Revision': revision or ''}
        return self.request(server, '/api/media/import', data, headers)

    @staticmethod
    def _image_bytes(color, image_format='JPEG'):
        output = BytesIO()
        Image.new('RGB', (32, 24), color).save(output, image_format)
        return output.getvalue()

    @staticmethod
    def _read_asset(server, url):
        with urlopen(f'http://127.0.0.1:{server.server_port}{url}', timeout=3) as response:
            return response.read()

    def test_same_named_images_survive_restart_and_export_from_distinct_sources(self):
        image_a = self._image_bytes('red')
        image_b = self._image_bytes('blue')
        with TemporaryDirectory() as directory:
            data_dir = Path(directory)
            with self.server(data_dir) as server:
                _, first = self._import_media(server, 'кадр.jpg', image_a, relative='Первая/кадр.jpg')
                _, second = self._import_media(server, 'кадр.jpg', image_b, relative='Вторая/кадр.jpg',
                                               revision=first['revision'])
                self.assertNotEqual(first['frame']['id'], second['frame']['id'])
                self.assertEqual(self.request(server, '/api/project/changes', {
                    'revision': second['revision'], 'requestId': 'keep-note',
                    'frames': [{'id': first['frame']['id'], 'changes': {'user_notes': 'Первая заметка'}}],
                })[0], 200)

            with self.server(data_dir) as server:
                _, state = self.request(server, '/api/project')
                frames = state['project']['images']
                self.assertEqual([frame['display_path'] for frame in frames], ['Первая/кадр.jpg', 'Вторая/кадр.jpg'])
                self.assertEqual(frames[0]['user_notes'], 'Первая заметка')
                self.assertEqual(self._read_asset(server, frames[0]['url']), image_a)
                self.assertEqual(self._read_asset(server, frames[1]['url']), image_b)
                server.inference.detect_image = lambda path: {'asset': path.read_bytes()[0:64].hex()}
                _, results = self.request(server, '/api/ai/detect_batch', {'frame_ids': [frame['id'] for frame in frames]})
                self.assertEqual(set(results['results']), {frame['id'] for frame in frames})
                _, exported = self.request(server, '/api/export_dossier', {'frames': frames, 'doc_format': 'txt'})
                with ZipFile(exported['saved_to']) as archive:
                    self.assertEqual(set(archive.namelist()), {'1.jpg', '2.jpg', '1.txt', '2.txt'})
                    with Image.open(BytesIO(archive.read('1.jpg'))) as first_image:
                        a = first_image.getpixel((0, 0))
                    with Image.open(BytesIO(archive.read('2.jpg'))) as second_image:
                        b = second_image.getpixel((0, 0))
                    self.assertGreater(a[0], a[2])
                    self.assertGreater(b[2], b[0])

    def test_auto_proposals_reject_stale_geometry_and_never_change_project(self):
        started = Event()
        finish = Event()
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            _, imported = self._import_media(server, 'кадр.jpg', self._image_bytes('red'))
            identity = imported['frame']['id']
            self.assertFalse(self.request(server, '/api/ai/capabilities')[1]['available'])
            self.assertEqual(self.request(server, '/api/ai/proposals', {'frame_id': identity})[0], 422)

            def detect(_):
                started.set()
                if not finish.wait(3):
                    raise AssertionError('Prediction timed out.')
                return {'shapes': [], 'model': {'source': 'Test', 'version': 'demo'}}

            server.inference.detect_image = detect
            with ThreadPoolExecutor() as pool:
                running = pool.submit(self.request, server, '/api/ai/proposals', {'frame_id': identity})
                try:
                    self.assertTrue(started.wait(2))
                    changes = {'shapes': [{'id': 'manual', 'type': 'bbox'}], 'user_notes': 'Ручная заметка'}
                    response, _ = self.request(server, '/api/project/changes', {
                        'revision': imported['revision'], 'frames': [{'id': identity, 'changes': changes}],
                    })
                    self.assertEqual(response, 200)
                finally:
                    finish.set()
                self.assertEqual(running.result()[0], 409)
            status, result = self.request(server, '/api/ai/proposals', {'frame_id': identity})
            self.assertEqual(status, 200)
            self.assertEqual(result['frame_id'], identity)
            self.assertEqual(len(result['frame_version']), 64)
            self.assertEqual(result['proposals'], [])
            frame = server.projects.load()['project']['images'][0]
            self.assertEqual(frame['shapes'], changes['shapes'])
            self.assertNotIn('automation', frame)

    def test_report_and_dataset_use_saved_selection_originals_and_confirmed_shapes(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            first = self._image_bytes('red', 'PNG')
            second = self._image_bytes('blue', 'PNG')
            _, a = self._import_media(server, 'кадр.png', first, relative='А/кадр.png')
            _, b = self._import_media(server, 'кадр.png', second, relative='Б/кадр.png', revision=a['revision'])
            identity, other = a['frame']['id'], b['frame']['id']
            palette = [{'id': 'empty', 'name': 'Пустой класс'}, {'id': 'manual', 'name': 'Треугольник'}]
            mark = {'id': 'manual-shape', 'type': 'polygon', 'classId': 'manual',
                    'points': [{'x': 2, 'y': 3}, {'x': 22, 'y': 3}, {'x': 2, 'y': 13}]}
            status, change = self.request(server, '/api/project/changes', {
                'revision': b['revision'], 'classes': palette, 'activeClassId': 'manual',
                'frames': [{'id': identity, 'changes': {
                    'shapes': [mark, {'id': 'shape_ai_old', 'type': 'bbox', 'className': 'Старый вывод',
                                      'x': 0, 'y': 0, 'width': 5, 'height': 9, 'confidence': .88}],
                    'summary': 'Опасность из старой эвристики',
                    'threat_status': 'threat', 'user_notes': 'Заметка на кириллице',
                    'automation': {'status': 'reviewed', 'proposals': []},
                }}],
            })
            self.assertEqual(status, 200)
            params = {'mode': 'dataset', 'frame_ids': [identity, other], 'revision': change['revision']}
            self.assertEqual(self.request(server, '/api/export', {**params, 'revision': b['revision']})[0], 409)
            for kind in ('coco', 'yolo', 'voc'):
                with self.subTest(format=kind):
                    status, result = self.request(server, '/api/export', {**params, 'dataset_format': kind})
                    self.assertEqual(status, 200, result)
                    self.assertEqual(result['exported'], 2)
                    self.assertEqual(result['archive_format'], 'zip')
                    self.assertTrue(result['warnings'])
                    binary = self._read_asset(server, result['download_url'])
                    with ZipFile(BytesIO(binary)) as archive:
                        self.assertIsNone(archive.testzip())
                        manifest = json.loads(archive.read('manifest.json'))
                        names = [entry['file_name'] for entry in manifest['frames']]
                        self.assertEqual(len(set(names)), 2)
                        self.assertEqual([archive.read(name) for name in names], [first, second])
                        if kind == 'coco':
                            coco = json.loads(archive.read('annotations/instances.json'))
                            self.assertEqual(len(coco['annotations']), 1)
                            self.assertEqual(coco['annotations'][0]['bbox'], [2, 3, 20, 10])
                            self.assertEqual(coco['annotations'][0]['area'], 100)
                            self.assertEqual(coco['annotations'][0]['segmentation'], [[2, 3, 22, 3, 2, 13]])
                        elif kind == 'yolo':
                            row = archive.read('labels/000001-кадр.txt').decode().split()
                            self.assertEqual(row[0], '1')
                            self.assertEqual(len(row), 7)
                            self.assertAlmostEqual(float(row[1]), 2/32)
                            self.assertEqual(archive.read('labels/000002-кадр.txt'), b'')
                        else:
                            xml = ElementTree.fromstring(archive.read('Annotations/000001-кадр.xml'))
                            self.assertEqual(xml.findtext('object/name'), 'Треугольник')
                            self.assertEqual(xml.findtext('object/bndbox/xmin'), '3')
                            self.assertEqual(xml.findtext('object/bndbox/xmax'), '22')
                            self.assertIn('Annotations/polygons.json', archive.namelist())
            gone = server.projects.resolve_frames([other])[other]
            gone.unlink()
            status, report = self.request(server, '/api/export', {
                **params, 'mode': 'report', 'doc_format': 'txt', 'include_video': False,
            })
            self.assertEqual(status, 200, report)
            self.assertEqual(report['exported'], 1)
            self.assertTrue(any('Б/кадр.png' in message for message in report['warnings']))
            with ZipFile(report['saved_to']) as archive:
                self.assertEqual(set(archive.namelist()), {'1.jpg', '1.txt', 'manifest.json'})
                text = archive.read('1.txt').decode()
                self.assertIn('Заметка на кириллице', text)
                self.assertIn('Проверено человеком', text)
                self.assertIn('Треугольник', text)
                self.assertNotIn('Опасность из старой эвристики', text)
                self.assertNotIn('Старый вывод', text)
            self.assertEqual(list(server.storage.active_exports.glob('.sigurmark-*')), [])

    def test_reextraction_preserves_review_and_pending_proposals_on_frames_without_shapes(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            status, imported = self.request(server, '/api/video/demo_load')
            self.assertEqual(status, 200, imported)
            source = imported['video']['source_id']
            status, extracted = self.request(server, '/api/video/extract', {
                'count': 2, 'revision': imported['revision'], 'source_id': source,
            })
            self.assertEqual(status, 200, extracted)
            revision = extracted['revision']
            frame = extracted['frames'][0]['id']
            states = (
                {'status': 'reviewed', 'proposals': []},
                {'status': 'proposals', 'proposals': [{'id': 'suggestion', 'type': 'bbox'}]},
                {'status': 'error', 'proposals': [{'id': 'earlier-suggestion', 'type': 'bbox'}]},
            )
            for automation in states:
                status, saved = self.request(server, '/api/project/changes', {
                    'revision': revision, 'frames': [{'id': frame, 'changes': {'automation': automation}}],
                })
                self.assertEqual(status, 200, saved)
                revision = saved['revision']
                status, error = self.request(server, '/api/video/extract', {
                    'count': 1, 'revision': revision, 'source_id': source,
                })
                self.assertEqual(status, 409, error)
                saved_frame = server.projects.load()['project']['images'][0]
                self.assertEqual(saved_frame['id'], frame)
                self.assertFalse(saved_frame['shapes'])
                self.assertEqual(saved_frame['automation'], automation)
            status, saved = self.request(server, '/api/project/changes', {
                'revision': revision, 'frames': [{'id': frame, 'changes': {'automation': None}}],
            })
            self.assertEqual(status, 200, saved)
            status, replacement = self.request(server, '/api/video/extract', {
                'count': 1, 'revision': saved['revision'], 'source_id': source,
            })
            self.assertEqual(status, 200, replacement)
            self.assertNotEqual(replacement['frames'][0]['id'], frame)

    def test_mixed_video_sources_keep_annotations_and_archive_the_correct_original(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            sample = root / 'видео.avi'
            writer = cv2.VideoWriter(str(sample), cv2.VideoWriter_fourcc(*'MJPG'), 10, (64, 48))
            self.assertTrue(writer.isOpened())
            try:
                for _ in range(5):
                    writer.write(np.full((48, 64, 3), (255, 0, 0), dtype=np.uint8))
            finally:
                writer.release()
            with self.server(root / 'data') as server:
                _, first = self._import_media(server, 'Ролик.mp4', DEMO_VIDEO.read_bytes(), 'video')
                first_id = first['video']['source_id']
                _, extracted = self.request(server, '/api/video/extract', {
                    'count': 1, 'source_id': first_id, 'revision': first['revision']})
                frame_a, = extracted['frames']
                _, saved = self.request(server, '/api/project/changes', {
                    'revision': extracted['revision'], 'requestId': 'video-note',
                    'frames': [{'id': frame_a['id'], 'changes': {'user_notes': 'Из первого видео'}}],
                })
                _, second = self._import_media(server, 'Ролик.avi', sample.read_bytes(), 'video',
                                               revision=saved['revision'])
                second_id = second['video']['source_id']
                status, result = self.request(server, '/api/video/extract', {
                    'count': 1, 'source_id': second_id, 'revision': second['revision']})
                self.assertEqual(status, 200, result)
                self.assertEqual(result['total_extracted'], 1)
                a, b = result['frames']
                self.assertEqual([a['name'], b['name']], ['frame_0001.jpg', 'frame_0001.jpg'])
                self.assertEqual([a['source_id'], b['source_id']], [first_id, second_id])
                self.assertEqual(a['user_notes'], 'Из первого видео')
                self.assertNotEqual(self._read_asset(server, a['url']), self._read_asset(server, b['url']))
                status, _ = self.request(server, '/api/video/extract', {
                    'count': 1, 'source_id': first_id, 'revision': result['revision']})
                self.assertEqual(status, 409)
                _, selected = self.request(server, '/api/video/select', {
                    'source_id': first_id, 'revision': result['revision']})
                self.assertEqual(selected['video']['source_id'], first_id)
                _, export = self.request(server, '/api/export_dossier', {'frames': [b], 'doc_format': 'txt'})
                with ZipFile(export['saved_to']) as archive:
                    self.assertEqual(archive.read('source_video.avi'), sample.read_bytes())
                    self.assertNotIn('source_video.mp4', archive.namelist())
                _, export_all = self.request(server, '/api/export_dossier', {'frames': [a, b], 'doc_format': 'txt'})
                with ZipFile(export_all['saved_to']) as archive:
                    self.assertEqual(archive.read('source_video_1.mp4'), DEMO_VIDEO.read_bytes())
                    self.assertEqual(archive.read('source_video_2.avi'), sample.read_bytes())
                    self.assertEqual(json.loads(archive.read('sources.json')),
                                     {'1.jpg': 'source_video_1.mp4', '2.jpg': 'source_video_2.avi'})
                body = {'mode': 'report', 'frame_ids': [b['id']], 'doc_format': 'txt', 'revision': selected['revision']}
                for include_video in (True, False):
                    status, report = self.request(server, '/api/export', {**body, 'include_video': include_video})
                    self.assertEqual(status, 200, report)
                    with ZipFile(report['saved_to']) as archive:
                        if include_video:
                            self.assertEqual(archive.read('source_video.avi'), sample.read_bytes())
                        else:
                            self.assertFalse(any(name.startswith('source_video') for name in archive.namelist()))
                _, state = self.request(server, '/api/project')
                self.assertEqual(state['project']['video']['source_id'], first_id)
                self.assertEqual([video['source_id'] for video in state['project']['videos']], [first_id, second_id])

    def test_invalid_or_interrupted_upload_does_not_change_project(self):
        with TemporaryDirectory() as directory, self.server(Path(directory)) as server:
            image = self._image_bytes('gold', 'PNG')
            _, saved = self._import_media(server, 'Кадр.png', image)
            before = server.projects.load()
            for filename, payload, kind in (
                ('пустой.png', b'', 'image'), ('сломанный.jpg', b'<html>', 'image'),
                ('сломанный.mp4', b'not a video', 'video'),
            ):
                self.assertEqual(self._import_media(server, filename, payload, kind,
                                                   revision=saved['revision'])[0], 400)
            with socket.create_connection(('127.0.0.1', server.server_port), timeout=3) as connection:
                headers = ('POST /api/media/import HTTP/1.1\r\n'
                           f'Host: 127.0.0.1:{server.server_port}\r\n'
                           'X-Media-Kind: image\r\nX-File-Name: broken.png\r\n'
                           'Content-Length: 10000\r\nConnection: close\r\n\r\n')
                connection.sendall(headers.encode() + image)
                connection.shutdown(socket.SHUT_WR)
                with connection.makefile('rb') as response:
                    self.assertIn(b'400', response.readline())
                    self.assertIn('прервалась'.encode(), response.read())
            self.assertEqual(server.projects.load(), before)
            self.assertEqual(len(list(server.storage.project.frames.iterdir())), 1)
            self.assertEqual(list(server.storage.project.video.iterdir()), [])
            self.assertEqual(list(server.storage.project.workspace.glob('.image-*')), [])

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
