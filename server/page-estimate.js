// 쪽 수 어림(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-7·나-9). Service.prototype 에 섞는다(server/mcp2/service.js 가 agentServiceMethods 에 더한다).
// 5쪽 논문 실험(P1·P2)에서 "꼭 5쪽"을 확인할 길이 없어 에이전트가 서식 수치로 어림했다 — 새 연결(v2)의 edit 영수증·dry_run·read(view='page')에 쪽 수를 싣는다.
//   · 지금 쪽 수: 저장된 문서를 편집기 엔진(우리 fork WASM — server/layout-worker.js)으로 조판한 쪽 수(기록 번호별로 기억한다)
//   · 모두 반영하면: 문서 사본 + meta 깊은 사본에 (dry_run 이면 이번 ops 의 제안을 만들고) 이 요청의 대기 제안을 실제 반영 경로(_orderedApplier → _applyCore)로
//     반영해 본 뒤, 반영이 만든 변경 추적은 사본에서 수락하고(최종 글 기준 — rhwp 는 지운 글도 조판한다) 조판한 쪽 수
//   · 사본 흉내는 사본 전용 서비스(Object.create — store·hub·attach·activity 를 막은 것)로 한다: 실제 meta·문서·제안 상태·방송·저장·작업 기록은 바뀌지 않는다
//   · 이벤트 루프: 사본 만들기·반영 흉내는 서버 스레드(동기 엔진)라 문서 크기·대기 제안 수·시간 한도를 두고, 넘으면 '모두 반영하면'을 빼고 이유를 한 줄로.
//     조판은 작업자 스레드(server/layout-check.js estimate — 기다리는 편집 뒤 검사보다 먼저, 바쁘면 이유를 적고 뺀다)
//   · 문서가 한도보다 커도 개체 → 본문(결과가 훨씬 작아지는 구조 op)이 들면 사본 흉내 대신 작업자가 문서 바이트에 구조 op 만 반영해 어림한다(_structureOnly —
//     2026-11-17: 24쪽 PDF 변환 문서 XML 16MB 에서 쪽 수 어림을 건너뛰어 24→48쪽을 모른 채 완료했다). 개체 → 본문 결과는 가려진 쪽(covered)도 잰다
// 쪽 수는 편집기(rhwp) 조판이라 한/글과 다를 수 있다(알려진 차이 vendor/README.md) — 응답에 basis 로 적는다.
// 끄기: 환경 HWPX_COWORK_PAGE_ESTIMATE=0 또는 config.verify.pages === false. 한도: config.verify.pages = { maxChars, maxPending, budgetMs, waitMs }
import { HwpxDoc, EngineError } from '../engine/doc.js';
import { firstParagraphHoldsNoContent } from '../engine/page-layout.js';
import { EDIT_CALL } from './format-bundle.js';
import { docBytesSync, containerFromBytesSync } from '../engine/toc.js';
import { expandFieldFill } from '../engine/fields.js';
import * as MT from './memotext.js';
import { ServiceError } from './service.js';
import { quote } from '../engine/errors.js';
import { layoutChecker, pageEstimateEnabled } from './layout-check.js';
import { tablePictureInput } from './agency-look.js';
// [hwpx-cowork] 2026-12-10 서식 점검(§5.3 — server/format-check.js): 같은 '모두 반영한 사본'에서 센다(호출이 늘지 않게)
import { formatCheck, addSparse, markFresh } from './format-check.js';
import { FULL_LEFT_HU, nearlyFull } from './tighten-plan.js';
import { mapAfterRefs, sparseFix, docBodyTexts, planPatch } from './tighten-fix.js';
import { planCheckFixes, startTrail, takeOrigins, checkFixOn } from './check-fix.js';   // [hwpx-cowork] 2026-12-22 서식 점검의 고침을 조판으로 확인해 patch 로
// [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기 분석(read(view='tighten') — 계획·글은 server/tighten-plan.js, 조판은 작업자 server/layout-worker.js tightenAnalysis)

// 서식 점검 기억(2026-12-10 독립 검토 — 같은 판·같은 대기 제안이면 다시 세지 않는다): 열쇠 = 데이터 폴더·문서·판·점검 맥락(·요청·대기 제안 번호)
const checkMemo = new Map();
const CHECK_MEMO_MAX = 64;
const memoCheck = (key, make) => {
  if (checkMemo.has(key)) { const v = checkMemo.get(key); checkMemo.delete(key); checkMemo.set(key, v); return v; }
  const v = make(); checkMemo.set(key, v); while (checkMemo.size > CHECK_MEMO_MAX) checkMemo.delete(checkMemo.keys().next().value);
  return v;
};
const ctxSig = (c) => JSON.stringify([c.roles ? [...c.roles] : null, c.paper || null, c.known || null, c.skill || null, c.fonts?.size || 0, c.leftover || null, c.sourceKey || null, c.cellShare?.share || null, c.leadLooks ? [...c.leadLooks].sort() : null, c.wideLooks ? [...c.wideLooks].sort() : null, c.headExample?.key || null, c.widthLooks ? [...c.widthLooks].sort() : null, ...(c.askedStyles?.length ? [{ asked: c.askedStyles }] : [])]);   // [hwpx-cowork] 2026-12-22 askedStyles = 지시 글이 이름을 적은 스타일   // [hwpx-cowork] 2026-12-20 widthLooks = 예시에도 있는 장평·자간 꼴   // [hwpx-cowork] 2026-12-19 headExample = 홀로 남은 제목을 셀 때 견줄 예시   // [hwpx-cowork] 2026-12-11 남은 틀 글 설정·예시 글(레인 W)

// [hwpx-cowork] 2026-12-12 dry_run 결과 다시 쓰기의 셈(관리자 상태 GET /api/admin/perf-cache 의 dryReuse) — save*: 저장 전 검사를 건너뛴 수·못 건너뛴 수, pages*: 영수증 쪽 수 어림을 다시 쓴 수·다시 잰 수
const DRY_REUSE_STATS = { saveHit: 0, saveMiss: 0, pagesHit: 0, pagesMiss: 0 };
export function dryReuseStats() { return { ...DRY_REUSE_STATS, off: process.env.HWPX_DRY_REUSE === '0', pendingView: { ...PV_STATS, entries: pendingViews.size, bytes: pvBytes(), off: process.env.HWPX_PENDING_VIEW_MEMO === '0' } }; }

// [hwpx-cowork] 2026-12-21 C2 status='pending' 보기(쪽 그림·쪽 사실 — server/mcp2/preview.js pageSource)의 '대기 제안을 모두 반영한 사본' 기억:
// 열쇠 = 데이터 폴더·문서·흉내 한도·상태 지문(_estimateState — 판·제안 번호 셈·대기 제안 번호·설정·첨부 — 같은 지문이면 같은 흉내 결과). 실패(한도로 멈춤)도 같은 상태 동안은 그대로 답한다
// (12-20 측정: 대기 367건 문서에서 같은 상태의 보기 세 번이 모두 75초 흉내 → PREVIEW_FAILED). 한도 3개·96MB·30분, 같은 열쇠를 동시에 부르면 하나를 함께 기다린다. 끄기 HWPX_PENDING_VIEW_MEMO=0
const pendingViews = new Map();
const PV_LIMITS = { max: 3, bytes: 96 * 1024 * 1024, ttlMs: 30 * 60 * 1000 };
const PV_STATS = { hit: 0, failHit: 0, miss: 0, shared: 0 };
const pvBytes = () => [...pendingViews.values()].reduce((n, v) => n + (v?.after?.length || 0), 0);
const pvTrim = () => { while (pendingViews.size > PV_LIMITS.max || pvBytes() > PV_LIMITS.bytes) { const k = [...pendingViews.keys()].find((x) => !(pendingViews.get(x) instanceof Promise)); if (k == null) break; pendingViews.delete(k); } };

