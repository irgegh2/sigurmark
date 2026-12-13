"""Render dossier reports and publish complete dataset archives."""

import errno
from functools import cached_property, lru_cache
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from uuid import uuid4
import zipfile

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from ..paths import BRANDING
from .dataset import DATASET_FORMATS, confirmed_shapes, write_dataset, write_json
from .media import cv2_imread_utf8, cv2_imwrite_utf8


@lru_cache(maxsize=1)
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

    color = cmeta.get('color') or shape.get('color') or '#3b82f6'
    return raw_label or 'Объект', color


def _report_frame(frame):
    shapes = confirmed_shapes(frame)
    return {
        **frame, 'shapes': shapes,
        'review_text': 'Проверено человеком' if (frame.get('automation') or {}).get('status') == 'reviewed'
        else 'Без отметки о проверке',
        'report_summary': f'Фигур в подтверждённой разметке: {len(shapes)}.',
    }


def _bounds(shape):
    if shape.get('type') == 'polygon' and shape.get('points'):
        xs, ys = zip(*((point['x'], point['y']) for point in shape['points']))
        return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)
    return tuple(shape.get(key, 0) for key in ('x', 'y', 'width', 'height'))


class ExportCancelled(Exception):
    pass


class ExportInputError(ValueError):
    """The request or one of its source frames cannot be exported."""


