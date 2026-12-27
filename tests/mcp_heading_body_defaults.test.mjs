// [hwpx-cowork] 2026-12-25(6) 사용자 물음 '고치지 못한 것·서식을 강제하는 것은 없나'에 답하며 고친 다섯 가지(4·5차 운영 실험 기록에서 셈):
//  ① 제목 뒤에 스타일 없이 넣은 문단 — 앞 문단(제목)의 스타일을 물려받지 않는다: 그 문서에서 제목 바로 뒤 글 문단이 주로 쓰는 스타일, 없으면 바탕글
//     (2차 실험 E2 — 본문 33문단이 '&본문 1.'·'&본문1)' 이 됐다). 제목이 아닌 문단 뒤는 전처럼 앞 문단 꼴을 잇는다
//  ② (없앰 — 12-25 사용자 결정: 제목에 '다음 문단과 함께'를 켜지 않는다. 지금 모습의 시험은 tests/last_page_alone.test.mjs)
//  ③ 서식 점검: 흐름 설정(다음 문단과 함께 등)만 다른 문단 모양은 '스타일과 다른 꼴'로 세지 않는다 · 그림 번호로 세는 표(도식)는 자료 표의 다수와 견주지 않는다
//  ④ 저장해 둔 dry_run 의 그림 원본을 patch 로 바꾸면 옛 미리보기에서 가져온 폭은 걷는다(새 그림의 폭) — AI 가 직접 적은 폭은 남는다(사용자 지시 '그림 크기를 강제하지 않는다')
//  ⑤ 보통 구역 나눔의 이름표에도 그 문단의 글 — 주소만으로는 어느 문단 앞인지 보이지 않았다
//   node --test tests/mcp_heading_body_defaults.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { formatCheck } from '../server/format-check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
const BOX = '&\u{F02EA}';   // 표준서식 본문 ■ 스타일 이름('&' + 사설 영역 글자)

function setup(t, { pages = false } = {}) {
  setAgencySkill(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-headbody-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '보고서를 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const pending = (store, docId) => store.readMeta(docId).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
async function applyAll(store, service, docId) { for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); } }
async function edit(store, service, docId, rid, ops) {
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  await applyAll(store, service, docId);
  return out;
}
/** 본문 문단마다 { style(이름), paraPr, text } */
async function rows(store, docId) {
  const doc = await store.doc(docId); const h = doc.header.xml; const sec = doc.sections[0];
  const names = new Map([...h.matchAll(/<hh:style\b[^>]*>/g)].map((m) => [/\bid="(\d+)"/.exec(m[0])[1], /\bname="([^"]*)"/.exec(m[0])[1].replace(/&amp;/g, '&')]));
  return sec.bodyParas.map((p, i) => {
    const tag = sec.xml.slice(p.start, sec.xml.indexOf('>', p.start) + 1); const paraPr = /paraPrIDRef="(\d+)"/.exec(tag)[1];
    return { i, style: names.get(/styleIDRef="(\d+)"/.exec(tag)[1]), paraPr, text: doc.text(`s0/p${i}`, 'final') };
  });
}
const byText = (list, text) => list.find((r) => r.text === text);

test('① 제목 뒤에 스타일 없이 넣은 문단은 제목 스타일을 물려받지 않는다 — 본보기가 없으면 바탕글, 준 스타일은 그대로', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const out = await edit(store, service, docId, rid, [{ op: 'insert', after: 's0/p0', paragraphs: [
    { text: '시험 보고서', style: '&본문제목' }, { text: '보고서의 머리말 문장입니다.' },
    { text: '1. 서론', style: '&본문 1.' }, { text: '서론의 본문 첫 문단입니다.' }, { text: '서론의 본문 둘째 문단입니다.' },
    { text: '1) 배경', style: '&본문1)' }, { text: '', }, { text: '배경의 본문입니다.' },
    { text: '2) 목적', style: '&본문1)' }, { text: '목적 본문 — 절 제목 스타일을 일부러 준 문단', style: '&본문1)' },
    { text: '항목 하나', style: BOX }, { text: '항목 둘(스타일 없음 — 앞 본문 항목의 꼴을 잇는다)' }] }]);
  const list = await rows(store, docId);
  assert.equal(byText(list, '보고서의 머리말 문장입니다.').style, '바탕글', '문서 제목 뒤');
  assert.equal(byText(list, '서론의 본문 첫 문단입니다.').style, '바탕글', '장 제목 뒤');
  assert.equal(byText(list, '서론의 본문 둘째 문단입니다.').style, '바탕글', '그 뒤 문단은 앞 문단(바탕글)을 잇는다');
  assert.equal(byText(list, '배경의 본문입니다.').style, '바탕글', '절 제목 뒤(빈 줄 하나를 건너서도)');
  assert.equal(byText(list, '목적 본문 — 절 제목 스타일을 일부러 준 문단').style, '&본문1)', 'AI 가 준 스타일은 바꾸지 않는다');
  assert.equal(byText(list, '항목 둘(스타일 없음 — 앞 본문 항목의 꼴을 잇는다)').style, BOX, '제목이 아닌 문단 뒤는 전처럼 앞 문단 꼴');
  assert.equal(byText(list, '1. 서론').style, '&본문 1.'); assert.equal(byText(list, '1) 배경').style, '&본문1)');
  // 서버가 고른 기본은 영수증 한 줄로 알린다(제목 바로 뒤의 스타일 없는 문단 — 문서 제목·장 제목·절 제목 뒤 세 곳, 그 뒤를 잇는 문단은 세지 않는다)
  assert.match(JSON.stringify(out.notes || []), /ops\[0\] insert: paragraphs\[1\] 등 3곳 — 제목\(「&본문제목」\) 바로 뒤의 스타일 없는 문단은 제목 꼴을 잇는 대신 이 문서의 본문 꼴/, JSON.stringify(out.notes));
  // 제목 뒤가 아니면 알릴 것이 없다
  const quiet = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'insert', after: `s0/p${byText(list, '항목 하나').i}`, text: '항목 뒤에 넣는 문단' }] }, user, AGENT);
  assert.doesNotMatch(JSON.stringify(quiet.notes || []), /제목 꼴을 잇는 대신/);
});

