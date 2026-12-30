// 표(hp:tbl) 구조 읽기와 새 표 XML 만들기.
// 읽기: 구역 토큰을 한 번 훑어 표마다 행·열 수, 셀 주소(hp:cellAddr)·합침(hp:cellSpan), 셀 문단, 캡션 문단을 모은다.
// 만들기: 문서의 기존 표 모양(셀 테두리·문단 모양·글자 모양·여백)을 빌려 같은 꼴의 표를 만든다(한글 2022 로 열림 확인).
// 캡션은 hp:caption(자동 번호) — 문단 조립은 doc.js insertTableAfter.
import { attrs, escapeAttr } from './xmlscan.js';

const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };

/**
 * [hwpx-cowork] 2026-12-20 읽기 보기의 칸 글(사용자 결정): 칸 안 문단 경계 = '\n', 문단 안 줄바꿈(hp:lineBreak) = ' ⏎ '(본문 보기와 같은 표지).
 * 쓰기도 같은 뜻이다 — 새 표 rows·줄 넣기 values 의 '\n' = 칸 안 문단 나눔, ⏎ = 문단 안 줄바꿈(server/mcp2/ops.js viewBreaks 'cell' 이 ⏎ 를 줄 구분자로 바꾼다).
 * cell = doc.tables() 의 칸({ texts?, text }) — texts(문단마다의 글)가 없으면 text 그대로(예전 꼴)
 */
export function cellShownText(cell) {
  if (!Array.isArray(cell?.texts)) return String(cell?.text ?? '');
  return cell.texts.map((t) => String(t ?? '').replace(/[ \t]*\n[ \t]*/g, ' ⏎ ')).join('\n');
}

/**
 * [hwpx-cowork] 2026-12-21 쓰는 칸 글의 뜻(사용자 결정 — 엔진·REST 도 MCP 와 같은 뜻): '\n'(과 문단 구분자) = 칸 안 문단 나눔,
 * 줄 구분자(LINE_SEP) = 문단 안 줄바꿈(hp:lineBreak — engine/xmlscan.js hpInlineXml 이 쓴다). 12-20 까지는 '\n' = 문단 안 줄바꿈, 문단 구분자 = 칸 안 문단이었다 —
 * 그때 저장된 표 제안은 서버가 문서를 처음 열 때 한 번 옮긴다(server/service.js _migrateCellBreaks · 아래 legacyCellText).
 * 새 표(tableXml)·줄·칸 넣기(table-edit.js blankCell)·열 너비 어림(columnWidths)이 함께 쓴다 — 칸 글을 문단으로 가르는 새 길도 이것을 거친다
 */
export const PARA_SEP = String.fromCharCode(0x2029);
export const LINE_SEP = String.fromCharCode(0x2028);
const CELL_PARA_SPLIT = new RegExp(`[\\n${PARA_SEP}]`);
const CELL_LINE_SPLIT = new RegExp(`[\\n${PARA_SEP}${LINE_SEP}]`);
/** 칸 글 → 칸 안 문단마다의 글(문단 안 줄바꿈은 줄 구분자로 남는다) */
export function cellParagraphs(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split(CELL_PARA_SPLIT);
}
/** 12-20 까지의 뜻으로 적힌 칸 글('\n' = 문단 안 줄바꿈, 문단 구분자 = 칸 안 문단) → 지금 뜻('\n' = 칸 안 문단, 줄 구분자 = 문단 안 줄바꿈) */
export function legacyCellText(text) {
  return typeof text !== 'string' ? text : text.replace(/\r\n?/g, '\n').replaceAll('\n', LINE_SEP).replaceAll(PARA_SEP, '\n');
}

/**
 * 구역의 표 목록(문서 순서, 셀 안의 중첩 표 포함)과 문단 → 셀/캡션 연결.
 * 표를 직접 품은 문단(가장 가까운 hp:p)이 표의 주인이고 key = `${주인 ref}#t${주인 안 순번}`.
 * @returns {{ tables: object[], cellOf: Map<object, object>, captionOf: Map<object, object> }}
 */
