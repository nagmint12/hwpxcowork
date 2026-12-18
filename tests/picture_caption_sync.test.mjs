// node --test tests/picture_caption_sync.test.mjs — 편집기에서 그림 캡션을 넣고(0 → 1)·지우고(1 → 0)·캡션 안에서 Enter(1 → 2)한 것이 공유 문서에 실리는가(2026-11-27).
//  종전: diffDocs 가 '그림 캡션 문단 수가 바뀌어 … 캡션 글은 반영되지 않습니다'(unsupported)로 버리고 copyObjectsFrom(patchPicture)은 있던 캡션의 속성만 옮겨,
//  실시간 저장 응답이 clean:false → 편집기가 서버 판으로 다시 열리며 넣은 캡션이 사라지고 이어 친 글이 본문에 들어갔다(운영 보고 — 화면 재현
//  artifacts/product-20261127/ui_caption_probe.py).
//  1) 엔진: diffDocs 덩어리('그림 캡션 넣음/지움/문단 a → b', unsupported 없음) → copyObjectsFrom → 서버 문서 캡션 = 편집기, 그림의 다른 속성·id·그림 파일은 그대로,
//     캡션 문단의 글자·문단 모양 번호는 서버 문서 머리에 있는 것, 옮긴 뒤 차이 0. 캡션 글만 고친 것(1 → 1)은 종전대로 글 덩어리(캡션을 통째로 덮지 않음)
//  2) 변경 추적 문서(copyObjectsTracked)도 캡션을 옮긴다
//  3) 실시간 밀어 넣기(PUT /live — 임시 서버): unsupported 0·clean(다시 열지 않음)·한글로 저장에 캡션, 그새 다른 사람이 고친 본문 글은 남는다
// 문서는 모두 지어낸 것(빈 문서 + 단색 PNG). 진짜 data/·config.json 은 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { HwpxDoc, diffDocs } from '../engine/doc.js';
import { sameBodyTexts } from '../server/live.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';

const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

function png() {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.from([0, 200, 80, 80, 200, 80, 80]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat([row, row]))), chunk('IEND', Buffer.alloc(0))]);
}
const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const sectionXml = async (bytes) => (await JSZip.loadAsync(bytes)).file('Contents/section0.xml').async('string');
const headerXml = async (bytes) => (await JSZip.loadAsync(bytes)).file('Contents/header.xml').async('string');
/** 편집기 '캡션 넣기'(insert:caption-toggle)가 넘기는 값 그대로 */
const PIC_CAPTION = { hasCaption: true, captionDirection: 'Bottom', captionVertAlign: 'Top', captionWidth: Math.round(30 * 283.46), captionSpacing: Math.round(3 * 283.46), captionIncludeMargin: false };

/** 지어낸 문서: s0/p0 글 · s0/p1 글자처럼 그림 + 글 · s0/p2 글. 그림은 (0, 1, 0) */
function baseDoc({ caption = null } = {}) {
  const d = mod.HwpDocument.createEmpty(); d.createBlankDocument();
  d.insertText(0, 0, 0, '첫 문단 글');
  d.splitParagraph(0, 0, 6);
  const r = JSON.parse(d.insertPicture(0, 1, 0, '', png(), 12000, 9000, 2, 2, 'png', '', undefined, undefined));
  assert.deepEqual([r.paraIdx, r.controlIdx], [1, 0]);
  d.setPictureProperties(0, 1, 0, JSON.stringify({ treatAsChar: true }));
  d.insertText(0, 1, 1, ' 그림 뒤 글');
  d.splitParagraph(0, 1, d.getParagraphLength(0, 1));
  d.insertText(0, 2, 0, '끝 문단 글');
  if (caption != null) {
    const c = JSON.parse(d.setPictureProperties(0, 1, 0, JSON.stringify(PIC_CAPTION)));
    d.insertTextInCell(0, 1, 0, 0, 0, c.captionCharOffset, caption);
  }
  return Buffer.from(d.exportHwpx());
}
/** 편집기에서 할 일 */
const EDITS = {
  insert: (d) => { const c = JSON.parse(d.setPictureProperties(0, 1, 0, JSON.stringify(PIC_CAPTION))); d.insertTextInCell(0, 1, 0, 0, 0, c.captionCharOffset, '설명'); },
  remove: (d) => d.setPictureProperties(0, 1, 0, JSON.stringify({ hasCaption: false })),
  split: (d) => d.splitParagraphInCell(0, 1, 0, 0, 0, 2),
  text: (d) => d.insertTextInCell(0, 1, 0, 0, 0, d.getCellParagraphLength(0, 1, 0, 0, 0), '덧붙임'),
};
function edited(bytes, kind) { const d = open(bytes); EDITS[kind](d); return Buffer.from(d.exportHwpx()); }
/** 첫 그림의 캡션: null(없음) | 문단마다 글(자동 번호 부호 자리는 빈칸) */
function caption(xml) {
  const i = xml.indexOf('<hp:pic'); const pic = xml.slice(i, xml.indexOf('</hp:pic>', i));
  const c = /<hp:caption\b[\s\S]*?<\/hp:caption>/.exec(pic);
  if (!c) return null;
  return [...c[0].matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)].map((m) => [...m[0].matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((x) => x[1]).join(''));
}
const firstPicOpen = (xml) => (/<hp:pic\b[^>]*>/.exec(xml) || [''])[0];

