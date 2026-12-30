// Typed page editing, preserving unrelated XML and document text.
import crypto from 'node:crypto';
import { scan, attr, attrs, escapeAttr, escapeText, escapeTextTabs, decodeEntities } from './xmlscan.js';
import { Section, commonPrefix, commonSuffix } from './section.js';
import { imageInfo, pictureXml, MM, PX } from './picture.js';
import { applyEdits, codeEditHelpers, reidentifyImportedContent } from './doc.js';
import { chartRefs, requireChartParts } from './chart-parts.js';
import fs from 'node:fs';
import { docBytesSync, containerFromBytesSync, cloneContainerSync } from './toc.js';
import { shareDocSync } from './doc-share.js';   // [hwpx-cowork] 2026-12-21 E-perf C5 — 예시 사본을 다시 읽지 않고(fill 의 op 사본)
import { formatParagraphs, tightenParagraphs, copyStyleDefinitionsFromSync, defineStyle, formattingCatalog, formattingTransaction, importFormattingRefs, namedStyle, styleUsage, styleDefinitions, styleDependencies, warmFormatSource } from './formatting.js';
import { objectsToBody } from './flow.js';
import { layoutFingerprint } from './layout.js';
import { extractSnippet, applyFill, clearSlotMarks } from './agency/snippet.js';
import { pageCodesIn, effectivePageCodes, pageCodeKey, pageCodeShape, pageCodeLabel } from './agency/page-codes.js';   // [hwpx-cowork] 2026-12-19 L1
import { insertTableLikeExternal } from './agency/table-like.js';
import { planMerges } from './table-edit.js';   // [hwpx-cowork] 2026-12-13 table_like 의 겹치는 병합 맞추기(사례 e4-cx-1)
import { insertUnitParagraph, attachNotes } from './captions-notes.js';   // [hwpx-cowork] 2026-12-10 table_like 의 unit·notes
import { skeletonKeyIn, prepareSkeleton, dropSkeletonLeadBreak, emptiedLines } from './agency/skeleton.js';   // [hwpx-cowork] 2026-12-19 L10 emptiedLines — insert_document 의 drop_emptied_lines
import { checkInsertXml } from './agency/xml-insert.js';   // [hwpx-cowork] 2026-12-13 XML 원문 넣기
import { agencySlotMarkerName } from './agency/field-slots.js';
import { fillOpItems, isFillOp, runFillOps, takeFillMemos, placeFillMemos, fillOpsLabel } from './agency/fill-ops.js';   // [hwpx-cowork] 2026-12-11 fill 의 op 항목
import { unnumberLayoutTables } from './agency/layout-tables.js';   // [hwpx-cowork] 2026-12-10 끼우는 캡션 없는 표는 표 번호를 세지 않게(§39.1)
import { fitObjectsToBody, fitText } from './fit-body.js';
import { sectionTextWidth } from './table.js';   // [hwpx-cowork] 2026-12-10 용지·여백을 바꾼 구역의 표·그림을 본문 폭에(fit)
import { defineStylesFrom } from './agency/style-define-from.js';   // [hwpx-cowork] 2026-12-10 styles define 의 from
import { applyCodeOp, codeIdentity, controlChildren, controlRemovalSpans, paragraphCodeList, insertCodedParagraphs, insertCode, headerLikeBody } from './codes.js';
import { quote, someOf, withWhere } from './errors.js';
import { docContentKey, BoundedMemo } from './content-key.js';   // [hwpx-cowork] 2026-12-11 fill op 결과 기억(fillOpStage)

const fail = (code, message) => Object.assign(new Error(message), { code });
// [hwpx-cowork] 2026-12-11 오류 자리 — 못 찾은 것 옆에 이 문서에 있는 것 몇 개
const sectionSpan = (doc) => (doc.sections.length ? `이 문서의 구역은 s0~s${doc.sections.length - 1}` : '이 문서에 구역이 없습니다');
const paraStyleNames = (doc) => someOf(styleDefinitions(doc).filter((x) => x.type === 'PARA').map((x) => quote(x.name)));
// 쪽 구성 묶음 제안은 op 여럿을 한 제안으로 반영한다 — 실패하면 apply_failed 의 op 차례가 묶음의 첫 op 라, 어느 op·자리인지 글 앞에 붙인다(모델이 쓴 v3 op 이름으로)
const V3_OP_NAME = { restyle: 'format', table_like: 'table', insert_coded: 'insert' };
const atText = (x) => (typeof x === 'string' ? x : x?.style != null ? `style ${x.style}` : x?.table != null ? String(x.table) : JSON.stringify(x));
function layoutOpWhere(op) {
  const name = op.op === 'restyle' && op.tighten ? 'tighten' : V3_OP_NAME[op.op] || op.op;
  const key = op.op === 'restyle' || op.op === 'objects_to_body' ? `at ${quote(someOf([op.at ?? '*'].flat().map(atText), 3), 60)}`
    : op.op === 'code' ? `${op.action || ''} ${quote(op.code ?? op.at)}`.trim()
    : op.after != null ? `after ${quote(op.after)}`
    : op.figure != null ? quote(op.figure)
    : op.before_ref != null ? `before_ref ${quote(op.before_ref)}`
    : Number.isInteger(op.section) ? `section ${op.section}` : '';
  return key ? `${name} ${key}` : name;
}

