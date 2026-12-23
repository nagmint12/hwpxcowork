// [hwpx-cowork] 2026-12-22 서식 점검 — 지시 글이 이름을 적어 시킨 스타일은 '역할 스타일 아님'(no_role)으로 세지 않는다.
// 근거: 실제 AI 확인 W3 — '스타일 「…」을 새로 만들어서 써 줘'를 그대로 한 문단 11개가 역할 밖으로 셌다. AI 가 지시 없이 만든 스타일은 예전대로 센다.
// 글·이름은 모두 지어낸 것이다. 모델을 부르지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { HwpxContainer } from '../engine/container.js';
import { writeZipSync } from '../engine/zip-sync.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { layoutChecker } from '../server/layout-check.js';
import * as FC from '../server/format-check.js';
import { dryReuseStats } from '../server/page-estimate.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
setAgencySkill(true);
test.after(async () => { await layoutChecker().stop(); });

/** 역할 스타일 「가상 항목」 하나만 가진 기관 서식이 지정된 문서 + 그 역할로 쓴 글 둘 */
async function setup(t, instruction) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-asked-style-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const doc = new HwpxDoc(containerFromBytesSync(new Uint8Array(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')))));
  doc.insertFinalParagraphsAfter(0, 0, ['가상 항목 하나의 글이다', '가상 항목 둘의 글이다']); doc.acceptAll();
  const store = new Store(path.join(tmp, 'store'));
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { layout: true, pages: { enabled: true } }, formatCheck: { fonts: false }, experiments: { agencySkill: true } };
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const files = new Map([['가상 서식/SKILL.md', Buffer.from('# 가상 서식\n')], ['가상 서식/agency/manifest.json', Buffer.from(JSON.stringify({ styles: [{ name: '가상 항목' }] }))]]);
  const zip = Buffer.from(writeZipSync(new HwpxContainer(files, [...files.keys()])));
  const sha = crypto.createHash('sha256').update(zip).digest('hex');
  service.chat = { assignedSkillAid: () => null, assignedAgencyArchive: () => ({ sha, bytes: zip }), docAgencySkill: () => null };
  const id = store.create({ fileName: 'asked.hwpx', bytes: Buffer.from(docBytesSync(doc)), by: user.name }).id;
  const r = (await service.createRequest(id, { kind: 'instruct', instruction, target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId: id, rid: r.rid });
  return { service, id, rid: r.rid, edit: (input) => service.agentEdit(id, { rid: r.rid, ...input }, user, AGENT) };
}
/** 역할 밖으로 센 문단 수(없으면 0) — read(view='check') 와 같은 보기에서 */
const noRole = async (d, dryRunId = null) => {
  const v = await d.service.formatCheckView(d.id, { rid: d.rid, dryRunId }, user);
  assert.ok(Array.isArray(v.items), JSON.stringify(v).slice(0, 400));
  return Number(v.items.map((x) => /역할 스타일이 아닌 글 문단 (\d+)개/.exec(x.text)?.[1]).find(Boolean) || 0);
};
const summary = (name) => [
  { op: 'styles', define: [{ name, char: { bold: true, color: '#0000FF' }, paragraph: { leftMarginPt: 10 } }] },
  { op: 'insert', after: 's0/p1', paragraphs: [{ text: '첫 항목의 핵심 한 줄', style: name }] },
  { op: 'insert', after: 's0/p2', paragraphs: [{ text: '둘째 항목의 핵심 한 줄', style: name }] },
];

test('이름 맞추기: 지시 글에 그대로 있는 이름만 — 두 글자부터 · 긴 이름 먼저 · 보통 낱말 이름은 스타일로 부른 꼴일 때만', () => {
  const names = ['핵심 요약', '요약', '본문', '제목', '가', 'Body Text', '가상 항목'];
  const at = (text) => FC.askedStyleNames(text, names);
  assert.deepEqual(at('스타일 「핵심 요약」을 새로 만들어서 써 줘'), ['핵심 요약'], '긴 이름 안의 「요약」은 세지 않는다');
  assert.deepEqual(at('핵심 요약 문단과 요약 문단을 넣어 줘'), ['요약', '핵심 요약']);
  assert.deepEqual(at('핵심요약을 넣어 줘'), [], '비슷한 이름은 추측하지 않는다');
  assert.deepEqual(at('본문의 제목을 고쳐 줘 가'), [], '보통 낱말');
  assert.deepEqual(at('「본문」으로, 제목 스타일로 맞춰 줘'), ['본문', '제목']);
  assert.deepEqual(at('Body Texture 를 쓰고'), []); assert.deepEqual(at('Body Text로 써'), ['Body Text']);
  assert.deepEqual(at(''), []); assert.deepEqual(FC.askedStyleNames('핵심 요약', null), []);
});

test('지시가 이름을 적은 새 스타일: dry_run · 저장 뒤 · 반영 뒤 모두 역할 밖으로 세지 않고, dry_run 결과를 저장 때 그대로 쓴다', { timeout: 120000 }, async (t) => {
  const d = await setup(t, '항목마다 첫머리에 한 줄 요약을 넣어 줘. 이 문단에 쓸 스타일 「핵심 요약」(굵게, 파란색)을 새로 만들어서 써 줘.');
  assert.equal(await noRole(d), 2, '바탕글로 쓴 두 문단은 예전처럼 센다(대조군)');
  const dry = await d.edit({ ops: summary('핵심 요약'), dryRun: true });
  assert.ok(!dry.failed?.length, JSON.stringify(dry).slice(0, 600));
  assert.equal(await noRole(d, dry.dry_run_id), 2, '새 문단 둘은 세지 않고 원래 둘만');
  const hits = dryReuseStats().saveHit;
  const saved = await d.edit({ dryRunId: dry.dry_run_id });
  assert.ok(saved.saved?.length, JSON.stringify(saved).slice(0, 600));
  assert.equal(dryReuseStats().saveHit, hits + 1, '상태 지문이 같아 dry_run 결과를 다시 쓴다');
  assert.equal(await noRole(d), 2);
  await d.service.resolveRequest(d.id, d.rid, { apply: 'rest' }, user);
  assert.equal(await noRole(d), 2, '문서에 들어간 뒤에도');
  // 지시 글은 점검 문맥·보기·카드 요약에 싣지 않는다(이름 목록만)
  const ctx = await d.service._formatCheckCtx(d.id, { rid: d.rid });
  assert.deepEqual(ctx.askedStyles, ['핵심 요약']);
  const shown = JSON.stringify([{ ...ctx, roles: [...ctx.roles] }, await d.service.formatCheckView(d.id, { rid: d.rid }, user), d.service._meta(d.id).requests[0].formatCheck || null]);
  assert.ok(!shown.includes('항목마다 첫머리에'), '지시 글이 새지 않는다');
});

test('AI 가 지시 없이 만든 스타일은 예전대로 센다 · 다른 요청의 지시도 보지 않는다', { timeout: 120000 }, async (t) => {
  const d = await setup(t, '항목마다 첫머리에 한 줄 요약을 넣어 줘.');
  const dry = await d.edit({ ops: summary('핵심 요약'), dryRun: true });
  assert.equal(await noRole(d, dry.dry_run_id), 4);
  await d.edit({ dryRunId: dry.dry_run_id });
  assert.equal(await noRole(d), 4);
  assert.equal((await d.service._formatCheckCtx(d.id, { rid: d.rid })).askedStyles, undefined, '이름이 없으면 칸도 없다(상태 지문이 예전과 같다)');
  await d.service.createRequest(d.id, { kind: 'instruct', instruction: '「핵심 요약」 스타일로 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user);
  assert.equal(await noRole(d), 4);
});
