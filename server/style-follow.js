// [hwpx-cowork] 2026-12-23 스타일을 다루는 제안(styles 의 update·applyToBase, 스타일로 고른 여러 문단 서식)은 그 사이 문서가 바뀌었다고 막지 않는다(사용자 지시 '막는 것 모두 풀고').
// 예전에는 '그 스타일의 정의와 쓰는 문단의 자리' 지문이 달라지면 STALE 로 대기에 남았다 — 다른 요청이 앞에 관계없는 글을 넣기만 해도 막혔다.
// 대신 반영하는 순간에 누가 정한 값인지 가려, 제안한 뒤 직접 정한 값은 덮지 않는다(사용자 지시 'AI가 정한것을 서버가 바꾸는일은 절대 없어야함'):
//   ① 누가 정한 꼴이 아닌 것 — 제안할 때 그 문단의 꼴(state.looks), 서버가 새 글·제목을 넣으며 쓴 꼴(p.madeLooks), 스타일 그대로인 꼴 — 에는 모두 입힌다.
//   ② 그 밖의 꼴(AI 가 새 글에 직접 준 값·들여온 글의 값·사람이 고친 값)은 스타일의 지금 값과 같은 속성만 글자마다 바꾼다(engine/formatting.js — keep).
//      같은 요청의 제안이 지금 값과 같은 값을 적어 준 속성은 그 문단에서 둔다(틀과 같은 값으로 정한 것도 정한 것이다)
//   ③ 같은 요청의 뒤 제안이 먼저 반영돼 있으면 그 제안이 정한 속성은 두고(반영 차례와 상관없이 뒤의 값이 이긴다), 다른 요청이 그 사이 바꾼 스타일 값을 이 제안이 바꾸면 알린다.
// 스타일만 골라 되돌리는 기능은 두지 않는다(2026-12-23 사용자 결정) — 되돌리기는 예전 그대로: 반영한 뒤 문서가 바뀌지 않았을 때, 아니면 이력.
import { charShapeProps, namedStyle, paraShapeProps, styleDefinitions, styleLooks, styleUsage } from '../engine/formatting.js';
import { styleState, watchedStyles } from '../engine/page-layout.js';

/** 스타일만 다루는 제안인가(용지·쪽 번호·넣기 등이 없다) — 구역 구성이 바뀌어도 상관없다 */
export const stylesOnly = (ops) => !!ops?.length && ops.every((o) => o.op === 'styles' || o.op === 'restyle');

// ── 꼴: '문단모양|글자모양,…' — 글자 모양이 여럿이거나 스타일과 다른 문단은 '|글 지문|배치 지문'까지(같은 번호를 다른 글자로 옮긴 것을 가리고, 문단이 밀려도 글로 찾는다) ──
const write = (x, plain = true) => `${x.para}|${x.chars.join(',')}${x.chars.length > 1 || !plain ? `|${x.text}|${x.layout}` : ''}`;
const read = (s) => { const [para, chars, text, layout] = s.split('|'); return { para, chars: chars.split(',').filter(Boolean), text, layout }; };
/** 글은 그대로인데 어느 글자가 어느 모양인지 달라졌는가 → 누가 고친 것이라 모양 번호로는 믿지 않는다 */
const rearranged = (was, now) => was.layout !== undefined && was.chars.length > 1 && was.text === now.text && was.layout !== now.layout;

