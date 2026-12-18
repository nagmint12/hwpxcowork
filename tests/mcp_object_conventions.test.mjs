// 개체 관례(2026-12-10 — docs/MCP_REDESIGN_2026-11-16.md §39.2, 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.2 1~4):
// 서버가 문서의 표·그림 꼴(캡션 자리·번호 꼴·배치·정렬·폭·앞뒤 빈 문단·단위 줄·주석 머리)을 세고, 값을 주지 않은 새 표·그림은 다수 꼴을 따른다.
// 가상 문서: 표 20개 — 18개는 캡션 왼쪽 위·표 뒤 빈 문단 2, 2개는 캡션 위·빈 문단 0(tests/helpers/object-conv-doc.mjs). 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';
import { Section } from '../engine/section.js';
import { objectConventions, objectMajority, conventionLine } from '../engine/object-conventions.js';
import { analyzeAgencyProfile } from '../engine/agency/profile.js';
import { documentFormatGuide } from '../server/format-guide.js';
import { objectConvDoc } from './helpers/object-conv-doc.mjs';

const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };

async function setup(t, docPromise = objectConvDoc()) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-objconv-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'objconv.hwpx', bytes: Buffer.from(docBytesSync(await docPromise)), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '표 더하기', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  return { store, service, docId, rid };
}
const applyAll = async (service, docId) => { for (const p of (await service.listProposals(docId)).filter((x) => x.status === 'pending')) await service.applyProposal(docId, p.pid, user); };
/** 본문 문단 글 차례(빈 문단 = '') */
const bodyTexts = (doc) => { const s = doc.sections[0]; return s.bodyParas.filter((p) => Section.visibleParagraph(p)).map((p) => (s.xml.slice(p.start, p.end).includes('<hp:tbl') ? '▦' : Section.text(p, 'final').trim())); };
const tableOwnerRef = (doc, k) => doc._tableIndex(doc.sections[0]).tables.filter((t) => !t.hidden && t.owner)[k].owner.ref;

test('세기: 표 20개의 캡션 자리·번호 꼴·배치·폭·뒤 빈 문단 — 관찰 수·값마다 횟수·근거 주소, 다수 꼴 묶음', async () => {
  const doc = await objectConvDoc();
  const c = objectConventions(doc);
  assert.equal(c.tables.count, 20);
  assert.deepEqual(c.tables.caption.items.map((x) => [x.value, x.count]), [['LEFT:TOP', 18], ['TOP', 2]]);
  assert.match(c.tables.caption.items[0].from, /^s0\/p\d+$/);
  assert.deepEqual(c.tables.number_form.items.map((x) => x.value), ['[표 #]']);
  assert.equal(c.tables.placement.items[0].value, 'inline');
  assert.equal(c.tables.blank_after.items[0].value, 2);
  assert.equal(c.tables.groups.items[0].count, 18);
  assert.equal(c.typical.table.agree, true);
  assert.deepEqual(c.typical.table.caption, { side: 'LEFT', align: 'TOP' });
  assert.equal(c.typical.table.blank_after, 2);
  assert.ok(c.typical.table.blank_shape.after?.size_pt > 0, '빈 문단 모양');
  assert.equal(conventionLine(c.tables), "캡션 왼쪽 위 '[표 #]' · 앞 빈 문단 0 · 뒤 빈 문단 2 · 글자처럼 · 양쪽 정렬 · 본문 폭의 80%");
  assert.deepEqual([c.footnotes.count, c.equations.count, c.textboxes.count], [0, 0, 0]);
  // 기관 서식 학습의 분석에도 같은 관례가 실린다
  const prof = analyzeAgencyProfile(doc);
  assert.equal(prof.object_conventions.tables.count, 20);
});

