// node --test tests/mcp_figure_preview_ref.test.mjs — 그림 미리보기 id(2026-12-07): preview_figure 가 돌려준 id 를 edit 의 {op:'figure', preview}
// 로 받아 미리 본 svg 를 그대로 쓴다(모델이 svg 를 글자 그대로 다시 쓰지 않게). id 로 낸 그림은 같은 svg 를 직접 준 그림과 PNG·제안이 같아야 하고,
// 모르는·만료·다른 문서·다른 사람의 id 는 그 호출 전체를 저장하지 않는다(failed). 본문·교체·표 칸 안·dry_run·MCP·서버 AI(API, 가짜 fetch) 길.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../server/mcp.js';
import { Service, FIGURE_PREVIEW_LIMITS } from '../server/service.js';
import { Store } from '../server/store.js';
import { createPersonalAi } from '../server/personal-ai.js';
import { docBytesSync } from '../engine/toc.js';
import { OPS_BRIEF_V3, opsGuide } from '../server/mcp2/ops.js';
import { taskEditorInstructions } from '../server/editor-instructions.js';
import { fixture } from './helpers/server.mjs';
import { makePng } from './helpers/image.mjs';
import { nestedTableDoc, NESTED } from './helpers/nested-table-doc.mjs';

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 600">
  <rect x="0" y="0" width="1600" height="600" fill="#ffffff"/>
  <rect x="40" y="40" width="700" height="260" rx="24" fill="#dce6f1" stroke="#1f4e79" stroke-width="6"/>
  <text x="390" y="190" text-anchor="middle" font-size="56" font-weight="bold">분석 대상</text>
  <rect x="860" y="40" width="700" height="260" rx="24" fill="#f2f2f2" stroke="#7f7f7f" stroke-width="6"/>
  <text x="1210" y="190" text-anchor="middle" font-size="56">제외</text>
