// [hwpx-cowork] XML 뼈대(2026-12-04 사용자 지시 — 기관 서식 skill): "XML 뼈대를 끼워 넣고 AI 는 그 뼈대가 만든 표를 필요하면 후속 작업으로 고쳐 적용한다.
// 뼈대에 서식은 반드시 빼야 하는 것은 아니다(판단은 AI). 다만 새 번호로 시작처럼 반복해 문서를 만들 때 매번 들어가면 안 되는 조판 부호는 skill 의 뼈대 XML 에 없어야 한다."
// 뼈대 = 예시(가린 사본)의 본문 문단 범위를 떼어 낸 독립 HWPX(engine/agency/snippet.js extractSnippet) − 한 번만 쓰는 조판 부호.
// 쓸 때는 server 가 그 HWPX 를 insertDocumentAfter 로 끼운다(engine/page-layout.js 의 skeleton op — 글은 fill 로 AI 가 바꾼다).
import { applyFill, clearSlotMarks, extractSnippetDoc } from './snippet.js';
import { containerFromBytesSync, docBytesSync } from '../toc.js';
import { paragraphCodeList, controlRemovalSpans, controlChildren } from '../codes.js';
import { Section } from '../section.js';
import { applyEdits, HwpxDoc } from '../doc.js';
import { attr } from '../xmlscan.js';
import { EngineError, someOf, withWhere } from '../errors.js';
import { agencyFieldSlot, isAgencyFieldSlot } from './field-slots.js';

// [hwpx-cowork] 2026-12-04 원본 문서의 차례·참조 대상·개인 정보에 묶인 필드도 표지만 뺀다. 사용자가 채울 보이는 글은 남긴다.
const REPEAT_KINDS = new Set(['new_number', 'page_number', 'page_hiding', 'page_start', 'header', 'footer', 'bookmark']);
const SOURCE_FIELDS = new Set(['TABLEOFCONTENTS', 'CROSSREF', 'PATH', 'USER_INFO', 'PRIVATE_INFO', 'MAILMERGE', 'SUMMERY', 'DOC_DATE']);

