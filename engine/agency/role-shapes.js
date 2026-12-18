// [hwpx-cowork] 2026-12-12 역할 표본·역할 스타일의 '놓임 꼴' 갈림(사용자 지시 — 30쪽 공고문 실험 8 평가 뒤 2번).
// 실험 8: 학습 AI 가 「참고 주석」(※)의 표본으로 앞 공백 1칸·내어쓰기 27pt 문단 셋과 앞 공백 5칸·내어쓰기 52pt 문단 둘을 섞고, 스타일은 앞의 꼴(예시 ※ 17문단 가운데 4문단)로
// 정의했다. 쓰는 AI 는 다수 꼴처럼 앞 공백 5칸으로 써 ※ 19문단의 둘째 줄이 첫 줄보다 왼쪽에서 시작했다 — 저장할 때는 아무 알림도 없었다.
// 놓임 꼴 = 앞 공백 수 + 첫 줄 들여쓰기·내어쓰기(pt) + 왼쪽 여백(pt). 내어쓰기는 '앞 공백 + 글머리' 폭에 맞춰 두는 값이라 앞 공백 수가 다른 문단은 같은 스타일로 쓸 수 없다.
// 읽기만 한다(문서를 고치지 않는다). 손으로 맞춘 예시는 내어쓰기가 조금씩 다르다(51.88·53.66·48.91pt) — 큰 쪽의 20%(적어도 4pt) 안은 같은 꼴로 묶는다.
import { inspectFormatting } from '../formatting.js';
import { paraMarker } from '../table-edit.js';

const LEAD = /^[\t 　\u2007\u00A0]*/u;
const r1 = (v) => Math.round(v * 10) / 10;
const NOTE_MAX = 6;      // 한 저장의 알림 수(갈래마다)
const REFS_MAX = 4;      // 알림 하나에 싣는 근거 주소 수

/** 문단의 놓임 꼴 { ref, lead, indent, left, marker, size, body } | null(글 없음·읽지 못함) */
export function paraPlacement(doc, ref) {
  let f; try { f = inspectFormatting(doc, ref, { fingerprint: false }); } catch { return null; }
  const text = String(f?.text ?? '');
  if (!text.trim()) return null;
  const p = f.paragraph || {};
  // 글이 가장 많은 글자 모양의 크기(같은 글머리라도 본문 15pt 항목과 상자 안 10pt 항목은 다른 역할이다)
  const sizes = new Map();
  for (const run of f.runs || []) { const n = [...String(run.text ?? '')].filter((ch) => ch.trim()).length; if (n) sizes.set(run.char?.sizePt ?? 0, (sizes.get(run.char?.sizePt ?? 0) || 0) + n); }
  const size = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
  const head = LEAD.exec(text)[0];
  // 앞머리에 탭이 든 문단은 공백만 든 문단과 다른 꼴이다(탭은 폭이 탭 자리로 정해진다 — 독립 검증: 탭 1개와 공백 1칸이 한 꼴로 묶였다)
  return { ref, lead: [...head].length, tab: head.includes('\t'), indent: Number(p.indentPt) || 0, left: Number(p.leftMarginPt) || 0, marker: paraMarker(text), size, body: !/\/n\d+/.test(ref) };
}

const near = (a, b) => a.lead === b.lead && !!a.tab === !!b.tab
  && Math.abs(a.indent - b.indent) <= Math.max(4, 0.2 * Math.max(Math.abs(a.indent), Math.abs(b.indent)))
  && Math.abs(a.left - b.left) <= 4;

