// [hwpx-cowork] 2026-12-21 Q2 4-B Word(DOCX) 기관 서식 평가 — 사용자 결정 4-B('Word 서식 평가를 작게').
// HWPX 엔진 평가(server/agency-eval.js — 예시 답변을 되살려 예시와 영역마다 견줌)와 같은 뜻을 Word skill 묶음에:
//   문서 틀(docx/manifest.json frame — 없으면 어림, read(view='frame') 와 같은 docxFrame)의 예시 답변
//   [applyTemplate, 영역마다 insert_document(fill = 예시 글 그대로)] 을 빈 Word 문서(문서함 [새 문서]의 빈 DOCX 와 같은 생성기)에
//   실제 반영 길(integrations/genoffice/office-store.mjs OfficeStore._applyDocxOps — withDryCopy)로 되살리고,
//   되살린 문서의 블록을 예시 블록과 영역마다 견준다 — 갈래 text(글) · style(스타일·블록 종류) · table(표 행·열·칸 글) · section(구역 설정·쪽/구역 나눔).
// 평가는 판단 자료다 — 저장·완료를 막거나 미루지 않는다(12-14). 서버·네트워크·실제 AI 를 부르지 않는다(임시 폴더의 OfficeStore — GenOffice 도 띄우지 않는다).
// 결과 꼴 = HWPX EvalResult(server/agency-eval.js) 와 같은 맨 위 열쇠 + format:'docx' (웹 agency-eval.js·서비스 compactResult 가 그대로 읽는다).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import { fileURLToPath } from 'node:url';
import { readDocxSkill } from './docx-skill-format.js';
import { agencySkillOn, setAgencySkill } from './agency-flag.js';
import { removeTree } from './fs-safe.js';
import { docxExampleBlocks, docxFrame, domBlocks, ensureTrailingParagraph, openDocx } from '../integrations/genoffice/docx-agency.mjs';
import { domOf, kids, kid, wa, W_NS } from '../integrations/genoffice/docx-package.mjs';   // [hwpx-cowork] 2026-12-21 E2 병합 칸·직접 서식·그림 읽기
import { OfficeStore } from '../integrations/genoffice/office-store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DOCX_EVAL_VERSION = 2;   // [hwpx-cowork] 2026-12-21 E2 2 = 병합 칸(table)·직접 서식(shape)·그림(object) 갈래를 더함
/** Word 평가의 차이 갈래(웹 agency-eval-model.js KIND_LABEL · 서비스 EVAL_KINDS 와 같은 이름) */
// [hwpx-cowork] 2026-12-21 E2 shape(문단·글자 직접 서식 — HWPX shape 갈래) · object(그림·도형·차트 — HWPX object 갈래)를 더함(서비스 EVAL_KINDS·웹 KIND_LABEL 에 이미 있는 이름)
export const DOCX_EVAL_KINDS = Object.freeze(['text', 'style', 'shape', 'table', 'object', 'section']);
const DIFF_MAX = 30;            // 영역 하나·종류 하나에 싣는 차이 수(넘으면 truncated)
const LCS_CELLS = 20_000_000;   // 블록 맞춤 DP 칸 수 상한(넘으면 앞뒤 같은 부분 + 차례대로)
const SKILL_AID = 'a1';
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const clip = (s, n = 40) => { const t = Array.from(String(s ?? '').replace(/\s+/g, ' ').trim()); return t.length > n ? `${t.slice(0, n - 1).join('')}…` : t.join(''); };
const visible = (s) => clip(String(s ?? '').replace(/ /g, '␣').replace(/\t/g, '⇥').replace(/\n/g, '⏎'), 40);
const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * 빈 Word 문서 — 문서함 [새 문서](server/office.js OFFICE_BLANK.docx)와 같은 생성기·같은 인자(바꾸면 함께).
 * server/office.js 를 들이면 서비스 전체가 따라와 평가 작업자가 무거워져 생성기만 부른다
 */
async function blankDocx(root) {
  const bundle = path.join(root, 'integrations', 'genoffice', 'electron-host', 'dist', 'blank.cjs');
  if (!fs.existsSync(bundle)) throw Object.assign(new Error(`빈 Word 문서 생성기가 없습니다(${path.relative(root, bundle)})`), { code: 'NO_BLANK' });
  const mod = createRequire(import.meta.url)(bundle);
  return Buffer.from(await mod.buildBlankDocx({ eastAsiaFont: 'Malgun Gothic', lang: 'en-US', paperSize: 'A4', wordDefaults: true }));
}

