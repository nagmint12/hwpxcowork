// [hwpx-cowork] 예시 문단의 실제 모양 → 스타일 정의 값(2026-12-03 — 기관 서식 skill 핵심판).
// 원칙: 수치는 AI 가 내지 않는다 — AI 는 '이 역할 = 예시의 이 문단(s0/p3)'만 고르고, 글꼴·크기·장평·자간·줄 간격·들여쓰기·글머리는 서버가 그 문단에서 읽는다.
// 글자 모양은 글자 수가 가장 많은 모양(자간은 그 모양 안의 최빈값 — 줄 맞춤으로 run 마다 손댄 자간을 규칙으로 삼지 않는다).
import { inspectFormatting, defineStyle, formattingCatalogReadOnly, styleDefinitions, charShapeProps, charFontSpace, charDeltaVariant, applyShapesKeepEmphasis, mainCharPr, charPrCounts, tightenedOnly, sameShapeValues, EMPHASIS_NAMES } from '../formatting.js';
import { paraMarker } from '../table-edit.js';
import { Section } from '../section.js';
import { attr } from '../xmlscan.js';
import { withWhere, EngineError, quote } from '../errors.js';
import { expandPeerRefs, roleEvidence, paragraphEvidence, pickSameLook } from './same-look.js';

// [hwpx-cowork] 2026-12-03(시험 문서 기본계획 실행 분석 — 사용자 지시 'skill 을 더 정확히'): 역할 하나를 예시 문단 하나로만 배우면
//   ① 핵심어만 굵게 쓴 문단에서 굵은 글자가 많으면 역할 전체가 굵게(◦ 2수준), 적으면 보통(□ 1수준)으로 갈렸고
//   ② 괄호 안 작은 고딕 주석이 섞인 문단을 고르면 3수준이 맑은 고딕 13pt 가 됐다(본문 '-' 줄은 모두 휴먼명조 15pt).
// 그래서 같은 글머리(앞 빈칸 수 + 첫 기호)의 본문 문단을 모두 모아 글자 수로 바탕 모양을 고르고, 굵게 섞임은 '강조'로 따로 적는다.
const PEERS_MAX = 400;
/** 글머리 열쇠: 앞 빈칸 수 + 첫 기호(□·◦·-·*·※ …) — 글로 시작하는 문단·빈 줄은 null */
export function markerKey(text) {
  const t = String(text ?? ''); const m = paraMarker(t);
  if (m === 'text' || m === 'blank') return null;
  return `${/^[\s\u3000]*/.exec(t)[0].length}|${m}`;
}
/** 역할의 예시 문단(from)과 같은 글머리의 본문 문단들(from 포함, 칸·글상자 안 문단이면 from 하나) */
export function rolePeers(doc, from) {
  if (/\/n\d/.test(String(from))) return [from];
  const paras = doc.paragraphs({ nested: false });
  const me = paras.find((p) => p.ref === from);
  const key = markerKey(me?.text);
  if (!key) return [from];
  // [hwpx-cowork] 2026-12-04 같은 기호를 쓴 참고·주석도 기존 문단 스타일이나 들여쓰기가 다르면 구별한다. 표본 한도에도 대표 문단은 남긴다.
  const shape = (ref) => {
    const { sec, p } = doc.resolve(ref);
    const token = sec.tokens[p.openTok], pp = attr(sec.xml, token, 'paraPrIDRef') || '0';
    const block = doc.header.block('paraPr', pp) || '';
    return [attr(sec.xml, token, 'styleIDRef') || '0', ...(block.match(/<(?:hc:(?:left|intent)|hh:heading)\b[^>]*\/>/g) || [])].join('|');
  };
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 대표 글자 모양(글자가 가장 많은 모양)의 글자 크기·한글 글꼴도 견준다. 같은 번호('1.')로 시작하는 15pt 제목과
  // 11pt 본문이 한 무리로 묶여, 글자 수가 많은 본문 꼴(11pt 보통)이 「대제목」 스타일로 저장됐다. 굵기는 견주지 않는다 — 굵게는 '강조' 셈(paragraphStyleFormat)이 맡는다
  let faceOf = null; const looks = new Map();
  const charKey = (ref) => {
    let id = null; try { id = mainCharPr(doc, ref); } catch { id = null; }
    if (id == null) return '';
    if (!looks.has(id)) {
      if (!faceOf) { const fonts = formattingCatalogReadOnly(doc).fonts; faceOf = (fid) => fonts.find((f) => f.lang === 'HANGUL' && String(f.id) === String(fid))?.name ?? String(fid); }
      const c = charLook(doc, id, faceOf); looks.set(id, `${c.height}|${c.face}`);
    }
    return looks.get(id);
  };
  const sample = shape(from); const sampleChar = charKey(from);
  return [from, ...paras.filter((p) => p.ref !== from && !p.hidden && markerKey(p.text) === key && shape(p.ref) === sample && charKey(p.ref) === sampleChar).slice(0, PEERS_MAX - 1).map((p) => p.ref)];
}

// 언어별 글꼴: 한/글 문서는 보통 언어마다 같은 글꼴이다. 예시 전체에서 그 한글 글꼴의 글자가 늘 같은 다른 글꼴(영문 HCI Poppy 등)과 짝이면(95% 이상) 따르고,
// 그렇지 않으면 한글 글꼴로 맞춘다(2026-12-03 사용자 결정 — '모든 것에서 그렇게 나와서 학습했다면 올바른 방향').
const LANGS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
const PAIR_SHARE = 0.95;
// [hwpx-cowork] 2026-12-04 최종본 문단의 글자마다 실제 run을 센다. 표 바깥 run이 첫 칸 글을 가져가거나 XML 이스케이프가 여러 표가 되는 것을 막는다.
function languagePairs(doc) {
  const catalog = formattingCatalogReadOnly(doc);
  const counts = new Map();
  for (const sec of doc.sections) {
    const excluded = new Set();
    for (const p of sec.paras) {
      if (p.container === 'hp:fieldBegin' || excluded.has(p.parent) || !Section.visibleParagraph(p, 'final')) { excluded.add(p); continue; }
      for (const c of Section.visibleChars(p, 'final')) {
        const id = c.run?.charPr ?? '0';
        counts.set(id, (counts.get(id) || 0) + 1);
      }
    }
  }
  const out = new Map();
  for (const { id, props } of catalog.charProperties) {
    const n = counts.get(id), f = props.fonts;
    if (!n || !f.hangul) continue;
    if (!out.has(f.hangul)) out.set(f.hangul, Object.fromEntries(LANGS.slice(1).map((l) => [l, new Map()])));
    const row = out.get(f.hangul);
    for (const l of LANGS.slice(1)) row[l].set(f[l], (row[l].get(f[l]) || 0) + n);
  }
  return out;
}
/**
 * 한글 글꼴 face 의 다른 언어 글꼴 결정 → { 언어: { face, share, sample? } }(한글 글꼴과 다른 짝만 — 없으면 {}).
 * [hwpx-cowork] 2026-12-04 sample = 역할 대표 글자 모양의 언어별 글꼴({ latin:'바탕', … }): 예시 전체 95% 짝이 없어도 대표 문단의 글꼴이 그 한글 글꼴 글자의
 * 다수(절반 넘게)가 쓰는 짝이면 따른다 — 운영 실측(실문서B): 굴림체 글자의 영문이 93% 바탕(나머지 7%는 굴림체)이라 95% 에 못 미쳐 역할 스타일 영문이 굴림체가 됐다
 * (숫자·영문 모양이 바뀜). 대표 문단만 다른 소수 짝(한 문단만 바꾼 한자 글꼴)은 종전처럼 따르지 않는다(12-03 사용자 결정)
 */
