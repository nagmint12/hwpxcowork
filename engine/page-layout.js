// Typed page editing, preserving unrelated XML and document text.
import crypto from 'node:crypto';
import { scan, attrs, escapeAttr, escapeText, decodeEntities } from './xmlscan.js';
import { Section } from './section.js';
import { imageInfo, pictureXml, MM, PX } from './picture.js';
import { applyEdits, codeEditHelpers, reidentifyImportedContent } from './doc.js';
import { chartRefs, requireChartParts } from './chart-parts.js';
import fs from 'node:fs';
import { docBytesSync, containerFromBytesSync } from './toc.js';
import { formatParagraphs, copyStyleDefinitionsFromSync, defineStyle, formattingCatalog, formattingTransaction, importFormattingRefs, namedStyle, styleUsage, styleDefinitions, styleDependencies } from './formatting.js';
import { objectsToBody } from './flow.js';
import { layoutFingerprint } from './layout.js';
import { extractSnippet, applyFill, clearSlotMarks } from './agency/snippet.js';
import { insertTableLikeExternal } from './agency/table-like.js';
import { skeletonKeyIn, prepareSkeleton } from './agency/skeleton.js';
import { applyCodeOp, codeIdentity, controlChildren, controlRemovalSpans, paragraphCodeList, insertCodedParagraphs, insertCode } from './codes.js';

const fail = (code, message) => Object.assign(new Error(message), { code });

