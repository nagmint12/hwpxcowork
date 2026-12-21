// [hwpx-cowork] 2026-12-19 L1 — 쪽 설정 부호(머리말·꼬리말·쪽 번호 위치·새 번호·감추기·홀짝 쪽 시작)의 자리와 '그 자리에 유효한 것'.
// 사용자 지시(12-19): 한/글 문서는 머리말·꼬리말·쪽 번호 시작이 쪽 구간마다 다를 수 있다(1~5쪽 머리말과 6~10쪽 머리말이 다름) — 그런 구간은 영역으로 나눠 다룬다.
//  · 유효한 것 = 종류·적용 쪽(BOTH/ODD/EVEN)마다 그 자리 또는 그 앞에서 가장 가까운 머리말·꼬리말, 그리고 가장 가까운 쪽 번호 위치. 앞 구역의 것도 잇는다 —
//    편집기 엔진 rhwp 는 구역을 넘어 머리말·꼬리말(홀짝 쪽마다)·쪽 번호 위치를 잇는다(vendor/rhwp src/document_core/queries/rendering.rs carry_header_*·carry_page_number_pos).
//    쪽 번호가 구역을 넘어 이어지는 것은 한/글 2022 실측(12-12 engine/page-layout.js startPart 주석), 머리말·꼬리말이 구역을 넘어 이어지는지는 한/글 미실측.
//  · 새 번호·감추기·홀짝 쪽 시작은 그 쪽의 사건이라 잇지 않는다(그 문단에만 — 범위 넣기가 제자리로 옮긴다).
// 쓰는 곳: engine/page-layout.js(범위 넣기·new_section·page_setup) · engine/agency/frame.js(문서 틀의 영역 경계·영역의 쪽 설정) · server/agency-frame.js(보기)
import { controlChildren } from '../section-controls.js';
import { decodeEntities } from '../xmlscan.js';

export const PAGE_CODE_TAGS = new Set(['hp:header', 'hp:footer', 'hp:pageNum']);
const EVENT_TAGS = new Set(['hp:newNum', 'hp:pageHiding', 'hp:pageNumCtrl']);
/** 쪽 번호 꼴 열쇠 — 같은 꼴이면 같은 쪽 번호(자리·숫자 꼴·줄표) */
export const pageNumKey = (a) => [a?.pos, a?.formatType, a?.sideChar].join('|');
// [hwpx-cowork] 2026-12-20 H1 — 글 조각(hp:t)은 문단 안에서 그대로 잇고 문단 사이만 줄바꿈(예전: 조각마다 줄바꿈 — 글자 모양이 셋인 머리말 'Ⅰ'·'.'·' 장 이름' 이
// 틀 보기에 「Ⅰ . 장 이름」 으로 보여 실제 글(예시 답변의 머리말 글 줄 「Ⅰ. 장 이름」)과 달랐다)
const plainText = (xml) => String(xml).split('</hp:p>').map((part) => [...part.matchAll(/<hp:t\b[^>]*?(?:\/>|>([\s\S]*?)<\/hp:t>)/g)].map((m) => decodeEntities(String(m[1] ?? '').replace(/<[^>]+>/g, ''))).join('')).filter((t, i, a) => t !== '' || i < a.length - 1).join('\n').replace(/\n+$/, '');
const clip = (s, n) => { const a = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };

/**
 * 구역 sec 에서 본문 문단(표 칸·개체 안이면 그것을 품은 본문 문단 — bodyHostOf) 번호가 limit 이하인 자리의 부호(문서 차례). events = 새 번호·감추기·홀짝 쪽 시작도
 * → [{ sec, anchor, tag, kind, apply, slot, paragraph(본문 문단 번호), owner(그 부호를 품은 문단 — 칸 안이면 칸 문단) }]
 */
