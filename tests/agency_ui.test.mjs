// 기관 서식 skill 화면 경로(2026-12-03 — server/routes/agency.js · server/chat.js skillWithArchive·noteAgencySample·agencySummary).
// 사용자 지시: 'skill 작성은 사용자에게 신뢰를 얻는 것도 중요하다' — 여러 예시로 배우기 · 저장된 템플릿을 사람이 열어 보기 · 실제로 만든 예시 확인 ·
// 예시 요청(1쪽·3쪽·5쪽) · 고쳐 배우기(/서식고치기). 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다 — 모의 AI 는 학습을 못 하므로 'AI 가 낼 op' 를 시험이 MCP v3 로 낸다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };

async function learn(srv, call, A, { prompts, extra } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-ui-'));
  const { bytes } = makeAgency('A');
  const f = path.join(tmp, 'agency-a.hwpx'); fs.writeFileSync(f, bytes);
  const d1 = await uploadDoc(srv.base, srv.tokens.a, f);
  const body = { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 서식', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] };
  let aid2 = null;
  if (extra) {
    // 두 번째 예시: 같은 기관의 다른 회차(제목만 다른 사본) — 학습할 문서 더하기(문서함에서)로 첨부한다
    const f2 = path.join(tmp, 'agency-a2.hwpx'); fs.writeFileSync(f2, bytes);
    const d0 = await uploadDoc(srv.base, srv.tokens.a, f2, '가상A 둘째 회차.hwpx');
    const att = await A(`/api/docs/${d1.id}/attachments/from-doc`, { method: 'POST', body: { doc: d0.id } });
    assert.match(att.name, /\.hwpx$/); aid2 = att.aid;
    body.attachments = [aid2];
  }
  const s1 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body });
  const rid = s1.thread.turns.at(-1).rid;
  await call('task', { doc_id: d1.id, request_id: rid });
  const ex = loadDoc(bytes); const [titleT] = ex.tables();
  // [hwpx-cowork] 2026-12-03 skill 재설계(사용자 지시 — 끼워 넣기 없이 꼴로): 제목 상자는 구성 요소 범위가 아니라 표 꼴(tables)
  const instructions = ['# 가상A 서식', '', '## 역할과 스타일', '- 1수준 □ = 가상A 1수준', '', '## 표와 상자', '- 문서 맨 앞에 「제목 상자」'].join('\n');
  const op = { op: 'skill_save', name: '가상A 서식', command: '가상a', description: '가상기관 A 보고서 서식', instructions, styles: [{ name: '가상A 1수준', from: 's0/p2' }], tables: [{ name: '제목 상자', from: titleT.key }],
    ...(prompts ? { prompts } : {}), ...(aid2 ? { examples: [aid2] } : {}) };
  const saved = json(await call('edit', { doc_id: d1.id, request_id: rid, expected_attempt: 1, ops: [op], done: 'skill 을 저장했습니다.' }));
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  return { d1, rid, saved, tmp };
}

