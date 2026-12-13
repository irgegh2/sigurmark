import { sigurmarkApi } from './api.js';
import { t, setLanguage } from './i18n.js';
import { confirmAction } from './dialogs.js';

const byId = id => document.getElementById(id);
export const defaults = Object.freeze({
  language: 'ru', resume: false, confirmExclude: false, motion: true, theme: 'light',
  labels: true, crosshair: false, thumbnails: true, background: 'forest', zoomStep: 15,
  smooth: false, keepZoom: false, stroke: 1.5, fill: 0, fps: 10, loop: false,
  keyLayout: 'both', saveDelay: 250, history: 50, preload: true,
  output: 'report', document: 'pdf', dataset: 'yolo'
});

export class Settings {
  constructor(app, saved) {
    this.app = app;
    this.dialog = byId('settingsDialog');
    this.status = byId('settingsStatus');
    this.system = matchMedia('(prefers-color-scheme: dark)');
    this.pending = Promise.resolve();
    this.values = { ...defaults };
    for (const key of Object.keys(defaults)) this.values[key] = saved?.[key] ?? defaults[key];
    this.fields = [...this.dialog.querySelectorAll('[data-pref]')];
    this.tabs = [...this.dialog.querySelectorAll('[data-section]')];
    this.search = byId('settingsSearch');
    this.search.oninput = () => this.filter();
    this.search.onkeydown = event => {
      if (event.key === 'Escape' && this.search.value) {
        event.preventDefault();
        this.search.value = '';
        this.filter();
      } else if (event.key === 'Enter') this.tabs.find(tab => !tab.hidden)?.click();
    };
    this.system.addEventListener('change', () => this.applyTheme(true));
    byId('settingsKey').textContent = /Mac/.test(navigator.platform) ? '⌘ ,' : 'Ctrl + ,';
    for (const button of document.querySelectorAll('[data-settings]')) button.onclick = () => this.open();
    for (const tab of this.tabs) tab.onclick = () => this.select(tab.dataset.section);
    for (const button of this.dialog.querySelectorAll('[data-choice]')) {
      button.onclick = () => this.update({ theme: button.dataset.choice });
    }
    for (const field of this.fields) {
      const key = field.dataset.pref;
      field.onchange = () => this.update({ [key]: field.type === 'checkbox' ? field.checked
        : typeof defaults[key] === 'number' ? Number(field.value) : field.value });
    }
    byId('btnThemeToggle').onclick = () => this.update({
      theme: document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
    });
    byId('storageDialog').addEventListener('close', () => {
      if (this.dialog.open) this.loadFolders();
    });
    byId('resetPanels').addEventListener('click', () => {
      if (this.dialog.open) this.status.textContent = t('Размеры панелей восстановлены.');
    });
    byId('resetSection').onclick = async () => {
      const reset = {};
      for (const field of this.fields) {
        if (!field.closest('section').hidden) reset[field.dataset.pref] = defaults[field.dataset.pref];
      }
      if (this.section === 'appearance') reset.theme = defaults.theme;
      const description = this.section === 'shortcuts'
        ? t('Ваши назначения клавиш будут заменены стандартными.')
        : t('Вернутся исходные параметры только этого раздела.');
      if (await confirmAction(t('Сбросить раздел?'), description, t('Сбросить'))) {
        if (this.section === 'shortcuts') this.app.hotkeys = this.app._loadHotkeys({});
        this.update(reset);
      }
    };
    this.select('general');
    this.apply(this.values, true);
    if (!saved) this.status.textContent = t('Не удалось прочитать параметры оформления.');
  }

  open() {
    if (this.dialog.open) return;
    if (this.app.isPlaying) this.app.togglePlayback();
    this.search.value = '';
    this.filter();
    this.dialog.showModal();
  }

  filter() {
    const normalize = text => text.toLowerCase().replaceAll('ё', 'е').trim();
    const query = normalize(this.search.value);
    for (const tab of this.tabs) {
      const section = byId(tab.dataset.section + 'Settings');
      const words = [...section.querySelectorAll('h3, label, p, button')].map(el => el.textContent).join(' ');
      tab.hidden = !normalize(tab.textContent + ' ' + words).includes(query);
    }
    const first = this.tabs.find(tab => !tab.hidden);
    const current = this.tabs.find(tab => !tab.hidden && tab.dataset.section === this.section);
    this.select((current ?? first)?.dataset.section);
  }

