// [hwpx-cowork] 2026-12-10 기관 서식 학습 초안(계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-2 — docs/MCP_REDESIGN_2026-11-16.md §39.2.2).
// 서버가 예시 문서에서 셀 수 있는 것(문단 꼴 묶음·뼈대 후보·표 꼴·작성 관례 근거·칸 자리·안내 문구·개체 관례)을 세어
// 그대로 낼 수 있는 skill_save 인자를 만든다. AI 는 이름·use·뺄 것·톤앤매너를 정해 고쳐 낸다(/서식학습 두 걸음).
// 순수 함수 — 문서 객체만 읽는다(고치지 않는다). 예시 글(내용)은 skill_save 인자·instructions 에 싣지 않는다:
// 후보 목록의 sample(앞머리 24자)·문장 꼴 안내(guide_texts)는 읽기 보기에만. 인자에 드는 글은 짧은 서식 지정(guide_phrases — '(16pt)')과 칸 이름뿐.
// 주소는 skill_save 가 읽는 꼴(server/agency-skill.js exampleDoc — 변경 추적 수락·메모 지운 사본)에서 세야 같은 문단을 가리킨다(server/agency-draft.js).
//
// skillDraft(doc, { name?, label?, source?, findLeftovers? }) → { skill_save | null, candidates, notes }
//   findLeftovers = engine/agency/leftover.js 의 findLeftovers([{ref,text}], {limit}) → [{ref, kind:'placeholder'|'guide', match, index, why}]
//   (서식 점검 §5.3 의 '남은 틀 글' 판정 — 없으면 칸 자리 후보는 누름틀만, 안내 문구 후보는 없음)
import { formattingCatalogReadOnly, styleHeading } from '../formatting.js';
import { Section } from '../section.js';
import { attr } from '../xmlscan.js';
import { paragraphText } from './profile.js';
import { agencyFieldSlot, agencySlotParagraphRefs } from './field-slots.js';
import { listCodes } from '../codes.js';
import { objectConventions } from '../object-conventions.js';
import { blankParagraph, blankShape } from './spacing.js';
import { paragraphLevels } from './frame.js';
import { charBreakParagraphs, charBreakNote, rolePeers } from './style-from.js';   // [hwpx-cowork] 2026-12-19 L10 글자 단위 줄 나눔 알림 · 2026-12-21 S4 학습의 자동 표본
import { fillText, headRowCount } from './head-rows.js';
import { textKind } from './same-look.js';   // 서로 불러오지만(frame.js 는 roleMark 를 쓴다) 둘 다 함수 선언이라 부를 때 풀린다

const ROLE_MAX = 40;          // 역할 스타일(skill_save.styles 는 200 까지 — 초안은 쓰인 꼴 16개, 나머지는 후보 목록) — 표 칸·캡션 자리 몫을 먼저 잡는다
const WRITING_MAX = 12;       // writing_roles(200 까지)
const SAMPLE_REFS = 50;       // writing_roles 한 묶음의 주소(50 까지)
const BLANK_STYLE_MAX = 6;    // 크기별 빈 줄 스타일(역할 16 + 6)
const BLANK_STYLE_MIN = 3;    // 그 크기의 빈 줄이 역할 문단 바로 앞에 온 수
const SKELETON_MAX = 5;
const TABLE_MAX = 8;
const SLOT_MAX = 40;
const GUIDE_MAX = 60;
const COVER_TEXT_MAX = 15;    // 표지로 볼 첫 구역의 글 문단 수 상한(그리고 첫 쪽 안)
const BIGGER = 0.5;           // 본문보다 큰 글(pt)
const NOTE_MARKS = /^(?:※|\*|＊|†)$/u;
const PEERS_LIST_MAX = 200;    // 초안이 적는 peers 항목 수(범위 하나 = 한 항목) — 넘으면 적지 않는다(서버가 근거로 가른다)

/** 주소 목록 → 이어진 본문 문단은 범위로('s0/p11..s0/p12') */
function rangedRefs(refs) {
  const out = []; let run = null;
  const flush = () => { if (!run) return; out.push(run.a === run.b ? `s${run.s}/p${run.a}` : run.b === run.a + 1 ? [`s${run.s}/p${run.a}`, `s${run.s}/p${run.b}`] : `s${run.s}/p${run.a}..s${run.s}/p${run.b}`); run = null; };
  for (const ref of refs) {
    const m = /^s(\d+)\/p(\d+)$/u.exec(ref);
    if (!m) { flush(); out.push(ref); continue; }
    const sec = Number(m[1]); const p = Number(m[2]);
    if (run && run.s === sec && p === run.b + 1) run.b = p; else { flush(); run = { s: sec, a: p, b: p }; }
  }
  flush();
  return out.flat();
}   // 주석·참고 글머리(같은 꼴이어도 늘 따로 역할 — engine/agency/frame.js NOTE_MARK 와 같게)
const HINT_MAX = 30;          // 괄호 안 서식 지정의 글자 수 상한
const HINT_BARE_MAX = 20;     // 괄호 밖 서식 지정('줄간격 170이상으로 기재')의 상한
// 서식 지정 낱말 — 이것이 든 짧은 일치만 guide_phrases 로(문장 꼴 안내 '…를 작성함'은 후보 목록에만)
const FORMAT_STRONG = /\d+(?:\.\d+)?\s*(?:pt|포인트|%|mm|cm|㎜)(?![A-Za-z가-힣])|굵게|진하게|기울임|밑줄|줄\s*간격|글꼴|글자\s*크기|자간|장평|들여\s*쓰기|내어\s*쓰기|명조|고딕|돋움|바탕체|볼드/u;
const FORMAT_WEAK = /가운데|왼쪽|오른쪽|정렬|여백/u;

