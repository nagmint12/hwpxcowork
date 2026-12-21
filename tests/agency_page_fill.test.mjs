// 기관 서식 skill — 빈 문단을 채워 다음 장을 새 쪽으로 넘긴 예시(2026-12-11 사용자 지시 '새 쪽 시작은 사람도 판단하는 기준 — 빈 문단 여러 개와 새 쪽 시작이
// 겹치면 새 쪽 시작을 위한 빈 문단으로 알아보게'). 예시를 조판한 쪽 배치(server/agency-pages.js)로 가린 자리를 새 쪽 시작 'blank_fill' 로 배우고, 그 빈 문단 수는
// 앞뒤 빈 문단으로 세지 않으며, 쓸 때 그 역할 스타일 문단에는 빈 문단이 아니라 쪽 나눔을 넣는다(2026-12-18 — writing:{role} 을 없앴다). 예시 문서는 빈 문서 틀에 엔진으로 만든다(실제 기관 문서 아님).
// 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { defineStyle, forcedPageBreak, formatParagraphs, formatRange } from '../engine/formatting.js';
import { analyzeWritingSample } from '../engine/agency/profile.js';
import { examplePages } from '../server/agency-pages.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const FILL = 32;
/**
 * 예시: 제 1 장 · 본문×2 · 제 2 장(쪽 나눔) · 본문 · 빈 문단×FILL · 제 3 장(쪽 나눔 없음 — 빈 문단으로 다음 쪽) · 본문
 * → { bytes, titles, bodies }
 */
function example() {
  const doc = blankDoc();
  const title = defineStyle(doc, { name: '장제목', baseStyle: '바탕글', format: { char: { bold: true } } }).id;
  const texts = ['제 1 장 총칙', '  본문 하나입니다.', '  본문 둘입니다.', '제 2 장 운영', '  본문 셋입니다.', ...Array(FILL).fill(''), '제 3 장 보칙', '  본문 넷입니다.'];
  doc.insertFinalParagraphsAfter(0, 0, texts);
  const titles = [], bodies = [];
  texts.forEach((t, i) => { if (/^제 \d 장/u.test(t)) titles.push(`s0/p${i + 1}`); else if (t) bodies.push(`s0/p${i + 1}`); });
  formatParagraphs(doc, titles, { styleId: title });
  formatRange(doc, titles[1], { start: 0, end: doc.resolve(titles[1]).p.chars.length, paragraph: { pageBreakBefore: true } });
  return { bytes: saveDoc(doc), titles, bodies };
}
const at = (ref) => ref.slice(1).split('/p').map(Number);
const items = (mode) => mode.items.map((x) => [x.value, x.count]);

test('배우기: 쪽 경계에 걸린 빈 문단 덩이 = 새 쪽 시작(blank_fill), 그 수는 세지 않는다', { timeout: 120000 }, async () => {
  const ex = example();
  const lay = await examplePages({}, [{ n: 1, bytes: ex.bytes }]);
  assert.deepEqual(lay.missing, []);
  const pages = lay.of(1);
  const [t1, t2, t3] = ex.titles.map((r) => pages.first(...at(r)));
  assert.equal(t1, 0);
  assert.equal(t3, t2 + 1, '시험지: 빈 문단이 제 3 장을 다음 쪽으로 민다');
  assert.ok(pages.last(...at(ex.bodies[2])) < t3);

  const learned = analyzeWritingSample(loadDoc(ex.bytes), ex.titles, { slotRefs: new Set(), pages }).spacing;
  assert.deepEqual(items(learned.new_page), [['page_break', 1], ['blank_fill', 1]]);
  assert.equal(learned.blank_before.observations, 0, `빈 문단 ${FILL}개는 앞 빈 문단으로 세지 않는다`);
  assert.deepEqual(learned.edges, { new_page: 1, blank_before: 3, blank_after: 0, page_fill: 1 });

  // 쪽 배치가 없으면(조판 어림 끔 등) 예전처럼 빈 문단 수로 센다
  const old = analyzeWritingSample(loadDoc(ex.bytes), ex.titles, { slotRefs: new Set() }).spacing;
  assert.deepEqual(items(old.new_page), [['page_break', 1], ['none', 1]]);
  assert.deepEqual(items(old.blank_before), [[FILL, 1]]);
  assert.deepEqual(old.edges, { new_page: 1, blank_before: 2, blank_after: 0 });

  // 앞 장 끝 본문의 뒤 빈 문단도 세지 않는다(그 덩이 다음 글이 쪽을 넘김)
  const body = analyzeWritingSample(loadDoc(ex.bytes), ex.bodies, { slotRefs: new Set(), pages }).spacing;
  assert.deepEqual(items(body.blank_after), [[0, 2]]);
  assert.equal(body.edges.page_fill_after, 1);
  assert.deepEqual(items(body.new_page), [['none', 4]]);
});

