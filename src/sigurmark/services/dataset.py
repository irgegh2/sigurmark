"""Write confirmed annotations and unmodified images to a dataset ZIP."""
from collections import defaultdict
import json
from math import ceil, floor, isfinite
from pathlib import Path
import re
from xml.etree import ElementTree as XML
from zipfile import ZIP_DEFLATED

from PIL import Image

from .media import IMAGE_FORMATS

DATASET_FORMATS = ('yolo', 'coco', 'voc')


def confirmed_shapes(frame):
    # Older automatic detections shared the manual shapes array.
    return [shape for shape in frame.get('shapes', [])
            if not str(shape.get('id', '')).startswith('shape_ai_')]


def _geometry(shape, size, orientation):
    width, height = size
    polygon = shape.get('type') == 'polygon'
    if polygon:
        points = [(point['x'], point['y']) for point in shape['points']]
    else:
        x, y = shape['x'], shape['y']
        x2, y2 = x + shape['width'], y + shape['height']
        points = [(x, y), (x2, y), (x2, y2), (x, y2)]
        if x2 <= x or y2 <= y:
            raise ValueError('Размер рамки должен быть положительным.')
    if len(points) < 3 or not all(isfinite(x) and isfinite(y) for x, y in points):
        raise ValueError('Геометрия объекта повреждена.')
    inverse = {
        2: lambda x, y: (width - x, y),
        3: lambda x, y: (width - x, height - y),
        4: lambda x, y: (x, height - y),
        5: lambda x, y: (y, x),
        6: lambda x, y: (y, height - x),
        7: lambda x, y: (width - y, height - x),
        8: lambda x, y: (width - y, x),
    }.get(orientation)
    if inverse:
        points = [inverse(x, y) for x, y in points]
    if polygon and any(not 0 <= x <= width or not 0 <= y <= height for x, y in points):
        raise ValueError('Вершины полигона выходят за границы кадра.')
    points = [(max(0, min(width, x)), max(0, min(height, y))) for x, y in points]
    xs, ys = zip(*points)
    bbox = [min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)]
    area = abs(sum(x * y2 - y * x2 for (x, y), (x2, y2) in
                   zip(points, points[1:] + points[:1]))) / 2
    if not area:
        raise ValueError('Площадь объекта равна нулю.')
    return bbox, points, area, polygon


def _voc_xml(entry, annotations, categories):
    width, height = entry['width'], entry['height']
    root = XML.Element('annotation')
    XML.SubElement(root, 'folder').text = Path(entry['file_name']).parent.name
    XML.SubElement(root, 'filename').text = Path(entry['file_name']).name
    size = XML.SubElement(root, 'size')
    for key, value in (('width', width), ('height', height), ('depth', entry['channels'])):
        XML.SubElement(size, key).text = str(value)
    XML.SubElement(root, 'segmented').text = '0'
    for annotation in annotations:
        item = XML.SubElement(root, 'object')
        XML.SubElement(item, 'name').text = categories[annotation['category_id'] - 1]['name']
        XML.SubElement(item, 'difficult').text = '0'
        bbox = XML.SubElement(item, 'bndbox')
        x, y, w, h = annotation['bbox']
        for key, value in zip(('xmin', 'ymin', 'xmax', 'ymax'),
                              (floor(x) + 1, floor(y) + 1, ceil(x + w), ceil(y + h))):
            XML.SubElement(bbox, key).text = str(value)
    return XML.tostring(root, encoding='utf-8', xml_declaration=True)


def write_json(archive, name, data):
    archive.writestr(name, json.dumps(data, ensure_ascii=False, indent=2), compress_type=ZIP_DEFLATED)


