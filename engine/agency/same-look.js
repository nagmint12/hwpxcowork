// [hwpx-cowork] 2026-12-14 같은 꼴의 역할 가르기(사용자 지시 — '제목·장 제목·본문·주석이 모두 같은 글꼴·크기(예: Noto Sans KR 11pt)여도 AI 가 가린
// 역할은 따로 스타일이어야 한다 — 차례(목차)는 스타일로 모은다. 이 부분은 명확해야 한다').
// 같은 꼴(문단 모양·글자 모양이 같은 문단)을 여러 역할이 쓰면 꼴로는 문단의 역할을 가르지 못한다. 차례:
//   ① AI 가 적은 문단(styles[].from · peers 목록) ② 글머리(※ · * · 1. · □ …) ③ peers 목록으로 문단을 다 적은 역할은 적지 않은 문단에 넓히지 않는다
//   ④ 영역 머리(AI 가 준 frame.regions 의 from) ⑤ 글의 생김(짧고 문장 끝 부호가 없는 제목 꼴 / 문장) ⑥ 표본이 문서의 첫 글 하나뿐인 역할(문서 제목)은 뒤 문단에 넓히지 않는다
//   — 하나로 좁혀지면 그 역할, 아니면 가르지 못한 문단으로 알린다(영수증 notes — AI 가 peers 로 적는다). 학습 초안(draft.js)·예시 표시(style-from.js)·문서 틀(frame.js)이 함께 쓴다
import { roleMark } from './draft.js';

const HEAD_MAX = 40;
// 문장 끝: 마침표·물음표·느낌표·말줄임(닫는 따옴표·괄호가 뒤에 와도), '…다'(마침표 없이 끝낸 평서문), 개조식 끝 '…있음·…함·…임·…됨'(앞 글자가 한글일 때)
const SENTENCE_END = /(?:[.。!?！？…]|다|[가-힣][음함임됨])["'”’」』)\]]*$/u;

/** 글의 생김 — 'head'(40자 이하, 문장 끝 부호 없음: 제목 꼴) · 'sentence'(그 밖) · 빈 글은 null */
export function textKind(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  return [...t].length <= HEAD_MAX && !SENTENCE_END.test(t) ? 'head' : 'sentence';
}

const top = (list) => { const n = new Map(); for (const v of list) n.set(v, (n.get(v) || 0) + 1); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]; };

/**
 * 역할의 근거 — samples = 그 역할로 정한 문단 [{ ref, text }], heads = 영역 머리 주소 Set(모르면 null), firstRef = 문서의 첫 글 문단 주소
 * → { mark, kind, head, firstOnly }
 */
export function roleEvidence(samples, { heads = null, firstRef = null, listed = false } = {}) {
  const texts = samples.filter((s) => String(s.text ?? '').trim());
  return {
    mark: top(texts.map((s) => roleMark(s.text))) ?? '',
    kind: top(texts.map((s) => textKind(s.text))) ?? null,
    head: heads ? top(samples.map((s) => heads.has(s.ref))) ?? null : null,
    firstOnly: !listed && samples.length === 1 && samples[0].ref === firstRef,
    listed: !!listed,
  };
}

/** 문단의 근거 → { mark, kind, head } */
export function paragraphEvidence(ref, text, { heads = null } = {}) {
  return { mark: roleMark(text), kind: textKind(text), head: heads ? heads.has(ref) : null };
}

/**
 * 같은 꼴 역할 가운데 문단의 역할 — roles = [{ ...역할, ev: roleEvidence }], para = paragraphEvidence
 * → { role } (하나로 좁혀짐) 또는 { candidates } (가르지 못함 — 글머리가 맞는 역할이 없으면 빈 목록,
 *   글머리는 맞으나 모두 넓히지 않는 역할이면 빈 목록 + excluded = 그 역할들)
 */
