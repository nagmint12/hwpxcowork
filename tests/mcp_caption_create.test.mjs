// v3 캡션 넣기(2026-11-28 — docs/MCP_REDESIGN_2026-11-16.md §26): 캡션 없는 표·그림에 새 캡션 '[표 N] 제목'·'[그림 N] 제목'(번호 자동).
//   표: table_edit {op:'table', caption, caption_position?, caption_align?, caption_width_mm?} — 칸 안 표도 그 표 열쇠로
//   그림: figure_edit {figure, caption, caption_position?, …} — 구조 묶음 제안
// 운영 문서 mwzc3v58ed713d #1: 캡션 없는 4단 중첩 표에 '위·오른쪽·아래·왼쪽' 캡션 + 빈칸 채우기 — 캡션 자리 op 가 '캡션이 없습니다'로 거절돼
// AI 가 표 전체를 HWPX 로 다시 만들어 끼워 넣고 원래 표를 지웠다(약 90초, 캡션 번호는 글자). 캡션 문단이 생기면 표 안 중첩 주소('/n0' → '/n1')가
// 하나씩 밀리므로, 같은 요청의 다른 대기 제안(안쪽 표 고치기·칸 채우기)이 제 칸을 따라가는지도 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';
import { textLines } from '../server/mcp2/views.js';
import { pageTsvLines } from '../server/mcp2/tsv-view.js';
import { parseOps } from '../server/mcp2/ops.js';
import { captionIn } from '../engine/caption-place.js';
import { captionNestedDoc } from './helpers/caption-nested-doc.mjs';

const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const SIDES = ['TOP', 'RIGHT', 'BOTTOM', 'LEFT'];
const TITLES = ['바깥 표', '둘째 표', '셋째 표', '안쪽 표'];
// 칸 채우기: A·B·C 의 r0c0(머리 칸 — 글을 비워 둔다), D 의 네 칸
const FILLS = [[0, 0, 0, '가'], [1, 0, 0, 'A'], [2, 0, 0, 'あ'], [3, 0, 0, '가'], [3, 0, 1, 'A'], [3, 1, 0, 'あ'], [3, 1, 1, 'Ā']];

/** 캡션 없는 4단 중첩 표(A ⊃ B ⊃ C ⊃ D) — 시험 받침 표에서 캡션을 떼고 칸 글을 비운다. A 는 번호 종류 '없음'(캡션을 넣으면 표로 바뀌어야 한다) */
async function bareNestedDoc() {
  const doc = await captionNestedDoc();
  const s = doc.sections[0];
  let x = s.xml.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/g, '');
  for (const w of ['계획', '일정', '장소', '항목', '금액', '다과', '120,000원']) x = x.replace(`<hp:t>${w}</hp:t>`, '<hp:t></hp:t>');
  x = x.replace(/(<hp:tbl\b[^>]*?\snumberingType=")TABLE"/, '$1NONE"');
  s.load(x);
  return doc;
}

async function setup(t, doc, verify = { pages: false }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-capnew-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'capnew.hwpx', bytes: Buffer.from(docBytesSync(doc)), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '캡션 넣기', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  return { store, service, docId, rid };
}
const pending = async (service, docId) => (await service.listProposals(docId)).filter((p) => p.status === 'pending');
const keysOf = (doc) => doc.tables().map((t) => t.key);   // 문서 차례 = A, B, C, D
const cellText = (doc, key, row, col) => doc.tables().find((t) => t.key === key).cells.find((c) => c.row === row && c.col === col).text;
const placeOf = (c) => (c.align ? `${c.side}/${c.align}` : c.side);
function head(doc, key) {
  const { sec, t } = doc._tableTarget(key);
  const xml = sec.xml.slice(t.start, t.end); const h = xml.slice(0, xml.indexOf('<hp:tr'));
  return { open: /^<hp:tbl\b[^>]*>/.exec(xml)[0], width: Number(/<hp:sz width="(\d+)"/.exec(h)[1]), cap: captionIn(h), room: doc._tableRoom(sec, t), h };
}
/** 이번 요청의 ops: 표마다 캡션 넣기(위·오른쪽·아래·왼쪽) + 빈칸 채우기 — 표 열쇠·칸 주소는 지금(캡션을 넣기 전) 것 */
function requestOps(keys) {
  return [
    ...keys.map((table, i) => ({ op: 'table_edit', table, ops: [{ op: 'table', caption: TITLES[i], caption_position: SIDES[i] }], reason: '캡션 넣기' })),
    ...FILLS.map(([ti, row, col, w]) => ({ op: 'replace', at: { table: keys[ti], row, col }, find: '', with: w, reason: '빈칸 채우기' })),
  ];
}

