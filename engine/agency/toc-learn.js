// [hwpx-cowork] 2026-12-21 서식묶음 학습의 차례(사용자 지시 — '한/글 차례 만들기는 스타일로 모은 항목을 위계 없이 모두 같은 스타일로 넣는다. AI 를 통해
// 기관 서식의 차례를 학습하고(수준별 스타일을 따로) 차례를 정확히 만든다'). 예시의 차례(한/글 차례 필드 또는 손으로 친 '제목 ⇥ 쪽' 줄)를 찾아
// ① 항목마다 본문의 같은 글 제목 문단과 맞추고 ② 항목의 들여쓰기(문단 왼쪽 여백 + 첫 줄 + 앞 공백)로 수준을 센다(들여쓰기가 하나뿐이면 글자 크기·굵기)
// ③ 수준마다 항목 꼴(스타일·문단 모양·글자 모양)을 본다 — 스타일만으로 수준이 갈리지 않으면(여러 수준이 한 스타일 + 직접 서식) 수준마다 차례 스타일을
// 학습할 역할로 더한다(plan.autoSpecs — skill_save 의 styles 와 같은 꼴, 항목 문단 주소). skill 저장 뒤(예시에 역할 스타일을 입힌 뒤) finishTocPlan 이
// 수준마다 모을 제목 스타일과 입힐 차례 스타일을 정해 toc op 꼴로 낸다.
import { Section } from '../section.js';
import { tocRegions, tocTitleRows, physicalParas } from '../toc.js';
import { decodeEntities } from '../xmlscan.js';

const norm = (s) => String(s ?? '').replace(/[\s  　]+/gu, '').replace(/[.·…‥ㆍ]{3,}$/u, '');
// [hwpx-cowork] 2026-12-21 실제 기관 차례 시험 뒤: 차례 글 'Ⅰ. 개요' ↔ 본문 제목 'Ⅰ 개요'처럼 부호만 다른 짝(마을기업 시행지침) — 글이 같은 짝이 없을 때만 부호를 빼고 견준다
const loose = (s) => norm(s).replace(/[\p{P}\p{S}]/gu, '');
// 채움 글자: 점·가운뎃점·말줄임 + 줄표(과업내용서의 '-----')
const LEADER = '[.·…‥ㆍ\\-－─_]';
const MANUAL_ROW = new RegExp(`^(.*?\\S)(?:\\t+|[ \\t]*${LEADER}{3,}[ \\t]*|[ \\t]{2,})(\\d{1,4}|[ivxlcdm]{1,7}|[IVXLCDM]{1,7})\\s*$`, 'u');
// 채움 글자만 있고 쪽 번호를 비운 줄(손으로 친 차례에서 쪽을 아직 적지 않은 항목)
const LEADER_ROW = new RegExp(`^(.*?\\S)[ \\t]*${LEADER}{3,}[ \\t]*$`, 'u');
const LIST_TITLE = /^[\s<\[〈《【(]*(?:표|그림|도표|사진|수식|부록)?\s*(?:목\s*차|차\s*례)[\s>\]〉》】)]*$|^\s*(?:list of|contents)/i;
const rowText = (t) => (MANUAL_ROW.exec(t) || LEADER_ROW.exec(t))?.[1].trim() ?? t.trim();
// 차례 항목의 글머리 갈래(본문과 맞추지 못한 항목의 수준을 같은 갈래 항목에서 빌린다)
const markClass = (t) => { const s = String(t).trim();
  if (/^제\s*\d+\s*[장편부]/.test(s)) return 'chapter'; if (/^제\s*\d+\s*절/.test(s)) return 'section';
  if (/^[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]+[.\s]/.test(s) || /^[IVX]+\.\s/.test(s)) return 'roman';
  if (/^\d+\.\d+\.\d+/.test(s)) return 'd3'; if (/^\d+\.\d+/.test(s)) return 'd2'; if (/^\d+[.)]\s?/.test(s)) return 'd1';
  if (/^[가-하][.)]\s?/.test(s)) return 'ga'; if (/^[[〔【<〈]\s*(부록|붙임|별첨|참고)/.test(s) || /^(부록|붙임|별첨|참고)/.test(s)) return 'annex';
  return 'other'; };
const AUTO_NAME = (n) => `차례 ${n}수준`;

const attrOf = (tag, k) => { const m = new RegExp(`\\b${k}="([^"]*)"`).exec(tag || ''); return m ? m[1] : null; };
const numIn = (xml, re) => { const m = re.exec(xml || ''); return m ? Number(m[1]) : 0; };

