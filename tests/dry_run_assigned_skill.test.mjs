// [hwpx-cowork] 2026-12-25(9) dry_run 은 같은 호출의 skill_assign 이 적용된 것으로 보고 미리 본다(사용자 지시 '가능하도록 수정'). 모델을 부르지 않는다.
// 6차 운영 실험 E1(Claude Code): [skill_assign + 문서 op 45개] 를 dry_run 으로 냈는데 지정 전 모습으로 계산해 7쪽·제안 118개로 보였고, 저장하니 그 서식의 빈 줄·새 쪽이 더해져 8쪽·144개가 됐다.
//  ① 지정한 적 없는 문서 + 그 문서에 붙지 않은 서식: dry_run 의 쪽 수·만들 제안 수 = 저장한 결과 · 문서의 지정은 저장 전까지 그대로 · 첨부를 생략한 op 도 그 서식을 읽는다
//  ② 그 dry_run 의 사본 보기(read … dry_run_id)와 patch 를 얹은 dry_run 도 같은 지정으로 본다 · 같은 때 다른 호출은 지정이 없는 문서로 본다
//  ③ 지정을 푸는 dry_run 은 푼 모습으로, 푸는 호출에서 첨부를 생략한 op 는 예전처럼 거절한다
//   node --test tests/dry_run_assigned_skill.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defineStyle, formatParagraphs, formatRange } from '../engine/formatting.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { setAgencySkill } from '../server/agency-flag.js';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
/** 예시: 표지 · [장 제목(쪽 나눔) · 빈 둘(8pt) · 본문]×3 — 장마다 새 쪽, 본문 앞 빈 줄 둘 */
function example() {
  const doc = blankDoc(); const id = {};
  for (const name of ['시험장제목', '시험본문']) id[name] = defineStyle(doc, { name, baseStyle: '바탕글', format: name === '시험장제목' ? { char: { bold: true } } : {} }).id;
  const texts = ['표지 제목']; const at = { title: [], body: [], blank: [] };
  for (let c = 1; c <= 3; c++) { at.title.push(`s0/p${texts.length + 1}`); texts.push(`제 ${c} 장 ${['총칙', '운영', '보칙'][c - 1]}`); for (let k = 0; k < 2; k++) { texts.push(''); at.blank.push(`s0/p${texts.length}`); } at.body.push(`s0/p${texts.length + 1}`); texts.push(`본문 ${c}입니다.`); }
  doc.insertFinalParagraphsAfter(0, 0, texts);
  formatParagraphs(doc, at.title, { styleId: id['시험장제목'] }); formatParagraphs(doc, at.body, { styleId: id['시험본문'] });
  formatParagraphs(doc, at.blank, { char: { sizePt: 8 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 130 } } });
  for (const r of at.title) formatRange(doc, r, { start: 0, end: doc.resolve(r).p.chars.length, paragraph: { pageBreakBefore: true } });
  return { bytes: saveDoc(doc), at };
}

