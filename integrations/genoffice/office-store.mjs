// [hwpx-cowork] DOCX·PPTX·XLSX 문서의 AI 제안과 [반영]·[거절]·[되돌리기]. PDF는 읽기 전용이다.
//
// hwpx-cowork 의 제안 흐름(server/service.js _proposalAction)을 GenOffice 의 편집 방식 그대로 옮긴 것이다.
// AI는 GenOffice 편집 op와 서버가 지원하는 첨부 편집 op를 제안한다.
//  - DOCX = 변경 추적 제안(mode 'tracked'): GenOffice `docs_apply --track --author "<이름> · 제안 #n"` 으로 문서에 Word 변경 추적으로
//    넣는다. 제안마다 작성자 이름이 하나라(정확히 일치 — #1 이 #12 를 잡지 않음, 실측) [반영] = accept_changes{author},
//    [거절] = reject_changes{author}. 문서 안에 제안이 들어가 있으므로 뒤 제안의 문단 번호가 앞 제안 때문에 어긋나지 않고,
//    Word·GenOffice 편집기에서도 그대로 변경 추적으로 보인다. 추적으로 남지 않는 op(그 결과 변경 추적 0건)는 'held' 로 되돌려 붙잡는다.
//  - PPTX = 붙잡은 제안(mode 'held'): PowerPoint 에는 변경 추적이 없다. ops 를 dry-run 으로 검사하고 사본(preview)에 적용해 둔다.
//    기준 판이 같으면 검증된 사본을 반영한다. 다른 판에서는 대상이 그대로인지 검사한 뒤 작업을 재적용한다.
//    같은 요소를 그새 바꿨으면 STALE(우리 제안의 STALE 과 같은 뜻).
//  - XLSX = 붙잡은 제안(mode 'held'): Excel 에도 변경 추적이 없다. GenOffice sheet_apply 의 cells(칸 주소) 또는 ops(통합 문서 DSL)를
//    PPTX 처럼 붙잡는다. 칸 주소만 쓰는 제안은 그 칸이 그새 바뀌었으면 STALE, 범위·행열·서식 같은 다른 op 가 든 제안은
//    문서가 그새 바뀌었으면 STALE(DOCX 위치 기준 op 와 같은 판단 — 칸이 밀렸을 수 있다).
//  - PDF = 읽기만(pdf_read). GenOffice 도 PDF 편집은 앱 안 AI 도구(PDFium)로만 하고, 헤드리스 CLI·MCP 에는 없다.
//  - 되돌리기 = 반영 직전 사본 + 그 뒤 단계(steps)의 ops 다시 적용. GenOffice 에 역연산이 없어서다(그쪽 slides-op-journal.md 도
//    snapshot 되돌리기). 뒤에 파일 통째 저장·다른 되돌리기·(DOCX) 위치 기준 op 가 있으면 STALE — 우리 '적용 뒤 파일 교체' 규칙과 같다.
import { createReadStream, promises as fs, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { readPptxSkill, pptxResource } from '../../server/pptx-skill-format.js';
import { insertPptxMacroMapped, insertPptxRangeMapped, replacePptxText, openPptxDeck, pptxTableRows, savePptxDeck, resolvePptxCharts, enrichPptxRead, CUSTOM_IN_FILL } from './pptx-agency.mjs';
import { agencySkillOn } from '../../server/agency-flag.js';
// [hwpx-cowork 2026-12-18] Word(DOCX) — HWPX 꼴 op(replace·insert·format)와 기관 서식 op(insert_document·applyTemplate·agency_macro)
import { readDocxSkill } from '../../server/docx-skill-format.js';
import { ensureTrailingParagraph, blockCount, DOCX_SERVER_OPS, DocxEditContext, DocxImporter, openDocx, saveDocx, bodyOf, isBlankDocx, insertDocxRange, applyDocxTemplate, docxReplace, docxInsert, docxFormat, docxHeaderText, styleIdOf, blockNo } from './docx-agency.mjs';
const DOCX_AGENCY_OPS = new Set(['insert_document', 'applyTemplate', 'agency_macro']);
// [hwpx-cowork] 2026-12-20 W2 — 서버 길로 못 한 set_header_footer 는 GenOffice 에 그대로 넘긴다. 넘길 사본은 여기 표시해 서버 op 로 다시 잡지 않는다(다시 잡으면 끝없이 돈다)
const DOCX_NATIVE_PASS = new WeakSet();
const docxServerOp = (o) => DOCX_SERVER_OPS.has(o?.op) && !DOCX_NATIVE_PASS.has(o);
/** 문서가 그새 바뀌어도 자리가 어긋나지 않는 DOCX op(끝에 넣기·서식 들이기·글 찾아 바꾸기) — 반영 때 STALE 로 막지 않는다 */
export const docxAnchorless = (o) => o?.op === 'applyTemplate' || (['insert_document', 'agency_macro', 'insert'].includes(o?.op) && (o.after == null || o.after === 'end')) || (o?.op === 'findReplace' && !o.target);
import { GenofficeMcp, GenofficeError } from './runtime.mjs';
import { applyTemplate, TemplateError, pptxSlideCount } from './pptx-template.mjs';
import { pptxVisualFingerprints, replaceOfficePicture, refreshWorkbookCharts, keepPptxCharts, chartNumFmt, chartFontSize, keepPptxTheme, themeColorNotes } from './office-objects.mjs';

/** 우리 op — 첨부 PPTX 의 테마·마스터·레이아웃을 들이기(GenOffice 에 없는 일, 2026-12-02 사용자 지시) */
export const TEMPLATE_OP = 'applyTemplate';
// op 안에서 파일을 받는 칸 이름(GenOffice: PPTX addPicture·replacePicture bytes, setBackground source, DOCX insert_image url·워터마크 image, XLSX add_image path)
const FILE_KEY_RE = /^(?:bytes|source|url|path|image|imagePath|image_path|src|file|out)$/i;
export const isTemplateOp = (o) => o?.op === TEMPLATE_OP;
const summarizeLinks = (slides) => {
  const by = new Map();
  for (const s of slides || []) { if (!by.has(s.layout)) by.set(s.layout, []); by.get(s.layout).push(s.slide); }
  return [...by].map(([l, xs]) => `${l}: ${xs.join(',')}`).join('; ');
};

export const OFFICE_KINDS = {
  docx: { ext: '.docx', read: ['docs_read', 'docs_check', 'info'], apply: 'docs_apply', mode: 'tracked' },
  pptx: { ext: '.pptx', read: ['slides_read', 'slides_audit', 'info'], apply: 'slides_apply', mode: 'held' },
  // PDF: AI 요청은 받지 않는다(2026-12-01 사용자 결정 — PDF·MD·HTML 은 실험 단계라 AI MCP 를 만들지 않는다. 그 전에는 HWPX /mcp 에 섞인 office 도구로 질문만 됐다)
  pdf: { ext: '.pdf', read: ['pdf_read', 'info'], apply: null, mode: null, ai: false },
  // Excel: GenOffice sheet_apply(칸 목록 cells 또는 통합 문서 ops — 둘 다 받는다). 변경 추적이 없어 PPTX 처럼 붙잡는 제안(2026-11-30)
  xlsx: { ext: '.xlsx', read: ['sheet_read', 'sheet_check', 'info'], apply: 'sheet_apply', mode: 'held' },
  // Markdown·HTML(2026-11-30 오후 — 사용자 지시 'Markdown·HTML 앱도 탭으로'): GenOffice MCP 에는 이 둘을 고치는 도구가 없다(info 만).
  // 그래서 편집기 탭에서 사람이 고치고 AI 요청은 받지 않는다(ai:false — 새 op 를 만들지 않는다는 사용자 결정).
  // 편집기가 붙여 넣은 그림은 문서 옆 assets/ 에 둔다(GenOffice asset-lifecycle) — 저장소도 문서 폴더의 assets/ 로 함께 보관한다
  md: { ext: '.md', alt: ['.markdown'], read: ['info'], apply: null, mode: null, ai: false, assets: true },
  html: { ext: '.html', alt: ['.htm'], read: ['info'], apply: null, mode: null, ai: false, assets: true },
};

export function officeKindOf(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return Object.keys(OFFICE_KINDS).find((k) => OFFICE_KINDS[k].ext === ext || (OFFICE_KINDS[k].alt || []).includes(ext)) || null;
}

/** 이 종류에 AI 요청(질문·고치기)을 받는가 — GenOffice 읽기 도구가 있는 종류만 */
export const officeAiOn = (kind) => OFFICE_KINDS[kind]?.ai !== false;

// [hwpx-cowork] 2026-12-05 사용자 지시(Android 앱 — '.py 같은 임의의 확장자도 열 수 있게, md 형식으로 텍스트로 열게'):
// office 종류가 아닌 글 파일(HWPX·HWP 제외)은 Markdown 문서(kind md)로 받되 원래 확장자를 meta.ext 에 남긴다.
// 작업 파일·세션 파일이 원래 확장자(work.py)라 GenOffice Markdown 편집기가 블록 편집기가 아닌 '원문 그대로' 텍스트 모드로 연다
// (GenOffice shared/text-mode.ts — .md·.markdown·.json 이 아니면 plain). 저장·내려받기도 원래 이름 그대로. 켜는 곳은 server/office.js(config.office.textFiles).
export const TEXT_FILE_KIND = 'md';
const TEXT_EXT_RE = /^\.[a-z0-9][a-z0-9_+-]{0,15}$/;
/** 문서의 파일 확장자 — 글 파일 문서는 원래 확장자(meta.ext), 그 밖에는 종류의 확장자 */
export const officeExt = (meta) => (meta?.ext && meta.kind === TEXT_FILE_KIND ? meta.ext : OFFICE_KINDS[meta.kind].ext);
/** 글 파일로 받을 이름인가 — office 종류도 HWPX·HWP 도 아니고 확장자가 단순한 꼴(없으면 .txt 로 받는다) */
export function textFileExt(name) {
  const base = path.basename(String(name || ''));
  if (!base || officeKindOf(base) || /\.(hwpx|hwp)$/i.test(base)) return null;
  const ext = path.extname(base).toLowerCase();
  if (!ext) return '.txt';
  return TEXT_EXT_RE.test(ext) ? ext : null;
}
/** 글 파일인가 — NUL 이 없고 UTF-8 로 풀린다(앞 BOM 허용). 그림·압축 같은 바이너리는 거절 */
export function looksLikeText(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  if (b.includes(0)) return false;
  try { new TextDecoder('utf-8', { fatal: true }).decode(b); return true; } catch { return false; }
}

export class OfficeError extends Error {
  constructor(code, message, status = 400, detail = undefined) {
    super(message); this.name = 'OfficeError'; this.code = code; this.status = status; if (detail !== undefined) this.detail = detail;
  }
}

const nowIso = () => new Date().toISOString();
/** [2026-12-29] Windows 에서 다른 읽기(알림을 받은 탭의 다시 읽기·목록)가 meta.json 을 잡고 있는 순간의 이름 바꾸기는 EPERM 으로 실패한다 → 조금 쉬었다 다시(server/store.js renameRetry 와 같은 뜻) */
async function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { await fs.rename(from, to); return; } catch (e) {
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 10 * (i + 1)));
    }
  }
}
const clone = (v) => JSON.parse(JSON.stringify(v));

/** 메모(댓글) op 만 든 묶음인가 — DOCX add_comment·reply_comment·resolve_comment, PPTX addComment */
const COMMENT_OPS = { docx: new Set(['add_comment', 'reply_comment', 'resolve_comment']), pptx: new Set(['addComment']) };
export function commentOnly(kind, ops) {
  return Array.isArray(ops) && ops.length > 0 && ops.every((o) => COMMENT_OPS[kind]?.has(o?.op));
}

/** PPTX op 의 대상 요소(slide·el) — 같은 요소 겹침 판정용 */
function pptxTargets(ops) {
  const out = [];
  if (!Array.isArray(ops)) return out;
  for (const o of ops) {
    const t = o?.target; if (!t) continue;
    if (t.el != null) out.push({ slide: String(t.slide), el: String(t.el) });
  }
  return out;
}

/** ops 가 비지 않았는가 — op 배열, 또는(sheet_apply) { sheet?, cells?, ops? } 묶음 */
function hasOps(ops) {
  if (Array.isArray(ops)) return ops.length > 0;
  return !!(ops && typeof ops === 'object' && ((Array.isArray(ops.cells) && ops.cells.length) || (Array.isArray(ops.ops) && ops.ops.length)));
}

/** XLSX: 칸 하나만 바꾸는 op — 이것만 든 제안은 칸 값으로 겹침을 판정한다 */
const XLSX_CELL_OPS = new Set(['set_cell', 'set_formula', 'clear_cell']);
/**
 * XLSX 제안의 대상 칸 'sheet!A1'(시트 이름이 없으면 '' = 활성 시트)과, 칸 주소로 판정할 수 없는 op 가 있는지(positional).
 * cells 의 style 은 서식이라 값 비교 대상은 아니지만 칸은 같은 칸이다.
 */
function xlsxTargets(ops) {
  const pack = Array.isArray(ops) ? { ops } : (ops || {});
  const sheetOf = (x) => String(x?.sheet || pack.sheet || '');
  const refs = []; let positional = false;
  for (const c of Array.isArray(pack.cells) ? pack.cells : []) if (c?.cell) refs.push(`${sheetOf(c)}!${String(c.cell).toUpperCase().replace(/\$/g, '')}`);
  for (const o of Array.isArray(pack.ops) ? pack.ops : []) {
    if (XLSX_CELL_OPS.has(o?.op) && o.address) refs.push(`${sheetOf(o)}!${String(o.address).toUpperCase().replace(/\$/g, '')}`);
    else positional = true;
  }
  return { refs: [...new Set(refs)], positional };
}

/** 'B12' → { col: 2, row: 12 } (1부터) */
function a1(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(m[2]) };
}
const colName = (n) => { let s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };

/** 단계의 ops 가 DOCX 위치(문단 번호)에 기대는가 — accept/reject_changes 를 작성자로 고른 것만 위치와 무관하다 */
function docxPositional(step) {
  if (!step.ops?.length) return false;
  return step.ops.some((o) => !((o.op === 'accept_changes' || o.op === 'reject_changes') && o.author && o.ids == null && o.blockIndex == null && o.blockRange == null));
}

// 스냅샷 뒤에 제안과 취소가 모두 있는 경우 복원할 편집만 남긴다.
function stepsAfterApply(meta, at) {
  // 다시 반영하면 해당 되돌리기 직전의 문서 전체로 돌아간다.
  // 그 되돌리기도 기준점 뒤에 있다면 두 단계 사이의 편집까지 원래 상태와 같다.
  const after = [];
  for (let i = meta.steps.length - 1; i > at; i--) {
    const step = meta.steps[i];
    if (step.restoresUndo > meta.steps[at].v) {
      const undoAt = meta.steps.findIndex((s) => s.v === step.restoresUndo && s.kind === 'undo' && s.pid === step.pid);
      if (undoAt > at) { i = undoAt; continue; }
    }
    after.push(step);
  }
  after.reverse();
  const proposed = new Set(after.filter((s) => s.kind === 'propose').map((s) => s.pid));
  const applied = new Map(after.filter((s) => s.kind === 'apply').map((s) => [s.pid, s]));
  const undone = new Set(after.filter((s) => s.kind === 'undo').map((s) => s.pid));
  const proposals = new Map(meta.proposals.map((p) => [p.pid, p]));
  return after.flatMap((s) => {
    const p = proposals.get(s.pid);
    if (p?.status === 'rejected' && proposed.has(s.pid) && ['propose', 'reject'].includes(s.kind)) return [];
    if (!undone.has(s.pid) || !applied.has(s.pid)) return [s];
    if (s.kind === 'apply' || s.kind === 'propose') return [];
    if (s.kind !== 'undo') return [s];
    // 스냅샷에 이미 들어 있던 Word 변경 추적은 해당 작성자의 것만 거절해야 취소 상태가 된다.
    if (p?.mode === 'tracked' && !proposed.has(s.pid) && !applied.get(s.pid).restoresUndo) return [{ ...s, kind: 'reject', ops: [{ op: 'reject_changes', author: p.author }] }];
    return [];
  });
}

