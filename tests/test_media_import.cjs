const assert = require('node:assert/strict');
const { test } = require('node:test');

test('files and folder entries keep their path and media type', async () => {
  const { collectDrop, mediaKind } = await import('../src/sigurmark/web/js/media-import.js');
  const files = [
    { name: 'кадр.jpg', type: '', webkitRelativePath: 'А/кадр.jpg' },
    { name: 'кадр.jpg', type: '', webkitRelativePath: 'Б/кадр.jpg' },
    { name: 'видео.mkv', type: '' },
    { name: 'заметки.txt', type: 'text/plain' },
  ];
  const collected = await collectDrop({ files });
  assert.deepEqual(collected.map(({ name }) => name), ['А/кадр.jpg', 'Б/кадр.jpg', 'видео.mkv', 'заметки.txt']);
  assert.deepEqual(collected.map(({ file }) => mediaKind(file)), ['image', 'image', 'video', null]);
});

test('dropped folders are enumerated across chunks and individual read errors are reported', async () => {
  const { collectDrop } = await import('../src/sigurmark/web/js/media-import.js');
  const good = { fullPath: '/Вложенная/кадр.jpg', isFile: true, file: read => read({ name: 'кадр.jpg' }) };
  const broken = {
    fullPath: '/Вложенная/битый.png', isFile: true,
    file: (_read, fail) => fail(new Error('unreadable'))
  };
  const batches = [[good], [broken], []];
  const entry = {
    fullPath: '/Вложенная', isDirectory: true,
    createReader: () => ({ readEntries: read => read(batches.shift()) })
  };
  const collected = await collectDrop({ items: [{ kind: 'file', webkitGetAsEntry: () => entry }] });
  assert.equal(collected[0].name, 'Вложенная/кадр.jpg');
  assert.equal(collected[1].name, 'Вложенная/битый.png');
  assert.match(collected[1].error, /прочитать/);
});

test('a dropped file uses its File object when WebKit also exposes an entry', async () => {
  const { collectDrop } = await import('../src/sigurmark/web/js/media-import.js');
  const file = { name: 'кадр.jpg', type: 'image/jpeg' };
  const entry = { isFile: true, fullPath: '/кадр.jpg', file: () => assert.fail('Direct File should be used') };
  const collected = await collectDrop({
    files: [file],
    items: [{ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => entry }]
  });
  assert.equal(collected[0].file, file);
});
