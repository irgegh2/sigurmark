import { t } from './i18n.js';
import { getBounds, escapeXml } from './exporter.js';

class ProjectPanels {
  constructor() {
    this.fileListElem = document.getElementById('fileList');
    this.objectsListElem = document.getElementById('objectsList');
    this.classListElem = document.getElementById('classList');
    this.fileItems = new Map();
    this.activeFile = null;
    this.cropsGrid = document.getElementById('dossierCropsGrid');
    this.cropObserver = null;
  }

  clearDossier(message) {
    this.cropObserver?.disconnect();
    this.cropObserver = null;
    this.cropsGrid.replaceChildren();
    document.getElementById('cropsCountBadge').textContent = '';
    document.getElementById('dossierFrame').textContent = t('Досье');
    document.getElementById('dossierSummaryText').textContent = message;
  }

  renderDossier(cur, engine, position) {
    if (!cur) return;
    const shapes = engine.shapes;

    document.getElementById('dossierFrame').textContent = t('Кадр {0}', String(position + 1).padStart(3, '0'));
    const count = shapes.length;
    const figure = document.documentElement.lang === 'en' ? (count === 1 ? 'shape' : 'shapes')
      : count % 100 >= 11 && count % 100 <= 14 ? t('фигур')
      : count % 10 === 1 ? t('фигура') : count % 10 >= 2 && count % 10 <= 4 ? t('фигуры') : t('фигур');
    document.getElementById('dossierSummaryText').textContent = `${count} ${figure}`;

    // 3. User Notes
    const notesInput = document.getElementById('dossierNotesInput');
    if (notesInput && notesInput.value !== cur.user_notes) notesInput.value = cur.user_notes;

    // 4. Auto-Cropping Gallery
    const cropsGrid = document.getElementById('dossierCropsGrid');
    const badge = document.getElementById('cropsCountBadge');
    if (badge) badge.textContent = shapes.length || '';

    if (!cropsGrid) return;
    this.cropObserver?.disconnect();
    this.cropObserver = null;
    cropsGrid.replaceChildren();

    if (shapes.length === 0) {
      cropsGrid.innerHTML = `<div style="padding: 16px; text-align: center; color: var(--text-dim); font-size: 11px;">${t('Вырезки появятся после добавления фигур.')}</div>`;
      return;
    }

    const image = engine.image;
    const pending = new WeakMap();
    const observer = new IntersectionObserver(entries => {
      if (this.cropObserver !== observer) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const { bounds, thumbnail } = pending.get(entry.target);
        const src = this.createCanvasCrop(bounds, image);
        if (src) thumbnail.src = src;
        observer.unobserve(entry.target);
      }
    }, { root: cropsGrid, rootMargin: '80px 0px' });
    this.cropObserver = observer;

