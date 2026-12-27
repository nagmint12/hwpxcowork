// [hwpx-cowork] 2026-12-04 조판 부호 넣기·읽기·고치기·지우기(MCP v3 op 'code' — docs/MCP_REDESIGN_2026-11-16.md §31).
// 사용자 지시(2026-12-04): 글자는 AI 가 입력한 글을 넣으면 되지만 조판 부호(새 번호·쪽 번호 위치·감추기·머리말·꼬리말·단·책갈피·하이퍼링크·각주·미주·
// 제목 차례 표시·번호 넣기·홀짝 쪽 시작)는 op 가 없으면 넣을 수 없다 — 문단 자리에 넣고(생성)·값을 바꾸고(내용 변경)·지우는(삭제) 길을 만든다.
// XML 꼴은 한/글 2022 가 저장한 문서(tests/fixtures/codes_hangul_codeonly.hwpx·codes_hangul_fields.hwpx·hangul_v3_in2col_break.hwpx·toc_source.hwpx)를 그대로 본떴다:
//   <hp:ctrl><hp:newNum num="1" numType="PAGE"/></hp:ctrl> · <hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT" sideChar="-"/></hp:ctrl>
//   <hp:ctrl><hp:pageHiding hideHeader="0" hideFooter="1" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="0"/></hp:ctrl> · <hp:ctrl><hp:bookmark name="bm1"/></hp:ctrl>
//   <hp:ctrl><hp:header id applyPageType><hp:subList … textWidth(본문 폭) textHeight(머리말 여백)><hp:p 머리말 스타일>…</hp:subList></hp:header></hp:ctrl>
//   <hp:ctrl><hp:colPr id="" type layout colCount sameSz="1" sameGap>[<hp:colLine type="SOLID" width="0.12 mm" color="#000000"/>]</hp:colPr></hp:ctrl>(문단 머리)
//   <hp:ctrl><hp:footNote number suffixChar instId><hp:subList …0…><hp:p 각주 스타일><hp:run><hp:ctrl><hp:autoNum num numType="FOOTNOTE"><hp:autoNumFormat(구역 각주 모양)/></hp:autoNum></hp:ctrl><hp:t> 글</hp:t>…
//   하이퍼링크 = 글 둘레의 fieldBegin type="HYPERLINK"(Command 'url;1;0;0'·Path·Category·TargetType·DocOpenType, fieldid 627600491) … fieldEnd
//   <hp:t><hp:titleMark ignore="1"/>제목</hp:t>(1 = 제목 차례 표시, 0 = 차례 숨김 — rhwp src/model/paragraph.rs Mtit/Mign)
//   <hp:ctrl><hp:autoNum num numType><hp:autoNumFormat type userChar prefixChar suffixChar supscript/></hp:autoNum></hp:ctrl> · <hp:ctrl><hp:pageNumCtrl pageStartsOn="EVEN"/></hp:ctrl>
// 자리 규칙(조판 부호 사이 hp:t 쪼개기·빈 문단·문단 끝 개체 뒤)은 엔진의 조판 부호 넣기·지우기 편집(engine/doc.js codeEditHelpers)을 그대로 쓴다.
// 부호 주소 = 문단 주소 + '#c' + 그 문단이 직접 가진 부호 차례(0부터 — listCodes 가 보여 주는 차례, 표 열쇠 '#t0'·그림 '#1' 과 겹치지 않음)
import { Section, kidKind } from './section.js';
import { controlChildren } from './section-controls.js';
export { controlChildren, controlRemovalSpans } from './section-controls.js';
import { EngineError, quote, someOf, withWhere } from './errors.js';
import { escapeAttr, escapeText, escapeTextTabs, decodeEntities } from './xmlscan.js';
import { applyEdits, codeEditHelpers, reidentifyImportedContent } from './doc.js';
import { formattingTransaction, applyInsertedFormatting } from './formatting.js';
import { MM } from './picture.js';
import { effectivePageCodes } from './agency/page-codes.js';   // [hwpx-cowork] 2026-12-20 H1 새 머리말의 본보기 = 그 자리에 유효한 같은 쪽 머리말

const { ctrlInsertEdit, ctrlPointBefore, ctrlPointAfter, inlineInsertEdit, runStartEdit, codeRemoveEdit, dropLineseg } = codeEditHelpers;
const fail = (message, code = 'CODE_SPEC') => new EngineError(code, message);

/** 넣고 고칠 수 있는 종류 */
export const CODE_KINDS = Object.freeze(['new_number', 'page_number', 'page_hiding', 'header', 'footer', 'columns', 'bookmark', 'hyperlink', 'footnote', 'endnote', 'title_mark', 'auto_number', 'page_start']);
/** 읽기에만 보이는 종류(지우기는 index_mark·hidden_comment·field 만 — 구역 정의·덧말·글자 겹침은 지우지 않는다) */
export const READ_ONLY_KINDS = Object.freeze(['section', 'field', 'index_mark', 'hidden_comment', 'dutmal', 'compose']);
export const NUM_TYPES = Object.freeze(['PAGE', 'FOOTNOTE', 'ENDNOTE', 'PICTURE', 'TABLE', 'EQUATION']);
// OWPML NumberType1(쪽 번호·자동 번호 모양) — rhwp parser/hwpx/header.rs 가 읽는 이름
export const NUMBER_FORMATS = Object.freeze(['DIGIT', 'CIRCLED_DIGIT', 'ROMAN_CAPITAL', 'ROMAN_SMALL', 'LATIN_CAPITAL', 'LATIN_SMALL', 'CIRCLED_LATIN_CAPITAL', 'CIRCLED_LATIN_SMALL',
  'HANGUL_SYLLABLE', 'CIRCLED_HANGUL_SYLLABLE', 'HANGUL_JAMO', 'CIRCLED_HANGUL_JAMO', 'HANGUL_PHONETIC', 'IDEOGRAPH', 'CIRCLED_IDEOGRAPH']);
export const PAGE_NUMBER_POSITIONS = Object.freeze(['NONE', 'TOP_LEFT', 'TOP_CENTER', 'TOP_RIGHT', 'BOTTOM_LEFT', 'BOTTOM_CENTER', 'BOTTOM_RIGHT', 'OUTSIDE_TOP', 'OUTSIDE_BOTTOM', 'INSIDE_TOP', 'INSIDE_BOTTOM']);
export const HIDE_ITEMS = Object.freeze(['header', 'footer', 'master_page', 'border', 'fill', 'page_number']);
const HIDE_ATTR = { header: 'hideHeader', footer: 'hideFooter', master_page: 'hideMasterPage', border: 'hideBorder', fill: 'hideFill', page_number: 'hidePageNum' };
const NUM_TYPE_KO = { PAGE: '쪽', FOOTNOTE: '각주', ENDNOTE: '미주', PICTURE: '그림', FIGURE: '그림', TABLE: '표', EQUATION: '수식', TOTAL_PAGE: '전체 쪽수' };
const POS_KO = { NONE: '없음', TOP_LEFT: '위 왼쪽', TOP_CENTER: '위 가운데', TOP_RIGHT: '위 오른쪽', BOTTOM_LEFT: '아래 왼쪽', BOTTOM_CENTER: '아래 가운데', BOTTOM_RIGHT: '아래 오른쪽', OUTSIDE_TOP: '바깥 위', OUTSIDE_BOTTOM: '바깥 아래', INSIDE_TOP: '안쪽 위', INSIDE_BOTTOM: '안쪽 아래' };
const SIDE_KO = { BOTH: '양 쪽', EVEN: '짝수 쪽', ODD: '홀수 쪽' };
const HYPERLINK_FIELD_ID = '627600491';   // 한/글 2022 가 하이퍼링크 필드에 늘 쓰는 fieldid(두 실측 문서 모두 같은 값 — 필드 종류 번호)

// 종류마다 받는 값(update 는 모두 고를 수 있음, insert 는 need 가운데 하나 이상)
const KIND_PROPS = {
  new_number: { props: ['num_type', 'num'], need: [['num']] },
  page_number: { props: ['position', 'format', 'side_char'], need: [] },
  page_hiding: { props: ['hide'], need: [['hide']] },
  header: { props: ['apply_to', 'paragraphs', 'text'], need: [['paragraphs', 'text']] },
  footer: { props: ['apply_to', 'paragraphs', 'text'], need: [['paragraphs', 'text']] },
  columns: { props: ['count', 'type', 'gap_mm', 'line', 'layout'], need: [['count']] },
  bookmark: { props: ['name'], need: [['name']] },
  hyperlink: { props: ['url'], need: [['url']] },
  footnote: { props: ['text', 'paragraphs'], need: [['text', 'paragraphs']] },
  endnote: { props: ['text', 'paragraphs'], need: [['text', 'paragraphs']] },
  title_mark: { props: ['exclude'], need: [] },
  auto_number: { props: ['num_type', 'format'], need: [] },
  page_start: { props: ['on'], need: [] },
};
const PLACE_KEYS = ['find', 'occurrence', 'side'];
const ALL_PROPS = [...new Set(Object.values(KIND_PROPS).flatMap((k) => k.props))];
const KIND_KO = { new_number: '새 번호', page_number: '쪽 번호 위치', page_hiding: '감추기', header: '머리말', footer: '꼬리말', columns: '단 정의', bookmark: '책갈피', hyperlink: '하이퍼링크',
  footnote: '각주', endnote: '미주', title_mark: '제목 차례 표시', auto_number: '번호 넣기', page_start: '홀짝 쪽 시작', section: '구역 정의', field: '필드', index_mark: '찾아보기 표시',
  hidden_comment: '숨은 설명', dutmal: '덧말', compose: '글자 겹침' };

const cpLen = (s) => Array.from(String(s ?? '')).length;
const attrOfTag = (tag, k) => { const m = new RegExp(`\\s${k}="([^"]*)"`).exec(tag || ''); return m ? decodeEntities(m[1]) : null; };
/** 여는 태그의 속성 값을 바꾼다(없으면 끝에 더함 — 다른 속성·차례는 그대로) */
function patchTag(tag, values) {
  let out = tag;
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) continue;
    const re = new RegExp(`(\\s${k}=")[^"]*(")`);
    out = re.test(out) ? out.replace(re, (m, a, b) => `${a}${escapeAttr(String(v))}${b}`) : out.replace(/\s*(\/?)>$/, (m, slash) => ` ${k}="${escapeAttr(String(v))}"${slash}>`);
  }
  return out;
}
const mmUnits = (mm) => Math.round(Number(mm) * MM);

// ───────── 새 번호(id·instId) ─────────
/** 문서 안에서 겹치지 않는 번호 → () => number (한/글 id·instId 처럼 2^31 안쪽) */
function freshNumbers(doc) {
  const taken = new Set();
  let max = 0;
  for (const s of doc.sections) for (const m of s.xml.matchAll(/\s(?:id|instId|instid|beginIDRef)="(\d+)"/g)) { const n = Number(m[1]); taken.add(n); if (n > max && n < 2 ** 31 - 1) max = n; }
  let next = Math.max(max + 1, 1000);
  return () => { while (taken.has(next)) next++; taken.add(next); return next++; };
}
// 한 번 잰 번호표를 문서마다 기억한다(같은 호출에서 부호 여럿을 넣어도 겹치지 않게) — 구역을 다시 읽으면(loadSeq) 다시 잰다
const ID_MEMO = new WeakMap();
function fresh(doc) {
  const seq = doc.sections.map((s) => s.loadSeq).join(',');
  let m = ID_MEMO.get(doc);
  if (!m || m.seq !== seq) { m = { seq, make: freshNumbers(doc) }; ID_MEMO.set(doc, m); }
  return m.make();
}