test('기본값: 값 없는 table op 는 다수 꼴 — 옆 캡션(왼쪽 위)·본문 폭 안·표 뒤 빈 문단 2 · 영수증 한 줄', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  const before = await store.doc(docId);
  const n0 = before.sections[0].bodyParas.length;
  const out = await service.agentEdit(docId, { rid, ops: [
    { op: 'insert', after: 's0/p0', text: '새 설명 문단' },
    { op: 'table', after: 's0/p0', rows: [['구분', '값'], ['새 항목', '1']], caption: '새 자료' },
    { op: 'insert', after: 's0/p0', text: '표 다음 문단' },
  ] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  const notes = JSON.stringify(out.notes);
  assert.match(notes, /ops\[1\] table: 이 문서의 표 20개 가운데 18개와 같게 — 캡션 왼쪽 위 '\[표 #\]' · 표 앞 빈 문단 0 · 표 뒤 빈 문단 2 · 글자처럼 · 본문 폭의 80% \(빈 문단 뒤 2개 더함\)/);
  assert.doesNotMatch(notes, /캡션 자리 = /, '캡션 자리는 관례 줄에 들어 거듭 알리지 않는다');
  await applyAll(service, docId);
  const doc = await store.doc(docId);
  const tb = doc.tables({ captionPlace: true }).find((x) => x.caption?.text.includes('새 자료'));
  assert.equal(`${tb.caption.side}/${tb.caption.align}`, 'LEFT/TOP');
  const { sec, t: tt } = doc._tableTarget(tb.key);
  const width = Number(/<hp:sz width="(\d+)"/.exec(tt.parts['hp:sz'])[1]);
  assert.ok(width + 850 + 8503 <= doc._tableRoom(sec, tt), `표 ${width} + 캡션이 본문 폭 ${doc._tableRoom(sec, tt)} 안`);
  const texts = bodyTexts(doc);
  const i = texts.indexOf('새 설명 문단');
  assert.deepEqual(texts.slice(i, i + 5), ['새 설명 문단', '▦', '', '', '표 다음 문단']);
  assert.equal(doc.sections[0].bodyParas.length, n0 + 5);
});

test('기본값: 문서 끝 표 뒤에도 빈 문단(개체 뒤 새 넣기) · 이미 빈 문단이 남으면 지우지 않고 알린다', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  const doc0 = await store.doc(docId);
  // 문서 끝(마지막 표 뒤 빈 문단 2개 다음)에 넣으면: 앞은 이미 빈 문단 2(다수 0 — 지우지 않고 알림), 뒤는 문서 끝이라도 2개 더한다(새 넣기 op — 개체 뒤 자리)
  const last = `s0/p${doc0.sections[0].bodyParas.length - 1}`;
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'table', after: last, rows: [['가'], ['1']], caption: '끝 표' }] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  assert.match(JSON.stringify(out.notes), /ops\[0\] table: 이 문서의 표 20개 가운데 18개와 같게 .*\(빈 문단 뒤 2개 더함 · 앞 빈 문단 0개 · 이번 2개\(있는 빈 문단은 그대로\)\)/);
  await applyAll(service, docId);
  const texts = bodyTexts(await store.doc(docId));
  assert.deepEqual(texts.slice(-6), ['▦', '', '', '▦', '', ''], '끝 표 뒤 빈 문단 2 · 앞 빈 문단 2 그대로');
  const firstTable = tableOwnerRef(doc0, 0);
  // 남는 빈 문단: 빈 문단 하나 뒤에 넣으면 앞이 1·뒤가 1 → 뒤 1개 모자람을 더한다(앞 1개는 남는다 — 지우지 않는다)
  const blankRef = firstTable.replace(/\d+$/, (n) => String(Number(n) + 1));
  const out2 = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'table', after: blankRef, rows: [['가'], ['1']], caption: '빈 문단 사이 표' }] }, user, 'codex');
  assert.match(JSON.stringify(out2.notes), /앞 빈 문단 0개 · 이번 1개\(있는 빈 문단은 그대로\)/);
});

test('기본값: 꼴이 갈리면(2:2) 본보기 하나 + 갈림 알림, like 를 준 표는 like 그대로', { timeout: 60000 }, async (t) => {
  const split = objectConvDoc([{ side: 'LEFT', blanks: 1 }, { side: 'LEFT', blanks: 1 }, { side: 'TOP', blanks: 1 }, { side: 'TOP', blanks: 1 }]);
  const { store, service, docId, rid } = await setup(t, split);
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'table', after: 's0/p0', rows: [['가'], ['1']], caption: '갈림 표' }] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  assert.match(JSON.stringify(out.notes), /이 문서의 표 4개의 꼴이 갈립니다\(.*\) — 다수인 항목만 따름: .*표 뒤 빈 문단 1/);
  await applyAll(service, docId);
  const doc = await store.doc(docId);
  assert.equal(doc.tables({ captionPlace: true }).find((x) => x.caption?.text.includes('갈림 표')).caption.side, 'TOP', '갈리면 옆 캡션을 빌리지 않는다(예전 규칙)');
  // like 표 → 그 표 자리 그대로
  const d0 = await objectConvDoc();
  const topKey = d0.tables()[3].key;   // 위 캡션 표
  const { store: s2, service: v2, docId: id2, rid: r2 } = await setup(t, Promise.resolve(d0));
  const out2 = await v2.agentEdit(id2, { rid: r2, ops: [{ op: 'table', after: 's0/p0', rows: [['가'], ['1']], caption: '본뜬 표', like: topKey }] }, user, 'codex');
  assert.ok(!out2.failed, JSON.stringify(out2.failed));
  assert.match(JSON.stringify(out2.notes), /표 모양은 like 표/);
  await applyAll(v2, id2);
  assert.equal((await s2.doc(id2)).tables({ captionPlace: true }).find((x) => x.caption?.text.includes('본뜬 표')).caption.side, 'TOP');
});

