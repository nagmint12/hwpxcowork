// 빈 문서 맨 앞의 AI 작업 기록 메모(2026-12-04 사용자 지시 — 'AI 반영이 빈 문서에 가장 먼저 놓이면 메모를 줄 간격 0% 에서 문단을 바꾸고 넣게,
// 모든 AI 반영에'): 빈 새 문서(구역 하나·문단 하나·글·개체 없음)에서 시작한 요청의 작업 기록 메모는 첫 문단(s0/p0 — 구역·단 정의만 든 문단)에
// 붙은 글 없이 두고 그 문단 줄 간격을 0% 로, AI 내용은 그 뒤 문단부터 — 반영 차례(직접·자동)·제안 종류(넣기·예시 범위 끼워 넣기)와 상관없이.
// 계기: 운영 mx8dmptwfd9330 — 메모가 빈 첫 문단에 먼저 달린 뒤 예시 범위 끼워 넣기가 그 문단을 채워 메모가 제목 상자 앞까지 여러 문단에 걸쳤다.
// 서버: server/service.js(createRequest target.emptyDoc · _writeRequestMemo · 쪽 구성 제안 반영의 fillFirst), 엔진 engine/page-layout.js blankFirstParagraph.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { startServer, uploadDoc, root, fixture } from './helpers/server.mjs';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');

async function mcp(srv, name, args) {
  const response = await fetch(`${srv.base}/mcp?agent=MemoFirstPara`, {
    method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'X-Hwpx-Agent-Session': 'memo-first-para', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const raw = await response.text();
  const line = raw.split(/\r?\n/).find((l) => l.startsWith('data:'));
  const result = JSON.parse(line ? line.slice(5) : raw).result;
  if (result.isError) throw new Error(result.content[0].text);
  try { return JSON.parse(result.content[0].text); } catch { return result.content[0].text; }
}

/** 문단 i 의 줄 간격(문단 모양의 lineSpacing) */
function lineSpacingAt(doc, i) {
  const sec = doc.sections[0]; const p = sec.bodyParas[i];
  const pr = /paraPrIDRef="(\d+)"/.exec(sec.xml.slice(p.start, p.end))[1];
  const prXml = new RegExp(`<hh:paraPr id="${pr}"[\\s\\S]*?</hh:paraPr>`).exec(doc.header.xml)[0];
  const ls = /<hh:lineSpacing type="(\w+)" value="(-?\d+)"/.exec(prXml);
  return ls ? { type: ls[1], value: Number(ls[2]) } : null;
}
/** 메모 문단 뒤 내용 문단은 0% 를 잇지 않는다(넣은 글 줄이 한 자리에 겹치지 않게 — engine/doc.js _shapeAfterSpacer) */
function contentSpacingOk(doc, label) {
  for (let i = 1; i < doc.sections[0].bodyParas.length; i++) {
    const ls = lineSpacingAt(doc, i);
    assert.ok(!(ls?.type === 'PERCENT' && ls.value === 0), `${label}: 문단 ${i} 줄 간격이 0% 다 — ${JSON.stringify(ls)}`);
  }
}
/** 첫 문단의 모양 — 메모 수·글·개체·줄 간격 */
function firstPara(doc) {
  const sec = doc.sections[0]; const p = sec.bodyParas[0];
  const xml = sec.xml.slice(p.start, p.end);
  return {
    memos: (xml.match(/type="MEMO"/g) || []).length,
    text: doc.text('s0/p0', 'final'),
    objects: /<hp:(tbl|pic|rect|container)\b/.test(xml),
    secPr: /<hp:secPr\b/.test(xml),
    lineSpacing: lineSpacingAt(doc, 0),
  };
}
const texts = (doc) => doc.sections[0].bodyParas.map((_, i) => doc.text(`s0/p${i}`, 'final'));

async function newRequest(srv, A, file, name, settings) {
  const d = await uploadDoc(srv.base, srv.tokens.a, file, name);
  const D = `/api/docs/${d.id}`;
  if (settings) await A(`${D}/settings`, { method: 'PATCH', body: settings });
  const r = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '보도자료 하나 써 줘', route: 'queue', target: { scope: 'document' } } })).request;
  await mcp(srv, 'task', { doc_id: d.id, request_id: r.rid });
  return { id: d.id, D, r };
}
const working = async (A, D) => HwpxDoc.load(Buffer.from(await A(`${D}/file?kind=working`)));