/** 제안할 때 그 스타일을 쓰던 문단들의 꼴 → { 이름: { d: [글자 모양, 문단 모양](스타일의 것), t: 꼴 표, s: '번호*개수,…' } }(문단 차례) */
export function recordLooks(doc, ops) {
  const out = {};
  for (const [name, members] of watchedStyles(ops)) {
    const st = members ? namedStyle(doc, name) : null; if (!st) continue;
    const table = new Map(); const runs = [];
    for (const x of styleLooks(doc, name)) { const look = write(x, x.para === st.paraPrId && x.chars.every((c) => c === st.charPrId)); if (!table.has(look)) table.set(look, table.size); const k = table.get(look); if (runs.at(-1)?.[0] === k) runs.at(-1)[1]++; else runs.push([k, 1]); }
    out[name] = { d: [st.charPrId, st.paraPrId], t: [...table.keys()], s: runs.map(([k, n]) => (n > 1 ? `${k}*${n}` : k)).join(',') };
  }
  return Object.keys(out).length ? out : undefined;
}
const recorded = (v) => { const t = (v?.t || []).map(read); return v?.s ? String(v.s).split(',').flatMap((x) => { const [k, n = 1] = x.split('*').map(Number); return Array(n).fill(t[k]); }) : []; };

/** 제안이 글에 직접 준 속성 [이름, 값](char·paragraph·runs) — 스타일 이름과 스타일 정의는 아니다 */
export function ownValues(p) {
  const out = [];
  const walk = (v, depth = 0) => {
    if (!v || typeof v !== 'object' || depth > 12) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (v.op === 'styles') return;
    for (const [k, x] of Object.entries(v)) { if ((k === 'char' || k === 'paragraph') && x && typeof x === 'object' && !Array.isArray(x)) out.push(...Object.entries(x)); else walk(x, depth + 1); }
  };
  walk({ format: p.format, runs: p.runs, paragraphs: p.paragraphs, table: p.table, tableEdit: p.tableEdit, figure: p.figure, ops: p.pageLayout?.ops }); return out;
}

const entriesOf = (v) => [...Object.entries(v?.char || {}), ...Object.entries(v?.paragraph || {})].filter(([, x]) => x != null);
const spot = (text, find) => { if (!find) return null; const i = text.indexOf(find); return i >= 0 && text.indexOf(find, i + 1) < 0 ? [...text.slice(0, i)].length : null; };
/**
 * 반영한 제안이 글에 직접 적어 준 값 → [{ root: 문단 주소(안쪽 문단까지)|null, ref, start, end, values: [[이름, 값]] }] — start 가 없으면 문단 전체.
 * 제목·단위 줄·주석처럼 서버만 정하는 자리는 빠진다. 글자 일부에만 준 값은 그 글자에만(그 뒤 글이 바뀌어 자리를 하나로 정할 수 없으면 문단 전체 — 정한 값을 덮는 것보다 두는 쪽으로)
 */
