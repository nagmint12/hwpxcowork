// 목적: edit 의 글 칸 texts({t:번호})가 글을 ops 에 바로 적은 호출과 같은 결과를 내고, 번호가 어긋나면 저장하지 않으며 그 글만 다시 받아 이어지는지 지킨다(모델을 부르지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import path from 'node:path';
import { claudeMcpPrompt } from '../server/claude-cli-ai.js';
import { AiProposer } from '../server/ai.js';
import { apiTaskPromptV2, CLAUDE_TEXTS_NOTE } from '../server/editor-instructions.js';
import { splitTexts, parseTsv, editTexts, textRef } from '../server/mcp2/edit-texts.js';

const root = path.resolve(import.meta.dirname, '..');
const REPORT = path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx');

test('글 모음 나누기: 번호 줄 · CRLF · 글 안의 빈 줄 · 두 번 나온 번호 · 앞에 붙은 글', () => {
  const a = splitTexts('=== 1\r\n첫 글\r\n\r\n둘째 문단\r\n\r\n=== 2 ===\n  들여 쓴 글\n');
  assert.deepEqual([...a.map], [[1, '첫 글\n\n둘째 문단'], [2, '  들여 쓴 글']]); assert.equal(a.stray, ''); assert.equal(a.dups.size, 0);
  const b = splitTexts('머리\n=== 1\n가\n=== 1\n나'); assert.equal(b.stray, '머리'); assert.deepEqual([...b.dups], [1]);
  assert.equal(splitTexts('=== 1\n식은 a === 2 이다').map.get(1), '식은 a === 2 이다', '줄 가운데의 === 는 글이다');
  // 검증에서 나온 결함(12-28): 끝 빈칸을 떼어 낱말이 붙던 것 · 본문의 번호 줄을 적는 길
  assert.equal(splitTexts('=== 1\n굵은 말 \n\n=== 2\n보통').map.get(1), '굵은 말 '); assert.equal(splitTexts('=== 1\n앞\n\\=== 3\n뒤').map.get(1), '앞\n=== 3\n뒤');
});

test('가리키는 꼴과 TSV: {t:n} 만 받고, rows·values 자리는 표로 푼다', () => {
  assert.equal(textRef({ t: 1 }), 1); assert.equal(textRef({ t: '2' }), 2); assert.equal(textRef({ t: 1, x: 1 }), null); assert.equal(textRef('t'), null);
  assert.deepEqual(parseTsv('구분\t"가 ""나""\n다"\n합계\t'), [['구분', '가 "나"\n다'], ['합계', '']]);
  // 칸 전체를 감싼 따옴표만 벗긴다 — 뒤에 글이 있거나 닫지 않은 칸은 글자 그대로
  assert.deepEqual(parseTsv('"가" 등급\t나\n"다 등급\t라\n마\t'), [['"가" 등급', '나'], ['"다 등급', '라'], ['마', '']]); assert.deepEqual(parseTsv(''), [['']]);
  const box = editTexts('=== 1\n가\t나\n1\t2\n=== 2\n글'); const ops = [{ op: 'table', rows: { t: 1 }, caption: { t: 2 } }];
  const out = box.fill(ops); assert.deepEqual(out, [{ op: 'table', rows: [['가', '나'], ['1', '2']], caption: '글' }]); assert.deepEqual(box.check(out), []);
  assert.deepEqual(ops[0].rows, { t: 1 }, '받은 값은 바꾸지 않는다');
  // [2026-12-29] 행마다 글 한 덩이({t} 하나 = 그 글의 줄들), 칸 자리의 {t} 는 칸 글 그대로 — 없는 번호는 남겨 알린다
  const rowsBox = editTexts('=== 1\n가\t나\n=== 2\n1\t2\n3\t4\n=== 3\n탭\t든 칸'); const mixed = [{ op: 'table', rows: [{ t: 1 }, { t: 2 }, ['끝', { t: 3 }]] }];
  const filled = rowsBox.fill(mixed); assert.deepEqual(filled[0].rows, [['가', '나'], ['1', '2'], ['3', '4'], ['끝', '탭\t든 칸']]); assert.deepEqual(rowsBox.check(filled), []);
  const lack = editTexts('=== 1\n가\t나'); const part = lack.fill([{ op: 'table', rows: [{ t: 1 }, { t: 7 }] }]); assert.deepEqual(part[0].rows, [['가', '나'], { t: 7 }]); assert.match(JSON.stringify(lack.check(part)), /7번 글이 없다/);
});

