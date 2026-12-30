// [hwpx-cowork] 2026-12-10 새 표·그림의 개체 관례 기본값(docs/MCP_REDESIGN_2026-11-16.md §39.2 — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.2 2).
// 문서를 읽은 뒤(server/mcp2/service.js agentEdit 의 _read 안 — writing 간격 맞추기 다음, prepareOps 전) 부른다.
// 하는 일: 본문에 넣는 table·figure op 의 앞뒤 빈 문단을 다수 꼴에 맞춰 모자란 만큼만 더하고(남는 것은 지우지 않고 알린다 — server/agency-spacing.js 와 같은 원칙),
// 무엇을 따랐는지 영수증 notes 한 줄로 알린다. 더한 빈 문단은 그 개체 제안 안에 싣는다(op._objectDefaults.blanks → 표·그림 제안의 blanks —
// 반영·거절·되돌리기가 개체와 함께: server/service.js _insertObjectBlanks·_attachmentApplied·_attachmentUndoRefs). 캡션 자리·폭·배치는 엔진이 같은 다수 꼴로 정한다(engine/doc.js _tableModel·insertTableAfter — engine/object-conventions.js).
// 차례: ① 문서에 지정한 기관 서식 skill 의 관찰(manifest analysis.examples[0].object_conventions.typical) ② 문서의 다수 ③ 표준서식(엔진 기본).
// op 가 준 값(like·look·width_mm·align)은 그대로 두고 서버가 빼거나 막지 않는다.
import { objectMajority, typicalOf, usableNumberForm, placeText, formText, placementText, widthText } from '../engine/object-conventions.js';
import { blanksAfter, blanksBefore, paragraphBox } from '../engine/agency/spacing.js';
import { captionPlacement } from '../engine/caption-place.js';
import { forcedPageBreak } from '../engine/formatting.js';
import { openSkillArchive } from './skill-archive.js';

const PUT_OPS = new Set(['insert', 'table', 'figure', 'chart', 'insert_document', 'skeleton']);   // skeleton: 같은 자리 뒤 op 는 뼈대 끝에 놓인다(검토 11)
const BODY_REF = /^s\d+\/p\d+$/u;
const KO = { table: '표', figure: '그림' };
const textOf = (p) => p.text ?? (Array.isArray(p.runs) ? p.runs.map((r) => r?.text ?? '').join('') : '');

/**
 * 문서에 지정한 기관 서식 skill 의 개체 관례 → { name, table, figure } | null(지정 없음·옛 묶음 — 관찰이 없으면 조용히 문서 다수로)
 * assignedAid(): 지정된 skill 첨부 aid, skillName(): 그 skill 의 이름(없으면 첨부 파일 이름)
 */
export async function skillObjectDefaults(service, id, user, { assignedAid = () => null, skillName = () => null } = {}) {
  let aid = null;
  try { aid = assignedAid() ?? null; } catch { aid = null; }
  if (aid == null) return null;
  try {
    service.assertDocRead(id, user);
    const { bytes, entry } = await service.getAttachment(id, String(aid));
    if (!/\.skill$/iu.test(entry.name)) return null;
    const archive = await openSkillArchive(bytes, { bounded: true });
    const manifest = JSON.parse((await archive.read('agency/manifest.json')).text);
    if (manifest?.kind !== 'agency') return null;
    const typical = manifest.analysis?.examples?.[0]?.object_conventions?.typical;
    if (!typical || (!typical.table && !typical.figure)) return null;
    let name = null; try { name = skillName() || null; } catch { name = null; }
    return { name: String(name || entry.name.replace(/\.skill$/iu, '')).slice(0, 60), table: typical.table || null, figure: typical.figure || null };
  } catch { return null; }
}

