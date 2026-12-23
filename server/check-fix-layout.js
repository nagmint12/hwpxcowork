// [hwpx-cowork] 2026-12-22 서식 점검의 고침을 조판으로 고르고 확인한다(조판 작업자 안 — server/layout-worker.js kind 'checkFix').
// 근거: 기관 서식 작성 기록에서 바로 낼 고침(patch)이 함께 온 알림은 대부분 고쳐졌고 글로만 온 알림(좁은 칸 줄 바뀜·배경 그림 칸)은 대부분 남았다.
// 하는 일: 모두 반영한 사본(bytes)에서 문제 칸마다 후보를 작은 사본으로 재어 고르고(① 그 글의 장평·자간 ② 같은 표의 칸 너비 옮기기 ③ 배경 그림 칸 조이기),
// 고른 것을 한데 모아 전체 사본에 넣어 한 번 조판해 확인한다. 안 되는 것이 있으면 빼고 한 번 더. 확인된 것만 돌려준다 — 문서는 고치지 않는다(사본만).
// 입력 { bytes, wraps:[{ id, ref, row, col, at, condense, widths }], imgs:[{ id, ref, row, col, need, condense }], given:[{ id, table, ops }], before:{ wraps:[지문], pages, heads, sparse, imgs }, budgetMs }
// 결과 { fixes:[{ ids, table, op:'widths', widths } | { ids, at, op:'tighten', condense?, lineDown?, cell? } | { ids, table, op:'given', ops }], facts:{ id: { fits?, fits90?, why?, lines? } }, after:{ pages, … }, tries, ms }
const HU_MM = 7200 / 25.4;
/** 장평·자간 단계(쪽 맞추기 허용 범위 안 — 거의 빈 쪽 안 SPARSE_PLAN_STEPS 와 같은 셋) */
const CONDENSE = [97, 94, 90];
/** 칸 너비를 얼마나 넓히면 되는지 재는 배수(칸 안쪽 폭) */
const WIDER = [1.04, 1.08, 1.12, 1.17, 1.23, 1.3, 1.4, 1.5, 1.65, 1.8, 2, 2.3, 2.7, 3.2, 4];
const MAX_TABLES = 16;
const num = (s, k) => Number((new RegExp(`\\s${k}="(-?\\d+)"`).exec(s || '') || [])[1]) || 0;
const noLines = (x) => x.replace(/<hp:linesegarray\b[^>]*\/>|<hp:linesegarray\b[\s\S]*?<\/hp:linesegarray>/g, '');
const noSetup = (x) => x.replace(/<hp:secPr\b[\s\S]*?<\/hp:secPr>/g, '').replace(/<hp:ctrl>\s*(?:<hp:colPr\b[^>]*\/>|<hp:colPr\b[\s\S]*?<\/hp:colPr>|<hp:(header|footer)\b[\s\S]*?<\/hp:\1>|<hp:(?:pageNum|pageHiding|newNum)\b[^>]*\/>)\s*<\/hp:ctrl>/g, '');
const PARA = '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">';
const setA = (tag, k, v) => (new RegExp(`\\s${k}="[^"]*"`).test(tag) ? tag.replace(new RegExp(`(\\s${k}=")[^"]*"`), `$1${v}"`) : tag.replace(/\/?>$/, (z) => ` ${k}="${v}"${z}`));

