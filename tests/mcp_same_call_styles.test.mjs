// [hwpx-cowork] 2026-12-22 같은 호출의 styles 가 더할 스타일을 새 글·바꾸는 글(insert·replace·칸 안 넣기·글 일부 서식)에 쓰기 — 번호는 반영할 때 이름으로 찾는다
// (server/mcp2/ops.js styleOf · server/service.js _bindLateStyle). 예전에는 호출 전체가 '스타일이 문서에 없습니다'로 거절돼 AI 가 스타일 정의를 버리고 다시 냈다
// (운영 12-15~12-21 호출 7번). 문서는 모두 시험이 만든 가상 글이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { styleDefinitions, defineStyle, formattingCatalog } from '../engine/formatting.js';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const load = (bytes) => new HwpxDoc(containerFromBytesSync(Buffer.from(bytes)));
/** 가상 글 몇 문단(표 하나 포함)이 든 문서 */
function sample({ style = null } = {}) {
  const doc = load(fs.readFileSync(BLANK));
  ['첫 문단입니다', '둘째 문단입니다', '셋째 문단입니다'].forEach((t, i) => doc.insertParagraphAfter(0, i, t, { author: '시험' }));
  doc.insertTableAfter(0, 3, { rows: [['항목', '내용'], ['가', '나']], headerRows: 1 }, { author: '시험' });
  doc.acceptAll();
  if (style) defineStyle(doc, style);
  return docBytesSync(doc);
}
const define = (name, char, extra = {}) => ({ op: 'styles', define: [{ name, char, ...extra }] });
const ROLE = '가상 역할 제목';

let srv; let m; let A;
test.before(async () => { srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, verify: { pages: { enabled: true } } } }); m = await connectV3(srv, 'a'); A = srv.api('a'); });
test.after(async () => { await m?.close(); await srv?.stop(); });

const open = async (bytes, name = '시험 문서.hwpx') => { const d = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(bytes), name); return { id: d.id, D: `/api/docs/${d.id}` }; };
const ask = async ({ id, D }) => { const rid = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: { scope: 'document' }, instruction: '스타일을 정해 써 줘' } })).request.rid; await m.task(id, rid); return rid; };
const now = async (D) => load((await A.res(`${D}/file?kind=working`)).data);
const pending = async (D) => (await A(`${D}/proposals`)).filter((p) => p.status === 'pending').sort((a, b) => a.pid - b.pid);
const applyAll = (D, rid) => A(`${D}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
/** 그 글이 든 문단의 [스타일 이름, 글자 크기, 굵게] */
const look = (doc, text) => {
  const refs = [...doc.sections.flatMap((s) => s.bodyParas.map((p) => p.ref)), ...doc.tables().flatMap((t) => t.cells.flatMap((c) => c.refs))];
  const ref = refs.find((r) => doc.text(r, 'final').includes(text)); assert.ok(ref, `글 「${text}」 이 문서에 있다`);
  const f = doc.inspectFormatting(ref); const at = [...f.text].join('').indexOf(text);
  const run = f.runs.find((r) => at >= r.start && at < r.end) || f.runs[0];
  return [styleDefinitions(doc).find((s) => s.id === String(f.styleId))?.name, run?.char?.sizePt, !!run?.char?.bold];
};

test('① 스타일 정의와 그 스타일로 쓰는 새 글을 한 호출에: 시험 반영·저장·[모두 반영]', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const ops = [define(ROLE, { sizePt: 17, bold: true }), { op: 'insert', after: 's0/p1', paragraphs: [{ text: '새 제목 글', style: ROLE }, { text: '새 본문 글' }] }];
  const dry = await m.edit(d.id, ops, { rid, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.pages?.apply_failed?.length, JSON.stringify(dry).slice(0, 600));
  const saved = await m.call('edit', { doc_id: d.id, request_id: rid, dry_run_id: dry.dry_run_id });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 600));
  const list = await pending(d.D);
  const styles = list.find((p) => p.type === 'page_layout'); const title = list.find((p) => p.text === '새 제목 글');
  assert.ok(styles.pid < title.pid, '스타일 제안이 앞 번호다([모두 반영]은 번호 차례)');
  assert.equal(title.format?.styleName, ROLE, '카드에는 아직 번호가 없는 스타일을 이름으로 보인다'); assert.equal(title.format?.styleId, undefined);
  // 하나씩 반영: 스타일 제안이 아직 대기면 문서를 건드리지 않고 알린다
  const early = await A.res(`${d.D}/proposals/${title.pid}/apply`, { method: 'POST', body: {} });
  assert.equal(early.status, 409); assert.equal(early.data.error, 'STYLE_WAITING'); assert.match(early.data.message, new RegExp(`#${styles.pid}`));
  await applyAll(d.D, rid);
  const doc = await now(d.D);
  assert.deepEqual(look(doc, '새 제목 글'), [ROLE, 17, true]);
  assert.equal((await A(`${d.D}/proposals`)).filter((p) => p.status !== 'applied').length, 0);
});