// ───────── 스타일·구역 값 ─────────
function styleRefs(doc, wanted, fallbacks = []) {
  const styles = doc.formattingCatalog().styles;
  for (const name of [wanted, ...fallbacks].filter((x) => x != null)) {
    const named = styles.find((s) => s.name === String(name) && s.type !== 'CHAR');
    if (named) { const hit = doc.header.style({ id: named.id }); if (hit) return hit; }
    if (name === wanted && wanted != null) throw fail(`문단 스타일 「${wanted}」 이 문서에 없습니다(read(view='styles') 로 이름을 확인하세요) — 이 문서의 문단 스타일: ${someOf(styles.filter((x) => x.type !== 'CHAR').map((x) => quote(x.name)))}`, 'NO_STYLE');   // [hwpx-cowork] 2026-12-11 오류 자리
  }
  const hit = doc.header.style({ id: '0' });
  if (!hit) throw fail('바탕글 스타일을 찾지 못했습니다', 'NO_STYLE');
  return hit;
}
function sectionOf(doc, si) {
  const sec = doc.sections[si] || doc.sections[0];
  const pr = /<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(sec?.xml || '')?.[0] || '';
  const page = /<hp:pagePr\b[^>]*>/.exec(pr)?.[0] || ''; const margin = /<hp:margin\b[^>]*>/.exec(pr)?.[0] || '';
  const n = (t, k) => Number(attrOfTag(t, k)) || 0;
  const wide = attrOfTag(page, 'landscape') === 'NARROWLY';
  // [hwpx-cowork] 2026-12-04 가로 용지는 긴 변을 본문 폭으로 쓴다(engine/table.js sectionTextWidth의 용지 규칙).
  const width = wide ? Math.max(n(page, 'width'), n(page, 'height')) : n(page, 'width');
  return { pr, textWidth: Math.max(0, width - n(margin, 'left') - n(margin, 'right') - n(margin, 'gutter')), header: n(margin, 'header'), footer: n(margin, 'footer') };
}
/** 구역 각주·미주 모양의 자동 번호 꼴(hp:footNotePr/hp:endNotePr 의 hp:autoNumFormat — 없으면 한/글 기본 '1)') */
function noteFormat(pr, tag) {
  const block = new RegExp(`<hp:${tag}\\b[\\s\\S]*?</hp:${tag}>`).exec(pr)?.[0] || '';
  return /<hp:autoNumFormat\b[^>]*\/>/.exec(block)?.[0] || '<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>';
}

/** 글 → hp:t 안 XML(줄바꿈 = hp:lineBreak, 탭 = hp:tab — 한/글 hp:t 안 꼴) */
const tXml = (text) => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.split('\t').map(escapeText).join('<hp:tab/>')).join('<hp:lineBreak/>');
/** 문단 항목 → [{ text, style, runs }] */
function paraItems(spec, defaultStyle) {
  if (spec.paragraphs?.length) return spec.paragraphs.map((x) => ({ text: x.text ?? (Array.isArray(x.runs) ? x.runs.map((r) => r?.text ?? '').join('') : ''), style: x.style ?? null, runs: x.runs ?? null, defaultStyle }));
  return String(spec.text ?? '').replace(/\r\n?/g, '\n').split('\n').map((text) => ({ text, style: null, runs: null, defaultStyle }));
}
function paragraphXml(doc, item, { lead = '', prefix = '' } = {}) {
  const s = styleRefs(doc, item.style, item.defaultStyle);
  return `<hp:p id="0" paraPrIDRef="${escapeAttr(s.paraPr)}" styleIDRef="${escapeAttr(s.styleId)}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${escapeAttr(s.charPr)}">${lead}<hp:t>${tXml(prefix + item.text)}</hp:t></hp:run></hp:p>`;
}
const subListOpen = ({ vertAlign = 'TOP', textWidth = 0, textHeight = 0 } = {}) => `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${vertAlign}" linkListIDRef="0" linkListNextIDRef="0" textWidth="${textWidth}" textHeight="${textHeight}" hasTextRef="0" hasNumRef="0">`;
const autoNumXml = (numType, fmt, num = 1) => `<hp:ctrl><hp:autoNum num="${num}" numType="${numType}">${fmt}</hp:autoNum></hp:ctrl>`;
const formatTag = (format) => `<hp:autoNumFormat type="${escapeAttr(format || 'DIGIT')}" userChar="" prefixChar="" suffixChar="" supscript="0"/>`;

function columnsXml(spec) {
  const count = spec.count ?? 1;
  const gap = spec.gap_mm != null ? mmUnits(spec.gap_mm) : count > 1 ? mmUnits(8) : 0;   // 한/글 2단 기본 간격 8mm(2268 — hangul_v3_in2col_break.hwpx)
  const open = `<hp:colPr id="" type="${escapeAttr(spec.type || 'NEWSPAPER')}" layout="${escapeAttr(spec.layout || 'LEFT')}" colCount="${count}" sameSz="1" sameGap="${gap}"`;
  return spec.line ? `${open}><hp:colLine type="SOLID" width="0.12 mm" color="#000000"/></hp:colPr>` : `${open}/>`;
}
const hideXml = (hide) => `<hp:pageHiding ${HIDE_ITEMS.map((k) => `${HIDE_ATTR[k]}="${hide.includes(k) ? 1 : 0}"`).join(' ')}/>`;
function hyperlinkParams(url) {
  const u = escapeText(String(url));
  return `<hp:parameters cnt="6" name=""><hp:integerParam name="Prop">0</hp:integerParam><hp:stringParam name="Command">${u};1;0;0</hp:stringParam><hp:stringParam name="Path">${u}</hp:stringParam><hp:stringParam name="Category">HWPHYPERLINK_TYPE_URL</hp:stringParam><hp:stringParam name="TargetType">HWPHYPERLINK_TARGET_BOOKMARK</hp:stringParam><hp:stringParam name="DocOpenType">HWPHYPERLINK_JUMP_CURRENTTAB</hp:stringParam></hp:parameters>`;
}

/**
 * 부호 하나의 XML 조각 → { begin, end?(하이퍼링크의 필드 끝), place: 'point'|'head'|'inline'|'range' }. id·instId 는 이 문서에서 새로.
 * section = 머리말 폭·각주 모양을 읽을 구역 번호
 */
export function codeParts(doc, spec, { section = 0 } = {}) {
  validateCodeSpec(spec, 'insert');
  const sec = sectionOf(doc, section);
  switch (spec.kind) {
    case 'new_number': return { begin: `<hp:ctrl><hp:newNum num="${spec.num}" numType="${spec.num_type || 'PAGE'}"/></hp:ctrl>`, place: 'point' };
    case 'page_number': return { begin: `<hp:ctrl><hp:pageNum pos="${escapeAttr(spec.position || 'BOTTOM_CENTER')}" formatType="${escapeAttr(spec.format || 'DIGIT')}" sideChar="${escapeAttr(spec.side_char ?? '')}"/></hp:ctrl>`, place: 'point' };
    case 'page_hiding': return { begin: `<hp:ctrl>${hideXml(spec.hide)}</hp:ctrl>`, place: 'point' };
    case 'header': case 'footer': {
      const items = paraItems(spec, ['머리말']);
      const sub = subListOpen({ vertAlign: spec.kind === 'header' ? 'TOP' : 'BOTTOM', textWidth: sec.textWidth, textHeight: spec.kind === 'header' ? sec.header : sec.footer });
      // [hwpx-cowork] 2026-12-04 같은 문단에 머리말이 여럿이면 이번에 만든 부호의 번호로만 안 문단을 고른다.
      const id = String(fresh(doc));
      return { begin: `<hp:ctrl><hp:${spec.kind} id="${id}" applyPageType="${escapeAttr(spec.apply_to || 'BOTH')}">${sub}${items.map((x) => paragraphXml(doc, x)).join('')}</hp:subList></hp:${spec.kind}></hp:ctrl>`, place: 'point', items, id };
    }
    case 'columns': return { begin: `<hp:ctrl>${columnsXml(spec)}</hp:ctrl>`, place: 'head' };
    case 'bookmark': return { begin: `<hp:ctrl><hp:bookmark name="${escapeAttr(spec.name)}"/></hp:ctrl>`, place: 'point' };
    case 'hyperlink': {
      const id = fresh(doc);
      return { begin: `<hp:ctrl><hp:fieldBegin id="${id}" type="HYPERLINK" name="" editable="0" dirty="1" zorder="-1" fieldid="${HYPERLINK_FIELD_ID}" metaTag="">${hyperlinkParams(spec.url)}</hp:fieldBegin></hp:ctrl>`,
        end: `<hp:ctrl><hp:fieldEnd beginIDRef="${id}" fieldid="${HYPERLINK_FIELD_ID}"/></hp:ctrl>`, place: 'range' };
    }
    case 'footnote': case 'endnote': {
      const tag = spec.kind === 'footnote' ? 'footNote' : 'endNote';
      const fmt = noteFormat(sec.pr, `${tag}Pr`);
      const suffix = attrOfTag(fmt, 'suffixChar') || '';
      const items = paraItems(spec, [spec.kind === 'footnote' ? '각주' : '미주']);
      // 한/글: 첫 문단 머리에 자동 번호 부호, 그 뒤 글은 빈칸 하나 뒤(' 각주 본문' — codes_hangul_codeonly.hwpx)
      const body = items.map((x, i) => paragraphXml(doc, x, i ? {} : { lead: autoNumXml(spec.kind === 'footnote' ? 'FOOTNOTE' : 'ENDNOTE', fmt), prefix: ' ' })).join('');
      const id = String(fresh(doc));
      return { begin: `<hp:ctrl><hp:${tag} number="1" suffixChar="${suffix ? suffix.codePointAt(0) : 0}" instId="${id}">${subListOpen()}${body}</hp:subList></hp:${tag}></hp:ctrl>`, place: 'point', items, note: tag, id };
    }
    case 'title_mark': return { begin: `<hp:titleMark ignore="${spec.exclude ? 0 : 1}"/>`, place: 'inline' };
    case 'auto_number': return { begin: autoNumXml(spec.num_type || 'PAGE', formatTag(spec.format)), place: 'point' };
    case 'page_start': return { begin: `<hp:ctrl><hp:pageNumCtrl pageStartsOn="${escapeAttr(spec.on || 'EVEN')}"/></hp:ctrl>`, place: 'point' };
    default: throw fail(`넣을 수 없는 종류입니다: ${spec.kind}`);
  }
}
/** 문단 run 안에 넣을 부호 XML(id 새로). 하이퍼링크는 시작+끝(빈 범위) — 글 둘레에 넣으려면 codeParts 의 begin·end 를 따로 쓴다 */
export function codeXml(doc, spec, options) { const p = codeParts(doc, spec, options); return p.begin + (p.end || ''); }

// ───────── 검사 ─────────
/** 부호 명세(종류·값)를 검사한다 — 틀리면 EngineError(CODE_SPEC, 고치는 법이 든 글) */
export function validateCodeSpec(spec, action = 'insert') {
  if (!spec || typeof spec !== 'object') throw fail('부호 명세가 필요합니다');
  const kind = spec.kind;
  if (action === 'insert' && !CODE_KINDS.includes(kind)) throw fail(`kind "${kind ?? ''}" 은 넣을 수 없습니다 — ${CODE_KINDS.join(' · ')} 가운데 하나`);
  if (kind == null) return;
  const def = KIND_PROPS[kind];
  if (!def) { if (action === 'update') throw fail(`${KIND_KO[kind] || kind} 은(는) 값을 고칠 수 없습니다(지우기만)`); return; }
  const extra = ALL_PROPS.filter((k) => spec[k] !== undefined && !def.props.includes(k));
  if (extra.length) throw fail(`${kind} 은(는) ${extra.join(', ')} 을(를) 받지 않습니다 — 받는 값: ${def.props.join(', ') || '(없음)'}`);
  if (action === 'insert') for (const group of def.need) if (!group.some((k) => spec[k] !== undefined)) throw fail(`${kind} 넣기에는 ${group.join(' 또는 ')} 이(가) 필요합니다`);
  if (action === 'update' && !def.props.some((k) => spec[k] !== undefined)) throw fail(`바꿀 값이 없습니다 — ${kind} 의 값: ${def.props.join(', ') || '(없음 — 지우고 다시 넣으세요)'}`);
  if (spec.text !== undefined && spec.paragraphs !== undefined) throw fail('text 와 paragraphs 는 하나만 줍니다');
  // [hwpx-cowork] 2026-12-04 머리말·꼬리말·주석의 서식 범위가 실제 글과 같은지 변경 전에 확인한다.
  for (const [k, p] of (spec.paragraphs || []).entries()) if (p.runs && p.text != null && p.runs.map(r => r.text).join('') !== p.text) throw fail(`안 문단의 runs 글을 이으면 text 와 같아야 합니다 — paragraphs[${k}]: runs 를 이은 글 ${quote(p.runs.map(r => r.text).join(''))}, text ${quote(p.text)}`);   // [hwpx-cowork] 2026-12-11 오류 자리
  if (kind === 'hyperlink' && action === 'insert' && spec.find == null) throw fail('하이퍼링크는 find(링크를 걸 글)가 필요합니다');
  if (kind === 'columns' && action === 'insert' && spec.find != null) throw fail('단 정의는 문단 머리에 들어갑니다 — find 없이 그 문단 주소(at)만 줍니다');
  if (kind === 'page_hiding' && spec.hide && !spec.hide.length && action === 'insert') throw fail('hide 에 감출 것을 하나 이상 줍니다');
  if (spec.side != null && !['before', 'after'].includes(spec.side)) throw fail(`side 는 'before'(글 앞) 또는 'after'(글 뒤) — 받은 값 ${quote(spec.side)}`);
}