/** 머리행 수(셈은 head-rows.js — 단위 줄·두 줄 머리글까지). 모든 칸이 머리 칸이면(한/글이 표 전체에 머리 칸을 켠 꼴) 머리 표시를 믿지 않고 0. t = doc._tableIndex 의 표 */
function headRows(doc, sec, t) {
  if (t.cells.every((c) => c.header)) return 0;
  const near = t.cells.filter((c) => c.row < 8);   // 머리행은 앞쪽 몇 줄 — 큰 표를 통째로 읽지 않는다
  return headRowCount(near.map((c) => ({ row: c.row, col: c.col, rowSpan: c.rowSpan || 1, colSpan: c.colSpan || 1, header: !!c.header,
    text: c.row > 4 ? '' : c.paras.map((p) => Section.text(p, 'final')).join(' '), fill: fillText(doc.header, c.attrs?.get('borderFillIDRef')) })), t.rows).rows;
}
// 같은 꼴 표(되풀이 양식의 칸 자리 셈) — 줄·칸 수·병합·머리행
const tableSig = (t, head) => `${t.rows}|${t.cols}|${t.cells.some((c) => c.rowSpan > 1 || c.colSpan > 1) ? 'm' : '-'}|${head}`;
// 글로 친 글머리(engine/agency/profile.js writingObservations 의 셈과 같게 — 숫자는 '1', 한글은 '가' 로 묶는다)
// [hwpx-cowork] 2026-12-14 숫자 글머리는 세 자리까지(engine/agency/spacing.js MARK 와 같게) — '2027. 1.  기관 부서' 같은 날짜 줄을 '1.' 글머리로 읽어
// 학습 초안이 그 줄의 역할을 '글 앞에 '1.' 를 쳐서 쓴다'로 적었다(12-14 운영 실험 예시). 네 자리 넘는 수 뒤의 점은 연도·금액이다
const TYPED = /^(\(?)(\d{1,3}|[가-힣A-Za-zⅠ-Ⅻⅰ-ⅻ])([.)])(?=[\t 　\u2007\u00A0]|$)/u;
export function leadMark(text) {
  const t = String(text ?? '').trimStart();
  const typed = TYPED.exec(t);
  if (typed && (!typed[1] || typed[3] === ')')) {
    return typed[1] + typed[2].replace(/^\d+$/u, '1').replace(/^[가-힣]$/u, '가').replace(/^[A-Z]$/u, 'A').replace(/^[a-z]$/u, 'a').replace(/^[Ⅰ-Ⅻ]$/u, 'Ⅰ').replace(/^[ⅰ-ⅻ]$/u, 'ⅰ') + typed[3];
  }
  const ch = [...t][0] || '';
  return ch && !/[\p{L}\p{N}\p{Ps}\p{Pi}"'「『]/u.test(ch) ? ch : null;   // 기호 하나(□○-◦※*)
}
/**
 * 역할을 가르는 글머리 갈래 — leadMark 에 더해 원 숫자(①②… → '①')·[참고 1] 꼴('[n]')·제1장 꼴('제n')·3-1. 꼴('1-1.')·별표(*·**·*** → '*')를 한 갈래로 본다
 * (2026-12-13 — 공고문의 ① 줄이 글머리 없는 '본문'으로 묶여 앞 공백 수가 다른 줄과 섞였다). 문서 틀(engine/agency/frame.js)과 학습 초안이 같은 갈래를 쓴다
 */
export function roleMark(text) {
  const t = String(text ?? '').trimStart();
  if (/^[①-⑳]/u.test(t)) return '①';
  if (/^\[[^\]\d]{1,6}\s*\d+\]/u.test(t)) return '[n]';
  if (/^제\s*\d+\s*[장절조항]/u.test(t)) return '제n';
  if (/^\d+(?:-\d+)+[.)]?(?=\s|$)/u.test(t)) return '1-1.';
  if (/^\*{1,3}/u.test(t)) return '*';
  return leadMark(t) || '';
}
const clip = (s, n) => [...String(s ?? '')].slice(0, n).join('');
const nameSafe = (s) => String(s ?? '').replace(/[{}<>\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim();
const bare = (s) => String(s ?? '').replace(/[\s\p{P}\p{S}]/gu, '');

/** 문서 이름 → 짧은 제목(확장자·밑줄·괄호 꼬리·날짜·판 표시를 걷고 20자 안 낱말까지). 없으면 '' */
export function shortTitle(label) {
  // [hwpx-cowork] 2026-12-30 올린 파일에 붙은 임시 이름('e37affdd-…')은 제목이 아니다
  let t = String(label ?? '').replace(/\.(hwpx?|skill|pdf|docx?)$/iu, '').replace(/^(?=[0-9a-f-]*[a-f])(?=[0-9a-f-]*\d)[0-9a-f]{8}(?:(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?(?:\s*[-_]+\s*|$)/iu, '').replace(/_+/gu, ' ');
  t = t.replace(/[([{（［【][^)\]}）］】]*[)\]}）］】]/gu, ' ');
  t = t.replace(/(?<!\d)\d{2,4}\s*[.\-/년]\s*\d{1,2}(?:\s*[.\-/월]\s*\d{1,2}\s*일?)?\.?(?!\d)/gu, ' ');
  t = t.replace(/(?<=^|\s)(?:v\d+(?:\.\d+)*|최종본?|수정본?|사본|복사본|copy)(?=\s|$)/giu, ' ');
  t = nameSafe(t);
  let out = '';
  for (const w of t.split(' ').filter(Boolean)) { const next = out ? `${out} ${w}` : w; if ([...next].length > 20) break; out = next; }
  return /[\p{L}]/u.test(out || t) ? out || clip(t, 20) : '';   // 숫자뿐인 이름('2407')은 쓰지 않는다
}

/** 짧은 서식 지정이면 그 글, 아니면 null — 괄호 안 지정('(16pt)'·'(굵게, 가운데)') 또는 글머리·개조식 끝맺음 없는 짧은 지정('줄간격 170이상으로 기재').
 *  본문 문장('○ … 결과 보고서를 작성함')은 서식 낱말이 들어도 지정이 아니다(skill 묶음에 예시 내용이 실리지 않게) */
export function formatHint(match) {
  const t = nameSafe(match);
  const n = [...t].length;
  if (!t || n > HINT_MAX) return null;
  if (/^[(（[［][^()（）]*[)）\]］]$/u.test(t)) return FORMAT_STRONG.test(t) || FORMAT_WEAK.test(t) ? t : null;
  if (n > HINT_BARE_MAX || leadMark(t) || /(?:함|음|임|됨|다)[.。]?$/u.test(t)) return null;
  return FORMAT_STRONG.test(t) ? t : null;
}

/** 표 칸·캡션 문단 자리 · 칸 → 표(꼴 열쇠) */
function placeMaps(doc) {
  const area = new Map(); const cellOf = new Map();
  const index = new Map(); for (const sec of doc.sections) for (const t of doc._tableIndex(sec).tables) index.set(t.key, { sec, t });
  for (const t of doc.tables({ captionParagraphs: true })) {
    const x = index.get(t.key);
    const head = x ? headRows(doc, x.sec, x.t) : 0;
    const sig = tableSig(t, head);
    for (const c of t.cells) for (const r of c.refs) { area.set(r, c.row < head ? 'table_head' : 'table_cell'); cellOf.set(r, { key: t.key, sig, table: t, cell: c }); }
    for (const p of t.caption?.paragraphs ?? []) area.set(p.ref, 'caption');
  }
  for (const f of doc.figures()) if (f.caption?.ref) area.set(f.caption.ref, 'caption');
  return { area, cellOf };
}

/** 역할 후보가 되는 문단(본문·표 칸·캡션 — 글상자·머리말·각주·메모 안 문단은 뺀다) */
function* roleParagraphs(doc, area) {
  for (const sec of doc.sections) {
    const hidden = new Set();
    for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || hidden.has(p.parent) || !Section.visibleParagraph(p)) { hidden.add(p); continue; }
      const where = p.parent ? area.get(p.ref) : 'body';
      if (where) yield { sec, p, where };
    }
  }
}

/**
 * 문단 꼴 묶음 — [자리, 스타일, 문단 모양, 주된 글자 모양] 으로 묶은 뒤(engine/agency/profile.js 의 paragraph_styles 와 같은 열쇠), 눈에 보이는 꼴이 같은 묶음을 하나로 합친다.
 * [hwpx-cowork] 2026-12-13 손으로 서식을 준 문서(공고문 등)는 같은 역할의 문단마다 줄 간격·내어쓰기·자간을 조금씩 달리 줘 정확한 열쇠로는 묶음이 흩어진다
 * (30쪽 공고문: 글 문단 200개가 155 묶음 — 초안의 역할 16개가 같은 '○ 줄'의 변형 몇 개로 채워지고 다른 글머리 꼴은 후보 목록에만 남았다).
 * 합치는 열쇠 = [자리, 스타일, 글로 친 글머리, 앞 공백 수, 글꼴·크기·굵기(주된 글자 모양), 정렬] — 줄 간격·여백·자간 차이는 한 역할의 변형으로 본다.
 * 대표(refs[0] — 역할 스타일을 뜨는 문단)는 가장 흔한 정확한 꼴의 첫 문단. skip 문단은 셈에도 넣지 않는다
 */
