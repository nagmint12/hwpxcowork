// MCP 작업 도구(server/mcp2.js — 작업 도구 다섯 task·read·ask·edit·finish, docs/MCP_REDESIGN_2026-11-16.md) 회귀 시험. 모델을 부르지 않는다.
//  · 순수 함수: op 꼴 검사, 범위 글, 도구 범위, 안내 길이
//  · 임시 서버: 맡기 → (읽기) → 고치기(done) 로 끝난다. 보통 문서의 글·문단·표·서식·메모와
//    떠 있는 글상자 문서의 개체 → 본문(미리 해 보기·제안·적용·되돌리기)
//  · Codex 실행기: 작업 도구의 허용·고정, 첫 입력(요청 내용), 실행기용 요청 내용 REST
//  2026-12-03 MCP 는 v3 하나(사용자 지시) — 예전 연결(v1·lean)·문단 보기 연결(v2)과의 비교·연결 고르기(--v1·--v2·--mcp 1|2)는 뺐고,
//  나머지는 v3 꼴로 본다: task 는 텍스트 둘(요청 내용 JSON · 본문·TSV 문맥), 본문 읽기의 표는 TSV 블록, edit 영수증에는 apply_check
//   node --test tests/mcp_v2_flow.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { floatingDoc } from './helpers/floating-doc.mjs';
import { MAX_SERVER_INSTRUCTIONS } from '../server/mcp.js';
import { mcpToolset, keepsTool, taskInstructions, TASK_TOOLS, HUMAN_DECISION_TOOLS } from '../server/mcp2.js';
import { parseOps, prepareOps, OP_NAMES, HIDDEN_OPS, V3_ONLY_OPS, opsGuide, OPS_BRIEF, opsBrief } from '../server/mcp2/ops.js';
import { rangePicker, pageLines } from '../server/mcp2/views.js';
import { buildInstructions, CHANNEL_INSTRUCTIONS, CHANNEL_RESERVE, FALLBACK_INSTRUCTIONS, instructionsBudget } from '../server/bridge.js';
import { codexToolPolicy, validateCodexJob } from '../server/codex-mcp.js';
import { codexMcpPrompt, codexCodeModeHint } from '../server/codex-ai.js';
import { EDITOR_INSTRUCTIONS_V2, taskEditorInstructions } from '../server/editor-instructions.js';
import { activityItem } from '../server/activity.js';

const texts = (result) => (result.content || []).filter((c) => c.type === 'text').map((c) => c.text);
const textOf = (result) => texts(result).join('\n');
// v3 결과의 JSON 은 첫 텍스트다. task 의 둘째 텍스트(본문·TSV 문맥 <document_context>…)는 시험에서 brief.context 로 붙여 본다
// (실행기용 REST …/brief 는 같은 내용을 JSON 하나의 context 칸으로 준다)
const json = (result) => {
  assert.ok(!result.isError, textOf(result));
  const [first, ...rest] = texts(result);
  const value = JSON.parse(first);
  if (rest.length && value && typeof value === 'object') value.context = rest.join('\n');
  return value;
};
const errorOf = (result) => { assert.equal(result.isError, true, textOf(result).slice(0, 200)); return textOf(result); };

