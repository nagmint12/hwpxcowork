import { z } from 'zod';
import { analyzeAgencyProfile, compareAgencyProfiles } from '../engine/agency/profile.js';
import { isDateFormat, observeDateSlot, renderAgencyDate } from '../engine/agency/date-format.js';
import { agencyFieldMarkerName, agencyFieldSlot, fillAgencyFieldSlots, isAgencyFieldSlot } from '../engine/agency/field-slots.js';
import { applyFill } from '../engine/agency/snippet.js';
import { defineRoleStyles, markRoleParagraphs } from '../engine/agency/style-from.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { ServiceError } from './service-error.js';
import { hwpToHwpxInEngine } from './toc-engine.js';

export const EXAMPLE_RESOURCE = 'agency/example.hwpx';
export const exampleResource = (n) => Number(n) <= 1 ? EXAMPLE_RESOURCE : `agency/example-${Number(n)}.hwpx`;

export function exampleNumber(resource) {
  const match = /^agency\/example(?:-(\d+))?\.hwpx$/.exec(resource);
  return match ? Number(match[1] || 1) : null;
}

export function selectAgencyExample(primary, extras, item) {
  const number = item.example ?? 1;
  const doc = number === 1 ? primary : extras.find(x => x.n === number)?.doc;
  if (!doc) throw new ServiceError('NO_EXAMPLE', `예시 ${number}가 없습니다. examples에 첨부를 지정하거나 다른 예시 번호를 주세요`);
  return doc;
}

export function checkRetainedExampleSources(op, manifest, extras) {
  const changed = new Set();
  if (!op.examples) return changed;
  const previous = new Map((manifest.examples || []).map(x => [Number(x.n), x]));
  const available = new Map(extras.map(x => [x.n, x]));
  const sourceUses = {
    styles: manifest.styles, tables: manifest.tables, images: manifest.images, skeletons: manifest.skeletons, slots: manifest.slots,
    writing_roles: manifest.writing_roles?.flatMap(role => role.samples || []),
  };
  for (const [group, uses] of Object.entries(sourceUses)) {
    for (const { example } of uses || []) {
      if (!(example > 1)) continue;
      const prior = previous.get(example);
      const next = available.get(example);
      if (prior?.attachment && prior.attachment === next?.attachment && prior.doc === next.sourceDoc) continue;
      changed.add(example);
      if (op[group] || (group === 'styles' && op.source)) continue;
      throw new ServiceError('EXAMPLE_CHANGED', `예시 ${example}가 바뀝니다. 그 예시를 사용하는 ${group} 목록도 함께 지정하세요`);
    }
  }
  return changed;
}

export function slotsForExample(slots, number) {
  return (Array.isArray(slots) ? slots : []).filter(s => s && (Number(s.example) || 1) === number);
}

export function learnAgencyRoles(primary, extras, specs) {
  const names = new Set();
  const groups = new Map();
  for (const spec of specs) {
    if (names.has(spec.name)) throw new ServiceError('DUPLICATE_NAME', '같은 목록의 역할 이름이 겹칩니다');
    names.add(spec.name);
    const doc = selectAgencyExample(primary, extras, spec);
    if (!groups.has(doc)) groups.set(doc, []);
    groups.get(doc).push(spec);
  }
  let marked = 0;
  const styles = new Map();
  for (const [doc, selected] of groups) {
    const made = defineRoleStyles(doc, selected);
    marked += markRoleParagraphs(doc, made);
    for (const s of made) styles.set(s.name, { name: s.name, from: s.from, font: s.values.char?.font, sizePt: s.values.char?.sizePt,
      ...(s.values.char?.bold ? { bold: true } : {}), ...(s.emphasis ? { emphasis: s.emphasis } : {}),
      peers: s.peers?.length || 1, ...(s.languages ? { languages: s.languages } : {}) });
  }
  return { marked, styles: specs.map(s => ({ ...styles.get(s.name), ...(s.example > 1 ? { example: s.example } : {}) })) };
}

export const DateValue = z.string().regex(/^\d{4}-\d{2}(?:-\d{2})?$/u);
const templateFields = z.record(z.string().min(1).max(30), z.union([
  z.string().max(10000).regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f]*$/u), z.object({ date: DateValue }).strict(),
]));

export function learnDateSlot(doc, slot, prior, original = doc.text(slot.at)) {
  const priorMarker = prior && (isAgencyFieldSlot(slot.at) ? agencyFieldMarkerName(original) === prior.name : original === `{{${prior.name}}}`);
  const format = prior?.type === 'date' && priorMarker && isDateFormat(prior.date_format)
    ? prior.date_format : observeDateSlot(original);
  if (!format) throw new ServiceError('BAD_DATE_FORMAT', `날짜 자리 「${slot.name}」(${slot.at})에 원본의 날짜 한 개가 있는 문단을 지정하세요`);
  return format;
}

