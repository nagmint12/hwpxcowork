// [hwpx-cowork] 2026-12-10 새 문서 기본 스타일 목록(server/new-doc-style.js — 사용자 지시: 지정한 기본 스타일 목록을 그대로, 글꼴은 그 목록의 바탕글).
// 사용자별 → 서버 기본(관리자) → 표준서식. 고르는 것 = 지금 문서의 스타일 목록.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { elements } from '../engine/page-layout.js';
import { getPageLayout } from '../engine/page-layout.js';
import { templateFromDoc } from '../server/new-doc-style.js';
import { HwpDocument } from './helpers/rhwp.mjs';
import { startServer, root, uploadDoc } from './helpers/server.mjs';

const fixture = (n) => path.join(root, 'tests', 'fixtures', n);
const normalOf = (d) => {
  const st = d.header.style({ name: '바탕글' });
  const cp = d.header.block('charPr', st.charPr);
  const ref = elements(cp, 'hh:fontRef')[0].attrs.hangul;
  const group = elements(d.header.xml, 'hh:fontface').find((g) => g.attrs.lang === 'HANGUL');
  return { face: elements(group.xml, 'hh:font').find((f) => f.attrs.id === ref).attrs.face, height: Number(/\bheight="(\d+)"/.exec(cp)[1]), charPr: st.charPr };
};

test('틀 만들기: 스타일 목록·바탕글은 원본 그대로, 본문은 바탕글 빈 문단 하나, 본문 구역의 용지, 그림·바탕쪽 없음', async () => {
  const srcBytes = fs.readFileSync(path.join(root, 'tutorial', '결과보고서.hwpx'));
  const src = await HwpxDoc.load(srcBytes);
  const { bytes, info } = await templateFromDoc(srcBytes);
  const d = await HwpxDoc.load(bytes);
  assert.deepEqual(d.formattingCatalog().styles, src.formattingCatalog().styles, '스타일 목록 그대로');
  assert.deepEqual(normalOf(d), normalOf(src), '바탕글 글자 모양(글꼴·크기) 그대로');
  assert.deepEqual(info.normal, { name: '바탕글', face: 'KoPubWorld바탕체 Light', sizePt: 11 });
  assert.equal(d.sections.length, 1);
  const paras = d.sections[0].bodyParas;
  assert.equal(paras.length, 1);
  assert.ok(paras[0].runs.every((r) => r.charPr === normalOf(d).charPr), '빈 문단은 바탕글 글자 모양');
  assert.equal(d.formattingCatalog().styles.find((s) => String(s.id) === String(paras[0].styleId ?? d.header.style({ name: '바탕글' }).styleId))?.name ?? '바탕글', '바탕글');
  // 표지 구역(0)보다 본문이 긴 구역(1)의 용지 — 표준서식 틀 생성기와 같은 구역
  assert.deepEqual(getPageLayout(d).sections[0].paper, getPageLayout(src).sections[1].paper);
  assert.deepEqual(getPageLayout(d).sections[0].master_pages, []);
  assert.ok(![...d.container.files.keys()].some((n) => /^(BinData|Preview)\/|masterpage/i.test(n)));
  // 구역 정의 run 에는 hp:t 가 없다(같은 run 의 빈 hp:t 는 한/글이 용지를 초기화한다)
  const sec = d.sections[0];
  const settingsRun = paras[0].runs.find((r) => sec.xml.slice(r.start, r.end).includes('<hp:secPr'));
  assert.equal(elements(sec.xml.slice(settingsRun.start, settingsRun.end), 'hp:t').length, 0);
  const w = new HwpDocument(new Uint8Array(bytes));
  try { assert.equal(w.pageCount(), 1); } finally { w.free(); }
});

test('틀 만들기: 한/글 기본 문서(함초롬바탕 10pt)는 그 바탕글 그대로 — 글꼴을 따로 정하지 않는다', async () => {
  const srcBytes = fs.readFileSync(fixture('chart_hangul.hwpx'));
  const { bytes, info } = await templateFromDoc(srcBytes);
  assert.deepEqual(info.normal, { name: '바탕글', face: '함초롬바탕', sizePt: 10 });
  assert.deepEqual(normalOf(await HwpxDoc.load(bytes)), normalOf(await HwpxDoc.load(srcBytes)));
});