export function languageFontDecision(doc, face, pairs = languagePairs(doc), sample = null) {
  const row = pairs.get(face); const out = {};
  if (!row) return out;
  for (const l of LANGS.slice(1)) {
    const total = [...row[l].values()].reduce((s, v) => s + v, 0); if (!total) continue;
    const [top, n] = [...row[l]].sort((a, b) => b[1] - a[1])[0];
    if (top && top !== face && n / total >= PAIR_SHARE) { out[l] = { face: top, share: Math.round((n / total) * 1000) / 1000 }; continue; }
    const mine = sample?.[l]; const k = mine ? row[l].get(mine) || 0 : 0;
    if (mine && mine !== face && k / total > 0.5) out[l] = { face: mine, share: Math.round((k / total) * 1000) / 1000, sample: true };
  }
  return out;
}

/** 문단 모양의 엔진 글머리(paraPr heading) → defineStyle 의 heading | undefined */
function headingOf(doc, paraPrId) {
  const block = doc.header.block('paraPr', paraPrId) || '';
  const h = /<hh:heading\b([^>]*)\/>/.exec(block)?.[1]; if (!h) return undefined;
  const g = (k) => (new RegExp(`\\s${k}="([^"]*)"`).exec(h) || [])[1];
  const type = g('type'); if (!type || type === 'NONE') return undefined;
  const level = Number(g('level') || 0) + 1;
  if (type === 'BULLET') { const b = doc.header.block('bullet', g('idRef')) || ''; const ch = (/\schar="([^"]*)"/.exec(b) || [])[1]; return ch ? { type, char: ch } : undefined; }
  if (type === 'NUMBER') { const n = doc.header.block('numbering', g('idRef')) || ''; const head = new RegExp(`<hh:paraHead\\b[^>]*\\slevel="${level}"[^>]*>`).exec(n)?.[0] || ''; const fmt = (/\snumFormat="([^"]*)"/.exec(head) || [])[1]; return { type, level, ...(fmt ? { format: fmt } : {}) }; }
  if (type === 'OUTLINE') return { type, level };
  return undefined;
}

/**
 * [hwpx-cowork] 2026-12-19 L10 글자 모양 id → 강조 상태 글(음영 색 · 글자 테두리·배경의 모양 · 기울임·밑줄·취소선·외곽선·그림자·양각·음각 — 굵게 뺌).
 * 글자 테두리는 번호가 아니라 borderFill 정의(번호 뺀)로 견준다 — 번호만 다르고 모양이 같은(둘 다 없음) 테두리를 다른 강조로 세지 않게
 */
function emphasisSignature(doc) {
  const memo = new Map();
  const fill = (id) => (doc.header.block('borderFill', id) || `#${id}`).replace(/^(<hh:borderFill\b[^>]*?)\sid="[^"]*"/, '$1');
  return (id) => {
    const key = String(id ?? '');
    if (!memo.has(key)) {
      const x = doc.header.block('charPr', key) || '';
      const head = /^<hh:charPr\b[^>]*>/.exec(x)?.[0] || '';
      const shade = /\sshadeColor="([^"]*)"/.exec(head)?.[1] ?? 'none';
      const bf = /\sborderFillIDRef="([^"]*)"/.exec(head)?.[1];
      const tags = (x.match(/<hh:(?:italic|underline|strikeout|outline|shadow|emboss|engrave)\b[^>]*\/>/g) || []).join('');
      memo.set(key, `${shade}|${bf == null ? '' : fill(bf)}|${tags}`);
    }
    return memo.get(key);
  };
}

const leadOf = (text) => /^[\s\u3000\u2007\u00a0]*/u.exec(String(text ?? ''))[0].length;
/** 저장 줄로 센 줄 수(저장 줄이 없거나 숨은 구성원을 품은 문단은 0 = 모름) */
function savedLines(doc, ref) {
  let sec, p; try { ({ sec, p } = doc.resolve(ref)); } catch { return 0; }
  if (p.members || !p.lineseg) return 0;
  const end = p.chars.reduce((n, c) => n + c.ch.length, 0) + 8 * p.anchors.length;   // 글 길이(줄 정보 단위 — charBreakParagraphs 와 같은 모형)를 넘는 자리는 낡은 저장 줄이라 세지 않는다
  return new Set([...sec.xml.slice(p.lineseg.start, p.lineseg.end).matchAll(/<hp:lineseg\b[^>]*?\btextpos="(\d+)"/g)].map((m) => Number(m[1])).filter((n) => n === 0 || n < end)).size;
}
const WRAPPED_MIN = 3;        // 두 줄 이상인 문단이 이보다 적으면 예전대로 최빈값
const INDENT_APART_PT = 2;    // 이 안의 차이는 손으로 맞춘 흔들림으로 본다
/**
 * [hwpx-cowork] 2026-12-23 들여쓰기·내어쓰기는 두 줄 이상인 문단에서 배운다(계획 문서 실험 P3 — KISA '부서별 주요계획'의 '○' 96문단: 두 줄 이상인 문단은 모두 −29~−33pt 로
 * 조금씩 흩어지고 한 줄 문단 10개만 똑같이 −24.4pt 라, 최빈값이 −24.4pt 가 되어 쓴 문서의 둘째 줄이 첫 줄 글보다 왼쪽으로 나왔다). 한 줄 문단의 값은 보이지 않으므로 근거가 아니다.
 * 앞 빈칸 수·왼쪽 오른쪽 여백·정렬·자동 글머리·줄 나눔 설정이 고른 문단과 같은 두 줄 이상 문단들의 가운데 값과 2pt 넘게 다를 때만, 그 가운데 값에 가장 가까운 실제 문단으로 바꾼다(없으면 null)
 */
function wrappedIndent(doc, seen, selected) {
  const s = selected.paragraph; const lead = leadOf(selected.text); const num = (v) => Number(v) || 0;
  // 고른 문단의 문단 모양을 통째로 쓰므로(paraPrId) 들여쓰기 말고 함께 따라올 것이 같아야 한다 — 글머리가 사라지거나 '-' 로 바뀌지 않게(독립 검증)
  const restOf = (q) => JSON.stringify([headingOf(doc, q.paraPrId) ?? null, /<hh:breakSetting\b[^>]*>/.exec(doc.header.block('paraPr', q.paraPrId) || '')?.[0] ?? null]);
  const rest = restOf(selected);
  const list = [...seen].filter(([, q]) => String(q.text || '').trim() && leadOf(q.text) === lead && q.paragraph.align === s.align && restOf(q) === rest
    && num(q.paragraph.leftMarginPt) === num(s.leftMarginPt) && num(q.paragraph.rightMarginPt) === num(s.rightMarginPt)).filter(([ref]) => savedLines(doc, ref) >= 2).map(([, q]) => q);
  if (list.length < WRAPPED_MIN) return null;
  const by = list.map((q) => num(q.paragraph.indentPt)).sort((a, b) => a - b); const mid = by[(by.length - 1) >> 1];
  if (Math.abs(mid - num(s.indentPt)) <= INDENT_APART_PT) return null;
  // 줄 간격·문단 위아래 간격은 고른 문단(최빈값)과 같은 문단에서만 — 들여쓰기 말고 다른 값이 함께 바뀌지 않게
  const same = list.filter((q) => JSON.stringify(q.paragraph.lineSpacing) === JSON.stringify(s.lineSpacing) && num(q.paragraph.spaceBeforePt) === num(s.spaceBeforePt) && num(q.paragraph.spaceAfterPt) === num(s.spaceAfterPt));
  const near = same.sort((a, b) => Math.abs(num(a.paragraph.indentPt) - mid) - Math.abs(num(b.paragraph.indentPt) - mid))[0];
  return near && Math.abs(num(near.paragraph.indentPt) - mid) <= INDENT_APART_PT ? near : null;
}

