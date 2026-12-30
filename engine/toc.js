// [hwpx-cowork] 서버의 차례(TABLEOFCONTENTS 필드) 다루기 — 차례 자리 찾기·차례 문단 바꿔 끼우기·차례 문단 역할(스타일 고르기).
// 차례를 다시 만드는 일(항목 모으기·쪽 번호)은 편집기 엔진(rhwp — vendor/rhwp/src/document_core/commands/toc.rs)이 한다 — server/toc-engine.js 가
// 이 문서의 HWPX 를 엔진에 넣어 새로 고친 뒤 차례 문단만 이 문서로 옮긴다(engine 쪽 서식 번호는 importFormattingRefs 로 이 문서 번호로).
import { Section } from './section.js';
import { HwpxContainer } from './container.js';
import { writeZipSync, readZipSync, DOC_READ_LIMITS } from './zip-sync.js';
import { importFormattingRefs, characterShapeEdits, projectTextFormats } from './formatting.js';
import { decodeEntities, scan, attr, escapeAttr } from './xmlscan.js';
import { applyEdits } from './doc.js';
import { controlChildren } from './codes.js'; // [hwpx-cowork] 2026-12-04 본문 차례의 표지와 표 칸·메모 안 필드를 구별한다.

/** 구역의 최상위 물리 문단 [{ start, end, rec(본문 기록), k(기록 안 member 번호), last(기록의 마지막 member) }] — 편집기 엔진의 문단 번호와 같다 */
export function physicalParas(sec) {
  const out = [];
  for (const rec of sec.bodyParas) {
    const ms = Section.members(rec);
    ms.forEach((m, k) => out.push({ start: m.start, end: m.end, rec, k, last: k === ms.length - 1 }));
  }
  return out;
}

/**
 * 문서의 차례 목록 → [{ sec, start, end(물리 문단 번호 — 필드 시작·끝 문단), fieldId, command, startRef, endRef }].
 * 필드 끝을 못 찾은 차례는 뺀다
 */
export function tocRegions(doc) {
  const out = [];
  doc.sections.forEach((sec, si) => {
    if (!sec.xml.includes('TABLEOFCONTENTS')) return;
    const phys = physicalParas(sec);
    const starts = new Map();
    for (let i = 0; i < phys.length; i++) {
      const q = phys[i];
      for (const a of controlChildren(sec, q.rec)) {
        if (a.innerStart < q.start || a.innerStart >= q.end) continue;
        if (a.inner === 'hp:fieldBegin' && a.innerAttrs.get('type') === 'TABLEOFCONTENTS') {
          const fieldId = a.innerAttrs.get('id');
          if (!fieldId) continue;
          const cmd = /<hp:stringParam\b[^>]*\bname="Command"[^>]*>([\s\S]*?)<\/hp:stringParam>/.exec(sec.xml.slice(a.innerStart, a.elementEnd));
          starts.set(fieldId, { sec: si, start: i, fieldId, command: cmd ? decodeEntities(cmd[1]) : '', startRef: q.rec.ref });
        } else if (a.inner === 'hp:fieldEnd') {
          const id = a.innerAttrs.get('beginIDRef');
          if (starts.has(id)) { out.push({ ...starts.get(id), end: i, endRef: q.rec.ref }); starts.delete(id); }
        }
      }
    }
  });
  return out;
}

/** 차례 자리의 XML(첫 문단 시작 ~ 마지막 문단 끝) */
export function regionXml(doc, reg) {
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
  return sec.xml.slice(phys[reg.start].start, phys[reg.end].end);
}

/** 차례 자리를 다른 문단 XML 로 바꿔 끼운다(구역을 다시 읽는다) */
export function replaceRegion(doc, reg, xml) {
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
  sec.load(sec.xml.slice(0, phys[reg.start].start) + xml + sec.xml.slice(phys[reg.end].end));
}

/** 이 문서의 지금 모습을 HWPX 바이트로(동기 — 무압축 ZIP). 편집기 엔진에 넣을 때 쓴다 */
export function docBytesSync(doc) {
  return writeZipSync(cloneContainerSync(doc));
}

/**
 * [hwpx-cowork] 2026-12-20 오래 두는 사본(기관 서식 skill 묶음의 예시·뼈대 — server/agency-skill.js)의 HWPX 바이트 = 압축한 ZIP.
 * 무압축 사본은 190쪽 시행지침의 본문 XML(머리 2.8MB + 본문 5.7MB)만으로 묶음 자료 하나 한도 8MB 를 넘었다(압축하면 0.4MB — 원본 한글 문서도 압축 꼴)
 */
export function docBytesPackedSync(doc) {
  return writeZipSync(cloneContainerSync(doc), { deflate: true });
}

/** [hwpx-cowork] 2026-12-20 이미 만든 HWPX 바이트(무압축 사본)를 압축한 꼴로 — 읽기는 문서 열기 한도 안에서 */
export function packHwpxSync(bytes) {
  return writeZipSync(readZipSync(bytes, DOC_READ_LIMITS), { deflate: true });
}

/** [hwpx-cowork] 2026-12-05 ZIP 직렬화·역직렬화 없이 메모리에서 컨테이너 사본을 만든다(조각·뼈대·예시 복제 성능). */
export function cloneContainerSync(doc) {
  const files = new Map(doc.container.files);
  const enc = new TextEncoder();
  files.set('Contents/header.xml', enc.encode(doc.header.xml));
  doc.sections.forEach((s, i) => files.set(doc.sectionNames[i], enc.encode(s.xml)));
  return new HwpxContainer(files, [...doc.container.order]);
}

/** HWPX 바이트 → 컨테이너(동기) */
// [2026-12-11] 동기 열기도 한도 안에서(engine/zip-sync.js DOC_READ_LIMITS — 기록보다 크게 풀리는 자료·한도 넘는 묶음은 거절)
export function containerFromBytesSync(bytes) { return readZipSync(bytes, DOC_READ_LIMITS); }