test('② 넣기를 정의보다 먼저 적어도 스타일 제안이 앞에 놓인다 · apply_now 정의', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '먼저 적은 글', style: ROLE }] }, define(ROLE, { sizePt: 15 })], { rid });
  const list = await pending(d.D);
  assert.deepEqual(list.map((p) => p.type), ['page_layout', 'insert']);
  await applyAll(d.D, rid);
  assert.deepEqual(look(await now(d.D), '먼저 적은 글'), [ROLE, 15, false]);

  const e = await open(sample()); const rid2 = await ask(e);
  const r = await m.edit(e.id, [{ ...define(ROLE, { sizePt: 14 }), apply_now: true }, { op: 'insert', after: 's0/p1', paragraphs: [{ text: '바로 들인 스타일 글', style: ROLE }] }], { rid: rid2 });
  assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 500));
  const left = await pending(e.D);
  assert.deepEqual(left.map((p) => p.type), ['insert'], '정의는 바로 반영됐다'); assert.ok(left[0].format?.styleId, '이미 문서에 있는 스타일이라 번호로 적는다');
});

test('③ 바꾸는 글·칸 안 새 문단·글 일부 서식·부호를 든 새 문단도 같은 호출의 스타일을 쓴다', { timeout: 180000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const key = (await now(d.D)).tables()[0]; const cell = key.cells.find((c) => c.row === 1 && c.col === 1);
  const ops = [
    { op: 'styles', define: [{ name: ROLE, char: { sizePt: 17, bold: true } }, { name: '가상 강조', type: 'CHAR', char: { bold: true, sizePt: 21 } }] },
    { op: 'replace', at: 's0/p1', find: '', with: '바꾼 첫 문단', whole: true, style: ROLE },
    { op: 'insert', after: cell.refs[0], paragraphs: [{ text: '칸 안 새 글', style: ROLE }] },
    { op: 'format', at: 's0/p2', find: '둘째', style: '가상 강조' },
    { op: 'insert', after: 's0/p3', paragraphs: [{ text: '부호 든 새 글', style: ROLE, codes: [{ kind: 'bookmark', name: '가상표시' }] }] },
  ];
  const dry = await m.edit(d.id, ops, { rid, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.pages?.apply_failed?.length, JSON.stringify(dry).slice(0, 900));
  const saved = await m.call('edit', { doc_id: d.id, request_id: rid, dry_run_id: dry.dry_run_id });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 900));
  await applyAll(d.D, rid);
  const bad = (await A(`${d.D}/proposals`)).filter((p) => p.status !== 'applied');
  assert.equal(bad.length, 0, JSON.stringify(bad).slice(0, 600));
  const doc = await now(d.D);
  assert.deepEqual(look(doc, '바꾼 첫 문단'), [ROLE, 17, true]);
  assert.deepEqual(look(doc, '칸 안 새 글'), [ROLE, 17, true]);
  assert.deepEqual(look(doc, '둘째').slice(1), [21, true]);
  assert.deepEqual(look(doc, '부호 든 새 글'), [ROLE, 17, true]);
});

test('④ 스타일 제안을 거절하면 스타일 없이 넣고 알린다 · 되돌렸다 다시 반영하면 이름으로 다시 찾는다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [define(ROLE, { sizePt: 17 }), { op: 'insert', after: 's0/p1', paragraphs: [{ text: '거절 뒤 글', style: ROLE }] }], { rid });
  const [styles, ins] = await pending(d.D);
  await A(`${d.D}/proposals/${styles.pid}/reject`, { method: 'POST', body: {} });
  await A(`${d.D}/proposals/${ins.pid}/apply`, { method: 'POST', body: {} });
  let p = (await A(`${d.D}/proposals`)).find((x) => x.pid === ins.pid);
  assert.equal(p.status, 'applied'); assert.match(p.applyNote?.text || '', /스타일 없이 반영했습니다/);
  // 스타일 제안을 다시 열어 반영한 뒤 글을 되돌리고 다시 반영하면 이제 그 스타일로 들어간다
  await A(`${d.D}/proposals/${ins.pid}/undo`, { method: 'POST', body: {} });
  await A(`${d.D}/proposals/${styles.pid}/reopen`, { method: 'POST', body: {} }); await A(`${d.D}/proposals/${styles.pid}/apply`, { method: 'POST', body: {} });
  await A(`${d.D}/proposals/${ins.pid}/reopen`, { method: 'POST', body: {} }); await A(`${d.D}/proposals/${ins.pid}/apply`, { method: 'POST', body: {} });
  p = (await A(`${d.D}/proposals`)).find((x) => x.pid === ins.pid);
  assert.equal(p.applyNote, undefined); assert.deepEqual(look(await now(d.D), '거절 뒤 글'), [ROLE, 17, false]);
});