/** GenOffice 를 띄우지 않는 자리 — 예시 답변(applyTemplate·insert_document)은 서버 op 라 GenOffice 를 부르지 않는다. info 만 답한다 */
const NO_GENOFFICE = {
  async call(tool) {
    if (tool === 'info') return { status: 'ok', summary: 'Word 문서(평가용)' };
    throw Object.assign(new Error(`평가 되살리기는 GenOffice 도구(${tool})를 부르지 않는다`), { code: 'NO_GENOFFICE' });
  },
  async close() {},
};

/** 예시 답변 ops — read(view='frame') 의 answer 와 같은 꼴(server/office-mcp.js docxFrameView) + 첨부(그 skill 묶음) */
export function docxAnswerOps(frame, aid = SKILL_AID) {
  return [{ op: 'applyTemplate', attachment: aid }, ...frame.regions.flatMap((r) => r.ops.map((o) => ({ ...o, attachment: aid })))];
}

/**
 * 묶음을 빈 Word 문서에 되살린다 → { rebuilt(바이트), frame, ex(예시 블록 보기), replay{calls,applied,failed,ms} }
 * 한 번에 반영이 거절되면 op 를 하나씩 더해 보며 거절된 op 만 빼고 되살린다(HWPX 되살리기처럼 거절은 기록하고 나머지는 잰다)
 */
export async function replayDocxSkill(bytes, { root = path.resolve(here, '..'), deadline = Infinity } = {}) {
  const t0 = Date.now();
  const bundle = await readDocxSkill(bytes);
  const example = await bundle.example(1);
  const ex = await docxExampleBlocks(example);
  const frame = docxFrame(ex, bundle.manifest.frame?.regions || null);
  const ops = docxAnswerOps(frame);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-docxeval-'));
  const was = agencySkillOn();
  setAgencySkill(true);   // 이 길은 기관 서식 op 다(평가 작업자는 서버 설정을 읽지 않는 따로 된 프로세스) — 끝나면 되돌린다
  const store = new OfficeStore({ dir: tmp, mcp: NO_GENOFFICE });
  try {
    const meta = await store.create({ name: '서식 평가.docx', bytes: await blankDocx(root), by: '서식 평가' });
    const attDir = path.join(tmp, meta.id, 'attachments');
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, `${SKILL_AID}.skill`), bytes);
    await store.update(meta.id, (m) => { m.attachments = [{ aid: SKILL_AID, name: '서식.skill', file: `${SKILL_AID}.skill`, size: bytes.length, by: '서식 평가' }]; return null; });
    const apply = (list) => store.withDryCopy(meta.id, list, ({ bytes: out }) => out);
    const calls = ops.map((o, i) => `ops[${i}] ${o.op}${o.from ? ` ${o.from}${o.to && o.to !== o.from ? '~' + o.to : ''}` : ''}`);
    const failed = []; let ok = ops; let rebuilt;
    try { rebuilt = await apply(ops); }
    catch (first) {
      ok = [];
      for (const [i, op] of ops.entries()) {
        if (Date.now() > deadline) throw Object.assign(new Error('평가 시간이 넘었습니다(하나씩 되살리는 중)'), { code: 'TIMEOUT' });
        try { await apply([...ok, op]); ok.push(op); } catch (e) { failed.push({ call: calls[i], error: clip(e?.message || e, 300), code: e?.code || null }); }
      }
      if (!failed.length) failed.push({ call: 'ops', error: clip(first?.message || first, 300), code: first?.code || null });
      rebuilt = ok.length ? await apply(ok) : await store.withDoc(meta.id, (_m, io) => fs.promises.readFile(io.work));   // 모두 거절되면 빈 문서 그대로 견준다
    }
    return { rebuilt, frame, ex, example, sha: bundle.sha, replay: { calls, applied: ok.length, failed, ms: Date.now() - t0 } };
  } finally {
    setAgencySkill(was);
    await store.close().catch(() => {});
    try { removeTree(tmp); } catch { /* 남은 임시 폴더는 서비스가 작업 폴더째 지운다 */ }
  }
}