for (const [name, from, kind, note, want] of [
  ['캡션 넣기(0 → 1)', null, 'insert', '그림 캡션 넣음', ['그림  설명']],
  ['캡션 지우기(1 → 0)', '설명', 'remove', '그림 캡션 지움', null],
  ['캡션 안 Enter(1 → 2)', '설명', 'split', '그림 캡션 문단 1 → 2', ['그림', '  설명']],
]) {
  test(`엔진: ${name} → object 덩어리 '${note}' → 서버 문서 캡션 = 편집기, 그림의 다른 속성은 그대로`, async () => {
    const bytes = baseDoc({ caption: from });
    const head = edited(bytes, kind);
    assert.deepEqual(caption(await sectionXml(head)), want, '편집기 내보내기의 캡션');
    const server = await HwpxDoc.load(bytes); const H = await HwpxDoc.load(head);
    const before = server._objectInfo('s0/p1').pics[0];
    const openBefore = firstPicOpen(await sectionXml(await server.save()));
    const d = await diffDocs(server, H);
    assert.deepEqual(d.unsupported, [], '반영 안 되는 변경 없음(종전: 그림 캡션 문단 수가 바뀌어 … 반영되지 않습니다)');
    assert.deepEqual(d.hunks.map((h) => [h.type, h.ref, h.objectSummary]), [['object', 's0/p1', note]]);
    assert.ok(server.copyObjectsFrom(H, d.hunks[0].headRef, d.hunks[0].ref));
    const xml = await sectionXml(await server.save());
    assert.deepEqual(caption(xml), want, '서버 문서 캡션');
    const after = server._objectInfo('s0/p1').pics[0];
    assert.equal(after.more, before.more, '캡션 말고 그림 요소 전체 지문(선·효과·설명 등) 그대로');
    assert.deepEqual({ ...after.props, cap: null }, { ...before.props, cap: null }, '그림 속성(크기·배치·여백 등) 그대로');
    assert.equal(after.key, before.key, '그림 파일 그대로');
    assert.equal(firstPicOpen(xml), openBefore, '그림 여는 태그(id·instid 등) 그대로');
    assert.equal(await server.text('s0/p1'), await H.text('s0/p1'), '본문 글 그대로');
    assert.equal((await diffDocs(server, H)).hunks.length, 0, '옮긴 뒤 차이 없음');
    assert.ok(sameBodyTexts(server, H), '실시간 반영 clean 판정(본문·중첩 글·개체 지문)이 같다 — 편집기를 다시 열지 않는다');
    if (want) {
      // 캡션 문단의 글자·문단 모양 번호는 서버 문서 머리에 있는 정의
      const hdr = await headerXml(await server.save());
      const cap = /<hp:caption\b[\s\S]*?<\/hp:caption>/.exec(xml)[0];
      for (const [, k, v] of cap.matchAll(/\b(charPrIDRef|paraPrIDRef|styleIDRef)="(\d+)"/g)) {
        const tag = { charPrIDRef: 'hh:charPr', paraPrIDRef: 'hh:paraPr', styleIDRef: 'hh:style' }[k];
        assert.ok(new RegExp(`<${tag}\\b[^>]*\\bid="${v}"`).test(hdr), `캡션의 ${k}=${v} 가 서버 문서 머리에 있다`);
      }
      // 편집기 엔진으로 다시 열고 캡션이 그 그림의 캡션으로 읽힌다
      const again = open(await server.save());
      assert.equal(JSON.parse(again.getPictureProperties(0, 1, 0)).hasCaption, true);
    }
  });
}