    const cards = document.createDocumentFragment();
    shapes.forEach(shape => {
      const cls = engine.getClassById(shape.classId);
      const bounds = getBounds(shape);

      const card = document.createElement('div');
      card.className = 'crop-card';
      card.title = t('Кликните для выбора на холсте');

      const cname = shape.className || shape.label || shape.name || (cls ? cls.name : t('Объект'));
      card.tabIndex = 0;
      card.setAttribute('role', 'button');
      card.setAttribute('aria-label', t('Выбрать фигуру «{0}»', cname));
      card.innerHTML = `
        <img class="crop-img-thumb" alt="">
        <div class="crop-info">
          <div class="crop-title">${escapeXml(String(cname))}</div>
          <div class="crop-dimensions" title="${bounds.width} × ${bounds.height} px">${t('Подтверждена')}</div>
        </div>
      `;
      card.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          card.click();
        }
      });
      card.addEventListener('click', () => {
        engine.selectShapeById(shape.id);
      });

      cards.appendChild(card);
      if (image) {
        pending.set(card, { bounds, thumbnail: card.querySelector('img') });
        observer.observe(card);
      }
    });
    cropsGrid.appendChild(cards);
  }

  createCanvasCrop(bounds, image) {
    if (!image) return '';
    try {
      const offCanvas = document.createElement('canvas');
      const padX = Math.round(bounds.width * 0.1);
      const padY = Math.round(bounds.height * 0.1);

      const sx = Math.max(0, bounds.xmin - padX);
      const sy = Math.max(0, bounds.ymin - padY);
      const sw = Math.min(image.naturalWidth - sx, bounds.width + padX * 2);
      const sh = Math.min(image.naturalHeight - sy, bounds.height + padY * 2);

      if (sw <= 0 || sh <= 0) return '';
      const scale = Math.min(140 / sw, 105 / sh, 1);
      offCanvas.width = Math.max(1, Math.round(sw * scale));
      offCanvas.height = Math.max(1, Math.round(sh * scale));
      const offCtx = offCanvas.getContext('2d');
      offCtx.drawImage(image, sx, sy, sw, sh, 0, 0, offCanvas.width, offCanvas.height);
      return offCanvas.toDataURL('image/jpeg', 0.85);
    } catch (e) {
      return '';
    }
  }

  renderFileList(images, filteredIndices, activeIndex, openFrame, restoreFrame) {
    const listElem = this.fileListElem;
    listElem.innerHTML = '';
    this.fileItems.clear();
    this.activeFile = null;
    this.updateFilterPillCounts(images);

    if (filteredIndices.length === 0) {
      listElem.innerHTML = `<div style="padding: 20px; text-align: center; color: var(--text-dim); font-size: 12px;">${t('Кадры не найдены')}</div>`;
      return;
    }

    const rows = document.createDocumentFragment();
    filteredIndices.forEach(idx => {
      const img = images[idx];
      const label = img.display_path || img.name;

      const item = document.createElement('div');
      item.className = `file-item ${idx === activeIndex ? 'active' : ''}`;
      item.dataset.index = idx;

      item.innerHTML = `
        <img loading="lazy" decoding="async" alt="" width="50" height="34">
        <div class="file-meta">
          <strong>${String(idx + 1).padStart(3, '0')}</strong>
          <span class="file-name" title="${escapeXml(label)}">${escapeXml(img.timecode || label)}</span>
        </div>
        <span class="file-badge"></span>
      `;

      const preview = item.querySelector('img');
      preview.onerror = () => preview.removeAttribute('src');
      if (!img.missing_media) preview.src = '/thumbnails/' + encodeURIComponent(img.id);
      this.fileItems.set(idx, item);
      if (idx === activeIndex) this.activeFile = item;
      if (img.excluded) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm';
        button.textContent = t('Вернуть');
        button.setAttribute('aria-label', t('Вернуть кадр «{0}»', label));
        button.addEventListener('click', () => restoreFrame(img.id));
        item.querySelector('.file-badge').replaceWith(button);
      } else {
        this.updateFrameBadge(idx, img);
        item.tabIndex = 0;
        item.setAttribute('role', 'button');
        item.addEventListener('click', () => openFrame(img.id));
        item.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openFrame(img.id);
          }
        });
      }
      rows.appendChild(item);
    });
    listElem.appendChild(rows);
  }

  updateFrameBadge(index, frame) {
    const badge = this.fileItems.get(index)?.querySelector('.file-badge');
    if (!badge) return;
    const count = frame.shapes.length;
    const threat = frame.threat_status === 'threat';
    badge.className = `file-badge badge-${threat ? 'threat' : count ? 'labeled' : 'unlabeled'}`;
    badge.textContent = frame.missing_media ? t('Недоступен') : frame.automation?.status === 'reviewed'
      ? t('Проверено') : frame.automation?.proposals?.length ? t('На проверку') : count ? t('Размечен') : t('Без фигур');
  }

  highlightActiveFile(index) {
    const item = this.fileItems.get(index);
    if (item === this.activeFile) return;
    this.activeFile?.classList.remove('active');
    this.activeFile = item;
    if (item) {
      item.classList.add('active');
      item.scrollIntoView({ block: 'nearest' });
    }
  }

  updateFilterPillCounts(images) {
    let total = 0;
    let threat = 0;
    let labeled = 0;
    for (const frame of images) {
      if (frame.excluded) continue;
      total++;
      if (frame.threat_status === 'threat') threat++;
      if (frame.shapes.length) labeled++;
    }
    const unlabeled = total - labeled;

    const pAll = document.querySelector('.filter-pill[data-filter="all"]');
    const pThr = document.querySelector('.filter-pill[data-filter="threat"]');
    const pLab = document.querySelector('.filter-pill[data-filter="labeled"]');
    const pUnl = document.querySelector('.filter-pill[data-filter="unlabeled"]');

    document.querySelector('.filter-pill[data-filter="excluded"]').textContent = `${t('Исключено')} (${images.length - total})`;
    if (pAll) pAll.innerText = `${t('Все')} (${total})`;
    if (pThr) pThr.innerText = `${t('Угрозы')} (${threat})`;
    if (pLab) pLab.innerText = `${t('Размечено')} (${labeled})`;
    if (pUnl) pUnl.innerText = `${t('Без фигур')} (${unlabeled})`;
  }

  renderObjectsList(engine, shortcut, deleteShape) {
    const listElem = this.objectsListElem;
    listElem.innerHTML = '';
    const shapes = engine.shapes;

    if (shapes.length === 0) {
      listElem.innerHTML = `<div style="padding: 24px; text-align: center; color: var(--text-dim); font-size: 12px;">${t('На этом кадре нет объектов.')}<br>${t('Нажмите')} <kbd class="kbd-badge">${escapeXml(shortcut)}</kbd> ${t('или запустите')} <kbd class="kbd-badge">${t('ИИ')}</kbd>.</div>`;
      return;
    }

    shapes.forEach(shape => {
      const cls = engine.getClassById(shape.classId);
      const isSelected = shape.id === engine.selectedShapeId;

      const item = document.createElement('div');
      item.className = `object-item ${isSelected ? 'selected' : ''}`;
      item.dataset.id = shape.id;

      item.innerHTML = `
        <div class="object-info">
          <span class="class-color-badge" style="background-color: ${/^#[a-f\d]{6}$/i.test(cls.color) ? cls.color : '#3b82f6'}"></span>
          <span class="class-name">${escapeXml(String(cls.name))}</span>
        </div>
        <div class="object-actions">
          <button class="btn-ghost-danger btn-delete-obj" title="${t('Удалить объект')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.btn-delete-obj')) {
          deleteShape(shape.id);
          return;
        }
        engine.selectShapeById(shape.id);
      });

      listElem.appendChild(item);
    });
  }

  renderClasses(classes, activeClassId, selectClass, deleteClass, editClass) {
    const list = this.classListElem;
    list.innerHTML = '';

    classes.forEach((cls, idx) => {
      const shortcut = idx < 9 ? (idx + 1) : null;
      const isActive = cls.id === activeClassId;

      const item = document.createElement('div');
      item.className = `class-item ${isActive ? 'active' : ''}`;
      item.dataset.id = cls.id;
      item.tabIndex = 0;
      item.setAttribute('aria-label', cls.name);
      item.setAttribute('role', 'button');
      item.setAttribute('aria-pressed', String(isActive));

      item.innerHTML = `
        <div class="class-info">
          <span class="class-color-badge" style="background-color: ${/^#[a-f\d]{6}$/i.test(cls.color) ? cls.color : '#3b82f6'}"></span>
          <span class="class-name" title="${escapeXml(String(cls.name))}">${escapeXml(String(cls.name))}</span>
        </div>
        <div style="display: flex; align-items: center; gap: 4px;">
          ${shortcut ? `<span class="class-shortcut">${shortcut}</span>` : ''}
          <button type="button" class="edit-class" title="${t('Изменить класс')}" aria-label="${t('Изменить класс')}">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21l5-1L21 7l-4-4L4 16zM14 6l4 4"/></svg>
          </button>
          <button class="btn-ghost-danger btn-delete-class" title="${t('Удалить класс')}" style="padding: 2px;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.edit-class')) return editClass(cls);
        if (e.target.closest('.btn-delete-class')) {
          deleteClass(cls.id);
          return;
        }
        selectClass(cls.id);
      });

      item.addEventListener('keydown', event => {
        if (event.target === item && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          selectClass(cls.id);
        }
      });
      list.appendChild(item);
    });
  }
}

export { ProjectPanels };
