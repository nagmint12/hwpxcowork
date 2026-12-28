// [hwpx-cowork] 2026-12-19 실시간 밀어 넣기: 치는 동안(편집기는 기준을 옮기지 않는다 — V4 §2.4-1) 같은 창이 옛 기준에서 다시 보낸 문단은
// '이 창이 그 기준에서 마지막에 보낸 글'을 3-way 의 기준으로 합친다(server/live.js liveTouch[ref].sent[사람][창]). 옛 기준 글로 합치면
// 내가 앞서 보낸 글이 '남이 같은 자리에 넣은 글'로 잡혀 keepInserts(12-16)가 둘 다 남겼다 — 친 글이 두 번 들어감(ui_studio [13c]).
// 같은 사람의 다른 창은 남처럼(그 창 글을 지우지 않게) 옛 기준으로 합친다.
// 임시 서버(tests/helpers/server.mjs — 임시 data·config, 빈 포트), AI 끔.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const FX = fixture('tool_memo_tracked.hwpx');
const PREP = { author: '준비' }; const ED = { author: '편집기' };
const USERS = [{ name: '관리자', role: 'admin' }, { name: '홍길동', role: 'editor' }, { name: '김검토', role: 'editor' }];
const P = ['첫째 문단입니다.', '둘째 문단입니다.', '셋째 문단입니다.', '넷째 문단입니다.', '다섯째 문단: 예산은 총 1억 원입니다.'];
const at = (k) => `s0/p${2 + k}`;   // k = 1..5 번째 문단(앞 문서의 본문 문단 3개 뒤)
let srv;
const tok = (n) => srv.userList.find((u) => u.name === n).token;
const X = (n) => srv.api(tok(n));

async function newDoc(name) {
  const d = await (await HwpxDoc.load(fs.readFileSync(FX))).flattened();
  P.forEach((t, i) => d.insertParagraphAfter(0, 2 + i, t, PREP)); d.acceptAll();
  const { id } = await uploadDoc(srv.base, tok('관리자'), Buffer.from(await d.save()), `${name}.hwpx`);
  await X('관리자')(`/api/docs/${id}/settings`, { method: 'PATCH', body: { editMode: 'realtime', track: 'final' } });
  return id;
}
/** 편집기 창 흉내: 연 판(base)·창(win = seq 의 천 단위)·차례(seq). typing 이면 응답이 깨끗해도 기준을 옮기지 않는다(치는 동안) */
class Client {
  constructor(n, id) { this.X = X(n); this.id = id; this.win = 100 + Math.floor(Math.random() * 800000); this.seq = this.win * 1000; }
  async open() { const r = await this.X.res(`/api/docs/${this.id}/file?kind=working`); this.doc = await HwpxDoc.load(r.data); this.base = Number(r.headers.get('x-doc-version')); }
  async edit(fn) { const w = await this.doc.clone(); fn(w); this.doc = await w.flattened(); }
  async setText(ref, text) { await this.edit((w) => w.mergeParagraphText(ref, text, ED)); }
  async push({ typing = false } = {}) {
    const b = Buffer.from(await (await this.doc.flattened()).save());
    const r = await this.X.res(`/api/docs/${this.id}/live?base=${this.base}&seq=${++this.seq}`, { method: 'PUT', body: b });
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
    if (!typing && r.data.clean && r.data.version > this.base) this.base = r.data.version;
    return r.data;
  }
}
const textOf = async (id, ref) => (await X('관리자')(`/api/docs/${id}/paragraphs?view=final`)).find((p) => p.ref === ref)?.text;
/** 임시 서버의 meta.json(시험 data 폴더 — 운영 data 가 아님) */
const metaOf = (id) => JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', id, 'meta.json'), 'utf8'));
/** 이 사람·창이 liveTouch 에 남긴 보낸 글(ref → { t?, h, v, at }) */
/** sent 몫에 붙은 글(d·t)이 meta.json 에서 차지하는 바이트 — 서버 sentBytes 와 같은 셈 */
const bytesOf = (e) => (typeof e?.t === 'string' ? Buffer.byteLength(JSON.stringify(e.t)) : 0) + (typeof e?.d === 'string' ? Buffer.byteLength(JSON.stringify(e.d)) : 0);
const sentOf = (id, who, win) => Object.fromEntries(Object.entries(metaOf(id).liveTouch || {}).map(([k, v]) => [k, v?.sent?.[who]?.[String(win)]]).filter(([, e]) => e));
const big = (i, len) => `문단 ${i} ` + '가나다라마바사아자차'.repeat(Math.ceil(len / 10)).slice(0, len);
async function bigDoc(name, n, len) {
  const d = await (await HwpxDoc.load(fs.readFileSync(FX))).flattened();
  for (let i = 0; i < n; i++) d.insertParagraphAfter(0, 2 + i, big(i, len), PREP);
  d.acceptAll();
  const { id } = await uploadDoc(srv.base, tok('관리자'), Buffer.from(await d.save()), `${name}.hwpx`);
  await X('관리자')(`/api/docs/${id}/settings`, { method: 'PATCH', body: { editMode: 'realtime', track: 'final' } });
  return id;
}

