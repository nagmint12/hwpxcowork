// 기관 서식 매크로 재설계(2026-12-04 사용자 지시 — 'XML 뼈대별로 매크로', server/agency-macros.js deriveMacros·restyledTableFragment, server/chat.js).
//  ① 엔진: 있는 표에 꼴 입히기(keepGrid) — 줄·칸·병합·칸 글 그대로, 선·배경·칸 안 여백(padding_mm)만 바뀐다
//  ② 임시 서버(빈 포트·임시 data·모의 AI): 뼈대로 배운 skill → 단추 목록(뼈대마다 + 꼴 단추) · 뼈대 조각 · 꼴 입히기 경로 · 문서 지정 · 매크로만 담은 묶음 · table_edit look
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { applyTableLook, extractTableLook } from '../engine/agency/table-look.js';
import { readBorderFill, tableGeometry } from '../engine/table-edit.js';
import { setAgencySkill } from '../server/agency-flag.js';

const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };
const grid = (t) => ({ rows: t.rows, cols: t.cols, cells: t.cells.map((c) => [c.row, c.col, c.rowSpan || 1, c.colSpan || 1, c.text]) });
const fillsOf = (doc, key) => {
  const { sec, t } = doc._tableTarget(key);
  return [...sec.xml.slice(t.start, t.end).matchAll(/<hp:tc\b[^>]*borderFillIDRef="(\d+)"/g)].map((m) => readBorderFill(doc.header, m[1]));
};
const LINE = 'SOLID 0.5 #FF0000';
const LOOK = { kind: 'grid', cols: 1, header_rows: 1,
  header: [{ cells: [{ lines: { left: LINE, right: LINE, top: LINE, bottom: LINE }, fill: '#00FF00', padding_mm: { left: 3, right: 3, top: 1, bottom: 1 } }] }],
  body: { cells: [{ lines: { left: LINE, right: LINE, top: LINE, bottom: LINE }, fill: '#0000FF', padding_mm: { left: 2, right: 2, top: 0.5, bottom: 0.5 } }] } };

test('엔진: 있는 표에 꼴 입히기(keepGrid) — 줄·칸·글 그대로, 선·배경·칸 안 여백만 · 꼴 뽑기가 여백을 읽는다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const before = grid(doc.tables().find((t) => t.key === 's0/p13#t0'));
  applyTableLook(doc, 's0/p13#t0', LOOK, { keepGrid: true });
  const after = loadDoc(saveDoc(doc));
  assert.deepEqual(grid(after.tables().find((t) => t.key === 's0/p13#t0')), before, '줄·칸·병합·칸 글 그대로');
  const fills = fillsOf(after, 's0/p13#t0');
  assert.deepEqual(fills.slice(0, 3).map((f) => f.fill), ['#00FF00', '#00FF00', '#00FF00'], '머리행 배경');
  assert.deepEqual([...new Set(fills.slice(3).map((f) => f.fill))], ['#0000FF'], '본문 배경');
  assert.equal(fills[0].sides.top.color, '#FF0000');
  const { sec, t } = after._tableTarget('s0/p13#t0');
  const xml = sec.xml.slice(t.start, t.end);
  assert.equal((xml.match(/hasMargin="1"/g) || []).length, 12, '칸마다 자기 여백');
  assert.match(xml, /<hp:cellMargin left="850" right="850" top="283" bottom="283"\/>/, '머리행 여백 3·1mm');
  const back = extractTableLook(after, 's0/p13#t0', {});
  assert.deepEqual(back.header[0].cells[0].padding_mm, { left: 2.999, right: 2.999, top: 0.998, bottom: 0.998 }, '뽑은 꼴의 칸 안 여백(mm)');
});

