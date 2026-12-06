// 새 MCP 연결(server/mcp2.js)의 서비스 쪽 — Service.prototype 에 섞는다(server/service.js 끝). docs/MCP_REDESIGN_2026-11-16.md
//   agentTake(맡기) · agentBrief(요청 내용 — 짧게) · agentRead(읽기 보기) · agentEdit(ops 를 제안으로) · agentFinish(완료·실패)
// 문서를 바꾸는 일은 모두 지금 있는 서비스 길(proposeMany·propose·addMemo·completeRequest …)로 한다 — 여기서는 읽고, 풀고, 영수증을 줄일 뿐이다.
// 주의: _read·_tx 는 문서별 대기열이라 겹쳐 부르면 멈춘다(server/store.js withDoc) — _read 안에서는 대기열을 타는 서비스 메서드를 부르지 않는다.
import { createHash } from 'node:crypto';
import { agencyBundle, TableLookSchema, tablePictureInput } from '../agency-look.js';
import { HwpxDoc } from '../../engine/doc.js';
import { extractTableLook } from '../../engine/agency/table-look.js';
import { docBytesSync, containerFromBytesSync } from '../../engine/toc.js';
import { editPageLayout, elements } from '../../engine/page-layout.js';
import { HwpxContainer } from '../../engine/container.js';
import { ServiceError } from '../service.js';
import { needsFormatting } from '../ai.js';
import { imageForModel } from '../image-convert.js';
import { docMap, textLines, pageLines, layoutLines, outlineLines, tableLines, cellLines, rangePicker } from './views.js';
import { tsvTableLines, pageTsvLines, findTsvLines } from './tsv-view.js';
import { editTargetLines } from './edit-targets.js';
import { parseOps, prepareOps, opsGuide, opGuide, lookGuide, nativeChartAsked, NATIVE_CHART_TODO, GRID_OPS, borrowStyles } from './ops.js';
import { standardStyleNames } from '../../engine/page-layout.js';
import { namedStyle, styleDefinitions, styleUsage, styleHeading, styleDetail } from '../../engine/formatting.js';
import { pageEstimateMethods } from '../page-estimate.js';
import { withdrawMethods, pidRanges } from '../proposal-withdraw.js';
import * as MT from '../memotext.js';
import { replaceRange, rangeConflicts, shortText } from './apply-check.js';
import { captionPlaceText } from '../../engine/caption-place.js';
import { codeLines } from '../../engine/codes.js';   // [hwpx-cowork] 2026-12-04 read(view='codes')
import { readPreview, PREVIEW_GUIDE } from './preview.js';   // [hwpx-cowork] 2026-12-04 read(view='preview')
import { readImages } from './pictures.js';   // [hwpx-cowork] 2026-12-04 read(view='images')
import { SKILL_OPS, SkillSaveSchema, SkillUpdateSchema, SKILL_BRIEF, SKILL_GUIDE, runSkillOp, maskText } from '../agency-skill.js';
import { agencySkillOn } from '../agency-flag.js';
import { readAgencyProfile } from '../agency-example.js';
import { resolveWritingOps } from '../agency-writing.js';
import { openSkillArchive } from '../skill-archive.js';

const VERIFY_NOTE = Symbol.for('hwpx-cowork.verifyNote');
const STOP = new Set(['REQUEST_CLOSED', 'ATTEMPT_CHANGED', 'CLAIMED', 'CLAIM_REQUIRED', 'NOT_OWNER']);
const BRIEF_CONTEXT_CHARS = 6000;
// 완료 막기 안내(agentEdit done — 2026-11-17 REPORT.md 문제 1)
const BLOCKED_NOTE = '요청을 완료하지 않았습니다(저장은 됐다) — [모두 반영]하면 apply_failed 의 제안이 실패한다. withdraw 로 그 제안을 거두고 고쳐 다시 내거나, 먼저 반영돼야 할 제안이 앞 번호가 되게 다시 낸 뒤 done 을 다시 준다';
/** pages.apply_failed(반영에서 실패할 제안)를 영수증 맨 위 칸으로도 올린다 — pages 안에 묻혀 모델이 지나치지 않게(2026-11-17 같은 문제). v3 는 _withApplyCheck 가 apply_check 와 함께 한다(2026-11-20 §19) */
const liftFailed = (o) => (o?.pages?.apply_failed?.length ? { apply_failed: o.pages.apply_failed, ...o } : o);
// 한 호출은 다 저장되거나 하나도 저장되지 않는다(2026-11-17 — docs/MCP_REDESIGN_2026-11-16.md §10.4 나-4)
const NOT_SAVED = '저장하지 못할 op 가 있어 아무것도 저장하지 않았습니다 — failed 의 op 를 고쳐 ops 전체를 다시 내세요';
// 저장 전 검사(사본에서 만들어 보기)의 한도: 쪽 수 어림(server/page-estimate.js LIMITS)과 같은 문서 크기·시간. 넘으면 검사 없이 저장하고 실패하면 되돌린다
const PREFLIGHT_MAX_CHARS = 6_000_000;
const PREFLIGHT_MS = 6000;
// finish 의 summary 한도(server/mcp2.js finish inputSchema 와 같다) — summary·error 를 함께 받아 완료로 닫을 때 합친 요약도 이 안에서(agentFinish)
const FINISH_SUMMARY_MAX = 2000;
// 문서 전체 대상인데 본문이 이만큼 이하면 끊지 않고 다 싣는다 — 2026-11-16 밤 실험에서 8,600자 문서가 116/141줄에서 끊겨 12건 가운데 6건이 이어 읽기를 한 번 더 불렀다
const BRIEF_WHOLE_CHARS = 12000;
/** 이 지침(표준서식 작성 지침)의 예전 도구 이름을 새 연결의 op 로 읽는 법 — read view='guide' 응답 앞에 붙인다 */
const GUIDE_NAMES_NOTE = "이 지침의 도구 이름은 예전 연결의 것이다. 새 연결에서는 이렇게 읽는다: propose_insert(after_ref, paragraphs) → edit 의 {op:'insert', after, paragraphs:[{text, style}]}(blank=true → text:''), format.styleId → style(스타일 이름), get_formatting → read(view='format', at), propose_changes → {op:'replace'}, propose_table → {op:'table'}, propose_table_edit → {op:'table_edit'}, propose_figure → {op:'figure'}(차트·그래프도 그림으로 직접 그린다), propose_toc_update → {op:'toc'}, read_document → read, get_writing_guide(part='spec') → read(view='guide', id='spec'). 표 앞 단위 줄·표 아래 주석 → table 의 unit·notes(insert 로 따로 넣지 않는다), 문단·절 지우기·옮기기 → {op:'delete_paragraphs'}·{op:'move_paragraphs'}, 같은 낱말 모두 바꾸기 → {op:'replace_all'}.";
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
function cellOfAt(doc, at) {
  const addr = cellAddress(at);
  if (addr) {
    const t = doc.tables().find((x) => x.key === addr.table);
    const c = t?.cells.find((x) => addr.row >= x.row && addr.row < x.row + x.rowSpan && addr.col >= x.col && addr.col < x.col + x.colSpan);
    if (!c) throw new ServiceError(t ? 'NO_CELL' : 'NO_TABLE', t ? `표 ${addr.table} 에 (${addr.row}, ${addr.col}) 칸이 없습니다(${t.rows}×${t.cols}, 0부터)` : `표를 찾지 못했습니다: ${addr.table}(read view='tables')`);
    return { t, c, mark: null };
  }
  if (typeof at !== 'string' || !/^s\d+\/p\d+(?:\/n\d+)+$/.test(at.trim())) return null;
  const ref = at.trim();
  for (const t of doc.tables()) { const c = t.cells.find((x) => x.refs.includes(ref)); if (c) return { t, c, mark: ref }; }
  return null;
}

