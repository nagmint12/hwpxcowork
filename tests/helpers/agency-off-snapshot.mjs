/**
 * 기관 서식 skill 꺼짐(기본) 동등성 — 모델에게 보이는 글과 새 꼴의 거절 글을 한 덩어리로 모아 지문을 낸다.
 * 같은 함수를 기능 전 나무(기준 043dbbf — git archive 사본)와 지금 나무(스위치 꺼짐)에 돌려 견준다(tests/agency_off.test.mjs).
 * 2026-12-03: MCP 는 v3 하나다 — v3 글만 모은다(예전 연결 v2 의 글은 지웠다). 기능 전 나무(예전 연결이 있던 판)에도 돌 수 있게
 * 함수 이름은 둘 다 받는다(registerTaskTools | registerV2Tools, taskInstructions | v2Instructions — 둘째 인자 surface 'v3').
 *
 * 사용(기준 지문 다시 재기): node tests/helpers/agency-off-snapshot.mjs <기능 전 나무 폴더>
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);

// 새 꼴 — 꺼지면 기능 전처럼 거절돼야 한다(오류 글까지 같게)
const NEW_SHAPES = [
  { op: 'skill_save', name: 'x', instructions: 'y' },
  { op: 'skill_update', skill: 'x', append: { section: 'a', lines: ['b'] } },
  { op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx' } },
  { op: 'styles', import: 'standard', apply_now: true },
  { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p1' },
  { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', fill: [{ find: 'a', with: 'b' }] },
  { op: 'table', after: 's0/p0', rows: [['a']], like: { attachment_id: 'a1', table: 's0/p13' } },
  { op: 'table_like', after: 's0/p0', like: { attachment_id: 'a1', table: 's0/p13' }, rows: [['a']] },
];

export async function offSnapshot(root) {
  const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href);
  const ops = await imp('server/mcp2/ops.js');
  const mcp2 = await imp('server/mcp2.js');
  const { z } = await import('zod');
  const parts = {};
  const s = 'v3';
  parts[`opsBrief.${s}`] = ops.opsBrief(s);
  for (const t of ['ops', 'table_edit', 'chart', 'page', 'styles', 'document']) parts[`opsGuide.${t}.${s}`] = ops.opsGuide(t, s);
  for (const n of ['insert_document', 'table', 'styles', 'skill_save', 'table_like']) parts[`opGuide.${n}.${s}`] = ops.opGuide(n, s);
  parts[`parseOps.${s}`] = JSON.stringify(NEW_SHAPES.map((o) => ops.parseOps([o], { surface: s }).errors.map((e) => e.error)));
  // 도구 설명(edit·read·task·finish)과 입력 꼴 — 작업 도구 등록 함수에 가짜 register 를 넣어 모은다(서비스는 부르지 않는다)
  const tools = [];
  (mcp2.registerTaskTools || mcp2.registerV2Tools)({ register: (name, def) => tools.push({ name, description: def.description, input: JSON.stringify(z.toJSONSchema(z.object(def.inputSchema || {}))) }),
    service: null, user: { name: 'x' }, wrap: (f) => f, text: (t) => t, actor: () => null, agent: 'codex', sessionId: () => 's', surface: s });
  parts[`tools.${s}`] = JSON.stringify(tools);
  parts.instructions = JSON.stringify(mcp2.taskInstructions ? mcp2.taskInstructions('x') : mcp2.v2Instructions('x', { surface: s }));
  const cs = await imp('server/chat-skills.js');
  parts.builtins = JSON.stringify((cs.builtinSkills ? cs.builtinSkills() : cs.BUILTIN_SKILLS).map((k) => [k.id, k.command, k.name]));
  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, sha(v)]));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await offSnapshot(path.resolve(process.argv[2] || '.')), null, 1));
}