/** 다른 문서(source — 편집기 엔진이 새로 고친 사본)의 차례 문단 XML 을 이 문서 서식 번호로 */
export function importRegionXml(doc, source, srcReg) {
  return importFormattingRefs(doc, source, regionXml(source, srcReg));
}

/**
 * 차례 문단 하나의 역할 — 한/글 표준서식 마무리(skill/hwpx-standard-report/scripts/hwpx_finalize.py)와 같은 규칙:
 * '<제목 차례>'·'<표 차례>'·'<그림 차례>'·'<수식 차례>' → head, 표·그림·수식 항목 → item, 장(1.·부록·제1장·I.) → l1, 절(1)·1.1) → l2,
 * 소절(가.·1.1.1·(1)) → l3, 빈 문단 → null. 항목 글은 탭 앞까지 본다
 */
export function tocRole(text) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  if (/^<(제목|표|그림|수식)\s*차례>$/.test(t)) return 'head';
  const body = t.split('\t')[0].trim();
  if (/^[[<(]?\s*(표|그림|수식)\s*\d+/.test(body)) return 'item';
  if (/^(\d+\.(?!\d)|부록\.?|제\s*\d+\s*[장편부]|[IVX]+\.)(\s|$)/.test(body) || body === '부록') return 'l1';
  if (/^(\d+\)|\d+\.\d+\.?(?!\d)|제\s*\d+\s*절)(\s|$)/.test(body)) return 'l2';
  if (/^([가-하]\.|\d+\.\d+\.\d+\.?|\([가-하\d]+\)|[가-하]\))(\s|$)/.test(body)) return 'l3';
  return 'l1';
}

/** 차례 스타일 기본 이름(앞 것부터 찾는다 — 표준서식은 붙여 쓰고 한/글 기본은 띄어 쓴다) */
export const TOC_STYLE_NAMES = {
  title: ['차례제목', '차례 제목'], level1: ['차례1', '차례 1'], level2: ['차례2', '차례 2'], level3: ['차례3', '차례 3'],
};

const xmlAttr = (xml, key) => { const t = scan(xml).find(t => t.type === 'open' || t.type === 'selfclose'); return t && attr(xml, t, key); };
function setTocAttrs(tag, patch) {
  for (const [key, value] of Object.entries(patch)) {
    if (value == null) continue;
    const re = new RegExp(`\\s${key}="[^"]*"`); const valueXml = ` ${key}="${escapeAttr(String(value))}"`;
    tag = re.test(tag) ? tag.replace(re, () => valueXml) : tag.replace(/\/?>(?![\s\S])/, end => valueXml + end);
  }
  return tag;
}
// [hwpx-cowork] 2026-12-04 항목마다 구역 전체를 다시 복사하지 않고, 원래 주소에서 바뀐 구간만 한 번에 잇는다.
const applyTocEdits = (xml, edits) => applyEdits(xml, edits.map(e => ({ start: e.start, end: e.end, insert: e.text })));
function tocRows(xml) {
  const sec = new Section(`<hs:sec>${xml}</hs:sec>`, 0);
  return sec.bodyParas.map(p => {
    const text = Section.text(p); const x = sec.xml.slice(p.start, p.end);
    const tab = /<hp:tab\b[^>]*\/>/.exec(x)?.[0];
    const link = /<hp:stringParam\b[^>]*\bname="Command"[^>]*>\?#(\d+);0;(\d+);/.exec(x);
    return { sec, p, xml: x, text, body: text.split('\t')[0], role: tocRole(text), tab,
      key: link ? `${link[2]}:${link[1]}` : null,
      entry: !!tab && /\t[^\t\n]+$/.test(text),
      styleId: xmlAttr(x, 'styleIDRef'), paraPrId: xmlAttr(x, 'paraPrIDRef'),
      chars: Section.visibleChars(p).map(c => c.run?.charPr),
      charIds: [...new Set(p.runs.map(r => r.charPr))],
    };
  });
}
function namedTocStyle(doc, role) {
  const keys = { head: ['title'], l1: ['level1'], l2: ['level2', 'level1'], l3: ['level3', 'level2', 'level1'], item: ['level1'] };
  for (const key of keys[role] || []) for (const name of TOC_STYLE_NAMES[key]) {
    const s = doc.header.style({ name });
    if (s && doc.header.block('paraPr', s.paraPr) && doc.header.block('charPr', s.charPr)) return s;
  }
  return null;
}
function validRowFormat(doc, row) {
  return !!doc.header.block('style', row.styleId) && !!doc.header.block('paraPr', row.paraPrId)
    && row.charIds.every(id => !!doc.header.block('charPr', id));
}

/**
 * 새 차례를 원문 서식 번호로 가져온 뒤 기존 항목의 직접 서식을 보존한다.
 * 링크 대상/제목이 같은 항목 우선, 새 항목은 같은 역할의 기존 항목 또는 문서에 실제 정의된 차례 스타일을 쓴다.
 * 안내 문구(탭·쪽 번호 없는 일반 글)는 템플릿으로 쓰지 않는다. 원문 문단은 변경하지 않는다(헤더에는 가져온 정의만 추가).
 */
/**
 * [hwpx-cowork] 2026-12-30 차례 첫 줄(머리)의 글 — 엔진·한/글이 만드는 '<제목 차례>' 를 기관 서식의 '목 차' 등으로 바꿔 쓴 문서가 많다. 새로 고치면 그 글과 꼴이 풀렸다(클라우드 실험).
 * tocHeading = 지금 머리 글(만든 그대로면 null), setTocHeading = 첫 '<제목 차례>' 를 그 글로 바꾼다(→ 바꿨으면 그 문단의 물리 차례)
 */
