// [hwpx-cowork] 2026-12-14 쪽 사실표 read(view='pages') — 그림 없이 조판 결과의 수치로 쪽마다 채움·첫·끝 문단·개체 수와 볼 만한 곳(⚠)을 글로 준다.
// 근거: 30쪽 공고문 실험(artifacts/page-view-design-20261214/DESIGN.md §2) — AI 가 쪽 그림 158장을 보고 고친 것(표 폭·쪽 나누기·줄 넘김·차례 쪽 번호) 거의 모두가
// 조판 결과의 수치로 셀 수 있었다. 이 보기는 그 수치를 먼저 주고, 그림(read(view='preview'))은 ⚠ 쪽을 고르는 데 쓴다.
//   rawFacts(d)          = 작업 스레드(server/mcp2/preview.js 작업자)에서 엔진 문서(rhwp HwpDocument)로 — 엔진 문단 번호(물리)·px 그대로
//   buildFacts(raw, doc) = 주 스레드에서 본문 주소(s0/p12)·표 열쇠(s0/p3#t0)·스타일 이름·차례 쪽 번호로 — 순수(문서·meta 를 고치지 않는다)
//   factsText(f, …)      = 보기 글
// ⚠ 는 막지 않는 사실이다(서식 점검과 같은 갈래). 문서 글은 쪽 첫 줄 40자·짧은 마지막 줄·제목 글만 싣는다.
import { physicalParas } from '../../engine/toc.js';
import { styleDefinitions } from '../../engine/formatting.js';
import { HF, topLevel, bodyControls } from '../../engine/page-controls.js';   // 2026-12-14 server/layout-worker.js 와 한 곳

export { topLevel, bodyControls };
const FLOAT = new Set(['behindText', 'inFrontOfText']);
const round1 = (v) => Math.round(v * 10) / 10;
const mm = (px) => round1((px * 25.4) / 96);
const visible = (s) => String(s || '').replace(/\s+/g, '');
const chars = (s) => Array.from(String(s || ''));
const clip = (s, n) => { const a = chars(String(s || '').replace(/\s+/g, ' ').trim()); return a.length > n ? `${a.slice(0, n).join('')}…` : a.join(''); };

export const SHORT_LAST = 3;        // 마지막 줄 글자(빈칸 뺌)가 이 수 이하면 ⚠ (예: '150백만원 이내' 의 '이내' 만 다음 줄로)
export const EMPTY_BELOW = 0.5;     // 채움이 이보다 낮고 다음 쪽 첫 내용이 통째로 넘어갔으면 ⚠
const WIDE_PX = 3.8;               // 본문 폭을 이만큼(px, 1mm) 넘으면 ⚠
const WIDE_CELL = 0.5;             // 짧은 마지막 줄을 셀 칸 = 본문 폭의 이 몫이 넘는 칸
export const SHORT_PER_PAGE = 3;   // 쪽마다 짧은 마지막 줄 ⚠ 를 이만큼 싣고 나머지는 수로
const HEAD_MAX = 40;               // 홀로 남은 제목 후보의 글자 수 상한