/** 본문 문단 기록 → { ref, text, style, paraPr, charPr, lead(앞 공백 수) } */
function paraInfo(sec, p) {
  const x = sec.xml.slice(p.start, Math.min(p.end, p.start + 4000));
  const head = /^<hp:p\b[^>]*>/.exec(x)?.[0] || '';
  const run = /<hp:run\b[^>]*charPrIDRef="(\d+)"[^>]*>(?=[\s\S]*?<hp:t\b)/.exec(x);
  let text = ''; try { text = Section.text(p, 'final'); } catch { text = ''; }
  return { ref: p.ref, text, style: attrOf(head, 'styleIDRef'), paraPr: attrOf(head, 'paraPrIDRef'), charPr: run ? run[1] : (/charPrIDRef="(\d+)"/.exec(x)?.[1] ?? null), lead: /^[ 　  ]*/u.exec(text)[0].length };
}

// [hwpx-cowork] 2026-12-21 표 칸 안 차례·제목(검토 artifacts/agency-mcp-review-20261221-123308 — 손 차례나 장·절 제목이 표 칸에 있으면 학습이 차례를 못 찾았다).
// 구역의 문단 차례 = 본문 문단 바로 뒤에 그 문단이 품은 표의 칸 문단(칸 차례, 칸 안 표는 그 칸 문단 뒤) — 편집기 엔진·한/글 차례 모으기와 같은 차례(engine/toc.js tocStyleSources).
// '제목 | 쪽' 꼴 표(줄마다 마지막 칸이 쪽 번호뿐인 줄이 셋 넘는 표)는 줄 하나를 항목 하나('앞 칸 글 ⇥ 쪽')로 — 첫 칸 첫 문단을 그 항목의 문단으로 본다.
const PAGE_CELL = /^\s*(\d{1,4}|[ivxlcdm]{1,7}|[IVXLCDM]{1,7})\s*$/u;
function streamOf(doc, si, cache) {
  if (cache?.has(si)) return cache.get(si);
  const sec = doc.sections[si]; const out = [];
  let hosts = null;
  const tablesAt = (ref) => {
    if (!hosts) { hosts = new Map(); try { for (const t of doc.tables()) { if (!hosts.has(t.ref)) hosts.set(t.ref, []); hosts.get(t.ref).push(t); } } catch { /* 표를 읽지 못하면 본문 문단만 */ } }
    return hosts.get(ref) || [];
  };
  const recOf = (ref) => { try { return doc.resolve(ref).p; } catch { return null; } };
  const cells = (hostRef) => {
    for (const t of tablesAt(hostRef)) {
      const rows = new Map(); for (const c of t.cells || []) { if (!rows.has(c.row)) rows.set(c.row, []); rows.get(c.row).push(c); }
      const rowItems = [...rows].sort((a, b) => a[0] - b[0]).map(([, cs]) => cs.sort((a, b) => a.col - b.col));
      const paged = rowItems.filter((cs) => cs.length >= 2 && PAGE_CELL.test(cs.at(-1).text || '') && String(cs.slice(0, -1).map((c) => c.text).join('')).trim());
      if (paged.length >= 3) {
        for (const cs of rowItems) {
          const first = cs[0]?.refs?.[0]; const rec = first && recOf(first); if (!rec) continue;
          const page = cs.length >= 2 && PAGE_CELL.test(cs.at(-1).text || '') ? cs.at(-1).text.trim() : null;
          const lead = cs.slice(0, page ? -1 : cs.length).map((c) => String(c.text || '').replace(/\s+$/u, '')).filter((x) => x.trim()).join(' ');
          out.push({ rec, ref: first, nested: true, text: page ? `${lead}\t${page}` : lead });
        }
        continue;
      }
      for (const c of t.cells || []) for (const ref of c.refs || []) { const rec = recOf(ref); if (!rec) continue; out.push({ rec, ref, nested: true }); cells(ref); }
    }
  };
  for (const p of sec.bodyParas) { out.push({ rec: p, ref: p.ref, nested: false }); cells(p.ref); }
  cache?.set(si, out);
  return out;
}
const infoOf = (sec, it) => (it.info ||= (() => { const x = paraInfo(sec, it.rec); x.ref = it.ref; if (it.text != null) { x.text = it.text; x.lead = /^[ 　  ]*/u.exec(it.text)[0].length; } return x; })());

