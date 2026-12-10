import { DatasetExporter, escapeXml } from './exporter.js';

class ProjectPanels {
  constructor() {
    this.fileListElem = document.getElementById('fileList');
    this.objectsListElem = document.getElementById('objectsList');
    this.classListElem = document.getElementById('classList');
    this.fileItems = new Map();
    this.activeFile = null;
  }

  renderDossier(cur, engine) {
    if (!cur) return;
    const shapes = engine.shapes;

    // 1. Update Threat Banner
    const banner = document.getElementById('dossierThreatBanner');
    const icon = document.getElementById('dossierThreatIcon');
    const title = document.getElementById('dossierThreatTitle');

    banner.className = `threat-banner ${cur.threat_status}`;
    if (cur.threat_status === 'threat') {
      icon.innerText = '🔴';
      title.innerText = 'УГРОЗА: Обнаружен человек с оружием!';
    } else if (cur.threat_status === 'warning') {
      icon.innerText = '🟡';
      title.innerText = 'ВНИМАНИЕ: Зафиксированы люди в кадре';
    } else {
      icon.innerText = '🟢';
      title.innerText = 'ШТАТНО: Угроз не обнаружено';
    }

    // 2. Summary Text
    const summaryElem = document.getElementById('dossierSummaryText');
    if (summaryElem) {
      summaryElem.innerText = cur.summary || (shapes.length > 0 ? `Всего объектов на кадре: ${shapes.length}.` : 'Кадр пуст.');
    }

    // 3. User Notes
    const notesInput = document.getElementById('dossierNotesInput');
    if (notesInput) {
      notesInput.value = cur.user_notes || '';
    }

    // 4. Auto-Cropping Gallery
    const cropsGrid = document.getElementById('dossierCropsGrid');
    const badge = document.getElementById('cropsCountBadge');
    if (badge) badge.innerText = `${shapes.length} шт.`;

    if (!cropsGrid) return;
    cropsGrid.innerHTML = '';

    if (shapes.length === 0) {
      cropsGrid.innerHTML = `<div style="padding: 16px; text-align: center; color: var(--text-dim); font-size: 11px;">Разметьте человека или оружие для создания автоматических кропов</div>`;
      return;
    }

    // Render crop thumbnail for every shape using canvas
    shapes.forEach((shape, idx) => {
      const cls = engine.getClassById(shape.classId);
      const bounds = DatasetExporter.getBounds(shape);

      const card = document.createElement('div');
      card.className = 'crop-card';
      card.title = 'Кликните для выбора на холсте';

      const cropDataUrl = this.createCanvasCrop(bounds, engine);
      const cname = shape.className || shape.label || shape.name || (cls ? cls.name : 'Объект');
      const color = (cls ? cls.color : null) || shape.color || '#3b82f6';

      // Smart Category Pill Identification
      let tagType = 'person';
      let tagLabel = '🔷 Человек';
      const lower = cname.toLowerCase();
      if (lower.includes('с оружием') || lower.includes('угроза')) {
        tagType = 'threat';
        tagLabel = '🔴 Угроза';
      } else if (lower.includes('оружие') || lower.includes('автомат') || lower.includes('пистолет') || lower.includes('дробовик') || lower.includes('винтовка') || lower.includes('нож') || lower.includes('холодное')) {
        tagType = 'weapon';
        tagLabel = '🔶 Оружие';
      } else if (lower.includes('без оружия') || lower.includes('человек') || lower.includes('персона') || lower.includes('субъект')) {
        tagType = 'person';
        tagLabel = '🔷 Человек';
      } else {
        tagType = 'neutral';
        tagLabel = '⚪ Объект';
      }

      const areaPx = (bounds.width * bounds.height).toLocaleString('ru-RU');

      card.innerHTML = `
        <img class="crop-img-thumb" src="${cropDataUrl}" alt="${escapeXml(String(cname))}">
        <div class="crop-info">
          <div class="crop-tag-pill ${tagType}">${tagLabel}</div>
          <div class="crop-title" style="color: ${/^#[a-f\d]{6}$/i.test(color) ? color : '#3b82f6'}">${escapeXml(String(cname))}</div>
          <div class="crop-dimensions">${bounds.width} × ${bounds.height} px <span style="font-size: 10px; color: var(--text-dim);">(${areaPx} px²)</span></div>
          <div style="font-size: 10px; color: var(--text-dim);">X: ${bounds.xmin}, Y: ${bounds.ymin}</div>
        </div>
      `;

      card.addEventListener('click', () => {
        engine.selectShapeById(shape.id);
      });

      cropsGrid.appendChild(card);
    });
  }

  createCanvasCrop(bounds, engine) {
    if (!engine.image) return '';
    try {
      const offCanvas = document.createElement('canvas');
      const padX = Math.round(bounds.width * 0.1);
      const padY = Math.round(bounds.height * 0.1);

      const sx = Math.max(0, bounds.xmin - padX);
      const sy = Math.max(0, bounds.ymin - padY);
      const sw = Math.min(engine.imageWidth - sx, bounds.width + padX * 2);
      const sh = Math.min(engine.imageHeight - sy, bounds.height + padY * 2);

      offCanvas.width = 80;
      offCanvas.height = 80;
      const offCtx = offCanvas.getContext('2d');
      offCtx.drawImage(engine.image, sx, sy, sw, sh, 0, 0, 80, 80);
      return offCanvas.toDataURL('image/jpeg', 0.85);
    } catch (e) {
      return '';
    }
  }