/** 놓임 꼴 목록 → 같은 꼴 묶음 [{ lead, indent, left, refs:[…] }](문단 많은 차례, 같으면 먼저 나온 차례) */
export function placementGroups(list) {
  const groups = [];
  for (const x of list) {
    if (!x) continue;
    const g = groups.find((y) => near(y, x));
    if (g) { g.refs.push(x.ref); g.indents.push(x.indent); } else groups.push({ lead: x.lead, ...(x.tab ? { tab: true } : {}), indent: x.indent, left: x.left, refs: [x.ref], indents: [x.indent] });
  }
  // 보이는 내어쓰기 값은 묶음에서 가장 흔한 값(손으로 맞춘 예시의 51.88·53.66·48.91 가운데 51.88)
  const common = (list) => { const n = new Map(); for (const v of list) n.set(r1(v), (n.get(r1(v)) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0][0]; };
  return groups.map((g, i) => ({ ...g, i })).sort((a, b) => b.refs.length - a.refs.length || a.i - b.i).map(({ i, indents, ...g }) => ({ ...g, indent: common(indents) }));
}

/** 놓임 꼴 글: '앞 공백 5칸·내어쓰기 51.9pt' */
export function placementText(g) {
  const dent = g.indent < -0.5 ? `내어쓰기 ${r1(-g.indent)}pt` : g.indent > 0.5 ? `첫 줄 들여쓰기 ${r1(g.indent)}pt` : '들여쓰기 없음';
  return `앞 공백 ${g.lead}칸${g.tab ? '(탭 포함)' : ''}·${dent}${g.left > 0.5 ? `·왼쪽 여백 ${r1(g.left)}pt` : ''}`;
}
const refsText = (refs) => `${refs.slice(0, REFS_MAX).join(' · ')}${refs.length > REFS_MAX ? ' …' : ''}`;

/**
 * 작성 관례 역할마다 표본 문단의 놓임 꼴이 둘 이상으로 갈리는가.
 * specs = [{ name, samples:[{ example?, at:[주소…] }] }], docOf(example 번호) → 예시 문서.
 * @returns {[{ name, paragraphs, groups:[{ lead, indent, left, refs }] }]} 갈린 역할만(예시가 여럿이면 주소 앞에 '예시 n ')
 */
export function roleSampleSplits(docOf, specs) {
  const out = [];
  for (const { name, samples } of specs || []) {
    const list = [];
    for (const { example = 1, at } of samples || []) {
      let doc; try { doc = docOf(example); } catch { doc = null; }
      if (!doc) continue;
      for (const ref of at || []) { const x = paraPlacement(doc, ref); if (x) list.push(example > 1 ? { ...x, ref: `예시 ${example} ${ref}` } : x); }
    }
    const groups = placementGroups(list);
    // 앞 공백 수가 갈린 역할만 알린다 — 앞 공백이 같고 내어쓰기 값만 다른 표본(한 줄 제목 등)은 같은 글 꼴로 쓰이므로 세지 않는다
    if (new Set(groups.map((g) => `${g.lead}${g.tab ? 't' : ''}`)).size > 1) out.push({ name, paragraphs: list.length, groups });
  }
  return out;
}

/**
 * 역할 스타일의 정의 문단(styles[].from)이 예시의 같은 글머리·같은 글자 크기·같은 자리(본문/칸 안) 문단들 가운데 소수 꼴인가.
 * 가장 많은 꼴이 정의 문단의 꼴보다 2배 이상(그리고 3문단 이상)일 때만 낸다 — 글머리 없는 문단(제목·본문 글)은 견주지 않는다.
 * styles = [{ name, from, example? }], docOf(example 번호) → 예시 문서.
 * @returns {[{ name, from, marker, total, mine:{ lead, indent, left, refs }, top:{ … } }]}
 */
export function styleMinorityShapes(docOf, styles) {
  const out = [];
  const byExample = new Map();
  for (const s of styles || []) {
    if (typeof s?.from !== 'string' || !/^s\d+\/p\d+(?:\/n\d+)*$/u.test(s.from)) continue;
    const n = Number(s.example) || 1;
    if (!byExample.has(n)) byExample.set(n, []);
    byExample.get(n).push(s);
  }
  for (const [n, list] of byExample) {
    let doc; try { doc = docOf(n); } catch { doc = null; }
    if (!doc) continue;
    const defs = list.map((s) => ({ s, at: paraPlacement(doc, s.from) })).filter((x) => x.at && x.at.marker !== 'text' && x.at.marker !== 'blank');
    if (!defs.length) continue;
    // 같은 글머리로 시작하는 문단만 서식을 읽는다(문단마다 서식 조회는 비싸다 — 30쪽 예시 1,240문단)
    const wanted = new Set(defs.map((x) => x.at.marker));
    const pool = new Map();   // 글머리 → [놓임 꼴]
    let all; try { all = doc.paragraphs(); } catch { all = []; }
    for (const p of all) {
      const m = paraMarker(p.text);
      if (!wanted.has(m)) continue;
      const x = paraPlacement(doc, p.ref);
      if (!x) continue;
      if (!pool.has(m)) pool.set(m, []);
      pool.get(m).push(x);
    }
    for (const { s, at } of defs) {
      const peers = (pool.get(at.marker) || []).filter((x) => x.body === at.body && Math.abs(x.size - at.size) <= 0.5);
      const groups = placementGroups(peers);
      const mine = groups.find((g) => g.refs.includes(at.ref));
      const top = groups[0];
      if (!mine || !top || top === mine || (top.lead === mine.lead && !!top.tab === !!mine.tab) || top.refs.length < 3 || top.refs.length < mine.refs.length * 2) continue;
      // 가장 많은 꼴을 이 skill 의 다른 스타일이 이미 담았으면(꼴마다 스타일을 따로 둔 학습) 알리지 않는다
      if (defs.some((o) => o.s !== s && top.refs.includes(o.at.ref))) continue;
      out.push({ name: s.name, from: s.from, ...(n > 1 ? { example: n } : {}), marker: at.marker, total: peers.length, mine, top });
    }
  }
  return out.sort((a, b) => b.top.refs.length / b.mine.refs.length - a.top.refs.length / a.mine.refs.length);
}

/** 영수증 notes 글(사실 + 하는 법 — 막지 않는다) */
export function roleShapeNotes(splits, minorities) {
  const notes = [];
  for (const x of (splits || []).slice(0, NOTE_MAX)) {
    notes.push(`writing_roles 「${x.name}」 표본 ${x.paragraphs}문단의 놓임 꼴이 ${x.groups.length}가지로 갈린다 — ${x.groups.slice(0, 3).map((g) => `${placementText(g)} ${g.refs.length}문단(${refsText(g.refs)})`).join(' / ')}${x.groups.length > 3 ? ' / …' : ''}. `
      + '역할 스타일 하나는 한 꼴만 담는다(내어쓰기는 앞 공백·글머리 폭에 맞춘 값이라 앞 공백 수가 다른 글을 그 스타일로 쓰면 둘째 줄이 어긋난다) — 두 꼴을 다 쓸 것이면 꼴마다 역할·스타일을 따로 두고(styles 의 from 을 그 꼴 문단으로), 한 꼴만 쓸 것이면 표본을 그 꼴 문단으로 고른다');
  }
  if ((splits || []).length > NOTE_MAX) notes.push(`writing_roles 가운데 표본의 놓임 꼴이 갈린 역할이 ${splits.length - NOTE_MAX}개 더 있다 — ${splits.slice(NOTE_MAX, NOTE_MAX + 8).map((x) => `「${x.name}」`).join(' · ')}`);
  for (const x of (minorities || []).slice(0, NOTE_MAX)) {
    notes.push(`styles 「${x.name}」(from ${x.example ? `예시 ${x.example} ` : ''}${x.from} — ${placementText(x.mine)})은 예시에서 '${x.marker}' 로 시작하는 같은 크기 ${/\/n\d+/.test(x.from) ? '칸 안' : '본문'} 문단 ${x.total}개 가운데 ${x.mine.refs.length}개의 꼴이다 — 가장 많은 꼴은 ${placementText(x.top)}(${x.top.refs.length}개 — ${refsText(x.top.refs)}). `
      + '그 꼴로 쓸 글이 있으면 그 문단을 from 으로 한 스타일을 따로 둔다');
  }
  if ((minorities || []).length > NOTE_MAX) notes.push(`styles 가운데 정의 문단이 같은 글머리 문단의 소수 꼴인 스타일이 ${minorities.length - NOTE_MAX}개 더 있다 — ${minorities.slice(NOTE_MAX, NOTE_MAX + 8).map((x) => `「${x.name}」`).join(' · ')}`);
  return notes;
}
