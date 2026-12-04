// v3 표 칸 안 편집 = 본문 편집(2026-12-02 사용자 지시 — docs/MCP_REDESIGN_2026-11-16.md §29): 칸 문단 뒤 그림(첨부·svg)·(숨긴) 차트·서식 글·단위 줄·주석,
// 개체가 든 칸 문단 지우기, 칸 안 문단 옮기기, 칸 문단의 개체 지우기. 모두 표 고치기 제안(cell_paragraphs — 변경 추적 없음)이고 되돌리면 그림 파일·차트 부분도 거둔다.
// 2026-12-03 MCP 는 v3 하나 — 예전 연결(v2)의 거절(개체 든 칸 문단·칸 안 옮기기·칸 문단 개체)과 v2 꼴 목록을 견주던 반쪽은 지웠다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';
import { parseOps, prepareOps, OPS_BRIEF_V3, opsBrief, opsGuide } from '../server/mcp2/ops.js';
import { nestedTableDoc, NESTED } from './helpers/nested-table-doc.mjs';

const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const { T0, T1 } = NESTED;

async function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-v3-cellobj-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'nested.hwpx', bytes: Buffer.from(docBytesSync(await nestedTableDoc())), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '칸 안 편집', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  return { store, service, docId, rid };
}

/** 시험용 PNG(회색 w×h) */
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'ascii'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((w + 1) * h, 0x80); for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const cellAt = (d, key, r, c) => d.tables().find((x) => x.key === key).cells.find((x) => x.row === r && x.col === c);
const paraXml = (d, ref) => { const r = d.resolve(ref); return r.sec.xml.slice(r.p.start, r.p.end); };
const bins = (d) => d.container.order.filter((n) => /^BinData\//i.test(n));
const chartParts = (d) => d.container.order.filter((n) => /chart/i.test(n) && !/^Contents\/section/i.test(n));
const pending = async (service, docId) => (await service.listProposals(docId)).filter((p) => p.status === 'pending');
const applyAll = async (service, docId) => { for (const p of await pending(service, docId)) await service.applyProposal(docId, p.pid, user); };
/** 칸 안쪽 폭(HWPUNIT) — 칸 폭 − 왼·오른 안 여백(표 inMargin 기본) */
const innerWidth = (d, key, r, c) => {
  const t = d.tables().find((x) => x.key === key); const rr = d.resolve(t.ref); const x = rr.sec.xml.slice(rr.p.start, rr.p.end);
  const cell = cellAt(d, key, r, c);
  const tcs = [...x.matchAll(/<hp:tc\b[\s\S]*?<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"[^>]*\/>[\s\S]*?<hp:cellSz width="(\d+)"/g)];
  const w = Number(tcs.find((m) => Number(m[1]) === cell.col && Number(m[2]) === cell.row)?.[3] || 0);
  const inM = /<hp:inMargin left="(\d+)" right="(\d+)"/.exec(x);
  return w - (inM ? Number(inM[1]) + Number(inM[2]) : 1020);
};

test('v3 칸 안 그림(첨부): 빈 칸 문단 자리에 글자처럼 취급 그림 + 캡션, 칸 안쪽 폭 안 · 되돌리면 칸·그림 파일이 원래대로', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  const att = await service.addAttachment(docId, { name: '사진.png', bytes: png(1200, 600) }, user);
  let doc = await store.doc(docId);
  const anchor = cellAt(doc, T0, 3, 1).refs[0];
  const bins0 = bins(doc).length;
  const saved = await service.agentEdit(docId, { rid, ops: [{ op: 'figure', after: anchor, attachment_id: att.aid, caption: '현장 사진' }] }, user, 'codex');
  assert.ok(!saved.failed, JSON.stringify(saved.failed));
  assert.match(JSON.stringify(saved.notes || []), /칸\(3, 1\) 안에 넣는다/);
  const te = (await pending(service, docId)).find((p) => p.type === 'table_edit');
  assert.ok(te, '표 고치기 제안');
  assert.match(te.tableEdit.labels.join(' '), /그림 현장 사진/);
  await service.applyProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  const cell = cellAt(doc, T0, 3, 1);
  assert.equal(cell.refs.length, 1, '빈 문단 자리에');
  const x = paraXml(doc, cell.refs[0]);
  assert.match(x, /<hp:pic\b/);
  assert.match(x, /<hp:pos treatAsChar="1"/);
  assert.match(x, /<hp:caption\b[\s\S]*현장 사진/);
  const w = Number(/<hp:pic\b[\s\S]*?<hp:sz width="(\d+)"/.exec(x)[1]);
  assert.ok(w <= innerWidth(doc, T0, 3, 1), `그림 폭 ${w} ≤ 칸 안쪽 폭 ${innerWidth(doc, T0, 3, 1)}`);
  assert.equal(bins(doc).length, bins0 + 1);
  await service.undoProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  assert.doesNotMatch(paraXml(doc, cellAt(doc, T0, 3, 1).refs[0]), /<hp:pic\b/);
  assert.equal(bins(doc).length, bins0, '되돌리면 그림 파일도 거둔다');
});

test('v3 칸 안 그림(svg): 저장할 때 PNG·svg 첨부를 올리고 칸 폭에 맞춘다 · dry_run 은 첨부를 만들지 않는다 · 칸보다 넓은 width_mm 도 막지 않는다(2026-12-04 사용자 지시)', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  let doc = await store.doc(docId);
  const anchor = cellAt(doc, T0, 3, 1).refs[0];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 800"><rect width="1600" height="800" fill="#fff"/><rect x="100" y="100" width="600" height="500" fill="#23547B"/><text x="800" y="400" font-size="60">값</text></svg>';
  const before = (await service.listAttachments?.(docId))?.length ?? service._metaView(docId).attachments.length;
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'figure', after: anchor, svg, caption: '그래프' }] }, user, 'codex');
  assert.ok(!dry.failed, JSON.stringify(dry.failed));
  assert.equal(service._metaView(docId).attachments.length, before, 'dry_run 은 첨부를 만들지 않는다');
  const wide = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'figure', after: anchor, svg, width_mm: 250 }] }, user, 'codex');
  assert.ok(!wide.failed?.length, '칸보다 넓은 width_mm 도 받는다 ' + JSON.stringify(wide));
  assert.equal(service._metaView(docId).attachments.length, before, 'dry_run 은 첨부를 만들지 않는다');
  const saved = await service.agentEdit(docId, { rid, ops: [{ op: 'figure', after: anchor, svg, caption: '그래프' }] }, user, 'codex');
  assert.ok(!saved.failed, JSON.stringify(saved.failed));
  const atts = service._metaView(docId).attachments;
  assert.equal(atts.length, before + 2, 'PNG + svg 원문');
  assert.ok(atts.some((a) => /\.svg$/.test(a.name)));
  const te = (await pending(service, docId)).find((p) => p.type === 'table_edit');
  const fig = te.tableEdit.ops[0].paragraphs.find((e) => e.figure).figure;
  assert.equal(fig.svg, undefined, '제안에 svg 글을 싣지 않는다');
  assert.equal(fig.fit, true);
  await service.applyProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  const x = paraXml(doc, cellAt(doc, T0, 3, 1).refs[0]);
  const w = Number(/<hp:pic\b[\s\S]*?<hp:sz width="(\d+)"/.exec(x)[1]);
  assert.ok(w <= innerWidth(doc, T0, 3, 1), `svg 그림 폭 ${w} ≤ 칸 안쪽 폭`);
});

