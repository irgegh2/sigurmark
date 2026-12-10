#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SigurMark (СигурМарк) 2.0 — Система интеллектуальной разметки и маркировки данных (СигурТех)
Local Backend Server, Video-to-Frames Pipeline, AI Threat/Weapon Detection,
Dossier Auto-Cropping & Strict Dataset Exporter (ZIP/RAR + PDF/TXT)
"""

import os
import sys

# Safe stdout/stderr fallback for Windows GUI / --noconsole mode
if sys.stdout is None:
    sys.stdout = open(os.devnull, 'w', encoding='utf-8')
if sys.stderr is None:
    sys.stderr = open(os.devnull, 'w', encoding='utf-8')

import json
import socket
import threading
import webbrowser
import mimetypes
import shutil
import subprocess
import time
from pathlib import Path
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote
from storage import Storage, write_json
from projects import ProjectConflict, ProjectStore
from media import VideoError, VideoFiles
from dossier import DossierExporter, ExportInputError
from inference import InferenceService
from jobs import ProjectJobs
from project_drafts import ProjectDrafts

# Determination of paths for script and PyInstaller frozen binary
if getattr(sys, 'frozen', False):
    BASE_DIR = sys._MEIPASS
    WORKING_DIR = os.path.dirname(sys.executable)
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
    WORKING_DIR = BASE_DIR

def resolve_asset_path(*rel_parts):
    """Returns path from WORKING_DIR or falls back to BASE_DIR (e.g. PyInstaller bundle)."""
    p = os.path.join(WORKING_DIR, *rel_parts)
    if not os.path.exists(p) and BASE_DIR != WORKING_DIR:
        alt = os.path.join(BASE_DIR, *rel_parts)
        if os.path.exists(alt):
            return alt
    return p

STATIC_DIR = resolve_asset_path("static")

def find_free_port(start_port=8765):
    for port in range(start_port, start_port + 50):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(('127.0.0.1', port))
                return port
        except OSError:
            continue
    return start_port

class SodoRequestHandler(SimpleHTTPRequestHandler):
    """Handles static files, video processing, AI detection, and dossier export."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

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
            self._send_json({'status': 'ok', 'app': 'SigurMark', 'company': 'SigurTech', 'version': '2.0.0'})
            return

        if path == '/api/storage':
            if self._allow_local_request():
                self._send_json(self.storage.settings())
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

        if path == '/api/demo':
            self._handle_demo_api()
            return

        if path == '/api/video/demo_load':
            self._run_job(self._handle_video_demo_load)
            return

        for prefix, directory in (('/extracted_frames/', self.storage.project.frames),
                                  ('/crops/', self.storage.project.crops)):
            if path.startswith(prefix):
                with self.projects.media_lock:
                    self._serve_file(directory / os.path.basename(path))
                return

        # Serve demo images
        if path.startswith('/demo_dataset/'):
            filename = os.path.basename(path)
            filepath = resolve_asset_path("demo_dataset", filename)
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
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            content_length = int(self.headers.get('Content-Length', 0))
            if content_length < 0:
                raise ValueError
        except ValueError:
            self._send_json({'status': 'error', 'message': 'Некорректный размер запроса.'}, 400)
            return

        if path == '/api/storage':
            self._run_job(self._handle_storage_update, content_length)
            return

        if path in ('/api/save_annotations', '/api/project/changes'):
            self._handle_project_save(content_length, incremental=path == '/api/project/changes')
            return
        
        # 1. Video Upload
        if path == '/api/video/upload':
            self._run_job(self._handle_video_upload, content_length)
            return

        # Read JSON body for other POST endpoints
        post_data = self.rfile.read(content_length)
        try:
            body = json.loads(post_data.decode('utf-8')) if post_data else {}
        except (UnicodeDecodeError, json.JSONDecodeError):
            body = None

        if not isinstance(body, dict):
            self._send_json({'status': 'error', 'message': 'Ожидается JSON-объект.'}, 400)
            return

        if path == '/api/project/draft':
            self._handle_project_draft(body)
            return

        # 2. Extract frames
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

        # 4. Purge empty frames
        if path == '/api/frames/purge_empty':
            self._handle_purge_empty(body)
            return

        # 5. Strict Dossier Export (ZIP / RAR + PDF / TXT)
        if path == '/api/export_dossier':
            self._run_job(self._handle_export_dossier, body)
            return

        self.send_error(404, "Endpoint not found")

    def _handle_project_save(self, content_length, *, incremental):
        if not self._allow_local_request():
            self._send_json({'message': 'Проект доступен из окна SigurMark.'}, 403)
            return
        if self.headers.get_content_type() != 'application/json' or content_length < 1:
            self._send_json({'message': 'Некорректные данные проекта.'}, 400)
            return
        try:
            data = json.loads(self.rfile.read(content_length))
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

    def _handle_storage_update(self, content_length):
        if not self._allow_local_request():
            self._send_json({'message': 'Настройки доступны из окна SigurMark.'}, 403)
            return
        if self.headers.get_content_type() != 'application/json' or not 1 <= content_length <= 16384:
            self._send_json({'message': 'Некорректные настройки папок.'}, 400)
            return
        try:
            self.storage.update(json.loads(self.rfile.read(content_length)))
            self._send_json(self.storage.settings())
        except (ValueError, OSError) as error:
            self._send_json({'message': str(error)}, 400)

    # --- Video Pipeline Handlers ---

    def _allow_video_replacement(self):
        if not self._allow_local_request():
            self._send_json({'status': 'error', 'message': 'Видео доступно из окна SigurMark.'}, 403)
            return False
        try:
            if not self.projects.has_annotations():
                return True
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось проверить сохранённый проект.'}, 500)
            return False
        self._send_json({'status': 'error', 'message': 'Сначала сбросьте текущий проект, чтобы заменить видео или кадры.'}, 409)
        return False

    def _handle_video_upload(self, content_length):
        if self._allow_video_replacement():
            filename = unquote(self.headers.get('X-File-Name', 'uploaded_video.mp4'))
            self._import_video(self.rfile, content_length, filename)

    def _handle_video_demo_load(self):
        if not self._allow_video_replacement():
            return
        demo_path = Path(resolve_asset_path('demo_video.mp4'))
        try:
            with demo_path.open('rb') as source:
                self._import_video(source, demo_path.stat().st_size, demo_path.name)
        except OSError:
            self._send_json({'status': 'error', 'message': 'Не удалось прочитать демо-видео.'}, 404)

    def _import_video(self, source, length, filename):
        try:
            with self.server.media.stage_upload(source, length, filename) as (staged, metadata):
                video, revision = self.projects.replace_video(staged, metadata)
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except VideoError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось сохранить видео в проекте.'}, 500)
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
        if not self._allow_video_replacement():
            return
        count = body.get('count', body.get('target_count', 'all'))
        try:
            source = self.projects.source_video()
            with self.server.media.stage_frames(source, count) as (frames, staged):
                revision = self.projects.save_extraction(frames, staged, source)
        except ProjectConflict as error:
            self._send_json({'status': 'error', 'message': str(error)}, 409)
        except VideoError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError):
            self._send_json({'status': 'error', 'message': 'Не удалось записать извлечённые кадры.'}, 500)
        else:
            self._send_json({'status': 'ok', 'total_extracted': len(frames),
                             'frames': frames, 'revision': revision})

    # --- AI Weapon & Threat Detection Handlers ---

    def _handle_ai_detect(self, body):
        frame_name = body.get('frame_name', '')
        try:
            result = self.server.inference.detect(frame_name)
        except ValueError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        else:
            if result is None:
                self._send_json({'status': 'error', 'message': f'Image {frame_name} not found'}, 404)
            else:
                self._send_json({'status': 'ok', 'result': result})

    def _handle_ai_detect_batch(self, body):
        try:
            results = self.server.inference.detect_batch(body.get('frame_names', []))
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

    def _handle_export_dossier(self, body):
        if not self._allow_local_request():
            self._send_json({'status': 'error', 'message': 'Экспорт доступен из окна SigurMark.'}, 403)
            return
        try:
            archive, result = self.server.exporter.create(body)
        except ExportInputError as error:
            self._send_json({'status': 'error', 'message': str(error)}, 400)
        except (OSError, ValueError) as error:
            self._send_json({'status': 'error', 'message': str(error)}, 500)
        else:
            self.server.downloads[archive.name] = archive
            self._send_json({**result, 'download_url': f'/downloads/{archive.name}'})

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
        demo_dir = resolve_asset_path("demo_dataset")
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

