// [hwpx-cowork] 2026-12-11 기관 서식 학습의 쪽 배치(사용자 지시 — 새 쪽 시작은 사람도 판단하는 기준이다: 빈 문단을 여러 개 채워 다음 글을 새 쪽으로 넘긴 자리를
// 빈 문단 수가 아니라 '새 쪽 시작'으로 배운다 — engine/agency/spacing.js spacingCounter 의 pages). 예시 문서를 조판 작업자(server/layout-worker.js paraPages)로
// 한 번 조판해 본문 문단마다 첫 줄 쪽·끝 줄 쪽을 읽는다. 쪽 수 어림이 꺼졌거나 작업자가 바쁘면 쪽 배치 없이(예전처럼) 세고 그 까닭을 돌려준다.
import { layoutChecker, pageEstimateEnabled } from './layout-check.js';

// 기다림 한도 = 쪽 수 어림과 같은 칸(config.verify.pages.waitMs — server/page-estimate.js LIMITS 의 기본 20초). page-estimate.js 는 service.js 를 부르므로
// 여기서 들이지 않는다(agency-skill.js 를 먼저 읽으면 순환이 된다)
const limitsOf = (cfg) => {
  const v = cfg?.verify?.pages && typeof cfg.verify.pages === 'object' ? cfg.verify.pages : {};
  return { waitMs: Number.isFinite(v.waitMs) ? v.waitMs : 20000, timeoutMs: Math.max(Number.isFinite(v.checkBudgetMs) ? v.checkBudgetMs : 20000, 20000) };
};

/** 작업자 결과 → spacingCounter 의 pages({ first(구역, 문단), last(구역, 문단) } — 모르는 문단은 null) */
export function pageLookup(data) {
  const at = (arr, s, p) => (Array.isArray(arr?.[s]) && Number.isInteger(arr[s][p]) ? arr[s][p] : null);
  return { first: (s, p) => at(data.first, s, p), last: (s, p) => at(data.last, s, p) ?? at(data.first, s, p) };
}

/**
 * docs = [{ n(예시 번호), bytes }] → { of(n) → pages | null, missing:[{ n, why }] }
 * 예시마다 차례로(작업자는 하나 — 바쁘면 그 예시만 빼고 알린다)
 */
export async function examplePages(cfg, docs) {
  const found = new Map(); const missing = [];
  if (!pageEstimateEnabled(cfg)) return { of: () => null, missing: docs.map((d) => ({ n: d.n, why: '조판 어림이 꺼져 있다' })) };
  const lim = limitsOf(cfg);
  for (const d of docs) {
    const r = await layoutChecker().paraPages(d.bytes, lim);
    if (r?.ok && r.data?.first) found.set(d.n, pageLookup(r.data));
    else missing.push({ n: d.n, why: r?.reason === 'busy' ? '조판 작업자가 바빴다' : r?.reason === 'timeout' ? '조판이 시간 안에 끝나지 않았다' : `조판하지 못했다${r?.error ? `(${String(r.error).slice(0, 80)})` : ''}` });
  }
  return { of: (n) => found.get(n) ?? null, missing };
}
