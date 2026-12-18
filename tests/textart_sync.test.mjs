// node --test tests/textart_sync.test.mjs — 글맵시(hp:textart)가 편집기에서 서버 공유 문서로 가는가(2026-11-24).
//  편집기 엔진은 2026-11-23 부터 글맵시를 읽고 hp:textart 로 다시 쓴다(tests/h2022_object.test.mjs '글맵시'). 그런데 서버 쪽 비교
//  (engine/shapes.js SHAPE_TAGS)는 '편집기가 못 읽는 개체'로 빼 두어, 한/글에서 웹으로 붙인 글맵시가 실시간 밀어 넣기에서
//  반영되지 않는 변경(unsupported)으로 남았다. 이 시험은
//  1) 손대지 않은 글맵시 문서(한/글 2022 저장본)의 편집기 왕복이 object 덩어리 0 — 두 번 왕복해도
//  2) 한/글이 복사한 글맵시 문서모델(tests/fixtures/clipboard_textart.hancom-cfhtml)을 편집기에서 붙여 밀어 넣으면 clean, 서버 문서에 hp:textart
//  3) 글맵시 옮기기·지우기도 object 덩어리로 서버에 간다
// 서버는 시험 받침(빈 포트·임시 data·임시 config·AI 끔)으로 띄운다. 진짜 data/·config.json 은 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { HwpDocument } from './helpers/rhwp.mjs';
import { HwpxDoc, diffDocs } from '../engine/doc.js';

const fixture = (n) => fs.readFileSync(path.join(root, 'tests', 'fixtures', n));
const TEXTART = fixture('h2022_object_textart_rect.hwpx');   // 한/글 TextArtCreate(모양 42 RECTANGLE) 저장본
const FX = fixture('shapes_hangul.hwpx');                    // 한/글 도형 문서 — p1 은 빈 문단
const open = (bytes) => new HwpDocument(new Uint8Array(bytes));
const exportOf = (doc) => Buffer.from(doc.exportHwpx());
const brief = (r) => r.hunks.map((h) => [h.type, h.ref, h.objectSummary ?? h.formatSummary ?? '']);
/** CF_HTML 에서 브라우저가 넘기는 조각의 한/글 문서모델(tests/clipboard_pure_objects.test.mjs 와 같은 꺼내기) */
function hancomModel(name) {
  const raw = fixture(name);
  const head = raw.subarray(0, 600).toString('latin1');
  const sf = +/StartFragment:(\d+)/.exec(head)[1], ef = +/EndFragment:(\d+)/.exec(head)[1];
  const html = raw.subarray(sf, ef).toString('utf8');
  const start = html.indexOf('{', html.indexOf('[data-hwpjson]'));
  const len = +/data-jsonlen='(\d+)'/.exec(html)[1];
  return Buffer.from(html.slice(start), 'utf8').subarray(0, len).toString('utf8');
}
/** 서버 문서의 hp:textart 요소들 */
const textarts = (doc) => doc.sections.flatMap((s) => s.xml.match(/<hp:textart\b[\s\S]*?<\/hp:textart>/g) || []);
/** 편집기 문서의 글맵시 자리 [{ p, ci, sp }] — 엔진은 글맵시를 사각형 도형으로 들고 있다 */
function textartShapes(doc) {
  const out = [];
  for (let p = 0; p < doc.getParagraphCount(0); p++) for (let ci = 0; ci < 12; ci++) {
    try { const sp = JSON.parse(doc.getShapeProperties(0, p, ci)); if (sp && sp.width != null) out.push({ p, ci, sp }); } catch { /* 도형 아님 */ }
  }
  return out;
}

