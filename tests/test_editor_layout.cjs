const assert = require('node:assert/strict');
const { test } = require('node:test');

test('dragging a splitter keeps the same backing bitmap and zoom anchor', async t => {
  const { CanvasEngine } = await import('../src/sigurmark/web/js/canvas.js');
  global.window = { devicePixelRatio: 2 };
  t.after(() => { delete global.window; });
  let writes = 0, paints = 0;
  const rect = { width: 900, height: 480 };
  const canvas = new Proxy({
    parentElement: { getBoundingClientRect: () => rect }, style: {}
  }, { set(obj, key, value) {
    if (key === 'width' || key === 'height') writes++;
    obj[key] = value;
    return true;
  } });
  const engine = Object.assign(Object.create(CanvasEngine.prototype), {
    canvas, ctx: { setTransform() {} }, options: { onZoomChange() {} },
    image: {}, imageWidth: 1280, imageHeight: 720, fitMode: true,
    bufferSize: () => ({ width: 1000, height: 620 }),
    render() { paints++; }
  });
  engine.resizeCanvas();
  assert.equal(writes, 2);
  assert.equal(canvas.width, 2000);
  for (let i = 1; i <= 30; i++) {
    rect.width -= 4;
    rect.height += 2;
    engine.resizeCanvas();
    assert.ok(engine.imageWidth * engine.scale <= rect.width);
    assert.ok(engine.imageHeight * engine.scale <= rect.height);
  }
  engine.fitMode = false;
  const center = () => engine.screenToImage(rect.width / 2, rect.height / 2);
  const old = center();
  rect.width += 60;
  engine.resizeCanvas();
  engine.resizeCanvas();
  assert.deepEqual(center(), old);
  assert.equal(paints, 32);
  assert.equal(writes, 2);
});

test('the filmstrip scales both axes, keeps the active frame and skips hidden previews', async () => {
  const { Workspace } = await import('../src/sigurmark/web/js/workspace.js');
  const indices = Array.from({ length: 40 }, (_, i) => i);
  const children = [], sizes = {};
  const timeline = {
    clientWidth: 710, clientHeight: 64, children,
    style: { setProperty(key, value) { sizes[key] = parseFloat(value); } },
    insertBefore(tile, next) {
      if (children.includes(tile)) tile.remove();
      children.splice(next ? children.indexOf(next) : children.length, 0, tile);
    }
  };
  const view = {
    timeline, inEditor: true,
    visibleTimeline: { indices, images: indices.map(id => ({ id: String(id) })), position: 24 },
    createTile(frame) {
      return {
        dataset: { frame: frame.id }, lastElementChild: {},
        setAttribute(name, value) { this[name] = value; },
        remove() { children.splice(children.indexOf(this), 1); }
      };
    }
  };
  const layout = () => Workspace.prototype.layoutThumbnails.call(view);
  layout();
  const width = sizes['--tile-width'];
  timeline.clientHeight = 174;
  layout();
  assert.ok(sizes['--tile-width'] > width);
  assert.equal(sizes['--tile-height'], 174);
  assert.equal(children.length, 2);
  assert.equal(children.find(tile => tile['aria-current'] === 'true').dataset.frame, '24');
  timeline.clientHeight = 0;
  layout();
  assert.equal(children.length, 2);
});
