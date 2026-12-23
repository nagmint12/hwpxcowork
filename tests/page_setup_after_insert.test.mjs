// [hwpx-cowork] 2026-12-22 직접 적은 쪽 설정(쪽 번호·머리말·꼬리말·용지)이 같은 호출의 첫 예시 넣기에 지워지거나 막히지 않는다(server/mcp2/ops.js).
// 근거: 12-22 재시험 04 — styles + new_section 넣기 + page_number 를 한 호출에 내니 서버는 '반영됨'인데 문서에 쪽 번호가 없었다(구조 묶음이 맨 앞 styles 자리에서 먼저 반영되고,
// 빈 문서의 첫 넣기가 그 구역의 쪽 설정을 새로 세움). 머리말·꼬리말은 STALE 로 막혔다. 합성 문서만 쓴다. 모델을 부르지 않는다
import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js'; import { Store } from '../server/store.js'; import { HwpxDoc } from '../engine/doc.js'; import { containerFromBytesSync, docBytesSync } from '../engine/toc.js'; import { setAgencySkill } from '../server/agency-flag.js'; import { editPageLayout } from '../engine/page-layout.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); const BLANK = fs.readFileSync(path.join(root, 'server/templates/blank.hwpx')); const U = { name: '가', role: 'user', agentSession: 's1' }; setAgencySkill(true);
const load = (bytes) => new HwpxDoc(containerFromBytesSync(new Uint8Array(bytes))); const lines = (texts) => { const d = load(BLANK); texts.forEach((t, i) => d.insertParagraphAfter(0, i, t, { author: '준비' })); d.acceptAll(); return Buffer.from(docBytesSync(d)); };
const EXAMPLE = lines(['머리', '본문 하나', '본문 둘']);
/** 쪽 번호(오른쪽 위)·머리말을 스스로 가진 예시 */
const OWN = (() => { const d = load(EXAMPLE); editPageLayout(d, [{ op: 'page_number', section: 0, position: 'TOP_RIGHT', format: 'DIGIT' }, { op: 'header', section: 0, text: '예시머리말' }]); return Buffer.from(docBytesSync(d)); })();
const PN = { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-', start: 0 }; const H = { op: 'header', section: 0, text: '시험머리말' }; const F = { op: 'footer', section: 0, text: '시험꼬리말' }; const M = { op: 'paper', section: 0, margins: { left: 40 } };
const styles = (a) => ({ op: 'styles', import: { attachment_id: a }, apply_now: true }); const put = (a, extra = {}) => ({ op: 'insert_document', after: 's0/p0', attachment_id: a, from: 's0/p0', to: 's0/p1', ...extra });

/** ops 를 한 호출로 내고 제안 번호 차례로 모두 반영 → { pn, h, f, left(mm), order } */
async function run(bytes, make, example = EXAMPLE) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-psetup-'));
  try {
    const store = new Store(path.join(tmp, 'store')); const s = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, ai: { enabled: false }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, formatCheck: { fonts: false }, experiments: { agencySkill: true }, verify: { layout: false, pages: { enabled: false } } } });
    const d = store.create({ fileName: 'a.hwpx', bytes, by: U.name }).id; const att = await s.addAttachment(d, { name: 'example.hwpx', bytes: example }, U); const aid = att.aid || att.id;
    const rid = (await s.createRequest(d, { kind: 'instruct', instruction: '써 줘', target: { scope: 'document' }, attachments: [aid], route: 'queue' }, U)).request.rid; await s.agentTake(U, 'codex', 's1', { docId: d, rid });
    const r = await s.agentEdit(d, { rid, session: 's1', ops: make(aid) }, U, 'codex'); assert.ok(!r.failed?.length, JSON.stringify(r.failed));
    const all = await s.listProposals(d); const kinds = (p) => (p.pageLayout?.ops || [{ op: p.type }]).map((o) => o.op).join('+'); const order = all.map(kinds).join(' > ');
    for (const p of all.filter((q) => q.status === 'pending')) await s.applyProposal(d, p.pid, U);
    const doc = await s._read(d, async () => load(docBytesSync((await s._load(d)).doc))); const xml = doc.sections.map((x) => x.xml); const x = xml.join('\n');
    return { r, pos: [...x.matchAll(/<hp:pageNum [^>]*pos="([A-Z_]+)"/g)].map((q) => q[1]), pn: (x.match(/<hp:pageNum [^>]*>/g) || []).length, pnIn: xml.findIndex((q) => /<hp:pageNum /.test(q)), h: /<hp:header[\s>][\s\S]*?시험머리말/.test(x), f: /<hp:footer[\s>][\s\S]*?시험꼬리말/.test(x), left: Math.round(Number(/<hp:margin [^>]*left="(\d+)"/.exec(x)[1]) / 283.465), order };
  } finally { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('빈 문서 + 스타일 + 새 구역 넣기: 쪽 번호·머리말·꼬리말은 앞에 적든 뒤에 적든 남는다, 용지는 넣기 뒤에 적은 것이 이긴다', async () => {
  for (const [name, set] of [['쪽 번호', [PN]], ['머리말', [H]], ['꼬리말', [F]], ['쪽 번호와 용지', [M, PN]], ['넷 다', [M, PN, H, F]]]) for (const late of [false, true]) {
    const r = await run(BLANK, (a) => (late ? [styles(a), put(a, { new_section: true }), ...set] : [styles(a), ...set, put(a, { new_section: true })])); const at = `${name} ${late ? '뒤' : '앞'} — ${r.order}`;
    assert.equal(r.pn, set.includes(PN) ? 1 : 0, at); assert.equal(r.h, set.includes(H), at); assert.equal(r.f, set.includes(F), at); assert.equal(r.left, set.includes(M) && late ? 40 : 30, at);
  }
});

test('빈 문서 + 스타일 + 보통 첫 넣기: 네 가지가 모두 남고 막히지 않는다(나눠 내면 뒤 묶음이 STALE 이 된다)', async () => {
  for (const set of [[PN], [M], [M, PN], [H, F], [M, PN, H, F]]) for (const late of [false, true]) {
    const r = await run(BLANK, (a) => (late ? [styles(a), put(a), ...set] : [styles(a), ...set, put(a)])); const at = `${set.map((o) => o.op)} ${late ? '뒤' : '앞'} — ${r.order}`;
    assert.deepEqual([r.pn, r.h, r.f, r.left], [set.includes(PN) ? 1 : 0, set.includes(H), set.includes(F), set.includes(M) ? 40 : 30], at);
  }
});

test('쓴 문서에 새 구역을 끼울 때는 차례를 바꾸지 않는다 — 쪽 번호는 읽은 구역에 남는다', async () => {
  const r = await run(lines(['하나', '둘', '셋']), (a) => [styles(a), PN, put(a, { after: 's0/p1', new_section: true })]);
  assert.match(r.order, /page_number.* > insert_document$/); assert.equal(r.pn, 1); assert.equal(r.pnIn, 0, '첫 구역');
});

test('앞 넣기가 구역을 늘리거나 예시의 쪽 번호·머리말을 들여와도 뒤로 뗀 쪽 설정이 따라간다(STALE 없음) — 독립 검증이 찾은 꼴', async () => {
  const T = { op: 'insert', after: 's0/p0', text: '첫 글' }; const NS = { new_section: true };
  for (const [name, make, want, example] of [
    ['글 먼저 · 새 구역', (a) => [styles(a), T, put(a, NS), PN], [1, false, 30]], ['글 먼저 · 앞에 적은 쪽 번호', (a) => [styles(a), PN, T, put(a, NS)], [1, false, 30]], ['스타일 없이', (a) => [T, put(a, NS), PN], [1, false, 30]],
    ['보통 + 새 구역 · 용지', (a) => [styles(a), put(a), put(a, NS), M], [0, false, 40]], ['새 구역 둘 · 네 가지', (a) => [styles(a), PN, H, F, put(a, NS), put(a, NS), M], [1, true, 40]],
    ['예시에 쪽 번호 · 용지 먼저', (a) => [styles(a), M, put(a)], [1, false, 40], OWN], ['예시에 쪽 번호 · 쪽 번호는 적은 것 하나만', (a) => [styles(a), PN, put(a)], [1, false, 30], OWN], ['page_setup 넣기', (a) => [styles(a), PN, H, put(a, { page_setup: true })], [1, true, 30], OWN], ['page_setup:false · 머리말', (a) => [styles(a), H, put(a, { page_setup: false })], [1, true, 30], OWN],
  ]) { const r = await run(BLANK, make, example); assert.deepEqual([r.pn, r.h, r.left], want, `${name} — ${r.order}`); if (example && /쪽 번호는|page_setup 넣기/.test(name)) assert.deepEqual(r.pos, ['BOTTOM_CENTER'], name); }
});

test('영수증: 앞 묶음(스타일)과 뒤로 뗀 쪽 설정이 모두 적힌다', async () => {
  const { r } = await run(BLANK, (a) => [{ op: 'styles', import: { attachment_id: a } }, put(a, { new_section: true }), PN, H]);
  assert.deepEqual(r.structure.ops ?? [r.structure.op], [0]); const late = r.saved.find((x) => x.op === 2); assert.ok(late?.pid, JSON.stringify(r.saved)); assert.match(JSON.stringify(late.ops), /2.*3/); assert.equal(new Set([r.structure.pid, ...r.saved.map((x) => x.pid)]).size, 3, '제안 셋이 모두');
});
