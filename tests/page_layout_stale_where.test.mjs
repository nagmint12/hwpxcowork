// node --test tests/page_layout_stale_where.test.mjs — 쪽 구성 STALE 오류에 '무엇이 바뀌었고 어느 제안이 바꿨는지'(2026-12-11 사용자 지시 — AI 에게 가는 오류에 정확한 자리).
// 실제 일: Codex 가 기관 서식 뼈대·쪽 번호 부호를 한 요청에 내고 dry_run 8번 중 5번을 '구역 구성이 바뀌었습니다. get_page_layout으로 다시 읽고…'(v3 에 없는 도구)로
// 헛돌았다 — 무엇이 바뀌었는지도, 먼저 반영된 어느 제안 때문인지도 없어 op 를 하나씩 바꿔 보았다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { editPageLayout, pagePartsShape, describePartsChange, describeParaCounts } from '../engine/page-layout.js';
import { normalizePageLayoutOps } from '../server/page-layout-schema.js';
import { root } from './helpers/server.mjs';

const user = { name: '쪽 구성 오류 자리', role: 'admin' };
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');

/** 구역 셋: s0 = ['', 가0, 가1, 가2] · s1 = [나0, 나1, 나2] · s2 = [다0, 다1, 다2] */
async function threeSections() {
  const doc = await HwpxDoc.load(fs.readFileSync(BLANK));
  ['가0', '가1', '가2', '나0', '나1', '나2', '다0', '다1', '다2'].forEach((t, i) => doc.insertParagraphAfter(0, i, t, {}));
  if (doc.changes().length) doc.acceptAll();
  editPageLayout(doc, normalizePageLayoutOps([{ op: 'split_section', before_ref: 's0/p4' }]));
  editPageLayout(doc, normalizePageLayoutOps([{ op: 'split_section', before_ref: 's1/p3' }]));
  return Buffer.from(await doc.save());
}

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-plwhere-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const store = new Store(dir);
  const service = new Service({ store, config: { root: dir, dataDir: dir, tutorial: { enabled: false } }, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false } });
  const id = store.create({ fileName: 'layout.hwpx', bytes: await threeSections(), by: user.name, extra: { settings: { editMode: 'realtime', track: 'final' } } }).id;
  const request = (await service.createRequest(id, { kind: 'instruct', target: { scope: 'document' }, instruction: '쪽 구성 시험', route: 'queue' }, user)).request;
  return {
    service, id, request,
    layout: (ops) => service.propose(id, { rid: request.rid, type: 'page_layout', pageLayout: { ops } }, user),
    propose: (body) => service.propose(id, { rid: request.rid, ...body }, user),
    apply: (pid) => service.applyProposal(id, pid, user),
    applyRest: () => service.resolveRequest(id, request.rid, { apply: 'rest' }, user),
  };
}

test('구역 구성 얼개: 구역 수·구역마다 머리말·쪽 번호·구역 정의, 본문 문단 수의 차이를 사람 말로', async () => {
  const doc = await HwpxDoc.load(await threeSections());
  const before = pagePartsShape(doc);
  assert.equal(before.sections.length, 3);
  assert.deepEqual(before.paras, [4, 3, 3]);
  editPageLayout(doc, normalizePageLayoutOps([{ op: 'header', section: 1, text: '둘째 구역 머리말' }, { op: 'page_number', section: 2, position: 'BOTTOM_RIGHT' }]));
  assert.equal(describePartsChange(before, pagePartsShape(doc)), '구역 2(s1): 머리말 · 구역 3(s2): 쪽 번호');
  editPageLayout(doc, normalizePageLayoutOps([{ op: 'merge_section', section: 0 }]));
  const merged = pagePartsShape(doc);
  assert.match(describePartsChange(before, merged), /^구역 수 3 → 2/);
  assert.match(describeParaCounts(before, merged), /^구역 수 3 → 2 · 구역 1\(s0\) 본문 문단 4 → 7개/);
  assert.equal(describePartsChange(null, merged), null, '얼개가 없는 예전 제안');
});

test('구역 구성 STALE: 바뀐 구역·부분과 먼저 반영된 쪽 구성 제안(번호·내용)을 싣고, v3 에 없는 도구 이름은 쓰지 않는다', async (t) => {
  const s = await setup(t);
  const mine = await s.layout([{ op: 'page_number', section: 2, position: 'BOTTOM_RIGHT' }]);
  assert.ok(mine.pageLayout.state.shape, '제안할 때 구역 구성 얼개를 적어 둔다');
  const header = await s.layout([{ op: 'header', section: 1, text: '둘째 구역 머리말' }]);
  await s.apply(header.pid);
  await assert.rejects(s.apply(mine.pid), (e) => {
    assert.equal(e.code, 'STALE');
    assert.match(e.message, /^제안한 뒤 구역 구성/);
    assert.match(e.message, /바뀐 것: 구역 2\(s1\): 머리말/);
    assert.match(e.message, new RegExp(`먼저 반영된[^:]*: #${header.pid} 「`));
    assert.match(e.message, /머리말/);
    assert.doesNotMatch(e.message, /get_page_layout/);
    assert.match(e.message, /read\(view='page'\)/);
    return true;
  });
});

test('문단 수 STALE: 어느 구역의 본문 문단 수가 몇에서 몇으로 바뀌었는지', async (t) => {
  const s = await setup(t);
  await s.propose({ afterRef: 's0/p0', text: '맨 앞 새 문단' });
  const late = await s.layout([{ op: 'merge_section', section: 0 }, { op: 'split_section', before_ref: 's0/p5' }]);
  const out = await s.applyRest();
  const bad = out.results.find((x) => x.pid === late.pid);
  assert.deepEqual([bad.ok, bad.code], [false, 'STALE']);
  assert.match(bad.error, /문단이 늘거나 줄었습니다\(바뀐 것: 구역 1\(s0\) 본문 문단 4 → 5개\)/);
});
