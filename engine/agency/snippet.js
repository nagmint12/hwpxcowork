// [hwpx-cowork] 조각 뽑기(2026-12-03 — 기관 서식 skill, artifacts/agency-skill-macro-20261203 DESIGN §3.1, M1).
// 문서의 본문 문단 범위(제목 상자·로고 머리·강조 상자·기관 표가 든 문단)를 독립 HWPX 로 떼어 낸다 — insertDocumentAfter(insert_document)로
// 다른 문서에 그대로 끼울 수 있는 꼴. 구역 정의 문단은 쪽 설정만 남기고(머리말·꼬리말·쪽 번호·바탕쪽은 뺀다), 안 쓰는 그림 파일을 거둔다
// (M0 실측: 보도자료 제목 상자 조각 13.86MB → 0.34MB), 바뀌는 글(제목·날짜)은 누름틀로 바꿀 수 있다(fields — fill 로 채운다).
import { containerFromBytesSync, docBytesSync } from '../toc.js';
import { escapeText, escapeAttr } from '../xmlscan.js';
import { EngineError } from '../errors.js';

// 오류 끝에 붙이는 꼴(v3 insert_document — server/mcp2/ops.js INSERT_DOCUMENT_V3.sig 와 같은 인자)
const SIG = " — 꼴: {op:'insert_document', after, attachment_id, resource?, from?, to?}(from·to = 원본의 본문 문단 주소, from 이 앞)";

/** 구역 정의 문단 → 쪽 설정만 남긴 빈 문단(머리말·꼬리말·쪽 번호·바탕쪽 참조 없음) */
function bareFirstParagraph(xml) {
  const open = /^<hp:p\b[^>]*>/.exec(xml)[0];
  const secPr = (/<hp:secPr\b[\s\S]*?<\/hp:secPr>/.exec(xml) || [''])[0]
    .replace(/<hp:masterPage\b[^>]*\/>/g, '').replace(/(\smasterPageCnt=")\d+(")/, '$10$2');
  const colPr = (/<hp:ctrl>\s*<hp:colPr\b[^>]*\/>\s*<\/hp:ctrl>/.exec(xml) || [''])[0];
  const cp = (/<hp:run\b[^>]*\bcharPrIDRef="(\d+)"/.exec(xml) || [])[1] ?? '0';
  return `${open}<hp:run charPrIDRef="${cp}">${secPr}${colPr}</hp:run></hp:p>`;
}
/** 구역 정의 문단의 글·개체만 남긴 보통 문단(구역 정의·단·머리말·꼬리말·쪽 번호 조판 부호를 뺀다) */
function firstParagraphContent(xml) {
  return xml.replace(/<hp:secPr\b[\s\S]*?<\/hp:secPr>/, '')
    .replace(/<hp:ctrl>\s*<hp:(?:colPr|pageNum|pageHiding|newNum)\b[^>]*\/>\s*<\/hp:ctrl>/g, '')
    .replace(/<hp:ctrl>\s*<hp:(header|footer)\b[\s\S]*?<\/hp:\1>\s*<\/hp:ctrl>/g, '');
}

/**
 * 짝이 범위 밖인 필드 표지를 뺀다(글은 남긴다) — 문단을 건너 이어진 필드(메모·하이퍼링크·누름틀 등)의 한쪽만 담긴 범위를 떼어 내면
 * fieldBegin/fieldEnd 짝이 깨져 반영 때 구조 검사(server/edit-verify.js V1 — '필드 시작의 끝 없음')에 걸린다(2026-12-03 보도자료 실제 Codex 실행)
 * → { xml, dropped }
 */
