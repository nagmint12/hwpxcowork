// [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔 = 그 꼴의 것인가, 예시 그 자리의 것인가(2차 작성 평가 18 — 사용자 지시 '18번 뼈대 쪽 나눔 문제도 고쳐줘').
// 「번호 제목 띠」 뼈대를 예시 첫 띠 문단(쪽 나눔 있음)에서 떠, 넣은 띠 19개가 모두 새 쪽에서 시작해 쪽마다 25~60% 만 찼다. 예시의 같은 띠 20개 가운데
// 7개는 쪽 중간에서 시작한다 — 쪽 나눔은 띠의 꼴이 아니라 자리마다 작성자가 정한 것이다.
// 판정: 예시에서 뼈대 첫 문단과 같은 꼴(engine/agency/skeleton.js leadBreakEvidence)인 문단 가운데 쪽 나눔이 없고, 예시를 조판해 보아(server/agency-pages.js —
// 학습의 새 쪽 근거와 같은 조판 작업자) 앞 문단 끝과 같은 쪽에서 시작하는 것이 하나라도 있으면 뼈대의 쪽 나눔을 빼고 넣는다(새 쪽은 page_break_before:true 로 정한다).
// 예시가 모두 새 쪽(쪽 나눔·구역 맨 앞·흐름으로 쪽 맨 위)이면 그대로 둔다. 조판을 못 하면(어림 끔·작업자 바쁨) 예전대로 둔다 — 쪽 나눔을 잘못 빼면 서식의 첫 줄이 앞 쪽에 붙는다.
import { createHash } from 'node:crypto';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { leadBreakEvidence } from '../engine/agency/skeleton.js';
import { examplePages } from './agency-pages.js';
import { exampleResource } from './agency-example.js';

const MEMO_MAX = 64;
const memo = new Map();   // 묶음 열쇠|예시|뼈대 시작 → Promise<결정>
const pageMemo = new Map();   // 묶음 열쇠|예시 → Promise<{ pages, doc } | null>

const leadBreaksIn = (bytes) => {
  const doc = new HwpxDoc(containerFromBytesSync(bytes));
  const sec = doc.sections.find((s) => s.bodyParas.length > 1) || doc.sections[0];
  const p = sec?.bodyParas[1];
  return !!(p && /\spageBreak="1"/.test(sec.xml.slice(p.start, sec.xml.indexOf('>', p.start))));
};
const remember = (map, key, make) => {
  if (!map.has(key)) {
    if (map.size >= MEMO_MAX) map.delete(map.keys().next().value);
    const v = make();
    map.set(key, v);
    Promise.resolve(v).catch(() => map.delete(key));
  }
  return map.get(key);
};
export const bundleKey = (entry, bytes) => entry?.skillRef?.sha || createHash('sha256').update(bytes).digest('hex').slice(0, 24);

/**
 * bundle = server/agency-look.js agencyBundle 의 결과(+ key), meta = manifest.skeletons 의 그 뼈대.
 * → { drop:false, why } | { drop:true, starts, of, mid:[예시 주소] }
 */
export function skeletonLeadDecision(cfg, bundle, meta, resource) {
  const n = Number(meta?.example) || 1;
  const key = `${bundle.key}|${n}|${meta?.from}|${resource}`;
  return remember(memo, key, async () => {
    if (!/^s\d+\/p[1-9]\d*$/.test(String(meta?.from || ''))) return { drop: false, why: 'lead' };   // 구역 맨 앞 뼈대(구역 첫 줄부터) — 늘 새 쪽
    if (!leadBreaksIn(await bundle.bytes(resource))) return { drop: false, why: 'no_break' };
    const exRes = exampleResource(n);
    const ex = await remember(pageMemo, `${bundle.key}|${n}`, async () => {
      const bytes = await bundle.bytes(exRes);
      return { doc: new HwpxDoc(containerFromBytesSync(bytes)), bytes, pages: null };
    });
    const ev = leadBreakEvidence(ex.doc, meta.from);
    if (!ev || ev.instances < 2 || ev.breaks >= ev.instances) return { drop: false, why: 'all_break', ...(ev ? { starts: ev.breaks, of: ev.instances } : {}) };
    // 쪽 나눔 없는 같은 꼴 문단 — 흐름으로 쪽 맨 위에 오는지 조판으로 본다(한 번 조판해 묶음 열쇠로 기억)
    if (!ex.pages) {
      const r = await examplePages(cfg, [{ n, bytes: ex.bytes }]);
      if (!r.of(n)) return { drop: false, why: r.missing[0]?.why || 'no_layout' };
      ex.pages = r.of(n);
    }
    const mid = [];
    for (const ref of ev.refs) {
      if (ref.endsWith('*')) continue;
      const [, s, i] = /^s(\d+)\/p(\d+)$/.exec(ref).map(Number);
      const first = ex.pages.first(s, i), prevLast = i > 0 ? ex.pages.last(s, i - 1) : null;
      if (first != null && prevLast != null && first === prevLast) mid.push(ref);
    }
    if (!mid.length) return { drop: false, why: 'flow_tops', starts: ev.instances, of: ev.instances };
    return { drop: true, starts: ev.instances - mid.length, of: ev.instances, mid: mid.slice(0, 8) };
  });
}
