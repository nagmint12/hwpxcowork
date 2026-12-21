// [hwpx-cowork] 2026-12-21 개체 번호 점검(사용자 지시 — 표 안에 그림을 넣고 그것을 '그림'이라 부르거나, 그림 둘을 넣은 표를 그림 번호로 세는 등
// 사람의 실수·의도한 번호 바꿈을 차례를 만들기 전에 확인한다). 표·그림·수식을 문서 차례로 훑어 한/글과 같은 셈으로 번호를 매긴다:
//   번호 종류(numberingType)마다 따로 센다 · 캡션이 없어도 번호 종류가 있으면 번호를 먹는다 · 새 번호(hp:newNum)는 그 종류를 다시 시작 · 표는 numberingType 이 없으면 표
// (한/글 2022 실측 artifacts/toc-levels-20261221/hangul/m2 — engine/doc.js _autoNumberAt 과 같은 셈). 캡션 글의 라벨('[표'·'그림'·'<그림'…)과 번호 종류가 어긋나면,
// 캡션 없이 번호를 먹으면, 캡션이 있는데 번호를 세지 않으면(차례에 오르지 않음), 캡션 자동 번호의 종류가 개체와 다르면 알린다. 막지 않는다 — 고치기는 AI 가 고른다.
import { scanPictures } from './picture.js';
import { decodeEntities } from './xmlscan.js';

const KO = { TABLE: '표', PICTURE: '그림', EQUATION: '수식', NONE: '없음' };
const LABEL = [
  ['TABLE', /(?:^|[^가-힣])표(?![가-힣])|\btable\b|\btab\./i],
  ['PICTURE', /그림|사진|도표|차트|그래프|\bfig(?:ure)?\b|\bchart\b|\bgraph\b|\bphoto\b/i],
  ['EQUATION', /수식|\beq(?:uation)?\b/i],
];
/** 캡션 라벨(번호 앞 글)의 종류 — 모르면 null */
export function labelType(label) {
  const s = String(label || '').trim();
  if (!s) return null;
  for (const [type, re] of LABEL) if (re.test(s)) return type;
  return null;
}

/** 캡션 문단 XML → { label(번호 앞 글), rest(번호 뒤 글), autoType(자동 번호 numType — 없으면 null), typed(사람이 친 번호 — 자동 번호가 없을 때) } */
function captionParts(xml) {
  const m = /<hp:autoNum\b[^>]*\bnumType="(\w+)"[^>]*>[\s\S]*?<\/hp:autoNum>|<hp:autoNum\b[^>]*\bnumType="(\w+)"[^>]*\/>/.exec(xml);
  const text = (s) => decodeEntities([...s.matchAll(/<hp:t\b[^>]*>([\s\S]*?)<\/hp:t>/g)].map((x) => x[1].replace(/<[^>]+>/g, '')).join(''));
  if (m) return { label: text(xml.slice(0, m.index)), rest: text(xml.slice(m.index + m[0].length)), autoType: m[1] || m[2], typed: null };
  const all = text(xml);
  const t = /^\s*[[<(〈《【]?\s*([^\d\s\]>)〉》】]{1,12}?)\s*(\d+(?:[-.]\d+)*)\s*[\]>)〉》】.:]?/.exec(all);
  return t && labelType(t[1]) ? { label: t[1], rest: all.slice(t[0].length), autoType: null, typed: t[2] } : { label: '', rest: all, autoType: null, typed: null };
}

/**
 * 문서 → { items:[{ kind:'표'|'그림'|'수식', type(번호 종류), n(받는 번호 — 세지 않으면 null), key(표 열쇠)|figure(그림 주소)|ref, inTable(바깥 표 열쇠|null),
 *   caption:{ label, text, autoType, typed } | null, issues:[{ code, note, fix? }] }], counts:{ TABLE, PICTURE, EQUATION }, toc:{ TABLE, PICTURE, EQUATION } }
 */
