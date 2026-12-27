// [hwpx-cowork] 2026-12-25 replace 에 runs 만 준 꼴(with 없음) — 새 글은 runs 를 이은 것(insert 문단의 runs 와 같은 뜻). 모델을 부르지 않는다.
// 운영 my1lxnry1972b7(12-24 22:58): 통째 바꿈의 글자 모양 알림이 'runs 로 모양별 글을 주라'고 해 그대로 낸 insert_document.fill 의 replace 8곳이
// 'with Invalid input: expected string, received undefined' 로 거절됐다(server/mcp2/ops.js 의 replace 꼴은 with 가 필수였다).
//  ① 꼴 검사: runs 만 → with 를 채운다 · 둘 다 없으면 예전 오류 · ⏎·보기 표지는 with 와 runs 를 같은 뜻으로 푼다
//  ② 서비스: 본문 replace(runs 만) 저장·반영 · with 와 runs 가 다르면 예전처럼 거절 · insert_document.fill 안 replace(runs 만)
//  ③ 초안 patch: with 나 runs 한쪽만 바꾸면 옛 다른 쪽이 남지 않는다(op 자리 · fill 안 자리)
//   node --test tests/mcp_replace_runs.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { parseOps, opsGuide } from '../server/mcp2/ops.js';
import { applyDryRunPatch } from '../server/mcp2/dry-run-store.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { makeAgency } from './helpers/agency-fixtures.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
const LINE_SEP = String.fromCharCode(0x2028);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const joined = (runs) => runs.map((r) => r.text).join('');

setAgencySkill(true);