test('dry_run 이 같은 호출의 skill_assign 을 적용한 모습으로 미리 본다 — 저장한 결과와 쪽 수·제안 수가 같다', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, verify: { pages: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  // dry_run_id 를 이어 내는 호출(patch·저장)
  const redo = (docId, rid, id, { patch = null, dryRun = false } = {}) => m.call('edit', { doc_id: docId, request_id: rid, expected_attempt: 1, dry_run_id: id, ...(patch ? { patch } : {}), ...(dryRun ? { dry_run: true } : {}) });
  const assigned = async (docId) => (await A(`/api/docs/${docId}/agency-skill`)).skill?.name ?? null;
  const start = async (docId, text, skills = []) => { const s = await A(`/api/docs/${docId}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue', skills } }); const rid = s.thread.turns.at(-1).rid; await m.task(docId, rid); return rid; };
  const { bytes, at } = example();
  const ex = await uploadDoc(srv.base, srv.tokens.a, bytes, '가상 예시.hwpx');
  const learn = await start(ex.id, '이 문서로 기관 서식을 배워 줘', ['b:agency-learn']);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '새 쪽 서식', instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '시험장제목', from: at.title[0] }, { name: '시험본문', from: at.body[0] }],
    writing_roles: [{ name: '장 제목', samples: [{ at: at.title }] }, { name: '본문', samples: [{ at: at.body }] }] }], { rid: learn, attempt: 1 });
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed));
  assert.equal(await assigned(ex.id), null, '저장만 했다');

  // ① 새 문서 — 지정도, 묶음 첨부도 없다
  const target = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), '새 문서.hwpx');
  const rid = await start(target.id, '새 쪽 서식으로 세 장을 써 줘');
  const ops = [{ op: 'skill_assign', skill: '새 쪽 서식' }, { op: 'styles', import: { resource: 'agency/example.hwpx' }, apply_now: true },
    { op: 'insert', after: 's0/p0', paragraphs: [1, 2, 3].flatMap((n) => [{ text: `제 ${n} 장 가상`, style: '시험장제목' }, { text: `가상 본문 ${n}`, style: '시험본문' }]) }];
  const dry = await m.edit(target.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed)); assert.equal(await assigned(target.id), null, 'dry_run 은 문서의 지정을 바꾸지 않는다');
  assert.match(dry.notes[0], /^skill_assign 의 「새 쪽 서식」 을 지정한 것으로 보고 미리 봤다\(문서의 지정은 저장할 때 바뀐다\) · 그 묶음을 문서 첨부 a\d+ 로 붙였다$/);
  assert.ok(dry.notes.some((n) => /새 쪽|쪽 나눔/.test(typeof n === 'string' ? n : n.note)), `그 서식의 새 쪽·빈 줄을 맞춘 알림: ${JSON.stringify(dry.notes)}`);
  assert.equal(dry.pages.all_applied, 3, `장마다 새 쪽: ${JSON.stringify(dry.pages)}`);

  // ② 사본 보기 · patch · 다른 호출
  const text = await m.read(target.id, { view: 'pages', dry_run_id: dry.dry_run_id });
  assert.equal((text.match(/새 쪽 시작\(쪽 나눔\)/g) || []).length, 2, text.slice(0, 900));
  const [patched, plain] = await Promise.all([
    redo(target.id, rid, dry.dry_run_id, { patch: [{ op: 2, paragraph: 1, merge: { text: '고친 본문 1' } }], dryRun: true }),
    m.edit(target.id, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '가' }, { text: '나' }] }], { rid, attempt: 1, dryRun: true })]);
  assert.ok(!patched.failed?.length, JSON.stringify(patched.failed)); assert.equal(patched.pages.all_applied, 3, JSON.stringify(patched.pages));
  assert.ok(!plain.failed?.length, JSON.stringify(plain.failed)); assert.equal(plain.pages.all_applied, 1); assert.ok(!(plain.notes || []).some((n) => /지정한 것으로/.test(typeof n === 'string' ? n : n.note)), '같은 때 다른 호출은 지정이 없는 문서');

  // 저장 — 미리 본 것과 같다
  const real = await redo(target.id, rid, patched.dry_run_id);
  assert.ok(!real.failed?.length, JSON.stringify(real.failed)); assert.equal(await assigned(target.id), '새 쪽 서식');
  assert.equal(real.pages.all_applied, patched.pages.all_applied, JSON.stringify(real.pages));
  assert.equal(real.saved.reduce((n, x) => n + (x.count ?? 1), 0), patched.made, '만들 제안 수 = 저장한 제안 수(그 서식의 빈 줄까지)');

  // ③ 지정을 푸는 dry_run
  const off = [{ op: 'skill_assign', skill: null }, { op: 'insert', after: 's0/p0', paragraphs: [{ text: '제 9 장 가상', style: '시험장제목' }] }];
  const offDry = await m.edit(target.id, off, { rid, attempt: 1, dryRun: true });
  assert.ok(!offDry.failed?.length, JSON.stringify(offDry.failed)); assert.match(offDry.notes[0], /지정을 푼 것으로 보고/); assert.equal(await assigned(target.id), '새 쪽 서식');
  const bad = await m.edit(target.id, [{ op: 'skill_assign', skill: null }, { op: 'styles', import: { resource: 'agency/example.hwpx' } }], { rid, attempt: 1, dryRun: true });
  assert.match(bad.failed[0].error, /지정을 풀어 attachment_id 를 생략한 이 op 의 출처가 없어진다/);
});