export const PAGES_BASIS = '편집기 조판 어림 — 한/글과 다를 수 있다';
// maxChars: 머리글·구역 XML 글자 합(사본 직렬화·읽기는 한 덩어리로 서버 스레드에서 돈다 — 2026-11-17 측정: 10쪽 연습 보고서 35만 자 9ms, 5쪽 논문 21만 자 5ms).
// budgetMs: 사본에서 만들기·반영 흉내의 벽시계 한도(30ms 마다 물러나며 돈다 — P1 논문 대기 제안 54건 1.7초, 가장 긴 한 덩어리 91ms). maxPending: 그보다 많으면 흉내하지 않는다
// checkBudgetMs(2026-11-20 §19): 모델이 일부러 묻는 검사(dry_run·done 직전 완료 막기)의 한도 — 65쪽 문서·제안 159~204건이 6초 안에 끝나지 않아 apply_failed 가 비어 보였다.
// 30ms 마다 물러나며 돌므로 서버 스레드를 묶지는 않는다. 바꿈 제안만이면 반영 충돌은 글 범위 검사(server/mcp2/apply-check.js)가 끝까지 보므로 이 한도는 쪽 수 어림에만 쓰인다
// checkPerOpMs·checkPerProposalMs·checkMaxMs(2026-12-11): 긴 쓰기의 검사 한도는 일의 양만큼 늘린다 — 30쪽 공고문을 한 호출로 쓴 dry_run(op 47·제안 258)이
// 20초 안에 끝나지 않아 반영 검사가 '끝까지 못 함'이고 쪽 그림(read preview dry_run_id)이 PREVIEW_FAILED 였다. 늘린 한도는 75초까지(Codex 실행기 도구 한도 120초 안)
// maxPending·savePerProposalMs(2026-12-11 레인 W): 30쪽 공고문 쓰기는 대기 제안이 405~566건이라 300 한도에 걸려 저장 영수증이 반영 흉내를 늘 건너뛰었다(실험 4회) →
// 한도 3000, 저장 영수증의 흉내 한도는 대기 제안 하나 30ms 만큼 늘린다(checkBudgetMs 까지 — 측정: 넣기 제안 하나 반영 5.5ms, 뼈대·예시 끼우기는 100ms 남짓)
// dryTotalMs·dryReserveMs(2026-12-21 C0): dry_run 한 호출 전체(준비·흉내·만들기 검사·미리 보기)의 벽시계 한도 — 운영 감시(server/supervisor.js heartbeatTimeoutMs 120초)와
// 실행기 MCP 도구 한도(120초)보다 넉넉히 짧게. 넘으면 그때까지의 결과 + '확인 못 한 op' 를 영수증에 싣는다(거절하지 않는다). dryReserveMs = 흉내 뒤 조판·영수증 몫
const LIMITS = { maxChars: 6_000_000, maxPending: 3000, budgetMs: 6000, checkBudgetMs: 20000, waitMs: 20000, checkPerOpMs: 1500, checkPerProposalMs: 300, checkMaxMs: 75000, savePerProposalMs: 30, dryTotalMs: 90000, dryReserveMs: 12000 };
/** [hwpx-cowork] 2026-12-10 어림·흉내 한도(config.verify.pages 가 이긴다) — 서식 묶음의 저장 전 검사·검토 그림도 같은 한도를 쓴다(server/format-bundle.js) */
export const estimateLimits = (cfg) => ({ ...LIMITS, ...(cfg?.verify?.pages && typeof cfg.verify.pages === 'object' ? cfg.verify.pages : {}) });
/** [hwpx-cowork] 2026-12-11 모델이 묻는 검사(dry_run·완료 막기·dry_run 쪽 그림)의 흉내 한도 — steps(만들 op 단계) 또는 proposals(반영할 대기 제안 수)만큼 늘린다 */
export function checkBudgetMs(lim, { steps = null, proposals = 0 } = {}) {
  const ops = Array.isArray(steps) ? steps.reduce((n, s) => n + (s.items?.length || s.indexes?.length || 1), 0) : 0;
  const scaled = Math.max(ops * (lim.checkPerOpMs || 0), (Number(proposals) || 0) * (lim.checkPerProposalMs || 0));
  // 늘어나는 끝 = checkMaxMs, 검사 한도를 낮춘 설정이면 그만큼 낮게(기본 20초 → 75초의 비율) — 시험·운영 설정이 1ms·5초로 줄인 한도를 op 수가 다시 늘리지 않게
  const cap = Math.min(lim.checkMaxMs || 0, (lim.checkBudgetMs || 0) * (LIMITS.checkMaxMs / LIMITS.checkBudgetMs));
  return Math.max(lim.budgetMs, lim.checkBudgetMs || 0, Math.min(cap, scaled));
}
/** [hwpx-cowork] 2026-12-11 저장 영수증(모델이 묻지 않은 검사)의 흉내 한도 — 대기 제안 수만큼 늘리되 checkBudgetMs 까지, 한도를 낮춘 설정이면 그 비율로 낮게(시험의 1ms 한도) */
export function saveBudgetMs(lim, proposals = 0) {
  const cap = Math.min(lim.checkBudgetMs || lim.budgetMs, lim.budgetMs * (LIMITS.checkBudgetMs / LIMITS.budgetMs));
  return Math.max(lim.budgetMs, Math.min(cap, (Number(proposals) || 0) * (lim.savePerProposalMs || 0)));
}
// [hwpx-cowork] 2026-12-10 사용자 결정: '거의 찼다' 알림 = 마지막 쪽 본문 끝에 남은 높이가 100 HU 이하(4차 — 그 전 3차 99%·처음 90%) —
// 쪽 맞추기의 여유 목표와 같은 문턱 하나(server/tighten-plan.js FULL_LEFT_HU·nearlyFull), 작업자가 잰 남은 높이(lastRoomHu — HU 정수)로 견준다
/** 마지막 쪽이 '거의 찼다'로 알릴 만큼 찼는가 — roomHu = 본문 끝에 남은 높이(HU) */
export const lastPageFull = (roomHu) => nearlyFull(roomHu);
// [hwpx-cowork] 2026-12-10 마지막 쪽을 적게 썼으면(사용자 지시 — 쪽 수를 맞출 때 묻지 않아도 알게): 쓴 높이(mm)와 조이기 분석 길을 한 줄로
const LIGHT_LAST_PAGE = 0.35;
const LIGHT_NOTE = (mm, rid) => `마지막 쪽은 ${mm}mm 만 썼다 — 쪽을 하나 줄이려면 이만큼 줄인다. 글은 그대로 두고 줄 간격·장평·자간으로 줄일 분량과 op 는 read(view='tighten'${rid != null ? `, id='${rid}'` : ''})`;
const FULL_NOTE = (room) => `마지막 쪽이 거의 찼다(본문 끝에 ${room} HU 남음 — ${FULL_LEFT_HU} HU 이하) — 한/글에서는 한 쪽 넘칠 수 있다(편집기 조판 어림). 쪽 수가 꼭 맞아야 하면 여유를 둔다`;
// 거의 빈 쪽(2026-11-17 작업 Q — artifacts/mcp-round3-20261117/codex/REPORT-G3.md 문제 2): 마지막 쪽이 아닌 쪽 가운데 본문이 SPARSE_FILL 보다 적게 찬 쪽.
// Z01(연습 보고서 줄이기)은 9쪽에서 멈췄는데 5쪽에는 2장 끝 144자(찬 비율 0.11 — 장마다 새 쪽 때문에 넘친 몇 줄)만 있었다 — 그 몇 줄을 줄이면 한 쪽이 준다.
// 같은 문서의 일부러 짧은 쪽은 차례 쪽 0.18·장 끝 쪽 0.23 이었다 → 문턱 0.15(A4·10pt 로 대여섯 줄). 쪽 번호와 비율만 싣는다(문서 글은 싣지 않는다).
// 글이 적은 쪽만 재므로(server/layout-worker.js SPARSE_TEXT) 글자가 아주 작은 쪽은 놓칠 수 있다
const SPARSE_FILL = 0.15;
// [hwpx-cowork] 2026-12-11 dry_run 영수증의 거의 빈 쪽 고치는 안(server/layout-worker.js sparsePlans)의 시간 한도 — 조판 한 번 뒤 같은 일에서, 앞 2쪽까지(끄기: 환경 HWPX_COWORK_SPARSE_FIX=0)
const SPARSE_PLAN_MS = 3000;
const SPARSE_NOTE = (list) => `${list.map((x) => `${x.page}쪽`).join('·')}이 거의 비었다(sparse — 앞 쪽에서 넘친 몇 줄). 분량을 줄이는 일이면 그 몇 줄을 줄여 한 쪽을 줄일 수 있다`;
// [hwpx-cowork] 2026-12-10 장 끝 줄만 남은 쪽(server/layout-worker.js tailShort — 앞 쪽 문단의 끝 줄만 있고 다음 쪽이 서식이 정한 새 쪽): 서식대로 생긴 짧은 쪽이라
// 서식 점검의 넘침(sparse_page)에 넣지 않고 사실로만 알린다(측정 S1 — '넘침'으로 알리자 AI 가 본문 문단 간격을 스타일과 다르게 덧줬다). 분량을 줄이는 일에는 같은 쓸모
const TAIL_NOTE = (list) => `${list.map((x) => `${x.page}쪽`).join('·')}에는 앞 쪽 문단의 끝 줄만 있다(tail — 다음 쪽이 서식이 정한 새 쪽이라 서식대로 생긴 짧은 쪽). 분량을 줄이는 일이면 그 몇 줄을 줄여 한 쪽을 줄일 수 있다`;
// 가려진 쪽(2026-11-17 — 24쪽 PDF 변환 문서: 개체 → 본문 뒤 쪽 배경 그림이 글 앞에 남아 16쪽의 본문 글이 그 그림 밑에 그려졌다). 작업자가 개체 → 본문 결과만 잰다
const COVERED_NOTE = (list, total) => `${list.join('·')}쪽${total > list.length ? ` 등 ${total}쪽` : ''}에서 글 앞 그림이 본문 글을 덮는다(covered) — 그 그림을 지우거나(remove_rest) 글 뒤로(objects_to_body background:'behind') 보낸다`;
// [hwpx-cowork] 2026-12-19 쪽 끝에 홀로 남은 제목(server/layout-worker.js orphanHeadsOf — 쪽 사실표와 같은 판정): 막지 않는 사실 + 바로 낼 고치기(그 제목 앞에서 새 쪽)
const HEADS_NOTE = (list) => `${list.map((x) => `${x.page}쪽 [${x.at}]`).join('·')} 제목이 쪽 맨 아래에 홀로 남았다(heads — 다음 글은 다음 쪽). 고치기는 heads[].fix`;
// [hwpx-cowork] 2026-12-19 마지막 쪽에 통째로 밀린 표·개체 하나만(server/layout-worker.js lastAloneOf — 08번 재확인: 마지막 연락처 표만 2쪽에): 사실 한 줄(tail 과 같은 성격 — 막지 않는다)
const KIND_WORD = { table: '표', image: '그림', equation: '수식', shape: '도형', textbox: '글상자' };
const LAST_ALONE_NOTE = (x) => `${x.page}쪽(마지막 쪽)에는 앞 쪽에 들지 않아 통째로 넘어간 ${KIND_WORD[x.kind] || '개체'} [${x.at}] 하나만 있다(last_alone). 한 쪽에 담으려면 앞 쪽 글을 줄이거나 그 ${KIND_WORD[x.kind] || '개체'}를 줄인다 — 따로 두는 것이 서식이면 그대로 둔다`;
// 지정 서식 예시에도 홀로 남은 같은 스타일의 제목이면 서식대로 옮긴 것이라 세지 않는다(server/format-check.js exampleWideLooks 와 같은 생각) — 열쇠 = 묶음 내용, 스타일 이름 모음
const exampleHeadMemo = new Map();
// [hwpx-cowork] 2026-12-20 좁은 칸 줄 바뀜(server/layout-worker.js cellWrapsOf)의 꼴 열쇠: 예시와 견주는 꼴 = 칸 안쪽 폭(mm 반올림)·글자 크기, 지금 문서와 견주는 지문 = 표·칸·글
const wrapLook = (c) => `${Math.round(Number(c.widthMm) || 0)}|${Math.round(Number(c.sizePt) || 0)}`;
const wrapSig = (c) => `${c.text}|${c.widthMm}|${c.lines}`;
// [hwpx-cowork] 2026-12-21 배경 그림 칸(server/layout-worker.js imgSlacksOf)의 예시 여유: 같은 꼴 열쇠 칸 가운데 가장 작은 여유(HU). 세는 문턱 = 예시 여유가 IMG_SLACK_BASE 넘고 결과가 그 1/IMG_SLACK_SHARE 아래
const IMG_SLACK_BASE = 400; const IMG_SLACK_SHARE = 4;
/** 결과 문서의 배경 그림 칸들 → 예시 같은 꼴 칸보다 여유가 크게 준 칸(img_box 항목 재료). before = 지금 문서의 칸 지문(없으면 fresh 를 가르지 않는다) */
export function imgBoxesOf(list, slacks, before = null) {
  if (!slacks?.size || !Array.isArray(list)) return [];
  return list.filter((c) => { const b = slacks.get(c.key); return b >= IMG_SLACK_BASE && c.slack * IMG_SLACK_SHARE < b; })
    .map((c) => ({ ...c, example: slacks.get(c.key), ...(before && !before.has(`${c.key}|${c.slack}`) ? { fresh: true } : {}) }));
}
export const imgSlackLooks = (list) => { const m = new Map(); for (const c of list || []) if (c?.key && Number.isFinite(c.slack)) m.set(c.key, Math.min(m.get(c.key) ?? Infinity, c.slack)); return m; };
/**
 * 홀로 남은 제목 하나 → 영수증 heads[] 항목의 fix: 그 제목 앞에서 새 쪽(다음 문단이 쪽 나눔으로 시작했으면 그 쪽 나눔은 끈다 — 제목이 다음 글과 함께 간다).
 * 지금 문서 주소면 format op(dry_run 은 patch add), 이번 호출 insert 의 문단이면 그 문단의 merge, 잇지 못한 것이 있으면 글로
 */