function paragraphGroups(doc, area, skip) {
  // [hwpx-cowork] 2026-12-14 같은 꼴 가르기(사용자 지시 — 제목·장 제목·본문·주석이 모두 같은 글꼴·크기·문단 모양이어도 역할은 따로 스타일, 차례는 스타일로 모은다):
  // 정확한 열쇠가 같은 문단을 ① 주석 글머리(※·*)로 ② 글머리 없는 문단은 문서의 첫 글(제목 꼴이면 '제목') ·
  // 제목 꼴 줄(40자 이하·문장 끝 부호 없음 — 뒤에 문장이나 글머리 줄이 오는 것: '장 제목') · 나머지(글)로 더 가른다(engine/agency/same-look.js textKind).
  // 예전에는 꼴만 보아 같은 꼴 예시의 12문단이 '본문' 역할 하나로 묶였다
  const rows = [];
  for (const { sec, p, where } of roleParagraphs(doc, area)) {
    if (skip.has(p.ref)) continue;
    const { text, dominant } = paragraphText(p);
    if (dominant === null || !text.trim()) continue;
    const token = sec.tokens[p.openTok];
    rows.push({ p, where, text, dominant, st: attr(sec.xml, token, 'styleIDRef') ?? '0', pp: attr(sec.xml, token, 'paraPrIDRef') ?? '0', mk: roleMark(text), kind: textKind(text) });
  }
  const body = rows.filter((r) => r.where === 'body');
  // 자동 글머리·번호 문단은 글머리 있는 문단으로 센다(글에 기호가 없어도 — 그 줄은 '제목'·'장 제목' 가르기에 넣지 않는다)
  const autoHead = new Map(); const auto = (pp) => { if (!autoHead.has(pp)) { let h = null; try { h = styleHeading(doc, { paraPrId: pp }); } catch {} autoHead.set(pp, !!h && h.type && h.type !== 'NONE'); } return autoHead.get(pp); };
  for (const r of body) if (!r.mk && auto(r.pp)) r.autoMark = true;
  // 제목 꼴 줄은 앞 공백 없이 왼쪽·가운데·양쪽 정렬로 시작하는 줄만(오른쪽 맞춤 = 날짜·서명 줄, 앞 공백 = 글로 친 글머리 'ㅇ' 같은 항목 줄)
  const alignOf = new Map(formattingCatalogReadOnly(doc).paragraphProperties.map((q) => [String(q.id), q.props?.align || null]));
  body.forEach((r, i) => {
    if (r.mk || r.autoMark || /^[ \t　]/u.test(r.text) || alignOf.get(String(r.pp)) === 'RIGHT') return;
    const next = body[i + 1];
    if (i === 0 && r.kind === 'head') r.sub = 'first';
    else if (r.kind === 'head' && next && (next.mk || next.autoMark || next.kind === 'sentence')) r.sub = 'head';
  });
  const lookOf = (r) => JSON.stringify([r.where, r.st, r.pp, r.dominant]);
  const looks = new Map();
  for (const r of rows) { const k = lookOf(r); if (!looks.has(k)) looks.set(k, []); looks.get(k).push(r); }
  // '제목'·'장 제목' 가르기는 본문 꼴(글머리 없는 본문 문단 가운데 글자가 가장 많은 꼴)에서만 — 제목이 따로 큰·굵은 꼴인 묶음은 가르지 않는다
  const weight = new Map(); for (const r of body) if (!r.mk && !r.autoMark) { const k = lookOf(r); weight.set(k, (weight.get(k) || 0) + [...r.text.trim()].length); }
  const bodyLook = [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  for (const [k, list] of looks) {
    if (k !== bodyLook) for (const r of list) delete r.sub;
    // 다른 글머리(○·1. 등)는 본문 꼴에서 두 번 넘게 쓰일 때만 가른다(본문과 같은 꼴의 번호 제목 '1. 추진 배경') — 다른 꼴에서는 예전대로 묶음의
    // 다수 글머리로 셈한다(꼴마다 글머리로 가르면 실제 공고문에서 역할이 흩어졌다 — 12-14 예시 8개 견줌)
    const marks = new Map(); for (const r of list) if (r.mk) marks.set(r.mk, (marks.get(r.mk) || 0) + 1);
    const own = (mk) => mk && (NOTE_MARKS.test(mk) || (k === bodyLook && (marks.get(mk) || 0) >= 2));
    const plain = list.filter((r) => !own(r.mk));
    // 글머리 없는 문단의 '제목'·'장 제목' 가르기는 같은 꼴에 글(문장) 문단이 함께 있을 때만 — 모두 제목 꼴이면 한 역할
    const mixed = plain.some((r) => !r.sub) && plain.some((r) => r.sub);
    for (const r of list) r.split = own(r.mk) ? `m${r.mk}` : mixed && r.sub ? r.sub : '';
  }
  const exact = new Map();
  for (const { p, where, text, dominant, st, pp, split } of rows) {
    const key = JSON.stringify([where, st, pp, dominant, split]);
    if (!exact.has(key)) exact.set(key, { key, area: where, styleId: st, paraPrId: pp, charPrId: dominant, ...(split ? { split } : {}), refs: [], all: 0, chars: 0, firstText: '', marks: new Map(), leads: new Map() });
    const g = exact.get(key);
    g.all++; g.chars += text.trim().length;
    const mk = roleMark(text); g.marks.set(mk, (g.marks.get(mk) || 0) + 1);
    const lead = /^[ \t　]*/u.exec(text)[0].length; g.leads.set(lead, (g.leads.get(lead) || 0) + 1);
    if (!g.firstText) g.firstText = text.trim();
    g.refs.push(p.ref);
  }
  // [hwpx-cowork] 2026-12-30 글머리 없는 본문 글이 첫 줄 들여쓰기로 뚜렷이 둘로 갈리면(들여 씀 · 들여 쓰지 않음 · 내어 씀) 다른 역할이다 — 예전에는 여백 차이로 보아
  // '첫 줄 10pt 들여쓴 본문'과 '들여쓰지 않은 본문'이 한 역할로 묶였다(클라우드 실험). 갈래마다 문단 셋·묶음의 20% 이상이고 여러 줄에 걸칠 만큼 긴 글(평균 40자)일 때만
  const byIndent = (m) => {
    if (m.area !== 'body' || m.parts.length < 2 || (top(m.marks) ?? '')) return [m];
    const kindOf = (g) => { const v = Number(paras.get(g.paraPrId)?.indentPt) || 0; return v > 3 ? 'in' : v < -3 ? 'out' : 'flat'; };
    const kinds = new Map(); for (const g of m.parts) { const k = kindOf(g); const x = kinds.get(k) || { all: 0, chars: 0, parts: [] }; x.all += g.all; x.chars += g.chars; x.parts.push(g); kinds.set(k, x); }
    const own = [...kinds.values()].filter((x) => x.all >= 3 && x.all >= m.all * 0.2 && x.chars / x.all >= 40);
    if (own.length < 2) return [m];
    const main = own.sort((a, b) => b.all - a.all)[0]; for (const x of kinds.values()) if (!own.includes(x)) { main.parts.push(...x.parts); main.all += x.all; main.chars += x.chars; }   // 적은 갈래는 큰 쪽에
    return own.map((x, i) => { const marks = new Map(); for (const g of x.parts) for (const [k, n] of g.marks) marks.set(k, (marks.get(k) || 0) + n); return { ...m, key: `${m.key}|${i}`, all: x.all, chars: x.chars, parts: x.parts, marks, refs: [] }; });
  };
  // 눈에 보이는 꼴이 같은 묶음 합치기
  const { charProperties, paragraphProperties } = formattingCatalogReadOnly(doc);
  const chars = new Map(charProperties.map((c) => [String(c.id), c.props]));
  const paras = new Map(paragraphProperties.map((q) => [String(q.id), q.props]));
  const top = (m) => [...m].sort((x, y) => y[1] - x[1])[0]?.[0];
  const merged = new Map();
  for (const g of exact.values()) {
    const c = chars.get(g.charPrId) || {}; const q = paras.get(g.paraPrId) || {};
    // 글머리가 고르지 않은 묶음(글머리 없는 본문 등)은 앞 공백으로 가르지 않는다
    const mk = top(g.marks) ?? ''; const sure = mk && (g.marks.get(mk) || 0) / g.all > 0.6;
    const loose = JSON.stringify([g.area, g.styleId, sure ? mk : '', sure ? top(g.leads) ?? 0 : -1, c.font ?? null, c.sizePt ?? null, !!c.bold, q.align ?? null, g.split ?? '']);
    const m = merged.get(loose);
    if (!m) { merged.set(loose, { ...g, key: loose, marks: new Map(g.marks), parts: [g] }); continue; }
    m.parts.push(g); m.all += g.all; m.chars += g.chars;
    for (const [k, n] of g.marks) m.marks.set(k, (m.marks.get(k) || 0) + n);
  }
  return [...merged.values()].flatMap(byIndent).map((m) => {
    const parts = m.parts.slice().sort((x, y) => y.all - x.all);   // 가장 흔한 정확한 꼴이 대표
    const { parts: _parts, leads: _leads, ...rest } = m;
    const leads = new Map(); for (const x of parts) for (const [k, n] of x.leads) leads.set(k, (leads.get(k) || 0) + n);
    return { ...rest, paraPrId: parts[0].paraPrId, charPrId: parts[0].charPrId, firstText: parts[0].firstText, refs: parts.flatMap((x) => x.refs), variants: parts.length, lead: top(leads) ?? 0,
      looks: [...new Set(parts.map((x) => JSON.stringify([x.area, x.styleId, x.paraPrId, x.charPrId])))] };
  });
}

/** 묶음마다 글자·문단 모양 · 글머리 */
function describe(doc, groups) {
  const { styles, charProperties, paragraphProperties } = formattingCatalogReadOnly(doc);
  const styleName = new Map(styles.map((s) => [String(s.id), s.name]));
  const chars = new Map(charProperties.map((c) => [String(c.id), c.props]));
  const paras = new Map(paragraphProperties.map((p) => [String(p.id), p.props]));
  const heads = new Map();
  for (const g of groups) {
    const c = chars.get(g.charPrId) || {};
    const p = paras.get(g.paraPrId) || {};
    if (!heads.has(g.paraPrId)) heads.set(g.paraPrId, styleHeading(doc, { paraPrId: g.paraPrId }));
    // 묶음의 글머리 = 문단 60% 넘게 같은 글로 친 기호
    const [mk, n] = [...g.marks].sort((a, b) => b[1] - a[1])[0] || ['', 0];
    Object.assign(g, { sizePt: Number(c.sizePt) || null, bold: !!c.bold, align: p.align || null, leftPt: Number(p.leftMarginPt) || 0, heading: heads.get(g.paraPrId), styleName: styleName.get(g.styleId) || '',
      mark: mk && n / g.all > 0.6 ? mk : null });
  }
  return groups;
}

/** 역할 이름 붙이기 — 참고(※)·주석(*) → 글머리(자동 글머리·번호 또는 글로 친 기호) = 왼쪽 여백 차례로 n수준 → 남은 꼴 가운데 글이 가장 많은 것 = 본문
 *  → 본문보다 큰 꼴 = 큰 차례로 제목·장 제목… → 나머지는 모양으로. 표 칸·캡션 = 그 자리에서 가장 많은 꼴 하나 */
function nameRoles(groups, levels = null) {
  // 글이 시작하는 자리(pt) = 왼쪽 여백 + 글로 친 앞 공백의 폭(반각 = 글자 크기의 절반) — 앞 공백으로 들여 쓴 문서(공고문 등)의 수준 차례
  const startOf = (g) => (g.leftPt || 0) + (g.lead || 0) * (g.sizePt || 10) * 0.5;
  const body = groups.filter((g) => g.area === 'body');
  const used = new Map();
  const take = (g, role, why) => { const n = (used.get(role) || 0) + 1; used.set(role, n); g.role = n > 1 ? `${role} ${n}` : role; g.why = why; };
  const shape = (g) => `${g.sizePt ?? '?'}pt${g.bold ? ' 굵게' : ''}${g.align === 'CENTER' ? ' 가운데' : g.align === 'RIGHT' ? ' 오른쪽' : ''}`;
  for (const g of body) {
    if (g.mark === '※') take(g, '참고', `'※' 로 시작하는 꼴 · ${shape(g)}(문단 ${g.all}개)`);
    else if (g.mark === '*' || g.mark === '＊') take(g, '주석', `'*' 로 시작하는 꼴 · ${shape(g)}(문단 ${g.all}개)`);
  }
  const headed = body.filter((g) => !g.role && ((g.heading && g.heading.type !== 'NONE') || g.mark))
    .sort((a, b) => (a.heading?.type === 'NUMBER' && b.heading?.type === 'NUMBER' ? (a.heading.level || 1) - (b.heading.level || 1) : 0) || startOf(a) - startOf(b) || (b.sizePt ?? 0) - (a.sizePt ?? 0) || b.all - a.all);
  // [hwpx-cowork] 2026-12-14 이름의 수준 번호 = 문서 틀의 수준(engine/agency/frame.js paragraphLevels — 그 꼴의 문단이 영역 안에서 주로 놓이는 수준, 영역의 제목 꼴은 0수준).
  // 같은 수준의 꼴이 여럿이면 '1수준'·'1수준 2' …(쓰인 문단이 많은 꼴이 먼저). 수준을 모르면(levels 없음) 예전처럼 글머리 꼴의 차례 번호
  const levelOf = (g) => {
    if (!levels?.size) return null;
    const n = new Map();
    for (const ref of g.refs) { const lv = levels.get(ref); if (lv != null) n.set(lv, (n.get(lv) || 0) + 1); }
    return [...n].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0]?.[0] ?? null;
  };
  const known = headed.map(levelOf);
  const byLevel = known.length > 0 && known.every((lv) => lv != null);
  const named = byLevel ? headed.map((g, i) => ({ g, lv: known[i], i })).sort((x, y) => x.lv - y.lv || y.g.all - x.g.all || x.i - y.i) : headed.map((g, i) => ({ g, lv: i + 1, i }));
  for (const { g, lv } of named) {
    const how = g.heading?.type === 'BULLET' ? `자동 글머리 '${g.heading.char || ''}'` : g.heading?.type === 'NUMBER' ? '자동 번호' : `글로 친 글머리 '${g.mark}'`;
    take(g, `${lv}수준`, `${how} · 왼쪽 여백 ${g.leftPt}pt${g.lead ? ` · 앞 공백 ${g.lead}칸` : ''} · ${shape(g)}(문단 ${g.all}개${g.variants > 1 ? ` — 줄 간격·여백만 다른 꼴 ${g.variants}가지` : ''})${byLevel ? ` · 영역 안에서 주로 ${lv}수준${lv === 0 ? '(영역의 제목)' : ''}` : ''}`);
  }
  const free = body.filter((g) => !g.role);
  // [hwpx-cowork] 2026-12-14 같은 꼴에서 가른 제목 꼴 줄(paragraphGroups split) — 문서의 첫 글 = '제목', 뒤에 글이 오는 짧은 줄 = '장 제목'
  for (const g of free) {
    if (g.split === 'first') take(g, '제목', `문서의 첫 글 — 본문과 같은 꼴(${shape(g)})이지만 짧고 문장 끝 부호가 없다`);
    else if (g.split === 'head') take(g, '장 제목', `본문과 같은 꼴(${shape(g)})의 짧은 줄 — 문장 끝 부호가 없고 뒤에 글이 온다(문단 ${g.all}개)`);
  }
  const main = free.filter((g) => !g.role).sort((a, b) => b.chars - a.chars)[0] || null;
  if (main) take(main, '본문', `글머리 없는 꼴 가운데 글이 가장 많다 · ${shape(main)}(문단 ${main.all}개)`);
  const base = main?.sizePt ?? headed.at(-1)?.sizePt ?? null;
  const rest = free.filter((g) => !g.role);
  const big = rest.filter((g) => base != null && g.sizePt != null && g.sizePt > base + BIGGER).sort((a, b) => b.sizePt - a.sizePt);
  const TITLE = ['제목', '장 제목', '절 제목', '소제목'];
  let level = -1; let last = null;   // 크기가 같은 큰 꼴은 같은 이름을 잇는다
  for (const g of big) { if (g.sizePt !== last) { level++; last = g.sizePt; } take(g, TITLE[Math.min(level, TITLE.length - 1)], `본문(${base}pt)보다 큰 ${shape(g)}(문단 ${g.all}개)`); }
  for (const g of rest.filter((x) => !x.role)) {
    if (base != null && g.sizePt != null && g.sizePt < base - BIGGER) take(g, '작은 글', `본문보다 작은 ${shape(g)}(문단 ${g.all}개)`);
    else if (g.align === 'CENTER') take(g, '가운데 글', `${shape(g)}(문단 ${g.all}개)`);
    else if (g.align === 'RIGHT') take(g, '오른쪽 글', `${shape(g)}(문단 ${g.all}개)`);
    else if (g.bold) take(g, '굵은 글', `본문 크기 ${shape(g)}(문단 ${g.all}개)`);
    else take(g, '본문', `본문과 다른 문단 모양 · ${shape(g)}(문단 ${g.all}개)`);
  }
  // 표 칸·캡션: 자리마다 가장 많이 쓴 꼴 하나
  for (const [area, role] of [['table_head', '표 머리'], ['table_cell', '표 본문'], ['caption', '캡션']]) {
    const top = groups.filter((g) => g.area === area).sort((a, b) => b.all - a.all)[0];
    if (top) take(top, role, `${role} 자리에서 가장 많은 꼴 · ${shape(top)}(문단 ${top.all}개)`);
  }
  return groups.filter((g) => g.role && g.refs.length);
}