test('빈 새 문서 · 직접 반영: 작업 기록 메모는 줄 간격 0% 첫 문단에(글 없이), 내용은 그 뒤 — [모두 반영] 뒤에도 그대로', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    const { id, D, r } = await newRequest(srv, A, BLANK, '빈 문서 직접.hwpx');
    assert.equal(r.target.emptyDoc, true, '빈 새 문서에서 만든 요청은 target.emptyDoc');
    const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '보도자료를 썼습니다.',
      ops: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '평생학습 보도자료' }, { text: '본문 첫 문단입니다.' }] }] });
    assert.ok(!out.failed?.length, JSON.stringify(out));
    let doc = await working(A, D);
    let f = firstPara(doc);
    assert.equal(f.memos, 1, '작업 기록 메모가 첫 문단에');
    assert.equal(f.text, '', '첫 문단에 글이 없다(메모만)');
    assert.ok(f.secPr && !f.objects, '구역 정의는 그대로, 개체 없음');
    assert.deepEqual(f.lineSpacing, { type: 'PERCENT', value: 0 }, '첫 문단 줄 간격 0%');
    const [memo] = doc.memos();
    assert.equal(memo.ref, 's0/p0'); assert.equal(memo.start, memo.end, '붙은 글 없는 메모');
    await A(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    doc = await working(A, D);
    f = firstPara(doc);
    assert.equal(f.memos, 1); assert.equal(f.text, ''); assert.deepEqual(f.lineSpacing, { type: 'PERCENT', value: 0 });
    assert.deepEqual(texts(doc), ['', '평생학습 보도자료', '본문 첫 문단입니다.'], '내용은 메모 문단 뒤');
    contentSpacingOk(doc, '직접 반영');
    assert.equal(doc.memos().length, 1);
  } finally { await srv.stop(); }
});

test('빈 새 문서 · 자동 반영(한 반영 안에서 내용이 메모보다 먼저): 같은 꼴', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    const { id, D, r } = await newRequest(srv, A, BLANK, '빈 문서 자동.hwpx', { aiApply: 'auto' });
    const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '썼습니다.',
      ops: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '제목' }] }, { op: 'table', after: 's0/p0', rows: [['구분', '내용'], ['1', '가']] }] });
    assert.ok(!out.failed?.length, JSON.stringify(out));
    const doc = await working(A, D);
    const f = firstPara(doc);
    assert.equal(f.memos, 1); assert.equal(f.text, ''); assert.ok(!f.objects, '표가 메모 문단에 들어가지 않는다');
    assert.deepEqual(f.lineSpacing, { type: 'PERCENT', value: 0 });
    assert.ok(texts(doc).slice(1).includes('제목'), JSON.stringify(texts(doc)));
    assert.equal(doc.tables().length, 1);
    contentSpacingOk(doc, '자동 반영');
  } finally { await srv.stop(); }
});

