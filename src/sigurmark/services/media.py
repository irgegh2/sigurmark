"""Video sources, upload staging and frame extraction."""

from bisect import bisect_right
from contextlib import contextmanager
from functools import lru_cache
from io import BytesIO
import json
import math
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import BoundedSemaphore
from uuid import uuid4

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError


IMAGE_FORMATS = {'JPEG': '.jpg', 'PNG': '.png', 'WEBP': '.webp', 'BMP': '.bmp'}
MAX_IMAGE_BYTES = 64 * 1024**2
MAX_IMAGE_PIXELS = 80_000_000
_thumbnail_workers = BoundedSemaphore(2)


@lru_cache(maxsize=256)
def frame_thumbnail(asset, file_signature):
    """Return a small JPEG, invalidated by the source file's stat signature."""
    with _thumbnail_workers, Image.open(asset) as image:
        if image.width * image.height > MAX_IMAGE_PIXELS:
            raise ValueError('Изображение слишком большое.')
        image.draft('RGB', (384, 216))
        preview = ImageOps.exif_transpose(image)
        preview.thumbnail((192, 108))
        output = BytesIO()
        preview.convert('RGB').save(output, 'JPEG', quality=76)
        return output.getvalue()


def source_label(filename):
    name = filename.replace('\\', '/').rsplit('/', 1)[-1]
    if name in ('', '.', '..') or len(name) > 255 or any(ord(char) < 32 for char in name):
        raise VideoError('Некорректное имя файла.')
    return name


def copy_upload(source, length, staged):
    if length <= 0:
        raise VideoError('Файл пустой.')
    with staged.open('wb') as output:
        remaining = length
        while remaining:
            chunk = source.read(min(remaining, 64 * 1024))
            if not chunk:
                raise VideoError('Загрузка прервалась. Попробуйте ещё раз.')
            output.write(chunk)
            remaining -= len(chunk)


class VideoError(ValueError):
    """A video operation cannot proceed with the given input."""


def cv2_imread_utf8(path):
    """Safely reads image on Windows even if path contains Cyrillic/Unicode characters."""
    try:
        with open(path, "rb") as f:
            buf = np.frombuffer(f.read(), np.uint8)
            return cv2.imdecode(buf, cv2.IMREAD_COLOR)
    except Exception:
        return None

def cv2_imwrite_utf8(path, image, quality=95):
    success, data = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if success:
        with open(path, 'wb') as output:
            output.write(data)
    return success


