// node --test tests/memo_sync.test.mjs — 편집기 메모 맞추기 판정(web/cowork-…/memo-sync.js, 2026-12-02)과 그 전제(서버 메모 fieldId = 편집기 엔진 메모 id).
//  편집기(web/…/editor.js)는 메모만 바뀐 판을 다시 열지 않았다 → 문서를 연 뒤 서버에서 생긴 메모의 [메모 시작]·[메모 끝] 이 편집기 엔진 문서에 없었다
//  (artifacts/codes-audit-20261202/1-memo-codes.md). 고친 편집기는 엔진 메모 id 와 서버 메모 fieldId 를 견줘 다르면 다시 연다.
//  ① 판정 규칙(순수 함수) ② 실제 서버(임시 — tests/helpers/server.mjs)에 메모를 달고 완료해도: 서버 fieldId = 그 작업본을 실은 엔진 id,
//     연 판의 엔진에는 없음 → 판정 '더할 것' 그 id 하나 → 새 작업본을 실으면 차이 없음 → 완료는 id 를 바꾸지 않음(다시 열 일 없음)
//     · 다시 연 엔진 문서에 [메모 시작]·[메모 끝] 표지(조판 부호 보기)
//  이 파일은 tests/ 와 후보 폴더(artifacts/memo-sync-20261202/tests/) 어디서든 돈다 — 판정 모듈은 같은 상대 자리(../web/<판>/memo-sync.js)에서 읽는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.existsSync(path.join(here, '..', 'server', 'index.js')) ? path.resolve(here, '..') : path.resolve(here, '..', '..', '..');
// [hwpx-cowork] 2026-12-21 웹 원본은 루트 web/ 하나다(판 폴더는 scripts/web-release.mjs 가 만드는 사본) — 시험은 원본을 읽는다.
const { countIds, serverMemoIds, memoDiff, memoBaseline, addOk } = await import(pathToFileURL(path.join(here, '..', 'web', 'memo-sync.js')).href);
const { startServer, uploadDoc, fixture } = await import(pathToFileURL(path.join(root, 'tests', 'helpers', 'server.mjs')).href);

const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const ids = (...xs) => countIds(xs);
const diff = (o) => memoDiff(o);

test('판정: 연 뒤 서버에 생긴 메모 = 더할 것, 서버에서 지운 메모 = 뺄 것', () => {
  const E0 = ids('a', 'b');
  assert.deepEqual(diff({ server: ids('a', 'b', 'm'), engine: E0, opened: E0 }), { add: ['m'], drop: [] });
  assert.deepEqual(diff({ server: ids('a'), engine: E0, opened: E0 }), { add: [], drop: ['b'] });
  // 완료·답글·본문만 바뀜(id 같음) — 다시 열 일 없음
  assert.deepEqual(diff({ server: ids('a', 'b'), engine: E0, opened: E0 }), { add: [], drop: [] });
});

test('판정: 편집기에서 내가 한 일은 서버 쪽 바뀜으로 보지 않는다', () => {
  const E0 = ids('a', 'b');
  // 내가 편집기에서 메모 글을 지움(승인 방식 수정본·아직 밀어 넣지 않은 실시간) — 서버에는 아직 있다
  assert.deepEqual(diff({ server: ids('a', 'b'), engine: ids('a'), opened: E0 }), { add: [], drop: [] });
  // 편집기 안 붙이기로 새로 생긴 메모(새 id) — 서버에는 없다
  assert.deepEqual(diff({ server: ids('a', 'b'), engine: ids('a', 'b', 'z'), opened: E0 }), { add: [], drop: [] });
  // 내가 지운 메모를 남도 서버에서 지움 — 둘 다 없으면 할 일 없음
  assert.deepEqual(diff({ server: ids('a'), engine: ids('a'), opened: E0 }), { add: [], drop: [] });
});

test('판정: 같은 id 가 겹친 메모(한/글 복사)는 수로 센다', () => {
  const E0 = ids('x', 'x', 'x');
  assert.deepEqual(diff({ server: ids('x', 'x', 'x'), engine: E0, opened: E0 }), { add: [], drop: [] });
  assert.deepEqual(diff({ server: ids('x', 'x', 'x', 'x'), engine: E0, opened: E0 }), { add: ['x'], drop: [] });
  assert.deepEqual(diff({ server: ids('x'), engine: E0, opened: E0 }), { add: [], drop: ['x', 'x'] });
});

test('판정: 실은 판에서부터 다른 것(엔진이 못 읽는 자리의 메모)은 ok — 그 위에 새로 생긴 것만', () => {
  const E0 = ids('a');
  const { okMissing, okExtra } = memoBaseline(ids('a', 'p'), ids('a', 'q'));
  assert.deepEqual([...okMissing], [['p', 1]]);
  assert.deepEqual([...okExtra], [['q', 1]]);
  assert.deepEqual(diff({ server: ids('a', 'p', 'm'), engine: E0, opened: E0, okMissing, okExtra }), { add: ['m'], drop: [] });
  // 다시 열어도 같은 차이는 ok 에 더해 넘긴다
  const ok = addOk(new Map(), ['m']);
  assert.deepEqual(diff({ server: ids('a', 'p', 'm'), engine: E0, opened: E0, okMissing: addOk(okMissing, ['m']) }), { add: [], drop: [] });
  assert.equal(ok.get('m'), 1);
});

