// [hwpx-cowork] 2026-12-22 새 표·그림의 제목·주석·단위 줄 가운데 **서버가 스스로 스타일을 고르는 자리**(engine/doc.js captionStyle · engine/captions-notes.js attachmentLayout —
// 새 문서 틀의 '&표제목'·'&그림제목'·'&표주석'·'&표단위')의 글자를 기관 서식 예시에 맞춘다(사용자 지시 '표 제목 글꼴도 예시대로').
// 까닭: 기관 예시 36개 가운데 25개는 표가 있어도 제목(캡션)이 없다 — AI 가 제목 글만 주면 틀의 '&표제목'(KoPubWorld돋움체)이 그대로 들어가 문서에 예시에 없는 글꼴이 섞였다.
//
// 지키는 것(사용자 지시 'AI가 정한 것을 서버가 바꾸는 일은 절대 없어야 함'):
//   · 스타일 정의는 고치지 않는다 — 서버가 지금 새로 쓰는 문단의 글자·정렬에만 입힌다. 이미 있는 글·스타일은 어느 것도 바뀌지 않는다.
//   · 그 스타일이 새 문서 틀의 값 그대로일 때만(openObjectStyles). 하나라도 다르면 누가 정한 것이다(AI·사람) — 크기만 정했어도 그 스타일 그대로 쓴다.
//   · AI 가 styles 의 define·update 로 이름을 적은 스타일도 그대로(decided — 틀과 같은 값으로 정했어도. server/object-look.js 가 제안에서 모은다).
//   · 문서에 이미 제목 달린 표·그림이 있으면 그 꼴을 따르는 것(engine/doc.js 의 본보기)이 먼저다 — 여기까지 오지 않는다.
//   · 뒤에 AI 가 그 스타일을 update 하면 스타일을 쓰는 문단에 그 값이 입혀지므로(engine/formatting.js defineStyle) AI 의 값이 이긴다.
import { charShapeProps, paraShapeProps, charVariant, inspectFormatting, sameShapeValues, styleDefinitions } from '../formatting.js';

const CAPTION = { '&표제목': 'table', '&그림제목': 'figure' };
export const OWN_OBJECT_STYLES = Object.freeze(['&표제목', '&그림제목', '&표주석', '&표단위']);