/**
 * 예시 문단 ref(와 같은 글머리 문단들 — peers) → { format: defineStyle 의 format, text, empty, charPrId, emphasis?, peers, spacingShare }.
 * 바탕 모양 = 글꼴·크기·기울임·밑줄·장평·색이 같은 묶음 가운데 글자 수가 가장 많은 것. 그 안에서 굵은 글자가 15~85% 면 바탕은 보통, emphasis:'bold'(핵심어 굵게).
 * 자간 = 그 묶음 안 다수(60% 이상)일 때 그 값, 대부분이 한쪽(좁힘·넓힘)이면 그 가운데 가장 많은 값, 아니면 0(줄 맞춤으로 문단마다 손댄 자간은 규칙이 아니다)
 */
export function paragraphStyleFormat(doc, ref, { peers = null } = {}) {
  const f = inspectFormatting(doc, ref, { fingerprint: false });
  const refs = peers?.length ? peers : [ref];
  const groups = new Map(); const seen = new Map();
  for (const pr of refs) {
    let info; try { info = pr === ref ? f : inspectFormatting(doc, pr, { fingerprint: false }); } catch { continue; }
    seen.set(pr, info); const runs = info.runs;
    for (const r of runs) {
      const c = r.char; if (!String(r.text || '').trim()) continue;   // 빈칸만 든 조각(글머리 뒤 빈칸 등)은 모양 셈에서 뺀다
      const key = JSON.stringify([c.font, c.sizePt, !!c.italic, !!c.underline, c.ratioPct, c.color]);
      const g = groups.get(key) || { char: c, n: 0, bold: 0, runs: [] };
      const n = Math.max(1, r.end - r.start); g.n += n; if (c.bold) g.bold += n;
      g.runs.push({ id: r.charPrId, n, spacing: c.spacingPct ?? 0, bold: !!c.bold });
      groups.set(key, g);
    }
  }
  const top = [...groups.values()].sort((a, b) => b.n - a.n)[0];
  // [hwpx-cowork] 2026-12-11 빈 줄 역할 스타일(사용자 지시): 예시 문단이 빈 문단(글이 없거나 빈칸뿐)이면 그 문단의 글자 모양(빈 문단의 글자 크기 —
  //   한/글 문서는 항목 사이 빈 줄을 1~8pt 로 작게 두어 세로 간격을 맞춘다)과 문단 모양을 그대로 배운다 — 같은 글머리 문단 셈은 하지 않는다.
  //   검증예시5(행정안전부 공고문): 「행안부 빈 줄」 ← 빈 문단 s0/p13 이 '글자가 없습니다'로 거절되자 AI 가 '앞 항목과 같은 스타일의 빈 문단'으로 바꿔
  //   빈 줄 64개가 본문 크기 15pt 로 들어갔다(예시 빈 줄 평균 8.6pt)
  if (!top && !String(f.text || '').trim()) {
    const id = f.emptyCharPrId ?? f.runs[0]?.charPrId ?? null;
    const bc = charShapeProps(doc, id);
    if (bc) {
      const p = f.paragraph; const heading = headingOf(doc, f.paraPrId);
      const format = {
        char: { font: bc.font, sizePt: bc.sizePt, bold: !!bc.bold, italic: !!bc.italic, underline: !!bc.underline, ratioPct: bc.ratioPct, spacingPct: bc.spacingPct ?? 0, color: bc.color, fontSpace: !!charFontSpace(doc, id) },
        paragraph: { align: p.align, lineSpacing: p.lineSpacing, spaceBeforePt: p.spaceBeforePt || 0, spaceAfterPt: p.spaceAfterPt || 0, indentPt: p.indentPt || 0, leftMarginPt: p.leftMarginPt || 0, rightMarginPt: p.rightMarginPt || 0, ...(heading ? { heading } : {}) },
      };
      return { format, text: f.text, empty: false, blank: true, paraPrId: f.paraPrId, charPrId: String(id), peers: 1, spacingShare: 1 };
    }
  }
  const boldShare = top ? top.bold / top.n : 0;
  // [hwpx-cowork] 2026-12-04 설계의 15~85% 양 끝은 모두 부분 강조에 속한다.
  const baseBold = boldShare > 0.85; const emphasis = !baseBold && boldShare >= 0.15 ? 'bold' : null;
  const baseRuns = top ? top.runs.filter((r) => r.bold === baseBold) : [];
  // [hwpx-cowork] 2026-12-04 자간은 대표 글꼴·크기 묶음 전체의 글자 수로 판정한다. 강조 조각도 분모에 든다.
  const sp = new Map(); for (const r of top?.runs || []) sp.set(r.spacing, (sp.get(r.spacing) || 0) + r.n);
  const spTotal = [...sp.values()].reduce((a, b) => a + b, 0);
  const [spTop, spN] = [...sp].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] || [0, 0];
  const spacingShare = spTotal ? spN / spTotal : 1;
  // [hwpx-cowork] 2026-12-30 다수 값이 없어도 글의 대부분(60% 이상)이 같은 쪽(좁힘 또는 넓힘)으로 손댄 자간이면 0 이 아니라 그 가운데 가장 많은 값이다 —
  // 본문이 -8~-14% 로 갈린 보고서를 0 으로 배워 새 문서의 본문이 예시보다 넓어졌다(클라우드 실험). 0 이 섞인 줄 맞춤은 예전처럼 0
  const side = (sign) => [...sp].filter(([v]) => Math.sign(v) === sign);
  const leaning = spacingShare >= 0.6 ? null : [side(-1), side(1)].find((list) => list.reduce((a, [, n]) => a + n, 0) >= spTotal * 0.6);
  const spacing = spacingShare >= 0.6 ? Number(spTop) : leaning ? Number(leaning.sort((a, b) => b[1] - a[1] || Math.abs(a[0]) - Math.abs(b[0]))[0][0]) : 0;
  const c = top ? { ...top.char, bold: baseBold } : null;
  // [hwpx-cowork] 2026-12-22 글꼴에 어울리는 빈칸도 대표 묶음의 글자 수가 많은 쪽
  const fontSpace = (top?.runs || []).reduce((s, r) => s + (charFontSpace(doc, r.id) ? r.n : -r.n), 0) > 0;
  // [hwpx-cowork] 2026-12-04 문단 모양도 같은 글머리 문단들의 최빈값(문단 수 — 같으면 대표 문단 값): 대표 문단 하나의 고유값(정렬·줄 간격·문단 위아래 간격)이
  // 역할 값이 되지 않게. 들여쓰기·왼쪽 여백·글머리는 rolePeers 가 같은 것만 모으므로 그대로다
  const paraKey = (x) => JSON.stringify([x.align, x.lineSpacing, x.spaceBeforePt || 0, x.spaceAfterPt || 0, x.indentPt || 0, x.leftMarginPt || 0, x.rightMarginPt || 0]);
  let selected = f;
  if (refs.length > 1) {
    const votes = new Map();
    for (const pr of refs) {
      const q = seen.get(pr); if (!q || !String(q.text || '').trim()) continue;
      const k = paraKey(q.paragraph);
      const v = votes.get(k) || { n: 0, mine: pr === ref, variants: new Map() };
      const variant = v.variants.get(q.paraPrId) || { sample: q, n: 0 };
      variant.n++;
      v.variants.set(q.paraPrId, variant);
      v.n++;
      votes.set(k, v);
    }
    const best = [...votes.values()].sort((a, b) => b.n - a.n || Number(b.mine) - Number(a.mine))[0];
    if (best) selected = [...best.variants.values()].sort((a, b) => b.n - a.n)[0].sample;
    selected = wrappedIndent(doc, seen, selected) || selected;
  }
  const p = selected.paragraph;
  const heading = headingOf(doc, selected.paraPrId);
  const format = {
    ...(c ? { char: { font: c.font, sizePt: c.sizePt, bold: !!c.bold, italic: !!c.italic, underline: !!c.underline, ratioPct: c.ratioPct, spacingPct: spacing, color: c.color, fontSpace } } : {}),
    paragraph: { align: p.align, lineSpacing: p.lineSpacing, spaceBeforePt: p.spaceBeforePt || 0, spaceAfterPt: p.spaceAfterPt || 0, indentPt: p.indentPt || 0, leftMarginPt: p.leftMarginPt || 0, rightMarginPt: p.rightMarginPt || 0, ...(heading ? { heading } : {}) },
  };
  // 대표 글자 모양 id(언어별 장평·크기 비율·위치를 옮길 때 — alignLanguageShapes): 바탕 굵기 조각 가운데 자간이 고른 값인 가장 긴 것
  // [hwpx-cowork] 2026-12-19 L10 — 먼저 강조 상태(음영·글자 테두리·밑줄·기울임 등 — 굵게는 위 baseBold)가 바탕 조각들의 글자 수로 가장 많은 조각들에서 고른다
  // (1차 평가 24: 줄 맞춤으로 조각마다 자간이 달라 스타일 자간이 0 이 되자 자간 0 인 조각 = 라벨 '(총괄)' 두 글자(회색 글자 배경)가 대표가 되어 스타일 전체가 음영 —
  // 12-14 alignLanguageShapes 가 대표 모양을 글자 테두리·음영까지 그대로 옮긴다). 부분 강조는 스타일이 아니다(12-14 규칙) — 문단 전체가 음영이면 음영이 바탕
  const emphOf = emphasisSignature(doc);
  const sigN = new Map(); for (const r of baseRuns) { const s = emphOf(r.id); sigN.set(s, (sigN.get(s) || 0) + r.n); }
  const mainSig = [...sigN].sort((a, b) => b[1] - a[1])[0]?.[0];
  const rep = baseRuns.length ? [...baseRuns].sort((a, b) => (Number(emphOf(b.id) === mainSig) - Number(emphOf(a.id) === mainSig)) || (Number(b.spacing === spacing) - Number(a.spacing === spacing)) || b.n - a.n)[0] : null;
  return { format, text: f.text, empty: !c, paraPrId: selected.paraPrId, charPrId: rep?.id ?? null, ...(emphasis ? { emphasis, boldShare: Math.round(boldShare * 100) / 100 } : {}), peers: refs.length, spacingShare: Math.round(spacingShare * 100) / 100 };
}

