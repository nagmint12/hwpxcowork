// [hwpx-cowork] 2026-12-10 기관 서식 skill 가리키기(레인 L — 사용자 지시: 이름이 비슷한 skill 이 여럿일 때(예: '○○대 학위논문서식'·
// '○○대 데이터사이언스대학원 학위논문 서식'·'○○대 학위논문_추가수정버전') 사람이 정확히 가리키면 AI 가 헷갈리지 않고 그대로 쓰게. 기존 성능에 영향 없이 —
// 늘 실리는 지침·도구 설명은 그대로, 요청 내용(brief)에는 지시에 skill 이 보일 때만 한 칸이 붙는다).
// 순수 함수: 지시 글 + 그 사람에게 보이는 이 문서 종류의 기관 서식 skill 목록 → 가리킨 skill(refs)·비슷한 후보(candidates).
//  ① 정확한 가리킴: skill id(k + 12자) · /명령 · 「이름」(『』·"" 도 — 따옴표 안 글이 이름과 같을 때만, 빈칸·부호는 무시)
//  ② 이름 전체: 지시에 skill 이름 전체가 보이면(빈칸·부호가 달라도 — server/format-index.js nameHit ① 과 같은 맞춤). 자리가 겹치면 긴 이름이 이긴다
//     ('○○대 학위논문' 과 '○○대 학위논문_추가수정버전' 이 함께 맞으면 뒤엣것)
//  ③ 판: 가리킨 바로 뒤의 '판 3'·'3판'·'3번째 판'·'v3'·'버전 3'
//  ④ 비슷한 이름: ①② 가 하나도 없고 지시에 서식 낱말(서식·양식·skill …)이 있을 때만 — 이름 낱말 둘 이상이 지시 낱말과 앞머리가 맞는 skill 을 후보로(고르지 않는다)
//  같은 이름(빈칸·부호를 빼고 같다)의 skill 이 둘 이상이면 이름으로는 가릴 수 없다 — 후보(why 'same_name')로 돌려 id 로 고르게 한다
import { squash, PUNCT, MIN_NAME, aliasNorm } from './format-index.js';
export { aliasNorm };

const ASCII = /[a-z0-9]/;
const esc = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const chars = (s) => [...String(s ?? '')].length;
const SID_IN = /(?<![0-9a-z])k[0-9a-f]{12}(?![0-9a-z])/g;
// 가리킨 글 바로 뒤(빈칸·닫는 따옴표·괄호·'의'를 건너) — 판 번호
const VERSION_AFTER = /^[\s)\]」』"”’]*(?:의\s*)?[(\[]?\s*(?:(?:판|버전|ver\.?|v)\s*(\d{1,4})(?![0-9])|(\d{1,4})\s*(?:번째\s*)?판)/i;
// 서식을 정하는 지시의 표지 — 서식 낱말, 또는 'X(으)로 써/바꿔/고쳐/맞춰' 꼴
const FORMAT_WORD = /서식|양식|형식|스킬|skill|템플릿|틀|(?:으?로|에\s*맞게|대로)\s*(?:다시\s*)?(?:써|쓰|작성|바꿔|바꾸|고쳐|고치|맞춰|맞추|변환|정리)/i;
// 낱말 뒤에 붙어도 같은 낱말로 보는 글(조사·'○○대'↔'○○대학교')
const PARTICLE = /^(?:은|는|이|가|을|를|의|에|에서|에게|로|으로|와|과|도|만|이나|나|학교|대학교|대학원)?$/;
// 비슷한 이름 셈에서 빼는 흔한 낱말(이것만 같아서는 비슷하지 않다)
const GENERIC = new Set(['서식', '양식', '형식', '스킬', 'skill', '템플릿', '문서', '기관', '서식파일', '양식파일', '버전', '수정', '최종', '서식묶음', '묶음', '기관서식']);
// [hwpx-cowork] 2026-12-20 지시 글과 skill 이름의 별칭 넷(서식묶음·서식 묶음·기관 서식·기관서식)은 한 꼴로 바꾼 뒤 견준다(aliasNorm — server/format-index.js)
export const SKILL_REF_LIMITS = Object.freeze({ refs: 5, candidates: 5 });

const versionAt = (low, end) => { const m = VERSION_AFTER.exec(low.slice(end, end + 24)); return m ? Number(m[1] || m[2]) : null; };
const words = (s) => String(s).normalize('NFC').toLowerCase().split(new RegExp(`[${PUNCT}]+`)).filter((w) => chars(w) >= 2);
const commonPrefix = (a, b) => { const x = [...a]; const y = [...b]; let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i++; return i; };
/** 이름 낱말 w 가 지시 낱말들에 얼마나 보이나 → 맞은 글자 수(0 = 아님): 낱말 그대로(+ 조사), 또는 4자 이상 낱말의 앞 3자 이상('학위논문서식' ↔ '학위논문으로') */
function wordHit(w, tokens) {
  let best = 0;
  for (const t of tokens) {
    if (t.startsWith(w) && PARTICLE.test(t.slice(w.length))) return chars(w);
    const c = commonPrefix(w, t);
    if (c >= 3 && chars(w) >= 4 && c > best) best = c;
  }
  return best;
}

/** 이름 전체를 글자 사이 빈칸·부호를 건너뛰며 찾는 꼴(nameHit ① 과 같다) */
function wholeRe(name) {
  const cs = [...squash(aliasNorm(name))];
  if (cs.length < MIN_NAME) return null;
  return { len: cs.length, re: new RegExp(`${ASCII.test(cs[0]) ? '(?<![a-z0-9])' : ''}${cs.map(esc).join(`[${PUNCT}]*`)}${ASCII.test(cs.at(-1)) ? '(?![a-z0-9])' : ''}`, 'gu') };
}