test('⑤ 앞선 호출의 대기 스타일 제안을 다음 호출의 새 글·문단 서식이 쓴다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [define(ROLE, { sizePt: 16 })], { rid });
  const r = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '다음 호출 글', style: ROLE }] }, { op: 'format', at: 's0/p2', style: ROLE }, { op: 'format', at: 's0/p3..p3', style: ROLE }], { rid });
  assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700));
  await applyAll(d.D, rid);
  const bad = (await A(`${d.D}/proposals`)).filter((p) => p.status !== 'applied'); assert.equal(bad.length, 0, JSON.stringify(bad).slice(0, 600));
  const doc = await now(d.D);
  for (const t of ['다음 호출 글', '둘째 문단', '셋째 문단']) assert.deepEqual(look(doc, t).slice(0, 2), [ROLE, 16], t);
});

/** 역할 스타일이 sizePt 인 가상 서식을 첨부하고 그 번호 */
const attachStyle = async (d, sizePt) => {
  const res = await fetch(`${srv.base}${d.D}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('가상 서식.hwpx') }, body: Buffer.from(sample({ style: { name: ROLE, format: { char: { sizePt } } } })) });
  const aid = (await res.json()).aid; assert.ok(aid, '서식 원본 첨부'); return aid;
};

test('⑥ 같은 이름을 새 값으로 바꿔 들이는 import 와 한 호출이면 새 스타일로 들어간다(문서의 옛 스타일은 「…_이전」)', { timeout: 120000 }, async () => {
  const d = await open(sample({ style: { name: ROLE, format: { char: { sizePt: 11 } } } })); const rid = await ask(d);
  const aid = await attachStyle(d, 19);
  const r = await m.edit(d.id, [{ op: 'styles', import: { attachment_id: aid, only: [ROLE], replace: true } }, { op: 'insert', after: 's0/p1', paragraphs: [{ text: '새 값으로 쓴 글', style: ROLE }] }], { rid });
  assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700));
  await applyAll(d.D, rid);
  const doc = await now(d.D);
  assert.deepEqual(look(doc, '새 값으로 쓴 글').slice(0, 2), [ROLE, 19]);
  assert.ok(formattingCatalog(doc).styles.some((s) => s.name === `${ROLE}_이전`), '문서의 옛 스타일은 이름을 바꿔 남는다');
});

test('⑦ 어디에도 없는 스타일은 전처럼 거절하고 같은 호출로 정의하는 길을 알린다', { timeout: 60000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const r = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '글', style: '없는 스타일' }] }], { rid });
  assert.equal(r.saved?.length || 0, 0); assert.match(r.failed[0].error, /「없는 스타일」 이 문서에 없습니다/); assert.match(r.failed[0].error, /같은 호출의 insert·replace·format 이 그 이름을 style 로 쓸 수 있다/);
});

test('⑧ 다른 구조 op 와 한 묶음이면 스타일 정의만 앞에 두고 넣은 글의 차례는 그대로다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const ops = [
    { op: 'insert', after: 's0/p1', paragraphs: [{ text: '차례 하나', style: ROLE }] },
    { op: 'insert', after: 's0/p1', paragraphs: [{ text: '차례 둘 부호', codes: [{ kind: 'bookmark', name: '가상표시' }] }] },
    { op: 'insert', after: 's0/p1', paragraphs: [{ text: '차례 셋' }] },
    define(ROLE, { sizePt: 18 }),
  ];
  const dry = await m.edit(d.id, ops, { rid, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.pages?.apply_failed?.length, JSON.stringify(dry).slice(0, 700));
  const saved = await m.call('edit', { doc_id: d.id, request_id: rid, dry_run_id: dry.dry_run_id });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 700));
  const first = (await pending(d.D))[0]; assert.equal(first.type, 'page_layout'); assert.match((first.pageLayout?.labels || []).join(' '), new RegExp(ROLE));
  await applyAll(d.D, rid);
  const doc = await now(d.D); const texts = doc.sections[0].bodyParas.map((p) => doc.text(p.ref, 'final')).filter((t) => t.startsWith('차례 '));
  assert.deepEqual(texts, ['차례 하나', '차례 둘 부호', '차례 셋']); assert.deepEqual(look(doc, '차례 하나').slice(0, 2), [ROLE, 18]);
});

test('⑨ 앞선 호출의 대기 스타일로 문단 서식·새 글을 dry_run 해도 미리 보기가 멈추지 않는다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [define(ROLE, { sizePt: 16 })], { rid });
  const ops = [{ op: 'format', at: 's0/p2..p3', style: ROLE }, { op: 'insert', after: 's0/p1', paragraphs: [{ text: '미리 본 글', style: ROLE }] }];
  const dry = await m.edit(d.id, ops, { rid, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.pages?.apply_failed?.length, JSON.stringify(dry).slice(0, 700)); assert.ok(dry.structure?.labels?.length, `구조 미리 보기도 나온다: ${JSON.stringify(dry).slice(0, 900)}`);
  await m.call('edit', { doc_id: d.id, request_id: rid, dry_run_id: dry.dry_run_id }); await applyAll(d.D, rid);
  const doc = await now(d.D); for (const t of ['미리 본 글', '둘째 문단', '셋째 문단']) assert.deepEqual(look(doc, t).slice(0, 2), [ROLE, 16], t);
});

test('⑩ 서식 묶음(bundle)·메모 글·요청 전체 되돌리기', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const r = await m.call('edit', { doc_id: d.id, request_id: rid, bundle: 'format', ops: [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '묶음 글', style: ROLE }] }, define(ROLE, { sizePt: 13 })] });
  assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700));
  const list = await pending(d.D); const ins = list.find((p) => p.type === 'insert');
  await A(`${d.D}/proposals/${ins.pid}/apply`, { method: 'POST', body: {} });   // 묶음은 하나를 눌러도 모두 반영된다
  let doc = await now(d.D); assert.deepEqual(look(doc, '묶음 글').slice(0, 2), [ROLE, 13]);
  const memo = (await A(`${d.D}/requests`)).find?.((x) => x.rid === rid); void memo;
  await A(`${d.D}/requests/${rid}/undo`, { method: 'POST', body: {} });
  doc = await now(d.D); assert.ok(!styleDefinitions(doc).some((s) => s.name === ROLE), '묶음을 되돌리면 스타일도 없다');
  const p = (await A(`${d.D}/proposals`)).find((x) => x.pid === ins.pid); assert.equal(p.format?.styleId, undefined, '되돌린 제안에 옛 번호가 남지 않는다'); assert.equal(p.format?.styleName, ROLE);
  await applyAll(d.D, rid); assert.deepEqual(look(await now(d.D), '묶음 글').slice(0, 2), [ROLE, 13]);
});

test('⑪ 앞선 호출의 대기 import 가 같은 이름을 새 값으로 바꿔 들여도 다음 호출의 새 글은 그 이름의 새 스타일로 들어간다', { timeout: 120000 }, async () => {
  const d = await open(sample({ style: { name: ROLE, format: { char: { sizePt: 11 } } } })); const rid = await ask(d); const aid = await attachStyle(d, 21);
  const one = await m.edit(d.id, [{ op: 'styles', import: { attachment_id: aid, only: [ROLE], replace: true } }], { rid }); assert.ok(!one.failed?.length, JSON.stringify(one).slice(0, 500));
  const two = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '나중 호출의 글', style: ROLE }] }], { rid }); assert.ok(!two.failed?.length, JSON.stringify(two).slice(0, 500));
  await applyAll(d.D, rid);
  assert.deepEqual(look(await now(d.D), '나중 호출의 글').slice(0, 2), [ROLE, 21]);
});

test('⑫ 글 일부를 바꾸며 그 문단의 지금 스타일을 되풀이해도 같은 호출의 import 때문에 거절되지 않는다 · 다른 문단 스타일이면 전처럼 문단 전체에만', { timeout: 120000 }, async () => {
  const doc0 = load(sample({ style: { name: ROLE, format: { char: { sizePt: 11 } } } }));
  doc0.formatRange('s0/p2', { start: 0, end: doc0.inspectFormatting('s0/p2').length, styleId: styleDefinitions(doc0).find((x) => x.name === ROLE).id });
  const d = await open(docBytesSync(doc0)); const rid = await ask(d); const aid = await attachStyle(d, 23);
  assert.equal(look(await now(d.D), '둘째 문단')[0], ROLE, '시험 자료: 둘째 문단은 이미 그 스타일');
  const imp = { op: 'styles', import: { attachment_id: aid, only: [ROLE], replace: true } };
  const ok = await m.edit(d.id, [imp, { op: 'replace', at: 's0/p2', find: '둘째', with: '두 번째', style: ROLE }], { rid });
  assert.ok(!ok.failed?.length, JSON.stringify(ok).slice(0, 700)); assert.equal(ok.saved.length + (ok.structure ? 1 : 0), 2);
  const no = await m.edit(d.id, [{ op: 'replace', at: 's0/p3', find: '셋째', with: '세 번째', style: ROLE }], { rid });
  assert.match(JSON.stringify(no.failed || []), /문단 전체 범위를 선택하세요/);
});

test('⑬ 내 수정본에 반영(adopt-format): 스타일 제안이 대기면 알리고, 반영한 뒤에는 새 글·바꾼 글·글 일부 서식이 그 스타일로 병합된다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const r = await m.edit(d.id, [{ op: 'styles', define: [{ name: ROLE, char: { sizePt: 16, bold: true } }, { name: '가상 강조 글자', type: 'CHAR', char: { sizePt: 12, italic: true } }] },
    { op: 'replace', at: 's0/p1', whole: true, with: '수정본에서 바꾼 글', style: ROLE }, { op: 'format', at: 's0/p2', find: '둘째', style: '가상 강조 글자' },
    { op: 'insert', after: 's0/p3', paragraphs: [{ text: '수정본 새 글', style: ROLE }] }], { rid });   // 자리를 떼어 둔다(붙은 넣기·바꿈은 병합 때 짝을 놓친다 — 스타일과 무관한 예전 동작)
  assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700));
  const list = await pending(d.D); const styles = list.find((p) => p.type === 'page_layout'); const rest = list.filter((p) => p !== styles); assert.deepEqual(rest.map((p) => p.type).sort(), ['format', 'insert', 'replace']);
  for (const p of rest) { const no = await A.res(`${d.D}/proposals/${p.pid}/adopt-format`, { method: 'POST', body: {} }); assert.equal(no.status, 409, JSON.stringify(no.data)); assert.match(JSON.stringify(no.data), /STYLE_WAITING/); }
  await A(`${d.D}/proposals/${styles.pid}/apply`, { method: 'POST', body: {} });
  let cid = null; for (const p of rest) cid = (await A(`${d.D}/proposals/${p.pid}/adopt-format`, { method: 'POST', body: {} })).cr.cid;
  const merged = await A(`${d.D}/change-requests/${cid}/merge`, { method: 'POST' });
  assert.deepEqual([...merged.report.adopted.applied].sort((a, b) => a - b), rest.map((p) => p.pid).sort((a, b) => a - b));
  const doc = await now(d.D);
  assert.deepEqual(look(doc, '수정본 새 글'), [ROLE, 16, true]); assert.deepEqual(look(doc, '수정본에서 바꾼 글'), [ROLE, 16, true]);
  const part = doc.inspectFormatting('s0/p2'); assert.equal(part.text.slice(0, 2), '둘째'); assert.equal(part.runs[0].char.italic, true); assert.equal(part.runs.at(-1).char.italic, false);
});

/** 그 제안을 하나씩 반영 */
const applyOne = (D, pid) => A.res(`${D}/proposals/${pid}/apply`, { method: 'POST', body: {} });
/** 보통 넣기·칸 안 넣기·부호를 든 넣기를 한 호출에 */
const threeInserts = (cell, tag) => [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: `${tag} 보통 글`, style: ROLE }] }, { op: 'insert', after: cell, paragraphs: [{ text: `${tag} 칸 글`, style: ROLE }] },
  { op: 'insert', after: 's0/p2', paragraphs: [{ text: `${tag} 부호 글`, style: ROLE, codes: [{ kind: 'bookmark', name: '가상표시' }] }] }];
const cellRef = async (D) => (await now(D)).tables()[0].cells.find((c) => c.row === 1 && c.col === 1).refs[0];

test('⑭ 스타일 제안을 거절하면 보통 글·칸 안 글·부호를 든 글이 모두 스타일 없이 들어가고 알린다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  const r = await m.edit(d.id, [define(ROLE, { sizePt: 17 }), ...threeInserts(await cellRef(d.D), '거절')], { rid }); assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700));
  const [styles, ...rest] = await pending(d.D); assert.ok(styles.pageLayout.ops.every((o) => o.op === 'styles'), '정의만 따로 앞 제안이다'); assert.deepEqual(rest.map((p) => p.type).sort(), ['insert', 'page_layout', 'table_edit']);
  rest.sort((x, y) => (x.type === 'page_layout') - (y.type === 'page_layout'));   // 쪽 구성 제안은 그 뒤 다른 반영이 없을 때만 되돌린다 — 맨 나중에 반영한다
  for (const p of rest) { const no = await applyOne(d.D, p.pid); assert.equal(no.status, 409, `${p.type}: 스타일 제안이 대기인 동안`); assert.equal(no.data.error, 'STYLE_WAITING', `${p.type}: ${JSON.stringify(no.data)}`); }
  await A(`${d.D}/proposals/${styles.pid}/reject`, { method: 'POST', body: {} });
  for (const p of rest) {
    const ok = await applyOne(d.D, p.pid); assert.equal(ok.status, 200, `${p.type}: ${JSON.stringify(ok.data).slice(0, 300)}`);
    const q = (await A(`${d.D}/proposals`)).find((x) => x.pid === p.pid); assert.equal(q.status, 'applied'); assert.match(q.applyNote?.text || '', new RegExp(`「${ROLE}」 이 문서에 없어 스타일 없이 반영했습니다`), p.type);
  }
  const doc = await now(d.D); for (const t of ['거절 보통 글', '거절 칸 글', '거절 부호 글']) assert.notEqual(look(doc, t)[0], ROLE, t);
  // 제안에는 이름이 남아 있다 — 스타일 제안을 되살려 반영한 뒤 다시 반영하면 그 스타일로
  const coded = rest.find((p) => p.type === 'page_layout'); await A(`${d.D}/proposals/${coded.pid}/undo`, { method: 'POST', body: {} });
  await A(`${d.D}/proposals/${styles.pid}/reopen`, { method: 'POST', body: {} }); await A(`${d.D}/proposals/${styles.pid}/apply`, { method: 'POST', body: {} });
  await A(`${d.D}/proposals/${coded.pid}/reopen`, { method: 'POST', body: {} }); assert.equal((await applyOne(d.D, coded.pid)).status, 200);
  assert.deepEqual(look(await now(d.D), '거절 부호 글').slice(0, 2), [ROLE, 17]); assert.equal((await A(`${d.D}/proposals`)).find((x) => x.pid === coded.pid).applyNote, undefined);
});

test('⑮ 문서에 같은 이름이 있어도 새 값으로 바꿔 들일 제안이 대기면 먼저 반영하지 않는다(번호를 골라 반영할 때도) · 그 제안을 거절하면 문서의 스타일로', { timeout: 180000 }, async () => {
  const setup = async () => {
    const d = await open(sample({ style: { name: ROLE, format: { char: { sizePt: 11 } } } })); const rid = await ask(d); const aid = await attachStyle(d, 19);
    await m.edit(d.id, [{ op: 'styles', import: { attachment_id: aid, only: [ROLE], replace: true } }], { rid });
    const r = await m.edit(d.id, threeInserts(await cellRef(d.D), '새 값'), { rid }); assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700));
    const [styles, ...rest] = await pending(d.D); assert.equal(styles.type, 'page_layout'); assert.equal(rest.length, 3); return { ...d, rid, styles, rest };
  };
  const d = await setup();
  for (const p of d.rest) { const no = await applyOne(d.D, p.pid); assert.equal(no.status, 409, p.type); assert.equal(no.data.error, 'STYLE_WAITING', p.type); assert.match(no.data.message, new RegExp(`#${d.styles.pid} 이 새 값으로 들입니다`)); }
  const part = await A(`${d.D}/requests/${d.rid}/resolve`, { method: 'POST', body: { apply: d.rest.map((p) => p.pid) } });
  assert.equal(part.counts.applied, 0); assert.ok(part.results.every((x) => !x.ok && x.code === 'STYLE_WAITING'), JSON.stringify(part.results).slice(0, 400));
  assert.equal((await A(`${d.D}/requests/${d.rid}/resolve`, { method: 'POST', body: { apply: [d.styles, ...d.rest].map((p) => p.pid) } })).counts.applied, 4);
  const doc = await now(d.D); for (const t of ['새 값 보통 글', '새 값 칸 글', '새 값 부호 글']) assert.deepEqual(look(doc, t).slice(0, 2), [ROLE, 19], t);
  const e = await setup(); await A(`${e.D}/proposals/${e.styles.pid}/reject`, { method: 'POST', body: {} });
  for (const p of e.rest) assert.equal((await applyOne(e.D, p.pid)).status, 200, p.type);
  const own = await now(e.D); for (const t of ['새 값 보통 글', '새 값 칸 글', '새 값 부호 글']) assert.deepEqual(look(own, t).slice(0, 2), [ROLE, 11], t);
});

