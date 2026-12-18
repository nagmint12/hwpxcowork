// node --test tests/live_field_span_join.test.mjs — 두 문단에 걸친 필드(누름틀·하이퍼링크·계산식·책갈피 필드·메모)를 가른 뒤 다시 합친 편집기 문서를
// 실시간 저장 길(편집기 exportHwpx → PUT /live?base&seq&loaded)로 서버에 밀어 넣으면 서버 문서가 편집기 문서와 같은가(2026-12-15).
// 편집기 Enter 는 한/글 2022 처럼 필드 안에서 필드를 두 문단에 걸쳐 가른다(save-cmp out/h-all.json p11 k3 — 누름틀 [시작]·[끝] 사이 Enter =
// '가나[누름틀 시작]' / '[누름틀 끝]다라'). 그 Enter 를 되돌리는(Ctrl+Z·Backspace 합치기) 밀어 넣기를 서버가 기본 규칙(앞 문단 글 바꾸기 + 뒤 문단 지우기 +
// 부호 덩어리)으로 옮기면 뒤 문단의 [끝] 표지가 앞 문단에 한 번 더 들어가고 [시작] 표지가 문단 끝으로 밀렸다(판 3 clean:false — 편집기 측정 r7 되돌리기 어긋남).
// 고침 = server/live.js planBreaks physical 이 걸친 필드(fieldSpans)도 물리로 붙인다(부호 덩어리는 그 합침 몫 — objSync).
// 서버는 시험 받침(빈 포트·임시 data·임시 config·AI 끔)으로 띄운다. 진짜 data/·config.json 은 쓰지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const HAS_GAP_SPLIT = typeof mod.HwpDocument.prototype.splitParagraphAtCodeGap === 'function';

let srv; let A; let seq = 1000;
before(async () => { srv = await startServer({ ai: 'off' }); A = srv.api('a'); });
after(async () => { await srv?.stop(); });

