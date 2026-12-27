// 표 꼴(look — engine/agency/table-look.js, 2026-12-03 사용자 지시 '장 끼워 넣기를 쓰지 않는다 — 표·그림 서식을 정확히 묘사해 AI 가 그리게').
// 예시 표 → 꼴(JSON) → 새 표에 입힘: 칸 선·배경(그러데이션 포함)·칸 너비·합계 줄 병합이 예시와 같은지, 열 수가 다르면 첫·끝 열 꼴을 지키는지, 고정 꼴은 크기가 같아야 하는지.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { extractTableLook, planTableLook, applyTableLook, lookSummary, parseLine } from '../engine/agency/table-look.js';
import { readBorderFill, gradientSpec } from '../engine/table-edit.js';
import { docBytesSync } from '../engine/toc.js';
import { editorEngine } from '../server/toc-engine.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const bfOf = (doc, id) => String(doc.header.block('borderFill', id) || '').replace(/\sid="\d+"/, '');
function cells(doc, key) {
  const { sec, t } = doc._tableTarget(key); const xml = sec.xml.slice(t.start, t.end);
  return [...xml.matchAll(/<hp:tc\b[^>]*>[\s\S]*?<\/hp:tc>/g)].map((m) => {
    const g = (tag, k) => (new RegExp(`<${tag}\\b[^>]*\\s${k}="([^"]*)"`).exec(m[0]) || [])[1];
    return { r: +g('hp:cellAddr', 'rowAddr'), c: +g('hp:cellAddr', 'colAddr'), span: `${g('hp:cellSpan', 'rowSpan')}x${g('hp:cellSpan', 'colSpan')}`, w: +g('hp:cellSz', 'width'), bf: bfOf(doc, g('hp:tc', 'borderFillIDRef')) };
  });
}

test('자료 표 꼴: 머리행·본문·합계 줄 — 줄 수가 달라도 머리행·첫 본문 줄 선·배경·칸 너비 = 예시, 합계 줄 병합', () => {
  const ex = loadDoc(makeAgency('A').bytes);
  const [, dataT] = ex.tables();
  // 예시 표 끝 줄을 '합계' 줄로(합계 줄 꼴 시험)
  const look = extractTableLook(ex, dataT.key, { header_rows: 1, total_row: true });
  assert.equal(look.kind, 'grid'); assert.equal(look.header_rows, 1); assert.ok(look.total);
  assert.equal(look.col_widths_mm.length, dataT.cols);
  assert.match(lookSummary(look), /^자료 표 3열.*머리행 1 · 합계 줄/);
  const doc = blank();
  const rows = [['구분', 'A', 'B'], ['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9'], ['합계', '', '18']];
  const res = doc.insertTableAfter(0, 0, { rows, headerRows: 1 });
  applyTableLook(doc, res.tableKey, look, { headerRows: 1, merges: [] });
  const a = cells(ex, dataT.key); const b = cells(doc, res.tableKey);
  const row = (list, r) => list.filter((x) => x.r === r).map(({ span, w, bf }) => ({ span, w, bf }));
  assert.deepEqual(row(b, 0), row(a, 0), '머리행');
  assert.deepEqual(row(b, 1).map((x) => x.w), row(a, 1).map((x) => x.w), '첫 본문 줄 칸 너비');
  assert.deepEqual(row(b, 4).map((x) => x.bf), row(a, dataT.rows - 1).map((x) => x.bf), '합계 줄 = 예시 끝 줄 꼴');
});

