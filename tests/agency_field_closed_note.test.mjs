// [hwpx-cowork] 2026-12-21 Q1(사용자 결정 1-A) — 예시의 여러 문단 누름틀(CLICK_HERE)을 예시 범위 넣기가 범위 끝에서 닫아 남기면(engine/agency/snippet.js
// dropUnpairedFields {closeClickHere}) 덮는 범위가 예시보다 줄었다는 사실을 영수증에 한 줄로 알린다(막지 않는다 — 제안은 그대로 만들어지고 반영된다).
//  ① 시작만 든 범위: 영수증 fields_closed = 누름틀 이름·예시에서 덮던 문단 수와 주소·이 넣기의 범위 끝과 문단 수
//  ② 누름틀을 통째로 든 범위·끝만 든 범위(시작은 범위 앞 — 예전대로 뺌)·칸 안 누름틀 없음: 알림 없음
// 원본은 엔진으로 만든 합성 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { docBytesSync, containerFromBytesSync } from '../engine/toc.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { extractSnippet } from '../engine/agency/snippet.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
setAgencySkill(true);
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const load = (b) => new HwpxDoc(containerFromBytesSync(b));
const blank = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const BEGIN = (id, name) => `<hp:ctrl><hp:fieldBegin id="${id}" type="CLICK_HERE" name="${name}" editable="1" dirty="1" zorder="-1" fieldid="${id + 7}" metaTag=""><hp:parameters cnt="3" name=""><hp:integerParam name="Prop">9</hp:integerParam><hp:stringParam name="Command" xml:space="preserve">Clickhere:set:24:Direction:wstring:6:내용을 입력 </hp:stringParam><hp:stringParam name="Direction">내용을 입력</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`;
const END = (id) => `<hp:ctrl><hp:fieldEnd beginIDRef="${id}" fieldid="${id + 7}"/></hp:ctrl>`;

/** p1 제목 · p2~p4 를 감싼 안내 누름틀 「본문 안내」 · p5 '홍길동' 만 감싼 누름틀 「이름」 · p6 끝 줄 */
function source() {
  const doc = load(blank());
  doc.insertFinalParagraphsAfter(0, 0, ['제목 줄', '첫째 본문 문단입니다', '둘째 본문 문단입니다', '셋째 본문 문단입니다', '이름: 홍길동 님', '끝 줄']);
  let x = doc.sections[0].xml;
  x = x.replace('<hp:t>첫째 본문 문단입니다</hp:t>', BEGIN(9001, '본문 안내') + '<hp:t>첫째 본문 문단입니다</hp:t>');
  x = x.replace('<hp:t>셋째 본문 문단입니다</hp:t>', '<hp:t>셋째 본문 문단입니다</hp:t>' + END(9001));
  x = x.replace('<hp:t>이름: 홍길동 님</hp:t>', '<hp:t>이름: </hp:t>' + BEGIN(9002, '이름') + '<hp:t>홍길동</hp:t>' + END(9002) + '<hp:t> 님</hp:t>');
  doc.sections[0].load(x);
  return Buffer.from(docBytesSync(doc));
}

async function insert(t, op) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-field-closed-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'f.hwpx', bytes: blank(), by: user.name }).id;
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '예시 범위를 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid: r.rid });
  const bytes = source();
  const aid = String((await service.addRequestFile(docId, { rid: r.rid, sourceFileId: `local:${crypto.createHash('sha256').update(bytes).digest('hex')}`, name: '예시.hwpx', bytes }, user, 'codex')).aid);
  const out = await service.agentEdit(docId, { rid: r.rid, ops: [{ ...op, attachment_id: aid }] }, user, 'codex');
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out.failed || out.apply_failed));
  assert.ok(service._meta(docId).proposals.some((p) => p.status === 'pending'), '제안은 만들어진다(막지 않는다)');
  return out;
}
/** 영수증 어디에 있든 fields_closed 글을 모은다 */
function closedNotes(out) {
  const acc = [];
  const walk = (v) => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'fields_closed' && typeof x === 'string') acc.push(x); else walk(x); } };
  walk(out);
  return acc;
}

test('① 시작만 든 범위 — 누름틀이 예시보다 줄여 덮인다는 사실을 영수증에 한 줄(이름·예시 n문단·범위 끝 m문단)', { timeout: 120000 }, async (t) => {
  const out = await insert(t, { op: 'insert_document', after: 's0/p0', from: 's0/p1', to: 's0/p3' });
  const notes = closedNotes(out);
  assert.equal(notes.length, 1, JSON.stringify(out));
  assert.equal(notes[0], '누름틀 「본문 안내」: 예시에서는 3문단(s0/p2~s0/p4)을 덮고, 이 넣기에서는 범위 끝 s0/p3 에서 닫았습니다(2문단 — 시작·이름·안내 글은 그대로)');
  // 엔진 보고(구조) — 같은 사실
  const r = extractSnippet(load(source()), { from: 's0/p2', to: 's0/p2', keepPageParts: true }).report;
  assert.deepEqual(r.fields_closed, [{ name: '본문 안내', from: 's0/p2', example_to: 's0/p4', to: 's0/p2', example: 3, here: 1 }]);
});

test('② 통째로 든 범위·끝만 든 범위는 알림 없음', { timeout: 120000 }, async (t) => {
  assert.deepEqual(closedNotes(await insert(t, { op: 'insert_document', after: 's0/p0', from: 's0/p1', to: 's0/p6' })), []);
  assert.deepEqual(closedNotes(await insert(t, { op: 'insert_document', after: 's0/p0', from: 's0/p3', to: 's0/p6' })), []);
  const doc = load(source());
  assert.equal(extractSnippet(doc, { from: 's0/p1', to: 's0/p6' }).report.fields_closed, undefined);
  assert.equal(extractSnippet(doc, { from: 's0/p5', to: 's0/p5' }).report.fields_closed, undefined);
});
