// [hwpx-cowork] 2026-12-20 H3 — 예시의 누름틀(필드)은 범위 넣기·fill 뒤에도 남는다 + 엔진 평가 상태(앞 판이 도는 동안 새 판 = queued).
//  ① 여러 문단 누름틀을 통째로 든 범위: 그대로 · fill 글 바꾸기(안 글·문단 통째·부호를 걸친 바꿈)·fill 의 문단 넣기 뒤에도 시작·끝 짝이 맞고 이름·안내 글이 그대로
//  ② 시작만 든 범위(끝은 범위 뒤 — 예시 답변이 본문 안내 누름틀 안을 글 넣기로 나눠 낼 때): 빼지 않고 범위 끝에서 닫는다(같은 id 짝 · 속성 그대로)
//  ③ 끝만 든 범위(시작은 범위 앞): 예전대로 뺀다(짝 없는 끝이 남지 않는다) · 칸 안 문단에서 시작한 누름틀·다른 필드는 예전대로
//  ④ 엔진 평가 견줌 notes: 누름틀이 덮는 문단 수가 다르면 알림
//  ⑤ 평가 서비스: 앞 판(v1) 평가가 도는 동안 새 판(v2)을 저장하면 GET 은 'queued'(예전: 'none')
// 한/글 열기는 이 시험에서 보지 않는다(XML 짝·id·속성만) — 시작·끝이 한 문단 안에 있는 꼴은 한/글이 늘 쓰는 꼴이다.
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
import { dropUnpairedFields } from '../engine/agency/snippet.js';
import { compareToExample } from '../engine/agency/fidelity.js';
import { createAgencyEval } from '../server/agency-eval-service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
setAgencySkill(true);
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const load = (b) => new HwpxDoc(containerFromBytesSync(b));
const blank = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const BEGIN = (id, name) => `<hp:ctrl><hp:fieldBegin id="${id}" type="CLICK_HERE" name="${name}" editable="1" dirty="1" zorder="-1" fieldid="${id + 7}" metaTag=""><hp:parameters cnt="3" name=""><hp:integerParam name="Prop">9</hp:integerParam><hp:stringParam name="Command" xml:space="preserve">Clickhere:set:24:Direction:wstring:6:내용을 입력 </hp:stringParam><hp:stringParam name="Direction">내용을 입력</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`;
const END = (id) => `<hp:ctrl><hp:fieldEnd beginIDRef="${id}" fieldid="${id + 7}"/></hp:ctrl>`;

/** p1 제목 · p2~p4 를 감싼 안내 누름틀 「본문」 · p5 '홍길동' 만 감싼 누름틀 「이름」 · p6 끝 줄 */
function source() {
  const doc = load(blank());
  doc.insertFinalParagraphsAfter(0, 0, ['제목 줄', '첫째 본문 문단입니다', '둘째 본문 문단입니다', '셋째 본문 문단입니다', '이름: 홍길동 님', '끝 줄']);
  let x = doc.sections[0].xml;
  x = x.replace('<hp:t>첫째 본문 문단입니다</hp:t>', BEGIN(9001, '본문') + '<hp:t>첫째 본문 문단입니다</hp:t>');
  x = x.replace('<hp:t>셋째 본문 문단입니다</hp:t>', '<hp:t>셋째 본문 문단입니다</hp:t>' + END(9001));
  x = x.replace('<hp:t>이름: 홍길동 님</hp:t>', '<hp:t>이름: </hp:t>' + BEGIN(9002, '이름') + '<hp:t>홍길동</hp:t>' + END(9002) + '<hp:t> 님</hp:t>');
  doc.sections[0].load(x);
  return Buffer.from(docBytesSync(doc));
}

