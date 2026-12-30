// [hwpx-cowork] 다른 문서(예시·조각)의 표를 본보기로 새 표 만들기(2026-12-03 — DESIGN §3.3 table like 외부 원본, M0 시제품 p6 길 A).
// 지금 like 는 같은 문서의 표만 받는다(engine/doc.js _tableModel). 여기서는 원본 사본에서 insertTableAfter({like}) 로 표를 만들고,
// 그 표 문단 하나만 든 작은 문서를 target.insertDocumentAfter 로 옮긴다 — 모양 번호는 importFormattingRefs 가 target 정의로 옮긴다.
// 같은 크기면 칸마다 본보기 칸 모양, 다른 크기면 행 종류별 모양(지금 like 와 같은 규칙).
import { cloneContainerSync } from '../toc.js';
import { HwpxContainer } from '../container.js';
import { Section } from '../section.js';
import { BoundedMemo, docContentKey } from '../content-key.js';
import { bareFirstParagraph } from './snippet.js';

const MM = 7200 / 25.4;
/**
 * [hwpx-cowork] 2026-12-03(강원도 보도자료 실측 — 일정표 차이 73): 새 표가 본보기와 줄·칸 수가 같으면 본보기의 칸 너비·표 폭·줄 높이·합친 칸을 그대로.
 * insertTableAfter 의 like 는 칸 모양만 빌리고 폭은 본문 폭에 맞추며(본보기 49,890 → 48,190) 합친 칸을 버렸다.
 * 합친 칸은 새 rows 에서 그 칸이 덮는 자리가 모두 비었을 때만 합친다(글이 있으면 그 사람이 합치지 않은 표를 원한 것)
 */
// [hwpx-cowork] 2026-12-13 avoid = AI 가 준 병합('r0c0:r1c1' — 이미 planMerges 로 맞춘 목록). 본보기의 합친 칸이 그 하나와 겹치면 본보기 것을 빼고 AI 것을 따른다
// (사례 e4-cx-1: 39×14 같은 크기 본보기의 합친 칸 (5, 2)~(6, 4) 를 먼저 합친 뒤 AI 의 merges r4c1:r5c4 가 그 가운데를 잘라 TABLE_RANGE 로 거절됐다 —
//  같은 문서 표의 like 는 AI merges 가 본보기 병합을 대신한다: server/service.js 반영 길 'p.table.merges || likeMerges'). 뺀 것은 dropped 로 돌려준다
function sameGridGeometry(work, likeKey, rows, headerRows = 1, avoid = [], totalRow = null) {
  // [hwpx-cowork] 2026-12-03 엔진이 표 소유자별로 읽은 칸을 쓴다. 안쪽 표가 바깥 칸의 주소·너비보다 먼저 나올 수 있다.
  const { t: ex } = work._tableTarget(likeKey);
  const nCols = Math.max(...rows.map((r) => r.length));
  // 칸 수가 같으면 칸 너비·표 폭은 늘 본보기대로, 줄 수까지 같으면 줄 높이·합친 칸도
  if (!ex || ex.cols !== nCols) return null;
  const sameRows = ex.rows === rows.length;
  const cells = ex.cells;
  const ops = []; const out = rows.map((r) => Array.from({ length: nCols }, (_, c) => r[c] ?? ''));
  const colW = Array.from({ length: ex.cols }, (_, c) => cells.find((x) => x.col === c && x.colSpan === 1)?.width);
  if (colW.every((w) => w > 0)) { const total = Number(/\bwidth="(\d+)"/.exec(ex.parts['hp:sz'])?.[1]) || colW.reduce((s, w) => s + w, 0); ops.push({ op: 'col_widths', widths: colW, total_mm: Math.round((total / MM) * 1000) / 1000 }); }
  if (sameRows) {
    const rowsByHeight = new Map();
    for (let r = 0; r < ex.rows; r++) {
      const height = cells.find(c => c.row === r && c.rowSpan === 1)?.height;
      const mm = Math.round(height / MM * 1000) / 1000;
      if (!(mm >= 1 && mm <= 300)) continue;
      if (!rowsByHeight.has(mm)) rowsByHeight.set(mm, []);
      rowsByHeight.get(mm).push(r);
    }
    for (const [mm, indexes] of rowsByHeight) ops.push({ op: 'row_height', rows: indexes, height_mm: mm });
  }
  const text = (r, c) => String(out[r]?.[c] ?? '').trim();
  // 줄 수가 다르면 머리행 안에 든 합친 칸만(머리행 꼴은 그대로 — 「시 간」 두 칸 합침)
  const want = avoid.map((s) => { const [r0, c0, r1, c1] = String(s).match(/\d+/g).map(Number); return { r0, c0, r1, c1 }; });
  const dropped = [];
  // [hwpx-cowork] 2026-12-30 예시 합계 줄의 합친 칸('합계' 두 칸)은 새 표의 그 줄도 합계 줄일 때만(engine/doc.js tableMergesLike 와 같게)
  const m = sameRows ? work._tableModel(likeKey) : null; const plain = m?.picked ? work._plainOverTotal(m, out, headerRows, totalRow) : null;
  for (const x of cells.filter((c) => (c.rowSpan > 1 || c.colSpan > 1) && !plain?.(c) && c.row + c.rowSpan <= rows.length && (sameRows || c.row + c.rowSpan <= headerRows))) {
    const r1 = x.row + x.rowSpan - 1; const c1 = x.col + x.colSpan - 1;
    // 같은 범위면 본보기대로 합친다(덮이는 자리의 되풀이 글 비우기 포함 — 뒤의 같은 AI 병합은 할 일이 없다)
    const same = want.some((w) => w.r0 === x.row && w.c0 === x.col && w.r1 === r1 && w.c1 === c1);
    if (!same && want.some((w) => w.r0 <= r1 && x.row <= w.r1 && w.c0 <= c1 && x.col <= w.c1)) { dropped.push(`r${x.row}c${x.col}:r${r1}c${c1}`); continue; }
    let ok = true;
    for (let r = x.row; r < x.row + x.rowSpan; r++) for (let c = x.col; c < x.col + x.colSpan; c++) if ((r !== x.row || c !== x.col) && text(r, c) && text(r, c) !== text(x.row, x.col)) ok = false;
    if (!ok) continue;
    // 덮이는 자리에 위 칸과 같은 글을 되풀이해 적었으면(시간대 줄마다 같은 시각) 비운다 — 합친 칸에 글이 겹치지 않게
    for (let r = x.row; r < x.row + x.rowSpan; r++) for (let c = x.col; c < x.col + x.colSpan; c++) if (r !== x.row || c !== x.col) out[r][c] = '';
    ops.push({ op: 'merge', range: { row_from: x.row, row_to: x.row + x.rowSpan - 1, col_from: x.col, col_to: x.col + x.colSpan - 1 } });
  }
  return { rows: out, ops, dropped };
}

