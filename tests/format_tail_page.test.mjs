// 장 끝 줄만 남은 쪽(2026-12-10 측정 S1 뒤 고침 — server/layout-worker.js tailShort · server/page-estimate.js TAIL_NOTE · server/format-check.js FIX.sparse_page).
// 양식 본문 스타일을 입히자 장마다 마지막 한 줄이 새 장 앞 쪽에 홀로 남았고(찬 비율 2%), '넘침'으로 알리자 AI 가 본문 문단 간격을 스타일과 다르게 덧줬다.
// 사용자 결정: 앞 쪽 문단의 끝 줄만 있고 다음 쪽이 서식이 정한 새 쪽이면 서식대로의 결과로 — 서식 점검의 넘침에서 빼고 쪽 수 어림이 사실로 알린다.
// 통째로 밀린 문단(한 줄 문단 36개 — 끝 문단이 다음 쪽)·밀린 그림은 예전처럼 거의 빈 쪽으로 센다(tests/mcp_format_check.test.mjs 의 '거의 빈 쪽' 시험).
// 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { formatParagraphs } from '../engine/formatting.js';
import { LayoutChecker, layoutChecker } from '../server/layout-check.js';
import { FIX } from '../server/format-check.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const LONG = '가상 문단의 긴 글이다. '.repeat(24);   // 여러 줄 문단(A4·10pt 로 예닐곱 줄)
const oneLiners = (n) => Array.from({ length: n }, (_, i) => `가상 한 줄 ${i + 1}`);

const blank = () => new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK)));
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const breakBefore = (doc, idx) => { const ps = doc.paragraphs({ nested: false }); formatParagraphs(doc, idx.map((i) => ps[i].ref), { paragraph: { pageBreakBefore: true } }); fin(doc); };

test('작업자: 앞 쪽 문단의 끝 줄만 있고 다음 쪽이 쪽 나누기면 tailShort(거의 빈 쪽에서 뺌), 통째로 밀린 한 줄 문단은 예전처럼 센다', { timeout: 120000 }, async () => {
  // ① 한 줄 문단 30개 + 긴 문단 하나(끝 몇 줄이 둘째 쪽으로) → 셋째 쪽은 쪽 나누기로 시작하는 새 장
  const tail = fin(blank()); tail.insertFinalParagraphsAfter(0, 0, [...oneLiners(30), LONG, '다음 장 제목', LONG]); fin(tail); breakBefore(tail, [32]);
  // ② 대조군: 한 줄 문단 36개 — 끝 문단이 통째로 둘째 쪽, 셋째 쪽은 새 장(예전 시험과 같은 꼴)
  const whole = fin(blank()); whole.insertFinalParagraphsAfter(0, 0, [...oneLiners(36), '다음 장 제목', LONG]); fin(whole); breakBefore(whole, [37]);
  // ③ 대조군: ①과 같은 글에 쪽 나누기 없음 → 둘째 쪽이 이어지는 글로 차므로 짧은 쪽 없음
  const flow = fin(blank()); flow.insertFinalParagraphsAfter(0, 0, [...oneLiners(30), LONG, '다음 장 제목', LONG]); fin(flow);
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([tail, whole, flow].map((d) => ({ bytes: new Uint8Array(docBytesSync(d)) })), { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [t, w, f] = r.results;
    const sparse = (x) => (x.fills || []).filter(([, v]) => v < 0.15).map(([p]) => p);
    assert.equal(t.pages, 3, JSON.stringify(t));
    assert.deepEqual(sparse(t), [], '장 끝 줄만 남은 쪽은 거의 빈 쪽(넘침)에서 뺀다');
    assert.equal(t.tailShort?.length, 1, JSON.stringify(t)); assert.equal(t.tailShort[0][0], 1); assert.ok(t.tailShort[0][1] < 0.15);
    assert.equal(w.pages, 3); assert.deepEqual(sparse(w), [1], '통째로 밀린 문단이 남긴 쪽은 센다'); assert.equal(w.tailShort, undefined);
    assert.deepEqual(sparse(f), []); assert.equal(f.tailShort, undefined, '쪽 나누기가 없으면 짧은 쪽이 아니다');
  } finally { await lc.stop(); }
});

test('영수증: 장 끝 줄만 남은 쪽은 pages.tail·사실 한 줄로 알리고 서식 점검의 넘침에는 없다 · 거의 빈 쪽의 고치는 길에 서식 일치와의 관계', { timeout: 120000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-tailpage-'));
  t.after(async () => { await layoutChecker().drain(); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'tail.hwpx', bytes: fs.readFileSync(BLANK), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '장을 나눠 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid });
  const brk = { paragraph: { pageBreakBefore: true } };
  const ops = [{ op: 'insert', after: 's0/p0', paragraphs: [...oneLiners(30).map((text) => ({ text })), { text: LONG }, { text: '다음 장 제목', format: brk }, { text: LONG }] }];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT);
  assert.ok(!dry.failed, JSON.stringify(dry.failed));
  const pg = dry.pages;
  assert.ok(pg.all_applied >= 3, JSON.stringify(pg));
  assert.deepEqual(pg.tail?.map((x) => x.page), [2], JSON.stringify(pg));
  assert.ok(!pg.sparse?.some((x) => x.page === 2), '거의 빈 쪽 목록에는 없다');
  assert.match(pg.note, /2쪽에는 앞 쪽 문단의 끝 줄만 있다\(tail — 다음 쪽이 서식이 정한 새 쪽이라 서식대로 생긴 짧은 쪽\)/);
  assert.doesNotMatch(pg.note, /2쪽이 거의 비었다/);
  assert.doesNotMatch(JSON.stringify(dry.check ?? ''), /거의 비었다/, '서식 점검 한 줄에 넘침으로 없다');
  // 고치는 길: 문단 간격을 스타일과 다르게 덧주면 서식 일치로 센다(두 항목의 관계 — 사실)
  assert.match(FIX.sparse_page(), /문단 간격·줄 간격을 스타일과 다르게 덧주면 서식 일치\(style_override\)로 센다/);
});
