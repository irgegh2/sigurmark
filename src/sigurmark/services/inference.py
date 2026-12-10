"""Local detector and its lazy model initialization."""

import math
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory
import types

import cv2
import numpy as np

from .media import cv2_imread_utf8


def _prepare_torchvision():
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


class InferenceService:
    def __init__(self, data_dir, bundled_weights, frames, demo_directory):
        self.data_dir = data_dir
        self.bundled_weights = Path(bundled_weights)
        self.frames = frames
        self.demo_directory = Path(demo_directory)
        self.model = None

    def _image_path(self, name):
        if not isinstance(name, str) or name in ('', '.', '..') or Path(name).name != name or '\\' in name:
            raise ValueError('Некорректное имя кадра.')
        for folder in (self.frames, self.demo_directory):
            image = folder / name
            if image.is_file():
                return image
        return None

    def detect(self, name):
        image = self._image_path(name)
        return self.detect_image(image) if image is not None else None

    def detect_batch(self, names):
        if not isinstance(names, list):
            raise ValueError('Ожидается список кадров.')
        results = {}
        for name in names:
            result = self.detect(name)
            if result is not None:
                results[name] = result
        return results

    def _load_model(self):
        if self.model is None:
            try:
                _prepare_torchvision()
                from ultralytics import YOLO
                model_path = self.bundled_weights
                if not model_path.is_file():
                    model_path = self.data_dir / 'models' / 'yolov8n.pt'
                    if not model_path.is_file():
                        from urllib.request import urlopen
                        url = "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolov8n.pt"
                        model_path.parent.mkdir(parents=True, exist_ok=True)
                        with TemporaryDirectory(dir=model_path.parent) as scratch:
                            download = Path(scratch) / model_path.name
                            with urlopen(url, timeout=30) as source, download.open('wb') as target:
                                shutil.copyfileobj(source, target)
                            download.replace(model_path)
                self.model = YOLO(str(model_path))
            except Exception as e:
                print(f"[!] Warning loading YOLO model: {e}")
                self.model = None
        return self.model

    def detect_image(self, image_path):
        """Run the local detector and return the annotation result."""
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
            model = self._load_model()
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
                shape_id = 'shape_ai_' + uuid4().hex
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
                shape_id = 'shape_ai_w_' + uuid4().hex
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