const headRow = (rows) => (rows[0] && !rows[0].entry && !rows[0].tab && rows[0].text.trim() && [...rows[0].text.trim()].length <= 30 ? rows[0] : null);
export function tocHeading(doc, reg) {
  const row = headRow(tocRows(regionXml(doc, reg))); const t = row?.text.trim();
  return t && !/^<(제목|표|그림|수식)\s*차례>$/.test(t) ? t : null;
}
export function setTocHeading(doc, reg, text) {
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
  for (let i = reg.start; i <= reg.end; i++) {
    const x = sec.xml.slice(phys[i].start, phys[i].end); const next = x.replace(/(<hp:t\b[^>]*>)&lt;제목\s*차례&gt;(<\/hp:t>)/, (m, a, b) => `${a}${escapeText(text)}${b}`);
    if (next === x) continue;
    sec.load(sec.xml.slice(0, phys[i].start) + next + sec.xml.slice(phys[i].end)); return i;
  }
  return null;
}
const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function preserveTocFormatting(doc, beforeReg, source, srcReg) {
  const old = tocRows(regionXml(doc, beforeReg)); const custom = headRow(old); if (custom) custom.role = 'head';
  const imported = importRegionXml(doc, source, srcReg); const rows = tocRows(imported);
  const receipt = { preserved: 0, inherited: 0, restored: 0, generated: 0 };
  const edits = [];
  // [hwpx-cowork] 2026-12-04 새로 고칠 때도 예전 항목의 유효한 서식을 한 번만 읽는다. 같은 열쇠·제목·역할이면 예전의 첫 항목을 따른다.
  const index = rows => {
    const key = new Map(), body = new Map(), role = new Map();
    for (const r of rows) {
      if (r.key && !key.has(r.key)) key.set(r.key, r);
      if (!body.has(r.body)) body.set(r.body, r);
      if (!role.has(r.role)) role.set(r.role, r);
    }
    return { key, body, role };
  };
  const valid = old.filter(r => validRowFormat(doc, r));
  const entries = index(valid.filter(r => r.entry)), heads = index(valid.filter(r => r.role === 'head'));
  for (const row of rows) {
    if (!row.role) continue;
    const candidates = row.entry ? entries : heads;
    const same = candidates.key.get(row.key) || candidates.body.get(row.body);
    const template = same || candidates.role.get(row.role);
    const style = !template && namedTocStyle(doc, row.role);
    if (!template && !style) { receipt.generated++; continue; }
    receipt[same ? 'preserved' : template ? 'inherited' : 'restored']++;
    const p = row.p; const sec = row.sec; const t = sec.tokens[p.openTok];
    let paraPrId = template?.paraPrId ?? style.paraPr;
    // 이름으로 복구한 스타일에 탭 정의가 없으면 엔진이 만든 오른쪽 탭 정의만 이식한다.
    if (style && row.entry) {
      const pp = doc.header.block('paraPr', paraPrId); const tabId = xmlAttr(pp, 'tabPrIDRef');
      const tabDef = doc.header.block('tabPr', tabId) || '';
      if (!/type="RIGHT"|autoTabRight="1"/.test(tabDef)) {
        const generatedTab = xmlAttr(doc.header.block('paraPr', row.paraPrId), 'tabPrIDRef');
        if (doc.header.block('tabPr', generatedTab)) paraPrId = doc.header.addItem('paraProperties', 'paraPr', pp.replace(/^<hh:paraPr\b[^>]*>/, tag => setTocAttrs(tag, { tabPrIDRef: generatedTab })));
      }
    }
    const patch = { styleIDRef: template?.styleId ?? style.styleId, paraPrIDRef: paraPrId };
    if (same) for (const key of ['pageBreak', 'columnBreak']) patch[key] = xmlAttr(same.xml, key);
    const local = [{ start: t.start, end: t.end, text: setTocAttrs(sec.xml.slice(t.start, t.end), patch) }];
    const desired = template ? projectTextFormats(template.text, row.text,
      template.chars.map((charPrId, start) => ({ start, end: start + 1, charPrId })), template.chars[0]) : Array.from(row.text, () => style.charPr);
    local.push(...characterShapeEdits(sec, p, desired));
    let rewritten = applyTocEdits(row.xml, local.map(e => ({ ...e, start: e.start - p.start, end: (e.end ?? e.start) - p.start })));
    if (template?.tab && row.tab) rewritten = rewritten.replace(/<hp:tab\b[^>]*\/>/g, tab => setTocAttrs(tab, {
      leader: xmlAttr(template.tab, 'leader'), type: xmlAttr(template.tab, 'type'),
      ...(same?.text === row.text ? { width: xmlAttr(template.tab, 'width') } : {}),
    }));
    rewritten = rewritten.replace(/<hp:linesegarray\b[^>]*>[\s\S]*?<\/hp:linesegarray>/g, '');
    edits.push({ start: p.start - '<hs:sec>'.length, end: p.end - '<hs:sec>'.length, text: rewritten });
  }
  return { xml: applyTocEdits(imported, edits), receipt };
}

