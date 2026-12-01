// 한/글 COM 없는 클립보드(2026-11-23): 한/글 문서모델(hwpjson)·Hwp Native 로 옮기던 중 빠지던 개체를 막는다.
// 기대값은 한/글 2022(12.0.0.3146)가 직접 만든 클립보드 바이트와 원본 HWPX 에서 가져왔다
// (artifacts/clipboard-pure-20261123 — runs/*/hancom, fx-ctrl9, textart-shapes·textart-attrs·textart-shadow 실측).
// 받침 파일: tests/fixtures/clipboard_*.hancom-cfhtml = 한/글 Ctrl+C 의 HTML Format(CF_HTML 그대로),
// clipboard_*.hwpnative = 같은 복사의 Hwp Native(같은 PC 도우미가 싣는 바이트). 원본은 모두 지어낸 시험 문서다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpDocument } from './helpers/rhwp.mjs';

const blank = fs.readFileSync(new URL('../vendor/rhwp/saved/blank2010.hwp', import.meta.url));
const fixture = (n) => fs.readFileSync(new URL('./fixtures/' + n, import.meta.url));
const xml = async (bytes) => {
  const z = await JSZip.loadAsync(bytes);
  return (await Promise.all(Object.keys(z.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n)).sort()
    .map((n) => z.file(n).async('string')))).join('\n');
};
/** CF_HTML 에서 브라우저가 넘기는 조각의 한/글 문서모델 */
function hancomModel(name) {
  const raw = fixture(name);
  const head = raw.subarray(0, 600).toString('latin1');
  const sf = +/StartFragment:(\d+)/.exec(head)[1], ef = +/EndFragment:(\d+)/.exec(head)[1];
  const html = raw.subarray(sf, ef).toString('utf8');
  const at = html.indexOf('[data-hwpjson]');
  const start = html.indexOf('{', at);
  const len = +/data-jsonlen='(\d+)'/.exec(html)[1];
  return Buffer.from(html.slice(start), 'utf8').subarray(0, len).toString('utf8');
}
function exportModel(bytes) {
  const doc = new HwpDocument(bytes);
  try {
    const sec = doc.getSectionCount() - 1, para = doc.getParagraphCount(sec) - 1;
    doc.copySelectionAcross(0, 0, 0, sec, para, doc.getParagraphLength(sec, para));
    return JSON.parse(/<!--\[data-hwpjson\]([\s\S]*?)-->/.exec(doc.exportClipboardHancomHtml())[1]);
  } finally { doc.free(); }
}
async function pasteModel(model) {
  const dst = new HwpDocument(blank);
  try {
    assert.equal(JSON.parse(dst.pasteHwpJsonFragment(0, 0, '[]', 0, typeof model === 'string' ? model : JSON.stringify(model))).ok, true);
    return await xml(dst.exportHwpx());
  } finally { dst.free(); }
}
async function pasteNative(name) {
  const dst = new HwpDocument(blank);
  try {
    assert.equal(JSON.parse(dst.pasteDocumentFragment(0, 0, '[]', 0, new Uint8Array(fixture(name)))).ok, true);
    return await xml(dst.exportHwpx());
  } finally { dst.free(); }
}
const tag4 = (s) => Buffer.from(s, 'latin1').readUInt32BE(0);
const controls = (model, pred) => Object.values(model.cs).filter(pred);

test('누름틀: 웹 → 한/글 문서모델의 종류는 %clk, 이름은 CTRL_DATA 꼴(ps 0x21B/0x4000)로 싣는다', () => {
  // 종전: HWPX 철자 CLICK_HERE 를 몰라 %unk 로 실어 한/글이 누름틀을 버렸다(fieldexp/ci.hwpx 로 확인).
  const model = exportModel(fixture('field_fill_seed.hwpx'));
  const fields = controls(model, (c) => c.fb && String(c.fb.pa?.co || '').startsWith('Clickhere'));
  assert.ok(fields.length >= 3, '누름틀 3개 이상');
  for (const f of fields) {
    assert.equal(f.ci >>> 0, tag4('%clk'));
    assert.equal(f.ps?.na, 539);
    assert.equal(f.ps.pa[0].na, 16384);
    assert.ok(f.ps.pa[0].va.length > 0);
  }
  const ends = controls(model, (c) => c.fo && fields.some((f) => model.cs[c.fo] === f));
  assert.equal(ends.length, fields.length);
  for (const e of ends) assert.equal(e.ci, tag4('%clk') & 0xFFFFFF);
});