/** objects_to_body 의 at → 본문 문단 ref 목록 | null(문서 전체) */
export function structureRefs(doc, at) {
  if (at == null || at === '*') return null;
  if (Array.isArray(at)) return at;
  const sec = /^s(\d+)$/.exec(at);
  if (!sec) return [at];
  const s = doc.sections[Number(sec[1])];
  if (!s) throw fail('NO_SECTION', `구역이 없습니다: ${at}(${sectionSpan(doc)})`);
  return s.bodyParas.map((p) => p.ref);
}
/** 쪽 구성 ops 가운데 개체 → 본문이 기대는 개체 상태 지문(제안한 뒤 그 개체가 바뀌었는지 — 메모·글 서식은 보지 않는다) | null */
export function structureObjectsFingerprint(doc, ops) {
  const list = (ops || []).filter((op) => op.op === 'objects_to_body');
  if (!list.length) return null;
  return crypto.createHash('sha256').update(list.map((op) => layoutFingerprint(doc, structureRefs(doc, op.at))).join('|')).digest('hex');
}
export function elements(xml, name) {
  const out = [], stack = [];
  for (const t of scan(xml)) {
    if (t.name !== name) continue;
    if (t.type === 'selfclose') out.push({ start: t.start, end: t.end, xml: xml.slice(t.start, t.end), attrs: Object.fromEntries(attrs(xml, t)) });
    else if (t.type === 'open') stack.push(t);
    else if (t.type === 'close') {
      const open = stack.pop();
      if (open) out.push({ start: open.start, end: t.end, xml: xml.slice(open.start, t.end), attrs: Object.fromEntries(attrs(xml, open)) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
export function removeElements(xml, name, predicate = () => true) {
  const spans = elements(xml, name).filter(predicate), outer = spans.filter(s => !spans.some(p => p !== s && p.start <= s.start && p.end >= s.end));
  for (const s of outer.reverse()) xml = xml.slice(0, s.start) + xml.slice(s.end);
  return xml;
}
function attrPatch(xml, name, values) {
  const tok = scan(xml).find(t => t.name === name && (t.type === 'open' || t.type === 'selfclose'));
  if (!tok) throw fail('PAGE_LAYOUT', `쪽 설정 요소가 없습니다: ${name}`);
  const a = attrs(xml, tok);
  for (const [k, v] of Object.entries(values)) if (v !== undefined) a.set(k, String(v));
  const tag = `<${name}${[...a].map(([k,v]) => ` ${k}="${escapeAttr(v)}"`).join('')}${tok.type === 'selfclose' ? '/>' : '>'}`;
  return xml.slice(0, tok.start) + tag + xml.slice(tok.end);
}
function updateSecPr(sec, fn) {
  const sp = elements(sec.xml, 'hp:secPr');
  if (sp.length !== 1) throw fail('PAGE_LAYOUT', `구역 정의가 하나인 구역만 편집할 수 있습니다(s${sec.index} 에 구역 정의 ${sp.length}개). 문단 나눔 변경을 먼저 정리하세요.`);
  sec.load(sec.xml.slice(0, sp[0].start) + fn(sp[0].xml) + sec.xml.slice(sp[0].end));
}
// [hwpx-cowork] 2026-12-09 본문 문단 앞 쪽 나눔(<hp:p pageBreak="1"> — 문단 format 의 pageBreakBefore 와 같은 표시)
function setParagraphPageBreak(sec, paragraph) {
  const p = sec.bodyParas[paragraph];
  if (!p) throw fail('PAGE_LAYOUT', `쪽 나눔을 줄 문단 s${sec.index}/p${paragraph}가 없습니다(이 구역의 본문 문단은 ${sec.bodyParas.length}개).`);
  const end = sec.xml.indexOf('>', p.start);
  const open = sec.xml.slice(p.start, end + 1);
  const next = /\spageBreak="[^"]*"/.test(open) ? open.replace(/\spageBreak="[^"]*"/, ' pageBreak="1"') : open.replace(/^<hp:p\b/, '<hp:p pageBreak="1"');
  sec.load(sec.xml.slice(0, p.start) + next + sec.xml.slice(end + 1));
}
// [hwpx-cowork] 2026-12-21 page_break_before:false = 넣은 첫 문단의 쪽 나눔을 끈다(검토 artifacts/agency-mcp-review-20261221-123308 — 뼈대는 껐고 예시 범위 넣기는 남겼다).
// 바꿨으면 true(영수증 알림), 원래 없으면 false
function clearParagraphPageBreak(sec, paragraph) {
  const p = sec.bodyParas[paragraph]; if (!p) return false;
  const end = sec.xml.indexOf('>', p.start);
  const open = sec.xml.slice(p.start, end + 1);
  if (!/\spageBreak="1"/.test(open)) return false;
  sec.load(sec.xml.slice(0, p.start) + open.replace(/\spageBreak="1"/, ' pageBreak="0"') + sec.xml.slice(end + 1));
  return true;
}
function firstRunInsert(sec, value, { paragraph = 0, clearLines = false } = {}) {
  const p = sec.bodyParas[paragraph];
  const run = p?.runs[0];
  if (!run) throw fail('PAGE_LAYOUT', `구역 문단 p${paragraph}에 run이 없습니다.`);
  const existing = elements(sec.xml, 'hp:secPr').find(e => e.start >= run.start && e.end <= run.end);
  const at = existing ? run.end : run.start;
  const controlRun = `<hp:run charPrIDRef="${escapeAttr(run.charPr)}">${value}</hp:run>`;
  const edits = [{ start: at, end: at, insert: controlRun }];
  if (clearLines) codeEditHelpers.dropLineseg(p, edits);
  sec.load(applyEdits(sec.xml, edits));
}
// [hwpx-cowork] 2026-12-12 쪽 번호 부호(hp:pageNum)의 자리 — 구역 첫 문단이 글 없이 표를 품으면 그 표 첫 칸의 첫 문단 맨 앞에 둔다(글이 있는 문단은 잰 적이 없어 예전 자리).
// 한/글 2022 실측(artifacts/golden-mss-20261212/exp — 30쪽 공고문): 글자처럼 취급한 표가 줄을 꽉 채운 문단(표 폭 + 바깥 여백 ≥ 본문 폭)에
// 쪽 번호 부호를 더하면 표 앞이든 뒤든 구역 정의 run 안이든 한 줄(23.4pt)이 더해져 쪽이 하나 늘었다. 첫 칸 첫 문단 앞에 두면 줄이 그대로이고,
// 한/글과 편집기 엔진 모두 그 칸이 놓인 쪽부터 그 쪽 번호를 따랐다(앞 구역에 쪽 번호가 없을 때 21쪽부터 찍힘 — 엔진 pagination.rs collect_page_number_pos 도 칸 안을 읽는다).
function pageNumInsert(sec, value, at = 0) {
  const p = sec.bodyParas[at];
  const tbl = p && !Section.visibleChars(p, 'final').length ? p.anchors.find(a => a.kind === 'ctrl' && a.name === 'hp:tbl' && Section.visibleObject(a, 'final')) : null;
  const cell = tbl && p.children.find(c => c.start > tbl.start && c.end <= tbl.end);
  if (!cell || cell.members) { firstRunInsert(sec, value, { paragraph: at }); return; }
  const edits = [codeEditHelpers.runStartEdit(sec, cell, value)];
  // 부호 하나 = textpos 8 — 줄이 둘 이상이면 뒤 줄 시작이 밀리므로 그 칸 문단의 줄 정보를 지워 다시 짜게 한다(한 줄이면 textpos 0 하나라 그대로)
  if (Section.linesegs(cell).some(ls => (sec.xml.slice(ls.start, ls.end).match(/<hp:lineseg\b/g) || []).length > 1)) codeEditHelpers.dropLineseg(cell, edits);
  sec.load(applyEdits(sec.xml, edits));
}
// [hwpx-cowork] 2026-12-12 쪽 번호 꼴 열쇠 — 같은 꼴이면 같은 쪽 번호(자리·숫자 꼴·줄표)
const pageNumKey = (a) => [a?.pos, a?.formatType, a?.sideChar].join('|');
function clearControls(sec, tag, match = () => true) {
  sec.load(removeElements(sec.xml, `hp:${tag}`, match).replace(/<hp:ctrl\s*>\s*<\/hp:ctrl>/g, ''));
}
function styleFor(doc, wanted) {
  const named = doc.formattingCatalog().styles.find(s => s.name === String(wanted ?? '바탕글'));
  const hit = doc.header.style({ id: named?.id ?? String(wanted ?? '0') });
  if (!hit) throw fail('STYLE_MISSING', `문단 스타일을 찾지 못했습니다: ${wanted} — 이 문서의 문단 스타일: ${paraStyleNames(doc)}`);
  return hit;
}
function paragraph(doc, text, wanted, content = '') {
  const s = styleFor(doc, wanted);
  return String(text || '').split(/\r?\n/).map((line, i) => `<hp:p id="0" paraPrIDRef="${escapeAttr(s.paraPr)}" styleIDRef="${escapeAttr(s.styleId)}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${escapeAttr(s.charPr)}">${i ? '' : content}<hp:t>${escapeTextTabs(line)}</hp:t></hp:run></hp:p>`).join('');
}
const subList = body => `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${body}</hp:subList>`;
const plain = xml => elements(xml, 'hp:t').map(t => decodeEntities(t.xml.replace(/<[^>]+>/g, ''))).join('\n');
const mm = n => Math.round(Number(n) / MM * 1000) / 1000;
const units = n => Math.round(n * MM);
export const pageLayoutFingerprint = doc => crypto.createHash('sha256').update(docBytesSync(doc)).digest('hex');
export const pageLayoutStateFingerprint = doc => crypto.createHash('sha256').update(JSON.stringify({
  sections: doc.sections.map(s => ({ size: s.bodyParas.length, parts: ['hp:secPr','hp:header','hp:footer','hp:pageNum'].map(tag => elements(s.xml, tag).map(e => e.xml)) })),
  masters: [...doc.container.files.keys()].filter(n => /^Contents\/masterpage\d+\.xml$/.test(n)).sort().map(n => [n, doc.container.getText(n)]),
})).digest('hex');

// ───────── [hwpx-cowork] 쪽 구성 제안이 '기대는 상태'만 보는 지문(2026-11-17) ─────────
// 예전 지문(pageLayoutStateFingerprint)은 구역마다 본문 문단 수를 넣어, 같은 요청의 문단 넣기·표 넣기를 먼저 반영하면 쪽 구성 제안이 언제나 STALE 이었다
// (실제 일: 24쪽 문서 제안 80건 — #80 용지·여백 + 구역 합치기 ×23 + 쪽 번호를 '마지막에 반영하라'고 냈는데 [모두 반영]에서 37건 뒤 실패, 빈 쪽 8쪽이 남음).
// op 마다 기대는 것을 가린다(editPageLayout 의 갈래):
//  - paper·section·header·footer·page_number·master_page: 구역 번호(op.section)의 구역 정의(hp:secPr)·머리말·꼬리말·쪽 번호 조판 부호·바탕쪽 파일.
//    머리말·꼬리말·쪽 번호는 구역 첫 문단 첫 run 에 넣는다(firstRunInsert — 구역 첫 문단은 문단 지우기가 고를 수 없다). 문단 수·차례와는 무관하다.
//  - merge_section: 구역 수와 다음 구역의 정의·머리말·꼬리말·쪽 번호(합칠 때 지운다) — 문단 수와 무관하다.
//  - split_section(before_ref)·objects_to_body(at·drop·remove_rest.at): 문단 주소를 쓴다. 주소를 바꾸는 op(구역 나누기·합치기·개체 → 본문) 앞에 있는 op 의
//    주소는 지금 문서의 주소라, 대기 중에는 서버가 문단을 넣고 지울 때 다른 제안 주소와 함께 옮긴다(remapLayoutOps — service._remapSectionsDeep).
//    그 뒤에 오는 op 의 주소는 앞 op 를 한 뒤의 문서 주소라 옮길 수 없다 — 그런 op 가 있으면 예전처럼 구역마다 문단 수도 지문에 넣는다(sizes).
//  - objects_to_body: 옮길 글상자·선(종류·자리·크기·글 — layoutFingerprint)과 그 개체 문단 자신의 글을 문단 번호 없이(구역 번호와 차례만) 본다.
//    앞에 문단이 들어와 주소만 밀려도 개체가 그대로면 같은 지문, 개체가 바뀌거나 생기거나 없어지면(개체 문단에 글이 들어가도) 다른 지문이다.
// → { v: 2, parts(구역 구성 — 구역 수 포함), sizes?(구역별 문단 수), objects?(옮길 개체) } — 반영 때 같은 ops 로 다시 재어 견준다(server/service.js _applyCore).
/** [hwpx-cowork] 2026-12-10 원본 본문 범위 from..to(다른 구역이면 구역마다) → [{from, to}] — 한 구역이면 그대로 하나 */
function rangeSegments(src, from, to) {
  const a = /^s(\d+)\/p(\d+)$/.exec(String(from)), b = /^s(\d+)\/p(\d+)$/.exec(String(to));
  if (!a || !b || a[1] === b[1]) return [{ from, to }];
  const fs = Number(a[1]), ts = Number(b[1]);
  if (fs > ts) throw fail('RANGE', `범위가 거꾸로입니다(from ${from} 이 to ${to} 보다 뒤)`);
  const out = [];
  for (let k = fs; k <= ts; k++) {
    const n = src.sections[k]?.bodyParas.length;
    if (!n) throw fail('RANGE', `원본에 구역 s${k} 가 없거나 비었습니다`);
    out.push({ from: k === fs ? from : `s${k}/p0`, to: k === ts ? to : `s${k}/p${n - 1}` });
  }
  return out;
}
const REF_OPS = new Set(['split_section', 'objects_to_body', 'insert_document', 'table_like', 'skeleton']);   // skeleton: 2026-12-04 after 만(fill·edits 는 뼈대 안 글·주소)
// [hwpx-cowork] 여러 문단 서식(restyle — 2026-11-18)의 at 항목: 문단 주소(중첩 포함)·범위 's0/p3..p9'·표 열쇠 's0/p3#t0'·{ table }. 구역 's1'·'*' 는 주소가 아니다
const RESTYLE_ONE = /^(s\d+\/p\d+)((?:\/[nd]\d+)*(?:#.*)?)$/;
const RESTYLE_RANGE = /^s(\d+)\/p(\d+)\.\.(?:s(\d+)\/)?p(\d+)$/;
function restyleBodyRefs(op) {
  const out = [];
  for (const item of op?.at || []) {
    const v = typeof item === 'string' ? item : item?.table;
    if (typeof v !== 'string') continue;
    const r = RESTYLE_RANGE.exec(v);
    if (r) { out.push(`s${r[1]}/p${r[2]}`, `s${r[3] ?? r[1]}/p${r[4]}`); continue; }
    const m = RESTYLE_ONE.exec(v); if (m) out.push(m[1]);
  }
  return out;
}
const MOVES_REFS = new Set(['split_section', 'merge_section', 'objects_to_body', 'insert_document', 'table_like', 'skeleton']);
const PARA_REF = /^(s\d+\/p\d+)(:L\d+)?$/;
const digest = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
/** op 안의 문단 주소 글('s1/p3', 'drop' 의 's1/p3:L2') — 주소를 쓰는 op(REF_OPS)만, 머리말 글 같은 사용자 글은 보지 않는다 */
const OWN_FROM = (d) => (d?.from && !d.from.attachment_id && !d.from.resource ? /^(s\d+\/p\d+)((?:\/[nd]\d+)*)$/.exec(String(d.from.at || '')) : null);
function opRefs(op) {
  const out = [];
  // [hwpx-cowork] 2026-12-03 insert_document 의 from·to 는 원본 문서의 주소라 이 문서 주소 쓰임에 넣지 않는다
  const walk = (v) => { if (typeof v === 'string') { if (PARA_REF.test(v)) out.push(v); } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k !== 'from' && k !== 'to' && k !== 'like' && k !== 'fill' && k !== 'edits') walk(x); }); };
  if (REF_OPS.has(op?.op)) walk(op);
  if (op?.op === 'restyle') out.push(...restyleBodyRefs(op));
  // [hwpx-cowork] 2026-12-10 예시 문단으로 스타일 짓기(define.from)가 이 문서의 문단을 가리키면(첨부·묶음이 아니면) 그 주소도 쓰임이다
  if (op?.op === 'styles') for (const d of op.define || []) { const m = OWN_FROM(d); if (m) out.push(m[1]); }
  // [hwpx-cowork] 그림 고치기(figure_edit — 2026-11-27)의 그림 주소 's0/p12#1'·'s0/p3/n2#1' → 본문 문단
  if (op?.op === 'figure_edit') { const m = RESTYLE_ONE.exec(String(op.figure || '')); if (m) out.push(m[1]); }
  return out;
}
// [hwpx-cowork] 2026-12-03 넣기 op(insert_document·table_like)의 after 는 '반영 전 문서 주소'(guide 'document' — 주소는 읽은 그대로)다. 앞 op 가
// 넣기뿐이면 옮김표로 옮겨 쓰고, 같은 after 를 쓴 넣기끼리는 적은 차례대로 쌓는다(applyLayoutOps). 운영 실험에서 한 호출의 머리 표·빈 줄 넣기 둘이
// 같은 after 라 거꾸로(빈 줄 → 표) 들어갔다
// [hwpx-cowork] 2026-12-04 skeleton(skill 의 XML 뼈대 넣기)도 같은 넣기 op 다
const INSERT_OPS = new Set(['insert_document', 'table_like', 'skeleton']);
// [hwpx-cowork] 2026-12-03 일반 첨부를 통째로 넣는 기능은 기관 서식 스위치보다 먼저 있었다.
export const isAgencyInsertion = op => op?.op === 'table_like' || op?.op === 'skeleton' || (op?.op === 'insert_document' && !!(op.resource || op.from || op.to || op.fill || op.xml));
/** ops 의 문단 주소 쓰임: lead = 지금 문서 주소를 쓰는 op 차례(주소를 바꾸는 op 앞 — 그 op 자신 포함), trailing = 그 뒤 op 가 주소를 쓰는가 */
export function layoutOpsRefs(ops, agencySkill = (ops || []).some(isAgencyInsertion)) {
  const lead = []; let moved = false; let trailing = false; let onlyInserts = true;
  let late = false;
  (ops || []).forEach((op, i) => {
    // [hwpx-cowork] 2026-12-25 늦은 구역 나눔(split_section {late} — server/mcp2/ops.js): before_ref 가 이 요청의 앞 제안들을 반영한 뒤의 주소다. 대기 중에는 옮길 수 없고(그 문단이 아직 없다)
    // 제안이 기대는 상태에 구역별 문단 수(sizes)를 넣어 반영할 때 그 주소가 그 문단인지 지킨다 — 한 묶음 안에서 주소를 바꾸는 op 뒤의 주소(trailing)와 같은 보장이다. 그 뒤 op 의 주소도 같은 때의 주소
    // [hwpx-cowork] 2026-12-25(3) 닻(via.anchor — 그 문단 앞쪽에서 가장 가까운, 지금 문서에 이미 있는 문단)이 있으면 닻이 대기 중에 따라 옮겨진다(lead — remapLayoutOps 가 닻만 옮긴다):
    // 다른 요청의 제안이나 사람의 편집이 문서의 다른 곳에서 문단을 넣고 지워도 이 나눔은 멈추지 않는다(반영할 때 닻 + 거리로 그 문단을 다시 찾고 사이 글로 확인한다 — resolveLateSplits).
    // 닻이 없는 늦은 나눔(예전 꼴·닻을 정하지 못한 것)은 전처럼 구역별 문단 수가 그대로일 때만 반영된다(trailing)
    if (op?.op === 'split_section' && op.late === true) { late = true; moved = true; onlyInserts = false; if (typeof op.via?.anchor === 'string') lead.push(i); else trailing = true; return; }
    if (late) { if (op?.op === 'code' || op?.op === 'insert_coded' || opRefs(op).length) trailing = true; return; }
    // [hwpx-cowork] 2026-12-04 조판 부호 op(code)·부호를 든 새 문단(insert_coded)의 주소는 늘 반영 전(제안한 때) 문서 주소다 — applyLayoutOps 가 옮김표로
    // 옮겨 쓰므로 앞 op 가 문단을 옮겨도 대기 중 주소 옮기기(lead)에 든다. insert_coded 는 문단을 넣으므로 뒤 op 에는 insert_document 처럼 '주소를 바꾼 op'
    if (op?.op === 'code' || op?.op === 'insert_coded') { lead.push(i); if (op.op === 'insert_coded') { moved = true; onlyInserts = false; } return; }
    if (opRefs(op).length) { if (moved && !(agencySkill && INSERT_OPS.has(op?.op) && onlyInserts)) trailing = true; else lead.push(i); }
    if (MOVES_REFS.has(op?.op)) { moved = true; if (!INSERT_OPS.has(op?.op)) onlyInserts = false; }
  });
  return { lead, trailing };
}
/**
 * [hwpx-cowork] 2026-12-11 쪽 구성 제안이 기대는 구역 구성의 얼개 — STALE 오류에 무엇이 바뀌었는지 싣는다(parts 는 지문뿐이라 견줄 수 없다).
 * 구역마다 구역 정의(용지·여백·단)·머리말·꼬리말·쪽 번호의 수와 짧은 지문, 바탕쪽 파일 수와 지문.
 */
export function pagePartsShape(doc) {
  const d8 = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 8);
  return {
    sections: doc.sections.map((s) => Object.fromEntries([['secPr', 'hp:secPr'], ['header', 'hp:header'], ['footer', 'hp:footer'], ['pageNum', 'hp:pageNum']]
      .map(([k, tag]) => { const xs = elements(s.xml, tag).map((e) => e.xml); return [k, `${xs.length}:${d8(xs)}`]; }))),
    paras: doc.sections.map((s) => s.bodyParas.length),
    masters: d8([...doc.container.files.keys()].filter((n) => /^Contents\/masterpage\d+\.xml$/.test(n)).sort().map((n) => [n, doc.container.getText(n)])),
  };
}
const PART_NAMES = { secPr: '구역 정의(용지·여백·단)', header: '머리말', footer: '꼬리말', pageNum: '쪽 번호' };
/** 두 얼개의 차이를 사람 말로('구역 수 2 → 3 · 구역 2(s1): 쪽 번호') — 얼개가 없으면(예전 제안) null */
export function describePartsChange(before, after) {
  if (!before?.sections || !after?.sections) return null;
  const out = [];
  if (before.sections.length !== after.sections.length) out.push(`구역 수 ${before.sections.length} → ${after.sections.length}`);
  for (let i = 0; i < Math.min(before.sections.length, after.sections.length); i++) {
    const a = before.sections[i], b = after.sections[i];
    const diff = Object.keys(PART_NAMES).filter((k) => a[k] !== b[k]).map((k) => PART_NAMES[k]);
    if (diff.length) out.push(`구역 ${i + 1}(s${i}): ${diff.join('·')}`);
  }
  if (before.masters !== after.masters) out.push('바탕쪽');
  if (out.length > 6) return `${out.slice(0, 6).join(' · ')} 외 ${out.length - 6}곳`;
  return out.length ? out.join(' · ') : null;
}
/** 구역별 본문 문단 수의 차이('구역 1(s0) 본문 문단 12 → 14개') — 얼개가 없으면 null */
export function describeParaCounts(before, after) {
  if (!before?.paras || !after?.paras) return null;
  const out = [];
  if (before.paras.length !== after.paras.length) out.push(`구역 수 ${before.paras.length} → ${after.paras.length}`);
  for (let i = 0; i < Math.min(before.paras.length, after.paras.length); i++) if (before.paras[i] !== after.paras[i]) out.push(`구역 ${i + 1}(s${i}) 본문 문단 ${before.paras[i]} → ${after.paras[i]}개`);
  return out.length ? out.slice(0, 6).join(' · ') + (out.length > 6 ? ` 외 ${out.length - 6}곳` : '') : null;
}
/** 스타일 수정이 기대는 스타일들 → Map(이름 → 쓰는 문단까지 보는가) */
export function watchedStyles(ops) {
  const watched = new Map();
  for (const op of ops || []) {
    if (op.op === 'styles') {
      for (const d of op.define || []) if (d.applyToBase) watched.set(d.base, true);
      for (const d of op.update || []) watched.set(d.name, true);
    } else if (op.op === 'restyle') {
      for (const a of op.at || []) if (a?.style) {
        watched.set(a.style, true);
        if (op.style && !watched.has(op.style)) watched.set(op.style, false);
      }
    }
  }
  return watched;
}
/** 그 스타일들의 지금 정의·쓰는 문단의 지문(sig = pageLayoutState 의 styles). skip = 없는 것으로 셀 문단 주소(server/style-follow.js) */
export function styleState(doc, watched, opts = {}) { return { sig: digest(styleDependencies(doc, watched, opts)) }; }
/** [hwpx-cowork] 2026-12-25 구역별 본문 문단 수의 지문(pageLayoutState 의 sizes 와 같은 값) — 늦은 구역 나눔 제안의 기대 상태를 서버가 고쳐 적을 때 쓴다(server/service.js _emptyDocMemo) */
export const layoutSizesDigest = (paras) => digest(paras);
/** 쪽 구성 제안이 기대는 상태(위 머리 주석) */
export function pageLayoutState(doc, ops, agencySkill, { skipFirst = false } = {}) {
  const { trailing } = layoutOpsRefs(ops, agencySkill);
  const out = { v: 2, parts: digest({
    sections: doc.sections.map(s => ['hp:secPr','hp:header','hp:footer','hp:pageNum'].map(tag => elements(s.xml, tag).map(e => e.xml))),
    masters: [...doc.container.files.keys()].filter(n => /^Contents\/masterpage\d+\.xml$/.test(n)).sort().map(n => [n, doc.container.getText(n)]),
  }) };
  // [hwpx-cowork] 2026-12-25(4) 늦은 구역 나눔 묶음의 기대 상태는 사본에서 미리 해 본 시점의 것이다(server/service.js _probeLate) — 같은 요청의 앞 제안이 만든 머리말·꼬리말은 id 가
  // 만들 때마다 다르므로(무작위) 사본의 지문과 실제 반영 때의 지문이 늘 달랐다. 그 묶음은 id 를 뺀 지문(partsN)으로 견준다. 다른 제안의 parts 는 그대로(이미 저장된 제안의 지문을 바꾸지 않는다)
  if ((ops || []).some((op) => op?.op === 'split_section' && op.late === true)) {
    const plain = (xml) => String(xml).replace(/\b(id|instid|instId)="\d+"/g, '$1="#"');
    out.partsN = digest({
      sections: doc.sections.map(s => ['hp:secPr','hp:header','hp:footer','hp:pageNum'].map(tag => elements(s.xml, tag).map(e => plain(e.xml)))),
      masters: [...doc.container.files.keys()].filter(n => /^Contents\/masterpage\d+\.xml$/.test(n)).sort().map(n => [n, plain(doc.container.getText(n))]),
    });
  }
  const importsPageParts = ops.some(op => op.page_parts_from);
  if (trailing || importsPageParts) out.sizes = digest(doc.sections.map(s => s.bodyParas.length));
  if (importsPageParts) out.runningAnchors = digest(doc.sections.map(sec => pagePartControls(sec, RUNNING_PARTS).map(c => [c.kind, c.paragraph])));
  const watched = watchedStyles(ops);
  if (watched.size) out.styles = styleState(doc, watched, { skipFirst }).sig;
  // [hwpx-cowork] 2026-12-04 조판 부호 고치기·지우기(code update·delete)가 기대는 부호(그 문단에서 같은 XML 의 몇째) — 그새 그 부호가 바뀌거나 사라지면 STALE
  const codeOps = (ops || []).filter((op) => op?.op === 'code' && op.code);
  const identities = codeOps.map(op => { try { return codeIdentity(doc, op.code); } catch { return null; } });
  if (codeOps.length) out.codes = digest(identities.map((id, i) => id ? [id.kind, id.xml, id.occ] : ['?', codeOps[i].code]));
  // [hwpx-cowork] 2026-12-04 부호 순번은 다른 제안으로 바뀐다. 메타에는 원문 대신 지문과 같은 부호의 위치만 저장한다.
  if (identities.length && identities.every(Boolean)) out.codeTargets = identities.map(({ xml, occ, count, pos }) => {
    return { hash: digest(xml), occ, count, pos };
  });
  // [hwpx-cowork] 2026-12-19 L1 page_default(영역 표지의 쪽 설정)도 구역 구성이 바뀌었다고 막지 않는다 — 반영할 때 문서가 비어 있는지 엔진이 다시 보고 아니면 건너뛴다
  if (ops?.length && ops.every(o => o.op === 'code' || o.op === 'insert_coded' || o.op === 'page_default')) out.localCodes = true;
  const moves = (ops || []).filter((op) => op?.op === 'objects_to_body');
  if (moves.length) out.objects = digest(moves.map((op) => {
    // 앞 op 를 한 뒤에만 있는 구역('s3' — 구역 나누기 뒤) 등 지금 문서로 풀 수 없는 대상은 그 글 그대로(문단 수는 sizes 가 지킨다)
    let hosts; try { hosts = JSON.parse(layoutFingerprint(doc, structureRefs(doc, op.at))); } catch { return ['?', op.at ?? null]; }
    // 개체 문단 자신의 글도 본다 — 옮긴 뒤 비게 된 구역 첫 문단을 지워 구역을 합칠지(merge_sections)가 그 글에 달렸다(다른 제안이 그 문단에 글을 넣으면 STALE)
    const own = (ref) => { try { return doc.text(ref, 'final'); } catch { return null; } };
    return hosts.map(([ref, items]) => [Number(/^s(\d+)/.exec(ref)?.[1] ?? -1), own(ref), items]);
  }));
  return out;
}
// [hwpx-cowork] 2026-12-04 원래 부호가 하나로 결정될 때만 현재 순번을 쓴다.
export function retargetCodeOps(doc, ops, targets) {
  let index = 0;
  return ops.map(op => {
    if (op.op !== 'code' || !op.code) return op;
    const target = targets[index++], ref = op.code.split('#')[0];
    const { sec, p } = doc.resolve(ref);
    const same = paragraphCodeList(doc, sec, p).filter(e => digest(e.xml) === target.hash);
    const hit = same[target.occ];
    if (same.length !== target.count || !hit || (same.length > 1 && hit.pos !== target.pos))
      throw fail('STALE', `제안한 뒤 고칠 조판 부호가 바뀌었거나 같은 부호를 구별할 수 없습니다(${op.code} — 그 문단의 같은 꼴 부호가 제안 때 ${target.count}개, 지금 ${same.length}개). read(view=codes)로 다시 읽고 제안하세요.`);
    return { ...op, code: ref + '#c' + hit.k };
  });
}
/**
 * 대기 중인 쪽 구성 제안 ops 의 문단 주소를 옮긴다(service._remapSectionsDeep — 다른 제안 반영·사람 편집으로 문단이 들어가거나 빠질 때).
 * 주소를 바꾸는 op 앞의 op(layoutOpsRefs lead)만 옮긴다. mapRef(본문 ref) → 새 본문 ref | null(지워짐).
 * 목록(at·drop·remove_rest[].at) 안 주소가 지워지면 목록에서 빼고(지운 문단의 개체는 objects 지문이 잡는다), 목록이 비거나 하나뿐인 주소(at 문자열·before_ref)가
 * 지워지면 lost(그 제안을 반영하면 GONE). → { ops(바뀌었으면 새 배열, 아니면 그대로), changed, lost }
 */
export function remapLayoutOps(ops, mapRef, agencySkill) {
  if (!Array.isArray(ops)) return { ops, changed: false, lost: false };
  const { lead } = layoutOpsRefs(ops, agencySkill);
  if (!lead.length) return { ops, changed: false, lost: false };
  let changed = false; let lost = false;
  const one = (v) => {
    const m = PARA_REF.exec(v); if (!m) return v;
    const to = mapRef(m[1]);
    if (to == null) return null;
    if (to !== m[1]) changed = true;
    return to + (m[2] || '');
  };
  const fix = (v) => {
    if (typeof v === 'string') { const r = one(v); if (r == null) { lost = true; return v; } return r; }
    if (Array.isArray(v)) {
      const out = [];
      for (const x of v) { if (typeof x === 'string') { const r = one(x); if (r == null) changed = true; else out.push(r); } else out.push(fix(x)); }
      if (v.length && !out.length) lost = true;
      return out;
    }
    // [hwpx-cowork] 2026-12-03 insert_document 의 from·to 는 원본(첨부·skill 예시)의 주소 — 이 문서 주소를 따라 옮기지 않는다
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'op' || k === 'from' || k === 'to' || k === 'like' || k === 'fill' || k === 'edits' ? x : fix(x)]));
    return v;
  };
  // 여러 문단 서식(restyle)의 at: 문단·표 주소는 본문 번호만 옮기고(꼬리 '/n2'·'#t0' 는 그대로), 지워진 것은 목록에서 뺀다. 범위는 두 끝을 옮기고 끝이 지워졌으면 lost
  const restyle = (op) => {
    const move = (v) => {
      const r = RESTYLE_RANGE.exec(v);
      if (r) {
        const a = mapRef(`s${r[1]}/p${r[2]}`); const b = mapRef(`s${r[3] ?? r[1]}/p${r[4]}`);
        if (a == null || b == null) { lost = true; return v; }
        const ma = /^s(\d+)\/p(\d+)$/.exec(a); const mb = /^s(\d+)\/p(\d+)$/.exec(b);
        const to = ma[1] === mb[1] ? `${a}..p${mb[2]}` : `${a}..${b}`;
        if (to !== v) changed = true;
        return to;
      }
      const m = RESTYLE_ONE.exec(v); if (!m) return v;
      const to = mapRef(m[1]); if (to == null) return null;
      if (to !== m[1]) changed = true;
      return to + m[2];
    };
    const at = [];
    for (const item of op.at || []) {
      if (typeof item === 'string') { const v = move(item); if (v == null) changed = true; else at.push(v); }
      else if (item && typeof item.table === 'string') { const v = move(item.table); if (v == null) changed = true; else at.push(v === item.table ? item : { ...item, table: v }); }
      else at.push(item);
    }
    // [hwpx-cowork] 2026-12-23 대상 문단이 모두 지워진 서식 하나 때문에 함께 낸 스타일까지 버리지 않는다 — 그 서식만 비운다(남은 op 가 없으면 lost)
    if ((op.at || []).length && !at.length) { if (ops.some((o) => o !== op && !o.none)) { changed = true; return { op: 'styles', none: true }; } lost = true; }
    return { ...op, at };
  };
  // 그림 고치기(figure_edit)의 그림 주소: 본문 번호만 옮기고 꼬리('/n2#1')는 그대로, 그림이 든 문단이 지워졌으면 lost
  const figureEdit = (op) => {
    const m = RESTYLE_ONE.exec(String(op.figure || '')); if (!m) return op;
    const to = mapRef(m[1]); if (to == null) { lost = true; return op; }
    if (to === m[1]) return op;
    changed = true; return { ...op, figure: to + m[2] };
  };
  // [hwpx-cowork] 2026-12-04 조판 부호 op: at(문단)·code(부호 주소)의 본문 번호만 옮기고 꼬리('/n2'·'#c0')는 그대로, 문단이 지워졌으면 lost.
  // 부호를 든 새 문단(insert_coded)은 after 만(새 문단 글이 주소처럼 생겨도 사용자 글)
  const codeOp = (op) => {
    const out = { ...op }; let any = false;
    for (const k of ['at', 'code']) {
      // [hwpx-cowork] 2026-12-04 표 칸·머리말 안 문단도 제 주소로 옮김표에서 찾는다.
      const m = /^(s\d+\/p\d+(?:\/[nd]\d+)*)(#c\d+)?$/.exec(String(op[k] ?? '')); if (!m) continue;
      const to = mapRef(m[1]); if (to == null) { lost = true; continue; }
      if (to !== m[1]) { out[k] = to + (m[2] || ''); any = true; changed = true; }
    }
    return any ? out : op;
  };
  // [hwpx-cowork] 2026-12-10 define.from(이 문서의 예시 문단)의 본문 번호만 옮기고 꼬리('/n2')는 그대로, 문단이 지워졌으면 lost
  const stylesOp = (op) => {
    let any = false;
    const define = (op.define || []).map((d) => {
      const m = OWN_FROM(d); if (!m) return d;
      const to = mapRef(m[1]); if (to == null) { lost = true; return d; }
      if (to === m[1]) return d;
      any = true; changed = true; return { ...d, from: { ...d.from, at: to + m[2] } };
    });
    return any ? { ...op, define } : op;
  };
  // [hwpx-cowork] 2026-12-03 복사 대상 주소는 after 하나다. 새 표의 칸 글이 주소처럼 생겨도 사용자 글이다.
  // [hwpx-cowork] 2026-12-25(3) 늦은 구역 나눔: before_ref 는 앞 제안들을 반영한 뒤의 주소라 옮기지 않고 닻(via.anchor — 지금 문서의 문단)만 옮긴다. 닻 문단이 지워졌으면 lost
  const lateSplit = (op) => { const to = mapRef(op.via.anchor); if (to == null) { lost = true; return op; } if (to === op.via.anchor) return op; changed = true; return { ...op, via: { ...op.via, anchor: to } }; };
  const next = ops.map((op, i) => (!lead.includes(i) ? op : op?.op === 'split_section' && op.late === true ? lateSplit(op) : op?.op === 'code' ? codeOp(op) : INSERT_OPS.has(op.op) || op?.op === 'insert_coded' ? { ...op, after: fix(op.after) } : op?.op === 'restyle' ? restyle(op) : op?.op === 'figure_edit' ? figureEdit(op) : op?.op === 'styles' ? stylesOp(op) : fix(op)));
  return { ops: changed || lost ? next : ops, changed, lost };
}

// [hwpx-cowork] 2026-12-25(3) 늦은 구역 나눔의 닻 — 그 문단을 '지금 문서에 이미 있는 문단에서 몇째 뒤'로 적어 둔다.
// before_ref 는 이 요청의 앞 제안들을 반영한 사본의 주소라 대기 중에 옮길 수 없다(그 문단이 아직 없다). 그래서 처음에는 구역별 문단 수가 사본과 같을 때만 반영했는데, 그러면 다른 요청의 제안이
// 먼저 반영되거나 사람이 문서의 다른 곳에 문단 하나를 넣기만 해도 이 제안이 다시는 반영되지 못했다(검증 지적 — 막다른 길). 닻은 지금 문서의 문단이라 보통 주소처럼 따라 옮겨지고,
// 반영할 때 '닻 + 거리'의 문단이 그 문단인지는 닻 뒤부터 그 문단까지의 글 지문(near)으로 확인한다 — 다르면 엉뚱한 문단 앞에서 나누지 않고 멈춘다.
const lateNear = (doc, si, from, to) => { const out = []; for (let i = from; i <= to; i++) { let s = ''; try { s = String(doc.text(`s${si}/p${i}`, 'final') ?? ''); } catch { s = ''; } out.push(s); } return digest(out).slice(0, 16); };
/**
 * 해 보기(사본 — 앞 제안들이 모두 반영된 그 시점)에서 부른다: ops 의 늦은 나눔마다 닻을 단다. origin = Map(사본 본문 주소 → 지금 문서 본문 주소 — server/check-fix.js takeOrigins 의 now).
 * 그 구역에서 그 문단까지 지금 문서의 문단이 하나도 없으면(새 구역 안) 닻을 달지 않는다 — 그 나눔은 예전처럼 문단 수가 같을 때만 반영된다
 */
export function anchorLateSplits(doc, ops, origin) {
  if (!origin || !Array.isArray(ops)) return ops;
  return ops.map((op) => {
    if (op?.op !== 'split_section' || op.late !== true || op.via) return op;
    const m = /^s(\d+)\/p(\d+)$/.exec(String(op.before_ref ?? '')); if (!m) return op;
    const si = Number(m[1]), pi = Number(m[2]); if (!doc.sections[si]?.bodyParas[pi]) return op;
    let k = pi; while (k >= 0 && !origin.has(`s${si}/p${k}`)) k--;
    if (k < 0) return op;
    return { ...op, via: { anchor: origin.get(`s${si}/p${k}`), skip: pi - k, near: lateNear(doc, si, k + 1, pi) } };
  });
}
/**
 * 반영 직전에 부른다: 닻이 있는 늦은 나눔의 before_ref 를 지금 문서의 주소(닻 + 거리)로 바꾼 ops → { ops, ok }.
 * ok = 닻 달린 나눔이 모두 제 문단을 찾았다(닻이 그 구역에 있고, 닻 뒤부터 그 문단까지의 글이 해 볼 때와 같다). 닻이 없는 나눔은 그대로 둔다(부르는 쪽이 문단 수로 지킨다).
 * same = 닻 + 거리가 모두 적힌 주소 그대로다 — 글이 달라 찾지 못했어도 문단 수가 같고 same 이면 부르는 쪽이 적힌 주소에 반영한다
 */
export function resolveLateSplits(doc, ops) {
  let ok = true; let any = false; let same = true;   // same = 닻 + 거리가 적힌 주소와 같다(닻이 옮겨지지 않았다)
  const next = (ops || []).map((op) => {
    if (op?.op !== 'split_section' || op.late !== true || typeof op.via?.anchor !== 'string') return op;
    any = true;
    const a = /^s(\d+)\/p(\d+)$/.exec(op.via.anchor); const b = /^s(\d+)\/p(\d+)$/.exec(String(op.before_ref ?? ''));
    const skip = Number(op.via.skip);
    if (!a || !b || !Number.isInteger(skip) || skip < 0 || a[1] !== b[1]) { ok = false; same = false; return op; }
    const si = Number(a[1]), at = Number(a[2]) + skip;
    if (at !== Number(b[2])) same = false;
    if (!doc.sections[si]?.bodyParas[at] || lateNear(doc, si, Number(a[2]) + 1, at) !== op.via.near) { ok = false; return op; }
    return at === Number(b[2]) ? op : { ...op, before_ref: `s${si}/p${at}` };
  });
  return { ops: next, ok, any, same };
}