test('배우기: 빈 문단 하나·보통 수 안이면 새 쪽으로 배우지 않는다 · 흐름으로 쪽 맨 위에 온 문단은 세지 않는다', () => {
  const doc = blankDoc();
  // 본문 가 · 빈 · 본문 나 · 빈 · 본문 다 · 본문 라 · 빈 · 빈 · 본문 마
  const texts = ['본문 가', '', '본문 나', '', '본문 다', '본문 라', '', '', '본문 마'];
  doc.insertFinalParagraphsAfter(0, 0, texts);
  const refs = texts.flatMap((t, i) => (t ? [`s0/p${i + 1}`] : []));
  // 거짓 쪽 배치(문단 차례 = s0/p0 틀의 빈 문단부터): 본문 나(앞 빈 1) · 본문 라(앞 빈 0) · 본문 마(앞 빈 2) 가 새 쪽 맨 위
  const pageOf = [0, 0, 0, 1, 1, 1, 2, 2, 2, 3];
  const pages = { first: (s, p) => pageOf[p] ?? null, last: (s, p) => pageOf[p] ?? null };
  const r = analyzeWritingSample(loadDoc(saveDoc(doc)), refs, { slotRefs: new Set(), pages }).spacing;
  // 본문 가: 문서 첫 글 · 나: 빈 하나 → 보통 간격(1개로 셈), 새 쪽은 세지 않음 · 다: 쪽 안 → 새 쪽 아님 · 라: 빈 없음 → 둘 다 세지 않음 · 마: 빈 둘 > 보통(1) → blank_fill
  assert.deepEqual(items(r.new_page), [['none', 1], ['blank_fill', 1]]);
  assert.deepEqual(items(r.blank_before), [[1, 2]]);
  // 뒤 빈 문단: 가 1(쪽 경계 — 보통 수 안이라 셈) · 나 1 · 다 0(다음 라가 흐름으로 쪽 맨 위 — 세지 않음) · 라 2(다음 마가 쪽 채우기 — 세지 않음) · 마 끝
  assert.deepEqual(items(r.blank_after), [[1, 2]]);
  assert.deepEqual(r.edges, { new_page: 3, blank_before: 3, blank_after: 3, page_fill: 1, page_fill_after: 1 });
  assert.equal(r.edges.page_fill, 1);
});

test('저장·쓰기: SKILL.md 에 빈 문단을 채워 쪽 넘김 · 역할 스타일 문단은 쪽 나눔으로', { timeout: 240000 }, async (t) => {
  const ex = example();
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3PageFill' });
  t.after(() => m.close());
  const api = srv.api('a');
  const source = await uploadDoc(srv.base, srv.tokens.a, ex.bytes);
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '쪽 채우기 서식', instructions: '장 제목은 새 쪽에서 시작한다.',
    styles: [{ name: '장제목', from: ex.titles[0] }],
    writing_roles: [{ name: '장 제목', samples: [{ at: ex.titles }] }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  assert.ok(!(JSON.stringify(learned).includes('쪽 배치를 읽지 못했다')), '쪽 배치를 읽었다');
  const sid = learned.skills[0].skill.id;
  const archive = Buffer.from((await api.res(`/api/chat/skills/${sid}/export`)).data);
  const zip = await JSZip.loadAsync(archive);
  const file = (name) => zip.file(Object.keys(zip.files).find((f) => f.endsWith(name))).async('string');
  const spacing = JSON.parse(await file('agency/manifest.json')).writing_roles[0].samples[0].spacing;
  assert.deepEqual(items(spacing.new_page), [['page_break', 1], ['blank_fill', 1]]);
  assert.equal(spacing.blank_before.observations, 0);
  const md = await file('SKILL.md');
  const line = md.split('\n').find((l) => l.includes('「장 제목」'));
  assert.match(line, /새 쪽 시작 2\/2\(쪽 나눔 1 · 빈 문단을 채워 쪽 넘김 1\)/u);
  assert.doesNotMatch(line, /앞 빈 문단/u, `빈 문단 ${FILL}개를 앞 빈 문단 규칙으로 적지 않는다`);
  assert.match(md, /'빈 문단을 채워 쪽 넘김'은 예시가 빈 문단을 여러 개 채워 새 쪽을 만든 자리다/u);

  // 쓸 문서: 머리 · 빈 · 다음 문단 — 새 장 제목은 쪽 나눔으로(빈 문단을 채우지 않는다)
  const target = blankDoc();
  defineStyle(target, { name: '장제목', baseStyle: '바탕글', format: { char: { bold: true } } });
  target.insertFinalParagraphsAfter(0, 0, ['기존 머리 문단', '', '기존 다음 문단']);
  const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(target));
  await api(`/api/docs/${d.id}/agency-skill`, { method: 'PUT', body: { sid } });
  await api(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '장을 더해 줘', target: { scope: 'document' }, route: 'queue' } });
  const saved = assertSaved(await m.edit(d.id, [{ op: 'insert', after: 's0/p3', paragraphs: [{ text: '제 4 장 부칙', style: '장제목' }] }]));
  const notes = (saved.notes || []).map((n) => n.note ?? n).join('\n');
  assert.match(notes, /앞 쪽 나눔\(2\/2\)/u);
  assert.match(notes, /예시 1건은 빈 문단을 채워 새 쪽으로 넘겼다 — 빈 문단 대신 쪽 나눔으로 넣었습니다/u);
  const route = `/api/docs/${d.id}`;
  const current = await api(`${route}/proposals`);
  for (const pid of receiptPids(saved)) if (current.find((p) => p.pid === pid)?.status === 'pending') await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
  const doc = loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
  const list = doc.paragraphs({ nested: false });
  assert.deepEqual(list.map((p) => p.text), ['', '기존 머리 문단', '', '기존 다음 문단', '제 4 장 부칙'], '빈 문단을 더하지 않았다');
  assert.equal(forcedPageBreak(doc, 's0/p4'), true);
});
