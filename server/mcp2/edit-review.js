// edit 영수증의 검토 참고(notes) — 2026-12-09 지침 구조(docs/MCP_REDESIGN_2026-11-16.md §35).
// 예전 지침은 '지정한 범위만 고칩니다'·'수치는 지시 없이 고치지 않습니다'·'문단을 지우고 같은 글로 다시 넣지 않습니다'를 금지문으로 늘 실었다.
// 조건 없는 금지문은 지시가 그 일을 바랄 때(전체 재구성·수치 갱신·문단 다시 쓰기)에도 모델을 멈칫하게 한다. 그래서 금지하지 않고,
// 그런 일이 실제로 일어났을 때 서버가 영수증에 한 줄로 알린다 — 지시대로면 그대로 두고, 뜻하지 않았으면 모델이 withdraw 로 거둔다.
// 저장을 막지 않는다(오류 아님). 이 파일의 함수는 던지지 않는다 — 알 수 없는 꼴은 조용히 건너뛴다.
import { Section } from '../../engine/section.js';
import { charOps } from '../../engine/diff.js';
import { normalizedInsertedText } from '../../engine/formatting.js';

const BODY = /^(s\d+\/p\d+)/;
const hostOf = (ref) => BODY.exec(String(ref ?? ''))?.[1] || null;
const SHOW = 4;   // 한 줄에 보이는 주소·예 수
const clip = (s, max = 24) => { const t = [...String(s ?? '')]; return t.length > max ? `${t.slice(0, max).join('')}…` : t.join(''); };

/** at 꼴 → { hosts:[본문 문단 주소…], wide:넓은 범위 글|null }. 범위 's0/p3..p9' 는 펼친다(같은 구역) */
function touched(at) {
  const hosts = []; let wide = null;
  const one = (a) => {
    if (a == null) return;
    if (Array.isArray(a)) { a.forEach(one); return; }
    if (typeof a === 'object') {
      if (typeof a.table === 'string') { const h = hostOf(a.table); if (h) hosts.push(h); } else if (typeof a.style === 'string') wide = wide || `스타일 「${a.style}」 전체`;
      return;
    }
    const s = String(a);
    if (s === '*') { wide = '문서 전체'; return; }
    if (/^s\d+$/.test(s)) { wide = wide || `구역 ${s}`; return; }
    const range = /^s(\d+)\/p(\d+)\.\.(?:s\d+\/)?p(\d+)$/.exec(s);
    if (range) { const [, sec, from, to] = range.map(Number); for (let p = Math.min(from, to); p <= Math.max(from, to) && hosts.length < 5000; p++) hosts.push(`s${sec}/p${p}`); return; }
    const h = hostOf(s); if (h) hosts.push(h);
  };
  one(at);
  return { hosts, wide };
}

/** op 하나가 고치는 본문 문단들(메모·누름틀·쪽 구성·스타일 정의 같은 문단 밖 일은 null) */
function touchedBy(name, op) {
  switch (name) {
    case 'replace': case 'alternatives': case 'format': case 'delete_paragraphs': case 'delete_objects': return touched(op.at);
    case 'move_paragraphs': { const t = touched(op.at); const d = hostOf(op.after ?? op.before); if (d) t.hosts.push(d); return t; }
    case 'replace_all': return touched(op.at ?? '*');
    case 'table_edit': return touched(op.table);
    case 'insert': case 'table': case 'chart': case 'insert_document': case 'skeleton': return touched(op.after);
    case 'figure': case 'figure_edit': return touched(op.after ?? op.replace ?? op.figure);
    default: return null;
  }
}