// ── [hwpx-cowork] 2026-12-04 차례 수준(스타일로 모은 제목의 수준을 서버가 정한다) ──
// 편집기 엔진(rhwp toc.rs collect_toc_entries)은 스타일로 모은 제목을 늘 수준 0('차례 1')·링크 없이 싣는다(한/글 2022 실측과 같다 — 그 파일 248줄).
// 수준은 엔진이 차례를 만든·새로 고친 뒤 서버가 차례 항목 문단을 그 수준의 '차례 N' 꼴로 바꿔 정한다(Rust·WASM 은 그대로).
// 항목 ↔ 원문 문단 대응: 엔진은 (1) 본문 최상위 문단만, (2) 문서 차례로, (3) 숨김 표시(<hp:titleMark ignore="0"/>)·빈 글이 아닌 모을 스타일 문단을
// 빠짐없이 싣는다(개요 문단 항목이 그 사이에 섞일 수 있다). 그래서 모을 스타일 문단 목록(sources)을 같은 규칙으로 만들고 제목 차례 항목을 앞에서부터
// 하나씩 견주어 '다음 원문'과 글이 맞으면 그 원문, 안 맞으면 개요·차례 코드 항목(수준을 바꾸지 않음)으로 본다. 글 견주기는 엔진 clean_text 와 같게
// (탭·줄바꿈 → 빈칸, 제어 문자·개체 자리 문자 뺌), 개요·번호 문단은 엔진이 '번호 글' 앞에 붙이므로 '… 원문' 으로 끝나도 맞음.

const cleanTocText = (s) => String(s ?? '').replace(/[\t\n\r]/g, ' ').replace(/[\u0000-\u001f\ufffc]/g, '');

/** 차례 필드 Command 의 모을 스타일 이름(ContentsStyles — 길이는 UTF-16 단위, toc.rs from_command 와 같다) → string[] */
export function tocCommandStyles(command) {
  const m = /ContentsStyles:wstring:(\d+):/.exec(String(command || ''));
  if (!m) return [];
  const body = String(command).slice(m.index + m[0].length, m.index + m[0].length + Number(m[1]));
  return body.split(';').map((s) => s.trim()).filter(Boolean);
}

/**
 * [hwpx-cowork] 2026-12-21 차례 필드 Command 의 모을 스타일을 names 로 바꾼 새 Command(나머지 항목 — 개요·표·그림·수준·탭·채움·링크 — 은 그대로).
 * 꼴은 편집기 엔진 toc.rs TocOptions::command 와 같다: 스타일로 모으기 비트(32)와 제목 차례 비트(1)를 켜고, ContentsStyles 길이·set 길이는 UTF-16 단위로 다시 센다.
 * 알아보지 못하는 Command 면 null
 */
export function setTocCommandStyles(command, names) {
  const cmd = String(command || '');
  const make = /ContentsMake:uint:(\d+)/.exec(cmd); if (!make) return null;
  const tail = (key, def) => { const m = new RegExp(`${key}:(\\d+)`).exec(cmd); return m ? m[1] : def; };
  const styles = (names || []).map((s) => `${String(s).trim()};`).filter((s) => s !== ';').join('');
  const bits = Number(make[1]) | 1 | (styles ? 32 : 0);
  const u16 = (s) => [...s].reduce((n, ch) => n + (ch.codePointAt(0) > 0xffff ? 2 : 1), 0);
  const inner = `ContentsMake:uint:${bits} ContentsStyles:wstring:${u16(styles)}:${styles} ContentsLevel:int:${tail('ContentsLevel:int', '2')} ContentsAutoTabRight:int:${tail('ContentsAutoTabRight:int', '0')} ContentsLeader:int:${tail('ContentsLeader:int', '3')} ContentsHyperlink:bool:${tail('ContentsHyperlink:bool', '1')}  `;
  return `TableOfContents:set:${Math.max(0, u16(inner) - 1)}:${inner}`;
}