/** 넣을 자리(본문 문단만 — 칸 안 표·그림은 칸 고치기 길이라 여기서 다루지 않는다) → { before, after } | null */
function anchorOf(doc, after) {
  const s = String(after ?? '');
  if (!BODY_REF.test(s)) return null;
  let hit;
  try { hit = doc.resolve(s); } catch { return null; }
  const box = paragraphBox(doc, hit.sec, hit.p);
  if (!box || box.kind !== 'body') return null;
  const ba = blanksAfter(doc, box);
  const stop = box.items[box.index + 1 + ba.count];
  // 뒤가 쪽 나눔 문단이면(새 쪽 시작) 그 앞 뒤 빈 문단은 관례가 아니다 — 관찰도 세지 않는다(engine/object-conventions.js blankAround)
  return { before: blanksBefore(doc, { ...box, index: box.index + 1 }), after: { ...ba, pageEnd: !!stop && forcedPageBreak(doc, stop.ref) } };
}

/** 더할 빈 문단 — 다수 꼴의 이웃 빈 문단 모양(크기·줄 간격·스타일) */
function blankOf(shape, hasStyle) {
  if (!shape) return { text: '' };
  const char = shape.size_pt != null ? { sizePt: shape.size_pt } : null;
  const paragraph = shape.line_spacing ? { lineSpacing: { ...shape.line_spacing } } : null;
  const format = char || paragraph ? { ...(char ? { char } : {}), ...(paragraph ? { paragraph } : {}) } : null;
  return { text: '', ...(shape.style && hasStyle(shape.style) ? { style: shape.style } : {}), ...(format ? { format } : {}) };
}

/** 같은 after 에 넣는 op 들 → 놓이는 차례의 요소 목록(server/agency-spacing.js 와 같은 셈) */
function sequences(ops) {
  const groups = new Map();
  for (const entry of ops) {
    if (!PUT_OPS.has(entry.name) || entry.op?.after == null || entry.op?.replace != null) continue;
    const key = String(entry.op.after);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.entries()].map(([after, entries]) => ({ after, elements: entries.flatMap((entry) => {
    if (entry.name !== 'insert') return [{ entry, object: entry.name, blank: false }];
    const list = entry.op.paragraphs?.length ? entry.op.paragraphs : [{ text: entry.op.text ?? '', ...(entry.op.style != null ? { style: entry.op.style } : {}) }];
    return list.map((p) => ({ entry, p, blank: !textOf(p).trim() && !p.codes?.length }));
  }) }));
}

/**
 * 새 표의 캡션 자리·폭(지금 정해 반영 때까지 지킨다) → { caption?:{side,align?}, width_pct:number|null }
 * d = 따를 관례(skill 관찰 또는 문서 다수 — 항목마다 다수일 때만 값), 없으면 엔진이 지금 고르는 본보기의 캡션 자리(예전 규칙)
 */
function tableConv(doc, d) {
  let caption = d?.caption && d.caption !== 'none' ? d.caption : null;
  if (!caption) {
    try {
      const cs = doc._captionModel(doc._tableModel(null, { majority: true }));   // 반영 때 엔진이 conv 로 고르는 본보기와 같게
      const pl = cs ? captionPlacement(cs.open, /\svertAlign="([^"]*)"/.exec(cs.subList || '')?.[1]) : null;
      if (pl) caption = { side: pl.side, ...(pl.align ? { align: pl.align } : {}) };
    } catch { caption = null; }
  }
  return { ...(caption ? { caption } : {}), width_pct: d?.width_pct ?? null };
}

/**
 * 영수증에 적을 항목 — 엔진이 실제로 그렇게 만드는 것만(검토 7):
 *  - 캡션 자리: like·look 이 없는 새 표(conv.caption)·새 그림(문서 다수의 대표 또는 skill 의 conv.caption). 번호 꼴은 문서 다수의 대표를 본보기로 쓸 때만
 *  - 앞뒤 빈 문단: 늘(제안 안 blanks 로 더한다)
 *  - 배치: 문서 다수의 대표를 본보기로 쓸 때만(skill 관찰·갈린 문서는 엔진이 예전 본보기를 쓴다)
 *  - 폭(표만): 좁은 다수 폭(90% 아래)은 캡션 있는 새 표에 conv 로, 90% 이상은 대표를 본보기로 쓸 때만(예전 규칙이 대표 표 폭을 쓴다). 그림 폭은 다수를 쓰지 않는다
 * → { parts:[글], caption:boolean(캡션 자리를 적었나) }
 */