// ───────── 병합 칸·직접 서식·그림 읽기 ([hwpx-cowork] 2026-12-21 E2 — 블록 보기(docxExampleBlocks)에 없는 것. 같은 블록 번호(b<n>)로 맞춘다) ─────────
const PPR_SKIP = new Set(['pStyle', 'numPr', 'sectPr', 'rPr', 'pPrChange', 'suppressLineNumbers', 'rsid']);
const RPR_KEEP = { b: '굵게', bCs: null, i: '기울임', iCs: null, u: '밑줄', strike: '취소선', dstrike: '이중 취소선', color: '색', sz: '크기', szCs: null, rFonts: '글꼴', highlight: '형광펜', shd: '음영', vertAlign: '첨자', caps: '대문자', smallCaps: '작은 대문자', spacing: '자간', w: '장평', kern: null, lang: null, noProof: null };   // rStyle(글자 스타일)은 style 갈래 — 들이며 id 가 바뀔 수 있어 열쇠에 넣지 않는다
const PPR_WORD = { jc: '정렬', ind: '들여쓰기', spacing: '간격', keepNext: '다음 문단과 함께', keepLines: '줄 나눔 막기', widowControl: '외톨이 줄', shd: '음영', pBdr: '테두리', tabs: '탭', contextualSpacing: '같은 스타일 간격 없음', outlineLvl: '개요 수준' };
const onOff = (el) => { const v = wa(el, 'val'); return !(v === '0' || v === 'false' || v === 'off' || v === 'none'); };
const attrsOf = (el) => Array.from(el?.attributes || []).filter((a) => !/^rsid/.test(a.localName) && a.prefix !== 'xmlns' && a.name !== 'xmlns').map((a) => `${a.localName}=${a.value}`).sort().join(',');
/** 글자 직접 서식 한 run → 견줄 열쇠 · 사람이 읽는 글 */
function runLook(r) {
  const pr = kid(r, 'rPr'); const keys = []; const words = [];
  for (const c of kids(pr)) {
    if (!Object.hasOwn(RPR_KEEP, c.localName)) continue;
    keys.push(`${c.localName}(${attrsOf(c)})`);
    const w = RPR_KEEP[c.localName]; if (!w) continue;
    if (['b', 'i', 'strike', 'dstrike', 'caps', 'smallCaps'].includes(c.localName)) { if (onOff(c)) words.push(w); else words.push(`${w} 끔`); }
    else if (c.localName === 'u') words.push(wa(c, 'val') === 'none' ? '밑줄 끔' : w);
    else if (c.localName === 'sz') words.push(`${w} ${Number(wa(c, 'val')) / 2}pt`);
    else if (c.localName === 'rFonts') words.push(`${w} ${wa(c, 'eastAsia') || wa(c, 'ascii') || wa(c, 'hAnsi') || '(테마)'}`);
    else words.push(`${w} ${wa(c, 'val') || wa(c, 'fill') || ''}`.trim());
  }
  return { key: keys.sort().join(' '), words: words.join('·') };
}
/** 문단 노드 → { para(직접 문단 서식 열쇠·글), runs([{key, words, text}] — 같은 열쇠가 이어지면 합침) } */
function paraLook(p) {
  const pr = kid(p, 'pPr'); const pk = []; const pw = [];
  for (const c of kids(pr)) { if (PPR_SKIP.has(c.localName)) continue; const sub = kids(c).map((x) => `${x.localName}(${attrsOf(x)})`).sort().join(''); pk.push(`${c.localName}(${attrsOf(c)})${sub}`); if (PPR_WORD[c.localName]) pw.push(`${PPR_WORD[c.localName]}${c.localName === 'jc' ? ' ' + wa(c, 'val') : ''}`); }
  const runs = [];
  const walk = (n) => { for (const c of kids(n)) {
    if (c.namespaceURI !== W_NS) continue;
    if (c.localName === 'r') { const t = kids(c, 't').map((x) => x.textContent).join(''); if (!t) continue; const lk = runLook(c); const last = runs.at(-1); if (last && last.key === lk.key) last.text += t; else runs.push({ ...lk, text: t }); }
    else if (['hyperlink', 'ins', 'smartTag', 'fldSimple', 'sdt', 'sdtContent', 'customXml'].includes(c.localName)) walk(c);
  } };
  walk(p);
  return { para: { key: pk.sort().join(' '), words: pw.join('·') }, runs };
}
/** 표 노드 → 병합 칸 목록('r,c 행×열' — 가로 gridSpan·세로 vMerge) */
function tableMerges(tbl) {
  const rows = kids(tbl, 'tr'); const out = []; const open = new Map();   // 격자 열 → 세로 병합 시작 칸
  rows.forEach((tr, r) => {
    let col = Number(wa(kid(kid(tr, 'trPr'), 'gridBefore'), 'val')) || 0;
    const cells = kids(tr).flatMap((c) => (c.localName === 'tc' ? [c] : c.localName === 'sdt' ? Array.from(c.getElementsByTagNameNS(W_NS, 'tc')).filter((t) => t.parentNode?.localName !== 'tc') : []));
    const seen = new Set();
    for (const tc of cells) {
      const pr = kid(tc, 'tcPr'); const span = Number(wa(kid(pr, 'gridSpan'), 'val')) || 1; const vm = kid(pr, 'vMerge');
      if (vm && wa(vm, 'val') !== 'restart') { const m = open.get(col); if (m) m.rows++; }
      else { const m = { r, c: col, rows: 1, cols: span }; out.push(m); if (vm) open.set(col, m); else open.delete(col); }
      seen.add(col); col += span;
    }
    for (const k of [...open.keys()]) if (!seen.has(k)) open.delete(k);
  });
  return out.filter((m) => m.rows > 1 || m.cols > 1).map((m) => `${m.r},${m.c} ${m.rows}×${m.cols}`);
}
const EMU_CM = 360000;
/** 블록 안 그림·도형·차트 → [{kind, place, cx, cy}] (글자처럼 = inline · 떠 있음 = anchor) */
function blockObjects(node) {
  const out = [];
  for (const d of Array.from(node.getElementsByTagNameNS(W_NS, 'drawing'))) {
    const holder = kids(d).find((x) => x.localName === 'inline' || x.localName === 'anchor');
    if (!holder) continue;
    const ext = kids(holder).find((x) => x.localName === 'extent');
    const uri = Array.from(holder.getElementsByTagNameNS('*', 'graphicData'))[0]?.getAttribute('uri') || '';
    const kind = /picture/.test(uri) ? '그림' : /chart/.test(uri) ? '차트' : /wordprocessingShape/.test(uri) ? '도형' : /wordprocessingGroup/.test(uri) ? '묶음' : /diagram/.test(uri) ? 'SmartArt' : '개체';
    out.push({ kind, place: holder.localName === 'inline' ? '글자처럼' : '떠 있음', cx: Number(ext?.getAttribute('cx')) || 0, cy: Number(ext?.getAttribute('cy')) || 0 });
  }
  for (const v of Array.from(node.getElementsByTagNameNS(W_NS, 'pict'))) if (v.parentNode?.localName !== 'drawing') out.push({ kind: 'VML 개체', place: '-', cx: 0, cy: 0 });
  return out;
}
const objText = (o) => `${o.kind}(${o.place}${o.cx ? ` ${(o.cx / EMU_CM).toFixed(1)}×${(o.cy / EMU_CM).toFixed(1)}cm` : ''})`;
/** 크기는 1% 또는 0.5mm(18000 EMU) 안이면 같다 — 되살리기가 반올림한 값 */
const sameSize = (a, b) => Math.abs(a - b) <= Math.max(18000, Math.abs(a) * 0.01);
/**
 * DOCX 바이트 → Map(b<n> → { kind, para?, runs?, merges?, objects }) — 블록 번호는 docxExampleBlocks 와 같은 규칙(끝 빈 문단 보충 뒤 domBlocks 차례).
 * 예시·되살린 문서 모두 같은 함수로 읽는다(부분 강조는 예시와 되살림이 서로 다를 때만 차이가 된다)
 */