/** [hwpx-cowork] 2026-12-21 차례 필드(fieldId)의 Command 를 바꿔 쓴다(구역을 다시 읽는다). 바꿨으면 true */
export function rewriteTocCommand(doc, reg, command) {
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
  const start = phys[reg.start].start; const end = phys[reg.start].end;
  const x = sec.xml.slice(start, end);
  const begin = new RegExp(`<hp:fieldBegin\\b[^>]*\\bid="${reg.fieldId}"[^>]*\\btype="TABLEOFCONTENTS"[^>]*>|<hp:fieldBegin\\b[^>]*\\btype="TABLEOFCONTENTS"[^>]*\\bid="${reg.fieldId}"[^>]*>`).exec(x);
  if (!begin) return false;
  const re = /(<hp:stringParam\b[^>]*\bname="Command"[^>]*>)([\s\S]*?)(<\/hp:stringParam>)/;
  const after = x.slice(begin.index);
  const m = re.exec(after); if (!m) return false;
  const value = escapeAttr(command).replace(/"/g, '&quot;');
  const next = x.slice(0, begin.index) + after.slice(0, m.index) + m[1] + value + m[3] + after.slice(m.index + m[0].length);
  if (next === x) return false;
  sec.load(sec.xml.slice(0, start) + next + sec.xml.slice(end));
  return true;
}

/** 문서 스타일 목록(header 차례) → [{ id, name, engName, paraPr, charPr }] */
function headerStyles(doc) {
  return scan(doc.header.xml).filter((t) => t.name === 'hh:style' && t.type !== 'close').map((t) => ({
    id: attr(doc.header.xml, t, 'id'), name: attr(doc.header.xml, t, 'name') ?? '', engName: attr(doc.header.xml, t, 'engName') ?? '',
    paraPr: attr(doc.header.xml, t, 'paraPrIDRef'), charPr: attr(doc.header.xml, t, 'charPrIDRef'),
  }));
}

/**
 * 수준 n(1부터) 차례 항목이 쓸 스타일 — 편집기 엔진 toc_shapes 의 규칙 그대로(한/글 2022 실측, toc.rs 2026-11-04 주석): 'TOC n'(영문)·'차례 n' 스타일,
 * 없으면 그보다 얕은 것 중 가장 깊은 것, 하나도 없으면 바탕글(0번). 표준서식의 붙여 쓴 이름(차례1)은 엔진에 넣을 때 '차례 1' 로 읽히므로(server/toc-engine.js) 함께 본다
 */
export function tocLevelStyle(doc, n, list = headerStyles(doc)) {
  for (let k = n; k >= 1; k--) {
    const hit = list.find((s) => s.engName === `TOC ${k}` || s.name === `차례 ${k}` || s.name === `차례${k}`);
    if (hit) return hit;
  }
  return list.find((s) => s.id === '0') || null;
}

/** 스타일 이름 → 차례 수준(차례 n·차례n·TOC n → n, 아니면 null) */
function levelOfTocStyle(style) {
  const m = /^(?:차례\s?|TOC )(\d+)$/.exec(style?.name || '') || /^TOC (\d+)$/.exec(style?.engName || '');
  return m ? Number(m[1]) : null;
}

/**
 * 차례가 모을 스타일 문단(본문 최상위 — 엔진 collect_toc_entries 와 같은 규칙) → [{ sec, para(물리 번호), ref, style, text }] — 문서 차례.
 * skip = 지금 차례 자리(그 안은 모으지 않는다), 차례 필드가 시작하는 문단도 뺀다
 */
export function tocStyleSources(doc, names, skip = null) {
  const want = new Set(names || []); if (!want.size) return [];
  const byId = new Map(headerStyles(doc).map((s) => [s.id, s.name]));
  const out = [];
  // [hwpx-cowork] 2026-12-21 표 칸 안 제목(칸 안 표까지)도 그 스타일이면 원문 — 편집기 엔진 차례 모으기와 같다(한/글 2022 실측: 칸 문단도 모으고 문서 차례로,
  // vendor/rhwp toc.rs toc_cell_titles). 본문 문단 바로 뒤에 그 문단이 품은 표의 칸 문단을 칸 차례로(칸 안 표는 그 칸 문단 뒤)
  let hosts = null;
  const cellSources = (si, sec, hostRef, para) => {
    if (!hosts) { hosts = new Map(); try { for (const t of doc.tables()) { if (!hosts.has(t.ref)) hosts.set(t.ref, []); hosts.get(t.ref).push(t); } } catch { /* 표를 읽지 못하면 칸 항목은 수준 1 그대로 */ } }
    for (const t of hosts.get(hostRef) || []) for (const c of t.cells || []) for (const ref of c.refs || []) {
      let r; try { r = doc.resolve(ref); } catch { continue; }
      const head = /^<hp:p\b[^>]*>/.exec(sec.xml.slice(r.p.start, Math.min(r.p.end, r.p.start + 400)))?.[0] || '';
      const style = byId.get(xmlAttr(head, 'styleIDRef'));
      if (want.has(style) && ![...controlChildren(sec, r.p)].some((a) => !a.del && a.name === 'hp:titleMark' && a.attrs?.get('ignore') === '0')) {
        let text = ''; try { text = cleanTocText(doc.text(ref)); } catch { /* 읽지 못한 칸 문단은 건너뛴다 */ }
        if (text.trim()) out.push({ sec: si, para, ref, style, text });
      }
      cellSources(si, sec, ref, para);
    }
  };
  doc.sections.forEach((sec, si) => {
    physicalParas(sec).forEach((q, i) => {
      if (skip && skip.sec === si && i >= skip.start && i <= skip.end) return;
      let cells = [];
      if (q.k === 0) { const at = out.length; cellSources(si, sec, q.rec.ref, i); cells = out.splice(at); }
      const push = (x) => { out.push(x); out.push(...cells); cells = []; };
      const flush = () => { out.push(...cells); cells = []; };
      const x = sec.xml.slice(q.start, q.end);
      const head = /^<hp:p\b[^>]*>/.exec(x)?.[0] || '';
      const style = byId.get(xmlAttr(head, 'styleIDRef'));
      if (!want.has(style)) return flush();
      // [hwpx-cowork] 2026-12-04 칸 안의 차례 숨김·필드는 칸을 품은 본문 제목에 적용되지 않는다.
      if ([...controlChildren(sec, q.rec)].some(a => !a.del && ((a.inner === 'hp:fieldBegin' && a.innerAttrs.get('type') === 'TABLEOFCONTENTS')
        || (a.name === 'hp:titleMark' && a.attrs?.get('ignore') === '0')))) return flush();
      if (q.k !== 0 || !q.last) return flush();   // 처리 안 된 문단 나눔 추적이 든 기록 — 글을 나눠 셀 수 없어 맞추지 않는다(그 항목은 수준 1 그대로)
      let text; try { text = cleanTocText(doc.text(q.rec.ref)); } catch { return flush(); }
      if (!text.trim()) return flush();
      push({ sec: si, para: i, ref: q.rec.ref, style, text });
    });
  });
  return out;
}

/** 차례 자리의 제목 차례 항목 문단(첫 문단 뒤 ~ 첫 빈 문단 앞) → [{ phys, ref, text(탭 앞 글) }] */
export function tocTitleRows(doc, reg) {
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec); const out = [];
  for (let i = reg.start + 1; i <= reg.end; i++) {
    let text = ''; try { text = doc.text(phys[i].rec.ref); } catch { /* 읽지 못한 문단 = 목록 끝 */ }
    if (!text.trim() || /^<(제목|표|그림|수식)\s*차례>$/.test(text.trim())) break;
    if (!text.includes('\t')) continue;
    // [hwpx-cowork] 2026-12-04 개요 링크 항목과 뒤 스타일 제목의 글이 같아도 서로의 수준을 가져오지 않는다.
    const linked = phys[i].rec.anchors.some(a => a.inner === 'hp:fieldBegin' && a.innerAttrs?.get('type') === 'HYPERLINK');
    out.push({ phys: i, ref: phys[i].rec.ref, text: cleanTocText(text.slice(0, text.lastIndexOf('\t'))), linked });
  }
  return out;
}