test('v3 칸 안 서식 글(runs·style)·단위 줄·주석이 있는 표: 본문과 같은 꼴로 · 쪽 나누기는 거절', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  let doc = await store.doc(docId);
  const anchor = cellAt(doc, T0, 3, 1).refs[0];
  const saved = await service.agentEdit(docId, { rid, ops: [
    { op: 'insert', after: anchor, paragraphs: [{ runs: [{ text: '굵은 글', char: { bold: true } }, { text: ' 보통 글' }] }] },
  ] }, user, 'codex');
  assert.ok(!saved.failed, JSON.stringify(saved.failed));
  await applyAll(service, docId);
  doc = await store.doc(docId);
  let cell = cellAt(doc, T0, 3, 1);
  assert.equal(cell.refs.length, 2);
  assert.equal(doc.text(cell.refs[1], 'final'), '굵은 글 보통 글');
  const runs = [...paraXml(doc, cell.refs[1]).matchAll(/<hp:run charPrIDRef="(\d+)"/g)].map((m) => m[1]);
  assert.ok(new Set(runs).size >= 2, `글자 모양이 둘 이상 ${runs}`);
  const boldId = runs[0];
  assert.match(doc.header.xml, new RegExp(`<hh:charPr id="${boldId}"[^>]*>[\\s\\S]*?<hh:bold/>[\\s\\S]*?</hh:charPr>`), '첫 조각은 굵게');
  // 칸 안 표 + 단위 줄 + 주석
  const t2 = await service.agentEdit(docId, { rid, ops: [{ op: 'table', after: cell.refs[1], rows: [['구분', '값'], ['가', '1']], unit: '명', notes: '주: 시험 자료' }] }, user, 'codex');
  assert.ok(!t2.failed, JSON.stringify(t2.failed));
  await applyAll(service, docId);
  doc = await store.doc(docId);
  cell = cellAt(doc, T0, 3, 1);
  const texts = cell.refs.map((r) => doc.text(r, 'final'));
  assert.ok(texts.includes('(단위: 명)'), texts.join(' | '));
  assert.ok(texts.some((s) => s.includes('주: 시험 자료')), texts.join(' | '));
  const unitAt = texts.indexOf('(단위: 명)');
  assert.match(paraXml(doc, cell.refs[unitAt + 1]), /<hp:tbl\b/, '단위 줄 바로 뒤가 표 문단');
  // 쪽 나누기는 칸 안에 줄 수 없다
  const pb = prepareOps(doc, parseOps([{ op: 'insert', after: cell.refs[0], paragraphs: [{ text: '새 쪽', format: { paragraph: { pageBreakBefore: true } } }] }]).ok);
  assert.match(pb.errors[0]?.error || '', /쪽 나누기/);
});

