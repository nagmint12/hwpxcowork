// 편집 뒤 조판 검사(V3) 작업자 — worker_threads 안에서만 돈다(server/layout-check.js 가 띄운다). 2026-11-12.
// 서버 차례 엔진(server/toc-engine.js)과 같은 우리 fork WASM(vendor/rhwp/pkg — HWPX_COWORK_ENGINE_PKG)을 이 스레드에서 따로 읽어
// 저장된 기록 파일을 열고 조판 결과만 읽는다(읽기 전용 — 문서를 고치거나 저장하지 않는다). 엔진 호출은 동기라 서버 스레드를 막지 않게 여기서 한다.
// 받는 일: { job, id, file(편집 뒤 기록 파일), beforeFile(편집 전 — 이 작업자가 그 문서의 앞 결과를 기억하지 않을 때만 연다), version, beforeVersion, positions:[{ref, sec, para}] }
//   또는 쪽 수 어림(2026-11-17): { job, kind: 'pages', docs: [{ bytes } | { file }] } → { job, ok, results: [{ pages, sections, lastFill, fills }] } (아래 estimatePages)
//     — 문서마다 ops(구조 op 를 이 스레드에서 문서 엔진으로 반영한 뒤 잰다 — 큰 문서의 개체 → 본문)·covered(글 앞 그림이 본문 글을 덮는 쪽)를 줄 수 있다
// 돌려줌: { job, ok, before:{pages}, after:{pages}, changedPages:[쪽(0부터)], refPages:[{ref, page}], overflow:[{kind, page, cell}], ms, rss }
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import crypto from 'node:crypto';   // [hwpx-cowork] 2026-12-21 배경 그림 지문(imgSlacksOf)
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { diffArrays } from 'diff';
import { topLevel, bodyControls } from '../engine/page-controls.js';   // 2026-12-14 칸 안 표를 본문 문단으로 세지 않게(server/mcp2/page-facts.js 와 한 곳)
// [hwpx-cowork] 2026-12-19 쪽 사실표와 같은 판정(홀로 남은 제목·머리말 안 개체) — 정적 import: page-facts 는 engine/ 만 부르고 이 작업자로 되돌아오는 고리가 없다
// (앱 묶기 규칙 '순환 고리 안의 모듈을 동적 import 하지 않는다'에 걸리지 않지만 정적으로 둔다. 엔진 모듈은 첫 쪽 수 어림에서 어차피 읽는다 — 작업자 시작 약 0.2초 더)
import * as pf from './mcp2/page-facts.js';
// [hwpx-cowork] 2026-12-22 서식 점검의 고침을 조판으로 고르고 확인하는 일(kind 'checkFix' — server/check-fix.js 가 맡긴다)
import { checkFixJob } from './check-fix-layout.js';

const pkgDir = workerData?.pkgDir;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
globalThis.measureTextWidth ??= (font, text) => String(text).length * 10;   // toc-engine.js 와 같은 스텁(글자 폭은 엔진 안 폭 표)
mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) });

/**
 * 문서 하나의 조판 요약: 쪽 수, 쪽마다 글(바뀐 쪽 견주기), 표마다 칸 글·줄 수·넘침(칸 상자 아래로 나간 글 — 엔진 배치 결과).
 * 표 = 본문 표(구역·주인 문단·조판 부호 번호 — 편집 전후 짝은 pairTables 가 짓는다), 칸 열쇠 = 표 안 경로(칸 안 표도 — 바깥 칸·그 칸 문단·안쪽 표·안쪽 칸).
 * 2026-11-12 2차 검토: 칸 안 표를 건너뛰어 중첩 칸의 넘침을 놓쳤고, 표 등장 차례를 열쇠로 써서 앞 표를 지우면 다른 표끼리 견줬다
 */
function cellKey(r) {
  const path = Array.isArray(r.cellPath) && r.cellPath.length ? r.cellPath : [{ cellIndex: r.cellIdx }];
  return path.map((e, i) => (i === 0 ? `${e.cellIndex}` : `${path[i - 1].cellParaIndex}/${e.controlIndex}/${e.cellIndex}`)).join('>');
}
function summarize(d) {
  const pages = d.pageCount();
  const pageTexts = []; const tables = new Map(); const boxes = new Map();
  for (let p = 0; p < pages; p++) {
    pageTexts.push(d.getPageText(p));
    let runs = [];
    try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
    for (const r of runs) {
      if (r.parentParaIdx == null) continue;
      const tk = `${r.secIdx}/${r.parentParaIdx}/${r.controlIdx}`;
      let t = tables.get(tk);
      if (!t) {
        // 약한 지문 = 칸 구조(행·열·병합) — 글이 바뀐 표도 구조로 짝짓는다
        let shape = '';
        try { shape = JSON.parse(d.getTableCellBboxes(r.secIdx, r.parentParaIdx, r.controlIdx)).filter((b, i, a) => a.findIndex((x) => x.cellIdx === b.cellIdx) === i).map((b) => `${b.row},${b.col},${b.rowSpan},${b.colSpan}`).join(';'); } catch { shape = ''; }
        t = { sec: r.secIdx, order: r.parentParaIdx * 1000 + r.controlIdx, shape, cells: new Map() };
        tables.set(tk, t);
      }
      const nested = Array.isArray(r.cellPath) && r.cellPath.length > 1;
      const ck = cellKey(r);
      const c = t.cells.get(ck) || { text: '', ys: new Set(), clip: null, page: p, nested };
      c.text += r.text || '';
      if (r.text) c.ys.add(`${p}:${Math.round(r.y)}`);
      // 잘린 글은 본문 표 칸만 본다(칸 안 표의 상자는 경로 API 가 쪽을 주지 않는다 — 미검증 범위)
      if (r.text && !nested && c.clip == null) {
        if (!boxes.has(`${tk}@${p}`)) { try { boxes.set(`${tk}@${p}`, JSON.parse(d.getTableCellBboxes(r.secIdx, r.parentParaIdx, r.controlIdx, p))); } catch { boxes.set(`${tk}@${p}`, []); } }
        const box = boxes.get(`${tk}@${p}`).find((b) => b.cellIdx === r.cellIdx && b.pageIndex === p);
        if (box && r.y + r.h - (box.y + box.h) > 1) c.clip = p;   // 칸 상자 아래로 1px 넘게 나간 글 = 잘린 글
      }
      t.cells.set(ck, c);
    }
  }
  const list = [...tables.values()].map((t) => {
    const cells = new Map([...t.cells].map(([k, c]) => [k, { text: c.text, lines: c.ys.size, clip: c.clip, page: c.page, nested: c.nested }]));
    const strong = `${t.shape}|${[...cells].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, c]) => `${k}=${c.text}`).join('\u0001')}`;
    return { sec: t.sec, order: t.order, shape: t.shape, strong, cells };
  }).sort((a, b) => a.sec - b.sec || a.order - b.order);
  return { pages, pageTexts, tables: list };
}

/**
 * 편집 전후 표 짝짓기(구역마다): 글·구조가 모두 같은 표(strong)를 diffArrays 로 먼저 맞추고, 그 사이에 남은 지운·넣은 표 묶음은
 * 개수가 같고 칸 구조(shape)가 차례로 모두 같을 때만 1:1 로 짝짓는다(글이 바뀐 표). 짝을 못 지은 표는 견주지 않는다(경고하지 않는 쪽)
 */
function pairTables(B, A) {
  const pairs = [];
  const secs = new Set([...B.map((t) => t.sec), ...A.map((t) => t.sec)]);
  for (const s of secs) {
    const b = B.filter((t) => t.sec === s); const a = A.filter((t) => t.sec === s);
    let bi = 0; let ai = 0; let rem = []; let add = [];
    const flush = () => {
      if (rem.length && rem.length === add.length && rem.every((t, i) => t.shape === add[i].shape)) rem.forEach((t, i) => pairs.push([t, add[i]]));
      else if (rem.length && add.length) {
        // 개수가 다르면(같은 자리에서 표를 지우고 다른 표의 글을 바꿈 등) 칸 구조가 그 묶음 안에서 양쪽에 하나뿐인 표만 짝짓는다(같은 구조가 여럿이면 어느 것인지 모른다)
        const once = (list, shape) => list.filter((t) => t.shape === shape).length === 1;
        for (const t of rem) if (once(rem, t.shape) && once(add, t.shape)) pairs.push([t, add.find((x) => x.shape === t.shape)]);
      }
      rem = []; add = [];
    };
    for (const part of diffArrays(b.map((t) => t.strong), a.map((t) => t.strong))) {
      const n = part.count ?? part.value.length;
      if (part.removed) { for (let k = 0; k < n; k++) rem.push(b[bi++]); continue; }
      if (part.added) { for (let k = 0; k < n; k++) add.push(a[ai++]); continue; }
      flush();
      for (let k = 0; k < n; k++) pairs.push([b[bi++], a[ai++]]);
    }
    flush();
  }
  return pairs;
}

const open = (file) => new mod.HwpDocument(new Uint8Array(fs.readFileSync(file)));
const cache = new Map();   // 문서 id → { version, sum } (이 작업자가 마지막으로 본 기록)

/**
 * 쪽 수 어림(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-7, server/page-estimate.js): 쪽 수, 구역별 쪽 수, 마지막 쪽이 찬 비율.
 * 찬 비율 = 쪽 본문 영역(머리말 아래 ~ 꼬리말 위) 높이 가운데 본문 글 줄·개체(글 뒤·앞 개체 제외)의 가장 아래까지 — 엔진 배치 결과의 어림이다
 */
