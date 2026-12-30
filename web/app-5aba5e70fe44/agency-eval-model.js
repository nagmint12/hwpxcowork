// [hwpx-cowork] 2026-12-19 기관 서식 서식 평가 화면의 순수 함수(agency-eval.js 가 쓴다 — Vue 없이 Node 시험 tests/agency_eval_web.test.mjs 에서도 읽는다).
// 서버 계약: GET /api/skills/:id/evaluation(server/agency-eval-service.js statusOf — COMMON §11). 평가는 판단 자료다 — 통과·불합격 말을 만들지 않는다.

/** 차이 종류 → 화면 말(서버 FIDELITY_KINDS 차례) */
export const KIND_LABEL = { text: '글', style: '스타일', shape: '모양', table: '표', object: '개체', code: '조판 부호', page_part: '쪽 설정', section: '구역' };   // [hwpx-cowork] 2026-12-21 Q2 4-B section = Word 평가(server/docx-eval.js)의 구역 설정·쪽/구역 나눔
export const KINDS = Object.keys(KIND_LABEL);

/** 쪽 설정(page_parts) 칸 → 화면 말 */
export const PART_LABEL = { header: '머리말', footer: '꼬리말', page_number: '쪽 번호', hide: '감추기', new_page_number: '새 쪽 번호', section: '구역', paper: '용지', margin: '여백', start_num: '시작 번호',
  first_page: '첫 쪽 머리말·꼬리말', even_pages: '짝수 쪽 머리말·꼬리말', number_format: '쪽 번호 꼴', section_start: '구역 시작' };   // [hwpx-cowork] 2026-12-21 Q2 4-B 뒤 넷 = Word 구역 설정(server/docx-eval.js SECTION_KEYS)

/** 상태 표지 하나: { text, cls } — 끝났지만 낡았으면 '낡음' 하나로 */
export function statusChip(st) {
  const s = st?.status || 'none';
  if (s === 'queued') return { text: '대기', cls: 'ph-wait' };
  if (s === 'running') return { text: '평가 중', cls: 'ph-run' };
  if (s === 'failed') return { text: '실패', cls: 'ph-fail' };
  if (s === 'done') return st.stale ? { text: '낡음', cls: 'ph-late' } : { text: '끝남', cls: 'ph-ok' };
  return { text: '없음', cls: '' };
}

/** 도는 중인가(다시 묻기를 켤 때) */
export const isBusy = (st) => st?.status === 'queued' || st?.status === 'running';

/** 영역 하나의 판정: 'same' | 'minor' | 'major' | 'skipped' */
export function regionClass(g) {
  if (!g) return 'skipped';
  if (g.verdict === 'skipped') return 'skipped';
  if (g.verdict === 'same') return 'same';
  return g.minor_only ? 'minor' : 'major';
}
export const REGION_LABEL = { same: '같음', minor: '작은 차이', major: '큰 차이', skipped: '건너뜀' };

/** 영역 안 큰 차이 수(diff_kinds 의 major 합 — 없으면 보인 diffs 에서) */
export function majorCount(g) {
  const k = g?.diff_kinds;
  if (k && typeof k === 'object') return Object.values(k).reduce((n, x) => n + (Number(x?.major) || 0), 0);
  return (g?.diffs || []).filter((d) => !d.minor).length;
}
export function minorCount(g) {
  const k = g?.diff_kinds;
  if (k && typeof k === 'object') return Object.values(k).reduce((n, x) => n + (Number(x?.minor) || 0), 0);
  return (g?.diffs || []).filter((d) => d.minor).length;
}

/** 요약 수: { regions, same, minor, major, skipped } — summary 가 없으면 영역 목록에서 센다 */
export function summaryCounts(result) {
  const regions = Array.isArray(result?.regions) ? result.regions : [];
  const s = result?.summary;
  if (s && Number.isFinite(s.regions)) {
    const same = Number(s.regions_same) || 0, minor = Number(s.regions_same_but_minor) || 0, skipped = Number(s.regions_skipped) || 0;
    return { regions: s.regions, same, minor, skipped, major: Math.max(0, s.regions - same - minor - skipped) };
  }
  const c = { regions: regions.length, same: 0, minor: 0, major: 0, skipped: 0 };
  for (const g of regions) c[regionClass(g)]++;
  return c;
}

/** 한 줄 요약 '영역 N개 중 같음 a · 작은 차이만 b · 큰 차이 c' */
export function summaryLine(result) {
  const c = summaryCounts(result);
  if (!c.regions) return '견줄 영역 없음';
  const parts = [`같음 ${c.same}`, `작은 차이만 ${c.minor}`, `큰 차이 ${c.major}`];
  if (c.skipped) parts.push(`건너뜀 ${c.skipped}`);
  return `영역 ${c.regions}개 중 ${parts.join(' · ')}`;
}

/** 종류별 큰 차이 수 [{kind,label,n}] — 0 은 빼고 */
export function majorKinds(result) {
  const m = result?.summary?.major_counts || {};
  return KINDS.map((kind) => ({ kind, label: KIND_LABEL[kind], n: Number(m[kind]) || 0 })).filter((x) => x.n > 0);
}

