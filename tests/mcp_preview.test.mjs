// 검토 보기(2026-12-04 — server/mcp2/preview.js · views.js headingMarker):
// ① read(view='text')·task 본문에 자동 글머리·번호가 ⟪자동 …⟫ 로 보이고, 글에도 같은 기호가 있으면 '글과 겹침'
// ② read(view='preview') 가 편집기 엔진으로 그린 쪽 PNG 를 이미지 내용으로 돌려준다(id=쪽, at=문단의 쪽, 범위 밖 오류, status='pending' = 대기 제안 반영 모습)
//    2026-12-14 기본 = 모아 보기(모든 쪽, 회색 4비트 PNG 한 장에 6쪽까지), detail = 자세히 보기(쪽마다 컬러 1000px). 쪽 범위·한 호출 크기·쪽 사실표는 tests/mcp_preview_pages.test.mjs
// 시험 문서는 빈 서식(server/templates/blank.hwpx — 표준서식 스타일: &-(자동 '-')·번호 목록 1)에 문단을 붙여 메모리에서 만든다.
// PREVIEW_OUT=<폴더> 를 주면 그린 PNG 를 그 폴더에 남긴다(사람이 열어 보기용).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { textLines } from '../server/mcp2/views.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const para = (text, { paraPr = 0, style = 0, charPr = 1 } = {}) => `<hp:p id="0" paraPrIDRef="${paraPr}" styleIDRef="${style}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPr}"><hp:t>${esc(text)}</hp:t></hp:run></hp:p>`;

/** 빈 서식 + 번호 문단 모양(paraPr 31 — 번호 목록 1 의 수준 1 '^1.') + 글머리·번호 문단 */
export function bulletDoc({ extraPages = 0 } = {}) {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  let header = doc.header.xml;
  const p12 = /<hh:paraPr id="12"[\s\S]*?<\/hh:paraPr>/.exec(header)[0];
  const p31 = p12.replace('id="12"', 'id="31"').replace(/<hh:heading [^>]*\/>/, '<hh:heading type="NUMBER" idRef="1" level="0"/>');
  header = header.replace(/(<hh:paraProperties itemCnt=")(\d+)(")/, (_, a, n, c) => `${a}${Number(n) + 1}${c}`).replace('</hh:paraProperties>', `${p31}</hh:paraProperties>`);
  doc.header.xml = header; doc.container.setText('Contents/header.xml', header);
  const fresh = new HwpxDoc(containerFromBytesSync(docBytesSync(doc)));
  const sec = fresh.sections[0]; const first = sec.bodyParas[0];
  const body = [
    para('보도자료 요약'),
    para('- 겹친 글머리 요약', { paraPr: 12, style: 3 }),
    para('정상 요약', { paraPr: 12, style: 3 }),
    para('첫째 항목', { paraPr: 31 }),
    para('둘째 항목', { paraPr: 31 }),
    para('3. 셋째 겹침', { paraPr: 31 }),
    ...Array.from({ length: extraPages * 45 }, (_, i) => para(`채움 문단 ${i + 1}`)),
    para('끝 문단'),
  ].join('');
  sec.load(sec.xml.slice(0, first.end) + body + sec.xml.slice(first.end));
  return Buffer.from(docBytesSync(fresh));
}

test('text 보기: 자동 글머리·번호 표지와 겹침', () => {
  const doc = new HwpxDoc(containerFromBytesSync(bulletDoc()));
  const lines = textLines(doc, { surface: 'v3' }).lines.map((l) => l.text);
  const at = (ref) => lines.find((l) => l.startsWith(`[${ref}]`));
  assert.match(at('s0/p1'), /^\[s0\/p1\] 〔바탕글〕 보도자료 요약$/, '글머리 없는 문단은 그대로');
  assert.match(at('s0/p2'), /⟪자동 - · 글과 겹침⟫ - 겹친 글머리 요약$/);
  assert.match(at('s0/p3'), /⟪자동 -⟫ 정상 요약$/);
  assert.match(at('s0/p4'), /⟪자동 1\.⟫ 첫째 항목$/);
  assert.match(at('s0/p5'), /⟪자동 2\.⟫ 둘째 항목$/);
  assert.match(at('s0/p6'), /⟪자동 3\. · 글과 겹침⟫ 3\. 셋째 겹침$/);
  // 범위로 읽어도 번호는 문서 차례로 센다
  const part = textLines(doc, { pick: (s, b) => b === 5 }).lines.map((l) => l.text);
  assert.ok(part.some((l) => /\[s0\/p5\].*⟪자동 2\.⟫/.test(l)), part.join('\n'));
});

