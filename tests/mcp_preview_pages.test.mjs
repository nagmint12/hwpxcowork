// 여러 쪽 그림 보기·쪽 사실표(2026-12-14 사용자 지시 — server/mcp2/preview.js · page-facts.js). 서버가 바르게 동작하는지만 본다(효율은 평가하지 않는다):
// ① 쪽 고르기 글(parsePageSpec) ② 회색 4비트 PNG(grayPng4)를 풀면 같은 값 ③ 쪽 사실의 ⚠ 셈(buildFacts — 엔진 없이 꾸민 사실 + 실제 문서 주소)
// ④ 서식 묶음 미리보기가 쓰는 renderDocPage(쪽 하나 컬러·범위 밖 PAGE_RANGE + 쪽 수) ⑤ 임시 서버 MCP v3: 쪽 범위·모아 보기·자세히 보기·
// 한 호출 크기를 넘으면 앞쪽부터 담고 '남은 쪽' 호출 꼴, 그 호출로 나머지·범위 밖·'changed'·'flagged'·read(view='pages')(차례 쪽 번호 대조)·dry_run_id·status='pending'.
// 시험 문서는 빈 서식(server/templates/blank.hwpx)에 문단을 붙여 메모리에서 만든다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { parsePageSpec, grayPng4, imageTokens, renderDocPage } from '../server/mcp2/preview.js';
import { buildFacts, factsText, compactPages } from '../server/mcp2/page-facts.js';

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const para = (text) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${
  text.split('\t').map(esc).join('<hp:tab width="4000" leader="0" type="1"/>')}</hp:t></hp:run></hp:p>`;

/** 빈 서식 + 문단들(글의 \t = 탭) */
function docWith(texts) {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  const sec = doc.sections[0]; const first = sec.bodyParas[0];
  sec.load(sec.xml.slice(0, first.end) + texts.map(para).join('') + sec.xml.slice(first.end));
  return Buffer.from(docBytesSync(doc));
}
const fill = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} 채움 문단 ${i + 1}`);
/** 차례(가 장 = 1쪽, 나 장 = 2쪽이라고 적었지만 실제로는 3쪽 넘어) + 쪽 7개 넘게. 끝쪽의 '다…' 줄들은 길이를 두 글자씩 늘려 어느 폭에서도 마지막 줄이 1~3자인 문단(⚠)이 꼭 있다 */
const tocDoc = () => docWith(['차례', '가 장 제목\t1', '나 장 제목\t2', '가 장 제목', ...fill(90, '가'), '나 장 제목', ...fill(300, '나'), ...Array.from({ length: 24 }, (_, i) => '다'.repeat(24 + i * 2)), '끝 문단']);

test('쪽 고르기 글 parsePageSpec', () => {
  assert.deepEqual(parsePageSpec('3'), { pages: [3], from: null });
  for (const s of ['9-12', '9~12', '9..12', '9 - 12', '9–12']) assert.deepEqual(parsePageSpec(s), { pages: [9, 10, 11, 12], from: null }, s);
  assert.deepEqual(parsePageSpec('1,3,5-7'), { pages: [1, 3, 5, 6, 7], from: null });
  assert.deepEqual(parsePageSpec('20-'), { pages: [], from: 20 });
  assert.deepEqual(parsePageSpec('2, 20-'), { pages: [2], from: 20 });
  assert.deepEqual(parsePageSpec('all'), { all: true });
  assert.deepEqual(parsePageSpec('전체'), { all: true });
  assert.deepEqual(parsePageSpec('changed'), { changed: true });
  assert.deepEqual(parsePageSpec('flagged'), { flagged: true });
  assert.equal(parsePageSpec(''), null);
  assert.equal(parsePageSpec(null), null);
  for (const bad of ['0', '5-3', 'abc', '1,,x']) assert.ok(parsePageSpec(bad).error, bad);
  assert.equal(compactPages([7, 1, 2, 3, 5, 9, 8]), '1-3,5,7-9');
  assert.equal(imageTokens(1094, 1052), 1535);
  assert.equal(imageTokens(1000, 1414), 1600, '큰 그림은 1,600 에 머문다');
});

