// [hwpx-cowork] 조각 뽑기(2026-12-03 — 기관 서식 skill, artifacts/agency-skill-macro-20261203 DESIGN §3.1, M1).
// 문서의 본문 문단 범위(제목 상자·로고 머리·강조 상자·기관 표가 든 문단)를 독립 HWPX 로 떼어 낸다 — insertDocumentAfter(insert_document)로
// 다른 문서에 그대로 끼울 수 있는 꼴. 구역 정의 문단은 쪽 설정만 남기고(머리말·꼬리말·쪽 번호·바탕쪽은 뺀다), 안 쓰는 그림 파일을 거둔다
// (M0 실측: 보도자료 제목 상자 조각 13.86MB → 0.34MB), 바뀌는 글(제목·날짜)은 누름틀로 바꿀 수 있다(fields — fill 로 채운다).
import { cloneContainerSync, docBytesSync } from '../toc.js';
import { escapeText, escapeAttr } from '../xmlscan.js';
import { EngineError } from '../errors.js';
import { pruneChartParts } from '../chart-parts.js';
import { applyEdits } from '../doc.js';
import { controlChildren, controlRemovalSpans, detachSectionSetup } from '../section-controls.js';
import { Section } from '../section.js';
import { agencySlotMarkerName as slotName, fillAgencyFieldSlots, planAgencyFieldFill } from './field-slots.js';

// 오류 끝에 붙이는 꼴(v3 insert_document — server/mcp2/ops.js INSERT_DOCUMENT_V3.sig 와 같은 인자)
const SIG = " — 꼴: {op:'insert_document', after, attachment_id, resource?, from?, to?}(from·to = 원본의 본문 문단 주소, from 이 앞)";

/** 구역 정의 문단 → 쪽 설정만 남긴 빈 문단(머리말·꼬리말·쪽 번호·바탕쪽 참조 없음) */
// [hwpx-cowork] 2026-12-03 외부 본보기 표만 옮길 때도 각 구역 첫 문단의 본문은 빼야 한다.
export function bareFirstParagraph(xml, sectionColumns) {
  const open = /^<hp:p\b[^>]*>/.exec(xml)[0];
  const secPr = (/<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(xml) || [''])[0]
    .replace(/<hp:masterPage\b[^>]*\/>/g, '').replace(/(\smasterPageCnt=")\d+(")/, '$10$2');
  const colPr = sectionColumns ?? (/<hp:ctrl>\s*<hp:colPr\b[^>]*\/>\s*<\/hp:ctrl>/.exec(xml) || [''])[0];
  const cp = (/<hp:run\b[^>]*\bcharPrIDRef="(\d+)"/.exec(xml) || [])[1] ?? '0';
  return `${open}<hp:run charPrIDRef="${cp}">${secPr}${colPr}</hp:run></hp:p>`;
}

/**
 * 짝이 범위 밖인 필드 표지를 뺀다(글은 남긴다) — 문단을 건너 이어진 필드(메모·하이퍼링크·누름틀 등)의 한쪽만 담긴 범위를 떼어 내면
 * fieldBegin/fieldEnd 짝이 깨져 반영 때 구조 검사(server/edit-verify.js V1 — '필드 시작의 끝 없음')에 걸린다(2026-12-03 보도자료 실제 Codex 실행)
 * → { xml, dropped }
 */
export function dropUnpairedFields(xml) {
  // [hwpx-cowork] 2026-12-04 공유 포장의 첫째·둘째 필드도 따로 찾는다. 범위 밖 짝 때문에 이웃 부호까지 빼지 않는다.
  if (!xml.includes('<hp:field')) return { xml, dropped: 0 };
  const sec = new Section(xml, 0), begins = new Set(), ends = new Set();
  for (const p of sec.paras) for (const a of controlChildren(sec,p)) {
    if (a.inner === 'hp:fieldBegin') begins.add(a.innerAttrs.get('id'));
    if (a.inner === 'hp:fieldEnd') ends.add(a.innerAttrs.get('beginIDRef'));
  }
  let dropped = 0;
  const spans = controlRemovalSpans(sec, a => {
    const remove = a.inner === 'hp:fieldBegin' ? !ends.has(a.innerAttrs.get('id')) : a.inner === 'hp:fieldEnd' && !begins.has(a.innerAttrs.get('beginIDRef'));
    if (remove) dropped++;
    return remove;
  });
  return { xml: applyEdits(xml, spans), dropped };
}

