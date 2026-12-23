// [hwpx-cowork] 2026-12-21 실시간 표 칸 동시 편집 유실 회귀 시험(server/live.js — A→B·B→A 모두):
//   표 칸 문단 수가 바뀌면(칸 안 Enter·Backspace) 표째 object 덩어리로 반영되는데,
//   - B 먼저 → A: 표 교체(copyObjectsFrom/Tracked)가 그사이 B 가 고친 같은 칸·다른 칸 글을 덮어쓰던 결함
//   - A 먼저 → B: 중첩 길이가 달라져 crs._refMap 이 null 을 반환하며 B 의 칸 수정이 GONE 으로 사라지던 결함
//   두 방향 모두 표 격자(슬롯 sig 차례)가 같을 때 칸 단위 매핑 + 3-way 병합으로 보존되는지 확인한다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { escapeText } from '../engine/xmlscan.js';

const FX = fixture('tool_memo_tracked.hwpx');
const PREP = { author: '준비' };
const ED = { author: '편집기' };
const USERS = [
  { name: '관리자', role: 'admin' },
  { name: '홍길동', role: 'editor' },
  { name: '김검토', role: 'editor' },
];
const CELL = ['□ 회의 목적', '  ㅇ 1차 설문 자료 검토'];

let srv;
const tok = (n) => srv.userList.find((u) => u.name === n).token;
const X = (n) => srv.api(tok(n));

function setCellParas(d, refs, parts) {
  const first = d.resolve(refs[0]);
  const last = d.resolve(refs[refs.length - 1]);
  const { sec } = first;
  const xml = sec.xml.slice(first.p.start, first.p.end);
  const open = /^<hp:p\b[^>]*>/.exec(xml)[0];
  const charPr = /<hp:run\b[^>]*?charPrIDRef="([^"]*)"/.exec(xml)?.[1] ?? '0';
  const paras = parts
    .map((t) => `${open}<hp:run charPrIDRef="${charPr}">${t ? `<hp:t>${escapeText(t)}</hp:t>` : ''}</hp:run></hp:p>`)
    .join('');
  sec.load(sec.xml.slice(0, first.p.start) + paras + sec.xml.slice(last.p.end));
}

async function formDoc() {
  const d = await (await HwpxDoc.load(fs.readFileSync(FX))).flattened();
  d.insertTableAfter(0, 0, {
    rows: [
      ['회의일시', '2026. 10. 21.(수) 11:00'],
      ['참석', '김민준, 이서연'],
      ['내용', CELL[0]],
    ],
  }, PREP);
  d.acceptAll();
  setCellParas(d, ['s0/p1/n5'], CELL);
  d.acceptAll();
  return Buffer.from(await d.save());
}

class Client {
  constructor(name, id) {
    this.name = name;
    this.X = X(name);
    this.id = id;
    this.win = 100 + Math.floor(Math.random() * 800000);
    this.seq = this.win * 1000;
  }
  async open() {
    const r = await this.X.res(`/api/docs/${this.id}/file?kind=working`);
    this.doc = await HwpxDoc.load(r.data);
    this.base = Number(r.headers.get('x-doc-version'));
  }
  async edit(fn) {
    const w = await this.doc.clone();
    fn(w);
    this.doc = await w.flattened();
  }
  async push() {
    const b = Buffer.from(await (await this.doc.flattened()).save());
    const r = await this.X.res(`/api/docs/${this.id}/live?base=${this.base}&seq=${++this.seq}`, { method: 'PUT', body: b });
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
    return r.data;
  }
}

const cellAt = async (id, row, col) =>
  (await X('관리자')(`/api/docs/${id}/paragraphs?view=final`))
    .filter((p) => p.cell && p.cell.row === row && p.cell.col === col)
    .map((p) => p.text);

async function makeDoc(track = 'final') {
  const { id } = await uploadDoc(srv.base, tok('관리자'), await formDoc(), `cell-concurrent-${track}.hwpx`);
  await X('관리자')(`/api/docs/${id}/settings`, { method: 'PATCH', body: { editMode: 'realtime', track } });
  return id;
}

before(async () => { srv = await startServer({ ai: 'off', users: USERS }); });
after(async () => { await srv?.stop(); });

