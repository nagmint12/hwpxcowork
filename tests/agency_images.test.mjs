// 그림 목록 보기 read(view='images')(2026-12-04 — server/mcp2/pictures.js).
// 사용자 지시: '1쪽 보도자료와 6쪽 보도자료처럼 길이가 달라도, 마지막에 로고 그림이 들어가는 문서의 로고를 정확히 학습'.
// 실측(private/round5 — 문체부·교육부): 같은 로고도 예시마다 파일 바이트가 다르고, 끝 로고 띠의 자리는 문서 길이에 따라 본문 26/52째·28/30째처럼 다르다
// → 모양(16×16 회색조 상관)·크기로 견준다. 여기서는 짧은 예시(끝 로고 띠)와 긴 예시(같은 로고를 다른 해상도로 다시 만든 끝 로고 띠 + 그 회차 사진)로 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadDoc, saveDoc, logoPng } from './helpers/agency-fixtures.mjs';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { similarity, pictureprints, drawable, pngFromRgba, pictureList, compareImages } from '../server/mcp2/pictures.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const lastIdx = (doc) => doc.sections[0].bodyParas.length - 1;
/** 띠 그림(회색 바탕 줄무늬) — 로고와 모양이 다른 '그 회차 사진' */
function photoPng(w = 160, h = 120) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = (y * w + x) * 4; const v = ((x >> 4) + (y >> 3)) % 3; rgba[d] = 60 + v * 60; rgba[d + 1] = 140 - v * 30; rgba[d + 2] = 90 + v * 40; rgba[d + 3] = 255; }
  return pngFromRgba({ w, h, rgba });
}
function cellPicture(doc, key, row, col, png, widthMm) {
  doc.editTable(key, [{ op: 'cell_paragraphs', row, col, count: 1, paragraphs: [{ figure: { aid: 'p', widthMm } }] }], { images: () => png });
}
/** 예시: 머리 띠(1×2 — 0칸 로고) · 본문 n 줄 · (사진) · 끝 로고 띠(1×2 — 고리·마름모 로고). px = 로고를 그린 해상도(바이트가 달라지게) */
function example({ lines, px, photo = false }) {
  const doc = blank();
  const head = doc.insertTableAfter(0, 0, { rows: [['', '가상 기관']], headerRows: 0 });
  cellPicture(doc, head.tableKey, 0, 0, logoPng(px, px, 'ring'), 20);
  for (let i = 0; i < lines; i++) doc.insertParagraphAfter(0, lastIdx(doc), `본문 ${i + 1} 줄입니다.`);
  if (photo) doc.insertPictureAfter(0, lastIdx(doc), { data: photoPng(), widthMm: 120 });
  const tail = doc.insertTableAfter(0, lastIdx(doc), { rows: [['', '']], headerRows: 0 });
  cellPicture(doc, tail.tableKey, 0, 0, logoPng(px, px, 'ring', [200, 40, 40], [40, 40, 40]), 18);
  cellPicture(doc, tail.tableKey, 0, 1, logoPng(px * 2, px, 'diamond'), 36);
  return loadDoc(saveDoc(doc));
}

test('모양 지문: 같은 로고는 해상도·파일이 달라도 상관이 높고(≥0.85), 다른 그림은 낮다 · BMP 도 PNG 와 같게 읽는다', async () => {
  const items = [logoPng(96, 96, 'ring'), logoPng(150, 150, 'ring'), logoPng(96, 96, 'diamond'), photoPng()];
  assert.notDeepEqual(items[0], items[1], '바이트는 다르다');
  const { hashes } = await pictureprints(items.map((bytes) => ({ bytes })));
  assert.ok(similarity(hashes[0], hashes[1]) >= 0.85, `같은 로고 ${similarity(hashes[0], hashes[1])}`);
  assert.ok(similarity(hashes[0], hashes[2]) < 0.85, `고리 ↔ 마름모 ${similarity(hashes[0], hashes[2])}`);
  assert.ok(similarity(hashes[0], hashes[3]) < 0.85, `로고 ↔ 사진 ${similarity(hashes[0], hashes[3])}`);
  // 24비트 BMP(아래부터 줄) — 같은 무늬의 PNG 와 같은 모양
  const w = 40, h = 20, rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const d = (y * w + x) * 4; rgba[d] = x * 6; rgba[d + 1] = y * 12; rgba[d + 2] = 128; rgba[d + 3] = 255; }
  const stride = Math.ceil((w * 3) / 4) * 4; const bmp = Buffer.alloc(54 + stride * h);
  bmp.write('BM', 0, 'latin1'); bmp.writeUInt32LE(bmp.length, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14); bmp.writeInt32LE(w, 18); bmp.writeInt32LE(h, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const s = ((h - 1 - y) * w + x) * 4; const d = 54 + y * stride + x * 3; bmp[d] = rgba[s + 2]; bmp[d + 1] = rgba[s + 1]; bmp[d + 2] = rgba[s]; }
  assert.equal(drawable(bmp).mime, 'image/png', 'BMP → PNG');
  const two = await pictureprints([{ bytes: bmp }, { bytes: pngFromRgba({ w, h, rgba }) }]);
  assert.ok(similarity(two.hashes[0], two.hashes[1]) >= 0.99, `BMP ↔ PNG ${similarity(two.hashes[0], two.hashes[1])}`);
});

