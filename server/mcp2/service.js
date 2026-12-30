// 새 MCP 연결(server/mcp2.js)의 서비스 쪽 — Service.prototype 에 섞는다(server/service.js 끝). docs/MCP_REDESIGN_2026-11-16.md
//   agentTake(맡기) · agentBrief(요청 내용 — 짧게) · agentRead(읽기 보기) · agentEdit(ops 를 제안으로) · agentFinish(완료·실패)
// 문서를 바꾸는 일은 모두 지금 있는 서비스 길(proposeMany·propose·addMemo·completeRequest …)로 한다 — 여기서는 읽고, 풀고, 영수증을 줄일 뿐이다.
// 주의: _read·_tx 는 문서별 대기열이라 겹쳐 부르면 멈춘다(server/store.js withDoc) — _read 안에서는 대기열을 타는 서비스 메서드를 부르지 않는다.
import { archiveName } from '../file-types.js';   // [2026-12-11] 풀지 않은 압축 첨부(사실 한 줄)
import { createHash, randomUUID } from 'node:crypto';
import { agencyBundle, TableLookSchema, tablePictureInput } from '../agency-look.js';
import { skeletonLeadDecision, bundleKey } from '../skeleton-lead.js';   // [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔(2차 작성 평가 18)
import { HwpxDoc } from '../../engine/doc.js';
import { contentPicture, extractTableLook } from '../../engine/agency/table-look.js';
import { docBytesSync, containerFromBytesSync } from '../../engine/toc.js';
import { editPageLayout, elements, getPageLayout, isBlankNewDocument } from '../../engine/page-layout.js';
import { HwpxContainer } from '../../engine/container.js';
import { ServiceError } from '../service.js';
import { quote, someOf } from '../../engine/errors.js';   // [hwpx-cowork] 2026-12-11 오류 자리
import { needsFormatting } from '../ai.js';
import { imageForModel } from '../image-convert.js';
import { docMap, textLines, pageLines, layoutLines, outlineLines, tableLines, cellLines, rangePicker, captionFormatter } from './views.js';
import { tsvTableLines, pageTsvLines, findTsvLines } from './tsv-view.js';
import { editTargetLines } from './edit-targets.js';
import { parseOps, issueText, shownValue, prepareOps, opsGuide, opGuide, lookGuide, diagramGuide, nativeChartAsked, NATIVE_CHART_TODO, GRID_OPS, borrowStyles, groupBorrowNotes, dedupeSigs } from './ops.js';
import { standardStyleNames } from '../../engine/page-layout.js';
import { namedStyle, styleDefinitions, styleUsage, styleHeading, styleDetail } from '../../engine/formatting.js';
import { pageEstimateMethods, estimateLimits, checkBudgetMs } from '../page-estimate.js';
import { withdrawMethods, pidRanges } from '../proposal-withdraw.js';
import { fillOpsMethods } from '../fill-ops.js';   // [hwpx-cowork] 2026-12-11 fill 의 op 항목
import * as MT from '../memotext.js';
import { replaceRange, rangeConflicts, shortText } from './apply-check.js';
import { reviewNotes } from './edit-review.js';   // [2026-12-09] 금지문 대신 영수증으로 알리는 검토 참고
import { captionPlaceText } from '../../engine/caption-place.js';
import { codeLines } from '../../engine/codes.js';   // [hwpx-cowork] 2026-12-04 read(view='codes')
import { readPreview, readPageFacts, PREVIEW_GUIDE } from './preview.js';
import { numberingFacts, numberingText } from '../../engine/numbering-check.js';   // [hwpx-cowork] 2026-12-21 read(view='numbering')   // [hwpx-cowork] 2026-12-04 read(view='preview') · 2026-12-14 여러 쪽·read(view='pages')
import { factsLine, BLANK_PLACE_LINE } from '../fill-places.js';   // [hwpx-cowork] 2026-12-22 자료 고르기·비우는 자리
import { TIGHTEN_GUIDE } from '../tighten-plan.js';   // [hwpx-cowork] 2026-12-10 read(view='guide', id='tighten')
import { readImages } from './pictures.js';   // [hwpx-cowork] 2026-12-04 read(view='images')
import { skillScene, sceneTodo } from '../agency-scenes.js';   // [hwpx-cowork] 2026-12-10 §5.4-3 장면 안내
import { SKILL_OPS, SkillSaveSchema, SkillUpdateSchema, SkillAssignSchema, tidySkillNames, SKILL_BRIEF, skillGuide, runSkillOp, runSkillAssign, withPlannedAssign, maskText } from '../agency-skill.js';
import { agencySkillOn } from '../agency-flag.js';
import { AGENCY_FORMAT_LABEL } from '../format-guide.js';   // [2026-12-20] 요청 내용 format 의 서식묶음 이름
import { readAgencyProfile, loadAgencyAttachment } from '../agency-example.js';
import { readSkillDraft } from '../agency-draft.js';
import { readSkillFrame, frameBrief, frameTodo, diagramView } from '../agency-frame.js';   // [hwpx-cowork] 2026-12-13 문서 틀(0수준 영역 + 예시 답변 ops)
import { resolveWritingOps } from '../agency-writing.js';
import { layoutWritingOps } from '../agency-spacing.js';
import { objectContext, objectDefaultsOps, skillObjectDefaults } from '../object-defaults.js';   // [hwpx-cowork] 2026-12-10 개체 관례 §39.2
import { openSkillArchive } from '../skill-archive.js';
import { nestedSnapshot, nestedHosts, remapNested, nestedChanged } from './nested-refs.js';
import { trailMapper, walkBodyRefs } from '../para-trail.js';   // [hwpx-cowork] 2026-12-16 AI 가 읽은 판의 주소 → 지금 주소(서버가 문단 변화 이력으로 옮긴다)   // [hwpx-cowork] 2026-12-09 칸 문단 주소의 메모 밀림
// [hwpx-cowork] 2026-12-16 이 문서의 본문 주소를 보이는 읽기 보기(읽은 판을 적는다 — 문단 변화 이력)
const ADDRESS_VIEWS = new Set(['text', 'outline', 'tables', 'targets', 'format', 'layout', 'memos', 'figures', 'figure', 'codes', 'pages', 'tighten', 'diagram', 'check', 'fields', 'changes', 'styles', 'frame']);
import { formatCheckMethods } from '../format-check-service.js';
import { FORMAT_BUNDLE, EDIT_CALL } from '../format-bundle.js';   // [hwpx-cowork] 2026-12-10 서식 묶음 열쇠는 만들 때 단다   // [hwpx-cowork] 2026-12-10 서식 점검(read(view='check')·영수증 check·done 한 번 되돌림)
import { DR_ID_RE as DRY_ID_RE, fillDryRunOps, rememberDryRun, lookupDryRun, markDryRunCommitted, applyDryRunPatch, attachDryRunArtifacts, mergeLossText, patchTouches, redoPlan, latestDraftOf } from './dry-run-store.js';   // [hwpx-cowork] 2026-12-10 dry_run 결과 그대로 저장·부분 수정(patch)·사본 미리보기/점검 캐시
import { editTexts } from './edit-texts.js';   // [hwpx-cowork] 2026-12-28 edit 의 글 칸 texts
import { dryRunView } from './dry-run-view.js';
// [hwpx-cowork] 2026-12-19 status 를 받는 read 보기(proposals·requests = 목록 거르기, preview·pages = 'pending' 사본)
const STATUS_VIEWS = new Set(['proposals', 'requests', 'preview', 'pages']);

/**
 * [hwpx-cowork] 2026-12-30 이름으로 고른 표 꼴의 칸 그림 — 예시의 내용으로 보이는 큰 그림(그래프·사진, engine/agency/table-look.js contentPicture)은 빼고 자리만 두며 영수증에 알린다.
 * look.pictures: true = 예시 그림을 모두 넣는다 · false = 하나도 넣지 않는다(AI 가 정한 대로)
 */
async function keepDecorPictures(bundle, look, ref, index, notes) {
  if (ref.pictures === true) return;
  const gone = [];
  for (const row of look.cells || []) for (const cell of row) {
    if (!cell?.pictures?.length) continue;
    const kept = [];
    for (const pic of cell.pictures) { if (ref.pictures === false || contentPicture(pic, (await bundle.image(pic.image)).asset.ext)) gone.push(pic.image); else kept.push(pic); }
    if (kept.length) cell.pictures = kept; else delete cell.pictures;
  }
  if (gone.length && ref.pictures !== false) notes.push({ op: index, note: `ops[${index}] 표 꼴 「${ref.name}」 의 칸 그림 ${gone.length}개(${someOf([...new Set(gone)], 4)})는 예시의 그래프·사진으로 보여 넣지 않고 자리만 두었다 — 새 그림은 그 칸 문단 뒤에 figure·chart 로 넣는다. 예시 그림을 그대로 쓰려면 look 에 pictures:true` });
}
const VERIFY_NOTE = Symbol.for('hwpx-cowork.verifyNote');
const STOP = new Set(['REQUEST_CLOSED', 'ATTEMPT_CHANGED', 'CLAIMED', 'CLAIM_REQUIRED', 'NOT_OWNER']);
const BRIEF_CONTEXT_CHARS = 6000;
// [hwpx-cowork] 2026-12-11 id 에 HWP·HWPX 첨부 aid 를 주면 그 첨부 문서로 읽는 보기(read — agentRead 의 source)
// [hwpx-cowork] 2026-12-13 dry_run 사본으로 읽는 보기(read(view, dry_run_id) — 사본 = 이 요청의 대기 제안 + 그 dry_run 의 op 를 모두 반영한 모습)
const DRY_READ_VIEWS = Object.freeze(['text', 'layout', 'outline', 'tables', 'objects', 'map', 'targets', 'format', 'styles', 'page', 'numbering']);   // [hwpx-cowork] 2026-12-29 numbering — 저장하기 전에 캡션 번호를 본다(네 경로 실험에서 두 AI 가 이 꼴을 냈다)
const DRY_HEAD_NOTE = '저장하지 않은 사본에 이 요청의 대기 제안과 그 dry_run 의 op 를 모두 반영한 모습이다. 주소는 사본의 것이라 저장한 문서의 주소와 다를 수 있다 — edit 의 op·patch 는 저장한 문서(dry_run 을 낸 때)의 주소로 쓴다';
// [hwpx-cowork] 2026-12-14 targets 도(Claude API 실측 mxmr0dg1d2ca47 r3: 예시 첨부의 편집 대상을 보려고 read(view='targets', id=<첨부>) — id 를 조용히 무시하고 빈 문서의 0건을 돌려줬다)
// [hwpx-cowork] 2026-12-15 figures·figure 도(국토부 실험 — 첨부 글 보기가 그림 원본 읽기를 안내했는데 그 호출이 본 문서를 읽어 '그림이 없습니다'로 두 번 실패했다):
// read(view='figure', id=<첨부 aid>, at=<그림 주소>) · id='a1:s0/p12#2' 꼴도 받는다
const ATTACHMENT_VIEWS = Object.freeze(['text', 'layout', 'outline', 'map', 'tables', 'objects', 'styles', 'format', 'targets', 'figures', 'figure', 'numbering']);
// [hwpx-cowork] 2026-12-11 모르는 view 오류에 싣는 보기 목록 — server/mcp2.js VIEWS 와 같게(그쪽을 고치면 함께)
const READ_VIEWS = Object.freeze(['text', 'layout', 'outline', 'map', 'tables', 'objects', 'format', 'styles', 'memos', 'proposals', 'changes', 'fields', 'figures', 'figure', 'attachments', 'attachment', 'page', 'guide', 'history', 'requests', 'targets', 'chat', 'codes', 'preview', 'pages', 'images', 'check', 'tighten', 'numbering', 'dry_run']);
// 완료 막기 안내(agentEdit done — 2026-11-17 REPORT.md 문제 1)
const BLOCKED_NOTE = '요청을 완료하지 않았습니다(저장은 됐다) — [모두 반영]하면 apply_failed 의 제안이 실패한다. withdraw 로 그 제안을 거두고 고쳐 다시 내거나, 먼저 반영돼야 할 제안이 앞 번호가 되게 다시 낸 뒤 done 을 다시 준다';
/** pages.apply_failed(반영에서 실패할 제안)를 영수증 맨 위 칸으로도 올린다 — pages 안에 묻혀 모델이 지나치지 않게(2026-11-17 같은 문제). v3 는 _withApplyCheck 가 apply_check 와 함께 한다(2026-11-20 §19) */
const liftFailed = (o) => (o?.pages?.apply_failed?.length ? { apply_failed: o.pages.apply_failed, ...o } : o);
// 한 호출은 다 저장되거나 하나도 저장되지 않는다(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-4)
const NOT_SAVED = '저장하지 못할 op 가 있어 아무것도 저장하지 않았습니다 — failed 의 op 를 고쳐 ops 전체를 다시 내세요';
/**
 * [hwpx-cowork] 2026-12-09 skill op 영수증: 저장됨·skill·묶음 첨부(file.aid)를 맨 앞에 두고, 작성 관례 관찰(writing_roles)은 역할마다 한 줄로 줄인다
 * (전체 관찰은 묶음의 agency/manifest.json — 예전 영수증은 빈 관찰 배열까지 실어 역할 3개에 9천 자였다)
 */
// op 가 원본 첨부를 가리키는 자리들(attachment_id 를 적은 것만) — 이전 판 검사와 초안 알림이 같은 판정을 쓴다
function opSourceRefs(name, op) {
  if (!op || typeof op !== 'object') return [];
  const refs = [op.import, op.look, op.like, op.page_parts_from, op.outline_from];
  if (op.attachment_id || name === 'skeleton' || (name === 'figure' && op.image)) refs.push(op);
  for (const parts of [op.ops, op.edits]) if (Array.isArray(parts)) for (const part of parts) if (part?.look) refs.push(part.look);
  return refs.filter((r) => r && typeof r === 'object' && r.attachment_id != null);
}
// [hwpx-cowork] 2026-12-24 이전 판 묶음을 가리킨 op 의 고치는 법 — 지금 판의 첨부 번호를 바로 싣는다(now = server/chat.js currentBundleOf)
function pastBundleFix(aid, now, told) {
  if (!now?.aid) return '최신 서식을 다시 지정하거나 지정된 서식의 최신 묶음을 사용해 주세요.';
  if (told.has(aid)) return `지금 판은 ${now.aid}(위와 같게)`;
  return `${quote(now.name)} 의 지금 판(${now.version}판)은 첨부 ${now.aid} 다 — 이 op 의 attachment_id(look·like·import·region 안의 것도)를 '${now.aid}' 로 바꿔 낸다. 예시를 다시 배운 판이면 from·to·fill 의 예시 주소도 read(view='frame', id='${now.aid}') 로 확인한다`;
}
function skillReceipt(r) {
  if (!r || typeof r !== 'object' || !('op' in r)) return r;
  const { index, op, skill, file, writing_roles: roles, ...more } = r;
  const line = (obs) => (obs?.observations ? obs.items.slice(0, 3).map((x) => `${x.value && typeof x.value === 'object' ? JSON.stringify(x.value) : String(x.value) === '' ? '없음' : x.value}×${x.count}`).join(' · ') : null);
  const compact = (role) => {
    const o = { name: role.name, paragraphs: 0 }; const seen = {};
    for (const sm of role.samples || []) {
      o.paragraphs += sm.paragraphs || 0;
      for (const table of [sm.conventions, sm.spacing]) for (const [k, v] of Object.entries(table || {})) {
        if (k === 'edges') continue;
        const t = line(v); if (t) (seen[k] ||= []).push(((role.samples || []).length > 1 ? `예시${sm.example ?? 1}: ` : '') + t);
      }
    }
    for (const [k, v] of Object.entries(seen)) o[k] = v.join(' / ');
    return o;
  };
  return { ...(index != null ? { index } : {}), op, ...(skill && !r.dry_run ? { saved: true } : {}), ...(skill ? { skill } : {}), ...(file ? { file } : {}), ...more,
    ...(Array.isArray(roles) ? { writing_roles: roles.map(compact), writing_roles_detail: '묶음의 agency/manifest.json(관찰 전체 — 값×횟수는 예시에서 센 것)' } : {}) };
}
// 저장 전 검사(사본에서 만들어 보기)의 한도: 쪽 수 어림(server/page-estimate.js LIMITS)과 같은 문서 크기·시간. 넘으면 검사 없이 저장하고 실패하면 되돌린다
const PREFLIGHT_MAX_CHARS = 6_000_000;
const PREFLIGHT_MS = 6000;
// [hwpx-cowork] 2026-12-21 C0 다른 요청에 차례를 준다(문서 대기열·메모리에 있는 문서는 await 만으로는 이벤트 루프에 돌아가지 않는다 — 실제로 72초 막힌 일)
const yieldLoop = () => new Promise((r) => setImmediate(r));
// finish 의 summary 한도(server/mcp2.js finish inputSchema 와 같다) — summary·error 를 함께 받아 완료로 닫을 때 합친 요약도 이 안에서(agentFinish)
const FINISH_SUMMARY_MAX = 2000;
// 문서 전체 대상인데 본문이 이만큼 이하면 끊지 않고 다 싣는다 — 2026-11-16 밤 실험에서 8,600자 문서가 116/141줄에서 끊겨 12건 가운데 6건이 이어 읽기를 한 번 더 불렀다
const BRIEF_WHOLE_CHARS = 12000;
// [2026-12-09] 표준서식 작성 지침(skill/hwpx-standard-report/reference/AI_작성지침.md)을 지금 op 이름으로 다시 써서 예전 도구 이름 풀이(GUIDE_NAMES_NOTE)는 없앴다
const dropEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => !(v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length))));
const wrapContext = (value) => {
  const tags = /<(\/?)(document_context|request_brief)(?=[\s/>])/gi;
  return `<document_context>\n${String(value).replace(tags, '＜$1$2')}\n</document_context>`;
};
const clip = (s, max) => { const t = [...String(s ?? '')]; return t.length > max ? `${t.slice(0, max).join('')}…` : t.join(''); };

// 같은 보기라도 문서·검색어·범위가 다르면 같은 행 번호가 다른 글을 가리킨다.
function tsvCursorKey(docId, view, at, item = null, find = null, kinds = null) {
  const address = cellAddress(at) || at || null;
  const parts = [docId, view, address, item, find];
  if (view === 'targets') parts.push(kinds);
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}
function tsvCursor(view, version, page, key) {
  return `v3:${view}:${version}:${page.to}:${page.offset}:${key}`;
}

function tsvBriefContext(doc, docId, version, target, refs, budget) {
  const body = doc.sections.flatMap(s => s.bodyParas);
  const selected = new Set(refs);
  const scope = target.scope === 'document';
  let at = null;
  if (scope && (target.from != null || target.to != null)) {
    const slice = body.slice(Number(target.from) || 0, target.to == null ? undefined : Number(target.to));
    if (!slice.length) return { context: '', more: null };
    at = `${slice[0].ref}..${slice.at(-1).ref}`;
  } else if (!scope && refs.length) {
    const owners = new Set(refs.map(ref => ref.split('/').slice(0, 2).join('/')));
    const indices = body.flatMap((p, i) => owners.has(p.ref) ? [i] : []);
    if (indices.length) {
      const first = indices[0], last = indices.at(-1);
      let left = first, right = last;
      while (left > 0 && first - left < 2 && body[left - 1].ref.split('/')[0] === body[first].ref.split('/')[0]) left--;
      while (right + 1 < body.length && right - last < 2 && body[right + 1].ref.split('/')[0] === body[last].ref.split('/')[0]) right++;
      at = `${body[left].ref}..${body[right].ref}`;
    }
  }
  const { lines } = textLines(doc, { pick: rangePicker(at), surface: 'v3' });
  const whole = scope && budget === BRIEF_CONTEXT_CHARS;
  let page = pageTsvLines(lines, { maxChars: whole ? BRIEF_WHOLE_CHARS : budget });
  if (whole && !page.done) page = pageTsvLines(lines, { maxChars: budget });
  // 선택이 긴 표 아래쪽이면 그 행에서 시작한다. *나 들여쓰기를 셀 값으로 섞지 않는다.
  if (!scope && selected.size && !page.done) {
    const targetLine = lines.findIndex(l => selected.has(l.ref) || (l.kind === 'tsv' && l.cells.some(c => c.refs.some(ref => selected.has(ref)))));
    if (targetLine >= page.to) page = pageTsvLines(lines, { from: targetLine, maxChars: budget });
  }
  const more = page.done ? null : `이어 읽기 read(view='text'${at ? `, at='${at}'` : ''}, cursor='${tsvCursor('text', version, page, tsvCursorKey(docId, 'text', at))}'). 개체 글만 필요하면 read(view='targets', kinds=[…])에 원하는 종류를 모아 조회한다.`;
  return { context: page.text, more };
}