def format_timecode(seconds):
    minutes = int(seconds // 60)
    remainder = int(seconds % 60)
    milliseconds = int((seconds - int(seconds)) * 1000)
    return f'{minutes:02d}:{remainder:02d}.{milliseconds:03d}'


class VideoFiles:
    def __init__(self, workspace):
        self.workspace = workspace
        self.extraction_progress = None

    def legacy_metadata(self):
        try:
            path = self.workspace.video / 'video_info.json'
            metadata = json.loads(path.read_text(encoding='utf-8'))
            return metadata if isinstance(metadata, dict) else None
        except (OSError, ValueError):
            return None

    def source(self, metadata, *, legacy):
        if isinstance(metadata, dict):
            name = metadata.get('source_name') or Path(str(metadata.get('local_path', ''))).name
            if (isinstance(name, str) and name.startswith('source_video')
                    and Path(name).name == name and '\\' not in name):
                source = self.workspace.video / name
                if source.is_file():
                    return source
        if legacy:
            candidates = [path for path in self.workspace.video.glob('source_video.*')
                          if path.is_file() and path.suffix.lower() != '.json']
            return max(candidates, key=lambda path: path.stat().st_mtime_ns, default=None)
        return None

    @contextmanager
    def stage_upload(self, source, length, original_filename):
        original_filename = source_label(original_filename)
        extension = Path(original_filename).suffix
        if not re.fullmatch(r'\.[a-zA-Z0-9]{1,10}', extension):
            extension = '.mp4'
        name = f'source_video_{uuid4().hex}{extension}'
        with TemporaryDirectory(dir=self.workspace.workspace, prefix='.video-') as scratch:
            staged = Path(scratch) / name
            copy_upload(source, length, staged)
            metadata = self.probe(staged, original_filename)
            yield staged, metadata

    @contextmanager
    def stage_image(self, source, length, filename, display_path):
        filename = source_label(filename)
        if length > MAX_IMAGE_BYTES:
            raise VideoError('Изображение превышает 64 МиБ.')
        with TemporaryDirectory(dir=self.workspace.workspace, prefix='.image-') as scratch:
            staged = Path(scratch) / 'upload'
            copy_upload(source, length, staged)
            try:
                with Image.open(staged) as image:
                    suffix = IMAGE_FORMATS.get(image.format)
                    if suffix is None:
                        raise VideoError('Поддерживаются JPEG, PNG, WebP и BMP.')
                    width, height = image.size
                    if width * height > MAX_IMAGE_PIXELS:
                        raise VideoError('Изображение превышает 80 мегапикселей.')
                    if image.getexif().get(274) in (5, 6, 7, 8):
                        width, height = height, width
                    image.load()
            except (UnidentifiedImageError, OSError, Image.DecompressionBombError, SyntaxError) as error:
                raise VideoError('Не удалось прочитать изображение.') from error
            identity = uuid4().hex
            yield staged, {
                'id': identity, 'source_id': identity, 'name': filename,
                'display_path': display_path or filename, 'source_kind': 'image', 'image_suffix': suffix,
                'width': width, 'height': height, 'shapes': [], 'user_notes': '',
            }

    @staticmethod
    def probe(path, original_filename):
        capture = cv2.VideoCapture(str(path))
        try:
            count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
            fps = capture.get(cv2.CAP_PROP_FPS)
            read, image = capture.read()
            if not read or image is None or not math.isfinite(count) or count < 1:
                raise VideoError('Не удалось прочитать видео.')
            total = int(count)
            if not math.isfinite(fps) or fps <= 0:
                fps = 25.0
            duration = total / fps
            return {
                'original_filename': original_filename,
                'source_name': path.name,
                'source_id': path.stem,
                'total_frames': total,
                'fps': round(fps, 2),
                'duration_sec': round(duration, 2),
                'duration_formatted': format_timecode(duration),
                'width': image.shape[1],
                'height': image.shape[0],
            }
        finally:
            capture.release()

    @staticmethod
    @lru_cache(maxsize=12)
    def video_preview(source, signature):
        with _thumbnail_workers:
            capture = cv2.VideoCapture(str(source))
            try:
                read, image = capture.read()
                if not read or image is None:
                    raise VideoError('Нет кадра для предпросмотра.')
                height, width = image.shape[:2]
                scale = min(1, 490 / width, 276 / height)
                if scale < 1:
                    image = cv2.resize(image, (max(1, round(width * scale)), max(1, round(height * scale))),
                                       interpolation=cv2.INTER_AREA)
                ok, data = cv2.imencode('.jpg', image)
                if not ok:
                    raise VideoError('Нет кадра для предпросмотра.')
                return data.tobytes()
            finally:
                capture.release()

    @staticmethod
    def _indices(total, requested):
        try:
            count = int(requested)
        except (ValueError, TypeError):
            return range(total)
        if count >= total:
            return range(total)
        if count <= 1:
            return (0,)
        return tuple(int(index * (total - 1) / (count - 1)) for index in range(count))

    @contextmanager
    def stage_frames(self, source, count, cancelled=None, *, after_index=-1):
        if source is None:
            raise VideoError('Загрузите видео перед раскадровкой.')
        capture = cv2.VideoCapture(str(source))
        try:
            total = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
            fps = capture.get(cv2.CAP_PROP_FPS) or 25.0
            if total <= 0:
                raise VideoError('Не удалось прочитать кадры видео.')
            with TemporaryDirectory(dir=self.workspace.workspace, prefix='.extract-') as scratch:
                staged = Path(scratch) / 'frames'
                staged.mkdir()
                indices = self._indices(total, count)
                frames = []
                next_index = 0
                offset = bisect_right(indices, after_index)
                if offset == len(indices):
                    raise VideoError('Последний кадр уже извлечён.')
                self.extraction_progress = (offset, len(indices))
                for number, index in enumerate(indices[offset:], offset + 1):
                    if cancelled and cancelled():
                        break
                    if index != next_index:
                        capture.set(cv2.CAP_PROP_POS_FRAMES, index)
                    read, image = capture.read()
                    if not read or image is None:
                        next_index = None
                        continue
                    next_index = index + 1
                    name = f'frame_{number:04d}.jpg'
                    if not cv2_imwrite_utf8(staged / name, image):
                        continue
                    self.extraction_progress = (number, len(indices))
                    timecode = format_timecode(index / fps)
                    frames.append({
                        'id': uuid4().hex,
                        'name': name,
                        'url': f'/extracted_frames/{name}',
                        'source_kind': 'video',
                        'frame_idx': index,
                        'sequence_idx': number,
                        'timecode': timecode,
                        'width': image.shape[1],
                        'height': image.shape[0],
                        'shapes': [],
                        'user_notes': '',
                        'threat_status': 'clear',
                        'summary': f'Таймкод: {timecode}. Кадр {number} из {len(indices)}.',
                    })
                if not frames and not (cancelled and cancelled()):
                    raise VideoError('Не удалось извлечь кадры.')
                yield frames, staged
        finally:
            self.extraction_progress = None
            capture.release()