const hasObject = (q) => q.anchors?.some((a) => Section.isObject(a) && Section.visibleObject(a));
const hasText = (q) => !!paragraphText(q).text.trim();

/** 구역의 첫 쪽 문단(쪽 나눔 표시·줄 정보의 세로 자리가 줄어든 곳 앞까지 — 줄 정보가 없으면 쪽을 모르는 채로 잇는다) */
function firstPage(sec, items) {
  const out = []; let prev = -1;
  for (const [i, q] of items.entries()) {
    if (i > 0 && attr(sec.xml, sec.tokens[q.openTok], 'pageBreak') === '1') break;
    const m = q.lineseg ? /vertpos="(\d+)"/.exec(sec.xml.slice(q.lineseg.start, q.lineseg.end)) : null;
    const v = m ? Number(m[1]) : null;
    if (v != null && prev >= 0 && v < prev) break;
    if (v != null) prev = v;
    out.push(q);
  }
  return out;
}

/** 뼈대 후보 — 첫 구역이 따로 있고 첫 쪽 안·글 문단이 적으면 표지, 아니면 첫 쪽 맨 앞의 개체 덩어리(뒤에 글 문단이 있을 때), 그림(로고)이 든 표 */
function skeletonCandidates(doc) {
  const out = [];
  const s0 = doc.sections[0];
  const visible = (sec) => sec.bodyParas.filter((q) => Section.visibleParagraph(q));
  if (doc.sections.length > 1 && s0) {
    const items = visible(s0);
    const page = firstPage(s0, items);
    const texts = items.filter(hasText).length;
    if (items.length && page.length === items.length && texts <= COVER_TEXT_MAX) {
      out.push({ name: '표지', from: items[0].ref, to: items.at(-1).ref, use: '문서 맨 앞 표지(첫 구역) — 제목·날짜·이름 같은 글은 fill 로 바꿔 한 번 넣는다', why: `첫 구역이 따로 있고 첫 쪽 안(본문 문단 ${items.length}개 · 글 문단 ${texts}개)` });
    }
  }
  if (!out.length && s0) {
    const items = visible(s0);
    const head = [];
    for (const q of firstPage(s0, items)) { if (hasObject(q) || !hasText(q)) head.push(q); else break; }
    while (head.length && !hasObject(head.at(-1))) head.pop();
    // 머리 뒤에 글 문단이 있어야 머리다(표만·글상자만 든 문서는 표 꼴로 배운다)
    const after = doc.sections.flatMap((sec) => visible(sec)).slice(head.length ? items.indexOf(head.at(-1)) + 1 : 0);
    if (head.length && after.some(hasText)) out.push({ name: '머리 상자', from: head[0].ref, to: head.at(-1).ref, use: '문서 맨 앞 머리(첫 글 문단 앞의 표·그림 덩어리) — 글은 fill 로 바꿔 한 번 넣는다', why: `첫 쪽 첫 글 문단 앞 문단 ${head.length}개에 표·그림` });
  }
  const covered = (ref) => out.some((k) => inRange(ref, k.from, k.to));
  for (const sec of doc.sections) {
    for (const t of doc._tableIndex(sec).tables) {
      if (out.length >= SKELETON_MAX) break;
      if (t.hidden || !t.owner || t.owner.parent) continue;
      const xml = sec.xml.slice(t.start, t.end);
      if (!/<hp:pic\b/.test(xml) || t.attrs.get('numberingType') === 'TABLE' || covered(t.owner.ref)) continue;
      out.push({ name: `로고 띠 ${out.filter((k) => k.name.startsWith('로고 띠')).length + 1}`, from: t.owner.ref, use: '그림(로고)이 든 띠·상자 — 같은 자리에 그대로 넣고 글만 fill 로 바꾼다', why: '그림이 든 번호 없는 표' });
    }
  }
  return out.slice(0, SKELETON_MAX);
}

