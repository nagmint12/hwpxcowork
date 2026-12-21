// [hwpx-cowork] 2026-12-09 기관 서식 skill — 새 문단의 앞뒤 빈 문단·새 쪽을 예시에서 센 근거(engine/agency/spacing.js)에 맞춘다.
// [hwpx-cowork] 2026-12-18 대상 = 지정한 skill 의 역할 스타일(style)로 넣은 새 문단(사용자 지시 — 예전에는 writing:{role} 을 준 문단만, writing 은 없앴다).
// 문서를 읽은 뒤(server/mcp2/service.js agentEdit 의 _read 안 — 스타일 빌려쓰기 알림을 센 다음, prepareOps 전) 부른다: 이웃 빈 문단은 문서와 같은 호출의
// 넣기(같은 after 의 insert·table·figure — 낸 차례대로 놓인다)를 함께 세야 해서. 원칙(사용자 결정): 서버는 AI 의 선택을 막지 않는다 — 모자란 빈 문단만 더하고,
// 남는 빈 문단은 지우지 않으며(AI 가 준 pageBreakBefore:false 도 그대로), 근거가 갈리거나 없으면 그대로 두고 영수증 notes 로 알린다. 번호 꼴·글자 벌림은 다른 점만 알린다(④).
import { blanksAfter, blanksBefore, paragraphBox, shownNumber, shownSpread, chapterReference } from '../engine/agency/spacing.js';
import { formattingCatalogReadOnly } from '../engine/formatting.js';

const PUT_OPS = new Set(['insert', 'table', 'figure', 'chart', 'insert_document', 'skeleton']);   // [hwpx-cowork] 2026-12-10 skeleton: 같은 자리 뒤 op 는 뼈대 끝에 놓인다 — 뼈대를 한 덩어리로 센다
const BODY_REF = /^s\d+\/p\d+$/u;
const NOTE_LINES = 12;
const textOf = p => p.text ?? (Array.isArray(p.runs) ? p.runs.map(r => r?.text ?? '').join('') : '');

/** 새 문단을 넣을 그릇과 after 둘레 빈 문단 → { kind, before(after 문단까지 거꾸로 센 빈 문단), after(그 뒤 빈 문단) } | null(주소를 못 찾음 — prepareOps 가 알린다) */
function anchorOf(doc, after) {
  const s = String(after ?? '');
  let hit;
  try { hit = doc.resolve(s); } catch { return null; }
  let box = paragraphBox(doc, hit.sec, hit.p);
  // 칸이 아닌 안쪽 문단(글상자 등) 뒤 넣기는 그 본문 문단 뒤로 간다(server/mcp2/ops.js bodyOf 와 같게)
  if (!box || (box.kind === 'body' && !BODY_REF.test(s))) {
    const body = (/^s\d+\/p\d+/u.exec(s) || [s])[0];
    try { hit = doc.resolve(body); } catch { return null; }
    box = paragraphBox(doc, hit.sec, hit.p);
  }
  if (!box) return null;
  const before = blanksBefore(doc, { ...box, index: box.index + 1 });
  // after 문단 자신이 쪽 나눔이 걸린 빈 문단이면 blanksBefore 가 거기서 멈춘다(새 쪽의 빈 문단) — 그 앞은 다른 쪽이라 맨 처음이 아니다
  return { kind: box.kind, before, after: blanksAfter(doc, box) };
}

/** 같은 after 에 넣는 op 들 → 놓이는 차례의 요소(문단·개체) 목록 */
function sequences(ops) {
  const groups = new Map();
  for (const entry of ops) {
    if (!PUT_OPS.has(entry.name) || entry.op?.after == null) continue;
    const key = String(entry.op.after);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups.entries()].map(([after, entries]) => ({ after, elements: entries.flatMap(entry => {
    if (entry.name !== 'insert') return [{ entry, object: true, blank: false }];
    const list = entry.op.paragraphs?.length ? entry.op.paragraphs : [{ text: entry.op.text ?? '', ...(entry.op.style != null ? { style: entry.op.style } : {}) }];
    if (!entry.op.paragraphs?.length) entry.single = list[0];
    return list.map(p => ({ entry, p, blank: !textOf(p).trim() && !p.codes?.length }));
  }) }));
}