test('① 이 문서에서 제목 바로 뒤 글이 주로 쓰는 스타일이 있으면(관찰 2개 이상·절반 넘게) 그 스타일 — 문서의 첫 본문 수준을 본뜬다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const chapter = (n) => [{ text: `${n}. 장 제목 ${n}`, style: '&본문 1.' }, { text: `장 ${n} 의 첫 항목`, style: BOX }, { text: `장 ${n} 의 둘째 항목`, style: BOX }];
  // 본보기 하나로는 관례가 아니다(바탕글) — 새 표·그림의 개체 관례와 같은 기준(관찰 2개 이상·절반 넘게)
  await edit(store, service, docId, rid, [{ op: 'insert', after: 's0/p0', paragraphs: [...chapter(1), { text: '2. 장 제목 2', style: '&본문 1.' }, { text: '본보기가 하나뿐일 때의 스타일 없는 문단' }] }]);
  assert.equal(byText(await rows(store, docId), '본보기가 하나뿐일 때의 스타일 없는 문단').style, '바탕글');
  // 그 바탕글 문단까지 본보기는 ■ 하나·바탕글 하나(절반을 넘는 쪽이 없다) → 장 셋을 더해 ■ 넷이 되면 다수
  let last = (await rows(store, docId)).at(-1).i;
  await edit(store, service, docId, rid, [{ op: 'insert', after: `s0/p${last}`, paragraphs: [...chapter(3), ...chapter(4), ...chapter(5)] }]);
  // 뒤 호출: 새 장을 넣으며 본문에는 스타일을 주지 않는다
  last = (await rows(store, docId)).at(-1).i;
  await edit(store, service, docId, rid, [{ op: 'insert', after: `s0/p${last}`, paragraphs: [{ text: '6. 장 제목 6', style: '&본문 1.' }, { text: '장 6 의 스타일 없는 문단' }] }]);
  const list = await rows(store, docId);
  assert.equal(byText(list, '장 6 의 스타일 없는 문단').style, BOX, '제목 뒤 글 문단 다섯 가운데 넷이 ■ 스타일 — 그 꼴을 본뜬다');
  // 지금 문서에 있는 제목 문단 뒤에 한 문단만 넣는 꼴(text 하나)도 같다
  // 본보기는 같은 스타일의 제목끼리 센다 — 한 번뿐인 문서 제목 뒤에 넣는 부제 줄은 장 아래 항목의 꼴(■)을 받지 않는다
  const top = (await rows(store, docId))[0].i;
  await edit(store, service, docId, rid, [{ op: 'insert', after: `s0/p${top}`, paragraphs: [{ text: '문서 제목', style: '&본문제목' }, { text: '― 부제 한 줄 ―', format: { paragraph: { align: 'CENTER' } } }] }]);
  assert.equal(byText(await rows(store, docId), '― 부제 한 줄 ―').style, '바탕글', '문서 제목 스타일의 본보기는 없다');
  // 장 제목 바로 뒤에 절 제목이 오는 장: 절 제목은 건너 그 아래 첫 본문을 본보기로 센다
  let end = (await rows(store, docId)).at(-1).i;
  await edit(store, service, docId, rid, [{ op: 'insert', after: `s0/p${end}`, paragraphs: [{ text: '7. 장 제목 7', style: '&본문 1.' }, { text: '1) 절 제목', style: '&본문1)' }, { text: '절 아래 항목', style: BOX }, { text: '8. 장 제목 8', style: '&본문 1.' }, { text: '장 8 의 스타일 없는 문단' }] }]);
  assert.equal(byText(await rows(store, docId), '장 8 의 스타일 없는 문단').style, BOX);
  const head = byText(list, '3. 장 제목 3').i;
  await edit(store, service, docId, rid, [{ op: 'insert', after: `s0/p${head}`, text: '장 3 제목 바로 뒤에 넣은 문단' }]);
  assert.equal(byText(await rows(store, docId), '장 3 제목 바로 뒤에 넣은 문단').style, BOX);
});