test('v3 개체가 든 칸 문단 지우기 · 칸 안 옮기기 · 칸 문단의 개체 지우기', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  let doc = await store.doc(docId);
  // (1) 안쪽 표 T1 을 든 칸 문단 지우기
  const t1 = doc.tables().find((x) => x.key === T1);
  const tables0 = doc.tables().length;
  const del = await service.agentEdit(docId, { rid, ops: [{ op: 'delete_paragraphs', at: t1.ref }] }, user, 'codex');
  assert.ok(!del.failed, JSON.stringify(del.failed));
  const te = (await pending(service, docId)).find((p) => p.type === 'table_edit');
  await service.applyProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  assert.ok(doc.tables().length < tables0, '안쪽 표(와 그 안의 표)가 사라졌다');
  assert.ok(!doc.tables().some((x) => x.key === T1));
  await service.undoProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  assert.equal(doc.tables().length, tables0, '되돌리면 안쪽 표가 돌아온다');
  // (2) 칸 안 옮기기: 칸을 세 문단으로 만든 뒤 마지막을 맨 앞으로
  await service.agentEdit(docId, { rid, ops: [{ op: 'replace', at: { table: T0, row: 3, col: 1 }, whole: true, with: '하나\n둘\n셋' }] }, user, 'codex');
  await applyAll(service, docId);
  doc = await store.doc(docId);
  let refs = cellAt(doc, T0, 3, 1).refs;
  assert.deepEqual(refs.map((r) => doc.text(r, 'final')), ['하나', '둘', '셋']);
  assert.deepEqual(parseOps([{ op: 'move_paragraphs', at: refs[2], before: refs[0] }]).errors, [], '꼴 검사가 칸 문단 자리를 받는다');
  const mv = await service.agentEdit(docId, { rid, ops: [{ op: 'move_paragraphs', at: refs[2], before: refs[0] }] }, user, 'codex');
  assert.ok(!mv.failed, JSON.stringify(mv.failed));
  await applyAll(service, docId);
  doc = await store.doc(docId);
  refs = cellAt(doc, T0, 3, 1).refs;
  assert.deepEqual(refs.map((r) => doc.text(r, 'final')), ['셋', '하나', '둘']);
  const other = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'move_paragraphs', at: refs[0], after: cellAt(doc, T0, 4, 1).refs[0] }] }, user, 'codex');
  assert.match(JSON.stringify(other), /같은 칸 안으로만/);
  // (3) 칸 문단의 개체 지우기(그림을 넣은 뒤 그 칸 문단 주소로)
  const att = await service.addAttachment(docId, { name: '작은.png', bytes: png(200, 100) }, user);
  await service.agentEdit(docId, { rid, ops: [{ op: 'figure', after: refs[2], attachment_id: att.aid }] }, user, 'codex');
  await applyAll(service, docId);
  doc = await store.doc(docId);
  refs = cellAt(doc, T0, 3, 1).refs;
  const picRef = refs.find((r) => /<hp:pic\b/.test(paraXml(doc, r)));
  assert.ok(picRef, refs.join(' '));
  assert.deepEqual(parseOps([{ op: 'delete_objects', at: [picRef] }]).errors, [], '꼴 검사가 칸 문단 목록을 받는다');
  const dob = await service.agentEdit(docId, { rid, ops: [{ op: 'delete_objects', at: picRef, kinds: ['figure'] }] }, user, 'codex');
  assert.ok(!dob.failed, JSON.stringify(dob.failed));
  await applyAll(service, docId);
  doc = await store.doc(docId);
  assert.ok(!cellAt(doc, T0, 3, 1).refs.some((r) => /<hp:pic\b/.test(paraXml(doc, r))), '그림이 지워졌다');
});

