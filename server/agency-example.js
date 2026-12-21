import { z } from 'zod';
import { analyzeAgencyProfile, compareAgencyProfiles } from '../engine/agency/profile.js';
import { isDateFormat, observeDateSlot, renderAgencyDate } from '../engine/agency/date-format.js';
import { agencyFieldMarkerName, agencyFieldSlot, fillAgencyFieldSlots, isAgencyFieldSlot } from '../engine/agency/field-slots.js';
import { applyFill } from '../engine/agency/snippet.js';
import { defineRoleStyles, markRoleParagraphs, applyRoleStyles, exampleStyleRefs, markByExampleStyle, charBreakParagraphs } from '../engine/agency/style-from.js';
import { HwpxDoc } from '../engine/doc.js';
import { styleDefinitions, charShapeProps, dropUnusedStyles } from '../engine/formatting.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { ServiceError } from './service-error.js';
import { quote, someOf, withWhere } from '../engine/errors.js';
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
  // [hwpx-cowork] 2026-12-11 오류 자리 — 어느 항목이 그 예시를 가리켰는지·있는 예시 번호
  const who = item.name ?? item.role;
  if (!doc) throw new ServiceError('NO_EXAMPLE', `예시 ${number}가 없습니다${who ? `(${quote(who)} 의 example:${number})` : ''} — 있는 예시: ${[1, ...extras.map(x => x.n)].join(', ')}. examples에 첨부를 지정하거나 다른 예시 번호를 주세요`);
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
      // [hwpx-cowork] 2026-12-11 오류 자리 — 앞 판에서 그 예시를 쓰는 항목 이름
      const users = group === 'writing_roles'
        ? (manifest.writing_roles || []).filter(role => (role.samples || []).some(x => x.example === example)).map(role => role.name)
        : (uses || []).filter(x => x.example === example).map(x => x.name);
      const names = users.filter(Boolean);
      throw new ServiceError('EXAMPLE_CHANGED', `예시 ${example}가 바뀝니다. 그 예시를 사용하는 ${group} 목록도 함께 지정하세요${names.length ? ` — 앞 판에서 예시 ${example}를 쓰는 ${group}: ${someOf(names, 8, n => quote(n))}` : ''}`);
    }
  }
  return changed;
}

export function slotsForExample(slots, number) {
  return (Array.isArray(slots) ? slots : []).filter(s => s && (Number(s.example) || 1) === number);
}

