// 가벼운 XML 토큰 스캐너 — HWPX(OWPML) XML 을 "원문 보존" 방식으로 다루기 위한 도구.
// DOM 으로 다시 직렬화하지 않고, 바이트(문자) 위치를 기억해 필요한 곳만 문자열로 잘라 붙인다.
// 지원: 시작/끝/빈 태그, 텍스트, 주석, CDATA, 처리 명령, 속성(따옴표 안의 > 포함).

const NAME_START = /[A-Za-z_:]/;

/** @typedef {{type:'open'|'close'|'selfclose'|'text'|'other', name?:string, start:number, end:number, attrStart?:number, attrEnd?:number}} Token */

// 태그 이름 글자 [A-Za-z0-9_:.\-] (글자 코드)
// [hwpx-cowork] 2026-12-27 잘라 낸 글이 원문 전체를 붙잡지 않게 떼어 낸 사본. V8 은 13자 이상을 자르면 사본을 만들지 않고 원문을 가리킨다 — 구역을 부분만
// 다시 읽을 때마다 새로 읽은 문단의 태그 이름('hp:insertBegin')·속성 값이 그 판의 구역 글(수 MB)을 하나씩 붙잡아, 메모가 든 문단 500개를 '변경 추적으로'
// 고친 문서가 저장 뒤에도 힙 1.6GB 를 쥐었다. 값은 같다. 태그·속성 이름은 몇백 가지뿐이라 이름마다 사본 하나를 함께 쓴다
const detach = (x) => (x !== undefined && x.length > 12 ? (' ' + x).slice(1) : x);
const NAMES = new Map();
const nameOf = (x) => {
  if (x.length < 13) return x;
  let v = NAMES.get(x);
  if (v === undefined) { v = detach(x); if (NAMES.size < 4000) NAMES.set(v, v); }
  return v;
};

const nameChar = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 58 || c === 46 || c === 45;

// [hwpx-cowork] 2026-12-11 읽기만 하는 곳의 같은 글 다시 훑기 덜기: 같은 header.xml·묶음 목록을 한 제안 반영 안에서 여러 번 훑었다
// (글꼴 색인·모양 블록 색인·같은 내용 색인·정의 지문 — 30쪽 공고문 dry_run 반영 흉내 258건에서 scan 자기 시간 17초).
// 돌려준 배열·토큰을 고치지 않는 곳만 부른다(scan 은 늘 새 배열). 글이 같으면 같은 배열 — 최근 32개·합 16M 자까지, 오래된 것부터 버린다
// 끄기 HWPX_SCAN_SHARED=0(늘 새로 훑는다 — 결과 대조용)
const SHARED_OFF = typeof process !== 'undefined' && process.env?.HWPX_SCAN_SHARED === '0';
const SHARED_MAX = 32; const SHARED_CHARS = 16 << 20; const shared = new Map(); let sharedChars = 0;
export function scanShared(xml) {
  if (SHARED_OFF) return scan(xml);
  const hit = shared.get(xml);
  if (hit) { shared.delete(xml); shared.set(xml, hit); return hit; }
  const tokens = scan(xml);
  if (xml.length > SHARED_CHARS / 4) return tokens;
  shared.set(xml, tokens); sharedChars += xml.length;
  for (const [k] of shared) { if (shared.size <= SHARED_MAX && sharedChars <= SHARED_CHARS) break; shared.delete(k); sharedChars -= k.length; }
  return tokens;
}

/** XML 문자열을 토큰 배열로 만든다. 각 토큰은 원문의 [start, end) 범위를 가리킨다. */
export function scan(xml) { return walk(xml, null); }

// [hwpx-cowork] 2026-12-11 첫 시작·빈 태그 토큰 — scan(xml).find(t => t.type === 'open' || t.type === 'selfclose') 와 같은 토큰을, 그 토큰까지만 훑어 돌려준다
// (같은 훑기 몸통 walk 를 함께 쓴다). 속성 하나를 읽으려고(formatting.js open·attrXml) 정의 블록 전체를 토큰으로 만들던 것이
// 30쪽 공고문 dry_run 반영 흉내에서 넣기 반영 시간의 1/5 남짓이었다(머리 색인을 새로 셀 때마다 글꼴·스타일 정의마다)
const FIRST_TAG = (t) => t.type === 'open' || t.type === 'selfclose';
export function firstTag(xml) { return walk(xml, FIRST_TAG); }

