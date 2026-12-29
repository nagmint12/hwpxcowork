// 서식 조회·선택 범위 적용. 기존 모양 XML을 복제하여 명시한 속성만 바꾼다.
// 코드포인트 좌표는 최종본 기준이며 메모/개체/변경 표식은 다시 만들지 않는다.
import { createHash } from 'node:crypto';
import { Section, isObjectAnchor } from './section.js';
import { EngineError, quote, someOf, withWhere } from './errors.js';
import { scan, scanShared, firstTag, attr, attrs, escapeAttr, escapeText, decodeEntities } from './xmlscan.js';
import { replacementShapes, projectTextFormats } from './format-projection.js';
import { borderSides, privateStyleChar, styleKey, styleParagraphFields } from './style-properties.js';
import { lineSpec, patchBorderFill } from './table-edit.js';
export { replacementShapes, projectTextFormats } from './format-projection.js';

const fail = (code, message) => { throw new EngineError(code, message); };
const LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
// [hwpx-cowork] 2026-10-30: 한/글 글자 모양의 자주 쓰는 속성 — 취소선·위첨자·아래첨자·장평·자간·음영 색도
const CHAR_KEYS = ['font', 'sizePt', 'bold', 'italic', 'underline', 'color', 'strikeout', 'superscript', 'subscript', 'ratioPct', 'spacingPct', 'shadeColor'];
// [hwpx-cowork] oneLine = 한/글 문단 모양 '한 줄로 입력'(hh:breakSetting lineWrap SQUEEZE — 넘치면 자간을 줄여 한 줄에)
// [hwpx-cowork] 2026-11-17 pageBreakBefore = 이 문단 앞에서 강제로 쪽을 나눈다(true: 문단 태그 pageBreak="1" — 한/글 Ctrl+Enter, 표준서식의 '장은 새 쪽에서'.
// false: 문단 태그를 끄고 문단 모양의 '문단 앞에서 항상 쪽 나눔'(breakSetting pageBreakBefore)도 그 문단만 끈다). 한/글 2022 실측: 둘은 따로 저장되고
// 어느 쪽이든 그 문단 앞에서 쪽을 나눈다(artifacts/mcp-round3-20261117/P/DESIGN.md §2). 본문 문단만(표 칸·글상자 안은 받지 않음)
const PARA_KEYS = ['align', 'lineSpacing', 'spaceBeforePt', 'spaceAfterPt', 'indentPt', 'leftMarginPt', 'rightMarginPt', 'oneLine', 'pageBreakBefore'];
const ALIGN = ['LEFT', 'CENTER', 'RIGHT', 'JUSTIFY', 'DISTRIBUTE', 'DISTRIBUTE_SPACE'];
// 취소선으로 그려지는 hh:strikeout shape. 그 밖(NONE·한/글 2018 이 자리만 채운 3D·모르는 값)은 취소선 없음 —
// 한/글이 그리지 않고 편집기(rhwp)는 NONE 으로 다시 적는다(docs/CLIPBOARD_AND_FORMAT_COPY.md '화면에 나타나지 않는 값')
const STRIKE_SHAPES = ['SOLID', 'DASH', 'DOT', 'DASH_DOT', 'DASH_DOT_DOT', 'LONG_DASH', 'CIRCLE', 'DOUBLE_SLIM', 'SLIM_THICK', 'THICK_SLIM', 'SLIM_THICK_SLIM', 'WAVE', 'DOUBLE_WAVE'];
const SPACING = ['PERCENT', 'FIXED', 'BETWEEN_LINES', 'AT_LEAST'];
const dict = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// [hwpx-cowork] 2026-12-11 오류 자리 — 받은 값(글자 그대로, 길면 줄임)
const got = value => quote(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value));
// 두 글이 처음 갈라지는 자리(코드포인트)와 그 근처 — runs 글 합침 대조용
const textDiffAt = (a, b) => {
  const x = Array.from(a), y = Array.from(b); let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  const near = (s) => quote(s.slice(Math.max(0, i - 8), i + 12).join(''), 24);
  return `${i + 1}번째 글자부터 다릅니다(runs 를 합친 글 ${x.length}자 ${near(x)}, 넣을 글 ${y.length}자 ${near(y)})`;
};
// 스타일 ID 를 못 찾았을 때 그 문서에 있는 스타일(ID 이름) 몇 개
const styleIdHint = doc => { const list = formattingCatalogReadOnly(doc).styles; return list.length ? ` — 이 문서의 스타일(ID 이름): ${someOf(list.map(s => `${s.id} ${quote(s.name)}`))}` : ''; };
// [hwpx-cowork] 2026-12-11 오류 자리 — 모르는 속성 이름과 받는 속성을 함께(예전: '…의 속성을 확인하세요'만).
// 받는 속성 목록(shown)은 모델이 실제로 보내는 이름만 — 서버 안 열쇠(start·end·styleId·charPrId·paraPrId·expectedFingerprint)는 받되 보이지 않는다(그 목록이 모델을 헷갈리게 했다).
// 다른 층의 속성이면 그 층을 가리킨다(format:{bold} → char 안에, char:{align} → paragraph 에), 비슷한 이름이면 그 이름(size → sizePt)
const keyHint = (k, shown) => {
  const paraKeys = [...PARA_KEYS, ...Object.keys(styleParagraphFields)];
  if (k === 'style') return '(스타일은 format 밖의 style 칸)';
  if (shown.includes('char') && CHAR_KEYS.includes(k)) return `(글자 모양 — char 안에: {char:{${k}:…}})`;
  if (shown.includes('paragraph') && paraKeys.includes(k)) return `(문단 모양 — paragraph 안에: {paragraph:{${k}:…}})`;
  const low0 = String(k).toLowerCase(); const like = (list) => low0 && list.find(a => a.toLowerCase().startsWith(low0) || low0.startsWith(a.toLowerCase()));
  if (shown.includes('char') && like(CHAR_KEYS)) return `(char 안의 '${like(CHAR_KEYS)}' ?)`;
  if (shown.includes('paragraph') && like(paraKeys)) return `(paragraph 안의 '${like(paraKeys)}' ?)`;
  if (shown === CHAR_KEYS && paraKeys.includes(k)) return '(문단 모양 — paragraph 에)';
  if (shown !== CHAR_KEYS && !shown.includes('char') && CHAR_KEYS.includes(k)) return '(글자 모양 — char 에)';
  const near = like(shown);
  return near ? `('${near}' ?)` : '';
};
// [hwpx-cowork] 2026-12-22 '글꼴에 어울리는 빈칸'(charPr useFontSpace): 표 꼴·예시로 스타일 짓기가 쓰는 서버 안 열쇠 — 받되 모델에게 보이지 않는다
const CHAR_ACCEPTED = [...CHAR_KEYS, 'fontSpace'];
function keys(value, allowed, name, shown = allowed) {
  if (!dict(value)) fail('FORMAT_SPEC', `${name}의 속성을 확인하세요 — {키: 값} 객체여야 합니다(받은 값 ${got(value)}). 받는 속성: ${shown.join(', ')}`);
  const bad = Object.keys(value).filter(k => !allowed.includes(k));
  if (bad.length) fail('FORMAT_SPEC', `${name}의 속성을 확인하세요 — 모르는 속성 ${someOf(bad.map(k => `'${k}'${keyHint(k, shown)}`))}. 받는 속성: ${shown.join(', ')}${shown.includes('heading') ? "(heading·border 는 {op:'styles'} 의 define·update 에서)" : ''}`);
}
const FORMAT_SHOWN = ['char', 'paragraph'];   // 모델이 format 에 주는 것(스타일은 format 밖 style 칸)
function number(value, min, max, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail('FORMAT_SPEC', `${name}의 값이 범위 밖입니다 — 받은 값 ${got(value)}, 허용 ${min}~${max}`);
}
function id(value, name = '서식 ID') {
  if (!((typeof value === 'string' && /^\d+$/.test(value)) || (Number.isSafeInteger(value) && value >= 0))) fail('FORMAT_SPEC', `서식 ID는 음수가 아닌 정수입니다 — ${name} 받은 값 ${got(value)}`);
  return String(value);
}

