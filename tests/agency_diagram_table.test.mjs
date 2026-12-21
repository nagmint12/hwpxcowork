// 도식 표(engine/agency/diagram-table.js — 2026-12-14 사용자 지시 '한/글 문서에서 표는 칸 테두리를 칠하거나 비워 다이어그램으로 쓰기도 한다.
// 학습 때 도식 표라는 것을 skill 에 남기고, 쓰는 AI 는 표 기능으로 새 도식 표를 그리거나 그림으로 낸다').
//   · 도식 꼴(격자·상자·연결선·틀) → 새 표(칸 글·병합·고정 꼴) → 다시 도식 꼴: 상자·선·틀이 그대로
//   · 도식 표 가려내기: 도식 꼴로 그린 표는 도식, 보통 자료 표는 아니다
//   · 잘못된 꼴의 오류 글에 자리(boxes[i]·lines[j])와 받은 값
//   · edit 의 table {diagram}(기관 서식 켬)은 서버가 rows·merges·look 으로 푼다, 기관 서식 끔이면 받지 않는다
//   · 문서 틀의 이름표 「도식 표 R×C」·SKILL.md 의 도식 표 줄·안내(read view='guide' id='diagram')
//   · 문서에 있는 도식 표 읽기 read(view='diagram') — 목록·그 표의 도식 꼴·다시 그리기(table {diagram} + delete_paragraphs)·dry_run 사본·첨부 문서의 표
//   · 빈 줄(gaps, 2026-12-15) — 상자 없는 줄의 자리·높이·위아래 상자, 안쪽 세로 연결선이 지나는지(표 둘레 변은 세지 않음)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDoc, makeAgency, saveDoc } from './helpers/agency-fixtures.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { diagramTable, diagramOf, diagramStats, diagramTables, diagramOutline, diagramSummary, diagramGaps } from '../engine/agency/diagram-table.js';
import { applyTableLook } from '../engine/agency/table-look.js';
import { buildFrame, frameLines } from '../engine/agency/frame.js';
import { parseOps, prepareOps, diagramGuide, viewBreaks } from '../server/mcp2/ops.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));

// 위 1 · 아래 3 조직도 + 단계 틀 + 화살표(안내 글의 예와 같은 격자)
const ORG = {
  cols_mm: [22.5, 22.5, 7.5, 22.5, 22.5, 7.5, 22.5, 22.5], rows_mm: [10, 4, 4, 10, 8, 10],
  boxes: [
    { at: 'r0c3:r0c4', text: '총괄 기관', fill: '#DFE6F7', char: { bold: true } },
    { at: 'r3c0:r3c1', text: '참여 기관 1' }, { at: 'r3c3:r3c4', text: '참여 기관 2' }, { at: 'r3c6:r3c7', text: '참여 기관 3' },
    { at: 'r4c3:r4c4', text: '▼', line: 'NONE' },
    { at: 'r5c0:r5c7', text: '성과 확산\n우수 사례 공유', align: 'LEFT', lines: { top: 'SOLID 0.5 #000000' } },
  ],
  lines: [{ v: 4, rows: [1, 1] }, { h: 2, cols: [1, 6] }, { v: 1, rows: [2, 2] }, { v: 4, rows: [2, 2] }, { v: 7, rows: [2, 2] }],
  frames: [{ at: 'r0c0:r3c7', line: 'SOLID 0.5 #000000' }],
};

function drawn(spec, doc = blank(), after = 0) {
  const made = diagramTable(spec);
  // 2026-12-20 칸 글은 MCP 길과 같은 뜻으로(줄바꿈 = 칸 안 문단 나눔, ⏎ = 문단 안 줄바꿈 — server/mcp2/ops.js viewBreaks 'cell')
  const res = doc.insertTableAfter(0, after, { rows: made.rows.map((r) => r.map((c) => viewBreaks(c, 'cell'))), headerRows: 0 });
  const ops = made.merges.map((s) => { const [row_from, col_from, row_to, col_to] = s.match(/\d+/g).map(Number); return { op: 'merge', range: { row_from, row_to, col_from, col_to } }; });
  if (ops.length) doc.editTable(res.tableKey, ops);
  applyTableLook(doc, res.tableKey, made.look, { headerRows: 0, merges: made.merges });
  return { doc, key: res.tableKey, made };
}

