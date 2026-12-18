// [hwpx-cowork] 서식 명령·후속 입력·이력이 같은 구역/문단 좌표와 순서를 사용해야 한다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
const engine = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
globalThis.measureTextWidth ??= (_font, text) => Array.from(text).length * 10;
engine.initSync({ module: fs.readFileSync(path.join(pkg, 'rhwp_bg.wasm')) });

test('전체 서식을 펼치기 전 입력, Undo/Redo, 다구역 저장과 변경 원장을 보존한다', () => {
  const source = fs.readFileSync(path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx'));
  const doc = new engine.HwpDocument(source);
  let reloaded;
  let history;
  try {
    const prop = (d, s, p, offset) => JSON.parse(d.getCharPropertiesAt(s, p, offset)).fontSize;
    const lastSec = doc.getSectionCount() - 1;
    const lastPara = doc.getParagraphCount(lastSec) - 1;
    const until = doc.getParagraphLength(lastSec, lastPara);
    const section = 1;
    const para = 14;
    const page = JSON.parse(doc.getCursorRect(section, para, 1)).pageIndex;
    const initial = prop(doc, section, para, 1);
    const size = initial === 1400 ? 1600 : 1400;
    assert.ok(lastSec >= section && doc.getParagraphLength(section, para) >= 2);
    const total = Array.from({ length: lastSec + 1 }, (_, s) => doc.getParagraphCount(s)).reduce((a, b) => a + b, 0);
    doc.setTypesetTailDeferral(true);
    history = doc.applyBodyRangeFormat(0, 0, 0, lastSec, lastPara, until, JSON.stringify({ fontSize: size }), page, false);
    assert.equal(doc.bodyRangeSourcePending(), true);
    const visits = () => JSON.parse(doc.typesetResumeStats()).rangeFormatVisits;
    assert.ok(visits() > 0 && visits() < total, '명령 반환 전에 전체 문단을 방문했다');
    assert.equal(prop(doc, section, para, 1), size);
    doc.replaceText(section, para, 1, 0, '한');
    assert.equal(prop(doc, section, para, 1), size);
    // 입력을 먼저 취소한다. 뒤쪽 서식 작업이 미완인 상태에서 원래 명령을 뒤집는다.
    doc.replaceText(section, para, 1, 1, '');
    doc.swapBodyRangeFormat(history, page);
    assert.equal(prop(doc, section, para, 1), initial);
    doc.swapBodyRangeFormat(history, page);
    assert.equal(prop(doc, section, para, 1), size);
    const events = JSON.parse(doc.getEventLog()).events;
    const key = events.findIndex(e => e.type === 'TextInserted' && e.section === section && e.para === para);
    assert.ok(key > 0);
    const before = events.slice(0, key).filter(e => e.type === 'CharFormatChanged');
    assert.ok(before.length > 0);
    assert.equal(new Set(before.map(e => [e.section, e.para].join('/'))).size, before.length);
    assert.deepEqual(before.map(e => [e.section, e.para]), before.map(e => [e.section, e.para]).sort(([s, p], [t, q]) => s - t || p - q));
    reloaded = new engine.HwpDocument(doc.exportHwpx());
    assert.equal(prop(reloaded, section, para, 1), size);
    assert.equal(reloaded.getParagraphLength(section, para), doc.getParagraphLength(section, para));
  } finally {
    reloaded?.free();
    history?.free();
    doc.free();
  }
});