test('임시 서버: task 본문 표지 · preview PNG(id·at·범위 밖·pending) · guide', { timeout: 180000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const out = process.env.PREVIEW_OUT ? path.resolve(process.env.PREVIEW_OUT) : null;
  if (out) fs.mkdirSync(out, { recursive: true });
  const m = await connectV3(srv, 'a', { agent: 'Claude', session: 'previewS1' });
  try {
    const file = path.join(srv.dataDir || root, `preview-${process.pid}.hwpx`);
    fs.writeFileSync(file, bulletDoc({ extraPages: 1 }));
    let d;
    try { d = await uploadDoc(srv.base, srv.tokens.a, file, '검토보기.hwpx'); } finally { fs.rmSync(file, { force: true }); }
    const A = srv.api('a');
    // 표 하나를 바로 반영(표가 든 쪽을 그림으로)
    await A(`/api/docs/${d.id}/proposals`, { method: 'POST', body: { type: 'table', afterRef: 's0/p6', table: { rows: [['항목', '값'], ['가', '1'], ['나', '2']], headerRows: 1, caption: '' }, applyNow: true } });

    const text = await m.read(d.id, { view: 'text' });
    assert.match(String(text), /⟪자동 - · 글과 겹침⟫ - 겹친 글머리 요약/);

    const png = (r) => {
      const img = r.content.find((c) => c.type === 'image');
      assert.ok(img, '이미지 내용');
      assert.equal(img.mimeType, 'image/png');
      const buf = Buffer.from(img.data, 'base64');
      assert.deepEqual([...buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
      return { buf, w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), head: r.content.find((c) => c.type === 'text').text };
    };
    // 기본 = 모아 보기: 모든 쪽(여기서는 2~6쪽 — 한 장), 회색 16단계 4비트 PNG(IHDR 비트 깊이 4·색 종류 0)
    const p1 = png(await m.raw('read', { doc_id: d.id, view: 'preview' }));
    assert.match(p1.head, /^쪽 1-(\d+)\/\1 · 모아 보기/);
    const pages = Number(/^쪽 1-(\d+)\//.exec(p1.head)[1]);
    assert.ok(pages >= 2 && pages <= 6, `쪽 수 ${pages}`);
    assert.deepEqual([p1.buf[24], p1.buf[25]], [4, 0], '회색 4비트');
    assert.ok(p1.w < 1100 && p1.h < 1100, `모아 보기 한 장 ${p1.w}×${p1.h}`);
    assert.match(p1.head, /그림 1 = 쪽 1-/);
    assert.match(p1.head, /쪽 → 첫 문단: 1 s0\/p0/);
    assert.match(p1.head, /자세히 보기\(오타·글자 모양·작은 차이/);
    assert.match(p1.head, /대체 글꼴/);
    // 2026-12-11 레인 W(사용자가 정한 글): 괄호 안 글꼴 파일 목록 없이 이 두 문장 그대로
    assert.ok(p1.head.includes('편집기 엔진으로 그린 모습이다(글자 자리·줄 나눔·쪽 나눔은 엔진 조판 그대로). 서버 PC 에 없는 글꼴은 대체 글꼴로 그려 글자 모양·굵기는 다를 수 있다.'), p1.head);
    if (out) fs.writeFileSync(path.join(out, 'page1.png'), p1.buf);

    // 자세히 보기 = 쪽마다 컬러 가로 1000px(예전 기본과 같은 그림)
    const last = png(await m.raw('read', { doc_id: d.id, view: 'preview', id: String(pages), detail: true }));
    assert.equal(last.w, 1000);
    assert.ok(last.h > 1300 && last.h < 1500, `A4 비율: ${last.h}`);
    assert.ok([2, 6].includes(last.buf[25]), `컬러 PNG(색 종류 ${last.buf[25]})`);
    assert.match(last.head, new RegExp(`^쪽 ${pages}/${pages} · 자세히 보기`));

    // at = 마지막 문단 → 마지막 쪽
    const endRef = /\[(s0\/p\d+)\] 끝 문단/.exec(String(await m.read(d.id, { view: 'text', find: '끝 문단' })))[1];
    const byAt = png(await m.raw('read', { doc_id: d.id, view: 'preview', at: endRef }));
    assert.match(byAt.head, new RegExp(`^쪽 ${pages}/${pages} · \\[${endRef.replace('/', '\\/')}\\]`));
    const byTable = png(await m.raw('read', { doc_id: d.id, view: 'preview', at: 's0/p7' }));
    assert.match(byTable.head, /^쪽 1\//);

    const range = await m.raw('read', { doc_id: d.id, view: 'preview', id: String(pages + 5) });
    assert.equal(range.isError, true);
    assert.match(range.content[0].text, /PAGE_RANGE|쪽 범위 밖/);
    const both = await m.raw('read', { doc_id: d.id, view: 'preview', id: '1', at: 's0/p1' });
    assert.equal(both.isError, true);

    // 대기 제안(반영 전) — status 'pending' 이면 사본에 반영한 모습, 문서는 그대로
    await A(`/api/docs/${d.id}/proposals`, { method: 'POST', body: { type: 'replace', ref: 's0/p1', find: '보도자료 요약', replace: '바뀐 제목' } });
    const now = png(await m.raw('read', { doc_id: d.id, view: 'preview' }));
    assert.match(now.head, /대기 제안 1건은 들지 않음/);
    const pend = png(await m.raw('read', { doc_id: d.id, view: 'preview', status: 'pending' }));
    assert.match(pend.head, /대기 제안 1건을 사본에 반영해 본 모습/);
    assert.ok(!pend.buf.equals(now.buf), '반영해 본 쪽은 그림이 다르다');
    if (out) { fs.writeFileSync(path.join(out, 'page1-pending.png'), pend.buf); fs.writeFileSync(path.join(out, `page${pages}.png`), last.buf); }
    assert.match(String(await m.read(d.id, { view: 'text', at: 's0/p1' })), /보도자료 요약/, '문서는 그대로');

    const guide = String(await m.read(d.id, { view: 'guide', id: 'preview' }));
    assert.match(guide, /status='pending'/);
    assert.match(guide, /모아 보기\(기본\)/);
    assert.match(guide, /자세히 보기\(detail:true\)/);
    assert.match(guide, /'9-12'/);
    const tools = await m.tools();
    const views = tools.find((t) => t.name === 'read').inputSchema.properties.view.enum;
    assert.ok(views.includes('preview') && views.includes('pages'), views.join(','));
  } finally { await m.close(); await srv.stop(); }
});