test('도식 꼴 → 새 표 → 도식 꼴: 상자 글·배경·선·연결선·틀이 그대로', () => {
  const { doc, key, made } = drawn(ORG);
  assert.equal(made.size, '6×8'); assert.equal(made.rows[0][3], '총괄 기관'); assert.equal(made.rows[0][4], '');
  assert.deepEqual(made.merges.sort(), ['r0c3:r0c4', 'r3c0:r3c1', 'r3c3:r3c4', 'r3c6:r3c7', 'r4c3:r4c4', 'r5c0:r5c7'].sort());
  const back = diagramOf(doc, key);
  const by = new Map(back.boxes.map((b) => [b.at, b]));
  assert.equal(by.get('r0c3:r0c4').text, '총괄 기관'); assert.equal(by.get('r0c3:r0c4').fill, '#DFE6F7'); assert.equal(by.get('r0c3:r0c4').char?.bold, true);
  // 화살표 상자: 옆 변은 선 없음(위·아래 변은 맞닿은 틀·상자의 선)
  assert.equal(by.get('r4c3:r4c4').lines?.left, 'NONE'); assert.equal(by.get('r4c3:r4c4').lines?.right, 'NONE');
  assert.match(by.get('r5c0:r5c7').text, /성과 확산\n우수 사례 공유/u); assert.equal(by.get('r5c0:r5c7').align, 'LEFT');
  assert.equal(by.get('r5c0:r5c7').lines?.top, 'SOLID 0.5 #000000');
  // 연결선: 세로 토막(위 상자 → 가로선, 가로선 → 아래 상자 셋)과 가로선
  const lineKeys = back.lines.map((l) => (l.v != null ? `v${l.v}:${l.rows}` : `h${l.h}:${l.cols}`));
  for (const k of ['h2:1,6', 'v1:2,2', 'v4:1,2', 'v7:2,2']) assert.ok(lineKeys.includes(k), `${k} 없음 — ${lineKeys.join(' ')}`);
  // 틀: 칸 범위를 두른 0.5mm 선 — 새 표에서는 칸 선이 되므로 다시 읽으면 상자 밖 토막은 연결선(같은 모양)
  const left = back.lines.find((l) => l.v === 0);
  assert.deepEqual(left, { v: 0, rows: [0, 2], line: 'SOLID 0.5 #000000' });
  assert.deepEqual(back.cols_mm.map((w) => Math.round(w * 10) / 10), ORG.cols_mm);
  assert.match(diagramSummary(back), /격자 6×8 · 상자 5 · 화살표 1/u);
  assert.deepEqual(diagramOutline(back).slice(0, 2), ['총괄 기관', '참여 기관 1']);
});

test('빈 줄(gaps) — 상자 없는 줄의 자리·높이·위아래 상자, 안쪽 세로 연결선', () => {
  // 운영 실험(12-14 r5 다시 하기)의 꼴: 머리 · 2mm · 두 상자 · 설명 · 2.5mm 빈 줄 · ▼ — 빈 줄을 남기면 ▼ 칸 윗선이 따로 보였다
  const r5 = { cols_mm: [80, 4, 80], rows_mm: [10, 2, 8, 18, 2.5, 6],
    boxes: [{ at: 'r0c0:r0c2', text: '1. 총괄·조정' }, { at: 'r2c0', text: '보건복지부(총괄)' }, { at: 'r2c2', text: '시·도(조정)' },
      { at: 'r3c0', text: '대상·운영 기준, 배분 원칙 및 성과 정의 마련' }, { at: 'r3c2', text: '권역 거점 지정' }, { at: 'r5c0:r5c2', text: '▼', line: 'NONE' }],
    lines: [{ v: 0, rows: [0, 5] }, { v: 3, rows: [0, 5] }] };
  assert.deepEqual(diagramGaps(r5), [
    'r1 2mm 빈 줄 — 위 「1. 총괄·조정」, 아래 「보건복지부(총괄)」·「시·도(조정)」',
    'r4 2.5mm 빈 줄 — 위 「대상·운영 기준, 배분 …」·「권역 거점 지정」, 아래 「▼」',
  ], '표 둘레 세로 변(v 0·3)은 연결선으로 세지 않는다');
  // 이어진 빈 줄은 한 덩이, 안쪽 세로 연결선이 지나면 그 사실도
  assert.deepEqual(diagramGaps(ORG), ['r1~r2 8mm 빈 줄 — 위 「총괄 기관」, 아래 「참여 기관 1」·「참여 기관 2」·「참여 기관 3」 · 세로 연결선이 지난다']);
  assert.deepEqual(diagramGaps({ ...ORG, rows_mm: [10, 4, 4, 10, 8, 10, 5] }).at(-1), 'r6 5mm 빈 줄 — 위 「성과 확산 우수 사례 공유」, 아래 표 맨 아래');
  assert.deepEqual(diagramGaps({ cols_mm: [10], rows_mm: [10], boxes: [{ at: 'r0c0', text: 'a' }] }), []);
  // 다시 그린 표를 읽어도 같은 빈 줄(읽기 → 다시 그리기 짝)
  const { doc, key } = drawn(ORG);
  assert.deepEqual(diagramGaps(diagramOf(doc, key)), diagramGaps(ORG));
  assert.match(diagramGuide(), /빈 줄\(상자 없는 줄\)은 위아래 상자를 띄우는 간격이다/u);
});