before(async () => { srv = await startServer({ ai: 'off', users: USERS }); });
after(async () => { await srv?.stop(); });

test('치는 동안 같은 창이 옛 기준에서 두 번 보내고 그 사이 남의 기록(다른 문단)이 끼어도 친 글은 한 번 — ui_studio [13c]', async () => {
  const id = await newDoc('resend-basic');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(2), P[1] + ' 에이둘'); await a.push();
  await b.setText(at(5), P[4] + ' 비' + '가'.repeat(11)); await b.push();
  await b.setText(at(5), P[4] + ' 비' + '가'.repeat(12)); const r2 = await b.push();
  assert.equal(await textOf(id, at(5)), P[4] + ' 비' + '가'.repeat(12));
  assert.equal(await textOf(id, at(2)), P[1] + ' 에이둘');
  assert.deepEqual(r2.conflicts, []);
});

test('세 번째 밀어 넣기(ownBase 가 자기 기록까지 옮긴 기준)도 한 번', async () => {
  const id = await newDoc('resend-ownbase');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await b.setText(at(5), P[4] + ' 하나'); await b.push({ typing: true });     // 깨끗 — 그래도 치는 중이라 기준 그대로
  await a.setText(at(2), P[1] + ' 에이'); await a.push();                      // 남의 기록
  await b.setText(at(5), P[4] + ' 하나둘'); await b.push({ typing: true });   // ownBase: 내 기록까지(남의 기록 앞에서 멈춤)
  await b.setText(at(5), P[4] + ' 하나둘셋'); await b.push({ typing: true });
  assert.equal(await textOf(id, at(5)), P[4] + ' 하나둘셋');
});

test('두 밀어 넣기 사이에 남이 같은 문단 앞을 고쳐도 둘 다 한 번씩(남의 기록이 앞에 있어 ownBase 가 기준을 옮기지 못함)', async () => {
  const id = await newDoc('resend-same-para');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(2), P[1] + ' 에이'); await a.push();
  await b.setText(at(5), P[4] + ' 비가가'); await b.push({ typing: true });
  await a.open();                                                              // A 는 B 의 글이 든 판에서 앞에 친다
  await a.setText(at(5), '[A]' + P[4] + ' 비가가'); await a.push();
  await b.setText(at(5), P[4] + ' 비가가가가'); await b.push({ typing: true });
  assert.equal(await textOf(id, at(5)), '[A]' + P[4] + ' 비가가가가');
});

test('같은 문단 끝에 두 사람이 이어 쳐도 각자 친 글은 붙은 채 한 번씩(이어 친 내 글이 남의 글 앞 — mineFirst)', async () => {
  const id = await newDoc('resend-same-end');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(2), P[1] + ' 에이'); await a.push();
  await b.setText(at(5), P[4] + ' 비'); await b.push({ typing: true });
  await a.open();                                                              // A 는 B 의 글 뒤에 이어 친다
  await a.setText(at(5), P[4] + ' 비 에이'); await a.push();
  await b.setText(at(5), P[4] + ' 비가'); await b.push({ typing: true });
  assert.equal(await textOf(id, at(5)), P[4] + ' 비가 에이');
});