/** hp:ctrl의 직계 자식만 고른다. 공유 포장 안에서 남을 부호, 다른 문단의 필드 끝, 없어진 머리말 안 문단을 구별한다. */
export function stripSkeletonSection(sec) {
  const fields = new Set(), selected = new Set(), found = [];
  for (const p of sec.paras) {
    for (const e of paragraphCodeList(null, sec, p)) {
      // [hwpx-cowork] 2026-12-04 원본 책갈피·차례 문단 ID로 돌아가는 내부 링크도 떼고 표시 글은 남긴다.
      const localLink = e.kind === 'hyperlink' && (/^\??#/.test(e.props.url) || /<hp:stringParam\b[^>]*\bname="Command"[^>]*>\??#/.test(e.xml));
      if (!REPEAT_KINDS.has(e.kind) && !localLink && !(e.kind === 'field' && SOURCE_FIELDS.has(e.props.type))) continue;
      selected.add(e.a.innerStart);
      if (e.fieldId != null) fields.add(e.fieldId);
      // [hwpx-cowork] 2026-12-04 code의 점 책갈피는 한/글 BOOKMARK 필드의 범위를 재현할 수 없다.
      let spec = e.kind === 'field' || localLink || e.range ? null : { kind: e.kind, ...e.props };
      if (e.kind === 'header' || e.kind === 'footer') {
        // 본문이 복합 개체인 머리말은 글뿐인 복원 예로 안내하지 않는다.
        const children = p.children.filter(c => c.start >= e.a.innerStart && c.end <= e.a.elementEnd);
        spec = children.some(c => c.anchors.length || c.children.length) ? null : { ...spec, text: e.text };
      }
      found.push({ p, e, spec });
    }
  }
  const edits = controlRemovalSpans(sec, a => selected.has(a.innerStart) || (a.inner === 'hp:fieldEnd' && fields.has(a.innerAttrs.get('beginIDRef'))));
  if (!edits.length) return [];
  // [hwpx-cowork] 2026-12-04 머리말이 빠지면 뒤 표 칸의 /n 번호가 당겨진다. 남은 문단을 XML 시작 위치로 다시 찾아 복원 주소를 기록한다.
  const retained = new Map();
  let i = 0, removed = 0;
  for (const p of sec.paras) {
    while (i < edits.length && edits[i].end <= p.start) { removed += edits[i].end - edits[i].start; i++; }
    if (!edits[i] || p.start < edits[i].start) retained.set(p, p.start - removed);
  }
  sec.load(applyEdits(sec.xml, edits));
  const refs = new Map(sec.paras.map(p => [p.start, p.ref]));
  return found.flatMap(({ p, e, spec }) => {
    const at = refs.get(retained.get(p));
    return at ? [{ kind: e.kind, label: e.label, at, ...(spec ? { spec } : {}) }] : [];
  });
}

/** 구역 XML 또는 부호 조각에서 반복 부호를 제거한다. */
export function stripRepeatCodes(xml) {
  const fragment = !/<hs:sec\b/.test(xml);
  const head = fragment ? '<hs:sec><hp:p><hp:run>' : '', tail = fragment ? '</hp:run></hp:p></hs:sec>' : '';
  const sec = new Section(head + xml + tail, 0);
  const stripped = stripSkeletonSection(sec);
  return { xml: sec.xml.slice(head.length, sec.xml.length - tail.length), stripped };
}

/** 뼈대 문서의 보이는 글 조각(fill 의 find 로 쓰라고 SKILL.md 에 싣는다 — 가린 사본의 글) */
export function skeletonTexts(doc, { max = 28, maxChars = 40 } = {}) {
  const out = [];
  for (const sec of doc.sections) {
    for (const p of sec.paras) {
      if (p.hidden || p.alt || !p.chars?.length) continue;
      const text = Section.text(p, 'final').trim();
      if (!text || out.includes(text)) continue;
      // [hwpx-cowork] 2026-12-04 안내한 글 조각은 그대로 find에 쓸 수 있어야 한다. 생략 표시는 원문에 없는 글자다.
      const part = [...text].slice(0, maxChars).join('');
      if (!out.includes(part)) out.push(part);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/**
 * 예시(가린 사본) doc 의 본문 범위 [from, to] → 뼈대 { bytes, report, stripped, texts }.
 * 뼈대 HWPX 의 첫 문단은 쪽 설정만 남은 빈 구역 정의 문단(넣지 않는다)이고 범위의 문단은 s0/p1… 부터다(표 열쇠도 그 주소).
 */
/**
 * [hwpx-cowork] 2026-12-04 구역 첫 줄(조판 부호 줄 — 구역 정의·단 정의·쪽 번호만 든 빈 문단)이 예시에서 따로 줄을 차지하면(공문서 머리: 줄 간격 0%)
 * 그 다음 문단에서 시작한 뼈대도 그 줄부터 잡는다 — 넣을 때 그 줄의 문단 모양이 새 문서 첫 줄로 간다(빼면 새 문서의 160·180% 첫 줄 아래로 머리 표가 밀린다).
 * → 고친 from(그대로면 같은 값)
 */
export function leadFrom(doc, from) {
  const m = /^s(\d+)\/p1$/.exec(String(from || ''));
  const sec = m && doc.sections[Number(m[1])];
  const p0 = sec?.bodyParas[0];
  if (!p0 || !p0.anchors.some(a => a.name === 'hp:secPr') || p0.chars?.length || p0.children?.length) return from;
  const x = sec.xml.slice(p0.start, p0.end);
  if (/<hp:(tbl|pic|rect|line|ellipse|arc|polygon|curve|connectLine|container|equation|ole|textart)\b/.test(x)) return from;
  return `s${m[1]}/p0`;
}

function markSkeletonSlots(doc, slots, from, to) {
  if (!slots.length) return null;
  const range = /^s(\d+)\/p(\d+)$/u;
  const first = range.exec(from), last = range.exec(to);
  if (!first || !last || first[1] !== last[1]) return null;
  const sec = doc.sections[Number(first[1])];
  if (!sec) return null;
  const inScope = p => {
    while (p.parent) {
      if (p.container === 'hp:header' || p.container === 'hp:footer') return false;
      p = p.parent;
    }
    return p.body >= Number(first[2]) && p.body <= Number(last[2]);
  };
  let marker = 'coworkSkeletonSlot';
  while (sec.xml.includes(marker)) marker += '_';
  const marks = [], bindings = [], origins = [];
  for (const slot of slots) {
    if (typeof slot?.at !== 'string' || !slot.name || !slot.at.startsWith(`s${sec.index}/`)) continue;
    let pos;
    // [hwpx-cowork] 2026-12-11 오류 자리: 어느 등록 자리(이름·예시 주소)인지 — 안쪽(누름틀 찾기·문단 찾기) 오류에도 붙인다
    const slotAt = `slots 「${slot.name}」(${slot.at})`;
    if (isAgencyFieldSlot(slot.at)) {
      let target;
      try { target = agencyFieldSlot(doc, slot.at); } catch (e) { throw withWhere(e, slotAt); }
      const selected = target.paragraphs.filter(inScope).length;
      if (!selected) continue;
      if (selected !== target.paragraphs.length) throw new EngineError('FIELD_SCOPE', `${slotAt}: ${slot.at}부터 ${target.paragraphs.at(-1).ref}까지 누름틀 전체를 뼈대(${from}..${to})에 포함하세요`);
      pos = target.begin.innerStart + '<hp:fieldBegin'.length;
    } else {
      let p;
      try { ({ p } = doc.resolve(slot.at)); } catch (e) { throw withWhere(e, slotAt); }
      if (!inScope(p)) continue;
      pos = sec.tokens[p.openTok].attrStart;
    }
    const id = String(bindings.length);
    bindings.push(slot.name);
    origins.push(slot.at);
    marks.push({ pos, insert: ` ${marker}="${id}"` });
  }
  if (!marks.length) return null;
  const copy = new doc.constructor(containerFromBytesSync(docBytesSync(doc)));
  copy.sections[sec.index].load(applyEdits(sec.xml, marks));
  return { copy, marker, bindings, origins };
}

function readSkeletonSlots(sk, marked) {
  if (!marked) return [];
  const sec = sk.sections[0], { marker, bindings, origins = [] } = marked;
  const found = new Map();
  const where = id => `「${bindings[id]}」(예시 ${origins[id] ?? '?'})`;
  const add = (id, at) => {
    if (id == null) return;
    // [hwpx-cowork] 2026-12-11 오류에 어느 자리가 어디 어디에 잡혔는지 싣는다(AI 가 자리를 하나씩 빼 보며 찾지 않게)
    if (found.has(id)) throw new EngineError('BAD_SLOT', `뼈대에서 등록 자리 ${where(id)}이 두 곳(뼈대 ${found.get(id)} · ${at})에 잡혔습니다 — 그 자리를 slots 에서 빼거나 다른 문단으로 옮기세요`);
    found.set(id, at);
  };
  const lead = sec.bodyParas[0];
  for (const p of sec.paras) {
    // [hwpx-cowork] 2026-12-11 뼈대 첫 문단은 넣지 않는 구역 정의 문단이다 — 예시 구역 첫 문단(s?/p0)의 문단 머리를 물려받아 자리 표시도
    // 함께 따라오므로(같은 자리가 s0/p0·s0/p1 두 곳에 잡혀 skill_save 가 BAD_SLOT 으로 막혔다) 그 문단의 문단 자리 표시는 세지 않는다.
    if (p !== lead) add(attr(sec.xml, sec.tokens[p.openTok], marker), p.ref);
    for (const entry of paragraphCodeList(sk, sec, p)) add(entry.a.innerAttrs?.get(marker), `${p.ref}#c${entry.k}`);
  }
  const slots = bindings.map((name, index) => {
    const at = found.get(String(index));
    if (!at) throw new EngineError('BAD_SLOT', `뼈대에서 등록 자리 ${where(index)}의 주소를 찾지 못했습니다 — 그 주소가 이 뼈대의 범위 안 문단·누름틀인지 보세요`);
    return { name, at };
  });
  sec.load(sec.xml.replace(new RegExp(` ${marker}="\\d+"`, 'gu'), ''));
  return slots;
}

export function buildSkeleton(doc, { from, to = null, slots = [] } = {}) {
  // [hwpx-cowork] 2026-12-04 어느 원본 구역이든 뼈대에서는 s0/p1부터 같은 주소를 쓴다.
  const lead = leadFrom(doc, from);
  if (lead !== from) { to = to || from; from = lead; }
  // 첫 줄을 품은 뼈대면 그 줄 간격을 SKILL.md 에 적는다(사람·AI 가 '문서 맨 앞' 뼈대임을 알게)
  const m0 = /^s(\d+)\/p0$/.exec(from);
  let leadLine = null;
  if (m0 && leadFrom(doc, `s${m0[1]}/p1`) === from) {
    const sec = doc.sections[Number(m0[1])];
    const pp = /paraPrIDRef="(\d+)"/.exec(sec.xml.slice(sec.bodyParas[0].start, sec.bodyParas[0].end))?.[1];
    const ls = /<hh:lineSpacing\b[^>]*\btype="([^"]+)"[^>]*\bvalue="([^"]+)"/.exec(doc.header.block('paraPr', pp) || '');
    leadLine = ls ? (ls[1] === 'PERCENT' ? `${ls[2]}%` : `${ls[1]} ${ls[2]}`) : '?';
  }
  const marked = markSkeletonSlots(doc, slots, from, to || from);
  const snippet = extractSnippetDoc(marked?.copy ?? doc, { from, to: to || from, skeleton: true });
  const sk = snippet.doc;
  // [hwpx-cowork] 2026-12-04 빼기 전에 자리(뼈대 안 문단 주소)와 값(op 꼴)을 재 둔다 — 쓰는 AI 가 같은 자리에 다시 넣으려면 skeleton 의 codes 로(첫 문단 = 구역 정의는 넣지 않으므로 뺀다)
  const bins = new Set([...sk.sections[0].xml.matchAll(/\bbinaryItemIDRef="([^"]+)"/g)].map(m => m[1]));
  const stripped = stripSkeletonSection(sk.sections[0]);
  const projected = readSkeletonSlots(sk, marked);
  // 머리말을 빼면서 거기서만 쓰던 그림도 묶음에서 거둔다.
  let pruned = 0;
  for (const id of bins) if (sk.removeUnusedBinary(id)) pruned++;
  const bytes = Buffer.from(docBytesSync(sk));
  return { bytes, report: { ...snippet.report, tables: sk.tables().length, pictures: sk.figures().length, binaries: snippet.report.binaries - pruned, pruned: snippet.report.pruned + pruned, bytes: bytes.length }, stripped, texts: skeletonTexts(sk), slots: projected, ...(leadLine ? { lead: leadLine } : {}) };
}

export function recoverSkeletonSlots(exampleBytes, skeletonBytes, { from, to }, slots) {
  if (!exampleBytes || !slots.length) return [];
  try {
    const load = bytes => new HwpxDoc(containerFromBytesSync(bytes));
    const rebuilt = buildSkeleton(load(exampleBytes), { from, to, slots });
    if (!rebuilt.slots.length) return [];
    const saved = load(skeletonBytes), checked = load(rebuilt.bytes);
    if (saved.sections.length !== checked.sections.length || !saved.sections.every((sec, i) => sec.xml === checked.sections[i].xml)) return [];
    return rebuilt.slots;
  } catch {
    return [];
  }
}

/** 뼈대 안 표 열쇠('s0/p2#t0' — 뼈대 HWPX 의 주소) → 넣은 문서의 열쇠(넣은 첫 문단 = 문서 s{si}/p{first}) */
export function skeletonKeyIn(key, si, first, firstChildren = 0) {
  const m = /^s0\/p(\d+)(.*)$/.exec(String(key));
  if (!m || Number(m[1]) < 1) return null;
  // [hwpx-cowork] 2026-12-04 빈 문단을 채울 때도 기존 머리말·메모의 안 문단은 앞에 남는다.
  const tail = Number(m[1]) === 1 && firstChildren ? m[2].replace(/^\/n(\d+)/, (_, n) => '/n' + (Number(n) + firstChildren)) : m[2];
  return `s${si}/p${first + Number(m[1]) - 1}${tail}`;
}

// [hwpx-cowork] 2026-12-04 모든 열쇠는 뼈대 원본 기준이다. 분리된 사본에서 표를 고치며 추적한 문단·표만 호출자에게 돌려준다.
// 임시 속성은 사본에서만 사용하며 import 전에 모두 거둔다. 같은 모양·글의 빈 칸도 서로 구별된다.
/**
 * [hwpx-cowork] 2026-12-11 fill 로 글이 모두 없어진 줄(had = fill 앞에 글이 있던 문단 주소) → { left:[주소], removed:n }.
 * drop 이면 그 줄을 지운다 — 같은 칸(subList)에 다른 문단이 남고, 개체·조판 부호·뼈대 표지(marker)가 없는 줄만(나머지는 left 로 알린다)
 */
// [hwpx-cowork] 2026-12-19 L10 내보냄 — insert_document 의 drop_emptied_lines 도 같은 규칙(engine/page-layout.js emptiedInSnippet)
export function emptiedLines(sec, had, { drop = false, marker = null } = {}) {
  const gone = sec.paras.filter(p => had.has(p.ref) && !p.chars.some(c => !c.del && String(c.ch).trim()));
  if (!gone.length) return { left: [], removed: 0 };
  const xml = sec.xml;
  const listOf = p => {   // 그 문단이 바로 든 칸(subList) 시작 — 사이에 닫힌 다른 subList 가 있으면 모른다(null)
    if (p.nested == null) return 'body';   // nested·body 는 차례 번호(0 도 있다)
    const open = xml.lastIndexOf('<hp:subList', p.start);
    return open >= 0 && !xml.slice(open, p.start).includes('</hp:subList>') ? open : null;
  };
  const cut = new Set();
  if (drop) {
    const count = new Map();
    for (const p of sec.paras) { const k = listOf(p); if (k != null) count.set(k, (count.get(k) || 0) + 1); }
    for (const p of gone) {
      const k = listOf(p);
      const plain = !p.children.length && !p.anchors.length && (!marker || !xml.slice(p.start, xml.indexOf('>', p.start)).includes(marker));
      if (k == null || !plain || (k === 'body' && p.ref === 's0/p0') || (count.get(k) || 0) < 2) continue;
      cut.add(p); count.set(k, count.get(k) - 1);
    }
    if (cut.size) {
      let next = xml;
      for (const p of [...cut].sort((a, b) => b.start - a.start)) next = next.slice(0, p.start) + next.slice(p.end);
      sec.load(next);
      // 남은 빈 줄의 주소는 지운 뒤 주소로(앞에서 지운 줄만큼 당겨진 시작 자리로 찾는다)
      const shift = s => s - [...cut].filter(c => c.end <= s).reduce((n, c) => n + (c.end - c.start), 0);
      const byStart = new Map(sec.paras.map(q => [q.start, q.ref]));
      return { left: gone.filter(p => !cut.has(p)).map(p => byStart.get(shift(p.start)) ?? p.ref), removed: cut.size };
    }
  }
  return { left: gone.filter(p => !cut.has(p)).map(p => p.ref), removed: cut.size };
}

// [hwpx-cowork] 2026-12-11 beforeFill(paragraphMarker): fill 의 op 항목을 반영하는 갈고리(engine/page-layout.js — engine/agency/fill-ops.js runFillOps).
// 글 바꾸기 앞, edits·codes 의 대상 표지를 단 뒤에 부른다(op 가 문단을 늘리고 지워도 표지가 대상을 따라간다). notes = 같은 글 여러 곳 알림(applyFill)
export function prepareSkeleton(source, op, { beforeFill = null, notes = null } = {}) {
  const fail = msg => new EngineError('SKELETON', msg);
  const content = source.sections.filter(s => s.bodyParas.length > 1);
  if (content.length !== 1) throw fail(`뼈대에는 본문 범위 한 곳이 필요합니다(본문이 있는 구역 ${content.length}곳)`);
  if (source.sections.length > 1) source.rebuildSections(content); // 앞 판의 다른 빈 구역을 정리한다.
  const sec = source.sections[0], first = sec.bodyParas[0];
  if (!first.anchors.some(a => a.name === 'hp:secPr') || first.chars.length || first.children.length ||
      [...controlChildren(sec, first)].some(a => a.name !== 'hp:secPr' && a.inner !== 'hp:colPr') ||
      sec.bodyParas.slice(1).some(p => p.anchors.some(a => a.name === 'hp:secPr'))) {
    // [hwpx-cowork] 2026-12-11 오류 자리: 어느 문단이 어긋나는지
    const extra = sec.bodyParas.slice(1).filter(p => p.anchors.some(a => a.name === 'hp:secPr')).map(p => p.ref);
    const why = !first.anchors.some(a => a.name === 'hp:secPr') ? 's0/p0 에 구역 설정이 없음' : first.chars.length || first.children.length ? 's0/p0 에 글·개체가 있음'
      : [...controlChildren(sec, first)].some(a => a.name !== 'hp:secPr' && a.inner !== 'hp:colPr') ? 's0/p0 에 구역·단 설정 밖의 부호가 있음' : `구역 설정이 든 문단 ${someOf(extra, 5)}`;
    throw fail(`뼈대의 첫 문단에는 구역 설정만, 둘째 문단부터는 넣을 본문만 있어야 합니다(${why})`);
  }
  const lastRef = sec.bodyParas.at(-1).ref;
  const codes = (op.codes || []).map((c, k) => {
    if (!/^s0\/p[1-9]\d*(?:\/n\d+)*$/.test(c.at) || !sec.byRef(c.at)) throw fail(`codes[${k}]: 뼈대 안에 문단 ${c.at} 이 없습니다(뼈대 본문 문단 s0/p1..${lastRef} — s0/p0 은 구역 설정 문단이라 받지 않는다)`);
    return { ...c };
  });
  const emptied = { left: [], removed: 0 };
  // [hwpx-cowork] 2026-12-11 fill 의 op 가 있으면 원본의 반복 부호를 op 앞에 걷는다 — op 가 넣은 부호(insert 의 codes 책갈피 등)는 edit 처럼 남는다(뒤에서 걷으면 함께 지워졌다)
  let strippedEarly = null;
  const strip = () => strippedEarly ?? stripSkeletonSection(sec).length;
  const fill = paragraphMarker => {
    if (beforeFill) {
      strippedEarly = stripSkeletonSection(sec).length;
      beforeFill(paragraphMarker);
      if (source.sections[0] !== sec || source.sections.length !== 1) throw fail('fill 의 op 가 뼈대의 구역을 바꿨습니다 — 구역 나누기·합치기는 넣은 뒤 edit 의 op 로');
    }
    const slots = source.agencySlots;
    if (slots?.fields?.size || slots?.refs?.size) {
      if (!op.fill?.length) return clearSlotMarks(source, op.fill, { slots, paragraphMarker, notes });
      // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 등록한 자리가 있는 뼈대도 fill 로 글이 모두 없어진 줄을 알리고 drop_emptied_lines 로 지운다(예전: 자리 길이
      // 먼저 돌아가 emptied 가 늘 비었다). 자리 채우기는 문단을 가르거나 새로 만들 수 있어 주소로 기억하지 않고, 글이 있던 문단에 임시 표지를 달아 따라간다
      // (새로 생긴 문단은 표지가 없다 — 줄을 이어 만든 문단이 시작 문단의 태그를 베끼면 같은 번호가 여럿이라 첫 문단만 센다). 표지는 바로 걷는다
      let had = 'coworkHadText';
      while (sec.xml.includes(had)) had += '_';
      const withText = sec.paras.filter(p => p.chars.some(c => !c.del && String(c.ch).trim()));
      sec.load(applyEdits(sec.xml, withText.map((p, i) => ({ pos: sec.tokens[p.openTok].attrStart, insert: ` ${had}="${i + 1}"` }))));
      const seen = new Set(); const refs = new Set(); let names;
      try {
        names = clearSlotMarks(source, op.fill, { slots, paragraphMarker, notes });
        for (const p of sec.paras) { const id = attr(sec.xml, sec.tokens[p.openTok], had); if (id != null && !seen.has(id)) { seen.add(id); refs.add(p.ref); } }
      } finally { sec.load(sec.xml.replace(new RegExp(` ${had}="\\d+"`, 'gu'), '')); }   // 오류여도 임시 표지는 걷는다
      Object.assign(emptied, emptiedLines(sec, refs, { drop: op.drop_emptied_lines === true, marker: paragraphMarker }));
      return names;
    }
    if (op.fill?.length) {
      // [hwpx-cowork] 2026-12-11 fill 이 문단을 늘리면(with 의 줄바꿈) 뒤 문단 주소가 밀린다 — 글이 있던 문단은 fill 앞 차례로 기억해 늘린 수만큼 옮긴다
      const before = sec.paras.map(p => p.chars.some(c => !c.del && String(c.ch).trim()));
      const added = [];
      applyFill(source, op.fill, { added, notes });
      const shift = i => i + added.filter(x => x.sec === sec.index && x.index < i).reduce((n, x) => n + x.count, 0);
      const had = new Set(before.flatMap((y, i) => (y && sec.paras[shift(i)] ? [sec.paras[shift(i)].ref] : [])));
      Object.assign(emptied, emptiedLines(sec, had, { drop: op.drop_emptied_lines === true, marker: paragraphMarker }));
    }
    return [];
  };
  // [hwpx-cowork] 2026-12-04 이미 배포된 옛 첨부도 현재의 반복 부호 규칙을 따른다. 부호를 걷기 전 주소로 지정한 대상은 아래에서 표시해 둔다.
  if (!op.edits?.length && !codes.length) {
    const unfilled = fill();
    return { codes, edited: [], stripped: strip(), unfilled, emptied };
  }
  let marker = 'coworkSkeletonRef';
  while (sec.xml.includes(marker)) marker += '_';
  const marks = new Map();
  const mark = pos => {
    if (!marks.has(pos)) marks.set(pos, String(marks.size + 1));
    return marks.get(pos);
  };
  const tableIndex = () => source._tableIndex(sec).tables.filter(t => !t.hidden);
  const tables = tableIndex();
  const targets = (op.edits || []).map(({ table, ops }, k) => {
    const t = typeof table === 'number' ? tables[table] : tables.find(q => q.key === table);
    if (!t) throw fail(`edits[${k}]: 뼈대 안에 표 ${table} 이 없습니다(뼈대의 표 ${tables.length}개: ${someOf(tables.map(q => q.key), 8) || '없음'} — 번호로 주면 0..${tables.length - 1})`);
    return { id: mark(t.start + '<hp:tbl'.length), ops, table, k };
  });
  const paraIds = codes.map(c => mark(sec.tokens[sec.byRef(c.at).openTok].attrStart));
  sec.load(applyEdits(sec.xml, [...marks].map(([pos, id]) => ({ pos, insert: ` ${marker}="${id}"` }))));
  const unfilled = fill(marker);
  const stripped = strip();
  const liveTable = (id, t) => {
    const matches = tableIndex().filter(x => x.attrs.get(marker) === id);
    if (matches.length !== 1) throw fail(`edits[${t.k}](표 ${t.table}): 앞선 표 고치기로 대상 표가 없어졌거나 여러 개가 됐습니다(찾은 표 ${matches.length}개)`);
    return matches[0].key;
  };
  // [hwpx-cowork] 2026-12-11 오류 자리: 표 고치기 오류에 몇째 edits 의 어느 표인지 붙인다
  const edited = targets.map(t => { const key = liveTable(t.id, t); try { return { labels: source.editTable(key, t.ops).labels }; } catch (e) { throw withWhere(e, `edits[${t.k}] 표 ${t.table}`); } });
  edited.forEach((e, i) => { e.table = liveTable(targets[i].id, targets[i]); });
  codes.forEach((c, i) => {
    const matches = sec.paras.filter(p => attr(sec.xml, sec.tokens[p.openTok], marker)?.split(' ').includes(paraIds[i]));
    if (matches.length !== 1) throw fail(`codes[${i}]: 값 채우기와 표 고치기 뒤에 부호를 넣을 원래 문단 ${c.at} 을 찾을 수 없습니다(찾은 문단 ${matches.length}개)`);
    c.at = matches[0].ref;
  });
  sec.load(sec.xml.replace(new RegExp(` ${marker}="[0-9 ]+"`, 'gu'), ''));
  return { codes, edited, stripped, unfilled, emptied };
}

// [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔 = 예시에서 그 자리의 것인지(2차 작성 평가 18 — 「번호 제목 띠」 뼈대를 예시 첫 띠 문단(쪽 나눔 있음)에서 떠
// 넣은 띠 19개가 모두 새 쪽에서 시작했다. 예시의 같은 띠 20개 가운데 새 쪽에서 시작한 것은 13개 — 쪽 나눔은 띠의 꼴이 아니라 그 자리마다 작성자가 정한 것이다).
// 예시에서 뼈대 첫 문단과 같은 꼴(본문 문단 — 표를 품은 문단은 표 짜임, 글 문단은 스타일·문단 모양·글머리 꼴)인 문단을 세어 새 쪽에서 시작한 수를 돌려준다.
// 새 쪽 시작 = 그 문단의 쪽 나눔 · 구역 맨 앞(구역 정의만 든 첫 줄 다음 포함) · 바로 앞이 쪽 나눔 있는 빈 문단. 빈 문단·표 아닌 개체만 든 문단은 꼴로 세지 않는다(null).
const leadBreakMemo = new WeakMap();
const openTag = (sec, p) => sec.xml.slice(p.start, sec.xml.indexOf('>', p.start) + 1);
const pageBreakOf = (sec, p) => /\spageBreak="1"/.test(openTag(sec, p));
const leadOnly = (sec, p) => p === sec.bodyParas[0] && !Section.text(p, 'final').trim() && !/<hp:tbl\b/.test(sec.xml.slice(p.start, p.end));
function leadShape(sec, p) {
  const body = sec.xml.slice(p.start, p.end);
  const tbl = /<hp:tbl\b[^>]*>/.exec(body);
  if (tbl) {
    const a = (n) => new RegExp(`\\b${n}="([^"]*)"`).exec(tbl[0])?.[1] ?? '';
    const cells = [...body.slice(tbl.index).matchAll(/<hp:tc\b[^>]*\bborderFillIDRef="(\d+)"/g)].slice(0, 8).map((m) => m[1]).join(',');
    return `t|${a('rowCnt')}x${a('colCnt')}|${a('borderFillIDRef')}|${cells}`;
  }
  const text = Section.text(p, 'final').trim();
  if (!text) return null;
  const open = openTag(sec, p);
  const mark = text.slice(0, 2).replace(/\d+/gu, '#').replace(/[Ⅰ-Ⅻ]/gu, 'Ⅰ').replace(/[ⅰ-ⅻ]/gu, 'ⅰ').replace(/[①-⑳]/gu, '①').replace(/^[가-힣](?=[.)])/u, '가');
  return `p|${/styleIDRef="([^"]*)"/.exec(open)?.[1]}|${/paraPrIDRef="([^"]*)"/.exec(open)?.[1]}|${mark}`;
}
export function leadBreakEvidence(example, from) {
  const m = /^s(\d+)\/p(\d+)$/.exec(String(from || ''));
  if (!example?.sections || !m) return null;
  let memo = leadBreakMemo.get(example);
  if (!memo) leadBreakMemo.set(example, memo = new Map());
  if (memo.has(from)) return memo.get(from);
  let out = null;
  const S = example.sections[Number(m[1])], self = S?.bodyParas[Number(m[2])];
  const shape = self && !leadOnly(S, self) ? leadShape(S, self) : null;
  if (shape) {
    let instances = 0, breaks = 0; const refs = [];
    for (const sec of example.sections) {
      sec.bodyParas.forEach((p, i) => {
        if (leadShape(sec, p) !== shape) return;
        instances++; refs.push(p.ref);
        const prev = sec.bodyParas[i - 1];
        if (pageBreakOf(sec, p) || i === 0 || (i === 1 && leadOnly(sec, prev)) || (prev && pageBreakOf(sec, prev) && !Section.text(prev, 'final').trim() && !/<hp:tbl\b/.test(sec.xml.slice(prev.start, prev.end)))) { breaks++; refs[refs.length - 1] += '*'; }
      });
    }
    out = { instances, breaks, refs, shape };
  }
  memo.set(from, out);
  return out;
}
/** 뼈대 사본(s0/p0 = 구역 정의, s0/p1 = 첫 본문)의 첫 본문 쪽 나눔을 뺀다 — 뺐으면 true */
export function dropSkeletonLeadBreak(source) {
  const sec = source.sections[0], p = sec?.bodyParas[1];
  if (!p || !pageBreakOf(sec, p)) return false;
  const open = openTag(sec, p);
  sec.load(sec.xml.slice(0, p.start) + open.replace(/\spageBreak="1"/, ' pageBreak="0"') + sec.xml.slice(p.start + open.length));
  return true;
}
export const skeletonLeadBreaks = (source) => { const sec = source.sections[0], p = sec?.bodyParas[1]; return !!(p && pageBreakOf(sec, p)); };