test('임시 서버: 내 기본 → 서버 기본 → 표준서식, style 로 고르기, 권한', async () => {
  const srv = await startServer();
  try {
    const A = srv.api('a'); const B = srv.api('b'); const ADM = srv.api('admin');
    assert.equal(srv.config.features.newDocStyle, 1);
    // 아무것도 없으면 표준서식
    let v = await A('/api/me/new-doc-style');
    assert.equal(v.effective, 'standard'); assert.equal(v.mine, null); assert.equal(v.server, null);
    assert.deepEqual(v.standard.normal, { name: '바탕글', face: 'KoPubWorld바탕체 Light', sizePt: 11 });
    const fileOf = async (token, id) => HwpxDoc.load(Buffer.from(await (await fetch(`${srv.base}/api/docs/${id}/file`, { headers: { authorization: `Bearer ${token}` } })).arrayBuffer()));
    const newDoc = async (api, token, body = {}) => { const doc = await api('/api/library/docs', { method: 'POST', body: { title: '새 문서', ...body } }); return fileOf(token, doc.id); };
    assert.equal(normalOf(await newDoc(A, srv.tokens.a)).face, 'KoPubWorld바탕체 Light', '처음에는 표준서식');

    // a 가 자기 문서(함초롬바탕)의 스타일 목록을 내 기본으로
    // 내 개인 문서함에 올린다(공용 문서함 맨 위는 모두가 본다)
    const own = await A('/api/docs', { method: 'POST', body: fs.readFileSync(fixture('chart_hangul.hwpx')), headers: { 'x-file-name': encodeURIComponent('한글 기본.hwpx'), 'x-space': 'private', 'x-space-owner': encodeURIComponent(srv.users.a.name) } });
    v = await A('/api/me/new-doc-style', { method: 'PUT', body: { docId: own.id } });
    assert.equal(v.effective, 'mine'); assert.equal(v.mine.docId, own.id); assert.equal(v.mine.title, '한글 기본');
    assert.deepEqual(v.mine.normal, { name: '바탕글', face: '함초롬바탕', sizePt: 10 });
    const mine = await newDoc(A, srv.tokens.a);
    assert.deepEqual(mine.formattingCatalog().styles, (await HwpxDoc.load(fs.readFileSync(fixture('chart_hangul.hwpx')))).formattingCatalog().styles, '그 문서의 스타일 목록 그대로');
    assert.equal(normalOf(mine).face, '함초롬바탕'); assert.equal(normalOf(mine).height, 1000);
    assert.deepEqual(mine.sections.flatMap((s) => s.bodyParas).length, 1);
    // 이번 한 번만 표준서식으로
    assert.equal(normalOf(await newDoc(A, srv.tokens.a, { style: 'standard' })).face, 'KoPubWorld바탕체 Light');
    // 없는 서버 기본을 고르면 만들지 않고 알린다
    const none = await A.res('/api/library/docs', { method: 'POST', body: { title: 'x', style: 'server' } });
    assert.equal(none.status, 404);
    assert.equal((await A.res('/api/library/docs', { method: 'POST', body: { title: 'x', style: 'weird' } })).status, 400);

    // b 는 a 의 개인 문서를 볼 수 없다 → 그 문서로 기본을 정할 수 없다(없는 것처럼 404)
    assert.equal((await B.res('/api/me/new-doc-style', { method: 'PUT', body: { docId: own.id } })).status, 404);
    // 관리자가 아닌 사람은 서버 기본을 정할 수 없다
    assert.equal((await A.res('/api/admin/new-doc-style', { method: 'PUT', body: { docId: own.id } })).status, 403);
    // 관리자가 서버 기본 = 한컴바탕 문서 → b(내 기본 없음)는 서버 기본, a(내 기본 있음)는 내 기본
    const adminDoc = await uploadDoc(srv.base, srv.tokens.admin, fixture('chart_hangul_caption.hwpx'), '서버 기본.hwpx');
    v = await ADM('/api/admin/new-doc-style', { method: 'PUT', body: { docId: adminDoc.id } });
    assert.equal(v.server.docId, adminDoc.id);
    assert.equal((await B('/api/me/new-doc-style')).effective, 'server');
    assert.equal(normalOf(await newDoc(B, srv.tokens.b)).face, '한컴바탕');
    assert.equal(normalOf(await newDoc(A, srv.tokens.a)).face, '함초롬바탕');
    // 지정한 뒤 원본 문서를 고쳐도 저장한 틀은 그대로(지정한 때의 스타일 목록)
    // 내 기본을 지우면 서버 기본, 서버 기본도 지우면 표준서식
    v = await A('/api/me/new-doc-style', { method: 'DELETE' });
    assert.equal(v.effective, 'server'); assert.equal(v.mine, null);
    assert.equal(normalOf(await newDoc(A, srv.tokens.a)).face, '한컴바탕');
    assert.equal((await A.res('/api/admin/new-doc-style', { method: 'DELETE' })).status, 403);
    await ADM('/api/admin/new-doc-style', { method: 'DELETE' });
    assert.equal((await A('/api/me/new-doc-style')).effective, 'standard');
    assert.equal(normalOf(await newDoc(A, srv.tokens.a)).face, 'KoPubWorld바탕체 Light');
  } finally { await srv.stop(); }
});
