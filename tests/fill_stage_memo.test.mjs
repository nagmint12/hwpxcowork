// [hwpx-cowork] 2026-12-11 fill 의 op 결과 기억(engine/page-layout.js fillOpStage — 사용자 지시 '첫 dry_run 31초의 까닭을 찾아 고쳐').
// 실험 9 첫 dry_run: insert_document 6개의 fill op(칸 글 바꾸기 148개)를 30쪽 예시 사본 위에서 미리 보기·제안 만들기 검사·반영 흉내로 같은 입력에 5번씩(30번, 25초),
// 뼈대의 fill op 는 dry_run 마다 두 번씩 다시 반영했다. 같은 원본 내용·같은 fill op·같은 서버 길 조건이면 앞서 만든 결과를 쓴다.
//  ① 제자리 길(뼈대 — op 만의 사본을 고친다): 두 번째는 반영하지 않고 같은 문서 바이트 · 메모를 다는 fill 은 기억하지 않는다
//  ② 사본 길(예시 범위 — 공유 원본): 두 번째는 반영하지 않고 같은 결과 · 공유 원본은 그대로 · 서버 길 조건(문서·작성자)이 다르면 따로
//  ③ 서비스: dry_run → 저장 → 반영이 같은 fill 을 한 번만 반영하고, 기억을 비운 뒤 저장한 것과 같은 문서
//  ④ 칸·글상자 안 문단 범위 's0/p13/n0..n3'(tighten·format 의 at) = 그 주소 목록
// 원본은 시험 도우미가 엔진으로 만든 기관 서식 예시(실제 기관 문서 아님).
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
import { parseOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { editPageLayout } from '../engine/page-layout.js';
import { buildSkeleton } from '../engine/agency/skeleton.js';
import { BoundedMemo, clearContentMemos, contentMemoStats } from '../engine/content-key.js';
import { makeAgency } from './helpers/agency-fixtures.mjs';
// [2026-12-13] 예시 범위 넣기(insert_document {resource|from|to|fill})는 op 하나 = 제안 하나 — 영수증이 structure 가 아니라 saved 의 그 op 줄에 온다
const lay = (o) => o?.structure || (o?.saved || []).find((x) => x && (x.result || x.labels)) || (o?.layout || [])[0];


const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const load = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const bodyTexts = (doc) => doc.sections.flatMap((s, si) => s.bodyParas.map((_, i) => doc.text(`s${si}/p${i}`, 'final')));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const memoOff = process.env.HWPX_CONTENT_MEMO === '0';

setAgencySkill(true);

function engineService(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-memo-e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = new Service({ store: new Store(dir), hub: { broadcast() {}, broadcastAll() {} }, config: { ai: {}, agents: {}, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  let calls = 0; const real = service._layoutFillOps.bind(service);
  service._layoutFillOps = (...a) => { calls++; return real(...a); };
  return { service, calls: () => calls };
}
const fillOpsOf = (service, id = 'engine-test', author = '시험') => service._fillOpsFor({ id, meta: { attachments: [] } }, author);

test('① 제자리 길(뼈대 fill): 같은 뼈대·같은 fill op 는 한 번만 반영하고 같은 문서 — 메모를 다는 fill 은 기억하지 않는다', { skip: memoOff && '기억 끔(HWPX_CONTENT_MEMO=0)' }, (t) => {
  clearContentMemos();
  const { service, calls } = engineService(t);
  const ex = load(makeAgency('A').bytes);
  const body = buildSkeleton(ex, { from: 's0/p2', to: 's0/p6' }).bytes;   // p1 □ 추진 배경 · p2 ○ … · p3 - … · p4 ※ … · p5 □ 주요 내용
  const fill = [
    { op: 'delete_paragraphs', at: 's0/p4' },
    { op: 'replace', at: 's0/p5', whole: true, with: '□ 바꾼 머리' },
    { op: 'replace', at: 's0/p2', find: '시험 운영', with: '첫 운영\n둘째 운영' },
    { op: 'format', at: 's0/p3', char: { bold: true } },
    { find: '대상 기관 12곳', with: '대상 기관 3곳' },
  ];
  const run = (items, fillOps = fillOpsOf(service)) => {
    const doc = load(blankBytes());
    const r = editPageLayout(doc, [{ op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: '본문', resource: 'agency/skeletons/skeleton-1.hwpx', fill: items }],
      { agencySkill: true, documentOf: () => load(body), fillOps, fillFirst: false });
    return { doc, bytes: Buffer.from(docBytesSync(doc)), report: r.reports[0] };
  };
  const a = run(fill);
  assert.equal(calls(), 1);
  const b = run(fill);
  assert.equal(calls(), 1, '같은 뼈대·같은 fill op 는 다시 반영하지 않는다');
  assert.equal(sha(b.bytes), sha(a.bytes), '기억한 결과로 넣은 문서 = 반영해 넣은 문서');
  assert.deepEqual(bodyTexts(b.doc).slice(1), ['□ 추진 배경', '○ 첫 운영', '둘째 운영 결과를 바탕으로 제도 개선 과제를 정리함', '- 대상 기관 3곳, 기간 3개월', '□ 바꾼 머리']);
  assert.deepEqual([b.report.fill_ops, b.report.fill_notes], [a.report.fill_ops, a.report.fill_notes]);
  assert.ok(contentMemoStats().fillStage.hits >= 1, JSON.stringify(contentMemoStats().fillStage));
  // 글 바꾸기 항목({find, with})은 op 반영 뒤에 따로 — op 가 같으면 기억을 쓰고 바뀐 글은 그대로 든다
  const c = run([...fill.slice(0, 4), { find: '대상 기관 12곳', with: '대상 기관 4곳' }]);
  assert.equal(calls(), 1);
  assert.equal(bodyTexts(c.doc)[4], '- 대상 기관 4곳, 기간 3개월');
  // fill op 값이 다르면 따로
  run([fill[0], { op: 'replace', at: 's0/p5', whole: true, with: '□ 다른 머리' }, ...fill.slice(2)]);
  assert.equal(calls(), 2);
  // 서버 길 조건(작성자)이 다르면 따로
  run(fill, fillOpsOf(service, 'engine-test', '다른 사람'));
  assert.equal(calls(), 3);
  // 메모를 다는 fill 은 기억하지 않는다(메모 시각·번호가 그때마다 다르다)
  const memo = [...fill, { op: 'memo', at: 's0/p1', find: '추진 배경', text: '배경 글 확인' }];
  run(memo); run(memo);
  assert.equal(calls(), 5);
});

test('② 사본 길(예시 범위 insert_document): 공유 원본은 그대로 · 두 번째는 반영하지 않고 같은 결과', { skip: memoOff && '기억 끔(HWPX_CONTENT_MEMO=0)' }, (t) => {
  clearContentMemos();
  const { service, calls } = engineService(t);
  const source = load(makeAgency('A').bytes);
  const before = [source.header.xml, ...source.sections.map((s) => s.xml)];
  const fill = [
    { op: 'replace', at: 's0/p2', whole: true, with: '□ 새 사업 배경' },
    { op: 'table_edit', table: 's0/p13#t0', ops: [{ op: 'insert_rows', row: 3, values: [['비용', '100', '80']] }] },
    { find: '평균 10일', with: '평균 7일' },
  ];
  const run = () => {
    const doc = load(blankBytes());
    const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p2', to: 's0/p13', fill }],
      { agencySkill: true, documentOf: () => source, fillOps: fillOpsOf(service), fillFirst: false });
    return { doc, bytes: Buffer.from(docBytesSync(doc)), report: r.reports[0] };
  };
  const a = run();
  assert.equal(calls(), 1);
  const b = run();
  assert.equal(calls(), 1, '같은 원본 내용·같은 fill op 는 다시 반영하지 않는다');
  assert.equal(sha(b.bytes), sha(a.bytes));
  assert.deepEqual([source.header.xml, ...source.sections.map((s) => s.xml)], before, '공유 원본은 고치지 않는다');
  assert.ok(bodyTexts(b.doc).includes('□ 새 사업 배경') && bodyTexts(b.doc).some((x) => x.includes('평균 7일')), JSON.stringify(bodyTexts(b.doc)));
  const [tb] = b.doc.tables(); assert.equal(tb.rows, 5, '표 줄 넣기도 기억한 결과에 든다');
  assert.deepEqual(b.report.fill_ops, a.report.fill_ops);
});

test('③ 서비스: dry_run → 저장 → 반영이 같은 fill 을 한 번만 반영 · 기억을 비우고 저장한 문서와 같다', { timeout: 120000 }, async (t) => {
  const make = async (dir) => {
    const config = { dataDir: path.join(dir, 'data'), configFile: path.join(dir, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
    const store = new Store(path.join(dir, 'store'));
    const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
    let calls = 0; const real = service._layoutFillOps.bind(service);
    service._layoutFillOps = (...a) => { calls++; return real(...a); };
    const docId = store.create({ fileName: 'fill.hwpx', bytes: blankBytes(), by: user.name }).id;
    const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '예시 범위를 새 내용으로 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
    await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
    const bytes = makeAgency('A').bytes;
    const aid = String((await service.addRequestFile(docId, { rid: r.rid, sourceFileId: `local:${sha(bytes)}`, name: '예시.hwpx', bytes }, user, AGENT)).aid);
    return { store, service, docId, rid: r.rid, aid, calls: () => calls };
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-memo-s-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const op = (aid) => ({ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p2', to: 's0/p13', fill: [
    { op: 'replace', at: 's0/p2', whole: true, with: '□ 새 사업 배경' },
    { op: 'format', at: 's0/p4', char: { bold: true } },
    { find: '평균 10일', with: '평균 7일' },
  ] });
  const finalOf = async (x) => {
    const out = await x.service.agentEdit(x.docId, { rid: x.rid, ops: [op(x.aid)] }, user, AGENT);
    assert.ok(!out.failed?.length, JSON.stringify(out.failed));
    await x.service.applyProposal(x.docId, lay(out).pid, user);
    const doc = await x.store.doc(x.docId);
    return { texts: bodyTexts(doc), sections: doc.sections.map((s) => s.xml.replace(/MEMO\/\d+\/\d+\/\d+\/\d+\//g, 'MEMO/').replace(/(<hp:fieldBegin\b[^>]*?\bid=")\d+"/g, '$1#"').replace(/(\bbeginIDRef=")\d+"/g, '$1#"').replace(/(\bfieldid=")\d+"/g, '$1#"').replace(/\b\d{1,2}:\d{2}\b/g, 'hh:mm')), header: doc.header.xml.replace(/(\bdate=")[^"]*"/g, '$1D"') };
  };
  clearContentMemos();
  const a = await make(path.join(tmp, 'a'));
  const dry = await a.service.agentEdit(a.docId, { rid: a.rid, dryRun: true, ops: [op(a.aid)] }, user, AGENT);
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry.failed || dry.apply_failed));
  const afterDry = a.calls();
  const fa = await finalOf(a);
  if (!memoOff) assert.equal(a.calls(), 1, `fill 반영 수 — dry_run ${afterDry}, 저장·반영 뒤 ${a.calls()}(같은 fill 은 한 번)`);
  clearContentMemos();
  const b = await make(path.join(tmp, 'b'));
  const fb = await finalOf(b);
  assert.deepEqual(fb.texts, fa.texts);
  assert.deepEqual(fb.sections, fa.sections, '기억한 결과로 저장·반영한 문서 = 기억 없이 저장·반영한 문서');
  assert.equal(fb.header, fa.header);
  assert.ok(fa.texts.includes('□ 새 사업 배경'), JSON.stringify(fa.texts));
});

test('④ 칸·글상자 안 문단 범위(tighten·format 의 at) = 그 주소 목록 — 실험 9 의 꼴 오류', () => {
  for (const [at, want] of [
    ['s0/p1/n2..n5', ['s0/p1/n2', 's0/p1/n3', 's0/p1/n4', 's0/p1/n5']],
    ['s0/p1/n2..5', ['s0/p1/n2', 's0/p1/n3', 's0/p1/n4', 's0/p1/n5']],
    ['s0/p1/n2..s0/p1/n3', ['s0/p1/n2', 's0/p1/n3']],
    ['s0/p1/d0/n1..n2', ['s0/p1/d0/n1', 's0/p1/d0/n2']],
    [['s0/p3', 's0/p1/n0..n1'], ['s0/p3', 's0/p1/n0', 's0/p1/n1']],
  ]) {
    for (const op of [{ op: 'tighten', at, line_down: 5 }, { op: 'format', at, char: { bold: true } }]) {
      const r = parseOps([op]);
      assert.deepEqual(r.ok[0]?.op.at, want, `${op.op} ${JSON.stringify(at)} — ${r.errors[0]?.error}`);
    }
  }
  // 예전 꼴은 그대로(본문 범위·한 문단 주소), 거꾸로 된 범위는 꼴 오류(받은 값과 함께)
  assert.equal(parseOps([{ op: 'tighten', at: 's0/p3..p9', line_down: 5 }]).ok[0].op.at, 's0/p3..p9');
  assert.equal(parseOps([{ op: 'format', at: 's0/p1/n2', char: { bold: true } }]).ok[0].op.at, 's0/p1/n2');
  assert.match(parseOps([{ op: 'tighten', at: 's0/p1/n5..n2', line_down: 5 }]).errors[0].error, /s0\/p1\/n5\.\.n2/);
});

test('④ 칸 안 범위로 tighten = 그 칸 문단 목록으로 tighten(같은 제안)', { timeout: 60000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-memo-n-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'n.hwpx', bytes: makeAgency('A').bytes, by: user.name }).id;   // p13 표(4×3) — 칸 문단 s0/p13/n0..
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '표 줄 간격을 줄여 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  const dry = (at) => service.agentEdit(docId, { rid: r.rid, dryRun: true, ops: [{ op: 'tighten', at, line_down: 10 }] }, user, AGENT);
  const ranged = await dry('s0/p13/n1..n5');
  const listed = await dry(['s0/p13/n1', 's0/p13/n2', 's0/p13/n3', 's0/p13/n4', 's0/p13/n5']);
  assert.ok(!ranged.failed?.length, JSON.stringify(ranged.failed));
  const strip = (x) => JSON.stringify(x, (k, v) => (k === 'dry_run_id' ? undefined : v)).replace(/dr[0-9a-f]{6,}/g, 'DR');
  assert.equal(strip(ranged), strip(listed));
});

// [hwpx-cowork] 2026-12-22 — 기억이 결과 사본을 통째로(읽은 구조까지) 들어 긴 예시 28번 넣기 한 번에 2GB 가 남던 것: 원본과 달라진 부분의 글만 든다
test('⑤ 기억은 달라진 부분의 글만 든다 — 긴 예시에서도 작고, 다시 쓴 결과는 새로 반영한 것과 같다(그림문자 반쪽 경계 · 머리 글 바뀜 포함)', { skip: memoOff && '기억 끔(HWPX_CONTENT_MEMO=0)' }, (t) => {
  clearContentMemos();
  const { service, calls } = engineService(t);
  // 뒤에 긴 글을 붙인 예시(읽는 글이 100만 자 넘게)와 그림문자가 든 문단
  const source = load(makeAgency('A').bytes); const s0 = source.sections[0]; const last = s0.bodyParas.at(-1); const filler = s0.xml.slice(s0.bodyParas[4].start, s0.bodyParas[4].end);
  s0.load(s0.xml.slice(0, last.end) + filler.repeat(Math.ceil(1.1e6 / filler.length)) + s0.xml.slice(last.end));
  assert.ok(s0.xml.includes('추진 배경')); s0.load(s0.xml.replace('추진 배경', '추진 😀 배경')); assert.equal(source.text('s0/p2', 'final'), '□ 추진 😀 배경');
  const total = source.header.xml.length + source.sections.reduce((n, x) => n + x.xml.length, 0); assert.ok(total > 1e6);
  const before = [source.header.xml, ...source.sections.map((x) => x.xml)];
  const fill = [{ op: 'replace', at: 's0/p2', find: '😀', with: '😁' }, { op: 'format', at: 's0/p4', char: { bold: true, color: '#123456' } }, { op: 'table_edit', table: 's0/p13#t0', ops: [{ op: 'insert_rows', row: 3, values: [['비용', '100', '80']] }] }];
  const run = () => {
    const doc = load(blankBytes());
    const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p2', to: 's0/p13', fill }], { agencySkill: true, documentOf: () => source, fillOps: fillOpsOf(service), fillFirst: false });
    return { doc, bytes: Buffer.from(docBytesSync(doc)), report: r.reports[0] };
  };
  const a = run(); const kept = contentMemoStats().fillStage;
  assert.equal(calls(), 1); assert.equal(kept.entries, 1); assert.ok(kept.chars > 0 && kept.chars < total - 1e6, `손대지 않은 긴 글(110만 자)은 들지 않는다 — 기억한 글 ${kept.chars}자, 예시 ${total}자`);
  const b = run(); assert.equal(calls(), 1); assert.ok(contentMemoStats().fillStage.hits > kept.hits);
  assert.equal(sha(b.bytes), sha(a.bytes)); assert.ok(bodyTexts(b.doc).includes('□ 추진 😁 배경'), JSON.stringify(bodyTexts(b.doc).slice(0, 3)));
  assert.deepEqual([source.header.xml, ...source.sections.map((x) => x.xml)], before, '공유 원본은 고치지 않는다');
  clearContentMemos(); const c = run(); assert.equal(calls(), 2); assert.equal(sha(c.bytes), sha(a.bytes), '기억을 비우고 새로 반영한 것과 같다');
});

test('⑤ 묶음 자료까지 바꾼 결과는 예전처럼 사본째 들고(셈은 문서 전체) 같은 결과를 준다', { skip: memoOff && '기억 끔(HWPX_CONTENT_MEMO=0)' }, () => {
  clearContentMemos();
  const source = load(makeAgency('A').bytes); const total = source.header.xml.length + source.sections.reduce((n, x) => n + x.xml.length, 0); let calls = 0;
  const fillOps = Object.assign((src) => { calls++; src.container.files.set('BinData/added.bin', new Uint8Array([1, 2, 3])); src.container.order.push('BinData/added.bin'); src.sections[0].load(src.sections[0].xml.replace('추진 배경', '바꾼 제목')); return { memos: new Set(), labels: ['replace'], notes: [] }; }, { memoKey: 'fake' });
  const run = () => { const doc = load(blankBytes()); editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p2', to: 's0/p4', fill: [{ op: 'replace', at: 's0/p2', whole: true, with: '□ 바꾼 제목' }] }], { agencySkill: true, documentOf: () => source, fillOps, fillFirst: false }); return { doc, bytes: Buffer.from(docBytesSync(doc)) }; };
  const a = run(); assert.equal(calls, 1); assert.ok(contentMemoStats().fillStage.chars >= total / 2, String(contentMemoStats().fillStage.chars));
  const b = run(); assert.equal(calls, 1); assert.equal(sha(b.bytes), sha(a.bytes)); assert.ok(bodyTexts(b.doc).includes('□ 바꾼 제목')); assert.equal(source.container.files.has('BinData/added.bin'), false);
});

// [hwpx-cowork] 2026-12-22 — 긴 시행지침을 쓴 운영 서버가 한가할 때도 읽은 문서 사본 2GB 를 붙잡아 메모리 정리 때 4~8초씩 멈췄다
test('fill 단계 기억은 쓰지 않으면 스스로 비운다', async () => {
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const memo = new BoundedMemo('test-idle', { entries: 8, chars: 100, idleMs: 200 });
  memo.set('a', { v: 1 }, 40); memo.set('b', { v: 2 }, 40);
  await wait(120); assert.equal(memo.get('a').v, 1, '쓰는 동안은 그대로'); await wait(120); assert.equal(memo.get('b').v, 2, '하나를 쓰면 모두의 시각이 밀린다');
  await wait(420); assert.equal(memo.get('a'), undefined); assert.deepEqual([memo.stats().entries, memo.stats().chars, memo.stats().idle], [0, 0, 2]);
  memo.set('c', { v: 3 }, 40); assert.equal(memo.get('c').v, 3, '비운 뒤에도 다시 쓴다'); await wait(420); assert.equal(memo.stats().entries, 0, '다시 비운다');
  const always = new BoundedMemo('test-always', { entries: 8, chars: 100 }); always.set('a', 1, 40); await wait(250); assert.equal(always.get('a'), 1, 'idleMs 가 없으면 예전 그대로');
  const { limits } = contentMemoStats().fillStage; assert.ok(limits.idleMs > 0); assert.ok(limits.chars <= 48 * 1024 * 1024, `사본째 드는 결과(묶음 자료를 바꾼 fill)가 몇 GB 를 붙잡지 않게 — ${limits.chars}`);
});