test('앞서 보낸 글을 지우고 다시 보내면 지운 대로(앞 글이 되살아나지 않음)', async () => {
  const id = await newDoc('resend-erase');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(2), P[1] + ' 에이'); await a.push();
  await b.setText(at(5), P[4] + ' 비가가오타'); await b.push();
  await b.setText(at(5), P[4] + ' 비가가'); await b.push();
  assert.equal(await textOf(id, at(5)), P[4] + ' 비가가');
  // 문단 글을 모두 지우기도(삭제 덩어리 아님 — 빈 문단)
  await b.setText(at(5), ''); await b.push();
  assert.equal(await textOf(id, at(5)), '');
});

test('같은 사람의 다른 창(같은 옛 기준)이 같은 자리에 친 글은 남의 글처럼 둘 다 남는다(한 창 글을 지우지 않음)', async () => {
  const id = await newDoc('resend-two-windows');
  const a = new Client('홍길동', id); const b1 = new Client('김검토', id); const b2 = new Client('김검토', id);
  await a.open(); await b1.open(); await b2.open();
  await a.setText(at(2), P[1] + ' 에이'); await a.push();
  await b1.setText(at(5), P[4] + ' 창1'); await b1.push();
  await b2.setText(at(5), P[4] + ' 창2'); await b2.push();
  assert.equal(await textOf(id, at(5)), P[4] + ' 창1 창2');
  // 창1 이 이어 치면 창1 글만 이어지고 창2 글은 그대로
  await b1.setText(at(5), P[4] + ' 창1더'); await b1.push();
  assert.equal(await textOf(id, at(5)), P[4] + ' 창1더 창2');
});

// [hwpx-cowork] 2026-12-28 넣은 문단의 임자를 사람만으로 보면 둘째 창의 새 문단이 첫 창의 문단에 맞춰져 그 글을 덮었다(server/live.js newSince).
// 목적: 같은 사람이 두 창에서 같은 틈에 새 문단을 넣어도 둘 다 남고, 창마다 이어 친 글은 제 문단에만 들어가는지
test('같은 사람의 두 창이 같은 기준에서 같은 틈에 새 문단을 넣어도 둘 다 남고, 이어 친 글은 제 문단에 한 번만', async () => {
  const id = await newDoc('two-windows-insert');
  const w1 = new Client('김검토', id); const w2 = new Client('김검토', id); await w1.open(); await w2.open();
  const body = async () => (await X('관리자')(`/api/docs/${id}/paragraphs?view=final`)).filter((p) => /^s0\/p\d+$/.test(p.ref)).map((p) => p.text);
  const before = (await body()).length;
  await w2.edit((w) => w.insertParagraphAfter(0, 5, '창2 새 문단', ED)); await w2.push({ typing: true });
  await w1.edit((w) => w.insertParagraphAfter(0, 5, '창1 새 문단', ED)); await w1.push({ typing: true });
  await w2.setText('s0/p6', '창2 새 문단 이어 침'); await w2.push({ typing: true });
  await w1.setText('s0/p6', '창1 새 문단 더 침'); await w1.push({ typing: true });
  await w1.push({ typing: true });   // 응답을 못 받은 재시도
  const all = await body();
  assert.equal(all.length, before + 2, JSON.stringify(all));
  assert.deepEqual(all.filter((x) => x.startsWith('창')).sort(), ['창1 새 문단 더 침', '창2 새 문단 이어 침'], JSON.stringify(all));
  P.forEach((x) => assert.equal(all.filter((y) => y === x).length, 1, x));
});

test('같은 글을 다시 보내면(응답을 못 받은 재시도) 바뀌지 않는다', async () => {
  const id = await newDoc('resend-same-text');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(2), P[1] + ' 에이'); await a.push();
  await b.setText(at(5), P[4] + ' 비'); const r1 = await b.push();
  const r2 = await b.push();
  assert.equal(await textOf(id, at(5)), P[4] + ' 비');
  assert.equal(r2.version, r1.version, '두 번째는 커밋하지 않음');
});