/** 한 쪽에 놓인 본문 문단(표·그림 주인 문단 포함) → Map('구역/문단' → [구역, 엔진 문단, 그 쪽 첫 글 줄의 charStart]) — server/layout-worker.js pageParas 와 같은 셈 */
export function pageParas(d, p) {
  const out = new Map();
  let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
  let controls = []; try { controls = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { controls = []; }
  addParas(out, runs, bodyControls(controls));
  return out;
}
function addParas(out, runs, controls) {
  for (const x of [...runs, ...controls]) {
    if (!topLevel(x)) continue;
    const k = `${x.secIdx ?? 0}/${x.paraIdx}`; const cs = x.charStart ?? 0;
    const was = out.get(k); if (!was) out.set(k, [x.secIdx ?? 0, x.paraIdx, cs]); else was[2] = Math.min(was[2], cs);
  }
}

/** 줄 나누기: 같은 쪽에서 세로 가운데가 글자 높이의 절반 안이면 한 줄(글자 크기가 다른 조각도 한 줄로) */
function splitLines(items) {
  const sorted = items.slice().sort((a, b) => a.p - b.p || a.cy - b.cy || a.x - b.x);
  const lines = [];
  for (const it of sorted) {
    const line = lines.at(-1);
    if (line && line.p === it.p && Math.abs(it.cy - line.cy) < 0.5 * Math.max(it.h, line.h)) { line.parts.push(it); line.h = Math.max(line.h, it.h); continue; }
    lines.push({ p: it.p, cy: it.cy, h: it.h, parts: [it] });
  }
  for (const l of lines) l.text = l.parts.sort((a, b) => a.x - b.x).map((x) => x.text).join('');
  return lines;
}

/**
 * 작업 스레드: 엔진 문서 d 의 모든 쪽 → { pages:[{ shown, sec, w, h, fill, paras, firstLine, tables, images, objs, wide, firstBreak, firstCont }], short:[…], heads:[…], tables:[[sec, para, ctl]] }
 * 문단 번호는 엔진의 것(물리), 길이는 px(96dpi).
 */
export function rawFacts(d) {
  const N = d.pageCount();
  const pages = []; const groups = new Map(); const tables = new Map();
  const perPage = [];     // [hwpx-cowork] 2026-12-19 쪽마다 { paras, content, body } — orphanHeads 의 입력
  const props = new Map(); const propsOf = (sec, para) => {
    const k = `${sec}/${para}`;
    if (!props.has(k)) { try { props.set(k, JSON.parse(d.getParaPropertiesAt(sec, para))); } catch { props.set(k, null); } }
    return props.get(k);
  };
  // [hwpx-cowork] 2026-12-19 머리말·꼬리말 안 그림(2차 작성 평가 18번 — 쪽마다 's0/p0(이어짐)'으로 잡혀 새 쪽 시작 표시가 가려졌다): foreignControl
  const foreign = foreignControl(paraFirsts(d));
  for (let p = 0; p < N; p++) {
    let info = {}; try { info = JSON.parse(d.getPageInfo(p)) || {}; } catch { info = {}; }
    let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
    let all = []; try { all = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { all = []; }
    all = all.filter((c) => !foreign(c, p));
    const ctls = bodyControls(all);
    const top = info.headerArea ? info.headerArea.y + info.headerArea.height : (info.marginTop || 0) + (info.marginHeader || 0);
    const bottom = info.footerArea ? info.footerArea.y : (info.height || 0) - (info.marginBottom || 0) - (info.marginFooter || 0);
    const body = runs.filter((r) => r.paraIdx != null && r.paraIdx < HF);
    let low = top;
    for (const r of body) if (r.y >= top - 1 && r.y < bottom) low = Math.max(low, Math.min(bottom, r.y + r.h));
    for (const c of all) if (!FLOAT.has(c.wrap) && c.y >= top - 1 && c.y < bottom) low = Math.max(low, Math.min(bottom, c.y + c.h));
    const fill = bottom > top ? Math.round(((low - top) / (bottom - top)) * 100) / 100 : null;
    const paras = new Map(); addParas(paras, runs, ctls);
    const content = new Set();
    // 쪽 첫 줄(본문·칸 글 — 머리말 빼고, 위에서부터)
    const firstItems = body.filter((r) => visible(r.text)).map((r) => ({ p, cy: r.y + r.h / 2, h: r.h, x: r.x, text: r.text }));
    const firstLine = firstItems.length ? splitLines(firstItems)[0].text : '';
    // 개체: 본문 폭 넘침·수
    const bl = info.bodyLeft ?? (info.marginLeft || 0); const br = info.bodyRight ?? ((info.width || 0) - (info.marginRight || 0));
    let nt = 0, ni = 0; const wide = []; const objs = []; const cellsOf = new Map();
    for (const c of ctls) {
      if (!topLevel(c)) continue;
      const sec = c.secIdx ?? 0;
      content.add(`${sec}/${c.paraIdx}`);
      objs.push([sec, c.paraIdx, c.type]);
      if (c.type === 'table') {
        nt++;
        const tk = `${sec}/${c.paraIdx}`; let s = tables.get(tk); if (!s) tables.set(tk, (s = new Set())); s.add(c.controlIdx);
        cellsOf.set(`${tk}/${c.controlIdx}`, new Map((c.cells || []).map((x) => [x.cellIdx, [x.row, x.col, x.w]])));
      } else if (c.type === 'image') ni++;
      if (FLOAT.has(c.wrap)) continue;
      const left = bl - c.x, right = c.x + c.w - br;
      if (left > WIDE_PX || right > WIDE_PX) wide.push({ type: c.type, sec, para: c.paraIdx, ctl: c.controlIdx, left: round1(Math.max(0, left)), right: round1(Math.max(0, right)) });
    }
    // 줄 무리: 본문 문단, 본문 표 칸의 문단(칸 안 표는 뺀다)
    for (const r of body) {
      if (!visible(r.text)) continue;
      const sec = r.secIdx ?? 0;
      let key; let meta;
      if (r.parentParaIdx == null) { key = `t|${sec}|${r.paraIdx}`; meta = { sec, host: r.paraIdx }; content.add(`${sec}/${r.paraIdx}`); }
      else {
        if (Array.isArray(r.cellPath) && r.cellPath.length > 1) continue;
        const cp = r.cellParaIdx ?? r.paraIdx;
        key = `c|${sec}|${r.parentParaIdx}|${r.controlIdx}|${r.cellIdx}|${cp}`;
        const rc = cellsOf.get(`${sec}/${r.parentParaIdx}/${r.controlIdx}`)?.get(r.cellIdx);
        meta = { sec, host: r.parentParaIdx, ctl: r.controlIdx, cell: r.cellIdx, row: rc?.[0] ?? null, col: rc?.[1] ?? null, wide: rc ? rc[2] >= WIDE_CELL * (br - bl) : null };
      }
      let g = groups.get(key); if (!g) groups.set(key, (g = { ...meta, items: [] }));
      if (g.row == null && meta.row != null) { g.row = meta.row; g.col = meta.col; g.wide = meta.wide; }
      g.items.push({ p, cy: r.y + r.h / 2, h: r.h, x: r.x, text: r.text });
    }
    perPage.push({ paras: [...paras.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), content, body });
    pages.push({ shown: info.pageNumber ?? p + 1, sec: info.sectionIndex ?? 0, w: info.width, h: info.height, fill, paras: [...paras.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), firstLine: clip(firstLine, 40), tables: nt, images: ni, objs, wide });
  }
  // 쪽 첫 문단이 앞 쪽에서 이어졌는지, 쪽 나눔으로 시작했는지
  for (let p = 0; p < N; p++) {
    const first = pages[p].paras[0];
    if (!first) continue;
    const prev = p > 0 ? pages[p - 1].paras : [];
    pages[p].firstCont = first[2] > 0 || prev.some((x) => x[0] === first[0] && x[1] === first[1]);
    if (!pages[p].firstCont && p > 0) pages[p].firstBreak = propsOf(first[0], first[1])?.pageBreakBefore === true;
  }
  // 마지막 줄이 짧은 문단(둘째 줄부터)
  const short = [];
  for (const g of groups.values()) {
    const lines = splitLines(g.items);
    if (lines.length < 2) continue;
    const last = lines.at(-1); const v = chars(visible(last.text));
    if (g.ctl != null && g.wide !== true) continue;   // 좁은 칸은 짧은 끝 줄이 흔하다 — 본문 폭 절반이 넘는 칸만
    if (v.length >= 1 && v.length <= SHORT_LAST) short.push({ page: last.p, sec: g.sec, host: g.host, ctl: g.ctl ?? null, cell: g.cell ?? null, row: g.row ?? null, col: g.col ?? null, text: v.join(''), lines: lines.length });
  }
  // 쪽 맨 아래에 홀로 남은 한 줄 문단(제목 후보 — 제목인지는 주 스레드가 스타일·글로 가린다)
  // [hwpx-cowork] 2026-12-19 판정은 orphanHeads 한 곳(조판 작업자의 저장 영수증·서식 점검 — server/layout-worker.js — 도 같은 함수)
  const heads = orphanHeads(perPage, propsOf);
  return { pages, short, heads, tables: [...tables].flatMap(([k, s]) => [...s].sort((a, b) => a - b).map((ctl) => [...k.split('/').map(Number), ctl])) };
}

/** [hwpx-cowork] 2026-12-19 구역마다 본문 문단의 첫 쪽(엔진 getPageOfPosition — 거의 0) → [[쪽…] 구역마다] */
export function paraFirsts(d) {
  const out = [];
  for (let s = 0; s < 1000; s++) {
    const f = [];
    for (let i = 0; i < 100000; i++) { let r = null; try { r = JSON.parse(d.getPageOfPosition(s, i)); } catch { r = null; } if (!r?.ok) break; f.push(r.page); }
    if (!f.length) break;
    out.push(f);
  }
  return out;
}
/**
 * [hwpx-cowork] 2026-12-19 머리말·꼬리말(바탕쪽) 안 개체인가 → (control, 쪽) => 참이면 본문 문단의 것으로 세지 않는다.
 * 엔진은 머리말 글 줄은 paraIdx 0xFFFFFFFF 로 내지만 머리말 안 그림·도형은 그 머리말 문단 번호(대개 0)로 낸다 — 본문 s0/p0 의 개체처럼 보였다(2차 작성 평가 18번).
 * 본문의 그림·도형·글상자는 제 문단이 놓인 쪽(그 문단의 첫 쪽 ~ 다음 문단의 첫 쪽)에만 있다 — 그 밖의 쪽에 나온 표가 아닌 개체는 머리말·꼬리말 것으로 본다
 * (쪽 사실표·조판 작업자의 홀로 남은 제목·마지막 쪽 표가 함께 쓴다. 넘길 것: engine/page-controls.js bodyControls 의 다른 쓰임 — 서식이 정한 새 쪽 판정 등)
 */
export function foreignControl(firsts) {
  return (c, p) => {
    if (c?.type === 'table' || !topLevel(c)) return false;
    const f = firsts[c.secIdx ?? 0]; if (!f || c.paraIdx >= f.length) return false;
    const lo = f[c.paraIdx]; const hi = c.paraIdx + 1 < f.length ? f[c.paraIdx + 1] : (firsts[(c.secIdx ?? 0) + 1]?.[0] ?? Infinity);
    return p < lo || p > hi;
  };
}

/**
 * [hwpx-cowork] 2026-12-19 쪽 하나의 본문 문단·글·개체가 있는 문단·본문 글 조각 — orphanHeads 의 입력(조판 작업자가 쓴다 — rawFacts 와 같은 셈)
 * → { paras:[[구역, 엔진 문단, charStart]…](차례), content:Set('구역/문단'), body:[글 조각] }
 */
export function pageSlice(d, p, foreign = null) {
  let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
  let all = []; try { all = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { all = []; }
  const ctls = bodyControls(foreign ? all.filter((c) => !foreign(c, p)) : all);
  const body = runs.filter((r) => r.paraIdx != null && r.paraIdx < HF);
  const paras = new Map(); addParas(paras, runs, ctls);
  const content = new Set();
  for (const c of ctls) if (topLevel(c)) content.add(`${c.secIdx ?? 0}/${c.paraIdx}`);
  for (const r of body) if (visible(r.text) && r.parentParaIdx == null) content.add(`${r.secIdx ?? 0}/${r.paraIdx}`);
  return { paras: [...paras.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]), content, body };
}

/**
 * [hwpx-cowork] 2026-12-19 쪽 맨 아래에 홀로 남은 한 줄 문단(제목 후보) — 쪽 사실표(read(view='pages'))와 저장 영수증·서식 점검(조판 작업자)이 같은 판정을 쓴다.
 * perPage[p] = pageSlice 꼴. 조건: 그 쪽의 마지막 글·개체 문단이 그 쪽에서 시작한 한 줄 글이고(앞 쪽에서 이어지지 않음, 다음 쪽에 이어지지 않음), 다음 쪽 첫 내용이 다른 문단, 글 HEAD_MAX 자 이하.
 * → [{ page(0부터), sec, para(엔진 문단), text, headType, keepWithNext }]
 */
export function orphanHeads(perPage, propsOf = () => null) {
  const heads = [];
  const N = perPage.length;
  for (let p = 0; p + 1 < N; p++) {
    const pg = perPage[p];
    const L = pg.paras.filter((x) => pg.content.has(`${x[0]}/${x[1]}`)).at(-1); if (!L) continue;
    if (L[2] > 0 || (p > 0 && perPage[p - 1].paras.some((x) => x[0] === L[0] && x[1] === L[1]))) continue;
    const nx = perPage[p + 1];
    const next = nx.paras.find((x) => nx.content.has(`${x[0]}/${x[1]}`));
    if (!next || (next[0] === L[0] && next[1] === L[1])) continue;
    // [hwpx-cowork] 2026-12-20 다음 글이 서식이 정한 새 쪽(새 구역·'앞에서 쪽 나눔')에서 시작하면 홀로 남은 제목이 아니다 — 흐름 때문에 넘어간 때만 센다.
    //  (통합 확인: 구역 끝 줄 '3부 본문' 뒤 새 구역 · 샘플 18 결과의 차례 끝 줄·서명 줄 뒤 쪽 나눔이 잡혀 fix 가 그 줄 혼자 한 쪽을 차지하게 권했다.
    //   진짜 사례(샘플 18 표 제목 「< 선정 심사 기준 >」 뒤 표가 흐름으로 다음 쪽)는 그대로 잡힌다. dropIntendedSparse·tailShort 의 '서식이 정한 새 쪽'과 같은 셈)
    if (next[0] !== L[0] || propsOf(next[0], next[1])?.pageBreakBefore === true) continue;
    // [hwpx-cowork] 2026-12-20 다음 쪽이 빈 문단으로 시작하고 그 빈 문단이 쪽 나눔(서식이 정한 새 쪽 — 장 간지 뒤 빈 쪽·장 시작)이면 홀로 남은 제목이 아니다(재시험 18:
    //  장 간지의 절 목록 끝 줄 「3. 기관별 역할」 — 다음 쪽 첫 문단은 쪽 나눔 pageBreak="1" 이 걸린 빈 문단이고 글은 그 뒤 문단에서 시작했다). lead = 다음 쪽에서 next 까지의
    //  문단(그 쪽에서 시작한 것) — 엔진 속성은 여기서, XML 의 pageBreak="1" 은 문서를 가진 쪽(server/layout-worker.js orphanHeadsOf · buildFacts)이 본다
    const upto = nx.paras.findIndex((x) => x[0] === next[0] && x[1] === next[1]);
    const lead = nx.paras.slice(0, upto + 1).filter((x) => x[0] === L[0] && x[1] > L[1] && !(x[2] > 0)).map((x) => x[1]);
    if (lead.some((q) => propsOf(L[0], q)?.pageBreakBefore === true)) continue;
    if (nx.body.some((r) => r.parentParaIdx == null && (r.secIdx ?? 0) === L[0] && r.paraIdx === L[1] && visible(r.text))) continue;   // 다음 쪽에 이어진 글
    const items = pg.body.filter((r) => r.parentParaIdx == null && (r.secIdx ?? 0) === L[0] && r.paraIdx === L[1] && visible(r.text)).map((r) => ({ p, cy: r.y + r.h / 2, h: r.h, x: r.x, text: r.text }));
    const lines = splitLines(items);
    if (lines.length !== 1) continue;
    const text = lines[0].text;
    if (chars(visible(text)).length > HEAD_MAX) continue;
    const pr = propsOf(L[0], L[1]);
    heads.push({ page: p, sec: L[0], para: L[1], text: clip(text, HEAD_MAX), headType: pr?.headType ?? null, keepWithNext: pr?.keepWithNext === true, lead });
  }
  return heads;
}

// ── 주 스레드 ──

/** 엔진 문단 번호(물리) → 본문 주소. 한 본문 문단이 여러 물리 문단이면 같은 주소 */
export function physRefs(doc) {
  const maps = doc.sections.map((sec) => {
    const idx = new Map(sec.bodyParas.map((rec, i) => [rec, i]));
    return physicalParas(sec).map((x) => ({ body: idx.get(x.rec), rec: x.rec, k: x.k }));
  });
  return {
    ref: (sec, para) => { const x = maps[sec]?.[para]; return x?.body != null ? `s${sec}/p${x.body}` : null; },
    entry: (sec, para) => maps[sec]?.[para] || null,
    firstPhys: (sec, body) => { const m = maps[sec]; if (!m) return -1; return m.findIndex((x) => x.body === body); },
  };
}

const LEAD = /^[\s□■○●◦▪▫◆◇◈※▶▷►\-–—·*]*(?:제\s*\d+\s*[장절편부관조]|\d+(?:[.-]\d+)*[.)]?|[IVXⅠ-Ⅻ]+[.)]|[가-힣][.)]|\(\d+\)|\([가-힣]\)|[①-⑳])\s*/;
const norm = (s) => String(s || '').replace(/[\s.·…‥ㆍ…]+/g, '');
// 문장 끝(제목이 아닌 줄): '…다.'·'…요.'(마침표까지 — '개요'·'필요' 같은 제목 낱말은 문장 끝이 아니다), '…니다'·'…이다'·'…한다', 개조식 '…음·함·임·됨'
const SENTENCE_END = /(?:[다요]\.|니다|이다|한다|된다|[음함임됨]\.?)\s*$/;
/** [hwpx-cowork] 2026-12-19 홀로 남은 한 줄 문단이 제목처럼 보이는가(스타일 이름·개요 수준·글머리·문장 끝) — 쪽 사실표와 저장 영수증이 같은 판정 */
// [hwpx-cowork] 2026-12-20 제목 글머리(headLooks 만 — 차례 맞추기의 LEAD 는 그대로): 숫자 번호는 한 마디 1~2자리이고 뒤에 '.'·')'·빈칸이 있을 때만.
//  LEAD 는 숫자 뒤를 묻지 않아 '3부 본문'(숫자 + 글자)·'2027.1.14.'(표지 날짜 — 샘플 22 결과)까지 제목 글머리로 읽었다
const HEAD_LEAD = /^[\s□■○●◦▪▫◆◇◈※▶▷►\-–—·*]*(?:제\s*\d+\s*[장절편부관조]|\d{1,2}(?:[.-]\d{1,2})*(?:[.)]|\s)|[IVXⅠ-Ⅻ]+[.)]|[가-힣][.)]|\(\d+\)|\([가-힣]\)|[①-⑳])/;
export function headLooks(h, styleName = '') {
  const t = String(h?.text || '').trim();
  return /제목|개요|heading|title/i.test(styleName || '') || /^outline$/i.test(String(h?.headType || '')) || (HEAD_LEAD.test(t) && !SENTENCE_END.test(t) && chars(visible(t)).length <= 30);
}
const refPos = (ref) => { const m = /^s(\d+)\/p(\d+)/.exec(ref); return m ? [Number(m[1]), Number(m[2])] : [0, 0]; };
const after = (a, b) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);

