// [hwpx-cowork] 2026-12-19 fill 나눠 반영(W3)·fill 의 같은 서식(W4) — 기관 서식 샘플 평가(artifacts/agency-samples-20261218/ANALYSIS.md §2) 뒤.
//  · W3: 앞 fill 항목이 바꾼 칸 글을 뒤 항목이 찾으면(문단이 여럿인 칸의 find) 준비 단계 오류는 '찾기 실패' 표지로 갈라 앞 덩이를 먼저 반영하고 뒤를 다시 낸다
//        (예전에는 오류 글 정규식이 칸 찾기 글을 못 잡아 insert_document 전체가 실패 — 13번 대비표 밑줄)
//  · W4: 원문과 같은 바꾸기처럼, 이미 그 서식인 format(SAME)도 건너뛰고 fill_notes 에 알린다. 지우기·옮기기의 SAME 은 그대로 오류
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

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const load = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const lay = (o) => o?.structure || (o?.saved || []).find((x) => x && (x.result || x.labels)) || (o?.layout || [])[0];
setAgencySkill(true);

/** 원본: s0/p1 '제목 줄' · s0/p2 표(2×2) — 칸 (1,1)은 문단 둘(s0/p2/n3 '현행 규정', s0/p2/n4 '개정 규정') */
function tableSource() {
  const doc = load(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, ['제목 줄']);
  doc.insertTableAfter(0, 1, { rows: [['구분', '내용'], ['가', '현행 규정 개정 규정']] }, { author: 'x' });
  const d2 = load(Buffer.from(docBytesSync(doc)));
  d2.resolveChanges(d2.changes().map((c) => c.id), 'accept', { tolerant: true });
  return Buffer.from(docBytesSync(d2));
}

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-split-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'fill.hwpx', bytes: blankBytes(), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '예시 범위를 새 내용으로 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const upload = async (service, docId, rid, name, bytes) => String((await service.addRequestFile(docId, { rid, sourceFileId: `local:${crypto.createHash('sha256').update(bytes).digest('hex')}`, name, bytes }, user, AGENT)).aid);
const allTexts = (doc) => {
  const out = [];
  doc.sections.forEach((s, si) => s.bodyParas.forEach((_, i) => {
    out.push(doc.text(`s${si}/p${i}`, 'final'));
    for (let n = 0; n < 40; n++) { try { out.push(doc.text(`s${si}/p${i}/n${n}`, 'final')); } catch { break; } }
  }));
  return out;
};

test('W3: 앞 fill 항목이 바꾼 칸 글(문단이 여럿인 칸)을 뒤 항목이 찾으면 나눠 반영한다 — 바꿈·서식 둘 다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '대비표.hwpx', tableSource());
  const cell = { table: 's0/p2#t0', row: 1, col: 1 };
  const fill = [
    { op: 'replace', at: 's0/p2/n4', whole: true, with: '새 개정 규정' },
    { op: 'format', at: cell, find: '새 개정', char: { underline: true } },
    { op: 'replace', at: cell, find: '새 개정 규정', with: '새 개정 규정(안)' },
  ];
  const ops = [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p2', fill }];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT);
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry.failed || dry.apply_failed));
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const notes = JSON.stringify(lay(out).result[0].fill_notes || []);
  assert.match(notes, /나눠 반영/u, notes);
  await service.applyProposal(docId, lay(out).pid, user);
  const texts = allTexts(await store.doc(docId));
  assert.ok(texts.includes('새 개정 규정(안)'), JSON.stringify(texts));
  assert.ok(texts.includes('현행 규정'), JSON.stringify(texts));
});

test('W3: 칸 안 어디에도 없는 글은 나눠도 오류 — 자리(fill[k])와 칸 글을 싣는다', { timeout: 60000 }, async (t) => {
  const { service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '대비표.hwpx', tableSource());
  const fill = [
    { op: 'replace', at: 's0/p1', whole: true, with: '새 제목' },
    { op: 'replace', at: { table: 's0/p2#t0', row: 1, col: 1 }, find: '없는 글', with: '무엇' },
  ];
  const ops = [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p2', fill }];
  const out = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT);
  const err = JSON.stringify(out.failed || out.apply_failed || out);
  assert.match(err, /fill\[1\]/u, err);
  assert.match(err, /어디에도 「없는 글」/u, err);
});

test('W4: 이미 그 서식인 format 은 건너뛰고 fill_notes — 다른 op 는 그대로 반영', { timeout: 60000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '대비표.hwpx', tableSource());
  const fill = [
    { op: 'format', at: 's0/p1', style: '바탕글' },
    { op: 'replace', at: 's0/p1', whole: true, with: '새 제목' },
  ];
  const ops = [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p2', fill }];
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const notes = JSON.stringify(lay(out).result[0].fill_notes || []);
  assert.match(notes, /fill\[0\] format: (이미 그 서식이라|원문과 같아) 건너뜀/u, notes);
  await service.applyProposal(docId, lay(out).pid, user);
  assert.ok(allTexts(await store.doc(docId)).includes('새 제목'));
});
