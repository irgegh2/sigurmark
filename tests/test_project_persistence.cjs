const assert = require('node:assert/strict');
const { test } = require('node:test');

test('joins edits to the same frame and updates SQLite once', async () => {
  const requests = [];
  let draft;
  const { ProjectPersistence } = await import('../src/sigurmark/web/js/project-persistence.js');
  const api = {
    request: async route => route === '/api/project'
      ? { revision: 'initial', project: { images: [] } }
      : { drafts: [] },
    post: async (_route, body) => { draft = body.state; },
    sendSave: async request => {
      assert.equal(draft.request.data.requestId, request.data.requestId);
      requests.push(request);
      return { revision: 'saved' };
    }
  };
  const persistence = new ProjectPersistence(() => assert.fail('A note edit must not serialize the project'), () => {}, () => {}, api);
  await persistence.load();
  for (let index = 0; index < 20; index++) {
    persistence.schedule({ frameId: 'frame', fields: { user_notes: String(index) } });
  }
  assert.equal(await persistence.flush(), true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/project/changes');
  assert.equal(requests[0].data.frames[0].changes.user_notes, '19');
  assert.equal(draft, null);
});

test('persists frame exclusions, class changes and navigation as one revision', async () => {
  const { ProjectPersistence } = await import('../src/sigurmark/web/js/project-persistence.js');
  const writes = [];
  const api = {
    request: async route => route === '/api/project'
      ? { revision: 'initial', project: { images: [] } }
      : { drafts: [] },
    post: async () => {},
    sendSave: async request => {
      writes.push(request);
      return { revision: 'saved' };
    }
  };
  const persistence = new ProjectPersistence(() => assert.fail('Edits must use frame IDs'), () => {}, () => {}, api);
  await persistence.load();
  persistence.schedule({ frameId: 'first', fields: { user_notes: 'Keep this note' } });
  const palette = { classes: [{ id: 'new', name: 'New' }], activeClassId: 'new' };
  persistence.schedule({
    frames: [{ id: 'first', fields: { excluded: true } }, { id: 'second', fields: { shapes: [] } }],
    palette,
    activeFrameId: 'second'
  });
  assert.equal(await persistence.flush(), true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].url, '/api/project/changes');
  assert.deepEqual(writes[0].data.frames, [
    { id: 'first', changes: { user_notes: 'Keep this note', excluded: true } },
    { id: 'second', changes: { shapes: [] } }
  ]);
  assert.deepEqual(writes[0].data.classes, palette.classes);
  assert.equal(writes[0].data.activeClassId, palette.activeClassId);
  assert.equal(writes[0].data.activeFrameId, 'second');
});

test('continues pending edits after a crash with a lost save acknowledgment', async () => {
  const original = {
    id: 'existing-draft',
    state: {
      revision: 'initial',
      request: { url: '/api/project/changes', data: { requestId: 'committed' } },
      pending: { full: null, frames: [['frame', { user_notes: 'Newer note' }]] }
    }
  };
  const stale = { id: 'unrelated', state: { revision: 'other', pending: original.state.pending } };
  let committed = { revision: 'after-commit', project: { last_request_id: 'committed' } };
  let conflicts;
  const writes = [];
  const { ProjectPersistence } = await import('../src/sigurmark/web/js/project-persistence.js');
  const api = {
    request: async route => route === '/api/project' ? committed : { drafts: [stale, original] },
    post: async () => {},
    sendSave: async request => {
      writes.push(request);
      committed = { revision: 'final', project: { last_request_id: request.data.requestId } };
      return { revision: 'final' };
    }
  };
  const persistence = new ProjectPersistence(() => assert.fail(), () => {}, value => { conflicts = value; }, api);
  assert.equal((await persistence.load()).recovered, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].data.revision, 'after-commit');
  assert.equal(writes[0].data.frames[0].changes.user_notes, 'Newer note');
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].id, stale.id);
});
