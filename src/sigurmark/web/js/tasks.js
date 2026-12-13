import { t } from './i18n.js';
import { sigurmarkApi } from './api.js';

const byId = id => document.getElementById(id);
const history = [];
let focused;
const queue = [];
let owner;

function next() {
  if (owner || !queue.length) return;
  const entry = queue.shift();
  owner = entry.job;
  owner.state = 'В работе';
  owner.refresh();
  entry.resolve(true);
}

function renderTasks() {
  const list = byId('taskRows');
  if (!history.length) list.textContent = t('Задач пока нет');
  else list.replaceChildren(...history.map(job => {
    const row = document.createElement('button');
    const title = document.createElement('strong');
    const description = document.createElement('span');
    title.textContent = t(job.name);
    description.textContent = [t(job.state), job.progress || job.summary].filter(Boolean).join(' · ');
    row.dataset.state = job.state;
    row.append(title, description);
    row.onclick = () => job.show();
    return row;
  }));
}

export function setupTasks() {
  byId('btnTasks').onclick = () => {
    renderTasks();
    byId('taskCenter').showModal();
  };
  byId('startTasks').onclick = byId('runningTasks').onclick = () => byId('btnTasks').click();
  document.addEventListener('languagechange',() => {
    renderTasks();
    if (history.length) history[0].refresh();
  });
}

export class Task {
  constructor(name, summary, message, cancel = null) {
    const labels = {
      'Создаём отчёт': 'Экспорт отчёта', 'Создаём датасет': 'Экспорт датасета',
      'Добавляем материалы': 'Импорт материалов', 'Извлекаем кадры': 'Извлечение кадров'
    };
    Object.assign(this, { name: labels[name] || name, title: name, summary, message, cancel, actions: [], state: 'В работе' });
    this.id = crypto.randomUUID();
    history.unshift(this);
    if (history.length > 40) {
      const oldest = history.findLastIndex(task => !task.active);
      if (oldest >= 0) history.splice(oldest,1);
    }
    this.refresh();
  }

  get visible() { return focused === this && byId('taskDetail').open; }
  get active() { return this.state === 'В работе' || this.state === 'В очереди'; }

  acquire() {
    return new Promise(resolve => {
      queue.push({ job: this, resolve });
      if (owner) {
        this.state = 'В очереди';
        this.refresh();
      }
      next();
    });
  }

  dequeue() {
    const index = queue.findIndex(entry => entry.job === this);
    if (index === -1) return;
    queue.splice(index, 1)[0].resolve(false);
    this.finish('Отменено', 'Отменено', t('Задача снята с очереди.'));
  }

  show() {
    focused = this;
    byId('taskError').textContent = '';
    this.render();
    if (!byId('taskDetail').open) byId('taskDetail').showModal();
  }

  refresh() {
    if (byId('taskCenter').open) renderTasks();
    if (focused === this && byId('taskDetail').open) this.render();
    const count = history.filter(task => task.active).length;
    byId('btnTasks').textContent = t('Фоновые задачи') + (count ? ' · ' + count : '');
    byId('runningTasks').hidden = !count;
    byId('runningTasks').textContent = t('Задачи · {0}', count);
    byId('startTasks').hidden = false;
  }

  render() {
    const dialog = byId('taskDetail');
    const waiting = this.state === 'В очереди';
    byId('taskDetailTitle').textContent = waiting ? t('В очереди') + ' · ' + t(this.title) : t(this.title);
    byId('taskSummary').textContent = [this.summary, this.progress].filter(Boolean).join(' · ');
    const bar = byId('taskBar');
    bar.hidden = waiting || !this.active;
    if (this.total) {
      bar.max = this.total;
      bar.value = this.done;
    } else bar.removeAttribute('value');
    const message = byId('taskMessage');
    message.textContent = this.message;
    message.dataset.tone = this.state;
    message.hidden = !this.message;
    const footer = dialog.querySelector('.modal-footer');
    const key = this.id + this.state + this.stopping + document.documentElement.lang;
    if (footer.dataset.view === key) return;
    byId('taskError').textContent = '';
    footer.dataset.view = key;
    footer.replaceChildren();
    const add = (title, run, primary = false) => {
      const button = document.createElement('button');
      button.className = 'btn ' + (primary ? 'btn-primary' : 'btn-secondary');
      button.textContent = t(title);
      button.onclick = async () => {
        button.disabled = true;
        try { await run(); }
        catch (error) { byId('taskError').textContent = error.message || t('Не удалось выполнить действие.'); }
        finally { button.disabled = false; }
      };
      footer.append(button);
      return button;
    };
    if (waiting) add('Снять с очереди', () => this.dequeue());
    else if (this.active && this.cancel) {
      const button = add(this.stopping ? 'Останавливаем…' : 'Остановить', async () => {
        await this.cancel();
        this.stopping = true;
        this.refresh();
      });
      button.disabled = !!this.stopping;
    }
    add(this.active ? 'Свернуть' : 'Закрыть', () => dialog.close(), !this.actions.length);
    for (const [label, run, primary] of this.actions) add(label, run, primary);
  }

  update(done, total) {
    if (!this.active || !total || (done === this.done && total === this.total)) return;
    this.done = done;
    this.total = total;
    this.progress = t('{0} из {1} · {2}%', done,total,Math.floor(done / total * 100));
    this.refresh();
  }

  async poll(path) {
    if (!this.active) return;
    try {
      const { done, total } = await sigurmarkApi.request(path,{cache:'no-store'});
      this.update(done,total);
    } catch { /* The main request reports failures. */ }
    if (this.active) this.timer = setTimeout(() => this.poll(path),250);
  }

  finish(state, title, summary, message = '', actions = []) {
    clearTimeout(this.timer);
    if (owner === this) {
      owner = null;
      queueMicrotask(next);
    }
    Object.assign(this, { state, title, summary, message, actions, progress: '', cancel: null });
    this.refresh();
  }
}

export function leaveTask() {
  byId('taskDetail').close();
  byId('taskCenter').close();
}
