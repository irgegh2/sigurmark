import { t } from './i18n.js';
/**
 * SODO (СОДО) - High-Performance HTML5 Canvas Annotation Engine
 * Supports Pan/Zoom, Full-Screen Crosshairs, BBox with 8 resize handles,
 * Polygons with vertex editing/insertion, Undo/Redo, and Sub-pixel Precision.
 */

class CanvasEngine {
  constructor(canvasElement, options = {}) {
    this.canvas = canvasElement;
    this.ctx = canvasElement.getContext('2d', { willReadFrequently: false });
    this.options = Object.assign({
      onShapeSelected: () => {},
      onShapeModified: () => {},
      onCursorMove: () => {},
      onZoomChange: () => {},
    }, options);

    // Image & viewport state
    this.image = null;
    this.imageWidth = 0;
    this.imageHeight = 0;
    this.scale = 1.0;
    this.panX = 0;
    this.panY = 0;

    // Tool state: 'select' | 'bbox' | 'polygon'
    this.activeTool = 'bbox';
    this.crosshairEnabled = true;
    this.showLabels = true;
    this.zoomStep = 1.15;
    this.stroke = 1.5;

    // Data state
    this.proposals = [];
    this.selectedProposals = new Set();
    this.shapes = []; // Array of shape objects
    this.selectedShapeId = null;
    this.hoveredShapeId = null;
    this.classes = [];
    this.activeClassId = null;

    // Interaction state
    this.mouseScreenX = 0;
    this.mouseScreenY = 0;
    this.mouseImgX = 0;
    this.mouseImgY = 0;
    this.isMouseDown = false;
    this.isPanning = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.spacePressed = false;

    // Creation & Editing state
    this.bboxStartPoint = null; // {x, y}
    this.polygonPoints = [];   // Array of {x, y} in image coordinates
    this.activeHandle = null;  // For resizing bbox or dragging polygon vertex
    this.dragStartImg = null;  // For moving entire shapes
    this.edgeSplitPoint = null; // Potential new vertex to insert into polygon

    // Bind event handlers
    this._bindEvents();
    this.resizeCanvas();
  }

  // --- Viewport & Coordinate Transforms ---

