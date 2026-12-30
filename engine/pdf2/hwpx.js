// [hwpx-cowork] PDF → HWPX 새 엔진 6단계: HWPX 쓰기.
// 한/글 2022 가 저장하는 꼴 그대로 짓는다(한/글에서 열림을 확인한 생성기 artifacts/genie-answer-20261216/hwpxgen.py 를 옮기고,
// 한/글 저장본(tests/fixtures)의 꼴로 칸 대각선·빗금 무늬·다각형·타원·글맵시·쪽 번호를 더했다).
// 단위: HWPUNIT(1pt = 100). 정의(글자 모양·문단 모양·테두리)는 같은 값이면 하나만 만든다.
import JSZip from 'jszip';
import { serifFace } from './fonts.js';
// 대체 글꼴(한/글 '대체 글꼴'): 그 글꼴이 없는 PC 에서 같은 계열로 — 바탕·명조 계열 → 바탕, 그 밖(고딕) → 맑은 고딕(Windows 기본 글꼴)
// [hwpx-cowork] 2026-12-18 한/글 내장 HFT 글꼴(정답 HWPX: <hh:font face="HCI Poppy" type="HFT">) — TTF 로 적으면 한/글이 다른 글꼴로 그린다
const HFT_FACE = /^HCI /;
const substOf = face => { const sub = serifFace(face) ? '바탕' : '맑은 고딕'; return sub === face ? '' : `<hh:substFont face="${sub}" type="TTF" isEmbedded="0" binaryItemIDRef=""/>`; };

const NS = 'xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" ' +
  'xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" ' +
  'xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" ' +
  'xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" ' +
  'xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:opf="http://www.idpf.org/2007/opf/" xmlns:ooxmlchart="http://www.hancom.co.kr/hwpml/2016/ooxmlchart" ' +
  'xmlns:hwpunitchar="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar" xmlns:epub="http://www.idpf.org/2007/ops" ' +
  'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"';
const LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
const FONT_LANGS = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>';

export const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  // XML 1.0 에 없는 제어 문자는 뺀다
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');
// [hwpx-cowork] 2026-12-18 Y-char: 언어 칸마다 값(라틴 상대 크기·글자 위치 — text.js relLatin/offLatin)
const per7 = (tag, f) => `<hh:${tag} ${LANGS.map(l => `${l}="${f(l)}"`).join(' ')}/>`;
const all7 = (tag, v) => `<hh:${tag} ${LANGS.map(l => `${l}="${v}"`).join(' ')}/>`;
const R = Math.round;

