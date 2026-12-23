// [hwpx-cowork] 2026-12-11 마스터 캐시·내용 열쇠 기억(사용자 지시 — 제안 만들기 1초 안, 보이지 않던 되풀이 없애기).
//  ① server/master-docs.js: 같은 묶음 자료는 한 번 풀고, 읽기만 하는 쓰임은 마스터 하나를 함께 쓰고(고치면 알아채 버림), 한도 안(오래 쓰지 않은 것부터)
//  ② 기억이 비었을 때(처음)와 찼을 때(되풀이) 결과 바이트가 같다 — 표 본보기·범위 넣기·스타일 들여오기
//  ③ 기관 서식 dry_run 한 번이 같은 예시를 두 번 넘게 읽지 않고, 같은 dry_run 을 되풀이해도 서식 들이기 원본 셈·예시 읽기가 늘지 않는다(op 마다 새로 하지 않는다)
// 예시 문서는 시험 도우미가 엔진으로 만든 기관 서식 예시(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { MasterDocs } from '../server/master-docs.js';
import { HwpxDoc } from '../engine/doc.js';
import { editPageLayout } from '../engine/page-layout.js';
import { clearFormatImportCache, formatImportCacheStats } from '../engine/formatting.js';
import { clearContentMemos, contentMemoStats } from '../engine/content-key.js';
import { docBytesSync } from '../engine/toc.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('마스터 캐시: 자료는 한 번 풀고, 읽기만 하는 쓰임은 마스터 하나 · 고치는 쓰임은 새 사본 · 마스터를 고치면 알아채 버린다', () => {
  const m = new MasterDocs({ HwpxDoc });
  const bundle = Buffer.from('묶음 바이트');
  let reads = 0; const read = () => { reads++; return { bytes: makeAgency('A').bytes }; };
  const r1 = m.resource(bundle, 'agency/example.hwpx', null, read);
  const r2 = m.resource(Buffer.from('묶음 바이트'), 'agency/example.hwpx', null, read);   // 다른 Buffer 라도 같은 내용이면 같은 열쇠(sha256)
  assert.equal(reads, 1); assert.equal(r1, r2);
  m.resource(bundle, 'agency/skeletons/skeleton-1.hwpx', '제목 상자', read);
  assert.equal(reads, 2, '자료·뼈대 이름이 다르면 따로');
  assert.throws(() => m.resource(bundle, 'agency/x.hwpx', null, () => { throw new Error('없음'); }), /없음/);
  assert.throws(() => m.resource(bundle, 'agency/x.hwpx', null, () => { throw new Error('없음'); }), /없음/, '오류는 기억하지 않는다');

  const bytes = r1.bytes; let decorated = 0;
  const decorate = (d) => { decorated++; d.agencySlots = { names: new Set(['이름']), refs: new Map() }; };
  const a = m.doc(bytes, { key: 'ex', readOnly: true, decorate });
  const b = m.doc(bytes, { key: 'ex', readOnly: true, decorate });
  assert.equal(a, b, '읽기만 하는 쓰임은 같은 마스터');
  const c = m.doc(bytes, { key: 'ex', decorate });
  assert.notEqual(c, a, '고치는 쓰임은 새 사본');
  assert.equal(c.sections[0].xml, a.sections[0].xml); assert.equal(c.header.xml, a.header.xml);
  assert.notEqual(c.container.files, a.container.files, '자료 목록은 사본마다 따로(자료 바이트만 함께)');
  assert.ok(c.agencySlots.names.has('이름') && decorated === 2);
  // 새 사본을 고쳐도 마스터·다음 사본은 그대로
  c.sections[0].load(c.sections[0].xml.replace('추진 배경', '바뀐 배경'));
  c.container.setText('Contents/extra.xml', '<a/>');
  const d = m.doc(bytes, { key: 'ex' });
  assert.match(d.sections[0].xml, /추진 배경/); assert.equal(d.container.has('Contents/extra.xml'), false);
  assert.equal(m.doc(bytes, { key: 'ex', readOnly: true }), a);
  // 마스터를 고치면(약속 어김) 다음 읽기에 버리고 새로 세운다
  a.container.setText('Contents/extra.xml', '<a/>');
  const e = m.doc(bytes, { key: 'ex', readOnly: true });
  assert.notEqual(e, a); assert.equal(e.container.has('Contents/extra.xml'), false);
  assert.equal(m.stats().mutated, 1);
  assert.equal(m.stats().opens.ex, 4, '세운 수 = 마스터 2 + 사본 2');
});

