import { z } from 'zod';
import { analyzeWritingSample, compareAgencyProfiles, terminalWritingPunctuation, WRITING_INDENT, WRITING_PUNCTUATION } from '../engine/agency/profile.js';
import { combineDateFormats, isDateFormat, renderAgencyDate } from '../engine/agency/date-format.js';
import { agencySlotParagraphRefs } from '../engine/agency/field-slots.js';
import { normNotes } from '../engine/captions-notes.js';
import { DateValue, selectAgencyExample, slotsForExample } from './agency-example.js';
import { openSkillArchive } from './skill-archive.js';
import { ServiceError } from './service-error.js';

const roleName = z.string().trim().min(1).max(60).regex(/^[^{}<>\x00-\x1f]+$/u);
const example = z.number().int().min(1).max(5);
const ref = z.string().regex(/^s\d+\/p\d+(?:\/n\d+)*$/u);
const sample = z.object({ example: example.optional(), at: z.array(ref).min(1).max(50) }).strict();
export const WritingRolesArg = z.array(z.object({ name: roleName, samples: z.array(sample).min(1).max(5) }).strict()).max(20).optional();
const selectable = ['leading_whitespace', 'terminal_punctuation'];
const subject = { leading_whitespace: '앞 공백', terminal_punctuation: '끝 문장부호', literal_start: '글머리',
  automatic_heading: '자동 번호', sentence_endings: '문장 끝맺음', date_formats: '날짜 표기' };
export const WritingNoteRef = z.object({ attachment_id: z.string().min(1).max(64), role: roleName, example: example.optional() }).strict();
const dateMarker = z.object({ find: z.string().regex(/^\{\{[^{}<>\x00-\x1f]{1,30}\}\}$/u), date: DateValue }).strict();
export const WritingRef = WritingNoteRef.extend({
  fields: z.array(z.enum(selectable)).min(1).max(2).optional(),
  dates: z.array(dateMarker).min(1).max(30).optional(),
});

export function learnWritingRoles(primary, extras, specs, slots) {
  const names = new Set();
  return specs.map(({ name, samples }) => {
    if (names.has(name)) throw new ServiceError('DUPLICATE_NAME', '작성 관례 역할 이름이 겹칩니다');
    names.add(name);
    const numbers = new Set();
    const observed = samples.map(({ example = 1, at }) => {
      if (numbers.has(example)) throw new ServiceError('BAD_ARGS', '한 작성 관례 역할의 같은 예시 문단들은 at 하나에 모으세요');
      numbers.add(example);
      const doc = selectAgencyExample(primary, extras, { example });
      const slotRefs = agencySlotParagraphRefs(doc, slotsForExample(slots, example));
      return { example, ...analyzeWritingSample(doc, at, { slotRefs }) };
    });
    return { name, samples: observed, comparison: compareAgencyProfiles(observed.map(s => ({ n: s.example, conventions: s.conventions }))).conventions };
  });
}

export function writingRoleLines(roles) {
  return roles.map(({ name, samples }) => {
    const evidence = samples.map(({ example, paragraphs, conventions }) => {
      const details = Object.entries(subject).flatMap(([key, label]) => {
        const { observations, items } = conventions[key];
        if (!items.length) return [];
        const [mode, next] = items;
        return [next?.count === mode.count ? `${label} 동률` : `${label} ${JSON.stringify(mode.value)} ${mode.count}/${observations}(${mode.from})`];
      });
      return `예시 ${example}(${paragraphs}문단)${details.length ? ' ' + details.join(' · ') : ''}`;
    });
    return `  · 「${name}」 ${evidence.join(' / ')}`;
  });
}

const sampleCount = z.number().int().min(0).max(50);
const storedSample = z.object({ example, at: z.array(ref).min(1).max(50), paragraphs: sampleCount, dated_paragraphs: sampleCount.optional(), conventions: z.object({
  leading_whitespace: z.unknown(), terminal_punctuation: z.unknown(), date_formats: z.unknown(),
}) }).refine(s => new Set(s.at).size === s.at.length && s.paragraphs <= s.at.length && (s.dated_paragraphs ?? 0) <= s.paragraphs);
const storedRoles = z.array(z.object({ name: roleName, samples: z.array(storedSample).min(1).max(5) })
  .refine(role => new Set(role.samples.map(s => s.example)).size === role.samples.length)).max(20)
  .refine(roles => new Set(roles.map(role => role.name)).size === roles.length);