// [hwpx-cowork] 2026-12-11 본보기 표 만들기 결과(표 문단만 남긴 작은 원본)를 원본 내용 열쇠·본보기 표·rows·머리행·캡션으로 기억한다(사용자 지시 — 표마다 예시 전체를
// 저장했다 다시 읽지 않는다). 30쪽 공고문 dry_run 에서 본보기 표 12개를 영수증 미리 보기·제안 만들기 검사·반영 흉내마다 예시 전체 사본(1.8MB)을 만들어 지었다(표 하나 40ms 남짓 × 36).
// 기억하는 것은 글(머리·구역 글)과 자료 목록이고, 쓸 때마다 새 문서 객체로 세운다 — 넣기(insertDocumentAfter)가 원본을 고쳐도(변경 수락·메모 지움) 기억은 그대로.
// 결과는 예전과 같다(같은 원본 내용·같은 값 → 같은 표 — 새 표 id 는 넣을 때 받는 문서에서 다시 매겨진다, 시험 tests/master_cache.test.mjs)
// 메모리: 같은 원본의 결과들은 원본 사본의 자료 목록(머리·구역 바이트·그림 — 수 MB)과 머리 글을 함께 쓴다(bases — 결과가 그 자료를 고치지 않았을 때만).
// 결과마다 따로 드는 것은 표 문단만 남긴 구역 글과 바뀐 머리 글뿐이라 그 크기로 센다(바탕 몫은 bases 가 센다)
const products = new BoundedMemo('tableLike', { entries: 128, chars: 48 << 20 });
const bases = new BoundedMemo('tableLikeBase', { entries: 8, chars: 96 << 20 });

/** 원본 사본의 자료 목록(예전: containerFromBytesSync(docBytesSync(source)) — 같은 자료를 ZIP 으로 묶었다 푼 것, 묶음 차례(mimetype 먼저)도 같게) */
function baseOf(source, key) {
  const hit = key ? bases.get(key) : null; if (hit) return hit;
  const c = cloneContainerSync(source);
  const order = ['mimetype', ...c.order.filter((n) => n !== 'mimetype')].filter((n) => c.files.get(n) != null);
  const b = { files: new Map(order.map((n) => [n, c.files.get(n)])), order, headerXml: null };
  if (key) { let n = 0; for (const x of b.files.values()) n += x.length; bases.set(key, b, n); }
  return b;
}