test('임시 서버: texts 로 낸 edit = 글을 바로 적은 edit, 번호가 어긋나면 저장하지 않고 그 글만 받아 이어진다', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const make = async () => (await uploadDoc(srv.base, srv.tokens.a, REPORT)).id;
  const probe = await make(); const text = await m.read(probe);
  const lines = String(text).split('\n').map((l) => /^\[(s\d+\/p\d+)\] ?(.{25,})$/.exec(l)).filter(Boolean); assert.ok(lines.length >= 2, '글이 든 문단');
  const [A, B] = [lines[0][1], lines.at(-1)[1]];
  const long = '새로 쓴 문단입니다. "따옴표"와 숫자 12.5%, 줄 끝까지 그대로 들어가야 합니다.';
  const plain = [{ op: 'replace', at: A, whole: true, with: long }, { op: 'insert', after: B, paragraphs: [{ text: '첫째 새 문단' }, { text: '둘째 새 문단' }] }, { op: 'table', after: B, rows: [['구분', '값'], ['가나', '1,000'], ['다라', '2,000']], caption: '시험 표' }];
  const refs = [{ op: 'replace', at: A, whole: true, with: { t: 1 } }, { op: 'insert', after: B, paragraphs: [{ text: { t: 2 } }, { text: { t: 3 } }] }, { op: 'table', after: B, rows: { t: 4 }, caption: '시험 표' }];
  const texts = `=== 1\n${long}\n=== 2\n첫째 새 문단\n=== 3\n둘째 새 문단\n=== 4\n구분\t값\n가나\t1,000\n다라\t2,000\n`;
  const shown = async (id) => { const p = await m.read(id, { view: 'proposals' }); return JSON.stringify(p).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '').replaceAll(id, 'DOC'); };
  const d1 = await make(); const r1 = await m.edit(d1, plain); assert.ok(!r1.failed?.length, JSON.stringify(r1.failed));
  const d2 = await make(); const r2 = await m.call('edit', { doc_id: d2, ops: refs, texts }); assert.ok(!r2.failed?.length, JSON.stringify(r2.failed));
  assert.equal(r2.saved.length, r1.saved.length); assert.equal(await shown(d2), await shown(d1));

  // 없는 번호 → 아무것도 저장하지 않는다 → 같은 dry_run_id 에 그 글만 주면 저장된다
  const d3 = await make(); const bad = await m.call('edit', { doc_id: d3, ops: refs, texts: texts.replace(/=== 3\n.*\n/, '') });
  assert.equal(bad.saved.length, 0); assert.equal(bad.failed[0].op, 1); assert.match(bad.failed[0].error, /3번 글이 없다/); assert.ok(bad.dry_run_id);
  const fixed = await m.call('edit', { doc_id: d3, dry_run_id: bad.dry_run_id, texts: '=== 3\n둘째 새 문단' });
  assert.ok(!fixed.failed?.length, JSON.stringify(fixed.failed)); assert.equal(await shown(d3), await shown(d1));

  // 쓰지 않은 번호 · 두 번 적힌 번호 · 앞에 붙은 글 · texts 없이 가리키기 → 저장하지 않는다
  const d4 = await make();
  for (const [tx, re] of [[`${texts}=== 9\n남는 글`, /9번 글을 가리키는 op 가 없어/], [`${texts}=== 2\n다른 글`, /2번 글이 두 번/], [`앞글\n${texts}`, /줄 앞에 글이 있다/], [texts.replace(long, ''), /1번 글이 비어 있다/], [undefined, /1번 글이 없다/]]) {
    const r = await m.call('edit', { doc_id: d4, ops: refs, ...(tx ? { texts: tx } : {}) }); assert.equal(r.saved.length, 0); assert.match(JSON.stringify(r.failed), re);
  }
  // 남는 번호는 뜻을 확인한 뒤 dry_run_id 로 그대로 저장할 수 있다
  const extra = await m.call('edit', { doc_id: d4, ops: refs, texts: `${texts}=== 9\n남는 글` }); const kept = await m.call('edit', { doc_id: d4, dry_run_id: extra.dry_run_id });
  assert.ok(!kept.failed?.length, JSON.stringify(kept.failed)); assert.equal(await shown(d4), await shown(d1));

  // 나중에 채운 글은 저장한 뒤의 다시 내기에서도 그대로다 — 같은 번호로 다른 op 를 고쳐도 덮이지 않는다
  const again = await m.call('edit', { doc_id: d3, dry_run_id: bad.dry_run_id, patch: [{ op: 0, merge: { with: { t: 3 } } }], texts: '=== 3\n다시 고친 글' });
  assert.ok(!again.failed?.length, JSON.stringify(again.failed)); const seen = await shown(d3); assert.ok(seen.includes('다시 고친 글') && seen.includes('둘째 새 문단'), seen.slice(0, 1500));
  // 아직 비어 있는 자리의 번호를 patch 가 다른 글에 쓰면 저장하지 않는다
  const d6 = await make(); const gap = await m.call('edit', { doc_id: d6, ops: refs, texts: texts.replace(/=== 3\n.*\n/, '') });
  const clash = await m.call('edit', { doc_id: d6, dry_run_id: gap.dry_run_id, patch: [{ op: 0, merge: { with: { t: 3 } } }], texts: '=== 3\n다른 글' }); assert.equal(clash.saved.length, 0); assert.match(JSON.stringify(clash.failed), /다른 번호를 쓴다/);

  // patch 의 set·merge 도 같은 꼴을 받는다
  const d5 = await make(); const dry = await m.call('edit', { doc_id: d5, ops: refs, texts: texts.replace(long, '초안 글'), dry_run: true }); assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  const patched = await m.call('edit', { doc_id: d5, dry_run_id: dry.dry_run_id, patch: [{ op: 0, merge: { with: { t: 1 } } }], texts: `=== 1\n${long}` });
  assert.ok(!patched.failed?.length, JSON.stringify(patched.failed)); assert.equal(await shown(d5), await shown(d1));
});

