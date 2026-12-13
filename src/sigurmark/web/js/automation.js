import { t } from './i18n.js';
import { sigurmarkApi } from './api.js';

const LABELS = {
  idle: 'Авторазметка не запускалась',
  queued: 'В очереди',
  running: 'Выполняется',
  proposals: 'Есть предложения',
  empty: 'Предложений нет',
  error: 'Ошибка авторазметки',
  reviewed: 'Проверено человеком'
};

function isLegacyProposal(shape) {
  return String(shape.id || '').startsWith('shape_ai_');
}

function frameProposals(frame) {
  if (!frame) return [];
  return [
    ...(frame.automation?.proposals || []),
    ...frame.shapes.filter(isLegacyProposal)
  ];
}

class AutomationReview {
  constructor({ selectedFrame, canEdit, canSubmit, draw, save, confirm, preview }) {
    Object.assign(this, { selectedFrame, canEdit, canSubmit, draw, save, confirm, preview });
    this.pending = new Map();
    this.frameId = null;
    this.singleProposal = null;
    this.previewObserver = null;
    this.badge = document.getElementById('frameReviewBadge');
    this.count = document.getElementById('proposalCount');
    this.selection = new Set();
    this.capabilities = null;
    this.status = document.getElementById('automationStatus');
    this.model = document.getElementById('automationModel');
    this.list = document.getElementById('automationProposals');
    this.accept = document.getElementById('acceptProposals');
    this.reject = document.getElementById('rejectProposals');
    this.reviewed = document.getElementById('markReviewed');
    this.runButton = document.getElementById('btnAiCurrentFrameDossier');
    this.accept.addEventListener('click', () => this.finishSelection(true));
    this.reject.addEventListener('click', () => this.finishSelection(false));
    this.reviewed.addEventListener('click', () => {
      const frame = this.selectedFrame();
      if (!frame || !this.canEdit() || this.pending.has(frame.id)) return;
      this.confirm(frame, [], { ...frame.automation, status: 'reviewed', proposals: [], message: '' }, []);
    });
    this.refresh();
    sigurmarkApi.request('/api/ai/capabilities').then(data => {
      this.capabilities = data;
      this.refresh();
    }).catch(error => {
      this.capabilities = { available: false, message: error.message };
      this.refresh();
    });
  }