export function scanTables(sec) {
  const { xml, tokens } = sec;
  // [hwpx-cowork] 나눔을 지워 이은 본문 기록은 물리 문단(member)마다 여는 태그가 있다 — 모두 그 기록으로(표 번호 #t 가 기록 안에서 이어진다)
  const paraByTok = new Map();
  for (const p of sec.paras) { if (p.members) for (const m of p.members) paraByTok.set(m.openTok, p); else paraByTok.set(p.openTok, p); }
  const tables = []; const cellOf = new Map(); const captionOf = new Map(); const perOwner = new Map(); const hiddenPerOwner = new Map();
  const stack = [];
  for (let ti = 0; ti < tokens.length; ti++) {
    const t = tokens[ti];
    if (t.type === 'close') {
      let fr = stack.pop();
      while (fr && fr.name !== t.name) fr = stack.pop();
      if (fr && fr.name === 'hp:tbl' && fr.table) fr.table.end = t.end;
      if (fr && fr.name === 'hp:tc' && fr.cell) fr.cell.end = t.end;
      continue;
    }
    if (t.type !== 'open' && t.type !== 'selfclose') continue;
    const top = stack[stack.length - 1];
    const fr = { name: t.name };
    if (t.name === 'hp:p') {
      const p = paraByTok.get(ti); fr.para = p;
      // 가장 가까운 문단·셀·캡션 중 무엇 안에 있는가(셀 안 글상자의 문단은 셀 문단이 아니다)
      for (let i = stack.length - 1; i >= 0 && p; i--) {
        const f = stack[i];
        if (f.name === 'hp:p') break;
        if (f.name === 'hp:tc' && f.cell) { f.cell.paras.push(p); cellOf.set(p, f.cell); break; }
        if (f.name === 'hp:caption' && f.table) { f.table.captionParas.push(p); captionOf.set(p, f.table); break; }
      }
    } else if (t.name === 'hp:tbl') {
      let owner = null;
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].name === 'hp:p') { owner = stack[i].para; break; }
      if (owner) {
        const a = attrs(xml, t);
        // [hwpx-cowork] 변경 추적으로 지운 표(주인 문단 run 의 표 anchor 가 del, 또는 주인이 지운 개체 안 문단)는 최종본에 없다 — 번호를 따로
        // ('#d{k}') 매겨 보이는 표의 번호(#t — 칸 문단 sig·표 열쇠)가 평탄화 사본과 같게
        const hidden = !!owner.hidden || owner.anchors.some((x) => x.kind === 'ctrl' && x.start === t.start && x.del);
        const counter = hidden ? hiddenPerOwner : perOwner;
        const index = counter.get(owner) || 0; counter.set(owner, index + 1);
        fr.table = {
          key: `${owner.ref}#${hidden ? 'd' : 't'}${index}`, ref: owner.ref, index, owner, rows: int(a.get('rowCnt')), cols: int(a.get('colCnt')),
          attrs: a, start: t.start, openEnd: t.end, end: t.end, parts: {}, captionParas: [], cells: [], ...(hidden ? { hidden: true } : {}),
        };
        tables.push(fr.table);
      }
    } else if (top && top.table && !top.cell && (t.name === 'hp:tr' || t.name === 'hp:caption') && top.name === 'hp:tbl') {
      fr.table = top.table;
      // [hwpx-cowork] 2026-11-27 캡션 자리(side·폭·간격 — 여는 태그). 칸 안 표의 캡션은 그 표 자신의 hp:tbl 아래에서만 잡힌다
      if (t.name === 'hp:caption') top.table.captionTag = xml.slice(t.start, t.end);
    } else if (t.name === 'hp:subList' && top && top.name === 'hp:caption' && top.table && !top.cell) {
      top.table.captionSubList = attrs(xml, t);   // 옆(왼쪽·오른쪽) 캡션의 세로 맞춤 = 캡션 목록의 vertAlign
    } else if (t.name === 'hp:tc' && top && top.name === 'hp:tr' && top.table) {
      const a = attrs(xml, t);
      fr.cell = { table: top.table, row: null, col: null, rowSpan: 1, colSpan: 1, header: a.get('header') === '1', attrs: a, start: t.start, end: t.end, paras: [], parts: {} };
      top.table.cells.push(fr.cell);
    } else if (top && top.name === 'hp:tbl' && top.table) {
      top.table.parts[t.name] = xml.slice(t.start, t.end); // hp:sz, hp:pos, hp:outMargin, hp:inMargin …
    } else if (top && top.name === 'hp:tc' && top.cell) {
      const c = top.cell; const a = attrs(xml, t);
      if (t.name === 'hp:cellAddr') { c.col = int(a.get('colAddr')); c.row = int(a.get('rowAddr')); }
      else if (t.name === 'hp:cellSpan') { c.colSpan = int(a.get('colSpan'), 1); c.rowSpan = int(a.get('rowSpan'), 1); }
      else if (t.name === 'hp:cellSz') { c.width = int(a.get('width')); c.height = int(a.get('height')); }
      if (t.type === 'open' && t.name === 'hp:subList') c.subListAttrs = a;
      c.parts[t.name] = t.type === 'selfclose' ? xml.slice(t.start, t.end) : null;
    }
    if (t.type === 'open') stack.push(fr);
  }
  return { tables, cellOf, captionOf };
}