/** ① 대상 밖 수정: 요청의 대상이 문단(들)인데 그 밖의 문단을 고친다 */
function outsideTarget(ops, target) {
  if (!target || target.scope === 'document') return [];
  const refs = Array.isArray(target.refs) && target.refs.length ? target.refs : (target.ref ? [target.ref] : []);
  const inside = new Set([...refs.map(hostOf), hostOf(target.tableKey)].filter(Boolean));
  if (!inside.size) return [];
  const out = new Set(); const wide = new Set(); let first = null;
  for (const { name, index, op } of ops) {
    const t = touchedBy(name, op); if (!t) continue;
    let hit = false;
    if (t.wide) { wide.add(t.wide); hit = true; }
    for (const h of t.hosts) if (!inside.has(h)) { out.add(h); hit = true; }
    if (hit && first == null) first = index;
  }
  if (!out.size && !wide.size) return [];
  const list = [...wide, ...[...out].slice(0, SHOW)];
  const more = out.size > SHOW ? ` 외 ${out.size - SHOW}곳` : '';
  const shown = [...inside].slice(0, 2).join('·') + (inside.size > 2 ? ` 등 ${inside.size}문단` : '');
  return [{ op: first, note: `참고(대상 밖): 요청의 대상(${shown}) 밖도 고칩니다 — ${list.join(' · ')}${more}. 지시가 그 범위를 포함하면 그대로 두고, 아니면 그 제안을 withdraw 로 거둡니다` }];
}

const NUM = /\d[\d,]*(?:\.\d+)?%?/g;
/** 글 속 수치 낱말(쉼표는 떼고, 한 자리 숫자 하나는 목록 번호일 수 있어 뺀다) */
function numbers(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(NUM)) { const v = m[0].replace(/,/g, ''); if (v.length >= 2) out.push(v); }
  return out;
}
/** 두 글의 수치 차이 → { removed, added }(여러 번 나온 값은 횟수까지 견준다) */
function numberDiff(before, after) {
  const count = new Map();
  for (const v of numbers(before)) count.set(v, (count.get(v) || 0) + 1);
  const added = [];
  for (const v of numbers(after)) { const n = count.get(v) || 0; if (n > 0) count.set(v, n - 1); else added.push(v); }
  const removed = [...count].flatMap(([v, n]) => Array(n).fill(v));
  return { removed, added };
}