/** stop 이 없으면 모든 토큰의 배열, 있으면 stop 이 참인 첫 토큰(없으면 undefined) — 토큰은 어느 쪽이든 같다 */
function walk(xml, stop) {
  const tokens = stop ? null : [];
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) {
      if (i < n) { const t = { type: 'text', start: i, end: n }; if (!stop) tokens.push(t); else if (stop(t)) return t; }
      break;
    }
    if (lt > i) { const t = { type: 'text', start: i, end: lt }; if (!stop) tokens.push(t); else if (stop(t)) return t; }
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt + 4); const end = e < 0 ? n : e + 3;
      const t = { type: 'other', start: lt, end }; if (!stop) tokens.push(t); else if (stop(t)) return t;
      i = end; continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9); const end = e < 0 ? n : e + 3;
      const t = { type: 'text', start: lt, end, cdata: true }; if (!stop) tokens.push(t); else if (stop(t)) return t;
      i = end; continue;
    }
    if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
      const e = xml.indexOf('>', lt); const end = e < 0 ? n : e + 1;
      const t = { type: 'other', start: lt, end }; if (!stop) tokens.push(t); else if (stop(t)) return t;
      i = end; continue;
    }
    // 일반 태그: 따옴표 안의 '>' 를 건너뛰며 끝을 찾는다.
    // [hwpx-cowork] 2026-12-11 글자 코드로 본다(결과 같음) — 글자마다 한 글자 문자열을 만들던 것이 긴 문서 dry_run 반영 흉내의 가장 큰 자기 시간이었다
    let j = lt + 1; let quote = 0;
    while (j < n) {
      const c = xml.charCodeAt(j);
      if (quote) { if (c === quote) quote = 0; }
      else if (c === 34 || c === 39) quote = c;
      else if (c === 62) break;
      j++;
    }
    const end = Math.min(n, j + 1);
    const isClose = xml[lt + 1] === '/';
    let k = isClose ? lt + 2 : lt + 1;
    const nameStart = k;
    while (k < end && nameChar(xml.charCodeAt(k))) k++;
    const name = nameOf(xml.slice(nameStart, k));
    const selfclose = !isClose && xml[end - 2] === '/';
    const t = {
      type: isClose ? 'close' : (selfclose ? 'selfclose' : 'open'),
      name, start: lt, end,
      attrStart: k, attrEnd: selfclose ? end - 2 : end - 1,
    };
    if (!stop) tokens.push(t); else if (stop(t)) return t;
    i = end;
  }
  return stop ? undefined : tokens;
}

/** 태그 토큰의 속성을 객체로 읽는다 (순서 유지: Map). */
export function attrs(xml, tok) {
  const map = new Map();
  if (tok.attrStart == null) return map;
  const s = xml.slice(tok.attrStart, tok.attrEnd);
  const re = /([A-Za-z_:][\w:.\-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(s))) map.set(nameOf(m[1]), detach(decodeEntities(m[2] != null ? m[2] : m[3])));
  return map;
}

// [hwpx-cowork] 이름마다 정규식을 한 번만 만든다(전역 아님 — exec 가 상태를 남기지 않아 새로 만든 것과 같다, 2026-11-27: 칸 문단 수만 개의 지문)
const ATTR_RES = new Map();
export function attr(xml, tok, name) {
  if (tok.attrStart == null) return undefined;
  const s = xml.slice(tok.attrStart, tok.attrEnd);
  let re = ATTR_RES.get(name);
  if (!re) {
    re = new RegExp('(?:^|\\s)' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')');
    if (ATTR_RES.size < 2000) ATTR_RES.set(name, re);
  }
  const m = re.exec(s);
  return m ? detach(decodeEntities(m[1] != null ? m[1] : m[2])) : undefined;
}

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (all, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] != null ? ENT[e] : all;
  });
}

// XML 1.0 에 쓸 수 없는 글자(Char 규칙 밖): C0 제어 문자(탭·줄바꿈·CR 은 됨)·U+FFFE·U+FFFF·짝 없는 대리 문자
// (u 플래그 — 짝이 맞는 대리 쌍은 한 글자라 걸리지 않는다). 한글 등 엄격한 읽기 프로그램은 이런 글자가 든 XML 을 열지 못한다.
const XML_FORBIDDEN = /[\u0000-\u0008\u000E-\u001F\u{FFFE}\u{FFFF}]|[\uD800-\uDFFF]/gu;
// U+000B(세로 탭 — 워드에서 붙여 넣은 줄바꿈)·U+000C(쪽 나눔)는 줄바꿈으로 바꾸고 나머지 금지 글자는 지운다(server/memotext.js xmlSafe 와 같은 규칙).
// 메모·문단 글·작성자 이름 등 XML 로 나가는 글은 모두 아래 두 함수를 거치므로 여기서 한 번에 막는다.
const xmlChars = (s) => String(s).replace(/[\u000B\u000C]/g, '\n').replace(XML_FORBIDDEN, '');

