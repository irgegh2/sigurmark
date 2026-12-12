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
    this.count.textContent = `Выбрано кадров: ${this.selected(frames).length}`;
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
        this.count.textContent = `Выбрано кадров: ${this.selected(this.frames()).length}`;
      });
      row.append(input, document.createTextNode(frame.display_path || frame.name));
      return row;
    }));
  }

  async run() {
    this.result.textContent = '';
    this.warnings.replaceChildren();
    this.download.hidden = true;
    const selected = this.selected(this.frames());
    if (!selected.length) {
      this.result.textContent = 'Выберите хотя бы один кадр.';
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
    this.result.textContent = 'Подготовка архива…';
    try {
      const revision = await this.prepare();
      const data = await sigurmarkApi.post('/api/export', { ...parameters, revision });
      this.result.textContent = `Архив сохранён в ${data.saved_to}. ${data.archive_format.toUpperCase()}, кадров: ${data.exported}.`;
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
        more.textContent = 'Полный список предупреждений находится в manifest.json внутри архива.';
        this.warnings.append(more);
      }
    } catch (error) {
      this.result.textContent = error.message || 'Не удалось создать архив.';
    } finally {
      this.submit.disabled = false;
    }
  }
}

export { ProjectExport };
