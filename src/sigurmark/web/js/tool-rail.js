// The tooltip lives outside the scrollable class list so long names are never clipped.
export function setupToolRail() {
  const rail = document.querySelector('.sidebar-left');
  const tip = document.getElementById('railTip');
  const creator = document.getElementById('classCreator');
  let owner;
  function hide() {
    if (!owner) return;
    owner.removeAttribute('aria-describedby');
    owner = null;
    tip.hidden = true;
  }
  function show(event) {
    if (!document.body.classList.contains('canvas-expanded') || !creator.hidden) return;
    const button = event.target.closest('.class-item, .tool-btn, .class-add-toggle');
    if (!button || owner === button) return;
    hide();
    owner = button;
    const name = button.querySelector('.class-name,.tool-btn > span')?.textContent || button.getAttribute('aria-label');
    const key = button.dataset.shortcut || button.querySelector('.class-shortcut')?.textContent;
    tip.replaceChildren(document.createTextNode(name));
    if (key) {
      const shortcut = document.createElement('kbd');
      shortcut.textContent = key;
      tip.append(shortcut);
    }
    const rect = button.getBoundingClientRect();
    tip.hidden = false;
    tip.style.left = rect.right + 16 + 'px';
    tip.style.top = Math.max(6, Math.min(innerHeight - tip.offsetHeight - 6, rect.top + (rect.height - tip.offsetHeight) / 2)) + 'px';
    button.setAttribute('aria-describedby', tip.id);
  }
  function leave(event) {
    if (!owner?.contains(event.relatedTarget)) hide();
  }
  rail.addEventListener('pointerover', show);
  rail.addEventListener('focusin', show);
  rail.addEventListener('pointerout', leave);
  rail.addEventListener('focusout', leave);
  rail.addEventListener('scroll', hide, true);
  rail.addEventListener('click', hide);
  window.addEventListener('resize', hide);
  document.addEventListener('pointerdown', event => {
    if (!creator.hidden && document.body.classList.contains('canvas-expanded') &&
        !creator.contains(event.target) && !event.target.closest('#toggleClassCreator')) {
      document.getElementById('toggleClassCreator').click();
    }
  });
  document.addEventListener('railchange', hide);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.code === 'Comma') hide();
  });
}