  select(name) {
    this.section = name;
    byId('noSettings').hidden = Boolean(name);
    byId('resetSection').hidden = !name || name === 'storage';
    for (const button of this.tabs) {
      const current = name === button.dataset.section;
      button.setAttribute('aria-current', String(current));
      byId(button.dataset.section + 'Settings').hidden = !current;
    }
    if (name === 'storage') this.loadFolders();
  }

  async loadFolders() {
    try {
      const { active } = await sigurmarkApi.request('/api/storage');
      byId('settingsProjects').textContent = active.projects_dir;
      byId('settingsExports').textContent = active.exports_dir;
    } catch {
      byId('settingsProjects').textContent = byId('settingsExports').textContent = t('Путь недоступен');
    }
  }

  update(changes) {
    Object.assign(this.values, changes);
    this.apply(changes, false);
    this.save();
  }

  save() {
    const snapshot = { ...this.values, hotkeys: this.app.customHotkeys() };
    // One indicator per write queue. Fast saves leave the existing label in place.
    this.saveNotice ??= setTimeout(() => {
      this.status.textContent = t('Сохраняем…');
    }, 300);
    const write = this.pending = this.pending.then(() => sigurmarkApi.post('/api/appearance', snapshot, 4000))
      .then(() => {
        if (write !== this.pending) return;
        clearTimeout(this.saveNotice);
        this.saveNotice = null;
        const saved = t('Настройки сохранены');
        if (this.status.textContent !== saved) this.status.textContent = saved;
      }).catch(() => {
        if (write !== this.pending) return;
        clearTimeout(this.saveNotice);
        this.saveNotice = null;
        this.status.textContent = t('Изменения действуют только до закрытия окна.');
        if (this.app.hotkeysModal.open) byId('shortcutMessage').textContent = this.status.textContent;
        else if (!this.dialog.open) this.app.showToast(this.status.textContent, 'warning');
      });
  }

  applyTheme(animate) {
    const { theme, motion } = this.values;
    const root = document.documentElement;
    const next = theme === 'system' ? (this.system.matches ? 'dark' : 'light') : theme;
    root.classList.toggle('no-motion', !motion);
    if (animate && motion && next !== root.dataset.theme) {
      root.classList.add('changing-theme');
      getComputedStyle(document.body).backgroundColor;
      clearTimeout(this.timer);
      this.timer = setTimeout(() => root.classList.remove('changing-theme'), 320);
    }
    root.dataset.theme = next;
    for (const button of this.dialog.querySelectorAll('[data-choice]')) {
      button.setAttribute('aria-pressed', String(button.dataset.choice === theme));
    }
  }

  apply(changes, initial) {
    const v = this.values;
    const app = this.app;
    for (const field of this.fields) {
      const value = v[field.dataset.pref];
      if (field.type === 'checkbox') field.checked = value;
      else field.value = value;
    }
    if ('theme' in changes || 'motion' in changes) this.applyTheme(!initial);
    if ('language' in changes && !initial) {
      setLanguage(v.language);
      this.search.value = '';
      this.filter();
      app.refreshLanguage();
    }
    if ('keyLayout' in changes && !initial) {
      app._renderHotkeysTable();
      app._updateToolbarBadges();
    }
    byId('videoTimelineBar').classList.toggle('without-thumbnails', !v.thumbnails);
    document.querySelector('.canvas-wrapper').dataset.background = v.background;
    Object.assign(app.engine, {
      crosshairEnabled: v.crosshair, showLabels: v.labels, keepZoom: v.keepZoom,
      smooth: v.smooth, zoomStep: 1 + v.zoomStep / 100, stroke: v.stroke, fill: v.fill / 100
    });
    app.persistence.saveDelay = v.saveDelay;
    if (!v.preload) app._discardPreload();
    for (const stack of [app.undoStack, app.redoStack]) {
      if (stack.length > v.history) stack.splice(0, stack.length - v.history);
    }
    if ('output' in changes) byId('exportMode').value = v.output;
    if ('document' in changes) byId('exportDocFormat').value = v.document;
    if ('dataset' in changes) byId('exportDatasetFormat').value = v.dataset;
    if ('output' in changes) app.projectExport.refresh();
    if (app.engine.image) app.engine.requestRender();
  }
}