  renderFileList(images, filteredIndices, activeIndex, openFrame) {
    const listElem = this.fileListElem;
    listElem.innerHTML = '';
    this.fileItems.clear();
    this.activeFile = null;
    this.updateFilterPillCounts(images);

    if (filteredIndices.length === 0) {
      listElem.innerHTML = `<div style="padding: 20px; text-align: center; color: var(--text-dim); font-size: 12px;">Кадры не найдены</div>`;
      return;
    }

    filteredIndices.forEach(idx => {
      const img = images[idx];
      const count = (img.shapes && img.shapes.length) || 0;
      const isThreat = img.threat_status === 'threat';

      const item = document.createElement('div');
      item.className = `file-item ${idx === activeIndex ? 'active' : ''}`;
      item.dataset.index = idx;

      let badgeClass = 'badge-unlabeled';
      let badgeText = 'нет';
      if (isThreat) {
        badgeClass = 'badge-threat';
        badgeText = `⚠️ ${count}`;
      } else if (count > 0) {
        badgeClass = 'badge-labeled';
        badgeText = `+${count}`;
      }

      item.innerHTML = `
        <div class="file-meta">
          <span style="font-size: 11px; font-family: monospace; color: var(--text-dim); min-width: 22px;">#${idx + 1}</span>
          <span class="file-name" title="${escapeXml(img.name)}">${escapeXml(img.name)}</span>
        </div>
        <span class="file-badge ${badgeClass}">${badgeText}</span>
      `;

      item.addEventListener('click', () => {
        openFrame(idx);
      });

      this.fileItems.set(idx, item);
      if (idx === activeIndex) this.activeFile = item;
      listElem.appendChild(item);
    });

  }

  highlightActiveFile(index) {
    const item = this.fileItems.get(index);
    if (item === this.activeFile) return;
    this.activeFile?.classList.remove('active');
    this.activeFile = item;
    if (item) {
      item.classList.add('active');
      item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  updateFilterPillCounts(images) {
    const total = images.length;
    const threat = images.filter(i => i.threat_status === 'threat').length;
    const labeled = images.filter(i => i.shapes && i.shapes.length > 0).length;
    const unlabeled = total - labeled;

    const pAll = document.querySelector('.filter-pill[data-filter="all"]');
    const pThr = document.querySelector('.filter-pill[data-filter="threat"]');
    const pLab = document.querySelector('.filter-pill[data-filter="labeled"]');
    const pUnl = document.querySelector('.filter-pill[data-filter="unlabeled"]');

    if (pAll) pAll.innerText = `Все (${total})`;
    if (pThr) pThr.innerText = `Угрозы (${threat})`;
    if (pLab) pLab.innerText = `Размечено (${labeled})`;
    if (pUnl) pUnl.innerText = `Пусто (${unlabeled})`;
  }

  renderObjectsList(engine) {
    const listElem = this.objectsListElem;
    listElem.innerHTML = '';
    const shapes = engine.shapes;

    document.getElementById('objectsCountBadge').innerText = shapes.length;

    if (shapes.length === 0) {
      listElem.innerHTML = `<div style="padding: 24px; text-align: center; color: var(--text-dim); font-size: 12px;">На этом кадре нет объектов.<br>Нажмите <kbd class="kbd-badge">W / Ц</kbd> или запустите <kbd class="kbd-badge">ИИ</kbd>.</div>`;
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
          <button class="btn-ghost-danger btn-delete-obj" title="Удалить объект">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.btn-delete-obj')) {
          engine.selectedShapeId = shape.id;
          engine.deleteSelectedShape();
          return;
        }
        engine.selectShapeById(shape.id);
      });

      listElem.appendChild(item);
    });
  }

  renderClasses(classes, activeClassId, selectClass, deleteClass) {
    const list = this.classListElem;
    list.innerHTML = '';

    classes.forEach((cls, idx) => {
      const shortcut = idx < 9 ? (idx + 1) : null;
      const isActive = cls.id === activeClassId;

      const item = document.createElement('div');
      item.className = `class-item ${isActive ? 'active' : ''}`;
      item.dataset.id = cls.id;

      item.innerHTML = `
        <div class="class-info">
          <span class="class-color-badge" style="background-color: ${/^#[a-f\d]{6}$/i.test(cls.color) ? cls.color : '#3b82f6'}"></span>
          <span class="class-name" title="${escapeXml(String(cls.name))}">${escapeXml(String(cls.name))}</span>
        </div>
        <div style="display: flex; align-items: center; gap: 4px;">
          ${shortcut ? `<span class="class-shortcut">${shortcut}</span>` : ''}
          <button class="btn-ghost-danger btn-delete-class" title="Удалить класс" style="padding: 2px;">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      `;

      item.addEventListener('click', (e) => {
        if (e.target.closest('.btn-delete-class')) {
          deleteClass(cls.id);
          return;
        }
        selectClass(cls.id);
      });

      list.appendChild(item);
    });
  }
}

export { ProjectPanels };