const clickHere =(id, fieldid, name) => {
  const rest = `Direction:wstring:${name.length}:${name} HelpState:wstring:0: `;
  return `<hp:ctrl><hp:fieldBegin id="${id}" type="CLICK_HERE" name="${escapeAttr(name)}" editable="1" dirty="1" zorder="-1" fieldid="${fieldid}" metaTag=""><hp:parameters cnt="3" name=""><hp:integerParam name="Prop">9</hp:integerParam><hp:stringParam name="Command" xml:space="preserve">${escapeText(`Clickhere:set:${rest.length}:${rest}`)}</hp:stringParam><hp:stringParam name="Direction">${escapeText(name)}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`;
};

/**
 * @param doc HwpxDoc(읽기만 — 사본에서 자른다)
 * @param opts.from 시작 본문 문단 주소 's0/p3', opts.to 끝(포함, 없으면 from 하나)
 * @param opts.fields [{ text, name, occurrence? }] — 범위 안(표 칸 포함) 글 text 의 occurrence 번째(0부터)를 이름 name 의 누름틀로(값 = 그 글)
 * @returns {{ bytes: Buffer, report: { paragraphs, tables, pictures, binaries, pruned, fields: [{name, ok}], bytes } }}
 */
/**
 * [hwpx-cowork] 2026-12-05 조각 HwpxDoc 사본을 ZIP 직렬화 없이 바로 만든다(buildSkeleton·makeFragment 재파싱 제거).
 */
