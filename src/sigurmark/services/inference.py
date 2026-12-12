"""Local detector and its lazy model initialization."""

from hashlib import file_digest, sha256
import math
from pathlib import Path
import sys
import types
from uuid import uuid4

from .media import cv2_imread_utf8


# Enable classes for a specific weights hash after validation on representative data.
# Each profile maps the model class name to (display name, confidence threshold).
VALIDATED_PROFILES = {}


class InferenceError(RuntimeError):
    """No usable prediction could be produced."""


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
        self.weights_key = None
        self.weights_hash = None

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

    def _model_path(self):
        if self.bundled_weights.is_file():
            return self.bundled_weights
        return self.data_dir / 'models' / 'yolov8n.pt'

    def capabilities(self):
        path = self._model_path()
        identity = None
        try:
            if path.is_file():
                stat = path.stat()
                key = (path, stat.st_mtime_ns, stat.st_size)
                if self.weights_key != key:
                    with path.open('rb') as source:
                        identity = file_digest(source, sha256).hexdigest()
                    self.weights_key, self.weights_hash, self.model = key, identity, None
                identity = self.weights_hash
        except OSError:
            pass
        profile = VALIDATED_PROFILES.get(identity, {})
        return {
            'available': bool(profile),
            'model': {'source': 'Ultralytics YOLOv8n', 'version': f'sha256:{identity}'} if identity else None,
            'classes': [name for name, _ in profile.values()],
            'message': '' if profile else ('Для этих весов нет проверенных категорий.' if identity
                                           else 'Локальные веса модели недоступны.'),
        }

    def _load_model(self):
        if self.model is None:
            _prepare_torchvision()
            from ultralytics import YOLO
            self.model = YOLO(str(self._model_path()))
        return self.model

    def detect_image(self, image_path):
        """Return model proposals only. Missing input and prediction failures are errors."""
        capabilities = self.capabilities()
        if not capabilities['available']:
            raise InferenceError(capabilities['message'])
        try:
            image = cv2_imread_utf8(image_path)
            if image is None:
                raise InferenceError('Не удалось прочитать изображение.')
            height, width = image.shape[:2]
            profile = VALIDATED_PROFILES[self.weights_hash]
            model = self._load_model()
            threshold = min(limit for _, limit in profile.values())
            result = model(image, conf=threshold, verbose=False)[0]
            shapes = []
            for box in result.boxes:
                category = profile.get(model.names[int(box.cls[0].item())])
                confidence = float(box.conf[0].item())
                coordinates = box.xyxy[0].tolist()
                if not category or not math.isfinite(confidence) or confidence < category[1]:
                    continue
                if len(coordinates) != 4 or not all(math.isfinite(value) for value in coordinates):
                    continue
                x1, y1, x2, y2 = coordinates
                x1, x2 = (max(0, min(width, round(value))) for value in (x1, x2))
                y1, y2 = (max(0, min(height, round(value))) for value in (y1, y2))
                if x2 > x1 and y2 > y1:
                    shapes.append({
                        'id': uuid4().hex, 'type': 'bbox', 'className': category[0],
                        'x': x1, 'y': y1, 'width': x2 - x1, 'height': y2 - y1,
                        'confidence': round(confidence, 3),
                    })
            return {'shapes': shapes, 'model': capabilities['model']}
        except InferenceError:
            raise
        except Exception as error:
            raise InferenceError('Модель не смогла обработать кадр.') from error
