import { t } from './i18n.js';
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
    this.create = document.getElementById('submitLegacyImport');
    this.done = this.form.querySelector('[data-dismiss]');
    this.path.oninput = () => this.clearResult();
    this.jsonButton = document.getElementById('chooseLegacyJson');
    this.jsonButton.onclick = () => this.run(async () => {
      const path = await window.pywebview.api.choose_legacy_json();
      if (path) { this.clearResult(); this.path.value = path; }
    });
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      if (!this.report) this.importProject(false);
    });
    this.browserButton.addEventListener('click', () => this.importProject(true));
    document.getElementById('relinkLegacyMedia').addEventListener('click', () => this.relink());
    this.activateButton.addEventListener('click', () => this.activate());
    this.pickers.forEach(button => button.addEventListener('click', () => this.pick(button.dataset.browseLegacy)));
    window.addEventListener('pywebviewready', () => this.updatePickers());
  }

  clearResult() {
    this.report = null;
    this.activateButton.hidden = this.missing.hidden = true;
    this.create.hidden = false;
    this.done.textContent = t('Отмена');
    this.status.textContent = this.error.textContent = '';
    this.mediaPath.value = '';
    document.getElementById('legacyImportTitle').textContent = t('Перенести старый проект');
  }

  open() {
    this.clearResult();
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
    this.jsonButton.hidden = !window.pywebview?.api?.choose_legacy_json;
    const canPick = Boolean(window.pywebview?.api?.choose_storage_directory);
    this.pickers.forEach(button => { button.hidden = !canPick; });
  }

  async pick(inputId) {
    const input = document.getElementById(inputId);
    await this.run(async () => {
      const chosen = await window.pywebview.api.choose_storage_directory(input.value);
      if (chosen) {
        if (input === this.path) this.clearResult();
        input.value = chosen;
      }
    });
  }

  async run(operation) {
    if (this.busy) return;
    this.busy = true;
    const controls = [...this.form.querySelectorAll('button:not(.modal-close), input')];
    controls.forEach(control => { control.disabled = true; });
    document.getElementById('legacyImportTitle').textContent = t('Перенести старый проект');
    this.error.textContent = '';
    try {
      await operation();
    } catch (error) {
      this.error.textContent = error.message || t('Не удалось перенести старый проект.');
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
          throw new Error(t('Не удалось прочитать старое сохранение браузера.'));
        }
      }
      this.status.textContent = t('Копирование проекта…');
      try {
        this.show(await sigurmarkApi.post(MIGRATION_ROUTE, { path, state }));
      } catch (error) {
        document.getElementById('legacyImportTitle').textContent = t('Не удалось прочитать старый проект');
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
      if (!path) throw new Error(t('Укажите папку с недостающими файлами.'));
      this.show(await sigurmarkApi.post(`${MIGRATION_ROUTE}/relink`, { id: this.report.id, path }));
    });
  }

  async activate() {
    await this.run(async () => {
      await sigurmarkApi.post(`${MIGRATION_ROUTE}/activate`, { id: this.report.id });
      this.activateButton.hidden = true;
      this.status.textContent = t('При следующем запуске откроется импортированный проект.');
    });
  }

  /** @param {MigrationReport} report */
  show(report) {
    this.report = report;
    this.create.hidden = true;
    this.done.textContent = t('Готово');
    const summary = report.reused ? t('Найдена ранее созданная копия.') : t('Копия проекта готова.');
    const missing = report.missing_frames;
    const heading = document.createElement('strong');
    heading.textContent = summary;
    const counts = document.createElement('p');
    counts.textContent = t('Кадров · {0}   Фигур · {1}   Заметок · {2}',report.frames,report.shapes,report.notes);
    const details = document.createElement('p');
    details.textContent = [missing.length ? t('Отсутствуют кадры ({0}): {1}.', missing.length, missing.slice(0,5).join(', '))
      : t('Все изображения подключены'), report.missing_video ? t('Исходное видео отсутствует.') : '', report.path].filter(Boolean).join('\n');
    this.status.dataset.warning = String(!!(missing.length || report.missing_video));
    this.status.replaceChildren(heading,counts,details);
    this.missing.hidden = !missing.length && !report.missing_video;
    this.activateButton.textContent = this.missing.hidden ? t('Открыть после перезапуска') : t('Продолжить без файлов');
    this.activateButton.hidden = false;
  }
}

window.addEventListener('DOMContentLoaded', () => { new LegacyImport(); });
