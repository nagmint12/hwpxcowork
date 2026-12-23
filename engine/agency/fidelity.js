// [hwpx-cowork] 2026-12-19 기관 서식 엔진 평가 — 두 문서(예시 ↔ 되살린 문서, 또는 예시 ↔ AI 결과)를 문서 틀의 0수준 영역마다 견준다.
// 사용자 지시(12-19): 기관 서식 기능에 엔진(과 선택으로 사용자)이 그 서식을 평가하는 길. 평가는 판단 자료다 — 막는 규칙이 아니다(12-14).
// 견주는 것(영역마다): text(문단 글 차례·안 문단 글) · style(문단 스타일 이름) · shape(문단 모양·글자 모양 — 번호가 아니라 값으로, 글자 모양은 글자 자리마다)
//   · table(행·열·병합·칸 크기·칸 테두리/배경·안 여백·세로 맞춤·표 자리) · object(그림·도형·글상자 종류·크기·자리) · code(조판 부호 — engine/codes.js listCodes 의 종류·값·자리)
//   · page_part(그 영역 시작에 유효한 머리말·꼬리말(적용 쪽마다)·쪽 번호 위치·그 문단의 감추기·새 번호·구역 쪽 설정).
// 한/글 문서는 머리말·꼬리말·쪽 번호 시작이 쪽 구간마다 다를 수 있다 — 문서 차례로 앞에서부터 따라가며 영역 시작의 상태를 센다.
// 서버·네트워크에 기대지 않는다(순수). 영역 맞춤은 opts.pairs 로 줄 수 있다(AI 결과 ↔ 예시를 역할 단위로 견줄 때) — 없으면 글 차례 LCS.
import { createHash } from 'node:crypto';
import { Section } from '../section.js';
import { listCodes } from '../codes.js';
import { inspectFormatting, styleDefinitions, charShapeProps, charFontSpace } from '../formatting.js';

export const FIDELITY_VERSION = 2;   // 2 = 글꼴에 어울리는 빈칸도 견준다(2026-12-22)
export const FIDELITY_KINDS = Object.freeze(['text', 'style', 'shape', 'table', 'object', 'code', 'page_part']);
const DIFF_MAX = 30;            // 영역 하나·종류 하나에 싣는 차이 수(넘으면 truncated 로 센다)
const LCS_CELLS = 30_000_000;   // 글 차례 맞춤 DP 의 칸 수 상한(넘으면 앞뒤 같은 부분 + 차례대로)

const clip = (s, n = 40) => { const t = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim()); return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join(''); };
const short = (v) => clip(typeof v === 'string' ? v : JSON.stringify(v), 40);
/** 빈칸·탭·줄바꿈을 보이는 글자로(글이 겉보기로 같은 차이) */
const visible = (s) => clip(String(s ?? '').replace(/ /g, '␣').replace(/\t/g, '⇥').replace(/\n/g, '⏎').replace(/\u2007/g, '⌴').replace(/\u00a0/g, '⎵'), 40);

// ───────── 사람이 읽는 말(2026-12-19 L7 — 웹 카드가 내부 값 대신 보인다) ─────────
// [hwpx-cowork] 2026-12-19 차이 값(example·rebuilt)은 그대로 두고(AI 보기·시험이 쓴다) 사람이 읽는 글을 example_label·rebuilt_label 로 함께 싣는다
const L_POS = { NONE: '없음', TOP_LEFT: '위 왼쪽', TOP_CENTER: '위 가운데', TOP_RIGHT: '위 오른쪽', BOTTOM_LEFT: '아래 왼쪽', BOTTOM_CENTER: '아래 가운데', BOTTOM_RIGHT: '아래 오른쪽', OUTSIDE_TOP: '바깥 위', OUTSIDE_BOTTOM: '바깥 아래', INSIDE_TOP: '안쪽 위', INSIDE_BOTTOM: '안쪽 아래' };
const L_SIDE = { BOTH: '양 쪽', EVEN: '짝수 쪽', ODD: '홀수 쪽' };
const L_NUMFMT = { DIGIT: '', CIRCLED_DIGIT: '원 숫자', ROMAN_CAPITAL: '로마 대문자', ROMAN_SMALL: '로마 소문자', LATIN_CAPITAL: '영문 대문자', LATIN_SMALL: '영문 소문자', HANGUL_SYLLABLE: '가나다', HANGUL_JAMO: 'ㄱㄴㄷ', HANJA_DIGIT: '一二三', CIRCLED_HANGUL_SYLLABLE: '원 가나다' };
const L_NUMTYPE = { PAGE: '쪽', FOOTNOTE: '각주', ENDNOTE: '미주', PICTURE: '그림', FIGURE: '그림', TABLE: '표', EQUATION: '수식', TOTAL_PAGE: '전체 쪽수' };
const L_HIDE = { header: '머리말', footer: '꼬리말', master_page: '바탕쪽', border: '테두리', fill: '배경', page_number: '쪽 번호' };
const L_COLTYPE = { NEWSPAPER: '일반 다단', BALANCED_NEWSPAPER: '배분 다단', PARALLEL: '평행 다단' };
const L_FIELD = { DATE: '날짜 코드', CROSSREF: '상호 참조', TABLEOFCONTENTS: '차례', CLICK_HERE: '누름틀', SUMMERY: '문서 요약', FORMULA: '계산식', USER_INFO: '사용자 정보', PATH: '파일 경로', MAILMERGE: '메일 머지', HYPERLINK: '하이퍼링크', BOOKMARK: '책갈피' };
const L_KIND = { new_number: '새 번호', page_number: '쪽 번호 위치', page_hiding: '감추기', header: '머리말', footer: '꼬리말', columns: '단 정의', bookmark: '책갈피', hyperlink: '하이퍼링크',
  footnote: '각주', endnote: '미주', title_mark: '제목 차례 표시', auto_number: '번호 넣기', page_start: '홀짝 쪽 시작', section: '구역 정의', field: '필드', index_mark: '찾아보기 표시', hidden_comment: '숨은 설명', dutmal: '덧말', compose: '글자 겹침' };