export function numberingFacts(doc) {
  const items = []; const counts = { TABLE: 0, PICTURE: 0, EQUATION: 0 }; const toc = { TABLE: 0, PICTURE: 0, EQUATION: 0 };
  doc.sections.forEach((sec, si) => {
    const idx = doc._tableIndex(sec);
    const events = [];
    for (const t of idx.tables) if (!t.hidden) events.push({ at: t.start, kind: 'tbl', t });
    const seen = new Map();
    for (const pic of scanPictures(sec)) {
      if (!pic.owner) continue;
      const hidden = doc._hiddenPicture(pic);
      const n = (seen.get(pic.owner.ref) || 0) + 1; if (!hidden) seen.set(pic.owner.ref, n);
      if (!hidden) events.push({ at: pic.start, kind: 'pic', pic, figure: `${pic.owner.ref}#${n}` });
    }
    for (const m of sec.xml.matchAll(/<hp:equation\b[^>]*>/g)) events.push({ at: m.index, kind: 'eq', open: m[0] });
    for (const m of sec.xml.matchAll(/<hp:newNum\b[^>]*>/g)) events.push({ at: m.index, kind: 'newNum', open: m[0] });
    events.sort((a, b) => a.at - b.at);
    const outerTable = (at) => { let best = null; for (const t of idx.tables) if (!t.hidden && t.start < at && at < t.end && (!best || t.start > best.start)) best = t; return best; };
    for (const e of events) {
      if (e.kind === 'newNum') {
        const type = /numType="(\w+)"/.exec(e.open)?.[1]; const num = parseInt(/\bnum="(\d+)"/.exec(e.open)?.[1] || '1', 10);
        if (type && Object.hasOwn(counts, type)) counts[type] = num - 1;
        continue;
      }
      let kind, type, caption = null, where;
      if (e.kind === 'tbl') {
        kind = '표'; type = e.t.attrs.get('numberingType') ?? 'TABLE';
        const capP = e.t.captionParas.find((p) => p.container !== 'hp:fieldBegin');
        if (capP) caption = captionParts(sec.xml.slice(capP.start, capP.end));
        where = { key: e.t.key };
      } else if (e.kind === 'pic') {
        kind = '그림'; type = /numberingType="(\w+)"/.exec(e.pic.open)?.[1] ?? 'NONE';
        if (e.pic.cap) caption = captionParts(sec.xml.slice(e.pic.cap.start, e.pic.cap.end));
        where = { figure: e.figure };
      } else {
        kind = '수식'; type = /numberingType="(\w+)"/.exec(e.open)?.[1] ?? 'NONE';
        const end = sec.xml.indexOf('</hp:equation>', e.at); const body = end > 0 ? sec.xml.slice(e.at, end) : '';
        const cap = /<hp:caption\b[\s\S]*?<\/hp:caption>/.exec(body); if (cap) caption = captionParts(cap[0]);
        where = {};
      }
      const counted = type !== 'NONE' && Object.hasOwn(counts, type);
      const n = counted ? ++counts[type] : null;
      if (counted && caption) toc[type]++;
      const outer = outerTable(e.at);
      const item = { kind, type, n, ...where, inTable: outer ? outer.key : null, caption: caption ? { label: caption.label.trim(), text: `${caption.label}${caption.autoType ? (n ?? '') : caption.typed ?? ''}${caption.rest}`.trim(), autoType: caption.autoType, typed: caption.typed } : null, issues: [] };
      const fixOp = (numbering) => (item.key ? { op: 'table_edit', table: item.key, ops: [{ op: 'table', numbering }] } : item.figure ? { op: 'figure_edit', figure: item.figure, numbering } : null);
      const lt = caption ? labelType(caption.label) : null;
      if (counted && !caption) item.issues.push({ code: 'uncaptioned_counted', note: `캡션 없이 ${KO[type]} ${n}번 번호를 먹는다 — 뒤 ${KO[type]} 번호가 하나씩 밀린다(차례에는 오르지 않는다)`, fix: fixOp('none') });
      if (caption && !counted && (caption.autoType || lt)) item.issues.push({ code: 'caption_uncounted', note: `캡션이 있는데 번호 종류가 없음 — ${lt ? KO[lt] + ' ' : ''}차례에 오르지 않고 캡션 번호도 매겨지지 않는다`, fix: fixOp(item.key ? (lt === 'PICTURE' ? 'picture' : 'table') : 'picture') });
      if (caption && counted && lt && lt !== type) {
        const to = lt === 'PICTURE' ? 'picture' : lt === 'TABLE' ? 'table' : null;
        const can = item.key ? to : to === 'picture' ? 'picture' : null;
        item.issues.push({ code: 'label_type', note: `캡션 라벨 「${caption.label.trim()}」은 ${KO[lt]}인데 번호 종류는 ${KO[type]} — ${KO[type]} 차례에 ${KO[type]} 번호로 오른다(사용자가 부르는 이름에 맞춰 번호 종류나 라벨 글 가운데 하나를 고친다)`, ...(can && can !== type.toLowerCase() ? { fix: fixOp(can) } : {}) });
      }
      if (caption?.autoType && counted && caption.autoType !== type) item.issues.push({ code: 'autonum_type', note: `캡션 자동 번호의 종류(${KO[caption.autoType] || caption.autoType})가 개체 번호 종류(${KO[type]})와 다르다 — 한/글은 개체 번호 종류로 센다, 같은 번호 종류 op 를 다시 주면 서버가 맞춘다`, fix: fixOp(type === 'PICTURE' ? 'picture' : 'table') });
      if (caption?.typed && !caption.autoType) item.issues.push({ code: 'typed_number', note: `캡션 번호 「${caption.typed}」는 손으로 친 글이라 번호가 바뀌어도 따라가지 않는다(차례의 번호는 개체 번호 ${n ?? '없음'})` });
      items.push(item);
    }
  });
  // 그림 번호로 센 표 안의 그림이 다시 그림 번호를 먹으면(캡션이 있든 없든) — 이중 번호
  for (const it of items) {
    if (it.kind !== '그림' || !it.inTable || it.type !== 'PICTURE') continue;
    const outer = items.find((x) => x.key === it.inTable);
    if (outer?.type === 'PICTURE' && outer.caption) it.issues = it.issues.filter((i) => i.code !== 'uncaptioned_counted');   // 같은 고치기 — 이중 번호 줄 하나로
    if (outer?.type === 'PICTURE' && outer.caption) it.issues.push({ code: 'nested_double', note: `그림 번호로 센 표(${outer.key}) 안의 그림이 또 그림 ${it.n}번 번호를 먹는다 — 표를 하나의 그림으로 셀 뜻이면 이 그림은 번호 없음`, ...(it.caption ? {} : { fix: { op: 'figure_edit', figure: it.figure, numbering: 'none' } }) });
  }
  return { items, counts, toc };
}

