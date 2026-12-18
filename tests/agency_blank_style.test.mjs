// 기관 서식 빈 줄 역할 스타일·뼈대 fill 이 비운 줄(2026-12-11 사용자 지시 — 검증예시5 행정안전부 공고문에서 빈 줄 64개가 본문 크기 15pt 로 들어간 일).
//  ① 엔진: 빈 문단을 from 으로 준 역할 스타일 = 그 빈 줄의 글자 크기·줄 간격(engine/agency/style-from.js paragraphStyleFormat)
//  ② 엔진: 뼈대 fill 로 글이 모두 없어진 줄 — 알림(emptied.left)·drop_emptied_lines 로 지우기(칸의 마지막 줄은 남김 — engine/agency/skeleton.js emptiedLines)
//  ③ 임시 서버(빈 포트·임시 data·모의 AI): skill_save 의 빈 줄 스타일 → SKILL.md 줄 → 다른 문서에 들여 {text:'', style} 로 넣으면 8pt·130%
//  ④ 안내 글: 빈 줄 스타일·초안의 writing_roles·쪽 채우기 빈 문단
// 예시 문서는 빈 문서 틀에 엔진으로 직접 만든다(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { charShapeProps, defineStyle, formatParagraphs, formattingCatalog, inspectFormatting } from '../engine/formatting.js';
import { defineRoleStyles } from '../engine/agency/style-from.js';
import { prepareSkeleton } from '../engine/agency/skeleton.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { skillGuide } from '../server/agency-skill.js';
import { DRAFT_NEXT } from '../server/agency-draft.js';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
/** 예시: 제목 · 빈(8pt·130%) · 항목 · 빈(8pt·130%) · 항목 — 제목은 '항목 제목'(15pt), 항목은 바탕글 */
function example() {
  const doc = blankDoc();
  const id = defineStyle(doc, { name: '항목 제목', baseStyle: '바탕글', format: { char: { sizePt: 15, bold: true } } }).id;
  doc.insertFinalParagraphsAfter(0, 0, ['1. 추진 배경', '', '○ 첫 항목', '', '○ 둘째 항목']);
  formatParagraphs(doc, ['s0/p1'], { styleId: id });
  formatParagraphs(doc, ['s0/p2', 's0/p4'], { char: { sizePt: 8 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 130 } } });
  return doc;
}
const lineOf = (doc, ref) => {
  const f = inspectFormatting(doc, ref);
  const size = charShapeProps(doc, f.emptyCharPrId ?? f.runs[0]?.charPrId)?.sizePt ?? null;   // 빈 문단은 run 글자가 없다 — 빈 문단의 글자 모양
  return { size, line: f.paragraph.lineSpacing };
};

test('엔진: 빈 문단 from = 빈 줄 스타일(그 빈 줄의 크기·줄 간격) · 글 문단은 예전 그대로', () => {
  const doc = example();
  const out = defineRoleStyles(doc, [{ name: '항목 빈 줄', from: 's0/p2' }, { name: '제목', from: 's0/p1' }]);
  const blank = out.find((s) => s.name === '항목 빈 줄');
  assert.equal(blank.blank, true);
  assert.equal(blank.values.char.sizePt, 8, '빈 줄의 글자 크기(바탕글 10pt 가 아니라)');
  assert.deepEqual(blank.values.paragraph.lineSpacing, { type: 'PERCENT', value: 130 });
  assert.deepEqual(blank.peers, ['s0/p2'], '같은 꼴 문단을 세지 않는다 — from 하나');
  const title = out.find((s) => s.name === '제목');
  assert.equal(title.blank, undefined);
  assert.equal(title.values.char.sizePt, 15);
});

/** 뼈대: s0/p0(구역 설정) · 표 하나(칸 문단 '목차' · 가 · 나 · 다 · 라) */
function skeleton() {
  const doc = blankDoc();
  doc.insertTableAfter(0, 0, { rows: [['목차']] });
  doc.editTable('s0/p1#t0', [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: ['목차', '가 항목', '나 항목', '다 항목', '라 항목'].map((text) => ({ text })) }]);
  return saveDoc(doc);
}