async function connect(srv, who, { query = '', headers = {} } = {}) {
  const client = new Client({ name: 'v3-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp${query}`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens[who]}`, ...headers } } });
  await client.connect(transport);
  return { client, call: (name, args = {}) => client.callTool({ name, arguments: args }), close: async () => { await transport.terminateSession().catch(() => {}); await client.close().catch(() => {}); } };
}

test('순수 함수: op 꼴 검사·범위 글·도구 범위·안내 길이', () => {
  // op 꼴: 틀린 op 는 번호와 그 op 의 꼴을 알려 준다
  const bad = parseOps([{ op: 'replace', at: 's0/p1', find: '가', with: '나' }, { op: 'replace', at: 's0/p1' }, { op: 'nope' }, { op: 'table', after: 's0/p1', rows: [] }]);
  assert.deepEqual(bad.ok.map((x) => x.name), ['replace']);
  assert.deepEqual(bad.errors.map((e) => e.index), [1, 2, 3]);
  assert.match(bad.errors[0].error, /ops\[1\] replace: .*꼴: \{op:'replace'/);
  assert.match(bad.errors[1].error, /모르는 op "nope"/);
  assert.equal(parseOps([]).errors.length, 1);
  assert.equal(parseOps([{ op: 'objects_to_body' }, { op: 'paper', section: 0, margins: { left: 20 } }, { op: 'header', section: 0, text: '머리말' }]).errors.length, 0);
  assert.ok(OP_NAMES.includes('objects_to_body') && OP_NAMES.includes('footer') && OP_NAMES.includes('delete_objects'));
  // 2026-11-16 밤: 2,200자 → 3,600자. 하위 에이전트 실험(docs/MCP_REDESIGN_2026-11-16.md §10)에서 18건 가운데 13건이 op 꼴을 보려고 read guide:ops 를 더 불러
  // 모든 op 를 한 줄씩 싣기로 했다(설명 +1,650자 ↔ 요청마다 읽기 한 번·3,000자). 더 늘릴 때는 같은 근거를 댄다
  // 2026-11-17(작업 C, §10.4 나-8): +250자 — table 의 unit·notes, chart 의 caption·notes, figure 의 notes 꼴. 실험 T06·P1·P2·T09 에서 이 인자가 없어
  // 단위 줄·주석을 insert 로 따로 넣거나(서식 명세와 다른 꼴) 차트 캡션을 못 달았다. 같은 날 다른 갈래가 더한 op 몫은 그 갈래가 근거와 함께 더한다
  // 2026-11-17(작업 D, §10.4 나-1): +250자 — delete_paragraphs·move_paragraphs 두 줄(242자). 실험 T10·T09 에서 문단을 지우는 op 가 없어 빈 문단 6·5개가
  // 남았고 절 옮기기가 표를 새로 만들었다 — 가장 큰 기능 구멍이라 op 꼴을 설명에 싣는다(꼴을 보려고 read guide 를 더 부르지 않게 — 위와 같은 근거)
  // 2026-11-17(작업 I): 갈래 C·D·F 가 op(unit·notes·caption, delete_paragraphs·move_paragraphs, replace_all·withdraw)를 더해 4,389자가 된 것을
  // op 마다 짧은 꼴(BRIEF — 인자 이름·필수 여부·틀리기 쉬운 규칙만, 자세한 뜻은 read view='guide' id='ops' 의 sig)로 줄여 3,192자. 한도 = 3,192 + 여유 150.
  // 더 늘릴 때는 위와 같은 근거(실험에서 그 꼴이 없어 틀리거나 지침을 더 읽었다)를 댄다
  // 2026-11-17(작업 P): +97자(3,289) — format·insert 의 pageBreakBefore. 실제 Codex Y05 는 쪽 나눔 키가 없어 장 제목을 지우고 다시 넣었다(한도는 그대로)
  // 2026-11-17(objects_to_body 안전장치): +117자(3,429) — 쪽 배경 그림도 지운다는 것·background:'behind'(+29, 실제 24쪽 PDF 변환 문서에서 남긴 배경 그림이 옮긴 글
  // 16쪽을 덮었다)와 쪽을 넘는 표 잇기·되풀이 머리행을 버린 줄로 알림·join_pages:false(+88, 같은 실행에서 모델이 join_pages:false 로 표 24개를 냈다). 한도 = 3,429 + 여유 40
  // 2026-11-18(사용자 결정 — 한/글 차트 개체는 숨긴 op, tests/mcp_v2_hidden_chart.test.mjs): chart 줄(−290)을 빼고 figure 줄에 직접 그리는 법(+215)을 실어 3,354자. 한도는 그대로
  // 2026-11-18(여러 문단 서식·스타일 들여오기 — tests/mcp_v2_restyle.test.mjs, §15): +421자(3,775) — format 의 범위·표 대상(+206)과 styles 줄(+215).
  // 실제 Codex 실행이 '표준서식에 맞춰줘'를 표 칸마다 format op 3,141개로 냈다(op 한도 오류 → 1,900개 미리 해 보기 120초 시간 초과 → 6분 뒤 칸 서식 포기):
  // 표 전체를 한 op 로 주는 꼴과 스타일을 들여오는 길이 설명에 없었다. 한도 = 3,775 + 여유 45
  // 2026-11-19(표 칸 안 문단 — tests/mcp_v2_cell_paragraphs.test.mjs, §17): +135자(3,910) — replace 의 칸 주소·whole 줄바꿈(+78), insert 의 칸 안 넣기(+12), delete_paragraphs 의
  // 칸 문단(+45). 실제 Codex 실행 3건(gpt-6.2-sol)이 회의록 서식의 내용 칸(문단 21개)을 다시 쓰지 못했다: 칸 주소의 whole:true 가 첫 문단만 바꾸고, 칸 문단 뒤 insert 는
  // 표 밖으로 가고, delete_paragraphs 는 칸 문단을 받지 않았다 — 설명에 칸 안 문단을 다루는 길이 없었다. 한도 = 3,910 + 여유 40
  // 2026-12-03(MCP 는 v3 하나): 도구 설명에 실리는 목록은 opsBrief() = 이 기본 목록(OPS_BRIEF)의 표·칸 줄을 v3 꼴로 바꾸고 figure_edit·insert_document 두 줄을 더한 것
  // (2026-12-03 잰 값 4,713자). v3 몫의 한도는 따로 정한 적이 없어 여기서는 그 바탕인 기본 목록의 한도만 본다
  // 2026-12-07(그림 미리보기 id): figure 줄에 '|preview'·'보고 본 그대로면 svg 대신 preview:id'(+33자, 3,948 → 3,981 — 한도까지 2자 남아 있었다).
  // 근거: 운영 요청 하나(PDF 인포그래픽 → HWPX, 서버 AI)가 미리 본 SVG 14개(29,786자)를 edit 의 figure 에 글자 그대로 다시 써 출력 약 1만 토큰·생성 1분 남짓을 더 썼다 —
  // 설명에 id 로 내는 길이 없으면 모델이 svg 를 다시 쓴다. 한도 = 잰 값 + 여유 44
  // 2026-12-10(쪽 맞추기 tighten — 사용자 지시): 새 op 한 줄(+137자, 4,023 → 4,160 — 한도까지 2자 남아 있었다). 근거: 쪽 수를 맞출 때 글을 줄이는 길만 보여
  // 모델이 줄 간격·장평·자간을 허용 범위 안에서 조이는 길을 쓸 수 없었다(운영 문서 평가). 자세한 꼴·허용 범위는 guide id='tighten'·read(view='tighten') 에만. 한도 = 잰 값 + 여유 44
  assert.ok(OPS_BRIEF.length < 4205, `도구 설명의 op 목록(기본) ${OPS_BRIEF.length}자`);
  // 짧은 꼴(BRIEF)이 실제 꼴과 맞는지: 꼴 줄에 적힌 인자만으로 만든 op 가 꼴 검사(zod)를 지난다(2026-11-17 작업 I — 틀린 꼴 한 줄이 중복 제안을 남긴 일이 있다, §10.4 2차 T09)
  const briefExamples = [
    { op: 'replace', at: 's0/p1', find: '가', with: '나', occurrence: 2, style: '바탕글', reason: '까닭' }, { op: 'replace', at: 's0/p1', whole: true, with: '' }, { op: 'replace', at: { table: 's0/p3#t0', row: 0, col: 1 }, find: '', with: '값' },
    { op: 'insert', after: 's0/p1', paragraphs: [{ text: '가', style: '바탕글' }, { runs: [{ text: '굵게', char: { bold: true } }, { text: ' 보통' }] }, { text: '' }] }, { op: 'insert', after: 's0/p1', text: '' },
    { op: 'table', after: 's0/p1', rows: [['가', '나'], ['1', '2']], header_rows: 1, caption: '제목', unit: '명, %', notes: ['주: 가', '자료: 나'] }, { op: 'table', after: 's0/p1', rows: [['가']], notes: '주: 가' },
    { op: 'table_edit', table: 's0/p3#t0', ops: [{ op: 'insert_rows', row: 1, position: 'below', values: [['합계', '3']] }, { op: 'delete_rows', rows: [2] }, { op: 'fill', range: { row_from: 0, row_to: 0 }, color: '#FF0000' }] },
    { op: 'format', at: ['s0/p1', 's0/p2'], find: '가', style: '바탕글', char: { bold: true, italic: true, underline: true, sizePt: 12, font: '바탕', color: '#000000' }, paragraph: { align: 'CENTER', lineSpacing: { type: 'PERCENT', value: 160 }, indentPt: 10 } },
    // 2026-11-18: format 의 여러 문단 대상(범위·구역·'*'·표·칸 범위·이들의 목록)과 styles
    ...['s0/p3..p9', 's1', '*', 's0/p3#t0', { table: 's0/p3#t0', row_from: 0, row_to: 0, col_from: 1, col_to: 2 }, ['s0/p3..p9', 's0/p3#t0', { table: 's0/p3#t0' }, 's0/p1', { table: 's0/p3#t0', row: 0, col: 1 }]].map((a) => ({ op: 'format', at: a, style: '바탕글', char: { bold: true }, paragraph: { align: 'CENTER' } })),
    { op: 'styles', import: 'standard', define: [{ name: '새 스타일', base: '바탕글', char: { bold: true }, paragraph: { align: 'CENTER' } }] }, { op: 'styles', import: 'standard' },
    ...['s0/p3', 's0/p3..p9', 's2', '*', ['s0/p3', 's0/p5']].map((a) => ({ op: 'delete_objects', at: a, kinds: ['table', 'figure', 'shape', 'chart'] })),
    ...['s1/p8', 's1/p8..p13', ['s1/p8', 's1/p9']].map((a) => ({ op: 'delete_paragraphs', at: a })),
    // 2026-11-19: 표 칸 안 문단(칸 주소의 whole 다시 쓰기·칸 문단 뒤 넣기·칸 문단 지우기)
    { op: 'replace', at: { table: 's0/p3#t0', row: 2, col: 1 }, whole: true, with: '첫 줄\n둘째 줄' }, { op: 'insert', after: 's0/p3/n9', paragraphs: [{ text: '칸 안 문단' }] },
    ...['s0/p3/n9', 's0/p3/n9..n12', ['s0/p3/n9', 's0/p3/n11']].map((a) => ({ op: 'delete_paragraphs', at: a })),
    { op: 'move_paragraphs', at: 's1/p8..p9', after: 's1/p20' }, { op: 'move_paragraphs', at: 's1/p8', before: 's1/p2' },
    { op: 'objects_to_body', remove_rest: true, drop: ['s0/p0:L3'] }, { op: 'objects_to_body', at: 's1' },
    { op: 'memo', at: 's0/p1', text: '의견', find: '가' }, { op: 'memo', reply_to: 'memo3', text: '답' },
    { op: 'alternatives', at: 's0/p1', find: '가', options: [{ text: '나', reason: '까닭' }, { text: '다' }] },
    { op: 'fill', fields: [{ name: '이름', value: '홍길동', occurrence: 0 }] },
    { op: 'toc', after: 's0/p1', create_if_missing: true, apply_styles: true, one_line: true, apply_now: true }, { op: 'toc', at: 's0/p5' },
    { op: 'chart', after: 's0/p1', chart: { type: 'bar', title: '제목', categories: ['가'], series: [{ name: '값', values: [1] }] }, width_mm: 100, height_mm: 60, caption: '제목', notes: '주: 가' },
    { op: 'chart', after: 's0/p1', chart: { type: 'line' }, source_table: { table: 's0/p3#t0', header_row: 0, category_col: 0, value_cols: [1], data_rows: [1, 2] } },
    { op: 'figure', after: 's0/p1', svg: '<svg xmlns="http://www.w3.org/2000/svg"/>', caption: '제목', notes: ['주: 가'], width_mm: 80 }, { op: 'figure', replace: 's0/p5', attachment_id: 'a1' },
    { op: 'replace_all', find: '가', with: '나', at: 's1', word: true, ignore_case: true }, { op: 'replace_all', find: '가', with: '나' },
    { op: 'withdraw', pids: [12, 13] }, { op: 'withdraw', all: true },
    { op: 'paper', section: 1, margins: { left: 20, right: 20, top: 15, bottom: 15, header: 10, footer: 10 }, width_mm: 210, height_mm: 297, orientation: 'landscape' },
    { op: 'header', section: 0, text: '머리말' }, { op: 'footer', section: 0, clear: true }, { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', start: 1 }, { op: 'page_number', section: 0, clear: true },
    // 2026-12-04 조판 부호(§31): code 는 v3 끝 줄(CODE_BRIEF), insert 의 paragraphs[].codes 는 서버가 숨긴 insert_coded 로 푼다
    { op: 'code', action: 'insert', kind: 'new_number', at: 's0/p1', num: 1 }, { op: 'code', action: 'update', code: 's0/p1#c0', num: 0 }, { op: 'code', action: 'delete', code: 's0/p1#c0' },
    { op: 'insert', after: 's0/p1', paragraphs: [{ text: '제1장', codes: [{ kind: 'new_number', num: 1 }] }] },
    { op: 'insert_coded', after: 's0/p1', paragraphs: [{ text: '제1장', codes: [{ kind: 'new_number', num: 1 }] }] },
    // 2026-12-10 쪽 맞추기(§40): 줄 간격 내리기·목표 줄 간격·장평·자간 — 대상은 format 의 여러 문단 꼴과 같다
    { op: 'tighten', at: 's1/p3..p40', line_down: 10, condense: 95, reason: '쪽 맞추기' }, { op: 'tighten', at: ['s1', { table: 's0/p3#t0' }], line: 150 }, { op: 'tighten', at: '*', condense: 98 },
  ];
  assert.deepEqual(parseOps(briefExamples).errors, []);
  // v3 에 더한 op(V3_ONLY_OPS — 문서 끼워 넣기 2026-11-20 §21·그림 캡션 자리)는 기본 목록에 없고 도구 설명의 목록(opsBrief())에 끝 줄로 있다(시험 tests/mcp_insert_document.test.mjs).
  // 숨긴 op 는 v3 에만 있는 것도 목록에 싣지 않는다(2026-12-03 운영 나무의 table_like — table 의 외부 like 를 서버가 푸는 안쪽 이름)
  for (const name of OP_NAMES.filter((n) => !V3_ONLY_OPS.includes(n))) assert.ok(briefExamples.some((x) => x.op === name) || ['section', 'split_section', 'merge_section', 'master_page', 'restyle'].includes(name), `BRIEF 예시가 없는 op: ${name}`);
  for (const name of OP_NAMES.filter((n) => !['section', 'split_section', 'merge_section', 'master_page', 'footer', ...HIDDEN_OPS, ...V3_ONLY_OPS].includes(n))) {
    assert.match(OPS_BRIEF, new RegExp(`op:'${name}'`), `OPS_BRIEF 에 없는 op: ${name}`);
    assert.match(opsBrief(), new RegExp(`op:'${name}'`), `opsBrief() 에 없는 op: ${name}`);
  }
  for (const name of V3_ONLY_OPS) {
    assert.doesNotMatch(OPS_BRIEF, new RegExp(`op:'${name}'`));
    if (HIDDEN_OPS.includes(name)) assert.doesNotMatch(opsBrief(), new RegExp(`op:'${name}'`), `숨긴 op 가 v3 목록에 있다: ${name}`);
    else assert.match(opsBrief(), new RegExp(`op:'${name}'`));
  }
  for (const name of HIDDEN_OPS) for (const list of [OPS_BRIEF, opsBrief()]) assert.doesNotMatch(list, new RegExp(`op:'${name}'`), `숨긴 op 가 op 목록에 있다: ${name}`);
  for (const list of [OPS_BRIEF, opsBrief()]) assert.match(list, /section·split_section·merge_section·master_page/);
  assert.match(opsGuide(), /objects_to_body/); assert.match(opsGuide('table_edit'), /delete_rows/);
  // 범위 글
  assert.equal(rangePicker(null), null); assert.equal(rangePicker('*'), null);
  const one = rangePicker('s1/p3'); assert.deepEqual([one(1, 3), one(1, 4), one(0, 3)], [true, false, false]);
  const span = rangePicker('s0/p3..p5'); assert.deepEqual([span(0, 2), span(0, 3), span(0, 5), span(0, 6)], [false, true, true, false]);
  const cross = rangePicker('s0/p3..s2/p1'); assert.deepEqual([cross(1, 99), cross(2, 1), cross(2, 2)], [true, true, false]);
  const sec = rangePicker('s2'); assert.deepEqual([sec(2, 0), sec(2, 500), sec(1, 0)], [true, true, false]);
  assert.equal(rangePicker('s0/p3/n2')(0, 3), true, '중첩 주소는 그 본문 문단');
  assert.throws(() => rangePicker('3쪽'), (e) => e.code === 'BAD_RANGE');
  // 줄 자르기
  const lines = Array.from({ length: 10 }, (_, i) => ({ text: `줄 ${i} ${'가'.repeat(20)}` }));
  const p1 = pageLines(lines, { maxChars: 80 }); const p2 = pageLines(lines, { from: p1.to, maxChars: 100000 });
  assert.equal(p1.done, false); assert.equal(p2.done, true);
  assert.equal([p1.text, p2.text].join('\n'), lines.map((l) => l.text).join('\n'));
  // 도구 범위(머리글 X-Hwpx-Tools 또는 ?tools=): core | all(기본·모르는 값)
  assert.equal(mcpToolset({ url: '/mcp?tools=core', headers: {} }), 'core');
  assert.equal(mcpToolset({ url: '/mcp', headers: { 'x-hwpx-tools': 'core' } }), 'core');
  assert.equal(mcpToolset({ url: '/mcp', headers: { 'x-hwpx-tools': 'nope' } }), 'all');
  for (const name of TASK_TOOLS) assert.ok(keepsTool(name, 'core'));
  for (const name of ['read_document', 'propose_changes', 'get_request', 'start_request', 'complete_request', 'add_memo', 'get_edit_workspace']) assert.equal(keepsTool(name), false, name);
  for (const name of ['review_change_request', 'create_document']) { assert.equal(keepsTool(name), true, name); assert.equal(keepsTool(name, 'core'), false, name); }
  // 사람이 정할 반영·거절·되돌리기는 MCP 에 싣지 않는다(2026-12-01 사용자 결정 — 웹 REST 에만)
  for (const name of HUMAN_DECISION_TOOLS) for (const toolset of ['all', 'core']) assert.equal(keepsTool(name, toolset), false, `${name}(${toolset})`);
  assert.equal(keepsTool('claim_orchestration_task'), false, '멀티에이전트 협업 도구는 2026-12-01 기능째 지웠다');
  assert.equal(keepsTool('preview_figure', 'core'), true);
  // 안내 길이: 서버 안내는 브리지 몫 안, 채널 안내는 채널 몫(CHANNEL_RESERVE)보다 길지 않게(브리지가 그 값으로 서버 안내 몫을 셈한다)
  assert.ok(taskInstructions('가'.repeat(20)).length <= MAX_SERVER_INSTRUCTIONS);
  assert.ok(taskInstructions('가'.repeat(20), { toolset: 'core' }).length <= MAX_SERVER_INSTRUCTIONS);
  assert.ok(CHANNEL_INSTRUCTIONS.length <= CHANNEL_RESERVE);
  assert.ok(FALLBACK_INSTRUCTIONS.length <= instructionsBudget(true));
  const built = buildInstructions(taskInstructions('홍길동'), { channel: true });
  assert.ok(built.length <= 2048 && built.startsWith(CHANNEL_INSTRUCTIONS) && /task/.test(built) && !/start_request|propose_changes/.test(built));
  assert.ok(EDITOR_INSTRUCTIONS_V2.length < 2500 && !/propose_|get_request|read_document/.test(EDITOR_INSTRUCTIONS_V2));
  assert.ok(!/propose_|get_request|read_document/.test(taskEditorInstructions()));
  // 진행 기록 줄(문서 글·찾는 글은 싣지 않는다)
  assert.equal(activityItem('task', {}).label, '요청을 맡음');
  assert.equal(activityItem('read', { view: 'layout', at: 's0/p0', find: '비밀' }).label, '개체 배치 읽기 · s0/p0');
  assert.equal(activityItem('edit', { ops: [{ op: 'replace' }, { op: 'replace' }, { op: 'objects_to_body' }] }, { value: { completed: true } }).label, '수정 제안 2 · 개체 → 본문 · 완료');
  assert.equal(activityItem('edit', { ops: [{ op: 'table' }], dry_run: true }, { value: { failed: [{}] } }).label, '미리 해 보기 · 표 제안(1건은 다시 내야 함)');
  assert.equal(activityItem('finish', { error: 'x' }).label, '실패로 기록');
});

test('임시 서버: 작업 도구 다섯으로 맡기 → 읽기 → 고치기(done) 가 된다', async (t) => {
  const srv = await startServer({ ai: 'off' });
  const open = [];
  t.after(async () => { for (const c of open) await c.close(); await srv.stop(); });
  const api = srv.api('a');
  const doc = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'tutorial', '결과보고서.hwpx'));
  const D = `/api/docs/${doc.id}`;
  const paragraphs = await api(`${D}/paragraphs`);
  const para = paragraphs.find((p) => !p.parent && p.text.includes('일정 부분 기여한 것으로 보인다')) || paragraphs.find((p) => !p.parent && p.text.trim().length > 40);
  const find = para.text.includes('보인다') ? '보인다' : para.text.trim().slice(0, 6);
  const start = [...para.text.slice(0, para.text.indexOf(find))].length;
  const make = async (body) => (await api(`${D}/requests`, { method: 'POST', body: { route: 'queue', ...body } })).request;

  // 도구 목록: core 는 작업 도구 다섯 + 그림·스킬 파일(예전 연결과의 비교는 2026-12-03 연결과 함께 뺐다 — 연결을 밝히는 길은 tests/mcp_v3_only.test.mjs)
  const v3 = await connect(srv, 'a', { query: '?tools=core' }); open.push(v3);
  const tools = (await v3.client.listTools()).tools;
  assert.deepEqual(tools.map((x) => x.name).sort(), ['ask', 'edit', 'export_figure', 'export_skill_resource', 'finish', 'preview_figure', 'read', 'read_skill_resource', 'save_result_file', 'task']);
  const size = JSON.stringify(tools.map((x) => ({ name: x.name, description: x.description, inputSchema: x.inputSchema }))).length;
  // 2026-11-16 밤: 9,500자 → 10,400자(op 목록을 모두 싣기로 한 만큼 — 위 OPS_BRIEF 한도와 같은 근거)
  // 2026-11-17(작업 C, §10.4 나-8): +250자 — 위 OPS_BRIEF 의 unit·notes·caption 꼴과 같은 몫(도구 설명에 op 목록이 그대로 실린다)
  // 2026-11-17(작업 D, §10.4 나-1): +300자 — delete_paragraphs·move_paragraphs 의 op 꼴 두 줄과 ops 이름 목록(enum)
  // 2026-11-17(작업 I): 갈래 C·D·F 의 op 를 다 더한 11,300자(o200k 4,295토큰)를 OPS_BRIEF 짧은 꼴·edit·read 설명 줄이기로 9,852자(3,562토큰 —
  // node scripts/measure-mcp2.mjs --tokens)로. 한도 = 9,852 + 여유 200
  // 2026-11-17(작업 P): 9,949자 — 위 OPS_BRIEF 의 pageBreakBefore 몫(+97)
  // 2026-11-17(작업 Q): 10,017자 — finish 의 부분 달성 규칙·paper orientation 값·빈 ops dry_run·sparse(+118), edit 설명 한 구절을 줄이고 ops 의 minItems 를 뺌(−50)
  // 2026-11-17(objects_to_body 안전장치): 10,134자 — 위 OPS_BRIEF 의 objects_to_body 줄 몫(+117). 한도 = 10,134 + 여유 40
  // 2026-11-18(한/글 차트 개체는 숨긴 op — tests/mcp_v2_hidden_chart.test.mjs): 8,773자(−1,361) — op 목록의 chart 줄을 빼고 figure 줄에 직접 그리는 법을 실음(−75),
  // ops 의 이름 목록(enum)을 뺌(−330쯤 — 숨긴 이름을 드러내지 않게), preview_figure 를 새 연결 이름·svg 만으로(chart 자료 스키마 −950쯤). 한도 = 8,773 + 여유 47
  // 2026-11-18(여러 문단 서식·스타일 들여오기): 9,254자(+481) — 위 OPS_BRIEF 몫(+421)과 read 의 styles 보기(+60). 한도 = 9,254 + 여유 46
  // 2026-11-19(표 칸 안 문단 — §17): 위 OPS_BRIEF 몫(+135), read 의 at 에 표 칸 주소(설명 +62·입력 꼴 +230쯤 — 실제 Codex 실행 3건 모두 첫 호출이 read(at:{table,row,col})였고
  // 입력 검사에서 거절됐다), 칸 안 문단 나눔 ¶ 와 칸 주소 뜻(task·edit 설명 +88). 어림 9,770자 — 한도 = 어림 + 여유 80(검증에서 잰 값으로 맞춘다)
  // 2026-12-03(MCP 는 v3 하나): 위 한도는 v2 도구 정의의 것이다. 지금 나가는 v3 도구 정의(edit 의 opsBrief()·read 의 TSV·targets 설명)는 잰 값 11,561자 —
  // v3 core 의 한도는 정해 둔 것이 없어 잰 값 + 여유 90 으로 둔다(늘어나면 위와 같은 근거를 댄다)
  // 2026-12-04(조판 부호 op — §31): edit 설명의 CODE_BRIEF 한 줄(+150)과 read 의 codes 보기(설명·이름 +37)로 잰 값 11,748자(+187). 근거: 사용자 지시 — 머리말·새 번호 등
  // 조판 부호를 넣고 고칠 op 가 없었다. 종류별 값은 물을 때만(guide id='code') — tests/mcp_codes.test.mjs 가 바꾸기 전 대비 +400자 안인지 본다. 한도 = 잰 값 + 여유 92
  // 2026-12-04(검토 보기 — §33): read 의 preview 보기(view 이름 + 설명 한 마디)로 잰 값 11,786 → 11,849자(+63). 근거: 운영 실측 — 자동 글머리와 글의 '- ' 가
  // '- -' 로 찍힌 것을 글 읽기로는 못 봤다. 자세한 꼴은 물을 때만(guide id='preview'). 한도 = 잰 값 + 여유 91
  // 2026-12-07(그림 미리보기 id): edit 의 opsBrief() figure 줄(+33)과 preview_figure 설명(돌려주는 id·edit 의 {op:'figure', preview:id} 로 내는 길)로 잰 값 12,051자.
  // 근거: 운영 요청 하나가 미리 본 SVG 14개(29,786자)를 edit 에 글자 그대로 다시 썼다(출력 약 1만 토큰) — 예전 설명이 '같은 svg 로 낸다'고 시켰다. 한도 = 잰 값 + 여유 89
  // 2026-12-09(웹 파일 받기 — 사용자 지시: 모든 AI 경로에서 웹 검색·웹 파일 첨부, ChatGPT 전용 같은 제한 없음): save_result_file(url·file 참조 → 첨부)을 core 에 더해
  // 잰 값 12,873자(+822 — 설명 한 단락과 url·file·file_name 입력 꼴). get_attachment_file 은 실행기에 겹치는 길(read view='attachment'·download_attachment_file)이 있어 core 에 넣지 않았다. 한도 = 잰 값 + 여유 90
  // 2026-12-10(서식 작업 4-1 웹 페이지 링크 — docs/FORMAT_WORK_PLAN_2026-12-09.md): save_result_file 설명에 '주소가 HTML 페이지면 saved:false 와 첨부 링크 후보 links,
  // 고른 url 로 다시 부른다' 한 구절(+99)로 잰 값 12,972자. 근거: 서식 파일을 올린 게시글 주소를 받으면 예전에는 그 HTML 을 첨부로 저장했고, 모델이 파일 주소를 다시 찾아야 했다. 한도 = 잰 값 + 여유 90
  // 2026-12-10(서식 작업 1단계 — docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1): edit 의 op 꼴(OPS_BRIEF) format at 에 {same_as:'s0/p12'}(같은 꼴 전체) 한 구절(+35)로 잰 값 13,007자.
  // 근거: 같은 꼴 문단 전체를 op 하나로 — 예전에는 문단 주소를 하나씩 읽어 적었다. 한도는 그대로(13,062 = 12,972 + 90 안)
  // 2026-12-10(서식 묶음 — docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-4, 사용자 결정 3): edit 입력 꼴의 bundle:'format' 칸(+99)으로 잰 값 13,106자. 근거: 서식 바꾸기
  // 여러 op 를 제안 하나로 검토·반영(되돌리기도 묶음째) — 칸 설명은 '이런 묶음이 있다'만. 한도 = 잰 값 + 여유 90
  // 레인 C(서식 점검 — read 의 view 'check' 한 마디, +53)를 합친 나무에서 다시 잰 값 13,159자 — 한도는 그대로(13,196)
  // 2026-12-11(이 한도를 넘긴 채 반영된 넷을 반영 전 사본으로 하나씩 되돌려 잼 — artifacts/perf-fill-20261211): 잰 값 14,602자(+1,443).
  //  · 12-10 13:12 dry_run 그대로 저장(r20261210-dry-run-commit) +918 — edit 입력 꼴 dry_run_id·patch(ops 는 생략 가능)와 edit 설명의 그 길 한 문장.
  //    근거: 실제 요청이 dry_run 으로 맞춘 13KB ops 를 그대로 다시 쓰고 쪽 수를 맞출 때마다 통째로 다시 써 10분 38초 중 약 6분을 잃었다
  //  · 12-10 13:47 dry_run 사본 쪽 그림·점검(r20261210-dry-run-preview-check) +135 — read 입력 꼴 dry_run_id·설명 두 구절(저장 전 모습을 보는 길)
  //  · 12-10 15:59 쪽 맞추기(r20261210-fit-pages, 사용자 지시) +148 — op 꼴 tighten 한 줄(+137)·read view 'tighten'(+11)
  //  · 12-11 07:20 공동 서버 파일 경계(r20261211-file-boundary, 사용자 지시) +185 — save_result_file 설명(실행기 PC 에서 받기·첨부 종류·압축은 작업 폴더에서, +84),
  //    read 설명(HWP·HWPX 첨부 aid 를 본문처럼 보는 보기, +101)
  //  · 12-11 13:58 긴 기관 서식(r20261211-longform-agency) +57 — patch 설명에 merge 의 뜻(맨 윗 키 단위·null = 지우기) 한 구절
  //  · 12-11 성능·fill·쪽 맞추기 위험 판(r20261211-perf-fill, 사용자 지시) +10 — read dry_run_id 설명에 view 'tighten'(dry_run 사본의 거의 빈 쪽 안) — 잰 값 14,612자, 한도 그대로
  // 한도 = 잰 값 + 여유 90(12-11 13:58 판 기준)
  //  · 12-20 TSV 칸 문단(사용자 결정) +12 — edit 의 표 op 꼴 '칸 글 줄바꿈 = 칸 안 줄 나눔' → '칸 안 문단(⏎ = 문단 안 줄바꿈)' — 잰 값 14,701자, 한도 = 잰 값 + 여유 30
  //  · 12-21 표·그림 번호 점검 +84(read 의 view 'numbering' — 이름 12·설명 72) · 여러 수준 차례 +27(toc 의 styles?·lists?·replace?) ·
  //    12-26 넣는 문단의 꼴(insert 'style?(빼면 앞 문단 꼴)') +7 · 표 줄 −9 — 잰 값 14,810자, 한도 = 잰 값 + 여유 30
  //  · 12-28 요약 뒤 복구 길(사용자 지시) +96 — read 의 view 'dry_run'(미리 해 본 편집의 op 원문, 이름 10·설명 76)과 dry_run_id 설명의 그 이름(+10). 근거: 대화가 요약으로 바뀐 뒤
  //    dry_run_id + patch 로 고치려던 실행이 op 원문을 찾으려고 자기 세션 파일을 명령으로 뒤졌다(명령을 끈 요청에는 그 길도 없다). 쓰는 법은 응답의 목차·목록이 알려 주므로 설명은 짧게 뒀다
  // 이 한도는 바깥 제약이 아니라 늘어나는 것을 알아채려고 스스로 정한 값이다. 바깥 제약은 도구 하나의 설명 길이(Claude Code 4,096자)이고 tests/claude_cli_ai.test.mjs 가 본다
  //  · 12-29 edit 의 글 칸 texts(사용자 지시) +268, Claude 연결이면 '먼저 texts 에' 한 문장까지 +350. 근거: 배열 인자 속 한글은 Claude 의 다음 호출부터 글자마다 약 3.6토큰 더 되읽힌다
  //    (한글 10,045자 +36,253토큰 ↔ texts +154토큰 — test-lab 실행 1302) — 위 복구 길과 합쳐 14,810 → 15,256자(큰 쪽), 한도 = 잰 값 + 여유 34
  //  · 12-30 구분 줄과 헷갈리는 글은 배열로(사용자 결정) +8 — texts 설명의 앞 글을 줄이고 한 구절을 넣음. Claude 연결 15,281 → 15,289자, 한도 그대로
  assert.ok(size < 15290, `v3(core) 도구 정의 ${size}자`);
  assert.match(v3.client.getInstructions(), /task\(맡기/);
  const all = await connect(srv, 'a'); open.push(all);
  const allNames = (await all.client.listTools()).tools.map((x) => x.name);
  assert.ok(allNames.includes('task') && allNames.includes('create_document') && !allNames.some((n) => /orchestration/.test(n)) && !allNames.includes('read_document') && !allNames.includes('propose_changes'));
  assert.ok(!HUMAN_DECISION_TOOLS.some((n) => allNames.includes(n)), '반영·거절·되돌리기는 MCP 에 없다(사람만)');

  // 맡기: 대기 요청이 없으면 none, 있으면 요청 내용(지시·대상·얼개·주변 글·할 일)
  assert.deepEqual(json(await v3.call('task')), { none: true });
  const r1 = await make({ kind: 'instruct', instruction: '‘보인다’ 말고, 적절한 표현으로', target: { ref: para.ref, text: find, start, end: start + [...find].length } });
  const brief = json(await v3.call('task'));
  assert.deepEqual([brief.doc_id, brief.request_id, brief.attempt, brief.status, brief.kind], [doc.id, r1.rid, 1, 'working', 'instruct']);
  assert.equal(brief.instruction, '‘보인다’ 말고, 적절한 표현으로');
  assert.deepEqual(brief.target, { ref: para.ref, text: find, start, end: start + [...find].length });
  assert.match(brief.map, /^문서 「.+」: 구역 \d+ · 본문 문단 [\d,]+ · 글 [\d,]+자/);
  assert.ok(!brief.map.includes('⚠'));
  // v3: 문맥은 둘째 텍스트(본문·TSV) — 대상 문단과 앞뒤 2문단(대상 표시 * 는 없다 — 대상은 target.ref)
  assert.equal(brief.surface, 'v3');
  assert.ok(brief.context.startsWith('<document_context>\n') && brief.context.includes(`[${para.ref}]`) && brief.context.includes(para.text.slice(0, 20)), '대상 문단이 문맥에');
  assert.ok(brief.context.split('\n').filter((l) => /^\[s\d+\/p\d+\]/.test(l)).length <= 5, '대상과 앞뒤 2문단');
  assert.match(brief.todo, /edit/); assert.match(brief.todo, new RegExp(`request_id=${r1.rid}·expected_attempt=1`));
  assert.ok(!('claim' in brief) && !('contextItems' in brief) && !('formattingHeader' in brief) && !('outcome' in brief));
  assert.ok(JSON.stringify(brief).length < 3500, `요청 내용 ${JSON.stringify(brief).length}자`);
  // 실행기용 요청 내용 REST 는 task 응답과 같은 내용(JSON 하나 — 문맥은 context 칸)
  const rest = await api(`${D}/requests/${r1.rid}/brief`);
  assert.deepEqual({ ...rest, claim: undefined }, { ...brief, claim: undefined });
  // 다른 세션은 맡지 못한다(CLAIMED)
  const other = await connect(srv, 'a', { headers: { 'X-Hwpx-Agent-Session': 'other-session' } }); open.push(other);
  assert.match(errorOf(await other.call('task', { doc_id: doc.id, request_id: r1.rid })), /오류\(CLAIMED\)/);

  // 읽기: 본문(범위·찾기·이어 읽기)·제목 얼개·표·서식·op 안내
  const around = textOf(await v3.call('read', { doc_id: doc.id, at: para.ref }));
  assert.ok(around.includes(`[${para.ref}]`) && around.includes(para.text.slice(0, 20)));
  const found = textOf(await v3.call('read', { doc_id: doc.id, find }));
  assert.ok(found.includes(`[${para.ref}]`) && /검색 결과 \d+건/.test(found));
  const first = textOf(await v3.call('read', { doc_id: doc.id, max_chars: 1000 }));
  const cursor = /cursor='(v3:text:[^']+)'/.exec(first)?.[1];
  assert.ok(cursor, '길면 끊고 cursor 를 준다');
  const next = textOf(await v3.call('read', { doc_id: doc.id, cursor, max_chars: 1000 }));
  assert.ok(next.includes('<document_context>') && next !== first);
  assert.match(errorOf(await v3.call('read', { doc_id: doc.id, view: 'outline', cursor })), /오류\(BAD_CURSOR\)/);
  assert.match(textOf(await v3.call('read', { doc_id: doc.id, view: 'outline' })), /\[s\d+\/p\d+\] 〔/);
  assert.match(textOf(await v3.call('read', { doc_id: doc.id, view: 'map' })), /^문서 「/);
  const tableList = textOf(await v3.call('read', { doc_id: doc.id, view: 'tables' }));
  const tableKey = /(s\d+\/p\d+(?:\/n\d+)*#t\d+) \d+×\d+/.exec(tableList)?.[1];
  assert.ok(tableKey, tableList.slice(0, 200));
  const tableText = textOf(await v3.call('read', { doc_id: doc.id, view: 'tables', id: tableKey }));
  assert.match(tableText, new RegExp(`▦ ${tableKey.replace(/[#/]/g, '\\$&')} 표 \\d+×\\d+ · TSV r0\\.\\.r\\d+`));   // v3: 표는 TSV 블록
  const fmt = json(await v3.call('read', { doc_id: doc.id, view: 'format', at: para.ref }));
  assert.ok(fmt.paragraphs || fmt.refs || fmt.styles, JSON.stringify(fmt).slice(0, 200));
  assert.match(errorOf(await v3.call('read', { doc_id: doc.id, view: 'format' })), /오류\(BAD_ARGS\)/);
  assert.match(textOf(await v3.call('read', { doc_id: doc.id, view: 'guide', id: 'ops' })), /objects_to_body/);
  assert.match(textOf(await v3.call('read', { doc_id: doc.id, view: 'objects' })), /표|그림|없습니다/);

  // 고치기: 틀린 op 가 하나라도 있으면 아무것도 저장하지 않는다
  const ids = { doc_id: doc.id, request_id: r1.rid, expected_attempt: 1 };
  const refused = json(await v3.call('edit', { ...ids, ops: [{ op: 'replace', at: para.ref, find, with: '판단된다' }, { op: 'replace', at: para.ref, find: '문서에 없는 글 XYZ', with: '가' }, { op: 'insert', after: para.ref, text: '새 문단', style: '없는 스타일' }] }));
  assert.equal(refused.saved.length, 0); assert.match(refused.failed[0].error, /없는 스타일/);
  assert.equal((await api(`${D}/proposals`)).length, 0);
  // 한 호출에 글·문단(스타일 이름)·표·서식·메모를 모아 내고 done 으로 완료까지
  const styleName = (/〔([^〕]+)〕/.exec(around) || [])[1];
  const chars = [...para.text]; const boldFind = (start >= 4 ? chars.slice(0, 4) : chars.slice(-4)).join('');
  const done = json(await v3.call('edit', { ...ids, done: '요청한 표현을 고치고 보충 문단과 표를 제안했습니다.', ops: [
    { op: 'replace', at: para.ref, find, with: '판단된다', reason: '단정 표현으로' },
    { op: 'insert', after: para.ref, paragraphs: [{ text: '보충 문단 하나', ...(styleName ? { style: styleName } : {}) }, { text: '' }] },
    { op: 'table', after: para.ref, rows: [['구분', '값'], ['가', '1']], caption: '시험 표' },
    // 서식은 바꿈과 겹치지 않는 글에(2026-11-17: 바꿀 글(find)에 굵게를 주면 [모두 반영]에서 바꿈 뒤 그 글이 없어 STALE — done 이 완료를 막는다, tests/page_estimate.test.mjs '완료 막기')
    { op: 'format', at: para.ref, find: boldFind, char: { bold: true } },
    { op: 'memo', at: para.ref, text: '근거 수치 확인 필요' },
  ] }));
  assert.equal(done.completed, true); assert.ok(!done.failed);
  assert.deepEqual(done.saved.map((x) => x.op), [0, 1, 1, 2, 3, 4]);
  assert.ok(done.saved.slice(0, 5).every((x) => Number.isInteger(x.pid)) && done.saved[5].memo);
  const state = await api(`${D}/requests/${r1.rid}`);
  assert.equal(state.status, 'done');
  const proposals = await api(`${D}/proposals`);
  assert.deepEqual(proposals.map((p) => [p.type, p.rid]), [['replace', r1.rid], ['insert', r1.rid], ['insert', r1.rid], ['table', r1.rid], ['format', r1.rid]]);
  assert.equal(proposals[0].replace, '판단된다');
  if (styleName) assert.ok(proposals[1].format?.styleId != null, '스타일 이름 → 번호');
  assert.equal(proposals[2].blank, true);
  const activity = await api(`${D}/requests/${r1.rid}/activity`);
  assert.deepEqual(activity.items.map((i) => i.label).filter((l) => !/조판 확인/.test(l)).slice(0, 2), ['요청을 맡음', `문서 읽기 · ${para.ref}`]);
  assert.ok(activity.items.some((i) => /수정 제안 · 문단 추가 · 표 제안 · 서식 제안 · 의견 · 완료/.test(i.label)), JSON.stringify(activity.items.map((i) => i.label)));
  // 끝난 요청에는 더 쓰지 못한다
  const closed = json(await v3.call('edit', { ...ids, ops: [{ op: 'memo', at: para.ref, text: '늦은 의견' }] }));
  assert.equal(closed.stopped, 'REQUEST_CLOSED');

  // 표 칸 고치기(표 열쇠·줄·칸), 문단 통째 바꾸기(whole), 쓰기 없이 끝내기
  const r2 = await make({ kind: 'review', instruction: '', target: { scope: 'document' } });
  const b2 = json(await v3.call('task', { doc_id: doc.id, request_id: r2.rid }));
  assert.deepEqual(b2.target, { scope: '문서 전체' }); assert.match(b2.todo, /memo/);
  // 짧은 문서는 문서 전체가 요청 내용에 실린다(읽기 호출이 필요 없다). 긴 문서는 앞부분만 싣고 more 에 이어 읽을 자리를 준다
  assert.ok(!b2.more && b2.context.includes('[s1/p16]') && b2.context.includes(`▦ ${tableKey}`), b2.more);
  const cellEdit = json(await v3.call('edit', { doc_id: doc.id, request_id: r2.rid, ops: [{ op: 'replace', at: { table: tableKey, row: 0, col: 0 }, whole: true, with: '고친 머리 칸' }] }));
  assert.equal(cellEdit.saved.length, 1, JSON.stringify(cellEdit));
  assert.match(json(await v3.call('edit', { doc_id: doc.id, request_id: r2.rid, ops: [{ op: 'replace', at: { table: tableKey, row: 999, col: 0 }, find: '', with: '가' }] })).failed[0].error, /칸이 없습니다/);
  const fin = json(await v3.call('finish', { doc_id: doc.id, request_id: r2.rid, summary: '머리 칸 표현을 고쳤습니다.' }));
  assert.deepEqual([fin.request_id, fin.status], [r2.rid, 'done']);
  const r3 = await make({ kind: 'review', instruction: '', target: { ref: para.ref } });
  json(await v3.call('task', { doc_id: doc.id, request_id: r3.rid }));
  assert.match(errorOf(await v3.call('finish', { doc_id: doc.id, request_id: r3.rid, summary: '끝' })), /오류\(NO_RESULTS\)/);
  assert.equal(json(await v3.call('finish', { doc_id: doc.id, request_id: r3.rid, no_changes_reason: '대상 문단을 읽었고 고칠 곳이 없습니다.' })).status, 'done');
  const r4 = await make({ kind: 'review', instruction: '', target: { ref: para.ref } });
  json(await v3.call('task', { doc_id: doc.id, request_id: r4.rid }));
  assert.equal(json(await v3.call('finish', { doc_id: doc.id, request_id: r4.rid, error: '첨부를 읽지 못했습니다' })).status, 'failed');
});

test('임시 서버: 떠 있는 글상자 문서 — 요청 내용이 배치 보기를 가리키고 objects_to_body 한 번으로 제안·적용·되돌리기가 된다', async (t) => {
  const srv = await startServer({ ai: 'off' });
  const open = [];
  t.after(async () => { for (const c of open) await c.close(); await srv.stop(); });
  const api = srv.api('a');
  const COLS = [5200, 14000, 11000, 17600];
  const rows = (n, from) => Array.from({ length: n }, (_, i) => [i === 0 ? '분류' : '', `Action${from + i}`, '없음', `설명 글 ${from + i} 번째 줄`]);
  const source = await floatingDoc({ pages: [
    { title: '동작 목록', pageNumber: '1', table: { cols: COLS, header: true, merge: [[1, 0, 6]], rows: [['기능', 'Action', 'ParameterSet', 'explanation'], ...rows(6, 1)] } },
    { pageNumber: '2', table: { cols: COLS, merge: [[0, 0, 5]], rows: rows(5, 7).map((r) => ['', ...r.slice(1)]) } },
  ] });
  const doc = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await source.save()), '동작목록.hwpx');
  const D = `/api/docs/${doc.id}`;
  const before = (await api(`${D}/paragraphs`)).length;
  const req = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문서 전체의 내용을 표로 만들고 불필요한 양식 및 개체는 삭제해줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  const v3 = await connect(srv, 'a', { query: '?tools=core' }); open.push(v3);

  // v3: 요청 내용의 문맥은 본문 보기(글상자 조각마다 편집 주소 줄)이고, 배치 요약은 할 일이 가리키는 read(view='layout') 에 있다
  // (v2 는 요청 내용의 문맥 자체가 배치 요약이었다 — 그 꼴은 2026-12-03 v2 와 함께 뺐다)
  const brief = json(await v3.call('task'));
  assert.match(brief.map, /⚠ 글의 100%가 떠 있는 글상자 안에 있다/);
  assert.match(brief.todo, /read\(view='layout'\)/);
  assert.match(brief.context, /\[s0\/p0\/n21\] \(글상자\) Action3/);
  // 요청 내용 JSON(첫 텍스트)은 작게 — 문맥(둘째 텍스트, 이 문서 2,024자)은 따로 센다
  assert.ok(JSON.stringify({ ...brief, context: undefined }).length < 2500, `요청 내용 ${JSON.stringify({ ...brief, context: undefined }).length}자`);
  const summary = textOf(await v3.call('read', { doc_id: doc.id, view: 'layout' }));
  assert.match(summary, /\[s0\/p0\] 글상자 \d+ · 선 \d+ · 면 1 → L1 "동작 목록" · 표 7×4\(머리 1줄 — 첫 줄: 기능 \| Action \| ParameterSet \| explanation\) · L2 "1"\(쪽 번호\)/);
  assert.match(summary, /objects_to_body 로 옮기면: 표 1개 — ① s0\/p0~s1\/p0 12줄×4칸\(합친 칸 1\) · 문단 1개 · 버릴 줄 2개\(쪽 번호\)/);
  // 본문 보기(v3)는 글상자 조각을 편집 주소와 함께 싣는다. 배치 보기(자세히)는 줄 번호와 표 줄
  const text = textOf(await v3.call('read', { doc_id: doc.id }));
  assert.match(text, /\[s0\/p0\/n21\] \(글상자\) Action3/);
  const layout = textOf(await v3.call('read', { doc_id: doc.id, view: 'layout', at: 's0/p0' }));
  assert.match(layout, / L1 동작 목록\n 표 7×4 \(머리 1줄\)\n  r0 \| 기능 \| Action \| ParameterSet \| explanation \|\n  r1 \| 분류 \| Action1 \| 없음 \| 설명 글 1 번째 줄 \|\n  r2 \| ↑ \| Action2 /);
  assert.match(layout, / L2 1 {2}← 쪽 번호로 보임/);

  // 미리 해 보기: 저장하지 않고 결과와 새 주소를 보여 준다
  const ids = { doc_id: doc.id, request_id: req.rid, expected_attempt: 1 };
  const dry = json(await v3.call('edit', { ...ids, ops: [{ op: 'objects_to_body' }], dry_run: true }));
  assert.equal(dry.dry_run, true);
  assert.match(dry.structure.labels[0], /^개체 → 본문: 표 1개\(12×4\) · 문단 1개 · 글상자·선 \d+개 지움 · 쪽 번호 2줄 버림 · 구역 2→1 · 여백 좌우 20mm$/);
  assert.match(dry.structure.result[0].text, /빠진 글자 0\)$/);
  assert.match(dry.structure.after, /^\[s0\/p0\] 〔.+〕 동작 목록\n\[s0\/p1\]\n▦ s0\/p1#t0 표 12×4 · 병합 r1c0:r11c0\n▦ s0\/p1#t0 표 12×4 · TSV r0\.\.r11\n기능\tAction\tParameterSet\texplanation\n분류\tAction1\t/);
  assert.equal((await api(`${D}/proposals`)).length, 0);

  // 제안(쪽 구성 제안 하나) + 완료
  const out = json(await v3.call('edit', { ...ids, ops: [{ op: 'objects_to_body' }], done: '글상자·선으로 흩어져 있던 내용을 표 하나와 제목 문단으로 옮기고 기존 개체를 정리했습니다.' }));
  assert.equal(out.completed, true); assert.deepEqual(out.structure.ops, [0]);
  assert.deepEqual(out.structure.result[0].tables.map((x) => [x.rows, x.cols, x.merges, x.pages]), [[12, 4, 1, 2]]);
  const [p] = await api(`${D}/proposals`);
  assert.deepEqual([p.type, p.status, p.rid], ['page_layout', 'pending', req.rid]);
  assert.ok(!('layoutUndo' in p));
  // 사람이 적용 → 문서가 표와 제목 문단으로
  await api(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
  const after = await api(`${D}/paragraphs`);
  assert.deepEqual(after.filter((x) => !x.parent).map((x) => x.text), ['동작 목록', '']);
  const tables = await api(`${D}/tables`);
  assert.deepEqual(tables.map((x) => [x.key, x.rows, x.cols]), [['s0/p1#t0', 12, 4]]);
  assert.deepEqual(tables[0].cells.filter((c) => c.rowSpan > 1).map((c) => [c.row, c.col, c.rowSpan, c.text]), [[1, 0, 11, '분류']]);
  const map = textOf(await v3.call('read', { doc_id: doc.id, view: 'map' }));
  assert.match(map, /구역 1 · 본문 문단 2 · .* · 표 1 · 그림 0$/);
  // 되돌리기 → 글상자 문서로 돌아온다
  await api(`${D}/proposals/${p.pid}/undo`, { method: 'POST', body: {} });
  assert.equal((await api(`${D}/paragraphs`)).length, before);

  // 개체 지우기 범위(문서 전체)와 대상이 없을 때
  const req2 = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '도형을 모두 지워줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  json(await v3.call('task'));
  const del = json(await v3.call('edit', { doc_id: doc.id, request_id: req2.rid, ops: [{ op: 'delete_objects', at: '*', kinds: ['shape'] }] }));
  assert.deepEqual(del.saved.map((x) => x.ref), ['s0/p0', 's1/p0']);
  assert.match(json(await v3.call('edit', { doc_id: doc.id, request_id: req2.rid, ops: [{ op: 'delete_objects', at: '*', kinds: ['figure'] }] })).failed[0].error, /지울 개체\(figure\)가 없습니다/);

  // 같은 호출에 objects_to_body 와 delete_objects 를 함께 내면(2026-11-16 실제 Codex 가 그렇게 냈다) 옮기는 문단의 개체 지우기는 따로 제안하지 않고
  // 쪽 구성 제안 하나에 합친다 — 따로 두면 먼저 반영했을 때 옮길 글이 사라지고 나중에 반영하면 대상이 없다
  const req3 = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '표로 옮기고 필요 없는 개체는 지워줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  json(await v3.call('task', { doc_id: doc.id, request_id: req3.rid }));
  const bothOps = [{ op: 'objects_to_body', join_pages: true }, { op: 'delete_objects', at: '*', kinds: ['shape'], reason: '표로 옮긴 뒤 남는 개체를 지웁니다.' }];
  const dryBoth = json(await v3.call('edit', { doc_id: doc.id, request_id: req3.rid, ops: bothOps, dry_run: true }));
  assert.deepEqual(dryBoth.notes.map((x) => x.op), [1]);
  const both = json(await v3.call('edit', { doc_id: doc.id, request_id: req3.rid, ops: bothOps, done: '글상자 내용을 표로 옮기고 개체를 정리했습니다.' }));
  assert.equal(both.completed, true); assert.equal(both.saved, undefined); assert.equal(both.failed, undefined);
  assert.match(both.notes[0].note, /^ops\[0\] objects_to_body 가 옮기는 문단 2개의 개체 지우기는 그 제안에 합쳤습니다\(따로 제안하지 않음\)/);
  const mine = (await api(`${D}/proposals`)).filter((x) => x.rid === req3.rid);
  assert.deepEqual(mine.map((x) => x.type), ['page_layout']);
  assert.deepEqual(mine[0].pageLayout.ops[0].remove_rest, [{ kinds: ['shape'], at: ['s0/p0', 's1/p0'] }]);
  await api(`${D}/proposals/${mine[0].pid}/apply`, { method: 'POST', body: {} });
  assert.deepEqual((await api(`${D}/tables`)).map((x) => [x.key, x.rows, x.cols]), [['s0/p1#t0', 12, 4]]);
  await api(`${D}/proposals/${mine[0].pid}/undo`, { method: 'POST', body: {} });

  // 두 호출로 나눠 내도 같다: 앞선 호출의 objects_to_body 제안이 대기 중이면 같은 요청의 개체 지우기를 따로 만들지 않는다
  const req4 = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '표로 옮기고 필요 없는 개체는 지워줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  json(await v3.call('task', { doc_id: doc.id, request_id: req4.rid }));
  const first = json(await v3.call('edit', { doc_id: doc.id, request_id: req4.rid, ops: [{ op: 'objects_to_body' }] }));
  const second = json(await v3.call('edit', { doc_id: doc.id, request_id: req4.rid, ops: [{ op: 'delete_objects', at: '*', kinds: ['shape'] }], done: '글상자 내용을 표로 옮겼습니다.' }));
  assert.equal(second.completed, true); assert.equal(second.saved, undefined);
  assert.match(second.notes[0].note, new RegExp(`^이 요청이 앞서 낸 objects_to_body 제안\\(#${first.structure.pid}\\)이 그 문단 2개의`));
  assert.deepEqual((await api(`${D}/proposals`)).filter((x) => x.rid === req4.rid).map((x) => x.type), ['page_layout']);

  // 실행기의 도구 연결이 쓰기 직전에 보는 선점 상태(문서를 읽지 않는다): 맡은 세션만 mine
  const req5 = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '확인', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  // 2026-12-03 실행기 제어 REST 로 칸이 늘었다(expires·asked_attempt·by·run_settings·instruction_hidden·error) — 앞 여섯 칸은 그대로
  const six = ({ doc_id, request_id, attempt, status, mine, expired }) => ({ doc_id, request_id, attempt, status, mine, expired });
  const unclaimed = await api(`${D}/requests/${req5.rid}/claim`);
  assert.deepEqual(six(unclaimed), { doc_id: doc.id, request_id: req5.rid, attempt: 1, status: 'pending', mine: false, expired: true });
  assert.deepEqual([unclaimed.expires, unclaimed.asked_attempt, unclaimed.instruction_hidden, unclaimed.error], [null, null, false, null]);
  const worker = await connect(srv, 'a', { query: '?tools=core', headers: { 'X-Hwpx-Agent-Session': 'claim_s1' } }); open.push(worker);
  json(await worker.call('task', { doc_id: doc.id, request_id: req5.rid }));
  const claimed = await api(`${D}/requests/${req5.rid}/claim`, { headers: { 'X-Hwpx-Agent-Session': 'claim_s1' } });
  assert.deepEqual(six(claimed), { doc_id: doc.id, request_id: req5.rid, attempt: 1, status: 'working', mine: true, expired: false });
  assert.ok(claimed.expires, '맡은 시간 끝');
  const other = await api(`${D}/requests/${req5.rid}/claim`, { headers: { 'X-Hwpx-Agent-Session': 'claim_s2' } });
  assert.deepEqual([other.status, other.mine, other.expired], ['working', false, false]);
  const asB = await srv.api('b')(`${D}/requests/${req5.rid}/claim`, { headers: { 'X-Hwpx-Agent-Session': 'claim_s1' } });
  assert.equal(asB.mine, false, '맡은 세션 id 를 흉내 내도 사용자가 다르면 mine 이 아니다');
  assert.equal((await api.res(`${D}/requests/999/claim`)).status, 404);
});

test('같은 호출의 objects_to_body 와 delete_objects: 옮기는 문단의 개체 지우기는 그 op 에 합치고 나머지만 따로 제안한다', async () => {
  const COLS = [8000, 20000, 19800];
  const table = { cols: COLS, header: true, rows: [['이름', '값', '설명'], ['가', '1', '첫째']] };
  const make = () => floatingDoc({ pages: [{ title: '첫 쪽', table }, { title: '둘째 쪽', table }] });
  const prep = (doc, ops) => { const parsed = parseOps(ops); assert.deepEqual(parsed.errors, []); return prepareOps(doc, parsed.ok); };
  // 옮기는 문단(s0/p0)만 합치고, 옮기지 않는 문단(s1/p0)의 개체 지우기는 따로 제안으로 — op 차례가 바뀌어도 같다
  const part = prep(await make(), [{ op: 'delete_objects', at: '*', kinds: ['shape'] }, { op: 'objects_to_body', at: 's0/p0', remove_rest: ['figure'] }]);
  assert.deepEqual(part.errors, []);
  assert.deepEqual(part.steps.map((s) => s.kind), ['proposals', 'structure']);
  assert.deepEqual(part.steps[0].items.map((x) => [x.input.type, x.input.ref]), [['delete', 's1/p0']]);
  assert.deepEqual(part.steps[1].ops[0].remove_rest, [{ kinds: ['figure'] }, { kinds: ['shape'], at: ['s0/p0'] }]);
  assert.deepEqual(part.notes.map((x) => x.op), [0]);
  // 종류를 주지 않은 개체 지우기(모든 종류)와 종류를 준 것은 따로 싣고, 같은 종류는 한 항목으로 모은다
  const many = prep(await make(), [{ op: 'objects_to_body' }, { op: 'delete_objects', at: 's0/p0' }, { op: 'delete_objects', at: 's1/p0', kinds: ['shape'] }, { op: 'delete_objects', at: ['s0/p0'], kinds: ['shape'] }]);
  assert.deepEqual(many.steps.map((s) => s.kind), ['structure']);
  assert.deepEqual(many.steps[0].ops[0].remove_rest, [{ at: ['s0/p0'] }, { kinds: ['shape'], at: ['s1/p0', 's0/p0'] }]);
  assert.deepEqual(many.notes.map((x) => x.op), [1, 2, 3]);
  // objects_to_body 가 없으면 예전 그대로(문단마다 개체 지우기 제안), 그 op 가 옮길 것이 없는 문단을 가리키면 합치지 않는다
  const plain = prep(await make(), [{ op: 'delete_objects', at: '*', kinds: ['shape'] }]);
  assert.deepEqual([plain.steps[0].items.map((x) => x.input.ref), plain.notes], [['s0/p0', 's1/p0'], []]);
  // 없는 구역을 가리킨 objects_to_body 는 그 op 번호로 알린다(아무것도 저장하지 않는다)
  const bad = prepareOps(await make(), parseOps([{ op: 'objects_to_body', at: 's9' }]).ok);
  assert.match(bad.errors[0].error, /^ops\[0\] objects_to_body: /);
  // 앞선 호출에서 낸 objects_to_body 제안(대기 중)이 옮길 문단의 개체 지우기는 따로 제안하지 않고 알린다 — 그 밖의 문단은 그대로 제안
  const delAll = parseOps([{ op: 'delete_objects', at: '*', kinds: ['shape'] }]).ok;
  const after = prepareOps(await make(), delAll, { earlier: [{ pid: 7, at: '*' }] });
  assert.deepEqual([after.errors, after.steps, after.notes.map((x) => x.op)], [[], [], [0]]);
  assert.match(after.notes[0].note, /^이 요청이 앞서 낸 objects_to_body 제안\(#7\)이 그 문단 2개의 글상자·선을 옮기고 지웁니다 — 개체 지우기를 따로 제안하지 않았습니다/);
  const afterPart = prepareOps(await make(), delAll, { earlier: [{ pid: 7, at: 's1/p0' }] });
  assert.deepEqual([afterPart.steps[0].items.map((x) => x.input.ref), afterPart.notes.length], [['s0/p0'], 1]);
});

test('Codex 실행기: 작업 도구의 허용·고정과 첫 입력', async () => {
  const job = { type: 'request', docId: 'doc_1', requestId: 3, attempt: 2, surface: 'v3' };
  assert.equal(validateCodexJob(job), job);
  const { surface: _surface, ...noSurface } = job;
  assert.equal(validateCodexJob(noSurface), noSurface, 'surface 가 없으면 v3');
  assert.throws(() => validateCodexJob({ ...job, surface: 'v5' }));
  assert.throws(() => validateCodexJob({ ...job, surface: 'v4' }));   // v4(2026-12-01 실험)는 2026-12-02 보류로 지웠다
  assert.throws(() => validateCodexJob({ ...job, surface: 'v2' }));   // v2 는 2026-12-03 지웠다
  assert.throws(() => validateCodexJob({ ...job, workflow: 'content_format' }));
  // 쓰기 직전 확인(claimState — REST …/requests/:rid/claim, 문서를 읽지 않는다)은 꼭 준다(예전 연결의 get_request 확인 길은 2026-12-03 지웠다)
  assert.throws(() => codexToolPolicy(job), (e) => e.code === 'MCP_SCOPE');
  let state = { attempt: 2, status: 'working', mine: true, expired: false }; let asked = 0;
  const policy = codexToolPolicy(job, { claimState: async () => { asked += 1; return state; } });
  for (const name of ['task', 'read', 'ask', 'edit', 'finish', 'preview_figure', 'export_figure', 'download_attachment_file', 'upload_result_file']) assert.equal(policy.allows(name), true, name);
  for (const name of ['read_document', 'propose_changes', 'get_request', 'start_request', 'complete_request', 'apply_proposal', 'claim_orchestration_task']) assert.equal(policy.allows(name), false, name);
  // 읽기는 문서만, 쓰기는 요청·시도까지 고정하고 쓰기 직전에 요청 상태를 확인한다
  assert.deepEqual(await policy.bind('read', { view: 'layout' }), { view: 'layout', doc_id: 'doc_1' });
  assert.equal(asked, 0);
  assert.deepEqual(await policy.bind('task', {}), { doc_id: 'doc_1', request_id: 3, expected_attempt: 2 });
  assert.equal(asked, 0, 'task 는 쓰기 직전 확인을 하지 않는다');
  assert.deepEqual(await policy.bind('edit', { ops: [{ op: 'objects_to_body' }], done: '끝' }), { ops: [{ op: 'objects_to_body' }], done: '끝', doc_id: 'doc_1', request_id: 3, expected_attempt: 2 });
  assert.equal(asked, 1);
  await assert.rejects(() => policy.bind('edit', { doc_id: 'other', ops: [] }), (e) => e.code === 'MCP_SCOPE');
  await assert.rejects(() => policy.bind('finish', { request_id: 9 }), (e) => e.code === 'MCP_SCOPE');
  await assert.rejects(() => policy.bind('read_document', {}), (e) => e.code === 'MCP_SCOPE');
  assert.deepEqual(await policy.bind('edit', { ops: [{ op: 'memo', at: 's0/p0', text: '가' }] }), { ops: [{ op: 'memo', at: 's0/p0', text: '가' }], doc_id: 'doc_1', request_id: 3, expected_attempt: 2 });
  asked = 0; await policy.bind('read', {}); await policy.bind('task', {});
  assert.equal(asked, 0, '읽기·task 는 확인하지 않는다');
  for (const bad of [{ attempt: 3 }, { status: 'done' }, { status: 'failed' }, { mine: false }, { expired: true }, { expired: undefined }]) {
    state = { attempt: 2, status: 'working', mine: true, expired: false, ...bad };
    await assert.rejects(() => policy.bind('finish', { summary: '끝' }), (e) => e.code === 'REQUEST_CLOSED', JSON.stringify(bad));
  }
  // 첫 입력(v3): 요청 내용 JSON 은 <request_brief> 안(태그 문자는 < 로 무디게), 본문·TSV 문맥은 그 뒤 <document_context>(서버가 안쪽 태그를 이미 무디게 해 둔다)
  const context = '<document_context>\n[s0/p0] 글 ＜/document_context> 뒤\n</document_context>';
  const brief = { surface: 'v3', doc_id: 'doc_1', request_id: 3, attempt: 2, instruction: '표로 <b>바꿔</b> </request_brief> 끝', context };
  const prompt = codexMcpPrompt(job, brief);
  assert.match(prompt, /문서=doc_1 요청=3 시도=2/);
  assert.equal(prompt.split('<request_brief>').length, 2); assert.equal(prompt.split('</request_brief>').length, 2);
  assert.equal(prompt.split('<document_context>').length, 2); assert.equal(prompt.split('</document_context>').length, 2);
  const body = prompt.slice(prompt.indexOf('<request_brief>\n') + 16, prompt.lastIndexOf('\n</request_brief>'));
  const { context: _context, ...meta } = brief;
  assert.deepEqual(JSON.parse(body), meta);
  assert.ok(prompt.endsWith(context));
  // 2026-11-17(작업 M): 코드 모드 안내(부르는 꼴 + op 꼴 — tests/codex_ai.test.mjs 가 내용을 본다)는 따로 세고, 나머지는 예전 한도 그대로
  const hint = codexCodeModeHint(job);
  assert.equal(prompt.split(hint).length, 2);
  assert.ok(prompt.length - hint.length < 1200 + JSON.stringify(brief).length);
  // 2026-11-18: 4,298자 — OPS_BRIEF 가 3,775자가 된 몫(위 한도와 같은 근거: format 의 범위·표 대상, styles). 한도 = 4,298 + 여유 52
  // 2026-11-19(표 칸 안 문단 — §17): OPS_BRIEF 몫(+135)과 표 칸 주소 줄(+25 — read 도 칸 주소를 받는다·칸 주소 = 칸의 문단 전체). 어림 4,460자 — 한도 = 어림 + 여유 60
  // 2026-12-03(MCP 는 v3 하나): 위 한도는 v2 의 op 꼴(OPS_BRIEF)을 실은 안내의 것이다. 지금 안내는 v3 op 꼴(opsBrief() 4,713자)을 실어 잰 값 5,441자 —
  // v3 안내의 한도는 정해 둔 것이 없어 잰 값 + 여유 60 으로 둔다
  // 2026-12-04(조판 부호 op — §31, tests/mcp_codes.test.mjs): opsBrief() 끝 CODE_BRIEF 한 줄(+150)로 잰 값 5,591자 — 사용자 지시(조판 부호를 넣고 고칠 op 가 없었다)로
  // 늘 보이는 목록에는 한 줄만 싣고 종류별 값은 guide id='code' 에만 둔다. 한도 = 잰 값 + 여유 59
  // 2026-12-07(그림 미리보기 id): opsBrief() figure 줄 +33자로 잰 값 5,662자(같은 근거 — 미리 본 svg 를 다시 쓰지 않고 id 로). 한도 = 잰 값 + 여유 58
  // 2026-12-11(이 한도를 넘긴 채 반영된 셋을 반영 전 사본으로 되돌려 잼 — artifacts/perf-fill-20261211): 잰 값 6,129자. 12-10 서식 작업 레인(format at same_as 등)으로
  // 5,710자(한도 안)였고, 12-10 dry_run 그대로 저장·사본 점검(r20261210-dry-run-commit·dry-run-preview-check)의 edit 꼴 줄 꼬리(dry_run 뒤 dry_run_id·patch 꼴·
  // dry_run 사본의 쪽 그림·점검 read) +282 — 위 도구 정의 한도와 같은 근거, 12-10 쪽 맞추기(r20261210-fit-pages, 사용자 지시) opsBrief() tighten 줄 +137. 한도 = 잰 값 + 여유 60
  assert.ok(hint.length < 6189, `코드 모드 안내 ${hint.length}자`);
});

test('개인 실행기(Codex): 짧은 요청 내용을 첫 입력에 싣고 작업 도구 다섯으로 처리한다', { timeout: 60000 }, async (t) => {
  const fs = await import('node:fs/promises'); const os = await import('node:os');
  const { CodexProposer, codexToolOutputTokens } = await import('../server/codex-ai.js');
  const { createApiWorker } = await import('../server/worker.js');
  const { checkWorkerConnection, parseWorkerArgs, createWorkerAi } = await import('../scripts/ai-worker.mjs');
  const { fakeCodex } = await import('./helpers/codex-cli.mjs');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-v3-codex-'));
  const srv = await startServer({ ai: 'off' }); let worker;
  t.after(async () => { await worker?.stop(); await srv.stop(); await fs.rm(temp, { recursive: true, force: true }); });
  // 명령줄: 기본 = v3(예전 값 --mcp 1·2 를 받는 길은 tests/mcp_v3_clients.test.mjs·mcp_v3_only.test.mjs 가 본다)
  const env = { HWPX_COWORK_TOKEN: srv.tokens.a };
  assert.equal(createWorkerAi(parseWorkerArgs(['--provider', 'codex'], env), env).mcpSurface, 'v3');
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--mcp', '5'], env));
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--mcp', '4'], env));   // v4 는 2026-12-02 보류로 지웠다

  const api = srv.api('a');
  const COLS = [5200, 14000, 11000, 17600];
  const source = await floatingDoc({ pages: [{ title: '동작 목록', pageNumber: '1', table: { cols: COLS, header: true, rows: [['기능', 'Action', 'ParameterSet', 'explanation'], ['창', 'SplitAll', '없음', '창 가로 세로 나누기'], ['', 'NoSplit', '없음', '창 나누지 않음']] } }] });
  const doc = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await source.save()), '동작목록.hwpx');
  const D = `/api/docs/${doc.id}`;
  const receipt = path.join(temp, 'receipt.json');
  // 가짜 Codex 의 'v2' 몸짓 = 얼개(read view='map')를 읽고 ⚠ 면 objects_to_body 하나로 끝낸다(서버 연결은 v3 — 받침 tests/helpers/codex-cli.mjs)
  const launch = await fakeCodex(temp, { mode: 'v2', receipt });
  const ai = new CodexProposer({ model: 'fake-approved-model' }, { tempRoot: temp, env: { ...process.env, HWPX_COWORK_TOKEN: srv.tokens.a }, resolveCommand: async () => launch });
  worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: 'ChatGPT (Codex)', clientName: 'hwpx-codex-worker',
    timing: { pollMs: 80, connectTimeoutMs: 3000, callTimeoutMs: 15000, backoffMs: 30, maxBackoffMs: 60, deadMs: 5000 }, log() {} });
  assert.equal((await checkWorkerConnection(worker)).toolsReady, true, '서버가 MCP v3·실행기 제어 REST 를 안다(/api/config features.mcp3·runnerRest)');
  worker.start();
  const req = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문서 전체의 내용을 표로 만들고 불필요한 양식 및 개체는 삭제해줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  const deadline = Date.now() + 40000;
  while (worker.stats().completed + worker.stats().failed < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const sub = JSON.parse(await fs.readFile(receipt, 'utf8'));
  assert.equal(sub.error, undefined, sub.error);
  assert.deepEqual(worker.stats().completed, 1);
  const done = await api(`${D}/requests/${req.rid}`);
  assert.deepEqual([done.status, done.summary, done.execution, done.model], ['done', '새 연결로 처리했습니다.', 'tool-agent', 'fake-approved-model']);
  assert.equal(done.usage.input, 300);
  // Codex 가 본 것: 작업 도구 다섯과 파일 도구만, 짧은 지침, 첫 입력의 요청 내용
  assert.deepEqual(sub.tools, ['ask', 'download_attachment_file', 'edit', 'export_figure', 'export_skill_resource', 'finish', 'preview_figure', 'read', 'read_skill_resource', 'save_result_file', 'task', 'upload_result_file']);
  assert.match(sub.instructions, /task·read·ask·edit·finish/); assert.ok(!/propose_changes/.test(sub.instructions));
  assert.deepEqual([sub.requestContext.surface, sub.requestContext.doc_id, sub.requestContext.request_id, sub.requestContext.attempt], ['v3', doc.id, req.rid, 1]);
  // v3 첫 입력: 요청 내용(<request_brief>)의 얼개·할 일 + 본문 문맥(<document_context> — 글상자 조각과 편집 주소). 배치 요약은 할 일이 가리키는 read(view='layout')
  assert.match(sub.requestContext.map, /⚠/); assert.match(sub.requestContext.todo, /read\(view='layout'\)/);
  assert.match(sub.documentContext, /\(글상자\) SplitAll/);
  // 2026-11-17(작업 M): 코드 모드 안내(부르는 꼴 + op 꼴)는 따로 세고 나머지는 예전 한도 그대로. v3 실행기는 큰 읽기 안내(tool_output_token_limit)도 싣는다
  const hint = codexCodeModeHint({ docId: doc.id, requestId: req.rid, attempt: 1 }, { toolOutputTokens: codexToolOutputTokens() });
  assert.ok(sub.prompt.includes(hint));
  assert.ok(sub.prompt.length - hint.length < 4000, `첫 입력(안내 ${hint.length}자 뺌) ${sub.prompt.length - hint.length}자`);
  assert.equal(sub.receipt.completed, true);
  assert.match(sub.receipt.structure.labels[0], /^개체 → 본문: 표 1개\(3×4\)/);
  const proposals = await api(`${D}/proposals`);
  assert.deepEqual(proposals.map((p) => [p.type, p.rid]), [['page_layout', req.rid]]);
  const activity = await api(`${D}/requests/${req.rid}/activity`);
  // 첫 '요청을 맡음' 은 실행기의 맡기, 마지막 '완료' 는 실행기가 사용량·모델을 요청에 남기는 끝내기(server/worker.js persistNativeUsage).
  // 2026-12-03 부터 둘 다 실행기 제어 REST(POST /api/agent/requests/claim·…/start·…/finish)로 간다 — 그 길도 진행 기록 줄을 남겨야 카드가 예전처럼 보인다
  assert.deepEqual(activity.items.map((i) => i.label).filter((l) => !/조판 확인/.test(l)), ['요청을 맡음', '문서 얼개 확인', '개체 → 본문 · 완료', '완료']);
});