function refNo(ref) { const m = /^s(\d+)\/p(\d+)/.exec(ref || ''); return m ? [Number(m[1]), Number(m[2])] : null; }
function inRange(ref, from, to = from) {
  const r = refNo(ref); const a = refNo(from); const b = refNo(to);
  if (!r || !a || !b) return false;
  const k = (x) => x[0] * 1e6 + x[1];
  return k(r) >= k(a) && k(r) <= k(b);
}

/** 표 꼴 후보 — 꼴이 다른 표마다 하나(열 수·병합·머리행·번호 캡션). 번호 캡션 자료 표 = grid, 나머지 = fixed */
function tableCandidates(doc, skeletons) {
  const seen = new Map();
  for (const sec of doc.sections) {
    for (const t of doc._tableIndex(sec).tables) {
      if (t.hidden || !t.owner || t.owner.parent || !t.cells.length) continue;
      if (skeletons.some((k) => inRange(t.owner.ref, k.from, k.to))) continue;
      const head = headRows(doc, sec, t);
      const numbered = t.attrs.get('numberingType') === 'TABLE';
      const merged = t.cells.some((c) => c.rowSpan > 1 || c.colSpan > 1);
      const sig = `${numbered ? 'n' : 'b'}|${t.cols}|${merged ? 'm' : '-'}|${head}`;
      if (seen.has(sig)) { seen.get(sig).count++; continue; }
      seen.set(sig, { key: t.key, numbered, rows: t.rows, cols: t.cols, merged, head, count: 1 });
    }
  }
  const list = [...seen.values()].sort((a, b) => Number(b.numbered) - Number(a.numbered) || b.count - a.count).slice(0, TABLE_MAX);
  let data = 0; let box = 0;
  return list.map((x) => {
    const grid = x.numbered || (!x.merged && x.rows >= 3);
    const name = grid ? (++data > 1 ? `자료 표 ${data}` : '자료 표') : (++box > 1 ? `상자 ${box}` : '상자');
    return { name, from: x.key, kind: grid ? 'grid' : 'fixed', ...(grid && x.head ? { header_rows: x.head } : {}),
      why: `${x.numbered ? '번호 캡션 ' : ''}표 ${x.count}개 — ${x.rows}×${x.cols}${x.merged ? ' · 병합' : ''}${x.head ? ` · 머리행 ${x.head}` : ''}` };
  });
}