export function givenValues(doc, p) {
  const out = []; const whole = (ref, values) => { if (ref && values.length) out.push({ ref, values }); }; const text = (ref) => { try { return doc.text(ref, 'final'); } catch { return null; } };
  const runs = (ref, list, at = 0) => { let pos = 0; for (const r of list || []) { const start = Number.isInteger(r.start) ? r.start : pos; const end = Number.isInteger(r.end) ? r.end : start + [...String(r.text ?? '')].length; pos = end; const values = entriesOf(r); if (values.length && end > start) out.push({ ref, start: at + start, end: at + end, values }); } };   // 조각은 { text, char } 로만 적히기도 한다(자리 = 앞 조각들의 글자 수)
  if (p.type === 'insert') {
    const cs = charStyle(doc, p); const base = [...entriesOf(p.format), ...(cs ? Object.entries(charShapeProps(doc, cs.charPrId)) : [])]; const refs = p.split?.refs || [p.insertedRef];
    for (const ref of refs) whole(ref, base); if (refs.length === 1 && refs[0]) runs(refs[0], p.runs); else if (p.runs) for (const ref of refs) whole(ref, ownValues({ runs: p.runs }));
  } else if (p.type === 'replace' || p.type === 'format') {
    const t = p.ref ? text(p.ref) : null; if (t == null) return out; const n = [...t].length; const values = entriesOf(p.format);
    const word = p.type === 'replace' ? p.replace : p.find; const at = !word || word === t ? 0 : spot(t, word); const len = word ? [...word].length : n;
    if (at == null) { whole(p.ref, [...values, ...ownValues({ runs: p.runs })]); return out; } if (at === 0 && len >= n) whole(p.ref, values); else { const chars = Object.entries(p.format?.char || {}); if (chars.length) out.push({ ref: p.ref, start: at, end: at + len, values: chars }); whole(p.ref, Object.entries(p.format?.paragraph || {})); }
    runs(p.ref, p.runs, at);
  } else {
    const own = ownValues(p); const align = p.figure?.align ?? p.table?.look?.align ?? p.table?.align; const free = serverOnly(p); const host = isObject(p) ? p.insertedRef : null;
    if (host && align) whole(host, [['align', align]]);
    if (own.length) for (const ref of insertedBy(p)) if (ref && !free.has(ref)) out.push({ root: ref, skip: new Set([...free, host].filter(Boolean)), values: own });
  }
  return out;
}
/** 문단마다 직접 적어 준 값 모으기 → (주소) => [{ start?, end?, values }] */
export function givenIndex(doc, proposals) {
  const byRef = new Map(); const roots = new Map();
  const split = (p) => { const from = p.type === 'replace' && p.split?.refs ? byRef.get(p.ref) : null; if (from) for (const ref of p.split.refs) if (ref && ref !== p.ref) byRef.set(ref, [...(byRef.get(ref) || []), ...from.map(({ values }) => ({ ref, values }))]); };   // 여러 줄로 바꾼 글은 그 문단에 앞서 준 값을 이어받는다
  for (const p of proposals) for (const g of givenValues(doc, p)) { const map = g.root ? roots : byRef; const key = g.root || g.ref; if (!map.has(key)) map.set(key, []); map.get(key).push(g); }
  for (const p of proposals) split(p);
  return (ref) => { const list = [...(byRef.get(ref) || [])]; if (roots.size) for (let q = doc.resolve(ref).p; q; q = q.parent) for (const g of roots.get(q.ref) || []) if (!g.skip.has(ref)) list.push(g); return list; };
}

/** 이 반영이 새로 넣은 문단의 지금 주소(안쪽 문단은 그 바깥으로 충분하다) */
function insertedBy(p) {
  if (p.type === 'insert') return p.split?.refs || [p.insertedRef];
  if (p.type === 'replace') return p.split?.refs || [];
  if (p.type === 'table' || p.type === 'figure') return p.figure?.replace ? [] : [p.insertedRef, ...(p.extraRefs || [])];
  if (p.type === 'page_layout') return (p.layoutInsertions || []).flatMap((b) => b.refs);
  if (p.type === 'table_edit') return [p.captionRef];   // 제목이 없던 표에 제목을 달았을 때만 적힌다(engine/doc.js editTable captionAdded)
  return [];
}

/** 같은 일로 낸 제안인가: 같은 요청(요청이 없으면 같은 edit 호출)의 같은 작성자 */
const sameAsk = (p, q) => p.by === q.by && (q.rid != null ? p.rid === q.rid : p.rid == null && q.call != null && p.call === q.call);

const isObject = (p) => p.type === 'table' || p.type === 'figure';
/** 서버만 꼴을 정하는 문단인가 — 개체의 제목(본보기 like 를 주지 않은 것)·단위 줄·따로 둔 주석. AI 가 이 자리에 글자·문단 값을 줄 길이 없다 */
const serverOnly = (p) => new Set([...(p.table?.like ? [] : [p.captionRef]), ...(isObject(p) ? p.extraRefs || [] : [])].filter(Boolean));
/** 글 넣기에 준 글자 스타일(CHAR) — 그 글의 글자 꼴을 모두 정한 것이다 */
const charStyle = (doc, p) => (p.type !== 'insert' ? null : styleDefinitions(doc).find((s) => ['CHAR', 'CHARACTER'].includes(s.type) && (p.format?.styleId != null ? s.id === String(p.format.styleId) : s.name === p.styleName)) || null);