test('도식 표 가려내기 — 도식 꼴로 그린 표는 도식, 보통 자료 표는 아니다', () => {
  const { doc, key } = drawn(ORG);
  const st = diagramStats(doc, key);
  assert.equal(st.diagram, true, JSON.stringify(st));
  const data = blank();
  const res = data.insertTableAfter(0, 0, { rows: [['구분', '2024', '2025'], ['예산', '10', '12'], ['인원', '3', '4'], ['과제', '5', '6']], headerRows: 1 });
  assert.equal(diagramStats(data, res.tableKey).diagram, false);
  assert.equal(diagramTables(data).length, 0);
  assert.equal(diagramTables(doc).length, 1);
});

test('잘못된 도식 꼴 — 자리와 받은 값을 싣는 오류', () => {
  const bad = (patch, re) => assert.throws(() => diagramTable({ ...ORG, ...patch }), (e) => e.code === 'TABLE_DIAGRAM' && re.test(e.message));
  bad({ boxes: [{ at: 'r0c0:r1c1', text: 'a' }, { at: 'r1c1', text: 'b' }] }, /boxes\[1\].*boxes\[0\].*겹칩니다/u);
  bad({ boxes: [{ at: 'r9c0', text: 'a' }] }, /boxes\[0\]\.at r9c0: 격자 밖/u);
  bad({ boxes: [{ at: 'r0c0:r1c3', text: 'a' }], lines: [{ v: 2, rows: [0, 1] }] }, /lines\[0\].*상자 boxes\[0\].*안을 지납니다/u);
  bad({ lines: [{ v: 3 }] }, /lines\[0\]\.rows/u);
  bad({ boxes: [{ at: 'r0c0', text: 'a', line: 'thick' }] }, /boxes\[0\]\.line.*'SOLID 0\.12 #000000'/u);
  bad({ cols_mm: [] }, /cols_mm/u);
  bad({ cols_mm: [1e9, 30] }, /cols_mm.*600 이하/u);
  bad({ boxes: [{ at: 'r0c0', text: { a: 1 } }] }, /boxes\[0\]\.text: 글\(문자열\)/u);
  bad({ boxes: [{ at: 'r0c0', text: 'a', style: { a: 1 } }] }, /boxes\[0\]\.style/u);
  bad({ lines: [{ h: 1, v: 1, cols: [0, 1], rows: [0, 1] }] }, /lines\[0\]: h\(가로선\)와 v\(세로선\) 가운데 하나만/u);
  bad({ lines: 'x' }, /diagram\.lines: 배열이 필요합니다/u);
});

test('edit 의 table {diagram} — 기관 서식 켬: 서버가 rows·merges·look 으로 푼다, rows 를 함께 주면 거절, 끔이면 받지 않는다', () => {
  const prev = setAgencySkill(true);
  try {
    const { ok, errors } = parseOps([{ op: 'table', after: 's0/p0', diagram: ORG, caption: '추진 체계' }]);
    assert.deepEqual(errors, []);
    const op = ok[0].op;
    assert.equal(op.rows.length, 6); assert.equal(op.rows[0].length, 8); assert.equal(op.header_rows, 0);
    assert.equal(op.look.kind, 'fixed'); assert.equal(op.look.cells.length, 6); assert.ok(op.merges.includes('r5c0:r5c7'));
    assert.equal(op.caption, '추진 체계'); assert.equal('diagram' in op, false);
    const both = parseOps([{ op: 'table', after: 's0/p0', diagram: ORG, rows: [['a']] }]);
    assert.match(both.errors[0].error, /diagram 을 주면 rows 는 주지 않는다/u);
    const wrong = parseOps([{ op: 'table', after: 's0/p0', diagram: { ...ORG, boxes: [{ at: 'r99c0', text: 'x' }] } }]);
    assert.match(wrong.errors[0].error, /ops\[0\]\.diagram\.boxes\[0\]\.at r99c0: 격자 밖/u);
    // 상자 꼴 값의 오류는 표 꼴 검사에서 — 그 상자 자리로
    const badFill = parseOps([{ op: 'table', after: 's0/p0', diagram: { ...ORG, boxes: [ORG.boxes[0], { ...ORG.boxes[1], fill: 'blue' }] } }]);
    assert.match(badFill.errors[0].error, /ops\[0\]\.diagram\.boxes\[1\]\.fill: /u);
  } finally { setAgencySkill(prev); }
  const prevOff = setAgencySkill(false);
  try {
    const off = parseOps([{ op: 'table', after: 's0/p0', diagram: ORG }]);
    assert.equal(off.ok.length, 0); assert.ok(off.errors.length);
  } finally { setAgencySkill(prevOff); }
});

