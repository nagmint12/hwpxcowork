// [hwpx-cowork] 2026-12-10 용지·여백을 바꾼 구역의 표·그림을 본문 폭에 맞춘다(fit — docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1-4, 설계 docs/MCP_REDESIGN_2026-11-16.md §39.1).
// 걸음(§2.3): 첨부 양식(19×26cm, 본문 130mm)에 맞춰 용지를 바꾸니 A4 본문 폭(150mm 넘는)의 표가 오른쪽 여백 밖으로 넘쳤다.
//  · 표(본문 문단의 표 — 칸 안 표는 바깥 표를 따라 줄지 않으므로 대상이 아니다): 표 폭 + 바깥 좌우 여백이 본문 폭을 넘으면 칸 너비 비율 그대로 본문 폭으로
//    (engine/table-edit.js 의 table op width_mm — 칸 너비는 비율대로). 칸 글은 장평을 같은 비율로 줄여(50% 아래로는 내리지 않음) 줄 바꿈을 그대로 둔다 —
//    한 줄이던 칸 글이 두 줄로 바뀌지 않게(사용자 결정 2026-12-10). 셈은 표준서식 변환(skill/hwpx-standard-report/scripts/hwpx_restyle.py)의 '표를 줄여 넣을 때
//    장평도 같은 비율로'와 같다: 새 장평 = ⌊지금 장평 × 줄인 비율⌋ — 글자 모양마다.
//  · 그림(본문 문단의 그림): 폭이 본문 폭을 넘으면 가로세로 비율 그대로 본문 폭으로(보이는 크기·개체 크기·회전 중심·배율 — replacePicture 와 같은 속성).
// 범위(검토 2026-12-10 — 사용자 '표 폭 맞추기 기본 켬'을 지키되 좁힘):
//  · 본문 흐름 안 개체만: 글자처럼 취급, 또는 글 뒤·글 앞이 아니면서 쪽·종이 기준이 아닌 것. 묶음(hp:container) 안 그림·칸·글상자 안 개체는 건너뛴다
//    (표지 배경·objects_to_body background:'behind' 그림이 찌그러졌다) — 건너뛴 수는 영수증 skipped
//  · 그 op 로 본문 폭이 실제로 줄었을 때만, 그 전 본문 안에 들던 개체가 이번 바꿈으로 넘치게 된 것만. 원래부터 넘치던 개체는 그대로(영수증 kept = 원래 넘침)
//  · 장평은 글자 모양마다 같은 비율로(섞인 모양 그대로, 하한 50 — 하한에 걸리면 영수증 floor)
// 돌려주는 것 = { items: [{kind, at, section, from_mm, to_mm, ratio?}], kept, skipped, floor }.
import { sectionTextWidth } from './table.js';
import { formattingCatalogReadOnly, charVariant, characterShapeEdits } from './formatting.js';
import { scanPictures, MM } from './picture.js';
import { Section } from './section.js';
import { applyEdits } from './doc.js';
import { captionIn, captionLastWidth } from './caption-place.js';

const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const attrOf = (tag, k) => (new RegExp(`\\b${k}="(-?\\d+)"`).exec(tag || '') || [])[1];
const strAttr = (tag, k) => (new RegExp(`\\b${k}="([^"]*)"`).exec(tag || '') || [])[1];
const mm = (hu) => Math.round((hu / MM) * 10) / 10;
const s5 = (x) => String(Number(x.toFixed(5)));
const SLACK = 10;   // HWPUNIT — 반올림 차이

/** 본문 흐름 안 개체인가: 글자처럼 취급이거나, 글 뒤·글 앞이 아니고 쪽·종이 기준이 아닌 것 */
export function inBodyFlow(openTag, posTag) {
  if (strAttr(posTag, 'treatAsChar') === '1') return true;
  if (/^(BEHIND_TEXT|IN_FRONT_OF_TEXT)$/.test(strAttr(openTag, 'textWrap') || '')) return false;
  return !['vertRelTo', 'horzRelTo'].some((k) => /^(PAGE|PAPER)$/.test(strAttr(posTag, k) || ''));
}

/** 그림이 묶음(hp:container) 안인가 — 주인 문단 시작부터 그림까지 열린 묶음이 남았는가 */
function inGroup(xml, from, at) {
  const part = xml.slice(from, at);
  return (part.match(/<hp:container\b/g) || []).length > (part.match(/<\/hp:container>/g) || []).length;
}