function shapeClaims(kind, d, op, { skill, form = false }) {
  const parts = [];
  const plain = !op.like && !op.look;
  const repUsed = !skill && d.agree && d.basis !== 'all';
  let caption = false;
  if (op.caption && plain && d.caption && d.caption !== 'none' && (kind === 'table' || skill || repUsed)) {
    caption = true;
    parts.push(`캡션 ${placeText(d.caption.align ? `${d.caption.side}:${d.caption.align}` : d.caption.side)}${repUsed && d.number_form && d.number_form !== 'none' ? ` ${formText(d.number_form)}` : ''}`);
  }
  // [hwpx-cowork] 2026-12-30 지정된 기관 서식의 번호 꼴 — like 가 아닌 새 표·그림의 캡션에(엔진이 앞뒤 글을 이 꼴로 짓는다)
  if (op.caption && skill && form && !op.like && usableNumberForm(d.number_form)) parts.push(`캡션 번호 ${formText(usableNumberForm(d.number_form))}`);
  if (d.blank_before != null) parts.push(`${KO[kind]} 앞 빈 문단 ${d.blank_before}`);
  if (d.blank_after != null) parts.push(`${KO[kind]} 뒤 빈 문단 ${d.blank_after}`);
  if (repUsed && plain && d.placement) parts.push(placementText(d.placement));
  if (kind === 'table' && plain && op.width_mm == null && d.width_pct != null && (d.width_pct < 90 ? !!op.caption : repUsed)) parts.push(widthText(d.width_pct));
  return { parts, caption };
}

/**
 * ops(parseOps 의 ok — 개체 op 에 셀 수 없는 칸 _objectDefaults 를 단다: conv·blanks·noted) → notes [{op, note}]
 * skill = skillObjectDefaults 결과(없으면 문서 다수), hasStyle(name) = 문서에 그 스타일이 있는가(없는 스타일의 빈 문단은 글자 크기·줄 간격만),
 * prior(after) = 같은 요청의 앞선 호출이 같은 자리에 낸 대기 제안의 꼬리 { blanks(끝의 빈 문단 수), object('table'|'figure'|null) } | null —
 * 이번 개체는 그 뒤에 놓이므로 첫 틈은 문서의 빈 문단 대신 그 꼬리로 센다(검토 10 — 다시 내면 빈 문단이 겹치던 것)
 */
