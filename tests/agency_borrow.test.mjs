// 스타일 빌려쓰기·표 만들기 길·원문 보존·학습 지침(2026-12-04 — 운영 실측 artifacts/agency-skill-macro-20261203/private/compare-20261204/SUMMARY.md).
// 사용자 원칙: 스타일은 '빌려쓴다' — 이름으로만 쓰고 값은 쓰지 않는다(그러면 어긋날 일이 없다).
//  ① 순수 함수: borrowFormat·borrowLook·borrowStyles — style 위 format.char·paragraph 는 빠지고 runs·pageBreakBefore 는 남는다, 표 꼴 칸 style 이 char 를 이긴다
//  ② 임시 서버(빈 포트·임시 data·모의 AI): 예시 B 로 학습 → SKILL.md 에 빌려쓰기·표 만들기·원문 보존·자동 글머리·고정 글 rows → 그 skill 로 쓰기:
//     insert style+format 은 저장 전에 빠지고 영수증 notes 에 알린다 · 뼈대 edits 안 look 이름이 풀린다(영등포 실측 TABLE_LOOK) · skill 없는 문서는 그대로
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { borrowFormat, borrowLook, borrowStyles, parseOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { SKILL_GUIDE } from '../server/agency-skill.js';
import { AGENCY_BUILTIN_SKILLS } from '../server/chat-skills.js';
import { inspectFormatting, forcedPageBreak } from '../engine/formatting.js';

const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };

test('borrowFormat: char·모양 번호·문단 모양을 세고 pageBreakBefore·oneLine 은 세지 않는다(받은 format 은 그대로)', () => {
  const f = { char: { sizePt: 12 } }; borrowFormat(f); assert.deepEqual(f, { char: { sizePt: 12 } });
  assert.deepEqual(borrowFormat({ char: { sizePt: 12, bold: true }, paragraph: { align: 'CENTER', lineSpacing: { type: 'PERCENT', value: 160 }, pageBreakBefore: true } }),
    { format: { paragraph: { pageBreakBefore: true } }, dropped: 4 });
  assert.deepEqual(borrowFormat({ char: { sizePt: 12 }, charPrId: '3' }), { format: undefined, dropped: 2 });
  assert.deepEqual(borrowFormat({ paragraph: { oneLine: true } }), { format: { paragraph: { oneLine: true } }, dropped: 0 });
  assert.deepEqual(borrowFormat({ char: { sizePt: null } }), { format: undefined, dropped: 0 }, 'null(지정 안 함)은 세지 않는다');
});

test('borrowStyles: insert(본문·칸 안·부호 문단)의 style 위 format 은 그대로 두고 참고 알림만 · runs·style 없는 문단도 그대로', () => {
  setAgencySkill(true);
  const parsed = parseOps([
    { op: 'insert', after: 's0/p3', paragraphs: [
      { text: '□ 추진 배경', style: '역할 1', format: { char: { sizePt: 30, font: '굴림' }, paragraph: { align: 'CENTER', pageBreakBefore: true } } },
      { runs: [{ text: '핵심' , char: { bold: true } }, { text: ' 나머지' }], style: '역할 2', format: { char: { sizePt: 11 } } },
      { text: '스타일 없음', format: { char: { sizePt: 9 } } },
    ] },
    { op: 'insert', after: 's0/p3/n0', paragraphs: [{ text: '칸 안', style: '역할 1', format: { char: { color: '#FF0000' } } }] },
  ]);
  assert.equal(parsed.errors.length, 0, JSON.stringify(parsed.errors));
  const before = JSON.stringify(parsed.ok);
  const { ok, notes } = borrowStyles(parsed.ok);
  assert.equal(ok, parsed.ok, '받은 ops 를 그대로 돌려준다(서버가 서식을 빼지 않는다 — 2026-12-04 사용자 지시)');
  assert.equal(JSON.stringify(parsed.ok), before, 'ops 안 값도 그대로');
  const [a, b] = ok[0].op.paragraphs;
  assert.deepEqual(a.format, { char: { sizePt: 30, font: '굴림' }, paragraph: { align: 'CENTER', pageBreakBefore: true } }, 'AI 가 정한 크기·글꼴·정렬 그대로');
  assert.deepEqual(b.format, { char: { sizePt: 11 } });
  assert.equal(notes.length, 2, '스타일 없는 문단은 세지 않는다');
  assert.match(notes[0].note, /참고\(빌려쓰기\): 역할 스타일 「역할 1」·「역할 2」 위에 서식 4개를 따로 적었습니다 — 적은 대로 반영합니다/);
  assert.match(notes[1].note, /「역할 1」 위에 서식 1개를 따로 적었습니다/);
});

