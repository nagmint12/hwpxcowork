// [hwpx-cowork] 2026-12-10 남은 틀 글 판정(서식 점검 §5.3 '남은 틀 글' — server/format-check.js, 학습 초안의 안내 문구 표시 §5.4 도 이 함수를 쓴다).
// 서식 파일·양식에서 옮겨 온 글 가운데 채우지 않은 자리 표시(○○○·{{…}}·[ ])와, 양식이 글로 적어 둔 작성 안내('(16pt)'·'~를 기재' 꼴)를 글에서 찾는다.
// 순수 함수 — 문서를 읽지 않는다(문단 글만 받는다). 판정은 꼴(글자 모양)로만 하고, 서식마다의 금지 목록은 두지 않는다.
//
// 입력·출력:
//   leftoverKinds(text, { known?, source?, keep? }) → [{ kind: 'placeholder'|'guide', match, index, why }]  (한 문단 글 — 차례대로, 겹치는 일치는 앞의 것만)
//   findLeftovers([{ ref, text }], { known?, limit?, source?, keep? }) → [{ ref, kind, match, index, why }]   (문단마다 leftoverKinds — 문서 차례)
//   known: 학습 때 안내 문구로 표시해 둔 글(문자열 배열 — 그 글이 문단에 그대로 있으면 'guide', why '학습 때 표시한 안내 문구')
//   source(2026-12-11 레인 W): 지정 서식 예시의 글(문단 글을 이은 것 — 공백은 하나로). 주면 '작성 안내 문장'(…를 기재·…를 작성할 것)은 그 글이 예시에도 있을 때만 센다
//     — 새로 쓴 안내문의 '…구분하여 기재' 같은 끝맺음을 틀 글로 세던 오탐(실험 8 점검 A4: 4건). 자리 표시·괄호 안 서식 지정은 예전대로 꼴로 센다
//   keep: 남은 틀 글로 세지 않을 글(skill 의 leftover.keep — 그 글을 품거나 그 글 안에 든 일치는 뺀다)
// why 는 사람이 읽는 판정 까닭 한 마디('자리 표시 ○○○' 등) — 영수증·점검 목록에 그대로 싣는다.

// 자리 표시: 같은 표시 글자가 셋 이상 이어진 것(○○○·OOO·XXX·△△△ — 날짜 '20○○.' 처럼 둘인 것도 ○·◯ 는 받는다), {{이름}}, 빈 대괄호 [ ]·[　]
const PLACEHOLDERS = [
  { re: /[○◯]{2,}/gu, why: '자리 표시 ○○' },
  { re: /(?<![A-Za-z])(?:O{3,}|X{3,}|x{3,})(?![A-Za-z])/gu, why: '자리 표시 OOO·XXX' },
  { re: /[△□◇＊*]{3,}/gu, why: '자리 표시 기호 셋 이상' },
  { re: /\{\{[^{}\n]{0,60}\}\}/gu, why: '자리 표시 {{…}}' },
  { re: /\[[\s　]*\]|【[\s　]*】|〔[\s　]*〕/gu, why: '빈 괄호 자리 [ ]' },
];
// 작성 안내: 괄호 안 글자 크기·서식 지정('(16pt)', '(휴먼명조 16pt, 굵게)', '(가운데 정렬)')
const FORMAT_WORD = '(?:\\d{1,2}(?:\\.\\d)?\\s*(?:pt|포인트|point)|글꼴|굵게|진하게|기울임|가운데\\s*정렬|중앙\\s*정렬|왼쪽\\s*정렬|오른쪽\\s*정렬|양쪽\\s*정렬|줄\\s*간격|자간|장평|들여\\s*쓰기|내어\\s*쓰기)';
const GUIDE_PAREN = new RegExp(`[(（][^()（）\\n]{0,40}${FORMAT_WORD}[^()（）\\n]{0,40}[)）]`, 'giu');
// 작성 안내 문장: '…를 기재'·'…을 입력하십시오'·'…를 작성할 것'·'…은 중앙에 균형있게 표시' 꼴 — 문단의 마지막 마디가 그 말로 끝날 때만.
// 본문 글의 '…를 기재하였다' 같은 서술은 받지 않는다(끝이 명령·명사형인 것만)
const GUIDE_END = String.raw`(?:하십시오|하시오|하세요|해\s*주십시오|해\s*주세요|할\s*것|요망|바람|바랍니다|함)?`;
const WRITE_TAIL = new RegExp(String.raw`(?:(?:기재|기입|입력|작성)\s*${GUIDE_END}|(?:적어|써|채워)\s*넣\s*(?:으십시오|으시오|으세요|어\s*(?:주세요|주십시오)|을\s*것|기))[\s.。)）]*$`, 'u');
const MARK_TAIL = new RegExp(String.raw`(?:표시|삭제|생략|수정|지움|지우)\s*${GUIDE_END}[\s.。)）]*$`, 'u');
// 명사형으로 끝난 '…표시'·'…삭제' 는 서식 낱말(줄·가운데·정렬·글자 크기…)이 함께 있거나 명령 꼴로 끝나야 안내로 본다 — 보고서의 '현황 표시' 같은 개조식 글과 가르기
const LAYOUT_WORD = /(?:줄|행|칸|쪽|가운데|중앙|왼쪽|오른쪽|좌측|우측|정렬|균형|글꼴|글자\s*크기|\d+\s*pt|포인트|간격|들여|여백|띄어|빈\s*줄|제목|부제)/u;
const STRONG_END = /(?:하십시오|하시오|하세요|해\s*주십시오|해\s*주세요|할\s*것|요망|바람|바랍니다)[\s.。)）]*$/u;
const OBJECT = /[을를은는에]\s/u;