test('빈 새 문서 · 예시 범위 끼워 넣기(빈 첫 줄 채우기 길 — 기관 서식 켬, 운영과 같음): 메모가 있든(직접) 없든(자동) 첫 문단을 채우지 않는다', { timeout: 180000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-first-'));
  try {
    const A = srv.api('a');
    // 끼울 예시: 글 세 문단짜리 문서(첨부)
    const ex = await (await HwpxDoc.load(fs.readFileSync(BLANK))).flattened();
    ex.mergeParagraphText('s0/p0', '예시 제목', { author: '준비' }); ex.acceptAll();
    ex.insertParagraphAfter(0, 0, '예시 본문'); ex.acceptAll?.();
    const exFile = path.join(tmp, 'example.hwpx'); fs.writeFileSync(exFile, Buffer.from(await ex.save()));
    for (const aiApply of ['manual', 'auto']) {
      const { id, D, r } = await newRequest(srv, A, BLANK, `빈 문서 끼우기 ${aiApply}.hwpx`, { aiApply });
      const att = await A(`${D}/attachments`, { method: 'POST', body: fs.readFileSync(exFile), headers: { 'x-file-name': encodeURIComponent('example.hwpx') } });
      const aid = String(att.aid ?? att.attachment?.aid);
      const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '끼웠습니다.',
        ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p0', to: 's0/p1' }] });
      assert.ok(!out.failed?.length, `${aiApply}: ${JSON.stringify(out)}`);
      if (aiApply === 'manual') await A(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
      const doc = await working(A, D);
      const f = firstPara(doc);
      assert.equal(f.memos, 1, `${aiApply}: 메모는 첫 문단에`);
      assert.equal(f.text, '', `${aiApply}: 첫 문단(메모 문단)은 비어 있다 — ${JSON.stringify(texts(doc))}`);
      assert.deepEqual(f.lineSpacing, { type: 'PERCENT', value: 0 }, aiApply);
      assert.deepEqual(texts(doc).slice(1, 3), ['예시 제목', '예시 본문'], `${aiApply}: 끼운 내용은 메모 문단 뒤`);
      contentSpacingOk(doc, aiApply);
    }
  } finally { await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('글이 있는 문서의 문서 전체 요청은 종전대로 — 메모가 첫 글 문단을 감싸고 줄 간격은 그대로', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    const before = await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')));
    const { id, D, r } = await newRequest(srv, A, fixture('tool_memo_tracked.hwpx'), '글 있는 문서.hwpx');
    assert.ok(!r.target.emptyDoc, '빈 문서가 아니다');
    const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '고쳤습니다.',
      ops: [{ op: 'insert', after: r.target.ref, paragraphs: [{ text: '덧붙인 문단' }] }] });
    assert.ok(!out.failed?.length, JSON.stringify(out));
    const doc = await working(A, D);
    assert.deepEqual(firstPara(doc).lineSpacing, firstPara(before).lineSpacing, '첫 문단 줄 간격은 그대로');
    const mine = doc.memos().find((m) => m.text.includes(`#${r.rid}`) || m.text.includes('AI 작업'));
    assert.ok(mine && mine.end > mine.start, `작업 기록 메모가 글을 감싼다: ${JSON.stringify(doc.memos().map((m) => [m.ref, m.start, m.end]))}`);
  } finally { await srv.stop(); }
});

test('엔진: 빈 0% 줄 뒤에 넣는 AI 문단은 그 스타일 모양으로(skipSpacerModel), 편집기 동기 길(기본)은 한/글 Enter 처럼 앞 문단 모양 그대로', async () => {
  for (const skip of [true, false]) {
    const doc = await HwpxDoc.load(fs.readFileSync(BLANK));
    doc.formatParagraphs(['s0/p0'], { paragraph: { lineSpacing: { type: 'PERCENT', value: 0 } } });
    assert.deepEqual(lineSpacingAt(doc, 0), { type: 'PERCENT', value: 0 });
    doc.insertParagraphAfter(0, 0, '넣은 글', { author: '시험', ...(skip ? { skipSpacerModel: true } : {}) });
    const ls = lineSpacingAt(doc, 1);
    if (skip) assert.ok(ls && !(ls.type === 'PERCENT' && ls.value === 0), JSON.stringify(ls));
    else assert.deepEqual(ls, { type: 'PERCENT', value: 0 }, '기본 길은 앞 문단 모양 그대로');
    // 글이 있는 0% 문단 뒤는 빈 줄이 아니므로 그대로 잇는다
    doc.formatParagraphs(['s0/p1'], { paragraph: { lineSpacing: { type: 'PERCENT', value: 0 } } });
    doc.insertParagraphAfter(0, 1, '뒤 글', { author: '시험', skipSpacerModel: true });
    assert.deepEqual(lineSpacingAt(doc, 2), { type: 'PERCENT', value: 0 }, '글이 있는 문단은 간격 줄이 아니다');
  }
});

