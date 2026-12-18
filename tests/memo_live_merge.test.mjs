// node --test tests/memo_live_merge.test.mjs — 실시간 밀어 넣기에서 메모가 사라지거나 자리가 바뀌지 않는가(2026-12-03).
// 사용자 규칙(2026-12-03): 메모는 사용자가 메모 조판 부호를 지울 때만 지워진다 — 붙은 글을 다 지워도, 빈칸만 감싼·글 없는 메모여도, 문단을 합쳐도,
// 구역을 합쳐도 메모는 남는다. 여기서는 편집기 엔진(rhwp WASM)이 메모를 남기는 편집(문단 합치기·구역 나누기/합치기·메모 안/옆 글 넣기)을
// 편집기와 같은 길(편집기 문서 exportHwpx → PUT /live?base&seq&loaded)로 서버에 밀어 넣고, 서버 문서의 메모(id·문단·[시작,끝])가 편집기 문서와 같은지,
// 활동 기록에 'memo.delete'(편집기에서 지움)가 없는지, 메모 답글이 남는지 본다.
// 종전(운영 server/live.js 0e60419c…)에는 메모 부호와 맞닿은 자리에 넣은 글을 서버 글 적용이 늘 한쪽에 두어 메모 자리가 갈렸다 — 운영 문서
// mx6vo412bcbc0c 판 2 → 3(메모만 든 빈 첫 줄에 다음 줄을 합침: 편집기 = 문단 머리, 서버 = 문단 끝). 고침 = server/live.js alignMemos.
// 서버는 시험 받침(빈 포트·임시 data·임시 config·AI 끔)으로 띄운다. 진짜 data/·config.json 은 쓰지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { startServer, uploadDoc, root, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const open = (bytes) => new mod.HwpDocument(new Uint8Array(bytes));
const BLANK = fs.readFileSync(path.join(root, 'server/templates/blank.hwpx'));
const T = '캡션과 그림 배치 시험 ★';
const where = (list) => list.map((m) => ({ id: m.id, ref: m.ref, start: m.start, end: m.end, endRef: m.endRef }));

/** 시험지: 구역 0 문단 글 목록(빈 글 = 빈 문단) + 메모 [{ p, start, end, text }] → HWPX 바이트 */
async function makeDoc(paras, memos) {
  const d = open(BLANK);
  d.insertText(0, 0, 0, paras[0]);
  for (let i = 1; i < paras.length; i++) {
    d.splitParagraph(0, i - 1, d.getParagraphLength(0, i - 1));
    if (paras[i]) d.insertText(0, i, 0, paras[i]);
  }
  const doc = await HwpxDoc.load(Buffer.from(d.exportHwpx()));
  for (const m of memos) doc.addMemo(`s0/p${m.p}`, { start: m.start, end: m.end, author: '갑', text: m.text });
  return Buffer.from(await doc.save());
}

let srv; let A; let win = 100;
before(async () => { srv = await startServer({ ai: 'off' }); A = srv.api('a'); });
after(async () => { await srv?.stop(); });

const metaOf = (id) => JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', id, 'meta.json'), 'utf8'));
const working = async (id) => {
  const w = await A.res(`/api/docs/${id}/file?kind=working`);
  assert.equal(w.status, 200);
  return { v: Number(w.headers.get('x-doc-version')), bytes: Buffer.from(w.data) };
};

/**
 * 문서를 올리고(track 이면 '변경 추적으로'), reply 로 시작하는 메모에 답글을 단 뒤, 편집기 창 하나가 연 판에서 edit 한 문서를 밀어 넣는다
 * → { id, res, head(보낸 문서 메모), server(서버 문서 메모), meta, sdoc }
 */
