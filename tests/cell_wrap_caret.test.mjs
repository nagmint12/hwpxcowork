import assert from 'node:assert/strict';
import test from 'node:test';
import { HwpDocument } from './helpers/rhwp.mjs';

function wrappedCell(t) {
  const doc = HwpDocument.createEmpty();
  t.after(() => doc.free());
  const { paraIdx, controlIdx } = JSON.parse(doc.createTable(0, 0, 0, 1, 3));
  const cell = [0, paraIdx, controlIdx, 0, 0];
  const path = JSON.stringify([{ controlIndex: controlIdx, cellIndex: 0, cellParaIndex: 0 }]);
  const text = '가나다 라마바 사아자 차카타 파하 '.repeat(2);
  doc.insertTextInCell(...cell, 0, text);
  const { charEnd: wrap, lineCount } = JSON.parse(doc.getLineInfoInCell(...cell, 0));
  assert.ok(lineCount > 1 && wrap > 0 && wrap < text.length - 1, 'fixture must wrap');
  return { doc, cell, paraIdx, path, wrap };
}

for (const route of ['cell', 'path']) {
  test(`${route}: the caret at a soft wrap is drawn before the first character of the new line`, (t) => {
    const { doc, cell, paraIdx, path, wrap } = wrappedCell(t);
    const rect = (offset) => JSON.parse(route === 'cell'
      ? doc.getCursorRectInCell(...cell, offset)
      : doc.getCursorRectByPath(0, paraIdx, path, offset));

    const caret = rect(wrap);

    assert.equal(caret.y, rect(wrap + 1).y);
    assert.ok(caret.x < rect(wrap + 1).x);
    assert.ok(caret.y > rect(wrap - 1).y);
  });

  test(`${route}: moving up from a soft wrap starts at the left of the preceding line`, (t) => {
    const { doc, cell, paraIdx, path, wrap } = wrappedCell(t);

    const result = JSON.parse(route === 'cell'
      ? doc.moveVertical(0, 0, wrap, -1, -1, ...cell.slice(1))
      : doc.moveVerticalByPath(0, paraIdx, path, wrap, -1, -1));

    assert.equal(result.charOffset, 0);
  });
}
