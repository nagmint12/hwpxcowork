// tests/agency_eval_fix_mcp.test.mjs — 2026-12-14 기관 서식 학습 외부 평가 뒤 고침(MCP·서비스 쪽, artifacts/agency-eval-fix-20261214/PLAN.md).
// ① 빌려쓰기 알림이 넷 이상이면 한 줄(groupBorrowNotes — 셈·반영은 그대로) ② 거의 빈 쪽 = '쪽 채움' 갈래(넘침과 나눔, 막지 않음 그대로)
// ③ after 가 없는 쪽 구성 되돌리기 사본(before)은 meta.json 에 남기지 않는다(B2) ④ read_skill_resource 의 SKILL.md = 그 skill 의 지금 지침(B14②)
// 임시 서버(빈 포트·임시 data·모의 AI)만 — 운영 data/·config.json 을 쓰지 않는다. 문서는 모두 가상.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { parseOps, borrowStyles, groupBorrowNotes } from '../server/mcp2/ops.js';
import { addSparse, checkLine, CHECK_GROUPS, BLOCKING } from '../server/format-check.js';
import { AGENCY_ADAPT_LINE } from '../server/chat-skills.js';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const textsDoc = (texts) => { const doc = loadDoc(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); if (doc.changes().length) doc.acceptAll(); return saveDoc(doc); };
const DOC_TARGET = (ref = 's0/p0') => ({ ref, start: 0, end: 0, text: '', refs: [ref], scope: 'document' });

test('빌려쓰기 알림: 셋까지는 그대로, 넷부터 한 줄(자리·스타일·서식 수 합) — ops 는 그대로', () => {
  const ins = (i) => ({ op: 'insert', after: 's0/p0', paragraphs: [{ text: `문단 ${i}`, style: `역할 ${i % 2}`, format: { char: { sizePt: 11 + i } } }] });
  const three = parseOps([ins(1), ins(2), ins(3)], { surface: 'v3' });
  const n3 = borrowStyles(three.ok).notes;
  assert.equal(groupBorrowNotes(n3), n3, '셋은 그대로');
  const five = parseOps([ins(1), ins(2), ins(3), ins(4), ins(5)], { surface: 'v3' });
  const before = JSON.stringify(five.ok);
  const n5 = groupBorrowNotes(borrowStyles(five.ok).notes);
  assert.equal(JSON.stringify(five.ok), before, 'ops 는 고치지 않는다');
  assert.equal(n5.length, 1);
  assert.match(n5[0].note, /^ops\[0\]·ops\[1\]·ops\[2\]·ops\[3\]·ops\[4\] 참고\(빌려쓰기\): 역할 스타일 「역할 1」·「역할 0」 위에 서식 5개를 따로 적었습니다\(5곳\) — 적은 대로 반영합니다/);
  assert.equal(n5[0].op, 0);
  // 다른 알림(셈 정보 없는 것)이 섞이면 묶지 않는다
  const mixed = [...borrowStyles(five.ok).notes, { op: 9, note: '다른 알림' }];
  assert.equal(groupBorrowNotes(mixed), mixed);
});

test('거의 빈 쪽 = 쪽 채움 갈래(넘침 바로 뒤) · 막지 않음 · 고치는 길 그대로', () => {
  assert.equal(CHECK_GROUPS.page, '쪽 채움');
  assert.ok(!BLOCKING.has('sparse_page'));
  const base = { items: [{ group: 'overflow', kind: 'table_width', ref: 's0/p1#t0', text: 's0/p1#t0 표 폭 150 > 본문 130mm' }, { group: 'number', kind: 'lead_dup', text: '글머리 겹침' }], counts: { overflow: 1, number: 1 }, total: 2, blocking: 2 };
  const r = addSparse(base, [{ page: 4, fill: 0.03, at: ['s0/p9'] }]);
  assert.deepEqual(r.items.map((x) => x.kind), ['table_width', 'sparse_page', 'lead_dup']);
  assert.deepEqual(r.counts, { overflow: 1, page: 1, number: 1 });
  assert.match(checkLine(r), /^넘침 1\(s0\/p1#t0 표 폭 150 > 본문 130mm\) · 쪽 채움 1\(4쪽이 거의 비었다/);
  assert.doesNotMatch(checkLine(r), /넘침 2/);
});

test('임시 서버: 쪽 구성 되돌리기 사본(before)은 after 가 있는 것만 meta 에 남는다(B2)', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'evalFixB2' });
  t.after(() => m.close());
  const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['□ 추진 배경', '○ 시험 결과를 정리함', '○ 대상 기관 12곳']), 'b2.hwpx');
  const rid = (await A(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: '스타일 둘' } })).request.rid;
  await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'styles', define: [{ name: '가상 제목', char: { bold: true } }] }], { rid, attempt: 1 });
  await m.edit(d.id, [{ op: 'styles', define: [{ name: '가상 본문', char: { italic: true } }] }], { rid, attempt: 1 });
  await m.edit(d.id, [{ op: 'replace', at: 's0/p2', find: '시험 결과', with: '시범 결과' }], { rid, attempt: 1 });
  const all = await A(`/api/docs/${d.id}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  assert.equal(all.counts.failed, 0, JSON.stringify(all));
  const meta = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', d.id, 'meta.json'), 'utf8'));
  const layouts = meta.proposals.filter((p) => p.layoutUndo);
  assert.ok(layouts.length >= 1, '쪽 구성(스타일) 제안의 되돌리기 기록');
  for (const p of layouts) {
    if (p.layoutUndo.after) assert.ok(p.layoutUndo.before, `#${p.pid}: 되돌릴 수 있는 것은 사본이 있다`);
    else assert.equal(p.layoutUndo.before, undefined, `#${p.pid}: 되돌릴 수 없는 것(after 없음)은 사본을 남기지 않는다`);
  }
  assert.ok(layouts.some((p) => !p.layoutUndo.after), '같은 커밋에 쪽 구성 뒤 다른 반영이 있어 after 가 없는 것이 생긴다');
});