const quoted = (t) => (t == null ? '' : ` 「${clip(t, 24)}」`);
const pageNumLabel = (pos, fmt, side) => `쪽 번호 위치(${[L_POS[pos] || pos, fmt && fmt !== 'DIGIT' ? L_NUMFMT[fmt] || fmt : '', side ? `줄표 ${side}` : ''].filter(Boolean).join(' · ')})`;
/** 조판 부호 하나(documentRows 의 codes 항목) → 사람이 읽는 이름 */
export function codeLabel(c) {
  const p = c?.props || {};
  switch (c?.kind) {
    case 'header': case 'footer': return `${L_KIND[c.kind]}(${L_SIDE[p.apply_to] || p.apply_to || '양 쪽'})${c.text ? quoted(c.text) : ' 빈 글'}`;
    case 'page_number': return pageNumLabel(p.position, p.format, p.side_char);
    case 'page_hiding': return `감추기(${(p.hide || []).map((k) => L_HIDE[k] || k).join(', ') || '없음'})`;
    case 'new_number': return `새 번호(${L_NUMTYPE[p.num_type] || p.num_type} ${p.num})`;
    case 'auto_number': return `번호 넣기(${L_NUMTYPE[p.num_type] || p.num_type}${p.format && p.format !== 'DIGIT' ? ` · ${L_NUMFMT[p.format] || p.format}` : ''})`;
    case 'columns': return `단 정의(${p.count}단${p.count > 1 && p.type ? ` · ${L_COLTYPE[p.type] || p.type}` : ''}${p.line ? ' · 구분선' : ''})`;
    case 'field': return `필드(${L_FIELD[p.type] || p.type}${p.name ? ` ${p.name}` : ''})${c.text ? quoted(c.text) : ''}`;
    case 'bookmark': return `책갈피(${p.name ?? ''})`;
    case 'hyperlink': return `하이퍼링크(${clip(p.url, 30)})`;
    case 'page_start': return `홀짝 쪽 시작(${L_SIDE[p.on] || p.on})`;
    case 'footnote': case 'endnote': case 'hidden_comment': return `${L_KIND[c.kind]}${quoted(c.text)}`;
    default: return L_KIND[c?.kind] || String(c?.kind ?? '');
  }
}
const HU_MM = 7200 / 25.4;
const mm = (hu) => { const n = Number(hu); return Number.isFinite(n) ? `${Math.round((n / HU_MM) * 10) / 10}` : String(hu ?? ''); };
const onOff = (v) => (v === '1' || v === 'true' || v === true ? '켬' : v === '0' || v === 'false' || v === false || v === '' ? '끔' : String(v));
const L_VIS = { hideFirstHeader: '첫 쪽 머리말 감추기', hideFirstFooter: '첫 쪽 꼬리말 감추기', hideFirstMasterPage: '첫 쪽 바탕쪽 감추기', border: '쪽 테두리', fill: '쪽 배경', hideFirstPageNum: '첫 쪽 쪽 번호 감추기', hideFirstEmptyLine: '첫 빈 줄 감추기', showLineNumber: '줄 번호 보이기' };
export const PART_KO = { header: '머리말', footer: '꼬리말', page_number: '쪽 번호', hide: '감추기', new_page_number: '새 쪽 번호', section: '구역', paper: '용지', margin: '여백', start_num: '시작 번호', visibility: '구역 보이기' };
/** 쪽 설정 칸 하나의 값(pageStates 꼴) → 사람이 읽는 글 */
export function partValueLabel(key, v) {
  if (key === 'header' || key === 'footer') { const e = Object.entries(v || {}).sort(); return e.length ? e.map(([s, t]) => `${L_SIDE[s] || s}${t ? quoted(t) : ' 빈 글'}`).join(' · ') : '없음'; }
  if (v == null || v === '') return '없음';
  if (key === 'page_number') { const m = /^(\S+) (\S+)(?: '(.*)')?$/.exec(String(v)); return m ? pageNumLabel(m[1], m[2], m[3]).replace(/^쪽 번호 위치\((.*)\)$/, '$1') : String(v); }
  if (key === 'hide') return String(v).split(' / ').map((g) => g.split('+').map((k) => L_HIDE[k] || k).join(', ')).join(' / ');
  if (key === 'new_page_number') return `${v}부터`;
  if (key === 'section') return `${Number(v) + 1}번째 구역`;
  if (key === 'paper') { const m = /^(\d+)×(\d+)(.*)$/.exec(String(v)); return m ? `${mm(m[1])}×${mm(m[2])}mm${m[3].includes('가로') ? ' 가로' : ''}${m[3].replace(' 가로', '').trim() ? ` ${m[3].replace(' 가로', '').trim()}` : ''}` : String(v); }
  if (key === 'margin') { const n = String(v).split('/'); const names = ['왼쪽', '오른쪽', '위', '아래', '머리말', '꼬리말', '제본']; return n.map((x, i) => (x === '' ? null : `${names[i]} ${mm(x)}`)).filter(Boolean).join(' · ') + 'mm'; }
  if (key === 'start_num') { const [on, page] = String(v).split('/'); return `${L_SIDE[on] || on || ''} 시작 · ${Number(page) ? `쪽 ${page}부터` : '쪽 번호 이어서'}`.trim(); }
  if (key === 'visibility') return String(v).split(' ').map((t) => { const [k, x] = t.split('='); return `${L_VIS[k] || k} ${onOff(x)}`; }).join(' · ');
  return String(v);
}
const L_ALIGN = { JUSTIFY: '양쪽', LEFT: '왼쪽', RIGHT: '오른쪽', CENTER: '가운데', DISTRIBUTE: '배분', DISTRIBUTE_SPACE: '나눔' };
const L_LINE = { PERCENT: (x) => `${x}%`, FIXED: (x) => `고정 ${x}pt`, BETWEEN_LINES: (x) => `여백만 ${x}pt`, AT_LEAST: (x) => `최소 ${x}pt` };
const L_BREAK = { widowOrphan: '외톨이줄 보호', keepWithNext: '다음 문단과 함께', keepLines: '문단 보호', pageBreakBefore: '문단 앞에서 쪽 나눔' };
const L_PARA = { align: '정렬', spaceBeforePt: '문단 위', spaceAfterPt: '문단 아래', indentPt: '들여쓰기', leftMarginPt: '왼쪽 여백', rightMarginPt: '오른쪽 여백', oneLine: '한 줄로 입력', line: '줄 간격', heading: '문단 머리', breaks: '줄 나눔 설정', pageBreak: '쪽 나눔', columnBreak: '단 나눔', border: '문단 테두리' };
/** 문단 모양 칸 하나 → '이름 값' */
function paraKV(k, v) {
  const name = L_PARA[k] || k;
  if (v == null || v === '') return `${name} 없음`;
  if (k === 'align') return `${name} ${L_ALIGN[v] || v}`;
  if (/Pt$/.test(k)) return `${name} ${v}pt`;
  if (k === 'oneLine' || k === 'pageBreak' || k === 'columnBreak') return `${name} ${onOff(v)}`;
  if (k === 'line') { const m = /^(\w+) (-?[\d.]+)$/.exec(String(v)); return m && L_LINE[m[1]] ? `${name} ${L_LINE[m[1]](m[2])}` : `${name} ${v}`; }
  if (k === 'breaks') return `${name} ${String(v).split(',').map((x) => L_BREAK[x] || x).join(', ')}`;
  if (k === 'heading' && typeof v === 'object') return `${name} ${v.type === 'BULLET' ? `글머리표${v.char ? ` ${v.char}` : ''}` : v.type === 'NUMBER' ? '문단 번호' : v.type === 'OUTLINE' ? '개요' : v.type} ${Number(v.level || 0) + 1}수준`;
  return `${name} ${short(v)}`;
}
const L_CHAR = { font: '글꼴', sizePt: '크기', bold: '굵게', italic: '기울임', underline: '밑줄', color: '글자 색', strikeout: '취소선', superscript: '위 첨자', subscript: '아래 첨자', ratioPct: '장평', spacingPct: '자간', shadeColor: '음영 색', fontSpace: '글꼴에 어울리는 빈칸' };
function charKV(k, v) {
  const name = L_CHAR[k] || k;
  if (k === 'sizePt') return `${name} ${v}pt`;
  if (k === 'ratioPct' || k === 'spacingPct') return `${name} ${v ?? 0}%`;
  if (['bold', 'italic', 'superscript', 'subscript', 'fontSpace'].includes(k)) return `${name} ${onOff(v ?? false)}`;
  if (k === 'underline' || k === 'strikeout') return `${name} ${v && v !== 'NONE' ? short(v) : '없음'}`;
  return `${name} ${v ?? '없음'}`;
}
const L_OBJ = { 'hp:pic': '그림', 'hp:rect': '사각형', 'hp:ellipse': '타원', 'hp:line': '선', 'hp:polygon': '다각형', 'hp:curve': '곡선', 'hp:arc': '호', 'hp:container': '묶음 개체', 'hp:equation': '수식', 'hp:ole': 'OLE 개체', 'hp:textart': '글맵시', 'hp:chart': '차트', 'hp:connectLine': '연결선' };
const L_WRAP = { SQUARE: '어울림', TOP_AND_BOTTOM: '자리 차지', BEHIND_TEXT: '글 뒤로', IN_FRONT_OF_TEXT: '글 앞으로', TIGHT: '어울림(빽빽이)', THROUGH: '어울림(지나치게)' };
const objLabel = (o) => `${L_OBJ[o.name] || o.name.replace(/^hp:/, '')}${o.w != null ? ` ${mm(o.w)}×${mm(o.h)}mm` : ''}${o.wrap ? ` · ${L_WRAP[o.wrap] || o.wrap}` : ''}`;
const posLabel = (s) => { const [tac, vRel, hRel, vAl, hAl] = String(s || '').split(' '); const R = { PAPER: '종이', PAGE: '쪽', PARA: '문단', COLUMN: '단', LINE: '줄' }; const A = { TOP: '위', BOTTOM: '아래', CENTER: '가운데', LEFT: '왼쪽', RIGHT: '오른쪽', INSIDE: '안쪽', OUTSIDE: '바깥쪽' };
  if (tac === '1' || tac === 'true') return '글자처럼 취급'; return `세로 ${R[vRel] || vRel || '?'} ${A[vAl] || vAl || ''} · 가로 ${R[hRel] || hRel || '?'} ${A[hAl] || hAl || ''}`.replace(/\s+/g, ' ').trim(); };