// [hwpx-cowork] 2026-12-04 실제 Chromium 확인에서: 3열 일정표 꼴을 6열 담당 부서 표에 입히면 칸 넷이 7.1mm·줄이 32.6mm 가 됐다.
// 열 수가 같은 꼴만 너비·줄 높이까지, 다른 꼴은 선·배경·여백·칸 글 모양만
test('엔진: 있는 표에 꼴 입히기 — 열 수가 같으면 너비·줄 높이까지, 다르면 그 표의 너비·줄 높이 그대로', () => {
  const mm = (hu) => Math.round(hu / 283.465 * 10) / 10;
  const geo = (doc) => { const { sec, t } = doc._tableTarget('s0/p13#t0'); const g = tableGeometry(sec.xml.slice(t.start, t.end)); return { colW: g.colW.map(mm), rowH: g.rowH.map(mm) }; };
  const cell = (fill) => ({ lines: { left: LINE, right: LINE, top: LINE, bottom: LINE }, fill });
  const look = (cols, widths) => ({ kind: 'grid', cols, header_rows: 1, col_widths_mm: widths,
    header: [{ height_mm: 8, cells: Array.from({ length: cols }, () => cell('#00FF00')) }], body: { height_mm: 30, cells: Array.from({ length: cols }, () => cell('#0000FF')) } });
  const base = loadDoc(makeAgency('A').bytes);
  const before = geo(base);
  assert.equal(before.colW.length, 3, '시험 표 = 3열');
  // 같은 3열 꼴 → 너비·높이까지
  const same = loadDoc(makeAgency('A').bytes);
  applyTableLook(same, 's0/p13#t0', look(3, [20, 30, 100]), { keepGrid: true });
  const g1 = geo(loadDoc(saveDoc(same)));
  assert.deepEqual(g1.colW, [20, 30, 100], '같은 열 수 → 꼴 너비');
  assert.deepEqual(g1.rowH, [8, ...Array(before.rowH.length - 1).fill(30)], '같은 열 수 → 꼴 줄 높이');
  // 2열·6열 꼴 → 너비·높이 그대로, 배경은 입힘
  for (const n of [2, 6]) {
    const other = loadDoc(makeAgency('A').bytes);
    applyTableLook(other, 's0/p13#t0', look(n, Array(n).fill(150 / n)), { keepGrid: true });
    const back = loadDoc(saveDoc(other));
    assert.deepEqual(geo(back), before, `${n}열 꼴 → 그 표의 너비·줄 높이 그대로`);
    const fills = fillsOf(back, 's0/p13#t0');
    assert.deepEqual([...new Set(fills.slice(3).map((f) => f.fill))], ['#0000FF'], `${n}열 꼴 → 본문 배경은 입힘`);
  }
});