test('빈 새 문서 · styles.update(바탕글) + s0/p0 서식(restyle) + 용지·쪽 번호(mxfhur3effb640 재현): 작업 기록 메모 삽입 뒤에도 STALE 없이 반영되고 첫 문단 줄 간격 0% 유지', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    for (const aiApply of ['manual', 'auto']) {
      const { id, D, r } = await newRequest(srv, A, BLANK, `빈 문서 스타일 갱신 ${aiApply}.hwpx`, { aiApply });
      const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '학위논문 서식을 제안했습니다.',
        ops: [
          { op: 'styles',
            define: [{ name: '학위논문 본문', char: { font: '함초롬바탕', sizePt: 11 }, paragraph: { align: 'JUSTIFY', lineSpacing: { type: 'PERCENT', value: 170 } } }],
            update: [{ name: '바탕글', char: { font: '함초롬바탕', sizePt: 11 }, paragraph: { align: 'JUSTIFY', lineSpacing: { type: 'PERCENT', value: 170 }, heading: { type: 'BULLET', char: '■' } } }] },
          { op: 'format', at: 's0/p0', style: '학위논문 본문' },
          { op: 'paper', section: 0, width_mm: 190, height_mm: 260, orientation: 'portrait', margins: { left: 30, right: 30, top: 20, bottom: 15, header: 15, footer: 15 } },
          { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', start: 1 },
          { op: 'memo', at: 's0/p0', text: '안내 메모' },
        ] });
      assert.ok(!out.failed?.length, `${aiApply}: ${JSON.stringify(out)}`);
      if (aiApply === 'manual') {
        const res = await A(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
        assert.equal(res.counts.applied, 1, `${aiApply}: ${JSON.stringify(res)}`);
        assert.equal(res.counts.failed, 0, `${aiApply}: ${JSON.stringify(res)}`);
      }
      const doc = await working(A, D);
      assert.equal(doc.sections[0].bodyParas.length, 2, `${aiApply}: 메모 문단 + 본문 문단`);
      const f = firstPara(doc);
      assert.equal(f.memos, 1, `${aiApply}: 작업 기록 메모는 첫 문단에`);
      assert.equal(f.text, '', `${aiApply}: 첫 문단 비어 있음`);
      assert.deepEqual(f.lineSpacing, { type: 'PERCENT', value: 0 }, `${aiApply}: styles.update 뒤에도 메모 문단 줄 간격 0% 유지`);
      // 메모 전용 문단에 바탕글 update 의 글머리표가 묻지 않는다
      const pr0 = /paraPrIDRef="(\d+)"/.exec(doc.sections[0].xml.slice(doc.sections[0].bodyParas[0].start, doc.sections[0].bodyParas[0].end))[1];
      assert.doesNotMatch(doc.header.block('paraPr', pr0) || '', /type="BULLET"/, `${aiApply}: 메모 문단에 글머리표 없음`);
      assert.deepEqual(lineSpacingAt(doc, 1), { type: 'PERCENT', value: 170 }, `${aiApply}: 두 번째 문단은 학위논문 본문 170%`);
      const styles = doc.formattingCatalog().styles;
      const thesis = styles.find((s) => s.name === '학위논문 본문');
      assert.ok(thesis, `${aiApply}: 새 스타일 정의됨`);
      assert.equal(doc.inspectFormatting('s0/p1').styleId, thesis.id, `${aiApply}: 본문 문단에 새 스타일 적용`);
      if (aiApply === 'manual') {
        const [p] = await A(`${D}/proposals`);
        await A(`${D}/proposals/${p.pid}/undo`, { method: 'POST', body: {} });
        const undone = await working(A, D);
        assert.deepEqual(firstPara(undone).lineSpacing, { type: 'PERCENT', value: 0 }, '되돌리기 뒤에도 메모 문단 줄 간격 0% 유지');
      }
    }
  } finally { await srv.stop(); }
});

test('빈 새 문서 · writesFirst=false(styles.update 바탕글 + s0/p0 뒤 insert): 메모 문단 줄 간격 0% 유지 + 넣은 글은 갱신된 바탕글 170%', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    const { id, D, r } = await newRequest(srv, A, BLANK, '빈 문서 스타일과 넣기.hwpx');
    const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '스타일과 본문을 넣었습니다.',
      ops: [
        { op: 'styles', update: [{ name: '바탕글', paragraph: { lineSpacing: { type: 'PERCENT', value: 170 } } }] },
        { op: 'insert', after: 's0/p0', paragraphs: [{ text: '첫 문단' }, { text: '둘째 문단' }] },
      ] });
    assert.ok(!out.failed?.length, JSON.stringify(out));
    const res = await A(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.equal(res.counts.failed, 0, JSON.stringify(res));
    const doc = await working(A, D);
    assert.deepEqual(firstPara(doc).lineSpacing, { type: 'PERCENT', value: 0 }, '메모 문단 줄 간격 0% 유지');
    assert.deepEqual(texts(doc), ['', '첫 문단', '둘째 문단']);
    assert.deepEqual(lineSpacingAt(doc, 1), { type: 'PERCENT', value: 170 }, '넣은 문단은 갱신된 바탕글 170%');
    assert.deepEqual(lineSpacingAt(doc, 2), { type: 'PERCENT', value: 170 }, '둘째 문단도 170%');
  } finally { await srv.stop(); }
});

