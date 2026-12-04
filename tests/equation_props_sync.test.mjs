// [hwpx-cowork] 2026-12-03 수식(hp:equation) 속성 실시간 반영 시험 — 편집기에서 고친 수식의 글자 크기·색·스크립트·번호 종류·글자처럼·크기·자리·
// 개체 보호·순서·캡션 넣기/지우기가 서버 문서에 남는가(종전에는 diffDocs 'object' 덩어리 0 — artifacts/codes-audit-20261202/6-object-props.md 1.1).
// 편집기 엔진(WASM, vendor/rhwp/pkg — studio 와 같은 것)의 대화상자 API 로 고치고 exportHwpx → 실시간 반영(PUT /live — server/live.js 그대로) →
// 서버 작업본의 수식 XML 을 편집기 XML 과 견준다. 문서 모드 두 가지(고친 글만 final · 변경 추적으로 tracked). 서버는 시험 받침(빈 포트·임시 data·임시 config).
// 캡션 넣기·지우기는 편집기 메뉴에 아직 없어(insert.ts 캡션 명령이 수식을 건너뜀) 캡션을 뺀 문서를 편집기가 읽고 내보낸 것으로 만든다(편집기 출력 그대로).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { HwpxDoc, diffDocs } from '../engine/doc.js';

const PKG = process.env.RHWP_PKG ? path.resolve(process.env.RHWP_PKG) : path.join(root, 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (f, t) => t.length * 10;
const mod = await import(new URL(`file:///${path.join(PKG, 'rhwp.js').replace(/\\/g, '/')}`).href);
mod.initSync({ module: fs.readFileSync(path.join(PKG, 'rhwp_bg.wasm')) });

// 글자처럼 수식 하나(캡션 없음, 한/글 2022 저장)
const SEED_EQ = fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_all.hwpx'));
// 글자처럼 수식 둘(아래 캡션 '[EQn 번호] 캡션', 한/글 2022 다시 저장 — 한/글 요소 차례 sz·pos·outMargin·shapeComment·caption·script)
const SEED_CAP = fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_objprops_saved.hwpx'));
// 표 칸 안 수식(조판 시험지)
const SEED_CELL = fs.readFileSync(path.join(root, 'tests/fixtures/layout/matrix/matrix_cell.hwpx'));
const J = JSON.stringify;
const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const exportOf = (bytes, fn) => { const d = open(bytes); try { const r = fn ? fn(d) : null; if (r != null) { const j = JSON.parse(String(r)); if (j && j.ok === false) throw new Error(`API 실패 ${r}`); } return Buffer.from(d.exportHwpx()); } finally { d.free(); } };

/** 본문 수식(나타나는 차례 n번째) → { s, p, c } */
function bodyEq(d, n = 0) {
  let k = 0;
  for (let s = 0; s < d.getSectionCount(); s++) for (let p = 0; p < d.getParagraphCount(s); p++) for (let c = 0; c < 8; c++) {
    let info; try { info = JSON.parse(d.getObjectInfoH2022(s, p, '', c)); } catch { continue; }
    if (info.kind === 'equation' && k++ === n) return { s, p, c };
  }
  throw new Error('수식이 없습니다');
}
/** 표 칸 안 첫 수식 → { s, p, c(표), cell, cp } */
function cellEq(d) {
  for (let p = 0; p < d.getParagraphCount(0); p++) for (let c = 0; c < 4; c++) for (let cell = 0; cell < 16; cell++) for (let cp = 0; cp < 3; cp++) {
    try { d.getEquationProperties(0, p, c, cell, cp); return { s: 0, p, c, cell, cp }; } catch { /* 없음 */ }
  }
  throw new Error('칸 안 수식이 없습니다');
}
/** 문서의 수식 XML(구역 차례·문서 차례) */
async function equations(bytes) {
  const z = await JSZip.loadAsync(bytes);
  const names = Object.keys(z.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n)).sort();
  const out = [];
  for (const n of names) for (const m of (await z.file(n).async('string')).matchAll(/<hp:equation\b[\s\S]*?<\/hp:equation>/g)) out.push(m[0]);
  return out;
}
const attr = (xml, tag, k) => { const open = tag ? (new RegExp(`<${tag}\\b[^>]*>`).exec(xml) || [''])[0] : (/^<hp:equation\b[^>]*>/.exec(xml) || [''])[0]; return (new RegExp(`\\s${k}="([^"]*)"`).exec(open) || [])[1] ?? null; };
const script = (xml) => (/<hp:script>([\s\S]*?)<\/hp:script>/.exec(xml) || [])[1] ?? null;
/** 수식 바로 아래 요소 이름(차례) */
const kids = (xml) => { const out = []; let depth = 0; for (const t of xml.matchAll(/<(\/?)([\w:]+)\b(?:"[^"]*"|[^">])*?(\/?)>/g)) { if (t[1]) { depth--; continue; } if (depth === 1) out.push(t[2]); if (!t[3]) depth++; } return out; };

