import { t } from './i18n.js';
import { getBounds } from './exporter.js';

const byId = id => document.getElementById(id);

export function resizeShape(shape, axis, value, width, height) {
  const box = getBounds(shape);
  const x = axis === 'xmin' ? Math.min(value, width - box.width) : box.xmin;
  const y = axis === 'ymin' ? Math.min(value, height - box.height) : box.ymin;
  const w = axis === 'width' ? Math.min(value, width - x) : box.width;
  const h = axis === 'height' ? Math.min(value, height - y) : box.height;
  if (shape.type === 'bbox') return { ...shape, x, y, width: w, height: h };
  if (!box.width || !box.height) return shape;
  const points = shape.points.map(p => ({
    x: x + Math.round((p.x - box.xmin) * w / box.width),
    y: y + Math.round((p.y - box.ymin) * h / box.height)
  }));
  if (new Set(points.map(p => [p.x,p.y].join())).size !== points.length) return shape;
  return { ...shape, points };
}

export class Inspector {
  constructor(app) {
    this.app = app;
    byId('clearEmpty').onclick = () => app.purgeEmptyFrames();
    byId('removeObject').onclick = () => { if (!app.editingLocked) app.engine.deleteSelectedShape(); };
    byId('copyObject').onclick = () => {
      app.clipboardShape = app.engine.copySelectedShape();
      if (app.clipboardShape) app.showToast(t('Объект скопирован в буфер.'));
    };
    byId('frameSource').onchange = e => {
      app.sourceFilter = e.target.value;
      app._renderFileList();
      app._updateTimelineInfo();
    };
    byId('objectSearch').oninput = () => this.filter();
    byId('shapeClass').onchange = e => app.setActiveClass(e.target.value);
    for (const input of document.querySelectorAll('[data-axis]')) {
      input.onchange = () => {
        const { engine } = app;
        if (!app.editingLocked && engine.image && input.value && input.validity.valid) {
          app._onShapeModified(engine.shapes.map(s => s.id !== engine.selectedShapeId ? s :
            resizeShape(s, input.dataset.axis, input.valueAsNumber, engine.imageWidth, engine.imageHeight)));
        }
        this.update();
      };
    }
    byId('className').onkeydown = e => { if (e.key === 'Enter') byId('commitClass').click(); };
    byId('commitClass').onclick = () => this.commitClass();
    const color = byId('classColor');
    for (const hex of ['#185b4a','#4596c0','#cb883e','#d25c5a','#945ea9','#5272ce','#81964d']) {
      const button = document.createElement('button');
      button.style.backgroundColor = hex;
      button.title = hex;
      button.onclick = () => { color.value = hex; color.oninput(); };
      color.before(button);
    }
    color.oninput = () => {
      for (const button of byId('swatches').querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.title === color.value));
      }
    };
    document.addEventListener('contextmenu', e => this.context(e), true);
    document.addEventListener('pointerdown', e => { if (!this.menu?.contains(e.target)) this.dismiss(); });
    window.addEventListener('blur', () => this.dismiss());
    window.addEventListener('resize', () => this.dismiss());
    document.addEventListener('keydown', e => {
      if (!this.menu) return;
      e.stopPropagation();
      if (e.key === 'Escape') this.dismiss();
      if (['Tab','ArrowDown','ArrowUp'].includes(e.key)) {
        e.preventDefault();
        const choices = [...this.menu.querySelectorAll('button:enabled')];
        choices.at((choices.indexOf(document.activeElement) + (e.shiftKey || e.key === 'ArrowUp' ? -1 : 1)) % choices.length)?.focus();
      }
    }, true);
  }

  filter() {
    const query = byId('objectSearch').value.trim().toLowerCase();
    for (const row of document.querySelectorAll('.object-item')) {
      row.hidden = !row.querySelector('.class-name').textContent.toLowerCase().includes(query);
    }
  }

  update() {
    const { engine, project, displayedFrame } = this.app;
    this.filter();
    byId('objectCount').textContent = displayedFrame
      ? t('Кадр {0} · объектов {1}', String(project.currentImageIndex + 1).padStart(3,'0'), engine.shapes.length)
      : t('Объекты');
    const shape = engine.shapes.find(s => s.id === engine.selectedShapeId);
    byId('geometry').hidden = !shape;
    if (!shape) return;
    const box = getBounds(shape);
    for (const input of document.querySelectorAll('[data-axis]')) {
      input.value = box[input.dataset.axis];
      input.disabled = !engine.image;
    }
    byId('shapeClass').replaceChildren(...project.classes.map(c => new Option(c.name,c.id,false,c.id === shape.classId)));
  }

  editClass(cls) {
    if (this.app.editingLocked) return;
    this.cls = cls;
    byId('editClassTitle').textContent = cls ? t('Изменить класс') : t('Новый класс');
    byId('classHint').textContent = cls ? t('Изменения применятся ко всем фигурам этого класса.') : t('Класс будет доступен в панели инструментов.');
    byId('className').value = cls?.name || '';
    byId('classError').textContent = '';
    byId('classColor').value = cls?.color || '#185b4a';
    byId('classColor').oninput();
    byId('commitClass').textContent = cls ? t('Сохранить') : t('Добавить класс');
    byId('editClass').showModal();
    byId('className').focus();
  }

  commitClass() {
    const app = this.app;
    if (app.editingLocked) return;
    const name = byId('className').value.trim(), color = byId('classColor').value;
    if (!name || app.project.classes.some(c => c.id !== this.cls?.id && c.name.toLowerCase() === name.toLowerCase())) {
      byId('classError').textContent = t('Укажите уникальное имя класса.');
      return;
    }
    if (!this.cls) app.addClass(name, color);
    else {
      const cls = { ...this.cls, name, color };
      const classes = app.project.classes.map(c => c.id === cls.id ? cls : c);
      const replace = s => s.classId === cls.id ? app._applyClass(s,cls) : s;
      const edits = app.project.images.filter(f => f.shapes.some(s => s.classId === cls.id))
        .map(frame => ({ frame, fields: { shapes: frame.shapes.map(replace) } }));
      app._recordEdit(edits, { classes, activeClassId: app.project.activeClassId });
    }
    byId('editClass').close();
  }

  dismiss() {
    this.menu?.remove();
    this.menu = null;
  }

  context(e) {
    this.dismiss();
    const app = this.app, engine = app.engine;
    if (app.editingLocked || document.querySelector('dialog[open]')) return;
    const row = e.target.closest('.object-item,.timeline-frame,.file-item,.class-item');
    const canvas = e.target === app.canvasElem;
    if (!row && !canvas) return;
    e.preventDefault();
    if (row?.matches('.class-item')) {
      this.editClass(app.project.classes.find(c => c.id === row.dataset.id));
      return;
    }
    let shapeId = row?.dataset.id;
    if (canvas) {
      const rect = e.target.getBoundingClientRect();
      const p = engine.screenToImage(e.clientX-rect.left,e.clientY-rect.top);
      shapeId = engine.findHit(p.x,p.y)?.shape?.id;
      if (!shapeId) {
        const hit = engine.shapes.findLast(s => s.type === 'bbox'
          ? engine.isPointInRect(p.x,p.y,s.x,s.y,s.width,s.height)
          : s.points && engine.isPointInPolygon(p.x,p.y,s.points));
        shapeId = hit?.id;
      }
    }
    const menu = this.menu = document.createElement('div');
    menu.className = 'context-sheet';
    document.body.append(menu);
    const place = () => {
      menu.style.left = Math.max(8, Math.min(innerWidth-menu.offsetWidth-8,e.clientX)) + 'px';
      menu.style.top = Math.max(8, Math.min(innerHeight-menu.offsetHeight-8,e.clientY)) + 'px';
      menu.querySelector('button:enabled')?.focus();
    };
    const action = (label, run, disabled = false, close = true, shortcut = null) => {
      const button = document.createElement('button');
      button.textContent = label;
      if (shortcut) {
        const keys = document.createElement('kbd');
        keys.textContent = app.formatHotkeyDisplay(app.hotkeys[shortcut]).split('   ·   ')[0];
        button.append(keys);
      }
      button.disabled = disabled;
      button.onclick = () => { if (close) this.dismiss(); if (!app.editingLocked) run(); };
      menu.append(button);
    };
    const paste = () => action(t('Вставить фигуру'), () => engine.pasteShape(app.clipboardShape), !app.clipboardShape || !engine.image, true, 'pasteShape');
    if (shapeId) {
      engine.selectShapeById(shapeId);
      action(t('Изменить класс') + '   ›', () => {
        menu.replaceChildren();
        for (const c of app.project.classes) action(c.name, () => app.setActiveClass(c.id));
        place();
      }, false, false);
      action(t('Копировать фигуру'), () => { app.clipboardShape = engine.copySelectedShape(); }, false, true, 'copyShape');
      paste();
      action(t('Удалить фигуру'), () => engine.deleteSelectedShape(), false, true, 'deleteShape');
    } else {
      const index = row?.dataset.frame ? app.project.framesById.get(row.dataset.frame)?.index :
        row ? Number(row.dataset.index) : app.project.currentImageIndex;
      const frame = app.project.images[index];
      if (!frame || frame.excluded) return this.dismiss();
      const onFrame = run => async () => {
        if (app.displayedFrame !== frame) await app._loadImageAtIndex(index);
        if (app.displayedFrame === frame && !app.editingLocked) run();
      };
      if (canvas) paste();
      action(t('Скопировать фигуры с предыдущего'), onFrame(() => app.copyFromPreviousFrame()), index === app.includedIndices[0], true, 'copyPrevFrame');
      action(t('Отметить проверенным'), onFrame(() => byId('markReviewed').click()), frame.automation?.status === 'reviewed' || !!frame.automation?.proposals?.length);
      action(t('Исключить кадр…'), onFrame(() => app.deleteCurrentFrame()), false, true, 'deleteCurrentFrame');
    }
    if (app.isPlaying) app.togglePlayback();
    place();
  }
}
