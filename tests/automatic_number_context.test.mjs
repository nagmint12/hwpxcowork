import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { Section } from '../engine/section.js';
import { HwpxDoc } from '../engine/doc.js';
import { automaticNumberFields } from '../server/automatic-number-context.js';
import { Service } from '../server/service.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { assertSaved } from './helpers/feat3-tbl-util.mjs';

const sourcePath = new URL('../tutorial/결과보고서.hwpx', import.meta.url);
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');

test('자동번호는 원문·서식 오프셋을 바꾸지 않고 저장값과 모든 번호 서식 속성으로 전달', async () => {
  const doc = await HwpxDoc.load(await fs.readFile(sourcePath));
  const caption = doc.tables().find(t => t.caption?.text.includes('영역별 만족도')).caption;
  const xml = doc.sections.map(s => s.xml), text = doc.text(caption.ref), formatting = doc.inspectFormatting(caption.ref);
  const numbers = automaticNumberFields(doc, caption.ref).automaticNumbers;
  assert.equal(text, '[표 ] 영역별 만족도');
  assert.deepEqual(numbers, [{ offset: 3, type: 'TABLE', storedNumber: '1',
    format: { type: 'DIGIT', userChar: '', prefixChar: '', suffixChar: '', supscript: '0' } }]);
  assert.equal(doc.text(caption.ref), text); assert.deepEqual(doc.inspectFormatting(caption.ref), formatting);
  assert.deepEqual(doc.sections.map(s => s.xml), xml, '읽기만으로 XML을 고치거나 자동번호를 글로 바꾸지 않음');
  assert.deepEqual(automaticNumberFields(doc, 's1/p9'), {});
});

test('삭제·삽입 자동번호의 보기 구분, 코드포인트 위치와 알 수 없는 형식 보존', () => {
  const number = (n, format) => `<hp:ctrl><hp:autoNum num="${n}" numType="TABLE"><hp:autoNumFormat type="${format}" userChar="별" prefixChar="(" suffixChar=")" future="유지"/></hp:autoNum></hp:ctrl>`;
  const sec = new Section(`<hs:sec><hp:p><hp:run charPrIDRef="0"><hp:t>가😀</hp:t><hp:deleteBegin Id="1"/>${number('77', 'UNKNOWN_NUMBER_FORMAT')}<hp:deleteEnd Id="1"/><hp:insertBegin Id="2"/>${number('5', 'DIGIT')}<hp:insertEnd Id="2"/><hp:t>끝</hp:t></hp:run></hp:p></hs:sec>`, 0);
  const doc = { resolve: () => ({ sec, p: sec.bodyParas[0] }) };
  const final = automaticNumberFields(doc, 's0/p0').automaticNumbers;
  assert.equal(final.length, 1); assert.equal(final[0].storedNumber, '5'); assert.equal(final[0].offset, 2);
  const original = automaticNumberFields(doc, 's0/p0', 'original').automaticNumbers;
  assert.equal(original.length, 1); assert.equal(original[0].storedNumber, '77');
  assert.equal(original[0].format.type, 'UNKNOWN_NUMBER_FORMAT'); assert.equal(original[0].format.future, '유지');
  assert.equal(automaticNumberFields(doc, 's0/p0', 'markup').automaticNumbers.length, 2);
  assert.equal(Section.text(sec.bodyParas[0]), '가😀끝', '번호를 편집 글자 배열에 넣지 않음');
});

test('검색 발췌의 자동번호 위치는 전체 원문 기준임을 명시하고 발췌 시작의 코드포인트 위치 제공', async () => {
  const text = '😀'.repeat(125) + '가'.repeat(180) + '찾기' + '뒤'.repeat(130);
  const paragraph = { ref: 's0/p0', where: '본문', text, automaticNumbers: [{ offset: 310, type: 'TABLE', storedNumber: '77' }] };
  const [found] = await Service.prototype.search.call({ paragraphs: async () => [paragraph] }, 'test-doc', '찾기');
  assert.equal(found.automaticNumberOffsetBasis, 'fullParagraph'); assert.equal(found.textStart, 225);
  assert.deepEqual(found.automaticNumbers, paragraph.automaticNumbers);
  assert.equal(found.text, [...text].slice(found.textStart, found.textStart + [...found.text].length).join(''));
});

