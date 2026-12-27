// [hwpx-cowork] 2026-12-21 기관 서식·MCP v3 검토(artifacts/agency-mcp-review-20261221-123308/REVIEW.md) 뒤 고침 — 사용자 지시 '그 방향으로 전부 고치고 한번에 시험하고 반영':
//   ① 차례 학습이 표 칸 안 손 차례·장 제목도 본다(engine/agency/toc-learn.js streamOf — '제목 | 쪽' 표 포함), 표 안 일반 목록은 차례로 읽지 않고, 못 맞추면 영수증 알림
//   ② 판 올림 = 서버가 정한 판 올림 보기를 그대로 고른 답만(server/agency-skill.js skillUpgradeChoices — '따로 만듦'·직접 입력은 아니다)
//   ③ 같은 호출 skill_assign + attachment_id 를 생략한 뼈대: dry_run 은 그 지정이 적용된 것으로 보고 미리 보고(2026-12-25(9) — 그 전에는 미리 해 보지 않고 거절), 지정 해제면 지정을 바꾸기 전에 막는다(server/mcp2/service.js)
//   ④ 요청에 고른 skill 은 id 로 안내·지정(같은 문서에서 같은 이름으로 다시 배운 「이름 (2)」 가 지정되던 것)
//   ⑤ page_break_before 세 값(true = 새 쪽 · false = 첫 문단 쪽 나눔 끔 · 안 줌 = 원본/서버 판정)이 skeleton·insert_document 에 같다
// 가상 자료만 · 빈 포트 임시 서버 · 모의 AI
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { learnTocPlan } from '../engine/agency/toc-learn.js';

const blank = () => loadDoc(fs.readFileSync('server/templates/blank.hwpx'));
const last = (d) => d.sections[0].bodyParas.length - 1;
const lines = (d, v) => { d.insertFinalParagraphsAfter(0, last(d), v); if (d.changes().length) d.acceptAll(); };
const cellRows = (d, v) => { d.insertTableAfter(0, last(d), { rows: v.map((t) => (Array.isArray(t) ? t : [t])), headerRows: 0 }); if (d.changes().length) d.acceptAll(); };
const TITLES = ['1. 서론', '1.1 배경', '2. 결론'];
const ENTRIES = ['1. 서론 ---------- 1', '  1.1 배경 ---------- 2', '2. 결론 ---------- 3'];
const tocExample = (mode) => {
  const ex = blank(); lines(ex, ['목 차']);
  if (mode === 'table-toc') cellRows(ex, ENTRIES);
  else if (mode === 'two-col') cellRows(ex, [['1. 서론', '1'], ['  1.1 배경', '2'], ['2. 결론', '3']]);
  else if (mode === 'list-table') cellRows(ex, ['가. 사과', '나. 배', '다. 감']);
  else if (mode === 'other-text') lines(ex, ['가. 개요 ---------- 1', '나. 범위 ---------- 2', '다. 일정 ---------- 3']);
  else lines(ex, ENTRIES);
  lines(ex, ['']);
  (mode === 'table-headings' ? cellRows : lines)(ex, TITLES);
  return loadDoc(saveDoc(ex));
};

test('① 차례 학습 — 표 칸 안 손 차례·제목·「제목 | 쪽」 표, 일반 목록 표는 아님, 못 맞추면 까닭', () => {
  for (const mode of ['body', 'table-toc', 'table-headings', 'two-col']) {
    const plan = learnTocPlan(tocExample(mode), []);
    assert.ok(plan && !plan.miss, mode);
    assert.equal(plan.matched, 3, mode);
    assert.deepEqual(plan.rows.map((r) => [r.text, r.level]), [['1. 서론', 1], ['1.1 배경', 2], ['2. 결론', 1]], mode);
  }
  assert.equal(learnTocPlan(tocExample('list-table'), []), null, '표 안 일반 목록은 차례가 아니다');
  const miss = learnTocPlan(tocExample('other-text'), []);
  assert.match(miss?.miss || '', /차례로 보이는 줄 3개.*글이 같은 항목이 0개라 차례는 배우지 않았다/);
});

