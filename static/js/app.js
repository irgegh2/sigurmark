/**
 * SigurMark (СигурМарк) 2.0 - Main Application Controller | СигурТех
 * Handles Video-to-Frames Pipeline, AI Threat/Weapon Detection,
 * Dossier Auto-Cropping, Frame Purging, and Strict Flat Dataset Export.
 */

// Mapping of physical keyboard codes to Russian keyboard symbols
const CODE_TO_RU = {
  'KeyQ': 'Й', 'KeyW': 'Ц', 'KeyE': 'У', 'KeyR': 'К', 'KeyT': 'Е', 'KeyY': 'Н', 'KeyU': 'Г',
  'KeyI': 'Ш', 'KeyO': 'Щ', 'KeyP': 'З', 'BracketLeft': 'Х', 'BracketRight': 'Ъ',
  'KeyA': 'Ф', 'KeyS': 'Ы', 'KeyD': 'В', 'KeyF': 'А', 'KeyG': 'П', 'KeyH': 'Р',
  'KeyJ': 'О', 'KeyK': 'Л', 'KeyL': 'Д', 'Semicolon': 'Ж', 'Quote': 'Э',
  'KeyZ': 'Я', 'KeyX': 'Ч', 'KeyC': 'С', 'KeyV': 'М', 'KeyB': 'И', 'KeyN': 'Т',
  'KeyM': 'Ь', 'Comma': 'Б', 'Period': 'Ю'
};

const DEFAULT_HOTKEYS = {
  toolBbox: { label: 'Инструмент Bounding Box (Прямоугольник)', code: 'KeyW', ctrl: false, shift: false, alt: false, altCodes: ['KeyW'], ruChar: 'Ц' },
  toolPolygon: { label: 'Инструмент Polygon (Полигон)', code: 'KeyP', ctrl: false, shift: false, alt: false, altCodes: ['KeyP'], ruChar: 'З' },
  toolSelect: { label: 'Режим выбора и редактирования фигур', code: 'KeyV', ctrl: false, shift: false, alt: false, altCodes: ['Escape'], ruChar: 'М' },
  prevImage: { label: 'Предыдущий кадр', code: 'KeyA', ctrl: false, shift: false, alt: false, altCodes: ['ArrowLeft'], ruChar: 'Ф' },
  nextImage: { label: 'Следующий кадр', code: 'KeyD', ctrl: false, shift: false, alt: false, altCodes: ['ArrowRight'], ruChar: 'В' },
  copyPrevFrame: { label: 'Копировать всю разметку с пред. кадра', code: 'KeyV', ctrl: true, shift: true, alt: false, altCodes: [], ruChar: 'М' },
  deleteCurrentFrame: { label: 'Удалить текущий кадр', code: 'Delete', ctrl: false, shift: true, alt: false, altCodes: ['Backspace'], ruChar: null },
  undo: { label: 'Отменить действие (Undo)', code: 'KeyZ', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'Я' },
  copyShape: { label: 'Копировать выбранную фигуру', code: 'KeyC', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'С' },
  pasteShape: { label: 'Вставить фигуру из буфера', code: 'KeyV', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'М' },
  deleteShape: { label: 'Удалить выбранную фигуру', code: 'Delete', ctrl: false, shift: false, alt: false, altCodes: ['Backspace'], ruChar: null },
  fitScreen: { label: 'Вписать изображение в экран', code: 'KeyF', ctrl: false, shift: false, alt: false, altCodes: [], ruChar: 'А' },
  resetZoom: { label: 'Масштаб 100% (1:1)', code: 'Digit0', ctrl: false, shift: false, alt: false, altCodes: ['Numpad0'], ruChar: null },
  showHelp: { label: 'Справка и настройка клавиш', code: 'KeyH', ctrl: false, shift: false, alt: false, altCodes: ['Slash'], ruChar: 'Р' }
};

class SodoApp {
  constructor() {
    this.images = [];
    this.currentImageIndex = -1;
    this.filterMode = 'all'; // 'all' | 'threat' | 'labeled' | 'unlabeled'
    this.searchQuery = '';
    this.clipboardShape = null;

    // Buffer for last annotated frame
    this.lastAnnotatedShapes = null;
    this.lastAnnotatedImageName = null;

    // Video State
    this.currentVideoMeta = null;
    this.isPlaying = false;
    this.playbackTimer = null;

    // Hotkey Management State
    this.hotkeys = this._loadHotkeys();
    this.recordingAction = null;

    // Threat and Weapon Classes Palette
    this.classes = [
      { id: 'cls_person_clean', name: 'Человек без оружия', color: '#3b82f6' },
      { id: 'cls_threat_gun', name: 'Человек с оружием', color: '#ef4444' },
      { id: 'cls_weapon_rifle', name: 'Автомат', color: '#f59e0b' },
      { id: 'cls_weapon_pistol', name: 'Пистолет', color: '#f59e0b' },
      { id: 'cls_weapon_shotgun', name: 'Дробовик', color: '#f59e0b' },
      { id: 'cls_weapon_knife', name: 'Холодное оружие', color: '#f59e0b' }
    ];
    this.activeClassId = this.classes[0].id;

    // DOM Elements
    this.canvasElem = document.getElementById('annotationCanvas');
    this.fileListElem = document.getElementById('fileList');
    this.objectsListElem = document.getElementById('objectsList');
    this.classListElem = document.getElementById('classList');
    this.dropzoneElem = document.getElementById('dropzoneOverlay');
    this.statsElem = document.getElementById('headerStats');
    this.hotkeysModal = document.getElementById('hotkeysModal');
    this.videoModal = document.getElementById('videoExtractModal');
    this.guideModal = document.getElementById('guideModal');
    this.timelineSlider = document.getElementById('timelineSlider');

    // Initialize Canvas Engine
    this.engine = new CanvasEngine(this.canvasElem, {
      onShapeCreated: (shape) => this._onShapeCreated(shape),
      onShapeSelected: (shapeId) => this._onShapeSelected(shapeId),
      onShapeModified: (shapes) => this._onShapeModified(shapes),
      onCursorMove: (info) => this._onCursorMove(info),
      onZoomChange: (zoom) => this._onZoomChange(zoom),
    });

    this.engine.setClasses(this.classes, this.activeClassId);

    // Setup UI & Events
    this.initTheme();
    this._bindHotkeys();
    this._bindUIEvents();
    this._renderClasses();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    this._checkServerAndLoadState();
  }

  // --- Theme Management (Light / Dark) ---

  initTheme() {
    const saved = localStorage.getItem('sodo_theme') || 'dark';
    this.setTheme(saved);
  }

  setTheme(theme) {
    this.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('sodo_theme', theme);

    const btn = document.getElementById('btnThemeToggle');
    if (btn) {
      if (theme === 'light') {
        btn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg><span>Тёмная</span>`;
        btn.title = "Переключить на тёмную тему";
      } else {
        btn.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg><span>Светлая</span>`;
        btn.title = "Переключить на светлую тему";
      }
    }

    if (this.engine) {
      this.engine.requestRender();
    }
  }

  toggleTheme() {
    this.setTheme(this.theme === 'light' ? 'dark' : 'light');
  }

  // --- Hotkeys & Keybinding Logic ---

  _loadHotkeys() {
    try {
      const saved = localStorage.getItem('sodo_custom_hotkeys');
      if (saved) return Object.assign({}, DEFAULT_HOTKEYS, JSON.parse(saved));
    } catch (e) {}
    return JSON.parse(JSON.stringify(DEFAULT_HOTKEYS));
  }