const L_TABLE = { grid: '행×열', size: '크기', pos: '자리', opts: '설정', border: '테두리', margins: '여백', span: '병합', margin: '안 여백', valign: '세로 맞춤', header: '제목 칸', at: '칸' };
function tableKV(k, v) {
  const name = L_TABLE[k] || k;
  if (k === 'size') { const m = /^(\d+)×(\d+)$/.exec(String(v)); return m ? `${name} ${mm(m[1])}×${mm(m[2])}mm` : `${name} ${v}`; }
  if (k === 'pos') return `${name} ${posLabel(v)}`;
  if (k === 'valign') return `${name} ${({ TOP: '위', CENTER: '가운데', BOTTOM: '아래' })[v] || v || '없음'}`;
  if (k === 'header') return `${name} ${onOff(String(v))}`;
  if (k === 'grid') return `${String(v).replace('×', '행 ')}열`;
  if (k === 'span') { const [r, c] = String(v).split('×'); return `${name} ${r}행×${c}열`; }
  return `${name} ${v}`;
}
const sha8 = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 8);
const topRef = (ref) => /^s\d+\/p\d+/.exec(String(ref))?.[0] ?? String(ref);
const attrOf = (tag, k) => (tag ? new RegExp(`\\b${k}="([^"]*)"`).exec(tag)?.[1] ?? null : null);

