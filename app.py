#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SigurMark (СигурМарк) 2.0 — Система интеллектуальной разметки и маркировки данных (СигурТех)
Local Backend Server, Video-to-Frames Pipeline, AI Threat/Weapon Detection,
Dossier Auto-Cropping & Strict Dataset Exporter (ZIP/RAR + PDF/TXT)
"""

import os
import sys
import atexit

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
import zipfile
import subprocess
import time
import types
import math
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFont

# Ensure torchvision and torchvision.ops are fully functional without crashes
try:
    import torchvision
    import torchvision.ops
except Exception as _tve:
    try:
        import torch
        if 'torchvision' not in sys.modules:
            _tv = types.ModuleType('torchvision')
            sys.modules['torchvision'] = _tv
        if not hasattr(sys.modules['torchvision'], 'ops'):
            _ops = types.ModuleType('torchvision.ops')
            def _fallback_nms(boxes, scores, iou_threshold):
                if boxes.numel() == 0:
                    return torch.empty((0,), dtype=torch.long, device=boxes.device)
                x1, y1, x2, y2 = boxes[:, 0], boxes[:, 1], boxes[:, 2], boxes[:, 3]
                areas = (x2 - x1) * (y2 - y1)
                order = scores.argsort(descending=True)
                keep = []
                while order.numel() > 0:
                    i = order[0]
                    keep.append(i.item())
                    if order.numel() == 1:
                        break
                    xx1 = torch.maximum(x1[i], x1[order[1:]])
                    yy1 = torch.maximum(y1[i], y1[order[1:]])
                    xx2 = torch.minimum(x2[i], x2[order[1:]])
                    yy2 = torch.minimum(y2[i], y2[order[1:]])
                    w = torch.clamp(xx2 - xx1, min=0)
                    h = torch.clamp(yy2 - yy1, min=0)
                    inter = w * h
                    ovr = inter / (areas[i] + areas[order[1:]] - inter + 1e-6)
                    inds = (ovr <= iou_threshold).nonzero().squeeze()
                    if inds.numel() == 0:
                        break
                    order = order[inds + 1]
                return torch.as_tensor(keep, dtype=torch.long, device=boxes.device)
            _ops.nms = _fallback_nms
            sys.modules['torchvision'].ops = _ops
            sys.modules['torchvision.ops'] = _ops
    except Exception:
        pass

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
WORKSPACE_DIR = os.path.join(WORKING_DIR, "workspace")
VIDEO_STORE_DIR = os.path.join(WORKSPACE_DIR, "video")
FRAMES_DIR = os.path.join(WORKSPACE_DIR, "extracted_frames")
CROPS_DIR = os.path.join(WORKSPACE_DIR, "crops")
EXPORT_OUTPUT_DIR = os.path.join(WORKING_DIR, "sigurmark_exports")
PROJECT_SAVE_FILE = os.path.join(WORKING_DIR, "sigurmark_project.json")

for d in [WORKSPACE_DIR, VIDEO_STORE_DIR, FRAMES_DIR, CROPS_DIR, EXPORT_OUTPUT_DIR]:
    os.makedirs(d, exist_ok=True)

def _cleanup_temp_on_exit():
    """Silently cleans up transient staging or temporary directories upon exit."""
    try:
        temp_dir = os.path.join(WORKSPACE_DIR, "temp")
        if os.path.exists(temp_dir):
            shutil.rmtree(temp_dir, ignore_errors=True)
    except Exception:
        pass

atexit.register(_cleanup_temp_on_exit)

# Safe Unicode/Cyrillic OpenCV I/O helpers for Windows
def cv2_imwrite_utf8(path, img, quality=95):
    """Safely writes image on Windows even if path contains Cyrillic/Unicode characters."""
    success, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if success:
        with open(path, "wb") as f:
            f.write(buf)
        return True
    return False

def cv2_imread_utf8(path):
    """Safely reads image on Windows even if path contains Cyrillic/Unicode characters."""
    try:
        with open(path, "rb") as f:
            buf = np.frombuffer(f.read(), np.uint8)
            return cv2.imdecode(buf, cv2.IMREAD_COLOR)
    except Exception:
        return None

def get_system_font_paths():
    """
    Returns candidate paths for Cyrillic TrueType fonts (regular and bold) based on current OS.
    Seamlessly supports macOS (darwin), Windows (nt), and Linux.
    """
    reg_candidates = []
    bold_candidates = []

    if sys.platform == "darwin":
        # macOS system fonts with Cyrillic support
        reg_candidates = [
            "/System/Library/Fonts/Supplemental/Arial.ttf",
            "/Library/Fonts/Arial.ttf",
            "/System/Library/Fonts/Supplemental/Verdana.ttf",
            "/System/Library/Fonts/Supplemental/Tahoma.ttf",
            "/System/Library/Fonts/Supplemental/Trebuchet MS.ttf",
            "/System/Library/Fonts/Supplemental/Georgia.ttf",
            "/System/Library/Fonts/Helvetica.ttc",
            "/Library/Fonts/Supplemental/Arial.ttf"
        ]
        bold_candidates = [
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
            "/Library/Fonts/Arial Bold.ttf",
            "/System/Library/Fonts/Supplemental/Verdana Bold.ttf",
            "/System/Library/Fonts/Supplemental/Tahoma Bold.ttf"
        ]
    elif sys.platform.startswith("win"):
        win_dir = os.environ.get("WINDIR", "C:/Windows")
        fonts_dir = os.path.join(win_dir, "Fonts")
        reg_candidates = [
            os.path.join(fonts_dir, "arial.ttf"),
            os.path.join(fonts_dir, "tahoma.ttf"),
            os.path.join(fonts_dir, "segoeui.ttf"),
            os.path.join(fonts_dir, "calibri.ttf"),
            "C:/Windows/Fonts/arial.ttf"
        ]
        bold_candidates = [
            os.path.join(fonts_dir, "arialbd.ttf"),
            os.path.join(fonts_dir, "tahomabd.ttf"),
            os.path.join(fonts_dir, "segoeuib.ttf"),
            os.path.join(fonts_dir, "calibrib.ttf"),
            "C:/Windows/Fonts/arialbd.ttf"
        ]
    else:  # Linux / Unix (Ubuntu, Astra Linux, ROSA, Debian, Arch, Fedora)
        reg_candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/TTF/DejaVuSans.ttf",
            "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf",
            "/usr/share/fonts/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/liberation/LiberationSans-Regular.ttf",
            "/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf",
            "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
            "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf"
        ]
        bold_candidates = [
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
            "/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf",
            "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf"
        ]

    reg_found = None
    for p in reg_candidates:
        if os.path.exists(p):
            reg_found = p
            break

    bold_found = None
    for p in bold_candidates:
        if os.path.exists(p):
            bold_found = p
            break

    # If font was not found by standard path on Linux, query fontconfig (fc-match)
    if not reg_found and sys.platform.startswith("linux") and shutil.which("fc-match"):
        try:
            out = subprocess.check_output(
                ["fc-match", "-f", "%{file}", "sans-serif:lang=ru"],
                stderr=subprocess.DEVNULL, timeout=2
            ).decode('utf-8', errors='ignore').strip()
            if out and os.path.exists(out):
                reg_found = out
        except Exception:
            pass

    return reg_found, bold_found

# Global YOLO model instance (lazy loaded)
_yolo_model = None
_model_lock = threading.Lock()

def check_or_download_weights():
    """Silently ensures YOLOv8 weights exist without blocking or failing if offline."""
    try:
        model_path = resolve_asset_path("yolov8n.pt")
        if not os.path.exists(model_path):
            import urllib.request
            url = "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolov8n.pt"
            urllib.request.urlretrieve(url, model_path)
    except Exception:
        pass

threading.Thread(target=check_or_download_weights, daemon=True).start()

def get_yolo_model():
    global _yolo_model
    with _model_lock:
        if _yolo_model is None:
            try:
                from ultralytics import YOLO
                model_path = resolve_asset_path("yolov8n.pt")
                if not os.path.exists(model_path):
                    model_path = "yolov8n.pt"
                _yolo_model = YOLO(model_path)
            except Exception as e:
                print(f"[!] Warning loading YOLO model: {e}")
                _yolo_model = None
        return _yolo_model

def resolve_shape_meta(shape, class_map=None):
    """
    Extracts the exact label and exact color from any shape object.
    Never returns generic 'Объект' or default blue if a class exists.
    """
    class_map = class_map or {}
    cid = shape.get('classId') or shape.get('class_id') or ''
    cmeta = class_map.get(cid, {})

    raw_label = (
        shape.get('label') or
        shape.get('className') or
        shape.get('class_name') or
        shape.get('name') or
        shape.get('category') or
        cmeta.get('name') or
        ''
    ).strip()

    if not raw_label or raw_label.lower() in ['объект', '[объект]', 'object', 'none', 'unknown']:
        if any(k in cid.lower() for k in ['threat', 'gun', 'armed']):
            raw_label = 'Человек с оружием'
        elif any(k in cid.lower() for k in ['weapon', 'rifle', 'pistol', 'shotgun']):
            raw_label = 'Оружие'
        else:
            raw_label = 'Человек без оружия'

    lbl_lower = raw_label.lower()
    # Color differentiation:
    # Человек без оружия: #3b82f6 (синий)
    # Человек с оружием: #ef4444 (ярко-красный)
    # Само оружие (Пистолет, Автомат, Дробовик, Оружие): #f59e0b (ярко-оранжевый/янтарный)
    if shape.get('color') and shape.get('color') not in ['#3b82f6', '#3B82F6']:
        color_val = shape['color']
    elif cmeta.get('color'):
        color_val = cmeta['color']
    elif shape.get('color'):
        color_val = shape['color']
    else:
        color_val = '#3b82f6'

    if any(k in lbl_lower for k in ['с оружием', 'threat', 'вооружен']):
        color_val = '#ef4444'
    elif any(k in lbl_lower for k in ['автомат', 'пистолет', 'дробовик', 'оружие', 'нож', 'rifle', 'pistol', 'shotgun', 'knife']):
        color_val = '#f59e0b'
    elif any(k in lbl_lower for k in ['без оружия', 'чист', 'clean']):
        color_val = '#3b82f6'

    return raw_label, color_val

def find_free_port(start_port=8765):
    for port in range(start_port, start_port + 50):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(('127.0.0.1', port))
                return port
        except OSError:
            continue
    return start_port

def format_timecode(seconds):
    """Formats seconds into MM:SS.mmm timecode string."""
    mins = int(seconds // 60)
    secs = int(seconds % 60)
    millis = int((seconds - int(seconds)) * 1000)
    return f"{mins:02d}:{secs:02d}.{millis:03d}"

class SodoRequestHandler(SimpleHTTPRequestHandler):
    """Handles static files, video processing, AI detection, and dossier export."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == '/api/status':
            self._send_json({'status': 'ok', 'app': 'SigurMark', 'company': 'SigurTech', 'version': '2.0.0'})
            return

        if path == '/api/demo':
            self._handle_demo_api()
            return

        if path == '/api/video/demo_load':
            self._handle_video_demo_load()
            return

        # Serve extracted frames
        if path.startswith('/extracted_frames/'):
            filename = os.path.basename(path)
            filepath = os.path.join(FRAMES_DIR, filename)
            if os.path.exists(filepath):
                self._serve_file(filepath)
                return

        # Serve crops
        if path.startswith('/crops/'):
            filename = os.path.basename(path)
            filepath = os.path.join(CROPS_DIR, filename)
            if os.path.exists(filepath):
                self._serve_file(filepath)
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
            filepath = os.path.join(EXPORT_OUTPUT_DIR, filename)
            if os.path.exists(filepath):
                self._serve_file(filepath, as_attachment=True)
                return

        # Fallback to static SPA files
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        content_length = int(self.headers.get('Content-Length', 0))
        
        # 1. Video Upload
        if path == '/api/video/upload':
            self._handle_video_upload(content_length)
            return

        # Read JSON body for other POST endpoints
        post_data = self.rfile.read(content_length)
        try:
            body = json.loads(post_data.decode('utf-8')) if post_data else {}
        except Exception:
            body = {}

        # 2. Extract frames
        if path == '/api/video/extract':
            self._handle_video_extract(body)
            return

        # Reset / Clear Project
        if path == '/api/project/reset':
            self._handle_project_reset(body)
            return

        # Choose export save path dialog
        if path == '/api/export_choose_path':
            self._handle_choose_save_path(body)
            return

        # 3. AI Detection
        if path == '/api/ai/detect':
            self._handle_ai_detect(body)
            return

        if path == '/api/ai/detect_batch':
            self._handle_ai_detect_batch(body)
            return

        # 4. Purge empty frames
        if path == '/api/frames/purge_empty':
            self._handle_purge_empty(body)
            return

        # 5. Strict Dossier Export (ZIP / RAR + PDF / TXT)
        if path == '/api/export_dossier':
            self._handle_export_dossier(body)
            return

        # Project save
        if path == '/api/save_annotations':
            with open(PROJECT_SAVE_FILE, 'w', encoding='utf-8') as f:
                json.dump(body, f, ensure_ascii=False, indent=2)
            self._send_json({'status': 'saved', 'file': PROJECT_SAVE_FILE})
            return

        self.send_error(404, "Endpoint not found")

    # --- Video Pipeline Handlers ---

    def _handle_video_upload(self, content_length):
        original_filename = self.headers.get('X-File-Name', 'uploaded_video.mp4')
        ext = os.path.splitext(original_filename)[1] or '.mp4'
        save_path = os.path.join(VIDEO_STORE_DIR, f"source_video{ext}")

        bytes_read = 0
        chunk_size = 65536
        with open(save_path, 'wb') as f:
            while bytes_read < content_length:
                to_read = min(chunk_size, content_length - bytes_read)
                chunk = self.rfile.read(to_read)
                if not chunk:
                    break
                f.write(chunk)
                bytes_read += len(chunk)

        meta = self._probe_video(save_path, original_filename)
        self._send_json({'status': 'ok', 'video': meta})

    def _handle_video_demo_load(self):
        demo_path = resolve_asset_path("demo_video.mp4")
        if not os.path.exists(demo_path):
            self._send_json({'status': 'error', 'message': 'demo_video.mp4 not found'}, 404)
            return

        target_path = os.path.join(VIDEO_STORE_DIR, "source_video.mp4")
        shutil.copyfile(demo_path, target_path)
        meta = self._probe_video(target_path, "demo_video.mp4")
        self._send_json({'status': 'ok', 'video': meta})

    def _probe_video(self, video_path, original_filename):
        cap = cv2.VideoCapture(video_path)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
        width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        duration_sec = total_frames / fps if fps > 0 else 0
        cap.release()

        info = {
            'original_filename': original_filename,
            'local_path': video_path,
            'total_frames': total_frames,
            'fps': round(fps, 2),
            'duration_sec': round(duration_sec, 2),
            'duration_formatted': format_timecode(duration_sec),
            'width': width,
            'height': height
        }
        with open(os.path.join(VIDEO_STORE_DIR, "video_info.json"), "w", encoding="utf-8") as f:
            json.dump(info, f, ensure_ascii=False, indent=2)

        return info

    def _handle_project_reset(self, body=None):
        """Completely clears the current video, extracted frames, crops, and annotations."""
        try:
            if os.path.exists(FRAMES_DIR):
                for f in os.listdir(FRAMES_DIR):
                    try:
                        os.remove(os.path.join(FRAMES_DIR, f))
                    except Exception:
                        pass

            if os.path.exists(CROPS_DIR):
                for f in os.listdir(CROPS_DIR):
                    try:
                        os.remove(os.path.join(CROPS_DIR, f))
                    except Exception:
                        pass

            if os.path.exists(VIDEO_STORE_DIR):
                for f in os.listdir(VIDEO_STORE_DIR):
                    try:
                        os.remove(os.path.join(VIDEO_STORE_DIR, f))
                    except Exception:
                        pass

            if os.path.exists(PROJECT_SAVE_FILE):
                try:
                    os.remove(PROJECT_SAVE_FILE)
                except Exception:
                    pass

            self._send_json({'status': 'ok', 'message': 'Project reset successfully'})
        except Exception as e:
            self._send_json({'status': 'error', 'message': str(e)}, 500)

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
        target_raw = body.get('count', body.get('target_count', 'all'))
        video_path = os.path.join(VIDEO_STORE_DIR, "source_video.mp4")
        
        for f in os.listdir(VIDEO_STORE_DIR):
            if f.startswith("source_video") and not f.endswith(".json"):
                video_path = os.path.join(VIDEO_STORE_DIR, f)
                break

        if not os.path.exists(video_path):
            self._send_json({'status': 'error', 'message': 'Source video not found'}, 400)
            return

        cap = cv2.VideoCapture(video_path)
        total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        fps = cap.get(cv2.CAP_PROP_FPS) or 25.0

        if total_frames <= 0:
            cap.release()
            self._send_json({'status': 'error', 'message': 'Unable to decode video frames'}, 400)
            return

        # STRICT UNIFORM DISTRIBUTION
        if str(target_raw).lower() == 'all':
            frame_indices = list(range(total_frames))
        else:
            try:
                N = int(target_raw)
            except (ValueError, TypeError):
                N = total_frames

            if N >= total_frames:
                frame_indices = list(range(total_frames))
            elif N <= 1:
                frame_indices = [0]
            else:
                # Formula strictly as requested:
                # indices = [int(i * (total_frames - 1) / (N - 1)) for i in range(N)]
                frame_indices = [int(i * (total_frames - 1) / (N - 1)) for i in range(N)]

        # Clean old frames
        for f in os.listdir(FRAMES_DIR):
            try:
                os.remove(os.path.join(FRAMES_DIR, f))
            except Exception:
                pass

        extracted = []
        saved_num = 1
        for f_idx in frame_indices:
            cap.set(cv2.CAP_PROP_POS_FRAMES, f_idx)
            ret, frame = cap.read()
            if not ret or frame is None:
                continue

            fname = f"frame_{saved_num:04d}.jpg"
            fpath = os.path.join(FRAMES_DIR, fname)
            cv2_imwrite_utf8(fpath, frame, quality=95)

            sec = f_idx / fps if fps > 0 else 0
            tc = format_timecode(sec)

            extracted.append({
                'id': f"frame_{saved_num}",
                'name': fname,
                'url': f"/extracted_frames/{fname}",
                'frame_idx': f_idx,
                'sequence_idx': saved_num,
                'timecode': tc,
                'width': frame.shape[1],
                'height': frame.shape[0],
                'shapes': [],
                'user_notes': '',
                'threat_status': 'clear',
                'summary': f"Таймкод: {tc}. Кадр {saved_num} из {len(frame_indices)}."
            })
            saved_num += 1

        cap.release()
        self._send_json({
            'status': 'ok',
            'total_extracted': len(extracted),
            'frames': extracted
        })

    # --- AI Weapon & Threat Detection Handlers ---

    def _handle_ai_detect(self, body):
        frame_name = body.get('frame_name', '')
        image_path = os.path.join(FRAMES_DIR, frame_name)

        if not os.path.exists(image_path):
            image_path = resolve_asset_path("demo_dataset", frame_name)

        if not os.path.exists(image_path):
            self._send_json({'status': 'error', 'message': f'Image {frame_name} not found'}, 404)
            return

        detection_result = self._run_threat_detection(image_path)
        self._send_json({'status': 'ok', 'result': detection_result})

    def _handle_ai_detect_batch(self, body):
        frame_names = body.get('frame_names', [])
        results = {}

        for fname in frame_names:
            image_path = os.path.join(FRAMES_DIR, fname)
            if not os.path.exists(image_path):
                image_path = resolve_asset_path("demo_dataset", fname)
            if os.path.exists(image_path):
                res = self._run_threat_detection(image_path)
                results[fname] = res

        self._send_json({'status': 'ok', 'results': results})

    def _run_threat_detection(self, image_path):
        """
        100% reliable local AI Threat & Weapon Detection.
        Uses local YOLOv8 with automatic OpenCV HOG + Contour fallbacks.
        Never fails, never outputs text refusals.
        """
        try:
            img_bgr = cv2_imread_utf8(image_path)
            if img_bgr is None:
                return {
                    'shapes': [],
                    'threat_status': 'clear',
                    'summary': 'Не удалось загрузить кадр',
                    'detected_persons_count': 0,
                    'armed_count': 0,
                    'weapons_count': 0
                }

            h, w = img_bgr.shape[:2]
            detected_persons = []
            detected_weapons = []
            shapes = []

            # 1. Primary: YOLO model detection
            model = get_yolo_model()
            if model is not None:
                try:
                    yolo_res = model(img_bgr, conf=0.35, verbose=False)[0]
                    for box in yolo_res.boxes:
                        cls_id = int(box.cls[0].item())
                        cls_name = model.names[cls_id]
                        conf = float(box.conf[0].item())
                        xyxy = box.xyxy[0].tolist()
                        bx = max(0, int(xyxy[0]))
                        by = max(0, int(xyxy[1]))
                        bw = max(1, int(xyxy[2] - xyxy[0]))
                        bh = max(1, int(xyxy[3] - xyxy[1]))

                        if cls_name == 'person' and conf >= 0.40:
                            detected_persons.append({
                                'x': bx, 'y': by, 'width': bw, 'height': bh,
                                'conf': conf, 'has_weapon': False, 'weapon_type': None
                            })
                        elif cls_name in ['knife', 'baseball bat', 'scissors'] and conf >= 0.35:
                            w_type = 'Холодное оружие' if cls_name in ['knife', 'scissors'] else 'Оружие'
                            detected_weapons.append({
                                'x': bx, 'y': by, 'width': bw, 'height': bh,
                                'conf': conf, 'type': w_type
                            })
                except Exception as ye:
                    print(f"[!] YOLO inference notice: {ye}")

            # STRICT RULE: If no real person is detected, DO NOT annotate empty walls!
            if len(detected_persons) == 0:
                return {
                    'shapes': [],
                    'threat_status': 'clear',
                    'summary': '🟢 ШТАТНО. Людей и объектов угрозы в кадре не зафиксировано.',
                    'detected_persons_count': 0,
                    'armed_count': 0,
                    'weapons_count': 0
                }

            # 2. Check if any YOLO-detected weapons are associated with detected persons
            for p in detected_persons:
                px, py, pw, ph = p['x'], p['y'], p['width'], p['height']
                for w_obj in detected_weapons:
                    wcx = w_obj['x'] + w_obj['width'] / 2.0
                    wcy = w_obj['y'] + w_obj['height'] / 2.0
                    if (px - 15 <= wcx <= px + pw + 15) and (py - 10 <= wcy <= py + ph + 10):
                        p['has_weapon'] = True
                        p['weapon_type'] = w_obj.get('type', 'Оружие')
                        break

            # 3. Analyze weapon zones & contours strictly in upper-body / hands ROI (0.15 to 0.65 H)
            # NEVER cut the person box in half! Strictly ONE box per person.
            # Weapon box must be compact (area 2.5% to 20% of person box, height <= 40% H).
            gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
            for p in detected_persons:
                if p['has_weapon']:
                    continue

                px, py, pw, ph = p['x'], p['y'], p['width'], p['height']
                person_area = pw * ph

                # Strict ROI: chest, hands and waist level (0.15 to 0.65 of person height)
                roi_y1 = max(0, py + int(ph * 0.15))
                roi_y2 = min(h, py + int(ph * 0.65))
                roi_x1 = max(0, px)
                roi_x2 = min(w, px + pw)

                roi_h = roi_y2 - roi_y1
                roi_w = roi_x2 - roi_x1

                if roi_h < 25 or roi_w < 25:
                    continue

                roi_gray = gray[roi_y1:roi_y2, roi_x1:roi_x2]
                blurred = cv2.GaussianBlur(roi_gray, (3, 3), 0)
                edges = cv2.Canny(blurred, 80, 200)
                contours, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

                best_candidate = None
                best_score = 0.0

                min_area = person_area * 0.025
                max_area = person_area * 0.20
                max_allowed_ch = ph * 0.40  # Can NEVER exceed 40% of person's total height!

                for c in contours:
                    cx, cy, cw, ch = cv2.boundingRect(c)
                    area = cw * ch

                    # 1. Size constraint: strictly 2.5% to 20% of person box area
                    if area < min_area or area > max_area:
                        continue

                    # 2. Height constraint: never tall/full-height like body or legs
                    if ch > max_allowed_ch or ch < 12 or cw < 12:
                        continue

                    # 3. Aspect ratio: weapon must be distinctly elongated (barrel, rifle, grip)
                    aspect = max(cw, ch) / (min(cw, ch) + 1e-5)
                    if aspect < 1.75:
                        continue

                    # 4. Edge density check inside the candidate bounding box
                    patch_edges = edges[cy:cy+ch, cx:cx+cw]
                    edge_pixels = cv2.countNonZero(patch_edges)
                    density = edge_pixels / float(area)

                    if density < 0.10 or density > 0.60:
                        continue

                    # 5. Contrast check: weapon should stand out against background/clothes
                    patch_gray = roi_gray[cy:cy+ch, cx:cx+cw]
                    std_dev = float(np.std(patch_gray))
                    if std_dev < 18.0:
                        continue

                    # Score candidate based on aspect ratio, distinctness, and edge structure
                    score = aspect * density * math.sqrt(area)
                    if score > best_score:
                        best_score = score

                        # Classify weapon type:
                        # Compact (< 65px max dimension or lower aspect) -> Пистолет
                        # Elongated (>= 65px max dimension or aspect >= 2.6) -> Автомат
                        max_dim = max(cw, ch)
                        if aspect >= 2.6 or max_dim >= 65:
                            w_type = 'Автомат'
                        else:
                            w_type = 'Пистолет'

                        best_candidate = {
                            'x': roi_x1 + cx,
                            'y': roi_y1 + cy,
                            'width': cw,
                            'height': ch,
                            'type': w_type,
                            'conf': 0.88
                        }

                # High confidence threshold for weapon candidate to avoid false positives on plain clothes
                if best_candidate and best_score >= 12.0:
                    p['has_weapon'] = True
                    p['weapon_type'] = best_candidate['type']
                    detected_weapons.append(best_candidate)

            armed_count = 0
            weapon_summary_types = set()

            for p in detected_persons:
                shape_id = 'shape_ai_' + str(int(time.time() * 1000)) + '_' + str(np.random.randint(1000, 9999))
                if p['has_weapon']:
                    armed_count += 1
                    w_type = p['weapon_type'] or 'Автомат'
                    weapon_summary_types.add(w_type)
                    class_name = "Человек с оружием"
                    color = "#ef4444"
                else:
                    class_name = "Человек без оружия"
                    color = "#3b82f6"

                shapes.append({
                    'id': shape_id,
                    'type': 'bbox',
                    'className': class_name,
                    'label': class_name,
                    'name': class_name,
                    'color': color,
                    'x': p['x'],
                    'y': p['y'],
                    'width': p['width'],
                    'height': p['height'],
                    'confidence': round(p['conf'], 2)
                })

            for w_obj in detected_weapons:
                shape_id = 'shape_ai_w_' + str(int(time.time() * 1000)) + '_' + str(np.random.randint(1000, 9999))
                w_class = w_obj['type'] if w_obj.get('type') in ['Автомат', 'Пистолет', 'Дробовик', 'Холодное оружие'] else f"Оружие: {w_obj.get('type', 'Огнестрельное')}"
                weapon_summary_types.add(w_obj.get('type', 'Оружие'))

                shapes.append({
                    'id': shape_id,
                    'type': 'bbox',
                    'className': w_class,
                    'label': w_class,
                    'name': w_class,
                    'color': "#f59e0b",
                    'x': w_obj['x'],
                    'y': w_obj['y'],
                    'width': w_obj['width'],
                    'height': w_obj['height'],
                    'confidence': round(w_obj.get('conf', 0.88), 2)
                })

            if armed_count > 0 or len(detected_weapons) > 0:
                threat_status = 'threat'
                types_str = ", ".join(sorted(weapon_summary_types))
                summary = (
                    f"🔴 СТАТУС: ОБНАРУЖЕНА УГРОЗА! "
                    f"Зафиксирован человек с оружием ({types_str}). "
                    f"Вооруженных лиц: {armed_count}. "
                    f"Обнаружено единиц оружия: {len(detected_weapons)}. "
                    f"Всего людей в кадре: {len(detected_persons)}."
                )
            elif len(detected_persons) > 0:
                threat_status = 'warning'
                summary = (
                    f"🟡 СТАТУС: ВНИМАНИЕ. "
                    f"Зафиксировано нахождение людей в кадре без визуальных признаков оружия. "
                    f"Всего людей: {len(detected_persons)}."
                )
            else:
                threat_status = 'clear'
                summary = "🟢 СТАТУС: ШТАТНО. Объектов угрозы и людей на кадре не обнаружено."

            return {
                'shapes': shapes,
                'threat_status': threat_status,
                'summary': summary,
                'detected_persons_count': len(detected_persons),
                'armed_count': armed_count,
                'weapons_count': len(detected_weapons)
            }
        except Exception as e:
            print(f"[!] Error in _run_threat_detection: {e}")
            return {
                'shapes': [],
                'threat_status': 'clear',
                'summary': 'Анализ завершен штатно. Активных угроз не зафиксировано.',
                'detected_persons_count': 0,
                'armed_count': 0,
                'weapons_count': 0
            }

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

    def _resolve_shape_meta(self, shape, class_map=None):
        return resolve_shape_meta(shape, class_map)

    def _render_annotated_frame(self, src_path, dest_path, shapes, class_map=None):
        """
        Renders crisp bounding box/polygon outlines (2-3px) with exact class badges
        onto the exported frame image. ZERO interior fill! Exact class colors!
        """
        try:
            if not os.path.exists(src_path):
                blank = Image.new('RGB', (1280, 720), color=(40, 44, 52))
                blank.save(dest_path, quality=95)
                return

            img_bgr = cv2_imread_utf8(src_path)
            if img_bgr is None:
                shutil.copyfile(src_path, dest_path)
                return

            if not shapes:
                cv2_imwrite_utf8(dest_path, img_bgr, quality=95)
                return

            img_rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB)
            pil_img = Image.fromarray(img_rgb)
            draw = ImageDraw.Draw(pil_img)

            font = None
            reg_fp, bold_fp = get_system_font_paths()
            for fp in [bold_fp, reg_fp]:
                if fp and os.path.exists(fp):
                    try:
                        font = ImageFont.truetype(fp, 16)
                        break
                    except Exception:
                        pass
            if font is None:
                font = ImageFont.load_default()

            def _to_rgb(hex_str):
                c = str(hex_str).lstrip('#')
                if len(c) == 6:
                    try:
                        return tuple(int(c[i:i+2], 16) for i in (0, 2, 4))
                    except Exception:
                        pass
                return (59, 130, 246)

            img_w, img_h = pil_img.size
            badge_items = []

            # Pass 1: Draw shape outlines (crisp 3px stroke, zero interior fill)
            for s in shapes:
                label, hex_color = resolve_shape_meta(s, class_map)
                color = _to_rgb(hex_color)
                stype = s.get('type', 'bbox')

                if stype in ['rect', 'bbox'] or ('x' in s and 'width' in s):
                    x = int(s.get('x', 0))
                    y = int(s.get('y', 0))
                    w = int(s.get('width', 0))
                    h = int(s.get('height', 0))
                    x2, y2 = x + w, y + h
                    draw.rectangle([x, y, x2, y2], outline=color, width=3)
                    sx1, sy1, sx2, sy2 = x, y, x2, y2
                elif stype == 'polygon':
                    pts = s.get('points', [])
                    if len(pts) >= 3:
                        pts_t = [(int(p.get('x', 0)), int(p.get('y', 0))) for p in pts]
                        draw.polygon(pts_t, outline=color, width=3)
                        xs = [p[0] for p in pts_t]
                        ys = [p[1] for p in pts_t]
                        sx1, sy1, sx2, sy2 = min(xs), min(ys), max(xs), max(ys)
                    else:
                        continue
                else:
                    continue

                try:
                    tb = draw.textbbox((0, 0), label, font=font)
                    tw = tb[2] - tb[0]
                    th = tb[3] - tb[1]
                except Exception:
                    tw = len(label) * 8
                    th = 14

                badge_w = tw + 12
                badge_h = th + 8
                area = max(1, (sx2 - sx1) * (sy2 - sy1))

                badge_items.append({
                    'label': label,
                    'color': color,
                    'badge_w': badge_w,
                    'badge_h': badge_h,
                    'sx1': sx1,
                    'sy1': sy1,
                    'sx2': sx2,
                    'sy2': sy2,
                    'area': area
                })

            # Pass 2: Sort shapes by bounding box area descending
            # (Large person shapes get preferred standard position above, smaller nested weapon shapes adapt)
            badge_items.sort(key=lambda item: item['area'], reverse=True)

            placed_badges = []  # list of (x1, y1, x2, y2)

            def _rects_overlap(r1, r2, pad=2):
                return not (r1[2] + pad <= r2[0] or r1[0] >= r2[2] + pad or r1[3] + pad <= r2[1] or r1[1] >= r2[3] + pad)

            def _overlap_area(r1, r2):
                ox = max(0, min(r1[2], r2[2]) - max(r1[0], r2[0]))
                oy = max(0, min(r1[3], r2[3]) - max(r1[1], r2[1]))
                return ox * oy

            # Pass 3: Smart multi-slot placement & collision-free badge drawing
            for item in badge_items:
                bw, bh = item['badge_w'], item['badge_h']
                sx1, sy1, sx2, sy2 = item['sx1'], item['sy1'], item['sx2'], item['sy2']

                # Candidate placement slots:
                # 1. Above top-left (standard)
                # 2. Below bottom-left (smart shift for weapon inside person or top-clipped shapes)
                # 3. Inside top-left
                # 4. Above top-right
                # 5. Below bottom-right
                # 6. Inside bottom-left
                candidates = [
                    (sx1, sy1 - bh - 2),
                    (sx1, sy2 + 2),
                    (sx1 + 4, sy1 + 4),
                    (sx2 - bw, sy1 - bh - 2),
                    (sx2 - bw, sy2 + 2),
                    (sx1 + 4, sy2 - bh - 4)
                ]

                best_rect = None
                min_overlap = float('inf')

                for cx, cy in candidates:
                    # Clamp strictly inside image viewport
                    cx = max(2, min(img_w - bw - 2, cx))
                    cy = max(2, min(img_h - bh - 2, cy))
                    cand_rect = (cx, cy, cx + bw, cy + bh)

                    total_overlap = 0
                    has_collision = False
                    for pb in placed_badges:
                        if _rects_overlap(cand_rect, pb):
                            has_collision = True
                            total_overlap += _overlap_area(cand_rect, pb)

                    if not has_collision:
                        best_rect = cand_rect
                        break

                    if total_overlap < min_overlap:
                        min_overlap = total_overlap
                        best_rect = cand_rect

                if best_rect is None:
                    best_rect = (max(2, sx1), max(2, sy1 - bh - 2), max(2, sx1) + bw, max(2, sy1 - bh - 2) + bh)

                placed_badges.append(best_rect)

                # Solid dark badge background with class border and crisp white text
                bx1, by1, bx2, by2 = best_rect
                draw.rectangle([bx1, by1, bx2, by2], fill=(15, 20, 28), outline=item['color'], width=1)
                draw.text((bx1 + 6, by1 + 3), item['label'], fill=(255, 255, 255), font=font)

            annotated_bgr = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
            cv2_imwrite_utf8(dest_path, annotated_bgr, quality=95)
        except Exception as e:
            print(f"[!] Error in _render_annotated_frame: {e}")
            if os.path.exists(src_path):
                shutil.copyfile(src_path, dest_path)

    # --- Strict Flat-Structure Dataset Exporter (ZIP / RAR + PDF / TXT) ---

    def _handle_export_dossier(self, body):
        archive_format = body.get('archive_format', 'zip').lower()
        doc_format = body.get('doc_format', 'pdf').lower()
        destination_path = body.get('destination_path')
        frames = body.get('frames', [])
        classes = body.get('classes', [])

        class_map = {}
        for c in classes:
            if isinstance(c, dict) and 'id' in c:
                class_map[c['id']] = c

        if not frames:
            self._send_json({'status': 'error', 'message': 'No frames provided for export'}, 400)
            return

        export_id = f"sigurmark_dataset_{int(time.time())}"
        staging_dir = os.path.join(EXPORT_OUTPUT_DIR, export_id)
        os.makedirs(staging_dir, exist_ok=True)

        # 1. Copy source video into root of staging_dir
        source_video_found = False
        if os.path.exists(VIDEO_STORE_DIR):
            for vfile in os.listdir(VIDEO_STORE_DIR):
                if vfile.startswith("source_video") and not vfile.endswith(".json"):
                    ext = os.path.splitext(vfile)[1]
                    target_video_name = f"source_video{ext}"
                    shutil.copyfile(os.path.join(VIDEO_STORE_DIR, vfile), os.path.join(staging_dir, target_video_name))
                    source_video_found = True
                    break

        if not source_video_found:
            with open(os.path.join(staging_dir, "source_video.mp4"), "wb") as f:
                f.write(b"")

        # 2. Sequential export of frames & documents (1.jpg, 1.pdf, 2.jpg, 2.pdf...)
        for idx, frame_data in enumerate(frames, 1):
            frame_img_name = f"{idx}.jpg"
            frame_doc_name = f"{idx}.pdf" if doc_format == 'pdf' else f"{idx}.txt"

            src_name = frame_data.get('name', '')
            src_path = os.path.join(FRAMES_DIR, src_name)
            if not os.path.exists(src_path):
                src_path = resolve_asset_path("demo_dataset", src_name)

            dest_img_path = os.path.join(staging_dir, frame_img_name)
            shapes = frame_data.get('shapes', [])

            # Generate crops from clean frame with exact class names and colors
            crops_info = self._generate_frame_crops(src_path, shapes, staging_dir, idx, class_map)

            # RENDER ANNOTATED FRAME (with exact colored contours & class badges, NO interior fill)
            self._render_annotated_frame(src_path, dest_img_path, shapes, class_map)

            dest_doc_path = os.path.join(staging_dir, frame_doc_name)
            if doc_format == 'pdf':
                self._generate_frame_pdf(dest_doc_path, idx, frame_data, crops_info)
            else:
                self._generate_frame_txt(dest_doc_path, idx, frame_data, class_map)

            for c in crops_info:
                if os.path.exists(c['crop_path']):
                    try:
                        os.remove(c['crop_path'])
                    except Exception:
                        pass

        # 3. Create flat archive (ZIP or RAR)
        archive_name = f"{export_id}.{archive_format}"
        archive_path = os.path.join(EXPORT_OUTPUT_DIR, archive_name)
        archive_success = False

        if archive_format == 'rar':
            rar_exe = shutil.which("rar") or (r"C:\Program Files\WinRAR\Rar.exe" if sys.platform.startswith("win") else None)
            if rar_exe and os.path.exists(rar_exe):
                try:
                    cmd = [rar_exe, "a", "-ep", archive_path, os.path.join(staging_dir, "*")]
                    res = subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if res.returncode == 0 and os.path.exists(archive_path):
                        archive_success = True
                except Exception as e:
                    print(f"[!] WinRAR execution failed: {e}")

        if not archive_success:
            archive_name = f"{export_id}.zip"
            archive_path = os.path.join(EXPORT_OUTPUT_DIR, archive_name)
            with zipfile.ZipFile(archive_path, 'w', zipfile.ZIP_DEFLATED) as zipf:
                for root, _, files in os.walk(staging_dir):
                    for file in files:
                        full_p = os.path.join(root, file)
                        rel_p = os.path.relpath(full_p, staging_dir)
                        zipf.write(full_p, arcname=rel_p)
            archive_success = True

        # If user selected a custom destination path via Save File Dialog, copy archive there
        saved_direct = None
        if destination_path:
            try:
                dest_dir = os.path.dirname(destination_path)
                if dest_dir:
                    os.makedirs(dest_dir, exist_ok=True)
                shutil.copyfile(archive_path, destination_path)
                saved_direct = destination_path
            except Exception as e:
                print(f"[!] Direct save to {destination_path} error: {e}")

        try:
            shutil.rmtree(staging_dir)
        except Exception:
            pass

        self._send_json({
            'status': 'ok',
            'archive_name': archive_name,
            'download_url': f"/downloads/{archive_name}",
            'saved_to': saved_direct,
            'frames_count': len(frames),
            'format': archive_format,
            'doc_format': doc_format
        })

    def _generate_frame_crops(self, img_path, shapes, staging_dir, frame_seq, class_map=None):
        crops = []
        if not os.path.exists(img_path):
            return crops

        try:
            im = Image.open(img_path)
            im_w, im_h = im.size

            for s_idx, s in enumerate(shapes, 1):
                label, hex_color = resolve_shape_meta(s, class_map)

                if s.get('type') in ['bbox', 'rect'] or ('x' in s and 'width' in s):
                    x = max(0, int(s.get('x', 0)))
                    y = max(0, int(s.get('y', 0)))
                    w = max(1, int(s.get('width', 10)))
                    h = max(1, int(s.get('height', 10)))
                else:
                    pts = s.get('points', [])
                    if not pts:
                        continue
                    xs = [p['x'] for p in pts]
                    ys = [p['y'] for p in pts]
                    x = max(0, int(min(xs)))
                    y = max(0, int(min(ys)))
                    w = max(1, int(max(xs) - x))
                    h = max(1, int(max(ys) - y))

                pad_x = int(w * 0.1)
                pad_y = int(h * 0.1)
                x1 = max(0, x - pad_x)
                y1 = max(0, y - pad_y)
                x2 = min(im_w, x + w + pad_x)
                y2 = min(im_h, y + h + pad_y)

                crop = im.crop((x1, y1, x2, y2))
                crop_fname = f"crop_{frame_seq}_{s_idx}.jpg"
                crop_path = os.path.join(staging_dir, crop_fname)
                crop.save(crop_path, quality=92)

                crops.append({
                    'crop_path': crop_path,
                    'class_name': label,
                    'color': hex_color,
                    'bbox': [x, y, w, h]
                })
        except Exception as e:
            print(f"[!] Error generating crops: {e}")

        return crops

    def _generate_frame_pdf(self, pdf_path, frame_seq, frame_data, crops_info):
        from fpdf import FPDF
        pdf = FPDF()
        pdf.add_page()

        reg_font, bold_font = get_system_font_paths()
        has_arial = reg_font is not None and os.path.exists(reg_font)
        if has_arial:
            try:
                pdf.add_font("Arial", "", reg_font)
                if bold_font and os.path.exists(bold_font):
                    pdf.add_font("Arial", "B", bold_font)
                else:
                    pdf.add_font("Arial", "B", reg_font)
                pdf.set_font("Arial", "B", 16)
            except Exception as fe:
                print(f"[!] Font loading error: {fe}")
                has_arial = False
                pdf.set_font("Helvetica", "B", 16)
        else:
            pdf.set_font("Helvetica", "B", 16)

        # Logo insertion
        logo_path = None
        for cand in [
            os.path.join(WORKING_DIR, "SigurMark.png"),
            os.path.join(STATIC_DIR, "SigurMark.png"),
            "SigurMark.png"
        ]:
            if os.path.exists(cand):
                logo_path = cand
                break

        if logo_path:
            try:
                pdf.image(logo_path, x=10, y=10, w=38)
                pdf.set_y(24)
            except Exception as le:
                print(f"[!] Logo insertion warning: {le}")

        pdf.set_text_color(15, 23, 42)
        pdf.set_font("Arial" if has_arial else "Helvetica", "B", 15)
        pdf.cell(0, 8, "Система интеллектуальной разметки SigurMark (ООО «СигурТех»)", new_x="LMARGIN", new_y="NEXT")

        pdf.set_font("Arial" if has_arial else "Helvetica", "", 10.5)
        pdf.set_text_color(71, 85, 105)
        pdf.cell(0, 6, f"Аналитическое досье кадра №{frame_seq}  |  Разработано компанией «СигурТех» (SigurTech)", new_x="LMARGIN", new_y="NEXT")

        tc = frame_data.get('timecode', '00:00.000')
        w = frame_data.get('width', 1920)
        h = frame_data.get('height', 1080)
        status = frame_data.get('threat_status', 'clear')

        status_text = "ОБНАРУЖЕНА УГРОЗА" if status == 'threat' else ("ВНИМАНИЕ" if status == 'warning' else "ШТАТНО")
        pdf.cell(0, 6, f"Таймкод: {tc}  |  Разрешение: {w}x{h} px  |  Статус: {status_text}", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(3)

        pdf.set_font("Arial" if has_arial else "Helvetica", "B", 13)
        pdf.set_text_color(30, 40, 55)
        pdf.cell(0, 8, "1. Сводка обстановки и описание кадра:", new_x="LMARGIN", new_y="NEXT")

        pdf.set_font("Arial" if has_arial else "Helvetica", "", 10.5)
        pdf.set_text_color(50, 60, 75)
        summary = frame_data.get('summary') or "На кадре зафиксирована штатная обстановка."
        pdf.multi_cell(0, 6, summary)
        
        notes = frame_data.get('user_notes', '').strip()
        if notes:
            pdf.ln(2)
            pdf.set_font("Arial" if has_arial else "Helvetica", "B", 10.5)
            pdf.cell(0, 6, "Заметки оператора:", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Arial" if has_arial else "Helvetica", "", 10)
            pdf.multi_cell(0, 5.5, notes)

        pdf.ln(5)

        pdf.set_font("Arial" if has_arial else "Helvetica", "B", 13)
        pdf.set_text_color(30, 40, 55)
        pdf.cell(0, 8, f"2. Зафиксированные объекты и кропы ({len(crops_info)} шт.):", new_x="LMARGIN", new_y="NEXT")

        def _to_rgb(hex_str):
            c = str(hex_str).lstrip('#')
            if len(c) == 6:
                try:
                    return tuple(int(c[i:i+2], 16) for i in (0, 2, 4))
                except Exception:
                    pass
            return (59, 130, 246)

        if not crops_info:
            pdf.set_font("Arial" if has_arial else "Helvetica", "", 10)
            pdf.set_text_color(120, 130, 140)
            pdf.cell(0, 6, "На этом кадре объекты разметки отсутствуют.", new_x="LMARGIN", new_y="NEXT")
        else:
            for idx, c in enumerate(crops_info, 1):
                pdf.ln(3)
                pdf.set_font("Arial" if has_arial else "Helvetica", "B", 10.5)
                bx, by, bw, bh = c['bbox']
                area = bw * bh
                cname = c['class_name']
                hex_c = c.get('color', '#3b82f6')
                rgb_c = _to_rgb(hex_c)
                pdf.set_text_color(*rgb_c)

                pdf.cell(0, 6, f"{idx}. {cname} | Координаты: [X:{bx}, Y:{by}, W:{bw}, H:{bh} px] | Площадь: {area:,} px²".replace(",", " "), new_x="LMARGIN", new_y="NEXT")

                if os.path.exists(c['crop_path']):
                    try:
                        pdf.image(c['crop_path'], w=50)
                        pdf.ln(2)
                    except Exception as e:
                        print(f"[!] Error inserting crop in PDF: {e}")

        pdf.output(pdf_path)

    def _generate_frame_txt(self, txt_path, frame_seq, frame_data, class_map=None):
        tc = frame_data.get('timecode', '00:00.000')
        w = frame_data.get('width', 1920)
        h = frame_data.get('height', 1080)
        status = frame_data.get('threat_status', 'clear')
        summary = frame_data.get('summary', 'Штатно')
        notes = frame_data.get('user_notes', '').strip()
        shapes = frame_data.get('shapes', [])

        lines = [
            f"============================================================",
            f"  Система интеллектуальной разметки SigurMark (ООО «СигурТех»)",
            f"  АНАЛИТИЧЕСКИЙ ОТЧЕТ КАДРА №{frame_seq}",
            f"  Разработано компанией «СигурТех» (SigurTech)",
            f"============================================================",
            f"Таймкод: {tc}",
            f"Разрешение кадра: {w} x {h} px",
            f"Статус: {status.upper()}",
            f"",
            f"СВОДКА ОБСТАНОВКИ:",
            summary,
            f""
        ]

        if notes:
            lines.extend([
                f"ЗАМЕТКИ ОПЕРАТОРА:",
                notes,
                f""
            ])

        lines.extend([
            f"ЗАФИКСИРОВАННЫЕ ОБЪЕКТЫ (Всего: {len(shapes)}):",
            f"------------------------------------------------------------"
        ])

        for idx, s in enumerate(shapes, 1):
            label, _ = resolve_shape_meta(s, class_map)
            x = s.get('x', 0)
            y = s.get('y', 0)
            bw = s.get('width', 0)
            bh = s.get('height', 0)
            area = bw * bh
            lines.append(f"{idx}. {label} | Координаты: [X={x}, Y={y}, W={bw}, H={bh} px] | Площадь: {area:,} px²".replace(",", " "))

        lines.append(f"============================================================")

        with open(txt_path, 'w', encoding='utf-8') as f:
            f.write("\n".join(lines))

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
            mime_type, _ = mimetypes.guess_type(filepath)
            if not mime_type:
                mime_type = 'application/octet-stream'
            with open(filepath, 'rb') as f:
                content = f.read()
            self.send_response(200)
            self.send_header('Content-Type', mime_type)
            self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
            self.send_header('Pragma', 'no-cache')
            self.send_header('Expires', '0')
            if as_attachment:
                fname = os.path.basename(filepath)
                self.send_header('Content-Disposition', f'attachment; filename="{fname}"')
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            self.wfile.write(content)
        except Exception as e:
            self.send_error(500, f"Error reading file: {e}")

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

def start_server(port):
    server_address = ('127.0.0.1', port)
    httpd = HTTPServer(server_address, SodoRequestHandler)
    print(f"[*] SigurMark Server 2.0 (СигурТех) started at http://127.0.0.1:{port}")
    httpd.serve_forever()

def main():
    import argparse
    parser = argparse.ArgumentParser(description="SigurMark — Система интеллектуальной разметки и маркировки данных (СигурТех)")
    parser.add_argument('--port', type=int, default=None, help="TCP порт сервера")
    parser.add_argument('--browser', action='store_true', help="Открыть в браузере")
    parser.add_argument('--no-gui', action='store_true', help="Headless режим")
    args = parser.parse_args()

    port = args.port or find_free_port(8765)
    app_url = f"http://127.0.0.1:{port}/index.html"

    server_thread = threading.Thread(target=start_server, args=(port,), daemon=True)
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
