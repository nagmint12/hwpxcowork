// 필요한 만큼만(2026-11-04·11-05): API 실행은 서식이 필요한 요청(선택 서식·지시의 서식 낱말)이 아니면 문단 서식 번호·값을 싣지 않고,
// 필요한 문단의 서식은 모델이 읽어 온다. 반복 횟수는 자르지 않는다. API 는 가짜 fetch, 문서·서버는 임시 복사본. 유료 호출 없음.
// 2026-12-03: MCP 는 v3 하나 — 예전 연결의 서식 줄이기(leanFormattingInput·taskText·get_formatting 도구)와 도구 없는 최종 JSON 실행은 지웠다.
// 새 연결에서는 요청 내용(brief)에 서식 번호가 없고, 서식 요청이면 read(view='format') 안내 한 줄, 모델은 read(view='format', at) 로 그 문단 서식만 읽는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { needsFormatting } from '../server/ai.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { createPersonalAi } from '../server/personal-ai.js';
import { fixture } from './helpers/server.mjs';
import { jsonResponse as json, openaiTurn, toolOutputs, firstUserText, toolNames, parseOut } from './helpers/apiv3-fake.mjs';

const INPUT = {
  kind: 'instruct', label: '지시', instruction: '오탈자를 고쳐 줘', options: {}, docTitle: '시험', tables: [], attachments: [],
  target: { scope: 'document', ref: 's0/p0', refs: ['s0/p0', 's0/p1', 's0/p2'], text: '' },
};

test('needsFormatting: 선택 서식·서식 낱말이면 필요, 오탈자·수치 대조·절 쓰기는 아님', () => {
  assert.equal(needsFormatting(INPUT), false);
  for (const instruction of ['둘째 문단을 굵게 해줘', '다른 표와 서식을 맞춰줘', '글자 크기 11pt', '줄 간격을 넓혀', '스타일을 개요 2로']) assert.equal(needsFormatting({ instruction }), true, instruction);
  assert.equal(needsFormatting({ instruction: '다듬어 줘', options: { format: { bold: true } } }), true);
  for (const instruction of ['표와 본문 수치가 다른 곳을 고쳐줘', '시사점 절을 써 줘']) assert.equal(needsFormatting({ instruction }), false, instruction);
});

const FORMAT_HINT = "read(view='format'";

test("서버 개인 API(v3): 요청 내용에 서식 번호 없이 보내고 모델이 read(view='format') 로 한 문단만 받음 · 굵게 요청에는 서식 읽기 안내 · 반복 횟수로 자르지 않는다(56 라운드)", async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-native-lean-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const user = { name: '시험', role: 'admin' }, config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'fixture.hwpx', bytes: fs.readFileSync(fixture('tool_memo_tracked.hwpx')), by: user.name }).id;
  let round = 0; const bodies = [];
  service.personalAi = createPersonalAi({ config, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body); bodies.push(body); round++;
    const outs = toolOutputs('openai', body);
    if (round === 1) {
      const first = firstUserText('openai', body);
      for (const word of ['charPrId', 'paraPrId', 'emptyCharPrId', '문서 서식 정의']) assert.ok(!first.includes(word), `서식 번호·정의 없음: ${word}`);
      assert.ok(!first.includes(FORMAT_HINT), '서식 낱말 없는 요청에는 서식 읽기 안내도 없다');
      assert.ok(toolNames('openai', body).includes('read'));
      return json(openaiTurn([['read', { view: 'format', at: 's0/p1' }, 'fmt']]));
    }
    if (round === 2) {
      const out = outs.find(o => o.id === 'fmt');
      assert.ok(out && /s0\/p1/.test(out.text) && !/<hh:head|rawHeaderXml/.test(out.text), `그 문단의 서식만: ${out?.text?.slice(0, 300)}`);
      assert.ok(!/s0\/p2\b/.test(out.text), '다른 문단 서식은 싣지 않는다');
    }
    if (round <= 56) assert.equal(outs.length, round - 1);
    if (round <= 54) return json(openaiTurn([['read', { view: 'text', at: 's0/p0..s0/p2' }, `read_${round}`]]));
    if (round === 55) return json(openaiTurn([['edit', { ops: [{ op: 'replace', at: 's0/p1', find: '둘째 문단', with: '두 번째 문단', reason: '요청한 표현 수정' }] }, 'actual_write']]));
    if (round === 56) {
      const receipt = parseOut(outs.find(o => o.id === 'actual_write')?.text || '');
      assert.ok(receipt?.saved?.length === 1, `제안 하나 저장: ${JSON.stringify(receipt)?.slice(0, 300)}`);
      return json(openaiTurn([['finish', { summary: '표현 하나를 고쳤습니다.' }, 'fin']]));
    }
    // 둘째 요청(굵게): 서식 읽기 안내가 요청 내용에 있다
    assert.ok(firstUserText('openai', body).includes(FORMAT_HINT), '서식 요청에는 서식 읽기 안내');
    return json(openaiTurn([['finish', { no_changes_reason: '시험 — 서식 안내만 확인합니다.' }, 'fin2']]));
  } });
  service.personalAi.save(user, { provider: 'openai', model: 'fake-model', key: 'fake-api-key' });
  const done = await service.createRequest(docId, { kind: 'instruct', route: 'server', target: { ref: 's0/p1' }, instruction: '둘째 문단을 두 번째 문단으로 고쳐 줘' }, user);
  assert.equal(done.request.status, 'done', done.request.error || ''); assert.equal(round, 56);
  const saved = await service.listProposals(docId); assert.equal(saved.length, 1); assert.equal(saved[0].replace, '두 번째 문단');
  const bold = await service.createRequest(docId, { kind: 'instruct', route: 'server', target: { ref: 's0/p1' }, instruction: '이 문단을 굵게 해줘' }, user);
  assert.equal(bold.request.status, 'done', bold.request.error || ''); assert.equal(round, 57);
});

test('get_formatting: header.xml 원문은 part=raw 로 물을 때만, 응답(JSON) 크기가 한도 안이 되게 나눠 주고 이어 붙이면 원문 그대로', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-raw-header-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), ai: {}, agents: { leaseMinutes: 10 }, limits: { mcpResponseChars: 5000 } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'fixture.hwpx', bytes: fs.readFileSync(fixture('tool_memo_tracked.hwpx')), by: '시험' }).id;
  const xml = (await store.doc(docId)).header.xml;
  assert.ok(xml.length > 5000, `시험 문서 header 가 한도보다 커야 한다: ${xml.length}`);
  assert.ok(!('rawHeaderXml' in (await service.getFormatting(docId, { refs: ['s0/p1'] })).header), 'refs 응답에는 원문 없음');
  let from = 0, joined = '', pages = 0;
  while (from != null && pages < 100) {
    const page = await service.getFormatting(docId, { part: 'raw', from });
    assert.ok(JSON.stringify(page, null, 1).length <= 5000, `응답 ${JSON.stringify(page, null, 1).length}자`);
    joined += page.text; from = page.nextFrom; pages++;
  }
  assert.equal(joined, xml); assert.ok(pages > 1);
});