test('서버 목록: 지운 개체 안 메모(hidden)·fieldId 없는 것은 빼고, 수·글 id 는 같은 열쇠', () => {
  const S = serverMemoIds([{ fieldId: '12' }, { fieldId: '12' }, { fieldId: '7', hidden: true }, { id: 'memo9' }, null]);
  assert.deepEqual([...S], [['12', 2]]);
  assert.deepEqual([...countIds([12, '12', null, ''])], [['12', 2]]);
});

test('고정 시험지: 서버 엔진 fieldId 다중 집합 = 편집기 엔진 id 다중 집합(겹친 id 문서 포함)', async () => {
  const { HwpxDoc } = await import(pathToFileURL(path.join(root, 'engine', 'doc.js')).href);
  for (const name of ['codes_hangul_all.hwpx', 'codes_hangul_codeonly.hwpx', 'numbering/probe_cells.hwpx', 'numbering/probe_objects.hwpx', 'tool_memo_tracked.hwpx']) {
    const buf = fs.readFileSync(fixture(name));
    const S = serverMemoIds((await HwpxDoc.load(buf)).memos());
    const w = new mod.HwpDocument(new Uint8Array(buf));
    const E = countIds(JSON.parse(w.getMemoList()).map((m) => m.id));
    assert.ok(S.size > 0, `${name}: 메모가 있다`);
    assert.deepEqual(memoDiff({ server: S, engine: E, opened: E }), { add: [], drop: [] }, name);
    assert.deepEqual(memoBaseline(S, E), { okMissing: new Map(), okExtra: new Map() }, name);
  }
});

/** 쪽 0 의 문단 pi 글 조각(x 차례, 조판 부호 보기 켬) */
function runs(bytes, pi) {
  const doc = new mod.HwpDocument(new Uint8Array(bytes));
  doc.setShowControlCodes(true);
  const out = [];
  (function walk(n) {
    if (n.type === 'TextLine' && n.pi === pi) for (const c of n.children) if (c.type === 'TextRun' && c.text) out.push({ t: c.text, x: c.bbox.x });
    for (const c of n.children ?? []) walk(c);
  })(JSON.parse(doc.getPageRenderTree(0)));
  return out.sort((a, b) => a.x - b.x).map((r) => r.t);
}
const engineIds = (bytes) => countIds(JSON.parse(new mod.HwpDocument(new Uint8Array(bytes)).getMemoList()).map((m) => m.id));

test('임시 서버: 셸 메모 달기(POST /memos) → 판정 "더할 것" = 그 메모 fieldId → 새 작업본엔 [메모 시작]·[메모 끝] · 완료는 id 그대로', async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const A = srv.api('admin');
    const d = await uploadDoc(srv.base, srv.tokens.admin, fixture('codes_hangul_all.hwpx'));
    const D = `/api/docs/${d.id}`;
    // 편집기가 연 순간의 작업본
    const opened = await A(`${D}/file?kind=working`);
    const E0 = engineIds(opened);
    assert.deepEqual(memoDiff({ server: serverMemoIds(await A(`${D}/memos`)), engine: E0, opened: E0 }), { add: [], drop: [] }, '연 순간 같음');
    assert.deepEqual(runs(opened, 3), ['가나', '[표]', '다라'], '연 문서 문단 3 은 메모 부호 없음');
    // 셸의 메모 달기(store.addMemo 와 같은 길)
    const m = await A(`${D}/memos`, { method: 'POST', body: { ref: 's0/p3', start: 0, end: 2, text: '세션 중에 단 메모' } });
    const S1 = serverMemoIds(await A(`${D}/memos`));
    const fid = String(m.fieldId);
    assert.ok(fid && S1.get(fid) === 1, '새 메모의 fieldId');
    assert.deepEqual(memoDiff({ server: S1, engine: E0, opened: E0 }), { add: [fid], drop: [] }, '편집기(연 판)에 없는 메모 하나');
    // 다시 실은 작업본: 엔진 id 에 그 fieldId 가 있고 차이 없음, 표지가 그려진다
    const after = await A(`${D}/file?kind=working`);
    const E1 = engineIds(after);
    assert.equal(E1.get(fid), 1, '다시 실은 엔진에 같은 id');
    assert.deepEqual(memoDiff({ server: S1, engine: E1, opened: E1 }), { add: [], drop: [] });
    assert.deepEqual(runs(after, 3), ['[메모 시작]', '가나', '[메모 끝]', '[표]', '다라'], '문단 3 [메모 시작] 가나 [메모 끝]');
    // 완료(해결) — 서버 id 그대로 → 다시 열 일 없음, 작업본 표지도 그대로
    await A(`${D}/memos/${encodeURIComponent(m.id)}/resolve`, { method: 'POST', body: { resolved: true } });
    const S2 = serverMemoIds(await A(`${D}/memos`));
    assert.deepEqual(memoDiff({ server: S2, engine: E1, opened: E1 }), { add: [], drop: [] }, '완료는 다시 열기 없음');
    assert.deepEqual(runs(await A(`${D}/file?kind=working`), 3), ['[메모 시작]', '가나', '[메모 끝]', '[표]', '다라'], '완료 뒤에도 표지');
    // 지우기 — 다시 실은 편집기(E1)에는 있고 서버엔 없음 = 뺄 것
    await A(`${D}/memos/${encodeURIComponent(m.id)}`, { method: 'DELETE' });
    assert.deepEqual(memoDiff({ server: serverMemoIds(await A(`${D}/memos`)), engine: E1, opened: E1 }), { add: [], drop: [fid] }, '서버에서 지운 메모');
  } finally {
    await srv.stop();
  }
});