test('②~⑤ MCP — 판 올림 보기·지정과 미리보기·고른 skill id·page_break_before', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a', { tools: 'core' });
  t.after(async () => { await m.close(); await srv.stop(); });
  const api = srv.api('a');
  const upload = async (bytes, name) => (await uploadDoc(srv.base, srv.tokens.a, bytes, name + '.hwpx')).id;
  const P = (id) => '/api/docs/' + id;
  const post = (url, body) => api(url, { method: 'POST', body });
  const start = async (id, text, skills) => { const turn = await post(P(id) + '/chat/send', { text, mode: 'edit', route: 'queue', skills }); const rid = turn.thread.turns.at(-1).rid; const brief = await m.task(id, rid); return { rid, brief }; };
  const list = async () => (await api('/api/chat/skills')).skills.filter((k) => k.scope === 'personal');
  const errs = (r) => JSON.stringify(r.failed || []);
  const makeSkill = async (id, name, from = 's0/p1') => {
    const { rid } = await start(id, '/서식학습 이 문서를 새 서식으로 저장', ['b:agency-learn']);
    const r = await m.edit(id, [{ op: 'skill_save', name, instructions: '## 기준\n- 개조식으로 구성', styles: [{ name: name + ' 소제목', from: 's0/p2' }, { name: name + ' 글', from: 's0/p3' }], skeletons: [{ name: '제목 상자', from, use: '문서 첫머리' }] }], { rid, attempt: 1, done: '학습 완료' });
    assert.ok(r.skills?.[0]?.skill, JSON.stringify(r).slice(0, 600));
    return (await list()).find((k) => k.id === r.skills[0].skill.id);
  };
  const source = await upload(makeAgency('A').bytes, '예시');
  const a = await makeSkill(source, '가상기관 알파');
  const b = await makeSkill(source, '가상기관 베타', 's0/p13');

  await t.test('② 판 올림 보기', async () => {
    const { rid } = await start(source, '/서식학습 「가상기관 알파」와 같은 양식으로 학습해 줘', ['b:agency-learn']);
    const op = { op: 'skill_update', skill: a.id, append: { section: '시험 문구', lines: ['가상 시험 문구'] } };
    const before = await m.edit(source, [op], { rid, attempt: 1 });
    assert.match(errs(before), /기존 서식 「가상기관 알파」의 새 판으로 올림/);
    // 예전 꼴 보기(서버가 정한 글이 아님)로 물어 '판 올림'처럼 답해도 판 올림이 아니다
    await m.call('ask', { doc_id: source, request_id: rid, expected_attempt: 1, question: '「가상기관 알파」를 새 판으로 올릴까요?', options: ['새 판으로 올림', '새 skill 로 따로 만듦'] });
    const w = await api(P(source) + '/requests/' + rid);
    await post(P(source) + '/requests/' + rid + '/answer', { questionId: w.clarifications[0].id, choice: '새 판으로 올림' });
    await m.task(source, rid);
    const after = await m.edit(source, [op], { rid, attempt: 2 });
    assert.match(errs(after), /먼저 ask 로/);
    assert.equal((await list()).find((k) => k.id === a.id).version, 1, '판 그대로');
  });

  const selected = async (id) => (await api(P(id) + '/agency-skill')).skill?.name ?? null;
  const skeleton = { op: 'skeleton', after: 's0/p0', name: '제목 상자' };
  await t.test('③ 같은 호출 지정 바꾸기 + 첨부를 생략한 뼈대', async () => {
    let switched = null; const seen = async (id, r) => { const x = await m.read(id, { view: 'text', dry_run_id: r.dry_run_id }); return String(x?.text ?? x).split('\n').filter((l) => /^\[s\d/.test(l) || /▦|▣/.test(l)).join('\n'); };
    for (const scenario of ['keep', 'switch', 'remove', 'remove-save']) {
      const id = await upload(fs.readFileSync('server/templates/blank.hwpx'), '서식_' + scenario);
      const init = await m.edit(id, [{ op: 'skill_assign', skill: a.id }]);
      assert.equal(init.skills?.[0]?.assigned?.id, a.id);
      const ops = scenario === 'keep' ? [skeleton] : [{ op: 'skill_assign', skill: scenario === 'switch' ? b.id : null }, skeleton];
      const r = await m.edit(id, ops, { dryRun: scenario !== 'remove-save' });
      if (scenario === 'keep') assert.equal(errs(r), '[]');
      if (scenario === 'switch') { assert.equal(errs(r), '[]'); assert.match(JSON.stringify(r.notes || []), /skill_assign 의 「가상기관 베타」 을 지정한 것으로 보고 미리 봤다/); switched = await seen(id, r); }
      if (scenario.startsWith('remove')) assert.match(errs(r), /지정을 풀어 attachment_id 를 생략한 이 op 의 출처가 없어진다/);
      assert.equal(await selected(id), '가상기관 알파', scenario + ': 지정 그대로');
    }
    // 지정을 먼저 따로 바꾸면 dry_run 이 새 지정으로 미리 본다
    const id = await upload(fs.readFileSync('server/templates/blank.hwpx'), '서식_따로');
    await m.edit(id, [{ op: 'skill_assign', skill: a.id }]);
    await m.edit(id, [{ op: 'skill_assign', skill: b.id }]);
    const dry = await m.edit(id, [skeleton], { dryRun: true });
    assert.equal(errs(dry), '[]'); assert.ok(dry.dry_run_id);
    assert.ok(switched && switched === await seen(id, dry), '한 호출로 미리 본 글 = 지정을 먼저 바꾼 뒤 미리 본 글(새 서식의 뼈대)');
  });

  await t.test('④ 요청에 고른 skill 은 id 로', async () => {
    const copy = await makeSkill(source, a.name);
    assert.equal(copy.name, '가상기관 알파 (2)');
    const { rid, brief } = await start(source, '「가상기관 알파」를 지정해 줘', [a.id]);
    assert.ok(JSON.stringify(brief).includes(`{op:'skill_assign', skill:'${a.id}'}`), '안내는 고른 skill 의 id');
    const byName = await m.edit(source, [{ op: 'skill_assign', skill: a.name }], { rid, attempt: 1 });
    assert.equal(byName.skills?.[0]?.assigned?.id, a.id, '고른 원본이 지정된다(같은 문서에서 다시 배운 복사본이 아니다)');
    const byId = await m.edit(source, [{ op: 'skill_assign', skill: copy.id }], { rid, attempt: 1 });
    assert.equal(byId.skills?.[0]?.assigned?.id, copy.id, 'id 를 주면 그 skill');
  });

  await t.test('⑤ page_break_before 세 값', async () => {
    const ex = blank(); lines(ex, ['예시 본문']); cellRows(ex, ['붙임 개요 표']);
    const sec = ex.sections[0]; const p = sec.bodyParas.at(-1); const i = sec.xml.indexOf('>', p.start);
    sec.load(sec.xml.slice(0, p.start) + sec.xml.slice(p.start, i).replace(/pageBreak="0"/, 'pageBreak="1"') + sec.xml.slice(i));
    const ref = 's0/p' + last(ex);
    const src = await upload(saveDoc(ex), '새 쪽 시작 표');
    const learned = await m.edit(src, [{ op: 'skill_save', name: '붙임 서식', instructions: '## 형식\n- 개조식으로 작성', skeletons: [{ name: '붙임', from: ref, use: '붙임 개요' }] }]);
    const sid = learned.skills[0].skill.id;
    for (const [type, value, want] of [['skeleton', false, false], ['skeleton', true, true], ['insert_document', true, true], ['insert_document', false, false], ['insert_document', undefined, true]]) {
      const target = blank(); lines(target, ['대상 문서에 있는 짧은 본문']);
      const id = await upload(saveDoc(target), `붙임 ${type} ${value}`);
      const assigned = await m.edit(id, [{ op: 'skill_assign', skill: sid }]);
      const aid = assigned.skills[0].attachment_id;
      const op = { op: type, after: 's0/p1', ...(type === 'skeleton' ? { name: '붙임' } : { attachment_id: aid, resource: 'agency/example.hwpx', from: ref, to: ref }), ...(value === undefined ? {} : { page_break_before: value }) };
      const r = await m.edit(id, [op]);
      assert.equal(errs(r), '[]', `${type} ${value}`);
      if (type === 'insert_document' && value === false) assert.match(JSON.stringify(r), /넣은 첫 문단의 쪽 나눔을 껐다/);
      for (const pr of (await api(P(id) + '/proposals')).filter((v) => v.status === 'pending')) await post(P(id) + '/proposals/' + pr.pid + '/apply', {});
      const doc = loadDoc(Buffer.from((await api.res(P(id) + '/file?kind=working')).data));
      const s = doc.sections[0]; const host = s.bodyParas.find((q) => s.xml.slice(q.start, q.end).includes('붙임 개요 표'));
      assert.ok(host, `${type} ${value}: 넣은 표`);
      assert.equal(/pageBreak="1"/.test(s.xml.slice(host.start, s.xml.indexOf('>', host.start))), want, `${type} ${value}: 쪽 나눔 ${want}`);
    }
  });
});
