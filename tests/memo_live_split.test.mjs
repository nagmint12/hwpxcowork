// node --test tests/memo_live_split.test.mjs — 메모 안·옆에서 Enter(문단 나누기)·되돌리기(문단 합치기)를 실시간으로 밀어 넣어도
// 서버 문서의 메모 자리(시작·끝 문단과 글자 자리)와 문단 글이 편집기와 같은가(2026-12-15).
// 한/글 2022(codes_hangul_all p7 '가나[메모 시작]마바[메모 끝]다라' 안 Enter): 메모는 두 문단에 걸친다 — 시작 표지는 앞 문단, 끝 표지는 새 문단.
// 종전 서버는 메모가 걸친 문단을 견주지 않아(alignMemos 는 같은 문단만) 끝 표지가 앞 문단에 남았고, 되돌리기(합치기)는 글 합치기로만 맞춰
// 메모 끝이 엉뚱한 자리에 섰다. 고침 = server/live.js hopMemos(걸친 메모의 시작·끝 표지를 편집기 자리로)·planBreaks physical(걸친 메모가 든
// 문단 합치기는 문단째 합침 — engine/doc.js joinBodyParagraph).
// 편집기 엔진은 RHWP_PKG(없으면 vendor/rhwp/pkg) — 틈 자리 가르기(splitParagraphAtCodeGap)가 없는 엔진이면 splitParagraph 로 가른다(서버 = 편집기만 본다).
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
// 두 문단에 걸친 메모는 memos() 의 end 가 비므로 끝 표지 자리를 memoSpan 으로 본다
const where = (doc) => doc.memos().map((m) => ({ id: m.id, ref: m.ref, start: m.start, end: m.end, endRef: m.endRef, span: doc.memoSpan(m.id) }));
const P = 7;   // codes_hangul_all — '가나[메모 시작]마바[메모 끝]다라'

let srv; let A; let win = 100;
before(async () => { srv = await startServer({ ai: 'off' }); A = srv.api('a'); });
after(async () => { await srv?.stop(); });

const working = async (id) => {
  const w = await A.res(`/api/docs/${id}/file?kind=working`);
  assert.equal(w.status, 200);
  return { v: Number(w.headers.get('x-doc-version')), bytes: Buffer.from(w.data) };
};
const split = (d, off, gap) => (typeof d.splitParagraphAtCodeGap === 'function' ? d.splitParagraphAtCodeGap(0, P, off, gap) : d.splitParagraph(0, P, off));

/** 편집기 문서 d 를 같은 창(loaded 그대로)으로 밀어 넣고 서버 문서가 편집기와 같은지 본다 */
async function pushSame(c, d, label) {
  const out = Buffer.from(d.exportHwpx());
  const w = await working(c.id);
  const res = await A.res(`/api/docs/${c.id}/live?base=${w.v}&seq=${++c.seq}&loaded=${c.loaded}`, { method: 'PUT', body: out });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.clean, true, `${label}: ${JSON.stringify(res.data)}`);
  const head = await HwpxDoc.load(out);
  const sdoc = await HwpxDoc.load((await working(c.id)).bytes);
  assert.deepEqual(where(sdoc), where(head), `${label} — 메모 자리(편집기 → 서버)`);
  const n = head.sections[0].bodyParas.length;
  assert.equal(sdoc.sections[0].bodyParas.length, n, `${label} — 문단 수`);
  for (let i = P; i < Math.min(n, P + 2); i++) assert.equal(sdoc.text(`s0/p${i}`, 'final'), head.text(`s0/p${i}`, 'final'), `${label} — s0/p${i} 글`);
  return head;
}

// spans = 틈 자리 가르기 엔진에서 메모가 두 문단에 걸치는 경우(메모 시작 앞에서 가르면 메모째 새 문단)
for (const [label, off, gap, spans] of [
  ['메모 시작 바로 뒤(틈 안 메모 시작 뒤)', 2, 1, true],
  ['메모 글 가운데', 3, -1, true],
  ['메모 끝 바로 앞', 4, 0, true],
  ['메모 시작 바로 앞', 2, 0, false],
]) {
  test(`메모 안·옆 Enter → 되돌리기(합치기) — ${label}`, async () => {
    const { id } = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(fixture('codes_hangul_all.hwpx')), 'memo-split.hwpx');
    const w = await working(id);
    const c = { id, loaded: w.v, seq: (++win) * 1000 };
    const d = open(w.bytes);
    const before = where(await HwpxDoc.load(w.bytes));
    split(d, off, gap);
    const head = await pushSame(c, d, `${label} 가르기`);
    assert.equal(head.memos().length, before.length, '메모는 남는다(시험 전제)');
    if (spans && typeof d.splitParagraphAtCodeGap === 'function') assert.equal(head.memos()[0].endRef, `s0/p${P + 1}`, '틈 자리 가르기 엔진 = 메모가 두 문단에 걸침(시험 전제)');
    d.mergeParagraph(0, P + 1);
    const back = await pushSame(c, d, `${label} 되돌리기`);
    // 옛 엔진(틈 자리 가르기 없음)은 메모 안 가르기·합치기로 메모 끝이 한 글자 앞에 선다 — 서버 = 편집기만 본다
    if (typeof d.splitParagraphAtCodeGap === 'function') assert.deepEqual(where(back), before, '되돌린 편집기 = 처음(시험 전제)');
  });
}
