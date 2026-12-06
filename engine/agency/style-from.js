// [hwpx-cowork] 예시 문단의 실제 모양 → 스타일 정의 값(2026-12-03 — 기관 서식 skill 핵심판, artifacts/agency-skill-macro-20261203).
// 원칙: 수치는 AI 가 내지 않는다 — AI 는 '이 역할 = 예시의 이 문단(s0/p3)'만 고르고, 글꼴·크기·장평·자간·줄 간격·들여쓰기·글머리는 서버가 그 문단에서 읽는다.
// 글자 모양은 글자 수가 가장 많은 모양(자간은 그 모양 안의 최빈값 — 줄 맞춤으로 run 마다 손댄 자간을 규칙으로 삼지 않는다).
import { inspectFormatting, defineStyle, formattingCatalogReadOnly } from '../formatting.js';
import { paraMarker } from '../table-edit.js';
import { Section } from '../section.js';
import { attr } from '../xmlscan.js';

// [hwpx-cowork] 2026-12-03(교육부 기본계획 실행 분석 — 사용자 지시 'skill 을 더 정확히'): 역할 하나를 예시 문단 하나로만 배우면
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
  const sample = shape(from);
  return [from, ...paras.filter((p) => p.ref !== from && !p.hidden && markerKey(p.text) === key && shape(p.ref) === sample).slice(0, PEERS_MAX - 1).map((p) => p.ref)];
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
 * 예시 문단 ref(와 같은 글머리 문단들 — peers) → { format: defineStyle 의 format, text, empty, charPrId, emphasis?, peers, spacingShare }.
 * 바탕 모양 = 글꼴·크기·기울임·밑줄·장평·색이 같은 묶음 가운데 글자 수가 가장 많은 것. 그 안에서 굵은 글자가 15~85% 면 바탕은 보통, emphasis:'bold'(핵심어 굵게).
 * 자간 = 그 묶음 안 다수(60% 이상)일 때만 그 값, 아니면 0(줄 맞춤으로 문단마다 손댄 자간은 규칙이 아니다)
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
  const boldShare = top ? top.bold / top.n : 0;
  // [hwpx-cowork] 2026-12-04 설계의 15~85% 양 끝은 모두 부분 강조에 속한다.
  const baseBold = boldShare > 0.85; const emphasis = !baseBold && boldShare >= 0.15 ? 'bold' : null;
  const baseRuns = top ? top.runs.filter((r) => r.bold === baseBold) : [];
  // [hwpx-cowork] 2026-12-04 자간은 대표 글꼴·크기 묶음 전체의 글자 수로 판정한다. 강조 조각도 분모에 든다.
  const sp = new Map(); for (const r of top?.runs || []) sp.set(r.spacing, (sp.get(r.spacing) || 0) + r.n);
  const spTotal = [...sp.values()].reduce((a, b) => a + b, 0);
  const [spTop, spN] = [...sp].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] || [0, 0];
  const spacingShare = spTotal ? spN / spTotal : 1;
  const spacing = spacingShare >= 0.6 ? Number(spTop) : 0;
  const c = top ? { ...top.char, bold: baseBold } : null;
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
  }
  const p = selected.paragraph;
  const heading = headingOf(doc, selected.paraPrId);
  const format = {
    ...(c ? { char: { font: c.font, sizePt: c.sizePt, bold: !!c.bold, italic: !!c.italic, underline: !!c.underline, ratioPct: c.ratioPct, spacingPct: spacing, color: c.color } } : {}),
    paragraph: { align: p.align, lineSpacing: p.lineSpacing, spaceBeforePt: p.spaceBeforePt || 0, spaceAfterPt: p.spaceAfterPt || 0, indentPt: p.indentPt || 0, leftMarginPt: p.leftMarginPt || 0, rightMarginPt: p.rightMarginPt || 0, ...(heading ? { heading } : {}) },
  };
  // 대표 글자 모양 id(언어별 장평·크기 비율·위치를 옮길 때 — alignLanguageShapes): 바탕 굵기 조각 가운데 자간이 고른 값인 가장 긴 것
  const rep = baseRuns.length ? [...baseRuns].sort((a, b) => (Number(b.spacing === spacing) - Number(a.spacing === spacing)) || b.n - a.n)[0] : null;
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
export function markRoleParagraphs(doc, roles) {
  const want = new Map(); const byRef = new Map();
  for (const r of roles) {
    // [hwpx-cowork] 2026-12-04 여러 역할이 공유하는 모양은 추측하지 않는다. 사람이 가리킨 문단은 그 역할이 우선이다.
    const k = shapeKey(doc, r.from);
    if (k && !r.onlySample) want.set(k, want.has(k) ? null : String(r.id));
    for (const ref of r.peers || []) byRef.set(ref, byRef.has(ref) ? null : String(r.id));
  }
  for (const r of roles) byRef.set(r.from, String(r.id));
  if (!want.size && !byRef.size) return 0;
  const edits = new Map(); let n = 0;
  for (const p of doc.paragraphs({ nested: true })) {
    if (p.hidden) continue;
    let k; try { k = shapeKey(doc, p.ref); } catch { continue; }
    const sid = byRef.has(p.ref) ? byRef.get(p.ref) : k && want.get(k); if (sid == null) continue;
    const { sec, p: para } = doc.resolve(p.ref);
    const open = sec.xml.slice(para.start, sec.xml.indexOf('>', para.start) + 1);
    if (!/^<hp:p\b/.test(open)) continue;
    const next = /\sstyleIDRef="[^"]*"/.test(open) ? open.replace(/(\sstyleIDRef=")[^"]*(")/, `$1${sid}$2`) : open.replace(/^<hp:p\b/, `<hp:p styleIDRef="${sid}"`);
    if (next === open) continue;
    if (!edits.has(sec)) edits.set(sec, []);
    edits.get(sec).push({ start: para.start, end: para.start + open.length, text: next }); n++;
  }
  for (const [sec, list] of edits) {
    let xml = sec.xml;
    for (const e of list.sort((a, b) => b.start - a.start)) xml = xml.slice(0, e.start) + e.text + xml.slice(e.end);
    sec.load(xml);
  }
  return n;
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
    const peers = s.peers === false ? [s.from] : rolePeers(doc, s.from);
    const { format, empty, paraPrId, charPrId, emphasis, boldShare, spacingShare } = paragraphStyleFormat(doc, s.from, { peers });
    if (empty) throw new Error(`스타일 「${s.name}」 의 예시 문단 ${s.from} 에 글자가 없습니다 — 글이 있는 문단을 고르세요`);
    const exists = formattingCatalogReadOnly(doc).styles.some((x) => x.name === s.name);
    const r = defineStyle(doc, { name: s.name, baseStyle, type: 'PARA', format: { char: format.char }, nativeParagraph: paraPrId, update: exists });
    const sample = charPrId != null ? sampleFonts?.get(String(charPrId)) : null;
    const langs = format.char?.font ? languageFontDecision(doc, format.char.font, pairs, sample) : {};
    if (charPrId != null) alignLanguageShapes(doc, r.id, charPrId, format.char?.spacingPct, langs);
    out.push({ name: s.name, from: s.from, id: r.id, values: format, peers, ...(s.peers === false ? { onlySample: true } : {}), ...(emphasis ? { emphasis, boldShare } : {}), spacingShare, ...(Object.keys(langs).length ? { languages: langs } : {}) });
  }
  return out;
}

/**
 * [hwpx-cowork] 2026-12-03 언어별 글꼴·장평·크기 비율·위치(fontRef·ratio·relSz·offset)를 예시 글자 모양 그대로 — 서식 값(format.char.font)은 글꼴 하나라
 * 모든 언어에 한글 글꼴을 넣었다(교육부 보도자료 실행: 예시 한자 글꼴 '바탕' → 결과 '함초롬바탕'). 자간은 최빈값(위)이 예시 글자 모양과 같을 때만 언어별 값째.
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
  if (next === cur) return;
  const nid = h.addItem('charProperties', 'charPr', next);
  h.xml = h.xml.replace(style, () => style.replace(/(\scharPrIDRef=")[^"]*(")/, `$1${nid}$2`));
}