for (const track of ['final', 'tracked']) {
  for (const order of ['B->A', 'A->B']) {
    test(`같은 칸 다른 줄 동시 편집(${track}, ${order}) — A Enter + B 글 수정 둘 다 보존`, async () => {
      const id = await makeDoc(track);
      const a = new Client('홍길동', id);
      const b = new Client('김검토', id);
      await a.open();
      await b.open();
      await a.edit((d) => setCellParas(d, ['s0/p1/n6'], [CELL[1], '  ㅇ 에이 새 줄']));
      await b.edit((d) => d.mergeParagraphText('s0/p1/n5', `${CELL[0]}(비)`, ED));

      const r1 = await (order === 'B->A' ? b : a).push();
      const r2 = await (order === 'B->A' ? a : b).push();
      assert.equal(r1.skipped.length, 0);
      assert.equal(r2.skipped.length, 0);
      assert.equal(r2.conflicts.length, 0);
      assert.equal(r2.clean, false);

      assert.deepEqual(await cellAt(id, 2, 1), [`${CELL[0]}(비)`, CELL[1], '  ㅇ 에이 새 줄']);
      if (track === 'tracked') {
        const changes = await X('관리자')(`/api/docs/${id}/changes`);
        assert.ok(changes.some((c) => c.author === '김검토' && String(c.text || '').includes('(비)')), `김검토 변경 추적 유지: ${JSON.stringify(changes)}`);
      }
    });
  }
}

for (const order of ['B->A', 'A->B']) {
  test(`같은 표 다른 칸 동시 편집(${order}) — (2,1) Enter 와 (0,1) 수정 둘 다 보존`, async () => {
    const id = await makeDoc('final');
    const a = new Client('홍길동', id);
    const b = new Client('김검토', id);
    await a.open();
    await b.open();
    await a.edit((d) => setCellParas(d, ['s0/p1/n6'], [CELL[1], '  ㅇ 에이 새 줄']));
    await b.edit((d) => d.mergeParagraphText('s0/p1/n1', '2026. 10. 21.(수) 14:00(비)', ED));

    const r1 = await (order === 'B->A' ? b : a).push();
    const r2 = await (order === 'B->A' ? a : b).push();
    assert.equal(r1.skipped.length, 0);
    assert.equal(r2.skipped.length, 0);
    assert.equal(r2.conflicts.length, 0);

    assert.deepEqual(await cellAt(id, 2, 1), [CELL[0], CELL[1], '  ㅇ 에이 새 줄']);
    assert.deepEqual(await cellAt(id, 0, 1), ['2026. 10. 21.(수) 14:00(비)']);
  });
}

for (const order of ['B->A', 'A->B']) {
  test(`같은 칸 같은 줄 겹치지 않는 동시 수정 + Enter(${order}) — 3-way 병합`, async () => {
    const id = await makeDoc('final');
    const a = new Client('홍길동', id);
    const b = new Client('김검토', id);
    await a.open();
    await b.open();
    await a.edit((d) => {
      d.mergeParagraphText('s0/p1/n5', `[A]${CELL[0]}`, ED);
      setCellParas(d, ['s0/p1/n6'], [CELL[1], '  ㅇ 에이 새 줄']);
    });
    await b.edit((d) => d.mergeParagraphText('s0/p1/n5', `${CELL[0]}[B]`, ED));

    await (order === 'B->A' ? b : a).push();
    const r2 = await (order === 'B->A' ? a : b).push();
    assert.equal(r2.skipped.length, 0);
    assert.equal(r2.conflicts.length, 0);
    assert.deepEqual(await cellAt(id, 2, 1), [`[A]${CELL[0]}[B]`, CELL[1], '  ㅇ 에이 새 줄']);
  });
}

