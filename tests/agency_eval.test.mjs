// [hwpx-cowork] 2026-12-19 기관 서식 엔진 평가(engine/agency/fidelity.js · server/agency-eval.js) — 합성 문서(가상 기관 A·B·C)만 쓴다.
//  ① 같은 문서끼리 = 모든 영역 same, 차이 0(거짓 차이 없음)
//  ② 머리말 글·표 테두리·문단 스타일을 바꾼 문서 = 그 영역의 page_part·code / table / style 차이, 다른 영역은 same
//  ③ 머리말·쪽 번호가 문서 가운데서 바뀌는 문서 = 영역 시작에 유효한 값을 앞에서부터 따라가 센다(1~5쪽과 6~10쪽 머리말이 다른 문서)
//  ④ 임시 서버: skill_save → 묶음 → evaluateSkillArchive(예시 답변 되살리기) = EvalResult 꼴 · 글 차이 0 · 거절된 op 0
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { buildFrame } from '../engine/agency/frame.js';
import { compareToExample, FIDELITY_KINDS } from '../engine/agency/fidelity.js';
import { editPageLayout } from '../engine/page-layout.js';
import { formatParagraphs, styleDefinitions } from '../engine/formatting.js';
import { evaluateSkillArchive } from '../server/agency-eval.js';
import { insertCode } from '../engine/codes.js';
import { Section } from '../engine/section.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const final = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const regionOf = (frame, ref) => {
  const no = (r) => /^s(\d+)\/p(\d+)$/.exec(r).slice(1).map(Number);
  const [s, p] = no(ref);
  return frame.regions.find((g) => { const [s0, p0] = no(g.from); const [s1, p1] = no(g.to); return (s > s0 || (s === s0 && p >= p0)) && (s < s1 || (s === s1 && p <= p1)); });
};

test('같은 문서끼리 = 모든 영역 same · 차이 0', () => {
  for (const id of ['A', 'B', 'C']) {
    const bytes = makeAgency(id).bytes;
    const a = loadDoc(bytes); const b = loadDoc(bytes);
    const frame = buildFrame(a, { roles: [] });
    const r = compareToExample(a, b, frame);
    assert.equal(r.summary.regions, frame.regions.length, id);
    assert.equal(r.summary.regions_same, frame.regions.length, `${id}: ${JSON.stringify(r.regions.filter((g) => g.verdict !== 'same').map((g) => g.diffs))}`);
    for (const k of FIDELITY_KINDS) assert.deepEqual(r.summary.items[k], { same: frame.regions.length, diff: 0 }, `${id} ${k}`);
    assert.deepEqual(r.document.codes.diff, []); assert.deepEqual(r.document.sections.diff, []);
    assert.ok(r.regions.every((g) => g.page_parts.same), 'page_parts');
  }
});