// ───────── 머리(header.xml) 값 — 번호가 아니라 값으로 ─────────
function headerValues(doc) {
  const header = doc.header;
  const memo = new Map();
  const block = (tag, id) => { if (id == null) return null; const k = `${tag}/${id}`; if (!memo.has(k)) memo.set(k, header.block(tag, String(id))); return memo.get(k); };
  const bare = (x) => (x ? x.replace(/^(<hh:\w+\b[^>]*?)\s\bid="[^"]*"/u, '$1') : null);
  /** 테두리/배경 → 읽을 수 있는 짧은 요약(같은 값 = 같은 글) */
  const borderFill = (id) => {
    const x = block('borderFill', id); if (!x) return id == null ? null : `#${id}?`;
    const side = (k) => { const t = new RegExp(`<hh:${k}Border\\b[^>]*>`).exec(x)?.[0]; if (!t) return ''; const ty = attrOf(t, 'type'); return ty === 'NONE' ? 'NONE' : `${ty} ${attrOf(t, 'width') ?? ''}${attrOf(t, 'color') && attrOf(t, 'color') !== '#000000' ? ` ${attrOf(t, 'color')}` : ''}`.trim(); };
    const face = /<hc:winBrush\b[^>]*>/.exec(x)?.[0];
    const fill = face ? attrOf(face, 'faceColor') : null;
    const diag = /<hh:diagonal\b[^>]*>/.exec(x)?.[0];
    const sl = /<hh:slash\b[^>]*>/.exec(x)?.[0]; const bs = /<hh:backSlash\b[^>]*>/.exec(x)?.[0];
    const img = /<hc:imgBrush\b/.test(x) ? ' 그림' : '';
    const grad = /<hc:gradation\b/.test(x) ? ' 그러데이션' : '';
    const diagTxt = [sl && attrOf(sl, 'type') !== 'NONE' ? `／${attrOf(sl, 'type')}` : '', bs && attrOf(bs, 'type') !== 'NONE' ? `＼${attrOf(bs, 'type')}` : '', diag && attrOf(diag, 'type') !== 'NONE' && (sl || bs) && (attrOf(sl, 'type') !== 'NONE' || attrOf(bs, 'type') !== 'NONE') ? `대각 ${attrOf(diag, 'type')} ${attrOf(diag, 'width') ?? ''}` : ''].filter(Boolean).join(' ');
    return `상${side('top')}·하${side('bottom')}·좌${side('left')}·우${side('right')}${fill && fill !== 'none' ? ` 면${fill}` : ''}${img}${grad}${diagTxt ? ` ${diagTxt}` : ''}`;
  };
  const headingOf = (paraPrId) => {
    const x = block('paraPr', paraPrId); if (!x) return null;
    const h = /<hh:heading\b[^>]*>/.exec(x)?.[0]; const type = attrOf(h, 'type');
    if (!type || type === 'NONE') return null;
    const def = type === 'BULLET' ? block('bullet', attrOf(h, 'idRef')) : block('numbering', attrOf(h, 'idRef'));
    const bc = type === 'BULLET' && def ? attrOf(def, 'char') : null;
    // 정의 안 글자 모양 번호(paraHead charPrIDRef)는 문서마다 다르다 — 값(글자 모양 요약)으로 바꿔 견준다
    const canon = def ? bare(def).replace(/\bcharPrIDRef="(\d+)"/g, (m, id) => { let c = null; try { c = charShapeProps(doc, id); } catch { c = null; } return c ? `charPr="${sha8(charKey(c))}"` : m; }) : null;
    return { type, level: Number(attrOf(h, 'level') ?? 0), ...(bc ? { char: bc } : {}), def: canon ? sha8(canon) : null };
  };
  const paraExtra = new Map();
  /** 문단 모양에서 paraProps 가 싣지 않는 값(글머리·나눔 설정·문단 테두리) */
  const paraExtraOf = (paraPrId) => {
    const k = String(paraPrId);
    if (!paraExtra.has(k)) {
      const x = block('paraPr', paraPrId);
      const bs = x ? /<hh:breakSetting\b[^>]*>/.exec(x)?.[0] : null;
      const br = x ? /<hh:border\b[^>]*>/.exec(x)?.[0] : null;
      const bfid = br ? attrOf(br, 'borderFillIDRef') : null;
      const bfTxt = bfid != null ? borderFill(bfid) : null;
      paraExtra.set(k, {
        heading: headingOf(paraPrId),
        breaks: bs ? ['widowOrphan', 'keepWithNext', 'keepLines', 'pageBreakBefore'].filter((n) => ['1', 'true'].includes(attrOf(bs, n))).join(',') : '',
        // 테두리 없음(모든 변 NONE·면 없음)은 쓰지 않는다 — 기본 테두리 번호만 다른 문단 모양을 다르다고 하지 않게
        ...(bfTxt && /(SOLID|DASH|DOT|DOUBLE|THICK|WAVE|면|그림|그러데이션)/.test(bfTxt) ? { border: bfTxt } : {}),
      });
    }
    return paraExtra.get(k);
  };
  return { block, borderFill, paraExtraOf };
}

// ───────── 문단 한 줄의 값 ─────────
const CHAR_KEYS = ['font', 'sizePt', 'bold', 'italic', 'underline', 'color', 'strikeout', 'superscript', 'subscript', 'ratioPct', 'spacingPct', 'shadeColor', 'fontSpace'];   // fontSpace = 글꼴에 어울리는 빈칸(useFontSpace, 2026-12-22)
const charKey = (c) => (c ? CHAR_KEYS.map((k) => (k === 'font' ? c.fonts ? Object.values(c.fonts).join('/') : c.font : c[k])).join('|') : '?');
const charShort = (c) => (c ? `${c.font ?? ''} ${c.sizePt}pt${c.bold ? ' 굵게' : ''}${c.italic ? ' 기울임' : ''}${c.underline ? ' 밑줄' : ''}${c.color && c.color !== '#000000' ? ` ${c.color}` : ''}${c.ratioPct !== 100 ? ` 장평${c.ratioPct}` : ''}${c.spacingPct ? ` 자간${c.spacingPct}` : ''}${c.fontSpace ? ' 글꼴 빈칸' : ''}` : '?');
const PARA_KEYS = ['align', 'spaceBeforePt', 'spaceAfterPt', 'indentPt', 'leftMarginPt', 'rightMarginPt', 'oneLine'];
const num = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
// 머리 판본(1.2 ↔ 1.4)을 옮길 때 저장값이 반으로 나뉘며 생기는 끝수(-29.96 ↔ -30, -35 ↔ -35.05)는 보이는 차이가 아니다 — 0.06pt(6 HU) 안이면 같다(compare.mjs 의 near 와 같은 폭)
const NEAR_PT = 0.06;
const sameVal = (x, y) => { if (typeof x === 'number' && typeof y === 'number') return Math.abs(x - y) <= NEAR_PT; const m = (v) => (typeof v === 'string' ? /^(\w+) (-?[\d.]+)$/.exec(v) : null); const a = m(x); const b = m(y); if (a && b) return a[1] === b[1] && Math.abs(Number(a[2]) - Number(b[2])) <= NEAR_PT; return JSON.stringify(x) === JSON.stringify(y); };

function paraValue(doc, hv, ref, blankLine) {
  let f; try { f = inspectFormatting(doc, ref, { fingerprint: false }); } catch { return null; }
  const pp = f.paragraph || {};
  const extra = hv.paraExtraOf(f.paraPrId);
  const para = {};
  // 빈 줄은 줄 간격(높이)·나눔만 견준다 — 정렬·들여쓰기는 보이지 않는다(되살리기 비교 compare.mjs 와 같은 판단)
  if (!blankLine) for (const k of PARA_KEYS) para[k] = num(pp[k]);
  para.line = pp.lineSpacing ? `${pp.lineSpacing.type} ${num(pp.lineSpacing.value)}` : null;
  if (!blankLine && extra.heading) para.heading = extra.heading;
  if (extra.breaks) para.breaks = extra.breaks;
  if (f.pageBreak) para.pageBreak = true;
  if (f.columnBreak) para.columnBreak = true;
  if (!blankLine && extra.border) para.border = extra.border;
  // 글자 모양: 빈칸이 아닌 글자마다(빈칸의 글자 모양은 보이지 않는다). 빈 문단은 빈 문단의 글자 모양(높이)
  const chars = [];
  for (const r of f.runs || []) { const c = { ...r.char, fontSpace: charFontSpace(doc, r.charPrId) }; const key = charKey(c); for (const ch of r.text) if (ch.trim()) chars.push({ ch, key, c }); }
  const empty = !f.runs?.length && f.emptyCharPrId != null ? { sizePt: (() => { try { return Number(/height="(\d+)"/.exec(hv.block('charPr', f.emptyCharPrId) || '')?.[1]) / 100 || null; } catch { return null; } })() } : null;
  return { styleId: String(f.styleId), para, paraKey: JSON.stringify(para), chars, empty };
}

function objectValue(sec, a) {
  const x = sec.xml.slice(a.start, a.end ?? a.start);
  const sz = /<hp:sz\b[^>]*>/.exec(x)?.[0];
  const pos = /<hp:pos\b[^>]*>/.exec(x)?.[0];
  const o = { name: a.inner && a.name === 'hp:switch' ? a.inner : a.name };
  if (sz) { o.w = Number(attrOf(sz, 'width')); o.h = Number(attrOf(sz, 'height')); }
  if (pos) { o.pos = ['treatAsChar', 'vertRelTo', 'horzRelTo', 'vertAlign', 'horzAlign', 'vertOffset', 'horzOffset'].map((k) => attrOf(pos, k) ?? '').join(' '); }
  const wrap = attrOf(/^<[^>]*>/.exec(x)?.[0], 'textWrap'); if (wrap) o.wrap = wrap;
  return o;
}
const objShort = (o) => `${o.name.replace(/^hp:/, '')}${o.w != null ? ` ${o.w}×${o.h}` : ''}${o.wrap ? ` ${o.wrap}` : ''}`;

function tableValue(doc, hv, t) {
  const a = t.attrs || new Map();
  const part = (k) => t.parts?.[k] || null;
  const sz = part('hp:sz'); const pos = part('hp:pos');
  const marg = (x) => (x ? ['left', 'right', 'top', 'bottom'].map((k) => attrOf(x, k) ?? '').join('/') : '');
  const head = {
    grid: `${t.rows}×${t.cols}`,
    size: sz ? `${attrOf(sz, 'width')}×${attrOf(sz, 'height')}` : '',
    pos: pos ? ['treatAsChar', 'vertRelTo', 'horzRelTo', 'vertAlign', 'horzAlign'].map((k) => attrOf(pos, k) ?? '').join(' ') : '',
    opts: ['pageBreak', 'repeatHeader', 'noAdjust', 'cellSpacing', 'textWrap'].map((k) => `${k}=${a.get?.(k) ?? ''}`).join(' '),
    border: hv.borderFill(a.get?.('borderFillIDRef') ?? null),
    margins: `${marg(part('hp:outMargin'))} ${marg(part('hp:inMargin'))}`,
  };
  const cells = t.cells.map((c) => ({
    at: `${c.row},${c.col}`,
    span: `${c.rowSpan}×${c.colSpan}`,
    size: `${c.width}×${c.height}`,
    border: hv.borderFill(c.attrs?.get?.('borderFillIDRef') ?? null),
    margin: marg(c.parts?.['hp:cellMargin'] || null),
    valign: c.subListAttrs?.get?.('vertAlign') ?? '',
    header: c.header ? 1 : 0,
  }));
  return { key: t.key, head, cells };
}

/**
 * 문서의 본문 문단 줄 → [{ ref, si, text, styleId, para, paraKey, chars, empty, objs, nested:[…], tables:[…], codes:[…], memoOnly }]
 * memoOnly = 작업 기록 메모만 든 빈 문단(요청의 메모 문단 — 견줌에서 뺀다, 그 문단의 부호는 다음 줄로 넘긴다)
 */
export function documentRows(doc) {
  const hv = headerValues(doc);
  const rows = []; const byTop = new Map();
  doc.sections.forEach((sec, si) => {
    let tablesByTop = null;
    try {
      tablesByTop = new Map();
      for (const t of doc._tableIndex(sec).tables) { if (t.hidden) continue; const k = topRef(t.ref); if (!tablesByTop.has(k)) tablesByTop.set(k, []); tablesByTop.get(k).push(t); }
    } catch { tablesByTop = new Map(); }
    for (const p of sec.bodyParas) {
      if (!Section.visibleParagraph(p)) continue;
      const text = Section.text(p, 'final');
      const objAnchors = p.anchors.filter((x) => Section.isObject(x) && Section.visibleObject(x));
      const objs = objAnchors.map((x) => objectValue(sec, x));
      const memo = p.anchors.some((x) => x.inner === 'hp:fieldBegin' && (x.innerAttrs?.get?.('type') ?? 'MEMO') === 'MEMO');
      const blankLine = !text.trim() && !objs.length;
      const v = paraValue(doc, hv, p.ref, blankLine) || { styleId: '?', para: {}, paraKey: '{}', chars: [], empty: null };
      const nested = [];
      const walk = (q) => {
        for (const c of q.children || []) {
          if (c.container === 'hp:header' || c.container === 'hp:footer') continue;   // 머리말·꼬리말 글은 page_part·code 가 본다
          if (!Section.visibleParagraph(c)) continue;
          const ct = Section.text(c, 'final');
          const cObjs = c.anchors.filter((x) => Section.isObject(x) && Section.visibleObject(x)).map((x) => objectValue(sec, x));
          const cv = paraValue(doc, hv, c.ref, !ct.trim() && !cObjs.length) || { styleId: '?', para: {}, paraKey: '{}', chars: [], empty: null };
          nested.push({ ref: c.ref, text: ct, objs: cObjs, ...cv });
          walk(c);
        }
      };
      walk(p);
      const tables = (tablesByTop.get(p.ref) || []).map((t) => tableValue(doc, hv, t));
      const row = { ref: p.ref, si, text, objs, nested, tables, codes: [], memoOnly: memo && !text.trim() && !objs.length, ...v };
      rows.push(row); byTop.set(p.ref, row);
    }
  });
  // 조판 부호 — 문서 차례, 줄(본문 문단)마다
  let codes = [];
  try { codes = listCodes(doc); } catch { codes = []; }
  for (const c of codes) {
    const row = byTop.get(topRef(c.ref)); if (!row) continue;
    row.codes.push({ kind: c.kind, props: c.props, text: c.text != null ? clip(c.text, 60) : null, ref: c.ref, nested: c.ref !== row.ref, key: codeKey(c) });
    row.codes.at(-1).label = codeLabel(row.codes.at(-1));   // [hwpx-cowork] 2026-12-19 L7 사람이 읽는 이름
  }
  return { rows, sections: doc.sections.map((sec) => sectionValue(sec)), styles: new Map(styleDefinitions(doc).map((s) => [String(s.id), s.name])), codes };
}

function codeKey(c) {
  const props = { ...c.props };
  const t = c.kind === 'header' || c.kind === 'footer' || c.kind === 'footnote' || c.kind === 'endnote' || c.kind === 'hidden_comment' ? `「${clip(c.text, 30)}」` : '';
  return `${c.kind}${Object.keys(props).length ? ` ${JSON.stringify(props)}` : ''}${t ? ` ${t}` : ''}`;
}

function sectionValue(sec) {
  const x = sec.xml;
  const pagePr = /<hp:pagePr\b[^>]*>/.exec(x)?.[0] || '';
  const margin = /<hp:margin\b[^>]*>/.exec(x)?.[0] || '';
  const startNum = /<hp:startNum\b[^>]*>/.exec(x)?.[0] || '';
  const vis = /<hp:visibility\b[^>]*>/.exec(x)?.[0] || '';
  return {
    paper: `${attrOf(pagePr, 'width')}×${attrOf(pagePr, 'height')}${attrOf(pagePr, 'landscape') === 'NARROWLY' ? ' 가로' : ''}${attrOf(pagePr, 'gutterType') && attrOf(pagePr, 'gutterType') !== 'LEFT_ONLY' ? ` ${attrOf(pagePr, 'gutterType')}` : ''}`,
    margin: ['left', 'right', 'top', 'bottom', 'header', 'footer', 'gutter'].map((k) => attrOf(margin, k) ?? '').join('/'),
    start_num: ['pageStartsOn', 'page', 'pic', 'tbl', 'equation'].map((k) => attrOf(startNum, k) ?? '').join('/'),
    visibility: ['hideFirstHeader', 'hideFirstFooter', 'hideFirstMasterPage', 'border', 'fill', 'hideFirstPageNum', 'hideFirstEmptyLine', 'showLineNumber'].map((k) => `${k}=${attrOf(vis, k) ?? ''}`).join(' '),
    master_pages: (x.match(/<hp:masterPage\b/g) || []).length,
  };
}

// ───────── 줄 맞추기(예시 줄 ↔ 되살린 줄) ─────────
const rowSig = (r) => `${r.text}\u0001${r.objs.map((o) => o.name).join(',')}`;
/** → Int32Array a2b(예시 줄 번호 → 되살린 줄 번호, 없으면 -1) */
export function alignRows(A, B) {
  const a2b = new Int32Array(A.length).fill(-1);
  const sa = A.map(rowSig); const sb = B.map(rowSig);
  let lo = 0; while (lo < A.length && lo < B.length && sa[lo] === sb[lo]) { a2b[lo] = lo; lo++; }
  let ha = A.length - 1; let hb = B.length - 1;
  while (ha >= lo && hb >= lo && sa[ha] === sb[hb]) { a2b[ha] = hb; ha--; hb--; }
  const n = ha - lo + 1; const m = hb - lo + 1;
  if (n <= 0 || m <= 0) return a2b;
  if (n * m > LCS_CELLS) { for (let i = 0; i < Math.min(n, m); i++) a2b[lo + i] = lo + i; return a2b; }
  // LCS — 같은 줄을 가장 많이 잇는 맞춤(뒤에서부터 표)
  const W = m + 1; const L = new Uint16Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * W + j] = sa[lo + i] === sb[lo + j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  let i = 0; let j = 0;
  while (i < n && j < m) {
    if (sa[lo + i] === sb[lo + j]) { a2b[lo + i] = lo + j; i++; j++; }
    else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) i++;
    else j++;
  }
  // 글이 다른 줄 — 앞뒤 맞은 줄 사이에 한 줄씩 남은 짝은 같은 자리로 잇는다(글만 바뀐 줄)
  for (let k = 0; k < A.length; k++) {
    if (a2b[k] >= 0) continue;
    const prev = k > 0 ? a2b[k - 1] : -1;
    let nk = k + 1; while (nk < A.length && a2b[nk] < 0) nk++;
    const next = nk < A.length ? a2b[nk] : B.length;
    if (next - prev - 1 === nk - k && prev >= -1) for (let q = 0; q < nk - k; q++) a2b[k + q] = prev + 1 + q;
    k = nk - 1;
  }
  return a2b;
}