export function pickSameLook(para, roles) {
  let c = roles.filter((r) => (r.ev.mark ?? '') === (para.mark ?? ''));
  if (!c.length) return { candidates: [] };
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — '적은 역할(peers 로 문단을 다 적은 역할)은 넓히지 않음'·'첫 글뿐인 역할(문서 제목)은 넓히지 않음'은
  // 후보가 하나만 남아도 늘 뺀다(예전: 좁히기가 후보 하나에서 멈춰, 글머리가 같은 역할이 제목 하나뿐이면 본문 문장이 「제목」이 됐다).
  // 빼고 남는 역할이 없으면 가르지 못한 문단(부르는 쪽이 고칠 수 있는 알림으로 — 역할을 정하지 않는다). 영역 머리·글 생김은 예전처럼 무른 거르기
  const kept = c.filter((r) => !r.ev.listed && !r.ev.firstOnly);
  if (!kept.length) return { candidates: [], excluded: c };
  c = kept;
  const narrow = (pred) => { if (c.length < 2) return; const n = c.filter(pred); if (n.length) c = n; };
  if (para.head != null) narrow((r) => r.ev.head === para.head);
  if (para.kind) narrow((r) => r.ev.kind === para.kind);
  return c.length === 1 ? { role: c[0] } : { candidates: c };
}

/**
 * peers 목록 풀기 — ['s0/p6', 's0/p11..s0/p12', 's0/p3/n1', 's0/p3/n1..n6'] → 주소 목록(차례·겹침 정리, max 개까지). 범위는 같은 구역의 본문 문단만.
 * 잘못된 꼴은 { bad } 로 돌려준다(부르는 쪽이 오류 자리를 붙인다)
 */
export function expandPeerRefs(list, max = 400) {
  const out = []; const seen = new Set(); let cut = 0;
  // [hwpx-cowork] 2026-12-14 검증 지적: 범위가 커도 max 개가 차면 멈춘다(예전: 's0/p0..s0/p100000000' 하나에 7초 — 서버가 멈춤), 넘친 수는 cut 으로 알린다
  const add = (ref) => { if (seen.has(ref)) return true; if (out.length >= max) { cut++; return false; } seen.add(ref); out.push(ref); return true; };
  for (const raw of list || []) {
    const s = String(raw ?? '').trim();
    const range = /^s(\d+)\/p(\d+)\s*\.\.\s*(?:s(\d+)\/)?p(\d+)$/u.exec(s);
    if (range) {
      const [, sa, a, sb, b] = range;
      if (sb != null && sb !== sa) return { bad: s, why: '범위는 같은 구역 안에서만 적는다' };
      const from = Number(a); const to = Number(b);
      if (to < from) return { bad: s, why: '범위의 끝이 시작보다 앞이다' };
      for (let i = from; i <= to; i++) if (!add(`s${sa}/p${i}`)) { cut += to - i; break; }
      continue;
    }
    // [hwpx-cowork] 2026-12-18 칸·글상자 안 범위 's0/p3/n1..n6'(또는 '..s0/p3/n6') — 같은 칸 안 문단 차례. 샘플 30개 평가: 01·24 가 이 꼴로 줘 거절됐다
    const nested = /^(s\d+\/p\d+(?:\/n\d+)*)\/n(\d+)\s*\.\.\s*(?:(s\d+\/p\d+(?:\/n\d+)*)\/)?n(\d+)$/u.exec(s);
    if (nested) {
      const [, parent, a, parent2, b] = nested;
      if (parent2 != null && parent2 !== parent) return { bad: s, why: '칸 안 범위는 같은 칸(같은 상위 주소) 안에서만 적는다' };
      const from = Number(a); const to = Number(b);
      if (to < from) return { bad: s, why: '범위의 끝이 시작보다 앞이다' };
      for (let i = from; i <= to; i++) if (!add(`${parent}/n${i}`)) { cut += to - i; break; }
      continue;
    }
    if (!/^s\d+\/p\d+(?:\/n\d+)*$/u.test(s)) return { bad: s, why: "주소 꼴은 's0/p6' · 범위 's0/p11..s0/p12' · 칸 안 범위 's0/p3/n1..n6'" };
    add(s);
  }
  return cut ? { refs: out, cut } : { refs: out };
}