// 한/글 선 굵기 단계(mm)
const WIDTHS = [0.1, 0.12, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
export function borderWidth(hu) {
  const mm = hu * 25.4 / 7200;
  // [hwpx-cowork] 2026-12-18 한/글은 '2 mm' 를 읽지 못해 가장 가는 선으로 그린다(시험 문서 장 표지 이름 상자의 흰 2mm 테두리가 0.1mm 로 — 실측) —
  //   HWPX 값 꼴 그대로 '1.0 mm'·'2.0 mm' 로 쓴다
  const w = WIDTHS.reduce((v, x) => (Math.abs(x - mm) < Math.abs(v - mm) ? x : v));
  return (Number.isInteger(w) ? w.toFixed(1) : String(w)) + ' mm';
}
/** 선 { lw(HU), color, dash } → 칸 테두리 [종류, 굵기, 색] */
export function borderOf(line) {
  if (!line) return null;
  let type = 'SOLID';
  // 한/글 2022 실측(probe/mk-L.mjs): DASH = 토막 ≈ 굵기 × 1.3(점처럼), DOT = 굵기 × 6.7(짧은 줄표), LONG_DASH = 굵기 × 13
  if (line.double) type = 'DOUBLE_SLIM';
  else if (line.dash?.length) { const k = line.dash[0] / Math.max(1, line.lw); type = k <= 3 ? 'DASH' : k <= 10 ? 'DOT' : 'LONG_DASH'; }
  return [type, borderWidth(line.lw), line.color || '#000000'];
}

export class Doc {
  constructor() {
    this.fonts = [];
    this.charprs = []; this.cpKey = new Map();
    this.paraprs = []; this.ppKey = new Map();
    this.bullets = []; this.bulletKey = new Map();
    this.bfs = []; this.bfKey = new Map();
    this.tabprs = ['<hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/>']; this.tabKey = new Map();
    this.styles = [];
    this.bins = [];
    this.id = 1000001;
    this.bf();                    // 1: 빈 테두리
    this.bf({ fill: 'none' });    // 2: 글자 테두리용
  }
  nid() { return this.id++; }

  font(face) {
    let i = this.fonts.indexOf(face);
    if (i < 0) { this.fonts.push(face); i = this.fonts.length - 1; }
    return i;
  }

  /** 글자 모양: { size(HU), color, bold, italic, font, spacing(자간 %), ratio(장평 %), underline(#색), strike(#색), script(1 위·2 아래), shade } */
  cp({ size = 1000, color = '#000000', bold = false, italic = false, font = '함초롬바탕', spacing = 0, ratio = 100, underline = null, strike = null, script = 0, shade = 'none', fontSpace = 1, offset = 0, relLatin = 100, offLatin = 0, relAll = 100, shadow = null } = {}) {
    size = Math.max(100, R(size)); spacing = Math.max(-50, Math.min(50, R(spacing)));
    // 장평: 숫자 하나 또는 언어 칸별 객체({hangul, latin, …} — 대체 글꼴 폭 보정 fontfit.js). 한/글은 정수 %, 50~200.
    const rat = l => Math.max(50, Math.min(200, R(typeof ratio === 'object' ? (ratio[l] ?? 100) : ratio)));
    if (typeof ratio === 'object' && LANGS.every(l => rat(l) === rat('hangul'))) ratio = rat('hangul');
    if (typeof ratio !== 'object') ratio = rat('hangul');
    const key = [size, color, +bold, +italic, font, spacing, typeof ratio === 'object' ? LANGS.map(rat).join(',') : ratio, underline, strike, script, shade, fontSpace, R(offset), R(relLatin), R(offLatin), R(relAll), shadow || ''].join('|');
    if (this.cpKey.has(key)) return this.cpKey.get(key);
    const i = this.charprs.length, f = this.font(font);
    const ul = underline ? `<hh:underline type="BOTTOM" shape="SOLID" color="${underline}"/>` : '<hh:underline type="NONE" shape="SOLID" color="#000000"/>';
    const so = strike ? `<hh:strikeout shape="SOLID" color="${strike}"/>` : '<hh:strikeout shape="NONE" color="#000000"/>';
    this.charprs.push(`<hh:charPr id="${i}" height="${size}" textColor="${color}" shadeColor="${shade}" useFontSpace="${fontSpace ? 1 : 0}" useKerning="0" symMark="NONE" borderFillIDRef="2">` +
      `<hh:fontRef ${LANGS.map(l => `${l}="${f}"`).join(' ')}/><hh:ratio ${LANGS.map(l => `${l}="${rat(l)}"`).join(' ')}/>${all7('spacing', spacing)}${per7('relSz', l => Math.max(10, Math.min(250, R(relAll * (l === 'latin' ? relLatin : 100) / 100))))}${per7('offset', l => Math.max(-100, Math.min(100, R(offset) + (l === 'latin' ? R(offLatin) : 0))))}` +
      `${italic ? '<hh:italic/>' : ''}${bold ? '<hh:bold/>' : ''}${ul}${so}<hh:outline type="NONE"/>` +
      `${shadow ? (([t, c, x, y]) => `<hh:shadow type="${t}" color="${c}" offsetX="${R(x / 2.08)}" offsetY="${R(y / 2.08)}"/>`)(shadow.split('|')) : '<hh:shadow type="NONE" color="#B2B2B2" offsetX="10" offsetY="10"/>'}${script === 1 ? '<hh:supscript/>' : script === 2 ? '<hh:subscript/>' : ''}</hh:charPr>`);
    this.cpKey.set(key, i);
    return i;
  }

  tabPr(stops) {
    if (!stops?.length) return 0;
    const key = stops.map(s => `${s.pos}${s.type || 'L'}`).join(',');
    if (this.tabKey.has(key)) return this.tabKey.get(key);
    const i = this.tabprs.length;
    const item = (s, k) => `<hh:tabItem pos="${R(s.pos * k)}" type="${s.type || 'LEFT'}" leader="${s.leader || 'NONE'}"${k === 1 ? ' unit="HWPUNIT"' : ''}/>`;
    this.tabprs.push(`<hh:tabPr id="${i}" autoTabLeft="0" autoTabRight="0"><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">` +
      `${stops.map(s => item(s, 1)).join('')}</hp:case><hp:default>${stops.map(s => item(s, 2)).join('')}</hp:default></hp:switch></hh:tabPr>`);
    this.tabKey.set(key, i);
    return i;
  }

  /** 문단 모양. line = 줄 간격 값(FIXED 면 HU, PERCENT 면 %), indent = 첫 줄 들여쓰기(+)·내어쓰기(−) */
  pp({ align = 'LEFT', left = 0, right = 0, indent = 0, prev = 0, next = 0, line = 160, lineType = 'PERCENT', border = 1, boff = [0, 0, 0, 0], tab = 0, pbb = 0, wordWrap = false, squeeze = false, bullet = 0, condense = 0 } = {}) {
    [left, right, indent, prev, next, line] = [left, right, indent, prev, next, line].map(R);
    const key = [align, left, right, indent, prev, next, line, lineType, border, boff.join(','), tab, pbb, +wordWrap, +squeeze, bullet, condense].join('|');
    if (this.ppKey.has(key)) return this.ppKey.get(key);
    const i = this.paraprs.length;
    const m = `<hh:margin><hc:intent value="${indent}" unit="HWPUNIT"/><hc:left value="${left}" unit="HWPUNIT"/><hc:right value="${right}" unit="HWPUNIT"/>` +
      `<hc:prev value="${prev}" unit="HWPUNIT"/><hc:next value="${next}" unit="HWPUNIT"/></hh:margin><hh:lineSpacing type="${lineType}" value="${line}" unit="HWPUNIT"/>`;
    const brk = wordWrap ? 'BREAK_WORD' : 'KEEP_WORD';   // [hwpx-cowork] 2026-12-29 이름과 뜻이 반대다(한/글 2022 실측): KEEP_WORD = 글자 단위, BREAK_WORD = 어절 단위(wrapjoin.js)
    this.paraprs.push(`<hh:paraPr id="${i}" tabPrIDRef="${tab}" condense="${Math.max(0, Math.min(75, Math.round(condense)))}" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0">` +
      `<hh:align horizontal="${align}" vertical="BASELINE"/><hh:heading type="${bullet ? 'BULLET' : 'NONE'}" idRef="${bullet || 0}" level="0"/>` +
      `<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="${brk}" widowOrphan="0" keepWithNext="0" keepLines="0" pageBreakBefore="${pbb}" lineWrap="${squeeze ? 'SQUEEZE' : 'BREAK'}"/>` +
      `<hh:autoSpacing eAsianEng="0" eAsianNum="0"/><hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar">${m}</hp:case>` +
      `<hp:default>${m}</hp:default></hp:switch><hh:border borderFillIDRef="${border}" offsetLeft="${boff[0]}" offsetRight="${boff[1]}" offsetTop="${boff[2]}" offsetBottom="${boff[3]}" connect="0" ignoreMargin="0"/></hh:paraPr>`);
    this.ppKey.set(key, i);
    return i;
  }

  /**
   * 글머리표 정의(문단 모양의 bullet 에 준다). 한/글 2022: 글 시작 = 문단 왼쪽 여백 + 글머리 글자 크기(1em) + widthAdjust + textOffset(HWPUNIT),
   * 이어지는 줄은 글 시작에 맞춰 자동으로 내어 쓴다(autoIndent). image = 그림 글머리표의 그림 id(그림은 글자 크기 정사각으로 그려진다).
   */
  bullet({ char = '•', cp = 4294967295, widthAdjust = 0, textOffset = 0, image = null } = {}) {
    const key = [char, cp, R(widthAdjust), R(textOffset), image].join('|');
    if (this.bulletKey.has(key)) return this.bulletKey.get(key);
    const id = this.bullets.length + 1;
    const head = `<hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="${R(widthAdjust)}" textOffsetType="HWPUNIT" textOffset="${R(textOffset)}" numFormat="DIGIT" charPrIDRef="${cp}" checkable="0"/>`;
    this.bullets.push(image
      ? `<hh:bullet id="${id}" char="●" useImage="1"><hc:img binaryItemIDRef="${image}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/>${head}</hh:bullet>`
      : `<hh:bullet id="${id}" char="${esc(char)}" useImage="0">${head}</hh:bullet>`);
    this.bulletKey.set(key, id);
    return id;
  }

  /**
   * 테두리·배경. 변 = [종류, '0.12 mm', '#색'] | null. fill = '#색'|'none'|null.
   * slash(／)·backSlash(＼) = [종류, 굵기, 색] — 칸 대각선.  hatch = { style, color } — 빗금 무늬(HORIZONTAL·VERTICAL·SLASH·BACK_SLASH·CROSS·CROSS_DIAGONAL)
   */
  bf({ left = null, right = null, top = null, bottom = null, fill = null, slash = null, backSlash = null, hatch = null, all = null, image = null } = {}) {
    if (all) left = right = top = bottom = all;
    const key = JSON.stringify([left, right, top, bottom, fill, slash, backSlash, hatch, image]);
    if (this.bfKey.has(key)) return this.bfKey.get(key);
    const i = this.bfs.length + 1;
    const b = (tag, v) => (v ? `<hh:${tag} type="${v[0]}" width="${v[1]}" color="${v[2]}"/>` : `<hh:${tag} type="NONE" width="0.1 mm" color="#000000"/>`);
    let fb = '';
    if (fill != null || hatch) {
      const face = fill ?? '#FFFFFF';
      fb = `<hc:fillBrush><hc:winBrush faceColor="${face}" hatchColor="${hatch ? hatch.color : '#999999'}"${hatch ? ` hatchStyle="${hatch.style}"` : ''} alpha="0"/></hc:fillBrush>`;
    }
    // 그림 채우기(원본 한/글 문서의 칸 그림 바탕 — '프로그램 n' 띠): 칸 크기에 맞춤
    if (image) fb = `<hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${image}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush>`;
    const diag = slash || backSlash;
    this.bfs.push(`<hh:borderFill id="${i}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="${slash ? 'CENTER' : 'NONE'}" Crooked="0" isCounter="0"/><hh:backSlash type="${backSlash ? 'CENTER' : 'NONE'}" Crooked="0" isCounter="0"/>` +
      `${b('leftBorder', left)}${b('rightBorder', right)}${b('topBorder', top)}${b('bottomBorder', bottom)}` +
      `<hh:diagonal type="${diag ? diag[0] : 'SOLID'}" width="${diag ? diag[1] : '0.1 mm'}" color="${diag ? diag[2] : '#000000'}"/>${fb}</hh:borderFill>`);
    this.bfKey.set(key, i);
    return i;
  }

  bin(data, ext = 'png') {
    const name = 'image' + (this.bins.length + 1);
    this.bins.push({ name, data, ext });
    return name;
  }

  /** [hwpx-cowork] 2026-12-28 바탕글 = 함초롬바탕 10pt·160%. 예전에는 맨 처음 만든 글자 모양(빈 문단의 1pt)을 가리켜 새 문단이 1pt 로 써졌다 */
  normalStyle() {
    if (!this.styles.length) this.styles.push({ name: '바탕글', eng: 'Normal', pp: this.pp({ align: 'JUSTIFY', line: 160 }), cp: this.cp({ size: 1000 }) });
  }

  headerXml(secCnt) {
    if (!this.fonts.length) this.font('함초롬바탕');
    if (!this.charprs.length) this.cp();
    if (!this.paraprs.length) this.pp();
    this.normalStyle();
    const fonts = FONT_LANGS.map(lang => `<hh:fontface lang="${lang}" fontCnt="${this.fonts.length}">` + this.fonts.map((f, k) =>
      `<hh:font id="${k}" face="${esc(f)}" type="${HFT_FACE.test(f) ? 'HFT' : 'TTF'}" isEmbedded="0">${HFT_FACE.test(f) ? '' : substOf(f)}<hh:typeInfo familyType="FCAT_GOTHIC" weight="6" proportion="0" contrast="0" strokeVariation="1" armStyle="1" letterform="1" midline="1" xHeight="1"/></hh:font>`).join('') + '</hh:fontface>').join('');
    const styles = this.styles.map((s, i) => `<hh:style id="${i}" type="${s.type || 'PARA'}" name="${esc(s.name)}" engName="${esc(s.eng || '')}" paraPrIDRef="${s.pp}" charPrIDRef="${s.cp}" nextStyleIDRef="${s.type === 'CHAR' ? 0 : i}" langID="1042" lockForm="0"/>`).join('');
    const numbering = '<hh:numberings itemCnt="1"><hh:numbering id="1" start="0">' + [1, 2, 3, 4, 5, 6, 7].map(l =>
      `<hh:paraHead start="1" level="${l}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0">^${l}.</hh:paraHead>`).join('') + '</hh:numbering></hh:numberings>';
    return `${DECL}<hh:head ${NS} version="1.5" secCnt="${secCnt}"><hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/><hh:refList>` +
      `<hh:fontfaces itemCnt="7">${fonts}</hh:fontfaces><hh:borderFills itemCnt="${this.bfs.length}">${this.bfs.join('')}</hh:borderFills>` +
      `<hh:charProperties itemCnt="${this.charprs.length}">${this.charprs.join('')}</hh:charProperties><hh:tabProperties itemCnt="${this.tabprs.length}">${this.tabprs.join('')}</hh:tabProperties>${numbering}${this.bullets.length ? `<hh:bullets itemCnt="${this.bullets.length}">${this.bullets.join('')}</hh:bullets>` : ''}` +
      `<hh:paraProperties itemCnt="${this.paraprs.length}">${this.paraprs.join('')}</hh:paraProperties><hh:styles itemCnt="${this.styles.length}">${styles}</hh:styles></hh:refList>` +
      '<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>' +
      '<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption><hh:trackchageConfig flags="56"/></hh:head>';
  }

  /** sections = [본문 XML], masters = [{ type:'BOTH'|'ODD'|'EVEN', paras:[XML] }] → HWPX 바이트 */
  async save(sections, { title = '', masters = [] } = {}) {
    // 쓰이지 않는 그림 자료는 싣지 않는다(칸 그림 채우기를 BMP 로 바꾸면 같은 그림의 PNG 는 남는다)
    const header = this.headerXml(sections.length);
    const used = new Set();
    for (const t of [header, ...sections, ...masters.flatMap(m => m.paras)]) for (const m of String(t).matchAll(/binaryItemIDRef="([^"]+)"/g)) used.add(m[1]);
    const bins = this.bins.filter(b => used.has(b.name));
    let items = masters.map((_, k) => `<opf:item id="masterpage${k}" href="Contents/masterpage${k}.xml" media-type="application/xml"/>`).join('');
    items += sections.map((_, k) => `<opf:item id="section${k}" href="Contents/section${k}.xml" media-type="application/xml"/>`).join('');
    items += bins.map(b => `<opf:item id="${b.name}" href="BinData/${b.name}.${b.ext}" media-type="image/${b.ext === 'jpg' ? 'jpeg' : b.ext}" isEmbeded="1"/>`).join('');
    const spine = '<opf:itemref idref="header" linear="yes"/>' + sections.map((_, k) => `<opf:itemref idref="section${k}" linear="yes"/>`).join('');
    const hpf = `${DECL}<opf:package ${NS} version="" unique-identifier="" id=""><opf:metadata><opf:title>${esc(title)}</opf:title><opf:language>ko</opf:language></opf:metadata>` +
      `<opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${items}` +
      `<opf:item id="settings" href="settings.xml" media-type="application/xml"/></opf:manifest><opf:spine>${spine}</opf:spine></opf:package>`;
    const zip = new JSZip();
    zip.file('mimetype', 'application/hwp+zip', { compression: 'STORE' });
    zip.file('version.xml', `${DECL}<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="1" buildNumber="0" os="1" xmlVersion="1.5" application="Hancom Office Hangul" appVersion="12, 0, 0, 3146 WIN32LEWindows_10"/>`);
    zip.file('META-INF/container.xml', `${DECL}<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`);
    zip.file('META-INF/manifest.xml', `${DECL}<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`);
    zip.file('Contents/content.hpf', hpf);
    zip.file('Contents/header.xml', header);
    sections.forEach((s, k) => zip.file(`Contents/section${k}.xml`, `${DECL}<hs:sec ${NS}>${s}</hs:sec>`));
    masters.forEach((m, k) => zip.file(`Contents/masterpage${k}.xml`,
      `${DECL}<masterPage ${NS} id="masterpage${k}" type="${m.type || 'BOTH'}" pageNumber="0" pageDuplicate="0" pageFront="0">${sublist(m.paras)}</masterPage>`));
    for (const b of bins) zip.file(`BinData/${b.name}.${b.ext}`, b.data, { compression: b.ext === 'bmp' ? 'DEFLATE' : 'STORE' });
    zip.file('settings.xml', `${DECL}<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>`);
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }
}

// ---------- 본문 조각 ----------
const TAB = '<hp:tab width="0" leader="0" type="1"/>';
/** 글(\n = 줄 나눔, \t = 탭) + 같은 run 안 앞에 붙는 개체·조판 부호(extra) */
export function run(text, cp, extra = '') {
  let t = '';
  const tx = s => (s ? '<hp:t>' + String(s).split('\n').map(p => p.split('\t').map(q => esc(q).replace(/\u2007/g, '<hp:fwSpace/>')).join(TAB)).join('<hp:lineBreak/>') + '</hp:t>' : '');
  // [hwpx-cowork] 2026-12-18 고침 AD-글자그림: 글 안의 그림 자리표(평면 16 사용자 영역, inlineMark)는 그 자리에 글자처럼 놓인 개체 XML 로
  if (text != null && text !== '' && INLINE.test(text)) {
    for (const part of String(text).split(INLINE_SPLIT)) { const x = part && inlineObjs.get(part.codePointAt(0)); t += x && [...part].length === 1 ? x : tx(part); }
  } else if (text != null && text !== '') t = tx(text);
  return `<hp:run charPrIDRef="${cp}">${extra}${t}</hp:run>`;
}
// [hwpx-cowork] 2026-12-18 고침 AD-글자그림: 그림 자리표 글자(U+100000~) → 개체 XML. 변환 하나가 끝나면 그 변환이 넣은 것을 지운다(inlineDrop)
const INLINE = /[\u{100000}-\u{10FFFD}]/u, INLINE_SPLIT = /([\u{100000}-\u{10FFFD}])/u;
const inlineObjs = new Map();
let inlineNext = 0;
export function inlineMark(xml) {
  let cp;
  for (let i = 0; i < 65000; i++) { cp = 0x100000 + (inlineNext++ % 65000); if (!inlineObjs.has(cp)) break; }
  inlineObjs.set(cp, xml);
  return cp;
}
export function inlineDrop(cps) { for (const cp of cps) inlineObjs.delete(cp); }
export function para(runs, pp, { style = 0, cpEmpty = 0, pageBreak = 0, columnBreak = 0 } = {}) {
  const body = (Array.isArray(runs) ? runs.join('') : runs) || `<hp:run charPrIDRef="${cpEmpty}"/>`;
  return `<hp:p id="0" paraPrIDRef="${pp}" styleIDRef="${style}" pageBreak="${pageBreak}" columnBreak="${columnBreak}" merged="0">${body}</hp:p>`;
}
export function sublist(paras, valign = 'TOP', direction = 'HORIZONTAL') {
  return `<hp:subList id="" textDirection="${direction}" lineWrap="BREAK" vertAlign="${valign}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paras.join('')}</hp:subList>`;
}
/** 개체 자리. treat=1 글자처럼. 아니면 vrel/hrel(PAPER·PAGE·PARA·COLUMN) 기준 offset */
export function pos({ treat = 1, vrel = 'PARA', hrel = 'PARA', vo = 0, ho = 0, flow = 1, overlap = 0 } = {}) {
  return `<hp:pos treatAsChar="${treat}" affectLSpacing="0" flowWithText="${flow}" allowOverlap="${overlap}" holdAnchorAndSO="0" vertRelTo="${vrel}" horzRelTo="${hrel}" vertAlign="TOP" horzAlign="LEFT" vertOffset="${R(vo)}" horzOffset="${R(ho)}"/>`;
}
export const paperPos = (x, y) => pos({ treat: 0, vrel: 'PAPER', hrel: 'PAPER', vo: y, ho: x, flow: 0, overlap: 1 });
const sz = (w, h) => `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>`;
const om = (l = 0, r = 0, t = 0, b = 0) => `<hp:outMargin left="${l}" right="${r}" top="${t}" bottom="${b}"/>`;
const comp = (w, h) => `<hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="0" height="0"/><hp:flip horizontal="0" vertical="0"/>` +
  `<hp:rotationInfo angle="0" centerX="${w >> 1}" centerY="${h >> 1}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>` +
  '<hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>';
function lineShape(color, width, style = 'SOLID') {
  if (!color || !(width > 0)) return '<hp:lineShape color="#000000" width="0" style="NONE" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>';
  return `<hp:lineShape color="${color}" width="${Math.max(1, R(width))}" style="${style}" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="SMALL_SMALL" tailSz="SMALL_SMALL" outlineStyle="NORMAL" alpha="0"/>`;
}
// 그리기 개체 선 종류 — 한/글 2022 실측(probe/mk-L2.mjs): DASH = 토막 ≈ 굵기×1.5(점처럼), DOT = ×7.5, LONG_DASH = ×15 (칸 테두리와 같은 갈래)
const dashStyle = l => { if (!l?.dash?.length) return 'SOLID'; const k = l.dash[0] / Math.max(1, l.lw || 1); return k <= 3 ? 'DASH' : k <= 10 ? 'DOT' : 'LONG_DASH'; };
function fillXml(fill, hatch, clear = 0) {   // clear: 투명도 0~255(한/글 2022 실측 — [hwpx-cowork] 2026-12-28)
  if (!fill && !hatch) return '';
  return `<hc:fillBrush><hc:winBrush faceColor="${fill || '#FFFFFF'}" hatchColor="${hatch ? hatch.color : '#000000'}"${hatch ? ` hatchStyle="${hatch.style}"` : ''} alpha="${clear}"/></hc:fillBrush>`;
}
const SHADOW = '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>';
const head = (doc, tag, { z = 0, wrap = 'BEHIND_TEXT', extra = '' }) =>
  `<hp:${tag} id="${doc.nid()}" zOrder="${z}" numberingType="NONE" textWrap="${wrap}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${doc.nid()}"${extra}>`;

/** 사각형(글상자). paras 가 있으면 글상자. o = { fill, hatch, line:{color,lw,dash}, ratio(둥근 모서리 %), paras, valign, margin, p, wrap, z } */
export function rect(doc, w, h, o = {}) {
  w = Math.max(1, R(w)); h = Math.max(1, R(h));
  const m = o.margin || [0, 0, 0, 0];
  const dt = o.paras ? `<hp:drawText lastWidth="${w}" name="" editable="0">${sublist(o.paras, o.valign || 'TOP', o.direction || 'HORIZONTAL')}<hp:textMargin left="${m[0]}" right="${m[1]}" top="${m[2]}" bottom="${m[3]}"/></hp:drawText>` : '';
  return head(doc, 'rect', { z: o.z, wrap: o.wrap, extra: ` ratio="${R(o.ratio || 0)}"` }) + comp(w, h) + lineShape(o.line?.color, o.line?.lw, dashStyle(o.line)) + (o.image ? `<hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${o.image}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush>` : fillXml(o.fill, o.hatch, o.clear)) + SHADOW + dt +
    `<hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/>` + sz(w, h) + (o.p || pos()) + om() + '</hp:rect>';
}
export function ellipse(doc, w, h, o = {}) {
  w = Math.max(1, R(w)); h = Math.max(1, R(h));
  return head(doc, 'ellipse', { z: o.z, wrap: o.wrap, extra: ' intervalDirty="0" hasArcPr="0" arcType="NORMAL"' }) + comp(w, h) + lineShape(o.line?.color, o.line?.lw) + fillXml(o.fill) + SHADOW +
    `<hc:center x="${w >> 1}" y="${h >> 1}"/><hc:ax1 x="${w}" y="${h >> 1}"/><hc:ax2 x="${w >> 1}" y="${h}"/><hc:start1 x="${w}" y="${h >> 1}"/><hc:end1 x="${w}" y="${h >> 1}"/><hc:start2 x="${w}" y="${h >> 1}"/><hc:end2 x="${w}" y="${h >> 1}"/>` +
    sz(w, h) + (o.p || pos()) + om() + '</hp:ellipse>';
}
/** 선: (x1,y1)→(x2,y2) 는 선 상자 안 좌표 */
export function line(doc, x1, y1, x2, y2, o = {}) {
  const w = Math.max(1, R(Math.abs(x2 - x1))), h = Math.max(1, R(Math.abs(y2 - y1)));
  const x0 = Math.min(x1, x2), y0 = Math.min(y1, y2);
  return head(doc, 'line', { z: o.z, wrap: o.wrap, extra: ' isReverseHV="0"' }) + comp(w, h) + lineShape(o.color || '#000000', o.lw || 10, dashStyle(o)) + SHADOW +
    `<hc:startPt x="${R(x1 - x0)}" y="${R(y1 - y0)}"/><hc:endPt x="${R(x2 - x0)}" y="${R(y2 - y0)}"/>` + sz(w, h) + (o.p || pos()) + om() + '</hp:line>';
}
/** 다각형: pts = 상자 안 좌표 목록(닫힌 꼴이면 첫 점을 끝에 한 번 더) */
export function polygon(doc, w, h, pts, o = {}) {
  w = Math.max(1, R(w)); h = Math.max(1, R(h));
  return head(doc, 'polygon', { z: o.z, wrap: o.wrap }) + comp(w, h) + lineShape(o.line?.color, o.line?.lw) + fillXml(o.fill) + SHADOW +
    pts.map(p => `<hc:pt x="${R(p[0])}" y="${R(p[1])}"/>`).join('') + sz(w, h) + (o.p || pos()) + om() + '</hp:polygon>';
}
/** 그림. w,h = 보이는 크기(HU) */
export function pic(doc, binName, w, h, o = {}) {
  w = Math.max(1, R(w)); h = Math.max(1, R(h));
  return `<hp:pic id="${doc.nid()}" zOrder="${o.z || 0}" numberingType="PICTURE" textWrap="${o.wrap || 'TOP_AND_BOTTOM'}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${doc.nid()}" reverse="0">` +
    `<hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/>` +
    `<hp:rotationInfo angle="0" centerX="${w >> 1}" centerY="${h >> 1}" rotateimage="1"/><hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>` +
    '<hc:scaMatrix e1="1.000000" e2="0" e3="0" e4="0" e5="1.000000" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>' +
    `<hc:img binaryItemIDRef="${binName}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${w}" y="0"/><hc:pt2 x="${w}" y="${h}"/><hc:pt3 x="0" y="${h}"/></hp:imgRect>` +
    `<hp:imgClip left="0" right="${w}" top="0" bottom="${h}"/><hp:inMargin left="0" right="0" top="0" bottom="0"/><hp:imgDim dimwidth="${w}" dimheight="${h}"/><hp:effects/>` +
    sz(w, h) + (o.p || pos()) + om() + '</hp:pic>';
}
/**
 * 글맵시(돌린 글줄용): 한/글에서 글자를 눕힌 채 두는 개체는 글맵시뿐이다(실측 — engine/pdf-flow-textart.js 와 같은 꼴).
 * box = 쪽에서의 상자(HU), angle = 90|270, text, face, color
 */
export function textArt(doc, box, { angle, text, face, color, p, z = 0, wrap = 'IN_FRONT_OF_TEXT', len = 0, tall = 0, bold = false }) {
  const ORG = 14173;
  const W = Math.max(1, R(box.x1 - box.x0)), H = Math.max(1, R(box.y1 - box.y0));
  // [hwpx-cowork] 2026-12-28 비스듬한 글줄(90° 단위가 아님): len × tall 상자를 가운데에서 angle 만큼 돌리고, 돌린 바깥 상자(W × H)를 자리로 쓴다
  const slant = len > 0;
  const upright = !slant && angle !== 90 && angle !== 270;
  const w = slant ? R(len) : upright ? W : H, h = slant ? R(tall) : upright ? H : W;
  const dx = upright ? 0 : slant ? Math.trunc((w - W) / 2) : Math.trunc((w - h) / 2), dy = slant ? Math.trunc((H - h) / 2) : dx;
  const co = Math.cos(angle * Math.PI / 180), si = Math.sin(angle * Math.PI / 180), f6 = v => +v.toFixed(6);
  const rot = slant ? { e1: f6(co), e2: f6(-si), e3: Math.trunc(w / 2 - w / 2 * co + h / 2 * si), e4: f6(si), e5: f6(co), e6: Math.trunc(h / 2 - w / 2 * si - h / 2 * co) } : upright ? { e1: 1, e2: 0, e3: 0, e4: 0, e5: 1, e6: 0 }
    : angle === 90 ? { e1: 0, e2: -1, e3: Math.trunc(w / 2 + h / 2), e4: 1, e5: 0, e6: Math.trunc(h / 2 - w / 2) }
      : { e1: 0, e2: 1, e3: Math.trunc(w / 2 - h / 2), e4: -1, e5: 0, e6: Math.trunc(w / 2 + h / 2) };
  const id = doc.nid();
  return `<hp:textart id="${id}" zOrder="${z}" numberingType="PICTURE" textWrap="${wrap}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${id}" text="${esc(text)}">` +
    `<hp:offset x="${(-dx) >>> 0}" y="${dy}"/><hp:orgSz width="${ORG}" height="${ORG}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/>` +
    `<hp:rotationInfo angle="${upright ? 0 : R(angle)}" centerX="${Math.trunc(W / 2)}" centerY="${Math.trunc(H / 2)}" rotateimage="1"/><hp:renderingInfo>` +
    `<hc:transMatrix e1="1" e2="0" e3="${-dx}" e4="0" e5="1" e6="${dy}"/><hc:scaMatrix e1="${+(w / ORG).toFixed(6)}" e2="0" e3="0" e4="0" e5="${+(h / ORG).toFixed(6)}" e6="0"/>` +
    `<hc:rotMatrix e1="${rot.e1}" e2="${rot.e2}" e3="${rot.e3}" e4="${rot.e4}" e5="${rot.e5}" e6="${rot.e6}"/></hp:renderingInfo>` +
    '<hp:lineShape color="#000000" width="0" style="NONE" endCap="ROUND" headStyle="NORMAL" tailStyle="NORMAL" headfill="0" tailfill="0" headSz="SMALL_SMALL" tailSz="SMALL_SMALL" outlineStyle="INNER" alpha="0"/>' +
    `<hc:fillBrush><hc:winBrush faceColor="${color || '#000000'}" hatchColor="#000000" alpha="0"/></hc:fillBrush>${SHADOW}` +
    `<hc:pt0 x="0" y="0"/><hc:pt1 x="${ORG}" y="0"/><hc:pt2 x="${ORG}" y="${ORG}"/><hc:pt3 x="0" y="${ORG}"/>` +
    `<hp:textartPr fontName="${esc(face)}" fontStyle="${bold ? '굵게' : '보통'}" fontType="TTF" textShape="RECTANGLE" lineSpacing="120" charSpacing="100" align="LEFT"><hp:shadow type="NONE" color="#000000" offsetX="0" offsetY="0" alpha="0"/></hp:textartPr>` +
    sz(W, H) + (p || paperPos(box.x0, box.y0)) + om() + '</hp:textart>';
}

/** 표 칸. bf = 테두리 id */
export function cell(paras, c, r, w, h, bf, { cs = 1, rs = 1, valign = 'CENTER', margin = [0, 0, 0, 0], header = false } = {}) {
  return `<hp:tc name="" header="${header ? 1 : 0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="${bf}">${sublist(paras, valign)}` +
    `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="${cs}" rowSpan="${rs}"/><hp:cellSz width="${R(w)}" height="${R(h)}"/>` +
    `<hp:cellMargin left="${R(margin[0])}" right="${R(margin[1])}" top="${R(margin[2])}" bottom="${R(margin[3])}"/></hp:tc>`;
}
/** 표. rows = [[tc…]…](행마다 그 행에서 시작하는 칸), colW·rowH = 열 폭·행 높이 목록 */
export function table(doc, rows, colW, rowH, { p, wrap = 'TOP_AND_BOTTOM', pageBreak = 'CELL', margin = [0, 0, 0, 0], repeatHeader = false } = {}) {
  const w = colW.reduce((a, b) => a + b, 0), h = rowH.reduce((a, b) => a + b, 0);
  return `<hp:tbl id="${doc.nid()}" zOrder="1" numberingType="NONE" textWrap="${wrap}" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="${pageBreak}" repeatHeader="${repeatHeader ? 1 : 0}" ` +
    `rowCnt="${rows.length}" colCnt="${colW.length}" cellSpacing="0" borderFillIDRef="1" noAdjust="0">${sz(R(w), R(h))}${p || pos()}${om(...margin.map(v => R(Math.max(0, v))))}` +
    `<hp:inMargin left="0" right="0" top="0" bottom="0"/>${rows.map(r => `<hp:tr>${r.join('')}</hp:tr>`).join('')}</hp:tbl>`;
}
/** 쪽 번호(현재 쪽) 조판 부호 */
export const pageNumber = (prefix = '') => `<hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="${esc(prefix)}" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl>`;

/** 구역 정의(첫 문단 첫 run 에 넣는다). masters = 바탕쪽 번호 목록 */
export function secPr({ pw, ph, left, right, top, bottom, header = 0, footer = 0, pageStart = 0, masters = [] }) {
  const pbf = t => `<hp:pageBorderFill type="${t}" borderFillIDRef="1" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER"><hp:offset left="1417" right="1417" top="1417" bottom="1417"/></hp:pageBorderFill>`;
  const note = (suffix, len, place) => `<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="${suffix}" supscript="0"/><hp:noteLine length="${len}" type="SOLID" width="0.12 mm" color="#000000"/>`;
  return '<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="1" ' +
    `memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="${masters.length}"><hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>` +
    `<hp:startNum pageStartsOn="BOTH" page="${pageStart}" pic="0" tbl="0" equation="0"/>` +
    '<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>' +
    '<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>' +
    `<hp:pagePr landscape="${pw > ph ? 'NARROWLY' : 'WIDELY'}" width="${R(Math.min(pw, ph))}" height="${R(Math.max(pw, ph))}" gutterType="LEFT_ONLY">` +
    `<hp:margin header="${R(header)}" footer="${R(footer)}" gutter="0" left="${R(left)}" right="${R(right)}" top="${R(top)}" bottom="${R(bottom)}"/></hp:pagePr>` +
    `<hp:footNotePr>${note(')', -1)}<hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="EACH_COLUMN" beneathText="0"/></hp:footNotePr>` +
    `<hp:endNotePr>${note(')', 14692344)}<hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/><hp:numbering type="CONTINUOUS" newNum="1"/><hp:placement place="END_OF_DOCUMENT" beneathText="0"/></hp:endNotePr>` +
    pbf('BOTH') + pbf('EVEN') + pbf('ODD') + masters.map(k => `<hp:masterPage idRef="masterpage${k}"/>`).join('') + '</hp:secPr>' +
    '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>';
}
export function headerCtrl(doc, paras, kind = 'header') {
  const tag = kind === 'header' ? 'hp:header' : 'hp:footer';
  return `<hp:ctrl><${tag} id="${doc.nid() % 100000}" applyPageType="BOTH">${sublist(paras)}</${tag}></hp:ctrl>`;
}