function orphanFix(h, map, ops, { dry, dryRunId }) {
  const want = [[h.ref, true], ...(h.nextBreak && h.next ? [[h.next, false]] : [])];
  const again = dry ? ` — ${dryRunId ? `edit({dry_run_id:'${dryRunId}', patch, dry_run:true})` : 'edit({dry_run_id, patch, dry_run:true})'} 로 다시 확인한다` : '';
  const what = h.nextBreak ? '그 제목 앞에서 새 쪽(다음 문단의 쪽 나눔은 끈다)' : '그 제목 앞에서 새 쪽(쪽 나눔)';
  const adds = []; const merges = []; let lost = false;
  for (const [ref, on] of want) {
    const src = map ? map.get(ref) : { now: ref };
    if (src?.now) { adds.push({ op: 'format', at: src.now, paragraph: { pageBreakBefore: on }, reason: '쪽 끝에 홀로 남은 제목을 다음 쪽으로' }); continue; }
    if (dry && src && Number.isInteger(src.op)) {
      const o = ops[src.op]; const base = Array.isArray(o?.paragraphs) ? o.paragraphs[src.paragraph] : o;
      const f = base?.format && typeof base.format === 'object' ? base.format : {};
      merges.push({ op: src.op, paragraph: src.paragraph, merge: { format: { ...f, paragraph: { ...(f.paragraph || {}), pageBreakBefore: on } } } });
      continue;
    }
    lost = true;
  }
  if (lost) return { text: `저장·반영 뒤 format {at:'<그 제목 문단>', paragraph:{pageBreakBefore:true}}${h.nextBreak ? " · 다음 문단은 paragraph:{pageBreakBefore:false}" : ''} — 다음 쪽에서 시작한다(이 영수증에서는 op 로 잇지 못함)` };
  if (dry) return { text: `${what}${again}`, patch: [...merges, ...(adds.length ? [{ add: adds }] : [])] };
  return adds.length === 1 ? { text: `${what} — 아래 op 를 edit 로`, op: adds[0] } : { text: `${what} — 아래 ops 를 edit 로`, op: adds[0], ops: adds };
}
const isolated = (e) => e instanceof ServiceError || e instanceof EngineError;
// 문서를 건드렸는가(service.js docSig·sameDoc 과 같은 생각 — 같은 글 객체면 비교가 빠르다)
const docSig = (doc) => [doc.header?.xml, ...doc.sections.map((s) => s.xml)];
const sameDoc = (doc, sig) => doc.sections.length === sig.length - 1 && doc.header?.xml === sig[0] && doc.sections.every((s, i) => s.xml === sig[i + 1]);
const errText = (e) => (e?.code ? `오류(${e.code}): ${e.message}` : String(e?.message || e));
const BUSY = { busy: '조판 작업자가 다른 검사로 바빠 쪽 수를 빼었다 — 잠시 뒤 read(view=\'page\')', timeout: '조판이 시간 한도를 넘어 쪽 수를 빼었다', 'too-big': '문서 파일이 커서 쪽 수를 빼었다', worker: '조판 작업자 오류로 쪽 수를 빼었다' };

// 지금 쪽 수: 저장소·문서·기록 번호 → 조판 결과(같은 기록은 내용이 같다)
const nowCache = new Map();
const remember = (k, v) => { nowCache.set(k, v); while (nowCache.size > 64) nowCache.delete(nowCache.keys().next().value); };

/** 사본 전용 서비스: 메서드는 원래 서비스의 것을 쓰고, 저장·방송·첨부 쓰기·작업 기록에 닿으면 던진다(흉내가 실제 상태를 바꾸지 않게) */
export function sandbox(service, extraBytes = new Map()) {
  const sim = Object.create(service);
  const no = (what) => () => { throw new Error(`[쪽 수 어림] 사본 흉내가 ${what} 에 닿았다`); };
  const READ = new Set(['doc', 'readMeta', 'list', 'has', 'versionBytes', 'currentBytes', 'undoBytes', 'bundleUndo', 'dir', 'dataDir', '_docDir']);
  const store = new Proxy(service.store, { get(t, k) {
    if (k === 'log') return () => {};   // 사본 meta 에 남길 기록(버린다)
    if (typeof k === 'string' && !READ.has(k)) return typeof t[k] === 'function' ? no(`store.${k}`) : undefined;
    const v = t[k]; return typeof v === 'function' ? v.bind(t) : v;
  } });
  // [2026-12-11] engineBytes = HWP 첨부를 작업자가 바꿔 둔 HWPX(server/attachments.js) — 사본에서도 본 프로세스가 HWP 를 다시 바꾸지 않게 그대로 읽는다
  const attach = { bytes: (docId, a) => (extraBytes.has(a.aid) ? extraBytes.get(a.aid) : service.attach.bytes(docId, a)),
    engineBytes: (docId, a) => (extraBytes.has(a.aid) ? { bytes: extraBytes.get(a.aid), converted: false, failed: false } : service.attach.engineBytes(docId, a)), save: no('attach.save'), remove: no('attach.remove'), fullText: no('attach.fullText') };
  for (const [k, v] of Object.entries({ store, attach, hub: { broadcast: no('hub.broadcast'), broadcastAll: no('hub.broadcastAll') }, activity: { add: no('activity.add') } })) {
    Object.defineProperty(sim, k, { value: v, writable: false, configurable: true });
  }
  return sim;
}

