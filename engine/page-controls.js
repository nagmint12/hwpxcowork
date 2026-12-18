// [hwpx-cowork] 2026-12-14 쪽 배치(엔진 getPageTextLayout 의 runs · getPageControlLayout 의 controls) 가운데 본문 문단에 놓인 것 — 한 곳.
// 쓰는 곳: server/mcp2/page-facts.js(쪽 사실표) · server/layout-worker.js(서식이 정한 새 쪽·장 끝 줄만 남은 쪽·거의 빈 쪽의 문단 주소·쪽 맞추기 분석·
// 기관 서식 학습의 문단 끝 쪽 paraPages). 쪽 배치에서 '이 쪽에 놓인 본문 문단'을 세는 새 길도 이것을 거친다.
// 엔진은 표 칸 안 표를 parentParaIdx 없이 칸 문단 번호(paraIdx)로 낸다(12-14 실측 — 32쪽 공고문 s1/p8 표 칸 안 표가 paraIdx 57·16:
// 그 번호의 본문 문단이 20·22·26·28쪽에 있는 것으로 잡혔다). 그래서 다른 문단의 표 상자 안에 통째로 든 개체는 본문 문단의 것으로 세지 않는다 —
// 글 앞·뒤에 떠 있는 개체(표 위에 얹은 직인 그림 등 wrap behindText·inFrontOfText)는 제 문단의 것 그대로.

/** paraIdx 가 이보다 크면 머리말·꼬리말·쪽 번호(본문 문단이 아님 — 0xFFFFFFFF) */
export const HF = 0x7fffffff;
/** 본문 문단(또는 그 문단의 개체)의 줄·개체 — 표 칸·글상자 안 글 줄은 parentParaIdx 가 있다 */
export const topLevel = (x) => x.paraIdx != null && x.paraIdx < HF && x.parentParaIdx == null;
const FLOAT = new Set(['behindText', 'inFrontOfText']);
const inside = (c, t) => c.x >= t.x - 0.5 && c.y >= t.y - 0.5 && c.x + c.w <= t.x + t.w + 0.5 && c.y + c.h <= t.y + t.h + 0.5;
/** 쪽의 개체 가운데 본문 문단에 놓인 것(topLevel + 다른 문단의 표 상자 안에 통째로 든 떠 있지 않은 개체 빼기) */
export function bodyControls(controls) {
  const tops = (controls || []).filter(topLevel);
  const tables = tops.filter((t) => t.type === 'table');
  if (!tables.length) return tops;
  return tops.filter((c) => FLOAT.has(c.wrap) || !tables.some((t) => t !== c && (t.secIdx !== c.secIdx || t.paraIdx !== c.paraIdx) && inside(c, t)));
}