  refresh() {
    this.refreshScope?.();
    const frame = this.selectedFrame();
    const id = frame?.id ?? null;
    if (this.frameId !== id) {
      this.frameId = id;
      this.singleProposal = null;
      this.selection.clear();
    }
    const phase = this.pending.get(id);
    const saved = frame?.automation;
    const proposals = frameProposals(frame);
    const hasLegacy = proposals.some(isLegacyProposal);
    const liveIds = new Set(proposals.map(proposal => proposal.id));
    this.selection = new Set([...this.selection].filter(identity => liveIds.has(identity)));
    if (proposals.length === 1 && this.singleProposal !== proposals[0].id) {
      this.singleProposal = proposals[0].id;
      this.selection.add(this.singleProposal);
    }
    const status = phase || saved?.status || (hasLegacy ? 'proposals' : 'idle');
    this.status.textContent = frame ? t(LABELS[status] || LABELS.idle) : t('Выберите кадр');
    this.status.hidden = status === 'proposals' && proposals.length > 0;
    this.runButton.textContent = status === 'error' ? t('Повторить') : t('Запустить авторазметку');
    if (frame && status === 'idle' && this.capabilities?.available) this.status.textContent = t('Готово к запуску');
    this.badge.hidden = !frame;
    this.badge.textContent = status === 'reviewed' ? t('Проверено') : proposals.length ? t('На проверку') : '';
    if (!this.badge.textContent) this.badge.hidden = true;
    this.count.textContent = proposals.length || '';
    this.accept.hidden = this.reject.hidden = proposals.length === 0;
    this.runButton.hidden = proposals.length > 0;
    const model = saved?.model || this.capabilities?.model;
    const version = model?.version ?? '';
    const description = model ? [model.source, version.replace(/^sha256:(.{12}).+$/, 'SHA-256 $1')].filter(Boolean).join(' · ') : '';
    const message = t(saved?.message || this.capabilities?.message);
    this.model.textContent = [description, hasLegacy ? t('Есть предложения из старого проекта') : '', message]
      .filter(Boolean).join(' · ');
    const info = {
      queued: t('Перед этим кадром в очереди · {0}', [...this.pending.keys()].indexOf(id)),
      running: t('Можно продолжать ручную разметку.'),
      empty: t('Кадр можно проверить вручную и отметить проверенным.'),
      reviewed: t('Фигуры доступны во вкладке «Объекты».'),
      error: message || t('Существующая разметка и заметки сохранены.')
    };
    if (info[status]) this.model.textContent = info[status];
    this.model.title = description;
    this.model.hidden = proposals.length > 0 && !saved?.message;
    this.runButton.disabled = !frame || !this.capabilities?.available || this.pending.size > 0;
    this.reviewed.disabled = !frame || Boolean(phase) || proposals.length > 0 || saved?.status === 'reviewed';
    this.previewObserver?.disconnect();
    const pending = new WeakMap();
    this.previewObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const { image, proposal, observer } = pending.get(entry.target);
        if (observer !== this.previewObserver) return;
        const crop = this.preview(proposal);
        if (crop) image.src = crop;
        else image.hidden = true;
        observer.unobserve(entry.target);
      }
    }, { root: this.list });
    this.list.replaceChildren(...proposals.map(proposal => {
      const item = document.createElement('label');
      item.className = 'proposal-item';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = this.selection.has(proposal.id);
      input.disabled = Boolean(phase);
      input.addEventListener('change', () => {
        if (input.checked) this.selection.add(proposal.id);
        else this.selection.delete(proposal.id);
        this.updateSelection(proposals, phase);
      });
      const title = proposal.className || proposal.label || t('Объект');
      input.setAttribute('aria-label', t('Выбрать предложение «{0}»', title));
      const image = new Image();
      image.className = 'proposal-image';
      image.alt = '';
      const name = document.createElement('span');
      name.className = 'proposal-name';
      name.textContent = title;
      if (Number.isFinite(proposal.confidence)) {
        name.title = t('Оценка модели {0}%', Math.round(proposal.confidence * 100));
      }
      item.append(input, image, name);
      pending.set(item, { image, proposal, observer: this.previewObserver });
      this.previewObserver.observe(item);
      return item;
    }));
    this.updateSelection(proposals, phase);
  }

  updateSelection(proposals, phase) {
    this.accept.disabled = this.reject.disabled = !this.selection.size || Boolean(phase);
    this.draw(proposals, this.selection);
  }

  finishSelection(accept) {
    const frame = this.selectedFrame();
    if (!frame || !this.canEdit() || this.pending.has(frame.id)) return;
    const available = frameProposals(frame);
    const selected = available.filter(proposal => this.selection.has(proposal.id));
    if (!selected.length) return;
    const remaining = available.filter(proposal => !this.selection.has(proposal.id));
    const proposals = remaining.filter(proposal => !isLegacyProposal(proposal));
    const legacy = selected.filter(isLegacyProposal).map(proposal => proposal.id);
    this.selection.clear();
    this.confirm(frame, accept ? selected : [], {
      ...frame.automation, proposals, status: remaining.length ? 'proposals' : 'reviewed'
    }, legacy);
  }

  async run(frames, isCurrent, flush, job) {
    if (!this.capabilities?.available) throw new Error(this.capabilities?.message || t('Модель ещё проверяется.'));
    if (this.pending.size) throw new Error(t('Авторазметка уже выполняется.'));
    if (!frames.length) throw new Error(t('Выберите доступный кадр.'));
    for (const frame of frames) this.pending.set(frame.id, 'queued');
    this.refresh();
    let results = 0, errors = 0;
    try {
      for (const frame of frames) {
        if (job?.stopping) break;
        try {
          if (!isCurrent(frame) || frame.excluded) continue;
          if (!this.canSubmit() || !await flush()) throw new Error(t('Сначала завершите сохранение проекта.'));
          const geometry = frame.shapes;
          this.pending.set(frame.id, 'running');
          this.refresh();
          let state;
          try {
            const response = await sigurmarkApi.post('/api/ai/proposals', { frame_id: frame.id });
            if (response.frame_id !== frame.id || typeof response.frame_version !== 'string'
                || !Array.isArray(response.proposals)) throw new Error(t('Некорректный ответ модели.'));
            state = { status: response.proposals.length ? 'proposals' : 'empty',
              proposals: response.proposals, model: response.model, source_version: response.frame_version };
          } catch (error) {
            if (error.status === 409) continue;
            errors++;
            state = { status: 'error', message: error.message, proposals: frame.automation?.proposals || [],
              model: frame.automation?.model || this.capabilities?.model };
          }
          if (isCurrent(frame) && !frame.excluded && frame.shapes === geometry && this.canSubmit()) {
            this.save(frame, state);
            if (state.status !== 'error') results++;
          }
        } finally {
          this.pending.delete(frame.id);
          job?.update(frames.length - this.pending.size, frames.length);
          this.refresh();
        }
      }
      return { results, errors, skipped: frames.length - results - errors };
    } finally {
      this.pending.clear();
      this.refresh();
    }
  }
}

export { AutomationReview, isLegacyProposal };