// [hwpx-cowork] 2026-12-14 heads = 예시 1 의 영역 머리 주소(AI 가 준 frame.regions 의 from) — 같은 꼴 역할 가르기의 근거(engine/agency/same-look.js).
// 돌려주는 ambiguous = 같은 꼴을 여러 역할이 써 역할을 정하지 못한 문단 [{ ref, roles, why, example? }]
// [hwpx-cowork] 2026-12-14 역할 문단 표시 뒤 예시 문단에 역할 스타일을 입힌다(engine/agency/style-from.js applyRoleStyles — 사용자 지시: 예시를 스타일로 적용해 저장).
// beforeApply() = 입히기 전에 예시의 원래 꼴로 셀 것(놓임 꼴 알림 — server/agency-skill.js). 돌려주는 applied = { applied, changed, kept:[{ name, refs, what, example? }] }
export function learnAgencyRoles(primary, extras, specs, { heads = null, beforeApply = null } = {}) {
  const names = new Set();
  const groups = new Map();
  for (const spec of specs) {
    if (names.has(spec.name)) throw new ServiceError('DUPLICATE_NAME', `같은 목록의 역할 이름이 겹칩니다 — styles 의 ${quote(spec.name)} 이 두 번 있습니다`);
    names.add(spec.name);
    const doc = selectAgencyExample(primary, extras, spec);
    if (!groups.has(doc)) groups.set(doc, []);
    groups.get(doc).push(spec);
  }
  let marked = 0;
  const styles = new Map(); const ambiguous = []; const decided = []; const madeBy = []; const widened = [];
  for (const [doc, selected] of groups) {
    let made;
    try { made = defineRoleStyles(doc, selected); }
    catch (e) {
      // [hwpx-cowork] 2026-12-11 오류 자리 — 엔진 글이 문단 주소만 밝히면 그 주소를 준 styles 항목 이름을 붙인다
      const ref = /: (s\d+\/p\d+(?:\/n\d+)*)/u.exec(String(e?.message || ''))?.[1];
      const spec = ref && selected.find(x => x.from === ref);
      throw spec && !String(e.message).includes(`「${spec.name}」`) ? withWhere(e, `styles ${quote(spec.name)}(${spec.from})`) : e;
    }
    const unsure = []; const sure = [];
    const orig = exampleStyleRefs(doc);   // [hwpx-cowork] 2026-12-14 역할 표시 전의 예시 스타일(작성자가 묶은 문단 — markByExampleStyle)
    marked += markRoleParagraphs(doc, made, { heads: doc === primary && heads?.length ? new Set(heads) : null, ambiguous: unsure, decided: sure });
    const n = selected[0]?.example > 1 ? selected[0].example : null;
    ambiguous.push(...unsure.map((x) => (n ? { ...x, example: n } : x)));
    decided.push(...sure.map((x) => (n ? { ...x, example: n } : x)));
    // [hwpx-cowork] 2026-12-14 작성자가 같은 스타일로 묶은 문단을 그 스타일의 역할로(역할이 하나일 때 — 정하지 못한 같은 꼴 문단은 그대로)
    const wide = markByExampleStyle(doc, made, orig, new Set(unsure.map((x) => x.ref)));
    for (const w of wide) { marked += w.refs.length; widened.push(n ? { ...w, example: n } : w); }
    madeBy.push([doc, made, n]);
    for (const s of made) styles.set(s.name, { name: s.name, from: s.from, font: s.values.char?.font, sizePt: s.values.char?.sizePt,
      ...(s.values.char?.bold ? { bold: true } : {}), ...(s.emphasis ? { emphasis: s.emphasis } : {}),
      peers: s.peers?.length || 1, ...(s.listed ? { listed: true } : {}), ...(s.peersCut ? { peersCut: s.peersCut } : {}), ...(s.languages ? { languages: s.languages } : {}),
      ...(s.blank ? { blank: true, ...(s.values.paragraph?.lineSpacing ? { lineSpacing: s.values.paragraph.lineSpacing } : {}) } : {}) });   // [hwpx-cowork] 2026-12-11 빈 줄 역할 스타일
  }
  beforeApply?.();
  // [hwpx-cowork] 2026-12-19 L10 L3 — 줄 나눔 '글자' 인데 저장 줄은 어절에서 끊긴 역할 문단(입히기 전에 센다 — 입힌 문단은 저장 줄이 지워진다). 알림만(server/agency-skill.js)
  const charBreak = [];
  for (const [doc, made, n] of madeBy) {
    const ids = new Map(made.map((s) => [String(s.id), s.name])); const by = new Map();
    for (const p of doc.paragraphs({ nested: true })) {
      if (p.hidden) continue;
      let hit; try { hit = doc.resolve(p.ref); } catch { continue; }
      const name = ids.get(String(/\sstyleIDRef="([^"]*)"/.exec(hit.sec.xml.slice(hit.p.start, hit.sec.xml.indexOf('>', hit.p.start) + 1))?.[1] ?? ''));
      if (name) { if (!by.has(name)) by.set(name, []); by.get(name).push(p.ref); }
    }
    for (const [name, refs] of by) { try { const r = charBreakParagraphs(doc, refs); if ((r.word.length || r.oneLine.length) && !r.mid) charBreak.push({ name, word: r.word, oneLine: r.oneLine, ...(n ? { example: n } : {}) }); } catch { /* 알림만 빠진다 */ } }
  }
  const applied = { applied: 0, changed: 0, kept: [], roleless: [] };
  for (const [doc, made, n] of madeBy) {
    const r = applyRoleStyles(doc, made);
    applied.applied += r.applied; applied.changed += r.changed;
    applied.kept.push(...r.kept.map((k) => (n ? { ...k, example: n } : k)));
    // 역할을 정하지 못한 같은 꼴 문단(ambiguous)은 그 알림이 맡는다 — 역할 없는 글로 한 번 더 세지 않는다
    const unsureRefs = new Set(ambiguous.filter((x) => (x.example || 0) === (n || 0)).map((x) => x.ref));
    applied.roleless.push(...r.roleless.map((k) => ({ ...k, refs: k.refs.filter((ref) => !unsureRefs.has(ref)) })).filter((k) => k.refs.length).map((k) => (n ? { ...k, example: n } : k)));
  }
  return { marked, ambiguous, decided, applied, widened, charBreak, styles: specs.map(s => ({ ...styles.get(s.name), ...(s.example > 1 ? { example: s.example } : {}) })) };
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

export function fillAgencyTemplate(bytes, slots, fields, { expandParagraphs = false } = {}) {
  const parsed = templateFields.safeParse(fields);
  const names = new Set(slots.map(s => s.name));
  // [hwpx-cowork] 2026-12-11 오류 자리 — 틀린 칸·모자란 자리·모르는 자리 이름
  const registered = `등록된 자리: ${someOf([...names], 12, n => quote(n)) || '(없음)'}`;
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ServiceError('BAD_SLOT_FIELDS', `fields에 등록된 자리 이름과 값을 주세요 — fields${issue?.path?.length ? `.${issue.path.join('.')}` : ''}: ${issue?.message || '꼴이 다릅니다'} (값은 글 또는 {date:'YYYY-MM-DD'}; ${registered})`);
  }
  const unknown = Object.keys(parsed.data).filter(name => !names.has(name));
  const missing = [...names].filter(name => !Object.hasOwn(parsed.data, name));
  if (unknown.length || missing.length) {
    throw new ServiceError('BAD_SLOT_FIELDS', `선택한 예시의 등록된 자리마다 값을 하나씩 주세요 — ${[missing.length ? `값이 없는 자리: ${someOf(missing, 8, n => quote(n))}` : '', unknown.length ? `등록되지 않은 이름: ${someOf(unknown, 8, n => quote(n))}` : ''].filter(Boolean).join(' · ')} (${registered})`);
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
      throw new ServiceError('BAD_SLOT_TEMPLATE', `저장된 자리 주소를 예시에서 찾지 못했거나 채울 수 없습니다 — 자리 ${quote(name)}(${at}): ${error.message}`, 422);
    }
    if (target ? agencyFieldMarkerName(text) !== name : text !== mark)
      throw new ServiceError('BAD_SLOT_TEMPLATE', `저장된 자리와 예시의 자리 표시가 다릅니다 — 자리 ${quote(name)}(${at})는 ${quote(mark)} 이어야 하는데 예시 글은 ${quote(text)}`, 422);
    const value = parsed.data[name];
    let replacement = value;
    if (typeof value !== 'string') {
      if (type !== 'date') throw new ServiceError('BAD_SLOT_FIELDS', `「${name}」은 문자열로 채우는 자리입니다`);
      try { replacement = renderAgencyDate(value.date, date_format); }
      catch (error) { if (!error?.code) throw error; throw new ServiceError(error.code, error.message); }
    }
    if (target) native.push({ ...target, with: replacement });
    else {
      if (!expandParagraphs && /[\r\n]/u.test(replacement)) throw new ServiceError('BAD_SLOT_FIELDS', `「${name}」은 한 문단의 값을 받습니다`);
      fill.push({ at, find: mark, with: replacement });
    }
  }
  const fillText = items => applyFill(doc, items, { sameAdvances: () => false });
  try {
    if (native.length && fill.some(item => /[\r\n]/u.test(item.with))) {
      const edits = [...native, ...fill.map(item => ({ ...item, ...doc.resolve(item.at) }))];
      edits.sort((a, b) => b.sec.index - a.sec.index || b.p.start - a.p.start);
      for (const item of edits) {
        if (item.field) fillAgencyFieldSlots(doc, [item]);
        else fillText([{ at: item.at, find: item.find, with: item.with }]);
      }
    } else {
      fillText(fill);
      fillAgencyFieldSlots(doc, native);
    }
  }
  catch (error) { if (!error?.code) throw error; throw new ServiceError(error.code, error.message, 422); }
  return Buffer.from(docBytesSync(doc));
}