let srv; let H;
test.before(async () => { srv = await startServer(); H = { Authorization: `Bearer ${srv.tokens.a}` }; });
test.after(async () => { await srv?.stop(); });

async function newDoc(seed, name, mode) {
  const meta = await uploadDoc(srv.base, srv.tokens.a, seed, name);
  if (mode === 'tracked') assert.equal((await fetch(`${srv.base}/api/docs/${meta.id}/settings`, { method: 'PATCH', headers: { ...H, 'Content-Type': 'application/json' }, body: J({ track: 'tracked' }) })).status, 200);
  return { id: meta.id, version: meta.version || 1 };
}
async function push(doc, bytes, seq) {
  const r = await fetch(`${srv.base}/api/docs/${doc.id}/live?base=${doc.version}&seq=${seq}`, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/octet-stream' }, body: bytes });
  const out = await r.json();
  assert.equal(r.status, 200, J(out));
  if (out.version) doc.version = out.version;
  return out;
}
const working = async (doc) => Buffer.from(await (await fetch(`${srv.base}/api/docs/${doc.id}/file?kind=working`, { headers: H })).arrayBuffer());

// 사례: [이름, seed, 편집(d) → API 결과, 견줄 값(편집기 수식 XML → 값 목록)]. 몇째 수식인지는 which(기본 0)
const CASES = [
  ['글자 크기·색·기준선', SEED_EQ, (d) => { const o = bodyEq(d); return d.setEquationProperties(o.s, o.p, o.c, -1, -1, J({ fontSize: 1500, color: 0x0000FF, baseline: 80 })); },
    (x) => [attr(x, null, 'baseUnit'), attr(x, null, 'textColor'), attr(x, null, 'baseLine'), attr(x, 'hp:sz', 'width'), attr(x, 'hp:sz', 'height')]],
  ['스크립트', SEED_EQ, (d) => { const o = bodyEq(d); return d.setEquationProperties(o.s, o.p, o.c, -1, -1, J({ script: 'x^2 + y^2 < "z" & w' })); },
    (x) => [script(x).replace(/&quot;/g, '"'), attr(x, 'hp:sz', 'width'), attr(x, 'hp:sz', 'height')]],
  ['번호 종류 없음', SEED_CAP, (d) => { const o = bodyEq(d); return d.setEquationProperties(o.s, o.p, o.c, -1, -1, J({ numberingType: 'NONE' })); },
    (x) => [attr(x, null, 'numberingType')]],
  ['글자처럼 끄기·크기·자리', SEED_EQ, (d) => { const o = bodyEq(d); return d.setEquationProperties(o.s, o.p, o.c, -1, -1, J({ treatAsChar: false, width: 4000, height: 2000, vertOffset: 1000, horzOffset: 2000, outerMarginLeft: 300 })); },
    (x) => [attr(x, 'hp:pos', 'treatAsChar'), attr(x, 'hp:sz', 'width'), attr(x, 'hp:sz', 'height'), attr(x, 'hp:pos', 'vertOffset'), attr(x, 'hp:pos', 'horzOffset'), attr(x, 'hp:outMargin', 'left')]],
  ['개체 보호', SEED_EQ, (d) => { const o = bodyEq(d); return d.setObjectLockH2022(o.s, o.p, '', o.c, true); }, (x) => [attr(x, null, 'lock')]],
  ['배치(글 앞으로)', SEED_EQ, (d) => { const o = bodyEq(d); d.setEquationProperties(o.s, o.p, o.c, -1, -1, J({ treatAsChar: false })); return d.setObjectWrapH2022(o.s, o.p, '', o.c, 'InFrontOfText'); },
    (x) => [attr(x, null, 'textWrap'), attr(x, 'hp:pos', 'treatAsChar')]],
];

for (const mode of ['final', 'tracked']) {
  for (const [name, seed, fn, pick, which = 0] of CASES) {
    test(`[${mode}] 수식 ${name} — 편집기 값이 실시간 반영 뒤 서버 작업본에 남고(한/글 요소 차례 그대로) clean 이다`, async () => {
      const edited = exportOf(seed, fn);
      const ctrl = exportOf(seed);
      const want = pick((await equations(edited))[which]);
      assert.notDeepEqual(want, pick((await equations(ctrl))[which]), '편집기에서 값이 바뀌었다(시험 전제)');
      const doc = await newDoc(seed, `eq-${name}-${mode}.hwpx`, mode);
      const out = await push(doc, edited, 1001);
      assert.equal(out.unsupported || 0, 0, '반영 안 되는 변경 없음');
      const saved = (await equations(await working(doc)))[which];
      assert.deepEqual(pick(saved), want, `서버 작업본 수식 ${saved.slice(0, 400)}`);
      assert.equal(kids(saved)[0], 'hp:sz', '서버 문서는 한/글 요소 차례(sz 가 맨 앞 — 편집기 차례 script 맨 앞으로 바꾸지 않음)');
      assert.equal(out.clean, true, '반영 뒤 서버 문서 = 보낸 문서(수식 지문까지)');
    });
  }
}

for (const mode of ['final', 'tracked']) {
  test(`[${mode}] 수식 속성 되돌리기: 고친 뒤 원래 문서를 다시 보내면 서버 수식이 원래 값으로 돌아온다`, async () => {
    const edited = exportOf(SEED_EQ, (d) => { const o = bodyEq(d); return d.setEquationProperties(o.s, o.p, o.c, -1, -1, J({ fontSize: 1800, color: 0x00FF00 })); });
    const doc = await newDoc(SEED_EQ, `eq-undo-${mode}.hwpx`, mode);
    const before = (await equations(await working(doc)))[0];
    await push(doc, edited, 1001);
    assert.notEqual((await equations(await working(doc)))[0], before);
    const out = await push(doc, exportOf(SEED_EQ), 1002);
    assert.equal(out.unsupported || 0, 0);
    const back = (await equations(await working(doc)))[0];
    for (const [tag, k] of [[null, 'baseUnit'], [null, 'textColor'], ['hp:sz', 'width'], ['hp:sz', 'height']]) assert.equal(attr(back, tag, k), attr(before, tag, k), `${tag || 'hp:equation'}@${k}`);
    assert.equal(out.clean, true);
  });

  test(`[${mode}] 수식 캡션 지우기·넣기: 캡션째 옮기고 한/글 자리(설명 뒤·스크립트 앞)·lastWidth = 수식 폭`, async () => {
    // 첫 수식의 캡션을 뺀 문서를 편집기가 읽고 내보낸 것(캡션 지움) → 다시 원래 문서를 편집기가 내보낸 것(캡션 넣음)
    const z = await JSZip.loadAsync(SEED_CAP);
    const sx = await z.file('Contents/section0.xml').async('string');
    z.file('Contents/section0.xml', sx.replace(/<hp:equation\b[\s\S]*?<\/hp:equation>/, (e) => e.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/, '')));
    const noCap = Buffer.from(await z.generateAsync({ type: 'uint8array' }));
    const doc = await newDoc(SEED_CAP, `eq-caption-${mode}.hwpx`, mode);
    const orig = (await equations(await working(doc)))[0];
    assert.match(orig, /<hp:caption\b/);
    const o1 = await push(doc, exportOf(noCap), 1001);
    assert.equal(o1.unsupported || 0, 0, '캡션 지우기는 반영된다(종전: 중첩 구조가 바뀜 — 반영되지 않습니다)');
    const gone = (await equations(await working(doc)))[0];
    assert.doesNotMatch(gone, /<hp:caption\b/, '캡션이 지워졌다');
    assert.equal(attr(gone, null, 'id'), attr(orig, null, 'id'), '수식 id 그대로');
    assert.equal(o1.clean, true);
    const o2 = await push(doc, exportOf(SEED_CAP), 1002);
    assert.equal(o2.unsupported || 0, 0, '캡션 넣기도 반영된다');
    const back = (await equations(await working(doc)))[0];
    assert.deepEqual(kids(back), ['hp:sz', 'hp:pos', 'hp:outMargin', 'hp:shapeComment', 'hp:caption', 'hp:script'], '한/글 요소 차례');
    assert.equal(attr(back, 'hp:caption', 'lastWidth'), attr(back, 'hp:sz', 'width'), '아래 캡션 lastWidth = 수식 폭(편집기 내보내기의 옛 값을 쓰지 않음)');
    assert.match(back, /\[EQ1 /, '캡션 글이 돌아왔다');
    assert.equal(o2.clean, true);
  });

  test(`[${mode}] 표 칸 안 수식의 글자 크기도 반영된다(중첩 문단 주소)`, async () => {
    const edited = exportOf(SEED_CELL, (d) => { const o = cellEq(d); return d.setEquationProperties(o.s, o.p, o.c, o.cell, o.cp, J({ fontSize: 2000 })); });
    const ctrl = exportOf(SEED_CELL);
    const [E, C] = [await equations(edited), await equations(ctrl)];
    const k = E.findIndex((x, i) => attr(x, null, 'baseUnit') !== attr(C[i], null, 'baseUnit'));
    assert.ok(k >= 0, '편집기에서 칸 안 수식이 바뀌었다(시험 전제)');
    const doc = await newDoc(SEED_CELL, `eq-cell-${mode}.hwpx`, mode);
    const out = await push(doc, edited, 1001);
    assert.equal(out.unsupported || 0, 0);
    const saved = (await equations(await working(doc)))[k];
    assert.equal(attr(saved, null, 'baseUnit'), attr(E[k], null, 'baseUnit'));
    assert.equal(attr(saved, 'hp:sz', 'width'), attr(E[k], 'hp:sz', 'width'));
    assert.equal(out.clean, true);
  });
}

test('손대지 않은 편집기 내보내기에는 수식 덩어리가 없다(한/글 저장 문서 — 요소 차례·엔티티 꼴만 다름)', async () => {
  for (const f of ['tests/fixtures/codes_hangul_all.hwpx', 'tests/fixtures/layout/probe_objects_objprops_saved.hwpx', 'tests/fixtures/toc_source.hwpx',
    'tests/fixtures/layout/matrix/matrix_body.hwpx', 'tests/fixtures/layout/matrix/matrix_cell.hwpx', 'tests/fixtures/layout/matrix/matrix_textbox.hwpx', 'tests/fixtures/layout/probe_objects_tacobj.hwpx']) {
    const seed = fs.readFileSync(path.join(root, f));
    const df = await diffDocs(await HwpxDoc.load(seed), await HwpxDoc.load(exportOf(seed)));
    assert.deepEqual(df.hunks.filter((h) => /수식/.test(h.objectSummary || '')).map((h) => `${h.ref} ${h.objectSummary}`), [], f);
  }
});

test('수식 지문은 덧지문(q)에만 — 판 2 지문은 그대로이고, 수식을 넣기 전에 저장된 전체 지문도 맞는다(그림 + 수식 문단)', async () => {
  // probe_objects_n6s2.hwpx s0/p65 = 그림 1 + 수식 1
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_n6s2.hwpx')));
  const ref = 's0/p65';
  const o = doc._objectInfo(ref);
  assert.equal(o.eqs.length, 1); assert.equal(o.pics.length, 1);
  const full = doc.objectPrintFull(ref); const before = doc.objectPrintFull(ref, false, false);
  assert.notEqual(full, before, '수식 지문이 전체 지문에 실린다');
  assert.ok(doc.matchesObjectPrint(ref, full, 2));
  assert.ok(doc.matchesObjectPrint(ref, before, 2), '수식 지문을 넣기 전 전체 지문(그때 저장된 변경 요청)도 같은 문단으로 본다');
  assert.ok(doc.matchesObjectPrint(ref, doc.objectPrint(ref), 2), '판 2 지문');
  // 수식만 바꾼 문서: 새 전체 지문은 맞지 않는다(남이 바꿈을 알아본다)
  const d = open(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_n6s2.hwpx')));
  let changed;
  try {
    for (let c = 0; c < 6; c++) { try { if (JSON.parse(d.getObjectInfoH2022(0, 65, '', c)).kind === 'equation') { d.setObjectLockH2022(0, 65, '', c, true); break; } } catch { /* 없음 */ } }
    changed = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
  } finally { d.free(); }
  const df = await diffDocs(doc, changed);
  const h = df.hunks.find((x) => x.type === 'object' && /수식/.test(x.objectSummary));
  assert.ok(h, '수식 덩어리');
  assert.match(h.newObjectPrint, /\^/, '판 2 가 같은 덩어리는 전체 지문(^)을 싣는다');
  assert.equal(doc.matchesObjectPrint(h.ref, h.baseObjectPrint, h.objectPrintVersion), true);
  assert.equal(doc.matchesObjectPrint(h.ref, h.newObjectPrint, h.objectPrintVersion), false);
});