/** ② 바뀐 수치: 바꿈(replace·replace_all)이 원래 글의 수치를 다른 수치로 바꾼다(지우기만·더하기만은 세지 않는다) */
function changedNumbers(doc, ops) {
  const hits = [];
  for (const { name, index, op } of ops) {
    if (name !== 'replace' && name !== 'replace_all') continue;
    if (typeof op.with !== 'string') continue;
    let before = null; let where = name === 'replace_all' ? 'replace_all' : null;
    if (typeof op.find === 'string' && op.find) before = op.find;
    else if (name === 'replace' && op.whole === true && typeof op.at === 'string') { try { before = doc.text(op.at, 'final'); } catch { before = null; } }
    if (before == null) continue;
    if (name === 'replace') where = typeof op.at === 'string' ? op.at : (op.at?.table ? `${op.at.table} r${op.at.row}c${op.at.col}` : '');
    const d = numberDiff(before, op.with);
    if (!d.removed.length || !d.added.length) continue;
    hits.push({ index, where, text: d.removed.length === 1 && d.added.length === 1 ? `${d.removed[0]}→${d.added[0]}` : `수치 ${Math.max(d.removed.length, d.added.length)}개` });
  }
  if (!hits.length) return [];
  const eg = hits.slice(0, SHOW).map((h) => `${h.where} ${h.text}`.trim()).join(' · ');
  return [{ op: hits[0].index, note: `참고(바뀐 수치): 수치가 달라지는 바꿈 ${hits.length}건 — ${eg}${hits.length > SHOW ? ' …' : ''}. 지시·자료에 따른 값이면 그대로 두고, 근거가 없으면 그 제안을 withdraw 로 거두고 memo 로 알립니다` }];
}

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** ③ 다시 넣은 문단: 같은 호출에서 지운(또는 비운) 문단과 같은 글을 새 문단으로 넣는다 → 원래 문단 모양·쪽 나눔을 잃는다 */
function retyped(doc, ops) {
  const gone = new Map();   // 글 → 지운 op 번호
  for (const { name, index, op } of ops) {
    let refs = [];
    if (name === 'delete_paragraphs') refs = listRefs(op.at);
    else if (name === 'replace' && op.whole === true && op.with === '' && typeof op.at === 'string') refs = [op.at];
    for (const ref of refs.slice(0, 500)) {
      let text = ''; try { text = squash(doc.text(ref, 'final')); } catch { text = ''; }
      if ([...text].length >= 6 && !gone.has(text)) gone.set(text, index);
    }
  }
  if (!gone.size) return [];
  const pairs = [];
  for (const { name, index, op } of ops) {
    if (name !== 'insert') continue;
    const paras = Array.isArray(op.paragraphs) ? op.paragraphs : [{ text: op.text }];
    for (const p of paras) {
      const text = squash(p?.text ?? (Array.isArray(p?.runs) ? p.runs.map((r) => r?.text ?? '').join('') : ''));
      if (gone.has(text)) pairs.push({ from: gone.get(text), to: index, text });
    }
  }
  if (!pairs.length) return [];
  const idx = [...new Set(pairs.flatMap((p) => [p.from, p.to]))].sort((a, b) => a - b);
  return [{ op: pairs[0].to, note: `참고(다시 넣은 문단): ops[${idx.join(', ')}] 가 지운 문단과 같은 글 ${pairs.length}개를 새 문단으로 넣습니다(「${clip(pairs[0].text)}」) — 새 문단은 원래 문단 모양·쪽 나눔을 이어받지 않습니다. 모양·쪽 나눔만 바꾸려면 format(paragraph.pageBreakBefore 등), 자리만 옮기려면 move_paragraphs 로 내면 원래 모양이 남습니다` }];
}
/** 지우기 op 의 at → 문단 주소 목록(칸 문단 주소는 그대로, 범위는 펼친다) */
function listRefs(at) {
  if (Array.isArray(at)) return at.flatMap(listRefs);
  const s = String(at ?? '');
  const range = /^(s\d+\/p)(\d+)\.\.(?:s\d+\/)?p(\d+)$/.exec(s);
  if (range) { const out = []; for (let p = Number(range[2]); p <= Number(range[3]) && out.length < 500; p++) out.push(`${range[1]}${p}`); return out; }
  const cell = /^(s\d+\/p\d+(?:\/[nd]\d+)*\/n)(\d+)\.\.n(\d+)$/.exec(s);
  if (cell) { const out = []; for (let p = Number(cell[2]); p <= Number(cell[3]) && out.length < 500; p++) out.push(`${cell[1]}${p}`); return out; }
  return /^s\d+\/p\d+(?:\/[nd]\d+)*$/.test(s) ? [s] : [];
}

// [hwpx-cowork] 2026-12-14 표 쪽 나눔을 NONE(나누지 않음)으로 바꾼 표 — 그 쪽 남은 자리에 들지 않으면 표가 통째로 다음 쪽으로 가고 앞 문단이 쪽 끝에 남는다.
// Claude API 실측(mxmr0dg1d2ca47 r3): 마지막 저장의 patch 에 {op:'table', page_break:'NONE'} 을 더해 바로 done — 예시는 CELL 이던 상자 표가 3쪽으로 가고 제목 '다. 우대요건 등' 이 2쪽 끝에 홀로 남았다.
// 막지 않는다(지시가 표를 한 쪽에 두라고 했을 수 있다) — 바뀐 쪽을 보는 길만 알린다. 뼈대·예시 넣기의 fill 안 table_edit 도 센다
function tableNoBreak(ops) {
  const out = [];
  const scan = (index, op, where) => {
    if (op?.op !== 'table_edit' || !Array.isArray(op.ops)) return;
    if (op.ops.some((x) => x?.op === 'table' && String(x.page_break ?? '').toUpperCase() === 'NONE')) {
      out.push({ op: index, note: `표 ${typeof op.table === 'string' ? op.table : '?'}${where}의 쪽 나눔을 NONE(나누지 않음)으로 바꿨다 — 표가 그 쪽 남은 자리에 들지 않으면 통째로 다음 쪽으로 가고 앞 문단(제목 등)이 쪽 끝에 남는다. 바뀐 쪽은 read(view='preview', id='changed')` });
    }
  };
  for (const { index, op } of ops) {
    scan(index, op, '');
    if (Array.isArray(op?.fill)) op.fill.forEach((x, i) => scan(index, x, `(fill[${i}])`));
  }
  return out;
}