/** objects_to_body 의 at → 본문 문단 ref 목록 | null(문서 전체) */
export function structureRefs(doc, at) {
  if (at == null || at === '*') return null;
  if (Array.isArray(at)) return at;
  const sec = /^s(\d+)$/.exec(at);
  if (!sec) return [at];
  const s = doc.sections[Number(sec[1])];
  if (!s) throw fail('NO_SECTION', `구역이 없습니다: ${at}`);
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
  if (sp.length !== 1) throw fail('PAGE_LAYOUT', '구역 정의가 하나인 구역만 편집할 수 있습니다. 문단 나눔 변경을 먼저 정리하세요.');
  sec.load(sec.xml.slice(0, sp[0].start) + fn(sp[0].xml) + sec.xml.slice(sp[0].end));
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
function clearControls(sec, tag, match = () => true) {
  sec.load(removeElements(sec.xml, `hp:${tag}`, match).replace(/<hp:ctrl\s*>\s*<\/hp:ctrl>/g, ''));
}
function styleFor(doc, wanted) {
  const named = doc.formattingCatalog().styles.find(s => s.name === String(wanted ?? '바탕글'));
  const hit = doc.header.style({ id: named?.id ?? String(wanted ?? '0') });
  if (!hit) throw fail('STYLE_MISSING', `문단 스타일을 찾지 못했습니다: ${wanted}`);
  return hit;
}
function paragraph(doc, text, wanted, content = '') {
  const s = styleFor(doc, wanted);
  return String(text || '').split(/\r?\n/).map((line, i) => `<hp:p id="0" paraPrIDRef="${escapeAttr(s.paraPr)}" styleIDRef="${escapeAttr(s.styleId)}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${escapeAttr(s.charPr)}">${i ? '' : content}<hp:t>${escapeText(line)}</hp:t></hp:run></hp:p>`).join('');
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
function opRefs(op) {
  const out = [];
  // [hwpx-cowork] 2026-12-03 insert_document 의 from·to 는 원본 문서의 주소라 이 문서 주소 쓰임에 넣지 않는다
  const walk = (v) => { if (typeof v === 'string') { if (PARA_REF.test(v)) out.push(v); } else if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k !== 'from' && k !== 'to' && k !== 'like' && k !== 'fill' && k !== 'edits') walk(x); }); };
  if (REF_OPS.has(op?.op)) walk(op);
  if (op?.op === 'restyle') out.push(...restyleBodyRefs(op));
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
export const isAgencyInsertion = op => op?.op === 'table_like' || op?.op === 'skeleton' || (op?.op === 'insert_document' && !!(op.resource || op.from || op.to || op.fill));
/** ops 의 문단 주소 쓰임: lead = 지금 문서 주소를 쓰는 op 차례(주소를 바꾸는 op 앞 — 그 op 자신 포함), trailing = 그 뒤 op 가 주소를 쓰는가 */
export function layoutOpsRefs(ops, agencySkill = (ops || []).some(isAgencyInsertion)) {
  const lead = []; let moved = false; let trailing = false; let onlyInserts = true;
  (ops || []).forEach((op, i) => {
    // [hwpx-cowork] 2026-12-04 조판 부호 op(code)·부호를 든 새 문단(insert_coded)의 주소는 늘 반영 전(제안한 때) 문서 주소다 — applyLayoutOps 가 옮김표로
    // 옮겨 쓰므로 앞 op 가 문단을 옮겨도 대기 중 주소 옮기기(lead)에 든다. insert_coded 는 문단을 넣으므로 뒤 op 에는 insert_document 처럼 '주소를 바꾼 op'
    if (op?.op === 'code' || op?.op === 'insert_coded') { lead.push(i); if (op.op === 'insert_coded') { moved = true; onlyInserts = false; } return; }
    if (opRefs(op).length) { if (moved && !(agencySkill && INSERT_OPS.has(op?.op) && onlyInserts)) trailing = true; else lead.push(i); }
    if (MOVES_REFS.has(op?.op)) { moved = true; if (!INSERT_OPS.has(op?.op)) onlyInserts = false; }
  });
  return { lead, trailing };
}
/** 쪽 구성 제안이 기대는 상태(위 머리 주석) */
export function pageLayoutState(doc, ops, agencySkill) {
  const { trailing } = layoutOpsRefs(ops, agencySkill);
  const out = { v: 2, parts: digest({
    sections: doc.sections.map(s => ['hp:secPr','hp:header','hp:footer','hp:pageNum'].map(tag => elements(s.xml, tag).map(e => e.xml))),
    masters: [...doc.container.files.keys()].filter(n => /^Contents\/masterpage\d+\.xml$/.test(n)).sort().map(n => [n, doc.container.getText(n)]),
  }) };
  const importsPageParts = ops.some(op => op.page_parts_from);
  if (trailing || importsPageParts) out.sizes = digest(doc.sections.map(s => s.bodyParas.length));
  if (importsPageParts) out.runningAnchors = digest(doc.sections.map(sec => pagePartControls(sec, RUNNING_PARTS).map(c => [c.kind, c.paragraph])));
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
  if (watched.size) out.styles = digest(styleDependencies(doc, watched));
  // [hwpx-cowork] 2026-12-04 조판 부호 고치기·지우기(code update·delete)가 기대는 부호(그 문단에서 같은 XML 의 몇째) — 그새 그 부호가 바뀌거나 사라지면 STALE
  const codeOps = (ops || []).filter((op) => op?.op === 'code' && op.code);
  const identities = codeOps.map(op => { try { return codeIdentity(doc, op.code); } catch { return null; } });
  if (codeOps.length) out.codes = digest(identities.map((id, i) => id ? [id.kind, id.xml, id.occ] : ['?', codeOps[i].code]));
  // [hwpx-cowork] 2026-12-04 부호 순번은 다른 제안으로 바뀐다. 메타에는 원문 대신 지문과 같은 부호의 위치만 저장한다.
  if (identities.length && identities.every(Boolean)) out.codeTargets = identities.map(({ xml, occ, count, pos }) => {
    return { hash: digest(xml), occ, count, pos };
  });
  if (ops?.length && ops.every(o => o.op === 'code' || o.op === 'insert_coded')) out.localCodes = true;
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
      throw fail('STALE', '제안한 뒤 고칠 조판 부호가 바뀌었거나 같은 부호를 구별할 수 없습니다. read(view=codes)로 다시 읽고 제안하세요.');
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
    if ((op.at || []).length && !at.length) lost = true;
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
  // [hwpx-cowork] 2026-12-03 복사 대상 주소는 after 하나다. 새 표의 칸 글이 주소처럼 생겨도 사용자 글이다.
  const next = ops.map((op, i) => (!lead.includes(i) ? op : op?.op === 'code' ? codeOp(op) : INSERT_OPS.has(op.op) || op?.op === 'insert_coded' ? { ...op, after: fix(op.after) } : op?.op === 'restyle' ? restyle(op) : op?.op === 'figure_edit' ? figureEdit(op) : fix(op)));
  return { ops: changed || lost ? next : ops, changed, lost };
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

function pagePartsFrom(doc, sec, source, from, { parts, anchors = [] }) {
  const selected = new Set(parts ?? Object.keys(PAGE_PART_VISIBILITY));
  const controls = pagePartControls(from, selected);
  const replaced = pagePartControls(sec, selected);
  const checkControls = (owner, list) => list.forEach(({ anchor: a }) => {
    if (a.ins || a.del || /<hp:(?:(?:insert|delete)(?:Begin|End)\b|fieldBegin\b[^>]*\btype="MEMO")/.test(owner.xml.slice(a.innerStart, a.elementEnd))) {
      throw fail('OVERLAP', '바꿀 머리말·꼬리말에 메모 또는 처리하지 않은 변경 추적이 있습니다.');
    }
  });
  checkControls(from, controls);
  checkControls(sec, replaced);
  const destinations = new Map(anchors.map(({ from, to }) => [from, to]));
  const sourceParagraphs = new Set(controls.map(c => c.paragraph));
  if (destinations.size !== anchors.length || [...destinations.keys()].some(p => !sourceParagraphs.has(p))) {
    throw fail('RANGE', '머리말·꼬리말이 있는 원본 문단마다 옮길 위치를 한 번만 지정하세요.');
  }
  const running = new Map();
  for (const { anchor, paragraph } of controls) {
    const to = destinations.get(paragraph) ?? paragraph;
    if (!sec.bodyParas[to]?.runs.length) throw fail('RANGE', `머리말·꼬리말을 놓을 대상 문단 p${to}가 없습니다. anchors로 위치를 지정하세요.`);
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
export function restyleRefs(doc, at) {
  const out = []; let tables = null; let uses = null;
  const body = (si, from, to) => {
    const sec = doc.sections[si]; if (!sec) throw fail('NO_PARAGRAPH', `구역이 없습니다: s${si}`);
    if (from < 0 || to >= sec.bodyParas.length || from > to) throw fail('NO_PARAGRAPH', `문단 범위가 문서 밖입니다: s${si}/p${from}..p${to}(이 구역의 본문 문단은 p0~p${sec.bodyParas.length - 1})`);
    for (let i = from; i <= to; i++) out.push(`s${si}/p${i}`);
  };
  const table = (key, range = {}) => {
    tables ??= doc.tables();
    const t = tables.find((x) => x.key === key); if (!t) throw fail('NO_TABLE', `표를 찾지 못했습니다: ${key}(read view='tables')`);
    const r0 = range.row_from ?? 0; const r1 = Math.min(range.row_to ?? t.rows - 1, t.rows - 1); const c0 = range.col_from ?? 0; const c1 = Math.min(range.col_to ?? t.cols - 1, t.cols - 1);
    if (r0 > r1 || c0 > c1) throw fail('RANGE', `표 ${key} 의 칸 범위가 표 밖입니다(${t.rows}×${t.cols}, 0부터)`);
    for (const c of t.cells) if (c.row <= r1 && c.row + c.rowSpan - 1 >= r0 && c.col <= c1 && c.col + c.colSpan - 1 >= c0) out.push(...c.refs);
  };
  for (const item of at || []) {
    if (item?.style) {
      const source = namedStyle(doc, item.style);
      if (!source || source.type !== 'PARA') throw fail('NO_STYLE', `대상 문단 스타일 「${item.style}」을 찾지 못했습니다. read(view='styles')에서 이름을 확인하세요`);
      uses ??= styleUsage(doc);
      const refs = uses.get(source.id);
      if (!refs?.length) throw fail('NO_PARAGRAPH', `「${source.name}」을 쓰는 문단이 없습니다`);
      for (const ref of refs) out.push(ref);
      continue;
    }
    if (item && typeof item === 'object') { table(item.table, item); continue; }
    const v = String(item); let m;
    if (v === '*') { doc.sections.forEach((s, si) => { if (s.bodyParas.length) body(si, 0, s.bodyParas.length - 1); }); continue; }
    if ((m = /^s(\d+)$/.exec(v))) { const sec = doc.sections[Number(m[1])]; if (!sec) throw fail('NO_PARAGRAPH', `구역이 없습니다: ${v}`); if (sec.bodyParas.length) body(Number(m[1]), 0, sec.bodyParas.length - 1); continue; }
    if ((m = RESTYLE_RANGE.exec(v))) {
      const a = Number(m[1]); const b = Number(m[3] ?? m[1]);
      if (a > b || (a === b && Number(m[2]) > Number(m[4]))) throw fail('RANGE', `범위의 앞뒤가 바뀌었습니다: ${v}`);
      for (let si = a; si <= b; si++) {
        const sec = doc.sections[si]; if (!sec) throw fail('NO_PARAGRAPH', `구역이 없습니다: s${si}`);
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

// 표준서식 스타일 원본(새 문서 바탕 server/templates/blank.hwpx — '&본문 1.'·'&표내용__' 등 23개, 실험 편집 server/document-edit.js 의 import_styles 와 같은 원본).
// 한 번만 읽는다. 들여오기(copyStyleDefinitionsFromSync)는 받는 문서의 머리만 고친다
let standardSource = null;
function standardStyleSource(doc) {
  standardSource ??= new doc.constructor(containerFromBytesSync(fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url))));
  return standardSource;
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
function blankFirstParagraph(doc, { memos: allowMemos = false } = {}) {
  const sec = doc.sections[0]; const p = sec?.bodyParas[0]; if (!p) return false;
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

/** Returns reversible address maps; callers remap proposals/requests/memo threads. */
export function editPageLayout(doc, ops, options = {}) {
  const onlyStyles = ops.every(op => op.op === 'styles' || op.op === 'restyle');
  const assets = options.agencySkill === true && ops.some(op => op.op === 'styles' && op.import && typeof op.import === 'object');
  return onlyStyles ? formattingTransaction(doc, () => applyLayoutOps(doc, ops, options, true), { assets }) : applyLayoutOps(doc, ops, options, false);
}

function applyLayoutOps(doc, ops, { attachmentBytes = () => { throw fail('BAD_IMAGE', '그림 첨부가 필요합니다.'); }, documentOf = () => { throw fail('BAD_DOCUMENT', '끼워 넣을 문서 첨부가 필요합니다.'); }, author = null,
  agencySkill = ops.some(isAgencyInsertion), fillFirst = doc.sections.length === 1 && doc.sections[0].bodyParas.length === 1 }, onlyStyles) {
  const beforeNested = onlyStyles ? [] : nestedSnapshot(doc);
  const mapping = doc.sections.map((s, si) => s.bodyParas.map((_, i) => ({ old: [si, i], to: [si, i] }))).flat();
  // 지워진 문단(to = null — 개체 → 본문이 비게 된 문단을 지운다)은 그대로 둔다
  // [hwpx-cowork] 2026-12-03 넣은 덩어리(blocks — 넣기 op 마다 첫·끝 본문 문단)도 같은 옮김으로 따라간다 → 반환 inserted(제안의 꼬리 — service._insertAfterRef)
  const blocks = [];
  const move = fn => {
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
  const sourceOf = (aid, ref) => { const k = `${aid}|${ref?.resource || ''}`; if (!sources.has(k)) sources.set(k, documentOf(aid, ref)); return sources.get(k); };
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
  const codeIdents = new Map();
  for (const op of ops) if (op.op === 'code' && op.code) codeIdents.set(op, codeIdentity(doc, op.code));
  for (const op of ops) {
    if (op.op === 'code') {
      const r = applyCodeOp(doc, op, { mapRef: curRef, ident: codeIdents.get(op) || null });
      notes.set(op, r.label);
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
          const r = copyStyleDefinitionsFromSync(doc, source, { only: source.agencyRoleStyles, replace: op.import.replace === true, importBinaries });
          const added = styleDefinitions(doc).length - before;
          // [hwpx-cowork] 2026-12-04 같은 이름이 이미 있으면 무엇이 다른지·어떻게 바꾸는지까지 알린다(종전 '0개(이미 모두 있음)'만으로는 추측해 정의한 값이 그대로 남았다 — round5 문체부)
          const list = (xs) => xs.slice(0, 6).map((x) => `「${x.name}」(${x.diff.slice(0, 3).join('·')})`).join(' ') + (xs.length > 6 ? ` 외 ${xs.length - 6}개` : '');
          let line = `스타일 들여오기 ${added}개`;
          if (r.replaced?.length) line += ` · 같은 이름 ${r.replaced.length}개를 원본 값으로 바꿈 ${list(r.replaced)} — 그 스타일 모양 그대로인 문단 ${r.replaced.reduce((n, x) => n + x.paragraphs, 0)}곳도`;
          if (r.kept?.length) line += ` · 이미 있는 같은 이름 ${r.kept.length}개는 이 문서 값 그대로 두었습니다 — 원본과 다름(이 문서→원본): ${list(r.kept)}. 원본 값으로 바꾸려면 같은 import 에 replace:true`;
          else if (!added && !r.replaced?.length) line += '(이미 모두 있음 — 값도 원본과 같음)';
          result.push(line);
        }
        for (const [definitions, update] of [[op.define || [], false], [op.update || [], true]]) {
          const names = [];
          for (const d of definitions) {
            const clean = v => Object.fromEntries(Object.entries(v || {}).filter(([, value]) => value != null));
            const char = clean(d.char); const paragraph = clean(d.paragraph);
            const format = { ...(Object.keys(char).length ? { char } : {}), ...(Object.keys(paragraph).length ? { paragraph } : {}) };
            const edit = defineStyle(doc, { name: d.name, baseStyle: d.base, type: d.type || 'PARA', format, applyToBase: d.applyToBase, update });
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
      const clean = (v) => (v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)) : {});
      const char = clean(op.char); const paragraph = clean(op.paragraph);
      const out = formatParagraphs(doc, refs, { ...(styleId != null ? { styleId } : {}), ...(Object.keys(char).length ? { char } : {}), ...(Object.keys(paragraph).length ? { paragraph } : {}) });
      notes.set(op, { ...out, style: op.style ?? null, char: Object.keys(char).length > 0, paragraph: Object.keys(paragraph).length > 0 });
      continue;
    }
    // [hwpx-cowork] 그림 캡션 자리(2026-11-27 §25 — engine/doc.js setFigureCaption): 그 그림 XML 만 고친다(문단·주소 그대로). 2026-11-28 캡션 넣기(caption — §26)도
    if (op.op === 'figure_edit') {
      const r = doc.setFigureCaption(op.figure, { side: op.caption_position ?? null, align: op.caption_align ?? null, widthMm: op.caption_width_mm ?? null, caption: op.caption ?? null });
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
      const range = op.from || op.to;
      const input = range ? sourceOf(op.attachment_id, op) : documentOf(op.attachment_id, op);
      const template = agencySkill && (op.resource || range) ? { fill: op.fill, slots: input.agencySlots } : null;
      const snippet = range ? extractSnippet(input, { from: op.from || op.to, to: op.to || op.from, template }) : null;
      const source = snippet ? new doc.constructor(containerFromBytesSync(snippet.bytes)) : input;
      // [hwpx-cowork] 2026-12-03 fill: 넣기 전에 사본 안 글을 바꾼다(제목 상자 칸 글 등 — 넣은 대기 제안 안 주소는 아직 문서에 없으므로 넣을 때 바꾼다)
      // [hwpx-cowork] 2026-12-03 묶음의 등록 자리와 원본 범위만 대상으로 삼고 일반 첨부의 중괄호 글은 그대로 둔다.
      let unfilled = snippet?.report.unfilled_slots ?? [];
      if (!snippet && template) unfilled = clearSlotMarks(source, op.fill, template);
      else if (!template && op.fill?.length) applyFill(source, op.fill);
      // [hwpx-cowork] 2026-12-03 빈 새 문서의 맨 앞(구역 0 첫 문단 — 글·개체 없음) 뒤에 예시 범위를 넣으면 그 빈 문단 자리에 채운다(구역 정의는 그 자리에 남김).
      // 운영 실험에서 경기도 보도자료 머리 표 위에 새 문서의 빈 첫 줄이 남아 원본(머리 표 = 첫 문단)과 달랐다. 범위 넣기(skill 예시 — from·to)만
      const blank = fillFirst && (op.from || op.to) && si === 0 && pi === 0 && !stacks.has(op.after) && blankFirstParagraph(doc);
      const out = doc.insertDocumentAfter(si, pi, source, { intoEmpty: !!blank, importBinaries: agencySkill, allowCharts: agencySkill, preserveSectionBody: agencySkill });
      rebuild(doc);
      move((s, i) => (s === si && i > pi ? [s, i + out.count] : [s, i]));
      placed(op, si, out.merged ? pi : pi + 1, pi + out.count);
      reports.set(op, { ...out.report, inserted: op.attachment_id, after: op.after, ...(out.merged ? { into_empty: true } : {}), ...(unfilled.length ? { unfilled_slots: unfilled } : {}) });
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
      const prepared = prepareSkeleton(source, op);
      const blank = fillFirst && si === 0 && pi === 0 && !stacks.has(op.after) && blankFirstParagraph(doc);
      const keptKids = blank ? doc.sections[si].bodyParas[pi].children.filter(p => !p.hidden).length : 0;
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
      reports.set(op, { ...out.report, skeleton: op.name, after: op.after, ...(out.merged ? { into_empty: true } : {}),
        ...(prepared.stripped ? { stripped_codes: prepared.stripped } : {}), ...(edited.length ? { edited } : {}), ...(coded.length ? { coded } : {}),
        ...(prepared.unfilled.length ? { unfilled_slots: prepared.unfilled } : {}) });
      continue;
    }
    if (op.op === 'table_like') {
      // [hwpx-cowork] 2026-12-03 새 표의 외부 본보기(table {like:{attachment_id, resource?, table}} — v3): 예시 표의 선·배경·칸 너비·머리행·칸 글 모양(역할 스타일 포함)으로
      // 새 rows 의 표(engine/agency/table-like.js — 원본 사본에서 insertTableAfter({like}) 뒤 그 표 문단을 insertDocumentAfter). 줄이 예시보다 많으면 행 종류별 모양을 이어 쓴다
      const [si, pi] = insertAt(op, '표를 넣을');
      const src = sourceOf(op.like.attachment_id, op.like);
      const want = String(op.like.table);
      const t = want.includes('#') ? src.tables().find((x) => x.key === want) : src.tables().find((x) => x.ref === want);
      if (!t) throw fail('NO_TABLE', `본보기 표가 원본에 없습니다: ${want}(원본의 표 문단 주소 's0/p13' 또는 표 열쇠 's0/p13#t0')`);
      const before = doc.sections[si].bodyParas.length;
      const key = insertTableLikeExternal(doc, si, pi, src, t.key, op.rows, { headerRows: op.header_rows ?? 1, caption: op.caption || '' });
      // [hwpx-cowork] 2026-12-04 실제로 만들어진 본보기 표에서 병합·후속 고치기의 범위를 검사한다.
      if (op.edits) doc.editTable(key, op.edits);
      rebuild(doc);
      const count = doc.sections[si].bodyParas.length - before;
      move((s, i) => (s === si && i > pi ? [s, i + count] : [s, i]));
      placed(op, si, pi + 1, pi + count);
      const final = op.edits && doc.tables().find(table => table.key === key);
      reports.set(op, { table: key, like: t.key, rows: final?.rows ?? op.rows.length, cols: final?.cols ?? Math.max(...op.rows.map((r) => r.length)), after: op.after });
      continue;
    }
    if (op.op === 'split_section') {
      const [, sn, pn] = /^s(\d+)\/p(\d+)$/.exec(op.before_ref) || [], si = Number(sn), pi = Number(pn), sec = doc.sections[si];
      if (!sec || !sec.bodyParas[pi] || pi < 1) throw fail('PAGE_LAYOUT', '구역 나눔 위치가 본문 문단 범위 밖입니다.');
      if (sec.bodyParas.some(p => p.members?.length > 1)) throw fail('PAGE_LAYOUT', '문단 나눔 변경을 먼저 정리하세요.');
      const props = elements(sec.xml, 'hp:secPr');
      if (props.length !== 1) throw fail('PAGE_LAYOUT', '구역 나눔 정의를 먼저 정리하세요.');
      const open = sec.xml.slice(0, sec.xml.indexOf('>', sec.xml.indexOf('<hs:sec')) + 1), tail = '</hs:sec>', cut = sec.bodyParas[pi].start;
      const left = new Section(sec.xml.slice(0, cut) + tail, si), right = new Section(open + sec.xml.slice(cut), si + 1);
      firstRunInsert(right, props[0].xml + '<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>');
      doc.sections.splice(si, 1, left, right); rebuild(doc);
      move((s,i) => s > si ? [s+1,i] : s === si && i >= pi ? [s+1,i-pi] : [s,i]);
      translate = false;   // [hwpx-cowork] 2026-12-03 뒤 넣기 op 의 after 는 이 op 뒤 문서 주소(trailing)
      continue;
    }
    const sec = doc.sections[op.section];
    if (!sec) throw fail('NO_SECTION', `구역이 없습니다: ${op.section}`);
    if (op.op === 'merge_section') {
      const si = op.section, next = doc.sections[si + 1], offset = sec.bodyParas.length;
      if (!next) throw fail('PAGE_LAYOUT', '합칠 다음 구역이 없습니다.');
      // Reuse field-ID collision handling in the document engine, retaining other boundaries.
      clearControls(next, 'header'); clearControls(next, 'footer'); clearControls(next, 'pageNum');
      const nextPr = elements(next.xml, 'hp:secPr')[0];
      if (!nextPr) throw fail('PAGE_LAYOUT', '합칠 구역 정의가 없습니다.');
      next.load(removeElements(next.xml, 'hp:secPr').replace(/<hp:ctrl>\s*<hp:colPr\b[^>]*\/>\s*<\/hp:ctrl>/g, ''));
      const sizes = doc.sectionSizes(), starts = []; let at = 0;
      sizes.forEach((n,s) => { if (s && s !== si+1) starts.push(at); at += n; });
      doc.flattenSections(); doc.splitSectionsAt(starts); rebuild(doc);
      move((s,i) => s === si+1 ? [si,offset+i] : s > si+1 ? [s-1,i] : [s,i]);
      translate = false;
      continue;
    }
    if (op.op === 'paper') updateSecPr(sec, xml => {
      xml = attrPatch(xml, 'hp:pagePr', { width: op.width_mm == null ? undefined : units(op.width_mm), height: op.height_mm == null ? undefined : units(op.height_mm), landscape: op.orientation == null ? undefined : op.orientation === 'landscape' ? 'NARROWLY' : 'WIDELY' });
      if (op.margins) xml = attrPatch(xml, 'hp:margin', Object.fromEntries(Object.entries(op.margins).map(([k,v]) => [k, units(v)])));
      const page = elements(xml, 'hp:pagePr')[0]?.attrs, margin = elements(xml, 'hp:margin')[0]?.attrs;
      let w = Number(page.width), h = Number(page.height);
      if (page.landscape === 'NARROWLY') [w,h] = [h,w];
      if (Number(margin.left)+Number(margin.right)+Number(margin.gutter) >= w || Number(margin.top)+Number(margin.bottom) >= h) throw fail('PAGE_LAYOUT', '여백이 용지 크기보다 큽니다.');
      return xml;
    });
    else if (op.op === 'section') {
      const change = outlineShapeIDRef => updateSecPr(sec, xml => {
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
          if (!from) throw fail('NO_SECTION', `예시 구역이 없습니다: ${ref.section}`);
          return fn(source, from);
        };
        formattingTransaction(doc, () => {
          if (op.page_parts_from) withSource(op.page_parts_from, (source, from) => pagePartsFrom(doc, sec, source, from, op.page_parts_from));
          const outlineId = op.outline_from ? withSource(op.outline_from, (source, from) => sectionOutlineFrom(doc, source, from)) : null;
          change(outlineId);
        }, { assets: true });
        const items = [op.outline_from && '개요 번호', op.page_parts_from && '머리말·꼬리말·바탕쪽'].filter(Boolean);
        notes.set(op, `구역 ${op.section + 1} 예시 서식 가져오기(${items.join(' · ')})`);
      } else change(null);
    }
    else if (op.op === 'header' || op.op === 'footer') {
      const apply = op.apply_to || 'BOTH';
      clearControls(sec, op.op, e => op.clear && !op.apply_to || !op.clear && apply === 'BOTH' || e.attrs.applyPageType === apply);
      if (!op.clear) {
        if (op.text == null) throw fail('PAGE_LAYOUT', '머리말·꼬리말 text 또는 clear가 필요합니다.');
        const ids = doc.sections.flatMap(s => [...s.xml.matchAll(/\bid="(\d+)"/g)].map(m => Number(m[1]))), id = Math.max(0,...ids) + 1;
        firstRunInsert(sec, `<hp:ctrl><hp:${op.op} id="${id}" applyPageType="${apply}">${subList(paragraph(doc, op.text, op.style))}</hp:${op.op}></hp:ctrl>`);
      }
    } else if (op.op === 'page_number') {
      const previous = elements(sec.xml, 'hp:pageNum')[0]?.attrs || {};
      clearControls(sec, 'pageNum');
      if (!op.clear && op.position !== 'NONE') firstRunInsert(sec, `<hp:ctrl><hp:pageNum pos="${escapeAttr(op.position || previous.pos || 'BOTTOM_CENTER')}" formatType="${escapeAttr(op.format || previous.formatType || 'DIGIT')}" sideChar="${escapeAttr(op.side_char ?? previous.sideChar ?? '')}"/></hp:ctrl>`);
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
  }
  // 서식은 문단을 옮기지 않는다. 머리말·꼬리말 안의 XML이 바뀌어도 주소는 그대로이고 바탕쪽 파일도 정리할 이유가 없다.
  const formatLabel = op => {
    if (op.op === 'styles') return notes.get(op);
    const n = notes.get(op);
    const what = [n.style ? `스타일 「${n.style}」` : '', n.char ? '글자 모양' : '', n.paragraph ? '문단 모양' : ''].filter(Boolean).join('·');
    return `서식 ${n.total.toLocaleString('ko-KR')}곳: ${what}`;
  };
  if (onlyStyles) return { mapping, refMapping: doc.sections.flatMap(s => s.paras.filter(p => p.body == null).map(p => ({ old: p.ref, to: p.ref }))), reports: [], labels: ops.map(formatLabel) };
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
    index: ops.indexOf(b.op), refs: Array.from({ length: b.last - b.first + 1 }, (_, k) => `s${b.si}/p${b.first + k}`),
  }));
  return { mapping, refMapping, inserted: insertions.flatMap(b => b.refs), insertions, reports: ops.filter(op => reports.has(op)).map(op => reports.get(op)), labels: ops.map(op => {
    if (op.op === 'objects_to_body') return structureLabel(reports.get(op));
    if (op.op === 'skeleton') { const r = reports.get(op) || {}; return `뼈대 넣기(${op.after} 뒤): 「${op.name}」 문단 ${r.paragraphs ?? 0}개${r.tables ? ` · 표 ${r.tables}개` : ''}${r.figures ? ` · 그림 ${r.figures}개` : ''}${r.charts ? ` · 차트 ${r.charts}개` : ''}${r.edited?.length ? ` · 표 고치기 ${r.edited.length}` : ''}${r.coded?.length ? ` · 조판 부호 ${r.coded.length}` : ''}`; }
    if (op.op === 'table_like') { const r = reports.get(op) || {}; return `표 넣기(${op.after} 뒤, 예시 표 ${r.like} 모양): ${r.rows}×${r.cols}`; }
    if (op.op === 'insert_document') { const r = reports.get(op) || {}; return `문서 끼워 넣기(${op.after} 뒤): 문단 ${r.paragraphs ?? 0}개${r.tables ? ` · 표 ${r.tables}개` : ''}${r.figures ? ` · 그림 ${r.figures}개` : ''}${r.charts ? ` · 차트 ${r.charts}개` : ''}${r.first ? ` — 「${r.first}」` : ''}`; }
    if (op.op === 'styles' || op.op === 'restyle') return formatLabel(op);
    if (op.op === 'figure_edit' || op.op === 'code' || op.outline_from || op.page_parts_from) return notes.get(op);
    if (op.op === 'insert_coded') { const n = op.paragraphs.reduce((k, x) => k + (x.codes?.length || 0), 0); return `문단 넣기(${op.after} 뒤): 문단 ${op.paragraphs.length}개 · 조판 부호 ${n}개 — 「${String(op.paragraphs[0]?.text ?? op.paragraphs[0]?.runs?.map((r) => r.text).join('') ?? '').slice(0, 30)}」`; }
    const name = ({ paper:'용지·여백', section:'구역 설정', split_section:'구역 나누기', merge_section:'구역 합치기', header:'머리말', footer:'꼬리말', page_number:'쪽 번호', master_page:'바탕쪽' })[op.op];
    if (op.op === 'split_section') return `${op.before_ref} 앞에서 구역 나누기`;
    const extra = op.clear ? '삭제' : [op.orientation === 'landscape' ? '가로' : op.orientation === 'portrait' ? '세로' : '', op.width_mm ? `${op.width_mm}×${op.height_mm || '기존'}mm` : '', op.margins ? Object.entries(op.margins).map(([k,v]) => `${({left:'왼쪽',right:'오른쪽',top:'위',bottom:'아래',header:'머리말',footer:'꼬리말',gutter:'제본'})[k]} ${v}mm`).join(' · ') : '', op.text?.slice(0,40), op.position, op.start != null ? `${op.start}부터` : '', op.attachment_id ? '배경 그림' : ''].filter(Boolean).join(' · ');
    return `구역 ${op.section+1} ${name}${extra ? ': '+extra : ''}`;
  }) };
}