for (const order of ['B->A', 'A->B']) {
  test(`같은 칸 같은 줄 같은 자리 충돌 + Enter(${order}) — 마지막 사람 승리 + conflicts 알림`, async () => {
    const id = await makeDoc('final');
    const a = new Client('홍길동', id);
    const b = new Client('김검토', id);
    await a.open();
    await b.open();
    await a.edit((d) => {
      d.mergeParagraphText('s0/p1/n5', '□ 회의 안건', ED);
      setCellParas(d, ['s0/p1/n6'], [CELL[1], '  ㅇ 에이 새 줄']);
    });
    await b.edit((d) => d.mergeParagraphText('s0/p1/n5', '□ 회의 결과', ED));

    await (order === 'B->A' ? b : a).push();
    const r2 = await (order === 'B->A' ? a : b).push();
    assert.equal(r2.skipped.length, 0);
    assert.equal(r2.conflicts.length, 1);
    assert.equal(r2.conflicts[0].to, order === 'B->A' ? '김검토' : '홍길동');
    const wantFirst = order === 'B->A' ? '□ 회의 안건' : '□ 회의 결과';
    assert.deepEqual(await cellAt(id, 2, 1), [wantFirst, CELL[1], '  ㅇ 에이 새 줄']);
  });
}

test('B 먼저 수정 후 A 가 같은 옛 기준에서 2연타 Enter+타이핑 — B 글 계속 보존', async () => {
  const id = await makeDoc('final');
  const a = new Client('홍길동', id);
  const b = new Client('김검토', id);
  await a.open();
  await b.open();
  await b.edit((d) => d.mergeParagraphText('s0/p1/n5', `${CELL[0]}(비)`, ED));
  await b.push();

  // A 1차 push (base=1)
  await a.edit((d) => setCellParas(d, ['s0/p1/n6'], [CELL[1], '  ㅇ 에이']));
  const ra1 = await a.push();
  assert.equal(ra1.clean, false);
  assert.deepEqual(await cellAt(id, 2, 1), [`${CELL[0]}(비)`, CELL[1], '  ㅇ 에이']);

  // A 가 맞추기 전 같은 base=1 로 2차 push
  await a.edit((d) => d.mergeParagraphText('s0/p1/n7', '  ㅇ 에이2', ED));
  const ra2 = await a.push();
  assert.equal(ra2.clean, false);
  assert.deepEqual(await cellAt(id, 2, 1), [`${CELL[0]}(비)`, CELL[1], '  ㅇ 에이2']);
  const props = await X('관리자')(`/api/docs/${id}/proposals`);
  assert.equal(props.length, 0, 'A 자신의 1차 문단이 rescue 로 오탐되지 않음');
});

test('서로 다른 칸 동시 Enter(B 가 (0,1) Enter, A 가 (2,1) Enter, B→A) — 두 칸 새 문단 모두 보존', async () => {
  const id = await makeDoc('final');
  const a = new Client('홍길동', id);
  const b = new Client('김검토', id);
  await a.open();
  await b.open();
  await b.edit((d) => setCellParas(d, ['s0/p1/n1'], ['2026. 10. 21.(수) 11:00', '장소: 3층 회의실']));
  await b.push();

  await a.edit((d) => setCellParas(d, ['s0/p1/n6'], [CELL[1], '  ㅇ 에이 새 줄']));
  await a.push();

  assert.deepEqual(await cellAt(id, 0, 1), ['2026. 10. 21.(수) 11:00', '장소: 3층 회의실']);
  assert.deepEqual(await cellAt(id, 2, 1), [CELL[0], CELL[1], '  ㅇ 에이 새 줄']);
});

test('A 가 칸 문단을 지우고 B 가 그 줄을 고친 경우(B→A) — B 의 글이 rescue 제안으로 보존', async () => {
  const id = await makeDoc('final');
  const a = new Client('홍길동', id);
  const b = new Client('김검토', id);
  await a.open();
  await b.open();
  await b.edit((d) => d.mergeParagraphText('s0/p1/n6', '  ㅇ 김검토가 정성껏 쓴 새 내용', ED));
  await b.push();

  // A 는 n6 줄을 삭제해 1문단 칸으로 만듦
  await a.edit((d) => setCellParas(d, ['s0/p1/n5', 's0/p1/n6'], [CELL[0]]));
  const ra = await a.push();
  assert.deepEqual(await cellAt(id, 2, 1), [CELL[0]]);
  assert.ok((ra.rescued || []).length >= 1, `삭제된 줄의 B 글이 rescue 됨: ${JSON.stringify(ra)}`);
  const props = await X('관리자')(`/api/docs/${id}/proposals`);
  assert.ok(props.some((p) => p.lost && p.text.includes('김검토가 정성껏 쓴 새 내용')));
});