function setup(t, bytes = fs.readFileSync(REPORT)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-replace-runs-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes, by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '고쳐 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
/** 글이 든 본문 문단 하나(표·개체 없는 것) */
async function plainPara(store, docId) {
  const doc = await store.doc(docId);
  for (let si = 0; si < doc.sections.length; si++) for (let i = 1; i < doc.sections[si].bodyParas.length; i++) {
    const ref = `s${si}/p${i}`; const text = doc.text(ref, 'final');
    if (text.trim().length >= 20 && !/[\n\u2028]/.test(text) && !doc.sections[si].bodyParas[i].tables?.length) return { ref, text };
  }
  throw new Error('글이 든 문단 없음');
}

test('① 꼴 검사: runs 만 준 replace 는 with 를 runs 를 이은 글로 채운다 — 둘 다 없으면 예전 오류, 표지는 둘을 같은 뜻으로 푼다', () => {
  const runs = [{ text: '◉ ', char: { bold: true } }, { text: '나머지 글' }];
  const one = parseOps([{ op: 'replace', at: 's0/p1', whole: true, runs }]);
  assert.deepEqual(one.errors, []); assert.equal(one.ok[0].op.with, '◉ 나머지 글'); assert.deepEqual(one.ok[0].op.runs, runs);
  // with 를 함께 주면 받은 그대로(같은 글)
  const both = parseOps([{ op: 'replace', at: 's0/p1', whole: true, with: '◉ 나머지 글', runs }]);
  assert.deepEqual(both.errors, []); assert.equal(both.ok[0].op.with, '◉ 나머지 글');
  // with 와 runs 가 다른 글이면 꼴 검사는 그대로 지나고(저장 단계가 자리와 함께 거절한다 — ②) 둘 다 손대지 않는다
  const differ = parseOps([{ op: 'replace', at: 's0/p1', whole: true, with: '다른 글', runs }]);
  assert.deepEqual(differ.errors, []); assert.equal(differ.ok[0].op.with, '다른 글'); assert.deepEqual(differ.ok[0].op.runs, runs);
  // 둘 다 없으면 예전처럼 꼴 오류(받는 꼴을 보인다) · 글이 아닌 runs 는 채우지 않는다(runs 꼴 오류가 그대로 난다)
  const none = parseOps([{ op: 'replace', at: 's0/p1', whole: true }]);
  assert.equal(none.ok.length, 0); assert.match(none.errors[0].error, /ops\[0\] replace: .*꼴: \{op:'replace', at, find, with\|runs/);
  const badRuns = parseOps([{ op: 'replace', at: 's0/p1', whole: true, runs: [{ text: 3 }] }]);
  assert.equal(badRuns.ok.length, 0); assert.match(badRuns.errors[0].error, /ops\[0\] replace/);
  assert.equal(parseOps([{ op: 'replace', at: 's0/p1', whole: true, runs: [] }]).ok.length, 0);
  // ⏎(문단 안 줄바꿈 표지): with 와 runs 를 같은 뜻으로 — 조각 경계에 걸쳐도 이은 글이 with 와 같다
  const br = parseOps([{ op: 'replace', at: 's0/p1', find: '가', runs: [{ text: '첫 줄 ' }, { text: '⏎ 둘째 줄', char: { bold: true } }] }]).ok[0].op;
  assert.equal(joined(br.runs), br.with); assert.ok(br.with.includes(LINE_SEP)); assert.ok(!br.with.includes('⏎'));
  const br2 = parseOps([{ op: 'replace', at: 's0/p1', find: '가', with: '첫 줄 ⏎ 둘째 줄', runs: [{ text: '첫 줄 ⏎ ' }, { text: '둘째 줄', char: { bold: true } }] }]).ok[0].op;
  assert.equal(joined(br2.runs), br2.with); assert.equal(br2.with, `첫 줄${LINE_SEP}둘째 줄`);
  // 보기 표지: 문단 앞 〔스타일〕 은 첫 조각에서만, ⟪번호 n⟫ 같은 자리 표지는 어느 조각에서나 걷는다
  const mk = parseOps([{ op: 'replace', at: 's0/p1', whole: true, runs: [{ text: '〔본문〕 표 ' }, { text: '⟪번호 3⟫', char: { bold: true } }, { text: ' 제목 〔그대로〕' }] }]).ok[0].op;
  assert.equal(mk.with, '표  제목 〔그대로〕'); assert.equal(joined(mk.runs), mk.with); assert.equal(mk.runs.length, 2);
  // 표지가 없으면 받은 객체 그대로(바이트 같음)
  const same = parseOps([{ op: 'replace', at: 's0/p1', find: '가', with: '나', runs: [{ text: '나', char: { italic: true } }] }]).ok[0].op;
  assert.deepEqual(same, { op: 'replace', at: 's0/p1', find: '가', with: '나', runs: [{ text: '나', char: { italic: true } }] });
  // fill 의 op 항목(기관 서식 — 예시 범위 넣기)도 같은 검사를 지난다: 운영에서 거절된 꼴
  const fill = parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p2', to: 's0/p5', fill: [{ op: 'replace', at: 's0/p2', whole: true, runs }, { op: 'replace', at: 's0/p3', whole: true }] }]);
  assert.equal(fill.ok.length, 0); assert.match(fill.errors[0].error, /ops\[0\]\.fill\[1\] replace/); assert.doesNotMatch(fill.errors[0].error, /fill\[0\]/);
  assert.deepEqual(parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p2', to: 's0/p5', fill: [{ op: 'replace', at: 's0/p2', whole: true, runs }] }]).errors, []);
  // 모델이 읽는 꼴: 자세한 꼴(read guide·꼴 오류 꼬리)에 with|runs — 늘 실리는 짧은 꼴(도구 설명)은 늘리지 않았다
  assert.match(opsGuide(), /op:'replace', at, find, with\|runs/);
});

test('② 서비스: runs 만 준 본문 replace 가 저장·반영된다 — with 와 runs 가 다르면 예전처럼 거절', async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const { ref, text } = await plainPara(store, docId);
  const runs = [{ text: '(고침) ', char: { bold: true } }, { text: '새로 쓴 문단입니다.' }];
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'replace', at: ref, whole: true, runs }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.equal(out.saved.length, 1);
  const p = store.readMeta(docId).proposals.find((x) => x.pid === out.saved[0].pid);
  assert.equal(p.replace, joined(runs)); assert.equal(p.find, text); assert.equal(p.runs.length, 2); assert.equal(p.runs[0].text, '(고침) ');
  await service.applyProposal(docId, p.pid, user);
  assert.equal((await store.doc(docId)).text(ref, 'final'), joined(runs));
  // 다른 글의 with 와 runs: 저장 단계가 처음 어긋나는 자리와 함께 거절한다(조용히 한쪽을 고르지 않는다)
  const { ref: ref2 } = await plainPara(store, docId);
  const bad = await service.agentEdit(docId, { rid, ops: [{ op: 'replace', at: ref2, whole: true, with: '다른 글', runs }] }, user, AGENT);
  assert.equal(bad.saved?.length || 0, 0); assert.match(JSON.stringify(bad.failed), /runs의 글을 합하면 제안한 글과 정확히 같아야/);
});

test('② 서비스: insert_document.fill 안 replace 에 runs 만 — 운영에서 거절된 꼴이 반영된다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))); const rid = await request(service, docId);
  const bytes = makeAgency('A').bytes;
  const aid = String((await service.addRequestFile(docId, { rid, sourceFileId: `local:${sha(bytes)}`, name: '예시.hwpx', bytes }, user, AGENT)).aid);
  const runs = [{ text: '□ ', char: { bold: true } }, { text: '새 사업 배경' }];
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p2', to: 's0/p13', fill: [{ op: 'replace', at: 's0/p2', whole: true, runs }] }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const row = out.structure || (out.saved || []).find((x) => x && (x.result || x.labels)) || (out.layout || [])[0];
  await service.applyProposal(docId, row.pid, user);
  const doc = await store.doc(docId);
  const texts = doc.sections.flatMap((s, si) => s.bodyParas.map((_, i) => doc.text(`s${si}/p${i}`, 'final')));
  assert.ok(texts.includes('□ 새 사업 배경'), texts.slice(0, 8).join(' | '));
});