const dropUndef = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export const pageEstimateMethods = {
  /** [hwpx-cowork] 2026-12-12 관리자 상태(perfCacheStats)가 읽는 dry_run 결과 다시 쓰기의 셈 */
  _dryReuseStats() { return dryReuseStats(); },

  /**
   * [hwpx-cowork] 2026-12-21 C2 status='pending' 보기의 반영 흉내(기억) → { after(Buffer — 돌려받은 쪽이 고치지 않는다)|null, applied, applyFailed, abort|null, memo(기억에서 답함) }.
   * sig = _estimateState(meta, null, pids, '서버').sig(스냅샷과 같은 대기열 안에서 센 것), 없으면 기억하지 않는다
   */
  async _pendingViewSim(id, { bytes, meta, pids, sig, budget }) {
    const run = async () => { const sim = await this._simulateAll(id, { bytes, meta, rid: null, pids, steps: null, author: '서버', deadline: Date.now() + budget }); return { after: sim.abort ? null : (sim.after || null), applied: sim.applied, applyFailed: sim.applyFailed || [], abort: sim.abort || (sim.after ? null : '결과 없음'), at: Date.now() }; };
    if (process.env.HWPX_PENDING_VIEW_MEMO === '0' || !sig) return { ...(await run()), memo: false };
    const key = `${this.store.dir}\u0000${id}\u0000${budget}\u0000${sig}`;
    const got = pendingViews.get(key);
    if (got instanceof Promise) { PV_STATS.shared++; return { ...(await got), memo: true }; }
    if (got && Date.now() - got.at < PV_LIMITS.ttlMs) { pendingViews.delete(key); pendingViews.set(key, got); PV_STATS[got.abort ? 'failHit' : 'hit']++; return { ...got, memo: true }; }
    PV_STATS.miss++;
    const p = run(); pendingViews.set(key, p);
    try { const v = await p; pendingViews.set(key, v); pvTrim(); return { ...v, memo: false }; }
    catch (e) { pendingViews.delete(key); throw e; }
  },

  /**
   * 쪽 수 어림 → 영수증용 { now, all_applied?, last_page_fill?, sections?, pending?, apply_failed?, note?, skipped?, basis } (던지지 않는다 — 안 되면 skipped 에 이유).
   * rid: 이 요청의 대기 제안(열린 항목·비교안 아닌 것 — [모두 반영]과 같은 고르기)을 반영해 본다. pids: rid 없는 저장에서 이번에 만든 제안.
   * steps(dry_run): server/mcp2/ops.js prepareOps 의 단계 — 사본에서 제안을 만든 뒤 함께 반영한다 → 반환에 made·failed(만들기 실패 op) 를 더한다.
   */
  // [hwpx-cowork] 2026-12-11 rawOps·dryRunId(dry_run — 이번 호출의 원래 ops 와 그 dry_run_id): 새로 생긴 거의 빈 쪽마다 앞 쪽으로 당기는 안을 sparse[].fix 로(server/tighten-fix.js)
  // [hwpx-cowork] 2026-12-21 C0 until(절대 시각 ms): 이 호출 전체의 끝 — 흉내 한도를 until − dryReserveMs 안으로 줄인다(dry_run 한 호출이 감시 한도를 넘지 않게)
  async agentEstimate(id, { rid = null, pids = [], steps = null, author = '서버', check = false, formatCheck: wantCheck = false, keepBytes = false, rawOps = null, dryRunId = null, until = null, fixCall = null, fixAll = false, viewer = null, readAt = null } = {}) {
    // [hwpx-cowork] 2026-12-22 fixCall = { ops, id, byPid }(이번 호출의 ops·dry_run_id·제안 번호 → op 차례 — dry_run 은 rawOps·dryRunId 로 짓는다) · fixAll = 지금 문서의 항목도 모두(read(view='check'))
    // viewer = 고침을 받을 사람(그 사람이 낼 수 있는 patch 만 싣는다) · readAt = 그 AI 가 읽은 판(고침의 지금 주소를 그 판의 주소로 적는다 — 서버가 다시 지금으로 옮긴다)
    const dry = Array.isArray(steps);
    const out = { basis: PAGES_BASIS };
    let sim = null;
    // dry_run 이면 { made, failed, skipped_ops, pages }, 아니면 pages 그대로
    // [hwpx-cowork] 2026-12-10 서식 점검(wantCheck): 반영 흉내를 했으면 그 사본, 아니면 지금 문서에서 센다 → pages.format_check(영수증이 한 줄로 올린다 — server/format-check-service.js)
    let fc = null; let fcCtx = null; let applied = null;
    // [hwpx-cowork] 2026-12-20 pages.cellWraps = 좁은 칸 줄 바뀜(열거되지 않는 칸 — 영수증에는 서식 점검 항목으로만)
    const result = (pages) => { if (fc && pages && typeof pages === 'object') pages.format_check = addSparse(fc, pages.sparse, pages.heads, pages.cellWraps, pages.imgBoxes); if (keepBytes && applied && pages && typeof pages === 'object') Object.defineProperty(pages, 'applied_bytes', { value: applied, enumerable: false }); return dry ? { ...(sim ? { made: sim.made, failed: sim.failed, skipped_ops: sim.skippedOps, created: !!sim.created, reached: sim.reached || [], layouts: sim.layouts || [] } : {}), pages } : pages; };   // [hwpx-cowork] 2026-12-21 C3 created·reached·layouts = 흉내가 만들기를 어디까지 했나(server/mcp2/service.js 가 저장 전 검사·미리 보기를 다시 하지 않게)
    if (wantCheck) { try { fcCtx = await this._formatCheckCtx(id, { rid, steps }); } catch (e) { console.error('[서식 점검]', e?.stack || e); fcCtx = null; } }
    const fcSig = fcCtx ? ctxSig(fcCtx) : '';
    // 지금 문서의 점검(판마다 한 번 — 기억). 실패는 null
    const nowCheckOf = (doc, version) => { try { return memoCheck(`${this.store.dir}\u0000${id}\u0000${version}\u0000${fcSig}`, () => formatCheck(doc, fcCtx)); } catch (e) { console.error('[서식 점검]', e?.stack || e); return null; } };
    const checkNow = (doc, basis, version = null) => { if (!fcCtx) return; const r = version != null ? nowCheckOf(doc, version) : (() => { try { return formatCheck(doc, fcCtx); } catch (e) { console.error('[서식 점검]', e?.stack || e); return null; } })(); fc = r ? { ...r, basis } : null; };
    let fcBase = null; let fcAppliedKey = null; let fcApplied = null;
    if (!pageEstimateEnabled(this.cfg)) {
      if (fcCtx) await this._read(id, async () => { const { doc, meta } = await this._load(id); checkNow(doc, 'now', meta.version); });
      return result({ skipped: '쪽 수 어림이 꺼져 있다' });
    }
    const lim = estimateLimits(this.cfg);
    const t0 = Date.now();
    try {
      // ① 한 시점의 문서·meta 를 잡는다(문서 대기열 안 — 짧게: 직렬화와 깊은 사본만)
      const snap = await this._read(id, async () => {
        const { doc, meta } = await this._load(id);
        const chars = (doc.header?.xml?.length || 0) + doc.sections.reduce((n, s) => n + s.xml.length, 0);
        const key = `${this.store.dir}\u0000${id}\u0000${meta.version}`;
        const r = rid != null ? meta.requests.find((x) => x.rid === Number(rid)) : null;
        if (rid != null && !r) return { key, gone: `요청 #${rid} 이 없다` };
        const pending = r ? MT.requestItems(this._reqProposals(meta, r)).filter((x) => x.state === 'open' && x.gid == null).flatMap((x) => x.list.filter((p) => p.status === 'pending')).length
          : meta.proposals.filter((p) => pids.includes(p.pid) && p.status === 'pending').length;
        const want = dry || pending > 0;
        const big = chars > lim.maxChars ? `문서가 커서(XML ${Math.round(chars / 1e4) / 100}MB > ${Math.round(lim.maxChars / 1e4) / 100}MB)` : null;
        const tooBig = big ? `${big} 반영 흉내를 하지 않았다` : pending > lim.maxPending ? `대기 제안이 많아(${pending} > ${lim.maxPending}) 반영 흉내를 하지 않았다` : null;
        // 큰 문서의 구조 op(2026-11-17): 개체 → 본문은 글상자 수천 개를 문단·표로 바꿔 결과가 훨씬 작다(24쪽 PDF 변환 문서 XML 16MB → 결과 1MB 남짓).
        // 사본 흉내(서버 스레드) 대신 조판 작업자가 문서 바이트에 구조 op 만 반영해 어림한다 — 서버 스레드는 직렬화(16MB 45ms)만 한다
        const structure = big && want && pending <= lim.maxPending ? this._structureOnly(meta, r, { pids, steps }) : null;
        // 서식 점검: 반영 흉내를 하지 않으면 지금 문서에서(흉내를 하면 _simulateAll 이 사본에서 센다)
        if (fcCtx && !(want && !tooBig)) { if (big) fc = { items: [], counts: {}, total: 0, blocking: 0, skipped: `${big} 서식 점검을 하지 않았다` }; else checkNow(doc, want ? 'now_many' : 'now', meta.version); }   // [hwpx-cowork] 2026-12-11 여기서 흉내를 건너뛴 까닭은 대기 제안 수(큰 문서는 앞 갈래) — 예전 'now_big'(문서가 커)은 틀린 까닭
        // 흉내를 하면: 지금 문서의 점검(새로 생긴 항목을 가르는 기준) + 같은 판·같은 대기 제안의 사본 점검 기억(dry_run 은 이번 ops 가 들어 기억하지 않는다)
        if (fcCtx && want && !tooBig) {
          fcBase = nowCheckOf(doc, meta.version);
          if (!dry) {
            const sel = r ? MT.requestItems(this._reqProposals(meta, r)).filter((x) => x.state === 'open' && x.gid == null).flatMap((x) => x.list.filter((p) => p.status === 'pending')).map((p) => p.pid)
              : meta.proposals.filter((p) => pids.includes(p.pid) && p.status === 'pending').map((p) => p.pid);
            fcAppliedKey = `${this.store.dir}\u0000${id}\u0000${meta.version}\u0000${fcSig}\u0000${rid ?? ''}\u0000${sel.sort((a, b) => a - b).join(',')}`;
            fcApplied = checkMemo.get(fcAppliedKey) || null;
          }
        }
        const needNow = !nowCache.has(key);
        const bytes = (want && !tooBig) || needNow || structure ? docBytesSync(doc) : null;
        // [hwpx-cowork] 2026-12-12 dry_run 이면 이 시점의 상태 지문(저장 때 같은 상태면 이 결과를 다시 쓴다 — _reusedEstimate)
        const state = dry && want && !tooBig && !structure ? this._estimateState(meta, rid, pids, author, fcSig) : null;
        return { key, version: meta.version, pending, want, tooBig, structure, bytes, state, meta: want && !tooBig ? structuredClone(meta) : null };
      });
      if (snap.gone) return result({ skipped: snap.gone });
      // ② 사본에서 제안 만들기(dry_run)·반영 흉내 — 서버 스레드, 시간 한도
      if (snap.want && snap.structure) { out.note = `${snap.tooBig.replace(' 반영 흉내를 하지 않았다', '')} 사본 반영 흉내 대신 조판 작업자에서 구조 op(개체 → 본문·쪽 구성)만 반영해 어림했다${snap.structure.others ? ` — 다른 대기 제안·op ${snap.structure.others}건은 넣지 않았다` : ''}`; out.stopped = '문서가 커서 사본 반영 흉내를 하지 않았다'; }
      else if (snap.want && snap.tooBig) { out.note = snap.tooBig; out.stopped = snap.tooBig; }
      else if (snap.want) {
        const budget = check ? checkBudgetMs(lim, { steps, proposals: snap.pending }) : saveBudgetMs(lim, snap.pending);   // [hwpx-cowork] 2026-12-11 일의 양만큼(checkBudgetMs·saveBudgetMs)
        const capped = until != null ? Math.min(t0 + budget, Number(until) - (lim.dryReserveMs || 0)) : t0 + budget;   // [hwpx-cowork] 2026-12-21 C0
        sim = await this._simulateAll(id, { bytes: snap.bytes, meta: snap.meta, rid: rid != null ? Number(rid) : null, pids, steps, author, deadline: capped, checkCtx: fcApplied ? null : fcCtx, origins: !!fcCtx && !!(fixCall || fixAll || (dry && dryRunId)) && checkFixOn() });
        if (sim.check && !sim.abort && fcAppliedKey) memoCheck(fcAppliedKey, () => sim.check);
        const all = sim.abort ? null : fcApplied || sim.check;
        // 기준(지금 문서) 대비 새로 생긴 항목을 가른다 — 기준을 세지 못했으면 가르지 않는다(되돌림 없음)
        if (all) fc = fcBase ? { ...markFresh(all, fcBase), basis: 'all_applied' } : { ...all, basis: 'all_applied' };
        if (keepBytes && sim.after && !sim.abort) applied = sim.after;   // 한/글 대조(server/format-check-hangul.js)가 같은 사본을 연다 — 영수증·JSON 에는 싣지 않는다
        // 흉내가 멈췄으면(시간 한도·반쯤 바꾼 실패) 지금 문서에서 센다 — 기준을 밝힌다
        if (fcCtx && !fc) await this._read(id, async () => { const { doc, meta } = await this._load(id); checkNow(doc, 'now_partial', meta.version); });
        // stopped(2026-11-20 §19): 흉내가 중간에 멈췄음을 글(note)만이 아니라 칸으로도 — apply_failed 가 비어도 '실패 없음'이 아니다(영수증 맨 위 apply_check 가 이것을 본다)
        if (sim.abort) { out.note = sim.abort; out.stopped = sim.abort; sim.after = null; }
        // [hwpx-cowork] 2026-12-21 P3 멈춘 흉내의 한도(열거되지 않는 칸 — 영수증에는 싣지 않는다): dry_run 항목이 적어 두고(server/mcp2/dry-run-store.js simStop) 같은 판의 사본 보기가 같은 흉내를 다시 하지 않게
        if (sim.abort) Object.defineProperty(out, 'stop_budget_ms', { value: Math.max(0, capped - t0), enumerable: false, configurable: true });
      }
      // ③ 조판(작업자 스레드)
      const docs = []; const cached = nowCache.get(snap.key);
      if (!cached) docs.push({ bytes: snap.bytes });
      // covered: 글 앞 그림이 본문 글을 덮는 쪽을 잰다(개체 → 본문 결과만 — 쪽마다 배치를 읽어 작업자 시간이 든다)
      // [hwpx-cowork] 2026-12-11 dry_run 의 사본은 같은 일에서 새로 생긴 거의 빈 쪽을 당기는 안도 잰다(지금 문서의 거의 빈 쪽 글 지문과 견준다 — 큐를 다시 타지 않는다)
      const sparsePlan = dry && Array.isArray(rawOps) && process.env.HWPX_COWORK_SPARSE_FIX !== '0' ? { ...(cached ? { known: (cached.sparseSig || []).map(([, g]) => g) } : { first: 0 }), budgetMs: SPARSE_PLAN_MS, max: 2 } : null;
      if (sim?.after) docs.push({ bytes: sim.after, ...(sim.flow ? { covered: true } : {}), ...(sparsePlan ? { sparsePlan } : {}) });
      else if (snap.want && snap.structure) docs.push({ bytes: snap.bytes, ops: snap.structure.lists, covered: true });
      let res = { ok: true, results: [] };
      if (docs.length) res = await layoutChecker().estimate(docs, { waitMs: lim.waitMs, sparseBelow: SPARSE_FILL });
      // 조판 작업자가 바빠도 반영 흉내의 결과(실패할 제안)는 버리지 않는다(2026-11-20 §19 — 예전에는 쪽 수와 함께 apply_failed 도 빠져 완료 막기가 지나갔다)
      if (!res.ok) return result(dropUndef({ skipped: BUSY[res.reason] || `쪽 수를 빼었다(${res.error || res.reason})`, stopped: out.stopped,
        ...(sim && !sim.abort ? { pending: sim.applied + sim.applyFailed.length } : {}), ...(sim?.applyFailed?.length ? { apply_failed: sim.applyFailed.slice(0, 10) } : {}) }));
      const now = cached || res.results[0];
      if (now?.texts) delete now.texts;   // [hwpx-cowork] 2026-12-19 본문 글은 사본(after)의 주소를 잇는 데만 — 기억하지 않는다
      if (!cached) remember(snap.key, now);
      let after = docs.length > (cached ? 0 : 1) ? res.results[cached ? 0 : 1] : null;
      // 구조 op 를 작업자에서 반영하지 못했으면(지문이 바뀐 대기 제안 등) '모두 반영하면'을 뺀다
      if (after?.error) { out.note = [out.note, `구조 op 를 반영해 보지 못해 모두 반영한 쪽 수를 빼었다(${String(after.error).slice(0, 120)})`].filter(Boolean).join(' · '); after = null; }
      const shown = after || now;
      Object.assign(out, {
        now: now.pages,
        ...(after ? { all_applied: after.pages } : {}),
        ...(shown.lastFill != null ? { last_page_fill: shown.lastFill } : {}),
        // [hwpx-cowork] 2026-12-10 4차: 마지막 쪽 본문 끝에 남은 높이(HU — '거의 찼다' 알림은 이것이 100 HU 이하일 때)
        ...(shown.lastRoomHu != null ? { last_page_room_hu: shown.lastRoomHu } : {}),
        // [hwpx-cowork] 2026-12-10 쓴 분량(쪽) = 앞 쪽 수 + 마지막 쪽 찬 비율(예 8.89 — 사용자 지시)
        ...(shown.lastFill != null && shown.pages ? { used: Math.round((shown.pages - 1 + shown.lastFill) * 100) / 100 } : {}),
        ...(shown.sections.length > 1 ? { sections: shown.sections } : {}),
        ...(sim && !sim.abort ? { pending: sim.applied + sim.applyFailed.length } : {}),
        ...(sim?.applyFailed?.length ? { apply_failed: sim.applyFailed.slice(0, 10) } : {}),
        ...(sim?.tracked ? { tracked_note: '문서에 처리하지 않은 변경 추적이 있어 지운 글도 쪽 수에 든다' } : {}),
      });
      // 마지막 쪽이 거의 찼으면 한/글에서 한 쪽 넘칠 수 있다(2026-11-17 — artifacts/mcp-round3-20261117/codex/REPORT.md 문제 2: X08 은 엔진 5쪽·마지막 쪽 0.99 인데
      // 한/글 2022 는 6쪽(참고문헌 마지막 한 줄). 맞은 P1 은 엔진 0.52 / 한/글 0.60쯤 — 한/글 쪽이 0.1 가까이 더 차는 일이 있어 문턱 0.9 — 12-10 사용자 결정으로 0.99, 같은 날 4차로 끝에 남은 높이 100 HU 이하, 위 lastPageFull).
      // 반대쪽(마지막 쪽이 아주 적게 참 → 한/글에서 한 쪽 줄어듦)은 아직 근거가 없어 알리지 않는다
      if (lastPageFull(shown.lastRoomHu)) out.note = [out.note, FULL_NOTE(shown.lastRoomHu.toLocaleString('en-US'))].filter(Boolean).join(' · ');
      if (shown.lastFill != null && shown.pages > 1 && shown.lastFill <= LIGHT_LAST_PAGE && shown.lastBodyMm) out.note = [out.note, LIGHT_NOTE(Math.round(shown.lastFill * shown.lastBodyMm), rid)].filter(Boolean).join(' · ');
      // 거의 빈 쪽(쪽 번호는 1부터 — now·all_applied 와 같은 셈)
      // [hwpx-cowork] 2026-12-11 그 쪽의 본문 문단 범위(server/layout-worker.js sparseWhere — at:[첫, 끝], continued = 첫 문단이 앞 쪽에서 이어짐)
      const whereOf = new Map((shown.sparseAt || []).map(([p, a, b, c]) => [p, { at: a === b ? [a] : [a, b], ...(c ? { continued: true } : {}) }]));
      const sparse = (shown.fills || []).filter(([, f]) => f < SPARSE_FILL).map(([p, f]) => ({ page: p + 1, fill: f, ...(whereOf.get(p) || {}) }));
      if (sparse.length) { out.sparse = sparse.slice(0, 10); out.note = [out.note, SPARSE_NOTE(out.sparse)].filter(Boolean).join(' · '); }
      if (out.sparse && after?.sparsePlans?.plans?.length) await this._sparseFixes(id, out, after.sparsePlans, { version: snap.version, rawOps, dryRunId, readAt });
      const tail = (shown.tailShort || []).map(([p, f]) => ({ page: p + 1, fill: f }));
      if (tail.length) { out.tail = tail.slice(0, 10); out.note = [out.note, TAIL_NOTE(out.tail)].filter(Boolean).join(' · '); }
      // [hwpx-cowork] 2026-12-19 쪽 끝에 홀로 남은 제목(막지 않는다) — 지정 서식 예시에도 홀로 남은 같은 스타일이면 세지 않는다
      // [hwpx-cowork] 2026-12-20 예시의 꼴(홀로 남은 제목의 스타일·좁은 칸 줄 바뀜의 칸 폭·글자 크기)은 한 번 재어 함께 기억한다 — 좁은 칸 줄 바뀜도 예시에 같은 꼴이면 세지 않는다
      const exampleLooks = async () => {
        const ex = fcCtx?.headExample;
        if (!ex?.key || !ex.bytes) return null;
        if (!exampleHeadMemo.has(ex.key)) {
          let got = null;
          try { const r = await layoutChecker().estimate([{ bytes: ex.bytes, headsOnly: true }], { waitMs: lim.waitMs }); if (r.ok && r.results?.[0] && !r.results[0].error) got = { styles: new Set((r.results[0].heads || []).map((h) => h.style).filter(Boolean)), cells: new Set((r.results[0].cellWraps || []).map(wrapLook)), slacks: imgSlackLooks(r.results[0].imgSlacks) }; }
          catch { got = null; }
          if (got) { exampleHeadMemo.set(ex.key, got); while (exampleHeadMemo.size > 32) exampleHeadMemo.delete(exampleHeadMemo.keys().next().value); }
        }
        return exampleHeadMemo.get(ex.key) || null;
      };
      if (shown.cellWraps?.length) {
        const exLooks = await exampleLooks();
        const before = shown === after && now ? new Set((now.cellWraps || []).map(wrapSig)) : null;
        const list = shown.cellWraps.filter((c) => !exLooks?.cells?.has(wrapLook(c))).map((c) => (before && !before.has(wrapSig(c)) ? { ...c, fresh: true } : c));
        if (list.length) Object.defineProperty(out, 'cellWraps', { value: list, enumerable: false, configurable: true });
      }
      // [hwpx-cowork] 2026-12-21 배경 그림 칸의 세로 여유가 예시의 같은 꼴 칸(그림·칸 자리·칸 폭·표 크기)보다 크게 줄었으면(1/4 아래) 서식 점검 '넘침'의 img_box(막지 않는다).
      // 예시에 그 꼴 칸이 없거나 예시 여유가 작으면 세지 않는다 — 예시와 같은 줄 수면 여유도 같다
      if (shown.imgSlacks?.length) {
        const slacks = (await exampleLooks())?.slacks;
        const before = shown === after && now ? new Set((now.imgSlacks || []).map((c) => `${c.key}|${c.slack}`)) : null;
        const list = imgBoxesOf(shown.imgSlacks, slacks, before);
        if (list.length) Object.defineProperty(out, 'imgBoxes', { value: list, enumerable: false, configurable: true });
      }
      if (shown.heads?.length) {
        let heads = shown.heads;
        const same = (await exampleLooks())?.styles;
        if (same?.size) heads = heads.filter((h) => !(h.style && same.has(h.style)));
        if (heads.length) {
          let map = null;
          if (shown === after && after.texts) {
            try {
              const nowTexts = await this._read(id, async () => { const { doc, meta } = await this._load(id); return meta.version === snap.version ? docBodyTexts(doc) : null; });
              if (nowTexts) map = this._readerRefs(id, mapAfterRefs(nowTexts, after.texts, rawOps || []), snap.version, readAt);
            } catch (e) { console.error('[홀로 남은 제목]', e?.stack || e); map = null; }
            if (!map) map = new Map();   // 주소를 잇지 못하면 글로만
          }
          out.heads = heads.map((h) => ({ page: h.page + 1, at: h.ref, ...(h.next ? { next: h.next } : {}), text: h.text, ...(h.style ? { style: h.style } : {}), fix: orphanFix(h, map, rawOps || [], { dry, dryRunId }) }));
          out.note = [out.note, HEADS_NOTE(out.heads)].filter(Boolean).join(' · ');
        }
      }
      if (after?.texts) delete after.texts;
      if (shown.lastAlone) { out.last_alone = { page: shown.lastAlone.page + 1, at: shown.lastAlone.ref, kind: shown.lastAlone.kind, ...(shown.lastAlone.fill != null ? { fill: shown.lastAlone.fill } : {}) }; out.note = [out.note, LAST_ALONE_NOTE(out.last_alone)].filter(Boolean).join(' · '); }
      // 가려진 쪽(2026-11-17 — 개체 → 본문 결과): 글 앞 그림이 본문 글 위에 그려지는 쪽(쪽 번호 1부터 — 엔진 배치로 잰 값, 그림의 투명도는 보지 않는다)
      if (after?.covered?.length) { out.covered = after.covered.slice(0, 10).map((p) => p + 1); out.note = [out.note, COVERED_NOTE(out.covered, after.covered.length)].filter(Boolean).join(' · '); }
      // [hwpx-cowork] 2026-12-22 새로 생긴 항목의 고침(좁은 칸 줄 바뀜·배경 그림 칸·폭 넘침)을 조판으로 확인해 patch 로(server/check-fix.js). 고칠 항목이 없거나 고침을 실을 자리가 없는 길(완료 확인·화면 점검 보기)이면 아무것도 하지 않는다
      if ((fixCall || fixAll || (dry && dryRunId)) && fc && !fc.skipped && (shown === after ? sim?.after : fixAll && !snap.want) && checkFixOn()) {
        try {
          const onAfter = shown === after;
          const plan = await planCheckFixes(this, id, { bytes: onAfter ? sim.after : snap.bytes || await this._read(id, async () => { const { doc, meta } = await this._load(id); return meta.version === snap.version ? docBytesSync(doc) : null; }),
            meta: snap.meta || this._metaView(id), wraps: out.cellWraps, imgs: out.imgBoxes, items: fc.items, known: (shown.cellWraps || []).map((c) => `${c.ref}|${c.at}`), shown,
            origins: onAfter ? sim.origins : null, call: fixCall || (dry && dryRunId ? { id: dryRunId, ops: rawOps } : null), nowDoc: onAfter && snap.bytes ? async () => new HwpxDoc(containerFromBytesSync(snap.bytes)) : null,
            leftMs: until != null ? Number(until) - Date.now() : Infinity, waitMs: lim.waitMs, sparseBelow: SPARSE_FILL, all: !onAfter, viewer, version: snap.version });
          if (plan) Object.defineProperty(out, 'fixPlan', { value: plan, enumerable: false, configurable: true });
        } catch (e) { console.error('[서식 점검의 고침]', e?.stack || e); }
      }
      const ret = result(out);
      // [hwpx-cowork] 2026-12-12 저장 때 다시 쓸 수 있는 dry_run 결과(사용자 지시 '같은 걸 3번 넣지 않게'): 흉내를 끝까지 했고 만들기·반영 실패·건너뛴 op 가 없고
      // dry_run 에만 있는 칸(sparse[].fix — 이번 호출의 patch 안)이 없을 때만. 영수증·JSON 에는 싣지 않는다(열거되지 않는 칸)
      if (dry && snap.state && sim && !sim.abort && after && !sim.failed.length && !sim.skippedOps.length && !sim.applyFailed.length && !(out.sparse || []).some((x) => x.fix) && !(out.heads || []).some((x) => x.fix?.patch)) {
        Object.defineProperty(ret, 'reuse', { value: { ...snap.state, version: snap.version, todo: sim.todo, at: Date.now(), ...(fcCtx?.askedStyles ? { askedStyles: fcCtx.askedStyles } : {}) }, enumerable: false });
      }
      return ret;
    } catch (e) {
      // 어림은 덤이다 — 실패가 쓰기·읽기 응답을 깨지 않게
      console.error('[쪽 수 어림]', e?.stack || e);
      return result({ skipped: `쪽 수 어림 실패: ${String(e?.message || e).slice(0, 120)}` });
    }
  },

  /**
   * [hwpx-cowork] 2026-12-12 반영 흉내의 상태 지문 — 문서 판·제안 번호 셈·요청·작성자·서식 점검 조건·[모두 반영]에 들 대기 제안(agentEstimate 와 같은 고르기).
   * 같은 지문이면 사본에서 만들기·반영 흉내의 결과가 같다(같은 바이트·같은 meta·같은 단계)
   */
  _estimateState(meta, rid, pids, author, fcSig = '') {
    const r = rid != null ? meta.requests.find((x) => x.rid === Number(rid)) : null;
    const sel = (r ? MT.requestItems(this._reqProposals(meta, r)).filter((x) => x.state === 'open' && x.gid == null).flatMap((x) => x.list.filter((p) => p.status === 'pending')).map((p) => p.pid)
      : meta.proposals.filter((p) => (pids || []).includes(p.pid) && p.status === 'pending').map((p) => p.pid)).sort((a, b) => a - b);
    // 문서 설정(편집 방식·지정 서식 등)·첨부 목록은 판을 올리지 않고 바뀔 수 있다 — 지문에 넣는다(바뀌면 저장 전 검사를 다시 한다)
    const atts = (meta.attachments || []).map((a) => `${a.aid}:${a.size ?? ''}`).sort();
    return { sig: JSON.stringify([meta.version, meta.seq?.proposal ?? null, rid != null ? Number(rid) : null, String(author ?? ''), fcSig, sel, meta.settings ?? null, atts]), sel };
  },

  /**
   * [hwpx-cowork] 2026-12-12 저장 때 dry_run 의 반영 흉내 결과를 다시 쓴다(사용자 지시 — 같은 반영을 세 번 하지 않게). reuse = dry_run 의 agentEstimate 가 남긴 것
   * { sig, version, todo, pages, author }. 저장 전(before:true): 지금 상태 지문이 dry_run 때와 같아야 한다. 저장 뒤: dry_run 판 뒤의 기록이 모두 이 작성자의 것(이번 저장 —
   * 작업 기록 메모·메모 op 는 조판·서식 점검에 들지 않는다, 반영 흉내도 넣지 않는다)이고 [모두 반영]에 들 대기 제안이 흉내에서 반영한 제안과 같아야 한다.
   * 맞지 않으면 null(다시 잰다). 끄기 HWPX_DRY_REUSE=0
   */
  async _reusedEstimate(id, reuse, { rid = null, pids = [], author, before = false } = {}) {
    const got = await this._reusedEstimateCore(id, reuse, { rid, pids, author, before });
    if (reuse) DRY_REUSE_STATS[before ? (got ? 'saveHit' : 'saveMiss') : (got ? 'pagesHit' : 'pagesMiss')]++;
    return got;
  },

  async _reusedEstimateCore(id, reuse, { rid = null, pids = [], author, before = false } = {}) {
    if (!reuse || process.env.HWPX_DRY_REUSE === '0' || String(reuse.author ?? '') !== String(author ?? '')) return null;
    if (before) {
      // 서식 점검 조건(지정 서식·역할 등)도 같아야 한다 — 저장 영수증의 서식 점검을 dry_run 의 것으로 쓴다
      let fcSig = '';
      try { const c = await this._formatCheckCtx(id, { rid, asked: reuse.askedStyles }); fcSig = c ? ctxSig(c) : ''; } catch { return null; }
      let meta; try { meta = this._metaView(id); } catch { return null; }
      if (!meta) return null;
      return this._estimateState(meta, rid, pids, author, fcSig).sig === reuse.sig ? reuse : null;
    }
    let meta; try { meta = this._metaView(id); } catch { return null; }
    if (!meta) return null;
    if (!(meta.version >= reuse.version)) return null;
    const later = (meta.versions || []).filter((v) => v.n > reuse.version);
    if (later.length !== meta.version - reuse.version || later.some((v) => String(v.by ?? '') !== String(author ?? ''))) return null;
    const sel = this._estimateState(meta, rid, pids, author).sel;
    if (sel.length !== reuse.todo.length || sel.some((p, i) => p !== reuse.todo[i])) return null;
    const pages = structuredClone(reuse.pages);
    if (reuse.fixPlan) Object.defineProperty(pages, 'fixPlan', { value: reuse.fixPlan, enumerable: false, configurable: true });   // [hwpx-cowork] 2026-12-22
    return pages;
  },

  /**
   * [hwpx-cowork] 2026-12-11 새로 생긴 거의 빈 쪽의 고치는 안(조판 작업자 sparsePlans) → out.sparse[].fix. 사본 주소를 이번 호출의 op·지금 문서 주소로 잇는다(server/tighten-fix.js) —
   * 지금 문서의 본문 글은 같은 판일 때만(그새 바뀌었으면 잇지 않고 저장 뒤 읽기를 안내한다)
   */
  async _sparseFixes(id, out, sp, { version, rawOps, dryRunId, readAt = null }) {
    let map = null;
    if (sp.texts && sp.plans.some((x) => x.chosen)) {
      try {
        const nowTexts = await this._read(id, async () => { const { doc, meta } = await this._load(id); return meta.version === version ? docBodyTexts(doc) : null; });
        if (nowTexts) map = this._readerRefs(id, mapAfterRefs(nowTexts, sp.texts, rawOps || []), version, readAt);
      } catch (e) { console.error('[쪽 맞추기 안]', e?.stack || e); map = null; }
    }
    let n = 0;
    for (const plan of sp.plans) {
      const x = out.sparse.find((y) => y.page === plan.page + 1); if (!x) continue;
      x.fix = sparseFix(plan, { map, ops: rawOps || [], dryRunId }); if (x.fix.patch) n++;
    }
    if (n) out.note = [out.note, `고치는 안(앞 쪽으로 당기기 — 위험량이 가장 작은 것, patch)은 sparse[].fix`].filter(Boolean).join(' · ');
  },

  /**
   * [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기 분석 — read(view='tighten', id?, at?). id = '<요청 번호>'(그 요청의 대기 제안을 모두 반영한 사본) · 'p<쪽>'(그 쪽을 품은 덩이) ·
   * '<요청 번호>/p<쪽>', 끝에 줄일 양 'l<줄 수>'·'h<HU>'(사람이 'n줄 줄여'라고 할 때 — 그 양만 줄이는 안, 'p3/l2' 꼴로 이어 쓴다). at = 조일 대상(format 의 at 과 같은 꼴 — 지금 문서 주소라 요청 번호와 함께 쓰지 않는다). 던지는 것은 인자 오류뿐, 조판이 안 되면 글로 이유를 준다.
   * → { text, data }(data = 작업자 결과 — 시험·화면용)
   */
  // [hwpx-cowork] 2026-12-11 dryRunId: 그 dry_run 을 반영한 사본(기억한 바이트 — 판이 바뀌었으면 다시 흉내)을 재고, 고른 안은 ops 대신 그 dry_run 의 patch 로(server/tighten-fix.js)
  async tightenView(id, { item = null, at = null, dryRunId = null, user = null } = {}) {
    const m = /^(?:(\d+))?(?:\/?p(\d+))?(?:\/?([lh])(\d+(?:\.\d+)?))?$/i.exec(String(item ?? '').trim());
    // [hwpx-cowork] 2026-12-11 오류 자리 — 받은 id 를 함께
    if (!m) throw new ServiceError('BAD_ARGS', `read(view='tighten') 의 id 는 '<요청 번호>'·'p<쪽>'·'<요청 번호>/p<쪽>' 꼴이고, 줄일 양은 끝에 'l<줄 수>'·'h<HU>'('p2/l3')입니다 — 받은 id ${quote(item, 40)}`);
    let rid = m[1] != null ? Number(m[1]) : null; const page = m[2] != null ? Number(m[2]) : null;
    const amount = m[3] ? (m[3].toLowerCase() === 'l' ? { lines: Number(m[4]) } : { hu: Number(m[4]) }) : null;
    if (amount && !(amount.lines > 0 || amount.hu > 0)) throw new ServiceError('BAD_ARGS', `줄일 양은 0보다 커야 합니다 — 받은 id ${quote(item, 40)}`);
    const scope = at == null ? null : (Array.isArray(at) ? at : [at]);
    if (rid != null && scope) throw new ServiceError('BAD_ARGS', "at 은 지금 문서의 주소라 요청 번호(id)와 함께 쓰지 않습니다 — 모두 반영한 사본은 덩이 전체를 잰다");
    const hasDry = dryRunId != null && String(dryRunId).trim() !== '';
    if (hasDry && scope) throw new ServiceError('BAD_ARGS', 'at 은 지금 문서의 주소라 dry_run_id 와 함께 쓰지 않습니다 — 덩이는 id=\'p<쪽>\'(사본의 쪽)로 고른다');
    if (!pageEstimateEnabled(this.cfg)) return { text: '쪽 수 어림이 꺼져 있어 조이기 분석을 하지 않았다' };
    const lim = estimateLimits(this.cfg);
    let bytes = null; let basis = ''; let dry = null;
    if (hasDry) {
      const { lookupDryRun } = await import('./mcp2/dry-run-store.js');
      const found = lookupDryRun(this, id, dryRunId, { by: user?.name ?? null, allowCommitted: true });
      if (found.error) throw new ServiceError('BAD_ARGS', found.error === 'OTHER_DOC' ? `dry_run_id ${dryRunId} 는 다른 문서의 결과입니다` : `dry_run_id ${dryRunId} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다)`);
      dry = found.entry; const version = this._metaView(id)?.version ?? null;
      // [hwpx-cowork] 2026-12-13 dry_run_id 와 그 dry_run 의 요청 번호(id='1')를 함께 주면 같은 사본을 가리킨다 — 받아 dry_run 사본으로 잰다(실험 e3-cc·e5-cx 가 이 꼴로 BAD_ARGS).
      // 다른 요청 번호면 두 사본이 달라 고를 수 없다 — 그때만 오류
      if (rid != null) {
        if (dry.rid != null && dry.rid !== rid) throw new ServiceError('BAD_ARGS', `dry_run_id ${dryRunId} 는 요청 #${dry.rid} 의 결과인데 id 는 요청 ${quote(item, 20)} 입니다 — dry_run 사본은 id 없이(쪽은 id='p<쪽>') 또는 그 요청 번호로`);
        rid = null;
      }
      if (dry.appliedBytes && dry.docVersion === version) bytes = dry.appliedBytes;
      else if (typeof this._simulateDryRun === 'function') {
        const sim = await this._simulateDryRun(id, dry, user);
        if (!sim.appliedBytes) return { text: `dry_run('${dry.id}') 사본을 만들지 못해 조이기 분석을 하지 않았다(${sim.error || '결과 없음'})` };
        bytes = sim.appliedBytes;
      } else return { text: `dry_run('${dry.id}') 사본이 없어 조이기 분석을 하지 않았다` };
      basis = `dry_run('${dry.id}') 을 반영한 사본 — 쪽·주소는 사본의 것, 고른 안은 patch`;
    }
    if (rid != null) {
      const est = await this.agentEstimate(id, { rid, keepBytes: true });
      if (est.skipped && !est.applied_bytes) return { text: `조이기 분석을 하지 않았다: ${est.skipped}` };
      if (est.applied_bytes) { bytes = est.applied_bytes; basis = `요청 #${rid} 의 대기 제안 ${est.pending ?? 0}건을 모두 반영한 사본 — op 의 대상은 구역 단위`; }
      else if (est.stopped) return { text: `모두 반영한 사본을 만들지 못해 조이기 분석을 하지 않았다: ${est.stopped}` };
    }
    if (!bytes) {
      const got = await this._read(id, async () => {
        const { doc } = await this._load(id);
        const chars = (doc.header?.xml?.length || 0) + doc.sections.reduce((n, s) => n + s.xml.length, 0);
        return chars > lim.maxChars ? { big: `문서가 커서(XML ${Math.round(chars / 1e4) / 100}MB) 조이기 분석을 하지 않았다` } : { bytes: docBytesSync(doc) };
      });
      if (got.big) return { text: got.big };
      bytes = got.bytes;
    }
    const budgetMs = lim.tightenBudgetMs ?? 12000;
    const r = await layoutChecker().tighten({ bytes, page, budgetMs, ...(amount ? { amount } : {}), ...(scope ? { at: scope } : {}), ...(dry ? { basis, mapNew: true } : basis ? { scopeBy: 'section', basis } : {}) }, { waitMs: lim.waitMs, timeoutMs: budgetMs + 15000 });
    if (!r.ok) return { text: BUSY[r.reason] ? BUSY[r.reason].replace('쪽 수를 빼었다', '조이기 분석을 하지 못했다').replace("read(view='page')", "read(view='tighten')") : `조이기 분석을 하지 못했다(${r.error || r.reason})` };
    const d = r.data;
    if (dry) return this._tightenDryText(id, d, dry);
    return { text: (d.text || '') + (d.cut ? `\n(${d.cut})` : ''), data: d };
  },

  /** [hwpx-cowork] 2026-12-11 dry_run 사본의 조이기 분석 → 고른 안을 그 dry_run 의 patch 로(사본 주소 → 이번 호출의 op 문단·지금 문서 주소 — server/tighten-fix.js) */
  async _tightenDryText(id, d, dry) {
    const { texts, charPicks, ...data } = d;
    let lines = String(d.text || '').split('\n').filter((l) => !l.startsWith('ops: '));
    if (d.chosen?.picks?.length && texts) {
      const nowTexts = await this._read(id, async () => { const { doc } = await this._load(id); return docBodyTexts(doc); }).catch(() => null);
      const map = nowTexts ? mapAfterRefs(nowTexts, texts, dry.ops || []) : null;
      const pp = map ? planPatch(d.chosen.picks, map, dry.ops || [], { charOf: new Map(charPicks || []) }) : null;
      if (pp?.patch.length) {
        lines.push(`patch(dry_run_id='${dry.id}' — 이번 호출의 넣기 문단 ${pp.mapped.insert}개는 {op, paragraph, merge:{format}}, 있던 문단·표 ${pp.mapped.existing}곳은 {add:{op:'tighten', at}}): ${JSON.stringify(pp.patch)}`);
        lines.push(`edit({dry_run_id:'${dry.id}', patch, dry_run:true}) 로 다시 확인한다${pp.approx ? ' — 줄바꿈으로 갈린 op 문단은 더 많이 내린 값 하나로' : ''}`);
        data.patch = pp.patch;
      }
      if (pp?.unmapped.length) lines.push(`op 로 잇지 못한 ${pp.unmapped.length}곳(${pp.unmapped.slice(0, 5).join('·')}${pp.unmapped.length > 5 ? ' …' : ''} — 사본 주소): 저장 뒤 read(view='tighten')로 다시 잰다`);
      if (!map) lines.push('지금 문서의 글을 읽지 못해 patch 를 만들지 않았다');
    }
    if (d.cut) lines.push(`(${d.cut})`);
    return { text: lines.join('\n'), data };
  },

  /**
   * 큰 문서에서 조판 작업자가 반영해 볼 구조 op 묶음(문서 대기열 안 — meta 만 본다) → { lists: [ops…](반영 차례), others(넣지 않은 대기 제안·op 수) } | null.
   * 개체 → 본문(objects_to_body)이 들 때만 — 결과가 원문보다 훨씬 작아지는 op 라야 원문 대신 결과로 어림하는 뜻이 있다. 첨부가 드는 op(바탕쪽 그림)는 작업자에 첨부가 없어 하지 않는다.
   * 고르기는 [모두 반영]·_simulateAll 과 같다: rid 면 그 요청의 열린 항목·비교안 아닌 대기 제안(제안 번호 차례), 아니면 pids 가운데 대기 제안, dry_run 이면 이번 ops 의 구조 단계를 맨 뒤에
   */
  _structureOnly(meta, r, { pids = [], steps = null } = {}) {
    const pend = (r ? MT.requestItems(this._reqProposals(meta, r)).filter((x) => x.state === 'open' && x.gid == null).flatMap((x) => x.list.filter((p) => p.status === 'pending'))
      : meta.proposals.filter((p) => p.status === 'pending' && p.gid == null && pids.includes(p.pid))).sort((a, b) => a.pid - b.pid);
    const layout = pend.filter((p) => p.type === 'page_layout' && Array.isArray(p.pageLayout?.ops));
    const own = Array.isArray(steps) ? steps.filter((s) => s.kind === 'structure') : [];   // [hwpx-cowork] 2026-12-22 스타일 정의만 뗀 앞 단계가 있으면 둘(server/mcp2/ops.js)
    const lists = [...layout.map((p) => p.pageLayout.ops), ...own.map((s) => s.ops)];
    if (!lists.some((ops) => ops.some((op) => op.op === 'objects_to_body')) || lists.some((ops) => ops.some((op) => op.attachment_id))) return null;
    const others = pend.length - layout.length + (Array.isArray(steps) ? steps.filter((s) => !['structure', 'memo', 'reply', 'withdraw'].includes(s.kind)).length : 0);
    return { lists, others };
  },

  /**
   * 사본 흉내(동기 부분 앞에 그림만 비동기로 그린다) → { after(바이트)|null, made, failed, skippedOps, applied, applyFailed, tracked, flow(개체 → 본문을 반영함), abort? }.
   * 실제 반영 경로(_proposeCore·_orderedApplier·_applyCore)를 사본 ctx(preview — 되돌리기 사본 파일을 쓰지 않는다)에 그대로 돌린다
   */
  async _simulateAll(id, { bytes, meta, rid, pids, steps, author, deadline, createOnly = false, onlyMade = false, checkCtx = null, skipPids = null, origins = false }) {
    const extra = new Map(); let n = 0;
    const out = { after: null, made: 0, failed: [], skippedOps: [], applied: 0, applyFailed: [], tracked: false };
    // [hwpx-cowork] 2026-12-21 C3 reached = 만들기까지 해 본 op 차례(만듦·실패 모두), created = 만들기 단계를 끝까지 했다, layouts = 쪽 구성 제안의 미리 본 결과 [op, labels, result]
    out.reached = []; out.created = false; out.layouts = [];
    // 그림(svg·svg 첨부): 첨부를 만들지 않고 사본 meta 에 임시 첨부로 그린다(보일 폭·비율만 쓰이므로 낮은 dpi)
    const figures = new Map();
    for (const step of steps || []) {
      if (step.kind !== 'figure') continue;
      const b = step.input;
      try {
        let svg = b.svg ?? null; let aid = b.aid != null && b.aid !== '' ? String(b.aid) : null;
        if (aid) { const a = this._att(meta, aid); if (/\.svg$/i.test(a.name || '') || /\.svg$/i.test(a.file || '')) { svg = this.attach.bytes(id, a).toString('utf8'); aid = null; } }
        let widthMm = b.widthMm;
        // [hwpx-cowork] 2026-12-03 그림 바이트(imageBase64 — skill 묶음 그림을 서버가 푼 것): 임시 첨부로
        if (!aid && svg == null && b.imageBase64) {
          const png = Buffer.from(String(b.imageBase64).replace(/^data:[^,]*,/, ''), 'base64');
          aid = `estimate-${++n}`; extra.set(aid, png);
          const ext = /\.(\w+)$/.exec(String(b.fileName || ''))?.[1] || 'png';
          meta.attachments.push({ aid, name: `${aid}.${ext}`, file: `${aid}.${ext}`, mime: `image/${ext === 'jpg' ? 'jpeg' : ext}`, size: png.length, kind: 'image' });
        }
        if (!aid) {
          if (svg == null) throw new ServiceError('BAD_FIGURE', '그림은 첨부(attachment_id)·svg 중 하나로 주세요');
          const r = await this._renderFigure(id, { svg, widthMm: b.widthMm, afterRef: b.afterRef, replaceRef: b.replaceRef }, { dpi: 72 });
          if (b.widthMm != null || !b.replaceRef) widthMm = r.widthMm;
          aid = `estimate-${++n}`; extra.set(aid, r.png);
          meta.attachments.push({ aid, name: `${aid}.png`, file: `${aid}.png`, mime: 'image/png', size: r.png.length, kind: 'image' });
        }
        figures.set(step, { aid, widthMm });
      } catch (e) { if (!isolated(e)) throw e; figures.set(step, { error: e }); }
    }
    // [hwpx-cowork] 2026-12-02 칸 안 그림(표 고치기 제안의 figure — svg 글·svg 첨부): 위 그림과 같이 임시 첨부로 그린다(server/mcp2/service.js _cellFigureInput). 원래 단계는 고치지 않는다
    // [hwpx-cowork] 2026-12-04 꼴의 그림도 사본에만 올린다. 직접 반영과 같은 이미지 번호 조회를 거친다.
    const cellInputs = new Map(), lookAids = new Map();
    for (const step of steps || []) {
      if (step.kind !== 'proposals') continue;
      for (const x of step.items) {
        if (x.lookPictures) {
          const input = await tablePictureInput(x, lookAids, (asset) => {
            const aid = `estimate-${++n}`;
            extra.set(aid, asset.bytes);
            meta.attachments.push({ aid, name: asset.file, file: asset.file, kind: 'image', size: asset.bytes.length });
            return { aid };
          });
          cellInputs.set(x, { input });
          // [hwpx-cowork] 2026-12-15 같은 표 고치기에 칸 svg 그림도 있으면(칸 안 새 표의 꼴 그림과 함께 — 검증 지적) 아래 칸 그림 길로 이어 간다
          if (input?.type !== 'table_edit') continue;
        }
        if (x.input?.type !== 'table_edit') continue;
        try {
          const put = (r) => { const aid = `estimate-${++n}`; extra.set(aid, r.png); meta.attachments.push({ aid, name: `${aid}.png`, file: `${aid}.png`, mime: 'image/png', size: r.png.length, kind: 'image' }); return { aid }; };
          const base = cellInputs.get(x)?.input || x.input;
          const input = await this._cellFigureInput(id, base, meta.attachments, { dpi: 72, put });
          if (input !== x.input) cellInputs.set(x, { input });
        } catch (e) { if (!isolated(e)) throw e; cellInputs.set(x, { error: e }); }
      }
    }
    const sim = sandbox(this, extra);
    await new Promise((r) => setImmediate(r));   // 직렬화(대기열 안)와 사본 읽기를 한 덩어리로 잡지 않게
    const doc = new HwpxDoc(containerFromBytesSync(bytes));
    const ctx = sim._ctx(id, doc, meta, author); ctx.preview = true; ctx.estimate = true;
    const trail = origins ? startTrail(meta, doc.sectionSizes()) : null;   // [hwpx-cowork] 2026-12-22 지금 주소 → 사본 주소(서식 점검의 고침을 지금 문서의 표로 잇는다)
    const late = () => Date.now() > deadline;
    // 서버 스레드를 오래 잡지 않게 30ms 마다 한 번 물러난다 — 사본만 고치므로 그 사이 다른 요청이 문서를 바꿔도 이 흉내와 섞이지 않는다
    // (P1 논문 대기 제안 54건 반영 흉내 1.7초가 한 덩어리였다 — 2026-11-17 측정)
    let slice = Date.now();
    const tick = async () => { if (Date.now() - slice > 30) { await new Promise((r) => setImmediate(r)); slice = Date.now(); } };
    const ABORT = (why) => ({ ...out, after: null, abort: why });
    const made = new Map();   // 사본 pid → op 차례
    // [hwpx-cowork] 2026-12-14 요청 없는 흉내 제안도 '같은 호출' 열쇠를 단다(server/format-bundle.js EDIT_CALL — 실제 저장의 edit 한 호출과 같게). 없으면 넣기 자리(_insertAfterRef)가
    // 열쇠 없는 예전 기록을 형제로 보아 실제 저장과 다른 자리에 놓았다(검증 지적)
    const simCall = rid == null ? `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}` : null;
    const create = (index, input, opts) => {
      try { const p = sim._proposeCore(ctx, { ...input, rid, ...(simCall ? { [EDIT_CALL]: input?.[EDIT_CALL] ?? simCall } : {}) }, author, opts); made.set(p.pid, index); out.made++; if (p.type === 'page_layout' && p.pageLayout) out.layouts.push([index, p.pageLayout.labels, p.pageLayout.result]); return p; }
      catch (e) { if (!isolated(e)) throw e; out.failed.push({ op: index, error: errText(e) }); return null; }
    };
    for (const step of steps || []) {
      await tick();
      if (late()) return ABORT('시간 한도를 넘어 반영 흉내를 멈췄다');
      if (step.kind === 'proposals') {
        for (const x of step.items) {
          const cell = cellInputs.get(x);
          if (cell?.error) { out.failed.push({ op: x.index, error: errText(cell.error) }); continue; }
          const given = cell?.input || x.input;
          for (const input of (given?.fieldFill ? expandFieldFill(doc, given) : [given])) { const { applyNow, ...rest } = input; create(x.index, rest); await tick(); }
        }
      } else if (step.kind === 'structure') create(step.indexes[0], { type: 'page_layout', pageLayout: { ops: step.ops, ...(step.follow ? { follow: true } : {}) } });
      else if (step.kind === 'solo_layout') create(step.index, { type: 'page_layout', pageLayout: { ops: step.ops } });   // [hwpx-cowork] 2026-12-04 XML 뼈대(op 하나 = 제안 하나)
      else if (step.kind === 'alternatives') {
        // 비교안(둘 이상)은 [모두 반영]에 들지 않는다 — 만들어 보기만(gid). 하나면 보통 바꿈처럼
        const { ref, find, occurrence, options } = step.input;
        const many = (options || []).length > 1;
        for (const o of options || []) create(step.index, { type: 'replace', ref, find: find ?? '', occurrence, replace: o.text, reason: o.reason, format: o.format, runs: o.runs, memo: false }, many ? { gid: 'estimate', option: 1 } : {});
        if (many) out.skippedOps.push({ op: step.index, why: '비교안은 모두 반영에 들지 않는다' });
      } else if (step.kind === 'chart') {
        const b = step.input;
        if (!b.chart || typeof b.chart !== 'object' || (b.sourceTable && (b.chart.categories !== undefined || b.chart.series !== undefined))) out.failed.push({ op: step.index, error: '오류(BAD_CHART): chart 명세를 확인하세요(source_table 과 직접 자료는 함께 쓰지 않는다)' });
        // proposeChart(server/service.js)와 같은 꼴 — caption·notes 는 2026-11-17 나-8(다른 갈래)이 더한 인자
        else create(step.index, { type: 'figure', afterRef: b.afterRef, figure: { nativeChart: b.chart, ...(b.sourceTable ? { sourceTable: b.sourceTable } : {}), widthMm: b.widthMm, heightMm: b.heightMm,
          ...(b.caption != null && b.caption !== '' ? { caption: b.caption } : {}), ...(b.notes != null ? { notes: b.notes } : {}) }, reason: b.reason });
      } else if (step.kind === 'figure') {
        const f = figures.get(step);
        if (f?.error) out.failed.push({ op: step.index, error: errText(f.error) });
        else create(step.index, { type: 'figure', afterRef: step.input.afterRef, figure: { aid: f.aid, caption: step.input.caption ?? '', widthMm: f.widthMm, ...(step.input.replaceRef ? { replaceRef: String(step.input.replaceRef) } : {}), ...(step.input.notes != null ? { notes: step.input.notes } : {}), ...(step.input.align ? { align: step.input.align } : {}) }, reason: step.input.reason });
      }
      else if (step.kind === 'withdraw') {
        // 거두기(2026-11-17 §10.4 나-4 — server/proposal-withdraw.js): 사본 meta 에서 대기 제안을 거둔다(맨 앞 단계라 뒤의 만들기·반영 흉내에서 빠진다)
        for (const pid of sim._withdrawTargets(meta, rid, author, { pids: step.pids, all: step.all }).pids) sim._withdrawCore(ctx, meta.proposals.find((p) => p.pid === pid), author);
      }
      else if (!['memo', 'reply'].includes(step.kind)) out.skippedOps.push({ op: step.index ?? step.indexes?.[0] ?? step.items?.[0]?.index, why: `${step.kind} 단계는 반영 흉내에 넣지 않았다` });
      // memo·reply 는 조판에 들지 않는다(만들지 않는다). 새 단계 종류가 생기면 위 갈래에 더한다(모르는 종류는 skipped_ops 로 알린다)
      out.reached.push(...(step.items ? step.items.map((x) => x.index) : step.indexes || (step.index != null ? [step.index] : [])));   // [hwpx-cowork] 2026-12-21 C3
    }
    out.created = true;
    // createOnly: 만들기만 해 본다(저장 전 검사 — server/mcp2/service.js agentEdit 가 한 호출을 통째로 저장하기 전에 저장해도 실패할 op 를 찾는다, 2026-11-17 §10.4 나-4)
    if (createOnly) return out;
    // [hwpx-cowork] 2026-12-04 사본에서도 같은 호출의 넣기와 새 차례를 연결한다. 만들어 본 번호는 이미 원래 op 차례다.
    for (const p of meta.proposals) if (made.has(p.pid) && p.type === 'toc' && p.toc?.create)
      p.toc.peers = [...made.keys()].filter(pid => pid !== p.pid);
    // 반영: [모두 반영](resolveRequest apply 'rest')과 같은 고르기 — 열린 항목의 비교안 아닌 대기 제안, 제안 번호 차례. 차례 새로 고침은 맨 뒤(다른 반영 뒤의 쪽 번호로)
    const r = rid != null ? meta.requests.find((x) => x.rid === rid) : null;
    // [hwpx-cowork] 2026-12-10 onlyMade: 이 호출이 만든 제안만 반영해 본다(서식 묶음 저장 전 검사 — server/format-bundle.js, 묶음은 따로 반영·되돌리는 한 덩어리)
    let todo = onlyMade ? meta.proposals.filter((p) => p.status === 'pending' && made.has(p.pid)) : r ? MT.requestItems(sim._reqProposals(meta, r)).filter((x) => x.state === 'open' && x.gid == null).flatMap((x) => x.list.filter((p) => p.status === 'pending'))
      : meta.proposals.filter((p) => p.status === 'pending' && p.gid == null && (made.has(p.pid) || pids.includes(p.pid)));
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침(B13) — skipPids = 이미 저장된 dry_run 이 만든 제안: 그 dry_run 을 다시 흉내 내면 같은 ops 를 다시 만들어 보므로
    // 저장된 제안까지 반영하면 같은 글이 두 번 들어간 사본이 된다(이번에 다시 만든 것은 남긴다)
    if (skipPids?.length) { const skip = new Set(skipPids); todo = todo.filter((p) => made.has(p.pid) || !skip.has(p.pid)); }
    out.todo = todo.map((p) => p.pid).sort((a, b) => a - b);   // [hwpx-cowork] 2026-12-12 반영해 본 제안 번호(저장 때 이 결과를 다시 쓸 수 있는지 — _reusedEstimate)
    todo = MT.groupBundles(todo.sort(MT.applyOrder));   // [모두 반영]과 같은 차례(server/memotext.js applyOrder — 서식 묶음은 보통 제안 뒤, 묶음 안은 차례 새로 고침이 맨 뒤)
    // [hwpx-cowork] 2026-12-22 여기에 들지 않는 앞선 대기 제안(요청 없는 호출의 앞 제안·묶음 밖 제안)이 더할 스타일을 쓰면 그 제안을 사본에 먼저 — 실제로도 그 제안 뒤에 반영한다
    // (server/service.js _assertStylesReady). 이것을 빼면 영수증이 '모두 반영에서 실패할 제안'으로 잘못 알렸다
    { const inTodo = new Set(todo.map((p) => p.pid)); const first = new Map();
      for (const p of todo) for (const name of sim._styleNamesOf(p)) { const g = sim._styleGivers(meta, p, name); if (g.length && !g.some((q) => inTodo.has(q.pid))) for (const q of g) first.set(q.pid, q); }
      for (const q of [...first.values()].sort((a, b) => a.pid - b.pid)) {
        const sig = docSig(doc);
        try { sim._applyCore(ctx, q, author); } catch (e) { if (!isolated(e) || !sameDoc(doc, sig)) return ABORT(`제안 #${q.pid} 반영이 문서를 반쯤 바꾼 채 실패해 쪽 수를 빼었다(${errText(e).slice(0, 120)})`); }
      } }
    out.flow = todo.some((p) => p.type === 'page_layout' && (p.pageLayout?.ops || []).some((op) => op.op === 'objects_to_body'));
    out.tracked = doc.changes().length > 0;
    const before = new Set(doc.changes().map((c) => c.id));
    const ordered = sim._orderedApplier(ctx, todo, author);
    for (const p of todo) {
      await tick();
      if (late()) return ABORT('시간 한도를 넘어 반영 흉내를 멈췄다');
      const sig = docSig(doc); const st = p.status;
      try { ordered.apply(p); out.applied++; }
      catch (e) {
        // [모두 반영]과 같은 규칙: 문서를 건드리기 전 오류는 그 제안만 실패, 반쯤 바꾼 뒤 오류면 실제 반영도 통째로 되돌린다 — 흉내를 멈춘다
        // 그 제안은 실제 [모두 반영]에서도 실패한다(반영 전체가 되돌려진다) — apply_failed 에도 싣는다(완료 막기 — server/mcp2/service.js agentEdit, 2026-11-17 REPORT.md 문제 1)
        out.applyFailed.push({ ...(made.has(p.pid) ? { op: made.get(p.pid) } : { pid: p.pid }), error: errText(e) });
        if (!isolated(e) || p.status !== st || !sameDoc(doc, sig)) return ABORT(`제안 ${made.has(p.pid) ? `(op ${made.get(p.pid)})` : `#${p.pid}`} 반영이 문서를 반쯤 바꾼 채 실패해 쪽 수를 빼었다(${errText(e).slice(0, 120)})`);
      }
    }
    await tick();
    if (late()) return ABORT('시간 한도를 넘어 반영 흉내를 멈췄다');
    // 반영이 만든 변경 추적은 수락한다(최종 글 기준 — rhwp 는 지운 글도 조판한다). 원래 있던 변경 추적은 그대로
    const fresh = doc.changes().map((c) => c.id).filter((x) => !before.has(x));
    if (fresh.length) { try { doc.resolveChanges(fresh, 'accept', { tolerant: true }); } catch { /* 수락하지 못하면 변경 추적이 보이는 채로 잰다 */ } }
    await new Promise((r) => setImmediate(r));   // [hwpx-cowork] 2026-12-21 C0 큰 덩어리(변경 수락·서식 점검·직렬화) 사이에도 다른 요청에 차례를 준다(사본만 고치므로 결과는 같다)
    // [hwpx-cowork] 2026-12-10 서식 점검: 모두 반영한 사본에서(읽기만 — 사본을 바꾸지 않는다)
    if (checkCtx) { try { out.check = formatCheck(doc, checkCtx); } catch (e) { console.error('[서식 점검]', e?.stack || e); } await new Promise((r) => setImmediate(r)); }
    // [hwpx-cowork] 2026-12-14 빈 문서 맨 앞에서 시작한 요청의 작업 기록 메모 문단은 끝낼 때(done) 생긴다(server/service.js _emptyDocMemo — 그 자리 s0/p0 을 줄 간격 0% 로).
    // 아직 메모가 없는 동안의 쪽 수 어림은 그 빈 첫 문단을 보통 줄 높이로 재어, 첫 쪽이 몇 줄 넘쳐 쪽 하나가 더 있다고 알렸다(12-14 — 실제 결과 4쪽, 어림 5쪽·tail 2쪽).
    // 쪽 수를 재는 사본에서만 그 문단을 메모 문단 꼴(0%)로 둔다 — 서식 점검은 위에서 이미 셌다(바꾸지 않는다)
    // 이 요청이 첫 문단 안에 쓰면 메모는 맨 앞 새 문단에 생긴다(_emptyDocMemo ②) — 그 0% 문단은 높이가 없어 어림을 바꾸지 않는다
    if (r?.target?.emptyDoc && !r.memoId && !r.memoDeleted && !(r.chat && !r.chat.memo) && sim._settings(meta).aiMemo !== 'none' && firstParagraphHoldsNoContent(doc)
      && !sim._writesFirstParagraph(meta, r)) {
      try { doc.formatParagraphs(['s0/p0'], { paragraph: { lineSpacing: { type: 'PERCENT', value: 0 } } }); out.memoLine = true; } catch { /* 옛 머리 등 — 보통 줄 높이로 잰다 */ }
    }
    if (trail) out.origins = { ...takeOrigins(todo, made, trail), doc };   // doc = 바로 아래 after 바이트를 내는 그 사본(읽기만 — 다시 열지 않게)
    out.after = docBytesSync(doc);
    return out;
  },
};
