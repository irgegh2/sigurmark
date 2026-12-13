const assert = require('node:assert/strict');
const { test } = require('node:test');

async function editor(scale = 1) {
  const { CanvasEngine } = await import('../src/sigurmark/web/js/canvas.js');
  const box = { id: 'one', type: 'bbox', x: 100, y: 80, width: 240, height: 160 };
  const canvas = { style: {}, getBoundingClientRect: () => ({ left: 50, top: 20 }) };
  const engine = Object.assign(Object.create(CanvasEngine.prototype), {
    canvas, scale, image: {}, imageWidth: 640, imageHeight: 480, panX: -11, panY: 9,
    classes: [{ id: 'test', name: 'Test' }], activeClassId: 'test',
    activeTool: 'bbox', selectedShapeId: box.id, shapes: [box], polygonPoints: [],
    options: { onCursorMove() {}, onShapeSelected() {}, onShapeModified() {} },
    requestRender() {}
  });
  const point = (x, y, altKey = false) => ({
    target: canvas, button: 0, clientX: x * scale + 39, clientY: y * scale + 29, altKey
  });
  function drag(x, y, dx, dy, altKey = false) {
    engine._onMouseMove(point(x, y, altKey));
    const cursor = canvas.style.cursor;
    engine._onMouseDown(point(x, y, altKey));
    engine._onMouseMove(point(x + dx, y + dy, altKey));
    engine._onMouseUp(point(x + dx, y + dy, altKey));
    assert.equal(engine.isEditing, engine.activeTool === 'polygon');
    return cursor;
  }
  return { engine, box, drag };
}

test('all eight handles and all four edges edit the selected box in drawing mode', async () => {
  for (const scale of [0.5, 1, 4]) {
    for (const [x, y, name, cursor] of [
      [100, 80, 'tl', 'nwse'], [220, 80, 'tc', 'ns'], [340, 80, 'tr', 'nesw'],
      [340, 160, 'mr', 'ew'], [340, 240, 'br', 'nwse'], [220, 240, 'bc', 'ns'],
      [100, 240, 'bl', 'nesw'], [100, 160, 'ml', 'ew'],
      [140, 80, 'tc', 'ns'], [340, 120, 'mr', 'ew'],
      [140, 240, 'bc', 'ns'], [100, 120, 'ml', 'ew']
    ]) {
      const { engine, box, drag } = await editor(scale);
      assert.equal(drag(x, y, 20, 15), cursor + '-resize');
      assert.equal(engine.shapes.length, 1);
      assert.equal(engine.selectedShapeId, 'one');
      assert.equal(box.x, name.endsWith('l') ? 120 : 100);
      assert.equal(box.y, name.startsWith('t') ? 95 : 80);
      assert.equal(box.x + box.width, name.endsWith('r') ? 360 : 340);
      assert.equal(box.y + box.height, name.startsWith('b') ? 255 : 240);
    }
  }
});

test('inside moves only the selection, outside and Alt create new boxes', async () => {
  const { engine, box, drag } = await editor();
  assert.equal(drag(180, 130, -110, -90), 'move');
  assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 240, 160]);
  assert.equal(drag(30, 30, 100, 80, true), 'crosshair');
  assert.equal(drag(180, 110, 30, 30), 'crosshair');
  assert.equal(drag(180, 310, 35, 40), 'crosshair');
  assert.equal(engine.shapes.length, 4);
  assert.equal(engine.activeTool, 'bbox');
});

test('grab offset, minimum size, image boundary, tiny boxes and pan take priority', async () => {
  const { engine, box, drag } = await editor();
  drag(344, 110, 10, 12);
  assert.equal(box.width, 250);
  drag(350, 160, 600, 0);
  assert.equal(box.width, 540);
  drag(100, 80, 600, 400);
  assert.deepEqual([box.width, box.height], [4, 4]);
  assert.equal(drag(638, 238, -10, -20), 'move');
  assert.equal(engine.findHit(632, 216).handle, 'tr');
  engine.spacePressed = true;
  drag(632, 216, -10, -12);
  assert.deepEqual([box.x, box.y, box.width, box.height], [626, 216, 4, 4]);
  assert.deepEqual([engine.panX, engine.panY], [-21, -3]);
});

test('selection and polygon tools retain their own behavior', async () => {
  const { engine, box, drag } = await editor();
  engine.activeTool = 'select';
  assert.equal(drag(145, 80, 0, -10), 'ns-resize');
  assert.equal(box.y, 70);
  engine.activeTool = 'polygon';
  drag(100, 70, 0, 0);
  assert.deepEqual(engine.polygonPoints, [{ x: 100, y: 70 }]);
});
