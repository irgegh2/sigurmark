"""Video sources, upload staging and frame extraction."""

from contextlib import contextmanager
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from uuid import uuid4

import cv2
import numpy as np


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
        if length <= 0:
            raise VideoError('Видео пустое.')
        extension = Path(original_filename).suffix
        if not re.fullmatch(r'\.[a-zA-Z0-9]{1,10}', extension):
            extension = '.mp4'
        name = f'source_video_{uuid4().hex}{extension}'
        with TemporaryDirectory(dir=self.workspace.workspace, prefix='.video-') as scratch:
            staged = Path(scratch) / name
            with staged.open('wb') as output:
                remaining = length
                while remaining:
                    chunk = source.read(min(remaining, 64 * 1024))
                    if not chunk:
                        raise VideoError('Загрузка видео прервалась. Попробуйте ещё раз.')
                    output.write(chunk)
                    remaining -= len(chunk)
            metadata = self._probe(staged, original_filename)
            yield staged, metadata

    @staticmethod
    def _probe(path, original_filename):
        capture = cv2.VideoCapture(str(path))
        try:
            total = int(capture.get(cv2.CAP_PROP_FRAME_COUNT))
            if total <= 0:
                raise VideoError('Не удалось прочитать видео.')
            fps = capture.get(cv2.CAP_PROP_FPS) or 25.0
            duration = total / fps
            return {
                'original_filename': original_filename,
                'source_name': path.name,
                'source_id': path.stem,
                'total_frames': total,
                'fps': round(fps, 2),
                'duration_sec': round(duration, 2),
                'duration_formatted': format_timecode(duration),
                'width': int(capture.get(cv2.CAP_PROP_FRAME_WIDTH)),
                'height': int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT)),
            }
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
    def stage_frames(self, source, count):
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
                for index in indices:
                    if index != next_index:
                        capture.set(cv2.CAP_PROP_POS_FRAMES, index)
                    read, image = capture.read()
                    if not read or image is None:
                        next_index = None
                        continue
                    next_index = index + 1
                    number = len(frames) + 1
                    name = f'frame_{number:04d}.jpg'
                    if not cv2_imwrite_utf8(staged / name, image):
                        continue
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
                if not frames:
                    raise VideoError('Не удалось извлечь кадры.')
                yield frames, staged
        finally:
            capture.release()