test('회색 4비트 PNG — 풀면 같은 값', () => {
  for (const [w, h] of [[5, 3], [8, 4], [1, 1], [33, 7]]) {
    const g = Uint8Array.from({ length: w * h }, (_, i) => (i * 7 + (i % w) * 3) & 15);
    const png = grayPng4(w, h, g);
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(png.readUInt32BE(16), w); assert.equal(png.readUInt32BE(20), h);
    assert.deepEqual([png[24], png[25]], [4, 0]);
    // IDAT 풀기 → 줄마다 필터 되돌리기 → 4비트 꺼내기
    let at = 8; const idat = [];
    while (at < png.length) { const len = png.readUInt32BE(at); const type = png.toString('latin1', at + 4, at + 8); if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len)); at += 12 + len; }
    const raw = zlib.inflateSync(Buffer.concat(idat)); const stride = Math.ceil(w / 2);
    let prev = new Uint8Array(stride); const out = [];
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)]; const line = Uint8Array.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let i = 0; i < stride; i++) line[i] = (line[i] + (f === 1 ? (i ? line[i - 1] : 0) : f === 2 ? prev[i] : 0)) & 255;
      for (let x = 0; x < w; x++) out.push(x % 2 ? line[x >> 1] & 15 : line[x >> 1] >> 4);
      prev = line;
    }
    assert.deepEqual(out, [...g], `${w}×${h}`);
  }
});

