import { sigurmarkApi } from './api.js';
import { CanvasEngine } from './canvas.js';
import { escapeXml } from './exporter.js';
import { ProjectPanels } from './panels.js';
import { ProjectPersistence } from './project-persistence.js';
import { ProjectState } from './project-state.js';
import './storage-settings.js';
import './legacy-import.js';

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
    this.project = new ProjectState();
    this.panels = new ProjectPanels();
    this.displayedFrame = null;
    this._loadSeq = 0;
    this.extracting = false;
    this.importingVideo = false;
    this.filterMode = 'all'; // 'all' | 'threat' | 'labeled' | 'unlabeled'
    this.searchQuery = '';
    this.clipboardShape = null;

    // Buffer for last annotated frame
    this.lastAnnotatedShapes = null;
    this.lastAnnotatedImageName = null;

    // Video State
    this.isPlaying = false;
    this.playbackTimer = null;

    // Hotkey Management State
    this.hotkeys = this._loadHotkeys();
    this.recordingAction = null;

    // Threat and Weapon Classes Palette
    // DOM Elements
    this.canvasElem = document.getElementById('annotationCanvas');
    this.dropzoneElem = document.getElementById('dropzoneOverlay');
    this.statsElem = document.getElementById('headerStats');
    this.hotkeysModal = document.getElementById('hotkeysModal');
    this.videoModal = document.getElementById('videoExtractModal');
    this.guideModal = document.getElementById('guideModal');
    this.timelineSlider = document.getElementById('timelineSlider');
    this.notesInput = document.getElementById('dossierNotesInput');
    this.notesInput.disabled = true;
    this.saveStatus = document.getElementById('projectSaveStatus');
    this.retrySaveButton = document.getElementById('retryProjectSave');
    this.resumeVideoButton = document.getElementById('resumeVideoExtraction');
    this.downloadDraftButton = document.getElementById('downloadProjectDraft');
    this.conflictingDrafts = [];
    this.persistence = new ProjectPersistence(() => this.project.snapshot(), (message, failed = false) => {
      this.saveStatus.textContent = message;
      this.retrySaveButton.hidden = !failed;
    }, drafts => this._setConflictingDrafts(drafts));

    // Initialize Canvas Engine
    this.engine = new CanvasEngine(this.canvasElem, {
      onShapeCreated: (shape) => this._onShapeCreated(shape),
      onShapeSelected: (shapeId) => this._onShapeSelected(shapeId),
      onShapeModified: (shapes) => this._onShapeModified(shapes),
      onCursorMove: (info) => this._onCursorMove(info),
      onZoomChange: (zoom) => this._onZoomChange(zoom),
    });

    this.engine.setClasses(this.project.classes, this.project.activeClassId);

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
    await this._importVideo('/api/video/upload', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name)
      },
      body: file
    });
  }

  async loadDemoVideo() {
    await this._importVideo('/api/video/demo_load');
  }

  async _importVideo(url, options) {
    if (!(await this._readyToReplaceVideo()) || this.importingVideo) return;
    this.importingVideo = true;
    this.canvasElem.inert = true;
    this.notesInput.disabled = true;
    this.showToast('Загрузка и анализ параметров видео…', 'info');
    try {
      const data = await sigurmarkApi.request(url, options);
      this.persistence.adopt(data.revision);
      this.project.currentVideoMeta = data.video;
      await this._setProjectFrames([]);
      this.saveStatus.textContent = 'Видео сохранено';
      this._showVideoExtractModal(data.video);
    } catch (error) {
      this.showToast(error.message || 'Не удалось загрузить видео.', 'error');
    } finally {
      this.importingVideo = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
    }
  }

  _showVideoExtractModal(meta) {
    const box = document.getElementById('videoMetaBox');
    const labelTotal = document.getElementById('labelTotalFramesCount');
    if (box) {
      box.innerHTML = `
        <strong>Файл:</strong> ${escapeXml(String(meta.original_filename ?? ''))}<br>
        <strong>Длительность:</strong> ${escapeXml(String(meta.duration_formatted ?? ''))} (${Number(meta.duration_sec)} сек)<br>
        <strong>Разрешение:</strong> ${Number(meta.width)} × ${Number(meta.height)} px  |  <strong>FPS:</strong> ${Number(meta.fps)}<br>
        <strong>Всего кадров в видео:</strong> <span style="color: var(--accent-green); font-weight: 700;">${Number(meta.total_frames)}</span>
      `;
    }
    if (labelTotal) labelTotal.innerText = meta.total_frames;

    document.getElementById('inputCustomFrameCount').value = Math.min(100, meta.total_frames);
    document.getElementById('videoExtractProgress').style.display = 'none';
    this.videoModal.classList.add('open');
  }

  async extractVideoFrames(count) {
    if (!(await this._readyToReplaceVideo()) || this.extracting) return;
    this.extracting = true;
    const progressDiv = document.getElementById('videoExtractProgress');
    const fill = document.getElementById('extractProgressBarFill');
    const txt = document.getElementById('extractProgressText');
    progressDiv.style.display = 'block';
    fill.style.width = '30%';
    txt.innerText = 'Извлечение кадров из видео (OpenCV)...';

    try {
      const data = await sigurmarkApi.post('/api/video/extract', { count: count });
      if (data.status === 'ok') {
        fill.style.width = '100%';
        txt.innerText = 'Готово!';
        this.persistence.adopt(data.revision);
        this.videoModal.classList.remove('open');
        await this._setProjectFrames(data.frames);
        this.saveStatus.textContent = 'Сохранено';
        this.showToast(`Извлечено ${this.project.images.length} кадров. Готово к разметке!`, 'success');
      } else {
        this.showToast('Ошибка раскадровки: ' + data.message, 'error');
      }
    } catch (e) {
      this.showToast(e.message || 'Ошибка при извлечении кадров.', 'error');
    } finally {
      this.extracting = false;
    }
  }

  async _readyToReplaceVideo() {
    if (!this.persistence.enabled || this.extracting || this.resetting || this.importingVideo) return false;
    if (this.project.images.some(frame => frame.shapes.length || frame.user_notes)) {
      this.showToast('Сначала завершите текущую разметку и сбросьте проект.', 'warning');
      return false;
    }
    return this.persistence.flush();
  }

  _updateResumeVideo() {
    this.resumeVideoButton.hidden = !this.project.currentVideoMeta || this.project.images.length > 0;
  }

  async _setProjectFrames(frames, activeFrameId) {
    this._loadSeq++;
    this.project.currentImageIndex = -1;
    this.displayedFrame = null;
    this.lastAnnotatedShapes = null;
    this.lastAnnotatedImageName = null;
    this.engine.setImage(null);
    this.project.replaceFrames(frames);

    this.dropzoneElem.classList.toggle('hidden', this.project.images.length > 0);
    this._updateResumeVideo();
    this._updateTimelineRange();
    this._renderFileList();
    this._updateStats();
    if (this.project.images.length) {
      const selected = this.project.images.findIndex(frame => frame.id === activeFrameId);
      await this._loadImageAtIndex(Math.max(0, selected), { persist: false });
    } else {
      this.notesInput.value = '';
      this.notesInput.disabled = true;
      document.getElementById('dossierSummaryText').textContent = 'Загрузите видео, чтобы начать разметку.';
      document.getElementById('dossierCropsGrid').replaceChildren();
      document.getElementById('cropsCountBadge').textContent = '0 шт.';
      document.getElementById('timelineCurrentInfo').textContent = 'Кадр 0 из 0';
      document.getElementById('timelineThreatAlert').textContent = '';
      this._renderObjectsList();
    }
  }

  // --- Image Navigation & Timeline Scrubbing ---

  _updateTimelineRange() {
    const slider = this.timelineSlider;
    if (this.project.images.length > 0) {
      slider.min = 0;
      slider.max = this.project.images.length - 1;
      slider.value = this.project.currentImageIndex >= 0 ? this.project.currentImageIndex : 0;
    } else {
      slider.min = 0;
      slider.max = 0;
      slider.value = 0;
    }
  }

  async _loadImageAtIndex(index, { persist = true } = {}) {
    if (index < 0 || index >= this.project.images.length) return;

    const changed = index !== this.project.currentImageIndex;
    const frame = this.project.images[index];
    const sequence = ++this._loadSeq;
    this.project.currentImageIndex = index;
    this.displayedFrame = null;
    this.notesInput.disabled = true;
    this.engine.setImage(null);
    this._highlightActiveFile();
    this._updateTimelineInfo();

    const image = new Image();
    const loaded = await new Promise(resolve => {
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = frame.url;
    });
    if (sequence !== this._loadSeq) return;

    this.displayedFrame = frame;
    frame.missing_media = !loaded;
    if (loaded) {
      frame.width = loaded.naturalWidth;
      frame.height = loaded.naturalHeight;
    }
    this.engine.setImage(loaded, frame.shapes);
    this.notesInput.disabled = false;
    this._renderObjectsList();
    this._renderDossier();
    this._updateHUD();
    this._updateStats();
    if (!loaded) this.showToast(`Файл кадра ${frame.name} недоступен. Разметка и заметки сохранены.`, 'warning');
    if (persist && changed) this.saveState({ activeFrameId: frame.id });
  }

  prevImage() {
    if (this.project.images.length === 0) return;
    const filtered = this.getFilteredIndices();
    const curPos = filtered.indexOf(this.project.currentImageIndex);
    if (curPos > 0) this._loadImageAtIndex(filtered[curPos - 1]);
    else if (curPos === -1 && filtered.length > 0) this._loadImageAtIndex(filtered[0]);
  }

  nextImage() {
    if (this.project.images.length === 0) return;
    const filtered = this.getFilteredIndices();
    const curPos = filtered.indexOf(this.project.currentImageIndex);
    if (curPos !== -1 && curPos < filtered.length - 1) this._loadImageAtIndex(filtered[curPos + 1]);
    else if (curPos === -1 && filtered.length > 0) this._loadImageAtIndex(filtered[0]);
  }

  togglePlayback() {
    if (this.project.images.length <= 1) return;
    this.isPlaying = !this.isPlaying;
    const btn = document.getElementById('btnTimelinePlay');
    if (this.isPlaying) {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
      this.playbackTimer = setInterval(() => {
        if (this.project.currentImageIndex >= this.project.images.length - 1) {
          this.togglePlayback();
          return;
        }
        this._loadImageAtIndex(this.project.currentImageIndex + 1);
      }, 100); // 10 FPS preview
    } else {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  _updateTimelineInfo() {
    if (this.project.currentImageIndex < 0 || this.project.currentImageIndex >= this.project.images.length) return;
    const cur = this.project.images[this.project.currentImageIndex];
    this.timelineSlider.value = this.project.currentImageIndex;

    const info = document.getElementById('timelineCurrentInfo');
    const alert = document.getElementById('timelineThreatAlert');

    const tc = cur.timecode || '00:00.000';
    if (info) info.innerText = `⏱ ${tc}  (Кадр ${this.project.currentImageIndex + 1} из ${this.project.images.length})`;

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
    if (this.displayedFrame && this.displayedFrame === this.project.images[this.project.currentImageIndex]) {
      const curShapes = JSON.parse(JSON.stringify(this.engine.shapes));
      curShapes.forEach(s => {
        const cls = this.engine.getClassById(s.classId) || this.project.classes.find(c => c.id === s.classId);
        if (cls) {
          s.className = cls.name;
          s.label = cls.name;
          s.name = cls.name;
          s.color = cls.color;
        }
      });
      this.displayedFrame.shapes = curShapes;
      if (curShapes.length > 0) {
        this.lastAnnotatedShapes = curShapes;
        this.lastAnnotatedImageName = this.project.images[this.project.currentImageIndex].name;
      }
      this._updateFrameThreatStatus();
      this._saveFrameShapes(this.displayedFrame);
    }
  }

  _saveFrameShapes(frame) {
    this.saveState({ frameId: frame.id, fields: {
      shapes: frame.shapes,
      threat_status: frame.threat_status
    } });
  }

  copyFromPreviousFrame() {
    if (!this.displayedFrame || this.displayedFrame !== this.project.images[this.project.currentImageIndex]) return;
    let sourceShapes = null;
    let sourceName = '';

    if (this.project.currentImageIndex > 0) {
      const prevImg = this.project.images[this.project.currentImageIndex - 1];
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
      c.id = 'shape_' + crypto.randomUUID();
      return c;
    });

    this.engine.shapes = cloned;
    this.project.images[this.project.currentImageIndex].shapes = JSON.parse(JSON.stringify(cloned));
    this.lastAnnotatedShapes = JSON.parse(JSON.stringify(cloned));

    this._updateFrameThreatStatus();
    this._renderObjectsList();
    this._renderDossier();
    this._renderFileList();
    this._updateStats();
    this.engine.requestRender();
    this._saveFrameShapes(this.displayedFrame);

    this.showToast(`Скопировано ${cloned.length} объектов с кадра "${sourceName}"!`, 'success');
  }

  // --- Frame Deletion & Purging ---

  deleteCurrentFrame() {
    if (this.project.images.length === 0 || this.project.currentImageIndex === -1) return;
    const removedName = this.project.images[this.project.currentImageIndex].name;
    this.project.images.splice(this.project.currentImageIndex, 1);

    if (!this.project.images.length) {
      this._setProjectFrames([]);
    } else {
      this._updateTimelineRange();
      this._loadImageAtIndex(Math.min(this.project.currentImageIndex, this.project.images.length - 1));
      this._renderFileList();
      this._updateStats();
    }
    this.saveState();
    this.showToast(`Кадр ${removedName} исключён из проекта.`, 'info');
  }

  async purgeEmptyFrames() {
    const emptyCount = this.project.images.filter(i => !i.shapes || i.shapes.length === 0).length;
    if (emptyCount === 0) {
      this.showToast('В проекте нет пустых кадров для очистки.', 'info');
      return;
    }

    if (!confirm(`Будет удалено ${emptyCount} неразмеченных кадров из ${this.project.images.length}. Оставить только размеченные?`)) {
      return;
    }

    try {
      const data = await sigurmarkApi.post('/api/frames/purge_empty', { frames: this.project.images });
      if (data.status === 'ok') {
        await this._setProjectFrames(data.frames);
        this.saveState();
        this.showToast(`Успешно очищено ${data.purged_count} пустых кадров! Оставлено: ${data.remaining_count}`, 'success');
      }
    } catch (e) {
      // Client-side fallback
      await this._setProjectFrames(this.project.images.filter(i => i.shapes && i.shapes.length > 0));
      this.saveState();
      this.showToast(`Очищено ${emptyCount} пустых кадров.`, 'success');
    }
  }

  // --- AI Weapon & Threat Detection Integration ---

  async runAiDetection(mode = 'current') {
    if (!this.project.images[this.project.currentImageIndex]) {
      this.showToast('Нет загруженных кадров для ИИ-разметки.', 'error');
      return;
    }

    if (mode === 'current') {
      const cur = this.project.images[this.project.currentImageIndex];
      this.showToast('🤖 Запуск локальной детекции людей и оружия на текущем кадре...', 'info');

      try {
        const data = await sigurmarkApi.post('/api/ai/detect', { frame_name: cur.name });
        if (data.status === 'ok') {
          const index = this.project.images.indexOf(cur);
          if (index < 0 || this.resetting) return;
          this._applyAiResultsToFrame(index, data.result);
          this.saveState();
          this.showToast(`ИИ обнаружил объектов: ${data.result.shapes.length}!`, 'success');
        } else {
          this.showToast('Ошибка ИИ: ' + data.message, 'error');
        }
      } catch (e) {
        console.error(e);
        this.showToast(e.message || 'Сбой вызова ИИ-детектора.', 'error');
      }
    } else if (mode === 'all') {
      const submittedFrames = new Set(this.project.images);
      const names = this.project.images.map(i => i.name);
      this.showToast(`🤖 Запуск пакетной ИИ-разметки для всех ${names.length} кадров...`, 'info');

      try {
        const data = await sigurmarkApi.post('/api/ai/detect_batch', { frame_names: names });
        if (data.status === 'ok') {
          let totalDetected = 0;
          this.project.images.forEach((img, idx) => {
            if (submittedFrames.has(img) && data.results[img.name]) {
              this._applyAiResultsToFrame(idx, data.results[img.name], false);
              totalDetected += data.results[img.name].shapes.length;
            }
          });

          this._loadImageAtIndex(this.project.currentImageIndex);
          this._renderFileList();
          this._updateStats();
          this.saveState();
          this.showToast(`Пакетная разметка завершена! Найдено объектов: ${totalDetected}`, 'success');
        }
      } catch (e) {
        this.showToast(e.message || 'Ошибка пакетной детекции.', 'error');
      }
    }
  }

  _applyAiResultsToFrame(frameIdx, result, refreshCurrent = true) {
    const frame = this.project.images[frameIdx];
    const aiShapes = result.shapes || [];

    // Ensure all AI classes exist in SODO palette
    aiShapes.forEach(s => {
      let cls = this.project.classes.find(c => c.name === s.className);
      if (!cls) {
        cls = {
          id: 'cls_' + crypto.randomUUID(),
          name: s.className,
          color: s.color || '#ef4444'
        };
        this.project.classes.push(cls);
      }
      s.classId = cls.id;
    });

    frame.shapes = aiShapes;
    frame.threat_status = result.threat_status || 'clear';
    frame.summary = result.summary || '';

    this._renderClasses();
    this.engine.setClasses(this.project.classes, this.project.activeClassId);

    if (refreshCurrent && frame === this.displayedFrame) {
      this.engine.shapes = JSON.parse(JSON.stringify(aiShapes));
      this._renderObjectsList();
      this._renderDossier();
      this._updateHUD();
      this._updateTimelineInfo();
      this.engine.requestRender();
    }
  }

  _updateFrameThreatStatus() {
    if (this.project.currentImageIndex < 0 || this.project.currentImageIndex >= this.project.images.length) return;
    const cur = this.project.images[this.project.currentImageIndex];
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
    this.panels.renderDossier(this.project.images[this.project.currentImageIndex], this.engine);
  }

  // --- Project Reset / Delete Video ---

  async resetProject() {
    if (this.resetting || this.extracting || this.importingVideo || !this.persistence.enabled) return;
    if ((this.project.images.length || this.project.currentVideoMeta) &&
        !confirm('Удалить текущее видео, кадры и разметку и начать новый проект?')) return;
    this.resetting = true;
    this.canvasElem.inert = true;
    this.notesInput.disabled = true;
    if (this.isPlaying) this.togglePlayback();
    try {
      if (!(await this.persistence.flush())) return;
      const data = await sigurmarkApi.post('/api/project/reset', { revision: this.persistence.revision });
      this.persistence.adopt(data.revision);
      this.project = new ProjectState();
      this.engine.setClasses(this.project.classes, this.project.activeClassId);
      this._renderClasses();
      this.clipboardShape = null;
      await this._setProjectFrames([]);
      this.saveStatus.textContent = 'Новый проект';
      this.showToast('Проект сброшен. Можно загрузить новое видео.', 'info');
    } catch (error) {
      this.showToast(error.message || 'Не удалось сбросить рабочий проект.', 'error');
    } finally {
      this.resetting = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
    }
  }

  // --- Strict Flat-Structure Dataset Export (ZIP / RAR + PDF / TXT) ---

  async exportStrictDossier() {
    if (this.project.images.length === 0) {
      this.showToast('Нет кадров для экспорта.', 'error');
      return;
    }
    if (this.project.images.some(frame => frame.missing_media)) {
      this.showToast('Сначала верните недоступные файлы кадров в папку проекта.', 'error');
      return;
    }

    this._saveCurrentShapes();

    const archiveFmt = document.getElementById('exportArchiveFormat').value; // 'zip' or 'rar'
    const docFmt = document.getElementById('exportDocFormat').value;         // 'pdf' or 'txt'
    const result = document.getElementById('exportResult');
    result.textContent = '';

    this.showToast(`Формирование датасета (${archiveFmt.toUpperCase()}) с разметкой на кадрах и досье (${docFmt.toUpperCase()})...`, 'info');

    try {
      // Prepare fully resolved frames with exact className and color on every shape
      const resolvedFrames = this.project.images.map(img => {
        const shapes = (img.shapes || []).map(s => {
          const cls = this.engine.getClassById(s.classId) || this.project.classes.find(c => c.id === s.classId);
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

      const data = await sigurmarkApi.post('/api/export_dossier', {
          archive_format: archiveFmt,
          doc_format: docFmt,
          frames: resolvedFrames,
          classes: this.project.classes
        });
      if (data.status === 'ok') {
        result.textContent = data.warning || `Архив сохранён в ${data.saved_to}`;
        this.showToast('Архив готов.', 'success');
      } else {
        this.showToast('Ошибка при формировании архива: ' + data.message, 'error');
      }
    } catch (e) {
      console.error(e);
      this.showToast(e.message || 'Сбой экспорта досье.', 'error');
    }
  }

  // --- Standard UI Rendering & Lists ---

  getFilteredIndices() {
    return this.project.images.map((img, idx) => {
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
    this.panels.renderFileList(this.project.images, this.getFilteredIndices(), this.project.currentImageIndex,
      index => this._loadImageAtIndex(index));
  }

  _highlightActiveFile() {
    this.panels.highlightActiveFile(this.project.currentImageIndex);
  }

  _renderObjectsList() {
    this.panels.renderObjectsList(this.engine);
  }

  _renderClasses() {
    this.panels.renderClasses(this.project.classes, this.project.activeClassId,
      id => this.setActiveClass(id), id => this.deleteClass(id));
  }

  setActiveClass(classId) {
    this.project.activeClassId = classId;
    this.engine.setClasses(this.project.classes, this.project.activeClassId);

    if (this.engine.selectedShapeId) {
      const shape = this.engine.shapes.find(s => s.id === this.engine.selectedShapeId);
      if (shape) {
        this.engine.pushUndoState();
        shape.classId = classId;
        const cls = this.project.classes.find(c => c.id === classId);
        if (cls) {
          shape.className = cls.name;
          shape.label = cls.name;
          shape.name = cls.name;
          shape.color = cls.color;
        }
        this._renderObjectsList();
        this._renderDossier();
        this.engine.requestRender();
        this._saveCurrentShapes();
      }
    }
    this.saveState();
    this._renderClasses();
  }

  addClass(name, color) {
    if (!name || name.trim() === '') return;
    const newClass = {
      id: 'cls_' + crypto.randomUUID(),
      name: name.trim(),
      color: color || '#ef4444'
    };
    this.project.classes.push(newClass);
    this.setActiveClass(newClass.id);
    this.saveState();
  }

  deleteClass(classId) {
    if (this.project.classes.length <= 1) return;
    const idx = this.project.classes.findIndex(c => c.id === classId);
    if (idx !== -1) {
      this.project.classes.splice(idx, 1);
      if (this.project.activeClassId === classId) this.project.activeClassId = this.project.classes[0].id;
      this.engine.setClasses(this.project.classes, this.project.activeClassId);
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
    if (this.project.currentImageIndex >= 0 && this.project.currentImageIndex < this.project.images.length) {
      const curImg = this.project.images[this.project.currentImageIndex];
      const hudDim = document.getElementById('hudDimensions');
      const statusImg = document.getElementById('statusImageName');
      const hudTc = document.getElementById('hudTimecode');
      if (hudDim) hudDim.innerText = `${curImg.width} × ${curImg.height} px`;
      if (statusImg) statusImg.innerText = `${curImg.name} (${this.project.currentImageIndex + 1}/${this.project.images.length})`;
      if (hudTc) hudTc.innerText = curImg.timecode || '00:00.000';
    }
  }

  _updateStats() {
    const total = this.project.images.length;
    const labeled = this.project.images.filter(i => i.shapes && i.shapes.length > 0).length;
    const threatCount = this.project.images.filter(i => i.threat_status === 'threat').length;
    const totalObjects = this.project.images.reduce((acc, i) => acc + (i.shapes ? i.shapes.length : 0), 0);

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

  saveState(change) {
    if (!this.resetting) this.persistence.schedule(change);
  }

  async finishProjectBeforeClose() {
    if (!this.persistence.hasPending()) return true;
    if (await this.persistence.flush()) return true;
    return confirm('Последние правки ещё не записались в проект. Всё равно закрыть SigurMark?');
  }

  async _checkServerAndLoadState() {
    const mode = document.getElementById('statusMode');
    try {
      const { project, recovered } = await this.persistence.load();
      mode.textContent = 'SigurMark: Онлайн';
      if (project?.classes?.length) {
        this.project.classes = project.classes;
        this.project.activeClassId = this.project.classes.some(cls => cls.id === project.activeClassId)
          ? project.activeClassId : this.project.classes[0].id;
        this.engine.setClasses(this.project.classes, this.project.activeClassId);
        this._renderClasses();
      }
      if (project) {
        this.project.currentVideoMeta = project.video;
        await this._setProjectFrames(project.images, project.activeFrameId);
        this.saveStatus.textContent = recovered ? 'Последние правки восстановлены' : 'Проект восстановлен';
        return;
      }
      this.saveStatus.textContent = 'Новый проект';
      this._checkAutoGuide();
    } catch (error) {
      this.retrySaveButton.hidden = false;
      this.saveStatus.textContent = error.message || 'Не удалось открыть рабочий проект.';
      this.showToast(this.saveStatus.textContent, 'error');
    }
  }

  _setConflictingDrafts(drafts) {
    this.conflictingDrafts = drafts;
    this.downloadDraftButton.hidden = drafts.length === 0;
    if (drafts.length) this.showToast('Есть черновик от другой версии проекта. Его можно скачать в левой панели.', 'warning');
  }

  async _downloadConflictingDrafts() {
    const saveDrafts = window.pywebview?.api?.export_project_drafts;
    if (saveDrafts) {
      try {
        const saved = await saveDrafts(this.conflictingDrafts.map(draft => draft.id));
        if (saved) this.showToast('Черновик сохранён в файл.', 'success');
      } catch {
        this.showToast('Не удалось сохранить файл черновика.', 'error');
      }
      return;
    }
    const link = document.createElement('a');
    const blob = new Blob([JSON.stringify(this.conflictingDrafts, null, 2)], { type: 'application/json' });
    link.href = URL.createObjectURL(blob);
    link.download = 'sigurmark-drafts.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  // --- Layout-Independent Keyboard Events ---

  _bindHotkeys() {
    window.addEventListener('keydown', (e) => {
      if (this.resetting || this.importingVideo) return;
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
        if (classIdx >= 0 && classIdx < this.project.classes.length) {
          e.preventDefault();
          this.setActiveClass(this.project.classes[classIdx].id);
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
    this.retrySaveButton.addEventListener('click', () => {
      if (this.persistence.enabled) this.persistence.flush();
      else this._checkServerAndLoadState();
    });
    this.downloadDraftButton.addEventListener('click', () => this._downloadConflictingDrafts());
    this.resumeVideoButton.addEventListener('click', () => {
      if (this.project.currentVideoMeta) this._showVideoExtractModal(this.project.currentVideoMeta);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.persistence.hasPending()) this.persistence.flush();
    });
    window.addEventListener('beforeunload', event => {
      if (this.persistence.hasPending()) {
        this.persistence.flush();
        event.preventDefault();
        event.returnValue = '';
      }
    });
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
      if (idx !== this.project.currentImageIndex) {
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
    this.notesInput.addEventListener('input', (e) => {
      if (this.displayedFrame === this.project.images[this.project.currentImageIndex] && this.displayedFrame) {
        this.displayedFrame.user_notes = e.target.value;
        this.saveState({ frameId: this.displayedFrame.id, fields: { user_notes: e.target.value } });
      }
    });
    this.notesInput.addEventListener('blur', () => {
      if (this.persistence.hasPending()) this.persistence.flush();
    });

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
      if (this.project.images.length > 0 && e.target === this.dropzoneElem) {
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

    toast.innerHTML = icon;
    const label = document.createElement('span');
    label.textContent = message;
    toast.appendChild(label);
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