test('누름틀: 웹 → 한/글 문서모델의 이름은 원본 HWPX 의 name 과 같다', async () => {
  const z = await JSZip.loadAsync(fixture('field_fill_seed.hwpx'));
  const body = await z.file('Contents/section0.xml').async('string');
  const want = [...body.matchAll(/type="CLICK_HERE" name="([^"]*)"/g)].map((m) => m[1]).sort();
  const model = exportModel(fixture('field_fill_seed.hwpx'));
  const got = controls(model, (c) => c.fb && String(c.fb.pa?.co || '').startsWith('Clickhere')).map((f) => f.ps.pa[0].va).sort();
  assert.deepEqual(got, want);
  // 다시 붙이면 같은 이름(문서모델 → HWPX 가져오기)
  const after = await pasteModel(model);
  assert.deepEqual([...after.matchAll(/type="CLICK_HERE" name="([^"]*)"/g)].map((m) => m[1]).sort(), want);
});

test('누름틀·요약 필드 끝(0x08)·inf 행렬: 한/글 문서모델을 거절하지 않고 누름틀 이름을 살린다', async () => {
  // 한/글 2022 가 tests/fixtures/codes_hangul_all.hwpx 를 모두 복사한 문서모델: 배율 행렬 inf·-nan(ind),
  // 요약(%smr) 필드 끝 ci 위 바이트 0x08, 누름틀 끝 0x09, 누름틀 이름은 ps 에만 있다.
  const after = await pasteModel(hancomModel('clipboard_codes.hancom-cfhtml'));
  assert.match(after, /type="CLICK_HERE" name="fld1"/);
  assert.match(after, /type="(SUMMARY|SUMMERY)"/);
  assert.match(after, /e1="inf"/);
});

test('무늬: 문서모델 hs 번호는 HWP5 차례(2 = SLASH, 3 = BACK_SLASH)로 주고받는다', async () => {
  const model = exportModel(fixture('clipboard_fills.hwpx'));
  const hs = [];
  const walk = (o) => { if (o && typeof o === 'object') { if (o.wb && o.wb.hs !== undefined) hs.push(o.wb.hs); Object.values(o).forEach(walk); } };
  walk(model.cs);
  assert.ok(hs.includes(2), 'SLASH 도형은 2 (한/글: 3 이면 BACK_SLASH 로 붙였다)');
  assert.ok(!hs.includes(3));
  const after = await pasteModel(model);
  assert.match(after, /hatchStyle="SLASH"/);
  assert.doesNotMatch(after, /hatchStyle="BACK_SLASH"/);
});

test('그림 효과: 한/글 문서모델·Hwp Native 의 그림자·네온·옅은 테두리·반사를 원본 값 그대로 읽는다', async () => {
  const want = [
    /<hp:shadow style="OUTSIDE" alpha="0.3" radius="300" direction="135" distance="800" alignStyle="TOP_LEFT" rotationStyle="0"><hp:skew x="0" y="0"\/><hp:scale x="1" y="1"\/><hp:effectsColor type="RGB"[^>]*><hp:rgb r="32" g="64" b="128"\/>/,
    /<hp:glow alpha="0.4" radius="700"><hp:effectsColor type="RGB"[^>]*><hp:rgb r="255" g="0" b="0"\/>/,
    /<hp:softEdge radius="500"\/>/,
    /<hp:reflection alignStyle="BOTTOM_LEFT" radius="0" direction="90" distance="300" rotationStyle="0" fadeDirection="90"><hp:skew x="0" y="0"\/><hp:scale x="1" y="-1"\/><hp:alpha start="0.4" end="0"\/><hp:pos start="0" end="0.6"\/>/,
  ];
  for (const [kind, after] of [['json', await pasteModel(hancomModel('clipboard_picture_effects.hancom-cfhtml'))],
    ['native', await pasteNative('clipboard_picture_effects.hwpnative')]]) {
    for (const re of want) assert.match(after, re, kind);
    assert.match(after, /<hp:imgDim dimwidth="9000" dimheight="6000"\/>/, kind + ': 효과 뒤의 원본 크기');
  }
});

test('그림 효과: 웹 → 한/글 문서모델에 한/글 복사본과 같은 ef 꼴로 싣는다', () => {
  const ours = controls(exportModel(fixture('clipboard_picture_effects.hwpx')), (c) => c.rc?.ef?.sh?.ec)[0].rc.ef;
  const theirs = controls(JSON.parse(hancomModel('clipboard_picture_effects.hancom-cfhtml')), (c) => c.rc?.ef?.sh?.ec)[0].rc.ef;
  assert.deepEqual(ours, theirs);
});

test('글맵시: 한/글 문서모델·Hwp Native 를 hp:textart 로 읽는다(종전: 문서모델 거절, Native 는 빈 사각형)', async () => {
  for (const [kind, after] of [['json', await pasteModel(hancomModel('clipboard_textart.hancom-cfhtml'))],
    ['native', await pasteNative('clipboard_textart.hwpnative')]]) {
    assert.match(after, /<hp:textart [^>]*text="글맵시 ABC"/, kind);
    assert.match(after, /<hp:textartPr fontName="함초롬돋움" fontStyle="보통" fontType="TTF" textShape="RECTANGLE" lineSpacing="120" charSpacing="100" align="LEFT">/, kind);
    assert.match(after, /<hc:pt2 x="14173" y="14173"\/>/, kind);
  }
});

test('글맵시: 웹 → 한/글 문서모델의 $tat 는 한/글 복사본과 같은 값을 싣는다', () => {
  const pick = (m) => controls(m, (c) => c.rc?.ci === tag4('$tat'))[0].rc;
  const ours = pick(exportModel(fixture('h2022_object_textart_rect.hwpx')));
  const theirs = pick(JSON.parse(hancomModel('clipboard_textart.hancom-cfhtml')));
  for (const k of ['te', 'x0', 'y0', 'x1', 'y1', 'x2', 'y2', 'x3', 'y3']) assert.equal(ours[k], theirs[k], k);
  for (const k of ['fn', 'fs', 'ft', 'ts', 'ls', 'cs', 'al', 'sty', 'sco', 'sox', 'soy']) assert.equal(ours.tp[k], theirs.tp[k], 'tp.' + k);
});

test('차트: 웹 → 한/글 문서모델은 $cht 개체에 대체 OLE 를 싣고, 한/글 문서모델은 OLE 차트로 읽는다', async () => {
  const model = exportModel(fixture('chart_hangul_caption.hwpx'));
  const chart = controls(model, (c) => c.ci === tag4('$cht'))[0];
  assert.ok(chart, '차트 개체');
  assert.match(chart.ch.bi, /\.OLE$/);
  assert.equal(model.bi.find((b) => b.sr === chart.ch.bi).ty, 'application/ole');
  const ole = Buffer.from(model.bidt[chart.ch.bi], 'base64');
  const z = await JSZip.loadAsync(fixture('chart_hangul_caption.hwpx'));
  assert.ok(ole.equals(Buffer.from(await z.file('BinData/ole1.ole').async('uint8array'))), '원본 BinData/ole1.ole 그대로');
  // 한/글 복사본의 OLE 도 같은 꼴(길이 4바이트 + 복합 문서)
  const theirs = JSON.parse(hancomModel('clipboard_chart.hancom-cfhtml'));
  const theirOle = Buffer.from(theirs.bidt[controls(theirs, (c) => c.ci === tag4('$cht'))[0].ch.bi], 'base64');
  assert.equal(theirOle.subarray(4, 8).toString('hex'), 'd0cf11e0');
  assert.equal(ole.subarray(4, 8).toString('hex'), 'd0cf11e0');
  const after = await pasteModel(hancomModel('clipboard_chart.hancom-cfhtml'));
  // 저장할 때 엔진이 OLE 바이너리를 oleN 으로 이름 짓는다(한/글 저장본과 같은 꼴)
  assert.match(after, /<hp:ole [^>]*binaryItemIDRef="ole\d+"/);
  assert.match(after, /시험 차트 캡션/);
});

test('모르는 개체는 문서모델 전체를 거절하고 문서를 바꾸지 않는다(편집기는 HTML 로 붙인다)', async () => {
  const model = JSON.parse(hancomModel('clipboard_textart.hancom-cfhtml'));
  controls(model, (c) => c.rc?.ci === tag4('$tat'))[0].rc.ci = 1;
  const dst = new HwpDocument(blank);
  try {
    const before = await xml(dst.exportHwpx());
    assert.throws(() => dst.pasteHwpJsonFragment(0, 0, '[]', 0, JSON.stringify(model)), /지원하지 않는.*도형/);
    assert.equal(await xml(dst.exportHwpx()), before);
  } finally { dst.free(); }
});
