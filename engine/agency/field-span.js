import { applyEdits } from '../doc.js';
import { EngineError } from '../errors.js';
import { Section } from '../section.js';
import { controlChildren } from '../section-controls.js';
import { attr, escapeText, escapeTextTabs } from '../xmlscan.js';

export function crossParagraphField(sec, start, begin, id) {
  const siblings = start.parent?.children ?? sec.bodyParas;
  const at = siblings.indexOf(start);
  const paragraphs = [start];
  for (const p of siblings.slice(at + 1)) {
    const previous = paragraphs.at(-1);
    const gap = sec.tokens.slice(previous.closeTok + 1, p.openTok);
    if (!Section.visibleParagraph(p) || gap.some(t => t.type !== 'other' && (t.type !== 'text' || sec.xml.slice(t.start, t.end).trim()))) return null;
    paragraphs.push(p);
    const end = [...controlChildren(sec, p)].find(a => !a.del && a.inner === 'hp:fieldEnd' && a.innerAttrs.get('beginIDRef') === id);
    if (end) {
      if (!textRange(sec, paragraphs, begin, end)) return null;
      const lines = paragraphs.map((q, i) => {
        const from = i === 0 ? begin.pos : 0;
        const to = q === p ? end.pos : q.chars.length;
        return q.chars.slice(from, to).filter(c => !c.del).map(c => c.ch).join('');
      });
      return { paragraphs, end, lines };
    }
  }
  return null;
}

function textRange(sec, paragraphs, begin, end) {
  return begin.run && end.run && paragraphs.every(p => [...controlChildren(sec, p)].every(a => {
    const at = a.innerStart ?? a.start;
    return a.kind !== 'ctrl' || at < begin.elementEnd || at >= end.innerStart;
  }));
}

const textXml = text => `<hp:t>${escapeTextTabs(text)}</hp:t>`;   // [hwpx-cowork] 2026-12-15 고정폭·묶음 빈칸도 요소로
const opening = (sec, entry) => {
  const token = sec.tokens[entry.openTok];
  return sec.xml.slice(token.start, token.end);
};

function openingContinuation(sec, p) {
  return opening(sec, p).replace(/(\s)(id|pageBreak|columnBreak|merged)\s*=\s*(?:"[^"]*"|'[^']*')/gu, (_, ws, attribute) => `${ws}${attribute}="0"`);
}

export function writeFieldParagraphs(sec, paragraphs, begin, end, text, { keepParagraphs, paragraphMarker } = {}) {
  // [hwpx-cowork] 2026-12-11 오류 자리: 누름틀이 걸친 문단 범위
  if (!textRange(sec, paragraphs, begin, end)) throw new EngineError('BAD_SLOT', `여러 줄을 채울 누름틀(${paragraphs[0].ref}${paragraphs.length > 1 ? `..${paragraphs.at(-1).ref}` : ''}) 안에 별도 개체 또는 필드가 있습니다`);
  const { xml } = sec;
  const [start] = paragraphs, last = paragraphs.at(-1);
  const lines = text.split('\n');
  if (keepParagraphs) while (lines.length < paragraphs.length) lines.push('');
  const fieldTag = xml.slice(begin.innerStart, begin.innerEnd);
  const dirty = /\sdirty\s*=\s*(?:"[^"]*"|'[^']*')/u;
  const marked = dirty.test(fieldTag) ? fieldTag.replace(dirty, ' dirty="1"') : fieldTag.replace(/^<hp:fieldBegin\b/u, '$& dirty="1"');
  const marker = p => paragraphMarker ? attr(xml, sec.tokens[p.openTok], paragraphMarker) : null;
  const endMarker = start === last ? null : marker(last);
  const withMarker = (tag, value) => {
    if (!paragraphMarker) return tag;
    const clean = tag.replace(new RegExp(` ${paragraphMarker}="[0-9 ]+"`, 'u'), '');
    return value ? clean.slice(0, -1) + ` ${paragraphMarker}="${value}">` : clean;
  };
  const firstMarker = [marker(start), lines.length === 1 && endMarker].filter(Boolean).join(' ');
  const first = withMarker(opening(sec, start), firstMarker);
  const prefix = first + xml.slice(sec.tokens[start.openTok].end, begin.innerStart) + marked + xml.slice(begin.innerEnd, begin.elementEnd) + '</hp:ctrl>';
  const endGroup = sec.tokens[end.tok];
  const suffixAt = end.innerStart;
  const tail = xml.slice(suffixAt, sec.tokens[last.closeTok].start);
  const suffix = xml.slice(endGroup.start, endGroup.end) + applyEdits(tail, Section.linesegs(last).filter(ls => ls.start >= suffixAt).map(ls => ({
    start: ls.start - suffixAt, end: ls.end - suffixAt, insert: '',
  })));
  const endRun = opening(sec, end.run);
  let replaced = prefix + textXml(lines[0]) + '</hp:run>';
  if (lines.length === 1) replaced += endRun + suffix + '</hp:p>';
  else {
    replaced += '</hp:p>';
    for (let i = 1; i < lines.length; i++) {
      const final = i === lines.length - 1;
      // 한/글 2022 PutFieldText 재저장: 시작 문단의 정렬을 잇고, 글자는 끝 부호의 run 모양을 쓴다.
      // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — keepParagraphs 인데 글 줄이 원래 문단보다 많으면 paragraphs[i] 가 없어 TypeError 로 멈췄다(지금 길은 한 줄
      // '{{이름}}' 만 넣어 닿지 않는다). 넘는 줄은 이어진 문단 태그(표지 없이)로 짓는다 — 원래 문단 수 안의 줄은 예전 그대로
      const head = keepParagraphs && paragraphs[i] ? opening(sec, paragraphs[i]) : withMarker(openingContinuation(sec, start), !keepParagraphs && final ? endMarker : null);
      replaced += head + endRun + textXml(lines[i]) + (final ? suffix : '</hp:run>') + '</hp:p>';
    }
  }
  sec.load(xml.slice(0, start.start) + replaced + xml.slice(last.end));
}
