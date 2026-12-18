// edit 영수증의 검토 참고(notes) — 2026-12-09 지침 구조(docs/MCP_REDESIGN_2026-11-16.md §35).
// 예전 지침은 '지정한 범위만 고칩니다'·'수치는 지시 없이 고치지 않습니다'·'문단을 지우고 같은 글로 다시 넣지 않습니다'를 금지문으로 늘 실었다.
// 조건 없는 금지문은 지시가 그 일을 바랄 때(전체 재구성·수치 갱신·문단 다시 쓰기)에도 모델을 멈칫하게 한다. 그래서 금지하지 않고,
// 그런 일이 실제로 일어났을 때 서버가 영수증에 한 줄로 알린다 — 지시대로면 그대로 두고, 뜻하지 않았으면 모델이 withdraw 로 거둔다.
// 저장을 막지 않는다(오류 아님). 이 파일의 함수는 던지지 않는다 — 알 수 없는 꼴은 조용히 건너뛴다.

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

/**
 * 한 edit 호출의 검토 참고. ops = parseOps 를 지난 [{ name, index, op }], target = 그 요청의 대상(요청 없이 직접 고치면 null).
 * 반환 [{ op, note }] — 영수증 notes 에 그대로 붙인다(없으면 빈 배열).
 */
export function reviewNotes(doc, ops, { target = null } = {}) {
  const out = [];
  for (const check of [() => outsideTarget(ops, target), () => changedNumbers(doc, ops), () => retyped(doc, ops), () => tableNoBreak(ops)]) {
    try { out.push(...check()); } catch { /* 검토 참고는 저장을 막지 않는다 */ }
  }
  return out;
}