/**
 * 차례(글 끝에 탭·채움 점 뒤 쪽 번호가 있는 줄) 쪽 번호와 그 제목이 실제 놓인 쪽(쪽 번호 표시)을 견준다. 차례 줄이 둘 넘을 때만.
 * → { entries, matched, wrong:[{ ref, title, num, actual, at }] } | null
 */
export function tocCheck(doc, shownOfRef) {
  let paras; try { paras = doc.paragraphs({ nested: true }); } catch { return null; }
  const entries = []; const isEntry = new Set();
  for (const p of paras) {
    const m = /^(.*?\S)[  ]*(?:\t+|[.·…‥ㆍ…]{3,})[ \t.·…‥ㆍ…]*(\d{1,4})\s*$/.exec(p.text || '');
    if (!m || chars(norm(m[1])).length < 2) continue;
    entries.push({ ref: p.ref, title: m[1].trim(), num: Number(m[2]) }); isEntry.add(p.ref);
  }
  if (entries.length < 2) return null;
  const exact = new Map(); const loose = new Map();
  const push = (m, k, p) => { if (!k) return; let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(p); };
  for (const p of paras) {
    if (isEntry.has(p.ref) || chars(p.text || '').length > 120) continue;
    push(exact, norm(p.text), p.ref); push(loose, norm(String(p.text || '').replace(LEAD, '')), p.ref);
  }
  let matched = 0; const wrong = [];
  for (const e of entries) {
    const at = refPos(e.ref);
    const pick = (list) => (list || []).find((r) => after(refPos(r), at));
    const hit = pick(exact.get(norm(e.title))) || pick(loose.get(norm(e.title.replace(LEAD, ''))));
    if (!hit) continue;
    const actual = shownOfRef(hit);
    if (actual == null) continue;
    matched++;
    if (actual !== e.num) wrong.push({ ref: e.ref, title: clip(e.title, 30), num: e.num, actual, at: hit });
  }
  return matched >= 2 ? { entries: entries.length, matched, wrong } : null;
}