const mode = value => z.object({ observations: sampleCount, distinct: sampleCount, items: z.array(z.object({ value, count: sampleCount, from: ref })).max(6) });
const modeSchema = {
  leading_whitespace: mode(z.string().max(32).refine(value => WRITING_INDENT.exec(value)[0] === value)),
  terminal_punctuation: mode(z.string().max(1).refine(value => WRITING_PUNCTUATION.exec(value)?.[0] === value)),
};
const storedDates = z.object({
  observations: z.number().int().min(1).max(300), distinct: z.number().int().min(1).max(6),
  items: z.array(z.object({ value: z.string().refine(isDateFormat), count: sampleCount.min(1), from: ref })).min(1).max(6),
});

function validatedRoles(input) {
  const roles = storedRoles.safeParse(input ?? []);
  if (!roles.success) throw new ServiceError('SKILL_RESOURCE', '기관 서식 묶음의 작성 관례 자료가 올바르지 않습니다');
  return roles.data;
}

export function retainedWritingSpecs(input) {
  return validatedRoles(input).map(({ name, samples }) => ({ name, samples: samples.map(({ example, at }) => ({ example, at })) }));
}

function selectedSamples(roles, { role, example }) {
  const spec = roles.find(x => x.name === role);
  if (!spec) throw new ServiceError('NO_WRITING_ROLE', '첨부 묶음에 지정한 작성 관례 역할이 없습니다');
  const samples = example == null ? spec.samples : spec.samples.filter(x => x.example === example);
  if (!samples.length) throw new ServiceError('NO_EXAMPLE', '그 작성 역할의 지정된 예시가 없습니다');
  return samples;
}

function noEvidence(role, field) {
  return new ServiceError('WRITING_EVIDENCE', '「' + role + '」의 ' + subject[field] + '는 일치하는 근거가 부족합니다. 근거가 있는 예시 또는 항목을 지정하세요');
}

function selectedRules(samples, { role, fields = selectable }) {
  return Object.fromEntries([...new Set(fields)].map(field => {
    const values = new Set();
    let count = 0;
    for (const s of samples) {
      const data = modeSchema[field].safeParse(s.conventions[field]);
      if (!data.success || !s.paragraphs || data.data.observations !== s.paragraphs || data.data.distinct !== 1 || data.data.items.length !== 1) throw noEvidence(role, field);
      const [mode] = data.data.items;
      if (mode.count !== s.paragraphs || !s.at.includes(mode.from)) throw noEvidence(role, field);
      values.add(mode.value);
      count += s.paragraphs;
    }
    if (values.size !== 1 || count < 2) throw noEvidence(role, field);
    return [field, values.values().next().value];
  }));
}

function selectedDateFormat(samples, role) {
  const shapes = [];
  let count = 0;
  for (const sample of samples) {
    const evidence = storedDates.safeParse(sample.conventions.date_formats);
    if (!evidence.success || !sample.dated_paragraphs) throw noEvidence(role, 'date_formats');
    const { distinct, items, observations } = evidence.data;
    if (distinct !== items.length || observations < sample.dated_paragraphs || observations !== items.reduce((n, item) => n + item.count, 0)
      || items.some(item => item.count > sample.dated_paragraphs || !sample.at.includes(item.from))) throw noEvidence(role, 'date_formats');
    shapes.push(...items.map(item => item.value));
    count += sample.dated_paragraphs;
  }
  const format = combineDateFormats(shapes);
  if (!format || count < 2) throw noEvidence(role, 'date_formats');
  return format;
}

function inputParagraph(paragraph) {
  const chunks = paragraph.runs || [{ text: paragraph.text ?? '' }];
  const original = chunks.map(run => run.text).join('');
  if (!original.trim() || /[\r\n]/u.test(original) || (paragraph.text != null && paragraph.text !== original)) {
    throw new ServiceError('BAD_WRITING_TEXT', 'writing에는 한 문단의 새 글을 주세요. text와 runs를 함께 주면 글이 같아야 합니다');
  }
  return { chunks, original };
}

function fillWritingDates(paragraph, dates, format) {
  const { chunks, original } = inputParagraph(paragraph);
  const values = new Map(dates.map(({ find, date }) => [find, renderAgencyDate(date, format)]));
  if (values.size !== dates.length) throw new ServiceError('BAD_WRITING_TEXT', '같은 날짜 표시는 한 번만 지정하세요');
  const used = new Set(), edits = [];
  for (const match of original.matchAll(/\{\{[^{}\r\n]+\}\}/gu)) {
    if (!values.has(match[0])) continue;
    used.add(match[0]);
    edits.push({ start: match.index, end: match.index + match[0].length, text: values.get(match[0]) });
  }
  if (used.size !== values.size) throw new ServiceError('BAD_WRITING_TEXT', '새 글에서 지정한 날짜 표시를 찾지 못했습니다');
  let offset = 0, position = 0;
  const runs = chunks.map(run => {
    const start = offset;
    offset += run.text.length;
    let cursor = start, text = '';
    while (edits[position]?.start < offset) {
      const edit = edits[position];
      if (edit.start >= start) text += run.text.slice(cursor - start, edit.start - start) + edit.text;
      cursor = Math.min(edit.end, offset);
      if (edit.end > offset) break;
      position++;
    }
    return { ...run, text: text + run.text.slice(cursor - start) };
  });
  return { ...paragraph, text: runs.map(run => run.text).join(''), ...(paragraph.runs ? { runs } : {}) };
}