test('⑯ 요청 없는 호출: 앞선 호출의 대기 스타일을 쓰는 다음 호출의 영수증이 실패로 알리지 않고, 차례대로 하나씩 반영된다', { timeout: 120000 }, async () => {
  const d = await open(sample());
  const one = await m.edit(d.id, [define(ROLE, { sizePt: 20 })]); assert.ok(!one.failed?.length, JSON.stringify(one).slice(0, 500));
  const two = await m.edit(d.id, threeInserts(await cellRef(d.D), '요청 없이')); assert.ok(!two.failed?.length, JSON.stringify(two).slice(0, 700));
  assert.ok(!two.pages?.apply_failed?.length && !/STYLE_WAITING|실패할 제안/.test(JSON.stringify(two)), JSON.stringify(two.pages || two).slice(0, 900));
  const list = await pending(d.D); assert.equal(list.length, 4); for (const p of list) assert.equal((await applyOne(d.D, p.pid)).status, 200, `#${p.pid} ${p.type}`);
  const doc = await now(d.D); for (const t of ['요청 없이 보통 글', '요청 없이 칸 글', '요청 없이 부호 글']) assert.deepEqual(look(doc, t).slice(0, 2), [ROLE, 20], t);
});

test('⑰ [다시 검토]의 새 지시에 스타일 이름과 그 정의가 실린다', { timeout: 60000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [define(ROLE, { sizePt: 17 }), { op: 'insert', after: 's0/p1', paragraphs: [{ text: '다시 볼 글', style: ROLE }] }], { rid, done: '가상 요약' });
  const r = await A(`${d.D}/requests/${rid}/recover`, { method: 'POST', body: {} }); const text = JSON.stringify(r.request?.instruction ?? r);
  assert.match(text, /다시 볼 글/); assert.match(text, new RegExp(`style\\\\?":\\\\?"${ROLE}`)); assert.match(text, /define/); assert.match(text, /sizePt/);
});

