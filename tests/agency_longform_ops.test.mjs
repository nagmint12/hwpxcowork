// 긴 기관 서식(30쪽 공고문) 쓰기에서 실제 에이전트가 막힌 op 두 가지(2026-12-11 실험 r01 — 국토교통부 공고를 한 호출 48 op 로 냈다).
//  ① 예시 표를 본뜬 새 표(table {like:{attachment_id, resource, table}})의 page_break_before — 거절돼 제안요청서 둘째 과제의 머리표를 새 쪽에 못 냈다
//  ② 같은 호출의 new_section 이 만들 구역(반영 전이라 아직 없음)의 section op — 호출 전체가 NO_SECTION 으로 끝났다 → 그 op 만 실패로, 까닭과 길을 함께
//  ③ 긴 쓰기 검사 한도 = 일의 양만큼(server/page-estimate.js checkBudgetMs)
//  ④ 쪽 번호 부호를 품은 뼈대(r02 — 새로 배운 skill 의 '공고 머리') 뒤 같은 요청의 다른 뼈대·예시 넣기가 STALE '쪽 번호' — 따라간다(server/service.js)
// 예시 문서는 시험 도우미가 엔진으로 만든 기관 서식 예시(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { inspectFormatting } from '../engine/formatting.js';
import { parseOps, prepareOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const openTag = (doc, i) => { const s = doc.sections[0]; const p = s.bodyParas[i]; return s.xml.slice(p.start, s.xml.indexOf('>', p.start) + 1); };

test('엔진: 예시 표를 본뜬 새 표의 page_break_before = 표 문단 앞 쪽 나눔(없으면 그대로)', () => {
  const src = loadDoc(makeAgency('A').bytes);
  const rows = [['제목1', '제목2', '제목3'], ['값1', '값2', '값3']];
  const like = { attachment_id: 'a', table: 's0/p13#t0' };
  const a = blank();
  editPageLayout(a, [{ op: 'table_like', after: 's0/p0', like, rows, page_break_before: true }], { documentOf: () => src });
  assert.match(openTag(a, 1), /pageBreak="1"/, '넣은 표 문단이 새 쪽에서 시작');
  const b = blank();
  editPageLayout(b, [{ op: 'table_like', after: 's0/p0', like, rows }], { documentOf: () => src });
  assert.doesNotMatch(openTag(b, 1), /pageBreak="1"/);
});

test('v3 꼴: table 의 like(외부 본보기)는 page_break_before 를 받아 table_like 로 넘긴다', () => {
  const doc = blank();
  const parsed = parseOps([{ op: 'table', after: 's0/p0', page_break_before: true, like: { attachment_id: 'a1', resource: 'agency/example.hwpx', table: 's1/p1#t0' }, rows: [['가', '나']] }]);
  assert.deepEqual(parsed.errors, []);
  const out = prepareOps(doc, parsed.ok);
  assert.deepEqual(out.errors, []);
  const step = out.steps.find((s) => s.kind === 'solo_layout');   // [2026-12-13] 본보기 표도 op 하나 = 제안 하나(같은 after 의 넣기와 낸 차례대로)
  assert.equal(step.ops[0].op, 'table_like');
  assert.equal(step.ops[0].page_break_before, true);
});

test('v3: 아직 없는 구역의 section op 는 그 op 만 실패 — 같은 호출의 new_section 이면 예시 쪽 설정이 함께 든다고 알린다', () => {
  const doc = blank();
  const parsed = parseOps([
    { op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: '첨부 띠', new_section: true },
    { op: 'section', section: 1, setup_from: { attachment_id: 'a1', resource: 'agency/example.hwpx', section: 1 } },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문' }] },
  ]);
  assert.deepEqual(parsed.errors, []);
  const out = prepareOps(doc, parsed.ok);
  assert.equal(out.errors.length, 1, JSON.stringify(out.errors));
  assert.match(out.errors[0].error, /ops\[1\] section: 구역 section 1 이 문서에 아직 없습니다\(지금 구역 s0~s0 — 대기 제안은 반영 전이라 구역을 만들지 않았다\)\. 이 호출의 new_section 이 만들 구역이면/u);
  // new_section 이 없는 호출이면 새 구역을 만드는 길을 알린다
  const alone = prepareOps(doc, parseOps([{ op: 'section', section: 2, page_start: 1 }]).ok);
  assert.match(alone.errors[0].error, /새 구역은 skeleton·insert_document 의 new_section 으로 만든다/u);
  // 있는 구역은 예전 그대로 받는다
  assert.deepEqual(prepareOps(doc, parseOps([{ op: 'section', section: 0, page_start: 1 }]).ok).errors, []);
});

test('긴 쓰기 검사 한도: dry_run·완료 막기·쪽 그림의 반영 흉내 한도는 일의 양만큼(75초까지)', async () => {
  await import('../server/service.js');   // 서버가 읽는 차례(page-estimate.js 를 먼저 읽으면 mcp2/service.js 와 순환)
  const { checkBudgetMs, estimateLimits } = await import('../server/page-estimate.js');
  const lim = estimateLimits({});
  const steps = (n) => Array.from({ length: n }, (_, i) => (i % 2 ? { kind: 'structure', indexes: [i] } : { kind: 'proposals', items: [{ index: i }] }));
  assert.equal(checkBudgetMs(lim, { steps: [] }), 20000, '작은 쓰기는 예전 그대로 20초');
  assert.equal(checkBudgetMs(lim, { steps: steps(5) }), 20000);
  assert.equal(checkBudgetMs(lim, { steps: steps(47) }), 70500, '30쪽 공고문 한 호출(op 47) = op 하나 1.5초');
  assert.equal(checkBudgetMs(lim, { steps: steps(200) }), 75000, '75초까지(Codex 실행기 도구 한도 120초 안)');
  assert.equal(checkBudgetMs(lim, { proposals: 30 }), 20000);
  assert.equal(checkBudgetMs(lim, { proposals: 258 }), 75000, '완료 막기: 대기 제안 하나 0.3초');
  assert.equal(checkBudgetMs(estimateLimits({ verify: { pages: { checkBudgetMs: 5000, checkMaxMs: 9000 } } }), { steps: steps(47) }), 9000, '설정이 이긴다');
  assert.equal(checkBudgetMs(estimateLimits({ verify: { pages: { checkBudgetMs: 4000 } } }), { steps: steps(47) }), 15000, '검사 한도를 낮춘 설정이면 늘어나는 끝도 같은 비율(4초 → 15초)');
  assert.equal(checkBudgetMs(estimateLimits({ verify: { pages: { budgetMs: 1, checkBudgetMs: 1 } } }), { steps: steps(2) }), 3.75, '시험의 1ms 한도는 op 수로 다시 늘지 않는다(mcp_apply_check)');
});

test('임시 서버: 쪽 번호 부호를 품은 뼈대를 먼저 반영해도 같은 요청의 다른 뼈대가 따라간다(STALE 없음) · 메모만 든 빈 첫 줄은 줄 간격 0%', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  // 예시: 제목 상자 문단(s0/p1)에 쪽 번호 위치 부호 — 실제 공고문 첫 쪽 머리처럼(엔진으로 만든 가상 예시)
  const src = loadDoc(makeAgency('A').bytes); const sec = src.sections[0]; const p1 = sec.bodyParas[1];
  const runAt = sec.xml.indexOf('<hp:run', p1.start); const runEnd = sec.xml.indexOf('>', runAt) + 1;
  sec.load(sec.xml.slice(0, runEnd) + '<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>' + sec.xml.slice(runEnd));
  assert.ok(/<hp:pageNum\b/.test(src.sections[0].xml));
  const ex = await uploadDoc(srv.base, srv.tokens.a, saveDoc(src), '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식',
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  assert.match(JSON.stringify(saved.skills[0].skeletons[0].stripped), /쪽 번호 위치/, '뼈대에서 쪽 번호 부호를 뺐다 — 쓸 때 codes 로 복원(r02 의 공고 머리와 같은 꼴)');
  const d = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), '새 공고.hwpx');
  const D = `/api/docs/${d.id}`;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 새 공고를 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  // [2026-12-11] Codex 실험(r03)처럼 빈 첫 문단에 AI 의견 메모 — 그 문단은 채우지 않으므로(12-04) 빈 줄로 남아 첫 쪽 내용을 밀던 것
  const memo = await m.edit(d.id, [{ op: 'memo', at: 's0/p0', text: '담당자 연락처는 자리 표시로 두었습니다' }], { rid, attempt: 1 });
  assert.ok(!memo.failed?.length, JSON.stringify(memo));
  const r = await m.edit(d.id, [
    { op: 'skeleton', after: 's0/p0', name: '제목 상자', codes: [{ at: 's0/p1', kind: 'page_number', position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' }] },
    { op: 'skeleton', after: 's0/p0', name: '자료 표' },
  ], { rid, attempt: 1, dryRun: true });
  assert.ok(!r.failed?.length && !r.apply_failed?.length, `dry_run 반영 검사: ${JSON.stringify(r.apply_failed || r.failed)}`);
  const w = await m.edit(d.id, [
    { op: 'skeleton', after: 's0/p0', name: '제목 상자', codes: [{ at: 's0/p1', kind: 'page_number', position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' }] },
    { op: 'skeleton', after: 's0/p0', name: '자료 표' },
  ], { rid, attempt: 1 });
  assert.ok(!w.failed?.length, JSON.stringify(w));
  const pending = (await A(`${D}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
  assert.ok(pending.length >= 2);
  for (const p of pending) {
    const res = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    assert.equal(res.status, 200, `#${p.pid} ${JSON.stringify(res.data).slice(0, 300)}`);
  }
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  assert.ok(/<hp:pageNum\b/.test(cur.sections[0].xml), '제목 상자 뼈대의 쪽 번호 부호가 들어왔다');
  assert.equal(cur.tables().length, 2, '두 뼈대가 모두 반영됐다');
  const first = inspectFormatting(cur, 's0/p0', { fingerprint: false });
  assert.equal(first.text, '', '메모가 든 빈 첫 문단은 채우지 않았다(12-04 규칙 그대로)');
  assert.equal(cur.memos().filter((x) => x.ref === 's0/p0').length, 1);
  assert.deepEqual(first.paragraph.lineSpacing, { type: 'PERCENT', value: 0 }, '메모만 든 빈 첫 줄은 줄 간격 0% 로 접혀 첫 쪽 내용을 밀지 않는다');
});

test('dry_run patch: 키 하나만 바꾸려던 set 은 빠진 것(op 이름)과 merge 길을 알린다 · merge 는 맨 윗 키 단위', async () => {
  const { applyDryRunPatch } = await import('../server/mcp2/dry-run-store.js');
  const base = [{ op: 'skeleton', after: 's0/p0', name: '공고 머리', fill: [{ find: '가', with: '나' }] }, { op: 'table', after: 's0/p0', rows: [['a']], look: { attachment_id: 'a1', name: '표' } }];
  const bad = applyDryRunPatch(base, [{ op: 0, set: { codes: [] } }]);
  assert.match(bad.errors[0].error, /set 은 ops\[0\] 를 통째로 바꾸는 op 객체다\(op 이름이 빠짐 — 받은 키 codes\)\. 키 일부만 바꾸려면 \{op:0, merge:\{…\}\}/);
  const ok = applyDryRunPatch(base, [{ op: 0, merge: { codes: [{ at: 's0/p1', kind: 'page_hiding', hide: ['page_number'] }] } }, { op: 1, merge: { look: { name: '다른 표' } } }]);
  assert.equal(ok.ops[0].name, '공고 머리'); assert.equal(ok.ops[0].codes.length, 1);
  assert.deepEqual(ok.ops[1].look, { name: '다른 표' }, 'merge 는 맨 윗 키 단위 — look 은 통째로 바뀐다(도구 설명과 같게)');
});

test('엔진: 원본 둘째 구역 범위를 new_section 으로 넣으면 그 구역의 여백·머리말 — 범위 없이 통째면 첫 구역(실험 r06)', () => {
  // 튜토리얼 연습 보고서(가상 문서 — 표지 구역 + 본문 구역)의 둘째 구역 여백만 바꾼 사본: 첫 구역과 갈라야 어느 구역에서 왔는지 보인다
  const src0 = loadDoc(fs.readFileSync(path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx')));
  const s1 = src0.sections[1];
  s1.load(s1.xml.replace(/<hp:margin [^>]*>/, '<hp:margin header="1417" footer="2834" gutter="0" left="5669" right="5669" top="5669" bottom="1417"/>'));
  const src = loadDoc(saveDoc(src0));
  const margin = (sec) => /<hp:margin [^>]*>/.exec(sec.xml)[0];
  assert.notEqual(margin(src.sections[0]), margin(src.sections[1]));
  const a = blank();
  a.insertParagraphAfter(0, 0, '본문');
  const ra = editPageLayout(a, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'a', from: 's1/p0', to: 's1/p3', new_section: true }], { agencySkill: true, documentOf: () => src });
  assert.equal(a.sections.length, 2);
  assert.equal(margin(a.sections[1]), margin(src.sections[1]), '새 구역 = 원본 둘째 구역의 여백');
  assert.equal(margin(a.sections[0]), margin(blank().sections[0]), '앞 구역은 그대로');
  assert.ok((a.sections[1].xml.match(/<hp:(header|footer) /g) || []).length >= 1, '머리말·꼬리말도 둘째 구역에서(첫 구역에는 없다)');
  assert.equal(ra.reports[0].section, 1, '영수증의 구역 = 새 구역');
  assert.equal(ra.reports[0].paper, true);
  const b = blank();
  b.insertParagraphAfter(0, 0, '본문');
  editPageLayout(b, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'a', from: 's0/p1', to: 's0/p2', new_section: true }], { agencySkill: true, documentOf: () => src });
  assert.equal(margin(b.sections[1]), margin(src.sections[0]), '첫 구역 범위는 예전처럼 첫 구역 여백');
});