test('같은 사람이 창 다섯 개로 같은 문단에 쳐도, 먼저 친 창이 이어 치면 그 창 글만 이어진다(창 기록 SENT_WINDOWS 안)', async () => {
  const id = await newDoc('resend-five-windows');
  const a = new Client('홍길동', id); await a.open();
  const bs = []; for (let i = 0; i < 5; i++) { const b = new Client('김검토', id); await b.open(); bs.push(b); }
  await a.setText(at(2), P[1] + ' 에이'); await a.push();
  for (let i = 0; i < 5; i++) { await bs[i].setText(at(5), P[4] + ` 창${i}`); await bs[i].push({ typing: true }); }
  assert.equal(await textOf(id, at(5)), P[4] + ' 창0 창1 창2 창3 창4');
  await bs[0].setText(at(5), P[4] + ' 창0더'); await bs[0].push({ typing: true });
  assert.equal(await textOf(id, at(5)), P[4] + ' 창0더 창1 창2 창3 창4');
});

test('내 기록 뒤에 남이 같은 문단 끝에 이어 쳐도(ownBase 가 내 기록까지 기준으로 봄) 이어 친 내 글은 내 앞 글에 붙는다', async () => {
  const id = await newDoc('resend-ownbase-order');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await b.setText(at(5), P[4] + ' 비'); await b.push({ typing: true });       // 기준이 지금 판 — 이 기록은 기준 바로 뒤
  await a.open(); await a.setText(at(5), P[4] + ' 비 에이'); await a.push();
  await b.push({ typing: true });                                              // 같은 글 다시(응답을 못 받은 재시도)
  await b.setText(at(5), P[4] + ' 비가'); await b.push({ typing: true });
  assert.equal(await textOf(id, at(5)), P[4] + ' 비가 에이');
});

test('내가 넣은 문단에 남이 이어 쳐도 이어 친 내 글은 내 앞 글에 붙는다(내가 넣은 문단의 3-way)', async () => {
  const id = await newDoc('resend-own-insert-order');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(1), P[0] + ' 에이'); await a.push();                      // 남의 기록 — B 는 옛 기준
  await b.edit((w) => w.insertParagraphAfter(0, 7, '새 문단 비', ED)); await b.push({ typing: true });
  assert.equal(await textOf(id, 's0/p8'), '새 문단 비');
  await a.open(); await a.setText('s0/p8', '새 문단 비 에이'); await a.push();
  await b.setText('s0/p8', '새 문단 비가'); await b.push({ typing: true });
  assert.equal(await textOf(id, 's0/p8'), '새 문단 비가 에이');
});

test('기준이 지금 판인 밀어 넣기는 보낸 글을 meta 에 남기지 않는다(큰 붙여넣기에도 meta 가 커지지 않게)', async () => {
  const N = 40; const L = 600;
  const id = await bigDoc('sent-contiguous', N, L);
  const b = new Client('김검토', id); await b.open();
  await b.edit((w) => { for (let i = 0; i < N; i++) w.mergeParagraphText(`s0/p${3 + i}`, big(i, L) + ' 끝', ED); });
  await b.push();
  assert.deepEqual(Object.values(metaOf(id).liveTouch || {}).filter((v) => v?.sent), []);
  assert.equal(await textOf(id, 's0/p3'), big(0, L) + ' 끝');
  await b.setText('s0/p3', big(0, L) + ' 끝끝'); await b.push();
  assert.deepEqual(Object.values(metaOf(id).liveTouch || {}).filter((v) => v?.sent), []);
  assert.equal(await textOf(id, 's0/p3'), big(0, L) + ' 끝끝');
});