/** 문서 XML 의 누름틀(메모 빼고) 짝 검사 → [{ name, direction, begin(본문 문단), end }] — 짝이 깨졌거나 id 가 겹치면 실패 */
function fieldPairs(doc) {
  const out = [];
  doc.sections.forEach((sec) => {
    const x = sec.xml; const paras = sec.bodyParas;
    const at = (pos) => paras.findIndex((p) => p.start <= pos && pos < p.end);
    const begins = [...x.matchAll(/<hp:fieldBegin\b[^>]*>/g)].filter((m) => !/type="MEMO"/.test(m[0]));
    const ids = begins.map((m) => /\sid="(\d+)"/.exec(m[0])[1]);
    assert.equal(new Set(ids).size, ids.length, `필드 id 가 겹침: ${ids}`);
    const memoIds = new Set([...x.matchAll(/<hp:fieldBegin\b[^>]*type="MEMO"[^>]*>/g)].map((m) => /\sid="(\d+)"/.exec(m[0])[1]));
    const endRefs = [...x.matchAll(/<hp:fieldEnd\b[^>]*beginIDRef="(\d+)"/g)].map((m) => m[1]).filter((r) => !memoIds.has(r));
    assert.deepEqual([...endRefs].sort(), [...ids].sort(), '시작·끝 짝');
    for (const [k, m] of begins.entries()) {
      const e = x.indexOf(`beginIDRef="${ids[k]}"`);
      assert.ok(e > m.index, '끝이 시작 뒤');
      const tail = x.slice(m.index, m.index + 1200);
      out.push({ name: /\sname="([^"]*)"/.exec(m[0])[1], direction: /<hp:stringParam name="Direction">([^<]*)</.exec(tail)?.[1] ?? null, begin: at(m.index), end: at(e) });
    }
  });
  return out;
}

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-field-keep-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'f.hwpx', bytes: blank(), by: user.name }).id;
  return { store, service, docId };
}
async function insertAndApply(t, op) {
  const { store, service, docId } = setup(t);
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '예시 범위를 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid: r.rid });
  const bytes = source();
  const aid = String((await service.addRequestFile(docId, { rid: r.rid, sourceFileId: `local:${crypto.createHash('sha256').update(bytes).digest('hex')}`, name: '예시.hwpx', bytes }, user, 'codex')).aid);
  const out = await service.agentEdit(docId, { rid: r.rid, ops: [{ ...op, attachment_id: aid }] }, user, 'codex');
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out.failed || out.apply_failed));
  for (const p of service._meta(docId).proposals.filter((x) => x.status === 'pending')) await service.applyProposal(docId, p.pid, user);
  const doc = await store.doc(docId);
  return { doc, texts: doc.sections[0].bodyParas.map((_, i) => doc.text(`s0/p${i}`, 'final')) };
}
const range = (fill) => ({ op: 'insert_document', after: 's0/p0', from: 's0/p1', to: 's0/p6', ...(fill ? { fill } : {}) });

test('① 여러 문단 누름틀을 통째로 든 범위 — 그대로·fill 글 바꾸기·문단 넣기 뒤에도 짝·이름·안내 글이 남는다', { timeout: 120000 }, async (t) => {
  const cases = [
    [null, ['첫째 본문 문단입니다', '이름: 홍길동 님']],
    [[{ find: '첫째 본문 문단입니다', with: '새 첫째' }, { find: '홍길동', with: '김철수' }], ['새 첫째', '이름: 김철수 님']],
    [[{ op: 'replace', at: 's0/p2', whole: true, with: '통째 첫째' }, { op: 'replace', at: 's0/p4', whole: true, with: '통째 셋째' }, { op: 'replace', at: 's0/p5', whole: true, with: '이름: 박영희 님' }], ['통째 첫째', '이름: 박영희 님']],
    [[{ find: '이름: 홍길동', with: '성명 이순신' }], ['첫째 본문 문단입니다', '성명 이순신 님']],   // 누름틀 시작 부호를 걸친 바꿈 — 부호는 남는다
  ];
  for (const [fill, [first, name]] of cases) {
    const { doc, texts } = await insertAndApply(t, range(fill));
    assert.equal(texts[2], first, JSON.stringify(texts)); assert.equal(texts[5], name, JSON.stringify(texts));
    const f = fieldPairs(doc);
    assert.deepEqual(f.map((x) => [x.name, x.direction, x.begin, x.end]), [['본문', '내용을 입력', 2, 4], ['이름', '내용을 입력', 5, 5]], JSON.stringify(fill));
  }
  const { doc } = await insertAndApply(t, range([{ op: 'insert', after: 's0/p3', paragraphs: [{ text: '더한 문단' }] }]));
  assert.deepEqual(fieldPairs(doc).map((x) => [x.name, x.begin, x.end]), [['본문', 2, 5], ['이름', 6, 6]], '누름틀 안에 넣은 문단은 누름틀 안');
});

test('② 시작만 든 범위 — 누름틀을 빼지 않고 범위 끝에서 닫는다 · ③ 끝만 든 범위는 뺀다', { timeout: 120000 }, async (t) => {
  {
    const { doc, texts } = await insertAndApply(t, { op: 'insert_document', after: 's0/p0', from: 's0/p1', to: 's0/p3' });
    assert.deepEqual(texts.slice(1), ['제목 줄', '첫째 본문 문단입니다', '둘째 본문 문단입니다']);
    assert.deepEqual(fieldPairs(doc).map((x) => [x.name, x.direction, x.begin, x.end]), [['본문', '내용을 입력', 2, 3]]);
  }
  {
    const { doc } = await insertAndApply(t, { op: 'insert_document', after: 's0/p0', from: 's0/p2', to: 's0/p2', fill: [{ find: '첫째 본문 문단입니다', with: '바꾼 첫째' }] });
    assert.deepEqual(fieldPairs(doc).map((x) => [x.name, x.begin, x.end]), [['본문', 1, 1]], '한 문단 범위 + fill');
    assert.equal(doc.text('s0/p1', 'final'), '바꾼 첫째');
  }
  {
    const { doc, texts } = await insertAndApply(t, { op: 'insert_document', after: 's0/p0', from: 's0/p3', to: 's0/p6' });
    assert.deepEqual(texts.slice(1), ['둘째 본문 문단입니다', '셋째 본문 문단입니다', '이름: 홍길동 님', '끝 줄']);
    assert.deepEqual(fieldPairs(doc).map((x) => x.name), ['이름'], '끝만 든 「본문」 은 빠지고 짝 없는 끝이 남지 않는다');
  }
});

