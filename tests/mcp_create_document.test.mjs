// 한 MCP 사용자 세션에서 업로드 없이 새 보고서를 만들고 실제 파일까지 저장한다.
// 모델 추론은 검증하지 않는다. 실행은 실제 MCP/임시 서버/문서 엔진을 쓴다.
// 2026-12-03 MCP 는 v3 하나 — 예전 get_formatting·propose_insert·propose_table·propose_figure·read_document·propose_toc_update·list_proposals 는
// read(view='styles'|'text'|'proposals')·edit 의 insert·table·figure·toc op 로 옮겼다. 반영·거절(apply_proposal)은 MCP 에 없다(사람만 — 웹 REST).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { receiptPids, assertSaved, proposalsOf } from './helpers/feat3-tbl-util.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { tocRegions } from '../engine/toc.js';
import { TOOL_PROFILES, RUNNER_EXCLUDED } from '../server/tool-profiles.js';

test('Work 단일 MCP 세션: create_document → 전체 서식 → 보고서·표·그림·새 차례 실제 저장', { timeout: 30000 }, async () => {
  const srv = await startServer(); let mcp;
  try {
    mcp = await connectV3(srv, 'a', { agent: 'chatgpt-work-create-test' });
    const api = srv.api('a');
    assert.ok((await mcp.tools()).some(t => t.name === 'create_document'));
    assert.ok(RUNNER_EXCLUDED.create_document);
    for (const names of Object.values(TOOL_PROFILES)) assert.ok(!names.includes('create_document'), '고정 대상 실행기에 문서 생성 권한을 주지 않음');
    const made = await mcp.call('create_document', { title: 'Work에서 새로 작성한 보고서', space: 'private' });
    assert.equal(made.space, 'private'); assert.equal(made.canEdit, true);
    assert.equal(made.settings.aiApply, 'auto'); assert.equal(made.settings.editMode, 'realtime');
    const doc_id = made.id;
    const definitions = await mcp.read(doc_id, { view: 'styles' });
    assert.ok(JSON.stringify(definitions).includes('&본문 1.'), '실제 빈 문서의 전체 스타일 정의 수신');
    const texts = ['1. 분석 개요', '2. 분석 결과', '3. 시사점', '4. 정책제언'];
    const proposed = [];
    // edit 한 번(요청 없이) → 저장된 제안. 자동 반영 문서라 바로 반영되지 않았으면 사람 몫(웹 REST)으로 반영한다
    const apply = async (ops) => {
      const [proposal] = await proposalsOf(api, doc_id, receiptPids(assertSaved(await mcp.edit(doc_id, ops))));
      proposed.push(proposal.pid);
      return proposal.status === 'applied' ? proposal : api(`/api/docs/${doc_id}/proposals/${proposal.pid}/apply`, { method: 'POST' });
    };
    for (const text of texts) await apply([{ op: 'insert', after: 's0/p0', paragraphs: [{ text, format: { styleId: '6', char: { bold: true } } }] }]);
    await apply([{ op: 'table', after: 's0/p0', rows: [['지표', '실적'], ['응답 수', '30']], caption: '시험 분석 결과' }]);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 120"><rect x="10" y="10" width="380" height="100" fill="#dce8ff"/><text x="30" y="70" font-size="24">Evidence → Policy</text></svg>';
    const preview = await mcp.raw('preview_figure', { doc_id, svg, width_mm: 100, after_ref: 's0/p0' });
    assert.ok(!preview.isError && preview.content.some(c => c.type === 'image'), '실제 PNG 미리보기 확인');
    await apply([{ op: 'figure', after: 's0/p0', svg, width_mm: 100, caption: '근거와 정책의 연결' }]);
    assert.match(await mcp.read(doc_id, { view: 'text' }), /\[s0\/p\d+\]/, '차례 직전 현재 주소 재조회');
    const tocRc = assertSaved(await mcp.edit(doc_id, [{ op: 'toc', create_if_missing: true, collect_styles: ['&본문 1.'], after: 's0/p0', apply_now: true, apply_styles: true }]));
    const [toc] = await proposalsOf(api, doc_id, receiptPids(tocRc));
    assert.equal(toc.status, 'applied'); assert.ok(toc.tocResult.created && toc.tocResult.entries >= texts.length);
    const saved = await HwpxDoc.load(await api(`/api/docs/${doc_id}/file?kind=working`));
    for (const text of texts) {
      const paragraph = saved.paragraphs({ nested: false }).find(p => p.text === text);
      assert.ok(paragraph, '실제 보고서 본문 저장');
      assert.ok(saved.inspectFormatting(paragraph.ref).runs.every(r => r.char.bold));
    }
    assert.ok(saved.tables().some(t => t.cells.some(c => c.text === '30')));
    assert.equal(saved.figures().length, 1); assert.equal(tocRegions(saved).length, 1);
    const listed = await mcp.read(doc_id, { view: 'proposals' });
    assert.equal(listed.length, proposed.length + 1);
    assert.ok(listed.every(p => p.status === 'applied'), JSON.stringify(listed));
  } finally { await mcp?.close(); await srv.stop(); }
});

test('create_document는 승인 요청·전역 반영 금지·문서함 ACL을 지키고 기존 문서 설정을 바꾸지 않는다', { timeout: 30000 }, async () => {
  const srv = await startServer({ config: { allowAgentApply: false, documents: { defaultAiApply: 'auto', defaultEditMode: 'realtime' } } }); let mcp;
  try {
    mcp = await connectV3(srv, 'a', { agent: 'chatgpt-work-create-test' });
    const review = await mcp.call('create_document', { title: '검토할 새 초안', review_required: true });
    assert.equal(review.settings.aiApply, 'manual');
    const automatic = await mcp.call('create_document', { title: '직접 작성할 새 초안' });
    assert.equal(automatic.settings.aiApply, 'auto');
    assert.equal((await srv.api('a')(`/api/docs/${review.id}`)).settings.aiApply, 'manual', '다른 문서 설정 보존');
    const rc = assertSaved(await mcp.edit(automatic.id, [{ op: 'insert', after: 's0/p0', text: '권한 시험' }]));
    const [proposal] = await proposalsOf(srv.api('a'), automatic.id, receiptPids(rc));
    assert.equal(proposal.status, 'pending', '전역 반영 금지면 자동 반영하지 않는다');
    // 반영은 사람만 — MCP 에는 반영 도구가 없다
    const blocked = await mcp.raw('apply_proposal', { doc_id: automatic.id, proposal_id: proposal.pid });
    assert.ok(blocked.isError || blocked.error, JSON.stringify(blocked));
    const forbidden = await mcp.raw('create_document', { title: '다른 사람 문서함', space: 'private', owner: srv.users.b.name });
    assert.equal(forbidden.isError, true, '다른 사용자 개인 문서함 작성 금지');
    const file = await HwpxDoc.load(await srv.api('a')(`/api/docs/${automatic.id}/file?kind=working`));
    assert.ok(!file.paragraphs().some(p => p.text === '권한 시험'));
  } finally { await mcp?.close(); await srv.stop(); }
});
