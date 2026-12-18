// [hwpx-cowork] 2026-12-17 server/woff2.js — 편집기 묶음의 Noto Serif KR woff2(OFL)를 서버 쪽 그림용 TTF 로 푼다.
// 글자 윤곽이 fontTools 로 푼 것과 같은지는 만들 때 대조했다(글자 11,596개 불일치 0 — artifacts/hft-noto-20261217/README.md).
// 이 시험은 풀린 글꼴 파일의 구조(표 목록·검사합·loca·글자 수·이름 기록)를 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { woff2ToSfnt, renameFamily, isWoff2 } from '../server/woff2.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 편집기 원본 폴더의 글꼴(없으면 — 공개 사본 — 같은 파일인 편집기 묶음 studio/dist/fonts)
const font = (name) => [path.join(root, 'vendor', 'rhwp', 'rhwp-studio', 'public', 'fonts', name), path.join(root, 'studio', 'dist', 'fonts', name)].find((p) => fs.existsSync(p)) || path.join(root, 'studio', 'dist', 'fonts', name);

function tables(sfnt) {
  const out = new Map();
  for (let i = 0; i < sfnt.readUInt16BE(4); i++) {
    const r = 12 + 16 * i;
    out.set(sfnt.toString('latin1', r, r + 4), { sum: sfnt.readUInt32BE(r + 4), data: sfnt.subarray(sfnt.readUInt32BE(r + 8), sfnt.readUInt32BE(r + 8) + sfnt.readUInt32BE(r + 12)) });
  }
  return out;
}
const sum = (b) => { let s = 0; for (let i = 0; i + 3 < b.length; i += 4) s = (s + b.readUInt32BE(i)) >>> 0; const rest = b.length & 3; if (rest) { const t = Buffer.alloc(4); b.copy(t, 0, b.length - rest); s = (s + t.readUInt32BE(0)) >>> 0; } return s; };
function familyName(sfnt) {
  const d = tables(sfnt).get('name').data; const so = d.readUInt16BE(4);
  for (let i = 0; i < d.readUInt16BE(2); i++) {
    const r = 6 + i * 12;
    if (d.readUInt16BE(r) === 3 && d.readUInt16BE(r + 6) === 1) { const u = Buffer.from(d.subarray(so + d.readUInt16BE(r + 10), so + d.readUInt16BE(r + 10) + d.readUInt16BE(r + 8))); u.swap16(); return u.toString('utf16le'); }
  }
  return null;
}

for (const name of ['NotoSerifKR-Regular.woff2', 'NotoSerifKR-Bold.woff2']) {
  test(`${name} 를 구조가 온전한 TTF 로 푼다`, () => {
    const src = fs.readFileSync(font(name));
    assert.ok(isWoff2(src));
    const ttf = woff2ToSfnt(src);
    assert.equal(ttf.readUInt32BE(0), 0x00010000, 'TrueType');
    assert.equal(sum(ttf), 0xb1b0afba, '글꼴 전체 검사합(head checkSumAdjustment)');
    const t = tables(ttf);
    for (const tag of ['cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']) assert.ok(t.has(tag), tag);
    for (const [tag, v] of t) if (tag !== 'head') assert.equal(sum(v.data), v.sum, `${tag} 검사합`);
    const numGlyphs = t.get('maxp').data.readUInt16BE(4);
    const long = t.get('head').data.readInt16BE(50) === 1;
    const loca = t.get('loca').data; const glyf = t.get('glyf').data;
    assert.equal(loca.length, (numGlyphs + 1) * (long ? 4 : 2));
    let prev = 0;
    for (let g = 0; g <= numGlyphs; g++) { const o = long ? loca.readUInt32BE(g * 4) : loca.readUInt16BE(g * 2) * 2; assert.ok(o >= prev, `loca ${g}`); prev = o; }
    assert.equal(prev, glyf.length, 'loca 끝 = glyf 길이');
    const numH = t.get('hhea').data.readUInt16BE(34);
    assert.equal(t.get('hmtx').data.length, numH * 4 + (numGlyphs - numH) * 2, 'hmtx 길이');
    assert.ok(numGlyphs > 11000, `글자 수 ${numGlyphs}`);
    // 같은 입력은 같은 바이트(기억해 둔 파일을 다시 쓸 수 있다)
    assert.ok(woff2ToSfnt(src).equals(ttf));
  });
}

test('renameFamily — 이름 기록을 Noto Serif KR 로 고쳐 쓰고 다른 표는 그대로 둔다', () => {
  const ttf = woff2ToSfnt(fs.readFileSync(font('NotoSerifKR-Regular.woff2')));
  assert.equal(familyName(ttf), 'Noto Serif KR ExtraLight', '편집기 묶음 woff2 의 원래 이름 기록');
  const renamed = renameFamily(ttf, 'Noto Serif KR');
  assert.equal(familyName(renamed), 'Noto Serif KR');
  assert.equal(sum(renamed), 0xb1b0afba);
  const a = tables(ttf), b = tables(renamed);
  for (const [tag, v] of a) if (tag !== 'name' && tag !== 'head') assert.ok(v.data.equals(b.get(tag).data), tag);
});

test('woff2 가 아니면 던진다', () => {
  assert.throws(() => woff2ToSfnt(Buffer.from('not a font')), /woff2/);
});