def write_dataset(archive, frames, classes, format_name, warnings):
    images, annotations = [], []
    names = {item['id']: ' '.join(item['name'].split()) for item in classes
             if isinstance(item.get('id'), str) and isinstance(item.get('name'), str) and item['name'].strip()}
    category_ids = {key: index for index, key in enumerate(names, 1)}
    categories = [{'id': category_ids[key], 'name': name} for key, name in names.items()]
    image_dir = 'JPEGImages' if format_name == 'voc' else 'images'

    for index, (frame, source, _) in enumerate(frames, 1):
        label = frame.get('display_path') or frame['name']
        try:
            with Image.open(source) as image:
                size, orientation = image.size, image.getexif().get(274)
                channels = len(image.getbands())
                suffix = IMAGE_FORMATS.get(image.format)
                if suffix is None:
                    raise ValueError('Формат исходного изображения не поддерживается.')
        except (OSError, ValueError, Image.DecompressionBombError) as error:
            warnings.append(f'Кадр «{label}» пропущен. {error}')
            continue

        stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', Path(frame['name']).stem)[:52].strip(' .') or 'кадр'
        name = f'{index:06d}-{stem}{suffix}'
        target = f'{image_dir}/{name}'
        archive.write(source, arcname=target)
        images.append({'id': index, 'file_name': target, 'width': size[0], 'height': size[1],
                       'source_id': frame['id'], 'display_path': label, 'channels': channels})
        shapes = confirmed_shapes(frame)
        if len(shapes) != len(frame.get('shapes', [])):
            warnings.append(f'Кадр «{label}» содержит старые неподтверждённые автопредложения.')
        for shape in shapes:
            try:
                bbox, points, area, polygon = _geometry(shape, size, orientation)
            except (KeyError, TypeError, ValueError, OverflowError) as error:
                warnings.append(f'Кадр «{label}», объект {shape.get("id", "без ID")} пропущен. {error}')
                continue
            class_id = shape.get('classId') or shape.get('class_id')
            category = names.get(class_id) or shape.get('className') or shape.get('label') or 'Объект'
            category = ' '.join(str(category).split()) or 'Объект'
            key = class_id or category
            if key not in category_ids:
                category_ids[key] = len(categories) + 1
                categories.append({'id': category_ids[key], 'name': category})
            annotations.append({
                'id': len(annotations) + 1, 'image_id': index, 'category_id': category_ids[key],
                'bbox': bbox, 'area': area, 'iscrowd': 0,
                'segmentation': [[value for point in points for value in point]] if polygon else [],
            })

    by_image = defaultdict(list)
    for annotation in annotations:
        by_image[annotation['image_id']].append(annotation)
    if format_name == 'coco':
        write_json(archive, 'annotations/instances.json', {
            'images': [{key: entry[key] for key in ('id', 'file_name', 'width', 'height')} for entry in images],
            'annotations': annotations, 'categories': categories,
        })
    elif format_name == 'voc':
        for entry in images:
            stem = Path(entry['file_name']).stem
            archive.writestr(f'Annotations/{stem}.xml', _voc_xml(entry, by_image[entry['id']], categories))
        archive.writestr('ImageSets/Main/default.txt', '\n'.join(Path(entry['file_name']).stem for entry in images))
        polygons = [annotation for annotation in annotations if annotation['segmentation']]
        if polygons:
            write_json(archive, 'Annotations/polygons.json', {
                'images': images, 'categories': categories, 'annotations': polygons,
            })
    else:
        segment = any(annotation['segmentation'] for annotation in annotations)
        for entry in images:
            width, height = entry['width'], entry['height']
            lines = []
            for annotation in by_image[entry['id']]:
                x, y, w, h = annotation['bbox']
                if segment:
                    vertices = annotation['segmentation'] or [[x, y, x+w, y, x+w, y+h, x, y+h]]
                    values = [value / (width if index % 2 == 0 else height)
                              for index, value in enumerate(vertices[0])]
                else:
                    values = [(x + w/2)/width, (y + h/2)/height, w/width, h/height]
                lines.append(' '.join([str(annotation['category_id'] - 1), *(f'{value:.8f}' for value in values)]))
            archive.writestr(f'labels/{Path(entry["file_name"]).stem}.txt', '\n'.join(lines))
        archive.writestr('classes.txt', '\n'.join(item['name'] for item in categories))
        write_json(archive, 'dataset.json', {
            'task': 'segment' if segment else 'detect',
            'names': {item['id'] - 1: item['name'] for item in categories},
        })
    return images