/** 글자 수가 가장 많은 값 */
const most = (tally) => [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
const letters = (s) => [...String(s || '')].filter((c) => /[가-힣A-Za-z]/u.test(c)).length;

/** 예시 본문(표 밖 문단)에서 가장 많이 쓴 글꼴 — 본문 글이 거의 없는 서식(표로만 된 신청서)은 문서 전체에서 */
function bodyFont(example) {
  for (const all of [false, true]) {
    const tally = new Map(); let n = 0;
    for (const sec of example.sections) for (const p of all ? sec.paras : sec.bodyParas) {
      if (p.container === 'hp:fieldBegin') continue;
      let f; try { f = inspectFormatting(example, p.ref, { fingerprint: false }); } catch { continue; }
      for (const r of f.runs) { const k = letters(r.text); if (k && r.char.font) { n += k; tally.set(r.char.font, (tally.get(r.char.font) || 0) + k); } }
    }
    if (n >= 100 || all) return most(tally);
  }
  return null;
}

/** 예시의 표·그림 제목 문단에서 가장 많이 쓴 꼴 { char, align } | null(제목 없음) */
function captionLook(example, kind) {
  const refs = [];
  if (kind === 'table') { for (const sec of example.sections) for (const t of example._tableIndex(sec).tables) if (!t.hidden) for (const p of t.captionParas) if (p.container !== 'hp:fieldBegin') refs.push(p.ref); }
  else for (const f of example.figures()) if (f.caption?.ref) refs.push(f.caption.ref);
  const tally = new Map();
  for (const ref of refs) {
    let f; try { f = inspectFormatting(example, ref, { fingerprint: false }); } catch { continue; }
    for (const r of f.runs) {
      const n = letters(r.text); if (!n) continue; const c = r.char;
      const key = JSON.stringify({ char: { font: c.font, sizePt: c.sizePt, bold: c.bold, italic: c.italic, color: c.color }, align: f.paragraph.align });
      tally.set(key, (tally.get(key) || 0) + n);
    }
  }
  const key = most(tally); return key ? JSON.parse(key) : null;
}

const looks = new WeakMap();   // 예시 문서(읽기 전용 마스터) → 꼴 — 같은 예시를 다시 훑지 않게
/** 예시에서 읽은 꼴 { font(본문 글꼴), table, figure(제목 꼴 { char, align } | null) } */
export function exampleObjectLook(example) {
  if (!looks.has(example)) looks.set(example, { font: bodyFont(example), table: captionLook(example, 'table'), figure: captionLook(example, 'figure') });
  return looks.get(example);
}

const shapeOf = (doc, s) => JSON.stringify([charShapeProps(doc, s.charPrId), paraShapeProps(doc, s.paraPrId)]);
const templates = new WeakMap();
/** 서버가 꼴을 정해도 되는 스타일 → Map(스타일 id → 이름): 새 문서 틀(template)의 값 그대로이고 아무도 정하지 않은(decided 에 없는) 것만 */
export function openObjectStyles(doc, template, decided = new Set()) {
  if (!templates.has(template)) templates.set(template, new Map(styleDefinitions(template).filter((s) => OWN_OBJECT_STYLES.includes(s.name)).map((s) => [s.name, shapeOf(template, s)])));
  const std = templates.get(template); const named = styleDefinitions(doc).filter((s) => s.type !== 'CHAR' && std.has(s.name));
  // 이름이 겹친 스타일은 어느 것이 쓰일지 모르므로 손대지 않는다
  return new Map(named.filter((s) => !decided.has(s.name) && named.filter((x) => x.name === s.name).length === 1 && shapeOf(doc, s) === std.get(s.name)).map((s) => [String(s.id), s.name]));
}

/**
 * 글자 모양 charPr 이 스타일 def 에 글꼴만 바꿔 입힌 것과 같은가 — 서버가 예시 글꼴을 입힌 단위 줄을 서식 점검이 '글자 모양을 덧줬다'로 세지 않게
 * (server/format-check.js style_override — 아무도 정하지 않은 스타일만. 견주는 법은 그 점검과 같다: 강조·쪽 맞추기 조이기 범위는 같은 꼴)
 */
export function onlyFontDiffers(doc, charPr, def) {
  const font = charShapeProps(doc, charPr)?.font; if (!font) return false;
  const h = new doc.header.constructor(doc.header.xml);
  return sameShapeValues(h, 'charPr', charPr, charVariant(h, def.charPrId, { font }));
}

/**
 * 서버가 고른 스타일 st({ styleId, paraPr, charPr })에 예시 꼴을 입힌다 → 같은 꼴의 새 값(입힐 것이 없으면 st 그대로).
 * doc.ownLook = 반영하는 동안만 서버가 두는 함수 () => { look, open } | null(server/object-look.js) — 없으면 예전 그대로. h = 쓸 머리(미리 보기는 사본)
 */
export function dressOwnStyle(doc, h, st) {
  const own = st && typeof doc.ownLook === 'function' ? doc.ownLook() : null;
  const name = own?.open.get(String(st?.styleId)); if (!name) return st;
  const { look } = own; const cap = CAPTION[name] ? look[CAPTION[name]] || look.table || look.figure : null;
  if (!cap && !look.font) return st;
  return { ...st, charPr: charVariant(h, st.charPr, cap ? cap.char : { font: look.font }), ...(cap?.align ? { paraPr: h.paraPrVariant(st.paraPr, { align: cap.align }) } : {}) };
}