test('있는 표에 캡션 넣기는 예전처럼 옆 캡션을 빌리지 않는다 · 표가 하나뿐이거나 없는 문서는 관례 알림 없음', { timeout: 60000 }, async (t) => {
  const doc = await objectConvDoc();
  assert.match(doc._captionModel(doc._tableModel(null, { majority: true })).open, /side="LEFT"/, '개체 관례로 낸 새 표(conv): 다수 꼴의 옆 캡션');
  assert.match(doc._captionModel(doc._tableModel(null, { majority: true }), { unside: true }).open, /side="TOP"/, '있는 표에 캡션 넣기: 위');
  assert.match(doc._captionModel(doc._tableModel(null)).open, /side="TOP"/, '개체 관례 없이(예전 제안·objects_to_body) = 예전 점수 본보기 · 위');
  const one = await objectConvDoc([{ side: 'LEFT', blanks: 1 }]);
  assert.equal(objectMajority(one, 'table').group.agree, false, '표 하나는 관례가 아니다');
  const { service, docId, rid } = await setup(t, Promise.resolve(one));
  const out = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'table', after: 's0/p0', rows: [['가'], ['1']], caption: '둘째 표' }] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  assert.doesNotMatch(JSON.stringify(out.notes), /같게|갈립니다/);
  assert.match(JSON.stringify(out.notes), /캡션 자리 = 위/, '예전 알림 그대로');
});

test('문서를 본뜨는 법(guide): 이 문서에서 센 표 꼴 몇 줄', async () => {
  const doc = await objectConvDoc();
  const g = documentFormatGuide({ agency: false, doc });
  assert.match(g, /이 문서의 표 20개 가운데 18개: 캡션 왼쪽 위 '\[표 #\]'/);
});