/** read(view='numbering') 글 */
export function numberingText(facts) {
  const { items, toc } = facts;
  if (!items.length) return '번호 점검: 문서에 표·그림·수식이 없다.';
  const bad = items.filter((x) => x.issues.length);
  const lines = [`번호 점검 — 표 ${items.filter((x) => x.kind === '표').length}·그림 ${items.filter((x) => x.kind === '그림').length}·수식 ${items.filter((x) => x.kind === '수식').length}개(문서 차례). 차례에 오를 캡션: 표 ${toc.TABLE}·그림 ${toc.PICTURE}·수식 ${toc.EQUATION}. ⚠ ${bad.length}개.`,
    '셈(한/글 2022 실측): 번호 종류마다 따로 센다 — 캡션이 없어도 번호 종류가 있으면 번호를 먹는다. 표·그림 차례는 번호 종류가 표·그림인 캡션 개체를 모은다. 사용자가 부르는 이름(예: 그림을 담은 표를 \'그림\')과 다르면 고친다 — 고치기 op 는 ⚠ 줄의 → 꼴(같은 호출의 차례 op 보다 앞에).'];
  for (const it of items) {
    const at = it.key || it.figure || '';
    const cap = it.caption ? `캡션 「${it.caption.text.slice(0, 60)}」` : '캡션 없음';
    lines.push(`${it.kind} ${it.n ?? '·'}${at ? ` [${at}]` : ''}${it.inTable ? ` (표 ${it.inTable} 안)` : ''} 번호 종류:${KO[it.type] || it.type} ${cap}`);
    for (const x of it.issues) lines.push(`  ⚠ ${x.note}${x.fix ? ` → ${JSON.stringify(x.fix)}` : ''}`);
  }
  return lines.join('\n');
}