export function dropUnpairedFields(xml) {
  const begins = new Set([...xml.matchAll(/<hp:fieldBegin\b[^>]*\sid="([^"]+)"/g)].map((m) => m[1]));
  const ends = new Set([...xml.matchAll(/<hp:fieldEnd\b[^>]*\sbeginIDRef="([^"]+)"/g)].map((m) => m[1]));
  let dropped = 0;
  let out = xml.replace(/<hp:ctrl>\s*<hp:fieldBegin\b([^>]*?)(\/>|>[\s\S]*?<\/hp:fieldBegin>)\s*<\/hp:ctrl>/g, (all, a) => {
    const id = (/\sid="([^"]+)"/.exec(a) || [])[1];
    if (id != null && !ends.has(id)) { dropped++; return ''; }
    return all;
  });
  out = out.replace(/<hp:ctrl>\s*<hp:fieldEnd\b([^>]*)\/>\s*<\/hp:ctrl>/g, (all, a) => {
    const ref = (/\sbeginIDRef="([^"]+)"/.exec(a) || [])[1];
    if (ref != null && !begins.has(ref)) { dropped++; return ''; }
    return all;
  });
  return { xml: out, dropped };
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
export function extractSnippet(doc, { from, to = null, fields = [] } = {}) {
  const m1 = /^s(\d+)\/p(\d+)$/.exec(String(from || '')); const m2 = /^s(\d+)\/p(\d+)$/.exec(String(to || from || ''));
  if (!m1 || !m2) throw new EngineError('RANGE', `조각 범위 주소가 본문 문단 꼴('s0/p3')이 아닙니다: ${from}..${to}${SIG}`);
  if (m1[1] !== m2[1]) throw new EngineError('RANGE', `조각 범위가 다른 구역입니다: ${from}..${to} — 한 구역 안의 범위만 됩니다${SIG}`);
  const si = Number(m1[1]); const a = Number(m1[2]); const b = Number(m2[2]);
  const copy = new doc.constructor(containerFromBytesSync(docBytesSync(doc)));
  const sec = copy.sections[si];
  if (!sec) throw new EngineError('RANGE', `원본에 구역 s${si} 가 없습니다(구역 ${copy.sections.length}개 — s0..s${copy.sections.length - 1})${SIG}`);
  if (a > b) throw new EngineError('RANGE', `조각 범위가 거꾸로입니다: ${from}..${to}(from 이 앞 문단)${SIG}`);
  if (!sec.bodyParas[b]) throw new EngineError('RANGE', `조각 범위가 원본 본문 밖입니다: ${from}..${to}(원본 s${si} 본문 문단 s${si}/p0..p${sec.bodyParas.length - 1})${SIG}`);
  const paras = sec.bodyParas;
  const p0 = sec.xml.slice(paras[0].start, paras[0].end);
  let body = '';
  for (let i = a; i <= b; i++) {
    const x = sec.xml.slice(paras[i].start, paras[i].end);
    body += i === 0 ? firstParagraphContent(x) : x;
  }
  body = body.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
  const unpaired = dropUnpairedFields(body); body = unpaired.xml;
  // 누름틀: 같은 <hp:t> 안에 든 글만(여러 run 에 걸친 글은 고르지 않는다 — report 에 ok:false)
  const used = new Set([...copy.sections.map((s) => s.xml).join('').matchAll(/\s(?:id|instid|instId)="(\d{1,10})"/g)].map((m) => Number(m[1])));
  let cursor = Math.max(0, ...used);
  const fresh = () => { do cursor += 1; while (used.has(cursor)); used.add(cursor); return cursor; };
  const fieldReport = [];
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
  const head = sec.xml.slice(0, paras[0].start); const tail = sec.xml.slice(paras.at(-1).end);
  sec.load(head + bareFirstParagraph(p0) + body + tail);
  // 다른 구역은 쪽 설정만 남긴 빈 구역으로(끼워 넣기는 구역 정의 문단을 넣지 않는다)
  for (const [i, s] of copy.sections.entries()) {
    if (i === si) continue;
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
  const bytes = Buffer.from(docBytesSync(copy));
  const all = copy.sections.map((s) => s.xml).join('');
  return { bytes, report: { paragraphs: b - a + 1, tables: (body.match(/<hp:tbl\b/g) || []).length, pictures: (all.match(/<hp:pic\b/g) || []).length,
    binaries: binIds.length - pruned, pruned, fields: fieldReport, unpairedFieldsDropped: unpaired.dropped, bytes: bytes.length } };
}

/** 표 열쇠 → 그 표를 품은 본문 문단 주소(조각 범위로 쓴다) */
export function tableOwnerRef(doc, tableKey) {
  const t = doc.tables().find((x) => x.key === tableKey);
  if (!t) throw new EngineError('NO_TABLE', `표가 없습니다: ${tableKey}`);
  return /^s\d+\/p\d+/.exec(t.ref)[0];
}

/**
 * [hwpx-cowork] 2026-12-03 insert_document 의 fill: 끼울 사본(doc — 고친다) 안의 글을 넣기 전에 바꾼다(글자 모양 그대로 — 같은 <hp:t> 안 글만,
 * 표 칸·글상자 안 글 포함). fill = [{ find, with, occurrence? }] — occurrence(0부터)는 사본 안 차례. 못 찾으면 그 항목 오류(FILL_NOT_FOUND)
 */
export function applyFill(doc, fill) {
  const SIGF = " — 꼴: fill:[{find:'예시 글 그대로', with:'새 글', occurrence?}](find 는 한 글자 모양 덩어리 안의 글 — read 로 본 예시 범위의 글을 그대로)";
  for (const [k, f] of (fill || []).entries()) {
    if (/[\r\n]/.test(String(f.with))) throw new EngineError('FILL_SPEC', `fill[${k}].with 에 줄바꿈은 넣을 수 없습니다(한 문단 안 글만)${SIGF}`);
    const want = escapeText(String(f.find)); const repl = escapeText(String(f.with));
    let seen = -1; let done = false;
    for (const sec of doc.sections) {
      if (done) break;
      const xml = sec.xml.replace(/<hp:t>([^<]*)<\/hp:t>/g, (whole, inner) => {
        if (done) return whole;
        let from = 0;
        for (;;) {
          const at = inner.indexOf(want, from); if (at < 0) return whole;
          seen += 1;
          if (seen === (f.occurrence ?? 0)) { done = true; return `<hp:t>${inner.slice(0, at)}${repl}${inner.slice(at + want.length)}</hp:t>`; }
          from = at + want.length;
        }
      });
      if (done) sec.load(xml.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ''));
    }
    if (!done) throw new EngineError('FILL_NOT_FOUND', `fill[${k}]: 넣을 범위에서 「${String(f.find).slice(0, 40)}」${f.occurrence ? `(${f.occurrence}번째)` : ''} 를 찾지 못했습니다${SIGF}`);
  }
  return doc;
}