// ───────── 영역 시작의 쪽 상태(page_part) ─────────
/** 줄 번호 → 그 줄 '까지' 앞에서부터 따라간 머리말·꼬리말·쪽 번호 위치(그 줄의 부호 포함) + 그 줄의 감추기·새 번호 + 그 구역의 쪽 설정 */
function pageStates(D, wantIdx) {
  const want = new Set(wantIdx);
  const out = new Map();
  const hf = { header: {}, footer: {} }; let pageNum = null;
  for (let i = 0; i < D.rows.length; i++) {
    const r = D.rows[i];
    for (const c of r.codes) {
      if (c.kind === 'header' || c.kind === 'footer') hf[c.kind][c.props?.apply_to || 'BOTH'] = c.text ?? '';
      else if (c.kind === 'page_number') pageNum = `${c.props.position} ${c.props.format}${c.props.side_char ? ` '${c.props.side_char}'` : ''}`;
    }
    if (!want.has(i)) continue;
    const hide = r.codes.filter((c) => c.kind === 'page_hiding').map((c) => (c.props.hide || []).join('+')).sort();
    const newNum = r.codes.filter((c) => c.kind === 'new_number' && c.props.num_type === 'PAGE').map((c) => c.props.num);
    const sec = D.sections[r.si] || {};
    out.set(i, {
      header: { ...hf.header }, footer: { ...hf.footer }, page_number: pageNum,
      hide: hide.join(' / '), new_page_number: newNum.join(','),
      section: r.si, paper: sec.paper, margin: sec.margin, start_num: sec.start_num, visibility: sec.visibility,
    });
  }
  return out;
}
const PAGE_PART_KEYS = ['header', 'footer', 'page_number', 'hide', 'new_page_number', 'paper', 'margin', 'start_num', 'visibility'];
const ppText = (k, v) => (k === 'header' || k === 'footer' ? Object.entries(v || {}).sort().map(([s, t]) => `${s}「${clip(t, 24)}」`).join(' ') || '없음' : String(v ?? '') || '없음');

// ───────── 견주기 ─────────
/**
 * 예시 ↔ 다른 문서를 문서 틀의 영역마다 견준다.
 * @param exampleDoc  예시(skill 묶음의 agency/example.hwpx)
 * @param otherDoc    되살린 문서(예시 답변을 그대로 내고 모두 반영) 또는 AI 결과
 * @param frame       문서 틀 { regions:[{ n, name, from, to }] } — from·to 는 예시의 본문 문단 주소
 * @param opts.pairs  [[예시 줄 번호, 다른 문서 줄 번호], …] — 줄 맞춤을 밖에서 줄 때(역할 단위 비교). 없으면 글 차례 LCS
 * @param opts.diffMax 영역·종류마다 싣는 차이 수
 * @returns { regions:[…EvalResult.regions], document:{…}, summary:{…}, notes:[] }
 */