test('문서 틀 — 도식 표의 이름표 「도식 표 R×C」 · 영역의 diagrams · SKILL.md 의 도식 표 줄 · 안내', () => {
  const { doc } = drawn(ORG);
  const frame = buildFrame(doc, { roles: [] });
  const region = frame.regions.find((r) => r.diagrams?.length);
  assert.ok(region, JSON.stringify(frame.regions.map((r) => r.levels)));
  assert.ok(region.levels.some((l) => l.role === '도식 표 6×8'), JSON.stringify(region.levels));
  assert.equal(region.diagrams[0].size, '6×8'); assert.deepEqual(region.diagrams[0].outline.slice(0, 1), ['총괄 기관']);
  const lines = frameLines(frame);
  assert.ok(lines.some((l) => /도식 표\(칸 테두리로 그린 상자·연결선/u.test(l) && /6×8/u.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /1수준 「도식 표 6×8」|0수준 「도식 표 6×8」/u.test(l)), lines.join('\n'));
  const g = diagramGuide();
  assert.match(g, /diagram:\{cols_mm/u); assert.match(g, /그림\(figure svg\)으로 내도 된다/u);
});

test('서버 — 도식 표가 든 예시로 학습 → SKILL.md·요청 내용·영역 읽기에 도식 표와 꼴 → table {diagram} 으로 새 도식 표를 내고 반영', async () => {
  // 예시: 가상A 서식 + 끝에 '추진 체계' 제목과 도식 표
  const ex = loadDoc(makeAgency('A').bytes);
  ex.insertParagraphAfter(0, 13, '□ 추진 체계');
  drawn(ORG, ex, 14);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const clients = [];
  try {
    const A = srv.api('a');
    const up = await uploadDoc(srv.base, srv.tokens.a, saveDoc(ex), '가상A 도식 예시.hwpx');
    const m = await connectV3(srv, 'a', { agent: '시험', session: 'diagramTest1' }); clients.push(m);
    const draft = await m.read(up.id, { view: 'skill_draft' });
    assert.ok(draft.candidates.frame.some((r) => r.diagrams?.some((d) => /^도식 표 s0\/p15 6×8 — 상자/u.test(d))), JSON.stringify(draft.candidates.frame));
    const regions = [{ from: 's0/p0', name: '머리 상자' }, { from: 's0/p2', name: '본문 묶음' }, { from: 's0/p11', name: '향후 계획과 표' }, { from: 's0/p14', name: '추진 체계', note: '총괄 기관 아래 참여 기관들 — 기관 수는 주제에 따라' }];
    const saved = await m.edit(up.id, [{ op: 'skill_save', name: '가상A 도식', instructions: '## 톤앤매너\n- 개조식', frame: { regions },
      styles: [{ name: '가상A 도식 1수준', from: 's0/p2' }, { name: '가상A 도식 2수준', from: 's0/p3' }, { name: '가상A 도식 3수준', from: 's0/p4' }, { name: '가상A 도식 참고', from: 's0/p5' }] }]);
    const rec = saved.skills[0];
    assert.equal(rec.saved, true, JSON.stringify(saved).slice(0, 600));
    const sid = rec.skill.id;
    const skill = await A(`/api/chat/skills/${sid}`);
    assert.match(skill.instructions, /도식 표\(칸 테두리로 그린 상자·연결선 — 상자 글은 예시 글\): 영역 4 s0\/p15 6×8 「총괄 기관/u);
    assert.match(skill.instructions, /「추진 체계」 s0\/p14~p15 — 0수준 [^\n]*「도식 표 6×8」/u);

    const doc = await A('/api/library/docs', { method: 'POST', body: { title: '도식 새 문서', space: 'private' } });
    await A(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { sid } });
    const rq = await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '「가상A 도식」 서식으로 추진 체계를 써 줘', target: { scope: 'document' }, route: 'queue' } });
    const rid = rq.request.rid;
    const brief = await m.task(doc.id, rid);
    assert.ok(brief.frame.diagrams?.some((d) => /^영역 4: 도식 표 s0\/p15 6×8/u.test(d)), JSON.stringify(brief.frame.diagrams));
    assert.match(brief.frame.diagram, /① 예시 답변 ops 그대로.*② 새 도식 표 \{op:'table', after, diagram\}.*③ 그림/u);
    const region = await m.read(doc.id, { view: 'frame', id: '4' });
    const spec = region.diagrams?.[0]?.diagram;
    assert.ok(spec, JSON.stringify(region).slice(0, 400));
    assert.equal(region.diagrams[0].size, '6×8'); assert.match(region.diagram_how, /도식 표/u);
    const guide = await m.read(doc.id, { view: 'guide', id: 'diagram' });
    assert.match(JSON.stringify(guide), /diagram:\{cols_mm/u);
    // 상자 글을 바꾸고 참여 기관 3 을 빼서(구조 바꾸기) 새 도식 표로
    const mine = structuredClone(spec);
    mine.boxes = mine.boxes.filter((b) => !/참여 기관 3/u.test(b.text)).map((b) => (b.text === '총괄 기관' ? { ...b, text: '가상 총괄원' } : b));
    mine.lines = mine.lines.filter((l) => !(l.v === 7));
    const out = await m.edit(doc.id, [...brief.frame.setup, { op: 'table', after: brief.frame.setup[0]?.after || 's0/p0', diagram: mine, reason: '추진 체계' }], { rid, attempt: brief.attempt, done: '도식 표로 그렸습니다.' });
    assert.equal(out.failed, undefined, JSON.stringify(out.failed));
    for (const p of (await A(`/api/docs/${doc.id}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await A(`/api/docs/${doc.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    const bytes = Buffer.from(await (await fetch(`${srv.base}/api/docs/${doc.id}/file?kind=working`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
    const got = loadDoc(bytes);
    const found = diagramTables(got);
    assert.equal(found.length, 1, '반영한 문서에 도식 표 하나');
    const back = diagramOf(got, found[0].key);
    assert.ok(back.boxes.some((b) => b.text === '가상 총괄원' && b.fill === '#DFE6F7'));
    assert.ok(!back.boxes.some((b) => /참여 기관 3/u.test(b.text)));

    // [2026-12-14] 문서에 있는 도식 표 읽기 — 운영에서 AI 가 없는 보기(view='diagram'·'table')를 부르고, 상자 하나 옮기기에 칸 번호를 따지느라 오래 걸렸다
    const dl = await m.read(doc.id, { view: 'diagram' });
    assert.equal(dl.tables.length, 1, JSON.stringify(dl));
    assert.ok(dl.tables[0].outline.includes('가상 총괄원'), JSON.stringify(dl.tables[0]));
    const one = await m.read(doc.id, { view: 'diagram', id: dl.tables[0].table });
    assert.equal(one.is_diagram, true);
    assert.equal(one.at, dl.tables[0].at);
    assert.deepEqual(one.diagram, JSON.parse(JSON.stringify(back)), '엔진 diagramOf 와 같은 꼴');
    assert.match(one.how, /delete_paragraphs/u);
    // 빈 줄(gaps) — 엔진 diagramGaps 와 같고, 있을 때만 how 에 그 설명
    const gaps = diagramGaps(one.diagram);
    assert.deepEqual(one.gaps || [], gaps);
    assert.equal(/gaps = 상자 없는 빈 줄/u.test(one.how), gaps.length > 0, one.how);
    assert.equal((await m.read(doc.id, { view: 'diagram', at: one.at })).table, one.table, '표 문단 주소로도');
    // 받은 꼴을 고쳐(빠졌던 참여 기관 자리에 상자 다시) 다시 그리기 — 옛 표 자리에 새 도식 표 하나, dry_run 사본을 같은 보기로
    const redraw = structuredClone(one.diagram);
    redraw.boxes.push({ at: 'r3c6:r3c7', text: '가상 협력원' });
    redraw.lines.push({ v: 7, rows: [2, 2] });
    const dry = await m.edit(doc.id, [{ op: 'table', after: one.at, diagram: redraw }, { op: 'delete_paragraphs', at: one.at }], { dryRun: true });
    assert.ok(dry.dry_run_id && !dry.failed, JSON.stringify(dry).slice(0, 600));
    const seen = await m.read(doc.id, { view: 'diagram', dry_run_id: dry.dry_run_id });
    assert.equal(seen.source?.dry_run_id, dry.dry_run_id);
    assert.equal(seen.tables.length, 1, '옛 표는 지워지고 새 도식 표 하나: ' + JSON.stringify(seen.tables));
    assert.ok(seen.tables[0].outline.includes('가상 협력원') && seen.tables[0].outline.includes('가상 총괄원'), JSON.stringify(seen.tables[0]));
    assert.equal(seen.tables[0].at, one.at, '옛 표 자리');
    const seenOne = await m.read(doc.id, { view: 'diagram', id: dry.dry_run_id, at: seen.tables[0].table });
    assert.ok(seenOne.diagram.boxes.some((b) => b.at === 'r3c6:r3c7' && b.text === '가상 협력원'), JSON.stringify(seenOne.diagram.boxes));
    // 표가 없는 문단은 자리와 가까운 표를 싣는 오류
    await assert.rejects(m.read(doc.id, { view: 'diagram', id: 's0/p0' }), (e) => e.code === 'NO_TABLE' && /가까운 표|표가 없습니다/u.test(e.message));
    // 첨부한 예시 문서의 표(id = 첨부, at = 그 표)
    const att = await A(`/api/docs/${doc.id}/attachments`, { method: 'POST', body: saveDoc(ex), headers: { 'x-file-name': 'diagram-example.hwpx' } });
    const aid = att.aid || att.attachment?.aid;
    const al = await m.read(doc.id, { view: 'diagram', id: aid });
    assert.equal(al.source?.attachment, aid); assert.equal(al.tables.length, 1);
    const ao = await m.read(doc.id, { view: 'diagram', id: aid, at: al.tables[0].table });
    assert.equal(ao.summary, diagramSummary(diagramOf(ex, diagramTables(ex)[0].key)));
    // 칸 주소로도 그 표, dry_run 사본과 첨부를 함께 주면 읽는 길을 알린다(검증 지적)
    assert.equal((await m.read(doc.id, { view: 'diagram', at: { table: one.table, row: 0, col: 0 } })).table, one.table);
    await assert.rejects(m.read(doc.id, { view: 'diagram', id: aid, dry_run_id: dry.dry_run_id }), (e) => e.code === 'BAD_ARGS' && /id 만으로/u.test(e.message));
  } finally {
    for (const c of clients) await c.close?.();
    await srv.stop();
  }
});

// [2026-12-15] 칸 안 새 도식 표 — 사용자 지시 '칸 안에 새 도식 표를 거절할 이유는 없다 — 표 안의 표 안의 표에서도, 가능한 환경에서는 모두'.
// 예전: prepareOps 가 칸 안 새 표의 look·edits 를 거절해(Codex 실험 mxnfa1bnbd9e2c 첫 dry_run) 옛 표를 줄 넣기·병합으로 7번 고쳐 그렸다.
const SMALL = { cols_mm: [18, 18], rows_mm: [8, 6], boxes: [{ at: 'r0c0', text: '가', fill: '#DFE6F7', char: { bold: true } }, { at: 'r1c1', text: '나' }], lines: [] };
const cellDiagram = (doc, after, diagram, extra = {}) => {
  const p = parseOps([{ op: 'table', after, diagram, ...extra }]);
  assert.deepEqual(p.errors, []);
  const out = prepareOps(doc, p.ok);
  assert.deepEqual(out.errors, [], JSON.stringify(out.errors));
  const input = out.steps.flatMap((x) => x.items || [])[0].input;
  assert.equal(input.type, 'table_edit');
  return { input, notes: out.notes.map((n) => n.note) };
};
const nestedKeys = (doc) => doc.tables().map((t) => t.key);

test('칸 안 새 도식 표 — 표 안의 표 안의 표까지: 꼴·병합·연결선·뒤 고치기(edits)가 본문 도식 표와 같고, 되돌리기는 바깥 표째', () => {
  const prev = setAgencySkill(true);
  try {
    const doc = blank();
    const outer = doc.insertTableAfter(0, 0, { rows: [['바깥 칸']], headerRows: 0 }).tableKey;
    const cell0 = doc.tables().find((t) => t.key === outer).cells[0].refs[0];
    // 2단: 본문 표 칸 안에 ORG 도식 표 — 본문에 그린 같은 도식과 도식 꼴이 같다
    const a = cellDiagram(doc, cell0, ORG);
    const te = a.input.tableEdit;
    assert.equal(te.ops[0].op, 'cell_paragraphs');
    const t2 = te.ops[0].paragraphs.find((e) => e.table).table;
    assert.equal(t2.look.kind, 'fixed'); assert.equal(t2.headerRows, 0); assert.ok(t2.merges.includes('r5c0:r5c7'));
    assert.ok(a.notes.some((n) => /칸 모양·너비는 꼴\(look\)/u.test(n)), a.notes.join('\n'));
    assert.ok(a.notes.some((n) => /꼴 폭 150mm 가 칸\(0, 0\) 안쪽 폭 약 [\d.]+mm.*칸 밖으로 나온다/u.test(n)), '칸보다 넓은 꼴은 알림(막지 않음): ' + a.notes.join('\n'));
    doc.editTable(te.table, te.ops, { dryRun: true });
    const before = (() => { const { sec, t } = doc._tableTarget(outer); return sec.xml.slice(t.start, t.end); })();
    const r2 = doc.editTable(te.table, te.ops);
    const k2 = nestedKeys(doc).find((k) => k !== outer);
    assert.match(k2, /^s0\/p1\/n\d+#t0$/u);
    const body = drawn(ORG);
    assert.deepEqual(diagramOf(doc, k2), diagramOf(body.doc, body.key), '칸 안 도식 표 = 본문 도식 표(같은 꼴)');
    // 3단: 그 도식 표의 상자(참여 기관 1 = r3c0) 칸 안에 작은 도식 표 + 뒤 고치기(edits — 상자 배경)
    const box = doc.tables().find((t) => t.key === k2).cells.find((c) => c.row === 3 && c.col === 0);
    const b = cellDiagram(doc, box.refs[0], SMALL, {});
    const t3in = b.input.tableEdit.ops[0].paragraphs.find((e) => e.table).table;
    t3in.edits = [{ op: 'fill', range: { row_from: 1, row_to: 1, col_from: 1, col_to: 1 }, color: '#FFEEAA' }];
    doc.editTable(b.input.tableEdit.table, b.input.tableEdit.ops, { dryRun: true });
    doc.editTable(b.input.tableEdit.table, b.input.tableEdit.ops);
    const k3 = nestedKeys(doc).find((k) => k !== outer && k !== k2);
    assert.match(k3, /^s0\/p1\/n\d+\/n\d+#t0$/u, nestedKeys(doc).join(' '));
    const d3 = diagramOf(doc, k3);
    assert.deepEqual(d3.boxes.map((x) => [x.at, x.text, x.fill ?? null, x.char?.bold ?? null]), [['r0c0', '가', '#DFE6F7', true], ['r1c1', '나', '#FFEEAA', null]]);
    const sb = drawn(SMALL); const sd = diagramOf(sb.doc, sb.key);
    assert.deepEqual([d3.cols_mm, d3.rows_mm, d3.lines], [sd.cols_mm, sd.rows_mm, sd.lines], '격자·연결선 = 본문에 그린 같은 도식');
    // 4단(표 안의 표 안의 표 안의 표)도 같은 길
    const box3 = doc.tables().find((t) => t.key === k3).cells.find((c) => c.row === 0 && c.col === 0);
    const c4 = cellDiagram(doc, box3.refs[0], { cols_mm: [6], rows_mm: [4], boxes: [{ at: 'r0c0', text: '라' }] });
    doc.editTable(c4.input.tableEdit.table, c4.input.tableEdit.ops);
    assert.equal(nestedKeys(doc).length, 4);
    assert.equal(diagramOf(doc, nestedKeys(doc).find((k) => (k.match(/\/n/g) || []).length === 3)).boxes[0].text, '라');
    // 저장·다시 열기 뒤에도 그대로
    const again = loadDoc(saveDoc(doc));
    assert.deepEqual(diagramOf(again, k3), d3);
    // 2단 제안 되돌리기 = 바깥 표 칸이 예전대로(그 안에 넣은 표째)
    const fresh = blank(); const o2 = fresh.insertTableAfter(0, 0, { rows: [['바깥 칸']], headerRows: 0 }).tableKey;
    const f1 = cellDiagram(fresh, fresh.tables()[0].cells[0].refs[0], ORG).input.tableEdit;
    const w0 = (() => { const { sec, t } = fresh._tableTarget(o2); return sec.xml.slice(t.start, t.end); })();
    const done = fresh.editTable(f1.table, f1.ops);
    fresh.restoreTable(o2, done.before, done.undo);
    assert.equal(fresh.tables().length, 1, '되돌리면 칸 안 도식 표가 빠진다');
    assert.equal((() => { const { sec, t } = fresh._tableTarget(o2); return sec.xml.slice(t.start, t.end); })(), w0);
    assert.ok(before && r2);
  } finally { setAgencySkill(prev); }
});

test('칸 안 새 표 — page_break_before 만 사실대로 거절(칸 안 문단은 쪽을 나누지 않는다), look·edits 는 받는다', () => {
  const prev = setAgencySkill(true);
  try {
    const doc = blank();
    const outer = doc.insertTableAfter(0, 0, { rows: [['a']], headerRows: 0 }).tableKey;
    const at = doc.tables().find((t) => t.key === outer).cells[0].refs[0];
    assert.match(diagramGuide(), /· 자리: after 가 표 칸 문단이면 그 칸 안에 그린다 — 칸 안 표의 칸\(표 안의 표 안의 표\)도 같다/u);
    const pb = prepareOps(doc, parseOps([{ op: 'table', after: at, rows: [['x']], page_break_before: true }]).ok);
    assert.match(pb.errors[0].error, /page_break_before 는 본문 문단 뒤에 넣는 표에만 — 표 칸 안 문단은 쪽을 나누지 않는다/u);
    const ok = prepareOps(doc, parseOps([{ op: 'table', after: at, rows: [['x', 'y']], header_rows: 0, edits: [{ op: 'fill', range: { row_from: 0, row_to: 0, col_from: 0, col_to: 0 }, color: '#EEEEEE' }] }]).ok);
    assert.deepEqual(ok.errors, []);
    const te = ok.steps.flatMap((x) => x.items || [])[0].input.tableEdit;
    doc.editTable(te.table, te.ops);
    const inner = doc.tables().find((t) => t.key !== outer);
    assert.ok(inner, '칸 안 새 표');
    assert.ok(ok.notes.some((n) => /뒤 고치기 1개/u.test(n.note)), JSON.stringify(ok.notes));
    // 잘못된 edits 는 미리 보기에서 자리와 함께(칸 안 표의 범위 밖)
    const bad = prepareOps(doc, parseOps([{ op: 'table', after: at, rows: [['x']], header_rows: 0, edits: [{ op: 'fill', range: { row_from: 5, row_to: 5, col_from: 0, col_to: 0 }, color: '#EEEEEE' }] }]).ok);
    const bt = bad.steps.flatMap((x) => x.items || [])[0]?.input.tableEdit;
    assert.throws(() => doc.editTable(bt.table, bt.ops, { dryRun: true }), /범위|밖|줄/u);
  } finally { setAgencySkill(prev); }
});

test('서비스 v3 edit — 본문 표 칸·그 안 도식 표 칸에 새 도식 표(dry_run → 저장 → 반영), 표 안의 표 안의 표', { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-cell-diagram-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const prev = setAgencySkill(true);
  t.after(() => setAgencySkill(prev));
  const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const src = blank(); src.insertTableAfter(0, 0, { rows: [['1단계', '2단계']], headerRows: 0 });
  const docId = store.create({ fileName: '추진 체계.hwpx', bytes: saveDoc(src), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '2단계 칸 안에 기관 체계를 그려 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  const at = (await store.doc(docId)).tables()[0].cells[1].refs[0];
  const ops = [{ op: 'table', after: at, diagram: SMALL, reason: '2단계 체계' }];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry).slice(0, 800));
  const out = await service.agentEdit(docId, { rid, ops }, user, 'codex');
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out).slice(0, 800));
  const apply = async () => { for (const p of (await service.listProposals(docId)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await service.applyProposal(docId, p.pid, user); };
  await apply();
  let doc = await store.doc(docId);
  const k2 = doc.tables().map((x) => x.key).find((k) => k.includes('/n'));
  assert.ok(k2, doc.tables().map((x) => x.key).join(' '));
  assert.deepEqual(diagramOf(doc, k2).boxes.map((x) => [x.at, x.text, x.fill ?? null]), [['r0c0', '가', '#DFE6F7'], ['r1c1', '나', null]]);
  // 3단: 그 도식 표의 상자 칸 안에 또 새 도식 표(+ edits 의 칸 배경)
  const box = doc.tables().find((x) => x.key === k2).cells.find((c) => c.row === 0 && c.col === 0).refs[0];
  const ops3 = [{ op: 'table', after: box, diagram: { cols_mm: [6, 6], rows_mm: [4], boxes: [{ at: 'r0c0', text: '다' }, { at: 'r0c1', text: '라' }] }, reason: '세부' }];
  const out3 = await service.agentEdit(docId, { rid, ops: ops3 }, user, 'codex');
  assert.ok(!out3.failed?.length && !out3.apply_failed?.length, JSON.stringify(out3).slice(0, 800));
  await apply();
  doc = await store.doc(docId);
  const k3 = doc.tables().map((x) => x.key).find((k) => (k.match(/\/n/g) || []).length === 2);
  assert.ok(k3, doc.tables().map((x) => x.key).join(' '));
  assert.deepEqual(diagramOf(doc, k3).boxes.map((x) => x.text), ['다', '라']);
  assert.deepEqual(diagramOf(doc, k2).boxes.map((x) => x.text), ['가', '나'], '바깥 도식 표의 상자 글 그대로');
});
