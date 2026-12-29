// [hwpx-cowork] 조각 뽑기(2026-12-03 — 기관 서식 skill, artifacts/agency-skill-macro-20261203 DESIGN §3.1, M1).
// 문서의 본문 문단 범위(제목 상자·로고 머리·강조 상자·기관 표가 든 문단)를 독립 HWPX 로 떼어 낸다 — insertDocumentAfter(insert_document)로
// 다른 문서에 그대로 끼울 수 있는 꼴. 구역 정의 문단은 쪽 설정만 남기고(머리말·꼬리말·쪽 번호·바탕쪽은 뺀다), 안 쓰는 그림 파일을 거둔다
// (M0 실측: 보도자료 제목 상자 조각 13.86MB → 0.34MB), 바뀌는 글(제목·날짜)은 누름틀로 바꿀 수 있다(fields — fill 로 채운다).
import { cloneContainerSync, docBytesSync } from '../toc.js';
import { writeZipSync } from '../zip-sync.js';   // [hwpx-cowork] 2026-12-21 E-perf C6 — 조각 바이트는 읽을 때(snippetOut)
import { escapeText, escapeTextTabs, escapeAttr } from '../xmlscan.js';
import { EngineError, quote, someOf } from '../errors.js';
import { pruneChartParts } from '../chart-parts.js';
import { applyEdits } from '../doc.js';
import { controlChildren, controlRemovalSpans, detachSectionSetup } from '../section-controls.js';
import { Section } from '../section.js';
import { BoundedMemo, docContentKey, CONTENT_MEMO_OFF } from '../content-key.js';
import { shareDocSync, cloneContainerShared, zipImage } from '../doc-share.js';   // [hwpx-cowork] 2026-12-21 E-perf C5·C6 — 예시 사본을 다시 읽지 않고 · 조각을 ZIP 없이
import { agencySlotMarkerName as slotName, fillAgencyFieldSlots, planAgencyFieldFill } from './field-slots.js';
import { isFillOp } from './fill-ops.js';   // [hwpx-cowork] 2026-12-11 fill 의 op 항목(engine/agency/fill-ops.js — 글 바꾸기 앞에 따로 반영)
import { charOps } from '../diff.js';
import { setCharShapes } from '../formatting.js';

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
 * [hwpx-cowork] 2026-12-19 구역 첫 문단 XML 에서 구역 정의(hp:secPr)와 그 문단의 단 정의(hp:colPr)만 뗀다 — 머리말·꼬리말·쪽 번호 위치·감추기·새 번호·
 * 홀짝 쪽 시작은 제자리(표 칸 안 것도)에 둔다. 범위 넣기의 규칙 '범위 안의 부호는 제자리에 그대로 옮긴다'(L1 — 예전 detachSectionSetup 은 그 문단과 칸 안의
 * 쪽 설정 부호를 모두 걷어, 표지 칸 n5·n6 의 감추기 둘 중 하나만 startPart 가 다시 달고 새 번호는 잃었다 — 기관 서식 샘플 13·14·18·19)
 */
export function detachSectionDefinition(xml) {
  const sec = new Section(xml, 0);
  const p = sec.bodyParas[0];
  if (!p) return xml;
  const own = new Set(p.anchors.map((a) => a.start));
  const direct = p.anchors.filter((a) => a.name === 'hp:secPr' && a.end != null);
  const spans = [...direct, ...controlRemovalSpans(sec, (a) => own.has(a.start) && a.inner === 'hp:colPr')].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = []; let cursor = 0;
  for (const { start, end } of spans) { if (start < cursor) continue; kept.push(xml.slice(cursor, start)); cursor = end; }
  kept.push(xml.slice(cursor));
  const out = kept.join('').replace(/<hp:ctrl\b[^>]*>\s*<\/hp:ctrl>/g, '');
  // [hwpx-cowork] 2026-12-19 L1 N5 — 구역 정의를 뗀 뒤 빈 run 이 남으면 뺀다(다른 run 이 있을 때만): 남은 빈 run 이 빈 문단의 글자 모양이 되어
  // 구역 첫 빈 줄의 크기가 예시와 달랐다(08 예시 1pt → 15pt · 24 11pt → 18pt — 예시는 개체 run 의 글자 모양)
  // 그 문단 바로 아래 run 만(표 칸·글상자 안 문단의 빈 run 은 그 빈 줄의 글자 모양 — 건드리지 않는다)
  const s2 = new Section(out, 0); const q = s2.bodyParas[0];
  if (!q?.runs?.length) return out;
  const runSpans = q.runs.map((r) => {
    const o = s2.tokens[r.openTok]; const c = r.closeTok != null && r.closeTok !== r.openTok ? s2.tokens[r.closeTok] : null;
    return { start: o.start, end: c ? c.end : o.end, empty: !c || !out.slice(o.end, c.start).trim() };
  });
  const drop = runSpans.filter((x) => x.empty);
  if (!drop.length || drop.length === runSpans.length) return out;
  const parts = []; let at = 0;
  for (const x of drop) { parts.push(out.slice(at, x.start)); at = x.end; }
  parts.push(out.slice(at));
  return parts.join('');
}

/**
 * 짝이 범위 밖인 필드 표지를 뺀다(글은 남긴다) — 문단을 건너 이어진 필드(메모·하이퍼링크·누름틀 등)의 한쪽만 담긴 범위를 떼어 내면
 * fieldBegin/fieldEnd 짝이 깨져 반영 때 구조 검사(server/edit-verify.js V1 — '필드 시작의 끝 없음')에 걸린다(2026-12-03 보도자료 실제 Codex 실행)
 * → { xml, dropped }
 */