test('자료 표 꼴: 열 수가 다르면 첫 열·끝 열 꼴은 그대로, 가운데 열은 꼴의 가운데 열 · 열 너비는 옮기지 않고 표 폭만', () => {
  const ex = loadDoc(makeAgency('A').bytes);
  const [, dataT] = ex.tables();
  const look = extractTableLook(ex, dataT.key, { header_rows: 1, total_row: false });
  const plan = planTableLook(look, 3, 5, { headerRows: 1 });
  // [2026-12-25(9)] 예전에는 첫·끝 열 너비를 예시대로 두고 가운데를 고르게 나눴다 — 이제 열 너비는 새 표의 글 길이로 정한다(applyTableLook, tests/table_widths_by_text.test.mjs)
  assert.equal(plan.widthsMm, null); assert.ok(Math.abs(plan.fitMm - (look.width_mm || look.col_widths_mm.reduce((a, b) => a + b, 0))) < 0.004, '표 폭은 꼴 그대로');
  const hdr = plan.cells.filter((c) => c.row === 0);
  const lk0 = look.header[0].cells;
  assert.deepEqual(hdr[0].sides.left, parseLine(lk0[0].lines.left), '첫 열 왼쪽 선 = 꼴 첫 열');
  assert.deepEqual(hdr[4].sides.right, parseLine(lk0.at(-1).lines.right), '끝 열 오른쪽 선 = 꼴 끝 열');
});

test('고정 꼴: 줄×칸이 꼴과 다르면 고칠 길과 함께 거절 · 그러데이션 채우기(hc:gradation) 꼴 그대로', () => {
  const ex = loadDoc(makeAgency('A').bytes);
  const [titleT] = ex.tables();
  const look = extractTableLook(ex, titleT.key, { kind: 'fixed' });
  assert.throws(() => planTableLook(look, look.rows + 1, look.cols), (e) => e.code === 'TABLE_LOOK' && /고정 모양/.test(e.message));
  // 그러데이션: 한 칸에 입히고 다시 읽으면 같은 값
  const doc = blank();
  const res = doc.insertTableAfter(0, 0, { rows: [['가'], ['']], headerRows: 0 });
  const g = { colors: ['#3057B9', '#A0B4E6'], angle: 90 };
  doc.editTable(res.tableKey, [{ op: 'fill', range: { row_from: 1, row_to: 1 }, gradient: g }]);
  const { sec, t } = doc._tableTarget(res.tableKey);
  const tc = [...sec.xml.slice(t.start, t.end).matchAll(/<hp:tc\b[^>]*>[\s\S]*?<\/hp:tc>/g)].map((m) => m[0]).find((x) => /<hp:cellAddr\b[^>]*rowAddr="1"/.test(x));
  const id = /borderFillIDRef="(\d+)"/.exec(tc)[1];
  const fill = readBorderFill(doc.header, id).fill;
  assert.deepEqual(fill, { gradient: { type: 'LINEAR', angle: 90, colors: ['#3057B9', '#A0B4E6'] } });
  assert.match(doc.header.block('borderFill', id), /<hc:gradation type="LINEAR" angle="90" centerX="0" centerY="0" step="255" colorNum="2" stepCenter="50" alpha="0"><hc:color value="#3057B9"\/><hc:color value="#A0B4E6"\/><\/hc:gradation>/);
  assert.throws(() => gradientSpec({ colors: ['#000000'] }), /2~8개/);
});

// [hwpx-cowork] 2026-12-04 두 줄 머리·합계 선택·열 증감은 원본 주소와 새 표의 표시 결과를 각각 확인한다.
test('합친 두 줄 머리, 한 줄 본문, 합계의 유무와 명시적 선택, 열 수별 너비 합', () => {
  const d = blank();
  const { tableKey } = d.insertTableAfter(0, 0, { rows: [['분류', '', '결과'], ['종류','항목','값'], ['첫째','둘째','셋째'], ['합계','','셋']], headerRows: 2 });
  d.editTable(tableKey, [{ op: 'merge', range: { row_from: 0, row_to: 0, col_from: 0, col_to: 1 } },
    { op: 'merge', range: { row_from: 3, row_to: 3, col_from: 0, col_to: 1 } }]);
  const look = extractTableLook(d, tableKey);
  assert.equal(look.header_rows, 2);
  assert.deepEqual(look.header_merges, ['r0c0:r0c1']);
  assert.deepEqual(look.total.merges, [[0,1]]);
  assert.doesNotMatch(JSON.stringify(look), /분류|둘째|셋째/);
  assert.equal(planTableLook(look, 3, 3, { lastLabel: '계획' }).merges.length, 1);
  assert.deepEqual(planTableLook(look, 4, 4, { lastLabel: '합 계' }).merges, ['r0c0:r0c2','r3c0:r3c2']);
  assert.equal(planTableLook(look, 4, 3, { lastLabel: '합계', totalRow: false }).merges.length, 1);
  assert.equal(planTableLook(look, 4, 3, { lastLabel: '누계', totalRow: true }).merges.length, 2);
  for (const cols of [1,2,3,5]) {
    const plan = planTableLook(look, 3, cols);
    if (cols === 3) { assert.ok(plan.widthsMm.every(w => w > 0)); assert.ok(Math.abs(plan.widthsMm.reduce((a,b) => a+b,0) - look.width_mm) < 0.004); }
    else { assert.equal(plan.widthsMm, null); assert.ok(Math.abs(plan.fitMm - look.width_mm) < 0.004); }   // [2026-12-25(9)] 열 수가 다르면 폭만
  }
  const smaller = { kind: 'grid', col_widths_mm: [10,30], body: { cells: [{},{}] } };
  const wider = planTableLook(smaller, 1, 3); assert.equal(wider.widthsMm, null); assert.equal(wider.fitMm, 40);
  assert.deepEqual(planTableLook(look, 3, 3, { merges: ['r0c1:r1c1'] }).merges, []);
});

