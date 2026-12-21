// [hwpx-cowork] 2026-12-18 기관 서식 학습의 그림 줄이기(사용자 지시 'BMP→PNG 변환부터, 그림 크기는 PNG 기준 1MB 최대' — server/picture-slim.js)
//  ① BMP → PNG(무손실) ② 1MB 넘는 그림 → 해상도를 줄인 1MB 안의 PNG ③ 그림 개체(자리·크기)는 그대로, 매니페스트 href·media-type 만 바뀐다
//  ④ 학습(skill_save) 영수증에 바꾼 수가 실리고 회색 자리 그림(pictures_placeholder)으로 바꾸지 않는다
// 그림은 시험이 만든 그러데이션·잡음 그림(실제 문서 그림 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { docBytesSync } from '../engine/toc.js';
import { imageInfo } from '../engine/picture.js';
import { encodePng } from '../server/image-convert.js';
import { slimPictures, PICTURE_MAX_BYTES } from '../server/picture-slim.js';

/** 24비트 BMP(그러데이션) — PNG 로 바꾸면 아주 작아진다 */
function gradientBmp(w, h) {
  const row = Math.ceil((w * 3) / 4) * 4; const size = 54 + row * h; const b = Buffer.alloc(size);
  b.write('BM', 0, 'ascii'); b.writeUInt32LE(size, 2); b.writeUInt32LE(54, 10); b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18); b.writeInt32LE(h, 22); b.writeUInt16LE(1, 26); b.writeUInt16LE(24, 28); b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = 54 + y * row + x * 3; b[o] = (x * 255 / w) | 0; b[o + 1] = (y * 255 / h) | 0; b[o + 2] = 128; }
  return b;
}
/** 잡음 PNG — 압축이 잘 되지 않아 1MB 를 넘는다 */
function noisePng(w, h) {
  const rgba = Buffer.alloc(w * h * 4); let s = 12345;
  for (let i = 0; i < rgba.length; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; rgba[i] = (i & 3) === 3 ? 255 : (s >>> 16) & 255; }
  return encodePng({ width: w, height: h, rgba, alpha: false });
}
async function docWith(pictures) {
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  for (const data of pictures) doc.insertPictureAfter(0, doc.sections[0].bodyParas.length - 1, { data, widthMm: 80 });
  if (doc.changes().length) doc.acceptAll();
  return doc;
}
const manifestImages = (doc) => [...(doc.container.getText('Contents/content.hpf') || '').matchAll(/<opf:item\b[^>]*href="(BinData\/[^"]+)"[^>]*media-type="([^"]+)"/g)].map((m) => ({ href: m[1], mime: m[2], bytes: doc.container.getBytes(m[1]) }));

test('slimPictures: BMP 는 PNG 로, 1MB 넘는 PNG 는 해상도를 줄여 1MB 안으로 — 그림 개체는 그대로', { timeout: 120000 }, async () => {
  const bmp = gradientBmp(1600, 1200); const noise = noisePng(900, 700); const small = noisePng(40, 30);
  assert.ok(bmp.length > 5e6 && noise.length > PICTURE_MAX_BYTES, `시험 그림 크기 ${bmp.length} · ${noise.length}`);
  const doc = await docWith([bmp, noise, small]);
  const before = manifestImages(doc); assert.equal(before.length, 3);
  const picsBefore = doc.sections[0].xml.match(/<hp:pic\b[\s\S]*?<\/hp:pic>/g).map((x) => x.replace(/\sid="\d+"/g, ''));
  const r = await slimPictures([doc]);
  assert.deepEqual(r, { bmp: 1, scaled: 1, unread: 0 });
  const after = manifestImages(doc);
  assert.equal(after.length, 3);
  for (const im of after) {
    assert.equal(im.mime, 'image/png', im.href);
    assert.ok(im.bytes.length <= PICTURE_MAX_BYTES, `${im.href} ${im.bytes.length}`);
  }
  const bmpOut = after.find((x) => x.href === before.find((b) => /bmp/i.test(b.mime)).href.replace(/\.bmp$/i, '.png'));
  assert.ok(bmpOut, 'BMP 자리의 PNG');
  assert.deepEqual([imageInfo(bmpOut.bytes).width, imageInfo(bmpOut.bytes).height], [1600, 1200], 'BMP→PNG 는 해상도 그대로(무손실)');
  const scaled = after.find((x) => x.href === before.find((b) => b.bytes.length === noise.length).href);
  assert.ok(imageInfo(scaled.bytes).width < 900, '큰 PNG 는 해상도를 줄였다');
  assert.equal(after.find((x) => x.bytes.length === small.length)?.bytes.length, small.length, '작은 그림은 그대로');
  assert.ok(!doc.container.has(before.find((b) => /bmp/i.test(b.mime)).href), '옛 BMP 파일은 뺐다');
  // 그림 개체(자리·크기·이어진 항목)는 그대로 — 다시 열어도 같다
  assert.deepEqual(doc.sections[0].xml.match(/<hp:pic\b[\s\S]*?<\/hp:pic>/g).map((x) => x.replace(/\sid="\d+"/g, '')), picsBefore);
  const again = await HwpxDoc.load(Buffer.from(docBytesSync(doc)));
  assert.equal(manifestImages(again).length, 3);
  // 두 번 해도 바뀌는 것이 없다
  assert.deepEqual(await slimPictures([again]), { bmp: 0, scaled: 0, unread: 0 });
});

test('임시 서버: 학습 영수증 — BMP·큰 그림을 줄였고 회색 자리 그림으로 바꾸지 않는다', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const doc = await docWith([gradientBmp(1600, 1200), noisePng(900, 700)]);
  const at = doc.sections[0].bodyParas.length;
  doc.insertFinalParagraphsAfter(0, at - 1, ['□ 가상 항목', '○ 가상 내용']);
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(docBytesSync(doc)), '그림 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid = s.thread.turns.at(-1).rid; await m.task(ex.id, rid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '그림 시험', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '그림 시험 큰 항목', from: `s0/p${at}` }], skeletons: [{ name: '그림 묶음', from: `s0/p${at - 2}`, to: `s0/p${at - 1}`, use: '그림 둘 묶음' }] }], { rid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed || saved).slice(0, 900));
  const out = saved.skills[0];
  assert.equal(out.pictures_bmp_to_png, 1, JSON.stringify(out).slice(0, 600));
  assert.equal(out.pictures_scaled, 1);
  assert.equal(out.pictures_placeholder, undefined);
});