// [hwpx-cowork] 2026-12-20 H3 closeClickHere — 범위가 여러 문단 누름틀(CLICK_HERE)의 시작만 품으면(끝은 범위 뒤) 그 누름틀을 빼지 않고
// 범위 마지막 본문 문단 끝에서 닫는다(같은 id·fieldid 의 fieldEnd — 짝이 맞는 꼴). 예시의 본문 전체를 감싼 안내 누름틀('이곳을 마우스로 누르고 …')이
// 예시 답변·작성 AI 의 범위 넣기에서 사라지던 것(샘플 04·05·23 예시 답변 되살리기 — 예시 답변은 그 누름틀 안 문단들을 글 넣기·다른 범위로 나눠 낸다:
// 한 제안마다 V1 구조 검사를 받으므로 짝이 다른 제안에 걸칠 수는 없다). 누름틀이 덮는 끝 자리는 범위 끝으로 줄어든다(시작·이름·안내 글 속성은 그대로).
// 본문 문단 시작만 — 칸·글상자 안 문단의 누름틀, 범위 앞에서 시작한 누름틀의 끝 쪽, 다른 필드(하이퍼링크·책갈피 등)는 예전대로 뺀다.
// 한/글 미실측 가정: 한/글에서 이런 범위를 복사해 붙일 때의 꼴은 재지 않았다(이 꼴 자체 — 한 문단 안 시작·끝 짝 — 은 한/글이 늘 쓰는 꼴)
export function dropUnpairedFields(xml, { closeClickHere = false } = {}) {
  // [hwpx-cowork] 2026-12-04 공유 포장의 첫째·둘째 필드도 따로 찾는다. 범위 밖 짝 때문에 이웃 부호까지 빼지 않는다.
  if (!xml.includes('<hp:field')) return { xml, dropped: 0 };
  const sec = new Section(xml, 0), begins = new Set(), ends = new Set();
  const top = new Set(sec.bodyParas);
  const openBegins = [];   // [hwpx-cowork] 2026-12-20 H3 닫을 누름틀 { id, fieldid } — 문서 차례
  for (const p of sec.paras) for (const a of controlChildren(sec,p)) {
    if (a.inner === 'hp:fieldBegin') begins.add(a.innerAttrs.get('id'));
    if (a.inner === 'hp:fieldEnd') ends.add(a.innerAttrs.get('beginIDRef'));
  }
  if (closeClickHere) for (const p of sec.paras) for (const a of controlChildren(sec, p)) {
    if (a.inner !== 'hp:fieldBegin' || a.del || ends.has(a.innerAttrs.get('id')) || a.innerAttrs.get('type') !== 'CLICK_HERE' || !top.has(p)) continue;
    const id = a.innerAttrs.get('id'); const fieldid = a.innerAttrs.get('fieldid');
    if (/^\d+$/.test(String(id || '')) && /^\d+$/.test(String(fieldid ?? '0'))) openBegins.push({ id, fieldid: fieldid ?? '0', name: a.innerAttrs.get('name') ?? '' });
  }
  const closing = new Set(openBegins.map((b) => b.id));
  let dropped = 0;
  const spans = controlRemovalSpans(sec, a => {
    const remove = a.inner === 'hp:fieldBegin' ? !ends.has(a.innerAttrs.get('id')) && !closing.has(a.innerAttrs.get('id')) : a.inner === 'hp:fieldEnd' && !begins.has(a.innerAttrs.get('beginIDRef'));
    if (remove) dropped++;
    return remove;
  });
  let out = applyEdits(xml, spans);
  if (openBegins.length) {
    const closed = closeAtEnd(out, openBegins);
    if (closed != null) out = closed;
    else { dropped += openBegins.length; out = applyEdits(xml, controlRemovalSpans(sec, a => a.inner === 'hp:fieldBegin' ? !ends.has(a.innerAttrs.get('id')) : a.inner === 'hp:fieldEnd' && !begins.has(a.innerAttrs.get('beginIDRef')))); }
  }
  // [hwpx-cowork] 2026-12-21 Q1 — closed = 범위 끝에서 닫은 누름틀 { id, name }(닫지 못하고 뺐으면 없음 — 영수증 알림 fields_closed 의 근거)
  const ok = openBegins.length && !dropped0(out, openBegins);
  return { xml: out, dropped, ...(ok ? { closedFields: openBegins.length, closed: openBegins.map(({ id, name }) => ({ id, name })) } : {}) };
}
/** [hwpx-cowork] 2026-12-21 Q1 닫으려던 누름틀의 끝이 결과에 없으면(closeAtEnd 실패 — 시작째 뺐다) 참 */
const dropped0 = (xml, opens) => opens.some((b) => !xml.includes(`beginIDRef="${b.id}"`));
/** [hwpx-cowork] 2026-12-20 H3 범위 XML(본문 문단들) 마지막 본문 문단의 마지막 run 끝에 fieldEnd 들을 넣는다(나중에 연 것부터 — 겹친 짝이 엇갈리지 않게). 꼴을 못 찾으면 null */
function closeAtEnd(xml, opens) {
  const ends = opens.slice().reverse().map((b) => `<hp:ctrl><hp:fieldEnd beginIDRef="${b.id}" fieldid="${b.fieldid}"/></hp:ctrl>`).join('');
  const m = /(<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>)?<\/hp:p>\s*$/u.exec(xml);
  if (!m) return null;
  const head = xml.slice(0, m.index);
  if (head.endsWith('</hp:run>')) return head.slice(0, -'</hp:run>'.length) + ends + '</hp:run>' + xml.slice(m.index);
  const self = /<hp:run\b([^>]*?)\/>$/u.exec(head);
  if (self) return head.slice(0, self.index) + `<hp:run${self[1]}>${ends}</hp:run>` + xml.slice(m.index);
  return null;
}

/**
 * [hwpx-cowork] 2026-12-21 Q1(사용자 결정 1-A) 범위 끝에서 닫은 누름틀마다 예시(범위를 뜬 문서 — fill 의 op 뒤 주소)에서 덮던 문단과 이 넣기에서 덮는 문단
 * → [{ name, from, example_to, to, example, here }] (주소 = 본문 문단 's0/p3'; 끝을 못 찾으면 그 누름틀은 싣지 않는다). 막지 않는다 — 영수증 한 줄(server/mcp2/service.js fieldsClosedNote)
 */