test('브리지와 에이전트 준비(setup-agent): v3 머리글·지침·허용 목록, 예전 연결로 준비한 작업 공간은 v3 로 바꾼다', { timeout: 60000 }, async (t) => {
  const fs = await import('node:fs'); const os = await import('node:os');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { createBridge } = await import('../server/bridge.js');
  const { main: setupAgent, mcpEntry, TASK_PERMISSIONS } = await import('../scripts/setup-agent.mjs');
  const srv = await startServer({ ai: 'off' });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-v3-agent-'));
  let bridge; let client;
  t.after(async () => { await client?.close().catch(() => {}); await bridge?.stop().catch(() => {}); await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  // 브리지: 서버에 X-Hwpx-Mcp: 3 을 보내 작업 도구 다섯(+ 내 PC 파일 도구)을 중계하고, 채널 안내가 맨 앞이다
  // (예전 인자 --v1·--v2·?v=2 를 받기만 하는 길은 tests/mcp_v3_clients.test.mjs·mcp_v3_only.test.mjs 가 본다)
  bridge = await createBridge({ url: `${srv.base}/mcp`, token: srv.tokens.a, toolset: 'core', channel: true, filesDir: path.join(tmp, 'work'), log() {} });
  assert.ok(bridge.instructions.startsWith(CHANNEL_INSTRUCTIONS) && bridge.instructions.length <= 2048 && /task\(맡기/.test(bridge.instructions));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await bridge.start(serverSide);
  client = new Client({ name: 'claude-code', version: '2.1.300' });
  await client.connect(clientSide);
  const names = (await client.listTools()).tools.map((x) => x.name).sort();
  assert.deepEqual(names, ['ask', 'download_attachment_file', 'edit', 'export_figure', 'export_skill_resource', 'finish', 'preview_figure', 'read', 'read_skill_resource', 'save_result_file', 'task', 'upload_result_file']);
  assert.deepEqual(json(await client.callTool({ name: 'task', arguments: {} })), { none: true });

  // 에이전트 준비: .mcp.json 에 --v3, CLAUDE.md 는 본보기(agent/CLAUDE.md), 허용 목록에 작업 도구 다섯
  assert.deepEqual(mcpEntry('/b.js', 'http://x/mcp', '/w').args, ['/b.js', '--channel', '--v3', '--url', 'http://x/mcp', '--files-dir', '/w']);
  assert.deepEqual(mcpEntry('/b.js', 'http://x/mcp').args, ['/b.js', '--channel', '--v3', '--url', 'http://x/mcp']);
  const dir = path.join(tmp, 'agent');
  const quiet = async (argv) => { const log = console.log; const lines = []; console.log = (s = '') => lines.push(String(s)); try { return { code: await setupAgent(argv, { ...process.env, HWPX_COWORK_TOKEN: '' }), lines }; } finally { console.log = log; } };
  const args = ['--dir', dir, '--url', `${srv.base}/mcp`, '--no-claude', '--no-server', '--no-registry'];
  const v3Guide = fs.readFileSync(path.join(root, 'agent', 'CLAUDE.md'), 'utf8');
  await quiet(args);
  const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');
  const hwpxArgs = () => JSON.parse(read('.mcp.json')).mcpServers.hwpx.args;
  assert.ok(hwpxArgs().includes('--v3') && !hwpxArgs().includes('--lean'));
  assert.equal(read('CLAUDE.md'), v3Guide); assert.ok(!fs.existsSync(path.join(dir, 'CLAUDE.v1.md')));
  assert.match(read('CLAUDE.md'), /task\(doc_id, request_id\)/); assert.ok(!/start_request/.test(read('CLAUDE.md')));
  const allow = JSON.parse(read(path.join('.claude', 'settings.json'))).permissions.allow;
  for (const p of TASK_PERMISSIONS) assert.ok(allow.includes(p), p);
  // 예전 기본(--lean 만 — 예전 연결)으로 준비된 옛 작업 공간: 다시 준비하면 v3 로 바꾸고 알린다. 예전 지침(고쳐 쓴 것도)은 CLAUDE.v1.md 로 남긴다
  // (예전 연결 본보기 agent/v1/CLAUDE.md 는 2026-12-03 지웠다 — 예전 지침 글은 그 꼴(start_request·propose_changes)을 흉내 낸다)
  const oldGuide = '# 예전 연결 지침\n- start_request 로 맡고 propose_changes 로 제안한다.\n';
  const oldDir = path.join(tmp, 'agent-old-default');
  fs.mkdirSync(oldDir, { recursive: true });
  fs.writeFileSync(path.join(oldDir, '.mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'x' }, hwpx: { command: 'node', args: ['/old/mcp-stdio.js', '--channel', '--lean', '--url', `${srv.base}/mcp`], env: { HWPX_COWORK_TOKEN: '${HWPX_COWORK_TOKEN}' } } } }));
  fs.writeFileSync(path.join(oldDir, 'CLAUDE.md'), `${oldGuide}- 내가 더한 규칙 한 줄\n`);
  const switched = await quiet(['--dir', oldDir, '--url', `${srv.base}/mcp`, '--no-claude', '--no-server', '--no-registry']);
  const oldCfg = JSON.parse(fs.readFileSync(path.join(oldDir, '.mcp.json'), 'utf8'));
  assert.ok(oldCfg.mcpServers.hwpx.args.includes('--v3') && !oldCfg.mcpServers.hwpx.args.includes('--lean') && oldCfg.mcpServers.other.command === 'x');
  assert.ok(switched.lines.some((l) => /MCP 는 v3 만 지원합니다 — v3 로 연결합니다/.test(l)), switched.lines.join('\n'));
  assert.equal(fs.readFileSync(path.join(oldDir, 'CLAUDE.md'), 'utf8'), v3Guide);
  assert.match(fs.readFileSync(path.join(oldDir, 'CLAUDE.v1.md'), 'utf8'), /내가 더한 규칙 한 줄/, '고쳐 쓴 예전 지침도 CLAUDE.v1.md 로 남긴다');

  // 서버 확인: MCP v3 를 모르는 서버(/api/config 에 features.mcp3 없음)에 준비하면 알린다 — 그 서버는 이 지침과 맞지 않는다
  const http = await import('node:http');
  const stub = http.createServer((req, res) => {
    if (req.url === '/api/config') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ name: 'hwpx-cowork', version: '0.4.0' })); return; }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => stub.close(resolve)));
  const unknown = /MCP v3\(TSV\)를 지원하지 않습니다/;
  const onOld = await quiet(['--dir', path.join(tmp, 'agent-old2'), '--url', `http://127.0.0.1:${stub.address().port}/mcp`, '--no-claude', '--no-registry']);
  assert.ok(onOld.lines.some((l) => unknown.test(l)), `옛 서버에 준비하면 알린다: ${onOld.lines.join('\n')}`);
  const onNew = await quiet(['--dir', path.join(tmp, 'agent-new'), '--url', `${srv.base}/mcp`, '--no-claude', '--no-registry']);
  assert.ok(!onNew.lines.some((l) => unknown.test(l)), onNew.lines.join('\n'));
});

test('자동 반영 문서: edit 의 done 이 완료하면서 개체 → 본문 제안을 바로 반영하고 영수증에 그 상태를 싣는다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'off' });
  const open = [];
  t.after(async () => { for (const c of open) await c.close(); await srv.stop(); });
  const api = srv.api('a');
  const source = await floatingDoc({ pages: [{ title: '동작 목록', pageNumber: '1', table: { cols: [8000, 20000, 19800], header: true, rows: [['이름', '값', '설명'], ['A', '1', '첫째 줄'], ['B', '2', '둘째 줄']] } }] });
  const doc = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await source.save()), '자동반영.hwpx');
  const D = `/api/docs/${doc.id}`;
  await api(`${D}/settings`, { method: 'PATCH', body: { aiApply: 'auto', editMode: 'realtime' } });
  const req = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '표로 정리해줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
  const v3 = await connect(srv, 'a', { query: '?tools=core' }); open.push(v3);
  json(await v3.call('task'));
  const out = json(await v3.call('edit', { doc_id: doc.id, request_id: req.rid, ops: [{ op: 'objects_to_body' }], done: '글상자를 표와 제목 문단으로 옮겼습니다.' }));
  assert.equal(out.completed, true);
  assert.equal(out.structure.status, 'applied', JSON.stringify(out));
  assert.deepEqual((await api(`${D}/tables`)).map((x) => [x.key, x.rows, x.cols]), [['s0/p1#t0', 3, 3]]);
  // 반영된 뒤의 본문 보기: 제목 문단과 표(v3 — TSV 블록, 줄마다 한 줄)
  const text = textOf(await v3.call('read', { doc_id: doc.id }));
  assert.match(text, /\[s0\/p0\] 〔.+〕 동작 목록\n\[s0\/p1\]\n▦ s0\/p1#t0 표 3×3 · TSV r0\.\.r2\n이름\t값\t설명\nA\t1\t첫째 줄\n/);
  // 표 칸을 주소(표 열쇠·줄·칸)로 고친다 — 요청 없이 낸 제안도 자동 반영 문서에서는 바로 들어간다
  const cell = json(await v3.call('edit', { doc_id: doc.id, ops: [{ op: 'replace', at: { table: 's0/p1#t0', row: 1, col: 2 }, find: '첫째', with: '첫 번째' }] }));
  assert.equal(cell.saved[0].status, 'applied', JSON.stringify(cell));
  assert.match(textOf(await v3.call('read', { doc_id: doc.id, view: 'tables', id: 's0/p1#t0' })), /\nA\t1\t첫 번째 줄\n/);
});

