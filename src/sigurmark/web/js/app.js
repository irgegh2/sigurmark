import { Task, setupTasks, leaveTask } from './tasks.js';
import { Inspector } from './inspector.js';
import { setupDialogs, ExtractionDialog, confirmAction } from './dialogs.js';
import { setupToolRail } from './tool-rail.js';
import { initLanguage, t } from './i18n.js';
import { Settings } from './settings.js';
import { setupPanels } from './panel-sizing.js';
import { sigurmarkApi } from './api.js';
import { CanvasEngine } from './canvas.js';
import { getBounds } from './exporter.js';
import { ProjectPanels } from './panels.js';
import { ProjectPersistence } from './project-persistence.js';
import { ProjectState } from './project-state.js';
import './storage-settings.js';
import './legacy-import.js';
import { MediaImport, mediaKind } from './media-import.js';
import { AutomationReview, isLegacyProposal } from './automation.js';
import { ProjectExport } from './project-export.js';
import { Workspace } from './workspace.js';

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
  toolBbox: { label: 'Прямоугольник', code: 'KeyW', ctrl: false, shift: false, alt: false, altCodes: ['KeyW'], ruChar: 'Ц' },
  toolPolygon: { label: 'Полигон', code: 'KeyP', ctrl: false, shift: false, alt: false, altCodes: ['KeyP'], ruChar: 'З' },
  toolSelect: { label: 'Выбор и редактирование', code: 'KeyV', ctrl: false, shift: false, alt: false, altCodes: ['Escape'], ruChar: 'М' },
  prevImage: { label: 'Предыдущий кадр', code: 'KeyA', ctrl: false, shift: false, alt: false, altCodes: ['ArrowLeft'], ruChar: 'Ф' },
  nextImage: { label: 'Следующий кадр', code: 'KeyD', ctrl: false, shift: false, alt: false, altCodes: ['ArrowRight'], ruChar: 'В' },
  copyPrevFrame: { label: 'Скопировать фигуры с предыдущего кадра', code: 'KeyV', ctrl: true, shift: true, alt: false, altCodes: [], ruChar: 'М' },
  deleteCurrentFrame: { label: 'Исключить текущий кадр', code: 'Delete', ctrl: false, shift: true, alt: false, altCodes: ['Backspace'], ruChar: null },
  undo: { label: 'Отменить действие', code: 'KeyZ', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'Я' },
  redo: { label: 'Повторить действие', code: 'KeyZ', ctrl: true, shift: true, alt: false, altCodes: [], ruChar: 'Я' },
  copyShape: { label: 'Копировать выбранную фигуру', code: 'KeyC', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'С' },
  pasteShape: { label: 'Вставить фигуру из буфера', code: 'KeyV', ctrl: true, shift: false, alt: false, altCodes: [], ruChar: 'М' },
  deleteShape: { label: 'Удалить выбранную фигуру', code: 'Delete', ctrl: false, shift: false, alt: false, altCodes: ['Backspace'], ruChar: null },
  fitScreen: { label: 'Вписать изображение в экран', code: 'KeyF', ctrl: false, shift: false, alt: false, altCodes: [], ruChar: 'А' },
  resetZoom: { label: 'Масштаб 100% (1:1)', code: 'Digit0', ctrl: false, shift: false, alt: false, altCodes: ['Numpad0'], ruChar: null },
  showHelp: { label: 'Горячие клавиши', code: 'KeyH', ctrl: false, shift: false, alt: false, altCodes: ['Slash'], ruChar: 'Р' }
};

class SodoApp {
  constructor(preferences) {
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
    this.fileListDirty = true;
    this.clipboardShape = null;

    // Video State
    this.isPlaying = false;
    this.playbackTimer = null;

    // Hotkey Management State
    this.hotkeys = this._loadHotkeys(preferences?.hotkeys);
    this.recordingAction = null;

    // Threat and Weapon Classes Palette
    // DOM Elements
    this.canvasElem = document.getElementById('annotationCanvas');
    this.hotkeysModal = document.getElementById('hotkeysModal');
    this.extraction = new ExtractionDialog(count => this.extractVideoFrames(count));
    this.guideModal = document.getElementById('guideModal');
    this.timelineSlider = document.getElementById('timelineSlider');
    this.notesInput = document.getElementById('dossierNotesInput');
    this.notesInput.disabled = true;
    this.retrySaveButton = document.getElementById('retryProjectSave');
    this.resumeVideoButton = document.getElementById('resumeVideoExtraction');
    this.videoSourceSelect = document.getElementById('videoSourceSelect');
    this.downloadDraftButton = document.getElementById('downloadProjectDraft');
    this.undoButton = document.getElementById('btnUndo');
    this.redoButton = document.getElementById('btnRedo');
    this.frameLoading = document.getElementById('frameLoading');
    this.conflictingDrafts = [];
    this.workspace = new Workspace({
      open: () => this.openEditor(),
      goHome: () => this.goHome(),
      openFrame: id => this._loadImageAtIndex(this.project.framesById.get(id)?.index),
      prepare: async () => {
        if (this.editingLocked || !await this.persistence.flush()) {
          throw new Error(t('Сначала завершите и сохраните текущие правки.'));
        }
      }
    });
    this.persistence = new ProjectPersistence(() => this.project.snapshot(), (message, failed = false) => {
      this.retrySaveButton.hidden = !failed;
      document.getElementById('copyUnsaved').hidden = !failed;
      this.workspace.setStatus(message, failed);
    }, drafts => this._setConflictingDrafts(drafts));

    // Initialize Canvas Engine
    this.engine = new CanvasEngine(this.canvasElem, {
      onShapeSelected: (shapeId) => this._onShapeSelected(shapeId),
      onShapeModified: (shapes) => this._onShapeModified(shapes),
      onZoomChange: (zoom) => this._onZoomChange(zoom),
    });

    this.engine.setClasses(this.project.classes, this.project.activeClassId);
    this.engine.setActiveTool('select');
    this.engine.crosshairEnabled = false;
    this.automationReview = new AutomationReview({
      selectedFrame: () => this.displayedFrame,
      preview: proposal => this.panels.createCanvasCrop(getBounds(proposal), this.engine.image),
      canEdit: () => !this.editingLocked,
      canSubmit: () => !this.resetting && !this.importingMedia && !this.extracting,
      draw: (proposals, selected) => this.engine.setProposals(proposals, selected),
      save: (frame, automation) => {
        frame.automation = automation;
        this._refreshFrameRow(frame);
        this.saveState({ frameId: frame.id, fields: { automation } });
      },
      confirm: (frame, proposals, state, legacy) => this.confirmProposals(frame, proposals, state, legacy)
    });

    this.projectExport = new ProjectExport({
      frames: () => this.project.images.filter(frame => !frame.excluded),
      selectedFrame: () => this.displayedFrame,
      prepare: async () => {
        if (this.editingLocked || !await this.persistence.flush()) {
          throw new Error(t('Сначала завершите и сохраните текущие правки.'));
        }
        return this.persistence.revision;
      }
    });

    // Setup UI & Events
    setupDialogs();
    setupTasks();
    setupPanels(this.engine);
    setupToolRail();
    this.settings = new Settings(this, preferences);
    new ResizeObserver(() => {
      this.workspace.layoutThumbnails();
    }).observe(this.workspace.timeline);
    this.inspector = new Inspector(this);
    this._bindHotkeys();
    this._bindUIEvents();
    this._renderClasses();
    this._updateHistoryButtons();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    this._checkServerAndLoadState();
  }