/** 항목 꼴의 들여쓰기(HWPUNIT — 왼쪽 여백 + 첫 줄 들여쓰기(양수만) + 앞 공백 500씩)와 글자 크기·굵기 */
function lookOf(doc, info) {
  const pp = doc.header.block('paraPr', info.paraPr) || '';
  const cp = doc.header.block('charPr', info.charPr) || '';
  const left = numIn(pp, /<hc:left\b[^>]*\bvalue="(-?\d+)"/); const intent = numIn(pp, /<hc:intent\b[^>]*\bvalue="(-?\d+)"/);
  // [hwpx-cowork] 2026-12-21 손으로 친 차례는 두 자리 번호를 앞 빈칸 하나 줄여 맞춘다(' 10.' ↔ '  1.' — 과업내용서) — 앞 빈칸에 번호 자리 수 - 1 을 더해 센다
  const digits = /^[ 　  ]*(\d+)[.)]/u.exec(info.text || '')?.[1].length || 1;
  return { indent: left + Math.max(0, intent) + (info.lead + (info.lead ? digits - 1 : 0)) * 500, size: Number(attrOf(/^<hh:charPr\b[^>]*>/.exec(cp)?.[0], 'height') || 0), bold: /<hh:bold\b/.test(cp) ? 1 : 0, margin: left + Math.max(0, intent) };
}

/** 예시의 차례 → { field, region:{sec, from, to}, title, rows:[{ ref, text, info, look }] } | null(차례 없음) */
export function* findTocs(doc, cache = new Map()) {
  const regs = tocRegions(doc);
  if (regs.length) {
    const reg = regs[0]; const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
    const rows = tocTitleRows(doc, reg).map((r) => {
      const rec = phys[r.phys].rec; return { ref: rec.ref, text: r.text, info: paraInfo(sec, rec) };
    });
    // 차례 제목 = 필드 시작 문단의 글(한/글 머리 '<제목 차례>' 가 아니면), 아니면 바로 앞 짧은 문단('차 례' 등)
    const items = streamOf(doc, reg.sec, cache);
    const startAt = items.findIndex((it) => it.rec === phys[reg.start].rec);
    const own = paraInfo(sec, phys[reg.start].rec); const ownText = own.text.trim();
    const prev = titleBefore(sec, items, startAt);
    const title = ownText && !/^<\s*(제목|표|그림|수식)\s*차례\s*>$/.test(ownText) && !ownText.includes('\t') ? own
      : prev && prev.text.trim() && [...prev.text.trim()].length <= 12 && !MANUAL_ROW.test(prev.text) ? prev : null;
    yield { field: true, fieldId: reg.fieldId, sec: reg.sec, from: phys[reg.start].rec.ref, to: phys[reg.end].rec.ref, endAt: items.findIndex((it) => it.rec === phys[reg.end].rec), title, rows };
    return;
  }
  // 손으로 친 차례: '제목 ⇥ 쪽'(탭·채움 글자·두 칸 넘는 빈칸 뒤 쪽 번호) 또는 쪽을 비운 '제목 -----' 줄이 3줄 넘게 잇따른 첫 무리(빈 문단 하나까지는 사이에 둔다).
  // [hwpx-cowork] 2026-12-21 실제 기관 차례(과업내용서): 장 줄('Ⅰ. 개   요')은 쪽 번호·채움 글자 없이 굵은 글로만 둔다 — 뒤(빈 문단 하나까지 건너)에 항목 줄이 오는
  // 짧은 줄(40자 안)은 그 무리의 머리 항목으로 넣는다(항목 줄 셈에는 넣지 않는다).
  const isRow = (t) => MANUAL_ROW.test(t) || LEADER_ROW.test(t);
  for (let si = 0; si < doc.sections.length; si++) {
    const sec = doc.sections[si]; const ps = streamOf(doc, si, cache);
    const at = (i) => infoOf(sec, ps[i]);
    const nextRow = (i) => { for (let j = i + 1, blank = 0; j < ps.length; j++) { const t = at(j).text; if (!t.trim()) { if (++blank > 1) return false; continue; } return isRow(t); } return false; };
    let run = []; let gap = 0;
    const flush = () => (run.filter((r) => !r.head).length >= 3 ? run : null);
    for (let i = 0; i < ps.length; i++) {
      const info = at(i);
      if (!info.text.trim()) { if (run.length && ++gap > 1) { const got = flush(); if (got) yield manual(doc, si, got, ps); run = []; gap = 0; } continue; }
      if (isRow(info.text)) { run.push({ i, info }); gap = 0; continue; }
      // 다음 목록의 제목('표 목차'·'<그림 차례>')은 이 무리를 끝낸다
      if (run.length && LIST_TITLE.test(info.text)) { const got = flush(); if (got) yield manual(doc, si, got, ps); run = []; gap = 0; continue; }
      if ([...info.text.trim()].length <= 40 && !/(?:다|니다|습니다)\.?$|\.$/.test(info.text.trim()) && nextRow(i) && (run.length || (i > 0 && titleBefore(sec, ps, i)))) { run.push({ i, info, head: true }); gap = 0; continue; }
      const got = flush(); if (got) yield manual(doc, si, got, ps);
      run = []; gap = 0;
    }
    const got = flush(); if (got) yield manual(doc, si, got, ps);
  }
  return null;
}
// 차례 제목 = 바로 앞(빈 문단 둘까지 건너) 짧은 문단(12자 안, 항목 줄이 아님 — '목  차'·'Contents')
function titleBefore(sec, items, i) {
  for (let j = i - 1, blank = 0; j >= 0; j--) {
    const b = infoOf(sec, items[j]); const t = b.text.trim();
    if (!t) { if (++blank > 2) return null; continue; }
    if (blank && !/목\s*차|차\s*례|contents|index/i.test(t)) return null;   // 빈 문단 너머는 '목차·차례·Contents' 일 때만(기관 결과보고서 예시의 앞 쪽 '요  약')
    return [...t].length <= 12 && !MANUAL_ROW.test(b.text) && !LEADER_ROW.test(b.text) ? b : null;
  }
  return null;
}
function manual(doc, si, run, items) {
  const sec = doc.sections[si];
  const title = titleBefore(sec, items, run[0].i);
  return { field: false, sec: si, from: (title || run[0].info).ref, to: run.at(-1).info.ref, endAt: run.at(-1).i, title,
    rows: run.map(({ info }) => ({ ref: info.ref, text: rowText(info.text), info })) };
}