/** 문서 엔진의 표 → 조판 엔진의 칸 경로(칸 안 표는 바깥 칸부터) — 조판 부호 번호는 행·열로 맞춰 본다(layout-worker.js cellWrapsOf 와 같은 길) → { phys, of(칸 차례, 문단 차례) } | null */
function cellPath(d, doc, e, R, si, table) {
  const sec = doc.sections[si]; const { cellOf } = e.scanTables(sec);
  const levels = []; let t = table;
  while (t.owner.parent) { const cell = cellOf.get(t.owner); if (!cell) return null; levels.unshift({ table: cell.table, ci: cell.table.cells.indexOf(cell), pi: cell.paras.indexOf(t.owner) }); t = cell.table; }
  const bi = sec.bodyParas.indexOf(t.owner); const phys = bi >= 0 ? R.firstPhys(si, bi) : -1; if (phys < 0) return null;
  const find = (tbl, prefix, ci, pi) => {
    const cell = tbl.cells[ci];
    for (let k = tbl.index; k <= tbl.index + 4; k++) {
      let info = null; try { info = JSON.parse(d.getCellInfoByPath(si, phys, JSON.stringify([...prefix, { controlIndex: k, cellIndex: ci, cellParaIndex: pi }]))); } catch { info = null; }
      if (info && info.row === cell.row && info.col === cell.col && (info.rowSpan ?? 1) === cell.rowSpan && (info.colSpan ?? 1) === cell.colSpan) return k;
    }
    return null;
  };
  const prefix = [];
  for (const lv of levels) { const k = find(lv.table, prefix, lv.ci, lv.pi); if (k == null) return null; prefix.push({ controlIndex: k, cellIndex: lv.ci, cellParaIndex: lv.pi }); }
  const k = find(table, prefix, 0, 0); if (k == null) return null;
  return { phys, of: (ci, pi) => [...prefix, { controlIndex: k, cellIndex: ci, cellParaIndex: pi }] };
}