test('borrowLook·borrowStyles: 표 꼴 칸의 style 위 char·paragraph 를 센다(문서에 그 스타일이 있을 때만, 꼴은 그대로) · table·table_edit·skeleton edits', () => {
  const look = () => ({ kind: 'grid', header_rows: 1,
    header: [{ cells: [{ style: '표 머리', char: { sizePt: 12, bold: true }, paragraph: { align: 'CENTER' }, fill: '#DDEBF7' }] }],
    body: { cells: [{ style: '없는 스타일', char: { sizePt: 12 } }, { char: { sizePt: 10 } }] } });
  const L = look(); const r = borrowLook(L, (n) => n === '표 머리');
  assert.equal(r.dropped, 3); assert.deepEqual([...r.names], ['표 머리']);
  assert.deepEqual(L, look(), '꼴은 고치지 않는다');
  const fixed = { kind: 'fixed', rows: 1, cols: 1, cells: [[{ style: '표 머리', char: { sizePt: 13 } }]] };
  assert.equal(borrowLook(fixed).dropped, 1); assert.equal(fixed.cells[0][0].char.sizePt, 13);

  setAgencySkill(true);
  const parsed = parseOps([
    { op: 'table', after: 's0/p0', rows: [['a']], look: look() },
    { op: 'table_edit', table: 's0/p1#t0', ops: [{ op: 'look', look: look() }] },
    { op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: '뼈대', edits: [{ table: 0, ops: [{ op: 'look', look: look() }, { op: 'look', look: { name: '이름 꼴' } }] }] },
  ]);
  assert.equal(parsed.errors.length, 0, JSON.stringify(parsed.errors));
  const { ok, notes } = borrowStyles(parsed.ok, { hasStyle: (n) => n === '표 머리' });
  assert.equal(ok, parsed.ok);
  assert.equal(ok[0].op.look.header[0].cells[0].char.sizePt, 12, '표 꼴 칸 값도 그대로');
  assert.equal(ok[2].op.edits[0].ops[0].look.header[0].cells[0].char.bold, true);
  assert.deepEqual(ok[2].op.edits[0].ops[1].look, { name: '이름 꼴' }, '이름 꼴(학습 꼴)은 세지 않는다');
  assert.equal(notes.length, 3);
  assert.match(notes.map((n) => n.note).join('\n'), /표 꼴 칸[\s\S]*뼈대 edits 의 표 꼴 칸/);
});