test('머리말 글·표 테두리·문단 스타일을 바꾼 문서 = 그 영역 그 종류의 차이', () => {
  const bytes = makeAgency('A').bytes;
  const ex = loadDoc(bytes);
  const frame = buildFrame(ex, { roles: [] });
  assert.ok(frame.regions.length >= 3, '영역이 셋 이상');
  const doc = loadDoc(bytes);
  // 머리말 글 바꾸기(문서 첫 구역)
  editPageLayout(doc, [{ op: 'header', section: 0, text: '바뀐 머리말' }]); final(doc);
  // 마지막 표(자료 표)의 테두리
  const tbl = doc.tables().at(-1);
  doc.editTable(tbl.key, [{ op: 'border', sides: ['all'], line: { type: 'SOLID', width_mm: 0.7 } }]); final(doc);
  // □ 주요 내용(본문 글 문단 하나)의 스타일 — 다른 스타일로
  const target = doc.sections[0].bodyParas.find((p) => /주요 내용/.test(Section.text(p, 'final'))).ref;
  const other = styleDefinitions(doc).find((s) => s.type === 'PARA' && s.id !== '0');
  formatParagraphs(doc, [target], { styleId: other.id }); final(doc);
  const changed = loadDoc(saveDoc(doc));
  const r = compareToExample(ex, changed, frame);
  const tableRegion = regionOf(frame, tbl.ref).n; const styleRegion = regionOf(frame, target).n;
  const kinds = (n) => new Set(r.regions.find((g) => g.n === n).diffs.map((d) => d.kind));
  // 머리말: 첫 영역 시작에 유효한 머리말 글이 다르다 + 그 부호(글이 다른 머리말)
  assert.ok(kinds(1).has('page_part'), `영역 1 page_part: ${JSON.stringify(r.regions[0].diffs)}`);
  assert.ok(kinds(1).has('code'), '영역 1 code(머리말 글)');
  assert.equal(r.regions[0].page_parts.same, false);
  assert.match(JSON.stringify(r.regions[0].page_parts.rebuilt.header), /바뀐 머리말/);
  // 표 테두리
  assert.ok(kinds(tableRegion).has('table'), `영역 ${tableRegion} table: ${JSON.stringify(r.regions[tableRegion - 1].diffs)}`);
  assert.ok(r.regions[tableRegion - 1].diffs.some((d) => d.kind === 'table' && /border/.test(d.note || '') && /SOLID 0\.7/.test(d.rebuilt)), `표 차이는 칸 테두리: ${JSON.stringify(r.regions[tableRegion - 1].diffs)}`);
  // 스타일
  assert.ok(kinds(styleRegion).has('style'), `영역 ${styleRegion} style`);
  const sd = r.regions[styleRegion - 1].diffs.find((d) => d.kind === 'style');
  assert.equal(sd.where.example, target); assert.equal(sd.rebuilt, other.name);
  // 글은 그대로
  assert.equal(r.summary.diff_counts.text, 0, JSON.stringify(r.regions.flatMap((g) => g.diffs.filter((d) => d.kind === 'text'))));
  // 바꾸지 않은 영역은 page_part 만 다르다(바꾼 머리말이 뒤 영역 시작에도 유효 — 앞에서부터 따라간 값)
  for (const g of r.regions) if (![1, tableRegion, styleRegion].includes(g.n)) assert.ok(g.diffs.every((d) => d.kind === 'page_part'), `영역 ${g.n}: ${JSON.stringify(g.diffs)}`);
});

test('쪽 구간마다 다른 머리말 = 영역 시작에 유효한 값을 앞에서부터 따라간다', () => {
  // 가상 기관 C 의 둘째 영역 시작 문단에 새 머리말을 넣은 문서(그 쪽부터 머리말이 바뀐다 — 1~5쪽과 6~10쪽 머리말이 다른 한/글 문서의 꼴)
  const bytes = makeAgency('C').bytes;
  const ex = loadDoc(bytes);
  const frame = buildFrame(ex, { roles: [] });
  assert.ok(frame.regions.length >= 2);
  const second = frame.regions[1];
  // 둘째 영역 시작 문단에 새 머리말(그 쪽부터 — 앞 쪽들의 머리말과 다름)
  const mid = loadDoc(bytes);
  insertCode(mid, second.from, { kind: 'header', apply_to: 'BOTH', text: '6쪽부터 머리말' }); final(mid);
  const doc = loadDoc(saveDoc(mid));
  const r = compareToExample(ex, doc, frame);
  // 첫 영역 시작: 예시 머리말 그대로(same) — 둘째 영역 시작: 새 머리말이 유효
  assert.equal(r.regions[0].page_parts.same, true, JSON.stringify(r.regions[0].page_parts));
  assert.match(JSON.stringify(r.regions[1].page_parts.rebuilt.header), /6쪽부터 머리말/);
  assert.match(JSON.stringify(r.regions[1].page_parts.example.header), /가상기관 C 내부 검토용/);
  assert.ok(r.regions[1].diffs.some((d) => d.kind === 'page_part' && /header/.test(d.rebuilt)));
  assert.ok(r.regions[1].diffs.some((d) => d.kind === 'code' && d.where.rebuilt === second.from), '그 영역의 부호 차이(예시에 없는 머리말) 자리');
  // 셋째 영역부터도 새 머리말이 이어진다(앞에서부터 따라감)
  for (const g of r.regions.slice(2)) assert.match(JSON.stringify(g.page_parts.rebuilt.header), /6쪽부터 머리말/);
});