/** 요소 목록을 op 의 paragraphs 로 되돌린다(더한 빈 문단 포함) */
function rebuild(elements) {
  const by = new Map();
  for (const e of elements) {
    if (e.object) continue;
    if (!by.has(e.entry)) by.set(e.entry, []);
    by.get(e.entry).push(e.p);
  }
  for (const [entry, list] of by) {
    if (entry.single && list.length === 1 && list[0] === entry.single) continue;
    if (entry.single) { delete entry.op.text; }
    entry.op.paragraphs = list;
  }
}

/** 더할 빈 문단 — 예시 빈 문단의 크기·줄 간격, 스타일은 문서에 그 이름이 있을 때만 */
export function blankOf(shape, hasStyle) {
  if (!shape) return { text: '' };
  const char = shape.size_pt != null ? { sizePt: shape.size_pt } : null;
  const paragraph = shape.line_spacing ? { lineSpacing: { ...shape.line_spacing } } : null;
  const format = char || paragraph ? { ...(char ? { char } : {}), ...(paragraph ? { paragraph } : {}) } : null;
  return { text: '', ...(shape.style && hasStyle(shape.style) ? { style: shape.style } : {}), ...(format ? { format } : {}) };
}
const breakOf = p => p.format?.paragraph?.pageBreakBefore;
function setBreak(p) {
  p.format = { ...(p.format || {}), paragraph: { ...(p.format?.paragraph || {}), pageBreakBefore: true } };
}
const evid = x => `${x.label}${x.single ? ' — 근거 1건' : ''}`;

/**
 * [hwpx-cowork] 2026-12-11 같은 호출이 넣는 빈 문단의 글자 크기(pt) — format 의 크기, 없으면 스타일(이름·ID)의 크기. 모르면 null.
 * 예시의 빈 줄 높이는 다음 줄의 역할로 정해진다(○ 앞 8pt · ① 앞 4pt · ※ 앞 1pt) — 30쪽 공고문 실험에서 쓰는 AI 가 8pt 빈 줄 하나로 모두 채워 쪽이 늘었다
 */
function blankSizer(doc) {
  let cat = null;
  return (e) => {
    const f = e.p?.format?.char?.sizePt;
    if (f != null) return f;
    const name = e.p?.style ?? e.entry?.op?.style;
    if (name == null) return null;
    cat ??= formattingCatalogReadOnly(doc);
    const s = cat.styles.find(x => x.name === String(name)) ?? cat.styles.find(x => String(x.id) === String(name));
    if (!s) return null;
    return cat.charProperties?.find(c => String(c.id) === String(s.charPrId))?.props?.sizePt ?? null;
  };
}
/** 바로 앞 빈 문단(같은 호출이 넣는 것, 서버가 더한 것 빼고)의 크기가 역할의 근거와 다르면 알림 글 | null */
function blankSizeDiff(E, i, req, sizeOf) {
  const want = req?.agree ? req.size : null;
  if (!want?.agree || i < 1 || !E[i - 1].blank || E[i - 1].object || E[i - 1].added) return null;
  const got = sizeOf(E[i - 1]);
  if (got == null || Math.abs(got - want.size_pt) < 0.05) return null;
  return `앞 빈 문단 크기 ${want.size_pt}pt(${want.count}/${want.observations}) · 이번 ${got}pt — 빈 줄은 {text:'', format:{char:{sizePt:${want.size_pt}}}} 또는 그 크기의 빈 줄 스타일로`;
}