test('엔진: 캡션 글만 고친 것(1 → 1)은 종전대로 캡션 문단 글 덩어리 — 캡션째 덮지 않는다', async () => {
  const bytes = baseDoc({ caption: '설명' });
  const server = await HwpxDoc.load(bytes); const H = await HwpxDoc.load(edited(bytes, 'text'));
  const d = await diffDocs(server, H);
  assert.deepEqual(d.unsupported, []);
  assert.deepEqual(d.hunks.map((h) => [h.type, h.ref]), [['replace', 's0/p1/n0']], '캡션 문단 글 덩어리 하나(object 덩어리 없음)');
});

test('엔진: 캡션 문단 수(capN)와 지문 — 판 2 지문은 그대로, 덧지문은 캡션 문단이 둘 이상일 때만 문단 수를 본다', async () => {
  // 캡션 문단이 하나·없는 그림 문단의 덧지문은 고치기 전 셈과 같다(저장된 '^' 지문이 그대로 맞는다 — _objectExtraPrint 의 cn 은 capN > 1 일 때만)
  for (const cap of [null, '설명']) assert.equal((await HwpxDoc.load(baseDoc({ caption: cap })))._objectInfo('s0/p1').pics[0].capN, cap == null ? 0 : 1);
  const two = await HwpxDoc.load(edited(baseDoc({ caption: '설명' }), 'split'));
  const one = await HwpxDoc.load(baseDoc({ caption: '설명' }));
  assert.equal(two.objectPrint('s0/p1'), one.objectPrint('s0/p1'), '판 2 지문은 문단 수를 보지 않는다');
  assert.notEqual(two.objectPrintFull('s0/p1'), one.objectPrintFull('s0/p1'), '덧지문이 캡션 문단 수(1 → 2)를 본다');
});

test('엔진: 변경 추적 문서(copyObjectsTracked)도 넣은 캡션을 옮긴다', async () => {
  const bytes = baseDoc();
  const server = await HwpxDoc.load(bytes); const H = await HwpxDoc.load(edited(bytes, 'insert'));
  const r = server.copyObjectsTracked(H, 's0/p1', 's0/p1', { author: '시험', date: '2026-11-27T00:00:00Z' });
  assert.equal(r.changed, true);
  assert.deepEqual(caption(await sectionXml(await server.save())), ['그림  설명']);
});

test('실시간 밀어 넣기: 그림 캡션 넣기 → unsupported 0·clean · 한글로 저장에 캡션 · 그새 다른 사람이 고친 글은 남는다', async (t) => {
  const srv = await startServer({ ai: 'off' });
  t.after(() => srv.stop());
  const A = srv.api('a'); const B = srv.api('b');
  const bytes = baseDoc();
  // 혼자 고침: 캡션 넣고 글 — 서버 문서 = 보낸 문서(clean), 경고 없음
  {
    const { id } = await uploadDoc(srv.base, srv.tokens.a, bytes, '그림캡션.hwpx');
    const w = await A.res(`/api/docs/${id}/file?kind=working`);
    const v = Number(w.headers.get('x-doc-version'));
    const r = await A(`/api/docs/${id}/live?base=${v}`, { method: 'PUT', body: edited(w.data, 'insert') });
    assert.equal(r.unsupported, 0, '반영 안 되는 변경 경고 없음');
    assert.equal(r.clean, true, '서버 문서 = 보낸 문서(편집기를 다시 열지 않는다)');
    assert.deepEqual(r.applied?.changed, ['s0/p1']);
    const ex = await A.res(`/api/docs/${id}/file?kind=export`);
    assert.deepEqual(caption(await sectionXml(ex.data)), ['그림  설명'], '한글로 저장에 캡션');
    open(ex.data).getParagraphCount(0);
  }
  // 둘이 고침: b 가 끝 문단 글을 먼저 고치고, a 가 옛 판을 바탕으로 캡션을 넣는다 → 둘 다 남는다
  {
    const { id } = await uploadDoc(srv.base, srv.tokens.a, bytes, '그림캡션_둘.hwpx');
    const w = await A.res(`/api/docs/${id}/file?kind=working`);
    const v = Number(w.headers.get('x-doc-version'));
    const bd = open(w.data); bd.insertText(0, 2, 0, '남의 고침 ');
    await B(`/api/docs/${id}/live?base=${v}`, { method: 'PUT', body: Buffer.from(bd.exportHwpx()) });
    const r = await A(`/api/docs/${id}/live?base=${v}`, { method: 'PUT', body: edited(w.data, 'insert') });
    assert.equal(r.unsupported, 0);
    const xml = await sectionXml((await A.res(`/api/docs/${id}/file?kind=export`)).data);
    assert.deepEqual(caption(xml), ['그림  설명'], '캡션이 실림');
    assert.match(xml, /남의 고침 /, '그새 b 가 고친 글이 남는다');
  }
});