async function liveCase({ paras, memos, bytes = null, prep = null, edit, reply = null, track = false }) {
  let body = bytes || await makeDoc(paras, memos);
  if (prep) { const d0 = open(body); prep(d0); body = Buffer.from(d0.exportHwpx()); }
  const { id } = await uploadDoc(srv.base, srv.tokens.a, body, 'memo-live.hwpx');
  if (track) assert.equal((await A.res(`/api/docs/${id}/settings`, { method: 'PATCH', body: { track: 'tracked' } })).status, 200);
  if (reply) {
    const m = (await HwpxDoc.load((await working(id)).bytes)).memos().find((x) => x.text.startsWith(reply));
    const r = await A.res(`/api/docs/${id}/memos/${m.id}/replies`, { method: 'POST', body: { text: '답글 하나' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const w = await working(id);
  const d = open(w.bytes);
  edit(d);
  const out = Buffer.from(d.exportHwpx());
  const seq = (++win) * 1000 + 1;
  const res = await A.res(`/api/docs/${id}/live?base=${w.v}&seq=${seq}&loaded=${w.v}`, { method: 'PUT', body: out });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const sdoc = await HwpxDoc.load((await working(id)).bytes);
  return { id, res: res.data, head: (await HwpxDoc.load(out)).memos(), server: sdoc.memos(), meta: metaOf(id), sdoc, editor: d, loaded: w.v, seq };
}

/** 메모가 남고(편집기와 같은 id), 'memo.delete' 기록이 없고, 답글을 단 메모면 그 답글이 남았는가 */
function assertKept(c, { reply = null } = {}) {
  assert.equal(c.res.clean, true, JSON.stringify(c.res));
  assert.deepEqual(c.server.map((m) => m.id).sort(), c.head.map((m) => m.id).sort(), '메모가 남는다');
  assert.ok(c.head.length > 0, '편집기 문서에 메모가 남는 편집이어야 한다(시험 전제)');
  const del = (c.meta.log || []).filter((x) => x.type === 'memo.delete');
  assert.deepEqual(del, [], '편집기에서 지우지 않은 메모를 지움으로 기록하지 않는다');
  if (reply) {
    const m = c.server.find((x) => x.text.startsWith(reply));
    const th = c.meta.memoThreads?.[m.key];
    assert.ok(th?.replies?.some((x) => x.text === '답글 하나'), `답글이 남는다: ${m.key} ${JSON.stringify(Object.keys(c.meta.memoThreads || {}))}`);
  }
}
/** 서버 메모 자리 = 편집기 메모 자리 */
function assertSamePlace(c, label = '') {
  assert.deepEqual(where(c.server), where(c.head), `${label} 메모 자리(편집기 → 서버)`);
}

// ── 문단 합치기 ──

test('메모만 든 빈 첫 문단 + 다음 글 문단 Backspace 합치기 — 메모는 편집기처럼 문단 머리(운영 문서 mx6vo412bcbc0c 판 2 → 3)', async () => {
  const c = await liveCase({ paras: ['', T, '둘째 문단'], memos: [{ p: 0, start: 0, end: 0, text: '빈 메모' }], edit: (d) => d.mergeParagraph(0, 1), reply: '빈 메모' });
  assertKept(c, { reply: '빈 메모' });
  assert.deepEqual([c.head[0].ref, c.head[0].start, c.head[0].end], ['s0/p0', 0, 0], '편집기 = 문단 머리(시험 전제)');
  assertSamePlace(c);
  // 첫 문단의 구역 정의는 그대로 첫 run 에
  const p0 = c.sdoc.sections[0].xml.slice(c.sdoc.sections[0].xml.indexOf('<hp:p '));
  assert.ok(p0.indexOf('<hp:secPr') < p0.indexOf('type="MEMO"') && p0.indexOf('type="MEMO"') < p0.indexOf(T), '구역 정의 → 메모 → 글 차례');
  // 같은 창 다음 입력(문단 끝에 글) — 메모 자리 그대로
  c.editor.insertText(0, 0, c.editor.getParagraphLength(0, 0), '!');
  const w = await working(c.id);
  const r = await A.res(`/api/docs/${c.id}/live?base=${w.v}&seq=${c.seq + 1}&loaded=${c.loaded}`, { method: 'PUT', body: Buffer.from(c.editor.exportHwpx()) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const s2 = (await HwpxDoc.load((await working(c.id)).bytes)).memos();
  assert.deepEqual(where(s2), where((await HwpxDoc.load(Buffer.from(c.editor.exportHwpx()))).memos()));
});

test('메모만 든 빈 문단(첫 문단 아님) + 다음 글 문단 합치기', async () => {
  const c = await liveCase({ paras: ['첫 문단', '', T, '넷째'], memos: [{ p: 1, start: 0, end: 0, text: '빈 메모' }], edit: (d) => d.mergeParagraph(0, 2), reply: '빈 메모' });
  assertKept(c, { reply: '빈 메모' }); assertSamePlace(c);
});

test('앞 글 문단 + 메모만 든 빈 문단 합치기 — 메모는 앞 문단 끝', async () => {
  const c = await liveCase({ paras: ['첫', 'abc', '', '넷째'], memos: [{ p: 2, start: 0, end: 0, text: '빈 메모' }], edit: (d) => d.mergeParagraph(0, 2), reply: '빈 메모' });
  assertKept(c, { reply: '빈 메모' }); assertSamePlace(c);
  const c2 = await liveCase({ paras: ['abc', '', '셋째'], memos: [{ p: 1, start: 0, end: 0, text: '빈 메모' }], edit: (d) => d.mergeParagraph(0, 1) });
  assertKept(c2); assertSamePlace(c2, '첫 문단으로');
});

test('앞 글 문단 + 메모가 붙은 글 문단 합치기 — 메모는 옮겨 간 글에 그대로', async () => {
  const c = await liveCase({ paras: ['첫', 'abc', 'def', '넷째'], memos: [{ p: 2, start: 0, end: 3, text: '글 메모' }], edit: (d) => d.mergeParagraph(0, 2), reply: '글 메모' });
  assertKept(c, { reply: '글 메모' }); assertSamePlace(c);
});

test('문단 전체에 붙은 메모 + 다음 글 문단 합치기 — 이어 붙은 글은 메모 밖(편집기와 같게)', async () => {
  const c = await liveCase({ paras: ['첫', 'abc', 'def', '넷째'], memos: [{ p: 1, start: 0, end: 3, text: '전체 메모' }], edit: (d) => d.mergeParagraph(0, 2) });
  assertKept(c);
  assert.deepEqual([c.head[0].start, c.head[0].end], [0, 3], '편집기 = 메모는 abc 만(시험 전제)');
  assertSamePlace(c);
});

// ── 메모 안·옆 글 넣기 ──

test('메모 안·시작 자리·끝 자리에 글 넣기 — 메모 범위가 편집기와 같다', async () => {
  const paras = ['첫', 'abcdefgh', '셋째']; const memos = [{ p: 1, start: 2, end: 6, text: '글 메모' }];
  for (const [label, at] of [['안', 4], ['시작 자리', 2], ['끝 자리', 6]]) {
    const c = await liveCase({ paras, memos, edit: (d) => d.insertText(0, 1, at, 'XY') });
    assertKept(c); assertSamePlace(c, label);
  }
  const c = await liveCase({ paras, memos, edit: (d) => d.deleteText(0, 1, 0, 2) });
  assertKept(c); assertSamePlace(c, '메모 앞 글 지우기');
});

test('빈 메모(글 없는 메모) 자리에 글 넣기 — 틈 넣기·보통 넣기, 메모만 든 빈 문단에 글 넣기', async () => {
  const gap = (para, at) => (d) => d.insertTextAtCodeGap(JSON.stringify({ sec: 0, para, charOffset: at, gap: 1, text: 'XY' }));
  for (const [label, paras, memo, edit] of [
    ['글 가운데 빈 메모 · 틈 넣기', ['첫', 'abcdefgh', '셋째'], { p: 1, start: 2, end: 2 }, gap(1, 2)],
    ['글 가운데 빈 메모 · 보통 넣기', ['첫', 'abcdefgh', '셋째'], { p: 1, start: 2, end: 2 }, (d) => d.insertText(0, 1, 2, 'XY')],
    ['메모만 든 빈 문단 · 틈 넣기', ['첫', '', '셋째'], { p: 1, start: 0, end: 0 }, gap(1, 0)],
    ['메모만 든 빈 문단 · 보통 넣기', ['첫', '', '셋째'], { p: 1, start: 0, end: 0 }, (d) => d.insertText(0, 1, 0, 'XY')],
  ]) {
    const c = await liveCase({ paras, memos: [{ ...memo, text: '빈 메모' }], edit, reply: '빈 메모' });
    assertKept(c, { reply: '빈 메모' }); assertSamePlace(c, label);
  }
});

test('표 칸 안 메모 시작 자리에 글 넣기', async () => {
  const c = await liveCase({ bytes: fs.readFileSync(fixture('codes_hangul_cells.hwpx')), edit: (d) => d.insertTextInCell(0, 1, 0, 1, 0, 2, 'XY') });
  assert.equal(c.head[0].ref, 's0/p1/n2', '시험 전제: 칸 문단 메모');
  assertKept(c); assertSamePlace(c);
});

// ── 구역 ──

test('구역 나누기·합치기·합친 뒤 문단 합치기 — 메모·답글이 남고 자리가 같다', async () => {
  const paras = ['첫', 'abc', 'defgh', '넷째'];
  const memos = [{ p: 2, start: 1, end: 3, text: '글 메모' }, { p: 1, start: 3, end: 3, text: '끝 메모' }];
  const split = (d) => d.splitSection(0, 2, 0);
  let c = await liveCase({ paras, memos, edit: split, reply: '글 메모' });
  assertKept(c, { reply: '글 메모' }); assertSamePlace(c, '구역 나누기');
  c = await liveCase({ paras, memos, prep: split, edit: (d) => d.mergeSection(1), reply: '글 메모' });
  assertKept(c, { reply: '글 메모' }); assertSamePlace(c, '구역 합치기');
  c = await liveCase({ paras, memos, prep: split, edit: (d) => { const r = JSON.parse(d.mergeSection(1)); d.mergeParagraph(0, r.para); }, reply: '글 메모' });
  assertKept(c, { reply: '글 메모' }); assertSamePlace(c, '구역 합치고 문단 합치기');
  c = await liveCase({ paras: ['첫', 'abc', '', 'defgh'], memos: [{ p: 2, start: 0, end: 0, text: '빈 메모' }], prep: split, edit: (d) => { const r = JSON.parse(d.mergeSection(1)); d.mergeParagraph(0, r.para); }, reply: '빈 메모' });
  assertKept(c, { reply: '빈 메모' }); assertSamePlace(c, '메모만 든 빈 구역 첫 문단을 앞 구역에 합침');
});

// ── 남의 메모·그새 남이 고친 글 ──

test('편집기가 모르는 남의 메모는 지우지도 옮기지도 않는다(같은 문단 글 넣기)', async () => {
  const { id } = await uploadDoc(srv.base, srv.tokens.a, await makeDoc(['첫', 'abcdefgh', '셋째'], [{ p: 1, start: 2, end: 2, text: '내 빈 메모' }]), 'others.hwpx');
  const w = await working(id);
  const d = open(w.bytes);   // 편집기 창(판 w.v)을 연 뒤에 남이 메모를 단다
  const B = srv.api('b');
  const mb = await B.res(`/api/docs/${id}/memos`, { method: 'POST', body: { ref: 's0/p1', start: 6, end: 6, text: '남의 메모' } });
  assert.equal(mb.status, 200, JSON.stringify(mb.data));
  d.insertText(0, 1, 2, 'XY');
  const out = Buffer.from(d.exportHwpx());
  const now = await working(id);
  const r = await A.res(`/api/docs/${id}/live?base=${now.v}&seq=${(++win) * 1000 + 1}&loaded=${w.v}`, { method: 'PUT', body: out });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const s = (await HwpxDoc.load((await working(id)).bytes)).memos();
  const mine = (await HwpxDoc.load(out)).memos()[0];
  const by = Object.fromEntries(s.map((m) => [m.text.split('\n')[0], m]));
  assert.deepEqual([by['내 빈 메모'].start, by['내 빈 메모'].end], [mine.start, mine.end], '내 메모 = 편집기 자리');
  assert.ok(by['남의 메모'], '남의 메모는 남는다');
  assert.equal(by['남의 메모'].ref, 's0/p1');
  assert.deepEqual([by['남의 메모'].start, by['남의 메모'].end], [8, 8], '남의 메모는 글 넣기만큼 밀린다(옮기지 않음)');
  assert.ok(!(metaOf(id).log || []).some((x) => x.type === 'memo.delete'));
});

test('그새 남이 같은 문단 글을 고쳤으면 메모 자리를 견주지 않는다 — 메모는 남는다', async () => {
  const { id } = await uploadDoc(srv.base, srv.tokens.a, await makeDoc(['첫', 'abcdefgh', '셋째'], [{ p: 1, start: 2, end: 6, text: '글 메모' }]), 'concurrent.hwpx');
  const w = await working(id);
  const dA = open(w.bytes); const dB = open(w.bytes);
  const B = srv.api('b');
  dB.insertText(0, 1, 8, 'Q');
  const rb = await B.res(`/api/docs/${id}/live?base=${w.v}&seq=${(++win) * 1000 + 1}&loaded=${w.v}`, { method: 'PUT', body: Buffer.from(dB.exportHwpx()) });
  assert.equal(rb.status, 200, JSON.stringify(rb.data));
  dA.insertText(0, 1, 2, 'XY');
  const ra = await A.res(`/api/docs/${id}/live?base=${w.v}&seq=${(++win) * 1000 + 1}&loaded=${w.v}`, { method: 'PUT', body: Buffer.from(dA.exportHwpx()) });
  assert.equal(ra.status, 200, JSON.stringify(ra.data));
  const sdoc = await HwpxDoc.load((await working(id)).bytes);
  assert.equal(sdoc.text('s0/p1', 'final'), 'abXYcdefghQ', '두 사람 글이 합쳐진다');
  const s = sdoc.memos();
  assert.equal(s.length, 1, '메모는 남는다');
  assert.equal(s[0].ref, 's0/p1');
  assert.ok(s[0].start >= 2 && s[0].end === 8, `메모는 cdef 를 덮는다: ${JSON.stringify(where(s))}`);
  assert.ok(!(metaOf(id).log || []).some((x) => x.type === 'memo.delete'));
});

// ── 변경 추적으로 ──

test("'변경 추적으로' 문서: 문단 합치기·구역 합치기·메모 옆 글 넣기에서 메모·답글이 남는다(자리는 변경 추적 꼴 — 견주지 않음)", async () => {
  const split = (d) => d.splitSection(0, 2, 0);
  for (const [label, o] of [
    ['메모만 든 빈 첫 문단 합치기', { paras: ['', T, '둘째'], memos: [{ p: 0, start: 0, end: 0, text: '메모' }], edit: (d) => d.mergeParagraph(0, 1) }],
    ['메모 붙은 글 문단 합치기', { paras: ['첫', 'abc', 'def', '넷째'], memos: [{ p: 2, start: 0, end: 3, text: '메모' }], edit: (d) => d.mergeParagraph(0, 2) }],
    ['구역 합치고 문단 합치기', { paras: ['첫', 'abc', 'defgh', '넷째'], memos: [{ p: 1, start: 3, end: 3, text: '메모' }], prep: split, edit: (d) => { const r = JSON.parse(d.mergeSection(1)); d.mergeParagraph(0, r.para); } }],
    ['메모만 든 빈 문단에 글 넣기', { paras: ['첫', '', '셋째'], memos: [{ p: 1, start: 0, end: 0, text: '메모' }], edit: (d) => d.insertText(0, 1, 0, 'XY') }],
  ]) {
    const c = await liveCase({ ...o, track: true, reply: '메모' });
    assertKept(c, { reply: '메모' });
    assert.equal(c.server.length, 1, label);
  }
});