/** 알림 줄 묶기: 같은 op·역할·문구는 한 줄(문단 n개), 줄 수는 NOTE_LINES 안 */
function noteLines(rows) {
  const groups = new Map();
  for (const r of rows) {
    const body = r.text;
    if (!body) continue;
    const key = `${r.op}\u0000${r.role}\u0000${body}`;
    if (groups.has(key)) groups.get(key).n++;
    else groups.set(key, { ...r, n: 1 });
  }
  const list = [...groups.values()];
  const shown = list.length > NOTE_LINES ? list.slice(0, NOTE_LINES - 1) : list;
  const out = shown.map(g => ({ op: g.op, note: `ops[${g.op}] 참고(서식 「${g.role}」${g.n > 1 ? `, 문단 ${g.n}개` : ''}): ${g.text}` }));
  if (list.length > shown.length) {
    const rest = list.slice(shown.length);
    out.push({ op: rest[0].op, note: `ops[${rest.map(g => g.op).filter((v, i, a) => a.indexOf(v) === i).join('·')}] 참고: 같은 꼴 알림 ${rest.length}줄을 줄였습니다` });
  }
  return out;
}

/**
 * 역할 스타일로 넣은 새 문단의 간격을 맞추고(빈 문단 더하기·쪽 나눔 — 2026-12-18 부터 writing 없이), 번호 꼴·글자 벌림은 견준다. ops 의 insert paragraphs 를 고친다.
 * plan = resolveWritingOps 의 { plans(늘 빈 Map — 예전 writing 꼴), check }, hasStyle(name) = 문서에 그 스타일 이름이 있는가 → notes [{op, note}]
 */