test('v3 칸 안 한/글 차트(숨긴 op): 칸 폭 안 차트 개체 · 되돌리면 차트 부분도 거둔다', { timeout: 120000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  let doc = await store.doc(docId);
  const anchor = cellAt(doc, T0, 3, 1).refs[0];
  const parts0 = chartParts(doc).length;
  const saved = await service.agentEdit(docId, { rid, ops: [{ op: 'chart', after: anchor, chart: { type: 'bar', title: '응답', categories: ['가', '나'], series: [{ name: '값', values: [3, 5] }] }, caption: '응답 차트' }] }, user, 'codex');
  assert.ok(!saved.failed, JSON.stringify(saved.failed));
  const te = (await pending(service, docId)).find((p) => p.type === 'table_edit');
  await service.applyProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  const x = paraXml(doc, cellAt(doc, T0, 3, 1).refs[0]);
  assert.match(x, /<hp:chart\b/);
  assert.match(x, /응답 차트/);
  const w = Number(/<hp:chart\b[\s\S]*?<hp:sz width="(\d+)"/.exec(x)[1]);
  assert.ok(w <= innerWidth(doc, T0, 3, 1), `차트 폭 ${w} ≤ 칸 안쪽 폭`);
  assert.ok(chartParts(doc).length > parts0, '차트 부분이 들어왔다');
  await service.undoProposal(docId, te.pid, user);
  doc = await store.doc(docId);
  assert.equal(chartParts(doc).length, parts0, '되돌리면 차트 부분도 거둔다');
});

test('설명: op 목록은 칸 안 그림·서식·지우기·옮기기를 알리고 chart 는 드러내지 않는다', () => {
  assert.equal(opsBrief(), OPS_BRIEF_V3, 'edit 도구 설명의 op 목록 = v3 목록');
  assert.match(OPS_BRIEF_V3, /\{op:'figure'[^\n]*after 가 표 칸 문단이면 그 칸 안에/);
  assert.match(OPS_BRIEF_V3, /\{op:'insert'[^\n]*그 칸 안에 — 서식도 본문처럼/);
  assert.match(OPS_BRIEF_V3, /\{op:'delete_paragraphs'[^\n]*표·그림이 든 문단도/);
  assert.match(OPS_BRIEF_V3, /\{op:'move_paragraphs'[^\n]*표 칸 문단은 같은 칸 안/);
  assert.match(OPS_BRIEF_V3, /\{op:'delete_objects'[^\n]*칸 문단 's0\/p3\/n2'/);
  assert.doesNotMatch(OPS_BRIEF_V3, /\{op:'chart'/);
  const guide = opsGuide('ops');
  assert.match(guide, /칸 안 문단\('s0\/p3\/n9'·범위·목록\)은 같은 칸 안으로/);
  assert.doesNotMatch(guide, /\{op:'chart'/);
});