export function compareToExample(exampleDoc, otherDoc, frame, opts = {}) {
  const diffMax = opts.diffMax ?? DIFF_MAX;
  const EX = documentRows(exampleDoc); const RB = documentRows(otherDoc);
  const notes = [];
  // 다른 문서의 메모만 든 문단은 빼고, 그 문단의 부호는 다음 줄로 넘긴다(새 문서의 첫 문단 = 작업 기록 메모 자리 — 구역 정의가 그 문단에 남는다)
  const B = []; let carry = []; const dropped = [];
  for (const r of RB.rows) { if (r.memoOnly) { carry.push(...r.codes); dropped.push(r.ref); continue; } if (carry.length) { r.codes = [...carry, ...r.codes]; carry = []; } B.push(r); }
  if (carry.length && B.length) B.at(-1).codes.push(...carry);
  if (dropped.length) notes.push(`견줌에서 뺀 메모만 든 문단 ${dropped.join(', ')}(그 문단의 부호는 다음 문단 것으로 셌다)`);
  // [hwpx-cowork] 2026-12-20 H3 여러 문단 누름틀이 덮는 문단 수가 다르면 알림(부호 수·시작 자리는 code 가 견준다 — 끝 자리는 그 열쇠에 없다. 범위 넣기가
  // 시작만 든 누름틀을 범위 끝에서 닫는 꼴 — engine/agency/snippet.js dropUnpairedFields closeClickHere — 을 가리지 않게)
  try {
    const ex = clickSpans(exampleDoc); const rb = clickSpans(otherDoc);
    for (let k = 0; k < Math.min(ex.length, rb.length); k++) if (ex[k].n !== rb[k].n) notes.push(`누름틀${ex[k].name ? ` 「${clip(ex[k].name, 20)}」` : ''}이 덮는 본문 문단: 예시 ${ex[k].n}개(${ex[k].from}~) · 재현 ${rb[k].n}개(${rb[k].from}~)`);
  } catch { /* 알림만 — 견줌은 그대로 */ }
  const A = EX.rows;
  const RBv = { ...RB, rows: B };
  let a2b;
  if (Array.isArray(opts.pairs)) { a2b = new Int32Array(A.length).fill(-1); for (const [i, j] of opts.pairs) if (i >= 0 && i < A.length && j >= 0 && j < B.length) a2b[i] = j; }
  else a2b = alignRows(A, B);
  const idxOfRef = new Map(A.map((r, i) => [r.ref, i]));
  const regionsIn = Array.isArray(frame?.regions) && frame.regions.length ? frame.regions : [{ n: 1, name: '문서 전체', from: A[0]?.ref, to: A.at(-1)?.ref }];
  // 영역 범위(예시 줄 번호)와 다른 문서 쪽 범위(맞춘 줄 — 영역 사이의 맞지 않은 다른 문서 줄은 앞 영역으로)
  const spans = regionsIn.map((r) => ({ r, a0: idxOfRef.get(r.from), a1: idxOfRef.get(r.to) }));
  for (const s of spans) if (s.a0 == null || s.a1 == null) notes.push(`영역 ${s.r.n} 「${clip(s.r.name, 20)}」 의 범위 ${s.r.from}~${s.r.to} 가 예시 본문 문단이 아닙니다 — 견주지 않음`);
  const firstB = (a0, a1) => { for (let i = a0; i <= a1; i++) if (a2b[i] >= 0) return a2b[i]; return -1; };
  const bStarts = spans.map((s) => (s.a0 == null ? -1 : firstB(s.a0, s.a1)));
  const bSpan = (k) => {
    if (bStarts[k] < 0) return null;
    let end = B.length - 1;
    for (let q = k + 1; q < spans.length; q++) if (bStarts[q] >= 0) { end = bStarts[q] - 1; break; }
    return [k === 0 ? 0 : bStarts[k], end];
  };
  const startIdx = spans.filter((s) => s.a0 != null).map((s) => s.a0);
  const exPages = pageStates(EX, startIdx);
  const rbPages = pageStates(RBv, bStarts.filter((x) => x >= 0));

  const regions = [];
  const items = Object.fromEntries(FIDELITY_KINDS.map((k) => [k, { same: 0, diff: 0 }]));
  const diffCounts = Object.fromEntries(FIDELITY_KINDS.map((k) => [k, 0]));
  const majorCounts = Object.fromEntries(FIDELITY_KINDS.map((k) => [k, 0]));
  let regionsMajorSame = 0;
  for (const [k, s] of spans.entries()) {
    const head = { n: s.r.n ?? k + 1, name: s.r.name ?? '', from: s.r.from, to: s.r.to };
    if (s.a0 == null || s.a1 == null) { regions.push({ ...head, verdict: 'skipped', page_parts: null, diffs: [] }); continue; }
    const span = bSpan(k);
    const diffs = []; const counts = Object.fromEntries(FIDELITY_KINDS.map((x) => [x, 0]));
    const majors = Object.fromEntries(FIDELITY_KINDS.map((x) => [x, 0]));
    // minor = 보이는 모양이 같은 차이(빈 줄의 스타일 이름 · 빈 줄의 빈칸) — 웹 카드는 큰 차이부터 보인다
    // [hwpx-cowork] 2026-12-19 L7 lab = { example, rebuilt } 사람이 읽는 글(값과 다를 때만 example_label·rebuilt_label 로 싣는다)
    const add = (kind, where, ex, rb, note = '', minor = false, lab = null) => {
      counts[kind]++; if (!minor) majors[kind]++;
      if (diffs.filter((d) => d.kind === kind).length >= diffMax) return;
      const d = { kind, where, example: short(ex), rebuilt: short(rb), ...(note ? { note } : {}), ...(minor ? { minor: true } : {}) };
      if (lab) { const le = clip(lab.example, 80); const lr = clip(lab.rebuilt, 80); if (le && le !== d.example) d.example_label = le; if (lr && lr !== d.rebuilt) d.rebuilt_label = lr; }
      diffs.push(d);
    };
    if (!span) {
      add('text', { example: s.r.from, rebuilt: null }, `${s.a1 - s.a0 + 1}문단`, '없음', '이 영역의 문단이 다른 문서에 하나도 없다');
    } else {
      compareRegion({ A, B, a2b, a0: s.a0, a1: s.a1, b0: span[0], b1: span[1], EX, RB: RBv, add });
    }
    // 영역 시작의 쪽 상태
    const pe = exPages.get(s.a0) || null; const pr = span ? rbPages.get(bStarts[k]) || null : null;
    let ppSame = true;
    if (pe && pr) {
      for (const key of PAGE_PART_KEYS) {
        const x = ppText(key, pe[key]); const y = ppText(key, pr[key]);
        if (x !== y) {
          ppSame = false;
          // 'k=v k=v …' 꼴(구역 감추기 설정 등)은 다른 칸만 보인다(40자로 자르면 차이가 잘린다)
          let ex = x; let rb = y;
          if (/^\w+=\S* /.test(x) && /^\w+=\S* /.test(y)) { const ta = x.split(' '); const tb = y.split(' '); const keys = ta.map((t, i) => (t !== tb[i] ? i : -1)).filter((i) => i >= 0); ex = keys.map((i) => ta[i]).join(' '); rb = keys.map((i) => tb[i]).join(' '); }
          const pl = (v, raw) => `${PART_KO[key] || key} ${key === 'visibility' ? partValueLabel(key, raw) : partValueLabel(key, v)}`;
          add('page_part', { example: s.r.from, rebuilt: B[bStarts[k]]?.ref ?? null }, `${key} ${ex}`, `${key} ${rb}`, '영역 시작에 유효한 값', false, { example: pl(pe[key], ex), rebuilt: pl(pr[key], rb) });
        }
      }
    } else if (pe && !pr) ppSame = false;
    const total = FIDELITY_KINDS.reduce((n, x) => n + counts[x], 0);
    for (const x of FIDELITY_KINDS) { items[x][counts[x] ? 'diff' : 'same']++; diffCounts[x] += counts[x]; majorCounts[x] += majors[x]; }
    const trunc = Object.fromEntries(FIDELITY_KINDS.filter((x) => counts[x] > diffMax).map((x) => [x, counts[x] - diffMax]));
    const majorTotal = FIDELITY_KINDS.reduce((n, x) => n + majors[x], 0);
    if (!majorTotal) regionsMajorSame++;
    regions.push({ ...head, verdict: total ? 'diff' : 'same', ...(total && !majorTotal ? { minor_only: true } : {}),
      rebuilt_range: span ? { from: B[span[0]]?.ref ?? null, to: B[span[1]]?.ref ?? null } : null,
      page_parts: { example: pe ? pageSummary(pe) : null, rebuilt: pr ? pageSummary(pr) : null, same: ppSame,
        ...(ppSame ? {} : { example_label: pe ? pageLabels(pe) : null, rebuilt_label: pr ? pageLabels(pr) : null }) },
      counts: Object.fromEntries(FIDELITY_KINDS.filter((x) => counts[x]).map((x) => [x, counts[x]])),
      ...(Object.keys(trunc).length ? { truncated: trunc } : {}),
      diffs });
  }
  // 문서 전체: 구역·부호 셈
  const inv = (codes) => { const m = {}; for (const c of codes) { const key = invKey(c); m[key] = (m[key] || 0) + 1; } return m; };
  const ce = inv(EX.codes); const cr = inv(RB.codes);
  const codeDiff = [...new Set([...Object.keys(ce), ...Object.keys(cr)])].sort().filter((x) => (ce[x] || 0) !== (cr[x] || 0)).map((x) => `${x} ${ce[x] || 0}→${cr[x] || 0}`);
  // [hwpx-cowork] 2026-12-19 L7 같은 차이를 사람이 읽는 말로(부호 이름 · 예시 n · 재현 n) — codes.diff 와 같은 차례
  const invName = new Map(); for (const c of [...EX.codes, ...RB.codes]) { const k = invKey(c); if (!invName.has(k)) invName.set(k, codeLabel({ ...c, text: null }).replace(/ (빈 글|「.*」)$/, '')); }
  const codeDiffLabel = [...new Set([...Object.keys(ce), ...Object.keys(cr)])].sort().filter((x) => (ce[x] || 0) !== (cr[x] || 0)).map((x) => `${invName.get(x) || x} 예시 ${ce[x] || 0} · 재현 ${cr[x] || 0}`);
  const secDiff = [];
  for (let i = 0; i < Math.max(EX.sections.length, RB.sections.length); i++) {
    const a = EX.sections[i]; const b = RB.sections[i];
    if (!a || !b) { secDiff.push(`s${i} ${a ? '있음' : '없음'}→${b ? '있음' : '없음'}`); continue; }
    for (const key of Object.keys(a)) if (String(a[key]) !== String(b[key])) secDiff.push(`s${i} ${key} ${a[key]}→${b[key]}`);
  }
  const unmatchedA = []; for (let i = 0; i < A.length; i++) if (a2b[i] < 0) unmatchedA.push(i);
  const usedB = new Set(Array.from(a2b).filter((x) => x >= 0));
  const unmatchedB = []; for (let j = 0; j < B.length; j++) if (!usedB.has(j)) unmatchedB.push(j);
  const regionsSame = regions.filter((r) => r.verdict === 'same').length;
  return {
    regions,
    document: {
      sections: { example: EX.sections.length, rebuilt: RB.sections.length, diff: secDiff },
      paragraphs: { example: A.length, rebuilt: B.length, unmatched_example: unmatchedA.length, unmatched_rebuilt: unmatchedB.length },
      codes: { example: ce, rebuilt: cr, diff: codeDiff, diff_label: codeDiffLabel },
      pages: { example: null, rebuilt: null },
    },
    summary: { regions: regions.length, regions_same: regionsSame, regions_same_but_minor: regionsMajorSame - regionsSame, regions_skipped: regions.filter((r) => r.verdict === 'skipped').length, items, diff_counts: diffCounts, major_counts: majorCounts },
    notes,
  };
}