test('안내 글: SKILL_GUIDE·/서식학습·/서식고치기에 빌려쓰기·표 만들기 네 길·원문 보존·학습 관례', () => {
  for (const re of [/빌려쓰기 원칙/, /표 만들기\(네 길\)/, /like:\{attachment_id/, /원문 보존/, /skeletons\(XML 뼈대\)로 저장/, /문단 앞 공백 들여쓰기/, /예시마다 고유한 역할/]) assert.match(SKILL_GUIDE, re);
  const learn = AGENCY_BUILTIN_SKILLS.find((k) => k.command === '서식학습').instructions;
  for (const re of [/tables\(표 꼴\)가 아니라 skeletons\(XML 뼈대\)/, /블록\(장·항목 묶음\) 사이 빈 문단/, /'- -'/, /쪽 번호 감추기/, /예시마다 고유한 역할/, /원문에 없는 새 글에만/]) assert.match(learn, re);
  assert.match(AGENCY_BUILTIN_SKILLS.find((k) => k.command === '서식고치기').instructions, /흔한 원인/);
});

test('임시 서버: 학습 SKILL.md(빌려쓰기·표 만들기·원문 보존·자동 글머리·고정 글 rows) → 쓰기에서 style 위 format 은 그대로 반영·참고 알림(2026-12-04 사용자 지시 — 서버가 빼지 않는다) · 뼈대 edits 의 look 이름 · skill 없는 문서는 그대로', { timeout: 240000 }, async () => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-borrow-'));
  const clients = [];
  try {
    const A = srv.api('a');
    const exFile = path.join(tmp, 'agency-b.hwpx'); fs.writeFileSync(exFile, makeAgency('B').bytes);
    const client = new Client({ name: 'agency-borrow', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    // 학습(예시 B: s0/p1 로고 머리 1×2 '가상기관 B', s0/p4 ■ 1수준, s0/p6 - 3수준 — 둘 다 엔진 글머리, s0/p11 일정 표)
    const d1 = await uploadDoc(srv.base, srv.tokens.a, exFile);
    const s1 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상B 빌려', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid1 = s1.thread.turns.at(-1).rid;
    assert.match(textOf(await call('task', { doc_id: d1.id, request_id: rid1 })), /skeletons\(XML 뼈대\)/, '학습 지침이 고정 글 띠는 뼈대로 저장하라고 알린다');
    const saved = json(await call('edit', { doc_id: d1.id, request_id: rid1, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상B 빌려',
      instructions: '## 톤앤매너\n- 개조식',
      styles: [{ name: '가상B 1수준', from: 's0/p4' }, { name: '가상B 3수준', from: 's0/p6' }, { name: '가상B 본문', from: 's0/p3' }],
      tables: [{ name: '로고 머리', from: 's0/p1', kind: 'fixed' }, { name: '일정 표', from: 's0/p11' }],
      skeletons: [{ name: '머리 띠', from: 's0/p1', use: '문서 맨 앞 — 로고와 기관 이름' }] }] }));
    assert.ok(!saved.failed?.length, JSON.stringify(saved));
    const mine = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상B 빌려');
    const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data));
    const md = await zip.file(Object.keys(zip.files).find((n) => n.endsWith('SKILL.md'))).async('string');
    assert.match(md, /- 빌려쓰기 원칙\(기본\): 글자·문단 모양은 역할 스타일 이름\(style\)으로 빌려 쓴다/);
    assert.match(md, /- 표 만들기\(네 길\): ① 예시와 같은 구조[^\n]*like:\{attachment_id:<이 skill 첨부>, resource:'agency\/example\.hwpx'[^\n]*② 고정 글[^\n]*skeleton[^\n]*③ 줄 수가 바뀌는 자료 표[^\n]*④ 여러 쪽 붙임/);
    assert.match(md, /- 원문 보존: 작성용 원문\(평문\)이 주어지면 문장·순서·구두점을 그대로/);
    assert.match(md, /「가상B 3수준」 ← s0\/p6\([^)\n]*자동 글머리 '-' — 글에 쓰지 않는다\)/, '자동 글머리 역할 줄');
    assert.match(md, /「가상B 1수준」 ← s0\/p4\([^)\n]*자동 글머리 '■'/);
    assert.doesNotMatch(md, /「가상B 본문」 ← s0\/p3\([^)\n]*자동 글머리/, '글머리 없는 역할에는 붙이지 않는다');
    assert.match(md, /「로고 머리」 고정 [^\n]*예시 표 s0\/p1 [^\n]*rows:\[\['','가상기관 B'\]\]/, '고정 꼴 rows 에 고정 글 그대로');
    assert.match(md, /「일정 표」 자료 표[^\n]*예시 표 s0\/p11 /);

    // 쓰기 — skill 을 대화에 쓴 문서(요청에 .skill 첨부)
    const d2 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '빌려쓰기.hwpx');
    const D2 = `/api/docs/${d2.id}`;
    const s2 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '가상B 서식으로 써 줘', mode: 'edit', route: 'queue', skills: [mine.id] } });
    const rid2 = s2.thread.turns.at(-1).rid;
    const atts = await A(`${D2}/attachments`); const skAid = String((Array.isArray(atts) ? atts : atts.attachments).find((a) => /\.skill$/.test(a.name)).aid);
    await call('task', { doc_id: d2.id, request_id: rid2 });
    const e1 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'styles', import: { attachment_id: skAid, resource: 'agency/example.hwpx' }, apply_now: true }] }));
    assert.ok(!e1.failed?.length, JSON.stringify(e1));
    const e2 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
      { op: 'skeleton', after: 's0/p0', attachment_id: skAid, name: '머리 띠', edits: [{ table: 0, ops: [{ op: 'look', look: { name: '일정 표' } }] }] },
      { op: 'insert', after: 's0/p0', paragraphs: [
        { text: '사업 개요', style: '가상B 1수준', format: { char: { sizePt: 30, font: '굴림' }, paragraph: { align: 'CENTER', lineSpacing: { type: 'PERCENT', value: 300 } } } },
        { runs: [{ text: '대상 ' }, { text: '확대', char: { bold: true } }], style: '가상B 3수준', format: { char: { sizePt: 12 }, paragraph: { pageBreakBefore: true } } },
      ] },
    ] }));
    assert.ok(!e2.failed?.length, JSON.stringify(e2));
    assert.match(JSON.stringify(e2.notes || []), /참고\(빌려쓰기\): 역할 스타일 「가상B 1수준」·「가상B 3수준」 위에 서식 5개를 따로 적었습니다/, JSON.stringify(e2));
    const pending = (await A(`${D2}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
    assert.match(JSON.stringify(pending), /"sizePt":30/, 'AI 가 적은 값은 그대로 제안에 남는다(서버가 빼지 않는다)');
    for (const p of pending) { const r = await A.res(`${D2}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(r.status, 200, `#${p.pid} ${JSON.stringify(r.data)}`); }
    const doc2 = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
    const head = doc2.paragraphs({ nested: false }).find((p) => p.text === '사업 개요');
    const hf = inspectFormatting(doc2, head.ref);
    assert.equal(hf.runs[0].char.sizePt, 30, 'AI 가 정한 크기(30pt) 그대로 — 서버가 관여하지 않는다');
    assert.equal(hf.paragraph.align, 'CENTER');
    const third = doc2.paragraphs({ nested: false }).find((p) => p.text === '대상 확대');
    const tf = inspectFormatting(doc2, third.ref);
    assert.ok(tf.runs.some((r) => r.char.bold && r.text.includes('확대')), 'runs 굵게는 남는다');
    assert.ok(tf.runs.every((r) => r.char.sizePt === 12), 'AI 가 적은 12pt 그대로(스타일 13pt 위)');
    assert.equal(forcedPageBreak(doc2, third.ref), true, '새 쪽은 남는다');
    assert.equal(doc2.tables().length, 1, '뼈대 표(edits 의 look 이름이 풀려 반영됨)');

    // skill 없는 문서: style + format 은 지금 그대로(빌려쓰기 안 함)
    const d3 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '일반.hwpx');
    const e3 = json(await call('edit', { doc_id: d3.id, ops: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '일반 문서', style: '바탕글', format: { char: { sizePt: 20 } } }] }] }));
    assert.ok(!e3.failed?.length, JSON.stringify(e3));
    assert.doesNotMatch(JSON.stringify(e3.notes || []), /빌려쓰기/);
    assert.match(JSON.stringify(await A(`/api/docs/${d3.id}/proposals`)), /"sizePt":20/);
  } finally {
    for (const c of clients) await c.close().catch(() => {});
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