function writeParagraph(paragraph, rules) {
  const { chunks, original } = inputParagraph(paragraph);
  let prefix = rules.leading_whitespace ?? '';
  const trim = rules.leading_whitespace == null ? 0 : WRITING_INDENT.exec(original)[0].length;
  const mark = terminalWritingPunctuation(original) ? '' : rules.terminal_punctuation ?? '';
  const end = original.trimEnd().length;
  let cursor = 0;
  const runs = chunks.flatMap(run => {
    const start = cursor;
    cursor += run.text.length;
    const from = Math.max(0, trim - start);
    const offset = end - start;
    const rest = mark && end > start && end <= cursor ? run.text.slice(from, offset) + mark + run.text.slice(offset) : run.text.slice(from);
    if (!rest) return [];
    const text = prefix + rest;
    prefix = '';
    return [{ ...run, text }];
  });
  const text = runs.map(run => run.text).join('');
  if (text.length > 200000) throw new ServiceError('BAD_WRITING_TEXT', '작성 관례를 적용한 문단이 200,000자를 넘습니다');
  const { writing, ...out } = paragraph;
  return { ...out, text, ...(paragraph.runs ? { runs } : {}) };
}

async function readRoles(service, id, aid, user) {
  service.assertDocRead(id, user);
  const { bytes, entry } = await service.getAttachment(id, aid);
  if (!/\.skill$/iu.test(entry.name)) throw new ServiceError('SKILL_RESOURCE', '작성 관례가 든 .skill 첨부를 주세요');
  const archive = await openSkillArchive(bytes, { bounded: true });
  let manifest;
  try { manifest = JSON.parse((await archive.read('agency/manifest.json')).text); }
  catch { throw new ServiceError('SKILL_RESOURCE', '기관 서식 묶음의 작성 관례 자료를 읽지 못했습니다'); }
  if (manifest?.kind !== 'agency') throw new ServiceError('SKILL_RESOURCE', '기관 서식 묶음이 필요합니다');
  return validatedRoles(manifest.writing_roles);
}

export async function resolveWritingOps(service, id, ops, user) {
  const cache = new Map(), errors = [];
  const samplesOf = async choice => {
    const aid = choice.attachment_id;
    if (!cache.has(aid)) cache.set(aid, readRoles(service, id, aid, user));
    return selectedSamples(await cache.get(aid), choice);
  };
  for (const { name, index, op } of ops) {
    try {
      if (name === 'insert' && op.paragraphs?.some(p => p.writing)) {
        const paragraphs = [];
        for (const paragraph of op.paragraphs) {
          const writing = paragraph.writing;
          if (!writing) { paragraphs.push(paragraph); continue; }
          const samples = await samplesOf(writing);
          const withDates = writing.dates ? fillWritingDates(paragraph, writing.dates, selectedDateFormat(samples, writing.role)) : paragraph;
          const fields = writing.fields ?? (writing.dates ? [] : selectable);
          paragraphs.push(writeParagraph(withDates, selectedRules(samples, { ...writing, fields })));
        }
        op.paragraphs = paragraphs;
      } else if (name === 'table' && op.notes_writing) {
        const notes = normNotes(op.notes);
        if (!notes?.length) throw new ServiceError('BAD_NOTES', 'notes_writing에는 새 주석(notes)이 필요합니다');
        const rules = selectedRules(await samplesOf(op.notes_writing), { ...op.notes_writing, fields: ['terminal_punctuation'] });
        const changed = notes.map(text => writeParagraph({ text }, rules).text);
        if (changed.some(text => text.length > 1000)) throw new ServiceError('BAD_NOTES', '작성 관례를 적용한 주석은 한 줄에 1,000자까지입니다');
        op.notes = changed;
        delete op.notes_writing;
      }
    } catch (error) {
      if (!error?.code) throw error;
      errors.push({ index, error: `ops[${index}] ${name}: 오류(${error.code}) ${error.message}` });
    }
  }
  return errors;
}