/** 글의 마지막 마디(마침표·물음표 뒤 — 80자까지) */
function lastClause(s) {
  const t = s.trim();
  const cut = Math.max(t.lastIndexOf('. ', t.length - 2), t.lastIndexOf('。'), t.lastIndexOf('? '), t.lastIndexOf('! '));
  const c = (cut >= 0 ? t.slice(cut + 1) : t).trim();
  return c.length <= 80 ? c : '';
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 한 문단 글 → 남은 틀 글 [{ kind, match, index, why }](차례대로, 겹치는 일치는 앞의 것만) */
export function leftoverKinds(text, { known = [], source = null, keep = [] } = {}) {
  const s = String(text ?? '');
  if (!s.trim()) return [];
  const hits = [];
  for (const { re, why } of PLACEHOLDERS) {
    re.lastIndex = 0;
    for (const m of s.matchAll(re)) hits.push({ kind: 'placeholder', match: m[0], index: m.index, why });
  }
  for (const m of s.matchAll(GUIDE_PAREN)) hits.push({ kind: 'guide', match: m[0], index: m.index, why: '괄호 안 서식 지정' });
  const tail = lastClause(s);
  if (tail && OBJECT.test(tail) && (WRITE_TAIL.test(tail) || (MARK_TAIL.test(tail) && (STRONG_END.test(tail) || LAYOUT_WORD.test(tail))))
    && (typeof source !== 'string' || source.includes(clean(tail))))
    hits.push({ kind: 'guide', match: tail, index: s.lastIndexOf(tail), why: '작성 안내 문장' });
  for (const k of known || []) {
    const want = clean(k);
    if (want.length < 2) continue;
    const at = s.indexOf(want);
    if (at >= 0) hits.push({ kind: 'guide', match: want, index: at, why: '학습 때 표시한 안내 문구' });
  }
  hits.sort((a, b) => a.index - b.index || b.match.length - a.match.length);
  const keeps = (keep || []).map(clean).filter((k) => k.length >= 1);
  const kept = (h) => {
    const m = clean(h.match);
    return keeps.some((k) => {
      if (m.includes(k)) return true;
      if (!k.includes(m)) return false;
      const before = s.slice(0, h.index).replace(/\s+/g, ' ');
      const after = s.slice(h.index + h.match.length).replace(/\s+/g, ' ');
      for (let i = k.indexOf(m); i >= 0; i = k.indexOf(m, i + 1)) {
        if (before.endsWith(k.slice(0, i)) && after.startsWith(k.slice(i + m.length))) return true;
      }
      return false;
    });
  };
  const out = []; let end = -1;
  for (const h of hits) { if (h.index < end || (keeps.length && kept(h))) continue; out.push(h); end = h.index + h.match.length; }
  return out;
}

/** 문단들 [{ ref, text }] → [{ ref, kind, match, index, why }](문서 차례, limit 개까지) */
export function findLeftovers(paras, { known = [], limit = Infinity, source = null, keep = [] } = {}) {
  const out = [];
  for (const p of paras || []) {
    for (const h of leftoverKinds(p?.text, { known, source, keep })) {
      out.push({ ref: p.ref, ...h });
      if (out.length >= limit) return out;
    }
  }
  return out;
}