// ───────── 읽기 ─────────
const isMemoBody = (p) => { for (let q = p; q; q = q.parent) if (q.container === 'hp:fieldBegin') return true; return false; };
// [hwpx-cowork] 2026-12-04 각주·머리말도 바깥 부호의 변경 추적 범위를 물려받는다.
function trackedHost(p, includeInsert = false) {
  if (p.hidden || p.alt || (includeInsert && p.added)) return true;
  for (let q = p; q.parent; q = q.parent) {
    if (q.parent.anchors.some(a => a.kind === 'ctrl' && (a.del || (includeInsert && a.ins)) && a.start < q.start && q.end <= a.end)) return true;
  }
  return false;
}
function editableCodeHost(p) {
  if (trackedHost(p, true) || isMemoBody(p)) throw fail(`이 안 문단은 변경 추적 또는 메모에 속합니다(${p.ref ?? '자리 모름'}). 적용할 본문을 다시 확인하세요`, 'OVERLAP');
}
function protectTrackedCode(entry, removeContent) {
  if (entry.a.ins || entry.a.del || entry.end?.ins || (removeContent && /<hp:(?:(?:insert|delete)(?:Begin|End)\b|fieldBegin\b[^>]*\btype="MEMO")/.test(entry.xml)))
    throw fail(`이 부호(${entry.label})에 처리하지 않은 변경 추적 또는 메모가 있습니다`, 'OVERLAP');
}
/** 문단이 직접 가진 조판 부호(차례대로 — 부호 주소 '#c<k>' 의 k) → [{ k, kind, label, props, a, end?, pos, xml }] */
export function paragraphCodeList(doc, sec, p) {
  // [hwpx-cowork] 2026-12-04 부호가 없는 일반 문단은 토큰·범위 목록을 만들지 않는다.
  if (!p.anchors.length) return [];
  const out = []; let fin = null;
  const posOf = (a) => { if (!fin) { fin = [0]; for (const c of p.chars) fin.push(fin[fin.length - 1] + (c.del ? 0 : 1)); } return fin[Math.min(a.pos, fin.length - 1)]; };
  // [hwpx-cowork] 2026-12-04 같은 포장의 이웃 부호를 고쳐도 대상 부호의 지문은 그대로다.
  const push = (a, kind, props = {}, label = null, extra = {}) => out.push({ k: out.length, kind, props, label: label || KIND_KO[kind], a, pos: posOf(a),
    xml: a.elementEnd == null ? sec.xml.slice(a.start, a.end) : '<hp:ctrl>' + sec.xml.slice(a.innerStart, a.elementEnd) + '</hp:ctrl>', ...extra });
  const kids = (a) => p.children.filter(c => !c.hidden && !c.alt && c.start >= a.innerStart && c.end <= a.elementEnd);
  const anchors = [...controlChildren(sec, p)];
  let fieldEnds, chars;
  for (const a of anchors) {
    if (a.del) continue;
    if (a.kind === 'inline' && a.name === 'hp:titleMark') { const ig = a.attrs?.get('ignore') ?? '1'; push(a, 'title_mark', { exclude: ig === '0' }, ig === '0' ? '차례 숨김' : '제목 차례 표시'); continue; }
    if (a.kind !== 'ctrl') continue;
    if (a.name === 'hp:secPr') { if (!p.parent) push(a, 'section', {}, '구역 정의'); continue; }
    if (a.name === 'hp:dutmal' || a.name === 'hp:compose') { push(a, a.name === 'hp:dutmal' ? 'dutmal' : 'compose'); continue; }
    if (a.name !== 'hp:ctrl' || !a.inner) continue;
    const at = (k) => a.innerAttrs?.get(k) ?? null;
    const inner = sec.xml.slice(a.innerStart, a.elementEnd);
    switch (a.inner) {
      case 'hp:newNum': push(a, 'new_number', { num_type: at('numType'), num: Number(at('num')) }, `새 번호(${NUM_TYPE_KO[at('numType')] || at('numType')} ${at('num')})`); break;
      case 'hp:autoNum': { const fmt = attrOfTag(/<hp:autoNumFormat\b[^>]*>/.exec(inner)?.[0], 'type'); push(a, 'auto_number', { num_type: at('numType'), format: fmt }, `번호 넣기(${NUM_TYPE_KO[at('numType')] || at('numType')}${fmt && fmt !== 'DIGIT' ? ` · ${fmt}` : ''})`); break; }
      case 'hp:pageNum': push(a, 'page_number', { position: at('pos'), format: at('formatType'), side_char: at('sideChar') ?? '' }, `쪽 번호 위치(${POS_KO[at('pos')] || at('pos')} · ${at('formatType')}${at('sideChar') ? ` · 줄표 '${at('sideChar')}'` : ''})`); break;
      case 'hp:pageHiding': { const hide = HIDE_ITEMS.filter((k) => at(HIDE_ATTR[k]) === '1'); push(a, 'page_hiding', { hide }, `감추기(${hide.join(', ') || '없음'})`); break; }
      case 'hp:bookmark': push(a, 'bookmark', { name: at('name') }, `책갈피(${at('name')})`); break;
      case 'hp:pageNumCtrl': push(a, 'page_start', { on: at('pageStartsOn') }, `홀짝 쪽 시작(${at('pageStartsOn')})`); break;
      case 'hp:indexmark': push(a, 'index_mark'); break;
      case 'hp:hiddenComment': push(a, 'hidden_comment', {}, null, { text: kids(a).map((c) => Section.text(c, 'final')).join('\n'), refs: kids(a).map((c) => c.ref) }); break;
      case 'hp:colPr': {
        const sectionCol = p.anchors.some((b) => b.kind === 'ctrl' && b.name === 'hp:secPr' && b.start < a.start);
        const line = /<hp:colLine\b/.test(inner);
        push(a, 'columns', { count: Number(at('colCount')), type: at('type'), gap_mm: Math.round(Number(at('sameGap') || 0) / MM * 10) / 10, line, layout: at('layout') },
          `${sectionCol ? '구역 ' : ''}단 정의(${at('colCount')}단 · ${at('type')}${line ? ' · 구분선' : ''})`, { sectionCol });
        break;
      }
      case 'hp:header': case 'hp:footer': {
        const ch = kids(a);
        push(a, a.inner === 'hp:header' ? 'header' : 'footer', { apply_to: at('applyPageType') }, `${a.inner === 'hp:header' ? '머리말' : '꼬리말'}(${SIDE_KO[at('applyPageType')] || at('applyPageType')})`,
          { text: ch.map((c) => Section.text(c, 'final')).join('\n'), refs: ch.map((c) => c.ref) });
        break;
      }
      case 'hp:footNote': case 'hp:endNote': {
        const ch = kids(a); const note = a.inner === 'hp:footNote' ? 'footnote' : 'endnote';
        push(a, note, {}, `${KIND_KO[note]} ${at('number') ?? ''}`.trim(), { text: ch.map((c) => Section.text(c, 'final')).join('\n').replace(/^ /, ''), refs: ch.map((c) => c.ref) });
        break;
      }
      case 'hp:fieldBegin': {
        const type = at('type') || '';
        if (type === 'MEMO') break;
        const id = at('id');
        // [hwpx-cowork] 2026-12-04 필드가 많은 문단의 끝 표지·글자열은 문단당 한 번만 읽는다.
        fieldEnds ??= new Map(anchors.filter(b => !b.del && b.inner === 'hp:fieldEnd').map(b => [b.innerAttrs.get('beginIDRef'), b]));
        const endA = fieldEnds.get(id);
        if (endA) chars ??= Section.visibleChars(p, 'final');
        const covered = endA ? chars.slice(posOf(a), posOf(endA)).map(c => c.ch).join('') : null;
        if (type === 'HYPERLINK') {
          const url = decodeEntities(/<hp:stringParam name="Path"[^>]*>([\s\S]*?)<\/hp:stringParam>/.exec(inner)?.[1] ?? (/<hp:stringParam name="Command"[^>]*>([^;<]*)/.exec(inner)?.[1] ?? ''));
          push(a, 'hyperlink', { url }, `하이퍼링크(${url})`, { text: covered, end: endA, fieldId: id });
        } else if (type === 'BOOKMARK') push(a, 'bookmark', { name: at('name') }, `책갈피(${at('name')} — 범위)`, { text: covered, end: endA, fieldId: id, range: true });
        else push(a, 'field', { type, name: at('name') || undefined }, `필드(${({ DATE: '날짜 코드', CROSSREF: '상호 참조', TABLEOFCONTENTS: '차례', CLICK_HERE: '누름틀', SUMMERY: '문서 요약', FORMULA: '계산식', USER_INFO: '사용자 정보', PATH: '파일 경로', MAILMERGE: '메일 머지' })[type] || type}${at('name') ? ` ${at('name')}` : ''})`, { text: covered, end: endA, fieldId: id });
        break;
      }
      default: break;
    }
  }
  // 필드 끝은 부호 차례에 넣지 않는다(시작과 한 쌍 — 지우면 둘 다)
  return out;
}

