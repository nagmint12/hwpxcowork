// [hwpx-cowork] 2026-12-28 edit 의 글 칸 texts — ops·patch 배열은 그대로 두고 긴 글만 문자열 칸에 번호로 적어 {t:번호} 로 가리킨다.
// 까닭: Claude 는 자기가 배열 인자에 적은 한글을 다음 호출부터 한 글자에 약 3.6토큰 더 크게 다시 읽는다. 문자열 인자에는 그 추가분이 없다
// (실측: 한글 10,045자 — 배열 +36,253토큰, texts +154토큰. test-lab/cases/mcp/texts-param-probe.mjs). 배열을 유지하는 것은 사용자 결정이다.
// 푸는 자리는 하나다(server/mcp2/service.js _agentEditCore): 여기서 글로 바꾼 뒤의 길(꼴 검사·저장·dry_run 기억)은 글을 바로 적은 호출과 같다.

const MARK = /^===[ \t]*(\d{1,6})[ \t]*(?:===)?[ \t]*$/;
/** {t:3} · {t:'3'} — 열쇠가 t 하나뿐인 객체만(op 의 다른 칸과 섞이지 않게) */
export function textRef(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const keys = Object.keys(v);
  if (keys.length !== 1 || keys[0] !== 't') return null;
  const n = typeof v.t === 'string' && /^\d{1,6}$/.test(v.t.trim()) ? Number(v.t) : v.t;
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * '=== 1' 줄로 나눈 글 모음 → { map: 번호 → 글, dups: 두 번 나온 번호, stray: 첫 표지 앞에 적힌 글 }.
 * 글 끝에서는 빈 줄만 뗀다(다음 표지와의 사이) — 마지막 줄의 빈칸은 글이다(runs 를 나눠 적으면 그 빈칸이 낱말 사이다). 본문에 있는 '=== 3' 줄은 앞에 \ 를 붙여 적는다
 */
export function splitTexts(texts) {
  const map = new Map(); const dups = new Set(); const head = []; let cur = null;
  const flush = () => { if (!cur) return; if (map.has(cur.n)) dups.add(cur.n); else map.set(cur.n, cur.lines.join('\n').replace(/(?:\n *)+$/, '')); };
  for (const line of String(texts ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const m = MARK.exec(line);
    if (m) { flush(); cur = { n: Number(m[1]), lines: [] }; } else (cur ? cur.lines : head).push(line.startsWith('\\===') ? line.slice(1) : line);
  }
  flush();
  return { map, dups, stray: head.join('\n').trim() };
}

/**
 * 표의 rows·values 자리에 온 글 = TSV(읽기와 같은 꼴: 탭 = 열, 따옴표 밖 줄바꿈 = 행, 큰따옴표는 두 번).
 * 따옴표는 칸 전체를 감쌌을 때만 벗긴다 — '"가" 등급'처럼 뒤에 글이 있거나 닫지 않은 칸은 글자 그대로다
 */
export function parseTsv(text) {
  const s = String(text); const rows = [[]]; const wrapped = /"([^"]*(?:""[^"]*)*)"(?=[\t\n]|$)/y; const bare = /[^\t\n]*/y; let i = 0;
  for (;;) {
    wrapped.lastIndex = i; bare.lastIndex = i;
    const m = s[i] === '"' ? wrapped.exec(s) : null; const cell = m ? m[1].replaceAll('""', '"') : bare.exec(s)[0];
    rows.at(-1).push(cell); i += m ? m[0].length : cell.length;
    if (i >= s.length) return rows;
    if (s[i] === '\n') rows.push([]);
    i++;
  }
}
const GRID_KEYS = new Set(['rows', 'values']);

/** 값 안의 {t:n} 을 pick(n) 의 글로 바꾼 사본. pick 이 null 이면 그대로 둔다 */
function fill(value, pick, key = null) {
  const n = textRef(value);
  if (n != null) { const got = pick(n); return got == null ? value : GRID_KEYS.has(key) ? parseTsv(got) : got; }
  // [hwpx-cowork] 2026-12-29 rows 안의 {t:번호} 하나 = 그 글의 TSV 줄들(행 하나를 글 한 덩이로 적은 꼴). 칸 자리(rows[i][j])의 {t} 는 칸 글 그대로
  if (Array.isArray(value)) return key === 'rows' ? value.flatMap((x) => { const r = textRef(x); const got = r == null ? null : pick(r); return got == null ? [fill(x, pick)] : parseTsv(got); }) : value.map((x) => fill(x, pick));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, pick, k)]));
  return value;
}
const has = (value) => textRef(value) != null || (!!value && typeof value === 'object' && Object.values(value).some(has));
const list = (ns) => ns.slice(0, 8).join('·');
const clip = (text) => (text.length > 40 ? `${text.slice(0, 40)}…` : text).replace(/\n/g, ' ');