test('짧은 예시 ↔ 긴 예시: 끝 로고 띠는 문서 길이가 달라도 같은 그림으로 찾고, 그 회차 사진은 한쪽에만 · 표째 저장 안내', async () => {
  const short = example({ lines: 3, px: 96 });
  const long = example({ lines: 40, px: 150, photo: true });
  const ps = pictureList(short); const pl = pictureList(long);
  assert.equal(ps.length, 3); assert.equal(pl.length, 4);
  const tailKey = ps.at(-1).table.key;
  assert.match(ps.at(-1).where, /끝 문단/, '짧은 예시의 끝 로고 띠는 끝 문단');
  assert.doesNotMatch(pl.at(-1).where.replace(/^.* — /, ''), new RegExp(`본문 ${ps.at(-1).body.index + 1}/`), '긴 예시에서는 본문 차례가 다르다');

  const out = await compareImages({ label: '예시 1', doc: short }, [{ label: '예시 2', doc: long }]);
  const text = out.lines.join('\n');
  assert.match(text, /모든 예시에 같은 모양으로 든 그림: \[1\]\[2\]\[3\]/, text);
  assert.match(text, new RegExp(`표 ${tailKey.replace(/[#/]/g, (c) => '\\' + c)}\\(1×2\\) — 고정 그림 \\[2\\]\\[3\\]이 든 표, 본문 \\d+/\\d+째 문단\\(끝 문단\\)`), text);
  assert.match(text, new RegExp(`tables:\\[\\{name, from:'${tailKey.replace(/[#/]/g, (c) => '\\' + c)}'\\}\\]`), '표째 저장 길');
  assert.ok(out.png && out.png.length > 1000, '그림 모음 PNG');

  const back = await compareImages({ label: '예시 2', doc: long }, [{ label: '예시 1', doc: short }]);
  const t2 = back.lines.join('\n');
  assert.match(t2, /\[2\] s0\/p\d+ · 본문 \d+\/44째 문단 · 120×90mm · 다른 예시에 같은 모양 없음/, t2);
  assert.match(t2, /이 문서에만 든 그림: \[2\]/, '그 회차 사진은 긴 예시에만');
  assert.match(t2, /고정 그림 \[3\]\[4\]이 든 표, 본문 44\/44째 문단\(끝 문단\)/, '긴 예시에서도 끝 로고 띠를 같은 그림으로 찾는다');
});

test("임시 서버: read(view='images') = 이 문서 + HWPX 첨부 대조 · id=첨부 aid 면 그 첨부 기준 · 그림 모음 image 블록", { timeout: 120000 }, async () => {
  const srv = await startServer();
  const tmp = fs.mkdtempSync(path.join(srv.dataDir || root, '..', 'agency-images-'));
  let client;
  try {
    const file = path.join(tmp, 'short.hwpx'); fs.writeFileSync(file, saveDoc(example({ lines: 3, px: 96 })));
    const d = await uploadDoc(srv.base, srv.tokens.a, file);
    const A = srv.api('a');
    const att = await A(`/api/docs/${d.id}/attachments`, { method: 'POST', body: saveDoc(example({ lines: 40, px: 150, photo: true })), headers: { 'x-file-name': encodeURIComponent('long.hwpx') } });
    const aid = String(att.aid ?? att.id ?? (await A(`/api/docs/${d.id}/attachments`)).find?.((a) => a.name === 'long.hwpx')?.aid);
    client = new Client({ name: 'agency-images', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const r = await client.callTool({ name: 'read', arguments: { doc_id: d.id, view: 'images' } });
    assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 400));
    const text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    assert.match(text, /이 문서의 그림 3개 — 첨부 a\d+와 모양·크기로 대조/);
    assert.match(text, /모든 예시에 같은 모양으로 든 그림: \[1\]\[2\]\[3\]/);
    assert.ok(r.content.some((c) => c.type === 'image' && c.mimeType === 'image/png'), '그림 모음');
    const r2 = await client.callTool({ name: 'read', arguments: { doc_id: d.id, view: 'images', id: aid } });
    const t2 = r2.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    assert.match(t2, new RegExp(`첨부 ${aid}의 그림 4개`)); assert.match(t2, /이 문서에만 든 그림: \[2\]/);
    const bad = await client.callTool({ name: 'read', arguments: { doc_id: d.id, view: 'images', id: 'a999' } });
    assert.ok(bad.isError || /HWPX 첨부 aid/.test(JSON.stringify(bad.content)), '없는 첨부는 알린다');
  } finally {
    await client?.close().catch(() => {});
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