  _saveHotkeys() {
    try {
      localStorage.setItem('sodo_custom_hotkeys', JSON.stringify(this.hotkeys));
    } catch (e) {}
  }

  resetHotkeys() {
    this.hotkeys = JSON.parse(JSON.stringify(DEFAULT_HOTKEYS));
    this._saveHotkeys();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    this.showToast('Горячие клавиши сброшены к стандартным настройкам.', 'success');
  }

  formatHotkeyDisplay(def) {
    const parts = [];
    if (def.ctrl) parts.push('Ctrl');
    if (def.alt) parts.push('Alt');
    if (def.shift) parts.push('Shift');

    let mainKey = def.code;
    if (mainKey.startsWith('Key')) {
      const letter = mainKey.replace('Key', '');
      const ru = CODE_TO_RU[mainKey] || def.ruChar || '';
      mainKey = ru ? `${letter} (${ru})` : letter;
    } else if (mainKey.startsWith('Digit')) {
      mainKey = mainKey.replace('Digit', '');
    } else if (mainKey === 'Escape') mainKey = 'Esc';
    else if (mainKey === 'ArrowLeft') mainKey = '←';
    else if (mainKey === 'ArrowRight') mainKey = '→';

    parts.push(mainKey);
    let str = parts.join(' + ');

    if (def.altCodes && def.altCodes.length > 0) {
      const altNames = def.altCodes.map(c => (c === 'Escape' ? 'Esc' : (c === 'ArrowLeft' ? '←' : (c === 'ArrowRight' ? '→' : c))));
      str += ' / ' + altNames.join(' / ');
    }
    return str;
  }

  _renderHotkeysTable() {
    const tbody = document.getElementById('hotkeyTableBody');
    if (!tbody) return;
    tbody.innerHTML = '';

    Object.keys(this.hotkeys).forEach(actionKey => {
      const def = this.hotkeys[actionKey];
      const tr = document.createElement('tr');
      const isRecording = this.recordingAction === actionKey;
      const displayStr = isRecording ? '[ Нажмите любую клавишу... ]' : this.formatHotkeyDisplay(def);

      tr.innerHTML = `
        <td><div style="font-weight: 500;">${def.label}</div></td>
        <td style="text-align: right;">
          <kbd class="kbd-badge ${isRecording ? 'recording' : ''}" data-action="${actionKey}" title="Кликните для переназначения">
            ${displayStr}
          </kbd>
        </td>
      `;

      tr.querySelector('.kbd-badge').addEventListener('click', (e) => {
        e.stopPropagation();
        this.recordingAction = actionKey;
        this._renderHotkeysTable();
        this.showToast(`Нажмите новую клавишу для "${def.label}"...`, 'info');
      });

      tbody.appendChild(tr);
    });
  }

  _finishRecordingHotkey(e) {
    if (!this.recordingAction) return;
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;

    e.preventDefault();
    e.stopPropagation();

    const actionKey = this.recordingAction;
    const code = e.code;
    const ru = CODE_TO_RU[code] || null;

    const hasCtrlOrCmd = Boolean(e.ctrlKey || e.metaKey);
    this.hotkeys[actionKey] = {
      label: this.hotkeys[actionKey].label,
      code: code,
      ctrl: hasCtrlOrCmd,
      shift: e.shiftKey,
      alt: e.altKey,
      altCodes: [],
      ruChar: ru
    };

    const updatedDisplay = this.formatHotkeyDisplay(this.hotkeys[actionKey]);
    this.recordingAction = null;
    this._saveHotkeys();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    this.showToast(`Клавиша для "${this.hotkeys[actionKey].label}" назначена: ${updatedDisplay}`, 'success');
  }

  _updateToolbarBadges() {
    const setBadge = (elemId, actionKey) => {
      const el = document.getElementById(elemId);
      if (el && this.hotkeys[actionKey]) {
        const def = this.hotkeys[actionKey];
        if (def.code.startsWith('Key')) {
          const letter = def.code.replace('Key', '');
          const ru = CODE_TO_RU[def.code] || '';
          el.innerText = ru ? `${letter} / ${ru}` : letter;
        } else {
          el.innerText = def.code;
        }
      }
    };
    setBadge('toolBadgeBbox', 'toolBbox');
    setBadge('toolBadgePolygon', 'toolPolygon');
    setBadge('toolBadgeSelect', 'toolSelect');
    setBadge('toolBadgeFit', 'fitScreen');
  }

  matchesHotkey(e, actionKey) {
    const def = this.hotkeys[actionKey];
    if (!def) return false;

    // Cross-platform: Support both Ctrl (Windows/Linux) and Cmd (macOS e.metaKey)
    const hasCtrlOrCmd = Boolean(e.ctrlKey || e.metaKey);
    if (Boolean(def.ctrl) !== hasCtrlOrCmd) return false;
    if (Boolean(def.shift) !== Boolean(e.shiftKey)) return false;
    if (Boolean(def.alt) !== Boolean(e.altKey)) return false;

    if (e.code === def.code) return true;
    if (def.altCodes && def.altCodes.includes(e.code)) return true;
    if (def.ruChar && e.key.toUpperCase() === def.ruChar.toUpperCase()) return true;

    return false;
  }

  // --- Video Pipeline & Extraction ---