test('머리↔본문↔합계와 병합 좌우의 맞닿은 변에 NONE도 그대로 적용한다', () => {
  const line = 'SOLID 0.3 #123456';
  const header = { lines: { bottom: 'NONE', left: line, right: 'NONE' } };
  const body = { lines: { top: line, bottom: line, left: line, right: 'NONE' } };
  const total = { lines: { top: 'NONE', bottom: line } };
  const look = { kind: 'grid', cols: 3, header_rows: 1, header_merges:['r0c0:r0c1'],
    header:[{cells:[header,header,header]}], body:{cells:[body,body,body]}, total:{cells:[total,total,total]} };
  const plan = planTableLook(look, 3, 3, { lastLabel: '총계' });
  const at = (r,c) => plan.cells.find(x => x.row === r && x.col === c).sides;
  assert.equal(plan.cells.length, 8);
  for (let c = 0; c < 3; c++) {
    assert.equal(at(1,c).top.type, 'NONE');
    assert.deepEqual(at(1,c).bottom, at(2,c).top);
    assert.equal(at(1,c).bottom.type, 'NONE');
  }
  assert.deepEqual(at(0,0).right, at(0,2).left);
  assert.deepEqual(at(1,0).right, at(1,1).left);
  assert.equal(at(1,1).left.type, 'NONE');
});

test('역할 스타일이 없는 표의 빈 입력 칸과 원래 굵은 머리 칸도 예시 글·문단 모양을 복원한다', () => {
  const src = blank(), dst = blank();
  const key = src.insertTableAfter(0,0,{ rows: [['예시','']], headerRows: 0 }).tableKey;
  for (const cell of src.tables()[0].cells) {
    const ref = cell.refs[0], f = src.inspectFormatting(ref);
    src.formatRange(ref, { start:0, end:f.length, char:{bold:false,color:'#123456',sizePt:14,spacingPct:-4}, paragraph:{align:'RIGHT',indentPt:5,lineSpacing:{type:'PERCENT',value:165}} });
  }
  const look = extractTableLook(src, key, {kind:'fixed'});
  look.cells[0].forEach(c => { c.style = '대상에 없는 역할'; });
  const k = dst.insertTableAfter(0,0,{rows:[['새 글','두 번째']],headerRows:1}).tableKey;
  applyTableLook(dst,k,look);
  for (const c of dst.tables()[0].cells) {
    const f = dst.inspectFormatting(c.refs[0]);
    assert.deepEqual([f.runs[0].char.bold, f.runs[0].char.color, f.runs[0].char.sizePt, f.runs[0].char.spacingPct], [false,'#123456',14,-4]);
    assert.deepEqual([f.paragraph.align, f.paragraph.indentPt, f.paragraph.lineSpacing.value], ['RIGHT',5,165]);
  }
});

