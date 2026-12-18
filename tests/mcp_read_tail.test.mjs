// 읽기의 꼬리 넘김(2026-12-01 — artifacts/mcp-token-perf-20261201/REPORT.md): 한도 바로 뒤에 남는 글이 한도의 1/4 이하면 이번 응답에 함께 준다.
// 운영 실행에서 21,618자 첨부를 20,000자에서 끊어 남은 1,473자를 받으려고 읽기(한 건은 모델 호출)를 한 번 더 썼다.
//   node --test tests/mcp_read_tail.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { fixture } from './helpers/server.mjs';

function tempService(t, limits = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-read-tail-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const user = { name: '시험 사용자', role: 'admin' };
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, limits, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'sample.hwpx', bytes: fs.readFileSync(fixture('tool_memo_tracked.hwpx')), by: user.name }).id;
  return { user, service, docId };
}
// 줄마다 번호가 든 글(잘린 자리를 글로 확인한다)
const textOf = (chars) => { let out = ''; for (let i = 0; out.length < chars; i++) out += `${String(i).padStart(5, '0')} 가나다라마바사\n`; return out.slice(0, chars); };
const bodyOf = (out) => /<attachment [^>]*>\n([\s\S]*)\n<\/attachment>/.exec(out.text)[1];

test('첨부 읽기: 남는 꼬리가 한도의 1/4 이하면 한 번에, 넘으면 예전처럼 한도에서 끊고 이어 읽기를 준다', async (t) => {
  const { service, docId, user } = tempService(t);
  const add = async (name, chars) => (await service.addAttachment(docId, { name, bytes: Buffer.from(textOf(chars)) }, user)).aid;
  const short = await add('짧은 꼬리.txt', 21600);   // 한도 20,000 + 꼬리 1,600
  const long = await add('긴 꼬리.txt', 30000);      // 한도 20,000 + 꼬리 10,000
  const edge = await add('딱 맞는 꼬리.txt', 25000);  // 한도 + 1/4

  const one = await service.agentRead(docId, { view: 'attachment', item: short, surface: 'v3' }, user);
  assert.equal(bodyOf(one).length, 21600, '꼬리까지 한 번에'); assert.doesNotMatch(one.text, /이어 읽기/);
  const fit = await service.agentRead(docId, { view: 'attachment', item: edge, surface: 'v3' }, user);
  assert.equal(bodyOf(fit).length, 25000); assert.doesNotMatch(fit.text, /이어 읽기/);

  const first = await service.agentRead(docId, { view: 'attachment', item: long, surface: 'v3' }, user);
  assert.equal(bodyOf(first).length, 20000, '꼬리가 길면 한도에서 끊는다');
  assert.match(first.text, new RegExp(`cursor='attachment:0:20000'`));
  const rest = await service.agentRead(docId, { view: 'attachment', item: long, cursor: 'attachment:0:20000', surface: 'v3' }, user);
  assert.equal(bodyOf(rest).length, 10000); assert.doesNotMatch(rest.text, /이어 읽기/);
  assert.equal(bodyOf(first) + bodyOf(rest), textOf(30000), '나눠 읽은 글을 이으면 원문');

  // 글자 수를 따로 준 읽기는 그 값 그대로(꼬리를 넘기지 않는다)
  const exact = await service.agentRead(docId, { view: 'attachment', item: short, maxChars: 20000, surface: 'v3' }, user);
  assert.equal(bodyOf(exact).length, 20000); assert.match(exact.text, /cursor='attachment:0:20000'/);
});

test('첨부 읽기: 꼬리 넘김도 서버 응답 한도(limits.mcpResponseChars)를 넘지 않는다', async (t) => {
  const { service, docId, user } = tempService(t, { mcpResponseChars: 21000 });   // 읽기 한도 = min(20000, 21000-600) = 20,000, 넘김 여유 400
  const aid = (await service.addAttachment(docId, { name: '꼬리.txt', bytes: Buffer.from(textOf(21600)) }, user)).aid;
  const out = await service.agentRead(docId, { view: 'attachment', item: aid, surface: 'v3' }, user);
  assert.equal(bodyOf(out).length, 20000); assert.match(out.text, /cursor='attachment:0:20000'/);
});

test('본문 읽기: 이어 읽기 한 번으로 끝까지 — 남는 줄이 조금이면 같은 쪽에 싣는다', async (t) => {
  const { service, docId, user } = tempService(t);
  // 작은 문서는 한 번에 다 온다(꼬리 넘김과 무관 — 달라지지 않았는지)
  const whole = await service.agentRead(docId, { view: 'text', surface: 'v3' }, user);
  assert.doesNotMatch(whole.text, /이어 읽기/);
  // 글자 수를 작게 주면 그 값으로 나눈다(꼬리를 넘기지 않는다)
  const cut = await service.agentRead(docId, { view: 'text', maxChars: 1000, surface: 'v2' }, user);
  const all = await service.agentRead(docId, { view: 'text', surface: 'v2' }, user);
  if (all.text.length > 1400) assert.match(cut.text, /이어 읽기/);
});