// [hwpx-cowork] 2026-12-21 S-num — 부호를 품은 문단이 본문 흐름 안의 개체(표 칸 · 묶음 개체(hp:container) · 글상자 · 캡션) 속이면 그 개체를 품은 본문 문단까지 올라간다.
// 예전에는 표 칸(hp:tbl)만 올라가 묶음 개체 안 글상자에 둔 머리말(기관 서식 샘플 19-2 의 하나뿐인 머리말 s0/p0/n8)이 쪽 설정·문서 틀에 보이지 않았다(listCodes 는 보인다).
// 머리말·꼬리말·각주·미주·메모 안 문단은 따로 흐르는 글이라 올라가지 않는다(본문 자리가 없다 — 세지 않는다)
const OWN_STORY = new Set(['hp:header', 'hp:footer', 'hp:footNote', 'hp:endNote', 'hp:fieldBegin']);
/** 문단 p 의 본문 자리 문단(본문 문단이면 그 자신 — 따로 흐르는 글 안이면 그 글의 맨 위 문단, body 없음) */
export function bodyHostOf(p) {
  let host = p;
  while (host.parent && !OWN_STORY.has(host.container)) host = host.parent;
  return host;
}
export function pageCodesIn(sec, limit = Infinity, { events = false } = {}) {
  const out = [];
  for (const p of sec.paras) {
    const host = bodyHostOf(p);
    if (host.body == null || host.body > limit) continue;
    for (const anchor of controlChildren(sec, p)) {
      if (anchor.elementEnd == null || !(PAGE_CODE_TAGS.has(anchor.inner) || (events && EVENT_TAGS.has(anchor.inner)))) continue;
      const apply = anchor.innerAttrs?.get('applyPageType') ?? 'BOTH';
      out.push({ sec, anchor, tag: anchor.inner, kind: anchor.inner.slice(3), apply, slot: anchor.inner === 'hp:header' || anchor.inner === 'hp:footer' ? `${anchor.inner}|${apply}` : anchor.inner, paragraph: host.body, owner: p });
    }
  }
  return out.sort((a, b) => a.anchor.innerStart - b.anchor.innerStart);
}
/** 문서 doc 의 구역 si · 본문 문단 pi 자리에 유효한 머리말·꼬리말·쪽 번호 위치 → Map(slot → 부호). strict = 그 문단은 빼고(앞에서 이어지는 것만).
 * index = pageCodeIndex(doc) 를 주면 다시 훑지 않는다(읽기만 하는 문서) */
export function effectivePageCodes(doc, si, pi, { strict = false, index = null } = {}) {
  const last = new Map();
  const lim = strict ? pi - 1 : pi;
  for (let s = 0; s <= si && s < doc.sections.length; s++) {
    const list = index ? index.perSec[s] : pageCodesIn(doc.sections[s], s === si ? lim : Infinity);
    for (const c of list) { if (!PAGE_CODE_TAGS.has(c.tag) || (s === si && c.paragraph > lim)) continue; last.set(c.slot, c); }
  }
  return last;
}
/** [hwpx-cowork] 2026-12-19 문서를 한 번 훑은 부호 표(구역마다, 사건 부호 포함) — 문서 틀처럼 자리 여럿을 물을 때(읽기만 하는 문서에만) */
export function pageCodeIndex(doc) {
  return { perSec: doc.sections.map((sec) => pageCodesIn(sec, Infinity, { events: true })) };
}
export const codeAttrs = (c) => Object.fromEntries(c.anchor.innerAttrs || []);
export const codeXmlOf = (c) => c.sec.xml.slice(c.anchor.innerStart, c.anchor.elementEnd);
export const pageCodeText = (c) => plainText(codeXmlOf(c));
/** 같은 부호인가를 가르는 열쇠 — 쪽 번호 = 자리·숫자 꼴·줄표, 머리말·꼬리말 = 적용 쪽 + 안 글 + 안 요소 이름 차례(번호·id 는 들일 때 바뀌므로 보지 않는다) */
export function pageCodeKey(c) {
  if (c.tag === 'hp:pageNum') return pageNumKey(codeAttrs(c));
  const xml = codeXmlOf(c);
  const names = (xml.match(/<hp:[A-Za-z]+/g) || []).filter((n) => n !== '<hp:linesegarray' && n !== '<hp:lineseg').join(',');
  return `${c.apply}|${plainText(xml)}|${names}`;
}
/**
 * [hwpx-cowork] 2026-12-19 같은 칸의 부호가 '같은 꼴'인가(글은 보지 않는다 — 적용 쪽 + 안 요소 이름 차례, 쪽 번호는 pageCodeKey 와 같다). 앞에서 이어지는 부호와 견줄 때 쓴다:
 * 쓰는 AI 가 머리말 글을 fill 로 새 글로 바꿨으면(예시의 {{문서 제목}} → 새 제목) 다음 구역 첫머리에서 예시 글의 머리말을 다시 세우지 않게
 */