export function extractSnippetDoc(doc, { from, to = null, fields = [], paragraphXml, retainSourceLines = false, skeleton = false, template = null } = {}) {
  const m1 = /^s(\d+)\/p(\d+)$/.exec(String(from || '')); const m2 = /^s(\d+)\/p(\d+)$/.exec(String(to || from || ''));
  if (!m1 || !m2) throw new EngineError('RANGE', `조각 범위 주소가 본문 문단 꼴('s0/p3')이 아닙니다: ${from}..${to}${SIG}`);
  if (m1[1] !== m2[1]) throw new EngineError('RANGE', `조각 범위가 다른 구역입니다: ${from}..${to} — 한 구역 안의 범위만 됩니다${SIG}`);
  const si = Number(m1[1]); const a = Number(m1[2]); const b = Number(m2[2]);
  const copy = new doc.constructor(cloneContainerSync(doc));
  const sec = copy.sections[si];
  if (!sec) throw new EngineError('RANGE', `원본에 구역 s${si} 가 없습니다(구역 ${copy.sections.length}개 — s0..s${copy.sections.length - 1})${SIG}`);
  if (a > b) throw new EngineError('RANGE', `조각 범위가 거꾸로입니다: ${from}..${to}(from 이 앞 문단)${SIG}`);
  if (!sec.bodyParas[b]) throw new EngineError('RANGE', `조각 범위가 원본 본문 밖입니다: ${from}..${to}(원본 s${si} 본문 문단 s${si}/p0..p${sec.bodyParas.length - 1})${SIG}`);
  const originalParagraphs = sec.bodyParas.length;
  const unfilled = template ? clearSlotMarks(copy, template.fill, {
    slots: template.slots, inScope: (section, p) => section.index === si && snippetParagraph(p, a, b),
  }) : [];
  const paras = sec.bodyParas;
  const filledEnd = b + paras.length - originalParagraphs;
  const p0 = sec.xml.slice(paras[0].start, paras[0].end);
  // [hwpx-cowork] 2026-12-04 단 너비·구분선이 있는 구역 정의와 같은 포장의 다른 부호를 따로 뽑는다.
  const columns = skeleton ? [...controlChildren(sec, paras[0])].find(a => a.inner === 'hp:colPr') : null;
  const sectionColumns = !skeleton ? undefined : columns ? '<hp:ctrl>' + sec.xml.slice(columns.innerStart, columns.elementEnd) + '</hp:ctrl>' : '';
  let body = '';
  for (let i = a; i <= filledEnd; i++) {
    const x = paragraphXml ?? sec.xml.slice(paras[i].start, paras[i].end);
    // [hwpx-cowork] 2026-12-04 뼈대의 첫 원문도 반복 부호를 기록한 뒤 뺀다. 표 칸 안 단 정의는 구역 정의와 구별한다.
    if (skeleton && i === 0) {
      const section = paras[i].anchors.find(a => a.name === 'hp:secPr');
      const spans = columns ? [{ start: columns.innerStart, end: columns.elementEnd }] : [];
      if (section) spans.push(section);
      body += applyEdits(x, spans.map(a => ({ start: a.start - paras[i].start, end: a.end - paras[i].start, insert: '' }))).replace(/<hp:ctrl\b[^>]*>\s*<\/hp:ctrl>/g,'');
    } else body += i === 0 ? detachSectionSetup(x).xml : x;
  }
  if (!retainSourceLines) body = body.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
  const unpaired = dropUnpairedFields(body); body = unpaired.xml;
  // 누름틀: 같은 <hp:t> 안에 든 글만(여러 run 에 걸친 글은 고르지 않는다 — report 에 ok:false)
  const fieldReport = [];
  if (fields.length) {
    const used = new Set([...copy.sections.map((s) => s.xml).join('').matchAll(/\s(?:id|instid|instId)="(\d{1,10})"/g)].map((m) => Number(m[1])));
    let cursor = Math.max(0, ...used);
    const fresh = () => { do cursor += 1; while (used.has(cursor)); used.add(cursor); return cursor; };
    for (const f of fields) {
      const want = escapeText(String(f.text)); let seen = -1; let ok = false;
      body = body.replace(/<hp:t>([^<]*)<\/hp:t>/g, (whole, inner) => {
        if (ok) return whole;
        const at = inner.indexOf(want); if (at < 0) return whole;
        seen += 1; if (seen !== (f.occurrence ?? 0)) return whole;
        ok = true;
        const id = fresh(); const fieldid = 100000000 + id;
        const before = inner.slice(0, at); const after = inner.slice(at + want.length);
        return `${before ? `<hp:t>${before}</hp:t>` : ''}${clickHere(id, fieldid, String(f.name))}<hp:t>${want}</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="${id}" fieldid="${fieldid}"/></hp:ctrl>${after ? `<hp:t>${after}</hp:t>` : ''}`;
      });
      fieldReport.push({ name: f.name, ok });
    }
  }
  const head = sec.xml.slice(0, paras[0].start); const tail = sec.xml.slice(paras.at(-1).end);
  sec.load(head + bareFirstParagraph(p0, sectionColumns) + body + tail);
  if (skeleton) copy.rebuildSections([sec]);
  // 다른 구역은 쪽 설정만 남긴 빈 구역으로(끼워 넣기는 구역 정의 문단을 넣지 않는다)
  for (const [i, s] of copy.sections.entries()) {
    if (skeleton || i === si) continue;
    const q = s.bodyParas; s.load(s.xml.slice(0, q[0].start) + bareFirstParagraph(s.xml.slice(q[0].start, q[0].end)) + s.xml.slice(q.at(-1).end));
  }
  // 바탕쪽 부분 파일을 거두고, 어디서도 쓰지 않는 그림 파일을 거둔다
  for (const name of [...copy.container.files.keys()].filter((n) => /^Contents\/masterpage\d+\.xml$/.test(n))) {
    copy.container.remove(name);
    copy.container.setText('Contents/content.hpf', copy.container.getText('Contents/content.hpf').replace(new RegExp(`<opf:item\\b[^>]*href="${name.replace(/[.]/g, '\\.')}"[^>]*/>`), ''));
  }
  const hpf = copy.container.getText('Contents/content.hpf') || '';
  const binIds = [...hpf.matchAll(/<opf:item\b[^>]*\bid="([^"]+)"[^>]*\bhref="BinData\/[^"]+"/g)].map((m) => m[1]);
  let pruned = 0; for (const id of binIds) if (copy.removeUnusedBinary(id)) pruned += 1;
  pruneChartParts(copy);
  const all = copy.sections.map((s) => s.xml).join('');
  return { doc: copy, report: { paragraphs: filledEnd - a + 1, tables: (body.match(/<hp:tbl\b/g) || []).length, pictures: (all.match(/<hp:pic\b/g) || []).length,
    binaries: binIds.length - pruned, pruned, fields: fieldReport, unpairedFieldsDropped: unpaired.dropped,
    ...(unfilled.length ? { unfilled_slots: unfilled } : {}) } };
}

export function extractSnippet(doc, opts = {}) {
  const { doc: copy, report } = extractSnippetDoc(doc, opts);
  const bytes = Buffer.from(docBytesSync(copy));
  return { bytes, report: { ...report, bytes: bytes.length } };
}

