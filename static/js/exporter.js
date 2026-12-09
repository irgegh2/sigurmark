/**
 * SODO (СОДО) - Dataset Exporters & Coordinate Math Engine
 * Formats: YOLO (Detection/Segmentation), COCO JSON, Pascal VOC XML, SODO Project JSON
 */

class DatasetExporter {
  /**
   * Calculate polygon area using Shoelace formula
   * @param {Array<{x: number, y: number}>} points
   * @returns {number}
   */
  static polygonArea(points) {
    if (!points || points.length < 3) return 0;
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const j = (i + 1) % points.length;
      area += points[i].x * points[j].y;
      area -= points[j].x * points[i].y;
    }
    return Math.abs(area) / 2.0;
  }

  /**
   * Get enclosing bounding box for any shape (bbox or polygon)
   * @param {Object} shape
   * @returns {{xmin: number, ymin: number, xmax: number, ymax: number, width: number, height: number}}
   */
  static getBounds(shape) {
    if (shape.type === 'bbox') {
      const xmin = Math.min(shape.x, shape.x + shape.width);
      const ymin = Math.min(shape.y, shape.y + shape.height);
      const width = Math.abs(shape.width);
      const height = Math.abs(shape.height);
      return {
        xmin: Math.round(xmin),
        ymin: Math.round(ymin),
        xmax: Math.round(xmin + width),
        ymax: Math.round(ymin + height),
        width: Math.round(width),
        height: Math.round(height)
      };
    } else if (shape.type === 'polygon' && shape.points && shape.points.length > 0) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      shape.points.forEach(p => {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      });
      return {
        xmin: Math.round(minX),
        ymin: Math.round(minY),
        xmax: Math.round(maxX),
        ymax: Math.round(maxY),
        width: Math.round(maxX - minX),
        height: Math.round(maxY - minY)
      };
    }
    return { xmin: 0, ymin: 0, xmax: 0, ymax: 0, width: 0, height: 0 };
  }

  /**
   * Converts all annotations of a single image to YOLO format text
   * Supports both YOLO Bbox and YOLOv8 Segmentation
   * @param {Object} imageData
   * @param {Array<Object>} classes
   * @param {boolean} segmentationMode - if true, export polygons as segmentation format
   * @returns {string}
   */
  static toYOLO(imageData, classes, segmentationMode = false) {
    if (!imageData || !imageData.shapes || imageData.shapes.length === 0) {
      return '';
    }

    const imgW = imageData.width || 1;
    const imgH = imageData.height || 1;
    const lines = [];

    imageData.shapes.forEach(shape => {
      // Find class index
      const classIdx = classes.findIndex(c => c.id === shape.classId);
      if (classIdx === -1) return;

      if (shape.type === 'bbox' && !segmentationMode) {
        const bounds = this.getBounds(shape);
        // Normalized center and size [0..1]
        const xCenter = (bounds.xmin + bounds.width / 2) / imgW;
        const yCenter = (bounds.ymin + bounds.height / 2) / imgH;
        const normW = bounds.width / imgW;
        const normH = bounds.height / imgH;

        lines.push([
          classIdx,
          xCenter.toFixed(6),
          yCenter.toFixed(6),
          normW.toFixed(6),
          normH.toFixed(6)
        ].join(' '));
      } else if (shape.type === 'polygon' || (shape.type === 'bbox' && segmentationMode)) {
        // YOLO segmentation format: class x1 y1 x2 y2 ... (all normalized 0..1)
        let points = [];
        if (shape.type === 'polygon') {
          points = shape.points;
        } else {
          const b = this.getBounds(shape);
          points = [
            { x: b.xmin, y: b.ymin },
            { x: b.xmax, y: b.ymin },
            { x: b.xmax, y: b.ymax },
            { x: b.xmin, y: b.ymax }
          ];
        }

        const coords = points.map(p => {
          const nx = Math.max(0, Math.min(1, p.x / imgW)).toFixed(6);
          const ny = Math.max(0, Math.min(1, p.y / imgH)).toFixed(6);
          return `${nx} ${ny}`;
        }).join(' ');

        lines.push(`${classIdx} ${coords}`);
      }
    });

    return lines.join('\n');
  }

  /**
   * Generates classes.txt for YOLO
   * @param {Array<Object>} classes
   * @returns {string}
   */
  static toYOLOClassesTxt(classes) {
    return classes.map(c => c.name).join('\n');
  }

  /**
   * Generates data.yaml for YOLOv8/v11
   * @param {Array<Object>} classes
   * @returns {string}
   */
  static toYOLODataYaml(classes) {
    const namesList = classes.map(c => `  ${classes.indexOf(c)}: '${c.name}'`).join('\n');
    return `# SODO - Smart Object Demarcation Operator
# YOLO Dataset Configuration
path: ../dataset
train: images/train
val: images/val

names:
${namesList}

nc: ${classes.length}
`;
  }

  /**
   * Exports full dataset to COCO JSON format
   * @param {Array<Object>} images
   * @param {Array<Object>} classes
   * @returns {string}
   */
  static toCOCO(images, classes) {
    const coco = {
      info: {
        year: new Date().getFullYear(),
        version: "1.0",
        description: "SODO Dataset (COCO format)",
        contributor: "SODO Annotation Tool",
        date_created: new Date().toISOString()
      },
      licenses: [
        {
          id: 1,
          name: "Proprietary",
          url: ""
        }
      ],
      categories: classes.map((c, idx) => ({
        id: idx + 1, // COCO 1-indexed categories
        name: c.name,
        supercategory: "object"
      })),
      images: [],
      annotations: []
    };

    let annotationId = 1;

    images.forEach((img, imgIdx) => {
      const imageId = imgIdx + 1;
      coco.images.push({
        id: imageId,
        width: img.width || 1280,
        height: img.height || 720,
        file_name: img.name,
        license: 1,
        date_captured: new Date().toISOString()
      });

      if (!img.shapes || img.shapes.length === 0) return;

      img.shapes.forEach(shape => {
        const classIdx = classes.findIndex(c => c.id === shape.classId);
        if (classIdx === -1) return;
        const categoryId = classIdx + 1;

        const bounds = this.getBounds(shape);
        let segmentation = [];
        let area = 0;

        if (shape.type === 'polygon' && shape.points && shape.points.length >= 3) {
          const polyCoords = [];
          shape.points.forEach(p => {
            polyCoords.push(Math.round(p.x * 10) / 10);
            polyCoords.push(Math.round(p.y * 10) / 10);
          });
          segmentation = [polyCoords];
          area = Math.round(this.polygonArea(shape.points));
        } else {
          // Bounding box segmentation polygon
          segmentation = [[
            bounds.xmin, bounds.ymin,
            bounds.xmax, bounds.ymin,
            bounds.xmax, bounds.ymax,
            bounds.xmin, bounds.ymax
          ]];
          area = bounds.width * bounds.height;
        }

        coco.annotations.push({
          id: annotationId++,
          image_id: imageId,
          category_id: categoryId,
          segmentation: segmentation,
          area: area,
          bbox: [bounds.xmin, bounds.ymin, bounds.width, bounds.height],
          iscrowd: 0
        });
      });
    });

    return JSON.stringify(coco, null, 2);
  }

  /**
   * Exports an image's annotations to Pascal VOC XML string
   * @param {Object} imageData
   * @param {Array<Object>} classes
   * @returns {string}
   */
  static toPascalVOC(imageData, classes) {
    const filename = imageData.name || "image.jpg";
    const width = imageData.width || 1280;
    const height = imageData.height || 720;
    const depth = 3;

    let objectsXml = '';

    if (imageData.shapes && imageData.shapes.length > 0) {
      imageData.shapes.forEach(shape => {
        const cls = classes.find(c => c.id === shape.classId);
        if (!cls) return;

        const bounds = this.getBounds(shape);
        
        let polyXml = '';
        if (shape.type === 'polygon' && shape.points) {
          const ptsXml = shape.points.map((p, idx) => `      <pt><x>${Math.round(p.x)}</x><y>${Math.round(p.y)}</y></pt>`).join('\n');
          polyXml = `\n    <polygon>\n${ptsXml}\n    </polygon>`;
        }

        objectsXml += `  <object>
    <name>${escapeXml(cls.name)}</name>
    <pose>Unspecified</pose>
    <truncated>0</truncated>
    <difficult>0</difficult>
    <bndbox>
      <xmin>${bounds.xmin}</xmin>
      <ymin>${bounds.ymin}</ymin>
      <xmax>${bounds.xmax}</xmax>
      <ymax>${bounds.ymax}</ymax>
    </bndbox>${polyXml}
  </object>\n`;
      });
    }

    return `<?xml version="1.0" encoding="utf-8"?>
<annotation>
  <folder>images</folder>
  <filename>${escapeXml(filename)}</filename>
  <path>images/${escapeXml(filename)}</path>
  <source>
    <database>SODO Annotation Tool</database>
  </source>
  <size>
    <width>${width}</width>
    <height>${height}</height>
    <depth>${depth}</depth>
  </size>
  <segmented>${imageData.shapes && imageData.shapes.some(s => s.type === 'polygon') ? 1 : 0}</segmented>
${objectsXml}</annotation>`;
  }

  /**
   * Bundles dataset into a ZIP package using JSZip
   * @param {string} format - 'yolo' | 'coco' | 'voc'
   * @param {Array<Object>} images
   * @param {Array<Object>} classes
   * @returns {Promise<Blob>}
   */
  static async exportToZip(format, images, classes) {
    if (typeof JSZip === 'undefined') {
      throw new Error("JSZip library not loaded");
    }

    const zip = new JSZip();

    if (format === 'yolo') {
      const labelsFolder = zip.folder("labels");
      images.forEach(img => {
        const stem = img.name.replace(/\.[^/.]+$/, "");
        const yoloContent = this.toYOLO(img, classes, false);
        labelsFolder.file(`${stem}.txt`, yoloContent);
      });
      zip.file("classes.txt", this.toYOLOClassesTxt(classes));
      zip.file("data.yaml", this.toYOLODataYaml(classes));
    } else if (format === 'coco') {
      const annotationsFolder = zip.folder("annotations");
      const cocoJson = this.toCOCO(images, classes);
      annotationsFolder.file("instances_default.json", cocoJson);
    } else if (format === 'voc') {
      const vocFolder = zip.folder("Annotations");
      images.forEach(img => {
        const stem = img.name.replace(/\.[^/.]+$/, "");
        const vocXml = this.toPascalVOC(img, classes);
        vocFolder.file(`${stem}.xml`, vocXml);
      });
    }

    // Also include metadata backup
    zip.file("sodo_project.json", JSON.stringify({
      version: "1.0",
      created_at: new Date().toISOString(),
      classes: classes,
      images_count: images.length,
      labeled_count: images.filter(i => i.shapes && i.shapes.length > 0).length,
      images: images.map(i => ({
        name: i.name,
        width: i.width,
        height: i.height,
        shapes: i.shapes
      }))
    }, null, 2));

    return await zip.generateAsync({ type: "blob" });
  }

  /**
   * Initiates browser download of a Blob or string
   */
  static downloadFile(content, fileName, mimeType = "application/octet-stream") {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(link.href);
  }
}

function escapeXml(unsafe) {
  return unsafe.replace(/[<>&'"]/g, function (c) {
    switch (c) {
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '&': return '&amp;';
      case '\'': return '&apos;';
      case '"': return '&quot;';
    }
  });
}

window.DatasetExporter = DatasetExporter;