// 2026-12-03 MCP 는 v3 하나 — 예전 get_request(contextItems)·read_document·get_formatting·search_document·list_figures·propose_changes 와
// API 실행기 첫 입력(taskText)·modelRequestContext 는 지웠다. v3 의 같은 길: read(view='format'|'figures'), 웹 REST 검색·표 목록, edit replace.
test('실제 MCP v3·REST 표/그림·서식 조회에 번호 전파, 정확한 원문 제안과 저장된 자동번호 유지', { timeout: 30000 }, async () => {
  const source = await HwpxDoc.load(await fs.readFile(sourcePath));
  source.insertPictureAfter(1, 16, { data: png, caption: '만족도 변화', widthMm: 80 }, { author: '시험' });
  const bytes = await source.save(), srv = await startServer({ ai: 'off' }); let m;
  try {
    const api = srv.api('a'), made = await uploadDoc(srv.base, srv.tokens.a, bytes), D = `/api/docs/${made.id}`;
    m = await connectV3(srv, 'a', { agent: 'auto-number-contract-test', session: 'auto-number-test' });
    const request = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', instruction: '근거 표 번호와 시사점을 작성해줘', target: { scope: 'document' } } })).request;
    const table = (await api(`${D}/tables`)).find(t => t.caption?.text === '[표 ] 영역별 만족도'); assert.ok(table);
    const caption = table.caption;
    assert.equal(caption.automaticNumbers[0].storedNumber, '1');
    // 맡기 — 요청 내용의 문맥(본문·TSV)에 캡션 원문이 그대로(번호는 글자로 바꾸지 않는다)
    const brief = await m.task(made.id, request.rid);
    // 2026-12-07 캡션 보기: 자동 번호 자리는 ⟪번호 n⟫ 표지(글이 아님 — find 에 베껴 내도 서버가 걷는다)로 보이고 원문 글자로는 넣지 않는다
    assert.match(brief.$context, /\[표 ⟪번호 1⟫\] 영역별 만족도/, '자동 번호는 표지로 보인다');
    assert.doesNotMatch(brief.$context, /\[표 1\] 영역별 만족도/, '저장된 번호를 원문 글자로 바꾸지 않는다');
    assert.match(await m.read(made.id, { view: 'text', find: '영역별 만족도' }), /\[표 ⟪번호 1⟫\] 영역별 만족도/);
    const formatting = await m.read(made.id, { view: 'format', at: caption.ref });
    assert.deepEqual(formatting.paragraphs[0].automaticNumbers, caption.automaticNumbers);
    assert.deepEqual((await api(`${D}/search?q=${encodeURIComponent('영역별 만족도')}`))[0].automaticNumbers, caption.automaticNumbers);
    const figures = await m.read(made.id, { view: 'figures' }), added = figures.find(f => f.caption.includes('만족도 변화'));
    assert.equal(added.automaticNumbers[0].type, 'PICTURE');
    assert.equal(added.automaticNumbers[0].storedNumber, '1');
    assertSaved(await m.edit(made.id, [{ op: 'replace', at: caption.ref, find: '영역별 만족도', with: '영역별 만족도 검증' }], { rid: request.rid, attempt: 1 }));
    const pending = (await api(`${D}/proposals`)).map(p => p.pid);
    const applied = await api(`${D}/requests/${request.rid}/resolve`, { method: 'POST', body: { apply: pending } }); assert.equal(applied.counts.failed, 0);
    const saved = await HwpxDoc.load(await api(`${D}/file?kind=working`));
    const savedCaption = saved.tables().find(t => t.caption?.text.includes('영역별 만족도 검증')).caption;
    assert.equal(savedCaption.text, '[표 ] 영역별 만족도 검증');
    assert.equal(automaticNumberFields(saved, savedCaption.ref).automaticNumbers[0].storedNumber, '1');
  } finally { await m?.close(); await srv.stop(); }
});