test('① 변경 추적 문서에서도 같은 본보기를 센다 — 추적 표식이 든 글 문단을 개체 문단으로 읽지 않는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t);
  await service.patchSettings(docId, { editMode: 'review' }, user);   // 검토 방식 = 넣은 글·문단 나눔이 변경 추적으로 남는다
  const rid = await request(service, docId);
  const chapter = (n) => [{ text: `${n}. 장 제목 ${n}`, style: '&본문 1.' }, { text: `장 ${n} 의 항목`, style: BOX }];
  await edit(store, service, docId, rid, [{ op: 'insert', after: 's0/p0', paragraphs: [...chapter(1), ...chapter(2)] }]);
  const doc = await store.doc(docId);
  assert.ok(doc.changes().length > 0, '넣은 글이 변경 추적으로 남아 있다');
  const head = byText(await rows(store, docId), '1. 장 제목 1').i;
  await edit(store, service, docId, rid, [{ op: 'insert', after: `s0/p${head}`, text: '추적 문서의 제목 뒤 스타일 없는 문단' }]);
  assert.equal(byText(await rows(store, docId), '추적 문서의 제목 뒤 스타일 없는 문단').style, BOX);
});

test('① 제목 스타일은 좁게 잡는다 — 개요 꼴·번호 붙은 본문 스타일 뒤의 넣기는 전처럼 그 꼴을 잇는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  // 이름에 '제목'이 없는 새 스타일(본문 목록용)과 이름에 '제목'이 든 새 스타일을 정의해 쓴다
  await edit(store, service, docId, rid, [
    { op: 'styles', define: [{ name: '본문 1', base: '바탕글', char: { sizePt: 12 } }, { name: '소제목', base: '바탕글', char: { bold: true, sizePt: 13 } }] },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '가. 목록 첫 줄', style: '본문 1' }, { text: '나. 목록 둘째 줄(스타일 없음)' }, { text: '소제목 줄', style: '소제목' }, { text: '소제목 뒤 본문(스타일 없음)' }] }]);
  const list = await rows(store, docId);
  assert.equal(byText(list, '나. 목록 둘째 줄(스타일 없음)').style, '본문 1', "'본문 1'은 제목이 아니다 — 목록에 줄을 더하는 넣기");
  assert.equal(byText(list, '소제목 뒤 본문(스타일 없음)').style, '바탕글', "이름에 '제목'이 든 스타일 뒤는 본문");
});