/** 제목 차례 항목 ↔ 모은 스타일 문단(위 머리 주석의 규칙) → Map(항목 물리 번호 → 원문) */
export function matchTocRows(rows, sources, infer = false) {
  const hit = new Map(); let k = 0;
  const same = (entry, src) => entry === src || entry.endsWith(` ${src}`) || entry.trim() === src.trim();
  // [hwpx-cowork] 2026-12-04 내려받은 차례가 낡았으면 중간에 추가된 제목이 옛 목록에 없을 수 있다. 같은 제목의 원문 위치만 찾아 다음 항목에서 다시 맞춘다.
  const positions = new Map();
  if (infer) sources.forEach((src, i) => {
    const key = src.text.trim();
    if (!positions.has(key)) positions.set(key, []);
    positions.get(key).push(i);
  });
  for (const row of rows) {
    if (k >= sources.length) break;
    if (row.linked) continue;
    if (infer && !same(row.text, sources[k].text)) {
      const next = positions.get(row.text.trim())?.find(i => i >= k);
      if (next == null) continue;
      k = next;
    }
    if (same(row.text, sources[k].text)) hit.set(row.phys, sources[k++]);
  }
  return hit;
}

/**
 * 지금 차례(엔진 꼴)에서 스타일 → 수준을 읽는다(새로 고치기 전 — 문서 안의 기억, 한/글이 연 뒤에도 남는다). 항목 문단 스타일이 '차례 n' 이면 n.
 * 한 스타일이 여러 수준이면 가장 많은 것. 수준 2 이상이 하나도 없으면 null(모두 1 = 기억할 것 없음)
 */
export function inferTocLevels(doc, reg, names) {
  const rows = tocTitleRows(doc, reg); const match = matchTocRows(rows, tocStyleSources(doc, names, reg), true);
  const styles = new Map(headerStyles(doc).map((s) => [s.id, s]));
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec); const count = new Map();
  for (const [i, src] of match) {
    const level = levelOfTocStyle(styles.get(xmlAttr(sec.xml.slice(phys[i].start, phys[i].end), 'styleIDRef')));
    if (!level) continue;
    const c = count.get(src.style) || new Map(); c.set(level, (c.get(level) || 0) + 1); count.set(src.style, c);
  }
  // [hwpx-cowork] 2026-12-04 한/글 스타일 이름에는 자바스크립트 객체의 속성 이름도 쓸 수 있다.
  const out = Object.fromEntries([...count].map(([style, c]) => [style, [...c].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0]]));
  return Object.values(out).some((l) => l >= 2) ? out : null;
}

/**
 * [hwpx-cowork] 2026-12-30 이 차례가 지금 수준마다 쓰는 꼴 → Map(수준 → { id, paraPr, charPr }). 처음 만들 때 준 수준 스타일(기관 서식의 차례 역할 등)을
 * 새로 고친 뒤에도 잇기 위한 것 — 예전에는 {op:'toc', at} 로 새로 고치면 '차례 1·2' 로 바뀌고 3수준은 2수준 꼴이 됐다(클라우드 실험).
 * 편집기·한/글이 새로 고쳐 모두 '차례 1' 이 된 항목처럼 기본 차례 스타일이면 싣지 않는다(그 수준의 기본 꼴이 맞다). 같은 수준에서 가장 많은 꼴
 */
export function tocLevelLooks(doc, reg, levels, names) {
  const match = matchTocRows(tocTitleRows(doc, reg), tocStyleSources(doc, [...new Set([...names, ...Object.keys(levels || {})])], reg), true);
  const styles = new Map(headerStyles(doc).map((s) => [s.id, s]));
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec); const count = new Map();
  for (const [i, src] of match) {
    if (!Object.hasOwn(levels || {}, src.style)) continue;
    const head = /^<hp:p\b[^>]*>/.exec(sec.xml.slice(phys[i].start, phys[i].end))?.[0] || '';
    const id = xmlAttr(head, 'styleIDRef'); const st = styles.get(id);
    if (!st || levelOfTocStyle(st)) continue;
    const paraPr = xmlAttr(head, 'paraPrIDRef'); const charPr = phys[i].rec.runs.find((r) => r.charPr != null)?.charPr ?? st.charPr;
    const level = Number(levels[src.style]) || 1; const key = `${id}/${paraPr}/${charPr}`;
    const c = count.get(level) || new Map(); c.set(key, { n: (c.get(key)?.n || 0) + 1, look: { id, paraPr, charPr } }); count.set(level, c);
  }
  return new Map([...count].map(([level, c]) => [level, [...c.values()].sort((a, b) => b.n - a.n)[0].look]));
}

/**
 * 차례 항목을 수준의 꼴로: levels = { 스타일 이름: 수준(1부터) }, names = 이 차례가 모으는 스타일 모두(맞추기용 — levels 에 없는 스타일 항목은 그대로).
 * 스타일로 모은 항목(원문을 찾은 것)만 바꾼다 — 개요·차례 코드·표·그림 항목은 그대로.
 * 꼴 = 엔진이 그 수준에 쓰는 꼴(toc_shapes): 스타일 = tocLevelStyle, 문단 모양 = 그 스타일 문단 모양 + 이 차례의 탭 정의(지금 항목의 tabPrIDRef),
 * 글자 모양 = 그 스타일 글자 모양(스타일로 모은 항목은 링크가 없다). 줄 정보(linesegarray)는 지운다(한/글·편집기가 다시 잰다).
 * looks = Map(수준 → { id, paraPr, charPr }) — 있으면 그 수준의 꼴(tocLevelLooks — 새로 고치기 전 이 차례가 쓰던 꼴), 없는 수준은 '차례 N'.
 * → { rows: [{ phys, ref, level, source }](맞춘 항목 — 바꾸지 않은 수준 1 포함), changed(바꾼 문단 수) }
 */