export async function docxEvalDetails(bytes) {
  const pkg = await openDocx(bytes, { label: '평가 DOCX' });
  await ensureTrailingParagraph(pkg);
  const doc = await domOf(pkg, pkg.main);
  const map = new Map();
  domBlocks(doc).forEach(({ node }, i) => {
    const ln = node.localName;
    if (ln === 'sectPr') return;
    const d = { kind: ln, objects: blockObjects(node) };
    if (ln === 'p') Object.assign(d, paraLook(node));
    else if (ln === 'tbl') d.merges = tableMerges(node);
    map.set(`b${i}`, d);
  });
  return map;
}
const runsText = (runs) => runs.filter((r) => r.key).map((r) => `${r.words || '서식'} 「${clip(r.text, 12)}」`).join(' ') || '(직접 서식 없음)';

// ───────── 견주기 ─────────
/** 블록 맞춤 열쇠(글 차례) — 표는 칸 글, 그림 문단은 그림 표지 */
const blockKey = (b) => (b.kind === 'table' ? `T|${norm(b.text)}` : b.kind === 'picture' ? 'P|' : `|${norm(b.text)}`);

/** 예시 블록 A ↔ 되살린 블록 B 의 맞춤(LCS — 같은 열쇠끼리) → a2b(Int32Array, -1 = 맞는 것 없음) */
export function alignBlocks(A, B) {
  const a2b = new Int32Array(A.length).fill(-1);
  const ka = A.map(blockKey), kb = B.map(blockKey);
  let lo = 0; while (lo < A.length && lo < B.length && ka[lo] === kb[lo]) { a2b[lo] = lo; lo++; }
  let ea = A.length, eb = B.length; while (ea > lo && eb > lo && ka[ea - 1] === kb[eb - 1]) { ea--; eb--; a2b[ea] = eb; }
  const n = ea - lo, m = eb - lo;
  if (!n || !m) return a2b;
  if (n * m > LCS_CELLS) { for (let i = 0, j = 0; i < n && j < m; i++) { const k = kb.indexOf(ka[lo + i], lo + j); if (k >= 0 && k < eb) { a2b[lo + i] = k; j = k - lo + 1; } } return a2b; }
  const W = m + 1; const L = new Int32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * W + j] = ka[lo + i] === kb[lo + j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (ka[lo + i] === kb[lo + j]) { a2b[lo + i] = lo + j; i++; j++; } else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) i++; else j++;
  }
  return a2b;
}

