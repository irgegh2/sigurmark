import { t } from './i18n.js';
import { sigurmarkApi } from './api.js';

class ProjectPersistence {
  constructor(snapshot, onStatus, onConflicts, api = sigurmarkApi) {
    this.api = api;
    this.snapshot = snapshot;
    this.onStatus = onStatus;
    this.onConflicts = onConflicts;
    this.revision = null;
    this.enabled = false;
    this.pending = null;
    this.failedRequest = null;
    this.timer = null;
    this.inFlight = null;
    this.draftId = crypto.randomUUID();
    this.journalTask = null;
    this.journalDirty = false;
    this.journalPresent = false;
  }

  async load(chooseDraft) {
    this.enabled = false;
    let [data, { drafts }] = await Promise.all([
      this.api.request('/api/project'),
      this.api.request('/api/project/draft')
    ]);
    this.adopt(data.revision);
    let recoverable = drafts.find(({ state }) => state.revision === data.revision ||
      (state.request && state.request.data.requestId === data.project?.last_request_id));
    if (recoverable && chooseDraft && !(await chooseDraft(recoverable))) recoverable = null;
    this.onConflicts(drafts.filter(draft => draft !== recoverable));
    if (recoverable) {
      this.draftId = recoverable.id;
      this.journalPresent = true;
      const { request, pending } = recoverable.state;
      this.failedRequest = request && request.data.requestId !== data.project?.last_request_id ? request : null;
      this.pending = pending && { ...pending, frames: new Map(pending.frames) };
      this.onStatus(t('Восстановление последних правок…'));
      if (!(await this.writePending())) throw new Error(t('Не удалось восстановить последние правки. Повторите сохранение.'));
      data = await this.api.request('/api/project');
      this.adopt(data.revision);
    }
    this.enabled = true;
    return { project: data.project, recovered: Boolean(recoverable) };
  }

  adopt(revision) {
    this.revision = revision;
  }

  hasPending() {
    return this.pending !== null || this.failedRequest !== null || this.inFlight !== null;
  }

  schedule(change) {
    if (!this.enabled) return;
    const pending = this.pending ??= { full: null, frames: new Map() };
    if (!change || (this.revision === null && !this.failedRequest)) {
      pending.full = structuredClone(this.snapshot());
      pending.frames.clear();
      delete pending.activeFrameId;
      delete pending.palette;
    } else {
      const frames = change.frameId ? [{ id: change.frameId, fields: change.fields }] : change.frames || [];
      for (const { id, fields } of frames) {
        pending.frames.set(id, { ...pending.frames.get(id), ...fields });
      }
      if ('activeFrameId' in change) pending.activeFrameId = change.activeFrameId;
      if (change.palette) pending.palette = change.palette;
    }
    this.onStatus(t('Сохранение…'));
    this.updateJournal();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.saveDelay ?? 250);
  }

  updateJournal() {
    this.journalDirty = true;
    this.journalTask ??= this.writeJournal().finally(() => { this.journalTask = null; });
    return this.journalTask;
  }

  async writeJournal() {
    while (this.journalDirty) {
      this.journalDirty = false;
      const pending = this.pending && { ...this.pending, frames: [...this.pending.frames] };
      const state = pending || this.failedRequest
        ? { revision: this.revision, request: this.failedRequest, pending, updated: Date.now() }
        : null;
      if (!state && !this.journalPresent) continue;
      if (state) this.journalPresent = true;
      try {
        await this.api.post('/api/project/draft', { id: this.draftId, state }, 3000);
        this.journalPresent = Boolean(state);
      } catch {
        if (state) this.onStatus(t('Черновик не записался. Сохранение проекта ещё не подтверждено.'));
      }
    }
  }

  flush() {
    clearTimeout(this.timer);
    if (!this.enabled) return Promise.resolve(!this.hasPending());
    if (this.inFlight) return this.inFlight;
    this.inFlight = this.writePending().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  async writePending() {
    do {
      while (this.failedRequest || this.pending) {
        try {
          if (!this.failedRequest) {
            this.failedRequest = this.prepareRequest(this.pending);
            this.pending = null;
          }
          await this.updateJournal();
          await this.send(this.failedRequest);
          this.failedRequest = null;
        } catch (error) {
          this.onStatus(error.message || t('Не удалось сохранить правки.'), true);
          return false;
        }
      }
      if (this.journalPresent) await this.updateJournal();
    } while (this.pending);
    this.onStatus(t('Сохранено'));
    return true;
  }

  prepareRequest({ full, frames, activeFrameId, palette }) {
    const details = full ? {
      ...full,
      ...palette,
      images: full.images.map(frame => frames.has(frame.id) ? { ...frame, ...frames.get(frame.id) } : frame),
      activeFrameId: activeFrameId === undefined ? full.activeFrameId : activeFrameId
    } : {
      ...palette,
      frames: Array.from(frames, ([id, changes]) => ({ id, changes })),
      activeFrameId
    };
    return {
      url: full ? '/api/save_annotations' : '/api/project/changes',
      data: { ...details, revision: this.revision, requestId: crypto.randomUUID() }
    };
  }

  async send(request) {
    let lastError;
    for (const delay of [0, 250, 750]) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        const data = await this.api.sendSave(request);
        if (typeof data.revision !== 'string') throw new Error(t('Сервер не подтвердил сохранение.'));
        this.adopt(data.revision);
        return;
      } catch (error) {
        if (error.status && error.status < 500) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }
}

export { ProjectPersistence };