def create_server(port, data_dir=None):
    working = Path(WORKING_DIR)
    installation = next((path for path in (working, *working.parents)
                         if path.suffix.lower() == '.app'), working)
    storage = Storage(installation, data_dir, legacy_root=working)
    media = VideoFiles(storage.project)
    projects = ProjectStore(storage.project, resolve_asset_path('demo_dataset'), media)
    projects.recover_media()
    server = ThreadingHTTPServer(('127.0.0.1', port), SodoRequestHandler)
    server.storage = storage
    server.media = media
    server.projects = projects
    server.inference = InferenceService(storage.data_dir, resolve_asset_path('yolov8n.pt'),
                                        storage.project.frames, resolve_asset_path('demo_dataset'))
    server.jobs = ProjectJobs()
    server.drafts = ProjectDrafts(storage.data_dir, storage.project.project)
    server.exporter = DossierExporter(storage, server.projects, resolve_asset_path)
    server.downloads = {}
    return server

def main():
    import argparse
    parser = argparse.ArgumentParser(description="SigurMark — Система интеллектуальной разметки и маркировки данных (СигурТех)")
    parser.add_argument('--port', type=int, default=None, help="TCP порт сервера")
    parser.add_argument('--browser', action='store_true', help="Открыть в браузере")
    parser.add_argument('--no-gui', action='store_true', help="Headless режим")
    parser.add_argument('--data-dir', type=Path, help="Отдельный каталог настроек и данных")
    args = parser.parse_args()

    port = args.port if args.port is not None else find_free_port(8765)
    try:
        server = create_server(port, args.data_dir)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Не удалось запустить SigurMark. {error}\n")
    app_url = f"http://127.0.0.1:{server.server_port}/index.html"
    print(f"[*] SigurMark Server 2.0 (СигурТех) started at {app_url}")
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    if args.no_gui:
        print(f"[*] SigurMark запущен в фоновом режиме: {app_url}")
        try:
            server_thread.join()
        except KeyboardInterrupt:
            return

    use_webview = not args.browser
    if use_webview:
        try:
            import webview
            print("[*] Запуск нативного окна SigurMark (Desktop View)...")
            window = webview.create_window(
                title="SigurMark — Система разметки данных | СигурТех",
                url=app_url,
                width=1440,
                height=920,
                min_size=(1024, 700),
                background_color='#0c1017'
            )

            def choose_storage_directory(initial):
                dialog_type = webview.FileDialog.FOLDER if hasattr(webview, 'FileDialog') else webview.FOLDER_DIALOG
                directory = initial if isinstance(initial, str) and os.path.isdir(initial) else str(Path.home())
                selection = window.create_file_dialog(dialog_type, directory=directory)
                return selection[0] if selection else None

            def export_project_drafts(draft_ids):
                dialog_type = webview.FileDialog.SAVE if hasattr(webview, 'FileDialog') else webview.SAVE_DIALOG
                selection = window.create_file_dialog(dialog_type, save_filename='sigurmark-drafts.json')
                if not selection:
                    return False
                filename = selection if isinstance(selection, str) else selection[0]
                target = server.storage.export_destination(filename)
                drafts = [draft for draft in server.drafts.load() if draft['id'] in draft_ids]
                write_json(target, drafts)
                return True

            close_allowed = threading.Event()
            close_pending = threading.Event()

            def finish_close(saved):
                close_pending.clear()
                if saved is True:
                    close_allowed.set()
                    window.destroy()

            def save_before_close():
                try:
                    script = 'window.sodoApp?.finishProjectBeforeClose() ?? Promise.resolve(true)'
                    window.evaluate_js(script, callback=finish_close)
                except Exception as error:
                    print(f"[!] Не удалось выполнить сохранение перед закрытием: {error}")
                    close_pending.clear()

            def on_closing():
                if close_allowed.is_set() or not window.events.loaded.is_set():
                    return True
                if not close_pending.is_set():
                    close_pending.set()
                    threading.Thread(target=save_before_close, daemon=True).start()
                return False

            window.expose(choose_storage_directory, export_project_drafts)
            window.events.closing += on_closing
            webview.start(debug=False)
            return
        except Exception as e:
            print(f"[!] PyWebView недоступен ({e}), переключение на браузер...")

    print(f"[*] Открытие интерфейса в браузере: {app_url}")
    webbrowser.open(app_url)

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n[*] Завершение работы SigurMark...")

if __name__ == '__main__':
    main()