function closedFieldSpans(sec, closed, si, b) {
  if (!sec) return [];
  const x = sec.xml, paras = sec.bodyParas;
  const at = (pos) => (pos < 0 ? -1 : paras.findIndex((p) => p.start <= pos && pos < p.end));
  const out = [];
  for (const { id, name } of closed) {
    const bi = at(x.search(new RegExp(`<hp:fieldBegin\\b[^>]*\\sid="${id}"`, 'u')));
    const ei = at(x.search(new RegExp(`<hp:fieldEnd\\b[^>]*beginIDRef="${id}"`, 'u')));
    if (bi < 0 || ei < bi || b < bi || ei <= b) continue;
    out.push({ name, from: `s${si}/p${bi}`, example_to: `s${si}/p${ei}`, to: `s${si}/p${b}`, example: ei - bi + 1, here: b - bi + 1 });
  }
  return out;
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
// [hwpx-cowork] 2026-12-19 keepPageParts — 범위가 구역 첫 문단에서 시작해도 그 문단의 쪽 설정 부호(머리말·꼬리말·쪽 번호·감추기·새 번호)를 제자리에 둔다
// (insert_document 의 범위 넣기 — engine/page-layout.js. 리본 매크로 등 다른 길은 예전대로 걷는다)
export function extractSnippetDoc(doc, { from, to = null, fields = [], paragraphXml, retainSourceLines = false, skeleton = false, template = null, keepPageParts = false } = {}) {
  const m1 = /^s(\d+)\/p(\d+)$/.exec(String(from || '')); const m2 = /^s(\d+)\/p(\d+)$/.exec(String(to || from || ''));
  if (!m1 || !m2) throw new EngineError('RANGE', `조각 범위 주소가 본문 문단 꼴('s0/p3')이 아닙니다: ${from}..${to}${SIG}`);
  if (m1[1] !== m2[1]) throw new EngineError('RANGE', `조각 범위가 다른 구역입니다: ${from}..${to} — 한 구역 안의 범위만 됩니다${SIG}`);
  const si = Number(m1[1]); const a = Number(m1[2]); const b = Number(m2[2]);
  // [hwpx-cowork] 2026-12-21 E-perf C5 — 사본은 원본의 읽은 구역을 함께 쓴다(engine/doc-share.js — 결과는 new doc.constructor(cloneContainerSync(doc)) 와 같다)
  const copy = shareDocSync(doc);
  const sec = copy.sections[si];
  if (!sec) throw new EngineError('RANGE', `원본에 구역 s${si} 가 없습니다(구역 ${copy.sections.length}개 — s0..s${copy.sections.length - 1})${SIG}`);
  if (a > b) throw new EngineError('RANGE', `조각 범위가 거꾸로입니다: ${from}..${to}(from 이 앞 문단)${SIG}`);
  if (!sec.bodyParas[b]) throw new EngineError('RANGE', `조각 범위가 원본 본문 밖입니다: ${from}..${to}(원본 s${si} 본문 문단 s${si}/p0..p${sec.bodyParas.length - 1})${SIG}`);
  const originalParagraphs = sec.bodyParas.length;
  const unfilled = template ? clearSlotMarks(copy, template.fill, {
    slots: template.slots, inScope: (section, p) => section.index === si && snippetParagraph(p, a, b), notes: template.notes,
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
    } else body += i === 0 ? (keepPageParts ? detachSectionDefinition(x) : detachSectionSetup(x).xml) : x;
  }
  if (!retainSourceLines) body = body.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
  const unpaired = dropUnpairedFields(body, { closeClickHere: true }); body = unpaired.xml;   // [hwpx-cowork] 2026-12-20 H3 여러 문단 누름틀의 시작만 든 범위는 범위 끝에서 닫는다
  const closedFields = unpaired.closed ? closedFieldSpans(doc.sections[si], unpaired.closed, si, b) : [];   // [hwpx-cowork] 2026-12-21 Q1 줄어든 덮는 범위 — 영수증 알림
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
    binaries: binIds.length - pruned, pruned, fields: fieldReport, unpairedFieldsDropped: unpaired.dropped, ...(unpaired.closedFields ? { fieldsClosedAtEnd: unpaired.closedFields } : {}),
    ...(closedFields.length ? { fields_closed: closedFields } : {}),
    ...(unfilled.length ? { unfilled_slots: unfilled } : {}) } };
}

