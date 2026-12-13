import { t, sourceKey } from './i18n.js';
import { sigurmarkApi } from './api.js';

const thumbnail = frame => `/thumbnails/${encodeURIComponent(frame.id)}`;

function projectTitle(project) {
  const name = project.videos[0]?.original_filename || project.currentVideoMeta?.original_filename ||
    project.images[0]?.display_path || project.images[0]?.name;
  if (!name) return t('Рабочий проект');
  const parts = name.split(/[\\/]/).filter(Boolean);
  if (parts.length > 1 && !/^(?:[/\\]|\w:)/.test(name)) return parts[0];
  return parts.at(-1)?.replace(/\.[^.]+$/, '') || t('Рабочий проект');
}

function numberedFrame(position) {
  return String(position + 1).padStart(3, '0');
}

class Workspace {
  constructor({ open, goHome, openFrame, prepare }) {
    this.openEditor = open;
    this.openFrame = openFrame;
    this.prepare = prepare;
    this.start = document.getElementById('dropzoneOverlay');
    this.editor = [document.getElementById('editorHeader'), document.getElementById('editorWorkspace'), document.getElementById('editorFooter')];
    this.editorTitle = document.getElementById('editorTitle');
    this.statusContainer = document.getElementById('saveControls');
    this.recovery = document.getElementById('startRecovery');
    this.recent = document.getElementById('recentProject');
    this.recentImage = document.getElementById('recentThumbnail');
    this.recentImage.addEventListener('error', () => { this.recentImage.hidden = true; });
    this.timeline = document.getElementById('timelineThumbnails');
    this.slider = document.getElementById('timelineSlider');
    this.elapsed = document.getElementById('timelineTimecode');
    this.counter = document.getElementById('timelineCurrentInfo');
    this.pick = document.getElementById('projectPicker');
    this.pickStatus = document.getElementById('projectPickerStatus');
    this.pickInput = document.getElementById('projectFolderPath');
    this.pickBrowse = document.getElementById('browseProjectFolder');
    this.pickSubmit = document.getElementById('btnSelectProjectFolder');
    this.restartProject = false;
    this.pickRecent = document.getElementById('btnOpenRecent');
    this.actions = document.getElementById('projectActions');
    this.canvasEmpty = document.getElementById('canvasEmpty');
    this.emptyButton = document.getElementById('btnEmptyCanvas');
    this.playButton = document.getElementById('btnTimelinePlay');
    this.expand = document.getElementById('btnCanvasFullscreen');
    this.expanded = false;
    this.expand.onclick = () => this.expandCanvas(!this.expanded);
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement && this.expanded) this.expandCanvas(false);
    });
    window.addEventListener('canvas-restored', () => this.expandCanvas(false, false));
    this.navigation = {
      previous: document.getElementById('btnPrevImage'),
      next: document.getElementById('btnNextImage')
    };

    document.getElementById('btnContinueProject').addEventListener('click', open);
    document.getElementById('btnGoHome').addEventListener('click', goHome);
    document.getElementById('btnOpenProject').addEventListener('click', () => this.openPicker());
    this.find = document.getElementById('findProject');
    this.sort = document.getElementById('sortProjects');
    document.getElementById('pickerMigrate').onclick = () => {
      this.pick.close();
      document.getElementById('openLegacyImport').click();
    };
    this.find.oninput = this.sort.onchange = () => this.renderRecent();
    this.pickRecent.addEventListener('click', () => { this.pick.close(); open(); });
    this.pickSubmit.addEventListener('click', () => this.selectProjectFolder());
    this.pickInput.addEventListener('keydown', event => { if (event.key === 'Enter') this.pickSubmit.click(); });
    this.pickInput.addEventListener('input', () => this.resetPickerAction());
    this.pickBrowse.addEventListener('click', () => this.browseFolder());
    document.addEventListener('click', event => {
      if (!this.actions.contains(event.target) || event.target.closest('.project-menu button')) this.actions.open = false;
    });
    this.actions.addEventListener('keydown', event => {
      if (event.key === 'Escape' && this.actions.open) {
        this.actions.open = false;
        this.actions.querySelector('summary').focus();
        event.stopPropagation();
      }
    });
  }

  get inEditor() {
    return this.start.hidden;
  }

  async expandCanvas(active, changeWindow = true) {
    if (this.expanded === active || (active && !this.inEditor)) return;
    this.expanded = active;
    this.refreshLabels();
    document.body.classList.toggle('canvas-expanded', active);
    document.dispatchEvent(new Event('railchange'));
    for (const button of document.querySelectorAll('.tool-btn, .class-add-toggle')) {
      if (active) button.removeAttribute('title');
      else button.title = [button.getAttribute('aria-label'), button.dataset.shortcut].filter(Boolean).join(' · ');
    }
    if (active) document.querySelector('.class-item.active')?.scrollIntoView({ block: 'nearest' });
    if (!changeWindow) return;
    try {
      if (window.pywebview?.api?.canvas_fullscreen) {
        await window.pywebview.api.canvas_fullscreen(active);
      } else if (active && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!active && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Hosts without fullscreen support still provide the distraction-free workspace.
    }
  }

  setEditor(active) {
    if (!active) this.expandCanvas(false);
    this.start.hidden = active;
    this.editor.forEach(element => { element.hidden = !active; });
    const target = active ? this.editor[2] : this.recovery;
    if (this.statusContainer.parentElement !== target) target.prepend(this.statusContainer);
    this.recovery.hidden = active || this.statusContainer.querySelectorAll('button:not([hidden])').length === 0;
  }

  refreshLabels() {
    const label = this.expanded ? t('Вернуть панели (Esc)') : t('Развернуть холст на весь экран');
    this.expand.title = label;
    this.expand.setAttribute('aria-label', label);
    this.expand.setAttribute('aria-pressed', String(this.expanded));
    const status = document.getElementById('projectSaveStatus');
    if (this.statusKey) status.textContent = t(this.statusKey);
    if (this.expanded) document.getElementById('toggleClassCreator').removeAttribute('title');
  }

  setStatus(message, failed) {
    this.statusKey = sourceKey(message);
    const status = document.getElementById('projectSaveStatus');
    status.textContent = message;
    status.dataset.error = String(failed);
    if (!this.inEditor) this.setEditor(false);
  }

  updateProject(project, indices) {
    const title = projectTitle(project);
    const anyProject = project.images.length > 0 || project.videos.length > 0;
    this.current = anyProject ? { title, count: indices.length, position: indices.indexOf(project.currentImageIndex) + 1 } : {};
    this.editorTitle.textContent = title;
    this.recent.hidden = this.pickRecent.hidden = !anyProject;
    if (!anyProject) {
      this.recentImage.hidden = true;
      this.recentImage.removeAttribute('src');
      return;
    }
    const position = indices.indexOf(project.currentImageIndex);
    const selected = project.images[project.currentImageIndex] || project.images[indices[0]];
    const description = indices.length
      ? t('Кадр {0} из {1}', Math.max(position + 1, 1), indices.length)
      : project.images.length ? t('Все кадры исключены') : t('Видео добавлено, кадры ещё не извлечены');
    for (const id of ['recentTitle', 'pickerTitle']) document.getElementById(id).textContent = title;
    for (const id of ['recentMeta', 'pickerMeta']) document.getElementById(id).textContent = description;
    const url = selected && !selected.missing_media ? thumbnail(selected) : '';
    if (url !== (this.recentImage.getAttribute('src') || '')) {
      this.recentImage.hidden = !url;
      if (url) this.recentImage.src = url;
      else this.recentImage.removeAttribute('src');
    }
  }

  renderTimeline(images, indices, position, current, previous, next) {
    this.slider.value = Math.max(0, position);
    this.slider.style.setProperty('--timeline-progress', indices.length > 1 ? `${Math.max(0, position) / (indices.length - 1) * 100}%` : '0%');
    this.elapsed.textContent = current?.timecode || '00:00.000';
    this.counter.textContent = position >= 0 ? t('Кадр {0} из {1}', position + 1, indices.length) : `${indices.length} ${t('кадров')}`;
    this.navigation.previous.disabled = !previous;
    this.navigation.next.disabled = !next;
    this.playButton.disabled = indices.length < 2;
    this.visibleTimeline = { images, indices, position };
    this.layoutThumbnails();
  }

  layoutThumbnails() {
    if (!this.inEditor || !this.visibleTimeline) return;
    const { images, indices, position } = this.visibleTimeline;
    const height = this.timeline.clientHeight;
    if (!height || !this.timeline.clientWidth) return;
    const gap = 5;
    const width = Math.min(this.timeline.clientWidth, height * 16 / 9);
    const size = Math.max(1, Math.min(17, Math.floor((this.timeline.clientWidth + gap) / (width + gap))));
    this.timeline.style.setProperty('--tile-width', width + 'px');
    this.timeline.style.setProperty('--tile-height', width * 9 / 16 + 'px');
    const first = Math.max(0, Math.min(position - Math.floor(size / 2), indices.length - size));
    const visible = indices.slice(first, first + size);
    const existing = new Map(Array.from(this.timeline.children, tile => [tile.dataset.frame, tile]));
    // Remove outgoing tiles first so the browser can keep overlapping images in place.
    const retained = new Set(visible.map(index => images[index].id));
    for (const [id, tile] of existing) {
      if (!retained.has(id)) tile.remove();
    }
    visible.forEach((index, offset) => {
      const frame = images[index];
      const tile = existing.get(frame.id) || this.createTile(frame);
      tile.setAttribute('aria-current', String(index === indices[position]));
      tile.lastElementChild.textContent = numberedFrame(first + offset);
      tile.setAttribute('aria-label', `${t('Кадр {0}', first + offset + 1)}${frame.timecode ? ` · ${frame.timecode}` : ''}`);
      if (this.timeline.children[offset] !== tile) this.timeline.insertBefore(tile, this.timeline.children[offset] || null);
    });
  }

  createTile(frame) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'timeline-frame';
    tile.dataset.frame = frame.id;
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.src = thumbnail(frame);
    image.addEventListener('error', () => { image.hidden = true; });
    tile.append(image, document.createElement('span'));
    tile.addEventListener('click', () => this.openFrame(frame.id));
    return tile;
  }

  frameState(state, title = '', hint = '') {
    const show = state !== 'ready';
    this.canvasEmpty.hidden = !show;
    if (!show) return;
    document.getElementById('canvasEmptyTitle').textContent = title;
    document.getElementById('canvasEmptyHint').textContent = hint;
    document.getElementById('missingActions').hidden = state !== 'missing';
    this.emptyButton.hidden = !['empty', 'video', 'excluded', 'missing'].includes(state);
    this.emptyButton.textContent = state === 'missing' ? t('Повторить') : state === 'video' ? t('Извлечь кадры') : state === 'excluded' ? t('Показать исключённые') : t('Добавить материалы');
    this.emptyButton.dataset.state = state;
  }

  async remember() {
    try {
      const result = await sigurmarkApi.post('/api/project/recent',this.current || {});
      this.previous = result.projects;
    } catch (error) {
      this.previous = [];
      if (this.pick.open) this.pickStatus.textContent = error.message;
    }
  }

  async openPicker() {
    this.pickBrowse.hidden = !window.pywebview?.api?.choose_storage_directory;
    this.pickInput.placeholder = this.pickBrowse.hidden ? t('Введите полный путь') : t('Выберите папку проекта');
    this.find.value = '';
    if (!this.restartProject) this.resetPickerAction();
    this.renderRecent();
    this.pick.showModal();
    this.find.focus();
    await this.remember();
    if (this.pick.open) this.renderRecent();
  }

  renderRecent() {
    const query = this.find.value.trim().toLowerCase();
    const rows = [...(this.previous || [])];
    if (this.current?.title) rows.unshift(this.current);
    const shown = rows.filter(row => row.title.toLowerCase().includes(query));
    if (this.sort.value === 'title') shown.sort((a,b) => a.title.localeCompare(b.title));
    const list = document.getElementById('recentRows');
    const preview = document.getElementById('pickerPreview');
    preview.hidden = this.recentImage.hidden;
    if (!preview.hidden) preview.src = this.recentImage.src;
    preview.onerror = () => { preview.hidden = true; };
    this.pickRecent.hidden = true;
    list.replaceChildren(this.pickRecent);
    for (const row of shown) {
      if (row === this.current) {
        this.pickRecent.hidden = false;
        list.append(this.pickRecent);
        continue;
      }
      const button = document.createElement('button');
      button.className = 'project-picker-current';
      button.title = row.path;
      const title = document.createElement('strong');
      title.textContent = row.title;
      const meta = document.createElement('span');
      meta.textContent = row.available ? t('Кадр {0} из {1}', row.position,row.count) + ' · ' + row.path : t('Папка проекта недоступна');
      const date = document.createElement('span');
      date.textContent = new Date(row.opened*1000).toLocaleDateString(document.documentElement.lang);
      button.append(title,meta,date);
      button.onclick = () => {
        this.pickInput.value = row.path;
        this.resetPickerAction();
        this.selectProjectFolder();
      };
      list.append(button);
    }
    const empty = document.getElementById('emptyProjects');
    const action = document.getElementById('emptyProjectsAction');
    action.hidden = empty.hidden = !!shown.length;
    action.textContent = query ? t('Сбросить поиск') : t('Добавить материалы');
    action.onclick = () => {
      if (query) {
        this.find.value = '';
        this.renderRecent();
      } else {
        this.pick.close();
        document.getElementById('btnOpenImport').click();
      }
    };
    empty.textContent = query ? t('Ничего не найдено. Проверьте запрос или откройте проект с диска.')
      : t('Недавних проектов пока нет. Откройте проект с диска или добавьте материалы.');
  }

  async browseFolder() {
    try {
      const selected = await window.pywebview.api.choose_storage_directory(this.pickInput.value);
      if (selected) {
        this.pickInput.value = selected;
        this.resetPickerAction();
      }
    } catch (error) {
      this.pickStatus.textContent = error.message || t('Не удалось открыть список папок.');
    }
  }

  async selectProjectFolder() {
    if (this.pickSubmit.disabled) return;
    if (!this.restartProject && !this.pickInput.value.trim() && !this.pickBrowse.hidden) {
      await this.browseFolder();
      if (!this.pickInput.value.trim()) return;
    }
    this.pickStatus.dataset.error = 'false';
    this.pickSubmit.disabled = true;
    try {
      await this.prepare();
      if (this.restartProject) {
        await window.pywebview.api.restart_for_project();
        return;
      }
      const { restart_needed: restart } = await sigurmarkApi.post('/api/project/open', { path: this.pickInput.value });
      if (!restart) {
        this.pick.close();
        this.openEditor();
        return;
      }
      this.pickStatus.textContent = t('Папка выбрана. SigurMark откроет этот проект при следующем запуске.');
      if (window.pywebview?.api?.restart_for_project) {
        this.pickSubmit.textContent = t('Перезапустить');
        this.restartProject = true;
      }
    } catch (error) {
      this.pickStatus.dataset.error = 'true';
      this.pickStatus.textContent = [t('Проект не открылся'), error.message,
        t('Проверьте подключение диска или укажите новое расположение папки.')].join(' · ');
      this.pickSubmit.textContent = t('Повторить');
    } finally {
      this.pickSubmit.disabled = false;
    }
  }

  resetPickerAction() {
    this.restartProject = false;
    this.pickStatus.dataset.error = 'false';
    this.pickStatus.textContent = '';
    this.pickSubmit.textContent = t('Открыть проект');
  }
}

export { Workspace };