test('구 판 _emptyDocMemo 로 state.styles 가 밀린 기존 대기 제안도 반영되고(첫 문단 줄 간격 0% 유지), 다른 요청이 스타일을 바꾼 뒤에도 막지 않고 알린다(2026-12-23)', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    const { id, D, r } = await newRequest(srv, A, BLANK, '구판 복구.hwpx');
    const out = await mcp(srv, 'edit', { doc_id: id, request_id: r.rid, expected_attempt: 1, done: '제안했습니다.',
      ops: [
        { op: 'styles', define: [{ name: '논문 본문', paragraph: { lineSpacing: { type: 'PERCENT', value: 170 } } }],
          update: [{ name: '바탕글', paragraph: { lineSpacing: { type: 'PERCENT', value: 170 } } }] },
        { op: 'format', at: 's0/p0', style: '논문 본문' },
      ] });
    assert.ok(!out.failed?.length, JSON.stringify(out));
    // 구 판이 남긴 상태(v1 지문 — s0/p0 메모 문단이 끼기 전 해시)를 그대로 재현
    const metaPath = path.join(srv.dataDir, 'docs', id, 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const { pageLayoutState } = await import('../engine/page-layout.js');
    const docNow = await working(A, D);
    const oldStylesHash = pageLayoutState(docNow, meta.proposals[0].pageLayout.ops, false, { skipFirst: true }).styles;
    assert.notEqual(oldStylesHash, meta.proposals[0].pageLayout.state.styles, '구 판 해시와 신 판 해시는 다르다');
    meta.proposals[0].pageLayout.state.styles = oldStylesHash;
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 1));
    await srv.restart({ ai: 'mock' });
    // 1) 구 판 해시라도 s0/p0 메모 문단만 끼워진 상태면 정확히 일치해 반영 성공
    const ok = await A(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.equal(ok.counts.applied, 1, JSON.stringify(ok));
    assert.equal(ok.counts.failed, 0, JSON.stringify(ok));
    assert.deepEqual(firstPara(await working(A, D)).lineSpacing, { type: 'PERCENT', value: 0 });

    // 2) 다른 요청이 스타일 정의를 바꾼 뒤에도 반영된다 — 이 제안의 값으로 바꾸고 알린다(2026-12-23 사용자 지시, 예전에는 STALE)
    const { id: id2, D: D2, r: r2 } = await newRequest(srv, A, BLANK, '반례.hwpx');
    await mcp(srv, 'edit', { doc_id: id2, request_id: r2.rid, expected_attempt: 1, done: '제안 1',
      ops: [
        { op: 'styles', update: [{ name: '바탕글', paragraph: { lineSpacing: { type: 'PERCENT', value: 170 } } }] },
        { op: 'format', at: 's0/p0', char: { bold: true } },
      ] });
    // 제안 뒤 다른 요청으로 바탕글 정의를 실제로 바꾼다
    const r3 = (await A(`${D2}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '다른 수정', route: 'queue', target: { scope: 'document' } } })).request;
    await mcp(srv, 'task', { doc_id: id2, request_id: r3.rid });
    await mcp(srv, 'edit', { doc_id: id2, request_id: r3.rid, expected_attempt: 1, done: '바탕글 변경',
      ops: [{ op: 'styles', update: [{ name: '바탕글', paragraph: { lineSpacing: { type: 'PERCENT', value: 150 } } }] }] });
    const res3 = await A(`${D2}/requests/${r3.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.equal(res3.counts.applied, 1, JSON.stringify(res3));
    const late = await A(`${D2}/requests/${r2.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.equal(late.counts.failed, 0, JSON.stringify(late)); assert.match(JSON.stringify(await A(`${D2}/proposals`)), /「바탕글」 의 줄 간격 값을 이 제안의 값으로 바꿨습니다/);
  } finally { await srv.stop(); }
});