/** 칸 문단들의 글자 모양 장평을 모양마다 같은 비율로 줄인다 → { pairs:Set('100→85'), floor } */
function scaleRatios(doc, refs, shrink, ratios) {
  const header = new doc.header.constructor(doc.header.xml);
  const variants = new Map(); const pairs = new Set(); let floor = false;
  const newId = (id) => {
    if (variants.has(id)) return variants.get(id);
    const r = ratios.get(String(id)) ?? 100;
    const want = Math.floor(r * shrink);
    if (want < 50) floor = true;
    const to = Math.max(50, want);
    const v = to === r ? String(id) : charVariant(header, String(id), { ratioPct: to });
    if (to !== r) pairs.add(`${r}→${to}%`);
    variants.set(id, v); return v;
  };
  const bySec = new Map();
  for (const ref of refs) { const { sec, p } = doc.resolve(ref); if (!bySec.has(sec)) bySec.set(sec, []); bySec.get(sec).push(p); }
  for (const [sec, ps] of bySec) {
    const edits = [];
    for (const p of ps) {
      const fc = Section.visibleChars(p, 'final');
      if (!fc.some((c) => c.ch.trim())) continue;
      const desired = fc.map((c) => newId(String(c.run?.charPr ?? '0')));
      const mine = characterShapeEdits(sec, p, desired);
      if (!mine.length) continue;
      for (const e of mine) edits.push({ start: e.start, end: e.end ?? e.start, insert: e.text });
      for (const ls of Section.linesegs(p)) edits.push({ start: ls.start, end: ls.end, insert: '' });
    }
    if (edits.length) sec.load(applyEdits(sec.xml, edits));
  }
  doc.header.xml = header.xml;
  return { pairs, floor };
}

function fitTables(doc, si, { before, after, skip }, out, tally) {
  const sec = doc.sections[si];
  const wide = [];
  for (const t of doc._tableIndex(sec).tables) {
    if (t.hidden || t.owner.parent) continue;
    if (skip?.has(t.owner.body)) continue;   // [hwpx-cowork] 2026-12-21 쪽 설정과 함께 들어온 예시 개체(engine/page-layout.js markFit own)
    const open = sec.xml.slice(t.start, t.openEnd);
    if (!inBodyFlow(open, t.parts['hp:pos'])) { tally.skipped++; continue; }
    const w = int(attrOf(t.parts['hp:sz'], 'width'));
    const om = int(attrOf(t.parts['hp:outMargin'], 'left')) + int(attrOf(t.parts['hp:outMargin'], 'right'));
    const room = after - om;
    if (w <= 0 || w <= room + SLACK || room < 10 * MM) continue;
    if (w > before - om + SLACK) { tally.kept++; continue; }   // 원래부터 넘치던 표
    wide.push({ key: t.key, w, room, refs: t.cells.flatMap((c) => c.paras.map((p) => p.ref)) });
  }
  if (!wide.length) return;
  const ratios = new Map(formattingCatalogReadOnly(doc).charProperties.map((c) => [String(c.id), c.props?.ratioPct ?? 100]));
  // 칸 글 장평을 먼저(표 폭을 바꾸면 구역을 다시 읽는다 — 칸 문단 주소는 그대로다)
  for (const t of wide) {
    const r = scaleRatios(doc, t.refs, t.room / t.w, ratios);
    if (r.floor) tally.floor = true;
    doc.editTable(t.key, [{ op: 'table', width_mm: t.room / MM }]);
    out.push({ kind: 'table', at: t.key, section: si, from_mm: mm(t.w), to_mm: mm(t.room), ...(r.pairs.size ? { ratio: [...r.pairs].join('·') } : {}), ...(r.floor ? { floor: true } : {}) });
  }
}

