// Synthetic HWPX on the Node editing path. The CROSSREF parameters come from
// the existing Hancom 2022 save probe (only the target table IDs are substituted).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HwpxDoc } from '../engine/doc.js';
import { startServer, uploadDoc } from './helpers/server.mjs';

const blank = readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
const probe = JSON.parse(readFileSync(new URL('./fixtures/h2022_edit_hangul_xref_probe.json', import.meta.url), 'utf8'));
const ref = 's0/p1';
const author = '시험';
const original = '😀 별도 기록 2건. 먼저 <표 I-1>와 같이 분류한다. 다음으로 <표 I-2>에 이전 분포를 정리했다.';
const rewritten = '😀 별도 기록 2건. 먼저 <표 I-1>과 같이 분류한다. 다음으로 이전 분포를 정리했다(자세한 수치는 <표 I-2> 참조).';
const reversed = '😀 별도 기록 2건. <표 I-2>에서 최신 분포를 확인한다. 분류 기준은 <표 I-1>을 참조한다.';

function paragraphXml(doc, address) {
  const { sec, p } = doc.resolve(address);
  return sec.xml.slice(p.start, p.end);
}

function numberOffset(text, label) {
  const marker = '표 I-' + label;
  const at = text.indexOf(marker);
  assert.notEqual(at, -1, '예상하는 표 번호가 있어야 합니다');
  return [...text.slice(0, at + marker.length - label.length)].length;
}

