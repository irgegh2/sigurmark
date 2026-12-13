import { Task, leaveTask } from './tasks.js';
import { t } from './i18n.js';
import { sigurmarkApi } from './api.js';

const PAGE_SIZE = 80;

class ProjectExport {
  constructor({ frames, selectedFrame, prepare }) {
    Object.assign(this, { frames, selectedFrame, prepare });
    this.selection = new Set();
    this.page = 0;
    this.mode = document.getElementById('exportMode');
    this.scope = document.getElementById('exportScope');
    this.picker = document.getElementById('exportPicker');
    this.rows = document.getElementById('exportRows');
    this.search = document.getElementById('exportSearch');
    this.prev = document.getElementById('exportPrevious');
    this.next = document.getElementById('exportNext');
    this.count = document.getElementById('exportCount');
    this.pageLabel = document.getElementById('exportPage');
    this.archive = document.getElementById('exportArchiveFormat');
    this.result = document.getElementById('exportResult');
    this.warnings = document.getElementById('exportWarnings');
    this.download = document.getElementById('exportDownload');
    this.download.onclick = async event => {
      if (!window.pywebview?.api?.save_copy) return;
      event.preventDefault();
      try { await window.pywebview.api.save_copy(this.download.href.split('/').pop()); }
      catch (error) { this.result.textContent = error.message || t('Не удалось выполнить действие.'); }
    };
    this.submit = document.getElementById('btnExportStrictDossier');
    this.submit.addEventListener('click', () => this.run());
    this.mode.addEventListener('change', () => this.refresh());
    this.scope.addEventListener('change', () => this.refresh());
    this.search.addEventListener('input', () => { this.page = 0; this.refresh(); });
    this.prev.addEventListener('click', () => { this.page--; this.refresh(); });
    this.next.addEventListener('click', () => { this.page++; this.refresh(); });
    sigurmarkApi.request('/api/export/capabilities').then(({ rar }) => {
      if (rar) this.archive.add(new Option('RAR', 'rar'));
    }).catch(() => {});
  }

  selected(frames) {
    if (this.scope.value === 'all') return frames;
    if (this.scope.value === 'current') return frames.filter(frame => frame === this.selectedFrame());
    return frames.filter(frame => this.selection.has(frame.id));
  }

  refresh() {
    const report = this.mode.value === 'report';
    document.getElementById('exportReportFields').hidden = !report;
    document.getElementById('exportDatasetFields').hidden = report;
    const manual = this.scope.value === 'selected';
    this.picker.hidden = !manual;
    const frames = this.frames();
    this.count.textContent = t('Выбрано кадров: {0}', this.selected(frames).length);
    if (!manual) return;
    const query = this.search.value.trim().toLowerCase();
    const matches = frames.filter(frame => (frame.display_path || frame.name).toLowerCase().includes(query));
    const total = Math.max(1, Math.ceil(matches.length / PAGE_SIZE));
    this.page = Math.max(0, Math.min(this.page, total - 1));
    this.pageLabel.textContent = `${this.page + 1} / ${total}`;
    this.prev.disabled = this.page === 0;
    this.next.disabled = this.page >= total - 1;
    this.rows.replaceChildren(...matches.slice(this.page * PAGE_SIZE, (this.page + 1) * PAGE_SIZE).map(frame => {
      const row = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = this.selection.has(frame.id);
      input.addEventListener('change', () => {
        if (input.checked) this.selection.add(frame.id);
        else this.selection.delete(frame.id);
        this.count.textContent = t('Выбрано кадров: {0}', this.selected(this.frames()).length);
      });
      const caption = document.createElement('span');
      caption.textContent = caption.title = frame.display_path || frame.name;
      row.append(input, caption);
      return row;
    }));
  }

  async run() {
    this.result.textContent = '';
    this.warnings.replaceChildren();
    this.download.hidden = true;
    const selected = this.selected(this.frames());
    if (!selected.length) {
      this.result.textContent = t('Выберите хотя бы один кадр.');
      return;
    }
    const mode = this.mode.value;
    const parameters = {
      mode,
      frame_ids: selected.map(frame => frame.id),
      doc_format: document.getElementById('exportDocFormat').value,
      archive_format: mode === 'report' ? this.archive.value : 'zip',
      dataset_format: document.getElementById('exportDatasetFormat').value,
      include_video: document.getElementById('exportIncludeVideo').checked,
    };
    this.submit.disabled = true;
    this.result.textContent = t('Подготовка архива…');
    const format = (mode === 'report' ? parameters.doc_format : parameters.dataset_format).toUpperCase();
    const job = new Task(mode === 'report' ? 'Создаём отчёт' : 'Создаём датасет',
      format + ' · ' + parameters.archive_format.toUpperCase(), t('Готовый архив появится в папке экспорта.'), async () => {
        const response = await sigurmarkApi.post('/api/export/cancel', { job: job.id });
        if (!response.cancelled && job.active) throw new Error(t('Остановка пока недоступна.'));
      });
    job.show();
    try {
      if (!await job.acquire()) {
        this.result.textContent = t('Экспорт отменён');
        return;
      }
      const revision = await this.prepare();
      job.poll('/api/export/progress');
      const data = await sigurmarkApi.post('/api/export', { ...parameters, revision, job: job.id });
      if (data.cancelled) {
        this.result.textContent = t('Экспорт отменён');
        job.finish('Отменено','Экспорт отменён',format);
        return;
      }
      this.result.textContent = t('Архив сохранён в {0}. {1}, кадров: {2}.', data.saved_to, data.archive_format.toUpperCase(), data.exported);
      this.download.href = data.download_url;
      this.download.hidden = false;
      const warnings = data.warnings ?? [];
      for (const message of warnings.slice(0, 100)) {
        const warning = document.createElement('li');
        warning.textContent = message;
        this.warnings.append(warning);
      }
      if (warnings.length > 100) {
        const more = document.createElement('li');
        more.textContent = t('Полный список предупреждений находится в manifest.json внутри архива.');
        this.warnings.append(more);
      }
      const name = data.download_url.split('/').pop();
      const actions = [];
      const api = window.pywebview?.api;
      if (api?.show_archive_folder) actions.push(['Открыть папку', () => api.show_archive_folder(name)]);
      actions.push(['Сохранить как…', async () => {
        if (api?.save_copy) {
          if (await api.save_copy(name)) leaveTask();
        } else {
          const link = document.createElement('a');
          link.href = data.download_url;
          link.download = name;
          link.click();
        }
      }, true]);
      const summary = t('Кадров выгружено · {0} из {1}', data.exported, selected.length) + ' · ' +
        format + ' · ' + (data.bytes / 1048576).toFixed(2) + ' ' + t('МБ');
      const title = warnings.length ? 'Архив готов с предупреждением' : mode === 'report' ? 'Отчёт готов' : 'Датасет готов';
      job.finish(warnings.length ? 'С предупреждением' : 'Готово', title, summary,
        [...warnings.slice(0,4), t('Архив сохранён'), data.saved_to].join('\n'), actions);
    } catch (error) {
      this.result.textContent = error.message || t('Не удалось создать архив.');
      job.finish('Ошибка','Не удалось создать архив', format, this.result.textContent, [
        ['Папки хранения…', () => { leaveTask(); document.getElementById('menuStorage').click(); }],
        ['Повторить', () => { leaveTask(); this.run(); }, true]
      ]);
    } finally {
      this.submit.disabled = false;
    }
  }
}

export { ProjectExport };