export function layoutWritingOps(doc, ops, { plans, check }, { hasStyle = () => false } = {}) {
  const rows = [];
  const info = new Map(); // 계획이 있는 문단 객체 → { applied:[], other:[] }
  const rowOf = p => { if (!info.has(p)) info.set(p, { applied: [], other: [] }); return info.get(p); };
  const checked = [];
  const autoPlans = new Map();   // [hwpx-cowork] 2026-12-18 역할 스타일 문단 → 계획(위 plans 와 같은 꼴)
  const sizeOf = blankSizer(doc);
  for (const seq of plans.size || check ? sequences(ops) : []) {
    const anchor = anchorOf(doc, seq.after);
    if (!anchor) continue;
    const E = seq.elements;
    for (const e of E) e.plan = e.object ? null : plans.get(e.p) ?? null;
    // [hwpx-cowork] 2026-12-18 역할 스타일로 넣은 글 문단 = 그 역할의 새 쪽·앞뒤 빈 줄을 기본으로(사용자 지시 — writing:{role} 대신). 글을 바꾸는 관례(번호 꼴·글자 벌림)는
    // 아래 ④ 가 다른 점만 알린다. AI 가 pageBreakBefore:false 를 주면 그대로 두고, 있는 빈 문단은 지우지 않는다(모자란 만큼만 더한다 — 예전 writing 과 같은 길)
    // [hwpx-cowork] 2026-12-19 L1 N6 — 빈 문단을 직접 든 insert 는 쓴 쪽이 간격을 정한 것이다(문서 틀의 예시 답변이 그렇다 — 예시의 빈 문단·쪽 나눔을 그대로 싣는다).
    // 그 op 의 문단에는 기본 새 쪽·앞뒤 빈 문단을 더하지 않는다(빈 줄 크기 알림 ④ 는 그대로): 역할의 근거(skill 의 표본 문단)는 예시의 모든 자리를 세지 않아(03 「□ 묶음 머리」 12/12 인데
    // 예시에는 앞 빈 줄 없는 □ 가 있다) 예시 답변을 그대로 내도 예시에 없는 빈 문단·쪽 나눔이 더해졌다(기관 서식 샘플 03·17·19·22·25·28·30). 빈 문단 없이 글만 쓴 insert 는 예전대로 서버가 맞춘다
    // region 표지(server/agency-frame.js markRegion — 문서 틀 예시 답변의 op)가 있는 op 도 같다: 빈 문단이 없는 자리는 예시에 빈 문단이 없는 자리다(16 「붙임 머리」·17 신청서 머리의 쪽 나눔)
    const explicit = (entry) => entry.name === 'insert' && (entry.region != null || (Array.isArray(entry.op.paragraphs) && entry.op.paragraphs.some((q) => !textOf(q).trim() && !q.codes?.length)));
    if (check) for (const e of E) {
      if (e.object || e.blank || e.plan) continue;
      const role = check.roleOf(e.p.style ?? e.entry.op.style);
      if (!role) continue;
      // 근거가 일치하는 항목만 — 예시마다 갈린 항목은 알리지도 않는다(넣은 역할 문단마다 같은 알림이 되풀이되지 않게)
      const sure = x => (x?.agree ? x : null);
      e.plan = { index: e.entry.index, role: role.name, phrases: [], page: sure(role.exp.page), blankBefore: sure(role.exp.blankBefore), blankAfter: sure(role.exp.blankAfter), auto: true, ...(explicit(e.entry) ? { explicit: true } : {}) };
      autoPlans.set(e.p, e.plan);
    }
    // 이 문단이 구역(그릇)의 첫 글 문단이 되는가 — 앞이 모두 빈 문단이고 문서 쪽도 맨 처음까지 빈 문단·조판 부호뿐
    const firstInBox = i => anchor.before.edge && E.slice(0, i).every(x => x.blank);
    // ① 새 쪽
    for (let i = 0; i < E.length; i++) {
      const e = E[i]; const page = e.plan?.page;
      if (!page || e.plan.explicit) continue;   // [hwpx-cowork] 2026-12-19 N6 — 빈 문단을 직접 든 op(위)
      const r = rowOf(e.p);
      if (!page.agree) { r.other.push(`새 쪽 — 예시마다 다릅니다(${page.split}), 그대로 두었습니다`); continue; }
      if (!page.want) continue;
      const given = breakOf(e.p);
      if (given === true) { e.selfBreak = true; continue; }
      if (given === false) { r.other.push(`앞 쪽 나눔(${evid(page)}) — 준 값(pageBreakBefore:false)을 그대로 두었습니다`); continue; }
      if (anchor.kind !== 'body') { if (!e.plan.auto) r.other.push(`앞 쪽 나눔(${evid(page)}) — 표 칸 안이라 넣지 않았습니다`); continue; }
      if (firstInBox(i)) { if (!e.plan.auto) r.other.push(`앞 쪽 나눔(${evid(page)}) — 구역 첫 문단이라 넣지 않았습니다`); continue; }
      if (page.placement === 'blank') e.blankBreak = page;
      else { setBreak(e.p); e.selfBreak = true; r.applied.push(`앞 쪽 나눔(${evid(page)})`); }
      if (page.section) r.other.push(`예시 ${page.section}건은 구역 시작으로 새 쪽 — 쪽 나눔으로 넣었습니다`);
      if (page.fill) r.other.push(`예시 ${page.fill}건은 빈 문단을 채워 새 쪽으로 넘겼다 — 빈 문단 대신 쪽 나눔으로 넣었습니다`);
    }
    // ② 앞뒤 빈 문단 — 글 문단(빈 문단 아닌 것) 사이 틈마다: 필요한 수 = max(왼쪽의 뒤 빈 문단, 오른쪽의 앞 빈 문단), 모자란 만큼만 더한다
    const solids = E.filter(e => !e.blank);
    for (let g = 0; g <= solids.length; g++) {
      const left = g ? solids[g - 1] : null, right = g < solids.length ? solids[g] : null;
      const li = left ? E.indexOf(left) : -1, ri = right ? E.indexOf(right) : E.length;
      const existing = (ri - li - 1) + (left ? 0 : anchor.before.count) + (right ? 0 : anchor.after.count);
      const atStart = !left && anchor.before.edge;
      const want = [];
      // 그릇 끝: 본문은 더한다(새 문서를 앞에서부터 차례로 쓸 때 다음 호출의 글이 그 뒤에 온다), 표 칸 끝은 칸의 경계라 더하지 않는다(배울 때도 세지 않은 자리)
      const atCellEnd = !right && anchor.after.edge && anchor.kind === 'cell';
      // [hwpx-cowork] 2026-12-19 근거 1건 빈 줄(2차 작성 평가 — 11 개정 지시문 사이·13 「전문을 싣는 항」 뒤·15 「가.」「나.」 사이에 예시에 없는 빈 줄):
      //  · 근거 1건(예시에 그 역할 문단이 하나)의 뒤 빈 문단은 대개 다음 영역 앞의 빈 줄이다(13: 표본 뒤 빈 줄 = 「부칙」 앞) — 기본으로 더하지 않는다.
      //    다음 문단이 그 자리에 빈 줄을 두는 역할이면 그 역할의 앞 빈 문단(아래 rb)이 더한다. 20건에서 근거 1건 뒤 빈 줄 3번 모두 결함, 앞 빈 줄 4번 모두 예시와 같았다
      //  · 같은 역할 문단이 이어지는 틈은 근거 1건의 앞 빈 문단도 더하지 않는다(무리의 처음에서 본 것 — 같은 역할끼리의 사이는 모른다)
      //  근거가 둘 넘게 일치하면(예시도 그 역할마다 같은 빈 줄) 그대로 더한다
      const sameRole = !!(left?.plan?.auto && right?.plan?.auto && left.plan.role === right.plan.role);
      // [hwpx-cowork] 2026-12-19 N6 — 빈 문단을 직접 든 op 의 문단 쪽 근거는 쓰지 않는다(위 explicit)
      const lb = atCellEnd || left?.plan?.explicit || (left?.plan?.auto && left.plan.blankAfter?.single) ? null : left?.plan?.blankAfter;
      const rb = right?.plan?.explicit || (sameRole && right.plan.blankBefore?.single) ? null : right?.plan?.blankBefore;
      if (lb) { if (lb.agree) want.push({ side: '뒤', req: lb, e: left }); else rowOf(left.p).other.push(`뒤 빈 문단 — 예시마다 다릅니다(${lb.split}), 그대로 두었습니다`); }
      if (rb && !right.selfBreak && !atStart) { if (rb.agree) want.push({ side: '앞', req: rb, e: right }); else rowOf(right.p).other.push(`앞 빈 문단 — 예시마다 다릅니다(${rb.split}), 그대로 두었습니다`); }
      if (want.length) {
        const bind = want.reduce((a, b) => (b.req.n > a.req.n ? b : a));
        const r = rowOf(bind.e.p);
        const need = bind.req.n - existing;
        if (need > 0) {
          // 더할 자리: 왼쪽이 넣기 문단이면 그 op 의 그 문단 바로 뒤, 아니면 오른쪽 넣기 문단 바로 앞(같은 op 안이라 차례가 지켜진다)
          const host = left && !left.object ? left : right && !right.object ? right : null;
          if (host) {
            const added = Array.from({ length: need }, () => ({ entry: host.entry, p: blankOf(bind.req.shape, hasStyle), blank: true, added: true }));
            E.splice(host === left ? li + 1 : ri, 0, ...added);
            const shape = bind.req.shapeText ? `, ${bind.req.shapeText}` : '';
            r.applied.push(`${bind.side} 빈 문단 ${bind.req.n}개(${evid(bind.req)}, ${need}개 더함${shape})`);
            continue;
          }
          r.other.push(`${bind.side} 빈 문단 ${bind.req.n}개(${evid(bind.req)}) — 개체 사이라 더하지 못했습니다`);
        } else if (need < 0) r.other.push(`${bind.side} 빈 문단 ${bind.req.n}개(${evid(bind.req)}) · 이번 ${existing}개(있는 빈 문단은 그대로)`);   // [hwpx-cowork] 2026-12-11 레인 W: 짧게 — 손으로 넣은 빈 문단도 그대로 둔다(빈 줄을 넣는 길은 자유)
      }
    }
    // ③ 빈 문단에서 나뉘는 새 쪽(예시가 빈 문단에 쪽 나눔을 걸었다): 그 앞 틈의 첫 새 빈 문단에, 없으면 문단 자신에
    for (let i = 0; i < E.length; i++) {
      const e = E[i]; const page = e.blankBreak;
      if (!page) continue;
      let k = i - 1; let first = null;
      while (k >= 0 && E[k].blank) { if (breakOf(E[k].p) == null) first = E[k]; k--; }
      const target = first ? first.p : e.p;
      setBreak(target);
      rowOf(e.p).applied.push(`앞 쪽 나눔(${evid(page)}${target === e.p ? '' : ', 앞 빈 문단에서'})`);
    }
    // ④ 앞 빈 문단의 크기(같은 호출이 넣은 빈 문단) — 근거와 다르면 알린다(바꾸지 않는다 — AI 가 고른 빈 줄)
    for (let i = 0; i < E.length; i++) {
      const e = E[i];
      if (!e.plan || e.selfBreak) continue;
      const d = blankSizeDiff(E, i, e.plan.blankBefore, sizeOf);
      if (d) rowOf(e.p).other.push(`${d} — 그대로 두었습니다`);
    }
    rebuild(E);
    if (check) checked.push({ anchor, E });
  }
  for (const [p, plan] of [...plans, ...autoPlans]) {
    const r = info.get(p) || { applied: [], other: [] };
    if (plan.auto && !r.applied.length && !r.other.length) continue;   // 맞출 것이 없던 역할 문단은 알리지 않는다
    const text = [r.applied.length ? `${r.applied.join('·')} 적용` : '', ...plan.phrases, ...r.other].filter(Boolean).join(' · ');
    rows.push({ op: plan.index, role: plan.role, text });
  }
  rows.sort((a, b) => a.op - b.op);
  // ④ 역할 스타일로 넣은 문단의 글 관례 — 번호 꼴·글자 벌림이 예시와 다르면 알린다(글은 AI 가 쓴다 — 서버가 바꾸지 않는다, 근거가 일치할 때만).
  // 새 쪽·앞뒤 빈 줄은 위 ①~③ 이 이미 맞췄다(2026-12-18 — 예전에는 writing 이 없으면 다른 점만 알렸다)
  const checks = [];
  for (const { E } of checked) {
    for (const e of E) {
      if (e.object || e.blank || !e.plan?.auto) continue;
      const role = check.roleOf(e.p.style ?? e.entry.op.style);
      if (!role) continue;
      const { exp } = role;
      const diffs = [];
      const text = textOf(e.p);
      const n = exp.number(text);
      // [hwpx-cowork] 2026-12-19 조·항을 글 속에서 가리키는 문구('제7조 중 …')는 번호 제목이 아니다 — 알리지 않는다(engine/agency/spacing.js chapterReference)
      if (n?.agree && n.value.shape !== n.head.shape && !chapterReference(text)) diffs.push(`번호 꼴 '${shownNumber(n.value)}'(${evid(n)}) · 이번 '${shownNumber(n.head)}'`);
      const sp = exp.spread(text);
      if (sp?.agree && sp.value.gap !== sp.cand.gap) diffs.push(`글자 벌림 '${shownSpread(sp.value)}'(${evid(sp)}) · 이번 '${shownSpread(sp.cand)}'`);
      if (diffs.length) checks.push({ op: e.entry.index, role: role.name, text: `${diffs.join(' · ')} — 글을 예시 꼴로 고쳐 쓴다(서버는 글을 바꾸지 않는다)` });
    }
  }
  return noteLines([...rows, ...checks]);
}
