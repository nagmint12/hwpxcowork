// node --test tests/picture_caption_valign_sync.test.mjs — 편집기에서 그림 캡션의 세로 정렬(옆 캡션의 위·가운데·아래 = 캡션 hp:subList@vertAlign)을
//  바꾼 것이 공유 문서에 실리는가(2026-11-27). 종전: 판 2 지문(pictureProps 의 cap)은 캡션 여는 태그(side·fullSz·width·gap)만 보고 patchPicture 도
//  그 속성만 옮겨, '오른쪽 위 → 오른쪽 아래'는 덩어리가 없고(서버에 안 감) '아래 → 왼쪽 가운데'는 서버에 왼쪽 '위'(TOP)로 남았다
//  (진단 artifacts/product-20261127/caption-side/server-side.mjs).
//  1) 엔진: diffDocs 덩어리 → copyObjectsFrom → 서버 문서 캡션 자리·정렬 = 편집기, 그림의 다른 속성·여는 태그·그림 파일·캡션 글은 그대로, 옮긴 뒤 차이 0
//  2) 지문: 캡션 정렬이 위·없음인 그림 문단의 판 2 지문·덧지문은 종전 셈과 같다(저장된 지문 그대로 맞음) — 정렬이 위가 아닐 때만 덧지문이 본다
//  3) 실시간 밀어 넣기(PUT /live — 임시 서버): 정렬만 바꾼 것이 unsupported 0·clean·한글로 저장에 실린다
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
  const row = Buffer.from([0, 80, 160, 80, 80, 160, 80]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat([row, row]))), chunk('IEND', Buffer.alloc(0))]);
}
const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const sectionXml = async (bytes) => (await JSZip.loadAsync(bytes)).file('Contents/section0.xml').async('string');
const HU = 283.465;
/** 편집기 그림 속성 창 [여백/캡션] 격자가 넘기는 꼴 그대로(picture-props-apply-model.ts appendCaption — captionFromGrid) */
const capPatch = ([dir, va]) => ({ hasCaption: true, captionDirection: dir, captionVertAlign: va, captionWidth: Math.round(30 * HU), captionSpacing: Math.round(3 * HU), captionIncludeMargin: false });