/**
 * p 를 반영한 바로 뒤: 스타일을 다루는 제안이 대기 중이면(다른 요청의 것도), 서버가 새 글·제목·단위 줄·주석에 쓴 꼴을 적어 둔다(p.madeLooks = { 스타일 이름: [꼴…] }).
 * 누가 정하지 않은 것이 분명한 자리만 적는다(적지 않은 꼴은 글자마다 옛 값과 견준다): 위 serverOnly 의 문단 · 개체 문단에 든 주석의 글자(문단 모양은 빼고 — 정렬을 줄 수 있다) ·
 * 문단 스타일 이름만 주고(또는 아무것도 주지 않고) 넣은 글. 보이는 글자의 모양만 적는다: 개체 자리·개체 뒤 줄 바꿈의 1pt 모양(서버가 자리를 맞추려고 둔 것)은
 * 스타일 수정이 바꾸지 않는다 — 스타일을 먼저 반영한 것과 같은 문서가 된다
 */
export function recordMade(doc, meta, p) {
  delete p.madeLooks;
  const plain = p.type === 'insert' && !p.runs && !p.paragraphs && !p.styleType && Object.keys(p.format || {}).every((k) => k === 'styleId') && !charStyle(doc, p);
  const full = new Set(plain ? insertedBy(p).filter(Boolean) : ['table', 'figure', 'table_edit'].includes(p.type) ? serverOnly(p) : []); const host = isObject(p) && !p.figure?.replace ? p.insertedRef : null;
  if (!full.size && !host) return;
  const names = new Set(meta.proposals.filter((q) => q !== p && q.status === 'pending' && !q.lost && q.pageLayout?.state?.looks).flatMap((q) => Object.keys(q.pageLayout.state.looks)));
  for (const name of names) {
    const looks = [...new Set(styleLooks(doc, name).filter((x) => full.has(x.ref) || x.ref === host).map((x) => write({ ...x, chars: x.shown, ...(full.has(x.ref) ? {} : { para: '' }) })))];
    if (looks.length) (p.madeLooks ||= {})[name] = looks;
  }
}

