// node --test tests/live_code_align.test.mjs — 실시간 밀어 넣기의 부호 자리 맞추기(2026-12-15, server/live.js alignCodes · engine/doc.js alignInlineCodes).
// 조판 부호 보기에서 캐럿이 [쪽 번호 위치]·[새 번호] 같은 부호 앞 틈에 서서 친 글은 편집기(한/글 2022 와 같게)에서 부호 앞에 들어가는데,
// 서버 글 적용(mergeParagraphText)은 부호와 맞닿은 자리에 넣는 글을 늘 부호 뒤에 두어 저장본의 부호 자리가 갈렸다
// (조판 부호 저장 대조 artifacts/caret-codes-20261215/save-cmp — 문단 머리 [쪽 번호 위치] 앞 'Z': 한/글·편집기 = Z [쪽 번호] 가나, 서버 = [쪽 번호] Z가나).
// 편집기 문서는 서버 엔진으로 지어 보낸다(부호를 그 자리에 둔 HWPX — 편집기 exportHwpx 와 같은 길 PUT /live?base&seq&loaded).
// 서버는 시험 받침(빈 포트·임시 data·임시 config·AI 끔)으로 띄운다. 진짜 data/·config.json 은 쓰지 않는다.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { insertCode, deleteCode, listCodes } from '../engine/codes.js';

const BLANK = fs.readFileSync(path.join(root, 'server/templates/blank.hwpx'));
let srv; let A; let win = 300;
before(async () => { srv = await startServer({ ai: 'off' }); A = srv.api('a'); });
after(async () => { await srv?.stop(); });

const setText = (doc, ref, text) => doc.resolveChanges(doc.mergeParagraphText(ref, text, { author: '갑', date: new Date() }), 'accept');

/** 문단 ref 의 부호(구역·단 정의 빼고)와 글 사이 자리(최종본 글자 번호) → ['hp:pageNum@1', …] | 글 */
function codesAt(doc, ref) {
  const { p } = doc.resolve(ref);
  const at = (pos) => { let n = 0; for (let i = 0; i < pos && i < p.chars.length; i++) if (!p.chars[i].del) n++; return n; };
  return { text: Section.text(p, 'final'), codes: p.anchors.filter((a) => a.kind === 'ctrl' && a.name !== 'hp:secPr' && a.inner !== 'hp:colPr').map((a) => `${a.inner || a.name}@${at(a.pos)}`) };
}

const working = async (id) => {
  const w = await A.res(`/api/docs/${id}/file?kind=working`);
  assert.equal(w.status, 200);
  return { v: Number(w.headers.get('x-doc-version')), bytes: Buffer.from(w.data) };
};

/** base(문서) 를 올리고 edit(서버 작업본으로 지은 편집기 문서)을 밀어 넣는다 → { head, server } (HwpxDoc) */
async function push(baseBytes, edit) {
  const { id } = await uploadDoc(srv.base, srv.tokens.a, baseBytes, 'code-align.hwpx');
  const w = await working(id);
  const head = await HwpxDoc.load(w.bytes);
  edit(head);
  const out = Buffer.from(await head.save());
  const seq = (++win) * 1000 + 1;
  const res = await A.res(`/api/docs/${id}/live?base=${w.v}&seq=${seq}&loaded=${w.v}`, { method: 'PUT', body: out });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return { head: await HwpxDoc.load(out), server: await HwpxDoc.load((await working(id)).bytes) };
}

/** 부호 하나를 지우고 find 글 앞(side before)에 다시 넣는다 — 편집기가 부호 앞 틈에 친 글의 결과 꼴 */
function moveBefore(doc, ref, kind, find) {
  const code = listCodes(doc, ref).find((c) => c.kind === kind);
  assert.ok(code, `${kind} 부호가 있어야 한다`);
  deleteCode(doc, code.code);
  insertCode(doc, ref, { ...code.props, kind, find, side: 'before' });
}

async function baseDoc() {
  const d = await HwpxDoc.load(BLANK);
  setText(d, 's0/p0', '가나다라');
  insertCode(d, 's0/p0', { kind: 'page_number', find: '가', side: 'before' });
  insertCode(d, 's0/p0', { kind: 'new_number', num: 3, num_type: 'PAGE', find: '다', side: 'before' });
  return Buffer.from(await d.save());
}

test('부호 앞 틈에 친 글은 저장본에서도 부호 앞 — 문단 머리 [쪽 번호 위치]·글 사이 [새 번호]', async () => {
  const base = await baseDoc();
  const b = await HwpxDoc.load(base);
  assert.deepEqual(codesAt(b, 's0/p0'), { text: '가나다라', codes: ['hp:pageNum@0', 'hp:newNum@2'] }, '시험 전제');
  const { head, server } = await push(base, (d) => {
    setText(d, 's0/p0', 'Z가나Y다라');
    moveBefore(d, 's0/p0', 'page_number', '가');
    moveBefore(d, 's0/p0', 'new_number', '다');
  });
  assert.deepEqual(codesAt(head, 's0/p0'), { text: 'Z가나Y다라', codes: ['hp:pageNum@1', 'hp:newNum@4'] }, '편집기 = 부호 앞에 친 글(시험 전제)');
  assert.deepEqual(codesAt(server, 's0/p0'), codesAt(head, 's0/p0'), '서버 저장본의 부호 자리 = 편집기');
  // 부호 XML 은 서버의 것 그대로(속성)
  const codes = listCodes(server, 's0/p0');
  assert.equal(codes.find((c) => c.kind === 'new_number').props.num, 3);
});