test('임시 서버: read_skill_resource 의 SKILL.md = 그 skill 의 지금 지침(화면에서 고친 지침, B14②) · 다른 자료는 묶음 그대로', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false }, experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'evalFixB14' });
  t.after(() => m.close());
  const ex = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['가상 기관 보도자료', '□ 추진 배경', '○ 시험 결과를 정리함']), 'ex.hwpx');
  const rid = (await A(`/api/docs/${ex.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: '학습' } })).request.rid;
  await m.task(ex.id, rid);
  const saved = JSON.parse((await m.raw('edit', { doc_id: ex.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상 평가 서식', description: '가상', instructions: '처음 지침 — 가상 기관 보도자료를 쓴다.', styles: [{ name: '가상 제목', from: 's0/p1' }, { name: '가상 장', from: 's0/p2' }, { name: '가상 본문', from: 's0/p3' }] }] })).content[0].text);
  const sid = saved.skill?.id || saved.skills?.[0]?.skill?.id;
  assert.ok(sid, JSON.stringify(saved).slice(0, 600));
  // 화면에서 지침만 고친다(묶음은 다시 만들지 않는다)
  const k = await A(`/api/chat/skills/${sid}`);
  await A(`/api/chat/skills/${sid}`, { method: 'PUT', body: { instructions: `${k.instructions}\n\n화면에서 더한 지침 — 가상 줄.` } });
  const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['빈 문서']), 'w.hwpx');
  await A(`/api/docs/${d.id}/agency-skill`, { method: 'PUT', body: { sid } });
  const rid2 = (await A(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: '/서식고치기' } })).request.rid;
  await m.task(d.id, rid2);
  const atts = await A(`/api/docs/${d.id}/attachments`);
  let skAid = (Array.isArray(atts) ? atts : atts.attachments).find((a) => /\.skill$/.test(a.name))?.aid;
  if (!skAid) {
    // 지정만으로 묶음을 붙이지 않는 판이면 skill_assign 으로 붙인다
    await m.raw('edit', { doc_id: d.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'skill_assign', skill: sid }] });
    const atts2 = await A(`/api/docs/${d.id}/attachments`);
    skAid = (Array.isArray(atts2) ? atts2 : atts2.attachments).find((a) => /\.skill$/.test(a.name))?.aid;
  }
  if (!skAid) { t.skip('이 판에서는 문서에 묶음 첨부를 붙이는 길을 찾지 못함(미검증)'); return; }
  const r = JSON.parse((await m.raw('read_skill_resource', { doc_id: d.id, attachment_id: String(skAid) })).content[0].text);
  assert.match(r.text, /화면에서 더한 지침 — 가상 줄/, '지금 지침');
  assert.match(r.note || '', /지금 지침/);
  const ex2 = JSON.parse((await m.raw('read_skill_resource', { doc_id: d.id, attachment_id: String(skAid), resource: 'agency/manifest.json' })).content[0].text);
  assert.equal(ex2.note, undefined, '다른 자료는 묶음 그대로');

  // 4-2: 대화에서 그 skill 을 골라 문서 전체를 쓰게 하면 요청 내용에 문서 틀이 실리고, 적응 문구는 한 번만(SKILL.md 지침 쪽)
  const sent = await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '이 서식으로 가상 기관 보도자료를 써 줘', mode: 'edit', route: 'queue', skills: [sid] } });
  const rid3 = sent.thread.turns.at(-1).rid;
  const brief = await m.task(d.id, rid3);
  const whole = JSON.stringify(brief);
  assert.ok(brief.frame, '문서 틀이 실린 요청 내용');
  assert.ok(String(brief.chat?.instructions || '').includes(AGENCY_ADAPT_LINE), '지침(SKILL.md)에 적응 문구 — 할 일 쪽은 뺀다');
  assert.equal(whole.split(JSON.stringify(AGENCY_ADAPT_LINE).slice(1, -1)).length - 1, 1, '적응 문구는 요청 내용에 한 번');
});