test('엔진: 뼈대 fill 이 비운 줄 — 알림 · drop_emptied_lines 로 지우기 · 칸의 마지막 줄은 남김', () => {
  const bytes = skeleton();
  const fill = [{ find: '가 항목', with: '새 가' }, { find: '다 항목', with: '' }, { find: '라 항목', with: '' }];
  const kept = loadDoc(bytes);
  const a = prepareSkeleton(kept, { name: '목차', fill });
  assert.deepEqual(a.emptied, { left: ['s0/p1/n3', 's0/p1/n4'], removed: 0 });
  const dropped = loadDoc(bytes);
  const b = prepareSkeleton(dropped, { name: '목차', fill, drop_emptied_lines: true });
  assert.deepEqual(b.emptied, { left: [], removed: 2 });
  assert.equal(dropped.tables()[0].cells[0].text, '목차\n새 가\n나 항목', '빈 줄째 지웠다');
  // 칸 글을 모두 비우면 칸의 마지막 줄 하나는 남긴다(칸에는 문단이 하나 있어야 한다)
  const all = loadDoc(bytes);
  const c = prepareSkeleton(all, { name: '목차', drop_emptied_lines: true, fill: ['목차', '가 항목', '나 항목', '다 항목', '라 항목'].map((find) => ({ find, with: '' })) });
  assert.equal(c.emptied.removed, 4);
  assert.equal(c.emptied.left.length, 1);
  assert.equal(all.tables()[0].cells[0].refs.length, 1);
  // fill 이 글을 남기면 알리지 않는다
  assert.deepEqual(prepareSkeleton(loadDoc(bytes), { name: '목차', fill: [{ find: '가 항목', with: '새 가' }] }).emptied, { left: [], removed: 0 });
});

test('안내: 빈 줄 스타일 · 초안의 writing_roles · 쪽 채우기 빈 문단 · 쪽 나눔으로 새 쪽', () => {
  const learn = skillGuide('skill:learn');
  assert.match(learn, /빈 줄 스타일: 역할 스타일은 글자가 있는 문단에서 글자 모양을 배운다\. 예외로 from 에 빈 문단/u);
  assert.match(learn, /초안의 writing_roles 는 빼지 않는다/u);
  assert.match(learn, /쪽 채우기 빈 문단: .*그 빈 문단의 목적은 새 쪽 시작이고 빈 문단의 수는 서식이 아니다/u);
  assert.match(learn, /서버가 예시를 조판해 가린다: .*새 쪽 시작\('빈 문단을 채워 쪽 넘김'\)/u);
  assert.match(DRAFT_NEXT, /빈 문단을 채워 쪽을 넘긴 자리도 새 쪽 시작으로/u);
  assert.match(DRAFT_NEXT, /writing_roles 는 빼지 않는다/u);
  const write = skillGuide('skill:write');
  assert.match(write, /새 쪽에서 시작할 글은 쪽 나눔.*빈 문단을 채워 쪽을 넘기지 않는다/u);
  assert.match(write, /drop_emptied_lines:true/u);
});

test('임시 서버: 빈 줄 스타일 저장 → SKILL.md 줄 → 들여 {text:\'\', style} = 8pt·130%', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3BlankStyle' });
  t.after(() => m.close());
  const api = srv.api('a');
  const source = await uploadDoc(srv.base, srv.tokens.a, saveDoc(example()));
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '빈 줄 서식', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '항목 제목', from: 's0/p1' }, { name: '항목 빈 줄', from: 's0/p2' }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  assert.match(JSON.stringify(learned), /항목 빈 줄/u);
  const sid = learned.skills[0].skill.id;
  const archive = Buffer.from((await api.res(`/api/chat/skills/${sid}/export`)).data);
  const zip = await JSZip.loadAsync(archive);
  const md = await zip.file(Object.keys(zip.files).find((f) => f.endsWith('SKILL.md'))).async('string');
  assert.match(md, /「항목 빈 줄」 ← s0\/p2\(빈 줄 8pt · 줄 간격 130% — 넣을 때 \{text:'', style:'항목 빈 줄'\}\)/u);

  // 다른 문서에 들여 넣기
  const target = blankDoc(); target.insertFinalParagraphsAfter(0, 0, ['기존 문단']);
  const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(target));
  const route = `/api/docs/${d.id}`;
  const skill = await api(`${route}/attachments`, { method: 'POST', body: archive, headers: { 'x-file-name': 'blank.skill' } });
  const applyAll = async (result) => {
    const current = await api(`${route}/proposals`);
    for (const pid of receiptPids(result)) if (current.find((p) => p.pid === pid)?.status === 'pending') await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
  };
  await applyAll(assertSaved(await m.edit(d.id, [{ op: 'styles', import: { attachment_id: skill.aid, resource: 'agency/example.hwpx', only: ['항목 제목', '항목 빈 줄'] }, apply_now: true }])));
  await applyAll(assertSaved(await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '2. 추진 방향', style: '항목 제목' }, { text: '', style: '항목 빈 줄' }, { text: '○ 새 항목' }] }])));
  const cur = loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
  const texts = cur.sections[0].bodyParas.map((p) => p.ref + ':' + p.chars.map((c) => c.ch).join(''));
  const at = (s) => texts.find((x) => x.endsWith(':' + s))?.split(':')[0];
  const blankRef = `s0/p${Number(at('2. 추진 방향').slice(4)) + 1}`;
  const got = lineOf(cur, blankRef);
  assert.equal(got.size, 8, `넣은 빈 줄의 글자 크기 — ${JSON.stringify(texts)}`);
  assert.deepEqual(got.line, { type: 'PERCENT', value: 130 });
  assert.equal(formattingCatalog(cur).styles.find((x) => String(x.id) === String(inspectFormatting(cur, blankRef).styleId))?.name, '항목 빈 줄');
});
