// 기관 서식 skill 화면 확인용 씨앗(2026-12-03): 임시 서버에 가상기관 A 예시 두 개 → 대화 /서식학습 → (AI 대신) MCP v3 skill_save(예시 요청·여러 예시) 까지.
//   node tests/helpers/agency-ui-seed.mjs <base> <token>  → JSON { doc, second, skill, rid }
// 임시 서버(빈 포트·임시 data)에만 쓴다. 실제 AI 를 부르지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { makeAgency, loadDoc } from './agency-fixtures.mjs';
import { uploadDoc } from './server.mjs';

const [base, token] = process.argv.slice(2);
if (!base || !token) { console.error('사용: node tests/helpers/agency-ui-seed.mjs <base> <token>'); process.exit(2); }
const api = async (p, { method = 'GET', body } = {}) => {
  const r = await fetch(base + p, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${t.slice(0, 300)}`);
  try { return JSON.parse(t); } catch { return t; }
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-seed-'));
try {
  const { bytes } = makeAgency('A');
  const f = path.join(tmp, 'a.hwpx'); fs.writeFileSync(f, bytes);
  const doc = await uploadDoc(base, token, f, '가상기관 A 주간 업무 보고(예시).hwpx');
  const second = await uploadDoc(base, token, f, '가상기관 A 주간 업무 보고 2회차.hwpx');
  await uploadDoc(base, token, f, '가상기관 A 주간 업무 보고 3회차.hwpx');
  const att = await api(`/api/docs/${doc.id}/attachments/from-doc`, { method: 'POST', body: { doc: second.id } });
  const s1 = await api(`/api/docs/${doc.id}/chat/send`, { method: 'POST', body: { text: '이 문서와 첨부한 2회차를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 주간 보고', mode: 'edit', route: 'queue', skills: ['b:agency-learn'], attachments: [att.aid], thread: 'main' } });
  const rid = s1.thread.turns.at(-1).rid;
  const client = new Client({ name: 'agency-ui-seed', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); const t = (r.content || []).map((c) => c.text || '').join('\n'); if (r.isError) throw new Error(t); return t; };
  await call('task', { doc_id: doc.id, request_id: rid });
  const ex = loadDoc(bytes); const [titleT, dataT] = ex.tables();
  const range = (t) => /^s\d+\/p\d+/.exec(t.ref)[0];
  const instructions = ['# 가상A 주간 보고', '', '## 역할과 스타일', '- 1수준 □ = 가상A 1수준 · 2수준 ○ = 가상A 2수준 · 3수준 - = 가상A 3수준 · 참고 ※ = 가상A 참고', '',
    '## 표와 상자', '- 문서 맨 앞 「제목 상자」(로고 포함), 수치는 「자료 표」', '',
    '## 반드시 쓰는 문구', '- 붙임이 있으면 「※ 세부 자료는 붙임 참조」'].join('\n');
  const out = await call('edit', { doc_id: doc.id, request_id: rid, expected_attempt: 1, done: '예시 두 개에서 서식을 배워 skill 「가상A 주간 보고」로 저장했습니다.', ops: [{
    op: 'skill_save', name: '가상A 주간 보고', command: '가상a주간', description: '가상기관 A 주간 업무 보고 서식(예시 2개)', instructions,
    styles: [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }, { name: '가상A 3수준', from: 's0/p4' }, { name: '가상A 참고', from: 's0/p5' }],
    // 2026-12-03 재설계: 구성 요소(끼워 넣기 범위) 대신 표 꼴·그림
    tables: [{ name: '제목 상자', from: titleT.key, kind: 'fixed' }, { name: '자료 표', from: dataT.key }], images: [{ name: '로고', from: range(titleT) }],
    // [hwpx-cowork] 2026-12-04 XML 뼈대 — 확인 화면의 '뼈대' 절(긴 '언제 쓰는지' 글도 칸 안에서 줄바꿈되는지)
    skeletons: [{ name: '머리 상자', from: range(titleT), use: '문서 맨 앞 — 기관 로고와 보고서 제목. 제목 칸의 글만 이번 회차 제목으로 바꾸고 로고·선·배경은 그대로 둔다(한 문서에 한 번)' }],
    ...(process.env.SEED_BASIC ? {} : { examples: [att.aid], mask: ['홍길동'], prompts: [{ label: '1쪽 주간 보고', text: '1쪽 분량으로 이번 주 ○○ 사업 추진 상황 주간 보고를 써 줘' }, { label: '3쪽 · 표 포함', text: '3쪽 분량, 1수준 절 3개와 자료 표 1개로 ○○ 사업 주간 보고를 써 줘' }, { label: '5쪽 · 붙임까지', text: '5쪽 분량, 자료 표 2개와 붙임까지 넣어 ○○ 사업 주간 보고를 써 줘' }] }),
  }] });
  await client.close();
  const skill = (await api('/api/chat/skills')).skills.find((k) => k.name === '가상A 주간 보고');
  console.log(JSON.stringify({ doc: doc.id, second: second.id, skill: skill?.id, rid, receipt: JSON.parse(out).completed }));
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