// span(2026-12-10 4차): 객체를 주면 top·bottom·low(px)를 채운다 — 남은 높이(HU)로 '거의 찼다'를 가린다(server/tighten-plan.js nearlyFull)
function pageFill(d, p, info, stopAt = null, span = null) {
  const top = info.headerArea ? info.headerArea.y + info.headerArea.height : (info.marginTop || 0) + (info.marginHeader || 0);
  const bottom = info.footerArea ? info.footerArea.y : info.height - (info.marginBottom || 0) - (info.marginFooter || 0);
  let low = top;
  let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
  // paraIdx 0xFFFFFFFF = 머리말·꼬리말·쪽 번호(본문 문단이 아님)
  for (const r of runs) if (r.paraIdx != null && r.paraIdx < 0x7fffffff && r.y >= top - 1 && r.y < bottom) low = Math.max(low, Math.min(bottom, r.y + r.h));
  const ratio = () => { if (span) Object.assign(span, { top, bottom, low }); return bottom > top ? Math.round(((low - top) / (bottom - top)) * 100) / 100 : null; };
  // stopAt: 글 줄만으로 이 비율을 넘었으면 개체 배치는 읽지 않는다(개체는 찬 비율을 늘리기만 한다 — 이때 값은 아래 한계)
  if (stopAt != null && ratio() != null && ratio() >= stopAt) return ratio();
  let controls = []; try { controls = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { controls = []; }
  for (const c of controls) if (!['behindText', 'inFrontOfText'].includes(c.wrap) && c.y >= top - 1 && c.y < bottom) low = Math.max(low, Math.min(bottom, c.y + c.h));
  return ratio();
}
// 거의 빈 쪽 후보(2026-11-17 작업 Q — artifacts/mcp-round3-20261117/codex/REPORT-G3.md 문제 2: Z01 은 9쪽에서 멈췄는데 5쪽에 2장 끝 144자만 있었다).
// 쪽마다 배치를 읽으면 작업자 시간이 두 배쯤 든다(9쪽 보고서: 조판 55ms + 모든 쪽 찬 비율 77ms — 쪽 글 읽기는 1ms 미만). 그래서 쪽 글(getPageText)이
// SPARSE_TEXT 자(빈칸 뺀 글자) 이하인 쪽만 찬 비율을 잰다 — 본문 15%(page-estimate.js SPARSE_FILL)는 A4·10pt 로 대여섯 줄(300자 안팎)이라 그보다 글이 많은 쪽은 거의 빈 쪽이 아니다
// (글이 적고 큰 그림·표가 찬 쪽은 후보로 들어와 찬 비율로 걸러진다). 글자가 아주 작거나 다단이면 놓칠 수 있다 — 알림은 덤이다
const SPARSE_TEXT = 400;
function pageStats(d, sparseBelow = null) {
  const pages = d.pageCount(); const sections = [];
  const infos = [];
  for (let p = 0; p < pages; p++) {
    let info = null; try { info = JSON.parse(d.getPageInfo(p)); } catch { info = null; }
    infos.push(info);
    const s = Number(info?.sectionIndex ?? 0); sections[s] = (sections[s] || 0) + 1;
  }
  const last = pages ? infos[pages - 1] : null;
  const span = {};
  const lastFill = last ? pageFill(d, pages - 1, last, null, span) : null;
  // [hwpx-cowork] 2026-12-10 4차: 마지막 쪽 본문 끝에 남은 높이(HU 정수 — server/page-estimate.js 의 '거의 찼다' 알림이 이것으로 가린다)
  const lastRoomHu = last && span.bottom > span.top ? Math.round((span.bottom - span.low) * 7200 / 96) : null;
  // fills: 마지막 쪽이 아닌 쪽 가운데 글이 적은 쪽의 [쪽(0부터), 찬 비율] — 문서 글은 싣지 않는다. sparseBelow 를 받았을 때만(page-estimate.js SPARSE_FILL)
  // — 그 문턱을 글 줄만으로 넘은 쪽의 값은 아래 한계다(거의 빈 쪽인지 가리는 데는 넉넉하다)
  const fills = [];
  for (let p = 0; sparseBelow != null && p < pages - 1; p++) {
    if (!infos[p]) continue;
    let n = 0; try { n = d.getPageText(p).replace(/\s+/g, '').length; } catch { continue; }
    if (n <= SPARSE_TEXT) { const f = pageFill(d, p, infos[p], sparseBelow); if (f != null) fills.push([p, f]); }
  }
  // [hwpx-cowork] 2026-12-10 마지막 쪽 본문 높이(mm — server/page-estimate.js 가 쓴 높이 = lastFill × 이것으로 '이만큼 줄이면 한 쪽이 준다'를 알린다)
  const lastBodyMm = last ? Math.round(((last.footerArea ? last.footerArea.y : last.height - (last.marginBottom || 0) - (last.marginFooter || 0)) - (last.headerArea ? last.headerArea.y + last.headerArea.height : (last.marginTop || 0) + (last.marginHeader || 0))) * 25.4 / 96 * 10) / 10 : null;
  return { pages, sections: sections.map((n) => n || 0), lastFill, lastRoomHu, fills, lastBodyMm };
}

// [hwpx-cowork] 2026-12-10 서식이 정한 새 쪽(측정 12회 — 표지·인준지·제목 쪽이 '거의 빈 쪽'으로 잡혔다, 찬 비율 2~10%):
// 그 쪽이 서식이 정한 자리에서 시작하고(문서 첫 쪽·새 구역·쪽 나누기 pageBreak="1"·문단 '앞에서 쪽 나눔') 다음 쪽도 그렇게 시작하면 그 쪽은 서식대로 짧은 쪽이다.
// 앞 쪽에서 넘친 몇 줄(그 쪽 첫 문단이 앞 쪽에도 걸침 — 다음 쪽이 새 장이어도)과 다음 쪽으로 밀린 큰 표·그림(다음 쪽 첫 문단에 쪽 나눔 없음)은 그대로 센다
// [hwpx-cowork] 2026-12-19 문서마다 머리말·꼬리말 안 개체 판정(server/mcp2/page-facts.js foreignControl — estimatePages 가 넣는다): 엔진이 머리말 그림을 본문 s0/p0 번호로 내
// 쪽마다 첫 문단이 's0/p0 이어짐'이 되어 서식이 정한 새 쪽·장 끝 줄만 남은 쪽 판정이 어긋났다(2차 작성 평가 18번)
const foreignByDoc = new WeakMap();
function pageParas(d, p) {
  const out = new Map();   // '구역/문단' → [구역, 문단, 그 쪽 첫 글 줄의 charStart]
  let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
  let controls = []; try { controls = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { controls = []; }
  const fg = foreignByDoc.get(d); if (fg) controls = controls.filter((c) => !fg(c, p));
  // 칸 안 표는 엔진이 칸 문단 번호로 낸다 — 본문 문단의 개체만(engine/page-controls.js)
  for (const x of [...runs, ...bodyControls(controls)]) {
    if (!topLevel(x)) continue;
    const k = `${x.secIdx ?? 0}/${x.paraIdx}`; const cs = x.charStart ?? 0;
    const was = out.get(k); if (!was) out.set(k, [x.secIdx ?? 0, x.paraIdx, cs]); else was[2] = Math.min(was[2], cs);
  }
  return out;
}
// [hwpx-cowork] 2026-12-11 서식이 정한 새 쪽 판정을 따로(새로 생긴 거의 빈 쪽의 덩이 찾기 — sparsePlans 도 쓴다): { info, parasOf, startsByFormat }
function formatStarts(d, bytesOf) {
  const infos = new Map(); const info = (p) => { if (!infos.has(p)) { try { infos.set(p, JSON.parse(d.getPageInfo(p))); } catch { infos.set(p, null); } } return infos.get(p); };
  const paras = new Map(); const parasOf = (p) => { if (!paras.has(p)) paras.set(p, pageParas(d, p)); return paras.get(p); };
  let hx = null; const sectionXml = async () => {
    if (hx) return hx;
    const e = await structureEngine(); const doc = new e.HwpxDoc(e.containerFromBytesSync(new Uint8Array(bytesOf())));
    hx = doc.sections.map((s) => ({ xml: s.xml, body: s.bodyParas.map((b) => b.start) }));
    return hx;
  };
  const breaksBefore = async (sec, para) => {
    try { if (JSON.parse(d.getParaPropertiesAt(sec, para)).pageBreakBefore) return true; } catch { /* 속성을 못 읽으면 XML 만 본다 */ }
    const s = (await sectionXml())[sec]; const at = s?.body[para];
    return at != null && /\spageBreak="1"/.test(s.xml.slice(at, s.xml.indexOf('>', at)));
  };
  // 서식이 정한 자리에서 시작하는 쪽
  const startsByFormat = async (p) => {
    if (p === 0) return true;
    const now = info(p); const prev = info(p - 1);
    if (now && prev && Number(now.sectionIndex ?? 0) !== Number(prev.sectionIndex ?? 0)) return true;
    const list = [...parasOf(p).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!list.length) return false;
    const [sec, para, cs] = list[0];
    if (cs > 0 || parasOf(p - 1).has(`${sec}/${para}`)) return false;   // 앞 쪽에서 이어진 문단
    return breaksBefore(sec, para);
  };
  return { info, parasOf, startsByFormat };
}
async function dropIntendedSparse(d, stats, sparseBelow, bytesOf, fmt = formatStarts(d, bytesOf)) {
  const cand = stats.fills.filter(([, f]) => f < sparseBelow).map(([p]) => p);
  if (!cand.length) return;
  const { parasOf, startsByFormat } = fmt;
  const intended = new Set();
  for (const p of cand) if (p + 1 < stats.pages && await startsByFormat(p) && await startsByFormat(p + 1)) intended.add(p);
  if (intended.size) { stats.fills = stats.fills.filter(([p]) => !intended.has(p)); stats.intendedShort = [...intended]; }
  // [hwpx-cowork] 2026-12-10 장 끝 줄만 남은 쪽(측정 S1 — 양식 본문 스타일을 입히자 장마다 마지막 한 줄이 새 장 앞 쪽에 홀로 남았고(찬 비율 2%, 한/글 대조 쪽 수도 같음),
  // '넘침'으로 알리자 AI 가 본문 31문단에 스타일과 다른 문단 간격을 덧줘 서식 일치 항목이 생겼다 — 사용자 결정: 서식대로의 결과로 알린다):
  // 그 쪽의 본문 문단이 모두 앞 쪽에서 이어진 것(앞 쪽에서 시작한 문단·나뉜 표의 끝)이고 다음 쪽이 서식이 정한 자리에서 시작하면 tailShort([쪽, 찬 비율]) —
  // 거의 빈 쪽(넘침)에서 빼고 쪽 수 어림이 사실로 알린다(server/page-estimate.js TAIL_NOTE). 통째로 밀린 문단·표·그림이 있는 쪽은 그대로 센다
  const tails = [];
  for (const [p, f] of stats.fills) {
    if (f >= sparseBelow || p < 1 || p + 1 >= stats.pages) continue;
    const here = [...parasOf(p).keys()]; const prev = parasOf(p - 1);
    if (here.length && here.every((k) => prev.has(k)) && await startsByFormat(p + 1)) tails.push([p, f]);
  }
  if (tails.length) { const set = new Set(tails.map(([p]) => p)); stats.fills = stats.fills.filter(([p]) => !set.has(p)); stats.tailShort = tails; }
}

// [hwpx-cowork] 2026-12-11 거의 빈 쪽의 자리(30쪽 공고문 실험 r05 — dry_run 이 43쪽·'5쪽이 거의 비었다' 6개를 알리자 Codex 가 어느 문단인지 몰라
// 쪽 그림을 열두 장 넘겨 보았다): 남은 거의 빈 쪽마다 그 쪽에 놓인 본문 문단의 첫·끝 주소와 첫 문단이 앞 쪽에서 이어졌는지 — [쪽(0부터), 첫 주소, 끝 주소, 이어짐]
// 주소는 구역·본문 문단 차례(server/agency-pages.js 와 같은 셈). 10쪽까지
function sparseWhere(d, stats, sparseBelow) {
  const out = [];
  for (const [p, f] of stats.fills) {
    if (f >= sparseBelow || out.length >= 10) continue;
    const list = [...pageParas(d, p).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!list.length) continue;
    const [s0, p0, cs] = list[0]; const [s1, p1] = list[list.length - 1];
    out.push([p, `s${s0}/p${p0}`, `s${s1}/p${p1}`, cs > 0 || (p > 0 && pageParas(d, p - 1).has(`${s0}/${p0}`))]);
  }
  if (out.length) stats.sparseAt = out;
}

// [hwpx-cowork] 2026-12-11 쪽 글 지문(빈칸 뺀 글의 길이·FNV — 문서 글은 싣지 않는다): 거의 빈 쪽이 이번 dry_run 으로 새로 생겼는지 가른다(쪽 번호는 밀리므로 글로)
const pageSig = (d, p) => {
  let t = ''; try { t = d.getPageText(p).replace(/\s+/g, ''); } catch { t = ''; }
  let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${t.length}:${h.toString(36)}`;
};

/**
 * [hwpx-cowork] 2026-12-11 새로 생긴 거의 빈 쪽을 앞 쪽으로 당기는 안(사용자 지시 — dry_run 영수증에 위험량이 가장 작은 고치기, server/page-estimate.js 가 patch 로 바꾼다).
 * 같은 일 안에서(조판 한 번 뒤 — 큐를 다시 타거나 문서를 다시 읽지 않는다) 지금 문서에 없던 거의 빈 쪽(쪽 글 지문 known 에 없는 것) 앞 max 개만, 그 쪽이 덩이의 끝일 때
 * (다음 쪽이 서식이 정한 새 쪽 — 아니면 밀린 표·그림이 흐름을 잇는다). 덩이 = 앞으로 가장 가까운 서식이 정한 새 쪽 ~ 그 쪽. 덩이 문단만 남긴 작은 사본(그 구역의 첫 문단
 * (secPr·머리말)은 두고 다른 구역은 첫 문단만)을 tightenAnalysis 로 재고 조판으로 확인한다 — 30쪽 문서 전체를 단계마다 조판하면 수 초라 덩이만. 사본의 덩이 쪽 수·그 쪽 채움이
 * 원래와 다르면(구역 중간의 단 나눔 등) 안을 내지 않는다. 주소는 원래 문서(모두 반영한 사본)의 것으로 돌려준다.
 * → { plans: [{ page(0부터), from, need_px, margin_px, goal, chosen:{…, picks:[{ref, …, char?}]}, ms } | { page, skip }], texts?, ms }
 */
// [hwpx-cowork] 2026-12-11 본문 문단 글(구역마다 — server/tighten-fix.js 가 이번 호출의 op 문단과 잇는다, 영수증에는 싣지 않는다)
const bodyTexts = (doc) => doc.sections.map((S, i) => S.bodyParas.map((_, k) => { try { return doc.text(`s${i}/p${k}`, 'final'); } catch { return ''; } }));
// 고른 안의 장평·자간 값(이번 호출의 새 문단은 주소가 없어 format 값으로 고친다 — 스타일 값에서 단계만큼, engine/formatting.js condensedValues 의 한글 슬롯)
function withChars(e, doc, picks) {
  let cat = null;
  return picks.map((x) => {
    if (x.table || !(x.t < 100)) return x;
    try {
      cat ??= new Map(e.formattingCatalogReadOnly(doc).styles.map((y) => [String(y.id), y]));
      const f = doc.inspectFormatting(x.ref); const id = f.runs?.[0]?.charPrId; const st = cat.get(String(f.styleId));
      const cur = id != null ? doc.header.block('charPr', String(id)) : null; const sty = st?.charPrId != null ? doc.header.block('charPr', String(st.charPrId)) : null;
      const v = cur ? e.condensedValues(cur, sty || cur, x.t) : null;
      return v ? { ...x, char: { ratioPct: v.ratio.hangul, spacingPct: v.spacing.hangul } } : x;
    } catch { return x; }
  });
}
// [hwpx-cowork] 2026-12-19 쪽 끝에 홀로 남은 제목 → stats.heads = [{ page(0부터), ref(본문 주소), next(다음 쪽 첫 문단 주소), text, style }] (10개까지) ·
// 있으면 stats.texts(본문 글 — 주소를 이번 호출의 op 로 잇는 데 쓴다, server/tighten-fix.js mapAfterRefs — 영수증에는 싣지 않는다).
// 판정은 쪽 사실표와 한 곳(server/mcp2/page-facts.js). 쪽이 HEADS_MAX_PAGES 를 넘으면 재지 않는다(쪽마다 배치를 읽는다)
const HEADS_MAX_PAGES = 400;
/** 엔진 문단 번호 → 본문 주소(처음 쓸 때 문서를 한 번 읽는다 — orphanHeadsOf·lastAloneOf 가 함께) → async () => { ref(sec, para), doc } */
function lazyRefs(bytesOf) {
  let got = null;
  return () => (got ??= (async () => {
    const e = await structureEngine();
    const doc = new e.HwpxDoc(e.containerFromBytesSync(new Uint8Array(bytesOf())));
    const R = pf.physRefs(doc);
    return { doc, R, ref: (sec, para) => R.ref(sec, para) || `s${sec}/p${para}` };
  })());
}
async function orphanHeadsOf(d, stats, bytesOf, refs = lazyRefs(bytesOf)) {
  if (stats.pages < 2 || stats.pages > HEADS_MAX_PAGES) return;
  // 쪽 배치(getPageTextLayout)는 쪽마다 10ms 남짓이라 모든 쪽을 읽지 않는다(39쪽 실측 350ms): 문단의 첫 쪽(getPageOfPosition — 거의 0)으로
  // '그 쪽에서 시작하고 다음 문단이 다음 쪽에서 시작하는 짧은 글 문단'만 후보로 고르고, 그 쪽과 다음 쪽만 읽는다. 판정은 쪽 사실표와 같은 orphanHeads
  const { doc, R, ref: refOf } = await refs();
  const firsts = pf.paraFirsts(d); const foreign = pf.foreignControl(firsts);   // 머리말·꼬리말 안 그림은 본문 문단으로 세지 않는다(쪽 사실표와 같게)
  const short = (sec, para) => { const e = R.entry(sec, para); if (e?.body == null) return false; let t = ''; try { t = doc.text(`s${sec}/p${e.body}`, 'final'); } catch { return false; } const n = [...t.replace(/\s+/g, '')].length; return n >= 1 && n <= 40; };
  const cands = new Set(); const need = new Set();
  firsts.forEach((f, s) => f.forEach((p, i) => {
    const nextP = i + 1 < f.length ? f[i + 1] : firsts[s + 1]?.[0];
    if (nextP !== p + 1 || p + 1 >= stats.pages || !short(s, i)) return;
    cands.add(`${s}/${i}`); need.add(p); need.add(p + 1);
  }));
  if (!cands.size) return;
  const stub = { paras: [], content: new Set(), body: [] };
  const perPage = Array.from({ length: stats.pages }, (_, p) => (need.has(p) ? pf.pageSlice(d, p, foreign) : stub));
  const props = new Map(); const propsOf = (sec, para) => { const k = `${sec}/${para}`; if (!props.has(k)) { try { props.set(k, JSON.parse(d.getParaPropertiesAt(sec, para))); } catch { props.set(k, null); } } return props.get(k); };
  const styleOf = (sec, para) => { try { return JSON.parse(d.getStyleAt(sec, para))?.name || ''; } catch { return ''; } };
  // 후보만(빈 쪽 자리는 앞 쪽 검사가 비어 지나가므로 '그 쪽에서 시작한' 후보 문단으로 거른다)
  const hits = pf.orphanHeads(perPage, propsOf).filter((h) => cands.has(`${h.sec}/${h.para}`)).map((h) => ({ ...h, style: styleOf(h.sec, h.para) })).filter((h) => pf.headLooks(h, h.style)).slice(0, 10);
  if (!hits.length) return;
  const xmlBreak = (ref) => { const m = /^s(\d+)\/p(\d+)$/.exec(ref); const S = m && doc.sections[Number(m[1])]; const rec = S?.bodyParas[Number(m[2])]; return !!rec && /\spageBreak="1"/.test(S.xml.slice(rec.start, S.xml.indexOf('>', rec.start))); };
  // [hwpx-cowork] 2026-12-20 다음 쪽 첫 문단이 '앞에서 쪽 나눔'(서식이 정한 새 쪽)이면 홀로 남은 제목이 아니다 — 엔진 속성은 orphanHeads 가 이미 보고, 여기서는 XML 의
  //  pageBreak="1" 로 한 번 더(속성을 못 읽은 문단 — dropIntendedSparse 의 breaksBefore 와 같은 셈). 예전 nextBreak(쪽 나눔을 제목 앞으로 옮기는 fix)는 이제 나오지 않는다
  const heads = hits.map((h) => {
    const nx = perPage[h.page + 1]; const n = nx.paras.find((x) => nx.content.has(`${x[0]}/${x[1]}`));
    // [hwpx-cowork] 2026-12-20 다음 쪽 앞머리의 빈 문단이 쪽 나눔이어도 서식이 정한 새 쪽(h.lead — 다음 쪽에서 다음 글까지의 문단, page-facts orphanHeads)
    const physBreak = (q) => { const x = R.entry(h.sec, q); const S = doc.sections[h.sec]; return !!x?.rec && !(x.k > 0) && !!S && /\spageBreak="1"/.test(S.xml.slice(x.rec.start, S.xml.indexOf('>', x.rec.start))); };
    const byFormat = (n && xmlBreak(refOf(n[0], n[1]))) || (h.lead || []).some(physBreak);
    return { page: h.page, ref: refOf(h.sec, h.para), ...(n ? { next: refOf(n[0], n[1]) } : {}), ...(byFormat ? { byFormat: true } : {}), text: h.text, ...(h.style ? { style: h.style } : {}) };
  }).filter((h) => !h.byFormat);
  if (!heads.length) return;
  stats.heads = heads;
  stats.texts = bodyTexts(doc);
}
/**
 * [hwpx-cowork] 2026-12-19 마지막 쪽이 앞 쪽에서 통째로 밀린 표·개체 하나만 담았는가 → stats.lastAlone = { page(0부터), ref, kind('table'|'image'|…), fill }.
 * 조건: 쪽이 둘 이상 · 마지막 쪽의 글·개체 문단이 하나 · 그 문단이 개체를 품고 그 쪽에서 시작(앞 쪽에서 이어지지 않음) · 마지막 쪽이 서식이 정한 새 쪽이 아님(쪽 나누기·새 구역이면 의도).
 * 글이 이어지다 끝난 덜 찬 마지막 쪽·글 문단만 남은 쪽은 알리지 않는다
 */
async function lastAloneOf(d, stats, bytesOf, refs) {
  const N = stats.pages; if (N < 2) return;
  const foreign = pf.foreignControl(pf.paraFirsts(d));
  const last = pf.pageSlice(d, N - 1, foreign);
  const items = last.paras.filter((x) => last.content.has(`${x[0]}/${x[1]}`));
  if (items.length !== 1) return;
  const [sec, para, cs] = items[0];
  if (cs > 0) return;
  const prev = pf.pageSlice(d, N - 2, foreign);
  if (prev.paras.some((x) => x[0] === sec && x[1] === para)) return;
  let ctls = []; try { ctls = bodyControls((JSON.parse(d.getPageControlLayout(N - 1)).controls || []).filter((c) => !foreign(c, N - 1))); } catch { ctls = []; }
  const own = ctls.find((c) => topLevel(c) && (c.secIdx ?? 0) === sec && c.paraIdx === para);
  if (!own) return;
  if (await formatStarts(d, bytesOf).startsByFormat(N - 1)) return;
  const { ref } = await refs();
  stats.lastAlone = { page: N - 1, ref: ref(sec, para), kind: own.type || 'object', fill: stats.lastFill };
}
/**
 * [hwpx-cowork] 2026-12-21 배경 그림 칸의 세로 여유(재시험 18 — 적용범위 상자: 칸 묶음(hp:cellzone)의 배경 그림(borderFill imgBrush)으로 그린 꼬리표·둥근 틀 안에
 * 예시는 10줄(가운데 맞춤 여유 1073 HU)이었는데 결과는 11줄이라 여유가 53 HU 로 줄어 글이 꼬리표 밑·틀선에 붙었다. 엔진과 한/글은 줄 자리까지 같았다 — E-box 실측).
 * 그림은 칸 크기에 맞춰 늘거나 제자리에 그려지고 글은 칸 높이만큼 늘어 그림과 겹친다. 사실만 잰다: 배경 그림 칸 묶음 안(또는 칸 자기 배경 그림)의 글 칸마다
 * 세로 여유 = 칸 높이 − (첫 줄 위끝 ~ 끝 줄 아래끝)(HU, 쪽 그림 나무). 예시와 견주는 판정은 부르는 쪽(server/page-estimate.js — 같은 꼴 열쇠의 예시 여유)이 한다.
 * → stats.imgSlacks = [{ page(0부터), ref(표 열쇠), row, col, key(그림 지문·칸 자리·칸 폭·표 크기), slack(HU), lines }] (IMG_MAX 개까지, 쪽은 IMG_PAGES 쪽까지)
 */
const IMG_MAX = 200; const IMG_PAGES = 40; const PX_HU = 75;
async function imgSlacksOf(d, stats, refs) {
  if (stats.pages > HEADS_MAX_PAGES || process.env.HWPX_COWORK_IMG_BOX === '0') return;   // 끄기: 환경 HWPX_COWORK_IMG_BOX=0
  const { doc, R } = await refs();
  const hx = doc.header?.xml || '';
  if (!/<hc:imgBrush\b/.test(hx)) return;   // 배경 그림이 없는 문서(대부분)는 여기서 끝
  const files = doc.container?.files;
  const imgOf = new Map();   // borderFill id → 그림 지문(채우기 방식 + 그림 바이트 sha1 앞 10자)
  for (const m of hx.matchAll(/<hh:borderFill\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/hh:borderFill>/g)) {
    const b = /<hc:imgBrush\b[^>]*mode="([^"]*)"[\s\S]*?binaryItemIDRef="([^"]*)"/.exec(m[2]); if (!b) continue;
    let data = null; if (files instanceof Map) { const k = [...files.keys()].find((x) => x.startsWith(`BinData/${b[2]}.`)); data = k ? files.get(k) : null; }
    imgOf.set(m[1], `${b[1]}:${data ? crypto.createHash('sha1').update(Buffer.from(data)).digest('hex').slice(0, 10) : b[2]}`);
  }
  // 구역|물리 문단|겉 표 차례 → 배경 그림 칸 묶음들(칸 자기 배경 그림은 그 칸 하나짜리 묶음). 칸 안 표는 세지 않는다(쪽 그림 나무의 Table pi 가 본문 문단 번호)
  const zonesAt = new Map(); const firstPage = new Map();
  doc.sections.forEach((sec, si) => sec.bodyParas.forEach((p, bi) => {
    const xml = sec.xml.slice(p.start, p.end);
    if (!/<hp:tbl\b/.test(xml) || !/borderFillIDRef/.test(xml)) return;
    const phys = R.firstPhys(si, bi); if (phys < 0) return;
    let depth = 0; let ci = 0; const stack = []; let m;
    const re = /<hp:tbl\b|<\/hp:tbl>|<hp:cellzone\b[^>]*>|<hp:tc\b[^>]*>[\s\S]*?<hp:cellAddr\b[^>]*>/g;
    while ((m = re.exec(xml))) {
      if (m[0] === '<hp:tbl') { stack.push(depth === 0 ? ci++ : null); depth++; continue; }
      if (m[0] === '</hp:tbl>') { depth--; stack.pop(); continue; }
      if (depth !== 1 || stack.at(-1) == null) continue;
      const bf = /borderFillIDRef="(\d+)"/.exec(m[0])?.[1]; if (!imgOf.has(bf)) continue;
      let z;
      if (m[0].startsWith('<hp:tc')) { const ca = /<hp:cellAddr\b[^>]*>/.exec(m[0])[0]; const r = Number(/rowAddr="(\d+)"/.exec(ca)?.[1]); const c = Number(/colAddr="(\d+)"/.exec(ca)?.[1]); z = { img: `tc-${imgOf.get(bf)}`, r0: r, c0: c, r1: r, c1: c }; }
      else { const a = (k) => Number(new RegExp(`${k}="(\\d+)"`).exec(m[0])?.[1]); z = { img: imgOf.get(bf), r0: a('startRowAddr'), c0: a('startColAddr'), r1: a('endRowAddr'), c1: a('endColAddr') }; }
      const key = `${si}|${phys}|${stack.at(-1)}`;
      if (!zonesAt.has(key)) { zonesAt.set(key, []); firstPage.set(key, { si, phys, bi, ci: stack.at(-1) }); }
      zonesAt.get(key).push(z);
    }
  }));
  if (!zonesAt.size) return;
  const firsts = pf.paraFirsts(d);
  const pages = new Set();
  for (const x of firstPage.values()) { const pg = firsts[x.si]?.[x.phys]; if (Number.isInteger(pg)) { pages.add(pg); if (pg + 1 < stats.pages) pages.add(pg + 1); } if (pages.size >= IMG_PAGES) break; }
  const out = [];
  for (const pg of [...pages].sort((a, b) => a - b)) {
    if (out.length >= IMG_MAX) break;
    let si = 0; try { si = JSON.parse(d.getPageInfo(pg)).sectionIndex ?? 0; } catch { si = 0; }
    let tree = null; try { tree = JSON.parse(d.getPageRenderTree(pg)); } catch { tree = null; }
    if (!tree) continue;
    const walk = (node, table) => {
      const t = node.type || node.kind;
      if (t === 'Table') table = node;
      if (t === 'Cell' && table?.pi != null && out.length < IMG_MAX) {
        const tk = `${si}|${table.pi}|${table.ci ?? 0}`;
        const z = (zonesAt.get(tk) || []).find((x) => node.row >= x.r0 && node.row <= x.r1 && node.col >= x.c0 && node.col <= x.c1);
        if (z) {
          const lines = [];
          const lw = (q) => { const k = q.type || q.kind; if (k === 'TextLine') { lines.push(q.bbox); return; } if (k === 'Table') return; for (const c of q.children || []) lw(c); };
          lw(node);
          const cb = node.bbox;
          if (cb && lines.some((b) => b.h >= 3)) {
            const top = Math.min(...lines.map((b) => b.y)); const bot = Math.max(...lines.map((b) => b.y + b.h));
            const at = firstPage.get(tk);
            out.push({ page: pg, ref: `s${at.si}/p${at.bi}#t${at.ci}`, row: node.row, col: node.col, key: `${z.img}|r${node.row}c${node.col}|w${Math.round(cb.w)}|t${table.rows}x${table.cols}`, slack: Math.round(((top - cb.y) + (cb.y + cb.h - bot)) * PX_HU), lines: lines.length, textHu: Math.round((bot - top) * PX_HU) });
          }
        }
      }
      for (const c of node.children || []) walk(c, table);
    };
    walk(tree.root || tree, null);
  }
  if (out.length) stats.imgSlacks = out;
}
/**
 * [hwpx-cowork] 2026-12-20 좁은 칸에서 줄이 바뀐 글(재시험 18·19 — 표지 기관명 '서울특별 / 시', 요건 표 좁은 첫 열의 '입 / 지'·'권 / 리 / 관 / 계',
 * 신청서 서명란 '㈜세이프엣 / 지': 작성 AI 가 칸 폭을 모르고 긴 글을 넣었는데 어느 점검에도 잡히지 않았다) → stats.cellWraps = [{ page(0부터 — 그 표가 시작하는 쪽), ref(표 열쇠),
 * row, col, text, n(빈칸 뺀 글자), lines, most(한 줄 가장 많은 글자), least, widthMm(칸 안쪽 폭), sizePt, kind('stack' 한두 자씩 쌓임 | 'split' 짧은 글이 갈림) }] (WRAP_MAX 개까지 — 서식 점검은 표마다 항목 하나로 묶는다).
 * 엔진은 칸 높이를 내용만큼 늘린다(글이 테두리 밖으로 나가지 않는다 — artifacts/conduct-20261219/H2-overflow/tools/grow.mjs 실측) — 그래서 '넘침'의 사실은 줄 나눔이다:
 *  · stack: 세 줄 이상이고 줄마다 WRAP_FEW 자 이하(좁은 열에 긴 글)
 *  · split: 빈칸 뺀 글이 WRAP_SHORT 자 이하이고, 한 자만 든 줄이 이웃 줄과 낱말 가운데에서 갈렸다(앞 줄 끝·뒤 줄 머리가 모두 글자·숫자 — '서울특별 / 시').
 *    빈칸에서 바뀐 줄('사업 / 관리')과 두 자 넘게 갈린 줄('수요 / 기업'·'설계 / 비에 포함' — 한/글 글자 단위 줄 나눔의 보통 꼴)은 세지 않는다
 * 줄 나눔 부호(\n) 뒤에서 시작한 줄은 덩이를 끊어 덩이마다 본다. 사람이 쓴 예시(재시험 18 예시 195쪽 19곳·19 예시 63쪽 4곳)보다 AI 결과(35쪽 20곳 넘게·68쪽 20곳 넘게)에 많다.
 * 모든 쪽 배치를 읽지 않는다(쪽마다 5ms 남짓): 문서 XML 로 줄이 바뀔 만한 칸 문단(글 폭 어림 — 쌓일 만큼 좁은 칸이거나 짧은 글의 끝 줄이 두 자 남짓)만 고르고,
 * 본문 표의 칸은 엔진의 칸 문단 줄 정보(getLineInfoByPath — 1ms 안)로 줄을 읽는다. 칸 안 표의 칸과 줄 정보가 글과 어긋난 칸은 그 표가 있는 쪽의 배치(getPageTextLayout)로 읽는다
 * (칸 안 표의 칸은 줄 정보 API 가 쪽 배치와 다른 줄을 냈다 — 재시험 19 '㈜세이프엣지': 줄 정보 1줄, 쪽 배치 2줄 — 넘길 것). 칸 경로는 XML 차례로 짓고 엔진의 행·열(getCellInfoByPath)로 맞춰 본다
 */