function paragraphsIn(doc, at) {
  if (at == null || at === '*' || at === '') {
    const all = [];
    for (const sec of doc.sections) for (const p of sec.paras) if (!trackedHost(p) && !isMemoBody(p)) all.push({ sec, p });
    return all;
  }
  // [hwpx-cowork] 2026-12-04 문단·칸·범위 목록은 선택한 문단 트리만 방문하고, 겹친 범위는 문서 차례로 한 번만 낸다.
  const list = Array.isArray(at) ? at : [at];
  const keep = new Map();
  const visit = (sec, p) => {
    if (keep.has(p) || trackedHost(p) || isMemoBody(p)) return;
    keep.set(p, { sec, p });
    for (const q of p.children) visit(sec, q);
  };
  for (const raw of list) {
    const s = String(raw).replace(/#.*$/, '');
    let m;
    if ((m = /^s(\d+)$/.exec(s))) {
      const sec = doc.sections[Number(m[1])];
      if (sec) for (const p of sec.bodyParas) visit(sec, p);
      continue;
    }
    if ((m = /^s(\d+)\/p(\d+)\.\.(?:s(\d+)\/)?p(\d+)$/.exec(s))) {
      const a = [Number(m[1]), Number(m[2])]; const b = [Number(m[3] ?? m[1]), Number(m[4])];
      for (let si = a[0]; si <= b[0] && si < doc.sections.length; si++) {
        const sec = doc.sections[si], end = Math.min(sec.bodyParas.length - 1, si === b[0] ? b[1] : Infinity);
        for (let i = si === a[0] ? a[1] : 0; i <= end; i++) visit(sec, sec.bodyParas[i]);
      }
      continue;
    }
    if (!/^s\d+\/p\d+(?:\/[nd]\d+)*$/.test(s)) throw fail(`읽을 범위를 모릅니다: ${raw}('*' · 's1' · 's0/p3' · 's0/p3..p9' · 칸 문단 's0/p3/n2')`, 'BAD_ARGS');
    const { sec, p } = doc.resolve(s);
    visit(sec, p);
  }
  const result = [...keep.values()];
  return list.length > 1 ? result.sort((a,b) => a.sec.index - b.sec.index || a.p.start - b.p.start) : result;
}

/** 문서(또는 범위 at)의 조판 부호 → [{ code, ref, k, kind, label, props, pos, text?, refs?, editable }] (문서 차례) */
export function listCodes(doc, at = null) {
  const out = [];
  for (const { sec, p } of paragraphsIn(doc, at)) for (const e of paragraphCodeList(doc, sec, p)) {
    out.push({ code: `${p.ref}#c${e.k}`, ref: p.ref, k: e.k, kind: e.kind, label: e.label, props: e.props, pos: e.pos, ...(e.text != null ? { text: e.text } : {}), ...(e.refs?.length ? { refs: e.refs } : {}),
      editable: CODE_KINDS.includes(e.kind), deletable: !['section', 'dutmal', 'compose'].includes(e.kind) && !e.sectionCol });
  }
  return out;
}
const clip = (s, n = 40) => { const t = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim()); return t.length > n ? `${t.slice(0, n).join('')}…` : t.join(''); };
/** read(view='codes') 의 줄들 — '[부호 주소] 이름(값) @글자 자리' + 글(머리말·각주·링크 글) */
export function codeLines(doc, at = null) {
  return listCodes(doc, at).map((c) => {
    const bits = [`[${c.code}] ${c.label}`, `@${c.pos}`];
    if (c.text != null && c.text !== '') bits.push(`「${clip(c.text)}」`);
    if (c.refs?.length) bits.push(`안 문단 ${c.refs.length > 2 ? `${c.refs[0]}…${c.refs[c.refs.length - 1]}` : c.refs.join(', ')}`);
    if (c.kind === 'columns' && !c.deletable) bits.push('(구역 단 정의 — update 만)');
    else if (!c.deletable) bits.push(c.kind === 'section' ? '(고치기·지우기 안 됨 — 용지·구역은 paper·section op)' : '(고치기·지우기 안 됨)');
    else if (!c.editable) bits.push('(지우기만)');
    return bits.join(' ');
  });
}

// ───────── 부호 주소 ─────────
const CODE_RE = /^(s\d+\/p\d+(?:\/[nd]\d+)*)#c(\d+)$/;
export const isCodeAddress = (s) => CODE_RE.test(String(s ?? ''));
/** 부호 주소 → { sec, p, entry } */
export function resolveCode(doc, code) {
  const m = CODE_RE.exec(String(code ?? ''));
  if (!m) throw fail(`부호 주소의 꼴이 아닙니다: ${code}(read(view='codes') 의 [s0/p3#c0])`, 'BAD_ARGS');
  const { sec, p } = doc.resolve(m[1]);
  if (trackedHost(p) || isMemoBody(p)) throw fail(`최종본 본문에 없는 부호 주소입니다: ${code}(그 문단은 변경 추적으로 넣거나 지운 글 또는 메모 안입니다 — read(view='codes') 가 보인 주소를 쓰세요)`, 'NO_CODE');
  const list = paragraphCodeList(doc, sec, p);
  const entry = list[Number(m[2])];
  if (!entry) throw fail(`그 문단에 부호 #c${m[2]} 이 없습니다(${m[1]} 의 부호 ${list.length}개 — read(view='codes', at:'${m[1]}'))`, 'NO_CODE');
  return { sec, p, entry, ref: m[1] };
}
/** 부호의 정체(그 문단에서 같은 XML 의 몇째인가) — 한 호출에서 앞 op 가 같은 문단에 부호를 넣거나 지워도 같은 부호를 찾는다 */
export function codeIdentity(doc, code) {
  const { sec, p, entry, ref } = resolveCode(doc, code);
  // [hwpx-cowork] 2026-12-04 같은 XML이 새로 생기거나 지워졌을 때 다른 부호를 대신 고르지 않는다.
  const same = paragraphCodeList(doc, sec, p).filter(e => e.xml === entry.xml);
  return { ref, kind: entry.kind, xml: entry.xml, occ: same.findIndex(e => e.k === entry.k), count: same.length, pos: entry.pos };
}
function findByIdentity(doc, ref, ident) {
  const { sec, p } = doc.resolve(ref);
  const same = paragraphCodeList(doc, sec, p).filter(e => e.xml === ident.xml);
  const hit = same.length === ident.count && (same.length === 1 || same[ident.occ]?.pos === ident.pos) && same[ident.occ];
  if (!hit) throw fail(`고칠 부호를 찾지 못했습니다(${ref} — 앞 op 가 지웠거나 바꿨습니다)`, 'NO_CODE');
  return { sec, p, entry: hit };
}

// ───────── 넣기 ─────────
/**
 * 문단 ref 에 부호 하나를 넣는다. 자리: find(+occurrence) 가 있으면 그 글 앞(side 'before' — 기본)·뒤('after'), 없으면 문단 머리
 * (각주·미주는 find 의 뒤가 기본·없으면 문단 끝, 하이퍼링크는 find 글 둘레, 단 정의는 늘 문단 머리, 제목 차례 표시는 문단 글 머리) → { ref, kind, label }
 */
export function insertCode(doc, ref, spec, onChildrenInserted = null) {
  // [hwpx-cowork] 2026-12-13 문단마다 하나인 부호(단 정의·제목 차례 표시)가 이미 있으면 insert 를 그 부호의 update 로(실험 agency5 e3pdf-cc-2 —
  // 구역 단 정의가 있는 s0/p0 에 {kind:'columns', count:2, type:'NEWSPAPER'} insert 가 CODE_EXISTS 로 실패). 영수증 글이 update 로 한 것을 알린다
  const asUpdate = oneCodeInsert(doc, ref, spec);
  if (asUpdate) return insertAsUpdate(doc, ref, spec, asUpdate);
  validateCodeSpec(spec, 'insert');
  const { sec, p } = doc.resolve(ref);
  editableCodeHost(p);
  const parts = codeParts(doc, spec, { section: sec.index });
  // [hwpx-cowork] 2026-12-20 H1 새 머리말·꼬리말 글은 그 자리에 유효한 같은 쪽 머리말의 꼴로(headerTemplate) — 본보기가 없거나 개체가 든 본보기면 예전 길
  let like = null;
  if ((spec.kind === 'header' || spec.kind === 'footer') && !parts.items?.some((x) => x.runs || x.style)) {
    // [hwpx-cowork] 2026-12-21 S5 표·그림이 든 본보기도 — 개체 번호(id·instid·누름틀 id)를 새로 매겨 옮긴다. 새 머리말 부호(parts.begin)의 id 와도 겹치지 않게 함께 센다
    like = headerTemplate(doc, sec, p, spec, slotLines(spec), parts.begin);
    if (like?.inner != null) { parts.begin = parts.begin.replace(/(<hp:subList\b[^>]*>)[\s\S]*(<\/hp:subList>)/, (m, o, c) => `${o}${like.inner}${c}`); parts.items = Array.from({ length: like.count }, () => ({ runs: null })); }
  }
  const fc = Section.visibleChars(p, 'final');
  const text = Section.text(p, 'final');
  let range = null;
  if (spec.find != null) {
    if (spec.find === '') throw fail(`find 가 비었습니다(${ref}) — 문단 머리면 find 를 빼세요`);
    range = doc.find(ref, spec.find, spec.occurrence || 1);
    if (!range) throw fail(`${ref} 문단에 「${clip(spec.find)}」${(spec.occurrence || 1) > 1 ? ` 의 ${spec.occurrence}번째` : ''} 이(가) 없습니다(지금 글: 「${clip(text, 60)}」)`, 'NO_TEXT');
  }
  const note = spec.kind === 'footnote' || spec.kind === 'endnote';
  const side = spec.side || (note ? 'after' : 'before');
  const offset = range ? (side === 'after' ? range.end : range.start) : note ? fc.length : 0;
  const edits = [];
  if (parts.place === 'head') {
    // [hwpx-cowork] 2026-12-04 단 정의가 묶음의 둘째 자식이어도 중복 생성을 막는다.
    if ([...controlChildren(sec, p)].some(a => !a.del && a.inner === 'hp:colPr')) throw fail(`${ref} 문단에는 이미 단 정의가 있습니다 — 그 부호를 update 로 고칩니다(read(view='codes', at:'${ref}'))`, 'CODE_EXISTS');
    edits.push(runStartEdit(sec, p, parts.begin));
  } else if (parts.place === 'inline') {
    if (p.anchors.some((a) => !a.del && a.kind === 'inline' && a.name === 'hp:titleMark')) throw fail(`${ref} 문단에는 이미 제목 차례 표시가 있습니다 — update 로 고칩니다`, 'CODE_EXISTS');
    edits.push(inlineInsertEdit(sec, p, 0, parts.begin));
  } else if (parts.place === 'range') {
    if (range.start === range.end) throw fail(`링크를 걸 글이 비었습니다(${ref} 「${clip(spec.find)}」)`);
    const point = (o, xml) => (o === fc.length ? ctrlPointAfter(p, p.chars.indexOf(fc.at(-1)), xml) : ctrlPointBefore(p, p.chars.indexOf(fc[o]), xml));
    edits.push(point(range.end, parts.end), point(range.start, parts.begin));
  } else if (range && side === 'after') edits.push(ctrlPointAfter(p, p.chars.indexOf(fc[range.end - 1]), parts.begin));   // find 글 바로 뒤(그 뒤에 있던 부호보다 앞)
  else if (range) edits.push(ctrlPointBefore(p, p.chars.indexOf(fc[range.start]), parts.begin));   // find 글 바로 앞
  else edits.push(ctrlInsertEdit(sec, p, offset, parts.begin));
  // [hwpx-cowork] 2026-12-04 부호를 다른 사람의 미결 변경 안에 쓰면 그 변경의 거절로 부호까지 사라진다.
  for (const edit of edits) {
    const at = edit.pos ?? edit.start;
    let ins = false, del = false;
    for (const a of p.anchors) {
      if (a.start >= at) break;
      if (a.kind !== 'change') continue;
      if (a.name.startsWith('hp:insert')) ins = a.name === 'hp:insertBegin';
      if (a.name.startsWith('hp:delete')) del = a.name === 'hp:deleteBegin';
    }
    if (ins || del) throw fail(`부호를 넣을 자리에 처리하지 않은 변경 추적이 있습니다(${ref}${spec.find != null ? ` 「${clip(spec.find)}」` : ''}) — 그 변경을 먼저 반영·거절하거나 다른 자리에 넣으세요`, 'OVERLAP');
  }
  dropLineseg(p, edits);
  sec.load(applyEdits(sec.xml, edits));
  // 머리말·각주 안 글 일부 서식(runs) — 넣은 안 문단에 글자 모양을 입힌다
  if (parts.items?.some((x) => x.runs)) applyRuns(doc, ref, parts.items, spec.kind, parts.id);
  const sequence = noteSequence(spec);
  if (sequence) renumberNotes(doc, [sequence]);
  // [hwpx-cowork] 2026-12-04 뼈대의 표·부호 영수증은 머리말·주석이 새로 민 안 문단 번호까지 따른다.
  if (onChildrenInserted && parts.items) {
    const pos = edits[0].pos ?? edits[0].start;
    onChildrenInserted(p.children.filter(c => kidKind(c) === 'n' && c.start < pos).length, parts.items.length);
  }
  // [hwpx-cowork] 2026-12-21 S5 본보기에 표·그림이 들었으면 그 사실도 · 본보기를 쓰지 못한 까닭(글 자리 없는 로고 머리말 등)은 영수증 사실 한 줄로
  const likeNote = like?.inner != null ? `꼴은 그 자리에 이어지던 ${KIND_KO[spec.kind]}(${like.from} 의 부호)를 본떴다 — 글 자리만 새 글${like.objects ? '(표·그림은 개체 번호를 새로 매겨 그대로 옮김)' : ''}`
    : like?.skip ? `그 자리에 이어지던 ${KIND_KO[spec.kind]}(${like.from} 의 부호)는 ${like.skip} 본뜨지 않았다 — 새 ${KIND_KO[spec.kind]}은 '머리말' 스타일 문단` : null;
  return { ref, kind: spec.kind, label: `${KIND_KO[spec.kind]} 넣기`, ...(likeNote ? { note: likeNote } : {}) };
}
// [hwpx-cowork] 2026-12-13 문단마다 하나만 두는 부호 — 이미 있는 문단에 넣으라면 그 부호를 넣은 값으로 고친다(e3pdf-cc-2)
const ONE_PER_PARAGRAPH = ['columns', 'title_mark'];
/** insert 명세 → 있는 부호에 줄 update 값(단 정의는 준 값만 — 주지 않은 값은 지금 값 그대로, 제목 차례 표시는 insert 와 같은 기본 exclude:false) */
const oneCodeProps = (spec) => (spec.kind === 'title_mark' ? { exclude: !!spec.exclude } : pick(spec, KIND_PROPS[spec.kind].props));
/** ref 문단에 spec 종류(문단마다 하나)의 부호가 이미 있고 넣은 값이 update 로 맞으면 그 부호 목록 항목, 아니면 null(예전 넣기 길 — 예전 오류 글) */
function oneCodeInsert(doc, ref, spec) {
  if (!ONE_PER_PARAGRAPH.includes(spec?.kind)) return null;
  const { sec, p } = doc.resolve(ref);
  const entry = paragraphCodeList(doc, sec, p).find((e) => e.kind === spec.kind);
  if (!entry) return null;
  try { validateCodeSpec({ ...oneCodeProps(spec), kind: spec.kind }, 'update'); } catch { return null; }
  return entry;
}
function insertAsUpdate(doc, ref, spec, entry) {
  const code = `${ref}#c${entry.k}`, props = oneCodeProps(spec);
  const same = Object.entries(props).every(([k, v]) => (k === 'gap_mm' ? Math.abs(Number(entry.props.gap_mm ?? 0) - Number(v)) < 0.05 : entry.props[k] === v));
  const why = same ? `이 문단에 이미 같은 값의 ${entry.label}이 있어 그대로 두었습니다(문단마다 하나인 부호 — insert 를 그 부호의 update 로 봄)`
    : `이 문단에 이미 ${KIND_KO[spec.kind]}(${code})가 있어 insert 를 그 부호의 update 로 했습니다(문단마다 하나인 부호)`;
  if (!same) updateCode(doc, code, props);
  return { ref, kind: spec.kind, code, asUpdate: true, same, note: why, label: `${KIND_KO[spec.kind]} ${same ? '그대로' : '고치기'} — ${why}` };
}
function applyRuns(doc, ref, items, kind, id) {
  const { sec, p } = doc.resolve(ref);
  const tag = { header: 'hp:header', footer: 'hp:footer', footnote: 'hp:footNote', endnote: 'hp:endNote' }[kind];
  // [hwpx-cowork] 2026-12-04 원래 부호가 같은 종류로 뒤에 있더라도 새 글이 들어간 부호에 서식을 준다.
  const key = kind === 'header' || kind === 'footer' ? 'id' : 'instId';
  const host = paragraphCodeList(doc, sec, p).find(e => e.a.inner === tag && e.a.innerAttrs.get(key) === id);
  if (host?.refs?.length !== items.length) throw fail('서식을 줄 안 문단을 찾을 수 없습니다');
  formattingTransaction(doc, () => items.forEach((x, i) => {
    if (!x.runs) return;
    const start = i === 0 && (kind === 'footnote' || kind === 'endnote') ? 1 : 0;
    applyInsertedFormatting(doc, host.refs[i], start, x.text, { runs: x.runs });
  }));
}
/** 문단 ref 에 부호 여럿(차례대로) → [{ ref, kind, label }] */
export function insertCodes(doc, ref, specs) { return (specs || []).map((spec) => insertCode(doc, ref, spec)); }