function sectionOutlineId(sec) {
  return elements(sec.xml, 'hp:secPr')[0]?.attrs.outlineShapeIDRef ?? '0';
}

function outlineSummary(doc, sec) {
  const id = sectionOutlineId(sec);
  const xml = id === '0' ? '' : doc.header.block('numbering', id);
  if (!xml) return { type: 'default' };
  const levels = elements(xml, 'hh:paraHead').slice(0, 10).map(({ attrs }) => ({
    level: Number(attrs.level), start: Number(attrs.start ?? 1), format: attrs.numFormat ?? 'DIGIT',
  }));
  return { type: 'document', levels };
}

function sectionOutlineFrom(doc, source, from) {
  const outline = `<hp:secPr outlineShapeIDRef="${escapeAttr(sectionOutlineId(from))}"/>`;
  const imported = importFormattingRefs(doc, source, outline, { binary: id => doc._importBinary(source, id) });
  return elements(imported, 'hp:secPr')[0].attrs.outlineShapeIDRef;
}

function addMasterPage(doc, xml) {
  const manifest = 'Contents/content.hpf';
  const hpf = doc.container.getText(manifest);
  if (!hpf?.includes('</opf:manifest>')) throw fail('NO_MANIFEST', '바탕쪽을 넣을 문서의 매니페스트가 없습니다.');
  const ids = new Set(elements(hpf, 'opf:item').map(item => item.attrs.id));
  let n = 0;
  while (ids.has(`masterpage${n}`) || doc.container.has(`Contents/masterpage${n}.xml`)) n++;
  const id = `masterpage${n}`, name = `Contents/${id}.xml`;
  doc.container.setText(name, attrPatch(xml, 'masterPage', { id }));
  const item = `<opf:item id="${id}" href="${name}" media-type="application/xml"/>`;
  doc.container.setText(manifest, hpf.replace('</opf:manifest>', item + '</opf:manifest>'));
  return id;
}

function setMasterPages(xml, refs) {
  return attrPatch(removeElements(xml, 'hp:masterPage'), 'hp:secPr', { masterPageCnt: refs.length })
    .replace('</hp:secPr>', refs.map(id => `<hp:masterPage idRef="${escapeAttr(id)}"/>`).join('') + '</hp:secPr>');
}

const PAGE_PART_VISIBILITY = { header: 'hideFirstHeader', footer: 'hideFirstFooter', master_page: 'hideFirstMasterPage' };
const RUNNING_PARTS = new Set(['header', 'footer']);
function pagePartControls(sec, selected) {
  if (!selected.has('header') && !selected.has('footer')) return [];
  const out = [];
  for (const p of sec.paras) {
    let host = p;
    while (host.parent && host.container === 'hp:tbl') host = host.parent;
    if (host.body == null) continue;
    for (const anchor of controlChildren(sec, p)) {
      const kind = anchor.inner?.slice(3);
      if (anchor.elementEnd != null && RUNNING_PARTS.has(kind) && selected.has(kind)) out.push({ anchor, kind, paragraph: host.body, owner: p });
    }
  }
  return out.sort((a, b) => a.anchor.innerStart - b.anchor.innerStart);
}

// [hwpx-cowork] 2026-12-19 L1 — 쪽 설정 부호의 자리·'그 자리에 유효한 것'은 engine/agency/page-codes.js(문서 틀과 함께 쓴다)
/** 감추기 부호 여럿 → 하나(감출 것의 합 — 같은 쪽에 걸리는 부호라 합쳐도 그 쪽의 모양은 같다) */
function mergedHiding(list) {
  const keys = [...new Set(list.flatMap((e) => Object.keys(e.attrs)))];
  return `<hp:pageHiding ${keys.map((k) => `${k}="${list.some((e) => e.attrs[k] === '1') ? 1 : 0}"`).join(' ')}/>`;
}

/**
 * [hwpx-cowork] 2026-12-19 L1 — new_section·page_setup·section{setup_from} 이 세우는 쪽 설정 부호(startPart 안). 규칙: 범위 안의 부호는 제자리에 그대로 둔다 ·
 * 범위 밖의 부호는 끌어오지 않는다 · 범위(구역) 시작에 유효한 것만 head 문단에 세운다(그 범위 첫 문단이 이미 품었거나 앞에서 같은 것이 이어지면 더하지 않는다).
 * 예전에는 예시 구역 전체(sec.paras)의 머리말·꼬리말을 head 하나로 모으고 이 구역의 머리말·꼬리말을 모두 지워(넣은 범위 안 것까지), 18번의 머리말·꼬리말 27개가
 * 한 문단에 쌓이고 마지막 것이 Ⅰ장 머리말이 됐다(기관 서식 샘플 01·17·18).
 *  · protect = 이 호출이 넣은 덩어리의 본문 문단(대상 구역) — 그 안의 부호는 지우지 않는다. 대상 구역의 그 밖의 머리말·꼬리말과 꼴이 다른 쪽 번호는 지운다(쪽 설정을 세우는 길 — 예전과 같다)
 *  · at = { src(예시 전체), si, pi } — 범위(구역) 시작. rangeHead = 대상 구역에서 그 범위 첫 문단의 자리
 * → 세운 부호 이름표 목록
 */
// additive = 기본으로 세우는 길(빈 문서에 처음 넣는 예시 범위 — 아래 insert_document): 아무것도 지우지 않고, 앞에서 이어지는 같은 칸(꼴이 달라도 — AI 가 정한 것)이 있으면 더하지 않는다
function setPageCodes(doc, target, head, rangeHead, at, protect, out, { additive = false } = {}) {
  const src = at.src;
  const fromSec = src.sections[at.si];
  if (!fromSec) throw fail('NO_SECTION', `예시 구역이 없습니다: ${at.si}(예시 문서의 구역은 0~${src.sections.length - 1})`);
  const wantMap = effectivePageCodes(src, at.si, at.pi);
  const pageNumWant = wantMap.get('hp:pageNum') || null;
  const pageNumWantKey = pageNumWant ? pageCodeKey(pageNumWant) : null;
  const checkControls = (list, where) => list.forEach(({ anchor: a, sec: s }) => {
    if (a.ins || a.del || /<hp:(?:(?:insert|delete)(?:Begin|End)\b|fieldBegin\b[^>]*\btype="MEMO")/.test(s.xml.slice(a.innerStart, a.elementEnd))) {
      throw fail('OVERLAP', `세울 머리말·꼬리말에 메모 또는 처리하지 않은 변경 추적이 있습니다(${where}).`);
    }
  });
  // ① 대상 구역의 예전 머리말·꼬리말(넣은 덩어리 밖)과 꼴이 다른 쪽 번호를 지운다
  let sec = doc.sections[target];
  const stale = additive ? [] : pageCodesIn(sec).filter((c) => !protect.has(c.paragraph) && (c.tag !== 'hp:pageNum' || pageCodeKey(c) !== pageNumWantKey));
  checkControls(stale.filter((c) => c.tag !== 'hp:pageNum'), `이 문서 구역 s${target}`);
  if (stale.length) {
    const gone = new Set(stale.map((c) => c.anchor.innerStart));
    const edits = controlRemovalSpans(sec, (a) => gone.has(a.innerStart)).map((span) => ({ ...span, insert: '' }));
    for (const p of new Set(stale.map((c) => c.owner))) codeEditHelpers.dropLineseg(p, edits);
    sec.load(applyEdits(sec.xml, edits));
    out.page_codes_removed = stale.length;
  }
  // ② 세울 것 — 그 범위 첫 문단(rangeHead)이 이미 품었거나 앞에서 같은 것이 이어지면 빼고
  sec = doc.sections[target];
  const now = pageCodesIn(sec);
  const before = effectivePageCodes(doc, target, head, { strict: true });
  const wanted = [...wantMap.values()].filter((c) => {
    if (now.some((x) => x.slot === c.slot && x.paragraph === rangeHead)) return false;
    // 앞에서 이어지는 같은 칸이 같은 꼴이면 더하지 않는다 — 글은 보지 않는다(쓰는 AI 가 fill 로 바꾼 머리말 글을 예시 글로 되돌리지 않게, pageCodeShape)
    const carried = before.get(c.slot);
    return !(carried && (additive || pageCodeShape(carried) === pageCodeShape(c)));
  });
  const parts = wanted.filter((c) => c.tag !== 'hp:pageNum');
  checkControls(parts, '예시 구역');
  const labels = [];
  if (parts.length) {
    const importedIds = new Map();
    const binary = (id) => { if (!importedIds.has(id)) importedIds.set(id, doc._importBinary(src, id)); return importedIds.get(id); };
    const importXml = (xml) => importFormattingRefs(doc, src, xml, { binary }).replace(/(\bbinaryItemIDRef=")([^"]+)(")/g, (_m, open, id, close) => `${open}${escapeAttr(binary(decodeEntities(id)))}${close}`);
    const taken = doc.sections.map((s) => s.xml).join('');
    let xml = parts.map((c) => `<hp:ctrl>${c.sec.xml.slice(c.anchor.innerStart, c.anchor.elementEnd)}</hp:ctrl>`).join('');
    requireChartParts(src, xml);
    let all = taken;
    for (const file of doc.container.order) if (/^Contents\/masterpage\d+\.xml$/i.test(file)) all += doc.container.getText(file) || '';
    xml = reidentifyImportedContent(doc._importShapeParts(src, importXml(xml)), all, { pageParts: true });
    firstRunInsert(doc.sections[target], xml, { paragraph: head, clearLines: true });
    labels.push(...parts.map(pageCodeLabel));
  }
  if (pageNumWant && wanted.includes(pageNumWant)) {
    pageNumInsert(doc.sections[target], `<hp:ctrl>${pageNumWant.sec.xml.slice(pageNumWant.anchor.innerStart, pageNumWant.anchor.elementEnd)}</hp:ctrl>`, head);
    labels.push(pageCodeLabel(pageNumWant));
  }
  return labels;
}

/** 예시 구역 정의(fromPr — elements 의 hp:secPr)의 용지·여백·쪽 번호 시작을 구역 sec 에 */
function copyPaper(sec, fromPr) {
  const pick = (name, keys) => { const a = elements(fromPr.xml, name)[0]?.attrs; return a ? Object.fromEntries(keys.filter(k => a[k] != null).map(k => [k, a[k]])) : null; };
  const page = pick('hp:pagePr', ['width', 'height', 'landscape', 'gutterType']);
  const margin = pick('hp:margin', ['left', 'right', 'top', 'bottom', 'header', 'footer', 'gutter']);
  const start = pick('hp:startNum', ['pageStartsOn', 'page']);
  updateSecPr(sec, xml => {
    if (page && Object.keys(page).length) xml = attrPatch(xml, 'hp:pagePr', page);
    if (margin && Object.keys(margin).length) xml = attrPatch(xml, 'hp:margin', margin);
    if (start && Object.keys(start).length && elements(xml, 'hp:startNum').length) xml = attrPatch(xml, 'hp:startNum', start);
    return xml;
  });
}

/** 예시 구역 정의의 첫 쪽 감추기 값(hideFirst*)·바탕쪽을 대상 구역에 — 예전 pagePartsFrom 의 뒷부분(머리말·꼬리말은 setPageCodes 가 세운다) */
function sectionPartsFrom(doc, sec, source, from) {
  const selected = new Set(Object.keys(PAGE_PART_VISIBILITY));
  const sourceDefinition = elements(from.xml, 'hp:secPr')[0];
  if (!sourceDefinition) throw fail('BAD_DOCUMENT', '예시에서 구역 정의를 찾지 못했습니다.');
  const visibility = elements(sourceDefinition.xml, 'hp:visibility')[0]?.attrs ?? {};
  const masterSources = [];
  const refs = elements(sourceDefinition.xml, 'hp:masterPage');
  const manifest = elements(source.container.getText('Contents/content.hpf') || '', 'opf:item');
  if (!refs.length && Number(sourceDefinition.attrs.masterPageCnt) > 0) throw fail('BAD_DOCUMENT', '예시 구역의 바탕쪽 참조가 없습니다.');
  for (const { attrs: { idRef } } of refs) {
    const href = manifest.find(item => item.attrs.id === idRef)?.attrs.href ?? `Contents/${idRef}.xml`;
    const master = source.container.getText(href);
    if (!master || !elements(master, 'masterPage').length) throw fail('BAD_DOCUMENT', '예시 구역의 바탕쪽 자료를 찾지 못했습니다.');
    requireChartParts(source, master);
    masterSources.push(master);
  }
  const importedIds = new Map();
  const binary = id => { if (!importedIds.has(id)) importedIds.set(id, doc._importBinary(source, id)); return importedIds.get(id); };
  const importXml = xml => importFormattingRefs(doc, source, xml, { binary }).replace(/(\bbinaryItemIDRef=")([^"]+)(")/g,
    (_match, open, id, close) => `${open}${escapeAttr(binary(decodeEntities(id)))}${close}`);
  let taken = doc.sections.map(s => s.xml).join('');
  for (const file of doc.container.order) if (/^Contents\/masterpage\d+\.xml$/i.test(file)) taken += doc.container.getText(file) || '';
  const ids = masterSources.map(xml => { const r = reidentifyImportedContent(doc._importShapeParts(source, importXml(xml)), taken, { pageParts: true }); taken += r; return addMasterPage(doc, r); });
  // [hwpx-cowork] 2026-12-19 L1 N7 — 구역 보이기 값(hp:visibility)은 예시 것을 모두 옮긴다(첫 쪽 머리말·꼬리말·바탕쪽 감추기만이 아니라 hideFirstPageNum·hideFirstEmptyLine·테두리·배경·줄 번호 — 샘플 25)
  const hide = { ...Object.fromEntries([...selected].map(key => [PAGE_PART_VISIBILITY[key], visibility[PAGE_PART_VISIBILITY[key]] ?? '0'])), ...visibility };
  updateSecPr(sec, xml => setMasterPages(elements(xml, 'hp:visibility').length ? attrPatch(xml, 'hp:visibility', hide) : xml, ids));
}

function pagePartsFrom(doc, sec, source, from, { parts, anchors = [] }) {
  const selected = new Set(parts ?? Object.keys(PAGE_PART_VISIBILITY));
  const controls = pagePartControls(from, selected);
  const replaced = pagePartControls(sec, selected);
  const checkControls = (owner, list, where) => list.forEach(({ anchor: a }) => {
    if (a.ins || a.del || /<hp:(?:(?:insert|delete)(?:Begin|End)\b|fieldBegin\b[^>]*\btype="MEMO")/.test(owner.xml.slice(a.innerStart, a.elementEnd))) {
      throw fail('OVERLAP', `바꿀 머리말·꼬리말에 메모 또는 처리하지 않은 변경 추적이 있습니다(${where}).`);
    }
  });
  checkControls(from, controls, '예시 구역');
  checkControls(sec, replaced, `이 문서 구역 s${sec.index}`);
  const destinations = new Map(anchors.map(({ from, to }) => [from, to]));
  const sourceParagraphs = new Set(controls.map(c => c.paragraph));
  if (destinations.size !== anchors.length || [...destinations.keys()].some(p => !sourceParagraphs.has(p))) {
    throw fail('RANGE', `머리말·꼬리말이 있는 원본 문단마다 옮길 위치를 한 번만 지정하세요 — 원본에서 머리말·꼬리말이 있는 문단: ${[...sourceParagraphs].map((p) => `p${p}`).join(' · ') || '없음'}, 받은 anchors 의 from: ${anchors.map((a) => a.from).join(' · ')}`);
  }
  const running = new Map();
  for (const { anchor, paragraph } of controls) {
    const to = destinations.get(paragraph) ?? paragraph;
    if (!sec.bodyParas[to]?.runs.length) throw fail('RANGE', `머리말·꼬리말을 놓을 대상 문단 s${sec.index}/p${to}가 없습니다(이 구역의 본문 문단은 ${sec.bodyParas.length}개). anchors로 위치를 지정하세요.`);
    const ctrl = `<hp:ctrl>${from.xml.slice(anchor.innerStart, anchor.elementEnd)}</hp:ctrl>`;
    running.set(to, (running.get(to) || '') + ctrl);
  }
  const sourceDefinition = elements(from.xml, 'hp:secPr')[0];
  if (!sourceDefinition) throw fail('BAD_DOCUMENT', '예시에서 구역 정의를 찾지 못했습니다.');
  const visibility = elements(sourceDefinition.xml, 'hp:visibility')[0]?.attrs ?? {};
  const masterSources = [];
  if (selected.has('master_page')) {
    const refs = elements(sourceDefinition.xml, 'hp:masterPage');
    const manifest = elements(source.container.getText('Contents/content.hpf') || '', 'opf:item');
    if (!refs.length && Number(sourceDefinition.attrs.masterPageCnt) > 0) throw fail('BAD_DOCUMENT', '예시 구역의 바탕쪽 참조가 없습니다.');
    for (const { attrs: { idRef } } of refs) {
      const href = manifest.find(item => item.attrs.id === idRef)?.attrs.href ?? `Contents/${idRef}.xml`;
      const master = source.container.getText(href);
      if (!master || !elements(master, 'masterPage').length) throw fail('BAD_DOCUMENT', '예시 구역의 바탕쪽 자료를 찾지 못했습니다.');
      requireChartParts(source, master);
      masterSources.push(master);
    }
  }

  const importedIds = new Map();
  const binary = id => {
    if (!importedIds.has(id)) importedIds.set(id, doc._importBinary(source, id));
    return importedIds.get(id);
  };
  const importXml = xml => importFormattingRefs(doc, source, xml, { binary }).replace(/(\bbinaryItemIDRef=")([^"]+)(")/g,
    (_match, open, id, close) => `${open}${escapeAttr(binary(decodeEntities(id)))}${close}`);
  let taken = doc.sections.map(s => s.xml).join('');
  for (const file of doc.container.order) if (/^Contents\/masterpage\d+\.xml$/i.test(file)) taken += doc.container.getText(file) || '';
  const identify = xml => {
    const result = reidentifyImportedContent(xml, taken, { pageParts: true });
    taken += result;
    return result;
  };
  for (const [to, xml] of running) {
    requireChartParts(source, xml);
    running.set(to, identify(doc._importShapeParts(source, importXml(xml))));
  }
  const ids = masterSources.map(xml => addMasterPage(doc, identify(doc._importShapeParts(source, importXml(xml)))));
  const hide = Object.fromEntries([...selected].map(key => {
    const name = PAGE_PART_VISIBILITY[key];
    return [name, visibility[name] ?? '0'];
  }));
  const old = new Set(replaced.map(({ anchor }) => anchor.innerStart));
  if (old.size) {
    const edits = controlRemovalSpans(sec, a => old.has(a.innerStart)).map(span => ({ ...span, insert: '' }));
    for (const p of new Set(replaced.map(c => c.owner))) codeEditHelpers.dropLineseg(p, edits);
    sec.load(applyEdits(sec.xml, edits));
  }
  for (const [paragraph, xml] of running) firstRunInsert(sec, xml, { paragraph, clearLines: true });
  updateSecPr(sec, xml => {
    const patched = attrPatch(xml, 'hp:visibility', hide);
    return selected.has('master_page') ? setMasterPages(patched, ids) : patched;
  });
}

export function getPageLayout(doc, { agencyDetails = false } = {}) {
  return { unit: 'mm', sections: doc.sections.map((sec, section) => {
    const prop = elements(sec.xml, 'hp:secPr')[0]?.xml || '', page = elements(prop, 'hp:pagePr')[0]?.attrs || {};
    return { section, first_ref: `s${section}/p0`, paragraphs: sec.bodyParas.length, ...(agencyDetails ? {
      outline_numbering: outlineSummary(doc, sec),
      page_part_anchors: pagePartControls(sec, RUNNING_PARTS).map(({ kind, paragraph }) => ({ kind, paragraph })),
    } : {}),
      paper: { width_mm: mm(page.width), height_mm: mm(page.height), orientation: page.landscape === 'NARROWLY' ? 'landscape' : 'portrait', margins: Object.fromEntries(Object.entries(elements(prop, 'hp:margin')[0]?.attrs || {}).map(([k,v]) => [k, mm(v)])) },
      start: elements(prop, 'hp:startNum')[0]?.attrs || {}, visibility: elements(prop, 'hp:visibility')[0]?.attrs || {},
      headers: elements(sec.xml, 'hp:header').map(e => ({ ...e.attrs, text: plain(e.xml) })),
      footers: elements(sec.xml, 'hp:footer').map(e => ({ ...e.attrs, text: plain(e.xml) })),
      page_numbers: elements(sec.xml, 'hp:pageNum').map(e => e.attrs),
      master_pages: elements(prop, 'hp:masterPage').map(e => {
        const xml = doc.container.getText(`Contents/${e.attrs.idRef}.xml`) || '';
        const a = elements(xml, 'masterPage')[0]?.attrs || {};
        const charts = agencyDetails ? chartRefs(xml).length : 0;
        return { id: e.attrs.idRef, type: a.type, pageNumber: a.pageNumber, pageDuplicate: a.pageDuplicate, pageFront: a.pageFront, text: plain(xml), images: elements(xml, 'hc:img').map(i => i.attrs.binaryItemIDRef), ...(charts ? { charts } : {}) };
      }) };
  }) };
}

function rebuild(doc) {
  // [hwpx-cowork] 2026-12-04 뼈대 추출과 같은 구역 번호·패키지 갱신 경로를 쓴다.
  doc.rebuildSections();
}

function nestedSnapshot(doc) {
  const out = [], counts = new Map();
  for (const sec of doc.sections) for (const p of sec.paras) {
    if (p.body != null) continue;
    let parent = p, kind = 'body';
    while (parent.parent) {
      // [hwpx-cowork] 2026-12-04 각주·미주 안 문단도 따로 센다 — 조판 부호 op 가 문단에 각주를 넣거나 지우면 같은 문단의 표 칸 문단 차례(slot)가 밀리지 않게
      // [hwpx-cowork] 2026-12-04 글이 같은 머리말·주석도 한/글의 부호 id별로 구분한다.
      if (['hp:header','hp:footer','hp:fieldBegin','hp:footNote','hp:endNote'].includes(parent.container)) {
        const owner = [...controlChildren(sec, parent.parent)].find(a => a.inner === parent.container && a.innerStart < parent.start && a.elementEnd >= parent.end);
        kind = parent.container + '|' + (owner?.innerAttrs?.get('id') ?? owner?.innerAttrs?.get('instId') ?? '');
      }
      parent = parent.parent;
    }
    const host = parent.ref;
    const key = host+'|'+kind, slot = counts.get(key) || 0; counts.set(key,slot+1);
    out.push({ ref: p.ref, host, kind, slot, xml: sec.xml.slice(p.start,p.end), text: kind === 'body' ? null : Section.text(p, 'final') });
  }
  return out;
}

/**
 * [hwpx-cowork] 여러 문단 서식(restyle)의 at → 문단 주소 목록(2026-11-18). 범위·구역·'*' 는 본문 문단만(표 칸·글상자 안은 표 주소로 따로 준다),
 * 표는 칸의 문단(캡션 제외) — { table, row_from?, row_to?, col_from?, col_to? } 는 그 범위에 걸친 칸만(합친 칸은 걸치면 든다, 0부터)
 */
/**
 * [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기(tighten)의 대상: restyleRefs 에 고른 문단이 품은 표(칸 안 표까지)의 칸·캡션 문단을 더한다 —
 * 조이기는 쪽에 드는 높이를 줄이는 일이라 범위·구역·'*' 의 표도 그 문단과 함께 조인다(format 의 '*' 는 본문 문단만인 것과 다르다)
 */
export function tightenRefs(doc, at) {
  const refs = restyleRefs(doc, at); const set = new Set(refs); const out = [...refs];
  const tables = doc.tables({ captionParagraphs: true });
  for (let grew = true; grew;) {
    grew = false;
    for (const t of tables) {
      if (!set.has(t.key.slice(0, t.key.lastIndexOf('#'))) || set.has(t.key)) continue;
      set.add(t.key); grew = true;
      for (const r of [...(t.caption?.paragraphs || []).map((p) => p.ref), ...t.cells.flatMap((c) => c.refs)]) if (!set.has(r)) { set.add(r); out.push(r); }
    }
  }
  return out;
}

export function restyleRefs(doc, at) {
  const out = []; let tables = null; let uses = null;
  const body = (si, from, to) => {
    const sec = doc.sections[si]; if (!sec) throw fail('NO_PARAGRAPH', `구역이 없습니다: s${si}(${sectionSpan(doc)})`);
    if (from < 0 || to >= sec.bodyParas.length || from > to) throw fail('NO_PARAGRAPH', `문단 범위가 문서 밖입니다: s${si}/p${from}..p${to}(이 구역의 본문 문단은 p0~p${sec.bodyParas.length - 1})`);
    for (let i = from; i <= to; i++) out.push(`s${si}/p${i}`);
  };
  const table = (key, range = {}) => {
    tables ??= doc.tables();
    const t = tables.find((x) => x.key === key); if (!t) throw fail('NO_TABLE', `표를 찾지 못했습니다: ${key}(read view='tables') — ${tables.length ? `이 문서의 표: ${someOf(tables.map((x) => x.key))}` : '이 문서에 표가 없습니다'}`);
    const r0 = range.row_from ?? 0; const r1 = Math.min(range.row_to ?? t.rows - 1, t.rows - 1); const c0 = range.col_from ?? 0; const c1 = Math.min(range.col_to ?? t.cols - 1, t.cols - 1);
    if (r0 > r1 || c0 > c1) throw fail('RANGE', `표 ${key} 의 칸 범위가 표 밖입니다(${t.rows}×${t.cols}, 0부터)`);
    for (const c of t.cells) if (c.row <= r1 && c.row + c.rowSpan - 1 >= r0 && c.col <= c1 && c.col + c.colSpan - 1 >= c0) out.push(...c.refs);
  };
  for (const item of at || []) {
    if (item?.style) {
      const source = namedStyle(doc, item.style);
      if (!source || source.type !== 'PARA') throw fail('NO_STYLE', `대상 문단 스타일 「${item.style}」을 찾지 못했습니다${source ? `(「${source.name}」은 글자 스타일 — at 의 style 은 문단 스타일)` : ''}. read(view='styles')에서 이름을 확인하세요 — 이 문서의 문단 스타일: ${paraStyleNames(doc)}`);
      uses ??= styleUsage(doc);
      const refs = uses.get(source.id);
      if (!refs?.length) throw fail('NO_PARAGRAPH', `「${source.name}」을 쓰는 문단이 없습니다`);
      for (const ref of refs) out.push(ref);
      continue;
    }
    if (item && typeof item === 'object') { table(item.table, item); continue; }
    const v = String(item); let m;
    if (v === '*') { doc.sections.forEach((s, si) => { if (s.bodyParas.length) body(si, 0, s.bodyParas.length - 1); }); continue; }
    if ((m = /^s(\d+)$/.exec(v))) { const sec = doc.sections[Number(m[1])]; if (!sec) throw fail('NO_PARAGRAPH', `구역이 없습니다: ${v}(${sectionSpan(doc)})`); if (sec.bodyParas.length) body(Number(m[1]), 0, sec.bodyParas.length - 1); continue; }
    if ((m = RESTYLE_RANGE.exec(v))) {
      const a = Number(m[1]); const b = Number(m[3] ?? m[1]);
      if (a > b || (a === b && Number(m[2]) > Number(m[4]))) throw fail('RANGE', `범위의 앞뒤가 바뀌었습니다: ${v}`);
      for (let si = a; si <= b; si++) {
        const sec = doc.sections[si]; if (!sec) throw fail('NO_PARAGRAPH', `구역이 없습니다: s${si}(범위 ${v} — ${sectionSpan(doc)})`);
        const from = si === a ? Number(m[2]) : 0; const to = si === b ? Number(m[4]) : sec.bodyParas.length - 1;
        if (to >= from) body(si, from, to);
      }
      continue;
    }
    if (v.includes('#')) { table(v); continue; }
    out.push(v);
  }
  return out;
}

// 표준서식 스타일 원본(새 문서 바탕 server/templates/blank.hwpx — '&본문 1.'·'&표내용__' 등 24개(2026-12-10 '&참고문헌' 더함), 실험 편집 server/document-edit.js 의 import_styles 와 같은 원본).
// 한 번만 읽는다. 들여오기(copyStyleDefinitionsFromSync)는 받는 문서의 머리만 고친다
let standardSource = null;
export function standardStyleSource(doc) {
  standardSource ??= new doc.constructor(containerFromBytesSync(fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url))));
  return standardSource;
}
/** [hwpx-cowork] 2026-12-11 서버 시작 때 표준서식 원본을 읽고 서식 들이기 원본 셈(뜻 꼴)까지 해 둔다(마스터 캐시 미리 데움 — 첫 styles import:'standard' 가 기다리지 않게). → 센 정의 수 */
export function warmStandardStyleSource(Doc) {
  return warmFormatSource(standardStyleSource({ constructor: Doc }));
}
// 들여온 결과는 받는 문서의 머리 글로 정해진다(표준서식 원본에는 포함 글꼴·그림 채움이 없다) — 같은 머리에는 다시 계산하지 않는다.
// 머리가 큰 문서(문단 모양 301개·453KB)에서 들여오기 한 번이 3.3초이고, 저장 한 번에 사전 검사 사본·제안 만들기·반영이 같은 머리로 되풀이한다
const importedHeaders = new Map();
function importStandardStyles(doc) {
  const before = doc.header.xml; const hit = importedHeaders.get(before);
  if (hit !== undefined) { doc.header.xml = hit; return; }
  copyStyleDefinitionsFromSync(doc, standardStyleSource(doc));
  importedHeaders.set(before, doc.header.xml);
  if (importedHeaders.size > 6) importedHeaders.delete(importedHeaders.keys().next().value);
}
/** 표준서식 스타일 이름들(들여올 수 있는 것 — read view='styles' 가 보인다) */
export function standardStyleNames(doc) { return formattingCatalog(standardStyleSource(doc)).styles.map((s) => ({ name: s.name, type: s.type })); }