// [hwpx-cowork] 2026-12-11 같은 원본(내용 열쇠 — engine/content-key.js)·같은 범위·같은 fill 이면 앞서 만든 조각을 다시 쓴다. 영수증 미리 보기·제안 만들기 검사·
// 반영 흉내가 같은 예시 범위 조각을 세 번(조각마다 예시 전체 사본을 읽어) 만들던 것. 조각은 원본 내용과 이 값들로만 정해진다(같은 바이트 — 시험
// tests/master_cache.test.mjs). 실패는 기억하지 않는다(늘 새로 해서 같은 오류)
// [hwpx-cowork] 2026-12-21 E-perf C6 — 덩이 = 조각 묶음의 파일(ZIP 바이트가 아니라 — 다시 열 때 ZIP 을 풀지 않는다, engine/doc-share.js zipImage). 덩이마다 머리(2.8MB)를 따로 들던 것:
// 30쪽 시행지침 예시에서 32MB 한도에 덩이 10개뿐이라 반영 흉내(예시 끼우기 71개를 차례로 — 작업 집합이 한도보다 커 LRU 가 늘 밀어낸다)에서 적중 49/실패 513.
// 큰 글 바이트는 같은 글이면 한 벌이고(cloneContainerShared), 셈(chars 칸 = 바이트)은 덩이들이 붙잡은 서로 다른 바이트 배열의 크기 합이다(함께 쓰는 배열은 한 번)
class SnippetMemo extends BoundedMemo {
  constructor(name, limits) { super(name, limits); this.refs = new Map(); }
  set(key, value) {
    if (CONTENT_MEMO_OFF || key == null) return value;
    const old = this.map.get(key); if (old) { this.map.delete(key); this._release(old.value); }
    this._hold(value); this.map.set(key, { value, chars: 0 });
    while (this.map.size > this.limits.entries || (this.chars > this.limits.chars && this.map.size > 1)) {
      const [k, v] = this.map.entries().next().value; this.map.delete(k); this._release(v.value); this.counts.evicted++;
    }
    return value;
  }
  clear() { super.clear(); this.refs.clear(); }
  _hold(v) { for (const a of new Set(v.image.files.values())) { const n = this.refs.get(a) || 0; if (!n) this.chars += a.byteLength; this.refs.set(a, n + 1); } }
  _release(v) { for (const a of new Set(v.image.files.values())) { const n = this.refs.get(a) - 1; if (n > 0) this.refs.set(a, n); else { this.refs.delete(a); this.chars -= a.byteLength; } } }
}
const snippetMemo = new SnippetMemo('snippets', { entries: 1024, chars: 128 << 20 });
const slotsKey = (slots) => slots ? [[...(slots.names || [])], [...(slots.refs || [])], [...(slots.fields || [])]] : null;
function snippetKey(doc, opts) {
  const base = docContentKey(doc); if (!base) return null;
  const { from, to = null, fields = [], paragraphXml, retainSourceLines = false, skeleton = false, template = null, keepPageParts = false, ...rest } = opts;   // [hwpx-cowork] 2026-12-19 keepPageParts 도 열쇠에
  // 열쇠에 다 담지 못하는 값(모르는 칸·template 의 fill·slots 밖 칸)이 있으면 기억하지 않는다
  // [hwpx-cowork] 2026-12-11 template.notes 는 입력이 아니라 알림을 받는 칸(fill_notes) — 열쇠에서 빼고 기억에 그 알림을 함께 둔다(extractSnippet)
  if (Object.keys(rest).length || (template && Object.keys(template).some((k) => k !== 'fill' && k !== 'slots' && k !== 'notes'))) return null;
  try {
    return `${base}|${JSON.stringify([from, to, fields, paragraphXml ?? null, retainSourceLines, skeleton, template ? [template.fill ?? null, slotsKey(template.slots)] : null, !!keepPageParts])}`;
  } catch { return null; }
}

// [hwpx-cowork] 2026-12-21 E-perf C6 — 돌려주는 것: bytes(조각 HWPX 바이트 — 무압축 ZIP, 예전과 같은 바이트, 처음 읽을 때 만든다) · report · container()(있으면 —
// containerFromBytesSync(bytes) 와 같은 새 컨테이너를 ZIP 없이, 파일 바이트는 함께 쓴다). 왕복이 같다고 말할 수 없는 조각은 예전처럼 바이트만
const snippetOut = (image, bytes, report) => {
  let b = bytes;
  return { get bytes() { return (b ??= Buffer.from(writeZipSync(image.make()))); }, report, ...(image ? { container: () => image.make() } : {}) };
};
export function extractSnippet(doc, opts = {}) {
  const key = snippetKey(doc, opts);
  const notes = Array.isArray(opts.template?.notes) ? opts.template.notes : null;
  const hit = snippetMemo.get(key);
  if (hit) { if (notes) notes.push(...hit.notes); return snippetOut(hit.image, null, structuredClone(hit.report)); }
  const at = notes ? notes.length : 0;
  const { doc: copy, report } = extractSnippetDoc(doc, opts);
  const image = zipImage(cloneContainerShared(copy).container);
  if (!image) { const bytes = Buffer.from(docBytesSync(copy)); return { bytes, report: { ...report, bytes: bytes.length } }; }   // 예전 길(기억하지 않음 — 드문 꼴)
  const out = snippetOut(image, null, { ...report, bytes: image.byteLength });
  if (key) snippetMemo.set(key, { image, report: structuredClone(out.report), notes: notes ? notes.slice(at) : [] });
  return out;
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
  // [hwpx-cowork] 2026-12-11 오류 자리: 이 문서에 있는 표 열쇠를 함께
  if (!t) { const keys = doc.tables().filter((x) => !x.hidden).map((x) => x.key); throw new EngineError('NO_TABLE', `표가 없습니다: ${tableKey}(${keys.length ? `문서의 표 열쇠: ${someOf(keys, 8)}` : '문서에 표가 없습니다'})`); }
  return /^s\d+\/p\d+/.exec(t.ref)[0];
}

/**
 * [hwpx-cowork] 2026-12-03 칸 자리: fill 로 채우지 않은 {{이름}} 을 ○○○ 로(자리 표시 — 예시 값도 빈칸도 아니게) → 못 채운 이름들(넣기 영수증에 알린다)
 */
export function clearSlotMarks(doc, fill = [], { slots, inScope, paragraphMarker, notes } = {}) {
  const plan = slots?.fields?.size ? planAgencyFieldFill(doc, fill, slots, inScope) : null;
  const names = plan?.unfilled || [];
  applyFill(doc, plan?.ordinary ?? fill, { unfilled: names, slots, inScope, protectedSpans: plan?.protectedSpans, indexes: plan?.ordinaryIndex, notes });
  if (plan) fillAgencyFieldSlots(doc, plan.native, { paragraphMarker });
  return names;
}