/**
 * 학습 1단계(예시에 역할 스타일을 입히기 전 — 원래 꼴): 차례를 찾아 수준과 수준마다 항목 꼴을 정하고, 스타일만으로 수준이 갈리지 않으면 수준마다 차례 스타일을 더할
 * 역할 꼴(autoSpecs)을 낸다. specs = AI 가 준 styles(그 문단을 이미 역할로 둔 수준은 더하지 않는다). → plan | null
 */
export function learnTocPlan(doc, specs = []) {
  // [hwpx-cowork] 2026-12-21 손으로 친 차례 후보가 여럿이면(표지·앞 구역의 비슷한 줄 — 실문서A 문서) 본문 제목과 맞는 첫 후보
  const cache = new Map(); let seen = null;
  for (const toc of findTocs(doc, cache)) { const plan = tocPlanOf(doc, toc, specs, cache); if (plan) return plan; seen ||= toc; }
  // [hwpx-cowork] 2026-12-21 차례로 보이는 줄은 찾았지만 본문 제목과 맞추지 못했으면 까닭을 알린다(검토 — 저장은 되는데 차례 학습이 조용히 빠졌다). 표 안 일반 목록을 차례로 읽지 않게 맞춘 수가 모자라면 배우지 않는다
  // 알림은 차례로 보이는 후보에만 — 차례 제목(목차·차례·Contents)이 앞에 있거나 채움 글자 줄(양식의 '성명  12' 같은 줄은 알리지 않는다)
  const looksToc = !!seen && ((seen.title && /목\s*차|차\s*례|contents|index/i.test(seen.title.text)) || seen.rows.some((r) => new RegExp(`${LEADER}{3,}`, "u").test(r.info?.text || "")));
  if (looksToc && seen?.rows?.length) return { miss: `예시에서 차례로 보이는 줄 ${seen.rows.length}개(${seen.from}~${seen.to})를 찾았지만 본문(표 칸 안 포함) 제목과 글이 같은 항목이 ${seen.matchedRows ?? 0}개라 차례는 배우지 않았다 — 차례 줄의 글과 장·절 제목 글이 같아야 맞춘다${tocRowKinds(doc, seen)}`, autoSpecs: [] };
  return null;
}
/** [hwpx-cowork] 2026-12-30 배우지 못한 차례도 줄 꼴은 알린다 — 들여쓰기·글자 크기가 다른 줄마다 첫 줄 주소(그 줄을 styles 로 배우고 toc op 의 styles 에 준다) */
function tocRowKinds(doc, toc) {
  const kinds = new Map();
  for (const r of toc.rows) { let k; try { const l = lookOf(doc, r.info); k = `${l.indent}|${l.size}|${l.bold}`; } catch { continue; } const g = kinds.get(k) || { ref: r.info.ref ?? r.ref, n: 0 }; g.n++; kinds.set(k, g); }
  const list = [...kinds.values()].sort((a, b) => b.n - a.n).slice(0, 4);
  return list.length ? ` · 차례 줄의 꼴 ${kinds.size}가지(첫 줄 ${list.map((g) => `${g.ref} ${g.n}줄`).join(' · ')}) — 그 줄을 styles 로 배우면 toc op 의 styles.level1~ 로 쓸 수 있다${toc.title ? ` · 차례 제목 ${toc.title.ref}(toc op 의 heading 으로 같은 글을 준다)` : ''}` : '';
}
function tocPlanOf(doc, toc, specs, cache = new Map()) {
  if (!toc || !toc.rows.length) return null;
  // ① 본문 제목과 맞추기 — 차례 뒤 본문 문단에서 글이 같은 문단(차례 차례대로 앞으로만)
  const sec0 = toc.sec; const bodies = [];
  // 차례 뒤 문단 = 본문 문단과 표 칸 문단(문서 차례 — 장 제목이 제목 표의 칸에 있는 문서). '제목 | 쪽' 꼴로 묶은 줄은 제목 후보가 아니다
  doc.sections.forEach((sec, si) => { if (si < sec0) return; streamOf(doc, si, cache).forEach((it, i) => { if ((si > sec0 || i > toc.endAt) && it.text == null) bodies.push(infoOf(sec, it)); }); });
  // [hwpx-cowork] 2026-12-30 본문 글의 다듬은 꼴은 문단마다 한 번만 — 차례 줄마다 뒤 문단을 모두 다시 다듬어(줄 × 문단) 큰 보고서의 저장이 십여 초 늘었다
  const memo = (fn) => { const seen = new Array(bodies.length); return (q) => (seen[q] ??= fn(bodies[q].text)); };
  const normAt = memo(norm), looseAt = memo(loose);
  let k = 0; let matched = 0;
  for (const row of toc.rows) {
    const key = norm(row.text); if (!key) continue;
    let j = k; while (j < bodies.length && normAt(j) !== key) j++;
    // 글이 같은 짝이 없으면 '제목: 내용' 꼴(과업내용서 '1. 과 업 명: …')과 부호만 다른 짝 가운데 가까운 것 — 먼 짝으로 건너뛰면 뒤 항목이 모두 어긋난다
    if (j >= bodies.length) {
      const lk = loose(row.text); let best = bodies.length;
      for (let q = k; q < best; q++) { const bt = normAt(q); if ((bt.startsWith(key) && /^[:：]/.test(bt.slice(key.length))) || (lk && looseAt(q) === lk)) { best = q; break; } }
      j = best;
    }
    if (j < bodies.length) { row.source = bodies[j].ref; row.sourceInfo = bodies[j]; k = j + 1; matched++; }
  }
  for (const row of toc.rows) row.look = lookOf(doc, row.info);
  // ② 수준 — 들여쓰기 갈래 차례(1부터), 하나뿐이면 글자 크기(큰 것부터)·굵기
  const indents = [...new Set(toc.rows.map((r) => r.look.indent))].sort((a, b) => a - b);
  const sizeKeys = [...new Set(toc.rows.map((r) => `${-r.look.size}:${-r.look.bold}`))];
  // [hwpx-cowork] 2026-12-21 실제 기관 차례(결과보고서 예시): 한/글이 만든 차례는 모든 항목이 한 꼴('차례 1')이라 항목만으로는 수준이 하나다 —
  // 그때(들여쓰기·크기·굵기가 모두 하나) 수준은 맞춘 본문 제목의 스타일로 센다(제목 스타일의 글자 크기 큰 것부터, 같으면 굵은 것·먼저 나온 것),
  // 맞추지 못한 항목은 같은 글머리 갈래(Ⅰ.·1.·제1장…) 항목의 수준을 빌린다.
  const flat = indents.length === 1 && sizeKeys.length === 1;
  let keyOf;
  if (flat) {
    const st = new Map();   // 본문 제목 스타일 → { size, bold, first }
    toc.rows.forEach((r, i) => { if (!r.sourceInfo) return; const s = r.sourceInfo.style; const lk = lookOf(doc, r.sourceInfo);
      if (!st.has(s)) st.set(s, { sizes: new Map(), bold: 0, first: i, n: 0 }); const e = st.get(s); e.sizes.set(lk.size, (e.sizes.get(lk.size) || 0) + 1); e.bold += lk.bold; e.n++; });
    const rank = [...st].map(([s, e]) => ({ s, size: [...e.sizes].sort((a, b) => b[1] - a[1])[0][0], bold: e.bold * 2 >= e.n ? 1 : 0, first: e.first }))
      .sort((a, b) => b.size - a.size || b.bold - a.bold || a.first - b.first).map((x) => x.s);
    const byClass = new Map();
    toc.rows.forEach((r) => { if (!r.sourceInfo) return; const c = markClass(r.text); const lv = rank.indexOf(r.sourceInfo.style); if (!byClass.has(c)) byClass.set(c, new Map()); const m = byClass.get(c); m.set(lv, (m.get(lv) || 0) + 1); });
    keyOf = (r) => { if (r.sourceInfo) return rank.indexOf(r.sourceInfo.style); const m = byClass.get(markClass(r.text)); return m ? [...m].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0] : 0; };
  } else if (indents.length > 1) {
    // [hwpx-cowork] 2026-12-21 들여쓰기는 앞 항목과 견주어 쌓는다(개요) — 같은 차례 안에서 부록 목록처럼 무리마다 들여쓰기 갈래가 다르면 전체 차례(작은 것부터)로는 수준이 어긋난다(마을기업 시행지침)
    const stack = []; const lv = new Map();
    for (const r of toc.rows) { while (stack.length && stack.at(-1) >= r.look.indent) stack.pop(); stack.push(r.look.indent); lv.set(r, stack.length - 1); }
    keyOf = (r) => lv.get(r);
  }
  else { const ks = sizeKeys.sort((a, b) => { const [a1, a2] = a.split(':').map(Number); const [b1, b2] = b.split(':').map(Number); return a1 - b1 || a2 - b2; }); keyOf = (r) => ks.indexOf(`${-r.look.size}:${-r.look.bold}`); }
  toc.matchedRows = matched;
  if (!toc.field && matched < Math.max(2, Math.ceil(toc.rows.length / 2))) return null;
  for (const r of toc.rows) r.level = Math.min(9, keyOf(r) + 1);
  // ③ 수준마다 항목 꼴(가장 많은 스타일·문단 모양·글자 모양)
  const levels = new Map();
  for (const r of toc.rows) { if (!levels.has(r.level)) levels.set(r.level, []); levels.get(r.level).push(r); }
  const most = (arr, f) => { const c = new Map(); for (const x of arr) c.set(f(x), (c.get(f(x)) || 0) + 1); return [...c].sort((a, b) => b[1] - a[1])[0]?.[0]; };
  const styleUsed = new Map();   // 항목 스타일 → 그 스타일을 쓰는 수준 수
  const perLevel = [...levels].sort((a, b) => a[0] - b[0]).map(([level, rows]) => {
    const style = most(rows, (r) => r.info.style); styleUsed.set(style, (styleUsed.get(style) || 0) + 1);
    // 앞 빈칸 들여쓰기(HWPUNIT — 빈칸 하나 = 글자 크기의 반, 두 자리 번호는 빈칸 하나를 번호가 차지)
    const leadHu = most(rows, (r) => { const n = r.info.lead ? r.info.lead + ((/^[ 　  ]*(\d+)[.)]/u.exec(r.info.text || '')?.[1].length || 1) - 1) : 0; return Math.round(n * (r.look.size || 1000) / 2); });
    return { level, rows, style, paraPr: most(rows, (r) => r.info.paraPr), charPr: most(rows, (r) => r.info.charPr), leadHu };
  });
  // 앞 빈칸을 여백으로 옮기는 것은 모든 수준의 문단 여백이 같을 때(빈칸으로만 들여쓴 차례 — 과업내용서)만. 여백으로 들여쓴 수준에 섞인 줄의 빈칸(마을기업 ' (서식1)')은 옮기지 않는다
  const onlyLead = new Set(perLevel.map((L) => most(L.rows, (r) => r.look.margin))).size === 1;
  const minLead = onlyLead ? Math.min(...perLevel.map((L) => L.leadHu)) : Infinity;
  const taken = new Set((specs || []).map((s) => s.name));
  const givenRefs = new Set((specs || []).flatMap((s) => [s.from, ...(Array.isArray(s.peers) ? s.peers : [])]).filter(Boolean));
  const autoSpecs = [];
  let flatAuto = null;
  for (const L of perLevel) {
    const def = styleDef(doc, L.style);
    const direct = !def || def.paraPr !== L.paraPr || def.charPr !== L.charPr;
    // 한 꼴 차례(flat)는 수준마다 같은 꼴이 예시의 서식이다 — 수준별 차례 스타일을 따로 만들지 않고, 직접 서식이면 모든 수준이 쓸 항목 스타일 하나만 배운다
    L.needs = perLevel.length > 1 && !flat ? styleUsed.get(L.style) > 1 || direct : direct;
    if (!L.needs) continue;
    if (flat && flatAuto) { L.auto = flatAuto; continue; }
    if (L.rows.some((r) => givenRefs.has(r.ref))) { L.given = true; continue; }   // AI 가 이 수준 항목을 역할로 이미 두었다
    let name = AUTO_NAME(L.level); for (let i = 2; taken.has(name); i++) name = `${AUTO_NAME(L.level)}(${i})`;
    if (flat && perLevel.length > 1) { name = '차례 항목'; for (let i = 2; taken.has(name); i++) name = `차례 항목(${i})`; }
    taken.add(name); L.auto = name;
    const peerRows = flat && perLevel.length > 1 ? toc.rows : L.rows;
    if (flat && perLevel.length > 1) flatAuto = name;
    autoSpecs.push({ name, from: L.rows[0].ref, peers: peerRows.slice(0, 400).map((r) => r.ref) });
  }
  // [hwpx-cowork] 2026-12-21 실제 기관 차례 시험(과업내용서·마을기업 — '목  차'·'Contents' 를 바탕글 + 직접 서식으로 둔다): 차례 제목이 직접 서식이거나 문서의 첫 스타일(바탕글)이면
  // 차례 제목 역할('차례 제목')로 배운다 — 아니면 styles.title 이 '바탕글'이 되어 제목 꼴(크기·굵기·가운데)을 잃는다
  if (toc.title && !givenRefs.has(toc.title.ref) && /목\s*차|차\s*례|contents|index/i.test(toc.title.text)) {   // 제목 낱말일 때만(바로 앞 짧은 문단이 '표지' 같은 다른 글일 수 있다)
    const def = styleDef(doc, toc.title.style);
    const firstStyle = doc.formattingCatalog?.().styles?.[0]?.id;
    if (!def || def.paraPr !== toc.title.paraPr || def.charPr !== toc.title.charPr || String(toc.title.style) === String(firstStyle ?? '0')) {
      let name = '차례 제목'; for (let i = 2; taken.has(name); i++) name = `차례 제목(${i})`;
      taken.add(name); autoSpecs.push({ name, from: toc.title.ref, peers: [toc.title.ref] });
    }
  }
  return { field: toc.field, sec: toc.sec, from: toc.from, to: toc.to, title: toc.title ? toc.title.ref : null, rows: toc.rows.map((r) => ({ ref: r.ref, text: r.text, level: r.level, source: r.source || null })),
    matched, levels: perLevel.map((L) => ({ level: L.level, rows: L.rows.map((r) => r.ref), auto: L.auto || null, ...(L.leadHu > minLead ? { leadPt: (L.leadHu - minLead) / 100 } : {}) })), autoSpecs, ...(flat && perLevel.length > 1 ? { flat: true } : {}) };
}