export function fillAgencyTemplate(bytes, slots, fields) {
  const parsed = templateFields.safeParse(fields);
  if (!parsed.success) throw new ServiceError('BAD_SLOT_FIELDS', 'fields에 등록된 자리 이름과 값을 주세요');
  const names = new Set(slots.map(s => s.name));
  if (Object.keys(parsed.data).some(name => !names.has(name)) || [...names].some(name => !Object.hasOwn(parsed.data, name))) {
    throw new ServiceError('BAD_SLOT_FIELDS', '선택한 예시의 등록된 자리마다 값을 하나씩 주세요');
  }
  if (!names.size) return bytes;
  const doc = new HwpxDoc(containerFromBytesSync(bytes));
  const fill = [], native = [];
  for (const { at, name, type, date_format } of slots) {
    const mark = `{{${name}}}`;
    let target;
    let text;
    try {
      target = isAgencyFieldSlot(at) ? agencyFieldSlot(doc, at) : null;
      text = target ? target.field.value : doc.text(at);
    }
    catch (error) {
      if (!['NO_PARAGRAPH', 'BAD_SLOT'].includes(error?.code)) throw error;
      throw new ServiceError('BAD_SLOT_TEMPLATE', '저장된 자리 주소를 예시에서 찾지 못했거나 채울 수 없습니다', 422);
    }
    if (target ? agencyFieldMarkerName(text) !== name : text !== mark)
      throw new ServiceError('BAD_SLOT_TEMPLATE', '저장된 자리와 예시의 자리 표시가 다릅니다', 422);
    const value = parsed.data[name];
    let replacement = value;
    if (typeof value !== 'string') {
      if (type !== 'date') throw new ServiceError('BAD_SLOT_FIELDS', `「${name}」은 문자열로 채우는 자리입니다`);
      try { replacement = renderAgencyDate(value.date, date_format); }
      catch (error) { if (!error?.code) throw error; throw new ServiceError(error.code, error.message); }
    }
    if (target) native.push({ ...target, with: replacement });
    else {
      if (/[\r\n]/u.test(replacement)) throw new ServiceError('BAD_SLOT_FIELDS', `「${name}」은 한 문단의 값을 받습니다`);
      fill.push({ at, find: mark, with: replacement });
    }
  }
  applyFill(doc, fill, { sameAdvances: () => false });
  try { fillAgencyFieldSlots(doc, native); }
  catch (error) { if (!error?.code) throw error; throw new ServiceError(error.code, error.message, 422); }
  return Buffer.from(docBytesSync(doc));
}

export async function loadAgencyAttachment(service, docId, aid) {
  const { entry, bytes } = await service.getAttachment(docId, aid);
  const format = /\.hwp$/i.test(entry.name) ? 'hwp' : 'hwpx';
  let doc;
  try {
    doc = new HwpxDoc(containerFromBytesSync(format === 'hwp' ? hwpToHwpxInEngine(bytes) : bytes));
  } catch (error) {
    if (error?.code === 'NOT_READY') throw new ServiceError('NOT_READY', error.message, 503);
    throw new ServiceError('BAD_DOCUMENT', `첨부 ${aid}를 HWP·HWPX 문서로 읽지 못했습니다`);
  }
  if (!doc.sections.length) throw new ServiceError('BAD_DOCUMENT', `첨부 ${aid}에 문서 구역이 없습니다`);
  return { doc, label: entry.name, format };
}

function profileScope(at) {
  if (at == null) return {};
  const match = typeof at === 'string' ? /^s(\d+)(?:\/p(\d+)(?:\.\.(?:s(\d+)\/)?p(\d+))?)?$/u.exec(at) : null;
  if (!match) throw new ServiceError('BAD_ARGS', "style_profile의 at에는 구역·본문 주소(예: 's0', 's0/p2..p9')를 주세요");
  const section = Number(match[1]);
  if (match[2] === undefined) return { section };
  const first = [section, Number(match[2])];
  const last = [Number(match[3] ?? match[1]), Number(match[4] ?? match[2])];
  if (first[0] > last[0] || (first[0] === last[0] && first[1] > last[1])) throw new ServiceError('BAD_ARGS', '문단 범위의 끝은 시작 뒤여야 합니다');
  return { section: first[0] === last[0] ? section : null, first, last };
}

export async function readAgencyProfile(service, docId, { at, item, comparisonIds }, user) {
  const scope = profileScope(at);
  if (at != null && comparisonIds?.length) throw new ServiceError('BAD_ARGS', '비교할 때는 서로 다른 문서의 전체를 읽습니다. at을 빼 주세요');
  const read = (doc, source) => {
    if (scope.section != null && !doc.sections[scope.section]) throw new ServiceError('NO_SECTION', `구역이 없습니다: ${at}`, 404);
    if (scope.first && [scope.first, scope.last].some(([s, p]) => !doc.sections[s]?.bodyParas[p])) {
      throw new ServiceError('NO_PARAGRAPH', `범위 끝이나 시작 문단이 없습니다: ${at}`, 404);
    }
    return { source, ...service._engine(() => analyzeAgencyProfile(doc, scope)) };
  };
  const meta = service._metaView(docId);
  if (!meta || !service.library.canReadDoc(user, meta)) throw new ServiceError('NO_DOC', '문서가 없거나 읽을 권한이 없습니다', 404);
  const attachment = async (item) => {
    const { doc, format } = await loadAgencyAttachment(service, docId, item);
    return read(doc, { attachment_id: item, format });
  };
  const primary = item ? await attachment(item) : await service._read(docId, async () => {
    const { doc } = await service._loadView(docId);
    return read(doc, { format: 'hwpx' });
  });
  const ids = [...new Set(comparisonIds)].filter(id => id !== item);
  if (comparisonIds?.length && !ids.length) throw new ServiceError('BAD_ARGS', '다른 예시의 첨부 aid를 주세요');
  if (ids.length) {
    const profiles = [primary];
    for (const id of ids) profiles.push(await attachment(id));
    primary.comparison = { ...compareAgencyProfiles(profiles.map((p, i) => ({ n: i + 1, conventions: p.conventions }))),
      sources: profiles.map(({ source }, i) => ({ n: i + 1, ...source })) };
  }
  return { text: JSON.stringify(primary) };
}
