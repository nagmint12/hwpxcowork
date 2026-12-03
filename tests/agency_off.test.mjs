// 기관 서식 skill(v3 실험)이 꺼졌을 때(config.experiments.agencySkill 없음 — 기본) 운영 동작이 기능 전(기준 043dbbf)과 같은지.
// ① 모델에게 보이는 글(op 꼴 목록·guide·도구 설명·지침)과 새 꼴의 거절 글 = 기준 나무에서 잰 지문(tests/helpers/agency-off-snapshot.mjs)
// ② 임시 서버(설정 없음): /api/config 에 agencySkill 없음, guide id='skill' 없음, /서식학습 없음, skill_save 는 모르는 op, A2(늘 쓰는 skill 을 AI 작업 탭 요청에도) 꺼짐
// 켬은 tests/agency_core.test.mjs. 기준 지문 다시 재기: git archive 043dbbf server engine web package.json → 폴더(+ node_modules 연결) → node tests/helpers/agency-off-snapshot.mjs <폴더>
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { offSnapshot } from './helpers/agency-off-snapshot.mjs';
import { setAgencySkill, agencySkillOn } from '../server/agency-flag.js';

// 기준 043dbbf(기능 전) 나무에서 잰 지문 — 2026-12-03. MCP 를 v3 하나로 하며(같은 날) 예전 연결 v2 의 지문은 뺐다 — v3 지문은 그대로(예전 연결을 지운 뒤에도 같다)
const BASE = {
  "opsBrief.v3": "cc775dbc3aefc4b3",
  "opsGuide.ops.v3": "4f616bf6068a1845",
  "opsGuide.table_edit.v3": "4d2669b8f10c5302",
  "opsGuide.chart.v3": "fc4fae0d757e3177",
  "opsGuide.page.v3": "d85b93d72ce1bfba",
  "opsGuide.styles.v3": "fc5a5eaa8fad6fc2",
  "opsGuide.document.v3": "77be3e8eb62588c9",
  "opGuide.insert_document.v3": "e9f2a3de1d702ab8",
  "opGuide.table.v3": "fce861b122c572ba",
  "opGuide.styles.v3": "93e5f4229fbdcfe4",
  "opGuide.skill_save.v3": "74234e98afe7498f",
  "opGuide.table_like.v3": "74234e98afe7498f",
  "parseOps.v3": "55bcc4fdbb4e4dec",
  "tools.v3": "51a4a2741e458516",
  // 2026-12-03 MCP v3 하나: 서버 안내는 v3 글만(예전 꼴은 v2·v3 두 글을 함께 잼) — 기능 전·예전 연결을 지우기 전 나무(14:55 운영 사본)에서 잰 값
  "instructions": "018e7ea820fbf763",
  "builtins": "b0b8bcb0accd7ce5",
};

test('꺼짐(기본): 모델에게 보이는 글·새 꼴 거절 글이 기능 전(043dbbf)과 같다 · 켜면 달라진다', async () => {
  assert.equal(agencySkillOn(), false, '기본은 꺼짐');
  const now = await offSnapshot(root);
  assert.deepEqual(Object.keys(now).filter((k) => now[k] !== BASE[k]), [], '기능 전과 달라진 글');
  setAgencySkill(true);
  try {
    const on = await offSnapshot(root);
    for (const k of ['opsBrief.v3', 'opsGuide.ops.v3', 'opsGuide.document.v3', 'parseOps.v3', 'tools.v3', 'builtins']) assert.notEqual(on[k], BASE[k], `켜면 달라져야: ${k}`);
  } finally { setAgencySkill(false); }
});

test('꺼짐(기본) 임시 서버: features 없음 · guide skill 없음 · /서식학습 없음 · skill_save 모르는 op · A2 꺼짐', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const client = new Client({ name: 'agency-off', version: '1' });
  const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  try {
    assert.equal(srv.config.features.agencySkill, undefined);
    const A = srv.api('a');
    const d = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '꺼짐.hwpx');
    const D = `/api/docs/${d.id}`;
    const skills = await A('/api/chat/skills');
    assert.ok(!(skills.skills || skills).some((k) => k.id === 'b:agency-learn' || k.command === '서식학습'), '기본 제공 /서식학습 없음');
    // A2: 문서 대화에 늘 쓰는 skill 을 걸어도 AI 작업 탭 요청(대화 차례 아님)에는 싣지 않는다(기능 전)
    await A(`${D}/chat/threads/main`, { method: 'PATCH', body: { settings: { skills: ['b:translate'] } } });
    const r = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '첫 문단을 다듬어 줘', target: { scope: 'document' }, route: 'queue' } })).request;
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const task = textOf(await call('task', { doc_id: d.id, request_id: r.rid }));
    assert.doesNotMatch(task, /\[skill:|agency_skill/, 'A2 꺼짐 · brief 에 agency_skill 없음');
    const g1 = textOf(await call('read', { doc_id: d.id, view: 'guide', id: 'skill' }));
    const g0 = textOf(await call('read', { doc_id: d.id, view: 'guide', id: 'zz-none' }));
    assert.equal(g1, g0, "guide id='skill' 은 모르는 id 와 같다(기능 전)");
    const e = JSON.parse(textOf(await call('edit', { doc_id: d.id, request_id: r.rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: 'x', instructions: 'y' }] })));
    assert.match(e.failed.map((f) => f.error).join(), /모르는 op "skill_save"/);
  } finally { await client.close().catch(() => {}); await srv.stop(); }
});