const WRAP_SHORT = 12; const WRAP_FEW = 2; const WRAP_MAX = 60; const WRAP_CANDS = 400; const WRAP_PAGES = 16; const WRAP_SPAN = 3;
const HU_MM = 7200 / 25.4;
const WRAP_WORD = /[\p{L}\p{N}]/u;
/** 덩이(줄 글 배열) 하나 → { kind, n, lines, most, least, shown } | null — 위 stack·split 셈 */
function wrapKind(seg) {
  const live = seg.filter((l) => /\S/.test(l));
  const counts = live.map((l) => [...l.replace(/\s+/g, '')].length);
  const n = counts.reduce((x, y) => x + y, 0); const L = counts.length;
  if (L < 2 || n < 2) return null;
  const most = Math.max(...counts); const least = Math.min(...counts);
  const midWord = (x, y) => { const a = [...x]; const b = [...y]; return a.length > 0 && b.length > 0 && WRAP_WORD.test(a.at(-1)) && WRAP_WORD.test(b[0]); };
  const broken = live.some((l, i) => counts[i] <= 1 && ((i > 0 && midWord(live[i - 1], l)) || (i + 1 < L && midWord(l, live[i + 1]))));
  const kind = L >= 3 && most <= WRAP_FEW ? 'stack' : n <= WRAP_SHORT && broken ? 'split' : null;
  return kind ? { kind, n, lines: L, most, least, shown: live.join('').trim() } : null;
}
async function cellWrapsOf(d, stats, refs) {
  if (stats.pages > HEADS_MAX_PAGES || process.env.HWPX_COWORK_CELL_WRAP === '0') return;   // 끄기: 환경 HWPX_COWORK_CELL_WRAP=0
  const { doc, R } = await refs();
  const e = await structureEngine();
  // 글자 크기·장평만 머리 글의 그 모양에서 읽는다(formattingCatalogReadOnly 는 큰 문서에서 200ms 남짓 — 쓰는 모양만)
  const charById = new Map();
  const charOf = (id) => {
    const k = String(id ?? '0'); if (charById.has(k)) return charById.get(k);
    let x = ''; try { x = doc.header.block('charPr', k) || ''; } catch { x = ''; }
    const v = { sizePt: (Number(/\sheight="(\d+)"/.exec(x)?.[1]) || 1000) / 100, ratioPct: Number(/<hh:ratio\b[^>]*\shangul="(\d+)"/.exec(x)?.[1]) || 100 };
    charById.set(k, v); return v;
  };
  const num = (s, k) => Number((new RegExp(`\\s${k}="(-?\\d+)"`).exec(s || '') || [])[1]) || 0;
  const out = []; const pending = new Map();   // 쪽 배치로 읽을 칸: '구역|물리 문단|칸 경로' → { meta, text }
  let firsts = null; const pageOf = (si, phys) => { firsts ??= pf.paraFirsts(d); return firsts[si]?.[phys] ?? 0; };
  let tried = 0;
  const push = (meta, seg) => { const k = wrapKind(seg); if (!k) return false; out.push({ ...meta, text: [...k.shown].length > 24 ? `${[...k.shown].slice(0, 23).join('')}…` : k.shown, n: k.n, lines: k.lines, most: k.most, least: k.least, kind: k.kind }); return true; };
  for (let si = 0; si < doc.sections.length && out.length < WRAP_MAX && tried < WRAP_CANDS; si++) {
    const sec = doc.sections[si];
    const bodyIdx = new Map(sec.bodyParas.map((r, i) => [r, i]));
    const { tables, cellOf } = e.scanTables(sec);
    // 표 → { phys(본문 물리 문단), levels:[{ table, cellIndex, cellParaIndex }…바깥 표부터] } (칸 안 표는 바깥 칸 경로를 앞에)
    const chainMemo = new Map();
    const chainOf = (t) => {
      if (chainMemo.has(t)) return chainMemo.get(t);
      let r = null;
      if (!t.owner.parent) { const bi = bodyIdx.get(t.owner); const phys = bi != null ? R.firstPhys(si, bi) : -1; r = phys >= 0 ? { phys, levels: [] } : null; }
      else {
        const cell = cellOf.get(t.owner); const up = cell ? chainOf(cell.table) : null;
        r = up ? { phys: up.phys, levels: [...up.levels, { table: cell.table, cellIndex: cell.table.cells.indexOf(cell), cellParaIndex: cell.paras.indexOf(t.owner) }] } : null;
      }
      chainMemo.set(t, r); return r;
    };
    const ctlMemo = new Map();   // 표 → 엔진 조판 부호 번호(맞춰 본 것)
    for (const t of tables) {
      if (t.hidden || out.length >= WRAP_MAX) continue;
      const tin = t.parts['hp:inMargin'] || '';
      for (const c of t.cells) {
        const own = c.attrs.get('hasMargin') === '1' ? (c.parts['hp:cellMargin'] || '') : tin;
        const inner = (Number(c.width) || 0) - num(own, 'left') - num(own, 'right');
        if (!(inner > 0)) continue;
        const innerPt = inner / 100;
        c.paras.forEach((p, pi) => {
          if (out.length >= WRAP_MAX || tried >= WRAP_CANDS || !e.Section.visibleParagraph(p, 'final')) return;
          const chars = e.Section.visibleChars(p, 'final');
          let n = 0; let est = 0; let big = 0; let size = 0;
          for (const ch of chars) {
            const pr = charOf(ch.run?.charPr); const sz = Number(pr?.sizePt) || 10;
            const w = sz * ((Number(pr?.ratioPct) || 100) / 100) * (ch.ch.codePointAt(0) >= 0x1100 ? 1 : 0.5);
            est += w; if (!/\s/.test(ch.ch)) { n++; big = Math.max(big, w); size = Math.max(size, sz); }
          }
          // 빈칸 네 개 넘게 이어 자리를 맞춘 글('          2027년 2월 10일')은 빈칸 폭 어림이 엔진과 달라 아래 나머지 셈을 믿을 수 없다 — 쌓임은 세지 않고, 갈림은 어림 없이 엔진 줄로 본다
          // [hwpx-cowork] 2026-12-20 S-fill — 예전엔 통째로 뺐다: 재시험 19 확약서 날짜 줄 '2027년  2월  10 / 일'(한/글도 같은 자리에서 갈림 — V-hangul/v4/r19-wrap.json)을 못 알렸다
          const padded = /[ \u3000]{4}/.test(chars.map((x) => x.ch).join(''));
          if (n < 2 || est <= innerPt * 0.9) return;
          // 쌓임 = 두 자 남짓만 드는 칸에 긴 글 · 갈림 = 짧은 글의 끝 줄(글 폭 어림을 칸 폭으로 나눈 나머지)이 두 자 남짓(어림의 틀림 ±10% 안에서)
          const stack = !padded && n >= 3 && innerPt < (WRAP_FEW + 0.6) * big && est > innerPt * 1.5;
          const split = n <= WRAP_SHORT && (padded || [0.9, 1, 1.1].some((m) => { const x = est * m; return x > innerPt && x - Math.floor(x / innerPt) * innerPt <= (WRAP_FEW + 0.8) * big; }));
          if (!stack && !split) return;
          const chain = chainOf(t); if (!chain) return;
          tried++;
          // 칸 경로: 바깥 표들(맞춰 본 번호) + 이 표. 조판 부호 번호는 그 문단 안 표 차례부터 몇 개 위까지 맞춰 본다(문단 안 다른 조판 부호가 앞에 올 수 있다)
          const tryCtl = (tbl, prefix, cellIndex, cellParaIndex, cell) => {
            if (ctlMemo.has(tbl)) return ctlMemo.get(tbl);
            for (let k = tbl.index; k <= tbl.index + 4; k++) {
              const path = [...prefix, { controlIndex: k, cellIndex, cellParaIndex }];
              let info = null; try { info = JSON.parse(d.getCellInfoByPath(si, chain.phys, JSON.stringify(path))); } catch { info = null; }
              if (info && info.row === cell.row && info.col === cell.col && (info.rowSpan ?? 1) === cell.rowSpan && (info.colSpan ?? 1) === cell.colSpan) { ctlMemo.set(tbl, k); return k; }
            }
            ctlMemo.set(tbl, null); return null;
          };
          const prefix = [];
          for (const lv of chain.levels) {
            const k = tryCtl(lv.table, prefix, lv.cellIndex, lv.cellParaIndex, lv.table.cells[lv.cellIndex]); if (k == null) return;
            prefix.push({ controlIndex: k, cellIndex: lv.cellIndex, cellParaIndex: lv.cellParaIndex });
          }
          const k = tryCtl(t, prefix, t.cells.indexOf(c), pi, c); if (k == null) return;
          const path = [...prefix, { controlIndex: k, cellIndex: t.cells.indexOf(c), cellParaIndex: pi }];
          const meta = { page: pageOf(si, chain.phys), ref: t.key, row: c.row, col: c.col, at: p.ref, widthMm: Math.round((inner / HU_MM) * 10) / 10, sizePt: Math.round(size * 10) / 10 };
          const text = chars.map((x) => x.ch);
          const later = () => { if (pending.size < WRAP_CANDS) pending.set(`${si}|${chain.phys}|${JSON.stringify(path)}`, { meta, si, phys: chain.phys, text }); };
          // [hwpx-cowork] 2026-12-21 E-3: 칸 안 표의 칸도 줄 정보(getLineInfoByPath)로 읽는다 — 엔진이 열 때 칸 안 표 칸 문단도 줄을 지어(E-next dfe0a1d524)
          // 줄 정보가 쪽 배치·한/글 재저장과 같아졌다(재시험 19 칸 안 표 칸 문단 87/87). 글이 어긋난 칸은 아래에서 예전처럼 쪽 배치로 읽는다.
          // 줄마다 [시작, 끝) — 엔진 글자 번호. 글이 XML 의 보이는 글자 수와 같을 때만 믿는다(아니면 쪽 배치로)
          const pathJson = JSON.stringify(path);
          const lines = []; let at = 0;
          for (let guard = 0; guard < 200; guard++) {
            let li = null; try { li = JSON.parse(d.getLineInfoByPath(si, chain.phys, pathJson, at)); } catch { li = null; }
            if (!li || !Number.isFinite(li.charEnd) || li.charEnd <= li.charStart) break;
            lines.push([li.charStart, li.charEnd]);
            if (li.lineIndex >= li.lineCount - 1) break;
            at = li.charEnd;
          }
          if (!lines.length || lines[0][0] !== 0 || lines.at(-1)[1] !== text.length) { later(); return; }
          if (lines.length < 2) return;
          // 덩이: 줄 나눔 부호(\n — 보이는 글자에 든다) 바로 뒤에서 시작한 줄은 일부러 나눈 줄
          const segs = [[]];
          lines.forEach(([a, b], i) => { if (i && text[a - 1] === '\n') segs.push([]); segs.at(-1).push(text.slice(a, b).join('').replace(/\n/g, '')); });
          for (const seg of segs) if (push(meta, seg)) break;
        });
      }
    }
  }
  // 쪽 배치로 읽는 칸(칸 안 표·줄 정보가 어긋난 칸): 그 표가 시작하는 쪽부터 WRAP_SPAN 쪽, 모두 WRAP_PAGES 쪽까지
  if (pending.size && out.length < WRAP_MAX) {
    const pages = new Set();
    for (const x of pending.values()) for (let q = x.meta.page; q < Math.min(stats.pages, x.meta.page + WRAP_SPAN) && pages.size < WRAP_PAGES; q++) pages.add(q);
    const items = new Map();
    for (const q of [...pages].sort((a, b) => a - b)) {
      let runs = []; try { runs = JSON.parse(d.getPageTextLayout(q)).runs || []; } catch { runs = []; }
      for (const r of runs) {
        if (r.parentParaIdx == null || !Array.isArray(r.cellPath) || !r.text) continue;
        const k = `${r.secIdx ?? 0}|${r.parentParaIdx}|${JSON.stringify(r.cellPath.map((x) => ({ controlIndex: x.controlIndex, cellIndex: x.cellIndex, cellParaIndex: x.cellParaIndex })))}`;
        if (!pending.has(k)) continue;
        if (!items.has(k)) items.set(k, []);
        items.get(k).push({ q, y: Math.round(r.y * 10), h: r.h, cs: r.charStart ?? 0, text: String(r.text) });
      }
    }
    for (const [k, list] of items) {
      if (out.length >= WRAP_MAX) break;
      const x = pending.get(k);
      // 줄 = 같은 쪽·같은 위치(세로 가운데가 글자 높이의 절반 안) → 글자 번호 차례로 [시작, 끝)
      const rows = [];
      for (const it of list.slice().sort((a, b) => a.q - b.q || a.y - b.y || a.cs - b.cs)) {
        const L = rows.at(-1);
        if (L && L.q === it.q && Math.abs(it.y - L.y) < 5 * Math.max(it.h, L.h)) { L.parts.push(it); continue; }
        rows.push({ q: it.q, y: it.y, h: it.h, parts: [it] });
      }
      const lines = rows.map((l) => [Math.min(...l.parts.map((p) => p.cs)), Math.max(...l.parts.map((p) => p.cs + [...p.text].length))]).sort((a, b) => a[0] - b[0]);
      if (lines.length < 2 || lines.at(-1)[1] > x.text.length) continue;
      const segs = [[]];
      lines.forEach(([a, b], i) => { if (i && (x.text[a - 1] === '\n' || a !== lines[i - 1][1])) segs.push([]); segs.at(-1).push(x.text.slice(a, b).join('').replace(/\n/g, '')); });
      for (const seg of segs) if (push(x.meta, seg)) break;
    }
  }
  if (out.length) stats.cellWraps = out.sort((a, b) => a.page - b.page);
}
const SPARSE_PLAN_CHUNK = 12;   // 덩이가 이보다 길면(쪽) 재지 않는다 — 시간 한도 안에 단계를 재기 어렵다
const SPARSE_PLAN_STEPS = [97, 94, 90];
async function sparsePlans(d, stats, bytes, fmt, { known = [], budgetMs = 3000, max = 2 } = {}) {
  const t1 = performance.now(); const end = t1 + Math.max(500, budgetMs);
  const seen = new Set(known);
  const fresh = (stats.sparseSig || []).filter(([, sig]) => !seen.has(sig)).map(([p]) => (stats.sparseAt || []).find((x) => x[0] === p)).filter(Boolean);
  if (!fresh.length) return null;
  const e = await structureEngine(); let doc = null; const plans = [];
  for (const [p] of fresh) {
    const t2 = performance.now();
    if (plans.filter((x) => !x.later).length >= max) { plans.push({ page: p, later: true }); continue; }
    const skip = (why) => { plans.push({ page: p, skip: why, ms: Math.round(performance.now() - t2) }); };
    if (end - performance.now() < 400) { skip('time'); continue; }
    if (p + 1 < stats.pages && !(await fmt.startsByFormat(p + 1))) { skip('flow'); continue; }
    let s = p - 1; while (s > 0 && !(await fmt.startsByFormat(s))) s--;
    if (s < 0 || p - s > SPARSE_PLAN_CHUNK) { skip('long'); continue; }
    const first = [...fmt.parasOf(s).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1])[0];
    const last = [...fmt.parasOf(p).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]).at(-1);
    if (!first || !last || first[0] !== last[0] || first[2] > 0) { skip('section'); continue; }
    const [si, a] = first; const b = last[1];
    doc ??= new e.HwpxDoc(e.containerFromBytesSync(new Uint8Array(bytes)));
    const sec = doc.sections[si]; const recs = sec?.bodyParas || [];
    if (!recs[a] || !recs[b] || b < a) { skip('address'); continue; }
    // 작은 사본: 그 구역 = 머리 + (첫 문단 — 덩이가 구역 첫 문단이 아니면) + 덩이 문단 + 꼬리, 다른 구역 = 첫 문단만
    const off = a > 0 ? 1 : 0;
    const only0 = (S) => S.xml.slice(0, S.bodyParas[0].end) + S.xml.slice(S.bodyParas.at(-1).end);
    const xmls = doc.sections.map((S, i) => (i !== si ? only0(S)
      : S.xml.slice(0, recs[0].start) + (off ? S.xml.slice(recs[0].start, recs[0].end) : '') + S.xml.slice(recs[a].start, recs[b].end) + S.xml.slice(recs.at(-1).end)));
    const sub = e.docBytesSync({ container: doc.container, header: doc.header, sections: xmls.map((xml) => ({ xml })), sectionNames: doc.sectionNames });
    const lastSub = off + b - a;
    let r;
    // 장평·자간은 세 단계만 잰다(SPARSE_PLAN_STEPS — 단계마다 사본 조이기 + 조판, 머리 글이 큰 문서는 한 단계 200ms 남짓), 자세한 단계는 read(view='tighten')
    try { r = await tightenAnalysis({ bytes: sub, at: [`s${si}/p${off}..p${lastSub}`], pageRef: `s${si}/p${lastSub}`, steps: SPARSE_PLAN_STEPS, budgetMs: Math.min(1500, end - performance.now()), hardMs: end - performance.now() }, performance.now()); }
    catch (err) { skip(`error: ${String(err?.message || err).slice(0, 80)}`); continue; }
    const fill = (stats.fills.find(([q]) => q === p) || [])[1];
    const tg = r.target;
    if (!tg || tg.to - tg.from !== p - s || (fill != null && tg.fill != null && Math.abs(tg.fill - fill) > 0.03)) { skip('mismatch'); continue; }
    const back = (ref) => ref.replace(new RegExp(`^s${si}/p(\\d+)`), (m0, k) => `s${si}/p${Number(k) - off + a}`);
    if (!r.chosen) { plans.push({ page: p, from: s, need_px: r.need, margin_px: r.marginNeed, max_px: r.maxSaving, none: true, ...(r.cut ? { cut: r.cut } : {}), ms: Math.round(performance.now() - t2) }); continue; }
    const picks = withChars(e, doc, r.chosen.picks.map((x) => ({ ...x, ref: back(x.ref) })));
    plans.push({ page: p, from: s, need_px: r.need, margin_px: r.marginNeed, goal: r.chosen.goal, chosen: { ...r.chosen, picks }, ...(r.cut ? { cut: r.cut } : {}), ms: Math.round(performance.now() - t2) });
  }
  const out = { plans, ms: Math.round(performance.now() - t1) };
  // 주소를 이번 호출의 op 로 잇는 데 쓰는 본문 글(server/tighten-fix.js — 영수증에는 싣지 않는다)
  if (doc && plans.some((x) => x.chosen)) out.texts = bodyTexts(doc);
  return out;
}