function snippetParagraph(p, first, last) {
  let inRunningText = false;
  while (p.parent) {
    inRunningText ||= p.container === 'hp:header' || p.container === 'hp:footer';
    p = p.parent;
  }
  return p.body != null && p.body >= first && p.body <= last && !(inRunningText && p.body === 0);
}

/** 표 열쇠 → 그 표를 품은 본문 문단 주소(조각 범위로 쓴다) */
export function tableOwnerRef(doc, tableKey) {
  const t = doc.tables().find((x) => x.key === tableKey);
  if (!t) throw new EngineError('NO_TABLE', `표가 없습니다: ${tableKey}`);
  return /^s\d+\/p\d+/.exec(t.ref)[0];
}

/**
 * [hwpx-cowork] 2026-12-03 칸 자리: fill 로 채우지 않은 {{이름}} 을 ○○○ 로(자리 표시 — 예시 값도 빈칸도 아니게) → 못 채운 이름들(넣기 영수증에 알린다)
 */
export function clearSlotMarks(doc, fill = [], { slots, inScope, paragraphMarker } = {}) {
  const plan = slots?.fields?.size ? planAgencyFieldFill(doc, fill, slots, inScope) : null;
  const names = plan?.unfilled || [];
  applyFill(doc, plan?.ordinary ?? fill, { unfilled: names, slots, inScope, protectedSpans: plan?.protectedSpans });
  if (plan) fillAgencyFieldSlots(doc, plan.native, { paragraphMarker });
  return names;
}

