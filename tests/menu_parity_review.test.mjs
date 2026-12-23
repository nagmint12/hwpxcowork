// [hwpx-cowork] 2026-12-03 한/글 2022 메뉴 대조 — 편집기 상단 '검토' 메뉴(artifacts/menu-parity-20261202, 감사 audit/format-page-review.md §3·§4).
//  1) 웹 앱 다리(web/cowork-…/review-menu.js — 순수 모듈): 메모·변경 이동 차례, 캐럿 자리의 메모·변경, 항목 켜짐·회색, 모두 적용/모두 취소 길,
//     옛 서버(/changes/reject-all 없음)에서는 /changes/resolve 묶음으로 물러남
//  2) 서버 POST /api/docs/:id/changes/reject-all(변경 내용 모두 거절): 임시 서버(받침 tests/helpers/server.mjs — 빈 포트·임시 data·임시 config)에서
//     변경 추적 문서를 올려 모두 거절 → 변경 0, 결과 글 = /changes/resolve 로 모두 거절한 것과 같음, 보기 전용 사용자는 거절, 변경 없으면 0
//
// 반영 전(고친 사본이 artifacts/menu-parity-20261202/stage/review/ 에 있을 때)에는 그 사본으로 돌린다:
//   MENU_PARITY_REVIEW_STAGE=artifacts/menu-parity-20261202/stage/review node --test tests/menu_parity_review.test.mjs
// → 웹 모듈은 stage 의 web/… 에서 읽고, 서버는 임시 폴더에 '겹친 뿌리'(server/ 를 복사하고 stage 의 server/ 파일을 덮어씀, 그 밖의 폴더는
//   접합(junction)으로 이음 — data/·config.json 은 잇지 않음)를 만들어 그 뿌리의 tests/helpers/server.mjs 로 띄운다(운영 server/ 는 건드리지 않음).
// 변수가 없으면 저장소의 web/·server/ 그대로(부모가 stage 를 옮긴 뒤).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_REL = 'web';   // [2026-12-21] 웹 원본은 루트 web/ 하나(판 폴더는 그 사본)
const STAGE = process.env.MENU_PARITY_REVIEW_STAGE ? path.resolve(ROOT, process.env.MENU_PARITY_REVIEW_STAGE) : null;
const webFile = (name) => {
  const staged = STAGE && path.join(STAGE, WEB_REL, name);
  return staged && fs.existsSync(staged) ? staged : path.join(ROOT, WEB_REL, name);
};