/**
 * 가려진 쪽(2026-11-17 — 개체 → 본문 결과, server/page-estimate.js covered): 글 앞(inFrontOfText) 그림이 본문 글 줄 위에 그려지는 쪽(0부터).
 * 글 줄이 그 그림보다 위 차례(zOrder)의 글 앞 개체(글상자 등) 안에 있으면 가리지 않는다. 그림의 투명도는 보지 않는다(엔진 배치 결과의 어림)
 */
function coveredPages(d, pages) {
  const out = [];
  const meet = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
  for (let p = 0; p < pages; p++) {
    let controls = []; try { controls = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { continue; }
    const fronts = controls.filter((c) => c.type === 'image' && c.wrap === 'inFrontOfText' && c.w > 0 && c.h > 0);
    if (!fronts.length) continue;
    let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { continue; }
    const holder = new Map(controls.map((c) => [`${c.secIdx}/${c.paraIdx}/${c.controlIdx}`, c]));
    const hit = runs.some((r) => {
      if (!r.text || !String(r.text).trim()) return false;
      const own = r.parentParaIdx != null ? holder.get(`${r.secIdx}/${r.parentParaIdx}/${r.controlIdx}`) : null;
      return fronts.some((f) => own !== f && !(own?.wrap === 'inFrontOfText' && (own.zOrder ?? 0) > (f.zOrder ?? 0)) && meet(r, f));
    });
    if (hit) out.push(p);
  }
  return out;
}

// 구조 op 반영(2026-11-17 — 큰 문서의 쪽 수 어림, server/page-estimate.js _structureOnly): 서버 스레드를 막지 않게 이 스레드에서 문서 엔진(engine/ — 순수 JS)으로
// 개체 → 본문·쪽 구성을 반영한 뒤 그 결과를 조판한다. 엔진은 처음 쓸 때만 읽는다
let engine = null;
function structureEngine() {
  engine ??= Promise.all([import('../engine/doc.js'), import('../engine/toc.js'), import('../engine/page-layout.js'), import('../engine/formatting.js'), import('../engine/table.js'), import('../engine/section.js'), import('../engine/table-edit.js')])
    .then(([doc, toc, layout, fmt, table, section, tableEdit]) => ({ HwpxDoc: doc.HwpxDoc, containerFromBytesSync: toc.containerFromBytesSync, docBytesSync: toc.docBytesSync, editPageLayout: layout.editPageLayout,
      scanTables: table.scanTables, Section: section.Section, tableGeometry: tableEdit.tableGeometry,   // [hwpx-cowork] 2026-12-20 좁은 칸 줄 바뀜(cellWrapsOf)
      restyleRefs: layout.restyleRefs, tightenRefs: layout.tightenRefs, tightenParagraphs: fmt.tightenParagraphs, tightenParaInfo: fmt.tightenParaInfo,
      condensedValues: fmt.condensedValues, formattingCatalogReadOnly: fmt.formattingCatalogReadOnly }));
  return engine;
}
async function applyStructure(bytes, lists) {
  const e = await structureEngine();
  const doc = new e.HwpxDoc(e.containerFromBytesSync(new Uint8Array(bytes)));
  for (const ops of lists) e.editPageLayout(doc, ops, { author: '쪽 수 어림' });
  return e.docBytesSync(doc);
}

/**
 * 쪽 수 어림 일: { job, kind: 'pages', docs: [{ bytes | file, ops?, covered? }] } → { job, ok, results: [{ pages, sections, lastFill, fills, covered? } | { error }], ms }.
 * ops(구조 op 묶음 목록)를 주면 반영한 결과를 잰다 — 반영이 실패하면 그 문서만 { error }(다른 문서의 쪽 수는 그대로). covered:true 면 가려진 쪽도
 */
async function estimatePages(m, t0) {
  const results = [];
  for (const x of m.docs || []) {
    let bytes = x.bytes;
    if (Array.isArray(x.ops) && x.ops.length) {
      try { bytes = await applyStructure(x.file ? fs.readFileSync(x.file) : x.bytes, x.ops); }
      catch (e) { results.push({ error: `${e?.code ? `${e.code}: ` : ''}${String(e?.message || e)}`.slice(0, 200) }); continue; }
    }
    const d = x.file && bytes === x.bytes ? open(x.file) : new mod.HwpDocument(new Uint8Array(bytes));
    try {
      const stats = pageStats(d, Number.isFinite(m.sparseBelow) ? m.sparseBelow : null);
      if (Number.isFinite(m.sparseBelow)) {
        try { foreignByDoc.set(d, pf.foreignControl(pf.paraFirsts(d))); } catch { /* 판정 없이 예전대로 */ }
        const bytesOf = () => bytes ?? fs.readFileSync(x.file); const fmt = formatStarts(d, bytesOf);
        await dropIntendedSparse(d, stats, m.sparseBelow, bytesOf, fmt); sparseWhere(d, stats, m.sparseBelow);
        // [hwpx-cowork] 2026-12-11 거의 빈 쪽의 글 지문(다음 어림이 새로 생긴 쪽을 가른다)과, sparsePlan 을 받은 문서(dry_run 의 모두 반영한 사본)면 새로 생긴 쪽을 당기는 안
        if (stats.sparseAt) stats.sparseSig = stats.sparseAt.map(([p]) => [p, pageSig(d, p)]);
        if (x.sparsePlan && stats.sparseSig) {
          const known = Number.isInteger(x.sparsePlan.first) ? (results[x.sparsePlan.first]?.sparseSig || []).map(([, g]) => g) : (x.sparsePlan.known || []);
          try { const sp = await sparsePlans(d, stats, bytesOf(), fmt, { known, budgetMs: x.sparsePlan.budgetMs, max: x.sparsePlan.max }); if (sp) stats.sparsePlans = sp; }
          catch (err) { stats.sparsePlans = { plans: [], error: String(err?.message || err).slice(0, 160) }; }
        }
      }
      if (x.covered) stats.covered = coveredPages(d, stats.pages);
      // [hwpx-cowork] 2026-12-19 쪽 끝에 홀로 남은 제목(쪽 사실표 read(view='pages') 와 같은 판정 — server/mcp2/page-facts.js orphanHeads·headLooks):
      // 저장 영수증·서식 점검에 '쪽 채움' 갈래로(막지 않는다). 거의 빈 쪽을 잴 때(sparseBelow)만, x.headsOnly = 이것만(지정 서식 예시의 같은 꼴 — server/page-estimate.js)
      if (Number.isFinite(m.sparseBelow) || x.headsOnly) {
        const bytesOf = () => bytes ?? fs.readFileSync(x.file); const refs = lazyRefs(bytesOf);
        try { await orphanHeadsOf(d, stats, bytesOf, refs); } catch (err) { stats.headsError = String(err?.message || err).slice(0, 120); }
        // [hwpx-cowork] 2026-12-20 좁은 칸에서 줄이 바뀐 글(서식 점검 '넘침' 갈래의 cell_wrap — 막지 않는다). 지정 서식 예시(headsOnly)도 같은 셈으로 재어 예시에도 있는 꼴은 뺀다
        try { await cellWrapsOf(d, stats, refs); } catch (err) { stats.cellWrapsError = String(err?.message || err).slice(0, 120); }
        // [hwpx-cowork] 2026-12-21 배경 그림 칸의 세로 여유(서식 점검 '넘침' 갈래의 img_box — 막지 않는다). 예시(headsOnly)도 같은 셈으로 재어 예시 여유와 견준다
        try { await imgSlacksOf(d, stats, refs); } catch (err) { stats.imgSlacksError = String(err?.message || err).slice(0, 120); }
        // [hwpx-cowork] 2026-12-19 마지막 쪽에 통째로 밀린 표·개체 하나만(08번 재확인 — 마지막 연락처 표만 2쪽에 홀로): 사실 한 줄(pages.tail 과 같은 성격 — 막지 않는다)
        if (!x.headsOnly) { try { await lastAloneOf(d, stats, bytesOf, refs); } catch (err) { stats.lastAloneError = String(err?.message || err).slice(0, 120); } }
      }
      results.push(stats);
    } finally { d.free?.(); }
  }
  return { job: m.job, ok: true, results, ms: performance.now() - t0, rss: process.memoryUsage().rss };
}

/**
 * [hwpx-cowork] 2026-12-10 쪽 맞추기 분석(사용자 지시 — server/page-estimate.js tightenRead, 계획은 server/tighten-plan.js):
 * 한 문서를 조이기 단계(장평·자간 condense t)마다 조판해 본문 문단의 줄 수·줄 높이와 본문 표의 높이를 잰다. 문단의 줄 나눔은 그 문단 글과 폭만으로 정해지므로
 * 대상 문단 모두를 한 번에 조인 사본 하나로 문단마다의 '그 단계에서 몇 줄'을 읽는다(단계마다 조판 한 번). 줄 간격은 본문 문단이면 줄 높이로 셈하고(비율 줄 간격:
 * 줄 피치 = 글자 높이 × % — 엔진 실측 11pt 170% 24.99px), 표는 칸 문단을 모두 하한으로 내린 사본 하나로 잰다.
 * 입력 { bytes, at?(restyle 의 at — 대상), steps?(condense 단계), budgetMs } → { pages, used, pageInfo, paras, tables, steps, ms, cut? }
 */
const TOP = 0x7fffffff;
function measureLayout(d) {
  const pages = d.pageCount(); const pageInfo = []; const lines = new Map(); const tables = new Map(); const firstOn = new Map(); const y0 = new Map(); const lastOn = new Map();
  for (let p = 0; p < pages; p++) {
    let info = null; try { info = JSON.parse(d.getPageInfo(p)); } catch { info = null; }
    const top = info ? (info.headerArea ? info.headerArea.y + info.headerArea.height : (info.marginTop || 0) + (info.marginHeader || 0)) : 0;
    const bottom = info ? (info.footerArea ? info.footerArea.y : info.height - (info.marginBottom || 0) - (info.marginFooter || 0)) : 0;
    let low = top;
    let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
    for (const r of runs) {
      if (r.paraIdx == null || r.paraIdx >= TOP || r.y < top - 1 || r.y >= bottom) continue;
      low = Math.max(low, Math.min(bottom, r.y + r.h));
      if (r.parentParaIdx != null) continue;
      const k = `${r.secIdx ?? 0}/${r.paraIdx}`; if (!firstOn.has(k)) firstOn.set(k, p);
      if (firstOn.get(k) === p) y0.set(k, Math.min(y0.get(k) ?? Infinity, r.y - top)); lastOn.set(k, p);
      if (!lines.has(k)) lines.set(k, new Map());
      const ly = `${p}:${Math.round(r.y * 10)}`; const m = lines.get(k); m.set(ly, Math.max(m.get(ly) || 0, r.h || 0));
    }
    let controls = []; try { controls = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { controls = []; }
    const body = new Set(bodyControls(controls));   // 2026-12-14 칸 안 표(칸 문단 번호로 옴)는 그 번호의 본문 문단의 것이 아니다
    for (const c of controls) {
      if (['behindText', 'inFrontOfText'].includes(c.wrap) || c.y < top - 1 || c.y >= bottom) continue;
      low = Math.max(low, Math.min(bottom, c.y + c.h));
      if (!body.has(c) || c.paraIdx >= TOP) continue;
      if (!firstOn.has(`${c.secIdx ?? 0}/${c.paraIdx}`)) firstOn.set(`${c.secIdx ?? 0}/${c.paraIdx}`, p);   // 표·그림만 든 문단도 쪽 첫 문단 판정에
      if (c.type !== 'table') continue;
      const k = `${c.secIdx ?? 0}/${c.paraIdx}/${c.controlIdx ?? 0}`; const t = tables.get(k) || { h: 0, page: p }; t.h += c.h || 0; tables.set(k, t);
    }
    pageInfo.push({ sec: Number(info?.sectionIndex ?? 0), top, bottom, low });
  }
  const last = pageInfo.at(-1); const lastFill = last && last.bottom > last.top ? (last.low - last.top) / (last.bottom - last.top) : 0;
  return { pages, pageInfo, lines, tables, firstOn, lastFill, y0, lastOn };
}
// 서식이 정한 새 쪽(문서 첫 쪽·새 구역·쪽 나누기·문단 '앞에서 쪽 나눔' — dropIntendedSparse 의 startsByFormat 과 같은 판정)에서 시작하는 쪽(0부터) — 조이기는 그 사이(덩이)에서만 쪽을 당긴다
function blockStarts(d, lay, paras) {
  const out = [0]; const breakAt = new Set(paras.filter((x) => x.pageBreak).map((x) => `${x.sec}/${x.para}`));
  const firstOf = new Map();
  for (const [k, p] of lay.firstOn) { const [si, pi] = k.split('/').map(Number); const was = firstOf.get(p); if (!was || si < was[0] || (si === was[0] && pi < was[1])) firstOf.set(p, [si, pi, k]); }
  for (let p = 1; p < lay.pages; p++) {
    if (lay.pageInfo[p].sec !== lay.pageInfo[p - 1].sec) { out.push(p); continue; }
    const f = firstOf.get(p); if (!f) continue;
    // 그 쪽 첫 문단이 앞 쪽에서 이어진 것이면 새 쪽이 아니다(첫 줄이 그 쪽에 있는 문단만 firstOn 이 p)
    let before = false; try { before = !!JSON.parse(d.getParaPropertiesAt(f[0], f[1])).pageBreakBefore; } catch { before = false; }
    if (before || breakAt.has(f[2])) out.push(p);
  }
  return out;
}
async function tightenAnalysis(m, t0) {
  const e = await structureEngine();
  const bytes = m.bytes ? new Uint8Array(m.bytes) : new Uint8Array(fs.readFileSync(m.file));
  const budget = Math.max(1000, Number(m.budgetMs) || 12000);
  // [hwpx-cowork] 2026-12-11 hardMs: 확인 조판까지 넘지 않을 끝(dry_run 의 거의 빈 쪽 안 — sparsePlans 가 빠듯하게 준다). 없으면 예전대로 시간 한도 + 6초
  const hard = Number.isFinite(m.hardMs) ? Math.max(500, m.hardMs) : budget + 6000;
  const docOf = () => new e.HwpxDoc(e.containerFromBytesSync(bytes));
  const doc0 = docOf();
  // 대상: at(없으면 '*') + 그 문단들이 품은 표의 칸·캡션 문단(engine/page-layout.js tightenRefs — op 가 조이는 대상과 같다)
  const allRefs = e.tightenRefs(doc0, Array.isArray(m.at) && m.at.length ? m.at : ['*']);
  const scope = new Set(allRefs);
  const paras = []; const cache = {};
  doc0.sections.forEach((s, si) => s.bodyParas.forEach((_, i) => {
    const ref = `s${si}/p${i}`;
    let info = null; try { info = e.tightenParaInfo(doc0, ref, cache); } catch { info = null; }
    const p = s.bodyParas[i]; const tok = s.tokens[p.openTok]; const open = s.xml.slice(tok.start, tok.end);
    paras.push({ ref, sec: si, para: i, inScope: scope.has(ref), info, pageBreak: /\spageBreak="1"/.test(open) });
  }));
  // 본문 표(칸 안 표는 칸 문단이 함께 조여진다): 열쇠 's0/p3#t0' — 엔진 배치의 조판 부호 번호와는 같은 문단의 표 차례로 짝짓는다
  const tables = doc0.tables().filter((t) => /^s\d+\/p\d+#t\d+$/.test(t.key)).map((t) => {
    const [, si, pi, ti] = /^s(\d+)\/p(\d+)#t(\d+)$/.exec(t.key).map(Number);
    return { key: t.key, sec: si, para: pi, nth: ti, cells: t.cells.length, inScope: scope.has(`s${si}/p${pi}`) };
  });
  const cellRefs = allRefs.filter((r) => !/^s\d+\/p\d+$/.test(r));
  const layoutOf = (b, starts = false) => { const d = new mod.HwpDocument(b); try { const lay = measureLayout(d); if (starts) lay.starts = blockStarts(d, lay, paras); return lay; } finally { d.free?.(); } };
  const ta = performance.now(); const base = layoutOf(bytes, true); const baseMs = performance.now() - ta;
  const tableIds = (lay) => {   // 문단마다 표 조판 부호 번호 차례 → 그 문단의 n번째 표
    const by = new Map();
    for (const [k, v] of lay.tables) { const [si, pi, ci] = k.split('/').map(Number); const kk = `${si}/${pi}`; if (!by.has(kk)) by.set(kk, []); by.get(kk).push({ ci, ...v }); }
    for (const list of by.values()) list.sort((a, b) => a.ci - b.ci);
    return by;
  };
  const baseT = tableIds(base);
  const out = {
    pages: base.pages, lastFill: Math.round(base.lastFill * 1000) / 1000, starts: base.starts, pageInfo: base.pageInfo.map((x) => ({ sec: x.sec, body: Math.round((x.bottom - x.top) * 10) / 10, used: Math.round((x.low - x.top) * 10) / 10 })),
    paras: paras.map((x) => { const k = `${x.sec}/${x.para}`; const l = base.lines.get(k); const hs = l ? [...l.values()] : [];
      const y = base.y0.get(k);
      return { ref: x.ref, inScope: x.inScope, pageBreak: x.pageBreak, page: base.firstOn.get(k) ?? null, end: base.lastOn.get(k) ?? null, ...(y != null && Number.isFinite(y) ? { y0: Math.round(y * 10) / 10 } : {}),
        lines: hs.length, lineH: hs.length ? Math.round((hs.reduce((a, b) => a + b, 0) / hs.length) * 100) / 100 : 0, ...(x.info ? { info: x.info } : {}), at: {} }; }),
    tables: tables.map((t) => { const v = baseT.get(`${t.sec}/${t.para}`)?.[t.nth]; return { key: t.key, inScope: t.inScope, page: v?.page ?? null, h: v ? Math.round(v.h * 10) / 10 : null, at: {}, cells: t.cells }; }),
    steps: [], baseMs: Math.round(baseMs),
  };
  const variant = (spec, refs) => { const doc = docOf(); if (refs.length) e.tightenParagraphs(doc, refs, spec); return e.docBytesSync(doc); };
  // 단계 고르기: 한 번 조판 시간으로 시간 한도 안에 드는 만큼(1% 단계가 다 안 들면 2%·5% 단계) — 확인 조판 몫(3번)을 남긴다
  const want = Array.isArray(m.steps) && m.steps.length ? m.steps : [99, 98, 97, 96, 95, 94, 93, 92, 91, 90];
  const per = Math.max(50, baseMs * 1.6 + 40); const room = Math.floor((budget - (performance.now() - t0)) / per) - (cellRefs.length ? 1 : 0) - 3;
  const steps = room >= want.length ? want : room >= 5 ? want.filter((t) => t % 2 === 0) : room >= 2 ? [95, 90] : room >= 1 ? [90] : [];
  if (steps.length < want.length) out.cut = `시간 한도로 장평·자간 단계를 ${steps.length ? steps.join('·') : '재지 못함'}만 쟀다`;
  for (const t of steps) {
    if (performance.now() - t0 > budget) { out.cut = `시간 한도로 장평·자간 ${t} 단계부터는 재지 못했다`; break; }
    if (!allRefs.length) break;
    const lay = layoutOf(variant({ condense: t }, allRefs)); const tt = tableIds(lay);
    out.steps.push({ t, pages: lay.pages, lastFill: Math.round(lay.lastFill * 1000) / 1000 });
    out.paras.forEach((x, i) => { if (!x.inScope) return; const l = lay.lines.get(`${paras[i].sec}/${paras[i].para}`); const n = l ? l.size : 0; if (n !== x.lines) x.at[t] = n; });
    out.tables.forEach((x, i) => { if (!x.inScope) return; const v = tt.get(`${tables[i].sec}/${tables[i].para}`)?.[tables[i].nth]; if (v && x.h != null) x.at[t] = Math.round(v.h * 10) / 10; });
  }
  // 표의 줄 간격 하한(칸 문단 모두를 그 문단 스타일 값 −30%p 로 — engine/formatting.js 가 하한에서 멈춘다)
  if (cellRefs.length && performance.now() - t0 < budget) {
    const lay = layoutOf(variant({ lineDown: 100 }, cellRefs)); const tt = tableIds(lay);
    out.tables.forEach((x, i) => { if (!x.inScope) return; const v = tt.get(`${tables[i].sec}/${tables[i].para}`)?.[tables[i].nth]; if (v && x.h != null) x.lineMin = Math.round(v.h * 10) / 10; });
  }
  if (m.measureOnly) { out.ms = Math.round(performance.now() - t0); return out; }
  // 계획(server/tighten-plan.js — 문단마다 위험이 가장 작은 조합) → 실제로 조판해 확인(여유까지 채운 안 먼저, 어림이 모자랐으면 모자란 만큼 더해 다시 — 3번까지)
  const plan = await import('./tighten-plan.js');
  const uniform = m.scopeBy === 'section';   // 모두 반영한 사본(주소가 지금 문서와 다르다) — 구역 단위의 고른 꼴 하나
  // [hwpx-cowork] 2026-12-11 pageRef: 그 문단의 끝 줄이 놓인 쪽을 품은 덩이(sparsePlans — 작은 사본에서 쪽 번호를 미리 모른다)
  const refPage = (() => { const mm = /^s(\d+)\/p(\d+)$/.exec(String(m.pageRef || '')); const v = mm ? base.lastOn.get(`${mm[1]}/${mm[2]}`) : null; return v != null ? v + 1 : null; })();
  const res = plan.planTighten(out, { page: m.page ?? refPage, uniform, amount: m.amount || null });
  const skip = new Set(res.skip || []);
  const verified = []; let chosen = null; let ops = [];
  const sections = uniform && res.units?.length ? [...new Set(res.units.map((u) => u.ref.split('/')[0].replace(/#.*$/, '')))] : null;
  if (res.target && (!res.target.single || res.amount) && res.units?.length) {
    const lastAt = res.target.to - 1; const body = res.target.body_px; const lastUsed = res.target.last_px;
    const apply = (sol) => {
      const doc = docOf();
      for (const o of plan.planOps(sol, { skip, sections })) e.tightenParagraphs(doc, e.tightenRefs(doc0, o.at), { ...(o.line_down != null ? { lineDown: o.line_down } : {}), ...(o.condense != null ? { condense: o.condense } : {}) });
      return e.docBytesSync(doc);
    };
    const solve = uniform ? null : (x) => plan.solvePlan(res.units, x);
    const tryPlan = (sol, goal) => {
      const lay = layoutOf(apply(sol)); const li = lay.pageInfo[lastAt];
      // 쪽이 줄었으면 덩이의 새 마지막 쪽(한 쪽 앞) 채움, 그대로면 덩이 마지막 쪽에 남은 높이
      const fillPage = lay.pageInfo[lastAt - 1];
      // 줄어든 높이(어림): 없어진 쪽 수 × 본문 높이 + 덩이 마지막 쪽에 쓴 높이의 차(쪽 끝에 남던 자리는 같다고 본다)
      const gone = out.pages - lay.pages; const nl = lay.pageInfo[lastAt - gone];
      const saved = nl ? gone * body + lastUsed - (nl.low - nl.top) : null;
      const v = { goal, risk: sol.risk, saving: Math.round(sol.saving * 10) / 10, picks: sol.picks.length, pages: lay.pages, ...(saved != null ? { saved_px: Math.round(saved * 10) / 10 } : {}),
        ...(lay.pages < out.pages && fillPage ? { fill: Math.round(((fillPage.low - fillPage.top) / (fillPage.bottom - fillPage.top)) * 100) / 100, room_hu: Math.round((fillPage.bottom - fillPage.low) * plan.PX_HU) } : {}),
        ...(lay.pages >= out.pages && li ? { left_px: Math.round((li.low - li.top) * 10) / 10 } : {}) };
      verified.push(v); return v;
    };
    if (res.amount) {
      // 정한 양만 줄이는 안: 조판으로 줄어든 높이를 재 모자라면 모자란 만큼 더해 한 번 더(더 많이 줄인 쪽을 고른다)
      let sol = res.plans.amount; let target = sol?.target ?? 0;
      for (let n = 0; sol && n < 2 && performance.now() - t0 < hard; n++) {
        const v = tryPlan(sol, 'amount');
        if (!chosen || (v.saved_px ?? 0) > (chosen.saved_px ?? 0)) chosen = { ...v, picks: sol.picks, uniform: sol.uniform };
        const short = res.amount.px - (v.saved_px ?? 0);
        if (short <= res.target.pitch_px * 0.5 || !solve) break;
        target += short + res.target.pitch_px * 0.5; sol = solve(target);
      }
    }
    const goals = res.amount ? [] : [['margin', res.plans.margin], ['need', res.plans.need]].filter(([, s]) => s);
    // 여유 = 새 마지막 쪽 끝에 FULL_LEFT_HU 넘게 남음('거의 찼다' 알림이 뜨지 않음 — HU 로 견줌), 쪽만 = 쪽이 줄면 된다
    const fits = (goal, v) => goal !== 'margin' || v.room_hu == null || !plan.nearlyFull(v.room_hu);
    for (const [goal, first] of goals) {
      let sol = first; let target = sol.target;
      for (let n = 0; sol && verified.length < 4 && performance.now() - t0 < hard; n++) {
        const v = tryPlan(sol, goal);
        if (v.pages < out.pages && fits(goal, v)) { chosen = { ...v, picks: sol.picks, uniform: sol.uniform }; break; }
        if (v.pages < out.pages && (!chosen || (v.fill ?? 1) < (chosen.fill ?? 1))) chosen = { ...v, picks: sol.picks, uniform: sol.uniform };
        if (!solve || n >= 1) break;
        // 어림이 모자랐다 — 남은 높이(쪽이 줄지 않았으면) 또는 넘친 여유만큼 더해 다시 푼다
        const more = v.pages >= out.pages ? (v.left_px ?? 0) + res.target.pitch_px : (plan.FULL_LEFT_HU - (v.room_hu ?? 0)) / plan.PX_HU + 1;
        target += Math.max(more, res.target.pitch_px * 0.25); sol = solve(target);
      }
      if (chosen && fits(goal, chosen)) break;
    }
    if (chosen) ops = plan.planOps(chosen, { skip, sections });
  }
  res.chosen = chosen; res.verified = verified; res.ops = ops;
  const summary = (s) => (s ? { risk: s.risk, saving_px: Math.round(s.saving * 10) / 10, picks: s.picks.length, ...(s.uniform ? { uniform: s.uniform } : {}) } : null);
  return {
    pages: out.pages, used: res.used, lastFill: out.lastFill, blocks: res.blocks, multi: res.multi, pushes: res.pushes, target: res.target, missingPage: res.missingPage, steps: out.steps, cut: out.cut,
    need: res.need, marginNeed: res.marginNeed, maxSaving: res.maxSaving, trailing: res.trailing ? { ...res.trailing, plan: summary(res.trailing.plan) } : undefined,
    plans: { margin: summary(res.plans?.margin), need: summary(res.plans?.need), amount: summary(res.plans?.amount) }, amount: res.amount, ladder: res.ladder, chosen: chosen ? { ...chosen, picks: chosen.picks.map((x) => ({ ...x, saving: Math.round(x.saving * 10) / 10, risk: Math.round(x.risk * 100) / 100 })) } : null,
    verified, op: ops.length ? ops : null, scopeBy: uniform ? 'section' : 'paragraphs', text: plan.tightenText(res, { basis: m.basis || '' }),
    // [hwpx-cowork] 2026-12-11 mapNew(dry_run 의 사본 — server/tighten-fix.js 가 이번 호출의 op 로 잇는다): 본문 글과 고른 안의 장평·자간 값
    ...(m.mapNew && chosen ? { texts: bodyTexts(doc0), charPicks: withChars(e, doc0, chosen.picks).filter((x) => x.char).map((x) => [x.ref, x.char]) } : {}),
    ms: Math.round(performance.now() - t0), baseMs: out.baseMs, units: res.units ? res.units.length : null,
  };
}

/**
 * [hwpx-cowork] 2026-12-11 본문 문단마다 첫 줄 쪽·끝 줄 쪽(기관 서식 학습 — server/agency-pages.js): first = getPageOfPosition(그 문단이 시작하는 쪽),
 * last = 그 문단의 글 줄·개체가 놓인 마지막 쪽(글 줄·개체가 없는 빈 문단은 first). 구역마다 문단 차례 배열(0부터 — 엔진 주소 s<구역>/p<문단> 과 같은 차례)
 */
function paraPages(m, t0) {
  const d = new mod.HwpDocument(new Uint8Array(m.bytes));
  try {
    const pages = d.pageCount(); const lastOn = new Map();
    // [hwpx-cowork] 2026-12-19 머리말·꼬리말 안 그림은 본문 문단 0 의 개체로 세지 않는다(server/mcp2/page-facts.js foreignControl — 쪽 사실표·쪽 수 어림과 같은 판정):
    // 엔진이 머리말 그림을 머리말 문단 번호(0)로 내 문단 0 의 끝 쪽이 머리말이 있는 마지막 쪽으로 잡혔다(2차 작성 평가 18번)
    const first = pf.paraFirsts(d); const foreign = pf.foreignControl(first);
    for (let p = 0; p < pages; p++) {
      let runs = []; try { runs = JSON.parse(d.getPageTextLayout(p)).runs || []; } catch { runs = []; }
      let controls = []; try { controls = JSON.parse(d.getPageControlLayout(p)).controls || []; } catch { controls = []; }
      for (const x of [...runs, ...bodyControls(controls.filter((c) => !foreign(c, p)))]) if (topLevel(x)) lastOn.set(`${x.secIdx ?? 0}/${x.paraIdx}`, p);
    }
    const last = first.map((f, s) => f.map((pg, i) => Math.max(pg, lastOn.get(`${s}/${i}`) ?? pg)));
    return { pages, first, last, ms: Math.round(performance.now() - t0) };
  } finally { d.free?.(); }
}

parentPort.on('message', (m) => {
  const t0 = performance.now();
  if (m?.kind === 'paraPages') {
    try { parentPort.postMessage({ job: m.job, ok: true, data: paraPages(m, t0), ms: performance.now() - t0, rss: process.memoryUsage().rss }); }
    catch (e) { parentPort.postMessage({ job: m.job, ok: false, error: String(e?.message || e).slice(0, 200), ms: performance.now() - t0 }); }
    return;
  }
  // [hwpx-cowork] 2026-12-22 서식 점검의 고침(좁은 칸 줄 바뀜·배경 그림 칸 등)을 조판으로 확인한다
  if (m?.kind === 'checkFix') {
    checkFixJob(m, { mod, pf, structureEngine, wrapKind, imgSlacksOf, estimatePages }).then((data) => parentPort.postMessage({ job: m.job, ok: true, data, ms: performance.now() - t0, rss: process.memoryUsage().rss }),
      (e) => parentPort.postMessage({ job: m.job, ok: false, error: `${e?.code ? `${e.code}: ` : ''}${String(e?.message || e)}`.slice(0, 200), ms: performance.now() - t0 }));
    return;
  }
  if (m?.kind === 'tighten') {
    tightenAnalysis(m, t0).then((data) => parentPort.postMessage({ job: m.job, ok: true, data, ms: performance.now() - t0, rss: process.memoryUsage().rss }),
      (e) => parentPort.postMessage({ job: m.job, ok: false, error: `${e?.code ? `${e.code}: ` : ''}${String(e?.message || e)}`.slice(0, 200), ms: performance.now() - t0 }));
    return;
  }
  if (m?.kind === 'pages') {
    estimatePages(m, t0).then((r) => parentPort.postMessage(r), (e) => parentPort.postMessage({ job: m.job, ok: false, error: String(e?.message || e).slice(0, 200), ms: performance.now() - t0 }));
    return;
  }
  try {
    let before = cache.get(m.id);
    if (!before || before.version !== m.beforeVersion) {
      const d = open(m.beforeFile); try { before = { version: m.beforeVersion, sum: summarize(d) }; } finally { d.free?.(); }
    }
    const d = open(m.file);
    let after; const refPages = [];
    try {
      after = summarize(d);
      for (const x of m.positions || []) {
        try { const r = JSON.parse(d.getPageOfPosition(x.sec, x.para)); if (r?.ok) refPages.push({ ref: x.ref, page: r.page }); } catch { /* 쪽에 없는 문단(숨김 등) */ }
      }
    } finally { d.free?.(); }
    cache.set(m.id, { version: m.version, sum: after });
    while (cache.size > 16) cache.delete(cache.keys().next().value);
    const changedPages = [];
    for (let p = 0; p < Math.max(before.sum.pages, after.pages); p++) if (before.sum.pageTexts[p] !== after.pageTexts[p]) changedPages.push(p);
    // 새로 생긴 칸 넘침만(편집 전부터 있던 것은 뺀다 — V1 과 같은 생각): 잘린 글(clip), 글이 바뀌어 한 줄이던 칸이 여러 줄이 됨(wrap — rhwp set_cell overflow 와 같은 뜻)
    // 짝지은 표의 같은 칸끼리만 본다(짝 없는 표·칸은 경고하지 않는다)
    const overflow = [];
    for (const [bt, at] of pairTables(before.sum.tables, after.tables)) {
      for (const [k, c] of at.cells) {
        const b = bt.cells.get(k); if (!b) continue;
        const cell = `${at.sec}/${at.order}/${k}`; const nested = c.nested ? { nested: true } : {};
        if (c.clip != null && b.clip == null) overflow.push({ kind: 'clip', page: c.clip, cell, ...nested });
        else if (b.text !== c.text && b.lines <= 1 && c.lines > 1) overflow.push({ kind: 'wrap', page: c.page, cell, lines: c.lines, ...nested });
      }
    }
    parentPort.postMessage({ job: m.job, ok: true, before: { pages: before.sum.pages }, after: { pages: after.pages }, changedPages, refPages, overflow, ms: performance.now() - t0, rss: process.memoryUsage().rss });
  } catch (e) {
    parentPort.postMessage({ job: m.job, ok: false, error: String(e?.message || e).slice(0, 200), ms: performance.now() - t0 });
  }
});
parentPort.postMessage({ ready: true });