// ───────── 머리말·꼬리말 글 자리(꼴은 그 머리말 것) ─────────
// [hwpx-cowork] 2026-12-20 H1 — 머리말·꼬리말의 글 고치기(update {text}·스타일·runs 없는 paragraphs)는 글 자리만 바꾼다(문단 모양·스타일·글자 모양·개체는 그 머리말 것).
// 실제 AI 재시험 18(시행지침 서식): 예시의 홀수 쪽 머리말은 오른쪽 맞춤·오른쪽 여백·흰 9pt 글(paraPr 591·charPr 664~666)로 바탕쪽의 회색 탭 그림 안에
// 찍히는데, 작성 AI 가 예시 범위를 옮기고 fill {op:'code', action:'update', code, text:'Ⅰ. …'} 로 글만 바꾸자 서버가 안 문단을 '머리말' 스타일 새 문단으로
// 다시 써서(paraPr·스타일·글자 모양을 버림) 장 이름이 왼쪽 위 검은 작은 글로 찍히고 탭은 비었다(12-19 2차 평가부터). 수치·꼴은 AI 가 내지 않고 예시에서
// 옮긴다(사용자 규칙) — 본문 fill 과 같은 길로 머리말도 '옮기고 글만 바꾼다'.
//  · 글 자리 = 머리말 안 문단(표 칸·글상자 안 문단 포함) 가운데 개체·부호 없이 글만 든 문단의 글이 있는 것(차례대로). 없으면 글만 든 빈 안 문단 하나.
//  · 줄 i → 자리 i. 줄이 더 많으면 마지막 자리에(본문 쪽 안 문단이면 그 꼴의 문단을 더 · 칸 안이면 줄바꿈), 자리가 더 많으면 남는 안 문단은 지우고(칸 안이면 비움).
//  · 새 글의 글자 모양 = 옛 글과 같은 앞·뒤 글자는 그 글자 것, 바뀐 가운데는 옛 가운데의 같은 차례 글자 것(넘치면 마지막 것).
//  · 자리를 못 집으면(글이 부호·개체와 한 문단에 섞인 머리말 등) null — 예전 길(안 문단을 새로 쓴다).
const visibleKids = (q) => (q.children || []).filter((c) => !c.hidden && !c.alt && !c.memo);
const plainPara = (q) => !q.members && !q.anchors.length && !visibleKids(q).length;
/** 옛 글자들(visibleChars) → 새 글(글자 배열)의 글자 모양 id 들 */
function slotShapes(old, chars, fallback) {
  const o = old.map((c) => c.ch); const id = old.map((c) => String(c.run?.charPr ?? fallback));
  let a = 0; while (a < o.length && a < chars.length && o[a] === chars[a]) a++;
  let b = 0; while (b < o.length - a && b < chars.length - a && o[o.length - 1 - b] === chars[chars.length - 1 - b]) b++;
  const om = o.length - a - b; const nm = chars.length - a - b;
  const out = [];
  for (let i = 0; i < a; i++) out.push(id[i]);
  for (let j = 0; j < nm; j++) out.push(om > 0 ? id[a + Math.min(j, om - 1)] : a > 0 ? id[a - 1] : o.length ? id[a] : fallback);
  for (let j = 0; j < b; j++) out.push(id[o.length - b + j]);
  return out;
}
/** 글 자리 문단 q 의 꼴(여는 태그·글자 모양)로 글 text 를 든 문단 XML(줄 정보는 뺀다 — 글이 바뀌었다) */
function slotParagraphXml(sec, q, text) {
  const openEnd = sec.xml.indexOf('>', q.start) + 1;
  const open = sec.xml.slice(q.start, openEnd).replace(/\s*\/>$/, '>');
  const old = Section.visibleChars(q, 'final');
  const fallback = String(q.runs[0]?.charPr ?? '0');
  const chars = Array.from(String(text ?? ''));
  const ids = slotShapes(old, chars, fallback);
  const tabs = [...sec.xml.slice(q.start, q.end).matchAll(/<hp:tab\b[^>]*\/>/g)].map((m) => m[0]);   // 원래 탭(너비·채움)을 차례대로 다시 쓴다
  const groups = [];
  chars.forEach((ch, i) => { const g = groups.at(-1); if (g && g.id === ids[i]) g.text += ch; else groups.push({ id: ids[i], text: ch }); });
  const tXmlOf = (s) => s.split('\n').map((line) => escapeTextTabs(line, tabs)).join('<hp:lineBreak/>');
  const runs = groups.length ? groups.map((g) => `<hp:run charPrIDRef="${escapeAttr(g.id)}"><hp:t>${tXmlOf(g.text)}</hp:t></hp:run>`).join('')
    : `<hp:run charPrIDRef="${escapeAttr(fallback)}"><hp:t></hp:t></hp:run>`;
  return `${open}${runs}</hp:p>`;
}
/** 머리말·꼬리말 부호 a(문단 p 안)의 글 자리 → { kids(안 문단), slots(글 자리 차례), top(안 문단 집합) } — 자리를 못 집으면 null */
function headerSlots(sec, p, a) {
  const kids = p.children.filter((c) => !c.hidden && !c.alt && !c.memo && c.start >= a.innerStart && c.end <= a.elementEnd);
  const all = []; const walk = (q) => { all.push(q); for (const c of visibleKids(q)) walk(c); };
  kids.forEach(walk);
  let slots = all.filter((q) => plainPara(q) && Section.text(q, 'final') !== '');
  if (!slots.length) { const empty = kids.filter(plainPara); if (empty.length) slots = [empty[0]]; }
  if (!slots.length) return null;
  // 글이 부호·개체와 한 문단에 섞인 안 문단(꼬리말의 탭 + 쪽 번호 + 글 등)이 있으면 그 글은 이 길로 옮기지 못한다 — 예전 길
  if (all.some((q) => !plainPara(q) && Section.visibleChars(q, 'final').some((c) => c.ch.trim() !== ''))) return null;
  return { kids, slots, top: new Set(kids) };
}
/**
 * 머리말·꼬리말 부호 a(문단 p 안)의 글을 lines(글 자리마다 한 줄)로 — 글 자리만 바꾸는 편집들. 자리를 못 집으면 null, 글이 그대로면 [](바꿀 것 없음)
 */
function headerSlotEdits(sec, p, a, lines) {
  const hs = headerSlots(sec, p, a);
  if (!hs) return null;
  const { slots, top } = hs;
  const m = slots.length; const k = lines.length;
  if (k === m && slots.every((q, i) => Section.text(q, 'final') === lines[i])) return [];
  const edits = [];
  slots.forEach((q, i) => {
    if (i < k) {
      const mine = i === m - 1 ? lines.slice(i) : [lines[i]];   // 마지막 자리는 남는 줄을 모두 받는다
      if (mine.length === 1 && Section.text(q, 'final') === mine[0]) return;   // 글이 같은 자리는 그대로(줄 정보까지)
      const xml = top.has(q) ? mine.map((t) => slotParagraphXml(sec, q, t)).join('') : slotParagraphXml(sec, q, mine.join('\n'));
      edits.push({ start: q.start, end: q.end, insert: xml });
    } else edits.push({ start: q.start, end: q.end, insert: top.has(q) ? '' : slotParagraphXml(sec, q, '') });
  });
  return edits;
}
/**
 * [hwpx-cowork] 2026-12-20 H1 문단 p 가 직접 가진 머리말·꼬리말 가운데 글 자리 길로 글을 바꿀 수 있는 것 → [{ k(부호 차례 — '#c<k>'), kind, apply, text(글 자리 글, 자리마다 한 줄) }].
 * 문서 틀의 예시 답변이 영역 첫 넣기의 fill 에 머리말 글 줄({op:'code', action:'update', code, text})을 싣는 데 쓴다 — 그 줄을 그대로 내면 바뀌는 것이 없다(headerSlotEdits 가 [])
 */