const working = async (id) => {
  const w = await A.res(`/api/docs/${id}/file?kind=working`);
  assert.equal(w.status, 200);
  return { v: Number(w.headers.get('x-doc-version')), bytes: Buffer.from(w.data) };
};
const push = async (id, d, loaded) => {
  const cur = await working(id);
  const r = await A.res(`/api/docs/${id}/live?base=${cur.v}&seq=${++seq}&loaded=${loaded}`, { method: 'PUT', body: Buffer.from(d.exportHwpx()) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data;
};
/** 본문 문단 ref 의 필드 시작·끝 표지 id 목록 */
const fieldMarks = (doc, ref) => {
  const { p } = doc.resolve(ref);
  return p.anchors.filter((a) => a.kind === 'ctrl' && a.name === 'hp:ctrl' && (a.inner === 'hp:fieldBegin' || a.inner === 'hp:fieldEnd'))
    .map((a) => `${a.inner === 'hp:fieldBegin' ? 'B' : 'E'}:${a.inner === 'hp:fieldBegin' ? a.innerAttrs?.get('id') : a.innerAttrs?.get('beginIDRef')}`);
};

// [시험지, 문단, 가를 자리(논리), 틈 자리(null = 틈 끝), 무엇] — 한/글 Enter 결과: h-all p11 k3 · p7 k4 · h-fields p25·p29 k4 = '…[시작] 마' / '바 [끝]…'
const CASES = [
  ['codes_hangul_all', 11, 2, 1, '빈 누름틀 [시작]·[끝] 사이'],
  ['codes_hangul_all', 7, 3, null, '메모 안'],
  ['codes_hangul_fields', 25, 3, null, '하이퍼링크 안'],
  ['codes_hangul_fields', 29, 3, null, '계산식 안'],
  ['codes_hangul_fields', 31, 3, null, '책갈피 필드 안'],
  ['codes_hangul_fields', 39, 3, null, '사용자 정보 안'],
  ['codes_hangul_fields', 43, 3, null, '메일 머지 안'],
];

// [2026-12-15] Enter 가 필드를 가르지 않는 자리(필드 앞·뒤, 숨은 설명 앞)도 서버 저장 = 편집기 — 한/글 h-fields·h-fx 실측과 같은 결과를 편집기가 내고,
// 서버는 그 가름을 물리 가름으로 옮긴다(예전: 뒤 문단의 [끝] 표지·숨은 설명이 앞 문단에 남거나 사라짐 — allsplit 쓸기 8건)
const SPLITS = [
  ['codes_hangul_fields', 25, 2, 0, '하이퍼링크 [시작] 앞'],
  ['codes_hangul_fields', 25, 4, 0, '하이퍼링크 [끝] 앞'],
  ['codes_hangul_fields', 31, 2, 0, '책갈피 필드 [시작] 앞'],
  ['codes_hangul_fields', 39, 4, null, '사용자 정보 [끝] 뒤'],
  ['codes_hangul_fields', 45, 3, null, '개인 정보 [끝] 뒤'],
  ['codes_hangul_fx2', 5, 2, 0, '숨은 설명 앞'],
  ['codes_hangul_fx2', 5, 2, null, '숨은 설명 뒤'],
];
const codeSig = (doc, ref) => {
  const { p } = doc.resolve(ref);
  return p.anchors.filter((a) => a.kind === 'ctrl' && !a.del && a.name !== 'hp:secPr' && !(a.name === 'hp:ctrl' && a.inner === 'hp:colPr'))
    .map((a) => `${a.name}|${a.inner || ''}@${a.pos}`).join(',');
};
for (const [fx, para, off, gap, what] of SPLITS) {
  test(`가르기 실시간 저장 = 편집기 문서 — ${fx} p${para} ${what}`, { skip: !HAS_GAP_SPLIT && '옛 엔진(splitParagraphAtCodeGap 없음)' }, async () => {
    const body = fs.readFileSync(path.join(root, 'tests/fixtures', `${fx}.hwpx`));
    const { id } = await uploadDoc(srv.base, srv.tokens.a, body, `${fx}-split.hwpx`);
    const w = await working(id);
    const d = new mod.HwpDocument(new Uint8Array(w.bytes));
    d.splitParagraphAtCodeGap(0, para, off, gap ?? -1);
    const head = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
    const r1 = await push(id, d, w.v);
    assert.equal(r1.clean, true, `가른 판: ${JSON.stringify(r1)}`);
    const sdoc = await HwpxDoc.load((await working(id)).bytes);
    assert.equal(sdoc.sections[0].bodyParas.length, head.sections[0].bodyParas.length, '문단 수');
    for (const r of [`s0/p${para}`, `s0/p${para + 1}`]) {
      assert.equal(sdoc.text(r), head.text(r), `글 ${r}`);
      assert.equal(codeSig(sdoc, r), codeSig(head, r), `조판 부호 자리 ${r}`);
      assert.equal(sdoc.objectPrint(r), head.objectPrint(r), `조판 부호 지문 ${r}`);
    }
  });
}

for (const [fx, para, off, gap, what] of CASES) {
  test(`걸친 필드 가르기 → 합치기 실시간 저장 = 편집기 문서 — ${fx} p${para} ${what}`, { skip: !HAS_GAP_SPLIT && '옛 엔진(splitParagraphAtCodeGap 없음)' }, async () => {
    const body = fs.readFileSync(path.join(root, 'tests/fixtures', `${fx}.hwpx`));
    const { id } = await uploadDoc(srv.base, srv.tokens.a, body, `${fx}-span.hwpx`);
    const w = await working(id);
    const d = new mod.HwpDocument(new Uint8Array(w.bytes));
    const before0 = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
    const n0 = before0.sections[0].bodyParas.length;
    const ref = `s0/p${para}`;
    const marks0 = fieldMarks(before0, ref);
    assert.ok(marks0.length >= 2, '필드가 든 문단(시험 전제)');
    // 가르기(편집기 Enter 와 같은 길 — 틈 자리를 모르면 틈 끝 -1)
    d.splitParagraphAtCodeGap(0, para, off, gap ?? -1);
    const split = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
    const a = fieldMarks(split, ref); const b = fieldMarks(split, `s0/p${para + 1}`);
    assert.ok(a.some((m) => m.startsWith('B:')) && b.some((m) => m.startsWith('E:')), `필드가 두 문단에 걸친다(시험 전제): ${a} / ${b}`);
    const r1 = await push(id, d, w.v);
    assert.equal(r1.clean, true, `가른 판: ${JSON.stringify(r1)}`);
    // [2026-12-15] 가른 판도 서버 = 편집기(뒤 문단의 [끝] 표지를 잃지 않는다 — server/live.js planBreaks physical 가름)
    const sSplit = await HwpxDoc.load((await working(id)).bytes);
    for (const r of [ref, `s0/p${para + 1}`]) {
      assert.equal(sSplit.text(r), split.text(r), `가른 문단 글 ${r}`);
      assert.deepEqual(fieldMarks(sSplit, r), fieldMarks(split, r), `가른 문단 필드 표지 ${r}`);
    }
    // 합치기(편집기 되돌리기·Backspace)
    d.mergeParagraph(0, para + 1);
    const r2 = await push(id, d, w.v);
    assert.equal(r2.clean, true, `합친 판: ${JSON.stringify(r2)}`);
    const sdoc = await HwpxDoc.load((await working(id)).bytes);
    const head = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
    assert.equal(sdoc.sections[0].bodyParas.length, n0, '문단 수가 처음과 같다');
    assert.equal(sdoc.text(ref), head.text(ref), '합친 문단 글');
    assert.deepEqual(fieldMarks(sdoc, ref), fieldMarks(head, ref), '필드 표지(차례·짝) = 편집기');
    assert.deepEqual(fieldMarks(sdoc, ref), marks0, '필드 표지 = 처음(한 문단 안 필드로 돌아옴)');
    assert.equal(sdoc.objectPrint(ref), head.objectPrint(ref), '조판 부호 지문 = 편집기');
  });
}

// [2026-12-15] '변경 추적으로' 실시간 저장(문서 설정 track:'tracked' — 문단 나눔도 추적)에서도 가르기·합치기 뒤 서버 문서를 모두 수락하면 편집기 문서와 같다.
// 예전 추적 길은 부호 덩어리가 있는 문단을 합침·가름에서 빼 기본 규칙으로 보내 메모 앞 Enter 뒤 메모가 앞 문단에 남고(scratchpad allsplit 추적 p7 k2 g0),
// 부호만 든 문단 합치기 뒤 그 부호(쪽 번호 감추기·글자 겹침·숨은 설명·찾아보기 표시)가 두 벌 남았다(allmrg 추적 — server/live.js planBreaks track)
const sigOf = (doc) => doc.sections[0].bodyParas.map((_, k) => `${doc.text(`s0/p${k}`)}|${codeSig(doc, `s0/p${k}`)}`);
const tracked = async (fx) => {
  const body = fs.readFileSync(path.join(root, 'tests/fixtures', `${fx}.hwpx`));
  const { id } = await uploadDoc(srv.base, srv.tokens.a, body, `${fx}-tracked.hwpx`);
  const s = await A.res(`/api/docs/${id}/settings`, { method: 'PATCH', body: { track: 'tracked' } });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  return { id, w: await working(id) };
};
const TRACK_SPLITS = [
  ['codes_hangul_fields', 7, 2, 0, '메모 [시작] 앞'],
  ['codes_hangul_fields', 25, 2, 0, '하이퍼링크 [시작] 앞'],
  ['codes_hangul_fields', 25, 3, null, '하이퍼링크 안'],
  ['codes_hangul_fx2', 5, 2, 0, '숨은 설명 앞'],
];
for (const [fx, para, off, gap, what] of TRACK_SPLITS) {
  test(`변경 추적 실시간 가르기 → 모두 수락 = 편집기 — ${fx} p${para} ${what}`, { skip: !HAS_GAP_SPLIT && '옛 엔진(splitParagraphAtCodeGap 없음)' }, async () => {
    const { id, w } = await tracked(fx);
    const d = new mod.HwpDocument(new Uint8Array(w.bytes));
    d.splitParagraphAtCodeGap(0, para, off, gap ?? -1);
    const head = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
    await push(id, d, w.v);
    const sdoc = await HwpxDoc.load((await working(id)).bytes);
    sdoc.acceptAll();
    assert.deepEqual(sigOf(sdoc), sigOf(head));
  });
}
const TRACK_MERGES = [
  ['codes_hangul_fields', 1, '쪽 번호 감추기 문단 뒤'],
  ['codes_hangul_fields', 20, '쪽 번호 감추기 문단'],
  ['codes_hangul_fx2', 5, '숨은 설명 문단'],
  ['codes_hangul_fx2', 8, '글자 겹침 문단'],
  ['codes_hangul_fx2', 4, '찾아보기 표시 문단'],
  ['codes_hangul_fields', 18, '쪽 번호 감추기 + 선(도형) 문단'],
];
for (const [fx, para, what] of TRACK_MERGES) {
  test(`변경 추적 실시간 합치기 → 모두 수락 = 편집기 — ${fx} p${para} ${what}`, async () => {
    const { id, w } = await tracked(fx);
    const d = new mod.HwpDocument(new Uint8Array(w.bytes));
    d.mergeParagraph(0, para);
    const head = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
    await push(id, d, w.v);
    const sdoc = await HwpxDoc.load((await working(id)).bytes);
    sdoc.acceptAll();
    assert.deepEqual(sigOf(sdoc), sigOf(head));
  });
}
