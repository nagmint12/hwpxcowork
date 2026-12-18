// node --test tests/layout_caption_bullet.test.mjs — 캡션 문단의 글머리표(2026-12-07).
// 기준 = 한/글 2022(12.0.0.3146) PDF: 문단 모양 머리가 글머리표(BULLET)인 표 캡션 문단은 '❑ [표 n] 제목'처럼 글머리표를 그리고,
// 캡션 글은 같은 문단 모양의 본문 문단처럼 마커 영역 뒤에서 시작한다(운영 문서의 캡션 8개 모두 — 마커 x0 87.84pt, '[' 104.4pt).
// 엔진: rhwp picture_footnote.rs layout_caption → apply_paragraph_numbering(글머리표만). RHWP_PKG=<pkg> 로 후보를 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const root = path.resolve(here, '..');
const pkgDir = process.env.RHWP_PKG ? path.resolve(process.env.RHWP_PKG) : path.join(root, 'vendor', 'rhwp', 'pkg');

globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) });
(globalThis.__rhwpEngineReady ??= new Set()).add(pkgDir);

const DATE = new Date('2026-12-07T00:00:00Z');

/** blank 서식: 글머리표 본문 문단(스타일 1) 뒤에 캡션 표 — captionBullet 이면 캡션 문단도 본문 문단과 같은 문단 모양(글머리표) */
function fixture({ captionBullet }) {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  doc.insertFinalParagraphsAfter(0, 0, ['글머리표 본문 문단']);
  doc.formatParagraphs(['s0/p1'], { styleId: 1 });
  doc.insertTableAfter(0, 1, { rows: [['가', '나'], ['1', '2']], caption: '캡션 제목' }, { author: 't', date: DATE });
  const sec = doc.sections[0];
  const bodyTag = sec.xml.slice(sec.bodyParas[1].start, sec.xml.indexOf('>', sec.bodyParas[1].start) + 1);
  const [, pp, st] = /paraPrIDRef="(\d+)" styleIDRef="(\d+)"/.exec(bodyTag);
  assert.match(new RegExp(`<hh:paraPr id="${pp}"[\\s\\S]*?</hh:paraPr>`).exec(doc.header.xml)[0], /<hh:heading type="BULLET"/);
  let bytes = saveDoc(doc);
  if (captionBullet) {
    // 한/글에서 만든 문서처럼 캡션 문단이 글머리표 문단 모양을 쓰게 한다(XML 만 바꿔 다시 묶는다)
    // [hwpx-cowork] 2026-12-10 글자 모양도 본문 문단 것으로 맞춘다 — 새 캡션이 '&표제목' 글자 모양을 쓰게 된 뒤(engine/doc.js captionStyle) 글자 모양이 다르면
    // 마커 → 글 거리를 다른 글꼴끼리 견주게 된다. 이 시험이 보는 것은 같은 문단·글자 모양의 캡션과 본문이 같은 자리에서 시작하는지다.
    const d2 = loadDoc(bytes);
    const s2 = d2.sections[0];
    const n = s2.xml.match(/<hp:caption\b[\s\S]*?<\/hp:caption>/g).length;
    assert.equal(n, 1);
    const bodyCp = /<hp:run charPrIDRef="(\d+)"><hp:t>글머리표/.exec(s2.xml.slice(s2.bodyParas[1].start, s2.bodyParas[1].end))[1];
    s2.xml = s2.xml.replace(/(<hp:caption\b[\s\S]*?<hp:p id="0" )paraPrIDRef="\d+" styleIDRef="\d+"([^>]*><hp:run )charPrIDRef="\d+"/, `$1paraPrIDRef="${pp}" styleIDRef="${st}"$2charPrIDRef="${bodyCp}"`);
    bytes = saveDoc(d2);
  }
  return bytes;
}

/** 첫 쪽의 줄(TextLine)마다 [{text, x(첫 글자 run 의 x), runs:[{text,x}]}] — 본문 글머리표 줄과 캡션 줄을 찾는다 */
function lines(bytes) {
  const doc = new mod.HwpDocument(new Uint8Array(bytes));
  const tree = JSON.parse(doc.getPageRenderTree(0));
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'TextLine') {
      const runs = [];
      const collect = (m) => { if (!m || typeof m !== 'object') return; if (m.type === 'TextRun' && typeof m.text === 'string' && m.text.length) runs.push({ text: m.text, x: m.bbox.x }); for (const c of m.children || []) collect(c); };
      collect(n);
      runs.sort((a, b) => a.x - b.x);
      out.push({ text: runs.map((r) => r.text).join(''), runs });
      return;
    }
    for (const c of n.children || []) walk(c);
  };
  walk(tree);
  doc.free?.();
  return out;
}

const startsWithMarker = (line) => line.runs.length > 1 && !/^[\[가-힣]/.test(line.runs[0].text);

test('글머리표 문단 모양의 캡션은 글머리표를 그리고 글은 본문과 같은 마커 영역 뒤에서 시작한다', () => {
  const ls = lines(fixture({ captionBullet: true }));
  const body = ls.find((l) => l.text.includes('글머리표 본문 문단'));
  const cap = ls.find((l) => l.text.includes('캡션 제목'));
  assert.ok(body && cap, JSON.stringify(ls.map((l) => l.text)));
  assert.ok(startsWithMarker(body), `본문 줄에 마커: ${JSON.stringify(body.runs.slice(0, 2))}`);
  assert.ok(startsWithMarker(cap), `캡션 줄에 마커가 없다: ${JSON.stringify(cap.runs.slice(0, 3))}`);
  assert.equal(cap.runs[0].text, body.runs[0].text, '같은 글머리표 글자');
  const gap = (l) => l.runs[1].x - l.runs[0].x;
  assert.ok(Math.abs(gap(cap) - gap(body)) < 0.2, `마커 → 글 거리: 캡션 ${gap(cap)} / 본문 ${gap(body)}`);
});

test('머리 없는 문단 모양의 캡션(정상 대조군)은 마커 없이 그대로', () => {
  const ls = lines(fixture({ captionBullet: false }));
  const cap = ls.find((l) => l.text.includes('캡션 제목'));
  assert.ok(cap);
  assert.ok(!startsWithMarker(cap), JSON.stringify(cap.runs.slice(0, 3)));
});