test('예시의 RADIAL 꼴·추가 속성이 저장 후 다시 열리고 옆 캡션·쪽 넘김·반복 머리가 유지된다', () => {
  const ex = blank();
  const k = ex.insertTableAfter(0,0,{rows:[['제목'],['자료']],caption:'옛 제목',headerRows:1}).tableKey;
  const gradient = {type:'RADIAL',angle:0,center_x:50,center_y:90,colors:['#3057B9','#A0B4E6']};
  ex.editTable(k,[{op:'fill',range:{row_from:1,row_to:1},gradient}, {op:'table',caption_position:'RIGHT',caption_align:'BOTTOM',caption_width_mm:16,treat_as_char:false,repeat_header:true,page_break:'CELL'}]);
  const reopened = loadDoc(docBytesSync(ex));
  // 한/글이 저장한 예시 header.xml의 방사형 두 색 배열과 속성값.
  assert.match(reopened.header.xml, /<hc:gradation type="RADIAL" angle="0" centerX="50" centerY="90" step="255" colorNum="2" stepCenter="50" alpha="0"><hc:color value="#3057B9"\/><hc:color value="#A0B4E6"\/><\/hc:gradation>/);
  const look = extractTableLook(reopened,k,{kind:'grid',header_rows:1});
  assert.deepEqual([look.caption_position,look.caption_align,look.treat_as_char,look.repeat_header], ['RIGHT','BOTTOM',false,true]);
  const next = blank(), rows = Array.from({length:24},(_,i)=>[i ? '새 자료' : '새 머리']);
  const target = next.insertTableAfter(0,0,{rows,headerRows:1,caption:'새 제목'}).tableKey;
  look.body.height_mm = 20;
  Object.assign(look.body.cells[0].fill.gradient,{step:127,step_center:37,alpha:9});
  applyTableLook(next,target,look);
  const bytes = docBytesSync(next), again = loadDoc(bytes), t = again._tableTarget(target).t;
  assert.match(t.parts['hp:pos'], /treatAsChar="0"/);
  assert.match(again.sections[0].xml, /pageBreak="CELL"/);
  assert.match(t.captionTag,/side="RIGHT"/);
  assert.match(again.sections[0].xml,/새 제목/);
  assert.doesNotMatch(again.sections[0].xml,/옛 제목/);
  assert.match(again.header.xml,/step="127" colorNum="2" stepCenter="37" alpha="9"/);
  const rendered = new (editorEngine().HwpDocument)(new Uint8Array(bytes));
  try { assert.ok(rendered.pageCount() >= 2, '한 쪽이 넘는 표를 편집기 엔진에서 실제로 나눈다'); }
  finally { rendered.free(); }
});

// [hwpx-cowork] 2026-12-04 v3의 40개 표 고치기 상한은 한 제안 전체의 병합 개수가 아니다.
test('긴 표 제안의 직접 지정 병합 41개와 폭만 지정한 꼴을 반영한다', async () => {
  const srv = await startServer({ai:'off',config:{experiments:{agencySkill:true}}});
  try {
    const api = srv.api('a');
    const doc = await uploadDoc(srv.base,srv.tokens.a,path.join(root,'server','templates','blank.hwpx'));
    const base = '/api/docs/'+doc.id;
    const rows=Array.from({length:41},(_,i)=>[String(i+1),'','값']);
    const merges=rows.map((_,i)=>`r${i}c0:r${i}c1`);
    const proposal=await api(base+'/proposals',{method:'POST',body:{type:'table',afterRef:'s0/p0',table:{rows,merges,look:{kind:'grid',width_mm:100,header_rows:0,body:{cells:[{},{},{}]}}}}});
    await api(base+'/proposals/'+proposal.pid+'/apply',{method:'POST',body:{}});
    const saved=loadDoc(Buffer.from((await api.res(base+'/file?kind=working')).data));
    const t=saved.tables()[0];
    assert.equal(t.cells.filter(c=>c.colSpan===2).length,41);
    assert.ok(Math.abs(extractTableLook(saved,t.key,{kind:'grid',header_rows:0}).width_mm - 100) < 0.02);
  } finally { await srv.stop(); }
});