/** 텍스트 노드용 이스케이프(XML 1.0 금지 글자는 뺀다 — 위 xmlChars). */
export function escapeText(s) {
  return xmlChars(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * [hwpx-cowork] 2026-12-07 hp:t 안에 들어갈 글: 탭은 글자가 아니라 hp:tab 요소로 쓴다
 * (글자 그대로 둔 탭이 든 문서를 한/글 2022 가 열다가 멈췄다 — 기관 서식 뼈대 fill 의 '…\t4').
 * tabs 를 주면 앞에서부터 하나씩 꺼내 그 탭 요소(원래 탭의 너비·채움·종류)를 쓰고, 다 쓰면 `<hp:tab/>`.
 */
export function escapeTextTabs(s, tabs = []) {
  return String(s).split('\t').map((part, i) => (i ? (tabs.shift() ?? '<hp:tab/>') : '') + escapeHpText(part)).join('');
}

/**
 * [hwpx-cowork] 2026-12-15 hp:t 안 글: 고정폭 빈칸(U+2007)·묶음 빈칸(U+00A0)·하이픈(U+00AD)은 한/글 요소로 쓴다 — 읽을 때 같은 요소를 같은 글자로 읽는다
 * (engine/section.js INLINE_CHAR, 편집기 rhwp 와 같은 짝). 탭·줄바꿈은 부르는 쪽이 따로 다룬다(escapeTextTabs·inlineXml). hp:t 안이 아닌 글(속성·메모 매개변수)에는 쓰지 않는다
 */
// U+2028(줄 나눔) = 문단 안 줄바꿈 — 편집 입력에서 보기 표지 ⏎ 를 이 글자로 받는다(server/mcp2/ops.js viewBreaks: '\n' 은 문단 나눔이라 따로 둔다)
export const HP_INLINE_XML = Object.freeze({ '\u2007': '<hp:fwSpace/>', '\u00A0': '<hp:nbSpace/>', '\u00AD': '<hp:hyphen/>', '\u2028': '<hp:lineBreak/>' });
export function escapeHpText(s) {
  return escapeText(s).replace(/[\u2007\u00A0\u00AD\u2028]/g, (c) => HP_INLINE_XML[c]);
}

/**
 * [hwpx-cowork] 2026-12-15 찾기용: 고정폭 빈칸(U+2007)·묶음 빈칸(U+00A0)을 보통 빈칸으로 — 길이가 같아(UTF-16 한 칸씩) 자리를 그대로 쓴다.
 * 바꿀 원문(find)을 보통 빈칸으로 적어도 문단의 고정폭·묶음 빈칸 자리를 찾는다(글 그대로 맞는 자리가 없을 때만 — doc.find)
 */
export const foldSpaces = (s) => String(s).replace(/[\u2007\u00A0]/g, ' ');

/**
 * 글 그대로 맞는 자리가 없을 때의 느슨한 찾기 → [{ at, len }](UTF-16 자리): 빈칸 하나는 보통·고정폭·묶음 빈칸 어느 것과도 맞고,
 * 줄바꿈('\n' — 보기의 ⏎ 를 찾기에서 바꾼 것) 앞뒤 빈칸은 있어도 없어도 맞는다(보기가 ' ⏎ ' 로 보인다 — views.js oneLine). 겹치는 자리도 센다(doc.find 처럼)
 */
export function looseFind(text, find) {
  const f = String(find); if (!f || !/[ \u2007\u00A0\n]/.test(f)) return [];
  const src = [...f.replace(/[ \t]*\n[ \t]*/g, '\n')].map((c) => (c === '\n' ? '[ \\t\\u2007\\u00A0]*\\n[ \\t\\u2007\\u00A0]*' : /[ \u2007\u00A0]/.test(c) ? '[ \\u2007\\u00A0]' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  const re = new RegExp(src, 'gu'); const out = []; const t = String(text);
  for (let m = re.exec(t); m; m = re.exec(t)) { out.push({ at: m.index, len: m[0].length }); re.lastIndex = m.index + 1; }
  return out;
}

/** hp:t 안 글 한 줄 묶음: 탭 → hp:tab, 줄바꿈 → hp:lineBreak, 고정폭·묶음 빈칸·하이픈 → 그 요소(escapeHpText) */
export function hpInlineXml(text) {
  return String(text).split(/\r?\n|\u2028/).map((line) => escapeTextTabs(line)).join('<hp:lineBreak/>');
}

/** 속성값용 이스케이프(XML 1.0 금지 글자는 뺀다 — 위 xmlChars). */
export function escapeAttr(s) {
  return xmlChars(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 텍스트 노드 원문(엔티티 포함)을 글자 단위로 풀어 각 글자의 원문 위치를 돌려준다.
 * 반환: { text, raw: [[rawStart, rawEnd], ...] } — raw[i] 는 text 의 i번째 코드포인트의 원문 범위.
 */
export function decodeWithMap(xml, start, end) {
  const chars = []; const raw = [];
  let i = start;
  while (i < end) {
    const c = xml[i];
    if (c === '&') {
      const semi = xml.indexOf(';', i);
      if (semi > 0 && semi < end && semi - i <= 10) {
        const ent = xml.slice(i + 1, semi);
        let out = null;
        if (ent[0] === '#') { const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10); if (!Number.isNaN(cp)) out = String.fromCodePoint(cp); }
        else if (ENT[ent] != null) out = ENT[ent];
        if (out != null) { chars.push(out); raw.push([i, semi + 1]); i = semi + 1; continue; }
      }
    }
    const cp = xml.codePointAt(i); const len = cp > 0xffff ? 2 : 1;
    chars.push(String.fromCodePoint(cp)); raw.push([i, i + len]); i += len;
  }
  return { text: chars.join(''), chars, raw };
}