test('⑱ 부호를 든 새 글도 기호만 다른 스타일 이름을 맞춰 쓴다 · 첨부에서 들이는 글자 스타일을 같은 호출의 글 일부에', { timeout: 120000 }, async () => {
  const mark = '\u{F0854} 가상 기호 제목'; const d = await open(sample({ style: { name: mark, format: { char: { sizePt: 14 } } } })); const rid = await ask(d);
  const r = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '기호 이름 글', style: '■ 가상 기호 제목', codes: [{ kind: 'footnote', paragraphs: [{ text: '가상 각주', style: '■ 가상 기호 제목' }] }] }] }], { rid });
  assert.ok(!r.failed?.length, JSON.stringify(r).slice(0, 700)); await applyAll(d.D, rid); assert.deepEqual(look(await now(d.D), '기호 이름 글').slice(0, 2), [mark, 14]);

  const src = load(sample()); defineStyle(src, { name: '가상 강조 글자', type: 'CHAR', format: { char: { sizePt: 22, bold: true } } });
  const res = await fetch(`${srv.base}${d.D}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('가상 글자 서식.hwpx') }, body: Buffer.from(docBytesSync(src)) });
  const aid = (await res.json()).aid; const rid2 = await ask(d);
  const q = await m.edit(d.id, [{ op: 'styles', import: { attachment_id: aid, only: ['가상 강조 글자'] } }, { op: 'format', at: 's0/p3', find: '둘째', style: '가상 강조 글자' }], { rid: rid2 });
  assert.ok(!q.failed?.length, JSON.stringify(q).slice(0, 700)); assert.equal((await pending(d.D)).find((p) => p.type === 'format').format?.styleType, 'CHAR');
  await applyAll(d.D, rid2); const f = (await now(d.D)).inspectFormatting('s0/p3'); assert.equal(f.runs[0].char.sizePt, 22); assert.notEqual(f.runs.at(-1).char.sizePt, 22, '글 일부에만');
});

test('⑲ 요청 없는 호출: 남의 대기 스타일 제안은 세지 않는다(그 이름은 아직 없는 스타일이고, 새 값 들이기도 기다리지 않는다) · 내 것이면 다른 에이전트로 냈어도 센다', { timeout: 120000 }, async (t) => {
  const d = await open(sample({ style: { name: ROLE, format: { char: { sizePt: 11 } } } })); const aid = await attachStyle(d, 19);
  await m.edit(d.id, [{ op: 'styles', import: { attachment_id: aid, only: [ROLE], replace: true } }]); await m.edit(d.id, [define('가상 다른 역할', { sizePt: 16 })]);
  const other = await connectV3(srv, 'b'); t.after(() => other.close());
  const no = await other.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '남이 쓴 글', style: '가상 다른 역할' }] }]); assert.match(no.failed?.[0]?.error || '', /「가상 다른 역할」 이 문서에 없습니다/);
  const ok = await other.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '남이 쓴 글', style: ROLE }] }]); assert.ok(!ok.failed?.length, JSON.stringify(ok).slice(0, 500));
  const theirs = (await pending(d.D)).find((p) => p.text === '남이 쓴 글'); assert.ok(theirs.format?.styleId, '문서에 있는 스타일의 번호'); assert.equal((await applyOne(d.D, theirs.pid)).status, 200);
  assert.deepEqual(look(await now(d.D), '남이 쓴 글').slice(0, 2), [ROLE, 11]);
  const mine = await connectV3(srv, 'a', { agent: '다른 에이전트' }); t.after(() => mine.close());
  const own = await mine.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '내가 쓴 글', style: '가상 다른 역할' }] }]); assert.ok(!own.failed?.length && !own.pages?.apply_failed?.length, JSON.stringify(own).slice(0, 500));
  const wait = await applyOne(d.D, (await pending(d.D)).find((p) => p.text === '내가 쓴 글').pid); assert.equal(wait.status, 409); assert.match(wait.data.message, /그 제안을 먼저 반영하세요\(그 제안이 반영되지 않으면 거절하세요\)$/, '요청 없는 제안에는 [모두 반영] 단추가 없다');
  // dry_run 사본을 다시 짓는 길은 에이전트 이름 없이 흉내 낸다 — 그래도 내 대기 제안을 찾는다
  const dry = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '미리 볼 글', style: '가상 다른 역할' }] }], { dryRun: true }); assert.ok(!dry.failed?.length, JSON.stringify(dry).slice(0, 500));
  const view = await m.call('read', { doc_id: d.id, view: 'text', dry_run_id: dry.dry_run_id }); assert.match(JSON.stringify(view), /미리 볼 글/);
});

test('⑳ 내 수정본에 반영: 스타일 제안을 거절한 뒤면 스타일 없이 병합되고 카드에 알린다 · 카드의 서식을 그대로 돌려보내는 고치기도 받는다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [define(ROLE, { sizePt: 17 }), { op: 'insert', after: 's0/p1', paragraphs: [{ text: '수정본 거절 글', style: ROLE }] }], { rid });
  const [styles, ins] = await pending(d.D);
  await A(`${d.D}/proposals/${ins.pid}`, { method: 'PATCH', body: { format: ins.format, reason: '이유만 고침' } }); const same = (await pending(d.D)).find((p) => p.pid === ins.pid); assert.equal(same.format?.styleName, ROLE, '스타일 이름은 그대로다'); assert.equal(same.reason, '이유만 고침');
  await A(`${d.D}/proposals/${styles.pid}/reject`, { method: 'POST', body: {} });
  const cid = (await A(`${d.D}/proposals/${ins.pid}/adopt-format`, { method: 'POST', body: {} })).cr.cid;
  const merged = await A(`${d.D}/change-requests/${cid}/merge`, { method: 'POST' }); assert.deepEqual(merged.report.adopted.applied, [ins.pid]);
  const p = (await A(`${d.D}/proposals`)).find((x) => x.pid === ins.pid); assert.equal(p.status, 'applied'); assert.match(p.applyNote?.text || '', new RegExp(`「${ROLE}」 이 문서에 없어 스타일 없이 반영했습니다`));
  assert.notEqual(look(await now(d.D), '수정본 거절 글')[0], ROLE);
});

test('㉑ 자리를 잃은 글의 [새 문단으로 넣기]: 스타일 제안이 대기면 문서를 건드리지 않고 알리고, 반영한 뒤에는 그 스타일로 들어간다', { timeout: 120000 }, async () => {
  const d = await open(sample()); const rid = await ask(d);
  await m.edit(d.id, [define(ROLE, { sizePt: 17 }), { op: 'insert', after: 's0/p2', paragraphs: [{ text: '자리 잃은 글', style: ROLE }] }], { rid });
  const [styles, ins] = await pending(d.D); await m.edit(d.id, [{ op: 'delete_paragraphs', at: 's0/p2' }]);
  const del = (await pending(d.D)).find((p) => p.pid !== styles.pid && p.pid !== ins.pid); assert.equal((await applyOne(d.D, del.pid)).status, 200);
  const act = (a) => A.res(`${d.D}/proposals/${ins.pid}/${a}`, { method: 'POST', body: {} }); const one = async () => (await A(`${d.D}/proposals`)).find((x) => x.pid === ins.pid);
  assert.equal((await one()).lost, true, '넣을 자리의 문단이 지워졌다');
  const count = (await now(d.D)).sections[0].bodyParas.length; const early = await act('reinsert'); assert.equal(early.status, 409); assert.equal(early.data.error, 'STYLE_WAITING');
  assert.equal((await now(d.D)).sections[0].bodyParas.length, count); assert.equal((await one()).lost, true, '막힌 제안은 그대로 남는다');
  assert.equal((await applyOne(d.D, styles.pid)).status, 200); const ok = await act('reinsert'); assert.equal(ok.status, 200, JSON.stringify(ok.data).slice(0, 300));
  assert.deepEqual(look(await now(d.D), '자리 잃은 글').slice(0, 2), [ROLE, 17]);
});