test('켬: skill 확인·템플릿 열기·예시 만들기·문서함에서 예시 더하기·여러 예시·예시 요청·요청에 저장 표시', { timeout: 240000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const clients = [];
  try {
    const A = srv.api('a'); const B = srv.api('b');
    const client = new Client({ name: 'agency-ui', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });

    // 기본 제공: 배우기·고쳐 배우기
    const builtins = (await A('/api/chat/skills')).skills.filter((k) => k.scope === 'builtin').map((k) => k.id);
    assert.ok(builtins.includes('b:agency-learn') && builtins.includes('b:agency-relearn'), builtins.join(','));

    const prompts = [{ label: '1쪽 보도자료', text: '1쪽 분량 ○○ 행사 보도자료' }, { label: '3쪽', text: '3쪽 분량, 표 1개' }];
    const { d1, rid, tmp } = await learn(srv, call, A, { prompts, extra: true });
    // 그 요청에 '저장한 skill' 이 적힌다(대화 차례의 [확인·예시 만들기])
    const req = (await A(`/api/docs/${d1.id}/requests`)).find((r) => r.rid === rid);
    assert.equal(req?.agencySkill?.name, '가상A 서식', JSON.stringify(req?.agencySkill));

    const mine = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상A 서식');
    assert.deepEqual(mine.agency.prompts.map((p) => p.label), ['1쪽 보도자료', '3쪽']);
    assert.equal(mine.agency.examples, 2, '예시 둘(이 문서 + 문서함에서 더한 문서)');

    // 묶음: 예시 둘
    const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
    assert.ok(names.includes('가상a/agency/example.hwpx') && names.includes('가상a/agency/example-2.hwpx'), names.join(','));
    const md = await zip.file('가상a/SKILL.md').async('string');
    assert.match(md, /## 예시 요청/); assert.match(md, /1쪽 분량 ○○ 행사 보도자료/);

    // 확인 화면 자료
    const info = await A(`/api/chat/skills/${mine.id}/agency`);
    assert.equal(info.examples.length, 2);
    assert.ok(info.examples[0].paragraphs > 5 && info.examples[0].tables >= 1, JSON.stringify(info.examples));
    assert.deepEqual(info.styles.map((s) => s.name), ['가상A 1수준']);
    assert.ok(info.tables.some((t) => t.name === '제목 상자' && t.summary), JSON.stringify(info.tables));
    assert.equal(info.parts.length, 0, '구성 요소(끼워 넣기 범위)는 없다');
    assert.match(info.paper, /여백/);
    assert.equal(info.canEdit, true);

    // 템플릿 열기 → 내 개인 문서함에 새 문서(예시 사본 그대로)
    const tpl = await A(`/api/chat/skills/${mine.id}/template`, { method: 'POST', body: { example: 2 } });
    assert.match(tpl.doc.title, /^\[템플릿\] 가상A 서식 예시 2$/);
    const tdoc = await A(`/api/docs/${tpl.doc.id}`);
    assert.equal(tdoc.space || tdoc.info?.space, 'private');
    // 남은 내 skill 이 아니어도(공용·남의 것) 보이면 템플릿을 열 수 있지만, 볼 수 없는 skill 은 404
    await assert.rejects(B(`/api/chat/skills/${mine.id}/agency`), /404|skill/);

    // 예시 만들기 → 빈 새 문서 + 그 문서 대화에 이 skill 로 요청 + 만든 예시 기록
    const smp = await A(`/api/chat/skills/${mine.id}/sample`, { method: 'POST', body: { prompt: prompts[1].text, label: prompts[1].label } });
    assert.match(smp.doc.title, /^\[예시\] 가상A 서식 — 3쪽$/);
    assert.ok(smp.request?.rid, JSON.stringify(smp));
    const thread = await A(`/api/docs/${smp.doc.id}/chat/threads/main`);
    const turn = thread.turns.at(-1);
    assert.equal(turn.text, prompts[1].text); assert.deepEqual(turn.skills.map((k) => k.id), [mine.id]);
    const info2 = await A(`/api/chat/skills/${mine.id}/agency`);
    assert.deepEqual(info2.samples.map((x) => x.doc), [smp.doc.id]);

    // 문서함에서 더하기: 읽을 수 없는 문서는 404, 같은 문서는 400
    const bDoc = await uploadDoc(srv.base, srv.tokens.b, path.join(tmp, 'agency-a.hwpx'), 'b의 문서.hwpx');
    await B(`/api/docs/${bDoc.id}/location`, { method: 'PATCH', body: { space: 'private', owner: '김검토' } });
    await assert.rejects(A(`/api/docs/${d1.id}/attachments/from-doc`, { method: 'POST', body: { doc: bDoc.id } }), /404|읽을 권한/);
    await assert.rejects(A(`/api/docs/${d1.id}/attachments/from-doc`, { method: 'POST', body: { doc: d1.id } }), /이미 예시|400/);

    // 고쳐 배우기: prompts 만 바꾸면 예시는 그대로 두고 새 판
    const s2 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '「가상A 서식」 skill 에서 고칠 점: 5쪽 예시 요청도', mode: 'edit', route: 'queue', skills: ['b:agency-relearn'] } });
    const rid2 = s2.thread.turns.at(-1).rid;
    const task2 = JSON.stringify(json(await call('task', { doc_id: d1.id, request_id: rid2 })));
    assert.match(task2, /skill_update/, '고쳐 배우기 지침이 요청에 실린다');
    const upd = json(await call('edit', { doc_id: d1.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'skill_update', skill: '가상A 서식', prompts: [...prompts, { label: '5쪽', text: '5쪽, 붙임까지' }] }], done: '예시 요청을 더했습니다.' }));
    assert.ok(!upd.failed?.length, JSON.stringify(upd));
    const mine2 = (await A('/api/chat/skills')).skills.find((k) => k.id === mine.id);
    assert.equal(mine2.version, 2); assert.deepEqual(mine2.agency.prompts.map((p) => p.label), ['1쪽 보도자료', '3쪽', '5쪽']);
    assert.equal(mine2.agency.examples, 2, '예시는 앞 판 그대로');
    const info3 = await A(`/api/chat/skills/${mine.id}/agency`);
    assert.deepEqual(info3.samples.map((x) => x.doc), [smp.doc.id], '만든 예시 기록은 판을 넘어 이어진다');
    fs.rmSync(tmp, { recursive: true, force: true });
  } finally {
    for (const c of clients) { try { await c.close(); } catch { /* 닫힘 */ } }
    await srv.stop();
  }
});

test('끔: 기관 서식 경로·요약이 없다(기능 전과 같음)', { timeout: 120000 }, async () => {
  setAgencySkill(false);
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    const list = (await A('/api/chat/skills')).skills;
    assert.ok(!list.some((k) => k.agency || String(k.id).startsWith('b:agency')), '기관 서식 skill·요약 없음');
    // 경로 자체가 없어야 한다(있으면 서버 JSON 의 NO_SKILL 404 — express 기본 404 는 그 글이 없다)
    await assert.rejects(A('/api/chat/skills/b:agency-learn/agency'), (e) => /404|Not Found/.test(String(e?.message)) && !/NO_SKILL/.test(String(e?.message)));
    await assert.rejects(A('/api/chat/skills/b:agency-learn/template', { method: 'POST', body: {} }), (e) => /404|Not Found/.test(String(e?.message)) && !/NO_SKILL/.test(String(e?.message)));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-ui-off-'));
    const f = path.join(tmp, 'a.hwpx'); fs.writeFileSync(f, makeAgency('A').bytes);
    const d = await uploadDoc(srv.base, srv.tokens.a, f);
    await assert.rejects(A(`/api/docs/${d.id}/attachments/from-doc`, { method: 'POST', body: { doc: d.id } }), /404|Not Found/);
    fs.rmSync(tmp, { recursive: true, force: true });
  } finally { await srv.stop(); setAgencySkill(true); }
});