export async function checkFixJob(m, dep) {
  const t0 = performance.now(); const budget = Math.max(300, Number(m.budgetMs) || 3000); const left = () => budget - (performance.now() - t0);
  const e = await dep.structureEngine();
  const parse = (bytes) => new e.HwpxDoc(e.containerFromBytesSync(new Uint8Array(bytes)));
  const base = parse(m.bytes);
  const facts = {}; const factOf = (id) => (facts[id] ??= {});
  const out = { fixes: [], facts, tries: 0, marks: {} };
  const mark = (k) => { out.marks[k] = Math.round(performance.now() - t0); };
  mark('open');
  const done = () => { out.ms = Math.round(performance.now() - t0); return out; };
  // 표 열쇠 → { t, sec, si, host(본문 문단) }
  const tabs = new Map();
  const wanted = new Set([...(m.wraps || []), ...(m.imgs || [])].map((x) => x.ref));
  base.sections.forEach((sec, si) => {
    if (![...wanted].some((k) => k.startsWith(`s${si}/`))) return;
    for (const t of e.scanTables(sec).tables) {
      if (!wanted.has(t.key)) continue;
      const host = sec.bodyParas[Number(/^s\d+\/p(\d+)/.exec(t.key)[1])];
      if (host) tabs.set(t.key, { t, sec, si, host, nested: t.key.includes('/n') });
    }
  });
  const cellAt = (x) => { const T = tabs.get(x.ref); const c = T?.t.cells.find((y) => y.row === x.row && y.col === x.col); return c ? { ...T, c } : null; };
  const inner = (T, c) => { const own = c.attrs.get('hasMargin') === '1' ? (c.parts['hp:cellMargin'] || '') : (T.t.parts['hp:inMargin'] || ''); return { m: num(own, 'left') + num(own, 'right'), tag: own }; };
  const chars = (p) => e.Section.visibleChars(p, 'final').map((x) => x.ch);
  // 글자 크기·장평은 그 모양만 읽는다(layout-worker.js cellWrapsOf 의 어림과 같은 셈) → 글 폭 어림(HU)·가장 큰 글자(HU)
  const shapes = new Map();
  const shapeOf = (id) => { const k = String(id ?? '0'); if (!shapes.has(k)) { let x = ''; try { x = base.header.block('charPr', k) || ''; } catch { x = ''; } shapes.set(k, { size: num(x, 'height') || 1000, ratio: (Number(/<hh:ratio\b[^>]*\shangul="(\d+)"/.exec(x)?.[1]) || 100) / 100, gap: (Number(/<hh:spacing\b[^>]*\shangul="(-?\d+)"/.exec(x)?.[1]) || 0) / 100 }); } return shapes.get(k); };
  const estWidth = (p) => { let w = 0; let best = 0; for (const ch of e.Section.visibleChars(p, 'final')) { if (ch.ch === '\n') { best = Math.max(best, w); w = 0; continue; } const v = shapeOf(ch.run?.charPr); w += v.size * v.ratio * (ch.ch.codePointAt(0) >= 0x1100 ? 1 : 0.55) + v.size * v.gap; } return Math.max(best, w); };
  const paraSize = (p) => Math.max(0, ...e.Section.visibleChars(p, 'final').map((ch) => shapeOf(ch.run?.charPr).size));
  /** 작은 사본: 머리 + 구역 설정만 든 첫 문단 + 만든 문단들(모두 첫 구역에). 다른 구역은 첫 문단 자리만 */
  const small = (paras) => {
    const xmls = base.sections.map((S, i) => {
      const first = S.xml.slice(S.bodyParas[0].start, S.bodyParas[0].end); const setup = /<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(first)?.[0] || '';
      return `${S.xml.slice(0, S.bodyParas[0].start)}${PARA}<hp:run charPrIDRef="0">${setup}</hp:run></hp:p>${i === 0 ? paras.join('') : ''}${S.xml.slice(S.bodyParas.at(-1).end)}`;
    });
    return e.docBytesSync({ container: base.container, header: base.header, sections: xmls.map((xml) => ({ xml })), sectionNames: base.sectionNames });
  };
  /** 칸 문단의 줄 [시작, 끝) 목록 — 글자 수가 맞지 않으면 null(그 측정은 믿지 않는다) */
  const linesAt = (d, si, phys, path, text) => {
    const n = text.length; const pj = JSON.stringify(path); const lines = []; let at = 0; let was = -1;
    for (let g = 0; g < 200; g++) {
      let li = null; try { li = JSON.parse(d.getLineInfoByPath(si, phys, pj, at)); } catch { li = null; }
      if (!li || !Number.isFinite(li.charEnd) || li.charEnd <= li.charStart) break;
      // 문단 안 줄바꿈(\n)의 자리를 물으면 엔진은 그 앞 줄을 다시 준다 — 한 글자 건너 다음 줄을 묻는다
      if (li.lineIndex === was) { if (text[at] !== '\n') break; at++; continue; }
      was = li.lineIndex; lines.push([li.charStart, li.charEnd]); if (li.lineIndex >= li.lineCount - 1) break; at = li.charEnd;
    }
    return lines.length && lines[0][0] === 0 && lines.at(-1)[1] === n ? lines : null;
  };
  const judge = (text, lines) => {
    const segs = [[]];
    lines.forEach(([a, b], i) => { if (i && text[a - 1] === '\n') segs.push([]); segs.at(-1).push(text.slice(a, b).join('').replace(/\n/g, '')); });
    return { bad: segs.some((s) => dep.wrapKind(s)), n: lines.length, first: [...(segs[0][0] || '').replace(/\s+/g, '')].length };
  };

  // ── 1. 좁은 칸: 글마다 장평·자간 단계와 칸 너비 배수를 한 줄짜리 표(칸마다 후보 하나)로 잰다
  const wraps = (m.wraps || []).map((x) => { const T = cellAt(x); if (!T) return null; const p = T.c.paras.find((q) => q.ref === x.at) || null; return p && !(p.members?.length > 1) ? { ...x, T, p } : null; }).filter(Boolean);
  const probes = [];
  for (const x of wraps) {
    const { T, p } = x; const S = T.sec; const c = T.c;
    const pxml = noLines(S.xml.slice(p.start, p.end)); if (/<hp:tbl\b|<hp:pic\b/.test(pxml)) { factOf(x.id).why = 'object'; continue; }
    const cxml = S.xml.slice(c.start, c.end); const tcOpen = /^<hp:tc\b[^>]*>/.exec(cxml)?.[0]; const subOpen = /<hp:subList\b[^>]*>/.exec(cxml)?.[0]; if (!tcOpen || !subOpen) continue;
    const mg = inner(T, c); const W = Number(c.width) || 0; const In = W - mg.m; if (!(In > 0)) continue;
    const widths = [W, ...(x.condense ? CONDENSE.map(() => W) : []), ...(x.widths ? WIDER.map((f) => Math.round(In * f + mg.m)) : [])];
    const cell = (w, j) => `${setA(tcOpen, 'header', '0')}${subOpen}${pxml}</hp:subList><hp:cellAddr colAddr="${j}" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="${w}" height="${Number(c.height) || 1000}"/>${c.parts['hp:cellMargin'] || '<hp:cellMargin left="0" right="0" top="0" bottom="0"/>'}</hp:tc>`;
    let open = S.xml.slice(T.t.start, T.t.openEnd); open = setA(setA(open, 'rowCnt', '1'), 'colCnt', String(widths.length));
    const xml = `${PARA}<hp:run charPrIDRef="0">${open}<hp:sz width="${widths.reduce((a, b) => a + b, 0)}" widthRelTo="ABSOLUTE" height="${Number(c.height) || 1000}" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>${T.t.parts['hp:inMargin'] || '<hp:inMargin left="0" right="0" top="0" bottom="0"/>'}<hp:tr>${widths.map(cell).join('')}</hp:tr></hp:tbl></hp:run></hp:p>`;
    probes.push({ x, xml, widths, In, m: mg.m, text: chars(p) });
  }
  if (probes.length) {
    const doc = parse(small(probes.map((q) => q.xml)));
    CONDENSE.forEach((t, k) => { const refs = probes.flatMap((q, i) => (q.x.condense ? [`s0/p${i + 1}/n${k + 1}`] : [])); if (refs.length) e.tightenParagraphs(doc, refs, { condense: t }); });
    const bytes = e.docBytesSync(doc); mark('probe');
    const d = new dep.mod.HwpDocument(new Uint8Array(bytes));
    try {
      const R = dep.pf.physRefs(doc);
      probes.forEach((q, i) => {
        const phys = R.firstPhys(0, i + 1);
        q.got = q.widths.map((_, j) => { const L = linesAt(d, 0, phys, [{ controlIndex: 0, cellIndex: j, cellParaIndex: 0 }], q.text); return L ? judge(q.text, L) : null; });
        const f = factOf(q.x.id); const b = q.got[0];
        if (!b?.bad) { f.why = 'mismatch'; q.skip = true; return; }   // 작은 사본에서 같은 줄 바뀜이 다시 나오지 않으면 잰 값을 쓰지 않는다
        f.fits = b.first;
        const c0 = 1; const w0 = 1 + (q.x.condense ? CONDENSE.length : 0);
        if (q.x.condense) { const k = CONDENSE.findIndex((_, i2) => q.got[c0 + i2] && !q.got[c0 + i2].bad && q.got[c0 + i2].n <= b.n); if (k >= 0) q.t = CONDENSE[k]; const last = q.got[c0 + CONDENSE.length - 1]; if (last) f.fits90 = last.first; }
        if (q.x.widths) { const k = WIDER.findIndex((_, i2) => q.got[w0 + i2] && !q.got[w0 + i2].bad && q.got[w0 + i2].n <= b.n); if (k >= 0) q.w = q.widths[w0 + k]; }
      });
    } finally { d.free?.(); }
    mark('probed');
  }

  // ── 2. 표마다: 장평으로 되는 글은 장평, 아니면 그 칸이 든 열을 넓힌다(같은 표에서 남는 열의 너비 — 표 전체 폭 그대로)
  const byTable = new Map(); for (const q of probes) if (!q.skip) { if (!byTable.has(q.x.ref)) byTable.set(q.x.ref, []); byTable.get(q.x.ref).push(q); }
  const plans = [];   // { key, cells:[{q, by:'condense'|'widths'}], tries:[{ colW }] }
  const clones = []; const clone = (key, meta) => { const T = tabs.get(key); clones.push({ key, T, ...meta }); return clones.length; };
  for (const [key, list] of [...byTable].slice(0, MAX_TABLES)) {
    const T = tabs.get(key); const g = e.tableGeometry(T.sec.xml.slice(T.t.start, T.t.end)); const L = g.colW.length;
    // 본문보다 넓은 표는 폭 고침(given)과 함께 낸다 — 줄인 폭에서 열을 옮긴다
    const shrink = (m.given || []).find((x) => x.table === key && x.ops?.[0]?.width_mm > 0)?.ops || null; const full = g.colW.reduce((x, y) => x + y, 0); const colW = shrink ? g.colW.map((w) => (w * shrink[0].width_mm * HU_MM) / full) : g.colW.slice();
    const p = { key, list, tries: [] }; plans.push(p); const seen = new Set();
    const widen = list.filter((q) => !q.t && q.w); if (!widen.length) continue;
    const poor = new Set(widen.flatMap((q) => Array.from({ length: q.x.T.c.colSpan }, (_, k) => q.x.T.c.col + k)));   // 좁아서 갈린 칸이 있는 열 — 거기서는 덜어 내지 않는다
    // cells(넓힐 칸들)에 드는 만큼 그 열을 넓히고 남는 열에서 덜어 낸 너비 후보(여유 비례 · 가장 남는 열 하나 · 너비 비례)
    const addTries = (cells, max) => {
      const need = new Array(L).fill(0); const spans = [];
      for (const q of cells) { const c = q.x.T.c; const extra = q.w - (shrink ? colW.slice(c.col, c.col + c.colSpan).reduce((x, y) => x + y, 0) : q.widths[0]); if (!(extra > 0)) continue; if (c.colSpan === 1) need[c.col] = Math.max(need[c.col], extra); else spans.push([c, extra]); }
      for (const [c, extra] of spans) { const cols = Array.from({ length: c.colSpan }, (_, k) => c.col + k); const has = cols.reduce((x, k) => x + need[k], 0); if (extra > has) { const sum = cols.reduce((x, k) => x + colW[k], 0); for (const k of cols) need[k] += ((extra - has) * colW[k]) / sum; } }
      const total = need.reduce((x, y) => x + y, 0); if (!(total > 0)) return;
      // 남는 열의 여유(어림 — 확인은 아래 표 사본): 열의 칸마다 글 폭 어림 ÷ 지금 줄 수
      const room = colW.map((w, k) => {
        if (poor.has(k)) return 0; let min = 0;
        for (const c of T.t.cells) {
          if (c.colSpan !== 1 || c.col !== k) continue; const mg = inner(T, c).m; const In = w - mg;
          for (const pr of c.paras) { const est = estWidth(pr); const lines = Math.max(1, Math.ceil(est / Math.max(1, In) - 0.02)); min = Math.max(min, est / lines + mg); }
        }
        return Math.max(0, Math.min(w * 0.6, w - Math.max(min * 1.03, 567)));
      });
      const sumOf = (l) => l.reduce((x, y) => x + y, 0); const donors = colW.map((w, k) => (poor.has(k) ? 0 : w)); const wide = sumOf(donors) > total * 1.4; const big = room.indexOf(Math.max(...room));
      const take = (weights) => { const s = sumOf(weights); if (!(s > 0)) return null; const W = colW.map((w, k) => w + need[k] - (total * weights[k]) / s); return W.every((w, k) => w >= Math.min(colW[k], 567)) ? W : null; };
      const cand = [sumOf(room) >= total ? take(room) : null, room[big] >= total ? take(room.map((v, k) => (k === big ? v : 0))) : null, wide ? take(room.map((v, k) => (poor.has(k) ? 0 : v + 0.05 * colW[k]))) : null, wide ? take(donors) : null].filter(Boolean).slice(0, max);
      for (const W of cand) {
        // 낼 값(0.1mm)으로 어림한 그대로 확인한다 — 넓힌 열은 올림, 남는 차이는 가장 넓은 덜어 낸 열이
        const t = W.map((w, k) => (need[k] > 0 ? Math.ceil((w / HU_MM) * 10 + 0.3) : Math.round((w / HU_MM) * 10))); const rest = Math.round((sumOf(colW) / HU_MM) * 10) - sumOf(t);
        const wideAt = t.reduce((b, v, k) => (!(need[k] > 0) && !poor.has(k) && (b < 0 || v > t[b]) ? k : b), -1); if (wideAt < 0) continue; t[wideAt] += rest;
        const mm = t.map((v) => v / 10); const sig = mm.join(); if (seen.has(sig)) continue; seen.add(sig);
        p.tries.push({ widths: mm, cells });
      }
    };
    addTries(widen, 4);
    // 모두를 한꺼번에 넓힐 자리가 없으면 열 하나씩(드는 칸이 많은 열부터) — 풀리는 칸만이라도
    const byCol = new Map(); for (const q of widen) { const k = `${q.x.T.c.col}/${q.x.T.c.colSpan}`; if (!byCol.has(k)) byCol.set(k, []); byCol.get(k).push(q); }
    if (byCol.size > 1) for (const cells of [...byCol.values()].sort((x, y) => y.length - x.length).slice(0, 3)) addTries(cells, 2);
    if (p.tries.length) { p.base = clone(key, { kind: 'base', shrink }); for (const y of p.tries) y.at = clone(key, { kind: 'widths', shrink, widths: y.widths, tight: list.filter((q) => q.t).map((q) => ({ q })) }); }
  }
  // ── 3. 배경 그림 칸: 그 칸 문단을 줄 간격 → 장평·자간 차례로 조여 남는 자리가 문턱(need) 위로 돌아오는 가장 작은 단계
  const imgs = (m.imgs || []).map((x) => { const T = cellAt(x); return T ? { ...x, T } : null; }).filter(Boolean);
  for (const x of imgs) {
    const c = x.T.c; const f = factOf(x.id); const minH = Number(c.height) || 0;
    const sizes = c.paras.map((p) => paraSize(p)); const size = Math.max(0, ...sizes) || 1000;
    const lines = Math.max(1, x.lines || 1); const over = (x.textHu || 0) + x.need - Math.max(minH, 0);
    const pitch = (x.textHu || 0) / lines || size * 1.6;
    if (over > 0) { f.cut = Math.max(1, Math.ceil(over / pitch)); const live = c.paras.reduce((n, p) => n + chars(p).filter((ch) => /\S/.test(ch)).length, 0); f.cutChars = Math.round((live / lines) * f.cut); }
    if (!x.condense) continue;
    const per5 = 0.05 * lines * size; const k = Math.max(1, Math.ceil(over / per5));
    const steps = k <= 6 ? [k - 1, k, k + 1].filter((v) => v >= 1 && v <= 6).map((v) => ({ lineDown: v * 5 })) : [{ lineDown: 30 }];
    if (k >= 6) steps.push({ lineDown: 30, condense: 95 }, { lineDown: 30, condense: 90 });
    x.tries = steps.map((s) => ({ ...s, at: clone(x.ref, { kind: 'img', step: s, cell: x }) }));
  }
  if (clones.length && left() > 200) {
    const doc = parse(small(clones.map(({ T }) => noSetup(noLines(T.sec.xml.slice(T.host.start, T.host.end))).replace(/^(<hp:p\b[^>]*?\spageBreak=")1"/, '$10"'))));
    const keyIn = (i, key) => key.replace(/^s\d+\/p\d+/, `s0/p${i}`);
    const groups = new Map(); const tight = (refs, s) => { const k = JSON.stringify(s); if (!groups.has(k)) groups.set(k, { s, refs: [] }); groups.get(k).refs.push(...refs); };
    clones.forEach((c, j) => {
      const i = j + 1;
      if (c.shrink) { try { doc.editTable(keyIn(i, c.key), c.shrink); } catch (err) { c.error = String(err?.message || err).slice(0, 80); } }
      if (c.kind === 'widths') { try { doc.editTable(keyIn(i, c.key), [{ op: 'col_widths', widths: c.widths }]); } catch (err) { c.error = String(err?.message || err).slice(0, 80); } for (const { q } of c.tight) tight([keyIn(i, q.x.at)], { condense: q.t }); }
      if (c.kind === 'img') tight(c.cell.T.c.paras.map((p) => keyIn(i, p.ref)), { ...(c.step.lineDown ? { lineDown: c.step.lineDown } : {}), ...(c.step.condense ? { condense: c.step.condense } : {}) });
    });
    for (const { s, refs } of groups.values()) e.tightenParagraphs(doc, refs, s);
    const bytes = e.docBytesSync(doc); mark('clones');
    const d = new dep.mod.HwpDocument(new Uint8Array(bytes));
    try {
      const R = dep.pf.physRefs(doc); const refs = async () => ({ doc, R }); const idx = new Map(e.scanTables(doc.sections[0]).tables.map((t) => [t.key, t]));
      if (plans.some((p) => p.base)) {
        const lineMap = (i, key) => {
          const t = idx.get(keyIn(i, key)); const got = new Map(); if (!t) return got;
          const path = cellPath(d, doc, e, R, 0, t); if (!path) return got;
          t.cells.forEach((c, ci) => c.paras.forEach((p, pi) => {
            const text = chars(p); if (!text.some((ch) => /\S/.test(ch))) return;
            const L = linesAt(d, 0, path.phys, path.of(ci, pi), text); got.set(`${c.row}|${c.col}|${pi}`, L ? judge(text, L) : null);
          }));
          return got;
        };
        for (const p of plans) {
          if (!p.base) continue; const was = lineMap(p.base, p.key); const keyOf = (q) => `${q.x.row}|${q.x.col}|${q.x.T.c.paras.indexOf(q.p)}`;
          const other = new Set(p.list.filter((q) => !q.t).map(keyOf));   // 이미 갈려 있던 칸(이 후보가 넓히지 않는 칸은 그대로여도 된다)
          p.ok = p.tries.find((y) => {
            if (clones[y.at - 1].error || !was.size) return false; const now = lineMap(y.at, p.key); const mine = new Set(y.cells.map(keyOf));
            return [...was].every(([k, v]) => { if (v == null) return true; const n = now.get(k); return !!n && n.n <= v.n && (!n.bad || (v.bad && !mine.has(k) && other.has(k))); });
          }) || null;
        }
      }
      if (imgs.some((x) => x.tries?.length)) {
        const stats = { pages: d.pageCount() }; await dep.imgSlacksOf(d, stats, refs);
        for (const x of imgs) { for (const y of x.tries || []) { const hit = (stats.imgSlacks || []).find((s) => s.ref === keyIn(y.at, x.ref) && s.row === x.row && s.col === x.col); y.slack = hit?.slack; } x.ok = (x.tries || []).find((y) => y.slack >= x.need) || null; const best = Math.max(0, ...(x.tries || []).map((y) => y.slack || 0)); if (!x.ok && best) factOf(x.id).best = best; }
      }
    } finally { d.free?.(); }
    mark('cloned');
  }
  // ── 4. 고른 것 모으기
  let fixes = [];
  for (const p of plans) {
    const condensed = p.list.filter((q) => q.t); const wide = p.ok ? p.ok.cells : [];
    if (wide.length) fixes.push({ ids: wide.map((q) => q.x.id), table: p.key, op: 'widths', widths: p.ok.widths });
    // 한 표 안의 글은 같은 값으로(칸마다 97·94 가 섞이지 않게) — 가장 많이 조인 값에서도 바르게 되는 칸만, 아니면 제 값
    const low = Math.min(...condensed.map((q) => q.t)); const li = 1 + CONDENSE.indexOf(low);
    const by = new Map(); for (const q of condensed) { const t = q.got[li] && !q.got[li].bad && q.got[li].n <= q.got[0].n ? low : q.t; if (!by.has(t)) by.set(t, []); by.get(t).push(q); }
    for (const [t, qs] of by) fixes.push({ ids: qs.map((q) => q.x.id), table: p.key, op: 'tighten', at: qs.map((q) => q.x.at), condense: t });
    for (const q of p.list) if (!q.t && !wide.includes(q)) factOf(q.x.id).why ??= q.w ? 'no_room' : 'too_long';
  }
  for (const x of imgs) if (x.ok) fixes.push({ ids: [x.id], table: x.ref, op: 'tighten', cell: [x.row, x.col], at: x.T.c.paras.map((p) => p.ref), ...(x.ok.lineDown ? { lineDown: x.ok.lineDown } : {}), ...(x.ok.condense ? { condense: x.ok.condense } : {}) }); else factOf(x.id).why ??= x.condense ? 'no_room' : 'new_table';
  for (const g of m.given || []) fixes.push({ ids: [g.id], table: g.table, op: 'given', ops: g.ops });
  // ── 5. 전체 사본에 한꺼번에 넣어 조판으로 확인 — 안 되는 것만 빼고 한 번 더(두 번째에도 안 되는 것은 뺀다)
  const before = m.before || {}; const known = new Set(before.wraps || []); const target = new Map([...(m.wraps || []), ...(m.imgs || [])].map((x) => [x.id, x]));
  let doc = base; let full = 0;
  for (let round = 0; round < 2 && fixes.length; round++) {
    if (left() < Math.max(250, full * 1.1)) { for (const f of fixes) for (const id of f.ids) factOf(id).why = 'time'; fixes = []; break; }
    const t1 = performance.now(); if (round) doc = parse(m.bytes);
    const bad = new Set(); let grew = false;
    for (const f of fixes) if (f.op === 'given' || f.op === 'widths') { try { doc.editTable(f.table, f.op === 'given' ? f.ops : [{ op: 'col_widths', widths: f.widths }]); } catch (err) { bad.add(f); f.error = String(err?.message || err).slice(0, 120); } }
    const tg = new Map(); for (const f of fixes) if (f.op === 'tighten') { const s = { ...(f.lineDown ? { lineDown: f.lineDown } : {}), ...(f.condense ? { condense: f.condense } : {}) }; const k = JSON.stringify(s); if (!tg.has(k)) tg.set(k, { s, refs: [] }); tg.get(k).refs.push(...f.at); }
    for (const { s, refs } of tg.values()) e.tightenParagraphs(doc, refs, s);
    const res = (await dep.estimatePages({ docs: [{ bytes: e.docBytesSync(doc) }], sparseBelow: m.sparseBelow }, performance.now())).results[0];
    out.tries++; full = performance.now() - t1; mark(`full${round + 1}`);
    if (!res || res.error) { fixes = []; break; }
    const now = new Map((res.cellWraps || []).map((c) => [`${c.ref}|${c.at}`, c])); const slack = new Map((res.imgSlacks || []).map((s) => [`${s.ref}|${s.row}|${s.col}`, s.slack]));
    // 넓힌 표에 새로 생긴 줄 바뀜(고치기 전에 없던 칸)
    const spoiled = new Set([...now.values()].filter((c) => !known.has(`${c.ref}|${c.at}`)).map((c) => c.ref));
    for (const f of fixes) {
      if (f.op !== 'tighten' || !f.cell) { if (f.op !== 'given' && f.ids.some((id) => { const x = target.get(id); return now.has(`${x.ref}|${x.at}`); })) bad.add(f); if ((f.op === 'widths' || f.op === 'given') && spoiled.has(f.table)) bad.add(f); }
      else { const x = target.get(f.ids[0]); if (!((slack.get(`${x.ref}|${x.row}|${x.col}`) ?? -1) >= x.need)) bad.add(f); }
    }
    // 쪽 수가 늘면 표 폭을 바꾼 고침이 원인일 수 있다 — 첫 번째에는 그것을 빼고 다시, 두 번째에도 늘면 아무것도 내지 않는다
    // (한 쪽보다 긴 글자처럼 표를 쪽에서 나뉘게 하면 쪽이 느는 것이 맞다 — 그때는 쪽 수로 가리지 않는다)
    const splits = fixes.some((f) => f.op === 'given' && !bad.has(f) && f.ops.some((o) => o.treat_as_char === false));
    if (!splits && Number.isFinite(before.pages) && res.pages > before.pages) { const w = fixes.filter((f) => f.op === 'widths' || f.op === 'given'); if (round || !w.length) { for (const f of fixes) for (const id of f.ids) factOf(id).why = 'pages'; fixes = []; break; } for (const f of w) bad.add(f); grew = true; }
    out.after = { pages: res.pages, heads: (res.heads || []).map((h) => ({ ref: h.ref, page: h.page + 1, text: h.text, style: h.style })), sparse: (res.sparseSig || []).map(([p, s]) => [p + 1, s]), lastFill: res.lastFill };
    if (!bad.size) break;
    for (const f of bad) for (const id of f.ids) factOf(id).why ??= f.error ? 'error' : 'unconfirmed';
    fixes = fixes.filter((f) => !bad.has(f)); if (round) out.after.partial = true;
    // 남은 고침은 이 조판에서 저마다 확인됐다 — 시간이 없으면 다시 조판하지 않는다(쪽 수가 늘어 뺀 것이 있으면 남은 것도 확인하지 못한 셈이라 내지 않는다)
    if (left() < Math.max(250, full * 1.1)) { if (grew) { for (const f of fixes) for (const id of f.ids) factOf(id).why = 'time'; fixes = []; } else out.after.partial = true; break; }
  }
  out.fixes = fixes;
  return done();
}