/** 구역 본문 폭(HWPUNIT) = 용지 폭 − 좌우 여백 − 제본 여백(단이 여럿이면 한 단 폭). */
export function sectionTextWidth(sec) {
  const pp = /<hp:pagePr\b[^>]*>/.exec(sec.xml);
  const mg = /<hp:pagePr\b[^>]*>\s*<hp:margin\b[^>]*>/.exec(sec.xml);
  if (!pp) return 42520;
  const g = (s, k) => int((new RegExp(`\\b${k}="(-?\\d+)"`).exec(s) || [])[1]);
  const w = g(pp[0], 'width'); const h = g(pp[0], 'height');
  // 한글은 세로 용지를 landscape="WIDELY" 로 쓴다(표본 문서 모두). NARROWLY(가로)는 긴 변이 폭.
  const landscape = (/\blandscape="(\w+)"/.exec(pp[0]) || [])[1];
  const pageW = landscape === 'NARROWLY' ? Math.max(w, h) : w;
  const m = mg ? mg[0].slice(mg[0].indexOf('<hp:margin')) : '';
  let tw = pageW - g(m, 'left') - g(m, 'right') - g(m, 'gutter');
  const col = /<hp:colPr\b[^>]*>/.exec(sec.xml);
  const n = col ? int((/\bcolCount="(\d+)"/.exec(col[0]) || [])[1], 1) : 1;
  if (n > 1) tw = Math.floor((tw - int((/\bsameGap="(\d+)"/.exec(col[0]) || [])[1]) * (n - 1)) / n);
  return tw > 2000 ? tw : 42520;
}

/** 구역 본문 높이(HWPUNIT, 대략) = 용지 높이 − 위·아래 여백 − 머리말·꼬리말 */
export function sectionTextHeight(sec) {
  const pp = /<hp:pagePr\b[^>]*>/.exec(sec.xml);
  const mg = /<hp:pagePr\b[^>]*>\s*<hp:margin\b[^>]*>/.exec(sec.xml);
  if (!pp) return 65000;
  const g = (s, k) => int((new RegExp(`\\b${k}="(-?\\d+)"`).exec(s) || [])[1]);
  const w = g(pp[0], 'width'); const h = g(pp[0], 'height');
  const landscape = (/\blandscape="(\w+)"/.exec(pp[0]) || [])[1];
  const pageH = landscape === 'NARROWLY' ? Math.min(w, h) : h;
  const m = mg ? mg[0].slice(mg[0].indexOf('<hp:margin')) : '';
  const th = pageH - g(m, 'top') - g(m, 'bottom') - g(m, 'header') - g(m, 'footer');
  return th > 5000 ? th : 65000;
}

/** 원본 표 셀 격자에서 (r, c) 를 덮는 셀 */
export function cellAt(table, r, c) {
  return table.cells.find((x) => x.row != null && r >= x.row && r < x.row + x.rowSpan && c >= x.col && c < x.col + x.colSpan) || null;
}

/**
 * 캡션 글 앞에 사람이 적은 번호를 뗀다 — 번호는 캡션의 자동 번호(hp:autoNum)가 단다. label = '표' | '그림'.
 * '[표 3] 제목'·'<표 3> 제목'·'표 3. 제목'·'표3 제목'·'표 3-1. 제목'·'표. 제목'·'[표 ] 제목' → '제목'. '표본 설계'·'그림자' 같은 낱말은 그대로.
 */
export function stripCaptionNumber(text, label = '표') {
  const L = label === '그림' ? '그림' : '표';
  const re = new RegExp(`^\\s*(?:[[<〈《(（【]\\s*${L}\\s*[\\d\\-.]*\\s*[\\]>〉》)）】]|${L}\\s*\\d+(?:[-.]\\d+)*(?:\\s*[.:：)]|\\s|$)|${L}\\s*[.:：])\\s*`);
  return String(text ?? '').replace(re, '').trim();
}