  // --- Hotkeys & Keybinding Logic ---

  refreshLanguage() {
    this.workspace.refreshLabels();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    this._updateVideoSources();
    this._renderFileList();
    this._renderObjectsList();
    this._renderClasses();
    this._renderDossier();
    if (!this.displayedFrame) this._clearDossier();
    this._updateCanvasState();
    this.workspace.updateProject(this.project, this.includedIndices);
    this._updateTimelineInfo();
    this.projectExport.refresh();
  }

  _loadHotkeys(saved) {
    if (!saved) {
      try { saved = JSON.parse(localStorage.getItem('sodo_custom_hotkeys')); } catch { /* Optional legacy data */ }
    }
    const keys = structuredClone(DEFAULT_HOTKEYS);
    for (const [action, def] of Object.entries(keys)) {
      const binding = saved?.[action];
      if (!binding || typeof binding.code !== 'string' || !/^[a-zA-Z0-9]{1,32}$/.test(binding.code)) continue;
      const { code, ctrl, alt, shift } = binding;
      if ([ctrl, alt, shift].some(value => typeof value !== 'boolean')) continue;
      if (code === def.code && ctrl === def.ctrl && alt === def.alt && shift === def.shift) continue;
      keys[action] = { ...def, code, ctrl, alt, shift, altCodes: [], ruChar: CODE_TO_RU[code] };
    }
    return keys;
  }

  customHotkeys() {
    const changed = {};
    for (const [action, { code, ctrl, alt, shift }] of Object.entries(this.hotkeys)) {
      const def = DEFAULT_HOTKEYS[action];
      if (code !== def.code || ctrl !== def.ctrl || alt !== def.alt || shift !== def.shift) {
        changed[action] = { code, ctrl, alt, shift };
      }
    }
    return changed;
  }

  resetHotkeys() {
    this.hotkeys = structuredClone(DEFAULT_HOTKEYS);
    this.settings.save();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    document.getElementById('shortcutMessage').textContent = t('Стандартные сочетания восстановлены.');
  }

  formatHotkeyDisplay(def) {
    const mac = /Mac/.test(navigator.platform);
    const modifiers = [def.ctrl && (mac ? '⌘' : 'Ctrl'), def.alt && (mac ? '⌥' : 'Alt'),
      def.shift && (mac ? '⇧' : 'Shift')].filter(Boolean);
    const names = { Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowDown: '↓', ArrowUp: '↑',
      Space: t('Пробел'), Comma: ',', Slash: '/', Backspace: '⌫', Numpad0: '0' };
    return [...new Set([def.code, ...def.altCodes].map(code => {
      const name = names[code] || code.replace(/^(Key|Digit|Numpad)/, '');
      const ru = CODE_TO_RU[code];
      const layout = this.settings.values.keyLayout;
      const symbol = !ru || layout === 'en' ? name : layout === 'ru' ? ru
        : modifiers.length ? name : name + ' / ' + ru;
      return [...modifiers, symbol].join(mac ? ' ' : ' + ');
    }))].join('   ·   ');
  }

  _renderHotkeysTable() {
    const tbody = document.getElementById('hotkeyTableBody');
    const query = document.getElementById('shortcutSearch').value.toLowerCase().trim();
    const group = document.getElementById('shortcutGroup').value;
    const groups = {
      'Инструменты': ['toolBbox', 'toolPolygon', 'toolSelect'],
      'Навигация': ['prevImage', 'nextImage', 'playback', 'fitScreen', 'resetZoom'],
      'Редактирование': ['undo', 'redo', 'copyPrevFrame', 'copyShape', 'pasteShape', 'deleteShape', 'deleteCurrentFrame'],
      'Проект': ['save', 'settings', 'showHelp']
    };
    const fixed = {
      playback: { label: 'Воспроизвести или поставить на паузу', code: 'Space', altCodes: [] },
      settings: { label: 'Настройки', code: 'Comma', ctrl: true, altCodes: [] },
      save: { label: 'Сохранить проект', code: 'KeyS', ctrl: true, altCodes: [] }
    };
    tbody.replaceChildren();
    for (const key of groups[group] || Object.values(groups).flat()) {
      const def = fixed[key] || this.hotkeys[key];
      const label = t((fixed[key] || DEFAULT_HOTKEYS[key]).label);
      const display = this.formatHotkeyDisplay(def);
      if (!(label + ' ' + display).toLowerCase().includes(query)) continue;
      const row = tbody.insertRow();
      row.insertCell().textContent = label;
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.action = key;
      button.disabled = Boolean(fixed[key]);
      button.className = 'shortcut-key';
      button.title = button.disabled ? t('Стандартная команда') : t('Изменить сочетание');
      button.textContent = this.recordingAction === key ? t('Нажмите клавиши…') : display;
      button.setAttribute('aria-label', label + ' — ' + button.textContent);
      button.onclick = () => {
        this.recordingAction = key;
        document.getElementById('shortcutMessage').textContent = t('Введите сочетание или нажмите Esc для отмены.');
        this._renderHotkeysTable();
      };
      row.insertCell().append(button);
    }
    if (!tbody.rows.length) tbody.insertRow().insertCell().textContent = t('Команда не найдена');
  }

  _finishRecordingHotkey(e) {
    if (!this.recordingAction) return;
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;

    e.preventDefault();
    e.stopPropagation();

    const actionKey = this.recordingAction;
    const code = e.code;
    const status = document.getElementById('shortcutMessage');
    if (code === 'Escape') {
      this.recordingAction = null;
      status.textContent = '';
      this._renderHotkeysTable();
      return;
    }
    const conflict = Object.keys(this.hotkeys).find(key => key !== actionKey && this.matchesHotkey(e, key));
    if (conflict || code === 'Space' || !code || code === 'Tab' ||
        ((e.ctrlKey || e.metaKey) && ['KeyS', 'Comma'].includes(code)) || /^(Digit|Numpad)[1-9]$/.test(code)) {
      status.textContent = conflict ? t('Сочетание занято командой «') + t(DEFAULT_HOTKEYS[conflict].label) + t('». Выберите другое.')
        : t('Эта клавиша зарезервирована. Выберите другое сочетание.');
      return;
    }
    status.textContent = '';
    const shortcuts = this.customHotkeys();
    shortcuts[actionKey] = { code, ctrl: Boolean(e.ctrlKey || e.metaKey), shift: e.shiftKey, alt: e.altKey };
    this.hotkeys = this._loadHotkeys(shortcuts);
    const updatedDisplay = this.formatHotkeyDisplay(this.hotkeys[actionKey]);
    this.recordingAction = null;
    this.settings.save();
    this._renderHotkeysTable();
    this._updateToolbarBadges();
    document.getElementById('shortcutMessage').textContent = t(DEFAULT_HOTKEYS[actionKey].label) + ' — ' + updatedDisplay;
  }