/**
 * text: 지시 글. skills: [{id, name, command?}] — 그 사람에게 보이고 이 문서 종류인 기관 서식 skill.
 * → { refs: [{id, how:'id'|'command'|'quoted'|'name', version?}], candidates: [{id, why:'same_name'|'similar'}] } (지시에 나온 차례)
 */
export function findSkillRefs(text, skills) {
  const low = aliasNorm(text).toLowerCase();   // [2026-12-20] 별칭을 한 꼴로
  const out = { refs: [], candidates: [] };
  if (!low.trim() || !Array.isArray(skills) || !skills.length) return out;
  const found = new Map();   // id → {id, how, version?, at}
  const add = (k, how, at, end) => { if (!found.has(k.id)) { const v = versionAt(low, end); found.set(k.id, { id: k.id, how, ...(v ? { version: v } : {}), at }); } };
  const same = new Map();    // id → {id, why:'same_name', at}
  const byId = new Map(skills.map((k) => [k.id, k]));
  const byName = new Map();
  for (const k of skills) { const s = squash(aliasNorm(k.name)); if (s) { if (!byName.has(s)) byName.set(s, []); byName.get(s).push(k); } }
  // ① id
  for (const m of low.matchAll(SID_IN)) { const k = byId.get(m[0]); if (k) add(k, 'id', m.index, m.index + m[0].length); }
  // ① /명령(명령은 빈칸 없는 소문자 — server/chat-skills.js normCommand)
  for (const k of skills) {
    if (!k.command) continue;
    const m = new RegExp(`(?<![\\p{L}\\p{N}/])/${esc(String(k.command).toLowerCase())}(?![\\p{L}\\p{N}])`, 'u').exec(low);
    if (m) add(k, 'command', m.index, m.index + m[0].length);
  }
  // ① 「이름」·『이름』·"이름"
  for (const m of low.matchAll(/[「『"“]([^」』"”\n]{1,80})[」』"”]/gu)) {
    const ks = byName.get(squash(aliasNorm(m[1])));
    if (ks?.length === 1) add(ks[0], 'quoted', m.index, m.index + m[0].length);
    else if (ks?.length > 1) for (const k of ks) if (!same.has(k.id)) same.set(k.id, { id: k.id, why: 'same_name', at: m.index });
  }
  // ② 이름 전체 — 겹치는 자리는 긴 이름이 이긴다, 같은 자리·같은 길이(같은 이름)는 가릴 수 없다
  const hits = [];
  for (const k of skills) {
    if (found.has(k.id) || same.has(k.id)) continue;
    const w = wholeRe(k.name); if (!w) continue;
    for (const m of low.matchAll(w.re)) hits.push({ k, start: m.index, end: m.index + m[0].length, len: w.len });
  }
  hits.sort((a, b) => b.len - a.len || a.start - b.start);
  const taken = [];
  for (const h of hits) {
    const x = taken.find((t) => h.start < t.end && t.start < h.end);
    if (!x) { taken.push({ ...h, ks: [h.k] }); continue; }
    if (x.start === h.start && x.end === h.end && x.len === h.len && !x.ks.includes(h.k)) x.ks.push(h.k);
  }
  for (const t of taken) {
    if (t.ks.length === 1) add(t.ks[0], 'name', t.start, t.end);
    else for (const k of t.ks) if (!found.has(k.id) && !same.has(k.id)) same.set(k.id, { id: k.id, why: 'same_name', at: t.start });
  }
  const byAt = (a, b) => a.at - b.at;
  out.refs = [...found.values()].sort(byAt).slice(0, SKILL_REF_LIMITS.refs).map(({ at, ...r }) => r);
  out.candidates = [...same.values()].sort(byAt).slice(0, SKILL_REF_LIMITS.candidates).map(({ at, ...c }) => c);
  // ④ 비슷한 이름 — 가리킨 것이 하나도 없고 서식을 말하는 지시일 때만
  if (!out.refs.length && !out.candidates.length && FORMAT_WORD.test(low)) out.candidates = similarSkills(low, skills).map((c) => ({ id: c.id, why: 'similar' }));
  return out;
}

/** 이름 낱말(흔한 낱말 빼고) 둘 이상이 글의 낱말과 맞는 skill(이름 낱말이 하나면 그 하나) — 맞은 글자 수가 많은 차례 → [{id, score}] */
export function similarSkills(text, skills, limit = SKILL_REF_LIMITS.candidates) {
  const tokens = words(aliasNorm(text));
  const scored = [];
  for (const k of skills || []) {
    const ws = words(aliasNorm(k.name)).filter((w) => !GENERIC.has(w));
    if (!ws.length) continue;
    let hit = 0; let score = 0;
    for (const w of ws) { const n = wordHit(w, tokens); if (n) { hit += 1; score += n; } }
    if (hit >= 2 || (ws.length === 1 && hit === 1)) scored.push({ id: k.id, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** skill_assign 의 skill 글에서 따옴표를 걷고 끝의 판 번호를 뗀다 — '「○○대 학위논문서식」 판 3' → { key:'○○대 학위논문서식', version:3 } */
export function splitSkillKey(raw) {
  let s = String(raw ?? '').normalize('NFC').trim();
  let version = null;
  const m = /\s*(?:[(\[]\s*)?(?:(?:판|버전|ver\.?|v)\s*(\d{1,4})|(\d{1,4})\s*(?:번째\s*)?판)\s*[)\]]?\s*$/i.exec(s);
  if (m && m.index > 0) { version = Number(m[1] || m[2]); s = s.slice(0, m.index).trim(); }
  s = s.replace(/^[「『"“]\s*/, '').replace(/\s*[」』"”]$/, '').trim();
  return { key: s, version };
}
