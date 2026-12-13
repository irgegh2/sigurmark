import { t } from './i18n.js';
const key = 'sigurmark.panelSizes';

export function setupPanels(engine) {
  const workspace = document.getElementById('editorWorkspace');
  const handles = [...workspace.querySelectorAll('.splitter')];
  let sizes = {};
  try { sizes = JSON.parse(localStorage.getItem(key)) || {}; } catch { /* use defaults */ }
  const limits = { left: [172, 360], right: [252, 520], bottom: [78, 300] };
  // Reserve the largest visible area once per window size, independent of divider positions.
  engine.bufferSize = () => ({
    width: workspace.clientWidth - limits.left[0] - limits.right[0],
    height: workspace.clientHeight - limits.bottom[0]
  });
  const timeline = workspace.querySelector('.video-timeline-bar');
  const measure = name => name === 'bottom' ? timeline.offsetHeight
    : workspace.querySelector('.sidebar-' + name).offsetWidth;

  function layout(changed) {
    if (!workspace.clientWidth) return;
    const available = workspace.clientWidth - 360;
    const widths = {};
    for (const name of ['left', 'right', 'bottom']) {
      const [min, max] = limits[name];
      const prop = '--panel-' + name;
      if (!Number.isFinite(sizes[name])) workspace.style.removeProperty(prop);
      const preferred = Number.isFinite(sizes[name]) ? sizes[name] : measure(name);
      const bound = name === 'bottom' ? Math.min(max, workspace.clientHeight - 260) : max;
      widths[name] = Math.max(min, Math.min(preferred, bound));
    }
    for (const name of changed === 'left' ? ['left', 'right'] : ['right', 'left']) {
      widths[name] = Math.max(limits[name][0], widths[name] - Math.max(0, widths.left + widths.right - available));
    }
    for (const handle of handles) {
      const name = handle.dataset.panel;
      if (Number.isFinite(sizes[name])) workspace.style.setProperty('--panel-' + name, widths[name] + 'px');
      handle.setAttribute('aria-valuenow', widths[name]);
      handle.setAttribute('aria-valuemin', limits[name][0]);
      handle.setAttribute('aria-valuemax', limits[name][1]);
    }
  }

  function save() {
    try { localStorage.setItem(key, JSON.stringify(sizes)); } catch { /* session only */ }
  }

  for (const handle of handles) {
    const name = handle.dataset.panel;
    const vertical = name === 'bottom';
    const direction = name === 'left' ? 1 : -1;
    const axis = vertical ? 'clientY' : 'clientX';
    handle.title = t('Потяните границу. Двойной щелчок вернёт исходный размер.');
    let start, size;
    handle.onpointerdown = event => {
      if (event.button !== 0) return;
      start = event[axis];
      size = measure(name);
      handle.setPointerCapture(event.pointerId);
    };
    handle.onpointermove = event => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      sizes[name] = Math.round(size + direction * (event[axis] - start));
      layout(name);
    };
    handle.onlostpointercapture = () => {
      sizes[name] = measure(name);
      save();
    };
    handle.ondblclick = () => {
      delete sizes[name];
      layout();
      save();
    };
    handle.onkeydown = event => {
      const delta = vertical ? { ArrowDown: 1, ArrowUp: -1 } : { ArrowLeft: -1, ArrowRight: 1 };
      if (!(event.key in delta)) return;
      event.preventDefault();
      event.stopPropagation();
      sizes[name] = measure(name) + delta[event.key] * direction * 10;
      layout(name);
      sizes[name] = measure(name);
      save();
    };
  }
  document.getElementById('resetPanels').onclick = () => { sizes = {}; layout(); save(); };
  new ResizeObserver(() => layout()).observe(workspace);
  new ResizeObserver(() => {
    timeline.classList.toggle('compact', timeline.offsetHeight < 123);
  }).observe(timeline);
}