/** 원본 사본에서 본보기 표를 만들고 표 문단만 남긴 작은 원본(예전과 같은 차례 — 사본은 저장했다 다시 읽은 것과 같은 내용) */
function makeProduct(source, base, likeKey, rows, headerRows, caption, avoid = [], totalRow = null) {
  const work = new source.constructor(new HwpxContainer(new Map(base.files), [...base.order]));
  const rev = work.container.revision;
  if (base.headerXml === null) base.headerXml = work.header.xml;
  const ws = work.sections[Number(/^s(\d+)/.exec(likeKey)?.[1] ?? 0)];
  const wsi = work.sections.indexOf(ws);
  const geo = sameGridGeometry(work, likeKey, rows, headerRows, avoid, totalRow);
  const made0 = work.insertTableAfter(wsi, ws.bodyParas.length - 1, { rows: geo?.rows || rows, headerRows, caption, like: likeKey, totalRow });
  if (typeof work.changes === 'function' && work.changes().length) work.acceptAll();
  if (geo?.ops.length) work.editTable(made0.tableKey, geo.ops);
  const s = work.sections[wsi]; const p = s.bodyParas.at(-1);
  const tableParaXml = s.xml.slice(p.start, p.end);
  // [hwpx-cowork] 2026-12-03 대기 제안의 영수증은 삽입한 표를 가리켜야 한다. 그 자리의 기존 표도 삽입 뒤 새 주소를 받는다.
  for (const [i, sec] of work.sections.entries()) {
    const first = sec.bodyParas[0];
    sec.load(sec.xml.slice(0, first.start) + bareFirstParagraph(sec.xml.slice(first.start, first.end)) + (i === wsi ? tableParaXml : '') + sec.xml.slice(sec.bodyParas.at(-1).end));
  }
  return { work, sameFiles: work.container.revision === rev, dropped: geo?.dropped || [] };
}
/** 기억할 글·자료(문서 객체가 아니라 — 쓸 때마다 새로 세운다). → [기억, 따로 드는 크기] */
function snapshotOf(work, base, sameFiles) {
  const own = work.header.xml === base.headerXml ? 0 : work.header.xml.length;
  const snap = { header: own ? work.header.xml : base.headerXml, sectionNames: [...work.sectionNames], sections: work.sections.map((s) => s.xml),
    files: sameFiles ? base.files : new Map(work.container.files), order: sameFiles ? base.order : [...work.container.order],
    normalized: work.normalized, repaired: work.repaired, Doc: work.constructor, Header: work.header.constructor };
  let size = own + snap.sections.reduce((n, x) => n + x.length, 0);
  if (!sameFiles) for (const [n, x] of snap.files) if (base.files.get(n) !== x) size += x.length;
  return [snap, size];
}
/** 기억한 글·자료 → 새 문서 객체(만든 직후의 사본과 같은 상태 — 머리·구역·자료 목록·생성 때 값) */
function docOf(snap) {
  const doc = Object.create(snap.Doc.prototype);
  doc.container = new HwpxContainer(new Map(snap.files), [...snap.order]);
  doc.header = new snap.Header(snap.header);
  doc.sectionNames = [...snap.sectionNames];
  doc.sections = snap.sections.map((x, i) => new Section(x, i));
  doc.normalized = snap.normalized; doc.repaired = snap.repaired;
  return doc;
}

/**
 * @returns 새 표 열쇠(target 의 's{si}/p{after+1}#t0' 꼴)
 */
export function insertTableLikeExternal(target, si, after, source, likeKey, rows, { headerRows = 1, caption = '', avoidMerges = [], info = null, totalRow = null } = {}) {
  // [hwpx-cowork] 2026-12-13 avoidMerges = AI 가 준 병합(본보기의 겹치는 합친 칸은 빼고 그것을 따른다 — sameGridGeometry), info.dropped = 뺀 본보기 합친 칸
  const base0 = docContentKey(source);
  let key = null;
  if (base0) { try { key = `${base0}|${JSON.stringify([String(likeKey), rows, headerRows, caption, ...(avoidMerges.length ? [avoidMerges] : []), ...(typeof totalRow === 'boolean' ? [{ totalRow }] : [])])}`; } catch { key = null; } }
  let snap = products.get(key); let work; let dropped;
  if (snap) { work = docOf(snap); dropped = snap.dropped || []; }
  else {
    const base = baseOf(source, base0);
    const made = makeProduct(source, base, likeKey, rows, headerRows, caption, avoidMerges, totalRow);
    work = made.work; dropped = made.dropped;
    if (key) { const [one, size] = snapshotOf(work, base, made.sameFiles); one.dropped = dropped; products.set(key, one, size); }
  }
  if (info) info.dropped = [...dropped];
  target.insertDocumentAfter(si, after, work, { importBinaries: true });
  return target.tables().find(t => t.ref === `s${si}/p${after + 1}`)?.key ?? null;
}
