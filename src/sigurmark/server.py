#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SigurMark (СигурМарк) 3.0 — Система интеллектуальной разметки и маркировки данных (СигурТех)
Local Backend Server, Video-to-Frames Pipeline, AI Threat/Weapon Detection,
Dossier Auto-Cropping & Strict Dataset Exporter (ZIP/RAR + PDF/TXT)
"""

import os
from threading import Event
import json
import mimetypes
import shutil
import subprocess
from pathlib import Path
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote
from .contracts import MAX_VIDEO_BYTES, MigrationInput, RequestError, extraction_count, frame_names, json_body
from .paths import BRANDING, DEMO_IMAGES, DEMO_VIDEO, WEB, installation_paths, model_asset
from .storage import Storage
from .projects.store import ProjectConflict, ProjectStore
from .services.media import MAX_IMAGE_BYTES, VideoError, VideoFiles, frame_thumbnail
from .services.exports import DossierExporter, ExportInputError, ExportCancelled
from .services.inference import InferenceError, InferenceService
from .services.jobs import ProjectJobs
from .projects.drafts import ProjectDrafts
from .projects.migration import LegacyMigration

class SodoRequestHandler(SimpleHTTPRequestHandler):
    """Handles static files, video processing, AI detection, and dossier export."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    @property
    def storage(self):
        return self.server.storage

    @property
    def projects(self):
        return self.server.projects

    def _allow_local_request(self):
        port = self.server.server_port
        hosts = (f'127.0.0.1:{port}', f'localhost:{port}')
        origin = self.headers.get('Origin')
        return (self.headers.get('Host') in hosts
                and (origin is None or origin == f"http://{self.headers['Host']}"))

    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def _run_job(self, handler, *args):
        if not self._allow_local_request():
            self._send_json({'status': 'error', 'message': 'Действие доступно из окна SigurMark.'}, 403)
            return
        if not self.server.jobs.run(handler, *args):
            self._send_json({'status': 'error',
                             'message': 'Дождитесь завершения текущей операции и повторите действие.'}, 503)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == '/api/status':
            self._send_json({'status': 'ok', 'app': 'SigurMark', 'company': 'SigurTech', 'version': '3.0.0'})
            return

        if path in ('/api/storage', '/api/appearance'):
            if self._allow_local_request():
                self._send_json(self.storage.settings() if path == '/api/storage' else self.storage.appearance())
            else:
                self._send_json({'message': 'Настройки доступны из окна SigurMark.'}, 403)
            return

        if path == '/api/project':
            if not self._allow_local_request():
                self._send_json({'message': 'Проект доступен из окна SigurMark.'}, 403)
                return
            try:
                self._send_json(self.projects.load())
            except (OSError, ValueError):
                self._send_json({'message': 'Не удалось прочитать файл проекта. Проверьте папку хранения.'}, 500)
            return

        if path == '/api/project/draft':
            self._handle_project_draft()
            return

        if path == '/api/ai/capabilities':
            self._send_json(self.server.inference.capabilities())
            return

        if path == '/api/export/capabilities':
            self._send_json({'rar': self.server.exporter.rar_available()})
            return

        if path == '/api/demo':
            self._handle_demo_api()
            return

        if path == '/api/video/demo_load':
            self._run_job(self._handle_video_demo_load, parse_qs(parsed.query).get('scene') == ['terminal'])
            return

        if path in ('/api/video/progress', '/api/export/progress'):
            if not self._allow_local_request():
                self.send_error(403)
                return
            progress = (self.server.exporter.progress if path == '/api/export/progress'
                        else self.server.media.extraction_progress)
            done, total = progress or (0, 0)
            self._send_json({'done': done, 'total': total})
            return

        if path.startswith(('/thumbnails/', '/video-preview/')):
            if not self._allow_local_request():
                self.send_error(403)
                return
            identity = path.split('/', 2)[2]
            video = path.startswith('/video-preview/')
            try:
                with self.projects.media_lock:
                    asset = (self.projects.video_source(identity)[1] if video else
                             self.projects.resolve_frames([identity]).get(identity))
                    if asset is None:
                        raise FileNotFoundError
                    stat = asset.stat()
                preview = self.server.media.video_preview if video else frame_thumbnail
                data = preview(asset, (stat.st_ino, stat.st_mtime_ns, stat.st_size))
            except (OSError, ValueError, VideoError):
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'image/jpeg')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if path.startswith('/frames/'):
            identity = path[len('/frames/'):]
            try:
                with self.projects.media_lock:
                    asset = self.projects.resolve_frames([identity]).get(identity)
                    if asset and asset.is_file():
                        self._serve_file(asset)
                    else:
                        self.send_error(404)
            except ValueError:
                self.send_error(404)
            return

        for prefix, directory in (('/extracted_frames/', self.storage.project.frames),
                                  ('/crops/', self.storage.project.crops)):
            if path.startswith(prefix):
                with self.projects.media_lock:
                    self._serve_file(directory / os.path.basename(path))
                return

        # Serve the same branding assets used by the build scripts.
        if path in ('/SigurMark.png', '/icon.png', '/icon.ico'):
            self._serve_file(BRANDING / path.lstrip('/'))
            return

        # Serve demo images
        if path.startswith('/demo_dataset/'):
            filename = os.path.basename(path)
            filepath = DEMO_IMAGES / filename
            if os.path.exists(filepath):
                self._serve_file(filepath)
                return

        # Serve export archives
        if path.startswith('/downloads/'):
            filename = os.path.basename(path)
            filepath = self.server.downloads.get(filename)
            if not self._allow_local_request():
                self.send_error(403)
            elif filepath is not None and filepath.is_file():
                self._serve_file(filepath, as_attachment=True)
            else:
                self.send_error(404)
            return

        # Fallback to static SPA files
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if not self._allow_local_request():
            self._send_json({'status': 'error', 'message': 'Действие доступно из окна SigurMark.'}, 403)
            return
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length < 0:
                raise ValueError
        except ValueError:
            self._send_json({'status': 'error', 'message': 'Некорректный размер запроса.'}, 400)
            return

        if path in ('/api/media/import', '/api/video/upload'):
            kind = 'video' if path == '/api/video/upload' else self.headers.get('X-Media-Kind')
            if kind not in ('image', 'video'):
                self._send_json({'status': 'error', 'message': 'Укажите тип файла.'}, 400)
            elif content_length > (MAX_IMAGE_BYTES if kind == 'image' else MAX_VIDEO_BYTES):
                size = '64 МиБ' if kind == 'image' else '16 ГиБ'
                self._send_json({'status': 'error', 'message': f'Файл превышает {size}.'}, 413)
            else:
                self._run_job(self._handle_media_import, kind, content_length)
            return

        try:
            body = json_body(self.rfile, content_length, path)
        except RequestError as error:
            self._send_json({'status': 'error', 'message': str(error)}, error.status)
            return

        if path == '/api/appearance':
            try:
                self.storage.save_appearance(body)
                self._send_json({'status': 'saved'})
            except ValueError as error:
                self._send_json({'message': str(error)}, 400)
            except OSError:
                self._send_json({'message': 'Не удалось сохранить параметры интерфейса.'}, 500)
            return

        if path == '/api/storage':
            self._run_job(self._handle_storage_update, body)
            return

        if path == '/api/project/recent':
            try:
                self._send_json({'projects': self.storage.recent_projects(body)})
            except (OSError, ValueError):
                self._send_json({'message': 'Не удалось прочитать список проектов.'}, 500)
            return

        if path in ('/api/video/cancel', '/api/export/cancel'):
            active = self.server.extraction if path == '/api/video/cancel' else self.server.exporter.active_job
            if active and active[0] and active[0] == body.get('job'):
                active[1].set()
                self._send_json({'cancelled': True})
            else:
                self._send_json({'cancelled': False})
            return

        if path == '/api/project/open':
            self._run_job(self._handle_project_open, body)
            return

        if path in ('/api/save_annotations', '/api/project/changes'):
            if not content_length or self.headers.get_content_type() != 'application/json':
                self._send_json({'message': 'Некорректные данные проекта.'}, 400)
            else:
                self._handle_project_save(body, incremental=path == '/api/project/changes')
            return

        if path in ('/api/project/migration', '/api/project/migration/relink', '/api/project/migration/activate'):
            self._run_job(self._handle_migration, path, body)
            return

        if path == '/api/project/draft':
            self._handle_project_draft(body)
            return

        # 2. Extract frames
        if path == '/api/video/select':
            self._run_job(self._handle_video_select, body)
            return

        if path == '/api/video/extract':
            self._run_job(self._handle_video_extract, body)
            return

        # Reset / Clear Project
        if path == '/api/project/reset':
            self._run_job(self._handle_project_reset, body)
            return

        # Choose export save path dialog
        if path == '/api/export_choose_path':
            self._handle_choose_save_path(body)
            return

        # 3. AI Detection
        if path == '/api/ai/detect':
            self._run_job(self._handle_ai_detect, body)
            return

        if path == '/api/ai/detect_batch':
            self._run_job(self._handle_ai_detect_batch, body)
            return

        if path == '/api/ai/proposals':
            self._run_job(self._handle_ai_proposals, body)
            return

        # 4. Purge empty frames
        if path == '/api/frames/purge_empty':
            self._handle_purge_empty(body)
            return

        # 5. Strict Dossier Export (ZIP / RAR + PDF / TXT)
        if path in ('/api/export_dossier', '/api/export'):
            self._run_job(self._handle_export_dossier, body, path == '/api/export')
            return

        self.send_error(404, "Endpoint not found")

    def _handle_project_save(self, data, *, incremental):
        try:
            if incremental:
                revision = self.projects.patch(data)
            else:
                revision = self.projects.save(data, require_revision=isinstance(data, dict) and 'revision' in data)
        except ProjectConflict as error:
            self._send_json({'message': str(error)}, 409)
        except ValueError as error:
            self._send_json({'message': str(error)}, 400)
        except OSError:
            self._send_json({'message': 'Не удалось записать проект. Проверьте папку хранения.'}, 500)
        else:
            self._send_json({'status': 'saved', 'revision': revision, 'file': str(self.storage.project.database)})

    def _handle_project_draft(self, body=None):
        if not self._allow_local_request():
            self._send_json({'message': 'Черновик доступен из окна SigurMark.'}, 403)
            return
        try:
            if body is None:
                self._send_json({'drafts': self.server.drafts.load()})
            else:
                self.server.drafts.save(body)
                self._send_json({'status': 'saved'})
        except ValueError:
            self._send_json({'message': 'Некорректные данные черновика.'}, 400)
        except OSError:
            self._send_json({'message': 'Не удалось прочитать или записать черновик.'}, 500)

    def _handle_storage_update(self, body):
        try:
            self.storage.update(body)
            self._send_json(self.storage.settings())
        except (ValueError, OSError) as error:
            self._send_json({'message': str(error)}, 400)

    def _handle_project_open(self, body):
        try:
            self._send_json(self.storage.select_project_folder(body.get('path')))
        except (ValueError, OSError) as error:
            self._send_json({'message': str(error)}, 400)

    def _handle_migration(self, path, body):
        migration = self.server.migration
        try:
            if path.endswith('/activate'):
                result = migration.activate(body.get('id'))
            elif path.endswith('/relink'):
                result = migration.relink(body.get('id'), body.get('path'))
            else:
                request = MigrationInput.parse(body)
                result = migration.import_copy(request.path, request.state)
        except ValueError as error:
            self._send_json({'message': str(error)}, 400)
        except OSError:
            self._send_json({'message': 'Не удалось прочитать или скопировать старый проект.'}, 500)
        else:
            self._send_json(result)

    # --- Video Pipeline Handlers ---

    def _import_revision(self):
        value = self.headers.get('X-Project-Revision')
        return {'revision': value or None} if value is not None else None

    def _handle_media_import(self, kind, content_length):
        filename = unquote(self.headers.get('X-File-Name', 'uploaded_video.mp4'))
        display_path = unquote(self.headers.get('X-Relative-Path', ''))[:2048]
        if kind == 'video':
            self._import_video(self.rfile, content_length, filename, self._import_revision(), display_path)
            return
        try:
            with self.server.media.stage_image(self.rfile, content_length, filename, display_path) as (staged, frame):
                identity = self.headers.get('X-Missing-Frame')
                if identity:
                    added, revision = self.projects.reconnect_image(
                        staged, frame, unquote(identity), self._import_revision())
                else:
                    added, revision = self.projects.add_image(staged, frame, self._import_revision())
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except VideoError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось сохранить изображение в проекте.'}, 500)
        else:
            self._send_json({'status': 'ok', 'frame': added, 'revision': revision})

    def _handle_video_demo_load(self, terminal=False):
        demo = DEMO_VIDEO.with_name('cargo-terminal.mp4') if terminal else DEMO_VIDEO
        name = 'Грузовой терминал.mp4' if terminal else demo.name
        try:
            with demo.open('rb') as source:
                self._import_video(source, demo.stat().st_size, name, self._import_revision())
        except OSError:
            self._send_json({'status': 'error', 'message': 'Не удалось прочитать демо-видео.'}, 404)

    def _import_video(self, source, length, filename, request, display_path=''):
        try:
            with self.server.media.stage_upload(source, length, filename) as (staged, metadata):
                if display_path:
                    metadata['display_path'] = display_path
                video, revision = self.projects.add_video(staged, metadata, request)
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except VideoError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось сохранить видео в проекте.'}, 500)
        else:
            self._send_json({'status': 'ok', 'video': video, 'revision': revision})

    def _handle_video_select(self, body):
        try:
            video, revision = self.projects.select_video(body.get('source_id'), body)
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except ValueError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except OSError:
            self._send_json({'status': 'error', 'message': 'Не удалось выбрать видео.'}, 500)
        else:
            self._send_json({'status': 'ok', 'video': video, 'revision': revision})

    def _handle_project_reset(self, body=None):
        if not self._allow_local_request():
            self._send_json({'message': 'Проект доступен из окна SigurMark.'}, 403)
            return
        try:
            revision = self.projects.reset(request=body)
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось сбросить рабочий проект.'}, 500)
        else:
            self._send_json({'status': 'ok', 'revision': revision})

    def _handle_choose_save_path(self, body):
        default_name = body.get('default_name', f"sigurmark_dataset_{int(time.time())}.zip")
        ext = body.get('format', 'zip').lower()
        chosen = None
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            chosen = filedialog.asksaveasfilename(
                title="Сохранить архив датасета SigurMark",
                initialfile=default_name,
                defaultextension=f".{ext}",
                filetypes=[(f"{ext.upper()} Архив", f"*.{ext}"), ("Все файлы", "*.*")]
            )
            root.destroy()
        except Exception as e:
            # Linux fallback if tkinter is not installed or X11/Wayland dialog fails
            if sys.platform.startswith("linux") or sys.platform == "darwin":
                if shutil.which("zenity"):
                    try:
                        cmd = [
                            "zenity", "--file-selection", "--save", "--confirm-overwrite",
                            f"--filename={default_name}", "--title=Сохранить архив датасета SigurMark"
                        ]
                        out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, timeout=45).decode('utf-8', errors='ignore').strip()
                        if out:
                            chosen = out
                    except Exception:
                        pass
                elif shutil.which("kdialog"):
                    try:
                        cmd = ["kdialog", "--getsavefilename", default_name, f"*.{ext} | {ext.upper()} Архив"]
                        out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, timeout=45).decode('utf-8', errors='ignore').strip()
                        if out:
                            chosen = out
                    except Exception:
                        pass
            if not chosen:
                print(f"[!] File dialog notice: {e}. Fallback to direct web download.")

        self._send_json({'status': 'ok', 'chosen_path': chosen if chosen else None})

    def _handle_video_extract(self, body):
        try:
            count = extraction_count(body)
            resume = body.get('resume_after')
            source_id, source = self.projects.video_source(body.get('source_id'), for_extraction=resume is None)
            after = self.projects.continuation_index(source_id, resume) if resume is not None else -1
            stop = Event()
            self.server.extraction = (body.get('job'), stop)
            with self.server.media.stage_frames(source, count, stop.is_set, after_index=after) as (frames, staged):
                self.server.extraction = None
                if not frames and stop.is_set():
                    self._send_json({'cancelled': True, 'total_extracted': 0})
                    return
                images, active, revision = self.projects.add_extracted_frames(
                    frames, staged, source_id, source, body if 'revision' in body else None,
                    partial=stop.is_set(), resume_after=resume)
        except RequestError as error:
            self._send_json({'status': 'error', 'message': str(error)}, error.status)
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except VideoError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось записать извлечённые кадры.'}, 500)
        else:
            self._send_json({'status': 'ok', 'total_extracted': len(frames),
                             'frames': images, 'activeFrameId': active, 'revision': revision,
                             'cancelled': stop.is_set(), 'last_frame': frames[-1]['id']})
        finally:
            self.server.extraction = None

    # --- AI Weapon & Threat Detection Handlers ---

    def _handle_ai_proposals(self, body):
        identity = body.get('frame_id')
        if not isinstance(identity, str) or not identity:
            self._send_json({'message': 'Укажите идентификатор кадра.'}, 400)
            return
        try:
            image, version = self.projects.proposal_input(identity)
            result = self.server.inference.detect_image(image)
            _, current = self.projects.proposal_input(identity)
            if version != current:
                raise ProjectConflict('Кадр изменился во время авторазметки.')
        except ProjectConflict as error:
            self._send_json({'message': str(error)}, 409)
        except InferenceError as error:
            self._send_json({'message': str(error)}, 422)
        except (OSError, ValueError):
            self._send_json({'message': 'Не удалось прочитать кадр для авторазметки.'}, 500)
        else:
            self._send_json({'frame_id': identity, 'frame_version': version,
                             'proposals': result['shapes'], 'model': result['model']})

    def _handle_ai_detect(self, body):
        frame_name = body.get('frame_name', '')
        try:
            frame_id = body.get('frame_id')
            if frame_id is None:
                result = self.server.inference.detect(frame_name)
            elif isinstance(frame_id, str):
                image = self.projects.resolve_frames([frame_id]).get(frame_id)
                result = self.server.inference.detect_image(image) if image and image.is_file() else None
            else:
                raise ValueError('Некорректный идентификатор кадра.')
        except InferenceError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 422)
        except ValueError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        else:
            if result is None:
                self._send_json({'status': 'error', 'message': f'Image {frame_name} not found'}, 404)
            else:
                self._send_json({'status': 'ok', 'result': result})

    def _handle_ai_detect_batch(self, body):
        try:
            if 'frame_ids' in body:
                ids = body['frame_ids']
                if not isinstance(ids, list) or not all(isinstance(item, str) for item in ids):
                    raise ValueError('Ожидается список идентификаторов кадров.')
                assets = self.projects.resolve_frames(ids)
                results = {identity: self.server.inference.detect_image(path)
                           for identity, path in assets.items() if path.is_file()}
            else:
                results = self.server.inference.detect_batch(frame_names(body))
        except InferenceError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 422)
        except ValueError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        else:
            self._send_json({'status': 'ok', 'results': results})

    # --- Frame Purging Handlers ---

    def _handle_purge_empty(self, body):
        frames = body.get('frames', [])
        kept_frames = [f for f in frames if f.get('shapes') and len(f['shapes']) > 0]

        for idx, f in enumerate(kept_frames, 1):
            f['sequence_idx'] = idx

        self._send_json({
            'status': 'ok',
            'purged_count': len(frames) - len(kept_frames),
            'remaining_count': len(kept_frames),
            'frames': kept_frames
        })

    def _handle_export_dossier(self, body, selected=False):
        if not self._allow_local_request():
            self._send_json({'status': 'error', 'message': 'Экспорт доступен из окна SigurMark.'}, 403)
            return
        try:
            method = self.server.exporter.create_selection if selected else self.server.exporter.create
            if selected:
                self.server.exporter.active_job = (body.get('job'), Event())
            archive, result = method(body)
        except ExportCancelled:
            self._send_json({'cancelled': True})
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except ExportInputError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError) as error:
            self._send_json({'status': 'error', 'message': str(error)}, 500)
        else:
            self.server.downloads[archive.name] = archive
            self._send_json({**result, 'download_url': f'/downloads/{archive.name}', 'bytes': archive.stat().st_size})
        finally:
            self.server.exporter.progress = None
            self.server.exporter.active_job = None

    # --- Helpers ---

    def _send_json(self, data, code=200):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _serve_file(self, filepath, as_attachment=False):
        try:
            source = open(filepath, 'rb')
        except OSError:
            self.send_error(404)
            return
        with source:
            mime_type, _ = mimetypes.guess_type(filepath)
            self.send_response(200)
            self.send_header('Content-Type', mime_type or 'application/octet-stream')
            self.send_header('Pragma', 'no-cache')
            self.send_header('Expires', '0')
            if as_attachment:
                fname = os.path.basename(filepath)
                self.send_header('Content-Disposition', f'attachment; filename="{fname}"')
            self.send_header('Content-Length', str(os.fstat(source.fileno()).st_size))
            self.end_headers()
            shutil.copyfileobj(source, self.wfile, length=64 * 1024)

    def _handle_demo_api(self):
        demo_dir = DEMO_IMAGES
        images = []
        if os.path.exists(demo_dir):
            for file in sorted(os.listdir(demo_dir)):
                if file.lower().endswith(('.jpg', '.jpeg', '.png', '.webp', '.bmp')):
                    images.append({
                        'name': file,
                        'url': f'/demo_dataset/{file}',
                        'shapes': []
                    })
        self._send_json({'status': 'ok', 'images': images})

def create_server(port, data_dir=None, *, legacy_root=None):
    installation, previous_root = installation_paths()
    storage = Storage(installation, data_dir, legacy_root=legacy_root or previous_root)
    media = VideoFiles(storage.project)
    projects = ProjectStore(storage.project, DEMO_IMAGES, media)
    projects.recover_media()
    server = ThreadingHTTPServer(('127.0.0.1', port), SodoRequestHandler)
    server.storage = storage
    server.media = media
    server.projects = projects
    server.inference = InferenceService(storage.data_dir, model_asset(),
                                        storage.project.frames, DEMO_IMAGES)
    server.jobs = ProjectJobs()
    server.drafts = ProjectDrafts(storage.data_dir, storage.project.project)
    server.migration = LegacyMigration(storage, DEMO_IMAGES)
    server.exporter = DossierExporter(storage, server.projects)
    server.extraction = None
    server.downloads = {}
    return server