  async handleVideoFile(file) {
    this.showToast('Загрузка и анализ параметров видео...', 'info');
    try {
      const res = await fetch('/api/video/upload', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name)
        },
        body: file
      });
      const data = await res.json();
      if (data.status === 'ok') {
        this.currentVideoMeta = data.video;
        this._showVideoExtractModal(data.video);
      } else {
        this.showToast('Ошибка при загрузке видео: ' + data.message, 'error');
      }
    } catch (e) {
      console.error(e);
      this.showToast('Сбой загрузки видеофайла.', 'error');
    }
  }

  async loadDemoVideo() {
    this.showToast('Загрузка демонстрационного видео с угрозой...', 'info');
    try {
      const res = await fetch('/api/video/demo_load');
      const data = await res.json();
      if (data.status === 'ok') {
        this.currentVideoMeta = data.video;
        this._showVideoExtractModal(data.video);
      } else {
        this.showToast('Ошибка загрузки демо-видео.', 'error');
      }
    } catch (e) {
      this.showToast('Не удалось загрузить демо-видео.', 'error');
    }
  }

  _showVideoExtractModal(meta) {
    const box = document.getElementById('videoMetaBox');
    const labelTotal = document.getElementById('labelTotalFramesCount');
    if (box) {
      box.innerHTML = `
        <strong>Файл:</strong> ${meta.original_filename}<br>
        <strong>Длительность:</strong> ${meta.duration_formatted} (${meta.duration_sec} сек)<br>
        <strong>Разрешение:</strong> ${meta.width} × ${meta.height} px  |  <strong>FPS:</strong> ${meta.fps}<br>
        <strong>Всего кадров в видео:</strong> <span style="color: var(--accent-green); font-weight: 700;">${meta.total_frames}</span>
      `;
    }
    if (labelTotal) labelTotal.innerText = meta.total_frames;

    document.getElementById('inputCustomFrameCount').value = Math.min(100, meta.total_frames);
    document.getElementById('videoExtractProgress').style.display = 'none';
    this.videoModal.classList.add('open');
  }

  async extractVideoFrames(count) {
    const progressDiv = document.getElementById('videoExtractProgress');
    const fill = document.getElementById('extractProgressBarFill');
    const txt = document.getElementById('extractProgressText');
    progressDiv.style.display = 'block';
    fill.style.width = '30%';
    txt.innerText = 'Извлечение кадров из видео (OpenCV)...';

    try {
      const res = await fetch('/api/video/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: count })
      });
      fill.style.width = '80%';
      const data = await res.json();
      if (data.status === 'ok') {
        fill.style.width = '100%';
        txt.innerText = 'Готово!';
        setTimeout(() => {
          this.videoModal.classList.remove('open');
          this._loadExtractedFrames(data.frames);
        }, 300);
      } else {
        this.showToast('Ошибка раскадровки: ' + data.message, 'error');
      }
    } catch (e) {
      this.showToast('Ошибка при извлечении кадров.', 'error');
    }
  }

  _loadExtractedFrames(frames) {
    this.images = frames.map(f => ({
      id: f.id,
      name: f.name,
      url: f.url,
      timecode: f.timecode,
      sequence_idx: f.sequence_idx,
      width: f.width,
      height: f.height,
      shapes: f.shapes || [],
      threat_status: f.threat_status || 'clear',
      summary: f.summary || '',
      user_notes: f.user_notes || ''
    }));

    this.currentImageIndex = 0;
    this.dropzoneElem.classList.add('hidden');

    this._updateTimelineRange();
    this._loadImageAtIndex(0);
    this._renderFileList();
    this._updateStats();

    this.showToast(`Извлечено ${this.images.length} кадров. Готово к разметке!`, 'success');
  }

  // --- Image Navigation & Timeline Scrubbing ---

  _updateTimelineRange() {
    const slider = this.timelineSlider;
    if (this.images.length > 0) {
      slider.min = 0;
      slider.max = this.images.length - 1;
      slider.value = this.currentImageIndex >= 0 ? this.currentImageIndex : 0;
    } else {
      slider.min = 0;
      slider.max = 0;
      slider.value = 0;
    }
  }

  async _loadImageAtIndex(index) {
    if (index < 0 || index >= this.images.length) return;

    // Save previous frame state before switching
    // Save previous frame state before switching
    if (this.currentImageIndex >= 0 && this.currentImageIndex < this.images.length && this.currentImageIndex !== index) {
      const curShapes = JSON.parse(JSON.stringify(this.engine.shapes));
      curShapes.forEach(s => {
        const cls = this.engine.getClassById(s.classId) || this.classes.find(c => c.id === s.classId);
        if (cls) {
          s.className = cls.name;
          s.label = cls.name;
          s.name = cls.name;
          s.color = cls.color;
        }
      });
      this.images[this.currentImageIndex].shapes = curShapes;
      if (curShapes.length > 0) {
        this.lastAnnotatedShapes = curShapes;
        this.lastAnnotatedImageName = this.images[this.currentImageIndex].name;
      }
    }

    this.currentImageIndex = index;
    const curImg = this.images[index];

    // Concurrency sequence guard for rapid scrolling
    this._loadSeq = (this._loadSeq || 0) + 1;
    const currentSeq = this._loadSeq;

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        if (currentSeq !== this._loadSeq) {
          resolve();
          return;
        }
        curImg.width = img.naturalWidth;
        curImg.height = img.naturalHeight;
        this.engine.setImage(img, curImg.shapes || []);

        this._renderObjectsList();
        this._renderDossier();
        this._updateHUD();
        this._highlightActiveFile();
        this._updateTimelineInfo();
        this._updateStats();
        resolve();
      };
      img.onerror = () => {
        if (currentSeq !== this._loadSeq) {
          resolve();
          return;
        }
        // Retry with timestamp to bypass stale/interrupted cache
        const retryImg = new Image();
        retryImg.onload = () => {
          if (currentSeq !== this._loadSeq) {
            resolve();
            return;
          }
          curImg.width = retryImg.naturalWidth;
          curImg.height = retryImg.naturalHeight;
          this.engine.setImage(retryImg, curImg.shapes || []);
          this._renderObjectsList();
          this._renderDossier();
          this._updateHUD();
          this._highlightActiveFile();
          this._updateTimelineInfo();
          this._updateStats();
          resolve();
        };
        retryImg.onerror = () => {
          if (currentSeq === this._loadSeq) {
            this.showToast(`Ошибка загрузки кадра ${curImg.name}`, 'error');
          }
          resolve();
        };
        retryImg.src = curImg.url + (curImg.url.includes('?') ? '&' : '?') + 'retry=' + Date.now();
      };
      img.src = curImg.url + (curImg.url.includes('?') ? '&' : '?') + 't=' + (curImg._rev || index);
    });
  }

  prevImage() {
    if (this.images.length === 0) return;
    this._saveCurrentShapes();
    const filtered = this.getFilteredIndices();
    const curPos = filtered.indexOf(this.currentImageIndex);
    if (curPos > 0) this._loadImageAtIndex(filtered[curPos - 1]);
    else if (curPos === -1 && filtered.length > 0) this._loadImageAtIndex(filtered[0]);
  }

  nextImage() {
    if (this.images.length === 0) return;
    this._saveCurrentShapes();
    const filtered = this.getFilteredIndices();
    const curPos = filtered.indexOf(this.currentImageIndex);
    if (curPos !== -1 && curPos < filtered.length - 1) this._loadImageAtIndex(filtered[curPos + 1]);
    else if (curPos === -1 && filtered.length > 0) this._loadImageAtIndex(filtered[0]);
  }

  togglePlayback() {
    if (this.images.length <= 1) return;
    this.isPlaying = !this.isPlaying;
    const btn = document.getElementById('btnTimelinePlay');
    if (this.isPlaying) {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
      this.playbackTimer = setInterval(() => {
        if (this.currentImageIndex >= this.images.length - 1) {
          this.togglePlayback();
          return;
        }
        this._loadImageAtIndex(this.currentImageIndex + 1);
      }, 100); // 10 FPS preview
    } else {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  _updateTimelineInfo() {
    if (this.currentImageIndex < 0 || this.currentImageIndex >= this.images.length) return;
    const cur = this.images[this.currentImageIndex];
    this.timelineSlider.value = this.currentImageIndex;

    const info = document.getElementById('timelineCurrentInfo');
    const alert = document.getElementById('timelineThreatAlert');

    const tc = cur.timecode || '00:00.000';
    if (info) info.innerText = `⏱ ${tc}  (Кадр ${this.currentImageIndex + 1} из ${this.images.length})`;

    if (alert) {
      if (cur.threat_status === 'threat') {
        alert.innerText = '🔴 УГРОЗА В КАДРЕ';
        alert.style.color = 'var(--accent-red)';
      } else if (cur.threat_status === 'warning') {
        alert.innerText = '🟡 ВНИМАНИЕ';
        alert.style.color = 'var(--accent-amber)';
      } else {
        alert.innerText = '';
      }
    }
  }

  _saveCurrentShapes() {
    if (this.currentImageIndex >= 0 && this.currentImageIndex < this.images.length) {
      const curShapes = JSON.parse(JSON.stringify(this.engine.shapes));
      curShapes.forEach(s => {
        const cls = this.engine.getClassById(s.classId) || this.classes.find(c => c.id === s.classId);
        if (cls) {
          s.className = cls.name;
          s.label = cls.name;
          s.name = cls.name;
          s.color = cls.color;
        }
      });
      this.images[this.currentImageIndex].shapes = curShapes;
      if (curShapes.length > 0) {
        this.lastAnnotatedShapes = curShapes;
        this.lastAnnotatedImageName = this.images[this.currentImageIndex].name;
      }
      this._updateFrameThreatStatus();
      this.saveState();
    }
  }

  copyFromPreviousFrame() {
    if (this.images.length === 0) return;
    let sourceShapes = null;
    let sourceName = '';

    if (this.currentImageIndex > 0) {
      const prevImg = this.images[this.currentImageIndex - 1];
      if (prevImg.shapes && prevImg.shapes.length > 0) {
        sourceShapes = prevImg.shapes;
        sourceName = prevImg.name;
      }
    }

    if (!sourceShapes && this.lastAnnotatedShapes && this.lastAnnotatedShapes.length > 0) {
      sourceShapes = this.lastAnnotatedShapes;
      sourceName = this.lastAnnotatedImageName || 'предыдущего размеченного кадра';
    }

    if (!sourceShapes || sourceShapes.length === 0) {
      this.showToast('Нет разметки на предыдущем кадре для копирования.', 'info');
      return;
    }

    this.engine.pushUndoState();
    const cloned = sourceShapes.map(s => {
      const c = JSON.parse(JSON.stringify(s));
      c.id = 'shape_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);
      return c;
    });

    this.engine.shapes = cloned;
    this.images[this.currentImageIndex].shapes = JSON.parse(JSON.stringify(cloned));
    this.lastAnnotatedShapes = JSON.parse(JSON.stringify(cloned));

    this._updateFrameThreatStatus();
    this._renderObjectsList();
    this._renderDossier();
    this._renderFileList();
    this._updateStats();
    this.engine.requestRender();
    this.saveState();

    this.showToast(`Скопировано ${cloned.length} объектов с кадра "${sourceName}"!`, 'success');
  }

  // --- Frame Deletion & Purging ---

  deleteCurrentFrame() {
    if (this.images.length === 0 || this.currentImageIndex === -1) return;
    const removedName = this.images[this.currentImageIndex].name;
    this.images.splice(this.currentImageIndex, 1);

    if (this.images.length === 0) {
      this.currentImageIndex = -1;
      this.dropzoneElem.classList.remove('hidden');
      this.engine.setImage(null, []);
      this._renderFileList();
      this._renderObjectsList();
      this._renderDossier();
      this._updateStats();
      this._updateTimelineRange();
      this.showToast(`Кадр ${removedName} удален. Проект пуст.`, 'info');
      return;
    }

    if (this.currentImageIndex >= this.images.length) {
      this.currentImageIndex = this.images.length - 1;
    }

    this._updateTimelineRange();
    this._loadImageAtIndex(this.currentImageIndex);
    this._renderFileList();
    this._updateStats();
    this.showToast(`Кадр ${removedName} удален.`, 'info');
  }

  async purgeEmptyFrames() {
    const emptyCount = this.images.filter(i => !i.shapes || i.shapes.length === 0).length;
    if (emptyCount === 0) {
      this.showToast('В проекте нет пустых кадров для очистки.', 'info');
      return;
    }

    if (!confirm(`Будет удалено ${emptyCount} неразмеченных кадров из ${this.images.length}. Оставить только размеченные?`)) {
      return;
    }

    try {
      const res = await fetch('/api/frames/purge_empty', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ frames: this.images })
      });
      const data = await res.json();
      if (data.status === 'ok') {
        this.images = data.frames;
        this.currentImageIndex = 0;
        this._updateTimelineRange();
        this._loadImageAtIndex(0);
        this._renderFileList();
        this._updateStats();
        this.showToast(`Успешно очищено ${data.purged_count} пустых кадров! Оставлено: ${data.remaining_count}`, 'success');
      }
    } catch (e) {
      // Client-side fallback
      this.images = this.images.filter(i => i.shapes && i.shapes.length > 0);
      this.currentImageIndex = 0;
      this._updateTimelineRange();
      this._loadImageAtIndex(0);
      this._renderFileList();
      this._updateStats();
      this.showToast(`Очищено ${emptyCount} пустых кадров.`, 'success');
    }
  }

  // --- AI Weapon & Threat Detection Integration ---

  async runAiDetection(mode = 'current') {
    if (this.images.length === 0) {
      this.showToast('Нет загруженных кадров для ИИ-разметки.', 'error');
      return;
    }

    if (mode === 'current') {
      const cur = this.images[this.currentImageIndex];
      this.showToast('🤖 Запуск локальной детекции людей и оружия на текущем кадре...', 'info');

      try {
        const res = await fetch('/api/ai/detect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frame_name: cur.name })
        });
        const data = await res.json();
        if (data.status === 'ok') {
          this._applyAiResultsToFrame(this.currentImageIndex, data.result);
          this.showToast(`ИИ обнаружил объектов: ${data.result.shapes.length}!`, 'success');
        } else {
          this.showToast('Ошибка ИИ: ' + data.message, 'error');
        }
      } catch (e) {
        console.error(e);
        this.showToast('Сбой вызова ИИ-детектора.', 'error');
      }
    } else if (mode === 'all') {
      const names = this.images.map(i => i.name);
      this.showToast(`🤖 Запуск пакетной ИИ-разметки для всех ${names.length} кадров...`, 'info');

      try {
        const res = await fetch('/api/ai/detect_batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ frame_names: names })
        });
        const data = await res.json();
        if (data.status === 'ok') {
          let totalDetected = 0;
          this.images.forEach((img, idx) => {
            if (data.results[img.name]) {
              this._applyAiResultsToFrame(idx, data.results[img.name], false);
              totalDetected += data.results[img.name].shapes.length;
            }
          });

          this._loadImageAtIndex(this.currentImageIndex);
          this._renderFileList();
          this._updateStats();
          this.showToast(`Пакетная разметка завершена! Найдено объектов: ${totalDetected}`, 'success');
        }
      } catch (e) {
        this.showToast('Ошибка пакетной детекции.', 'error');
      }
    }
  }

  _applyAiResultsToFrame(frameIdx, result, refreshCurrent = true) {
    const frame = this.images[frameIdx];
    const aiShapes = result.shapes || [];

    // Ensure all AI classes exist in SODO palette
    aiShapes.forEach(s => {
      let cls = this.classes.find(c => c.name === s.className);
      if (!cls) {
        cls = {
          id: 'cls_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
          name: s.className,
          color: s.color || '#ef4444'
        };
        this.classes.push(cls);
      }
      s.classId = cls.id;
    });

    frame.shapes = aiShapes;
    frame.threat_status = result.threat_status || 'clear';
    frame.summary = result.summary || '';

    this._renderClasses();
    this.engine.setClasses(this.classes, this.activeClassId);

    if (refreshCurrent && frameIdx === this.currentImageIndex) {
      this.engine.shapes = JSON.parse(JSON.stringify(aiShapes));
      this._renderObjectsList();
      this._renderDossier();
      this._updateHUD();
      this._updateTimelineInfo();
      this.engine.requestRender();
    }
  }

  _updateFrameThreatStatus() {
    if (this.currentImageIndex < 0 || this.currentImageIndex >= this.images.length) return;
    const cur = this.images[this.currentImageIndex];
    const shapes = this.engine.shapes;

    let hasThreat = false;
    let hasPerson = false;

    shapes.forEach(s => {
      const cls = this.engine.getClassById(s.classId);
      const name = (cls.name || '').toLowerCase();
      if (name.includes('оружие') || name.includes('оружием') || name.includes('автомат') || name.includes('пистолет')) {
        hasThreat = true;
      }
      if (name.includes('человек')) {
        hasPerson = true;
      }
    });

    if (hasThreat) cur.threat_status = 'threat';
    else if (hasPerson) cur.threat_status = 'warning';
    else cur.threat_status = 'clear';

    this._updateTimelineInfo();
  }

  // --- Dossier & Auto-Cropping Module ---

  _renderDossier() {
    if (this.currentImageIndex < 0 || this.currentImageIndex >= this.images.length) return;
    const cur = this.images[this.currentImageIndex];
    const shapes = this.engine.shapes;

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
      const cls = this.engine.getClassById(shape.classId);
      const bounds = DatasetExporter.getBounds(shape);

      const card = document.createElement('div');
      card.className = 'crop-card';
      card.title = 'Кликните для выбора на холсте';

      const cropDataUrl = this._createCanvasCrop(bounds);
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
        <img class="crop-img-thumb" src="${cropDataUrl}" alt="${cname}">
        <div class="crop-info">
          <div class="crop-tag-pill ${tagType}">${tagLabel}</div>
          <div class="crop-title" style="color: ${color}">${cname}</div>
          <div class="crop-dimensions">${bounds.width} × ${bounds.height} px <span style="font-size: 10px; color: var(--text-dim);">(${areaPx} px²)</span></div>
          <div style="font-size: 10px; color: var(--text-dim);">X: ${bounds.xmin}, Y: ${bounds.ymin}</div>
        </div>
      `;

      card.addEventListener('click', () => {
        this.engine.selectShapeById(shape.id);
      });

      cropsGrid.appendChild(card);
    });
  }

  _createCanvasCrop(bounds) {
    if (!this.engine.image) return '';
    try {
      const offCanvas = document.createElement('canvas');
      const padX = Math.round(bounds.width * 0.1);
      const padY = Math.round(bounds.height * 0.1);

      const sx = Math.max(0, bounds.xmin - padX);
      const sy = Math.max(0, bounds.ymin - padY);
      const sw = Math.min(this.engine.imageWidth - sx, bounds.width + padX * 2);
      const sh = Math.min(this.engine.imageHeight - sy, bounds.height + padY * 2);

      offCanvas.width = 80;
      offCanvas.height = 80;
      const offCtx = offCanvas.getContext('2d');
      offCtx.drawImage(this.engine.image, sx, sy, sw, sh, 0, 0, 80, 80);
      return offCanvas.toDataURL('image/jpeg', 0.85);
    } catch (e) {
      return '';
    }
  }

  // --- Project Reset / Delete Video ---

  async resetProject() {
    if (this.images.length > 0) {
      if (!confirm('Вы уверены, что хотите удалить текущее видео, кадры и начать новый проект?')) {
        return;
      }
    }

    try {
      await fetch('/api/project/reset', { method: 'POST' });
    } catch (e) {
      console.warn('Reset error:', e);
    }

    this.images = [];
    this.currentImageIndex = -1;
    this.currentVideoMeta = null;
    this.history = [];
    this.clipboardShapes = [];

    if (this.engine) {
      this.engine.shapes = [];
      this.engine.image = null;
      this.engine.selectedShapeId = null;
      this.engine.hoveredShapeId = null;
      this.engine.requestRender();
    }

    this._renderFileList();
    this._updateStats();
    this._renderDossier();
    this._renderObjectsList();

    const timelineBar = document.getElementById('videoTimelineBar');
    if (timelineBar) timelineBar.style.display = 'none';

    if (this.dropzoneElem) {
      this.dropzoneElem.classList.remove('hidden');
      this.dropzoneElem.style.display = 'flex';
    }

    this.showToast('Проект сброшен. Готов к загрузке нового видео или изображений.', 'info');
  }

  // --- Strict Flat-Structure Dataset Export (ZIP / RAR + PDF / TXT) ---

  async exportStrictDossier() {
    if (this.images.length === 0) {
      this.showToast('Нет кадров для экспорта.', 'error');
      return;
    }

    this._saveCurrentShapes();

    const archiveFmt = document.getElementById('exportArchiveFormat').value; // 'zip' or 'rar'
    const docFmt = document.getElementById('exportDocFormat').value;         // 'pdf' or 'txt'
    const defaultName = `sigurmark_dataset_${Date.now()}.${archiveFmt}`;

    let chosenPath = null;
    // 1. First attempt native Windows File Dialog via backend
    try {
      const pathRes = await fetch('/api/export_choose_path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ default_name: defaultName, format: archiveFmt })
      });
      const pathData = await pathRes.json();
      if (pathData.status === 'ok' && pathData.chosen_path) {
        chosenPath = pathData.chosen_path;
      }
    } catch (e) {
      console.warn('Native dialog check:', e);
    }

    this.showToast(`Формирование датасета (${archiveFmt.toUpperCase()}) с разметкой на кадрах и досье (${docFmt.toUpperCase()})...`, 'info');

    try {
      // Prepare fully resolved frames with exact className and color on every shape
      const resolvedFrames = this.images.map(img => {
        const shapes = (img.shapes || []).map(s => {
          const cls = this.engine.getClassById(s.classId) || this.classes.find(c => c.id === s.classId);
          const name = s.className || s.label || s.name || (cls ? cls.name : 'Человек без оружия');
          const color = s.color || (cls ? cls.color : '#3b82f6');
          return {
            ...s,
            className: name,
            label: name,
            name: name,
            color: color
          };
        });
        return { ...img, shapes };
      });

      const res = await fetch('/api/export_dossier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          archive_format: archiveFmt,
          doc_format: docFmt,
          destination_path: chosenPath,
          frames: resolvedFrames,
          classes: this.classes
        })
      });

      const data = await res.json();
      if (data.status === 'ok') {
        if (data.saved_to) {
          this.showToast(`Датасет сохранен по пути: ${data.saved_to}`, 'success');
        } else {
          // Trigger browser file download if not directly saved to custom path
          const link = document.createElement('a');
          link.href = data.download_url;
          link.download = data.archive_name;
          document.body.appendChild(link);
          link.click();
          document.body.removeChild(link);
          this.showToast(`Архив датасета ${data.archive_name} сохранен!`, 'success');
        }
      } else {
        this.showToast('Ошибка при формировании архива: ' + data.message, 'error');
      }
    } catch (e) {
      console.error(e);
      this.showToast('Сбой экспорта досье.', 'error');
    }
  }

  // --- Standard UI Rendering & Lists ---

  getFilteredIndices() {
    return this.images.map((img, idx) => {
      const hasLabels = img.shapes && img.shapes.length > 0;
      const isThreat = img.threat_status === 'threat';
      const matchesSearch = this.searchQuery === '' || img.name.toLowerCase().includes(this.searchQuery.toLowerCase());

      if (!matchesSearch) return -1;
      if (this.filterMode === 'threat' && !isThreat) return -1;
      if (this.filterMode === 'labeled' && !hasLabels) return -1;
      if (this.filterMode === 'unlabeled' && hasLabels) return -1;

      return idx;
    }).filter(idx => idx !== -1);
  }

  setFilter(mode) {
    this.filterMode = mode;
    document.querySelectorAll('.filter-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === mode);
    });
    this._renderFileList();
  }

  _renderFileList() {
    const listElem = this.fileListElem;
    listElem.innerHTML = '';
    const filteredIndices = this.getFilteredIndices();

    if (filteredIndices.length === 0) {
      listElem.innerHTML = `<div style="padding: 20px; text-align: center; color: var(--text-dim); font-size: 12px;">Кадры не найдены</div>`;
      return;
    }

    filteredIndices.forEach(idx => {
      const img = this.images[idx];
      const count = (img.shapes && img.shapes.length) || 0;
      const isThreat = img.threat_status === 'threat';

      const item = document.createElement('div');
      item.className = `file-item ${idx === this.currentImageIndex ? 'active' : ''}`;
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
          <span class="file-name" title="${img.name}">${img.name}</span>
        </div>
        <span class="file-badge ${badgeClass}">${badgeText}</span>
      `;

      item.addEventListener('click', () => {
        this._loadImageAtIndex(idx);
      });

      listElem.appendChild(item);
    });

    this._updateFilterPillCounts();
  }

  _highlightActiveFile() {
    document.querySelectorAll('.file-item').forEach(el => {
      const idx = parseInt(el.dataset.index, 10);
      el.classList.toggle('active', idx === this.currentImageIndex);
      if (idx === this.currentImageIndex) {
        el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }

  _updateFilterPillCounts() {
    const total = this.images.length;
    const threat = this.images.filter(i => i.threat_status === 'threat').length;
    const labeled = this.images.filter(i => i.shapes && i.shapes.length > 0).length;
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

  _renderObjectsList() {
    const listElem = this.objectsListElem;
    listElem.innerHTML = '';
    const shapes = this.engine.shapes;

    document.getElementById('objectsCountBadge').innerText = shapes.length;

    if (shapes.length === 0) {
      listElem.innerHTML = `<div style="padding: 24px; text-align: center; color: var(--text-dim); font-size: 12px;">На этом кадре нет объектов.<br>Нажмите <kbd class="kbd-badge">W / Ц</kbd> или запустите <kbd class="kbd-badge">ИИ</kbd>.</div>`;
      return;
    }

    shapes.forEach(shape => {
      const cls = this.engine.getClassById(shape.classId);
      const isSelected = shape.id === this.engine.selectedShapeId;

      const item = document.createElement('div');
      item.className = `object-item ${isSelected ? 'selected' : ''}`;
      item.dataset.id = shape.id;

      item.innerHTML = `
        <div class="object-info">
          <span class="class-color-badge" style="background-color: ${cls.color}"></span>
          <span class="class-name">${cls.name}</span>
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
          this.engine.selectedShapeId = shape.id;
          this.engine.deleteSelectedShape();
          return;
        }
        this.engine.selectShapeById(shape.id);
      });

      listElem.appendChild(item);
    });
  }

  _renderClasses() {
    const list = this.classListElem;
    list.innerHTML = '';

    this.classes.forEach((cls, idx) => {
      const shortcut = idx < 9 ? (idx + 1) : null;
      const isActive = cls.id === this.activeClassId;

      const item = document.createElement('div');
      item.className = `class-item ${isActive ? 'active' : ''}`;
      item.dataset.id = cls.id;

      item.innerHTML = `
        <div class="class-info">
          <span class="class-color-badge" style="background-color: ${cls.color}"></span>
          <span class="class-name" title="${cls.name}">${cls.name}</span>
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
          this.deleteClass(cls.id);
          return;
        }
        this.setActiveClass(cls.id);
      });

      list.appendChild(item);
    });
  }

  setActiveClass(classId) {
    this.activeClassId = classId;
    this.engine.setClasses(this.classes, this.activeClassId);

    if (this.engine.selectedShapeId) {
      const shape = this.engine.shapes.find(s => s.id === this.engine.selectedShapeId);
      if (shape) {
        this.engine.pushUndoState();
        shape.classId = classId;
        const cls = this.classes.find(c => c.id === classId);
        if (cls) {
          shape.className = cls.name;
          shape.label = cls.name;
          shape.name = cls.name;
          shape.color = cls.color;
        }
        this._renderObjectsList();
        this._renderDossier();
        this.engine.requestRender();
        this.saveState();
      }
    }
    this._renderClasses();
  }

  addClass(name, color) {
    if (!name || name.trim() === '') return;
    const newClass = {
      id: 'cls_' + Date.now(),
      name: name.trim(),
      color: color || '#ef4444'
    };
    this.classes.push(newClass);
    this.setActiveClass(newClass.id);
    this.saveState();
  }

  deleteClass(classId) {
    if (this.classes.length <= 1) return;
    const idx = this.classes.findIndex(c => c.id === classId);
    if (idx !== -1) {
      this.classes.splice(idx, 1);
      if (this.activeClassId === classId) this.activeClassId = this.classes[0].id;
      this.engine.setClasses(this.classes, this.activeClassId);
      this._renderClasses();
      this.saveState();
    }
  }

  // --- Canvas Callbacks ---

  _onShapeCreated(shape) {
    this._saveCurrentShapes();
    this._renderObjectsList();
    this._renderDossier();
    this._renderFileList();
    this._updateStats();
  }

  _onShapeSelected(shapeId) {
    document.querySelectorAll('.object-item').forEach(el => {
      el.classList.toggle('selected', el.dataset.id === shapeId);
      if (el.dataset.id === shapeId) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }

  _onShapeModified(shapes) {
    this._saveCurrentShapes();
    this._renderObjectsList();
    this._renderDossier();
    this._renderFileList();
    this._updateStats();
  }

  _onCursorMove(info) {
    const coordElem = document.getElementById('statusCoords');
    const hudCoords = document.getElementById('hudCoords');
    if (coordElem) coordElem.innerText = `X: ${info.imgX}  Y: ${info.imgY} px`;
    if (hudCoords) hudCoords.innerText = `${info.imgX}, ${info.imgY}`;
  }

  _onZoomChange(scale) {
    const pct = Math.round(scale * 100);
    const zoomElem = document.getElementById('zoomIndicator');
    const hudZoom = document.getElementById('hudZoom');
    if (zoomElem) zoomElem.innerText = `${pct}%`;
    if (hudZoom) hudZoom.innerText = `${pct}%`;
  }

  _updateHUD() {
    if (this.currentImageIndex >= 0 && this.currentImageIndex < this.images.length) {
      const curImg = this.images[this.currentImageIndex];
      const hudDim = document.getElementById('hudDimensions');
      const statusImg = document.getElementById('statusImageName');
      const hudTc = document.getElementById('hudTimecode');
      if (hudDim) hudDim.innerText = `${curImg.width} × ${curImg.height} px`;
      if (statusImg) statusImg.innerText = `${curImg.name} (${this.currentImageIndex + 1}/${this.images.length})`;
      if (hudTc) hudTc.innerText = curImg.timecode || '00:00.000';
    }
  }

  _updateStats() {
    const total = this.images.length;
    const labeled = this.images.filter(i => i.shapes && i.shapes.length > 0).length;
    const threatCount = this.images.filter(i => i.threat_status === 'threat').length;
    const totalObjects = this.images.reduce((acc, i) => acc + (i.shapes ? i.shapes.length : 0), 0);

    const statTotal = document.getElementById('statTotalImages');
    const statLabeled = document.getElementById('statLabeledImages');
    const statObjects = document.getElementById('statTotalObjects');
    const statThreat = document.getElementById('statThreatCount');
    const statDot = document.getElementById('statDotStatus');

    if (statTotal) statTotal.innerText = total;
    if (statLabeled) statLabeled.innerText = labeled;
    if (statObjects) statObjects.innerText = totalObjects;
    if (statThreat) statThreat.innerText = threatCount;

    if (statDot) {
      statDot.className = threatCount > 0 ? 'stat-dot threat' : 'stat-dot';
    }
  }

  // --- Persistence & State ---

  saveState() {
    try {
      const state = {
        classes: this.classes,
        activeClassId: this.activeClassId,
        images: this.images.map(i => ({
          name: i.name,
          timecode: i.timecode,
          sequence_idx: i.sequence_idx,
          threat_status: i.threat_status,
          summary: i.summary,
          user_notes: i.user_notes,
          width: i.width,
          height: i.height,
          shapes: i.shapes
        }))
      };
      localStorage.setItem('sodo_project_state_2', JSON.stringify(state));

      fetch('/api/save_annotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state)
      }).catch(() => {});
    } catch (e) {}
  }

  async _checkServerAndLoadState() {
    try {
      const res = await fetch('/api/status');
      if (res.ok) {
        document.getElementById('statusMode').innerText = 'SigurMark: Онлайн (Видео + ИИ активны)';
      }
    } catch (e) {
      document.getElementById('statusMode').innerText = 'Автономный режим (SPA)';
    }

    try {
      const saved = localStorage.getItem('sodo_project_state_2');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.classes) {
          this.classes = parsed.classes;
          this.activeClassId = parsed.activeClassId || this.classes[0].id;
          this.engine.setClasses(this.classes, this.activeClassId);
          this._renderClasses();
        }
      }
    } catch (e) {}

    // Interactive user guide automatic check
    this._checkAutoGuide();
  }

  // --- Layout-Independent Keyboard Events ---

  _bindHotkeys() {
    window.addEventListener('keydown', (e) => {
      if (this.recordingAction) {
        this._finishRecordingHotkey(e);
        return;
      }

      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      if (e.key === 'Escape') {
        if (this.guideModal && this.guideModal.classList.contains('open')) {
          this.closeGuideModal();
          return;
        }
        if (this.hotkeysModal.classList.contains('open')) {
          this.hotkeysModal.classList.remove('open');
          return;
        }
        if (this.videoModal.classList.contains('open')) {
          this.videoModal.classList.remove('open');
          return;
        }
      }

      // Check actions
      if (this.matchesHotkey(e, 'toolBbox')) { e.preventDefault(); this.setTool('bbox'); return; }
      if (this.matchesHotkey(e, 'toolPolygon')) { e.preventDefault(); this.setTool('polygon'); return; }
      if (this.matchesHotkey(e, 'toolSelect')) { e.preventDefault(); this.setTool('select'); return; }
      if (this.matchesHotkey(e, 'copyPrevFrame')) { e.preventDefault(); this.copyFromPreviousFrame(); return; }
      if (this.matchesHotkey(e, 'deleteCurrentFrame')) { e.preventDefault(); this.deleteCurrentFrame(); return; }
      if (this.matchesHotkey(e, 'prevImage')) { e.preventDefault(); this.prevImage(); return; }
      if (this.matchesHotkey(e, 'nextImage')) { e.preventDefault(); this.nextImage(); return; }
      if (this.matchesHotkey(e, 'undo')) { e.preventDefault(); this.engine.undo(); return; }

      if (this.matchesHotkey(e, 'copyShape')) {
        e.preventDefault();
        this.clipboardShape = this.engine.copySelectedShape();
        if (this.clipboardShape) this.showToast('Объект скопирован в буфер.', 'info');
        return;
      }

      if (this.matchesHotkey(e, 'pasteShape')) {
        e.preventDefault();
        if (this.clipboardShape) {
          this.engine.pasteShape(this.clipboardShape);
          this.showToast('Объект вставлен на кадр.', 'info');
        }
        return;
      }

      if (this.matchesHotkey(e, 'deleteShape')) { e.preventDefault(); this.engine.deleteSelectedShape(); return; }
      if (this.matchesHotkey(e, 'fitScreen')) { e.preventDefault(); this.engine.fitToScreen(); return; }
      if (this.matchesHotkey(e, 'resetZoom')) { e.preventDefault(); this.engine.reset100(); return; }
      if (this.matchesHotkey(e, 'showHelp')) { e.preventDefault(); this.toggleHotkeysModal(); return; }

      // Digits 1..9 for Classes
      const digitMatch = e.code.match(/^(?:Digit|Numpad)([1-9])$/);
      if (digitMatch && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const classIdx = parseInt(digitMatch[1], 10) - 1;
        if (classIdx >= 0 && classIdx < this.classes.length) {
          e.preventDefault();
          this.setActiveClass(this.classes[classIdx].id);
        }
      }
    });
  }

  setTool(tool) {
    this.engine.setActiveTool(tool);
    document.querySelectorAll('.tool-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tool === tool);
    });
  }

  toggleHotkeysModal() {
    this.hotkeysModal.classList.toggle('open');
    if (this.hotkeysModal.classList.contains('open')) this._renderHotkeysTable();
  }

  // --- Interactive User Guide Module ---

  _checkAutoGuide() {
    const hideGuide = localStorage.getItem('sodo_hide_guide_on_start') === 'true';
    if (!hideGuide) {
      setTimeout(() => {
        this.openGuideModal();
      }, 400);
    }
  }

  openGuideModal() {
    if (!this.guideModal) {
      this.guideModal = document.getElementById('guideModal');
    }
    if (this.guideModal) {
      const hideGuide = localStorage.getItem('sodo_hide_guide_on_start') === 'true';
      const chk = document.getElementById('chkDoNotShowGuideAgain');
      if (chk) chk.checked = hideGuide;
      this.guideModal.classList.add('open');
    }
  }

  closeGuideModal() {
    if (!this.guideModal) {
      this.guideModal = document.getElementById('guideModal');
    }
    if (this.guideModal) {
      const chk = document.getElementById('chkDoNotShowGuideAgain');
      if (chk) {
        localStorage.setItem('sodo_hide_guide_on_start', chk.checked ? 'true' : 'false');
      }
      this.guideModal.classList.remove('open');
    }
  }

  // --- UI Event Listeners ---

  _bindUIEvents() {
    // Tool buttons
    document.querySelectorAll('.tool-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const tool = btn.dataset.tool;
        if (tool) this.setTool(tool);
      });
    });

    // Right Sidebar Tabs
    document.querySelectorAll('.right-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.right-tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        tab.classList.add('active');
        const target = document.getElementById(tab.dataset.pane);
        if (target) target.classList.add('active');
      });
    });

    // Filter pills
    document.querySelectorAll('.filter-pill').forEach(pill => {
      pill.addEventListener('click', () => this.setFilter(pill.dataset.filter));
    });

    // Search input
    const searchInput = document.getElementById('searchFileInput');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        this.searchQuery = e.target.value;
        this._renderFileList();
      });
    }

    // Video Upload Inputs & Buttons
    const videoInput = document.getElementById('videoInput');
    document.getElementById('btnOpenVideo').addEventListener('click', () => videoInput.click());
    const btnResetProject = document.getElementById('btnResetProject');
    if (btnResetProject) {
      btnResetProject.addEventListener('click', () => this.resetProject());
    }
    document.getElementById('btnDropzoneVideo').addEventListener('click', () => videoInput.click());
    document.getElementById('btnDropzoneDemoVideo').addEventListener('click', () => this.loadDemoVideo());

    videoInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files.length > 0) {
        this.handleVideoFile(e.target.files[0]);
      }
    });

    // Video Modal Buttons
    document.getElementById('btnCloseVideoModal').addEventListener('click', () => this.videoModal.classList.remove('open'));
    document.querySelectorAll('.preset-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const cnt = parseInt(btn.dataset.count, 10);
        this.extractVideoFrames(cnt);
      });
    });

    document.getElementById('btnExtractCustom').addEventListener('click', () => {
      const inputEl = document.getElementById('inputCustomFrameCount');
      const val = parseInt(inputEl.value, 10);
      if (!val || val < 1) {
        this.showToast('Пожалуйста, укажите количество кадров (например, 10)', 'warning');
        return;
      }
      this.extractVideoFrames(val);
    });

    document.getElementById('btnExtractAllFrames').addEventListener('click', () => {
      this.extractVideoFrames('all');
    });

    // Video Timeline Slider
    this.timelineSlider.addEventListener('input', (e) => {
      const idx = parseInt(e.target.value, 10);
      if (idx !== this.currentImageIndex) {
        this._loadImageAtIndex(idx);
      }
    });

    document.getElementById('btnTimelinePlay').addEventListener('click', () => this.togglePlayback());

    // AI Detection Dropdown & Actions
    const aiDropdown = document.getElementById('aiDropdown');
    document.getElementById('btnAiDetection').addEventListener('click', (e) => {
      e.stopPropagation();
      aiDropdown.classList.toggle('open');
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#aiDropdown')) aiDropdown.classList.remove('open');
    });

    document.getElementById('btnAiCurrentFrame').addEventListener('click', () => {
      aiDropdown.classList.remove('open');
      this.runAiDetection('current');
    });

    document.getElementById('btnAiAllFrames').addEventListener('click', () => {
      aiDropdown.classList.remove('open');
      this.runAiDetection('all');
    });

    document.getElementById('btnAiCurrentFrameDossier').addEventListener('click', () => {
      this.runAiDetection('current');
    });

    // Frame Purging Actions
    document.getElementById('btnPurgeEmptyFrames').addEventListener('click', () => this.purgeEmptyFrames());
    document.getElementById('btnDeleteCurrentFrame').addEventListener('click', () => this.deleteCurrentFrame());

    // Operator Notes Auto-Save
    const notesInput = document.getElementById('dossierNotesInput');
    if (notesInput) {
      notesInput.addEventListener('input', (e) => {
        if (this.currentImageIndex >= 0 && this.currentImageIndex < this.images.length) {
          this.images[this.currentImageIndex].user_notes = e.target.value;
          this.saveState();
        }
      });
    }

    // Add Class
    const btnAddClass = document.getElementById('btnAddClass');
    const inputClassName = document.getElementById('inputClassName');
    const inputClassColor = document.getElementById('inputClassColor');
    if (btnAddClass && inputClassName) {
      btnAddClass.addEventListener('click', () => {
        this.addClass(inputClassName.value, inputClassColor.value);
        inputClassName.value = '';
      });
      inputClassName.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          this.addClass(inputClassName.value, inputClassColor.value);
          inputClassName.value = '';
        }
      });
    }

    // Folder and File Load Inputs
    const folderInput = document.getElementById('folderInput');
    const fileInput = document.getElementById('fileInput');

    document.getElementById('btnOpenFolder').addEventListener('click', () => folderInput.click());
    document.getElementById('btnAddFiles').addEventListener('click', () => fileInput.click());
    document.getElementById('btnDropzoneFolder').addEventListener('click', () => folderInput.click());
    document.getElementById('btnDropzoneFiles').addEventListener('click', () => fileInput.click());

    folderInput.addEventListener('change', (e) => this.loadFiles(e.target.files));
    fileInput.addEventListener('change', (e) => this.loadFiles(e.target.files));

    // Drag and Drop (Video or Images)
    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropzoneElem.classList.remove('hidden');
      document.querySelector('.dropzone-card').classList.add('drag-over');
    });

    this.dropzoneElem.addEventListener('dragleave', (e) => {
      if (this.images.length > 0 && e.target === this.dropzoneElem) {
        this.dropzoneElem.classList.add('hidden');
      }
      document.querySelector('.dropzone-card').classList.remove('drag-over');
    });

    this.dropzoneElem.addEventListener('drop', (e) => {
      e.preventDefault();
      document.querySelector('.dropzone-card').classList.remove('drag-over');
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        const file = e.dataTransfer.files[0];
        const lower = file.name.toLowerCase();
        if (['.mp4', '.avi', '.mkv', '.mov', '.webm', '.flv', '.wmv', '.mvp'].some(ext => lower.endsWith(ext))) {
          this.handleVideoFile(file);
        } else {
          this.loadFiles(e.dataTransfer.files);
        }
      }
    });

    // Navigation and Action buttons
    document.getElementById('btnPrevImage').addEventListener('click', () => this.prevImage());
    document.getElementById('btnNextImage').addEventListener('click', () => this.nextImage());
    document.getElementById('btnCopyPrevFrame').addEventListener('click', () => this.copyFromPreviousFrame());
    document.getElementById('btnUndo').addEventListener('click', () => this.engine.undo());
    document.getElementById('btnFitScreen').addEventListener('click', () => this.engine.fitToScreen());
    document.getElementById('btnZoomIn').addEventListener('click', () => this.engine.setZoom(this.engine.scale * 1.2));
    document.getElementById('btnZoomOut').addEventListener('click', () => this.engine.setZoom(this.engine.scale / 1.2));
    document.getElementById('btnResetZoom').addEventListener('click', () => this.engine.reset100());

    // Crosshair Toggle
    const chkCrosshair = document.getElementById('chkCrosshair');
    if (chkCrosshair) {
      chkCrosshair.addEventListener('change', (e) => {
        this.engine.crosshairEnabled = e.target.checked;
        this.engine.requestRender();
      });
    }

    // Modal controls
    document.getElementById('btnCloseModal').addEventListener('click', () => this.toggleHotkeysModal());
    document.getElementById('btnDoneHotkeys').addEventListener('click', () => this.toggleHotkeysModal());
    document.getElementById('btnHelpModal').addEventListener('click', () => this.toggleHotkeysModal());
    document.getElementById('btnResetHotkeys').addEventListener('click', () => this.resetHotkeys());

    // Guide Modal controls
    const btnOpenGuide = document.getElementById('btnOpenGuide');
    if (btnOpenGuide) {
      btnOpenGuide.addEventListener('click', () => this.openGuideModal());
    }
    const btnCloseGuideModal = document.getElementById('btnCloseGuideModal');
    if (btnCloseGuideModal) {
      btnCloseGuideModal.addEventListener('click', () => this.closeGuideModal());
    }
    const btnGuideGotIt = document.getElementById('btnGuideGotIt');
    if (btnGuideGotIt) {
      btnGuideGotIt.addEventListener('click', () => this.closeGuideModal());
    }
    const chkDoNotShowGuide = document.getElementById('chkDoNotShowGuideAgain');
    if (chkDoNotShowGuide) {
      chkDoNotShowGuide.addEventListener('change', (e) => {
        localStorage.setItem('sodo_hide_guide_on_start', e.target.checked ? 'true' : 'false');
      });
    }

    // Theme toggle
    const btnThemeToggle = document.getElementById('btnThemeToggle');
    if (btnThemeToggle) {
      btnThemeToggle.addEventListener('click', () => this.toggleTheme());
    }

    // Export Buttons
    document.getElementById('btnExportStrictDossier').addEventListener('click', () => this.exportStrictDossier());
    document.getElementById('btnTopExport').addEventListener('click', () => {
      document.querySelector('.right-tab[data-pane="paneExport"]').click();
    });
  }

  // --- Toasts ---

  showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    let icon = '';
    if (type === 'success') {
      icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    } else if (type === 'error') {
      icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
    } else {
      icon = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
    }

    toast.innerHTML = `${icon}<span>${message}</span>`;
    container.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }
}

// Instantiate application on window load
window.addEventListener('DOMContentLoaded', () => {
  window.sodoApp = new SodoApp();
});