async function sample(input = original) {
  const doc = await HwpxDoc.load(blank);
  doc.insertFinalParagraphsAfter(0, 0, [input, '편집하지 않는 다른 문단의 숫자 2']);
  const fields = ['1', '2'].map((label, index) => {
    const table = doc.insertTableAfter(0, 2 + index, { rows: [['자료 ' + label]], caption: '시험표 ' + label }, { author });
    const tableId = /<hp:tbl\b[^>]*\bid="(\d+)"/.exec(paragraphXml(doc, table.ref))?.[1];
    assert.ok(tableId, '실제 대상 표 ID');
    const id = String(160000001 + index);
    const tagId = String(170000001 + index);
    const params = probe.table_number.params.replace(/#\d+;/g, '#' + tableId + ';');
    const beginXml = '<hp:ctrl><hp:fieldBegin id="' + id + '" type="CROSSREF" name="" editable="0" dirty="0" zorder="-1" fieldid="' + tagId + '" metaTag="">' + params + '</hp:fieldBegin></hp:ctrl>';
    const endXml = '<hp:ctrl><hp:fieldEnd beginIDRef="' + id + '" fieldid="' + tagId + '"/></hp:ctrl>';
    const start = numberOffset(input, label);
    doc.insertControlFragment(ref, { start, end: start + 1, beginXml, endXml });
    return { label, id, beginXml, endXml, tableRef: table.ref };
  });
  doc.acceptAll();
  assertCrossReferences(doc, input, fields);
  return { doc, fields };
}

// Read the saved XML directly. The synthetic paragraph's hp:t elements contain
// plain text and entity escapes.
function assertCrossReferences(doc, text, fields, offsets = {}) {
  const xml = paragraphXml(doc, ref);
  const tokens = /<hp:t\b[^>]*>([^<]*)<\/hp:t>|(<hp:ctrl><hp:fieldBegin\b[^>]*\bid="(\d+)"[^>]*>[\s\S]*?<\/hp:fieldBegin><\/hp:ctrl>)|(<hp:ctrl><hp:fieldEnd\b[^>]*\bbeginIDRef="(\d+)"[^>]*\/><\/hp:ctrl>)/g;
  const expected = fields.map((field) => ({
    ...field,
    start: offsets[field.label] ?? numberOffset(text, field.label),
  })).sort((a, b) => a.start - b.start);
  let body = '';
  const markers = [];
  for (const [, chars, beginXml, beginId, endXml, endId] of xml.matchAll(tokens)) {
    if (chars !== undefined) {
      body += chars.replace(/&(lt|gt|amp);/g, (_, entity) => ({ lt: '<', gt: '>', amp: '&' })[entity]);
    } else {
      markers.push({ id: beginId || endId, at: [...body].length, xml: beginXml || endXml });
    }
  }
  assert.equal(body, text, '저장 XML의 문단 글');
  assert.equal(doc.text(ref, 'final'), text);
  const target = expected.flatMap(({ id, start, beginXml, endXml }) => [
    { id, at: start, xml: beginXml }, { id, at: start + 1, xml: endXml },
  ]);
  assert.deepEqual(markers.map(({ id, at }) => [id, at]), target.map(({ id, at }) => [id, at]),
    '각 상호 참조는 자기 표 번호 한 글자만 감쌉니다');
  assert.deepEqual(markers.map(({ xml: marker }) => marker), target.map(({ xml: marker }) => marker),
    '상호 참조의 대상 파라미터와 필드 ID를 유지합니다');
}

async function reopen(doc) {
  return HwpxDoc.load(Buffer.from(await doc.save()));
}

test('Node 변경 추적 수락: 문장을 다시 쓰고 같은 숫자가 반복되어도 두 상호 참조가 올바른 숫자를 감싼다', async () => {
  const { doc, fields } = await sample();
  const untouched = ['s0/p2', ...fields.map((f) => f.tableRef)].map((address) => paragraphXml(doc, address));
  const changes = doc.mergeParagraphText(ref, rewritten, { author });
  assert.ok(changes.length);
  doc.acceptAll();
  const saved = await reopen(doc);
  assertCrossReferences(saved, rewritten, fields);
  assert.deepEqual(['s0/p2', ...fields.map((f) => f.tableRef)].map((address) => paragraphXml(saved, address)), untouched);
});

test('Node: 두 상호 참조의 순서를 바꾸거나 참조의 새 위치가 없거나 모호하면 원문을 보존한다', async (t) => {
  for (const [label, replacement] of [
    ['순서 바뀜', reversed],
    ['대상 표 번호 제거, 관련 없는 숫자 2는 남음', '😀 별도 기록 2건. 먼저 <표 I-1>과 같이 분류한다. 결과 분포를 정리했다.'],
    ['두 곳에 같은 새 참조 문구', '😀 별도 기록 2건. 먼저 <표 I-1>과 같이 분류한다. 최신 수치 <표 I-2> 참조. 최신 수치 <표 I-2> 참조.'],
  ]) {
    await t.test(label, async () => {
      const { doc, fields } = await sample();
      const before = paragraphXml(doc, ref);
      assert.throws(() => doc.mergeParagraphText(ref, replacement, { author }));
      assert.deepEqual(doc.changes(), [], '거절된 교정의 변경 추적이 남지 않습니다');
      const saved = await reopen(doc);
      assert.equal(paragraphXml(saved, ref), before);
      assertCrossReferences(saved, original, fields);
    });
  }
});

test('Node: 괄호 없는 표 번호를 지워도 평문 인원 수에 참조를 붙이지 않는다', async () => {
  const input = '😀 먼저 <표 I-1>와 같이 분류한다. 인원 2명이 작성했다. 다음으로 표 I-2에 이전 분포를 정리했다.';
  const replacement = '😀 먼저 <표 I-1>과 같이 분류한다. 인원 2명이 작성했다. 이전 분포를 정리했다.';
  const { doc, fields } = await sample(input);
  assert.throws(() => doc.mergeParagraphText(ref, replacement, { author }), { code: 'CROSSREF_CONFLICT' });
  assert.deepEqual(doc.changes(), []);
  assertCrossReferences(await reopen(doc), input, fields);
});

test('Node 문단 교정: 처음부터 같은 평문 표 번호가 있어도 상호 참조 밖의 단어는 바꾼다', async () => {
  const input = original + ' 별도 색인 <표 I-2>는 평문이다.';
  const { doc, fields } = await sample(input);
  const replacement = input.replace('별도 기록', '보조 기록');
  doc.mergeParagraphText(ref, replacement, { author });
  doc.acceptAll();
  assertCrossReferences(await reopen(doc), replacement, fields);
});

test('Node 변경 추적 수락: 상호 참조 바깥쪽 일반 단어만 바꾼다', async () => {
  const { doc, fields } = await sample();
  const start = [...original.slice(0, original.indexOf('이전'))].length;
  doc.replaceTracked(ref, start, start + 2, '최신', { author });
  doc.acceptAll();
  assertCrossReferences(await reopen(doc), original.replace('이전', '최신'), fields);
});

test('Node 직접 교체: 저장 후 반환된 변경 ID를 모두 거절하면 글과 상호 참조 범위가 복원된다', async () => {
  const { doc, fields } = await sample();
  const result = doc.replaceTracked(ref, 0, [...original].length, rewritten, { author });
  const ids = [...(result.deleteIds || [result.deleteId]), ...(result.insertIds || [result.insertId])]
    .filter((id) => id != null);
  assert.ok(result.insertIds?.length > 1, '상호 참조 사이와 뒤에 넣은 변경 ID가 함께 반환됩니다');
  const pending = await reopen(doc);
  assert.equal(pending.text(ref, 'final'), rewritten);
  assert.equal(pending.text(ref, 'original'), original);
  assert.deepEqual(new Set(pending.changes().map(({ id }) => id)), new Set(ids));
  const accepted = await reopen(pending);
  accepted.resolveChanges(ids, 'accept');
  assertCrossReferences(await reopen(accepted), rewritten, fields);
  pending.resolveChanges(ids, 'reject');
  const saved = await reopen(pending);
  assert.deepEqual(saved.changes(), []);
  assertCrossReferences(saved, original, fields);
});

test('Node 변경 추적 수락: 상호 참조 시작 바로 앞과 끝 바로 뒤에 넣은 글은 필드 밖이다', async () => {
  const { doc, fields } = await sample();
  const start = numberOffset(original, '2');
  const head = '[앞]';
  const tail = '[뒤]';
  const chars = [...original];
  doc.insertTracked(ref, start + 1, tail, { author });
  doc.insertTracked(ref, start, head, { author });
  doc.acceptAll();
  const expected = chars.slice(0, start).join('') + head + '2' + tail + chars.slice(start + 1).join('');
  assertCrossReferences(await reopen(doc), expected, fields, { '2': start + [...head].length });
});

test('임시 서버 MCP v3: 평문 교정 제안 반영 후 내보낸 HWPX의 상호 참조 범위', async (t) => {
  const { doc, fields } = await sample();
  const srv = await startServer({ ai: 'off', config: { mcp: {}, documents: { defaultAiMemo: 'none' } } });
  const client = new Client({ name: 'crossref-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp?v=3&tools=core', srv.base), {
    requestInit: { headers: { Authorization: 'Bearer ' + srv.tokens.a } },
  });
  t.after(async () => { try { await client.close(); } finally { await srv.stop(); } });
  await client.connect(transport);
  const call = async (name, args) => {
    const reply = await client.callTool({ name, arguments: args });
    const text = reply.content[0].text;
    assert.ok(!reply.isError, text);
    return JSON.parse(text);
  };
  const api = srv.api('a');
  const { id: doc_id } = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save()), '상호참조 시험.hwpx');
  const path = '/api/docs/' + doc_id;
  const { request } = await api(path + '/requests', { method: 'POST', body: {
    route: 'queue', kind: 'instruct', instruction: '표 참조를 포함한 문장을 다듬습니다.', target: { scope: 'document', ref },
  } });
  const ids = { doc_id, request_id: request.rid, expected_attempt: 1 };
  assert.equal((await call('task', ids)).request_id, request.rid);
  const proposal = await call('edit', { ...ids, ops: [{ op: 'replace', at: ref, find: original, with: rewritten }] });
  assert.deepEqual(proposal.failed || [], []);
  assert.equal(proposal.saved.length, 1);
  assert.equal((await call('finish', { ...ids, summary: '시험 문장을 교정했습니다.' })).status, 'done');
  await api(path + '/proposals/' + proposal.saved[0].pid + '/apply', { method: 'POST', body: {} });
  const saved = await HwpxDoc.load(await api(path + '/file?kind=export'));
  assertCrossReferences(saved, rewritten, fields);
});