test('쪽 사실 ⚠ 셈 buildFacts — 꾸민 조판 사실 + 실제 문서 주소', () => {
  const doc = new HwpxDoc(containerFromBytesSync(docWith(['둘째', '셋째 — 표', '1. 개요', '넷째'])));
  const pg = (o) => ({ shown: 1, sec: 0, w: 794, h: 1123, fill: 0.9, paras: [], firstLine: '', tables: 0, images: 0, objs: [], wide: [], ...o });
  const raw = {
    pages: [
      pg({ shown: 1, fill: 0.3, paras: [[0, 0, 0], [0, 1, 0]], firstLine: '첫 줄', wide: [{ type: 'table', sec: 0, para: 1, ctl: 0, left: 0, right: 10 }] }),
      pg({ shown: 2, paras: [[0, 2, 0], [0, 3, 0]], objs: [[0, 2, 'table']], tables: 1, firstCont: false, firstBreak: false }),
      pg({ shown: 3, fill: 0.2, paras: [[0, 4, 0]], firstCont: false, firstBreak: true }),
      pg({ shown: 4, paras: [[0, 4, 5]], firstCont: true }),
    ],
    short: [{ page: 1, sec: 0, host: 2, ctl: null, cell: null, row: null, col: null, text: '끝', lines: 2 }],
    heads: [{ page: 1, sec: 0, para: 3, text: '1. 개요', headType: 'None', keepWithNext: false }],
    tables: [[0, 1, 0]],
  };
  const f = buildFacts(raw, doc);
  assert.deepEqual(f.pages.map((x) => x.first), ['s0/p0', 's0/p2', 's0/p4', 's0/p4']);
  assert.equal(f.pages[2].start, '쪽 나눔');
  assert.equal(f.pages[3].firstCont, true);
  const p1 = f.pages[0].flags.join('\n'); const p2 = f.pages[1].flags.join('\n');
  assert.match(p1, /표 s0\/p1#t0 이 본문 폭을 넘음\(오른쪽 2\.6mm\)/);
  assert.match(p1, /아래가 비었음\(채움 30%\) — 다음 쪽 첫 \[s0\/p2\]\(표\)/);
  assert.match(p2, /\[s0\/p2\] 마지막 줄이 1자 「끝」\(2줄\)/);
  assert.match(p2, /\[s0\/p3\] 「1\. 개요」.*홀로 남음/);
  assert.equal(f.pages[2].flags.length, 0, '다음 쪽 첫 문단이 이어지는 쪽은 아래가 비어도 ⚠ 아님');
  assert.deepEqual(f.flagged, [1, 2]);
  const text = factsText(f, { head: ['머리'], tail: ", status='pending'" });
  assert.match(text, /^머리\n/);
  assert.match(text, /쪽 3 \(쪽 번호 3\)|쪽 3 · 새 쪽 시작\(쪽 나눔\)/);
  assert.match(text, /쪽 4 · 채움 90% · s0\/p4\(이어짐\)/);
  assert.match(text, /⚠ 쪽 1-2 — 그림: read\(view='preview', id='1-2', status='pending'\)/);
  // 고른 쪽만
  const only = factsText(f, { pick: new Set([3]) });
  assert.ok(!/쪽 1 ·/.test(only) && /쪽 3 ·/.test(only) && /⚠ 없음/.test(only), only);
});

test('renderDocPage — 서식 묶음 미리보기의 쪽 하나(컬러)·범위 밖', { timeout: 120000 }, async () => {
  const bytes = docWith(fill(60, '가'));
  const r = await renderDocPage(bytes, { page: 1, widthPx: 800 });
  assert.equal(r.width, 800); assert.equal(r.page, 1); assert.ok(r.pages >= 2);
  assert.deepEqual([...r.png.subarray(1, 4)], [0x50, 0x4e, 0x47]);
  assert.ok([2, 6].includes(r.png[25]), '컬러');
  await assert.rejects(() => renderDocPage(bytes, { page: 50 }), (e) => e.code === 'PAGE_RANGE' && e.pages === r.pages);
  const byPos = await renderDocPage(bytes, { pos: { sec: 0, para: 0 } });
  assert.equal(byPos.page, 0);
});

test('임시 서버: 쪽 범위·모아 보기·자세히 보기·한 호출 크기·남은 쪽·changed·flagged·pages', { timeout: 300000 }, async () => {
  // 한 호출 크기를 그림 한 장 몫(1,600 토큰)으로 줄여 나눠 받는 길을 본다
  const srv = await startServer({ ai: 'off', config: { preview: { callTokens: 1600 } } });
  const m = await connectV3(srv, 'a', { agent: 'Claude', session: 'pagesS1' });
  try {
    const file = path.join(srv.dataDir || root, `pages-${process.pid}.hwpx`);
    fs.writeFileSync(file, tocDoc());
    let d;
    try { d = await uploadDoc(srv.base, srv.tokens.a, file, '쪽사실.hwpx'); } finally { fs.rmSync(file, { force: true }); }
    const A = srv.api('a');
    const read = (args) => m.raw('read', { doc_id: d.id, ...args });
    const parts = (r) => {
      assert.ok(!r.isError, JSON.stringify(r).slice(0, 400));
      const head = r.content.find((c) => c.type === 'text').text;
      const imgs = r.content.filter((c) => c.type === 'image').map((c) => { assert.equal(c.mimeType, 'image/png'); const b = Buffer.from(c.data, 'base64'); return { b, w: b.readUInt32BE(16), h: b.readUInt32BE(20), depth: b[24], color: b[25] }; });
      return { head, imgs };
    };

    // 쪽 사실표: 쪽마다 한 줄. 차례 쪽 번호는 견주지 않는다(2026-12-23 사용자 지시 — 도식 안 같은 글을 제목으로 잡아 맞는 목차를 틀렸다고 알렸다)
    const facts = String(await m.read(d.id, { view: 'pages' }));
    const N = Number(/쪽 사실표 · 문서 (\d+)쪽/.exec(facts)?.[1]);
    assert.ok(N >= 7, `쪽 수 ${N}\n${facts}`);
    for (let k = 1; k <= N; k++) assert.match(facts, new RegExp(`^쪽 ${k}( \\(쪽 번호 \\d+\\))? · `, 'm'));
    assert.doesNotMatch(facts, /차례 쪽 번호/);
    const warned = /⚠ 쪽 ([\d,-]+) — 그림: read\(view='preview', id='([\d,-]+)'\)/.exec(facts); assert.ok(warned, facts); assert.equal(warned[1], warned[2]);
    assert.match(facts, /마지막 줄이 [1-3]자 「다+」/);
    assert.match(String(await m.read(d.id, { view: 'guide', id: 'pages' })), /쪽 사실표/);
    const facts1 = String(await m.read(d.id, { view: 'pages', id: '2' }));
    assert.ok(/^쪽 2 · /m.test(facts1) && !/^쪽 3 · /m.test(facts1), facts1);

    // 쪽 범위 → 모아 보기 한 장(9~12 를 네 번이 아니라 한 번에)
    const r24 = parts(await read({ view: 'preview', id: '2-4' }));
    assert.equal(r24.imgs.length, 1);
    assert.deepEqual([r24.imgs[0].depth, r24.imgs[0].color], [4, 0], '회색 4비트');
    assert.match(r24.head, new RegExp(`^쪽 2-4/${N} · 모아 보기`));
    assert.match(r24.head, /그림 1 = 쪽 2-4/);
    assert.match(r24.head, /쪽 → 첫 문단: 2 s0\/p\d+ · 3 s0\/p\d+ · 4 s0\/p\d+/);
    assert.doesNotMatch(r24.head, /남은 쪽/);

    // 모든 쪽 — 한 호출 크기(1,600 토큰)에 첫 장(6쪽)만, 나머지는 '남은 쪽' 꼴 그대로 다시 부르면 받는다
    const all = parts(await read({ view: 'preview' }));
    assert.equal(all.imgs.length, 1);
    assert.match(all.head, /그림 1 = 쪽 1-6/);
    const restLine = /남은 쪽 ([\d,-]+) — 한 호출 크기.*나머지: read\(view='preview', id='([\d,-]+)'\)/.exec(all.head);
    assert.ok(restLine, all.head);
    assert.equal(restLine[1], N === 7 ? '7' : `7-${N}`);
    const rest = parts(await read({ view: 'preview', id: restLine[2] }));
    assert.ok(rest.imgs.length >= 1);
    assert.match(rest.head, new RegExp(`^쪽 ${restLine[1]}/${N}`));

    // 자세히 보기 — 쪽마다 컬러 1000px, 한 호출에 한 장 몫이면 다음 쪽은 남은 쪽(detail=true 꼴)
    const det = parts(await read({ view: 'preview', id: '2-3', detail: true }));
    assert.equal(det.imgs.length, 1);
    assert.equal(det.imgs[0].w, 1000);
    assert.ok([2, 6].includes(det.imgs[0].color), '컬러');
    assert.match(det.head, new RegExp(`^쪽 2/${N} · 자세히 보기`));
    assert.match(det.head, /남은 쪽 3 — .*read\(view='preview', id='3', detail=true\)/);

    // 범위 밖: 일부면 빼고 알림, 모두면 PAGE_RANGE(쪽 수와 함께), 못 읽는 글·id+at 은 BAD_ARGS
    const tail = parts(await read({ view: 'preview', id: `${N - 1}-${N + 3}` }));
    assert.match(tail.head, new RegExp(`범위 밖 쪽 ${N + 1}-${N + 3} 은 뺐다 — 이 문서는 ${N}쪽`));
    const out = await read({ view: 'preview', id: `${N + 1}-${N + 2}` });
    assert.equal(out.isError, true); assert.match(out.content[0].text, new RegExp(`PAGE_RANGE|이 문서는 ${N}쪽`));
    const bad = await read({ view: 'preview', id: 'abc' });
    assert.equal(bad.isError, true); assert.match(bad.content[0].text, /읽지 못했습니다/);
    assert.equal((await read({ view: 'preview', id: '1', at: 's0/p1' })).isError, true);

    // at 범위 → 두 문단의 쪽 사이
    const byRange = parts(await read({ view: 'preview', at: 's0/p1..s0/p95' }));
    assert.match(byRange.head, /^쪽 1-[23]\//);

    // changed: 이 연결에서 모두 본 뒤 → 글만, 1쪽 글을 바꾸면 그 쪽만
    const none = parts(await read({ view: 'preview', id: 'changed' }));
    assert.equal(none.imgs.length, 0); assert.match(none.head, /달라진 쪽이 없습니다/);
    await A(`/api/docs/${d.id}/proposals`, { method: 'POST', body: { type: 'replace', ref: 's0/p1', find: '차례', replace: '목차', applyNow: true } });
    const ch = parts(await read({ view: 'preview', id: 'changed' }));
    assert.equal(ch.imgs.length, 1);
    assert.match(ch.head, new RegExp(`^쪽 1/${N} · 모아 보기`));
    assert.match(ch.head, /앞서 본 그림과 다른 쪽 1개/);
    // 다른 연결은 따로 센다(본 것이 없으면 모든 쪽)
    const m2 = await connectV3(srv, 'a', { agent: 'Claude', session: 'pagesS2' });
    try {
      const fresh = parts(await m2.raw('read', { doc_id: d.id, view: 'preview', id: 'changed' }));
      assert.match(fresh.head, /앞서 본 그림이 없어 모든 쪽/);
    } finally { await m2.close(); }

    // flagged = 쪽 사실표의 ⚠ 쪽(위 pages 가 알린 쪽 그대로)
    const fl = parts(await read({ view: 'preview', id: 'flagged' }));
    assert.ok(fl.imgs.length >= 1);
    assert.match(fl.head, new RegExp(`⚠ 쪽\\(read\\(view='pages'\\) 와 같은 셈\\): ${warned[1]}`));

    // 대기 제안 — 사본에 반영해 본 쪽 사실(문서는 그대로)
    await A(`/api/docs/${d.id}/proposals`, { method: 'POST', body: { type: 'replace', ref: 's0/p4', find: '가 장 제목', replace: '가 장 제목 바꿈' } });
    const pend = String(await m.read(d.id, { view: 'pages', status: 'pending' }));
    assert.match(pend, /대기 제안 1건을 사본에 반영해 본 모습 \(주소는 사본의 것\)/);
    assert.match(String(await m.read(d.id, { view: 'pages' })), /대기 제안 1건은 들지 않음/);
    assert.equal((await read({ view: 'pages', id: 'changed' })).isError, true, "pages 의 id 는 'changed' 를 받지 않는다");

    // dry_run 사본 — 쪽 사실·쪽 그림(맡은 요청의 dry_run)
    const req = await A(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문단 추가', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } });
    await m.task(d.id, req.request.rid);
    const dr = await m.call('edit', { doc_id: d.id, request_id: req.request.rid, expected_attempt: 1, dry_run: true, ops: [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: 'dry_run 으로 넣은 문단' }] }] });
    assert.match(dr.dry_run_id, /^dr[0-9a-f]{6}$/);
    assert.ok(dr.note.includes(`read(view='pages', dry_run_id='${dr.dry_run_id}')`), dr.note);
    const dfacts = String(await m.read(d.id, { view: 'pages', dry_run_id: dr.dry_run_id }));
    assert.match(dfacts, new RegExp(`dry_run\\('${dr.dry_run_id}'\\) 결과를 사본에 반영해 본 모습\\(아직 저장 안 됨\\)`));
    const dprev = parts(await read({ view: 'preview', id: '1', dry_run_id: dr.dry_run_id }));
    assert.equal(dprev.imgs.length, 1);
    assert.match(dprev.head, new RegExp(`dry_run_id='${dr.dry_run_id}'`), '자세히 보기 호출 꼴에 dry_run_id');
  } finally { await m.close(); await srv.stop(); }
});