export function pageCodeShape(c) {
  if (c.tag === 'hp:pageNum') return pageNumKey(codeAttrs(c));
  const names = (codeXmlOf(c).match(/<hp:[A-Za-z]+/g) || []).filter((n) => n !== '<hp:linesegarray' && n !== '<hp:lineseg' && n !== '<hp:t' && n !== '<hp:tab').join(',');
  return `${c.apply}|${names}`;
}
const LABEL = { 'hp:header': '머리말', 'hp:footer': '꼬리말', 'hp:pageNum': '쪽 번호 위치' };
export const SIDE_KO = { BOTH: '양 쪽', ODD: '홀수 쪽', EVEN: '짝수 쪽' };
const POS_KO = { BOTTOM_CENTER: '아래 가운데', BOTTOM_LEFT: '아래 왼쪽', BOTTOM_RIGHT: '아래 오른쪽', TOP_CENTER: '위 가운데', TOP_LEFT: '위 왼쪽', TOP_RIGHT: '위 오른쪽', BOTTOM_OUTER: '아래 바깥쪽', BOTTOM_INNER: '아래 안쪽', TOP_OUTER: '위 바깥쪽', TOP_INNER: '위 안쪽', NONE: '없음' };
/** 사람이 읽는 이름 — '머리말(양 쪽) 「글」' · '쪽 번호 위치(아래 가운데)' */
export function pageCodeLabel(c) {
  if (c.tag === 'hp:pageNum') return `${LABEL[c.tag]}(${POS_KO[c.anchor.innerAttrs?.get('pos')] || c.anchor.innerAttrs?.get('pos') || ''})`;
  const t = pageCodeText(c).trim();
  return `${LABEL[c.tag]}(${SIDE_KO[c.apply] || c.apply})${t ? ` 「${clip(t, 20)}」` : ''}`;
}
/** 부호 → 틀에 적는 꼴(짧게) */
export function pageCodeFact(c) {
  if (c.tag === 'hp:pageNum') { const a = codeAttrs(c); return { position: a.pos ?? null, format: a.formatType ?? null, side_char: a.sideChar ?? '' }; }
  return { apply: c.apply, text: clip(pageCodeText(c), 40) };
}
/** 본문 문단 (si, pi) 에서 쪽 설정이 바뀌는가 → 바뀐 것 이름표 목록(머리말·꼬리말·쪽 번호 위치가 앞에서 이어지던 것과 다르게 놓임 · 쪽 번호 새로 시작) */
export function pageChangesAt(doc, si, pi, { index = null } = {}) {
  const sec = doc.sections[si]; if (!sec) return [];
  const here = (index ? index.perSec[si] : pageCodesIn(sec, pi, { events: true })).filter((c) => c.paragraph === pi);
  if (!here.length) return [];
  const before = effectivePageCodes(doc, si, pi, { strict: true, index });
  const seen = new Map();
  for (const c of here) if (PAGE_CODE_TAGS.has(c.tag)) seen.set(c.slot, c);   // 한 문단에 같은 칸이 여럿이면 뒤의 것이 이긴다
  const out = [];
  for (const c of seen.values()) { const b = before.get(c.slot); if (!b || pageCodeKey(b) !== pageCodeKey(c)) out.push(pageCodeLabel(c)); }
  for (const c of here) if (c.tag === 'hp:newNum' && (c.anchor.innerAttrs?.get('numType') ?? 'PAGE') === 'PAGE') out.push(`쪽 번호 새로 시작(${c.anchor.innerAttrs?.get('num') ?? 1})`);
  return out;
}
/** 감추기 부호 여럿의 감출 것(합) — 한/글 이름 → 부호 종류 이름 */
const HIDE_ATTR = { hideHeader: 'header', hideFooter: 'footer', hideMasterPage: 'master_page', hideBorder: 'border', hideFill: 'fill', hidePageNum: 'page_number' };
export function hiddenItems(list) {
  const out = new Set();
  for (const c of list) for (const [k, name] of Object.entries(HIDE_ATTR)) if (c.anchor.innerAttrs?.get(k) === '1') out.add(name);
  return [...out];
}
const MM = 7200 / 25.4;
const mm = (v) => Math.round(Number(v) / MM * 10) / 10;
/**
 * 본문 문단 (si, pi) 의 자리에 유효한 쪽 설정 — 문서 틀 영역의 page 칸(engine/agency/frame.js). section = 그 문단이 구역 첫 문단이면 용지·여백·쪽 번호 시작.
 * → { header:[{apply,text}], footer:[…], page_number:{position,format,side_char}|null, new_number?, hide?, paper?, changes:[이름표] }
 */