const KIND_KO = { heading: '제목', list: '목록', paragraph: '문단', empty: '빈 문단', picture: '그림 문단', table: '표', toc: '차례', control: '내용 컨트롤', other: '블록' };
const kindText = (b) => `${KIND_KO[b.kind] || b.kind}${b.kind === 'heading' && b.level ? ` ${b.level}` : ''}`;
const cellMap = (b) => new Map((b.fill || []).filter((f) => f.row != null).map((f) => [`${f.row},${f.col}`, f.with]));

/** 구역 설정 칸(exampleSections 꼴) → 견줄 값 · 사람이 읽는 글 */
const SECTION_KEYS = [
  ['paper', '용지', (s) => s.page ?? null],
  ['header', '머리말', (s) => s.header ?? null],
  ['footer', '꼬리말', (s) => s.footer ?? null],
  ['first_page', '첫 쪽 머리말·꼬리말', (s) => (s.first_page ? `머리말 「${clip(s.first_page.header, 30)}」 · 꼬리말 「${clip(s.first_page.footer, 30)}」` : null)],
  ['even_pages', '짝수 쪽 머리말·꼬리말', (s) => (s.even_pages ? `머리말 「${clip(s.even_pages.header, 30)}」 · 꼬리말 「${clip(s.even_pages.footer, 30)}」` : null)],
  ['start_num', '쪽 번호 시작', (s) => (s.page_number_start != null ? String(s.page_number_start) : null)],
  ['number_format', '쪽 번호 꼴', (s) => s.page_number_format ?? null],
  ['section_start', '구역 시작', (s) => s.section_start ?? null],
];
const INHERIT = /^\(앞 구역 것\) /;
const sectionView = (s) => Object.fromEntries(SECTION_KEYS.map(([k, , f]) => [k, s ? f(s) : null]));

