// 기관 서식 skill 스타일 들여오기 — 같은 이름이 이미 있을 때(2026-12-04 실측: artifacts/agency-skill-macro-20261203/private/round5/run-mcst).
// 들여오기 꼴을 두 번 틀린 AI 가 역할 스타일을 추측해 정의한 뒤 올바르게 들여왔지만 '0개(이미 모두 있음)'만 받아 추측 값(줄 간격 180%·돋움)이 남았다.
//  ① 기본: 같은 이름은 그대로 두고, 무엇이 다른지(이 문서→원본) 영수증에 알린다 — 서버가 몰래 바꾸지 않는다
//  ② replace:true: 원본 값으로 바꾸고, 그 스타일 모양 그대로인 문단·글자도 따라 바꾼다 — 따로 준 굵게 등은 그대로
//  ③ 기관 서식이 켜지면 styles 꼴 오류 글에 import:{attachment_id, resource, only, replace} 가 보인다
//  ④ (2026-12-09 사용자 지시) MCP 의 들여오기에서 원본이 이길 때는 같은 자리 덮어쓰기가 아니라 문서의 것을 「이름_이전」으로 남기고 원본을 그 이름으로 들인다
//     — 옛 스타일을 쓰던 문단은 모양 그대로(_이전). 엔진의 replace(같은 자리)는 서버 안 나르개(server/agency-macros.js)만 쓴다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { defineStyle, copyStyleDefinitionsFromSync, inspectFormatting, formattingCatalog, styleDetail, formattingTransaction, formatParagraphs, formatRange } from '../engine/formatting.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { parseOps, opsGuide } from '../server/mcp2/ops.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const styleOf = (doc, name) => styleDetail(doc, formattingCatalog(doc).styles.find((s) => s.name === name));
const NAME = '가상 보도 본문';

/** 원본(예시 묶음의 역할 스타일): 줄 간격 150%·돋움체 10pt·자간 -2 */
function source() {
  const src = blank();
  defineStyle(src, { name: NAME, baseStyle: '바탕글', format: { char: { font: '돋움체', sizePt: 10, spacingPct: -2 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 150 } } } });
  return loadDoc(saveDoc(src));
}
/** 대상: 같은 이름을 추측 값(돋움 12pt·기본 줄 간격)으로 먼저 정의 */
function guessed() {
  const doc = blank();
  defineStyle(doc, { name: NAME, baseStyle: '바탕글', format: { char: { font: '돋움', sizePt: 12 } } });
  return doc;
}

test('스타일 들여오기: 같은 이름이 있으면 그대로 두고 다른 값을 알린다(기본) · replace:true 면 원본 값으로 바꾼다', () => {
  const src = source(); const doc = guessed();
  const before = styleOf(doc, NAME);
  const r = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME] }));
  assert.deepEqual(r.added, []);
  assert.equal(r.kept.length, 1);
  const diff = r.kept[0].diff.join(' · ');
  assert.match(diff, /줄 간격 \d+→150/, diff);
  assert.match(diff, /글꼴 돋움→돋움체/, diff);
  assert.match(diff, /크기 12→10/, diff);
  assert.deepEqual(styleOf(doc, NAME).char, before.char, '기본은 이 문서 값을 그대로 둔다');

  const r2 = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME], replace: true }));
  assert.equal(r2.replaced.length, 1);
  const now = styleOf(doc, NAME);
  assert.equal(now.paragraph.lineSpacing.value, 150);
  assert.equal(now.char.font, '돋움체');
  assert.equal(now.char.sizePt, 10);
  assert.equal(now.char.spacingPct, -2);
  const again = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME] }));
  assert.deepEqual(again.kept, [], '바꾼 뒤에는 다른 값이 없다');
});

test('replace:true: 그 스타일을 쓰는 문단 — 스타일 모양 그대로인 글자는 원본 값으로, 따로 준 굵게는 그대로', () => {
  const src = source(); const doc = guessed();
  doc.insertParagraphAfter(0, 0, '보도 본문 글 굵게');
  const ref = doc.paragraphs({ nested: false }).find((p) => p.text === '보도 본문 글 굵게').ref;
  const sid = formattingCatalog(doc).styles.find((s) => s.name === NAME).id;
  formatParagraphs(doc, [ref], { styleId: sid });
  const at = doc.text(ref, 'final').indexOf('굵게');
  formatRange(doc, ref, { start: at, end: at + 2, char: { bold: true } });
  assert.equal(inspectFormatting(doc, ref).runs[0].char.font, '돋움');

  const r = formattingTransaction(doc, () => copyStyleDefinitionsFromSync(doc, src, { only: [NAME], replace: true }));
  assert.equal(r.replaced[0].paragraphs, 1, JSON.stringify(r.replaced));
  const f = inspectFormatting(doc, ref);
  assert.equal(f.paragraph.lineSpacing.value, 150, '문단 모양 = 원본 스타일');
  const plain = f.runs.find((x) => !x.char.bold); const bold = f.runs.find((x) => x.char.bold);
  assert.equal(plain.char.font, '돋움체'); assert.equal(plain.char.sizePt, 10);
  assert.ok(bold, '굵게 그대로'); assert.equal(bold.char.font, '돋움', '따로 준 모양의 글자는 손대지 않는다');
  const re = loadDoc(saveDoc(doc));
  const ref2 = re.paragraphs({ nested: false }).find((p) => p.text === '보도 본문 글 굵게').ref;
  assert.equal(inspectFormatting(re, ref2).paragraph.lineSpacing.value, 150, '저장·다시 읽어도 같다');
});

