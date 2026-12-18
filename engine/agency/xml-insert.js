// [hwpx-cowork] 2026-12-13 XML 원문 넣기(insert_document {xml}) — 사용자 지시('예시의 어느 주소를 복사해 오라는 참조가 아니라 XML 원문 자체를 제시하고,
// 그 XML 을 고쳐 넣을 수 있게. 그림은 경로로 — 엔진이 그 그림 파일을 넣는다').
// AI 는 예시(skill 묶음의 agency/example.hwpx 등)의 문단 XML 을 받아(read view='frame' detail:true) 글·줄·칸을 고친 XML 을 그대로 낸다. 문단 XML 의 번호
// (charPrIDRef·paraPrIDRef·styleIDRef·borderFillIDRef·binaryItemIDRef)는 그 원본 문서의 머리에 있는 번호라, 넣을 때 원본의 머리 위에서 조각 문서를 만들어
// 대상 문서로 옮긴다(engine/agency/snippet.js extractSnippet 의 paragraphXml → engine/doc.js insertDocumentAfter — 스타일·모양·테두리·그림 파일을 함께 옮긴다).
// 여기서는 받은 XML 이 그 길에 넣어도 되는 꼴인지 본다: 맨 바깥은 <hp:p> 문단들 · 태그 짝 · 구역 정의 없음 · 번호가 원본에 있음.
import { EngineError, quote, someOf } from '../errors.js';
import { formattingCatalogReadOnly } from '../formatting.js';

export const INSERT_XML_MAX = 2_000_000;
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^<>"'])*?)(\/?)>/gu;
const fail = (message) => new EngineError('BAD_XML', message);
// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 정상 엔티티가 아닌 '&'(XML 1.0 미리 정한 다섯과 숫자 문자 참조만)
const BARE_AMP = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9A-Fa-f]+);)/u;
// 번호 참조 속성 — 큰따옴표·홑따옴표 꼴 모두, '=' 앞뒤 빈칸도
const idRefs = (attr) => new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'gu');

/**
 * @param source 원본 문서(HwpxDoc — 읽기만)
 * @param xml    넣을 문단 XML(<hp:p>…</hp:p> 하나 이상)
 * @returns {{ xml: string, paragraphs: number, tables: number, pictures: number }}
 */