test('요청 끝내기: ops 없이 texts 와 done 만 온 호출은 완료로 처리하지 않는다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const id = (await uploadDoc(srv.base, srv.tokens.a, REPORT)).id;
  const req = (await srv.api('a')(`/api/docs/${id}/requests`, { method: 'POST', body: { route: 'queue', kind: 'instruct', instruction: '고쳐 줘', target: { scope: 'document', ref: 's0/p0' } } })).request;
  await m.task(id, req.rid);
  const r = await m.call('edit', { doc_id: id, request_id: req.rid, expected_attempt: 1, ops: [], texts: '=== 1\n잃으면 안 되는 글', done: '끝' });
  assert.equal(r.saved.length, 0); assert.match(JSON.stringify(r.failed), /가리키는 op 가 없어/); assert.ok(!r.completed);
});

// [hwpx-cowork] 2026-12-29 네 경로 실험 1라운드 — Claude Code 가 표의 한 행을 {op, row:1, set:{t:11}}(탭으로 나눈 글)로 고치려다 '배열이 아니다'로 거절됐다. 새 표의 rows:{t} 와 같은 뜻이라 받는다
test('미리 해 본 표의 행 고치기: 행 하나·더하는 행들을 글 한 덩이(TSV)로 — 배열로 준 것과 같고, 칸 수가 다르거나 글이 없으면 알린다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop()); const m = await connectV3(srv, 'a', { agent: 'Claude' }); t.after(() => m.close());
  const make = async () => { const id = (await uploadDoc(srv.base, srv.tokens.a, REPORT)).id; const at = /\[(s\d+\/p\d+)\]/.exec(String(await m.read(id)))[1]; const r = await m.call('edit', { doc_id: id, dry_run: true, ops: [{ op: 'table', after: at, rows: [['분석 결과', '시사점', '과제'], ['가', '나', '다'], ['라', '마', '바']] }] }); assert.ok(!r.failed?.length, JSON.stringify(r.failed)); return { id, dry: r.dry_run_id }; };
  const rowsOf = async (id, dry) => { const v = String(await m.read(id, { view: 'text', dry_run_id: dry })); const at = v.indexOf('분석 결과\t'); return at < 0 ? [] : v.slice(at).split('\n').slice(0, 5); };
  const patchA = [{ op: 0, row: 1, set: ['학습 시간이 길수록 높음', '꾸준한 학습 지원', 'AI 기초 교육'] }, { op: 0, after_row: 2, add: [['더한 줄 1', '나', ''], ['끝 줄 2', '"따옴표"', '다']] }];
  const a = await make(); const ra = await m.call('edit', { doc_id: a.id, dry_run: true, dry_run_id: a.dry, patch: patchA }); assert.ok(!ra.failed?.length, JSON.stringify(ra.failed)); const want = await rowsOf(a.id, ra.dry_run_id); assert.equal(want.length, 5, want.join('|'));
  const b = await make(); const rb = await m.call('edit', { doc_id: b.id, dry_run: true, dry_run_id: b.dry, patch: [{ op: 0, row: 1, set: { t: 11 } }, { op: 0, after_row: 2, add: { t: 12 } }], texts: '=== 11\n학습 시간이 길수록 높음\t꾸준한 학습 지원\tAI 기초 교육\n=== 12\n더한 줄 1\t나\t\n끝 줄 2\t"""따옴표"""\t다' });
  assert.ok(!rb.failed?.length, JSON.stringify(rb.failed)); assert.deepEqual(await rowsOf(b.id, rb.dry_run_id), want);
  // 더하는 행마다 번호 하나({t:3},{t:4}) = 행 둘 — 예전에는 탭이 든 칸 둘로 말없이 들어갔다(독립 검증) · texts 없이 바로 준 글 끝의 줄바꿈은 뗀다
  const d = await make(); const rd = await m.call('edit', { doc_id: d.id, dry_run: true, dry_run_id: d.dry, patch: [{ op: 0, row: 1, set: '학습 시간이 길수록 높음\t꾸준한 학습 지원\tAI 기초 교육\n' }, { op: 0, after_row: 2, add: [{ t: 3 }, { t: 4 }] }], texts: '=== 3\n더한 줄 1\t나\t\n=== 4\n끝 줄 2\t"""따옴표"""\t다' });
  assert.ok(!rd.failed?.length, JSON.stringify(rd.failed)); assert.deepEqual(await rowsOf(d.id, rd.dry_run_id), want);
  const c = await make(); const bad = async (patch, texts) => JSON.stringify((await m.call('edit', { doc_id: c.id, dry_run: true, dry_run_id: c.dry, patch, ...(texts ? { texts } : {}) }).catch((e) => ({ failed: String(e.message) }))).failed);
  assert.match(await bad([{ op: 0, row: 1, set: { t: 1 } }], '=== 1\n탭이 빠진 글'), /1번째 줄이 1칸입니다 — 이 표는 3칸/); assert.match(await bad([{ op: 0, row: 1, set: { t: 1 } }], '=== 1\n가\t나\t다\n라\t마\t바'), /2줄입니다/);
  assert.match(await bad([{ op: 0, row: 1, set: { t: 5 } }], '=== 1\n가\t나\t다'), /texts 의 5번 글이 없거나 비어/); assert.match(await bad([{ op: 0, after_row: 1, add: { t: 5 } }]), /add 가 가리키는 texts 의 5번 글이 없거나/); assert.match(await bad([{ op: 0, row: 1, set: { a: 1 } }]), /문자열 배열\(칸 글 목록\)이나 탭으로 나눈 글 한 줄/);
});