// 2026-11-16 밤 하위 에이전트 실험(docs/MCP_REDESIGN_2026-11-16.md §10)에서 드러나 고친 것 — 실험 문서는 연습 보고서(가상 자료, 본문 8,600자쯤)
test('실험에서 고친 것: 쪽 구성 op 의 reason · runs 만 준 문단 · 서식 보기의 범위 · 짧은 문서는 요청 내용에 전문 · 지침의 도구 이름 읽는 법', async () => {
  // 쪽 구성 op 에 다른 op 처럼 reason 을 붙여도 꼴 오류가 아니다(빼고 받는다)
  const parsed = parseOps([{ op: 'paper', section: 1, margins: { left: 25 }, reason: '여백' }, { op: 'page_number', section: 1, position: 'BOTTOM_CENTER', reason: '쪽 번호' }]);
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.ok.every((x) => !('reason' in x.op)));
  // 도구 설명의 op 목록에 모든 op 가 한 줄씩 있다(꼴만 보려고 read guide:ops 를 부르지 않게)
  for (const name of ['alternatives', 'fill', 'toc', 'figure', 'paper', 'page_number']) assert.match(opsBrief(), new RegExp(`op:'${name}'`), name);   // chart 는 숨긴 op(2026-11-18)
  assert.match(opsBrief(), /occurrence 번째\(1부터/); assert.match(opsBrief(), /runs:\[\{text, char/); assert.match(opsBrief(), /문단째 지우기는 delete_paragraphs/);   // 2026-11-17 §10.4 나-1: '문단을 지우는 op 는 없다' → 새 op 안내

  const srv = await startServer({ ai: 'off' });
  const open = [];
  try {
    const api = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx'));
    const req = (await api(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '오타를 고쳐줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
    const v3 = await connect(srv, 'a', { query: '?tools=core' }); open.push(v3);
    // 문서 전체 대상 + 짧은 문서: 끊지 않고 전문(마지막 문단까지), 이어 읽기 안내(more) 없음
    const brief = json(await v3.call('task', { doc_id: doc.id, request_id: req.rid }));
    assert.equal(brief.more, undefined, brief.more);
    assert.match(brief.context, /\[s1\/p73\]/);
    // runs 만 준 문단: 글은 조각을 이은 것 — 저장된다
    const receipt = json(await v3.call('edit', { doc_id: doc.id, request_id: req.rid, expected_attempt: 1, ops: [{ op: 'insert', after: 's1/p66', paragraphs: [{ runs: [{ text: '(요약)', char: { bold: true } }, { text: ' 본문에 있는 수치만 썼음.' }] }] }] }));
    assert.equal(receipt.saved.length, 1, JSON.stringify(receipt)); assert.equal(receipt.failed, undefined);
    const saved = (await api(`/api/docs/${doc.id}/proposals`)).find((p) => p.pid === receipt.saved[0].pid);
    assert.equal(saved.text, '(요약) 본문에 있는 수치만 썼음.');
    // 서식 보기: 범위 주소('s1/p3..p5')를 그 안의 본문 문단으로 푼다 — 안내 글은 새 연결의 이름으로
    const fmt = json(await v3.call('read', { doc_id: doc.id, view: 'format', at: 's1/p3..p5' }));
    assert.deepEqual(fmt.paragraphs.map((p) => p.ref), ['s1/p3', 's1/p4', 's1/p5']);
    assert.doesNotMatch(fmt.header.note, /get_formatting/); assert.match(fmt.header.note, /read\(view='format'/);
    assert.match(errorOf(await v3.call('read', { doc_id: doc.id, view: 'format', at: 's1/p900..p905' })), /NO_PARAGRAPH/);
    // 작성 지침(2026-12-09 지침 구조 §35): 표준서식 문서면 표준서식 지침이 지금 op 이름으로 온다(예전 도구 이름 풀이 names 는 없앴다)
    const guide = json(await v3.call('read', { doc_id: doc.id, view: 'guide' }));
    assert.equal(guide.names, undefined); assert.equal(guide.format, 'standard'); assert.match(guide.guide, /paragraphs\[\]\.style/); assert.doesNotMatch(guide.guide, /propose_|get_formatting|read_document|get_writing_guide/);
    // 차트 폭 오류는 본문 폭을 알려 준다
    const chart = json(await v3.call('edit', { doc_id: doc.id, request_id: req.rid, expected_attempt: 1, ops: [{ op: 'chart', after: 's1/p35', chart: { type: 'bar' }, source_table: { table: 's1/p35#t0', header_row: 0, category_col: 0, value_cols: [5], data_rows: [1, 2, 3, 4, 5] }, width_mm: 290 }] }));
    assert.match(chart.failed[0].error, /본문 폭 \d+(\.\d)?mm 이하/);
    // 빈 문단에 글 넣기 + 같은 문단 스타일(논문 실험 2건이 낸 꼴): 따로 제안하면 스타일 제안이 반영에서 실패한다(FORMAT_PARAGRAPH_RANGE) → replace 하나로 합쳐 낸다
    const blank = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'));
    const req2 = (await api(`/api/docs/${blank.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '제목을 넣어줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
    json(await v3.call('task', { doc_id: blank.id, request_id: req2.rid }));
    const titled = json(await v3.call('edit', { doc_id: blank.id, request_id: req2.rid, expected_attempt: 1, done: '제목을 넣었습니다',
      ops: [{ op: 'replace', at: 's0/p0', find: '', with: '논문 제목' }, { op: 'format', at: 's0/p0', style: '&본문제목' }, { op: 'insert', after: 's0/p0', text: '본문 첫 문단' }] }));
    assert.equal(titled.saved.length, 2, JSON.stringify(titled)); assert.match(titled.notes[0].note, /replace 에 합쳤습니다/); assert.equal(titled.completed, true);
    const resolved = await api(`/api/docs/${blank.id}/requests/${req2.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.equal(resolved.counts.failed, 0, JSON.stringify(resolved.results)); assert.equal(resolved.counts.applied, 2);
    // [hwpx-cowork] 2026-12-04 사용자 지시: 빈 문서 맨 앞의 작업 기록 메모는 줄 간격 0% 의 제 문단(s0/p0) — AI 가 빈 첫 문단에 쓴 제목은 그 다음 문단(s0/p1)
    // (종전: 제목이 s0/p0 에, 메모가 그 제목을 감쌈). 서버 _emptyDocMemo ② — 대기 제안이 첫 문단 안에 쓰면 맨 앞에 메모 문단을 새로 넣고 주소를 민다.
    const memoPara = json(await v3.call('read', { doc_id: blank.id, view: 'format', at: 's0/p0' }));
    assert.equal(memoPara.paragraphs[0].text, '', '첫 문단 = 작업 기록 메모 문단(글 없음)');
    const titleFmt = json(await v3.call('read', { doc_id: blank.id, view: 'format', at: 's0/p1' }));
    assert.equal(titleFmt.paragraphs[0].text, '논문 제목');
    assert.equal(titleFmt.header.styles.find((x) => x.id === titleFmt.paragraphs[0].styleId)?.name, '&본문제목');
    // 누름틀을 이름만으로 채우기: 이름이 같은 칸이 둘이면 제안도 둘 — 영수증이 op 번호와 맞고 done 까지 처리된다
    // (고치기 전: 저장 단계가 한 항목을 둘로 나눠 영수증을 만들다 예외 — 제안은 저장됐는데 오류 응답이 가고 요청이 완료되지 않았다)
    const form = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'tests', 'fixtures', 'field_fill_seed.hwpx'));
    const req3 = (await api(`/api/docs/${form.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '누름틀을 채워줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request;
    json(await v3.call('task', { doc_id: form.id, request_id: req3.rid }));
    const filled = json(await v3.call('edit', { doc_id: form.id, request_id: req3.rid, expected_attempt: 1, done: '누름틀을 채웠습니다',
      ops: [{ op: 'fill', fields: [{ name: '신청인', value: '홍길동' }, { name: '날짜', value: '2026. 11. 16.' }] }] }));
    // 2026-11-17(작업 F — §10.4 나-10): 같은 op 의 제안 셋 이상은 영수증 한 줄 { op, pids, count }
    assert.equal(filled.saved.length, 1, JSON.stringify(filled)); assert.equal(filled.saved[0].op, 0); assert.equal(filled.saved[0].count, 3); assert.equal(filled.failed, undefined); assert.equal(filled.completed, true);
    assert.equal((await api(`/api/docs/${form.id}/requests/${req3.rid}`)).status, 'done');
    // replace 의 style 인자로도 같다(글과 스타일을 한 제안으로)
    assert.equal(parseOps([{ op: 'replace', at: 's0/p0', find: '', with: '제목', style: '&본문제목' }]).errors.length, 0);
  } finally { for (const c of open) await c.close(); await srv.stop(); }
});