function fitFigures(doc, si, { before, after, skip }, out, tally) {
  const sec = doc.sections[si];
  const edits = [];
  for (const pic of scanPictures(sec)) {
    if (!pic.owner || pic.owner.parent || !pic.body || doc._hiddenPicture(pic)) continue;
    if (skip?.has(pic.owner.body)) continue;   // [hwpx-cowork] 2026-12-21 쪽 설정과 함께 들어온 예시 개체(engine/page-layout.js markFit own)
    const posTag = (/<hp:pos\b[^>]*\/>/.exec(pic.head) || [''])[0];
    if (inGroup(sec.xml, pic.owner.start, pic.start) || !inBodyFlow(pic.open, posTag)) { tally.skipped++; continue; }
    const cur = /<hp:curSz width="(\d+)" height="(\d+)"/.exec(pic.head);
    const w = cur ? Number(cur[1]) : 0, h = cur ? Number(cur[2]) : 0;
    const omTag = (/<hp:outMargin\b[^>]*\/>/.exec(pic.head) || [''])[0];
    const om = int(attrOf(omTag, 'left')) + int(attrOf(omTag, 'right'));
    const room = after - om;
    if (!(w > 0 && h > 0) || w <= room + SLACK || room < 10 * MM) continue;
    if (w > before - om + SLACK) { tally.kept++; continue; }   // 원래부터 넘치던 그림
    const nw = room, nh = Math.max(1, Math.round((h * nw) / w));
    const org = /<hp:orgSz width="(\d+)" height="(\d+)"/.exec(pic.head);
    let head = pic.head.replace(/<hp:curSz\b[^>]*\/>/, `<hp:curSz width="${nw}" height="${nh}"/>`)
      .replace(/<hp:rotationInfo\b[^>]*\/>/, (t) => t.replace(/\bcenterX="\d+"/, `centerX="${Math.floor(nw / 2)}"`).replace(/\bcenterY="\d+"/, `centerY="${Math.floor(nh / 2)}"`))
      .replace(/<hp:sz\b[^>]*\/>/, (t) => t.replace(/\bwidth="\d+"/, `width="${nw}"`).replace(/\bheight="\d+"/, `height="${nh}"`));
    if (org && Number(org[1]) > 0 && Number(org[2]) > 0) head = head.replace(/<hc:scaMatrix\b[^>]*\/>/, (t) => t.replace(/\be1="[^"]*"/, `e1="${s5(nw / Number(org[1]))}"`).replace(/\be5="[^"]*"/, `e5="${s5(nh / Number(org[2]))}"`));
    let tail = sec.xml.slice(pic.start + pic.head.length, pic.end);
    const cap = captionIn(tail);
    if (cap) tail = tail.replace(cap.tag, /\slastWidth="/.test(cap.tag) ? cap.tag.replace(/(\slastWidth=")[^"]*"/, `$1${captionLastWidth(cap.placement.side, nw, cap.placement.width)}"`) : cap.tag);
    edits.push({ start: pic.start, end: pic.end, insert: head + tail });
    out.push({ kind: 'figure', at: pic.owner.ref, section: si, from_mm: mm(w), to_mm: mm(nw) });
  }
  if (edits.length) sec.load(applyEdits(sec.xml, edits));
}

/**
 * targets = [{ section, before, skip? }] — 쪽 설정을 바꾼 구역과 바꾸기 전 본문 폭(HWPUNIT). 본문 폭이 줄지 않은 구역은 건너뛴다.
 * skip = 맞추지 않을 본문 문단 번호(Set — 쪽 설정과 함께 들어온 예시 개체, 2026-12-21)
 * → { items: [{kind:'table'|'figure', at, section, from_mm, to_mm, ratio?, floor?}], kept, skipped, floor, sections: {구역: {kept, skipped}} }
 */
export function fitObjectsToBody(doc, targets) {
  const items = []; const all = { kept: 0, skipped: 0, floor: false, sections: {} };
  const bySec = new Map();
  const skips = new Map();
  for (const t of targets) { if (!bySec.has(t.section)) bySec.set(t.section, t.before); if (t.skip?.size) { const s = skips.get(t.section) || new Set(); for (const i of t.skip) s.add(i); skips.set(t.section, s); } }
  for (const si of [...bySec.keys()].sort((a, b) => a - b)) {
    const sec = doc.sections[si];
    if (!sec) continue;
    const before = bySec.get(si), after = sectionTextWidth(sec);
    if (!(after < before - SLACK)) continue;   // 본문 폭이 줄지 않았다
    const tally = { kept: 0, skipped: 0, floor: false };
    const skip = skips.get(si) || null;
    fitTables(doc, si, { before, after, skip }, items, tally);
    fitFigures(doc, si, { before, after: sectionTextWidth(doc.sections[si]), skip }, items, tally);
    all.kept += tally.kept; all.skipped += tally.skipped; all.floor ||= tally.floor;
    all.sections[si] = { kept: tally.kept, skipped: tally.skipped, floor: tally.floor };
  }
  return { items, ...all };
}

/** 영수증 줄 글(items = 그 op 의 것, extra = { kept, skipped, floor }) */
export function fitText(items, { kept = 0, skipped = 0, floor = false } = {}) {
  const t = items.filter((x) => x.kind === 'table'), f = items.filter((x) => x.kind === 'figure');
  const show = (x) => `${x.at} ${x.from_mm}→${x.to_mm}mm${x.ratio ? `(칸 글 장평 ${x.ratio})` : ''}`;
  const parts = [t.length ? `본문 폭에 맞춰 표 ${t.length}개 줄임: ${t.slice(0, 8).map(show).join(' · ')}${t.length > 8 ? ' …' : ''}` : '',
    f.length ? `그림 ${f.length}개 줄임: ${f.slice(0, 8).map(show).join(' · ')}${f.length > 8 ? ' …' : ''}` : '',
    floor ? '장평 하한(50%)이라 칸 글이 여전히 넘칠 수 있음' : '',
    kept ? `원래 넘침 ${kept}개(그대로)` : '',
    skipped ? `본문 흐름 밖 개체 ${skipped}개(배경·떠 있는·묶음 — 그대로)` : ''].filter(Boolean);
  if (!parts.length) return '';
  return parts.join(' · ') + (items.length ? ' — 그대로 두려면 같은 op 에 fit:false' : '');
}