test('글을 texts 에 먼저 적으라는 말은 Claude 연결과 Claude Code·Claude API 첫 입력에만, 칸과 꼴은 모두에게 보인다', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'mock' }); t.after(() => srv.stop());
  for (const [agent, first] of [['Claude Code', true], ['Codex', false]]) {
    const m = await connectV3(srv, 'a', { agent, tools: 'core' }); const e = (await m.tools()).find((x) => x.name === 'edit'); await m.close();
    assert.equal(/texts 에 번호로 적고/.test(e.description), first, agent); assert.ok(e.inputSchema.properties.texts && e.inputSchema.properties.ops.type === 'array', '배열은 그대로');
  }
  assert.ok(claudeMcpPrompt({ docId: 'd', requestId: 1, attempt: 1 }, {}).includes(CLAUDE_TEXTS_NOTE)); assert.match(CLAUDE_TEXTS_NOTE, /edit 의 texts 에 '=== 번호'/);
  // [2026-12-29] Claude API 도 — 도구 설명에만 있던 때에는 실제 실행 네 번의 edit 31번에서 한 번도 쓰지 않았다. 다른 제공자와 office(texts 칸이 없다)에는 가지 않는다
  const brief = { surface: 'v3', doc_id: 'd', request_id: 1, instruction: '써 줘', context: '본문' }; assert.ok(apiTaskPromptV2(brief, { claude: true }).includes(CLAUDE_TEXTS_NOTE)); assert.ok(!apiTaskPromptV2(brief).includes(CLAUDE_TEXTS_NOTE)); assert.ok(!apiTaskPromptV2({ ...brief, surface: 'office' }, { claude: true }).includes(CLAUDE_TEXTS_NOTE));
  const sent = async (provider, model) => { const bodies = []; const ai = new AiProposer({ ai: { provider, model, enabled: true } }, { key: 'fake-key', fetch: async (url, init) => { bodies.push(String(init.body)); return new Response('{}', { status: 401 }); } });
    await assert.rejects(ai.runV2({ brief }, { toolContext: { surface: 'v3', tools: [{ name: 'finish', description: '', parameters: { type: 'object', properties: {} } }], call: async () => ({}) } })); assert.ok(bodies.length, provider + ' 요청을 보냈다'); return bodies[0].includes(JSON.stringify(CLAUDE_TEXTS_NOTE).slice(1, -1)); };
  assert.deepEqual([await sent('anthropic', 'claude-x'), await sent('openai', 'gpt-x'), await sent('gemini', 'gemini-x')], [true, false, false]);
});