/** 개체 → 본문 결과 한 줄(제안 카드·작업 기록 메모에 보인다) */
export function structureLabel(r) {
  if (!r) return '개체 → 본문';
  const n = (v) => Number(v).toLocaleString('ko-KR');
  const parts = [];
  if (r.tables.length) parts.push(`표 ${r.tables.length}개(${r.tables.slice(0, 4).map(t => `${t.rows}×${t.cols}`).join('·')}${r.tables.length > 4 ? ' …' : ''})`);
  if (r.paragraphs) parts.push(`문단 ${n(r.paragraphs)}개`);
  parts.push(`글상자·선 ${n(r.removed)}개 지움`);
  // 남는 개체도 지우기(remove_rest — 같은 호출의 개체 지우기를 합친 것 포함): 안에 든 글이 함께 사라졌으면 그 글자 수를 밝힌다
  if (r.removedRest) parts.push(`남은 개체 ${n(r.removedRest)}개도 지움${r.text?.removedWithObjects ? `(안의 글자 ${n(r.text.removedWithObjects)}자 포함)` : ''}`);
  if (r.dropped.length) parts.push(`${[...new Set(r.dropped.map(d => d.why))].join('·')} ${n(r.dropped.length)}줄 버림`);
  if (r.sections[0] !== r.sections[1]) parts.push(`구역 ${r.sections[0]}→${r.sections[1]}`);
  if (r.margins) parts.push(`여백 좌우 ${r.margins.left ?? '-'}mm`);
  // 쪽 배경 그림(2026-11-17 — engine/flow.js pageBackgrounds): 지운 수, 글 뒤로 보낸 수(내용으로 보여 지우지 않은 것 포함)
  const bg = r.backgrounds;
  if (bg?.removed) parts.push(`쪽 배경 그림 ${n(bg.removed)}장 지움`);
  if (bg?.behind) parts.push(`쪽 배경 그림 ${n(bg.behind)}장 글 뒤로${bg.content ? `(내용으로 보여 지우지 않음 ${n(bg.content)}장)` : ''}`);
  if (r.kept) parts.push(`남긴 개체 ${n(r.kept)}개`);
  // 옮긴 글 영역에 겹치는 글 앞 개체(알림 — engine/flow.js coveringObjects)
  if (r.covering?.count) parts.push(`⚠ 글 앞 개체 ${n(r.covering.count)}개가 옮긴 글 영역에 겹침`);
  return `개체 → 본문: ${parts.join(' · ')}`;
}

/**
 * [hwpx-cowork] 2026-12-03 구역 0 첫 문단이 비었는가(글·개체·필드 없음 — 구역 정의·단 정의·머리말 같은 조판 부호만) — 빈 새 문서의 맨 앞.
 * insert_document 의 예시 범위를 그 자리에 채운다(engine/doc.js insertDocumentAfter intoEmpty)
 */
// [hwpx-cowork] 2026-12-18 at = 구역 0 의 몇째 본문 문단인지(기본 첫 문단) — 메모 자리 뒤 넣기 판정(startPart)이 앞 문단 모두를 본다
function blankFirstParagraph(doc, { memos: allowMemos = false, at = 0 } = {}) {
  const sec = doc.sections[0]; const p = sec?.bodyParas[at]; if (!p) return false;
  // [hwpx-cowork] 2026-12-03 본문이 직접 소유한 글자와 부호로 판단한다. 머리말·메모 안 글은 남기고 탭·수식·폼 같은 본문은 보존한다.
  // [hwpx-cowork] 2026-12-04 사용자 지시: 빈 문서 맨 앞에 든 AI 작업 기록 메모는 줄 간격 0% 의 제 문단에 두고 AI 내용은 그 뒤 문단으로 넣는다 —
  //  메모가 든 첫 문단은 채우지 않는다(종전 12-03 은 '메모만 있어도 채움' — 그 메모가 제목 상자·첫 글을 감싸 조판 부호가 섞였다, 운영 mx8dmptwfd9330).
  //  allowMemos = 빈 새 문서인지만 볼 때(요청을 만들 때 — 앞 요청의 메모 문단이 남아 있어도 내용은 빈 문서)
  const memos = new Set(p.anchors.filter(a => a.inner === 'hp:fieldBegin' && a.innerAttrs?.get('type') === 'MEMO').map(a => a.innerAttrs.get('id')));
  if (memos.size && !allowMemos) return false;
  return !p.chars.length && p.anchors.every(a => a.name === 'hp:secPr' || (a.name === 'hp:ctrl' && (
    ['hp:header', 'hp:footer', 'hp:colPr', 'hp:pageNum', 'hp:pageHiding', 'hp:newNum'].includes(a.inner)
    || (a.inner === 'hp:fieldBegin' && a.innerAttrs?.get('type') === 'MEMO')
    || (a.inner === 'hp:fieldEnd' && memos.has(a.innerAttrs?.get('beginIDRef'))))));
}

/**
 * [hwpx-cowork] 2026-12-11 빈 새 문서의 맨 앞 빈 문단에 메모만 들어 있어 기관 서식의 첫 내용을 그 자리에 채우지 못할 때(12-04 — 메모가 첫 내용을 감싸지 않게)
 * 그 문단을 줄 간격 0% 로 접는다 — 작업 기록 메모 문단(server/service.js _emptyDocMemo)과 같은 꼴. 30쪽 공고문 실험(Codex): AI 의견 메모가 든 빈 첫 줄(11pt·180%)이
 * 남아 예시에서 첫 쪽에 함께 들던 목차 상자가 2쪽으로 밀렸다. 글·개체가 있거나 메모가 없으면(채울 수 있는 빈 문단) 그대로 → 접었는가
 */
function collapseMemoFirst(doc) {
  // 빈 새 문서(구역 하나·본문 문단 하나)일 때만 — 쓰던 문서의 빈 첫 줄은 사람이 둔 것일 수 있다
  if (doc.sections.length !== 1 || doc.sections[0].bodyParas.length !== 1) return false;
  if (blankFirstParagraph(doc) || !blankFirstParagraph(doc, { memos: true })) return false;
  formatParagraphs(doc, ['s0/p0'], { paragraph: { lineSpacing: { type: 'PERCENT', value: 0 } } });
  rebuild(doc);
  return true;
}

/**
 * [hwpx-cowork] 2026-12-04 빈 새 문서인가 — 구역 하나·본문 문단 하나이고 그 문단에 글·개체가 없다(구역·단 정의·머리말 같은 조판 부호와 메모만).
 * 요청을 만들 때 '빈 문서 맨 앞에서 시작한 요청'(target.emptyDoc)을 가린다 — 그 요청의 작업 기록 메모는 줄 간격 0% 의 첫 문단에 둔다(server/service.js).
 */
export function isBlankNewDocument(doc) {
  return doc.sections.length === 1 && doc.sections[0].bodyParas.length === 1 && blankFirstParagraph(doc, { memos: true });
}

/** [hwpx-cowork] 2026-12-04 첫 문단(s0/p0)에 글·개체가 없는가(조판 부호·메모만) — 작업 기록 메모 문단으로 쓸 수 있는가 */
export function firstParagraphHoldsNoContent(doc) {
  return blankFirstParagraph(doc, { memos: true });
}

// [hwpx-cowork] 2026-12-11 skeleton·insert_document 의 fill 에 든 edit op(engine/agency/fill-ops.js): 원본 doc 에 반영 → { doc, from?, to?, memos, count, labels }.
// copy = 공유 원본(sourceOf — 같은 호출의 다른 op 도 읽는다)이면 사본을 떠서(등록 자리·역할 스타일 표도 함께). op 항목이 없으면 원본 그대로
// [hwpx-cowork] 2026-12-11 같은 원본 내용·같은 fill op 의 결과 기억(사용자 지시 '첫 dry_run 31초의 까닭을 찾아 고쳐') — 실험 9 첫 dry_run 에서 insert_document 6개의
// fill op(칸 글 바꾸기 148개)를 30쪽 예시 사본 위에서 영수증 미리 보기·제안 만들기 검사·반영 흉내로 같은 입력에 5번씩(30번, 25초), 뼈대 fill op 는 dry_run 마다 두 번씩
// 다시 반영했다. 결과는 원본 내용(docContentKey)·등록 자리·범위·fill op 값·서버 길의 조건(fillOps.memoKey — 문서·작성자·첨부 목록)만으로 정해지므로 앞서 만든 결과를 준다:
// 사본 길(copy)은 결과 사본을, 제자리 길(뼈대 — 이 op 만의 사본을 고친다)은 결과 글(머리·구역)을 그 문서에 다시 읽힌다(Section.load — 전체 다시 읽기와 같은 결과).
// 기억하지 않는 것: 메모를 단 fill(메모 시각·번호가 그때마다 다르다)·오류·제자리 길에서 묶음 자료(그림 파일 등)·구역 수가 바뀐 fill. 끄기 HWPX_CONTENT_MEMO=0
// [hwpx-cowork] 2026-12-22 결과 사본을 통째로(읽은 구조까지) 들던 것을 원본과 다른 부분의 글만 들게 — 긴 시행지침(예시 690만 자)으로 쓴 시험 반영 한 번 뒤 정리해도 힙 2.2GB 가 남아
// (기억을 끄면 0.35GB) 운영 서버가 한가할 때도 메모리를 정리하느라 4~8초씩 멈췄다. 쓸 때는 원본의 새 사본에 그 부분을 끼워 넣는다(반영을 막 마친 사본과 같은 상태 — 뼈대 길이 하던 것과 같은 원리).
// fill 이 묶음 자료(그림 파일 등)·구역 수까지 바꾼 결과는 예전처럼 사본째(셈은 문서 글자 수 전체). 5분 안 쓰면 비운다
const fillStageMemo = new BoundedMemo('fillStage', { entries: 96, chars: 32 << 20, idleMs: 5 * 60 * 1000 });
/** was → now 에서 달라진 가운데 { n(was 길이), a(같은 앞), b(같은 뒤), mid } | null(같음). mid 는 새로 만든 글이다 — 잘라 낸 글은 원래 글 전체를 붙잡는다(V8) */
function textDelta(was, now) {
  if (was === now) return null;
  const a = commonPrefix(was, now); const b = commonSuffix(was, now, Math.min(was.length, now.length) - a);
  return { n: was.length, a, b, mid: JSON.parse(JSON.stringify(now.slice(a, now.length - b))) };
}
const withDelta = (was, d) => was.slice(0, d.a) + d.mid + was.slice(was.length - d.b);
const memoJson = (v) => JSON.stringify(v ?? null, (k, x) => (x instanceof Map ? ['Map', [...x]] : x instanceof Set ? ['Set', [...x]] : x));
function fillStageKey(input, items, { fillOps, range, what, copy }) {
  if (typeof fillOps?.memoKey !== 'string') return null;
  const base = docContentKey(input); if (!base) return null;
  return crypto.createHash('sha256').update(memoJson(['fill-stage-1', copy ? 'copy' : 'place', base, input.agencySlots, what, range, items, fillOps.memoKey])).digest('hex');
}
// 제자리 길: fill 이 머리·구역 글 밖(묶음 자료·구역 수)을 바꾸었는지 — 바꾸었으면 기억하지 않는다
const docShape = (doc) => ({ files: doc.container?.files, values: doc.container?.files ? [...doc.container.files.values()] : [], revision: doc.container?.revision, order: doc.container?.order?.join('\n'), names: (doc.sectionNames || []).join('\n'), n: doc.sections.length });
const sameShape = (a, b) => a.files === b.files && a.revision === b.revision && a.order === b.order && a.names === b.names && a.n === b.n && a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
/**
 * [hwpx-cowork] 2026-12-19 L10 W5(기관서식 샘플 30 평가 03·21·24 — 목록 줄이 예시보다 적으면 남는 줄을 지울 길이 insert_document 에 없었다):
 * 예시 범위 조각(seg — 원본 input 의 from~to)에서 fill 의 글 바꾸기로 글이 모두 없어진 줄 → 뼈대와 같은 규칙(engine/agency/skeleton.js emptiedLines)으로
 * 알리고 op.drop_emptied_lines 면 지운다. 조각(source — 첫 본문 문단은 구역 정의 문단, 그 뒤가 범위 문단)의 문단과 원본 범위 문단을 문서 차례로 맞대되,
 * fill 이 늘린 줄(find 가 문단 글 전체 · with 의 줄바꿈 — 늘린 문단은 그 문단 바로 뒤)은 건너뛴다. 맞대지 못하면(수가 어긋남) { unknown:true } — 아무것도 지우지 않는다.
 * fill 의 op 항목(조각을 뜨기 전 원본 사본에 반영 — 줄째 지우기는 그 op 의 delete_paragraphs)이 비운 줄은 원본에서 이미 빈 줄이라 세지 않는다
 */
function emptiedInSnippet(input, source, seg, op) {
  const m1 = /^s(\d+)\/p(\d+)$/.exec(String(seg?.from ?? '')); const m2 = /^s(\d+)\/p(\d+)$/.exec(String(seg?.to ?? seg?.from ?? ''));
  if (!m1 || !m2 || m1[1] !== m2[1]) return null;
  const si = Number(m1[1]); const a = Number(m1[2]); const b = Number(m2[2]);
  const sec = source.sections[si]; const src = input.sections[si];
  if (!sec || !src) return null;
  const top = (p) => { let q = p; while (q.parent) q = q.parent; return q.body; };
  const visible = (p) => p.chars.some((c) => !c.del && String(c.ch).trim());
  const compact = (s) => String(s ?? '').replace(/\s+/gu, '');
  const before = src.paras.filter((p) => { const t = top(p); return t != null && t >= a && t <= b; });
  const after = sec.paras.filter((p) => { const t = top(p); return t != null && t >= 1; });
  const adds = new Map(); let total = 0; const taken = new Set();
  for (const f of op.fill || []) {
    if (isFillOp(f) || typeof f?.find !== 'string' || typeof f.with !== 'string' || !f.with.includes('\n')) continue;
    const want = compact(f.find); const nth = Number.isInteger(f.occurrence) ? f.occurrence : 1; let seen = 0;
    const i = before.findIndex((p) => !taken.has(p) && want && compact(Section.text(p, 'final')) === want && ++seen === nth);
    if (i < 0) continue;
    taken.add(before[i]); const n = f.with.split('\n').length - 1; adds.set(i, (adds.get(i) || 0) + n); total += n;
  }
  if (after.length !== before.length + total) return { left: [], removed: 0, unknown: true };
  const had = new Set(); let shift = 0;
  before.forEach((p, i) => { if (visible(p)) had.add(after[i + shift].ref); shift += adds.get(i) || 0; });
  return emptiedLines(sec, had, { drop: op.drop_emptied_lines === true });
}

function fillOpStage(input, op, { copy = false, fillOps = null, range = null, what = op.op } = {}) {
  const items = fillOpItems(op.fill);
  if (!items.length) return { doc: input, memos: new Set(), count: 0 };
  const span = range ? { from: op.from || op.to, to: op.to || op.from } : null;
  const key = fillStageKey(input, items, { fillOps, range: span, what, copy });
  const hit = key ? fillStageMemo.get(key) : undefined;
  // [hwpx-cowork] 2026-12-21 E-perf C5 — 사본 = new input.constructor(cloneContainerSync(input)), 구역은 다시 읽지 않는다
  let work = copy ? shareDocSync(hit?.doc || input) : input;
  if (copy) for (const k of ['agencySlots', 'agencyRoleStyles']) if (input[k] !== undefined) work[k] = input[k];
  const fits = (d, x) => !d || d.n === x.length;
  if (hit && (hit.doc || (fits(hit.header, work.header.xml) && hit.sections.length === work.sections.length && hit.sections.every((d, i) => fits(d, work.sections[i].xml))))) {
    if (!hit.doc) {
      if (hit.header) work.header.xml = withDelta(work.header.xml, hit.header);
      hit.sections.forEach((d, i) => { if (d) work.sections[i].load(withDelta(work.sections[i].xml, d)); });
    }
    if (hit.slots !== undefined) work.agencySlots = structuredClone(hit.slots);
    return { doc: work, ...hit.res, memos: new Set(), labels: [...hit.res.labels], notes: [...hit.res.notes] };
  }
  const was = key ? { shape: docShape(work), header: work.header.xml, sections: work.sections.map((s) => s.xml) } : null;
  const res = runFillOps(work, items, fillOps, { what, range: span });
  const light = !!was && sameShape(was.shape, docShape(work));
  if (key && res && !res.memos.size && (copy || light)) {
    const { memos, ...rest } = res;
    const saved = { slots: work.agencySlots === undefined ? undefined : structuredClone(work.agencySlots), res: { ...rest, labels: [...(rest.labels || [])], notes: [...(rest.notes || [])] } };
    let chars = 0;
    if (light) { saved.header = textDelta(was.header, work.header.xml); saved.sections = work.sections.map((s, i) => textDelta(was.sections[i], s.xml)); for (const d of [saved.header, ...saved.sections]) chars += d ? d.mid.length : 0; }
    else { saved.doc = shareDocSync(work); chars = work.header.xml.length + work.sections.reduce((n, s) => n + s.xml.length, 0); }
    fillStageMemo.set(key, saved, chars);
  }
  return { doc: work, ...res };
}
/** 넣은 뒤: fill 이 단 메모를 넣은 문단에 다시 달고 영수증 칸(fill_ops·fill_notes·fill_memos)을 낸다 */
function fillStageReport(doc, stage, notes, memoList, author) {
  const placed = memoList.length ? placeFillMemos(doc, memoList, { author }) : 0;
  const lost = Math.max(0, memoList.length - placed) + Math.max(0, (stage.memos?.size || 0) - memoList.length);
  // [hwpx-cowork] 2026-12-11 fill 의 op 가 건너뛴 항목(원문과 같은 바꾸기 — server/fill-ops.js)의 알림을 글 바꾸기 알림 앞에
  const all = [...(stage.notes || []), ...notes];
  return { ...(stage.count ? { fill_ops: fillOpsLabel(stage) } : {}), ...(all.length ? { fill_notes: all } : {}), ...(placed ? { fill_memos: placed } : {}), ...(lost ? { fill_memos_lost: lost } : {}) };
}