test('기관 서식: skill_save 가 예시의 개체 관례를 manifest·SKILL.md 에 싣고, 그 skill 을 지정한 문서의 새 표는 문서 다수보다 skill 관찰을 따른다', { timeout: 300000 }, async (t) => {
  const { startServer, uploadDoc } = await import('./helpers/server.mjs');
  const { connectV3 } = await import('./helpers/mcp3.mjs');
  const { setAgencySkill } = await import('../server/agency-flag.js');
  const { openSkillArchive } = await import('../server/skill-archive.js');
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  // 예시: 표 20개(18개 왼쪽 위 캡션·뒤 빈 문단 2)
  const ex = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(await objectConvDoc()), '가상 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 기관 서식 skill 을 만들어 줘', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid0 = s.thread.turns.at(-1).rid;
  await m.task(ex.id, rid0);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 표 서식', instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상 본문', from: 's0/p1' }] }], { rid: rid0, attempt: 1, done: '저장했습니다' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved));
  const sk = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상 표 서식');
  assert.ok(sk);
  // 대상 문서: 표 4개 모두 위 캡션·빈 문단 0(문서 다수 = 위)
  const target = await objectConvDoc(Array.from({ length: 4 }, () => ({ side: 'TOP', blanks: 0 })));
  const J = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(target), '대상 문서.hwpx');
  const D = `/api/docs/${J.id}`;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상 표 서식으로 표를 하나 더해 줘', mode: 'edit', route: 'queue', skills: [sk.id] } });
  const rid = turn.thread.turns.at(-1).rid;
  await m.task(J.id, rid);
  const as = await m.edit(J.id, [{ op: 'skill_assign', skill: '가상 표 서식' }], { rid, attempt: 1 });
  assert.ok(!as.failed?.length, JSON.stringify(as));
  const aid = as.skills[0].attachment_id;
  // 묶음: manifest 의 관찰 · SKILL.md 의 한 줄
  const { bytes } = await (async () => { const r = await A.res(`${D}/attachments/${aid}`); return { bytes: Buffer.from(r.data) }; })();
  const archive = await openSkillArchive(bytes, { bounded: true });
  const manifest = JSON.parse((await archive.read('agency/manifest.json')).text);
  const oc = manifest.analysis.examples[0].object_conventions;
  assert.deepEqual(oc.typical.table.caption, { side: 'LEFT', align: 'TOP' });
  assert.equal(oc.typical.table.blank_after, 2);
  const md = (await archive.read('SKILL.md')).text;
  assert.match(md, /- 표\(예시 표 20개 가운데 다수 — 이 skill 을 지정한 문서의 새 표는 값을 주지 않으면 이 꼴\): 캡션 왼쪽 위 '\[표 #\]'.*뒤 빈 문단 2/);
  // 새 표: skill 관찰(왼쪽 위·뒤 빈 문단 2)이 문서 다수(위·0)보다 앞선다
  const out = await m.edit(J.id, [{ op: 'table', after: 's0/p0', rows: [['가', '나'], ['1', '2']], caption: 'skill 표' }], { rid, attempt: 1, done: '더했습니다' });
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out));
  assert.match(JSON.stringify(out.notes), /기관 서식 「가상 표 서식」 예시의 표 20개 가운데 18개와 같게 — 캡션 왼쪽 위/);
  for (const p of (await A(`${D}/proposals`)).filter((x) => x.status === 'pending')) {
    const r = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  }
  const { HwpxDoc } = await import('../engine/doc.js');
  const cur = await HwpxDoc.load(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  const tb = cur.tables({ captionPlace: true }).find((x) => x.caption?.text.includes('skill 표'));
  assert.equal(`${tb.caption.side}/${tb.caption.align}`, 'LEFT/TOP');
  const texts = bodyTexts(cur);
  const i = texts.indexOf('▦');
  assert.deepEqual(texts.slice(i, i + 3), ['▦', '', ''], `새 표 뒤 빈 문단 2 — ${JSON.stringify(texts.slice(0, 6))}`);
});

test('그림: 번호 캡션 그림 3개 가운데 다수(오른쪽 캡션)를 새 그림이 따른다 — 그림 + 캡션이 본문 폭 안 · 영수증', { timeout: 60000 }, async (t) => {
  const { makePng } = await import('./helpers/image.mjs');
  const png = makePng(400, 200);
  const doc = await objectConvDoc([]);
  for (let k = 0; k < 3; k++) doc.insertPictureAfter(0, k, { data: png, caption: `자료 그림 ${"가나다"[k]}`, widthMm: 150 }, { author: '시험' });
  doc.acceptAll();
  const refs = doc.figures().map((f) => `${f.ref}#${f.n}`);
  for (const r of refs.slice(0, 2)) doc.setFigureCaption(r, { side: 'RIGHT', align: 'CENTER' });
  const c = objectConventions(doc);
  assert.deepEqual(c.figures.caption.items.map((x) => [x.value, x.count]), [['RIGHT:CENTER', 2], ['BOTTOM', 1]]);
  const { store, service, docId, rid } = await setup(t, Promise.resolve(doc));
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'figure', after: 's0/p0', svg: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#336"/></svg>', caption: '새 그림' }] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  assert.match(JSON.stringify(out.notes), /ops\[0\] figure: 이 문서의 그림 3개 가운데 2개와 같게 — 캡션 오른쪽 가운데/);
  await applyAll(service, docId);
  const after = (await store.doc(docId)).figures({ captionPlace: true });
  const f = after.find((x) => x.caption?.text.includes('새 그림'));
  assert.equal(`${f.caption.side}/${f.caption.align}`, 'RIGHT/CENTER');
  assert.ok(f.width + 850 + 8503 <= 42519, `새 그림 ${f.width} + 캡션이 본문 폭 안`);
});