/** 지어낸 문서: s0/p0 글 · s0/p1 그림(글자처럼 또는 띄움) + 캡션(글 '설명') · s0/p2 글. 그림은 (0, 1, 0) */
function baseDoc({ tac = true, cap = ['Bottom', 'Top'] } = {}) {
  const d = mod.HwpDocument.createEmpty(); d.createBlankDocument();
  d.insertText(0, 0, 0, '첫 문단 글');
  d.splitParagraph(0, 0, 6);
  const r = JSON.parse(d.insertPicture(0, 1, 0, '', png(), 12000, 9000, 2, 2, 'png', '', undefined, undefined));
  assert.deepEqual([r.paraIdx, r.controlIdx], [1, 0]);
  d.setPictureProperties(0, 1, 0, JSON.stringify({ treatAsChar: tac }));
  d.insertText(0, 1, 1, ' 그림 뒤 글');
  d.splitParagraph(0, 1, d.getParagraphLength(0, 1));
  d.insertText(0, 2, 0, '끝 문단 글');
  const c = JSON.parse(d.setPictureProperties(0, 1, 0, JSON.stringify(capPatch(cap))));
  d.insertTextInCell(0, 1, 0, 0, 0, c.captionCharOffset, '설명');
  return Buffer.from(d.exportHwpx());
}
/** 편집기: 그림 속성 창에서 캡션 자리만 바꿈 */
function moved(bytes, to) { const d = open(bytes); d.setPictureProperties(0, 1, 0, JSON.stringify(capPatch(to))); return Buffer.from(d.exportHwpx()); }
/** 첫 그림의 캡션 자리: { side, vertAlign, text } | null */
function captionPlace(xml) {
  const i = xml.indexOf('<hp:pic'); const pic = xml.slice(i, xml.indexOf('</hp:pic>', i));
  const c = /<hp:caption\b[^>]*>\s*<hp:subList\b[^>]*>[\s\S]*?<\/hp:caption>/.exec(pic);
  if (!c) return null;
  const capTag = /<hp:caption\b[^>]*>/.exec(c[0])[0]; const sub = /<hp:subList\b[^>]*>/.exec(c[0])[0];
  return { side: /\sside="([^"]*)"/.exec(capTag)?.[1], vertAlign: /\svertAlign="([^"]*)"/.exec(sub)?.[1], text: [...c[0].matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((x) => x[1]).join('') };
}
const firstPicOpen = (xml) => (/<hp:pic\b[^>]*>/.exec(xml) || [''])[0];
/**
 * 캡션 여는 태그·캡션 목록 태그를 뺀 그림 XML — 캡션 자리 말고 바뀐 것이 없는지. 회전 중심(hp:rotationInfo centerX·centerY)은 patchPicture 가 그림을
 * 고칠 때마다 크기의 절반으로 다시 쓰는 파생값이라(종전부터, 한/글 저장 꼴) 뺀다
 */
const picWithoutCaptionTags = (xml) => { const i = xml.indexOf('<hp:pic'); return xml.slice(i, xml.indexOf('</hp:pic>', i)).replace(/<hp:caption\b[^>]*>\s*<hp:subList\b[^>]*>/, '<CAP>').replace(/\s(centerX|centerY)="[^"]*"/g, ''); };

const CASES = [
  // [이름, 기준 캡션, 편집기 캡션, 덩어리 요약]
  ['오른쪽 위 → 오른쪽 아래(세로 정렬만)', ['Right', 'Top'], ['Right', 'Bottom'], '그림 캡션 정렬 변경'],
  ['오른쪽 아래 → 오른쪽 위(정렬을 기본으로 되돌림)', ['Right', 'Bottom'], ['Right', 'Top'], '그림 캡션 정렬 변경'],
  ['왼쪽 가운데 → 왼쪽 아래', ['Left', 'Center'], ['Left', 'Bottom'], '그림 캡션 정렬 변경'],
  ['아래 → 왼쪽 가운데(자리와 정렬)', ['Bottom', 'Top'], ['Left', 'Center'], '그림 배치·여백 변경'],
  ['오른쪽 가운데 → 위', ['Right', 'Center'], ['Top', 'Top'], '그림 배치·여백 변경'],
];
const XML_SIDE = { Left: 'LEFT', Right: 'RIGHT', Top: 'TOP', Bottom: 'BOTTOM' };
const XML_VA = { Top: 'TOP', Center: 'CENTER', Bottom: 'BOTTOM' };

for (const tac of [true, false]) {
  for (const [name, from, to, note] of CASES) {
    test(`엔진(${tac ? '글자처럼' : '띄운'} 그림): ${name} → object 덩어리 '${note}' → 서버 문서 캡션 자리·정렬 = 편집기, 다른 것은 그대로`, async () => {
      const bytes = baseDoc({ tac, cap: from });
      const head = moved(bytes, to);
      const want = { side: XML_SIDE[to[0]], vertAlign: XML_VA[to[1]], text: '설명' };
      assert.deepEqual({ ...captionPlace(await sectionXml(head)), text: '설명' }, want, '편집기 내보내기의 캡션 자리');
      const server = await HwpxDoc.load(bytes); const H = await HwpxDoc.load(head);
      const before = server._objectInfo('s0/p1').pics[0];
      const xmlBefore = await sectionXml(await server.save());
      const textBefore = captionPlace(xmlBefore).text;
      const d = await diffDocs(server, H);
      assert.deepEqual(d.unsupported, [], '반영 안 되는 변경 없음');
      assert.deepEqual(d.hunks.map((h) => [h.type, h.ref, h.objectSummary]), [['object', 's0/p1', note]]);
      assert.ok(server.copyObjectsFrom(H, d.hunks[0].headRef, d.hunks[0].ref));
      const xml = await sectionXml(await server.save());
      assert.deepEqual(captionPlace(xml), { ...want, text: textBefore }, '서버 문서 캡션 자리·정렬 = 편집기, 캡션 글 그대로');
      const after = server._objectInfo('s0/p1').pics[0];
      assert.equal(after.more, before.more, '캡션 말고 그림 요소 전체 지문(선·효과·설명 등) 그대로');
      assert.deepEqual({ ...after.props, cap: null }, { ...before.props, cap: null }, '그림 속성(크기·배치·여백 등) 그대로');
      assert.equal(after.key, before.key, '그림 파일 그대로');
      assert.equal(after.capN, before.capN, '캡션 문단 수 그대로');
      assert.equal(firstPicOpen(xml), firstPicOpen(xmlBefore), '그림 여는 태그(id·instid 등) 그대로');
      if (from[0] === to[0]) assert.equal(picWithoutCaptionTags(xml), picWithoutCaptionTags(xmlBefore), '정렬만 바꾼 것: 캡션 목록의 vertAlign 말고 그림 XML 은 한 글자도 그대로');
      assert.equal(await server.text('s0/p1'), await H.text('s0/p1'), '본문 글 그대로');
      assert.equal((await diffDocs(server, H)).hunks.length, 0, '옮긴 뒤 차이 없음');
      assert.equal(server.objectPrintFull('s0/p1'), H.objectPrintFull('s0/p1'), '옮긴 뒤 전체 지문 같음(반영 쪽 \'이미 같음\' 판정)');
      assert.ok(sameBodyTexts(server, H), '실시간 반영 clean 판정이 같다 — 편집기를 다시 열지 않는다');
      const props = JSON.parse(open(await server.save()).getPictureProperties(0, 1, 0));
      assert.deepEqual([props.captionDirection, props.captionVertAlign], to, '편집기 엔진으로 다시 열어도 그 자리·정렬');
    });
  }
}

test('지문: 캡션 정렬이 위(TOP)·없음인 그림 문단의 판 2 지문·덧지문은 종전 셈과 같다 — 위가 아닐 때만 덧지문이 정렬을 본다', async () => {
  const top = await HwpxDoc.load(baseDoc({ cap: ['Right', 'Top'] }));
  const bottom = await HwpxDoc.load(moved(baseDoc({ cap: ['Right', 'Top'] }), ['Right', 'Bottom']));
  const center = await HwpxDoc.load(moved(baseDoc({ cap: ['Right', 'Top'] }), ['Right', 'Center']));
  assert.equal(top._objectInfo('s0/p1').pics[0].capVA, null, '위(TOP) = 기본 — null');
  assert.equal(bottom._objectInfo('s0/p1').pics[0].capVA, 'BOTTOM');
  assert.equal(top.objectPrint('s0/p1'), bottom.objectPrint('s0/p1'), '판 2 지문은 정렬을 보지 않는다(저장된 판 2 지문 그대로)');
  assert.notEqual(top.objectPrintFull('s0/p1'), bottom.objectPrintFull('s0/p1'), '덧지문이 정렬(위 → 아래)을 본다');
  assert.notEqual(center.objectPrintFull('s0/p1'), bottom.objectPrintFull('s0/p1'), '덧지문이 정렬(가운데 ↔ 아래)을 본다');
  // 정렬이 위·없음이면 덧지문에 cv 를 싣지 않는다 — 고치기 전 doc.js 와 지문이 같다(시험 문서 38개 7,269문단 견줌: 다른 것은 오른쪽 가운데
  // 캡션 그림 문단 1개뿐 — artifacts/product-20261127/caption-side/print-compat.mjs)
  const noCap = await HwpxDoc.load(baseDoc({ cap: ['Bottom', 'Top'] }));
  assert.ok(!noCap._objectInfo('s0/p1').pics.some((x) => x.capVA), '아래 캡션(정렬 TOP) — capVA 없음');
});

test('실시간 밀어 넣기: 캡션 정렬만 바꿈(오른쪽 위 → 오른쪽 아래) → unsupported 0·clean · 한글로 저장에 실린다', async (t) => {
  const srv = await startServer({ ai: 'off' });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const bytes = baseDoc({ cap: ['Right', 'Top'] });
  const { id } = await uploadDoc(srv.base, srv.tokens.a, bytes, '그림캡션정렬.hwpx');
  const w = await A.res(`/api/docs/${id}/file?kind=working`);
  const v = Number(w.headers.get('x-doc-version'));
  const r = await A(`/api/docs/${id}/live?base=${v}`, { method: 'PUT', body: moved(w.data, ['Right', 'Bottom']) });
  assert.equal(r.unsupported, 0, '반영 안 되는 변경 경고 없음');
  assert.equal(r.clean, true, '서버 문서 = 보낸 문서(편집기를 다시 열지 않는다)');
  assert.deepEqual(r.applied?.changed, ['s0/p1']);
  const ex = await A.res(`/api/docs/${id}/file?kind=export`);
  const place = captionPlace(await sectionXml(ex.data));
  assert.deepEqual([place.side, place.vertAlign], ['RIGHT', 'BOTTOM'], '한글로 저장에 오른쪽 아래');
});