/** 글자 모양 id → { bold, look }. look = 굵기·자간·id 를 뺀 charPr XML(글꼴·크기·장평·기울임·밑줄·색이 같으면 같은 값) */
function charPrLooks(doc) {
  const xml = doc.header?.xml || '';
  const memo = new Map();
  return (id) => {
    if (!memo.has(id)) {
      const m = new RegExp(`<hh:charPr\\b[^>]*?\\bid="${String(id).replace(/\D/g, '')}"[^>]*>([\\s\\S]*?)</hh:charPr>`).exec(xml);
      memo.set(id, m
        ? { bold: /<hh:bold\b/.test(m[1]), look: m[0].replace(/\sid="[^"]*"/, '').replace(/<hh:bold\b[^>]*\/>/g, '').replace(/<hh:spacing\b[^>]*\/>/g, '') }
        : { bold: false, look: `#${id}` });
    }
    return memo.get(id);
  };
}

/**
 * [hwpx-cowork] 2026-12-07 글 덩어리의 바탕 글자 모양 id(사용자 지시 — 칸·새 글의 글자 크기는 그 단어·문장이 일관되게 쓰는 크기로).
 * 앞뒤 빈칸만 든 run·첫 run 이 아니라 빈칸을 뺀 글자 수로 고른다. 역할 스타일 학습(style-from.js paragraphStyleFormat)과 같은 셈:
 * 굵기·자간만 다른 모양은 한 묶음 → 글자가 가장 많은 묶음(글꼴·크기가 정해진다) → 그 안에서 굵은 글자가 85% 이하면 굵지 않은 모양,
 * 넘으면 굵은 모양 가운데 글자가 가장 많은 id(같으면 앞에 나온 것). 빈칸뿐이면 null.
 */
export function baseCharPr(doc, chars) {
  const counts = new Map();
  for (const c of chars) {
    if (c.inline || !String(c.ch ?? '').trim()) continue;
    const id = String(c.run?.charPr ?? '0');
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  if (!counts.size) return null;
  const shape = charPrLooks(doc);
  const groups = new Map();
  for (const [id, n] of counts) {
    const { look } = shape(id);
    if (!groups.has(look)) groups.set(look, { n: 0, ids: [] });
    const g = groups.get(look); g.n += n; g.ids.push([id, n]);
  }
  const most = (list, n) => list.reduce((best, cur) => (n(cur) > n(best) ? cur : best));
  const { n: total, ids } = most([...groups.values()], (g) => g.n);
  const boldN = ids.filter(([id]) => shape(id).bold).reduce((s, [, n]) => s + n, 0);
  const pool = boldN > 0 && boldN < total && boldN / total <= 0.85 ? ids.filter(([id]) => !shape(id).bold) : ids;
  return most(pool, ([, n]) => n)[0];
}

/**
 * [hwpx-cowork] 2026-12-29 예시 문단을 통째로 새 글로 바꾸는 fill 의 replace(op) 앞에서 그 문단의 글자 모양을 바탕 모양 하나로 고른다. {find, with} 꼴은 12-07 부터 '모양이 섞인
 * 구간의 새 글은 바탕 모양 하나로'(applyFill)인데 op 꼴(12-11)은 보통 바꾸기의 셈(engine/format-projection.js — 옛 글과 맞은 글자·바뀐 자리의 모양을 잇는다)이라, 예시와 전혀 다른
 * 글을 넣으면 예시의 굵은 자리가 새 글에 흩어졌고 runs 로 굵은 자리를 정확히 줘도 나머지 조각에 남았다(네 경로 실험 1라운드 — Codex 상자 2개·Antigravity 상자 4개).
 * 문장을 조금 고친 바꾸기는 그대로 둔다 — 실제 채우기 85건에서 같은 글자의 몫은 새로 쓴 글 30% 미만, 고친 글 70% 이상이고 그 사이는 없었다. 낱말이 끊기지 않는 같은
 * 앞머리(글머리 기호)·꼬리는 제 모양을 지킨다. 고르게 했으면 true
 */
const SAME_SHARE = 0.4;
export function settleRewrite(doc, ref, text) {
  const fc = Section.visibleChars(doc.resolve(ref).p, 'final'); const old = fc.map((c) => c.ch); const neu = Array.from(String(text ?? ''));
  const ink = (list) => list.filter((ch) => ch.trim()).length;
  if (!ink(neu) || new Set(fc.filter((c) => c.ch.trim()).map((c) => String(c.run?.charPr ?? '0'))).size < 2) return false;
  const gone = new Set(); for (const op of charOps(old.join(''), neu.join(''))) for (let i = op.start; i < op.end; i++) gone.add(i);
  if (ink(old.filter((_, i) => !gone.has(i))) / Math.max(ink(old), ink(neu)) >= SAME_SHARE) return false;
  const base = baseCharPr(doc, fc); if (base == null) return false;
  const word = (ch) => ch != null && /[\p{L}\p{N}]/u.test(ch); const cut = (list, i) => word(list[i - 1]) && word(list[i]);   // 낱말 가운데인가
  let a = 0; while (a < old.length && a < neu.length && old[a] === neu[a]) a++;
  while (a && (cut(old, a) || cut(neu, a))) a--;
  let z = 0; while (z < old.length - a && z < neu.length - a && old[old.length - 1 - z] === neu[neu.length - 1 - z]) z++;
  while (z && (cut(old, old.length - z) || cut(neu, neu.length - z))) z--;
  setCharShapes(doc, ref, a, old.length - z, base);
  return true;
}

// [hwpx-cowork] 2026-12-03 occurrence는 원본 문서 차례다. 새 글에 같은 단어가 들어가도 다시 세지 않도록 모든 대상부터 고른다.
// [hwpx-cowork] 2026-12-11 with 의 줄바꿈 = 그 문단을 같은 모양으로 늘린다(30쪽 공고문 실측 — 제안요청서 뼈대의 글 문단 357개를 새 주제로 쓰려면 목록 줄 수가
// 예시와 달라야 했는데 fill 이 한 문단 한 줄만 받아 막혔다). find 가 그 문단 글 전체(앞뒤 빈칸 빼고)이고 개체·조판 부호가 없는 문단일 때만 —
// 첫 줄은 그 자리에, 둘째 줄부터는 그 문단 바로 뒤에 같은 문단 모양·스타일·바탕 글자 모양의 새 문단(표 칸 안이면 같은 칸). added 에 [{sec, index, count}]
// (구역 차례·fill 앞 sec.paras 차례·늘린 수)를 적는다 — 부르는 쪽이 fill 앞 주소를 옮길 때(engine/agency/skeleton.js)
// [hwpx-cowork] 2026-12-11 notes: 같은 글이 범위에 여러 곳인데 occurrence 없이 일부만 바꾼 항목 알림(영수증 fill_notes — 예전에는 한 곳만 바꾸고 조용했다, 8회 실험 34건).
// op 항목(isFillOp — {op:…})은 건너뛴다(engine/agency/fill-ops.js 가 먼저 반영했다). 차례(fill[k])는 받은 목록 그대로
export function applyFill(doc, fill, { unfilled, slots, inScope, sameAdvances, protectedSpans, indexes, added, notes } = {}) {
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
  const loose = new Map();   // [hwpx-cowork] 2026-12-11 occurrence 없이 고른 항목 — 찾는 자리(scopeKey)별 { find, idx, list }
  // [hwpx-cowork] 2026-12-13 막히면(fillRetry) 앞 항목 하나를 다른 자리로 보내 처음부터 다시 고른다 — 고르기만 다시 하고(편집·자리 기록을 비운다) 문서는 끝에 한 번 바꾼다
  const avoid = new Map(); const byIndex = new Map(); let rounds = 0; const moved = [];
  const addedLen = added?.length ?? 0;
  for (;;) {
    edits.clear(); used.clear(); cache.clear(); reflow.clear(); loose.clear(); byIndex.clear();
    if (added) added.length = addedLen;
    try {
      for (const [k, f] of (fill || []).entries()) {
        if (isFillOp(f)) continue;
        // [hwpx-cowork] 2026-12-11 오류 자리: 받은 fill 의 몇째 항목인지(누름틀 자리를 따로 뺀 목록이면 원래 차례 — indexes)
        const index = indexes?.[k] ?? k;
        const key = compact(f.find);
        if (!key) throw new EngineError('FILL_SPEC', `fill[${index}]에는 찾을 글을 주세요(find 가 비었습니다 — 받은 ${quote(String(f.find ?? ''))}).`);
        const lines = String(f.with ?? '').split(/\r\n|\r|\n/);
        const name = f.at == null ? slotName(String(f.find).trim()) : null;
        const namedSlot = refsByName.has(name) ? name : null;
        const scopeKey = JSON.stringify([f.at ?? null, namedSlot, key]);
        if (!cache.has(scopeKey)) cache.set(scopeKey, matches(key, f.at, namedSlot));
        const list = cache.get(scopeKey);
        if (f.occurrence == null) { if (!loose.has(scopeKey)) loose.set(scopeKey, { find: f.find, idx: [], list }); loose.get(scopeKey).idx.push(index); }
        const available = m => !(used.get(m.para) || []).some(([a, b]) => a <= m.b && m.a <= b)
          && !(f.occurrence == null && (avoid.get(index) || []).some((s) => s.para === m.para && s.a <= m.b && m.a <= s.b));
        byIndex.set(index, { f, list });
        const m = f.occurrence == null ? (list.find(x => x.wholeRun && available(x)) || list.find(x => x.one && available(x)) || list.find(available))
          : list[Math.max(1, f.occurrence) - 1];
        if (!m || !available(m)) {
          // [hwpx-cowork] 2026-12-11 오류 자리: 범위 안에 몇 곳이 있었는지·어느 앞 항목이 그 자리를 이미 바꿨는지
          const scope = f.at != null ? `at ${f.at}${byRef.has(f.at) ? '' : '(범위 안 글 문단이 아님)'} 안` : namedSlot ? `등록 자리 「${namedSlot}」 문단` : '원본 범위';
          const taken = (x) => (used.get(x.para) || []).find(([a, b]) => a <= x.b && x.a <= b)?.[2];
          const why = !list.length ? `${scope}에 그 글이 없습니다`
            : m ? `${scope}의 ${f.occurrence}번째 자리는 앞 fill[${taken(m)}] 이 이미 바꿨습니다`
            : f.occurrence != null ? `occurrence ${f.occurrence} — ${scope}에 ${list.length}곳뿐입니다`
            : `${scope}의 ${list.length}곳을 앞 fill[${[...new Set(list.map(taken))].join('·')}] 이 이미 바꿨습니다`;
          // [hwpx-cowork] 2026-12-13 occurrence 없는 앞 항목이 이 글의 자리 가운데를 먼저 가져갔고 그 앞 항목에 다른 자리가 있으면, 그 앞 항목을 다른 자리로 보내고
          // 처음부터 다시 고른다(실험 e3-cc: fill[196] 「근로자 고용 계획」이 fill[197] 「유급근로자 고용 계획(…)」 안의 글을 먼저 가져가 fill[197] 이 FILL_NOT_FOUND).
          // 막힐 때만 하는 길이라 지금 되는 fill 의 결과는 같다
          const retry = f.occurrence != null || !list.length ? null : list.flatMap((c) => {
            const y = taken(c); const Y = byIndex.get(y);
            return Y && Y.f.occurrence == null && Y.list.length > 1 ? [{ index: y, span: { para: c.para, a: c.a, b: c.b } }] : [];
          })[0];
          throw Object.assign(new EngineError('FILL_NOT_FOUND', `fill[${index}]의 ${quote(String(f.find))}을 원본 범위에서 고를 수 없습니다(${why}). occurrence는 예시 차례 1부터이며 같은 자리를 두 번 바꿀 수 없습니다.`), { fillItem: f, ...(retry ? { fillRetry: retry } : {}) });   // fillItem — 여러 구역 범위 넣기가 그 항목을 다른 조각으로(engine/page-layout.js)
        }
        const { sec, chars } = m.para;
        let splitAt = null;   // [hwpx-cowork] 2026-12-11 문단 일부의 줄바꿈 = replace 처럼 바꾼 글 바로 뒤에서 문단을 나눈다(아래 — 바꿀 끝 b 를 정한 뒤)
        if (lines.length > 1) {
          const p = m.para.p;
          const rest = chars.filter((c, i) => (i < m.a || i > m.b) && compact(c.ch));
          const why = (p.members?.length || 0) > 1 ? '합쳐진 문단입니다'
            : !rest.length && (p.children?.length || p.anchors.some((x) => x.kind === 'ctrl')) ? '그 문단에 개체·조판 부호가 있습니다(문단 글 전체를 바꿀 때 같은 모양의 빈 문단을 늘린다 — 일부만 find 로 주면 그 뒤에서 나눈다)' : null;
          if (why) throw Object.assign(new EngineError('FILL_SPEC', `fill[${index}] with 의 줄바꿈(⏎)으로 문단을 늘리거나 나누지 못합니다 — ${why}(${p.ref}). 여러 문단은 문단마다 fill 항목 하나로.`), { fillItem: f });
          const open = /^<hp:p\b[^>]*>/.exec(sec.xml.slice(p.start, p.start + 4000))?.[0] || '';
          const at = (k, d) => (new RegExp(`\\s${k}="([^"]*)"`).exec(open) || [])[1] ?? d;
          const cp = baseCharPr(doc, chars.slice(m.a, m.b + 1)) ?? String(chars[m.a].run?.charPr ?? '0');
          const clone = (line) => `<hp:p id="0" paraPrIDRef="${at('paraPrIDRef', '0')}" styleIDRef="${at('styleIDRef', '0')}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${cp}">${line ? `<hp:t>${escapeTextTabs(line)}</hp:t>` : ''}</hp:run></hp:p>`;
          if (!edits.has(sec)) edits.set(sec, []);
          if (!rest.length) edits.get(sec).push({ pos: p.end, insert: lines.slice(1).map(clone).join('') });
          else splitAt = { p, clone, open: `<hp:p id="0" paraPrIDRef="${at('paraPrIDRef', '0')}" styleIDRef="${at('styleIDRef', '0')}" pageBreak="0" columnBreak="0" merged="0">` };
          added?.push({ sec: sec.index, index: sec.paras.indexOf(p), count: lines.length - 1 });
        }
        // [hwpx-cowork] 2026-12-04 여러 모양에 걸친 칸 전체를 바꿀 때도 원본 양끝의 공백을 함께 바꾼다.
        // [hwpx-cowork] 2026-12-07 단 원래 앞·뒤 여백 공백은 새 글이 그쪽에 스스로 공백을 줄 때(또는 새 글이 빈 글 — 지우기일 때)만 바꾸고,
        // 아니면 남긴다(사용자 지시 — 조각 전체를 바꿀 때도 여백 공백을 지킨다; 실측: 과기정통부 공고 skill 「본문 후속 장 머리 띠」의
        // 제목 앞 빈칸이 사라져 3~7장 제목이 번호 상자에 붙었다).
        const wholeParagraph = m.left === 0 && m.right === chars.length - 1;
        const trim = (m.wholeRun || wholeParagraph) && f.occurrence == null;
        const w = lines[0];
        const a = trim && (!w || /^\s/u.test(w)) ? m.left : m.a, b = trim && (!w || /\s$/u.test(w)) ? m.right : m.b;
        if (!used.has(m.para)) used.set(m.para, []);
        used.get(m.para).push([a, b, index]);
        if (!edits.has(sec)) edits.set(sec, []);
        // 고정폭 차례 글상자는 바뀐 부분의 실제 글자 폭이 같으면 원본 줄 시작을 유지한다.
        if (sameAdvances && m.para.p.lineseg && !reflow.has(m.para.p)) {
          const original = chars.slice(a, b + 1).map(c => c.ch).join('');
          if (!m.one || lines.length > 1 || !sameAdvances(chars[a].t.run.charPr, original, w)) {
            const line = m.para.p.lineseg;
            edits.get(sec).push({ start: line.start, end: line.end, insert: '' });
            reflow.add(m.para.p);
          }
        }
        // [hwpx-cowork] 2026-12-04 모양이 섞인 부분 일치도 원래 글자의 XML 구간만 바꾼다. 공통 앞뒤 글과 사이의 0폭 부호는 그대로 두고
        // 새 글은 바뀐 글의 덩어리를 차례로 채운다. 더 긴 부분은 마지막 덩어리에 들어간다(모양이 섞였을 때는 아래 2026-12-07 규칙).
        const replacement = [...w];
        let left = a, right = b, first = 0, last = replacement.length;
        while (left <= right && first < last && chars[left].ch === replacement[first]) { left++; first++; }
        while (left <= right && first < last && chars[right].ch === replacement[last - 1]) { right--; last--; }
        // [hwpx-cowork] 2026-12-07 글자 모양이 섞인 구간이면 남기는 공통 앞·뒤 글이 낱말 가운데에서 끊기지 않게 줄인다 — 우연히 같은 글자 한두 개
        // (실측: 「…있음」 → 「…않음」의 「음」)가 원래 모양으로 남아 새 문장에 다른 모양이 붙지 않게. 빈칸·탭·문장 부호에서 끊긴 공통 글
        // (「☞ 」·「【붙임】」·「…\t5」)은 그대로 남긴다. 모양이 하나뿐인 바꾸기는 종전과 같다.
        const wordCh = (ch) => /[\p{L}\p{N}]/u.test(String(ch ?? ''));
        const wordAt = (k) => !chars[k].inline && wordCh(chars[k].ch);
        const shapes = new Set(chars.slice(a, b + 1).filter((c) => !c.inline && String(c.ch ?? '').trim()).map((c) => String(c.run?.charPr ?? '0')));
        if (shapes.size > 1) {
          while (left > a && wordAt(left - 1) && ((left <= right && wordAt(left)) || (first < last && wordCh(replacement[first])))) { left--; first--; }
          while (right < b && wordAt(right + 1) && ((right >= left && wordAt(right)) || (first < last && wordCh(replacement[last - 1])))) { right++; last++; }
        }
        // [hwpx-cowork] 2026-12-07 새 글의 탭은 hp:tab 요소로 — 바뀌는 구간의 원래 탭(너비·점선 채움)을 차례로 다시 쓴다(escapeTextTabs)
        const tabs = chars.slice(left, right + 1).filter(c => c.inline === 'hp:tab')
          .map(c => sec.xml.slice(c.raw[0], c.raw[1]).replace(/\s*\/?>$/, '/>'));
        if (left > right && first < last) {
          const pos = left > a ? chars[left - 1].raw[1] : chars[a].raw[0];
          edits.get(sec).push({ pos, insert: escapeTextTabs(replacement.slice(first, last).join(''), tabs) });
        }
        const segs = [];   // 바뀌는 구간을 같은 글 요소의 이어진 글자 덩어리로 나눈다
        for (let i = left; i <= right;) {
          let j = i;
          while (j < right && chars[j + 1].raw[0] === chars[j].raw[1] && chars[j + 1].t === chars[i].t) j++;
          segs.push([i, j]); i = j + 1;
        }
        // [hwpx-cowork] 2026-12-07 바뀌는 구간에 글자 모양이 섞여 있으면 새 글은 그 구간의 바탕 모양(baseCharPr) 덩어리에만 쓰고 다른 모양
        // 덩어리는 비운다(사이의 0폭 부호는 그대로). 종전처럼 글자 차례로 모양을 이어받으면 새 문장에 굵은 글씨가 흩어졌다
        // (사용자 지시 — 실측: 과기정통부 공고 skill 「지원 목적 요약 상자」 ☞ 문장). 모양이 하나뿐이면 종전과 같다.
        const cp = ([i]) => String(chars[i].run?.charPr ?? '0');
        const base = new Set(segs.map(cp)).size > 1 ? baseCharPr(doc, chars.slice(left, right + 1)) : null;
        const keep = base == null ? segs : segs.filter((s) => cp(s) === base);
        for (const seg of segs) {
          const [i, j] = seg;
          let insert = '';
          if (keep.includes(seg)) {
            const end = seg === keep.at(-1) ? last : Math.min(last, first + j - i + 1);
            insert = escapeTextTabs(replacement.slice(first, end).join(''), tabs);
            first = end;
          }
          edits.get(sec).push({ start: chars[i].raw[0], end: chars[j].raw[1], insert });
        }
        // 나눔은 바꾼 글 편집들 뒤에(같은 자리에 넣는 새 글이 앞 반에 들게 — applyEdits 는 같은 자리를 받은 차례로)
        if (splitAt) {
          // [hwpx-cowork] 2026-12-11 문단 일부 + 줄바꿈(사용자 지시 — replace 와 같은 규칙): 첫 줄은 그 자리에, 가운데 줄은 새 문단(같은 문단 모양·스타일),
          // 마지막 줄은 바꾼 글 뒤의 원래 글(꼬리 — 글자 모양·개체째) 문단 머리에 둔다(server/service.js 여러 문단 바꿈과 같은 꼴, 변경 추적 없이)
          const T = chars[b].t; const x = chars[b].raw[1];
          if (!T || T.selfclose || x < T.openEnd || x > T.closeStart) throw Object.assign(new EngineError('FILL_SPEC', `fill[${index}] with 의 줄바꿈(⏎): ${splitAt.p.ref} 에서 바꾼 글 뒤를 나눌 글 자리를 찾지 못했습니다 — 한 줄로 바꾸거나 문단 글 전체를 find 로`), { fillItem: f });
          const runOpen = sec.xml.slice(T.run.start, sec.xml.indexOf('>', T.run.start) + 1);
          edits.get(sec).push({ pos: x, insert: `</hp:t></hp:run></hp:p>${lines.slice(1, -1).map(splitAt.clone).join('')}${splitAt.open}${runOpen}<hp:t>${escapeTextTabs(lines.at(-1))}` });
          if (sameAdvances && splitAt.p.lineseg && !reflow.has(splitAt.p)) { edits.get(sec).push({ start: splitAt.p.lineseg.start, end: splitAt.p.lineseg.end, insert: '' }); reflow.add(splitAt.p); }
        }
      }
      break;
    } catch (e) {
      const r = e?.fillRetry;
      if (!r || ++rounds > 12) { if (e && 'fillRetry' in e) delete e.fillRetry; throw e; }
      avoid.set(r.index, [...(avoid.get(r.index) || []), r.span]);
      moved.push([r.index, e.fillItem]);
    }
  }
  if (notes) for (const [y, by] of moved) {
    const Y = byIndex.get(y);
    notes.push(`fill[${y}] ${quote(String(Y?.f.find ?? ''), 30)}: 처음 고른 자리가 뒤 항목 ${quote(String(by?.find ?? ''), 30)} 의 글 안이라 그 자리는 뒤 항목에 두고 같은 글의 다른 자리를 바꿨다 — 자리를 정하려면 occurrence`);
  }
  // [hwpx-cowork] 2026-12-11 같은 글이 여러 곳인데 occurrence 없이 일부만 바꾼 항목 — 남은 자리를 occurrence 번호로 알린다(영수증 fill_notes)
  if (notes) for (const g of loose.values()) {
    if (g.list.length < 2) continue;
    const left = g.list.map((x, i) => [x, i + 1]).filter(([x]) => !(used.get(x.para) || []).some(([a, b]) => a <= x.b && x.a <= b));
    if (!left.length) continue;
    notes.push(`fill[${g.idx.join('·')}] ${quote(g.find, 30)}: 범위에 ${g.list.length}곳 — ${g.list.length - left.length}곳만 바꾸고 occurrence ${someOf(left.map(([, i]) => i), 6)} 자리는 원본 글 그대로 두었다(그 자리도 바꾸려면 fill 항목을 더하거나 occurrence 로, 모두 같은 글로는 fill 에 {op:'replace_all', find, with})`);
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