test('MCP v3 replace:true: 원본 글머리·탭·문단 테두리로 새로 들이고 문서의 것은 「이름_이전」으로 남긴다(옛 문단 모양 그대로)', async (t) => {
  const source = blank();
  const sourceParagraph = { heading: { type: 'NUMBER', level: 1, start: 3, format: 'HANGUL_SYLLABLE', pattern: '(^1)' },
    tabs: { stops: [{ posPt: 64, type: 'RIGHT', leader: 'DOT' }] },
    border: { bottom: { type: 'SOLID', widthMm: 0.5, color: '#23547B' }, fill: '#E5F0FA' } };
  defineStyle(source, { name: NAME, format: { paragraph: sourceParagraph } });
  const dest = blank();
  const old = defineStyle(dest, { name: NAME, format: { paragraph: { heading: { type: 'BULLET', char: '◆' },
    tabs: { stops: [{ posPt: 32, type: 'LEFT' }] } } } });
  dest.insertFinalParagraphsAfter(0, 0, ['항목']);
  formatParagraphs(dest, ['s0/p1'], { styleId: old.id });

  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const client = new Client({ name: 'agency-style-complex', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(srv.base + '/mcp'), {
    requestInit: { headers: { Authorization: 'Bearer ' + srv.tokens.a } },
  }));
  t.after(() => client.close());
  const { id } = await uploadDoc(srv.base, srv.tokens.a, saveDoc(dest), '기존 문서.hwpx');
  const api = srv.api('a');
  const sample = await api(`/api/docs/${id}/attachments`, {
    method: 'POST', body: saveDoc(source), headers: { 'x-file-name': 'source.hwpx' },
  });
  const result = await client.callTool({ name: 'edit', arguments: { doc_id: id, ops: [
    { op: 'styles', apply_now: true, import: { attachment_id: sample.aid, replace: true } },
  ] } });
  assert.ok(!result.isError, JSON.stringify(result.content));
  const receipt = JSON.parse(result.content[0].text);
  assert.deepEqual(receipt.failed ?? [], [], JSON.stringify(receipt));
  const copy = loadDoc(Buffer.from((await api.res(`/api/docs/${id}/file?kind=working`)).data));
  const imported = styleOf(copy, NAME);
  assert.deepEqual(imported.paragraph.heading, sourceParagraph.heading);
  assert.deepEqual(imported.paragraph.tabs.stops, sourceParagraph.tabs.stops);
  assert.equal(imported.paragraph.border.fill, sourceParagraph.border.fill);
  assert.deepEqual(imported.paragraph.border.bottom, sourceParagraph.border.bottom);
  const previous = styleOf(copy, NAME + '_이전');
  assert.ok(previous, '문서의 옛 스타일은 이름을 바꿔 남는다');
  assert.equal(previous.paragraph.heading.char, '◆');
  const para = inspectFormatting(copy, 's0/p1');
  assert.equal(para.paraPrId, previous.paraPrId, '옛 스타일을 쓰던 문단은 모양 그대로');
  assert.equal(formattingCatalog(copy).styles.find((s) => String(s.id) === String(para.styleId))?.name, NAME + '_이전');
  assert.match(JSON.stringify(receipt), /_이전/, '영수증이 이름 바꿈을 알린다');
});

test('글머리·탭·문단 배경 중 하나만 달라도 동명 스타일의 차이를 발견한다', () => {
  const changes = {
    heading: { type: 'BULLET', char: '◆' },
    tabs: { stops: [{ posPt: 64, type: 'RIGHT', leader: 'DOT' }] },
    border: { fill: '#E5F0FA' },
  };
  for (const [property, value] of Object.entries(changes)) {
    const src = blank();
    const dest = blank();
    defineStyle(src, { name: NAME, format: { paragraph: { [property]: value } } });
    defineStyle(dest, { name: NAME });
    const result = copyStyleDefinitionsFromSync(dest, src, { only: [NAME] });
    assert.deepEqual(result.kept.map(s => s.name), [NAME], property);
  }
});

test('기관 서식 켬: styles 꼴 오류 글에 import:{attachment_id, resource, only, replace} · 꺼짐이면 종전 꼴', () => {
  setAgencySkill(true);
  try {
    const on = parseOps([{ op: 'styles', import: 'standard', attachment_id: 'a1', resource: 'agency/example.hwpx', apply_now: true }]);
    assert.equal(on.errors.length, 1);
    // [2026-12-09] 지정된 기관 서식이면 attachment_id 를 생략할 수 있다 — 꼴 글의 그 구절이 바뀌었다(docs/MCP_REDESIGN_2026-11-16.md §38)
    assert.match(on.errors[0].error, /import\?:'standard'\|\{attachment_id\?\(문서에 지정된 기관 서식이면 생략\), resource\?:'agency\/example\.hwpx', only\?:\['이름'…\], replace\?:true\|false\}/);
    const ok = parseOps([{ op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx', replace: true }, apply_now: true }]);
    assert.equal(ok.errors.length, 0, JSON.stringify(ok.errors));
    // read(view='guide', id='styles') 도 — round5 문체부 AI 는 이 안내를 먼저 읽었다
    const guideOn = opsGuide('styles');
    assert.match(guideOn, /replace\?:true/);
    assert.match(guideOn, /define 으로 새로 짓지 않고 묶음에서 들여온다/);
  } finally { setAgencySkill(false); }
  const off = parseOps([{ op: 'styles', import: 'standard', attachment_id: 'a1' }]);
  assert.equal(off.errors.length, 1);
  assert.doesNotMatch(off.errors[0].error, /replace\?:true/);
  assert.doesNotMatch(opsGuide('styles'), /replace\?:true|묶음에서 들여온다/, '꺼짐이면 종전 안내 그대로');
});