test('③ 서식 점검 — 흐름 설정만 다른 문단 모양은 세지 않고, 보이는 꼴이 다른 것은 전처럼 센다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const body = (n) => [{ text: `${n}. 장 제목 ${n}`, style: '&본문 1.' }, { text: `장 ${n} 의 항목 하나`, style: BOX }, { text: `장 ${n} 의 항목 둘`, style: BOX }];
  await edit(store, service, docId, rid, [{ op: 'insert', after: 's0/p0', paragraphs: [...body(1), ...body(2), ...body(3)] },
    { op: 'table', after: 's0/p0', caption: '연도별 실적', unit: '(단위: 건)', rows: [['연도', '실적'], ['2024', '10'], ['2025', '12']] },
    { op: 'table', after: 's0/p0', caption: '분야별 실적', unit: '(단위: 건)', rows: [['분야', '실적'], ['가', '4'], ['나', '8']] }]);
  const items = (doc) => formatCheck(doc, {}).items.filter((x) => x.kind === 'style_override');
  let found = items(await store.doc(docId));
  assert.deepEqual(found.map((x) => x.text), [], '서버가 만든 단위 줄(다음 문단과 함께)은 스타일과 다른 꼴이 아니다');
  // 보이는 꼴(정렬)을 제목 셋에 덧주면 전처럼 알린다
  const list = await rows(store, docId);
  await edit(store, service, docId, rid, [1, 2, 3].map((n) => ({ op: 'format', at: `s0/p${byText(list, `${n}. 장 제목 ${n}`).i}`, paragraph: { align: 'CENTER' } })));
  found = items(await store.doc(docId));
  assert.equal(found.length, 1, JSON.stringify(found.map((x) => x.text))); assert.match(found[0].text, /「&본문 1\.」 문단 3\/3개가 스타일과 다른 문단 모양/);
});

test('③ 서식 점검 — 그림 번호로 세는 표(도식)의 캡션 자리는 자료 표의 다수와 견주지 않는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const table = (cap, extra = {}) => ({ op: 'table', after: 's0/p0', caption: cap, rows: [['구분', '값'], ['가', '1'], ['나', '2']], ...extra });
  await edit(store, service, docId, rid, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 문단입니다.' }] },
    table('자료 표 하나'), table('자료 표 둘'), table('자료 표 셋'), table('추진 체계 도식', { edits: [{ op: 'table', numbering: 'picture' }] })]);   // 실제 실행의 꼴: 그림 번호만 준다(캡션 아래는 그림 캡션의 기본 자리)
  const doc = await store.doc(docId);
  const captions = [...doc.sections[0].xml.matchAll(/<hp:caption\b[^>]*\bside="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual([...captions].sort(), ['BOTTOM', 'TOP', 'TOP', 'TOP'], '표 셋은 위, 그림으로 세는 도식은 아래');
  assert.deepEqual(formatCheck(doc, {}).items.filter((x) => x.kind === 'object_minority').map((x) => x.text), [], '도식의 캡션 자리를 위로 옮기라고 알리지 않는다');
  // 자료 표(표 번호)의 캡션을 혼자 아래에 두면 전처럼 알린다
  const key = doc.tables().find((x) => x.caption?.text?.includes('자료 표 셋')).key;
  await edit(store, service, docId, rid, [{ op: 'table_edit', table: key, ops: [{ op: 'table', caption_position: 'BOTTOM' }] }, table('자료 표 넷')]);
  const again = formatCheck(await store.doc(docId), {}).items.filter((x) => x.kind === 'object_minority');
  assert.equal(again.length, 1, JSON.stringify(again.map((x) => x.text))); assert.match(again[0].text, /캡션 자리 아래 — 다수\(3\/4\)는 위/);
});