/** 문단의 (문단 모양 id, 글자 수가 가장 많은 글자 모양 id) — [hwpx-cowork] 2026-12-05 header 재파싱·SHA 지문 없이 직접 읽는다 */
function shapeKey(doc, ref) {
  const { sec, p } = doc.resolve(ref);
  const chars = Section.visibleChars(p, 'final');
  if (!chars.length) return null;
  const n = new Map();
  let text = '';
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    text += ch.ch;
    const id = ch.run?.charPr ?? '0';
    n.set(id, (n.get(id) || 0) + 1);
  }
  let cp = null, best = -1;
  for (const [id, cnt] of n) if (cnt > best) { best = cnt; cp = id; }
  if (cp == null) return null;
  const tok = sec.tokens[p.openTok];
  const styleId = attr(sec.xml, tok, 'styleIDRef') ?? '0';
  const paraPrId = attr(sec.xml, tok, 'paraPrIDRef') ?? '0';
  return JSON.stringify([p.container, styleId, paraPrId, cp, markerKey(text)]);
}

/**
 * [hwpx-cowork] 2026-12-03(실제 Codex 실행 뒤 — 지휘자 지시): 예시 사본의 역할 문단과, 그와 문단 모양·주된 글자 모양 id 가 같은 문단에
 * 그 역할 스타일을 입혀 둔다 — 모양 id 는 그대로 두고 styleIDRef 만. 범위를 그대로 끼우든 모델이 XML 을 복사하든 스타일 이름이 따라간다.
 * roles = [{ name, from, id(스타일 id) }] → 바꾼 문단 수
 */
export function markRoleParagraphs(doc, roles, { heads = null, ambiguous = null, decided = null } = {}) {
  const want = new Map(); const byRef = new Map(); const sharing = new Map(); const keyOf = new Map();
  for (const r of roles) {
    // [hwpx-cowork] 2026-12-04 사람이 가리킨 문단은 그 역할이 우선이다.
    // [hwpx-cowork] 2026-12-14 여러 역할이 같은 모양을 쓰면(제목·장 제목·본문이 모두 같은 글꼴·크기 등) 그 모양의 적지 않은 문단은 글머리·영역 머리·글의 생김으로
    // 가른다(engine/agency/same-look.js — 사용자 지시: 같은 꼴이어도 역할은 따로 스타일). 하나로 좁혀지지 않으면 표시하지 않고 ambiguous 로 알린다(예전: 모두 표시 안 함 —
    // 문서 틀이 그 문단을 가장 가까운 역할로 골라 본문이 '제목' 스타일로 적혔다)
    const k = shapeKey(doc, r.from); keyOf.set(r, k);
    if (k && !r.onlySample) { want.set(k, want.has(k) ? null : String(r.id)); if (!sharing.has(k)) sharing.set(k, []); sharing.get(k).push(r); }
  }
  const textOf = (ref) => { try { return doc.text(ref, 'final'); } catch { return ''; } };
  // [hwpx-cowork] 2026-12-14 검증 지적: 같은 꼴 묶음에서 peers 를 적지 않은 역할의 자동 표본(같은 글머리·같은 모양 문단 — rolePeers)은 묶음의 다른 역할도
  // 글머리가 같으면 두 역할에 똑같이 잡힌다 — 그 표본은 그 역할의 것이라 할 수 없으므로 문단 표시·근거에 쓰지 않고 아래 근거로 가른다(예전: 둘 다 적은 것으로 보아 '둘 다 peers 에 적음')
  const autoShared = new Set();
  for (const list of sharing.values()) {
    if (list.length < 2) continue;
    const marks = new Map(); const markOf = new Map();
    for (const r of list) { const m = markerKey(textOf(r.from)); markOf.set(r, m); marks.set(m, (marks.get(m) || 0) + 1); }
    for (const r of list) if (!r.listed && marks.get(markOf.get(r)) > 1) autoShared.add(r);
  }
  for (const r of roles) if (!autoShared.has(r)) for (const ref of r.peers || []) { if (!byRef.has(ref)) byRef.set(ref, new Set()); byRef.get(ref).add(String(r.id)); }
  for (const r of roles) byRef.set(r.from, new Set([String(r.id)]));
  if (!want.size && !byRef.size) return 0;
  // 같은 모양을 여럿이 쓰는 역할의 근거(표본 = 그 역할로 정한 문단)
  const firstRef = doc.paragraphs({ nested: false }).find((p) => !p.hidden && String(p.text ?? '').trim())?.ref ?? null;
  for (const list of sharing.values()) {
    if (list.length < 2) continue;
    for (const r of list) {
      const samples = (r.listed ? r.peers : autoShared.has(r) ? [r.from] : [r.from, ...(r.peers || []).filter((x) => x !== r.from)]).map((ref) => ({ ref, text: textOf(ref) }));
      r.ev = roleEvidence(samples, { heads, firstRef, listed: r.listed });
    }
  }
  const edits = new Map(); let n = 0;
  for (const p of doc.paragraphs({ nested: true })) {
    if (p.hidden) continue;
    let k; try { k = shapeKey(doc, p.ref); } catch { continue; }
    let sid = null;
    const named = byRef.get(p.ref);
    if (named?.size === 1) sid = [...named][0];
    else if (named?.size > 1) { if (ambiguous) ambiguous.push({ ref: p.ref, roles: roles.filter((r) => named.has(String(r.id))).map((r) => r.name), why: 'listed' }); continue; }
    else if (k && want.get(k) != null) sid = want.get(k);
    else if (k && sharing.get(k)?.length > 1) {
      const text = textOf(p.ref); if (!text.trim()) continue;
      const got = pickSameLook(paragraphEvidence(p.ref, text, { heads: /\/n\d/.test(p.ref) ? null : heads }), sharing.get(k));
      if (got.role) { sid = String(got.role.id); if (decided) decided.push({ ref: p.ref, role: got.role.name }); }
      // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 글머리가 맞는 역할이 모두 넓히지 않는 역할(첫 글뿐·peers 로 다 적은 역할)이면 그 역할들을 알린다(why 'excluded')
      else { if (ambiguous) ambiguous.push({ ref: p.ref, roles: (got.candidates.length ? got.candidates : got.excluded?.length ? got.excluded : sharing.get(k)).map((r) => r.name), why: got.candidates.length ? 'tie' : got.excluded?.length ? 'excluded' : 'mark' }); continue; }
    }
    if (sid == null) continue;
    const { sec, p: para } = doc.resolve(p.ref);
    const open = sec.xml.slice(para.start, sec.xml.indexOf('>', para.start) + 1);
    if (!/^<hp:p\b/.test(open)) continue;
    const next = /\sstyleIDRef="[^"]*"/.test(open) ? open.replace(/(\sstyleIDRef=")[^"]*(")/, `$1${sid}$2`) : open.replace(/^<hp:p\b/, `<hp:p styleIDRef="${sid}"`);
    if (next === open) continue;
    if (!edits.has(sec)) edits.set(sec, []);
    edits.get(sec).push({ start: para.start, end: para.start + open.length, text: next }); n++;
  }
  for (const [sec, list] of edits) {
    // [hwpx-cowork] 2026-12-30 앞에서부터 조각을 모아 한 번에 잇는다 — 문단마다 구역 XML 을 통째로 다시 이으면 문단 수 × 문서 크기라, 표 458개 보고서의 서식 저장이 4분 17초
    // 걸렸다(클라우드 실험. 표 102개 지어낸 문서로 재면 저장 37.6초 가운데 이 줄이 35초)
    const xml = sec.xml; const parts = []; let at = 0;
    for (const e of list.sort((a, b) => a.start - b.start)) { parts.push(xml.slice(at, e.start), e.text); at = e.end; }
    sec.load(parts.join('') + xml.slice(at));
  }
  return n;
}

