const assert = require('node:assert/strict');
const { test } = require('node:test');

test('geometry stays within the frame and leaves the original available for undo', async () => {
  const { resizeShape } = await import('../src/sigurmark/web/js/inspector.js');
  const box = { type: 'bbox', x: 30, y: 10, width: 20, height: 15 };
  assert.equal(resizeShape(box, 'xmin', 500, 60, 50).x, 40);
  assert.equal(resizeShape(box, 'height', 80, 60, 50).height, 40);
  assert.equal(box.x, 30);
  const polygon = { type: 'polygon', points: [{x: 0,y: 0}, {x: 40,y: 20}, {x: 20,y: 15}] };
  assert.deepEqual(resizeShape(polygon, 'width', 20, 60, 50).points.map(p => p.x), [0,20,10]);
  assert.deepEqual(polygon.points.map(p => p.x), [0,40,20]);
});

test('opening the saved version keeps the compatible draft downloadable without applying it', async () => {
  const { ProjectPersistence } = await import('../src/sigurmark/web/js/project-persistence.js');
  const draft = { id: 'one', state: { revision: 'v1', pending: { frames: [] } } };
  const saved = { images: [] };
  const api = { request: async path => path.endsWith('draft') ? { drafts: [draft] } : { project: saved, revision: 'v1' } };
  let available;
  const store = new ProjectPersistence(() => saved, () => {}, drafts => { available = drafts; }, api);
  const result = await store.load(async () => false);
  assert.deepEqual(available, [draft]);
  assert.equal(result.project, saved);
  assert.equal(result.recovered, false);
  assert.equal(store.hasPending(), false);
});