test('③ dropUnpairedFields — 다른 필드(하이퍼링크)·옵션 없는 부름은 예전대로 · 빈 run 끝에도 닫음', () => {
  const p = (inner) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`;
  const open = p(BEGIN(5, '본문') + '<hp:t>글</hp:t>') + p('<hp:t>둘째</hp:t>');
  assert.equal(dropUnpairedFields(open).dropped, 1, '옵션 없으면 뺀다');
  const closed = dropUnpairedFields(open, { closeClickHere: true });
  assert.equal(closed.dropped, 0); assert.equal(closed.closedFields, 1);
  assert.match(closed.xml, /<hp:t>둘째<\/hp:t><hp:ctrl><hp:fieldEnd beginIDRef="5" fieldid="12"\/><\/hp:ctrl><\/hp:run><\/hp:p>$/u);
  const link = open.replace('type="CLICK_HERE"', 'type="HYPERLINK"');
  assert.equal(dropUnpairedFields(link, { closeClickHere: true }).dropped, 1, '하이퍼링크는 닫지 않고 뺀다');
  const selfRun = p(BEGIN(6, '본문') + '<hp:t>글</hp:t>') + '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="3"/></hp:p>';
  assert.match(dropUnpairedFields(selfRun, { closeClickHere: true }).xml, /<hp:run charPrIDRef="3"><hp:ctrl><hp:fieldEnd beginIDRef="6" fieldid="13"\/><\/hp:ctrl><\/hp:run><\/hp:p>$/u, '빈 run 도');
});

test('④ 엔진 평가 견줌 — 누름틀이 덮는 문단 수가 다르면 notes', async () => {
  const ex = load(source());
  const short = load(source());
  short.sections[0].load(short.sections[0].xml.replace(END(9001), '').replace('<hp:t>첫째 본문 문단입니다</hp:t>', '<hp:t>첫째 본문 문단입니다</hp:t>' + END(9001)));
  const r = compareToExample(ex, short, null);
  assert.ok(r.notes.some((n) => /누름틀 「본문」이 덮는 본문 문단: 예시 3개\(s0\/p2~\) · 재현 1개\(s0\/p2~\)/u.test(n)), JSON.stringify(r.notes));
  assert.ok(!compareToExample(ex, load(source()), null).notes.some((n) => /누름틀/.test(n)), '같으면 알림 없음');
});

test('⑤ 평가 서비스 — 앞 판 평가가 도는 동안 새 판을 저장하면 GET 은 queued(none 이 아님)', { timeout: 60000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-field-keep-eval-'));
  const worker = path.join(tmp, 'slow-worker.mjs');
  fs.writeFileSync(worker, 'setTimeout(() => process.exit(0), 4000);\n');   // 결과 없이 4초 뒤 끝나는 가짜 작업자(도는 중 상태만 본다)
  const archive = path.join(tmp, 'k.skill');
  const sk = { id: 'k0123456789ab', name: '가상 서식', version: 1 };
  const bytesOf = (v) => Buffer.from(`PK agency/example.hwpx 판 ${v}`);
  const chat = { skillsChanged() {}, skillEvalTarget: () => ({ ...sk, sha256: null, canEdit: true, supported: true, reason: null, archive }) };
  const ev = createAgencyEval({ config: { dataDir: path.join(tmp, 'data'), agencyEval: { auto: true } }, chat, workerFile: worker });
  t.after(async () => { await ev.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
  fs.writeFileSync(archive, bytesOf(1));
  assert.equal(ev.afterSave({ id: sk.id, version: 1, archive: bytesOf(1) })?.status, 'queued');
  const until = Date.now() + 10000; let st;
  while (Date.now() < until) { st = ev.statusOf(user, sk.id); if (st.status === 'running') break; await new Promise((r) => setTimeout(r, 50)); }
  assert.equal(st.status, 'running', JSON.stringify(st));
  sk.version = 2; fs.writeFileSync(archive, bytesOf(2));
  assert.equal(ev.afterSave({ id: sk.id, version: 2, archive: bytesOf(2) })?.status, 'queued');
  st = ev.statusOf(user, sk.id);
  assert.equal(st.status, 'queued', JSON.stringify(st));
  assert.equal(st.ahead, 1, '앞에 도는 앞 판 하나');
});