for (const track of ['final', 'tracked']) {
  test(`빈 문단은 개체 제안 안에(${track === 'final' ? '고친 글만' : '변경 추적으로'}): 제안 수는 개체 수 그대로, 반영하면 함께 들어가고 되돌리면·거절하면 함께 빠진다`, { timeout: 120000 }, async (t) => {
    const { store, service, docId, rid } = await setup(t);
    if (track === 'tracked') await service.patchSettings(docId, { track: 'tracked' }, user);
    const before = bodyTexts(await store.doc(docId));
    const out = await service.agentEdit(docId, { rid, ops: [
      { op: 'insert', after: 's0/p0', text: '새 설명 문단' },
      { op: 'table', after: 's0/p0', rows: [['구분', '값'], ['새 항목', '1']], caption: '새 자료' },
      { op: 'insert', after: 's0/p0', text: '표 다음 문단' },
    ] }, user, 'codex');
    assert.ok(!out.failed, JSON.stringify(out.failed));
    assert.equal(out.saved.length, 3, '빈 문단은 따로 된 넣기 제안이 아니다');
    const props = await service.listProposals(docId);
    const tp = props.find((p) => p.type === 'table');
    assert.equal(tp.table.blanks?.after?.length, 2);
    // 거절(반영 전): 표와 그 빈 문단 모두 들어가지 않는다
    await service.rejectProposal(docId, tp.pid, user);
    await applyAll(service, docId);
    const i0 = before.indexOf(before[0]);
    let texts = bodyTexts(await store.doc(docId));
    assert.deepEqual(texts.slice(i0, i0 + 3), [before[0], '새 설명 문단', '표 다음 문단'], '거절하면 빈 문단도 없다');
    // 다시 열어 반영: 표 뒤 빈 문단 2 → 되돌리면 함께 빠진다
    await service.reopenProposal(docId, tp.pid, user);
    await service.applyProposal(docId, tp.pid, user);
    texts = bodyTexts(await store.doc(docId));
    assert.deepEqual(texts.slice(i0, i0 + 6), [before[0], '새 설명 문단', '▦', '', '', '표 다음 문단']);
    const applied = (await service.listProposals(docId)).find((p) => p.pid === tp.pid);
    assert.equal(applied.extraRefs?.length, 2, '더한 빈 문단 = 덧붙인 문단');
    await service.undoProposal(docId, tp.pid, user);
    texts = bodyTexts(await store.doc(docId));
    assert.deepEqual(texts.slice(i0, i0 + 3), [before[0], '새 설명 문단', '표 다음 문단'], '되돌리면 빈 문단도 함께 빠진다');
    assert.equal(texts.length, before.length + 2);
  });
}

test('그림 캡션 자리: 지정된 기관 서식 skill 의 관찰을 엔진에 넘긴다(문서 다수와 다를 때 skill 쪽)', { timeout: 60000 }, async (t) => {
  const { makePng } = await import('./helpers/image.mjs');
  const { objectDefaultsOps } = await import('../server/object-defaults.js');
  const { parseOps } = await import('../server/mcp2/ops.js');
  const png = makePng(400, 200);
  const doc = await objectConvDoc([]);
  for (let k = 0; k < 3; k++) doc.insertPictureAfter(0, k, { data: png, caption: `자료 그림 ${"가나다"[k]}`, widthMm: 150 }, { author: '시험' });
  doc.acceptAll();
  // 문서 다수 = 아래 캡션(3개 모두), skill 관찰 = 왼쪽 가운데
  const skill = { name: '가상 그림 서식', table: null, figure: { of: 4, count: 4, agree: true, caption: { side: 'LEFT', align: 'CENTER' }, number_form: '[그림 #]', blank_before: null, blank_after: null } };
  const parsed = parseOps([{ op: 'figure', after: 's0/p0', svg: '<svg/>', caption: '새 그림' }]);
  const notes = objectDefaultsOps(doc, parsed.ok, { skill });
  assert.match(JSON.stringify(notes), /기관 서식 「가상 그림 서식」 예시의 그림 4개 가운데 4개와 같게 — 캡션 왼쪽 가운데/);
  assert.deepEqual(parsed.ok[0].op._objectDefaults.conv, { caption: { side: 'LEFT', align: 'CENTER' } });
  const res = doc.insertPictureAfter(0, 0, { data: png, caption: '새 그림', widthMm: 150, conv: parsed.ok[0].op._objectDefaults.conv }, { author: '시험' });
  const f = doc.figures({ captionPlace: true }).find((x) => x.ref === res.ref);
  assert.equal(`${f.caption.side}/${f.caption.align}`, 'LEFT/CENTER');
  assert.ok(f.width + 850 + 8503 <= 42519, `새 그림 ${f.width} + 옆 캡션이 본문 폭 안`);
});