/** 숫자 칸('1,234'·'-0.12'·'45.6%'·'▲0.05')인가 — 빈 칸·'-' 는 판정에서 뺀다 */
export function isNumericCell(text) { return /^[-−+▲▼△▽]?\s*[\d,]*\.?\d+\s*%?$/.test(String(text).trim()); }

/** 열마다 본문 칸(머리행 아래)이 모두 숫자인가 — 숫자 열은 오른쪽 정렬(표준서식 §4) */
export function numericColumns(rows, headerRows) {
  const nCols = Math.max(...rows.map((r) => r.length));
  const out = [];
  for (let c = 0; c < nCols; c++) {
    const vals = rows.slice(headerRows).map((r) => String(r[c] ?? '').trim()).filter((v) => v && v !== '-' && v !== '−');
    out.push(vals.length > 0 && vals.every(isNumericCell));
  }
  return out;
}

// [hwpx-cowork] 2026-12-30 합계 줄(위 줄들을 모은 줄 — 합계·소계·총계·누계·평균·Total …) 알아보기. 본보기 표의 합계 줄 꼴을 합계가 아닌 새 줄에 옮기지 않으려고 본다(engine/doc.js _tableStyle).
// 글머리와 괄호 안 단위는 떼고 본다('▷ 합계'·'합계(A+B)'·'(소계)'). 첫 글 칸은 앞뒤 말이 붙은 것도('지출 합계'·'합계 금액'·'학부 전체'·'Grand Total'), 그 뒤 글 칸(첫 열이 세로로 합친 분류일 때)은 그 말뿐일 때만.
// 글자를 벌려 쓴 낱말('설 계'·'계 약 금 액')과 '단계·회계·연계'는 합계가 아니다. 공개 문서 183개의 표 1,321개(본문 줄 8,439)로 확인. 수를 더해 보고 알아내지 않는다(2026-12-30 사용자 지시 — 합계는 드물다, 적힌 글과 수를 그대로 옮긴다). 여기에 없는 이름('총 인원'·'전국')은 보통 줄이고, 표 op 의 total_row 로 정할 수 있다
const SUM_WORD = '(?:총\\s*합\\s*계|합\\s*계|소\\s*계|총\\s*계|누\\s*계|총\\s*[합액점원]|合\\s*[計计]|小\\s*[計计]|[總総总]\\s*[計计]|累\\s*[計计])';
const SUM_EN = '(?:(?:grand|sub|overall|net)[\\s-]*)?totals?';
const SUM_ONLY = new RegExp(`^(?:${SUM_WORD}|계|[計计]|${SUM_EN}|sum)$`, 'iu');
const SUM_LEAD = new RegExp([`^(?:${SUM_WORD}|${SUM_EN})(?![\\p{L}\\p{N}_])`, '^계(?:[^\\p{L}\\p{N}\\s]|\\s+(?:\\p{N}|\\p{L}{2}))', '^(?:합\\s*계|총\\s*계|누\\s*계)\\s*(?:금액|액|인원|건수|점수)$',
  '^(?:전\\s*체|평\\s*균|average|avg|mean)$', '(?:합\\s*계|소\\s*계|총\\s*계|누\\s*계|[\\p{L}\\p{N})]{2}\\s+(?:계|전체|평균)|(?:수입|지출|세입|세출|수익|비용|자산|부채)계|\\btotals?)$'].join('|'), 'iu');
