import english from './en.js';

let language = 'ru';
const bindings = [];
const originals = new Map(Object.entries(english).map(([key, text]) => [text, key]));

export function t(source, ...values) {
  const pattern = language === 'en' && Object.hasOwn(english, source) ? english[source] : source;
  return values.length ? pattern.replace(/\{(\d+)\}/g, (_, i) => values[i]) : pattern;
}

// Only for UI status messages, never for user-provided data.
export function sourceKey(message) {
  if (language === 'ru') return message;
  return originals.get(message) ?? message;
}

export function setLanguage(next) {
  language = next;
  document.documentElement.lang = next;
  for (const apply of bindings) apply();
  document.dispatchEvent(new Event('languagechange'));
}

// Bind static markup once, before the editor inserts any project names, notes or paths.
export function initLanguage(initial) {
  const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const raw = node.data;
    const key = raw.trim();
    if (Object.hasOwn(english, key)) {
      bindings.push(() => { if (node.isConnected) node.data = raw.replace(key, () => t(key)); });
    }
  }
  for (const name of ['title', 'aria-label', 'alt', 'placeholder']) {
    for (const el of document.querySelectorAll('[' + name + ']')) {
      const key = el.getAttribute(name);
      if (Object.hasOwn(english, key)) bindings.push(() => el.setAttribute(name, t(key)));
    }
  }
  setLanguage(initial);
}
