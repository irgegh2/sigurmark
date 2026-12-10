import { sigurmarkApi } from './api.js';

class StorageSettings {
  constructor() {
    this.dialog = document.getElementById('storageDialog');
    this.form = document.getElementById('storageForm');
    this.saveButton = document.getElementById('saveStorage');
    this.resetButton = document.getElementById('resetStorage');
    this.status = document.getElementById('storageStatus');
    this.error = document.getElementById('storageError');
    this.paths = {
      projects_dir: document.getElementById('activeProjects'),
      exports_dir: document.getElementById('activeExports')
    };
    this.pickers = [...this.dialog.querySelectorAll('[data-pick-storage]')];
    this.data = null;
    this.busy = false;

    document.querySelectorAll('[data-open-storage]').forEach(button => {
      button.addEventListener('click', () => this.open());
    });
    document.getElementById('closeStorage').addEventListener('click', () => this.dialog.close());
    this.dialog.addEventListener('keydown', event => event.stopPropagation());
    this.form.addEventListener('submit', event => {
      event.preventDefault();
      this.save();
    });
    this.resetButton.addEventListener('click', () => {
      for (const key of Object.keys(this.paths)) this.input(key).value = '';
      this.status.textContent = 'Нажмите «Сохранить», чтобы использовать стандартные папки.';
      this.error.textContent = '';
    });
    this.pickers.forEach(button => {
      button.addEventListener('click', () => this.choose(button.dataset.pickStorage));
    });
    window.addEventListener('pywebviewready', () => this.updatePickers());
    this.updatePickers();
  }

  input(key) {
    return this.form.elements.namedItem(key);
  }

  updatePickers() {
    const available = Boolean(window.pywebview?.api?.choose_storage_directory);
    this.pickers.forEach(button => { button.hidden = !available; });
  }

  request(options) {
    return sigurmarkApi.request('/api/storage', options);
  }

  setBusy(busy) {
    this.busy = busy;
    const disabled = busy || !this.data;
    this.saveButton.disabled = disabled;
    this.resetButton.disabled = disabled;
    this.pickers.forEach(button => { button.disabled = disabled; });
    for (const key of Object.keys(this.paths)) this.input(key).disabled = disabled;
  }

  show(data, saved = false) {
    this.data = data;
    for (const key of Object.keys(this.paths)) {
      const input = this.input(key);
      input.value = data.configured[key] || '';
      input.placeholder = data.defaults[key];
      this.paths[key].textContent = `Сейчас используется ${data.active[key]}`;
    }
    const message = data.project_restart_needed
      ? 'Папка проектов изменится при следующем запуске. Прежние файлы останутся на месте.'
      : (saved ? 'Настройки сохранены.' : '');
    this.status.textContent = [message, ...data.warnings].filter(Boolean).join(' ');
  }

  async open() {
    if (this.dialog.open || this.busy) return;
    this.data = null;
    this.error.textContent = '';
    this.status.textContent = 'Загрузка настроек…';
    this.setBusy(true);
    this.dialog.showModal();
    try {
      this.show(await this.request());
    } catch (error) {
      this.status.textContent = '';
      this.error.textContent = 'Не удалось прочитать папки. Проверьте, что SigurMark запущен.';
    } finally {
      this.setBusy(false);
    }
  }

  async choose(key) {
    this.setBusy(true);
    try {
      const input = this.input(key);
      const path = await window.pywebview.api.choose_storage_directory(input.value || this.data.active[key]);
      if (path) input.value = path;
    } catch (error) {
      this.error.textContent = 'Окно выбора папки не открылось. Введите полный путь.';
    } finally {
      this.setBusy(false);
    }
  }

  async save() {
    if (this.busy || !this.data) return;
    const changes = {};
    for (const key of Object.keys(this.paths)) {
      const value = this.input(key).value;
      const chosen = value.trim() ? value : null;
      if (chosen !== (this.data.configured[key] || null)) changes[key] = chosen;
    }
    if (!Object.keys(changes).length) return;
    this.error.textContent = '';
    this.setBusy(true);
    try {
      this.show(await this.request({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes)
      }), true);
    } catch (error) {
      this.error.textContent = error.message || 'Не удалось сохранить папки.';
    } finally {
      this.setBusy(false);
    }
  }
}

window.addEventListener('DOMContentLoaded', () => { new StorageSettings(); });
