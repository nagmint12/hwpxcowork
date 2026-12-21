// [hwpx-cowork] 2026-12-20 S-fill — 빈칸으로 자리를 맞춘 칸 글(날짜·서명 줄)도 좁은 칸 줄 바뀜(cell_wrap)으로 본다.
// 근거: 재시험 19 확약서 날짜 줄(빈칸 70개 + '2027년  2월  10일')이 엔진·한/글 모두 '…10 / 일'로 갈렸는데(V-hangul/v4/r19-wrap.json p48)
// 빈칸 넷 넘게 이어진 글을 통째로 빼던 규칙 때문에 서식 점검에 안 잡혔다. 갈림은 어림 없이 엔진 줄로 본다(쌓임은 그대로 세지 않음).
// 12-18 결과 30개 + 재시험 3개에서 새로 잡힌 것은 이 한 곳뿐(artifacts/conduct-20261219/S-fill/tools/wrap-cand1.log). 글은 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { LayoutChecker } from '../server/layout-check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const TAIL = '   2027년  2월  10일';

/** 한 칸 표: 빈칸 n 개(12pt) + 날짜(10pt), 어절 단위 줄 나눔(한/글 '한글 단위: 어절' — 재시험 19 의 그 문단과 같은 설정) */
function paddedDoc(n) {
  const doc = fin(new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK))));
  doc.insertFinalParagraphsAfter(0, 0, ['가상 표 앞 글']); fin(doc);
  doc.insertTableAfter(0, 1, { rows: [[' '.repeat(n) + TAIL]], headerRows: 0 }); fin(doc);
  const key = doc.tables()[0].key; const ref = key.replace(/#t0$/, '') + '/n0';
  doc.formatRange(ref, { start: 0, end: n, char: { sizePt: 12 } });
  doc.formatRange(ref, { start: n, end: n + [...TAIL].length, char: { sizePt: 10 } }); fin(doc);
  const r = doc.resolve(ref); const pp = /paraPrIDRef="(\d+)"/.exec(r.sec.xml.slice(r.p.start, r.p.start + 300))[1];
  const b = doc.header.block('paraPr', pp);
  doc.header.xml = doc.header.xml.replace(b, b.replace('breakNonLatinWord="BREAK_WORD"', 'breakNonLatinWord="KEEP_WORD"'));
  return { bytes: new Uint8Array(docBytesSync(doc)), key };
}

test('작업자: 빈칸으로 자리를 맞춘 날짜가 낱말 가운데에서 한 자만 넘어가면 cellWraps(split) · 한 줄에 들면·낱말 경계에서 바뀌면 없음', { timeout: 180000 }, async () => {
  const split = paddedDoc(56);   // 엔진 줄: '…2027년  2월  10' / '일'
  const fits = paddedDoc(50);    // 한 줄
  const word = paddedDoc(58);    // '…2월' / '10일' — 낱말 경계(한 자만 넘어간 줄이 없다)
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([{ bytes: split.bytes }, { bytes: fits.bytes }, { bytes: word.bytes }], { sparseBelow: 0.15, waitMs: 120000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [a, b, c] = r.results;
    const hit = (a.cellWraps || []).find((x) => x.ref === split.key);
    assert.ok(hit, `자리 맞춘 날짜 줄: ${JSON.stringify(a.cellWraps)} ${a.cellWrapsError || ''}`);
    assert.equal(hit.kind, 'split'); assert.equal(hit.text, '2027년  2월  10일'); assert.equal(hit.lines, 2); assert.equal(hit.least, 1);
    assert.equal(b.cellWraps, undefined, `한 줄: ${JSON.stringify(b.cellWraps)}`);
    assert.equal(c.cellWraps, undefined, `낱말 경계: ${JSON.stringify(c.cellWraps)}`);
  } finally { await lc.stop(); }
});
