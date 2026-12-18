// XML 뼈대(2026-12-04 사용자 지시 — engine/agency/skeleton.js · engine/page-layout.js skeleton · server/agency-skill.js skeletons).
// "XML 뼈대를 끼워 넣고 AI 는 그 뼈대가 만든 표를 필요하면 후속 작업으로 고친다. 새 번호로 시작처럼 반복해 넣으면 안 되는 조판 부호는 skill 의 뼈대 XML 에 없어야 한다."
//  ① 엔진: 예시 범위 → 뼈대(독립 HWPX) — 새 번호로 시작·책갈피를 빼고 '뺀 조판 부호'로 알린다, 글 조각, 뼈대 표 열쇠 → 넣은 문서 열쇠
//  ② 임시 서버(빈 포트·임시 data·모의 AI): skill_save skeletons → SKILL.md '뼈대' 절·묶음 → 빈 새 문서에 한 호출로 뼈대·글·뼈대(fill·edits)·글 → 반영 차례와 상관없이 문서 차례,
//     예시 글 대신 fill 글, edits 로 늘린 줄, 문서에 새 번호 없음, 없는 이름은 있는 뼈대를 알린다, 끄면 모르는 op
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { buildSkeleton, stripRepeatCodes, skeletonKeyIn } from '../engine/agency/skeleton.js';
import { parseOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { editPageLayout } from '../engine/page-layout.js';
import { insertCode, listCodes } from '../engine/codes.js';
import { applyFill } from '../engine/agency/snippet.js';
import { maskPersonal } from '../server/agency-skill.js';
import { tocRegions, physicalParas } from '../engine/toc.js';

const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };

/** 예시 A 에 반복하면 안 되는 부호를 넣은 사본: 제목 상자 제목 칸에 새 번호로 시작(쪽 1), 다음 문단에 책갈피 */
function exampleWithCodes() {
  const doc = loadDoc(makeAgency('A').bytes);
  const put = (ref, ctrl) => {
    const { sec, p } = doc.resolve(ref);
    const xml = sec.xml.slice(p.start, p.end);
    const run = /<hp:run\b[^>]*>/.exec(xml);
    const at = p.start + run.index + run[0].length;
    sec.load(sec.xml.slice(0, at) + ctrl + sec.xml.slice(at));
  };
  put('s0/p1/n1', '<hp:ctrl><hp:newNum num="1" numType="PAGE"/></hp:ctrl>');
  put('s0/p2', '<hp:ctrl><hp:bookmark name="배경"/></hp:ctrl>');
  return loadDoc(saveDoc(doc));
}
const bodyShape = (doc) => {
  const owners = new Set(doc.tables().map((t) => t.ref));
  return doc.paragraphs({ nested: false }).map((p) => (owners.has(p.ref) ? 'T' : p.text.trim() ? p.text.trim()[0] : '_')).join('');
};

test('엔진: 뼈대는 반복하면 안 되는 조판 부호를 빼고(뺀 것은 알린다) 서식·표·그림은 그대로 · 글 조각 · 열쇠 옮기기', () => {
  const ex = exampleWithCodes();
  assert.match(ex.sections[0].xml, /<hp:newNum num="1" numType="PAGE"\/>/);
  const sk = buildSkeleton(ex, { from: 's0/p1', to: 's0/p2' });
  const out = loadDoc(sk.bytes);
  const all = out.sections.map((s) => s.xml).join('');
  assert.doesNotMatch(all, /<hp:newNum\b|<hp:bookmark\b/, '뼈대 XML 에 새 번호로 시작·책갈피가 없다');
  assert.deepEqual(sk.stripped.map((x) => [x.label, x.at]), [['새 번호(쪽 1)', 's0/p1/n1'], ['책갈피(배경)', 's0/p2']], '뺀 부호의 이름·뼈대 안 자리');
  assert.deepEqual(sk.stripped[0].spec, { kind: 'new_number', num_type: 'PAGE', num: 1 }, '다시 넣는 꼴(code op 의 값)');
  assert.equal(sk.report.tables, 1); assert.equal(sk.report.pictures, 1, '제목 상자 칸 안 로고는 그대로');
  assert.ok(sk.texts.includes('가상기관 A 주간 업무 보고') && sk.texts.includes('□ 추진 배경'), sk.texts.join('|'));
  assert.deepEqual(out.tables().map((t) => t.key), ['s0/p1#t0'], '뼈대의 첫 문단(구역 정의) 다음부터 범위 — 표 열쇠는 s0/p1');
  assert.equal(skeletonKeyIn('s0/p1#t0', 0, 4), 's0/p4#t0');
  assert.equal(skeletonKeyIn('s0/p2/n0#t0', 1, 7), 's1/p8/n0#t0');
  assert.equal(skeletonKeyIn('s0/p0#t0', 0, 4), null, '구역 정의 문단은 넣지 않는다');
  // 되풀이해도 되는 부호(단 정의·하이퍼링크 등)는 둔다
  const keep = '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="0"/></hp:ctrl>';
  assert.equal(stripRepeatCodes(keep).xml, keep);
});