test('④ 그림 원본을 patch 로 바꾸면 옛 미리보기에서 가져온 폭은 걷는다 — 새 그림의 폭, AI 가 적은 폭은 그대로', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const svg = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect x="10" y="10" width="380" height="180" fill="${fill}"/></svg>`;
  const BODY = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 첫 문단입니다.' }] };
  const wide = await service.previewFigure(docId, { svg: svg('#2F5597'), widthMm: 150 }, { by: user.name });
  const narrow = await service.previewFigure(docId, { svg: svg('#C00000'), widthMm: 90 }, { by: user.name });
  const widthOf = () => pending(store, docId).find((p) => p.type === 'figure').figure.widthMm;
  const withdraw = async () => { for (const p of pending(store, docId)) await service.rejectProposal(docId, p.pid, user); };
  // 가) 폭을 적지 않은 그림(미리볼 때의 150mm)을 90mm 로 다시 미리 본 그림으로 바꾼다 → 90mm
  let dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'figure', after: 's0/p0', preview: wide.preview, caption: '추이' }] }, user, AGENT);
  assert.ok(dry.dry_run_id && !dry.failed?.length, JSON.stringify(dry.failed));
  let out = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: 1, merge: { preview: narrow.preview } }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.equal(widthOf(), 90, '새 미리보기의 폭');
  await withdraw();
  // 나) AI 가 폭을 직접 적은 그림(120mm)은 원본만 바꿔도 120mm 그대로(merge 의 뜻 — AI 가 정한 값)
  dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'figure', after: 's0/p0', preview: wide.preview, width_mm: 120, caption: '추이' }] }, user, AGENT);
  out = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: 1, merge: { preview: narrow.preview } }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.equal(widthOf(), 120, '직접 적은 폭');
  await withdraw();
  // 다) patch 가 폭을 함께 주면 그 값 · 폭만 바꾸는 patch 뒤에는 그 폭이 AI 가 정한 값이라 원본을 바꿔도 남는다
  dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'figure', after: 's0/p0', preview: wide.preview, caption: '추이' }] }, user, AGENT);
  const mid = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: dry.dry_run_id, patch: [{ op: 1, merge: { width_mm: 100 } }] }, user, AGENT);
  assert.ok(mid.dry_run_id && !mid.failed?.length, JSON.stringify(mid.failed));
  out = await service.agentEdit(docId, { rid, dryRunId: mid.dry_run_id, patch: [{ op: 1, merge: { preview: narrow.preview } }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.equal(widthOf(), 100, 'patch 로 정한 폭');
  await withdraw();
  // 라) svg 를 직접 주는 꼴로 바꿔도 옛 미리보기의 폭은 걷는다(폭 칸이 없다 = SVG 의 폭)
  dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'figure', after: 's0/p0', preview: wide.preview, caption: '추이' }] }, user, AGENT);
  out = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: 1, merge: { svg: svg('#00B050') } }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.notEqual(widthOf(), 150, '옛 미리보기의 150mm 를 물려받지 않는다');
  // 서버만 다는 표지(width_from_preview)는 모델이 줘도 뺀다 — 꼴 오류로 거절하지 않는다
  const given = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'figure', after: 's0/p0', svg: svg('#7030A0'), width_mm: 80, width_from_preview: true }] }, user, AGENT);
  assert.ok(!given.failed?.length, JSON.stringify(given.failed));
});

test('⑤ 보통 구역 나눔의 이름표에도 그 문단의 글이 실린다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  await edit(store, service, docId, rid, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 첫 문단입니다.' }, { text: '부록. 설비별 도입 명세표' }, { text: '부록 본문입니다.' }] }]);
  const at = byText(await rows(store, docId), '부록. 설비별 도입 명세표').i;
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'split_section', before_ref: `s0/p${at}` }, { op: 'paper', section: 1, orientation: 'landscape' }] }, user, AGENT);
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  const labels = JSON.stringify(dry);
  assert.match(labels, new RegExp(`s0/p${at} 「부록\\. 설비별 도입 명세표」 앞에서 구역 나누기`), labels.slice(0, 600));
});