/** [hwpx-cowork] 2026-12-20 H3 본문 문단에서 시작하는 누름틀(CLICK_HERE)마다 { name, from(시작 문단), n(덮는 본문 문단 수) } — 문서 차례 */
function clickSpans(doc) {
  const out = [];
  doc.sections.forEach((sec, si) => {
    const x = sec.xml; const paras = sec.bodyParas;
    const at = (pos) => paras.findIndex((p) => p.start <= pos && pos < p.end);
    for (const m of x.matchAll(/<hp:fieldBegin\b[^>]*>/g)) {
      if (!/\btype="CLICK_HERE"/.test(m[0])) continue;
      const id = /\sid="(\d+)"/.exec(m[0])?.[1]; if (!id) continue;
      const i = at(m.index); const e = x.indexOf(`beginIDRef="${id}"`, m.index); const j = e >= 0 ? at(e) : -1;
      if (i < 0 || j < 0) continue;
      out.push({ name: /\sname="([^"]*)"/.exec(m[0])?.[1] || '', from: `s${si}/p${i}`, n: j - i + 1 });
    }
  });
  return out;
}
const invKey = (c) => {
  if (c.kind === 'header' || c.kind === 'footer') return `${c.kind}:${c.props.apply_to}`;
  if (c.kind === 'page_hiding') return `page_hiding:${(c.props.hide || []).join('+')}`;
  if (c.kind === 'page_number') return `page_number:${c.props.position}:${c.props.format}:${c.props.side_char}`;
  if (c.kind === 'new_number' || c.kind === 'auto_number') return `${c.kind}:${c.props.num_type}`;
  if (c.kind === 'field') return `field:${c.props.type}`;
  if (c.kind === 'columns') return `columns:${c.props.count}`;
  return c.kind;
};
// [hwpx-cowork] 2026-12-19 L7 쪽 설정 칸마다 사람이 읽는 글(pageSummary 와 같은 칸)
const pageLabels = (p) => Object.fromEntries(Object.entries(pageSummary(p)).map(([k, v]) => [k, partValueLabel(k, v)]));
const pageSummary = (p) => ({ header: p.header, footer: p.footer, page_number: p.page_number, hide: p.hide || null, new_page_number: p.new_page_number || null, section: p.section, paper: p.paper, margin: p.margin, start_num: p.start_num });

/** 영역 하나의 줄들을 견준다 — 맞춘 짝은 글·스타일·모양·개체·표·부호를, 맞지 않은 줄은 빠짐·더함으로 */
function compareRegion({ A, B, a2b, a0, a1, b0, b1, EX, RB, add }) {
  const usedB = new Set();
  // 부호: 영역 안의 부호를 열쇠마다 모아 차례대로 짝짓고, 짝의 줄이 맞춘 자리인지 본다
  const exCodes = []; const rbCodes = [];
  for (let i = a0; i <= a1; i++) for (const c of A[i].codes) exCodes.push({ i, c });
  for (let j = b0; j <= b1; j++) for (const c of B[j].codes) rbCodes.push({ j, c });
  for (let i = a0; i <= a1; i++) {
    const a = A[i]; const j = a2b[i];
    if (j < 0 || j < b0 || j > b1) {
      add('text', { example: a.ref, rebuilt: null }, a.text || (a.objs.length ? `[${a.objs.map(objShort).join(',')}]` : '(빈 줄)'), '없음', '예시의 이 문단이 없다');
      continue;
    }
    usedB.add(j);
    comparePair(a, B[j], EX, RB, add);
  }
  for (let j = b0; j <= b1; j++) {
    if (usedB.has(j)) continue;
    const b = B[j];
    add('text', { example: null, rebuilt: b.ref }, '없음', b.text || (b.objs.length ? `[${b.objs.map(objShort).join(',')}]` : '(빈 줄)'), '예시에 없는 문단');
  }
  // 부호 짝짓기
  const group = (list) => { const m = new Map(); for (const x of list) { const k = x.c.key; if (!m.has(k)) m.set(k, []); m.get(k).push(x); } return m; };
  const ge = group(exCodes); const gr = group(rbCodes);
  for (const k of new Set([...ge.keys(), ...gr.keys()])) {
    const xs = ge.get(k) || []; const ys = gr.get(k) || [];
    const n = Math.min(xs.length, ys.length);
    for (let q = 0; q < n; q++) {
      const x = xs[q]; const y = ys[q];
      const want = a2b[x.i];
      const nestedSame = x.c.nested === y.c.nested;
      if (want !== y.j || !nestedSame) add('code', { example: x.c.ref, rebuilt: y.c.ref }, `${k} @${x.c.ref}`, `${k} @${y.c.ref}`, '자리가 다르다', false, { example: x.c.label, rebuilt: y.c.label });
    }
    for (let q = n; q < xs.length; q++) add('code', { example: xs[q].c.ref, rebuilt: null }, k, '없음', '예시의 부호가 없다', false, { example: xs[q].c.label, rebuilt: '없음' });
    for (let q = n; q < ys.length; q++) add('code', { example: null, rebuilt: ys[q].c.ref }, '없음', k, '예시에 없는 부호', false, { example: '없음', rebuilt: ys[q].c.label });
  }
}

