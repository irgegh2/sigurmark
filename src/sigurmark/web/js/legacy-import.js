import { sigurmarkApi } from './api.js';

const LEGACY_KEY = 'sodo_project_state_2';
const MIGRATION_ROUTE = '/api/project/migration';

/**
 * @typedef {{
 *   id: string, path: string, frames: number, reused: boolean,
 *   missing_frames: string[], missing_video: boolean
 * }} MigrationReport
 */

class LegacyImport {
  constructor() {
    this.dialog = document.getElementById('legacyImportDialog');
    this.form = document.getElementById('legacyImportForm');
    this.path = document.getElementById('legacyPath');
    this.mediaPath = document.getElementById('legacyMediaPath');
    this.status = document.getElementById('legacyImportResult');
    this.error = document.getElementById('legacyImportError');
    this.browserButton = document.getElementById('importBrowserCopy');
    this.activateButton = document.getElementById('activateLegacyImport');
    this.missing = document.getElementById('legacyMissingMedia');
    this.pickers = [...this.dialog.querySelectorAll('[data-browse-legacy]')];
    /** @type {MigrationReport | null} */
    this.report = null;

    document.getElementById('openLegacyImport').addEventListener('click', () => this.open());
    document.getElementById('closeLegacyImport').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('keydown', event => event.stopPropagation());
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      this.importProject(false);
    });
    this.browserButton.addEventListener('click', () => this.importProject(true));
    document.getElementById('relinkLegacyMedia').addEventListener('click', () => this.relink());
    this.activateButton.addEventListener('click', () => this.activate());
    this.pickers.forEach(button => button.addEventListener('click', () => this.pick(button.dataset.browseLegacy)));
    window.addEventListener('pywebviewready', () => this.updatePickers());
  }

  open() {
    this.browserButton.hidden = !this.browserState();
    this.updatePickers();
    this.dialog.showModal();
  }

  browserState() {
    try {
      return localStorage.getItem(LEGACY_KEY);
    } catch {
      return null;
    }
  }

  updatePickers() {
    const canPick = Boolean(window.pywebview?.api?.choose_storage_directory);
    this.pickers.forEach(button => { button.hidden = !canPick; });
  }

  async pick(inputId) {
    const input = document.getElementById(inputId);
    await this.run(async () => {
      const chosen = await window.pywebview.api.choose_storage_directory(input.value);
      if (chosen) input.value = chosen;
    });
  }

  async run(operation) {
    if (this.busy) return;
    this.busy = true;
    const controls = [...this.form.querySelectorAll('button:not(.modal-close), input')];
    controls.forEach(control => { control.disabled = true; });
    this.error.textContent = '';
    try {
      await operation();
    } catch (error) {
      this.error.textContent = error.message || 'Не удалось перенести старый проект.';
    } finally {
      controls.forEach(control => { control.disabled = false; });
      this.busy = false;
    }
  }

  async importProject(fromBrowser) {
    await this.run(async () => {
      const path = this.path.value.trim() || null;
      let state = null;
      if (fromBrowser) {
        try {
          const raw = this.browserState();
          if (!raw) throw new Error();
          state = JSON.parse(raw);
        } catch {
          throw new Error('Не удалось прочитать старое сохранение браузера.');
        }
      }
      this.status.textContent = 'Копирование проекта…';
      try {
        this.show(await sigurmarkApi.post(MIGRATION_ROUTE, { path, state }));
      } catch (error) {
        this.status.textContent = '';
        this.report = null;
        this.activateButton.hidden = true;
        this.missing.hidden = true;
        throw error;
      }
    });
  }

  async relink() {
    await this.run(async () => {
      const path = this.mediaPath.value.trim();
      if (!path) throw new Error('Укажите папку с недостающими файлами.');
      this.show(await sigurmarkApi.post(`${MIGRATION_ROUTE}/relink`, { id: this.report.id, path }));
    });
  }

  async activate() {
    await this.run(async () => {
      await sigurmarkApi.post(`${MIGRATION_ROUTE}/activate`, { id: this.report.id });
      this.status.textContent = 'При следующем запуске откроется импортированный проект.';
    });
  }

  /** @param {MigrationReport} report */
  show(report) {
    this.report = report;
    const summary = report.reused ? 'Найдена ранее созданная копия.' : 'Копия проекта готова.';
    const missing = report.missing_frames;
    this.status.textContent = [summary, `Кадров: ${report.frames}.`,
      missing.length ? `Отсутствуют кадры (${missing.length}): ${missing.slice(0, 5).join(', ')}.` : '',
      report.missing_video ? 'Исходное видео отсутствует.' : '',
      report.path].filter(Boolean).join(' ');
    this.missing.hidden = !missing.length && !report.missing_video;
    this.activateButton.hidden = false;
  }
}

window.addEventListener('DOMContentLoaded', () => { new LegacyImport(); });