export function headerTextSlots(sec, p) {
  const out = [];
  for (const e of paragraphCodeList(null, sec, p)) {
    if (e.kind !== 'header' && e.kind !== 'footer') continue;
    const hs = headerSlots(sec, p, e.a); if (!hs) continue;
    const text = hs.slots.map((q) => Section.text(q, 'final')).join('\n');
    if (!text.trim()) continue;
    out.push({ k: e.k, kind: e.kind, apply: e.props.apply_to ?? 'BOTH', text });
  }
  return out;
}
/**
 * [hwpx-cowork] 2026-12-20 H1 — 새 머리말·꼬리말(insert {text} 또는 스타일·runs 없는 paragraphs)의 본보기: 그 자리에 유효한 같은 종류·같은 적용 쪽의 머리말(문서에서 하나로 정해진다).
 * 본보기 안이 모두 글만 든 문단(개체·표·부호 없음 — 번호(id)를 새로 매길 것이 없다)이면 그 안 문단의 꼴로 글 자리만 바꾼 안 XML 과 안 문단 수, 아니면 null(예전 길 — '머리말' 스타일 새 문단).
 * 기관 서식 문서에서는 앞 영역에서 옮긴 예시 머리말이 본보기가 된다 — AI 가 새 장의 머리말을 넣기로 써도 예시의 탭 자리 꼴을 입는다(실제 AI 재시험 18)
 * [hwpx-cowork] 2026-12-21 S5 — 표·그림·도형(·글 없는 부호)이 든 본보기도 옮긴다: 같은 문서 안에서 옮기므로 그림 파일(binaryItemIDRef)은 같은 항목을
 *  그대로 가리키고(그 항목이 문서에 있을 때만 — 엔진은 아무도 안 쓰는 그림 파일만 거둔다: removeUnusedBinary), 개체 id·instid·누름틀 id 는 문서 전체(+ reserve)와
 *  겹치지 않게 새로 매긴다(engine/doc.js reidentifyImportedContent — 예시 범위 넣기와 같은 길). 차트(차트 부분 파일)·OLE·메모·책갈피(이름이 겹친다)·
 *  처리하지 않은 변경 추적이 든 본보기는 옮기지 않는다(예전 길 + 영수증 까닭). 글 자리가 없는 본보기(표·그림만 — 12-18 샘플 19-2·19-3·30-2 의 로고 머리말)는
 *  새 글이 비었을 때만 통째로 옮기고, 글을 주면 놓을 자리를 지어내지 않고 예전 길 + 까닭(skip).
 * → { inner, count(안 문단 수 — 맨 바깥만), from, objects } | { skip(까닭 글), from } | null(본보기 없음 — 예전 길, 까닭 없음)
 */
const HEADER_COPY_BLOCK = [
  [/\bchartIDRef=/, '차트가 들어'],
  [/<hp:ole\b/, 'OLE 개체가 들어'],
  [/<hp:fieldBegin\b[^>]*\btype="(?:MEMO|BOOKMARK)"|<hp:bookmark\b/, '메모·책갈피가 들어'],
  [/<hp:(?:insert|delete)Begin\b/, '처리하지 않은 변경 추적이 들어'],
];
/** 맨 바깥 안 문단 수(표 칸 안 문단은 세지 않는다 — /nK 번호는 부호 바로 안 문단만 센다) */
function topParagraphCount(inner) {
  let depth = 0; let n = 0;
  for (const m of inner.matchAll(/<hp:p\b[^>]*?(\/?)>|<\/hp:p>/g)) {
    if (m[0].startsWith('</')) depth -= 1;
    else { if (depth === 0) n += 1; if (!m[1]) depth += 1; }
  }
  return n;
}
/** 옮긴 머리말 안 XML 의 개체·누름틀 번호를 문서(+ reserve — 아직 문서에 없는 새 부호 XML)와 겹치지 않게 새로.
 *  번호는 2^31 아래에서(한/글 id 처럼 — 위 freshNumbers 와 같은 셈): 한/글 2022 는 2^31 이상인 개체 id 를 열 때 제 번호로 바꿔 저장한다(12-21 숨은 한/글
 *  실측 — 샘플 19-3 원본의 사각형 id 2147526548 도, 이 길의 예전 판이 매긴 표 id 2942318853 도 다시 저장하면 2^31 아래 번호). 아래 번호의 맨 큰 것 다음 하나는
 *  비워 둔다(쪽 구성 op header 는 새 머리말 id 를 '문서의 맨 큰 id + 1' 로 매긴다 — engine/page-layout.js). 새 번호가 문서의 번호와 겹치면(2^31 바로 아래까지 찬
 *  문서) 문서 전체 번호로 다시(reidentifyImportedContent 의 셈 그대로) */
function renumberCopied(doc, inner, reserve = '') {
  const target = doc.sections.map((s) => s.xml).join('') + reserve;
  const taken = new Set(); let top = 0;
  for (const m of target.matchAll(/\s(?:id|instid|instId|beginIDRef)="(\d{1,10})"/g)) { const n = Number(m[1]); taken.add(n); if (n < 2 ** 31 - 1 && n > top) top = n; }
  const below = [...taken].filter((n) => n < 2 ** 31 - 1).map((n) => ` id="${n}"`).join('');
  const out = reidentifyImportedContent(inner, `${below} id="${top + 1}"`);
  const fresh = [...out.matchAll(/<hp:(?:tbl|pic|rect|line|ellipse|arc|polygon|curve|connectLine|container|equation|chart|ole|textart|fieldBegin)\b[^>]*>/g)]
    .flatMap((m) => [...m[0].matchAll(/\s(?:id|instid)="(\d+)"/g)].map((x) => Number(x[1])));
  if (fresh.every((n) => n < 2 ** 31 - 1 && !taken.has(n))) return out;
  let all = top; for (const n of taken) if (n <= 4294967295 && n > all) all = n;
  return reidentifyImportedContent(inner, `${target} id="${all + 1}"`);
}
function headerTemplate(doc, sec, p, spec, lines, reserve = '') {
  if (!lines) return null;
  let host = p; while (host.parent) host = host.parent;
  const want = `hp:${spec.kind}|${spec.apply_to || 'BOTH'}`;
  const t = effectivePageCodes(doc, sec.index, host.body ?? 0).get(want);
  if (!t) return null;
  const from = `${t.owner.ref}`;
  const x = t.sec.xml;
  const open = x.indexOf('>', x.indexOf('<hp:subList', t.anchor.innerStart)) + 1;
  const close = x.lastIndexOf('</hp:subList>', t.anchor.elementEnd);
  const whole = x.slice(open, close);
  const kids = t.owner.children.filter((c) => !c.hidden && !c.alt && !c.memo && c.start >= t.anchor.innerStart && c.end <= t.anchor.elementEnd);
  const objects = !kids.every(plainPara);   // 개체·표·부호가 든 본보기 — 번호를 새로 매겨 옮긴다
  if (objects) {
    const block = HEADER_COPY_BLOCK.find(([re]) => re.test(whole));
    if (block) return { skip: `${block[1]}`, from };
    for (const m of whole.matchAll(/\bbinaryItemIDRef="([^"]+)"/g)) if (!doc.binaryItem(m[1])) return { skip: `그림 파일(${m[1]})이 문서에 없어`, from };
  }
  const hs = headerSlots(t.sec, t.owner, t.anchor);
  let inner;
  if (hs) {
    const edits = headerSlotEdits(t.sec, t.owner, t.anchor, lines);
    if (!edits) return null;
    inner = whole;
    for (const e of [...edits].sort((a, b) => b.start - a.start)) inner = inner.slice(0, e.start - open) + e.insert + inner.slice(e.end - open);
  } else {
    if (!objects) return null;
    // 글 자리를 집지 못한 본보기 — 글이 없는(표·그림만) 꼴이면 새 글이 빌 때만 통째로, 아니면 까닭만(놓을 자리를 지어내지 않는다)
    const all = []; const walk = (q) => { all.push(q); for (const c of visibleKids(q)) walk(c); };
    kids.forEach(walk);
    const textless = all.every((q) => Section.visibleChars(q, 'final').every((c) => c.ch.trim() === ''));
    if (!textless) return { skip: '글이 표·그림·부호와 한 문단에 섞여 글 자리를 집지 못해', from };
    if (lines.some((l) => l !== '')) return { skip: '글 자리 없이 표·그림만 들어(새 글을 놓을 자리가 없어)', from };
    inner = whole;
  }
  if (objects) inner = renumberCopied(doc, inner, reserve);
  return { inner, count: topParagraphCount(inner), from, objects };
}
/** [hwpx-cowork] 2026-12-20 H1 쪽 구성 op header·footer {text}(구역의 머리말을 새로)도 같은 본보기 — 구역 첫 문단 자리에 유효한 같은 쪽 머리말(engine/page-layout.js). 없으면 null
 *  [hwpx-cowork] 2026-12-21 S5 표·그림이 든 본보기도(번호 새로) — 본보기를 쓰지 못한 까닭(skip)은 여기서 null(쪽 구성 op 는 예전 길) */
export function headerLikeBody(doc, sec, kind, apply, text) {
  const p = sec.bodyParas[0]; if (!p) return null;
  const like = headerTemplate(doc, sec, p, { kind, apply_to: apply }, String(text ?? '').replace(/\r\n?/g, '\n').split('\n'));
  return like?.inner != null ? like : null;
}
/** update 명세 → 안 문단마다 한 줄(글 자리 길로 고칠 수 있을 때만 — 스타일·runs 를 준 paragraphs 는 null) */
function slotLines(spec) {
  if (spec.paragraphs !== undefined) return spec.paragraphs.every((x) => x.style == null && x.runs == null) ? spec.paragraphs.map((x) => String(x.text ?? '')) : null;
  return String(spec.text ?? '').replace(/\r\n?/g, '\n').split('\n');
}

