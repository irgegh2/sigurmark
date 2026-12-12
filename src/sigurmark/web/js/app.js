import { sigurmarkApi } from './api.js';
import { CanvasEngine } from './canvas.js';
import { escapeXml } from './exporter.js';
import { ProjectPanels } from './panels.js';
import { ProjectPersistence } from './project-persistence.js';
import { ProjectState } from './project-state.js';
import './storage-settings.js';
import './legacy-import.js';
import { MediaImport, mediaKind } from './media-import.js';
import { AutomationReview, isLegacyProposal } from './automation.js';
import { ProjectExport } from './project-export.js';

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
  deleteCurrentFrame: { label: 'Исключить текущий кадр', code: 'Delete', ctrl: false, shift: true, alt: false, altCodes: ['Backspace'], ruChar: null },
  undo: { label: 'Отменить действие (Undo)', code: 'KeyZ', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'Я' },
  redo: { label: 'Повторить действие (Redo)', code: 'KeyZ', ctrl: true, shift: true, alt: false, altCodes: [], ruChar: 'Я' },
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
    this.cancelImageLoad = null;
    this.includedIndices = [];
    this.undoStack = [];
    this.redoStack = [];
    this.extracting = false;
    this.importingMedia = false;
    this.filterMode = 'all'; // 'all' | 'threat' | 'labeled' | 'unlabeled'
    this.searchQuery = '';
    this.clipboardShape = null;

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
    this.videoSourceControls = document.getElementById('videoSourceControls');
    this.videoSourceSelect = document.getElementById('videoSourceSelect');
    this.downloadDraftButton = document.getElementById('downloadProjectDraft');
    this.undoButton = document.getElementById('btnUndo');
    this.redoButton = document.getElementById('btnRedo');
    this.frameLoading = document.getElementById('frameLoading');
    this.conflictingDrafts = [];
    this.persistence = new ProjectPersistence(() => this.project.snapshot(), (message, failed = false) => {
      this.saveStatus.textContent = message;
      this.retrySaveButton.hidden = !failed;
    }, drafts => this._setConflictingDrafts(drafts));

    // Initialize Canvas Engine
    this.engine = new CanvasEngine(this.canvasElem, {
      onShapeSelected: (shapeId) => this._onShapeSelected(shapeId),
      onShapeModified: (shapes) => this._onShapeModified(shapes),
      onCursorMove: (info) => this._onCursorMove(info),
      onZoomChange: (zoom) => this._onZoomChange(zoom),
    });

    this.engine.setClasses(this.project.classes, this.project.activeClassId);
    this.automationReview = new AutomationReview({
      selectedFrame: () => this.displayedFrame,
      canEdit: () => !this.editingLocked,
      canSubmit: () => !this.resetting && !this.importingMedia && !this.extracting,
      draw: (proposals, selected) => this.engine.setProposals(proposals, selected),
      save: (frame, automation) => {
        frame.automation = automation;
        this.saveState({ frameId: frame.id, fields: { automation } });
      },
      confirm: (frame, proposals, state, legacy) => this.confirmProposals(frame, proposals, state, legacy)
    });

    this.projectExport = new ProjectExport({
      frames: () => this.project.images.filter(frame => !frame.excluded),
      selectedFrame: () => this.displayedFrame,
      prepare: async () => {
        if (this.editingLocked || !await this.persistence.flush()) {
          throw new Error('Сначала завершите и сохраните текущие правки.');
        }
        return this.persistence.revision;
      }
    });

    // Setup UI & Events
    this.initTheme();
    this._bindHotkeys();
    this._bindUIEvents();
    this._renderClasses();
    this._updateHistoryButtons();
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

  async _withMediaChange(operation) {
    if (!this.persistence.enabled || this.editingLocked) {
      throw new Error('Дождитесь открытия проекта или завершите текущую операцию или фигуру.');
    }
    this.importingMedia = true;
    if (this.isPlaying) this.togglePlayback();
    this.canvasElem.inert = true;
    this.notesInput.disabled = true;
    try {
      if (!(await this.persistence.flush())) {
        throw new Error('Перед импортом нужно сохранить текущие правки.');
      }
      return await operation();
    } finally {
      this.importingMedia = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
      this._updateVideoSources();
    }
  }

  _addVideo(video) {
    this.project.videos.push(video);
    this.project.currentVideoMeta = video;
  }

  async importMedia(items, report) {
    return this._withMediaChange(async () => {
      const currentFrame = this.project.images[this.project.currentImageIndex]?.id;
      const addedFrames = [];
      let videoAdded = false;
      let reload = false;
      for (const [index, item] of items.entries()) {
        const { file, name } = item;
        let error = item.error;
        const kind = file && mediaKind(file);
        if (!error && !kind) error = 'Формат файла не поддерживается.';
        if (!error && file.size === 0) error = 'Файл пустой.';
        if (!error && reload) error = 'Проект изменился или связь прервалась. Повторите импорт этого файла.';
        if (!error) {
          try {
            const response = await sigurmarkApi.request('/api/media/import', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/octet-stream',
                'X-Media-Kind': kind,
                'X-File-Name': encodeURIComponent(file.name),
                'X-Relative-Path': encodeURIComponent(name),
                'X-Project-Revision': this.persistence.revision ?? ''
              },
              body: file
            });
            this.persistence.adopt(response.revision);
            if (response.frame) addedFrames.push(response.frame);
            if (response.video) {
              this._addVideo(response.video);
              videoAdded = true;
            }
          } catch (failure) {
            error = failure.message || 'Не удалось подтвердить импорт файла.';
            reload = !failure.status || failure.status === 409;
          }
        }
        report({ name, error }, index);
      }
      if (addedFrames.length) {
        await this._setProjectFrames([...this.project.images, ...addedFrames], currentFrame);
      }
      if (reload) {
        const data = await sigurmarkApi.request('/api/project');
        this.persistence.adopt(data.revision);
        await this._restoreProject(data.project);
      }
      if (videoAdded || addedFrames.length) this.saveStatus.textContent = 'Материалы сохранены';
      return { videoAdded };
    });
  }

  async loadDemoVideo() {
    try {
      const video = await this._withMediaChange(async () => {
        const data = await sigurmarkApi.request('/api/video/demo_load', {
          headers: { 'X-Project-Revision': this.persistence.revision ?? '' }
        });
        this.persistence.adopt(data.revision);
        this._addVideo(data.video);
        this.saveStatus.textContent = 'Демо-видео сохранено';
        return data.video;
      });
      this._showVideoExtractModal(video);
    } catch (error) {
      this.showToast(error.message || 'Не удалось загрузить демо-видео.', 'error');
    }
  }

  async selectVideo(sourceId) {
    try {
      await this._withMediaChange(async () => {
        const data = await sigurmarkApi.post('/api/video/select', {
          source_id: sourceId, revision: this.persistence.revision
        });
        this.persistence.adopt(data.revision);
        this.project.currentVideoMeta = data.video;
      });
    } catch (error) {
      this._updateVideoSources();
      this.showToast(error.message, 'error');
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
    const sourceId = this.project.currentVideoMeta?.source_id;
    if (!sourceId || !this.persistence.enabled || this.editingLocked) return;
    this.extracting = true;
    this.canvasElem.inert = true;
    this.notesInput.disabled = true;
    if (this.isPlaying) this.togglePlayback();
    try {
      if (!(await this.persistence.flush())) return;
      const progressDiv = document.getElementById('videoExtractProgress');
      const fill = document.getElementById('extractProgressBarFill');
      const text = document.getElementById('extractProgressText');
      progressDiv.style.display = 'block';
      fill.style.width = '30%';
      text.textContent = 'Извлечение кадров из видео…';
      const data = await sigurmarkApi.post('/api/video/extract', {
        count, source_id: sourceId, revision: this.persistence.revision
      });
      this.persistence.adopt(data.revision);
      this.videoModal.classList.remove('open');
      await this._setProjectFrames(data.frames, data.activeFrameId);
      this.saveStatus.textContent = 'Кадры сохранены';
      this.showToast(`Извлечено кадров: ${data.total_extracted}.`, 'success');
    } catch (error) {
      document.getElementById('videoExtractProgress').style.display = 'none';
      this.showToast(error.message || 'Ошибка при извлечении кадров.', 'error');
    } finally {
      this.extracting = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
    }
  }

  _updateVideoSources() {
    const videos = this.project.videos;
    this.videoSourceControls.hidden = !videos.length;
    this.videoSourceSelect.replaceChildren(...videos.map((video, index) => {
      const option = document.createElement('option');
      option.value = video.source_id;
      option.textContent = `${index + 1}. ${video.display_path || video.original_filename || video.source_name}`;
      return option;
    }));
    this.videoSourceSelect.value = this.project.currentVideoMeta?.source_id ?? '';
  }

  async _setProjectFrames(frames, activeFrameId) {
    this.project.replaceFrames(frames);
    this._updateTimelineRange();
    this._resetFrameView();
    this.dropzoneElem.classList.toggle('hidden', this.project.images.length > 0);
    this._updateVideoSources();
    this._renderFileList();
    this._updateStats();
    const selected = this.project.images.findIndex(frame => frame.id === activeFrameId && !frame.excluded);
    await this._loadImageAtIndex(selected >= 0 ? selected : this.includedIndices[0], { persist: false });
  }

  _resetFrameView() {
    this._loadSeq++;
    this.cancelImageLoad?.();
    this.project.currentImageIndex = -1;
    this.project.selectedFrameId = null;
    this.displayedFrame = null;
    this.engine.setImage(null);
    this.notesInput.value = '';
    this.notesInput.disabled = true;
    this.frameLoading.hidden = true;
    this.automationReview.refresh();
    this.panels.clearDossier(this.project.images.length && !this.includedIndices.length
      ? 'Все кадры исключены. Их можно вернуть на вкладке «Кадры».' : 'Выберите кадр или добавьте материалы.');
    this._renderObjectsList();
    this._highlightActiveFile();
    this._updateTimelineInfo();
    this._updateHUD();
  }

  // --- Image Navigation & Timeline Scrubbing ---

  get editingLocked() {
    return this.importingMedia || this.extracting || this.resetting || this.engine.isEditing;
  }

  _updateTimelineRange() {
    this.includedIndices = this.project.images.flatMap((frame, index) => frame.excluded ? [] : [index]);
    this.timelineSlider.max = Math.max(0, this.includedIndices.length - 1);
    this.timelineSlider.disabled = this.includedIndices.length < 2;
  }

  async _loadImageAtIndex(index, { persist = true } = {}) {
    const frame = this.project.images[index];
    if (!frame || frame.excluded) return;
    if (persist && this.editingLocked) {
      this._updateTimelineInfo();
      if (this.engine.isEditing) this.showToast('Завершите фигуру или нажмите Esc перед сменой кадра.', 'info');
      return;
    }
    const identity = frame.id;
    if (this.project.selectedFrameId === identity) return;

    const sequence = ++this._loadSeq;
    this.project.currentImageIndex = index;
    this.project.selectedFrameId = identity;
    this.displayedFrame = null;
    this.notesInput.value = '';
    this.notesInput.disabled = true;
    this.frameLoading.hidden = false;
    this.engine.setImage(null);
    this.automationReview.refresh();
    this.panels.clearDossier('Кадр загружается…');
    this._renderObjectsList();
    this._highlightActiveFile();
    this._updateTimelineInfo();
    this._updateHUD();

    const image = new Image();
    const loaded = await new Promise(resolve => {
      this.cancelImageLoad?.();
      const finish = result => {
        this.cancelImageLoad = null;
        image.onload = null;
        image.onerror = null;
        resolve(result);
      };
      this.cancelImageLoad = () => {
        finish(null);
        image.removeAttribute('src');
      };
      image.onload = () => finish(image);
      image.onerror = () => finish(null);
      image.src = frame.url;
    });
    if (sequence !== this._loadSeq || identity !== this.project.selectedFrameId) return;

    this.displayedFrame = frame;
    this.frameLoading.hidden = true;
    frame.missing_media = !loaded;
    if (loaded) {
      frame.width = loaded.naturalWidth;
      frame.height = loaded.naturalHeight;
    }
    this.engine.setImage(loaded, frame.shapes.filter(shape => !isLegacyProposal(shape)));
    this.notesInput.disabled = Boolean(this.importingMedia || this.extracting || this.resetting);
    this._renderObjectsList();
    this._renderDossier();
    this._updateHUD();
    if (document.getElementById('paneExport').classList.contains('active')) this.projectExport.refresh();
    if (!loaded) this.showToast(`Файл кадра ${frame.name} недоступен. Разметка и заметки сохранены.`, 'warning');
    if (persist) this.saveState({ activeFrameId: identity });
  }

  prevImage() {
    if (this.project.images.length === 0) return;
    const filtered = this.filterMode === 'excluded' ? this.includedIndices : this.getFilteredIndices();
    const curPos = filtered.indexOf(this.project.currentImageIndex);
    if (curPos > 0) this._loadImageAtIndex(filtered[curPos - 1]);
    else if (curPos === -1 && filtered.length > 0) this._loadImageAtIndex(filtered[0]);
  }

  nextImage() {
    if (this.project.images.length === 0) return;
    const filtered = this.filterMode === 'excluded' ? this.includedIndices : this.getFilteredIndices();
    const curPos = filtered.indexOf(this.project.currentImageIndex);
    if (curPos !== -1 && curPos < filtered.length - 1) this._loadImageAtIndex(filtered[curPos + 1]);
    else if (curPos === -1 && filtered.length > 0) this._loadImageAtIndex(filtered[0]);
  }

  togglePlayback() {
    if (!this.isPlaying && (this.includedIndices.length <= 1 || this.editingLocked)) return;
    this.isPlaying = !this.isPlaying;
    const btn = document.getElementById('btnTimelinePlay');
    if (this.isPlaying) {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
      this.playbackTimer = setInterval(() => {
        const position = this.includedIndices.indexOf(this.project.currentImageIndex);
        if (this.engine.isEditing || position === this.includedIndices.length - 1) {
          this.togglePlayback();
          return;
        }
        if (this.displayedFrame) this._loadImageAtIndex(this.includedIndices[position + 1]);
      }, 100); // 10 FPS preview
    } else {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  _updateTimelineInfo() {
    const position = this.includedIndices.indexOf(this.project.currentImageIndex);
    const cur = this.project.images[this.project.currentImageIndex];
    this.timelineSlider.value = Math.max(0, position);
    const info = document.getElementById('timelineCurrentInfo');
    const alert = document.getElementById('timelineThreatAlert');
    info.textContent = cur
      ? `${cur.timecode || '00:00.000'} · Кадр ${position + 1} из ${this.includedIndices.length}`
      : 'Кадр 0 из 0';
    if (!cur) {
      alert.textContent = '';
      return;
    }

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

  _shapeFields(shapes) {
    let hasThreat = false;
    let hasPerson = false;
    for (const shape of shapes) {
      if (isLegacyProposal(shape)) continue;
      const name = (shape.className || shape.label || '').toLowerCase();
      if (name.includes('оружие') || name.includes('оружием') || name.includes('автомат') || name.includes('пистолет')) {
        hasThreat = true;
      }
      if (name.includes('человек')) hasPerson = true;
    }
    return { shapes, threat_status: hasThreat ? 'threat' : hasPerson ? 'warning' : 'clear' };
  }

  _applyClass(shape, cls) {
    return { ...shape, classId: cls.id, className: cls.name, label: cls.name, name: cls.name, color: cls.color };
  }

  _recordEdit(frames, palette) {
    const previous = {
      frames: frames.map(({ frame, fields }) => ({
        id: frame.id, fields: Object.fromEntries(Object.keys(fields).map(key => [key, frame[key]]))
      })),
      activeFrameId: this.project.selectedFrameId
    };
    const next = { frames: frames.map(({ frame, fields }) => ({ id: frame.id, fields })) };
    if (palette) {
      previous.palette = { classes: this.project.classes, activeClassId: this.project.activeClassId };
      next.palette = palette;
    }
    const action = { previous, next };
    this.undoStack.push(action);
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack.length = 0;
    this._applyEdit(next);
    next.activeFrameId = this.project.selectedFrameId;
    this._updateHistoryButtons();
  }

  _applyEdit(edit) {
    const indexed = this.project.framesById;
    const frames = edit.frames.filter(entry => indexed.has(entry.id));
    const exclusionsChanged = frames.some(({ fields }) => 'excluded' in fields);
    if (edit.palette) {
      this.project.classes = edit.palette.classes;
      this.project.activeClassId = edit.palette.activeClassId;
      if (this.clipboardShape && !this.project.classes.some(cls => cls.id === this.clipboardShape.classId)) {
        this.clipboardShape = null;
      }
      this.engine.setClasses(this.project.classes, this.project.activeClassId);
      this._renderClasses();
    }
    for (const { id, fields } of frames) Object.assign(indexed.get(id).frame, fields);

    const previousIndex = this.project.currentImageIndex;
    const requested = indexed.get(edit.activeFrameId)?.frame || indexed.get(this.project.selectedFrameId)?.frame;
    let activeFrameId = requested && !requested.excluded ? requested.id : null;
    if (exclusionsChanged) {
      this._updateTimelineRange();
      if (!activeFrameId) {
        const index = this.includedIndices.find(index => index >= previousIndex) ?? this.includedIndices.at(-1);
        activeFrameId = this.project.images[index]?.id ?? null;
      }
      if (!activeFrameId) this._resetFrameView();
      this._updateTimelineInfo();
    }

    if (activeFrameId && activeFrameId !== this.project.selectedFrameId) {
      this._loadImageAtIndex(indexed.get(activeFrameId).index, { persist: false });
    } else if (this.displayedFrame && frames.some(entry => entry.id === this.displayedFrame.id)) {
      this.engine.shapes = structuredClone(this.displayedFrame.shapes.filter(shape => !isLegacyProposal(shape)));
      if (!this.engine.shapes.some(shape => shape.id === this.engine.selectedShapeId)) this.engine.selectedShapeId = null;
      this.engine.requestRender();
      this._renderObjectsList();
      this._renderDossier();
      this._updateTimelineInfo();
    }

    if (exclusionsChanged && document.getElementById('paneExport').classList.contains('active')) this.projectExport.refresh();
    if (exclusionsChanged || frames.length > 1) this._renderFileList();
    else if (frames.length === 1) this._refreshFrameRow(indexed.get(frames[0].id).frame);
    if (frames.length) this._updateStats();
    this.saveState({ frames, palette: edit.palette, activeFrameId: this.project.selectedFrameId });
  }

  _updateHistoryButtons() {
    this.undoButton.disabled = this.undoStack.length === 0;
    this.redoButton.disabled = this.redoStack.length === 0;
  }

  _clearHistory() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this._updateHistoryButtons();
  }

  stepHistory(redo = false) {
    if (this.editingLocked) return;
    const from = redo ? this.redoStack : this.undoStack;
    const to = redo ? this.undoStack : this.redoStack;
    const action = from.pop();
    if (!action) return;
    this._applyEdit(redo ? action.next : action.previous);
    to.push(action);
    this._updateHistoryButtons();
  }

  copyFromPreviousFrame() {
    const frame = this.displayedFrame;
    if (!frame || !this.engine.image || this.editingLocked) return;
    const source = this.project.images.slice(0, this.project.currentImageIndex)
      .findLast(candidate => !candidate.excluded && candidate.shapes.some(shape => !isLegacyProposal(shape)));
    if (!source) {
      this.showToast('Нет разметки на предыдущих кадрах для копирования.', 'info');
      return;
    }
    const shapes = [...frame.shapes.filter(isLegacyProposal),
      ...source.shapes.filter(shape => !isLegacyProposal(shape)).map(shape => ({ ...shape, id: 'shape_' + crypto.randomUUID() }))];
    this._recordEdit([{ frame, fields: this._shapeFields(shapes) }]);
    this.showToast(`Разметка скопирована с кадра «${source.name}».`, 'success');
  }

  _setExcluded(frames, excluded) {
    if (this.editingLocked || !frames.length) return;
    if (this.isPlaying) this.togglePlayback();
    this._recordEdit(frames.map(frame => ({ frame, fields: { excluded } })));
    this.showToast(excluded ? `Кадров исключено: ${frames.length}.` : `Кадров возвращено: ${frames.length}.`, 'info');
  }

  deleteCurrentFrame() {
    if (this.displayedFrame) this._setExcluded([this.displayedFrame], true);
  }

  _isEmptyFrame(frame) {
    return frame && !frame.excluded && !frame.shapes.length && !frame.user_notes.trim()
      && !frame.automation?.proposals?.length && frame.automation?.status !== 'reviewed';
  }

  purgeEmptyFrames() {
    if (this.editingLocked) return;
    const frames = this.project.images.filter(frame => this._isEmptyFrame(frame));
    if (!frames.length) {
      this.showToast('Нет кадров без фигур и заметок.', 'info');
      return;
    }
    if (this.isPlaying) this.togglePlayback();
    const preview = document.createDocumentFragment();
    for (const frame of frames) {
      const item = document.createElement('li');
      item.textContent = frame.display_path || frame.name;
      preview.appendChild(item);
    }
    document.getElementById('purgeFrameList').replaceChildren(preview);
    document.getElementById('purgeDescription').textContent =
      `Кадров к исключению: ${frames.length} из ${this.includedIndices.length}. Разметка, заметки и результаты проверки останутся.`;
    this.purgePreview = frames.map(frame => frame.id);
    const dialog = document.getElementById('purgeDialog');
    dialog.returnValue = '';
    dialog.showModal();
  }

  // --- AI Weapon & Threat Detection Integration ---

  async runAiDetection(mode = 'current') {
    if (this.editingLocked) return;
    const frames = mode === 'current' ? [this.displayedFrame].filter(Boolean)
      : this.project.images.filter(frame => !frame.excluded);
    try {
      const { results, errors, skipped } = await this.automationReview.run(
        frames, frame => this.project.framesById.get(frame.id)?.frame === frame,
        () => this.persistence.flush());
      this.showToast(`Авторазметка. Обработано: ${results}. Ошибок: ${errors}. Пропущено: ${skipped}.`,
        errors || skipped ? 'warning' : 'success');
    } catch (error) {
      this.showToast(error.message || 'Ошибка ИИ-разметки.', 'error');
    }
  }

  confirmProposals(frame, proposals, automation, legacy) {
    const classes = [...this.project.classes];
    const accepted = proposals.map(({ confidence, ...proposal }) => {
      const name = proposal.className || proposal.label || 'Объект';
      let cls = classes.find(item => item.name === name);
      if (!cls) {
        cls = { id: 'cls_' + crypto.randomUUID(), name, color: '#3b82f6' };
        classes.push(cls);
      }
      return this._applyClass({ ...proposal, id: 'shape_' + crypto.randomUUID() }, cls);
    });
    const remains = frame.shapes.filter(shape => !legacy.includes(shape.id));
    const fields = accepted.length || legacy.length ? this._shapeFields([...remains, ...accepted]) : {};
    const palette = classes.length === this.project.classes.length ? undefined :
      { classes, activeClassId: this.project.activeClassId };
    this._recordEdit([{ frame, fields: { ...fields, automation } }], palette);
  }

  _renderDossier() {
    this.panels.renderDossier(this.displayedFrame, this.engine);
    this.automationReview.refresh();
  }

  // --- Project Reset / Delete Video ---

  async resetProject() {
    if (this.resetting || this.extracting || this.importingMedia || !this.persistence.enabled) return;
    if ((this.project.images.length || this.project.currentVideoMeta) &&
        !confirm('Удалить материалы и разметку текущего проекта и начать заново?')) return;
    this.resetting = true;
    this.canvasElem.inert = true;
    this.notesInput.disabled = true;
    if (this.isPlaying) this.togglePlayback();
    try {
      if (!(await this.persistence.flush())) return;
      const data = await sigurmarkApi.post('/api/project/reset', { revision: this.persistence.revision });
      this.persistence.adopt(data.revision);
      this.project = new ProjectState();
      this._clearHistory();
      this.engine.setClasses(this.project.classes, this.project.activeClassId);
      this._renderClasses();
      this.clipboardShape = null;
      await this._setProjectFrames([]);
      this.saveStatus.textContent = 'Новый проект';
      this.showToast('Проект сброшен. Можно добавить материалы.', 'info');
    } catch (error) {
      this.showToast(error.message || 'Не удалось сбросить рабочий проект.', 'error');
    } finally {
      this.resetting = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
    }
  }

  // --- Standard UI Rendering & Lists ---

  getFilteredIndices() {
    if (this.filterMode === 'all' && this.searchQuery === '') return this.includedIndices;
    const search = this.searchQuery.toLowerCase();
    return this.project.images.flatMap((frame, index) => this._matchesFrameFilter(frame, search) ? [index] : []);
  }

  _matchesFrameFilter(frame, search) {
    if (frame.excluded !== (this.filterMode === 'excluded')) return false;
    if (search && !(frame.display_path || frame.name).toLowerCase().includes(search)) return false;
    if (this.filterMode === 'threat') return frame.threat_status === 'threat';
    if (this.filterMode === 'labeled') return frame.shapes.length > 0;
    if (this.filterMode === 'unlabeled') return frame.shapes.length === 0;
    return true;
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
      id => this._loadImageAtIndex(this.project.framesById.get(id)?.index),
      id => {
        const frame = this.project.framesById.get(id)?.frame;
        if (frame?.excluded) this._setExcluded([frame], false);
      });
  }

  _highlightActiveFile() {
    this.panels.highlightActiveFile(this.project.currentImageIndex);
  }

  _renderObjectsList() {
    this.panels.renderObjectsList(this.engine, id => {
      if (this.editingLocked || !this.displayedFrame) return;
      this.engine.selectedShapeId = id;
      this.engine.deleteSelectedShape();
    });
  }

  _renderClasses() {
    this.panels.renderClasses(this.project.classes, this.project.activeClassId,
      id => this.setActiveClass(id), id => this.deleteClass(id));
  }

  _refreshFrameRow(frame) {
    const { index } = this.project.framesById.get(frame.id);
    const matches = this._matchesFrameFilter(frame, this.searchQuery.toLowerCase());
    if (matches !== this.panels.fileItems.has(index)) {
      this._renderFileList();
      return;
    }
    this.panels.updateFrameBadge(index, frame);
    this.panels.updateFilterPillCounts(this.project.images);
  }

  setActiveClass(classId, classes = this.project.classes) {
    if (this.editingLocked) return;
    const cls = classes.find(candidate => candidate.id === classId);
    if (!cls) return;
    const palette = { classes, activeClassId: classId };
    const frame = this.displayedFrame;
    const selected = frame?.shapes.find(shape => shape.id === this.engine.selectedShapeId);
    if (selected && selected.classId !== classId) {
      const shapes = frame.shapes.map(shape => shape === selected ? this._applyClass(shape, cls) : shape);
      this._recordEdit([{ frame, fields: this._shapeFields(shapes) }], palette);
    } else if (classes !== this.project.classes) {
      this._recordEdit([], palette);
    } else {
      this.project.activeClassId = classId;
      this.engine.setClasses(classes, classId);
      this._renderClasses();
      this.saveState({ palette });
    }
  }

  addClass(name, color) {
    if (!name.trim()) return;
    const cls = { id: 'cls_' + crypto.randomUUID(), name: name.trim(), color: color || '#ef4444' };
    this.setActiveClass(cls.id, [...this.project.classes, cls]);
  }

  deleteClass(classId) {
    if (this.editingLocked || this.project.classes.length <= 1) return;
    const cls = this.project.classes.find(candidate => candidate.id === classId);
    if (!cls) return;
    const classes = this.project.classes.filter(candidate => candidate.id !== classId);
    const count = this.project.images.reduce((total, frame) =>
      total + frame.shapes.filter(shape => shape.classId === classId).length, 0);
    document.getElementById('deleteClassDescription').textContent =
      `Класс «${cls.name}». Объектов в проекте: ${count}, включая исключённые кадры.`;
    const select = document.getElementById('classReplacement');
    select.replaceChildren(new Option('Выберите новый класс', ''), ...classes.map(item => new Option(item.name, item.id)));
    select.required = count > 0;
    document.getElementById('classReplacementLabel').hidden = !count;
    this.classToDelete = cls.id;
    const dialog = document.getElementById('deleteClassDialog');
    dialog.returnValue = '';
    dialog.showModal();
  }

  _confirmClassRemoval(classId, replacementId) {
    if (this.editingLocked) return;
    const classes = this.project.classes.filter(cls => cls.id !== classId);
    if (!classes.length || classes.length === this.project.classes.length) return;
    const replacement = classes.find(cls => cls.id === replacementId);
    const changes = [];
    for (const frame of this.project.images) {
      if (!frame.shapes.some(shape => shape.classId === classId)) continue;
      if (!replacement) return;
      const shapes = frame.shapes.map(shape => shape.classId === classId ? this._applyClass(shape, replacement) : shape);
      changes.push({ frame, fields: this._shapeFields(shapes) });
    }
    const activeClassId = this.project.activeClassId === classId
      ? (replacement?.id ?? classes[0].id) : this.project.activeClassId;
    this._recordEdit(changes, { classes, activeClassId });
  }

  // --- Canvas Callbacks ---

  _onShapeSelected(shapeId) {
    document.querySelectorAll('.object-item').forEach(el => {
      el.classList.toggle('selected', el.dataset.id === shapeId);
      if (el.dataset.id === shapeId) el.scrollIntoView({ block: 'nearest' });
    });
  }

  _onShapeModified(shapes) {
    const frame = this.displayedFrame;
    if (!frame || frame.id !== this.project.selectedFrameId) return;
    if (JSON.stringify(shapes) === JSON.stringify(frame.shapes.filter(shape => !isLegacyProposal(shape)))) return;
    this._recordEdit([{ frame, fields: this._shapeFields([...structuredClone(shapes), ...frame.shapes.filter(isLegacyProposal)]) }]);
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
    const frame = this.displayedFrame;
    const position = this.includedIndices.indexOf(this.project.currentImageIndex);
    document.getElementById('hudDimensions').textContent = frame?.width && frame?.height
      ? `${frame.width} × ${frame.height} px` : '—';
    document.getElementById('statusImageName').textContent = frame
      ? `${frame.display_path || frame.name} (${position + 1}/${this.includedIndices.length})` : '—';
    document.getElementById('hudTimecode').textContent = frame?.timecode || '00:00.000';
  }

  _updateStats() {
    const total = this.includedIndices.length;
    let labeled = 0;
    let threatCount = 0;
    let totalObjects = 0;
    for (const index of this.includedIndices) {
      const frame = this.project.images[index];
      if (frame.shapes.length) labeled++;
      if (frame.threat_status === 'threat') threatCount++;
      totalObjects += frame.shapes.length;
    }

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
      if (project) {
        await this._restoreProject(project);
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

  async _restoreProject(project) {
    this._clearHistory();
    if (!project) {
      this.project = new ProjectState();
    } else {
      this.project.videos = project.videos || [];
      this.project.currentVideoMeta = project.video ?? null;
      if (project.classes?.length) {
        this.project.classes = project.classes;
        this.project.activeClassId = this.project.classes.some(cls => cls.id === project.activeClassId)
          ? project.activeClassId : this.project.classes[0].id;
      }
    }
    this.engine.setClasses(this.project.classes, this.project.activeClassId);
    this._renderClasses();
    await this._setProjectFrames(project?.images || [], project?.activeFrameId);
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
      if (this.resetting || this.importingMedia || this.extracting) return;
      if (this.recordingAction) {
        this._finishRecordingHotkey(e);
        return;
      }

      if (document.querySelector('dialog[open]') || e.target.matches?.('input, textarea, select, [contenteditable]')) return;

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

      if (e.key === 'Escape' && this.engine.isEditing) {
        e.preventDefault();
        this.engine.cancelGesture();
        this.engine.shapes = structuredClone(this.displayedFrame.shapes.filter(shape => !isLegacyProposal(shape)));
        this.engine.requestRender();
        return;
      }

      // Check actions
      if (this.matchesHotkey(e, 'toolBbox')) { e.preventDefault(); this.setTool('bbox'); return; }
      if (this.matchesHotkey(e, 'toolPolygon')) { e.preventDefault(); this.setTool('polygon'); return; }
      if (this.matchesHotkey(e, 'toolSelect')) { e.preventDefault(); this.setTool('select'); return; }
      if (this.matchesHotkey(e, 'copyPrevFrame')) { e.preventDefault(); this.copyFromPreviousFrame(); return; }
      if (this.matchesHotkey(e, 'deleteCurrentFrame')) { e.preventDefault(); this.deleteCurrentFrame(); return; }
      if (this.matchesHotkey(e, 'prevImage')) { e.preventDefault(); this.prevImage(); return; }
      if (this.matchesHotkey(e, 'nextImage')) { e.preventDefault(); this.nextImage(); return; }
      if (this.matchesHotkey(e, 'redo')) { e.preventDefault(); this.stepHistory(true); return; }
      if (this.matchesHotkey(e, 'undo')) { e.preventDefault(); this.stepHistory(); return; }

      if (this.matchesHotkey(e, 'copyShape')) {
        e.preventDefault();
        this.clipboardShape = this.engine.copySelectedShape();
        if (this.clipboardShape) this.showToast('Объект скопирован в буфер.', 'info');
        return;
      }

      if (this.matchesHotkey(e, 'pasteShape')) {
        e.preventDefault();
        if (this.clipboardShape && this.engine.image && !this.editingLocked) {
          this.engine.pasteShape(this.clipboardShape);
          this.showToast('Объект вставлен на кадр.', 'info');
        }
        return;
      }

      if (this.matchesHotkey(e, 'deleteShape')) {
        e.preventDefault();
        if (this.engine.image && !this.editingLocked) this.engine.deleteSelectedShape();
        return;
      }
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
    if (this.engine.isEditing) {
      this.showToast('Завершите фигуру или нажмите Esc перед сменой инструмента.', 'info');
      return;
    }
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
        if (!this.project.images.length && !this.project.videos.length && !document.querySelector('dialog[open]')) {
          this.openGuideModal();
        }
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
    const showVideo = () => {
      if (this.project.currentVideoMeta) this._showVideoExtractModal(this.project.currentVideoMeta);
    };
    this.resumeVideoButton.addEventListener('click', showVideo);
    this.videoSourceSelect.addEventListener('change', () => this.selectVideo(this.videoSourceSelect.value));
    this.mediaImport = new MediaImport({
      submit: (items, report) => this.importMedia(items, report),
      extract: showVideo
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
        if (target?.id === 'paneExport') this.projectExport.refresh();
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

    document.getElementById('btnResetProject').addEventListener('click', () => this.resetProject());
    document.getElementById('btnDropzoneDemoVideo').addEventListener('click', () => this.loadDemoVideo());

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
      const idx = this.includedIndices[Number(e.target.value)];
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
    const purge = document.getElementById('purgeDialog');
    purge.addEventListener('close', () => {
      if (purge.returnValue !== 'confirm') return;
      const frames = this.purgePreview.map(id => this.project.framesById.get(id)?.frame)
        .filter(frame => this._isEmptyFrame(frame));
      this._setExcluded(frames, true);
    });
    const deleteClass = document.getElementById('deleteClassDialog');
    deleteClass.addEventListener('close', () => {
      if (deleteClass.returnValue === 'confirm') {
        this._confirmClassRemoval(this.classToDelete, document.getElementById('classReplacement').value);
      }
    });
    document.getElementById('btnDeleteCurrentFrame').addEventListener('click', () => this.deleteCurrentFrame());

    // Operator Notes Auto-Save
    this.notesInput.addEventListener('input', (e) => {
      if (this.displayedFrame?.id === this.project.selectedFrameId && !this.notesInput.disabled) {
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

    // Navigation and Action buttons
    document.getElementById('btnPrevImage').addEventListener('click', () => this.prevImage());
    document.getElementById('btnNextImage').addEventListener('click', () => this.nextImage());
    document.getElementById('btnCopyPrevFrame').addEventListener('click', () => this.copyFromPreviousFrame());
    this.undoButton.addEventListener('click', () => this.stepHistory());
    this.redoButton.addEventListener('click', () => this.stepHistory(true));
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