/** styles[].peers 목록 → [from, …적은 문단](주소마다 예시에 있는지 본다) */
function listedPeers(doc, s) {
  const got = expandPeerRefs(s.peers, PEERS_MAX);
  if (got.bad) throw new EngineError('BAD_ARGS', `peers 의 ${quote(got.bad)} — ${got.why}`);
  const known = new Set(doc.paragraphs({ nested: true }).map((p) => p.ref));
  const missing = got.refs.filter((ref) => !known.has(ref));
  if (missing.length) throw new EngineError('BAD_ARGS', `peers 의 ${missing.slice(0, 6).map((r) => quote(r)).join(' · ')}${missing.length > 6 ? ` 외 ${missing.length - 6}개` : ''} 이(가) 예시의 문단이 아닙니다`);
  const refs = [s.from, ...got.refs.filter((ref) => ref !== s.from)];
  return { refs: refs.slice(0, PEERS_MAX), cut: (got.cut || 0) + Math.max(0, refs.length - PEERS_MAX) };
}

/**
 * 역할 스타일을 문서(doc — 예시 사본)에 정의한다. styles = [{ name, from }] — 이미 같은 이름이 있으면 그 정의를 예시 문단 값으로 고친다(update).
 * → [{ name, from, id, values: format }]
 */
export function defineRoleStyles(doc, styles) {
  const out = [];
  // [hwpx-cowork] 2026-12-04 스타일 정의 전 원본에서 한 번만 센다. 나중에 내용이 달라진 문서에는 이전 결정을 재사용하지 않는다.
  const pairs = styles?.length ? languagePairs(doc) : null;
  // 역할 대표 글자 모양의 언어별 글꼴(정의 전 원본 — 정의가 더하는 글자 모양은 번호가 뒤라 겹치지 않는다)
  const sampleFonts = styles?.length ? new Map(formattingCatalogReadOnly(doc).charProperties.map((x) => [x.id, x.props.fonts])) : null;
  // [hwpx-cowork] 2026-12-05 실문서(행안부 등)에 '바탕글' 이름이 2개 이상 중복된 경우 namedStyle('바탕글')이 실패해 역할 스타일 0개가 되던 결함 고침 — 기준 스타일을 ID(0번/Normal/첫 바탕글)로 지정
  const initialStyles = styles?.length ? formattingCatalogReadOnly(doc).styles : [];
  const baseObj = initialStyles.find((x) => x.id === '0' && x.type === 'PARA')
    || initialStyles.find((x) => (x.engName === 'Normal' || x.name === '바탕글') && x.type === 'PARA')
    || initialStyles.find((x) => x.type === 'PARA') || null;
  const baseStyle = baseObj ? baseObj.id : undefined;
  for (const s of styles || []) {
    // [hwpx-cowork] 2026-12-11 오류 자리: 안쪽(예시 문단 찾기·스타일 짓기) 오류에 어느 스타일·예시 문단인지 붙인다
    const at = `스타일 「${s.name}」(예시 문단 ${s.from})`;
    let peers, got, peersCut = 0;
    try {
      // [hwpx-cowork] 2026-12-14 peers 목록 = 이 역할의 다른 예시 문단(AI 가 적은 것 — 같은 꼴을 여러 역할이 쓸 때 문단마다 역할을 정한다)
      if (Array.isArray(s.peers)) ({ refs: peers, cut: peersCut } = listedPeers(doc, s));
      else peers = s.peers === false ? [s.from] : rolePeers(doc, s.from);
      got = paragraphStyleFormat(doc, s.from, { peers });
    } catch (e) { throw withWhere(e, at); }
    const { format, empty, blank, paraPrId, charPrId, emphasis, boldShare, spacingShare } = got;
    if (empty) throw new Error(`스타일 「${s.name}」 의 예시 문단 ${s.from} 에 글자가 없습니다 — 글이 있는 문단을 고르세요`);
    const exists = formattingCatalogReadOnly(doc).styles.some((x) => x.name === s.name);
    let r;
    try { r = defineStyle(doc, { name: s.name, baseStyle, type: 'PARA', format: { char: format.char }, nativeParagraph: paraPrId, update: exists }); }
    catch (e) { throw withWhere(e, at); }
    const sample = charPrId != null ? sampleFonts?.get(String(charPrId)) : null;
    const langs = format.char?.font ? languageFontDecision(doc, format.char.font, pairs, sample) : {};
    if (charPrId != null) alignLanguageShapes(doc, r.id, charPrId, format.char?.spacingPct, langs);
    out.push({ name: s.name, from: s.from, id: r.id, values: format, peers: blank ? [s.from] : peers, ...(blank ? { blank: true } : {}), ...(s.peers === false || blank ? { onlySample: true } : {}), ...(Array.isArray(s.peers) && !blank ? { listed: true, ...(peersCut ? { peersCut } : {}) } : {}), ...(emphasis ? { emphasis, boldShare } : {}), spacingShare, ...(Object.keys(langs).length ? { languages: langs } : {}) });
  }
  return out;
}

/**
 * [hwpx-cowork] 2026-12-03 언어별 글꼴·장평·크기 비율·위치(fontRef·ratio·relSz·offset)를 예시 글자 모양 그대로 — 서식 값(format.char.font)은 글꼴 하나라
 * 모든 언어에 한글 글꼴을 넣었다(시험 문서 보도자료 실행: 예시 한자 글꼴 '바탕' → 결과 '함초롬바탕'). 자간은 최빈값(위)이 예시 글자 모양과 같을 때만 언어별 값째.
 * 스타일의 글자 모양은 다른 스타일과 함께 쓸 수 있으므로 고친 것을 새 글자 모양으로 더해 그 스타일만 가리키게 한다
 */