export function pageSetupAt(doc, si, pi, { sectionStart = false, index = null } = {}) {
  const sec = doc.sections[si];
  const eff = effectivePageCodes(doc, si, pi, { index });
  const list = [...eff.values()];
  const out = {
    header: list.filter((c) => c.tag === 'hp:header').map(pageCodeFact),
    footer: list.filter((c) => c.tag === 'hp:footer').map(pageCodeFact),
    page_number: eff.get('hp:pageNum') ? pageCodeFact(eff.get('hp:pageNum')) : null,
  };
  const events = sec ? (index ? index.perSec[si] : pageCodesIn(sec, pi, { events: true })).filter((c) => c.paragraph === pi) : [];
  const nn = events.find((c) => c.tag === 'hp:newNum' && (c.anchor.innerAttrs?.get('numType') ?? 'PAGE') === 'PAGE');
  if (nn) out.new_number = Number(nn.anchor.innerAttrs?.get('num') ?? 1);
  const hide = hiddenItems(events.filter((c) => c.tag === 'hp:pageHiding'));
  if (hide.length) out.hide = hide;
  if (sectionStart && sec) {
    const pr = /<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(sec.xml)?.[0] || '';
    const attr = (tag, k) => new RegExp(`<${tag}\\b[^>]*\\s${k}="([^"]*)"`).exec(pr)?.[1];
    const w = attr('hp:pagePr', 'width'); const h = attr('hp:pagePr', 'height');
    if (w && h) out.paper = { width_mm: mm(w), height_mm: mm(h), ...(attr('hp:pagePr', 'landscape') === 'NARROWLY' ? { landscape: true } : {}),
      margins_mm: Object.fromEntries(['left', 'right', 'top', 'bottom', 'header', 'footer'].map((k) => [k, mm(attr('hp:margin', k) || 0)])) };
    const start = Number(attr('hp:startNum', 'page') || 0);
    if (start > 0 && out.new_number == null) out.new_number = start;
  }
  out.changes = pageChangesAt(doc, si, pi, { index });
  if (out.new_number != null && !out.changes.some((x) => x.startsWith('쪽 번호 새로 시작'))) out.changes.push(`쪽 번호 새로 시작(${out.new_number})`);
  return out;
}
/** 틀 영역의 page 칸 → 보기의 사실 한 줄('이 영역부터 머리말 「…」 · …'). first = 첫 영역(그 자리의 쪽 설정을 모두 적는다) */
export function pageFactLine(page, { first = false } = {}) {
  if (!page) return null;
  const bits = [];
  const hf = (list, name) => list.map((x) => `${name}(${SIDE_KO[x.apply] || x.apply})${x.text ? ` 「${x.text}」` : ''}`);
  if (first) {
    bits.push(...hf(page.header || [], '머리말'), ...hf(page.footer || [], '꼬리말'));
    if (page.page_number) bits.push(`쪽 번호 ${POS_KO[page.page_number.position] || page.page_number.position}`);
    if (page.new_number != null) bits.push(`쪽 번호 ${page.new_number}부터`);
  } else bits.push(...(page.changes || []));
  const hide = page.hide?.length ? `이 영역 첫 쪽은 감추기(${page.hide.map((h) => ({ header: '머리말', footer: '꼬리말', page_number: '쪽 번호', master_page: '바탕쪽', border: '테두리', fill: '배경' })[h] || h).join('·')})` : null;
  if (!bits.length) return hide;
  return [`이 영역부터 ${bits.join(' · ')}`, hide].filter(Boolean).join(' · ');
}