  resizeCanvas() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    if (rect.width === this.cssWidth && rect.height === this.cssHeight && dpr === this.pixelRatio) return;
    const oldWidth = this.cssWidth ?? rect.width;
    const oldHeight = this.cssHeight ?? rect.height;
    this.pixelRatio = dpr;
    // Changing either bitmap dimension clears the entire canvas in WebKit.
    // Clip a stable, pixel-aligned surface inside the viewport while dragging.
    const capacity = this.bufferSize?.() ?? rect;
    const width = Math.max(rect.width, capacity.width);
    const height = Math.max(rect.height, capacity.height);
    const density = Math.min(dpr, Math.sqrt(12000000 / (width * height)));
    const pixelsWide = Math.ceil(width * density);
    const pixelsHigh = Math.ceil(height * density);
    if (this.canvas.width !== pixelsWide) this.canvas.width = pixelsWide;
    if (this.canvas.height !== pixelsHigh) this.canvas.height = pixelsHigh;
    this.canvas.style.width = pixelsWide / density + 'px';
    this.canvas.style.height = pixelsHigh / density + 'px';
    this.ctx.setTransform(density, 0, 0, density, 0, 0);
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    if (this.image && this.fitMode) {
      this.fitToScreen(false);
    } else {
      this.panX += (rect.width - oldWidth) / 2;
      this.panY += (rect.height - oldHeight) / 2;
    }
    this.render();
  }

  screenToImage(sx, sy) {
    return {
      x: (sx - this.panX) / this.scale,
      y: (sy - this.panY) / this.scale
    };
  }

  imageToScreen(ix, iy) {
    return {
      x: this.panX + ix * this.scale,
      y: this.panY + iy * this.scale
    };
  }

  fitToScreen(schedule = true) {
    if (!this.image || this.imageWidth <= 0 || this.imageHeight <= 0) return;
    this.fitMode = true;
    const availW = Math.max(1, this.cssWidth * .904);
    const availH = Math.max(1, this.cssHeight - 12);

    const scaleW = availW / this.imageWidth;
    const scaleH = availH / this.imageHeight;
    this.scale = Math.min(scaleW, scaleH, 1.0); // Don't upscale past 100% on initial fit
    if (this.scale <= 0) this.scale = 1.0;

    this.panX = Math.round((this.cssWidth - this.imageWidth * this.scale) / 2);
    this.panY = Math.round((this.cssHeight - this.imageHeight * this.scale) / 2);

    this.options.onZoomChange(this.scale);
    if (schedule) this.requestRender();
  }

  setZoom(zoomFactor, centerScreenX = this.cssWidth / 2, centerScreenY = this.cssHeight / 2) {
    this.fitMode = false;
    const oldScale = this.scale;
    const newScale = Math.min(Math.max(0.05, zoomFactor), 32.0);
    if (Math.abs(oldScale - newScale) < 0.0001) return;

    // Zoom centered around (centerScreenX, centerScreenY)
    const imgX = (centerScreenX - this.panX) / oldScale;
    const imgY = (centerScreenY - this.panY) / oldScale;

    this.scale = newScale;
    this.panX = centerScreenX - imgX * this.scale;
    this.panY = centerScreenY - imgY * this.scale;

    this.options.onZoomChange(this.scale);
    this.requestRender();
  }

  reset100() {
    this.setZoom(1.0);
  }

  // --- Image & Shapes Management ---

  setImage(imgElement, initialShapes = []) {
    const preserve = this.keepZoom && this.image && imgElement && !this.fitMode &&
      this.imageWidth === imgElement.naturalWidth && this.imageHeight === imgElement.naturalHeight;
    this.image = imgElement;
    this.imageWidth = imgElement?.naturalWidth || imgElement?.width || 0;
    this.imageHeight = imgElement?.naturalHeight || imgElement?.height || 0;
    this.shapes = structuredClone(initialShapes);
    this.selectedShapeId = null;
    this.cancelGesture();
    if (imgElement && !preserve) this.fitToScreen();
    else this.requestRender();
  }

  setProposals(proposals, selected) {
    this.proposals = proposals;
    this.selectedProposals = selected;
    this.requestRender();
  }

  setClasses(classes, activeClassId) {
    this.classes = classes;
    this.activeClassId = activeClassId;
    this.requestRender();
  }

  setActiveTool(tool) {
    this.activeTool = tool;
    if (this.pointerInside) this._updateCursor();
    this.requestRender();
  }

  get isEditing() {
    return Boolean(this.bboxStartPoint || this.polygonPoints.length || this.activeHandle || this.dragStartImg);
  }

  cancelGesture() {
    this.isMouseDown = false;
    this.isPanning = false;
    this.polygonPoints = [];
    this.bboxStartPoint = null;
    this.activeHandle = null;
    this.dragStartImg = null;
    this.edgeSplitPoint = null;
  }

  getClassById(classId) {
    return this.classes.find(c => c.id === classId) || { name: (this.classes[0]?.name || 'Человек без оружия'), color: (this.classes[0]?.color || '#3b82f6') };
  }

  deleteSelectedShape() {
    if (!this.selectedShapeId) return false;
    this.shapes = this.shapes.filter(s => s.id !== this.selectedShapeId);
    this.selectedShapeId = null;
    this.options.onShapeModified(this.shapes);
    this.requestRender();
    return true;
  }

  selectShapeById(shapeId) {
    this.selectedShapeId = shapeId;
    this.options.onShapeSelected(shapeId);
    this.requestRender();
  }

  copySelectedShape() {
    if (!this.selectedShapeId) return null;
    const shape = this.shapes.find(s => s.id === this.selectedShapeId);
    if (!shape) return null;
    return JSON.parse(JSON.stringify(shape));
  }

  pasteShape(shape) {
    if (!shape) return;
    const cloned = JSON.parse(JSON.stringify(shape));
    cloned.id = 'shape_' + crypto.randomUUID();
    const offset = 20; // small shift
    if (cloned.type === 'bbox') {
      cloned.x = Math.min(Math.max(0, cloned.x + offset), Math.max(0, this.imageWidth - cloned.width));
      cloned.y = Math.min(Math.max(0, cloned.y + offset), Math.max(0, this.imageHeight - cloned.height));
    } else if (cloned.type === 'polygon' && cloned.points) {
      cloned.points = cloned.points.map(p => ({
        x: Math.min(Math.max(0, p.x + offset), this.imageWidth),
        y: Math.min(Math.max(0, p.y + offset), this.imageHeight)
      }));
    }
    this.shapes.push(cloned);
    this.selectedShapeId = cloned.id;
    this.options.onShapeModified(this.shapes);
    this.options.onShapeSelected(cloned.id);
    this.requestRender();
  }

  // --- Geometry Helpers & Hit Testing ---

  isPointInRect(px, py, rx, ry, rw, rh) {
    const xmin = Math.min(rx, rx + rw);
    const xmax = Math.max(rx, rx + rw);
    const ymin = Math.min(ry, ry + rh);
    const ymax = Math.max(ry, ry + rh);
    return px >= xmin && px <= xmax && py >= ymin && py <= ymax;
  }

  isPointInPolygon(px, py, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const xi = points[i].x, yi = points[i].y;
      const xj = points[j].x, yj = points[j].y;
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  distanceToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const l2 = dx * dx + dy * dy;
    if (l2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / l2;
    t = Math.max(0, Math.min(1, t));
    const projX = x1 + t * dx;
    const projY = y1 + t * dy;
    return {
      distance: Math.hypot(px - projX, py - projY),
      point: { x: projX, y: projY },
      t: t
    };
  }

  getBBoxHandles(shape) {
    const xmin = Math.min(shape.x, shape.x + shape.width);
    const xmax = Math.max(shape.x, shape.x + shape.width);
    const ymin = Math.min(shape.y, shape.y + shape.height);
    const ymax = Math.max(shape.y, shape.y + shape.height);
    const xmid = (xmin + xmax) / 2;
    const ymid = (ymin + ymax) / 2;

    return [
      { name: 'tl', x: xmin, y: ymin, cursor: 'nwse-resize' },
      { name: 'tc', x: xmid, y: ymin, cursor: 'ns-resize' },
      { name: 'tr', x: xmax, y: ymin, cursor: 'nesw-resize' },
      { name: 'mr', x: xmax, y: ymid, cursor: 'ew-resize' },
      { name: 'br', x: xmax, y: ymax, cursor: 'nwse-resize' },
      { name: 'bc', x: xmid, y: ymax, cursor: 'ns-resize' },
      { name: 'bl', x: xmin, y: ymax, cursor: 'nesw-resize' },
      { name: 'ml', x: xmin, y: ymid, cursor: 'ew-resize' },
    ];
  }

  _boxHandleAt(shape, x, y) {
    // Use screen-space tolerances, leaving a move target even on small boxes.
    const handles = this.getBBoxHandles(shape);
    const [tl, top, , right, br, bottom, , left] = handles;
    const dx = Math.min(Math.abs(x - tl.x), Math.abs(x - br.x));
    const dy = Math.min(Math.abs(y - tl.y), Math.abs(y - br.y));
    const inside = x >= tl.x && x <= br.x && y >= tl.y && y <= br.y;
    if (inside && dx > (br.x - tl.x) / 4 && dy > (br.y - tl.y) / 4) return null;

    let nearest;
    let distance = 8 / this.scale;
    for (const handle of handles) {
      const d = Math.hypot(x - handle.x, y - handle.y);
      if (d <= distance) {
        nearest = handle;
        distance = d;
      }
    }
    // Between markers, dragging the outline resizes one side.
    const edge = 5 / this.scale;
    if (!nearest && dx <= edge && y >= tl.y && y <= br.y) nearest = x < top.x ? left : right;
    if (!nearest && dy <= edge && x >= tl.x && x <= br.x) nearest = y < right.y ? top : bottom;
    return nearest && { type: 'bbox-handle', handle: nearest.name, shape, cursor: nearest.cursor };
  }

  findHit(imgX, imgY, forceDraw = false) {
    const drawingBox = this.activeTool === 'bbox';
    if (this.activeTool !== 'select' && !drawingBox) return null;
    if (drawingBox && (forceDraw || this.isMouseDown || !this.selectedShapeId)) return null;
    const handleThreshold = 8 / this.scale;

    if (this.selectedShapeId) {
      const selected = this.shapes.find(s => s.id === this.selectedShapeId);
      if (selected) {
        if (selected.type === 'bbox') {
          const handle = this._boxHandleAt(selected, imgX, imgY);
          if (handle) return handle;
          if (drawingBox && this.isPointInRect(imgX, imgY, selected.x, selected.y, selected.width, selected.height)) {
            return { type: 'shape-body', shape: selected, cursor: 'move' };
          }
        } else if (!drawingBox && selected.type === 'polygon' && selected.points) {
          // Vertices
          for (let i = 0; i < selected.points.length; i++) {
            const p = selected.points[i];
            if (Math.hypot(imgX - p.x, imgY - p.y) <= handleThreshold) {
              return { type: 'poly-vertex', index: i, shape: selected, cursor: 'pointer' };
            }
          }
          // Edges for vertex insertion
          for (let i = 0; i < selected.points.length; i++) {
            const p1 = selected.points[i];
            const p2 = selected.points[(i + 1) % selected.points.length];
            const seg = this.distanceToSegment(imgX, imgY, p1.x, p1.y, p2.x, p2.y);
            if (seg.distance <= handleThreshold * 0.8) {
              return { type: 'poly-edge', insertIndex: i + 1, point: seg.point, shape: selected, cursor: 'copy' };
            }
          }
        }
      }
    }

    if (drawingBox) return null;

    // 2. Check shapes body (in reverse z-order)
    for (let i = this.shapes.length - 1; i >= 0; i--) {
      const shape = this.shapes[i];
      if (shape.type === 'bbox') {
        if (this.isPointInRect(imgX, imgY, shape.x, shape.y, shape.width, shape.height)) {
          return { type: 'shape-body', shape: shape, cursor: 'move' };
        }
      } else if (shape.type === 'polygon' && shape.points && shape.points.length >= 3) {
        if (this.isPointInPolygon(imgX, imgY, shape.points)) {
          return { type: 'shape-body', shape: shape, cursor: 'move' };
        }
      }
    }

    return null;
  }

  // --- Event Handling ---

  _bindEvents() {
    this.canvas.addEventListener('wheel', this._onWheel.bind(this), { passive: false });
    this.canvas.addEventListener('mousedown', this._onMouseDown.bind(this));
    window.addEventListener('mousemove', this._onMouseMove.bind(this));
    window.addEventListener('mouseup', this._onMouseUp.bind(this));
    this.canvas.addEventListener('contextmenu', this._onContextMenu.bind(this));
    this.canvas.addEventListener('dblclick', this._onDoubleClick.bind(this));
    this.canvas.addEventListener('pointerenter', () => { this.pointerInside = true; });
    this.canvas.addEventListener('pointerleave', () => {
      this.pointerInside = false;
      this.hoveredShapeId = null;
      this.requestRender();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Alt' && this.pointerInside && !e.repeat) this._updateCursor(true);
      if (e.code === 'Space' && this.pointerInside && !this.spacePressed &&
          !e.target.closest?.('input, textarea, select, button, summary, [contenteditable]')) {
        e.preventDefault();
        this.spacePressed = true;
        this.canvas.style.cursor = 'grab';
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spacePressed = false;
      }
      if ((e.key === 'Alt' || e.code === 'Space') && this.pointerInside) this._updateCursor(e.altKey);
    });

    this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
    this.resizeObserver.observe(this.canvas.parentElement);
  }

  _onWheel(e) {
    e.preventDefault();
    const rect = this.canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    const zoomDelta = e.deltaY < 0 ? this.zoomStep : 1 / this.zoomStep;
    this.setZoom(this.scale * zoomDelta, mouseX, mouseY);
  }

  _onMouseDown(e) {
    if (!this.image) return;
    const rect = this.canvas.getBoundingClientRect();
    this.mouseScreenX = e.clientX - rect.left;
    this.mouseScreenY = e.clientY - rect.top;
    const imgCoord = this.screenToImage(this.mouseScreenX, this.mouseScreenY);
    this.mouseImgX = Math.round(imgCoord.x);
    this.mouseImgY = Math.round(imgCoord.y);

    // Pan with Space or Middle Click
    if (this.spacePressed || e.button === 1) {
      this.isPanning = true;
      this.panStartX = this.mouseScreenX - this.panX;
      this.panStartY = this.mouseScreenY - this.panY;
      this.canvas.style.cursor = 'grabbing';
      return;
    }

    if (e.button !== 0) return; // Left click only for drawing/selecting

    // Resolve the gesture once. A drag cannot turn into a new box mid-edit.
    const hit = this.findHit(imgCoord.x, imgCoord.y, e.altKey);
    if (hit || this.activeTool === 'select') {
      if (hit) {
        this.canvas.style.cursor = hit.cursor;
        if (hit.type === 'bbox-handle') {
          this.activeHandle = {
            type: 'bbox-handle',
            handle: hit.handle,
            startX: this.mouseImgX, startY: this.mouseImgY,
            shape: hit.shape,
            original: { x: hit.shape.x, y: hit.shape.y, w: hit.shape.width, h: hit.shape.height }
          };
        } else if (hit.type === 'poly-vertex') {
          this.activeHandle = {
            type: 'poly-vertex',
            index: hit.index,
            shape: hit.shape
          };
        } else if (hit.type === 'poly-edge') {
          hit.shape.points.splice(hit.insertIndex, 0, { x: Math.round(hit.point.x), y: Math.round(hit.point.y) });
          this.activeHandle = {
            type: 'poly-vertex',
            index: hit.insertIndex,
            shape: hit.shape
          };
        } else if (hit.type === 'shape-body') {
          this.selectedShapeId = hit.shape.id;
          this.options.onShapeSelected(hit.shape.id);
          this.dragStartImg = {
            x: this.mouseImgX,
            y: this.mouseImgY,
            shape: hit.shape,
            origX: hit.shape.x,
            origY: hit.shape.y,
            origPoints: hit.shape.points ? JSON.parse(JSON.stringify(hit.shape.points)) : null
          };
        }
      } else {
        this.selectedShapeId = null;
        this.options.onShapeSelected(null);
      }
      this.requestRender();
      return;
    }

    // --- Mode: BBOX ---
    if (this.activeTool === 'bbox') {
      this.hoveredShapeId = null;
      this.canvas.style.cursor = 'crosshair';
      this.isMouseDown = true;
      this.bboxStartPoint = {
        x: Math.max(0, Math.min(this.imageWidth, this.mouseImgX)),
        y: Math.max(0, Math.min(this.imageHeight, this.mouseImgY))
      };
      return;
    }

    // --- Mode: POLYGON ---
    if (this.activeTool === 'polygon') {
      const clickPt = {
        x: Math.max(0, Math.min(this.imageWidth, this.mouseImgX)),
        y: Math.max(0, Math.min(this.imageHeight, this.mouseImgY))
      };

      if (this.polygonPoints.length >= 3) {
        // Check snap to first vertex
        const firstPt = this.polygonPoints[0];
        const snapThreshold = 12 / this.scale;
        if (Math.hypot(clickPt.x - firstPt.x, clickPt.y - firstPt.y) <= snapThreshold) {
          this._finalizePolygon();
          return;
        }
      }

      this.polygonPoints.push(clickPt);
      this.requestRender();
      return;
    }
  }

  _onMouseMove(e) {
    if (e.target !== this.canvas && !this.isPanning && !this.isMouseDown &&
        !this.activeHandle && !this.dragStartImg) return;
    const rect = this.canvas.getBoundingClientRect();
    this.mouseScreenX = e.clientX - rect.left;
    this.mouseScreenY = e.clientY - rect.top;
    const imgCoord = this.screenToImage(this.mouseScreenX, this.mouseScreenY);
    this.mouseImgX = Math.round(imgCoord.x);
    this.mouseImgY = Math.round(imgCoord.y);

    // Notify cursor position to UI status bar
    this.options.onCursorMove({
      imgX: this.mouseImgX,
      imgY: this.mouseImgY,
      inBounds: this.mouseImgX >= 0 && this.mouseImgX <= this.imageWidth &&
                this.mouseImgY >= 0 && this.mouseImgY <= this.imageHeight
    });

    // Panning
    if (this.isPanning) {
      this.panX = this.mouseScreenX - this.panStartX;
      this.panY = this.mouseScreenY - this.panStartY;
      this.requestRender();
      return;
    }

    // Resizing BBox handle
    if (this.activeHandle && this.activeHandle.type === 'bbox-handle') {
      const shape = this.activeHandle.shape;
      const orig = this.activeHandle.original;
      const dx = this.mouseImgX - this.activeHandle.startX;
      const dy = this.mouseImgY - this.activeHandle.startY;
      const right = orig.x + orig.w;
      const bottom = orig.y + orig.h;
      const handle = this.activeHandle.handle;
      // Preserve the grab offset and keep the opposite side fixed.
      if (handle.endsWith('l')) {
        shape.x = Math.max(0, Math.min(right - Math.min(4, orig.w), orig.x + dx));
        shape.width = right - shape.x;
      } else if (handle.endsWith('r')) {
        shape.width = Math.max(Math.min(4, orig.w), Math.min(this.imageWidth - orig.x, orig.w + dx));
      }
      if (handle.startsWith('t')) {
        shape.y = Math.max(0, Math.min(bottom - Math.min(4, orig.h), orig.y + dy));
        shape.height = bottom - shape.y;
      } else if (handle.startsWith('b')) {
        shape.height = Math.max(Math.min(4, orig.h), Math.min(this.imageHeight - orig.y, orig.h + dy));
      }
      this.requestRender();
      return;
    }

    // Moving Polygon Vertex
    if (this.activeHandle && this.activeHandle.type === 'poly-vertex') {
      const shape = this.activeHandle.shape;
      const p = shape.points[this.activeHandle.index];
      p.x = Math.max(0, Math.min(this.imageWidth, this.mouseImgX));
      p.y = Math.max(0, Math.min(this.imageHeight, this.mouseImgY));
      this.requestRender();
      return;
    }

    // Moving Entire Shape Body
    if (this.dragStartImg) {
      const dx = this.mouseImgX - this.dragStartImg.x;
      const dy = this.mouseImgY - this.dragStartImg.y;
      const shape = this.dragStartImg.shape;

      if (shape.type === 'bbox') {
        let newX = this.dragStartImg.origX + dx;
        let newY = this.dragStartImg.origY + dy;
        // Clamp to image boundaries
        newX = Math.max(0, Math.min(this.imageWidth - shape.width, newX));
        newY = Math.max(0, Math.min(this.imageHeight - shape.height, newY));
        shape.x = Math.round(newX);
        shape.y = Math.round(newY);
      } else if (shape.type === 'polygon' && this.dragStartImg.origPoints) {
        shape.points = this.dragStartImg.origPoints.map(p => ({
          x: Math.max(0, Math.min(this.imageWidth, Math.round(p.x + dx))),
          y: Math.max(0, Math.min(this.imageHeight, Math.round(p.y + dy)))
        }));
      }
      this.requestRender();
      return;
    }

    this._updateCursor(e.altKey);
    this.requestRender();
  }

  _updateCursor(forceDraw = false) {
    if (this.spacePressed || this.activeHandle || this.dragStartImg) return;
    const { x, y } = this.screenToImage(this.mouseScreenX, this.mouseScreenY);
    const hit = this.findHit(x, y, forceDraw);
    this.canvas.style.cursor = hit?.cursor || (this.activeTool === 'select' ? 'default' : 'crosshair');
    this.hoveredShapeId = hit?.shape.id ?? null;
  }

  _onMouseUp(e) {
    if (this.isPanning) {
      this.isPanning = false;
      this.canvas.style.cursor = this.spacePressed ? 'grab' : (this.activeTool === 'select' ? 'default' : 'crosshair');
      return;
    }

    // Finalize BBox drawing
    if (this.activeTool === 'bbox' && this.isMouseDown && this.bboxStartPoint) {
      this.isMouseDown = false;
      const endPt = {
        x: Math.max(0, Math.min(this.imageWidth, this.mouseImgX)),
        y: Math.max(0, Math.min(this.imageHeight, this.mouseImgY))
      };

      const x = Math.min(this.bboxStartPoint.x, endPt.x);
      const y = Math.min(this.bboxStartPoint.y, endPt.y);
      const width = Math.abs(endPt.x - this.bboxStartPoint.x);
      const height = Math.abs(endPt.y - this.bboxStartPoint.y);

      // Only save if dimensions > 4px (filters out accidental clicks)
      if (width >= 4 && height >= 4) {
        const cls = this.getClassById(this.activeClassId);
        const clsName = cls ? cls.name : (this.classes[0]?.name || 'Человек без оружия');
        const clsColor = cls ? cls.color : (this.classes[0]?.color || '#3b82f6');

        const newShape = {
          id: 'shape_' + crypto.randomUUID(),
          type: 'bbox',
          classId: this.activeClassId,
          className: clsName,
          label: clsName,
          name: clsName,
          color: clsColor,
          x: x,
          y: y,
          width: width,
          height: height
        };
        this.shapes.push(newShape);
        this.selectedShapeId = newShape.id;
      }
      this.bboxStartPoint = null;
      if (width >= 4 && height >= 4) this.options.onShapeModified(this.shapes);
      this._updateCursor(e.altKey);
      this.requestRender();
      return;
    }

    // Finalize handle resize or shape drag
    if (this.activeHandle || this.dragStartImg) {
      this.activeHandle = null;
      this.dragStartImg = null;
      this.options.onShapeModified(this.shapes);
      this._updateCursor(e.altKey);
      this.requestRender();
    }
  }

  _onContextMenu(e) {
    e.preventDefault();
    if (this.activeTool === 'polygon' && this.polygonPoints.length >= 3) {
      this._finalizePolygon();
    }
  }

  _onDoubleClick(e) {
    if (this.activeTool === 'polygon' && this.polygonPoints.length >= 3) {
      this._finalizePolygon();
    }
  }

  _finalizePolygon() {
    if (this.polygonPoints.length < 3) {
      this.polygonPoints = [];
      this.requestRender();
      return;
    }
    const cls = this.getClassById(this.activeClassId);
    const clsName = cls ? cls.name : (this.classes[0]?.name || 'Человек без оружия');
    const clsColor = cls ? cls.color : (this.classes[0]?.color || '#3b82f6');

    const newShape = {
      id: 'shape_' + crypto.randomUUID(),
      type: 'polygon',
      classId: this.activeClassId,
      className: clsName,
      label: clsName,
      name: clsName,
      color: clsColor,
      points: JSON.parse(JSON.stringify(this.polygonPoints))
    };
    this.shapes.push(newShape);
    this.selectedShapeId = newShape.id;
    this.polygonPoints = [];
    this.options.onShapeModified(this.shapes);
    this.requestRender();
  }

  // --- Rendering Pipeline ---

  requestRender() {
    if (!this._renderPending) {
      this._renderPending = true;
      requestAnimationFrame(() => {
        this._renderPending = false;
        this.render();
      });
    }
  }

  render() {
    const ctx = this.ctx;
    const w = this.cssWidth;
    const h = this.cssHeight;

    ctx.clearRect(0, 0, w, h);

    if (!this.image) {
      return;
    }

    // 1. Draw image background shadow & bounds
    const imgScreen = this.imageToScreen(0, 0);
    const imgScreenW = this.imageWidth * this.scale;
    const imgScreenH = this.imageHeight * this.scale;

    ctx.save();
    // Draw active image with crisp rendering
    ctx.imageSmoothingEnabled = this.smooth || this.scale < 3.0;
    ctx.drawImage(this.image, imgScreen.x, imgScreen.y, imgScreenW, imgScreenH);

    // Image border outline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
    ctx.lineWidth = 1;
    ctx.strokeRect(imgScreen.x, imgScreen.y, imgScreenW, imgScreenH);
    ctx.restore();

    // 2. Draw existing shapes
    this.shapes.forEach(shape => {
      this._drawShape(shape);
    });

    if (this.proposals.length) {
      ctx.save();
      ctx.strokeStyle = '#bee6ff';
      ctx.setLineDash([5, 4]);
      for (const proposal of this.proposals) {
        if (![proposal.x, proposal.y, proposal.width, proposal.height].every(Number.isFinite)) continue;
        const pos = this.imageToScreen(proposal.x, proposal.y);
        ctx.lineWidth = this.selectedProposals.has(proposal.id) ? 2 : 1.25;
        ctx.strokeRect(pos.x, pos.y, proposal.width * this.scale, proposal.height * this.scale);
      }
      ctx.restore();
    }

    // 3. Draw active in-progress shape
    if (this.activeTool === 'bbox' && this.bboxStartPoint && this.isMouseDown) {
      this._drawInProgressBBox();
    } else if (this.activeTool === 'polygon' && this.polygonPoints.length > 0) {
      this._drawInProgressPolygon();
    }

    // 4. Draw collision-free class badges on top of all shapes
    if (this.showLabels) {
      this._drawAllShapeBadges();
    }

    // 5. Draw Crosshairs (`прицел на весь экран`)
    if (this.pointerInside && this.crosshairEnabled && (this.activeTool === 'bbox' || this.activeTool === 'polygon') && !this.spacePressed) {
      this._drawCrosshair();
    }
  }

  _drawShape(shape) {
    const ctx = this.ctx;
    const cls = this.getClassById(shape.classId);
    const isSelected = shape.id === this.selectedShapeId;
    const isHovered = shape.id === this.hoveredShapeId;

    ctx.save();

    const baseColor = cls.color || '#3b82f6';
    ctx.strokeStyle = baseColor;
    ctx.lineWidth = this.stroke + (isSelected || isHovered ? 0.5 : 0);
    if (this.fill) ctx.fillStyle = hexToRgba(baseColor, this.fill);

    if (shape.type === 'bbox') {
      const p1 = this.imageToScreen(shape.x, shape.y);
      const sw = shape.width * this.scale;
      const sh = shape.height * this.scale;

      if (this.fill) ctx.fillRect(p1.x, p1.y, sw, sh);
      ctx.strokeRect(p1.x, p1.y, sw, sh);

      // Resize handles if selected
      if (isSelected) {
        this._drawBBoxHandles(shape);
      }
    } else if (shape.type === 'polygon' && shape.points && shape.points.length > 0) {
      ctx.beginPath();
      const firstPt = this.imageToScreen(shape.points[0].x, shape.points[0].y);
      ctx.moveTo(firstPt.x, firstPt.y);

      for (let i = 1; i < shape.points.length; i++) {
        const pt = this.imageToScreen(shape.points[i].x, shape.points[i].y);
        ctx.lineTo(pt.x, pt.y);
      }
      ctx.closePath();
      if (this.fill) ctx.fill();
      ctx.stroke();

      // Draw vertices
      if (isSelected || isHovered) {
        shape.points.forEach((p, idx) => {
          const sp = this.imageToScreen(p.x, p.y);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, isSelected ? 5 : 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#ffffff';
          ctx.fill();
          ctx.strokeStyle = baseColor;
          ctx.lineWidth = 2;
          ctx.stroke();
        });
      }
    }

    ctx.restore();
  }

  _drawAllShapeBadges() {
    if (!this.shapes.length && !this.proposals.length) return;

    const ctx = this.ctx;
    ctx.save();
    ctx.font = '500 11px system-ui, sans-serif';

    // 1. Collect screen bounding boxes and text metrics for each shape
    const badgeItems = [];
    for (const [index, shape] of [...this.shapes, ...this.proposals].entries()) {
      const proposal = index >= this.shapes.length;
      const cls = this.getClassById(shape.classId);

      let sx1, sy1, sx2, sy2;
      if (proposal || shape.type === 'bbox') {
        if (![shape.x, shape.y, shape.width, shape.height].every(Number.isFinite)) continue;
        const p1 = this.imageToScreen(shape.x, shape.y);
        const sw = shape.width * this.scale;
        const sh = shape.height * this.scale;
        sx1 = p1.x;
        sy1 = p1.y;
        sx2 = sx1 + sw;
        sy2 = sy1 + sh;
      } else if (shape.type === 'polygon' && shape.points && shape.points.length > 0) {
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const pt of shape.points) {
          const sp = this.imageToScreen(pt.x, pt.y);
          if (sp.x < minX) minX = sp.x;
          if (sp.x > maxX) maxX = sp.x;
          if (sp.y < minY) minY = sp.y;
          if (sp.y > maxY) maxY = sp.y;
        }
        sx1 = minX;
        sy1 = minY;
        sx2 = maxX;
        sy2 = maxY;
      } else {
        continue;
      }

      if (sx2 <= 0 || sx1 >= this.cssWidth || sy2 <= 0 || sy1 >= this.cssHeight) continue;
      const label = proposal ? `${shape.className || shape.label || t('Объект')} · ${t('предложение')}` : cls.name || shape.label || shape.className || t('Объект');
      const color = proposal ? '#bee6ff' : '#f1f8f3';
      const badgeW = Math.round(ctx.measureText(label).width + 12);
      const badgeH = 18;
      const area = Math.max(1, (sx2 - sx1) * (sy2 - sy1));
      badgeItems.push({
        text: label,
        color,
        badgeW,
        badgeH,
        sx1,
        sy1,
        sx2,
        sy2,
        area
      });
    }

    // 2. Sort by bounding box area descending:
    // Large shapes (e.g. Person) get placed first at standard position,
    // smaller shapes (e.g. Weapon) get placed next and avoid collisions.
    badgeItems.sort((a, b) => b.area - a.area);

    const placedBadges = []; // list of { x1, y1, x2, y2 }

    const rectsOverlap = (r1, r2, pad = 2) => {
      return !(r1.x2 + pad <= r2.x1 || r1.x1 >= r2.x2 + pad || r1.y2 + pad <= r2.y1 || r1.y1 >= r2.y2 + pad);
    };

    const calcOverlapArea = (r1, r2) => {
      const ox = Math.max(0, Math.min(r1.x2, r2.x2) - Math.max(r1.x1, r2.x1));
      const oy = Math.max(0, Math.min(r1.y2, r2.y2) - Math.max(r1.y1, r2.y1));
      return ox * oy;
    };

    const maxCanvasW = this.cssWidth;
    const maxCanvasH = this.cssHeight;

    for (const item of badgeItems) {
      const { text, color, badgeW, badgeH, sx1, sy1, sx2, sy2 } = item;

      // Candidate placement slots:
      // 1. Above top-left (standard)
      // 2. Below bottom-left (smart shift for weapon or top-clipped shapes)
      // 3. Inside top-left
      // 4. Above top-right
      // 5. Below bottom-right
      // 6. Inside bottom-left
      const candidates = [
        { x: sx1, y: sy1 - badgeH - 2 },
        { x: sx1, y: sy2 + 2 },
        { x: sx1 + 4, y: sy1 + 4 },
        { x: sx2 - badgeW, y: sy1 - badgeH - 2 },
        { x: sx2 - badgeW, y: sy2 + 2 },
        { x: sx1 + 4, y: sy2 - badgeH - 4 }
      ];

      let bestPos = null;
      let minOverlapArea = Infinity;

      for (const cand of candidates) {
        let cx = Math.max(2, Math.min(maxCanvasW - badgeW - 2, cand.x));
        let cy = Math.max(2, Math.min(maxCanvasH - badgeH - 2, cand.y));

        const candRect = { x1: cx, y1: cy, x2: cx + badgeW, y2: cy + badgeH };

        let totalOverlap = 0;
        let hasCollision = false;

        for (const pb of placedBadges) {
          if (rectsOverlap(candRect, pb)) {
            hasCollision = true;
            totalOverlap += calcOverlapArea(candRect, pb);
          }
        }

        if (!hasCollision) {
          bestPos = { x: cx, y: cy };
          break; // Found perfect collision-free placement!
        }

        if (totalOverlap < minOverlapArea) {
          minOverlapArea = totalOverlap;
          bestPos = { x: cx, y: cy };
        }
      }

      if (!bestPos) {
        bestPos = { x: Math.max(2, sx1), y: Math.max(2, sy1 - badgeH - 2) };
      }

      const finalRect = {
        x1: bestPos.x,
        y1: bestPos.y,
        x2: bestPos.x + badgeW,
        y2: bestPos.y + badgeH
      };
      placedBadges.push(finalRect);

      ctx.fillStyle = '#0c1713';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(finalRect.x1, finalRect.y1, badgeW, badgeH, 3);
      else ctx.rect(finalRect.x1, finalRect.y1, badgeW, badgeH);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.fillText(text, finalRect.x1 + 6, finalRect.y1 + 13);
    }

    ctx.restore();
  }

  _drawLabel(text, x, y, color) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, monospace';
    const textWidth = ctx.measureText(text).width;
    const badgeW = textWidth + 12;
    const badgeH = 18;

    // Draw above shape or flip below if too close to top
    const by = (y - badgeH < 0) ? y : y - badgeH;

    ctx.fillStyle = 'rgba(12, 16, 23, 0.88)';
    ctx.fillRect(x, by, badgeW, badgeH);

    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.strokeRect(x, by, badgeW, badgeH);

    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, x + 6, by + 13);
    ctx.restore();
  }

  _drawBBoxHandles(shape) {
    const handles = this.getBBoxHandles(shape);
    const ctx = this.ctx;
    const handleRadius = 3;

    ctx.save();
    handles.forEach(h => {
      const sp = this.imageToScreen(h.x, h.y);
      ctx.fillStyle = '#d7f0e2';
      ctx.strokeStyle = '#18362b';
      ctx.lineWidth = 1;
      ctx.fillRect(sp.x - handleRadius, sp.y - handleRadius, handleRadius * 2, handleRadius * 2);
      ctx.strokeRect(sp.x - handleRadius, sp.y - handleRadius, handleRadius * 2, handleRadius * 2);
    });
    ctx.restore();
  }

  _drawInProgressBBox() {
    const ctx = this.ctx;
    const p1 = this.imageToScreen(this.bboxStartPoint.x, this.bboxStartPoint.y);
    const p2 = { x: this.mouseScreenX, y: this.mouseScreenY };

    const rx = Math.min(p1.x, p2.x);
    const ry = Math.min(p1.y, p2.y);
    const rw = Math.abs(p2.x - p1.x);
    const rh = Math.abs(p2.y - p1.y);

    const cls = this.getClassById(this.activeClassId);
    const color = cls.color || '#3b82f6';

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    ctx.setLineDash([5, 5]);

    // Pure stroke only (no interior fill)
    ctx.strokeRect(rx, ry, rw, rh);

    // Dimension tooltip
    const realW = Math.round(rw / this.scale);
    const realH = Math.round(rh / this.scale);
    const dimText = `${realW} × ${realH} px`;
    ctx.setLineDash([]);
    ctx.font = '11px monospace';
    const textWidth = ctx.measureText(dimText).width;

    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.fillRect(rx, ry + rh + 4, textWidth + 8, 18);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(dimText, rx + 4, ry + rh + 17);
    ctx.restore();
  }

  _drawInProgressPolygon() {
    const ctx = this.ctx;
    const cls = this.getClassById(this.activeClassId);
    const color = cls.color || '#3b82f6';

    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.fillStyle = hexToRgba(color, 0.2);

    ctx.beginPath();
    const firstScreen = this.imageToScreen(this.polygonPoints[0].x, this.polygonPoints[0].y);
    ctx.moveTo(firstScreen.x, firstScreen.y);

    for (let i = 1; i < this.polygonPoints.length; i++) {
      const sp = this.imageToScreen(this.polygonPoints[i].x, this.polygonPoints[i].y);
      ctx.lineTo(sp.x, sp.y);
    }

    // Rubberband line to mouse
    ctx.lineTo(this.mouseScreenX, this.mouseScreenY);
    ctx.stroke();

    // Check snap highlight
    if (this.polygonPoints.length >= 3) {
      const snapDist = Math.hypot(this.mouseScreenX - firstScreen.x, this.mouseScreenY - firstScreen.y);
      if (snapDist <= 15) {
        ctx.beginPath();
        ctx.arc(firstScreen.x, firstScreen.y, 8, 0, Math.PI * 2);
        ctx.fillStyle = '#10b981';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }

    // Vertices dots
    this.polygonPoints.forEach(p => {
      const sp = this.imageToScreen(p.x, p.y);
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
    });

    ctx.restore();
  }

  _drawCrosshair() {
    const ctx = this.ctx;
    const x = this.mouseScreenX;
    const y = this.mouseScreenY;
    const w = this.cssWidth;
    const h = this.cssHeight;

    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';

    // Full screen horizontal line
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();

    // Full screen vertical line
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();

    ctx.restore();
  }
}

function hexToRgba(hex, alpha = 1) {
  let c = hex.replace('#', '');
  if (c.length === 3) {
    c = c.split('').map(x => x + x).join('');
  }
  const num = parseInt(c, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export { CanvasEngine };