/** 보기 거르기: 'all' | 'diff'(같음 아닌 것) | 'major' */
export function filterRegions(regions, mode) {
  const list = Array.isArray(regions) ? regions : [];
  if (mode === 'diff') return list.filter((g) => regionClass(g) !== 'same');
  if (mode === 'major') return list.filter((g) => regionClass(g) === 'major');
  return list;
}
/** 영역이 많으면(10개 넘게) 처음부터 차이 있는 영역만 */
export const defaultFilter = (regions) => ((regions?.length || 0) > 10 ? 'diff' : 'all');

/** 영역의 차이를 큰 것·작은 것으로 나눔(큰 것 먼저 · 종류 차례) */
export function splitDiffs(g) {
  const order = (d) => KINDS.indexOf(d.kind);
  const all = (Array.isArray(g?.diffs) ? g.diffs : []).slice().sort((a, b) => order(a) - order(b));
  return { major: all.filter((d) => !d.minor), minor: all.filter((d) => d.minor) };
}

/** 이 영역에서 화면에 다 오지 않은 차이 수(diff_kinds[].more 합) */
export function moreCount(g) {
  const k = g?.diff_kinds;
  if (!k || typeof k !== 'object') return 0;
  return Object.values(k).reduce((n, x) => n + (Number(x?.more) || 0), 0);
}

/** 쪽 설정 값 하나를 짧은 글로 */
export function partValue(v) {
  if (v == null || v === '') return '없음';
  if (typeof v === 'object') {
    const keys = Object.keys(v);
    if (!keys.length) return '없음';
    return keys.map((k) => `${k}${v[k] ? '「' + String(v[k]) + '」' : ''}`).join(' · ');
  }
  return String(v);
}
/** 쪽 설정에서 다른 칸만 [{key,label,example,rebuilt}] — same:true 거나 비교할 값이 없으면 [] */
export function partRows(pp) {
  if (!pp || pp.same !== false) return [];
  const ex = pp.example || {}, rb = pp.rebuilt || {};
  // 서버가 사람이 읽는 글(example_label·rebuilt_label — engine/agency/fidelity.js pageLabels)을 주면 그 글을, 없으면(앞 판 기록) 값을 짧게
  const le = pp.example_label || {}, lr = pp.rebuilt_label || {};
  const keys = [...new Set([...Object.keys(PART_LABEL), ...Object.keys(ex), ...Object.keys(rb)])];
  return keys.filter((k) => JSON.stringify(ex[k] ?? null) !== JSON.stringify(rb[k] ?? null))
    .map((k) => ({ key: k, label: PART_LABEL[k] || k, example: le[k] ?? partValue(ex[k]), rebuilt: lr[k] ?? partValue(rb[k]) }));
}

/** 자리 글 's0/p3 ↔ s0/p4' */
export function whereText(w) {
  if (!w) return '';
  const a = w.example || '—', b = w.rebuilt || '—';
  return a === b ? a : `${a} ↔ ${b}`;
}

/** 실패 까닭을 사람 말로(시간 넘김은 다시 평가가 더 길게 기다린다는 것과 함께) */
export function failText(st) {
  const e = String(st?.error || '');
  if (!e) return '까닭을 알 수 없습니다';
  if (e === 'timeout') return st?.trigger === 'auto' ? '시간 넘김 — 자동 평가 시간 한도를 넘었습니다. 다시 평가는 더 오래 기다립니다' : '시간 넘김';
  return e;
}

/** 사용자 평가 초안: 저장된 review 와 영역 목록에서 { overall, items: { [n]: {verdict, note} } } */
export function reviewDraft(review) {
  const items = {};
  for (const x of review?.items || []) if (Number.isInteger(x?.region)) items[x.region] = { verdict: x.verdict || null, note: x.note || '' };
  return { overall: review?.overall ?? null, items };
}
/** 초안 → PUT 몸(§11): 판정을 고른 영역만, 메모 500자 */
export function reviewBody(draft, regionNumbers = null) {
  const allowed = regionNumbers ? new Set(regionNumbers) : null;
  const items = Object.entries(draft?.items || {})
    .map(([n, v]) => ({ region: Number(n), verdict: v?.verdict, note: Array.from(String(v?.note || '').trim()).slice(0, 500).join('') }))
    .filter((x) => Number.isInteger(x.region) && (x.verdict === 'ok' || x.verdict === 'wrong') && (!allowed || allowed.has(x.region)))
    .sort((a, b) => a.region - b.region)
    .map((x) => (x.note ? x : { region: x.region, verdict: x.verdict }));
  const overall = draft?.overall === 'ok' || draft?.overall === 'issues' ? draft.overall : null;
  return { overall, items };
}
/** 사용자 평가 한 줄('괜찮음 · 맞음 3 · 틀림 1') */
export function reviewLine(review) {
  if (!review) return '';
  const ok = (review.items || []).filter((x) => x.verdict === 'ok').length;
  const wrong = (review.items || []).filter((x) => x.verdict === 'wrong').length;
  return [review.overall === 'ok' ? '괜찮음' : review.overall === 'issues' ? '고칠 곳 있음' : '', ok ? `맞음 ${ok}` : '', wrong ? `틀림 ${wrong}` : ''].filter(Boolean).join(' · ') || '판정 없음';
}