/** 칸 자리 후보 — 쓰기 가능한 누름틀(#c) + 자리 표시(○○○ 등)뿐인 문단. 같은 꼴 표가 되풀이되면 첫 표의 칸만(되풀이 수는 notes) */
function slotCandidates(doc, leftovers, cellOf, notes) {
  const out = []; const names = new Set();
  const nameOf = (want) => { const n = nameSafe(want).slice(0, 26) || '칸'; let k = 1; let v = n; while (names.has(v)) v = `${n} ${++k}`; names.add(v); return v; };
  for (const { code, props } of listCodes(doc, null)) {
    if (props.type !== 'CLICK_HERE' || out.length >= SLOT_MAX) continue;
    try { const t = agencyFieldSlot(doc, code); out.push({ name: nameOf(t.field.name || props.name || '입력 칸'), at: code, why: '누름틀(입력 칸)' }); } catch { /* 쓸 수 없는 누름틀 */ }
  }
  const byRef = new Map();
  for (const h of leftovers.filter((x) => x.kind === 'placeholder')) { if (!byRef.has(h.ref)) byRef.set(h.ref, []); byRef.get(h.ref).push(h); }
  const firstOfSig = new Map(); const repeats = new Map();
  for (const [ref, hits] of byRef) {
    if (out.length >= SLOT_MAX || out.some((s) => s.at.split('#')[0] === ref)) continue;
    const cell = cellOf.get(ref);
    if (cell) {
      if (!firstOfSig.has(cell.sig)) firstOfSig.set(cell.sig, cell.key);
      if (firstOfSig.get(cell.sig) !== cell.key) { const r = repeats.get(cell.sig) || { first: firstOfSig.get(cell.sig), keys: new Set() }; r.keys.add(cell.key); repeats.set(cell.sig, r); continue; }
    }
    let text; try { text = doc.text(ref); } catch { continue; }
    let rest = String(text);
    for (const h of hits) rest = rest.replace(h.match, '');
    // 문단 전체가 자리 표시(앞뒤 기호·괄호·몇 글자 꼬리표 정도)일 때만 칸으로 — 문장 속 자리 표시는 후보 목록에만
    const whole = bare(rest).length <= 4;
    // 이름: 표 칸이면 같은 줄 왼쪽 칸의 짧은 머리 글('성명'), 아니면 '자리'
    let label = '자리';
    if (cell && cell.cell.col > 0) {
      const left = cell.table.cells.find((c) => c.row === cell.cell.row && c.col + (c.colSpan || 1) === cell.cell.col);
      const lt = nameSafe(left?.text);
      if (lt && [...lt].length <= 12 && !byRef.has(left.refs?.[0])) label = lt;
    }
    out.push({ name: nameOf(label), at: ref, why: hits.map((h) => h.why).join(' · '), ...(whole ? {} : { partial: true }) });
  }
  for (const { first, keys } of repeats.values()) notes.push(`같은 꼴 표가 ${keys.size + 1}개 되풀이돼 칸 자리는 첫 표(${first})의 것만 잡았습니다(나머지 ${keys.size}개)`);
  return out;
}

/** 개체 관례 한 줄 요약(후보 목록 — skill_save 가 예시 분석으로 저장한다) */
function objectSummary(doc) {
  try {
    const c = objectConventions(doc);
    const t = c.typical?.table; const f = c.typical?.figure;
    const one = (x) => (x ? { of: x.of, agree: x.agree, caption: x.caption, number_form: x.number_form, blank_before: x.blank_before, blank_after: x.blank_after, width_pct: x.width_pct } : null);
    return { tables: one(t), figures: one(f), footnotes: c.footnotes?.count || 0, equations: c.equations?.count || 0, textboxes: c.textboxes?.count || 0 };
  } catch { return null; }
}

/** 지침(SKILL.md 본문) 초안 — 센 사실과 이름만(예시 글은 옮기지 않는다 — 안내 문구는 서버가 SKILL.md '예시 자료' 절에 manifest 에서 적는다) */
/**
 * [hwpx-cowork] 2026-12-11 크기별 빈 줄 스타일 후보(30쪽 공고문 실험 — 예시의 빈 줄 높이는 다음 줄의 역할로 정해진다: ○ 앞 8pt · ① 앞 4pt · ※ 앞 1pt ·
 * 장 제목 앞 15pt. 학습 AI 가 '빈 줄 8pt 한 줄'로 적어 모든 자리가 8pt 가 되었다). 본문 역할 문단 바로 앞 빈 문단의 글자 크기를 세어
 * 크기가 둘 이상일 때만 크기마다 빈 줄 스타일 하나(from = 그 크기의 첫 빈 문단 — engine/agency/style-from.js 가 빈 문단에서 크기·줄 간격을 배운다)와
 * 역할마다 다수 크기(3분의 2 넘게 같을 때)를 돌려준다. 크기 하나뿐이면 빈 배열(예전 초안 그대로).
 */
export function blankStyleCandidates(doc, roles, prefix) {
  const roleOf = new Map();
  for (const r of roles) if (r.area === 'body') for (const ref of r.refs) roleOf.set(ref, r.role);
  const catalog = formattingCatalogReadOnly(doc);
  const bySize = new Map(); const perLead = new Map();
  for (const sec of doc.sections) {
    const items = sec.bodyParas.filter((q) => Section.visibleParagraph(q));
    for (let i = 1; i < items.length; i++) {
      const p = items[i]; const prev = items[i - 1];
      if (blankParagraph(p) || !blankParagraph(prev)) continue;
      const size = blankShape(doc, prev.ref, catalog).size_pt;
      if (!Number.isFinite(size)) continue;
      const row = bySize.get(size) || { size, count: 0, from: prev.ref };
      row.count++; bySize.set(size, row);
      // 다음 줄의 갈래 = 글머리 기호(○·①·-·※ …) — 없으면 초안의 역할 이름(제목 등). 둘 다 없으면 크기만 센다
      const text = Section.text(p, 'final').trimStart();
      const mark = /^[\u2460-\u2473]/u.test(text) ? '①' : /^ㅇ\s/u.test(text) ? 'ㅇ' : leadMark(text);   // 원 숫자(①)·자모 글머리(ㅇ)는 leadMark 밖
      const lead = mark ? `${mark} 줄` : roleOf.get(p.ref) || null;
      if (!lead) continue;
      const m = perLead.get(lead) || new Map(); m.set(size, (m.get(size) || 0) + 1); perLead.set(lead, m);
    }
  }
  const kept = [...bySize.values()].filter((x) => x.count >= BLANK_STYLE_MIN).sort((a, b) => b.count - a.count).slice(0, BLANK_STYLE_MAX);
  if (kept.length < 2) return { styles: [], roles: [] };
  const sizeText = (n) => String(Math.round(n * 10) / 10);
  const styles = kept.sort((a, b) => b.size - a.size).map((x) => ({ name: nameSafe(`${prefix} 빈 줄 ${sizeText(x.size)}pt`).slice(0, 60), from: x.from, size_pt: x.size, count: x.count }));
  const out = [];
  for (const [lead, m] of perLead) {
    const all = [...m.values()].reduce((n, c) => n + c, 0);
    const [size, count] = [...m.entries()].sort((a, b) => b[1] - a[1])[0];
    const style = styles.find((s) => s.size_pt === size);
    if (style && all >= 2 && count * 3 > all * 2) out.push({ before: lead, style: style.name, size_pt: size, count, observations: all });
  }
  out.sort((a, b) => b.observations - a.observations);
  return { styles, roles: out.slice(0, 12) };
}