const VALUE_NAME = { font: '글꼴', sizePt: '글자 크기', bold: '굵게', italic: '기울임', underline: '밑줄', strikeout: '취소선', color: '글자 색', shadeColor: '음영', ratioPct: '장평', spacingPct: '자간', superscript: '위첨자', subscript: '아래첨자',
  align: '정렬', lineSpacing: '줄 간격', spaceBeforePt: '문단 위 간격', spaceAfterPt: '문단 아래 간격', indentPt: '들여쓰기', leftMarginPt: '왼쪽 여백', rightMarginPt: '오른쪽 여백', oneLine: '한 줄로', heading: '글머리·번호', tabs: '탭', border: '문단 테두리' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 스타일을 다루는 제안 q 를 지금 문서에 반영할 준비 → { ops: 이번 반영에 쓸 ops, refs·byStyle: Map(문단 주소 → { own, chars, paras }), notes: 알릴 글 }.
 * refs(정의 고치기)·byStyle(스타일로 고른 서식)에 든 문단은 chars·paras(누가 정한 것이 아닌 모양 번호)에는 모두 입히고, 그 밖에는 스타일의 지금 값과 같은 속성만 바꾼다. own = 그 문단에서 둘 속성 이름
 */
export function fitStyles(doc, meta, q, ops = q.pageLayout.ops) {
  const out = { ops, refs: new Map(), byStyle: new Map(), notes: [] };
  const watched = watchedStyles(ops); if (![...watched.values()].some(Boolean)) return out;
  const state = q.pageLayout.state || {};
  const since = Math.max(meta.contentReplacedVersion || 0, meta.fileReplacedVersion || 0);   // 파일이 통째로 바뀐 뒤에는 그 앞 반영이 적어 둔 주소가 다른 문단을 가리킨다
  const applied = meta.proposals.filter((p) => p !== q && p.status === 'applied' && (p.appliedVersion || 0) > since && String(p.appliedAt ?? '') >= String(q.at ?? '')); const mates = applied.filter((p) => sameAsk(p, q));
  const made = new Map(); for (const p of applied) for (const ref of insertedBy(p)) if (ref) made.set(ref, { looks: p.madeLooks, later: p.pid > q.pid && sameAsk(p, q) });
  const given = givenIndex(doc, applied);
  // 문단이 제안 때와 하나씩 맞는가: 그대로거나, 그 뒤 제안들이 넣은 문단(빈 문서의 첫 넣기는 있던 첫 문단을 채운다)을 빼면 같다. 아니면 글로 찾는다
  const skips = [new Set(), new Set(made.keys()), new Set([...made.keys()].filter((r) => r !== 's0/p0'))]; const fit = skips.find((skip) => state.styles != null && styleState(doc, watched, { skip }).sig === state.styles);
  const skip = fit || skips[1]; const rootOf = (ref) => { for (let p = doc.resolve(ref).p; p; p = p.parent) if (skip.has(p.ref)) return made.get(p.ref); return null; };
  const byStyleNames = new Set(ops.flatMap((o) => (o.op === 'restyle' ? (o.at || []).map((a) => a?.style).filter(Boolean) : []))); const drop = new Set();
  for (const [name, members] of watched) {
    const st = members ? namedStyle(doc, name) : null; if (!st) continue;
    const old = { ...charShapeProps(doc, st.charPrId), ...paraShapeProps(doc, st.paraPrId) }; const was = recorded(state.looks?.[name]); const users = styleLooks(doc, name).map((x) => ({ ...x, root: rootOf(x.ref) }));
    const lined = !!fit && users.filter((x) => !x.root).length === was.length; let i = 0;
    const byText = new Map(); if (!lined) for (const w of was) if (w.text) { if (!byText.has(w.text)) byText.set(w.text, []); byText.get(w.text).push(w); }
    const found = (x) => { if (lined) return was[i++]; const list = byText.get(x.text); if (!list?.length) return null; const at = list.findIndex((w) => w.para === x.para && w.layout === x.layout); return list.splice(at < 0 ? 0 : at, 1)[0]; };
    for (const x of users) {
      if (x.root?.later && byStyleNames.has(name)) drop.add(x.ref);   // 뒤에 낸 글이 먼저 반영됨 — 낸 차례대로면 이 서식을 입히지 않는다
      const own = given(x.ref); const seen = (x.root ? (x.root.looks?.[name] || []).map(read) : [found(x)]).filter((w) => w && !rearranged(w, x));
      if (!own.length && ((x.para === st.paraPrId && x.chars.every((c) => c === st.charPrId)) || seen.some((w) => w.para === x.para && x.chars.every((c) => w.chars.includes(c))))) continue;
      // 스타일의 지금 값과 다른 값은 모양으로 가려진다 — 같은 값을 적어 준 속성만 이름으로 묶는다(준 글자에만)
      const lock = own.map((g) => ({ ...g, keys: new Set(g.values.filter(([k, v]) => same(v, old[k])).map(([k]) => k)) })).filter((g) => g.keys.size);
      const mark = { own: new Set(lock.filter((g) => g.start == null).flatMap((g) => [...g.keys])), ranges: lock.filter((g) => g.start != null).map(({ start, end, keys }) => ({ start, end, keys })), chars: new Set(seen.flatMap((w) => w.chars)), paras: new Set(seen.map((w) => w.para)) };
      out.refs.set(x.ref, mark); if (byStyleNames.has(name)) out.byStyle.set(x.ref, mark);
    }
  }
  out.ops = tailor(doc, q, ops, { mates, drop, looks: state.looks || {}, notes: out.notes });
  return out;
}

/** 이번 반영에 쓸 ops: 같은 요청의 뒤 제안이 이미 정한 속성 빼기 · 대상이 없어진 서식 빼기 · 다른 요청이 바꾼 값을 바꾸면 알림 */
function tailor(doc, q, ops, { mates, drop, looks, notes }) {
  const users = (name) => { const st = namedStyle(doc, name); return st ? styleUsage(doc).get(st.id) || [] : null; }; const later = new Map(); const ours = new Map(); let kept = 0;
  for (const p of mates) for (const o of p.pageLayout?.ops || []) if (o.op === 'styles') for (const d of o.update || []) {
    const to = p.pid > q.pid ? later : ours; if (!to.has(d.name)) to.set(d.name, new Set()); for (const k of [...Object.keys(d.char || {}), ...Object.keys(d.paragraph || {})]) to.get(d.name).add(k);
  }
  const out = []; const NOTHING = { op: 'styles', none: true };   // 할 것이 없어진 op 자리 — 뒤 op 의 차례(넣은 자리 기록의 번호)가 밀리지 않게 비워 둔다
  for (const o of ops) {
    if (o.op === 'styles') {
      const update = (o.update || []).flatMap((d) => {
        const won = later.get(d.name); const part = (v) => Object.fromEntries(Object.entries(v || {}).filter(([k, x]) => x != null && !(won?.has(k) && ++kept)));
        const char = part(d.char); const paragraph = part(d.paragraph); tell(d.name, { ...char, ...paragraph });
        return Object.keys(char).length || Object.keys(paragraph).length ? [{ ...d, char, paragraph }] : [];
      });
      // 기준 스타일을 쓰던 문단이 모두 없어졌으면 정의만 만든다
      const define = (o.define || []).map((d) => { if (!d.applyToBase || users(d.base)?.length !== 0) return d; notes.push(`「${d.base}」을 쓰는 문단이 없어 「${d.name}」 은 정의만 만들었습니다`); const { applyToBase, ...rest } = d; return rest; });
      out.push(update.length || define.length || o.import ? { ...o, ...(o.update ? { update } : {}), ...(o.define ? { define } : {}) } : NOTHING);
      continue;
    }
    if (o.op !== 'restyle' || !(o.at || []).some((a) => a?.style)) { out.push(o); continue; }
    const at = o.at.flatMap((a) => { const list = a?.style ? users(a.style) : null; if (!list) return [a]; const left = list.filter((r) => !drop.has(r)); return left.length === list.length && left.length ? [a] : left; });
    if (at.length) out.push(at.every((a, i) => a === o.at[i]) && at.length === o.at.length ? o : { ...o, at }); else { out.push(NOTHING); notes.push(`${o.at.map((a) => `「${a.style}」`).join('·')} 을 쓰는 문단이 없어 서식 하나는 할 것이 없었습니다`); }
  }
  if (kept) notes.push(`같은 요청의 뒤 제안이 이미 정한 스타일 값 ${kept}개는 그대로 두었습니다`);
  return out;

  /** 제안한 뒤 다른 요청·사람이 바꾼 스타일 값을 이 제안이 다시 바꾸면 알린다 */
  function tell(name, values) {
    const st = namedStyle(doc, name); const [char, para] = looks[name]?.d || []; if (!st || char == null || !doc.header.block('charPr', char) || !doc.header.block('paraPr', para)) return;
    const was = { ...charShapeProps(doc, char), ...paraShapeProps(doc, para) }; const now = { ...charShapeProps(doc, st.charPrId), ...paraShapeProps(doc, st.paraPrId) };
    const hit = Object.entries(values).filter(([k, v]) => k in now && !same(was[k], now[k]) && !same(now[k], v) && !ours.get(name)?.has(k)).map(([k]) => VALUE_NAME[k] || k);
    if (hit.length) notes.push(`제안한 뒤 다른 요청이 바꾼 「${name}」 의 ${hit.join('·')} 값을 이 제안의 값으로 바꿨습니다`);
  }
}