const sumLabel = (text) => String(text ?? '').trim().slice(0, 81).replace(/^.{81}$/su, '').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s*[(（[［〔<〈].*$/su, '').replace(/[^\p{L}\p{N}]+$/u, '');
/** 줄의 첫 글 칸이 합계 줄 이름인가 */
export const isTotalLabel = (text) => { const s = sumLabel(text); return !!s && (SUM_ONLY.test(s) || SUM_LEAD.test(s)); };
/**
 * 줄마다 합계 줄인가: true 합계 줄 · false 아님(머리행도) · null 빈 줄이라 알 수 없음. rows = 칸 글 2차원 배열(합친 칸이 덮는 자리는 '').
 * lastIs = 끝 줄이 합계 줄인지 부르는 쪽이 정한 값(표 op 의 total_row) — 글보다 앞선다
 */
export function totalRows(rows, headerRows = 0, lastIs = null) {
  let block = false;   // 첫 칸 '합계'가 여러 줄에 걸친 묶음('합계' 아래 첫 칸이 빈 줄 — 건수 줄과 비율 줄)
  const out = rows.map((row, r) => {
    if (r < headerRows) return false;
    const cells = row.map((v) => String(v ?? '').trim()); if (cells.every((v) => !v)) { block = false; return null; }
    if (cells[0]) block = isTotalLabel(cells[0]); if (block) return true;
    const num = cells.findIndex(isNumericCell); const lead = cells.slice(0, num < 0 ? cells.length : num).filter(Boolean);
    return lead.length > 0 && ((!cells[0] && isTotalLabel(lead[0])) || lead.slice(1, 3).some((s) => SUM_ONLY.test(sumLabel(s))));
  });
  if (typeof lastIs === 'boolean' && rows.length > headerRows) out[rows.length - 1] = lastIs;
  return out;
}

/** 글 한 줄의 대략 폭(em): 한글·한자 같은 넓은 글자 1, 빈칸 0.5, 숫자·영문·기호 0.55 */
function lineEm(s) { let w = 0; for (const ch of s) w += ch === ' ' ? 0.5 : ch.codePointAt(0) >= 0x1100 ? 1 : 0.55; return w; }

// [hwpx-cowork] 2026-12-25(9) 한 줄에서 끊지 않을 덩어리의 폭(em): 띄어쓰기로 나눈 덩어리 가운데 숫자·영문('1,553.57'·'R²')은 통째로, 한글이 든 것은 글자 사이에서도 줄이 바뀌므로 KO_CHUNK 자까지
const KO = /[\u1100-\u11ff\u3040-\u30ff\u3130-\u318f\u4e00-\u9fff\uac00-\ud7a3]/; const KO_CHUNK = 3;
const chunkEm = (s) => Math.max(0, ...s.split(/\s+/).map((w) => (KO.test(w) ? Math.min(KO_CHUNK, lineEm(w)) : lineEm(w))));

/**
 * 열 너비(합 = total): 열마다 가장 긴 줄이 한 줄에 들어갈 폭(최소 minCol)을 바라고, 다 들어가면 그 비율로 나누며,
 * 모자라면 좁은 열('순서'·숫자 열)은 바라는 폭 그대로, 넓은 열은 끊지 않을 덩어리의 폭을 먼저 받고 남은 폭을 칸 글의 평균 길이에 비례해 나눈다(긴 글 열만 여러 줄로 접힌다).
 * em = 칸 글자 크기(HWPUNIT), pad = 칸 안 여백 몫.
 * [hwpx-cowork] 2026-12-25(9) 넓은 열끼리 똑같이 나누던 것을 바꿨다: 글 25자 열과 48자 열이 같은 폭이라 AI 가 너비를 손으로 고쳤다(운영 실험 52건의 보통 표 239개 중 28개).
 * 그 표들과 표 꼴 표 290개로 견줌 — 줄 합 3,094 → 2,989, 숫자가 칸 안에서 끊긴 칸 143 → 122, 줄이 준 표 28 · 는 표 2
 */
export function columnWidths(rows, total, { em = 1000, minCol = 2400, pad = 1000 } = {}) {
  const nCols = Math.max(...rows.map((r) => r.length));
  const want = Array.from({ length: nCols }, (_, c) => {
    const longest = Math.max(0, ...rows.flatMap((r) => String(r[c] ?? '').split(CELL_LINE_SPLIT).map(lineEm)));   // [hwpx-cowork] 2026-12-21 칸 안 문단·문단 안 줄바꿈(줄 구분자) 모두 한 줄씩
    return Math.max(minCol, Math.ceil(longest * em) + pad);
  });
  const sum = want.reduce((a, b) => a + b, 0);
  const lines = (c) => rows.flatMap((r) => String(r[c] ?? '').split(CELL_LINE_SPLIT));
  let out;
  if (sum <= total) out = want.map((w) => Math.floor((w * total) / sum));
  else {
    const fixed = new Set(); let share;
    for (;;) {
      share = (total - [...fixed].reduce((a, c) => a + want[c], 0)) / (nCols - fixed.size);
      const more = want.map((_, c) => c).filter((c) => !fixed.has(c) && want[c] <= share);
      if (!more.length) break;
      for (const c of more) fixed.add(c);
    }
    const wide = want.map((_, c) => c).filter((c) => !fixed.has(c)); const room = share * wide.length;
    const base = new Map(wide.map((c) => [c, Math.min(want[c], Math.max(minCol, Math.ceil(Math.max(0, ...lines(c).map(chunkEm)) * em) + pad))]));
    const need = [...base.values()].reduce((a, b) => a + b, 0); const got = new Map();
    if (need >= room) for (const c of wide) got.set(c, (base.get(c) * room) / need);   // 덩어리만으로도 모자라면 그 비율로
    else {
      const mean = new Map(wide.map((c) => [c, lines(c).reduce((a, s) => a + lineEm(s), 0) / rows.length || 0.01])); const all = [...mean.values()].reduce((a, b) => a + b, 0);
      for (const c of wide) got.set(c, base.get(c) + ((room - need) * mean.get(c)) / all);
      // 한 줄 폭보다 많이 받은 몫은 아직 모자란 열로
      for (let k = 0; k < wide.length; k++) {
        const over = wide.filter((c) => got.get(c) > want[c]); if (!over.length) break;
        let spare = 0; for (const c of over) { spare += got.get(c) - want[c]; got.set(c, want[c]); }
        const open = wide.filter((c) => got.get(c) < want[c]); for (const c of open.length ? open : wide) got.set(c, got.get(c) + spare / (open.length || wide.length));
      }
    }
    out = want.map((w, c) => Math.floor(fixed.has(c) ? w : got.get(c)));
  }
  out[nCols - 1] = total - out.slice(0, -1).reduce((a, b) => a + b, 0);
  return out;
}

/** [hwpx-cowork] 2026-12-25(9) 여러 열에 걸친 병합(merges — 'r0c0:r0c5' 꼴들)에 든 칸의 글을 비운 사본: 가로로 합칠 제목·단위 행의 긴 글을 첫 열의 글로 세면 '번호' 열이 62mm 가 된다 */
export function withoutSpans(rows, merges) {
  const wide = (merges || []).map((s) => /^r(\d+)c(\d+):r(\d+)c(\d+)$/.exec(s)?.slice(1).map(Number)).filter((m) => m && m[3] > m[1]); if (!wide.length) return rows;
  const out = rows.map((r) => r.slice()); for (const [r0, a, r1, b] of wide) for (let r = r0; r <= r1; r++) for (let c = a; c <= b; c++) if (out[r] && c < out[r].length) out[r][c] = '';
  return out;
}

/** [hwpx-cowork] 2026-12-25(9) 열 너비를 widths 로 두었을 때 표의 줄 합(행마다 가장 긴 칸의 줄 수를 더한 어림 — 글 폭 셈은 columnWidths 와 같다) */
export function tableLines(rows, widths, { em = 1000, pad = 1000 } = {}) {
  return rows.reduce((n, r) => n + Math.max(1, ...r.map((t, c) => String(t ?? '').split(CELL_LINE_SPLIT).reduce((k, s) => k + Math.max(1, Math.ceil((lineEm(s) * em) / Math.max(1, widths[c] - pad))), 0))), 0);
}

/**
 * 새 표 XML(hp:tbl 하나). 모양 값은 style 에서 받는다.
 * @param {object} o { id, zOrder, rows: string[][], headerRows, width, style, textXml(글 → 인라인 XML), numbering('TABLE'|'NONE'), captionXml(hp:caption 요소 | '') }
 *   merges = 만든 뒤 합칠 칸들('r0c0:r0c5' — 여기서는 합치지 않고 열 너비 셈에서만 뺀다)
 *   totals = 줄마다 합계 줄인지(totalRows — 안 주면 글로 본다). 본보기의 합계 줄 꼴은 새 표의 합계 줄에만 쓴다
 *   style: { tblAttrs: Map, pos, outMargin, inMargin, em(칸 글자 크기), cell(r, c, nRows, nCols, headerRows, { numeric, totals }) → { borderFill, paraPr, styleId, charPr, vertAlign, margin, height, hasMargin, colPr?, colCharPr? } }
 * 열 너비는 글 길이에 맞춘다(columnWidths). 캡션은 한글 순서대로 outMargin 과 inMargin 사이.
 */
function scaleWidths(ws, width) {
  const sum = ws.reduce((a, b) => a + b, 0);
  const out = ws.map((w) => Math.max(1, Math.round((w * width) / sum)));
  out[out.length - 1] += width - out.reduce((a, b) => a + b, 0);
  return out;
}

export function tableXml({ id, zOrder, rows, headerRows, width, style, textXml, numbering = 'NONE', captionXml = '', merges = null, totals = totalRows(rows, headerRows) }) {
  const nRows = rows.length; const nCols = Math.max(...rows.map((r) => r.length));
  // style.colWidths(본보기 표 열 폭 — like, 2026-11-20): 비율대로 표 폭에 맞춘다(합이 표 폭과 같게 끝 열에서 맞춤)
  const widths = Array.isArray(style.colWidths) && style.colWidths.length === nCols ? scaleWidths(style.colWidths, width) : columnWidths(withoutSpans(rows, merges), width, { em: style.em || 1000 });   // merges = 만든 뒤 합칠 칸(너비 셈에만 쓴다)
  const numeric = numericColumns(rows, headerRows);
  const heights = []; const trs = [];
  for (let r = 0; r < nRows; r++) {
    const tcs = []; let rowH = 0;
    for (let c = 0; c < nCols; c++) {
      const s = style.cell(r, c, nRows, nCols, headerRows, { numeric: numeric[c], totals });
      const text = rows[r][c] == null ? '' : String(rows[r][c]);
      rowH = Math.max(rowH, s.height);
      // [hwpx-cowork] 2026-12-21 칸 글의 '\n'(과 문단 구분자) = 칸 안 문단 나눔 — 문단마다 같은 모양, 줄 구분자 = 문단 안 줄바꿈(textXml — cellParagraphs)
      const runOf = (t) => (t ? `<hp:run charPrIDRef="${s.charPr}"><hp:t>${textXml(t)}</hp:t></hp:run>` : `<hp:run charPrIDRef="${s.charPr}"/>`);
      // [hwpx-cowork] 2026-12-20 S3 본보기 칸의 단 정의(s.colPr — hp:ctrl>hp:colPr)는 칸 첫 문단 머리의 제 run 에(한/글·편집기 꼴 — engine/table-edit.js 칸 다시 짓기와 같게)
      const colHead = s.colPr ? `<hp:run charPrIDRef="${s.colCharPr ?? s.charPr}">${s.colPr}</hp:run>` : '';
      const paras = cellParagraphs(text).map((t, i) => `<hp:p id="0" paraPrIDRef="${s.paraPr}" styleIDRef="${s.styleId}" pageBreak="0" columnBreak="0" merged="0">${i === 0 ? colHead : ''}${runOf(t)}</hp:p>`).join('');
      tcs.push(`<hp:tc name="" header="${r < headerRows ? 1 : 0}" hasMargin="${s.hasMargin}" protect="0" editable="0" dirty="0" borderFillIDRef="${s.borderFill}">`
        + `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${s.vertAlign}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`
        + `${paras}</hp:subList>`
        + `<hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/>`
        + `<hp:cellSz width="${widths[c]}" height="${s.height}"/>${s.margin}</hp:tc>`);
    }
    heights.push(rowH); trs.push(`<hp:tr>${tcs.join('')}</hp:tr>`);
  }
  const total = heights.reduce((a, b) => a + b, 0);
  const ta = new Map(style.tblAttrs);
  ta.set('id', String(id)); ta.set('zOrder', String(zOrder)); ta.set('rowCnt', String(nRows)); ta.set('colCnt', String(nCols));
  // 번호 종류: 자동 번호 캡션이 있는 표만 '표'(TABLE). 캡션 없는 표를 TABLE 로 두면 한글이 번호 하나를 먹어 뒤 [표 N] 이 건너뛴다
  ta.set('numberingType', numbering);
  if (headerRows > 0) ta.set('repeatHeader', '1');
  const attrStr = [...ta].map(([k, v]) => `${k}="${escapeAttr(String(v))}"`).join(' ');
  return `<hp:tbl ${attrStr}><hp:sz width="${width}" widthRelTo="ABSOLUTE" height="${total}" heightRelTo="ABSOLUTE" protect="0"/>`
    + `${style.pos}${style.outMargin}${captionXml}${style.inMargin}${trs.join('')}</hp:tbl>`;
}
