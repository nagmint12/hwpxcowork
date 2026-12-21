import { resolveCode } from '../codes.js';
import { EngineError, quote } from '../errors.js';
import { fieldAt, fillFieldTracked } from '../fields.js';
import { formattingTransaction } from '../formatting.js';
import { Section } from '../section.js';
import { crossParagraphField, writeFieldParagraphs } from './field-span.js';

export const AGENCY_SLOT_AT = /^s\d+\/p\d+(?:\/n\d+)*(?:#c(?:0|[1-9]\d*))?$/u;
export const isAgencyFieldSlot = at => typeof at === 'string' && at.includes('#c') && AGENCY_SLOT_AT.test(at);
export const agencySlotMarkerName = text => /^\{\{([^{}<>]{1,30})\}\}$/u.exec(text)?.[1];
export const agencyFieldMarkerName = text => agencySlotMarkerName(text.replace(/\n+$/u, ''));

export function indexAgencySlots(items) {
  const slots = { names: new Set(), refs: new Map(), fields: new Map() };
  for (const slot of Array.isArray(items) ? items : []) {
    const name = typeof slot === 'string' ? slot : slot?.name;
    if (typeof name !== 'string' || !name) continue;
    if (isAgencyFieldSlot(slot?.at)) { slots.fields.set(slot.at, name); continue; }
    slots.names.add(name);
    if (typeof slot?.at === 'string' && AGENCY_SLOT_AT.test(slot.at)) slots.refs.set(slot.at, name);
  }
  return slots;
}

export function agencyFieldSlot(doc, at) {
  // [hwpx-cowork] 2026-12-11 오류 자리: 그 주소가 왜 쓸 수 없는 누름틀인지(무엇이 있는지) 함께
  const badSlot = (why) => new EngineError('BAD_SLOT', `${at}에서 시작과 끝을 확인할 수 있는 쓰기 가능한 누름틀 주소를 지정하세요${why ? `(${why})` : ''}`);
  let code;
  try { code = resolveCode(doc, at); }
  catch (error) {
    if (!['NO_PARAGRAPH', 'NO_CODE', 'BAD_ARGS'].includes(error?.code)) throw error;
    throw badSlot(error.message);
  }
  const { sec, p, entry } = code;
  if (entry.kind !== 'field' || entry.props.type !== 'CLICK_HERE' || !entry.fieldId) throw badSlot(`그 자리는 누름틀이 아니라 ${entry.kind === 'field' ? `필드 ${entry.props.type}` : entry.label || entry.kind}입니다`);
  if (at !== `${p.ref}#c${entry.k}`) throw badSlot(`그 누름틀의 주소는 ${p.ref}#c${entry.k}`);
  const field = fieldAt(doc, p.ref, entry.fieldId);
  if (!field?.editable) throw badSlot('고칠 수 없게 잠긴 누름틀입니다');
  if (entry.end && field.closed) return { at, sec, p, field, begin: entry.a, end: entry.end, paragraphs: [p] };
  const span = crossParagraphField(sec, p, entry.a, field.id);
  if (!span) throw badSlot('누름틀 끝을 찾지 못했거나 여러 문단에 걸친 누름틀 안에 다른 개체·필드가 있습니다');
  return { at, sec, p, begin: entry.a, end: span.end, paragraphs: span.paragraphs, field: { ...field, value: span.lines.join('\n') } };
}

export function agencySlotParagraphRefs(doc, slots) {
  const refs = new Set();
  for (const slot of slots) {
    if (!slot?.at) continue;
    if (isAgencyFieldSlot(slot.at)) for (const p of agencyFieldSlot(doc, slot.at).paragraphs) refs.add(p.ref);
    else refs.add(doc.resolve(slot.at).p.ref);
  }
  return refs;
}

export function fillAgencyFieldSlots(doc, edits, { keepParagraphs = false, paragraphMarker } = {}) {
  if (!edits.length) return 0;
  return formattingTransaction(doc, () => {
    if (doc.changes().length) throw new EngineError('OVERLAP', `누름틀을 채울 예시 사본의 변경 추적을 먼저 정리하세요(처리하지 않은 변경 ${doc.changes().length}개)`);
    const ordered = [...edits].sort((a, b) => b.sec.index - a.sec.index || b.begin.innerStart - a.begin.innerStart);
    for (let i = 1; i < ordered.length; i++) {
      const earlier = ordered[i], later = ordered[i - 1];
      if (earlier.sec === later.sec && earlier.end.elementEnd > later.begin.innerStart) throw new EngineError('BAD_SLOT', `등록한 누름틀의 내용 범위가 겹칩니다(${earlier.at} · ${later.at})`);
    }
    const header = doc.header.xml;
    let filled = 0;
    for (const edit of ordered) {
      const { at, sec, p, field, paragraphs, begin, end } = agencyFieldSlot(doc, edit.at);
      if (field.id !== edit.field.id) throw new EngineError('BAD_SLOT', `${at}의 누름틀 주소가 달라졌습니다`);
      const text = String(edit.with).replace(/\r\n?/gu, '\n');
      const expected = keepParagraphs ? text + '\n'.repeat(paragraphs.length - 1) : text;
      if (field.value === expected) continue;
      // [hwpx-cowork] 2026-12-19 L1 N1 — 자리 표시를 그대로 둔 채움(with = 누름틀의 첫 줄 글 그대로, 나머지 줄은 빈 줄)은 바꾸지 않는다: 예시 답변(문서 틀 — {find:'{{본문}}', with:'{{본문}}'})을
      // 그대로 냈더니 여러 문단에 걸친 누름틀의 빈 줄(역할 스타일을 입힌 틀 줄)이 한 문단으로 접혀 예시와 달랐다(샘플 07 — 본문 누름틀 9문단 → 3문단)
      { const lines = field.value.split('\n'); if (lines.length > 1 && text === lines[0] && lines.slice(1).every((l) => !l.trim())) continue; }
      if (paragraphs.length > 1 || text.includes('\n')) writeFieldParagraphs(sec, paragraphs, begin, end, text, { keepParagraphs, paragraphMarker });
      else {
        const { changeIds } = fillFieldTracked(doc, p.ref, field.id, text, { author: '기관 서식' });
        doc.resolveChanges(changeIds, 'accept');
      }
      if (agencyFieldSlot(doc, at).field.value !== expected) throw new EngineError('BAD_SLOT', `${at}의 누름틀을 채우지 못했습니다`);
      filled++;
    }
    doc.header.xml = header;
    return filled;
  });
}

export function planAgencyFieldFill(doc, fill, slots, inScope) {
  const names = new Set(slots.fields.values());
  const candidates = new Map(), protectedSpans = new Map(), selected = new Map();
  const ordinary = [], native = [], ordinaryIndex = [];
  const record = (name, target) => {
    if (!candidates.has(name)) candidates.set(name, []);
    candidates.get(name).push(target);
  };
  const scoped = ref => {
    const { sec, p } = doc.resolve(ref);
    return (!inScope || inScope(sec, p)) ? { sec, p } : null;
  };
  for (const [at, name] of slots.fields) {
    const target = agencyFieldSlot(doc, at);
    const { sec, p, field, paragraphs, begin, end } = target;
    const included = inScope ? paragraphs.filter(q => inScope(sec, q)).length : paragraphs.length;
    if (!included) continue;
    if (included !== paragraphs.length) throw new EngineError('FIELD_SCOPE', `${at}부터 ${paragraphs.at(-1).ref}까지 누름틀 전체를 범위에 포함하세요`);
    // [hwpx-cowork] 2026-12-19 고칠 길도(2차 작성 평가 01 — fill 의 replace find 「{{채용기관}} ｢{{공모 직위}}｣」 가 두 누름틀에 걸쳐 바꿔 자리 표시가 지워졌고, 이 글만 받은 AI 가 그 문단의 다른 바꾸기까지 걷어냈다)
    if (agencyFieldMarkerName(field.value) !== name) throw new EngineError('BAD_SLOT', `${at}의 누름틀에 등록한 자리 표시 {{${name}}} 가 없습니다(지금 글 ${quote(field.value)}) — fill 의 replace(find·whole)가 이 누름틀 안 글까지 바꾸면 이렇게 된다. 누름틀 자리는 글 바꾸기 항목 {find:'{{${name}}}', with:'…'} 로 자리마다 따로 채우고, replace 의 find 는 누름틀 밖 글만 고른다`);
    const last = paragraphs.at(-1);
    for (const q of paragraphs) {
      if (!protectedSpans.has(q.ref)) protectedSpans.set(q.ref, []);
      const stop = q === last ? q.chars.slice(0, end.pos).filter(c => !c.del).length : Section.visibleChars(q, 'final').length;
      protectedSpans.get(q.ref).push([q === p ? field.start : 0, stop]);
    }
    record(name, { ...target, order: begin.innerStart });
    native.push({ ...target, name });
  }
  for (const [at, name] of slots.refs) {
    if (!names.has(name)) continue;
    const target = scoped(at);
    if (target && agencySlotMarkerName(doc.text(at)) === name) record(name, { ...target, at, order: target.p.start });
  }
  for (const targets of candidates.values()) targets.sort((a, b) => a.sec.index - b.sec.index || a.order - b.order);
  for (const [k, item] of (fill || []).entries()) {
    if (item && typeof item === 'object' && typeof item.op === 'string') continue;   // [hwpx-cowork] 2026-12-11 fill 의 op 항목(engine/agency/fill-ops.js 가 먼저 반영)
    const name = item.at == null ? agencySlotMarkerName(String(item.find).trim()) : null;
    if (!names.has(name)) { ordinary.push(item); ordinaryIndex.push(k); continue; }
    const choices = candidates.get(name) || [];
    const target = item.occurrence == null ? choices.find(x => !selected.has(x.at)) : choices[Math.max(1, item.occurrence) - 1];
    // [hwpx-cowork] 2026-12-11 오류 자리: 몇째 fill 항목인지·범위 안 후보 수·이미 채운 자리
    if (!target || selected.has(target.at)) {
      const why = !choices.length ? '선택한 예시 범위에 그 자리가 없습니다' : target ? `${target.at} 은 앞 fill 항목이 이미 채웠습니다` : item.occurrence == null ? `범위 안 ${choices.length}곳을 앞 fill 항목이 모두 채웠습니다` : `occurrence ${item.occurrence} — 범위 안에는 ${choices.length}곳뿐입니다(1부터)`;
      throw Object.assign(new EngineError('FILL_NOT_FOUND', `fill[${k}]: 등록한 자리 「${name}」를 선택한 예시 범위에서 찾지 못했습니다(${why})`), { fillItem: item });
    }
    selected.set(target.at, item.with);
    if (!target.field) { ordinary.push({ at: target.at, find: item.find, with: item.with }); ordinaryIndex.push(k); }
  }
  return {
    ordinary, ordinaryIndex, protectedSpans,
    native: native.map(target => ({ ...target, with: selected.get(target.at) ?? '○○○' })),
    unfilled: native.filter(target => !selected.has(target.at)).map(target => target.name),
  };
}