test('읽기·엔진: 캡션 없는 4단 중첩 표 — 캡션 줄이 없고, 캡션 넣기는 그 표 자신에만(번호 자동·번호 종류 표·옆 캡션은 표 폭을 줄여 맞춤)', async () => {
  const doc = await bareNestedDoc();
  assert.equal(doc.tables().filter((t) => t.caption).length, 0);
  assert.doesNotMatch(pageTsvLines(textLines(doc, { surface: 'v3' }).lines).text, /캡션\(위치/);
  // 바깥 표부터 하나씩(반영할 때처럼 — 앞 표의 캡션 문단이 뒤 표 열쇠를 민다)
  for (let i = 0; i < 4; i++) {
    const key = keysOf(doc)[i];
    const r = doc.editTable(key, [{ op: 'table', caption: `${TITLES[i]}`, caption_position: SIDES[i] }]);
    assert.match(r.labels[0], new RegExp(`^캡션 넣기\\(${['위', '오른쪽 위', '아래', '왼쪽 위'][i]}\\) 「${TITLES[i]}」$`));
    assert.deepEqual(r.cellMoves, [{ parent: key.replace(/#t0$/, ''), first: 0, map: [], count: 1 }], '캡션 문단이 표를 품은 문단의 첫 중첩 번호를 차지한다');
  }
  const tables = doc.tables({ captionPlace: true });
  assert.deepEqual(tables.map((t) => t.caption && placeOf(t.caption)), ['TOP', 'RIGHT/TOP', 'BOTTOM', 'LEFT/TOP']);
  assert.deepEqual(tables.map((t) => t.caption.text), TITLES.map((x) => `[표 ] ${x}`), '표준서식 캡션 꼴 [표 N] 제목 — 번호는 자동 번호(글로 읽으면 비어 보인다)');
  const xml = doc.sections[0].xml;
  assert.deepEqual([...xml.matchAll(/<hp:autoNum num="(\d+)" numType="TABLE"/g)].map((m) => m[1]), ['1', '2', '3', '4'], '바깥 표부터 표 번호 1~4');
  assert.deepEqual([...xml.matchAll(/<hp:tbl\b[^>]*\snumberingType="(\w+)"/g)].map((m) => m[1]), ['TABLE', 'TABLE', 'TABLE', 'TABLE'], 'A 의 번호 종류 없음 → 표');
  assert.doesNotMatch(xml, /<hp:insertBegin/, '표 고치기는 변경 추적 없이(칸 안 새 표 캡션과 같다)');
  for (const t of tables) {
    const x = head(doc, t.key);
    assert.match(x.h, /<hp:outMargin\b[^>]*\/><hp:caption\b[\s\S]*<\/hp:caption><hp:inMargin\b/, `${t.key} 캡션은 바깥 여백 뒤·안 여백 앞(한/글 차례)`);
    const side = t.caption.side === 'LEFT' || t.caption.side === 'RIGHT';
    assert.equal(/\slastWidth="(\d+)"/.exec(x.cap.tag)[1], String(side ? x.cap.placement.width : x.width), `${t.key} lastWidth`);
    if (side) assert.ok(x.width + x.cap.placement.gap + x.cap.placement.width <= x.room, `${t.key} 표 ${x.width} + 옆 캡션이 자리 ${x.room} 안`);
  }
});

test('이번 요청 꼴: 캡션 넣기 4개 + 빈칸 채우기 7개를 한 호출로 — 미리 보기 통과, 반영하면 캡션이 제 표에·글이 제 칸에(뒤 표 열쇠·칸 주소가 캡션 문단만큼 옮겨 간다)', { timeout: 60000 }, async (t) => {
  // 쪽 수 어림을 켠다(운영과 같게 — 미리 보기가 이 요청의 대기 제안을 사본에 반영해 본다: apply_check)
  const { store, service, docId, rid } = await setup(t, await bareNestedDoc(), {});
  const keys = keysOf(await store.doc(docId));
  const ops = requestOps(keys);
  const dry = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  assert.ok(!dry.apply_failed?.length, JSON.stringify(dry.apply_failed));
  assert.match(String(dry.apply_check), /^통과/, String(dry.apply_check));
  const saved = await service.agentEdit(docId, { surface: 'v3', rid, ops }, user, 'codex');
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed));
  const props = await pending(service, docId);
  assert.equal(props.filter((p) => p.type === 'table_edit').length, 4, '표마다 캡션 넣기 제안 하나');
  assert.equal(props.length, 4 + FILLS.length);
  assert.deepEqual(props.filter((p) => p.type === 'table_edit').map((p) => p.tableEdit.labels[0]), TITLES.map((x, i) => `캡션 넣기(${['위', '오른쪽 위', '아래', '왼쪽 위'][i]}) 「${x}」`));
  for (const p of props) await service.applyProposal(docId, p.pid, user);
  const doc = await store.doc(docId);
  const now = keysOf(doc);
  assert.deepEqual(now, ['s0/p1#t0', 's0/p1/n2#t0', 's0/p1/n2/n2#t0', 's0/p1/n2/n2/n2#t0'], '캡션 문단이 든 뒤의 열쇠');
  const tables = doc.tables({ captionPlace: true });
  assert.deepEqual(tables.map((x) => placeOf(x.caption)), ['TOP', 'RIGHT/TOP', 'BOTTOM', 'LEFT/TOP']);
  assert.deepEqual(tables.map((x) => x.caption.text), TITLES.map((x) => `[표 ] ${x}`));
  for (const [ti, row, col, w] of FILLS) assert.equal(cellText(doc, now[ti], row, col), w, `표 ${'ABCD'[ti]} (${row}, ${col})`);
  // 읽기(v3 TSV)에 캡션 자리가 보인다
  const text = pageTsvLines(textLines(doc, { surface: 'v3' }).lines).text;
  for (const [i, ko] of ['위', '오른쪽 위', '아래', '왼쪽 위'].entries()) assert.ok(text.includes(`▦ ${now[i]} 표 ${i === 3 ? '2×2' : '2×1'} · 캡션(위치: ${ko}) [`), `${now[i]} ${ko}\n${text}`);
  // 원래 표를 지우고 다시 만들지 않았다 — 표 id 그대로
  const ids = (d) => [...d.sections[0].xml.matchAll(/<hp:tbl\b[^>]*?\sid="(\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids(doc), ids(await bareNestedDoc()));
});

test('반영 차례를 거꾸로(칸 채우기 → 안쪽 표 → 바깥 표)해도 제 자리에 · 되돌리기는 캡션째 없애고 주소를 당긴다', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t, await bareNestedDoc());
  const keys = keysOf(await store.doc(docId));
  await service.agentEdit(docId, { surface: 'v3', rid, ops: requestOps(keys) }, user, 'codex');
  const props = await pending(service, docId);
  for (const p of [...props].reverse()) await service.applyProposal(docId, p.pid, user);
  let doc = await store.doc(docId);
  let now = keysOf(doc);
  assert.deepEqual(doc.tables({ captionPlace: true }).map((x) => placeOf(x.caption)), ['TOP', 'RIGHT/TOP', 'BOTTOM', 'LEFT/TOP']);
  for (const [ti, row, col, w] of FILLS) assert.equal(cellText(doc, now[ti], row, col), w, `표 ${'ABCD'[ti]} (${row}, ${col})`);
  // 바깥 표(A)의 캡션 넣기 되돌리기: A 캡션만 없어지고(번호 종류도 예전 '없음'), 안쪽 표 열쇠가 하나 당겨진다
  const a = props.find((p) => p.type === 'table_edit' && p.tableEdit.labels[0].includes(TITLES[0]));
  await service.undoProposal(docId, a.pid, user);
  doc = await store.doc(docId); now = keysOf(doc);
  assert.deepEqual(now, ['s0/p1#t0', 's0/p1/n1#t0', 's0/p1/n1/n2#t0', 's0/p1/n1/n2/n2#t0']);
  assert.deepEqual(doc.tables({ captionPlace: true }).map((x) => (x.caption ? placeOf(x.caption) : null)), [null, 'RIGHT/TOP', 'BOTTOM', 'LEFT/TOP']);
  assert.match(head(doc, now[0]).open, /numberingType="NONE"/);
  for (const [ti, row, col, w] of FILLS) assert.equal(cellText(doc, now[ti], row, col), w, `되돌린 뒤 표 ${'ABCD'[ti]} (${row}, ${col})`);
  // 옮겨 간 주소로 다른 제안도 되돌린다 — 안쪽 표 D 의 칸 하나 채우기
  const d11 = props.find((p) => p.type === 'replace' && p.replace === 'Ā');
  await service.undoProposal(docId, d11.pid, user);
  doc = await store.doc(docId);
  assert.equal(cellText(doc, keysOf(doc)[3], 1, 1), '');
  assert.equal(cellText(doc, keysOf(doc)[3], 1, 0), 'あ');
});

test('오류와 꼴: 캡션 있는 표에 caption · 캡션 없는 표에 자리만 · 번호만 든 글 · v2 는 caption 을 모르는 키로', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t, await bareNestedDoc());
  const [A, B] = keysOf(await store.doc(docId));
  const only = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'table_edit', table: A, ops: [{ op: 'table', caption_position: 'RIGHT' }] }] }, user, 'codex');
  assert.match(JSON.stringify(only.failed), /이 표에는 캡션이 없습니다 — 캡션을 새로 넣으려면 같은 \{op:'table'\} 에 caption:'제목'\(번호는 자동\)을 함께 줍니다/);
  const num = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'table_edit', table: A, ops: [{ op: 'table', caption: '표 3.' }] }] }, user, 'codex');
  assert.match(JSON.stringify(num.failed), /캡션 글\(caption\)이 비었습니다/);
  // 사람이 적은 번호는 떼고 제목만(새 표 캡션과 같다)
  const strip = await service.agentEdit(docId, { surface: 'v3', rid, ops: [{ op: 'table_edit', table: B, ops: [{ op: 'table', caption: '표 7. 일정표' }] }] }, user, 'codex');
  assert.ok(!strip.failed?.length, JSON.stringify(strip.failed));
  for (const p of await pending(service, docId)) await service.applyProposal(docId, p.pid, user);
  const doc = await store.doc(docId);
  const b = doc.tables({ captionPlace: true })[1];
  assert.equal(b.caption.text, '[표 ] 일정표');
  assert.equal(b.caption.side, 'TOP', '자리를 주지 않으면 표준서식 위');
  const again = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'table_edit', table: b.key, ops: [{ op: 'table', caption: '또 넣기' }] }] }, user, 'codex');
  assert.match(JSON.stringify(again.failed), /이미 캡션이 있습니다 — 캡션 글은 그 캡션 문단 주소/);
  // 있는 캡션 꼴을 따른다: 문서에 캡션 표가 생긴 뒤 넣은 캡션도 같은 꼴(앞 글·뒤 글·문단 모양)
  const op = { op: 'table_edit', table: A, ops: [{ op: 'table', caption: '제목' }] };
  assert.match(parseOps([op], { surface: 'v2' }).errors[0].error, /Unrecognized key: "caption"/);
  assert.equal(parseOps([op], { surface: 'v3' }).errors.length, 0);
});

