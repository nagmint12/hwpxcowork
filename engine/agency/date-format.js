import { EngineError, quote } from '../errors.js';

const PADDING = '[ \\t\\u00a0\\u3000]';
const SPACE = PADDING + '{0,8}';
const WEEKDAYS = '일월화수목금토';
const brackets = { '(': ')', '（': '）', '[': ']' };
const labelTokens = /YYYY|M\?|MM|M|D\?|DD|D|dddd|ddd/g;
const widthTokens = /M\?|MM|M|D\?|DD|D/g;

function dateGrammar({ year, month, day, weekday }, tokens = false) {
  const make = (name, value) => '(?<' + name + '>' + value + ')';
  const y = make('year', year), m = make('month', month), d = make('day', day);
  const week = '(?:' + SPACE + '(?<open>[(（\\[])' + make('weekday', weekday) + '(?<close>[)）\\]]))?';
  const digit = tokens ? '[MD]' : '\\d';
  const endOfFullDate = '(?!' + digit + '|' + SPACE + '[./-]' + SPACE + digit + ')';
  const endOfMonth = '(?!' + SPACE + '(?:[./-]' + SPACE + ')?' + digit + ')';
  const korean = y + SPACE + '년' + SPACE + m + SPACE + '월';
  const families = [
    { body: korean + SPACE + d + SPACE + '일' + '\\.?', full: true },
    { body: korean + '\\.?', monthInText: true },
  ];
  for (const [sep, tail] of [['\\.', '\\.?'], ['-', ''], ['/','']]) {
    const join = SPACE + sep + SPACE;
    families.push({ body: y + join + m + join + d + tail, full: true });
    families.push({ body: y + join + m + (sep === '\\.' ? '\\.' : '') });
  }
  return families.map(({ body, full, monthInText }) => ({
    full, monthInText,
    regex: new RegExp('(?<![\\d./-])' + body + (full ? week + endOfFullDate : endOfMonth), 'dgu'),
  }));
}

const observed = dateGrammar({ year: '\\d{4}', month: '\\d{1,2}', day: '\\d{1,2}', weekday: '[일월화수목금토](?:요일)?' });
const patterns = dateGrammar({ year: 'YYYY', month: 'M\\?|MM|M', day: 'D\\?|DD|D', weekday: 'dddd|ddd' }, true);

function civilDate(year, month, day) {
  if (year < 1 || year > 9999 || month < 1 || month > 12) return null;
  if (day == null) return { year, month };
  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  if (instant.getUTCFullYear() !== year || instant.getUTCMonth() !== month - 1 || instant.getUTCDate() !== day) return null;
  return { year, month, day, weekday: WEEKDAYS[instant.getUTCDay()] };
}

function dateMatches(text, grammar, whole) {
  const candidates = [];
  for (const { regex, full, monthInText } of grammar) {
    for (const match of text.matchAll(regex)) {
      if (whole && (match.index !== 0 || match[0].length !== text.length)) continue;
      if (!whole && !full && !monthInText && match[0] !== text.trim()) continue;
      if (match.groups.open && brackets[match.groups.open] !== match.groups.close) continue;
      candidates.push(match);
    }
  }
  candidates.sort((a, b) => a.index - b.index || b[0].length - a[0].length);
  return candidates;
}

function fromObservation(match) {
  const { year, month, day, weekday } = match.groups;
  if (!civilDate(Number(year), Number(month), day == null ? null : Number(day))) return null;
  const widthToken = (value, char) => value.startsWith('0') ? char.repeat(2) : Number(value) < 10 ? char : char + '?';
  const tokens = { year: 'YYYY', month: widthToken(month, 'M'), ...(day ? { day: widthToken(day, 'D') } : {}),
    ...(weekday ? { weekday: weekday.length === 1 ? 'ddd' : 'dddd' } : {}) };
  let shape = match[0];
  for (const [name, token] of Object.entries(tokens).reverse()) {
    const [start, end] = match.indices.groups[name].map(at => at - match.index);
    shape = shape.slice(0, start) + token + shape.slice(end);
  }
  return shape;
}