export function applyTocLevels(doc, reg, levels, names = Object.keys(levels || {}), looks = null) {
  const rows = tocTitleRows(doc, reg); const match = matchTocRows(rows, tocStyleSources(doc, [...new Set([...names, ...Object.keys(levels || {})])], reg));
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
  const edits = []; const done = [];
  // [hwpx-cowork] 2026-12-04 같은 수준과 탭을 쓰는 항목은 같은 서식이다. 머리 XML의 검색·정의 추가는 조합당 한 번이면 된다.
  const styles = headerStyles(doc), shapes = new Map();
  for (const [i, src] of match) {
    if (!Object.hasOwn(levels, src.style)) continue;
    const level = Number(levels[src.style]) || 1;
    done.push({ phys: i, ref: phys[i].rec.ref, level, source: src });
    const st = looks?.get(level) || tocLevelStyle(doc, level, styles); if (!st) continue;
    const x = sec.xml.slice(phys[i].start, phys[i].end);
    const head = /^<hp:p\b[^>]*>/.exec(x)[0];
    const tabId = xmlAttr(doc.header.block('paraPr', xmlAttr(head, 'paraPrIDRef')) || '', 'tabPrIDRef');
    const base = doc.header.block('paraPr', st.paraPr);
    if (!base || !doc.header.block('charPr', st.charPr)) continue;
    const key = `${st.paraPr}/${tabId}`;
    if (!shapes.has(key)) shapes.set(key, tabId != null && doc.header.block('tabPr', tabId)
      ? doc.header.addItem('paraProperties', 'paraPr', base.replace(/^<hh:paraPr\b[^>]*>/, (tag) => setTocAttrs(tag, { tabPrIDRef: tabId })))
      : st.paraPr);
    const paraPr = shapes.get(key);
    // [hwpx-cowork] 2026-12-04 항목 글꼴·줄 정보만 바꾼다. 새로 고침에서 되단 메모의 글꼴과 안 문단은 보존한다.
    const row = phys[i], offset = row.start;
    const local = [{ start: 0, end: head.length, text: setTocAttrs(head, { styleIDRef: st.id, paraPrIDRef: paraPr }) }];
    for (const run of row.rec.runs) {
      const t = sec.tokens[run.openTok];
      if (run.charPr === st.charPr || t.start < offset || t.start >= row.end) continue;
      local.push({ start: t.start - offset, end: t.end - offset, text: setTocAttrs(sec.xml.slice(t.start, t.end), { charPrIDRef: st.charPr }) });
    }
    for (const line of Section.linesegs(row.rec)) if (line.start >= offset && line.end <= row.end)
      local.push({ start: line.start - offset, end: line.end - offset, text: '' });
    const next = applyTocEdits(x, local);
    if (next !== x) edits.push({ start: phys[i].start, end: phys[i].end, text: next });
  }
  if (edits.length) sec.load(applyTocEdits(sec.xml, edits));
  return { rows: done.sort((a, b) => a.phys - b.phys), changed: edits.length };
}

/**
 * [hwpx-cowork] 2026-12-21 실제 기관 차례 시험(과업내용서 — 손으로 친 차례는 쪽 번호를 '-----' 채움 글자로만 맞추고 오른쪽 탭이 없다): 차례 항목에 수준 스타일을 입힐 때
 * 그 스타일 문단 모양에 오른쪽 탭이 없으면 엔진이 만든 오른쪽 탭 정의(입히기 전 항목의 tabPrIDRef)를 이식한다 — preserveTocFormatting 의 이름 복구와 같은 규칙.
 * apply() 가 항목 서식을 바꾸고(formatRange) 나면 탭만 되살린다 → 이식했으면 true
 */
const rightTabShapes = new WeakMap();
export function withTocRightTab(doc, ref, apply) {
  const at = () => { for (const sec of doc.sections) { const q = physicalParas(sec).find((x) => x.rec.ref === ref); if (q) return { sec, q }; } return null; };
  const hasRight = (tabId) => /type="RIGHT"|autoTabRight="1"/.test(doc.header.block('tabPr', tabId) || '');
  // [hwpx-cowork] 2026-12-21 오른쪽 탭 자리(HWPUNIT — 자동 오른쪽 탭이면 끝없음, 없으면 null). 글상자 안 손 차례 줄로 지은 스타일은 탭이 그 글상자 폭에 맞춰져
  // 본문 차례에서는 쪽 번호가 오른쪽 끝에 못 미친다(운영 문서 mxwlurr266af15 — 탭 41,847 · 엔진 차례 탭 48,190) → 엔진 탭의 90% 에 못 미치면 엔진 탭을 이식한다
  const rightPos = (tabId) => { const x = (doc.header.block('tabPr', tabId) || '').split('<hp:default>')[0]; if (/autoTabRight="1"/.test(x)) return Infinity;
    const ps = [...x.matchAll(/<hh:tabItem\b[^>]*\bpos="(\d+)"[^>]*\btype="RIGHT"/g)].map((m) => Number(m[1])); return ps.length ? Math.max(...ps) : null; };
  const ppOf = (h) => xmlAttr(/^<hp:p\b[^>]*>/.exec(h.sec.xml.slice(h.q.start, h.q.end))?.[0] || '', 'paraPrIDRef');
  const h0 = at(); const before = h0 && xmlAttr(doc.header.block('paraPr', ppOf(h0)) || '', 'tabPrIDRef');
  const out = apply();
  const h = at(); if (!h || before == null || !hasRight(before)) return out;
  const pp = ppOf(h); const base = doc.header.block('paraPr', pp); if (!base) return out;
  const mine = rightPos(xmlAttr(base, 'tabPrIDRef')); const theirs = rightPos(before);
  if (mine != null && !(Number.isFinite(theirs) && mine < theirs * 0.9)) return out;
  let memo = rightTabShapes.get(doc.header); if (!memo) rightTabShapes.set(doc.header, (memo = new Map()));   // 같은 (문단 모양, 탭) 짝은 모양 하나
  const key = `${pp}/${before}`;
  if (!memo.has(key)) memo.set(key, doc.header.addItem('paraProperties', 'paraPr', base.replace(/^<hh:paraPr\b[^>]*>/, (tag) => setTocAttrs(tag, { tabPrIDRef: before }))));
  const moved = memo.get(key);
  const head = /^<hp:p\b[^>]*>/.exec(h.sec.xml.slice(h.q.start, h.q.end))[0];
  h.sec.load(applyTocEdits(h.sec.xml, [{ start: h.q.start, end: h.q.start + head.length, text: setTocAttrs(head, { paraPrIDRef: moved }) }]));
  return out;
}

