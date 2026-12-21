// 엔진·편집기가 공유하는 순수 코드포인트 서식 투영(Node/DOM 의존성 없음).
import { charOps } from './diff.js';

// [hwpx-cowork] 2026-12-20 S-fill — 바뀌는 낱말 가운데에서 우연히 맞은 글자 한두 개(섬)는 원래 모양으로 남기지 않는다.
// 재시험 19 「수행기관 참여의사 확인서」: 예시 ' (   수행기관명   )은'(수행기관명 = 파란 기울임 자리 모양)을 fill 의 replace whole:true 로
// ' ((사)중소기업보안협의회)는' 으로 바꾸자 글자 diff 가 '수행기관명'의 '기'와 '중소기업'의 '기'를 맞춰, 새 기관명 가운데 '기' 한 글자만
// 파란 기울임으로 남았다(한/글 그림 artifacts/conduct-20261219/V-hangul/v4/zoom-r19-p46mid.png). 섬 = 앞뒤가 모두 글자를 지우는 바꿈이고
// 길이가 ISLAND 이하이며, 섬 글자와 바로 앞·뒤에서 지워지는 글자가 모두 같은 모양인 곳(지워지는 한 낱말 안의 글자)이다 — 그 섬은 바꿈에 합쳐
// 새 글자가 합친 구간의 다수 모양을 받는다. 앞·뒤 글자와 모양이 다른 섬(굵은 숫자 사이의 보통 '월' 같은 일부러 둔 모양)과 길게 맞은 글은 그대로다.
const ISLAND = 2;
function mergeIslands(ops, oldChars, fallback) {
  if (ops.length < 2) return ops;
  const idOf = (i) => oldChars[i]?.run?.charPr ?? fallback;
  const out = [{ ...ops[0] }];
  for (let k = 1; k < ops.length; k++) {
    const prev = out[out.length - 1]; const op = ops[k];
    const a = prev.end; const b = op.start; const gap = b - a;
    let island = gap > 0 && gap <= ISLAND && prev.end > prev.start && op.end > op.start;
    if (island) { const s = idOf(a); island = idOf(a - 1) === s && idOf(b) === s; for (let i = a; island && i < b; i++) if (idOf(i) !== s) island = false; }
    if (!island) { out.push({ ...op }); continue; }
    prev.text = prev.text + oldChars.slice(a, b).map((c) => c.ch).join('') + op.text;
    prev.end = op.end;
  }
  return out;
}

/** 교체의 같은 글자는 원래 모양, 새 글자는 삭제 구간의 다수 모양을 받는다(바뀌는 낱말 안에서 우연히 맞은 한두 글자는 바꿈에 합친다 — mergeIslands). */
export function replacementShapes(oldChars, text, fallback = '0') {
  const original = oldChars.map(c => c.ch).join(''); const out = []; let at = 0;
  const dominant = chars => { const counts = new Map(); for (const c of chars) { const id = c.run?.charPr ?? fallback; counts.set(id, (counts.get(id) || 0) + 1); } return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? fallback; };
  const base = dominant(oldChars);
  for (const op of mergeIslands(charOps(original, text), oldChars, fallback)) {
    while (at < op.start) out.push(oldChars[at++].run?.charPr ?? fallback);
    const removed = oldChars.slice(op.start, op.end);
    const left = oldChars[op.start - 1]?.run?.charPr; const right = oldChars[op.end]?.run?.charPr;
    const cp = removed.length ? dominant(removed) : left === right ? left ?? base : right ?? left ?? base;
    out.push(...Array.from(op.text, () => cp)); at = op.end;
  }
  while (at < oldChars.length) out.push(oldChars[at++].run?.charPr ?? fallback);
  return out;
}

/** runs=[{start,end,charPrId}], 반환=새 글의 코드포인트마다 모양 ID. */
export function projectTextFormats(oldText, newText, runs, fallback = '0') {
  const chars = Array.from(oldText, ch => ({ ch, run: { charPr: fallback } }));
  for (const run of runs) for (let i = run.start; i < Math.min(run.end, chars.length); i++) if (i >= 0) chars[i].run.charPr = run.charPrId;
  return replacementShapes(chars, newText, fallback);
}