test('임시 서버: skill_save 묶음 → evaluateSkillArchive = EvalResult 꼴 · 글 차이 0 · 거절된 op 0', { timeout: 600000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  let m = null;
  let archive;
  try {
    const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'evalTest1' });
    const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A 평가', instructions: '## 톤앤매너\n- 개조식',
      frame: { regions: [{ from: 's0/p0', name: '머리 상자' }, { from: 's0/p2', name: '본문 묶음' }, { from: 's0/p11', name: '향후 계획과 표' }] },
      styles: [{ name: '가상A 평가 1수준', from: 's0/p2' }, { name: '가상A 평가 2수준', from: 's0/p3' }, { name: '가상A 평가 3수준', from: 's0/p4' }, { name: '가상A 평가 참고', from: 's0/p5' }] }]);
    assert.equal(saved.skills[0].saved, true, JSON.stringify(saved).slice(0, 400));
    const sid = saved.skills[0].skill.id;
    archive = Buffer.from(await (await fetch(`${srv.base}/api/chat/skills/${sid}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
  } finally { if (m) await m.close(); await srv.stop(); }
  const r = await evaluateSkillArchive(archive, { timeoutMs: 300000 });
  assert.equal(r.engine.ok, true, r.engine.error);
  for (const k of ['version', 'skill', 'engine', 'summary', 'regions', 'document', 'notes']) assert.ok(k in r, `맨 위 열쇠 ${k}`);
  assert.equal(r.skill.name, '가상A 평가'); assert.match(r.skill.sha256, /^[0-9a-f]{64}$/);
  assert.equal(r.summary.regions, 3); assert.deepEqual(r.regions.map((g) => g.name), ['머리 상자', '본문 묶음', '향후 계획과 표']);
  assert.ok(r.regions.every((g) => ['same', 'diff'].includes(g.verdict) && g.page_parts && Array.isArray(g.diffs)));
  for (const k of FIDELITY_KINDS) assert.equal(r.summary.items[k].same + r.summary.items[k].diff, 3, k);
  assert.equal(r.summary.diff_counts.text, 0, JSON.stringify(r.regions.flatMap((g) => g.diffs.filter((d) => d.kind === 'text'))));   // 그대로 내면 예시와 같은 글(tests/agency_frame.test.mjs ②)
  assert.equal(r.replay.failed.length, 0, JSON.stringify(r.replay.failed).slice(0, 600));
  // 가상 기관 A 는 예시 답변으로 예시가 그대로 다시 지어진다(2026-12-19 실측 — 세 영역 모두 same). 다르면 차이가 영역·종류·자리와 함께 보인다
  assert.equal(r.summary.regions_same, 3, JSON.stringify(r.regions.filter((g) => g.verdict !== 'same').map((g) => ({ n: g.n, diffs: g.diffs }))).slice(0, 1500));
  assert.equal(r.replay.applied.left, 0, '모두 반영 뒤 남은 제안 없음');
  assert.equal(r.document.sections.example, r.document.sections.rebuilt);
  // 쪽(참고 칸 — 기준이 아니다): 조판 작업자로 잰 쪽 수와 영역 시작 쪽(1부터)
  assert.ok(Number.isInteger(r.document.pages.example) && r.document.pages.example >= 1, JSON.stringify(r.document.pages));
  assert.equal(r.document.pages.rebuilt, r.document.pages.example, '되살린 문서의 쪽 수 = 예시(합성 문서)');
  assert.equal(r.regions[0].page_start.example, 1); assert.ok(r.regions.every((g) => Number.isInteger(g.page_start.rebuilt)));
  // 묶음이 아닌 바이트 = 실패를 던지지 않고 engine.ok false
  const bad = await evaluateSkillArchive(Buffer.from('not a zip'), { timeoutMs: 30000 });
  assert.equal(bad.engine.ok, false); assert.ok(bad.engine.error);
});