class DossierExporter:
    def __init__(self, storage, projects):
        self.storage = storage
        self.progress = None
        self.active_job = None
        self.projects = projects

    @cached_property
    def rar_command(self):
        command = shutil.which('rar')
        if not command and sys.platform == 'win32':
            installed = Path(r'C:\Program Files\WinRAR\Rar.exe')
            command = str(installed) if installed.is_file() else None
        if not command:
            return None
        try:
            with TemporaryDirectory(prefix='sigurmark-rar-') as name:
                directory = Path(name)
                (directory / 'probe.txt').write_text('SigurMark', encoding='utf-8')
                archive = directory / 'probe.rar'
                self._run_rar(command, archive, directory, ['probe.txt'], timeout=8)
                return command
        except (OSError, subprocess.SubprocessError):
            return None

    @staticmethod
    def _run_rar(command, archive, directory, files, timeout=300):
        subprocess.run([command, 'a', '-ep', str(archive), *files], cwd=directory,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=timeout, check=True)
        with archive.open('rb') as stream:
            if not stream.read(8).startswith(b'Rar!\x1a\x07'):
                raise OSError('Программа RAR не создала корректный архив.')

    def rar_available(self):
        return bool(self.rar_command)

    def _check_cancelled(self):
        if self.active_job and self.active_job[1].is_set():
            raise ExportCancelled()

    def _tracked(self, frames):
        self.progress = (0, len(frames))
        for index, frame in enumerate(frames, 1):
            self._check_cancelled()
            yield frame
            self.progress = (index, len(frames))

    def create_selection(self, body):
        mode, ids = body.get('mode'), body.get('frame_ids')
        if (mode not in ('report', 'dataset') or not isinstance(ids, list) or not ids
                or any(not isinstance(identity, str) or not identity for identity in ids)):
            raise ExportInputError('Выберите режим экспорта и хотя бы один кадр.')
        archive_format = body.get('archive_format', 'zip')
        doc_format = body.get('doc_format', 'pdf')
        dataset_format = body.get('dataset_format', 'coco')
        include_video = body.get('include_video', False)
        if (archive_format not in ('zip', 'rar') or doc_format not in ('pdf', 'txt')
                or dataset_format not in DATASET_FORMATS or not isinstance(include_video, bool)
                or (mode == 'dataset' and archive_format != 'zip') or 'revision' not in body):
            raise ExportInputError('Выберите поддерживаемый формат.')
        frames, classes, sources, warnings = self.projects.export_selection(
            dict.fromkeys(ids), body.get('revision'), mode == 'report' and include_video)
        if not frames:
            raise ExportInputError('Нет доступных кадров. ' + ' '.join(warnings[:6]))

        name = f'sigurmark_{mode}_{uuid4().hex}'
        output = self.storage.active_exports
        classes_by_id = {item['id']: item for item in classes if item.get('id')}
        with TemporaryDirectory(dir=output, prefix='.sigurmark-') as scratch:
            directory = Path(scratch)
            draft = directory / f'{name}.zip'
            with zipfile.ZipFile(draft, 'w', allowZip64=True) as archive:
                if mode == 'report':
                    items = self._write_selected_report(
                        archive, self._tracked(frames), sources, directory, doc_format, classes_by_id, warnings)
                else:
                    items = write_dataset(archive, self._tracked(frames), classes, dataset_format, warnings)
                if not items:
                    raise ExportInputError('Ни один кадр не выгружен. ' + ' '.join(warnings[:6]))
                write_json(archive, 'manifest.json', {
                    'mode': mode, 'format': doc_format if mode == 'report' else dataset_format,
                    'frames': items, 'warnings': warnings,
                })
            with zipfile.ZipFile(draft) as verified:
                verified.getinfo('manifest.json')
                if archive_format == 'rar' and self.rar_command:
                    unpacked = directory / 'report'
                    unpacked.mkdir()
                    verified.extractall(unpacked)
                    rar = draft.with_suffix('.rar')
                    try:
                        self._run_rar(self.rar_command, rar, unpacked, sorted(path.name for path in unpacked.iterdir()))
                    except (OSError, subprocess.SubprocessError):
                        warnings.append('Не удалось создать RAR. Сохранён ZIP.')
                    else:
                        draft = rar
                if archive_format == 'rar' and draft.suffix == '.zip' and not self.rar_command:
                    warnings.append('RAR недоступен. Сохранён ZIP.')
            with draft.open('r+b') as handle:
                os.fsync(handle.fileno())
            self._check_cancelled()
            archive_path = output / draft.name
            draft.replace(archive_path)

        return archive_path, {
            'status': 'ok', 'saved_to': str(archive_path), 'archive_format': archive_path.suffix[1:],
            'exported': len(items), 'warnings': warnings,
        }

    def _write_selected_report(self, archive, frames, sources, directory, doc_format, classes, warnings):
        items = []
        for index, (original, path, source_id) in enumerate(frames, 1):
            frame = _report_frame(original)
            label = frame.get('display_path') or frame['name']
            if len(frame['shapes']) != len(original.get('shapes', [])):
                warnings.append(f'Кадр «{label}» содержит старые неподтверждённые автопредложения.')
            with TemporaryDirectory(dir=directory, prefix='frame-') as name:
                folder = Path(name)
                image = folder / f'{index}.jpg'
                report = folder / f'{index}.{doc_format}'
                try:
                    frame['width'], frame['height'] = self._render_annotated_frame(
                        str(path), str(image), frame['shapes'], classes)
                    if doc_format == 'pdf':
                        crops = self._generate_frame_crops(str(path), frame['shapes'], folder, index, classes)
                        self._generate_frame_pdf(report, index, frame, crops)
                    else:
                        self._generate_frame_txt(report, index, frame, classes)
                    if not report.is_file() or report.stat().st_size == 0:
                        raise OSError('Не записался документ.')
                except Exception as error:
                    if isinstance(error, OSError) and error.errno in (errno.ENOSPC, errno.EACCES, errno.EROFS):
                        raise
                    warnings.append(f'Кадр «{label}» пропущен. {error}')
                    continue
                archive.write(image, arcname=image.name)
                archive.write(report, arcname=report.name, compress_type=zipfile.ZIP_DEFLATED)
                items.append({'id': frame['id'], 'display_path': label, 'image': image.name,
                              'document': report.name, 'source_id': source_id})
        used_sources = {item['source_id'] for item in items}
        originals = {identity: path for identity, path in sources.items() if identity in used_sources and path}
        for index, (identity, path) in enumerate(originals.items(), 1):
            self._check_cancelled()
            stem = 'source_video' if len(originals) == 1 else f'source_video_{index}'
            member = stem + path.suffix
            archive.write(path, arcname=member)
            for item in items:
                if item['source_id'] == identity:
                    item['video'] = member
        return items

    def create(self, body):
        if not isinstance(body, dict):
            raise ExportInputError('Некорректные данные для экспорта.')
        archive_format = str(body.get('archive_format', 'zip')).lower()
        doc_format = str(body.get('doc_format', 'pdf')).lower()
        frames = body.get('frames')
        classes = body.get('classes', [])
        if not isinstance(frames, list) or not frames:
            raise ExportInputError('Нет кадров для экспорта.')
        if archive_format not in ('zip', 'rar') or doc_format not in ('pdf', 'txt'):
            raise ExportInputError('Выберите поддерживаемый формат.')
        if not isinstance(classes, list):
            raise ExportInputError('Некорректный список классов.')
        class_map = {item['id']: item for item in classes
                     if isinstance(item, dict) and isinstance(item.get('id'), str)}
        export_id = f'sigurmark_dataset_{int(time.time())}_{uuid4().hex[:8]}'
        output_dir = self.storage.active_exports
        self.storage.temporary.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=self.storage.temporary, prefix='export-') as staging_dir:
            self._prepare_export_files(staging_dir, frames, doc_format, class_map)
            with TemporaryDirectory(dir=output_dir, prefix='.sigurmark-') as draft:
                archive = self._create_export_archive(staging_dir, Path(draft) / export_id, archive_format)
                output_path = output_dir / archive.name
                archive.replace(output_path)

        saved_to = output_path
        warning = None
        if body.get('destination_path'):
            try:
                target = self.storage.export_destination(body['destination_path'])
                if target != output_path:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with TemporaryDirectory(dir=target.parent, prefix='.sigurmark-') as draft:
                        copy = Path(draft) / output_path.name
                        shutil.copyfile(output_path, copy)
                        copy.replace(target)
                saved_to = target
            except (OSError, ValueError) as error:
                warning = f'Архив сохранён в папке экспорта. Не удалось сделать копию: {error}'

        return output_path, {
            'status': 'ok',
            'archive_name': output_path.name,
            'saved_to': str(saved_to),
            'warning': warning,
            'frames_count': len(frames),
            'format': output_path.suffix[1:],
            'doc_format': doc_format,
        }

    def _render_annotated_frame(self, src_path, dest_path, shapes, class_map=None):
        """
        Renders crisp bounding box/polygon outlines (2-3px) with exact class badges
        onto the exported frame image. ZERO interior fill! Exact class colors!
        """
        try:
            img_bgr = cv2_imread_utf8(src_path)
            if img_bgr is None:
                raise OSError('Не удалось декодировать исходное изображение.')

            if not shapes:
                if not cv2_imwrite_utf8(dest_path, img_bgr, quality=95):
                    raise OSError('Не удалось записать JPEG.')
                return img_bgr.shape[1], img_bgr.shape[0]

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
            if not cv2_imwrite_utf8(dest_path, annotated_bgr, quality=95):
                raise OSError('Не удалось записать JPEG.')
            return annotated_bgr.shape[1], annotated_bgr.shape[0]
        except (ValueError, TypeError, cv2.error) as error:
            raise OSError(f'Не удалось сформировать JPG кадра. {error}') from error

    def _prepare_export_files(self, staging_dir, frames, doc_format, class_map):
        try:
            assets, sources = self.projects.export_media(frames)
        except ValueError as error:
            raise ExportInputError(str(error)) from error

        archived = {}
        for index, (identity, source) in enumerate(sources.items(), 1):
            self._check_cancelled()
            stem = 'source_video' if len(sources) == 1 else f'source_video_{index}'
            archived[identity] = stem + source.suffix
            shutil.copyfile(source, Path(staging_dir) / archived[identity])
        if len(archived) > 1:
            mapping = {f'{idx}.jpg': archived[source_id]
                       for idx, (_, source_id) in enumerate(assets, 1) if source_id}
            (Path(staging_dir) / 'sources.json').write_text(
                json.dumps(mapping, ensure_ascii=False, indent=2), encoding='utf-8')

        for idx, (frame_data, (source, _)) in enumerate(zip(frames, assets), 1):
            frame_data = _report_frame(frame_data)
            frame_img_name = f"{idx}.jpg"
            frame_doc_name = f"{idx}.pdf" if doc_format == 'pdf' else f"{idx}.txt"
            src_path = str(source)

            dest_img_path = os.path.join(staging_dir, frame_img_name)
            shapes = frame_data.get('shapes', [])

            # Generate crops from clean frame with exact class names and colors
            crops_info = self._generate_frame_crops(src_path, shapes, staging_dir, idx, class_map)

            # RENDER ANNOTATED FRAME (with exact colored contours & class badges, NO interior fill)
            frame_data['width'], frame_data['height'] = self._render_annotated_frame(
                src_path, dest_img_path, shapes, class_map)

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

    def _create_export_archive(self, staging_dir, draft, archive_format):
        if archive_format == 'rar':
            rar_exe = shutil.which('rar')
            if not rar_exe and sys.platform.startswith('win'):
                bundled_rar = Path(r'C:\Program Files\WinRAR\Rar.exe')
                if bundled_rar.is_file():
                    rar_exe = str(bundled_rar)
            if rar_exe:
                rar_path = draft.with_suffix('.rar')
                try:
                    result = subprocess.run([rar_exe, 'a', '-ep', str(rar_path),
                                             *sorted(os.listdir(staging_dir))], cwd=staging_dir,
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if result.returncode == 0 and rar_path.is_file():
                        return rar_path
                except OSError as error:
                    print(f"[!] WinRAR execution failed: {error}")

        zip_path = draft.with_suffix('.zip')
        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as archive:
            for path in sorted(Path(staging_dir).iterdir()):
                archive.write(path, arcname=path.name, compress_type=zipfile.ZIP_DEFLATED
                              if path.suffix in ('.txt', '.json', '.pdf') else zipfile.ZIP_STORED)
        return zip_path

    def _generate_frame_crops(self, img_path, shapes, staging_dir, frame_seq, class_map=None):
        crops = []
        if not shapes or not os.path.exists(img_path):
            return crops

        try:
            with Image.open(img_path) as original:
                im = ImageOps.exif_transpose(original).convert('RGB')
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
        except (OSError, ValueError, TypeError) as error:
            raise OSError(f'Не удалось подготовить вырезки. {error}') from error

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
            BRANDING / 'SigurMark.png',
            "SigurMark.png"
        ]:
            if os.path.exists(cand):
                logo_path = cand
                break

        if logo_path:
            try:
                pdf.image(logo_path, x=10, y=10, h=12)
                pdf.set_y(24)
            except Exception as le:
                print(f"[!] Logo insertion warning: {le}")

        pdf.set_text_color(15, 23, 42)
        pdf.set_font("Arial" if has_arial else "Helvetica", "B", 15)
        pdf.multi_cell(0, 8, "Система интеллектуальной разметки SigurMark (ООО «СигурТех»)", new_x="LMARGIN", new_y="NEXT")

        pdf.set_font("Arial" if has_arial else "Helvetica", "", 10.5)
        pdf.set_text_color(71, 85, 105)
        pdf.cell(0, 6, f"Аналитическое досье кадра №{frame_seq}  |  Разработано компанией «СигурТех» (SigurTech)", new_x="LMARGIN", new_y="NEXT")

        tc = frame_data.get('timecode', '00:00.000')
        w = frame_data.get('width', 1920)
        h = frame_data.get('height', 1080)
        status_text = frame_data['review_text']
        pdf.cell(0, 6, f"Таймкод: {tc}  |  Разрешение: {w}x{h} px  |  Статус: {status_text}", new_x="LMARGIN", new_y="NEXT")
        pdf.ln(3)

        pdf.set_font("Arial" if has_arial else "Helvetica", "B", 13)
        pdf.set_text_color(30, 40, 55)
        pdf.cell(0, 8, "1. Разметка и заметки", new_x="LMARGIN", new_y="NEXT")

        pdf.set_font("Arial" if has_arial else "Helvetica", "", 10.5)
        pdf.set_text_color(50, 60, 75)
        summary = frame_data['report_summary']
        pdf.multi_cell(0, 6, summary, new_x='LMARGIN', new_y='NEXT')

        notes = frame_data.get('user_notes', '').strip()
        if notes:
            pdf.ln(2)
            pdf.set_font("Arial" if has_arial else "Helvetica", "B", 10.5)
            pdf.cell(0, 6, "Заметки оператора:", new_x="LMARGIN", new_y="NEXT")
            pdf.set_font("Arial" if has_arial else "Helvetica", "", 10)
            pdf.multi_cell(0, 5.5, notes, new_x='LMARGIN', new_y='NEXT')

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

                pdf.multi_cell(0, 6, f"{idx}. {cname} | Координаты: [X:{bx}, Y:{by}, W:{bw}, H:{bh} px] | Площадь: {area:,} px²".replace(",", " "), new_x="LMARGIN", new_y="NEXT")

                if os.path.exists(c['crop_path']):
                    try:
                        pdf.image(c['crop_path'], w=50)
                        pdf.ln(2)
                    except Exception as error:
                        raise OSError(f'Не удалось добавить вырезку в PDF. {error}') from error

        pdf.output(pdf_path)

    def _generate_frame_txt(self, txt_path, frame_seq, frame_data, class_map=None):
        tc = frame_data.get('timecode', '00:00.000')
        w = frame_data.get('width', 1920)
        h = frame_data.get('height', 1080)
        status = frame_data['review_text']
        summary = frame_data['report_summary']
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
            f"Статус проверки: {status}",
            f"",
            f"РАЗМЕТКА:",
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
            x, y, bw, bh = _bounds(s)
            area = bw * bh
            lines.append(f"{idx}. {label} | Координаты: [X={x}, Y={y}, W={bw}, H={bh} px] | Площадь: {area:,} px²".replace(",", " "))

        lines.append(f"============================================================")

        with open(txt_path, 'w', encoding='utf-8') as f:
            f.write("\n".join(lines))