test('부호 뒤에 친 글(서버 기본 자리와 같음)은 그대로 — 옮기지 않는다', async () => {
  const base = await baseDoc();
  const { head, server } = await push(base, (d) => setText(d, 's0/p0', '가나다라끝'));
  assert.deepEqual(codesAt(server, 's0/p0'), codesAt(head, 's0/p0'));
  assert.deepEqual(codesAt(server, 's0/p0').codes, ['hp:pageNum@0', 'hp:newNum@2']);
});

test('글 끝 [새 번호] 앞에 친 글 — 서버 기본 자리도 같다(옮기기가 망치지 않는다)', async () => {
  const d = await HwpxDoc.load(BLANK);
  setText(d, 's0/p0', '가나');
  insertCode(d, 's0/p0', { kind: 'new_number', num: 1, num_type: 'PAGE', find: '나', side: 'after' });
  const base = Buffer.from(await d.save());
  assert.deepEqual(codesAt(await HwpxDoc.load(base), 's0/p0').codes, ['hp:newNum@2'], '시험 전제');
  // 편집기: 부호 앞(글 끝)에 '다' → 가나다[새 번호]
  const { head, server } = await push(base, (x) => {
    setText(x, 's0/p0', '가나다');
    const code = listCodes(x, 's0/p0').find((c) => c.kind === 'new_number');
    deleteCode(x, code.code);
    insertCode(x, 's0/p0', { ...code.props, kind: 'new_number', find: '다', side: 'after' });
  });
  assert.deepEqual(codesAt(head, 's0/p0').codes, ['hp:newNum@3'], '시험 전제');
  assert.deepEqual(codesAt(server, 's0/p0'), codesAt(head, 's0/p0'));
});

test('문단 머리 Enter 를 되돌린 밀어 넣기 — 부호만 남은 앞 문단과 다시 합쳐도 [쪽 번호 위치] 는 제자리(차례가 바뀌어도 맞춘다)', async () => {
  // 조판 부호 저장 대조(2026-12-15) 되돌리기 어긋남: 한/글 시험 문서 첫 문단 [구역][단][쪽 번호 위치] 가나 [선] 다라 의 머리에서 Enter →
  // 편집기 = [구역][단][쪽 번호 위치] / [선 — 글자 2 자리] 가나다라 두 문단, 되돌리기 → 처음 문서. 서버는 두 번째 밀어 넣기에서 두 문단을
  // 합치며 [쪽 번호 위치] 를 글 뒤(문단 끝)에 두었다
  const base = fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_all.hwpx'));
  const { id } = await uploadDoc(srv.base, srv.tokens.a, base, 'code-align-undo.hwpx');
  const w0 = await working(id);
  const orig = await HwpxDoc.load(w0.bytes);
  const want = codesAt(orig, 's0/p0');
  assert.deepEqual(want, { text: '가나다라', codes: ['hp:pageNum@0', 'hp:line@2'] }, '시험 전제');
  const head = await HwpxDoc.load(w0.bytes);
  head.resolveChanges([head.splitParagraphTracked('s0/p0', 0, { author: '갑', date: new Date() })].flat().filter(Boolean), 'accept');
  assert.deepEqual(codesAt(head, 's0/p0'), { text: '', codes: ['hp:pageNum@0'] }, '시험 전제(Enter)');
  let seq = (++win) * 1000;
  let res = await A.res(`/api/docs/${id}/live?base=${w0.v}&seq=${++seq}&loaded=${w0.v}`, { method: 'PUT', body: Buffer.from(await head.save()) });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const w1 = await working(id);
  // 되돌리기 = 편집기가 처음 문서를 다시 보냄
  res = await A.res(`/api/docs/${id}/live?base=${w1.v}&seq=${++seq}&loaded=${w0.v}`, { method: 'PUT', body: w0.bytes });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const server = await HwpxDoc.load((await working(id)).bytes);
  assert.deepEqual(codesAt(server, 's0/p0'), want, '되돌린 서버 저장본 = 처음');
});

test('글이 같은 이웃 문단([감추기]가나다라 · 가나다라[감추기]) — 앞 문단 머리에 친 글이 뒤 문단의 부호 자리를 바꾸지 않는다', async () => {
  // 조판 부호 저장 대조(2026-12-15): 앞 문단 머리에서 친 'Z' 를 글로만 견준 문단 정렬이 '새 문단 넣기 + 뒤 문단 지우기'로 짝지어
  // 서버 저장본의 뒤 문단이 [감추기]가나다라(앞 문단 꼴)로 남았다(한/글·편집기 = 가나다라[감추기]). engine/diff.js planBodyFree 의 부호 자리(cs) 정렬
  const base = fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_all.hwpx'));
  const orig = await HwpxDoc.load(base);
  assert.deepEqual(codesAt(orig, 's0/p19'), { text: '가나다라', codes: ['hp:pageHiding@0'] }, '시험 전제');
  assert.deepEqual(codesAt(orig, 's0/p20'), { text: '가나다라', codes: ['hp:pageHiding@4'] }, '시험 전제');
  const { head, server } = await push(base, (d) => setText(d, 's0/p19', 'Z가나다라'));
  assert.deepEqual(codesAt(head, 's0/p19').codes, ['hp:pageHiding@0'], '시험 전제(편집기)');
  for (const r of ['s0/p18', 's0/p19', 's0/p20', 's0/p21']) assert.deepEqual(codesAt(server, r), codesAt(head, r), `${r} 서버 = 편집기`);
  assert.equal(server.sections[0].bodyParas.length, head.sections[0].bodyParas.length, '문단 수 그대로');
});