test('③ 초안 patch: replace 의 with 나 runs 한쪽만 바꾸면 옛 다른 쪽이 남지 않는다', async (t) => {
  const runs = [{ text: '가', char: { bold: true } }, { text: '나' }];
  const base = [
    { op: 'replace', at: 's0/p1', whole: true, runs },                         // runs 만 낸 것
    { op: 'replace', at: 's0/p2', whole: true, with: '가나', runs },           // 둘 다 낸 것
    { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p2', to: 's0/p5', fill: [{ op: 'replace', at: 's0/p2', whole: true, with: '가나', runs }, { find: '옛', with: '새' }] },
    { op: 'replace', at: 's0/p3', find: '옛', with: '새' },
  ];
  const frozen = JSON.stringify(base);
  // with 만 바꿈 → 옛 runs 를 걷는다(새 글과 맞지 않는 조각이 남아 저장이 거절되지 않게)
  const a = applyDryRunPatch(base, [{ op: 0, merge: { with: '새 글' } }, { op: 1, merge: { with: '새 글' } }]);
  assert.equal(a.errors, undefined, JSON.stringify(a.errors));
  assert.deepEqual(a.ops[0], { op: 'replace', at: 's0/p1', whole: true, with: '새 글' }); assert.deepEqual(a.ops[1], { op: 'replace', at: 's0/p2', whole: true, with: '새 글' });
  // runs 만 바꿈 → 옛 with 를 걷는다(새 글은 runs 를 이은 것)
  const next = [{ text: '다', char: { italic: true } }];
  const b = applyDryRunPatch(base, [{ op: 1, merge: { runs: next } }]);
  assert.deepEqual(b.ops[1], { op: 'replace', at: 's0/p2', whole: true, runs: next });
  assert.equal(parseOps([b.ops[1]]).ok[0].op.with, '다');
  // 둘을 함께 바꾸면 둘 다 그대로 · 다른 키만 바꾸면 손대지 않는다 · runs 를 null 로 지우면 with 는 그대로
  assert.deepEqual(applyDryRunPatch(base, [{ op: 1, merge: { with: '다', runs: next } }]).ops[1], { op: 'replace', at: 's0/p2', whole: true, with: '다', runs: next });
  assert.deepEqual(applyDryRunPatch(base, [{ op: 1, merge: { reason: '까닭' } }]).ops[1], { ...base[1], reason: '까닭' });
  assert.deepEqual(applyDryRunPatch(base, [{ op: 1, merge: { runs: null } }]).ops[1], { op: 'replace', at: 's0/p2', whole: true, with: '가나' });
  // fill 안 항목의 한쪽만(점으로 이은 자리)
  const c = applyDryRunPatch(base, [{ op: 2, merge: { 'fill.0.with': '새 글' } }]);
  assert.deepEqual(c.ops[2].fill[0], { op: 'replace', at: 's0/p2', whole: true, with: '새 글' }); assert.deepEqual(c.ops[2].fill[1], { find: '옛', with: '새' });
  const d = applyDryRunPatch(base, [{ op: 2, merge: { 'fill.0.runs': next } }]);
  assert.deepEqual(d.ops[2].fill[0], { op: 'replace', at: 's0/p2', whole: true, runs: next });
  // runs 가 없던 replace·fill 의 글 바꾸기 항목은 예전과 같다
  assert.deepEqual(applyDryRunPatch(base, [{ op: 3, merge: { with: '더 새' } }]).ops[3], { op: 'replace', at: 's0/p3', find: '옛', with: '더 새' });
  assert.deepEqual(applyDryRunPatch(base, [{ op: 2, merge: { 'fill.1.with': '더 새' } }]).ops[2].fill[1], { find: '옛', with: '더 새' });
  assert.equal(JSON.stringify(base), frozen, '원본 ops 는 그대로');

  // 서비스: 초안(runs 만) → with 만 patch → 저장된 제안의 글 = 새 글
  const { store, service, docId } = setup(t); const rid = await request(service, docId); const { ref } = await plainPara(store, docId);
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'replace', at: ref, whole: true, runs }] }, user, AGENT);
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed)); assert.match(dry.dry_run_id, /^dr/);
  const out = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: 0, merge: { with: '패치로 바꾼 글' } }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const p = store.readMeta(docId).proposals.find((x) => x.pid === out.saved[0].pid);
  assert.equal(p.replace, '패치로 바꾼 글'); assert.ok(!p.runs?.length);
});