// ───────── 고치기 ─────────
function innerSpan(sec, a) {
  const open = sec.xml.slice(a.innerStart, a.innerEnd);
  if (/\/>$/.test(open)) return { start: a.innerStart, end: a.innerEnd, open };
  return { start: a.innerStart, end: a.elementEnd, open };
}
/** 부호(주소 code)의 값을 바꾼다 → { code, label } */
export function updateCode(doc, code, props, { ident = null, ref: refNow = null } = {}) {
  const found = ident ? findByIdentity(doc, refNow, ident) : resolveCode(doc, code);
  const { sec, p, entry } = found;
  editableCodeHost(p);
  protectTrackedCode(entry, props.text != null || props.paragraphs != null);
  const kind = entry.kind;
  if (!CODE_KINDS.includes(kind)) throw fail(`${entry.label} 은(는) 고칠 수 없습니다`, 'CODE_READONLY');
  const spec = { ...props, kind };
  validateCodeSpec(spec, 'update');
  const a = entry.a; const edits = [];
  const replaceOpen = (vals) => { const span = innerSpan(sec, a); edits.push({ start: a.innerStart, end: a.innerEnd, insert: patchTag(span.open, vals) }); };
  switch (kind) {
    case 'new_number': replaceOpen({ num: spec.num, numType: spec.num_type }); break;
    case 'page_number': replaceOpen({ pos: spec.position, formatType: spec.format, sideChar: spec.side_char }); break;
    case 'page_hiding': { const span = innerSpan(sec, a); edits.push({ start: span.start, end: span.end, insert: hideXml(spec.hide) }); break; }
    case 'bookmark': replaceOpen({ name: spec.name }); break;   // 점 책갈피(hp:bookmark)·범위 책갈피(fieldBegin name) 모두 name 속성
    case 'page_start': replaceOpen({ pageStartsOn: spec.on }); break;
    case 'title_mark': edits.push({ start: a.start, end: a.end, insert: patchTag(sec.xml.slice(a.start, a.end), { ignore: spec.exclude ? 0 : 1 }) }); break;
    case 'auto_number': {
      const span = innerSpan(sec, a); let x = sec.xml.slice(span.start, span.end);
      if (spec.num_type) x = x.replace(/^<hp:autoNum\b[^>]*>/, (t) => patchTag(t, { numType: spec.num_type }));
      // [hwpx-cowork] 2026-12-04 생략된 자동 번호 모양도 요청하면 실제 자식 요소를 만든다.
      if (spec.format) {
        if (/<hp:autoNumFormat\b/.test(x)) x = x.replace(/<hp:autoNumFormat\b[^>]*>/, t => patchTag(t, { type: spec.format }));
        else x = x.replace(/(?:\/>|<\/hp:autoNum>)$/, end => (end === '/>' ? '>' : '') + formatTag(spec.format) + '</hp:autoNum>');
      }
      edits.push({ start: span.start, end: span.end, insert: x });
      break;
    }
    case 'columns': {
      // [hwpx-cowork] 2026-12-04 지정한 값만 바꿔서 비균등 단 너비·구분선 서식·원래 간격 단위를 보존한다.
      const span = innerSpan(sec, a);
      if (a.innerAttrs.get('sameSz') === '0' && ((spec.count != null && spec.count !== entry.props.count) || spec.gap_mm != null))
        throw fail(`너비가 다른 단의 개수·개별 간격은 이 op로 정할 수 없습니다 — ${code}: 지금 ${entry.props.count}단(너비가 다름), 받은 count ${spec.count ?? '없음'}·gap_mm ${spec.gap_mm ?? '없음'}`);
      const gap = spec.gap_mm != null ? mmUnits(spec.gap_mm) : entry.props.count === 1 && spec.count > 1 ? mmUnits(8) : undefined;
      const open = patchTag(span.open, { colCount: spec.count, type: spec.type, layout: spec.layout, sameGap: gap });
      let xml = open + sec.xml.slice(a.innerEnd, span.end);
      if (spec.line === false) xml = xml.replace(/<hp:colLine\b[^>]*\/>/, '');
      if (spec.line === true && !entry.props.line) xml = xml.replace(/(?:\/>|<\/hp:colPr>)$/, end =>
        (end === '/>' ? '>' : '') + '<hp:colLine type="SOLID" width="0.12 mm" color="#000000"/></hp:colPr>');
      edits.push({ start: span.start, end: span.end, insert: xml });
      break;
    }
    // [hwpx-cowork] 2026-12-04 URL 속 달러 기호도 사용자 글 그대로 쓴다(replace 치환 토큰으로 해석하지 않는다).
    case 'hyperlink': { const span = innerSpan(sec, a); const x = sec.xml.slice(span.start, span.end).replace(/<hp:parameters\b[\s\S]*?<\/hp:parameters>/, () => hyperlinkParams(spec.url)); edits.push({ start: span.start, end: span.end, insert: x }); break; }
    case 'header': case 'footer': case 'footnote': case 'endnote': {
      const span = innerSpan(sec, a); let x = sec.xml.slice(span.start, span.end);
      if (spec.apply_to) x = x.replace(/^<hp:(?:header|footer)\b[^>]*>/, (t) => patchTag(t, { applyPageType: spec.apply_to }));
      if (spec.text !== undefined || spec.paragraphs !== undefined) {
        const note = kind === 'footnote' || kind === 'endnote';
        // [hwpx-cowork] 2026-12-20 H1 머리말·꼬리말은 글 자리만 바꾼다(꼴은 그 머리말 것 — headerSlotEdits). 자리를 못 집으면 아래 예전 길
        const lines = note ? null : slotLines(spec);
        const slot = lines ? headerSlotEdits(sec, p, a, lines) : null;
        if (slot) {
          const own = [];
          if (spec.apply_to) { const openEnd = sec.xml.indexOf('>', a.innerStart) + 1; own.push({ start: a.innerStart, end: openEnd, insert: patchTag(sec.xml.slice(a.innerStart, openEnd), { applyPageType: spec.apply_to }) }); }
          own.push(...slot);
          if (!own.length) return { code, label: `${entry.label} 고치기` };   // 글·적용 쪽이 그대로 — 바꿀 것 없음(예시 답변의 머리말 fill 줄을 그대로 낸 때)
          dropLineseg(p, own);
          sec.load(applyEdits(sec.xml, own));
          return { code, label: `${entry.label} 고치기` };
        }
        const items = paraItems(spec, [note ? (kind === 'footnote' ? '각주' : '미주') : '머리말']);
        const lead = note ? (/<hp:ctrl><hp:autoNum\b[\s\S]*?<\/hp:ctrl>/.exec(x)?.[0] || '') : '';
        const body = items.map((it, i) => paragraphXml(doc, it, i || !note ? {} : { lead, prefix: ' ' })).join('');
        x = x.replace(/(<hp:subList\b[^>]*>)[\s\S]*(<\/hp:subList>)/, (m, o, c) => `${o}${body}${c}`);
        edits.push({ start: span.start, end: span.end, insert: x });
        dropLineseg(p, edits);
        sec.load(applyEdits(sec.xml, edits));
        if (items.some((it) => it.runs)) applyRuns(doc, p.ref, items, kind, a.innerAttrs.get(note ? 'instId' : 'id'));
        return { code, label: `${entry.label} 고치기` };
      }
      edits.push({ start: span.start, end: span.end, insert: x });
      break;
    }
    default: throw fail(`${entry.label} 은(는) 고칠 수 없습니다`, 'CODE_READONLY');
  }
  dropLineseg(p, edits);
  sec.load(applyEdits(sec.xml, edits));
  if (kind === 'new_number') renumberNotes(doc, [noteSequence({ kind, ...entry.props }), noteSequence(spec)]);
  return { code, label: `${entry.label} 고치기` };
}

// ───────── 지우기 ─────────
/** 부호를 지운다(하이퍼링크·책갈피 범위·필드는 시작·끝 두 부호 — 글은 남는다) → { code, label } */
export function deleteCode(doc, code, { ident = null, ref: refNow = null } = {}) {
  const { sec, p, entry } = ident ? findByIdentity(doc, refNow, ident) : resolveCode(doc, code);
  editableCodeHost(p);
  protectTrackedCode(entry, true);
  if (['section', 'dutmal', 'compose'].includes(entry.kind) || entry.sectionCol) throw fail(`${entry.label} 은(는) 지울 수 없습니다${entry.kind === 'section' ? ' — 구역 합치기는 merge_section' : entry.sectionCol ? ' — 구역의 단 정의는 update(count:1 = 한 단)로 고칩니다' : ''}`, 'CODE_READONLY');
  const a = entry.a;
  const edits = [];
  if (a.kind === 'inline') edits.push({ start: a.start, end: a.end, insert: '' });
  else edits.push(codeRemoveEdit(sec.xml, a));
  if (entry.fieldId != null) {
    // [hwpx-cowork] 2026-12-04 여러 문단에 걸친 필드는 짝과 추적 상태를 먼저 검사한 뒤 구역을 한 번에 고친다.
    let endA = entry.end;
    if (!endA) {
      for (const q of sec.paras) {
        if (q.start < p.end || q.parent !== p.parent) continue;
        for (const e of controlChildren(sec, q)) {
          if (e.inner !== 'hp:fieldEnd' || e.innerAttrs.get('beginIDRef') !== entry.fieldId) continue;
          editableCodeHost(q);
          if (e.ins || e.del) throw fail(`필드 끝에 처리하지 않은 변경 추적이 있습니다(${entry.label} — 끝 표지 문단 ${q.ref})`, 'OVERLAP');
          if (endA) throw fail(`이 필드(${entry.label})의 끝 표지가 여러 개여서 구별할 수 없습니다(${q.ref})`);
          endA = e; dropLineseg(q, edits);
        }
      }
      if (!endA) throw fail(`이 필드(${entry.label} — ${code})와 짝을 이루는 끝 표지가 없습니다`);
    }
    // [hwpx-cowork] 2026-12-04 빈 범위의 시작·끝만 같은 포장 안에 있으면 포장도 함께 걷는다.
    if (endA && endA.start === a.start && [...controlChildren(sec, p)].filter(c => c.start === a.start).length === 2)
      edits.splice(0, 1, { start: a.start, end: a.end, insert: '' });
    else edits.push(codeRemoveEdit(sec.xml, endA));
  }
  dropLineseg(p, edits);
  sec.load(applyEdits(sec.xml, edits));
  const sequence = noteSequence({ kind: entry.kind, ...entry.props });
  if (sequence) renumberNotes(doc, [sequence]);
  return { code, label: `${entry.label} 지우기` };
}

// ───────── 각주·미주 번호 캐시 ─────────
// [hwpx-cowork] 2026-12-04 주석 자체 이외에 번호를 다시 시작하는 부호의 생성·변경·삭제도 번호 캐시를 바꾼다.
const noteSequence = spec => spec.kind === 'footnote' || spec.kind === 'endnote' ? spec.kind.toUpperCase() : spec.kind === 'new_number' ? spec.num_type : null;
/**
 * 각주·미주의 number 속성과 안 자동 번호 num(한/글·rhwp 가 열 때 다시 매기는 캐시)을 문서 차례로 다시 적는다 — 넣거나 지운 뒤 다음 번호가 맞게.
 * 구역 각주 모양 numbering(CONTINUOUS — 이어서 · ON_SECTION — 구역마다 newNum 부터)과 새 번호 부호(numType FOOTNOTE·ENDNOTE)를 따른다. 쪽마다(ON_PAGE)는 이어서로 센다(쪽은 조판 뒤에 안다).
 * 값이 같은 것은 건드리지 않는다
 */
export function renumberNotes(doc, sequences = ['FOOTNOTE', 'ENDNOTE']) {
  for (const [tag, numType, prTag] of [['footNote', 'FOOTNOTE', 'footNotePr'], ['endNote', 'ENDNOTE', 'endNotePr']]) {
    // [hwpx-cowork] 2026-12-04 다른 종류 주석의 한/글 저장 번호(특히 쪽마다 매긴 번호)는 그대로 둔다.
    if (!sequences.includes(numType)) continue;
    let n = null;
    for (const sec of doc.sections) {
      const pr = /<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(sec.xml)?.[0] || '';
      const numbering = /<hp:numbering\b[^>]*>/.exec(new RegExp(`<hp:${prTag}\\b[\\s\\S]*?</hp:${prTag}>`).exec(pr)?.[0] || '')?.[0] || '';
      const start = Number(attrOfTag(numbering, 'newNum') ?? 1);
      if (n == null || attrOfTag(numbering, 'type') === 'ON_SECTION') n = start;
      const edits = [];
      // [hwpx-cowork] 2026-12-04 삭제 추적 속 주석·새 번호는 최종본의 번호를 바꾸지 않는다.
      const anchors = [];
      for (const p of sec.paras) if (!trackedHost(p) && !isMemoBody(p)) {
        for (const a of controlChildren(sec, p)) if (!a.del && (a.inner === 'hp:' + tag || (a.inner === 'hp:newNum' && a.innerAttrs.get('numType') === numType))) anchors.push(a);
      }
      for (const a of anchors.sort((x, y) => x.innerStart - y.innerStart)) {
        if (a.inner === 'hp:newNum') { n = Number(a.innerAttrs.get('num') ?? 1); continue; }
        const want = String(n++);
        if (a.innerAttrs.get('number') !== want) edits.push({ start: a.innerStart, end: a.innerEnd, insert: patchTag(sec.xml.slice(a.innerStart, a.innerEnd), { number: want }) });
        const auto = new RegExp(`<hp:autoNum\\b[^>]*numType="${numType}"[^>]*>`).exec(sec.xml.slice(a.innerEnd, a.elementEnd));
        if (auto && attrOfTag(auto[0], 'num') !== want) { const at = a.innerEnd + auto.index; edits.push({ start: at, end: at + auto[0].length, insert: patchTag(auto[0], { num: want }) }); }
      }
      if (edits.length) sec.load(applyEdits(sec.xml, edits));
    }
  }
}

// ───────── op ─────────
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));
/**
 * [hwpx-cowork] 2026-12-14 update·delete 가 code(부호 주소) 없이 at(문단) + kind 를 준 꼴 — 그 문단에 그 종류의 부호가 하나뿐이면 그 부호 주소를 돌려준다(받아 맞추기).
 * 실제 AI 검증(Codex): 예시 범위를 넣으며 그 문단의 쪽 번호 부호를 빼려고 {op:'code', action:'delete', at:'s1/p1', kind:'page_number'} 를 냈고 'code 가 필요합니다'로 거절됐다.
 * 둘 이상이거나 없으면 그 문단의 부호 주소를 실은 오류. code 를 줬거나 at·kind 가 없으면 null(예전 길)
 */