// [hwpx-cowork] 2026-12-03 occurrence는 원본 문서 차례다. 새 글에 같은 단어가 들어가도 다시 세지 않도록 모든 대상부터 고른다.
export function applyFill(doc, fill, { unfilled, slots, inScope, sameAdvances, protectedSpans } = {}) {
  const compact = s => String(s).replace(/\s+/gu, '');
  const refsByName = new Set(slots?.refs.values());
  const paras = doc.sections.flatMap(sec => sec.paras.filter(p => !p.hidden && !p.alt && p.chars.length && (!inScope || inScope(sec, p))).map(p => {
    const chars = p.chars.filter(c => !c.del);
    const positions = [], letters = [];
    chars.forEach((c, i) => {
      if (!compact(c.ch)) return;
      letters.push(c.ch);
      for (let k = 0; k < c.ch.length; k++) positions.push(i);
    });
    return { sec, p, chars, positions, text: letters.join('') };
  }));
  const byRef = new Map(paras.map(para => [para.p.ref, para]));
  const matches = (key, at, namedSlot) => {
    const out = [];
    const scoped = at == null ? paras : byRef.has(at) ? [byRef.get(at)] : [];
    for (const para of scoped) {
      const { chars, positions, text } = para;
      if (namedSlot && (slots.refs.get(para.p.ref) !== namedSlot || slotName(chars.map(c => c.ch).join('')) !== namedSlot)) continue;
      for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i + key.length)) {
        const a = positions[i], b = positions[i + key.length - 1];
        if (protectedSpans?.get(para.p.ref)?.some(([lo, hi]) => a < hi && lo <= b)) continue;
        const one = chars[a].t === chars[b].t;
        let left = a, right = b;
        while (left && chars[left - 1].t === chars[a].t && !compact(chars[left - 1].ch)) left--;
        while (right + 1 < chars.length && chars[right + 1].t === chars[b].t && !compact(chars[right + 1].ch)) right++;
        const wholeRun = one && chars[left - 1]?.t !== chars[a].t && chars[right + 1]?.t !== chars[a].t;
        out.push({ para, a, b, left, right, wholeRun, one, pos: chars[a].raw[0] });
      }
    }
    return out.sort((a, b) => a.para.sec.index - b.para.sec.index || a.pos - b.pos);
  };
  const edits = new Map(), used = new Map(), cache = new Map();
  const reflow = new Set();
  for (const [index, f] of (fill || []).entries()) {
    const key = compact(f.find);
    if (!key || /[\r\n]/.test(f.with)) throw new EngineError('FILL_SPEC', `fill[${index}]에는 찾을 글과 한 문단 안의 새 글을 주세요.`);
    const name = f.at == null ? slotName(String(f.find).trim()) : null;
    const namedSlot = refsByName.has(name) ? name : null;
    const scopeKey = JSON.stringify([f.at ?? null, namedSlot, key]);
    if (!cache.has(scopeKey)) cache.set(scopeKey, matches(key, f.at, namedSlot));
    const list = cache.get(scopeKey);
    const available = m => !(used.get(m.para) || []).some(([a, b]) => a <= m.b && m.a <= b);
    const m = f.occurrence == null ? (list.find(x => x.wholeRun && available(x)) || list.find(x => x.one && available(x)) || list.find(available))
      : list[Math.max(1, f.occurrence) - 1];
    if (!m || !available(m)) throw new EngineError('FILL_NOT_FOUND', `fill[${index}]의 「${String(f.find).slice(0, 40)}」을 원본 범위에서 고를 수 없습니다. occurrence는 예시 차례 1부터이며 같은 자리를 두 번 바꿀 수 없습니다.`);
    const { sec, chars } = m.para;
    // [hwpx-cowork] 2026-12-04 여러 모양에 걸친 칸 전체를 바꿀 때도 원본 양끝의 공백을 함께 바꾼다.
    const wholeParagraph = m.left === 0 && m.right === chars.length - 1;
    const trim = (m.wholeRun || wholeParagraph) && f.occurrence == null;
    const a = trim ? m.left : m.a, b = trim ? m.right : m.b;
    if (!used.has(m.para)) used.set(m.para, []);
    used.get(m.para).push([a, b]);
    if (!edits.has(sec)) edits.set(sec, []);
    // 고정폭 차례 글상자는 바뀐 부분의 실제 글자 폭이 같으면 원본 줄 시작을 유지한다.
    if (sameAdvances && m.para.p.lineseg && !reflow.has(m.para.p)) {
      const original = chars.slice(a, b + 1).map(c => c.ch).join('');
      if (!m.one || !sameAdvances(chars[a].t.run.charPr, original, String(f.with))) {
        const line = m.para.p.lineseg;
        edits.get(sec).push({ start: line.start, end: line.end, insert: '' });
        reflow.add(m.para.p);
      }
    }
    // [hwpx-cowork] 2026-12-04 모양이 섞인 부분 일치도 원래 글자의 XML 구간만 바꾼다. 공통 앞뒤 글과 사이의 0폭 부호는 그대로 두고
    // 새 글은 바뀐 글의 모양을 차례로 따른다. 더 긴 부분은 마지막 바뀐 글자의 모양이다.
    const replacement = [...String(f.with)];
    let left = a, right = b, first = 0, last = replacement.length;
    while (left <= right && first < last && chars[left].ch === replacement[first]) { left++; first++; }
    while (left <= right && first < last && chars[right].ch === replacement[last - 1]) { right--; last--; }
    if (left > right && first < last) {
      const pos = left > a ? chars[left - 1].raw[1] : chars[a].raw[0];
      edits.get(sec).push({ pos, insert: escapeText(replacement.slice(first, last).join('')) });
    }
    for (let i = left; i <= right;) {
      let j = i;
      while (j < right && chars[j + 1].raw[0] === chars[j].raw[1] && chars[j + 1].t === chars[i].t) j++;
      const end = j === right ? last : Math.min(last, first + j - i + 1);
      edits.get(sec).push({ start: chars[i].raw[0], end: chars[j].raw[1], insert: escapeText(replacement.slice(first, end).join('')) });
      first = end; i = j + 1;
    }
  }
  // [hwpx-cowork] 2026-12-03 원본에서 선택하지 않은 자리만 정리한다. 사용자가 새 글에 쓴 중괄호는 보존한다.
  if (unfilled) for (const para of paras) {
    if (used.has(para) || !para.text.startsWith('{{') || para.p.children.length || protectedSpans?.has(para.p.ref)) continue;
    const name = slotName(para.chars.map(c => c.ch).join(''));
    if (!name || (slots && !slots.names.has(name))) continue;
    if (refsByName.has(name) && slots.refs.get(para.p.ref) !== name) continue;
    if (!edits.has(para.sec)) edits.set(para.sec, []);
    for (const [i, c] of para.chars.entries()) edits.get(para.sec).push({ start: c.raw[0], end: c.raw[1], insert: i ? '' : '○○○' });
    unfilled.push(name);
  }
  for (const [sec, changes] of edits) {
    const xml = applyEdits(sec.xml, changes);
    sec.load(sameAdvances ? xml : xml.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ''));
  }
  return doc;
}
