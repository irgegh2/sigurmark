import { Task, leaveTask } from './tasks.js';
import { t } from './i18n.js';
const VIDEO_EXTENSIONS = /\.(mp4|mov|avi|mkv|webm|flv|wmv|m4v|mvp|mpeg|mpg|mts|m2ts|3gp)$/i;
const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|bmp)$/i;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/bmp']);

export function mediaKind(file) {
  if (VIDEO_EXTENSIONS.test(file.name)) return 'video';
  if (IMAGE_EXTENSIONS.test(file.name)) return 'image';
  if (file.type.startsWith('video/')) return 'video';
  if (IMAGE_TYPES.has(file.type)) return 'image';
  return null;
}

function readFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function collectEntry(entry, results) {
  const name = entry.fullPath.replace(/^\//, '') || entry.name;
  try {
    if (entry.isFile) {
      results.push({ file: await readFile(entry), name });
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      const entries = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
      if (!entries.length) return;
      for (const child of entries) await collectEntry(child, results);
    }
  } catch {
    results.push({ name, error: t('Не удалось прочитать файл или папку.') });
  }
}

function fileItems(files) {
  return [...files].map(file => ({ file, name: file.webkitRelativePath || file.name }));
}

export async function collectDrop(transfer) {
  const files = fileItems(transfer.files || []);
  const items = [...(transfer.items || [])].filter(item => item.kind === 'file');
  const results = [];
  const entries = items.map(item => ({
    entry: item.webkitGetAsEntry?.(),
    file: item.getAsFile?.(),
  }));
  for (const { entry, file } of entries) {
    if (entry?.isDirectory) await collectEntry(entry, results);
    else if (file) results.push(...fileItems([file]));
    else if (entry?.isFile) await collectEntry(entry, results);
  }
  return results.length ? results : files;
}

class MediaImport {
  constructor({ submit, extract }) {
    this.submit = submit;
    this.dialog = document.getElementById('mediaImportDialog');
    this.dropArea = document.getElementById('mediaDropArea');
    this.canvas = document.querySelector('.canvas-container');
    this.startScreen = document.getElementById('dropzoneOverlay');
    this.status = document.getElementById('mediaImportStatus');
    this.progress = document.getElementById('mediaImportProgress');
    this.results = document.getElementById('mediaImportResults');
    this.added = document.getElementById('mediaAddedFiles');
    this.rejected = document.getElementById('mediaRejectedFiles');
    this.extract = document.getElementById('extractImportedVideo');
    this.busy = false;

    for (const id of ['btnOpenImport', 'btnDropzoneVideo']) {
      document.getElementById(id).addEventListener('click', () => this.open());
    }
    for (const id of ['closeMediaImport', 'finishMediaImport']) {
      document.getElementById(id).addEventListener('click', () => this.dialog.close());
    }
    for (const [buttonId, inputId] of [['chooseMediaFiles', 'mediaFileInput'], ['chooseMediaFolder', 'mediaFolderInput']]) {
      const input = document.getElementById(inputId);
      document.getElementById(buttonId).addEventListener('click', () => input.click());
      input.addEventListener('change', () => {
        const items = fileItems(input.files);
        if (input.webkitdirectory) items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        input.value = '';
        if (items.length) this.run(() => items);
      });
    }
    this.extract.addEventListener('click', () => {
      this.dialog.close();
      extract();
    });
    this.dialog.addEventListener('keydown', event => event.stopPropagation());
    this.dialog.addEventListener('cancel', event => {
      if (this.busy) event.preventDefault();
    });
    window.addEventListener('dragover', event => {
      if (!this.isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = this.busy ? 'none' : 'copy';
      if (!this.busy) this.highlightDrop(true);
    });
    window.addEventListener('dragleave', event => {
      if (!event.relatedTarget) this.highlightDrop(false);
    });
    window.addEventListener('drop', event => {
      if (!this.isFileDrag(event)) return;
      event.preventDefault();
      this.highlightDrop(false);
      this.run(() => collectDrop(event.dataTransfer));
    });
  }

  isFileDrag(event) {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files') || Boolean(event.dataTransfer?.files.length);
  }

  highlightDrop(active) {
    this.canvas.classList.toggle('media-drag-over', active && !this.dialog.open);
    this.startScreen.classList.toggle('media-drag-over', active && !this.dialog.open);
    this.dropArea.classList.toggle('drag-over', active && this.dialog.open);
  }

  open() {
    document.getElementById('finishMediaImport').textContent = this.results.hidden ? t('Отмена') : t('Готово');
    if (this.busy) return this.job.show();
    if (!this.dialog.open) this.dialog.showModal();
  }

  async run(collect) {
    if (this.busy) return;
    this.open();
    this.busy = true;
    const buttons = [...this.dialog.querySelectorAll('button')];
    buttons.forEach(button => { button.disabled = true; });
    this.added.replaceChildren();
    this.rejected.replaceChildren();
    this.extract.hidden = true;
    this.results.hidden = true;
    this.progress.hidden = false;
    this.progress.removeAttribute('value');
    this.status.textContent = t('Чтение списка файлов…');
    const job = this.job = new Task('Добавляем материалы',this.status.textContent,t('Уже добавленные файлы останутся в проекте.'), () => {});
    this.dialog.close();
    job.show();
    try {
      const items = await collect();
      if (!await job.acquire()) return;
      if (!items.length) {
        this.status.textContent = t('В выбранной папке нет файлов.');
        job.finish('Ошибка','Импорт материалов',this.status.textContent);
        return;
      }
      job.summary = items[0].name;
      job.update(0, items.length);
      this.progress.max = items.length;
      this.progress.value = 0;
      this.results.hidden = false;
      document.getElementById('finishMediaImport').textContent = t('Готово');
      const result = await this.submit(items, ({ name, error }, index) => {
        const row = document.createElement('li');
        row.textContent = error ? `${name} — ${error}` : name;
        (error ? this.rejected : this.added).append(row);
        job.update(index + 1, items.length);
        this.progress.value = index + 1;
        this.status.textContent = t('Обработано {0} из {1}', index + 1, items.length);
      }, job);
      this.status.textContent = t('Добавлено {0}, пропущено {1}.', this.added.childElementCount, this.rejected.childElementCount);
      this.extract.hidden = !result.videoAdded;
      if (job.stopping) this.status.textContent = t('Отменено') + ' · ' + this.status.textContent;
      job.finish(job.stopping ? 'Отменено' : this.rejected.childElementCount ? 'С предупреждением' : 'Готово',
        'Импорт материалов', this.status.textContent, [...this.rejected.children].slice(0,10).map(row => row.textContent).join('\n'));
      if (job.visible) {
        leaveTask();
        this.dialog.showModal();
      }
    } catch (error) {
      this.status.textContent = error.message || t('Импорт не завершён.');
      job.finish('Ошибка', 'Импорт не завершён.', this.status.textContent, '',
        [['Повторить', () => { leaveTask(); this.open(); }, true]]);
    } finally {
      buttons.forEach(button => { button.disabled = false; });
      this.progress.hidden = true;
      this.busy = false;
    }
  }
}

export { MediaImport };