export function objectDefaultsOps(doc, ops, { skill = null, hasStyle = () => true, prior = () => null } = {}) {
  const notes = [];
  const seqs = sequences(ops).filter((s) => s.elements.some((e) => e.object === 'table' || e.object === 'figure'));
  if (!seqs.length) return notes;
  const defaults = { table: null, figure: null };
  const sourceOf = {};
  for (const kind of ['table', 'figure']) {
    if (skill?.[kind]) { defaults[kind] = skill[kind]; sourceOf[kind] = `기관 서식 「${skill.name}」 예시의 ${KO[kind]} ${skill[kind].of}개`; continue; }
    defaults[kind] = typicalOf(objectMajority(doc, kind));
    sourceOf[kind] = `이 문서의 ${KO[kind]} ${defaults[kind]?.of ?? 0}개`;
  }
  const rows = new Map(); // object entry → { added:[], extra:[], blanks:{ before:[문단], after:[문단] } }
  const isObj = (e) => e && (e.object === 'table' || e.object === 'figure');
  for (const seq of seqs) {
    const anchor = anchorOf(doc, seq.after);
    if (!anchor) continue;
    let pr = null; try { pr = prior(seq.after) || null; } catch { pr = null; }
    const E = seq.elements;
    const solids = E.filter((e) => !e.blank);
    for (let g = 0; g <= solids.length; g++) {
      const left = g ? solids[g - 1] : null; const right = g < solids.length ? solids[g] : null;
      const li = left ? E.indexOf(left) : -1; const ri = right ? E.indexOf(right) : E.length;
      const before = !left && pr ? pr : null;   // 첫 틈의 왼쪽 = 앞선 호출의 대기 제안 꼬리
      const wants = [];
      const lw = isObj(left) ? defaults[left.object]?.blank_after : before?.object ? defaults[before.object]?.blank_after : null;
      const rw = isObj(right) ? defaults[right.object]?.blank_before : null;
      // 그릇 처음(앞이 모두 빈 문단이고 문서도 처음까지 빈 문단)은 앞 빈 문단을 세지 않는다(관찰도 그 자리는 세지 않았다)
      if (lw != null && !(!right && anchor.after.pageEnd)) wants.push({ e: left, side: 'after', n: lw, kind: left?.object || before.object });
      if (rw != null && !(!left && !before && anchor.before.edge)) wants.push({ e: right, side: 'before', n: rw, kind: right.object });
      if (!wants.length) continue;
      const existing = (ri - li - 1) + (left ? 0 : before ? before.blanks : anchor.before.count) + (right ? 0 : anchor.after.count);
      let bind = wants.reduce((a, b) => (b.n > a.n ? b : a));
      // 앞선 호출의 개체 뒤 빈 문단이 모자라면 이번 개체 앞에 더한다(이미 낸 제안은 고치지 않는다)
      if (!bind.e) { if (!isObj(right)) continue; bind = { ...bind, e: right, side: 'before', shapeSide: 'after' }; }
      const row = rows.get(bind.e.entry) || { added: [], extra: [], blanks: { before: [], after: [] } }; rows.set(bind.e.entry, row);
      const need = bind.n - existing;
      if (need > 0) {
        const shape = defaults[bind.kind]?.blank_shape?.[bind.shapeSide || bind.side] || null;
        // 더한 빈 문단은 그 개체 제안 안에(개체 바로 앞 = 단위 줄 앞, 바로 뒤 = 주석 뒤) — 개체와 함께 반영·거절·되돌려진다
        row.blanks[bind.side].push(...Array.from({ length: need }, () => blankOf(shape, hasStyle)));
        row.added.push(`${bind.side === 'after' ? '뒤' : '앞'} ${need}개`);
      } else if (need < 0) row.extra.push(`${bind.side === 'after' ? '뒤' : '앞'} 빈 문단 ${bind.n}개 · 이번 ${existing}개(있는 빈 문단은 그대로)`);   // [hwpx-cowork] 2026-12-11 레인 W: 짧게(실험 1~8 영수증 326번)
    }
  }
  // 문서에 이미 자동 번호 캡션이 있으면 그 번호 꼴을 잇는다(한 문서에 '[표 1]'과 '<표 -2>'가 섞이지 않게) — 기관 서식의 번호 꼴은 첫 캡션에만
  const own = {}; const numbered = (kind) => (own[kind] ??= [typicalOf(objectMajority(doc, kind))?.number_form].some((x) => x && x !== 'none'));
  // 영수증 — 개체 op 마다 한 줄. 표는 이 때 정한 캡션 자리·폭을 conv 로 엔진에 넘긴다(반영 때 같은 호출의 새 표가 다수를 바꿔도 영수증과 같게 — engine/object-conventions.js newTableFit)
  for (const seq of seqs) {
    if (!anchorOf(doc, seq.after)) continue;
    for (const e of seq.elements) {
      if (!isObj(e)) continue;
      const d = defaults[e.object]; const op = e.entry.op; const i = e.entry.index;
      const noted = !!d && (!!skill?.[e.object] || d.of >= 2);   // 개체 하나는 관례가 아니다(MAJORITY_MIN) — 예전 알림 그대로
      const row = rows.get(e.entry);
      const claim = noted ? shapeClaims(e.object, d, op, { skill: !!skill?.[e.object], form: !numbered(e.object) }) : { parts: [], caption: false };
      // 제안에 실을 것(op 에 셀 수 없는 칸으로 — server/mcp2/ops.js 가 표·그림 제안 입력에 옮긴다). conv 가 있어야 엔진이 개체 관례(다수 대표)를 쓴다 — 없으면 예전 규칙
      const od = { noted: claim.caption };   // noted: 캡션 자리를 이 줄에 적었으면 ops.js 의 '캡션 자리 =' 알림을 거듭 내지 않는다
      if (e.object === 'table' && !op.like && !op.look) od.conv = tableConv(doc, noted ? d : null);
      // 그림: 문서 다수의 대표(엔진이 반영 때 고른다) + 지정된 기관 서식 skill 이 관찰한 캡션 자리
      if (e.object === 'figure' && !op.replace) od.conv = skill?.figure && d?.caption && d.caption !== 'none' ? { caption: d.caption } : {};
      const form = op.caption && !op.like && skill?.[e.object] && !numbered(e.object) ? usableNumberForm(d?.number_form) : null;   // [hwpx-cowork] 2026-12-30 예시의 번호 꼴('<표 -#>')
      if (form && e.object === 'table') od.numberForm = form; else if (form && od.conv) od.conv.number_form = form;
      if (row?.blanks.before.length || row?.blanks.after.length) od.blanks = { before: row.blanks.before, after: row.blanks.after };
      Object.defineProperty(op, '_objectDefaults', { value: od, enumerable: false, configurable: true });
      if (!noted) continue;
      const tail = [row?.added.length ? `빈 문단 ${row.added.join('·')} 더함` : '', ...(row?.extra || [])].filter(Boolean).join(' · ');
      const what = claim.parts.join(' · ');
      let line;
      if (d.agree) line = `${sourceOf[e.object]} 가운데 ${d.count}개와 같게${what ? ` — ${what}` : ''}`;
      else if (what) line = `${sourceOf[e.object]}의 꼴이 갈립니다${d.split ? `(${d.split})` : ''} — 다수인 항목만 따름: ${what}`;
      else line = `${sourceOf[e.object]}의 꼴이 갈립니다${d.split ? `(${d.split})` : ''} — 본보기 하나를 따릅니다`;
      if (op.like) line += ` · 표 모양은 like 표${typeof op.like === 'string' ? `(${op.like})` : ''}`;
      notes.push({ op: i, note: `ops[${i}] ${e.object}: ${line}${tail ? ` (${tail})` : ''}` });
    }
  }
  return notes;
}