/** rawFacts + 문서 → 쪽마다 사실·⚠, 차례 쪽 번호 대조 */
export function buildFacts(raw, doc) {
  const N = raw.pages.length;
  const R = physRefs(doc);
  const refOf = (sec, para) => R.ref(sec, para) || `s${sec}/?${para}`;
  const byHost = new Map(); for (const [sec, para, ctl] of raw.tables) { const k = `${sec}/${para}`; let a = byHost.get(k); if (!a) byHost.set(k, (a = [])); a.push(ctl); }
  const tableKey = (sec, para, ctl) => { const k = (byHost.get(`${sec}/${para}`) || []).indexOf(ctl); return `${refOf(sec, para)}#t${k < 0 ? 0 : k}`; };
  let styles = new Map(); try { styles = new Map(styleDefinitions(doc).map((s) => [String(s.id), s.name])); } catch { styles = new Map(); }
  const styleName = (sec, para) => {
    const x = R.entry(sec, para); const s = doc.sections[sec]; if (!x?.rec || !s) return null;
    const sid = /\sstyleIDRef="(\d+)"/.exec(s.xml.slice(x.rec.start, x.rec.start + 400))?.[1];
    return sid != null ? styles.get(sid) ?? null : null;
  };
  const xmlBreak = (sec, para) => {
    const x = R.entry(sec, para); const s = doc.sections[sec]; if (!x?.rec || !s || x.k > 0) return false;
    return /\spageBreak="1"/.test(s.xml.slice(x.rec.start, s.xml.indexOf('>', x.rec.start)));
  };
  // 문단이 처음 놓인 쪽
  const firstPage = new Map();
  raw.pages.forEach((pg, p) => { for (const [sec, para] of pg.paras) { const k = `${sec}/${para}`; if (!firstPage.has(k)) firstPage.set(k, p); } });
  const startReason = (p) => {
    if (p === 0) return 'first';
    const pg = raw.pages[p]; if (pg.sec !== raw.pages[p - 1].sec) return '새 구역';
    const f = pg.paras[0]; if (!f || pg.firstCont) return null;
    return pg.firstBreak || xmlBreak(f[0], f[1]) ? '쪽 나눔' : null;
  };
  const pages = raw.pages.map((pg, p) => {
    const first = pg.paras[0]; const last = pg.paras.at(-1);
    return { n: p + 1, shown: pg.shown, sec: pg.sec, fill: pg.fill, start: startReason(p), first: first ? refOf(first[0], first[1]) : null, firstCont: pg.firstCont === true, last: last ? refOf(last[0], last[1]) : null,
      firstLine: pg.firstLine, tables: pg.tables, images: pg.images, flags: [] };
  });
  // ⚠ 본문 폭 넘침(나뉜 표는 처음 쪽에만)
  const seenWide = new Set();
  raw.pages.forEach((pg, p) => {
    for (const w of pg.wide) {
      const k = `${w.sec}/${w.para}/${w.ctl}`; if (seenWide.has(k)) continue; seenWide.add(k);
      const what = w.type === 'table' ? `표 ${tableKey(w.sec, w.para, w.ctl)}` : `${w.type === 'image' ? '그림' : '개체'} [${refOf(w.sec, w.para)}]`;
      const side = w.left > 0 && w.right > 0 ? `왼쪽 ${mm(w.left)}mm·오른쪽 ${mm(w.right)}mm` : w.right > 0 ? `오른쪽 ${mm(w.right)}mm` : `왼쪽 ${mm(w.left)}mm`;
      pages[p].flags.push(`${what} 이 본문 폭을 넘음(${side})`);
    }
  });
  // ⚠ 마지막 줄이 짧은 문단
  const shortCount = new Map();
  for (const s of raw.short) {
    const n = (shortCount.get(s.page) || 0) + 1; shortCount.set(s.page, n);
    if (n > SHORT_PER_PAGE) continue;
    const where = s.ctl == null ? `[${refOf(s.sec, s.host)}]` : `표 ${tableKey(s.sec, s.host, s.ctl)}${s.row != null ? ` (${s.row},${s.col}) 칸` : ' 칸'}`;
    pages[s.page]?.flags.push(`${where} 마지막 줄이 ${chars(s.text).length}자 「${s.text}」(${s.lines}줄)`);
  }
  for (const [p, n] of shortCount) if (n > SHORT_PER_PAGE) pages[p]?.flags.push(`마지막 줄이 짧은 문단 ${n - SHORT_PER_PAGE}개 더`);
  // ⚠ 쪽 맨 아래에 홀로 남은 제목
  for (const h of raw.heads) {
    const name = styleName(h.sec, h.para) || '';
    const t = h.text.trim();
    if (!headLooks(h, name)) continue;
    if ((h.lead || []).some((q) => xmlBreak(h.sec, q))) continue;   // [hwpx-cowork] 2026-12-20 다음 쪽 앞머리 문단(빈 문단 포함)의 쪽 나눔 pageBreak="1" = 서식이 정한 새 쪽
    pages[h.page]?.flags.push(`[${refOf(h.sec, h.para)}] 「${t}」${name ? `(${name})` : ''} 가 쪽 맨 아래에 홀로 남음 — 다음 글은 다음 쪽`);
  }
  // ⚠ 아래가 비었다 — 다음 쪽 첫 내용이 통째로 넘어감(서식이 정한 새 쪽이 아닐 때)
  for (let p = 0; p + 1 < N; p++) {
    const pg = raw.pages[p]; const nx = raw.pages[p + 1];
    if (pg.fill == null || pg.fill >= EMPTY_BELOW || pages[p + 1].start || nx.firstCont || !nx.paras[0]) continue;
    const f = nx.paras[0]; const obj = nx.objs.find((o) => o[0] === f[0] && o[1] === f[1]);
    const kind = obj ? (obj[2] === 'table' ? '(표)' : obj[2] === 'image' ? '(그림)' : '(개체)') : '';
    pages[p].flags.push(`아래가 비었음(채움 ${Math.round(pg.fill * 100)}%) — 다음 쪽 첫 [${refOf(f[0], f[1])}]${kind} 이 이 쪽에 들지 않아 넘어감`);
  }
  // 차례 쪽 번호
  const shownOfRef = (ref) => {
    const [sec, body] = refPos(ref); const ph = R.firstPhys(sec, body); if (ph < 0) return null;
    const p = firstPage.get(`${sec}/${ph}`); return p == null ? null : raw.pages[p].shown;
  };
  // [hwpx-cowork] 2026-12-23 사용자 지시로 끔(tocCheck 는 남겨 둔다) — 본문 제목보다 앞에 있는 도식·표 칸의 같은 글을 제목으로 잡아 맞는 목차를 틀렸다고 알렸다
  // (12쪽 업무계획: 8줄 가운데 3줄, 추진방향 도식의 과제 이름). 다시 켜려면 진짜 제목을 가리는 법부터 고친다.
  // const toc = tocCheck(doc, shownOfRef);
  const toc = null;
  const flagged = pages.filter((x) => x.flags.length).map((x) => x.n);
  if (toc?.wrong.length) {
    const p = firstPage.get((() => { const [sec, body] = refPos(toc.wrong[0].ref); return `${sec}/${R.firstPhys(sec, body)}`; })());
    if (p != null && !flagged.includes(p + 1)) { flagged.push(p + 1); flagged.sort((a, b) => a - b); }
  }
  return { pages, toc, flagged, sections: [...new Set(pages.map((x) => x.sec))].map((s) => { const ps = pages.filter((x) => x.sec === s); return { sec: s, from: ps[0].n, to: ps.at(-1).n }; }) };
}