  _updateToolbarBadges() {
    const setBadge = (elemId, actionKey) => {
      const el = document.getElementById(elemId);
      if (el && this.hotkeys[actionKey]) {
        const def = this.hotkeys[actionKey];
        const binding = this.formatHotkeyDisplay(def);
        const symbol = this.settings.values.keyLayout === 'ru' && CODE_TO_RU[def.code] || def.code.replace(/^(Key|Digit)/, '');
        el.textContent = def.ctrl || def.alt || def.shift ? binding : symbol;
        const button = el.parentElement;
        button.dataset.shortcut = binding;
        button.setAttribute('aria-label', t(DEFAULT_HOTKEYS[actionKey].label));
        if (this.workspace.expanded) button.removeAttribute('title');
        else button.title = button.getAttribute('aria-label') + ' · ' + binding;
      }
    };
    setBadge('toolBadgeBbox', 'toolBbox');
    setBadge('toolBadgePolygon', 'toolPolygon');
    setBadge('toolBadgeSelect', 'toolSelect');
    if (!this.engine.shapes.length) this._renderObjectsList();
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
      throw new Error(t('Дождитесь открытия проекта или завершите текущую операцию или фигуру.'));
    }
    this.importingMedia = true;
    if (this.isPlaying) this.togglePlayback();
    this.canvasElem.inert = true;
    this.notesInput.disabled = true;
    try {
      if (!(await this.persistence.flush())) {
        throw new Error(t('Перед импортом нужно сохранить текущие правки.'));
      }
      return await operation();
    } finally {
      this.importingMedia = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
      this._updateVideoSources();
      this.workspace.updateProject(this.project, this.includedIndices);
      this.workspace.remember();
    }
  }

  _addVideo(video) {
    this.project.videos.push(video);
    this.project.currentVideoMeta = video;
  }

  async importMedia(items, report, task) {
    return this._withMediaChange(async () => {
      const currentFrame = this.project.images[this.project.currentImageIndex]?.id;
      const addedFrames = [];
      let videoAdded = false;
      let reload = false;
      for (const [index, item] of items.entries()) {
        if (task?.stopping) break;
        const { file, name } = item;
        let error = item.error;
        const kind = file && mediaKind(file);
        if (!error && !kind) error = t('Формат файла не поддерживается.');
        if (!error && file.size === 0) error = t('Файл пустой.');
        if (!error && reload) error = t('Проект изменился или связь прервалась. Повторите импорт этого файла.');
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
            error = failure.message || t('Не удалось подтвердить импорт файла.');
            reload = !failure.status || failure.status === 409;
          }
        }
        report({ name, error }, index);
      }
      if (addedFrames.length) {
        this.workspace.setEditor(true);
        this.engine.resizeCanvas();
        await this._setProjectFrames([...this.project.images, ...addedFrames], currentFrame);
      }
      if (reload) {
        const data = await sigurmarkApi.request('/api/project');
        this.persistence.adopt(data.revision);
        await this._restoreProject(data.project);
      }
      if (videoAdded && !addedFrames.length && !this.workspace.inEditor) this.openEditor();
      if (videoAdded || addedFrames.length) this.workspace.setStatus(t('Материалы сохранены'), false);
      return { videoAdded };
    });
  }

  async loadDemoVideo() {
    try {
      const video = await this._withMediaChange(async () => {
        const data = await sigurmarkApi.request('/api/video/demo_load?scene=terminal', {
          headers: { 'X-Project-Revision': this.persistence.revision ?? '' }
        });
        this.persistence.adopt(data.revision);
        this._addVideo(data.video);
        this.workspace.setStatus(t('Демо-видео сохранено'), false);
        return data.video;
      });
      await this.openEditor();
      this._showVideoExtractModal(video);
    } catch (error) {
      this.showToast(error.message || t('Не удалось загрузить демо-видео.'), 'error');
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
    if (this.editingLocked) return;
    if (this.isPlaying) this.togglePlayback();
    this.extraction.open(meta);
  }

  async extractVideoFrames(count, resumeAfter = null) {
    const sourceId = this.project.currentVideoMeta?.source_id;
    if (!sourceId || !this.persistence.enabled || this.editingLocked) return;
    if (this.isPlaying) this.togglePlayback();
    this.extraction.dialog.close();
    const name = this.project.currentVideoMeta.original_filename;
    const job = new Task('Извлекаем кадры', name, t('До окончания извлечения редактирование приостановлено.'), async () => {
      const result = await sigurmarkApi.post('/api/video/cancel', { job: job.id });
      if (!result.cancelled && job.active) throw new Error(t('Остановка пока недоступна.'));
    });
    job.show();
    try {
      if (!await job.acquire()) return;
      if (this.editingLocked || sourceId !== this.project.currentVideoMeta?.source_id) throw new Error(t('Выберите видео заново.'));
      this.extractionOwner = job;
      this.extracting = true;
      this.canvasElem.inert = true;
      this.notesInput.disabled = true;
      if (!(await this.persistence.flush())) throw new Error(t('Сначала сохраните правки проекта.'));
      job.poll('/api/video/progress');
      const data = await sigurmarkApi.post('/api/video/extract', {
        job: job.id, resume_after: resumeAfter, count, source_id: sourceId, revision: this.persistence.revision
      });
      if (data.total_extracted) {
        this.persistence.adopt(data.revision);
        await this._setProjectFrames(data.frames, data.activeFrameId);
        this.workspace.remember();
        this.workspace.setStatus(t('Кадры сохранены'), false);
      }
      const result = t('Извлечено кадров: {0}.', data.total_extracted);
      const actions = [];
      const next = data.last_frame || resumeAfter;
      if (data.cancelled) actions.push(['Продолжить', () => {
        if (sourceId !== this.project.currentVideoMeta?.source_id || this.editingLocked) throw new Error(t('Выберите видео заново.'));
        leaveTask();
        this.extractVideoFrames(count, next);
      }, true]);
      if (data.total_extracted) {
        const first = data.activeFrameId;
        actions.push(['Открыть первый кадр', () => {
          const entry = this.project.framesById.get(first);
          if (!entry || entry.frame.excluded) throw new Error(t('Кадр больше не входит в проект.'));
          leaveTask();
          document.getElementById('tabFiles').click();
          this._loadImageAtIndex(entry.index);
        }, !data.cancelled]);
      }
      job.finish(data.cancelled ? 'Отменено' : 'Готово', data.cancelled ? 'Извлечение остановлено' : 'Кадры готовы',
        name, result, actions);
    } catch (error) {
      job.finish('Ошибка', 'Не удалось извлечь кадры', name, error.message || t('Ошибка при извлечении кадров.'), [
        ['Выбрать другое видео', () => { leaveTask(); this.mediaImport.open(); }],
        ['Повторить', () => { leaveTask(); this._showVideoExtractModal(this.project.currentVideoMeta); }, true]
      ]);
    } finally {
      if (this.extractionOwner === job) {
        this.extractionOwner = null;
        this.extracting = false;
        this.canvasElem.inert = false;
        this.notesInput.disabled = !this.displayedFrame;
      }
    }
  }

  _updateVideoSources() {
    const videos = this.project.videos;
    const current = this.project.currentVideoMeta;
    this.resumeVideoButton.hidden = !current;
    const label = video => {
      const name = video.original_filename || video.display_path || t('Видео');
      if (videos.length < 2) return name;
      const index = videos.findIndex(item => item.source_id === video.source_id);
      return String(index + 1).padStart(2, '0') + ' · ' + name;
    };
    document.getElementById('sourceName').textContent = current ? label(current) : t('Изображения');
    const options = document.getElementById('sourceOptions');
    options.replaceChildren();
    for (const video of videos) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label(video);
      button.title = video.display_path || label(video);
      button.setAttribute('aria-current', String(video.source_id === current?.source_id));
      button.onclick = async () => {
        this.videoSourceSelect.open = false;
        if (current?.source_id !== video.source_id) await this.selectVideo(video.source_id);
        if (this.project.currentVideoMeta?.source_id !== video.source_id) return;
        const index = this.includedIndices.find(i => this.project.images[i].source_id === video.source_id);
        if (index !== undefined) this._loadImageAtIndex(index);
        else this._showVideoExtractModal(video);
      };
      options.append(button);
    }
    const images = this.includedIndices.filter(i => this.project.images[i].source_kind === 'image');
    if (images.length) {
      const button = document.createElement('button');
      button.textContent = t('Изображения · ') + images.length;
      button.onclick = () => { this.videoSourceSelect.open = false; this._loadImageAtIndex(images[0]); };
      options.append(button);
    }
  }

  async openEditor() {
    const opening = document.getElementById('openingProject');
    const timer = setTimeout(() => {
      if (!this.workspace.inEditor || document.querySelector('dialog[open]')) return;
      document.getElementById('openingName').textContent = this.workspace.editorTitle.textContent;
      opening.showModal();
    }, 140);
    try {
      await this._openEditor();
    } finally {
      clearTimeout(timer);
      if (opening.open) opening.close();
    }
  }

  async _openEditor() {
    this.workspace.setEditor(true);
    this.engine.resizeCanvas();
    if (this.engine.image) this.engine.fitToScreen();
    this._updateTimelineInfo();
    if (this.fileListDirty) this._renderFileList();
    if (!this.displayedFrame && this.frameLoading.hidden) {
      await this._loadImageAtIndex(this.project.currentImageIndex >= 0
        ? this.project.currentImageIndex : this.includedIndices[0], { persist: false });
    }
    this._updateCanvasState();
  }

  async goHome() {
    if (this.editingLocked) {
      this.showToast(t('Сначала завершите текущую операцию или фигуру.'), 'info');
      return;
    }
    if (this.isPlaying) this.togglePlayback();
    if (!(await this.persistence.flush())) return;
    this.workspace.updateProject(this.project, this.includedIndices);
    this.workspace.remember();
    this.workspace.setEditor(false);
    this._discardPreload();
    document.getElementById('btnOpenProject').focus();
  }

  async _setProjectFrames(frames, activeFrameId, { deferFrame = false } = {}) {
    this.project.replaceFrames(frames);
    this._updateTimelineRange();
    this._resetFrameView();
    this._updateVideoSources();
    this._renderFileList();
    const selected = this.project.images.findIndex(frame => frame.id === activeFrameId && !frame.excluded);
    const index = selected >= 0 ? selected : this.includedIndices[0];
    if (deferFrame && index !== undefined) {
      this.project.currentImageIndex = index;
      this.project.selectedFrameId = this.project.images[index].id;
    } else {
      await this._loadImageAtIndex(index, { persist: false });
    }
    this.workspace.updateProject(this.project, this.includedIndices);
    this._updateCanvasState();
  }

  _updateCanvasState() {
    if (!this.frameLoading.hidden || this.displayedFrame && this.engine.image) {
      this.workspace.frameState('ready');
    } else if (this.displayedFrame) {
      document.getElementById('skipImage').disabled = this.includedIndices.length < 2;
      this.workspace.frameState('missing', t('Изображение кадра недоступно'), t('Разметка и заметки сохранены в проекте.'));
    } else if (this.project.images.length && !this.includedIndices.length) {
      this.workspace.frameState('excluded', t('Все кадры исключены'), t('Их можно вернуть во вкладке «Кадры».'));
    } else if (this.project.currentVideoMeta && !this.includedIndices.length) {
      this.workspace.frameState('video', t('В проекте ещё нет кадров'), t('Извлеките кадры из видео, чтобы начать разметку.'));
    } else if (!this.includedIndices.length) {
      this.workspace.frameState('empty', t('В проекте нет материалов'), t('Добавьте видео, изображения или папку с кадрами.'));
    } else {
      this.workspace.frameState('ready');
    }
  }

  _resetFrameView() {
    this._loadSeq++;
    this._discardPreload();
    this.cancelImageLoad?.();
    this.engine.cancelGesture();
    this._setPendingFrame(false);
    this.project.currentImageIndex = -1;
    this.project.selectedFrameId = null;
    this.displayedFrame = null;
    this.engine.setImage(null);
    this.notesInput.value = '';
    this.notesInput.disabled = true;
    this.frameLoading.hidden = true;
    this.automationReview.refresh();
    this._clearDossier();
    this._renderObjectsList();
    this._highlightActiveFile();
    this._updateTimelineInfo();
    this._updateHUD();
  }

  // --- Image Navigation & Timeline Scrubbing ---

  get editingLocked() {
    return this.pendingFrame || this.mediaLocked;
  }

  get mediaLocked() {
    return this.importingMedia || this.extracting || this.resetting || this.engine.isEditing;
  }

  _setPendingFrame(active) {
    this.pendingFrame = active;
    this.canvasElem.inert = active || this.mediaLocked;
    for (const id of ['paneObjects', 'paneDossier', 'paneExport']) document.getElementById(id).inert = active;
    this.frameLoading.hidden = !active;
    this.frameLoading.classList.toggle('over-frame', active && Boolean(this.engine.image));
  }

  _updateTimelineRange() {
    this.includedIndices = this.project.images.flatMap((frame, index) => frame.excluded ? [] : [index]);
    this.timelineSlider.max = Math.max(0, this.includedIndices.length - 1);
    this.timelineSlider.disabled = this.includedIndices.length < 2;
  }

  _discardPreload() {
    this.preload?.image.removeAttribute('src');
    this.preload = null;
  }

  _preloadNeighbor(index, direction) {
    // Limit speculative memory and I/O to one small, adjacent frame.
    this._discardPreload();
    if (!this.settings.values.preload) return;
    const frame = this.project.images[index + direction];
    if (!frame?.url || frame.excluded || frame.missing_media || !frame.width || !frame.height ||
        frame.width * frame.height > 2_100_000 || document.hidden) return;
    const image = new Image();
    image.fetchPriority = 'low';
    this.preload = { frame, image };
    image.src = frame.url;
    image.decode?.().catch(() => {});
  }

  async _loadImageAtIndex(index, { persist = true } = {}) {
    const frame = this.project.images[index];
    if (!frame || frame.excluded) return;
    if (persist && this.mediaLocked) {
      this._updateTimelineInfo();
      if (this.engine.isEditing) this.showToast(t('Завершите фигуру или нажмите Esc перед сменой кадра.'), 'info');
      return;
    }
    const identity = frame.id;
    if (this.project.selectedFrameId === identity && (this.engine.image && this.displayedFrame || !this.frameLoading.hidden)) return;

    const direction = index < this.project.currentImageIndex ? -1 : 1;
    const sequence = ++this._loadSeq;
    this.project.currentImageIndex = index;
    this.project.selectedFrameId = identity;
    // Keep the outgoing image and inspector intact, but block edits until the new pair is ready.
    this._setPendingFrame(true);
    this._updateCanvasState();
    this._highlightActiveFile();
    this._updateTimelineInfo();

    this.cancelImageLoad?.();
    const warm = this.preload?.frame === frame;
    const image = warm ? this.preload.image : new Image();
    image.fetchPriority = 'high';
    if (warm) this.preload = null;
    else this._discardPreload();
    const loaded = warm && image.complete && image.naturalWidth ? image : await new Promise(resolve => {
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
      if (!warm || image.complete) image.src = frame.url;
    });
    if (sequence !== this._loadSeq || identity !== this.project.selectedFrameId) return;

    this.displayedFrame = frame;
    this._setPendingFrame(false);
    frame.missing_media = !loaded;
    if (loaded) {
      frame.width = loaded.naturalWidth;
      frame.height = loaded.naturalHeight;
    }
    this.engine.setImage(loaded, frame.shapes.filter(shape => !isLegacyProposal(shape)));
    this._updateCanvasState();
    this.notesInput.disabled = Boolean(this.importingMedia || this.extracting || this.resetting);
    this._renderObjectsList();
    this._renderDossier();
    this._updateHUD();
    if (document.getElementById('paneExport').classList.contains('active')) this.projectExport.refresh();
    if (!loaded) this.showToast(t('Файл кадра {0} недоступен. Разметка и заметки сохранены.', frame.name), 'warning');
    if (persist) this.saveState({ activeFrameId: identity });
    if (loaded) this._preloadNeighbor(index, direction);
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
    btn.setAttribute('aria-label', this.isPlaying ? t('Пауза') : t('Воспроизвести'));
    if (this.isPlaying) {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect></svg>`;
      this.playbackTimer = setInterval(() => {
        const position = this.includedIndices.indexOf(this.project.currentImageIndex);
        if (this.engine.isEditing || (!this.settings.values.loop && position === this.includedIndices.length - 1)) {
          this.togglePlayback();
          return;
        }
        if (this.displayedFrame && !this.pendingFrame) this._loadImageAtIndex(this.includedIndices[(position + 1) % this.includedIndices.length]);
      }, 1000 / this.settings.values.fps);
    } else {
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>`;
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
  }

  _updateTimelineInfo() {
    const index = this.project.currentImageIndex;
    const position = this.includedIndices.indexOf(index);
    const navigation = this.filterMode === 'excluded' ? this.includedIndices : this.getFilteredIndices();
    const navPosition = navigation.indexOf(index);
    this.workspace.renderTimeline(this.project.images, this.includedIndices, position,
      this.project.images[index], navPosition > 0 || navPosition === -1 && navigation.length > 0,
      navPosition < navigation.length - 1);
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
    if (this.undoStack.length > this.settings.values.history) this.undoStack.shift();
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
      if (this.clipboardShape) {
        const cls = this.project.classes.find(c => c.id === this.clipboardShape.classId);
        this.clipboardShape = cls ? this._applyClass(this.clipboardShape,cls) : null;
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
      if (!activeFrameId) {
        this._resetFrameView();
        this._updateCanvasState();
      }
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
      this.showToast(t('Нет разметки на предыдущих кадрах для копирования.'), 'info');
      return;
    }
    const shapes = [...frame.shapes.filter(isLegacyProposal),
      ...source.shapes.filter(shape => !isLegacyProposal(shape)).map(shape => ({ ...shape, id: 'shape_' + crypto.randomUUID() }))];
    this._recordEdit([{ frame, fields: this._shapeFields(shapes) }]);
    this.showToast(t('Разметка скопирована с кадра «{0}».', source.name), 'success');
  }

  _setExcluded(frames, excluded) {
    if (this.editingLocked || !frames.length) return;
    if (this.isPlaying) this.togglePlayback();
    this._recordEdit(frames.map(frame => ({ frame, fields: { excluded } })));
    this.showToast(excluded ? t('Кадров исключено: {0}.', frames.length) : t('Кадров возвращено: {0}.', frames.length), 'info');
  }

  async deleteCurrentFrame() {
    const frame = this.displayedFrame;
    if (!frame || this.editingLocked) return;
    if (this.isPlaying) this.togglePlayback();
    if (this.settings.values.confirmExclude && !await confirmAction(t('Исключить кадр?'),
      t('Кадр исчезнет из ленты и экспорта. Вернуть его можно во вкладке «Кадры».'), t('Исключить'))) return;
    if (frame === this.displayedFrame) this._setExcluded([frame], true);
  }

  _isEmptyFrame(frame) {
    return frame && !frame.excluded && !frame.shapes.length && !frame.user_notes.trim()
      && !frame.automation?.proposals?.length && frame.automation?.status !== 'reviewed';
  }

  purgeEmptyFrames() {
    if (this.editingLocked) return;
    const frames = this.project.images.filter(frame => this._isEmptyFrame(frame));
    if (!frames.length) {
      this.showToast(t('Нет кадров без фигур и заметок.'), 'info');
      return;
    }
    if (this.isPlaying) this.togglePlayback();
    const preview = document.createDocumentFragment();
    for (const frame of frames) {
      const item = document.createElement('li');
      item.textContent = frame.timecode ? frame.name + ' · ' + frame.timecode : frame.display_path || frame.name;
      preview.appendChild(item);
    }
    document.getElementById('purgeFrameList').replaceChildren(preview);
    document.getElementById('purgeDescription').textContent =
      t('Кадров к исключению: {0} из {1}. Разметка, заметки и результаты проверки останутся.', frames.length, this.includedIndices.length);
    this.purgePreview = frames.map(frame => frame.id);
    const dialog = document.getElementById('purgeDialog');
    dialog.returnValue = '';
    dialog.showModal();
  }

  // --- AI Weapon & Threat Detection Integration ---

  chooseFrames(mode) {
    if (this.editingLocked) return;
    if (this.isPlaying) this.togglePlayback();
    const dialog = document.getElementById('scope');
    const select = document.getElementById('scopeMode');
    const skip = document.getElementById('skipReviewed');
    const list = document.getElementById('scopeList');
    const run = document.getElementById('scopeRun');
    select.value = mode;
    const chosen = new Set([this.displayedFrame?.id]);
    const frames = this.project.images.filter(f => !f.excluded && !f.missing_media);
    const selected = () => frames.filter(f => (!skip.checked || f.automation?.status !== 'reviewed')
      && (select.value === 'all' || (select.value === 'current' ? f === this.displayedFrame : chosen.has(f.id))));
    const refresh = () => {
      const count = selected().length;
      const { capabilities, pending } = this.automationReview;
      list.hidden = select.value !== 'selected';
      run.disabled = !count || !capabilities?.available || !!pending.size;
      document.getElementById('scopeInfo').textContent = [t('Выбрано кадров: {0}', count),
        !capabilities?.available ? t(capabilities?.message || 'Модель ещё проверяется.') :
          pending.size ? t('Авторазметка уже выполняется.') : ''].filter(Boolean).join(' · ');
    };
    list.replaceChildren();
    select.onchange = () => {
      if (select.value === 'selected' && !list.children.length) {
        const fragment = document.createDocumentFragment();
        for (const f of frames) {
          const label = document.createElement('label');
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = chosen.has(f.id);
          input.onchange = () => {
            if (input.checked) chosen.add(f.id);
            else chosen.delete(f.id);
            refresh();
          };
          label.append(input, (f.sequence_idx || '') + ' · ' + (f.display_path || f.name));
          fragment.append(label);
        }
        list.append(fragment);
      }
      refresh();
    };
    skip.onchange = refresh;
    run.onclick = () => { dialog.close(); this.runAiDetection(selected()); };
    dialog.onclose = () => { list.replaceChildren(); this.automationReview.refreshScope = null; };
    this.automationReview.refreshScope = refresh;
    refresh();
    dialog.showModal();
  }

  async runAiDetection(frames) {
    if (this.editingLocked || !frames.length) return;
    const job = new Task('Авторазметка кадров', t('Выбрано кадров: {0}',frames.length),
      t('Предложения появятся отдельно от уже подтверждённых фигур.'), () => {});
    try {
      if (!await job.acquire()) return;
      const { results, errors, skipped } = await this.automationReview.run(
        frames, frame => this.project.framesById.get(frame.id)?.frame === frame,
        () => this.persistence.flush(), job);
      const summary = t('Авторазметка. Обработано: {0}. Ошибок: {1}. Пропущено: {2}.', results, errors, skipped);
      job.finish(job.stopping ? 'Отменено' : errors || skipped ? 'С предупреждением' : 'Готово',
        'Авторазметка кадров', summary);
      this.showToast(summary, errors || skipped ? 'warning' : 'success');
    } catch (error) {
      job.finish('Ошибка','Авторазметка не запустилась',error.message);
      this.showToast(error.message || t('Ошибка ИИ-разметки.'), 'error');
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

  _clearDossier() {
    this.panels.clearDossier(this.project.images.length && !this.includedIndices.length
      ? t('Все кадры исключены. Их можно вернуть на вкладке «Кадры».') : t('Выберите кадр или добавьте материалы.'));
  }

  _renderDossier() {
    const position = this.includedIndices.indexOf(this.project.currentImageIndex);
    this.panels.renderDossier(this.displayedFrame, this.engine, position);
    this.automationReview.refresh();
  }

  // --- Project Reset / Delete Video ---

  async resetProject() {
    if (this.resetting || this.extracting || this.importingMedia || !this.persistence.enabled) return;
    if (this.isPlaying) this.togglePlayback();
    if (this.editingLocked || !await confirmAction(t('Сбросить проект?'),
      t('Материалы и разметка будут удалены из рабочего проекта «') + this.workspace.editorTitle.textContent +
      t('». Если они нужны, сначала сохраните отдельную копию папки проекта.'), t('Сбросить проект'), true)) return;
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
      this.workspace.setEditor(false);
      this.workspace.setStatus(t('Новый проект'), false);
      this.showToast(t('Проект сброшен. Можно добавить материалы.'), 'info');
    } catch (error) {
      this.showToast(error.message || t('Не удалось сбросить рабочий проект.'), 'error');
    } finally {
      this.resetting = false;
      this.canvasElem.inert = false;
      this.notesInput.disabled = !this.displayedFrame;
    }
  }

  // --- Standard UI Rendering & Lists ---

  getFilteredIndices() {
    if (!this.sourceFilter && this.filterMode === 'all' && this.searchQuery === '') return this.includedIndices;
    const search = this.searchQuery.toLowerCase();
    return this.project.images.flatMap((frame, index) => this._matchesFrameFilter(frame, search) ? [index] : []);
  }

  _matchesFrameFilter(frame, search) {
    if (frame.excluded !== (this.filterMode === 'excluded')) return false;
    if (this.sourceFilter && (frame.source_kind === 'image' ? 'image' : frame.source_id) !== this.sourceFilter) return false;
    if (search && !(frame.display_path || frame.name).toLowerCase().includes(search)
        && !String(this.project.framesById.get(frame.id).index + 1).padStart(3,'0').includes(search)) return false;
    if (this.filterMode === 'review') return !!frame.automation?.proposals?.length;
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
    this._updateTimelineInfo();
  }

  _renderFileList() {
    if (!this.workspace.inEditor || !document.getElementById('tabFiles').classList.contains('active')) {
      this.fileListDirty = true;
      return;
    }
    this.fileListDirty = false;
    const source = document.getElementById('frameSource');
    source.replaceChildren(new Option(t('Все источники'), ''),
      ...this.project.videos.map((v,i) => new Option(`${i+1} · ${v.original_filename}`,v.source_id)),
      ...this.project.images.some(f => f.source_kind === 'image') ? [new Option(t('Изображения'),'image')] : []);
    source.value = this.sourceFilter || '';
    if (!source.value) this.sourceFilter = source.value = '';
    document.getElementById('frameCount').textContent = t('Кадров в проекте · {0}', this.project.images.length);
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
    this.panels.renderObjectsList(this.engine, this.formatHotkeyDisplay(this.hotkeys.toolBbox), id => {
      if (this.editingLocked || !this.displayedFrame) return;
      this.engine.selectedShapeId = id;
      this.engine.deleteSelectedShape();
    });
    this.inspector?.update();
  }

  _renderClasses() {
    document.dispatchEvent(new Event('railchange'));
    const focused = document.activeElement?.classList.contains('class-item');
    this.panels.renderClasses(this.project.classes, this.project.activeClassId,
      id => this.setActiveClass(id), id => this.deleteClass(id), cls => this.inspector.editClass(cls));
    const active = document.querySelector('.class-item.active');
    if (focused) active?.focus({ preventScroll: true });
    if (this.workspace.expanded) active?.scrollIntoView({ block: 'nearest' });
  }

  _refreshFrameRow(frame) {
    if (!document.getElementById('tabFiles').classList.contains('active')) {
      this.fileListDirty = true;
      return;
    }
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
    document.getElementById('deleteClassTitle').textContent = t('Удалить класс «') + cls.name + '»?';
    document.getElementById('deleteClassDescription').textContent = count
      ? t('Связанных объектов с учётом исключённых кадров — ') + count + t('. Выберите замену, чтобы сохранить фигуры.')
      : t('Этот класс не назначен ни одной фигуре.');
    const select = document.getElementById('classReplacement');
    select.replaceChildren(new Option(t('Выберите новый класс'), ''), ...classes.map(item => new Option(item.name, item.id)));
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
    this.inspector?.update();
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

  _onZoomChange(scale) {
    document.getElementById('zoomIndicator').textContent = `${Math.round(scale * 100)}%`;
  }

  _updateHUD() {
    const frame = this.displayedFrame;
    const source = this.project.videos.find(video => video.source_id === frame?.source_id);
    document.getElementById('hudDimensions').textContent = frame?.width && frame?.height
      ? `${frame.width} × ${frame.height}` : '—';
    document.getElementById('statusImageName').textContent = source?.original_filename ||
      frame?.display_path || frame?.name || '';
  }

  // --- Persistence & State ---

  saveState(change) {
    if (!this.resetting) this.persistence.schedule(change);
  }

  async finishProjectBeforeClose() {
    await this.settings.pending;
    if (!this.persistence.hasPending()) return true;
    if (await this.persistence.flush()) return true;
    return confirmAction(t('Закрыть без сохранения?'), t('Последние правки ещё не записались в проект.'), t('Закрыть без сохранения'), true);
  }

  async _checkServerAndLoadState() {
    try {
      const { project, recovered } = await this.persistence.load(draft => new Promise(resolve => {
        const dialog = document.getElementById('draftChoice');
        const { pending, request } = draft.state;
        const ids = new Set([...(pending?.frames || []).map(([id]) => id), ...(request?.data.frames || []).map(f => f.id)]);
        const date = new Date(draft.state.updated);
        const stamp = Number.isFinite(date.getTime()) ? date.toLocaleString(document.documentElement.lang) : '';
        const details = ids.size ? t('Кадров с правками · {0}', ids.size) : t('Доступна более новая версия правок.');
        document.getElementById('draftDetails').textContent = [stamp,details].filter(Boolean).join(' · ');
        document.getElementById('saveDraftFile').onclick = () => this._downloadConflictingDrafts([draft]);
        dialog.returnValue = '';
        dialog.onclose = () => resolve(dialog.returnValue === 'restore');
        document.getElementById('restoreChanges').onclick = () => dialog.close('restore');
        dialog.showModal();
      }));
      if (project) {
        await this._restoreProject(project, { deferFrame: !this.workspace.inEditor });
        this.workspace.remember();
        if (recovered) this.showToast(t('Правки восстановлены'),'success');
        this.workspace.setStatus(recovered ? t('Последние правки восстановлены') : t('Сохранено'), false);
        const url = new URL(window.location.href);
        if (url.searchParams.get('resume') === '1' || (this.settings.values.resume && this.includedIndices.length)) {
          url.searchParams.delete('resume');
          history.replaceState(null, '', url);
          this.openEditor();
        }
        return;
      }
      this.workspace.setStatus(t('Новый проект'), false);
    } catch (error) {
      this.retrySaveButton.hidden = false;
      const message = error.message || t('Не удалось открыть рабочий проект.');
      this.workspace.setStatus(message, true);
      this.showToast(message, 'error');
    }
  }

  async _restoreProject(project, options) {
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
    await this._setProjectFrames(project?.images || [], project?.activeFrameId, options);
  }

  _setConflictingDrafts(drafts) {
    this.conflictingDrafts = drafts;
    this.downloadDraftButton.hidden = drafts.length === 0;
    if (!this.workspace.inEditor) this.workspace.setEditor(false);
    if (drafts.length) this.showToast(t('Черновик можно скачать рядом со статусом сохранения.'), 'warning');
  }

  async _downloadConflictingDrafts(drafts = this.conflictingDrafts) {
    const saveDrafts = window.pywebview?.api?.export_project_drafts;
    if (saveDrafts) {
      try {
        const saved = await saveDrafts(drafts.map(draft => draft.id));
        if (saved) this.showToast(t('Черновик сохранён в файл.'), 'success');
      } catch {
        this.showToast(t('Не удалось сохранить файл черновика.'), 'error');
      }
      return;
    }
    const link = document.createElement('a');
    const blob = new Blob([JSON.stringify(drafts, null, 2)], { type: 'application/json' });
    link.href = URL.createObjectURL(blob);
    link.download = 'sigurmark-drafts.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  // --- Layout-Independent Keyboard Events ---

  _bindHotkeys() {
    window.addEventListener('keydown', (e) => {
      if (this.resetting || this.importingMedia || this.extracting) return;
      if (this.recordingAction && this.hotkeysModal.open) {
        this._finishRecordingHotkey(e);
        return;
      }

      if (document.querySelector('dialog[open]')) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'Comma') {
        e.preventDefault();
        this.settings.open();
        return;
      }
      if (e.key === 'Escape' && !document.getElementById('classCreator').hidden) {
        e.preventDefault();
        document.getElementById('toggleClassCreator').click();
        return;
      }
      if (e.key === 'Escape' && this.workspace.expanded && !this.engine.isEditing && !this.videoSourceSelect.open) {
        e.preventDefault();
        this.workspace.expandCanvas(false);
        return;
      }
      if (this.workspace.inEditor && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyS') {
        e.preventDefault();
        if (!e.repeat) this.saveProject();
        return;
      }
      if (e.target.matches?.('input, textarea, select, [contenteditable]')) return;
      if (this.matchesHotkey(e, 'showHelp')) { e.preventDefault(); this.toggleHotkeysModal(); return; }
      if (!this.workspace.inEditor) return;
      if (this.pendingFrame && !this.matchesHotkey(e, 'prevImage') && !this.matchesHotkey(e, 'nextImage')) return;
      if (e.code === 'Space' && !this.engine.isEditing && !this.engine.pointerInside &&
          !e.target.closest?.('button, summary, a, [role="button"]')) {
        e.preventDefault();
        if (!e.repeat) this.togglePlayback();
        return;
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
        if (this.clipboardShape) this.showToast(t('Объект скопирован в буфер.'), 'info');
        return;
      }

      if (this.matchesHotkey(e, 'pasteShape')) {
        e.preventDefault();
        if (this.clipboardShape && this.engine.image && !this.editingLocked) {
          this.engine.pasteShape(this.clipboardShape);
          this.showToast(t('Объект вставлен на кадр.'), 'info');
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
      this.showToast(t('Завершите фигуру или нажмите Esc перед сменой инструмента.'), 'info');
      return;
    }
    this.engine.setActiveTool(tool);
    document.querySelectorAll('.tool-btn').forEach(btn => {
      const active = btn.dataset.tool === tool;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  async saveProject() {
    if (!this.persistence.enabled || this.editingLocked) {
      this.showToast(t('Завершите текущую операцию или фигуру перед сохранением.'), 'info');
      return;
    }
    if (await this.persistence.flush()) this.showToast(t('Проект сохранён.'), 'success');
  }

  toggleHotkeysModal() {
    if (this.hotkeysModal.open) return this.hotkeysModal.close();
    this._renderHotkeysTable();
    this.hotkeysModal.showModal();
  }

  openGuideModal() {
    this.guideModal.showModal();
  }

  _bindUIEvents() {
    document.getElementById('btnAbout').onclick = () => document.getElementById('about').showModal();
    document.getElementById('openKeys').onclick = () => this.toggleHotkeysModal();
    this.retrySaveButton.addEventListener('click', () => {
      if (this.persistence.enabled) this.persistence.flush();
      else this._checkServerAndLoadState();
    });
    document.getElementById('copyUnsaved').onclick = async () => {
      const snapshot = this.project.snapshot();
      try {
        if (window.pywebview?.api?.save_copy) {
          if (!await window.pywebview.api.save_copy('', snapshot)) return;
        } else {
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob([JSON.stringify(snapshot)], {type:'application/json'}));
          link.download = 'sigurmark-changes.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href),1000);
        }
        this.showToast(t('Черновик сохранён в файл.'),'success');
      } catch {
        this.showToast(t('Не удалось сохранить файл черновика.'),'error');
      }
    };
    this.downloadDraftButton.addEventListener('click', () => this._downloadConflictingDrafts());
    const showVideo = () => {
      if (this.project.currentVideoMeta) this._showVideoExtractModal(this.project.currentVideoMeta);
    };
    this.resumeVideoButton.addEventListener('click', showVideo);
    document.getElementById('sourceImport').onclick = () => {
      this.videoSourceSelect.open = false;
      this.mediaImport.open();
    };
    document.addEventListener('click', event => {
      if (!this.videoSourceSelect.contains(event.target)) this.videoSourceSelect.open = false;
    });
    this.videoSourceSelect.onkeydown = event => {
      if (event.key === 'Escape' && this.videoSourceSelect.open) {
        this.videoSourceSelect.open = false;
        this.videoSourceSelect.querySelector('summary').focus();
        event.stopPropagation();
      }
    };
    document.getElementById('btnSaveProject').onclick = () => this.saveProject();

    const reconnect = document.getElementById('reconnectImage');
    document.getElementById('skipImage').onclick = () => {
      const current = this.project.currentImageIndex;
      if (current === this.includedIndices.at(-1)) this.prevImage();
      else this.nextImage();
    };
    document.getElementById('findImage').onclick = () => {
      reconnect.dataset.frame = this.displayedFrame?.id;
      reconnect.click();
    };
    reconnect.onchange = async () => {
      const file = reconnect.files[0];
      const id = reconnect.dataset.frame;
      reconnect.value = '';
      if (!file || this.displayedFrame?.id !== id) return;
      try {
        await this._withMediaChange(async () => {
          await sigurmarkApi.request('/api/media/import', {
            method: 'POST', body: file, headers: {
              'Content-Type': 'application/octet-stream', 'X-Media-Kind': 'image',
              'X-Missing-Frame': encodeURIComponent(id), 'X-File-Name': encodeURIComponent(file.name),
              'X-Project-Revision': this.persistence.revision ?? ''
            }
          });
          await this._loadImageAtIndex(this.project.currentImageIndex, { persist: false });
          this.workspace.timeline.replaceChildren();
          this.workspace.layoutThumbnails();
          this._renderFileList();
        });
      } catch (error) {
        this.showToast(error.message,'error');
      }
    };
    this.workspace.emptyButton.addEventListener('click', () => {
      if (this.workspace.emptyButton.dataset.state === 'video') showVideo();
      else if (this.workspace.emptyButton.dataset.state === 'missing') this._loadImageAtIndex(this.project.currentImageIndex);
      else if (this.workspace.emptyButton.dataset.state === 'excluded') {
        document.getElementById('tabFiles').click();
        this.setFilter('excluded');
      } else this.mediaImport.open();
    });
    this.mediaImport = new MediaImport({
      submit: (items, report, task) => this.importMedia(items, report, task),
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

    const tabs = [...document.querySelectorAll('.right-tab')];
    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener('click', () => {
        for (const item of tabs) {
          const active = item === tab;
          item.classList.toggle('active', active);
          item.tabIndex = active ? 0 : -1;
          item.setAttribute('aria-selected', String(active));
          document.getElementById(item.dataset.pane).classList.toggle('active', active);
        }
        if (tab.dataset.pane === 'paneFiles' && this.fileListDirty) this._renderFileList();
        if (tab.dataset.pane === 'paneExport') this.projectExport.refresh();
      });
      tab.addEventListener('keydown', event => {
        const offsets = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 };
        if (!(event.key in offsets)) return;
        event.preventDefault();
        event.stopPropagation();
        const next = tabs[(offsets[event.key] + tabs.length) % tabs.length];
        next.focus();
        next.click();
      });
    }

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
        this._updateTimelineInfo();
      });
    }

    document.getElementById('btnResetProject').addEventListener('click', () => this.resetProject());
    document.getElementById('btnDropzoneDemoVideo').addEventListener('click', () => this.loadDemoVideo());

    // Video Timeline Slider
    this.timelineSlider.addEventListener('input', (e) => {
      const idx = this.includedIndices[Number(e.target.value)];
      if (idx !== this.project.currentImageIndex) {
        this._loadImageAtIndex(idx);
      }
    });

    document.getElementById('btnTimelinePlay').addEventListener('click', () => this.togglePlayback());

    document.getElementById('btnAiAllFrames').addEventListener('click', () => this.chooseFrames('all'));
    document.getElementById('btnAiCurrentFrame').addEventListener('click', () => this.chooseFrames('current'));
    document.getElementById('btnAiCurrentFrameDossier').addEventListener('click', () => this.chooseFrames('current'));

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

    const btnAddClass = document.getElementById('btnAddClass');
    const toggleClass = document.getElementById('toggleClassCreator');
    const classCreator = document.getElementById('classCreator');
    const inputClassName = document.getElementById('inputClassName');
    const inputClassColor = document.getElementById('inputClassColor');
    const setClassEditor = open => {
      classCreator.hidden = !open;
      toggleClass.setAttribute('aria-expanded', String(open));
      (open ? inputClassName : toggleClass).focus();
    };
    const addClass = () => {
      if (!inputClassName.value.trim() || this.editingLocked) return;
      this.addClass(inputClassName.value, inputClassColor.value);
      inputClassName.value = '';
      setClassEditor(false);
    };
    for (const swatch of classCreator.querySelectorAll('[data-color]')) {
      swatch.style.backgroundColor = swatch.dataset.color;
      swatch.onclick = () => { inputClassColor.value = swatch.dataset.color; };
    }
    toggleClass.addEventListener('click', () => this.workspace.expanded ? setClassEditor(classCreator.hidden) : this.inspector.editClass());
    btnAddClass.addEventListener('click', addClass);
    inputClassName.addEventListener('keydown', e => {
      if (e.key === 'Enter') addClass();
      if (e.key === 'Escape') { e.stopPropagation(); setClassEditor(false); }
    });

    // Navigation and Action buttons
    document.getElementById('btnPrevImage').addEventListener('click', () => this.prevImage());
    document.getElementById('btnNextImage').addEventListener('click', () => this.nextImage());
    document.getElementById('btnCopyPrevFrame').addEventListener('click', () => this.copyFromPreviousFrame());
    this.undoButton.addEventListener('click', () => this.stepHistory());
    this.redoButton.addEventListener('click', () => this.stepHistory(true));
    document.getElementById('btnFitScreen').addEventListener('click', () => this.engine.fitToScreen());
    document.getElementById('btnZoomIn').addEventListener('click', () => this.engine.setZoom(this.engine.scale * this.engine.zoomStep));
    document.getElementById('btnZoomOut').addEventListener('click', () => this.engine.setZoom(this.engine.scale / this.engine.zoomStep));
    document.getElementById('btnResetZoom').addEventListener('click', () => this.engine.reset100());

    for (const id of ['btnHelpModal', 'guideShortcuts', 'menuShortcuts']) {
      document.getElementById(id).onclick = () => this.toggleHotkeysModal();
    }
    this.hotkeysModal.onclose = () => {
      this.recordingAction = null;
      document.getElementById('shortcutMessage').textContent = '';
    };
    for (const id of ['shortcutSearch', 'shortcutGroup']) {
      document.getElementById(id).oninput = () => {
        this.recordingAction = null;
        document.getElementById('shortcutMessage').textContent = '';
        this._renderHotkeysTable();
      };
    }
    document.getElementById('btnResetHotkeys').onclick = async () => {
      this.recordingAction = null;
      if (await confirmAction(t('Восстановить стандартные сочетания?'), t('Ваши назначения клавиш будут заменены стандартными.'), t('Восстановить'))) this.resetHotkeys();
    };
    document.querySelectorAll('[data-guide]').forEach(button => button.onclick = () => this.openGuideModal());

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
window.addEventListener('DOMContentLoaded', async () => {
  const saved = await sigurmarkApi.request('/api/appearance').catch(() => null);
  try {
    if (saved && !saved.theme && localStorage.getItem('sodo_theme') === 'dark') saved.theme = 'dark';
  } catch { /* Local storage may be disabled. */ }
  initLanguage(saved?.language || 'ru');
  window.sodoApp = new SodoApp(saved);
});
