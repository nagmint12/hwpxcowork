// 읽기 전용 meta 사본(server/store.js peekMeta·peekList, server/service.js _metaView — 2026-11-24 문서 열기 속도).
// 문서를 열면 문서 API 열몇 개가 저마다 meta.json(제안이 많은 문서는 수 MB)을 두세 번씩 다시 해석해 서버가 그동안 멈췄다 — 보기만 하는 길은
// 파일이 그대로면(수정 시각·크기·파일 번호) 다시 읽지 않는 공유 사본을 쓴다. 지켜야 할 것:
//   ① 파일이 바뀌면(이 프로세스의 저장이든 밖에서 바꾼 것이든) 다음 읽기는 새 내용이다.
//   ② 보기 경로는 공유 사본을 고치지 않는다(HWPX_META_FREEZE=1 로 얼려 두면 고치는 순간 500 이 난다).
//   ③ 끄기(HWPX_META_CACHE=0)·상한(HWPX_META_CACHE_MB).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../server/store.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const STORE_URL = pathToFileURL(path.join(here, '..', 'server', 'store.js')).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-meta-'));
  const store = new Store(dir);
  const write = (id, meta) => {
    fs.mkdirSync(path.join(dir, 'docs', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'docs', id, 'meta.json'), JSON.stringify(meta));
  };
  return { dir, store, write, file: (id) => path.join(dir, 'docs', id, 'meta.json'), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('peekMeta: 파일이 그대로면 같은 객체, 바뀌면(저장·밖에서 바꿈·지움) 새 내용', async () => {
  const t = tmpStore();
  try {
    t.write('doc1', { id: 'doc1', title: '처음', version: 1, updatedAt: '2026-11-24T00:00:00.000Z' });
    const a = t.store.peekMeta('doc1');
    assert.equal(a.title, '처음');
    assert.equal(t.store.peekMeta('doc1'), a, '파일이 그대로면 같은 객체(다시 읽지 않는다)');
    assert.notEqual(t.store.readMeta('doc1'), t.store.readMeta('doc1'), 'readMeta 는 늘 새 사본(고쳐서 저장할 때 쓴다)');
    assert.deepEqual(t.store.readMeta('doc1'), a);

    // 이 프로세스의 저장: 곧바로 새 내용(같은 밀리초 안에 써도)
    const m = t.store.readMeta('doc1'); m.title = '저장함'; m.version = 2;
    t.store.saveMeta(m);
    const b = t.store.peekMeta('doc1');
    assert.notEqual(b, a); assert.equal(b.title, '저장함'); assert.equal(b.version, 2);
    assert.equal(a.title, '처음', '예전에 받은 사본은 그대로다(저장할 meta 와 다른 객체)');
    const q = t.store.readMeta('doc1'); q.title = '조용히';
    t.store.saveMetaQuiet(q);
    assert.equal(t.store.peekMeta('doc1').title, '조용히');

    // 밖에서 바꿈 ①: 새 파일로 바꿔 끼움(다른 프로세스의 원자적 쓰기)
    const before = t.store.peekMeta('doc1');
    fs.writeFileSync(`${t.file('doc1')}.x`, JSON.stringify({ ...q, title: '밖에서 바꿔 끼움' }));
    fs.renameSync(`${t.file('doc1')}.x`, t.file('doc1'));
    const c = t.store.peekMeta('doc1');
    assert.notEqual(c, before); assert.equal(c.title, '밖에서 바꿔 끼움');
    // 밖에서 바꿈 ②: 같은 파일에 덮어씀(글자 수가 같아도 수정 시각이 다르다)
    await sleep(20);
    fs.writeFileSync(t.file('doc1'), JSON.stringify({ ...q, title: '밖에서 덮어써 바꿈' }));
    assert.equal(t.store.peekMeta('doc1').title, '밖에서 덮어써 바꿈');
    await sleep(20);
    fs.writeFileSync(t.file('doc1'), JSON.stringify({ ...q, title: '밖에서 덮어써 고침' }));   // 글자 수가 같다
    assert.equal(t.store.peekMeta('doc1').title, '밖에서 덮어써 고침');

    // 지움·없는 문서·틀린 id
    fs.rmSync(t.file('doc1'));
    assert.equal(t.store.peekMeta('doc1'), null);
    assert.equal(t.store.peekMeta('nothere'), null);
    assert.equal(t.store.peekMeta('../x'), null);
    assert.equal(t.store.peekMeta(undefined), null);
    t.write('doc1', { id: 'doc1', title: '다시 만듦', version: 1 });
    assert.equal(t.store.peekMeta('doc1').title, '다시 만듦');
    t.store.remove('doc1');
    assert.equal(t.store.peekMeta('doc1'), null);
  } finally { t.done(); }
});

test('peekList: list() 와 같은 문서·같은 차례, 문서마다 peekMeta 와 같은 객체', () => {
  const t = tmpStore();
  try {
    t.write('aaa', { id: 'aaa', title: '가', updatedAt: '2026-11-01T00:00:00.000Z' });
    t.write('bbb', { id: 'bbb', title: '나', updatedAt: '2026-11-03T00:00:00.000Z' });
    t.write('ccc', { id: 'ccc', title: '다', updatedAt: '2026-11-02T00:00:00.000Z' });
    fs.mkdirSync(path.join(t.dir, 'docs', 'empty'));                 // meta 없는 폴더
    fs.mkdirSync(path.join(t.dir, 'docs', 'bad name!'));              // id 꼴이 아닌 폴더
    fs.writeFileSync(path.join(t.dir, 'docs', 'stray.txt'), 'x');     // 폴더가 아닌 것
    const list = t.store.peekList();
    assert.deepEqual(list.map((m) => m.id), ['bbb', 'ccc', 'aaa']);
    assert.deepEqual(list, t.store.list());
    for (const m of list) assert.equal(t.store.peekMeta(m.id), m);
    assert.deepEqual(t.store.peekList().map((m) => m.title), ['나', '다', '가']);
    for (const [i, m] of t.store.peekList().entries()) assert.equal(m, list[i], '파일이 그대로면 같은 객체');
    // 하나만 바꾸면 그것만 새 객체
    const m = t.store.readMeta('aaa'); m.title = '가2'; t.store.saveMeta(m);
    const next = t.store.peekList();
    assert.equal(next[0].id, 'aaa', '저장하면 수정 시각이 바뀌어 맨 앞');
    assert.equal(next[0].title, '가2');
    assert.equal(next.find((x) => x.id === 'bbb'), list[0]);
  } finally { t.done(); }
});

// 환경 변수는 모듈을 읽을 때 정해지므로 따로 띄운 프로세스에서 본다
function inChild(env, code) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, ...env }, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, `하위 프로세스 실패: ${r.stderr}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

test('끄기 HWPX_META_CACHE=0: peekMeta 가 매번 새로 읽는다 · 상한 HWPX_META_CACHE_MB: 오래 안 쓴 것부터 버린다', () => {
  const t = tmpStore();
  try {
    const pad = 'x'.repeat(3 * 1024 * 1024);   // meta 하나 3MB
    for (const id of ['d1', 'd2', 'd3', 'd4']) t.write(id, { id, title: id, pad });
    const code = `
      import { Store } from ${JSON.stringify(STORE_URL)};
      const s = new Store(${JSON.stringify(t.dir)});
      const a = s.peekMeta('d1'); const same = s.peekMeta('d1') === a;
      for (const id of ['d2', 'd3', 'd4']) s.peekMeta(id);
      console.log(JSON.stringify({ same, kept: [...s._peek.keys()], bytes: s._peekBytes, d1Again: s.peekMeta('d1') === a, title: s.peekMeta('d1').title }));
    `;
    const off = inChild({ HWPX_META_CACHE: '0' }, code);
    assert.equal(off.same, false, '끄면 매번 새 사본');
    assert.deepEqual(off.kept, []);
    const capped = inChild({ HWPX_META_CACHE: '', HWPX_META_CACHE_MB: '8' }, code);   // 8MB: 3MB 짜리 둘까지
    assert.equal(capped.same, true);
    assert.deepEqual(capped.kept, ['d3', 'd4'], '오래 안 쓴 d1·d2 를 버렸다');
    assert.ok(capped.bytes <= 8 * 1024 * 1024);
    assert.equal(capped.d1Again, false, '버린 것은 다시 읽는다');
    assert.equal(capped.title, 'd1');
    const roomy = inChild({ HWPX_META_CACHE: '', HWPX_META_CACHE_MB: '64' }, code);
    assert.deepEqual(roomy.kept, ['d1', 'd2', 'd3', 'd4']);
    assert.equal(roomy.d1Again, true);
  } finally { t.done(); }
});

test('서버(읽기 전용 사본을 얼림): 보기 경로가 사본을 고치지 않고, 고친 뒤·밖에서 바꾼 뒤의 읽기는 새 내용', async () => {
  const srv = await startServer({ env: { HWPX_META_FREEZE: '1' } });
  try {
    const A = srv.api('a'); const ADM = srv.api('admin');
    const d = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'), '사본 시험.hwpx');
    const D = `/api/docs/${d.id}`;
    const READS = [
      '/api/me', '/api/docs', '/api/library', '/api/automation/status', '/api/agent/status',
      D, `${D}/memos`, `${D}/proposals`, `${D}/changes`, `${D}/requests`, `${D}/attachments`, `${D}/history`, `${D}/review`,
      `${D}/paragraphs?view=final`, `${D}/paragraphs?view=markup`, `${D}/tables`, `${D}/file?kind=working`, `${D}/file?kind=tracked`,
      `${D}/drafts/mine`, `${D}/change-requests`, `${D}/departure-saves`,
    ];
    const sweep = async (label) => {
      for (const p of READS) {
        const r = await A.res(p);
        assert.ok(r.status < 500, `${label}: GET ${p} → ${r.status} ${Buffer.isBuffer(r.data) ? '' : JSON.stringify(r.data).slice(0, 300)}`);
      }
    };
    await sweep('처음'); await sweep('두 번째(사본에서)');

    // 고친다(메모 → 기록이 하나 는다) → 모든 읽기가 새 상태
    const v0 = (await A(D)).version;
    await A(`${D}/memos`, { method: 'POST', body: { ref: 's0/p1', start: 0, end: 2, text: '사본 시험 메모' } });
    const info = await A(D);
    assert.equal(info.version, v0 + 1);
    assert.ok((await A(`${D}/memos`)).some((m) => /사본 시험 메모/.test(JSON.stringify(m))));
    assert.equal((await A('/api/docs')).find((x) => x.id === d.id).version, v0 + 1, '문서 목록도 새 기록');
    assert.deepEqual((await A(`${D}/history`)).versions.map((x) => x.n), [1, 2], '기록 목록도 새 상태');
    await sweep('메모 뒤');

    // 이름 바꾸기(meta 만 바뀐다)
    await A(D, { method: 'PATCH', body: { title: '이름 바꿈' } });
    assert.equal((await A(D)).title, '이름 바꿈');
    assert.equal((await A('/api/docs')).find((x) => x.id === d.id).title, '이름 바꿈');

    // 밖에서 meta.json 을 바꾼다(다른 프로세스·손으로 고침) → 다음 읽기가 알아본다
    const file = path.join(srv.dataDir, 'docs', d.id, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
    meta.title = '밖에서 바꾼 이름';
    await sleep(20);
    fs.writeFileSync(file, JSON.stringify(meta, null, 1));
    assert.equal((await A(D)).title, '밖에서 바꾼 이름');
    assert.equal((await ADM('/api/docs')).find((x) => x.id === d.id).title, '밖에서 바꾼 이름');
    await sweep('밖에서 바꾼 뒤');

    // 읽기만 하는 길은 meta.json 을 다시 쓰지 않는다(수정 시각 그대로)
    const mtime = fs.statSync(file).mtimeMs;
    await sweep('한 번 더');
    assert.equal(fs.statSync(file).mtimeMs, mtime, '읽기만으로 meta.json 이 다시 쓰이지 않는다');

    // 다른 사람도 같은 사본을 본다(권한은 사람마다 따로 계산)
    assert.equal((await srv.api('b')(D)).title, '밖에서 바꾼 이름');
    assert.ok(!/TypeError|Cannot assign to read only|object is not extensible/.test(srv.output()), `서버 출력에 얼린 사본을 고치려 한 흔적이 없다:\n${srv.output().slice(-1500)}`);
  } finally { await srv.stop(); }
});

test('새 문서·폴더 지우기·첫 목록이 모든 meta.json 을 다시 해석하지 않는다(store.list 를 부르지 않음 — 12-22 문서 715건 운영에서 메인이 0.7초씩 멈췄다)', { timeout: 60000 }, async (t) => {
  const { startServer } = await import('./helpers/server.mjs'); const fsx = await import('node:fs'); const osx = await import('node:os'); const px = await import('node:path');
  const hook = px.join(osx.tmpdir(), `list-hook-${process.pid}.mjs`); t.after(() => fsx.rmSync(hook, { force: true }));
  fsx.writeFileSync(hook, `const { Store } = await import(${JSON.stringify(new URL('../server/store.js', import.meta.url).href)}); const f = Store.prototype.list; Store.prototype.list = function () { console.error('STORE_LIST_CALLED ' + new Error().stack.split('\\n').slice(2, 6).join(' | ')); return f.call(this); };`);
  const srv = await startServer({ env: { NODE_OPTIONS: `--import=${new URL(`file:///${hook.replace(/\\/g, '/')}`).href}` } }); t.after(() => srv.stop()); const A = srv.api('admin'); const seen = srv.output().length;   // 접속을 받기 전 한 번(옛 튜토리얼 기록 묶기)은 뺀다
  const one = await A('/api/library/docs', { method: 'POST', body: { title: '같은 이름' } }); const two = await A('/api/library/docs', { method: 'POST', body: { title: '같은 이름' } }); assert.notEqual(one.title, two.title, '이름이 겹치지 않게');
  const f = await A('/api/folders', { method: 'POST', body: { name: '폴더', space: 'public' } }); const fid = f.folder?.id || f.id; const inside = await A('/api/library/docs', { method: 'POST', body: { title: '안', folderId: fid } });
  assert.equal((await A.res(`/api/folders/${fid}`, { method: 'DELETE' })).status, 409); assert.equal((await A.res(`/api/folders/${fid}?recursive=1`, { method: 'DELETE' })).status, 200); assert.equal((await A.res(`/api/docs/${inside.id}`)).status, 404); await A('/api/docs');
  assert.deepEqual(srv.output().slice(seen).split('\n').filter((l) => l.startsWith('STORE_LIST_CALLED')), []);
});