export function observedDateFormats(text) {
  const formats = new Set();
  let after = 0;
  for (const match of dateMatches(text, observed, false)) {
    if (match.index < after) continue;
    after = match.index + match[0].length;
    const shape = fromObservation(match);
    if (shape) formats.add(shape);
  }
  return [...formats];
}

const padded = new RegExp('^' + PADDING + '{0,32}$', 'u');
function keepDateEdges(text, parse) {
  if (typeof text !== 'string' || text.length > 160) return null;
  const trimmed = text.trim();
  const start = text.indexOf(trimmed), end = start + trimmed.length;
  const left = text.slice(0, start), right = text.slice(end);
  if (!padded.test(left) || !padded.test(right)) return null;
  return parse(trimmed, left, right);
}

export function observeDateSlot(text) {
  return keepDateEdges(text, (core, left, right) => {
    const match = dateMatches(core, observed, true)[0];
    const format = match && fromObservation(match);
    return format ? left + format + right : null;
  });
}

export function isDateFormat(format) {
  return !!keepDateEdges(format, core => dateMatches(core, patterns, true)[0]);
}

export function combineDateFormats(formats) {
  if (!formats.length || !formats.every(isDateFormat)) return null;
  const resolved = new Map();
  const base = formats[0].replace(widthTokens, token => token[0]);
  for (const format of formats) {
    if (format.replace(widthTokens, token => token[0]) !== base) return null;
    for (const [token] of format.matchAll(widthTokens)) {
      const kind = token[0];
      if (token.endsWith('?')) continue;
      if (resolved.has(kind) && resolved.get(kind) !== token) return null;
      resolved.set(kind, token);
    }
  }
  return base.replace(/[MD]/g, token => resolved.get(token) ?? token + '?');
}

export function renderAgencyDate(value, format) {
  // [hwpx-cowork] 2026-12-11 오류 자리: 받은 값·저장된 표기를 함께
  if (!isDateFormat(format)) throw new EngineError('BAD_DATE_FORMAT', `저장된 날짜 표기를 읽을 수 없습니다(표기 ${quote(String(format ?? ''))})`);
  const match = typeof value === 'string' && /^(\d{4})-(\d{2})(?:-(\d{2}))?$/u.exec(value);
  const date = match && civilDate(Number(match[1]), Number(match[2]), match[3] == null ? null : Number(match[3]));
  if (!date || /D/u.test(format) !== (date.day != null)) throw new EngineError('BAD_DATE', `일 단위 표기에는 YYYY-MM-DD, 월 단위 표기에는 YYYY-MM의 유효한 값을 주세요(받은 ${typeof value === 'string' ? quote(value) : String(value)} — 이 자리의 표기 ${quote(format)}는 ${/D/u.test(format) ? '일 단위 → YYYY-MM-DD' : '월 단위 → YYYY-MM'}${match && !date ? ', 없는 날짜' : ''})`);
  return format.replace(labelTokens, token => {
    if (token === 'YYYY') return String(date.year).padStart(4, '0');
    if (token === 'ddd' || token === 'dddd') return date.weekday + (token === 'dddd' ? '요일' : '');
    const number = token[0] === 'M' ? date.month : date.day;
    if (token.endsWith('?') && number < 10) throw new EngineError('AMBIGUOUS_DATE_FORMAT', `이 날짜의 한 자리 월·일은 예시에서 앞자리 0을 확인할 수 없습니다(${value}의 ${token[0] === 'M' ? '월' : '일'} ${number} — 예시의 ${token[0] === 'M' ? '월' : '일'}이 모두 10 이상이라 0을 붙이는지 모릅니다, 표기 ${quote(format)})`);
    return token.length === 2 && !token.endsWith('?') ? String(number).padStart(2, '0') : String(number);
  });
}