// [hwpx-cowork] 2026-12-19 ⑤ 통째 바꾼 문단의 글자 모양 조각(기관서식 샘플 30 평가 A3 — 01·05·08·15: 빨강 보도시점·파랑 날짜·앞 글머리 ◉ 가
// 바탕 모양 하나가 됐다). 문단 전체를 바꾸면 새 글은 그 문단의 바탕 모양을 받는다 — edit 의 replace 는 같은 글자만 원래 모양을 지키고
// 새 글자는 지운 구간의 다수 모양(engine/format-projection.js replacementShapes), fill 의 글 바꾸기 {find, with} 는 모양이 섞인 구간이면
// 바탕 모양 덩어리에만 쓴다(12-07 규칙 — engine/agency/snippet.js applyFill). 규칙은 그대로 두고(막지 않는다) 사라질 조각 수와 살리는 길을 한 줄로 알린다.
// 바탕과 다른 모양 조각이 없거나 새 글에도 남으면 조용하다. runs 를 준 바꿈은 AI 가 모양을 정한 것이라 세지 않는다.
// fill 항목은 예시 문서(skill 묶음 자료)의 주소라 sourceDoc(op) 가 그 문서를 줄 때만 센다(부르는 쪽 — server/mcp2/service.js — 이 넘기지 않으면 edit 의 replace 만).
const compactText = (s) => String(s ?? '').replace(/\s+/gu, '');
const wordCh = (ch) => /[\p{L}\p{N}]/u.test(String(ch ?? ''));
/** 글자 모양 id → 강조를 견줄 꼴(자간·장평·id 를 뺀 charPr XML — 색·굵게·기울임·밑줄·음영·글꼴·크기가 같으면 같은 꼴) */
function charLooks(doc) {
  const xml = doc?.header?.xml || '';
  const memo = new Map();
  return (id) => {
    const key = String(id ?? '0');
    if (!memo.has(key)) {
      const m = new RegExp(`<hh:charPr\\b[^>]*?\\bid="${key.replace(/\D/g, '')}"[^>]*>[\\s\\S]*?</hh:charPr>`).exec(xml);
      memo.set(key, m ? m[0].replace(/\sid="[^"]*"/, '').replace(/<hh:spacing\b[^>]*\/>/g, '').replace(/<hh:ratio\b[^>]*\/>/g, '') : `#${key}`);
    }
    return memo.get(key);
  };
}
/** 문단의 보이는 글자(최종본, 개체·탭 같은 부호는 뺀다) → [{ ch, id }] */
function visibleLetters(doc, ref) {
  const { p } = doc.resolve(ref);
  return Section.visibleChars(p, 'final').filter((c) => !c.inline).map((c) => ({ ch: c.ch, id: String(c.run?.charPr ?? '0'), c }));
}
/** 바탕과 다른 꼴의 조각들 → { base, frags:[{ look, text, from, to }] }(빈칸은 조각을 끊지 않는다) */
function emphasisFragments(letters, lookOf) {
  const count = new Map();
  for (const x of letters) if (!x.skip && x.ch.trim()) { const l = lookOf(x.id); count.set(l, (count.get(l) || 0) + 1); }
  if (count.size < 2) return { base: [...count.keys()][0] ?? null, frags: [] };
  const base = [...count].sort((a, b) => b[1] - a[1])[0][0];
  const frags = []; let cur = null;
  letters.forEach((x, i) => {
    if (x.skip) return;
    if (!x.ch.trim()) { if (cur) cur.text += x.ch; return; }
    const l = lookOf(x.id);
    if (cur && cur.look === l) { cur.text += x.ch; cur.to = i; cur.idx.push(i); return; }
    if (cur && cur.look !== base) frags.push(cur);
    cur = { look: l, text: x.ch, from: i, to: i, idx: [i] };
  });
  if (cur && cur.look !== base) frags.push(cur);
  return { base, frags: frags.map((f) => ({ ...f, text: f.text.trim() })) };
}
/** edit 의 replace(그리고 fill 의 op 항목 — 같은 제안·반영 길) — 같은 글자는 원래 모양, 새 글자는 지운 구간의 다수 모양(replacementShapes 와 같은 charOps).
 *  사라지는 조각 = 글자의 절반 넘게가 바뀌는 조각(우연히 맞은 글자 하나 — 「:」 등 — 가 원래 모양으로 남아도 조각은 사라진다) */
function lostByProjection(doc, ref, withText) {
  const { p } = doc.resolve(ref);
  const fc = Section.visibleChars(p, 'final');
  const lookOf = charLooks(doc);
  const letters = fc.map((c) => ({ ch: c.ch, id: String(c.run?.charPr ?? '0'), skip: !!c.inline }));
  const { frags } = emphasisFragments(letters, lookOf);
  if (!frags.length) return [];
  const gone = new Set();
  for (const o of charOps(fc.map((c) => c.ch).join(''), normalizedInsertedText(withText))) for (let i = o.start; i < o.end; i++) gone.add(i);
  return frags.filter((f) => f.idx.filter((i) => gone.has(i)).length * 2 > f.idx.length);
}
/** fill 의 글 바꾸기 {find, with}(문단 전체) — 공통 앞·뒤 글은 원래 모양으로 남고(모양이 섞였으면 낱말 가운데에서 끊지 않게 줄인다), 나머지 새 글은 바탕 모양 하나 */
function lostByFill(doc, ref, withText) {
  const lookOf = charLooks(doc);
  const letters = visibleLetters(doc, ref);
  const { frags } = emphasisFragments(letters, lookOf);
  if (!frags.length) return [];
  const old = letters.map((x) => x.ch); const neo = Array.from(String(withText ?? ''));
  let pre = 0; while (pre < old.length && pre < neo.length && old[pre] === neo[pre]) pre++;
  let suf = 0; while (suf < old.length - pre && suf < neo.length - pre && old[old.length - 1 - suf] === neo[neo.length - 1 - suf]) suf++;
  while (pre > 0 && wordCh(old[pre - 1]) && (wordCh(old[pre]) || wordCh(neo[pre]))) pre--;
  while (suf > 0 && wordCh(old[old.length - suf]) && (wordCh(old[old.length - 1 - suf]) || wordCh(neo[neo.length - 1 - suf]))) suf--;
  return frags.filter((f) => !(f.to < pre || f.from >= old.length - suf));
}
/** 문단 전체를 바꾸는 replace 인가 → 새 글의 첫 줄(여러 줄이면 둘째 줄부터는 새 문단) | null */
function wholeWith(doc, op) {
  if (op?.op !== undefined && op.op !== 'replace') return null;
  if (typeof op.at !== 'string' || typeof op.with !== 'string' || op.runs) return null;
  let whole = op.whole === true;
  if (!whole && typeof op.find === 'string' && op.find.trim()) {
    let text = null; try { text = doc.text(op.at, 'final'); } catch { text = null; }
    whole = text != null && compactText(text) === compactText(op.find);
  }
  return whole ? op.with.split('\n')[0] : null;
}
/** fill 의 글 바꾸기 {find, with} 가 원본 범위의 어느 문단 전체를 바꾸나 → 그 문단 주소 | null(at 이 있으면 그 문단만) */
function fillWholeRef(src, f, range) {
  if (typeof f.find !== 'string' || !f.find.trim() || typeof f.with !== 'string') return null;
  const want = compactText(f.find);
  const inRange = (ref) => {
    if (!range) return true;
    const m = /^s(\d+)\/p(\d+)/.exec(ref); const a = /^s(\d+)\/p(\d+)$/.exec(String(range.from ?? '')); const b = /^s(\d+)\/p(\d+)$/.exec(String(range.to ?? ''));
    if (!m || !a || !b) return true;
    const key = (x) => Number(x[1]) * 1e6 + Number(x[2]);
    return key(m) >= key(a) && key(m) <= key(b);
  };
  if (typeof f.at === 'string') { try { return compactText(src.text(f.at, 'final')) === want ? f.at : null; } catch { return null; } }
  let seen = 0; const nth = Number.isInteger(f.occurrence) ? f.occurrence : 1;
  for (const sec of src.sections) for (const p of sec.paras) {
    if (p.hidden || p.alt || !p.ref || !inRange(p.ref)) continue;
    if (compactText(Section.text(p, 'final')) === want && ++seen === nth) return p.ref;
  }
  return null;
}
function wholeEmphasis(doc, ops, sourceDoc) {
  const hits = [];
  const push = (where, index, frags, fill) => { if (frags.length) hits.push({ where, index, frags, fill }); };
  for (const { name, index, op } of ops) {
    if (name === 'replace') { try { const w = wholeWith(doc, op); if (w != null) push(`ops[${index}] ${op.at}`, index, lostByProjection(doc, op.at, w), false); } catch { /* 읽지 못하는 문단 — 건너뛴다 */ } continue; }
    if (name !== 'insert_document' || !Array.isArray(op.fill) || !op.fill.length || typeof sourceDoc !== 'function') continue;
    const cands = op.fill.map((f, k) => ({ f, k })).filter(({ f }) => f && typeof f === 'object' && (f.op === 'replace' ? !f.runs && typeof f.at === 'string' : f.op == null && typeof f.find === 'string'));
    if (!cands.length) continue;
    let src = null; try { src = sourceDoc(op); } catch { src = null; }
    if (!src) continue;
    for (const { f, k } of cands.slice(0, 400)) {
      try {
        if (f.op === 'replace') { const w = wholeWith(src, f); if (w != null) push(`ops[${index}].fill[${k}] 예시 ${f.at}`, index, lostByProjection(src, f.at, w), false); continue; }
        const ref = fillWholeRef(src, f, op.from != null ? { from: op.from, to: op.to } : null);
        if (ref) push(`ops[${index}].fill[${k}] 예시 ${ref}`, index, lostByFill(src, ref, f.with.split('\n')[0]), true);
      } catch { /* 알 수 없는 꼴 — 건너뛴다 */ }
    }
  }
  if (!hits.length) return [];
  const total = hits.reduce((s, h) => s + h.frags.length, 0);
  const eg = hits.slice(0, SHOW).map((h) => `${h.where} ${h.frags.slice(0, 3).map((f) => `「${clip(f.text, 12)}」`).join('·')}${h.frags.length > 3 ? ` 외 ${h.frags.length - 3}` : ''}`).join(' · ');
  const fillWay = hits.some((h) => h.fill) ? ' fill 의 글 바꾸기 {find, with} 는 바탕 모양 하나로 쓴다 — 그 항목을 {op:\'replace\', at, whole:true, with, runs} 로 주면 runs 의 모양대로 들어간다.' : '';
  return [{ op: hits[0].index, note: `참고(통째 바꾼 문단의 글자 모양): 문단 전체를 바꾸는 바꿈 ${hits.length}건이 그 문단의 바탕과 다른 글자 모양 조각(색·굵게·음영·글머리 글자 등) ${total}개를 새 글에 남기지 않는다 — ${eg}${hits.length > SHOW ? ' …' : ''}. 새 글은 그 문단의 바탕 모양으로 들어간다. 조각 모양을 살리려면 runs 로 모양별 글을 주거나(runs:[{text:'◉ ', char:{…}}, {text:'나머지'}]) find 로 바뀌는 부분만 바꾼다.${fillWay}` }];
}

// [hwpx-cowork] 2026-12-21 ⑥ 빈 문단을 통째 바꾸는 바꿈의 숨은 글자 모양(19번 재시험 — 요약서 칸의 빈 문단 s0/p13/n23 은 글 없는 run 하나가 굵은 모양(자간 -20)이었고,
// 그 칸 앞뒤 글은 보통 모양이었다. fill {op:'replace', whole:true} 의 새 글 세 줄이 그 숨은 굵은 모양을 받았다 — 빈 문단에 넣는 글은 그 자리 run 의 모양을 받는 규칙대로).
// 규칙은 그대로 두고(막지 않는다) 숨은 모양이 같은 칸(칸에 다른 글이 없으면 이웃 문단)의 대부분 글 모양과 다를 때만 한 줄 알린다. runs·format·style 을 준 바꿈은 AI 가 모양을 정한 것이라 세지 않는다
/** 빈 문단(보이는 글자가 빈칸뿐)이면 새 글이 받을 글자 모양 id, 아니면 null */
function blankLookId(doc, ref) {
  const { p } = doc.resolve(ref);
  const fc = Section.visibleChars(p, 'final').filter((c) => !c.inline);
  if (fc.some((c) => c.ch.trim())) return null;
  return String(fc[0]?.run?.charPr ?? (p.runs || []).find((r) => r?.charPr != null)?.charPr ?? '0');
}
/** 견줄 이웃: 같은 칸의 다른 문단 → 없으면(칸에 그 문단뿐·본문) 같은 줄기의 앞뒤 글 있는 문단 둘씩(6문단 안) */
function peerParas(doc, ref) {
  const { sec, p } = doc.resolve(ref);
  const hasLetters = (q) => q !== p && Section.visibleChars(q, 'final').some((c) => !c.inline && c.ch.trim());
  let ti = null; try { ti = doc._tableIndex(sec); } catch { ti = null; }
  const cell = ti?.cellOf?.get(p);
  if (cell) {
    const same = sec.paras.filter((q) => { const d = ti.cellOf.get(q); return d && d.table === cell.table && d.row === cell.row && d.col === cell.col && hasLetters(q); });
    if (same.length) return { where: '같은 칸', paras: same };
  }
  const line = p.parent ? sec.paras.filter((q) => q.parent === p.parent && q.container === p.container) : (sec.bodyParas || sec.paras.filter((q) => !q.parent));
  const at = line.indexOf(p); if (at < 0) return null;
  const pick = (dir) => { const out = []; for (let k = at + dir, n = 0; k >= 0 && k < line.length && n < 6 && out.length < 2; k += dir, n++) if (hasLetters(line[k])) out.push(line[k]); return out; };
  const paras = [...pick(-1), ...pick(1)];
  return paras.length ? { where: '이웃 문단', paras } : null;
}
/** 숨은 모양 a 가 이웃 대부분 모양 b 에 없는 강조를 더하는가 → 더한 강조 이름들('굵게'·'기울임'·'밑줄'·'색 #…'·'음영 #…'). 강조를 덜어 내는 차이(크기·글꼴만 다름, 이웃이 굵은 머리 칸)는 세지 않는다 —
 *  서식 칸의 값 칸은 굵은 이름 칸 옆의 보통 글이 흔하다(19번 예시 s0/p13/n2·n56: 이름 칸 15pt 굵게 옆 값 칸 11pt) */
function addedEmphasis(a, b) {
  const attr = (x, n) => new RegExp(`\\b${n}="([^"]*)"`).exec(x)?.[1];
  const has = (x, t) => new RegExp(`<hh:${t}\\b`).test(x);
  const ul = (x) => /<hh:underline\b[^>]*type="(?!NONE)/.test(x);
  const out = [];
  if (has(a, 'bold') && !has(b, 'bold')) out.push('굵게');
  if (has(a, 'italic') && !has(b, 'italic')) out.push('기울임');
  if (ul(a) && !ul(b)) out.push('밑줄');
  const ca = attr(a, 'textColor'); if (ca && ca !== attr(b, 'textColor') && !/^#0{6}$/.test(ca)) out.push(`색 ${ca}`);
  const sa = attr(a, 'shadeColor'); if (sa && sa !== 'none' && sa !== attr(b, 'shadeColor') && !/^#f{6}$/i.test(sa)) out.push(`음영 ${sa}`);
  return out;
}
function blankHiddenLook(doc, ops, sourceDoc) {
  const hits = [];
  const check = (d, ref, where, index) => {
    const id = blankLookId(d, ref); if (id == null) return;
    const peers = peerParas(d, ref); if (!peers) return;
    const lookOf = charLooks(d);
    const count = new Map();
    for (const q of peers.paras) for (const c of Section.visibleChars(q, 'final')) if (!c.inline && c.ch.trim()) { const l = lookOf(String(c.run?.charPr ?? '0')); count.set(l, (count.get(l) || 0) + 1); }
    if (!count.size) return;
    const major = [...count].sort((x, y) => y[1] - x[1])[0][0];
    const mine = lookOf(id);
    if (mine === major) return;
    const added = addedEmphasis(mine, major); if (!added.length) return;
    hits.push({ where, index, peers: peers.where, diff: added.join('·') });
  };
  const plain = (op) => !op.runs && !op.style && !(op.format && typeof op.format === 'object' && op.format.char);
  for (const { name, index, op } of ops) {
    if (name === 'replace') { if ((op?.whole === true || op?.find === '') && typeof op.at === 'string' && typeof op.with === 'string' && op.with.trim() && plain(op)) { try { check(doc, op.at, `ops[${index}] ${op.at}`, index); } catch { /* 읽지 못하는 문단 */ } } continue; }
    if (name !== 'insert_document' || !Array.isArray(op.fill) || !op.fill.length || typeof sourceDoc !== 'function') continue;
    const cands = op.fill.map((f, k) => ({ f, k })).filter(({ f }) => f && typeof f === 'object' && f.op === 'replace' && (f.whole === true || f.find === '') && typeof f.at === 'string' && typeof f.with === 'string' && f.with.trim() && plain(f));
    if (!cands.length) continue;
    let src = null; try { src = sourceDoc(op); } catch { src = null; }
    if (!src) continue;
    for (const { f, k } of cands.slice(0, 400)) { try { check(src, f.at, `ops[${index}].fill[${k}] 예시 ${f.at}`, index); } catch { /* 알 수 없는 꼴 */ } }
  }
  if (!hits.length) return [];
  const eg = hits.slice(0, SHOW).map((h) => `${h.where} ${h.diff}(${h.peers}에는 없음)`).join(' · ');
  return [{ op: hits[0].index, note: `참고(빈 문단의 숨은 글자 모양): 빈 문단에 글을 넣는 바꿈 ${hits.length}건의 새 글이 그 빈 문단에 남은 글자 모양(이웃 글에 없는 강조)을 받는다 — ${eg}${hits.length > SHOW ? ' …' : ''}. 그 모양이 뜻한 것이면 그대로 두고, 이웃 글처럼 쓰려면 그 바꿈에 runs 로 모양을 준다(runs:[{text:'…', char:{bold:false}}])` }];
}

/**
 * 한 edit 호출의 검토 참고. ops = parseOps 를 지난 [{ name, index, op }], target = 그 요청의 대상(요청 없이 직접 고치면 null).
 * sourceDoc(op) = insert_document 의 원본 문서(읽기만 — 없으면 fill 항목은 세지 않는다).
 * 반환 [{ op, note }] — 영수증 notes 에 그대로 붙인다(없으면 빈 배열).
 */
export function reviewNotes(doc, ops, { target = null, sourceDoc = null } = {}) {
  const out = [];
  for (const check of [() => outsideTarget(ops, target), () => changedNumbers(doc, ops), () => retyped(doc, ops), () => tableNoBreak(ops), () => wholeEmphasis(doc, ops, sourceDoc), () => blankHiddenLook(doc, ops, sourceDoc)]) {
    try { out.push(...check()); } catch { /* 검토 참고는 저장을 막지 않는다 */ }
  }
  return out;
}