/**
 * 한 호출의 texts 를 푸는 도우미: const t = editTexts(texts); patch = t.fillPatch(patch); … ops = t.fill(ops); const errors = t.check(ops)
 * check(푼 ops) → [{ index?, error }]: 풀리지 않고 남은 번호(그 op 자리 — 없는 번호·빈 글·앞 호출의 빈자리와 겹친 번호) · 두 번 적힌 번호 · 가리키는 op 가 없는 번호 · 첫 표지 앞의 글.
 * 하나라도 있으면 저장하지 않는다 — 글이 알림 없이 바뀌거나 사라지지 않게
 */
export function editTexts(texts) {
  const { map, dups, stray } = splitTexts(texts); const used = new Set(); const inPatch = new Set();
  const usable = (n) => map.has(n) && !dups.has(n) && map.get(n) !== '';
  const take = (n) => { if (map.has(n)) used.add(n); return usable(n) ? map.get(n) : null; };
  const why = (n) => (inPatch.has(n) && usable(n) ? `${n}번은 앞 호출에서 비워 둔 자리의 번호인데 이번 patch 도 같은 번호를 쓴다 — patch 의 글에는 다른 번호를 쓴다`
    : dups.has(n) ? `${n}번 글이 두 번 있어 정할 수 없다` : map.has(n) ? `texts 의 ${n}번 글이 비어 있다 — 같은 dry_run_id 에 그 글을 texts 로 주고, 비우려는 것이면 patch 로 그 자리에 '' 를 준다`
      : `texts 에 ${n}번 글이 없다 — 같은 dry_run_id 에 texts 로 '=== ${n}' 줄과 그 글만 주면 채워진다`);
  return {
    given: texts != null && String(texts).trim() !== '',
    fillPatch: (patch) => (has(patch) ? fill(patch, (n) => { const got = take(n); if (got != null) inPatch.add(n); return got; }) : patch),
    // patch 가 쓴 번호가 합친 ops 에 또 남아 있으면 앞 호출의 빈자리다 — 다른 글일 수 있어 채우지 않는다
    fill: (ops) => (has(ops) ? fill(ops, (n) => (inPatch.has(n) ? null : take(n))) : ops),
    check: (ops) => {
      const errors = [];
      (Array.isArray(ops) ? ops : []).forEach((op, index) => {
        if (!has(op)) return; const left = new Set(); fill(op, (n) => { left.add(n); return null; });
        errors.push({ index, error: `ops[${index}] ${op?.op ?? ''}: ${[...left].slice(0, 4).map(why).join(' · ')}` });
      });
      const inBody = "본문에 있는 줄이면 앞에 \\ 를 붙여('\\=== 3') 그 글 전체를 다시 준다";
      if (dups.size) errors.push({ error: `texts 에 '=== ${list([...dups])}' 줄이 두 번 있다 — 같은 dry_run_id 에 그 번호의 글을 한 번만 적어 texts 로 준다. ${inBody}` });
      const unused = [...map.keys()].filter((n) => !used.has(n));
      if (unused.length) errors.push({ error: `texts 의 ${list(unused)}번 글을 가리키는 op 가 없어 그 글은 어디에도 들어가지 않는다(${unused[0]}번 = 「${clip(map.get(unused[0]))}」) — 넣을 글이면 patch 의 add·set 에서 {t:${unused[0]}} 로 가리키며 다시 준다. ${inBody}(patch 로 앞 번호의 자리에). 버릴 글일 때만 dry_run_id 로 저장한다` });
      if (stray) errors.push({ error: `texts 의 첫 '=== 번호' 줄 앞에 글이 있다(「${clip(stray)}」) — 그 글은 어디에도 들어가지 않는다. 글마다 앞줄에 '=== 번호' 를 적는다` });
      return errors;
    },
  };
}