function codeByKind(doc, op) {
  if (op.code != null || op.at == null || op.kind == null || op.find != null || op.side != null || op.occurrence != null) return null;
  const here = listCodes(doc, op.at).filter((c) => c.ref === op.at);
  const hit = here.filter((c) => c.kind === op.kind);
  if (hit.length === 1) return hit[0].code;
  throw fail(hit.length ? `${op.at} 문단에 kind '${op.kind}' 부호가 ${hit.length}개입니다 — code 로 하나를 가리킵니다(${hit.map((c) => c.code).join(' · ')})`
    : `${op.at} 문단에 kind '${op.kind}' 부호가 없습니다 — 그 문단의 부호: ${here.length ? here.map((c) => `${c.code}(${c.kind})`).join(' · ') : '없음'}(read(view='codes'))`, 'NO_CODE');
}
/** op {op:'code', action, kind?, at?, code?, find?, occurrence?, side?, …값} 를 문서에 맞춰 검사한다(바꾸지 않음) — 틀리면 EngineError */
export function checkCodeOp(doc, op) {
  const action = op.action;
  if (action === 'insert') {
    if (op.code != null) throw fail("insert 는 code(부호 주소)가 아니라 at(넣을 문단 주소)을 줍니다");
    if (op.at == null) throw fail("insert 에는 at(넣을 문단 주소 — 's0/p12'·칸 문단 's0/p16/n0')이 필요합니다");
    const spec = { ...pick(op, ['kind', ...PLACE_KEYS, ...ALL_PROPS]) };
    // [hwpx-cowork] 2026-12-13 문단마다 하나인 부호(단 정의·제목 차례 표시)가 이미 있으면 그 부호의 update 로 받는다(e3pdf-cc-2 — applyCodeOp·insertCode 와 같은 판정)
    if (ONE_PER_PARAGRAPH.includes(spec.kind) && CODE_KINDS.includes(spec.kind)) {
      const one = (() => { try { return oneCodeInsert(doc, op.at, spec); } catch { return null; } })();
      if (one) {
        editableCodeHost(doc.resolve(op.at).p);
        protectTrackedCode(one, false);
        return { action, ref: op.at, kind: spec.kind, asUpdate: `${op.at}#c${one.k}` };
      }
    }
    validateCodeSpec(spec, 'insert');
    const { sec, p } = doc.resolve(op.at);
    editableCodeHost(p);
    if (spec.find != null && !doc.find(op.at, spec.find, spec.occurrence || 1)) throw fail(`${op.at} 문단에 「${clip(spec.find)}」 이(가) 없습니다(지금 글: 「${clip(Section.text(p, 'final'), 60)}」)`, 'NO_TEXT');
    if (spec.kind === 'columns' && [...controlChildren(sec, p)].some(a => !a.del && a.inner === 'hp:colPr')) throw fail(`${op.at} 문단에는 이미 단 정의가 있습니다 — 그 부호를 update 로 고칩니다`, 'CODE_EXISTS');
    if (spec.kind === 'title_mark' && p.anchors.some((a) => !a.del && a.kind === 'inline' && a.name === 'hp:titleMark')) throw fail(`${op.at} 문단에는 이미 제목 차례 표시가 있습니다 — update 로 고칩니다`, 'CODE_EXISTS');
    if (spec.style) styleRefs(doc, spec.style);
    for (const [k, x] of (spec.paragraphs || []).entries()) if (x.style) { try { styleRefs(doc, x.style); } catch (e) { throw withWhere(e, `paragraphs[${k}]`); } }   // [hwpx-cowork] 2026-12-11 오류 자리
    return { action, ref: op.at };
  }
  if (action !== 'update' && action !== 'delete') throw fail(`action 은 'insert' · 'update' · 'delete' — 받은 값 ${quote(action)}`);
  const byKind = codeByKind(doc, op);
  if (byKind) { const { at: _at, ...rest } = op; op = { ...rest, code: byKind }; }
  if (op.code == null) throw fail(`${action} 에는 code(부호 주소 — read(view='codes') 의 [s0/p3#c0])가 필요합니다`);
  if (op.at != null || op.find != null || op.side != null || op.occurrence != null) throw fail(`${action} 은 code 만으로 부호를 가리킵니다(at·find·side·occurrence 는 insert 에만)`);
  const { entry, ref } = resolveCode(doc, op.code);
  if (op.kind != null && op.kind !== entry.kind) throw fail(`${op.code} 은(는) ${entry.label}(kind '${entry.kind}')입니다 — kind '${op.kind}' 가 아닙니다(read(view='codes') 로 다시 확인)`, 'CODE_KIND');
  if (action === 'delete') {
    const extra = ALL_PROPS.filter((k) => op[k] !== undefined);
    if (extra.length) throw fail(`delete 는 값(${extra.join(', ')})을 받지 않습니다`);
    if (['section', 'dutmal', 'compose'].includes(entry.kind) || entry.sectionCol) throw fail(`${entry.label} 은(는) 지울 수 없습니다${entry.kind === 'section' ? ' — 구역 합치기는 merge_section' : entry.sectionCol ? ' — 구역의 단 정의는 update(count:1 = 한 단)로 고칩니다' : ''}`, 'CODE_READONLY');
  } else {
    if (!CODE_KINDS.includes(entry.kind)) throw fail(`${entry.label} 은(는) 값을 고칠 수 없습니다(지우기만)`, 'CODE_READONLY');
    validateCodeSpec({ ...pick(op, ALL_PROPS), kind: entry.kind }, 'update');
    for (const [k, x] of (op.paragraphs || []).entries()) if (x.style) { try { styleRefs(doc, x.style); } catch (e) { throw withWhere(e, `paragraphs[${k}]`); } }
  }
  return { action, ref, kind: entry.kind, ...(byKind ? { byKind } : {}) };
}
/**
 * op 하나를 문서에 한다. mapRef(지금 문서 주소로 — 쪽 구성 묶음의 앞 op 가 문단을 옮겼을 때), ident(update·delete 의 부호 정체 — 묶음 처음에 잰 codeIdentity)
 * → { label }
 */
export function applyCodeOp(doc, op, { mapRef = (r) => r, ident = null } = {}) {
  if (op.action === 'insert') {
    const ref = mapRef(op.at);
    const r = insertCode(doc, ref, pick(op, ['kind', ...PLACE_KEYS, ...ALL_PROPS]));
    // [hwpx-cowork] 2026-12-13 이미 있는 부호를 고친 insert(e3pdf-cc-2) — 영수증에 update 로 한 것과 그 부호 주소를 싣는다
    if (r.asUpdate) return { label: `조판 부호 ${r.same ? '그대로' : '고치기'}: ${KIND_KO[op.kind]}${describe(op)} — ${r.code} · ${r.note}`, ref: r.ref, asUpdate: r.code };
    return { label: `조판 부호 넣기: ${KIND_KO[op.kind]}${describe(op)} — ${op.at}${op.find != null ? ` 「${clip(op.find, 20)}」 ${op.side === 'after' || (op.side == null && ['footnote', 'endnote'].includes(op.kind)) ? '뒤' : op.kind === 'hyperlink' ? '둘레' : '앞'}` : ''}${r.note ? ` · ${r.note}` : ''}`, ref: r.ref };
  }
  if (op.code == null) { const byKind = codeByKind(doc, { ...op, at: op.at != null ? mapRef(op.at) : op.at }); if (byKind) { const { at: _at, ...rest } = op; op = { ...rest, code: byKind }; } }   // at + kind 로 가리킨 부호(codeByKind)
  const m = CODE_RE.exec(op.code); const ref = mapRef(m[1]);
  const id = ident || codeIdentity(doc, `${ref}#c${m[2]}`);
  const r = op.action === 'update' ? updateCode(doc, op.code, pick(op, ALL_PROPS), { ident: id, ref }) : deleteCode(doc, op.code, { ident: id, ref });
  return { label: `조판 부호 ${op.action === 'update' ? '고치기' : '지우기'}: ${r.label.replace(/ (고치기|지우기)$/, '')}${op.action === 'update' ? describe(op) : ''} — ${op.code}` };
}
function describe(op) {
  const v = [];
  if (op.num_type) v.push(NUM_TYPE_KO[op.num_type] || op.num_type);
  if (op.num != null) v.push(`${op.num}부터`);
  if (op.position) v.push(POS_KO[op.position] || op.position);
  if (op.format) v.push(op.format);
  if (op.hide) v.push(`감춤 ${op.hide.join(',') || '없음'}`);
  if (op.apply_to) v.push(SIDE_KO[op.apply_to] || op.apply_to);
  if (op.text != null) v.push(`「${clip(op.text, 20)}」`);
  if (op.paragraphs) v.push(`문단 ${op.paragraphs.length}개`);
  if (op.count != null) v.push(`${op.count}단`);
  if (op.name) v.push(op.name);
  if (op.url) v.push(op.url);
  if (op.on) v.push(op.on);
  return v.length ? `(${v.join(' · ')})` : '';
}

// ───────── 부호를 든 새 문단(insert 의 paragraphs[].codes — 숨긴 구조 op insert_coded) ─────────
/**
 * 본문 문단 (si, pi) 뒤에 새 문단들을 넣고 그 문단마다 부호를 넣는다(변경 추적 없이 — 쪽 구성 묶음 제안 하나로 반영·되돌림).
 * items: [{ text?, runs?, style?(이름), format?, codes?:[{kind, …값, find?, occurrence?, side?}] }] → 넣은 문단 수
 */
export function insertCodedParagraphs(doc, si, pi, items) {
  const sec = doc.sections[si];
  if (!sec?.bodyParas[pi]) throw fail(`넣을 자리(s${si}/p${pi})가 본문 문단 범위 밖입니다`, 'NO_PARAGRAPH');
  const model = sec.bodyParas[pi];
  const attr = (k) => attrOfTag(sec.xml.slice(model.start, sec.xml.indexOf('>', model.start) + 1), k);
  const modelRun = Section.lastLiveRun ? (Section.lastLiveRun(model)?.charPr ?? model.runs[0]?.charPr ?? '0') : '0';
  const texts = items.map((it) => it.text ?? (Array.isArray(it.runs) ? it.runs.map((r) => r?.text ?? '').join('') : ''));
  // 스타일을 주지 않은 문단의 꼴 = 기준 문단의 꼴. [hwpx-cowork] 2026-12-25(6) 기준 문단이 제목 스타일이면 본문 스타일로(engine/doc.js _shapeAfterHeading — 보통 넣기와 같은 규칙)
  const plain = doc._shapeAfterHeading(sec, model, { paraPr: attr('paraPrIDRef') || '0', styleId: attr('styleIDRef') || '0', charPr: modelRun });
  const xml = items.map((it, i) => {
    if (it.style != null) { try { return paragraphXml(doc, { text: texts[i], style: it.style }); } catch (e) { throw withWhere(e, `paragraphs[${i}]`); } }   // [hwpx-cowork] 2026-12-11 오류 자리 — 몇째 새 문단·부호인지
    return `<hp:p id="0" paraPrIDRef="${escapeAttr(plain.paraPr)}" styleIDRef="${escapeAttr(plain.styleId)}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${escapeAttr(plain.charPr)}"><hp:t>${tXml(texts[i])}</hp:t></hp:run></hp:p>`;
  }).join('');
  sec.load(sec.xml.slice(0, model.end) + xml + sec.xml.slice(model.end));
  const refs = items.map((_, i) => `s${si}/p${pi + 1 + i}`);
  if (items.some((it) => it.format || it.runs)) formattingTransaction(doc, () => items.forEach((it, i) => { if (it.format || it.runs) { try { applyInsertedFormatting(doc, refs[i], 0, texts[i], { format: it.format, runs: it.runs ?? undefined }); } catch (e) { throw withWhere(e, `paragraphs[${i}]`); } } }));
  items.forEach((it, i) => (it.codes || []).forEach((spec, k) => { try { insertCode(doc, refs[i], spec); } catch (e) { throw withWhere(e, `paragraphs[${i}].codes[${k}] ${spec.kind}`); } }));
  return items.length;
}