const TODO = {
  review: () => '문제점·개선점은 edit 의 memo 로, 꼭 고칠 표현만 replace 로 남긴다.',
  suggest: (count) => (count > 1 ? `edit 의 alternatives(at=target.ref, find=대상 글, options ${count}개)로 서로 다른 안을 낸다.` : '대상 글을 대신할 추천 문장 하나를 edit 의 replace(at=target.ref, find=대상 글)로 낸다(선택지를 여럿 만들지 않는다).'),
  polish: () => '기준에 맞게 고칠 곳만 replace 로 남긴다(문단을 통째로 다시 쓰지 않는다). 수치·사실 확인이 필요하면 memo.',
  instruct: () => '지시에 맞는 op 를 edit 한 번에 모아 낸다(op 꼴은 edit 도구 설명).',
  fill_table: () => "edit 의 replace(at={table,row,col}, find=칸의 지금 글(빈 칸은 ''), with=첨부 근거 값).",
  make_table: () => 'edit 의 table(after=target.ref, rows, header_rows, caption=제목만) — 첨부 수치로.',
  insert: () => 'edit 의 insert(after=target.ref, paragraphs).',
};
// 문서 대화(채팅)의 차례(2026-11-29 — server/chat.js): 모드마다 할 일 한 줄. 답은 done·finish summary(2000자) — 대화 창에 AI 의 답으로 보인다
const CHAT_TODO = {
  ask: '이 요청은 문서 대화의 질문이다 — 문서를 고치지 않는다(edit 를 부르지 않는다). 필요한 곳만 read 로 읽고 finish 의 summary 에 사용자에게 하는 답을 쓴다(2000자까지, 근거가 된 문서 자리를 함께 밝힌다).',
  review: "이 요청은 문서 대화의 검토다 — 글은 고치지 않고 의견은 edit 의 {op:'memo'} 로 그 자리에 남긴다. done 에 사용자에게 하는 답(중요한 의견부터 요약)을 쓴다.",
  edit: '이 요청은 문서 대화의 한 차례다 — chat.history(앞 대화)를 이어 instruction 대로 결과를 edit 로 내고, done 에 사용자에게 하는 답(무엇을 어디에 바꿨는지·확인할 점)을 쓴다. 고칠 것 없이 답만 하면 되는 말이면 finish 의 summary 로 답한다.',
};
const CHAT_COMMON = 'chat.instructions 는 요청자가 고른 기본 프롬프트·skill 지침이다 — instruction 범위 안에서 따른다.';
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
/** 개체 → 본문 결과(영수증용 — 버린 줄은 종류별 수와 보기 몇 개만) */
function compactReports(reports) {
  const n = (v) => Number(v || 0).toLocaleString('ko-KR');
  // removed = 본문으로 옮기고 지운 글상자·선, removed_rest = 옮기지 못해 남았다가 함께 지운 개체(remove_rest·합친 delete_objects), kept = 그래도 남긴 개체
  // 2026-11-17 안전장치(engine/flow.js): backgrounds = 쪽 배경 그림을 지웠는지·글 뒤로 보냈는지, warning = 옮긴 글 영역에 겹치는 글 앞 개체(글을 가릴 수 있다),
  // numbers = 숫자 토큰 보존 검사를 지난 수(붙거나 갈라지면 제안이 만들어지지 않는다)
  const bgText = (b) => (!b ? null : [b.removed ? `${n(b.removed)}장 지움` : '', b.behind ? `${n(b.behind)}장 글 뒤로${b.content ? `(내용으로 보여 지우지 않음 ${n(b.content)}장)` : ''}` : ''].filter(Boolean).join(' · ') || null);
  const coverText = (c) => (!c?.count ? null : `글 앞 개체 ${n(c.count)}개가 옮긴 글 영역에 겹친다(${c.items.map((x) => `${x.ref} ${x.name} ${x.mm}mm`).join(' · ')}${c.count > c.items.length ? ' …' : ''}) — 글을 가릴 수 있다: remove_rest 로 지우거나, 쪽 배경이면 background:'behind'`);
  return (reports || []).map((r) => (r.skeleton ? dropEmpty({ skeleton: r.skeleton, after: r.after, paragraphs: r.paragraphs, tables: r.tables || null, figures: r.figures || null, charts: r.charts || null, into_empty: r.into_empty || null,
      edited: r.edited?.length ? r.edited.map((e) => e.table) : null })   // [hwpx-cowork] 2026-12-04 XML 뼈대 넣기
    : r.like ? dropEmpty({ table: r.table, like: r.like, rows: r.rows, cols: r.cols, after: r.after })   // 2026-12-03 예시 표 모양 새 표(table_like)
    // [hwpx-cowork] 2026-12-03 작성자가 최종 호출에서 빠진 자리를 확인할 수 있게 엔진이 찾은 이름도 넘긴다.
    : r.inserted ? dropEmpty({ document: r.inserted, after: r.after, paragraphs: r.paragraphs, tables: r.tables || null, figures: r.figures || null, charts: r.charts || null, shapes: r.shapes || null, chars: r.chars, memos_dropped: r.memos || null, first: r.first, unfilled_slots: r.unfilled_slots })
    : dropEmpty({ tables: r.tables, paragraphs: r.paragraphs, removed: r.removed, removed_rest: r.removedRest || null, kept: r.kept || null,
    backgrounds: bgText(r.backgrounds), warning: coverText(r.covering),
    dropped: r.dropped.length ? { count: r.dropped.length, why: [...new Set(r.dropped.map((d) => d.why))].join('·'), sample: r.dropped.slice(0, 5).map((d) => clip(d.text, 20)) } : null,
    // 쪽을 넘어 이은 표(join_pages 기본 true — 되풀이 머리행은 dropped 의 '되풀이 머리행'으로 센다)
    joined: r.tables.some((t) => t.pages > 1) ? `쪽을 넘는 표 ${r.tables.filter((t) => t.pages > 1).length}개를 한 표로 이었다(쪽마다 따로는 join_pages:false)` : null,
    sections: r.sections[0] !== r.sections[1] ? `${r.sections[0]} → ${r.sections[1]}` : null, margins_mm: r.margins,
    numbers: r.text.numbers != null ? `숫자 ${n(r.text.numbers)}개 그대로` : null,
    text: `옮긴 글자 ${n(r.text.moved)} + 버린 글자 ${n(r.text.dropped)}${r.text.removedWithObjects ? ` + 남은 개체와 함께 지운 글자 ${n(r.text.removedWithObjects)}` : ''} = 원문 글상자·본문 글자 ${n(r.text.source)}(빠진 글자 ${r.text.lost})` })));
}