// stage 의 review-menu.js 는 같은 폴더의 annotations.js·menumodel.js 를 부른다 — stage 에 없으면 저장소 판을 옆에 둔 임시 폴더로 읽는다
async function loadReviewMenu() {
  const file = webFile('review-menu.js');
  if (!fs.existsSync(file)) throw new Error(`${file} 이 없습니다 — 반영 전이면 MENU_PARITY_REVIEW_STAGE=artifacts/menu-parity-20261202/stage/review 로 돌리세요`);
  if (path.dirname(file) === path.join(ROOT, WEB_REL)) return import(pathToFileURL(file).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-review-web-'));
  for (const f of ['annotations.js', 'menumodel.js']) fs.copyFileSync(webFile(f), path.join(dir, f));
  fs.copyFileSync(file, path.join(dir, 'review-menu.js'));
  try { return await import(pathToFileURL(path.join(dir, 'review-menu.js')).href); } finally { /* 모듈은 읽힌 뒤라 지워도 된다 */ fs.rmSync(dir, { recursive: true, force: true }); }
}
const RM = await loadReviewMenu();

// ───────── 1) 웹 앱 다리 ─────────
const paras = [
  { ref: 's0/p0', text: '첫째 문단입니다.' },
  { ref: 's0/p1', text: '둘째 문단에 원래 글과 추가한 문장이 있습니다.' },
  { ref: 's0/p2', text: '셋째 문단입니다.' },
];
const memo = (id, ref, start, end, extra = {}) => ({ id, ref, start, end, text: id, author: '홍길동', editable: true, ...extra });
const chg = (id, type, ref, start, end, extra = {}) => ({ id, type, ref, start, end, author: '홍길동', ...extra });

function fakeStore(over = {}) {
  const calls = [];
  const s = {
    paragraphs: paras,
    memos: [memo('m2', 's0/p1', 3, 6), memo('m1', 's0/p0', 0, 2), memo('m3', 's0/p2', 1, 3, { editable: false }), memo('mr', 's0/p2', 5, 6, { thread: { resolved: true } })],
    changes: [chg(2, 'Delete', 's0/p1', 10, 10), chg(1, 'Insert', 's0/p1', 32, 45), chg(4, 'Insert', 's0/p2', 0, 3), chg(5, 'Delete', 's0/p2', 0, 0)],
    sel: { ref: 's0/p1', start: 4, end: 4, collapsed: true },
    settings: { editMode: 'realtime', track: 'final' }, canConfigure: true, info: {}, showResolved: false,
    ...over,
  };
  const d = {
    s, base: '/api/docs/X',
    editor: { getSelection: async () => s.sel },
    canDecide: () => true, realtime: () => s.settings?.editMode === 'realtime',
    deleteMemo: async (m) => { calls.push(['deleteMemo', m.id]); return true; },
    resolveChange: async (items, mode) => {
      calls.push(['resolve', mode, items.map((x) => x.id).sort()]);
      const done = new Set(items.map((x) => x.id)); s.changes = s.changes.filter((c) => !done.has(c.id));   // store 가 다시 읽은 것처럼
    },
    patchSettings: async (p) => { calls.push(['settings', p]); s.settings = { ...s.settings, ...p }; },
    refresh: async () => { calls.push(['refresh']); },
  };
  return { s, d, calls };
}
function bridgeFor(st, { api, confirmOk = true, memos = false } = {}) {
  const log = [];
  const b = RM.createCoworkReview({
    d: st.d, ready: () => true,
    memosOn: () => memos, toggleMemos: () => log.push(['toggleMemos']), newMemo: () => log.push(['newMemo']),
    focus: (r) => log.push(['focus', r.ref, r.start]), activate: (a) => log.push(['activate', a.kind, a.id]),
    api: api || (async (p, o) => { log.push(['api', p, o?.method || 'GET', o?.body]); return {}; }),
    toast: (m) => log.push(['toast', m]), toastError: (e) => log.push(['error', e.message]), confirm: () => confirmOk,
  });
  return { b, log };
}

test('검토 다리 — 이동 차례: 메모는 문서 차례(해결된 메모 빼고), 변경은 교체 짝을 한 묶음으로', () => {
  const { s } = fakeStore();
  assert.deepEqual(RM.memoStops(s).map((x) => x.memo.id), ['m1', 'm2', 'm3']);
  assert.deepEqual(RM.memoStops({ ...s, showResolved: true }).map((x) => x.memo.id), ['m1', 'm2', 'm3', 'mr']);
  const groups = RM.changeStops(s);
  assert.deepEqual(groups.map((g) => g.ids.sort()), [[2], [1], [4, 5]], '같은 자리 지움+넣음(교체)은 한 묶음');
  const c = RM.caretOf(s.sel);
  assert.equal(RM.stepFrom(RM.memoStops(s), c, 1).memo.id, 'm3', '캐럿(p1:4) 뒤 첫 메모');
  assert.equal(RM.stepFrom(RM.memoStops(s), c, -1).memo.id, 'm2', 'm2 는 p1:3 에서 시작 — 캐럿 앞');
  assert.equal(RM.stepFrom(RM.memoStops(s), { ref: 's0/p2', start: 9 }, 1), null, '문서 끝에서 돌지 않음');
  assert.equal(RM.stepFrom(RM.memoStops(s), null, -1).memo.id, 'm3', '캐럿 없음 → 끝');
  // 지움 #2 의 자리는 앞뒤 한 글자(9..11) — 캐럿이 그 시작(9)이면 '다음'은 그 뒤 것, '정한 뒤 다음'(inclusive)은 그 자리 것
  assert.deepEqual(RM.stepFrom(groups, { ref: 's0/p1', start: 9 }, 1).ids, [1]);
  assert.deepEqual(RM.stepFrom(groups, { ref: 's0/p1', start: 9 }, 1, { inclusive: true }).ids, [2]);
  assert.deepEqual(RM.stepFrom(groups, { ref: 's0/p1', start: 8 }, 1).ids, [2]);
  assert.deepEqual(RM.stepFrom(groups, { ref: 's0/p2', start: 0 }, -1).ids, [1]);
});

test('검토 다리 — 캐럿 자리의 메모·변경과 항목 켜짐', () => {
  const { s } = fakeStore();
  assert.equal(RM.memoAt(s, RM.caretOf(s.sel)).id, 'm2');
  assert.equal(RM.memoAt(s, RM.caretOf({ ref: 's0/p1', start: 20, end: 20, collapsed: true })), null);
  assert.deepEqual(RM.changesAt(s, RM.caretOf({ ref: 's0/p1', start: 9, end: 9, collapsed: true })).map((g) => g.ids), [[2]]);
  assert.deepEqual(RM.changesAt(s, RM.caretOf({ ref: 's0/p1', start: 5, end: 40, refs: ['s0/p1'] })).map((g) => g.ids.sort()), [[2], [1]], '블록 안 변경 모두');
  assert.deepEqual(RM.changesAt(s, RM.caretOf({ ref: 's0/p0', start: 3, end: 2, refs: ['s0/p0', 's0/p1'] })).map((g) => g.ids), [], '둘째 문단 2까지 — 닿는 변경 없음');
  assert.equal(RM.caretOf({ gone: true }), null);

  const st = fakeStore();
  const { b } = bridgeFor(st);
  const on = (c) => b.enabled(c);
  assert.equal(on('review:memo-new'), true);
  assert.equal(on('review:memo-delete'), true, 'm2 는 내 메모');
  assert.equal(on('review:change-accept'), false, '캐럿(p1:4)에 변경 없음');
  assert.equal(on('review:change-accept-all'), true);
  assert.equal(on('review:change-reject-all'), true);
  assert.equal(on('review:track-changes'), true);
  assert.equal(b.checked('review:track-changes'), false);
  assert.equal(on('review:unknown'), false);
  st.s.sel = { ref: 's0/p2', start: 2, end: 2, collapsed: true };
  assert.equal(on('review:memo-delete'), false, 'm3 는 남의 메모');
  assert.equal(on('review:change-reject'), true);
  st.s.settings = { editMode: 'review', track: 'final' };
  assert.equal(on('review:track-changes'), false, '승인 후 반영 문서에는 실시간 편집 기록 설정이 없다');
  st.s.canConfigure = false; st.s.settings = { editMode: 'realtime', track: 'tracked' };
  assert.equal(on('review:track-changes'), false, '설정 권한 없음');
  assert.equal(b.checked('review:track-changes'), true);
  st.d.canDecide = () => false;
  assert.equal(on('review:change-reject-all'), false, '수정 권한 없음(읽기 전용)');
  assert.equal(on('review:memo-new'), true, '메모는 읽기 전용에서도');
  st.s.changes = []; st.d.canDecide = () => true;
  assert.equal(on('review:change-accept-all'), false);
  assert.equal(on('review:change-next'), false);
});

test('검토 다리 — 실행: 적용 후 다음, 메모 지우기, 이동, 추적 켜기, 모두 적용·모두 취소', async () => {
  const st = fakeStore({ sel: { ref: 's0/p1', start: 9, end: 9, collapsed: true } });
  const { b, log } = bridgeFor(st);
  await b.run('review:change-accept-next');
  assert.deepEqual(st.calls[0], ['resolve', 'accept', [2]]);
  assert.deepEqual(log.filter((x) => x[0] === 'focus'), [['focus', 's0/p1', 32]], '정한 뒤 캐럿 뒤 첫 변경(넣음 #1 — 넣은 글 자리)으로');
  st.s.sel = { ref: 's0/p1', start: 4, end: 4, collapsed: true };
  await b.run('review:memo-delete');
  assert.deepEqual(st.calls.at(-1), ['deleteMemo', 'm2']);
  log.length = 0;
  await b.run('review:memo-next');
  assert.deepEqual(log, [['activate', 'memo', 'm3'], ['focus', 's0/p2', 1]]);
  await b.run('review:track-changes');
  assert.deepEqual(st.calls.at(-1), ['settings', { track: 'tracked' }]);
  log.length = 0;
  await b.run('review:change-accept-all');
  assert.deepEqual(log[0], ['api', '/api/docs/X/changes/accept-all', 'POST', undefined]);
  log.length = 0;
  await b.run('review:change-reject-all');
  assert.deepEqual(log[0], ['api', '/api/docs/X/changes/reject-all', 'POST', undefined]);
  // 확인 창에서 취소하면 아무것도 부르지 않는다
  const st2 = fakeStore();
  const b2 = bridgeFor(st2, { confirmOk: false });
  await b2.b.run('review:change-reject-all');
  assert.equal(b2.log.some((x) => x[0] === 'api'), false);
  // 켜지지 않은 명령은 실행하지 않는다
  const st3 = fakeStore({ changes: [] });
  const b3 = bridgeFor(st3);
  assert.equal(b3.b.run('review:change-reject-all'), undefined);
});

test('모두 취소 — 옛 서버(/changes/reject-all 없음, 404)면 /changes/resolve 묶음(100개씩, 매번 다시 읽음)으로 물러난다', async () => {
  let left = Array.from({ length: 230 }, (_, i) => ({ id: i + 1 }));
  const seen = [];
  const api = async (p, o = {}) => {
    seen.push(`${o.method || 'GET'} ${p}`);
    if (p.endsWith('/reject-all')) throw Object.assign(new Error('404'), { status: 404, data: {} });
    if (p.endsWith('/changes') && !o.method) return left.map((c) => ({ ...c }));
    if (p.endsWith('/changes/resolve')) {
      assert.ok(o.body.ids.length <= 100 && o.body.mode === 'reject');
      const gone = new Set(o.body.ids);
      left = left.filter((c) => !gone.has(c.id)).map((c, i) => ({ id: i + 1 }));   // 엔진처럼 번호를 다시 매김
      return { ok: true };
    }
    throw new Error(`모르는 길 ${p}`);
  };
  assert.equal(await RM.rejectAllChanges(api, '/api/docs/X'), 230);
  assert.equal(left.length, 0);
  assert.equal(seen.filter((x) => x.endsWith('/changes/resolve')).length, 3);
  // 문서 없음(404 NO_DOC)·권한 없음(403)은 물러나지 않고 그대로 던진다
  await assert.rejects(RM.rejectAllChanges(async () => { throw Object.assign(new Error('없음'), { status: 404, code: 'NO_DOC' }); }, '/x'), /없음/);
  await assert.rejects(RM.rejectAllChanges(async () => { throw Object.assign(new Error('권한'), { status: 403 }); }, '/x'), /권한/);
});

// ───────── 2) 서버 /changes/reject-all ─────────

/** stage 사본으로 서버를 띄울 겹친 뿌리 → { root, cleanup } */
function overlayRoot(stage) {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-review-root-'));
  const links = [];
  const SKIP = new Set(['server', 'tests', 'data', 'config.json', '.git', 'artifacts', 'backups']);
  for (const e of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const src = path.join(ROOT, e.name); const dst = path.join(T, e.name);
    try {
      if (e.isDirectory()) { fs.symlinkSync(src, dst, 'junction'); links.push(dst); }
      else if (e.isFile() && fs.statSync(src).size < 2 * 1024 * 1024) fs.copyFileSync(src, dst);
    } catch { /* 이름이 이상한 파일(nul 등)은 건너뜀 */ }
  }
  fs.cpSync(path.join(ROOT, 'server'), path.join(T, 'server'), { recursive: true });
  fs.cpSync(path.join(stage, 'server'), path.join(T, 'server'), { recursive: true, force: true });
  fs.mkdirSync(path.join(T, 'tests'));
  fs.cpSync(path.join(ROOT, 'tests', 'helpers'), path.join(T, 'tests', 'helpers'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'tests', 'fixtures'), path.join(T, 'tests', 'fixtures'), 'junction'); links.push(path.join(T, 'tests', 'fixtures'));
  return {
    root: T,
    cleanup() {
      // 접합을 먼저 끊는다(그 안을 지우지 않게) — 끊긴 것만 남은 뒤 복사본을 지운다
      for (const l of links) { try { fs.unlinkSync(l); } catch { try { fs.rmdirSync(l); } catch { /* 남김 */ } } }
      if (links.every((l) => !fs.existsSync(l))) fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

test('서버 POST /changes/reject-all — 모두 거절 = resolve 로 모두 거절한 것과 같은 글, 권한·빈 문서', { timeout: 120000 }, async () => {
  const ov = STAGE ? overlayRoot(STAGE) : null;
  const helpers = await import(pathToFileURL(path.join(ov ? ov.root : ROOT, 'tests', 'helpers', 'server.mjs')).href);
  const users = [{ name: '관리자', role: 'admin' }, { name: '홍길동', role: 'editor' }, { name: '김검토', role: 'editor' }, { name: '박보기', role: 'viewer' }];
  const srv = await helpers.startServer({ users });
  try {
    const A = srv.api('a');
    const V = srv.api(srv.userList.find((u) => u.role === 'viewer').token);
    const fx = helpers.fixture('tool_memo_tracked.hwpx');
    const d1 = await helpers.uploadDoc(srv.base, srv.tokens.a, fx, '모두 거절.hwpx');
    const d2 = await helpers.uploadDoc(srv.base, srv.tokens.a, fx, '묶음 거절.hwpx');
    const ch1 = await A(`/api/docs/${d1.id}/changes`);
    assert.ok(ch1.length >= 2, `변경 추적 문서(${ch1.length})`);

    const denied = await V.res(`/api/docs/${d1.id}/changes/reject-all`, { method: 'POST' });
    assert.equal(denied.ok, false, `보기 전용은 거절(${denied.status})`);
    assert.equal((await A(`/api/docs/${d1.id}/changes`)).length, ch1.length, '거절된 요청은 아무것도 바꾸지 않음');

    const r = await A(`/api/docs/${d1.id}/changes/reject-all`, { method: 'POST' });
    assert.equal(r.rejected, ch1.length);
    assert.deepEqual(await A(`/api/docs/${d1.id}/changes`), []);

    const ids = (await A(`/api/docs/${d2.id}/changes`)).map((c) => c.id);
    await A(`/api/docs/${d2.id}/changes/resolve`, { method: 'POST', body: { ids, mode: 'reject' } });
    const text = async (id) => (await A(`/api/docs/${id}/paragraphs`)).map((p) => `${p.ref}\t${p.text}`);
    const t1 = await text(d1.id);
    assert.deepEqual(t1, await text(d2.id), '결과 글 = /changes/resolve 로 모두 거절');
    assert.ok(t1.some((l) => l.includes('원래')) && !t1.some((l) => l.includes('AI가 추가한 문장')), '지운 글은 돌아오고 넣은 글은 빠짐');

    const again = await A(`/api/docs/${d1.id}/changes/reject-all`, { method: 'POST' });
    assert.equal(again.rejected, 0, '변경이 없으면 0');
    const hist = await A.res(`/api/docs/${d1.id}/history`);
    if (hist.ok) assert.ok(JSON.stringify(hist.data).includes('모두 거절'), '기록 한 줄(변경 n건 모두 거절)');
  } finally {
    await srv.stop();
    ov?.cleanup();
  }
});