test('낡은 기준의 큰 밀어 넣기: 보낸 글은 meta 에 두지 않고(지문만) 기록 파일에서 — 남이 그 뒤 고친 문단을 다시 보내도 한 번', async () => {
  const N = 50; const L = 2000;
  const id = await bigDoc('sent-bare', N, L);
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  const last = `s0/p${3 + N - 1}`;
  await a.setText(last, big(N - 1, L) + ' 에이'); await a.push();              // 남의 기록 — B 는 옛 기준
  await b.edit((w) => { for (let i = 0; i < N - 1; i++) w.mergeParagraphText(`s0/p${3 + i}`, big(i, L) + ' 끝', ED); });
  await b.push({ typing: true });
  const sent = sentOf(id, '김검토', b.win);
  assert.equal(Object.keys(sent).length, N - 1, '보낸 문단마다 한 몫');
  for (const [k, e] of Object.entries(sent)) {
    assert.ok(e.t === undefined && e.d === undefined, `남과 합쳐지지 않은 몫은 지문만: ${k}`);
    assert.ok(typeof e.h === 'string' && Number.isInteger(e.v) && e.at === k, JSON.stringify(e));
  }
  const xi = 7; const yi = 30; const xRef = `s0/p${3 + xi}`; const yRef = `s0/p${3 + yi}`;
  await a.open(); await a.setText(xRef, '[A]' + big(xi, L) + ' 끝'); await a.push();   // 남이 X 앞을 고침 — X 의 지금 글은 B 가 보낸 글이 아니다(기록 파일 길)
  await b.edit((w) => { w.mergeParagraphText(xRef, big(xi, L) + ' 끝더', ED); w.mergeParagraphText(yRef, big(yi, L) + ' 끝또', ED); });
  await b.push({ typing: true });
  assert.equal(await textOf(id, xRef), '[A]' + big(xi, L) + ' 끝더');
  assert.equal(await textOf(id, yRef), big(yi, L) + ' 끝또');
  assert.equal(await textOf(id, 's0/p3'), big(0, L) + ' 끝');
  assert.equal(await textOf(id, last), big(N - 1, L) + ' 에이');
});

test('보낸 글이 남의 고침과 합쳐진 문단: 몫에 기록 글 → 보낸 글 편집(d)만 남기고, 다시 보내면 한 번(남의 고침도 그대로)', async () => {
  const id = await newDoc('sent-merged');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(5), P[4].replace('1억', '2억')); await a.push();            // 남이 먼저 같은 문단을 고침 — B 는 옛 기준
  await b.setText(at(5), P[4] + ' 비가'); await b.push({ typing: true });        // 합쳐져 기록에는 '2억 … 비가'
  assert.equal(await textOf(id, at(5)), P[4].replace('1억', '2억') + ' 비가');
  const e = sentOf(id, '김검토', b.win)[at(5)];
  assert.ok(typeof e?.d === 'string' && Array.isArray(JSON.parse(e.d)) && e.t === undefined, JSON.stringify(e));
  assert.ok(e.d.length < 80, `편집은 남의 고침만큼: ${e.d}`);
  await b.setText(at(5), P[4] + ' 비가나'); await b.push({ typing: true });
  assert.equal(await textOf(id, at(5)), P[4].replace('1억', '2억') + ' 비가나');
});

test('아주 긴 문단(7만 자)이 남의 고침과 합쳐져도 몫은 작고, 다시 보내면 한 번', async () => {
  const id = await newDoc('sent-huge');
  const a = new Client('홍길동', id); const b = new Client('김검토', id);
  await a.open(); await b.open();
  await a.setText(at(5), P[4].replace('1억', '2억')); await a.push();
  const long = 'ㄴ'.repeat(70000);
  await b.setText(at(5), P[4] + long + ' 비'); await b.push({ typing: true });
  assert.ok(bytesOf(sentOf(id, '김검토', b.win)[at(5)]) < 200, '몫에 긴 글을 싣지 않음');
  await b.setText(at(5), P[4] + long + ' 비가'); await b.push({ typing: true });
  const got = await textOf(id, at(5));
  assert.equal(got.length, (P[4] + long + ' 비가').length, '긴 글이 두 번 들어가지 않음');
  assert.equal(got, P[4].replace('1억', '2억') + long + ' 비가');
});