/** 예시 블록 보기·되살린 블록 보기·문서 틀 → EvalResult 의 summary·regions·document·notes */
export function compareDocxBlocks(ex, rb, frame, { diffMax = DIFF_MAX, details = null } = {}) {
  const A = ex.blocks.filter((b) => b.kind !== 'section');
  const B = rb.blocks.filter((b) => b.kind !== 'section');
  const a2b = alignBlocks(A, B);
  const notes = [];
  if (frame?.basis === 'guess') notes.push('이 skill 은 학습 때 영역(frame)을 정하지 않아 서버가 어림한 영역으로 견줬다');
  const idxOfRef = new Map(A.map((b, i) => [b.at, i]));
  const regionsIn = Array.isArray(frame?.regions) && frame.regions.length ? frame.regions : [{ n: 1, name: '문서 전체', from: A[0]?.at, to: A.at(-1)?.at }];
  const spans = regionsIn.map((r) => ({ r, a0: idxOfRef.get(r.from), a1: idxOfRef.get(r.to) }));
  for (const s of spans) if (s.a0 == null || s.a1 == null) notes.push(`영역 ${s.r.n} 「${clip(s.r.name, 20)}」 의 범위 ${s.r.from}~${s.r.to} 가 예시 블록이 아닙니다 — 견주지 않음`);
  const firstB = (a0, a1) => { for (let i = a0; i <= a1; i++) if (a2b[i] >= 0) return a2b[i]; return -1; };
  const bStarts = spans.map((s) => (s.a0 == null ? -1 : firstB(s.a0, s.a1)));
  const bSpan = (k) => {
    if (bStarts[k] < 0) return null;
    let end = B.length - 1;
    for (let q = k + 1; q < spans.length; q++) if (bStarts[q] >= 0) { end = bStarts[q] - 1; break; }
    return [k === 0 ? 0 : bStarts[k], end];
  };
  // 블록 차례 → 그 블록이 든 구역(exampleSections 의 from~to 는 블록 번호)
  const sectionOf = (view, list) => { const at = new Map(list.map((b, i) => [b.at, i])); return (i) => (view.sections || []).find((x) => at.get(x.from) <= i && i <= at.get(x.to)) || null; };
  const exSec = sectionOf(ex, A), rbSec = sectionOf(rb, B);

  const regions = [];
  const items = Object.fromEntries(DOCX_EVAL_KINDS.map((k) => [k, { same: 0, diff: 0 }]));
  const diffCounts = Object.fromEntries(DOCX_EVAL_KINDS.map((k) => [k, 0]));
  const majorCounts = Object.fromEntries(DOCX_EVAL_KINDS.map((k) => [k, 0]));
  let regionsMajorSame = 0;
  for (const [k, s] of spans.entries()) {
    const head = { n: s.r.n ?? k + 1, name: s.r.name ?? '', from: s.r.from, to: s.r.to };
    if (s.a0 == null || s.a1 == null) { regions.push({ ...head, verdict: 'skipped', page_parts: null, diffs: [] }); continue; }
    const span = bSpan(k);
    const diffs = []; const counts = Object.fromEntries(DOCX_EVAL_KINDS.map((x) => [x, 0])); const majors = { ...counts };
    const add = (kind, where, exv, rbv, note = '', minor = false, lab = null) => {
      counts[kind]++; if (!minor) majors[kind]++;
      if (diffs.filter((d) => d.kind === kind).length >= diffMax) return;
      const d = { kind, where, example: clip(exv, 40), rebuilt: clip(rbv, 40), ...(note ? { note } : {}), ...(minor ? { minor: true } : {}) };
      if (lab) { const le = clip(lab.example, 80), lr = clip(lab.rebuilt, 80); if (le && le !== d.example) d.example_label = le; if (lr && lr !== d.rebuilt) d.rebuilt_label = lr; }
      diffs.push(d);
    };
    const pair = (x, y) => {
      const where = { example: x.at, rebuilt: y.at };
      if ((x.kind === 'table') !== (y.kind === 'table')) { add('table', where, kindText(x), kindText(y), x.kind === 'table' ? '예시의 표가 재현에서 표가 아니다' : '재현에 예시에 없는 표'); return; }
      if (x.kind === 'table') {
        if (x.rows !== y.rows || x.cols !== y.cols) add('table', where, `${x.rows}×${x.cols}`, `${y.rows}×${y.cols}`, '표 행×열');
        const cx = cellMap(x), cy = cellMap(y);
        for (const key of [...new Set([...cx.keys(), ...cy.keys()])].sort()) {
          const a = cx.get(key) ?? '', b = cy.get(key) ?? '';
          if (a !== b) add('table', { ...where, cell: key }, visible(a) || '(빈 칸)', visible(b) || '(빈 칸)', `칸 (${key}) 글`, norm(a) === norm(b));
        }
      } else if (x.text !== y.text) add('text', where, visible(x.text) || '(빈 문단)', visible(y.text) || '(빈 문단)', '', norm(x.text) === norm(y.text));
      if (x.style !== y.style) add('style', where, x.style || '(기본)', y.style || '(기본)', x.kind === 'table' ? '표 스타일' : '문단 스타일', !norm(x.text) && !norm(y.text) && x.kind !== 'table');
      else if (x.kind !== y.kind || (x.level || null) !== (y.level || null)) add('style', where, kindText(x), kindText(y), '블록 종류(제목 수준·번호 목록)');
      // [hwpx-cowork] 2026-12-21 E2 병합 칸·직접 서식·그림(details 가 있을 때만 — 예시·되살림 모두 docxEvalDetails)
      const dx = details?.ex?.get(x.at), dy = details?.rb?.get(y.at);
      if (dx && dy) {
        if (x.kind === 'table' && y.kind === 'table') {
          const mx = (dx.merges || []).join(' · '), my = (dy.merges || []).join(' · ');
          if (mx !== my) add('table', where, mx || '(병합 없음)', my || '(병합 없음)', '칸 병합(r,c 행×열)');
        }
        if (dx.para && dy.para && dx.para.key !== dy.para.key) add('shape', where, dx.para.words || dx.para.key || '(직접 문단 서식 없음)', dy.para.words || dy.para.key || '(직접 문단 서식 없음)', '문단 직접 서식(스타일 밖)');
        if (dx.runs && dy.runs) {
          // 글이 같으면 글자 직접 서식이 든 자리까지, 글이 다르면(글 갈래에 이미 셈) 쓰인 직접 서식의 모음만 견준다
          const sameText = norm(x.text) === norm(y.text);
          const seq = (rs) => (sameText ? rs.map((r) => `${r.key}|${r.text}`) : [...new Set(rs.map((r) => r.key))].sort()).join('¶');
          if (seq(dx.runs) !== seq(dy.runs)) add('shape', where, runsText(dx.runs), runsText(dy.runs), sameText ? '글자 직접 서식(굵게·기울임·밑줄·색·크기·글꼴 …)' : '글자 직접 서식의 종류', false, { example: runsText(dx.runs), rebuilt: runsText(dy.runs) });
        }
        const ox = dx.objects || [], oy = dy.objects || [];
        if (ox.length !== oy.length) add('object', where, ox.map(objText).join(' · ') || '없음', oy.map(objText).join(' · ') || '없음', '그림·도형 수');
        else ox.forEach((o, k) => {
          const q = oy[k];
          if (o.kind !== q.kind || o.place !== q.place) add('object', { ...where, object: k }, objText(o), objText(q), '그림·도형 종류·놓임');
          else if (!sameSize(o.cx, q.cx) || !sameSize(o.cy, q.cy)) add('object', { ...where, object: k }, objText(o), objText(q), '그림·도형 크기');
        });
      }
      if (!!x.page_break !== !!y.page_break) add('section', where, x.page_break ? '쪽 나눔' : '없음', y.page_break ? '쪽 나눔' : '없음', '쪽 나눔');
      if (!!x.section_break !== !!y.section_break) add('section', where, x.section_break ? '구역 나눔' : '없음', y.section_break ? '구역 나눔' : '없음', '구역 나눔');
    };
    const only = (x, side) => {
      const where = side === 'example' ? { example: x.at, rebuilt: null } : { example: null, rebuilt: x.at };
      const t = x.kind === 'table' ? `표 ${x.rows}×${x.cols}` : visible(x.text) || `(${kindText(x)})`;
      add(x.kind === 'table' ? 'table' : x.kind === 'picture' ? 'object' : 'text', where, side === 'example' ? t : '없음', side === 'example' ? '없음' : t, side === 'example' ? '예시에만 있는 블록' : '재현에만 있는 블록', side === 'example' ? false : !norm(x.text) && x.kind === 'empty');
    };
    if (!span) only({ ...A[s.a0], text: `${s.a1 - s.a0 + 1}블록` }, 'example');
    else {
      let i = s.a0, j = span[0];
      const gap = (ia, ja) => {
        const ea = []; for (; i < ia; i++) ea.push(A[i]);
        const eb = []; for (; j < ja; j++) eb.push(B[j]);
        const n = Math.min(ea.length, eb.length);
        for (let q = 0; q < n; q++) pair(ea[q], eb[q]);
        for (const x of ea.slice(n)) only(x, 'example');
        for (const y of eb.slice(n)) only(y, 'rebuilt');
      };
      for (let ia = s.a0; ia <= s.a1; ia++) {
        const jb = a2b[ia];
        if (jb < 0 || jb < j || jb > span[1]) continue;
        gap(ia, jb); pair(A[ia], B[jb]); i = ia + 1; j = jb + 1;
      }
      gap(s.a1 + 1, span[1] + 1);
    }
    // 영역 시작의 구역 설정(그 영역 첫 블록이 든 구역)
    const se = exSec(s.a0), sr = span ? rbSec(span[0]) : null;
    const ve = sectionView(se), vr = sectionView(sr);
    let same = true; const le = {}, lr = {};
    for (const [key, label] of SECTION_KEYS) {
      const a = ve[key], b = vr[key];
      if ((a ?? null) === (b ?? null)) continue;
      const minor = a != null && b != null && String(a).replace(INHERIT, '') === String(b).replace(INHERIT, '');
      if (!minor) same = false;
      le[key] = a ?? '없음'; lr[key] = b ?? '없음';
      add('section', { example: s.r.from, rebuilt: span ? B[span[0]]?.at ?? null : null }, `${label} ${a ?? '없음'}`, `${label} ${b ?? '없음'}`, '영역 시작의 구역 설정', minor);
    }
    const total = DOCX_EVAL_KINDS.reduce((n, x) => n + counts[x], 0);
    const majorTotal = DOCX_EVAL_KINDS.reduce((n, x) => n + majors[x], 0);
    for (const x of DOCX_EVAL_KINDS) { items[x][counts[x] ? 'diff' : 'same']++; diffCounts[x] += counts[x]; majorCounts[x] += majors[x]; }
    if (!majorTotal) regionsMajorSame++;
    const trunc = Object.fromEntries(DOCX_EVAL_KINDS.filter((x) => counts[x] > diffMax).map((x) => [x, counts[x] - diffMax]));
    regions.push({ ...head, verdict: total ? 'diff' : 'same', ...(total && !majorTotal ? { minor_only: true } : {}),
      rebuilt_range: span ? { from: B[span[0]]?.at ?? null, to: B[span[1]]?.at ?? null } : null,
      page_parts: { example: ve, rebuilt: vr, same, ...(same ? {} : { example_label: le, rebuilt_label: lr }) },
      counts: Object.fromEntries(DOCX_EVAL_KINDS.filter((x) => counts[x]).map((x) => [x, counts[x]])),
      ...(Object.keys(trunc).length ? { truncated: trunc } : {}),
      diffs });
  }
  // 문서 전체: 구역 수·끝 구역 용지·여백
  const secDiff = [];
  const ns = (ex.sections || []).length, nr = (rb.sections || []).length;
  if (ns !== nr) secDiff.push(`구역 수 ${ns}→${nr}`);
  const pe = ex.page || {}, pr = rb.page || {};
  for (const k of ['width_mm', 'height_mm', 'orient']) if ((pe[k] ?? null) !== (pr[k] ?? null)) secDiff.push(`끝 구역 ${k} ${pe[k] ?? '-'}→${pr[k] ?? '-'}`);
  for (const k of ['top', 'bottom', 'left', 'right', 'header', 'footer']) if ((pe.margin_mm?.[k] ?? null) !== (pr.margin_mm?.[k] ?? null)) secDiff.push(`끝 구역 여백 ${k} ${pe.margin_mm?.[k] ?? '-'}→${pr.margin_mm?.[k] ?? '-'}mm`);
  if (secDiff.length) notes.push(`문서 전체 구역: ${secDiff.join(' · ')}`);
  const used = new Set(Array.from(a2b).filter((x) => x >= 0));
  const unmatchedA = Array.from(a2b).filter((x) => x < 0).length;
  const regionsSame = regions.filter((r) => r.verdict === 'same').length;
  return {
    regions,
    document: {
      sections: { example: ns, rebuilt: nr, diff: secDiff },
      paragraphs: { example: A.length, rebuilt: B.length, unmatched_example: unmatchedA, unmatched_rebuilt: B.length - used.size },
      blocks: { example: A.length, rebuilt: B.length },
      codes: { example: {}, rebuilt: {}, diff: [], diff_label: [] },
      pages: { example: null, rebuilt: null },
    },
    summary: { regions: regions.length, regions_same: regionsSame, regions_same_but_minor: regionsMajorSame - regionsSame, regions_skipped: regions.filter((r) => r.verdict === 'skipped').length, items, diff_counts: diffCounts, major_counts: majorCounts },
    notes,
  };
}