test('임시 서버: 뼈대 = 매크로 단추 · 뼈대 조각 · 꼴 입히기 · 문서 지정 · 매크로만 묶음 · table_edit look', { timeout: 240000 }, async () => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-macros2-'));
  const clients = [];
  try {
    const A = srv.api('a');
    const exBytes = makeAgency('A').bytes;
    const exFile = path.join(tmp, 'agency-a.hwpx'); fs.writeFileSync(exFile, exBytes);
    const client = new Client({ name: 'agency-macros2', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const d1 = await uploadDoc(srv.base, srv.tokens.a, exFile);
    const learn = async (text, op) => {
      const s = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text, mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
      const rid = s.thread.turns.at(-1).rid;
      await call('task', { doc_id: d1.id, request_id: rid });
      const out = json(await call('edit', { doc_id: d1.id, request_id: rid, expected_attempt: 1, ops: [op] }));
      assert.ok(!out.failed?.length, JSON.stringify(out));
      return out;
    };
    const saved = await learn('기관 서식 skill 을 만들어 줘', { op: 'skill_save', name: '가상A 매크로', instructions: '## 톤앤매너\n- 개조식',
      skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞 — 로고와 보고서 제목' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }],
      tables: [{ name: '자료 표', from: 's0/p13' }] });
    const list = (await A('/api/chat/skills')).skills;
    const k = list.find((x) => x.name === '가상A 매크로');
    // [hwpx-cowork] 2026-12-04 표 단추 하나(사용자 지시 — 표 밖이면 만들기, 표 안이면 꼴 입히기): 표만 든 뼈대(제목 상자·자료 표)는 표 단추(source skeleton,
    // 만들기 = 뼈대 그대로), 배운 꼴은 표 단추(source look, 만들기 = 예시 사본의 그 표 — 자료 표는 머리행 + 빈 2줄)
    assert.deepEqual(k.macros.map((m) => [m.name, m.kind, m.source || null, m.insert || null]), [
      ['제목 상자', 'table', 'skeleton', 'skeleton'], ['자료 표', 'table', 'skeleton', 'skeleton'], ['자료 표 (표)', 'table', 'look', 'table'],
      // [hwpx-cowork] 2026-12-04 예시의 용지·여백(구역마다) 단추 — 가상기관 A 는 쪽 번호가 없어 용지만
      ['구역 1 용지·여백', 'page_setup', null, null]], '단추 차례: 표만 든 뼈대 → 배운 꼴 → 용지·쪽 번호');
    assert.ok(JSON.stringify(saved).includes('자료 표 (표)'), '저장 응답에도 단추');
    assert.equal(k.macros[0].use, '문서 맨 앞 — 로고와 보고서 제목 — 표 안에서 누르면 이 꼴을 입히고, 표 밖에서 누르면 이 표를 새로 만듭니다');
    // 표 밖 = 만들기(?create=1): 뼈대 조각(붙여넣기용 HWPX)
    assert.deepEqual(await A(`/api/chat/skills/${k.id}/macros/0?version=${k.version}`), { kind: 'table', source: 'skeleton', insert: 'skeleton' }, 'create 없이는 단추 정보만');
    const r0 = await A.res(`/api/chat/skills/${k.id}/macros/0?version=${k.version}&create=1`);
    assert.equal(r0.status, 200);
    const frag = loadDoc(Buffer.from(r0.data));
    assert.deepEqual(frag.tables().map((t) => t.key), ['s0/p0#t0'], '조각의 첫 문단(구역 정의와 합친 문단)에 제목 상자 표');
    assert.equal(frag.figures().length, 1, '로고 그림도 함께');
    assert.deepEqual(await A(`/api/chat/skills/${k.id}/macros/2?version=${k.version}`), { kind: 'table', source: 'look', insert: 'table' });
    // 배운 자료 표(grid) 만들기 = 예시 사본의 그 표에서 머리행 + 빈 본문 2줄(예시의 지난 수치는 옮기지 않는다)
    const rc = await A.res(`/api/chat/skills/${k.id}/macros/2?version=${k.version}&create=1`);
    assert.equal(rc.status, 200, String(rc.data));
    const made = loadDoc(Buffer.from(rc.data)).tables();
    assert.equal(made.length, 1, '표 하나');
    const exT = loadDoc(exBytes).tables()[1];
    assert.equal(made[0].rows, 3, '머리행 1 + 빈 본문 2줄');
    assert.deepEqual(made[0].cells.filter((c) => c.row === 0).map((c) => c.text), exT.cells.filter((c) => c.row === 0).map((c) => c.text), '머리행 글은 예시 그대로');
    assert.ok(made[0].cells.filter((c) => c.row > 0).every((c) => !String(c.text || '').trim()), '본문 칸은 비움');
    assert.equal(made[0].cols, exT.cols);
    // 비운 본문 줄 = 예시 본문 줄 가운데 가장 낮은 높이(예시 줄 높이는 글 양으로 늘어난 값이라 그대로 옮기지 않는다)
    const hOf = (d, key) => { const { sec, t } = d._tableTarget(key); return tableGeometry(sec.xml.slice(t.start, t.end)).rowH; };
    const exH = hOf(loadDoc(exBytes), exT.key); const mdH = hOf(loadDoc(Buffer.from(rc.data)), made[0].key);
    const minBody = Math.min(...exH.slice(1));
    assert.ok(mdH.slice(1).every((h) => Math.abs(h - minBody) <= 3), `본문 줄 높이 ${mdH} ≈ 예시 본문 최소 ${minBody}`);
    assert.equal(mdH[0], exH[0], '머리행 높이는 예시 그대로');
    assert.equal((await A.res(`/api/chat/skills/${k.id}/macros/0?version=${k.version - 1}`)).status, 409, '판이 바뀌면 다시 열게');
    // 꼴 입히기: 지금 문서 바이트 + 표 열쇠 → 꼴을 입힌 표 하나짜리 조각, 칸 글·격자 그대로
    const ap = await A.res(`/api/chat/skills/${k.id}/macros/2/apply?version=${k.version}&table=${encodeURIComponent('s0/p13#t0')}`, { method: 'POST', body: exBytes });
    assert.equal(ap.status, 200, String(ap.data));
    const restyled = loadDoc(Buffer.from(ap.data));
    assert.equal(restyled.tables().length, 1);
    assert.deepEqual(grid(restyled.tables()[0]).cells.map((c) => c[4]), grid(loadDoc(exBytes).tables()[1]).cells.map((c) => c[4]), '칸 글 그대로');
    // 표 단추(뼈대 표)도 표 안이면 꼴 입히기
    assert.equal((await A.res(`/api/chat/skills/${k.id}/macros/1/apply?version=${k.version}&table=${encodeURIComponent('s0/p13#t0')}`, { method: 'POST', body: exBytes })).status, 200, '뼈대 표 단추도 표에 입힌다');
    const bad = await A.res(`/api/chat/skills/${k.id}/macros/3/apply?version=${k.version}&table=s0/p13%23t0`, { method: 'POST', body: exBytes });
    assert.equal(bad.status, 400, '용지 단추는 표에 입히지 않는다');
    // 문서 지정 → 그 문서의 AI 작업 탭 요청에 skill 묶음·지침이 실린다
    const d2 = await uploadDoc(srv.base, srv.tokens.a, exFile, '새 보고서.hwpx');
    // [hwpx-cowork] 2026-12-21 INT4 — 12-20 서식묶음 반영부터 응답에 standard(표준서식 서식묶음 지정 여부 — server/chat.js docAgencySkill)가 함께 온다
    assert.deepEqual(await A(`/api/docs/${d2.id}/agency-skill`), { skill: null, standard: false });
    const put = await A(`/api/docs/${d2.id}/agency-skill`, { method: 'PUT', body: { sid: k.id } });
    assert.deepEqual(put.skill, { id: k.id, name: '가상A 매크로', version: k.version });
    const rq = await A(`/api/docs/${d2.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '보고서를 써 줘', target: { scope: 'document' }, route: 'queue' } });
    const rid2 = rq.request.rid;
    const reqs = await A(`/api/docs/${d2.id}/requests`);
    const r2 = (reqs.requests || reqs).find((x) => x.rid === rid2);
    assert.equal((r2.attachments || []).length, 1, '지정한 skill 묶음이 첨부로');
    const t2 = textOf(await call('task', { doc_id: d2.id, request_id: rid2 }));
    assert.match(t2, /제목 상자/, '요청 내용에 skill 지침(뼈대 절)');
    // AI: 문서에 지정된 skill 이면 skeleton·look 의 attachment_id 를 생략해도 된다 — table_edit look 으로 있는 표에 꼴
    const lk = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'table_edit', table: 's0/p13#t0', ops: [{ op: 'look', look: { name: '자료 표' } }] }] }));
    assert.ok(!lk.failed?.length, JSON.stringify(lk));
    const D2 = `/api/docs/${d2.id}`;
    const pend = (await A(`${D2}/proposals`)).filter((x) => x.status === 'pending');
    assert.equal(pend.length, 1);
    assert.equal((await A.res(`${D2}/proposals/${pend[0].pid}/apply`, { method: 'POST', body: {} })).status, 200);
    const doc2 = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
    assert.deepEqual(grid(doc2.tables()[1]), grid(loadDoc(exBytes).tables()[1]), '줄·칸·글 그대로');
    // 해제
    assert.deepEqual((await A(`/api/docs/${d2.id}/agency-skill`, { method: 'PUT', body: { sid: null } })).skill, null);
    // 매크로만 담은 묶음: 지침 없이 저장 → 목록에 macrosOnly + 단추, 문서에 지정할 수 있다
    const mo = await learn('뼈대만 매크로로 저장해 줘', { op: 'skill_save', name: '가상A 단추', macros_only: true, skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }] });
    assert.match(JSON.stringify(mo), /macros_only/);
    const m2 = (await A('/api/chat/skills')).skills.find((x) => x.name === '가상A 단추');
    assert.equal(m2.macrosOnly, true);
    assert.deepEqual(m2.macros.map((m) => m.kind), ['table', 'page_setup'], '매크로만 묶음도 예시의 용지 단추(12-04) · 표만 든 뼈대 = 표 단추 하나');
    assert.equal((await A(`/api/docs/${d2.id}/agency-skill`, { method: 'PUT', body: { sid: m2.id } })).skill.macrosOnly, true);
  } finally {
    for (const c of clients) { try { await c.close(); } catch { /* 닫힘 */ } }
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('꺼짐: 문서 지정·꼴 입히기 경로가 없다', { timeout: 60000 }, async () => {
  setAgencySkill(false);
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a');
    assert.equal((await A.res('/api/docs/x/agency-skill')).status, 404);
    assert.equal((await A.res('/api/chat/skills/k1/macros/0/apply?version=1', { method: 'POST', body: Buffer.from('x') })).status, 404);
  } finally { await srv.stop(); }
});
