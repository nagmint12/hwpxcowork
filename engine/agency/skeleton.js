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
import { EngineError } from '../errors.js';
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
  const marks = [], bindings = [];
  for (const slot of slots) {
    if (typeof slot?.at !== 'string' || !slot.name || !slot.at.startsWith(`s${sec.index}/`)) continue;
    let pos;
    if (isAgencyFieldSlot(slot.at)) {
      const target = agencyFieldSlot(doc, slot.at);
      const selected = target.paragraphs.filter(inScope).length;
      if (!selected) continue;
      if (selected !== target.paragraphs.length) throw new EngineError('FIELD_SCOPE', `${slot.at}부터 ${target.paragraphs.at(-1).ref}까지 누름틀 전체를 뼈대에 포함하세요`);
      pos = target.begin.innerStart + '<hp:fieldBegin'.length;
    } else {
      const { p } = doc.resolve(slot.at);
      if (!inScope(p)) continue;
      pos = sec.tokens[p.openTok].attrStart;
    }
    const id = String(bindings.length);
    bindings.push(slot.name);
    marks.push({ pos, insert: ` ${marker}="${id}"` });
  }
  if (!marks.length) return null;
  const copy = new doc.constructor(containerFromBytesSync(docBytesSync(doc)));
  copy.sections[sec.index].load(applyEdits(sec.xml, marks));
  return { copy, marker, bindings };
}

function readSkeletonSlots(sk, marked) {
  if (!marked) return [];
  const sec = sk.sections[0], { marker, bindings } = marked;
  const found = new Map();
  const add = (id, at) => {
    if (id == null) return;
    if (found.has(id)) throw new EngineError('BAD_SLOT', '뼈대에서 같은 등록 자리의 주소가 여럿입니다');
    found.set(id, at);
  };
  for (const p of sec.paras) {
    add(attr(sec.xml, sec.tokens[p.openTok], marker), p.ref);
    for (const entry of paragraphCodeList(sk, sec, p)) add(entry.a.innerAttrs?.get(marker), `${p.ref}#c${entry.k}`);
  }
  const slots = bindings.map((name, index) => {
    const at = found.get(String(index));
    if (!at) throw new EngineError('BAD_SLOT', `뼈대에서 등록 자리 「${name}」의 주소를 찾지 못했습니다`);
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
export function prepareSkeleton(source, op) {
  const fail = msg => new EngineError('SKELETON', msg);
  const content = source.sections.filter(s => s.bodyParas.length > 1);
  if (content.length !== 1) throw fail('뼈대에는 본문 범위 한 곳이 필요합니다');
  if (source.sections.length > 1) source.rebuildSections(content); // 앞 판의 다른 빈 구역을 정리한다.
  const sec = source.sections[0], first = sec.bodyParas[0];
  if (!first.anchors.some(a => a.name === 'hp:secPr') || first.chars.length || first.children.length ||
      [...controlChildren(sec, first)].some(a => a.name !== 'hp:secPr' && a.inner !== 'hp:colPr') ||
      sec.bodyParas.slice(1).some(p => p.anchors.some(a => a.name === 'hp:secPr')))
    throw fail('뼈대의 첫 문단에는 구역 설정만, 둘째 문단부터는 넣을 본문만 있어야 합니다');
  const codes = (op.codes || []).map(c => {
    if (!/^s0\/p[1-9]\d*(?:\/n\d+)*$/.test(c.at) || !sec.byRef(c.at)) throw fail(`뼈대 안에 문단 ${c.at} 이 없습니다`);
    return { ...c };
  });
  const fill = paragraphMarker => {
    const slots = source.agencySlots;
    if (slots?.fields?.size || slots?.refs?.size) return clearSlotMarks(source, op.fill, { slots, paragraphMarker });
    if (op.fill?.length) applyFill(source, op.fill);
    return [];
  };
  // [hwpx-cowork] 2026-12-04 이미 배포된 옛 첨부도 현재의 반복 부호 규칙을 따른다. 부호를 걷기 전 주소로 지정한 대상은 아래에서 표시해 둔다.
  if (!op.edits?.length && !codes.length) {
    const unfilled = fill();
    return { codes, edited: [], stripped: stripSkeletonSection(sec).length, unfilled };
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
  const targets = (op.edits || []).map(({ table, ops }) => {
    const t = typeof table === 'number' ? tables[table] : tables.find(q => q.key === table);
    if (!t) throw fail(`뼈대 안에 표 ${table} 이 없습니다`);
    return { id: mark(t.start + '<hp:tbl'.length), ops };
  });
  const paraIds = codes.map(c => mark(sec.tokens[sec.byRef(c.at).openTok].attrStart));
  sec.load(applyEdits(sec.xml, [...marks].map(([pos, id]) => ({ pos, insert: ` ${marker}="${id}"` }))));
  const unfilled = fill(marker);
  const stripped = stripSkeletonSection(sec).length;
  const liveTable = id => {
    const matches = tableIndex().filter(t => t.attrs.get(marker) === id);
    if (matches.length !== 1) throw fail('앞선 표 고치기로 대상 표가 없어졌거나 여러 개가 됐습니다');
    return matches[0].key;
  };
  const edited = targets.map(t => ({ labels: source.editTable(liveTable(t.id), t.ops).labels }));
  edited.forEach((e, i) => { e.table = liveTable(targets[i].id); });
  codes.forEach((c, i) => {
    const matches = sec.paras.filter(p => attr(sec.xml, sec.tokens[p.openTok], marker)?.split(' ').includes(paraIds[i]));
    if (matches.length !== 1) throw fail(`값 채우기와 표 고치기 뒤에 부호를 넣을 원래 문단 ${c.at} 을 찾을 수 없습니다`);
    c.at = matches[0].ref;
  });
  sec.load(sec.xml.replace(new RegExp(` ${marker}="[0-9 ]+"`, 'gu'), ''));
  return { codes, edited, stripped, unfilled };
}