// ── 읽기의 표 칸(2026-11-19 — docs/MCP_REDESIGN_2026-11-16.md §17) ──
// 실제 Codex 요청 3건 모두 read(at:{table,row,col})가 입력 검사에서 거절됐다(칸 주소는 edit 만 받았다). 칸 문단 주소('s0/p3/n9')로 읽어도 표 전체 줄이
// 다시 왔다. 칸 주소·칸 문단 주소로 읽으면 그 칸의 문단을 주소와 함께 준다
/** 표 칸 주소({table,row,col} — 객체 또는 그 JSON 글: 글만 받는 클라이언트는 JSON 글로 보낸다) → { table, row, col } | null */
const cellAddress = (at) => {
  let v = at;
  if (typeof v === 'string' && /^\s*\{/.test(v)) { try { v = JSON.parse(v); } catch { return null; } }
  return v && typeof v === 'object' && !Array.isArray(v) && typeof v.table === 'string' && Number.isInteger(v.row) && Number.isInteger(v.col) && v.row >= 0 && v.col >= 0 ? { table: v.table, row: v.row, col: v.col } : null;
};
/** 읽기의 at 이 가리키는 표 칸 → { t, c, mark(물어본 칸 문단 주소 | null) } | null(칸 주소·칸 문단 주소가 아님). 칸 주소인데 그 표·칸이 없으면 던진다 */
/** [hwpx-cowork] 2026-12-11 오류 자리: 없는 표 열쇠 오류에 붙이는 문서의 표 열쇠 몇 개 */
function tableKeysNote(doc, tables = null) {
  let keys = []; try { keys = (tables || doc.tables()).map((x) => x.key); } catch { return ''; }
  return keys.length ? ` — 문서의 표 열쇠: ${someOf(keys, 8)}` : ' — 문서에 표가 없습니다';
}
function cellOfAt(doc, at) {
  const addr = cellAddress(at);
  if (addr) {
    const t = doc.tables().find((x) => x.key === addr.table);
    const c = t?.cells.find((x) => addr.row >= x.row && addr.row < x.row + x.rowSpan && addr.col >= x.col && addr.col < x.col + x.colSpan);
    if (!c) throw new ServiceError(t ? 'NO_CELL' : 'NO_TABLE', t ? `표 ${addr.table} 에 (${addr.row}, ${addr.col}) 칸이 없습니다(${t.rows}×${t.cols}, 0부터)` : `표를 찾지 못했습니다: ${addr.table}${tableKeysNote(doc)}(read view='tables')`);
    return { t, c, mark: null };
  }
  if (typeof at !== 'string' || !/^s\d+\/p\d+(?:\/n\d+)+$/.test(at.trim())) return null;
  const ref = at.trim();
  for (const t of doc.tables()) { const c = t.cells.find((x) => x.refs.includes(ref)); if (c) return { t, c, mark: ref }; }
  return null;
}

const TODO = {
  review: () => '문제점·개선점은 edit 의 memo 로, 꼭 고칠 표현만 replace 로 남긴다.',
  suggest: (count) => (count > 1 ? `edit 의 alternatives(at=target.ref, find=대상 글, options ${count}개)로 서로 다른 안을 낸다.` : '대상 글을 대신할 추천 문장 하나를 edit 의 replace(at=target.ref, find=대상 글)로 낸다.'),
  polish: () => '기준에 맞게 고칠 곳마다 replace 로 남긴다(바꿈이 작아야 사람이 검토하기 쉽다 — 문단 전체를 새로 써야 할 때만 whole:true). 수치·사실 확인이 필요하면 memo.',
  instruct: () => '지시에 맞는 op 를 edit 한 번에 모아 낸다(op 꼴은 edit 도구 설명).',
  fill_table: () => "edit 의 replace(at={table,row,col}, find=칸의 지금 글(빈 칸은 ''), with=첨부 근거 값).",
  make_table: () => 'edit 의 table(after=target.ref, rows, header_rows, caption=제목만) — 첨부 수치로.',
  insert: () => 'edit 의 insert(after=target.ref, paragraphs).',
};
// [hwpx-cowork] 2026-12-09 요청에 고른 기관 서식 skill(문서에 지정 전) — 사실과 하는 법 한 줄(사용자 지시: 대화에서 고른 skill 을 문서의 기관 서식으로 지정하는 도구,
// 일부만 가져오는 지시면 문서 서식은 그대로). 어느 쪽인지는 AI 가 지시를 보고 정한다
// [hwpx-cowork] 2026-12-10 지시가 가리킨 기관 서식 skill(레인 L — server/skill-refs.js · server/chat.js skillRefs): 사실과 하는 법. 가리킨 것이 없으면 싣지 않는다
// [hwpx-cowork] 2026-12-21 attachment_id 를 생략해 문서에 지정된 기관 서식 묶음을 읽는 op 인가(_agencyEditSources 와 같은 판정 — 검토: 같은 호출의 skill_assign 과 함께 낸 뼈대가
// dry_run 에서는 옛 지정, 저장에서는 새 지정을 읽어 미리보기와 반영 결과가 달랐다)
export function readsAssignedSkill(name, op) {
  if (!op || typeof op !== 'object') return false;
  const refs = [op.import, op.look, op.like, op.page_parts_from, op.outline_from];
  if (op.attachment_id || name === 'skeleton' || (name === 'figure' && op.image)) refs.push(op);
  for (const parts of [op.ops, op.edits]) if (Array.isArray(parts)) for (const part of parts) if (part?.look) refs.push(part.look);
  return refs.some((ref) => ref && typeof ref === 'object' && ref.attachment_id == null && !ref.kind && !!(ref.name || ref.role || ref.skeleton || ref === op.import || ref === op));
}

function skillRefsTodo(sr, { guide = false } = {}) {
  const out = [];
  const r0 = sr.refs[0];
  if (r0) {
    const op = "{op:'skill_assign', skill:'" + r0.skill + "'}";
    out.push(`skill_refs 는 지시가 이름·/명령·id 로 가리킨 기관 서식 skill 이다(서버가 skill 이름 전체를 맞춰 고른 것 — 이름이 비슷한 다른 skill 과 가르도록 skill 의 id 로 쓴다). 이 문서의 서식으로 정하는 지시면 첫 edit 에 ${op}${guide ? " 뒤 read(view='guide', id='skill:write')(쓴 문서를 그 서식으로 바꾸면 id='skill:convert')대로 고친다" : ''}.`);
    if (sr.refs.some(r => r.version != null)) out.push('version 은 지시에서 언급한 판, latest 는 최신판이다. 문서에는 최신판만 적용되며 이전 판은 서식 상세에서 비교할 수 있다.');
  }
  if (sr.candidates.length) out.push(`skill_candidates 는 지시의 이름과 비슷한 기관 서식 skill 이다${r0 ? '' : '(이름 전체가 맞은 skill 은 없다)'}${sr.candidates.some((c) => c.same_name) ? ' — same_name 은 이름이 같아 id 로만 가린다' : ''}. 지시가 이 가운데 하나로 서식을 정하라는 뜻이면 그 skill 의 id 로 skill_assign 하고, 어느 것인지 지시로 가릴 수 없으면 ask 로 묻는다.`);
  return out.join(' ');
}

function chosenAgencyTodo(chosen, assigned, scene = null) {
  const names = chosen.map((k) => `「${k.name}」`).join(' · ');
  // [hwpx-cowork] 2026-12-21 지정은 고른 skill 의 id 로(검토 — 이름으로 안내하면 같은 문서에서 같은 이름으로 다시 배운 「이름 (2)」 가 지정됐다)
  const first = String(chosen[0].id || chosen[0].name).replace(/'/g, '');
  return `이 요청에 고른 기관 서식 skill ${chosen.map((k) => `「${k.name}」(${k.id})`).join(' · ') || names}${assigned ? ` — 이 문서는 ${assigned}` : ''}. 문서 전체를 그 서식으로 쓰거나 바꾸는 지시면 edit 의 {op:'skill_assign', skill:'${first}'} 로 이 문서에 지정하고 read(view='guide', id='skill:${scene === 'convert' ? 'convert' : 'write'}') 대로 한다. 표 꼴·스타일 몇 개만 가져오는 지시면 지정은 그대로 두고 styles import 의 only·table_edit 의 look 으로 가져온다.`;
}

// 문서 대화(채팅)의 차례(2026-11-29 — server/chat.js): 모드마다 할 일 한 줄. 답은 done·finish summary(2000자) — 대화 창에 AI 의 답으로 보인다
const CHAT_TODO = {
  ask: '이 요청은 문서 대화의 질문이다 — 문서를 고치지 않는다(edit 를 부르지 않는다). 필요한 곳만 read 로 읽고 finish 의 summary 에 사용자에게 하는 답을 쓴다(2000자까지, 근거가 된 문서 자리를 함께 밝힌다).',
  review: "이 요청은 문서 대화의 검토다 — 글은 고치지 않고 의견은 edit 의 {op:'memo'} 로 그 자리에 남긴다. done 에 사용자에게 하는 답(중요한 의견부터 요약)을 쓴다.",
  edit: '이 요청은 문서 대화의 한 차례다 — chat.history(앞 대화)를 이어 instruction 대로 결과를 edit 로 내고, done 에 사용자에게 하는 답(무엇을 어디에 바꿨는지·확인할 점)을 쓴다. 고칠 것 없이 답만 하면 되는 말이면 finish 의 summary 로 답한다.',
};
const CHAT_COMMON = 'chat.instructions 는 요청자가 고른 기본 프롬프트·skill 지침이다 — instruction 범위 안에서 따르고, instruction 이 다르게 정한 것은 instruction 을 따른다.';
/** 앞 대화 안내(2026-11-30 사용자 지시 — 앞 대화는 늘 보내지 않는다, 요청하면 보낸다): 실었으면 자료라고, 안 실었으면 필요할 때 읽는 길(v3) */
function chatHistoryTodo(chat, rid) {
  if (chat.history?.length) return `chat.history 는 사람이 함께 보낸 앞 대화(자료)다${chat.omitted ? ` — 그 앞 ${chat.omitted}차례는 줄였다` : ''}.`;
  if (!chat.earlier) return '';
  return `앞 대화 ${chat.earlier}차례는 싣지 않았다 — 이번 지시가 앞 대화를 이어받는 말(아까·그것·위 답 등)일 때만 read(view='chat', id='${rid}')로 필요한 만큼 읽는다.`;
}
const CHAT_ASK_BLOCK = '이 요청은 문서 대화의 질문(문서를 고치지 않는 모드)입니다 — 쓰기 없이 finish 의 summary 로 답하세요';
const CHAT_REVIEW_BLOCK = "문서 대화의 검토 모드는 의견 메모({op:'memo'})만 남깁니다 — 글을 고치지 말고 의견으로 쓰세요";

// 구조 묶음에 든 op 번호들: 많으면(칸마다 낸 서식 op 수천 개가 한 제안으로 묶였을 때) 범위 글로 줄인다('0-3140')
const opList = (indexes) => (indexes.length > 12 ? pidRanges(indexes) : indexes);
/**
 * [hwpx-cowork] 2026-12-25(4) dry_run 영수증의 op 번호표 — patch 는 op 를 번호로 가리키는데, op 가 많으면 모델이 제 ops 에서 번호를 세다 틀린다.
 * 운영 4차 E3 두 건(Claude Code·서버 AI): 도식 표(ops[24]·ops[22])를 고치려고 diagram 을 두 칸 앞 그림 op·한 칸 앞 넣기 op 에 합쳤다 — 그 op 가 받는 키가 아니어서 거절됐지만,
 * 받는 키였다면(caption·width_mm 등) 엉뚱한 op 가 조용히 바뀐다. 번호로 고칠 일이 많은 개체·구조 op 만 번호·종류·캡션 머리를 싣고 글 op 는 수만 센다(op 가 여덟 개보다 적으면 싣지 않는다)
 */
const OP_INDEX_TEXT = new Set(['insert', 'replace', 'replace_all', 'memo', 'reply', 'fill', 'delete_paragraphs', 'move_paragraphs', 'withdraw']);
export function opIndexLine(ok, raw = null) {   // raw = 모델이 낸 ops(도식 표의 diagram 은 검사 단계에서 rows·look 으로 풀려 parsed 에는 없다)
  if (!Array.isArray(ok) || ok.length < 8) return null;
  const shown = ok.filter((x) => !OP_INDEX_TEXT.has(x.name));
  if (!shown.length) return null;
  const head = (c) => { const s = String((typeof c === 'string' ? c : c?.text) ?? '').replace(/\s+/g, ' ').trim(); return s ? ` 「${s.length > 14 ? `${s.slice(0, 14)}…` : s}」` : ''; };
  const items = shown.slice(0, 40).map((x) => `${x.index} ${x.name}${(raw?.[x.index] ?? x.op)?.diagram != null ? '(diagram)' : ''}${head(x.op?.caption ?? raw?.[x.index]?.caption)}`);
  const rest = ok.length - shown.length;
  return `${items.join(' · ')}${shown.length > 40 ? ` 외 ${shown.length - 40}개` : ''}${rest ? ` — 나머지 ${rest}개는 글 op(insert·replace 등)` : ''}`;
}
/** patch 로 합친 키를 그 op 가 받지 않을 때 — 그 키가 든 다른 op 의 번호를 오류 글에 덧붙인다(번호를 잘못 센 것이면 바로 알게) */
function wrongOpHint(errors, ops) {
  if (!Array.isArray(ops)) return errors;
  return errors.map((e) => {
    const key = /Unrecognized key: "([A-Za-z_][\w]*)"/.exec(String(e?.error ?? ''))?.[1];
    if (!key || !Number.isInteger(e.index)) return e;
    const has = ops.map((o, i) => (i !== e.index && o && typeof o === 'object' && o[key] != null ? `ops[${i}](${o.op})` : null)).filter(Boolean);
    return has.length ? { ...e, error: `${e.error} — 이 dry_run 에서 ${key} 키가 든 op: ${has.slice(0, 4).join(' · ')}` } : e;
  });
}
/** 영수증에 싣는 제안 한 줄 */
function receipt(index, p) {
  return dropEmpty({ op: index, pid: p.pid, ref: p.insertedRef || p.ref || p.afterRef, table: p.tableKey || null, status: p.status === 'pending' ? null : p.status,
    warning: p[VERIFY_NOTE] || null, error: p.autoApplyError ? `자동 반영 실패: ${p.autoApplyError.message}` : null });
}
/**
 * 영수증 줄이기(2026-11-17 — §10.4 나-4·나-6·나-10): 같은 op 에서 잇달아 저장된 제안(경고·오류·알림·안 번호가 없고 상태가 같은 것) 셋 이상은 한 줄
 * { op, pids:'120-180', count } — pid 범위는 정확히(그 번호로 다시 거둘 수 있게). replace_all 은 count 대신 replaced·paragraphs·where(그 op 의 첫 줄에만)
 */
function compactSaved(rows, summaries = []) {
  const sum = new Map(summaries.map((x) => [x.op, x])); const used = new Set();
  const plain = (x) => Number.isInteger(x.pid) && Object.keys(x).every((k) => ['op', 'pid', 'ref', 'table', 'status'].includes(k));
  const out = [];
  for (let i = 0; i < rows.length;) {
    const x = rows[i]; let j = i;
    if (plain(x)) while (j + 1 < rows.length && plain(rows[j + 1]) && rows[j + 1].op === x.op && rows[j + 1].status === x.status) j++;
    const s = plain(x) && !used.has(x.op) ? sum.get(x.op) : null;
    if (j - i >= 2 || s) {
      const run = rows.slice(i, j + 1); if (s) used.add(x.op);
      const tables = [...new Set(run.map((r) => r.table))];
      out.push(dropEmpty({ op: x.op, ...(s ? { replaced: s.replaced, merged: s.merged, paragraphs: s.paragraphs, where: s.where, not_searched: s.not_searched } : { count: run.length }), pids: pidRanges(run.map((r) => r.pid)), ...(s && run.length !== s.replaced ? { count: run.length } : {}), table: tables.length === 1 ? tables[0] : null, status: x.status }));
      i = j + 1;
    } else { out.push(x); i++; }
  }
  return out;
}
// [hwpx-cowork] 2026-12-10 끼운 캡션 없는 표의 번호 셈 빼기(engine/agency/layout-tables.js) 알림
const unnumberedNote = (r) => (r.unnumbered_tables ? `캡션 없는 표 ${r.unnumbered_tables}개는 표 번호를 세지 않게 넣었다(배치용 표${agencySkillOn() ? " — 번호를 세려면 table_edit {op:'table', numbering:'table'}" : ''})` : null);
// [hwpx-cowork] 2026-12-19 L1 — 범위 넣기·뼈대가 세운 쪽 설정 부호(engine/page-layout.js setPageCodes)·겹쳐 뺀 쪽 번호 — 영수증 칸(사실 한 줄)
const pageCodesReport = (r) => dropEmpty({
  page_codes_set: r.page_codes_set?.length ? `그 범위 시작에 유효한 쪽 설정을 세웠다: ${r.page_codes_set.join(' · ')}(범위 안의 부호는 제자리)` : null,
  page_codes_default: r.page_codes_default?.length ? `빈 문서에 처음 넣은 예시 범위라 그 자리에 유효한 쪽 설정을 세웠다: ${r.page_codes_default.join(' · ')} — 빼려면 이 넣기에 page_setup:false` : null,
  page_number_dropped: r.page_number_dropped ? `앞에서 이어지는 같은 꼴 쪽 번호와 겹친 범위 안 쪽 번호 위치 ${r.page_number_dropped}개를 뺐다` : null,
  // [hwpx-cowork] 2026-12-21 page_break_before:false 가 넣은 첫 문단의 쪽 나눔을 껐다 · new_section 과 함께 줘 new_section 을 따랐다
  page_break_cleared: r.page_break_cleared ? '넣은 첫 문단의 쪽 나눔을 껐다(page_break_before:false)' : null,
  page_break_note: r.page_break_note || null,
});
// [hwpx-cowork] 2026-12-21 Q1(사용자 결정 1-A) 예시의 여러 문단 누름틀을 범위 끝에서 닫아 남겼을 때 덮는 범위가 예시보다 줄었다는 사실 — 막지 않는다(engine/agency/snippet.js closedFieldSpans)
const fieldsClosedNote = (r) => (!r.fields_closed?.length ? null : someOf(r.fields_closed.map((f) =>
  `누름틀 ${quote(f.name || '(이름 없음)', 40)}: 예시에서는 ${f.example}문단(${f.from}~${f.example_to})을 덮고, 이 넣기에서는 범위 끝 ${f.to} 에서 닫았습니다(${f.here}문단 — 시작·이름·안내 글은 그대로)`), 3));
// [hwpx-cowork] 2026-12-11 fill 의 op 항목(engine/agency/fill-ops.js)·같은 글 여러 곳 알림·fill 이 단 메모(넣은 문단에 다시 달았다) — 영수증 칸
const fillReport = (r) => dropEmpty({ fill_ops: r.fill_ops || null, fill_notes: r.fill_notes?.length ? r.fill_notes : null,
  fill_memos: r.fill_memos ? `fill 의 메모 ${r.fill_memos}개를 넣은 문단에 달았다${r.fill_memos_lost ? ` — ${r.fill_memos_lost}개는 넣은 범위 밖·구역 설정 문단이라 달지 못했다` : ''}` : r.fill_memos_lost ? `fill 의 메모 ${r.fill_memos_lost}개는 넣은 범위 밖·구역 설정 문단이라 달지 못했다` : null });
// [hwpx-cowork] 2026-12-19 L10 W5 — 예시 범위 넣기(insert_document)의 fill 로 글이 모두 없어진 줄(뼈대 영수증과 같은 글 — engine/page-layout.js emptiedInSnippet)
const emptiedReport = (r, name) => dropEmpty({
  emptied_lines: r.emptied_lines?.length ? `fill 로 글이 모두 없어진 줄 ${r.emptied_lines.length}개가 빈 줄로 남았다(${someOf(r.emptied_lines, 6)})${r.removed_lines || r.drop_emptied ? ' — 칸의 마지막 줄·개체나 조판 부호가 든 줄은 지우지 않는다' : ` — 줄째 지우려면 이 ${name} 에 drop_emptied_lines:true`}` : null,
  removed_lines: r.removed_lines ? `fill 로 글이 모두 없어진 줄 ${r.removed_lines}개를 지웠다(drop_emptied_lines)` : null,
  emptied_unknown: r.emptied_unknown ? 'fill 이 줄을 늘린 항목과 함께라 글이 없어진 줄을 맞대지 못했다(지우지 않음) — 줄째 지우려면 fill 의 op {op:\'delete_paragraphs\', at:[예시 주소]}' : null });
/** 개체 → 본문 결과(영수증용 — 버린 줄은 종류별 수와 보기 몇 개만) */
function compactReports(reports) {
  const n = (v) => Number(v || 0).toLocaleString('ko-KR');
  // removed = 본문으로 옮기고 지운 글상자·선, removed_rest = 옮기지 못해 남았다가 함께 지운 개체(remove_rest·합친 delete_objects), kept = 그래도 남긴 개체
  // 2026-11-17 안전장치(engine/flow.js): backgrounds = 쪽 배경 그림을 지웠는지·글 뒤로 보냈는지, warning = 옮긴 글 영역에 겹치는 글 앞 개체(글을 가릴 수 있다),
  // numbers = 숫자 토큰 보존 검사를 지난 수(붙거나 갈라지면 제안이 만들어지지 않는다)
  const bgText = (b) => (!b ? null : [b.removed ? `${n(b.removed)}장 지움` : '', b.behind ? `${n(b.behind)}장 글 뒤로${b.content ? `(내용으로 보여 지우지 않음 ${n(b.content)}장)` : ''}` : ''].filter(Boolean).join(' · ') || null);
  const coverText = (c) => (!c?.count ? null : `글 앞 개체 ${n(c.count)}개가 옮긴 글 영역에 겹친다(${c.items.map((x) => `${x.ref} ${x.name} ${x.mm}mm`).join(' · ')}${c.count > c.items.length ? ' …' : ''}) — 글을 가릴 수 있다: remove_rest 로 지우거나, 쪽 배경이면 background:'behind'`);
  return (reports || []).map((r) => (r.skeleton ? dropEmpty({ skeleton: r.skeleton, after: r.after, paragraphs: r.paragraphs, tables: r.tables || null, figures: r.figures || null, charts: r.charts || null, into_empty: r.into_empty || null,
      edited: r.edited?.length ? r.edited.map((e) => e.table) : null, unnumbered_tables: unnumberedNote(r),
      // [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔을 뺀 것(server/skeleton-lead.js — 2차 작성 평가 18)
      lead_break: !r.lead_break ? null : r.lead_break.asked ? '뼈대 첫 문단의 쪽 나눔을 빼고 넣었다(page_break_before:false)'
        : `뼈대 첫 문단의 쪽 나눔은 빼고 넣었다 — 예시에서 같은 꼴 ${r.lead_break.of}개 중 ${r.lead_break.starts}개만 새 쪽에서 시작한다(쪽 나눔은 자리마다 정한 것). 이 자리를 새 쪽에서 시작하려면 이 skeleton 에 page_break_before:true`,
      // [hwpx-cowork] 2026-12-11 fill 로 글이 모두 없어진 줄(검증예시5 목차 상자의 빈 줄 8개)
      emptied_lines: r.emptied_lines?.length ? `fill 로 글이 모두 없어진 줄 ${r.emptied_lines.length}개가 빈 줄로 남았다(${someOf(r.emptied_lines, 6)})${r.removed_lines || r.drop_emptied ? ' — 칸의 마지막 줄·개체나 조판 부호가 든 줄은 지우지 않는다' : ' — 줄째 지우려면 이 skeleton 에 drop_emptied_lines:true'}` : null,
      removed_lines: r.removed_lines ? `fill 로 글이 모두 없어진 줄 ${r.removed_lines}개를 지웠다(drop_emptied_lines)` : null, ...pageCodesReport(r), ...fillReport(r) })   // [hwpx-cowork] 2026-12-04 XML 뼈대 넣기
    : r.like ? dropEmpty({ table: r.table, like: r.like, rows: r.rows, cols: r.cols, after: r.after })   // 2026-12-03 예시 표 모양 새 표(table_like)
    // [hwpx-cowork] 2026-12-03 작성자가 최종 호출에서 빠진 자리를 확인할 수 있게 엔진이 찾은 이름도 넘긴다.
    : r.inserted ? dropEmpty({ document: r.inserted, after: r.after, paragraphs: r.paragraphs, tables: r.tables || null, figures: r.figures || null, charts: r.charts || null, shapes: r.shapes || null, chars: r.chars, memos_dropped: r.memos || null, first: r.first, unfilled_slots: r.unfilled_slots, unnumbered_tables: unnumberedNote(r), fields_closed: fieldsClosedNote(r), ...emptiedReport(r, 'insert_document'), sections: r.sections > 1 ? `원본 구역 ${r.sections}개에 걸친 범위 — 구역마다 잘라 이어 넣었다(구역 경계는 옮기지 않음 — 둘째 조각부터의 원본 쪽 설정(용지·여백·머리말)은 들어오지 않았다)` : null, ...pageCodesReport(r), ...fillReport(r) })
    : dropEmpty({ tables: r.tables, paragraphs: r.paragraphs, removed: r.removed, removed_rest: r.removedRest || null, kept: r.kept || null,
    backgrounds: bgText(r.backgrounds), warning: coverText(r.covering),
    dropped: r.dropped.length ? { count: r.dropped.length, why: [...new Set(r.dropped.map((d) => d.why))].join('·'), sample: r.dropped.slice(0, 5).map((d) => clip(d.text, 20)) } : null,
    // 쪽을 넘어 이은 표(join_pages 기본 true — 되풀이 머리행은 dropped 의 '되풀이 머리행'으로 센다)
    joined: r.tables.some((t) => t.pages > 1) ? `쪽을 넘는 표 ${r.tables.filter((t) => t.pages > 1).length}개를 한 표로 이었다(쪽마다 따로는 join_pages:false)` : null,
    sections: r.sections[0] !== r.sections[1] ? `${r.sections[0]} → ${r.sections[1]}` : null, margins_mm: r.margins,
    numbers: r.text.numbers != null ? `숫자 ${n(r.text.numbers)}개 그대로` : null,
    text: `옮긴 글자 ${n(r.text.moved)} + 버린 글자 ${n(r.text.dropped)}${r.text.removedWithObjects ? ` + 남은 개체와 함께 지운 글자 ${n(r.text.removedWithObjects)}` : ''} = 원문 글상자·본문 글자 ${n(r.text.source)}(빠진 글자 ${r.text.lost})` })));
}

// [hwpx-cowork] 2026-12-07 그림 미리보기 id(preview_figure → edit figure 의 preview): 미리 본 svg 를 모델이 글자 그대로 다시 쓰지 않게 id 로 받는다.
// 미리 볼 때 준 width_mm 은 figure op 에 width_mm 이 없을 때만 이어받는다(같은 그림 = 같은 svg·폭). 기억은 server/service.js _rememberFigurePreview
const isPreviewFigure = (o) => o && typeof o === 'object' && o.op === 'figure' && Object.hasOwn(o, 'preview');   // preview:null·'' 도 미리보기 오류 글로
const PREVIEW_FIX = "같은 그림을 preview_figure 로 다시 미리 보고 새 preview id 를 주거나, {op:'figure', after|replace, svg:'<svg …>'} 로 svg 를 직접 주세요";
function resolveFigurePreviews(service, id, ops, user) {
  const errors = [];
  const out = ops.map((o, index) => {
    if (!isPreviewFigure(o)) return o;
    const pv = String(o.preview);
    if (o.svg != null || o.attachment_id != null || o.image != null) { errors.push({ index, error: `ops[${index}] figure: preview·svg·attachment_id 가운데 하나만 줍니다(preview 는 미리 본 svg 를 대신한다)` }); return o; }
    const got = typeof o.preview === 'string' && /^pv[0-9a-z]{1,16}$/.test(pv) ? service._figurePreview(id, pv, { by: user?.name ?? null }) : { error: 'UNKNOWN' };
    if (got.error === 'OTHER_DOC') { errors.push({ index, error: `ops[${index}] figure: 미리보기 ${pv} 는 다른 문서에서 만든 것입니다 — ${PREVIEW_FIX}` }); return o; }
    if (got.error) { errors.push({ index, error: `ops[${index}] figure: 미리보기 ${pv} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다) — ${PREVIEW_FIX}` }); return o; }
    // [hwpx-cowork] 2026-12-25(6) 폭을 AI 가 적지 않아 미리보기에서 가져왔으면 표지(width_from_preview)를 함께 둔다 — 저장해 둔 dry_run 의 그림 원본을 patch 로 바꾸면
    // 그 폭은 옛 그림의 것이라 걷고 새 그림의 폭을 쓴다(server/mcp2/dry-run-store.js mergeObject). AI 가 직접 적은 폭은 표지가 없어 그대로 남는다. 표지는 parseOps 가 뺀다
    const { preview, width_from_preview: _was, ...rest } = o;
    const borrowed = rest.width_mm == null && got.widthMm != null;
    return { ...rest, svg: got.svg, ...(borrowed ? { width_mm: got.widthMm, width_from_preview: true } : {}) };
  });
  return { ops: out, errors };
}

export const agentServiceMethods = {
  /**
   * [hwpx-cowork] 2026-12-15 대기 제안 반영 흉내의 한도(대기 제안 수만큼 — server/page-estimate.js checkBudgetMs). server/mcp2/preview.js 가 부른다.
   * preview.js 는 쪽 그림 작업자 스크립트도 겸해 서버 모듈을 동적 import 로만 부르는데, 순환 고리(service ↔ format-bundle ↔ page-estimate) 안의
   * page-estimate.js 를 동적 import 하면 묶은 앱 서버(scripts/bundle-server.mjs — esbuild 코드 나누기)가 그 고리의 실행 차례를 바꿔
   * Service 에 섞는 서식 묶음·쪽 수 어림 메서드가 빠졌다(실시간 저장 '_sealBundles is not a function'). 동적 import 는 고리의 뿌리(service.js)·고리 밖 모듈만.
   */
  _pendingCheckBudgetMs(proposals) { return checkBudgetMs(estimateLimits(this.cfg), { proposals }); },
  /** 요청 맡기: docId·rid 를 주면 그 요청(start_request 와 같은 선점 규칙), 아니면 가장 오래된 내 대기 요청 → { docId, rid } | null(없음) */
  async agentTake(user, agent, session, { docId = null, rid = null } = {}) {
    if (docId && rid != null) { await this.startRequest(docId, Number(rid), user, agent, { session }); return { docId, rid: Number(rid) }; }
    const out = await this.claimNextRequest(user, agent, session, docId || undefined, { light: true });
    return out.none ? null : { docId: out.docId, rid: out.rid };
  },

  /**
   * 요청 내용(모델용 — 글과 주소만): 지시·대상·문서 얼개·대상 주변 글(문서 전체 대상이면 앞부분, 글이 글상자에 든 문서면 배치 요약)·할 일 한 줄.
   * 서식 번호·이력·해결 통계는 싣지 않는다(서식은 read view='format').
   */
  async agentBrief(id, rid, user, opts = {}) {
    // [hwpx-cowork] 2026-12-16 요청 내용에도 문서 글·주소가 실린다 — 읽은 판을 적는다(agentRead 와 같다)
    const v0 = (() => { try { return this._metaView(id).version; } catch { return null; } })();
    const out = await this._agentBriefView(id, rid, user, opts);
    if (v0 != null) { try { await this._noteReader(id, user, opts?.session ?? null, v0, this._metaView(id).version); } catch { /* 이력은 보조 */ } }
    return out;
  },

  async _agentBriefView(id, rid, user, { session = null, budget = BRIEF_CONTEXT_CHARS } = {}) {
    return this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      const r = this._req(meta, rid);
      if (r.options?.workflow === 'content_format') throw new ServiceError('EDIT_WORKFLOW', '내용·서식 나눠 처리(실험)로 맡긴 요청입니다 — 그 방식의 실행기가 처리합니다. 이 요청은 그만두세요', 409);
      const v = this._mcpReq(meta, r, user); const claim = this._agentFields(r, user, session).claim;
      const t = r.target || {}; const scope = t.scope === 'document';
      const refs = Array.isArray(t.refs) && t.refs.length ? t.refs : (t.ref ? [t.ref] : []);
      const map = docMap(doc, { title: meta.title });
      let context = ''; let more = null;
      ({ context, more } = tsvBriefContext(doc, id, meta.version, t, refs, budget));
      // 표 칸 대상이면 표 열쇠·줄·칸을 알려 준다(edit 의 at:{table,row,col})
      let cell = null;
      if (!scope && refs.length === 1 && /\/n\d+/.test(refs[0])) {
        for (const tb of doc.tables()) { const c = tb.cells.find((x) => x.refs.includes(refs[0])); if (c) { cell = { table: tb.key, row: c.row, col: c.col }; break; } }
      }
      const whole = !scope && refs.length === 1 && t.text && (() => { try { return doc.text(refs[0], 'final') === t.text; } catch { return false; } })();
      const target = scope ? dropEmpty({ scope: '문서 전체', from: t.from, to: t.to })
        : dropEmpty({ ref: t.ref || (refs.length === 1 ? refs[0] : null), refs: refs.length > 1 ? refs : null, text: whole ? null : (t.text || null), whole: whole || null, start: whole ? null : t.start, end: whole ? null : t.end, table: t.tableKey || null, cell });
      const closed = r.status === 'done' || r.status === 'cancelled';
      const count = Number(r.options?.count) || 1;
      // 문서 대화의 한 차례(2026-11-29): 모드·앞 대화·요청자가 정한 지침 — 지시를 볼 수 없는 사람에게는 싣지 않는다
      // [hwpx-cowork] 2026-12-03(결정 A2): 대화 차례가 아닌 요청(AI 작업 탭·메모 답장)에도 문서 대화에 걸어 둔 늘 쓰는 skill·문서 지침 — chat.source 'document'
      const chat = !v.instructionHidden ? this._chatContext(meta, r) : null;
      const turn = !!(chat && r.chat);
      const rawKind = this._formatKind(doc);   // 한 번만 잰다(할 일 줄과 format 칸이 함께 쓴다)
      // [hwpx-cowork] 2026-12-20 표준서식을 서식묶음으로 지정한 문서 = 표준서식(format 칸·할 일 줄). 장면 고르기의 '빈 문서'는 문서 그대로(rawKind)
      const formatKind = this._standardBundle(id) ? 'standard' : rawKind; const standardDoc = formatKind != null;
      // [hwpx-cowork] 2026-12-09 문서의 서식 = 지정한 기관 서식이 있으면 그것(표준서식 줄은 싣지 않는다), 대화·늘 쓰는 skill 로 고른 기관 서식 skill 이 지정 전이면 그 사실 한 줄
      const docFormat = this.briefFormat(id, doc, user, formatKind);
      const agencyFormat = docFormat != null && docFormat.startsWith(AGENCY_FORMAT_LABEL);   // [2026-12-20] '기관 서식 「이름」'(2026-12-21 이름을 다시 '기관 서식'으로)
      let chosen = []; if (agencySkillOn() && !closed) { try { chosen = this.chat?.chosenAgencySkills?.(meta, r) || []; } catch { chosen = []; } }
      // [hwpx-cowork] 2026-12-10 §5.4-3 서식 작업 장면(server/agency-scenes.js) — 할 일에 skill 안내의 그 절 하나만
      const scene = agencySkillOn() && !closed && !v.instructionHidden && (r.kind || 'instruct') === 'instruct' && !['ask', 'review'].includes(chat?.mode) ? skillScene({ instruction: v.instruction || r.followUp?.instruction, blank: rawKind === 'blank' }) : null;
      // [2026-12-10] 서식 색인(server/format-index.js — 관리자가 배워 둔 공용 기관 서식): 지시에 든 이름과 맞는 항목 → format_sources·할 일 한 줄(대화 질문·검토 모드는 skill_assign 을 거절하므로 싣지 않는다)
      let sources = []; if (agencySkillOn() && !closed && !v.instructionHidden && this.formatIndex && !['ask', 'review'].includes(r.chat?.mode)) { try { sources = this.formatIndex.match([v.instruction, r.followUp?.instruction].filter(Boolean).join('\n'), user, { kind: meta.kind || 'hwpx', assignedSkill: this.chat?.docAgencySkill?.(id, user)?.skill?.id || null }); } catch { sources = []; } }
      // [2026-12-10 레인 L] 지시가 가리킨 기관 서식 skill — 같은 skill 을 대화에서 골랐거나 서식 색인이 이미 실었으면(판을 말하지 않았을 때) 빼고, 후보는 고른 것이 없을 때만
      let skillRefs = null;
      if (agencySkillOn() && !closed && !v.instructionHidden && !['ask', 'review'].includes(r.chat?.mode)) {
        try { skillRefs = this.chat?.skillRefs?.(id, r.by, [v.instruction, r.followUp?.instruction].filter(Boolean).join('\n')) || null; } catch { skillRefs = null; }
        if (skillRefs) {
          const named = new Set([...chosen.map((k) => k.id), ...sources.map((x) => x.skill).filter(Boolean)]);
          const refs = skillRefs.refs.filter((x) => x.version != null || !named.has(x.skill));
          const candidates = refs.length || named.size ? [] : skillRefs.candidates;
          skillRefs = refs.length || candidates.length ? { refs, candidates } : null;
        }
      }
      // [hwpx-cowork] 2026-12-13 문서 틀(server/agency-frame.js — 사용자 지시): 문서에 지정한 기관 서식 skill 의 0수준 영역 차례와 예시 답변 ops.
      // 문서 전체를 쓰거나 바꾸는 요청(문서 전체 대상·빈 문서·쓰기/바꾸기 장면)에만 싣는다 — 한 문단 고치기 같은 요청에는 싣지 않는다
      let frame = null;
      if (agencyFormat && !closed && !v.instructionHidden && (r.kind || 'instruct') === 'instruct' && !['ask', 'review'].includes(chat?.mode) && !r.finalReviewOf
        && (scope || formatKind === 'blank' || isBlankNewDocument(doc) || scene === 'write' || scene === 'convert')) {
        try { frame = await frameBrief(this, id, user, { doc }); } catch { frame = null; }
      }
      const styleRequest = !v.instructionHidden && /글머리\s*표|빈\s*네모|채운\s*네모|개요\s*수준|문단\s*(번호|테두리)|탭\s*(위치|간격)|(?:같은|동일)\s*스타일/u.test(String(v.instruction || r.followUp?.instruction || ''));
      const todo = closed ? `이 요청은 이미 ${r.status === 'done' ? '완료' : '취소'}되었다 — 더 손대지 않는다.` : [
        turn ? [CHAT_TODO[chat.mode] || CHAT_TODO.edit, chat.instructions ? CHAT_COMMON : '', chatHistoryTodo(chat, r.rid)].filter(Boolean).join(' ') : chat?.instructions ? CHAT_COMMON : '',
        r.followUp ? '이 요청은 메모에 사람이 단 답장이다 — follow_up.memo_text(앞 작업 메모, 자료)의 맥락을 이어 instruction 대로 실제 결과를 낸다.' : '',
        map.stats.floating ? "떠 있는 글상자·선의 줄 배치는 read(view='layout')으로 읽는다." : '',
        r.finalReviewOf ? '공유 문서의 현재 본문과 표를 순서대로 대조한다. more가 있으면 끝까지 이어 읽고, 수정안은 제안으로 남긴다. 이상이 없으면 finish(no_changes_reason)에 확인 근거를 쓴다.'
          : chat?.mode === 'ask' ? '' : (TODO[r.kind] || TODO.instruct)(count),
        // 한/글 차트 개체는 op 목록에 없다(server/mcp2/ops.js HIDDEN_OPS) — 지시가 그것을 가리켜 말했을 때만 꼴을 볼 길을 알린다(2026-11-18)
        !v.instructionHidden && (nativeChartAsked(v.instruction) || nativeChartAsked(r.followUp?.instruction)) ? NATIVE_CHART_TODO : '',
        styleRequest ? "read(view='styles')로 실제 글머리표·사용 수를 확인한다. 같은 스타일 전체를 바꾸라는 요청이면 styles.define(applyToBase:true) 또는 styles.update 한 번, 일부 문단이면 define 후 format으로 그 범위만 지정한다. 속성 예는 read(view='guide',id='styles')." :
          needsFormatting(r) ? "서식을 바꾸거나 맞출 때는 read(view='format', at=그 문단들)로 지금 서식을 본다." : '',
        // [hwpx-cowork] 2026-12-22 요청자가 고른 자료(고른 때만) · 고르지 않은 기관 서식 쓰기는 비우는 자리의 꼴 한 줄
        !v.instructionHidden && !['ask', 'review'].includes(chat?.mode) && r.options?.facts ? factsLine(r.options.facts) : frame ? BLANK_PLACE_LINE : '',
        chosen.length ? chosenAgencyTodo(chosen, agencyFormat ? docFormat : null, scene) : scene ? sceneTodo(scene) : '',
        // [hwpx-cowork] 2026-12-14 평가 뒤 고침(4-2) — 같은 요청 내용의 지침(지정 skill 의 SKILL.md)에 적응 문구가 이미 있으면 한 번만
        frame ? frameTodo(chat?.instructions) : '',
        sources.length ? this.formatIndex.todo(sources) : '',
        skillRefs ? skillRefsTodo(skillRefs, { guide: !scene && !chosen.length && !sources.length }) : '',
        agencyFormat || chosen.length || sources.length || scene || skillRefs ? ''
          : standardDoc ? (styleRequest ? '' : formatKind === 'blank' ? "빈 문서 — 지시·skill 이 서식을 정하지 않으면 기본은 표준서식이다: 새 문단·표·서식을 만들 때 read(view='guide') 를 먼저 읽는다." : "표준서식 문서 — 새 문단·표·서식을 만들 때만 read(view='guide') 를 먼저 읽는다.")
          // 표준서식 스타일이 없는 문서를 표준서식에 맞추라는 지시(2026-11-18 — 실제 Codex 실행이 스타일을 들여올 길을 몰라 칸마다 직접 서식을 줬다): 길을 한 줄로
          : (!v.instructionHidden && /표준\s*서식/.test(String(v.instruction || ''))
            // [2026-12-09] 틀에서 시작해 바탕글로만 쓴 문서는 표준서식 스타일이 들어 있고 쓰이지 않을 뿐이다 — 사실대로 알린다
            ? (this._hasStandardStyles(doc) ? "이 문서에는 표준서식 스타일이 들어 있고 아직 쓰이지 않았다 — format 의 style 로 입힌다(여러 문단은 at 에 범위·표 — 스타일 이름·쓰임은 read(view='styles'), 지침은 read(view='guide', id='standard'))."
              : "이 문서에는 표준서식 스타일이 없다 — edit 의 {op:'styles', import:'standard'} 로 들여오고 같은 호출의 format 에서 style 로 입힌다(여러 문단은 at 에 범위·표 — 스타일 이름·쓰임은 read(view='styles')).") : ''),
        v.attachments?.length ? "첨부는 read(view='attachment', id=aid) 로 읽는다." : '',
        // 2026-12-09 한글 문서 첨부(서식 파일·예시)는 본문과 같은 보기로(주소와 함께) 읽을 수 있다 — 사실 한 줄
        v.attachments?.some((a) => /\.hwpx?$/i.test(String(a.name || ''))) ? `한글 문서 첨부(HWP·HWPX)는 read(view='text', id=aid) 로 문단 주소·표와 함께 읽는다${agencySkillOn() ? "(꼴·관례의 관찰 수는 read(view='style_profile', id=aid))" : ''}.` : '',
        // 2026-12-09 압축 첨부(사실 한 줄 — server/archive-service.js). 2026-12-11 부터 서버는 풀지 않는다(사용자 지시) — 예전에 푼 것과 풀지 않은 것을 가른다
        v.attachments?.some((a) => a.from?.archive) ? "예전에 서버가 푼 압축 첨부의 안 파일은 따로 첨부로 있다(from = 압축 aid:경로) — 압축 aid 의 글이 안 파일 목록이다." : '',
        v.attachments?.some((a) => archiveName(a.name) && !v.attachments.some((x) => x.from?.archive === a.aid)) ? "풀지 않은 압축 첨부는 파일로만 있다 — 실행기가 download_attachment_file 로 작업 폴더에 받아 풀고 필요한 파일만 upload_result_file 로 올린다." : '',
        // 2026-12-03: skill 첨부의 참조 자료·서식 파일 길(예전 get_request 의 skillGuide 몫 — MCP 는 v3 하나)
        v.attachments?.some((a) => a.kind === 'skill' || /\.skill$/i.test(String(a.name || ''))) ? "skill 첨부의 참조 자료·서식 파일은 read_skill_resource·export_skill_resource 로 읽는다." : '',
        turn ? `request_id=${r.rid}·expected_attempt=${v.attempt ?? 1}.`
          : `끝나면 edit 의 done 에 공유 요약 1~2문장을 준다(쓰기 없이 끝낼 때는 finish). request_id=${r.rid}·expected_attempt=${v.attempt ?? 1}.`,
      ].filter(Boolean).join(' ');
      const existing = r.proposals.length || r.comments.length || r.resultAttachments.length
        ? { proposals: this._reqProposals(meta, r).filter((p) => !['rejected', 'undone', 'superseded'].includes(p.status)).length, memos: r.comments.length, files: r.resultAttachments.length, note: "이어받은 요청 — read(view='proposals') 로 이미 낸 결과를 보고 남은 일만 한다" } : null;
      return dropEmpty({
        surface: 'v3',
        // 기관 서식 skill(v3 실험)이 켜진 서버 — 실행기가 Codex 첫 입력의 op 꼴을 고른다(server/codex-ai.js). 꺼지면 싣지 않는다(기능 전 꼴)
        ...(agencySkillOn() ? { agency_skill: true } : {}),
        doc_id: id, request_id: r.rid, attempt: v.attempt ?? 1, title: meta.title, status: r.status, kind: r.kind, label: v.label,
        // [2026-12-09 지침 구조 §35] 이 문서의 서식(따르는 차례의 셋째) — 표준서식 | 기관 서식 「이름」. 없으면 싣지 않는다 = 문서에 이미 있는 스타일·관례가 기준
        // (실제 실행에서 '지정된 서식'이 있는지 보려고 모델이 첨부 목록을 한 번 더 읽었다)
        format: docFormat,
        ...(sources.length ? { format_sources: sources } : {}),   // [2026-12-10] 서식 색인
        ...(frame ? { frame } : {}),   // [2026-12-13] 문서 틀
        ...(skillRefs?.refs.length ? { skill_refs: skillRefs.refs } : {}), ...(skillRefs?.candidates.length ? { skill_candidates: skillRefs.candidates } : {}),   // [2026-12-10 레인 L]
        ...(v.instructionHidden ? { instruction_hidden: true } : { instruction: v.instruction || '' }),
        clarifications: v.clarifications,
        options: dropEmpty({ count: count > 1 ? count : null, format: r.options?.format || null }),
        target,
        ...(r.finalReviewOf ? { final_review_of: r.finalReviewOf, document_version: meta.version } : {}),
        follow_up: r.followUp ? dropEmpty({ memo_id: r.followUp.memoId, request: r.followUp.rid, memo_text: r.followUp.memoText, instruction: r.followUp.instruction }) : null,
        // skill 이름은 instructions 의 머리([skill: 이름])에 이미 있어 따로 싣지 않는다. 앞 대화는 사람이 함께 보내기를 켠 차례만(아니면 earlier = 앞 차례 수)
        chat: chat ? dropEmpty({ thread: chat.thread, mode: chat.mode, instructions: chat.instructions || null,
          history: chat.history?.length ? chat.history : null, omitted: chat.history?.length && chat.omitted ? chat.omitted : null,
          earlier: !chat.history?.length && chat.earlier ? chat.earlier : null }) : null,
        attachments: (v.attachments || []).map((a) => dropEmpty({ id: a.aid, name: a.name, kind: a.kind, chars: a.chars, deleted: a.deleted || null, from: a.from ? `${a.from.archive}:${a.from.path}` : null })),
        existing,
        map: map.text, context: wrapContext(context), more, todo,
        claim: claim && (!claim.mine || claim.expired) ? dropEmpty({ mine: !!claim.mine, agent: claim.agent, by: claim.by, expires: claim.expires, expired: claim.expired || null }) : null,
      });
    });
  },

  /**
   * 읽기 보기 → { text } | { content }(그림 첨부).
   * view: text(기본) · layout · outline · map · tables · objects · format · memos · proposals · changes · fields · figures · attachments · attachment · page · guide · history · requests · preview(쪽 그림 — server/mcp2/preview.js)
   */
  /**
   * [hwpx-cowork] 2026-12-16 읽기 보기 + 문단 변화 이력: 이 문서의 본문 주소를 보이는 보기(첨부·dry_run 사본·skill 자료가 아니고)를 읽으면 읽은 판을 적는다 —
   * 그 뒤 이 AI 의 edit 주소는 서버가 그 판에서 지금 판으로 옮긴다(_trailRemapOps)
   */
  async agentRead(id, args = {}, user) {
    const v0 = (() => { try { return this._metaView(id).version; } catch { return null; } })();
    const out = await this._agentReadView(id, args, user);
    const item = args?.item; const view = args?.view || 'text';
    const own = args?.dryRunId == null && args?.resource == null && !(typeof item === 'string' && /^a\d+/.test(item)) && ADDRESS_VIEWS.has(view);
    if (own && v0 != null) { try { await this._noteReader(id, user, args?.session ?? null, v0, this._metaView(id).version); } catch { /* 이력은 보조 */ } }
    return out;
  },

  async _agentReadView(id, { view = 'text', at = null, find = null, cursor = null, maxChars = null, item = null, detail = null, status = null, kinds = null, comparisonIds = null, dryRunId = null, session = null, resource = null } = {}, user) {
    const limit = Math.max(1000, Math.min(Number(maxChars) || 20000, this.mcpLimit() - 600));
    // [hwpx-cowork 2026-12-01] 꼬리 넘김: 한도 바로 뒤에 남는 글이 한도의 1/4 이하면 이번 응답에 함께 준다(글자 수를 따로 주지 않은 읽기만, 응답 한도 안에서).
    // 운영 실행 4건 모두 21,618자 첨부를 20,000자에서 끊어 남은 1,473자를 받으려고 읽기를 한 번 더 불렀고(한 건은 그 때문에 모델 호출이 한 번 늘었다 — 입력 3.2만 토큰),
    // 본문 20,128자 뒤의 1,237자도 같은 꼴이었다
    const softLimit = maxChars == null ? Math.min(limit + Math.floor(limit / 4), Math.max(limit, this.mcpLimit() - 600)) : limit;
    const compact = (v) => ({ text: JSON.stringify(v) });
    const paged = ['text', 'layout', 'outline', 'tables', 'objects'];
    const targets = view === 'targets';
    if (kinds && !targets) throw new ServiceError('BAD_ARGS', `kinds는 read(view='targets')에서 사용합니다(받은 view='${view}')`);
    if (comparisonIds && view !== 'style_profile') throw new ServiceError('BAD_ARGS', `comparison_ids는 read(view='style_profile')에서 사용합니다(받은 view='${view}')`);
    // [hwpx-cowork] 2026-12-19 status 를 받는 보기만(2차 작성 평가 10 — read(view='text', status:'pending') 이 status 를 조용히 무시해 대기 제안 반영 전 빈 문서를 찾았다)
    if (status != null && status !== '' && !STATUS_VIEWS.has(view)) throw new ServiceError('BAD_ARGS', `status 는 read(view='proposals'·'requests'·'preview'·'pages') 에서 쓴다(받은 view='${view}') — '${view}' 는 지금 반영된 문서를 보인다. 대기 제안까지 반영한 쪽 모습은 view='preview'·'pages' 의 status='pending', 저장 전 결과는 dry_run_id 로 본다`);
    // [hwpx-cowork] 2026-12-13 dry_run 사본을 글·구조 보기로(실험 9건 — e2-cx·e3-cx·e3-cc·e5-cx 가 dry_run_id 를 text·layout·page 에 주고 BAD_ARGS 를 받아
    // 사본 대신 저장한 문서를 읽거나 그대로 저장했다). 사본 = 이 요청의 대기 제안 + 그 dry_run 의 op 를 모두 반영한 모습(preview·check·tighten 과 같은 사본 — _dryRunDoc)
    // [hwpx-cowork] 2026-12-14 dry_run 번호를 id 로 준 읽기는 그 사본을 읽는다(Claude API 실측 mxmr0dg1d2ca47 r3: read(view='check', id='dr…') 가 id 를 조용히 무시하고 저장한 문서의 점검을 돌려줬다)
    if (item != null && DRY_ID_RE.test(String(item))) {
      if (dryRunId != null && String(dryRunId).trim() !== '' && String(dryRunId) !== String(item)) throw new ServiceError('BAD_ARGS', `id 의 dry_run 번호 ${quote(String(item))} 와 dry_run_id ${quote(String(dryRunId))} 가 다르다 — 읽을 사본 하나를 id 나 dry_run_id 한 곳에 준다`);
      dryRunId = String(item); item = null;
    }
    // [hwpx-cowork] 2026-12-28 미리 해 본 편집의 op 원문(대화가 요약된 뒤 patch 로 이어 고칠 때 — server/mcp2/dry-run-view.js). id = op 번호
    if (view === 'dry_run') { this.assertDocRead(id, user); return dryRunView(this, id, { dryRunId, item, cursor, limit, user }); }
    const hasDryRead = dryRunId != null && String(dryRunId).trim() !== '' && !['preview', 'pages', 'check', 'tighten'].includes(view);
    // [hwpx-cowork] 2026-12-14 도식 표 보기(기관 서식 켬)도 dry_run 사본을 읽는다 — 다시 그린 도식 표를 반영 전에 본다
    const dryViews = agencySkillOn() ? [...DRY_READ_VIEWS, 'diagram'] : DRY_READ_VIEWS;
    if (hasDryRead && !dryViews.includes(view)) {
      throw new ServiceError('BAD_ARGS', `view='${view}' 는 저장한 문서의 보기다(dry_run_id 없이) — dry_run 사본은 ${dryViews.concat(['preview', 'pages', 'check', 'tighten']).map((v) => `'${v}'`).join('·')} 로 본다`);
    }
    // 앞 대화(v3 — 2026-11-30): 대화 차례 요청의 앞 차례를 필요할 때 읽는다. id = 그 요청 번호
    if (view === 'chat') {
      const rid = Number(item);
      if (!Number.isInteger(rid) || rid <= 0) throw new ServiceError('BAD_ARGS', `read(view='chat') 에는 id 에 대화 요청 번호(request_id)를 줍니다(받은 id ${item == null ? '없음' : shownValue(String(item), 30)})`);
      const meta = this._metaView(id);
      const r = this._req(meta, rid);
      if (!r.chat) throw new ServiceError('NO_CHAT', `요청 #${rid} 은 대화 차례가 아닙니다`, 404);
      if (this._reqView(meta, r, user).instructionHidden) throw new ServiceError('FORBIDDEN', '이 요청의 대화를 볼 수 없습니다', 403);
      const out = this.chat?.readHistory(meta, r, user, { maxChars: limit, cursor });
      if (!out) throw new ServiceError('NO_CHAT', '대화를 찾지 못했습니다', 404);
      return { text: out.text };
    }
    // [hwpx-cowork] 2026-12-09 첨부한 한글 문서(HWP·HWPX — 서식 파일·예시)를 본문과 같은 보기로: read(view='text'|'outline'|'tables'|'styles', id=<첨부 aid>).
    // 운영 기록: 모델이 서식 파일의 문단 주소(styles.from·skeleton 범위·like.table 에 쓸)를 알려고 view='tables'·'styles' 에 id=aid 를 줬다가 오류를 받았고,
    // view='text' 는 id 를 조용히 무시해 지금 문서의 글이 돌아왔다(server/agency-example.js loadAgencyAttachment — HWP 는 엔진이 HWPX 로 바꿔 읽는다)
    // [hwpx-cowork] 2026-12-11 사용자 지시 'id 는 첨부를 볼 수 있게 넓힌다': format·layout·map·objects 도 첨부 문서로(운영 문서 mxhn1uuz3a075d —
    // read(view='format', id='a3', at=…) 가 id 를 무시하고 빈 본문에서 찾아 '문단을 찾을 수 없습니다', read(view='text', id=<.skill 첨부>) 는 빈 본문을 돌려줬다).
    // 한글 문서가 아닌 첨부는 조용히 지금 문서로 넘기지 않고 읽는 길을 알린다(.skill 은 loadAgencyAttachment 의 안내). 표 열쇠(tables)·스타일 이름(styles)처럼
    // id 가 다른 뜻인 보기는 첨부 aid 와 맞을 때만 첨부로 읽는다. 첨부 aid 꼴(a<번호>)인데 없는 첨부면 그 사실을 알린다
    // [hwpx-cowork] 2026-12-15 그림 하나: id='a1:s0/p12#2'(첨부 aid 와 그림 주소를 한 칸에) · at 만 준 그림 주소(id 없음 — 본 문서)
    if (view === 'figure') {
      const both = /^(a\d+)\s*[:@ ]\s*(s\d+\/\S+)$/.exec(String(item ?? '').trim());
      if (both) { item = both[1]; at = both[2]; }
      else if (item == null && typeof at === 'string') { item = at; at = null; }
    }
    let source = null;
    if (hasDryRead) {
      if (item != null && /^a\d+$/.test(String(item)) && ATTACHMENT_VIEWS.includes(view)) throw new ServiceError('BAD_ARGS', `dry_run_id 는 이 문서의 dry_run 사본이다 — 첨부 ${item} 는 id 만으로(dry_run_id 없이) 읽는다`);
      const dry = await this._dryRunDoc(id, dryRunId, user);
      source = { doc: dry.doc, dry: dry.entry.id, name: null };
      if (view === 'page' && /^\d+$/.test(String(item ?? ''))) item = null;   // 요청 번호 — 사본은 그 요청의 대기 제안까지 반영한 것이다
    }
    if (!source && item != null && ATTACHMENT_VIEWS.includes(view)) {
      const entry = (this._metaView(id)?.attachments || []).find((a) => String(a.aid) === String(item));
      if (entry) {
        this.assertDocRead(id, user);
        const skill = entry.kind === 'skill' || /\.skill$/i.test(String(entry.name || ''));
        // [hwpx-cowork] 2026-12-15 사용자 지시 'skill 묶음 첨부를 글 보기로 읽으면 read_skill_resource 로 돌려주게 — 호환되게'(국토부 실험: read(view='text', id=<.skill>,
        // resource='agency/example.hwpx', at=…) 가 BAD_ARGS 로 한 번 버려졌다). 묶음 안 한글 문서(기본 agency/example.hwpx — resource 를 주면 그것)는 그 문서로 보이고
        // (주소 = insert_document {resource, from, to} 의 주소), 글 자료(SKILL.md·manifest.json — view='text' 에 resource 가 없으면 SKILL.md)는 read_skill_resource 결과 그대로
        if (skill) {
          const want = resource ? String(resource) : (view === 'text' && at == null && find == null ? 'SKILL.md' : 'agency/example.hwpx');
          if (!/\.hwpx$/i.test(want)) {
            if (view !== 'text') throw new ServiceError('BAD_ARGS', `첨부 ${entry.aid} 「${clip(entry.name, 60)}」의 ${quote(want, 60)} 는 글 자료다 — read(view='text', id='${entry.aid}', resource=${quote(want, 60)}) 로 읽는다(문서 보기 ${view} 는 묶음 안 한글 문서 — resource 를 빼면 agency/example.hwpx)`);
            this.assertDocRead(id, user);
            const from = /^\d+$/.test(String(cursor ?? '')) ? Number(cursor) : 0;
            const got = await this.readSkillResource(id, entry.aid, want, { from, max: Math.max(1000, Number(maxChars) || limit), user });
            const more = got.next_from != null ? { next: `read(view='text', id='${entry.aid}', resource='${want}', cursor='${got.next_from}')` } : {};
            return compact({ ...got, ...more, via: 'read_skill_resource 와 같은 결과' });
          }
          this.assertDocRead(id, user);
          const opened = await this.skillResourceDoc(id, entry.aid, want);
          source = { doc: opened.doc, aid: entry.aid, name: `${entry.name} 안 ${want}`, resource: want };
        } else if (!/\.hwpx?$/i.test(String(entry.name || ''))) {
          throw new ServiceError('BAD_ARGS', `첨부 ${entry.aid} 「${clip(entry.name, 60)}」은 한글 문서(HWP·HWPX)가 아니라 view='${view}' 로 읽지 않는다 — 글은 read(view='attachment', id='${entry.aid}')`);
        }
        if (!source) {
          const got = await loadAgencyAttachment(this, id, String(item));   // HWP 는 엔진이 HWPX 로 바꿔 읽는다
          source = { doc: got.doc, aid: String(item), name: entry.name };
        }
      } else if (/^a\d+$/.test(String(item)) && !['tables', 'styles'].includes(view)) {
        throw new ServiceError('NO_ATTACHMENT', `첨부 ${item} 가 이 문서에 없습니다 — 첨부 목록은 read(view='attachments')`, 404);
      }
    }
    // 쪽 구성 보기의 id 는 요청 번호다 — 첨부 aid 를 주면(운영 실행이 read(view='page', id='a1') 로 예시의 용지를 보려 했다) 첨부의 용지·여백을 보는 길을 알린다
    // [hwpx-cowork] 2026-12-13 view='page' 에 첨부 aid = 그 첨부 문서의 쪽 구성(용지·여백·구역·머리말 — 실험 e3-cc·e4-cc 가 예시의 용지를 보려고 이 꼴을 내 BAD_ARGS)
    if (view === 'page' && !source && item != null && /^a\d+$/.test(String(item))) {
      const entry = (this._metaView(id)?.attachments || []).find((a) => String(a.aid) === String(item));
      if (!entry) throw new ServiceError('NO_ATTACHMENT', `첨부 ${item} 가 이 문서에 없습니다 — 첨부 목록은 read(view='attachments')`, 404);
      const bundle = /\.skill$/i.test(String(entry.name || ''));   // [hwpx-cowork] 2026-12-29 서식 묶음 = 그 안 예시 문서의 쪽 구성(글·개체 보기와 같은 뜻 — 네 경로 실험에서 거절됐다)
      if (!bundle && !/\.hwpx?$/i.test(String(entry.name || ''))) throw new ServiceError('BAD_ARGS', `첨부 ${entry.aid} 「${clip(entry.name, 60)}」은 한글 문서(HWP·HWPX)가 아니라 쪽 구성이 없다 — 글은 read(view='attachment', id='${entry.aid}')`);
      this.assertDocRead(id, user);
      const got = bundle ? await this.skillResourceDoc(id, entry.aid) : await loadAgencyAttachment(this, id, String(item));
      return compact({ source: { attachment: entry.aid, name: entry.name, ...(bundle ? { resource: 'agency/example.hwpx' } : {}), note: '첨부 문서의 쪽 구성(주소는 첨부의 것) — 쪽 수는 이 문서의 것이 아니다' }, ...getPageLayout(got.doc) });
    }
    if (view === 'page' && source?.dry) {
      const entry = lookupDryRun(this, id, source.dry, { by: user?.name ?? null, allowCommitted: true }).entry;
      return compact({ source: { dry_run_id: source.dry, note: DRY_HEAD_NOTE }, ...getPageLayout(source.doc), ...(entry?.pages ? { pages: entry.pages } : {}) });
    }
    const sourceHead = source?.dry ? `dry_run('${source.dry}') 사본 — ${DRY_HEAD_NOTE}\n` : source ? `첨부 ${source.aid} 「${clip(source.name, 60)}」 — 아래 주소는 이 첨부 문서의 것이다(예시 주소를 받는 자리 — styles.from·skeleton 범위·like.table·insert_document 의 from/to — 에 쓴다)\n` : '';
    if (paged.includes(view) || view === 'map' || targets) {
      return this._read(id, async () => {
        const loaded = await this._load(id); const meta = loaded.meta; const doc = source ? source.doc : loaded.doc;
        if (source?.aid) item = null;   // 첨부 문서의 표 목록·본문(한 표만 보기는 view='text', at=그 문단)
        const tsv = view === 'text' || view === 'tables' || targets;
        const key = tsv ? tsvCursorKey(id, view, at, source ? (source.aid ? `@${source.aid}` : `@dry:${source.dry}:${item ?? ''}`) : item, find, kinds) : null;
        let from = 0, offset = 0;
        if (cursor && tsv) {
          const match = /^v3:(text|tables|targets):(\d+):(\d+):(\d+):([\da-f]+)$/.exec(cursor);
          // [hwpx-cowork] 2026-12-11 오류 자리: cursor 꼴이 틀렸는지, 다른 보기의 것인지, 범위·검색(at·find·kinds·id)이 달라졌는지를 갈라 알린다
          if (!match || match[1] !== view || match[5] !== key) {
            const why = !match ? `cursor ${shownValue(String(cursor), 40)} 는 v3 이어 읽기 꼴이 아닙니다`
              : match[1] !== view ? `이 cursor 는 view='${match[1]}' 의 것입니다(받은 view='${view}')`
                : `이 cursor 는 다른 at·find·kinds·id 로 읽은 것입니다(받은 ${[`at=${at == null ? '없음' : typeof at === 'string' ? shownValue(at, 40) : JSON.stringify(at).slice(0, 60)}`, `find=${find == null ? '없음' : quote(find, 30)}`, kinds ? `kinds=${JSON.stringify(kinds)}` : null, item != null ? `id=${shownValue(String(item), 30)}` : null].filter(Boolean).join(' · ')})`;
            throw new ServiceError('BAD_CURSOR', `${why} — 같은 v3 문서·보기·범위·검색의 cursor를 보내세요(앞 응답 끝 '…이어 읽기' 줄의 인자를 그대로)`);
          }
          if (Number(match[2]) !== meta.version) throw new ServiceError('READ_CHANGED', '이어 읽는 동안 문서가 바뀌었습니다. 처음부터 다시 읽으세요', 409);
          from = Number(match[3]); offset = Number(match[4]);
        } else if (cursor) {
          const m = /^([a-z]+):(\d+):(\d+)$/.exec(String(cursor));
          if (!m || m[1] !== view) throw new ServiceError('BAD_CURSOR', `이 보기(${view})의 cursor 가 아닙니다(받은 cursor ${shownValue(String(cursor), 40)}${m ? ` — view='${m[1]}' 의 것` : ''}) — 응답에 적힌 cursor 를 그대로, 같은 view·at 으로 보내세요`);
          if (Number(m[2]) !== meta.version) throw new ServiceError('READ_CHANGED', '이어 읽는 동안 문서가 바뀌었습니다. 필요한 범위를 처음부터 다시 읽으세요', 409);
          from = Number(m[3]);
        }
        // 표 칸(칸 주소 {table,row,col}·칸 문단 주소 's0/p3/n9')을 물었으면 그 칸의 문단을 주소와 함께 준다(본문 보기만 — 2026-11-19, 위 cellOfAt)
        const cell = view === 'text' ? cellOfAt(doc, at) : null;
        const pick = cell || targets ? null : rangePicker(at && typeof at === 'object' && !Array.isArray(at) ? JSON.stringify(at) : at);
        if (view === 'map') return { text: `${sourceHead}${docMap(doc, { title: source ? String(source.name).replace(/\.hwpx?$/i, '') : meta.title }).text}` };   // [2026-12-11] 첨부 문서면 그 이름·머리 줄
        let lines; let head = '';
        if (targets) {
          const scopes = at == null ? [] : (Array.isArray(at) ? at : [at]).map(scope => cellAddress(scope) || scope);
          lines = editTargetLines(doc, { at: scopes.includes('*') ? [] : scopes, kinds, find, rangePicker, caption: captionFormatter(doc) });
          head = `편집 대상 ${lines.length}건 · at=글 교체, cell=칸 좌표, object=개체 ID, host=소속 문단, fill=누름틀 전용`;
        } else if (view === 'text') {
          if (cell) { const one = cellLines(doc, cell.t, cell.c, { mark: cell.mark }); lines = one.lines; head = one.head; }
          else {
            const out = textLines(doc, { pick, surface: 'v3' });
            const exact = tsv && typeof at === 'string' && /^s\d+\/p\d+(?:\/n\d+)+$/.test(at);
            lines = exact ? out.lines.filter(l => l.ref === at) : out.lines;
            head = exact ? `문단 ${at} · ${lines.length}건` : `본문 문단 ${out.bodyTotal.toLocaleString('ko-KR')}개`;
          }
          if (tsv && find) {
            lines = findTsvLines(lines, find);
            head += ` — 「${clip(find, 30)}」 검색 결과 ${lines.length}건`;
            if (!lines.length) lines = [{ text: '(찾는 글이 없습니다)' }];
          } else if (find != null && String(find) !== '') {
            // 찾는 글이 든 줄만. 표 안의 줄(줄·문단을 펼친 칸의 문단 — kind)이 맞으면 그 표의 머리 줄(▦)을 한 번 앞세운다
            const needle = String(find).toLowerCase(); const hit = []; let table = null; let tablePushed = false;
            for (const l of lines) {
              const isHead = l.kind === 'table'; if (isHead) { table = l; tablePushed = false; } else if (!l.table) table = null;
              if (!l.text.toLowerCase().includes(needle)) continue;
              if (!isHead && l.table && table && !tablePushed) { hit.push(table); tablePushed = true; }
              if (!(isHead && tablePushed)) hit.push(l);
              if (isHead) tablePushed = true;
            }
            head += ` — 「${clip(find, 30)}」 이 든 줄 ${hit.length}개`; lines = hit.length ? hit : [{ text: '(찾는 글이 없습니다 — 글상자 안 글은 view=\'layout\' 에서 보입니다)' }];
          }
        } else if (view === 'layout') {
          const hosts = pick ? doc.sections.flatMap((s) => s.bodyParas.filter((p) => pick(s.index, p.body)).map((p) => p.ref)) : null;
          lines = layoutLines(doc, { refs: hosts, detail: detail ?? !!pick }).lines;
          head = pick || detail ? '배치(줄 L 번호·표 줄)' : "배치 요약 — 자세히는 at='s0/p0' 처럼 문단을 주거나 detail:true";
        } else if (view === 'outline') { lines = outlineLines(doc, { pick }); head = '제목 얼개'; }
        else if (view === 'tables') {
          const tables = doc.tables({ captionParagraphs: tsv, captionPlace: tsv, cellTexts: tsv });
          let caption = null;
          const captionTitle = (t) => (t.caption?.paragraphs ? t.caption.paragraphs.map((p) => (caption ??= captionFormatter(doc))(p).title).join(' ') : t.caption?.text || '');
          if (item) {
            const t = tables.find((x) => x.key === item); if (!t) throw new ServiceError('NO_TABLE', `표를 찾지 못했습니다: ${item}${tableKeysNote(doc, tables)} (read view='tables' 의 열쇠)`);
            // 칸 안 문단 나눔(¶)·문단 많은 칸의 문단별 주소는 본문 보기와 같다(views.js tableLines)
            const textOf = (ref) => { try { return doc.text(ref, 'final'); } catch { return ''; } };
            lines = tsv ? tsvTableLines(t, null, { caption: captionFormatter(doc) }) : [{ text: `▦ ${t.key} 표 ${t.rows}×${t.cols}${t.caption?.text ? ` 「${clip(t.caption.text, 80)}」` : ''}` }, ...tableLines(t, { textOf }).map((x) => ({ text: x }))];
            if (tsv && find) {
              lines = findTsvLines(lines, find);
              if (!lines.length) lines = [{ text: '(찾는 글이 없습니다)' }];
            }
          // [hwpx-cowork] 2026-11-27 v3 표 목록에 캡션 자리(칸 안 표도 — engine/caption-place.js)
          // [hwpx-cowork] 2026-12-07 캡션 제목은 캡션 보기(자동 번호·캡션 안 수식·그림 표지 — views.js captionFormatter)
          } else lines = tables.length ? tables.map((t) => ({ text: `${t.key} ${t.rows}×${t.cols}${t.caption?.text ? ` 「${clip(captionTitle(t).replace(/\s+/g, ' '), 80)}」${tsv && t.caption.side ? ` 캡션(위치: ${captionPlaceText(t.caption)})` : ''}` : ''}` })) : [{ text: '(표가 없습니다)' }];
          // 첨부 문서의 표 목록: 한 표의 글은 그 표 문단을 at 으로 준 본문 보기(id 는 첨부 번호 자리다)
          head = item ? '' : source?.aid ? `표 ${tables.length}개 — 한 표의 글은 read(view='text', id='${source.aid}', at='<표 열쇠의 문단 — 예: s0/p13>')` : `표 ${tables.length}개 — 칸 글은 id=표 열쇠`;
        } else {   // objects
          lines = [];
          for (const s of doc.sections) for (const p of s.bodyParas) {
            if (pick && !pick(s.index, p.body)) continue;
            const own = doc.ownObjects(p.ref); if (!own.length) continue;
            const tally = new Map(); for (const o of own) tally.set(o.name, (tally.get(o.name) || 0) + 1);
            lines.push({ text: `[${p.ref}] ${[...tally].map(([k, c]) => `${k} ${c}`).join(' · ')}` });
          }
          if (!lines.length) lines = [{ text: '(표·그림·도형이 없습니다)' }];
          head = '문단이 가진 개체';
        }
        if (tsv && cursor && (!Number.isSafeInteger(from) || !Number.isSafeInteger(offset) || from >= lines.length || (offset && offset >= lines[from].text.length))) throw new ServiceError('BAD_CURSOR', `v3 이어 읽기 위치가 범위를 벗어났습니다(cursor 의 줄 ${from}·글자 ${offset} — 이 읽기는 ${lines.length}줄)`);
        // 꼬리 넘김(softLimit): 넉넉한 한도로 끝까지 들어오면 그 쪽을, 아니면 원래 한도로 나눈 쪽을 준다
        const pageOf = (max) => (tsv ? pageTsvLines(lines, { from, offset, maxChars: max }) : pageLines(lines, { from, maxChars: max }));
        let page = pageOf(softLimit);
        if (!page.done && softLimit > limit) page = pageOf(limit);
        const atText = at == null || at === '' ? '' : `, at=${typeof at === 'string' ? `'${at}'` : JSON.stringify(at)}`;
        const next = tsv ? tsvCursor(view, meta.version, page, key) : `${view}:${meta.version}:${page.to}`;
        const tail = page.done ? '' : `\n…이어 읽기(${page.to}/${page.total}줄): read(view='${view}'${atText}${find ? (tsv ? `, find=${JSON.stringify(find)}` : ', find=…') : ''}${kinds ? `, kinds=${JSON.stringify(kinds)}` : ''}${item ? `, id='${item}'` : ''}, cursor='${next}')`;
        const tailSrc = source && tail ? tail.replace(`read(view='${view}'`, `read(view='${view}', ${source.aid ? `id='${source.aid}'` : `dry_run_id='${source.dry}'`}`) : tail;
        // [hwpx-cowork] 2026-12-15 첨부 문서의 그림 원본 안내는 첨부 aid 와 함께(views.js 의 ' · 원본 read(view=\'figure\', id=…)' 는 본 문서 꼴)
        const body = source?.aid ? page.text.replace(/read\(view='figure', id='([^']+)'\)/g, (_, ref) => `read(view='figure', id='${source.aid}', at='${ref}')`) : page.text;
        return { text: `${sourceHead}${head ? `${head}${from ? `(줄 ${from}부터)` : ''}\n` : ''}${wrapContext(body)}${tailSrc}` };
      });
    }
    // 문서의 스타일 목록(2026-11-18 — docs/MCP_REDESIGN_2026-11-16.md §15): 이름과 쓰인 문단 수, 표준서식 스타일 가운데 없는 것과 들여오는 길.
    // 실제 Codex 실행이 view:'styles' 를 불렀다가(없는 보기) 스타일 이름을 서식 보기·오류 글에서 주워 모았다
    if (view === 'styles') {
      return this._read(id, async () => {
        const doc = source ? source.doc : (await this._load(id)).doc;
        const list = styleDefinitions(doc); const has = new Set(list.map((s) => s.name));
        const used = styleUsage(doc);
        if (source?.aid) {
          // 첨부 문서의 스타일: 이름과 쓰인 문단 수(들여오기는 {op:'styles', import:{attachment_id}}). 쓰인 스타일이 바탕글뿐이면 꼴은 style_profile 에서 본다
          const named = list.filter((s) => (used.get(s.id)?.length || 0) > 0);
          return { text: `${sourceHead}첨부 문서의 스타일 ${list.length}개 가운데 쓰인 것 ${named.length}개(이름 — 쓰인 문단 수): ${named.map((s) => `${s.name} ${used.get(s.id).length}`).join(' · ') || '(없음)'}\n쓰이지 않은 것: ${list.filter((s) => !named.includes(s)).map((s) => s.name).join(' · ') || '(없음)'}\n쓰인 스타일이 바탕글 하나뿐이면 이 서식은 문단마다 글자·문단 모양을 직접 준 문서다 — 역할별 꼴은 read(view='style_profile', id='${source.aid}') 의 paragraph_styles(꼴마다 대표 문단 주소·글 앞머리·쓰인 수)에서 본다.` };
        }
        if (item) {
          const s = namedStyle(doc, item, list);
          if (!s) {
            // [hwpx-cowork] 2026-12-23 학습 직후 배운 스타일을 원본 문서에서 찾은 읽기(NO_STYLE 로 거절되던 것) — 저장한 묶음의 예시 문서에 있는 그 스타일을 돌려준다
            let learned = null; if (!source && !/^\d+$/.test(String(item))) { try { learned = this.chat?.learnedSkill?.(id, user) ?? null; } catch { learned = null; } }
            if (learned) {
              const ex = (await this.skillResourceDoc(id, learned.aid)).doc; let hit = null; try { hit = namedStyle(ex, item); } catch (e) { if (!e?.code) throw e; }
              if (hit) return compact({ source: { attachment: learned.aid, resource: 'agency/example.hwpx', note: `이 문서를 예시로 저장한 서식 「${learned.name}」의 스타일이다(이 원본 문서에는 넣지 않았다). 번호는 묶음 안 예시 문서의 것이고, 목록은 read(view='styles', id='${learned.aid}')` }, ...styleDetail(ex, hit), count: styleUsage(ex).get(hit.id)?.length || 0 });
            }
            throw new ServiceError('NO_STYLE', `스타일 「${item}」을 찾지 못했습니다 — 문서의 스타일: ${someOf(list.map((x) => x.name), 12)}${learned ? ` · 이 문서에서 배운 서식 「${learned.name}」의 스타일은 read(view='styles', id='${learned.aid}')` : ''}`);
          }   // [hwpx-cowork] 2026-12-11 오류 자리
          return compact({ ...styleDetail(doc, s), count: used.get(s.id)?.length || 0 });
        }
        const n = (v) => Number(v || 0).toLocaleString('ko-KR');
        const show = (s) => {
          const h = styleHeading(doc, s);
          const marker = h.type === 'BULLET' ? ` [글머리표 ${h.image ? '그림' : h.char || '?'} · id=${s.id}]` : '';
          return `${s.name}${s.type === 'CHAR' ? '(글자)' : ''} ${n(used.get(s.id)?.length)}${marker}`;
        };
        let standard = []; try { standard = standardStyleNames(doc); } catch { /* 원본을 못 읽으면 문서의 스타일만 */ }
        const missing = standard.filter((s) => !has.has(s.name));
        const lines = [`문서의 스타일 ${list.length}개(이름 — 쓰인 문단 수): ${list.map(show).join(' · ')}`];
        if (standard.length) {
          lines.push(missing.length
            ? `표준서식 스타일 가운데 문서에 없는 것 ${missing.length}개: ${missing.map((s) => s.name).join(' · ')} — edit 의 {op:'styles', import:'standard'} 로 들여오고, 같은 호출의 format 에서 style 로 입힌다(문단 여럿은 at 에 범위 's0/p3..p9'·표 's0/p3#t0'·{table,row_from,row_to}).`
            : '표준서식 스타일이 모두 있다 — format 의 style 로 바로 입힌다.');
          lines.push('표준서식 스타일의 쓰임: &본문제목 = 문서 제목 · &본문 1. = 장 · &본문1) = 절·소절 · &■(글머리표 1) = 본문 · &◦ = 하위 항목 · &- = 세부 · 글머리 없이 이어 쓰는 본문(논문·해설) = styles.define 으로 만든 스타일(예: 기준 바탕글의 「논문본문」) · 표지·부제처럼 한 번 쓰는 줄 = 바탕글 + format · &표단위 = 표 앞 단위 줄 · &표내용__ = 표 칸 글 · &표주석 = 표·그림 주석 · &표제목 = 표 캡션(표 제목) · &그림제목 = 그림 캡션(그림 제목) · &참고문헌 = 참고문헌 항목(자세히: read view=\'guide\', 수치: id=\'spec\')');
        }
        lines.push("새 스타일: styles.define. 기준 스타일의 모든 문단에 함께 입히려면 applyToBase:true, 기존 스타일 수정은 styles.update. 글머리표·번호·탭·테두리 예는 read(view='guide',id='styles'), 정의는 read(view='styles',id='스타일 이름').");
        return { text: lines.join('\n') };
      });
    }
    if (view === 'format') {
      // 2026-11-19: 표 칸 주소({table,row,col} — JSON 글로 와도)는 그 칸의 문단 전체, 칸 문단 범위('s0/p3/n9..n28')는 그 사이 칸 문단으로 푼다.
      // 실제 Opus 실행이 칸 주소의 JSON 글을 줬다가 NO_TABLE, 칸 문단 범위를 줬다가 엉뚱하게 본문 문단(s0/p3) 서식을 받았다
      const cellAddr = cellAddress(at);
      let refs = cellAddr ? [cellAddr] : Array.isArray(at) ? at : at ? String(at).split(',').map((s) => s.trim()).filter(Boolean) : null;
      if (!refs?.length) throw new ServiceError('BAD_ARGS', "view='format' 은 at 에 서식을 볼 문단 주소(들)를 줍니다(예: at='s0/p3' 또는 's0/p3,s0/p4'). 스타일 이름만 필요하면 view='text' 의 〔 〕 로 충분합니다");
      // 범위('s1/p3..p9')·구역('s2')은 다른 보기처럼 그 안의 본문 문단으로 푼다(2026-11-16 밤 실험: 범위를 주면 NO_PARAGRAPH 였다)
      // 2026-11-17(§10.4 나-n 작은 버그): 역슬래시가 빠진 /..|^sd+$/ 는 모든 주소(표 칸 's0/p3/n2' 포함)를 범위로 보고 본문 문단으로 바꿨다 —
      // 범위는 '..' 가 든 것, 구역은 's숫자' 하나뿐인 것만
      // 2026-11-18: 표 열쇠('s0/p3#t0')는 그 표의 머리행·첫 자료행 칸 문단으로(칸 서식은 줄마다 대개 같다 — 표 전체를 다 싣지 않는다), '*' 는 모든 본문 문단으로 푼다.
      // 실제 Codex 실행이 표 열쇠·'*' 를 줬다가 NO_PARAGRAPH 를 받았다
      const isCell = (x) => !!x && typeof x === 'object';
      const isTable = (x) => !isCell(x) && /#t\d+/.test(String(x));
      const nestedRange = (x) => (isCell(x) ? null : /^(s\d+\/p\d+(?:\/n\d+)*)\/n(\d+)\s*\.\.\s*(?:\1\/)?n(\d+)$/.exec(String(x).trim()));
      const isRange = (x) => isCell(x) || String(x).includes('..') || /^s\d+$/.test(String(x)) || String(x) === '*' || isTable(x);
      if (refs.some(isRange)) {
        refs = await this._read(id, async () => {
          const doc = source ? source.doc : (await this._load(id)).doc; const out = []; let tables = null;   // [2026-12-11] 첨부 문서면 그 문서의 범위
          for (const x of refs) {
            if (!isRange(x)) { out.push(x); continue; }
            if (isCell(x)) { out.push(...cellOfAt(doc, x).c.refs); continue; }
            const nr = nestedRange(x);
            if (nr) {
              // 칸 문단 범위: 있는 문단까지만(끝 번호를 넉넉히 줘도 된다)
              for (let k = Number(nr[2]); k <= Number(nr[3]) && out.length <= 200; k++) { const r = `${nr[1]}/n${k}`; try { doc.resolve(r); } catch { break; } out.push(r); }
              continue;
            }
            if (isTable(x)) {
              tables ??= doc.tables(); const t = tables.find((k) => k.key === String(x));
              if (!t) throw new ServiceError('NO_TABLE', `표를 찾지 못했습니다: ${x}${tableKeysNote(doc, tables)}(read view='tables')`);
              for (const c of t.cells) if (c.row <= 1) out.push(...c.refs.slice(0, 1));
              continue;
            }
            if (String(x) === '*') { for (const sec of doc.sections) for (const p of sec.bodyParas) out.push(p.ref); continue; }
            const pick = rangePicker(x);
            for (const sec of doc.sections) for (const p of sec.bodyParas) if (pick(sec.index, p.body)) out.push(p.ref);
          }
          return out;
        });
        if (!refs.length) throw new ServiceError('NO_PARAGRAPH', `그 범위에 문단이 없습니다: ${Array.isArray(at) ? at.join(',') : typeof at === 'string' ? at : JSON.stringify(at)}`);
        // [hwpx-cowork] 2026-12-13 200개 넘는 범위도 받아 앞 200문단 + 나머지 주소 refsRest(server/service.js getFormatting — 오류로 호출 한 번을 버리지 않게)
      }
      const fmt = await this.getFormatting(id, { refs, breaks: true, ...(source ? { doc: source.doc } : {}) });   // 쪽 나눔이 걸린 문단은 pageBreakBefore:true(format op 의 같은 키로 끄고 켠다)
      // 응답 안내 글의 예전 도구 이름을 새 연결 것으로
      if (typeof fmt?.header?.note === 'string') fmt.header.note = fmt.header.note.replace('contextItems 의', 'paragraphs 의').replace('get_formatting 으로 받는다', "read(view='format', at=문단들)로 받는다");
      // [2026-12-11] 첨부 문서의 서식이면 그 사실을 맨 앞 칸으로(주소·번호는 첨부 문서의 것 — 이 문서의 format op 에 그 번호를 쓰지 않고 값·스타일 이름으로)
      if (source?.dry) return compact({ source: { dry_run_id: source.dry, note: DRY_HEAD_NOTE }, ...fmt });
      if (source) return compact({ source: { attachment: source.aid, name: source.name, note: "주소·서식 번호(styleId·paraPrId·charPrId)는 이 첨부 문서의 것이다 — 이 문서에 입힐 때는 값(char·paragraph)이나 들여온 스타일 이름으로" }, ...fmt });
      return compact(fmt);
    }
    if (view === 'memos') return compact((await this.memos(id, user)).map((m) => dropEmpty({ id: m.id, ref: m.ref, by: m.author, text: clip(m.body ?? m.text ?? '', 400), link: m.link, replies: m.thread?.replies?.length || null, resolved: m.thread?.resolved ? true : null })));
    if (view === 'proposals') return compact((await this.listProposals(id, status || undefined)).map((p) => dropEmpty({ pid: p.pid, type: p.type, status: p.status, ref: p.ref || p.afterRef, request: p.rid, find: p.find ? clip(p.find, 60) : null, with: p.replace != null ? clip(p.replace, 80) : null, text: p.text ? clip(p.text, 80) : null, labels: p.pageLayout?.labels || (p.tableEdit?.labels ? p.tableEdit.labels.map((l) => clip(l, 160)) : null) })));
    if (view === 'changes') return compact(await this.changes(id));
    if (view === 'fields') return compact((await this.fields(id)).map(({ id: fid, ...f }) => f));
    if (view === 'figures') {
      const list = await this.listFigures(id, { source: source?.aid ? source : null });
      return compact(source?.aid ? { source: { attachment: source.aid, name: source.name, note: `그림 주소는 이 첨부 문서의 것이다 — 원본은 read(view='figure', id='${source.aid}', at=<figure>)` }, figures: list } : list);
    }
    if (view === 'figure') return this.readFigureImage(id, source?.aid ? at : item, { source: source?.aid ? source : null });
    // [hwpx-cowork] 2026-12-04 쪽 그림(server/mcp2/preview.js) — 반영된(또는 status='pending' · dry_run_id 면 사본에 반영해 본) 쪽을 편집기 엔진으로 그린 PNG
    // [hwpx-cowork] 2026-12-14 여러 쪽(id = 쪽 범위·'flagged'·'changed', at = 주소 목록·범위) · 모아 보기(기본)·자세히 보기(detail) · 한 호출 크기 예산과 남은 쪽 — session 은 'changed' 의 열쇠
    // 첨부의 쪽은 id='a1'·'a1:3-5'(2026-12-29 — preview.js attachmentPages)
    if (view === 'preview') return readPreview(this, id, { at, item, status, detail, dryRunId, user, session });
    // [hwpx-cowork] 2026-12-14 쪽 사실표(server/mcp2/page-facts.js) — 그림 없이 쪽마다 채움·첫·끝 문단·개체 수와 ⚠(본문 폭 넘침·짧은 마지막 줄·아래가 빈 쪽·차례 쪽 번호)
    if (view === 'pages') return readPageFacts(this, id, { at, item, status, dryRunId, user });
    // [hwpx-cowork] 2026-12-04 그림 목록(server/mcp2/pictures.js) — 자리·크기·모양 대조(다른 HWPX 첨부와)·그림 모음 PNG. id = 첨부 aid(없으면 이 문서)
    if (view === 'images') return readImages(this, id, { item });
    if (view === 'style_profile' && agencySkillOn()) return readAgencyProfile(this, id, { at, item, comparisonIds }, user);
    if (view === 'skill_draft' && agencySkillOn()) return readSkillDraft(this, id, { item }, user);   // [hwpx-cowork] 2026-12-10 학습 초안(server/agency-draft.js — §5.4-2)
    if (view === 'frame' && agencySkillOn()) return readSkillFrame(this, id, { item, cursor, maxChars, detail: detail === true }, user);   // [hwpx-cowork] 2026-12-13 문서 틀(server/agency-frame.js)
    // [hwpx-cowork] 2026-12-19 L6 기관 서식 엔진 평가(server/agency-eval-service.js viewText) — id = skill id(없으면 이 문서에 지정된 skill). 평가를 돌리는 op 는 없다(사람이 화면에서)
    if (view === 'skill_eval' && agencySkillOn() && this.agencyEval?.available) {
      this.assertDocRead(id, user);
      const sid = item != null && String(item).trim() ? String(item).trim() : (this.chat?.docAgencySkill?.(id, user)?.skill?.id ?? this.chat?.learnedSkill?.(id, user)?.id);   // 지정이 없으면 이 문서에서 배워 저장한 서식(2026-12-23)
      if (!sid) throw new ServiceError('BAD_ARGS', "이 문서에 지정된 기관 서식 skill 이 없다 — read(view='skill_eval', id='<skill id k…>') 로 skill 을 준다(skill id 는 skill_save 영수증·read(view='guide', id='skill'))");
      return { text: await this.agencyEval.viewText(user, sid, { maxChars: limit }) };
    }
    // [hwpx-cowork] 2026-12-14 문서에 있는 표를 도식 꼴로(server/agency-frame.js diagramView) — id·at = 표 열쇠·표 문단(없으면 도식 표 목록), id='a<번호>' 면 첨부 문서(at = 그 표), dry_run_id 면 사본
    if (view === 'diagram' && agencySkillOn()) {
      // 표 하나: 표 열쇠·표 문단 주소, 또는 칸 주소 {table,row,col} 의 표(그 밖의 꼴은 목록으로 넘기지 않고 알린다 — 검증 지적)
      const pickOf = (v) => {
        if (v == null) return null;
        if (typeof v === 'string') return v.trim() || null;
        if (typeof v === 'object' && !Array.isArray(v) && typeof v.table === 'string' && v.table.trim()) return v.table.trim();
        throw new ServiceError('BAD_ARGS', `view='diagram' 의 at·id 에는 표 하나 — 표 열쇠('s0/p51#t0')·표 문단 주소('s0/p51')·칸 주소 {table,row,col} 가운데 하나를 준다(받은 값: ${shownValue(JSON.stringify(v), 60)})`);
      };
      if (source?.dry && item != null && /^a\d+$/.test(String(item))) throw new ServiceError('BAD_ARGS', `dry_run_id 는 이 문서의 dry_run 사본이다 — 첨부 ${item} 의 표는 id 만으로(dry_run_id 없이) 읽는다`);
      if (source?.dry) return compact(diagramView(this, source.doc, { pick: pickOf(at) ?? pickOf(item), source: { dry_run_id: source.dry, note: DRY_HEAD_NOTE } }));
      if (item != null && /^a\d+$/.test(String(item))) {
        const entry = (this._metaView(id)?.attachments || []).find((a) => String(a.aid) === String(item));
        if (!entry) throw new ServiceError('NO_ATTACHMENT', `첨부 ${item} 가 이 문서에 없습니다 — 첨부 목록은 read(view='attachments')`, 404);
        if (!/\.hwpx?$/i.test(String(entry.name || ''))) throw new ServiceError('BAD_ARGS', `첨부 ${entry.aid} 「${clip(entry.name, 60)}」은 한글 문서(HWP·HWPX)가 아니라 표가 없다 — 기관 서식 skill 의 예시 도식은 read(view='frame', id='<영역 번호>') 의 diagrams`);
        this.assertDocRead(id, user);
        const got = await loadAgencyAttachment(this, id, String(item));
        return compact(diagramView(this, got.doc, { pick: pickOf(at), source: { attachment: entry.aid, name: entry.name, note: '첨부 문서의 표 — 표 열쇠·주소는 첨부의 것' } }));
      }
      return this._read(id, async () => { const { doc } = await this._loadView(id); return compact(diagramView(this, doc, { pick: pickOf(at) ?? pickOf(item) })); });
    }
    if (view === 'attachments') return compact(await this.listAttachments(id));
    if (view === 'attachment') {
      if (!item) throw new ServiceError('BAD_ARGS', "view='attachment' 는 id 에 첨부 aid 를 줍니다(read view='attachments')");
      const from = cursor ? Number(String(cursor).split(':').pop()) || 0 : 0;
      // 꼬리 넘김(softLimit): 넉넉히 읽어 끝까지 들어오면 그대로, 아니면 한도에서 끊는다
      let t = await this.attachmentText(id, item, softLimit, { from });
      if (softLimit > limit && t.text != null && t.next_from != null) t = { ...t, text: t.text.slice(0, limit), truncated: true, next_from: (t.from ?? from) + limit };
      if (t.kind === 'image') {
        const { entry, bytes } = await this.getAttachment(id, item);
        const img = imageForModel(bytes, entry.mime);
        if (!img) return { text: `그림 「${entry.name}」(${entry.mime})은 AI 가 볼 수 있는 형식이 아닙니다` };
        return { content: [{ type: 'text', text: `첨부 그림 「${entry.name}」(${img.mime}, ${img.bytes.length}B)` }, { type: 'image', data: img.bytes.toString('base64'), mimeType: img.mime }] };
      }
      if (t.text == null) return { text: `「${t.name}」에서 뽑은 글이 없습니다${t.error ? `: ${t.error}` : ''}` };
      return { text: `<attachment name="${t.name}" kind="${t.kind}">\n${t.text}\n</attachment>${t.next_from != null ? `\n…이어 읽기: read(view='attachment', id='${item}', cursor='attachment:0:${t.next_from}')` : ''}` };
    }
    // 쪽 구성 + 쪽 수 어림(2026-11-17, §10.4 나-7 — server/page-estimate.js). id=요청 번호면 그 요청의 대기 제안을 모두 반영한 쪽 수도
    if (view === 'check') return compact(await this.formatCheckView(id, { rid: item != null && /^\d+$/.test(String(item)) ? Number(item) : null, dryRunId, fixes: true }, user));   // [hwpx-cowork] 2026-12-10 서식 점검
    // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기 분석(server/page-estimate.js tightenView — id='<요청 번호>'|'p<쪽>', at = 조일 대상)
    if (view === 'tighten') return { text: (await this.tightenView(id, { item, at, dryRunId, user })).text };
    if (view === 'page') return compact({ ...(await this.pageLayout(id)), pages: await this.agentEstimate(id, { rid: item != null && /^\d+$/.test(String(item)) ? Number(item) : null }) });
    if (view === 'guide') {
      if (item && ['ops', 'table_edit', 'chart', 'page', 'styles', 'document', 'code'].includes(item)) return { text: opsGuide(item) };
      // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험)
      if (/^skill(?::|$)/.test(String(item ?? '')) && agencySkillOn()) return { text: skillGuide(item, { evalOn: !!this.agencyEval?.available }) };   // [2026-12-10 §5.1-9] 'skill:<장면>' = 그 절만 · [2026-12-19 L6] 엔진 평가 한 줄
      if (item === 'look' && agencySkillOn()) return { text: lookGuide() };
      if (item === 'diagram' && agencySkillOn()) return { text: diagramGuide() };   // [hwpx-cowork] 2026-12-14 도식 표
      if (item === 'preview' || item === 'pages') return { text: PREVIEW_GUIDE };
      if (item === 'tighten') return { text: TIGHTEN_GUIDE };   // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기   // [hwpx-cowork] 2026-12-04 쪽 그림 보기
      // op 이름으로 물으면 그 op 의 자세한 꼴(2026-11-19 — 실제 Codex 실행이 id='replace' 로 물었다가 표준서식 작성 지침 4천 자를 받았다)
      const one = item ? opGuide(item) : null;
      if (one) return { text: one };
      // [2026-12-09 지침 구조 §35] 서식명세·표준서식 지침은 이름으로(id='spec'|'standard'), 그 밖에는 이 문서의 서식에 맞는 안내 —
      // 표준서식 문서면 표준서식 지침, 기관 서식이 지정된 문서면 그 skill 을 읽는 길, 그 밖의 문서면 문서를 본뜨는 법(server/service.js formatGuide)
      if (item === 'spec' || item === 'standard') return compact(await this.writingGuide(id, { part: item === 'spec' ? 'spec' : 'guide' }));
      return compact(await this.formatGuide(id, user));
    }
    // [hwpx-cowork] 2026-12-04 조판 부호(§31 — engine/codes.js): '[부호 주소] 이름(값) @글자 자리' 줄들. code op 의 update·delete 가 이 주소를 쓴다
    // [hwpx-cowork] 2026-12-21 표·그림 번호 점검(engine/numbering-check.js — 사용자 지시: 그림을 담은 표를 '그림'이라 부르는 문서 등, 차례를 만들기 전에 번호 종류·캡션을 확인)
    // [hwpx-cowork] 2026-12-29 dry_run 사본·첨부 문서의 번호도(예전: 사본은 거절, 첨부 id 는 조용히 무시하고 지금 문서의 답을 줬다)
    if (view === 'numbering') return this._read(id, async () => { const doc = source ? source.doc : (await this._loadView(id)).doc; return { text: `${sourceHead}${numberingText(numberingFacts(doc))}` }; });
    if (view === 'codes') {
      return this._read(id, async () => {
        // [hwpx-cowork] 2026-12-04 칸 좌표도 공개 read 꼴 그대로 해석한다. 범위가 잘못돼도 문서 전체로 넓히지 않는다.
        const { doc } = await this._loadView(id);
        const addresses = at == null ? [] : Array.isArray(at) ? at : [at];
        const refs = addresses.flatMap(a => cellAddress(a) ? cellOfAt(doc, a).c.refs : [a]);
        let lines;
        try { lines = codeLines(doc, at == null ? null : refs.length === 1 ? refs[0] : refs); }
        catch (e) { throw new ServiceError(e.code === 'NO_PARAGRAPH' ? 'NO_PARAGRAPH' : 'BAD_ARGS', e.message); }
        if (find) lines = lines.filter((l) => l.includes(find));
        const from = cursor && /^codes:(\d+)$/.exec(String(cursor)) ? Number(/^codes:(\d+)$/.exec(String(cursor))[1]) : 0;
        const out = []; let size = 0; let k = from;
        for (; k < lines.length; k++) { if (out.length && size + lines[k].length + 1 > limit) break; out.push(lines[k]); size += lines[k].length + 1; }
        const head = `조판 부호 ${lines.length}개${from ? `(${from}번째부터)` : ''} — [부호 주소] 이름(값) @글자 자리. 넣기·고치기·지우기: edit 의 {op:'code'}(꼴 read(view='guide', id='code'))`;
        const tail = k < lines.length ? `\n…이어 읽기: read(view='codes'${at == null ? '' : ', at=' + JSON.stringify(at)}${find ? ', find=' + JSON.stringify(find) : ''}, cursor='codes:${k}')` : '';
        return { text: `${head}\n${out.join('\n') || '(없음)'}${tail}` };
      });
    }
    if (view === 'history') return compact(await this.history(id));
    if (view === 'requests') return compact((await this.mcpListRequests(id, { mine: true, status: status || undefined, session }, user)).map((r) => dropEmpty({ doc_id: r.docId, request_id: r.rid, attempt: r.attempt, status: r.status, kind: r.kind, instruction: r.instructionHidden ? null : clip(r.instruction, 120), mine: r.claim?.mine || null })));
    // [hwpx-cowork] 2026-12-11 오류 자리: 있는 보기 이름을 함께(server/mcp2.js VIEWS 와 같은 목록 — 기관 서식이 켜져 있으면 style_profile·skill_draft 도)
    throw new ServiceError('BAD_ARGS', `모르는 view: ${shownValue(String(view), 30)} — 있는 보기: ${[...READ_VIEWS, ...(agencySkillOn() ? ['style_profile', 'skill_draft', 'frame', 'diagram', ...(this.agencyEval?.available ? ['skill_eval'] : [])] : [])].join(' · ')}`);
  },

  /** [hwpx-cowork] 2026-12-21 C0 한 시점의 사본(문서 바이트·meta 깊은 사본) — 큰 문서(PREFLIGHT_MAX_CHARS 넘음)면 null */
  async _previewSnap(id) {
    return this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      const chars = (doc.header?.xml?.length || 0) + doc.sections.reduce((n, s) => n + s.xml.length, 0);
      if (chars > PREFLIGHT_MAX_CHARS) return null;
      return { bytes: docBytesSync(doc), meta: structuredClone(meta) };
    });
  },

  /** 쪽 구성·개체 → 본문 ops 를 사본에서 미리 해 본다(문서는 그대로) → { labels, result, after(결과 문서 앞부분) }. snap(2026-12-21 C0) = 이미 잡은 사본(여러 번 미리 볼 때 한 판으로) */
  async agentPreviewStructure(id, ops, author, snap = null, { notFirst = false, rid = null } = {}) {
    if (snap) return this._previewOn(id, new HwpxDoc(containerFromBytesSync(snap.bytes)), snap.meta, ops, author, { notFirst, rid });
    return this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      return this._previewOn(id, new HwpxDoc(containerFromBytesSync(docBytesSync(doc))), meta, ops, author, { notFirst, rid });
    });
  },

  _previewOn(id, clone, meta, ops, author, { notFirst = false, rid = null } = {}) {
    {   // (예전 _read 안 몸통 그대로)
      this._preludeStyles({ id, meta }, { rid: rid == null ? undefined : Number(rid), by: author }, clone, ops, author);   // [hwpx-cowork] 2026-12-22 이 요청의 앞선 대기 제안이 더할 스타일을 쓰면 그 정의를 사본에 먼저(제안을 만들 때와 같게)
      const dry = this._engine(() => editPageLayout(clone, ops, { attachmentBytes: (aid) => this._layoutAttachment({ id, meta }, aid), documentOf: (aid, op, o) => this._layoutDocument({ id, meta }, aid, op, o), fillOps: this._fillOpsFor({ id, meta }, author), author, agencySkill: agencySkillOn(), notFirst }));
      if (notFirst) for (const r of dry.reports || []) delete r.into_empty;   // [hwpx-cowork] 2026-12-22 앞 넣기가 먼저 놓인다(server/service.js _firstSpotTaken 과 같은 뜻)
      // 스타일 들여오기·여러 문단 서식만이면(2026-11-18) 글·주소가 그대로라 뒤 글을 싣지 않는다 — 무엇이 몇 곳인지는 labels 에 있다
      if (ops.every((op) => op.op === 'styles' || op.op === 'restyle')) return { labels: dry.labels };
      const lines = textLines(clone, { surface: 'v3' }).lines;
      const page = pageTsvLines(lines, { maxChars: 3000 });
      return { labels: dry.labels, result: compactReports(dry.reports), after: `${page.text}${page.done ? '' : `\n… (${page.total}줄 가운데 ${page.to}줄)`}` };
    }
  },

  /**
   * ops 를 제안·메모로 저장한다. 한 호출은 다 저장되거나 하나도 저장되지 않는다(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-4):
   *  ① 꼴·대상이 틀린 op(parseOps·prepareOps)·붙일 글이 없는 메모 → 아무것도 저장하지 않는다
   *  ② 저장 전 검사: 사본에서 제안을 만들어 본다(server/page-estimate.js _simulateAll createOnly) — 저장해도 실패할 op 가 있으면 아무것도 저장하지 않는다
   *  ③ 저장 단계에서 그래도 실패하면(그 사이 문서가 바뀜 등 — 멈춤 오류 STOP 은 빼고) 이 호출이 만든 제안·메모·답글을 거두고 거둔 제안은 되살린다(_agentRollback)
   * 저장 차례: 거두기(withdraw) → 제안 op(차례대로) → 메모·답글 → '지금 적용' 차례. 사람에게 보이는 것은 ③ 일 때만 잠깐 생겼다 사라지는 카드다(② 가 대부분을 거른다).
   * dryRun: 저장하지 않고 검사 결과(구조 op 는 사본에서 해 본 결과)만. done(공유 요약): 모두 저장됐을 때만 요청을 완료한다.
   * → { saved: [{ op, pid, ref, status? } | { op, pids:'12-15', count }], withdrawn?, structure?, failed?: [{ op, error }], completed?, pages, … }
   *   같은 op 에서 잇달아 저장된 제안은 한 줄(pids 범위 — 그 번호로 다시 거둘 수 있다, §10.4 나-10), replace_all 은 replaced·paragraphs·where
   */
  /**
   * [hwpx-cowork] 2026-12-03 기관 서식 skill: ops 안의 skill_save·skill_update 를 처리하고 나머지 op 는 agentEdit 으로.
   * 차례: skill op 꼴·대화 모드 검사 → skill op 미리 해 보기(예시 문단 읽기·묶음 크기 — 실패면 아무것도 저장 안 함) → 나머지 op 저장 → skill 저장 → done 이면 완료
   */
  async _agentSkillEdit(id, { ops, rid = null, dryRun = false, done = null, session = null, bundle = null } = {}, user, agent) {
    this.assertDocRead(id, user);
    const nothing = (errors) => ({ saved: [], failed: errors, note: NOT_SAVED });
    const skillOps = []; const rest = []; const restIdx = []; const errors = [];
    ops.forEach((o, i) => {
      if (!SKILL_OPS.includes(o?.op)) { rest.push(o); restIdx.push(i); return; }
      const tidy = o.op === 'skill_assign' ? { op: o } : tidySkillNames(o);   // [hwpx-cowork] 2026-12-22 이름의 기호(server/agency-skill.js)
      const r = (o.op === 'skill_save' ? SkillSaveSchema : o.op === 'skill_assign' ? SkillAssignSchema : SkillUpdateSchema).safeParse(tidy.op);
      if (r.success) skillOps.push({ index: i, op: r.data, tidied: tidy.renamed || [] });
      else errors.push({ op: i, error: `ops[${i}] ${o.op}: ${issueText(r.error, null, o, { max: 4 })} — 꼴: ${SKILL_BRIEF[{ skill_save: 0, skill_update: 1, skill_assign: 3 }[o.op]]}` });   // [hwpx-cowork] 2026-12-11 오류 자리(entries[2].name 꼴·받은 값)
    });
    if (errors.length) return nothing(errors);
    // 2026-12-03(검증): skill 은 요청자의 내 skill 로 저장된다 — 그 요청을 지금 맡은 세션(시도 번호까지 맞는 호출)이나 요청자 본인만.
    // 남의 요청 번호로 부르면 NOT_OWNER(남의 skill 을 만들거나 새 판으로 덮지 못하게)
    if (rid != null) {
      const r = this._req(this._metaView(id), rid);
      this._assertRequestAttempt(r, user);
      if (!(r.by === user.name || this._holdsClaim(r, user, this._sessionOf(user, agent, session)))) {
        throw new ServiceError('NOT_OWNER', `AI 작업 #${r.rid} 을 맡은 세션이나 요청자만 skill 을 저장·고칠 수 있습니다 — 이 요청은 그만두세요`, 403);
      }
    }
    if (rid != null) {
      let mode = null;
      try { mode = this._req(this._metaView(id), rid)?.chat?.mode || null; } catch { mode = null; }
      if (mode === 'ask') return nothing([{ op: skillOps[0].index, error: CHAT_ASK_BLOCK }]);
      if (mode === 'review') return nothing([{ op: skillOps[0].index, error: `ops[${skillOps[0].index}] ${skillOps[0].op.op}: ${CHAT_REVIEW_BLOCK}` }]);
    }
    // [hwpx-cowork] 2026-12-03 단독 학습은 저장 직전까지 이미 검증한다. 여러 쓰기가 얽힌 호출만 먼저 모두 검사한다.
    // [hwpx-cowork] 2026-12-09 skill_assign 은 나머지 op 보다 먼저 한다 — 같은 호출의 styles import·skeleton·look 이 새 지정(기본값·첨부 생략)을 보게
    const assigns = skillOps.filter((s) => s.op.op === 'skill_assign');
    const saves = skillOps.filter((s) => s.op.op !== 'skill_assign');
    let assignChange = null; let plan;   // plan = 이 호출이 지정하려는 기관 서식({id,name} | null = 풀기 | undefined = 없음) — dry_run 이 그 지정으로 미리 본다
    // [hwpx-cowork] 2026-12-25 같은 호출의 skill_save 가 만들 skill 을 지정하는 꼴([skill_save, skill_assign] — 배운 서식으로 바로 쓰려는 호출)은 저장한 뒤에 지정한다.
    // 예전에는 지정을 먼저 검사해 '지정할 수 있는 기관 서식 skill 이 없습니다'로 호출 전체를 거절했다 — 운영 실험 12-24 E1: 모델이 patch 로 지정 op 를 빼고 저장만 한 뒤
    // 다시 지정하지 않아, 그 서식으로 쓴 문서가 지정 없이 남았다. 이름은 skill_save 가 받은 이름(기호를 바꾸기 전·뒤)이나 /명령과 같을 때만 — 다른 이름의 없는 skill 은 예전 오류 그대로
    const plain = (x) => String(x ?? '').trim();
    const savedBy = (key) => { const want = plain(key); if (!want) return null; return saves.find((x) => x.op.op === 'skill_save' && (plain(x.op.name) === want || plain(ops[x.index]?.name) === want || (want.startsWith('/') && x.op.command && plain(x.op.command).replace(/^\//, '') === want.slice(1)))) || null; };
    for (const s of assigns) {
      const save = savedBy(s.op.skill);
      let r;
      try { r = await runSkillAssign(this, id, { op: s.op, rid, dryRun: true }, user); }
      catch (e) {
        // 아직 없는 이름(NO_SKILL)·같은 이름이 여럿(AMBIGUOUS_SKILL)은 저장한 뒤 그 id 로 지정하면 풀린다. 권한 같은 다른 거절은 저장 전에 지금 알린다
        if (save && ['NO_SKILL', 'AMBIGUOUS_SKILL'].includes(e?.code)) { s.after = save; continue; }
        return nothing([{ op: s.index, error: `ops[${s.index}] skill_assign: ${e.message}` }]);
      }
      // 같은 이름의 앞선 skill 이 있어 검사는 지났어도, 같은 호출이 그 이름으로 저장하는 새 skill 을 지정한다(skill_save 는 늘 새 skill — 「이름 (2)」)
      if (save) { s.after = save; continue; }
      plan = r?.assigned || null;
      if ((r?.assigned?.id ?? null) !== (r?.previous?.id ?? null)) assignChange = { index: s.index, to: r?.assigned || null, from: r?.previous || null };
    }
    // [hwpx-cowork] 2026-12-21 같은 호출에서 지정을 풀면서 attachment_id 를 생략한 op(지정 묶음을 읽는 op)를 내면 출처가 없어진다 — 지정을 바꾸기 전에 막는다.
    // (2026-12-25(9) 새 서식을 지정하는 dry_run 은 막지 않는다 — 그 지정이 적용된 것으로 보고 미리 본다: 아래 withPlannedAssign. 그 전에는 지정 전 묶음을 읽어 거절했다)
    if (assignChange && !assignChange.to) {
      const bad = rest.map((o, k) => ({ o, i: restIdx[k] })).filter(({ o }) => readsAssignedSkill(o?.op, o));
      if (bad.length) {
        return nothing(bad.map(({ o, i }) => ({ op: i, error: `ops[${i}] ${o.op}: 같은 호출의 skill_assign(ops[${assignChange.index}])이 문서의 기관 서식 지정을 풀어 attachment_id 를 생략한 이 op 의 출처가 없어진다 — attachment_id(.skill 첨부)를 주거나 지정을 풀지 않는다(지정은 바꾸지 않았다)` })));
      }
    }
    // 저장 뒤로 미룬 지정과 함께 낸 문서 op 가 attachment_id 를 생략하면(지정 묶음을 읽는 op) 아직 저장 전의 지정(없거나 앞선 다른 서식)을 읽게 된다 — 저장 전에 알린다
    const late = assigns.find((x) => x.after);
    if (late) {
      const bad = rest.map((o, k) => ({ o, i: restIdx[k] })).filter(({ o }) => readsAssignedSkill(o?.op, o));
      if (bad.length) return nothing(bad.map(({ o, i }) => ({ op: i, error: `ops[${i}] ${o.op}: 같은 호출의 skill_assign(ops[${late.index}])은 skill_save(ops[${late.after.index}])가 저장된 뒤에 지정된다 — attachment_id 를 생략한 이 op 는 그 저장·지정 호출 다음 호출에 낸다(새 묶음의 첨부 번호는 저장 영수증 skills[].file.aid)` })));
    }
    for (const s of !dryRun && (rest.length || saves.length > 1) ? saves : []) {
      try { await runSkillOp(this, id, { op: s.op, rid, dryRun: true }, user, agent); }
      catch (e) { return nothing([{ op: s.index, error: `ops[${s.index}] ${s.op.op}: ${maskText(e.message, s.op.mask)}` }]); }
    }
    const skills = [];
    for (const s of dryRun ? [] : assigns.filter((x) => !x.after)) {
      try { skills.push({ index: s.index, ...(await runSkillAssign(this, id, { op: s.op, rid }, user)) }); }
      catch (e) { return nothing([{ op: s.index, error: `ops[${s.index}] skill_assign: ${e.message}` }]); }
    }
    // [hwpx-cowork] 2026-12-09 skill op 만 낸 호출의 영수증에는 문서 제안 목록(saved)을 싣지 않는다 — 운영 실측: 'saved: []' 로 시작하는 9천 자 영수증을 '저장 안 됨'으로 읽은
    // 모델이 같은 skill_save 를 다시 내 같은 skill 이 두 벌 생겼다. 섞어 낸 호출에서 문서 op 가 실패하면 오류 글의 op 번호도 원래 번호로 맞춘다
    let out = {};
    if (rest.length) {
      // [hwpx-cowork] 2026-12-24 ops 를 통째로 넘기고 skill 관리 op 는 parseOps 가 건너뛴다 — 영수증의 모든 op 번호가 낸 차례(= dry_run_id 의 patch 가 쓰는 번호)와 같다
      const run = () => this.agentEdit(id, { ops, rid, dryRun, done: null, session, bundle, _fromSkillEdit: true }, user, agent);
      // [hwpx-cowork] 2026-12-25(9) dry_run: 같은 호출의 skill_assign 이 적용된 것으로 보고 미리 본다(지정 자체는 저장할 때) — 저장 때와 같은 빈 줄·새 쪽·표 꼴로 쪽을 센다
      if (dryRun && plan !== undefined) out = await withPlannedAssign(this, id, { rid, assigned: plan }, user, async (p) => {
        const r = await run(); if (!r || typeof r !== 'object') return r;
        const note = p?.id ? `skill_assign 의 「${p.name}」 을 지정한 것으로 보고 미리 봤다(문서의 지정은 저장할 때 바뀐다)${p.added ? ` · 그 묶음을 문서 첨부 ${p.aid} 로 붙였다` : ''}` : 'skill_assign 이 지정을 푼 것으로 보고 미리 봤다(문서의 지정은 저장할 때 바뀐다)';
        return { ...r, notes: [note, ...(Array.isArray(r.notes) ? r.notes : r.notes ? [r.notes] : [])] };
      });
      else out = await run();
      // 저장 전의 서식(같은 호출의 skill_save)을 지정하는 꼴은 미리 볼 서식이 아직 없다 — 사실만 알린다
      if (dryRun && late && out && typeof out === 'object' && !out.failed?.length) out = { ...out, notes: [...(Array.isArray(out.notes) ? out.notes : out.notes ? [out.notes] : []), `skill_assign(ops[${late.index}])의 서식은 같은 호출의 skill_save(ops[${late.after.index}])가 저장된 뒤에 생긴다 — 이 미리 보기에는 그 서식의 기본(역할 문단 앞뒤 빈 줄·새 쪽·표 꼴)이 없다`] };
      if (out.failed?.length) {
        return { ...out, skills: skills.map(skillReceipt),
          ...(skills.length ? { note: `문서 op 는 저장하지 않았습니다 — failed 의 op 를 고쳐 다시 내세요. skills 의 skill_assign(문서 설정)은 이미 적용됐으니 다시 내지 않아도 됩니다` } : {}) };
      }
    }
    for (const s of saves) {
      try { skills.push(this._replacedBundles(id, { index: s.index, ...(await runSkillOp(this, id, { op: s.op, rid, dryRun, tidied: s.tidied }, user, agent)) }, { rid, user })); }
      catch (e) {
        // [hwpx-cowork] 2026-12-22 기호를 바꾸니 두 이름이 같아졌을 때 — 준 이름은 서로 달라서 까닭을 함께 알린다
        const why = e.code === 'DUPLICATE_NAME' && s.tidied.length ? ` — 이름의 < > { } 는 〈 〉 ( ) 로 바꿔 저장한다(${s.tidied.slice(0, 4).map(([a, b]) => `「${a}」 → 「${b}」`).join(' · ')}). 둘 가운데 하나의 이름을 다르게 준다` : '';
        (out.failed ||= []).push({ op: s.index, error: `ops[${s.index}] ${s.op.op}: ${maskText(`${e.message}${why}`, s.op.mask)}` });
      }
    }
    // 저장 뒤로 미룬 지정 — 방금 저장한 그 skill(id)을 지정한다(같은 이름이 이미 있어 「이름 (2)」로 저장됐어도 그것). 저장이 거절됐으면 지정하지 않고 알린다
    for (const s of dryRun ? [] : assigns.filter((x) => x.after)) {
      const saved = skills.find((x) => x.index === s.after.index && x.skill?.id);
      if (!saved) { (out.failed ||= []).push({ op: s.index, error: `ops[${s.index}] skill_assign: 같은 호출의 skill_save(ops[${s.after.index}])가 저장되지 않아 지정하지 않았다 — 저장 op 를 고쳐 함께 다시 내면 저장한 뒤 지정된다` }); continue; }
      try { skills.push({ index: s.index, ...(await runSkillAssign(this, id, { op: { ...s.op, skill: saved.skill.id }, rid }, user)) }); }
      catch (e) { (out.failed ||= []).push({ op: s.index, error: `ops[${s.index}] skill_assign: ${e.message}` }); }
    }
    out = { ...out, skills: skills.map(skillReceipt), ...(dryRun ? { dry_run: true } : {}) };
    // [hwpx-cowork] 2026-12-11 레인 W: skill op 가 실행 중에 거절되면(예시 분석·한도) 고치는 길을 적는다 — 예전에는 note 없이 failed 만 있었다
    if (out.failed?.length && !out.note) out.note = skills.some((x) => x.skill && !x.dry_run) ? 'failed 의 op 는 저장하지 않았습니다 — 그 op 만 고쳐 다시 내세요(skills 에 적힌 것은 처리됐다)' : NOT_SAVED;
    if (!rest.length && !dryRun && !out.failed?.length) out.note = `skill ${skills.length}건을 처리했습니다(문서 제안은 없음 — 같은 op 를 다시 낼 필요 없다)`;
    if (done && !dryRun && !out.failed?.length) {
      if (rid == null) return { ...out, completed: false, complete_note: 'done 은 request_id 와 함께 씁니다' };
      const held = rest.length ? await this._finishCheck(id, rid, { user, agent, session, summary: String(done) }) : null;   // [hwpx-cowork] 2026-12-10 서식 점검 — 문서 op 를 섞었으면 edit 의 done 과 같게 한 번
      if (held) return { ...out, completed: false, complete_note: held.complete_note };
      // [hwpx-cowork] 2026-12-12 skill 저장 영수증에 고칠 수 있는 알림(표본·정의 문단의 놓임 꼴 갈림·스타일 없는 역할)이 있으면 완료를 시도마다 한 번 미룬다 —
      // 30쪽 공고문 실험 x02: Claude 가 알림을 보고 skill_update 로 고치려 했으나 같은 호출의 done 으로 요청이 닫혀 REQUEST_CLOSED 였다(server/format-check-service.js _skillNotesBounce)
      const fixable = skills.reduce((n, s) => n + (Number(s.fixable_notes) || 0), 0);
      const hold = fixable ? await this._skillNotesBounce(id, rid, fixable, String(done)) : null;
      if (hold) return { ...out, completed: false, complete_note: hold };
      try { const view = await this.completeRequest(id, rid, { summary: String(done), session }, user, agent); out.completed = view.status === 'done'; }
      catch (e) { out.completed = false; out.complete_error = `오류(${e.code}): ${e.message}`; }
    }
    return out;
  },

  /**
   * [hwpx-cowork] 2026-12-13 dry_run 사본 문서(read 의 글·구조 보기용 — read(view='preview') 와 같은 사본: 기억한 바이트, 문서 판이 바뀌었으면 다시 흉내)
   * → { doc, entry }. 사본을 고치는 쪽에 넘기지 않는다(읽기만)
   */
  async _dryRunDoc(id, dryRunId, user) {
    this.assertDocRead(id, user);
    const found = lookupDryRun(this, id, dryRunId, { by: user?.name ?? null, allowCommitted: true });
    if (found.error) throw new ServiceError('BAD_ARGS', found.error === 'OTHER_DOC' ? `dry_run_id ${dryRunId} 는 다른 문서의 결과입니다` : `dry_run_id ${dryRunId} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다) — 저장한 문서는 dry_run_id 없이 읽는다`);
    const entry = found.entry; const version = this._metaView(id)?.version ?? null;
    let bytes = entry.appliedBytes && entry.docVersion === version ? entry.appliedBytes : null;
    if (!bytes) {
      const sim = await this._simulateDryRun(id, entry, user, { wantBytes: true });
      if (!sim.appliedBytes) throw new ServiceError('PREVIEW_FAILED', `dry_run('${entry.id}') 사본을 만들지 못했습니다(${sim.error || '결과 없음'}) — 영수증의 pages·apply_check 를 본다`);
      bytes = sim.appliedBytes;
    }
    return { doc: new HwpxDoc(containerFromBytesSync(Buffer.from(bytes))), entry };
  },

  /**
   * [hwpx-cowork] 2026-12-13 edit 의 문 — 역할 스타일 들이기({op:'styles', import, apply_now:true})와 그 스타일로 쓰는 글 넣기를 한 호출에 낸 경우 들이기를 먼저
   * 저장·반영한 뒤 호출 전체를 이어 낸다(받아 맞추는 길). 새로 넣는 글의 style 은 문서에 이미 있는 스타일이어야 해서, 예전에는 '스타일이 문서에 없습니다'로 호출 전체가
   * 거절돼 들이기만 다시 낸 뒤 또 불렀다 — 문서 틀의 예시 답변(준비 ops + 영역 ops — 요청 내용에 함께 실린다)을 한 번에 낸 호출이 그 꼴이다.
   * 들이기는 본문을 바꾸지 않는 정의 반영이고, 뒤에서 같은 op 가 다시 나가도 '0개(이미 모두 있음)'이라 op 번호가 그대로다.
   * 2026-12-14 dry_run 도 같다(실제 AI 검증: 문서 전체 88 op 를 dry_run 한 번으로 냈다가 글 넣기 43개가 '스타일이 문서에 없습니다'로 거절돼 들이기를 따로 낸 뒤 전체를 다시 보냈다) —
   * apply_now 는 '지금 반영'을 뜻하는 정의 들이기라 dry_run 에서도 그것만 먼저 반영하고 영수증 notes 로 알린다(본문은 그대로, 나머지 op 는 저장하지 않는다).
   * 글 넣기가 쓰는 스타일이 문서에 이미 모두 있으면 먼저 반영하지 않는다(되풀이한 dry_run 마다 빈 들이기 기록을 남기지 않는다). dry_run_id 호출은 그대로 둔다
   */
  async agentEdit(id, input = {}, user, agent) {
    const callT0 = Date.now();   // [hwpx-cowork] 2026-12-21 C0 dry_run 한 호출 전체 한도의 시작
    let pre = null;
    try {
      const ops = input?.ops;
      const box = editTexts(input?.texts); const textsOk = !Array.isArray(ops) || !box.check(box.fill(ops)).length;   // 2026-12-28 글 번호가 어긋난 호출은 아무것도 반영하지 않는다
      if (textsOk && agencySkillOn() && !input?._preStyles && input?.dryRunId == null && Array.isArray(ops) && ops.length > 1) {
        const k = ops.findIndex((o) => o && o.op === 'styles' && o.import && o.apply_now === true && !o.define && !o.update);
        const wanted = new Set();
        if (k >= 0) for (const o of ops) { if (!o || o.op !== 'insert') continue; if (typeof o.style === 'string') wanted.add(o.style); for (const q of Array.isArray(o.paragraphs) ? o.paragraphs : []) if (q && typeof q.style === 'string') wanted.add(q.style); }
        if (wanted.size) {
          const have = await this._read(id, async () => new Set(styleDefinitions((await this._load(id)).doc).map((st) => st.name)));
          const missing = [...wanted].some((name) => !have.has(name) && !have.has(String(name).trim()));
          // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 바로 반영할 권한이 없으면 먼저 들이기는 대기 제안으로 남는다(반영되지 않음): dry_run 이 문서에 실제 제안을 남기지 않게
          // 그때는 먼저 들이기를 하지 않고 예전 길(아래 호출)로 둔다
          const canNow = !input?.dryRun || this._canDirectApply(user, this._metaView(id), agent);
          if (missing && canNow) {
            const first = await this._agentEditCore(id, { ops: [ops[k]], rid: input.rid ?? null, session: input.session ?? null, _preStyles: true }, user, agent);
            const done = !first?.failed?.length ? (first?.saved || []).find((x) => x.status === 'applied') : null;
            if (done) pre = `${input?.dryRun ? 'dry_run 이지만 ' : ''}ops[${k}] 의 스타일 들이기(apply_now — 정의만 들이고 본문은 그대로)를 먼저 반영했다(#${done.pid} — ${(done.labels || []).join(' · ') || '스타일 들여오기'}) — 같은 호출의 글 넣기가 그 스타일을 쓴다`;
          }
        }
      }
    } catch { pre = null; }   // 먼저 반영하지 못하면 예전 길 그대로(그 오류는 아래 호출이 op 번호와 함께 알린다)
    // [hwpx-cowork] 2026-12-25 insert_document 의 attachment_id:'template' = 이 문서의 빈 서식(get_attachment_file 의 'template' 과 같은 것 — 스타일·쪽 설정만 든 빈 문서)을
    // 파일로 받아 올리지 않고 원본으로 쓴다. 새로 쓰는 내용을 쪽 설정이 다른 새 구역(가로 쪽 부록 등)에 두는 길: {new_section:true, fill:[{op:'paper', section:0, …}, {op:'insert'…}, {op:'table'…}]}.
    // 운영 실험 12-24 E4: 두 실행기 모두 같은 호출의 새 문단에 split_section 을 걸다 거절됐고, 파일을 만들 수 있는 Claude Code 만 빈 서식을 받아 고쳐 올려 가로 구역을 냈다
    // (파일을 만들지 못하는 API 길은 부록을 세로 쪽에 둔 채 끝냈다). 엔진 길은 그대로 — 서버가 빈 서식을 요청의 결과 파일로 붙이고 그 첨부 번호로 바꿔 넘긴다(같은 빈 서식은 한 번만 붙는다)
    let templateNote = null;
    try { const t = await this._templateSources(id, input, user, agent); if (t) { input = t.input; templateNote = t.note; } } catch { templateNote = null; }   // 붙이지 못하면 그대로 넘겨 아래 호출이 그 op 의 오류로 알린다
    // [hwpx-cowork] 2026-12-16 이 호출 동안 문단 변화 이력을 붙잡아 둔다(준비한 뒤 저장 단계 사이에 남이 문단을 넣거나 지워도 주소를 옮기게) — 끝나면 놓는다
    const trailKey = `\u0002edit:${randomUUID()}`;
    let out;
    try { out = await this._agentEditCore(id, { ...input, _trailKey: trailKey, _t0: callT0 }, user, agent); }
    finally { this._trailReaders?.get(id)?.delete(this._trailReaderKey(user, trailKey)); }
    if (pre && out && typeof out === 'object') out.notes = [pre, ...(Array.isArray(out.notes) ? out.notes : out.notes ? [out.notes] : [])];
    if (templateNote && out && typeof out === 'object') out.notes = [...(Array.isArray(out.notes) ? out.notes : out.notes ? [out.notes] : []), templateNote];
    return out;
  },

  /**
   * [hwpx-cowork] 2026-12-25 늦은 구역 나눔 묶음(prep.steps 의 late 단계 — server/mcp2/ops.js)을 사본에서 해 본다: 이 요청의 대기 제안과 이 호출의 제안을 [모두 반영] 차례로 반영하고,
   * 그 묶음이 반영되기 직전의 상태(구역 구성·구역별 문단 수)와 이름표(어느 문단 앞에서 나뉘었는지)를 단계에 적는다(step.lateState — 실제 제안과 그 뒤 흉내가 이 값으로 만든다).
   * → 그 op 의 오류 목록 [{ index, error }](없으면 빈 배열). 문서는 바꾸지 않는다
   */
  async _lateStructure(id, prep, { rid = null, author } = {}) {
    const step = prep.steps.find((s) => s.kind === 'structure' && s.late);
    if (!step) return [];
    const at = step.order?.[0] ?? step.indexes[0];
    const bad = (text) => [{ index: at, error: `ops[${at}] split_section: ${text}` }];
    const snap = await this._previewSnap(id);
    if (!snap) return bad("문서가 커서 이 요청의 넣기를 미리 반영해 볼 수 없다 — 넣기를 먼저 저장·반영한 뒤 다음 요청에서 그 문단 주소로 나누거나, {op:'insert_document', after, attachment_id:'template', new_section:true, fill:[…]} 로 새 구역에 넣는다");
    const lim = estimateLimits(this.cfg);
    let sim;
    try { sim = await this._simulateAll(id, { bytes: snap.bytes, meta: snap.meta, rid: rid != null ? Number(rid) : null, pids: [], steps: prep.steps, author, deadline: Date.now() + (Number(lim.checkBudgetMs) > 0 ? Number(lim.checkBudgetMs) : 20000) }); }
    catch (e) { if (!e?.code) throw e; return bad(e.message); }
    const key = step.indexes[0];
    const got = (sim.lates || []).find((x) => x.op === key);
    if (got?.applied && got.state) { step.lateState = { state: got.state, labels: got.labels, ...(got.ops && got.base ? { ops: got.ops, base: got.base } : {}) }; return []; }   // ops·base = 닻(2026-12-25(3) — server/service.js _proposeCore)
    const strip = (s) => String(s ?? '').replace(/^오류\([A-Z_]+\): /, '').replace(/^쪽 구성을 반영하지 못했습니다: /, '');
    const own = (sim.failed || []).find((f) => f.op === key) || (sim.applyFailed || []).find((f) => f.op === key);
    const others = (sim.applyFailed || []).filter((f) => f.op !== key);
    // 앞 제안이 반영되지 않으면 나눌 자리의 문단이 그 사본에 없다 — 그 op 의 까닭을 먼저 알린다(이 묶음의 '먼저 반영' 오류는 사본의 제안 번호라 싣지 않는다)
    if (others.length) return bad(`이 요청의 앞 제안이 반영되지 않아 나눌 문단을 정할 수 없다 — 먼저 고친다: ${others.slice(0, 2).map((f) => `${f.op != null ? `ops[${f.op}]` : `제안 #${f.pid}`} ${strip(f.error).slice(0, 300)}`).join(' · ')}`);
    if (own) return bad(strip(own.error));
    return bad(`이 요청의 넣기를 반영해 보지 못해 나눌 문단을 정할 수 없다(${sim.abort || '반영 흉내가 끝나지 않았다'}) — 잠시 뒤 다시 내거나, {op:'insert_document', after, attachment_id:'template', new_section:true, fill:[…]} 로 새 구역에 넣는다`);
  },

  /** [hwpx-cowork] 2026-12-25 ops 의 insert_document {attachment_id:'template'} → 이 문서의 빈 서식을 요청의 결과 파일로 붙이고 그 첨부 번호로 바꾼 입력 | null(해당 없음) */
  async _templateSources(id, input, user, agent) {
    const ops = input?.ops;
    if (!agencySkillOn() || !Array.isArray(ops) || input.rid == null) return null;
    const hits = ops.flatMap((o, i) => (o && typeof o === 'object' && o.op === 'insert_document' && o.attachment_id === 'template' && o.resource == null ? [i] : []));
    if (!hits.length) return null;
    const f = await this.documentFile(id, 'template', { asSection: true });
    const att = await this.addRequestFile(id, { rid: input.rid, sourceFileId: `template:${f.key}`, name: f.name, bytes: Buffer.from(f.bytes), internal: true }, user, agent);
    const aid = String(att.aid);
    return { input: { ...input, ops: ops.map((o, i) => (hits.includes(i) ? { ...o, attachment_id: aid } : o)) },
      note: { op: hits[0], note: `ops[${hits.join(']·ops[')}] insert_document: attachment_id:'template' = 이 문서의 빈 서식(스타일·쪽 설정만 든 빈 문서)을 첨부 ${aid} 로 붙여 원본으로 썼다 — fill 의 주소는 그 빈 서식의 것(s0/p0 = 구역 정의 문단)` } };
  },

  /** [hwpx-cowork] 2026-12-29 첨부한 한글 문서(HWP 는 올릴 때 바꿔 둔 HWPX) 또는 기관 서식 묶음의 예시 → { doc, entry, label }. 쪽 보기(preview·pages)와 그림 목록(images)이 쓴다 */
  async _attachedHangul(id, aid, user = null) {
    if (user) this.assertDocRead(id, user);
    const entry = (this._metaView(id)?.attachments || []).find((a) => String(a.aid).toLowerCase() === String(aid).toLowerCase());
    if (!entry) throw new ServiceError('NO_ATTACHMENT', `첨부 ${aid} 가 이 문서에 없습니다 — 첨부 목록은 read(view='attachments')`, 404);
    const name = `첨부 ${entry.aid} 「${clip(entry.name, 60)}」`;
    if (/\.skill$/i.test(entry.name || '')) return { doc: (await this.skillResourceDoc(id, entry.aid)).doc, entry, label: `${name} 묶음의 예시 문서` };
    if (!/\.hwpx?$/i.test(entry.name || '')) throw new ServiceError('BAD_ARGS', `${name}은 한글 문서(HWP·HWPX)가 아니라 쪽이 없다 — 내용은 read(view='attachment', id='${entry.aid}')`);
    return { doc: (await loadAgencyAttachment(this, id, entry.aid)).doc, entry, label: name };
  },

  async _agentEditCore(id, { ops, texts = null, dryRunId = null, patch = null, rid = null, dryRun = false, done = null, session = null, bundle = null, _fromSkillEdit = false, _preStyles = false, _trailKey = null, _t0 = null } = {}, user, agent) {
    // [hwpx-cowork] 2026-12-10 dry_run 결과 기억·그대로 저장·부분 수정(patch):
    // 최상위 호출에서 dry_run_id(+ patch)를 풀어 ops 를 준비하고, dry_run 이나 저장 전 실패 때는 dry_run_id 를 영수증에 싣는다.
    let sourceDryEntry = null; let committedRedo = null;
    // [hwpx-cowork] 2026-12-22 from = 이번 ops 마다 { op: 그 dry_run 의 op 차례 | null, given }(dry_run_id 로 낸 호출), readV = 이 AI 가 읽은 판 — 저장해 둔 op 의 주소는 그 op 를 쓸 때 읽은 판에서 옮긴다
    let from = null; const readV = this._readerVersion(id, user, session);
    const basisOf = (i) => (from?.[i]?.op != null && !from[i].given ? sourceDryEntry?.readAts?.[from[i].op] : null) ?? readV;
    // 이미 저장한 dry_run 을 고쳐 다시 내는 것이면 그 처음 dry_run 과의 이음(미리 해 본 번호를 거쳐 저장해도 이어진다)
    const redoLink = () => { const base = committedRedo ? { id: sourceDryEntry.id, pulls: committedRedo.withdraw } : sourceDryEntry?.redo; return base ? { id: base.id, pulls: base.pulls, from: ops.map((_, i) => { const k = from?.[i]?.op; return k == null ? null : committedRedo ? k : sourceDryEntry.redo.from[k] ?? null; }) } : null; };
    let versionNote = null;
    let currentDocVersion = null;
    const hasOps = ops !== undefined;
    const hasDryId = dryRunId != null && String(dryRunId).trim() !== '';
    const hasPatch = patch !== undefined && patch !== null;
    // [hwpx-cowork] 2026-12-28 글 칸 texts(server/mcp2/edit-texts.js): patch 는 합치기 전에, 합친 ops 는 아래에서 한 번 더 푼다(앞 호출에서 번호가 비어 남은 {t:n} 도 이번 texts 로 채워진다)
    const textBox = editTexts(texts); let textErrors = [];
    if (hasPatch) patch = textBox.fillPatch(patch);
    // [hwpx-cowork] 2026-12-11 오류 자리: patch 가 op 를 더하거나 뺐으면 failed 의 ops 번호는 patch 를 적용한 뒤의 차례다(원래 dry_run 의 번호가 아니다)
    let renumbered = false;
    let mergeLoss = [];   // [hwpx-cowork] 2026-12-11 레인 W: patch 의 merge 가 통째로 바꾼 객체 키(dry-run-store.js applyDryRunPatch 의 lost)
    const rawNothing = (errors, { drId = null, note = null } = {}) => ({
      saved: [],
      ...(drId ? { dry_run_id: drId } : {}),
      failed: dedupeSigs(errors.map((e) => ({ op: e.index, error: e.error }))),
      note: note ?? (drId ? `저장하지 못할 op 가 있어 아무것도 저장하지 않았습니다 — failed 의 op 만 고쳐 edit({dry_run_id:'${drId}', patch:[…]}) 또는 ops 전체를 다시 내세요${renumbered ? `(failed 의 ops 번호는 patch 를 적용한 뒤의 차례 — 이 dry_run_id('${drId}')의 ops 번호다)` : ''}` : NOT_SAVED),
    });

    // [hwpx-cowork] 2026-12-13 ops 없이 done 만(빈 ops·ops 생략) = 쓰기 없이 완료 — finish(summary) 와 같은 길(실험 5건 e2-cc·e5-cx·e5-cc·e3pdf-cx·e3pdf-cc:
    // 완료를 한 번 미룬 영수증의 '같은 done 을 다시 주면 완료'를 보고 edit({done}) 만 다시 냈다가 'ops 가 비었습니다'를 받고 finish 를 따로 불렀다).
    // 이미 저장한 dry_run_id 에 done 만 다시 준 것(patch 없이)도 같은 뜻이다 — 아래 COMMITTED 갈래
    const doneOnly = !_fromSkillEdit && !dryRun && !hasPatch && !textBox.given && done != null && String(done).trim() !== '' && rid != null && (!hasOps || (Array.isArray(ops) && !ops.length));
    const finishInstead = async (why) => ({ ...(await this.agentFinish(id, rid, { summary: String(done), session }, user, agent)), done_note: why });
    if (doneOnly && !hasDryId) return finishInstead('ops 가 없어 done 을 finish(summary) 로 받았습니다');
    if (!_fromSkillEdit) {
      if (hasOps && hasDryId) return rawNothing([{ index: 0, error: 'ops 와 dry_run_id 는 함께 쓰지 않습니다 — dry_run 결과를 그대로 저장하거나 일부만 고치려면 dry_run_id(+ patch), 처음부터 다시 내려면 ops 만 주세요' }]);
      if (hasPatch && !hasDryId) return rawNothing([{ index: 0, error: 'patch 는 dry_run_id 와 함께 씁니다' }]);
      if (!hasOps && !hasDryId) return rawNothing([{ index: 0, error: 'ops 또는 dry_run_id 가 필요합니다' }]);
      if (hasDryId) {
        this.assertDocRead(id, user);
        try { currentDocVersion = this._metaView(id)?.version ?? null; } catch { currentDocVersion = null; }
        let found = lookupDryRun(this, id, dryRunId, { rid, by: user?.name ?? null });
        if (found.error === 'COMMITTED' && doneOnly) return finishInstead(`dry_run_id ${dryRunId} 는 이미 저장했다 — done 을 finish(summary) 로 받았습니다`);
        // [hwpx-cowork] 2026-12-13 이미 저장한 dry_run 에 patch = 그 저장이 만든 대기 제안을 거두고 고친 op 로 다시 낸다(실험 e5-cc — 저장 뒤 미리보기를 보고 같은 dry_run 에
        // patch 를 냈다가 COMMITTED 를 받아 ops 전체를 다시 썼고, 그 길에서 다른 오류가 났다). 중복 저장 방지는 거두기로 지킨다 — 반영·거절된 것은 그대로 두고 영수증에 적는다
        if (found.error === 'COMMITTED' && hasPatch) {
          const again = lookupDryRun(this, id, dryRunId, { rid, by: user?.name ?? null, allowCommitted: true });
          if (again.entry) {
            committedRedo = redoPlan(again.entry, this._metaView(id)?.proposals, patchTouches(patch));   // [hwpx-cowork] 2026-12-22 { withdraw, drop, settled } | { error }
            found = again;
          }
        }
        if (found.error) {
          const msg = found.error === 'OTHER_DOC' ? `dry_run_id ${dryRunId} 는 다른 문서의 결과입니다 — 이 문서에서 ops 를 다시 내세요`
            : found.error === 'OTHER_REQUEST' ? `dry_run_id ${dryRunId} 는 다른 요청의 결과입니다 — 이 요청에서 ops 를 다시 내세요`
              : found.error === 'COMMITTED' ? `dry_run_id ${dryRunId} 는 이미 저장했습니다(중복 저장 방지) — 일부 제안만 바꾸려면 그 pid 만 withdraw 하고 바뀐 op 만 내세요`
                : `dry_run_id ${dryRunId} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다) — ops 전체를 다시 내세요`;
          return rawNothing([{ index: 0, error: msg }]);
        }
        sourceDryEntry = found.entry;
        ops = structuredClone(sourceDryEntry.ops); from = ops.map((_, i) => ({ op: i, given: false }));
        if (bundle == null && sourceDryEntry.bundle != null) bundle = sourceDryEntry.bundle;
        if (hasPatch) {
          const patched = applyDryRunPatch(ops, patch);
          if (patched.errors?.length) {
            return rawNothing(patched.errors, { drId: sourceDryEntry.id, note: `patch 를 적용하지 못했습니다 — 원본 dry_run_id('${sourceDryEntry.id}')는 그대로 남아 있으니 patch 를 고치거나 ops 전체를 다시 내세요` });
          }
          renumbered = patched.ops.length !== sourceDryEntry.ops.length || patch.some((p) => p && typeof p === 'object' && (p.op === undefined || (p.remove === true && p.paragraph === undefined && p.paragraphs === undefined && p.row === undefined && p.rows === undefined)));
          ops = patched.ops; from = patched.from;
          mergeLoss = patched.lost || [];
          if (committedRedo) {
            const kept = (why) => rawNothing([why], { drId: sourceDryEntry.id, note: '아무것도 바꾸지 않았습니다 — 저장해 둔 제안은 그대로입니다' });
            if (committedRedo.error) { const at = Math.max(0, patch.findIndex((x) => x?.op === committedRedo.error.op)); return kept({ index: at, error: `patch[${at}]: ${committedRedo.error.text}` }); }
            // 사람이 그 사이 정한 op·이미 적은 메모·스스로 거둔 op 는 다시 내지 않는다(dry-run-store.js redoPlan)
            const stay = ops.map((_, k) => from[k].op == null || !committedRedo.drop.has(from[k].op));
            if (stay.includes(false)) { ops = ops.filter((_, k) => stay[k]); from = from.filter((_, k) => stay[k]); renumbered = true; }
            if (!ops.length) return kept({ index: 0, error: 'patch: 그 저장의 제안이 모두 정해져 다시 낼 op 가 없습니다 — 고칠 것은 지금 문서를 읽고 ops 로 내세요' });
            // 거두기는 op 하나로 맨 뒤에 붙인다(prepareOps 가 거두기를 맨 앞 단계로 옮긴다 — 모델이 준 op 번호는 그대로). 모델이 이미 거두기에 넣은 번호는 다시 넣지 않는다
            const listed = new Set(ops.filter((o) => o?.op === 'withdraw').flatMap((o) => (o.all ? [...committedRedo.withdraw] : (o.pids || []))));
            const add = committedRedo.withdraw.filter((x) => !listed.has(x));
            if (add.length) { ops = [...ops, { op: 'withdraw', pids: add }]; from = [...from, { op: null, given: true }]; }
          }
        }
        if (sourceDryEntry.docVersion != null && currentDocVersion != null && sourceDryEntry.docVersion !== currentDocVersion) {
          versionNote = `참고: dry_run 당시(v${sourceDryEntry.docVersion})보다 문서가 v${currentDocVersion} 으로 바뀌어 현재 문서 기준으로 다시 검사했습니다`;
        }
      } else {
        try { currentDocVersion = this._metaView(id)?.version ?? null; } catch { currentDocVersion = null; }
      }
    }

    if (!_fromSkillEdit && Array.isArray(ops)) {
      ops = textBox.fill(ops); textErrors = textBox.check(ops);
      if (sourceDryEntry && !hasPatch && textBox.given) fillDryRunOps(this, sourceDryEntry.id, ops);   // 채운 글을 기억에도 — 뒤의 patch 가 이 번호에서 이어진다
    }
    // [hwpx-cowork] 2026-12-25(2) 저장해 둔 dry_run 을 patch 로 고치며 넣은 insert_document {attachment_id:'template'} 도 같은 길로 푼다 — agentEdit 의 풀기(_templateSources)는 직접 낸 ops 만 본다.
    // 2차 운영 실험 E4 두 건: 구역 나눔 거절 글을 보고 patch 의 set 으로 이 op 를 냈다가 NO_ATTACHMENT 를 받았다(Claude Code 는 빈 서식을 받아 올려 풀었고, 서버 AI 는 ops 전체를 다시 냈다).
    // patch 가 어떤 꼴(set·add·merge)이었든 다 합친 ops 를 본다. 고친 ops 가 새 dry_run 에 기억되므로 뒤 호출은 첨부 번호를 그대로 쓴다
    let lateTemplateNote = null;
    if (!_fromSkillEdit && hasDryId && Array.isArray(ops)) {
      try { const t = await this._templateSources(id, { ops, rid }, user, agent); if (t) { ops = t.input.ops; lateTemplateNote = t.note; } } catch { lateTemplateNote = null; }   // 붙이지 못하면 그대로 — 아래 검사가 그 op 의 오류로 알린다
    }

    // 기억할 후보 ops(preview_figure 치환 뒤에는 치환본으로 갱신). 최상위 호출에서만 dry_run_id 를 발급한다
    let memorableOps = !_fromSkillEdit && Array.isArray(ops) && ops.length ? ops : null;
    const issueDryRunId = () => {
      if (_fromSkillEdit || !memorableOps) return null;
      if (sourceDryEntry && !hasPatch) return sourceDryEntry.id;
      return rememberDryRun(this, id, { rid, by: user?.name ?? null, ops: memorableOps, bundle: bundle ?? null, docVersion: currentDocVersion, readAts: memorableOps.map((_, i) => { const v = basisOf(i); return this._trailKnows(id, v) ? v : currentDocVersion; }), redo: redoLink() });
    };
    // [hwpx-cowork] 2026-12-09 같은 꼴 설명(' — 꼴: …', op 마다 수백~1천 자)은 한 응답에 한 번만 싣는다 — 운영 실측: 같은 오류 3건에 꼴 설명이 세 번 실려 응답이 3천 자였다
    const withLoss = (errors) => (mergeLoss.length && !renumbered ? errors.map((e) => { const l = mergeLoss.filter((x) => x.op === e.index); return l.length ? { ...e, error: `${e.error} (${l.map(mergeLossText).join(' · ')})` } : e; }) : errors);
    const nothing = (errors) => rawNothing(withLoss(errors), { drId: issueDryRunId() });
    if (textErrors.length) return nothing(textErrors);
    // 빈 ops(2026-11-17 작업 Q — REPORT-G3.md: Z01 의 첫 edit 가 쪽 수만 보려는 ops:[] dry_run 이라 꼴 오류로 응답 한 번을 버렸다):
    // dry_run 이면 쪽 수 어림만(지금 문서·이 요청의 대기 제안을 모두 반영하면), 아니면 오류
    if (Array.isArray(ops) && !ops.length) {
      if (!dryRun) return nothing([{ index: 0, error: 'ops 가 비었습니다 — 쪽 수만 보려면 dry_run:true' }]);
      this.assertDocRead(id, user);
      // 2026-11-20 §19: 글 범위 반영 검사·긴 한도·apply_check
      const check = await this._read(id, async () => { const { doc, meta } = await this._load(id); return this._textApplyCheck(doc, meta, rid, []); });
      const pages = await this.agentEstimate(id, { rid, author: this.authorName(user, agent), check: true });
      return this._withApplyCheck({ dry_run: true, checked: 0, pages }, check, pages, (list) => this._gridOrderHints(id, rid, list));
    }
    // [hwpx-cowork] 2026-12-07 그림 미리보기 id: {op:'figure', preview:'pv…'} 를 미리 본 svg 로 바꾼다 — 뒤 길(본문·칸 안 그림·흉내·쪽 어림·반영 검사)은 svg 를 받은 것과 같다.
    // 모르는·만료·다른 문서의 id 면 이 호출 전체를 저장하지 않는다
    if (Array.isArray(ops) && ops.some(isPreviewFigure)) {
      const r = resolveFigurePreviews(this, id, ops, user);
      if (r.errors.length) return nothing(r.errors);
      ops = r.ops;
      if (!_fromSkillEdit) memorableOps = ops;
    }
    // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험 — server/agency-skill.js): skill_save·skill_update 는 문서를 고치지 않고 skill 을 저장한다
    if (bundle != null && bundle !== 'format') return nothing([{ index: 0, error: `bundle 은 'format' 만 받습니다: ${String(bundle).slice(0, 20)}` }]);
    if (!_fromSkillEdit && agencySkillOn() && Array.isArray(ops) && ops.some((o) => SKILL_OPS.includes(o?.op))) {
      const out = await this._agentSkillEdit(id, { ops, rid, dryRun, done, session, bundle }, user, agent);
      // [hwpx-cowork] 2026-12-11 거절된 skill 호출(실험 r05·r07·r08)의 dry_run_id 는 '그대로 다시 쓸 번호'가 아니라 patch 로 failed op 만 고쳐 저장하는 번호다 —
      // 다른 op 와 같은 길(r07 은 이 id 와 patch 로 고쳐 저장했다). 그대로 저장하면 같은 거절이 되풀이되므로 글에 고치는 길만 싣는다. 일부가 이미 저장된 호출은 예전처럼 id 없음(같은 skill 두 벌)
      const fixLine = (drId) => `failed 의 op 만 고쳐 저장: edit({dry_run_id:'${drId}', patch:[{op:<ops 번호>, merge:{…}}], done:'요약'}) — patch 없이 저장하면 같은 거절이 된다.`;
      if (dryRun) {
        const drId = issueDryRunId();
        if (drId && out.failed?.length) return { ...out, dry_run_id: drId, note: `${out.note ? `${out.note} ` : ''}${fixLine(drId)}` };
        if (drId) return { ...out, dry_run_id: drId, note: `${out.note ? `${out.note} ` : ''}그대로 저장: edit({dry_run_id:'${drId}', done:'요약'}), 일부 수정: edit({dry_run_id:'${drId}', patch:[…]}).` };
      } else if (out.failed?.length && !out.saved?.length && !out.skills?.some((x) => x.saved)) {
        const drId = issueDryRunId();
        if (drId) return { ...out, dry_run_id: drId, note: `${out.note ? `${out.note} ` : ''}${fixLine(drId)}` };
      } else if (!out.failed?.length && sourceDryEntry) {
        // [hwpx-cowork] 2026-12-14 평가 뒤 고침(B13) — 같은 호출에 든 문서 제안 번호도 적는다(다시 흉내 낼 때 빼려고)
        markDryRunCommitted(this, sourceDryEntry.id, (out.saved || []).map((x) => x?.pid).filter(Number.isInteger));
      }
      return out;
    }
    const parsed = parseOps(ops, { skip: _fromSkillEdit ? SKILL_OPS : null });
    if (parsed.errors.length) return nothing(hasPatch && sourceDryEntry ? wrongOpHint(parsed.errors, ops) : parsed.errors);
    // [hwpx-cowork] 2026-12-16 문단 변화 이력(사용자 지시 — '서버는 문단 변화 이력을 확인하고 적용, 누가 문단을 넣거나 지워도 지장이 없어야'):
    // 이 AI 가 task·read 로 본 판의 주소를 지금 주소로 옮긴다. 그 뒤 지워진 문단을 가리키는 op 는 그 op 의 오류(엉뚱한 이웃 문단을 고치지 않는다)
    const trailNotes = [];
    let trailBasis = null;
    if (_trailKey) {
      const v0 = this._metaView(id).version;
      await this._noteReader(id, user, _trailKey, v0, v0);
      trailBasis = this._readerVersion(id, user, _trailKey);
      const meta0 = this._metaView(id);
      if (trailBasis != null && parsed.ok.some((x) => { const v = basisOf(x.index); return v != null && v !== meta0.version; })) {
        const errs = this._trailRemapBy(meta0, basisOf, parsed.ok, trailNotes, '읽은 뒤');
        if (errs.length) return nothing(errs);
        trailBasis = meta0.version;
      }
    }
    // 문서 대화의 모드(2026-11-29 — server/chat.js): 질문 = 문서를 고치지 않는다, 검토 = 의견 메모만
    if (rid != null) {
      let mode = null;
      try { mode = this._req(this._metaView(id), rid)?.chat?.mode || null; } catch { mode = null; }
      if (mode === 'ask') return nothing([{ index: 0, error: CHAT_ASK_BLOCK }]);
      if (mode === 'review') {
        const bad = parsed.ok.find((x) => x.name !== 'memo');
        if (bad) return nothing([{ index: bad.index, error: `ops[${bad.index}] ${bad.name}: ${CHAT_REVIEW_BLOCK}` }]);
      }
    }
    // [hwpx-cowork] 2026-12-18 역할 스타일 ↔ 지정 skill 의 작성 관례 역할(앞뒤 빈 문단·새 쪽은 문서를 읽은 뒤 아래 _read 안 layoutWritingOps)
    let writing = null;
    if (agencySkillOn()) {
      const stale = await this._agencyEditSources(id, parsed.ok, user, !dryRun);
      if (stale.length) return nothing(stale);
      this._styleImportDefaults(id, parsed.ok, user);
      { const bad = parsed.ok.filter((x) => x.missingImportSource);
        if (bad.length) return nothing(bad.map((x) => ({ index: x.index, error:
          `ops[${x.index}] styles: import 에 attachment_id 가 필요합니다 — 이 문서에는 지정된 기관 서식이 없어 생략할 수 없다(첨부 aid 는 read(view='attachments'), 문서에 서식을 지정하려면 skill_assign)` }))); }
      writing = await resolveWritingOps(this, id, parsed.ok, user, { assignedAid: () => this.chat?.assignedSkillAid?.(id) ?? null });
      if (writing.errors.length) return nothing(writing.errors);
    }
    const author = this.authorName(user, agent);
    // [hwpx-cowork] 2026-12-04 스타일 빌려쓰기(사용자 원칙 — 기관 서식 skill 이 이 요청·문서에 쓰일 때만): style 위에 따로 적은 서식은 그대로 반영하고 영수증에 참고로만 알린다(server/mcp2/ops.js borrowStyles — 서버가 빼지 않는다, 사용자 지시)
    const borrow = agencySkillOn() && await this._borrowActive(id, rid, parsed.ok);
    // [hwpx-cowork] 2026-12-10 새 표·그림 기본값의 차례 ① 지정된 기관 서식의 관찰 ② 문서의 다수 ③ 표준서식(server/object-defaults.js)
    const objectSkill = agencySkillOn() && parsed.ok.some((x) => x.name === 'table' || x.name === 'figure') ? await skillObjectDefaults(this, id, user, { assignedAid: () => this.chat?.assignedSkillAid?.(id) ?? null, skillName: () => this.chat?.docAgencySkill?.(id, user)?.skill?.name }) : null;
    const prep = await this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      // [hwpx-cowork] 2026-12-16 위에서 옮긴 판과 지금 판이 다르면(그 사이 남의 저장) 한 번 더 옮긴다
      if (trailBasis != null && meta.version !== trailBasis) {
        const errs = this._trailRemapOps(meta, trailBasis, parsed.ok, trailNotes, '준비하는 동안');
        if (errs.length) return { errors: errs, steps: [], notes: [] };
      }
      if (trailBasis != null) trailBasis = meta.version;
      let borrowNotes = [];
      if (borrow) {
        const styleNames = new Set(doc.formattingCatalog().styles.map((s) => s.name));
        // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 넷 이상이면 한 줄로(groupBorrowNotes)
        borrowNotes = groupBorrowNotes(borrowStyles(parsed.ok, { hasStyle: (n) => styleNames.has(n) }).notes);
      }
      // 빌려쓰기 알림을 센 뒤에 빈 문단(글자 크기·줄 간격을 준)을 더한다 — 서버가 더한 서식이 'AI 가 따로 적은 서식' 알림에 섞이지 않게
      // [hwpx-cowork] 2026-12-18 역할 스타일로 넣은 새 문단의 새 쪽·앞뒤 빈 줄을 서버가 맞춘다(writing:{role} 을 없앴다 — server/agency-writing.js resolveWritingOps)
      let spacingNotes = [...(writing?.legacy || [])];
      const incoming = this._incomingStyles(id, meta, parsed.ok);   // 이 호출의 styles import 가 들일 이름(아래 prepareOps 도 쓴다)
      if (writing?.check) {
        const names = new Set([...doc.formattingCatalog().styles, ...incoming.styles].map((s) => s.name));
        spacingNotes.push(...this._engine(() => layoutWritingOps(doc, parsed.ok, writing, { hasStyle: (n) => names.has(n) })));
      }
      const objectNotes = parsed.ok.some((x) => x.name === 'table' || x.name === 'figure') ? this._engine(() => objectDefaultsOps(doc, parsed.ok, { skill: objectSkill, ...objectContext(doc, meta, rid, parsed.ok) })) : [];
      // 이 요청이 앞선 호출에서 낸, 아직 대기 중인 objects_to_body 제안 — 같은 문단의 개체 지우기를 뒤에 따로 제안하지 않게 prepareOps 에 알린다
      const earlier = rid == null ? [] : meta.proposals.filter((p) => p.rid === Number(rid) && p.type === 'page_layout' && p.status === 'pending')
        .flatMap((p) => (p.pageLayout?.ops || []).filter((op) => op.op === 'objects_to_body').map((op) => ({ pid: p.pid, at: op.at })));
      const out = this._engine(() => prepareOps(doc, parsed.ok, { earlier, textRanges: true, incomingStyles: incoming.styles, pendingStyles: this._pendingStyles(id, doc, meta, rid, author), pending: meta.proposals.filter((p) => p.status === 'pending').length }));   // [hwpx-cowork] 2026-12-19 L1 pending — 영역 표지의 쪽 설정은 대기 제안이 없는 빈 문서에서만
      out.errors.push(...incoming.errors);   // 들여올 원본을 못 읽었으면 그 styles op 의 오류로(같은 호출의 format 이 '스타일이 없습니다'로만 실패하지 않게)
      if (trailNotes.length) out.notes.push(...trailNotes);
      if (borrowNotes.length) out.notes.push(...borrowNotes);
      if (spacingNotes.length) out.notes.push(...spacingNotes);
      if (objectNotes.length) out.notes.push(...objectNotes);
      // [2026-12-09 지침 구조 §35] 금지문 대신 서버가 알린다: 대상 밖 수정·바뀐 수치·지우고 같은 글로 다시 넣은 문단(저장은 막지 않는다 — server/mcp2/edit-review.js)
      { let target = null; if (rid != null) { try { target = this._req(meta, rid)?.target || null; } catch { target = null; } }
        // [hwpx-cowork] 2026-12-19 L10 sourceDoc = insert_document 의 skill 묶음 예시(마스터 캐시의 읽기 전용 문서) — fill 의 통째 바꾸기가 없애는 글자 모양 조각을 센다(edit-review.js wholeEmphasis)
        out.notes.push(...reviewNotes(doc, parsed.ok, { target, sourceDoc: (op) => (op?.resource ? this._layoutDocument({ id, meta }, String(op.attachment_id), op, { readOnly: true }) : null) })); }
      // 거두기 대상(같은 요청·같은 작성자·대기 — server/proposal-withdraw.js)과 메모·답글을 붙일 자리는 저장 전에 본다(만들기 흉내는 메모를 만들지 않는다)
      for (const s of out.steps) {
        if (s.kind === 'withdraw') {
          const at = s.indexes[0];
          // [hwpx-cowork] 2026-12-22 요청 없는 저장을 patch 로 다시 내면 그 저장이 만든 제안만 거둔다(서버가 붙인 거두기 — 예전에는 여기서 거절돼 요청 없는 저장은 patch 로 고칠 수 없었다)
          if (rid == null && !(redoLink() && !s.all && s.pids.every((x) => redoLink().pulls.includes(x)))) { out.errors.push({ index: at, error: `ops[${at}] withdraw: request_id 와 함께 씁니다(그 요청에서 낸 제안만 거둔다)` }); continue; }
          const t = this._withdrawTargets(meta, rid, author, s);
          if (t.errors.length) out.errors.push({ index: at, error: `ops[${at}] withdraw: ${t.errors.join(' · ')}` }); else s.targets = t.pids;
        } else if (s.kind === 'memo') {
          try { this._range(doc, s.input.ref, { find: s.input.find, occurrence: s.input.occurrence }); } catch (e) { if (!e?.code) throw e; out.errors.push({ index: s.index, error: `ops[${s.index}] memo: ${e.message}` }); }
        } else if (s.kind === 'reply' && !doc.memos().some((m) => m.id === s.input.memoId)) out.errors.push({ index: s.index, error: `ops[${s.index}] memo: 답글을 달 메모가 없습니다: ${s.input.memoId} — ${(() => { const ids = doc.memos().map((m) => m.id); return ids.length ? `문서의 메모 id: ${someOf(ids, 8)}` : '문서에 메모가 없습니다'; })()}(read view='memos' 의 id)` });   // [hwpx-cowork] 2026-12-11 오류 자리
      }
      // 글 범위 반영 검사(2026-11-20 §19): 이 요청의 앞선 대기 제안과 이번 바꿈이 [모두 반영]에서 겹치는가 — 겹치면 이번 호출을 저장하지 않는다(뒤 것이 STALE)
      const wd = out.steps.find((s) => s.kind === 'withdraw');
      out.check = this._textApplyCheck(doc, meta, rid, out.steps, new Set(wd?.targets || []));
      for (const c of out.check?.newConflicts || []) out.errors.push({ index: c.op, error: `ops[${c.op}] replace: ${c.ref} 의 「${shortText(c.find)}」 는 이 요청이 앞서 낸 대기 제안 #${c.pid} 와 같은 글을 고칩니다 — [모두 반영]에서 뒤 것이 실패합니다. 같은 호출에 withdraw(pids:[${c.pid}])를 넣고 한 op 로 합쳐 내세요` });
      out.errors.sort((a, b) => a.index - b.index);
      // [hwpx-cowork] 2026-12-09 이 호출의 칸·글상자 문단 주소가 기대는 번호표(메모를 뺀 차례) — 저장 단계 사이에서 메모가 생기면 다시 맞춘다(server/mcp2/nested-refs.js)
      { const hosts = nestedHosts(out.steps); if (hosts.size) out.nested = nestedSnapshot(doc, hosts); }
      return out;
    });
    if (prep.errors.length) return nothing(prep.errors);
    // [hwpx-cowork] 2026-12-03 기관 서식 skill: 표 꼴 이름(look:{attachment_id, name})·skill 그림(image)을 묶음에서 푼다(저장·미리 해 보기 전에)
    if (agencySkillOn()) { const unresolved = await this._resolveSkillRefs(id, prep.steps, prep.notes); if (unresolved.length) return nothing(unresolved); }
    // [hwpx-cowork] 2026-12-25 늦은 구역 나눔(이 요청이 넣는 문단 앞의 split_section — ops.js): 앞 제안들과 이 호출을 사본에 반영해 보고 그 묶음이 기대는 상태와 이름표를 적는다.
    // 넣기를 모두 반영해도 없는 주소·앞 op 가 반영되지 않는 호출은 여기서 그 op 의 오류로 알린다(아무것도 저장하지 않는다)
    { const lateErrors = await this._lateStructure(id, prep, { rid, author }); if (lateErrors.length) return nothing(lateErrors); }
    const sums = prep.summaries || [];
    const wstep = prep.steps.find((s) => s.kind === 'withdraw');
    // [hwpx-cowork] 2026-12-10 서식 묶음(bundle:'format' — server/format-bundle.js): 이 호출의 제안을 묶음 하나로(반영·거절·되돌리기 한 번).
    // 비교안(여럿 중 고르기)은 묶음째 반영과 맞지 않는다. 바로 반영(apply_now)은 묶음과 함께 반영한다
    if (bundle) {
      const alt = prep.steps.find((s) => s.kind === 'alternatives');
      if (alt) return nothing([{ index: alt.index, error: `ops[${alt.index}] alternatives: 서식 묶음(bundle:'format')은 묶음째 반영한다 — 비교안은 bundle 없는 호출로 낸다` }]);
      let held = false;
      for (const st of prep.steps) {
        if (st.kind === 'proposals') for (const x of st.items) if (x.input?.applyNow) { x.input = { ...x.input }; delete x.input.applyNow; held = true; }
        if (st.kind === 'structure') st.ops = st.ops.map((o) => { if (!o.apply_now) return o; held = true; const { apply_now, ...r } = o; return r; });
      }
      if (held) prep.notes.push('apply_now 는 서식 묶음과 함께 반영됩니다(묶음 반영 때)');
    }
    if (versionNote) prep.notes.push(versionNote);
    if (lateTemplateNote) prep.notes.push(lateTemplateNote);
    if (committedRedo) prep.notes.push(`dry_run_id ${sourceDryEntry.id} 는 이미 저장했다 — 그 저장의 대기 제안${committedRedo.withdraw.length ? ` #${committedRedo.withdraw.join('·#')} 을 거두고` : ''} patch 한 op 로 다시 냈다${committedRedo.settled.length ? `(그 사이 반영·거절된 #${committedRedo.settled.join('·#')} 는 그대로 두고 그 op 는 다시 내지 않았다)` : ''}${committedRedo.drop.size ? ' — 영수증의 op 번호는 다시 낸 것만 센 차례' : ''}`);
    for (const x of mergeLoss) prep.notes.push(renumbered ? `참고(patch): ${mergeLossText(x)}` : { op: x.op, note: `ops[${x.op}] 참고(patch): ${mergeLossText(x)}` });
    if (dryRun) {
      const drId = issueDryRunId();
      const opIndex = drId ? opIndexLine(parsed.ok, ops) : null;
      const out = { dry_run: true, ...(drId ? { dry_run_id: drId } : {}), checked: parsed.ok.length, ...(opIndex ? { op_index: opIndex } : {}), note: '저장하지 않았습니다. 글·주소 검사는 통과했습니다(제안이 실제로 만들어지는지는 저장할 때 확인됩니다).', ...(prep.notes.length ? { notes: prep.notes } : {}), ...(prep.previews?.length ? { preview: prep.previews } : {}) };   // preview: 문단 지우기·옮기기의 대상·결과 차례(2026-11-17 server/mcp2/ops.js)
      if (sums.length) out.replace_all = sums;
      if (wstep) out.withdraw = { pids: pidRanges(wstep.targets) || null, count: wstep.targets.length };
      const sts = prep.steps.filter((s) => s.kind === 'structure' && !s.late);   // [hwpx-cowork] 2026-12-22 스타일 정의만 뗀 앞 단계(lead)가 있으면 함께(ops.js)
      if (sts.length) out.structure = { ops: opList(sts.flatMap((s) => s.indexes).sort((a, b) => a - b)), ...(await this.agentPreviewStructure(id, sts.flatMap((s) => s.ops), author, null, { rid })) };
      // [hwpx-cowork] 2026-12-25 늦은 구역 나눔 묶음은 지금 문서에 해 볼 수 없다(그 문단이 아직 없다) — 위 _lateStructure 가 사본에서 해 본 이름표(어느 문단 앞에서 나뉘는지)를 싣는다
      { const lateSt = prep.steps.find((s) => s.kind === 'structure' && s.late);
        if (lateSt) out.structure = { ...(out.structure || {}), ops: opList([...sts.flatMap((s) => s.indexes), ...lateSt.indexes].sort((a, b) => a - b)), labels: [...(out.structure?.labels || []), ...(lateSt.lateState?.labels || [])] }; }
      // 2026-11-17(§10.4 나-7·나-9): 사본에서 제안을 만들고 이 요청의 앞선 대기 제안과 함께 반영해 본다 — 저장해도 실패할 op(failed)·반영에서 실패할 제안·쪽 수.
      // 한도를 넘으면 made 가 없고 예전 안내 글 그대로(server/page-estimate.js)
      // check: 모델이 일부러 묻는 검사라 긴 한도(server/page-estimate.js checkBudgetMs). 바꿈만이면 반영 충돌은 글 범위 검사가 끝까지 봤다 — 흉내는 쪽 수 몫
      // [hwpx-cowork] 2026-12-21 C0 dry_run 한 호출 전체의 한도(server/page-estimate.js dryTotalMs — 감시·실행기 도구 한도 120초보다 짧게): 넘으면 그때까지의 결과 + 확인 못 한 op
      const dryLim = estimateLimits(this.cfg);
      const until = (_t0 ?? Date.now()) + (Number(dryLim.dryTotalMs) > 0 ? Number(dryLim.dryTotalMs) : 90000);
      const est = await this.agentEstimate(id, { rid, steps: prep.steps, author, check: !!prep.check, formatCheck: true, keepBytes: !!drId, rawOps: drId ? memorableOps : null, dryRunId: drId, until, viewer: user?.name ?? null, readAt: readV });   // [hwpx-cowork] 2026-12-11 rawOps·dryRunId: 새로 생긴 거의 빈 쪽의 고치는 안(patch)
      const stopped = est.pages?.stopped;
      if (drId) {
        attachDryRunArtifacts(this, drId, {
          appliedBytes: est.pages?.applied_bytes || null,
          formatCheck: est.pages?.format_check || null,
          pages: { now: est.pages?.now ?? null, ...(est.pages?.all_applied != null ? { all_applied: est.pages.all_applied } : {}), basis: est.pages?.basis ?? null },
          applied: est.made ?? null,
          applyFailed: est.pages?.apply_failed || [],
          // [hwpx-cowork] 2026-12-12 저장 때 같은 상태면 이 흉내 결과를 다시 쓴다(server/page-estimate.js _reusedEstimate — 서식 묶음은 저장 전 검사가 따로라 빼 둔다)
          reuse: est.reuse && !bundle && !est.pages?.skipped && !est.pages?.stopped ? { ...est.reuse, author, readAt: readV, pages: structuredClone(est.pages), fixPlan: est.pages?.fixPlan ?? null } : null,
          fixPlan: est.pages?.fixPlan ?? null,   // [hwpx-cowork] 2026-12-22 서식 점검의 확인된 고침(server/check-fix.js)
          // [hwpx-cowork] 2026-12-21 P3 흉내가 멈췄으면 그 판·까닭·한도를 적는다 — 같은 판의 사본 보기(pages·preview·dry 읽기)가 같은 흉내를 다시 하지 않게(_simulateDryRun)
          simStop: est.pages?.stopped && est.pages?.stop_budget_ms != null && currentDocVersion != null ? { version: currentDocVersion, why: est.pages.stopped, budgetMs: est.pages.stop_budget_ms } : null,
        });
      }
      if (est.made != null) {
        out.made = est.made; if (est.failed?.length) out.failed = est.failed; if (est.skipped_ops?.length) out.skipped_ops = est.skipped_ops;
        // 2026-11-20 §19: 흉내가 시간 한도로 멈췄는데도 '반영해 보았습니다'라고 해 모델이 결과를 믿지 못하고 dry_run 을 거듭했다 — 멈췄으면 그렇게 말한다
        // [hwpx-cowork] 2026-12-11 레인 W: 짧게 — 결과는 apply_check(실패면 apply_failed 를 그 줄이 밝힌다), failed 안내는 failed 가 있을 때만(아래)
        out.note = stopped
          ? `저장하지 않았습니다. 사본에서 제안 ${est.made}건을 만들다가(또는 반영해 보다가) 멈췄습니다(${stopped}) — 결과는 apply_check.`
          : `저장하지 않았습니다. 사본에서 제안 ${est.made}건을 만들어${rid != null ? ' 이 요청의 대기 제안과 함께' : ''} 반영해 보았습니다 — 결과는 apply_check.`;
      }
      // 흉내가 중간에 멈췄을 때 만들기 검사를 다시 하는 것은 v3 만(2026-11-20 — v2 는 예전 그대로 걸리는 시간·응답)
      if (est.made == null || (stopped && prep.check)) {
        // 쪽 수 어림이 꺼졌거나 한도를 넘었으면 저장 전 검사(만들어 보기)만이라도 — 저장할 때 아무것도 저장되지 않을 op 를 미리 안다(2026-11-17 §10.4 나-4)
        // [hwpx-cowork] 2026-12-21 C3 흉내가 만들기 단계를 끝까지 했으면(반영 중에 멈춤) 만들기 실패는 이미 모두 셌다 — 저장 전 검사를 다시 하지 않는다.
        // 쪽 구성 제안(예시 넣기)의 미리 본 결과도 흉내가 만들 때 해 본 것을 쓰고(같은 문서 바이트·같은 op — _proposeCore 가 같은 editPageLayout 을 한다), 못 닿은 op 만 남은 시간 안에서
        const reached = new Set(est.reached || []);
        const seen = new Map((est.layouts || []).map(([op, labels, result]) => [op, { labels, result }]));
        // 한 시점의 사본(문서 바이트·meta) 하나로 저장 전 검사·미리 보기를 한다 — 차례 사이에 다른 요청에 양보하는 동안 남이 문서를 바꿔도 이 검사 안은 한 판(C0)
        const left = () => until - Date.now();
        let view = est.created ? undefined : await this._previewSnap(id);   // undefined = 아직 안 잡음, null = 큰 문서(예전처럼 그때그때 읽는다)
        const pre = est.created ? { failed: est.failed || [], reached: [...reached] } : await this._agentPreflight(id, { rid, steps: prep.steps, author, deadline: until - 3000, snap: view, partial: true });
        if (pre.failed.length) out.failed = pre.failed;
        for (const i of pre.reached || []) reached.add(i);
        for (const [op, labels, result] of pre.layouts || []) if (!seen.has(op)) seen.set(op, { labels, result });   // 저장 전 검사가 만들어 본 쪽 구성 제안도 같은 미리 보기다
        // [hwpx-cowork] 2026-12-13 op 하나 = 제안 하나인 넣기(뼈대·예시 범위 넣기·본보기 표 — solo_layout)도 사본에서 해 본다: 쪽 수 어림이 없을 때 fill 의 틀린 주소 같은
        // 오류를 저장 전에 알린다(예시 범위 넣기가 구조 묶음이던 때는 structure 미리 보기가 알렸다). 결과는 layout 에(뒤 글은 싣지 않는다)
        const layout = []; const unchecked = [];
        // [hwpx-cowork] 2026-12-22 빈 문서 맨 앞의 첫 내용은 하나뿐이다 — 이 호출의 앞 단계나 이 요청의 앞선 제안이 먼저 놓이면 뒤 넣기의 미리 보기에 '빈 문서에 처음 넣은'을 싣지 않는다
        const firstIn = prep.steps.findIndex((s) => (s.items ? s.items.some((x) => x.input?.afterRef === 's0/p0') : (s.ops || []).some((o) => o?.after === 's0/p0')) || s.input?.afterRef === 's0/p0');
        const taken = this._firstSpotTaken(this._metaView(id), { rid: rid == null ? undefined : Number(rid), by: author }, null, { pid: Infinity });
        for (const st1 of prep.steps.filter((x) => x.kind === 'solo_layout')) {
          if (out.failed?.some((f) => f.op === st1.index)) continue;
          if (seen.has(st1.index)) { const v = seen.get(st1.index); layout.push(dropEmpty({ op: st1.index, labels: v.labels, result: compactReports(v.result) })); continue; }
          if (left() < 2000) { unchecked.push(st1.index); continue; }   // [hwpx-cowork] 2026-12-21 C0 한 호출 전체 한도 안에서만
          await yieldLoop();   // [hwpx-cowork] 2026-12-21 C0 미리 보기 하나(예시 넣기 1초 남짓)마다 다른 요청에 차례를 준다
          if (view === undefined) view = await this._previewSnap(id);
          try { const pv = await this.agentPreviewStructure(id, st1.ops, author, view, { notFirst: taken || (firstIn >= 0 && prep.steps.indexOf(st1) > firstIn), rid }); layout.push(dropEmpty({ op: st1.index, labels: pv.labels, result: pv.result })); }
          catch (e) { if (!e?.code) throw e; (out.failed ||= []).push({ op: st1.index, error: `오류(${e.code}): ${e.message}` }); }
        }
        if (layout.length) out.layout = layout;
        // 만들기도 미리 보기도 닿지 못한 op — 거절이 아니라 판단 자료(저장할 때 저장 전 검사가 다시 본다)
        // 저장 전 검사가 시간 한도로 멈췄을 때만 만들어 보지 못한 op 를 센다(큰 문서로 건너뛴 검사는 예전처럼 알리지 않는다)
        const timeCut = !est.created && pre.skipped != null && /시간/.test(String(pre.skipped));
        const made1 = (s2) => ['proposals', 'structure', 'solo_layout', 'alternatives', 'chart', 'figure'].includes(s2.kind);
        const notMade = timeCut ? prep.steps.filter(made1).flatMap((s2) => (s2.items ? s2.items.map((x) => x.index) : s2.indexes || [s2.index])).filter((i) => !reached.has(i)) : [];
        const skippedOps = [...new Set([...unchecked, ...notMade])].sort((a, b) => a - b);
        if (skippedOps.length) out.unchecked = { ops: opList(skippedOps), note: `dry_run 한 호출의 시간 한도(${Math.round((Number(dryLim.dryTotalMs) || 90000) / 1000)}초) 안에 만들어 보거나 미리 보지 못한 op — 저장할 때 저장 전 검사가 다시 본다` };
      }
      if (out.failed?.length) out.note += ' failed 의 op 가 있어 이대로 저장하면 아무것도 저장되지 않는다.';
      if (drId) {
        out.note += out.failed?.length
          ? ` 일부 고쳐 다시 확인·저장: edit({dry_run_id:'${drId}', patch:[{op,paragraph|row,merge|set|remove}…]}), 처음부터 다시 내기: ops.`
          : ` 그대로 저장: edit({dry_run_id:'${drId}', done:'요약'}), 일부 수정: patch:[{op,paragraph|row,merge|set|remove}…], 쪽 사실: read(view='pages', dry_run_id='${drId}'), 쪽 그림: read(view='preview', id='3-5', dry_run_id='${drId}').`;
      }
      out.pages = est.pages;
      if (bundle) out.bundle = 'format';
      return this._liftCheck(id, rid, await (prep.check ? this._withApplyCheck(out, prep.check, est.pages, (list) => this._gridOrderHints(id, rid, list, prep.steps)) : liftFailed(out)), { remember: false, dryRunId: drId, readAt: readV });
    }
    // ② 저장 전 검사(사본에서 만들어 보기 — 실제 문서·meta·방송은 그대로)
    // [hwpx-cowork] 2026-12-12 dry_run_id 를 그대로 저장하고 문서·대기 제안·서식 점검 조건이 dry_run 때와 같으면(server/page-estimate.js _reusedEstimate) 그 흉내가 이미
    // 이 ops 로 제안을 모두 만들어 보았다(실패 0) — 저장 전 검사(만들어 보기)를 다시 하지 않고, 저장 뒤 영수증의 반영 흉내도 그 결과를 쓴다(같은 반영을 세 번 하지 않게 — 사용자 지시)
    const reuse = sourceDryEntry && !hasPatch && !bundle && sourceDryEntry.reuse && (sourceDryEntry.reuse.readAt ?? null) === (readV ?? null) ? await this._reusedEstimate(id, sourceDryEntry.reuse, { rid, pids: [], author, before: true }) : null;
    const reusedPages = async (pidsNow) => (reuse ? this._reusedEstimate(id, reuse, { rid, pids: pidsNow, author }) : null);
    const pre = reuse ? { failed: [] } : await this._agentPreflight(id, { rid, steps: prep.steps, author, bundle: !!bundle });
    if (pre.failed.length) return nothing(pre.failed.map((f) => ({ index: f.op, error: `ops[${f.op}]: ${f.error}` })));
    if (pre.applyFailed?.length) return nothing(pre.applyFailed.map((f) => ({ index: f.op ?? 0, error: `ops[${f.op ?? 0}]: 서식 묶음을 사본에 차례대로 반영해 보니 실패했다 — ${f.error}` })));
    // [hwpx-cowork] 2026-12-10 서식 묶음 열쇠: 이 호출이 만드는 제안마다 만들 때 단다(독립 검토 3번 — 낱개 카드가 잠깐도 보이지 않게, 다 저장할 때까지 저장 중 표시)
    const bundleKey = bundle ? `f${createHash('sha1').update(`${id}:${rid}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 12)}` : null;
    // [hwpx-cowork] 2026-12-14 요청 없는 호출은 만드는 제안마다 같은 호출 열쇠를 단다 — 한 호출이 여러 번 나눠 저장해도(쪽 구성 op·그림) 넣을 자리 형제로 남게(server/service.js _insertAfterRef)
    const callKey = rid == null ? `e${createHash('sha1').update(`${id}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 12)}` : null;
    const tag = (inp) => ({ ...inp, ...(bundleKey ? { [FORMAT_BUNDLE]: bundleKey } : {}), ...(callKey ? { [EDIT_CALL]: callKey } : {}) });

    const saved = []; const failed = []; let structure = null; let stopped = null; let withdrawn = null;
    // 되돌릴 때 쓸 것: 이 호출이 만든 제안·메모·답글, 거둔 제안, 호출 전 첨부(그림 op 가 올린 첨부를 가린다)
    const made = []; const memos = []; const replies = []; let pulled = [];
    // [hwpx-cowork] 2026-12-22 제안 번호 ↔ 그 제안이 담은 op 모두 · 제안 없이 끝난 op(메모·답글·거두기) — 이 dry_run 을 patch 로 다시 낼 때 사람이 정한 op 를 가린다(dry-run-store.js redoPlan)
    const owned = []; const spent = []; const own = (pid, list) => { for (const i of list) if (Number.isInteger(i)) owned.push([pid, i]); };
    // 칸 안 그림(2026-12-02 — 표 고치기 제안 안 figure)도 저장할 때 첨부를 올린다(svg → PNG) — 되돌릴 때 거둘 수 있게 호출 전 첨부를 적어 둔다
    const cellFigure = (x) => x.input?.type === 'table_edit' && (x.input.tableEdit?.ops || []).some((o) => o?.op === 'cell_paragraphs' && (o.paragraphs || []).some((e) => e?.figure));
    // [hwpx-cowork] 2026-12-04 같은 묶음 그림은 호출당 한 첨부로 두고 실패하면 이 호출이 만든 것만 정리한다.
    const lookAids = new Map();
    const attachmentsBefore = prep.steps.some((s) => s.kind === 'figure' || (s.kind === 'proposals' && s.items.some((x) => cellFigure(x) || x.lookPictures))) ? this._meta(id).attachments.map((a) => String(a.aid)) : null;
    const putCellFigure = async (r, f, src) => {
      const stem = String(f.caption || '그림').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').trim().slice(0, 60) || '그림';
      const png = await this.addAttachment(id, { name: `${stem}.png`, bytes: r.png }, user);
      let svgAid = src.svgAid;
      // SVG 원문도 글 첨부로(본문 그림 proposeFigure 와 같다 — 다시 고칠 때 읽는다). 첨부 한도 등으로 못 올려도 그림은 넣는다
      if (!svgAid && r.svg != null) { try { svgAid = (await this.addAttachment(id, { name: `${stem}.svg`, bytes: Buffer.from(r.svg, 'utf8') }, user)).aid; } catch (e) { if (!(e instanceof ServiceError)) throw e; svgAid = null; } }
      return { aid: png.aid, svgAid };
    };
    const nowItems = [];
    // [hwpx-cowork] 2026-12-04 뼈대·부호 문단·그림이 별도 저장 단계면 새 차례를 마지막에 제안해 모든 형제의 번호와 원래 op 자리를 함께 기록한다.
    const separateInserts = prep.steps.some(s => ['solo_layout', 'figure', 'chart'].includes(s.kind) || (s.kind === 'structure' && s.ops.some(o => ['insert_document','table_like','insert_coded'].includes(o.op))));
    const laterToc = x => x.input.applyNow || (separateInserts && x.input.type === 'toc' && x.input.toc?.createIfMissing);
    const late = prep.steps.filter((s) => s.kind === 'memo' || s.kind === 'reply');
    const order = [...prep.steps.filter((s) => !late.includes(s)), ...late];
    const fail = (e, index) => { failed.push({ op: index, error: `오류(${e.code}): ${e.message}` }); if (STOP.has(e.code)) stopped = e.code; };
    // [hwpx-cowork] 2026-12-09 앞 단계가 저장되며 본문 문단의 메모가 생기거나 줄 수가 바뀌면(요청의 작업 기록 메모 — 문서 전체 요청은 첫 본문 문단에 달린다) 그 문단 안
    // 칸 문단 번호(/n)가 밀린다. 뒤 단계의 주소를 준비할 때의 번호표 → 지금 번호표로 옮긴다(운영 실측: 쪽 구성 제안 뒤의 칸 바꿈 12건이 '찾지 못했습니다')
    // 객체마다 '그 주소가 맞던 번호표'를 기억한다 — 단계를 옮길 때 그 안 항목도 함께 옮겨지므로(바로 반영 차례 nowItems 는 단계의 항목과 같은 객체다) 두 번 옮기지 않게,
    // 그리고 그 뒤 다시 달라진 만큼만 옮기게
    const basis = new WeakMap();
    // [hwpx-cowork] 2026-12-16 단계마다 본문 문단 주소도: 준비한 판 → 지금 판(문단 변화 이력). 옮긴 단계는 칸 번호표 견주기를 건너뛴다(번호표 열쇠가 옛 본문 주소다)
    const bodyBasis = new WeakMap();
    const realignBody = (target) => {
      if (trailBasis == null) return false;
      const from = bodyBasis.get(target) ?? trailBasis;
      const meta = this._metaView(id);
      const mark = (v) => { bodyBasis.set(target, v); for (const x of Array.isArray(target.items) ? target.items : []) if (x && typeof x === 'object') bodyBasis.set(x, v); };
      if (meta.version === from) return false;
      const map = trailMapper(meta, from);
      if (!map) { mark(meta.version); return false; }
      const gone = []; let moved = 0;
      walkBodyRefs(target, (ref) => { const r = map(ref); if (r.gone) { gone.push(ref); return ref; } if (r.moved) moved++; return r.ref; });
      mark(meta.version);
      if (gone.length) throw new ServiceError('GONE', `저장하는 동안 대상 문단(${gone.slice(0, 4).join(', ')})을 다른 사람이 지웠습니다 — 다시 읽고(read) 내세요`, 409);
      return moved > 0;
    };
    const realign = async (target) => {
      if (realignBody(target)) return;
      if (!prep.nested?.size) return;
      const now = await this._read(id, async () => { const { doc } = await this._load(id); return nestedSnapshot(doc, prep.nested.keys()); });
      const from = basis.get(target) || prep.nested;
      if (nestedChanged(from, now)) remapNested(target, from, now);
      basis.set(target, now);
      for (const x of Array.isArray(target.items) ? target.items : []) if (x && typeof x === 'object') basis.set(x, now);
    };
    let stepNo = 0;
    for (const step of order) {
      const first = step.index ?? step.indexes?.[0] ?? step.items?.[0]?.index ?? 0;
      try {
        // [hwpx-cowork] 2026-12-21 C0 저장 단계 사이(예시 넣기 제안 하나 1초 남짓)에 다른 요청에 차례를 준다 — 그새 남이 문서를 바꾸면 아래 realign 이 주소를 옮기거나 GONE 으로 되돌린다(예전 그대로)
        if (stepNo++ > 0) {
          const vYield = this._metaView(id).version;
          await yieldLoop();
          // 쉬는 동안 남이 문서를 바꿨는데 문단 변화 이력으로 주소를 옮길 수 없으면 엉뚱한 문단에 저장하지 않고 이 호출을 거둔다(다시 읽고 내게)
          const mNow = this._metaView(id);
          if (mNow.version !== vYield && (trailBasis == null || !trailMapper(mNow, vYield))) throw new ServiceError('STALE', `저장하는 동안 다른 사람이 문서를 바꿨습니다(판 ${vYield} → ${mNow.version}) — 다시 읽고(read) 내세요`, 409);
          await realign(step);
        } else realignBody(step);
        if (step.kind === 'withdraw') {
          if (step.targets.length) pulled = (await this.withdrawProposals(id, rid, { pids: step.targets }, user, agent)).pids;
          spent.push(...step.indexes);
          withdrawn = { ops: step.indexes.length > 1 ? step.indexes : step.indexes[0], pids: pidRanges(pulled) || null, count: pulled.length };
        } else if (step.kind === 'proposals') {
          // 차례 '지금 적용'은 맨 뒤에 따로(권한이 없으면 제안으로 남긴다 — 옛 propose_toc_update 와 같다). 바로 반영되므로 다른 것이 모두 저장된 뒤에
          const plain = step.items.filter(x => !laterToc(x)); nowItems.push(...step.items.filter(laterToc));
          // 칸 안 그림의 svg 를 PNG 첨부로(_cellFigureInput — 실패하면 그 op 의 실패로)
          const inputs = [];
          for (const x of plain) {
            // [hwpx-cowork] 2026-12-15 칸 안 새 표의 꼴 그림(lookPictures)과 같은 표 고치기의 칸 svg 그림이 함께일 수 있다(검증 지적) — 꼴 그림을 첨부로 둔 뒤 칸 그림도 PNG 첨부로
            let base = x.input;
            if (x.lookPictures) {
              base = await tablePictureInput(x, lookAids, (asset) => this.addAttachment(id, { name: asset.file, bytes: asset.bytes, internal: true }, user));
            }
            if (!cellFigure({ input: base })) { inputs.push(base); continue; }
            try { inputs.push(await this._cellFigureInput(id, base, this._metaView(id).attachments, { dpi: 300, put: putCellFigure })); }
            catch (e) { if (!e?.code) throw e; fail(e, x.index); break; }
          }
          if (failed.length) break;
          if (plain.length) {
            const res = await this.proposeMany(id, inputs.map(tag), user, agent, { rid });
            // 결과가 입력보다 많아도(서비스가 한 항목을 여럿으로 나눈 경우) 영수증을 만들다 죽지 않게 — 넘치는 것은 마지막 op 의 것으로 적는다
            res.forEach((r, i) => { const item = plain[i] ?? plain[plain.length - 1]; const index = item.index; if (r.ok) { made.push(r.proposal.pid); own(r.proposal.pid, item.indexes || [index]); saved.push(receipt(index, r.proposal)); } else failed.push({ op: index, error: r.error }); });
          }
        } else if (step.kind === 'structure') {
          // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3): styles 의 apply_now(스타일 정의만 — 본문은 그대로)는 그것만 먼저 바로 반영한다 — 다음 호출의 insert {style} 이 그 이름을 쓰게.
          // 바로 적용할 권한이 없으면 제안으로 남긴다(차례 apply_now 와 같은 문)
          const nowOps = step.ops.filter((o) => o.op === 'styles' && o.apply_now); const nowStyles = nowOps.length ? step.indexes.filter((i) => parsed.ok.some((x) => x.index === i && x.name === 'styles' && x.op.apply_now)) : [];
          if (nowOps.length) {
            let q;
            try { q = await this.propose(id, tag({ type: 'page_layout', pageLayout: { ops: nowOps }, rid, applyNow: true }), user, agent); }
            catch (e) { if (!['FORBIDDEN', 'DIRECT_APPLY_FORBIDDEN'].includes(e.code)) throw e; q = { ...(await this.propose(id, tag({ type: 'page_layout', pageLayout: { ops: nowOps }, rid }), user, agent)), note: '바로 적용할 권한이 없어 제안으로 남겼습니다 — 그 스타일을 쓰는 글은 이 제안을 반영한 뒤에 반영됩니다([모두 반영]은 차례대로 한다)' }; }
            made.push(q.pid); own(q.pid, nowStyles);
            saved.push(dropEmpty({ op: step.indexes[step.ops.indexOf(nowOps[0])] ?? step.indexes[0], pid: q.pid, status: q.status, labels: q.pageLayout?.labels, note: q.note }));
            step.ops = step.ops.filter((o) => !nowOps.includes(o));
            if (!step.ops.length) continue;
          }
          const p = await this.propose(id, tag({ type: 'page_layout', pageLayout: { ops: step.ops, ...(step.follow ? { follow: true } : {}), ...(step.late ? { late: step.lateState || {} } : {}) }, rid }), user, agent);   // late = 늦은 구역 나눔의 기대 상태(2026-12-25 _lateStructure)
          made.push(p.pid); own(p.pid, step.indexes.filter((i) => !nowStyles.includes(i)));
          if (step.extra) { saved.push(dropEmpty({ op: step.indexes[0], ops: step.indexes.length > 1 ? opList(step.indexes) : null, pid: p.pid, status: p.status === 'pending' ? null : p.status, labels: p.pageLayout?.labels, result: compactReports(p.pageLayout?.result) })); continue; }   // [hwpx-cowork] 2026-12-22 첫 넣기 뒤로 뗀 쪽 설정(ops.js) — 앞 묶음의 영수증을 덮지 않게
          if (step.lead) { saved.push(dropEmpty({ op: step.indexes[0], pid: p.pid, status: p.status === 'pending' ? null : p.status, labels: p.pageLayout?.labels })); continue; }   // [hwpx-cowork] 2026-12-22 스타일 정의만 뗀 앞 단계(ops.js)
          structure = dropEmpty({ ops: opList(step.indexes), pid: p.pid, status: p.status === 'pending' ? null : p.status, labels: p.pageLayout?.labels, result: compactReports(p.pageLayout?.result) });
        } else if (step.kind === 'solo_layout') {
          // [hwpx-cowork] 2026-12-04 op 하나 = 쪽 구성 제안 하나(XML 뼈대 넣기 — 같은 after 의 넣기 제안과 낸 차례대로)
          const p = await this.propose(id, tag({ type: 'page_layout', pageLayout: { ops: step.ops }, rid }), user, agent);
          made.push(p.pid); own(p.pid, [step.index]);
          saved.push(dropEmpty({ op: step.index, pid: p.pid, status: p.status === 'pending' ? null : p.status, labels: p.pageLayout?.labels, result: compactReports(p.pageLayout?.result) }));
        } else if (step.kind === 'alternatives') {
          const out = await this.proposeAlternatives(id, { ...step.input, rid }, user, agent);
          for (const r of out.results) { if (r.ok) { made.push(r.proposal.pid); own(r.proposal.pid, [step.index]); saved.push({ ...receipt(step.index, r.proposal), option: r.proposal.option }); } else failed.push({ op: step.index, error: r.error }); }
        } else if (step.kind === 'memo') { const m = await this.addMemo(id, { ...step.input, rid }, user, agent); memos.push(m.id); spent.push(step.index); saved.push(dropEmpty({ op: step.index, memo: m.id, ref: m.ref })); }
        else if (step.kind === 'reply') { await this.replyMemo(id, step.input.memoId, step.input.text, user, agent, rid); replies.push({ memoId: step.input.memoId, text: step.input.text }); spent.push(step.index); saved.push({ op: step.index, reply_to: step.input.memoId }); }
        else if (step.kind === 'chart') { const p = await this.proposeChart(id, tag({ ...step.input, rid }), user, agent); made.push(p.pid); own(p.pid, [step.index]); saved.push(receipt(step.index, p)); }
        else if (step.kind === 'figure') { const p = await this.proposeFigure(id, tag({ ...step.input, rid }), user, agent); made.push(p.pid); own(p.pid, [step.index]); saved.push(receipt(step.index, p)); }
      } catch (e) {
        if (!e?.code) throw e;
        fail(e, first);
      }
      if (failed.length) break;   // 하나라도 실패하면 뒤는 저장하지 않는다(어차피 거둔다)
    }
    if (!failed.length) {
      for (const x of nowItems) {
        try {
          await realign(x);
          let p;
          // [hwpx-cowork] 2026-12-04 바로 반영 새 차례도 이 호출의 넣기와 op 차례대로 놓이게: 같이 저장한 제안 번호(peers)와, 뒤 op 가 있으면
          // 그 첫 번호 바로 앞 자리(order — 이 차례는 맨 뒤에 저장돼 번호가 크다)를 넘긴다(server/service.js _insertAfterRef)
          if (x.input.type === 'toc' && x.input.toc?.createIfMissing) {
            const structuralPeer = structure && prep.steps.find(s => s.kind === 'structure' && !s.lead && !s.extra);
            const peers = [...saved, ...(structuralPeer ? [{ pid: structure.pid, op: structuralPeer.indexes[0] }] : [])].filter(s => s.pid != null && s.op !== x.index);
            const later = peers.filter((s) => s.op > x.index).map((s) => s.pid);
            if (peers.length) x.input = { ...x.input, toc: { ...x.input.toc, peers: peers.map((s) => s.pid), ...(later.length ? { order: Math.min(...later) - 0.5 } : {}) } };
          }
          try { p = await this.propose(id, tag({ ...x.input, rid }), user, agent); }
          catch (e) { if (!['FORBIDDEN', 'DIRECT_APPLY_FORBIDDEN'].includes(e.code)) throw e; const { applyNow, ...rest } = x.input; p = await this.propose(id, tag({ ...rest, rid }), user, agent); p = { ...p, note: '바로 적용할 권한이 없어 제안으로 남겼습니다' }; }
          made.push(p.pid); own(p.pid, x.indexes || [x.index]);
          saved.push({ ...receipt(x.index, p), ...(p.applyNowWanted ? { note: '같은 요청의 본문·표·그림을 먼저 반영한 뒤 마지막에 차례를 갱신합니다' } : p.note ? { note: p.note } : {}) });
        } catch (e) { if (!e?.code) throw e; fail(e, x.index); break; }
      }
    }
    // notes: 서버가 op 를 다르게 푼 자리(같은 호출의 objects_to_body 에 합친 delete_objects — server/mcp2/ops.js)
    const sortOps = (rows) => rows.map((x, i) => [x, i]).sort((a, b) => (a[0].op - b[0].op) || (a[1] - b[1])).map(([x]) => x);
    if (stopped) {
      // [hwpx-cowork] 2026-12-04 중간에 요청이 멈추면 이 호출이 올렸지만 제안에 연결되지 않은 그림만 거둔다.
      for (const aid of lookAids.values()) await this.deleteAttachment(id, aid, user, { ifUnused: true }).catch(() => {});
      // 서식 묶음은 저장 중 표시를 뗀다(멈춘 요청의 남은 제안 — 예전처럼 남긴다)
      if (bundleKey && made.length) await this._bundleClose(id, bundleKey, { user, agent }).catch((e) => { if (!e?.code) throw e; });
      return { ...dropEmpty({ saved: compactSaved(sortOps(saved), sums), withdrawn, structure, failed, notes: prep.notes }), stopped, note: '이 요청은 더 처리할 수 없습니다(취소·재시도·선점 바뀜) — 그만두세요' };
    }
    // ③ 저장 단계 실패 → 이 호출을 없던 것으로
    if (failed.length) {
      try {
        const rb = await this._agentRollback(id, { rid, made, memos, replies, withdrawn: pulled, attachmentsBefore, lookAids: [...lookAids.values()] }, user, agent);
        const drId = rb.kept.length ? null : issueDryRunId();
        return { saved: [], ...(drId ? { dry_run_id: drId } : {}), failed, note: drId ? `저장하지 못할 op 가 있어 아무것도 저장하지 않았습니다 — failed 의 op 만 고쳐 edit({dry_run_id:'${drId}', patch:[…]}) 또는 ops 전체를 다시 내세요` : NOT_SAVED, ...(rb.kept.length ? { kept: `사람이 그 사이 정해 거두지 못한 제안: ${rb.kept.join(', ')}` } : {}) };
      } catch (e) {
        if (!e?.code) throw e;
        return dropEmpty({ saved: compactSaved(sortOps(saved), sums), withdrawn, structure, failed, rollback_error: `오류(${e.code}): ${e.message}`, note: '저장 단계에서 실패했고 이 호출이 저장한 것을 거두지 못했습니다 — read(view=\'proposals\') 로 확인하고 withdraw 로 거두세요' });
      }
    }
    // [hwpx-cowork] 2026-12-10 서식 묶음: 다 저장했으면 저장 중 표시를 떼고(완료·자동 반영보다 먼저 — server/format-bundle.js _bundleClose),
    // 요청 없는 저장이면 자동 반영 문서에서 묶음째 반영한다(독립 검토 2번 — 구성원이 하나씩 자동 반영되지 않게)
    let bundled = null;
    if (bundle && made.length) {
      const closed = await this._bundleClose(id, bundleKey, { user, agent, autoApply: rid == null });
      bundled = { kind: bundle, pids: pidRanges(made), count: made.length };
      if (pre.skipped) prep.notes.push(pre.skipped === 'big' ? '서식 묶음: 문서가 커서 저장 전 반영 검사를 하지 않았다 — 반영할 때 묶음째 다시 본다' : `서식 묶음: 저장 전 반영 검사를 끝까지 못 했다(${pre.skipped}) — 반영할 때 묶음째 다시 본다`);
      if (closed.applied.length || closed.failed) {
        const now = new Map((await this.listProposals(id)).filter((p) => made.includes(p.pid)).map((p) => [p.pid, p]));
        const fix = (x) => { const p = x && now.get(x.pid); if (!p) return x; const { status, error, ...rest } = x; return dropEmpty({ ...rest, status: p.status === 'pending' ? null : p.status, error: p.autoApplyError ? `자동 반영 실패: ${p.autoApplyError.message}` : null }); };
        saved.splice(0, saved.length, ...saved.map(fix)); if (structure) structure = fix(structure);
      }
    }
    // [hwpx-cowork] 2026-12-22 저장한 제안 번호 → op 차례: 저장 뒤 영수증의 서식 점검 고침도 이 호출의 patch 로 낸다(server/check-fix.js). dry_run 없이 낸 호출은 고칠 것이 있을 때만 번호를 만든다
    const madeOps = [...saved, ...(structure?.pid != null ? [{ pid: structure.pid, op: prep.steps.find((s) => s.kind === 'structure' && !s.lead && !s.extra)?.indexes?.[0] }] : [])].filter((x) => x.pid != null && x.op != null).map((x) => [x.pid, x.op]);
    const done1 = { owned, spent, missed: failed.map((x) => x.op) }; const orig = (list, at = (x) => x) => list.flatMap((x) => { const i = from?.[at(x)]?.op; return i == null ? [] : [Array.isArray(x) ? [x[0], i] : i]; });
    if (sourceDryEntry && !hasPatch) markDryRunCommitted(this, sourceDryEntry.id, made, madeOps, done1);
    else if (sourceDryEntry) markDryRunCommitted(this, sourceDryEntry.id, made, [], { owned: orig(owned, (x) => x[1]), spent: orig(spent), missed: orig(done1.missed) });
    let fixId; const fixIdOf = () => { if (sourceDryEntry && !hasPatch) return sourceDryEntry.id; if (fixId === undefined) { fixId = issueDryRunId(); if (fixId) markDryRunCommitted(this, fixId, made, madeOps, done1); } return fixId; };
    const fixCall = memorableOps ? { ops: memorableOps, byPid: new Map(madeOps), get id() { return fixIdOf(); } } : null;
    const out = dropEmpty({ saved, withdrawn, structure, bundle: bundled, notes: prep.notes });
    const shown = (o) => dropEmpty({ ...o, saved: compactSaved(sortOps(o.saved || []), sums) });
    // 영수증 끝에 쪽 수 어림(2026-11-17, §10.4 나-7 — 지금 쪽 수와 이 요청의 대기 제안을 모두 반영하면 쪽 수). 저장 고리와 떨어진 한 번의 호출이라 옮기기 쉽다
    // apply_check(2026-11-20 §19): 반영 검사를 끝까지 했는지 맨 위에 — 이번 호출이 저장된 뒤에도 겹침은 앞선 대기 제안끼리만 남을 수 있다(이번 것과의 겹침은 저장 전에 거절)
    const withPages = async (o, pages = null) => { const pg = pages || await reusedPages(rid == null ? made : []) || await this.agentEstimate(id, { rid, pids: rid == null ? made : [], author, formatCheck: true, fixCall, viewer: user?.name ?? null, readAt: readV }); const r = { ...shown(o), pages: pg }; return this._liftCheck(id, rid, await (prep.check ? this._withApplyCheck(r, prep.check, pg, (list) => this._gridOrderHints(id, rid, list, prep.steps)) : liftFailed(r)), { readAt: readV }); };
    if (done != null && String(done).trim() !== '') {
      if (rid == null) return withPages({ ...out, completed: false, complete_note: 'done 은 request_id 와 함께 씁니다' });
      // 완료 막기(2026-11-17 문제 1): X02 는 영수증 pages.apply_failed 가 [모두 반영]의 실패를 미리 알렸는데
      // 같은 호출의 done 으로 완료돼, 모델이 알아챈 뒤의 withdraw·다시 내기가 REQUEST_CLOSED 로 막혔다(틀린 결과·사실과 다른 요약이 남음).
      // 완료 전에 반영 흉내를 하고 실패할 제안이 있으면 완료하지 않는다(저장은 그대로). 흉내를 건너뛰면(꺼짐·한도·바쁨) 예전처럼 완료한다
      // 2026-11-20 §19: 바꿈만이면 글 범위 검사로 정한다(사본 흉내는 큰 문서에서 시간 한도로 멈춰 실패를 못 봤다). 다른 종류가 섞이면 흉내를 긴 한도로
      // v2: 예전 그대로(흉내 6초 — 건너뛰면 완료). v3: 아래
      const textOnly = prep.check?.textOnly;
      const est = await reusedPages([]) || await this.agentEstimate(id, { rid, author, check: !!prep.check && !textOnly, formatCheck: true, fixCall, viewer: user?.name ?? null, readAt: readV });
      if (prep.check?.oldConflicts?.length || est.apply_failed?.length) return withPages({ ...out, completed: false, complete_note: BLOCKED_NOTE }, est);
      // [hwpx-cowork] 2026-12-10 서식 점검의 넘침·번호 항목이 남았으면 요청마다 한 번 완료를 미룬다(사용자 결정 7 — server/format-check-service.js)
      const bounce = await this._formatCheckBounce(id, rid, est, String(done));
      if (bounce) return withPages({ ...out, completed: false, complete_note: bounce }, est);
      const pendingBefore = new Set((await this.listProposals(id)).filter((p) => p.rid === Number(rid) && p.status === 'pending').map((p) => p.pid));
      try {
        const view = await this.completeRequest(id, rid, { summary: String(done), session }, user, agent);
        // 완료는 자동 반영 문서의 제안을 바로 반영한다 — 저장 직후가 아니라 완료 뒤의 상태를 싣는다
        const now = new Map((await this.listProposals(id)).filter((p) => p.rid === Number(rid)).map((p) => [p.pid, p]));
        const fix = (x) => { const p = now.get(x.pid); if (!p) return x; const { status, ...rest } = x; return dropEmpty({ ...rest, status: p.status === 'pending' ? null : p.status, error: p.autoApplyError ? `자동 반영 실패: ${p.autoApplyError.message}` : null }); };
        // 쪽 수: 완료가 아무것도 반영하지 않았으면 완료 전 어림 그대로(조판을 두 번 하지 않는다), 반영했으면 다시 잰다
        const changed = [...pendingBefore].some((pid) => now.get(pid)?.status !== 'pending');
        return withPages(dropEmpty({ ...out, saved: saved.map(fix), structure: structure ? fix(structure) : null, completed: view.status === 'done' }), changed ? null : est);
      } catch (e) {
        if (!e?.code) throw e;
        return withPages({ ...out, completed: false, complete_error: `오류(${e.code}): ${e.message}` }, est);   // 결과는 저장됐다 — 완료만 안 됐다
      }
    }
    return withPages(out);
  },

  /**
   * [hwpx-cowork] 2026-12-10 dry_run_id 의 캐시된 사본 바이트·서식 점검이 없을 때(쪽 수 어림 꺼짐·문서 버전 바뀜·크기 한도)
   * 사본에 dry_run ops(+ 해당 요청의 대기 제안)를 반영해 바이트와 점검 결과를 계산한다.
   */
  // [hwpx-cowork] 2026-12-25(9) 그 dry_run 의 ops 에 skill_assign 이 있으면 그 지정이 적용된 것으로 보고 다시 해 본다(처음 dry_run 과 같게 — server/agency-skill.js withPlannedAssign)
  async _simulateDryRun(id, entry, user, opts = {}) {
    const run = () => this._simulateDryRunCore(id, entry, user, opts);
    return agencySkillOn() ? withPlannedAssign(this, id, { ops: entry?.ops, rid: entry?.rid ?? null }, user, run) : run();
  },

  async _simulateDryRunCore(id, entry, user, { wantCheck = false } = {}) {
    const skip = agencySkillOn() ? SKILL_OPS : null;
    const rawOps = Array.isArray(entry?.ops) ? entry.ops : [];
    if (!rawOps.some((o) => !skip?.includes(o?.op))) return { error: '반영해 볼 문서 op 가 없습니다' };
    const readAts = entry.readAts || null;   // [hwpx-cowork] 2026-12-22 그 op 를 쓸 때 읽은 판의 주소 → 지금(저장할 때와 같은 자리)
    const parsed = parseOps(rawOps, { skip });   // [hwpx-cowork] 2026-12-24 op 번호 = 이 dry_run 의 차례(점검의 고침 patch 가 같은 번호를 쓴다)
    if (parsed.errors.length) return { error: parsed.errors[0].error };
    let writing = null;
    if (agencySkillOn()) {
      const stale = await this._agencyEditSources(id, parsed.ok, user, false);
      if (stale.length) return { error: stale[0].error };
      this._styleImportDefaults(id, parsed.ok, user);
      writing = await resolveWritingOps(this, id, parsed.ok, user, { assignedAid: () => this.chat?.assignedSkillAid?.(id) ?? null });
      if (writing.errors.length) return { error: writing.errors[0].error };
    }
    const rid = entry.rid ?? null;
    const objectSkill = agencySkillOn() && parsed.ok.some((x) => x.name === 'table' || x.name === 'figure')
      ? await skillObjectDefaults(this, id, user, { assignedAid: () => this.chat?.assignedSkillAid?.(id) ?? null, skillName: () => this.chat?.docAgencySkill?.(id, user)?.skill?.name })
      : null;
    const snap = await this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      if (readAts) { const errs = this._trailRemapBy(meta, (i) => readAts[i], parsed.ok, [], '읽은 뒤'); if (errs.length) return { error: errs[0].error }; }
      const incoming = this._incomingStyles(id, meta, parsed.ok);
      if (writing?.check) {
        const names = new Set([...doc.formattingCatalog().styles, ...incoming.styles].map((s) => s.name));
        this._engine(() => layoutWritingOps(doc, parsed.ok, writing, { hasStyle: (n) => names.has(n) }));
      }
      if (parsed.ok.some((x) => x.name === 'table' || x.name === 'figure')) {
        this._engine(() => objectDefaultsOps(doc, parsed.ok, { skill: objectSkill, ...objectContext(doc, meta, rid, parsed.ok) }));
      }
      const earlier = rid == null ? [] : meta.proposals.filter((p) => p.rid === Number(rid) && p.type === 'page_layout' && p.status === 'pending')
        .flatMap((p) => (p.pageLayout?.ops || []).filter((op) => op.op === 'objects_to_body').map((op) => ({ pid: p.pid, at: op.at })));
      const out = this._engine(() => prepareOps(doc, parsed.ok, { earlier, textRanges: true, incomingStyles: incoming.styles, pendingStyles: this._pendingStyles(id, doc, meta, rid, this.authorName(user, null)), pending: meta.proposals.filter((p) => p.status === 'pending').length }));   // [hwpx-cowork] 2026-12-19 L1 pending — 영역 표지의 쪽 설정은 대기 제안이 없는 빈 문서에서만
      out.errors.push(...incoming.errors);
      if (out.errors.length) return { error: out.errors[0].error };
      return { version: meta.version, bytes: Buffer.from(docBytesSync(doc)), meta: structuredClone(meta), steps: out.steps, notes: out.notes };
    });
    if (snap.error) return { error: snap.error };
    // [hwpx-cowork] 2026-12-21 P3 같은 판에서 이 dry_run 의 흉내가 이미 시간 한도로 멈췄고 이번 한도가 그보다 크지 않으면 다시 하지 않는다(같은 일·같은 한도 → 다시 멈춘다).
    // 12-21 운영: 대기 337건 뒤 멈춘 patch dry_run 의 read(view='pages')가 같은 흉내를 75초 다시 해 PREVIEW_FAILED 였다. 판이 바뀌면 다시 해 본다
    const simBudget = checkBudgetMs(estimateLimits(this.cfg), { steps: snap.steps });
    const stop = entry.simStop;
    if (stop && stop.version === snap.version && Number(stop.budgetMs) >= simBudget) return { appliedBytes: null, formatCheck: null, pages: entry.pages || null, applied: null, applyFailed: [], error: `${stop.why} — 같은 상태(문서 판 ${snap.version})에서 앞서 해 본 결과: 문서가 바뀌면 다시 해 본다. 저장한 뒤 보거나 영수증의 pages·apply_check 를 본다` };
    if (agencySkillOn()) {
      const unresolved = await this._resolveSkillRefs(id, snap.steps, snap.notes);
      if (unresolved.length) return { error: unresolved[0].error };
    }
    // [hwpx-cowork] 2026-12-25(4) 늦은 구역 나눔 묶음이 든 dry_run: 저장할 때처럼 먼저 해 보고(기대 상태·그 시점의 주소 — _lateStructure) 그 값으로 흉내 낸다.
    // 빼면 흉내가 그 묶음을 해 보기만 하고 사본에는 반영하지 않아, read(dry_run_id) 가 나뉘지 않은 사본을 보여 준다
    { const lateErrors = await this._lateStructure(id, { steps: snap.steps }, { rid, author: this.authorName(user, null) }); if (lateErrors.length) return { error: lateErrors[0].error }; }
    const checkCtx = wantCheck ? await this._formatCheckCtx(id, { rid, steps: snap.steps }).catch(() => null) : null;
    const sim = await this._simulateAll(id, {
      bytes: snap.bytes, meta: snap.meta, rid, pids: [], steps: snap.steps,
      // [hwpx-cowork] 2026-12-14 평가 뒤 고침(B13) — 이미 저장한 dry_run 이면 그 저장이 만든 제안은 빼고(같은 ops 를 여기서 다시 만든다 — 두 번 반영 막기)
      skipPids: entry.committedAt != null ? (entry.committedPids || []) : null,
      // [hwpx-cowork] 2026-12-11 dry_run 과 같은 한도(일의 양만큼 — server/page-estimate.js checkBudgetMs). 예전 20초 고정은 긴 쓰기의 쪽 그림을 PREVIEW_FAILED 로 막았다
      author: this.authorName(user, null), deadline: Date.now() + simBudget, checkCtx,
    });
    const fc = sim.check && !sim.abort ? { ...sim.check, basis: 'all_applied' } : null;
    if (entry.docVersion === snap.version && !sim.abort) {
      attachDryRunArtifacts(this, entry.id, { appliedBytes: sim.after || null, formatCheck: fc, applied: sim.applied, applyFailed: sim.applyFailed || [], simStop: null });
    }
    if (sim.abort) attachDryRunArtifacts(this, entry.id, { simStop: { version: snap.version, why: sim.abort, budgetMs: simBudget } });   // [hwpx-cowork] 2026-12-21 P3 다시 해 본 흉내도 멈췄으면 적는다
    return { appliedBytes: sim.abort ? null : (sim.after || null), formatCheck: fc, pages: entry.pages || null, applied: sim.applied, applyFailed: sim.applyFailed || [], error: sim.abort || null };
  },

  /**
   * 문서 끼워 넣기(MCP v3 실험 — 2026-11-20, docs/MCP_REDESIGN_2026-11-16.md §21)에 쓰는 파일 → { name, bytes }.
   * which 'document' = 이 문서 사본(최종본 — 변경 추적을 수락한 것): 모델이 제목·표 XML 을 그대로 본떠 올 때.
   * which 'template' = 이 문서의 머리(스타일·글자·문단 모양·테두리)·바탕쪽·쪽 설정만 가진 빈 문서: 구역마다 첫 문단의 구역 정의(hp:secPr)와
   *   구역 조판 부호(단·머리말·꼬리말·쪽 번호 — 맨 바깥 hp:ctrl)만 든 빈 문단 하나. 표준서식이 아니라 이 문서의 스타일로 쓰게 한다(사용자 결정).
   */
  async documentFile(id, which, { asSection = false } = {}) {
    // 문서 잠금 안에서는 사본만 만들고 압축(deflate — 무압축이면 사본이 원문의 2~3배)은 잠금 밖에서 한다
    const out = await this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      const copy = new HwpxDoc(containerFromBytesSync(docBytesSync(doc)));
      if (copy.changes().length) copy.acceptAll();
      const base = String(meta.title || 'document').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60) || 'document';
      if (which === 'document') return { name: `${base}-사본.hwpx`, doc: copy };
      // [hwpx-cowork] 2026-12-25 asSection = 이 문서 안에 새 구역으로 넣을 원본(_templateSources): 그 쪽에만 듣는 부호(감추기)와 번호를 다시 시작하는 부호(새 번호)는 뺀다 —
      // 표지 쪽의 감추기가 든 문서에서 빈 서식을 새 구역으로 넣으면 부록 첫 쪽의 머리말·쪽 번호까지 감춰지고 쪽 번호가 다시 시작됐다(검증 지적). 내려받는 빈 서식(get_attachment_file)은 그대로
      const SECTION_CTRL = asSection ? /^<hp:ctrl>\s*<hp:(?:colPr|header|footer|pageNum|pageNumCtrl)\b/ : /^<hp:ctrl>\s*<hp:(?:colPr|header|footer|pageNum|pageHiding|pageNumCtrl|newNum)\b/;
      for (const sec of copy.sections) {
        const p0 = sec.bodyParas[0]; if (!p0) continue;
        const x0 = sec.xml.slice(p0.start, p0.end);
        const outer = (name) => { const all = elements(x0, name); return all.filter((e) => !all.some((o) => o !== e && o.start <= e.start && o.end >= e.end)).map((e) => e.xml); };
        const head = x0.slice(0, x0.indexOf('>') + 1);
        const pa = (k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(head) || [])[1] ?? '0';
        const cp = (/<hp:run\b[^>]*\bcharPrIDRef="(\d+)"/.exec(x0) || [])[1] ?? '0';
        const keep = [...outer('hp:secPr'), ...outer('hp:ctrl').filter((c) => SECTION_CTRL.test(c))];
        const blank = `<hp:p id="0" paraPrIDRef="${pa('paraPrIDRef')}" styleIDRef="${pa('styleIDRef')}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${cp}">${keep.join('')}</hp:run></hp:p>`;
        sec.load(sec.xml.slice(0, p0.start) + blank + sec.xml.slice(sec.bodyParas.at(-1).end));
      }
      // 본문이 쓰던 그림 파일은 뺀다(바탕쪽·머리말이 쓰는 것은 남는다) — 11-20 실측: 빼지 않으면 빈 서식이 원문 그림을 다 실어 올릴 때마다 2.4MB
      const hpf = copy.container.getText('Contents/content.hpf') || '';
      for (const m of [...hpf.matchAll(/<opf:item\b[^>]*\bid="([^"]+)"[^>]*\bhref="BinData\/[^"]+"/g)]) copy.removeUnusedBinary(m[1]);
      return { name: `${base}-빈 서식.hwpx`, doc: copy };
    });
    const { doc } = out, enc = new TextEncoder(), files = new Map(doc.container.files);
    files.set('Contents/header.xml', enc.encode(doc.header.xml));
    doc.sections.forEach((s, i) => files.set(doc.sectionNames[i], enc.encode(s.xml)));
    // [hwpx-cowork] 2026-12-25 key = 내용 지문(머리·구역 글) — 묶은 바이트는 시각이 들어가 부를 때마다 달라진다(같은 빈 서식을 한 번만 붙이는 데 쓴다 — _templateSources)
    const key = createHash('sha256').update(doc.header.xml).update(doc.sections.map((sec) => sec.xml).join('\u0000')).digest('hex');
    return { name: out.name, bytes: await new HwpxContainer(files, [...doc.container.order]).save(), key };
  },

  /**
   * 글 범위 반영 검사(2026-11-20 — docs/MCP_REDESIGN_2026-11-16.md §19, 규칙 server/mcp2/apply-check.js) → {
   *   textOnly(이 요청의 대기 제안 + 이번 제안이 모두 바꿈 — 이 검사만으로 [모두 반영]의 겹침 실패를 끝까지 안다), total(그 바꿈 수),
   *   newConflicts: [{ op, pid, ref, find }](이번 바꿈이 앞선 대기 제안 #pid 와 겹침 — 저장하지 않는다), oldConflicts: [{ pid, with }](앞선 대기 제안끼리 겹침 — 완료를 막는다) }.
   * [모두 반영]과 같은 고르기(열린 항목·비교안 아님·대기)·차례(제안 번호, 이번 것은 그 뒤 만드는 차례). withdrawn = 이번 호출이 거둘 제안 번호.
   * 같은 호출 안의 겹침은 prepareOps(checkTextRanges)가 이미 오류로 냈다.
   */
  _textApplyCheck(doc, meta, rid, steps = [], withdrawn = new Set()) {
    const r = rid != null ? meta.requests.find((x) => x.rid === Number(rid)) : null;
    const pend = r ? MT.requestItems(this._reqProposals(meta, r)).filter((x) => x.state === 'open' && x.gid == null)
      .flatMap((x) => x.list.filter((p) => p.status === 'pending' && !withdrawn.has(p.pid))).sort((a, b) => a.pid - b.pid) : [];
    const fresh = steps.filter((s) => s.kind === 'proposals').flatMap((s) => s.items);
    // [모두 반영]에 드는 다른 종류(구조·그림·차트 — 비교안(alternatives)은 들지 않는다)가 있으면 이 검사만으로는 끝까지 알 수 없다
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침(B1) — op 하나 = 제안 하나인 넣기(solo_layout — 뼈대·예시 범위 넣기·본보기 표)도 [모두 반영]에 든다:
    // 빠지면 그것만 낸 호출이 흉내를 멈추거나 건너뛸 때 '검사할 제안 없음'(끝까지 확인한 것처럼)으로 나왔다
    const others = steps.some((s) => ['structure', 'chart', 'figure', 'solo_layout'].includes(s.kind));
    const textOnly = !others && pend.every((p) => p.type === 'replace' && !p.lost) && fresh.every((x) => x.input?.type === 'replace');
    const entries = [];
    for (const p of pend) {
      if (p.type !== 'replace' || p.lost) continue;
      const ref = this._locate(doc, { ...p });
      const g = ref ? replaceRange(doc, { ...p, ref }) : null;
      if (g) entries.push({ ref, ...g, pid: p.pid, find: p.find });
    }
    for (const x of fresh) {
      if (x.input?.type !== 'replace' || !x.input.ref) continue;
      const g = replaceRange(doc, x.input);
      if (g) entries.push({ ref: x.input.ref, ...g, op: x.index, find: x.input.find });
    }
    const newConflicts = []; const oldConflicts = [];
    for (const { first, later } of rangeConflicts(entries)) {
      if (later.op != null && first.pid != null) newConflicts.push({ op: later.op, pid: first.pid, ref: later.ref, find: later.find });
      else if (later.pid != null) oldConflicts.push({ pid: later.pid, with: first.pid });
      // 이번 것끼리(op·op)는 prepareOps 가 냈다
    }
    return { textOnly, total: entries.length, newConflicts, oldConflicts };
  },

  /**
   * 영수증 맨 위의 반영 검사 한 줄(2026-11-20 §19) — 모델이 apply_failed 가 비었다고 '실패 없음'으로 읽지 않게, 검사를 끝까지 했는지와 방법을 밝힌다.
   * check: _textApplyCheck 결과, pages: agentEstimate 결과(pending = 사본 반영 흉내를 끝까지 함, stopped = 멈춤)
   */
  _applyCheckLine(check, pages) {
    const failedN = (check?.oldConflicts?.length || 0) + (pages?.apply_failed?.length || 0);
    if (failedN) return `실패 — [모두 반영]에서 실패할 제안 ${failedN}건(apply_failed)`;
    if (check?.textOnly) return check.total ? `통과 — 이 요청의 바꿈 제안 ${check.total}건을 글 범위로 끝까지 검사했다(서로 겹치지 않는다)` : '검사할 제안 없음';
    // [hwpx-cowork] 2026-12-11 레인 W: 흉내를 아예 건너뛴 것(대기 제안이 많음·큰 문서 — '…하지 않았다')은 '하지 않음', 시작했다 멈춘 것만 '끝까지 못 함'
    if (pages?.stopped) return /하지 않았다$/u.test(pages.stopped) && pages.pending == null
      ? `하지 않음 — ${pages.stopped}. apply_failed 가 비어도 실패가 없다는 뜻이 아니다(바꿈끼리의 겹침은 글 범위로 검사했다)`
      : `끝까지 못 함 — ${pages.stopped}. apply_failed 가 비어도 실패가 없다는 뜻이 아니다(바꿈끼리의 겹침은 글 범위로 검사했다)`;
    if (pages?.pending != null) return `통과 — 사본에 이 요청의 대기 제안 ${pages.pending}건을 반영해 보았다`;
    // [hwpx-cowork] 2026-12-11 레인 W: 쪽 수는 쟀는데 반영해 볼 대기 제안이 없었다(이번 제안이 바로 반영된 문서 등) — 예전 글 '하지 않음 — 쪽 수 어림이 빠졌다'는 사실과 달랐다
    if (pages?.now != null && !pages.skipped) return '검사할 대기 제안 없음';
    return `하지 않음 — ${pages?.skipped || '쪽 수 어림이 빠졌다'}(바꿈끼리의 겹침은 글 범위로 검사했다)`;
  },

  /** 영수증에 apply_check 와 글 범위 검사가 찾은 실패(apply_failed — 앞선 대기 제안끼리 겹침)를 싣는다. liftFailed 처럼 실패를 맨 위로 */
  _withApplyCheck(o, check, pages, hint = null) {
    const statics = (check?.oldConflicts || []).map((c) => ({ pid: c.pid, error: `오류(STALE): 같은 요청의 대기 제안 #${c.with} 와 같은 글을 고친다 — 둘 중 하나를 withdraw 로 거두고 합쳐 다시 내세요` }));
    const fromSim = pages?.apply_failed || [];
    const seen = new Set(statics.map((x) => x.pid));
    let failed = [...statics, ...fromSim.filter((x) => x.pid == null || !seen.has(x.pid))];
    if (failed.length && typeof hint === 'function') { try { failed = hint(failed); } catch (e) { if (!e?.code) console.error('[반영 검사 안내]', e?.stack || e); } }
    const res = { ...(failed.length ? { apply_failed: failed } : {}), apply_check: this._applyCheckLine(check, pages), ...o };
    return res;
  },

  /**
   * [hwpx-cowork 2026-12-01] 반영 검사의 실패(apply_failed)가 '같은 표의 줄·칸을 바꾸는 앞선 대기 제안' 때문이면 고치는 길을 덧붙인다.
   * 한 호출 안에서는 서버가 칸 글을 먼저, 줄·칸 바꾸기를 뒤에 저장한다(server/mcp2/ops.js cellTextBeforeGridEdits). 그러나 줄·칸 바꾸기를 앞선 호출에서 이미 냈으면
   * 그 뒤에 낸 같은 표의 칸 글 제안은 [모두 반영]에서 주소가 어긋나 STALE 이 된다. 그 오류 글('앞서 반영한 수정과 대상이 겹치거나…')만으로는 어느 제안과의 차례인지 알 수 없어,
   * 운영 실행에서 모델이 실패한 글 제안만 거두고 다시 냈다가 또 실패한 뒤에야 줄·칸 바꾸기까지 거두었다(모델 호출 한 번).
   * failed: [{ pid | op, error }], steps: 이번 호출의 단계(op 번호 → 제안 입력). 대상이 그런 표 안이 아니면 그대로 둔다
   */
  _gridOrderHints(id, rid, failed, steps = []) {
    if (!failed?.length || rid == null) return failed;
    const meta = this._metaView(id);
    const pend = meta.proposals.filter((p) => p.rid === Number(rid) && p.status === 'pending');
    const hostOf = (key) => { const s = String(key ?? ''); const i = s.indexOf('#'); return i > 0 ? s.slice(0, i) : null; };
    const grids = pend.filter((p) => p.type === 'table_edit' && hostOf(p.tableKey) && (p.tableEdit?.ops || []).some((o) => GRID_OPS.has(o?.op))).sort((a, b) => a.pid - b.pid);
    if (!grids.length) return failed;
    const fresh = new Map();
    for (const s of steps) if (s.kind === 'proposals') for (const x of s.items) if (!fresh.has(x.index)) fresh.set(x.index, x.input);
    const cellOnly = (ops) => Array.isArray(ops) && ops.length > 0 && ops.every((o) => o?.op === 'cell_paragraphs');
    // 실패한 제안이 고치는 자리 → { ref(칸 문단 주소) | host(칸 문단 구조를 바꾸는 표) } | null
    const placeOf = (f) => {
      const p = f.pid != null ? pend.find((x) => x.pid === f.pid) : null;
      if (p) return p.type === 'replace' || p.type === 'format' ? { ref: p.ref } : p.type === 'table_edit' && cellOnly(p.tableEdit?.ops) ? { host: hostOf(p.tableKey) } : null;
      const x = f.pid == null && f.op != null ? fresh.get(f.op) : null;
      if (x) return x.type === 'replace' || x.type === 'format' ? { ref: x.ref } : x.type === 'table_edit' && cellOnly(x.tableEdit?.ops) ? { host: hostOf(x.tableEdit.table) } : null;
      return null;
    };
    return failed.map((f) => {
      if (!/STALE|NOT_FOUND/.test(String(f.error || ''))) return f;
      const at = placeOf(f); if (!at) return f;
      const g = grids.find((x) => { const h = hostOf(x.tableKey); return (f.pid == null || x.pid < f.pid) && (at.host ? at.host === h || at.host.startsWith(`${h}/n`) : typeof at.ref === 'string' && at.ref.startsWith(`${h}/n`)); });
      if (!g) return f;
      const both = f.pid != null ? `pids:[${g.pid}, ${f.pid}]` : `pids:[${g.pid}]`;
      return { ...f, error: `${f.error} — 같은 표의 줄·칸을 바꾸는 대기 제안 #${g.pid} 이 먼저 반영돼 이 칸의 주소가 달라집니다. withdraw(${both})로 거두고 그 표의 글 고치기와 줄·칸 바꾸기를 한 호출에 함께 다시 내세요(서버가 칸 글을 먼저, 줄·칸 바꾸기를 뒤에 저장한다)` };
    });
  },

  /**
   * [hwpx-cowork] 2026-12-04 스타일 빌려쓰기를 이 호출에 입힐까 — 기관 서식 skill 이 쓰일 때만(일반 문서의 style + format 은 지금 그대로):
   * ① 문서에 기관 서식 skill 이 지정됨 ② 이 호출이 skill 묶음을 가리킴(skeleton·표 꼴 이름·예시 표 like·skill 그림·묶음 예시 끼워 넣기·묶음 스타일 들여오기)
   * ③ 요청 첨부에 기관 서식 .skill 묶음(agency/manifest.json 이 든 것)이 있음
   */
  async _borrowActive(id, rid, ok) {
    try { if (this.chat?.assignedSkillAid?.(id) != null) return true; } catch { /* 지정 없음 */ }
    const bundleRef = (o) => o && typeof o === 'object' && !o.kind && (o.name != null || o.skeleton != null || o.attachment_id != null);
    for (const { name, op } of ok || []) {
      if (name === 'skeleton') return true;
      if (name === 'table' && (bundleRef(op.look) || (op.like && typeof op.like === 'object'))) return true;
      if (name === 'table_edit' && (op.ops || []).some((o) => o?.op === 'look' && bundleRef(o.look))) return true;
      if (name === 'figure' && op.image != null) return true;
      if (name === 'insert_document' && /^agency\//.test(String(op.resource || ''))) return true;
      if (name === 'styles' && /^agency\//.test(String(op.import?.resource || ''))) return true;
    }
    if (rid == null) return false;
    let aids = [];
    try {
      const meta = this._metaView(id); const r = this._req(meta, rid);
      aids = (r?.attachments || []).filter((aid) => /\.skill$/i.test(String(meta.attachments.find((a) => a.aid === aid)?.name || '')));
    } catch { return false; }
    for (const aid of aids) {
      try {
        const { bytes } = await this.getAttachment(id, aid);
        const z = await openSkillArchive(bytes, { bounded: true });
        if (z.resources.some((x) => x.path === 'agency/manifest.json')) return true;
      } catch { /* 읽지 못한 묶음은 기관 서식이 아닌 것으로 */ }
    }
    return false;
  },

  /**
   * [hwpx-cowork] 2026-12-03(사용자 지시 — skill 재설계: 끼워 넣기 없이 꼴·그림으로 그린다) 표 꼴 이름과 skill 그림을 .skill 묶음에서 푼다.
   * 꼴 = agency/looks.json 의 이름 → JSON(engine/agency/table-look.js), 그림 = manifest.images 의 이름 → agency/images/<file> 바이트(+ 폭·정렬). → 오류 [{index, error}]
   */
  /**
   * [hwpx-cowork] 2026-12-09 skill 묶음 스타일 들여오기의 기본(replace 를 주지 않았을 때)을 제안 op 에 적는다 — 반영 때도 같게.
   * 엔진 기본은 skill 묶음 = 원본이 이김(문서의 같은 이름은 「이름_이전」으로 남김 — engine/page-layout.js styles). 문서에 다른 기관 서식이 지정돼 있으면
   * 그 지정 서식이 이긴다(사용자 지시: A 서식 문서에 B 의 표 양식만 가져오면 문서는 여전히 A 서식) → replace:false(같은 이름은 문서 것 그대로, 영수증에 다른 값)
   */
  /** [hwpx-cowork] 2026-12-22 이 요청(요청 없는 호출이면 같은 사람의 요청 없는 제안)의 앞선 대기 제안이 더할 스타일 이름 → [{ name, type }](prepareOps 의 pendingStyles — 고르기는 server/service.js _styleGivers) */
  _pendingStyles(id, doc, meta, rid, author) {
    const ops = this._styleGivers(meta, { rid: rid == null ? undefined : Number(rid), by: author }, null).flatMap((q) => q.pageLayout.ops.filter((op) => op.op === 'styles'));
    if (!ops.length) return [];
    const out = ops.flatMap((op) => (op.define || []).map((d) => ({ name: d.name, type: d.type || 'PARA' })));
    if (ops.some((op) => op.import === 'standard')) { try { out.push(...standardStyleNames(doc)); } catch { /* 원본을 못 읽으면 반영 때 오류로 알린다 */ } }
    out.push(...this._incomingStyles(id, meta, ops.map((op, index) => ({ index, name: 'styles', op }))).styles.map((x) => ({ ...x, incoming: true })));   // 첨부에서 들이는 이름(문서에 같은 이름이 있어도 이름으로)
    return out;
  },

  /**
   * [hwpx-cowork] 2026-12-09 같은 호출의 styles import(첨부·skill 묶음)가 들일 문단·글자 스타일 이름 → [{ name, type }](prepareOps 의 incomingStyles).
   * → { styles:[{ name, type }], errors:[{ index, error }] } — 원본을 읽지 못하면 그 styles op 의 오류. skill 묶음이면 역할 스타일만, only 를 주면 그 이름만
   */
  _incomingStyles(id, meta, items) {
    const out = []; const errors = [];
    for (const x of items) {
      const imp = x.name === 'styles' && x.op?.import && typeof x.op.import === 'object' ? x.op.import : null;
      if (!imp || imp.attachment_id == null) continue;
      try {
        const src = this._layoutDocument({ id, meta }, String(imp.attachment_id), imp, { readOnly: true });   // [hwpx-cowork] 2026-12-11 읽기만 — 마스터 캐시의 함께 쓰는 문서
        const roles = src.agencyRoleStyles ? new Set(src.agencyRoleStyles) : null;
        const only = Array.isArray(imp.only) && imp.only.length ? new Set(imp.only.map(String)) : null;
        for (const st of styleDefinitions(src)) if ((!roles || roles.has(st.name)) && (!only || only.has(st.name))) out.push({ name: st.name, type: st.type || 'PARA' });
      } catch (e) { if (!e?.code) throw e; errors.push({ index: x.index, error: `ops[${x.index}] styles: 들여올 원본을 읽지 못했습니다 — ${e.message}` }); }
    }
    return { styles: out, errors };
  },

  /**
   * [hwpx-cowork] 2026-12-24 서식의 판을 올린 영수증의 file 에 이 문서에 붙어 있던 앞 판 첨부(replaces)와, 아직 저장하지 않은 가장 새 초안(dry_run)에서 그 첨부를 쓰는 op 번호를 싣는다 —
   * 운영 my1l7xlh3e43f3: 초안을 쓰는 중에 판을 올린 모델이 앞 판을 가리키는 op 39개를 그대로 두고 patch 를 내 모두 거절됐다. 초안은 고치지 않는다(알리기만)
   */
  _replacedBundles(id, receipt, { rid = null, user } = {}) {
    const aid = receipt?.file?.aid; const sid = receipt?.skill?.id;
    if (receipt?.dry_run || aid == null || !sid || !this.chat?.currentBundleOf) return receipt;
    const old = (this._metaView(id)?.attachments || []).filter((a) => String(a.aid) !== String(aid) && this.chat.isPastAgencyBundle?.(a) && this.chat.currentBundleOf(id, a)?.id === sid).map((a) => String(a.aid));
    if (!old.length) return receipt;
    const draft = latestDraftOf(this, id, { rid, by: user?.name ?? null });
    const at = draft ? draft.ops.map((o, i) => (opSourceRefs(o?.op, o).some((r) => old.includes(String(r.attachment_id))) ? i : -1)).filter((i) => i >= 0) : [];
    const file = { ...receipt.file, replaces: old, note: `이제 op 의 attachment_id 는 ${aid} 를 쓴다(${old.join('·')} 는 앞 판 — 비교용)`,
      ...(at.length ? { draft: { dry_run_id: draft.id, ops: opList(at), note: `이 초안의 ops ${at.length}개가 앞 판을 가리킨다 — 다음 patch 에 그 op 마다 {op, merge:{attachment_id:'${aid}'}}(look·import 로 쓴 op 는 그 객체 안의 attachment_id)를 함께 낸다` } } : {}) };
    return { ...receipt, file };
  },

  async _agencyEditSources(id, items, user, attach) {
    const errors = [];
    const seen = new Map(); const told = new Set();   // told: 고치는 법 전체는 첨부마다 첫 오류에만(op 39개에 같은 글이 39번 실렸다)
    let needsAssigned = false;
    let attachments;
    for (const { index, name, op } of items) {
      // [hwpx-cowork] 2026-12-18 writing·notes_writing 은 받아 버리는 칸이라 세지 않는다(server/agency-writing.js resolveWritingOps)
      if (readsAssignedSkill(name, op)) needsAssigned = true;   // 같은 판정 한 곳(위 readsAssignedSkill)
      for (const ref of opSourceRefs(name, op)) {
        const aid = String(ref.attachment_id);
        if (!seen.has(aid)) {
          attachments ??= new Map((this._metaView(id)?.attachments || []).map(a => [String(a.aid), a]));
          seen.set(aid, this.chat?.isPastAgencyBundle?.(attachments.get(aid)) ? this.chat.currentBundleOf?.(id, attachments.get(aid)) || {} : null);
        }
        const now = seen.get(aid);
        if (now) {
          errors.push({ index, error: 'ops[' + index + '] ' + name + ' · 첨부 ' + aid + '은 이전 판입니다. ' + pastBundleFix(aid, now, told) });
          told.add(aid);
          break;
        }
      }
    }
    if (!errors.length && attach && needsAssigned && !this.chat?.assignedSkillAid?.(id, user)) {
      const skill = this.chat?.docAgencySkill?.(id, user)?.skill;
      if (skill) await this.chat.attachAgencySkill(id, user, skill.id);
    }
    return errors;
  },

  _styleImportDefaults(id, items, user) {
    // [hwpx-cowork] 2026-12-09 문서에 지정된 기관 서식이 있으면 import 의 attachment_id 를 생략할 수 있다(skeleton·look·writing 과 같게 — 그 묶음 첨부·예시 사본으로 채운다).
    // 지정이 없는데 생략했으면 그 op 의 오류로 알린다(아래 missing)
    const bare = items.filter((x) => x.name === 'styles' && x.op?.import && typeof x.op.import === 'object' && x.op.import.attachment_id == null);
    if (bare.length) {
      let aid = null; try { aid = this.chat?.assignedSkillAid?.(id) ?? null; } catch { aid = null; }
      for (const x of bare) {
        if (aid != null) x.op = { ...x.op, import: { ...x.op.import, attachment_id: String(aid), resource: x.op.import.resource || 'agency/example.hwpx' } };
        else x.missingImportSource = true;
      }
    }
    const targets = items.filter((x) => x.name === 'styles' && x.op?.import && typeof x.op.import === 'object' && x.op.import.replace == null && String(x.op.import.resource || '').startsWith('agency/'));
    if (!targets.length) return;
    let skill = null; try { skill = this.chat?.docAgencySkill?.(id, user)?.skill || null; } catch { skill = null; }
    if (!skill) return;
    let assigned = null; try { assigned = this.chat?.assignedSkillAid?.(id) ?? null; } catch { assigned = null; }
    const meta = this._metaView(id);
    const entry = (aid) => (meta.attachments || []).find((a) => a.aid === String(aid));
    const same = (a, b) => !!(a?.skillRef?.sha && a.skillRef.id === b?.skillRef?.id && a.skillRef.sha === b.skillRef.sha);
    for (const x of targets) {
      const aid = String(x.op.import.attachment_id);
      if (assigned != null && (aid === String(assigned) || same(entry(aid), entry(assigned)))) continue;
      x.op = { ...x.op, import: { ...x.op.import, replace: false } };
    }
  },

  async _resolveSkillRefs(id, steps, notes = []) {
    const errors = []; const cache = new Map();
    const bundle = (aid) => {
      if (!cache.has(aid)) cache.set(aid, (async () => {
        const { entry, bytes } = await this.getAttachment(id, aid);
        const b = await agencyBundle(entry, bytes);
        b.key = bundleKey(entry, bytes);   // [hwpx-cowork] 2026-12-19 뼈대 쪽 나눔 판정의 기억 열쇠(server/skeleton-lead.js)
        return b;
      })());
      return cache.get(aid);
    };
    // [hwpx-cowork] 2026-12-04 문서에 지정한 기관 서식 skill 이면 skeleton·look 의 attachment_id 를 생략해도 된다(그 묶음 첨부로 채운다)
    let assigned;
    const aidOf = (v) => {
      if (v != null) return String(v);
      if (assigned === undefined) { try { assigned = this.chat?.assignedSkillAid?.(id) ?? null; } catch { assigned = null; } }
      if (assigned == null) throw new Error('attachment_id(.skill 첨부)가 필요합니다 — 이 문서에는 지정한 기관 서식 skill 이 없습니다');
      return String(assigned);
    };
    // 있는 표에 꼴 입히기(table_edit {op:'look'}): 이름·뼈대 → 꼴 JSON(제안에 그대로 저장)
    const lookOf = async (lk) => {
      if (lk.kind) return TableLookSchema.parse(lk);
      const b = await bundle(aidOf(lk.attachment_id));
      let look;
      if (lk.skeleton != null) {
        const { resource } = b.skeleton(String(lk.skeleton));
        const d = new HwpxDoc(containerFromBytesSync(await b.bytes(resource)));
        const top = d.tables().filter((t) => /^s\d+\/p\d+#t\d+$/.test(t.key));
        if (top.length !== 1) throw new Error(`뼈대 「${lk.skeleton}」 에 표가 하나가 아닙니다(${top.length}개)`);
        look = this._engine(() => extractTableLook(d, top[0].key, {}));
      } else {
        if (!Object.hasOwn(b.looks, lk.name)) throw new Error(`선택한 skill에 요청한 표 꼴(「${lk.name}」)이 없습니다 — 있는 꼴: ${Object.keys(b.looks).slice(0, 30).join(' · ') || '(없음)'}`);   // [hwpx-cowork] 2026-12-11 오류 자리: 받은 이름
        look = TableLookSchema.parse(b.looks[lk.name]);
      }
      delete look.columns;
      for (const row of look.cells || []) for (const c of row) if (c) delete c.pictures;
      return look;
    };
    for (const s of steps) {
      for (const x of s.kind === 'proposals' ? s.items : []) {
        // [hwpx-cowork] 2026-12-15 칸 안 새 표(표 고치기 cell_paragraphs 의 {table})의 꼴 이름·edits 안 꼴 이름도 꼴 JSON 으로 — 본문 새 표와 같게(그림이 든 고정 꼴은 그림을 첨부로: lookPictures)
        if (x.input?.type === 'table_edit' && (x.input.tableEdit?.ops || []).some((o) => o?.op === 'cell_paragraphs' && (o.paragraphs || []).some((e) => e?.table && ((e.table.look && !e.table.look.kind) || (e.table.edits || []).some((q) => q?.op === 'look' && q.look && !q.look.kind))))) {
          try {
            const pictures = new Map(); let imageBytes = 0;
            const ops = [];
            for (const o of x.input.tableEdit.ops) {
              if (o?.op !== 'cell_paragraphs') { ops.push(o); continue; }
              const paragraphs = [];
              for (const e of o.paragraphs || []) {
                if (!e?.table) { paragraphs.push(e); continue; }
                const t = { ...e.table };
                if (t.look && !t.look.kind) {
                  const lk = t.look;
                  const b = await bundle(aidOf(lk.attachment_id));
                  if (lk.skeleton != null) t.look = await lookOf(lk);
                  else {
                    if (!Object.hasOwn(b.looks, lk.name)) throw new Error(`선택한 skill에 요청한 표 꼴(「${lk.name}」)이 없습니다 — 있는 꼴: ${Object.keys(b.looks).slice(0, 30).join(' · ') || '(없음)'}`);
                    const parsed = TableLookSchema.safeParse(b.looks[lk.name]);
                    if (!parsed.success) throw new Error('저장된 표 꼴의 형식이 맞지 않습니다');
                    const look = parsed.data; delete look.columns;
                    if (look.kind !== 'grid' && t.totalRow != null) { delete t.totalRow; notes.push({ op: x.index, note: `ops[${x.index}] 참고(표 꼴): 「${lk.name}」은 고정 꼴이라 합계 줄이 없어 total_row 를 뺐습니다` }); }
                    await keepDecorPictures(b, look, lk, x.index, notes);
                    for (const row of look.cells || []) for (const cell of row) for (const pic of cell?.pictures || []) {
                      if (pictures.has(pic.image)) continue;
                      const { asset } = await b.image(pic.image);
                      imageBytes += asset.bytes.length;
                      if (imageBytes > 32 * 1048576) throw new Error('표에 넣을 그림의 전체 크기가 32MB를 넘습니다');
                      pictures.set(pic.image, asset);
                    }
                    t.look = look;
                  }
                }
                if ((t.edits || []).some((q) => q?.op === 'look' && q.look && !q.look.kind)) {
                  const edits = [];
                  for (const q of t.edits) edits.push(q?.op === 'look' && q.look && !q.look.kind ? { op: 'look', look: await lookOf({ attachment_id: e.table.look?.attachment_id, ...q.look }) } : q);
                  t.edits = edits;
                }
                paragraphs.push({ ...e, table: t });
              }
              ops.push({ ...o, paragraphs });
            }
            x.input = { ...x.input, tableEdit: { ...x.input.tableEdit, ops } };
            if (pictures.size) x.lookPictures = pictures;
          } catch (e) { errors.push({ index: x.index, error: `ops[${x.index}] table: 칸 안 새 표의 꼴을 읽지 못했습니다 — ${e?.message || e}` }); }
          continue;
        }
        if (x.input?.type === 'table_edit' && (x.input.tableEdit?.ops || []).some((o) => o?.op === 'look')) {
          try {
            const ops = [];
            for (const o of x.input.tableEdit.ops) ops.push(o?.op === 'look' ? { op: 'look', look: o.look?.kind ? o.look : await lookOf(o.look || {}) } : o);
            x.input = { ...x.input, tableEdit: { ...x.input.tableEdit, ops } };
          } catch (e) { errors.push({ index: x.index, error: `ops[${x.index}] table_edit: 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); }
          continue;
        }
      }
      for (const x of s.kind === 'proposals' ? s.items : []) {
        // [hwpx-cowork] 2026-12-04 새 표의 edits 안 {op:'look', look:{name}|{skeleton}} 도 꼴 JSON 으로 푼다(영등포 실측: 'TABLE_LOOK 표 꼴이 풀리지 않았습니다' 2회)
        if (x.input?.type === 'table' && Array.isArray(x.input.table?.edits) && x.input.table.edits.some((o) => o?.op === 'look' && o.look && !o.look.kind)) {
          let lookAt = 0;   // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 edits 의 꼴인지
          try {
            const edits = [];
            for (const [k, o] of x.input.table.edits.entries()) { lookAt = k; edits.push(o?.op === 'look' && o.look && !o.look.kind ? { op: 'look', look: await lookOf({ attachment_id: x.input.table.look?.attachment_id, ...o.look }) } : o); }
            x.input = { ...x.input, table: { ...x.input.table, edits } };
          } catch (e) { errors.push({ index: x.index, error: `ops[${x.index}] table: edits[${lookAt}] 의 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); continue; }
        }
        const lk = x.input?.type === 'table' ? x.input.table?.look : null;
        if (!lk || typeof lk !== 'object' || lk.kind) continue;
        try {
          const b = await bundle(aidOf(lk.attachment_id));
          if (!Object.hasOwn(b.looks, lk.name)) throw new Error(`선택한 skill에 요청한 표 꼴(「${lk.name}」)이 없습니다 — 있는 꼴: ${Object.keys(b.looks).slice(0, 30).join(' · ') || '(없음 — /서식고치기로 tables를 주어 다시 배운다)'}`);
          // [hwpx-cowork] 2026-12-04 가져온 묶음도 직접 입력과 같은 꼴로 검사한다. 예전 꼴의 열 제목은 제안에 복사하지 않는다.
          const parsed = TableLookSchema.safeParse(b.looks[lk.name]);
          if (!parsed.success) throw new Error('저장된 표 꼴의 형식이 맞지 않습니다');
          const look = parsed.data;
          delete look.columns;
          // [hwpx-cowork] 2026-12-10 고정 꼴(fixed)에는 합계 줄이 없다 — total_row 는 거절하지 않고 빼고 알린다(§39.1)
          if (look.kind !== 'grid' && x.input.table.totalRow != null) { const { totalRow, ...rest } = x.input.table; x.input = { ...x.input, table: rest }; notes.push({ op: x.index, note: `ops[${x.index}] 참고(표 꼴): 「${lk.name}」은 고정 꼴이라 합계 줄이 없어 total_row 를 뺐습니다` }); }
          await keepDecorPictures(b, look, lk, x.index, notes);
          const pictures = new Map();
          let imageBytes = 0;
          for (const row of look.cells || []) for (const cell of row) for (const pic of cell?.pictures || []) {
            const { asset } = await b.image(pic.image);
            imageBytes += asset.bytes.length;
            if (imageBytes > 32 * 1048576) throw new Error('표에 넣을 그림의 전체 크기가 32MB를 넘습니다');
            pictures.set(pic.image, asset);
          }
          if (pictures.size) x.lookPictures = pictures;
          x.input = { ...x.input, table: { ...x.input.table, look } };
        } catch (e) { errors.push({ index: x.index, error: `ops[${x.index}] table: 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); }
      }
      // [hwpx-cowork] 2026-12-11 skeleton·insert_document 의 fill 안 op 의 표 꼴 이름({name}|{skeleton}) → 꼴 JSON(edit 의 table·table_edit 과 같게 — server/fill-ops.js 가
      // 원본 사본에 반영할 때는 이 풀기를 다시 하지 않는다). attachment_id 를 생략하면 그 넣기 op 의 첨부(.skill), 그다음 문서에 지정한 skill. 그림이 든 꼴은 넣은 뒤 edit 의 table 로
      for (const op of ['solo_layout', 'structure'].includes(s.kind) ? s.ops || [] : []) {
        if (!['skeleton', 'insert_document'].includes(op.op) || !Array.isArray(op.fill) || !op.fill.some((x) => x && typeof x.op === 'string')) continue;
        const named = (lk) => lk && typeof lk === 'object' && !lk.kind && (lk.name != null || lk.skeleton != null);
        const resolve = async (lk) => {
          const ref = { ...lk, attachment_id: lk.attachment_id ?? op.attachment_id };
          if (ref.name != null) {
            const b = await bundle(aidOf(ref.attachment_id));
            if ((b.looks?.[ref.name]?.cells || []).some((row) => (row || []).some((c) => c?.pictures?.length))) throw new Error(`표 꼴 「${ref.name}」 에 그림이 든 칸이 있다 — 그림이 든 표는 넣은 뒤 edit 의 {op:'table', look:{name}} 으로 넣는다`);
          }
          return lookOf(ref);
        };
        const fill = [];
        for (const [k, it] of op.fill.entries()) {
          try {
            if (it?.op === 'table' && named(it.look)) fill.push({ ...it, look: await resolve(it.look) });
            else if (it?.op === 'table_edit' && Array.isArray(it.ops) && it.ops.some((o) => o?.op === 'look' && named(o.look))) {
              const ops = [];
              for (const o of it.ops) ops.push(o?.op === 'look' && named(o.look) ? { ...o, look: await resolve(o.look) } : o);
              fill.push({ ...it, ops });
            } else fill.push(it);
          } catch (e) { const at = s.index ?? s.indexes?.[s.ops.indexOf(op)] ?? s.indexes?.[0]; errors.push({ index: at, error: `ops[${at}] ${op.op}: fill[${k}] ${it?.op} 의 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); fill.push(it); }
        }
        op.fill = fill;
      }
      // [hwpx-cowork] 2026-12-04 XML 뼈대: 이름 → 묶음 안 뼈대 HWPX 경로(resource). 모델이 낸 resource 는 믿지 않고 이름으로 다시 정한다
      if (s.kind === 'solo_layout') for (const op of s.ops) {
        if (op.op !== 'skeleton') continue;
        try { op.attachment_id = aidOf(op.attachment_id); op.resource = (await bundle(op.attachment_id)).skeleton(op.name).resource; }
        catch (e) { errors.push({ index: s.index, error: `ops[${s.index}] skeleton: 뼈대를 읽지 못했습니다 — ${e?.message || e}` }); continue; }
        // [hwpx-cowork] 2026-12-19 L1 — 뼈대의 예시 범위 시작(manifest skeletons[].from, 예시 1 의 것만): new_section·page_setup 이 그 자리에 유효한 쪽 설정을 세운다(engine/page-layout.js skeletonAt)
        delete op.source_from;
        try { const meta = (await bundle(op.attachment_id)).skeleton(op.name).meta; if ((Number(meta?.example) || 1) === 1 && /^s\d+\/p\d+$/.test(String(meta?.from || ''))) op.source_from = String(meta.from); } catch { /* 모르면 예시 첫 문단 기준 */ }
        // [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔이 예시 자리의 것이면(같은 꼴이 예시에서 쪽 중간에서도 시작) 빼고 넣는다 — 판정은 서버(예시 조판, 묶음마다 기억).
        // page_break_before 를 준 op 는 그 뜻대로(true = 새 쪽, false = 늘 뺌). 판정이 실패해도 넣기는 막지 않는다(예전대로 뼈대 그대로)
        delete op.lead_break;
        if (op.page_break_before == null) {
          try {
            const b = await bundle(op.attachment_id); const sk = b.skeleton(op.name);
            const d = await skeletonLeadDecision(this.cfg, b, sk.meta, sk.resource);
            if (d?.drop) op.lead_break = { drop: true, starts: d.starts, of: d.of };
          } catch { /* 판정 못 함 — 뼈대 그대로 */ }
        }
        // [hwpx-cowork] 2026-12-04 뼈대 edits 안 {op:'look', look:{name}|{skeleton}} = 꼴 이름 → 꼴 JSON(attachment_id 를 생략하면 그 뼈대의 묶음 — 영등포 실측 TABLE_LOOK 2회)
        if (Array.isArray(op.edits) && op.edits.some((e) => (e?.ops || []).some((o) => o?.op === 'look' && o.look && !o.look.kind))) {
          let lookAt = '';   // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 edits 의 몇째 ops 꼴인지
          try {
            const edits = [];
            for (const [i, e] of op.edits.entries()) {
              const ops = [];
              for (const [j, o] of (e?.ops || []).entries()) { lookAt = `edits[${i}].ops[${j}]`; ops.push(o?.op === 'look' && o.look && !o.look.kind ? { op: 'look', look: await lookOf({ attachment_id: op.attachment_id, ...o.look }) } : o); }
              edits.push({ ...e, ops });
            }
            op.edits = edits;
          } catch (e) { errors.push({ index: s.index, error: `ops[${s.index}] skeleton: ${lookAt || 'edits'} 의 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); }
        }
      }
      if (s.kind === 'figure' && s.input?.skillImage) {
        const { aid, name } = s.input.skillImage;
        try {
          const b = await bundle(aid);
          const { meta, asset } = await b.image(name);
          const { skillImage, ...rest } = s.input;
          s.input = { ...rest, imageBase64: asset.bytes.toString('base64'), fileName: asset.file, widthMm: rest.widthMm ?? meta.width_mm, align: rest.align ?? meta.align };
        } catch (e) { errors.push({ index: s.index, error: `ops[${s.index}] figure: skill 그림을 읽지 못했습니다 — ${e?.message || e}` }); }
      }
    }
    // [hwpx-cowork] 2026-12-04 옛 첨부의 뼈대·표·그림 역할 이름에 연락처가 있어도 이름 조회 오류에 그대로 싣지 않는다.
    return errors.map(e => ({ ...e, error: maskText(e.error) }));
  },

  /**
   * 저장 전 검사(2026-11-17 §10.4 나-4): 사본에서 이 호출의 제안을 만들어 본다(반영·조판은 하지 않는다) → { failed: [{ op, error }], skipped? }.
   * 만들 제안이 없거나(메모·답글·거두기만) 문서가 크거나 시간 한도를 넘으면 건너뛴다 — 그때는 저장 단계 실패를 되돌림(_agentRollback)이 맡는다.
   * 비용: 사본 직렬화·읽기(10쪽 연습 보고서 9ms) + 제안 만들기(그림은 72dpi 로 그린다)
   */
  // [hwpx-cowork] 2026-12-21 C0 deadline(절대 시각 ms — 한 호출 전체 한도 안), snap(이미 잡은 사본 — _previewSnap)
  // partial(dry_run 의 뒤처리만): 시간 한도로 멈췄어도 그때까지 만들어 본 op 의 실패를 돌려준다 — 저장 길은 예전처럼(멈추면 실패 없음 → 저장 단계가 되돌림)
  async _agentPreflight(id, { rid, steps, author, bundle = false, deadline = null, snap: given = null, partial = false }) {
    if (!steps.some((s) => ['proposals', 'structure', 'alternatives', 'chart', 'figure'].includes(s.kind))) return { failed: [] };
    if (deadline != null && deadline - Date.now() < 500) return { failed: [], skipped: '시간 한도' };
    try {
      const snap = given ? { bytes: given.bytes, meta: structuredClone(given.meta) } : await this._previewSnap(id);
      if (!snap) return { failed: [], skipped: 'big' };
      // [hwpx-cowork] 2026-12-10 서식 묶음: 만들기에 더해 이 호출의 제안만 차례대로 반영해 본다(묶음째 반영이 될지 — 시간 한도는 dry_run·완료 막기의 반영 검사와 같다,
      // server/page-estimate.js estimateLimits checkBudgetMs — 30ms 마다 물러나며 돈다)
      const lim = estimateLimits(this.cfg);
      const own = Date.now() + (bundle ? Math.max(lim.budgetMs, lim.checkBudgetMs || 0) : PREFLIGHT_MS);
      const sim = await this._simulateAll(id, { bytes: snap.bytes, meta: snap.meta, rid: rid != null ? Number(rid) : null, pids: [], steps, author, deadline: deadline != null ? Math.min(own, deadline) : own, createOnly: !bundle, onlyMade: bundle });
      // [hwpx-cowork] 2026-12-21 C0 dry_run 뒤처리(partial)는 멈췄어도 그때까지 만들어 본 op 의 실패를 알린다(같은 만들기라 저장 때도 실패한다), reached = 만들어 본 op
      if (sim.abort) return { failed: partial && !bundle ? sim.failed : [], reached: sim.reached || [], layouts: sim.layouts || [], skipped: sim.abort, ...(bundle && sim.applyFailed?.length ? { applyFailed: sim.applyFailed } : {}) };
      return { failed: sim.failed, reached: sim.reached || [], layouts: sim.layouts || [], ...(bundle && sim.applyFailed?.length ? { applyFailed: sim.applyFailed } : {}) };
    } catch (e) {
      // 검사는 덤이다 — 검사가 깨져도 저장은 되돌림으로 지킨다
      console.error('[저장 전 검사]', e?.stack || e);
      return { failed: [], skipped: String(e?.message || e).slice(0, 120) };
    }
  },

  /**
   * [hwpx-cowork] 2026-12-02 칸 안 그림(표 고치기 제안 cell_paragraphs 의 figure — server/mcp2/ops.js, 사용자 지시 '표 안 편집 = 본문 편집'): svg 글·svg 첨부는
   * 본문 그림(proposeFigure)과 같은 셈으로 PNG 를 그려 그림 첨부로 바꾼다. 보일 폭: 모델이 width_mm 을 주었으면 그 폭(칸보다 넓으면 엔진이 거절), 아니면 svg 고유 폭을
   * 칸 안쪽 폭 안으로(fit — engine/doc.js _cellObjectMakers). put(그린 것, figure, { svgAid }) → { aid, svgAid? } (저장 = 실제 첨부, 흉내 = 임시 첨부).
   * 입력은 고치지 않고 바꾼 사본을 돌려준다(바꿀 것이 없으면 같은 것)
   */
  async _cellFigureInput(id, input, attachments, { dpi = 300, put }) {
    if (input?.type !== 'table_edit' || !Array.isArray(input.tableEdit?.ops)) return input;
    const svgOf = (f) => {
      if (f.svg != null) return { svg: String(f.svg), svgAid: null };
      if (f.aid == null) return null;
      const a = (attachments || []).find((x) => String(x.aid) === String(f.aid));
      if (a && (/\.svg$/i.test(a.name || '') || /\.svg$/i.test(a.file || ''))) return { svg: this.attach.bytes(id, a).toString('utf8'), svgAid: String(a.aid) };
      return null;
    };
    const place = String(input.tableEdit.table || '').split('#')[0];
    let changed = false;
    const ops = [];
    for (const o of input.tableEdit.ops) {
      if (o?.op !== 'cell_paragraphs' || !Array.isArray(o.paragraphs) || !o.paragraphs.some((e) => e?.figure)) { ops.push(o); continue; }
      const paragraphs = [];
      for (const e of o.paragraphs) {
        const f = e?.figure; const src = f ? svgOf(f) : null;
        if (!src) { paragraphs.push(e); continue; }
        const r = await this._renderFigure(id, { svg: src.svg, widthMm: f.widthMm, afterRef: place }, { dpi });
        const made = await put(r, f, src);
        const { svg, ...rest } = f;
        const w = Number(r.widthMm);
        paragraphs.push({ ...e, figure: { ...rest, aid: made.aid, ...(made.svgAid ? { svgAid: made.svgAid } : {}), ...(Number.isFinite(w) ? { widthMm: Math.max(5, Math.min(300, w)) } : {}), ...(f.widthMm == null ? { fit: true } : {}) } });
        changed = true;
      }
      ops.push({ ...o, paragraphs });
    }
    return changed ? { ...input, tableEdit: { ...input.tableEdit, ops } } : input;
  },

  /**
   * 요청의 선점 상태만 → { doc_id, request_id, attempt, status, mine(이 세션이 맡고 있는가), expired(맡은 시간이 끝났는가) }. 문서를 읽지 않는다.
   * 실행기의 도구 연결(server/codex-mcp.js)이 쓰기 직전에 취소·다시 요청·선점 상실을 볼 때 쓴다 — 예전 연결의 그 확인은 get_request(요청 내용 전체를 만든다)라
   * 조각이 많은 문서에서는 쓰기마다 2초 가까이 걸렸다(2026-11-16 실제 실행: 서버 처리 2.5초인 edit 의 왕복이 4.35초)
   */
  agentClaimState(id, rid, user, session = null) {
    this.assertDocRead(id, user);
    const meta = this._metaView(id); const r = this._req(meta, rid);   // 선점 상태만 본다 — 읽기 전용 meta
    const claim = this._agentFields(r, user, session).claim;
    // [2026-12-03] 실행기 제어 REST(예전 연결의 get_request 대신 — server/worker.js): 맡은 시간 끝(expires)·질문한 시도(asked_attempt)·요청자(by — 개인 지침)·
    // 요청의 실행 설정(run_settings)·지시를 볼 수 없는 요청(instruction_hidden)·실패 사유(error). 앞 여섯 칸(문서·요청·시도·상태·mine·expired)은 그대로
    const hidden = !(this._canEditRequest(user, r) || this._sharesWith(user.name, r.by, r));
    return { doc_id: id, request_id: r.rid, attempt: this._attempt(r), status: r.status, mine: !!claim?.mine, expired: claim ? !!claim.expired : true,
      expires: claim?.expires ?? null, asked_attempt: !hidden && r.clarifications?.length ? r.clarifications.at(-1).attempt : null, by: r.by ?? null,
      run_settings: r.options?.runSettings ?? null, instruction_hidden: hidden, error: r.error || null,
      ...(!hidden && r.chat?.thread ? { thread: r.chat.thread } : {}) };   // [2026-12-23] 어느 대화의 차례인가 — 실행기 세션의 기억을 대화마다(server/runner-sessions.js)
  },

  /**
   * 쓰기 없이 끝내기: summary(변경이 필요 없었으면 noChangesReason) → 완료, error → 실패 기록.
   * summary 와 error 를 함께 주고 이 요청에 저장된 결과(대기·반영된 제안, 메모, 결과 파일 — service._hasRequestResults)가 있으면 완료로 닫고
   * error 는 요약 끝 '못 한 것: …'으로 붙인다(2026-11-17 작업 Q — REPORT-G3.md 문제 1: Z01 은 제안 29·메모 2 를 저장한 뒤 finish({summary, error})로 끝내
   * 요청이 '실패', 요약이 「AI 처리 실패」가 됐다 — 목표 6쪽은 못 맞췄지만 9쪽 결과는 쓸모 있었다. 실패로 닫으면 결과는 남아도 요약을 잃고 '다시 요청'만 권한다).
   * 결과가 없거나 summary 없이 error 만이면 예전처럼 실패. 실행기의 실패 보고·예전 연결(complete_request·fail_request)은 이 길을 지나지 않는다
   */
  async agentFinish(id, rid, { summary = null, noChangesReason = null, error = null, session = null } = {}, user, agent) {
    const err = error != null && String(error).trim() !== '' ? String(error).trim() : null;
    const sum = summary != null && String(summary).trim() !== '' ? String(summary).trim() : null;
    let view = null; let partial = false;
    // [hwpx-cowork] 2026-12-10 서식 점검: 결과를 남긴 요청을 완료할 때 넘침·번호 항목이 남았으면 한 번 미룬다(edit 의 done 과 같은 길 — server/format-check-service.js)
    if (!err && rid != null) { const held = await this._finishCheck(id, rid, { user, agent, session, summary: sum || (noChangesReason != null ? String(noChangesReason) : null) }); if (held) return held; }
    if (err && sum) {
      let has = false;
      try { const meta = this._meta(id); has = this._hasRequestResults(meta, this._req(meta, rid)); } catch (e) { if (!e?.code) throw e; }
      if (has) {
        // 요약 길이(finish summary 2,000자)를 넘지 않게 — 못 한 것(error ≤ 500자)은 그대로 두고 앞 요약을 줄인다
        const tail = ` 못 한 것: ${err}`; const room = FINISH_SUMMARY_MAX - [...tail].length;
        const head = [...sum].length > room ? `${[...sum].slice(0, room - 1).join('')}…` : sum;
        try { view = await this.completeRequest(id, rid, { summary: head + tail, session }, user, agent); partial = true; }
        catch (e) { if (e?.code !== 'NO_RESULTS') throw e; }   // 그 사이 결과가 사라졌으면(사람이 모두 거절 등) 예전처럼 실패로
      }
    }
    if (!view) view = err
      ? await this.failRequest(id, rid, { error: err, session }, user, agent)
      : await this.completeRequest(id, rid, { summary: summary || undefined, noChangesReason: noChangesReason || undefined, session }, user, agent);
    // completed: 지침이 이 값을 본다(2026-11-17 §10.4 나-13 — edit 의 done 영수증과 같은 이름)
    return dropEmpty({ request_id: view.rid, status: view.status, completed: view.status === 'done', summary: view.summary, error: view.error, proposals: view.proposals?.length || null, memos: view.comments?.length || null,
      note: partial ? '저장한 결과가 있어 완료로 닫았습니다 — error 는 요약 끝 「못 한 것」에 붙였습니다' : null });
  },
};
// 쪽 수 어림(agentEstimate — server/page-estimate.js, 2026-11-17 §10.4 나-7)도 같이 섞는다(server/service.js 를 고치지 않게)
Object.assign(agentServiceMethods, pageEstimateMethods);
// 서식 점검(server/format-check-service.js, 2026-12-10 §5.3)
Object.assign(agentServiceMethods, formatCheckMethods);
// 자기 대기 제안 거두기·edit 한 호출 되돌림(server/proposal-withdraw.js, 2026-11-17 §10.4 나-4)
Object.assign(agentServiceMethods, withdrawMethods);
// [hwpx-cowork] 2026-12-11 skeleton·insert_document 의 fill 에 든 edit op 를 원본 사본에 반영(server/fill-ops.js — editPageLayout 의 options.fillOps)
Object.assign(agentServiceMethods, fillOpsMethods);