/** 쪽 번호 목록(1부터) → '1-3,5,7-8' */
export function compactPages(list) {
  const a = [...new Set(list)].sort((x, y) => x - y); const out = [];
  for (let i = 0; i < a.length; i++) {
    let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++;
    out.push(j > i ? `${a[i]}-${a[j]}` : `${a[i]}`); i = j;
  }
  return out.join(',');
}

/** 보기 글. pick = 보일 쪽(1부터 Set) — 없으면 모두. head = 머리 줄들, tail = 그림 호출에 붙일 인자 글 */
export function factsText(f, { head = [], pick = null, tail = '' } = {}) {
  const out = [...head];
  if (f.sections.length > 1) out.push(`구역: ${f.sections.map((s) => `구역 ${s.sec} = ${s.from === s.to ? `${s.from}쪽` : `${s.from}-${s.to}쪽`}`).join(' · ')}`);
  out.push("채움 = 쪽 본문 높이 가운데 글·개체가 닿은 데까지. 새 쪽 시작 = 쪽 나눔·새 구역으로 시작한 쪽. ⚠ = 그림으로 볼 만한 곳(사실 — 막지 않는다).");
  for (const x of f.pages) {
    if (pick && !pick.has(x.n)) continue;
    const bits = [`쪽 ${x.n}${x.shown !== x.n ? ` (쪽 번호 ${x.shown})` : ''}`];
    if (x.start && x.start !== 'first') bits.push(`새 쪽 시작(${x.start})`);
    bits.push(`채움 ${x.fill == null ? '?' : `${Math.round(x.fill * 100)}%`}`);
    if (x.first) bits.push(`${x.first}${x.firstCont ? '(이어짐)' : ''}${x.last && x.last !== x.first ? `~${x.last}` : ''}`);
    if (x.tables) bits.push(`표 ${x.tables}`);
    if (x.images) bits.push(`그림 ${x.images}`);
    if (x.firstLine) bits.push(`「${x.firstLine}」`);
    out.push(bits.join(' · '));
    for (const fl of x.flags) out.push(`  ⚠ ${fl}`);
  }
  if (f.toc) {
    out.push(f.toc.wrong.length
      ? `차례 쪽 번호: 맞춰 본 ${f.toc.matched}줄 가운데 ${f.toc.wrong.length}줄이 실제와 다름 — ${f.toc.wrong.slice(0, 20).map((w) => `[${w.ref}] 「${w.title}」 ${w.num} → ${w.actual}`).join(' · ')}${f.toc.wrong.length > 20 ? ` 외 ${f.toc.wrong.length - 20}줄` : ''}`
      : `차례 쪽 번호: 맞춰 본 ${f.toc.matched}줄 모두 실제와 같음`);
  }
  const flagged = pick ? f.flagged.filter((n) => pick.has(n)) : f.flagged;
  if (flagged.length) {
    const ids = compactPages(flagged);
    out.push(`⚠ 쪽 ${ids} — 그림: read(view='preview', id='${ids}'${tail}) 모아 보기 · 글자까지: 같은 호출에 detail=true`);
  } else out.push('⚠ 없음');
  return out.join('\n');
}