/** [hwpx-cowork] 2026-12-25(9) 없앤 칸 keepWithNext 를 들고 있는 서식인가(12-25 17:07 판이 저장한 제안) — 그것만 들었으면 바꿀 것이 없는 반영으로 본다(오류로 막으면 같은 묶음의 다른 op 까지 반영되지 않는다) */
export const hasGoneKey = (format) => !!format?.paragraph && typeof format.paragraph === 'object' && 'keepWithNext' in format.paragraph;
/** 서버·엔진 공용 엄격 검증. range가 없는 순수 format 객체도 검증한다. */
export function validateFormatSpec(spec) {
  keys(spec, ['start', 'end', 'char', 'paragraph', 'styleId', 'charPrId', 'paraPrId', 'expectedFingerprint'], '서식(format)', FORMAT_SHOWN);
  const out = { ...spec };
  for (const k of ['start', 'end']) if (spec[k] !== undefined && (!Number.isSafeInteger(spec[k]) || spec[k] < 0)) fail('RANGE', `범위는 음수가 아닌 코드포인트 정수입니다 — ${k} 받은 값 ${got(spec[k])}`);
  if (spec.start !== undefined && spec.end !== undefined && spec.start > spec.end) fail('RANGE', `범위 시작이 끝보다 큽니다 — start ${spec.start} > end ${spec.end}`);
  for (const k of ['styleId', 'charPrId', 'paraPrId']) if (spec[k] !== undefined) out[k] = id(spec[k], k);
  if (spec.expectedFingerprint !== undefined && !/^[a-f0-9]{64}$/.test(spec.expectedFingerprint)) fail('FORMAT_SPEC', '서식 fingerprint가 올바르지 않습니다');
  if (spec.char !== undefined) {
    keys(spec.char, CHAR_ACCEPTED, '글자모양', CHAR_KEYS); out.char = { ...spec.char };
    if (spec.char.font !== undefined && (typeof spec.char.font !== 'string' || !spec.char.font.trim() || spec.char.font.length > 160 || /[\x00-\x1f<>]/.test(spec.char.font))) fail('FORMAT_SPEC', `글꼴 이름이 올바르지 않습니다 — 받은 값 ${got(spec.char.font)}(1~160자 글, 줄바꿈·< > 없이)`);
    if (spec.char.sizePt !== undefined) number(spec.char.sizePt, 1, 1000, '글자 크기(pt)');
    for (const k of ['bold', 'italic', 'underline', 'strikeout', 'superscript', 'subscript', 'fontSpace']) if (spec.char[k] !== undefined && typeof spec.char[k] !== 'boolean') fail('FORMAT_SPEC', `${k}는 true/false입니다(받은 값 ${got(spec.char[k])})`);
    if (spec.char.superscript === true && spec.char.subscript === true) fail('FORMAT_SPEC', '위첨자와 아래첨자는 함께 켤 수 없습니다');
    if (spec.char.ratioPct !== undefined) number(spec.char.ratioPct, 50, 200, '장평(%)');
    if (spec.char.spacingPct !== undefined) number(spec.char.spacingPct, -50, 50, '자간(%)');
    if (spec.char.shadeColor !== undefined) {
      if (typeof spec.char.shadeColor !== 'string' || !/^(#[0-9a-f]{6}|none)$/i.test(spec.char.shadeColor)) fail('FORMAT_SPEC', `음영 색은 #RRGGBB 또는 none입니다(받은 값 ${got(spec.char.shadeColor)})`);
      out.char.shadeColor = spec.char.shadeColor === 'none' ? 'none' : spec.char.shadeColor.toUpperCase();
    }
    if (spec.char.color !== undefined) {
      if (typeof spec.char.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(spec.char.color)) fail('FORMAT_SPEC', `글자색은 #RRGGBB입니다(받은 값 ${got(spec.char.color)})`);
      out.char.color = spec.char.color.toUpperCase();
    }
  }
  // [hwpx-cowork] 2026-12-25(9) '다음 문단과 함께'(keepWithNext) 칸은 없앴다(사용자 결정). 12-25 17:07 판이 저장한 제안에 남은 값은 빼고 읽는다 — 새 입력은 server/format-schema.js 가 거절한다
  const gone = hasGoneKey(spec);
  if (gone) { const { keepWithNext: _was, ...paragraph } = spec.paragraph; spec = { ...spec, paragraph }; }
  if (spec.paragraph !== undefined) {
    keys(spec.paragraph, [...PARA_KEYS, ...Object.keys(styleParagraphFields)], '문단모양'); out.paragraph = { ...spec.paragraph };
    for (const [key, schema] of Object.entries(styleParagraphFields)) if (spec.paragraph[key] !== undefined) {
      const result = schema.safeParse(spec.paragraph[key]);
      if (!result.success) { const x = result.error.issues[0]; fail('FORMAT_SPEC', `${[key, ...(x.path || [])].join('.')}: ${x.message}`); }   // [hwpx-cowork] 2026-12-11 오류 자리 — 안쪽 경로(tabs.stops.1.posPt)까지
      out.paragraph[key] = result.data;
    }
    if (spec.paragraph.align !== undefined && !ALIGN.includes(spec.paragraph.align)) fail('FORMAT_SPEC', `문단 정렬이 올바르지 않습니다 — 받은 값 ${got(spec.paragraph.align)}, 허용 ${ALIGN.join(' · ')}`);
    for (const k of PARA_KEYS.filter(k => k.endsWith('Pt'))) if (spec.paragraph[k] !== undefined) number(spec.paragraph[k], k === 'indentPt' ? -10000 : 0, 10000, k);
    if (spec.paragraph.oneLine !== undefined && typeof spec.paragraph.oneLine !== 'boolean') fail('FORMAT_SPEC', `oneLine(한 줄로 입력)은 true/false입니다(받은 값 ${got(spec.paragraph.oneLine)})`);
    if (spec.paragraph.pageBreakBefore !== undefined && typeof spec.paragraph.pageBreakBefore !== 'boolean') fail('FORMAT_SPEC', `pageBreakBefore(문단 앞 쪽 나눔)는 true/false입니다(받은 값 ${got(spec.paragraph.pageBreakBefore)})`);
    if (spec.paragraph.lineSpacing !== undefined) {
      const ls = spec.paragraph.lineSpacing; keys(ls, ['type', 'value'], '줄 간격');
      if (!SPACING.includes(ls.type)) fail('FORMAT_SPEC', `줄 간격 종류가 올바르지 않습니다 — 받은 type ${got(ls.type)}, 허용 ${SPACING.join(' · ')}`);
      number(ls.value, 0, ls.type === 'PERCENT' ? 1000 : 10000, `줄 간격(${ls.type}) value`);
      out.paragraph.lineSpacing = { ...ls };
    }
  }
  if (!gone && !['styleId', 'charPrId', 'paraPrId'].some(k => out[k] !== undefined) && !Object.keys(out.char || {}).length && !Object.keys(out.paragraph || {}).length) fail('FORMAT_SPEC', `적용할 서식이 없습니다 — styleId·char·paragraph 가운데 하나에 값을 주세요(받은 키: ${Object.keys(spec).join(', ') || '없음'})`);
  return out;
}

// [hwpx-cowork] 2026-12-11 첫 태그까지만 훑는다(xmlscan.js firstTag — scan(xml).find 와 같은 토큰)
const open = xml => firstTag(xml);
const attrXml = (xml, name, fallback = null) => xml ? attr(xml, open(xml), name) ?? fallback : fallback;

// 쪽·단 나누기(<hp:p pageBreak="1"/columnBreak="1"> — 한/글 Ctrl+Enter·Ctrl+Shift+Enter). 문단모양(paraPr)이 아니라 문단 태그 속성이지만
// 서식처럼 지문·비교·복사에 넣는다(넣지 않으면 편집기에서 나눈 쪽이 공유 문서에 실리지 않는다)
const BREAKS = [['pageBreak', '쪽 나누기'], ['columnBreak', '단 나누기']];
function paragraphBreaks(sec, p) {
  const t = sec.tokens[p.openTok];
  return Object.fromEntries(BREAKS.map(([k]) => [k, ['1', 'true'].includes(attr(sec.xml, t, k))]));
}
/** want 의 나누기(값이 있는 것만)를 have 와 다를 때만 문단 태그 속성으로 */
function breakPatch(want, have) {
  return Object.fromEntries(BREAKS.filter(([k]) => typeof want[k] === 'boolean' && want[k] !== have[k]).map(([k]) => [k, want[k] ? '1' : '0']));
}
/** 문단 모양의 '문단 앞에서 항상 쪽 나눔'(hh:breakSetting pageBreakBefore) */
function paraPrBreakBefore(header, paraPrId) {
  const xml = header.block('paraPr', paraPrId);
  return !!xml && elements(xml, 'hh:breakSetting').some(t => ['1', 'true'].includes(attrXml(t.xml, 'pageBreakBefore')));
}
const NESTED_REF = /\/[nd]\d+/;
/** 이 문단 앞에서 강제로 쪽이 나뉘는가(문단 태그 쪽 나누기 또는 문단 모양 — 본문 문단만, 표 칸·글상자 안은 false) */
export function forcedPageBreak(doc, ref) {
  if (NESTED_REF.test(String(ref))) return false;
  const { sec, p } = doc.resolve(ref);
  return paragraphBreaks(sec, p).pageBreak || paraPrBreakBefore(doc.header, attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0');
}
/** 두 문단의 쪽·단 나누기 차이 이름표(diffDocs format 덩어리 요약) — 같으면 [] */
export function breakChangeLabels(a, aRef, b, bRef) {
  const ra = a.resolve(aRef); const rb = b.resolve(bRef);
  const x = paragraphBreaks(ra.sec, ra.p); const y = paragraphBreaks(rb.sec, rb.p);
  return BREAKS.filter(([k]) => x[k] !== y[k]).map(([k, label]) => `${label} ${y[k] ? '넣음' : '지움'}`);
}
function setAttrs(tag, patch) {
  for (const [key, value] of Object.entries(patch)) {
    const re = new RegExp(`(\\s${key}\\s*=\\s*)(["'])([\\s\\S]*?)\\2`);
    const text = `${key}="${escapeAttr(String(value))}"`;
    tag = re.test(tag) ? tag.replace(re, () => ` ${text}`) : tag.replace(/\/?>(?![\s\S])/, end => ` ${text}${end}`);
  }
  return tag;
}
function rootAttrs(xml, patch) { const t = open(xml); return xml.slice(0, t.start) + setAttrs(xml.slice(t.start, t.end), patch) + xml.slice(t.end); }
function elements(xml, name, tokens = null) {
  // [hwpx-cowork] 2026-12-11 긴 글(머리 header.xml 등)은 같은 글이면 한 번 훑은 토큰을 함께 쓴다(읽기만 — xmlscan.js scanShared)
  const ts = tokens ?? (xml.length > 4096 ? scanShared(xml) : scan(xml)); const out = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i]; if (t.name !== name || !['open', 'selfclose'].includes(t.type)) continue;
    let end = t.end;
    if (t.type === 'open') { let depth = 1; for (let j = i + 1; j < ts.length; j++) if (ts[j].name === name) { if (ts[j].type === 'open') depth++; else if (ts[j].type === 'close' && --depth === 0) { end = ts[j].end; break; } } }
    out.push({ ...t, blockEnd: end, xml: xml.slice(t.start, end) });
  }
  return out;
}
// [hwpx-cowork] 2026-11-12 뒤에서부터 쓴다. 시작이 같으면 범위를 지우는·바꾸는 편집을 먼저, 그 자리 삽입(end 없음)을 나중에 —
// 삽입은 원본의 그 자리 '앞'에 들어간다. 예전에는 넣은 순서대로라, 표만 든 문단의 빈 run 삽입(linesegarray 앞)을 먼저 하고
// 같은 자리에서 시작하는 linesegarray 지우기를 그 뒤에 해 넣은 run 과 줄 정보 앞부분을 지웠다(문단 태그가 깨져 구역이 문단 4개로 읽힘).
// 같은 (start, end) 끼리는 안정 정렬이라 같은 자리 삽입들의 차례는 그대로다.
const byPosition = (a, b) => b.start - a.start || (b.end ?? b.start) - (a.end ?? a.start);
function apply(xml, edits) {
  edits.sort(byPosition);
  // [hwpx-cowork] 편집 범위가 서로 겹치지 않으면(태그마다 고치기 — 대부분) 조각을 한 번에 잇는다: 뒤에서부터 하나씩 이어 붙인 결과와 같다.
  // 예전에는 편집마다 XML 전체를 새로 만들어, 1,000쪽 표(11MB, 태그 수만 개)를 옮겨 오는 importFormattingRefs 하나가 3분 넘게 서버를 막았다
  // (2026-11-27 실시간 밀어 넣기 — 줄 넣기·칸 크기·합치기). 겹치는 편집이 있으면 종전처럼 차례로
  let cursor = xml.length; let disjoint = true;
  for (const e of edits) { const end = e.end ?? e.start; if (typeof e.text !== 'string' || !Number.isInteger(e.start) || !Number.isInteger(end) || e.start < 0 || end < e.start || end > cursor) { disjoint = false; break; } cursor = e.start; }
  if (disjoint) {
    const chunks = []; cursor = xml.length;
    for (const e of edits) { const end = e.end ?? e.start; chunks.push(xml.slice(end, cursor), e.text); cursor = e.start; }
    chunks.push(xml.slice(0, cursor)); return chunks.reverse().join('');
  }
  for (const e of edits) xml = xml.slice(0, e.start) + e.text + xml.slice(e.end ?? e.start);
  return xml;
}
// 큰 표의 서식 편집마다 전체 XML 문자열을 복사하지 않고 조각을 한 번만 잇는다.
// 같은 위치의 삽입 순서는 apply와 같으며, 겹치는 치환은 쓰기 전에 거절한다.
function applyDisjoint(xml, edits) {
  const chunks = []; let cursor = xml.length;
  for (const e of edits.sort(byPosition)) {
    const end = e.end ?? e.start;
    if (e.start < 0 || end < e.start || end > cursor) fail('FORMAT_CONFLICT', '일괄 서식 복사의 XML 범위가 겹칩니다');
    chunks.push(xml.slice(end, cursor), e.text); cursor = e.start;
  }
  chunks.push(xml.slice(0, cursor)); return chunks.reverse().join('');
}
function patchElements(xml, name, patch) {
  const matches = elements(xml, name);
  if (!matches.length) fail('FORMAT_UNSUPPORTED', `${name} 요소가 없어 정확한 서식 변경을 할 수 없습니다`);
  return apply(xml, matches.map(t => ({ start: t.start, end: t.end, text: setAttrs(xml.slice(t.start, t.end), patch) })));
}
function insertCharChild(xml, name, child) {
  const order = ['fontRef', 'ratio', 'spacing', 'relSz', 'offset', 'italic', 'bold', 'underline', 'strikeout', 'outline', 'shadow', 'emboss', 'engrave', 'supscript', 'subscript'];
  const index = order.indexOf(name);
  const next = scan(xml).find(t => (t.type === 'open' || t.type === 'selfclose') && order.indexOf(t.name?.slice(3)) > index);
  const at = next?.start ?? xml.lastIndexOf('</hh:charPr>');
  if (at < 0) return xml.replace(/\/>$/, `>${child}</hh:charPr>`);
  return xml.slice(0, at) + child + xml.slice(at);
}
function toggle(xml, name, value) {
  const found = elements(xml, `hh:${name}`);
  if (!value) return apply(xml, found.map(t => ({ start: t.start, end: t.blockEnd, text: '' })));
  return found.length ? xml : insertCharChild(xml, name, `<hh:${name}/>`);
}

// [hwpx-cowork] 2026-12-11 머리의 정의 글 — 변경 추적 목록(hh:trackChanges)·작성자(hh:trackChangeAuthors)·추적 설정(hh:trackchageConfig)을 뺀 머리 글.
// 아래 서식 조회 기억(글꼴 색인·글자·문단 모양 값·카탈로그·스타일 목록·뜻 꼴)은 정의 요소만 읽으므로 이 글이 같으면 그대로 맞다
// (서식 들이기 계획 다시 쓰기의 importDefinitionsXml 과 같은 기준). 변경 추적 문서는 문단을 넣을 때마다 추적 항목이 머리에 더해져
// 그때마다 기억을 모두 버리고 다시 셌다 — 30쪽 공고문 dry_run 반영 흉내의 넣기 246건에서 넣기 하나 5~7ms 의 2/3.
// 뺀 조각에 다른 hh: 요소가 들어 있으면(정상 문서에는 없다) 같다고 보지 않는다(null). 끄기 HWPX_HEADER_DEFS_CACHE=0(글이 같을 때만 — 예전처럼)
const DEFS_OFF = typeof process !== 'undefined' && process.env?.HWPX_HEADER_DEFS_CACHE === '0';
const TRACK_PARTS = /<hh:(trackChanges|trackChangeAuthors|trackchageConfig)\b[^>]*(?:\/>|>[\s\S]*?<\/hh:\1>)/g;
const NOT_TRACK_TAG = /<\/?hh:(?!(?:trackChanges|trackChange|trackChangeAuthors|trackChangeAuthor|trackchageConfig)[\s/>])/;
function definitionsText(xml) {
  let clean = true;
  const out = xml.replace(TRACK_PARTS, (all) => { if (NOT_TRACK_TAG.test(all)) clean = false; return ''; });
  return clean ? out : null;
}
const headerDefinitions = new WeakMap();
function definitionsOf(header) {
  const xml = header.xml; const memo = headerDefinitions.get(header);
  if (memo && memo.xml === xml) return memo.defs;
  const defs = definitionsText(xml);
  if (header && typeof header === 'object') headerDefinitions.set(header, { xml, defs });
  return defs;
}
/** 기억 e(e.xml = 만든 때의 머리 글)가 지금 머리에도 맞나 — 글이 같거나 정의 글이 같다(맞으면 e.xml 을 지금 글로 옮긴다) */
function stillDefines(e, header) {
  if (e.xml === header.xml) return true;
  if (DEFS_OFF || typeof e.xml !== 'string' || typeof header.xml !== 'string') return false;
  const now = definitionsOf(header);
  if (now === null) return false;
  if (e.defs === undefined) e.defs = definitionsText(e.xml);
  if (e.defs === null || e.defs.length !== now.length || e.defs !== now) return false;
  e.xml = header.xml; e.defs = now;
  return true;
}

// 글꼴이 많은 문서에서도 언어/번호 조회마다 전체 header.xml을 다시 스캔하지 않는다.
// Header.xml은 문자열로 교체되므로 글꼴 추가·서식 복사 직후에는 자동으로 새 색인을 쓴다.
// [hwpx-cowork] 2026-12-11 정의 글이 같으면 그대로(stillDefines), 머리 글이 똑같은 다른 머리 객체(서식 바꾸기의 머리 사본 — 부를 때마다 새 객체)는 마지막 색인을 함께 쓴다(읽기만)
const fontIndexes = new WeakMap(); let lastFontIndex = null;
function fontIndex(header) {
  const previous = fontIndexes.get(header);
  if (previous && stillDefines(previous, header)) return previous;
  if (!previous && lastFontIndex && lastFontIndex.xml === header.xml) { fontIndexes.set(header, lastFontIndex); return lastFontIndex; }
  const index = { xml: header.xml, list: [], byLang: new Map() };
  for (const group of elements(header.xml, 'hh:fontface')) {
    const lang = attrXml(group.xml, 'lang'); const byId = new Map();
    for (const font of elements(group.xml, 'hh:font')) {
      const id = attrXml(font.xml, 'id');
      index.list.push({ lang, id, name: attrXml(font.xml, 'face') });
      if (!byId.has(id)) byId.set(id, font.xml);
    }
    if (!index.byLang.has(lang)) index.byLang.set(lang, byId);
  }
  fontIndexes.set(header, index); lastFontIndex = index; return index;
}
function fonts(header) { return fontIndex(header).list; }
function ensureFont(header, name) {
  const result = {};
  for (const lang of LANGS) {
    const group = elements(header.xml, 'hh:fontface').find(t => attrXml(t.xml, 'lang') === lang.toUpperCase());
    if (!group) fail('FORMAT_UNSUPPORTED', `글꼴 목록 ${lang}가 없습니다`);
    const list = elements(group.xml, 'hh:font');
    const found = list.find(t => attrXml(t.xml, 'face') === name);
    if (found) { result[lang] = attrXml(found.xml, 'id'); continue; }
    const next = list.reduce((n, t) => Math.max(n, Number(attrXml(t.xml, 'id')) + 1), 0);
    const font = `<hh:font id="${next}" face="${escapeAttr(name)}" type="TTF" isEmbedded="0"/>`;
    let xml = rootAttrs(group.xml, { fontCnt: list.length + 1 });
    xml = group.type === 'selfclose' ? xml.replace(/\/>$/, `>${font}</hh:fontface>`) : xml.replace('</hh:fontface>', `${font}</hh:fontface>`);
    header.xml = header.xml.slice(0, group.start) + xml + header.xml.slice(group.blockEnd);
    result[lang] = String(next);
  }
  return result;
}
function shape(header, tag, shapeId) {
  const xml = header.block(tag, shapeId);
  if (!xml) fail('NO_FORMAT', `${tag} ${shapeId}를 찾을 수 없습니다`);
  return xml;
}
function charProps(header, shapeId, list = fonts(header)) {
  const xml = shape(header, 'charPr', shapeId); const fr = elements(xml, 'hh:fontRef')[0]?.xml;
  const font = Object.fromEntries(LANGS.map(lang => [lang, list.find(f => f.lang === lang.toUpperCase() && f.id === attrXml(fr, lang))?.name ?? null]));
  const under = elements(xml, 'hh:underline')[0]?.xml;
  const strike = elements(xml, 'hh:strikeout')[0]?.xml;
  const pct = tag => { const el = elements(xml, tag)[0]?.xml; return el ? Number(attrXml(el, 'hangul', 0)) : null; };
  return { font: font.hangul, fonts: font, sizePt: Number(attrXml(xml, 'height', 1000)) / 100, bold: elements(xml, 'hh:bold').length > 0, italic: elements(xml, 'hh:italic').length > 0, underline: attrXml(under, 'type', 'NONE') !== 'NONE', color: attrXml(xml, 'textColor', '#000000'),
    // Hancom 2018 emits 3D as an inactive placeholder, matching the WASM parser.
    strikeout: !!strike && STRIKE_SHAPES.includes(attrXml(strike, 'shape', 'NONE')), superscript: elements(xml, 'hh:supscript').length > 0, subscript: elements(xml, 'hh:subscript').length > 0,
    ratioPct: pct('hh:ratio') ?? 100, spacingPct: pct('hh:spacing') ?? 0, shadeColor: attrXml(xml, 'shadeColor', 'none') };
}
function spaceOn(v) { return v === '1' || v === 'true'; }
/**
 * [hwpx-cowork] 2026-12-22 글자 모양 하나의 '글꼴에 어울리는 빈칸' 값(없는 번호면 null). charProps 에 싣지 않고 쓰는 곳(표 꼴·예시로 스타일 짓기·평가)만 따로 읽는다 —
 * charProps 는 모델이 읽는 서식 보기와 저장된 제안의 서식 견주기(formatSnapshot)가 함께 써서, 칸을 더하면 모델이 받지 않는 열쇠를 보고 반영 전 제안이 거짓 충돌이 된다
 */
export function charFontSpace(doc, id) { const xml = id == null ? null : doc.header.block('charPr', String(id)); return xml ? spaceOn(attrXml(xml, 'useFontSpace', '0')) : null; }
/**
 * [hwpx-cowork] 2026-12-22 이 머리에서 한글 글꼴마다 쓰는 '글꼴에 어울리는 빈칸'(useFontSpace) 값 → Map(글꼴 이름 → true/false).
 * 그 글꼴의 문단 스타일이 모두 한 값이면 그 값, 스타일이 없으면 글자 모양이 모두 한 값일 때 그 값. 값이 갈리는 글꼴은 싣지 않는다
 * (기관 문서 36개의 글꼴 300개 가운데 한 문서 안에서 갈린 것 3개 — artifacts/fontspace-bold-20261222).
 */
let lastHabits = null;
export function fontSpaceHabits(xml) {
  if (lastHabits?.xml === xml) return lastHabits.map;
  const names = new Map(); const at = xml.indexOf('<hh:fontface lang="HANGUL"');
  if (at >= 0) for (const m of xml.slice(at, xml.indexOf('</hh:fontface>', at)).matchAll(/<hh:font\b[^>]*>/g)) names.set(attrXml(m[0], 'id'), attrXml(m[0], 'face'));
  const from = xml.indexOf('<hh:charProperties'); const shapes = new Map();
  if (from >= 0) for (const part of xml.slice(from, xml.indexOf('</hh:charProperties>', from)).split('<hh:charPr ').slice(1)) {
    const font = names.get(/<hh:fontRef\b[^>]*\shangul="(\d+)"/.exec(part)?.[1]); const open = part.slice(0, part.indexOf('>'));
    if (font) shapes.set(/(?:^|\s)id="(\d+)"/.exec(open)?.[1], [font, spaceOn(/(?:^|\s)useFontSpace="(\w+)"/.exec(open)?.[1])]);
  }
  const tally = (ids) => { const t = new Map(); for (const id of ids) { const s = shapes.get(id); if (s) t.set(s[0], t.has(s[0]) && t.get(s[0]) !== s[1] ? null : s[1]); } return t; };
  const styles = xml.indexOf('<hh:styles'); const used = [];
  if (styles >= 0) for (const m of xml.slice(styles, xml.indexOf('</hh:styles>', styles)).matchAll(/<hh:style\b[^>]*>/g)) if (/\stype="PARA"/.test(m[0])) used.push(/\scharPrIDRef="(\d+)"/.exec(m[0])?.[1]);
  const map = new Map([...tally(shapes.keys()), ...tally(used)].filter(([, v]) => v !== undefined));
  for (const [k, v] of map) if (v === null) map.delete(k);
  lastHabits = { xml, map }; return map;
}
function modernUnits(doc) {
  const version = attrXml(doc.container.getText('version.xml'), 'xmlVersion', '').match(/^(\d+)\.(\d+)$/);
  return !!version && (+version[1] > 1 || (+version[1] === 1 && +version[2] >= 4));
}

const unitNamespace = 'http://www.hancom.co.kr/hwpml/2016/HwpUnitChar';
const lengthSpacing = new Set(['FIXED', 'BETWEEN_LINES', 'SPACE_ONLY', 'SPACEONLY', 'AT_LEAST', 'MINIMUM']);
const marginLength = /^(?:hc:)?(?:intent|left|right|prev|next)$/;
const isUnitCase = (tag) => (attrXml(tag.xml, 'hp:required-namespace') || attrXml(tag.xml, 'required-namespace', '')).includes('HwpUnitChar');

// [hwpx-cowork] 구판 리더는 호환 case를 닫을 때 앞서 읽은 평문 길이도 반감한다.
// 신판으로 옮기기 전에 그 값을 해소하고, 구판으로 쓸 때는 실제로 남은 case만큼 보상한다.
function adjustLegacyPlainLengths(xml, reading) {
  const switches = elements(xml, 'hp:switch');
  const unitSwitches = switches.filter(sw => elements(sw.xml, 'hp:case').some(isUnitCase));
  if (!unitSwitches.length) return xml;
  const edits = [];
  const adjust = (start, end) => {
    if (switches.some(sw => start > sw.start && start < sw.blockEnd)) return;
    const later = unitSwitches.filter(sw => sw.start > start).length;
    if (!later) return;
    const tag = xml.slice(start, end);
    const raw = attrXml(tag, 'value');
    if (raw === null || !/^-?\d+$/.test(raw)) return;
    const scale = 2 ** later;
    const value = reading ? Math.trunc(Number(raw) / scale) : Number(raw) * scale;
    if (value < -2147483648 || value > 2147483647) fail('FORMAT_UNSUPPORTED', '대상 서식 버전의 문단 길이 범위를 넘습니다');
    edits.push({ start, end, text: setAttrs(tag, { value }) });
  };
  for (const margin of elements(xml, 'hh:margin')) {
    for (const token of scan(margin.xml)) {
      if ((token.type === 'selfclose' || token.type === 'open') && marginLength.test(token.name)) {
        adjust(margin.start + token.start, margin.start + token.end);
      }
    }
  }
  for (const line of elements(xml, 'hh:lineSpacing')) {
    if (lengthSpacing.has(attrXml(line.xml, 'type'))) adjust(line.start, line.end);
  }
  return applyDisjoint(xml, edits);
}

// 1.2의 평문/호환 case와 1.4 이후의 물리 단위를 한/글 ParaShape 저장값을 거쳐 옮긴다.
// 탭 위치, 줄 간격 비율, 테두리와 다른 네임스페이스를 위한 switch는 판본 단위의 대상이 아니다.
function convertParaUnits(xml, toModern) {
  if (toModern) xml = adjustLegacyPlainLengths(xml, true);
  const edits = [];
  const lengths = [];
  const margins = elements(xml, 'hh:margin');
  for (const margin of margins) {
    for (const token of scan(margin.xml)) {
      if (!['selfclose', 'open'].includes(token.type) || !marginLength.test(token.name)) continue;
      lengths.push({ name: token.name.split(':').pop(), start: margin.start + token.start, end: margin.start + token.end });
    }
  }
  for (const line of elements(xml, 'hh:lineSpacing')) {
    if (lengthSpacing.has(attrXml(line.xml, 'type'))) lengths.push(line);
  }
  const switches = elements(xml, 'hp:switch').map(sw => ({
    ...sw, cases: elements(sw.xml, 'hp:case'), fallback: elements(sw.xml, 'hp:default')[0],
    selected: [], defaults: new Map(),
  }));
  const inside = (offset, el) => el && offset > el.start && offset < el.blockEnd;
  const write = (item, value, unit) => {
    if (value === item.value && (unit === undefined || unit === item.unit)) return;
    // 구판의 호환 default는 case의 두 배다. 범위를 넘긴 정수로 문서를 쓰지 않는다.
    if (value < -2147483648 || value > 2147483647) fail('FORMAT_UNSUPPORTED', '대상 서식 버전의 문단 길이 범위를 넘습니다');
    const patch = unit === undefined ? { value } : { value, unit };
    edits.push({ start: item.start, end: item.end, text: setAttrs(item.tag, patch) });
  };
  const encode = (item, stored) => {
    if (!toModern) return write(item, stored, item.line ? undefined : 'HWPUNIT');
    if (item.line) return write(item, Math.trunc(stored / 2));
    write(item, Math.floor(stored / 2), stored % 2 ? 'CHAR' : 'HWPUNIT');
  };
  for (const item of lengths) {
    item.tag = xml.slice(item.start, item.end);
    const raw = attrXml(item.tag, 'value');
    if (raw === null || !/^-?\d+$/.test(raw)) continue;
    item.value = Number(raw); item.unit = attrXml(item.tag, 'unit'); item.line = item.name === 'hh:lineSpacing';
    const sw = switches.find(s => inside(item.start, s));
    if (sw) {
      const offset = item.start - sw.start;
      if (inside(offset, sw.fallback)) sw.defaults.set(item.name, item);
      else if (sw.cases.some(c => inside(offset, c) && isUnitCase(c))) sw.selected.push(item);
      continue;
    }
    // 단위 없는 평문 여백과 hh:margin 자체 속성은 양쪽 모두 원래 저장값이다.
    if (!item.line && !['CHAR', 'HWPUNIT'].includes(item.unit)) continue;
    if (item.line && toModern && item.value % 2) {
      // 신판 평문 정수 한 칸에 못 담는 길이. 인접한 평문 여백도 한/글 저장본처럼
      // 같은 분기에 두며 default에는 구판의 원래 정수를 넣는다.
      const margin = margins.find(m => m.blockEnd <= item.start && !xml.slice(m.blockEnd, item.start).trim());
      const paired = margin && !/\b(?:left|right|indent|prev|next)\s*=/.test(xml.slice(margin.start, margin.end))
        && lengths.filter(t => inside(t.start, margin)).every(t => ['HWPUNIT', 'CHAR'].includes(t.unit));
      const begin = `<hp:switch><hp:case hp:required-namespace="${unitNamespace}">`;
      const fallbackMargin = paired ? xml.slice(margin.start, item.start) : '';
      if (paired) edits.push({ start: margin.start, text: begin });
      // HwpUnitChar 분기의 lineSpacing은 한/글이 쓰는 빈 요소 형식으로 내보낸다.
      const line = item.tag.replace(/\s*\/?>$/, '/>');
      const half = rootAttrs(line, { value: Math.trunc(item.value / 2) });
      edits.push({ start: item.start, end: item.blockEnd, text: `${paired ? '' : begin}${half}</hp:case><hp:default>${fallbackMargin}${line}</hp:default></hp:switch>` });
    } else {
      encode(item, toModern ? item.value : item.value * 2 + Number(!item.line && item.unit === 'CHAR'));
    }
  }
  for (const sw of switches) {
    const written = new Set();
    for (const item of sw.selected) {
      const other = sw.defaults.get(item.name);
      const exact = other && other.value !== item.value && Math.abs(other.value - item.value * 2) <= 1;
      const combined = exact ? other.value : item.value * 2 + Number(!item.line && item.unit === 'CHAR');
      const stored = toModern ? Math.trunc(combined / 2) : combined;
      // 줄 간격 하나의 두 표기만 있는 switch는 구판 평문의 정수 한 칸으로 충분하다.
      // 구판 리더는 이런 case에서도 이미 읽은 별도 평문 여백까지 반감한다.
      if (!toModern && item.line && exact && sw.cases.length === 1 && sw.selected.length === 1 &&
          attrXml(item.tag, 'type') === attrXml(other.tag, 'type') &&
          scan(sw.xml).every(t => !t.name || ['hp:switch', 'hp:case', 'hp:default', 'hh:lineSpacing'].includes(t.name))) {
        edits.push({ start: sw.start, end: sw.blockEnd, text: rootAttrs(item.xml, { value: stored }) });
        continue;
      }
      encode(item, stored);
      if (other && !written.has(other)) {
        // 독립된 대체값은 그 비율을 보존한다. 통상적인 반감 쌍은 default에 정확한 저장값이 있다.
        const fallback = exact ? (toModern ? stored : stored * 2) : (toModern ? Math.trunc(other.value / 2) : other.value * 2);
        write(other, fallback); written.add(other);
      }
    }
  }
  const converted = applyDisjoint(xml, edits);
  return toModern ? converted : adjustLegacyPlainLengths(converted, false);
}

// [hwpx-cowork] 2026-12-12 탭 위치도 판본 단위를 따른다 — 편집기 엔진 parse_tab_def(2026-12-01, 한/글 2022 실측)와 같은 읽기:
// switch 밖 tabItem 은 어느 판이든 저장값 그대로, HwpUnitChar case 는 1.4 미만 판이면 저장값 그대로·1.4 이상이면 두 배,
// case 가 없으면 default, case·default 짝의 1 차이는 default. 쓰기는 엔진 내보내기와 같은 꼴(1.4 이상 = 항목마다
// switch(case 절반 + unit, default 저장값), 미만 = switch 없는 저장값). 이 변환이 없으면 1.2 붙여넣기를 1.5 문서에
// 저장한 탭이 옛 꼴로 남아, 편집기가 다시 내보낼 때마다 모든 문단의 서식이 바뀐 것으로 잡혔다(paste_format_versions).
function convertTabUnits(xml, toModern, ns = '') {
  const items = elements(xml, 'hh:tabItem');
  if (!items.length) return xml;
  if (scan(xml).some(t => t.name && !['hh:tabPr', 'hp:switch', 'hp:case', 'hp:default', 'hh:tabItem'].includes(t.name))) return xml;
  const sourceModern = !toModern;
  const blocks = name => elements(xml, name);
  const cases = blocks('hp:case').filter(isUnitCase); const defaults = blocks('hp:default'); const switches = blocks('hp:switch');
  const inside = (t, el) => t.start > el.start && t.start < el.blockEnd;
  if (blocks('hp:case').length !== cases.length) return xml;
  const tabs = []; const fallback = []; let foundCase = false;
  for (const t of items) {
    const pos = Number(attrXml(t.xml, 'pos'));
    if (!Number.isInteger(pos)) return xml;
    const at = { type: attrXml(t.xml, 'type', 'LEFT'), leader: attrXml(t.xml, 'leader', 'NONE') };
    if (cases.some(c => inside(t, c))) { tabs.push({ ...at, pos: sourceModern ? pos * 2 : pos }); foundCase = true; }
    else if (defaults.some(d => inside(t, d))) fallback.push({ ...at, pos });
    else if (!switches.some(s => inside(t, s))) tabs.push({ ...at, pos });
    else return xml;
  }
  let list = tabs;
  if (!foundCase && fallback.length) list = fallback;
  else if (foundCase && tabs.length === fallback.length) list = tabs.map((t, i) => (t.pos !== fallback[i].pos && Math.abs(t.pos - fallback[i].pos) <= 1 ? { ...t, pos: fallback[i].pos } : t));
  const body = list.map(t => {
    const at = `type="${t.type}" leader="${t.leader}"`;
    if (!toModern) return `<hh:tabItem pos="${t.pos}" ${at}/>`;
    return `<hp:switch><hp:case hp:required-namespace="${unitNamespace}"><hh:tabItem pos="${Math.trunc(t.pos / 2)}" ${at} unit="HWPUNIT"/></hp:case><hp:default><hh:tabItem pos="${t.pos}" ${at}/></hp:default></hp:switch>`;
  }).join('');
  const tag = xml.slice(0, open(xml).end).replace(/\s*\/?>$/, '');
  return tag + (toModern && !attrXml(xml, 'xmlns:hp') ? ns : '') + '>' + body + '</hh:tabPr>';
}

/** 원본을 수정하지 않고 대상 xmlVersion에서 읽을 수 있는 서식 머리를 돌려준다. */
export function formattingPartsFor(source, target) {
  const modern = modernUnits(target);
  if (modernUnits(source) === modern) return null;
  const xml = source.header.xml;
  const edits = elements(xml, 'hh:paraPr').map(p => ({ start: p.start, end: p.blockEnd, text: convertParaUnits(p.xml, modern) }));
  const ns = hpDeclaration(source.header);
  for (const t of elements(xml, 'hh:tabPr')) {
    const text = convertTabUnits(t.xml, modern, ns);
    if (text !== t.xml) edits.push({ start: t.start, end: t.blockEnd, text });
  }
  edits.sort((a, b) => a.start - b.start);
  const original = source.container.getText('version.xml');
  const targetPart = target.container.getText('version.xml');
  const revision = attrXml(targetPart, 'xmlVersion');
  const versionXml = original && revision ? rootAttrs(original, { xmlVersion: revision }) : targetPart;
  return { header: new source.header.constructor(applyDisjoint(xml, edits)), versionXml };
}
function paragraphContext(xml) {
  const preferred = elements(xml, 'hp:case').find(t => attrXml(t.xml, 'hp:required-namespace', '').includes('HwpUnitChar'));
  return preferred ? { xml: preferred.xml, isCase: true } : { xml: elements(xml, 'hp:default')[0]?.xml || xml, isCase: false };
}
function paraProps(header, shapeId, modern = true) {
  const xml = shape(header, 'paraPr', shapeId); const context = paragraphContext(xml);
  const factor = context.isCase ? (modern ? 100 : 200) : (modern && !xml.includes('<hp:switch') ? 100 : 200);
  const get = tag => { const el = elements(context.xml, tag)[0]?.xml; return el ? Number(attrXml(el, 'value', 0)) / factor : null; };
  const ls = elements(context.xml, 'hh:lineSpacing')[0]?.xml; const type = attrXml(ls, 'type', 'PERCENT');
  return { align: attrXml(elements(xml, 'hh:align')[0]?.xml, 'horizontal', 'JUSTIFY'), lineSpacing: { type, value: Number(attrXml(ls, 'value', 160)) / (type === 'PERCENT' ? 1 : factor) }, spaceBeforePt: get('hc:prev'), spaceAfterPt: get('hc:next'), indentPt: get('hc:intent'), leftMarginPt: get('hc:left'), rightMarginPt: get('hc:right'), oneLine: attrXml(elements(xml, 'hh:breakSetting')[0]?.xml, 'lineWrap', 'BREAK') === 'SQUEEZE' };
}
export function charVariant(header, baseId, patch = {}) {
  const src = shape(header, 'charPr', baseId); let xml = src;
  // [hwpx-cowork] 2026-12-22 글꼴을 바꾸면 '글꼴에 어울리는 빈칸'도 이 문서가 그 글꼴에 쓰는 값으로: 새 문서 틀의 바탕글(KoPub, 1)에 글꼴만 한양신명조로 바꾸면
  // 1 이 남아 굵은 글의 빈칸이 한/글에서 사라졌다(공백 없는 HFT 굵게 = 0.05em). 문서에 없는 글꼴·값이 갈리는 글꼴은 바탕 값 그대로
  const own = spaceOn(attrXml(src, 'useFontSpace', '0'));
  const space = patch.fontSpace ?? (patch.font !== undefined && patch.font !== charProps(header, baseId).font ? fontSpaceHabits(header.xml).get(patch.font) : undefined);
  if (space !== undefined && space !== own) xml = rootAttrs(xml, { useFontSpace: space ? '1' : '0' });
  if (patch.font !== undefined) xml = patchElements(xml, 'hh:fontRef', ensureFont(header, patch.font));
  if (patch.sizePt !== undefined) xml = rootAttrs(xml, { height: Math.round(patch.sizePt * 100) });
  if (patch.color !== undefined) xml = rootAttrs(xml, { textColor: patch.color });
  for (const k of ['bold', 'italic']) if (patch[k] !== undefined) xml = toggle(xml, k, patch[k]);
  if (patch.underline !== undefined) {
    const underline = elements(xml, 'hh:underline')[0];
    if (!underline && patch.underline) xml = insertCharChild(xml, 'underline', `<hh:underline type="BOTTOM" shape="SOLID" color="${escapeAttr(attrXml(xml, 'textColor', '#000000'))}"/>`);
    else if (underline) xml = patchElements(xml, 'hh:underline', { type: patch.underline ? 'BOTTOM' : 'NONE', ...(patch.underline && attrXml(underline.xml, 'shape', 'NONE') === 'NONE' ? { shape: 'SOLID' } : {}) });
  }
  // [hwpx-cowork] 취소선(hh:strikeout shape)·위/아래첨자(hh:supscript·hh:subscript — 하나만)·장평(hh:ratio)·자간(hh:spacing — 모든 언어)·음영(shadeColor)
  if (patch.strikeout !== undefined) {
    const so = elements(xml, 'hh:strikeout')[0];
    if (!so && patch.strikeout) xml = insertCharChild(xml, 'strikeout', `<hh:strikeout shape="SOLID" color="${escapeAttr(attrXml(xml, 'textColor', '#000000'))}"/>`);
    else if (so) xml = patchElements(xml, 'hh:strikeout', { shape: patch.strikeout ? 'SOLID' : 'NONE', ...(patch.strikeout && !/^#/.test(attrXml(so.xml, 'color', '')) ? { color: attrXml(xml, 'textColor', '#000000') } : {}) });
  }
  if (patch.superscript !== undefined) { xml = toggle(xml, 'supscript', patch.superscript); if (patch.superscript) xml = toggle(xml, 'subscript', false); }
  if (patch.subscript !== undefined) { xml = toggle(xml, 'subscript', patch.subscript); if (patch.subscript) xml = toggle(xml, 'supscript', false); }
  for (const [key, tag] of [['ratioPct', 'ratio'], ['spacingPct', 'spacing']]) {
    if (patch[key] === undefined) continue;
    const v = Object.fromEntries(LANGS.map(lang => [lang, Math.round(patch[key])]));
    xml = elements(xml, `hh:${tag}`).length ? patchElements(xml, `hh:${tag}`, v) : insertCharChild(xml, tag, `<hh:${tag} ${LANGS.map(l => `${l}="${v[l]}"`).join(' ')}/>`);
  }
  if (patch.shadeColor !== undefined) xml = rootAttrs(xml, { shadeColor: patch.shadeColor });
  return xml === src ? String(baseId) : header.addItem('charProperties', 'charPr', xml);
}

const CHAR_CHILDREN = ['fontRef', 'ratio', 'spacing', 'relSz', 'offset', 'italic', 'bold', 'underline', 'strikeout', 'outline', 'shadow', 'emboss', 'engrave', 'supscript', 'subscript'];
const rootAttrMap = (x) => { const t = open(x); return new Map([...x.slice(t.start, t.end).matchAll(/\s([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])); };
/**
 * [hwpx-cowork] 2026-12-14 스타일 글자 모양(styleId)에 조각 모양(toId)이 문단 바탕 모양(fromId)과 다른 점만 얹은 글자 모양 번호(기관 서식 학습의 스타일 입히기 —
 * 굵게·밑줄·색 같은 강조는 스타일이 아니라 조각의 글자 모양이다: 사용자 지시). 차이는 머리 값(크기·색·음영·글자 테두리…)과 자식(글꼴·장평·자간·굵게·밑줄…)마다 —
 * 바탕에 없던 것은 더하고 조각에 없는 것은 뺀다. 차이가 없으면 styleId 그대로. memo(Map — 같은 결과 글자 모양은 한 번만 더한다), only(Set — 이 이름의 머리 값·자식만 옮긴다)
 */
export function charDeltaVariant(header, styleId, fromId, toId, memo = null, only = null) {
  const sid = String(styleId);
  if (String(fromId) === String(toId)) return sid;
  const from = header.block('charPr', fromId); const to = header.block('charPr', toId); const base = shape(header, 'charPr', sid);
  if (!from || !to) return sid;
  const ra = rootAttrMap(from); const rb = rootAttrMap(to); const patch = {};
  for (const [k, v] of rb) if (k !== 'id' && ra.get(k) !== v && (!only || only.has(k))) patch[k] = v;
  let xml = Object.keys(patch).length ? rootAttrs(base, patch) : base;
  for (const name of CHAR_CHILDREN) {
    if (only && !only.has(name)) continue;
    const a = elements(from, `hh:${name}`)[0]?.xml ?? null; const b = elements(to, `hh:${name}`)[0]?.xml ?? null;
    if (a === b) continue;
    const cur = elements(xml, `hh:${name}`)[0];
    if (b == null) { if (cur) xml = xml.slice(0, cur.start) + xml.slice(cur.blockEnd); }
    else if (cur) xml = xml.slice(0, cur.start) + b + xml.slice(cur.blockEnd);
    else xml = insertCharChild(xml, name, b);
  }
  if (xml === base) return sid;
  const key = bareShape('charPr', xml);
  if (memo?.has(key)) return memo.get(key);
  const id = String(header.addItem('charProperties', 'charPr', xml));
  memo?.set(key, id);
  return id;
}

/**
 * [hwpx-cowork] 2026-12-14 문단에 스타일 모양을 입히되 강조 조각은 남긴다(기관 서식 학습 — engine/agency/style-from.js applyRoleStyles, 사용자 지시:
 * 예시를 스타일로 적용해 저장한다). items = [{ ref, paraPrId, charPrId, base? }] — 문단 모양 = paraPrId, 바탕 조각(base — 주지 않으면 mainCharPr) = charPrId,
 * 다른 조각 = charPrId + 그 조각과 바탕의 차이(charDeltaVariant), 빈 문단은 빈 글자 모양 = charPrId. 개체 부호 run 은 그대로.
 * 바뀐 문단의 줄 기록(linesegarray)은 지운다(모양이 바뀌어 다시 짠다). → 바꾼 문단 수
 */
/** [hwpx-cowork] 2026-12-14 문단의 바탕 글자 모양 = 빈칸 아닌 글자가 가장 많은 모양(서식 점검 server/format-check.js 의 주된 모양과 같은 셈 — 같은 수면 먼저 나온 것),
 * 빈칸만 든 문단은 첫 글자의 모양, 글자 없는 문단은 첫 run 의 모양 */
function mainCharOf(p, chars) {
  const tally = new Map();
  for (const c of chars) { if (/\s/.test(c.ch)) continue; const k = c.run?.charPr ?? '0'; tally.set(k, (tally.get(k) || 0) + 1); }
  let base = null; let best = -1;
  for (const [k, v] of tally) if (v > best) { best = v; base = k; }
  if (base == null && chars.length) base = chars[0].run?.charPr ?? '0';
  if (base == null) base = p.runs[0]?.charPr ?? '0';
  return String(base);
}
export function mainCharPr(doc, ref) { const { p } = doc.resolve(ref); return mainCharOf(p, Section.visibleChars(p, 'final')); }
/** [hwpx-cowork] 2026-12-14 문단 글자 모양별 글자 수(빈칸 뺌 — mainCharOf 와 같은 셈) → [[charPrId, 수]] 많은 차례 */
export function charPrCounts(doc, ref) {
  const { p } = doc.resolve(ref); const tally = new Map();
  for (const c of Section.visibleChars(p, 'final')) { if (/\s/.test(c.ch)) continue; const k = String(c.run?.charPr ?? '0'); tally.set(k, (tally.get(k) || 0) + 1); }
  return [...tally].sort((a, b) => b[1] - a[1]);
}
export function applyShapesKeepEmphasis(doc, items) {
  const header = new doc.header.constructor(doc.header.xml); const memo = new Map();
  const bySec = new Map(); let n = 0;
  for (const it of items) {
    const { sec, p } = doc.resolve(it.ref);
    const chars = Section.visibleChars(p, 'final');
    const base = it.base != null ? String(it.base) : mainCharOf(p, chars);
    const cp = String(it.charPrId);
    const desired = chars.map((c) => { const own = c.run?.charPr ?? '0'; return own === base ? cp : charDeltaVariant(header, cp, base, own, memo); });
    const edits = characterShapeEdits(sec, p, desired, chars.length ? null : cp);
    edits.push(...paragraphEdits(sec, p, { paraPrIDRef: String(it.paraPrId) }));
    if (!edits.length) continue;
    for (const ls of Section.linesegs(p)) edits.push({ start: ls.start, end: ls.end, text: '' });
    if (!bySec.has(sec)) bySec.set(sec, []);
    bySec.get(sec).push(...edits); n++;
  }
  const prepared = [...bySec].map(([sec, edits]) => ({ sec, xml: applyDisjoint(sec.xml, edits) }));
  for (const { sec, xml } of prepared) if (xml !== sec.xml) new Section(xml, sec.index);   // 읽어 보고(실패하면 아무것도 바꾸지 않는다)
  doc.header.xml = header.xml;
  for (const { sec, xml } of prepared) if (xml !== sec.xml) sec.load(xml);
  return n;
}
// 한/글 글머리표는 본문 글과 별도인 hh:bullet 정의다. 공유하는 다른 스타일·문단을 위해 복제한다.
const INHERIT_CHAR = '4294967295';
const levelPattern = level => `^${level === 10 ? ':' : level}.`;
function numberingVariant(header, old, heading) {
  const current = attrXml(old, 'type') === 'NUMBER';
  const level = heading.level ?? (current ? Number(attrXml(old, 'level', '0')) + 1 : 1);
  const newHead = n => `<hh:paraHead start="1" level="${n}" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="${INHERIT_CHAR}" checkable="0">${levelPattern(n)}</hh:paraHead>`;
  const ref = attrXml(old, 'idRef', '0');
  let xml = current && ref !== '0' ? shape(header, 'numbering', ref)
    : `<hh:numbering id="1" start="0">${Array.from({ length: 10 }, (_, i) => newHead(i + 1)).join('')}</hh:numbering>`;
  let head = elements(xml, 'hh:paraHead').find(t => Number(attrXml(t.xml, 'level')) === level);
  if (!head) {
    const at = elements(xml, 'hh:paraHead').find(t => Number(attrXml(t.xml, 'level')) > level)?.start ?? xml.indexOf('</hh:numbering>');
    if (at < 0) fail('FORMAT_UNSUPPORTED', '문단 번호 정의에 수준을 추가할 수 없습니다');
    const h = newHead(level);
    xml = xml.slice(0, at) + h + xml.slice(at);
    head = { start: at, blockEnd: at + h.length, xml: h };
  }
  const patch = {};
  if (heading.format != null) patch.numFormat = heading.format;
  if (heading.start != null) patch.start = heading.start;
  if (heading.pattern !== undefined && attrXml(head.xml, 'text') !== null) patch.text = heading.pattern;
  let h = rootAttrs(head.xml, patch);
  if (heading.pattern !== undefined) {
    const token = open(h);
    h = h.slice(0, token.end).replace(/\/>$/, '>') + escapeText(heading.pattern) + '</hh:paraHead>';
  }
  xml = xml.slice(0, head.start) + h + xml.slice(head.blockEnd);
  return { type: 'NUMBER', idRef: header.addItem('numberings', 'numbering', xml), level: level - 1 };
}
function headingVariant(header, para, heading, charId) {
  if (heading.type === 'NONE') return { type: 'NONE', idRef: '0', level: '0' };
  const old = elements(para, 'hh:heading')[0]?.xml;
  if (heading.type === 'OUTLINE') return { type: 'OUTLINE', idRef: attrXml(old, 'type') === 'OUTLINE' ? attrXml(old, 'idRef', '0') : '0', level: heading.level - 1 };
  if (heading.type === 'NUMBER') return numberingVariant(header, old, heading);
  const src = attrXml(old, 'type') === 'BULLET' ? shape(header, 'bullet', attrXml(old, 'idRef')) : null;
  if (!heading.char && (!src || attrXml(src, 'useImage') === '1')) fail('FORMAT_SPEC', "문자 글머리표를 새로 지정할 때는 char가 필요합니다 — heading {type:'BULLET', char:'●'} 처럼 글머리 문자 하나를 함께 줍니다");
  const template = `<hh:bullet id="1" char="" useImage="0"><hh:paraHead level="0" align="LEFT" useInstWidth="0" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="${INHERIT_CHAR}" checkable="0"/></hh:bullet>`;
  let xml = src || template;
  if (heading.char !== undefined) {
    xml = rootAttrs(xml, { char: heading.char, useImage: '0' });
    const images = elements(xml, 'hc:img');
    xml = apply(xml, images.map(t => ({ start: t.start, end: t.blockEnd, text: '' })));
  }
  if (heading.color != null || heading.sizePt != null) {
    const head = elements(xml, 'hh:paraHead')[0]?.xml;
    const marker = attrXml(head, 'charPrIDRef', INHERIT_CHAR);
    const id = charVariant(header, marker === INHERIT_CHAR ? charId : marker, {
      ...(heading.color ? { color: heading.color.toUpperCase() } : {}), ...(heading.sizePt ? { sizePt: heading.sizePt } : {}),
    });
    xml = patchElements(xml, 'hh:paraHead', { charPrIDRef: id });
  }
  return { type: 'BULLET', idRef: header.addItem('bullets', 'bullet', xml), level: '0' };
}

const paragraph2016 = 'http://www.hancom.co.kr/hwpml/2016/paragraph';
function hpDeclaration(header) {
  return /<hh:head\b[^>]*\sxmlns:hp\s*=/.test(header.xml) ? '' : ' xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"';
}
function writeStyleHeading(header, para, values) {
  const heads = elements(para, 'hh:heading');
  if (!heads.length) fail('FORMAT_UNSUPPORTED', '문단 머리(hh:heading)가 없습니다');
  const high = values.type !== 'NONE' && Number(values.level) >= 7;
  const h = heads[0];
  const next = rootAttrs(h.xml, values);
  if (heads.length === 1 && !high) return para.slice(0, h.start) + next + para.slice(h.blockEnd);
  // 한/글 2022 개요 8~10과 rhwp의 hwpx_heading_switch. 2011 호환 갈래는 NONE/0/0이다.
  const fallback = { type: 'NONE', idRef: '0', level: '0' };
  const sw = elements(para, 'hp:switch').find(t => t.start < h.start && h.start < t.blockEnd);
  if (!sw) {
    if (heads.length !== 1) fail('FORMAT_UNSUPPORTED', '문단 머리 갈래를 식별할 수 없습니다');
    const xml = `<hp:switch${hpDeclaration(header)}><hp:case hp:required-namespace="${paragraph2016}">${next}</hp:case><hp:default><hh:heading type="NONE" idRef="0" level="0"/></hp:default></hp:switch>`;
    return para.slice(0, h.start) + xml + para.slice(h.blockEnd);
  }
  const branch = elements(sw.xml, 'hp:case').find(t => attrXml(t.xml, 'hp:required-namespace') === paragraph2016);
  const def = elements(sw.xml, 'hp:default')[0];
  const inBranch = (item, b) => b && sw.start + b.start < item.start && item.blockEnd < sw.start + b.blockEnd;
  if (heads.length !== 2 || !inBranch(h, branch) || !inBranch(heads[1], def))
    fail('FORMAT_UNSUPPORTED', '문단 머리의 확장 갈래를 안전하게 변경할 수 없습니다');
  const tags = scan(sw.xml).filter(t => t.type === 'open' || t.type === 'selfclose').map(t => t.name);
  if (!high && tags.join(' ') === 'hp:switch hp:case hh:heading hp:default hh:heading')
    return para.slice(0, sw.start) + next + para.slice(sw.blockEnd);
  return apply(para, [{ start: h.start, end: h.blockEnd, text: next },
    { start: heads[1].start, end: heads[1].blockEnd, text: rootAttrs(heads[1].xml, high ? fallback : values) }]);
}

function tabVariant(header, para, tabs, modern = true) {
  const id = attrXml(para, 'tabPrIDRef', '0');
  let xml = header.block('tabPr', id);
  if (!xml && id !== '0') fail('NO_FORMAT', `탭 모양 ${id}가 없습니다`);
  xml ??= '<hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/>';
  const flags = {};
  if (tabs.autoLeft != null) flags.autoTabLeft = Number(tabs.autoLeft);
  if (tabs.autoRight != null) flags.autoTabRight = Number(tabs.autoRight);
  xml = rootAttrs(xml, flags);
  if (tabs.stops) {
    // 한/글 표준서식 차례 탭은 같은 물리 위치를 case에 HWPUNIT(1pt=100), default에 그 두 배로 기록한다.
    const stops = [...tabs.stops].sort((a, b) => a.posPt - b.posPt);
    let previous = -1;
    const items = stops.map(stop => {
      const pos = Math.round(stop.posPt * 100);
      if (pos === previous) fail('FORMAT_SPEC', `같은 위치에 두 개의 탭을 지정할 수 없습니다 — tabs.stops 의 posPt ${stop.posPt}(${pos / 100}pt)가 겹칩니다`);
      previous = pos;
      const at = `type="${stop.type ?? 'LEFT'}" leader="${stop.leader ?? 'NONE'}"`;
      // [hwpx-cowork] 2026-12-01 xmlVersion 1.4 미만 판은 옛 꼴(switch 없는 tabItem, 1pt=200)로 쓴다. 한/글 2022 는 그 판의
      // HwpUnitChar case 값을 옛 단위로 읽어 탭이 절반 자리로 간다(편집기 엔진 내보내기 39c5e2a3f2 와 같은 규칙, 사용자 결정 12-01).
      if (!modern) return `<hh:tabItem pos="${pos * 2}" ${at}/>`;
      return `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/HwpUnitChar"><hh:tabItem pos="${pos}" ${at} unit="HWPUNIT"/></hp:case><hp:default><hh:tabItem pos="${pos * 2}" ${at}/></hp:default></hp:switch>`;
    });
    const tag = xml.slice(0, open(xml).end).replace(/\s*\/?>$/, '');
    const ns = items.length && modern && !attrXml(xml, 'xmlns:hp') ? hpDeclaration(header) : '';
    xml = items.length ? tag + ns + '>' + items.join('') + '</hh:tabPr>' : tag + '/>';
  }
  return header.addItem('tabProperties', 'tabPr', xml);
}

function paragraphBorder(header, para, border) {
  const old = elements(para, 'hh:border')[0]?.xml;
  if (!old) fail('FORMAT_UNSUPPORTED', '문단 테두리(hh:border)가 없습니다');
  const patch = {}; const sides = {};
  for (const side of borderSides) {
    if (border.all || border[side]) {
      const l = { ...border.all, ...border[side] };
      sides[side] = lineSpec({ type: l.type, width_mm: l.widthMm, color: l.color }, side);
    }
    if (border.offsetMm?.[side] != null) patch['offset' + side[0].toUpperCase() + side.slice(1)] = Math.round(border.offsetMm[side] * 7200 / 25.4);
  }
  if (border.connect != null) patch.connect = Number(border.connect);
  if (border.ignoreMargin != null) patch.ignoreMargin = Number(border.ignoreMargin);
  if (Object.keys(sides).length || border.fill != null) {
    let id = attrXml(old, 'borderFillIDRef', '0');
    if (id === '0' && !header.block('borderFill', id)) {
      const none = { type: 'NONE', width: '0.1 mm', color: '#000000' };
      id = header.borderFill(Object.fromEntries(borderSides.map(s => [s, none])));
    }
    patch.borderFillIDRef = patchBorderFill(header, id, { sides, fill: border.fill === 'none' ? 'none' : border.fill?.toUpperCase() });
  }
  return patchElements(para, 'hh:border', patch);
}

function paraVariant(header, baseId, patch = {}, modern = true, charId = '0', resolvedHeading = null) {
  const src = shape(header, 'paraPr', baseId); let xml = src;
  if (patch.align !== undefined) xml = patchElements(xml, 'hh:align', { horizontal: patch.align });
  const names = { spaceBeforePt: 'hc:prev', spaceAfterPt: 'hc:next', indentPt: 'hc:intent', leftMarginPt: 'hc:left', rightMarginPt: 'hc:right' };
  const cases = elements(xml, 'hp:case'); const defaults = elements(xml, 'hp:default');
  const units = t => cases.some(c => c.start < t.start && c.blockEnd > t.end && attrXml(c.xml, 'hp:required-namespace', '').includes('HwpUnitChar')) ? (modern ? 100 : 200) : defaults.some(c => c.start < t.start && c.blockEnd > t.end) ? (modern ? 200 : 400) : (modern ? 100 : 200);
  const edits = [];
  for (const [key, tag] of Object.entries(names)) if (patch[key] !== undefined) {
    const es = elements(xml, tag); if (!es.length) fail('FORMAT_UNSUPPORTED', `${tag} 요소가 없습니다`);
    for (const t of es) edits.push({ start: t.start, end: t.end, text: setAttrs(xml.slice(t.start, t.end), { value: Math.round(patch[key] * units(t)), unit: 'HWPUNIT' }) });
  }
  if (patch.lineSpacing !== undefined) {
    const es = elements(xml, 'hh:lineSpacing'); if (!es.length) fail('FORMAT_UNSUPPORTED', '줄 간격 요소가 없습니다');
    for (const t of es) edits.push({ start: t.start, end: t.end, text: setAttrs(xml.slice(t.start, t.end), { type: patch.lineSpacing.type, value: Math.round(patch.lineSpacing.value * (patch.lineSpacing.type === 'PERCENT' ? 1 : units(t))), unit: 'HWPUNIT' }) });
  }
  xml = apply(xml, edits);
  if (patch.heading) xml = writeStyleHeading(header, xml, resolvedHeading || headingVariant(header, xml, patch.heading, charId));
  if (patch.tabs) xml = rootAttrs(xml, { tabPrIDRef: tabVariant(header, xml, patch.tabs, modern) });
  if (patch.border) xml = paragraphBorder(header, xml, patch.border);
  if (patch.oneLine !== undefined) {
    const bs = elements(xml, 'hh:breakSetting');
    if (!bs.length) fail('FORMAT_UNSUPPORTED', '줄 나눔 설정(hh:breakSetting) 요소가 없습니다');
    xml = patchElements(xml, 'hh:breakSetting', { lineWrap: patch.oneLine ? 'SQUEEZE' : 'BREAK' });
  }
  // [hwpx-cowork] 쪽 나눔 끄기: 문단 모양이 켜 둔 것도 그 문단만 끈다(켜기는 문단 태그로 — formatRange). 문단 모양이 없거나 꺼져 있으면 그대로
  if (patch.pageBreakBefore === false && elements(xml, 'hh:breakSetting').some(t => ['1', 'true'].includes(attrXml(t.xml, 'pageBreakBefore')))) {
    xml = patchElements(xml, 'hh:breakSetting', { pageBreakBefore: '0' });
  }
  return xml === src ? String(baseId) : header.addItem('paraProperties', 'paraPr', xml);
}

// 표준서식의 장·절 제목 스타일(아래 isTitleStyleName 이 쓴다)
const STANDARD_HEADING_STYLES = ['&본문 1.', '&본문1)'];
const isStandardHeadingStyle = (name) => STANDARD_HEADING_STYLES.includes(String(name ?? ''));
// 제목 스타일 이름인가 — 이름에 '제목'·heading·title 이 든 문단 스타일(표·그림 제목, 차례·머리말 스타일은 아님)과 표준서식의 장·절. 좁게 잡는다: '개요 1~7'·개요 문단 모양·'본문 1' 같은 이름은
// 번호 붙은 본문 줄로도 흔히 쓴다 — 그 뒤에 스타일 없이 넣은 문단은 전처럼 앞 문단 꼴을 잇는다(목록에 줄을 더하는 넣기). 쓰는 곳: engine/doc.js _shapeAfterHeading · server/mcp2/ops.js 의 영수증 알림
const TITLE_STYLE_NAME = /제목|heading|title/i;
const NOT_TITLE_STYLE_NAME = /표|그림|캡션|주석|단위|머리말|꼬리말|쪽|차례|목차/;
export const isTitleStyleName = (name) => { const s = String(name ?? ''); return isStandardHeadingStyle(s) || (TITLE_STYLE_NAME.test(s) && !NOT_TITLE_STYLE_NAME.test(s)); };

// [hwpx-cowork] 2026-11-18: 머리(header.xml)가 같으면 다시 훑지 않는다. 돌려주는 것은 부를 때마다 새 사본이다 — 받은 쪽이 목록을 고쳐도 다음 조회가 오염되지 않는다
// (tests/formatting_engine.test.mjs '공개 목록 수정에 오염되지 않는다').
// 문단 모양 301개·453KB 머리인 문서에서 한 번이 70ms 였고, 서식 제안 하나를 만들 때마다 두 번(스타일 번호 확인·사전 검사 사본) 불려
// 칸 서식 200개 저장 53초 가운데 28초가 이 훑기였다(docs/MCP_REDESIGN_2026-11-16.md §15). 위 fontIndex 와 같은 꼴(머리 객체 + xml 견줌)
const catalogs = new WeakMap();
// [hwpx-cowork] 2026-12-11 머리 객체마다 기억(정의 글이 같으면 그대로 — stillDefines), 돌려주는 것은 부를 때마다 새 사본(예전처럼 받은 쪽이 고쳐도 된다).
// 서식 바꾸기(formatRange)가 넣기마다 머리 전체의 스타일을 다시 훑었다
const styleLists = new WeakMap();
export function styleDefinitions(doc) {
  const header = doc.header; let memo = styleLists.get(header);
  if (!memo || !stillDefines(memo, header)) {
    memo = { xml: header.xml, list: elements(header.xml, 'hh:style').map(t => ({ id: attrXml(t.xml, 'id'), name: attrXml(t.xml, 'name'), engName: attrXml(t.xml, 'engName'), type: attrXml(t.xml, 'type', 'PARA'), charPrId: attrXml(t.xml, 'charPrIDRef', '0'), paraPrId: attrXml(t.xml, 'paraPrIDRef', '0') })) };
    if (header && typeof header === 'object') styleLists.set(header, memo);
  }
  return memo.list.map(s => ({ ...s }));
}
export function namedStyle(doc, value, list = styleDefinitions(doc)) {
  const name = String(value);
  const exact = list.filter(s => s.name === name);
  const hits = exact.length ? exact : list.filter(s => s.name.trim() === name.trim());
  if (hits.length > 1) fail('NO_STYLE', `이름이 겹치는 스타일입니다: ${name}(스타일 ID ${hits.map(s => s.id).join(' · ')}). read(view='styles')의 스타일 ID로 지정하세요`);
  const direct = hits[0] || list.find(s => s.id === name);
  if (direct || !['&□', '&■'].includes(name.trim())) return direct;
  // 표준서식 안내에서 쓰는 두 표시 이름. 실제 이름(또는 ID)이 일치할 때는 항상 그 문단 스타일이 우선이다.
  const candidates = list.filter(s => s.type === 'PARA' && styleKey(s.name) === styleKey(name));
  if (candidates.length > 1) fail('NO_STYLE', `「${name}」와 기호만 다른 스타일이 여럿입니다(${someOf(candidates.map(s => `${quote(s.name)} ID ${s.id}`))}). read(view='styles')의 실제 이름이나 ID를 지정하세요`);
  if (candidates.length === 1 && [...candidates[0].name].some(privateStyleChar)) return candidates[0];
}

// 읽기의 사용 수와 변경 대상이 같은 문단이어야 한다. 메모 안의 자손·삭제된 개체·대체 XML 갈래를 제외한다.
// [hwpx-cowork] 2026-12-09 skipFirst: 구역 0 첫 본문 문단(빈 문서 작업 기록 메모 전용 줄 간격 0% 문단)을 제외하고 센다(기존 대기 제안의 state.styles 대조용).
// [hwpx-cowork] 2026-12-22 skip: 이 주소의 문단(과 그 안쪽)을 없는 것으로 센다(같은 요청이 제안 뒤에 넣은 문단 — server/style-follow.js)
export function styleUsage(doc, ordinals = false, { skipFirst = false, skip = null } = {}) {
  const uses = new Map();
  for (const sec of doc.sections) {
    const excluded = new Set(); let ordinal = 0;
    const firstBody = skipFirst && sec.index === 0 ? sec.bodyParas[0] : null;
    for (const p of sec.paras) {
      if (p === firstBody || skip?.has(p.ref) || p.container === 'hp:fieldBegin' || excluded.has(p.parent) || !Section.visibleParagraph(p, 'final')) { excluded.add(p); continue; }
      const id = attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0';
      if (!uses.has(id)) uses.set(id, []);
      uses.get(id).push(ordinals ? [sec.index, ordinal, attr(sec.xml, sec.tokens[p.openTok], 'id') ?? ''] : p.ref);
      ordinal++;
    }
  }
  return uses;
}

/**
 * [hwpx-cowork] 2026-12-22 그 스타일을 쓰는 문단마다의 꼴(문단 차례) → [{ ref, para: 문단 모양, chars: [글자 모양…], shown: [보이는 글자·자동 번호의 모양…], text: 글 지문, layout: 글자마다의 모양 지문 }] —
 * 제안한 뒤 누가 고친 꼴인지 가릴 때(server/style-follow.js)
 */
export function styleLooks(doc, name) {
  const s = namedStyle(doc, name); if (!s) return [];
  const print = (list) => { let h = 0x811c9dc5; for (const x of list) for (let i = 0; i <= x.length; i++) h = Math.imul(h ^ (i < x.length ? x.charCodeAt(i) : 1), 0x01000193) >>> 0; return h.toString(36); };
  return (styleUsage(doc).get(s.id) || []).map((ref) => {
    const { sec, p } = doc.resolve(ref); const seen = Section.visibleChars(p, 'final');
    return { ref, para: attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0', chars: [...new Set(Section.finalRuns(p).map((r) => r.charPr ?? '0'))],
      shown: [...new Set([...seen.filter((c) => /\S/.test(c.ch)).map((c) => c.run?.charPr ?? '0'), ...automaticNumberRuns(p).map((x) => x.charPrId)])], text: print(seen.map((c) => c.ch)), layout: print(seen.map((c) => c.run?.charPr ?? '0')) };
  });
}

export function styleDependencies(doc, watched, { skipFirst = false, skip = null } = {}) {
  const list = styleDefinitions(doc);
  const uses = styleUsage(doc, true, { skipFirst, skip });
  return [...watched].map(([name, members]) => {
    const s = namedStyle(doc, name, list);
    return s ? [name, s.id, semanticShapeHash(doc, 'style', s.id), members ? uses.get(s.id) || [] : null] : [name, null];
  });
}

export function styleHeading(doc, style) {
  const head = elements(doc.header.block('paraPr', style.paraPrId) || '', 'hh:heading')[0]?.xml;
  const type = attrXml(head, 'type', 'NONE');
  if (type === 'BULLET') {
    const b = doc.header.block('bullet', attrXml(head, 'idRef'));
    if (!b) return { type, missing: true };
    const markerId = attrXml(elements(b, 'hh:paraHead')[0]?.xml, 'charPrIDRef', INHERIT_CHAR);
    const cp = markerId === INHERIT_CHAR ? null : doc.header.block('charPr', markerId);
    return { type, char: attrXml(b, 'char'), ...(attrXml(b, 'useImage') === '1' ? { image: true } : {}),
      ...(cp ? { color: attrXml(cp, 'textColor'), sizePt: Number(attrXml(cp, 'height')) / 100 } : {}) };
  }
  const level = Number(attrXml(head, 'level', '0')) + 1;
  if (type === 'NUMBER') {
    const num = doc.header.block('numbering', attrXml(head, 'idRef'));
    const h = elements(num || '', 'hh:paraHead').find(t => Number(attrXml(t.xml, 'level')) === level);
    if (h) return { type, level, format: attrXml(h.xml, 'numFormat', 'DIGIT'), start: Number(attrXml(h.xml, 'start', '1')),
      pattern: decodeEntities(h.xml.slice(h.end - h.start, h.xml.indexOf('</hh:paraHead>'))) || attrXml(h.xml, 'text', '') };
  }
  return type === 'NONE' ? { type } : { type, level };
}

// 상세 조회를 명시한 스타일 하나에만 관련 정의를 풀어 준다. 문서 전체 목록·기본 도구 설명에는 싣지 않는다.
export function styleDetail(doc, s) {
  const header = doc.header; const para = shape(header, 'paraPr', s.paraPrId);
  const tab = header.block('tabPr', attrXml(para, 'tabPrIDRef', '0')) || '';
  const cases = elements(tab, 'hp:case').filter(t => attrXml(t.xml, 'hp:required-namespace', '').includes('HwpUnitChar'));
  const defaults = elements(tab, 'hp:default');
  const stops = elements(tab, 'hh:tabItem').filter(t => !cases.length || !defaults.some(d => t.start > d.start && t.start < d.blockEnd)).map(t => ({
    posPt: Number(attrXml(t.xml, 'pos')) / (attrXml(t.xml, 'unit') === 'HWPUNIT' ? 100 : 200),
    type: attrXml(t.xml, 'type', 'LEFT'), leader: attrXml(t.xml, 'leader', 'NONE'),
  }));
  const b = elements(para, 'hh:border')[0]?.xml;
  const bf = header.block('borderFill', attrXml(b, 'borderFillIDRef')) || '';
  const border = { offsetMm: {}, connect: attrXml(b, 'connect') === '1', ignoreMargin: attrXml(b, 'ignoreMargin') === '1' };
  for (const side of borderSides) {
    const line = elements(bf, `hh:${side}Border`)[0]?.xml;
    if (line) border[side] = { type: attrXml(line, 'type'), widthMm: parseFloat(attrXml(line, 'width')), color: attrXml(line, 'color') };
    const val = Number(attrXml(b, 'offset' + side[0].toUpperCase() + side.slice(1), '0'));
    border.offsetMm[side] = Number((val * 25.4 / 7200).toFixed(3));
  }
  border.fill = attrXml(elements(bf, 'hc:winBrush')[0]?.xml, 'faceColor', 'none');
  return { ...s, char: charProps(header, s.charPrId), paragraph: { ...paraProps(header, s.paraPrId, modernUnits(doc)),
    heading: styleHeading(doc, s), tabs: { autoLeft: attrXml(tab, 'autoTabLeft') === '1', autoRight: attrXml(tab, 'autoTabRight') === '1', stops }, border } };
}

// [hwpx-cowork] 2026-12-05 같은 header.xml 반복 조회(스타일 학습·표 꼴 추출·일괄 서식 점검)의 fonts·charProps·paraProps 캐시
const inspectCaches = new WeakMap();
function inspectCacheFor(doc) {
  const header = doc.header; const modern = modernUnits(doc);
  let c = inspectCaches.get(header);
  // [hwpx-cowork] 2026-12-11 정의 글이 같으면 그대로(stillDefines — 변경 추적 항목만 더해진 머리)
  if (!c || c.modern !== modern || !stillDefines(c, header)) {
    c = { xml: header.xml, modern, fonts: null, chars: new Map(), paras: new Map() };
    if (header && typeof header === 'object') inspectCaches.set(header, c);
  }
  return c;
}
function cachedFonts(doc, c) { return c.fonts ?? (c.fonts = fonts(doc.header)); }
function cachedCharProps(doc, c, id) {
  const k = String(id);
  if (!c.chars.has(k)) c.chars.set(k, charProps(doc.header, k, cachedFonts(doc, c)));
  return { ...c.chars.get(k) };
}
/** 글자 모양 id → inspectFormatting 의 run.char 와 같은 꼴 — [hwpx-cowork] 2026-12-11 빈 줄 역할 스타일(빈 문단의 글자 모양 emptyCharPrId)을 읽는다 */
export function charShapeProps(doc, id) { return id == null ? null : charProps(doc.header, String(id)); }
/** [hwpx-cowork] 2026-12-22 문단 모양 하나의 값(없는 번호면 null) — 스타일이 새 문서 틀 값 그대로인지 견줄 때(engine/agency/object-look.js) */
export function paraShapeProps(doc, id) { return id == null ? null : paraProps(doc.header, String(id), modernUnits(doc)); }
function cachedParaProps(doc, c, id) {
  const k = String(id);
  if (!c.paras.has(k)) c.paras.set(k, paraProps(doc.header, k, c.modern));
  return { ...c.paras.get(k) };
}

/** [hwpx-cowork] 2026-12-05 읽기 전용 카탈로그(호출자가 결과를 수정하지 않을 때 structuredClone 생략) */
export function formattingCatalogReadOnly(doc) {
  const header = doc.header; const modern = modernUnits(doc);
  const previous = catalogs.get(header);
  if (previous && previous.modern === modern && stillDefines(previous, header)) return previous.value;   // [hwpx-cowork] 2026-12-11 정의 글이 같으면 그대로
  const list = fonts(header);
  const value = {
    styles: styleDefinitions(doc),
    charProperties: elements(header.xml, 'hh:charPr').map(t => { const id = attrXml(t.xml, 'id'); return { id, props: charProps(header, id, list) }; }),
    paragraphProperties: elements(header.xml, 'hh:paraPr').map(t => { const id = attrXml(t.xml, 'id'); return { id, props: paraProps(header, id, modern) }; }),
    fonts: list.map(font => ({ ...font })),
  };
  if (header && typeof header === 'object') catalogs.set(header, { xml: header.xml, modern, value });
  return value;
}

export function formattingCatalog(doc) {
  return structuredClone(formattingCatalogReadOnly(doc));
}

/**
 * [hwpx-cowork] 2026-12-10 자동 번호(hp:autoNum — 캡션의 [표 n] 번호 등)만 든 run → 그 run 의 글자 모양 번호를 바꿀 자리.
 * 번호는 글자(hp:t)가 아니라 조판 부호라 글자 모양 범위·서식 보기 runs 에 들지 않는다. 한/글은 번호를 부호를 품은 run 의 글자 모양으로 그린다 —
 * 운영 문서 mxh3b0yea94bd3: 캡션에 스타일을 두 번 입혀도 번호 run 만 앞 장 제목 모양(15pt 굵게)으로 남았고 서식 보기는 글 run 만 보여 AI 가 몰랐다.
 * run 의 부호가 모두 보이는 자동 번호일 때만(다른 부호와 같은 run 이면 그대로 — 쪽 설정·필드 부호의 run 을 바꾸지 않는다).
 * 반환: [{ run, offset(번호 앞 보이는 글자 수), charPrId }]
 */
export function automaticNumberRuns(p, view = 'final') {
  const out = []; const seen = new Set();
  for (const a of p.anchors) {
    if (a.kind !== 'ctrl' || a.inner !== 'hp:autoNum' || !Section.visibleObject(a, view) || !a.run || seen.has(a.run)) continue;
    const mine = p.anchors.filter((x) => x.run === a.run && x.kind === 'ctrl');
    if (!mine.every((x) => x.name === 'hp:ctrl' && x.inner === 'hp:autoNum')) continue;
    seen.add(a.run);
    out.push({ run: a.run, offset: Section.visibleChars({ chars: p.chars.slice(0, a.pos) }, view).length, charPrId: a.run.charPr ?? '0' });
  }
  return out;
}

export function inspectFormatting(doc, ref, { fingerprint: wantFp = true } = {}) {
  const { sec, p } = doc.resolve(ref); const chars = Section.visibleChars(p, 'final'); const runs = [];
  const cache = inspectCacheFor(doc);
  for (let i = 0; i < chars.length; i++) {
    const charPrId = chars[i].run?.charPr ?? '0'; const last = runs.at(-1);
    if (last?.charPrId === charPrId) { last.end++; last.text += chars[i].ch; }
    else runs.push({ start: i, end: i + 1, text: chars[i].ch, charPrId, char: cachedCharProps(doc, cache, charPrId) });
  }
  const styleId = attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0';
  const paraPrId = attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0';
  // [hwpx-cowork] 나눔을 지워 이은 기록은 최종본 run(합칠 때 비게 된 run 은 버림 — Section.finalRuns)
  const fr = Section.finalRuns(p);
  const emptyCharPrId = chars.length ? null : (fr.find(r => !p.anchors.some(a => a.run === r && a.kind === 'ctrl'))?.charPr ?? fr.at(-1)?.charPr ?? '0');
  const text = chars.map(c => c.ch).join('');
  const fingerprint = wantFp ? hash({ styleId, paraPrId, runs: runs.map(r => [r.start, r.end, r.charPrId]), emptyCharPrId, semantic: formattingFingerprint(doc, ref) }) : null;
  // [hwpx-cowork] 2026-12-10 자동 번호의 글자 모양(numbers — runs 밖). 지문에는 넣지 않는다: 이미 저장된 제안·되돌리기 지문(캡션 문단)이 배포 뒤에도 맞게.
  // 번호 모양만 바뀐 서식은 formatRange 가 numbers 를 따로 견줘 changed 로 센다
  const numbers = automaticNumberRuns(p).map(({ offset, charPrId }) => ({ offset, charPrId }));
  return { ref, text, length: chars.length, styleId, paraPrId, paragraph: cachedParaProps(doc, cache, paraPrId), runs, emptyCharPrId, ...(numbers.length ? { numbers } : {}), ...paragraphBreaks(sec, p), ...(wantFp ? { fingerprint } : {}) };
}

/**
 * cp별 모양을 현재 run에 적용한다. 컨트롤/메모 본문은 범위에 포함시키지 않는다.
 * [hwpx-cowork] 2026-12-10 numberIds(Map run → 모양 번호 — automaticNumberRuns 의 run): 자동 번호 부호의 run 모양도 바꾼다(그 run 의 hp:t 밖 부분)
 */
export function characterShapeEdits(sec, p, desired, emptyId = null, numberIds = null) {
  const fc = Section.visibleChars(p, 'final'); const wanted = new Map(fc.map((c, i) => [c, desired[i] ?? c.run?.charPr ?? '0']));
  const edits = [];
  for (const run of p.runs) {
    const chars = p.chars.filter(c => c.run === run); const ctrl = p.anchors.some(a => a.run === run && a.kind === 'ctrl');
    const old = run.charPr; const runTok = sec.tokens[run.openTok]; const runOpen = sec.xml.slice(runTok.start, runTok.end);
    const target = c => wanted.get(c) ?? old;
    // 부호 부분(hp:t 밖)의 모양: 자동 번호 run 이면 numberIds 가 정한 것, 아니면 원래 모양 그대로
    const base = ctrl && numberIds?.has(run) ? numberIds.get(run) : old;
    if (!chars.length) {
      if (ctrl) { if (base !== old) edits.push({ start: runTok.start, end: runTok.end, text: setAttrs(runOpen, { charPrIDRef: base }) }); continue; }
      if (emptyId !== null && old !== emptyId) edits.push({ start: runTok.start, end: runTok.end, text: setAttrs(runOpen, { charPrIDRef: emptyId }) });
      continue;
    }
    if (base === old && chars.every(c => target(c) === old)) continue;
    let current = ctrl ? base : target(chars[0]);
    if (current !== old) edits.push({ start: runTok.start, end: runTok.end, text: setAttrs(runOpen, { charPrIDRef: current }) });
    const split = (c, cp) => `</hp:t></hp:run>${setAttrs(runOpen, { charPrIDRef: cp })}${sec.xml.slice(c.t.openStart, c.t.openEnd)}`;
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      if (target(c) !== current) { current = target(c); edits.push({ start: c.raw[0], text: split(c, current) }); }
      // hp:t 밖의 개체는 부호 부분 모양(base)으로 남긴다. 메모 본문은 자신의 문단/run을 가진다.
      if (ctrl && current !== base && chars[i + 1]?.t !== c.t) { edits.push({ start: c.raw[1], text: split(c, base) }); current = base; }
    }
  }
  if (!fc.length && emptyId !== null && !p.runs.some(r => !p.anchors.some(a => a.run === r && a.kind === 'ctrl'))) {
    const at = p.lineseg?.start ?? sec.tokens[p.closeTok].start;
    edits.push({ start: at, text: `<hp:run charPrIDRef="${escapeAttr(emptyId)}"><hp:t/></hp:run>` });
  }
  return edits;
}

function paragraphEdits(sec, p, patch) {
  const t = sec.tokens[p.openTok]; const old = sec.xml.slice(t.start, t.end); const next = setAttrs(old, patch);
  return next === old ? [] : [{ start: t.start, end: t.end, text: next }];
}
/**
 * 탭 글자(hp:tab)의 종류·채움·너비를 source 문단의 같은 차례 탭과 같게 — 글로 넣은 문단의 탭은 `<hp:tab/>` 이라 한/글이 왼쪽 탭으로
 * 그린다(차례의 오른쪽 탭·점선 채움이 사라져 쪽 번호가 가운데로 온다 — 2026-10-29 한/글 PDF 실측). 글이 같은 문단에만 부른다.
 */
function inlineTabEdits(source, sourceRef, sec, p) {
  const sp = source.resolve(sourceRef);
  const tabs = (q) => Section.visibleChars(q, 'final').filter((c) => c.inline === 'hp:tab');
  const S = tabs(sp.p); const T = tabs(p);
  if (!S.length || S.length !== T.length) return [];
  const out = [];
  S.forEach((s, i) => {
    const sx = sp.sec.xml.slice(s.raw[0], s.raw[1]); const t = T[i];
    if (sec.xml.slice(t.raw[0], t.raw[1]) !== sx) out.push({ start: t.raw[0], end: t.raw[1], text: sx });
  });
  return out;
}

function commit(doc, sec, p, edits, header) {
  if (edits.length) for (const ls of Section.linesegs(p)) edits.push({ start: ls.start, end: ls.end, text: '' }); // [hwpx-cowork] member 마다
  const xml = apply(sec.xml, edits);
  // 먼저 구역을 바꿔 끼우고 헤더는 그 뒤에 — 읽다가 실패하면 기존 문서·헤더가 그대로 남는다.
  // [hwpx-cowork] (2026-11-16) Section.load 는 새 상태를 다 만든 뒤에만 바꿔 끼운다. 예전에는 같은 XML 을 버리는 파싱으로 한 번 더 읽었다(큰 구역에서 50ms+)
  if (xml !== sec.xml) sec.load(xml);
  if (header) doc.header.xml = header.xml;
}

export function formatRange(doc, ref, input) {
  const spec = validateFormatSpec(input); const { sec, p } = doc.resolve(ref); const before = inspectFormatting(doc, ref);
  if (!Number.isSafeInteger(spec.start) || !Number.isSafeInteger(spec.end) || spec.end > before.length) fail('RANGE', `범위가 문단 밖입니다 (0..${before.length}) — ${ref} 에 받은 start ${got(spec.start)}·end ${got(spec.end)}`);
  if (spec.expectedFingerprint && spec.expectedFingerprint !== before.fingerprint) fail('FORMAT_CONFLICT', `문단의 글 또는 서식이 바뀌었습니다(${ref}). 다시 조회하세요`);
  const header = new doc.header.constructor(doc.header.xml);
  // [hwpx-cowork] 2026-12-11 스타일 목록만 읽는다(formattingCatalog().styles 와 같은 것 — 머리가 바뀔 때마다 글자·문단 모양 전체를 다시 세던 것이
  // 30쪽 공고문 dry_run 반영 흉내 72초 가운데 15초였다: 서식 들이기가 머리를 바꾼 뒤 새 문단마다 불림)
  const style = spec.styleId === undefined ? null : styleDefinitions(doc).find(s => s.id === spec.styleId);
  if (spec.styleId !== undefined && !style) fail('NO_FORMAT', `스타일 ${spec.styleId}를 찾을 수 없습니다${styleIdHint(doc)}`);
  const paraStyle = style && !['CHAR', 'CHARACTER'].includes(style.type);
  const changesPara = paraStyle || spec.paraPrId !== undefined || Object.keys(spec.paragraph || {}).length > 0;
  if (changesPara && (spec.start !== 0 || spec.end !== before.length)) fail('FORMAT_PARAGRAPH_RANGE', `문단모양과 문단 스타일은 문단 전체 범위를 지정하세요 — ${ref} 에 받은 범위 ${spec.start}..${spec.end}, 문단 전체는 0..${before.length}`);
  const changesChar = !!style || spec.charPrId !== undefined || Object.keys(spec.char || {}).length > 0;
  if (changesChar && spec.start === spec.end && before.length) fail('RANGE', `글자모양에는 비어 있지 않은 선택 범위가 필요합니다 — ${ref} 에 받은 범위 ${spec.start}..${spec.end}(문단 글 0..${before.length})`);
  const fc = Section.visibleChars(p, 'final'); const desired = fc.map(c => c.run?.charPr ?? '0'); const cache = new Map();
  const variant = original => { const base = spec.charPrId ?? style?.charPrId ?? original; if (!cache.has(base)) cache.set(base, charVariant(header, base, spec.char)); return cache.get(base); };
  if (changesChar) for (let i = spec.start; i < spec.end; i++) desired[i] = variant(desired[i]);
  const emptyId = changesChar && !before.length ? variant(before.emptyCharPrId) : null;
  // [hwpx-cowork] 2026-12-10 자동 번호: 문단 전체면 모두, 일부 범위면 앞뒤 글자가 모두 범위 안인 번호만(한/글 블록 선택에 든 부호)
  const whole = spec.start === 0 && spec.end === before.length;
  const numberIds = changesChar ? new Map(automaticNumberRuns(p).filter((x) => whole || (spec.start < x.offset && x.offset < spec.end)).map((x) => [x.run, variant(x.charPrId)])) : null;
  const edits = characterShapeEdits(sec, p, desired, emptyId, numberIds);
  const pp = changesPara ? paraVariant(header, spec.paraPrId ?? (paraStyle ? style.paraPrId : before.paraPrId), spec.paragraph, modernUnits(doc)) : before.paraPrId;
  // 쪽 나눔(pageBreakBefore): 켜기는 문단 태그 pageBreak="1"(새 문단 모양이 이미 켜 두었으면 그대로), 끄기는 문단 태그 "0"(문단 모양은 paraVariant 가 껐다)
  const wantBreak = spec.paragraph?.pageBreakBefore; const tagBreak = {};
  if (typeof wantBreak === 'boolean') {
    if (NESTED_REF.test(String(ref))) fail('FORMAT_SPEC', `쪽 나눔(pageBreakBefore)은 본문 문단에만 줄 수 있습니다(표 칸·글상자 안 문단은 안 됨) — ${ref}`);
    if (!wantBreak) tagBreak.pageBreak = '0';
    else if (!before.pageBreak && !paraPrBreakBefore(header, pp)) tagBreak.pageBreak = '1';
  }
  edits.push(...paragraphEdits(sec, p, { paraPrIDRef: pp, ...(paraStyle ? { styleIDRef: style.id } : {}), ...tagBreak }));
  commit(doc, sec, p, edits, header);
  const after = inspectFormatting(doc, ref);
  const changed = before.fingerprint !== after.fingerprint || JSON.stringify(before.numbers || []) !== JSON.stringify(after.numbers || []);
  return { changed, ref, start: spec.start, end: spec.end, before, after, undo: changed ? { ref, before, afterFingerprint: after.fingerprint } : null };
}

/**
 * [hwpx-cowork] 여러 문단의 서식을 한 번에 바꾼다(2026-11-18 — 문단 전체에만: 스타일·글자 모양·문단 모양). formatRange 를 문단마다 부르면 문단마다
 * 서식 목록을 읽고 구역을 다시 읽는다(문단 2,400개 구역에서 문단 하나에 90ms — 표 칸 2,500개면 4분). 여기서는 모양 변형을 바탕 번호마다 한 번만 만들고,
 * 고칠 자리를 구역별로 모아 구역마다 한 번만 다시 읽는다. 문단 하나의 결과는 formatRange(문단 전체 범위)와 같다(시험 tests/format_paragraphs.test.mjs).
 * refs: 문단 주소(본문·표 칸·글상자 안 — 겹쳐도 한 번만), input: { styleId?, char?, paragraph? }. 쪽 나눔(pageBreakBefore)·범위·모양 번호 직접 지정은 받지 않는다.
 * 실패하면 문서는 그대로다(구역·머리를 모두 계산한 뒤에 바꿔 끼운다). → { changed(서식이 바뀐 문단 수), total }
 */
/**
 * [hwpx-cowork] 2026-12-22 스타일 수정에서 직접 정한 값이 있는 문단(keep)에 입힐 속성만 고르기: 지금 값이 스타일의 옛 값과 같은 속성만, 제안이 직접 적은 속성(own)은 빼고.
 * 값은 XML 그대로 견준다(글꼴·장평·자간은 언어 모두). 꼴이 달라 견줄 수 없으면 그 속성은 둔다
 */
const RAW_CHAR = { font: ['hh:fontRef'], sizePt: '@height', color: '@textColor', shadeColor: '@shadeColor', fontSpace: '@useFontSpace', bold: ['hh:bold'], italic: ['hh:italic'], underline: ['hh:underline'], strikeout: ['hh:strikeout'],
  superscript: ['hh:supscript', 'hh:subscript'], subscript: ['hh:supscript', 'hh:subscript'], ratioPct: ['hh:ratio'], spacingPct: ['hh:spacing'] };
const RAW_PARA = { align: ['hh:align'], lineSpacing: ['hh:lineSpacing'], spaceBeforePt: ['hc:prev'], spaceAfterPt: ['hc:next'], indentPt: ['hc:intent'], leftMarginPt: ['hc:left'], rightMarginPt: ['hc:right'], oneLine: ['hh:breakSetting'], pageBreakBefore: ['hh:breakSetting'],
  heading: ['hh:heading'], tabs: '@tabPrIDRef', border: ['hh:border'] };
const rawOf = (xml, where) => (typeof where === 'string' ? attrXml(xml, where.slice(1), '') : where.map((tag) => elements(xml, tag).map((t) => t.xml).join('')).join('\n'));
function inheritedOnly(patch, raw, xml, baseXml, own) {
  return Object.fromEntries(Object.entries(patch || {}).filter(([k]) => !own.has(k) && raw[k] && rawOf(xml, raw[k]) === rawOf(baseXml, raw[k])));
}

// [hwpx-cowork] 2026-12-23 keep·baseCharPrId·baseParaPrId: 스타일을 고치지 않는 여러 문단 서식(restyle)도 제안한 뒤 직접 정한 값을 덮지 않게 — 그 문단들이 쓰는 스타일의 모양을 옛 값으로 본다
export function formatParagraphs(doc, refs, input, styleChange = null, { keepLook = false, keep: marks = null, baseCharPrId = styleChange?.baseCharPrId, baseParaPrId = styleChange?.baseParaPrId } = {}) {
  // 스타일 교체·갱신에서는 지정한 속성만 바꾼다. 기존 format(styleId)의 전체 서식 적용 계약은 그대로 사용한다.
  const spec = styleChange && !Object.keys(input).length ? {} : validateFormatSpec(input);
  if (['start', 'end', 'expectedFingerprint', 'charPrId', 'paraPrId'].some(k => spec[k] !== undefined)) fail('FORMAT_SPEC', `여러 문단 서식은 스타일·글자모양·문단모양만 받습니다 — 받지 않는 키 ${['start', 'end', 'expectedFingerprint', 'charPrId', 'paraPrId'].filter(k => spec[k] !== undefined).join(', ')}`);
  // [hwpx-cowork] 2026-12-10 쪽 나눔(pageBreakBefore)도 받는다 — 본문 문단마다 formatRange 와 같은 규칙(켜기는 문단 태그, 끄기는 태그 '0' + 문단 모양은 paraVariant).
  // 같은 호출에 styles 가 있으면 문단 하나의 format 도 이 길(서식 일괄)로 와서 '문단 하나씩 주세요'로 거절되던 것(§39.1)
  const wantBreak = spec.paragraph?.pageBreakBefore;
  if (!Array.isArray(refs)) fail('FORMAT_SPEC', '문단 주소 목록이 필요합니다');
  const header = new doc.header.constructor(doc.header.xml);
  const style = spec.styleId === undefined ? null : styleDefinitions(doc).find(s => s.id === spec.styleId);
  if (spec.styleId !== undefined && !style) fail('NO_FORMAT', `스타일 ${spec.styleId}를 찾을 수 없습니다${styleIdHint(doc)}`);
  const paraStyle = !!style && !['CHAR', 'CHARACTER'].includes(style.type);
  const changesPara = paraStyle || !!styleChange || Object.keys(spec.paragraph || {}).length > 0;
  // [hwpx-cowork] 2026-12-21 keepLook: 문단 스타일 이름(styleIDRef)만 달고 문단·글자 모양은 그대로 — 차례에 모을 제목 표시처럼 보이는 꼴을 바꾸지 않을 때(v3 format keep_look)
  if (keepLook && (!paraStyle || styleChange || Object.keys(spec.char || {}).length || Object.keys(spec.paragraph || {}).length)) fail('FORMAT_SPEC', 'keepLook 은 문단 스타일 하나만 받습니다');
  const changesChar = !keepLook && (!!style || Object.keys(spec.char || {}).length > 0);
  if (!changesPara && !changesChar && hasGoneKey(input)) return { changed: 0, total: new Set(refs).size };
  if (!changesPara && !changesChar) fail('FORMAT_SPEC', '바꿀 서식(스타일·글자모양·문단모양)이 없습니다');
  const modern = modernUnits(doc); const chars = new Map(); const paras = new Map();
  const styledChar = original => { const base = style?.charPrId ?? original; if (!chars.has(base)) chars.set(base, charVariant(header, base, spec.char)); return chars.get(base); };
  const heading = styleChange && spec.paragraph?.heading ? elements(shape(header, 'paraPr', styleChange.paraPrId), 'hh:heading')[0]?.xml : null;
  const resolvedHeading = heading ? Object.fromEntries(attrs(heading, open(heading))) : null;
  const paraOf = original => {
    if (styleChange && original === styleChange.baseParaPrId) return styleChange.paraPrId;
    if (keepLook) return original;
    const base = paraStyle ? style.paraPrId : original;
    if (!paras.has(base)) paras.set(base, paraVariant(header, base, spec.paragraph, modern, style?.charPrId, resolvedHeading));
    return paras.get(base);
  };
  // [hwpx-cowork] 2026-12-22 keep(문단 주소 → { own: 둘 속성, chars·paras: 누가 정한 것이 아닌 모양 번호 }): 그 밖의 모양은 스타일의 옛 값과 같은 속성만 바꾼다 —
  // 제안한 뒤 AI·사람이 직접 정한 값을 덮지 않는다(server/style-follow.js)
  const given = styleChange?.keep ?? marks; const keep = given?.size ? given : null; const kept = new Map(); const oldChar = keep && shape(header, 'charPr', baseCharPrId); const oldPara = keep && shape(header, 'paraPr', baseParaPrId);
  const part = (kind, original, own) => {
    const key = `${kind} ${original} ${[...own].sort()}`; if (kept.has(key)) return kept.get(key);
    const isChar = kind === 'char'; const all = (isChar ? spec.char : spec.paragraph) || {}; const patch = inheritedOnly(all, isChar ? RAW_CHAR : RAW_PARA, shape(header, isChar ? 'charPr' : 'paraPr', original), isChar ? oldChar : oldPara, own);
    const id = !Object.keys(patch).length ? original : isChar ? charVariant(header, original, patch) : paraVariant(header, original, patch, modern, undefined, patch.heading ? resolvedHeading : null);
    kept.set(key, { id, all: Object.keys(patch).length === Object.keys(all).length }); return kept.get(key);
  };
  const bySec = new Map(); const seen = new Set();
  for (const ref of refs) {
    if (seen.has(ref)) continue; seen.add(ref);
    const { sec, p } = doc.resolve(ref);
    if (!bySec.has(sec)) bySec.set(sec, []);
    bySec.get(sec).push(p);
  }
  let changed = 0; let left = 0; const next = [];
  for (const [sec, list] of bySec) {
    const edits = [];
    for (const p of list) {
      const mine = []; const mark = keep?.get(p.ref); const own = mark?.own; let whole = true;
      const charOf = !mark ? styledChar : (original, seen = false, i = null) => {
        const held = i == null || !mark.ranges?.length ? own : new Set([...own, ...mark.ranges.filter((g) => i >= g.start && i < g.end).flatMap((g) => [...g.keys])]);
        if (!held.size && mark.chars.has(original)) return styledChar(original); const r = part('char', original, held); if (seen) whole &&= r.all; return r.id;
      };
      if (changesChar) {
        const fc = Section.visibleChars(p, 'final'); let emptyId = null;
        if (!fc.length) {   // 빈 문단: inspectFormatting 의 emptyCharPrId 와 같은 run 의 모양을 바꾼다
          const fr = Section.finalRuns(p);
          emptyId = charOf(fr.find(r => !p.anchors.some(a => a.run === r && a.kind === 'ctrl'))?.charPr ?? fr.at(-1)?.charPr ?? '0');
        }
        // [hwpx-cowork] 2026-12-10 자동 번호 run 도 같은 모양으로(문단 전체 서식 — automaticNumberRuns)
        const numberIds = new Map(automaticNumberRuns(p).map((x) => [x.run, charOf(x.charPrId, true)]));
        mine.push(...characterShapeEdits(sec, p, fc.map((c, i) => charOf(c.run?.charPr ?? '0', /\S/.test(c.ch), i)), emptyId, numberIds));
      }
      if (changesPara) {
        const now = attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0'; const tagBreak = {}; let pp;
        if (mark && (Object.keys(spec.paragraph || {}).some((k) => own.has(k)) || !(now === baseParaPrId || mark.paras.has(now)))) { const r = part('para', now, own); whole &&= r.all; pp = r.id; } else pp = paraOf(now);
        if (typeof wantBreak === 'boolean' && !mark) {
          if (p.parent) fail('FORMAT_SPEC', `쪽 나눔(pageBreakBefore)은 본문 문단에만 줄 수 있습니다(표 칸·글상자 안 문단은 안 됨) — ${p.ref}`);
          const on = attr(sec.xml, sec.tokens[p.openTok], 'pageBreak') === '1';
          if (!wantBreak) { if (on) tagBreak.pageBreak = '0'; } else if (!on && !paraPrBreakBefore(header, pp)) tagBreak.pageBreak = '1';
        }
        mine.push(...paragraphEdits(sec, p, { paraPrIDRef: pp, ...(paraStyle || styleChange ? { styleIDRef: styleChange?.id ?? style.id } : {}), ...tagBreak }));
      }
      if (!whole) left++;
      if (!mine.length) continue;
      changed++;
      if (!keepLook) for (const ls of Section.linesegs(p)) mine.push({ start: ls.start, end: ls.end, text: '' });   // 저장된 줄 정보는 서식이 바뀌면 맞지 않는다(commit 과 같다) — 이름만 단 문단(keepLook)은 꼴이 그대로라 남긴다
      edits.push(...mine);
    }
    // 고칠 자리가 수천이라 조각을 한 번만 잇는다(applyDisjoint — 자리마다 구역 글 전체를 복사하지 않는다). 문단마다 자리가 겹치지 않는다
    if (edits.length) next.push([sec, applyDisjoint(sec.xml, edits)]);
  }
  for (const [sec, xml] of next) if (xml !== sec.xml) sec.load(xml);
  doc.header.xml = header.xml;
  return { changed, total: seen.size, ...(left ? { kept: left } : {}) };
}

/**
 * [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기(tighten — 사용자 지시, 같은 날 2차 사양 '위험 점수'): 글·문장은 그대로 두고 줄 간격과 장평·자간을 허용 범위 안에서 줄인다.
 * 기준(base) = 문단 스타일의 값(지금 값이 아니다 — 이미 조인 문단을 다시 조여도 스타일에서 센 범위를 넘지 않는다). 스타일 값이 비율 줄 간격이 아니거나 스타일이 없으면 지금 값.
 * - 줄 간격(line — 목표 % 또는 lineDown — 기준에서 내릴 %p, 비율 줄 간격 문단만): 하한 = 기준 − 30%p(5%p 단위 6 걸음 — 180 → 150), 100% 밑으로는 내리지 않는다(글줄이 겹친다).
 * - 장평·자간(condense — 단계 t, 90..100): 장평 = 기준 장평 × t/100, 자간 = 기준 자간 − (100−t) × 기준 장평/100 — 언어마다(기준 100·0 이면 t=90 → 90·−10, 장평 200 이면 180·−20).
 * - 넓히지 않는다: 값마다 지금 값이 목표보다 좁으면 지금 값 그대로(이미 더 조인 문단), 하한보다 좁게 따로 정한 값(빈 문서의 작업 기록 메모 문단 0% 등)도 그대로.
 * - 빈 문단(글·개체가 없다 — 다음 쪽으로 넘기려고 넣은 빈 줄일 수 있다)은 바꾸지 않는다.
 * 위험 점수(server/tighten-plan.js 가 안을 고르는 값): 줄 간격 5%p = 1/6, 장평·자간 한 단계(1%) = 0.1 — 문단마다 실제로 내린 걸음만 센다.
 * 자동 번호 run(캡션의 [표 n])도 같은 장평·자간으로. 결과 { changed, total, clamped(하한에 걸린 문단 수), skipped(비율 줄 간격이 아닌 문단 수), empty(건너뛴 빈 문단 수) }
 */
export const TIGHTEN_LIMITS = Object.freeze({ lineDownMax: 30, lineStep: 5, lineFloorAbs: 100, condenseMin: 90, riskLineStep: 1 / 6, riskCondenseStep: 0.1 });
export const tightenLineMin = (base) => Math.min(base, Math.max(TIGHTEN_LIMITS.lineFloorAbs, base - TIGHTEN_LIMITS.lineDownMax));
const langValues = (xml, tag, fallback) => { const el = elements(xml, `hh:${tag}`)[0]?.xml; return Object.fromEntries(LANGS.map(l => [l, el ? Number(attrXml(el, l, fallback)) : fallback])); };

/** 빈 문단인가 — 보이는 글이 빈칸뿐이고 개체(표·그림·도형·수식)가 없다(메모·필드 부호·구역 정의만 있는 문단도 빈 문단) */
export function isEmptyParagraph(p) {
  return !Section.visibleChars(p, 'final').some((c) => !/\s/.test(c.ch || '')) && !p.anchors.some((a) => isObjectAnchor(a) && !a.del);
}

/** 조이기 단계 t 의 장평·자간(언어마다) — cur·style: charPr XML(기준 = 스타일, 없으면 지금 값). { ratio, spacing } 또는 바꿀 것이 없으면 null */
export function condensedValues(curXml, styleXml, t) {
  const cr = langValues(curXml, 'ratio', 100), cs = langValues(curXml, 'spacing', 0);
  const sr = styleXml ? langValues(styleXml, 'ratio', 100) : cr, ss = styleXml ? langValues(styleXml, 'spacing', 0) : cs;
  const ratio = {}, spacing = {}; let same = true;
  for (const l of LANGS) {
    const br = sr[l], bs = ss[l];
    const floorR = Math.round(br * TIGHTEN_LIMITS.condenseMin / 100), floorS = bs - Math.round(br * (100 - TIGHTEN_LIMITS.condenseMin) / 100);
    ratio[l] = cr[l] < floorR ? cr[l] : Math.min(cr[l], Math.round(br * t / 100));
    spacing[l] = cs[l] < floorS ? cs[l] : Math.min(cs[l], bs - Math.round((100 - t) * br / 100));
    if (ratio[l] !== cr[l] || spacing[l] !== cs[l]) same = false;
  }
  return same ? null : { ratio, spacing };
}

/** 글자 모양 하나의 지금 조임 단계(스타일 기준 — 100 = 스타일 그대로, 93 = 장평·자간이 7 단계 조여 있다): 장평·자간 가운데 덜 조인 쪽(언어 가운데 가장 큰 값) */
export function condenseState(curXml, styleXml) {
  if (!styleXml) return 100;
  const cr = langValues(curXml, 'ratio', 100), cs = langValues(curXml, 'spacing', 0), sr = langValues(styleXml, 'ratio', 100), ss = langValues(styleXml, 'spacing', 0);
  return Math.max(...LANGS.map((l) => { const br = sr[l] || 100; return Math.max((100 * cr[l]) / br, 100 - ((ss[l] - cs[l]) * 100) / br); }).map((x) => Math.ceil(x - 1e-9)));
}

function tightenCharVariant(header, baseId, styleCharId, t) {
  const src = shape(header, 'charPr', baseId); const styleXml = styleCharId != null ? header.block('charPr', styleCharId) : null;
  const v = condensedValues(src, styleXml, t); if (!v) return String(baseId);
  let xml = src;
  for (const tag of ['ratio', 'spacing']) {
    xml = elements(xml, `hh:${tag}`).length ? patchElements(xml, `hh:${tag}`, v[tag]) : insertCharChild(xml, tag, `<hh:${tag} ${LANGS.map(l => `${l}="${v[tag][l]}"`).join(' ')}/>`);
  }
  return xml === src ? String(baseId) : header.addItem('charProperties', 'charPr', xml);
}

/** 문단의 조이기 정보: { style(이름), type, cur(지금 %), base(스타일 값), min, fixed?(하한보다 좁게 따로 정함), cond(지금 장평·자간 단계), empty?(빈 문단) } — 비율 줄 간격이 아니면 base·min 없음 */
export function tightenParaInfo(doc, ref, cache = null) {
  const { sec, p } = doc.resolve(ref); const tok = sec.tokens[p.openTok];
  const cat = formattingCatalogReadOnly(doc); const memo = cache || {};
  memo.styles ??= new Map(cat.styles.map(s => [String(s.id), s])); memo.modern ??= modernUnits(doc); memo.pp ??= new Map(); memo.cs ??= new Map();
  const ls = (id) => { if (!memo.pp.has(id)) memo.pp.set(id, paraProps(doc.header, id, memo.modern).lineSpacing); return memo.pp.get(id); };
  const style = memo.styles.get(attr(sec.xml, tok, 'styleIDRef') ?? '0'); const cur = ls(attr(sec.xml, tok, 'paraPrIDRef') ?? '0');
  const empty = isEmptyParagraph(p);
  const sc = style?.charPrId != null ? String(style.charPrId) : null;
  const condOf = (id) => { const k = `${id}|${sc}`; if (!memo.cs.has(k)) memo.cs.set(k, condenseState(shape(doc.header, 'charPr', id), sc != null ? doc.header.block('charPr', sc) : null)); return memo.cs.get(k); };
  const runIds = [...new Set(Section.visibleChars(p, 'final').filter((c) => !/\s/.test(c.ch || '')).map((c) => String(c.run?.charPr ?? '0')))];
  const cond = runIds.length ? Math.max(...runIds.map(condOf)) : 100;
  const extra = { cond, ...(empty ? { empty: true } : {}) };
  if (cur.type !== 'PERCENT') return { style: style?.name ?? null, type: cur.type, cur: cur.value, ...extra };
  const sv = style ? ls(String(style.paraPrId)) : null; const base = sv?.type === 'PERCENT' ? sv.value : cur.value;
  const min = tightenLineMin(base);
  return { style: style?.name ?? null, type: 'PERCENT', cur: cur.value, base, min, ...(cur.value < min ? { fixed: true } : {}), ...extra };
}

export function tightenParagraphs(doc, refs, { line = null, lineDown = null, condense = null } = {}) {
  if (lineDown != null) {
    if (!(Number.isFinite(lineDown) && lineDown >= 0 && lineDown <= 100)) fail('FORMAT_SPEC', `줄 간격 내림(lineDown)은 %p 숫자입니다(0~100) — 받은 값 ${got(lineDown)}`);
    if (line != null) fail('FORMAT_SPEC', `줄 간격은 line(목표 %)·lineDown(기준에서 내릴 %p) 가운데 하나로 줍니다 — 받은 line ${got(line)}·lineDown ${got(lineDown)}`);
  }
  if (!Array.isArray(refs)) fail('FORMAT_SPEC', '문단 주소 목록이 필요합니다');
  if (line != null && !(Number.isFinite(line) && line > 0 && line <= 500)) fail('FORMAT_SPEC', `줄 간격(line)은 목표 % 숫자입니다(0 초과 500 이하) — 받은 값 ${got(line)}`);
  if (condense != null && !(Number.isInteger(condense) && condense >= TIGHTEN_LIMITS.condenseMin && condense <= 100)) fail('FORMAT_SPEC', `장평·자간 단계(condense)는 ${TIGHTEN_LIMITS.condenseMin}~100 의 정수입니다 — 받은 값 ${got(condense)}`);
  if (line == null && lineDown == null && condense == null) fail('FORMAT_SPEC', '줄 간격(line·lineDown)·장평 자간(condense) 가운데 하나가 필요합니다');
  const header = new doc.header.constructor(doc.header.xml); const modern = modernUnits(doc);
  const styles = new Map(styleDefinitions(doc).map(s => [String(s.id), s]));   // [hwpx-cowork] 2026-12-12 스타일 목록만(서식 목록 전체를 만들지 않는다 — 같은 값)
  const paras = new Map(); const chars = new Map();
  const charOf = (id, styleChar) => { const k = `${id}|${styleChar}`; if (!chars.has(k)) chars.set(k, tightenCharVariant(header, id, styleChar, condense)); return chars.get(k); };
  const bySec = new Map(); const seen = new Set();
  for (const ref of refs) {
    if (seen.has(ref)) continue; seen.add(ref);
    const { sec, p } = doc.resolve(ref);
    if (!bySec.has(sec)) bySec.set(sec, []);
    bySec.get(sec).push(p);
  }
  let changed = 0, clamped = 0, skipped = 0, empty = 0; const next = [];
  for (const [sec, list] of bySec) {
    const edits = [];
    for (const p of list) {
      // 빈 문단은 그대로(다음 쪽으로 넘기려고 넣은 빈 줄일 수 있다 — 조이면 넘기던 글이 앞 쪽으로 올라온다)
      if (isEmptyParagraph(p)) { empty++; continue; }
      const tok = sec.tokens[p.openTok]; const style = styles.get(attr(sec.xml, tok, 'styleIDRef') ?? '0');
      const mine = [];
      if (line != null || lineDown != null) {
        const ppId = attr(sec.xml, tok, 'paraPrIDRef') ?? '0'; const cur = paraProps(header, ppId, modern).lineSpacing;
        if (cur.type !== 'PERCENT') skipped++;
        else {
          const sv = style ? paraProps(header, style.paraPrId, modern).lineSpacing : null;
          const base = sv?.type === 'PERCENT' ? sv.value : cur.value; const min = tightenLineMin(base);
          const goal = lineDown != null ? base - lineDown : line;
          if (goal < min) clamped++;
          const want = Math.min(base, Math.max(min, Math.round(goal)));
          // 넓히지 않는다(지금 값이 목표보다 좁으면 그대로), 지금 값이 하한보다 작으면 따로 정한 좁은 줄(빈 문서의 작업 기록 메모 문단 0% 등) — 그대로 둔다
          if (cur.value >= min && want < cur.value) {
            const k = `${ppId}|${want}`;
            if (!paras.has(k)) paras.set(k, paraVariant(header, ppId, { lineSpacing: { type: 'PERCENT', value: want } }, modern));
            mine.push(...paragraphEdits(sec, p, { paraPrIDRef: paras.get(k) }));
          }
        }
      }
      if (condense != null) {
        const sc = style?.charPrId != null ? String(style.charPrId) : null;
        const fc = Section.visibleChars(p, 'final');
        const numberIds = new Map(automaticNumberRuns(p).map((x) => [x.run, charOf(x.charPrId, sc)]));
        if (fc.length || numberIds.size) mine.push(...characterShapeEdits(sec, p, fc.map(c => charOf(c.run?.charPr ?? '0', sc)), null, numberIds));
      }
      if (!mine.length) continue;
      changed++;
      for (const ls of Section.linesegs(p)) mine.push({ start: ls.start, end: ls.end, text: '' });   // 서식이 바뀌면 저장된 줄 정보는 맞지 않는다(formatParagraphs 와 같다)
      edits.push(...mine);
    }
    if (edits.length) next.push([sec, applyDisjoint(sec.xml, edits)]);
  }
  for (const [sec, xml] of next) if (xml !== sec.xml) sec.load(xml);
  doc.header.xml = header.xml;
  return { changed, total: seen.size, clamped, skipped, empty };
}

/**
 * [hwpx-cowork] 2026-12-10 조이기로만 다른 모양인가(서식 점검 server/format-check.js 가 스타일과 다르게 덧준 서식으로 세지 않게 — 조이기는 사용자가 허용한 범위의 쪽 맞추기다).
 * kind 'paraPr': 비율 줄 간격 값만 다르고 그 값이 스타일 값의 하한(80%, 5%p 단위)~스타일 값 사이. kind 'charPr': 장평·자간만 다르고 언어마다 스타일 값의 −10% 안
 */
export function tightenedOnly(header, kind, curId, styleId) {
  if (curId == null || styleId == null || String(curId) === String(styleId)) return false;
  const a = header.block(kind, curId); const b = header.block(kind, styleId); if (!a || !b) return false;
  return tightenedPair(kind, a, b);
}
const bareShape = (kind, x) => x.replace(new RegExp(`^(<hh:${kind}\\b[^>]*?\\bid=)["']\\d+["']`), '$1""');
function tightenedPair(kind, a, b) {
  const bare = (x) => bareShape(kind, x);
  if (kind === 'paraPr') {
    const vals = (x) => [...x.matchAll(/<hh:lineSpacing\b[^>]*\btype="PERCENT"[^>]*\bvalue="(\d+)"/g)].map((m) => Number(m[1]));
    const strip = (x) => bare(x).replace(/(<hh:lineSpacing\b[^>]*\btype="PERCENT"[^>]*\bvalue=)"\d+"/g, '$1""');
    const va = vals(a); const vb = vals(b);
    if (!va.length || va.length !== vb.length || strip(a) !== strip(b)) return false;
    return va.every((v, i) => v <= vb[i] && v >= tightenLineMin(vb[i]));
  }
  if (kind !== 'charPr') return false;
  const strip = (x) => bare(x).replace(/<hh:(?:ratio|spacing)\b[^>]*\/>/g, '');
  if (strip(a) !== strip(b)) return false;
  const ra = langValues(a, 'ratio', 100), sa = langValues(a, 'spacing', 0), rb = langValues(b, 'ratio', 100), sb = langValues(b, 'spacing', 0);
  return LANGS.every((l) => ra[l] <= rb[l] && ra[l] >= Math.round(rb[l] * TIGHTEN_LIMITS.condenseMin / 100)
    && sa[l] <= sb[l] && sa[l] >= sb[l] - Math.round(rb[l] * (100 - TIGHTEN_LIMITS.condenseMin) / 100));
}

// [hwpx-cowork] 2026-12-14 강조 = 문단 일부에 주는 글자 모양(사용자 지시 — 굵게·밑줄처럼 문단 안 일부를 돋보이게 하는 모양은 스타일이 아니라 조각의 글자 모양이고
// 어긋남이 아니다): 굵게·기울임·밑줄·취소선·외곽선·그림자·양각·음각·글자색·음영·글자 테두리. 바탕 값 = 그 밖(글꼴·크기·장평·자간·크기 비율·위치·첨자 등)
const EMPHASIS_ATTRS = /\s(?:textColor|shadeColor|borderFillIDRef)="[^"]*"/g;
/** [hwpx-cowork] 2026-12-14 강조 이름(글자 모양의 머리 값·자식) — engine/agency/style-from.js applyRoleStyles 가 문단 전체 강조를 남길 때 charDeltaVariant 의 only 로 */
export const EMPHASIS_NAMES = new Set(['textColor', 'shadeColor', 'borderFillIDRef', 'italic', 'bold', 'underline', 'strikeout', 'outline', 'shadow', 'emboss', 'engrave']);
const EMPHASIS_TAGS = /<hh:(?:italic|bold|underline|strikeout|outline|shadow|emboss|engrave)\b[^>]*\/>/g;
const baseChar = (x) => { const t = /^<hh:charPr\b[^>]*>/.exec(x)?.[0] ?? ''; return t.replace(EMPHASIS_ATTRS, '') + x.slice(t.length).replace(EMPHASIS_TAGS, ''); };
/**
 * [hwpx-cowork] 2026-12-14 스타일과 같은 꼴인가(서식 점검 style_override — server/format-check.js): 번호가 달라도 값이 같으면 같은 꼴(예전: 번호로만 견줘
 * 글자 테두리 번호(borderFillIDRef)만 다른 글자 모양을 어긋남으로 셌다 — 국토교통부 공고문 실행 r3 의 18건 가운데 다수).
 * 글자 모양은 바탕 값만 견준다(강조는 어긋남이 아니다). 쪽 맞추기 조이기 범위 안의 차이도 같은 꼴(tightenedOnly 와 같은 범위)
 */
// 글꼴 참조 번호 → 글꼴 이름(번호가 달라도 같은 이름이면 같은 글꼴 — 30쪽 공고문은 휴먼명조가 한글 목록의 14·15 두 자리에 있다)
const namedFontRef = (header, xml) => xml.replace(/<hh:fontRef\b[^>]*\/>/, (tag) => tag.replace(/\b(hangul|latin|hanja|japanese|other|symbol|user)="([^"]*)"/g,
  (m, lang, id) => { const font = fontIndex(header).byLang.get(lang.toUpperCase())?.get(id); const face = font ? attrXml(font, 'face') : null; return face == null ? m : `${lang}="@${escapeAttr(face)}"`; }));
// [hwpx-cowork] 2026-12-25(6) flow:false = 문단 모양의 흐름 설정(다음 문단과 함께·문단 보호·외톨이 줄·문단 앞 쪽 나눔 — hh:breakSetting 의 네 값)은 견주지 않는다.
// 보이는 꼴이 아니라 쪽이 넘어갈 때의 동작이다: 서식대로 켜진 '다음 문단과 함께'(표의 단위 줄 engine/captions-notes.js · 표준서식 틀의 장·절 제목 문단)를
// 서식 점검이 '스타일과 다른 문단 모양을 덧줬다'로 세던 것(4·5차 운영 실험 20건 중 10건 — 모델 입력에는 그 값이 없다)
const FLOW_ATTRS = /\b(keepWithNext|keepLines|widowOrphan|pageBreakBefore)="[^"]*"/g;
const withoutFlow = (x) => x.replace(/<hh:breakSetting\b[^>]*>/g, (tag) => tag.replace(FLOW_ATTRS, '$1=""'));
export function sameShapeValues(header, kind, curId, styleId, { flow = true } = {}) {
  if (curId == null || styleId == null) return false;
  if (String(curId) === String(styleId)) return true;
  const a = header.block(kind, curId); const b = header.block(kind, styleId); if (!a || !b) return false;
  const bare = (x) => (kind === 'paraPr' && !flow ? withoutFlow(bareShape(kind, x)) : bareShape(kind, x));
  const A = bare(a); const B = bare(b);
  if (kind !== 'charPr') return A === B || tightenedPair(kind, A, B);
  const ca = namedFontRef(header, baseChar(A)); const cb = namedFontRef(header, baseChar(B));
  return ca === cb || tightenedPair(kind, ca, cb);
}

/** 메모의 추가/수정은 허용하되 글·서식이 달라진 뒤에는 되돌리지 않는다. */
export function undoFormatting(doc, undo) {
  if (!dict(undo) || !dict(undo.before) || undo.ref !== undo.before.ref) fail('FORMAT_SPEC', '서식 복원 정보가 올바르지 않습니다');
  const current = inspectFormatting(doc, undo.ref); const before = undo.before;
  if (current.fingerprint !== undo.afterFingerprint || current.text !== before.text) fail('FORMAT_CONFLICT', '서식 적용 뒤 문단의 글 또는 서식이 바뀌어 되돌리지 않았습니다');
  const { sec, p } = doc.resolve(undo.ref); const desired = Array(current.length);
  for (const run of before.runs) { shape(doc.header, 'charPr', run.charPrId); for (let i = run.start; i < run.end; i++) desired[i] = run.charPrId; }
  if (Array.from(desired).some(v => v === undefined) || before.length !== current.length) fail('FORMAT_SPEC', '서식 복원 범위가 올바르지 않습니다');
  shape(doc.header, 'paraPr', before.paraPrId);
  // [hwpx-cowork] 2026-12-10 자동 번호의 예전 모양(before.numbers — 그 기록이 있는 되돌리기만, 번호 차례로 짝짓는다)
  const nowNumbers = automaticNumberRuns(p);
  const numberIds = Array.isArray(before.numbers) && before.numbers.length === nowNumbers.length
    ? new Map(nowNumbers.map((x, k) => { shape(doc.header, 'charPr', before.numbers[k].charPrId); return [x.run, before.numbers[k].charPrId]; })) : null;
  const edits = characterShapeEdits(sec, p, desired, before.emptyCharPrId, numberIds);
  edits.push(...paragraphEdits(sec, p, { paraPrIDRef: before.paraPrId, styleIDRef: before.styleId, ...breakPatch(before, current) }));
  commit(doc, sec, p, edits);
  return { changed: true, ref: undo.ref, after: inspectFormatting(doc, undo.ref) };
}

export function validateTextFormatting(text, { format, runs } = {}) {
  if (format !== undefined) {
    validateFormatSpec(format);
    if (['start', 'end', 'expectedFingerprint'].some(k => Object.hasOwn(format, k))) fail('FORMAT_SPEC', `삽입 서식의 범위는 넣을 글 전체입니다 — format 에서 ${['start', 'end', 'expectedFingerprint'].filter(k => Object.hasOwn(format, k)).join(', ')} 를 빼세요(글 일부만 다르게 하려면 runs)`);
  }
  if (runs !== undefined) {
    // [hwpx-cowork] 2026-12-11 오류 자리 — 몇째 run 인지·두 글이 어디서 갈라지는지
    if (!Array.isArray(runs) || runs.length > 1000 || runs.some(r => !dict(r) || typeof r.text !== 'string')) {
      const k = Array.isArray(runs) ? runs.findIndex(r => !dict(r) || typeof r.text !== 'string') : -1;
      fail('FORMAT_SPEC', `서식 run 목록이 올바르지 않습니다 — ${!Array.isArray(runs) ? 'runs 는 [{text, char?}] 배열입니다' : k >= 0 ? `runs[${k}] 에 글(text)이 없습니다(받은 값 ${got(runs[k])})` : `run 은 1000개까지입니다(받은 ${runs.length}개)`}`);
    }
    const joined = runs.map(r => r.text).join('');
    if (joined !== text) fail('FORMAT_SPEC', `서식 run의 글을 합친 결과가 넣을 글과 다릅니다 — ${textDiffAt(joined, text)}`);
    if (runs.map(r => normalizedInsertedText(r.text)).join('') !== normalizedInsertedText(text)) fail('FORMAT_SPEC', `서식 run 경계가 줄바꿈 문자 안에 있습니다${(k => k >= 0 ? ` — runs[${k}] 끝의 \\r 과 runs[${k + 1}] 앞의 \\n 을 한 run 에 두세요` : '')(runs.findIndex((r, k) => r.text.endsWith('\r') && runs[k + 1]?.text.startsWith('\n')))}`);
    runs.forEach((run, k) => {
      try {
        keys(run, ['text', 'charPrId', 'char'], '서식 run', ['text', 'char']);
        if (run.charPrId !== undefined || Object.keys(run.char || {}).length) validateFormatSpec({ ...(run.charPrId !== undefined ? { charPrId: run.charPrId } : {}), ...(run.char !== undefined ? { char: run.char } : {}) });
        else if (run.char !== undefined) keys(run.char, CHAR_KEYS, '글자모양');
      } catch (e) { throw withWhere(e, `runs[${k}] ${quote(run.text, 20)}`); }
    });
  }
}

// doc.inlineXml과 같은 XML 문자 정리. CRLF/금지 문자를 좌표 계산에 세지 않는다.
export function normalizedInsertedText(text) { return decodeEntities(escapeText(String(text).replace(/\r\n/g, '\n'))); }

export function formattingTransaction(doc, operation, { assets = false } = {}) {
  const header = doc.header.xml; const sections = doc.sections.map(s => s.xml);
  const archive = assets ? { files: new Map(doc.container.files), order: [...doc.container.order], revision: doc.container.revision } : null;
  try { return operation(); }
  catch (e) {
    doc.header.xml = header;
    doc.sections.forEach((s, i) => { if (s.xml !== sections[i]) s.load(sections[i]); });
    if (archive && doc.container.revision !== archive.revision) {
      doc.container.files = archive.files;
      doc.container.order = archive.order;
      doc.container.revision++;
    }
    throw e;
  }
}

/** 보이는 글자 [start, end) 의 글자 모양 id 를 하나로(글·부호는 그대로) — 기관 서식 채우기(engine/agency/snippet.js settleRewrite) */
export function setCharShapes(doc, ref, start, end, charPrId) {
  const { sec, p } = doc.resolve(ref); const fc = Section.visibleChars(p, 'final');
  commit(doc, sec, p, characterShapeEdits(sec, p, fc.map((c, i) => (i >= start && i < end ? charPrId : c.run?.charPr ?? '0'))));
}
export function applyInsertedFormatting(doc, ref, start, text, options, shapeIds) {
  const { format, runs } = options; const { sec, p } = doc.resolve(ref); const fc = Section.visibleChars(p, 'final');
  const desired = fc.map(c => c.run?.charPr ?? '0'); const length = Array.from(normalizedInsertedText(text)).length;
  for (let i = 0; i < length; i++) if (shapeIds?.[i] !== undefined) desired[start + i] = shapeIds[i];
  commit(doc, sec, p, characterShapeEdits(sec, p, desired));
  if (format !== undefined) formatRange(doc, ref, { ...format, start, end: start + length });
  if (runs !== undefined) {
    let at = start;
    for (const run of runs) {
      const size = Array.from(normalizedInsertedText(run.text)).length;
      if (size && (run.charPrId !== undefined || Object.keys(run.char || {}).length)) formatRange(doc, ref, { start: at, end: at + size, ...(run.charPrId !== undefined ? { charPrId: run.charPrId } : {}), ...(run.char !== undefined ? { char: run.char } : {}) });
      at += size;
    }
  }
}

const REFERENCES = { charPrIDRef: ['charProperties', 'charPr'], paraPrIDRef: ['paraProperties', 'paraPr'], borderFillIDRef: ['borderFills', 'borderFill'], tabPrIDRef: ['tabProperties', 'tabPr'], styleIDRef: ['styles', 'style'], nextStyleIDRef: ['styles', 'style'] };
const LISTS = { charPr: 'charProperties', paraPr: 'paraProperties', borderFill: 'borderFills', tabPr: 'tabProperties', style: 'styles', numbering: 'numberings', bullet: 'bullets' };
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
function fontXml(header, lang, fontId) {
  return fontIndex(header).byLang.get(lang.toUpperCase())?.get(String(fontId));
}
function headingRef(tokenAttrs) {
  const type = tokenAttrs.get('type');
  return type === 'BULLET' ? 'bullet' : ['NUMBER', 'OUTLINE'].includes(type) ? 'numbering' : null;
}
function binaryFingerprint(doc, resourceId) {
  const manifest = doc.container?.getText('Contents/content.hpf') || '';
  const item = scanShared(manifest).find(t => t.name === 'opf:item' && attr(manifest, t, 'id') === resourceId);   // 읽기만(2026-12-11)
  const href = item && attr(manifest, item, 'href');
  const bytes = href && (doc.container.getBytes(href.replace(/^\.\//, '')) || doc.container.getBytes(href.replace(/^\.\.\//, '')) || doc.container.getBytes(`Contents/${href}`));
  return bytes ? createHash('sha256').update(bytes).digest('hex') : `missing-binary:${resourceId}`;
}
// [hwpx-cowork] 글자모양의 독립 속성은 순서가 달라도 같은 뜻이다.
// 한/글이 끝에 둔 <hh:bold/>를 rhwp가 underline 앞에 쓰는 것만으로
// 수천 문단이 변경됐다고 판단하지 않는다. 알려진 단일 속성만 정렬하며
// 알 수 없는 요소·중복 속성·중첩 내용의 순서는 보존한다.
const CHAR_PROPERTY_ORDER = ['fontRef', 'ratio', 'spacing', 'relSz', 'offset', 'italic', 'bold', 'underline', 'strikeout', 'outline', 'shadow', 'emboss', 'engrave', 'supscript', 'subscript'].map(name => `hh:${name}`);
const CHAR_PROPERTY_CHILDREN = new Set(CHAR_PROPERTY_ORDER);
function canonicalCharPropertyOrder(xml) {
  const tokens = scan(xml); const root = tokens.find(t => t.type === 'open');
  if (root?.name !== 'hh:charPr') return xml;
  const children = []; const seen = new Set(); let depth = 0; let start; let close;
  for (const token of tokens) {
    if (token.type === 'text' && depth === 1 && xml.slice(token.start, token.end).trim()) return xml;
    if (token.type === 'open' || token.type === 'selfclose') {
      if (depth === 1) {
        if (!CHAR_PROPERTY_CHILDREN.has(token.name) || seen.has(token.name)) return xml;
        seen.add(token.name); start = token.start;
        if (token.type === 'selfclose') children.push({ name: token.name, xml: xml.slice(start, token.end) });
      }
      if (token.type === 'open') depth++;
    } else if (token.type === 'close') {
      depth--;
      if (depth === 1) children.push({ name: token.name, xml: xml.slice(start, token.end) });
      if (depth === 0) close = token.start;
    }
  }
  if (close === undefined || depth !== 0) return xml;
  return xml.slice(0, root.end) + children.sort((a, b) => CHAR_PROPERTY_ORDER.indexOf(a.name) - CHAR_PROPERTY_ORDER.indexOf(b.name)).map(c => c.xml).join('') + xml.slice(close);
}
function canonicalXml(xml, resolve, font, binary = value => value) {
  xml = canonicalCharPropertyOrder(xml);
  const out = []; let first = true;
  for (const token of scan(xml)) {
    if (token.type === 'other' || (token.type === 'text' && !xml.slice(token.start, token.end).trim())) continue;
    if (token.type === 'text') { out.push(['text', xml.slice(token.start, token.end)]); continue; }
    const values = attrs(xml, token);
    if (first) { values.delete('id'); first = false; }
    // [hwpx-cowork] 2026-11-12 그리지 않는 취소선 모양(3D 등)은 NONE 과 같은 뜻. 아니면 한/글 2018 문서(strikeout shape="3D")를 편집기에서
    // 손대지 않고 저장해도 그 글자모양을 쓰는 모든 문단(691개)이 서식 변경으로 잡히고, 같은 정의를 새 번호로 또 들였다.
    if (token.name === 'hh:strikeout' && values.has('shape') && !STRIKE_SHAPES.includes(values.get('shape'))) values.set('shape', 'NONE');
    for (const [key, value] of values) {
      // [hwpx-cowork 2026-12-03] 한/글 2018 문단 번호의 글자 모양 UINT32_MAX 는 '따로 모양 없음' 표지다(들여오기도 그대로 둔다 — formatImporter).
      // 없는 참조(missing)로 셈하면 그 번호를 쓰는 문단 모양·스타일 정의가 늘 '불안정'이라, 정의 하나를 들일 때마다 머리 전체를 다시 셈했다
      // (스타일 63개 예시를 빈 문서에 들이는 데 7초 — 그동안 서버 이벤트 루프가 멈춰 MCP 응답·다른 요청이 끊겼다).
      if (token.name === 'hh:paraHead' && key === 'charPrIDRef' && value === INHERIT_CHAR) continue;
      if (key === 'binaryItemIDRef') values.set(key, binary(value));
      else if (REFERENCES[key]) values.set(key, resolve(REFERENCES[key][1], value));
      else if (token.name === 'hh:fontRef' && LANGS.includes(key)) values.set(key, font(key, value));
      else if (token.name === 'hh:heading' && key === 'idRef' && headingRef(values)) values.set(key, resolve(headingRef(values), value));
    }
    // <tag/>와 <tag></tag>는 같은 정의다.
    if (token.type === 'close') out.push(['end', token.name]);
    else { out.push(['start', token.name, [...values].sort(([a], [b]) => a.localeCompare(b))]); if (token.type === 'selfclose') out.push(['end', token.name]); }
  }
  return out;
}
function semanticFormats(doc) {
  const previous = doc._semanticFormats;
  // 정의의 번호가 같아도 header나 그림 자원이 바뀌면 의미가 달라진다.
  // 문서/컨테이너 객체도 구분하여 같은 revision 번호의 다른 사본을 재사용하지 않는다.
  // [hwpx-cowork] 2026-12-11 머리 글은 정의 글이 같으면 그대로(stillDefines — 변경 추적 항목만 더해진 머리, 뜻 꼴은 정의만 읽는다)
  if (previous?.header !== doc.header || previous?.container !== doc.container || previous?.revision !== doc.container?.revision || !stillDefines(previous, doc.header)) {
    doc._semanticFormats = { header: doc.header, container: doc.container, xml: doc.header.xml, revision: doc.container?.revision, cache: new Map(), hashes: new Map(), sections: new WeakMap() };
  }
  return doc._semanticFormats;
}
function semanticShape(doc, tag, shapeId, visiting = new Set()) {
  const cache = semanticFormats(doc).cache; const key = `${tag}/${shapeId}`;
  if (cache.has(key)) return cache.get(key);
  const xml = doc.header.block(tag, shapeId);
  if (!xml) return `missing:${tag}:${shapeId}`;
  if (visiting.has(key)) return ['cycle', tag, attrXml(xml, 'name'), attrXml(xml, 'engName')];
  const next = new Set(visiting); next.add(key);
  const value = canonicalXml(xml, (type, value) => semanticShape(doc, type, value, next), (lang, value) => {
    const font = fontXml(doc.header, lang, value);
    return font ? canonicalXml(font, (t, v) => semanticShape(doc, t, v, next), () => null, value => binaryFingerprint(doc, value)) : `missing-font:${lang}:${value}`;
  }, value => binaryFingerprint(doc, value));
  // 순환 스타일을 방문한 경로는 캐시하지 않아 시작점에 따라 값이 달라지지 않게 한다.
  if (!visiting.size) cache.set(key, value);
  return value;
}
function semanticShapeHash(doc, tag, shapeId) {
  const hashes = semanticFormats(doc).hashes; const key = `${tag}/${shapeId}`;
  // 한 정의를 수천 문단에서 써도 정규화 XML의 SHA-256은 한 번만 계산한다.
  if (!hashes.has(key)) hashes.set(key, hash(semanticShape(doc, tag, shapeId)));
  return hashes.get(key);
}
function semanticParagraphEntry(doc, ref) {
  // ref는 삽입/삭제 뒤 다른 문단을 가리킬 수 있으므로 항상 현재 모델에서 찾는다.
  const { sec, p } = doc.resolve(ref); const formats = semanticFormats(doc);
  let section = formats.sections.get(sec);
  if (!section || section.loadSeq !== sec.loadSeq || section.xml !== sec.xml) {
    section = { loadSeq: sec.loadSeq, xml: sec.xml, paragraphs: new WeakMap() }; formats.sections.set(sec, section);
  }
  let entry = section.paragraphs.get(p);
  if (entry) return entry;
  const chars = Section.visibleChars(p, 'final');
  const style = attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0'; const para = attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0';
  const ids = new Map(); const charKey = id => { if (!ids.has(id)) ids.set(id, semanticShapeHash(doc, 'charPr', id)); return ids.get(id); };
  // 나누기는 걸린 문단만 지문에 넣는다 — 나누기 없는 문단의 지문은 예전과 같다(열린 변경 요청의 기준 지문이 그대로 맞게)
  const on = paragraphBreaks(sec, p); const breaks = BREAKS.filter(([k]) => on[k]).map(([k]) => k).join(',');
  entry = { value: { text: chars.map(c => c.ch).join(''), paragraph: semanticShapeHash(doc, 'paraPr', para), style: semanticShapeHash(doc, 'style', style), chars: chars.map(c => charKey(c.run?.charPr ?? '0')), empty: chars.length ? null : charKey(Section.lastLiveRun(p)?.charPr ?? '0'), ...(breaks ? { breaks } : {}) } };
  section.paragraphs.set(p, entry); return entry;
}
function semanticParagraph(doc, ref) { return semanticParagraphEntry(doc, ref).value; }
export function formattingFingerprint(doc, ref) {
  // diff・서식 검사・저장 후 clean 판정이 같은 문단을 반복해서 읽는다.
  // 구역 재해석/정의 변경 전까지만 글과 서식을 포함한 기존 지문을 재사용한다.
  const entry = semanticParagraphEntry(doc, ref); return entry.fingerprint ??= fingerprintHash(entry.value);
}
/**
 * [hwpx-cowork] 2026-12-27 두 문단의 서식 지문이 같은가 — `formattingFingerprint(a, aRef) === formattingFingerprint(b, bRef)` 와 같은 답을 지문을 만들지
 * 않고 낸다. 지문 = 값(글 + 문단·스타일 정의 해시 + 글자마다 글자 모양 해시 64자)을 JSON 으로 적은 SHA-256 이라 JSON 이 같다 = 값의 칸이 모두 같다.
 * 본문 문단 하나의 JSON 은 17KB 쯤(4,096자를 넘어 기억도 안 된다)이고 실시간 저장은 한 글자를 고쳐도 두 문서의 모든 문단을 견주고 저장 뒤 한 번 더
 * 견준다 — 1,002쪽 문서(문단 9,497 + 칸 문단 9,000)에서 저장 한 번에 SHA-256 을 세 벌(약 1.3초) 계산했다. 지문은 다를 때·덩어리에 실을 때만 만든다.
 * 이미 만든 지문이 두 쪽에 다 있으면 그것을 견준다.
 */
export function sameFormatting(a, aRef, b, bRef) {
  const x = semanticParagraphEntry(a, aRef); const y = semanticParagraphEntry(b, bRef);
  if (x.fingerprint !== undefined && y.fingerprint !== undefined) return x.fingerprint === y.fingerprint;
  const v = x.value; const w = y.value;
  if (v.text !== w.text || v.paragraph !== w.paragraph || v.style !== w.style || v.empty !== w.empty || v.breaks !== w.breaks) return false;
  const p = v.chars; const q = w.chars;
  if (p.length !== q.length) return false;
  for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
  return true;
}
// [hwpx-cowork] 같은 지문 값(JSON)의 SHA-256 은 한 번만(문서·사본을 넘어 — 칸 문단 수만 개가 같은 서식 꼴이다, 2026-11-27). 값 = hash(value) 그대로
const FINGERPRINT_MEMO = new Map(); let fingerprintChars = 0;
function fingerprintHash(value) {
  const s = JSON.stringify(value);
  let h = FINGERPRINT_MEMO.get(s);
  if (h === undefined) {
    h = createHash('sha256').update(s).digest('hex');
    if (s.length > 4096) return h; // 긴 문단은 기억하지 않는다(되풀이가 드물고 메모리만 든다)
    if (FINGERPRINT_MEMO.size >= 100000 || fingerprintChars >= 16 * 1024 * 1024) { FINGERPRINT_MEMO.clear(); fingerprintChars = 0; }
    FINGERPRINT_MEMO.set(s, h); fingerprintChars += s.length;
  }
  return h;
}
/** 글 교체 자체가 예측하는 혼합모양과 수정본을 비교한다(단순 글 수정은 false). */
export function formattingChanged(base, baseRef, head, headRef) {
  const a = semanticParagraph(base, baseRef); const b = semanticParagraph(head, headRef);
  if (a.paragraph !== b.paragraph || a.style !== b.style || (a.breaks ?? '') !== (b.breaks ?? '')) return true;
  if (!a.text && !b.text) return a.empty !== b.empty;
  const old = Array.from(a.text, (ch, i) => ({ ch, run: { charPr: a.chars[i] } }));
  const projected = replacementShapes(old, b.text, a.empty ?? a.chars[0]);
  return projected.length !== b.chars.length || projected.some((x, i) => x !== b.chars[i]);
}

// [hwpx-cowork] 2026-12-11 글꼴 묶음 찾기는 글꼴 목록(hh:fontfaces) 끝까지만 훑는다 — elements(머리 전체).find 와 같은 결과(그 앞 토큰은 같고, 처음 맞는
// 묶음이 그 안에서 닫히면 같은 범위). 그 안에서 못 찾거나 닫히지 않으면 예전처럼 전체. 서식 들이기가 글꼴을 더할 때마다 머리 전체(수백 KB)를 훑던 것
function fontfaceGroup(xml, lang) {
  const match = t => attrXml(t.xml, 'lang') === lang;
  const closeTag = '</hh:fontfaces>'; const cut = xml.indexOf(closeTag);
  if (cut >= 0) {
    const head = xml.slice(0, cut + closeTag.length); const ts = scan(head); const last = ts.at(-1);
    if (last?.type === 'close' && last.name === 'hh:fontfaces' && last.end === head.length) {
      const found = elements(head, 'hh:fontface', ts).find(match);
      if (found && (found.type === 'selfclose' || found.blockEnd > found.end)) return found;
    }
  }
  return elements(xml, 'hh:fontface').find(match);
}

// [hwpx-cowork] 2026-12-11 원본 글꼴의 뜻 꼴(norm) 기억 — 원본 머리 글·자원이 같으면 같은 값(원본 사본은 서식 들이기 계획을 넘어 함께 쓴다, 글꼴 참조마다 다시 셌다)
const sourceFontNorms = new WeakMap();
function importFont(source, target, lang, sourceId, candidates, beforeChange = null) {
  const header = target.header;
  const xml = fontXml(source.header, lang, sourceId); if (!xml) fail('NO_FORMAT', `글꼴 ${lang}/${sourceId}를 찾을 수 없습니다`);
  const norm = (x, owner) => JSON.stringify(canonicalXml(x, (t, v) => `${t}:${v}`, () => null, value => binaryFingerprint(owner, value)));
  let names = candidates.get(lang);
  if (!names) {
    // [hwpx-cowork] 2026-12-11 받는 글꼴 목록은 모든 언어를 한 번에 센다 — 한 언어의 글꼴을 더해도 다른 언어 목록은 그대로이고, 언어 목록은 그 언어 글꼴을 더하기 전에 세므로
    // 언어마다 따로 셀 때와 같은 표. 따로 세면 앞 언어의 글꼴을 더한 뒤(머리 글이 바뀐 뒤) 다음 언어에서 머리 전체를 다시 훑었다(바탕 머리 색인에도 넣지 못함)
    const byLang = fontIndex(header).byLang;
    for (const l of LANGS.includes(lang) ? LANGS : [lang]) {
      if (candidates.has(l)) continue;
      const m = new Map();
      for (const [id, font] of byLang.get(l.toUpperCase()) || []) { const key = norm(font, target); if (!m.has(key)) m.set(key, id); }
      candidates.set(l, m);
    }
    names = candidates.get(lang);
  }
  let memo = sourceFontNorms.get(source.header);
  if (!memo || memo.xml !== source.header.xml || memo.container !== source.container || memo.revision !== source.container?.revision) {
    memo = { xml: source.header.xml, container: source.container, revision: source.container?.revision, map: new Map() };
    if (source.header && typeof source.header === 'object') sourceFontNorms.set(source.header, memo);
  }
  const mk = `${lang}|${sourceId}`;
  let wanted = memo.map.get(mk); if (wanted === undefined) { wanted = norm(xml, source); memo.map.set(mk, wanted); }
  const same = names.get(wanted);
  if (same !== undefined) return same;
  const group = fontfaceGroup(header.xml, lang.toUpperCase());
  if (!group) fail('FORMAT_UNSUPPORTED', `대상 글꼴 목록 ${lang}가 없습니다`);
  const list = elements(group.xml, 'hh:font');
  // [hwpx-cowork] rhwp writes nonembedded substFont with an empty binaryItemIDRef.
  // Inspect every font/substitute node's values: attribute presence alone rejected
  // normal HFT fallback definitions on live-save after a successful paste.
  const embedded = scan(xml).some(t => (t.type === 'open' || t.type === 'selfclose')
    && (['1', 'true'].includes(attr(xml, t, 'isEmbedded')) || !!attr(xml, t, 'binaryItemIDRef')?.trim()));
  if (embedded) fail('FORMAT_UNSUPPORTED', '포함 글꼴은 대상 문서에 같은 자원이 있어야 복사할 수 있습니다');
  const next = String(list.reduce((n, t) => Math.max(n, Number(attrXml(t.xml, 'id')) + 1), 0));
  const item = rootAttrs(xml, { id: next }); let updated = rootAttrs(group.xml, { fontCnt: list.length + 1 });
  updated = group.type === 'selfclose' ? updated.replace(/\/>$/, `>${item}</hh:fontface>`) : updated.replace('</hh:fontface>', `${item}</hh:fontface>`);
  // [hwpx-cowork] 2026-12-11 머리를 고치기 직전 알림(서식 들이기 계획의 바탕 머리 색인 남기기) · 같은 글로 바꾸되 Header 의 같은 내용 색인은 그대로(replaceFontface)
  beforeChange?.();
  if (typeof header.replaceFontface === 'function') header.replaceFontface(group.start, group.blockEnd, updated);
  else header.xml = header.xml.slice(0, group.start) + updated + header.xml.slice(group.blockEnd);
  names.set(wanted, next);
  return next;
}

/** 참조 문서의 서식 정의를 복사하고 ID 참조를 재매핑한다(쪽·단 나누기도 옮긴다). 본문/메모/개체는 복사하지 않는다. */
export function copyFormattingFrom(doc, source, sourceRef, targetRef) {
  const sourceInfo = inspectFormatting(source, sourceRef); const before = inspectFormatting(doc, targetRef);
  const { header, imported, remember } = formatImporter(doc, source);
  const { sec, p, edits } = formattingCopyEdits(doc, source, sourceRef, targetRef, sourceInfo, before, imported);
  commit(doc, sec, p, edits, header);
  remember();
  const after = inspectFormatting(doc, targetRef); const changed = before.fingerprint !== after.fingerprint;
  return { changed, ref: targetRef, before, after, undo: changed ? { ref: targetRef, before, afterFingerprint: after.fingerprint } : null };
}

/**
 * Keep copied style definitions, including names not referenced by body paragraphs.
 * [hwpx-cowork] 2026-11-04 받는 문서에 이름이 같은 스타일이 이미 있으면 옮기지 않는다(새 이름 스타일만 — 한/글 붙여넣기도 같은 이름이면
 * 받는 문서 스타일을 쓴다, docs/CLIPBOARD_AND_FORMAT_COPY.md). 편집기(rhwp) 내보내기는 손대지 않은 정의도 다르게 적는다 — 한/글 기본
 * 개요 8~10 문단 모양의 `hp:switch`(2016/paragraph 개요 수준) 를 기본값 heading NONE 하나로. 뜻 비교만으로 옮기면 글만 친 실시간 밀어
 * 넣기·변경 요청 반영마다 같은 이름 스타일(개요 8~10)이 하나씩 더 생기고 서식 커밋이 되어, 다른 창은 글 맞추기(V4 §2.5) 대신 편집기를
 * 다시 열었다(test:ui:studio [8]·[13b], test:live '손대지 않은 작업본 → 커밋 없음'). 본문 문단이 쓰는 스타일의 정의 차이는 문단 서식
 * 복사(copyFormattingFrom)가 따로 맡는다.
 */
export async function copyStyleDefinitionsFrom(doc, source) {
  const before = doc.header.xml; const sourceBefore = source.header.xml;
  const { header, imported, remember } = formatImporter(doc, source);
  const names = new Set(elements(doc.header.xml, 'hh:style').map(t => attrXml(t.xml, 'name')).filter(Boolean));
  const added = [];
  let count = 0;
  for (const item of elements(source.header.xml, 'hh:style')) {
    const name = attrXml(item.xml, 'name');
    if (name && names.has(name)) continue;
    imported('style', attrXml(item.xml, 'id'));
    if (++count % 8 === 0) await new Promise(resolve => setImmediate(resolve));
  }
  if (doc.header.xml !== before || source.header.xml !== sourceBefore) fail('FORMAT_CONFLICT', '스타일 정의 복사 중 문서가 바뀌었습니다');
  doc.header.xml = header.xml;
  remember();
  // [hwpx-cowork] 2026-12-07 새로 붙은 스타일 이름(이름이 같은 정의가 이미 있어 그것으로 이은 것은 빼고) — placeStylesLike 가 받는다
  if (before !== header.xml) for (const t of elements(header.xml, 'hh:style')) { const n = attrXml(t.xml, 'name'); if (n && !names.has(n)) added.push(n); }
  return { changed: before !== header.xml, added };
}

/**
 * [hwpx-cowork] 2026-12-07 새로 붙인 스타일을 원본(편집기) 목록의 자리로 옮기고 스타일 번호를 자리대로 다시 매긴다.
 * 기관 서식을 지정하면 편집기가 역할 스타일을 바탕글 다음(2번째)부터 넣는다(WASM importStyles) — 서버의 실시간 저장은 새 스타일을
 * 끝에 덧붙여(copyStyleDefinitionsFrom) 다시 열면 순서가 끝으로 돌아갔다. 한/글은 스타일을 목록 자리(id = 0..n-1)로 찾으므로 자리를 옮기면
 * 그 뒤 스타일 번호가 모두 밀린다 — 머리(hh:style id·nextStyleIDRef)·구역·바탕쪽의 styleIDRef 를 함께 고친다.
 * 각 새 스타일은 원본 목록에서 그 앞에 있는 가장 가까운 '이 문서에도 있는' 스타일 바로 뒤로 간다(없으면 바탕글 뒤). 원본에서도 끝이면 그대로.
 * 번호가 자리(0..n-1)와 다른 문서는 손대지 않는다. → { changed, map: { 옛 번호: 새 번호 } } — 서버는 map 으로 저장된 제안의 스타일 번호를 옮긴다
 */
export function placeStylesLike(doc, source, addedNames) {
  const want = new Set((addedNames || []).map(String));
  if (!want.size) return { changed: false, map: {} };
  const list = elements(doc.header.xml, 'hh:style');
  if (!list.length || list.some((t, i) => attrXml(t.xml, 'id') !== String(i))) return { changed: false, map: {} };
  const items = list.map(t => ({ t, id: attrXml(t.xml, 'id'), name: attrXml(t.xml, 'name') }));
  const order = items.filter(s => !want.has(s.name));
  const sourceNames = elements(source.header.xml, 'hh:style').map(t => ({ id: Number(attrXml(t.xml, 'id')), name: attrXml(t.xml, 'name') }))
    .sort((a, b) => a.id - b.id).map(s => s.name);
  for (let i = 0; i < sourceNames.length; i++) {
    const name = sourceNames[i]; if (!want.has(name)) continue;
    const item = items.find(s => s.name === name && !order.includes(s)); if (!item) continue;
    let at = -1;
    for (let j = i - 1; j >= 0 && at < 0; j--) at = order.findIndex(s => s.name === sourceNames[j]);
    order.splice(at < 0 ? Math.min(1, order.length) : at + 1, 0, item);
  }
  for (const s of items) if (!order.includes(s)) order.push(s);   // 원본에 이름이 없는 것(겹친 이름 등)은 끝에
  return rewriteStyleOrder(doc, list, order);
}

/**
 * [hwpx-cowork] 2026-12-09 편집기에서 스타일 차례만 바꾼 것(리본 [기관 서식 스타일] — WASM reorderStyles: 역할 스타일을 바탕글 다음부터)을
 * 서버 작업본에도 옮긴다. 실시간 저장은 새 이름만 들여오고(copyStyleDefinitionsFrom) 그 자리만 맞춰(placeStylesLike) 있던 스타일의
 * 차례 바꾸기는 저장되지 않았다. 두 문서의 스타일 이름 묶음이 같고(겹친 이름·빈 이름 없음) 첫 스타일(바탕글)이 같을 때만, 원본(편집기)
 * 차례대로 다시 놓는다 — 이름이 다르면(지운 스타일 등) 손대지 않는다. → { changed, map } (placeStylesLike 와 같은 꼴)
 */
export function orderStylesLike(doc, source) {
  const none = { changed: false, map: {} };
  const list = elements(doc.header.xml, 'hh:style');
  if (list.length < 2 || list.some((t, i) => attrXml(t.xml, 'id') !== String(i))) return none;
  const items = list.map(t => ({ t, id: attrXml(t.xml, 'id'), name: attrXml(t.xml, 'name') }));
  const names = items.map(s => s.name);
  if (names.some(n => !n) || new Set(names).size !== names.length) return none;
  const sourceNames = elements(source.header.xml, 'hh:style').map(t => ({ id: Number(attrXml(t.xml, 'id')), name: attrXml(t.xml, 'name') }))
    .sort((a, b) => a.id - b.id).map(s => s.name);
  if (sourceNames.length !== names.length || new Set(sourceNames).size !== names.length || sourceNames.some(n => !names.includes(n))) return none;
  if (sourceNames.every((n, i) => n === names[i]) || sourceNames[0] !== names[0]) return none;
  return rewriteStyleOrder(doc, list, sourceNames.map(n => items.find(s => s.name === n)));
}

// 스타일 목록을 order 차례로 다시 쓰고 번호(hh:style id·nextStyleIDRef·구역·바탕쪽 styleIDRef)를 자리대로 다시 매긴다
// [hwpx-cowork] 2026-12-14 order 가 list 보다 짧으면 빠진 스타일을 지운다(dropUnusedStyles — 그 번호를 가리키는 곳이 없을 때만 부른다)·hh:styles itemCnt 를 맞춘다
function rewriteStyleOrder(doc, list, order) {
  const map = {}; let moved = false;
  order.forEach((s, i) => { map[s.id] = String(i); if (s.id !== String(i)) moved = true; });
  const removed = order.length !== list.length;
  if (!moved && !removed) return { changed: false, map: {} };
  const xml = doc.header.xml;
  const from = list[0].start; const to = list.at(-1).blockEnd;
  const gaps = list.slice(1).map((t, i) => xml.slice(list[i].blockEnd, t.start));
  if (gaps.some(g => g.trim())) return { changed: false, map: {} };   // 스타일 사이에 다른 것이 있으면 손대지 않는다
  const remap = text => text.replace(/\b(styleIDRef|nextStyleIDRef)="(\d+)"/g, (all, k, v) => (map[v] != null ? `${k}="${map[v]}"` : all));
  const body = order.map((s, i) => remap(rootAttrs(s.t.xml, { id: String(i) }))).map((x, i) => (i ? gaps[i - 1] ?? '' : '') + x).join('');
  let head = remap(xml.slice(0, from));
  if (removed) {
    const at = head.lastIndexOf('<hh:styles');
    if (at >= 0) head = head.slice(0, at) + head.slice(at).replace(/^(<hh:styles\b[^>]*?\bitemCnt=")\d+(")/, `$1${order.length}$2`);
  }
  doc.header.xml = head + body + remap(xml.slice(to));
  for (const sec of doc.sections) { const next = remap(sec.xml); if (next !== sec.xml) sec.load(next); }
  for (const name of [...(doc.container?.order || [])]) {
    if (!/^Contents\/masterpage[^/]*\.xml$/i.test(name)) continue;
    const text = doc.container.getText(name); const next = text && remap(text);
    if (next && next !== text) doc.container.setText(name, next);
  }
  return { changed: true, map };
}

/**
 * [hwpx-cowork] 2026-12-14 쓰지 않는 스타일을 지운다(기관 서식 학습 — 사용자 지시: 예시에서 쓰는 스타일만 저장하고, 사용자가 옮기라고 한 스타일은 예시에서 옮겨 둔다).
 * 남기는 것 = 구역·바탕쪽 문단이 가리키는 스타일 + keep(스타일 번호) + 첫 스타일(번호 0) + 남는 스타일의 다음 스타일(nextStyleIDRef 사슬).
 * 번호는 자리대로 다시 매긴다(rewriteStyleOrder). 번호가 0부터 차례가 아니거나 스타일 사이에 다른 것이 있으면 손대지 않는다. → { removed:[이름…], map }
 */
export function dropUnusedStyles(doc, keep = []) {
  const none = { removed: [], map: {} };
  const list = elements(doc.header.xml, 'hh:style');
  if (list.length < 2 || list.some((t, i) => attrXml(t.xml, 'id') !== String(i))) return none;
  const items = list.map(t => ({ t, id: attrXml(t.xml, 'id'), name: attrXml(t.xml, 'name'), next: attrXml(t.xml, 'nextStyleIDRef') }));
  const used = new Set(['0', ...keep.map(String)]);
  const texts = doc.sections.map(s => s.xml);
  for (const name of doc.container?.order || []) if (/^Contents\/masterpage[^/]*\.xml$/i.test(name)) texts.push(doc.container.getText(name) || '');
  for (const x of texts) for (const m of x.matchAll(/\bstyleIDRef="(\d+)"/g)) used.add(m[1]);
  const byId = new Map(items.map(s => [s.id, s]));
  for (let grew = true; grew;) {
    grew = false;
    for (const id of [...used]) { const nx = byId.get(id)?.next; if (nx != null && byId.has(nx) && !used.has(nx)) { used.add(nx); grew = true; } }
  }
  const order = items.filter(s => used.has(s.id));
  if (order.length === items.length) return none;
  const r = rewriteStyleOrder(doc, list, order);
  return r.changed ? { removed: items.filter(s => !used.has(s.id)).map(s => s.name), map: r.map } : none;
}

/** 실험 편집의 동기 트랜잭션용. 번호·글머리표·글꼴 참조도 기존 importer로 함께 옮긴다. */
// [hwpx-cowork] 2026-12-04 only = 들여올 스타일 이름(Set·배열 — 기관 서식 묶음의 역할 스타일). 주면 그 이름만(그 스타일이 가리키는 다음 스타일은 함께 — 서식 옮기기가 따라간다).
// 운영 실측: 예시 스타일 전부(교육부 71·아산 30)를 들여와 표 주석·단위가 예시 템플릿의 '&표주석'(KoPub 9pt)로 들어갔다. 주지 않으면 종전처럼 전부(표준서식 들여오기 등)
// [hwpx-cowork] 2026-12-04 replace = 같은 이름 스타일을 원본 값으로 바꾼다(그 스타일을 쓰는 문단 가운데 스타일 모양 그대로인 문단·글자도 — 따로 준 모양은 그대로).
// 주지 않으면 종전처럼 문서에 있는 이름은 그대로 두고, 값이 원본과 다른 것을 kept[].diff 로 알린다 — 고를 몫은 호출한 쪽(AI)에.
// 실측(artifacts/agency-skill-macro-20261203/private/round5/run-mcst): 들여오기 꼴을 두 번 틀린 AI 가 역할 스타일 9개를 스스로 정의한 뒤 올바르게 들여왔지만
// '0개(이미 모두 있음)'만 받아 추측한 값(줄 간격 180%·돋움)이 그대로 남았다.
export function copyStyleDefinitionsFromSync(doc, source, options = {}) {
  const copy = () => copyStyleDefinitions(doc, source, options);
  return options.importBinaries ? formattingTransaction(doc, copy, { assets: true }) : copy();
}

// [hwpx-cowork] 2026-12-09 rename = 원본 값이 이긴다 — 같은 이름에 값이 다르면 문서의 스타일을 「이름_이전」(있으면 「이름_이전(2)」…)으로 이름만 바꿔 남기고
// 원본 스타일을 원래 이름으로 새로 들인다(사용자 지시: 기존 스타일은 지우지 않고 이름을 바꾼 뒤 새 스타일을 들인다 — 문서 「학위논문 제목」 18pt + 기관 서식 20pt →
// 「학위논문 제목_이전」 18pt + 「학위논문 제목」 20pt). 그 스타일을 쓰던 문단은 같은 정의(이제 _이전)를 가리켜 모양이 바뀌지 않는다 — 새 서식으로 바꿀 문단은 호출한 쪽(AI)이 고른다.
// 문서의 첫 스타일(id 0 — 한/글의 기본 스타일 자리, 보통 바탕글)은 이름을 바꾸지 않고 kept 로 알린다(편집기의 기관 서식 지정도 바탕글은 들이지 않는다 — server/agency-macros.js roleStyleCarrier).
// replace(같은 자리 덮어쓰기)는 서버 안 나르개(빈 틀)만 쓴다.
const PREVIOUS_SUFFIX = '_이전';
function previousStyleName(name, taken) {
  let out = `${name}${PREVIOUS_SUFFIX}`;
  for (let i = 2; taken.has(out); i++) out = `${name}${PREVIOUS_SUFFIX}(${i})`;
  return out;
}

function copyStyleDefinitions(doc, source, { only = null, replace = false, rename = false, importBinaries = false }) {
  const before = doc.header.xml;
  const plan = formatImporter(doc, source);
  const { header, imported, remember, shapeSource } = plan;
  const targetStyles = new Map(elements(doc.header.xml, 'hh:style').map(t => [attrXml(t.xml, 'name'), attrXml(t.xml, 'id')]).filter(([n]) => n));
  const want = only ? new Set([...only].map(String)) : null;
  const added = []; const kept = []; const swaps = []; const renamed = [];
  const usage = rename ? styleUsage(doc) : null;
  plan.binary = importBinaries ? (id) => doc._importBinary(source, id) : null;
  try {
    for (const item of elements(source.header.xml, 'hh:style')) {
      const name = attrXml(item.xml, 'name');
      if (want && !want.has(name)) continue;
      const sourceId = attrXml(item.xml, 'id');
      if (!targetStyles.has(name)) { imported('style', sourceId); added.push(name); continue; }
      const targetId = targetStyles.get(name);
      const now = shape(header, 'style', targetId);
      const oldPara = attrXml(now, 'paraPrIDRef', '0'); const oldChar = attrXml(now, 'charPrIDRef', '0');
      const sourcePara = attrXml(item.xml, 'paraPrIDRef', '0'); const sourceChar = attrXml(item.xml, 'charPrIDRef', '0');
      const diff = styleValueDiff(doc, targetId, source, sourceId);
      if (importBinaries && !diff.length) {
        if (semanticShapeHash(doc, 'paraPr', oldPara) !== semanticShapeHash(shapeSource, 'paraPr', sourcePara)) diff.push('문단 상세 정의');
        if (semanticShapeHash(doc, 'charPr', oldChar) !== semanticShapeHash(shapeSource, 'charPr', sourceChar)) diff.push('글자 상세 정의');
      }
      if (!diff.length) continue;
      if (rename) {
        if (targetId === '0') { kept.push({ name, diff, first: true }); continue; }
        const taken = new Set(elements(header.xml, 'hh:style').map(t => attrXml(t.xml, 'name')).filter(Boolean));
        const as = previousStyleName(name, taken);
        const eng = attrXml(now, 'engName', '');
        header.xml = header.xml.replace(now, () => rootAttrs(now, { name: as, engName: eng ? `${eng}_prev` : '' }));
        targetStyles.set(as, targetId); targetStyles.delete(name);
        const id = imported('style', sourceId);
        renamed.push({ name, as, id: String(id), previousId: targetId, diff, paragraphs: (usage.get(targetId) || []).length });
        continue;
      }
      if (!replace) { kept.push({ name, diff }); continue; }
      const newPara = imported('paraPr', sourcePara); const newChar = imported('charPr', sourceChar);
      if (oldPara === newPara && oldChar === newChar) continue;
      header.xml = header.xml.replace(now, () => rootAttrs(now, { paraPrIDRef: newPara, charPrIDRef: newChar }));
      swaps.push({ name, id: targetId, oldPara, oldChar, newPara, newChar, diff });
    }
  } finally {
    plan.binary = null;
  }
  doc.header.xml = header.xml; remember();
  const replaced = swaps.length ? restyleUsers(doc, swaps) : [];
  return { changed: before !== doc.header.xml || replaced.some(r => r.paragraphs), added, kept, replaced, renamed };
}

const STYLE_DIFF_LABEL = { 'paragraph.lineSpacing.value': '줄 간격', 'char.font': '글꼴', 'char.sizePt': '크기', 'char.spacingPct': '자간', 'char.ratioPct': '장평',
  'char.bold': '굵게', 'char.italic': '기울임', 'char.color': '글자 색', 'paragraph.align': '정렬', 'paragraph.indentPt': '들여쓰기', 'paragraph.leftMarginPt': '왼쪽 여백',
  'paragraph.rightMarginPt': '오른쪽 여백', 'paragraph.spaceBeforePt': '문단 위', 'paragraph.spaceAfterPt': '문단 아래',
  'paragraph.heading.type': '글머리 종류', 'paragraph.heading.char': '글머리 문자', 'paragraph.heading.level': '문단 번호 수준',
  'paragraph.heading.format': '문단 번호 종류', 'paragraph.heading.start': '문단 시작 번호', 'paragraph.heading.pattern': '문단 번호 꼴',
  'paragraph.tabs.stops': '탭 위치', 'paragraph.tabs.autoLeft': '자동 왼쪽 탭', 'paragraph.tabs.autoRight': '자동 오른쪽 탭',
  'paragraph.border.fill': '문단 테두리 배경' };
function styleValueDiff(doc, id, source, sourceId) {
  const pick = (d, sid) => {
    const s = styleDefinitions(d).find(x => x.id === String(sid));
    if (!s) return null;
    const { char, paragraph } = styleDetail(d, s);
    return { char, paragraph };
  };
  const flat = (o, p = '', out = {}) => { if (o && typeof o === 'object' && !Array.isArray(o)) { for (const [k, v] of Object.entries(o)) if (!/^(id|.*Id|.*IDRef)$/.test(k)) flat(v, p ? `${p}.${k}` : k, out); } else if (o !== undefined) out[p] = JSON.stringify(o); return out; };
  const a = pick(doc, id); const b = pick(source, sourceId);
  if (!a || !b) return [];
  const fa = flat(a); const fb = flat(b);
  const keys = [...new Set([...Object.keys(fa), ...Object.keys(fb)])].filter(k => fa[k] !== fb[k]);
  // 언어별 글꼴(char.fonts.*)도 차이로 센다(바꿀지 정하는 데 — 영문 글꼴만 다른 스타일도 있다). 대표 글꼴이 이미 다르면 글에는 한 번만
  const fontShown = keys.includes('char.font');
  const show = value => {
    if (value === undefined) return '없음';
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? value : String(parsed);
  };
  return keys.filter(k => !(fontShown && /^char\.fonts\./.test(k)))
    .map(k => `${STYLE_DIFF_LABEL[k] || (/^char\.fonts\./.test(k) ? `글꼴(${k.slice('char.fonts.'.length)})` : k)} ${show(fa[k])}→${show(fb[k])}`);
}

/** 스타일 정의를 바꾼 뒤 그 스타일을 쓰는 문단을 따라 바꾼다 — 문단 모양이 옛 스타일 모양 그대로인 문단만, 글자는 옛 스타일 글자 모양 그대로인 글자만(따로 준 굵게 등은 그대로) */
function restyleUsers(doc, swaps) {
  const usage = styleUsage(doc); const out = [];
  const bySec = new Map();
  for (const sw of swaps) {
    let n = 0;
    for (const ref of usage.get(sw.id) || []) {
      const { sec, p } = doc.resolve(ref);
      const mine = [];
      const para = attr(sec.xml, sec.tokens[p.openTok], 'paraPrIDRef') ?? '0';
      if (para === sw.oldPara && sw.newPara !== sw.oldPara) mine.push(...paragraphEdits(sec, p, { paraPrIDRef: sw.newPara }));
      if (sw.newChar !== sw.oldChar) {
        const fc = Section.visibleChars(p, 'final');
        const map = (id) => (String(id ?? '0') === sw.oldChar ? sw.newChar : String(id ?? '0'));
        let emptyId = null;
        if (!fc.length) { const fr = Section.finalRuns(p); emptyId = map(fr.find(r => !p.anchors.some(a => a.run === r && a.kind === 'ctrl'))?.charPr ?? fr.at(-1)?.charPr ?? '0'); }
        if (fc.some(c => String(c.run?.charPr ?? '0') === sw.oldChar) || emptyId === sw.newChar) mine.push(...characterShapeEdits(sec, p, fc.map(c => map(c.run?.charPr)), emptyId));
      }
      if (!mine.length) continue;
      n++;
      for (const ls of Section.linesegs(p)) mine.push({ start: ls.start, end: ls.end, text: '' });   // 서식이 바뀌면 저장된 줄 정보는 맞지 않는다(formatParagraphs 와 같다)
      if (!bySec.has(sec)) bySec.set(sec, []);
      bySec.get(sec).push(...mine);
    }
    out.push({ name: sw.name, diff: sw.diff, paragraphs: n });
  }
  for (const [sec, edits] of bySec) { const xml = applyDisjoint(sec.xml, edits); if (xml !== sec.xml) sec.load(xml); }
  return out;
}

/** 임의 XML 없이 기존 스타일을 바탕으로 이름 있는 문단/글자 스타일을 정의한다. */
/**
 * [hwpx-cowork] 2026-12-21 스타일 정의의 문단 왼쪽 여백만 늘린다(그 스타일을 쓰는 문단의 모양은 그대로 — 문단은 제 문단 모양을 가리킨다).
 * 차례 학습: 손으로 친 차례가 수준을 앞 빈칸으로만 낸 것(과업내용서 '  1. 과업명')을 수준 스타일의 왼쪽 여백으로 옮긴다(engine/agency/toc-learn.js). → 바꿨으면 true
 */
export function addStyleLeftMargin(doc, name, addPt) {
  if (!(addPt > 0)) return false;
  const list = styleDefinitions(doc); const base = namedStyle(doc, name, list); if (!base || base.type !== 'PARA') return false;
  const header = new doc.header.constructor(doc.header.xml); const modern = modernUnits(doc);
  const now = paraProps(header, base.paraPrId, modern).leftMarginPt || 0;
  const paraId = paraVariant(header, base.paraPrId, { leftMarginPt: Math.round((now + addPt) * 10) / 10 }, modern, base.charPrId);
  const original = shape(header, 'style', base.id);
  header.xml = header.xml.replace(original, () => rootAttrs(original, { paraPrIDRef: paraId }));
  doc.header.xml = header.xml; return true;
}

export function defineStyle(doc, { name, baseStyle, type = 'PARA', format = {}, update = false, applyToBase = false, nativeParagraph = null, keep = null }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 160 || /[\x00-\x1f<>]/.test(name)) fail('FORMAT_SPEC', `스타일 이름을 확인하세요 — 받은 값 ${got(name)}(1~160자 글, 줄바꿈·< > 없이)`);
  const list = styleDefinitions(doc);
  if (!update && list.some(s => s.name.trim() === name.trim())) fail('STYLE_EXISTS', `이미 있는 스타일입니다: ${name}(값을 바꾸려면 update, 새 스타일이면 다른 이름)`);
  if (applyToBase && !baseStyle) fail('FORMAT_SPEC', `applyToBase에는 기준 문단 스타일(base)이 필요합니다 — 새 스타일 ${quote(name)}`);
  const base = update ? namedStyle(doc, name, list) : baseStyle == null ? list.find(s => s.id === '0') || list[0] : namedStyle(doc, baseStyle, list);
  if (!base) fail('NO_STYLE', `스타일 「${update ? name : baseStyle}」을 찾지 못했습니다${update ? '' : `(새 스타일 ${quote(name)}의 base)`}. read(view='styles')에서 실제 이름을 확인하세요 — 이 문서의 스타일: ${someOf(list.map(s => quote(s.name)))}`);
  if ((update || applyToBase) && (base.type !== 'PARA' || type !== 'PARA')) fail('FORMAT_SPEC', `스타일 전체 적용은 사용 문단을 식별할 수 있는 문단 스타일(PARA)에 씁니다 — ${quote(base.name)}은 ${base.type}, 받은 type ${type}`);
  if (!['PARA', 'CHAR'].includes(type)) fail('FORMAT_SPEC', `스타일 종류는 PARA/CHAR입니다 — 받은 값 ${got(type)}`);
  const spec = !update && !Object.keys(format).length ? {} : validateFormatSpec(format);
  if (spec.styleId != null || spec.charPrId != null || spec.paraPrId != null || spec.start != null || spec.end != null) fail('FORMAT_SPEC', `정의할 char/paragraph 값만 전달하세요 — 받지 않는 키 ${['styleId', 'charPrId', 'paraPrId', 'start', 'end'].filter(k => spec[k] != null).join(', ')}`);
  if (type === 'CHAR' && spec.paragraph) fail('FORMAT_SPEC', `글자 스타일에는 문단모양을 넣지 않습니다 — ${quote(name)}(type CHAR)의 paragraph 를 빼세요`);
  const header = new doc.header.constructor(doc.header.xml);
  const charId = charVariant(header, base.charPrId, spec.char);
  const paraId = nativeParagraph == null ? paraVariant(header, base.paraPrId, spec.paragraph, modernUnits(doc), charId) : String(nativeParagraph);
  if (nativeParagraph != null) shape(header, 'paraPr', paraId);
  let styleId = base.id;
  if (update) {
    const original = shape(header, 'style', base.id);
    header.xml = header.xml.replace(original, () => rootAttrs(original, { paraPrIDRef: paraId, charPrIDRef: charId }));
  } else if (applyToBase) {
    // 기준 스타일이 다음 문단에서도 이어지는 목록이면 새 스타일도 이어진다. 장 제목 → 본문처럼 정해진 후속 스타일은 유지한다.
    const original = shape(header, 'style', base.id);
    const copy = rootAttrs(original, { name: name.trim(), engName: '', paraPrIDRef: paraId, charPrIDRef: charId });
    styleId = header.addItem('styles', 'style', copy);
    if (attrXml(original, 'nextStyleIDRef') === base.id) {
      const added = shape(header, 'style', styleId);
      header.xml = header.xml.replace(added, () => rootAttrs(added, { nextStyleIDRef: styleId }));
    }
  } else {
    styleId = header.addItem('styles', 'style', `<hh:style id="0" type="${type}" name="${escapeAttr(name.trim())}" engName="" paraPrIDRef="${paraId}" charPrIDRef="${charId}" nextStyleIDRef="${base.id}" langID="1042" lockForm="0"/>`);
  }
  const out = { id: String(styleId), name: update ? base.name : name.trim(), type };
  if (!update && !applyToBase) { doc.header.xml = header.xml; return out; }
  const refs = styleUsage(doc).get(base.id) || [];
  if (applyToBase && !refs.length) fail('NO_PARAGRAPH', `「${base.name}」을 쓰는 문단이 없습니다. 정의만 만들려면 applyToBase를 빼세요`);
  return formattingTransaction(doc, () => {
    doc.header.xml = header.xml;
    const result = formatParagraphs(doc, refs, spec, { id: out.id, baseParaPrId: base.paraPrId, paraPrId: paraId, ...(keep?.size ? { keep, baseCharPrId: base.charPrId } : {}) });
    return { ...out, ...result };
  });
}

function formattingCopyEdits(doc, source, sourceRef, targetRef, sourceInfo, before, imported) {
  if (sourceInfo.text !== before.text) fail('FORMAT_CONFLICT', '원본과 대상의 글이 달라 서식을 정확한 범위에 복사할 수 없습니다');
  const paraPrId = imported('paraPr', sourceInfo.paraPrId); const styleId = imported('style', sourceInfo.styleId);
  const desired = sourceInfo.runs.flatMap(r => Array(r.end - r.start).fill(imported('charPr', r.charPrId)));
  const emptyId = sourceInfo.emptyCharPrId === null ? null : imported('charPr', sourceInfo.emptyCharPrId);
  const { sec, p } = doc.resolve(targetRef); const edits = characterShapeEdits(sec, p, desired, emptyId);
  edits.push(...paragraphEdits(sec, p, { paraPrIDRef: paraPrId, styleIDRef: styleId, ...breakPatch(sourceInfo, before) }));
  edits.push(...inlineTabEdits(source, sourceRef, sec, p));
  return { sec, p, edits };
}

/** 본문·표 셀 등 서로 다른 문단들의 서식을 구역마다 한 번만 재해석해 복사한다. 전체 검증 뒤에만 반영한다. */
export async function copyFormattingBatch(doc, source, pairs) {
  const snapshot = owner => ({ header: owner.header.xml, revision: owner.container.revision, sections: owner.sections.map(sec => ({ sec, xml: sec.xml })) });
  const unchanged = (owner, before) => owner.header.xml === before.header && owner.container.revision === before.revision && owner.sections.length === before.sections.length && before.sections.every(({ sec, xml }, i) => owner.sections[i] === sec && sec.xml === xml);
  const targetBefore = snapshot(doc); const sourceBefore = snapshot(source);
  const seen = new Set();
  for (const { sourceRef, targetRef } of pairs) {
      if (!/^s\d+\/p\d+(?:\/n\d+)*$/.test(sourceRef) || !/^s\d+\/p\d+(?:\/n\d+)*$/.test(targetRef)) fail('FORMAT_UNSUPPORTED', '일괄 서식 복사의 문단 주소가 올바르지 않습니다');
      const { p } = doc.resolve(targetRef);
      if (seen.has(p)) fail('FORMAT_UNSUPPORTED', '일괄 서식 복사는 서로 다른 문단에만 사용할 수 있습니다');
      seen.add(p);
  }
  const { header, imported, remember } = formatImporter(doc, source); const sections = new Map();
  for (const { sourceRef, targetRef } of pairs) {
    const sourceInfo = inspectFormatting(source, sourceRef); const before = inspectFormatting(doc, targetRef);
    const { sec, p, edits } = formattingCopyEdits(doc, source, sourceRef, targetRef, sourceInfo, before, imported);
    if (!edits.length) continue;
    for (const ls of Section.linesegs(p)) edits.push({ start: ls.start, end: ls.end, text: '' });
    if (!sections.has(sec)) sections.set(sec, []);
    sections.get(sec).push(...edits);
    // 사본 헤더와 편집 후보를 준비하는 동안에도 생존 신호를 처리한다. 쓰기는 검증 후에만 한다.
    await new Promise(resolve => setImmediate(resolve));
  }
  if (!unchanged(doc, targetBefore) || !unchanged(source, sourceBefore)) fail('FORMAT_CONFLICT', '일괄 서식 복사 중 문서가 바뀌었습니다');
    const prepared = [...sections].map(([sec, edits]) => ({ sec, xml: applyDisjoint(sec.xml, edits) }));
  for (const { sec, xml } of prepared) if (xml !== sec.xml) new Section(xml, sec.index);
  doc.header.xml = header.xml;
  for (const { sec, xml } of prepared) if (xml !== sec.xml) sec.load(xml);
  remember();
}

/**
 * source 문서의 XML 조각(다른 문서에서 옮겨 오는 그림 — 캡션 문단 등)이 참조하는 글자·문단 모양·스타일·테두리·탭 번호를 이 문서에서
 * 같은 정의의 번호로 바꾼 조각(없는 정의는 이 문서 머리에 더한다 — copyFormattingFrom 과 같은 규칙). 머리를 고쳤으면 doc.header 에 반영한다.
 */
export function importFormattingRefs(doc, source, xml, opts = {}) {
  const plan = formatImporter(doc, source);
  const { header, imported, remember } = plan;
  // [hwpx-cowork] 2026-12-03 opts.binary(source 그림 id → 이 문서 그림 id): 그림 채우기 테두리·배경(hc:imgBrush)을 든 서식도 그 그림을 이 문서로 옮겨 복사한다.
  // 문서 끼워 넣기(insert_document — 강원도 보도자료의 참고자료 제목 띠)만 넘긴다 — 다른 복사 길은 종전대로 거절(같은 자원이 있어야)
  plan.binary = typeof opts.binary === 'function' ? opts.binary : null;
  try {
    const edits = [];
    for (const t of scan(xml)) if (t.type === 'open' || t.type === 'selfclose') {
      const patch = {};
      for (const [key, value] of attrs(xml, t)) {
        if (REFERENCES[key]) patch[key] = imported(REFERENCES[key][1], value);
        else if (t.name === 'hp:secPr' && key === 'outlineShapeIDRef') {
          patch[key] = value !== '0' && source.header.block('numbering', value) ? imported('numbering', value) : '0';
        }
      }
      if (Object.keys(patch).length) edits.push({ start: t.start, end: t.end, text: setAttrs(xml.slice(t.start, t.end), patch) });
    }
    const out = apply(xml, edits);
    doc.header.xml = header.xml;
    remember();
    return out;
  } finally { plan.binary = null; }
}

/** 서식 정의 옮기기 도구: source 의 (종류, 번호) → 이 문서의 같은 정의 번호(없으면 머리 사본 header 에 더함). 다 쓰면 doc.header.xml = header.xml */
const completedImporters = new WeakMap();
const importDefinitionsXml = xml => xml.replace(/<hh:(trackChanges|trackChangeAuthors|trackchageConfig)\b[^>]*(?:\/>|>[\s\S]*?<\/hh:\1>)/g, '');

// [hwpx-cowork] 2026-12-11 서식 들이기의 내용 열쇠(사용자 지시 — 제안 만들기 1초 안, 같은 예시를 새 객체로 다시 세지 않는다).
// 30쪽 공고문 dry_run 한 번에 문서 끼워 넣기(insertDocumentAfter)가 76번, 번마다 70~250ms 였다 — 원본이 늘 새 객체(예시 조각·뼈대·본보기 표 사본)라
// 원본 객체 열쇠의 계획을 다시 만들고, 받는 문서의 모든 정의와 원본 정의의 뜻 꼴을 처음부터 다시 셈했다(그 시간의 98%).
// ① 원본은 내용 열쇠(단위 판 · 머리가 가리키는 그림 파일 지문 · 머리 글 — 뿌리 요소 hh:head 의 속성(secCnt 등)은 정의의 뜻에 닿지 않아 뺀다)로
//    얼린 사본 하나를 나누어 쓴다(뜻 꼴 기억이 그 사본에 붙는다 — 원본 객체가 뒤에 바뀌어도 사본은 그대로).
// ② 받는 문서의 정의 색인(지문 → 번호)·글꼴 색인·머리의 같은 내용 색인은 머리 글이 같은 다른 문서 객체가 베껴 쓴다(새 사본·미리 보기·반영 흉내 —
//    같은 머리): 쉬는 계획의 것(그 계획이 머리를 다시 고치면 고르지 않는다), 그리고 계획이 머리를 처음 고치기 직전의 바탕 머리 색인을 얼려 둔 것
//    (만들기 검사가 같은 바탕 문서의 새 사본마다 다시 세지 않게).
// ③ 같은 받는 문서 객체의 계획 다시 쓰기(owners)도 원본 객체가 아니라 그 내용 열쇠로 — 같은 예시에서 나온 조각·뼈대·표 사본이 한 계획을 쓴다.
// 결과는 예전과 같다(같은 열쇠 = 같은 정의 글·같은 그림 바이트 → 같은 뜻 꼴·같은 지문·같은 번호 — 시험 tests/master_cache.test.mjs).
// 머리·자원이 다르면 열쇠가 달라 새로 센다. 기억은 갯수·글자 수 한도 안(오래된 것부터 버림), 셈은 formatImportCacheStats().
// 끄기 HWPX_FORMAT_IMPORT_CACHE=0(예전처럼 원본 객체 열쇠만 — 결과 대조용)
const IMPORT_CACHE_OFF = typeof process !== 'undefined' && process.env?.HWPX_FORMAT_IMPORT_CACHE === '0';
// targets = 쉬는 계획(한 호출 안 잇단 넣기가 바로 다음에 쓴다), shells = 얼린 바탕 머리(같은 바탕의 새 사본 — 만들기 검사 여러 번)
const IMPORT_CACHE_MAX = Object.freeze({ sources: 8, targets: 12, shells: 12, chars: 64 << 20, owners: 8 });
const importCache = { sources: new Map(), targets: [], shells: [], chars: 0 };
const importStats = { plans: 0, reused: 0, sourceHits: 0, sourceMisses: 0, targetHits: 0, targetMisses: 0, frozen: 0, evicted: 0 };
const HEAD_ROOT = /^([^]*?<hh:head\b)[^>]*>/;
const BINARY_REFS = /\bbinaryItemIDRef\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** 머리 정의가 가리키는 그림 파일의 지문(뜻 꼴의 binaryFingerprint 와 같은 값) — 가리키는 것이 없으면 '' */
function headerBinarySig(owner) {
  const xml = owner.header.xml;
  if (!xml.includes('binaryItemIDRef')) return '';
  const ids = [...new Set(Array.from(xml.matchAll(BINARY_REFS), m => decodeEntities(m[1] ?? m[2])))].sort();
  return ids.map(id => `${id}=${binaryFingerprint(owner, id)}`).join(',');
}
/** 원본의 내용 열쇠(같은 원본 객체·같은 머리 글·같은 자원이면 앞서 만든 글을 그대로) — 열쇠를 만들 수 없는 원본은 null(예전처럼 객체 열쇠) */
function sourceContentKey(source) {
  if (IMPORT_CACHE_OFF || !source?.header || !(source.container?.files instanceof Map) || !Array.isArray(source.container.order)) return null;
  const xml = source.header.xml; const memo = source._formatImportKey;
  if (memo && memo.xml === xml && memo.container === source.container && memo.revision === source.container.revision) return memo.key;
  const key = `${modernUnits(source) ? 1 : 0}|${headerBinarySig(source)}|${xml.replace(HEAD_ROOT, '$1>')}`;
  source._formatImportKey = { xml, container: source.container, revision: source.container.revision, key };
  return key;
}
function trimImportCache() {
  const { sources, targets } = importCache;
  while (sources.size > IMPORT_CACHE_MAX.sources || (importCache.chars > IMPORT_CACHE_MAX.chars && sources.size > 1)) {
    const [key, snap] = sources.entries().next().value; sources.delete(key); importCache.chars -= snap.chars; importStats.evicted++;
  }
  for (const [list, max] of [[targets, IMPORT_CACHE_MAX.targets], [importCache.shells, IMPORT_CACHE_MAX.shells]]) {
    while (list.length > max || (importCache.chars > IMPORT_CACHE_MAX.chars && list.length > 1)) { importCache.chars -= list.pop().chars; importStats.evicted++; }
  }
}
/** 원본의 얼린 사본(머리·자원 목록) — 같은 내용 열쇠면 같은 사본(뜻 꼴 기억을 함께 쓴다) */
function sourceSnapshot(source, key) {
  const { sources } = importCache;
  const hit = sources.get(key);
  if (hit) { sources.delete(key); sources.set(key, hit); importStats.sourceHits++; return hit; }
  importStats.sourceMisses++;
  const c = source.container;
  const container = Object.assign(Object.create(Object.getPrototypeOf(c)), c, { files: new Map(c.files), order: [...c.order] });
  // 글자 수 = 열쇠 글 + 머리 + 뜻 꼴 기억(머리의 두어 배로 어림)
  const snap = { header: new source.header.constructor(source.header.xml), container, from: new Map(), chars: key.length * 4 };
  sources.set(key, snap); importCache.chars += snap.chars; trimImportCache();
  return snap;
}
/** 사본에서 받는 문서 단위 판으로 읽는 머리(formattingPartsFor — 단위 판이 같으면 사본 그대로) */
function snapshotFrom(snap, doc, modern) {
  if (!snap.from.has(modern)) { const converted = formattingPartsFor(snap, doc); snap.from.set(modern, converted ? { header: converted.header, container: snap.container } : snap); }
  return snap.from.get(modern);
}
function pushTarget(entry) {
  const list = entry.frozen ? importCache.shells : importCache.targets; const at = list.indexOf(entry);
  if (at >= 0) { list.splice(at, 1); importCache.chars -= entry.chars; }
  entry.chars = entry.header.xml.length * 2;
  list.unshift(entry); importCache.chars += entry.chars; trimImportCache();
}
/** 머리 글이 같은 받는 문서 색인(쉬는 계획 또는 얼린 바탕 머리) — 없으면 null */
function targetIndexFor(owner) {
  if (IMPORT_CACHE_OFF) return null;
  const xml = owner.header.xml;
  let sig = null;
  for (const list of [importCache.targets, importCache.shells]) for (let at = 0; at < list.length; at++) {
    const entry = list[at];
    if (!entry.idle || entry.header.xml.length !== xml.length || entry.header.xml !== xml) continue;
    // 머리가 그림 파일을 가리키면 그 지문도 같아야(없던 그림이 생기면 그 정의의 뜻이 바뀐다)
    sig ??= headerBinarySig(owner);
    if (entry.sig !== sig) continue;
    if (at) { list.splice(at, 1); list.unshift(entry); }
    importStats.targetHits++;
    return entry;
  }
  importStats.targetMisses++;
  return null;
}
/** 쉬는 계획의 색인을 내놓는다(머리가 그림 파일을 가리키면 이 계획 동안 받는 문서 자원이 그대로일 때만) */
function publishTargetIndex(doc, state) {
  if (IMPORT_CACHE_OFF) return;
  if (state.header.xml.includes('binaryItemIDRef')) {
    if (doc.container !== state.container || doc.container?.revision !== state.revision) {
      const at = importCache.targets.indexOf(state); if (at >= 0) { importCache.targets.splice(at, 1); importCache.chars -= state.chars; }
      return;
    }
    if (state.sigXml !== state.header.xml) { state.sig = headerBinarySig({ header: state.header, container: doc.container }); state.sigXml = state.header.xml; }
  } else state.sig = '';
  state.idle = true;
  pushTarget(state);
}
/** [hwpx-cowork] 2026-12-11 서식 들이기 기억의 셈(관리자 상태·ai-debug 기록에 싣는다) */
export function formatImportCacheStats() {
  return { ...importStats, sources: importCache.sources.size, targets: importCache.targets.length, shells: importCache.shells.length, chars: importCache.chars, limits: IMPORT_CACHE_MAX, off: IMPORT_CACHE_OFF };
}
/** [hwpx-cowork] 2026-12-11 원본 문서의 서식 정의 뜻 꼴을 미리 센다(기관 서식 예시·표준서식 데우기 — 열쇠가 같은 원본은 이 셈을 그대로 쓴다). → 센 정의 수 */
export function warmFormatSource(source, { tags = ['charPr', 'paraPr', 'style', 'borderFill', 'tabPr', 'numbering', 'bullet'] } = {}) {
  const key = sourceContentKey(source); if (key === null) return 0;
  const snap = sourceSnapshot(source, key); let n = 0;
  for (const tag of tags) for (const item of elements(snap.header.xml, `hh:${tag}`)) { semanticShapeHash(snap, tag, attrXml(item.xml, 'id')); n += 1; }
  return n;
}
/** 시험용 — 서식 들이기 기억을 비우고 셈을 0 으로 */
export function clearFormatImportCache() {
  importCache.sources.clear(); importCache.targets.length = 0; importCache.shells.length = 0; importCache.chars = 0;
  for (const k of Object.keys(importStats)) importStats[k] = 0;
}

function formatImporter(doc, source) {
  // Reuse a completed import plan across paragraphs. Rebuilding all style/font
  // candidates for every paragraph blocks large native pastes for minutes.
  // Lease the plan exclusively: async preparatory work must never expose an
  // uncommitted header to another caller. Header/resource changes invalidate it.
  // [hwpx-cowork] 2026-12-11 원본은 내용 열쇠로 가린다(위 ③ — 같은 내용의 다른 원본 객체도 같은 계획). 열쇠를 못 만드는 원본은 예전처럼 객체로
  let owners = completedImporters.get(doc);
  if (!owners) { owners = new Map(); completedImporters.set(doc, owners); }
  const sourceKey = sourceContentKey(source); const ownerKey = sourceKey ?? source;
  const targetModern = sourceKey === null ? null : modernUnits(doc);
  const previous = owners.get(ownerKey); owners.delete(ownerKey);
  if (previous && previous.targetModern === targetModern && (sourceKey !== null || (previous.sourceXml === source.header.xml && previous.sourceRevision === source.container?.revision))
    && previous.targetRevision === doc.container?.revision && (previous.header.xml === doc.header.xml || importDefinitionsXml(previous.header.xml) === importDefinitionsXml(doc.header.xml))) {
    importStats.reused++;
    previous.plan.rebase(doc.header.xml); previous.plan.lease(source); return previous.plan;
  }
  importStats.plans++;
  const header = new doc.header.constructor(doc.header.xml); const temp = { header, container: doc.container };
  // [hwpx-cowork] 2026-12-11 원본을 읽는 곳은 모두 src(내용 열쇠가 있으면 얼린 사본 — 같은 열쇠의 원본과 정의 글·자원이 같다)
  const src = sourceKey === null ? source : sourceSnapshot(source, sourceKey);
  let from;
  if (sourceKey === null) { const converted = formattingPartsFor(source, doc); from = converted ? { header: converted.header, container: source.container } : source; }
  else from = snapshotFrom(src, doc, targetModern);
  const mapping = new Map(); const active = new Set();
  const fontCandidates = new Map();
  const candidates = new Map();
  const state = { header, candidates, fontCandidates, container: doc.container, revision: doc.container?.revision, idle: false, sig: '', sigXml: null, chars: 0, baseXml: header.xml, shell: null, forked: false };
  // [hwpx-cowork] 2026-12-11 머리 글이 같은 색인을 베껴 쓴다(위 ② — 계획이 덧붙이며 고치므로 지문 표는 베끼고, 항목 표는 고치지 않으니 함께 쓴다)
  const origin = targetIndexFor(temp);
  if (origin) {
    for (const [tag, index] of origin.candidates) {
      if (index.tainted || (index.xml !== origin.header.xml && !index.stable)) continue;
      candidates.set(tag, { xml: index.xml === origin.header.xml ? header.xml : index.xml, ids: new Map(index.ids), stable: index.stable, items: index.items });
    }
    for (const [lang, names] of origin.fontCandidates) fontCandidates.set(lang, new Map(names));
    if (typeof header.adoptIndexes === 'function') header.adoptIndexes(origin.header);
    if (origin.frozen) state.shell = origin; else state.chained = true;
  }
  // 머리를 처음 고치기 직전: 지금(바탕 머리)까지 센 색인을 얼려 둔다 — 같은 바탕 머리의 다른 사본이 그대로 쓴다(위 ②)
  const forkBase = () => {
    if (state.forked) return; state.forked = true;
    if (IMPORT_CACHE_OFF || header.xml !== state.baseXml) return;
    const binaries = header.xml.includes('binaryItemIDRef');
    if (binaries && (doc.container !== state.container || doc.container?.revision !== state.revision)) return;
    let shell = state.shell;
    // 얼린 바탕은 새로 연 문서의 머리일 때만(쉬는 계획을 이어 받은 머리 = 한 호출 안 잇단 넣기 — 바로 다음 넣기는 쉬는 계획을 쓴다)
    if (!shell && state.chained) return;
    if (!shell) {
      shell = { frozen: true, idle: true, header: new header.constructor(header.xml), candidates: new Map(), fontCandidates: new Map(), sig: binaries ? headerBinarySig(temp) : '', chars: 0 };
      importStats.frozen++;
    }
    for (const [tag, index] of candidates) if (!shell.candidates.has(tag) && !index.tainted && (index.xml === header.xml || index.stable)) shell.candidates.set(tag, { xml: shell.header.xml, ids: new Map(index.ids), stable: index.stable, items: index.items });
    for (const [lang, names] of fontCandidates) if (!shell.fontCandidates.has(lang)) shell.fontCandidates.set(lang, new Map(names));
    // 같은 내용 색인(addItem)도 바탕 머리에서 미리 세어 얼린다 — 다음 사본이 종류마다 머리 전체를 다시 훑지 않게
    if (!state.shell && typeof header.warmItemIndexes === 'function') header.warmItemIndexes(Object.keys(LISTS));
    if (typeof shell.header.adoptIndexes === 'function') shell.header.adoptIndexes(header);
    state.shell = shell; pushTarget(shell);
  };
  // 바탕 머리를 고친 뒤에 센 안정 색인도 바탕 머리 몫(목록 앞쪽 — 덧붙이기만 하므로 바탕 항목이 차례대로 앞에 있다)을 얼린 색인에 넣는다.
  // 바탕 항목과 번호·글이 하나하나 같을 때만(아니면 넣지 않음) — 같은 바탕의 다음 사본(뼈대 만들기 검사 8번 등)이 그 종류를 다시 세지 않게
  const shareBase = () => {
    const shell = state.shell; if (!shell || IMPORT_CACHE_OFF) return;
    for (const [tag, index] of candidates) {
      if (shell.candidates.has(tag) || !index.stable || index.tainted || !index.items || index.xml === state.baseXml) continue;
      const base = elements(shell.header.xml, `hh:${tag}`); const entries = index.items.entries();
      const ids = new Map(); const items = new Map(); let ok = true;
      for (const item of base) {
        const next = entries.next(); if (next.done) { ok = false; break; }
        const [id, it] = next.value;
        if (!it.ok || it.xml !== item.xml || id !== attrXml(item.xml, 'id')) { ok = false; break; }
        items.set(id, it); if (!ids.has(it.fingerprint)) ids.set(it.fingerprint, id);
      }
      if (ok) shell.candidates.set(tag, { xml: shell.header.xml, ids, stable: true, items });
    }
  };
  let current = { source, xml: source.header.xml, revision: source.container?.revision };
  // 이 importer는 기존 정의를 수정하지 않고 새 정의만 붙인다. 모든 참조가 해결된 정의는
  // 뒤에 항목이 늘어도 의미가 같다. 누락/순환/예약 스타일은 헤더가 바뀌면 다시 검사한다.
  // [hwpx-cowork 2026-12-03] 순환 표지("cycle" — 다음 스타일이 자기 자신인 보통 스타일도 여기에 든다)는 안정으로 본다.
  // 덧붙이기만 하므로 이미 있는 정의의 글은 그대로이고, 순환 표지는 계산 차례에 따라 펼친 깊이만 달라질 수 있어
  // 최악이 '같은 정의를 못 알아보고 하나 더 붙임'이지 다른 정의로 잇는 일은 없다(표지에 이름이 들고, 같은 값 = 같은 펼침).
  // 종전에는 스타일 하나를 들일 때마다 머리 전체의 의미 꼴을 다시 셈했다(위 paraHead 표지와 함께 — 7초).
  const appendStable = value => !/"missing(?::|-font:)|__format_import_/.test(JSON.stringify(value));
  // [hwpx-cowork] 2026-12-11 다시 셀 때도 글이 그대로인 안정 항목(위와 같은 까닭 — 덧붙이기만 하므로 뜻이 같다)의 지문은 다시 셈하지 않는다.
  // 안정하지 않은 항목(누락·예약 표지)·바뀐 글·새 항목만 센다. 한 항목이라도 안정하지 않으면 머리가 바뀔 때마다 모든 정의를 다시 셌다 —
  // 30쪽 공고문을 한 호출로 쓴 dry_run 반영 흉내(문서 끼워 넣기·본보기 표 수십 개)에서 12초. 결과 색인은 다 다시 센 것과 같다(같은 차례·처음 번호)
  const definitions = tag => {
    let index = candidates.get(tag);
    if (index && (index.xml === header.xml || index.stable)) return index.ids;
    const known = index?.items; const items = new Map();
    const ids = new Map(); let stable = true;
    for (const item of elements(header.xml, `hh:${tag}`)) {
      const candidate = attrXml(item.xml, 'id'); const old = known?.get(candidate);
      let fingerprint, ok;
      if (old?.ok && old.xml === item.xml) ({ fingerprint, ok } = old);
      else { const semantic = semanticShape(temp, tag, candidate); fingerprint = hash(semantic); ok = appendStable(semantic); }
      items.set(candidate, { xml: item.xml, fingerprint, ok });
      stable &&= ok;
      if (!ids.has(fingerprint)) ids.set(fingerprint, candidate);
    }
    candidates.set(tag, { xml: header.xml, ids, stable, items }); return ids;
  };
  const imported = (tag, sourceId) => {
    const key = `${tag}/${sourceId}`; if (mapping.has(key)) return mapping.get(key);
    // [hwpx-cowork] HWPX borderFill은 1부터 번호를 붙이며 0은 테두리/채움 없음이다.
    // 정의 0이 없는 정상 문서에서 새 글자모양(예: 11→12pt)을 복사할 때
    // 'borderFill 0 누락'으로 저장을 거절하지 않고 원래의 없음 표식을 보존한다.
    // 실제 정의가 있는 0과 누락된 비영 참조는 기존 검증/재매핑을 그대로 따른다.
    if (tag === 'borderFill' && String(sourceId) === '0' && !src.header.block('borderFill', '0')) {
      if (header.block('borderFill', '0')) fail('FORMAT_UNSUPPORTED', '대상 문서에 borderFill 0 정의가 있어 테두리/채움 없음 참조를 안전하게 복사할 수 없습니다');
      mapping.set(key, '0'); return '0';
    }
    // [hwpx-cowork] 2026-12-11 원본 정의의 지문은 뜻 꼴 기억과 함께 둔다(semanticShapeHash — hash(semanticShape) 와 같은 값, 얼린 사본에 붙어 다음 계획도 그대로)
    const original = shape(from.header, tag, sourceId); const semantic = semanticShape(from, tag, sourceId); const wanted = semanticShapeHash(from, tag, sourceId);
    const candidate = definitions(tag).get(wanted);
    if (candidate !== undefined) { mapping.set(key, candidate); return candidate; }
    if (/\bbinaryItemIDRef\s*=/.test(original) && !plan.binary) fail('FORMAT_UNSUPPORTED', '그림 자원을 참조하는 서식은 대상 문서에 같은 자원이 있어야 복사할 수 있습니다');
    if (active.has(key)) fail('FORMAT_UNSUPPORTED', '순환 서식 참조를 안전하게 복사할 수 없습니다');
    active.add(key);
    let reserved = null; let placeholderXml = null;
    if (tag === 'style') {
      // nextStyle의 자기참조·상호참조를 위한 임시 예약. 성공한 뒤에만 원본 문서에 반영한다.
      const reserve = `<hh:style id="0" name="__format_import_${hash(key).slice(0, 16)}"/>`; const before = header.xml;
      forkBase();
      reserved = header.addItem('styles', 'style', reserve);
      // [hwpx-cowork] 2026-12-11 새로 넣은 예약 자리 글은 addItem 이 쓴 그대로(번호만 바뀜) — 아래에서 머리를 다시 훑어 찾지 않는다
      if (header.xml !== before) placeholderXml = reserve.replace('id="0"', `id="${reserved}"`);
      mapping.set(key, reserved);
    }
    const edits = [];
    for (const t of scan(original)) if (t.type === 'open' || t.type === 'selfclose') {
      const as = attrs(original, t); const patch = {};
      for (const [key, value] of as) {
        // 한글 2018의 문단 번호 글자 모양 UINT32_MAX는 별도 모양이 없다는 표식이다.
        // 실제 charPr 번호로 가져오지 않고 번호 정의 안의 원래 표식을 보존한다.
        if (t.name === 'hh:paraHead' && key === 'charPrIDRef' && value === '4294967295') continue;
        if (REFERENCES[key]) patch[key] = imported(REFERENCES[key][1], value);
        else if (key === 'binaryItemIDRef' && plan.binary && value) patch[key] = plan.binary(value);
        else if (t.name === 'hh:fontRef' && LANGS.includes(key)) patch[key] = importFont(src, temp, key, value, fontCandidates, forkBase);
        else if (t.name === 'hh:heading' && key === 'idRef' && headingRef(as)) {
          const kind = headingRef(as);
          if (src.header.block(kind, value)) patch[key] = imported(kind, value);
          else if (value !== '0') fail('NO_FORMAT', `문단 번호 모양 ${value}가 없습니다`);
        } else if (/IDRef$/.test(key) && !['binaryItemIDRef'].includes(key)) fail('FORMAT_UNSUPPORTED', `지원하지 않는 서식 참조입니다: ${key}`);
      }
      if (Object.keys(patch).length) edits.push({ start: t.start, end: t.end, text: setAttrs(original.slice(t.start, t.end), patch) });
    }
    let xml = apply(original, edits); let destination;
    if (reserved !== null) {
      xml = rootAttrs(xml, { id: reserved });
      // [hwpx-cowork] 2026-12-11 예약 자리를 실제 스타일로 — 같은 글(처음 나오는 예약 자리 글을 바꿈)이고 Header 의 같은 내용 색인을 다시 훑지 않게 맞춘다(replaceItem)
      if (!(placeholderXml && typeof header.replaceItem === 'function' && header.replaceItem('style', reserved, placeholderXml, xml))) {
        const placeholder = header.block('style', reserved); header.xml = header.xml.replace(placeholder, () => xml);
      }
      destination = reserved;
    } else { forkBase(); destination = header.addItem(LISTS[tag], tag, xml); }
    const index = candidates.get(tag);
    // [hwpx-cowork] 2026-12-11 안정 색인에 넣지 못한(안정하지 않은) 새 정의가 생기면 그 색인은 다른 계획에 내놓지 않는다(tainted — 다 다시 센 것과 다를 수 있다)
    if (index?.stable) { if (!appendStable(semantic)) index.tainted = true; else if (!index.ids.has(wanted)) index.ids.set(wanted, destination); }
    active.delete(key); mapping.set(key, destination); return destination;
  };
  const plan = { header, imported, shapeSource: from, rebase(xml) {
    const old = header.xml; header.xml = xml;
    for (const index of candidates.values()) if (index.xml === old) index.xml = xml;
    if (temp._semanticFormats?.xml === old) temp._semanticFormats.xml = xml;
  }, lease(next) {
    // 다시 쓰는 계획: 이번 호출의 원본으로 '들이는 동안 원본이 바뀌지 않았는지'를 본다(remember)
    current = { source: next, xml: next.header.xml, revision: next.container?.revision }; state.idle = false;
  }, remember() {
    if (!active.size && doc.header.xml === header.xml && current.source.header.xml === current.xml && current.source.container?.revision === current.revision) {
      owners.set(ownerKey, { header, targetModern, sourceXml: current.xml, sourceRevision: current.revision, targetRevision: doc.container?.revision, plan });
      if (owners.size > IMPORT_CACHE_MAX.owners) owners.delete(owners.keys().next().value);
      shareBase(); publishTargetIndex(doc, state);
    }
  } };
  return plan;
}