test('figure_edit 캡션 넣기: 본문 그림(자리 생략 = 아래)·칸 안 그림(오른쪽 가운데 — 그림을 줄여 맞춤) — 제안 하나·번호 자동·되돌리기 · 오류', { timeout: 60000 }, async (t) => {
  const { makePng } = await import('./helpers/image.mjs');
  const { captionFigureDoc } = await import('./helpers/caption-nested-doc.mjs');
  const built = await captionFigureDoc(makePng(400, 200));
  // 그림 캡션만 뗀다(표 캡션은 둔다), 그림 번호 종류는 '없음'으로
  const s = built.doc.sections[0];
  s.load(s.xml.replace(/<hp:pic\b[\s\S]*?<\/hp:pic>/g, (pic) => pic.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/, '').replace(/(<hp:pic\b[^>]*?\snumberingType=")PICTURE"/, '$1NONE"')));
  assert.deepEqual(built.doc.figures().map((f) => f.caption), [null, null]);
  const widths = built.doc.figures().map((f) => f.width);
  const { store, service, docId, rid } = await setup(t, built.doc);
  const only = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'figure_edit', figure: 's0/p1#1', caption_position: 'TOP' }] }, user, 'codex');
  assert.match(JSON.stringify(only.failed), /이 그림에는 캡션이 없습니다\(s0\/p1#1\) — 캡션을 새로 넣으려면 caption:'제목'\(번호는 자동\)을 함께 줍니다/);
  const out = await service.agentEdit(docId, { surface: 'v3', rid, ops: [
    { op: 'figure_edit', figure: 's0/p1#1', caption: '본문 그림 제목' },
    { op: 'figure_edit', figure: 's0/p2/n2#1', caption: '그림 3. 칸 안 그림 제목', caption_position: 'RIGHT', caption_align: 'CENTER' },
  ] }, user, 'codex');
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const props = await pending(service, docId);
  assert.equal(props.length, 1, '그림 고치기 둘은 제안 하나');
  assert.match(props[0].pageLayout.labels.join(' | '), /그림 캡션 넣기\(아래\) 「본문 그림 제목」\(s0\/p1#1\) \| 그림 캡션 넣기\(오른쪽 가운데\) 「그림 3\. 칸 안 그림 제목」 · 캡션이 들어가게 그림 폭/);
  await service.applyProposal(docId, props[0].pid, user);
  let doc = await store.doc(docId);
  const figs = doc.figures({ captionPlace: true });
  assert.deepEqual(figs.map((f) => placeOf(f.caption)), ['BOTTOM', 'RIGHT/CENTER']);
  assert.deepEqual(figs.map((f) => f.caption.text), ['[그림 ] 본문 그림 제목', '[그림 ] 칸 안 그림 제목'], "사람이 적은 번호('그림 3.')는 뗀다");
  const xml = doc.sections[0].xml;
  assert.deepEqual([...xml.matchAll(/<hp:autoNum num="(\d+)" numType="PICTURE"/g)].map((m) => m[1]), ['1', '2']);
  assert.deepEqual([...xml.matchAll(/<hp:pic\b[^>]*\snumberingType="(\w+)"/g)].map((m) => m[1]), ['PICTURE', 'PICTURE']);
  assert.match(xml, /<hp:outMargin\b[^>]*\/><hp:caption side="BOTTOM"[\s\S]*?<\/hp:caption><\/hp:pic>/, '캡션은 바깥 여백 뒤(한/글 차례)');
  assert.equal(figs[0].width, widths[0], '아래 캡션은 그림 크기 그대로');
  const inner = doc._tableTarget(doc.tables()[0].key).t.cells.find((c) => c.row === 1).width - 1020;
  assert.ok(figs[1].width < widths[1] && figs[1].width + 850 + 8503 <= inner, `칸 안 그림 ${widths[1]} → ${figs[1].width} (칸 안쪽 ${inner})`);
  const again = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'figure_edit', figure: 's0/p1#1', caption: '또 넣기' }] }, user, 'codex');
  assert.match(JSON.stringify(again.failed), /이 그림에는 이미 캡션이 있습니다\(s0\/p1#1\)/);
  // 되돌리기 — 캡션째 없어지고 그림 폭·번호 종류도 예전대로
  await service.undoProposal(docId, props[0].pid, user);
  doc = await store.doc(docId);
  assert.deepEqual(doc.figures().map((f) => [f.caption, f.width]), [[null, widths[0]], [null, widths[1]]]);
  assert.deepEqual([...doc.sections[0].xml.matchAll(/<hp:pic\b[^>]*\snumberingType="(\w+)"/g)].map((m) => m[1]), ['NONE', 'NONE']);
  assert.equal(parseOps([{ op: 'figure_edit', figure: 's0/p1#1', caption: '제목' }], { surface: 'v3' }).errors.length, 0);
});