function instructionsDraft({ roles, skeletons, tables, slots, blanks = null }) {
  const L = [];
  L.push('## 톤앤매너', '- 예시의 문체·끝맺음·글머리 단계를 따른다. 작성용 원문이 주어지면 문장·순서·구두점을 그대로 옮기고, 이 규칙은 원문에 없는 새 글에만 쓴다.');
  L.push('', '## 역할과 스타일');
  for (const r of roles) L.push(`- ${r.role} — 스타일 「${r.style}」${r.heading?.type === 'BULLET' && r.heading.char ? ` · 자동 글머리 '${r.heading.char}'(글에는 기호 없이 내용만)` : r.heading?.type === 'NUMBER' ? ' · 자동 번호(글에는 번호 없이 내용만)' : r.mark ? ` · 글 앞에 '${r.mark}' 를 쳐서 쓴다` : ''}`);
  if (skeletons.length || tables.length) {
    L.push('', '## 뼈대와 표');
    for (const k of skeletons) L.push(`- 뼈대 「${k.name}」: ${k.use}`);
    for (const t of tables) L.push(`- 표 꼴 「${t.name}」: ${t.kind === 'grid' ? '줄 수가 바뀌는 자료 표' : '모양이 정해진 상자'}`);
  }
  if (blanks?.roles?.length) {
    // 빈 줄 크기는 다음 줄의 역할로 — 서버가 센 값(blankStyleCandidates). 역할 스타일로 넣은 문단 앞뒤는 서버가 같은 크기로 더한다(server/agency-spacing.js — 2026-12-18 writing 없이)
    L.push('', '## 빈 줄', '- 빈 줄의 높이는 다음 줄의 역할로 정해진다(예시에서 센 값): ' + blanks.roles.map((x) => `${x.before} 앞 「${x.style}」(${x.count >= x.observations ? `${x.observations}번 모두` : `${x.observations}번 중 ${x.count}번`})`).join(' · ') + ' — 역할 스타일로 넣은 문단 앞뒤는 서버가 그 크기로 더하고, 직접 넣을 때는 {text:\'\', style:<그 빈 줄 스타일>}.');
  }
  if (slots.length) L.push('', '## 반드시 쓰는 문구', `- 회차마다 바뀌는 칸(${slots.slice(0, 8).map((s) => `{{${s.name}}}`).join(' · ')})은 새 값으로 채운다 — 새 자료에 없는 값은 ○○○ 같은 자리 표시로 둔다.`);
  L.push('', '## 쓰는 절차', '- 문서 전체를 쓸 때는 문서 틀의 예시 답변에서 시작한다: read(view=\'frame\') 로 영역 차례와 준비 ops 를, read(view=\'frame\', id=<영역 번호>) 로 그 영역의 ops 를 받아 글만 새 내용으로 바꿔 영역 차례대로 낸다(같은 after 로 낸 넣기는 낸 차례대로 쌓인다).', '- 한 부분만 쓸 때는 역할 스타일 들여오기({op:\'styles\', import:{attachment_id:<이 skill 첨부>, resource:\'agency/example.hwpx\'}, apply_now:true}) 뒤 그 자리의 뼈대·표·글을 낸다.');
  return L.join('\n');
}

/**
 * 학습 초안 → { skill_save(그대로 낼 수 있는 인자 — 역할을 못 찾으면 null), candidates(후보마다 근거 — sample 은 글 앞머리 24자), notes }
 * name: skill 이름(없으면 label 의 짧은 제목 + ' 서식', 제목도 없으면 '기관 서식'), label: 문서 이름(호출자가 개인정보 꼴을 가려 준다),
 * source: 첨부 aid(예시가 첨부일 때 skill_save.source), findLeftovers: 남은 틀 글 판정(없으면 null)
 */