function alignLanguageShapes(doc, styleId, srcCharPrId, spacingPct, langs = null) {
  const h = doc.header;
  const style = h.block('style', styleId); if (!style) return;
  const cid = (/\scharPrIDRef="([^"]*)"/.exec(style) || [])[1];
  const cur = cid != null && h.block('charPr', cid); const src = h.block('charPr', srcCharPrId);
  if (!cur || !src) return;
  const el = (x, tag) => (new RegExp(`<hh:${tag}\\b[^>]*/>`).exec(x) || [])[0];
  const tags = langs ? ['ratio', 'relSz', 'offset'] : ['fontRef', 'ratio', 'relSz', 'offset'];
  const srcSpacing = el(src, 'spacing');
  if (srcSpacing && spacingPct != null && Number((/\shangul="(-?\d+)"/.exec(srcSpacing) || [])[1]) === Math.round(spacingPct)) tags.push('spacing');
  let next = cur;
  for (const t of tags) { const a = el(next, t); const b = el(src, t); if (a && b && a !== b) next = next.replace(a, () => b); }
  // [hwpx-cowork] 2026-12-03 언어별 글꼴: 예시 전체에서 늘 짝인 언어만 예시 글꼴 번호로(나머지는 한글 글꼴 그대로)
  if (langs && Object.keys(langs).length) {
    const a = el(next, 'fontRef');
    if (a) {
      let fr = a;
      // [hwpx-cowork] 2026-12-04 대표 문단이 5% 소수여도 판정된 face의 해당 언어 슬롯 번호를 쓴다.
      const fonts = formattingCatalogReadOnly(doc).fonts;
      for (const [lang, choice] of Object.entries(langs)) {
        const font = fonts.find((f) => f.lang === lang.toUpperCase() && f.name === choice.face);
        if (font) fr = fr.replace(new RegExp(`(\\s${lang}=")\\d+(")`), (_, start, end) => start + font.id + end);
      }
      if (fr !== a) next = next.replace(a, () => fr);
    }
  }
  // [hwpx-cowork] 2026-12-14 스타일 글자 모양 = 대표 글자 모양 그대로(글자 테두리·음영·외곽선·그림자·밑줄 모양까지) — 글꼴(위의 언어별 판정)과 자간(다수 값)만
  // 스타일이 정한 값. 예시 문단에 스타일을 입힐 때(applyRoleStyles) 바탕 모양이 바뀌지 않게(예전: 바탕글 모양에 글꼴·크기·색만 얹어 글자 테두리 번호 등이
  // 달랐다 — 국토교통부 공고문 r3 의 서식 일치 18건 가운데 다수가 이 차이)
  const keep = src.replace(/^<hh:charPr\b[^>]*>/, (t) => t.replace(/\sid="[^"]*"/, cid != null ? ` id="${cid}"` : ''));
  let whole = keep;
  for (const t of ['fontRef', 'spacing']) {
    const a = el(whole, t); const b = el(next, t);
    if (a && b) whole = whole.replace(a, () => b);
    else if (a && !b) whole = whole.replace(a, '');
  }
  next = whole;
  if (next === cur) return;
  const nid = h.addItem('charProperties', 'charPr', next);
  h.xml = h.xml.replace(style, () => style.replace(/(\scharPrIDRef=")[^"]*(")/, `$1${nid}$2`));
}

// [hwpx-cowork] 2026-12-14 예시 문단에 역할 스타일을 입힌다(사용자 지시 — 기관 서식 학습 때 예시를 스타일로 적용해 저장한다: 각 문단은 지정된 스타일 이름을 쓰고,
// 굵게·밑줄 같은 일부 강조는 스타일이 아니라 조각의 글자 모양으로 남는다). markRoleParagraphs 가 styleIDRef 만 바꾼 뒤 부른다.
// 문단마다: 문단 모양 = 스타일 것(쪽 맞추기 조이기 범위 안의 줄 간격은 그 문단 것 — 서식 점검과 같은 범위), 바탕 글자 모양 = 스타일 것 + 그 문단 전체에 준 강조·조이기,
// 다른 조각 = 그 위에 조각과 바탕의 차이. 정렬·여백·들여쓰기·문단 머리·쪽 나눔·글자 크기·한글 글꼴이 스타일과 다른 문단은 '다른 꼴'이라 그 문단 모양을 남기고
// 알린다(학습한 AI 가 그 문단을 다른 역할로 나누면 그 꼴의 스타일이 생긴다 — 예시의 양식 번호 항목처럼 꼴마다 뜻이 있는 문단을 서버가 한 꼴로 덮지 않는다).
const firstTag = (x, tag) => new RegExp(`<${tag}\\b[^>]*/?>`).exec(x || '')?.[0] || '';
const tagAttr = (t, k) => new RegExp(`\\s${k}="([^"]*)"`).exec(t)?.[1] ?? null;
function paraLook(doc, id) {
  const x = doc.header.block('paraPr', id) || '';
  const h = headingOf(doc, id);
  const margin = ['hc:intent', 'hc:left', 'hc:right'].map((t) => tagAttr(firstTag(x, t), 'value') ?? '0');
  return { align: tagAttr(firstTag(x, 'hh:align'), 'horizontal') ?? 'JUSTIFY', margin: margin.join('|'),
    heading: h ? JSON.stringify(h) : '', pageBreak: tagAttr(firstTag(x, 'hh:breakSetting'), 'pageBreakBefore') ?? '0' };
}
function charLook(doc, id, faceOf) {
  const x = doc.header.block('charPr', id) || '';
  const head = /^<hh:charPr\b[^>]*>/.exec(x)?.[0] || '';
  return { height: tagAttr(head, 'height') ?? '1000', face: faceOf(tagAttr(firstTag(x, 'hh:fontRef'), 'hangul')) };
}
const LOOK_WORDS = { align: '정렬', margin: '여백·들여쓰기', heading: '문단 머리', pageBreak: '쪽 나눔', height: '글자 크기', face: '글꼴' };
/**
 * [hwpx-cowork] 2026-12-19 L10 L3(기관서식 샘플 30 평가 07·08·09·16): 줄 나눔이 '글자'(문단 모양 breakNonLatinWord="BREAK_WORD")인데 저장 줄은 어절 경계에서 끊긴
 * 문단 — 한/글은 저장 줄의 가로 기하가 맞으면 저장 줄을 받아 예시는 어절 단위로 보이고, 새로 쓴 글만 낱말 가운데에서 끊긴다. 사실을 알리기만 한다(줄 나눔 설정은 바꾸지 않는다).
 * refs(문단 주소들) → { word:[저장 줄이 모두 어절에서 끊긴 '글자' 문단], oneLine:[저장 줄이 한 줄뿐인 문장 길이(빈칸 뺀 글자 20 이상) '글자' 문단 — 예시에서 줄 나눔이 드러나지 않는다
 *   (샘플 07·08·09·16 의 '글자' 문단 대부분이 이 꼴이었다)], mid(낱말 가운데에서 끊긴 '글자' 문단 수) }. 저장 줄이 없는 문단·짧은 한 줄 문단·글자 단위가 아닌 문단은 세지 않는다.
 * 글자와 누름틀 부호만 든 문단만 본다(줄 정보 textpos 단위 = 글자의 UTF-16 길이 · 부호 하나 8 — engine/doc.js unitModel 과 같은 모형, 탭·개체가 든 문단은 모름)
 */
export function charBreakParagraphs(doc, refs) {
  const out = { word: [], oneLine: [], mid: 0 };
  const memo = new Map();
  const unitOf = (id) => { if (!memo.has(id)) memo.set(id, /\sbreakNonLatinWord="([^"]*)"/.exec(doc.header.block('paraPr', id) || '')?.[1] ?? null); return memo.get(id); };
  for (const ref of refs || []) {
    let sec, p; try { ({ sec, p } = doc.resolve(ref)); } catch { continue; }
    const tok = sec.tokens[p.openTok];
    if (unitOf(attr(sec.xml, tok, 'paraPrIDRef') ?? '0') !== 'BREAK_WORD') continue;
    if (p.members || !p.lineseg || p.chars.some((c) => c.inline || c.del || c.ins)) continue;
    if (p.anchors.some((a) => !(a.kind === 'ctrl' && a.name === 'hp:ctrl' && (a.inner === 'hp:fieldBegin' || a.inner === 'hp:fieldEnd')))) continue;
    const at = new Map(); let u = 0; let k = 0;   // textpos 단위 → 글자 번호
    const anchors = [...p.anchors].sort((x, y) => x.pos - y.pos || x.start - y.start);
    for (let b = 0; b <= p.chars.length; b++) {
      while (k < anchors.length && anchors[k].pos === b) { u += 8; k++; }
      at.set(u, b);
      if (b < p.chars.length) u += p.chars[b].ch.length;
    }
    const starts = [...sec.xml.slice(p.lineseg.start, p.lineseg.end).matchAll(/<hp:lineseg\b[^>]*?\btextpos="(\d+)"/g)].map((m) => Number(m[1])).slice(1);
    if (!starts.length) { if (p.chars.filter((c) => String(c.ch).trim()).length >= 20) out.oneLine.push(ref); continue; }
    let mid = false; let known = 0;
    for (const s of starts) {
      const b = at.get(s); if (b == null || b <= 0 || b >= p.chars.length) continue;
      known++;
      const prev = p.chars[b - 1].ch; const next = p.chars[b].ch;
      if (/[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(next)) mid = true;
    }
    if (!known) continue;
    if (mid) out.mid++; else out.word.push(ref);
  }
  return out;
}
/** [hwpx-cowork] 2026-12-19 L10 역할별 알림 글 — items = [{ name, word:[주소], example? }] → 한 줄(없으면 null). 고칠 거리가 아니라 사실(판단은 쓰는 AI) */
export function charBreakNote(items) {
  const list = (items || []).map((x) => ({ ...x, word: [...(x.word || []), ...(x.oneLine || [])] })).filter((x) => x.word.length);
  if (!list.length) return null;
  const shown = list.slice(0, 6).map((x) => `「${x.name}」 ${x.word.length}문단(${x.word.slice(0, 3).map((r) => `${x.example ? `예시 ${x.example} ` : ''}${r}`).join('·')}${x.word.length > 3 ? ' …' : ''})`).join(' · ');
  return `줄 나눔이 글자 단위(문단 모양의 한글 줄 나눔 '글자')인데 예시에서는 낱말 가운데 줄 나눔이 드러나지 않는 역할(저장 줄이 어절에서만 끊기거나 한 줄): ${shown}${list.length > 6 ? ` 외 ${list.length - 6}역할` : ''} — 한/글은 저장 줄을 받아 예시는 어절 단위로 보이고, 이 역할로 새로 쓴 글은 낱말 가운데에서도 줄이 나뉜다. 넣은 뒤 줄 모양은 read(view='preview') 로 본다`;
}
/**
 * [hwpx-cowork] 2026-12-19 L10 두 글자 모양이 장평·자간(과 강조 — 굵게·색 등, sameShapeValues 와 같은 강조 목록)만 다른가. 글꼴은 번호가 아니라 언어별 이름으로 견준다
 * (sameShapeValues 의 namedFontRef 와 같은 셈). 조이기 범위(TIGHTEN_LIMITS)를 보지 않는다 — 범위 안이면 sameShapeValues 가 이미 참이다
 */
function widthOnlyApart(doc, a, b, faceOfLang) {
  if (a == null || b == null) return false;
  const xa = doc.header.block('charPr', a); const xb = doc.header.block('charPr', b);
  if (!xa || !xb) return false;
  const norm = (x) => x.replace(/^(<hh:charPr\b[^>]*?)\sid="[^"]*"/, '$1')
    .replace(/\s(?:textColor|shadeColor|borderFillIDRef)="[^"]*"/g, '')
    .replace(/<hh:(?:italic|bold|underline|strikeout|outline|shadow|emboss|engrave|ratio|spacing)\b[^>]*\/>/g, '')
    .replace(/<hh:fontRef\b[^>]*\/>/, (tag) => tag.replace(/\b(hangul|latin|hanja|japanese|other|symbol|user)="([^"]*)"/g, (m, lang, id) => `${lang}="@${faceOfLang(lang, id)}"`));
  return norm(xa) === norm(xb);
}
/**
 * roles = [{ name, id }] → { applied(입힌 문단 수), kept: [{ name, refs:[], what:[…] }](다른 꼴이라 문단 모양을 남긴 역할), changed(모양이 바뀐 문단 수),
 *   roleless: [{ style, refs }](역할 스타일이 없는 본문 글 문단 — 예시의 원래 스타일마다. 표 칸·글상자 안 문단은 표·상자째 옮겨지므로 세지 않는다) }
 */
export function applyRoleStyles(doc, roles) {
  const out = { applied: 0, changed: 0, kept: [], roleless: [] };
  const byId = new Map();
  for (const r of roles || []) {
    const st = doc.header.block('style', r.id); if (!st) continue;
    const head = /^<hh:style\b[^>]*>/.exec(st)?.[0] || st;
    const paraPrId = tagAttr(head, 'paraPrIDRef'); const charPrId = tagAttr(head, 'charPrIDRef');
    if (paraPrId == null || charPrId == null) continue;
    byId.set(String(r.id), { name: r.name, paraPrId, charPrId });
  }
  if (!byId.size) return out;
  const fonts = formattingCatalogReadOnly(doc).fonts;
  const faceOf = (fid) => fonts.find((f) => f.lang === 'HANGUL' && String(f.id) === String(fid))?.name ?? String(fid);
  const faceOfLang = (lang, fid) => fonts.find((f) => f.lang === String(lang).toUpperCase() && String(f.id) === String(fid))?.name ?? `#${fid}`;
  const pLook = new Map(); const cLook = new Map();
  const pl = (id) => { if (!pLook.has(id)) pLook.set(id, paraLook(doc, id)); return pLook.get(id); };
  const cl = (id) => { if (!cLook.has(id)) cLook.set(id, charLook(doc, id, faceOf)); return cLook.get(id); };
  const keep = new Map(); const items = []; const memo = new Map(); const loose = new Map();
  let styleName = null;
  for (const p of doc.paragraphs({ nested: true })) {
    if (p.hidden) continue;
    let sec, para; try { ({ sec, p: para } = doc.resolve(p.ref)); } catch { continue; }
    const tok = sec.tokens[para.openTok];
    const sid = attr(sec.xml, tok, 'styleIDRef'); const st = sid != null && byId.get(String(sid));
    if (!st) {
      if (!/\/n\d/.test(p.ref) && String(p.text ?? '').trim()) {
        styleName ??= new Map(styleDefinitions(doc).map((x) => [String(x.id), x.name]));
        const name = styleName.get(String(sid ?? '0')) ?? String(sid ?? '0');
        if (!loose.has(name)) loose.set(name, []);
        loose.get(name).push(p.ref);
      }
      continue;
    }
    const curPara = attr(sec.xml, tok, 'paraPrIDRef') ?? '0';
    // 바탕 조각 = 가장 많은 글자 모양. 단 스타일과 같은 꼴 조각이 가장 많은 조각의 절반 이상이면 그 조각(나머지는 문단 일부에 준 모양 — 굵게처럼 남는다):
    // 30쪽 공고문 s0/p78 = 자간 −1 조각 34자 : 스타일 꼴 조각 30자 — 많은 쪽을 바탕으로 잡아 스타일 값으로 펴면 작성자가 일부에 준 자간이 사라져 줄이 늘었다
    const counts = charPrCounts(doc, p.ref);
    let base = counts[0]?.[0] ?? mainCharPr(doc, p.ref);
    const same = counts.find(([k, v]) => v * 2 >= (counts[0]?.[1] ?? 0) && sameShapeValues(doc.header, 'charPr', k, st.charPrId));
    if (same) base = same[0];
    // 꼴 판정(글자 크기·글꼴)은 가장 많은 조각으로 — 짧은 조각만 스타일 꼴이고 긴 글이 다른 크기면 그 문단은 다른 꼴이다(바탕만 스타일 꼴 조각으로 잡으면 알림 없이 넘어갔다)
    const a = pl(curPara); const b = pl(st.paraPrId); const ca = cl(counts[0]?.[0] ?? base); const cb = cl(st.charPrId);
    const what = [...['align', 'margin', 'heading', 'pageBreak'].filter((k) => a[k] !== b[k]), ...['height', 'face'].filter((k) => ca[k] !== cb[k])];
    if (what.length) {
      if (!keep.has(st.name)) keep.set(st.name, { name: st.name, refs: [], what: new Set() });
      const k = keep.get(st.name); k.refs.push(p.ref); for (const w of what) k.what.add(LOOK_WORDS[w]);
      continue;
    }
    const paraPrId = curPara === st.paraPrId || tightenedOnly(doc.header, 'paraPr', curPara, st.paraPrId) ? curPara : st.paraPrId;
    // 바탕 글자 모양 = 스타일 것 + 그 문단 전체에 준 강조(굵게 등)·조이기(장평·자간 — 서식 점검이 스타일대로로 보는 범위)
    const only = new Set(EMPHASIS_NAMES);
    // 조이기 판정은 강조를 뺀 바탕 값으로(sameShapeValues — 서식 점검과 같은 셈): 굵게 등 강조가 든 문단의 자간 −1 을 스타일 0 으로 펴던 것(30쪽 공고문 s0/p78 — 줄이 늘어 쪽이 밀림)
    // [hwpx-cowork] 2026-12-19 L10 — 장평·자간만 다른 바탕(쪽 맞추기 조이기 범위 밖도)이면 그 문단의 장평·자간을 남긴다(2차 작성 평가 01: 좁은 표 칸 머리 글의 자간 −19% 가
    // 범위(−10%) 밖이라 스타일 값 0 으로 펴져 학습한 예시부터 칸이 넘쳤다). 장평·자간은 작성자가 그 자리(칸 폭·줄)에 맞춘 값이다 — 그 밖의 값(글꼴·크기 등)이 다르면 예전 길 그대로
    if (sameShapeValues(doc.header, 'charPr', base, st.charPrId) || widthOnlyApart(doc, base, st.charPrId, faceOfLang)) { only.add('ratio'); only.add('spacing'); }
    const charPrId = charDeltaVariant(doc.header, st.charPrId, st.charPrId, base, memo, only);
    items.push({ ref: p.ref, paraPrId, charPrId, base });
  }
  out.applied = items.length;
  if (items.length) out.changed = applyShapesKeepEmphasis(doc, items);
  out.kept = [...keep.values()].map((k) => ({ name: k.name, refs: k.refs, what: [...k.what] }));
  out.roleless = [...loose].map(([style, refs]) => ({ style, refs })).sort((a, b) => b.refs.length - a.refs.length);
  return out;
}

// [hwpx-cowork] 2026-12-14 예시 작성자가 붙여 둔 스타일로 역할 문단을 넓힌다(사용자 지시 — 예시가 스타일을 쓰지 않는 구간은 왜인지 보고 스타일로 바꾼다).
// 국토교통부 공고문 학습(a3): 「1수준 항목」의 표본 s0/p22 는 예시 스타일 '동글 본문'인데 같은 스타일 문단 22개는 자동 글머리(글에 기호가 없다)·문단 모양 번호가 문단마다
// 달라 같은 꼴 묶기(markRoleParagraphs)에 잡히지 않았다. 작성자가 스타일로 묶은 문단이므로 그 스타일의 표본을 가진 역할이 하나뿐이면 그 역할로 적는다.
/** 예시 문단의 스타일 번호(역할 표시 전) — ref → styleIDRef */
export function exampleStyleRefs(doc) {
  const out = new Map();
  for (const p of doc.paragraphs({ nested: true })) {
    if (p.hidden) continue;
    try { const { sec, p: para } = doc.resolve(p.ref); out.set(p.ref, attr(sec.xml, sec.tokens[para.openTok], 'styleIDRef') ?? '0'); } catch { /* 읽지 못한 문단은 건너뛴다 */ }
  }
  return out;
}
/**
 * orig = exampleStyleRefs(표시 전), skip = 역할을 정하지 못한 문단 주소(Set — 같은 꼴 역할의 동점: 그대로 둔다).
 * 넓히는 것: 첫 스타일(번호 0 — 바탕글)이 아닌 예시 스타일 S 의 문단에 적힌 역할 가운데 R 이 다음 역할의 두 배 이상일 때(표본·peers·같은 꼴 묶기로 적힌 수), 아직 역할이 없는 S 의 글 문단(표본과 같은 곳 — 본문/칸·글상자 안) → R.
 * → [{ style(예시 스타일 이름), role, refs }]
 */
export function markByExampleStyle(doc, roles, orig, skip = new Set()) {
  const roleIds = new Set(roles.map((r) => String(r.id)));
  const nestedOf = (ref) => /\/n\d/.test(ref);
  // 예시 스타일 → 그 스타일 문단에 이미 적힌 역할마다 문단 수(표본·peers·같은 꼴 묶기). 한 역할이 다음 역할의 두 배 이상이면 그 역할로 넓힌다 —
  // 이미 적힌 문단(학습한 AI 가 peers 로 다른 역할에 적은 문단 등)은 그대로 둔다(a3: '동글 본문' 문단 15개가 「1수준 항목」, 1개가 peers 로 「항목 참고」)
  const now = exampleStyleRefs(doc); const byId = new Map(roles.map((r) => [String(r.id), r]));
  const tally = new Map();
  for (const [ref, s] of orig) {
    const r = byId.get(now.get(ref));
    if (!r || s == null || s === '0' || roleIds.has(s)) continue;
    if (!tally.has(s)) tally.set(s, new Map());
    tally.get(s).set(r, (tally.get(s).get(r) || 0) + 1);
  }
  const owners = new Map();
  for (const [s, m] of tally) {
    const ranked = [...m].sort((x, y) => y[1] - x[1]);
    if (!ranked[1] || ranked[0][1] >= 2 * ranked[1][1]) owners.set(s, ranked[0][0]);
  }
  const names = new Map(styleDefinitions(doc).map((x) => [String(x.id), x.name]));
  const out = []; const edits = new Map();
  for (const [s, r] of owners) {
    const nested = nestedOf(r.from); const refs = [];
    for (const [ref, sid] of orig) {
      if (sid !== s || ref === r.from || skip.has(ref) || nestedOf(ref) !== nested) continue;
      let sec, para; try { ({ sec, p: para } = doc.resolve(ref)); } catch { continue; }
      const open = sec.xml.slice(para.start, sec.xml.indexOf('>', para.start) + 1);
      if (!/^<hp:p\b/.test(open)) continue;
      if (roleIds.has(now.get(ref))) continue;   // 이미 역할이 있다(같은 꼴 묶기·peers)
      let text = ''; try { text = doc.text(ref, 'final'); } catch { text = ''; }
      if (!text.trim()) continue;   // 빈 줄은 빈 줄 역할·간격 관찰이 맡는다
      const next = /\sstyleIDRef="[^"]*"/.test(open) ? open.replace(/(\sstyleIDRef=")[^"]*(")/, `$1${r.id}$2`) : open.replace(/^<hp:p\b/, `<hp:p styleIDRef="${r.id}"`);
      if (!edits.has(sec)) edits.set(sec, []);
      edits.get(sec).push({ start: para.start, end: para.start + open.length, text: next });
      refs.push(ref);
    }
    if (refs.length) out.push({ style: names.get(s) ?? s, role: r.name, refs });
  }
  for (const [sec, list] of edits) {
    let xml = sec.xml;
    for (const e of list.sort((a, b) => b.start - a.start)) xml = xml.slice(0, e.start) + e.text + xml.slice(e.end);
    sec.load(xml);
  }
  return out;
}