export const agentServiceMethods = {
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
  async agentBrief(id, rid, user, { session = null, budget = BRIEF_CONTEXT_CHARS } = {}) {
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
        this._isStandardFormat(doc) ? (styleRequest ? '' : "표준서식 문서 — 새 문단·표·서식을 만들 때만 read(view='guide') 를 먼저 읽는다.")
          // 표준서식 스타일이 없는 문서를 표준서식에 맞추라는 지시(2026-11-18 — 실제 Codex 실행이 스타일을 들여올 길을 몰라 칸마다 직접 서식을 줬다): 길을 한 줄로
          : (!v.instructionHidden && /표준\s*서식/.test(String(v.instruction || '')) ? "이 문서에는 표준서식 스타일이 없다 — edit 의 {op:'styles', import:'standard'} 로 들여오고 같은 호출의 format 에서 style 로 입힌다(여러 문단은 at 에 범위·표 — 스타일 이름·쓰임은 read(view='styles'))." : ''),
        v.attachments?.length ? "첨부는 read(view='attachment', id=aid) 로 읽는다." : '',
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
        attachments: (v.attachments || []).map((a) => dropEmpty({ id: a.aid, name: a.name, kind: a.kind, chars: a.chars, deleted: a.deleted || null })),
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
  async agentRead(id, { view = 'text', at = null, find = null, cursor = null, maxChars = null, item = null, detail = null, status = null, kinds = null, comparisonIds = null, session = null } = {}, user) {
    const limit = Math.max(1000, Math.min(Number(maxChars) || 20000, this.mcpLimit() - 600));
    // [hwpx-cowork 2026-12-01] 꼬리 넘김: 한도 바로 뒤에 남는 글이 한도의 1/4 이하면 이번 응답에 함께 준다(글자 수를 따로 주지 않은 읽기만, 응답 한도 안에서).
    // 운영 실행 4건 모두 21,618자 첨부를 20,000자에서 끊어 남은 1,473자를 받으려고 읽기를 한 번 더 불렀고(한 건은 그 때문에 모델 호출이 한 번 늘었다 — 입력 3.2만 토큰),
    // 본문 20,128자 뒤의 1,237자도 같은 꼴이었다(artifacts/mcp-token-perf-20261201/REPORT.md)
    const softLimit = maxChars == null ? Math.min(limit + Math.floor(limit / 4), Math.max(limit, this.mcpLimit() - 600)) : limit;
    const compact = (v) => ({ text: JSON.stringify(v) });
    const paged = ['text', 'layout', 'outline', 'tables', 'objects'];
    const targets = view === 'targets';
    if (kinds && !targets) throw new ServiceError('BAD_ARGS', "kinds는 read(view='targets')에서 사용합니다");
    if (comparisonIds && view !== 'style_profile') throw new ServiceError('BAD_ARGS', "comparison_ids는 read(view='style_profile')에서 사용합니다");
    // 앞 대화(v3 — 2026-11-30): 대화 차례 요청의 앞 차례를 필요할 때 읽는다. id = 그 요청 번호
    if (view === 'chat') {
      const rid = Number(item);
      if (!Number.isInteger(rid) || rid <= 0) throw new ServiceError('BAD_ARGS', "read(view='chat') 에는 id 에 대화 요청 번호(request_id)를 줍니다");
      const meta = this._metaView(id);
      const r = this._req(meta, rid);
      if (!r.chat) throw new ServiceError('NO_CHAT', `요청 #${rid} 은 대화 차례가 아닙니다`, 404);
      if (this._reqView(meta, r, user).instructionHidden) throw new ServiceError('FORBIDDEN', '이 요청의 대화를 볼 수 없습니다', 403);
      const out = this.chat?.readHistory(meta, r, user, { maxChars: limit, cursor });
      if (!out) throw new ServiceError('NO_CHAT', '대화를 찾지 못했습니다', 404);
      return { text: out.text };
    }
    if (paged.includes(view) || view === 'map' || targets) {
      return this._read(id, async () => {
        const { doc, meta } = await this._load(id);
        const tsv = view === 'text' || view === 'tables' || targets;
        const key = tsv ? tsvCursorKey(id, view, at, item, find, kinds) : null;
        let from = 0, offset = 0;
        if (cursor && tsv) {
          const match = /^v3:(text|tables|targets):(\d+):(\d+):(\d+):([\da-f]+)$/.exec(cursor);
          if (!match || match[1] !== view || match[5] !== key) throw new ServiceError('BAD_CURSOR', '같은 v3 문서·보기·범위·검색의 cursor를 보내세요');
          if (Number(match[2]) !== meta.version) throw new ServiceError('READ_CHANGED', '이어 읽는 동안 문서가 바뀌었습니다. 처음부터 다시 읽으세요', 409);
          from = Number(match[3]); offset = Number(match[4]);
        } else if (cursor) {
          const m = /^([a-z]+):(\d+):(\d+)$/.exec(String(cursor));
          if (!m || m[1] !== view) throw new ServiceError('BAD_CURSOR', `이 보기(${view})의 cursor 가 아닙니다 — 응답에 적힌 cursor 를 그대로, 같은 view·at 으로 보내세요`);
          if (Number(m[2]) !== meta.version) throw new ServiceError('READ_CHANGED', '이어 읽는 동안 문서가 바뀌었습니다. 필요한 범위를 처음부터 다시 읽으세요', 409);
          from = Number(m[3]);
        }
        // 표 칸(칸 주소 {table,row,col}·칸 문단 주소 's0/p3/n9')을 물었으면 그 칸의 문단을 주소와 함께 준다(본문 보기만 — 2026-11-19, 위 cellOfAt)
        const cell = view === 'text' ? cellOfAt(doc, at) : null;
        const pick = cell || targets ? null : rangePicker(at && typeof at === 'object' && !Array.isArray(at) ? JSON.stringify(at) : at);
        if (view === 'map') return { text: docMap(doc, { title: meta.title }).text };
        let lines; let head = '';
        if (targets) {
          const scopes = at == null ? [] : (Array.isArray(at) ? at : [at]).map(scope => cellAddress(scope) || scope);
          lines = editTargetLines(doc, { at: scopes.includes('*') ? [] : scopes, kinds, find, rangePicker });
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
          const tables = doc.tables({ captionParagraphs: tsv, captionPlace: tsv });
          if (item) {
            const t = tables.find((x) => x.key === item); if (!t) throw new ServiceError('NO_TABLE', `표를 찾지 못했습니다: ${item} (read view='tables' 의 열쇠)`);
            // 칸 안 문단 나눔(¶)·문단 많은 칸의 문단별 주소는 본문 보기와 같다(views.js tableLines)
            const textOf = (ref) => { try { return doc.text(ref, 'final'); } catch { return ''; } };
            lines = tsv ? tsvTableLines(t) : [{ text: `▦ ${t.key} 표 ${t.rows}×${t.cols}${t.caption?.text ? ` 「${clip(t.caption.text, 80)}」` : ''}` }, ...tableLines(t, { textOf }).map((x) => ({ text: x }))];
            if (tsv && find) {
              lines = findTsvLines(lines, find);
              if (!lines.length) lines = [{ text: '(찾는 글이 없습니다)' }];
            }
          // [hwpx-cowork] 2026-11-27 v3 표 목록에 캡션 자리(칸 안 표도 — engine/caption-place.js)
          } else lines = tables.length ? tables.map((t) => ({ text: `${t.key} ${t.rows}×${t.cols}${t.caption?.text ? ` 「${clip(t.caption.text.replace(/\s+/g, ' '), 80)}」${tsv && t.caption.side ? ` 캡션(위치: ${captionPlaceText(t.caption)})` : ''}` : ''}` })) : [{ text: '(표가 없습니다)' }];
          head = item ? '' : `표 ${tables.length}개 — 칸 글은 id=표 열쇠`;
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
        if (tsv && cursor && (!Number.isSafeInteger(from) || !Number.isSafeInteger(offset) || from >= lines.length || (offset && offset >= lines[from].text.length))) throw new ServiceError('BAD_CURSOR', 'v3 이어 읽기 위치가 범위를 벗어났습니다');
        // 꼬리 넘김(softLimit): 넉넉한 한도로 끝까지 들어오면 그 쪽을, 아니면 원래 한도로 나눈 쪽을 준다
        const pageOf = (max) => (tsv ? pageTsvLines(lines, { from, offset, maxChars: max }) : pageLines(lines, { from, maxChars: max }));
        let page = pageOf(softLimit);
        if (!page.done && softLimit > limit) page = pageOf(limit);
        const atText = at == null || at === '' ? '' : `, at=${typeof at === 'string' ? `'${at}'` : JSON.stringify(at)}`;
        const next = tsv ? tsvCursor(view, meta.version, page, key) : `${view}:${meta.version}:${page.to}`;
        const tail = page.done ? '' : `\n…이어 읽기(${page.to}/${page.total}줄): read(view='${view}'${atText}${find ? (tsv ? `, find=${JSON.stringify(find)}` : ', find=…') : ''}${kinds ? `, kinds=${JSON.stringify(kinds)}` : ''}${item ? `, id='${item}'` : ''}, cursor='${next}')`;
        return { text: `${head ? `${head}${from ? `(줄 ${from}부터)` : ''}\n` : ''}${wrapContext(page.text)}${tail}` };
      });
    }
    // 문서의 스타일 목록(2026-11-18 — docs/MCP_REDESIGN_2026-11-16.md §15): 이름과 쓰인 문단 수, 표준서식 스타일 가운데 없는 것과 들여오는 길.
    // 실제 Codex 실행이 view:'styles' 를 불렀다가(없는 보기) 스타일 이름을 서식 보기·오류 글에서 주워 모았다
    if (view === 'styles') {
      return this._read(id, async () => {
        const { doc } = await this._load(id);
        const list = styleDefinitions(doc); const has = new Set(list.map((s) => s.name));
        const used = styleUsage(doc);
        if (item) {
          const s = namedStyle(doc, item, list);
          if (!s) throw new ServiceError('NO_STYLE', `스타일 「${item}」을 찾지 못했습니다`);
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
          lines.push('표준서식 스타일의 쓰임: &본문제목 = 문서 제목 · &본문 1. = 장 · &본문1) = 절·소절 · &■(글머리표 1) = 본문 · &◦ = 하위 항목 · &- = 세부 · &표단위 = 표 앞 단위 줄 · &표내용__ = 표 칸 글 · &표주석 = 표·그림 주석 · &표제목·&그림제목 = 캡션(자세히: read view=\'guide\', 수치: id=\'spec\')');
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
          const { doc } = await this._load(id); const out = []; let tables = null;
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
              if (!t) throw new ServiceError('NO_TABLE', `표를 찾지 못했습니다: ${x}(read view='tables')`);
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
        if (refs.length > 200) throw new ServiceError('BAD_ARGS', `view='format' 은 한 번에 문단 200개까지입니다(범위 안 ${refs.length}개) — 범위를 줄이세요`);
      }
      const fmt = await this.getFormatting(id, { refs, breaks: true });   // 쪽 나눔이 걸린 문단은 pageBreakBefore:true(format op 의 같은 키로 끄고 켠다)
      // 응답 안내 글의 예전 도구 이름을 새 연결 것으로
      if (typeof fmt?.header?.note === 'string') fmt.header.note = fmt.header.note.replace('contextItems 의', 'paragraphs 의').replace('get_formatting 으로 받는다', "read(view='format', at=문단들)로 받는다");
      return compact(fmt);
    }
    if (view === 'memos') return compact((await this.memos(id, user)).map((m) => dropEmpty({ id: m.id, ref: m.ref, by: m.author, text: clip(m.body ?? m.text ?? '', 400), link: m.link, replies: m.thread?.replies?.length || null, resolved: m.thread?.resolved ? true : null })));
    if (view === 'proposals') return compact((await this.listProposals(id, status || undefined)).map((p) => dropEmpty({ pid: p.pid, type: p.type, status: p.status, ref: p.ref || p.afterRef, request: p.rid, find: p.find ? clip(p.find, 60) : null, with: p.replace != null ? clip(p.replace, 80) : null, text: p.text ? clip(p.text, 80) : null, labels: p.pageLayout?.labels || (p.tableEdit?.labels ? p.tableEdit.labels.map((l) => clip(l, 160)) : null) })));
    if (view === 'changes') return compact(await this.changes(id));
    if (view === 'fields') return compact((await this.fields(id)).map(({ id: fid, ...f }) => f));
    if (view === 'figures') return compact(await this.listFigures(id));
    if (view === 'figure') return this.readFigureImage(id, item);
    // [hwpx-cowork] 2026-12-04 쪽 그림(server/mcp2/preview.js) — 반영된(또는 status='pending' 이면 대기 제안을 반영해 본) 쪽을 편집기 엔진으로 그린 PNG
    if (view === 'preview') return readPreview(this, id, { at, item, status, detail });
    // [hwpx-cowork] 2026-12-04 그림 목록(server/mcp2/pictures.js) — 자리·크기·모양 대조(다른 HWPX 첨부와)·그림 모음 PNG. id = 첨부 aid(없으면 이 문서)
    if (view === 'images') return readImages(this, id, { item });
    if (view === 'style_profile' && agencySkillOn()) return readAgencyProfile(this, id, { at, item, comparisonIds }, user);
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
    if (view === 'page') return compact({ ...(await this.pageLayout(id)), pages: await this.agentEstimate(id, { rid: item != null && /^\d+$/.test(String(item)) ? Number(item) : null }) });
    if (view === 'guide') {
      if (item && ['ops', 'table_edit', 'chart', 'page', 'styles', 'document', 'code'].includes(item)) return { text: opsGuide(item) };
      // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험)
      if (item === 'skill' && agencySkillOn()) return { text: SKILL_GUIDE };
      if (item === 'look' && agencySkillOn()) return { text: lookGuide() };
      if (item === 'preview') return { text: PREVIEW_GUIDE };   // [hwpx-cowork] 2026-12-04 쪽 그림 보기
      // op 이름으로 물으면 그 op 의 자세한 꼴(2026-11-19 — 실제 Codex 실행이 id='replace' 로 물었다가 표준서식 작성 지침 4천 자를 받았다)
      const one = item ? opGuide(item) : null;
      if (one) return { text: one };
      return compact({ names: GUIDE_NAMES_NOTE, ...(await this.writingGuide(id, { part: item === 'spec' ? 'spec' : 'guide' })) });
    }
    // [hwpx-cowork] 2026-12-04 조판 부호(§31 — engine/codes.js): '[부호 주소] 이름(값) @글자 자리' 줄들. code op 의 update·delete 가 이 주소를 쓴다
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
    throw new ServiceError('BAD_ARGS', `모르는 view: ${view}`);
  },

  /** 쪽 구성·개체 → 본문 ops 를 사본에서 미리 해 본다(문서는 그대로) → { labels, result, after(결과 문서 앞부분) } */
  async agentPreviewStructure(id, ops, author) {
    return this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      const clone = new HwpxDoc(containerFromBytesSync(docBytesSync(doc)));
      const dry = this._engine(() => editPageLayout(clone, ops, { attachmentBytes: (aid) => this._layoutAttachment({ id, meta }, aid), documentOf: (aid, op) => this._layoutDocument({ id, meta }, aid, op), author, agencySkill: agencySkillOn() }));
      // 스타일 들여오기·여러 문단 서식만이면(2026-11-18) 글·주소가 그대로라 뒤 글을 싣지 않는다 — 무엇이 몇 곳인지는 labels 에 있다
      if (ops.every((op) => op.op === 'styles' || op.op === 'restyle')) return { labels: dry.labels };
      const lines = textLines(clone, { surface: 'v3' }).lines;
      const page = pageTsvLines(lines, { maxChars: 3000 });
      return { labels: dry.labels, result: compactReports(dry.reports), after: `${page.text}${page.done ? '' : `\n… (${page.total}줄 가운데 ${page.to}줄)`}` };
    });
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
  async _agentSkillEdit(id, { ops, rid = null, dryRun = false, done = null, session = null } = {}, user, agent) {
    this.assertDocRead(id, user);
    const nothing = (errors) => ({ saved: [], failed: errors, note: NOT_SAVED });
    const skillOps = []; const rest = []; const restIdx = []; const errors = [];
    ops.forEach((o, i) => {
      if (!SKILL_OPS.includes(o?.op)) { rest.push(o); restIdx.push(i); return; }
      const r = (o.op === 'skill_save' ? SkillSaveSchema : SkillUpdateSchema).safeParse(o);
      if (r.success) skillOps.push({ index: i, op: r.data });
      else errors.push({ op: i, error: `ops[${i}] ${o.op}: ${r.error.issues.map((x) => `${x.path.join('.') || '(op)'} ${x.message}`).join(' · ')} — 꼴: ${SKILL_BRIEF[o.op === 'skill_save' ? 0 : 1]}` });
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
    for (const s of !dryRun && (rest.length || skillOps.length > 1) ? skillOps : []) {
      try { await runSkillOp(this, id, { op: s.op, rid, dryRun: true }, user, agent); }
      catch (e) { return nothing([{ op: s.index, error: `ops[${s.index}] ${s.op.op}: ${maskText(e.message, s.op.mask)}` }]); }
    }
    let out = { saved: [] };
    if (rest.length) {
      out = await this.agentEdit(id, { ops: rest, rid, dryRun, done: null, session }, user, agent);
      if (out.failed?.length) return { ...out, failed: out.failed.map((f) => ({ ...f, op: restIdx[f.op] ?? f.op })) };
    }
    const skills = [];
    for (const s of skillOps) {
      try { skills.push({ index: s.index, ...(await runSkillOp(this, id, { op: s.op, rid, dryRun }, user, agent)) }); }
      catch (e) { (out.failed ||= []).push({ op: s.index, error: `ops[${s.index}] ${s.op.op}: ${maskText(e.message, s.op.mask)}` }); }
    }
    out = { ...out, skills, ...(dryRun ? { dry_run: true } : {}) };
    if (done && !dryRun && !out.failed?.length) {
      if (rid == null) return { ...out, completed: false, complete_note: 'done 은 request_id 와 함께 씁니다' };
      try { const view = await this.completeRequest(id, rid, { summary: String(done), session }, user, agent); out.completed = view.status === 'done'; }
      catch (e) { out.completed = false; out.complete_error = `오류(${e.code}): ${e.message}`; }
    }
    return out;
  },

  async agentEdit(id, { ops, rid = null, dryRun = false, done = null, session = null } = {}, user, agent) {
    const nothing = (errors) => ({ saved: [], failed: errors.map((e) => ({ op: e.index, error: e.error })), note: NOT_SAVED });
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
    // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3 실험 — server/agency-skill.js): skill_save·skill_update 는 문서를 고치지 않고 skill 을 저장한다
    if (agencySkillOn() && Array.isArray(ops) && ops.some((o) => SKILL_OPS.includes(o?.op))) return this._agentSkillEdit(id, { ops, rid, dryRun, done, session }, user, agent);
    const parsed = parseOps(ops);
    if (parsed.errors.length) return nothing(parsed.errors);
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
    if (agencySkillOn()) {
      const errors = await resolveWritingOps(this, id, parsed.ok, user);
      if (errors.length) return nothing(errors);
    }
    const author = this.authorName(user, agent);
    // [hwpx-cowork] 2026-12-04 스타일 빌려쓰기(사용자 원칙 — 기관 서식 skill 이 이 요청·문서에 쓰일 때만): style 위에 따로 적은 서식은 그대로 반영하고 영수증에 참고로만 알린다(server/mcp2/ops.js borrowStyles — 서버가 빼지 않는다, 사용자 지시)
    const borrow = agencySkillOn() && await this._borrowActive(id, rid, parsed.ok);
    const prep = await this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      let borrowNotes = [];
      if (borrow) {
        const styleNames = new Set(doc.formattingCatalog().styles.map((s) => s.name));
        borrowNotes = borrowStyles(parsed.ok, { hasStyle: (n) => styleNames.has(n) }).notes;
      }
      // 이 요청이 앞선 호출에서 낸, 아직 대기 중인 objects_to_body 제안 — 같은 문단의 개체 지우기를 뒤에 따로 제안하지 않게 prepareOps 에 알린다
      const earlier = rid == null ? [] : meta.proposals.filter((p) => p.rid === Number(rid) && p.type === 'page_layout' && p.status === 'pending')
        .flatMap((p) => (p.pageLayout?.ops || []).filter((op) => op.op === 'objects_to_body').map((op) => ({ pid: p.pid, at: op.at })));
      const out = this._engine(() => prepareOps(doc, parsed.ok, { earlier, textRanges: true }));
      if (borrowNotes.length) out.notes.push(...borrowNotes);
      // 거두기 대상(같은 요청·같은 작성자·대기 — server/proposal-withdraw.js)과 메모·답글을 붙일 자리는 저장 전에 본다(만들기 흉내는 메모를 만들지 않는다)
      for (const s of out.steps) {
        if (s.kind === 'withdraw') {
          const at = s.indexes[0];
          if (rid == null) { out.errors.push({ index: at, error: `ops[${at}] withdraw: request_id 와 함께 씁니다(그 요청에서 낸 제안만 거둔다)` }); continue; }
          const t = this._withdrawTargets(meta, rid, author, s);
          if (t.errors.length) out.errors.push({ index: at, error: `ops[${at}] withdraw: ${t.errors.join(' · ')}` }); else s.targets = t.pids;
        } else if (s.kind === 'memo') {
          try { this._range(doc, s.input.ref, { find: s.input.find, occurrence: s.input.occurrence }); } catch (e) { if (!e?.code) throw e; out.errors.push({ index: s.index, error: `ops[${s.index}] memo: ${e.message}` }); }
        } else if (s.kind === 'reply' && !doc.memos().some((m) => m.id === s.input.memoId)) out.errors.push({ index: s.index, error: `ops[${s.index}] memo: 답글을 달 메모가 없습니다: ${s.input.memoId}(read view='memos' 의 id)` });
      }
      // 글 범위 반영 검사(2026-11-20 §19): 이 요청의 앞선 대기 제안과 이번 바꿈이 [모두 반영]에서 겹치는가 — 겹치면 이번 호출을 저장하지 않는다(뒤 것이 STALE)
      const wd = out.steps.find((s) => s.kind === 'withdraw');
      out.check = this._textApplyCheck(doc, meta, rid, out.steps, new Set(wd?.targets || []));
      for (const c of out.check?.newConflicts || []) out.errors.push({ index: c.op, error: `ops[${c.op}] replace: ${c.ref} 의 「${shortText(c.find)}」 는 이 요청이 앞서 낸 대기 제안 #${c.pid} 와 같은 글을 고칩니다 — [모두 반영]에서 뒤 것이 실패합니다. 같은 호출에 withdraw(pids:[${c.pid}])를 넣고 한 op 로 합쳐 내세요` });
      out.errors.sort((a, b) => a.index - b.index);
      return out;
    });
    if (prep.errors.length) return nothing(prep.errors);
    // [hwpx-cowork] 2026-12-03 기관 서식 skill: 표 꼴 이름(look:{attachment_id, name})·skill 그림(image)을 묶음에서 푼다(저장·미리 해 보기 전에)
    if (agencySkillOn()) { const unresolved = await this._resolveSkillRefs(id, prep.steps); if (unresolved.length) return nothing(unresolved); }
    const sums = prep.summaries || [];
    const wstep = prep.steps.find((s) => s.kind === 'withdraw');
    if (dryRun) {
      const out = { dry_run: true, checked: parsed.ok.length, note: '저장하지 않았습니다. 글·주소 검사는 통과했습니다(제안이 실제로 만들어지는지는 저장할 때 확인됩니다).', ...(prep.notes.length ? { notes: prep.notes } : {}), ...(prep.previews?.length ? { preview: prep.previews } : {}) };   // preview: 문단 지우기·옮기기의 대상·결과 차례(2026-11-17 server/mcp2/ops.js)
      if (sums.length) out.replace_all = sums;
      if (wstep) out.withdraw = { pids: pidRanges(wstep.targets) || null, count: wstep.targets.length };
      const st = prep.steps.find((s) => s.kind === 'structure');
      if (st) out.structure = { ops: opList(st.indexes), ...(await this.agentPreviewStructure(id, st.ops, author)) };
      // 2026-11-17(§10.4 나-7·나-9): 사본에서 제안을 만들고 이 요청의 앞선 대기 제안과 함께 반영해 본다 — 저장해도 실패할 op(failed)·반영에서 실패할 제안·쪽 수.
      // 한도를 넘으면 made 가 없고 예전 안내 글 그대로(server/page-estimate.js)
      // check: 모델이 일부러 묻는 검사라 긴 한도(server/page-estimate.js checkBudgetMs). 바꿈만이면 반영 충돌은 글 범위 검사가 끝까지 봤다 — 흉내는 쪽 수 몫
      const est = await this.agentEstimate(id, { rid, steps: prep.steps, author, check: !!prep.check });
      const stopped = est.pages?.stopped;
      if (est.made != null) {
        out.made = est.made; if (est.failed?.length) out.failed = est.failed; if (est.skipped_ops?.length) out.skipped_ops = est.skipped_ops;
        // 2026-11-20 §19: 흉내가 시간 한도로 멈췄는데도 '반영해 보았습니다'라고 해 모델이 결과를 믿지 못하고 dry_run 을 거듭했다 — 멈췄으면 그렇게 말한다
        out.note = stopped
          ? `저장하지 않았습니다. 사본에서 제안 ${est.made}건을 만들다가(또는 반영해 보다가) 멈췄습니다(${stopped}) — 반영 검사 결과는 apply_check, failed 가 있으면 저장할 때 아무것도 저장되지 않는다.`
          : `저장하지 않았습니다. 사본에서 제안 ${est.made}건을 만들어${rid != null ? ' 이 요청의 대기 제안과 함께' : ''} 반영해 보았습니다 — failed 가 있으면 저장할 때 아무것도 저장되지 않는다, apply_failed = 반영에서 실패할 제안.`;
      }
      // 흉내가 중간에 멈췄을 때 만들기 검사를 다시 하는 것은 v3 만(2026-11-20 — v2 는 예전 그대로 걸리는 시간·응답)
      if (est.made == null || (stopped && prep.check)) {
        // 쪽 수 어림이 꺼졌거나 한도를 넘었으면 저장 전 검사(만들어 보기)만이라도 — 저장할 때 아무것도 저장되지 않을 op 를 미리 안다(2026-11-17 §10.4 나-4)
        const pre = await this._agentPreflight(id, { rid, steps: prep.steps, author });
        if (pre.failed.length) out.failed = pre.failed;
      }
      out.pages = est.pages;
      return prep.check ? this._withApplyCheck(out, prep.check, est.pages, (list) => this._gridOrderHints(id, rid, list, prep.steps)) : liftFailed(out);
    }
    // ② 저장 전 검사(사본에서 만들어 보기 — 실제 문서·meta·방송은 그대로)
    const pre = await this._agentPreflight(id, { rid, steps: prep.steps, author });
    if (pre.failed.length) return nothing(pre.failed.map((f) => ({ index: f.op, error: `ops[${f.op}]: ${f.error}` })));

    const saved = []; const failed = []; let structure = null; let stopped = null; let withdrawn = null;
    // 되돌릴 때 쓸 것: 이 호출이 만든 제안·메모·답글, 거둔 제안, 호출 전 첨부(그림 op 가 올린 첨부를 가린다)
    const made = []; const memos = []; const replies = []; let pulled = [];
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
    for (const step of order) {
      const first = step.index ?? step.indexes?.[0] ?? step.items?.[0]?.index ?? 0;
      try {
        if (step.kind === 'withdraw') {
          if (step.targets.length) pulled = (await this.withdrawProposals(id, rid, { pids: step.targets }, user, agent)).pids;
          withdrawn = { ops: step.indexes.length > 1 ? step.indexes : step.indexes[0], pids: pidRanges(pulled) || null, count: pulled.length };
        } else if (step.kind === 'proposals') {
          // 차례 '지금 적용'은 맨 뒤에 따로(권한이 없으면 제안으로 남긴다 — 옛 propose_toc_update 와 같다). 바로 반영되므로 다른 것이 모두 저장된 뒤에
          const plain = step.items.filter(x => !laterToc(x)); nowItems.push(...step.items.filter(laterToc));
          // 칸 안 그림의 svg 를 PNG 첨부로(_cellFigureInput — 실패하면 그 op 의 실패로)
          const inputs = [];
          for (const x of plain) {
            if (x.lookPictures) {
              inputs.push(await tablePictureInput(x, lookAids, (asset) => this.addAttachment(id, { name: asset.file, bytes: asset.bytes }, user)));
              continue;
            }
            if (!cellFigure(x)) { inputs.push(x.input); continue; }
            try { inputs.push(await this._cellFigureInput(id, x.input, this._metaView(id).attachments, { dpi: 300, put: putCellFigure })); }
            catch (e) { if (!e?.code) throw e; fail(e, x.index); break; }
          }
          if (failed.length) break;
          if (plain.length) {
            const res = await this.proposeMany(id, inputs, user, agent, { rid });
            // 결과가 입력보다 많아도(서비스가 한 항목을 여럿으로 나눈 경우) 영수증을 만들다 죽지 않게 — 넘치는 것은 마지막 op 의 것으로 적는다
            res.forEach((r, i) => { const index = (plain[i] ?? plain[plain.length - 1]).index; if (r.ok) { made.push(r.proposal.pid); saved.push(receipt(index, r.proposal)); } else failed.push({ op: index, error: r.error }); });
          }
        } else if (step.kind === 'structure') {
          // [hwpx-cowork] 2026-12-03 기관 서식 skill(v3): styles 의 apply_now(스타일 정의만 — 본문은 그대로)는 그것만 먼저 바로 반영한다 — 다음 호출의 insert {style} 이 그 이름을 쓰게.
          // 바로 적용할 권한이 없으면 제안으로 남긴다(차례 apply_now 와 같은 문)
          const nowOps = step.ops.filter((o) => o.op === 'styles' && o.apply_now);
          if (nowOps.length) {
            let q;
            try { q = await this.propose(id, { type: 'page_layout', pageLayout: { ops: nowOps }, rid, applyNow: true }, user, agent); }
            catch (e) { if (!['FORBIDDEN', 'DIRECT_APPLY_FORBIDDEN'].includes(e.code)) throw e; q = { ...(await this.propose(id, { type: 'page_layout', pageLayout: { ops: nowOps }, rid }, user, agent)), note: '바로 적용할 권한이 없어 제안으로 남겼습니다 — 반영된 뒤에 그 스타일을 insert 의 style 로 씁니다' }; }
            made.push(q.pid);
            saved.push(dropEmpty({ op: step.indexes[step.ops.indexOf(nowOps[0])] ?? step.indexes[0], pid: q.pid, status: q.status, labels: q.pageLayout?.labels, note: q.note }));
            step.ops = step.ops.filter((o) => !nowOps.includes(o));
            if (!step.ops.length) continue;
          }
          const p = await this.propose(id, { type: 'page_layout', pageLayout: { ops: step.ops }, rid }, user, agent);
          made.push(p.pid);
          structure = dropEmpty({ ops: opList(step.indexes), pid: p.pid, status: p.status === 'pending' ? null : p.status, labels: p.pageLayout?.labels, result: compactReports(p.pageLayout?.result) });
        } else if (step.kind === 'solo_layout') {
          // [hwpx-cowork] 2026-12-04 op 하나 = 쪽 구성 제안 하나(XML 뼈대 넣기 — 같은 after 의 넣기 제안과 낸 차례대로)
          const p = await this.propose(id, { type: 'page_layout', pageLayout: { ops: step.ops }, rid }, user, agent);
          made.push(p.pid);
          saved.push(dropEmpty({ op: step.index, pid: p.pid, status: p.status === 'pending' ? null : p.status, labels: p.pageLayout?.labels, result: compactReports(p.pageLayout?.result) }));
        } else if (step.kind === 'alternatives') {
          const out = await this.proposeAlternatives(id, { ...step.input, rid }, user, agent);
          for (const r of out.results) { if (r.ok) { made.push(r.proposal.pid); saved.push({ ...receipt(step.index, r.proposal), option: r.proposal.option }); } else failed.push({ op: step.index, error: r.error }); }
        } else if (step.kind === 'memo') { const m = await this.addMemo(id, { ...step.input, rid }, user, agent); memos.push(m.id); saved.push(dropEmpty({ op: step.index, memo: m.id, ref: m.ref })); }
        else if (step.kind === 'reply') { await this.replyMemo(id, step.input.memoId, step.input.text, user, agent, rid); replies.push({ memoId: step.input.memoId, text: step.input.text }); saved.push({ op: step.index, reply_to: step.input.memoId }); }
        else if (step.kind === 'chart') { const p = await this.proposeChart(id, { ...step.input, rid }, user, agent); made.push(p.pid); saved.push(receipt(step.index, p)); }
        else if (step.kind === 'figure') { const p = await this.proposeFigure(id, { ...step.input, rid }, user, agent); made.push(p.pid); saved.push(receipt(step.index, p)); }
      } catch (e) {
        if (!e?.code) throw e;
        fail(e, first);
      }
      if (failed.length) break;   // 하나라도 실패하면 뒤는 저장하지 않는다(어차피 거둔다)
    }
    if (!failed.length) {
      for (const x of nowItems) {
        try {
          let p;
          // [hwpx-cowork] 2026-12-04 바로 반영 새 차례도 이 호출의 넣기와 op 차례대로 놓이게: 같이 저장한 제안 번호(peers)와, 뒤 op 가 있으면
          // 그 첫 번호 바로 앞 자리(order — 이 차례는 맨 뒤에 저장돼 번호가 크다)를 넘긴다(server/service.js _insertAfterRef)
          if (x.input.type === 'toc' && x.input.toc?.createIfMissing) {
            const structuralPeer = structure && prep.steps.find(s => s.kind === 'structure');
            const peers = [...saved, ...(structuralPeer ? [{ pid: structure.pid, op: structuralPeer.indexes[0] }] : [])].filter(s => s.pid != null && s.op !== x.index);
            const later = peers.filter((s) => s.op > x.index).map((s) => s.pid);
            if (peers.length) x.input = { ...x.input, toc: { ...x.input.toc, peers: peers.map((s) => s.pid), ...(later.length ? { order: Math.min(...later) - 0.5 } : {}) } };
          }
          try { p = await this.propose(id, { ...x.input, rid }, user, agent); }
          catch (e) { if (!['FORBIDDEN', 'DIRECT_APPLY_FORBIDDEN'].includes(e.code)) throw e; const { applyNow, ...rest } = x.input; p = await this.propose(id, { ...rest, rid }, user, agent); p = { ...p, note: '바로 적용할 권한이 없어 제안으로 남겼습니다' }; }
          made.push(p.pid);
          saved.push({ ...receipt(x.index, p), ...(p.applyNowWanted ? { note: '같은 요청의 본문·표·그림을 먼저 반영한 뒤 마지막에 차례를 갱신합니다' } : p.note ? { note: p.note } : {}) });
        } catch (e) { if (!e?.code) throw e; fail(e, x.index); break; }
      }
    }
    // notes: 서버가 op 를 다르게 푼 자리(같은 호출의 objects_to_body 에 합친 delete_objects — server/mcp2/ops.js)
    const sortOps = (rows) => rows.map((x, i) => [x, i]).sort((a, b) => (a[0].op - b[0].op) || (a[1] - b[1])).map(([x]) => x);
    if (stopped) {
      // [hwpx-cowork] 2026-12-04 중간에 요청이 멈추면 이 호출이 올렸지만 제안에 연결되지 않은 그림만 거둔다.
      for (const aid of lookAids.values()) await this.deleteAttachment(id, aid, user, { ifUnused: true }).catch(() => {});
      return { ...dropEmpty({ saved: compactSaved(sortOps(saved), sums), withdrawn, structure, failed, notes: prep.notes }), stopped, note: '이 요청은 더 처리할 수 없습니다(취소·재시도·선점 바뀜) — 그만두세요' };
    }
    // ③ 저장 단계 실패 → 이 호출을 없던 것으로
    if (failed.length) {
      try {
        const rb = await this._agentRollback(id, { rid, made, memos, replies, withdrawn: pulled, attachmentsBefore, lookAids: [...lookAids.values()] }, user, agent);
        return { saved: [], failed, note: NOT_SAVED, ...(rb.kept.length ? { kept: `사람이 그 사이 정해 거두지 못한 제안: ${rb.kept.join(', ')}` } : {}) };
      } catch (e) {
        if (!e?.code) throw e;
        return dropEmpty({ saved: compactSaved(sortOps(saved), sums), withdrawn, structure, failed, rollback_error: `오류(${e.code}): ${e.message}`, note: '저장 단계에서 실패했고 이 호출이 저장한 것을 거두지 못했습니다 — read(view=\'proposals\') 로 확인하고 withdraw 로 거두세요' });
      }
    }
    const out = dropEmpty({ saved, withdrawn, structure, notes: prep.notes });
    const shown = (o) => dropEmpty({ ...o, saved: compactSaved(sortOps(o.saved || []), sums) });
    // 영수증 끝에 쪽 수 어림(2026-11-17, §10.4 나-7 — 지금 쪽 수와 이 요청의 대기 제안을 모두 반영하면 쪽 수). 저장 고리와 떨어진 한 번의 호출이라 옮기기 쉽다
    // apply_check(2026-11-20 §19): 반영 검사를 끝까지 했는지 맨 위에 — 이번 호출이 저장된 뒤에도 겹침은 앞선 대기 제안끼리만 남을 수 있다(이번 것과의 겹침은 저장 전에 거절)
    const withPages = async (o, pages = null) => { const pg = pages || await this.agentEstimate(id, { rid, pids: rid == null ? made : [], author }); const r = { ...shown(o), pages: pg }; return prep.check ? this._withApplyCheck(r, prep.check, pg, (list) => this._gridOrderHints(id, rid, list, prep.steps)) : liftFailed(r); };
    if (done != null && String(done).trim() !== '') {
      if (rid == null) return withPages({ ...out, completed: false, complete_note: 'done 은 request_id 와 함께 씁니다' });
      // 완료 막기(2026-11-17 — artifacts/mcp-round3-20261117/codex/REPORT.md 문제 1): X02 는 영수증 pages.apply_failed 가 [모두 반영]의 실패를 미리 알렸는데
      // 같은 호출의 done 으로 완료돼, 모델이 알아챈 뒤의 withdraw·다시 내기가 REQUEST_CLOSED 로 막혔다(틀린 결과·사실과 다른 요약이 남음).
      // 완료 전에 반영 흉내를 하고 실패할 제안이 있으면 완료하지 않는다(저장은 그대로). 흉내를 건너뛰면(꺼짐·한도·바쁨) 예전처럼 완료한다
      // 2026-11-20 §19: 바꿈만이면 글 범위 검사로 정한다(사본 흉내는 큰 문서에서 시간 한도로 멈춰 실패를 못 봤다). 다른 종류가 섞이면 흉내를 긴 한도로
      // v2: 예전 그대로(흉내 6초 — 건너뛰면 완료). v3: 아래
      const textOnly = prep.check?.textOnly;
      const est = await this.agentEstimate(id, { rid, author, check: !!prep.check && !textOnly });
      if (prep.check?.oldConflicts?.length || est.apply_failed?.length) return withPages({ ...out, completed: false, complete_note: BLOCKED_NOTE }, est);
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
   * 문서 끼워 넣기(MCP v3 실험 — 2026-11-20, docs/MCP_REDESIGN_2026-11-16.md §21)에 쓰는 파일 → { name, bytes }.
   * which 'document' = 이 문서 사본(최종본 — 변경 추적을 수락한 것): 모델이 제목·표 XML 을 그대로 본떠 올 때.
   * which 'template' = 이 문서의 머리(스타일·글자·문단 모양·테두리)·바탕쪽·쪽 설정만 가진 빈 문서: 구역마다 첫 문단의 구역 정의(hp:secPr)와
   *   구역 조판 부호(단·머리말·꼬리말·쪽 번호 — 맨 바깥 hp:ctrl)만 든 빈 문단 하나. 표준서식이 아니라 이 문서의 스타일로 쓰게 한다(사용자 결정).
   */
  async documentFile(id, which) {
    // 문서 잠금 안에서는 사본만 만들고 압축(deflate — 무압축이면 사본이 원문의 2~3배)은 잠금 밖에서 한다
    const out = await this._read(id, async () => {
      const { doc, meta } = await this._load(id);
      const copy = new HwpxDoc(containerFromBytesSync(docBytesSync(doc)));
      if (copy.changes().length) copy.acceptAll();
      const base = String(meta.title || 'document').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60) || 'document';
      if (which === 'document') return { name: `${base}-사본.hwpx`, doc: copy };
      const SECTION_CTRL = /^<hp:ctrl>\s*<hp:(?:colPr|header|footer|pageNum|pageHiding|pageNumCtrl|newNum)\b/;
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
    return { name: out.name, bytes: await new HwpxContainer(files, [...doc.container.order]).save() };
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
    const others = steps.some((s) => ['structure', 'chart', 'figure'].includes(s.kind));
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
    if (pages?.stopped) return `끝까지 못 함 — ${pages.stopped}. apply_failed 가 비어도 실패가 없다는 뜻이 아니다(바꿈끼리의 겹침은 글 범위로 검사했다)`;
    if (pages?.pending != null) return `통과 — 사본에 이 요청의 대기 제안 ${pages.pending}건을 반영해 보았다`;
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
   * 운영 실행에서 모델이 실패한 글 제안만 거두고 다시 냈다가 또 실패한 뒤에야 줄·칸 바꾸기까지 거두었다(모델 호출 한 번 — artifacts/mcp-token-perf-20261201/REPORT.md).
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
  async _resolveSkillRefs(id, steps) {
    const errors = []; const cache = new Map();
    const bundle = (aid) => {
      if (!cache.has(aid)) cache.set(aid, (async () => {
        const { entry, bytes } = await this.getAttachment(id, aid);
        return agencyBundle(entry, bytes);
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
        if (!Object.hasOwn(b.looks, lk.name)) throw new Error(`선택한 skill에 요청한 표 꼴이 없습니다 — 있는 꼴: ${Object.keys(b.looks).slice(0, 30).join(' · ') || '(없음)'}`);
        look = TableLookSchema.parse(b.looks[lk.name]);
      }
      delete look.columns;
      for (const row of look.cells || []) for (const c of row) if (c) delete c.pictures;
      return look;
    };
    for (const s of steps) {
      for (const x of s.kind === 'proposals' ? s.items : []) {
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
          try {
            const edits = [];
            for (const o of x.input.table.edits) edits.push(o?.op === 'look' && o.look && !o.look.kind ? { op: 'look', look: await lookOf({ attachment_id: x.input.table.look?.attachment_id, ...o.look }) } : o);
            x.input = { ...x.input, table: { ...x.input.table, edits } };
          } catch (e) { errors.push({ index: x.index, error: `ops[${x.index}] table: edits 의 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); continue; }
        }
        const lk = x.input?.type === 'table' ? x.input.table?.look : null;
        if (!lk || typeof lk !== 'object' || lk.kind) continue;
        try {
          const b = await bundle(aidOf(lk.attachment_id));
          if (!Object.hasOwn(b.looks, lk.name)) throw new Error(`선택한 skill에 요청한 표 꼴이 없습니다 — 있는 꼴: ${Object.keys(b.looks).slice(0, 30).join(' · ') || '(없음 — /서식고치기로 tables를 주어 다시 배운다)'}`);
          // [hwpx-cowork] 2026-12-04 가져온 묶음도 직접 입력과 같은 꼴로 검사한다. 예전 꼴의 열 제목은 제안에 복사하지 않는다.
          const parsed = TableLookSchema.safeParse(b.looks[lk.name]);
          if (!parsed.success) throw new Error('저장된 표 꼴의 형식이 맞지 않습니다');
          const look = parsed.data;
          delete look.columns;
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
      // [hwpx-cowork] 2026-12-04 XML 뼈대: 이름 → 묶음 안 뼈대 HWPX 경로(resource). 모델이 낸 resource 는 믿지 않고 이름으로 다시 정한다
      if (s.kind === 'solo_layout') for (const op of s.ops) {
        if (op.op !== 'skeleton') continue;
        try { op.attachment_id = aidOf(op.attachment_id); op.resource = (await bundle(op.attachment_id)).skeleton(op.name).resource; }
        catch (e) { errors.push({ index: s.index, error: `ops[${s.index}] skeleton: 뼈대를 읽지 못했습니다 — ${e?.message || e}` }); continue; }
        // [hwpx-cowork] 2026-12-04 뼈대 edits 안 {op:'look', look:{name}|{skeleton}} = 꼴 이름 → 꼴 JSON(attachment_id 를 생략하면 그 뼈대의 묶음 — 영등포 실측 TABLE_LOOK 2회)
        if (Array.isArray(op.edits) && op.edits.some((e) => (e?.ops || []).some((o) => o?.op === 'look' && o.look && !o.look.kind))) {
          try {
            const edits = [];
            for (const e of op.edits) {
              const ops = [];
              for (const o of e?.ops || []) ops.push(o?.op === 'look' && o.look && !o.look.kind ? { op: 'look', look: await lookOf({ attachment_id: op.attachment_id, ...o.look }) } : o);
              edits.push({ ...e, ops });
            }
            op.edits = edits;
          } catch (e) { errors.push({ index: s.index, error: `ops[${s.index}] skeleton: edits 의 표 꼴을 읽지 못했습니다 — ${e?.message || e}` }); }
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
  async _agentPreflight(id, { rid, steps, author }) {
    if (!steps.some((s) => ['proposals', 'structure', 'alternatives', 'chart', 'figure'].includes(s.kind))) return { failed: [] };
    try {
      const snap = await this._read(id, async () => {
        const { doc, meta } = await this._load(id);
        const chars = (doc.header?.xml?.length || 0) + doc.sections.reduce((n, s) => n + s.xml.length, 0);
        if (chars > PREFLIGHT_MAX_CHARS) return null;
        return { bytes: docBytesSync(doc), meta: structuredClone(meta) };
      });
      if (!snap) return { failed: [], skipped: 'big' };
      const sim = await this._simulateAll(id, { ...snap, rid: rid != null ? Number(rid) : null, pids: [], steps, author, deadline: Date.now() + PREFLIGHT_MS, createOnly: true });
      if (sim.abort) return { failed: [], skipped: sim.abort };
      return { failed: sim.failed };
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
      run_settings: r.options?.runSettings ?? null, instruction_hidden: hidden, error: r.error || null };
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
// 자기 대기 제안 거두기·edit 한 호출 되돌림(server/proposal-withdraw.js, 2026-11-17 §10.4 나-4)
Object.assign(agentServiceMethods, withdrawMethods);
