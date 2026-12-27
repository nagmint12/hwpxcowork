// [hwpx-cowork] 2026-12-25 새 표(도식 표 포함)를 그림 번호로 — 같은 제안에서 방금 만든 표의 edits 가 번호 종류를 picture 로 바꾸면 캡션도 그림 캡션 꼴. 모델을 부르지 않는다.
// 운영 실험 12-24 E3·E4(Claude Code·Claude API 모두): 추진 체계 도식을 {op:'table', diagram, caption, edits:[{op:'table', numbering:'picture', caption_position:'BOTTOM'}]} 로 냈다가
// 'diagram 을 주면 edits 는 주지 않는다'로 거절돼 도식이 [표 n]·위 캡션으로 남았다. 새 표는 반영 전이라 table_edit·replace 로 따로 고칠 길도 없었다.
//  ① 꼴 검사: 도식 표의 edits 는 표 속성 항목({op:'table', …})만 함께 받는다 — 칸·병합·선을 바꾸는 항목·rows·look 은 예전대로 거절
//  ② 서비스: 도식 표 + 그림 번호·아래 캡션 → '[그림 n] 제목'·아래·그림 번호, 보통 새 표(rows)도 같다, edits 가 없으면 예전과 같은 '[표 n]'
//  ③ 있는 표의 번호 종류 바꾸기는 예전 그대로(캡션 글은 사람·AI 가 적은 글 — 바꾸지 않는다)
//   node --test tests/mcp_table_as_figure.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { parseOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
const DIAGRAM = { cols_mm: [40, 10, 40], rows_mm: [10, 5, 10], boxes: [{ at: 'r0c0:r0c2', text: '총괄' }, { at: 'r2c0', text: '가' }, { at: 'r2c2', text: '나' }], lines: [{ v: 1, rows: [1, 1] }] };
const AS_FIGURE = [{ op: 'table', numbering: 'picture', caption_position: 'BOTTOM' }];