export async function loadAgencyAttachment(service, docId, aid) {
  const { entry, bytes } = await service.getAttachment(docId, aid);
  // [hwpx-cowork] 2026-12-09 .skill 묶음은 문서가 아니다 — 실제 실행에서 read(view='style_profile', id=<skill aid>) 가 '문서 구역이 없다'로만 끝났다. 묶음 안 예시를 읽는 길을 알린다
  if (entry?.kind === 'skill' || /\.skill$/i.test(entry?.name || '')) {
    throw new ServiceError('BAD_ARGS', `첨부 ${aid}는 기관 서식 skill 묶음(.skill)이다 — 안의 글·예시는 read_skill_resource {attachment_id:'${aid}', resource:'SKILL.md'|'agency/manifest.json'|'agency/example.hwpx'}`);
  }
  // [2026-12-11] HWP 첨부는 올릴 때 떨어진 작업자가 바꿔 둔 HWPX 를 읽는다(server/attachments.js engineBytes) — 곁 파일이 없는 12-11 전 첨부만 예전처럼 여기서 바꾼다
  const src = service.attach?.engineBytes ? service.attach.engineBytes(docId, entry) : { bytes, converted: false, failed: false };
  const format = /\.hwp$/i.test(entry.name) ? 'hwp' : 'hwpx';   // 사람이 올린 꼴(결과의 source.format — 바꿔 둔 HWPX 를 읽어도 'hwp')
  if (format === 'hwp' && src.failed) throw new ServiceError('BAD_DOCUMENT', `첨부 ${aid}의 HWP 를 읽지 못했습니다(올릴 때 HWPX 로 바꾸지 못함)`);
  let doc;
  try {
    doc = new HwpxDoc(containerFromBytesSync(format === 'hwp' && !src.converted ? hwpToHwpxInEngine(src.bytes) : src.bytes));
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
  if (!match) throw new ServiceError('BAD_ARGS', `style_profile의 at에는 구역·본문 주소(예: 's0', 's0/p2..p9')를 주세요 — 받은 at: ${quote(typeof at === 'string' ? at : JSON.stringify(at))}`);
  const section = Number(match[1]);
  if (match[2] === undefined) return { section };
  const first = [section, Number(match[2])];
  const last = [Number(match[3] ?? match[1]), Number(match[4] ?? match[2])];
  if (first[0] > last[0] || (first[0] === last[0] && first[1] > last[1])) throw new ServiceError('BAD_ARGS', `문단 범위의 끝은 시작 뒤여야 합니다 — 받은 at: ${quote(at)}`);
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
    return { source, ...service._engine(() => analyzeAgencyProfile(doc, { ...scope, samples: true })) };   // [2026-12-09] 읽기 보기에는 본문 꼴마다 글 앞머리(sample)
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

/**
 * [hwpx-cowork] 2026-12-14 예시 사본에서 쓰지 않는 스타일을 지운다(사용자 지시 — 예시에서 쓰는 스타일만 저장하고, 사람이 옮기라고 한 스타일은 예시에서 옮겨 둔다).
 * keep = skill_save keep_styles [{ style, example? }] — 쓰인 문단이 없어도 남기고 들이기 목록에 넣는다. 역할 스타일은 늘 남긴다.
 * → { kept: [{ name, example?, font?, sizePt? }], removed(지운 스타일 수) }
 */
export function pruneExampleStyles(primary, extras, keep = [], roleNames = []) {
  const roles = new Set(roleNames);
  const byExample = new Map();
  keep.forEach((k, i) => { const n = Number(k.example) || 1; if (!byExample.has(n)) byExample.set(n, []); byExample.get(n).push([k, i]); });
  const docs = [[1, primary], ...extras.map((x) => [x.n, x.doc])];
  for (const [n, list] of byExample) if (!docs.some(([m, doc]) => m === n && doc)) throw new ServiceError('NO_EXAMPLE', `keep_styles[${list[0][1]}] 의 예시 ${n} 가 없습니다 — 있는 예시: ${docs.filter(([, doc]) => doc).map(([m]) => m).join(', ')}`);
  const kept = []; let removed = 0;
  for (const [n, doc] of docs) {
    if (!doc) continue;
    const list = styleDefinitions(doc);
    const keepIds = list.filter((s) => roles.has(s.name)).map((s) => s.id);
    for (const [k, i] of byExample.get(n) || []) {
      const hit = list.find((s) => s.name === k.style) || list.find((s) => s.name.trim() === k.style.trim());
      if (!hit) throw new ServiceError('NO_STYLE', `keep_styles[${i}] ${quote(k.style)} 가 예시 ${n} 에 없습니다 — 있는 스타일: ${someOf(list.map((s) => `「${s.name}」`), 12)}`);
      keepIds.push(hit.id);
      const c = charShapeProps(doc, hit.charPrId);
      kept.push({ name: hit.name, ...(n > 1 ? { example: n } : {}), ...(c?.font ? { font: c.font } : {}), ...(c?.sizePt ? { sizePt: c.sizePt } : {}) });
    }
    removed += dropUnusedStyles(doc, keepIds).removed.length;
  }
  return { kept, removed };
}

/**
 * [hwpx-cowork] 2026-12-21 실제 기관 차례 시험(실문서A 문서 — 수준마다 원래 차례 스타일 '치안목차 - 2수준'·제목 '치안목차 - 목차종류'): 예시 차례의 toc op 가 쓰는
 * 차례 제목·항목 스타일이 역할 스타일이 아니면 keep_styles 처럼 남겨 역할 스타일과 함께 들인다(styles import 가 들이지 않으면 새 문서의 toc op 가 STYLE_MISSING).
 * kept(pruneExampleStyles 결과)에 더한다 → 더한 이름 목록
 */
export function keepTocStyles(doc, names, roleNames, kept) {
  const roles = new Set(roleNames); const have = new Set(kept.map((k) => k.name)); const added = [];
  const list = styleDefinitions(doc);
  for (const name of new Set(names)) {
    if (!name || roles.has(name) || have.has(name) || name === '바탕글') continue;
    const hit = list.find((x) => x.name === name); if (!hit) continue;
    const c = charShapeProps(doc, hit.charPrId);
    kept.push({ name: hit.name, toc: true, ...(c?.font ? { font: c.font } : {}), ...(c?.sizePt ? { sizePt: c.sizePt } : {}) });
    have.add(name); added.push(name);
  }
  return added;
}