export function checkInsertXml(source, xml) {
  const t = String(xml ?? '').trim();
  if (!t) throw fail('xml 이 비었습니다 — <hp:p …>…</hp:p> 문단 XML 을 줍니다');
  if (t.length > INSERT_XML_MAX) throw fail(`xml 이 ${INSERT_XML_MAX.toLocaleString('en-US')}자를 넘습니다(${t.length.toLocaleString('en-US')}자) — 범위를 나눠 냅니다`);
  if (/<!\[CDATA\[|<!--|<\?|<!DOCTYPE|<!ENTITY/iu.test(t)) throw fail('xml 에 주석·처리 명령·CDATA·DOCTYPE 은 넣을 수 없습니다(문단 요소만)');
  const where = (i) => `${t.slice(0, i).split('<hp:p ').length - 1}번째 문단 근처 「${t.slice(Math.max(0, i - 20), i + 30).replace(/\s+/gu, ' ')}」`;
  const stack = []; let last = 0; let tops = 0;
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 글·속성 값 안의 맨 '&'(R&D 등)는 깨진 XML 이다(한/글이 문서를 열지 못한다). 정상 엔티티(&amp; &lt; &gt; &quot; &apos; &#n; &#xh;)만 받는다
  const bareAmp = (s, at) => {
    const i = s.search(BARE_AMP);
    if (i >= 0) throw fail(`글 안의 '&' 는 &amp; 로 씁니다(받은 ${quote(s.slice(Math.max(0, i - 10), i + 10), 24)}) — ${where(at + i)}`);
  };
  for (const m of t.matchAll(TAG)) {
    const between = t.slice(last, m.index);
    if (/[<>]/u.test(between)) throw fail(`태그 꼴이 깨졌습니다 — ${where(last)}(글 안의 < > & 는 &lt; &gt; &amp; 로)`);
    if (!stack.length && between.trim()) throw fail(`문단 밖에 글이 있습니다: ${quote(between.trim(), 20)} — 맨 바깥에는 <hp:p> 문단만 둡니다`);
    bareAmp(between, last);
    last = m.index + m[0].length;
    const [, close, name, attrs, self] = m;
    bareAmp(attrs, m.index + 1 + close.length + name.length);
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 닫는 태그에는 속성·'/' 가 올 수 없다(예전: '</hp:t id="1">' 를 받아 깨진 XML 이 들어갔다)
    if (close && (attrs.trim() || self)) throw fail(`닫는 태그 꼴이 깨졌습니다(받은 ${quote(m[0], 40)}) — 닫는 태그는 </${name}> 꼴(속성 없이) · ${where(m.index)}`);
    if (close) {
      const top = stack.pop();
      if (top !== name) throw fail(`닫는 태그가 맞지 않습니다: </${name}>(열려 있는 태그 ${top ? `<${top}>` : '없음'}) — ${where(m.index)}`);
    } else {
      if (!stack.length) { if (name !== 'hp:p') throw fail(`맨 바깥 요소는 <hp:p> 문단이어야 합니다(받은 <${name}>) — 표·그림은 그것을 품은 문단째 줍니다`); tops++; }
      if (!self) stack.push(name);
    }
  }
  if (/[<>]/u.test(t.slice(last)) || t.slice(last).trim()) throw fail(`끝에 태그가 아닌 글이 있습니다 — ${where(last)}`);
  if (stack.length) throw fail(`닫히지 않은 태그가 있습니다: <${stack.at(-1)}>(모두 ${stack.length}개)`);
  if (!tops) throw fail('문단(<hp:p>)이 없습니다');
  if (/<hp:secPr\b/u.test(t)) throw fail("구역 정의(hp:secPr)는 xml 에 넣지 않습니다 — 새 구역·쪽 설정은 new_section:true 로 넣습니다(원본 구역의 용지·머리말·쪽 번호가 든다)");
  // 번호 참조 — 원본 문서의 머리에 있는 번호여야 한다(없는 번호는 깨진 문서가 된다)
  const cat = formattingCatalogReadOnly(source);
  const have = {
    charPrIDRef: new Set(cat.charProperties.map((c) => String(c.id))),
    paraPrIDRef: new Set(cat.paragraphProperties.map((p) => String(p.id))),
    styleIDRef: new Set(cat.styles.map((s) => String(s.id))),
    borderFillIDRef: new Set([...String(source.header?.xml || '').matchAll(/<hh:borderFill\b[^>]*\bid="(\d+)"/gu)].map((m) => m[1])),
  };
  const missing = [];
  for (const [attr, ids] of Object.entries(have)) {
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 번호는 두 따옴표 꼴 모두 본다(예전: 큰따옴표만 보아 홑따옴표로 준 없는 번호가 들어갔다)
    const used = new Set([...t.matchAll(idRefs(attr))].map((m) => m[1] ?? m[2]));
    const bad = [...used].filter((id) => !ids.has(id));
    if (bad.length) missing.push(`${attr} ${someOf(bad, 5)}`);
  }
  const pics = new Set([...t.matchAll(idRefs('binaryItemIDRef'))].map((m) => m[1] ?? m[2]));
  const badPic = [...pics].filter((id) => !source.binaryItem(id));
  if (badPic.length) missing.push(`binaryItemIDRef(그림) ${someOf(badPic, 5)}`);
  if (missing.length) throw fail(`원본 문서에 없는 번호를 가리킵니다 — ${missing.join(' · ')}. xml 의 번호는 그 원본(resource)의 것을 그대로 둡니다(글·줄·칸만 고친다 — 새 그림은 figure op 로 따로)`);
  return { xml: t, paragraphs: tops, tables: (t.match(/<hp:tbl\b/gu) || []).length, pictures: pics.size };
}

/** 원본의 본문 문단 범위 → 넣을 수 있는 꼴의 XML(줄 정보를 걷고, 구역 첫 문단이면 구역 정의·쪽 설정 부호를 걷는다) + 그 안 그림 파일 경로 */
export function rangeXml(source, from, to, detach) {
  const a = /^s(\d+)\/p(\d+)$/u.exec(String(from)); const b = /^s(\d+)\/p(\d+)$/u.exec(String(to || from));
  if (!a || !b || a[1] !== b[1]) throw fail(`XML 로 볼 범위가 한 구역의 본문 문단 범위가 아닙니다: ${from}..${to}`);
  const sec = source.sections[Number(a[1])];
  const lo = Number(a[2]); const hi = Number(b[2]);
  if (!sec || !sec.bodyParas[lo] || !sec.bodyParas[hi] || lo > hi) throw fail(`XML 로 볼 범위가 원본 본문 밖입니다: ${from}..${to}`);
  let xml = '';
  for (let i = lo; i <= hi; i++) { const x = sec.xml.slice(sec.bodyParas[i].start, sec.bodyParas[i].end); xml += i === 0 && detach ? detach(x).xml : x; }
  xml = xml.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/gu, '');
  const images = {};
  for (const id of new Set([...xml.matchAll(/\bbinaryItemIDRef="([^"]*)"/gu)].map((m) => m[1]))) { const item = source.binaryItem(id); if (item) images[id] = item.href; }
  return { xml, images };
}
