// [hwpx-cowork] 2026-12-09 기관 서식 skill — writing 으로 쓴 새 문단의 앞뒤 빈 문단·새 쪽을 예시에서 센 근거(engine/agency/spacing.js)에 맞춘다.
// 문서를 읽은 뒤(server/mcp2/service.js agentEdit 의 _read 안 — 스타일 빌려쓰기 알림을 센 다음, prepareOps 전) 부른다: 이웃 빈 문단은 문서와 같은 호출의
// 넣기(같은 after 의 insert·table·figure — 낸 차례대로 놓인다)를 함께 세야 해서. 원칙(사용자 결정): 서버는 AI 의 선택을 막지 않는다 — 모자란 빈 문단만 더하고,
// 남는 빈 문단은 지우지 않으며, 근거가 갈리거나 없으면 그대로 두고 영수증 notes 로 알린다. writing 없이 역할 스타일로 넣은 문단은 다른 점만 알린다(§4).
import { blanksAfter, blanksBefore, paragraphBox, shownNumber, shownSpread } from '../engine/agency/spacing.js';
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
export function blankOf(shape, hasStyle) {   // [hwpx-cowork] 2026-12-10 server/agency-format-writing.js 도 쓴다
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
 * writing 문단의 간격을 맞추고(빈 문단 더하기·쪽 나눔), writing 없는 역할 스타일 문단을 견준다. ops 의 insert paragraphs 를 고친다.
 * plan = resolveWritingOps 의 { plans, check }, hasStyle(name) = 문서에 그 스타일 이름이 있는가 → notes [{op, note}]
 */
export function layoutWritingOps(doc, ops, { plans, check }, { hasStyle = () => false } = {}) {
  const rows = [];
  const info = new Map(); // writing 문단 객체 → { applied:[], other:[] }
  const rowOf = p => { if (!info.has(p)) info.set(p, { applied: [], other: [] }); return info.get(p); };
  const checked = [];
  const sizeOf = blankSizer(doc);
  for (const seq of plans.size || check ? sequences(ops) : []) {
    const anchor = anchorOf(doc, seq.after);
    if (!anchor) continue;
    const E = seq.elements;
    for (const e of E) e.plan = e.object ? null : plans.get(e.p) ?? null;
    // 이 문단이 구역(그릇)의 첫 글 문단이 되는가 — 앞이 모두 빈 문단이고 문서 쪽도 맨 처음까지 빈 문단·조판 부호뿐
    const firstInBox = i => anchor.before.edge && E.slice(0, i).every(x => x.blank);
    // ① 새 쪽
    for (let i = 0; i < E.length; i++) {
      const e = E[i]; const page = e.plan?.page;
      if (!page) continue;
      const r = rowOf(e.p);
      if (!page.agree) { r.other.push(`새 쪽 — 예시마다 다릅니다(${page.split}), 그대로 두었습니다`); continue; }
      if (!page.want) continue;
      const given = breakOf(e.p);
      if (given === true) { e.selfBreak = true; continue; }
      if (given === false) { r.other.push(`앞 쪽 나눔(${evid(page)}) — 준 값(pageBreakBefore:false)을 그대로 두었습니다`); continue; }
      if (anchor.kind !== 'body') { r.other.push(`앞 쪽 나눔(${evid(page)}) — 표 칸 안이라 넣지 않았습니다`); continue; }
      if (firstInBox(i)) { r.other.push(`앞 쪽 나눔(${evid(page)}) — 구역 첫 문단이라 넣지 않았습니다`); continue; }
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
      const lb = atCellEnd ? null : left?.plan?.blankAfter, rb = right?.plan?.blankBefore;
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
  for (const [p, plan] of plans) {
    const r = info.get(p) || { applied: [], other: [] };
    const text = [r.applied.length ? `${r.applied.join('·')} 적용` : '', ...plan.phrases, ...r.other].filter(Boolean).join(' · ');
    rows.push({ op: plan.index, role: plan.role, text });
  }
  rows.sort((a, b) => a.op - b.op);
  // ④ writing 없이 역할 스타일로 넣은 문단 — 다른 점만(근거가 일치할 때만), 막지 않는다
  const checks = [];
  for (const { anchor, E } of checked) {
    for (let i = 0; i < E.length; i++) {
      const e = E[i];
      if (e.object || e.blank || e.plan || plans.has(e.p)) continue;
      const role = check.roleOf(e.p.style ?? e.entry.op.style);
      if (!role) continue;
      const { exp } = role;
      const diffs = [];
      const pageOn = breakOf(e.p) === true;
      const first = anchor.before.edge && E.slice(0, i).every(x => x.blank);
      if (exp.page?.agree && anchor.kind === 'body' && !first && exp.page.want !== pageOn) diffs.push(`${exp.page.want ? '앞 쪽 나눔' : '새 쪽 아님'}(${evid(exp.page)}) · 이번 ${pageOn ? '쪽 나눔' : '없음'}`);
      let k = i - 1; while (k >= 0 && E[k].blank) k--;
      const before = (i - k - 1) + (k < 0 ? anchor.before.count : 0);
      if (exp.blankBefore?.agree && !pageOn && !(k < 0 && anchor.before.edge) && before !== exp.blankBefore.n) diffs.push(`앞 빈 문단 ${exp.blankBefore.n}개(${evid(exp.blankBefore)}) · 이번 ${before}개`);
      let m = i + 1; while (m < E.length && E[m].blank) m++;
      const after = (m - i - 1) + (m >= E.length ? anchor.after.count : 0);
      const sized = pageOn ? null : blankSizeDiff(E, i, exp.blankBefore, sizeOf);   // [hwpx-cowork] 2026-12-11 빈 줄 크기 — 따로 알린다(writing 은 모자란 빈 문단만 더하고 있는 빈 줄은 바꾸지 않는다)
      if (exp.blankAfter?.agree && !(m >= E.length && anchor.after.edge) && after !== exp.blankAfter.n) diffs.push(`뒤 빈 문단 ${exp.blankAfter.n}개(${evid(exp.blankAfter)}) · 이번 ${after}개`);
      const text = textOf(e.p);
      const n = exp.number(text);
      if (n?.agree && n.value.shape !== n.head.shape) diffs.push(`번호 꼴 '${shownNumber(n.value)}'(${evid(n)}) · 이번 '${shownNumber(n.head)}'`);
      const s = exp.spread(text);
      if (s?.agree && s.value.gap !== s.cand.gap) diffs.push(`글자 벌림 '${shownSpread(s.value)}'(${evid(s)}) · 이번 '${shownSpread(s.cand)}'`);
      if (diffs.length) checks.push({ op: e.entry.index, role: role.name, text: `${diffs.join(' · ')} — paragraphs[].writing:{role:'${role.name}'} 을 주면 서버가 맞춥니다` });
      if (sized) checks.push({ op: e.entry.index, role: role.name, text: sized });
    }
  }
  return noteLines([...rows, ...checks]);
}