/** Returns reversible address maps; callers remap proposals/requests/memo threads. */
export function editPageLayout(doc, ops, options = {}) {
  const onlyStyles = ops.every(op => op.op === 'styles' || op.op === 'restyle');
  const assets = options.agencySkill === true && ops.some(op => op.op === 'styles' && op.import && typeof op.import === 'object');
  return onlyStyles ? formattingTransaction(doc, () => applyLayoutOps(doc, ops, options, true), { assets }) : applyLayoutOps(doc, ops, options, false);
}

function applyLayoutOps(doc, ops, { attachmentBytes = () => { throw fail('BAD_IMAGE', '그림 첨부가 필요합니다.'); }, documentOf = () => { throw fail('BAD_DOCUMENT', '끼워 넣을 문서 첨부가 필요합니다.'); }, author = null, fillOps = null,
  agencySkill = ops.some(isAgencyInsertion), fillFirst = doc.sections.length === 1 && doc.sections[0].bodyParas.length === 1, memoLine = false, notFirst = false, keepDirect = null }, onlyStyles) {
  // [hwpx-cowork] 2026-12-22 notFirst = 이 넣기 앞에 같은 요청의 다른 넣기가 먼저 놓인다(server/service.js _firstSpotTaken — 제안을 만들 때 아직 빈 문서에 해 보는 미리 보기).
  // 반영할 때는 빈 문서의 첫 내용이 아니므로 쪽 설정 기본(page_codes_default)을 세우지 않고 그렇게 알리지도 않는다
  const beforeNested = onlyStyles ? [] : nestedSnapshot(doc);
  const mapping = doc.sections.map((s, si) => s.bodyParas.map((_, i) => ({ old: [si, i], to: [si, i] }))).flat();
  // 지워진 문단(to = null — 개체 → 본문이 비게 된 문단을 지운다)은 그대로 둔다
  // [hwpx-cowork] 2026-12-03 넣은 덩어리(blocks — 넣기 op 마다 첫·끝 본문 문단)도 같은 옮김으로 따라간다 → 반환 inserted(제안의 꼬리 — service._insertAfterRef)
  const blocks = [];
  const splitHeads = new Map();   // [hwpx-cowork] 2026-12-25 늦은 구역 나눔이 나눈 문단의 글(이름표)
  // [hwpx-cowork] 2026-12-10 fit — 쪽 설정을 바꾼 구역(끝에서 표·그림을 본문 폭에). 구역 번호가 아니라 그 구역의 첫·끝 본문 문단을 기억해 같은 호출의
  // 구역 나누기·넣기·합치기를 따라간다(검토 2026-12-10 — 번호로 두면 뒤 split_section 이 그림을 다음 구역으로 밀고 엉뚱한 새 구역을 맞췄다).
  // before = 바꾸기 전 본문 폭(본문 폭이 실제로 줄었을 때만, 그 전 본문 안에 들던 개체만 줄인다). off = 그 op 의 fit:false(그 구역은 맞추지 않음)
  const fitMarks = [];
  // [hwpx-cowork] 2026-12-21 E-perf(지휘자 추가 — S-rest S4 17번) own = 쪽 설정을 바꾼 op 가 스스로 넣은 덩어리(blocks — 예시 범위·뼈대). 그 개체는 쪽 설정을 가져온 예시 구역의 폭으로
  // 짜였고 바꾸기 전에 이 문서에 없었다(fit 은 '바꾸기 전 본문 안에 들던 개체'만 — 위 before) → 맞추지 않는다. 17번 영역 13 「[서식 1-1]」: new_section 이 구역을 나눈 뒤
  // 앞 구역 폭 48758 을 전으로 기억하고 예시 폭 42521 을 세워 예시 자기 표(150mm, 바깥 여백 포함 예시 본문을 조금 넘는 꼴)를 149mm·칸 장평 99% 로 줄였다
  const markFit = (si, owner, off, own = []) => {
    const sec = doc.sections[si]; if (!sec) return;
    fitMarks.push({ first: [si, 0], last: [si, Math.max(0, sec.bodyParas.length - 1)], before: sectionTextWidth(sec), owner, off: !!off, own });
  };
  const moveMarks = fn => { for (const m of fitMarks) { if (m.gone) continue; const a = fn(...m.first), z = fn(...m.last); if (!a || !z) m.gone = true; else { m.first = a; m.last = z; } } };
  const move = fn => {
    moveMarks(fn);
    for (const m of mapping) if (m.to) m.to = fn(...m.to);
    for (const b of blocks) { if (b.gone) continue; const a = fn(b.si, b.first), z = fn(b.si, b.last); if (!a || !z || a[0] !== z[0]) b.gone = true; else { b.si = a[0]; b.first = a[1]; b.last = z[1]; } }
  };
  // 넣기 op 의 after 를 반영 전 주소로 읽을 수 있는가(앞에 넣기 아닌 '주소를 바꾸는 op' 가 없을 때) · 같은 after 의 앞 덩어리
  let translate = agencySkill; const stacks = new Map();
  /** 넣기 op 가 넣을 자리 [구역, 문단] — 같은 after 의 앞 넣기가 있으면 그 덩어리 끝 뒤, 아니면 옮김표로 옮긴 after */
  const insertAt = (op, what) => {
    const [, sn, pn] = /^s(\d+)\/p(\d+)$/.exec(op.after) || [];
    let si = Number(sn), pi = Number(pn);
    if ((translate || op.op === 'insert_coded') && sn != null) {
      const prev = stacks.get(op.after);
      if (prev && !prev.gone) { si = prev.si; pi = prev.last; }
      else { const m = mapping.find((x) => x.old[0] === si && x.old[1] === pi); if (m) { if (!m.to) throw fail('PAGE_LAYOUT', `${what} 자리(after)가 앞 op 로 지워졌습니다: ${op.after}`); [si, pi] = m.to; } }
    }
    if (!doc.sections[si]?.bodyParas[pi]) throw fail('PAGE_LAYOUT', `${what} 자리(after)가 본문 문단 범위 밖입니다: ${op.after}`);
    return [si, pi];
  };
  // [hwpx-cowork] 2026-12-04 부호를 든 문단도 일반 넣기와 꼬리·옮김표를 공유한다. 기관 서식이 꺼져도 쓰인다.
  const placed = (op, si, first, last) => {
    const b = { op, si, first, last };
    if (agencySkill || op.op === 'insert_coded') blocks.push(b);
    if (translate || op.op === 'insert_coded') stacks.set(op.after, b);
  };
  // [hwpx-cowork] 2026-12-03 한 호출의 원본(첨부·skill 예시)은 한 번만 읽는다 — 읽기만 하는 쓰임(스타일 들여오기·범위 떼기·표 본보기)끼리 나눠 쓴다.
  // 2차 실제 실행에서 같은 예시 범위 넣기 다섯 + 스타일 들여오기가 원본을 여섯 번 풀어 서버 스레드를 11초 넘게 막았다(조회가 끊겨 실행이 멈춘 것으로 보였다)
  const sources = new Map();
  // [hwpx-cowork] 2026-12-11 셋째 인자 readOnly — 서버는 이 쓰임에 마스터 캐시의 함께 쓰는 문서를 준다(호출을 넘어 나눠 씀, server/master-docs.js — 고치면 서버가 알아채 버린다)
  const sourceOf = (aid, ref) => { const k = `${aid}|${ref?.resource || ''}`; if (!sources.has(k)) sources.set(k, documentOf(aid, ref, { readOnly: true })); return sources.get(k); };
  const reports = new Map();
  const notes = new Map();   // styles·restyle 의 결과(라벨에 쓴다)
  // [hwpx-cowork] 2026-12-04 조판 부호 op 의 주소는 반영 전 문서 주소 — 지금 문서 주소로(앞 op 가 문단을 넣거나 옮겼으면 옮김표로).
  // 고치기·지우기할 부호는 묶음을 시작할 때 정체(그 문단에서 같은 XML 의 몇째)를 재 둔다 — 같은 문단에 앞 op 가 부호를 넣거나 지워도 같은 부호를 찾는다
  const curRef = (ref) => {
    const m = /^s(\d+)\/p(\d+)(.*)$/.exec(String(ref)); if (!m) return ref;
    const hit = mapping.find((x) => x.old[0] === Number(m[1]) && x.old[1] === Number(m[2]));
    if (!hit) return ref;
    if (!hit.to) throw fail('PAGE_LAYOUT', `조판 부호 자리 문단이 앞 op 로 지워졌습니다: ${ref}`);
    return `s${hit.to[0]}/p${hit.to[1]}${m[3]}`;
  };
  // [hwpx-cowork] 2026-12-09 구역 나누기(split_section 과 같은 규칙) — si 구역의 pi 문단부터 새 구역. 새 구역 정의는 지금 구역 것을 옮긴다
  const splitSectionAt = (si, pi, what = '구역 나눔') => {
    const sec = doc.sections[si];
    if (!sec || !sec.bodyParas[pi] || pi < 1) throw fail('PAGE_LAYOUT', `${what} 위치가 본문 문단 범위 밖입니다: s${si}/p${pi}(${sec ? `이 구역은 p1~p${sec.bodyParas.length - 1} 앞에서 나눌 수 있습니다` : sectionSpan(doc)}).`);
    if (sec.bodyParas.some(p => p.members?.length > 1)) throw fail('PAGE_LAYOUT', `${what}: 문단 나눔 변경을 먼저 정리하세요(s${si} ${sec.bodyParas.find(p => p.members?.length > 1).ref}).`);
    const props = elements(sec.xml, 'hp:secPr');
    if (props.length !== 1) throw fail('PAGE_LAYOUT', `${what}: 구역 나눔 정의를 먼저 정리하세요.`);
    const open = sec.xml.slice(0, sec.xml.indexOf('>', sec.xml.indexOf('<hs:sec')) + 1), tail = '</hs:sec>', cut = sec.bodyParas[pi].start;
    const left = new Section(sec.xml.slice(0, cut) + tail, si), right = new Section(open + sec.xml.slice(cut), si + 1);
    firstRunInsert(right, props[0].xml + '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>');
    doc.sections.splice(si, 1, left, right); rebuild(doc);
    move((s, i) => s > si ? [s + 1, i] : s === si && i >= pi ? [s + 1, i - pi] : [s, i]);
  };
  // [hwpx-cowork] 2026-12-09 skeleton·insert_document 의 new_section·page_break_before — 서식의 첫 내용(표지·로고·고정 표·제목)이 쪽 중간에서 시작해 밀리지 않게
  // (사용자 지시: 남은 의미 없는 글·공백 문단은 그대로 두되 그것 때문에 기관 서식의 첫 내용이 밀리면 안 된다 — 애매하면 쪽을 바꿔 시작).
  // new_section = 넣은 첫 문단부터 새 구역(새 쪽) + 용지·여백·쪽 번호 시작은 넣은 원본 첫 구역의 정의, 머리말·꼬리말·바탕쪽·쪽 번호는 예시(partsFrom) 첫 구역에서.
  // 빈 새 문서의 빈 첫 문단 자리에 채웠으면(merged) 나누지 않고 그 구역에 입힌다. page_break_before = 같은 구역 안에서 넣은 첫 문단 앞 쪽 나눔
  // page_setup = 나누지 않고 넣은 곳의 구역에 같은 쪽 설정을 입힌다(쓴 문서를 그 서식으로 바꿀 때 — 따로 낸 paper·section 제안은 같은 요청의 문단 수 변경과 STALE 이 된다)
  // [hwpx-cowork] 2026-12-19 L1 — 여섯째 인자 parts = { src(예시 전체 또는 그것을 주는 함수), si, pi }: 쪽 설정 부호를 세울 예시 자리(범위·구역 시작).
  // 예전 partsFrom(예시 한 구역 — 그 구역 전체의 머리말·꼬리말을 모았다)을 바꿨다
  // [hwpx-cowork] 2026-12-19 L1 — 뼈대의 예시 자리: 서버가 실어 주는 op.source_from(묶음 manifest skeletons[].from — 아직 싣지 않음)이 있으면 그 자리, 없으면 예시 첫 문단(s0/p0).
  // 예전에는 예시 첫 구역 전체의 머리말·꼬리말을 모았다
  const skeletonAt = (op) => { const m = /^s(\d+)\/p(\d+)$/.exec(String(op.source_from || '')); return m ? { si: Number(m[1]), pi: Number(m[2]) } : { si: 0, pi: 0 }; };
  const protectedRows = (ti) => { const set = new Set(); for (const b of blocks) if (!b.gone && b.si === ti) for (let i = b.first; i <= b.last; i++) set.add(i); return set; };
  const startPart = (op, si, first, merged, setupFrom, parts) => {
    const out = {};
    // [hwpx-cowork] 2026-12-14 맨 앞 빈 문단이 작업 기록 메모 자리(memoLine — 빈 문서 맨 앞에서 시작한 요청, 줄 간격 0% 메모 문단이 될 곳: server/service.js)이고
    // 그 바로 뒤에 넣었으면 채운 것(merged)처럼 나누지 않고 그 구역에 입힌다. 메모 자리라 채우지 않는데(fillFirst 끔) 그 뒤에서 구역을 나누면 메모 문단만 든
    // 빈 첫 쪽이 생겼다(12-14 운영 실험 — 쓰기 다섯 번 모두 첫 dry_run 이 5쪽·구역 [1,4], AI 가 피하려다 STALE). 쪽 나눔도 같은 까닭으로 넣지 않는다.
    // 쓴 문서의 빈 첫 줄(메모 자리 아님)은 예전대로 나눈다 — 그 줄 때문에 서식의 첫 내용이 밀리지 않게(12-09 사용자 지시)
    // [hwpx-cowork] 2026-12-18 넣은 첫 문단 앞의 구역 0 문단이 모두 빈 문단(메모만 든 것 포함)이면 — 메모 전용 문단이 따로 끼워져(server/service.js _emptyDocMemo)
    // 넣기가 s0/p1 뒤로 밀린 꼴도 같은 메모 자리다. 예전에는 first === 1 만 보아 그 꼴에서 구역을 나눠 메모·빈 문단만 든 빈 첫 쪽이 생겼다(샘플 30개 평가 7건)
    const blankBefore = memoLine && !merged && si === 0 && first >= 1 && Array.from({ length: first }, (_, i) => i).every(i => blankFirstParagraph(doc, { memos: true, at: i }));
    if (blankBefore) { merged = true; out.after_blank_first = true; }
    // 머리말·꼬리말·쪽 번호·감추기 부호를 둘 문단 — 메모 자리 뒤면 넣은 첫 문단(예시의 그 문단과 같은 자리 — 메모 자리를 채운 길과 같은 짜임), 아니면 구역 첫 문단
    const head = blankBefore ? first : 0;
    // [hwpx-cowork] 2026-12-21 page_break_before 세 값 — true = 첫 문단 새 쪽, false = 첫 문단의 쪽 나눔을 끈다(원본에 있어도), 안 줌 = 원본(뼈대는 서버 판정 lead_break).
    // new_section 은 늘 새 쪽이라 false 와 함께면 new_section 을 따르고 알린다
    if (op.page_break_before === false) {
      if (op.new_section) out.page_break_note = 'page_break_before:false 는 new_section(늘 새 쪽에서 시작)과 함께 줄 수 없어 new_section 을 따랐다';
      else if (clearParagraphPageBreak(doc.sections[si], first)) { rebuild(doc); out.page_break_cleared = true; }
    }
    if (!op.new_section && !op.page_setup) {
      if (op.page_break_before && !merged) { setParagraphPageBreak(doc.sections[si], first); rebuild(doc); out.page_break_before = true; }
      return out;
    }
    let target = si;
    let rangeHead = first;   // [hwpx-cowork] 2026-12-19 대상 구역에서 넣은 범위 첫 문단의 자리(구역을 나누면 0)
    if (op.page_break_before && !op.new_section && !merged) { setParagraphPageBreak(doc.sections[si], first); rebuild(doc); out.page_break_before = true; }
    if (op.new_section && !merged) {
      splitSectionAt(si, first, '새 구역(new_section)'); target = si + 1; rangeHead = 0;
      // 넣은 덩어리가 새 구역을 열었다 — 같은 요청의 다음 넣기(같은 after)는 앞 구역 끝이 아니라 이 덩어리 꼬리 뒤(새 구역)에 놓인다(server/service.js _insertAfterRef)
      for (const b of blocks) if (b.op === op && !b.gone) b.newSection = true;
    }
    const sec = doc.sections[target];
    out.section = target; if (op.page_setup && !op.new_section) out.page_setup = true;
    markFit(target, op.owner || op, op.fit === false, blocks.filter((b) => b.op === op && !b.gone));   // [hwpx-cowork] 2026-12-21 그 op 가 넣은 덩어리는 맞추지 않는다(markFit own)
    const fromPr = elements(setupFrom?.sections?.[0]?.xml || '', 'hp:secPr')[0];
    if (fromPr) { copyPaper(sec, fromPr); out.paper = true; }   // [hwpx-cowork] 2026-12-19 L1 — page_default 와 함께 쓰게 밖으로(copyPaper)
    if (parts) {
      try {
        // [hwpx-cowork] 2026-12-19 L1 — 범위(구역) 시작에 유효한 쪽 설정 부호만 세운다(setPageCodes — 위 주석). 예전: 예시 구역 전체의 머리말·꼬리말을 head 하나에
        // 모으고(01 머리말 둘·17 동의서 꼬리말이 신청서 첫 쪽에·18 머리말 27개), 감추기는 첫 하나만(19 표지 쪽 번호 감추기 빠짐), 쪽 번호는 구역 안 첫 것을 끌어왔다(20 p37 쪽 번호가 1쪽부터).
        // 쪽 번호 자리 규칙은 그대로: 새로 더하는 쪽 번호는 pageNumInsert(표만 든 첫 문단이면 첫 칸 — 12-12 한/글 실측), 같은 꼴이 앞에서 이어지면 더하지 않는다(12-12)
        const src = typeof parts.src === 'function' ? parts.src() : parts.src;
        const at = { src, si: parts.si || 0, pi: parts.pi || 0 };
        const from = src.sections[at.si];
        if (!from) throw fail('NO_SECTION', `예시 구역이 없습니다: ${at.si}(예시 문서의 구역은 0~${src.sections.length - 1})`);
        const set = formattingTransaction(doc, () => {
          const labels = setPageCodes(doc, target, head, rangeHead, at, protectedRows(target), out);
          sectionPartsFrom(doc, doc.sections[target], src, from);
          return labels;
        }, { assets: true });
        if (set.length) out.page_codes_set = set;
        // [hwpx-cowork] 2026-12-13 → 2026-12-19 감추기 부호(그 쪽만 — 잇지 않는다)는 범위 넣기가 제자리로 옮긴다(snippet keepPageParts). 원본 구역 첫 문단(p0)에서 시작한
        // 넣기인데 그 자리에 감추기가 하나도 없으면(XML 원문 길에서 빠졌거나 범위 없이 통째로 넣어 구역 첫 문단의 부호가 걷힌 것) p0 의 감추기를 하나로 합쳐 넣는다
        // (자리는 쪽 번호와 같은 규칙 pageNumInsert). 뼈대는 codes 로 복원한다(종전 그대로)
        if (op.op === 'insert_document' && at.pi === 0 && from.bodyParas?.[0]) {
          const hides = elements(from.xml.slice(from.bodyParas[0].start, from.bodyParas[0].end), 'hp:pageHiding');
          const t0 = doc.sections[target].bodyParas[rangeHead];
          if (hides.length && t0 && !/<hp:pageHiding\b/.test(doc.sections[target].xml.slice(t0.start, t0.end))) { pageNumInsert(doc.sections[target], `<hp:ctrl>${hides.length > 1 ? mergedHiding(hides) : hides[0].xml}</hp:ctrl>`, rangeHead); out.page_hiding = true; }
        }
        out.page_parts = true;
      } catch (e) { out.page_parts_note = `머리말·꼬리말·바탕쪽·쪽 번호는 옮기지 못했습니다(${e.message}) — {op:'section', section:${target}, page_parts_from:{…}} 로 따로`; }
    }
    rebuild(doc);
    return out;
  };
  // [hwpx-cowork] 2026-12-10 section {setup_from:{attachment_id, resource?, section}} — 예시 구역 하나의 쪽 설정(용지·여백·쪽 번호 시작) + 머리말·꼬리말·바탕쪽·쪽 번호를
  // 한 번에(뼈대 page_setup 과 같은 길 — startPart). 같은 op 의 page_start·starts_on·hide_first_* 는 그 뒤에 입힌다
  const sectionSetupFrom = (op) => {
    if (!agencySkill) throw fail('PAGE_LAYOUT', '기관 서식 기능이 꺼져 있습니다.');
    const ref = op.setup_from, src = sourceOf(ref.attachment_id, ref), from = src.sections[ref.section];
    if (!from) throw fail('NO_SECTION', `예시 구역이 없습니다: ${ref.section}(예시 문서의 구역은 0~${src.sections.length - 1})`);
    const one = Object.create(src, { sections: { value: [from] } });
    const out = startPart({ page_setup: true, fit: op.fit, owner: op }, op.section, 0, false, one, { src, si: ref.section, pi: 0 });   // [hwpx-cowork] 2026-12-19 그 구역 시작에 유효한 쪽 설정 부호
    notes.set(op, `구역 ${op.section + 1} 쪽 설정을 예시 구역 ${ref.section + 1} 에서(용지·여백·쪽 번호 시작${out.page_parts ? ' · 머리말·꼬리말·바탕쪽·쪽 번호' : ''})${out.page_parts_note ? ` — ${out.page_parts_note}` : ''}`);
    return out;
  };
  const codeIdents = new Map();
  for (const op of ops) if (op.op === 'code' && op.code) { try { codeIdents.set(op, codeIdentity(doc, op.code)); } catch (e) { throw withWhere(e, layoutOpWhere(op)); } }
  for (const op of ops) {
  try {   // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 op·자리에서 멈췄는지 글 앞에(layoutOpWhere). 안쪽은 들여쓰기를 그대로 둔다
    if (op.op === 'code') {
      const r = applyCodeOp(doc, op, { mapRef: curRef, ident: codeIdents.get(op) || null });
      notes.set(op, r.label);
      continue;
    }
    // [hwpx-cowork] 2026-12-19 L1 영역 표지의 쪽 설정 기본(server/mcp2/ops.js prepareOps 가 빈 문서의 첫 내용 op 앞에 낸다 — AI 에게 보이는 op 가 아니다):
    // 문서 틀 영역 op.region 의 예시 시작(op.from)에 유효한 쪽 설정 — 그 구역의 용지·여백·쪽 번호 시작·바탕쪽·첫 쪽 감추기 값, 머리말·꼬리말·쪽 번호 위치(더하기만 — setPageCodes additive)를
    // 첫 구역의 첫 문단에 세운다. 반영할 때 문서가 이미 비어 있지 않으면(다른 제안이 먼저 반영됨) 아무것도 하지 않는다
    if (op.op === 'page_default') {
      const empty = doc.sections.length === 1 && doc.sections[0].bodyParas.every((_, i) => blankFirstParagraph(doc, { memos: true, at: i }));
      if (!empty) { notes.set(op, `영역 ${op.region ?? ''} 시작의 쪽 설정은 세우지 않았다 — 문서에 이미 내용이 있다`); continue; }
      const src = sourceOf(op.attachment_id, { resource: op.resource || 'agency/example.hwpx' });
      const m = /^s(\d+)\/p(\d+)$/.exec(String(op.from || ''));
      const at = { src, si: m ? Number(m[1]) : 0, pi: m ? Number(m[2]) : 0 };
      const from = src.sections[at.si];
      if (!from) throw fail('NO_SECTION', `예시 구역이 없습니다: ${at.si}(예시 문서의 구역은 0~${src.sections.length - 1})`);
      markFit(0, op, op.fit === false);
      const fromPr = elements(from.xml, 'hp:secPr')[0];
      if (fromPr) copyPaper(doc.sections[0], fromPr);
      const set = formattingTransaction(doc, () => { sectionPartsFrom(doc, doc.sections[0], src, from); return setPageCodes(doc, 0, 0, 0, at, new Set(), {}, { additive: true }); }, { assets: true });
      rebuild(doc);
      notes.set(op, `영역 ${op.region ?? ''} 시작(예시 ${op.from})의 쪽 설정을 세움: 용지·여백${set.length ? ` · ${set.join(' · ')}` : ''}(빈 문서의 첫 내용이 그 영역 — 세우지 않으려면 그 op 의 region 표지를 빼거나 region.page_setup:false)`);
      continue;
    }
    if (op.op === 'insert_coded') {
      const [si, pi] = insertAt(op, '문단을 넣을');
      const count = insertCodedParagraphs(doc, si, pi, op.paragraphs);
      move((s, i) => (s === si && i > pi ? [s, i + count] : [s, i]));
      placed(op, si, pi + 1, pi + count);
      continue;
    }
    // [hwpx-cowork] 스타일 들여오기·정의(2026-11-18): 머리(header.xml)에 정의만 더한다 — 본문·주소는 그대로
    if (op.op === 'styles') {
      if (op.none) { notes.set(op, ''); continue; }   // [hwpx-cowork] 2026-12-23 할 것이 없어진 op 의 빈자리(대상 문단이 지워짐 등 — remapLayoutOps·server/style-follow.js)
      if (!op.import && !op.define?.length && !op.update?.length) throw fail('PAGE_LAYOUT', "styles 는 import:'standard', define 또는 update가 필요합니다.");
      const importBinaries = !!(agencySkill && op.import && typeof op.import === 'object');
      const labels = formattingTransaction(doc, () => {
        const result = [];
        if (op.import === 'standard') {
          const before = styleDefinitions(doc).length;
          importStandardStyles(doc);
          const added = styleDefinitions(doc).length - before;
          result.push(`표준서식 스타일 들여오기 ${added}개${added ? '' : '(이미 모두 있음)'}`);
        } else if (op.import && typeof op.import === 'object') {
          // [hwpx-cowork] 2026-12-03 기관 서식 skill: 첨부 HWPX·skill 묶음 안 HWPX(예시 사본 — 역할 스타일을 정의해 둔 것)에서 문서에 없는 이름만
          const before = styleDefinitions(doc).length;
          // [hwpx-cowork] 2026-12-04 기관 서식 묶음의 HWPX(서버가 manifest 의 역할 스타일 이름을 source.agencyRoleStyles 로 준다)면 역할 스타일만 — 예시 템플릿의 다른 스타일('&표주석' 등)은 들이지 않는다
          const source = sourceOf(op.import.attachment_id, op.import);
          // [hwpx-cowork] 2026-12-09 only = 들일 이름(skill 묶음이면 역할 스타일 안에서), replace = 원본 값이 이긴다 — 문서의 같은 이름은 「이름_이전」으로 이름만 바꿔 남기고
          // 원본을 그 이름으로 들인다(engine/formatting.js copyStyleDefinitions rename — 사용자 지시: 기존 스타일은 지우지 않는다). 주지 않으면 skill 묶음 = 원본이 이김,
          // 일반 첨부(한/글 기본 스타일까지 모두 든 HWPX·HWP) = 문서 것 그대로. 문서에 다른 기관 서식이 지정돼 있을 때의 기본(문서 것 그대로)은 서버가 제안을 저장할 때 op 에 적는다
          const roles = source.agencyRoleStyles ? new Set(source.agencyRoleStyles) : null;
          const asked = Array.isArray(op.import.only) && op.import.only.length ? op.import.only.map(String) : null;
          const only = asked ? asked.filter((n) => !roles || roles.has(n)) : roles;
          const missing = asked ? asked.filter((n) => (roles ? !roles.has(n) : !styleDefinitions(source).some((s) => s.name === n))) : [];
          const wins = op.import.replace ?? !!roles;
          const r = copyStyleDefinitionsFromSync(doc, source, { only, rename: wins, importBinaries });
          const added = r.added.length;
          // [hwpx-cowork] 2026-12-04 같은 이름이 이미 있으면 무엇이 다른지·어떻게 바꾸는지까지 알린다(종전 '0개(이미 모두 있음)'만으로는 추측해 정의한 값이 그대로 남았다 — round5 문체부)
          const list = (xs) => xs.slice(0, 6).map((x) => `「${x.name}」(${x.diff.slice(0, 3).join('·')})`).join(' ') + (xs.length > 6 ? ` 외 ${xs.length - 6}개` : '');
          let line = `스타일 들여오기 ${added}개`;
          if (r.renamed?.length) {
            const moved = r.renamed.slice(0, 6).map((x) => `「${x.name}」→「${x.as}」(${x.diff.slice(0, 2).join('·')})`).join(' ') + (r.renamed.length > 6 ? ` 외 ${r.renamed.length - 6}개` : '');
            const users = r.renamed.reduce((n, x) => n + x.paragraphs, 0);
            line += ` · 같은 이름 ${r.renamed.length}개는 원본 값으로 새로 들이고 문서의 것은 이름을 바꿔 남겼습니다: ${moved}`;
            if (users) line += ` — 옛 스타일을 쓰던 문단 ${users}곳은 모양 그대로(「…${'_이전'}」), 새 서식으로 바꿀 문단은 format 의 style 로 준다`;
          }
          if (r.replaced?.length) line += ` · 같은 이름 ${r.replaced.length}개를 원본 값으로 바꿈 ${list(r.replaced)} — 그 스타일 모양 그대로인 문단 ${r.replaced.reduce((n, x) => n + x.paragraphs, 0)}곳도`;
          const first = (r.kept || []).filter((x) => x.first); const keptRest = (r.kept || []).filter((x) => !x.first);
          if (keptRest.length) line += ` · 이미 있는 같은 이름 ${keptRest.length}개는 이 문서 값 그대로 두었습니다 — 원본과 다름(이 문서→원본): ${list(keptRest)}. 원본 값으로 들이려면 같은 import 에 replace:true(문서 것은 「이름_이전」으로 남는다)`;
          if (first.length) line += ` · 문서의 첫 스타일 ${list(first)} 은 기본 스타일 자리라 이 문서 값 그대로 두었습니다`;
          if (missing.length) line += ` · 원본에 없는${roles ? ' 역할' : ''} 스타일: ${missing.slice(0, 6).map((n) => `「${n}」`).join(' ')}`;
          if (!added && !r.renamed?.length && !r.replaced?.length && !r.kept?.length) line += '(이미 모두 있음 — 값도 원본과 같음)';
          result.push(line);
        }
        // [hwpx-cowork] 2026-12-10 define 의 from(예시 문단으로 짓기 — engine/agency/style-define-from.js)
        const fromDefs = (op.define || []).filter((d) => d.from);
        if (fromDefs.length) result.push(defineStylesFrom(doc, fromDefs, { sourceOf, importBinaries }));
        for (const [definitions, update] of [[(op.define || []).filter((d) => !d.from), false], [op.update || [], true]]) {
          const names = [];
          for (const d of definitions) {
            const clean = v => Object.fromEntries(Object.entries(v || {}).filter(([, value]) => value != null));
            const char = clean(d.char); const paragraph = clean(d.paragraph);
            const format = { ...(Object.keys(char).length ? { char } : {}), ...(Object.keys(paragraph).length ? { paragraph } : {}) };
            let edit;
            try { edit = defineStyle(doc, { name: d.name, baseStyle: d.base, type: d.type || 'PARA', format, applyToBase: d.applyToBase, update, keep: keepDirect?.refs }); if (keepDirect && edit.kept) keepDirect.kept += edit.kept; }   // [hwpx-cowork] 2026-12-22 직접 정한 값 두기
            catch (e) { throw withWhere(e, `${update ? 'update' : 'define'}[${(update ? op.update : op.define).indexOf(d)}] ${quote(d.name)}`); }   // [hwpx-cowork] 2026-12-11 오류 자리
            names.push(`「${edit.name}」${edit.total == null ? '' : ` 사용 문단 ${edit.total}곳`}`);
          }
          if (names.length) result.push(`스타일 ${update ? '수정' : '정의'} ${names.join('·')}`);
        }
        return result.join(' · ');
      }, { assets: !onlyStyles && importBinaries });
      notes.set(op, labels);
      continue;
    }
    // [hwpx-cowork] 여러 문단 서식(2026-11-18): 대상을 문단 주소로 풀어 한 번에(engine/formatting.js formatParagraphs). style 은 이름 — 앞 op 가 들여온 것도 된다
    if (op.op === 'restyle') {
      const refs = restyleRefs(doc, op.at);
      if (!refs.length) throw fail('NO_PARAGRAPH', '서식을 줄 문단이 없습니다.');
      let styleId;
      if (op.style != null) {
        const list = formattingCatalog(doc).styles; const hit = list.find((x) => x.name === op.style && x.type !== 'CHAR') || list.find((x) => x.name === op.style);
        if (!hit) throw fail('NO_STYLE', `스타일 「${op.style}」 이 문서에 없습니다(있는 스타일: ${list.filter((x) => x.type !== 'CHAR').slice(0, 30).map((x) => x.name).join(' · ')}) — 표준서식 스타일은 같은 호출에 {op:'styles', import:'standard'} 를 함께 내면 쓸 수 있습니다.`);
        styleId = hit.id;
      }
      // [hwpx-cowork] 2026-12-10 쪽 맞추기 조이기(tighten — v3 op tighten 의 안쪽 꼴): 문단마다 기준에서 줄 간격·장평·자간을 허용 범위 안으로(engine/formatting.js tightenParagraphs)
      if (op.tighten) {
        const out = tightenParagraphs(doc, tightenRefs(doc, op.at), { line: op.tighten.line ?? null, lineDown: op.tighten.lineDown ?? null, condense: op.tighten.condense ?? null });
        notes.set(op, { ...out, tighten: op.tighten });
        continue;
      }
      const clean = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)) : {});
      const char = clean(op.char); const paragraph = clean(op.paragraph);
      // [hwpx-cowork] 2026-12-23 제안한 뒤 직접 정한 값이 있는 문단(keepDirect — server/style-follow.js): 글자·문단 값은 그 문단 스타일의 값 그대로인 속성만, 스타일을 갈아 끼우는 것은 그 문단을 뺀다
      const input = { ...(styleId != null ? { styleId } : {}), ...(Object.keys(char).length ? { char } : {}), ...(Object.keys(paragraph).length ? { paragraph } : {}) };
      const marked = keepDirect && op.at.some((a) => a?.style) ? [...new Set(refs)].filter((r) => keepDirect.byStyle?.has(r)) : []; const free = marked.length ? refs.filter((r) => !keepDirect.byStyle.has(r)) : refs;
      const out = free.length ? formatParagraphs(doc, free, input, null, { keepLook: !!op.keepLook }) : { changed: 0, total: 0 };
      if (marked.length && styleId != null) keepDirect.kept += marked.length;
      else if (marked.length) {
        const groups = new Map(); for (const r of marked) { const { sec, p } = doc.resolve(r); const id = attr(sec.xml, sec.tokens[p.openTok], 'styleIDRef') ?? '0'; if (!groups.has(id)) groups.set(id, []); groups.get(id).push(r); }
        for (const [id, list] of groups) { const st = styleDefinitions(doc).find((s) => s.id === id); const r = formatParagraphs(doc, list, input, null, { keep: new Map(list.map((x) => [x, keepDirect.byStyle.get(x)])), baseCharPrId: st?.charPrId ?? '0', baseParaPrId: st?.paraPrId ?? '0' }); out.changed += r.changed; out.total += r.total; keepDirect.kept += r.kept || 0; }
      }
      notes.set(op, { ...out, style: op.style ?? null, char: Object.keys(char).length > 0, paragraph: Object.keys(paragraph).length > 0 });
      continue;
    }
    // [hwpx-cowork] 그림 캡션 자리(2026-11-27 §25 — engine/doc.js setFigureCaption): 그 그림 XML 만 고친다(문단·주소 그대로). 2026-11-28 캡션 넣기(caption — §26)도
    if (op.op === 'figure_edit') {
      const r = doc.setFigureCaption(op.figure, { side: op.caption_position ?? null, align: op.caption_align ?? null, widthMm: op.caption_width_mm ?? null, caption: op.caption ?? null, numbering: op.numbering ?? null });   // [hwpx-cowork] 2026-12-21 번호 종류
      notes.set(op, `${r.labels.join(' · ')}(${op.figure})`);
      continue;
    }
    if (op.op === 'objects_to_body') {
      // 개체 → 본문(engine/flow.js): 문단을 넣고 지우고 구역을 합친다 — 그 옮김표를 지금까지의 옮김표에 잇는다
      const out = objectsToBody(doc, { refs: structureRefs(doc, op.at), joinPages: op.join_pages, keepPageNumbers: op.keep_page_numbers, drop: op.drop, headerRows: op.header_rows,
        wrap: op.wrap, margins: op.margins ?? 'auto', mergeSections: op.merge_sections, removeRest: op.remove_rest, background: op.background, author });
      rebuild(doc);
      const moved = new Map(out.mapping.map(m => [m.old.join('/'), m.to]));
      for (const m of mapping) if (m.to) m.to = moved.get(m.to.join('/')) ?? null;
      moveMarks((s, i) => moved.get(`${s}/${i}`) ?? null);
      for (const b of blocks) { const a = moved.get(`${b.si}/${b.first}`), z = moved.get(`${b.si}/${b.last}`); if (!a || !z || a[0] !== z[0]) b.gone = true; else { b.si = a[0]; b.first = a[1]; b.last = z[1]; } }
      translate = false;
      reports.set(op, out.report);
      continue;
    }
    if (op.op === 'insert_document') {
      // [hwpx-cowork] 문서 끼워 넣기(MCP v3 실험 — 2026-11-20 §21): 첨부 HWPX 의 본문 문단을 after 뒤에(engine/doc.js insertDocumentAfter) — 뒤 문단 주소는 넣은 수만큼 민다
      const [si, pi] = insertAt(op, '끼워 넣을');
      // [hwpx-cowork] 2026-12-03 기관 서식 skill: resource(.skill 묶음 안 HWPX)·from~to(그 원본의 본문 문단 범위만 — 그림·표 그대로, 안 쓰는 그림 파일은 거둠)
      // 범위(from~to)는 원본을 읽기만 하는 사본으로, 범위 없이 통째면 넣기가 원본을 고치므로(변경 수락·메모 지움) 따로 읽은 것으로
      // [hwpx-cowork] 2026-12-13 xml = 원본 문단 XML 원문(AI 가 고친 것 — engine/agency/xml-insert.js): 원본의 한 문단 자리(from, 없으면 첫 내용 문단)를 그 XML 로 바꾼 조각을 넣는다.
      // 번호(스타일·모양·테두리·그림)는 원본 머리의 것이라 조각 → 넣기 길이 그대로 옮긴다
      const xmlMode = op.xml != null;
      if (xmlMode && (op.fill?.length || op.to)) throw fail('PAGE_LAYOUT', 'xml 은 fill·to 와 함께 쓰지 않습니다 — XML 안의 글을 직접 고쳐 내거나, from·to 범위 + fill 로 냅니다');
      // 조각을 뜰 자리: from 의 구역에서 첫 문단(구역 정의 문단)이 아닌 문단 하나 — 구역 정의 걷기(detachSectionSetup)가 받은 XML 전체에 걸리지 않게
      // (첫 문단 자리로 뜨면 XML 안 뒤 문단의 쪽 번호 부호까지 걷혔다 — 되살리기 시험). op.from 은 쪽 설정·감추기 부호를 옮길 원본 구역을 정하는 데만 쓴다
      let xmlFrom = null;
      if (xmlMode) {
        const k = Number(/^s(\d+)\//.exec(String(op.from || 's0/p0'))?.[1] ?? 0);
        const srcSec = sourceOf(op.attachment_id, op).sections[k];
        if (!srcSec) throw fail('PAGE_LAYOUT', `xml 의 from ${op.from} 구역이 원본에 없습니다(원본 구역 s0~s${sourceOf(op.attachment_id, op).sections.length - 1})`);
        xmlFrom = `s${k}/p${srcSec.bodyParas.length > 1 ? 1 : 0}`;
      }
      const range = xmlMode ? xmlFrom : (op.from || op.to);
      // [hwpx-cowork] 2026-12-11 fill 의 op 항목(edit 의 op 와 같은 JSON — 원본 주소)은 원본 사본에 먼저 반영하고(공유 원본 sourceOf 는 사본을 떠서), 범위는 op 뒤의 범위로
      const fillStage = fillOpStage(range ? sourceOf(op.attachment_id, op) : documentOf(op.attachment_id, op), op, { copy: !!range, fillOps, range });
      const input = fillStage.doc;
      const template = !xmlMode && agencySkill && (op.resource || range) ? { fill: op.fill, slots: input.agencySlots } : null;
      const checkedXml = xmlMode ? checkInsertXml(input, op.xml) : null;
      // [hwpx-cowork] 2026-12-10 여러 구역에 걸친 범위(from·to 가 다른 구역)는 구역마다 잘라 차례로 잇는다(§39.1 — 예전에는 거절). 구역 경계(쪽 설정)는 옮기지 않는다(영수증 sections)
      const segments = xmlMode ? [{ from: xmlFrom, to: xmlFrom, xml: checkedXml.xml }] : range ? rangeSegments(input, fillStage.from || op.from || op.to, fillStage.to || op.to || op.from) : [null];
      const fillNotes = [], memoList = [];
      const emptiedAll = { left: [], removed: 0, unknown: false };   // [hwpx-cowork] 2026-12-19 L10 W5 — 조각마다의 emptied 를 넣은 문서 주소로 모은다
      let at = pi, total = 0, out = null, first = null, source0 = null, unnumbered = 0;
      // [hwpx-cowork] 2026-12-10 여러 조각이면 fill 항목은 찾은 조각에서만 쓴다 — 조각마다 못 찾은 항목을 빼고 다시 해 보고, 어느 조각에서도 못 찾은 항목만 오류.
      // 못 채운 자리(unfilled_slots) = 조각들의 못 채운 자리를 모두 모은 것에서 어느 조각에서든 채운 이름을 뺀 것(검토 2026-12-10)
      const many = segments.length > 1, used = new Set(), missed = new Map(), missAll = [], closedAll = [];
      const withFill = (run) => {
        let list = [...(op.fill || [])];
        for (;;) {
          try { const r = run(list); for (const x of list) used.add(x); return r; } catch (e) {
            const bad = many && e?.code === 'FILL_NOT_FOUND' && e.fillItem ? list.find((x) => x === e.fillItem || (x.find === e.fillItem.find && x.with === e.fillItem.with && (x.at ?? null) === (e.fillItem.at ?? null))) : null;
            if (!bad) throw e;
            if (!missed.has(bad)) missed.set(bad, e);
            list = list.filter((x) => x !== bad);
          }
        }
      };
      for (const [k, seg] of segments.entries()) {
        // [hwpx-cowork] 2026-12-03 fill: 넣기 전에 사본 안 글을 바꾼다(제목 상자 칸 글 등 — 넣은 대기 제안 안 주소는 아직 문서에 없으므로 넣을 때 바꾼다)
        // [hwpx-cowork] 2026-12-03 묶음의 등록 자리와 원본 범위만 대상으로 삼고 일반 첨부의 중괄호 글은 그대로 둔다.
        // [hwpx-cowork] 2026-12-11 같은 글 여러 곳 알림(fill_notes)은 성공한 시도의 것만 — 줄인 목록의 차례는 op.fill 의 차례로(noteIn)
        let notes = [];
        const noteIn = (list) => (n) => n.replace(/^fill\[([\d·]+)\]/u, (m, ks) => `fill[${ks.split('·').map((k) => op.fill.indexOf(list[Number(k)])).join('·')}]`);
        // [hwpx-cowork] 2026-12-19 L1 keepPageParts — 범위가 구역 첫 문단에서 시작해도 그 문단(표 칸 안 포함)의 머리말·꼬리말·쪽 번호·감추기·새 번호는 제자리로(범위 안의 부호)
        const snippet = seg ? withFill((list) => { notes = []; const r = extractSnippet(input, { from: seg.from, to: seg.to, ...(seg.xml ? { paragraphXml: seg.xml } : {}), template: template && { ...template, fill: list, notes }, keepPageParts: true }); notes = notes.map(noteIn(list)); return r; }) : null;
        // [hwpx-cowork] 2026-12-21 E-perf C6 — 조각 컨테이너는 ZIP 을 풀지 않고(snippet.container() = containerFromBytesSync(snippet.bytes) 와 같은 컨테이너)
        const source = snippet ? new doc.constructor(snippet.container ? snippet.container() : containerFromBytesSync(snippet.bytes)) : input;
        let miss = snippet?.report.unfilled_slots ?? [];
        if (snippet?.report.fields_closed) closedAll.push(...snippet.report.fields_closed);   // [hwpx-cowork] 2026-12-21 Q1 범위 끝에서 닫은 누름틀(영수증 fields_closed)
        // [hwpx-cowork] 2026-12-11 범위 없는 skill 예시(resource 만) — 못 찾은 항목은 clearSlotMarks 가 던지므로 지나면 모두 쓴 것(예전에는 used 가 비어 lost 길이 TypeError)
        if (!snippet && template) { miss = clearSlotMarks(source, op.fill, { ...template, notes }); for (const x of op.fill || []) used.add(x); }
        else if (!template && op.fill?.length) withFill((list) => { notes = []; const r = list.length && applyFill(source, list, { notes }); notes = notes.map(noteIn(list)); return r; });
        fillNotes.push(...notes);
        // [hwpx-cowork] 2026-12-19 L10 W5 — fill 로 글이 모두 없어진 줄(뼈대의 emptied_lines·drop_emptied_lines 와 같은 규칙). 글 바꾸기 항목이 있는 예시 범위 조각만
        const emptied = snippet && seg && !seg.xml && (op.fill || []).some((f) => !isFillOp(f)) ? emptiedInSnippet(input, source, seg, op) : null;
        takeFillMemos(source, fillStage.memos, memoList);   // [hwpx-cowork] 2026-12-11 fill 이 단 메모 — 넣기가 원본 메모를 지우므로 표지로 옮겨 두었다가 넣은 뒤 다시 단다
        missAll.push(...miss);
        // [hwpx-cowork] 2026-12-03 빈 새 문서의 맨 앞(구역 0 첫 문단 — 글·개체 없음) 뒤에 예시 범위를 넣으면 그 빈 문단 자리에 채운다(구역 정의는 그 자리에 남김).
        // 운영 실험에서 경기도 보도자료 머리 표 위에 새 문서의 빈 첫 줄이 남아 원본(머리 표 = 첫 문단)과 달랐다. 범위 넣기(skill 예시 — from·to)만
        const front = k === 0 && si === 0 && pi === 0 && !stacks.has(op.after);
        if (front) collapseMemoFirst(doc);   // [hwpx-cowork] 2026-12-11 메모만 든 빈 첫 문단은 채우지 않고 접는다(fillFirst 와 관계없이 — 메모가 먼저 있으면 fillFirst 가 꺼진다)
        const blank = front && fillFirst && (op.from || op.to || xmlMode) && blankFirstParagraph(doc);
        // [hwpx-cowork] 2026-12-10 캡션 없는 배치용 표 → 번호 셈 없음(영수증 unnumbered_tables) — 기관 서식(skill 묶음·예시 범위) 넣기만. 일반 첨부는 원본 번호 셈 그대로(검토 2026-12-10)
        if (template) unnumbered += unnumberLayoutTables(source);
        const got = doc.insertDocumentAfter(si, at, source, { intoEmpty: !!blank, importBinaries: agencySkill, allowCharts: agencySkill, preserveSectionBody: agencySkill });
        rebuild(doc);
        if (k === 0) { out = { ...got, report: { ...got.report } }; first = got.merged ? at : at + 1; source0 = source; }
        else for (const [name, v] of Object.entries(got.report || {})) if (typeof v === 'number' && typeof out.report[name] === 'number') out.report[name] += v;
        if (emptied) {   // [hwpx-cowork] 2026-12-19 L10 W5 — 조각의 본문 1(구역 정의 문단 다음) = 넣은 첫 문단(빈 첫 문단에 채웠으면 그 문단)
          const base = got.merged ? at : at + 1;
          const dest = (ref) => { const m = /^s\d+\/p(\d+)(.*)$/.exec(ref); return m ? `s${si}/p${base + Number(m[1]) - 1}${m[2]}` : ref; };
          emptiedAll.left.push(...emptied.left.map(dest)); emptiedAll.removed += emptied.removed || 0; if (emptied.unknown) emptiedAll.unknown = true;
        }
        at += got.count; total += got.count;
      }
      out.count = total;
      const lost = (op.fill || []).filter((x) => !used.has(x));
      if (lost.length) {
        // [hwpx-cowork] 2026-12-11 오류 자리 — 조각마다 못 찾은 항목을 빼고 다시 하므로 안쪽 글의 fill[k] 는 줄어든 목록의 차례였다 → op.fill 의 원래 차례로, 못 찾은 항목 모두와 찾아본 조각
        const e = missed.get(lost[0]); const at = (x) => op.fill.indexOf(x);
        const inner = String(e?.message || '채울 글을 찾지 못했습니다').replace(/^fill\[\d+\]/, `fill[${at(lost[0])}]`);
        const items = lost.map((x) => `fill[${at(x)}] ${quote(x.find ?? x.at, 30)}`);
        throw fail(e?.code || 'FILL_NOT_FOUND', `${inner} — 여러 구역 범위의 어느 조각에서도 찾지 못했습니다(못 찾은 항목 ${someOf(items, 5)} · 찾아본 조각 ${segments.map((g) => `${g.from}~${g.to}`).join(' · ')})`);
      }
      const filledNames = new Set([...used].map((x) => (x.at == null && !isFillOp(x) ? agencySlotMarkerName(String(x.find).trim()) : null)).filter(Boolean));
      const unfilled = [...new Set(missAll.map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x)).filter((x) => !filledNames.has(typeof x === 'string' ? x : x?.name));
      const source = source0;
      move((s, i) => (s === si && i > pi ? [s, i + out.count] : [s, i]));
      placed(op, si, first, pi + out.count);
      // [hwpx-cowork] 2026-12-11 범위가 원본의 둘째 구역부터면 쪽 설정·머리말·꼬리말·바탕쪽·쪽 번호도 그 구역에서(30쪽 공고문 실험 r06 — 첨부 구역(s1)을
      // new_section 으로 넣었는데 원본 첫 구역의 여백·머리말이 입혀졌다). 범위 없이 통째로 넣으면 예전처럼 첫 구역
      const fromSec = range ? Number(/^s(\d+)\//.exec(String(range))?.[1]) : 0;
      const setupSec = range && fromSec > 0 && input.sections[fromSec] ? Object.create(input, { sections: { value: [input.sections[fromSec]] } }) : null;
      // [hwpx-cowork] 2026-12-19 L1 — 쪽 설정 부호를 세울 예시 자리 = 범위 첫 문단(fill 의 op 가 문단을 넣었으면 그 뒤 주소 — 조각을 뜬 자리와 같다, XML 원문 길은 op.from)
      const startRef = !range ? null : xmlMode ? String(op.from || 's0/p0') : String(fillStage.from || op.from || op.to);
      const startPi = Number(/\/p(\d+)$/.exec(startRef || '')?.[1] ?? 0);
      const part = op.new_section || op.page_setup || op.page_break_before != null
        ? startPart(op, si, first, !!out.merged, setupSec || source, op.new_section || op.page_setup ? { src: input, si: fromSec, pi: startPi } : null) : {};
      if (segments.length > 1) part.sections = segments.length;
      // [hwpx-cowork] 2026-12-19 L1 — 빈 문서에 처음 넣는 예시 범위가 예시 구역의 첫 문단이 아니고(첫 영역을 건너뛰었다) 이 넣기가 쪽 설정을 세우지 않으면(new_section·page_setup 없음)
      // 그 범위 시작에 유효한 머리말·꼬리말·쪽 번호 위치를 넣은 첫 문단에 기본으로 세운다(사용자 지시 12-19 — 어느 영역부터 써도 그 영역의 쪽 설정이 선다. 샘플 20: 첫 영역을 건너뛰어 머리말이 사라짐).
      // 아무것도 지우지 않고 문서에 이미 있는 칸(AI 의 page_number 등)은 그대로 둔다. 끄기 = page_setup:false. 용지·여백은 건드리지 않는다(paper op·new_section 의 몫)
      if (range && agencySkill && !notFirst && !op.new_section && !op.page_setup && op.page_setup !== false) {
        const blk = blocks.find((b) => b.op === op && !b.gone);
        const target = blk?.si ?? si; const at0 = blk?.first ?? first;
        const blankBefore = target === 0 && Array.from({ length: at0 }, (_, i) => i).every((i) => blankFirstParagraph(doc, { memos: true, at: i }));
        const outside = blankBefore && doc.sections.some((sec, k) => pageCodesIn(sec).some((c) => k !== target || c.paragraph < at0 || c.paragraph > (blk?.last ?? at0)));
        if (blankBefore && !outside && !(fromSec === 0 && startPi === 0)) {
          try {
            const set = formattingTransaction(doc, () => setPageCodes(doc, target, at0, at0, { src: input, si: fromSec, pi: startPi }, protectedRows(target), part, { additive: true }), { assets: true });
            if (set.length) { part.page_codes_default = set; rebuild(doc); }
          } catch (e) { part.page_parts_note = `그 자리의 머리말·꼬리말·쪽 번호를 세우지 못했습니다(${e.message})`; }
        }
      }
      // [hwpx-cowork] 2026-12-19 L1 — 범위 안의 쪽 번호 위치가 앞에서 이어지는 같은 꼴 쪽 번호와 겹치면(예: AI 의 page_number op 뒤에 같은 꼴 부호가 든 예시 범위) 하나만 남긴다.
      // 예시에서도 같은 꼴이 앞에서 이어지던 부호(예시 자체의 되풀이)는 그대로 둔다 — 예시 답변을 모두 내면 예시가 다시 지어진다. 같은 꼴이라 쪽 모양은 바뀌지 않는다(12-12 pageNumKey)
      if (range && agencySkill && segments.length === 1) {
        const blk = blocks.find((b) => b.op === op && !b.gone);
        const end = Number(/\/p(\d+)$/.exec(String(fillStage.to || op.to || startRef || ''))?.[1] ?? startPi);
        if (blk && !xmlMode) {
          const tsec = doc.sections[blk.si];
          // 빈 첫 문단에 채운 넣기(merged)는 그 문단에 있던 부호를 앞에 둔다 — 넣은 범위의 부호는 뒤쪽 theirs.length 개
          const theirs = pageCodesIn(input.sections[fromSec]).filter((c) => c.tag === 'hp:pageNum' && c.paragraph >= startPi && c.paragraph <= end);
          const mine = pageCodesIn(tsec).filter((c) => c.tag === 'hp:pageNum' && c.paragraph >= blk.first && c.paragraph <= blk.last).slice(-theirs.length || Infinity);
          if (theirs.length && mine.length === theirs.length) {
            const drop = mine.filter((c, k) => {
              const t = effectivePageCodes(doc, blk.si, c.paragraph, { strict: true }).get('hp:pageNum');
              const sb = effectivePageCodes(input, fromSec, theirs[k].paragraph, { strict: true }).get('hp:pageNum');
              return t && pageCodeKey(t) === pageCodeKey(c) && !(sb && pageCodeKey(sb) === pageCodeKey(theirs[k]));
            });
            if (drop.length) {
              const gone = new Set(drop.map((c) => c.anchor.innerStart));
              const edits = controlRemovalSpans(tsec, (a) => gone.has(a.innerStart)).map((sp) => ({ ...sp, insert: '' }));
              for (const p of new Set(drop.map((c) => c.owner))) codeEditHelpers.dropLineseg(p, edits);
              tsec.load(applyEdits(tsec.xml, edits)); rebuild(doc);
              part.page_number_dropped = drop.length;
            }
          }
        }
      }
      reports.set(op, { ...out.report, inserted: op.attachment_id, after: op.after, ...(out.merged ? { into_empty: true } : {}), ...(unfilled.length ? { unfilled_slots: unfilled } : {}), ...(unnumbered ? { unnumbered_tables: unnumbered } : {}), ...part,
        ...(closedAll.length ? { fields_closed: closedAll } : {}),   // [hwpx-cowork] 2026-12-21 Q1
        ...(emptiedAll.left.length ? { emptied_lines: emptiedAll.left, ...(op.drop_emptied_lines ? { drop_emptied: true } : {}) } : {}), ...(emptiedAll.removed ? { removed_lines: emptiedAll.removed } : {}), ...(emptiedAll.unknown ? { emptied_unknown: true } : {}),   // [hwpx-cowork] 2026-12-19 L10 W5
        ...fillStageReport(doc, fillStage, fillNotes, memoList, author) });
      continue;
    }
    if (op.op === 'skeleton') {
      // [hwpx-cowork] 2026-12-04 XML 뼈대(skill 묶음 agency/skeletons/*.hwpx — engine/agency/skeleton.js buildSkeleton): 사본에 fill(글 바꾸기 — 글자 모양 그대로)을
      // 한 뒤 after 뒤에 끼운다. 반복해 넣으면 안 되는 조판 부호는 뼈대를 만들 때 이미 뺐다. 빈 새 문서의 맨 앞이면 빈 첫 문단 자리에 채운다(insert_document 와 같은 규칙).
      // edits = 넣은 뼈대 안 표의 후속 고치기(table_edit 의 ops — 같은 호출에서 넣은 표는 아직 문서에 없어 따로 고칠 수 없다): table = 뼈대 안 표 열쇠('s0/p2#t0') 또는 표 차례(0부터)
      const [si, pi] = insertAt(op, '뼈대를 넣을');
      if (!/^agency\/skeletons\/skeleton-\d+\.hwpx$/.test(String(op.resource || ''))) throw fail('SKELETON', `뼈대 「${op.name}」 을 skill 묶음에서 찾지 못했습니다`);
      const source = documentOf(op.attachment_id, op);
      // [hwpx-cowork] 2026-12-04 대상은 첨부 뼈대 안에서 먼저 찾는다. 범위 밖 번호로 원래 문서의 다음 문단을 고칠 수 없다.
      // [hwpx-cowork] 2026-12-11 fill 의 op 항목은 뼈대 사본(documentOf — 이 op 만의 사본)에 글 바꾸기 앞에 반영(fillOpStage — 주소 = 뼈대 HWPX 의 주소)
      let fillStage = { count: 0, memos: new Set() };
      const fillNotes = [], memoList = [];
      // fill 이 단 메모는 op 바로 뒤에 표지로 옮긴다(넣기가 원본 메모를 지운다 — 메모 글 문단이 빠지며 미는 중첩 주소를 codes·edits 가 표지로 다시 찾기 전에)
      const prepared = prepareSkeleton(source, op, { notes: fillNotes, beforeFill: fillOpItems(op.fill).length ? () => { fillStage = fillOpStage(source, op, { fillOps, what: 'skeleton' }); takeFillMemos(source, fillStage.memos, memoList); } : null });
      // [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔 — 예시에서 같은 꼴이 쪽 중간에서도 시작하면(서버 판정 server/skeleton-lead.js → op.lead_break) 그 쪽 나눔은 예시 자리의 것이라
      // 빼고 넣는다(2차 작성 평가 18: 띠 19개가 모두 새 쪽). page_break_before:true 면 그대로(아래 startPart 가 다시 단다), false 면 늘 뺀다
      const leadBreak = op.page_break_before !== true && (op.page_break_before === false || op.lead_break?.drop) && dropSkeletonLeadBreak(source)
        ? (op.page_break_before === false ? { asked: true } : { starts: op.lead_break.starts, of: op.lead_break.of }) : null;
      const front = si === 0 && pi === 0 && !stacks.has(op.after);
      if (front) collapseMemoFirst(doc);   // [hwpx-cowork] 2026-12-11 메모만 든 빈 첫 문단은 채우지 않고 접는다(fillFirst 와 관계없이)
      const blank = front && fillFirst && blankFirstParagraph(doc);
      const keptKids = blank ? doc.sections[si].bodyParas[pi].children.filter(p => !p.hidden && !p.memo).length : 0;   // '/n' 만(메모 안 문단은 '/m' — 12-14)
      const unnumbered = agencySkill ? unnumberLayoutTables(source) : 0;   // [hwpx-cowork] 2026-12-10 캡션 없는 배치용 표 → 번호 셈 없음(기관 서식일 때만)
      const out = doc.insertDocumentAfter(si, pi, source, { intoEmpty: !!blank, importBinaries: true });
      rebuild(doc);
      move((s, i) => (s === si && i > pi ? [s, i + out.count] : [s, i]));
      const first = out.merged ? pi : pi + 1;
      placed(op, si, first, pi + out.count);
      const dest = key => skeletonKeyIn(key, si, first, out.merged ? keptKids : 0);
      const edited = prepared.edited.map(e => ({ ...e, table: dest(e.table) }));
      // 안쪽·뒤쪽 문단부터 처리하면 앞쪽에 머리말·각주가 생겨도 뒤 대상에 먼저 도달한다. 같은 문단 안의 op 차례는 유지한다.
      const targets = prepared.codes.map(({ at, ...spec }, index) => ({ at: dest(at), spec, index, start: source.resolve(at).p.start }));
      const coded = [];
      for (const { at, spec, index } of targets.sort((a, b) => b.start - a.start)) {
        // [hwpx-cowork] 2026-12-04 먼저 고친 표·부호의 결과 주소도 최종 문서에서 다시 가리킬 수 있어야 한다.
        const moveReceipts = (first, count) => {
          const prefix = at + '/n';
          const move = key => key.startsWith(prefix) ? prefix + key.slice(prefix.length).replace(/^\d+/, n => Number(n) >= first ? Number(n) + count : n) : key;
          for (const e of edited) e.table = move(e.table);
          for (const c of coded) if (c) c.at = move(c.at);
        };
        try { insertCode(doc, at, spec, moveReceipts); } catch (e) { throw fail(e.code || 'SKELETON', `codes[${index}]: ${e.message}`); }
        coded[index] = { at, kind: spec.kind };
      }
      // 뼈대 안 표 고치기·조판 부호가 끝난 뒤 구역을 나눈다(그 영수증 주소는 나누기 전 주소 — 넣은 덩어리는 옮김표·blocks 가 따라간다)
      const part = op.new_section || op.page_setup || op.page_break_before != null
        ? startPart(op, si, first, !!out.merged, source, op.new_section || op.page_setup ? { src: () => sourceOf(op.attachment_id, { resource: 'agency/example.hwpx' }), ...skeletonAt(op) } : null) : {};
      reports.set(op, { ...out.report, skeleton: op.name, after: op.after, ...(out.merged ? { into_empty: true } : {}), ...part, ...(unnumbered ? { unnumbered_tables: unnumbered } : {}),
        ...(prepared.stripped ? { stripped_codes: prepared.stripped } : {}), ...(edited.length ? { edited } : {}), ...(coded.length ? { coded } : {}), ...(leadBreak ? { lead_break: leadBreak } : {}),
        ...(prepared.unfilled.length ? { unfilled_slots: prepared.unfilled } : {}),
        ...(prepared.emptied?.left.length ? { emptied_lines: prepared.emptied.left.map(dest), ...(op.drop_emptied_lines ? { drop_emptied: true } : {}) } : {}), ...(prepared.emptied?.removed ? { removed_lines: prepared.emptied.removed } : {}),
        ...fillStageReport(doc, fillStage, fillNotes, memoList, author) });
      continue;
    }
    if (op.op === 'table_like') {
      // [hwpx-cowork] 2026-12-03 새 표의 외부 본보기(table {like:{attachment_id, resource?, table}} — v3): 예시 표의 선·배경·칸 너비·머리행·칸 글 모양(역할 스타일 포함)으로
      // 새 rows 의 표(engine/agency/table-like.js — 원본 사본에서 insertTableAfter({like}) 뒤 그 표 문단을 insertDocumentAfter). 줄이 예시보다 많으면 행 종류별 모양을 이어 쓴다
      const [si, pi] = insertAt(op, '표를 넣을');
      const src = sourceOf(op.like.attachment_id, op.like);
      const want = String(op.like.table);
      const t = want.includes('#') ? src.tables().find((x) => x.key === want) : src.tables().find((x) => x.ref === want);
      if (!t) throw fail('NO_TABLE', `본보기 표가 원본에 없습니다: ${want}(원본의 표 문단 주소 's0/p13' 또는 표 열쇠 's0/p13#t0') — ${src.tables().length ? `원본의 표: ${someOf(src.tables().map((x) => x.key))}` : '원본에 표가 없습니다'}`);
      const before = doc.sections[si].bodyParas.length;
      // [hwpx-cowork] 2026-12-10 단위 줄·주석·병합도(§39.1 — 보통 표 넣기 server/service.js 와 같은 차례: 단위 줄 → 표 → 병합·고치기 → 주석, 넣은 표라 변경 추적 없이)
      const putBlanks = (at, list) => { list.forEach((b, k) => { const id = b.style ? styleDefinitions(doc).find((s) => s.name === b.style && s.type === 'PARA')?.id : null; doc.insertParagraphAfter(si, at + k, '', { format: { ...(b.format || {}), ...(id != null ? { styleId: String(id) } : {}) }, skipSpacerModel: true }); }); if (list.length) rebuild(doc); return list.length; };
      const leadAt = putBlanks(pi, op.page_break_before ? [] : op.blanks?.before || []);
      const unitAt = leadAt + (op.unit ? (insertUnitParagraph(doc, si, pi + leadAt, op.unit), rebuild(doc), 1) : 0);
      // [hwpx-cowork] 2026-12-13 사례 e4-cx-1(사용자 규칙 'AI 실수는 엔진·지시 문제 — 서버가 받아 맞춘다'): AI 병합끼리 겹치면 합이 직사각형일 때 하나로(planMerges),
      // 본보기 표에서 따라온 합친 칸이 AI 병합과 겹치면 본보기 것을 빼고 AI 것을 따른다(같은 문서 표의 like 와 같은 규칙 — AI merges 가 본보기 병합을 대신한다).
      // 바꾼 것은 이 op 의 이름표 끝에 한 줄씩(영수증 structure.labels). 합이 직사각형이 아닌 겹침만 TABLE_RANGE
      const planned = op.merges?.length ? planMerges(op.merges) : null;
      if (planned?.conflict) throw fail('TABLE_RANGE', `merges: ${planned.conflict.text}`);
      const likeInfo = {};
      const key = insertTableLikeExternal(doc, si, pi + unitAt, src, t.key, op.rows, { headerRows: op.header_rows ?? 1, caption: op.caption || '', avoidMerges: planned?.merges || [], info: likeInfo, totalRow: op.total_row ?? null });
      const mergeOps = (planned?.merges || []).map((m) => { const [row_from, col_from, row_to, col_to] = m.match(/\d+/g).map(Number); return { op: 'merge', range: { row_from, row_to, col_from, col_to } }; });
      const widened = mergeOps.length ? (doc.editTable(key, mergeOps).labels || []).filter((l) => /^합칠 범위 .* 로 넓힘/.test(l)) : [];
      const mergeNotes = [...(planned?.notes || []), ...(likeInfo.dropped?.length ? [`예시 표의 합친 칸 ${likeInfo.dropped.length}개(${someOf(likeInfo.dropped, 4)})는 merges 와 겹쳐 merges 를 따름`] : []), ...widened];
      // [hwpx-cowork] 2026-12-04 실제로 만들어진 본보기 표에서 병합·후속 고치기의 범위를 검사한다.
      if (op.edits) doc.editTable(key, op.edits);
      if (op.notes) { rebuild(doc); attachNotes(doc, doc.tables().find((x) => x.key === key)?.ref ?? `s${si}/p${pi + unitAt + 1}`, op.notes, { kind: 'table' }); }
      rebuild(doc);
      // [hwpx-cowork] 2026-12-11 page_break_before = 넣은 첫 문단(단위 줄 또는 표 문단) 앞 쪽 나눔 — 보통 표 op 와 같게
      if (op.page_break_before) { setParagraphPageBreak(doc.sections[si], pi + 1); rebuild(doc); }
      putBlanks(pi + doc.sections[si].bodyParas.length - before, op.blanks?.after || []);
      const count = doc.sections[si].bodyParas.length - before;
      move((s, i) => (s === si && i > pi ? [s, i + count] : [s, i]));
      placed(op, si, pi + 1, pi + count);
      const final = op.edits && doc.tables().find(table => table.key === key);
      reports.set(op, { table: key, like: t.key, rows: final?.rows ?? op.rows.length, cols: final?.cols ?? Math.max(...op.rows.map((r) => r.length)), after: op.after, ...(mergeNotes.length ? { merge_notes: mergeNotes } : {}) });
      continue;
    }
    if (op.op === 'split_section') {
      const [, sn, pn] = /^s(\d+)\/p(\d+)$/.exec(op.before_ref) || [], si = Number(sn), pi = Number(pn), sec = doc.sections[si];
      if (!sec || !sec.bodyParas[pi] || pi < 1) {
        // [hwpx-cowork] 2026-12-25 오류 자리: 문단이 하나뿐인 구역은 'p1~p0' 이 아니라 나눌 자리가 없다고 알리고, 있는 문단 수를 넘는 주소(같은 호출이 넣을 문단을 가리킨 꼴 —
        // 운영 실험 12-24 E4: 빈 문서에 [insert, split_section s0/p3, paper] 를 낸 모델이 까닭을 찾느라 두 차례를 더 썼다)에는 나눔이 문서에 있는 문단에만 걸린다는 사실을 적는다
        const n = sec ? sec.bodyParas.length : 0;
        const span = !sec ? sectionSpan(doc) : n < 2 ? `s${si} 의 본문 문단은 p0 하나라 나눌 자리가 없다` : `s${si} 는 p1~p${n - 1} 앞에서 나눌 수 있습니다 — p0 앞은 이미 구역 시작`;
        // [hwpx-cowork] 2026-12-25(2) 같은 요청이 넣는 문단 앞의 구역 나눔은 받는다(늦은 구역 나눔 — server/mcp2/ops.js). 여기 오는 것은 넣을 내용이 없는 호출이거나, 넣기를 모두 반영한 뒤에도 없는 주소다
        const later = op.late ? ' 이 요청의 넣기를 모두 반영한 사본에도 없는 주소다 — read(view=\'pages\'|\'text\', dry_run_id) 가 보여 준 주소로 낸다.'
          : sec && pi >= n ? " 이 요청이 새로 넣는 문단 앞에서 나누려면 그 넣기와 같은 호출(또는 그 dry_run 의 patch)에 내고 before_ref 는 넣기를 반영한 사본의 주소(read(view='pages'|'text', dry_run_id))로 준다 — 넣을 내용이 없는 호출에서는 문서에 있는 문단 앞에만 걸린다." : '';
        throw fail('PAGE_LAYOUT', `구역 나눔 위치가 본문 문단 범위 밖입니다: before_ref ${quote(op.before_ref)}(${op.late ? `넣기를 반영한 뒤 ${span}` : span}).${later}`);
      }
      if (sec.bodyParas.some(p => p.members?.length > 1)) throw fail('PAGE_LAYOUT', `문단 나눔 변경을 먼저 정리하세요(s${si} ${sec.bodyParas.find(p => p.members?.length > 1).ref}).`);
      const props = elements(sec.xml, 'hp:secPr');
      if (props.length !== 1) throw fail('PAGE_LAYOUT', `구역 나눔 정의를 먼저 정리하세요(s${si} 에 구역 정의 ${props.length}개).`);
      // 이름표: 어느 문단 앞에서 나뉘었는지(늦은 나눔의 사본 주소는 반영 뒤 달라 보인다). [hwpx-cowork] 2026-12-25(6) 보통 구역 나눔도 그 문단의 글을 싣는다 —
      // 이 요청이 그 앞에 문단을 넣는 호출에서 모델이 사본(read dry_run_id)의 주소를 냈으면 지금 문서의 다른 문단 앞에서 나뉜다: 주소만 적힌 이름표로는 그 어긋남이 영수증·카드에서 보이지 않았다
      { let head = ''; try { head = String(doc.text(op.before_ref, 'final') ?? '').replace(/\s+/g, ' ').trim(); } catch { head = ''; } splitHeads.set(op, head); }
      const open = sec.xml.slice(0, sec.xml.indexOf('>', sec.xml.indexOf('<hs:sec')) + 1), tail = '</hs:sec>', cut = sec.bodyParas[pi].start;
      const left = new Section(sec.xml.slice(0, cut) + tail, si), right = new Section(open + sec.xml.slice(cut), si + 1);
      firstRunInsert(right, props[0].xml + '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>');
      doc.sections.splice(si, 1, left, right); rebuild(doc);
      move((s,i) => s > si ? [s+1,i] : s === si && i >= pi ? [s+1,i-pi] : [s,i]);
      translate = false;   // [hwpx-cowork] 2026-12-03 뒤 넣기 op 의 after 는 이 op 뒤 문서 주소(trailing)
      continue;
    }
    const sec = doc.sections[op.section];
    if (!sec) throw fail('NO_SECTION', `구역이 없습니다: ${op.section}(section 은 0부터 — ${sectionSpan(doc)})`);
    if (op.op === 'merge_section') {
      const si = op.section, next = doc.sections[si + 1], offset = sec.bodyParas.length;
      if (!next) throw fail('PAGE_LAYOUT', `합칠 다음 구역이 없습니다 — section ${si} 가 마지막 구역입니다(${sectionSpan(doc)}). merge_section 은 그 구역과 다음 구역을 합친다.`);
      // Reuse field-ID collision handling in the document engine, retaining other boundaries.
      clearControls(next, 'header'); clearControls(next, 'footer'); clearControls(next, 'pageNum');
      const nextPr = elements(next.xml, 'hp:secPr')[0];
      if (!nextPr) throw fail('PAGE_LAYOUT', `합칠 구역 정의가 없습니다(s${si + 1}).`);
      next.load(removeElements(next.xml, 'hp:secPr').replace(/<hp:ctrl>\s*<hp:colPr\b[^>]*\/>\s*<\/hp:ctrl>/g, ''));
      const sizes = doc.sectionSizes(), starts = []; let at = 0;
      sizes.forEach((n,s) => { if (s && s !== si+1) starts.push(at); at += n; });
      doc.flattenSections(); doc.splitSectionsAt(starts); rebuild(doc);
      move((s,i) => s === si+1 ? [si,offset+i] : s > si+1 ? [s-1,i] : [s,i]);
      translate = false;
      continue;
    }
    if (op.op === 'paper') markFit(op.section, op, op.fit === false);
    if (op.op === 'paper') updateSecPr(sec, xml => {
      xml = attrPatch(xml, 'hp:pagePr', { width: op.width_mm == null ? undefined : units(op.width_mm), height: op.height_mm == null ? undefined : units(op.height_mm), landscape: op.orientation == null ? undefined : op.orientation === 'landscape' ? 'NARROWLY' : 'WIDELY' });
      if (op.margins) xml = attrPatch(xml, 'hp:margin', Object.fromEntries(Object.entries(op.margins).map(([k,v]) => [k, units(v)])));
      const page = elements(xml, 'hp:pagePr')[0]?.attrs, margin = elements(xml, 'hp:margin')[0]?.attrs;
      let w = Number(page.width), h = Number(page.height);
      if (page.landscape === 'NARROWLY') [w,h] = [h,w];
      if (Number(margin.left)+Number(margin.right)+Number(margin.gutter) >= w || Number(margin.top)+Number(margin.bottom) >= h) throw fail('PAGE_LAYOUT', `여백이 용지 크기보다 큽니다 — 용지 ${mm(w)}×${mm(h)}mm, 왼쪽+오른쪽+제본 여백 ${mm(Number(margin.left)+Number(margin.right)+Number(margin.gutter))}mm · 위+아래 ${mm(Number(margin.top)+Number(margin.bottom))}mm.`);
      return xml;
    });
    else if (op.op === 'section') {
      if (op.setup_from) sectionSetupFrom(op);   // [hwpx-cowork] 2026-12-10 구역을 다시 읽으므로 아래는 doc.sections[op.section] 으로
      const change = outlineShapeIDRef => updateSecPr(doc.sections[op.section], xml => {
        if (op.page_start != null || op.starts_on != null) xml = attrPatch(xml, 'hp:startNum', { page: op.page_start, pageStartsOn: op.starts_on });
        const vis = {};
        for (const [key, attr] of Object.entries({ hide_first_header: 'hideFirstHeader', hide_first_footer: 'hideFirstFooter', hide_first_master: 'hideFirstMasterPage', hide_first_number: 'hideFirstPageNum' })) if (op[key] != null) vis[attr] = op[key] ? '1' : '0';
        if (Object.keys(vis).length) xml = attrPatch(xml, 'hp:visibility', vis);
        return outlineShapeIDRef == null ? xml : attrPatch(xml, 'hp:secPr', { outlineShapeIDRef });
      });
      if (op.outline_from || op.page_parts_from) {
        if (!agencySkill) throw fail('PAGE_LAYOUT', '기관 서식 기능이 꺼져 있습니다.');
        const withSource = (ref, fn) => {
          const source = sourceOf(ref.attachment_id, ref);
          const from = source.sections[ref.section];
          if (!from) throw fail('NO_SECTION', `예시 구역이 없습니다: ${ref.section}(예시 문서의 구역은 0~${source.sections.length - 1})`);
          return fn(source, from);
        };
        formattingTransaction(doc, () => {
          if (op.page_parts_from) withSource(op.page_parts_from, (source, from) => pagePartsFrom(doc, doc.sections[op.section], source, from, op.page_parts_from));
          const outlineId = op.outline_from ? withSource(op.outline_from, (source, from) => sectionOutlineFrom(doc, source, from)) : null;
          change(outlineId);
        }, { assets: true });
        const items = [op.outline_from && '개요 번호', op.page_parts_from && '머리말·꼬리말·바탕쪽'].filter(Boolean);
        notes.set(op, [notes.get(op), `구역 ${op.section + 1} 예시 서식 가져오기(${items.join(' · ')})`].filter(Boolean).join(' · '));
      } else change(null);
    }
    else if (op.op === 'header' || op.op === 'footer') {
      const apply = op.apply_to || 'BOTH';
      // [hwpx-cowork] 2026-12-20 H1 스타일을 주지 않은 글은 지우기 전에 그 자리에 이어지던 같은 쪽 머리말의 꼴을 본보기로(engine/codes.js headerLikeBody — 글만 든 꼴일 때만, 아니면 예전 길)
      const like = !op.clear && op.text != null && op.style == null ? headerLikeBody(doc, sec, op.op, apply, op.text) : null;
      clearControls(sec, op.op, e => op.clear && !op.apply_to || !op.clear && apply === 'BOTH' || e.attrs.applyPageType === apply);
      if (!op.clear) {
        if (op.text == null) throw fail('PAGE_LAYOUT', '머리말·꼬리말 text 또는 clear가 필요합니다.');
        const ids = doc.sections.flatMap(s => [...s.xml.matchAll(/\bid="(\d+)"/g)].map(m => Number(m[1]))), id = Math.max(0,...ids) + 1;
        firstRunInsert(sec, `<hp:ctrl><hp:${op.op} id="${id}" applyPageType="${apply}">${subList(like ? like.inner : paragraph(doc, op.text, op.style))}</hp:${op.op}></hp:ctrl>`);
      }
    } else if (op.op === 'page_number') {
      const previous = elements(sec.xml, 'hp:pageNum')[0]?.attrs || {};
      clearControls(sec, 'pageNum');
      if (!op.clear && op.position !== 'NONE') pageNumInsert(sec, `<hp:ctrl><hp:pageNum pos="${escapeAttr(op.position || previous.pos || 'BOTTOM_CENTER')}" formatType="${escapeAttr(op.format || previous.formatType || 'DIGIT')}" sideChar="${escapeAttr(op.side_char ?? previous.sideChar ?? '')}"/></hp:ctrl>`);
      if (op.start != null) updateSecPr(sec, xml => attrPatch(xml, 'hp:startNum', { page: op.start }));
    } else if (op.op === 'master_page') {
      const apply = op.apply_to || 'BOTH';
      let refs = elements(elements(sec.xml, 'hp:secPr')[0]?.xml || '', 'hp:masterPage').map(e => e.attrs.idRef);
      refs = refs.filter(id => { const xml = doc.container.getText(`Contents/${id}.xml`) || ''; return !(op.clear && !op.apply_to || !op.clear && apply === 'BOTH' || elements(xml, 'masterPage')[0]?.attrs.type === apply); });
      if (!op.clear) {
        if (op.text == null && !op.attachment_id) throw fail('PAGE_LAYOUT', '바탕쪽 text·attachment_id 또는 clear가 필요합니다.');
        let content = '';
        if (op.attachment_id) {
          const data = attachmentBytes(op.attachment_id), info = imageInfo(data);
          if (!info) throw fail('BAD_IMAGE', '바탕쪽 그림을 읽지 못했습니다.');
          const page = getPageLayout(doc).sections[op.section].paper;
          let w = units(page.width_mm), h = units(page.height_mm); if (page.orientation === 'landscape') [w,h] = [h,w];
          const picAttrs = new Map(Object.entries({textWrap:'BEHIND_TEXT',textFlow:'BOTH_SIDES',lock:'0',dropcapstyle:'None',href:'',groupLevel:'0',reverse:'0'}));
          content = pictureXml({ id: 1, instid: 1, zOrder: 0, attrs: picAttrs, binId: doc._addBinary(data, info), org: { w: info.width*PX, h: info.height*PX }, cur: { w,h }, pos: '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="0" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>', outMargin: '<hp:outMargin left="0" right="0" top="0" bottom="0"/>' });
        }
        const namespaces = /<hs:sec\b([^>]*)>/.exec(sec.xml)?.[1] || '';
        refs.push(addMasterPage(doc, `<?xml version="1.0" encoding="UTF-8"?><masterPage${namespaces} type="${apply}" pageNumber="0" pageDuplicate="0" pageFront="0">${subList(paragraph(doc, op.text || '', op.style, content))}</masterPage>`));
      }
      updateSecPr(sec, xml => setMasterPages(xml, refs));
    }
  } catch (e) { throw withWhere(e, layoutOpWhere(op)); }
  }
  // 서식은 문단을 옮기지 않는다. 머리말·꼬리말 안의 XML이 바뀌어도 주소는 그대로이고 바탕쪽 파일도 정리할 이유가 없다.
  const formatLabel = op => {
    if (op.op === 'styles') return notes.get(op);
    const n = notes.get(op);
    if (n.tighten) {
      const g = n.tighten; const how = [g.line != null ? `줄 간격 ${g.line}%` : g.lineDown != null ? (g.lineDown ? `줄 간격 스타일 값 −${g.lineDown}%p` : '줄 간격 스타일 값까지') : '', g.condense != null ? (g.condense < 100 ? `장평·자간 ${g.condense}` : '장평·자간 스타일 값까지') : ''].filter(Boolean).join('·');
      return `쪽 맞추기 조이기 ${n.total.toLocaleString('ko-KR')}문단(${how} — 바뀐 문단 ${n.changed}${n.clamped ? `, 하한에 걸림 ${n.clamped}` : ''}${n.skipped ? `, 비율 줄 간격이 아니라 줄 간격 그대로 ${n.skipped}` : ''}${n.empty ? `, 빈 문단 그대로 ${n.empty}` : ''})`;
    }
    const what = [n.style ? `스타일 「${n.style}」` : '', n.char ? '글자 모양' : '', n.paragraph ? '문단 모양' : ''].filter(Boolean).join('·');
    return `서식 ${n.total.toLocaleString('ko-KR')}곳: ${what}`;
  };
  if (onlyStyles) return { mapping, refMapping: doc.sections.flatMap(s => s.paras.filter(p => p.body == null).map(p => ({ old: p.ref, to: p.ref }))), reports: [], labels: ops.map(formatLabel) };
  // 기억한 첫·끝 문단이 지금 든 구역들(그 사이 구역 포함) — 구역마다 처음 기억한 폭이 '바꾸기 전'. fit:false 가 걸린 구역은 맞추지 않는다
  const fitBy = new Map();
  for (const m of fitMarks) {
    if (m.gone) continue;
    for (let si = m.first[0]; si <= m.last[0]; si++) {
      const e = fitBy.get(si) || { section: si, before: m.before, owners: [], off: false };
      if (m.off) e.off = true; else e.owners.push(m.owner);
      fitBy.set(si, e);
    }
    // [hwpx-cowork] 2026-12-21 쪽 설정을 바꾼 op 가 넣은 덩어리(지금 자리)의 본문 문단 — 그 개체는 맞추지 않는다(markFit own)
    for (const b of m.own || []) {
      if (b.gone || !fitBy.has(b.si)) continue;
      const e = fitBy.get(b.si); e.skip ??= new Set();
      for (let i = b.first; i <= b.last; i++) e.skip.add(i);
    }
  }
  const fitTargets = [...fitBy.values()].filter((e) => !e.off && e.owners.length);
  const fitted = fitTargets.length ? fitObjectsToBody(doc, fitTargets) : null;
  // Remove unused master parts, leaving shared master pages and shared binary resources intact.
  const used = new Set(doc.sections.flatMap(s => elements(s.xml, 'hp:masterPage').map(e => `Contents/${e.attrs.idRef}.xml`)));
  for (const name of [...doc.container.files.keys()]) if (/^Contents\/masterpage\d+\.xml$/.test(name) && !used.has(name)) {
    doc.container.remove(name);
    doc.container.setText('Contents/content.hpf', removeElements(doc.container.getText('Contents/content.hpf'), 'opf:item', e => e.attrs.href === name));
  }
  const afterNested = nestedSnapshot(doc), hosts = new Map(mapping.map(m => [`s${m.old[0]}/p${m.old[1]}`, m.to ? `s${m.to[0]}/p${m.to[1]}` : null]));
  // 문단마다 한 번만 훑게 문단별로 모아 둔다(글상자 수천 개인 문서에서 문단 수 × 중첩 문단 수를 피한다)
  const byHost = new Map();
  for (const q of afterNested) { const k = `${q.host}|${q.kind}`; if (!byHost.has(k)) byHost.set(k, []); byHost.get(k).push(q); }
  const refMapping = beforeNested.map(old => {
    const candidates = byHost.get(`${hosts.get(old.host)}|${old.kind}`) || [];
    // [hwpx-cowork] 2026-11-18: 글이 같은 머리말·꼬리말 문단이 여럿이면 제자리 것을 먼저 고른다(예전에는 첫 번째 같은 글로 옮겨 가 — 아무것도 옮기지 않는 op 에서도 주소가 바뀌었다)
    // [hwpx-cowork] 2026-12-04 같은 머리말 id 안에서 부호만 추가된 문단도 텍스트와 자리로 따라간다.
    const next = old.kind === 'body' ? candidates[old.slot] : (candidates.find(q => q.ref === old.ref && q.xml === old.xml)
      || candidates.find(q => q.xml === old.xml) || (old.kind.split('|')[1] && candidates[old.slot]?.text === old.text ? candidates[old.slot] : null));
    return { old: old.ref, to: next?.ref || null };
  });
  // [hwpx-cowork] 2026-12-03 넣기 op 가 넣은 본문 문단(반영 뒤 주소, 문서 차례) — 같은 요청의 다음 넣기가 이 꼬리 뒤에 놓인다(server/service.js _insertAfterRef)
  // [hwpx-cowork] 2026-12-03 서로 다른 after를 한 제안에 담아도 꼬리를 처음 기준 문단으로 모으지 않는다.
  const insertions = blocks.filter(b => !b.gone && b.last >= b.first).map(b => ({
    index: ops.indexOf(b.op), refs: Array.from({ length: b.last - b.first + 1 }, (_, k) => `s${b.si}/p${b.first + k}`), ...(b.newSection ? { newSection: true } : {}),
  }));
  const result = { mapping, refMapping, inserted: insertions.flatMap(b => b.refs), insertions, reports: ops.filter(op => reports.has(op)).map(op => reports.get(op)), labels: ops.map(op => {
    if (op.op === 'objects_to_body') return structureLabel(reports.get(op));
    if (op.op === 'skeleton') { const r = reports.get(op) || {}; return `뼈대 넣기(${op.after} 뒤): 「${op.name}」 문단 ${r.paragraphs ?? 0}개${r.tables ? ` · 표 ${r.tables}개` : ''}${r.figures ? ` · 그림 ${r.figures}개` : ''}${r.charts ? ` · 차트 ${r.charts}개` : ''}${r.edited?.length ? ` · 표 고치기 ${r.edited.length}` : ''}${r.coded?.length ? ` · 조판 부호 ${r.coded.length}` : ''}`; }
    if (op.op === 'table_like') { const r = reports.get(op) || {}; return `표 넣기(${op.after} 뒤, 예시 표 ${r.like} 모양): ${r.rows}×${r.cols}${r.merge_notes?.length ? ` — 병합 맞춤: ${someOf(r.merge_notes, 6)}` : ''}`; }   // [hwpx-cowork] 2026-12-13 병합 맞춤 알림(사례 e4-cx-1)
    // [hwpx-cowork] 2026-12-19 L1 — 세운 쪽 설정 부호(new_section·page_setup 의 page_codes_set · 빈 문서 기본 page_codes_default)·겹쳐 뺀 쪽 번호를 이름표 끝에
    if (op.op === 'insert_document') { const r = reports.get(op) || {}; const set = [...(r.page_codes_set || []), ...(r.page_codes_default || [])]; return `문서 끼워 넣기(${op.after} 뒤): 문단 ${r.paragraphs ?? 0}개${r.tables ? ` · 표 ${r.tables}개` : ''}${r.figures ? ` · 그림 ${r.figures}개` : ''}${r.charts ? ` · 차트 ${r.charts}개` : ''}${r.first ? ` — 「${r.first}」` : ''}${set.length ? ` · 그 자리의 쪽 설정을 세움: ${set.join(' · ')}${r.page_codes_default ? '(빈 문서에 처음 넣은 예시 범위 — 빼려면 page_setup:false)' : ''}` : ''}${r.page_number_dropped ? ` · 앞에서 이어지는 같은 꼴 쪽 번호와 겹친 쪽 번호 위치 ${r.page_number_dropped}개를 뺌` : ''}`; }
    if (op.op === 'styles' || op.op === 'restyle') return formatLabel(op);
    if (op.op === 'figure_edit' || op.op === 'code' || op.op === 'page_default' || op.outline_from || op.page_parts_from || op.setup_from) return notes.get(op);   // [hwpx-cowork] 2026-12-19 page_default
    if (op.op === 'insert_coded') { const n = op.paragraphs.reduce((k, x) => k + (x.codes?.length || 0), 0); return `문단 넣기(${op.after} 뒤): 문단 ${op.paragraphs.length}개 · 조판 부호 ${n}개 — 「${String(op.paragraphs[0]?.text ?? op.paragraphs[0]?.runs?.map((r) => r.text).join('') ?? '').slice(0, 30)}」`; }
    const name = ({ paper:'용지·여백', section:'구역 설정', split_section:'구역 나누기', merge_section:'구역 합치기', header:'머리말', footer:'꼬리말', page_number:'쪽 번호', master_page:'바탕쪽' })[op.op];
    // 늦은 구역 나눔의 이름표는 그 문단의 글로(2026-12-25(4)) — 적어 둔 주소는 이 제안이 반영될 시점의 것이라 모델이 낸 사본 주소와 다를 수 있다(차례가 있으면 목차 줄 수만큼). 빈 문단이면 주소로
    if (op.op === 'split_section') return op.late ? `${splitHeads.get(op) ? `「${splitHeads.get(op).slice(0, 30)}」` : `빈 문단(${op.before_ref})`} 앞에서 구역 나누기(이 요청의 앞 제안들을 반영한 뒤)` : `${op.before_ref}${splitHeads.get(op) ? ` 「${splitHeads.get(op).slice(0, 30)}」` : ''} 앞에서 구역 나누기`;
    const extra = op.clear ? '삭제' : [op.orientation === 'landscape' ? '가로' : op.orientation === 'portrait' ? '세로' : '', op.width_mm ? `${op.width_mm}×${op.height_mm || '기존'}mm` : '', op.margins ? Object.entries(op.margins).map(([k,v]) => `${({left:'왼쪽',right:'오른쪽',top:'위',bottom:'아래',header:'머리말',footer:'꼬리말',gutter:'제본'})[k]} ${v}mm`).join(' · ') : '', op.text?.slice(0,40), op.position, op.start != null ? `${op.start}부터` : '', op.attachment_id ? '배경 그림' : ''].filter(Boolean).join(' · ');
    return `구역 ${op.section+1} ${name}${extra ? ': '+extra : ''}`;
  }) };
  if (fitted) {
    // 영수증은 구역마다 그 구역을 바꾼 마지막 op 의 줄에(같은 구역을 여러 op 가 바꿨으면 마지막 것)
    const byOwner = new Map();
    for (const e of fitTargets) {
      const owner = e.owners.at(-1), sec = fitted.sections[e.section] || { kept: 0, skipped: 0, floor: false };
      const g = byOwner.get(owner) || { items: [], kept: 0, skipped: 0, floor: false };
      g.items.push(...fitted.items.filter((x) => x.section === e.section)); g.kept += sec.kept; g.skipped += sec.skipped; g.floor ||= sec.floor;
      byOwner.set(owner, g);
    }
    for (const [owner, g] of byOwner) {
      const text = fitText(g.items, g); const k = ops.indexOf(owner);
      if (text && k >= 0) result.labels[k] = `${result.labels[k] || ''} · ${text}`;
    }
    if (fitted.items.length || fitted.kept || fitted.skipped) result.fit = fitted.items;
  }
  return result;
}