/**
 * Word skill 묶음(.skill) 하나를 AI 없이 잰다 → EvalResult(format:'docx'). 평가가 실패해도 { engine:{ok:false, error} } 를 낸다(던지지 않는다).
 * opts.keepRebuilt 면 결과에 숨은 칸 $rebuilt(되살린 DOCX 바이트)
 */
export async function evaluateDocxSkillArchive(bytes, { timeoutMs = 10 * 60 * 1000, tree = null, keepRebuilt = false } = {}) {
  const t0 = Date.now();
  const result = {
    version: DOCX_EVAL_VERSION, format: 'docx', fidelity: DOCX_EVAL_VERSION,
    skill: { name: '', sha256: sha256(bytes) },
    engine: { at: new Date(t0).toISOString(), ms: 0, ok: false, error: null },
    summary: null, regions: [], document: null, notes: [],
  };
  let timer;
  try {
    const work = (async () => {
      const got = await replayDocxSkill(bytes, { root: tree || path.resolve(here, '..'), deadline: t0 + timeoutMs });
      const rb = await docxExampleBlocks(got.rebuilt);
      // [hwpx-cowork] 2026-12-21 E2 병합 칸·직접 서식·그림 — 읽지 못하면 그 갈래만 빼고 견준다(평가는 계속)
      let details = null;
      try { details = { ex: await docxEvalDetails(got.example), rb: await docxEvalDetails(got.rebuilt) }; } catch (e) { details = null; got.detailsError = clip(e?.message || e, 200); }
      return { got, cmp: compareDocxBlocks(got.ex, rb, got.frame, { details }) };
    })();
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`평가가 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않았습니다`), { code: 'TIMEOUT' })), timeoutMs); });
    work.catch(() => {});
    const { got, cmp } = await Promise.race([work, timeout]);
    result.skill.name = await skillName(bytes);
    Object.assign(result, { summary: cmp.summary, regions: cmp.regions, document: cmp.document });
    result.notes.push(...cmp.notes);
    if (got.detailsError) result.notes.push(`병합 칸·직접 서식·그림은 읽지 못해 견주지 않았다(${got.detailsError})`);
    if (got.replay.failed.length) result.notes.push(`예시 답변 op ${got.replay.failed.length}개가 거절됐습니다: ${got.replay.failed.slice(0, 3).map((f) => `${f.call} ${String(f.error || '').slice(0, 120)}`).join(' / ')}`);
    result.replay = got.replay;
    if (keepRebuilt) Object.defineProperty(result, '$rebuilt', { value: got.rebuilt, enumerable: false });
    result.engine.ok = true;
  } catch (e) {
    result.engine.error = `${e.code ? `${e.code}: ` : ''}${String(e.message || e).slice(0, 1500)}`;
  } finally {
    clearTimeout(timer);
    result.engine.ms = Date.now() - t0;
  }
  return result;
}

/** 묶음 SKILL.md 앞머리의 name(없으면 빈 글) — server/agency-eval.js skillArchiveParts 와 같은 읽기 */
async function skillName(bytes) {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const md = Object.keys(zip.files).find((n) => /(^|\/)SKILL\.md$/.test(n));
    return md ? clip(/^name:\s*(.+)$/mu.exec(await zip.file(md).async('string'))?.[1] || '', 80) : '';
  } catch { return ''; }
}