setAgencySkill(true);

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-table-figure-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '도식을 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
async function applyAll(store, service, docId) {
  for (;;) { const p = store.readMeta(docId).proposals.find((x) => x.status === 'pending'); if (!p) break; await service.applyProposal(docId, p.pid, user); }
  return store.doc(docId);
}
/** 문서의 표마다 { numbering, side, numType, text } — 캡션 없는 표는 side·numType·text 가 null */
function tables(doc) {
  const xml = doc.sections.map((s) => s.xml).join('');
  return [...xml.matchAll(/<hp:tbl\b([^>]*)>([\s\S]*?)<hp:tr\b/g)].map((m) => {
    const cap = /<hp:caption\b([^>]*)>([\s\S]*?)<\/hp:caption>/.exec(m[2]);
    return { numbering: /\bnumberingType="([A-Z]+)"/.exec(m[1])?.[1] ?? null, side: cap ? /\bside="([A-Z]+)"/.exec(cap[1])?.[1] : null,
      numType: cap ? /<hp:autoNum\b[^>]*\bnumType="([A-Z]+)"/.exec(cap[2])?.[1] ?? null : null, text: cap ? [...cap[2].matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((x) => x[1]).join('⟪n⟫') : null };
  });
}

test('① 꼴 검사: 도식 표의 edits 는 표 속성 항목만 함께 받는다 — 칸·병합·선을 바꾸는 항목과 rows·look 은 예전대로 거절', () => {
  const base = { op: 'table', after: 's0/p0', caption: '추진 체계', diagram: DIAGRAM };
  const ok = parseOps([{ ...base, edits: AS_FIGURE }, { ...base, edits: [{ op: 'table', numbering: 'picture' }, { op: 'table', caption_position: 'BOTTOM' }] }, base]);
  assert.deepEqual(ok.errors, []); assert.equal(ok.ok.length, 3);
  assert.deepEqual(ok.ok[0].op.edits, AS_FIGURE); assert.ok(ok.ok[0].op.rows.length && ok.ok[0].op.look, '도식은 서버가 rows·look 으로 푼다');
  for (const edits of [[{ op: 'fill', range: { row_from: 0, row_to: 0 }, color: '#FF0000' }], [{ op: 'table', numbering: 'picture' }, { op: 'merge', range: { row_from: 0, row_to: 0, col_from: 0, col_to: 1 } }], []]) {
    const bad = parseOps([{ ...base, edits }]);
    assert.equal(bad.ok.length, 0, JSON.stringify(edits)); assert.match(bad.errors[0].error, /diagram 을 주면 edits 는 주지 않는다 .*표 속성 항목 \{op:'table', numbering·caption_position …\} 만 함께 받는다/);
  }
  const rows = parseOps([{ ...base, rows: [['가']] }]);
  assert.match(rows.errors[0].error, /diagram 을 주면 rows 는 주지 않는다/); assert.doesNotMatch(rows.errors[0].error, /표 속성 항목/);
});

test('② 서비스: 방금 만든 표를 그림 번호로 세게 하면 캡션도 그림 캡션 꼴 — 도식 표·보통 표 모두, edits 가 없으면 예전과 같다', async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const out = await service.agentEdit(docId, { rid, ops: [
    { op: 'insert', after: 's0/p0', text: '본문 한 줄' },
    { op: 'table', after: 's0/p0', caption: '추진 체계', diagram: DIAGRAM, edits: AS_FIGURE },                                              // 도식 표 → 그림 번호·아래
    { op: 'table', after: 's0/p0', caption: '추진 일정', rows: [['단계', '시기'], ['착수', '5월']], edits: [{ op: 'table', numbering: 'picture' }] },   // 보통 표 → 그림 번호(자리는 그림 캡션 꼴)
    { op: 'table', after: 's0/p0', caption: '소요 예산', rows: [['세목', '금액'], ['장비', '100']] },                                           // 손대지 않은 표
    { op: 'table', after: 's0/p0', caption: '협력 체계', diagram: DIAGRAM },                                                                 // edits 없는 도식 표
  ] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const got = tables(await applyAll(store, service, docId));
  assert.equal(got.length, 4);
  const byTitle = (title) => got.find((x) => x.text?.endsWith(title));
  const fig = byTitle('추진 체계'); const fig2 = byTitle('추진 일정'); const tbl = byTitle('소요 예산'); const dia = byTitle('협력 체계');
  assert.deepEqual([fig.numbering, fig.side, fig.numType], ['PICTURE', 'BOTTOM', 'PICTURE']); assert.match(fig.text, /^\[그림 ⟪n⟫\] 추진 체계$/);
  assert.deepEqual([fig2.numbering, fig2.side, fig2.numType], ['PICTURE', 'BOTTOM', 'PICTURE'], '자리를 주지 않으면 그림 캡션 꼴의 자리(아래)'); assert.match(fig2.text, /^\[그림 ⟪n⟫\] 추진 일정$/);
  assert.deepEqual([tbl.numbering, tbl.side, tbl.numType], ['TABLE', 'TOP', 'TABLE']); assert.match(tbl.text, /^\[표 ⟪n⟫\] 소요 예산$/);
  assert.deepEqual([dia.numbering, dia.side, dia.numType], ['TABLE', 'TOP', 'TABLE']); assert.match(dia.text, /^\[표 ⟪n⟫\] 협력 체계$/);
});

test('③ 있는 표의 번호 종류 바꾸기는 예전 그대로 — 캡션 글은 바꾸지 않는다(같은 호출의 replace 로 고친다)', async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const first = await service.agentEdit(docId, { rid, ops: [{ op: 'table', after: 's0/p0', caption: '있는 표', rows: [['가', '나'], ['1', '2']] }] }, user, AGENT);
  assert.ok(!first.failed?.length, JSON.stringify(first.failed));
  const doc = await applyAll(store, service, docId);
  const key = doc.tables()[0].key;
  const second = await service.agentEdit(docId, { rid, ops: [{ op: 'table_edit', table: key, ops: [{ op: 'table', numbering: 'picture' }] }] }, user, AGENT);
  assert.ok(!second.failed?.length, JSON.stringify(second.failed));
  const [only] = tables(await applyAll(store, service, docId));
  assert.deepEqual([only.numbering, only.numType], ['PICTURE', 'PICTURE']); assert.match(only.text, /^\[표 ⟪n⟫\] 있는 표$/, '있던 캡션의 글·자리는 그대로'); assert.equal(only.side, 'TOP');
});