function comparePair(a, b, EX, RB, add) {
  const where = { example: a.ref, rebuilt: b.ref };
  // 글
  if (a.text !== b.text) {
    const same = clip(a.text) === clip(b.text);
    const slot = /\{\{[^}]+\}\}/.test(a.text) && !/\{\{[^}]+\}\}/.test(b.text);
    add('text', where, same ? visible(a.text) : a.text, same ? visible(b.text) : b.text, same ? `빈칸·탭만 다름(글자 수 ${[...a.text].length}→${[...b.text].length})` : slot ? '예시의 {{자리}} 글이 바뀜' : '', same && !a.text.trim() && !b.text.trim());
  }
  // 스타일
  const sa = EX.styles.get(a.styleId) ?? `#${a.styleId}`; const sb = RB.styles.get(b.styleId) ?? `#${b.styleId}`;
  const blank = (r) => !r.text.trim() && !r.objs.length && !r.nested.length;
  if (sa !== sb) add('style', where, sa, sb, blank(a) && blank(b) ? '빈 줄(높이·나눔은 shape 가 따로 견줌)' : '', blank(a) && blank(b));
  // 모양
  shapeDiff(a, b, where, add, '');
  // 개체(이 문단에 붙은 것)
  objDiff(a.objs, b.objs, where, add, '');
  // 안 문단(표 칸·글상자·캡션)
  const na = a.nested; const nb = b.nested;
  if (na.length !== nb.length) add('text', where, `안 문단 ${na.length}`, `안 문단 ${nb.length}`, '표 칸·글상자·캡션 안 문단 수');
  const n = Math.min(na.length, nb.length);
  let nText = 0; let nStyle = 0;
  for (let q = 0; q < n; q++) {
    const x = na[q]; const y = nb[q]; const w = { example: x.ref, rebuilt: y.ref };
    if (x.text !== y.text) {
      const same = clip(x.text) === clip(y.text);
      const slot = /\{\{[^}]+\}\}/.test(x.text) && !/\{\{[^}]+\}\}/.test(y.text);
      add('text', w, same ? visible(x.text) : x.text, same ? visible(y.text) : y.text, `안 문단${same ? ` — 빈칸·탭만 다름` : slot ? ' — 예시의 {{자리}} 글이 바뀜' : ''}`); nText++;
    }
    const xs = EX.styles.get(x.styleId) ?? `#${x.styleId}`; const ys = RB.styles.get(y.styleId) ?? `#${y.styleId}`;
    if (xs !== ys) { add('style', w, xs, ys, '안 문단'); nStyle++; }
    shapeDiff(x, y, w, add, '안 문단');
    objDiff(x.objs, y.objs, w, add, '안 문단');
  }
  // 표
  const ta = a.tables; const tb = b.tables;
  if (ta.length !== tb.length) add('table', where, `표 ${ta.length}`, `표 ${tb.length}`, '이 문단(안 포함)의 표 수');
  for (let q = 0; q < Math.min(ta.length, tb.length); q++) tableDiff(ta[q], tb[q], add);
}

function shapeDiff(a, b, where, add, tag) {
  if (a.paraKey !== b.paraKey) {
    const pa = a.para || {}; const pb = b.para || {};
    const keys = [...new Set([...Object.keys(pa), ...Object.keys(pb)])].filter((k) => !sameVal(pa[k], pb[k]));
    if (keys.length) add('shape', where, keys.map((k) => `${k} ${short(pa[k])}`).join(' · '), keys.map((k) => `${k} ${short(pb[k])}`).join(' · '), `${tag ? `${tag} ` : ''}문단 모양`, false,
      { example: keys.map((k) => paraKV(k, pa[k])).join(' · '), rebuilt: keys.map((k) => paraKV(k, pb[k])).join(' · ') });
  }
  if (a.text === b.text) {
    const n = Math.min(a.chars.length, b.chars.length);
    let first = -1; let cnt = 0;
    for (let k = 0; k < n; k++) if (a.chars[k].key !== b.chars[k].key) { cnt++; if (first < 0) first = k; }
    if (cnt) {
      const x = a.chars[first]; const y = b.chars[first];
      const keys = CHAR_KEYS.filter((k) => JSON.stringify(k === 'font' ? x.c?.fonts ?? x.c?.font : x.c?.[k]) !== JSON.stringify(k === 'font' ? y.c?.fonts ?? y.c?.font : y.c?.[k]));
      const val = (c, k) => (k === 'font' ? Object.values(c?.fonts || {}).join('/') || c?.font : c?.[k]);
      add('shape', where, `「${x.ch}」 ${keys.map((k) => `${k} ${val(x.c, k)}`).join(' · ')}`, `「${y.ch}」 ${keys.map((k) => `${k} ${val(y.c, k)}`).join(' · ')}`, `${tag ? `${tag} ` : ''}글자 모양 ${cnt}글자 다름(첫 글자 ${first + 1}번째 — ${keys.join(',')})`, false,
        { example: `「${x.ch}」 ${keys.map((k) => charKV(k, val(x.c, k))).join(' · ')}`, rebuilt: `「${y.ch}」 ${keys.map((k) => charKV(k, val(y.c, k))).join(' · ')}` });
    }
    if (a.empty || b.empty) {
      const x = a.empty?.sizePt ?? null; const y = b.empty?.sizePt ?? null;
      if (x !== y) add('shape', where, `빈 줄 ${x}pt`, `빈 줄 ${y}pt`, `${tag ? `${tag} ` : ''}빈 문단 글자 크기`);
    }
  }
}

function objDiff(xa, xb, where, add, tag) {
  const sa = xa.map(objShort).join(', '); const sb = xb.map(objShort).join(', ');
  const pa = xa.map((o) => o.pos || '').join('|'); const pb = xb.map((o) => o.pos || '').join('|');
  if (sa !== sb) add('object', where, sa || '없음', sb || '없음', `${tag ? `${tag} ` : ''}개체 종류·크기`, false, { example: xa.map(objLabel).join(', ') || '없음', rebuilt: xb.map(objLabel).join(', ') || '없음' });
  else if (pa !== pb) add('object', where, pa, pb, `${tag ? `${tag} ` : ''}개체 자리(글자처럼·기준·맞춤)`, false, { example: xa.map((o) => posLabel(o.pos)).join(' | '), rebuilt: xb.map((o) => posLabel(o.pos)).join(' | ') });
}

function tableDiff(x, y, add) {
  const where = { example: x.key, rebuilt: y.key };
  for (const k of Object.keys(x.head)) if (x.head[k] !== y.head[k]) add('table', where, `${k} ${x.head[k]}`, `${k} ${y.head[k]}`, '표', false, { example: tableKV(k, x.head[k]), rebuilt: tableKV(k, y.head[k]) });
  if (x.head.grid !== y.head.grid || x.cells.length !== y.cells.length) { if (x.cells.length !== y.cells.length) add('table', where, `칸 ${x.cells.length}`, `칸 ${y.cells.length}`, '칸 수'); return; }
  const byAt = new Map(y.cells.map((c) => [c.at, c]));
  const diffKeys = new Map(); let first = null; let cnt = 0;
  for (const c of x.cells) {
    const d = byAt.get(c.at);
    if (!d) { cnt++; if (!first) first = { c, d: null, keys: ['at'] }; continue; }
    const keys = Object.keys(c).filter((k) => c[k] !== d[k]);
    if (keys.length) { cnt++; for (const k of keys) diffKeys.set(k, (diffKeys.get(k) || 0) + 1); if (!first) first = { c, d, keys }; }
  }
  if (cnt) {
    const ks = first.keys;
    const cellAt = (at) => { const [r, c] = String(at).split(','); return `칸 ${Number(r) + 1}행 ${Number(c) + 1}열`; };
    add('table', where, `칸 ${first.c.at} ${ks.map((k) => `${k} ${first.c[k]}`).join(' · ')}`, first.d ? `칸 ${first.d.at} ${ks.map((k) => `${k} ${first.d[k]}`).join(' · ')}` : '없음',
      `칸 ${cnt}개 다름(${[...diffKeys].map(([k, n]) => `${k} ${n}`).join(' · ')})`, false,
      { example: `${cellAt(first.c.at)} ${ks.filter((k) => k !== 'at').map((k) => tableKV(k, first.c[k])).join(' · ')}`, rebuilt: first.d ? `${cellAt(first.d.at)} ${ks.filter((k) => k !== 'at').map((k) => tableKV(k, first.d[k])).join(' · ')}` : '없음' });
  }
}