function styleDef(doc, id) {
  const block = doc.header.block('style', id); if (!block) return null;
  const tag = /^<hh:style\b[^>]*>/.exec(block)?.[0] || block;
  return { name: decodeEntities(attrOf(tag, 'name') ?? ''), paraPr: attrOf(tag, 'paraPrIDRef'), charPr: attrOf(tag, 'charPrIDRef') };
}
// [hwpx-cowork] 2026-12-21 표 칸 안 문단 주소(s0/p3/n1)도 — 장 제목이 칸에 있는 예시
const styleNameAt = (doc, ref) => {
  let r; try { r = doc.resolve(ref); } catch { return null; }
  const sec = doc.sections[Number(/^s(\d+)\//.exec(String(ref))?.[1] ?? 0)]; if (!sec) return null;
  const head = /^<hp:p\b[^>]*>/.exec(sec.xml.slice(r.p.start, r.p.start + 400))?.[0] || '';
  return styleDef(doc, attrOf(head, 'styleIDRef'))?.name ?? null;
};

/**
 * 학습 2단계(예시에 역할 스타일을 입힌 뒤): 수준마다 모을 제목 스타일(맞춘 본문 문단의 지금 스타일)과 입힐 차례 스타일(항목 문단의 지금 스타일)을 정해
 * → { field, from, to, rows, matched, levels:[{ level, entry, collect:[스타일], rows }], title, op(그대로 낼 toc op — after 는 자리 표지), notes, fixable }
 */
export function finishTocPlan(doc, plan, roleNames = []) {
  if (!plan) return null;
  const roles = new Set(roleNames);
  const levelOfRow = new Map(plan.rows.map((r) => [r.ref, r.level]));
  const collect = new Map();   // 제목 스타일 → Map(수준 → 수)
  const loose = [];
  for (const r of plan.rows) {
    if (!r.source) continue;
    const st = styleNameAt(doc, r.source);
    if (!st || !roles.has(st)) { loose.push({ level: r.level, text: r.text, ref: r.source, style: st }); continue; }
    if (!collect.has(st)) collect.set(st, new Map());
    const c = collect.get(st); c.set(r.level, (c.get(r.level) || 0) + 1);
  }
  const styleLevel = [...collect].map(([style, c]) => ({ style, level: [...c].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0] }));
  const levels = plan.levels.map((L) => {
    const entry = styleNameAt(doc, L.rows[0]);
    return { level: L.level, entry, collect: styleLevel.filter((x) => x.level === L.level).map((x) => x.style), rows: L.rows.length, ...(L.auto ? { auto: true } : {}), ...(L.leadPt ? { leadPt: L.leadPt } : {}) };
  });
  const title = plan.title ? styleNameAt(doc, plan.title) : null;
  const styles = { ...(title ? { title } : {}), ...Object.fromEntries(levels.filter((L) => L.entry).map((L) => [`level${L.level}`, L.entry])) };
  const op = !styleLevel.length ? null : { op: 'toc', create_if_missing: true, after: '<차례를 넣을 자리 바로 앞 문단>', collect_styles: styleLevel.sort((a, b) => a.level - b.level).map((x) => (x.level === 1 ? x.style : { style: x.style, level: x.level })), styles };
  const notes = []; let fixable = 0;
  if (plan.flat) notes.push('예시 차례는 모든 수준이 한 꼴이다(한/글이 스타일로 모아 만든 차례처럼) — 수준은 본문 제목의 스타일로 셌고, 수준마다 같은 항목 스타일을 쓴다');
  if (loose.length) {
    const by = new Map(); for (const x of loose) if (!by.has(x.level)) by.set(x.level, x);
    notes.push(`예시 차례의 ${[...by.values()].map((x) => `${x.level}수준 제목(예: 「${x.text.slice(0, 20)}」 ${x.ref}${x.style ? ` — 지금 스타일 「${x.style}」` : ''})`).join(' · ')}에 역할 스타일이 없어 차례로 모을 수 없다(${loose.length}항목) — 그 제목 문단을 from·peers 로 한 역할을 styles 에 더하면 차례가 그 수준으로 모은다`);
    fixable = 1;
  }
  const unmatched = plan.rows.filter((r) => !r.source).length;
  if (unmatched) notes.push(`예시 차례 항목 ${unmatched}개는 본문에서 글이 같은 제목 문단을 찾지 못했다(차례 글과 제목 글이 다르다) — 수준은 들여쓰기로 셌다`);
  return { field: plan.field, ...(plan.flat ? { flat: true } : {}), from: plan.from, to: plan.to, rows: plan.rows.length, matched: plan.matched, levels, ...(title ? { title } : {}), op, notes, fixable, auto: levels.filter((L) => L.auto).map((L) => L.entry) };
}

/** SKILL.md 줄 */
export function tocSkillLine(toc) {
  if (!toc?.levels?.length) return null;
  const lv = toc.levels.map((L) => `${L.level}수준 = ${L.collect.length ? L.collect.map((s) => `「${s}」`).join('·') : '(모을 제목 스타일 없음)'} → 항목 「${L.entry}」`).join(' · ');
  const head = `- 차례(예시 ${toc.field ? '차례 필드' : '손으로 친 차례'} ${toc.from}~${toc.to} — 항목 ${toc.rows}개 가운데 ${toc.matched}개를 본문 제목과 맞춰 수준을 셌다. ${lv}${toc.title ? ` · 차례 제목 「${toc.title}」` : ''}).`;
  if (!toc.op) return `${head} 모을 제목 스타일이 없다 — 본문 제목을 역할 스타일로 쓴 뒤 {op:'toc', create_if_missing:true, after, collect_styles:[{style, level}…], styles:{title?, level1…}} 의 styles 에 위 항목 스타일을 수준마다 준다.`;
  return `${head} 한/글 차례 만들기는 스타일로 모은 항목을 모두 1수준 한 스타일로 넣는다 — 이 서식은 수준마다 꼴이 다르니 본문을 다 낸 뒤 이 op 로 만든다(after = 차례를 넣을 자리 바로 앞 문단): ${JSON.stringify(toc.op)}. 예시 답변이 예시 차례 문단을 넣었으면 그 차례 필드는 이 op 의 at 으로 새로 고치고(모을 스타일이 바뀌면 서버가 바꾼다), 손으로 친 예시 차례 줄은 지우고 이 op 로 만든다.`;
}