test('손대지 않은 글맵시 문서의 편집기 왕복은 덩어리 0 — 두 번 왕복해도', async () => {
  const rt = exportOf(open(TEXTART));
  assert.match(rt.length ? (await HwpxDoc.load(rt)).sections[0].xml : '', /<hp:textart\b/, '내보내기에 hp:textart');
  assert.deepEqual(brief(await diffDocs(TEXTART, rt)), [], '한/글 원본 ↔ 편집기 내보내기');
  assert.deepEqual(brief(await diffDocs(rt, exportOf(open(rt)))), [], '편집기 내보내기 ↔ 다시 내보내기');
  const a = await HwpxDoc.load(TEXTART); const b = await HwpxDoc.load(rt);
  for (const p of a.sections[0].bodyParas) assert.equal(a.objectPrint(p.ref), b.objectPrint(p.ref), p.ref);
});

test('실시간 밀어 넣기: 한/글에서 붙인 글맵시 → clean·서버 문서에 hp:textart, 옮기기·지우기도 간다', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'off' });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const { id } = await uploadDoc(srv.base, srv.tokens.a, FX, '글맵시.hwpx');
  const step = async (name, edit) => {
    const w = await A.res(`/api/docs/${id}/file?kind=working`);
    const v = Number(w.headers.get('x-doc-version'));
    const d = open(w.data);
    assert.deepEqual(brief(await diffDocs(Buffer.from(w.data), exportOf(d))), [], `${name}: 서버 문서의 편집기 왕복은 덩어리 0`);
    edit(d);
    const head = exportOf(d);
    const r = await A(`/api/docs/${id}/live?base=${v}`, { method: 'PUT', body: head });
    assert.equal(r.unsupported, 0, `${name}: 반영 안 되는 변경 없음`);
    assert.equal(r.clean, true, `${name}: clean`);
    assert.equal(r.version, v + 1, `${name}: 커밋 하나`);
    const again = await A(`/api/docs/${id}/live?base=${r.version}`, { method: 'PUT', body: head });
    assert.deepEqual([again.version, again.applied], [r.version, { changed: [], inserted: [], deleted: [] }], `${name}: 다시 보내도 그대로`);
    const doc = await HwpxDoc.load((await A.res(`/api/docs/${id}/file?kind=working`)).data);
    assert.deepEqual(brief(await diffDocs(doc, await HwpxDoc.load(head))), [], `${name}: 서버 문서 = 보낸 문서`);
    return { r, doc, head };
  };

  // 붙이기: 빈 문단 p1 에 한/글이 복사한 글맵시(문서모델)
  let { doc } = await step('붙이기', (d) => {
    assert.equal(JSON.parse(d.pasteHwpJsonFragment(0, 1, '[]', 0, hancomModel('clipboard_textart.hancom-cfhtml'))).ok, true);
  });
  let ta = textarts(doc);
  assert.equal(ta.length, 1, '서버 문서에 글맵시 하나');
  assert.match(ta[0], /<hp:textart [^>]*text="글맵시 ABC"/);
  assert.match(ta[0], /<hp:textartPr [^>]*textShape="RECTANGLE"/);

  // 옮기기: 글맵시 자리(가로)만 바뀐다
  let before = /<hp:pos [^>]*horzOffset="(-?\d+)"/.exec(ta[0])[1];
  ({ doc } = await step('옮기기', (d) => {
    const s = textartShapes(d).find((x) => x.sp.width && x.p === 1) ?? textartShapes(d).at(-1);
    d.setShapeProperties(0, s.p, s.ci, JSON.stringify({ horzOffset: s.sp.horzOffset + 1000 }));
  }));
  ta = textarts(doc);
  assert.equal(ta.length, 1);
  assert.equal(Number(/<hp:pos [^>]*horzOffset="(-?\d+)"/.exec(ta[0])[1]), Number(before) + 1000, '옮긴 자리');
  assert.match(ta[0], /text="글맵시 ABC"/, '글은 그대로');

  // 지우기
  ({ doc } = await step('지우기', (d) => {
    const s = textartShapes(d).find((x) => x.p === 1) ?? textartShapes(d).at(-1);
    d.deleteShapeControl(0, s.p, s.ci);
  }));
  assert.equal(textarts(doc).length, 0, '서버 문서에서도 지웠다');
});
