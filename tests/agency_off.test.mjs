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
  // 2026-12-04 일반 기능(기관 서식 스위치와 무관 — 켬·끔 공통)으로 다시 잼: 조판 부호 op code(§31 — op 목록 끝 CODE_BRIEF 한 줄·파서의 code 꼴),
  // 차례 수준(§32 — toc 줄의 collect_styles). 다시 잰 꺼짐 글에 기관 서식 낱말(skeleton·look:·skill_save·기관 서식·gradient·뼈대·agency/)이 하나도 없음을 확인했다
  "opsBrief.v3": "f32fc61e23cae559",
  "opsGuide.ops.v3": "1ffadadc5b9a888d",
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
  "parseOps.v3": "a99e866305f3b2cc",
  // 2026-12-04 일반 기능(스위치와 무관) 쪽 그림 보기: read 의 view 목록에 'preview'·설명 한 마디(server/mcp2.js) — 그 글에 기관 서식 낱말 없음(앞 값 38b85cb4586d29dc)
  // 2026-12-04 일반 기능 그림 목록 보기: view 목록에 'images'·설명 한 마디('images(그림 목록·모음 — id=HWPX 첨부, 다른 첨부와 같은 그림 대조)') — 기관 서식 낱말 없음(앞 값 857b043d2e2b737c)
  "tools.v3": "05bfed7ba3a7b939",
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
    // [hwpx-cowork] 2026-12-04 꼴·그림·그러데이션은 꺼진 서버의 안내·v3 입력·일반 표 저장에 나타나지 않는다.
    assert.equal(textOf(await call('read',{doc_id:d.id,view:'guide',id:'look'})),g0);
    const refused = JSON.parse(textOf(await call('edit',{doc_id:d.id,request_id:r.rid,expected_attempt:1,ops:[
      {op:'table',after:'s0/p0',rows:[['칸']],look:{kind:'grid',body:{cells:[{}]}},total_row:false},
      {op:'figure',after:'s0/p0',attachment_id:'a1',image:'로고'},
      {op:'table_edit',table:'s0/p1#t0',ops:[{op:'fill',gradient:{colors:['#000000','#FFFFFF']}}]},
      {op:'section',section:0,page_parts_from:{attachment_id:'a1',section:0}},
      {op:'insert',after:'s0/p0',paragraphs:[{text:'새 글',writing:{attachment_id:'a1',role:'본문'}}]},
      {op:'table',after:'s0/p0',rows:[['칸']],notes:'주: 내용',notes_writing:{attachment_id:'a1',role:'주석'}},
    ]})));
    assert.equal(refused.failed.length,6);
    const simple = await A(`${D}/proposals`,{method:'POST',body:{type:'table',afterRef:'s0/p0',table:{rows:[['보통 표']],look:{kind:'fixed',header_rows:0},pageBreakBefore:true}}});
    assert.equal(simple.table.headerRows,1);
    assert.equal(simple.table.look,undefined);
    assert.equal(simple.table.pageBreakBefore,undefined);
    // [hwpx-cowork] 2026-12-04 직접 제안에서도 스위치를 확인하고 사용할 수 없는 후속 편집을 성공으로 내놓지 않는다.
    for (const body of [{ type:'table', afterRef:'s0/p0',table:{rows:[['칸']],edits:[{op:'fill',color:'#FF0000'}]} },
      { type:'page_layout',pageLayout:{ops:[{op:'skeleton',after:'s0/p0',name:'상자',attachment_id:'a1',resource:'agency/skeletons/skeleton-1.hwpx'}]} },
      { type:'page_layout',pageLayout:{ops:[{op:'section',section:0,page_parts_from:{attachment_id:'a1',section:0}}]} }]) {
      const denied = await A.res(`${D}/proposals`, { method:'POST', body });
      assert.ok(denied.status >= 400 && denied.status < 500);
      assert.match(JSON.stringify(denied.data), /기관 서식 기능이 꺼져/);
    }
    assert.equal(g1, g0, "guide id='skill' 은 모르는 id 와 같다(기능 전)");
    const e = JSON.parse(textOf(await call('edit', { doc_id: d.id, request_id: r.rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: 'x', instructions: 'y' }] })));
    assert.match(e.failed.map((f) => f.error).join(), /모르는 op "skill_save"/);
  } finally { await client.close().catch(() => {}); await srv.stop(); }
});