/**
 * 차례 항목의 쪽 번호가 가리키는 원문 자리 → Map(항목 물리 번호 → { sec, para }). 맞춘 스타일 항목은 그 원문, 링크 항목(개요·표·그림·수식)은
 * 링크 대상(?#id — 문단 id 또는 개체 id)을 품은 최상위 문단. 차례 코드로 모은 항목(링크 없음)은 찾지 않는다
 */
export function tocRowSources(doc, reg, matched = []) {
  const out = new Map(matched.map((r) => [r.phys, { sec: r.source.sec, para: r.source.para }]));
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec);
  const where = new Map();
  doc.sections.forEach((s, si) => physicalParas(s).forEach((q, i) => {
    if (si === reg.sec && i >= reg.start && i <= reg.end) return;
    for (const m of s.xml.slice(q.start, q.end).matchAll(/<hp:(?:p|tbl|pic|equation|rect|ellipse|polygon|container|line|arc|curve|ole|chart|textart|connectLine)\b[^>]*?\bid="(\d+)"/g)) if (!where.has(m[1])) where.set(m[1], { sec: si, para: i });
  }));
  for (let i = reg.start; i <= reg.end; i++) {
    if (out.has(i)) continue;
    const link = /<hp:stringParam\b[^>]*\bname="Command"[^>]*>\?#(\d+);0;\d+;/.exec(sec.xml.slice(phys[i].start, phys[i].end));
    if (link && where.has(link[1])) out.set(i, where.get(link[1]));
  }
  return out;
}

/** 차례 항목 문단의 쪽 번호(마지막 탭 뒤 숫자)를 delta 만큼 옮긴다 → 바꾼 수 */
export function shiftTocPageNumbers(doc, reg, deltas) {
  const sec = doc.sections[reg.sec]; const phys = physicalParas(sec); const edits = [];
  for (const [i, delta] of deltas) {
    if (!delta) continue;
    const x = sec.xml.slice(phys[i].start, phys[i].end);
    const tab = [...x.matchAll(/<hp:tab\b[^>]*\/>/g)].at(-1); if (!tab) continue;
    const from = tab.index + tab[0].length;
    const m = /^((?:\s|<\/hp:t>|<\/hp:run>|<hp:run\b[^>]*>|<hp:t>)*)(\d+)/.exec(x.slice(from)); if (!m) continue;
    const at = phys[i].start + from + m[1].length; const n = Number(m[2]) + delta;
    if (n < 1) continue;
    edits.push({ start: at, end: at + m[2].length, text: String(n) });
  }
  if (edits.length) sec.load(applyTocEdits(sec.xml, edits));
  return edits.length;
}

/** 구조·참조·탭 정렬을 실제 XML에서 검사한다. 화면/실제 인쇄 쪽수 검증을 대신하지 않는다. */
export function validateTocQuality(doc, reg, { expectedEntries = null, checkLinks = true } = {}) {
  const issues = []; const add = (code, paragraph) => { if (issues.length < 12) issues.push({ code, ...(paragraph == null ? {} : { paragraph }) }); };
  if (!reg) return { ok: false, paragraphs: 0, entries: 0, issues: [{ code: 'NO_TOC' }] };
  const xml = regionXml(doc, reg); const rows = tocRows(xml);
  const begin = [...xml.matchAll(/<hp:fieldBegin\b[^>]*\btype="TABLEOFCONTENTS"[^>]*>/g)];
  const fieldId = begin.length === 1 ? xmlAttr(begin[0][0], 'id') : null;
  if (!fieldId || [...xml.matchAll(/<hp:fieldEnd\b[^>]*>/g)].filter(m => xmlAttr(m[0], 'beginIDRef') === fieldId).length !== 1) add('FIELD_PAIR');
  const entries = rows.filter(r => r.entry).length;
  if (expectedEntries != null && entries !== expectedEntries) add('ENTRY_COUNT');
  const targets = new Set(checkLinks ? doc.sections.flatMap(s => [...s.xml.matchAll(/<hp:(?:p|tbl|pic|equation)\b[^>]*\bid="(\d+)"/g)].map(m => m[1])) : []);
  rows.forEach((row, i) => {
    if (!validRowFormat(doc, row)) add('FORMAT_REFERENCE', i);
    const pp = doc.header.block('paraPr', row.paraPrId); const tabId = pp && xmlAttr(pp, 'tabPrIDRef');
    const tab = tabId != null ? doc.header.block('tabPr', tabId) : null;
    if (tabId != null && !tab) add('TAB_REFERENCE', i);
    if (row.entry && (xmlAttr(row.tab, 'type') !== '2' || !/type="RIGHT"|autoTabRight="1"/.test(tab || ''))) add('PAGE_ALIGNMENT', i);
    if (row.entry && !/^\d+$/.test(xmlAttr(row.tab, 'leader') || '')) add('TAB_LEADER', i);
    if (checkLinks && row.key && !targets.has(row.key.split(':')[1])) add('LINK_TARGET', i);
  });
  return { ok: issues.length === 0, paragraphs: rows.length, entries, issues };
}