test('마스터 캐시: 갯수·바이트 한도 안(오래 쓰지 않은 것부터 버림)', () => {
  const m = new MasterDocs({ HwpxDoc, limits: { docs: 2, resources: 2, bytes: 1 << 30 } });
  const bytes = makeAgency('A').bytes;
  for (const k of ['a', 'b', 'c']) m.doc(bytes, { key: k, readOnly: true });
  assert.equal(m.stats().docs, 2); assert.equal(m.stats().evicted, 1);
  m.doc(bytes, { key: 'b', readOnly: true });
  m.doc(bytes, { key: 'a', readOnly: true });   // a 는 버려졌다 → 다시 세운다
  assert.equal(m.stats().opens.a, 2);
  const small = new MasterDocs({ HwpxDoc, limits: { bytes: bytes.length + 10 } });
  small.doc(bytes, { key: 'x' }); small.doc(bytes, { key: 'y' });
  assert.equal(small.stats().docs, 1, '바이트 한도를 넘으면 오래된 것을 버린다');
  assert.ok(small.stats().bytes <= bytes.length + 10);
});

// [hwpx-cowork] 2026-12-22 운영에서 본 일: 서식 열몇 개를 쓰고 나면 풀어 둔 묶음이 바이트 한도를 채우고, 그 뒤로는 연 예시가 그 자리에서 버려졌다
test('마스터 캐시: 다른 서식들의 풀어 둔 자료가 한도를 채웠어도 지금 쓰는 예시는 남는다(오래 쓰지 않은 자료부터 버림)', () => {
  const bytes = makeAgency('A').bytes; const one = 100000;
  const m = new MasterDocs({ HwpxDoc, limits: { bytes: one * 10 + 10 } });
  for (let i = 0; i < 10; i++) m.resource(Buffer.from(`다른 묶음 ${i}`), 'agency/example.hwpx', null, () => ({ bytes: Buffer.alloc(one) }));
  assert.ok(m.stats().bytes > one * 10 - 1, '자료가 한도를 채웠다');
  const bundle = Buffer.from('지금 쓰는 묶음'); const open = () => { const r = m.resource(bundle, 'agency/example.hwpx', null, () => ({ bytes })); return m.doc(r.bytes, { key: 'now', readOnly: true }); };
  const a = open(); for (let i = 0; i < 20; i++) assert.equal(open(), a, '되풀이해 열어도 같은 마스터');
  const s = m.stats(); assert.equal(s.opened, 1, '예시는 한 번만 읽는다'); assert.equal(s.resourceMisses, 11); assert.ok(s.bytes <= one * 10 + 10, '바이트 한도 안');
  // 지금 쓰는 것보다 나중에 쓴 다른 서식이 많이 들어오면 그때는 이것도 버려진다(한도는 그대로 지킨다)
  for (let i = 0; i < 30; i++) m.resource(Buffer.from(`뒤 묶음 ${i}`), 'agency/example.hwpx', null, () => ({ bytes: Buffer.alloc(one) }));
  assert.ok(m.stats().bytes <= one * 10 + 10); assert.equal(m.stats().docs, 0); open(); assert.equal(m.stats().opened, 2);
});

