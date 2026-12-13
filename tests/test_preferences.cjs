const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const web = path.resolve(__dirname, '../src/sigurmark/web');

test('each preference has a control, and each section has a navigation button', async () => {
  const { defaults } = await import('../src/sigurmark/web/js/settings.js');
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8');
  const fields = [...html.matchAll(/data-pref="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual([...fields, 'theme'].sort(), Object.keys(defaults).sort());
  assert.deepEqual([...html.matchAll(/data-choice="([^"]+)"/g)].map(m => m[1]), ['light', 'dark', 'system']);
  const tabs = [...html.matchAll(/data-section="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(tabs).size, 9);
  for (const name of tabs) assert.ok(html.includes('<section id="' + name + 'Settings"'));
});

test('English UI strings preserve data and placeholder numbering', async t => {
  const { default: en } = await import('../src/sigurmark/web/js/en.js');
  const i18n = await import('../src/sigurmark/web/js/i18n.js');
  for (const [source, translated] of Object.entries(en)) {
    const slots = text => (text.match(/\{\d+\}/g) || []).sort();
    assert.deepEqual(slots(source), slots(translated), source);
  }
  global.document = { documentElement: {}, dispatchEvent() {} };
  t.after(() => { i18n.setLanguage('ru'); delete global.document; });
  i18n.setLanguage('en');
  assert.equal(i18n.t('Кадр {0} из {1}', 4, 96), 'Frame 4 of 96');
  assert.equal(i18n.t('Выбрать фигуру «{0}»', 'Кадр {1}'), 'Select shape “Кадр {1}”');
  assert.equal(i18n.t('Пользовательская заметка'), 'Пользовательская заметка');
  assert.equal(i18n.sourceKey('Saved'), 'Сохранено');
  i18n.setLanguage('ru');
  assert.equal(i18n.t('Кадр {0} из {1}', 4, 96), 'Кадр 4 из 96');
});

test('manual zoom survives matching frames only when enabled', async () => {
  const { CanvasEngine } = await import('../src/sigurmark/web/js/canvas.js');
  const image = { naturalWidth: 1200, naturalHeight: 600 };
  let fits = 0;
  const engine = Object.assign(Object.create(CanvasEngine.prototype), {
    fitMode: false, keepZoom: true, cancelGesture() {}, requestRender() {}, fitToScreen() { fits++; }
  });
  engine.setImage(image);
  engine.setImage({ ...image });
  assert.equal(fits, 1);
  engine.setImage({ ...image, naturalWidth: 1100 });
  assert.equal(fits, 2);
  engine.keepZoom = false;
  engine.setImage({ ...image, naturalWidth: 1100 });
  assert.equal(fits, 3);
});