test('합쳐진 문단의 편집(d)·보낸 글(t)은 밀어 넣기 하나에 32KB · 문서 전체 128KB 까지(넘치면 지문만)', async () => {
  const N = 40; const L = 2000;
  const id = await bigDoc('sent-caps', N, L);
  const a = new Client('홍길동', id); await a.open();
  const bs = []; for (let i = 0; i < 5; i++) { const b = new Client('김검토', id); await b.open(); bs.push(b); }
  // 남이 문단마다 앞 절반을 지움 — 이 뒤 옛 기준 밀어 넣기는 모두 합쳐지고, 기록 글 → 보낸 글 편집은 지운 1000자를 다시 넣는 편집(약 3KB)
  await a.edit((w) => { for (let i = 0; i < N - 1; i++) w.mergeParagraphText(`s0/p${3 + i}`, big(i, L).slice(1000), ED); }); await a.push();
  const pushBytes = [];
  for (let k = 0; k < 5; k++) {
    await bs[k].edit((w) => { for (let i = 0; i < N - 1; i++) w.mergeParagraphText(`s0/p${3 + i}`, big(i, L) + ` 창${k}`, ED); });
    await bs[k].push({ typing: true });
    pushBytes.push(Object.values(sentOf(id, '김검토', bs[k].win)).reduce((s, e) => s + bytesOf(e), 0));
  }
  let total = 0;
  for (const v of Object.values(metaOf(id).liveTouch || {})) for (const ws of Object.values(v?.sent || {})) for (const e of Object.values(ws || {})) total += bytesOf(e);
  assert.ok(pushBytes.every((x) => x <= 32 * 1024), `밀어 넣기마다 32KB 까지: ${pushBytes}`);
  assert.ok(pushBytes[0] > 24 * 1024, `한도까지는 쓴다: ${pushBytes[0]}`);
  assert.ok(total <= 128 * 1024 && total > 96 * 1024, `문서 전체 128KB 까지: ${total}`);
  assert.ok(pushBytes[4] < pushBytes[0], `문서 한도에 닿은 뒤 창은 적게: ${pushBytes}`);
  assert.equal(Object.keys(sentOf(id, '김검토', bs[4].win)).length, N - 1, '글이 없어도 몫(지문)은 남는다');
});

test('몫 수 상한(1000): 한 사람이 1100문단을 옛 기준에서 붙여 넣어도 남이 치던 문단의 몫은 남아 다시 보내면 한 번', async () => {
  const N = 1102; const L = 12;
  const id = await bigDoc('sent-entries', N, L);
  const a = new Client('홍길동', id); const y = new Client('김검토', id); const x = new Client('관리자', id);
  await a.open(); await y.open(); await x.open();
  const yRef = `s0/p${3 + N - 1}`;
  await a.setText('s0/p3', big(0, L) + ' 에이'); await a.push();                 // 남의 기록 — y·x 는 옛 기준
  await y.setText(yRef, big(N - 1, L) + ' 비'); await y.push({ typing: true });
  await x.edit((w) => { for (let i = 1; i < N - 1; i++) w.mergeParagraphText(`s0/p${3 + i}`, big(i, L) + ' 끝', ED); });
  await x.push({ typing: true });                                                // x 의 몫 1100 — 문서 전체 1101 > 1000
  const m = metaOf(id);
  let count = 0;
  for (const v of Object.values(m.liveTouch || {})) for (const ws of Object.values(v?.sent || {})) count += Object.keys(ws || {}).length;
  assert.equal(count, 1000, '문서 전체 몫은 1000');
  assert.ok(sentOf(id, '김검토', y.win)[yRef], '몫이 가장 많은 사람(x)의 몫부터 지워 y 의 몫은 남는다');
  await a.open(); await a.setText('s0/p3', big(0, L) + ' 에이둘'); await a.push();
  await y.setText(yRef, big(N - 1, L) + ' 비가'); await y.push({ typing: true });
  assert.equal(await textOf(id, yRef), big(N - 1, L) + ' 비가');
  assert.ok(fs.statSync(path.join(srv.dataDir, 'docs', id, 'meta.json')).size < 600 * 1024, 'meta.json 크기');
});