export function officeReviewActions(status) {
  if (status === 'pending' || status === 'undone') return ['apply', 'reject'];
  return status === 'applied' ? ['undo'] : [];
}

// 종전 클라이언트의 반영·거절은 대기 중인 제안에만 쓴다. 새 화면은 눌렀을 때의 상태와 결정 기록 길이를 보낸다.
function checkDecision(p, action, expected) {
  const status = expected?.expectedStatus ?? (action === 'undo' ? 'applied' : 'pending');
  if (p.status !== status || !officeReviewActions(status).includes(action) || (expected?.expectedDecision != null && expected.expectedDecision !== (p.log?.length || 0))) {
    throw new OfficeError('STATE', `제안 #${p.pid}의 상태가 바뀌었습니다. 현재 상태를 확인해 주세요.`, 409);
  }
}

async function fileDigest(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// 그림·차트의 파일 관계와 차트 데이터는 Word의 텍스트 변경 추적에 기록되지 않는다.
// 여러 op를 한꺼번에 거절해도 전체가 복원되는 본문 작업만 변경 추적으로 묶는다.
const TRACKED_BODY_OPS = new Set(['findReplace', 'insert_content', 'replace_blocks', 'deleteBlocks', 'setFont', 'setMatchedFont', 'setParagraphFormat', 'setHeadingLevel']);
const FILE_OBJECT_OPS = new Set(['insert_image', 'insert_picture', 'replace_image', 'setImageProperties', 'insert_chart', 'edit_chart', 'set_watermark', 'merge', 'edit_pivot']);
/**
 * 우리 서버가 GenOffice 묶음 사이에 끼워 처리하는 op(2026-12-03 — 사용자 지시 'merge·피벗 고치기를 AI 에'):
 *  - merge {data, strict?} — 모든 종류: 문서 안 {{칸}} 채우기 = GenOffice merge 도구 그대로(헤드리스 MCP 의 apply 묶음에는 없는 도구라 여기서 부른다)
 *  - edit_pivot {pivot, sheet?, …add_pivot 칸} — XLSX: 있는 피벗 고치기·새로 고침(./xlsx-pivot.mjs — GenOffice 헤드리스에 없는 일)
 * 변경 추적으로 남지 않으므로 DOCX 에서도 붙잡아 두었다가 반영 때 적용한다(FILE_OBJECT_OPS)
 */
export const SERVER_OPS = { merge: ['docx', 'pptx', 'xlsx'], edit_pivot: ['xlsx'] };

// [hwpx-cowork 2026-12-04] GenOffice addElement 는 bodyPr.insetsEmu 의 열쇠를 검사하지 않고 Math.round(undefined) = NaN 을
// lIns="NaN" 으로 써서 PowerPoint 가 파일을 열지 못했다(실측 — AI 가 {left,top,right,bottom} 으로 줌). GenOffice op 꼴은 그대로 두고 틀린 꼴만 거절한다.
const INSET_KEYS = ['l', 't', 'r', 'b'];
// [hwpx-cowork 2026-12-30] addElement 의 kind 도 검사하지 않고 prst 로 그대로 써서, 없는 이름('shape')이면 PowerPoint 가 파일을 열지 못했다(실측). 이름 = GenOffice preset-shape-types.ts 의 목록(+ 글상자·선 넣기 이름)
const SHAPE_KINDS = new Set(('textbox line lineArrow lineArrowDouble lineBent lineCurved lineInv triangle rtTriangle rect diamond parallelogram trapezoid nonIsoscelesTrapezoid pentagon hexagon heptagon octagon decagon dodecagon star4 star5 star6 star7 star8 star10 star12 star16 star24 star32 roundRect round1Rect round2SameRect round2DiagRect snipRoundRect snip1Rect snip2SameRect snip2DiagRect plaque ellipse teardrop homePlate chevron pieWedge pie blockArc donut noSmoking rightArrow leftArrow upArrow downArrow stripedRightArrow notchedRightArrow bentUpArrow leftRightArrow upDownArrow leftUpArrow leftRightUpArrow quadArrow leftArrowCallout rightArrowCallout upArrowCallout downArrowCallout leftRightArrowCallout upDownArrowCallout quadArrowCallout bentArrow uturnArrow circularArrow leftCircularArrow leftRightCircularArrow curvedRightArrow curvedLeftArrow curvedUpArrow curvedDownArrow swooshArrow cube can lightningBolt heart sun moon smileyFace irregularSeal1 irregularSeal2 foldedCorner bevel frame halfFrame corner diagStripe chord arc leftBracket rightBracket leftBrace rightBrace bracketPair bracePair straightConnector1 bentConnector2 bentConnector3 bentConnector4 bentConnector5 curvedConnector2 curvedConnector3 curvedConnector4 curvedConnector5 callout1 callout2 callout3 accentCallout1 accentCallout2 accentCallout3 borderCallout1 borderCallout2 borderCallout3 accentBorderCallout1 accentBorderCallout2 accentBorderCallout3 wedgeRectCallout wedgeRoundRectCallout wedgeEllipseCallout cloudCallout cloud ribbon ribbon2 ellipseRibbon ellipseRibbon2 leftRightRibbon verticalScroll horizontalScroll wave doubleWave plus flowChartProcess flowChartDecision flowChartInputOutput flowChartPredefinedProcess flowChartInternalStorage flowChartDocument flowChartMultidocument flowChartTerminator flowChartPreparation flowChartManualInput flowChartManualOperation flowChartConnector flowChartPunchedCard flowChartPunchedTape flowChartSummingJunction flowChartOr flowChartCollate flowChartSort flowChartExtract flowChartMerge flowChartOfflineStorage flowChartOnlineStorage flowChartMagneticTape flowChartMagneticDisk flowChartMagneticDrum flowChartDisplay flowChartDelay flowChartAlternateProcess flowChartOffpageConnector actionButtonBlank actionButtonHome actionButtonHelp actionButtonInformation actionButtonForwardNext actionButtonBackPrevious actionButtonEnd actionButtonBeginning actionButtonReturn actionButtonDocument actionButtonSound actionButtonMovie gear6 gear9 funnel mathPlus mathMinus mathMultiply mathDivide mathEqual mathNotEqual cornerTabs squareTabs plaqueTabs chartX chartStar chartPlus').split(' '));
export function checkPptxOps(ops) {
  for (const [i, o] of (Array.isArray(ops) ? ops : []).entries()) {
    if (o?.op === 'addElement' && o.kind != null && !SHAPE_KINDS.has(o.kind)) {
      const near = [...SHAPE_KINDS].filter((k) => k.toLowerCase().includes(String(o.kind).toLowerCase().slice(0, 4))).slice(0, 6);
      throw new OfficeError('BAD_OPS', `ops[${i}] addElement: kind '${String(o.kind).slice(0, 40)}' 은 PowerPoint 에 없는 도형 이름이다 — ${near.length ? `비슷한 이름: ${near.join(', ')}. ` : ''}자주 쓰는 이름: textbox(글상자), rect, roundRect, ellipse, triangle, chevron, rightArrow, line, lineArrow`);
    }
    const ins = o && typeof o === 'object' ? o.bodyPr?.insetsEmu : undefined;
    if (ins === undefined) continue;
    const keys = ins && typeof ins === 'object' && !Array.isArray(ins) ? Object.keys(ins) : [];
    if (keys.length !== 4 || !INSET_KEYS.every((k) => Number.isFinite(ins[k]) && ins[k] >= 0))
      throw new OfficeError('BAD_OPS', `ops[${i}] ${o.op}: bodyPr.insetsEmu 는 {l, t, r, b} 네 칸(EMU, 0 이상 숫자)이다 — 받은 열쇠: ${keys.join(',') || String(ins)}`);
  }
}
/**
 * agency_macro 의 fill — [{el, text|paragraphs} | {el, cells:[{row, col, text|paragraphs}]}], el = read(view='agency') macro_contents 의 예시 요소 ID.
 * 넣은 뒤 ID(placed.ids)로 바꿔 GenOffice setText·setTableCell 로 만든다(op 꼴은 GenOffice 그대로).
 */
export function macroFillOps(fill, placed, name) {
  if (fill == null) return [];
  if (!Array.isArray(fill)) throw new OfficeError('BAD_OPS', `agency_macro 「${name}」의 fill 은 배열이다`);
  const paras = (x) => Array.isArray(x.paragraphs) ? x.paragraphs : String(x.text ?? '').split('\n').map((line) => ({ runs: [{ text: line }] }));
  const ops = [];
  for (const [i, f] of fill.entries()) {
    const m = f && placed.ids.get(String(f.el || ''));
    if (!m) throw new OfficeError('BAD_OPS', `agency_macro 「${name}」 fill[${i}]: 매크로에 요소 ${String(f?.el || '(없음)').slice(0, 40)} 이 없다 — read(view='agency') 의 macro_contents 에 있는 el 을 준다(있는 el: ${[...placed.ids.keys()].slice(0, 20).join(', ')})`);
    const target = { slide: placed.slide, el: placedRef(placed, m) };
    const grp = placedGroup(placed, m);
    if (f.delete === true) {
      // 쓰지 않을 예시 요소(가린 연락처 ○○○ 등) — 묶음 안 요소는 GenOffice 가 바로 지우지 못하므로 글만 비운다
      ops.push(grp ? { op: 'setText', target, group: grp, paragraphs: [] } : { op: 'deleteElement', target });
    } else if (Array.isArray(f.cells)) {
      for (const c of f.cells) ops.push({ op: 'setTableCell', target, row: c.row, col: c.col, paragraphs: paras(c) });
    } else {
      ops.push({ op: 'setText', target, ...(grp ? { group: grp } : {}), paragraphs: paras(f) });
    }
  }
  return ops;
}
/**
 * [hwpx-cowork 2026-12-15] fill 의 edit op 항목(fillItem kind 'op' — GenOffice slides op, target = 예시 주소) → 넣은 자리로 바꾼 GenOffice op.
 * el 이 있으면 넣은 요소(묶음 안이면 group 도), 없으면 넣은 슬라이드
 */
/** 넣은 요소를 GenOffice op 로 가리킬 id — 저장 뒤 다시 열면 읽는 차례 id(sp_…)가 바뀐다(여러 장을 넣으면 실측), durable id(e_…)가 그 장에서 하나뿐이면 그것 */
function placedRef(placed, m) {
  const same = [...placed.ids.values()].filter((x) => x.el === m.el).length;
  return same === 1 && m.el ? m.el : (m.parseId || m.el);
}
function placedGroup(placed, m) {
  if (!m.group && !m.groupParseId) return null;
  const same = m.group ? [...placed.ids.values()].filter((x) => x.el === m.group).length : 0;
  return same === 1 ? m.group : (m.groupParseId || m.group);
}
export function fillEditOps(items, placed, name) {
  const ops = [];
  for (const it of items || []) {
    const o = { ...it.f }; delete o.at;
    if (CUSTOM_IN_FILL.has(o.op)) throw new OfficeError('BAD_OPS', `「${name}」 fill[${it.i}]: ${o.op} 은 fill 안에서 쓸 수 없다 — 넣은 뒤에 따로 낸다`);
    const base = o.target && typeof o.target === 'object' ? { ...o.target } : {};
    if (it.el) {
      const m = placed.ids.get(it.el);
      if (!m) throw new OfficeError('BAD_OPS', `「${name}」 fill[${it.i}]: 넣은 범위에 요소 ${String(it.el).slice(0, 40)} 이 없다`);
      o.target = { ...base, slide: placed.slide, el: placedRef(placed, m) };
      const grp = placedGroup(placed, m);
      if (grp) o.group = grp;
    } else o.target = { ...base, slide: placed.slide };
    ops.push(o);
  }
  return ops;
}
/** 만든 PPTX 의 슬라이드·레이아웃·마스터 XML 에 숫자 자리의 NaN·Infinity·undefined 가 있으면 그 꼴 하나를 돌려준다 */
export async function pptxBadNumbers(file) {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  for (const name of Object.keys(zip.files).filter((n) => /^ppt\/(slides|slideLayouts|slideMasters)\/[^/]+\.xml$/.test(n))) {
    const m = (await zip.file(name).async('string')).match(/\s[\w:]+="(?:NaN|-?Infinity|undefined)"/);
    if (m) return `${name.split('/').pop()} ${m[0].trim()}`;
  }
  return null;
}
/**
 * [hwpx-cowork 2026-12-15] 발표자 노트 마스터의 테마 나누기 — GenOffice setNotes 가 노트 마스터를 새로 만들 때 슬라이드 마스터의 테마 파트를 함께 가리키게 둔다
 * (pptx-engine notes.ts ensureNotesMaster '여러 파트가 한 테마를 가리켜도 된다'). PowerPoint 는 그 파일을 열지 못한다(E_FAIL — 실제 Codex 평가 12-15, 빈 PPT 에
 * setNotes 하나로도 재현). 마스터(슬라이드·노트·유인물)마다 제 테마를 갖도록, 이미 다른 마스터가 쓰는 테마를 가리키는 노트·유인물 마스터는 그 테마 사본을 새로 만들어 잇는다.
 * 고친 것이 있을 때만 파일을 다시 쓴다. 돌려주는 것 = 고친 마스터 수
 */
// [hwpx-cowork 2026-12-16] 종류(Content Type)가 없는 그림·미디어 파트에 Default 를 더한다 — 빠지면 PowerPoint 가 파일을 열지 못한다(E_FAIL).
// 실측: 원본 [Content_Types].xml 이 <Default ContentType=… Extension="jpg"/> 차례로 적힌 예시의 장을 옮기자 jpg 종류가 빠졌다
// (GenOffice 장 옮기기의 정규식 — 고침은 patches.mjs pptx-transfer-default-ct-order, 이것은 다른 길까지 막는 안전망). 고친 수를 돌려준다
const MEDIA_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', emf: 'image/x-emf', wmf: 'image/x-wmf', svg: 'image/svg+xml', webp: 'image/webp', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', wmv: 'video/x-ms-wmv', avi: 'video/x-msvideo', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', wma: 'audio/x-ms-wma', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bin: 'application/vnd.openxmlformats-officedocument.oleObject', fntdata: 'application/x-fontdata', odttf: 'application/vnd.openxmlformats-officedocument.obfuscatedFont' };
export async function fixPptxMediaTypes(file) {
  const buf = await fs.readFile(file);
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(buf);
  const ids = await fixPptxMasterIds(zip);
  const types = await addMediaTypes(zip);
  if (ids + types) await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return ids + types;
}

// [hwpx-cowork 2026-12-16] 슬라이드 마스터·레이아웃 ID 는 한 공간(2147483648 이상)에서 모두 달라야 한다 — 겹치면 PowerPoint 가 못 연다(E_FAIL).
// 실측(운영 판에도 있던 결함): 새 PPT 에 [테마·마스터 적용] 없이 장 매크로를 넣으면 붙인 장의 마스터가 둘째로 들어오며
// 둘째 마스터 ID·레이아웃 ID 가 첫 마스터의 레이아웃 ID 와 겹쳤다. 겹칠 때만 PowerPoint 가 쓰는 차례(마스터, 그 레이아웃들, 다음 마스터 …)로 다시 매긴다
async function fixPptxMasterIds(zip) {
  const presPath = 'ppt/presentation.xml';
  let pres = await zip.file(presPath)?.async('string');
  if (!pres) return 0;
  const list = /<p:sldMasterIdLst>([\s\S]*?)<\/p:sldMasterIdLst>/.exec(pres)?.[1];
  if (!list) return 0;
  const presRels = (await zip.file('ppt/_rels/presentation.xml.rels')?.async('string')) || '';
  const target = (rels, rid) => new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*>`).exec(rels)?.[0].match(/\bTarget="([^"]+)"/)?.[1];
  const masters = [...list.matchAll(/<p:sldMasterId\b[^>]*>/g)].map((m) => ({ tag: m[0], rid: /r:id="([^"]+)"/.exec(m[0])?.[1] }));
  const seen = new Set(); let dup = false;
  const files = [];
  for (const m of masters) {
    const t = target(presRels, m.rid); if (!t) return 0;
    const path = 'ppt/' + t.replace(/^\/?ppt\//, '').replace(/^\.\//, '');
    const xml = await zip.file(path)?.async('string'); if (xml == null) return 0;
    files.push({ ...m, path, xml });
    for (const v of [/\bid="(\d+)"/.exec(m.tag)?.[1], ...[...xml.matchAll(/<p:sldLayoutId\b[^>]*\bid="(\d+)"/g)].map((x) => x[1])]) {
      if (seen.has(v)) dup = true; seen.add(v);
    }
  }
  if (!dup) return 0;
  let next = 2147483648;
  for (const f of files) {
    const mid = next++;
    pres = pres.replace(f.tag, f.tag.replace(/\bid="\d+"/, `id="${mid}"`));
    zip.file(f.path, f.xml.replace(/(<p:sldLayoutId\b[^>]*\bid=")\d+(")/g, (_, a, b) => `${a}${next++}${b}`));
  }
  zip.file(presPath, pres);
  return 1;
}

/**
 * [hwpx-cowork] 2026-12-30 고친 요소의 id 를 그대로 — GenOffice 는 op 가 고친 요소에 a16:creationId 가 없으면 새로 넣는다(executor.ts hardenTargetIdentity).
 * slides_read 의 요소 id 는 creationId 가 있으면 그것, 없으면 cNvPr id 라 setText·setTransform 한 번에 'e_10' 이 'e_95180c6b' 로 바뀌었다(AI 가 들고 있던 id·제안 카드의 고친 뒤 글이 어긋남).
 * 같은 장의 같은 cNvPr id 에 전에 없던 creationId 만 뗀다. 새로 만든 요소와 결과 기록이 말한 id(result)는 그대로 둔다. 바꾼 요소 수를 돌려준다
 */
const CNVPR_RE = /<p:cNvPr\b(?:[^>"]|"[^"]*")*(?:(?<=\/)>|(?<!\/)>[\s\S]*?<\/p:cNvPr>)/g;
const CREATION_EXT_RE = /<a:ext\b[^>]*>\s*<a16:creationId\b[^>]*\bid="\{?([0-9A-Fa-f]{8})-[0-9A-Fa-f-]{27}\}?"[^>]*?(?:\/>|>\s*<\/a16:creationId>)\s*<\/a:ext>/;
const cNvPrId = (tag) => /^<p:cNvPr\b(?:[^>"]|"[^"]*")*?\sid="(\d+)"/.exec(tag)?.[1];
export async function keepPptxElementIds(beforeBytes, file, result = '') {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await fs.readFile(file)); let old = null, kept = 0;
  for (const name of Object.keys(zip.files).filter((n) => /^ppt\/slides\/[^/]+\.xml$/.test(n))) {
    const now = await zip.file(name).async('string'); if (!now.includes('a16:creationId')) continue;
    old ||= await JSZip.loadAsync(beforeBytes); const was = await old.file(name)?.async('string'); if (!was || was === now) continue;
    const bare = new Set((was.match(CNVPR_RE) || []).filter((t) => !t.includes('a16:creationId')).map(cNvPrId));
    const count = new Map(); for (const t of now.match(CNVPR_RE) || []) count.set(cNvPrId(t), (count.get(cNvPrId(t)) || 0) + 1);
    const next = now.replace(CNVPR_RE, (tag) => {
      const id = cNvPrId(tag), guid = CREATION_EXT_RE.exec(tag)?.[1]?.toLowerCase();
      if (!guid || !bare.has(id) || count.get(id) !== 1 || was.toLowerCase().includes(`{${guid}-`) || result.includes(`e_${guid}`)) return tag;
      kept++;
      return tag.replace(CREATION_EXT_RE, '').replace(/<a:extLst>\s*<\/a:extLst>/, '').replace(/^(<p:cNvPr\b(?:[^>"]|"[^"]*")*)>\s*<\/p:cNvPr>$/, '$1/>');
    });
    if (next !== now) zip.file(name, next);
  }
  if (kept) await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return kept;
}

async function addMediaTypes(zip) {
  if (!Object.keys(zip.files).some((n) => /^ppt\/(media|embeddings|fonts)\//.test(n))) return 0;
  let ct = await zip.file('[Content_Types].xml')?.async('string');
  if (!ct) return 0;
  const defaults = new Set([...ct.matchAll(/<Default\b[^>]*>/gi)].map((m) => /\sExtension="([^"]+)"/i.exec(m[0])?.[1]?.toLowerCase()).filter(Boolean));
  const overrides = new Set([...ct.matchAll(/<Override\b[^>]*>/gi)].map((m) => /\sPartName="([^"]+)"/i.exec(m[0])?.[1]).filter(Boolean));
  const add = new Set();
  for (const name of Object.keys(zip.files)) {
    if (zip.files[name].dir || !/^ppt\/(media|embeddings|fonts)\//.test(name)) continue;
    const ext = /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase();
    if (!ext || defaults.has(ext) || overrides.has('/' + name) || add.has(ext)) continue;
    add.add(ext);
  }
  if (!add.size) return 0;
  ct = ct.replace('</Types>', () => [...add].map((e) => `<Default Extension="${e}" ContentType="${MEDIA_TYPES[e] || 'application/octet-stream'}"/>`).join('') + '</Types>');
  zip.file('[Content_Types].xml', ct);
  return add.size;
}

export async function fixPptxSharedThemes(file) {
  const JSZip = (await import('jszip')).default;
  const buf = await fs.readFile(file);
  if (!buf.includes('notesMaster') && !buf.includes('handoutMaster')) return 0;
  const zip = await JSZip.loadAsync(buf);
  const relsOf = (p) => p.replace(/([^/]+)$/, '_rels/$1.rels');
  const masters = Object.keys(zip.files).filter((n) => /^ppt\/(slideMasters|notesMasters|handoutMasters)\/[^/]+\.xml$/.test(n)).sort((a, b) => (/slideMasters/.test(a) ? 0 : 1) - (/slideMasters/.test(b) ? 0 : 1));
  const used = new Set(); let fixed = 0;
  let themeNo = Math.max(0, ...Object.keys(zip.files).map((n) => Number(/^ppt\/theme\/theme(\d+)\.xml$/.exec(n)?.[1] || 0)));
  let ct = await zip.file('[Content_Types].xml').async('string');
  for (const m of masters) {
    const rp = relsOf(m); const f = zip.file(rp); if (!f) continue;
    let rels = await f.async('string');
    const rel = /<Relationship\b[^>]*Type="[^"]*\/theme"[^>]*>/.exec(rels)?.[0]; if (!rel) continue;
    const target = /Target="([^"]+)"/.exec(rel)[1];
    const themePath = path.posix.normalize(path.posix.join(path.posix.dirname(m), target));
    if (!used.has(themePath) || /slideMasters/.test(m) || !zip.file(themePath)) { used.add(themePath); continue; }
    const next = `ppt/theme/theme${++themeNo}.xml`;
    zip.file(next, await zip.file(themePath).async('string'));
    // 테마의 관계(그림 채우기 등 — Target 은 ../media/… 상대 경로라 같은 폴더에서 그대로 쓴다)도 함께(검증 지적 12-16)
    const themeRels = zip.file(relsOf(themePath));
    if (themeRels) zip.file(relsOf(next), await themeRels.async('string'));
    rels = rels.replace(rel, rel.replace(`Target="${target}"`, `Target="../theme/theme${themeNo}.xml"`));
    zip.file(rp, rels);
    ct = ct.replace('</Types>', `<Override PartName="/${next}" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`);
    used.add(next); fixed++;
  }
  if (!fixed) return 0;
  zip.file('[Content_Types].xml', ct);
  await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return fixed;
}
/**
 * [hwpx-cowork 2026-12-15] setText 의 문단 정렬(paragraphs[].align)을 실제로 쓰게 한다 — GenOffice 의 op 설명(prompts/ops/text.md)은 받는다고 하지만
 * 글이 이미 있는 상자를 다시 쓸 때는 문단 모양(pPr)을 다시 쓰지 않아 정렬이 빠진다(한 기관 양식의 끝 장 '감사합니다' 가운데 → 왼쪽, 실제 평가 12-15).
 * setText 는 상자의 글을 통째로 바꾸므로, 모든 문단이 같은 정렬을 적었으면 바로 뒤에 setParagraphFormat {align}(상자의 모든 문단)을 붙여 같은 결과를 낸다.
 * 문단마다 정렬이 다르면 붙이지 않는다(GenOffice 에 문단 하나만 고르는 op 가 없다). AI 가 낸 op 는 그대로 둔다
 */
export function withSetTextAlign(list) {
  if (!Array.isArray(list) || !list.some((o) => o?.op === 'setText')) return list;
  const out = [];
  for (const o of list) {
    out.push(o);
    if (o?.op !== 'setText' || !Array.isArray(o.paragraphs) || !o.paragraphs.length) continue;
    const aligns = new Set(o.paragraphs.map((p) => p?.align ?? null));
    const [align] = aligns;
    if (aligns.size !== 1 || !align) continue;
    out.push({ op: 'setParagraphFormat', target: o.target, format: { align }, ...(o.group ? { group: o.group } : {}) });
  }
  return out;
}
const clip = (s, n) => { const v = String(s ?? ''); return v.length > n ? v.slice(0, n - 1) + '…' : v; };
const omitKeys = (o, keys) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => !keys.includes(k)));
/** insert_document 의 resource('pptx/example-2.pptx' · 2 · 빼면 1) → 예시 번호 */
const exampleNo = (r) => { if (r == null || r === '') return 1; if (Number.isInteger(r)) return r; const m = /(?:^|example-)(\d+)(?:\.pptx)?$/.exec(String(r)); return m ? Number(m[1]) : NaN; };
/** [hwpx-cowork 2026-12-15] 기관 서식이 켜졌을 때 우리 서버가 PPTX 사본에 직접 하는 op(HWPX 와 같은 이름 — agency_macro 는 2026-12-04) */
export const PPTX_AGENCY_OPS = new Set(['agency_macro', 'insert_document', 'replace', 'replace_all', 'delete_field']);   // [2026-12-21 Q2] delete_field = 글을 바꿔도 남는 필드(쪽 번호·날짜)를 지우기
// [hwpx-cowork] 2026-12-30 setChart — GenOffice 가 그래프를 새로 만들어 서식을 지우므로, 쓴 뒤 고치기 전 그래프에 바꾸라고 한 것만 넣어 되돌린다(office-objects.mjs keepPptxCharts)
const isSetChart = (kind, o) => kind === 'pptx' && o?.op === 'setChart';
/** GenOffice 에 없는 setChart patch 의 numFmt·fontSize 는 확인하고 빼서 넘긴다 — 우리가 뒤에 넣는다(keepPptxCharts) */
const OWN_CHART = ['numFmt', 'fontSize'];
const withoutOwnChart = (list) => (Array.isArray(list) ? list.map((o, i) => {
  if (o?.op !== 'setChart' || !o.patch || typeof o.patch !== 'object' || !OWN_CHART.some((k) => Object.hasOwn(o.patch, k))) return o;
  try { chartNumFmt(o.patch.numFmt); chartFontSize(o.patch.fontSize); } catch (e) { throw new OfficeError(e.code || 'BAD_OPS', `ops[${i}] ${e.message}`); }
  return { ...o, patch: omitKeys(o.patch, OWN_CHART) };
}) : list);
// [hwpx-cowork] 2026-12-30 applyTheme — GenOffice 는 직접 지정한 색까지 새 팔레트로 옮긴다. 쓴 뒤 테마 부품만 남긴다(office-objects.mjs keepPptxTheme)
const isApplyTheme = (kind, o) => kind === 'pptx' && o?.op === 'applyTheme';
const themeLine = (o, notes) => `applyTheme · 테마 ${[...Object.entries(o.colors || {}).map(([k, v]) => `${k} ${v}`), ...['majorFont', 'minorFont'].filter((k) => o[k]).map((k) => `${k} ${o[k]}`)].join(', ')}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
const isServerOp = (kind, o) => !!o && Object.hasOwn(SERVER_OPS, o.op) && SERVER_OPS[o.op].includes(kind);
/** 제안 카드 한 줄: merge 결과(채운 칸·남은 칸) */
function mergeLine(out) {
  const r = (out?.detail?.records || []).find((x) => x.op === 'merge');
  if (!r) return '템플릿 칸 채우기';
  return `템플릿 칸 채우기 — ${r.filled ?? r.used.length}칸 채움${r.unresolved.length ? ` · 못 채운 칸 ${r.unresolved.map((u) => u.placeholder).slice(0, 5).join(', ')}` : ''}`;
}

export class OfficeStore {
  /**
   * @param {{dir:string, mcp?:GenofficeMcp, authorLabel?:(by:string,pid:number)=>string}} o
   *  dir = 문서 저장 폴더(GenOffice 는 이 폴더 밖을 읽고 쓰지 못한다)
   */
  // runtimes = { docx, pptx, xlsx } → 종류마다 따로 띄운 GenOffice(2026-12-01 — 한 프로세스에 함께 두면 무거운 docx 읽기 8초 동안
  // 9ms 짜리 pptx 읽기가 7.4초 기다렸다(실측). 종류마다 따로면 12ms). 없는 종류(pdf·md·html)와 도구 목록·guide 는 공용 mcp
  constructor({ dir, mcp = null, runtimes = null, authorLabel = null }) {
    this.dir = path.resolve(dir);
    this.mcp = mcp || new GenofficeMcp({ cwd: this.dir, roots: [this.dir], home: path.join(this.dir, '.genoffice') });
    this.runtimes = runtimes || {};
    this.authorLabel = authorLabel || ((by, pid) => `${by || 'AI'} · 제안 #${pid}`);
    this.queues = new Map();
    // 저장 뒤 알림(2026-12-02 — PC 폴더 연결: server/local-folders.js 가 meta.local 문서의 바뀐 작업 파일을 PC 파일에 다시 쓴다). (meta) => void
    this.afterSave = null;
  }

  /** 그 종류의 GenOffice(따로 띄운 것이 있으면 그것, 없으면 공용) */
  _mcp(kind) { return this.runtimes[kind] || this.mcp; }
  /** 문서 요약(GenOffice info). 글 파일 문서(meta.ext — 2026-12-05)는 GenOffice 가 확장자를 몰라 거절하므로 서버가 줄·글자 수로 */
  async _info(meta, bytes) {
    if (meta.kind === TEXT_FILE_KIND && meta.ext) {
      const text = Buffer.from(bytes ?? await fs.readFile(this._work(meta))).toString('utf8');
      return `${meta.ext.slice(1)} 글 파일 · ${text ? text.split(/\n/).length : 0}줄 · ${text.length}자`;
    }
    return (await this._mcp(meta.kind).call('info', { file: this._work(meta) })).summary;
  }

  async close() { await Promise.allSettled([this.mcp.close(), ...Object.values(this.runtimes).map((m) => m.close())]); }

  /** 문서마다 차례대로(우리 service._tx 와 같은 뜻) */
  _tx(id, fn) {
    const prev = this.queues.get(id) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    this.queues.set(id, run.catch(() => {}));
    return run;
  }

  _docDir(id) {
    if (!/^o[0-9a-f]{12}$/.test(String(id))) throw new OfficeError('BAD_ID', `문서 ID 가 아닙니다: ${id}`, 404);
    return path.join(this.dir, id);
  }
  _work(meta) { return path.join(this._docDir(meta.id), `work${officeExt(meta)}`); }
  _snap(meta, v) { return path.join(this._docDir(meta.id), 'snap', `v${v}${officeExt(meta)}`); }
  _preview(meta, pid) { return path.join(this._docDir(meta.id), 'preview', `p${pid}${officeExt(meta)}`); }

  async _load(id) {
    const file = path.join(this._docDir(id), 'meta.json');
    if (!existsSync(file)) throw new OfficeError('NOT_FOUND', `문서가 없습니다: ${id}`, 404);
    return JSON.parse(await fs.readFile(file, 'utf8'));
  }

  /** quiet = 표시만 고침(PC 파일 맞춤 상태 등 — 고친 시각을 올리지 않고 저장 뒤 알림도 하지 않는다, HWPX store.saveMetaQuiet 와 같은 뜻) */
  async _save(meta, { quiet = false } = {}) {
    if (!quiet) meta.updatedAt = nowIso();
    const file = path.join(this._docDir(meta.id), 'meta.json');
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(meta, null, 1));
    await renameRetry(tmp, file);
    if (!quiet && this.afterSave) { try { this.afterSave(meta); } catch { /* 알림만 */ } }
  }

  /** 이 id 의 문서가 저장소에 있는가(동기) */
  has(id) {
    try { return existsSync(path.join(this._docDir(id), 'meta.json')); } catch { return false; }
  }

  /** GenOffice 결과의 서버 경로를 문서 이름으로 — AI·화면에 서버 폴더를 내보이지 않는다 */
  _scrub(meta, value) {
    // GenOffice 는 경로를 실제 경로로 풀어 돌려준다(Windows 는 드라이브 글자 대소문자가 달라질 수 있음 — 'c:\…' → 'C:\…')
    const pat = (p) => new RegExp(p.split(/[\\/]+/).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+'), process.platform === 'win32' ? 'gi' : 'g');
    const workRe = pat(this._work(meta)); const docRe = pat(this._docDir(meta.id) + path.sep); const rootRe = pat(this.dir);
    const name = `${meta.title || meta.id}${officeExt(meta)}`;
    const walk = (v) => {
      if (typeof v === 'string') return v.replace(workRe, name).replace(docRe, '').replace(rootRe, '');
      if (Array.isArray(v)) return v.map(walk);
      if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
      return v;
    };
    return walk(value);
  }

  /** 작업 파일을 바꾸기 직전 사본 + 판 올림 + 단계 기록 */
  async _mutate(meta, step, fn) {
    const before = meta.version;
    await fs.mkdir(path.dirname(this._snap(meta, before)), { recursive: true });
    await fs.copyFile(this._work(meta), this._snap(meta, before));
    try { await fn(); }
    catch (e) { await fs.copyFile(this._snap(meta, before), this._work(meta)); throw e; }
    meta.version = before + 1;
    meta.steps.push({ v: meta.version, at: nowIso(), snap: path.basename(this._snap(meta, before)), ...step });
  }

  /** 이 문서 첨부(aid)의 서버 파일 — 첨부 entry 와 경로. 없거나 지웠으면 NO_ATTACHMENT */
  _attachmentFile(meta, aid) {
    const id = String(aid ?? '').replace(/^attachment:/, '');
    const a = (meta.attachments || []).find((x) => x.aid === id);
    if (!a || !a.file) throw new OfficeError('NO_ATTACHMENT', `이 문서에 첨부 ${id || '(빈 id)'} 가 없습니다 — read(view='attachments') 의 id 를 쓴다`, 404);
    const file = path.join(this._docDir(meta.id), 'attachments', path.basename(a.file));
    if (!existsSync(file)) throw new OfficeError('NO_ATTACHMENT', `첨부 ${id} 의 파일이 없습니다`, 404);
    return { entry: a, file };
  }

  /**
   * op 안의 첨부 참조 'attachment:<aid>' 를 GenOffice 가 읽을 값으로 바꾼다(2026-12-02 — AI 는 서버 경로를 모른다. HWPX 의 figure attachment_id 와 같은 뜻).
   * 그림 바이트를 받는 칸(bytes·source — PPTX addPicture·replacePicture·setBackground 등)은 data: URL, 그 밖(DOCX insert_image url·워터마크 image,
   * XLSX add_image path 등)은 이 문서 폴더 안 첨부 파일 경로. 제안·단계 기록에는 'attachment:<aid>' 그대로 둔다(경로가 바뀌어도 다시 적용된다)
   */
  _resolveAttachments(meta, value, key = '') {
    if (typeof value === 'string') {
      // 파일을 받는 칸만 본다 — 글 칸(text 등)에 같은 글이 와도 바꾸지 않는다(문서에 서버 경로가 적히지 않게)
      if (!FILE_KEY_RE.test(key)) return value;
      const m = /^attachment:([A-Za-z0-9_-]{1,64})$/.exec(value);
      if (!m) {
        // 서버 파일 경로는 받지 않는다(GenOffice 는 저장 폴더 전체를 읽을 수 있어 다른 문서 첨부까지 닿는다) — 첨부는 'attachment:<aid>' 로
        // 2026-12-03: 상대 경로도 막는다 — GenOffice 는 office 저장 폴더(<data>/office, 모든 office 문서)에서 돌아 'o…/attachments/a1.png' 같은
        // 상대 경로로 다른 문서의 파일까지 닿았다. 파일처럼 보이는 값(/·\ 가 있거나 확장자로 끝남)만 본다 — XLSX source 칸의 'A1:B5' 같은 범위는 그대로
        const fileLike = /[\\/]/.test(value) || /\.[A-Za-z][A-Za-z0-9]{1,4}$/.test(value);
        if (/^(?:[A-Za-z]:|[\\/]|file:)/i.test(value) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(value) || (fileLike && !/^(?:https?:|data:)/i.test(value))) throw new OfficeError('BAD_PATH', `파일 칸(${key})에 서버 경로를 줄 수 없습니다 — 첨부는 'attachment:<첨부 id>' 로 쓴다`, 400);
        return value;
      }
      const { entry, file } = this._attachmentFile(meta, m[1]);
      if (/^(bytes|source)$/.test(key)) {
        const mime = entry.mime || ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml' })[path.extname(file).toLowerCase()] || 'application/octet-stream';
        return `data:${mime};base64,${readFileSync(file).toString('base64')}`;
      }
      return file;
    }
    if (Array.isArray(value)) return value.map((v) => this._resolveAttachments(meta, v, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this._resolveAttachments(meta, v, k)]));
    return value;
  }

  /** ops = op 배열, 또는(sheet_apply) { sheet?, cells?, ops? } 묶음 — 묶음이면 그 칸들을 그대로 도구 인자로 */
  async _apply(meta, file, ops, extra = {}) {
    const out = await this._applyRaw(meta, file, ops, extra);
    // [2026-12-15] PowerPoint 가 열지 못하는 노트 마스터 테마 공유를 고친다(fixPptxSharedThemes — 쓴 파일이 있을 때만)
    if (meta.kind === 'pptx' && !extra.dry_run) {
      await fixPptxSharedThemes(extra.out || file).catch(() => 0);
      await fixPptxMediaTypes(extra.out || file).catch(() => 0);   // [2026-12-16] 종류 없는 그림 파트 · 겹친 마스터·레이아웃 ID
    }
    return out;
  }

  async _applyRaw(meta, file, ops, extra = {}) {
    if (meta.kind === 'pptx') {
      checkPptxOps(Array.isArray(ops) ? ops : ops?.ops);   // 미리 해 보기(dry_run)·매크로 채우기에서도
      if (Array.isArray(ops)) ops = withSetTextAlign(ops);
      else if (Array.isArray(ops?.ops)) ops = { ...ops, ops: withSetTextAlign(ops.ops) };
    }
    const list = Array.isArray(ops) ? ops : ops?.ops;
    if (meta.kind === 'xlsx' && ops?.cells?.length && list?.length) throw new OfficeError('BAD_OPS', 'cells와 ops는 한 번에 하나만 보냅니다. 칸 값과 개체를 함께 제안할 때는 ops에 set_cell을 넣으세요.');
    const custom = (op) => isServerOp(meta.kind, op) || (meta.kind === 'pptx' ? isTemplateOp(op) || (agencySkillOn() && PPTX_AGENCY_OPS.has(op?.op)) : op?.op === 'replace_image');
    if (meta.kind === 'docx' && Array.isArray(list) && list.some(docxServerOp)) return this._applyDocxOps(meta, file, list, custom, extra);
    if (Array.isArray(list) && (list.some(custom) || (!extra.dry_run && list.some((o) => isSetChart(meta.kind, o) || isApplyTheme(meta.kind, o))))) return this._applyPackageOps(meta, file, list, custom, ops.sheet, extra);
    const env = await this._applyNative(meta, file, ops, extra);
    const themes = Array.isArray(list) ? list.filter((o) => isApplyTheme(meta.kind, o)) : [];   // 여기 오는 applyTheme 은 검사만(dry_run) — 남는 색을 미리 알린다
    if (themes.length && Array.isArray(env.detail?.plan)) { const bytes = await fs.readFile(file); for (const o of themes) env.detail.plan.push(themeLine(o, await themeColorNotes(bytes, o.colors))); }
    return env;
  }

  /** setTableStyle 의 cells 가 표 밖이면 GenOffice 는 아무것도 바꾸지 않고 성공이라고 한다 → 거절(같은 묶음에서 표·슬라이드 짜임을 바꾼 뒤면 견주지 않는다) */
  async _checkTableCells(file, ops) {
    if (!Array.isArray(ops) || !ops.some((o) => o?.op === 'setTableStyle' && Array.isArray(o.cells))) return;
    let opened; try { opened = await openPptxDeck(await fs.readFile(file)); } catch { return; }
    for (const [i, o] of ops.entries()) {
      if (o?.op !== 'setText' && o?.op !== 'setTableCell' && o?.op !== 'setTableStyle') return;
      if (o.op !== 'setTableStyle' || !Array.isArray(o.cells)) continue; const rows = pptxTableRows(opened, o.target); if (!rows) continue;
      const bad = o.cells.filter((c) => Number.isInteger(c?.row) && Number.isInteger(c?.col) && !rows[c.row]?.[c.col]);
      if (bad.length) throw new OfficeError('BAD_OPS', `ops[${i}] setTableStyle: 표에 없는 칸이다 — ${bad.slice(0, 5).map((c) => `{row:${c.row}, col:${c.col}}`).join(', ')}. 이 표는 ${rows.length}줄 ${rows[0]?.length ?? 0}칸이고 번호는 0부터다`);
    }
  }

  /** GenOffice 편집 도구 한 번(서버 op·setChart 뒤처리 없이) */
  async _applyNative(meta, file, ops, extra = {}) {
    // 묶음 꼴(sheet_apply)의 파일 칸은 서버가 정한다 — AI 가 준 file·out·force 는 버린다
    const { file: _f, out: _o, force: _fo, ...given } = Array.isArray(ops) ? {} : (ops || {});
    const payload = this._resolveAttachments(meta, Array.isArray(ops) ? { ops } : given);
    if (meta.kind === 'pptx') { payload.ops = withoutOwnChart(payload.ops); await this._checkTableCells(file, payload.ops); }
    const tool = OFFICE_KINDS[meta.kind].apply;
    if (extra.dry_run && meta.kind === 'xlsx' && Array.isArray(payload.cells) && payload.cells.length) {
      // GenOffice sheet_apply 의 cells 꼴은 dry_run 을 무시하고 파일을 실제로 쓴다(2026-11-30 실측 — ops 꼴은 지킴).
      // 검사는 버릴 사본(out)에 써 보는 것으로 한다. 원본·작업 파일은 그대로다.
      const { dry_run: _d, ...rest } = extra;
      const tmp = path.join(this._docDir(meta.id), 'tmp', `dry-${crypto.randomBytes(6).toString('hex')}.xlsx`);
      await fs.mkdir(path.dirname(tmp), { recursive: true });
      try {
        const r = await this._mcp(meta.kind).call(tool, { file, ...payload, ...rest, out: tmp, force: true });
        const n = payload.cells.length;
        return { ...r, summary: `dry run: ${n} cell(s) validated, nothing written`, output_path: undefined, detail: { ...(r.detail || {}), plan: [`${n} cell change(s)`] } };
      } finally { await fs.rm(tmp, { force: true }); }
    }
    const original = meta.kind === 'xlsx' && !extra.dry_run ? await fs.readFile(file) : null;
    // 요소를 가리키는 op 만 — 고친 요소의 id 가 바뀌지 않게(keepPptxElementIds)
    const before = meta.kind === 'pptx' && !extra.dry_run && payload.ops?.some?.((o) => o?.target?.el != null) ? await fs.readFile(file) : null;
    const result = await this._mcp(meta.kind).call(tool, { file, ...payload, ...extra });
    if (before) await keepPptxElementIds(before, extra.out || file, JSON.stringify(result?.detail || ''));
    if (original?.includes('xl/charts/')) await refreshWorkbookCharts(original, extra.out || file);
    return result;
  }

  /**
   * 패키지 편집과 GenOffice 편집을 요청 순서대로 같은 사본에 적용한다. 마지막 작업까지 성공한 사본만 넘긴다.
   */
  async _applyPackageOps(meta, file, ops, custom, sheet, extra) {
    const { dry_run: dry = false, out = null, force: _f, ...rest } = extra;
    const segs = [];
    for (const o of ops) {
      if (custom(o)) segs.push({ local: o });
      else if (isSetChart(meta.kind, o)) { if (segs.at(-1)?.charts) segs.at(-1).charts.push(o); else segs.push({ charts: [o] }); }
      else if (isApplyTheme(meta.kind, o)) segs.push({ theme: o });
      else if (segs.at(-1)?.ops) segs.at(-1).ops.push(o);
      else segs.push({ ops: [o] });
    }
    const tmpDir = path.join(this._docDir(meta.id), 'tmp');
    const target = path.join(tmpDir, crypto.randomUUID() + officeExt(meta));
    await fs.mkdir(tmpDir, { recursive: true });
    await fs.copyFile(file, target);
    const plan = []; const records = [];
    // [hwpx-cowork] 2026-12-05 한 edit 안 여러 agency_macro 의 스킬·예시 덱·대상 덱을 재사용해 반복 열기·저장을 줄인다
    const attBytes = new Map(), bundles = new Map(), openedSources = new Map();
    let openedTarget = null;
    const flushTarget = async () => {
      if (!openedTarget) return;
      await fs.writeFile(target, await savePptxDeck(openedTarget));
      openedTarget = null;
    };
    try {
      for (const s of segs) {
        if (s.local?.op === 'replace' || s.local?.op === 'replace_all' || s.local?.op === 'delete_field') {
          // [hwpx-cowork 2026-12-15] 글 바꾸기(HWPX replace·replace_all 꼴) — 글자 모양은 그 자리 run 의 것
          if (!openedTarget) openedTarget = await openPptxDeck(await fs.readFile(target));
          let done;
          try { done = replacePptxText(openedTarget, s.local, ops.indexOf(s.local)); }
          catch (e) { if (e instanceof OfficeError) throw e; throw new OfficeError('BAD_OPS', e.message); }
          const line = s.local.op === 'delete_field'
            ? `delete_field ${clip(JSON.stringify(s.local.at ?? ''), 40)} ${s.local.field ? '종류 ' + clip(String(s.local.field), 20) : '모든 필드'}${s.local.occurrence ? ' ' + s.local.occurrence + '번째' : ''} · ${done.changed}개 지움`
            : `${s.local.op} ${s.local.at ? clip(JSON.stringify(s.local.at), 40) + ' ' : ''}「${clip(String(s.local.find ?? ''), 30) || '글 전체'}」 → 「${clip(String(s.local.with ?? s.local.text ?? ''), 30)}」 · ${done.changed}곳${done.notes.length ? ' · ' + done.notes.join(' · ') : ''}`;
          plan.push(line); records.push({ op: s.local.op, text: line });
        } else if (isTemplateOp(s.local) || s.local?.op === 'agency_macro' || s.local?.op === 'insert_document') {
          const { entry, file: src } = this._attachmentFile(meta, s.local.attachment);
          const isSkill = agencySkillOn() && /\.skill$/i.test(entry.name);
          if (!isSkill && !/\.pptx$/i.test(src)) throw new OfficeError('NOT_PPTX', `${s.local.op} 의 첨부 ${entry.aid}(${entry.name}) 는 PPTX 가 아닙니다`);
          if (!attBytes.has(src)) attBytes.set(src, await fs.readFile(src));
          let bytes = attBytes.get(src);
          try {
            let bundle = null;
            if (isSkill) {
              if (!bundles.has(src)) bundles.set(src, await readPptxSkill(bytes));
              bundle = bundles.get(src);
            }
            if (s.local.op === 'insert_document') {
              // [hwpx-cowork 2026-12-15] 예시 범위 끼워 넣기(HWPX insert_document {resource, from, to, fill} 와 같은 꼴)
              const n = bundle ? exampleNo(s.local.resource) : null;
              if (bundle && !bundle.manifest.examples[n - 1]) throw new OfficeError('PPTX_SKILL', `insert_document: 이 skill 에 ${pptxResource(n)} 이 없다(예시 ${bundle.manifest.examples.length}개 — resource 'pptx/example-1.pptx' 부터)`);
              const srcKey = `${src}#${n || 0}`;
              if (!openedSources.has(srcKey)) openedSources.set(srcKey, await openPptxDeck(bundle ? await bundle.example(n) : bytes));
              if (!openedTarget) openedTarget = await openPptxDeck(await fs.readFile(target));
              const name = `insert_document ${s.local.from}${s.local.to != null && s.local.to !== s.local.from ? '~' + s.local.to : ''}`;
              const got = await insertPptxRangeMapped({ openedSource: openedSources.get(srcKey), openedTarget, from: s.local.from, to: s.local.to, after: s.local.after, fill: s.local.fill, name });
              const fillOps = got.placed.flatMap((p) => [...(p.remainingFill?.length ? macroFillOps(p.remainingFill, p, name) : []), ...fillEditOps(p.fillOps, p, name)]);
              if (fillOps.length) {
                await flushTarget();
                try { await this._apply(meta, target, fillOps, rest); }
                catch (e) { throw new OfficeError('PPTX_SKILL', `${name} 의 fill: ${e.message}`); }
              }
              const filled = got.placed.reduce((k, p) => k + (p.directFilled || 0), 0) + fillOps.length;
              const line = `${name} · 슬라이드 ${got.count}장 넣기(${got.first + 1}번째부터)${filled ? ` · 글 ${filled}곳 채움` : ''}${got.unfilled.length ? ` · 미채움 예시 글 ${got.unfilled.length}곳(${got.unfilled.slice(0, 6).map(u => `${u.el}「${u.text}」`).join(', ')})` : ''}${got.notes.length ? ' · ' + got.notes.join(' · ') : ''}`;
              plan.push(line); records.push({ op: 'insert_document', text: line, slides: got.count, unfilled: got.unfilled.length });
              continue;
            }
            if (s.local.op === 'agency_macro') {
              const macro = bundle && bundle.manifest.macros.find(m => m.name === s.local.name);
              if (!macro) throw new Error('스킬에서 해당 PPT 매크로를 찾을 수 없습니다.');
              const srcKey = `${src}#${macro.example}`;
              if (!openedSources.has(srcKey)) openedSources.set(srcKey, await openPptxDeck(await bundle.example(macro.example)));
              if (!openedTarget) openedTarget = await openPptxDeck(await fs.readFile(target));
              const placed = await insertPptxMacroMapped(null, null, macro, s.local.target, {
                fill: s.local.fill, openedSource: openedSources.get(srcKey), openedTarget, save: false,
              });
              const fillOps = [...(placed.remainingFill?.length ? macroFillOps(placed.remainingFill, placed, macro.name) : []), ...fillEditOps(placed.fillOps, placed, macro.name)];
              if (fillOps.length) {
                await flushTarget();
                try { await this._apply(meta, target, fillOps, rest); }
                catch (e) { throw new OfficeError('PPTX_SKILL', `agency_macro 「${macro.name}」의 fill: ${e.message}`); }
              }
              const totalFilled = (placed.directFilled || 0) + fillOps.length;
              const unfilledNote = (placed.unfilled?.length ? ` · 미채움 예시 글 ${placed.unfilled.length}곳(${placed.unfilled.slice(0, 6).map(u => `${u.el}「${u.text}」`).join(', ')})` : '') + (placed.fillNotes?.length ? ` · ${placed.fillNotes.join(' · ')}` : '');
              const where = { replace: ` · ${placed.slide + 1}번째 장을 바꿈`, after: ` · ${placed.slide + 1}번째 장으로`, new: ` · 새 장(${placed.slide + 1}번째)에` }[placed.placement] || '';
              const line = `${macro.name} · ${s.local.target?.el ? '선택 표에 서식 적용' : macro.elements ? '요소 ' + macro.elements.length + '개 넣기' : '슬라이드 1장 넣기'}${where}${totalFilled ? ` · 글 ${totalFilled}곳 채움` : ''}${placed.shift?.dx || placed.shift?.dy ? ` · 같은 자리에 같은 요소가 있어 ${placed.shift.dx && placed.shift.dy ? '대각선 ' : ''}${placed.shift.dx + placed.shift.dy > 0 ? '아래' : '위'}로 조금 옮김` : ''}${unfilledNote}`;
              plan.push(line); records.push({ op: 'agency_macro', text: line }); continue;
            }
            await flushTarget();
            if (bundle) bytes = await bundle.example(s.local.example ?? 1);
          } catch (e) { if (e instanceof OfficeError) throw e; throw new OfficeError('PPTX_SKILL', e.message); }
          const slides = await this._templateSlides(target, s.local.slides);
          let done;
          try { done = await applyTemplate(target, bytes, { layout: s.local.layout, slides, slideSize: s.local.slideSize }); }
          catch (e) { if (e instanceof TemplateError) throw new OfficeError(e.code, `applyTemplate: ${e.message}`); throw e; }
          plan.push(`applyTemplate ${entry.aid}(${entry.name}): masters ${done.masters}, layouts [${done.layouts.join(', ')}]${done.scale ? `, scaled ×${done.scale.x}` : ''}${done.size ? `, slide size ${(done.size.from.cx / 360000).toFixed(2)}×${(done.size.from.cy / 360000).toFixed(2)}cm → ${(done.size.to.cx / 360000).toFixed(2)}×${(done.size.to.cy / 360000).toFixed(2)}cm(슬라이드 내용 ×${done.size.fit.f} 가운데)` : ''}; slides → ${summarizeLinks(done.slides)}`);
          records.push({ op: 'applyTemplate', attachment: entry.aid, layouts: done.layouts, slides: done.slides });
        } else if (s.local?.op === 'merge') {
          await flushTarget();
          // GenOffice merge 그대로 — 사본(target)을 새 사본으로 채운 뒤 바꿔 끼운다. 결과 경로·서버 경로는 싣지 않는다
          const data = s.local.data;
          if (!data || typeof data !== 'object' || Array.isArray(data)) throw new OfficeError('BAD_OPS', 'merge 의 data 는 {"칸 이름": 값} 꼴 객체여야 합니다');
          const next = path.join(tmpDir, crypto.randomUUID() + officeExt(meta));
          try {
            const env = await this._mcp(meta.kind).call('merge', { file: target, data, out: next, force: true, ...(s.local.strict ? { strict: true } : {}) });
            await fs.rename(next, target);
            const d = env?.detail || {};
            const unresolved = (d.unresolved_placeholders || []).map((u) => ({ placeholder: u.placeholder, reason: u.reason, location: u.location }));
            plan.push(`merge: ${d.filled ?? (d.used_keys || []).length} placeholder(s) filled${unresolved.length ? `, ${unresolved.length} left` : ''}${(d.unused_keys || []).length ? `, unused keys: ${d.unused_keys.join(', ')}` : ''}`);
            records.push({ op: 'merge', filled: d.filled ?? null, used: d.used_keys || [], unused: d.unused_keys || [], unresolved });
          } finally { await fs.rm(next, { force: true }); }
        } else if (s.local?.op === 'edit_pivot') {
          await flushTarget();
          const { editPivot, PivotError } = await import('./xlsx-pivot.mjs');
          const before = await fs.readFile(target);
          let done;
          try { done = await editPivot(target, s.local, { callTool: (name, args) => this._mcp('xlsx').call(name, args) }); }
          catch (e) { if (e instanceof PivotError) throw new OfficeError(e.code, `edit_pivot: ${e.message}`); throw e; }
          // 피벗 출력 칸을 그리는 보통 차트의 저장 값도 새로(GenOffice 편집 뒤 _apply 가 하는 것과 같게 — 피벗 차트는 xlsx-pivot 이 'linked' 로 거절)
          if (before.includes('xl/charts/')) await refreshWorkbookCharts(before, target);
          plan.push(...(done.plan || []));
          if (done.record) records.push(done.record);
        } else if (s.local) {
          await flushTarget();
          const { entry, file: src } = this._attachmentFile(meta, s.local.attachment);
          let picture;
          try { picture = await replaceOfficePicture(target, meta.kind, s.local.picture, await fs.readFile(src)); }
          catch (e) { if (['BAD_IMAGE', 'NO_PICTURE'].includes(e.code)) throw new OfficeError(e.code, e.message); throw e; }
          plan.push(`그림 교체 · ${picture.name || picture.id} → ${entry.name}`);
          records.push({ op: 'replace_image', picture: picture.id, attachment: entry.aid });
        } else if (s.theme) {
          await flushTarget();
          const before = await fs.readFile(target); const env = await this._applyNative(meta, target, [s.theme], rest); await keepPptxTheme(target, before);
          const line = themeLine(s.theme, await themeColorNotes(before, s.theme.colors)); plan.push(line); records.push(...(env.detail?.records || []).map((r) => ({ ...r, after: undefined, text: line })));
        } else if (s.charts) {
          await flushTarget();
          // 잇단 setChart 는 한 번에 — 다만 같은 그래프 부품을 또 고치면 앞 결과를 본 뒤에(주소는 's_1'·0, 'e_<guid>'·'e_3' 처럼 여러 꼴이고 복제한 장은 부품을 함께 쓰므로 부품 자리로 가른다)
          for (let left = s.charts; left.length;) {
            const before = await fs.readFile(target); const sites = await resolvePptxCharts(before, left); const seen = new Set();
            let k = 0; for (; k < left.length; k++) { const part = sites[k]?.chartPath; if (part && seen.has(part)) break; seen.add(part); }
            const env = await this._applyNative(meta, target, left.slice(0, k), rest);
            const notes = await keepPptxCharts(target, before, sites.slice(0, k).filter(Boolean));
            plan.push(...(env.detail?.plan || [env.summary]).filter(Boolean), ...notes.map((n) => `setChart · ${n}`));
            records.push(...(env.detail?.records || []), ...(notes.length ? [{ op: 'setChart', notes }] : []));
            left = left.slice(k);
          }
        } else {
          await flushTarget();
          const env = await this._apply(meta, target, sheet ? { ops: s.ops, sheet } : s.ops, rest);
          plan.push(...(env.detail?.plan || [env.summary]).filter(Boolean));
          records.push(...(env.detail?.records || []));
        }
      }
      await flushTarget();
      if (!dry) await fs.rename(target, out || file);
    } finally { await fs.rm(target, { force: true }); }
    const n = ops.length;
    return { status: 'ok', command: OFFICE_KINDS[meta.kind].apply, summary: dry ? `dry run: ${n} of ${n} ops validated` : `applied ${n} op(s)`, detail: { plan, records } };
  }

  /**
   * [hwpx-cowork 2026-12-18] Word(DOCX) 의 서버 op 와 GenOffice op 를 요청 순서대로 같은 사본에. 블록 번호는 GenOffice docs_apply 와 같은 규칙 —
   * 한 묶음 안에서는 앞 op 결과를 본 번호(넣기 뒤로 밀린다, OFFICE_MCP_SPEC.docx.address). 잇단 GenOffice op 는 한 번에 부른다. 마지막 op 까지 성공한 사본만 넘긴다.
   */
  async _applyDocxOps(meta, file, ops, custom, extra) {
    const { dry_run: dry = false, out = null, force: _f, track: _t, author: _a, ...rest } = extra;
    const tmpDir = path.join(this._docDir(meta.id), 'tmp');
    const target = path.join(tmpDir, crypto.randomUUID() + '.docx');
    await fs.mkdir(tmpDir, { recursive: true });
    await fs.copyFile(file, target);
    const plan = []; const records = [];
    let pkg = null; const importers = new Map(); const sources = new Map(); const bundles = new Map(); let blankAtStart = null;
    // 처음 열 때 표로 끝나는 본문이면 끝 빈 문단을 넣는다(Word·GenOffice 가 보는 번호와 같게 — ensureTrailingParagraph)
    const open = async () => { if (!pkg) { pkg = await openDocx(await fs.readFile(target), { label: 'Word 문서' }); await ensureTrailingParagraph(pkg); } return pkg; };
    // 저장 전 표로 끝나는 본문이면 끝 빈 문단(Word·GenOffice 가 보는 블록 번호와 같게 — ensureTrailingParagraph)
    const flush = async () => { if (pkg) { await ensureTrailingParagraph(pkg); await fs.writeFile(target, await saveDocx(pkg)); pkg = null; importers.clear(); } };
    const blocks = async () => blockCount((await bodyOf(await open())).scan);   // 사본을 다시 쓰지 않고 센다
    // 오류 글 앞에 자리(ops[i] op) — 이미 그 자리로 시작하면 다시 붙이지 않는다
    const bad = (e, where) => { if (e instanceof OfficeError) return e; const msg = String(e.message || e); return new OfficeError(e.code && /^[A-Z_]+$/.test(e.code) ? e.code : 'BAD_OPS', msg.startsWith(where) ? msg : `${where}: ${msg}`); };
    /** 첨부(.skill 또는 .docx) → { bundle?, example(n) → 열린 예시 } */
    const sourceOf = async (aid, where) => {
      if (aid == null) throw new OfficeError('NO_ATTACHMENT', `${where}: attachment(기관 서식 skill 묶음 또는 DOCX 첨부)이 없다 — 이 문서에 기관 서식을 지정하거나(skill_assign) 첨부 id 를 준다`);
      const { entry, file: src } = this._attachmentFile(meta, aid);
      if (!bundles.has(src)) {
        const bytes = await fs.readFile(src);
        if (/\.skill$/i.test(entry.name)) {
          if (!agencySkillOn()) throw new OfficeError('NOT_DOCX', `${where}: 기관 서식 기능이 꺼져 있다`);
          let bundle; try { bundle = await readDocxSkill(bytes); } catch (e) { throw new OfficeError('DOCX_SKILL', `${where}: 첨부 ${entry.aid}(${entry.name}) 는 Word 기관 서식 skill 묶음이 아니다(${e.message})`); }
          bundles.set(src, { entry, bundle });
        } else if (/\.docx$/i.test(entry.name)) bundles.set(src, { entry, bytes });
        else throw new OfficeError('NOT_DOCX', `${where}: 첨부 ${entry.aid}(${entry.name}) 는 DOCX·Word 기관 서식 skill 묶음이 아니다`);
      }
      const b = bundles.get(src);
      return { entry: b.entry, bundle: b.bundle || null, example: async (n = 1) => {
        const key = `${src}#${b.bundle ? n : 0}`;
        if (!sources.has(key)) {
          let bytes = b.bytes;
          if (b.bundle) { if (!b.bundle.manifest.examples[n - 1]) throw new OfficeError('DOCX_SKILL', `${where}: 이 skill 에 docx/example-${n}.docx 이 없다(예시 ${b.bundle.manifest.examples.length}개)`); bytes = await b.bundle.example(n); }
          const sp = await openDocx(bytes, { label: '예시 DOCX' });
          await ensureTrailingParagraph(sp);   // 첨부 DOCX 도 GenOffice 번호(read(attachment) 가 보인 번호)와 같게
          sources.set(key, { key, pkg: sp });
        }
        return sources.get(key);
      } };
    };
    const importerFor = async (src) => {
      const t = await open();
      if (blankAtStart == null) blankAtStart = await isBlankDocx(t);
      if (!importers.has(src.key)) importers.set(src.key, new DocxImporter(t, src.pkg, { adoptDefaults: blankAtStart }));
      return importers.get(src.key);
    };
    const exNo = (r) => { if (r == null || r === '') return 1; if (Number.isInteger(r)) return r; const m = /(?:^|example-)(\d+)(?:\.docx)?$/.exec(String(r)); return m ? Number(m[1]) : NaN; };
    const after = (v, where, ctx) => (v == null || v === 'end' ? 'end' : v === 'start' ? 'start' : ctx.now(blockNo(v) ?? -1, where));
    /** 스타일(이름·id) — 문서에 없으면 op 의 attachment(지정한 기관 서식)에서 들인다 */
    const styleFor = (op, where) => async (name) => styleIdOf(await open(), name, { where, resolveMissing: op.attachment == null ? null : async (v) => {
      const src = await (await sourceOf(op.attachment, where)).example(1);
      const imp = await importerFor(src);
      const sd = (await import('./docx-package.mjs'));
      const parts = await sd.mainParts(src.pkg); const d = parts.styles && await sd.domOf(src.pkg, parts.styles);
      const hit = d && sd.wAll(d, 'style').find((x) => sd.wa(sd.kid(x, 'name'), 'val').toLowerCase() === v.toLowerCase());
      return hit ? imp.style(sd.wa(hit, 'styleId')) : null;
    } });
    const ctxNow = async () => new DocxEditContext(await blocks());   // 지금 문서 번호 그대로(범위만 본다)
    const native = [];   // 잇단 GenOffice op
    const runNative = async () => {
      if (!native.length) return;
      await flush();
      const batch = native.splice(0);
      try {
        const env = await this._apply(meta, target, batch.map((x) => x.op), rest);
        plan.push(...(env.detail?.plan || [env.summary]).filter(Boolean));
        // 카드에 보일 줄 — GenOffice 기록에는 글이 없어 op 마다 한 줄(findReplace 는 바꾼 글)
        for (const { op } of batch) {
          const t = op.op === 'findReplace' ? `글 바꾸기 「${clip(op.find, 30)}」 → 「${clip(op.replace, 30)}」`
            : op.op === 'deleteBlocks' ? `블록 지우기 ${clip(JSON.stringify(op.target?.blockIndexes ?? op.target ?? ''), 40)}`
              : op.op === 'moveBlocks' ? `블록 옮기기 ${clip(JSON.stringify(op.blockIndexes), 30)} → ${op.afterBlockIndex} 뒤` : `${op.op} ${clip(JSON.stringify(omitKeys(op, ['op'])), 80)}`;
          records.push({ op: op.op, text: t });
        }
      } catch (e) { throw bad(e, batch.length === 1 ? batch[0].where : `ops[${batch[0].i}~${batch.at(-1).i}]`); }
    };
    try {
      // 빈 문서인지는 이 묶음을 시작할 때의 문서로(앞 op 가 글을 넣은 뒤로 미루지 않는다 — 빈 문서면 넣기가 빈 문단을 걷고 예시 기본값을 들인다)
      if (ops.some((o) => ['applyTemplate', 'insert_document', 'agency_macro'].includes(o?.op))) blankAtStart = await isBlankDocx(await open());
      for (const [i, op] of ops.entries()) {
        const where = `ops[${i}] ${op?.op}`;
        if (!docxServerOp(op) && !custom(op)) { native.push({ op, i, where }); continue; }
        await runNative();
        const ctx = await ctxNow();
        try {
          if (DOCX_AGENCY_OPS.has(op?.op) && !agencySkillOn()) throw new OfficeError('BAD_OPS', `${where}: 기관 서식 기능이 꺼져 있다`);
          if (op.op === 'replace') {
            const r = await docxReplace(await open(), ctx, op, i);
            plan.push(r.line); records.push({ op: 'replace', text: r.line });
          } else if (op.op === 'insert') {
            const r = await docxInsert(await open(), ctx, op, i, { styleFor: (name) => styleFor(op, where)(name) });
            plan.push(r.line); records.push({ op: 'insert', text: r.line });
          } else if (op.op === 'format') {
            const r = await docxFormat(await open(), ctx, op, i, { styleFor: (name) => styleFor(op, where)(name) });
            plan.push(r.line); records.push({ op: 'format', text: r.line });
          } else if (op.op === 'set_header_footer') {
            // [hwpx-cowork] 2026-12-20 W2 — 글만 든 머리말·꼬리말은 서버가 글 자리만 바꾼다(문단·글자 모양 그대로), 못 하는 꼴은 예전대로 GenOffice
            const r = await docxHeaderText(await open(), op, i);
            if (r) { plan.push(r.line); records.push({ op: 'set_header_footer', text: r.line }); } else { const pass = { ...op }; DOCX_NATIVE_PASS.add(pass); native.push({ op: pass, i, where }); }
          } else if (op.op === 'applyTemplate') {
            const s = await sourceOf(op.attachment, where);
            const src = await s.example(exNo(op.example ?? op.resource));
            const imp = await importerFor(src);
            const got = await applyDocxTemplate({ source: src.pkg, target: await open(), importer: imp, styles: op.styles ?? true, page: op.page !== false, header_footer: op.header_footer !== false, roles: (s.bundle?.manifest.roles || []).map((r) => r.name) });
            const line = `applyTemplate ${s.entry.aid}(${s.entry.name}) · 스타일 ${got.styles}개${got.page ? ' · 용지·여백' : ''}${got.headers ? ` · 머리말·꼬리말 ${got.headers}개` : ''}${got.notes.length ? ' · ' + got.notes.join(' · ') : ''}`;
            plan.push(line); records.push({ op: 'applyTemplate', text: line, attachment: s.entry.aid });
          } else if (op.op === 'insert_document' || op.op === 'agency_macro') {
            const s = await sourceOf(op.attachment, where);
            let n = exNo(op.resource), from = op.from, to = op.to, name;
            if (op.op === 'agency_macro') {
              const m = s.bundle?.manifest.macros.find((x) => x.name === op.name);
              if (!m) throw new OfficeError('NO_MACRO', `${where}: 매크로 「${clip(op.name, 40)}」 가 없다 — 있는 매크로: ${(s.bundle?.manifest.macros || []).map((x) => x.name).join(', ') || '(없음)'}`);
              n = m.example; from = m.from; to = m.to; name = m.name;
            } else name = `insert_document ${from ?? 'b0'}${to != null && to !== from ? '~' + to : ''}`;
            if (!Number.isInteger(n) || n < 1) throw new OfficeError('BAD_OPS', `${where}: resource ${clip(op.resource, 30)} 를 읽지 못했다('docx/example-1.docx')`);
            const src = await s.example(n);
            const imp = await importerFor(src);
            const at = after(op.after ?? op.target?.after, where, ctx);
            const got = await insertDocxRange({ source: src.pkg, target: await open(), importer: imp, from, to, after: at, fill: op.fill, name, newSection: !!op.new_section, pageSetup: op.page_setup !== false });   // [hwpx-cowork] 2026-12-19 page_setup:false = 빈 문서 첫 내용의 유효한 머리말 세우기 끔
            const line = `${name} · 블록 ${got.added}개 넣기(${got.first}번째부터)${got.filled ? ` · 글 ${got.filled}곳 채움` : ''}${got.unfilled.length ? ` · 미채움 예시 글 ${got.unfilled.length}곳(${got.unfilled.slice(0, 6).map((u) => `${u.at}「${u.text}」`).join(', ')})` : ''}${got.notes.length ? ' · ' + got.notes.join(' · ') : ''}${imp.report().length && !records.some((r) => r.importNotes) ? ' · ' + imp.report().join(' · ') : ''}`;
            plan.push(line); records.push({ op: op.op, text: line, blocks: got.added, unfilled: got.unfilled.length, importNotes: true });
          } else {
            // merge·replace_image — 패키지 op 길(같은 사본에)
            await flush();
            const env = await this._applyPackageOps(meta, target, [op], custom, null, { ...rest, force: true });
            plan.push(...(env.detail?.plan || [])); records.push(...(env.detail?.records || []));
          }
        } catch (e) { throw bad(e, where); }
      }
      await runNative();
      await flush();
      if (!dry) await fs.rename(target, out || file);
    } finally { await fs.rm(target, { force: true }); }
    const n = ops.length;
    return { status: 'ok', command: 'docs_apply', summary: dry ? `dry run: ${n} of ${n} ops validated` : `applied ${n} op(s)`, detail: { plan, records } };
  }

  /** applyTemplate 의 slides[].slide — 0부터 차례 또는 GenOffice 슬라이드 id(s_n) → 차례 */
  async _templateSlides(file, slides) {
    if (!Array.isArray(slides) || !slides.length) return [];
    let ids = null;
    const out = [];
    for (const s of slides) {
      let i = s?.slide;
      if (typeof i === 'string' && !/^\d+$/.test(i)) {
        if (!ids) { const env = await this._mcp('pptx').call('slides_read', { file }); ids = new Map((env.detail?.pages || []).map((p) => [p.id, p.index])); }
        if (!ids.has(i)) throw new OfficeError('BAD_SLIDE', `applyTemplate: 슬라이드 ${i} 가 없습니다`);
        i = ids.get(i);
      }
      out.push({ slide: Number(i), layout: s?.layout });
    }
    const count = await pptxSlideCount(file);
    const bad = out.find((s) => !Number.isInteger(s.slide) || s.slide < 0 || s.slide >= count);
    if (bad) throw new OfficeError('BAD_SLIDE', `applyTemplate: 슬라이드 ${bad.slide} 가 없습니다(0부터 차례 또는 s_n — 이 덱은 ${count}장)`);
    return out;
  }

  async _revisions(meta, file = this._work(meta)) {
    if (meta.kind !== 'docx') return [];
    const env = await this._mcp('docx').call('docs_read', { file, revisions: true, range: '0-0' }).catch(async (e) => {
      // 빈 문서 등 range 가 없으면 전체
      if (e instanceof GenofficeError && e.code === 'out_of_range') return this._mcp('docx').call('docs_read', { file, revisions: true });
      throw e;
    });
    return env.detail?.revisions || [];
  }

  _public(meta) {
    const m = clone(meta);
    delete m.steps;
    return m;
  }

  // ---------------------------------------------------------------- 문서

  /**
   * id·extra(2026-12-02 — PC 폴더 문서): id 를 주면 그 id 로(PC 파일 자리에서 정한 id — 이미 있으면 ID_TAKEN), extra 는 meta 에 그대로 더할 칸
   * (문서함 자리·local 등 — 만든 뒤 따로 고쳐 저장하면 그 사이 저장 뒤 알림이 반쯤 된 meta 를 본다)
   */
  async create({ name, bytes, title, by = '사용자', id = null, extra = null, text = false }) {
    let kind = officeKindOf(name);
    // 글 파일(2026-12-05 — text:true 일 때만, server/office.js 가 config.office.textFiles 로 켠다): Markdown 문서 + 원래 확장자
    const textExt = !kind && text ? textFileExt(name) : null;
    if (textExt) {
      if (!looksLikeText(bytes)) throw new OfficeError('KIND', `글 파일이 아닙니다(UTF-8 글만 텍스트로 엽니다): ${path.basename(String(name))}`);
      kind = TEXT_FILE_KIND;
      extra = { ...(extra && typeof extra === 'object' ? extra : {}), ext: textExt };
    }
    if (!kind) throw new OfficeError('KIND', `지원하지 않는 파일입니다(${Object.values(OFFICE_KINDS).map((k) => k.ext).join('·')}): ${name}`);
    if (id != null) {
      this._docDir(id);   // 꼴 검사(BAD_ID)
      if (this.has(id)) throw new OfficeError('ID_TAKEN', `이미 있는 문서 ID 입니다: ${id}`, 409);
    } else id = `o${crypto.randomBytes(6).toString('hex')}`;
    const meta = {
      ...(extra && typeof extra === 'object' ? clone(extra) : {}),
      id, kind, name: path.basename(name), title: title || path.basename(name, path.extname(name)),
      version: 1, createdAt: nowIso(), by, nextPid: 1, proposals: [], memos: [], steps: [{ v: 1, at: nowIso(), kind: 'create', by }],
    };
    await fs.mkdir(this._docDir(id), { recursive: true });
    await fs.writeFile(this._work(meta), bytes);
    try {
      meta.summary = await this._info(meta, bytes);
    } catch (e) {
      await fs.rm(this._docDir(id), { recursive: true, force: true });
      throw new OfficeError('OPEN', `GenOffice 가 파일을 열지 못했습니다: ${e.message}`, 422, e.envelope);
    }
    await this._save(meta);
    return this._public(meta);
  }

  async get(id) { return this._public(await this._load(id)); }

  /**
   * 모든 문서 meta(동기 — 폴더 지우기 검사처럼 동기 셈이 필요한 곳. 깨진 폴더는 건너뜀).
   * [2026-12-29] 진행 중인 튜토리얼 연습 문서(tutorialSession — server/tutorial-office.js)는 문서함 문서가 아니라 싣지 않는다(list 도 — HWPX server/tutorial-store.js 와 같은 뜻). id 로는 읽힌다
   */
  peekAll() {
    if (!existsSync(this.dir)) return [];
    const out = [];
    for (const e of readdirSync(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^o[0-9a-f]{12}$/.test(e.name)) continue;
      const m = this.peekMeta(e.name);
      if (m && !m.tutorialSession) out.push(m);
    }
    return out;
  }

  /** 동기로 meta 읽기(대화 모듈처럼 동기 조회가 필요한 곳 — 없거나 깨졌으면 null) */
  peekMeta(id) {
    try {
      const file = path.join(this._docDir(id), 'meta.json');
      return this._public(JSON.parse(readFileSync(file, 'utf8')));
    } catch { return null; }
  }
  async filePath(id) { return this._work(await this._load(id)); }

  /** 편집기가 문서 옆에 두는 그림 폴더(Markdown·HTML 의 assets/) — 판과 따로 하나만 둔다. 없는 종류는 null */
  async assetsDir(id) {
    const meta = await this._load(id);
    return OFFICE_KINDS[meta.kind]?.assets ? path.join(this._docDir(id), 'assets') : null;
  }

  /** 편집기 세션의 assets/ 를 저장소로 그대로 옮겨 둔다(지운 그림은 지운다). 파일·폴더 이름은 GenOffice 가 정한 안전한 이름만 받는다 */
  async syncAssets(id, fromDir) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      if (!OFFICE_KINDS[meta.kind]?.assets) return { files: 0 };
      const to = path.join(this._docDir(id), 'assets');
      const tmp = path.join(this._docDir(id), 'tmp', `assets-${crypto.randomBytes(6).toString('hex')}`);
      let files = 0;
      const copy = async (src, dst) => {
        await fs.mkdir(dst, { recursive: true });
        for (const e of await fs.readdir(src, { withFileTypes: true })) {
          if (e.isSymbolicLink() || /[\\/]/.test(e.name) || e.name === '..' || e.name === '.') continue;
          if (e.isDirectory()) await copy(path.join(src, e.name), path.join(dst, e.name));
          else if (e.isFile()) { await fs.copyFile(path.join(src, e.name), path.join(dst, e.name)); files++; }
        }
      };
      if (existsSync(fromDir)) await copy(fromDir, tmp);
      await fs.rm(to, { recursive: true, force: true });
      if (existsSync(tmp)) await fs.rename(tmp, to);
      return { files };
    });
  }

  /** 저장 폴더의 문서 전부(meta 요약) — 문서함 목록용 */
  async list() {
    if (!existsSync(this.dir)) return [];
    const out = [];
    for (const e of await fs.readdir(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !/^o[0-9a-f]{12}$/.test(e.name)) continue;
      try { const m = this._public(await this._load(e.name)); if (!m.tutorialSession) out.push(m); } catch { /* 깨진 폴더는 건너뜀 */ }
    }
    return out.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)));
  }

  /** 문서 meta 를 차례 안에서 고친다(요청·소유자 등 바깥 층의 기록용 — 파일은 건드리지 않음). fn(meta) 의 반환값을 돌려준다 */
  update(id, fn) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      const out = await fn(meta);
      await this._save(meta);
      return out === undefined ? this._public(meta) : out;
    });
  }

  /**
   * 문서 차례 안에서 meta 와 작업 파일을 다룬다(2026-12-02 — PC 폴더 맞춤: server/local-folders.js). fn(meta, io) 의 반환값을 돌려준다.
   * io = { work(작업 파일 경로), save({quiet}?), replace(bytes, by, {check}?) — 파일 통째 바꿈(편집기 저장과 같은 단계, check 면 GenOffice 로 열어 본다) }
   */
  withDoc(id, fn) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      return fn(meta, {
        work: this._work(meta),
        save: (o) => this._save(meta, o),
        replace: (bytes, by, o) => this._replaceIn(meta, bytes, by, o),
      });
    });
  }

  /** 문서 지우기(폴더째) */
  remove(id) {
    return this._tx(id, async () => { await this._load(id); await fs.rm(this._docDir(id), { recursive: true, force: true }); });
  }

  /** 파일 하나를 GenOffice 읽기 도구로 — PPTX 는 글자 토막·넘침 폭을 보탠다(pptx-agency.mjs enrichPptxRead). 문서·dry_run 사본·첨부가 함께 쓴다 */
  async readFile(kind, tool, args, file) {
    const env = await this._mcp(kind).call(tool, { ...args, file });
    return kind === 'pptx' ? enrichPptxRead(tool, args, env, () => fs.readFile(file)) : env;
  }

  /** 읽기 도구(GenOffice 그대로) — file 은 이 문서의 작업 파일 */
  async read(id, tool, args = {}) {
    const meta = await this._load(id);
    if (!OFFICE_KINDS[meta.kind].read.includes(tool)) throw new OfficeError('TOOL', `${meta.kind} 문서에는 ${tool} 를 쓸 수 없습니다(${OFFICE_KINDS[meta.kind].read.join(', ')})`);
    if (meta.kind === TEXT_FILE_KIND && meta.ext) return { status: 'ok', summary: await this._info(meta) };   // 글 파일: GenOffice 가 확장자를 모른다
    return this._scrub(meta, await this.readFile(meta.kind, tool, args, this._work(meta)));
  }

  /**
   * [hwpx-cowork 2026-12-15] dry_run 사본 읽기(HWPX read(view=…, id=dry_run_id) 와 같은 뜻) — ops 를 작업 파일의 임시 사본에 반영해 fn({file, bytes, read(tool,args)}) 를 부르고 사본은 지운다.
   * 작업 파일·meta 는 바꾸지 않는다
   */
  async withDryCopy(id, ops, fn) {
    const meta = await this._load(id);
    const kind = OFFICE_KINDS[meta.kind];
    if (!kind.apply) throw new OfficeError('READ_ONLY', `${meta.kind} 문서는 읽기만 됩니다`);
    const tmpDir = path.join(this._docDir(meta.id), 'tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    const file = path.join(tmpDir, 'dry-' + crypto.randomUUID() + officeExt(meta));
    try {
      await this._apply(meta, this._work(meta), ops, { out: file, force: true });
      const read = async (tool, args = {}) => {
        if (!kind.read.includes(tool)) throw new OfficeError('TOOL', `${meta.kind} 문서에는 ${tool} 를 쓸 수 없습니다`);
        return this._scrub(meta, await this.readFile(meta.kind, tool, args, file));
      };
      return await fn({ file, bytes: await fs.readFile(file), read });
    } finally { await fs.rm(file, { force: true }).catch(() => {}); }
  }

  // ---------------------------------------------------------------- 제안

  /** dry_run — GenOffice 검사만(아무것도 쓰지 않음) */
  async dryRun(id, tool, ops) {
    const meta = await this._load(id);
    if (tool !== OFFICE_KINDS[meta.kind].apply) throw new OfficeError('TOOL', `${meta.kind} 문서의 편집 도구는 ${OFFICE_KINDS[meta.kind].apply || '(없음 — 읽기만)'} 입니다(받음: ${tool})`);
    const env = await this._apply(meta, this._work(meta), ops, { dry_run: true }), plan = env.detail?.plan;
    // [hwpx-cowork] 2026-12-30 fontSize 가 가리킨 것이 그래프에 없는지는 넣어 봐야 안다 — 검사에서도 버릴 사본에 해 보고 같은 알림을 준다
    if (Array.isArray(ops) && Array.isArray(plan) && ops.some((o) => isSetChart(meta.kind, o) && o.patch?.fontSize != null)) {
      const tmp = path.join(this._docDir(meta.id), 'tmp', `dry-${crypto.randomUUID()}${officeExt(meta)}`); await fs.mkdir(path.dirname(tmp), { recursive: true });
      try {
        const tried = await this._apply(meta, this._work(meta), ops, { out: tmp, force: true });
        for (const n of (tried.detail?.records || []).flatMap((r) => (r.op === 'setChart' && r.notes) || [])) if (!plan.includes(`setChart · ${n}`)) plan.push(`setChart · ${n}`);
      } finally { await fs.rm(tmp, { force: true }); }
    }
    return this._scrub(meta, env);
  }

  /**
   * AI 의 GenOffice ops 를 제안으로. 잘못된 op 는 GenOffice 의 안내 오류(GenofficeError — index·이유·suggestion)를 그대로 던진다
   * @param {{tool:string, ops:any[], reason?:string, by?:string, rid?:number|null}} o
   */
  propose(id, { tool, ops, reason = '', by = 'AI', rid = null, guard = null }) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      guard?.(meta);
      const kind = OFFICE_KINDS[meta.kind];
      if (!kind.apply) throw new OfficeError('READ_ONLY', `${meta.kind} 문서는 읽기만 됩니다(GenOffice 헤드리스에 PDF 편집 도구가 없음)`);
      if (tool !== kind.apply) throw new OfficeError('TOOL', `${meta.kind} 문서의 편집 도구는 ${kind.apply} 입니다(받음: ${tool})`);
      const sheetPack = meta.kind === 'xlsx' && !Array.isArray(ops) && hasOps(ops);
      if (!sheetPack && (!Array.isArray(ops) || !ops.length)) throw new OfficeError('EMPTY', 'ops 가 비었습니다');
      const work = this._work(meta);
      if (meta.kind === 'pptx') checkPptxOps(sheetPack ? [] : ops);
      // GenOffice 그대로 먼저 검사(원자적 — 하나라도 틀리면 아무것도 바뀌지 않음)
      const dry = await this._apply(meta, work, ops, { dry_run: true });
      const pid = meta.nextPid++;
      const p = {
        pid, rid, by, at: nowIso(), tool, ops: clone(ops), reason: String(reason || ''), status: 'pending',
        baseVersion: meta.version, plan: dry.detail?.plan || null, log: [{ at: nowIso(), by, action: 'propose' }],
      };
      const preview = this._preview(meta, pid);
      await fs.mkdir(path.dirname(preview), { recursive: true });
      let held = kind.mode === 'held' || ops.some((o) => FILE_OBJECT_OPS.has(o?.op) || (meta.kind === 'docx' && DOCX_SERVER_OPS.has(o?.op)))
        || (ops.length > 1 && !ops.every((o) => TRACKED_BODY_OPS.has(o?.op)));
      if (!held) {
        p.mode = 'tracked'; p.author = this.authorLabel(by, pid);
        await this._apply(meta, work, ops, { out: preview, force: true, track: true, author: p.author });
        p.changes = (await this._revisions(meta, preview)).filter((r) => r.author === p.author).map(({ type, text, blockIndex, kind: k }) => ({ type, kind: k, text, blockIndex }));
        if (p.changes.length) {
          await this._mutate(meta, { kind: 'propose', pid, tool, ops: clone(ops), track: true, author: p.author, by }, () => fs.rename(preview, work));
        } else {
          held = true; delete p.author; delete p.changes;
        }
      }
      if (held) {
        p.mode = 'held';
        const out = await this._apply(meta, work, ops, { out: preview, force: true });
        if (meta.kind === 'pptx') {
          const bad = await pptxBadNumbers(preview);
          if (bad) { await fs.rm(preview, { force: true }); throw new OfficeError('BAD_OUTPUT', `이 ops 로 만든 PPTX 에 잘못된 값(${bad})이 생겨 PowerPoint 가 열 수 없습니다 — op 의 숫자 칸(위치·크기·여백)을 확인해 다시 보낸다`); }
        }
        p.preview = path.basename(preview);
        if (meta.kind === 'pptx') {
          const targets = pptxTargets(ops);
          const before = await this._elementTexts(work, targets); const after = await this._elementTexts(preview);
          p.targets = targets.map((t) => {
            const key = `${t.slide}/${t.el}`;
            return { ...t, before: before.texts.get(key) ?? null, ...(before.visuals.has(key) ? { visual: before.visuals.get(key) } : {}) };
          });
          p.changes = [
            ...targets.map((t) => ({ type: 'element', slide: t.slide, el: t.el, before: before.texts.get(`${t.slide}/${t.el}`) ?? null, after: after.texts.get(`${t.slide}/${t.el}`) ?? null })),
            ...ops.filter((o) => o.op === 'replacePicture' || o.op === 'setChart').map((o) => ({
              type: o.op, text: `${o.op === 'replacePicture' ? '그림 교체' : '차트 변경'} · ${o.target.slide}/${o.target.el}`,
            })),
            ...(out.detail?.records || []).filter((r) => r.op === 'setChart' && r.notes?.length).map((r) => ({ type: 'setChart', text: `차트 변경 · ${r.notes.join(' · ')}` })),
            ...(out.detail?.records || []).filter((r) => r.op === 'applyTheme' && r.text).map((r) => ({ type: r.op, text: r.text })),
            ...(out.detail?.records || []).filter((r) => r.op === TEMPLATE_OP).map((r) => ({ type: TEMPLATE_OP, attachment: r.attachment, text: `템플릿 적용 — 레이아웃 ${r.layouts.length}개(${r.layouts.join(', ')}), 슬라이드 ${r.slides.length}장 다시 이음` })),
            ...(out.detail?.records || []).filter((r) => r.op === 'merge').map(() => ({ type: 'merge', text: mergeLine(out) })),
            ...(out.detail?.records || []).filter(r => ['agency_macro', 'insert_document', 'replace', 'replace_all', 'delete_field'].includes(r.op)).map(r => ({ type: r.op, text: r.text })),
            ...(out.detail?.records || []).filter((r) => r.op !== TEMPLATE_OP && r.op !== 'merge' && r.op !== 'applyTheme' && (r.created?.length || /^add|duplicate|delete/i.test(r.op))).map((r) => ({ type: r.op, slide: r.slide, created: r.created || [] })),
          ];
        } else if (meta.kind === 'xlsx') {
          // 칸마다 '시트!칸 = 값/식', 통합 문서 op 는 이름(카드에 보일 글)
          const pack = Array.isArray(ops) ? { ops } : ops;
          const at = (c) => `${c.sheet || pack.sheet ? `${c.sheet || pack.sheet}!` : ''}${c.cell}`;
          const { refs, positional } = xlsxTargets(ops);
          const before = await this._cellValues(work, refs);
          p.targets = refs.map((ref) => ({ ref, before: before.get(ref) ?? null }));
          p.positional = positional;
          // GenOffice 요약('wrote n cells to <사본>')은 사본 파일 이름이라 싣지 않는다 — 칸·op 줄이 없을 때만 dry-run 계획
          p.changes = [
            ...(pack.cells || []).slice(0, 50).map((c) => ({ type: 'cell', text: `${at(c)} = ${c.formula != null ? c.formula : c.value ?? ''}${c.style ? ' (서식)' : ''}` })),
            ...(pack.ops || []).slice(0, 30).map((o) => ({ type: 'op', text: o?.op === 'merge' ? mergeLine(out) : o?.op === 'edit_pivot' ? `피벗 고치기 · ${o.sheet ? `${o.sheet}!` : ''}${o.pivot}` : [o?.op, o?.sheet && `${o.sheet}!`, o?.address || o?.range || o?.start || o?.target || ''].filter(Boolean).join(' ').replace('! ', '!') })),
          ];
          if (!p.changes.length) p.changes.push({ type: 'summary', text: (dry.detail?.plan || []).join(', ') || 'workbook change' });
        } else {
          // DOCX 인데 변경 추적으로 남지 않는 op — 사본만(빨간 줄 비교 `docs compare` 는 CLI 에만 있고 MCP 도구에는 없다)
          const recs = (out.detail?.records || []).filter((r) => r && r.text);
          p.changes = recs.length && ops.some((o) => DOCX_SERVER_OPS.has(o?.op)) ? recs.map((r) => ({ type: r.op, text: r.text }))
            : ops.map((o) => ({ type: o.op, text: o.op === 'replace_image' ? `그림 교체 · ${o.picture}` : o.op === 'edit_chart' ? `차트 변경 · 문단 ${o.blockIndex}` : o.op === 'merge' ? mergeLine(out) : o.op }));
        }
      }
      meta.proposals.push(p);
      await this._save(meta);
      return clone(p);
    });
  }

  /** XLSX 칸 값 지도 'sheet!A1' → '값|식' — 시트마다 대상 칸을 감싸는 범위를 한 번 읽는다(sheet_read) */
  async _cellValues(file, refs) {
    const map = new Map();
    const bySheet = new Map();
    for (const ref of refs) {
      const i = ref.lastIndexOf('!'); const sheet = ref.slice(0, i); const pos = a1(ref.slice(i + 1));
      if (!pos) continue;
      if (!bySheet.has(sheet)) bySheet.set(sheet, []);
      bySheet.get(sheet).push({ ref, ...pos });
    }
    for (const [sheet, cells] of bySheet) {
      const c0 = Math.min(...cells.map((c) => c.col)); const c1 = Math.max(...cells.map((c) => c.col));
      const r0 = Math.min(...cells.map((c) => c.row)); const r1 = Math.max(...cells.map((c) => c.row));
      const env = await this._mcp('xlsx').call('sheet_read', { file, ...(sheet ? { sheet } : {}), range: `${colName(c0)}${r0}:${colName(c1)}${r1}` });
      const rows = env.detail?.rows || []; const formulas = env.detail?.formulas || {};
      for (const c of cells) {
        const local = `${colName(c.col)}${c.row}`;
        const v = rows[c.row - r0]?.[c.col - c0];
        map.set(c.ref, JSON.stringify([v ?? null, formulas[local] ?? null]));
      }
    }
    return map;
  }

  /** PPTX 요소 글 지도 'slide/el' → text (s_n 과 차례 둘 다 열쇠로) */
  async _elementTexts(file, targets = []) {
    const env = await this._mcp('pptx').call('slides_read', { file, full: true });
    const map = new Map();
    for (const page of env.detail?.pages || []) {
      for (const el of page.elements || []) {
        const text = el.text ?? (el.paragraphs ? JSON.stringify(el.paragraphs) : null);
        map.set(`${page.id}/${el.id}`, text); map.set(`${page.index}/${el.id}`, text);
      }
    }
    return { texts: map, visuals: targets.length ? await pptxVisualFingerprints(file, env.detail?.pages || [], targets) : new Map() };
  }

  _prop(meta, pid) {
    const p = meta.proposals.find((x) => x.pid === Number(pid));
    if (!p) throw new OfficeError('NOT_FOUND', `제안 #${pid} 이 없습니다`, 404);
    return p;
  }

  async _reapply(meta, p, by) {
    const undo = meta.steps.findLast((s) => s.kind === 'undo' && s.pid === p.pid);
    const work = this._work(meta);
    const beforeUndo = undo && this._snap(meta, undo.v - 1);
    if (!beforeUndo || !existsSync(beforeUndo)) throw new OfficeError('STALE', '다시 반영할 문서 사본이 없습니다. 현재 문서에서 새 제안을 요청해 주세요.', 409);
    if (meta.version !== undo.v) {
      const afterUndo = this._snap(meta, undo.v);
      if (!existsSync(afterUndo) || await fileDigest(afterUndo) !== await fileDigest(work)) {
        throw new OfficeError('STALE', '되돌린 뒤 문서 내용이 바뀌었습니다. 현재 문서에서 새 제안을 요청해 주세요.', 409);
      }
    }
    // 그림·차트·슬라이드 ID와 되돌리기 전에 있던 다른 사람의 편집을 그대로 복원한다.
    await this._mutate(meta, { kind: 'apply', pid: p.pid, tool: p.tool, restoresUndo: undo.v, by }, () => fs.copyFile(beforeUndo, work));
  }

  apply(id, pid, by = '사용자', expected) {
    return this._tx(id, async () => {
      const meta = await this._load(id); const p = this._prop(meta, pid);
      checkDecision(p, 'apply', expected);
      const work = this._work(meta);
      if (p.status === 'undone') {
        await this._reapply(meta, p, by);
      } else if (p.mode === 'tracked') {
        const mine = (await this._revisions(meta)).filter((r) => r.author === p.author);
        if (!mine.length) throw new OfficeError('GONE', `제안 #${p.pid} 의 변경 추적이 문서에 없습니다(편집기에서 이미 처리됨)`, 409);
        const ops = [{ op: 'accept_changes', author: p.author }];
        await this._mutate(meta, { kind: 'apply', pid: p.pid, tool: p.tool, ops, by }, () => this._apply(meta, work, ops));
      } else {
        if (meta.version !== p.baseVersion && meta.kind === 'pptx') {
          if (p.ops.some(o => o.op === 'agency_macro' && Number.isInteger(o.target?.slide)))
            throw new OfficeError('STALE', '매크로를 선택한 뒤 PPT가 바뀌었습니다. 슬라이드를 다시 선택하세요.', 409);
          // 같은 요소가 그새 바뀌었으면 STALE — 고정 ID 라 대상이 밀리지는 않는다
          const targets = p.targets || [];
          const now = await this._elementTexts(work, targets);
          // 이전 버전의 대기 제안은 반영 전 스냅샷에서 같은 개체의 지문을 읽는다.
          const legacy = targets.filter((t) => t.visual == null && (now.visuals.has(`${t.slide}/${t.el}`) || t.before == null));
          const prior = legacy.length ? await this._elementTexts(this._snap(meta, p.baseVersion), legacy) : null;
          const moved = targets.filter((t) => {
            const key = `${t.slide}/${t.el}`;
            return (now.texts.get(key) ?? null) !== t.before || now.visuals.get(key) !== (t.visual ?? prior?.visuals.get(key));
          });
          if (moved.length) throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 같은 요소가 바뀌었습니다: ${moved.map((t) => `${t.slide}/${t.el}`).join(', ')}`, 409, { moved });
        }
        if (meta.version !== p.baseVersion && meta.kind === 'xlsx') {
          if (p.positional) throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 통합 문서가 바뀌었습니다(범위·행열·서식 op 는 칸이 밀렸을 수 있음) — AI 에게 다시 맡기세요`, 409);
          const now = await this._cellValues(work, (p.targets || []).map((t) => t.ref));
          const moved = (p.targets || []).filter((t) => (now.get(t.ref) ?? null) !== t.before);
          if (moved.length) throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 같은 칸이 바뀌었습니다: ${moved.map((t) => t.ref.replace(/^!/, '')).join(', ')}`, 409, { moved });
        }
        if (meta.version !== p.baseVersion && meta.kind === 'docx' && !p.ops.every(docxAnchorless)) {
          throw new OfficeError('STALE', `제안 #${p.pid} 을 만든 뒤 문서가 바뀌었습니다(위치 기준 op) — AI 에게 다시 맡기세요`, 409);
        }
        const preview = this._preview(meta, p.pid);
        const ready = meta.version === p.baseVersion && p.preview && existsSync(preview);
        if (!ready) await this._apply(meta, work, p.ops, { dry_run: true });
        await this._mutate(meta, { kind: 'apply', pid: p.pid, tool: p.tool, ops: clone(p.ops), by },
          () => ready ? fs.copyFile(preview, work) : this._apply(meta, work, p.ops));
      }
      p.status = 'applied'; p.appliedVersion = meta.version; p.appliedAt = nowIso();
      (p.log ||= []).push({ at: nowIso(), by, action: 'apply' });
      await this._dropPreview(meta, p);
      await this._save(meta);
      return clone(p);
    });
  }

  reject(id, pid, by = '사용자', expected) {
    return this._tx(id, async () => {
      const meta = await this._load(id); const p = this._prop(meta, pid);
      checkDecision(p, 'reject', expected);
      if (p.status === 'pending' && p.mode === 'tracked') {
        const mine = (await this._revisions(meta)).filter((r) => r.author === p.author);
        if (mine.length) {
          const ops = [{ op: 'reject_changes', author: p.author }];
          await this._mutate(meta, { kind: 'reject', pid: p.pid, tool: p.tool, ops, by }, () => this._apply(meta, this._work(meta), ops));
        }
      }
      p.status = 'rejected'; (p.log ||= []).push({ at: nowIso(), by, action: 'reject' });
      await this._dropPreview(meta, p);
      await this._save(meta);
      return clone(p);
    });
  }

  async _dropPreview(meta, p) {
    if (p.preview) await fs.rm(path.join(this._docDir(meta.id), 'preview', p.preview), { force: true });
    delete p.preview;
  }

  undo(id, pid, by = '사용자', expected) {
    return this._tx(id, async () => {
      const meta = await this._load(id); const p = this._prop(meta, pid);
      checkDecision(p, 'undo', expected);
      const at = meta.steps.findLastIndex((s) => s.kind === 'apply' && s.pid === p.pid);
      if (at < 0) throw new OfficeError('STATE', `제안 #${p.pid} 의 반영 기록이 없습니다`, 409);
      const later = stepsAfterApply(meta, at);
      const barrier = later.find((s) => s.kind === 'save' || s.kind === 'undo' || s.kind === 'create' || s.restoresUndo);
      if (barrier) throw new OfficeError('STALE', `반영 뒤 ${barrier.kind === 'save' ? '편집기에서 파일을 저장해' : '다른 되돌리기가 있어'} 되돌릴 수 없습니다`, 409);
      if (meta.kind === 'docx') {
        const pos = later.find(docxPositional);
        if (pos) throw new OfficeError('STALE', `반영 뒤 문단 위치를 기준으로 한 단계(${pos.kind}${pos.pid ? ` #${pos.pid}` : ''})가 있어 되돌릴 수 없습니다 — 그것을 먼저 되돌리거나 거절하세요`, 409);
      } else if (meta.kind === 'xlsx') {
        const me = xlsxTargets(p.ops); const mine = new Set(me.refs);
        const withOps = later.filter((s) => hasOps(s.ops));
        const pos = withOps.find((s) => xlsxTargets(s.ops).positional);
        if (pos || (me.positional && withOps.length)) {
          const s0 = pos || withOps[0];
          throw new OfficeError('STALE', `반영 뒤 ${pos ? '범위·행열·서식 op 가 든' : '다른'} 단계(${s0.kind}${s0.pid ? ` #${s0.pid}` : ''})가 있어 되돌릴 수 없습니다 — 그것을 먼저 되돌리세요`, 409);
        }
        const clash = withOps.find((s) => xlsxTargets(s.ops).refs.some((r) => mine.has(r)));
        if (clash) throw new OfficeError('STALE', `반영 뒤 같은 칸을 고친 단계(${clash.kind}${clash.pid ? ` #${clash.pid}` : ''})가 있어 되돌릴 수 없습니다`, 409);
      } else {
        const mine = new Set(pptxTargets(p.ops).map((t) => `${t.slide}/${t.el}`));
        const clash = later.find((s) => pptxTargets(s.ops).some((t) => mine.has(`${t.slide}/${t.el}`)));
        if (clash) throw new OfficeError('STALE', `반영 뒤 같은 요소를 고친 단계(${clash.kind}${clash.pid ? ` #${clash.pid}` : ''})가 있어 되돌릴 수 없습니다`, 409);
      }
      const work = this._work(meta);
      const tmp = path.join(this._docDir(meta.id), 'tmp', `undo${officeExt(meta)}`);
      await fs.mkdir(path.dirname(tmp), { recursive: true });
      await fs.copyFile(path.join(this._docDir(meta.id), 'snap', meta.steps[at].snap), tmp);
      try {
        if (p.mode === 'tracked' && !meta.steps[at].restoresUndo) await this._apply(meta, tmp, [{ op: 'reject_changes', author: p.author }]);
        for (const s of later) {
          if (!hasOps(s.ops)) continue;
          await this._apply(meta, tmp, s.ops, s.track ? { track: true, author: s.author } : {});
        }
      } catch (e) {
        await fs.rm(tmp, { force: true });
        throw new OfficeError('STALE', `뒤 단계를 다시 적용하지 못해 되돌리지 않았습니다: ${e.message}`, 409, e.envelope);
      }
      await this._mutate(meta, { kind: 'undo', pid: p.pid, by }, () => fs.copyFile(tmp, work));
      await fs.rm(tmp, { force: true });
      p.status = 'undone'; (p.log ||= []).push({ at: nowIso(), by, action: 'undo' });
      await this._save(meta);
      return clone(p);
    });
  }

  /**
   * 메모 op 만 든 묶음을 바로 적용(제안이 아님 — HWPX 의 AI 메모처럼). DOCX add_comment·reply_comment·resolve_comment, PPTX addComment.
   * 그 밖의 op 가 섞여 있으면 거절(호출하는 쪽이 commentOnly 로 먼저 가린다)
   */
  applyComments(id, { tool, ops, by = 'AI', rid = null, guard = null }) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      guard?.(meta);
      if (tool !== OFFICE_KINDS[meta.kind].apply || !commentOnly(meta.kind, ops)) throw new OfficeError('NOT_COMMENTS', '메모 op 만 바로 적용합니다');
      await this._apply(meta, this._work(meta), ops, { dry_run: true });
      await this._mutate(meta, { kind: 'memo', tool, ops: clone(ops), by }, () => this._apply(meta, this._work(meta), ops));
      const request = (meta.requests || []).find((r) => r.rid === rid);
      for (const o of ops) {
        const memo = { mid: meta.memos.length + 1, at: nowIso(), by, where: o.blockIndex != null ? { blockIndex: o.blockIndex } : o.target || {}, comment: String(o.comment || o.text || '') };
        meta.memos.push(memo);
        if (request) (request.comments ||= []).push({ mid: memo.mid, at: memo.at, by });
      }
      await this._save(meta);
      return { version: meta.version, memos: ops.length };
    });
  }

  // ---------------------------------------------------------------- 메모·편집기 저장

  /**
   * 메모 = Word 메모(add_comment) · PowerPoint 쪽 메모(addComment). 제안이 아니라 바로 남긴다(우리 메모와 같음)
   * @param {{at:object, comment:string, by?:string}} o  docx at = {blockIndex, text?, occurrence?} · pptx at = {slide}
   */
  memo(id, { at = {}, comment, by = '사용자' }) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      if (!String(comment || '').trim()) throw new OfficeError('EMPTY', '메모 글이 없습니다');
      let ops;
      if (meta.kind === 'docx') ops = [{ op: 'add_comment', blockIndex: Number(at.blockIndex ?? 0), ...(at.text ? { text: at.text } : {}), ...(at.occurrence != null ? { occurrence: at.occurrence } : {}), comment: String(comment), author: by }];
      else if (meta.kind === 'pptx') ops = [{ op: 'addComment', target: { slide: at.slide ?? 0 }, text: String(comment), author: by }];
      else throw new OfficeError('READ_ONLY', 'PDF 메모는 아직 없습니다(GenOffice 헤드리스에 PDF 주석 도구가 없음)');
      await this._mutate(meta, { kind: 'memo', tool: OFFICE_KINDS[meta.kind].apply, ops, by }, () => this._apply(meta, this._work(meta), ops));
      const m = { mid: meta.memos.length + 1, at: nowIso(), by, where: at, comment: String(comment) };
      meta.memos.push(m);
      await this._save(meta);
      return m;
    });
  }

  /**
   * 사람이 편집기에서 저장한 파일로 바꾼다(GenOffice 편집기 → 서버). 변경 추적 제안이 그새 편집기에서 처리됐으면 'settled'
   */
  /**
   * 편집기 저장 = 파일 통째 바꿈. baseVersion 을 주면(편집기가 연 판) 그새 다른 곳(반영·되돌리기·다른 사람 저장)에서 판이 올랐을 때
   * 덮어쓰지 않고 CONFLICT(409) — 남이 반영한 고침을 옛 화면의 저장이 지우지 않게(2026-11-30).
   */
  replaceFile(id, bytes, by = '사용자', { baseVersion } = {}) {
    return this._tx(id, async () => {
      const meta = await this._load(id);
      await this._replaceIn(meta, bytes, by, { baseVersion });
      await this._save(meta);
      return this._public(meta);
    });
  }

  /**
   * (차례 안) 파일 통째 바꿈 — 저장은 부르는 쪽이. check(2026-12-02 — PC 파일을 밖에서 고친 것을 들일 때): GenOffice 로 열어 보고 못 열면
   * 던진다(작업 파일은 그 전으로 — _mutate). 쓰다 만 파일(Word 가 저장하는 중)을 문서로 들이지 않게
   */
  async _replaceIn(meta, bytes, by, { baseVersion, check = false } = {}) {
    if (baseVersion != null && Number(baseVersion) !== meta.version) {
      throw new OfficeError('CONFLICT', `다른 곳에서 문서가 바뀌어(판 ${baseVersion} → ${meta.version}) 저장하지 않았습니다 — 편집기의 고침은 그대로 있습니다`, 409, { version: meta.version, baseVersion: Number(baseVersion) });
    }
    await this._mutate(meta, { kind: 'save', by }, async () => {
      await fs.writeFile(this._work(meta), bytes);
      // [hwpx-cowork] 2026-12-30 편집기에서 발표자 노트를 처음 적으면 노트 마스터가 슬라이드 마스터와 같은 테마를 가리켜 PowerPoint 가 파일을 열지 못한다 — AI 적용 길(_apply)과 같은 고침.
      // 고칠 것이 있을 때만 다시 쓴다(노트 없는 파일·이미 바른 파일은 받은 바이트 그대로)
      if (meta.kind === 'pptx') await fixPptxSharedThemes(this._work(meta)).catch(() => 0);
      if (check) meta.summary = await this._info(meta, bytes);
    });
    if (meta.kind === 'docx') {
      const authors = new Set((await this._revisions(meta)).map((r) => r.author));
      for (const p of meta.proposals) {
        if (p.status === 'pending' && p.mode === 'tracked' && !authors.has(p.author)) {
          p.status = 'settled'; p.log.push({ at: nowIso(), by, action: 'settled', detail: '편집기에서 변경 추적을 처리함' });
        }
      }
    }
  }
}