test('끔: skeleton 은 모르는 op', () => {
  setAgencySkill(false);
  const r = parseOps([{ op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: 'x' }]);
  assert.match(r.errors[0]?.error || '', /모르는 op "skeleton"/);
  assert.doesNotMatch(r.errors[0].error, /skeleton —|· skeleton/, '꺼진 목록에 skeleton 이 없다');
});

// [hwpx-cowork] 2026-12-04 뼈대 밖 주소를 주거나 표 줄을 앞에 추가해도 원문·이웃 칸에 부호를 쓰지 않는다.
test('뼈대의 주소 경계, 행 삽입 뒤 원래 칸, 두 번째 구역 추출', () => {
  const doc = exampleWithCodes();
  const bytes = buildSkeleton(doc, { from: 's0/p13' }).bytes;
  const spec = { op: 'skeleton', after: 's0/p6', attachment_id: 'a1', name: '표', resource: 'agency/skeletons/skeleton-1.hwpx' };
  const options = { documentOf: () => loadDoc(bytes) }, sec = doc.sections[0], original = sec.xml;
  assert.throws(() => editPageLayout(doc, [{ ...spec, codes: [{ at: 's0/p3', kind: 'new_number', num: 73 }] }], options), /뼈대 안에 문단/);
  assert.ok(sec.xml === original, '범위 오류는 실제 삽입 전에 결정');
  const sourceTable = loadDoc(bytes).tables()[0], sourceCell = sourceTable.cells.find(c => c.row === 2 && c.col === 0);
  editPageLayout(doc, [{ ...spec, edits: [{ table: sourceTable.key, ops: [{ op: 'insert_rows', row: 1, position: 'above', values: [['새 항목', '1', '2']] }] }],
    codes: [{ at: sourceCell.refs[0], kind: 'bookmark', name: '원래 칸' }] }], options);
  const inserted = doc.tables().find(t => t.ref === 's0/p7');
  const moved = inserted.cells.find(c => c.row === 3 && c.col === 0).refs[0];
  assert.equal(listCodes(doc, moved)[0].props.name, '원래 칸');
  assert.equal(doc.text(moved), loadDoc(bytes).text(sourceCell.refs[0]));
  assert.doesNotMatch(sec.xml, /coworkSkeletonRef/);
  editPageLayout(doc, [{ op: 'split_section', before_ref: 's0/p7' }]);
  const sk = loadDoc(buildSkeleton(doc, { from: 's1/p0' }).bytes);
  assert.equal(sk.sections.length, 1);
  assert.equal(sk.tables()[0].key, 's0/p1#t0');
  assert.doesNotMatch(sk.sections[0].xml, /원래 칸/);
  // [hwpx-cowork] 2026-12-04 이전 첨부에 반복 부호가 남아 있어도 가져올 때 빼고, 한/글 원본 RDF의 구역 참조도 하나로 맞춘다.
  const old = loadDoc(bytes); insertCode(old, 's0/p1', { kind: 'new_number', num: 73 });
  const legacy = editPageLayout(doc, [spec], { documentOf: () => old });
  assert.equal(legacy.reports[0].stripped_codes, 1);
  assert.ok(!listCodes(doc).some(c => c.props.num === 73));
  const real = loadDoc(fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_codeonly.hwpx')));
  const single = loadDoc(buildSkeleton(real, { from: 's1/p0' }).bytes);
  const rdf = single.container.getText('META-INF/container.rdf');
  assert.match(rdf, /hasPart[^>]*rdf:resource="Contents\/section0\.xml"/);
  assert.match(rdf, /2016\/meta\/pkg#SectionFile/);
  assert.doesNotMatch(rdf, /section1\.xml/);
});

// [hwpx-cowork] 2026-12-04 짝 필드가 다른 문단에 있어도 출처에 묶인 표지만 걷고 같은 포장·본문의 다른 요소는 살린다.
test('원문 참조 필드를 뺄 때 다른 문단의 끝과 공유 포장도 함께 검사', () => {
  const p = inside => '<hp:p><hp:run>' + inside + '</hp:run></hp:p>';
  const col = '<hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/>';
  const first = '<hp:ctrl><hp:fieldBegin id="42" type="CROSSREF"/>' + col + '</hp:ctrl>';
  const end = '<hp:ctrl><hp:fieldEnd beginIDRef="42"/></hp:ctrl>';
  const a = stripRepeatCodes('<hs:sec>' + p(first + '<hp:t>본문</hp:t>') + p(end) + '</hs:sec>');
  assert.equal(a.xml, '<hs:sec>' + p('<hp:ctrl>' + col + '</hp:ctrl><hp:t>본문</hp:t>') + p('') + '</hs:sec>');
  assert.equal(a.stripped.length, 1);
  // [hwpx-cowork] 2026-12-04 범위 책갈피는 글과 빠진 기록을 남기고 점 책갈피로 복원하라고 안내하지 않는다.
  const range = '<hp:ctrl><hp:fieldBegin type="BOOKMARK" name="구간" id="42"/></hp:ctrl>';
  const saved = stripRepeatCodes('<hs:sec>' + p(range + '<hp:t>범위 글</hp:t>') + p(end) + '</hs:sec>');
  assert.ok(saved.xml.includes('범위 글') && !saved.xml.includes('hp:field'));
  assert.equal(saved.stripped[0].kind, 'bookmark'); assert.equal(saved.stripped[0].spec, undefined);
  // [hwpx-cowork] 2026-12-04 사라진 원본 책갈피를 가리키는 링크는 표시 글만 남긴다.
  const link = '<hp:ctrl><hp:fieldBegin type="HYPERLINK" id="42"><hp:parameters><hp:stringParam name="Command">?#13;0;1;0</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>';
  assert.equal(stripRepeatCodes('<hs:sec>' + p(link + '<hp:t>이동</hp:t>' + end) + '</hs:sec>').xml,
    '<hs:sec>' + p('<hp:t>이동</hp:t>') + '</hs:sec>');
});

// [hwpx-cowork] 2026-12-04 같은 뼈대에서 칸 안 부호와 표 앞 머리말을 함께 넣으면 결과 주소에도 새 머리말 문단을 센다.
test('뼈대 영수증이 복원한 머리말 뒤의 실제 표 칸을 가리킨다', () => {
  const doc = exampleWithCodes(), src = exampleWithCodes();
  const s = src.sections[0], q = s.bodyParas[13], pos = s.tokens[q.openTok].end;
  s.load(s.xml.slice(0,pos) + '<hp:run charPrIDRef="0"><hp:t>표 앞</hp:t></hp:run>' + s.xml.slice(pos));
  const bytes = buildSkeleton(src, { from: 's0/p13' }).bytes;
  const cell = loadDoc(bytes).tables()[0].cells[0].refs[0];
  const res = editPageLayout(doc, [{ op: 'skeleton', after: 's0/p6', attachment_id: 'a1', resource: 'agency/skeletons/skeleton-1.hwpx', name: '표',
    codes: [{ at: cell, kind: 'bookmark', name: '칸 책갈피' }, { at: 's0/p1', find: '표 앞', kind: 'header', text: '넣은 머리' }] }], { documentOf: () => loadDoc(bytes) });
  const target = doc.tables().find(t => t.ref === 's0/p7').cells[0].refs[0];
  assert.equal(res.reports[0].coded[0].at, target);
  assert.ok(listCodes(doc, target).some(e => e.props.name === '칸 책갈피'));
});

// [hwpx-cowork] 2026-12-04 글 조각과 복원 예뿐 아니라 HWPX의 이름 속성·링크의 두 매개변수에서도 개인정보를 가린다.
test('이메일이 링크·책갈피에만 있어도 뼈대 XML과 복원 예에 남지 않는다', () => {
  const d = exampleWithCodes(), at = 's0/p2', addr = 'review@example.invalid';
  insertCode(d, at, { kind: 'hyperlink', find: '추진', url: 'mailto:' + addr });
  const phone = '01000001234';
  insertCode(d, at, { kind: 'bookmark', name: "담당자'" + addr + ' ' + phone });
  // [hwpx-cowork] 2026-12-04 본문에서 쓰지 않는 스타일 이름도 원본 헤더에 남아 있었다.
  d.header.xml = d.header.xml.replace(/(<hh:style\b[^>]*\bengName=")[^"]*"/, '$1' + addr + '"');
  // [hwpx-cowork] 2026-12-04 부가 XML의 텍스트·CDATA·주석·연락처도 .skill에서 그대로 읽을 수 있다.
  const part = 'Contents/custom/registration.xml';
  d.container.setText(part, '<custom email="' + addr + '" id="keep"><![CDATA[' + addr + ']]><!--' + addr + '-->' + addr.replace('@','&#64;') + '</custom>');
  maskPersonal(d);
  const sk = buildSkeleton(d, { from: at });
  const copied = loadDoc(sk.bytes);
  for (const value of [d.sections[0].xml, copied.sections[0].xml, copied.header.xml, copied.container.getText(part), JSON.stringify(sk.stripped), JSON.stringify(sk.texts)])
    assert.ok(!value.includes(addr) && !value.includes(phone));
  assert.doesNotMatch(copied.container.getText(part), /review|example|&#64;/);
  assert.match(copied.container.getText(part), /id="keep"><!\[CDATA\[/);
});

// [hwpx-cowork] 2026-12-04 스타일 경계를 일부만 덮는 fill이 주변 글·사이 책갈피를 지키고 다음 문단 occurrence를 따로 고른다.
test('부분 fill의 서로 다른 글자 모양·책갈피·문단별 occurrence', () => {
  const d = exampleWithCodes(), s = d.sections[0], old = s.bodyParas[2], p = s.xml.slice(old.start, old.end);
  const open = /^<hp:p\b[^>]*>/.exec(p)[0];
  const mixed = open + '<hp:run charPrIDRef="0"><hp:t>앞AB</hp:t><hp:ctrl><hp:bookmark name="경계"/></hp:ctrl></hp:run><hp:run charPrIDRef="82"><hp:t>CD뒤</hp:t></hp:run></hp:p>';
  s.load(s.xml.slice(0, old.start) + mixed + mixed + s.xml.slice(old.end));
  applyFill(d, [{ find: 'BC', with: '하나둘', occurrence: 1 }, { find: 'BC', with: 'xy', occurrence: 2 }]);
  assert.deepEqual([d.text('s0/p2'), d.text('s0/p3')], ['앞A하나둘D뒤','앞AxyD뒤']);
  // [hwpx-cowork] 2026-12-07 기대값 바꿈(사용자 지시 — 새 글에 굵은 모양을 흩뜨리지 않는다): 모양이 섞인 구간(B 9pt 보통 · C 12pt 굵게, 1:1)의 새 글은
  // 바탕 모양(baseCharPr — 같은 수면 앞 모양) 덩어리에만 들어간다. 사이 책갈피는 지키되 새 글 뒤로 간다(종전: 「하」 보통 + 「나둘」 굵게, 책갈피 3).
  assert.deepEqual(listCodes(d, 's0/p2').map(c => [c.props.name,c.pos]), [['경계',5]]);
  const q = s.bodyParas[2];
  assert.ok(s.xml.slice(q.start,q.end).includes('charPrIDRef="0"><hp:t>앞A하나둘</hp:t><hp:ctrl><hp:bookmark name="경계"/></hp:ctrl></hp:run><hp:run charPrIDRef="82"><hp:t>D뒤'));
});

test('임시 서버: 같은 호출에서 만든 표의 후속 고치기(table edits) — 빨간 배경 2×10 표가 한 호출로 · 범위 밖 edits 는 저장 전에 거절', { timeout: 120000 }, async () => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const clients = [];
  try {
    const A = srv.api('a');
    const client = new Client({ name: 'agency-table-edits', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const d = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '빨간 표.hwpx');
    const rows = [Array.from({ length: 10 }, (_, i) => `A${i + 1}`), Array.from({ length: 10 }, (_, i) => `B${i + 1}`)];
    const bad = json(await call('edit', { doc_id: d.id, ops: [{ op: 'table', after: 's0/p0', rows, header_rows: 0, edits: [{ op: 'fill', range: { row_from: 0, row_to: 5 }, color: '#FF0000' }] }] }));
    assert.match(JSON.stringify(bad.failed), /edits 를 미리 해 보지 못했습니다/);
    const ok = json(await call('edit', { doc_id: d.id, ops: [{ op: 'table', after: 's0/p0', rows, header_rows: 0, edits: [{ op: 'fill', range: { row_from: 0, row_to: 1 }, color: '#FF0000' }] }] }));
    assert.ok(!ok.failed?.length, JSON.stringify(ok));
    const D = `/api/docs/${d.id}`;
    for (const p of (await A(`${D}/proposals`)).filter((x) => x.status === 'pending')) assert.equal((await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} })).status, 200);
    const doc = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
    const [t] = doc.tables();
    assert.deepEqual([t.rows, t.cols], [2, 10]);
    const { sec, t: tt } = doc._tableTarget(t.key);
    const ids = [...sec.xml.slice(tt.start, tt.end).matchAll(/<hp:tc\b[^>]*borderFillIDRef="(\d+)"/g)].map((m) => m[1]);
    const { readBorderFill } = await import('../engine/table-edit.js');
    assert.deepEqual([...new Set(ids.map((id) => readBorderFill(doc.header, id).fill))], ['#FF0000'], '칸 20개 모두 빨강');
  } finally {
    for (const c of clients) { try { await c.close(); } catch { /* 닫힘 */ } }
    await srv.stop();
  }
});

test('임시 서버: skeletons 로 배운 skill → 한 호출에 뼈대·글·뼈대(fill·edits)·글 → 반영 차례와 상관없이 문서 차례 · 새 번호 없음 · fill 글', { timeout: 240000 }, async () => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-skeleton-'));
  const clients = [];
  try {
    const A = srv.api('a');
    const exFile = path.join(tmp, 'agency-a.hwpx'); fs.writeFileSync(exFile, saveDoc(exampleWithCodes()));
    const client = new Client({ name: 'agency-skeleton', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    // 학습
    const d1 = await uploadDoc(srv.base, srv.tokens.a, exFile);
    const s1 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 뼈대', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid1 = s1.thread.turns.at(-1).rid;
    const task1 = await call('task', { doc_id: d1.id, request_id: rid1 });
    assert.match(textOf(task1), /skeletons/, '학습 지침이 뼈대를 알린다');
    const saved = json(await call('edit', { doc_id: d1.id, request_id: rid1, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상A 뼈대',
      instructions: '## 톤앤매너\n- 개조식\n\n## 쓰는 절차\n- 문서 맨 앞에 「제목 상자」, 본문 1장 첫 문단에 새 번호로 시작(쪽 1)',
      styles: [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }],
      skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞 — 로고와 보고서 제목' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표 — 줄을 늘려 쓴다' }] }] }));
    assert.ok(!saved.failed?.length, JSON.stringify(saved));
    const mine = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상A 뼈대');
    const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data));
    const zfile = (suffix) => zip.file(Object.keys(zip.files).find((n) => n.endsWith(suffix)));
    const md = await zfile('SKILL.md').async('string');
    assert.match(md, /「제목 상자」 — 문서 맨 앞 — 로고와 보고서 제목 \(문단 1 · 표 1 · 그림 1\) → \{op:'skeleton', after, attachment_id:<이 skill 첨부>, name:'제목 상자'/);
    assert.match(md, /글 조각\(find 로 바꾼다\): [^\n]*「가상기관 A 주간 업무 보고」/);
    // [hwpx-cowork] 2026-12-04 생성한 복원 예는 그대로 JSON으로 읽어 op에 넣을 수 있다.
    const restore = /뺀 조판 부호[^\n]*새 번호\(쪽 1\) @s0\/p1\/n1[^\n]*codes:(\[[^\n]*?\]), 다른 자리/.exec(md);
    assert.deepEqual(JSON.parse(restore[1]), [{ at: 's0/p1/n1', kind: 'new_number', num_type: 'PAGE', num: 1 }]);
    const mf = JSON.parse(await zfile('agency/manifest.json').async('string'));
    assert.deepEqual(mf.skeletons.map((k) => [k.name, k.file]), [['제목 상자', 'skeleton-1.hwpx'], ['자료 표', 'skeleton-2.hwpx']]);
    const skXml = loadDoc(await zfile('agency/skeletons/skeleton-1.hwpx').async('nodebuffer')).sections.map((s) => s.xml).join('');
    assert.doesNotMatch(skXml, /<hp:newNum\b/, '묶음의 뼈대 XML 에 새 번호로 시작이 없다');
    const detail = await A(`/api/chat/skills/${mine.id}/agency`);
    assert.deepEqual(detail.skeletons.map((k) => k.name), ['제목 상자', '자료 표']);
    assert.match(detail.skeletons[0].stripped.join(','), /새 번호\(쪽 1\) @s0\/p1\/n1/);

    for (const order of ['pid', 'reverse']) {
      const d2 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), `뼈대 ${order}.hwpx`);
      const D2 = `/api/docs/${d2.id}`;
      const s2 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '가상A 뼈대로 써 줘', mode: 'edit', route: 'queue', skills: [mine.id] } });
      const rid2 = s2.thread.turns.at(-1).rid;
      const atts = await A(`${D2}/attachments`); const skAid = String((Array.isArray(atts) ? atts : atts.attachments).find((a) => /\.skill$/.test(a.name)).aid);
      await call('task', { doc_id: d2.id, request_id: rid2 });
      const bad = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, dry_run: true, ops: [{ op: 'skeleton', after: 's0/p0', attachment_id: skAid, name: '없는 뼈대' }] }));
      assert.match(JSON.stringify(bad), /있는 뼈대: 제목 상자 · 자료 표/);
      // [hwpx-cowork] 2026-12-04 외부 표 본보기의 후속 편집도 실제로 실행되어 잘못된 줄 번호가 저장 전에 드러난다.
      if (order === 'pid') {
        const invalidRow = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
          { op: 'table', after: 's0/p0', like: { attachment_id: skAid, resource: 'agency/example.hwpx', table: 's0/p13' }, rows: [['가','나'],['다','라']], edits: [{ op: 'delete_rows', rows: [7] }] },
        ] }));
        assert.match(JSON.stringify(invalidRow.failed), /줄이 2개|표 밖/);
        // [hwpx-cowork] 2026-12-11 fill 이 칸 글을 모두 비우면 저장 영수증이 빈 줄로 남은 자리를 알린다(칸의 하나뿐인 줄은 drop_emptied_lines 로도 남는다) — 따로 문서에서
        const skillBytes = Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data);
        for (const drop of [false, true]) {
          const d3 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), `뼈대 빈 줄 ${drop}.hwpx`);
          const sk3 = await A(`/api/docs/${d3.id}/attachments`, { method: 'POST', body: skillBytes, headers: { 'x-file-name': 'agency.skill' } });
          const emptied = json(await call('edit', { doc_id: d3.id, ops: [
            { op: 'skeleton', after: 's0/p0', attachment_id: String(sk3.aid), name: '자료 표', fill: [{ find: '신청 단계', with: '' }], ...(drop ? { drop_emptied_lines: true } : {}) }] }));
          assert.match(JSON.stringify(emptied), drop ? /글이 모두 없어진 줄 1개가 빈 줄로 남았다\([^)]*\) — 칸의 마지막 줄/ : /글이 모두 없어진 줄 1개가 빈 줄로 남았다\([^)]*\) — 줄째 지우려면 이 skeleton 에 drop_emptied_lines:true/);
        }
      }
      const e2 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
        { op: 'skeleton', after: 's0/p0', attachment_id: skAid, name: '제목 상자', fill: [{ find: '가상기관 A 주간 업무 보고', with: '새 보고서 제목' }],
          ...(order === 'reverse' ? { codes: [{ at: 's0/p1/n1', kind: 'new_number', num_type: 'PAGE', num: 1 }] } : {}) },
        { op: 'insert', after: 's0/p0', paragraphs: [{ text: '□ 첫째 장' }, { text: '○ 내용' }] },
        { op: 'skeleton', after: 's0/p0', attachment_id: skAid, name: '자료 표', fill: [{ find: '신청 단계', with: '접수 단계' }],
          edits: [{ table: 0, ops: [{ op: 'insert_rows', row: 3, position: 'below', values: [['추가 항목', '1', '2']] }] }] },
        { op: 'insert', after: 's0/p0', paragraphs: [{ text: '※ 끝' }] },
      ], done: '썼습니다' }));
      assert.ok(!e2.failed?.length && !e2.apply_failed?.length, JSON.stringify(e2));
      const pending = (await A(`${D2}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => (order === 'pid' ? a.pid - b.pid : b.pid - a.pid));
      assert.equal(pending.filter((p) => p.type === 'page_layout').length, 2, '뼈대 op 하나 = 제안 하나');
      for (const p of pending) {
        const r = await A.res(`${D2}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
        assert.equal(r.status, 200, `${order} #${p.pid} ${JSON.stringify(r.data)}`);
      }
      const doc2 = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
      assert.equal(bodyShape(doc2), 'T□○T※', `${order}: 제목 상자(빈 첫 문단 자리) → 글 → 자료 표 → 글 — ${bodyShape(doc2)}`);
      const all = doc2.sections.map((s) => s.xml).join('');
      // 뼈대에는 새 번호가 없다 — codes 로 그 자리에 다시 넣은 문서(reverse)만 하나
      assert.equal((all.match(/<hp:newNum\b/g) || []).length, order === 'reverse' ? 1 : 0, '새 번호로 시작은 codes 로 준 곳에만');
      if (order === 'reverse') {
        const title = doc2.tables()[0].cells.flatMap(c => c.refs).find(ref => doc2.text(ref) === '새 보고서 제목');
        assert.equal(listCodes(doc2, title).filter(c => c.kind === 'new_number').length, 1, '원본에 메모가 있는 빈 첫 문단을 채운 뒤에도 제목 칸에만 복원');
      }
      const texts = doc2.paragraphs({ nested: true }).map((p) => p.text);
      assert.ok(texts.includes('새 보고서 제목') && !texts.includes('가상기관 A 주간 업무 보고'), 'fill 글');
      assert.ok(texts.includes('접수 단계') && texts.includes('추가 항목'), 'fill·edits');
      const [, data] = doc2.tables();
      assert.equal(data.rows, 5, 'edits 로 줄 하나를 늘렸다');
      assert.equal(doc2.figures().length, 1, '제목 상자 칸 안 로고');
    }
    // [hwpx-cowork] 2026-12-04 별도 뼈대 제안·새 차례·본문 제목이 한 호출에 섞인 [모두 반영]에서도 원래 op 차례로 놓인다.
    const book = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '차례와 뼈대.hwpx');
    const D = '/api/docs/' + book.id;
    const turn = await A(D + '/chat/send', { method: 'POST', body: { text: '표지 다음에 차례와 장 제목', mode: 'edit', route: 'queue', skills: [mine.id] } });
    const rid = turn.thread.turns.at(-1).rid;
    const attachments = await A(D + '/attachments');
    const aid = String((attachments.attachments || attachments).find(a => a.name.endsWith('.skill')).aid);
    await call('task', { doc_id: book.id, request_id: rid });
    const make = json(await call('edit', { doc_id: book.id, request_id: rid, expected_attempt: 1, ops: [
      { op: 'skeleton', after: 's0/p0', attachment_id: aid, name: '제목 상자' },
      { op: 'toc', after: 's0/p0', create_if_missing: true, collect_styles: [{ style: '&본문제목', level: 2 }] },
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '새 장 제목', style: '&본문제목' }] },
    ] }));
    assert.ok(!make.failed?.length, JSON.stringify(make.failed));
    assert.equal((await A(D + '/requests/' + rid + '/resolve', { method: 'POST', body: { apply: 'rest' } })).counts.failed, 0);
    const withToc = loadDoc(Buffer.from((await A.res(D + '/file?kind=working')).data)), reg = tocRegions(withToc)[0];
    assert.equal(withToc.tables()[0].ref, 's0/p0');
    assert.equal(reg.startRef, 's0/p1');
    const phys = physicalParas(withToc.sections[0]);
    assert.ok(phys.slice(reg.start, reg.end + 1).some(p => withToc.text(p.rec.ref).startsWith('새 장 제목\t')));
    assert.equal(withToc.text(phys[reg.end + 1].rec.ref), '새 장 제목');
  } finally {
    for (const c of clients) { try { await c.close(); } catch { /* 닫힘 */ } }
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// [hwpx-cowork] 2026-12-04 사용자 보고(행안부 보도자료): 구역 첫 줄(조판 부호만 든 빈 줄)이 줄 간격 0% 인 서식 — 머리 표 문단부터 잡은 뼈대도 그 줄을 품어
// 빈 새 문서 첫 줄이 0% 가 된다(빼면 새 문서의 180% 첫 줄 아래로 머리 표가 밀렸다)
test('구역 첫 줄(조판 부호 줄)의 문단 모양 — 다음 문단부터 잡은 뼈대도 첫 줄을 품고 새 문서 첫 줄로 간다', async () => {
  const { containerFromBytesSync } = await import('../engine/toc.js');
  const { HwpxDoc } = await import('../engine/doc.js');
  const bytes = fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
  const c = containerFromBytesSync(bytes);
  const secPath = 'Contents/section0.xml';
  let header = c.getText('Contents/header.xml'); let sx = c.getText(secPath);
  const pp = /<hp:p\b[^>]*\bparaPrIDRef="(\d+)"/.exec(sx)[1];
  const block = header.slice(header.indexOf(`<hh:paraPr id="${pp}"`), header.indexOf('</hh:paraPr>', header.indexOf(`<hh:paraPr id="${pp}"`)) + '</hh:paraPr>'.length);
  const zero = block.replace(/(<hh:lineSpacing\b[^>]*\bvalue=")\d+(")/g, '$10$2').replace(/\bid="\d+"/, 'id="999"');
  header = header.replace(block, block + zero).replace(/(<hh:paraProperties\b[^>]*\bitemCnt=")(\d+)/, (m, a, n) => a + (Number(n) + 1));
  sx = sx.replace(/(<hp:p\b[^>]*\bparaPrIDRef=")\d+/, '$1999').replace(/<\/hs:sec>\s*$/, '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>머리 글</hp:t></hp:run></hp:p></hs:sec>');
  c.setText('Contents/header.xml', header); c.setText(secPath, sx);
  const ex = new HwpxDoc(c);
  const sk = buildSkeleton(ex, { from: 's0/p1' });
  assert.equal(sk.lead, '0%');
  const target = loadDoc(bytes);
  target.insertDocumentAfter(0, 0, loadDoc(sk.bytes), { intoEmpty: true, importBinaries: true });
  const t0 = target.sections[0];
  const ppT = /paraPrIDRef="(\d+)"/.exec(t0.xml.slice(t0.bodyParas[0].start, t0.bodyParas[0].end))[1];
  assert.match(target.header.block('paraPr', ppT), /<hh:lineSpacing\b[^>]*\bvalue="0"/);
  assert.equal(target.text('s0/p1', 'final'), '머리 글');
  assert.equal(buildSkeleton(ex, { from: 's0/p1', to: 's0/p1' }).lead, '0%');
});