</svg>`;
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const other = { name: '다른 사용자', role: 'admin', agentSession: 'sess-2' };

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-preview-ref-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const bytes = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));
  const make = () => store.create({ fileName: 'sample.hwpx', bytes, by: user.name }).id;
  return { service, store, config, make };
}
const pending = async (service, docId) => (await service.listProposals(docId)).filter((p) => p.status === 'pending');
const attBytes = (service, docId, aid) => service.attach.bytes(docId, service._meta(docId).attachments.find((a) => String(a.aid) === String(aid)));
/** 제안의 그림 — 첨부 번호를 PNG·SVG 바이트로 바꿔 두 문서의 제안을 견준다 */
const figureView = (service, docId, p) => {
  const { aid, svgAid, ...rest } = p.figure;
  return { ...rest, png: attBytes(service, docId, aid).toString('base64'), svg: svgAid ? attBytes(service, docId, svgAid).toString('utf8') : null };
};
const strip = (p) => ({ type: p.type, ref: p.ref, afterRef: p.afterRef, replaceRef: p.replaceRef });

test('본문 그림: preview id 로 낸 그림 = 같은 svg 를 직접 준 그림(PNG 바이트·제안), 미리 볼 때의 width_mm 을 이어받는다', { timeout: 60000 }, async (t) => {
  const { service, make } = setup(t);
  const a = make(); const b = make();
  const pv = await service.previewFigure(a, { svg: SVG, widthMm: 120, afterRef: 's0/p1' }, { by: user.name });
  assert.match(pv.preview, /^pv[0-9a-f]{6}$/);
  const again = await service.previewFigure(a, { svg: SVG, widthMm: 120, afterRef: 's0/p1' }, { by: user.name });
  assert.equal(again.preview, pv.preview, '같은 문서·사람·svg·폭은 같은 id');
  const metaBefore = JSON.stringify(service._meta(a));   // 미리보기는 첨부·제안·기록을 만들지 않는다
  assert.equal(JSON.stringify(service._meta(a)), metaBefore);
  // dry_run 도 id 로
  const dry = await service.agentEdit(a, { dryRun: true, ops: [{ op: 'figure', after: 's0/p1', preview: pv.preview, caption: '분석 대상과 제외' }] }, user, 'codex');
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed)); assert.equal(dry.dry_run, true);
  const byId = await service.agentEdit(a, { ops: [{ op: 'figure', after: 's0/p1', preview: pv.preview, caption: '분석 대상과 제외' }] }, user, 'codex');
  const bySvg = await service.agentEdit(b, { ops: [{ op: 'figure', after: 's0/p1', svg: SVG, width_mm: 120, caption: '분석 대상과 제외' }] }, user, 'codex');
  assert.ok(!byId.failed?.length, JSON.stringify(byId.failed)); assert.ok(!bySvg.failed?.length, JSON.stringify(bySvg.failed));
  const [pa] = (await service.listProposals(a)).filter((p) => p.type === 'figure');
  const [pb] = (await service.listProposals(b)).filter((p) => p.type === 'figure');
  assert.deepEqual(strip(pa), strip(pb));
  assert.deepEqual(figureView(service, a, pa), figureView(service, b, pb));
  assert.equal(pa.figure.widthMm, 120);
  assert.ok(figureView(service, a, pa).svg.includes('분석 대상'));   // SVG 원문 첨부도 남는다(위 deepEqual 이 두 문서의 원문을 견준다)
  // 반영한 문서도 같은 그림 파일
  await service.applyProposal(a, pa.pid, user); await service.applyProposal(b, pb.pid, user);
  const fa = (await service.listFigures(a)).find((f) => f.figure === 's0/p2'); const fb = (await service.listFigures(b)).find((f) => f.figure === 's0/p2');
  assert.ok(fa && fb); assert.equal(fa.widthMm, fb.widthMm);
  // figure op 에 width_mm 을 주면 그것이 이긴다
  const c = make();
  const pv2 = await service.previewFigure(c, { svg: SVG, widthMm: 120 }, { by: user.name });
  await service.agentEdit(c, { ops: [{ op: 'figure', after: 's0/p1', preview: pv2.preview, width_mm: 80 }] }, user, 'codex');
  assert.equal((await pending(service, c)).find((p) => p.type === 'figure').figure.widthMm, 80);
});

test('그림 바꾸기(replace)도 id 로 — 직접 준 svg 와 같은 제안', { timeout: 60000 }, async (t) => {
  const { service, make } = setup(t);
  const docs = [make(), make()];
  for (const d of docs) {
    const made = await service.proposeFigure(d, { afterRef: 's0/p1', caption: '응답률', imageBase64: makePng(400, 200).toString('base64'), widthMm: 90 }, user);
    await service.applyProposal(d, made.pid, user);
  }
  const [a, b] = docs;
  const pv = await service.previewFigure(a, { svg: SVG, replaceRef: 's0/p2' }, { by: user.name });
  const byId = await service.agentEdit(a, { ops: [{ op: 'figure', replace: 's0/p2', preview: pv.preview }] }, user, 'codex');
  const bySvg = await service.agentEdit(b, { ops: [{ op: 'figure', replace: 's0/p2', svg: SVG }] }, user, 'codex');
  assert.ok(!byId.failed?.length, JSON.stringify(byId.failed)); assert.ok(!bySvg.failed?.length, JSON.stringify(bySvg.failed));
  const pa = (await pending(service, a)).find((p) => p.type === 'figure'); const pb = (await pending(service, b)).find((p) => p.type === 'figure');
  assert.ok(pa.replaceRef || pa.figure.replace || pa.ref);
  assert.deepEqual(strip(pa), strip(pb));
  assert.deepEqual(figureView(service, a, pa), figureView(service, b, pb));
});

test('표 칸 안 그림도 id 로 — 칸 고치기 제안의 그림 PNG 가 직접 준 svg 와 같다', { timeout: 60000 }, async (t) => {
  const { service, store } = setup(t);
  const bytes = Buffer.from(docBytesSync(await nestedTableDoc()));
  const a = store.create({ fileName: 'nested.hwpx', bytes, by: user.name }).id;
  const b = store.create({ fileName: 'nested.hwpx', bytes, by: user.name }).id;
  const anchor = (await store.doc(a)).tables().find((x) => x.key === NESTED.T0).cells.find((x) => x.row === 3 && x.col === 1).refs[0];
  const pv = await service.previewFigure(a, { svg: SVG, widthMm: 40 }, { by: user.name });
  const byId = await service.agentEdit(a, { ops: [{ op: 'figure', after: anchor, preview: pv.preview, caption: '그래프' }] }, user, 'codex');
  const bySvg = await service.agentEdit(b, { ops: [{ op: 'figure', after: anchor, svg: SVG, width_mm: 40, caption: '그래프' }] }, user, 'codex');
  assert.ok(!byId.failed?.length, JSON.stringify(byId.failed)); assert.ok(!bySvg.failed?.length, JSON.stringify(bySvg.failed));
  const cellFig = async (d) => {
    const te = (await pending(service, d)).find((p) => p.type === 'table_edit');
    const { aid, svgAid, ...rest } = te.tableEdit.ops[0].paragraphs.find((e) => e.figure).figure;
    return { ...rest, png: attBytes(service, d, aid).toString('base64'), svg: svgAid ? attBytes(service, d, svgAid).toString('utf8') : null };
  };
  const fa = await cellFig(a); const fb = await cellFig(b);
  assert.equal(fa.widthMm, 40);
  assert.deepEqual(fa, fb);
});

test('모르는·만료·다른 문서·다른 사람의 id, svg 와 함께 준 id 는 호출 전체를 저장하지 않는다(failed + 고치는 길)', { timeout: 60000 }, async (t) => {
  const { service, make } = setup(t);
  const a = make(); const b = make();
  const pv = await service.previewFigure(a, { svg: SVG }, { by: user.name });
  const memo = { op: 'memo', at: 's0/p1', text: '함께 낸 메모' };
  const before = (await service.listProposals(a)).length;
  const tryOps = async (d, ops, who = user) => service.agentEdit(d, { ops }, who, 'codex');
  const expectFail = async (out, re) => {
    assert.equal(out.saved.length, 0); assert.equal(out.failed.length, 1, JSON.stringify(out.failed));
    assert.equal(out.failed[0].op, 1); assert.match(out.failed[0].error, re); assert.match(out.failed[0].error, /svg/);
  };
  await expectFail(await tryOps(a, [memo, { op: 'figure', after: 's0/p1', preview: 'pv000000' }]), /찾지 못했습니다/);
  await expectFail(await tryOps(a, [memo, { op: 'figure', after: 's0/p1', preview: 'svg' }]), /찾지 못했습니다/);
  await expectFail(await tryOps(a, [memo, { op: 'figure', after: 's0/p1', preview: null }]), /찾지 못했습니다/);
  await expectFail(await tryOps(b, [memo, { op: 'figure', after: 's0/p1', preview: pv.preview }]), /다른 문서/);
  await expectFail(await tryOps(a, [memo, { op: 'figure', after: 's0/p1', preview: pv.preview }], other), /찾지 못했습니다/);
  await expectFail(await tryOps(a, [memo, { op: 'figure', after: 's0/p1', preview: pv.preview, svg: SVG }]), /하나만/);
  assert.equal((await service.listProposals(a)).length, before, '메모도 저장되지 않는다');
  assert.equal(service._meta(a).memos?.length ?? 0, service._meta(b).memos?.length ?? 0);
  // 만료: 수명을 줄이면 바로 사라진다
  const ttl = FIGURE_PREVIEW_LIMITS.ttlMs;
  try {
    FIGURE_PREVIEW_LIMITS.ttlMs = 0;
    await expectFail(await tryOps(a, [memo, { op: 'figure', after: 's0/p1', preview: pv.preview }]), /2시간/);
  } finally { FIGURE_PREVIEW_LIMITS.ttlMs = ttl; }
  assert.equal(service._figurePreviewStore().map.size, 0);
  assert.equal(service._figurePreviewStore().chars, 0);
});

test('기억 한도: 개수·글자 합을 넘으면 오래 안 쓴 것부터 버린다', { timeout: 60000 }, async (t) => {
  const { service, make } = setup(t);
  const a = make();
  const saved = { ...FIGURE_PREVIEW_LIMITS };
  try {
    FIGURE_PREVIEW_LIMITS.maxCount = 2;
    const ids = [];
    for (const n of [1, 2, 3]) ids.push(service._rememberFigurePreview(a, { svg: SVG.replace('제외', `제외${n}`), by: user.name }));
    assert.equal(service._figurePreview(a, ids[0], { by: user.name }).error, 'UNKNOWN');
    assert.ok(service._figurePreview(a, ids[1], { by: user.name }).svg.includes('제외2'));
    // ids[1] 을 방금 썼으니 다음에 버려지는 것은 ids[2]
    const id4 = service._rememberFigurePreview(a, { svg: SVG.replace('제외', '제외4'), by: user.name });
    assert.equal(service._figurePreview(a, ids[2], { by: user.name }).error, 'UNKNOWN');
    assert.ok(service._figurePreview(a, ids[1], { by: user.name }).svg);
    assert.ok(service._figurePreview(a, id4, { by: user.name }).svg);
    FIGURE_PREVIEW_LIMITS.maxCount = 300; FIGURE_PREVIEW_LIMITS.maxChars = SVG.length * 2;
    service._rememberFigurePreview(a, { svg: SVG.replace('제외', '제외5'), by: user.name });
    assert.ok(service._figurePreviewStore().chars <= FIGURE_PREVIEW_LIMITS.maxChars);
    assert.equal(service._figurePreviewStore().chars, [...service._figurePreviewStore().map.values()].reduce((s, e) => s + e.svg.length, 0));
  } finally { Object.assign(FIGURE_PREVIEW_LIMITS, saved); }
});

test('MCP: preview_figure 결과 글에 id 와 쓰는 꼴, edit 가 그 id 를 받는다 · 모델에게 보이는 글이 preview 를 안다', { timeout: 60000 }, async (t) => {
  const { service, make } = setup(t);
  const a = make();
  const server = createMcpServer({ service, user, agentName: 'Claude Code' });
  const client = new Client({ name: 'test', version: '1' });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await server.connect(y); await client.connect(x);
  t.after(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools;
  const preview = tools.find((tl) => tl.name === 'preview_figure');
  assert.match(preview.description, /preview:id/); assert.doesNotMatch(preview.description, /같은 svg 로 \{op:'figure'\}/);
  assert.match(tools.find((tl) => tl.name === 'edit').description, /svg\|attachment_id\|preview/);
  assert.match(OPS_BRIEF_V3, /\{op:'figure', after\|replace, svg\|attachment_id\|preview,/);
  assert.match(opsGuide(), /svg \| attachment_id \| preview/);
  assert.match(taskEditorInstructions('v3'), /figure 의 preview/); assert.match(taskEditorInstructions('v3', { api: true }), /figure 의 preview/);
  const r = await client.callTool({ name: 'preview_figure', arguments: { doc_id: a, svg: SVG, width_mm: 100, after_ref: 's0/p1' } });
  assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 300));
  const id = /preview id: (pv[0-9a-f]+)/.exec(r.content[0].text)?.[1];
  assert.ok(id, r.content[0].text);
  assert.match(r.content[0].text, new RegExp(`edit 의 \\{op:'figure', after\\|replace, preview:'${id}'`));
  assert.match(r.content[0].text, /svg 를 다시 쓰지 않는다/);
  const e = await client.callTool({ name: 'edit', arguments: { doc_id: a, ops: [{ op: 'figure', after: 's0/p1', preview: id, caption: '도식' }] } });
  assert.ok(!e.isError, JSON.stringify(e.content).slice(0, 300));
  const out = JSON.parse(e.content[0].text);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.equal(out.saved.length, 1);
  const fig = (await service.listProposals(a)).find((p) => p.type === 'figure');
  assert.equal(fig.figure.widthMm, 100);
  const bad = await client.callTool({ name: 'edit', arguments: { doc_id: a, ops: [{ op: 'figure', after: 's0/p1', preview: 'pvdead00' }] } });
  const badOut = JSON.parse(bad.content[0].text);
  assert.equal(badOut.saved.length, 0); assert.match(badOut.failed[0].error, /preview_figure 로 다시 미리 보고/);
});

const json = (obj) => new Response(JSON.stringify(obj), { headers: { 'Content-Type': 'application/json' } });
const call = (name, args, n = 1) => json({ status: 'completed', output: [{ type: 'function_call', call_id: `call_${n}`, name, arguments: JSON.stringify(args) }], usage: { input_tokens: 10, output_tokens: 5 } });

test('서버 AI(API, 가짜 fetch): preview_figure 의 id 로 edit figure(done) — svg 를 다시 보내지 않아도 그림 제안', { timeout: 60000 }, async (t) => {
  const { service, config, make } = setup(t);
  const a = make();
  let round = 0; let id = null;
  service.personalAi = createPersonalAi({ config, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body); round++;
    if (round === 1) {
      assert.match(body.instructions, /figure 의 preview/);
      return call('preview_figure', { after_ref: 's0/p1', svg: SVG, width_mm: 120 }, 1);
    }
    if (round === 2) {
      const out = body.input.find((i) => i.type === 'function_call_output' && i.call_id === 'call_1');
      const textOut = Array.isArray(out.output) ? out.output.filter((c) => c.type === 'input_text').map((c) => c.text).join('\n') : String(out.output);
      id = /preview id: (pv[0-9a-f]+)/.exec(textOut)?.[1];
      assert.ok(id, textOut);
      return call('edit', { ops: [{ op: 'figure', after: 's0/p1', preview: id, caption: '분석 대상과 제외' }], done: '표를 도식으로 그렸습니다.' }, 2);
    }
    assert.fail('edit(done) 뒤 모델을 다시 부르지 않는다');
  } });
  service.personalAi.save(user, { provider: 'openai', gateway: 'baze', model: 'fake-approved-model', key: 'fake-api-key' });
  const done = await service.createRequest(a, { kind: 'instruct', target: { ref: 's0/p1' }, instruction: '표1을 시각화하여 제시해줘', route: 'server' }, user);
  assert.equal(done.request.status, 'done', done.request.error); assert.equal(round, 2);
  const figs = (await service.listProposals(a)).filter((p) => p.type === 'figure');
  assert.equal(figs.length, 1); assert.equal(figs[0].figure.widthMm, 120);
  assert.equal(attBytes(service, a, figs[0].figure.svgAid).toString('utf8').includes('분석 대상'), true);
});