test('기억이 빈 처음과 찬 되풀이의 결과가 같다 — 표 본보기·범위 넣기·스타일 들여오기(예시는 마스터 하나)', () => {
  const ex = makeAgency('A').bytes;
  const ops = [
    { op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx' } },
    { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p2', to: 's0/p5' },
    { op: 'table_like', after: 's0/p0', like: { attachment_id: 'a1', resource: 'agency/example.hwpx', table: 's0/p13#t0' }, rows: [['가', '나', '다'], ['1', '2', '3']] },
    { op: 'table_like', after: 's0/p0', like: { attachment_id: 'a1', resource: 'agency/example.hwpx', table: 's0/p13#t0' }, rows: [['가', '나', '다'], ['1', '2', '3']] },
    { op: 'table_like', after: 's0/p0', like: { attachment_id: 'a1', resource: 'agency/example.hwpx', table: 's0/p1#t0' }, rows: [['머리']] },
  ];
  const run = (documentOf) => { const doc = loadDoc(blankBytes()); editPageLayout(doc, ops.map((o) => structuredClone(o)), { documentOf, agencySkill: true }); return sha(docBytesSync(doc)); };
  clearFormatImportCache(); clearContentMemos();
  const plain = run(() => loadDoc(ex));   // 예전처럼: 쓸 때마다 새로 읽은 원본, 기억 없음
  clearFormatImportCache(); clearContentMemos();
  const m = new MasterDocs({ HwpxDoc });
  const viaMaster = (aid, op, o) => m.doc(ex, { key: 'ex', readOnly: !!o?.readOnly });
  const cold = run(viaMaster);
  const before = formatImportCacheStats();
  const warm = run(viaMaster);
  const after = formatImportCacheStats();
  assert.equal(cold, plain, '처음(기억 비움) = 예전 길');
  assert.equal(warm, plain, '되풀이(기억 참) = 예전 길');
  assert.equal(m.stats().opens.ex, 1, '두 번 돌려도 예시는 한 번 읽었다(읽기만 하는 쓰임 — 마스터 하나)');
  assert.equal(m.stats().mutated, 0, '엔진이 마스터를 고치지 않았다');
  assert.equal(after.sourceMisses - before.sourceMisses, 0, '되풀이에서 원본 서식 셈을 다시 하지 않았다');
  const memo = contentMemoStats();
  assert.ok(memo.tableLike.hits >= 3, `표 본보기 결과를 다시 썼다 ${JSON.stringify(memo.tableLike)}`);
  assert.ok(memo.snippets.hits >= 1, `범위 떼기 결과를 다시 썼다 ${JSON.stringify(memo.snippets)}`);
});

test('서버: 기관 서식 dry_run 한 번이 같은 예시를 한 번만 읽고, 되풀이해도 예시 읽기·원본 서식 셈·자료 풀기가 늘지 않는다(GET /api/admin/perf-cache)', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a'); const admin = srv.api('admin');
  assert.equal((await A.res('/api/admin/perf-cache')).status, 403, '관리자만');
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식',
    skeletons: [{ name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const d = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '새 공고.hwpx');
  const turn = await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 새 공고를 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  const assigned = await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  const aid = /"attachment_id":"([^"]+)"/.exec(JSON.stringify(assigned))?.[1];
  assert.ok(aid, `skill_assign 이 묶음을 첨부로 붙였다 ${JSON.stringify(assigned).slice(0, 300)}`);
  const like = (table) => ({ attachment_id: aid, resource: 'agency/example.hwpx', table });
  const ops = [
    { op: 'styles', import: { attachment_id: aid, resource: 'agency/example.hwpx' } },
    { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p2', to: 's0/p5' },
    { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p6', to: 's0/p10' },
    { op: 'table', after: 's0/p0', like: like('s0/p13#t0'), rows: [['가', '나', '다'], ['1', '2', '3']] },
    { op: 'table', after: 's0/p0', like: like('s0/p13#t0'), rows: [['라', '마', '바'], ['4', '5', '6']] },
    { op: 'table', after: 's0/p0', like: like('s0/p1#t0'), rows: [['머리']] },
    { op: 'skeleton', after: 's0/p0', name: '자료 표' },
  ];
  const opensOf = (st, part) => Object.entries(st.master.opens).filter(([k]) => k.includes(part)).reduce((n, [, v]) => n + v, 0);
  const st0 = await admin('/api/admin/perf-cache');
  const r1 = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(!r1.failed?.length && !r1.apply_failed?.length, `dry_run 반영 검사: ${JSON.stringify(r1.apply_failed || r1.failed)}`);
  const st1 = await admin('/api/admin/perf-cache');
  assert.equal(opensOf(st1, 'agency/example.hwpx'), 1, `예시는 skill 지정 때 데운 마스터 하나 — dry_run 안에서 다시 읽지 않는다 ${JSON.stringify(st1.master.opens)}`);
  assert.equal(st1.master.mutated, 0, '엔진이 함께 쓰는 마스터를 고치지 않았다');
  const misses1 = st1.formatImport.sourceMisses - st0.formatImport.sourceMisses;
  assert.ok(misses1 <= 2, `원본 서식 셈은 원본 머리마다 한 번(예시·뼈대) — op 마다 새로 하지 않는다: ${misses1}`);
  assert.equal(st1.formatImport.off, false);
  const hits1 = st1.formatImport.sourceHits - st0.formatImport.sourceHits;
  assert.ok(hits1 >= 5, `op 마다의 서식 들이기가 원본 셈을 다시 썼다(넣기·표 본보기 여럿): ${hits1}`);
  assert.ok(st1.formatImport.targetHits > st0.formatImport.targetHits, '받는 문서 색인도 계획을 넘어 다시 썼다');
  const r2 = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  const st2 = await admin('/api/admin/perf-cache');
  assert.deepEqual(r2.checked, r1.checked, '되풀이 dry_run 의 결과가 같다');
  assert.equal(opensOf(st2, 'agency/example.hwpx'), 1, '되풀이해도 예시를 다시 읽지 않는다');
  assert.equal(st2.formatImport.sourceMisses, st1.formatImport.sourceMisses, '되풀이해도 원본 서식 셈을 다시 하지 않는다');
  assert.equal(st2.master.resourceMisses, st1.master.resourceMisses, '되풀이해도 묶음 자료를 다시 풀지 않는다');
  assert.equal(st2.master.zipMisses, st1.master.zipMisses);
  assert.ok(st2.memos.tableLike.hits > st1.memos.tableLike.hits, '표 본보기 결과를 다시 썼다');
});