/**
 * agentEdit 가 넘길 문맥 — { hasStyle, prior } (server/mcp2/service.js):
 * hasStyle = 문서 스타일 이름 집합(없는 스타일의 빈 문단은 바탕글 + 글자 크기·줄 간격 — 검토 3),
 * prior(after) = 같은 요청(rid)의 대기 중인 넣기 제안 가운데 그 자리(afterRef)의 마지막 꼬리 — 이번 호출에서 거두는 제안(withdraw)은 뺀다
 */
export function objectContext(doc, meta, rid, ops) {
  const names = new Set(doc.formattingCatalog().styles.map((s) => s.name));
  const wd = ops.filter((x) => x.name === 'withdraw');
  const allGone = wd.some((x) => x.op.all);
  const gone = new Set(wd.flatMap((x) => (x.op.pids || []).map(Number)));
  const pending = rid == null || allGone ? [] : (meta?.proposals || []).filter((p) => p.rid === Number(rid) && p.status === 'pending' && !gone.has(Number(p.pid))
    && (p.type === 'insert' || p.type === 'table' || (p.type === 'figure' && !p.figure?.replace)));
  const prior = (after) => {
    const list = pending.filter((p) => p.afterRef === after).sort((a, b) => a.pid - b.pid);
    if (!list.length) return null;
    let blanks = 0; let k = list.length - 1;
    while (k >= 0 && list[k].type === 'insert' && (list[k].blank || !String(list[k].text ?? '').trim())) { blanks++; k--; }
    const last = list[k];
    if (!last || last.type === 'insert') return { blanks, object: null };
    const own = last.table || last.figure;
    return { blanks: blanks + (own?.blanks?.after?.length || 0), object: last.type === 'figure' && last.figure?.nativeChart ? null : last.type };
  };
  return { hasStyle: (n) => names.has(n), prior };
}