export function skillDraft(doc, { name = null, label = '', source = null, findLeftovers = null } = {}) {
  const notes = [];
  const title = shortTitle(label);
  const skillName = nameSafe(name || (title ? `${title} 서식` : '기관 서식')).slice(0, 40);
  const prefix = nameSafe(skillName.replace(/\s*서식$/u, '')).slice(0, 30) || '기관';
  const { area, cellOf } = placeMaps(doc);
  // 남은 틀 글(자리 표시·작성 안내) — 역할 후보 문단(본문·표 칸·캡션)만 보낸다
  let leftovers = [];
  if (typeof findLeftovers === 'function') {
    const paras = [];
    for (const { p } of roleParagraphs(doc, area)) paras.push({ ref: p.ref, text: Section.text(p, 'final') });
    try { leftovers = findLeftovers(paras, { limit: 400 }) || []; } catch { leftovers = []; }
  } else notes.push('남은 틀 글 판정(engine/agency/leftover.js)이 이 서버에 없어 자리 표시·안내 문구 후보는 누름틀만 셉니다');
  // 안내 문구: 짧은 서식 지정만 guide_phrases 로. 그 지정만으로 된 문단만 역할·관례 근거에서 뺀다
  const guideRefs = new Set(); const guide = []; const guideTexts = [];
  for (const h of leftovers.filter((x) => x.kind === 'guide')) {
    const hint = formatHint(h.match);
    if (guideTexts.length < GUIDE_MAX) guideTexts.push({ at: h.ref, text: clip(nameSafe(h.match), 120), why: h.why, ...(hint ? { phrase: true } : {}) });
    if (!hint) continue;
    if (!guide.includes(hint) && guide.length < GUIDE_MAX) guide.push(hint);
    let text = ''; try { text = doc.text(h.ref); } catch { /* 주소를 못 풂 */ }
    const rest = bare(leadMark(text) ? String(text).trimStart().slice([...String(leadMark(text))].length) : text).replace(bare(h.match), '');
    if (text && rest.length <= 4) guideRefs.add(h.ref);
  }
  const slots = slotCandidates(doc, leftovers, cellOf, notes);
  // 칸 자리 문단(여러 문단에 걸친 누름틀은 그 문단 모두)은 역할·관례 근거에서 뺀다
  let slotRefs; try { slotRefs = agencySlotParagraphRefs(doc, slots); } catch { slotRefs = new Set(slots.map((x) => x.at.split('#')[0])); }
  const skip = new Set([...guideRefs, ...slotRefs]);
  let levels = null; try { levels = paragraphLevels(doc); } catch { levels = null; }
  const groups = nameRoles(describe(doc, paragraphGroups(doc, area, skip)), levels);
  // 역할 차례: 제목 → 1·2·3수준 → 본문 → 참고·주석·그 밖(쓰인 수 차례) → 표 칸·캡션
  const rank = (g) => {
    const base = g.role.replace(/ \d+$/u, '');
    const t = ['제목', '장 제목', '절 제목', '소제목'].indexOf(base);
    if (g.area !== 'body') return 1000;
    if (t >= 0) return t;
    const lv = /^(\d+)수준$/u.exec(base);
    return lv ? 10 + Number(lv[1]) : base === '본문' ? 100 : 200;
  };
  const byRank = (a, b) => rank(a) - rank(b) || b.all - a.all;
  // 표 칸·캡션 자리 몫을 먼저 잡고, 본문 꼴이 넘치면 제목·수준과 문단 셋 이상인 꼴부터 — 나머지는 후보 목록에만
  const placed = groups.filter((g) => g.area !== 'body').sort(byRank);
  const body = groups.filter((g) => g.area === 'body').sort(byRank);
  const budget = Math.max(0, ROLE_MAX - placed.length);
  const pri = (g) => (rank(g) < 100 || g.all >= 3 ? 0 : 1);
  const keptBody = body.length > budget ? body.slice().sort((a, b) => pri(a) - pri(b) || byRank(a, b)).slice(0, budget) : body;
  const kept = new Set([...keptBody, ...placed]);
  const toRole = (g) => ({ role: g.role, style: nameSafe(`${prefix} ${g.role}`).slice(0, 60), from: g.refs[0], refs: g.refs, count: g.all, area: g.area,
    sample: clip(g.firstText, 24), size_pt: g.sizePt, mark: g.mark || undefined, bold: g.bold || undefined, align: g.align || undefined, heading: g.heading?.type !== 'NONE' ? g.heading : undefined, why: g.why, looks: g.looks || [] });
  const roles = [...keptBody.sort(byRank), ...placed].map(toRole);
  // [hwpx-cowork] 2026-12-14 같은 꼴을 여러 역할이 쓰면 역할의 다른 문단을 peers 로 적어 둔다(서버가 그 문단에 그 역할 스타일을 표시한다 — 꼴로는 가르지 못한다).
  // 그 꼴에서 문단이 가장 많은 역할(흔히 본문)은 적지 않는다 — 적지 않은 문단은 서버가 글머리·영역 머리·글의 생김으로 가르고, 문단을 적은 역할에는 넓히지 않는다
  const lookUsers = new Map();
  for (const r of roles) for (const k of r.looks) { if (!lookUsers.has(k)) lookUsers.set(k, []); lookUsers.get(k).push(r); }
  // [hwpx-cowork] 2026-12-21 S4 — 한 역할이 꼴 여럿(줄 간격·여백·스타일만 다른 꼴 — r.looks)을 묶었는데 학습의 자동 표본(style-from.js rolePeers — 같은 글머리·
  // 같은 스타일·여백·글자 크기)이 그 문단을 다 덮지 못하면 역할의 문단을 peers 로 적는다. 적지 않으면 학습이 from 과 꼴이 같은 문단에만 역할 스타일을 입혀
  // 나머지는 예시 스타일(바탕글) 그대로 남고, 그 문단이 예시 글 문단의 절반을 넘으면 문서 틀이 '예전 학습'으로 보아 꼴로 역할을 짐작해(frame.js nearestRole)
  // 그대로 낸 예시 답변이 예시와 다른 스타일이 됐다(샘플 02 큰 차이 style 27 · 08 style 3 — 초안을 고치지 않고 저장한 skill)
  const autoCovers = (r) => { if (r.area !== 'body' || r.refs.length < 2 || r.looks.length < 2) return true; let auto; try { auto = new Set(rolePeers(doc, r.from)); } catch { return true; } return r.refs.every((x) => auto.has(x)); };
  for (const r of roles) {
    const mates = [...new Set(r.looks.flatMap((k) => lookUsers.get(k)))].filter((x) => x !== r);
    const biggest = !mates.some((m) => m.count > r.count || (m.count === r.count && roles.indexOf(m) < roles.indexOf(r)));
    if (r.refs.length < 2 || ((!mates.length || biggest) && autoCovers(r))) continue;
    const peers = rangedRefs(r.refs.filter((x) => x !== r.from));
    if (peers.length <= PEERS_LIST_MAX) r.peers = peers;
  }
  const extra = body.filter((g) => !kept.has(g)).map(toRole);
  // [hwpx-cowork] 2026-12-19 L10 L3 — 줄 나눔 '글자' 인데 예시 저장 줄은 어절에서 끊긴 역할(사실 한 줄 — 줄 나눔 설정은 바꾸지 않는다, 판단은 쓰는 AI)
  { const items = []; for (const r of roles) { try { const x = charBreakParagraphs(doc, r.refs); if ((x.word.length || x.oneLine.length) && !x.mid) items.push({ name: r.style, word: x.word, oneLine: x.oneLine }); } catch { /* 알림만 빠진다 */ } }
    const line = charBreakNote(items); if (line) notes.push(line); }
  if (extra.length) notes.push(`문단 꼴이 많아 쓰인 문단이 적은 꼴 ${extra.length}개는 후보 목록에만 두었습니다(skill_save.styles 밖)`);
  const skeletons = skeletonCandidates(doc);
  const tables = tableCandidates(doc, skeletons);
  const writing = roles.filter((r) => r.refs.length >= 2).slice(0, WRITING_MAX).map((r) => ({ name: r.role, samples: [{ at: r.refs.slice(0, SAMPLE_REFS) }] }));
  const sure = slots.filter((s) => !s.partial);
  const blanks = roles.length ? blankStyleCandidates(doc, roles, prefix) : { styles: [], roles: [] };
  const candidates = {
    roles: [...roles.map((r) => ({ ...r, in_skill: true })), ...extra.map((r) => ({ ...r, in_skill: false }))].map(({ refs, looks, ...r }) => ({ ...r, paragraphs: refs.length })),
    skeletons,
    tables,
    slots,
    guide_texts: guideTexts,
    object_conventions: objectSummary(doc),
    ...(blanks.styles.length ? { blank_styles: blanks.styles, blank_roles: blanks.roles } : {}),
  };
  if (!roles.length && !sure.length && !skeletons.length && !tables.length) {
    notes.push('글이 있는 문단 꼴(역할)을 찾지 못해 skill_save 초안을 만들지 않았습니다');
    return { skill_save: null, candidates, notes };
  }
  if (!roles.length) notes.push('글이 있는 문단 꼴(역할)을 찾지 못했습니다 — styles 는 비어 있습니다(칸 자리·뼈대·표 꼴만)');
  const skill_save = {
    op: 'skill_save', name: skillName, instructions: instructionsDraft({ roles, skeletons, tables, slots: sure, blanks }),
    ...(source ? { source } : {}),
    styles: [...roles.map((r) => ({ name: r.style, from: r.from, ...(r.peers?.length ? { peers: r.peers } : {}) })), ...blanks.styles.map((s) => ({ name: s.name, from: s.from }))],
    ...(skeletons.length ? { skeletons: skeletons.map(({ name: n, from, to, use }) => ({ name: n, from, ...(to && to !== from ? { to } : {}), use })) } : {}),
    ...(tables.length ? { tables: tables.map(({ name: n, from, kind, header_rows }) => ({ name: n, from, kind, ...(header_rows ? { header_rows } : {}) })) } : {}),
    ...(writing.length ? { writing_roles: writing } : {}),
    ...(sure.length ? { slots: sure.map(({ name: n, at }) => ({ name: n, at })) } : {}),
    ...(guide.length ? { guide_phrases: guide } : {}),
  };
  return { skill_save, candidates, notes };
}
