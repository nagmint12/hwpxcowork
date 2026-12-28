// [hwpx-cowork] 2026-12-02 메모 맞추기의 판정(순수 함수 — 브라우저·Node 둘 다, 시험 tests/memo_sync.test.mjs).
// 편집기(web/…/editor.js)는 '메모만 바뀐 판'을 다시 열지 않으므로 문서를 연 뒤 서버에서 생기거나 지워진 메모(셸의 메모 달기·AI 작업 기록 메모·
// AI 의견·남이 단 메모)가 편집기 엔진 문서에 없었다 → 조판 부호 [메모 시작]·[메모 끝], 부호 앞뒤 캐럿, 지우기 묻기가 없고 완료하면 덧그림도 숨어
// 자리가 사라졌다(artifacts/codes-audit-20261202/1-memo-codes.md). 편집기 엔진 메모 id(플러그인 memoIds — hp:fieldBegin id)와 서버 메모 목록의
// fieldId(같은 값)를 견줘, 연 뒤 서버에서 바뀐 메모가 있으면 편집기가 다시 연다.
//
// 다중 집합으로 센다 — 한/글에서 메모를 복사하면 같은 id 의 메모가 여럿 있다(tests/fixtures/codes_hangul_codeonly.hwpx: 같은 id 셋).
//   S = 서버 지금, E = 편집기 엔진 지금, E0 = 편집기에 실은 순간의 엔진,
//   okMissing·okExtra = 실은 판에서부터 이미 달랐던 것(엔진이 못 읽는 자리의 메모 — 글상자·캡션 안 등. 다시 열어도 그대로라 맞출 것이 아니다.
//                        실제 사용자 문서 92개 중 2개에 있음 — artifacts/memo-sync-20261202/work/memo-id-parity.mjs)
//   더할 것 x: S[x] − max(E[x], E0[x]) − okMissing[x] > 0 — 연 뒤 서버에 생긴 메모(내가 편집기에서 지운 메모는 E0 에 있어 빠진다)
//   뺄 것  x: min(E[x], E0[x]) − S[x] − okExtra[x] > 0    — 연 뒤 서버에서 지운 메모(편집기에서 새로 생긴 메모는 E0 에 없어 빠진다)
// 본문·답글·완료만 바뀐 메모(id 같음)는 둘 다 아니다 — 부호는 이미 편집기 문서에 있다.

/** id 목록 → 다중 집합(Map id → 수). 문자열로 맞춘다(엔진은 수, 서버는 글) */
export function countIds(ids) {
  const m = new Map();
  for (const x of Array.isArray(ids) ? ids : []) {
    if (x == null || x === '') continue;
    const k = String(x);
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
}

/**
 * 서버 메모 목록(GET /api/docs/:id/memos — engine/doc.js memos() 를 펼친 것)의 fieldId 다중 집합.
 * 변경 추적으로 지운 개체 안 메모(hidden — 최종본·작업본에 없음)와 fieldId 가 없는 것(부호에 id 가 없음 — 엔진이 임시 id 를 매긴다)은 뺀다
 */
export function serverMemoIds(list) {
  const ids = [];
  for (const m of Array.isArray(list) ? list : []) {
    if (!m || m.hidden || m.fieldId == null || m.fieldId === '') continue;
    ids.push(m.fieldId);
  }
  return countIds(ids);
}

const get = (m, k) => (m && m.get(k)) || 0;

/**
 * → { add: [id], drop: [id] } — add = 서버에 있는데 편집기 엔진 문서에 없는(연 뒤 생긴) 메모, drop = 편집기에 있는데 서버에서 지운 메모
 * (같은 id 가 여럿 모자라면 모자란 수만큼 되풀이한다 — addOk 로 그대로 넘길 수 있게).
 * server·engine·opened·okMissing·okExtra 는 countIds 다중 집합(ok 는 없으면 빈 것)
 */
export function memoDiff({ server, engine, opened, okMissing = null, okExtra = null }) {
  const add = []; const drop = [];
  for (const [x, n] of server || []) {
    for (let k = n - Math.max(get(engine, x), get(opened, x)) - get(okMissing, x); k > 0; k--) add.push(x);
  }
  for (const [x, n] of engine || []) {
    for (let k = Math.min(n, get(opened, x)) - get(server, x) - get(okExtra, x); k > 0; k--) drop.push(x);
  }
  return { add, drop };
}

/** 실은 판의 서버 메모(S0)와 실은 순간의 엔진(E0)이 이미 다른 것 → { okMissing: S0 − E0, okExtra: E0 − S0 }(양수만) */
export function memoBaseline(server0, opened) {
  const okMissing = new Map(); const okExtra = new Map();
  for (const [x, n] of server0 || []) { const k = n - get(opened, x); if (k > 0) okMissing.set(x, k); }
  for (const [x, n] of opened || []) { const k = n - get(server0, x); if (k > 0) okExtra.set(x, k); }
  return { okMissing, okExtra };
}

/** ok 다중 집합에 ids 를 하나씩 더한다(다시 열어도 그대로인 차이 — 되풀이해 다시 열지 않게) */
export function addOk(ok, ids) {
  for (const x of ids || []) ok.set(String(x), (ok.get(String(x)) || 0) + 1);
  return ok;
}
