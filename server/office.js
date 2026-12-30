// [hwpx-cowork] DOCX·PPTX·XLSX 문서(GenOffice 엔진) — 문서함·권한·AI 요청·제안을 HWPX 문서와 같은 뜻으로 (2026-11-30, 시험 기능)
//
// 설계 docs/GENOFFICE_INTEGRATION_2026-11-30.md. HWPX 의 service.js 를 고치지 않고 따로 둔다:
//  - 파일·제안·되돌리기 = integrations/genoffice/office-store.mjs(<dataDir>/office/<id>/), 편집은 GenOffice 엔진(종류마다 따로 띄운 프로세스)
//  - 권한 = HWPX 문서와 같은 문서함 규칙(service.library.docPerms — meta 의 space·spaceOwner·folderId·createdBy·access)
//  - AI 요청 = meta.requests(pending → working → done/failed, 시도 번호·맡은 시간 — HWPX 요청과 같은 뜻)
//  - AI MCP = 종류마다 따로인 MCP 서버(/mcp/docx·/mcp/pptx·/mcp/xlsx — server/office-mcp.js, HWPX v3 와 같은 네 도구 task·read·edit·finish,
//    op 는 GenOffice 그대로). HWPX 의 /mcp 에는 싣지 않는다(2026-12-01 사용자 결정 — 섞지 않는다). PDF·MD·HTML 은 AI 요청 없음
//  - 켜기 = config.office.enabled(기본 끔) + GenOffice CLI 번들이 있을 때. 꺼져 있으면 라우트·MCP 가 없는 것처럼 군다
import path from 'node:path';
import JSZip from 'jszip';
import crypto from 'node:crypto';
import { existsSync, readFileSync, promises as fsp } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { askQuestion, questionReceipt, recordAnswer, answeredQuestions, saveQuestionUsage } from './request-question.js';
import { OfficeStore, OfficeError, OFFICE_KINDS, officeKindOf, commentOnly, officeAiOn, officeReviewActions, officeExt, textFileExt } from '../integrations/genoffice/office-store.mjs';
import { readOfficeObjects } from '../integrations/genoffice/office-objects.mjs';
import { createChat } from './chat.js';
import { readPptxSkill } from './pptx-skill-format.js';
import { readDocxSkill } from './docx-skill-format.js';
// [hwpx-cowork 2026-12-18] 기관 서식이 있는 office 종류(PPT 12-15 · Word 12-18 — 요청 내용·첨부 읽기 갈래가 같다)
export const AGENCY_KINDS = new Set(['pptx', 'docx']);
/** 기관 서식 skill 묶음 바이트 → { kind, bundle } (PPT·Word 가 아니면 오류) */
export async function readOfficeSkill(bytes) {
  const pptx = await readPptxSkill(bytes, { optional: true });
  if (pptx) return { kind: 'pptx', bundle: pptx };
  const docx = await readDocxSkill(bytes, { optional: true });
  if (docx) return { kind: 'docx', bundle: docx };
  throw new Error('PPT·Word 기관 서식 skill 묶음이 아닙니다');
}
/** resource('pptx/example-2.pptx'·'docx/example-2.docx'·'2'·빈 값) → 예시 번호 */
const exampleNo = (kind, res) => (/^\d+$/.test(res) ? Number(res) : Number(new RegExp(`(?:^|example-)(\\d+)(?:\\.${kind})?$`).exec(res)?.[1]));
import { agencySkillOn } from './agency-flag.js';
import { GenofficeMcp, genofficeAvailable } from '../integrations/genoffice/runtime.mjs';
import { callOfficeTool } from '../integrations/genoffice/ai-tools.mjs';
import { ServiceError } from './service.js';
import { normAcl } from './library.js';
import { Attachments } from './attachments.js';
import { imageForModel } from './image-convert.js';
import { traceOfficeRequestEnd } from './telemetry.js';
import { fileSource, fetchSourceFile, webFetchOn, WEB_FETCH_OFF, withSourceUrl } from './work-files.js';
import { quote, someOf } from '../engine/errors.js';
import { FACTS, normFacts } from './fill-places.js';
import { inspectUpload, GuardError, GUARD_LIMITS } from './upload-guard.js';
import { attachMaxBytes, sizeText, guardLimitsFor } from './upload-limits.js';   // [2026-12-11] 첨부 한 파일 최대(관리자 [기능 설정]) — HWPX 첨부와 같은 값   // [2026-12-11] 들어오는 파일 검사(문서 서비스가 없는 시험 받침에서도)
import { downloadWorkFile } from './work-file-download.js';
import { cleanSource, withSource } from './provider-error.js';   // 2026-12-29 AI 회사가 보낸 오류 원문
import { createOfficeExamples, officeExampleDoc, officeExampleFields, officeTutorialView } from './tutorial-office.js';   // 2026-12-29 튜토리얼 연습 문서 — 요청은 늘 예시 답변

export const OFFICE_EXTS = Object.values(OFFICE_KINDS).flatMap((k) => [k.ext, ...(k.alt || [])]);
/** AI MCP 가 있는 종류(종류마다 따로인 MCP 서버·GenOffice 프로세스 — server/office-mcp.js) */
export const OFFICE_AI_KINDS = ['docx', 'pptx', 'xlsx'];
/** office 요청을 맡는 실행기 종류(server/worker.js 의 officeCapable 과 일치 — v3 MCP CLI 실행기 및 v3 API 실행기) */
export const OFFICE_RUN_KINDS = ['codex', 'claude-code', 'gemini-cli', 'antigravity', 'api'];
/** 첨부 한 번 읽기 기본 글자 수(read(view='attachment') — HWPX 처럼 길면 next_from 으로 이어 읽는다) */
const ATTACH_READ_CHARS = 40000;
/** 요청 모드 — 대화 모드와 같다(server/chat.js CHAT_MODES): 질문 = 쓰기 없음, 편집 = 제안, 검토 = 메모만 */
const MODES = ['ask', 'edit', 'review'];
// [hwpx-cowork] 2026-12-21 실시간 알림의 갈래(_broadcast 의 action → what). 받은 탭은 갈래와 상관없이 문서를 다시 읽지만, 시험·관측에 쓴다
const OFFICE_WHAT = Object.freeze({ proposal: 'proposals', request: 'requests', saved: 'version', memo: 'memos', attachment: 'attachments', created: 'meta', deleted: 'meta', renamed: 'meta', access: 'meta', local: 'meta', meta: 'meta' });
/** 저장 뒤 알림을 모으는 시간(ms) — 같은 동작의 자세한 알림이 이 안에 나가면 거둔다 */
const SAVED_NOTE_MS = 60;

/**
 * 요청 대상 = 요청할 때 편집기에서 고른 곳(2026-12-03 — 사용자 지시 '선택 범위를 요청 대상으로'). 웹이 GenOffice 화면의
 * 제어 손잡이(__genofficeControl {cmd:'selection'})로 읽어 보낸다. 대화 탭은 { scope, ref, text, office:{…} } 꼴로, AI 작업 창은 같은 꼴로 보낸다.
 * 종류별로 받는 칸만 남기고 검사한다(그 밖 칸·이상한 값은 BAD_TARGET). 없거나 scope 'document' 면 null(문서 전체)
 *  - docx: blocks [첫, 끝] = docs_read 의 0부터 블록 번호, text = 고른 글(2000자까지)
 *  - pptx: slide = 0부터 슬라이드 차례(편집기 기준), elements = 고른 요소 id(e_*)
 *  - xlsx: sheet = 시트 이름, range = A1 범위(B2 · B2:D5)
 */
export function normalizeTarget(kind, t) {
  if (t == null || typeof t !== 'object' || t.scope === 'document') return null;
  const o = t.office && typeof t.office === 'object' ? t.office : t;
  const bad = (why) => { throw new ServiceError('BAD_TARGET', `요청 대상이 올바르지 않습니다: ${why}`, 400); };
  const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
  if (kind === 'docx') {
    const b = Array.isArray(o.blocks) ? o.blocks.map(int) : null;
    if (!b || b.length !== 2 || b.includes(null) || b[0] > b[1]) bad(`blocks 는 [첫 블록, 끝 블록] 번호여야 합니다(받은 값 ${quote(JSON.stringify(o.blocks ?? null), 40)})`);
    const text = clip(String(o.text ?? t.text ?? '').replace(/\r\n?/g, '\n'), 2000);
    return { scope: 'selection', blocks: b, ...(text.trim() ? { text } : {}), label: b[0] === b[1] ? `블록 ${b[0]}` : `블록 ${b[0]}–${b[1]}` };
  }
  if (kind === 'pptx') {
    const slide = int(o.slide);
    if (slide == null) bad(`slide 는 0부터 슬라이드 차례여야 합니다(받은 값 ${quote(JSON.stringify(o.slide ?? null), 30)})`);
    const els = Array.isArray(o.elements) ? o.elements.map(String) : [];
    if (els.length > 50) bad(`elements 는 50개까지입니다(받은 ${els.length}개)`);
    const badEl = els.findIndex((e) => !/^e_[A-Za-z0-9_-]{1,40}$/.test(e));
    if (badEl >= 0) bad(`elements 는 e_ 로 시작하는 요소 id 여야 합니다(elements[${badEl}] ${quote(els[badEl], 40)})`);
    return { scope: 'selection', slide, elements: [...new Set(els)], label: `슬라이드 ${slide + 1}${els.length ? ` · 요소 ${els.length === 1 ? els[0] : `${els.length}개`}` : ''}` };
  }
  if (kind === 'xlsx') {
    const sheet = String(o.sheet ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    const range = String(o.range ?? '').replace(/\$/g, '').trim().toUpperCase();
    if (!sheet || sheet.length > 120) bad(`sheet 는 시트 이름이어야 합니다(받은 값 ${sheet ? `${sheet.length}자` : '없음'})`);
    if (!/^[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?$/.test(range)) bad(`range 는 B2 나 B2:D5 꼴이어야 합니다(받은 값 ${quote(range, 30)})`);
    return { scope: 'selection', sheet, range, label: `${/^[A-Za-z_][A-Za-z0-9_.]*$/.test(sheet) ? sheet : `'${sheet.replace(/'/g, "''")}'`}!${range}` };
  }
  return null;
}

/** 모델에게 보일 대상(task 응답의 target) — 고른 곳이면 그 자리와 뜻을 함께 */
function targetBrief(t) {
  if (!t) return { scope: '문서 전체' };
  const note = '요청할 때 사용자가 편집기에서 고른 곳이다 — 지시가 가리키는 곳(이것·여기·고른 글)이 이곳이고, 지시가 따로 말하지 않으면 이곳만 고친다';
  if (t.blocks) return dropEmpty({ scope: '고른 곳', blocks: t.blocks, text: t.text || null, note });
  if (t.slide != null) return dropEmpty({ scope: '고른 곳', slide_index: t.slide, elements: t.elements?.length ? t.elements : null, note });
  if (t.range) return { scope: '고른 곳', sheet: t.sheet, range: t.range, note };
  return { scope: '문서 전체' };
}

/** AI 새 파일 만들기(agentCreateFile)가 받는 칸 — GenOffice create_* 의 내용 칸만(경로 칸 from·spec_dir·outline·out·render 는 받지 않는다) */
const CREATE_ARGS = { docx: ['markdown', 'html'], xlsx: ['data', 'header', 'decimal'], pptx: ['ops', 'spec', 'audit'] };
const CREATE_SOURCE = { docx: ['markdown', 'html'], xlsx: ['data'], pptx: ['ops', 'spec'] };

/** 켜졌는가: 설정 + GenOffice CLI 번들 */
export function officeEnabled(cfg) {
  return cfg?.office?.enabled === true && genofficeAvailable();
}

const nowIso = () => new Date().toISOString();
const resultIds = (meta, rid) => (meta.attachments || []).filter((a) => a.result && a.rid === rid).map((a) => a.aid);
const clip = (s, n) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
/** 문서 제목(이름 바꾸기·새 문서): 제어 문자·파일 이름에 못 쓰는 글자를 고르고, 끝의 확장자는 떼고, 100자까지 */
const officeTitle = (title, ext = '') => String(title ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim()
  .replace(ext ? new RegExp(`\\${ext}$`, 'i') : /$^/, '').trim().replace(/^[\s\S]*$/, (t) => [...t].slice(0, 100).join('')).trim();

// ── 새 문서(2026-12-01 — 문서함 [새 문서로 시작]에서 한글 말고도 고르기) ──
// 빈 DOCX·PPTX·XLSX 는 GenOffice 앱이 '새 문서'에 쓰는 생성기 그대로(integrations/genoffice/electron-host/build.mjs blank → dist/blank.cjs).
// DOCX 선택지는 Docs 앱의 blankDocxBytes 와 같게 하되 UI 언어 = 한국어(defaultEastAsiaFontFor('ko') = Malgun Gothic), 종이 = A4(우리 사용자 지역)
const BLANK_BUNDLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'integrations', 'genoffice', 'electron-host', 'dist', 'blank.cjs');
let blankMod = null;
const blankBuilders = () => (blankMod ||= createRequire(import.meta.url)(BLANK_BUNDLE));
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
/** 빈 PPTX 에 문서 속성(제목·만든 때)을 넣는다 — GenOffice 생성기의 파일에는 docProps 가 없다(2026-12-30 클라우드 실험). 만든 이는 비워 둔다(파일이 밖으로 나간다) */
async function withPptxProps(bytes, title) {
  const zip = await JSZip.loadAsync(bytes); if (zip.file('docProps/core.xml')) return bytes;
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z'); const types = await zip.file('[Content_Types].xml').async('string'); const rels = await zip.file('_rels/.rels').async('string');
  zip.file('docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escHtml(title || '')}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${at}</dcterms:modified></cp:coreProperties>`, { createFolders: false });
  zip.file('[Content_Types].xml', types.replace('</Types>', '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'));
  zip.file('_rels/.rels', rels.replace('</Relationships>', '<Relationship Id="rIdCoreProps" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
/**
 * [hwpx-cowork] 2026-12-30 빈 PPTX 에 제목·본문 자리와 기본 레이아웃 다섯(제목 슬라이드·제목 및 내용·구역 머리글·콘텐츠 2개·제목만)을 넣는다 — PowerPoint 새 문서와 같은 자리·크기.
 * GenOffice 생성기의 파일에는 빈 레이아웃 하나뿐이라 AI 가 제목을 글상자로 넣었고, 그 제목은 PowerPoint 의 개요 보기·화면 읽기에 나오지 않는다. 첫 장과 0번 레이아웃은 그대로 'Blank' 다. 자리마다 좌표를 적는다 — GenOffice 의 레이아웃 읽기(layout.ts parseLayoutPlaceholders)는 좌표가 없는 자리를 버린다.
 * 개체 이름은 영어로 적는다 — '날짜 개체 틀' 같은 이름이면 기관 서식 학습이 분류 이름('날짜')을 예시에 있는 글자로 보고 가린다(server/pptx-agency.js mask 검사)
 */
async function withPptxLayouts(bytes) {
  const zip = await JSZip.loadAsync(bytes); const M = 'ppt/slideMasters/slideMaster1.xml', RELS = 'ppt/slideMasters/_rels/slideMaster1.xml.rels', TYPES = '[Content_Types].xml'; const read = (f) => zip.file(f)?.async('string');
  let master = await read(M), rels = await read(RELS), types = await read(TYPES); if (!master || !rels || !types || /<p:ph\b/.test(master) || zip.file('ppt/slideLayouts/slideLayout2.xml') || !master.includes('<p:titleStyle/><p:bodyStyle/>')) return bytes;   // 생성기가 바뀌었으면 그대로
  const sp = (id, name, ph, box, text, { body = '', style = '' } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${ph}/></p:nvPr></p:nvSpPr><p:spPr>${box ? `<a:xfrm><a:off x="${box[0]}" y="${box[1]}"/><a:ext cx="${box[2]}" cy="${box[3]}"/></a:xfrm>` : ''}${body && box ? '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' : ''}</p:spPr><p:txBody>${body || '<a:bodyPr/>'}${style ? `<a:lstStyle>${style}</a:lstStyle>` : '<a:lstStyle/>'}${text}</p:txBody></p:sp>`;
  const p = (t, lvl = 0) => `<a:p>${lvl ? `<a:pPr lvl="${lvl}"/>` : ''}<a:r><a:rPr lang="ko-KR"/><a:t>${t}</a:t></a:r></a:p>`; const inset = (anchor) => `<a:bodyPr vert="horz" lIns="91440" tIns="45720" rIns="91440" bIns="45720" rtlCol="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr>`;
  const TITLE_TEXT = p('마스터 제목 스타일 편집'), BODY_TEXT = ['마스터 텍스트 스타일 편집', '둘째 수준', '셋째 수준', '넷째 수준', '다섯째 수준'].map((t, i) => p(t, i)).join(''), one = p('마스터 텍스트 스타일 편집');
  const foot = (from, box) => [['Date Placeholder', 'dt', 838200, 2743200, 'l', '<a:p><a:endParaRPr lang="ko-KR"/></a:p>'], ['Footer Placeholder', 'ftr', 4038600, 4114800, 'ctr', '<a:p><a:endParaRPr lang="ko-KR"/></a:p>'], ['Slide Number Placeholder', 'sldNum', 8610600, 2743200, 'r', '<a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="ko-KR"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="ko-KR"/></a:p>']]
    .map(([name, type, x, cx, algn, text], i) => sp(from + i, name, `type="${type}" sz="${type === 'dt' ? 'half' : 'quarter'}" idx="${box ? i + 2 : i + 10}"`, box ? [x, 6356350, cx, 365125] : null, text, box ? { body: inset('ctr'), style: `<a:lvl1pPr algn="${algn}"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr>` } : {})).join('');
  const TITLE_BOX = [838200, 365125, 10515600, 1325563], BODY_BOX = [838200, 1825625, 10515600, 4351338];
  const face = (kind) => `<a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+${kind}-lt"/><a:ea typeface="+${kind}-ea"/><a:cs typeface="+${kind}-cs"/>`;
  const level = (n, size) => `<a:lvl${n}pPr marL="${228600 + (n - 1) * 457200}" indent="-228600" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPts val="${n === 1 ? 1000 : 500}"/></a:spcBef><a:buFont typeface="Arial" panose="020B0604020202020204" pitchFamily="34" charset="0"/><a:buChar char="•"/><a:defRPr sz="${size}" kern="1200">${face('mn')}</a:defRPr></a:lvl${n}pPr>`;
  const styles = `<p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/><a:defRPr sz="4400" kern="1200">${face('mj')}</a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle>${[2800, 2400, 2000, 1800, 1800, 1800, 1800, 1800, 1800].map((s, i) => level(i + 1, s)).join('')}</p:bodyStyle>`;
  const plain = (size, algn = '') => `<a:lvl1pPr marL="0" indent="0"${algn}><a:buNone/><a:defRPr sz="${size}"/></a:lvl1pPr>`; const head = sp(2, 'Title 1', 'type="title"', TITLE_BOX, TITLE_TEXT);
  const layouts = [
    ['Title Slide', 'title', sp(2, 'Title 1', 'type="ctrTitle"', [1524000, 1122363, 9144000, 2387600], TITLE_TEXT, { body: '<a:bodyPr anchor="b"/>', style: '<a:lvl1pPr algn="ctr"><a:defRPr sz="6000"/></a:lvl1pPr>' }) + sp(3, 'Subtitle 2', 'type="subTitle" idx="1"', [1524000, 3602038, 9144000, 1655762], p('클릭하여 마스터 부제목 스타일 편집'), { style: plain(2400, ' algn="ctr"') })],
    ['Title and Content', 'obj', head + sp(3, 'Content Placeholder 2', 'idx="1"', BODY_BOX, BODY_TEXT)],
    ['Section Header', 'secHead', sp(2, 'Title 1', 'type="title"', [831850, 1709738, 10515600, 2852737], TITLE_TEXT, { body: '<a:bodyPr anchor="b"/>', style: '<a:lvl1pPr><a:defRPr sz="6000"/></a:lvl1pPr>' }) + sp(3, 'Text Placeholder 2', 'type="body" idx="1"', [831850, 4589463, 10515600, 1500187], one, { style: plain(2400) })],
    ['Two Content', 'twoObj', head + sp(3, 'Content Placeholder 2', 'sz="half" idx="1"', [838200, 1825625, 5181600, 4351338], BODY_TEXT) + sp(4, 'Content Placeholder 3', 'sz="half" idx="2"', [6172200, 1825625, 5181600, 4351338], BODY_TEXT)],
    ['Title Only', 'titleOnly', head],
  ];
  const layout1 = await read('ppt/slideLayouts/slideLayout1.xml'), rels1 = await read('ppt/slideLayouts/_rels/slideLayout1.xml.rels'); let ids = '';
  for (const [i, [name, type, shapes]] of layouts.entries()) {
    const no = i + 2; const made = layout1.replace('type="blank"', `type="${type}" preserve="1"`).replace('<p:cSld name="Blank">', `<p:cSld name="${name}">`).replace('</p:spTree>', () => `${shapes}${foot(20)}</p:spTree>`); if (made.length < layout1.length + shapes.length) return bytes;
    zip.file(`ppt/slideLayouts/slideLayout${no}.xml`, made); zip.file(`ppt/slideLayouts/_rels/slideLayout${no}.xml.rels`, rels1);
    rels = rels.replace('</Relationships>', `<Relationship Id="rId${no + 8}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout${no}.xml"/></Relationships>`); ids += `<p:sldLayoutId id="${2147483648 + no}" r:id="rId${no + 8}"/>`;
    types = types.replace('</Types>', `<Override PartName="/ppt/slideLayouts/slideLayout${no}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/></Types>`);
  }
  master = master.replace('</p:spTree>', () => `${sp(2, 'Title Placeholder 1', 'type="title"', TITLE_BOX, TITLE_TEXT, { body: inset('ctr') })}${sp(3, 'Text Placeholder 2', 'type="body" idx="1"', BODY_BOX, BODY_TEXT, { body: inset('t') })}${foot(4, true)}</p:spTree>`)
    .replace('</p:sldLayoutIdLst>', `${ids}</p:sldLayoutIdLst>`).replace('<p:titleStyle/><p:bodyStyle/>', () => styles);
  zip.file(M, master); zip.file(RELS, rels); zip.file(TYPES, types); return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
/** 새로 만들 수 있는 종류 → 빈 파일 바이트(PDF 는 만들지 않는다 — GenOffice PDF 는 열린 PDF 에 메모·서명을 더하는 편집기) */
export const OFFICE_BLANK = {
  docx: async () => Buffer.from(await blankBuilders().buildBlankDocx({ eastAsiaFont: 'Malgun Gothic', lang: 'en-US', paperSize: 'A4', wordDefaults: true })),
  pptx: async (title) => withPptxProps(await withPptxLayouts(Buffer.from(await blankBuilders().createBlankPptx())), title),
  xlsx: async () => Buffer.from(await blankBuilders().blankXlsxBuffer('Sheet1')),
  md: async () => Buffer.from('\n', 'utf8'),
  html: async (title) => Buffer.from(`<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n<title>${escHtml(title)}</title>\n</head>\n<body>\n<p></p>\n</body>\n</html>\n`, 'utf8'),
};
/** 빈 DOCX·PPTX·XLSX 생성기 묶음이 있는가(없으면 그 셋은 새로 만들 수 없다 — md·html 은 늘 된다) */
export const officeBlankAvailable = (kind) => (['md', 'html'].includes(kind) ? true : !!OFFICE_BLANK[kind] && existsSync(BLANK_BUNDLE));

/** OfficeError·GenOffice 오류 → ServiceError(라우트의 오류 꼴) */
function asServiceError(e) {
  if (e instanceof ServiceError) return e;
  if (e instanceof OfficeError) return new ServiceError(e.code, e.message, e.status || 400, e.detail ? { detail: e.detail } : null);
  if (e?.name === 'GenofficeError') return new ServiceError(e.code || 'GENOFFICE', e.message, 422, e.envelope ? { genoffice: e.envelope } : null);
  return e;
}

export class OfficeService {
  /**
   * @param {import('./service.js').Service} service  HWPX 서비스(문서함 권한·작성자 이름·사용자 목록만 빌린다)
   * @param {{broadcast:Function}|null} hub
   * @param {object} cfg
   */
  constructor(service, hub, cfg) {
    this.service = service; this.hub = hub; this.cfg = cfg;
    this._store = null;
    // 웹 파일 받기(saveResultFile — 2026-12-09). 서버 지키기(내부·사설 주소 막기·크기 상한)는 이 함수 안에 있다. 시험은 바꿔 끼운다(네트워크 없이)
    this.download = downloadWorkFile;
  }

  get enabled() { return officeEnabled(this.cfg); }
  // [hwpx-cowork] 2026-12-05 글 파일(.py 등 임의 확장자)을 Markdown 편집기의 텍스트 모드로 연다 — config.office.textFiles(기본 끔, Android 앱이 켠다)
  // 환경 변수 HWPX_COWORK_TEXT_FILES=1 은 Android 앱 관리 프로세스(deploy/android/host/host.mjs)가 준다. config 에 false 면 끈다
  get textFiles() {
    const v = this.cfg.office?.textFiles;
    return this.enabled && (v === true || (v !== false && process.env.HWPX_COWORK_TEXT_FILES === '1'));
  }

  get store() {
    if (!this._store) {
      const dir = path.join(this.cfg.dataDir, 'office');
      // 도구 정의는 GenOffice 의 compact 꼴(op 마다의 스키마 대신 배열 — GenOffice 가 '문맥이 작은 클라이언트용'으로 둔 것, 1.1만 자 ↔ 4.8만 자).
      // op 꼴은 AI 가 필요할 때 guide 로 읽는다(2026-11-30 '필요할 때 읽기' 규칙). config.office.compactSchemas:false 면 전체 꼴
      const compactSchemas = this.cfg.office?.compactSchemas !== false;
      const mcp = new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(dir, '.genoffice'), compactSchemas });
      // 종류마다 따로 띄운 GenOffice(서로 기다리지 않게 — 2026-12-01 실측: 한 프로세스면 docx 무거운 읽기 동안 pptx 읽기가 7.4초 기다림).
      // 처음 쓸 때 뜬다(GenofficeMcp.start). 공용 mcp 는 도구 목록·guide·PDF·MD·HTML 의 info
      const runtimes = Object.fromEntries(OFFICE_AI_KINDS.map((k) => [k, new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(dir, `.genoffice-${k}`), compactSchemas })]));
      this._store = new OfficeStore({ dir, mcp, runtimes });
      // PC 폴더 문서(2026-12-02 — server/local-folders.js): 저장할 때마다 판이 PC 파일에 쓴 판과 다르면 그 파일에 다시 쓴다(반영·되돌리기·편집기 저장 모두)
      // [hwpx-cowork] 2026-12-21 같은 자리에서 실시간 알림도(_savedNote — 알림이 실패해도 PC 파일 맞춤은 그대로)
      this._store.afterSave = (meta) => { try { this._savedNote(meta); } catch { /* 알림만 */ } return this.service.local?.officeSaved?.(meta); };
    }
    return this._store;
  }

  /** PC 폴더 연결(개인용 앱 — config.local.enabled 일 때만 service.local 이 있다) */
  get local() { return this.service.local || null; }
  /** 목록에 싣는 문서인가: PC 폴더 문서는 연결이 살아 있고 파일이 제자리에 있을 때만(HWPX service._listed 와 같은 뜻) */
  _listed(meta) { return !meta?.local || !this.local || this.local.visible(meta); }

  async close() { if (this.mcpEndpoints) await this.mcpEndpoints.close(); if (this.apps) await this.apps.close(); if (this._store) await this._store.close(); }

  /** 첨부 저장(문서 폴더 안 attachments/ — HWPX 문서 첨부와 같은 server/attachments.js: 원본 + 뽑은 글) */
  get attach() {
    if (!this._attach) this._attach = new Attachments({ docDir: (id) => this.store._docDir(id), cfg: this.cfg });
    return this._attach;
  }

  /**
   * office 문서의 대화 — server/chat.js 를 그대로 쓴다(고치지 않음). chat 이 부르는 서비스 함수(hub·_metaView·canEdit·_reqView·addAttachment·
   * createRequest·cancelRequest·retryRequest)를 office 쪽으로 잇는 어댑터를 넘긴다. 대화 파일·skill·내 설정·조직 설정은 HWPX 대화와 같은 곳(<dataDir>/chat —
   * 대화 파일은 문서 ID 해시로 갈려 섞이지 않는다)
   */
  get chat() {
    if (!this._chat) this._chat = createChat({ config: this.cfg, service: this.chatFacade() });
    return this._chat;
  }

  /** chat.js 가 읽는 문서 꼴로: 요청 지시 = instruction, 대상 = 문서 전체, 첨부 = office 문서 첨부(2026-12-01 — 그 전 없음), 결과 파일 없음 */
  adaptMeta(m) {
    if (!m) return null;
    return {
      ...m, attachments: (m.attachments || []).map((a) => ({ ...a })),
      requests: (m.requests || []).map((r) => ({ ...r, instruction: r.text || '', target: r.target ? { scope: 'selection', ref: r.target.label, text: r.target.text || '' } : { scope: 'document' }, attachments: (r.attachments || []).map((a) => a.aid), comments: r.comments || [], resultAttachments: resultIds(m, r.rid), label: null })),
    };
  }

  chatFacade() {
    const self = this;
    return {
      get hub() { return self.hub; },
      get aiSessions() { return self.service?.aiSessions; },
      _metaView(docId) { return /^o[0-9a-f]{12}$/.test(String(docId)) && self.enabled ? self.adaptMeta(self.store.peekMeta(docId)) : null; },
      canEdit(user, meta) { return !!meta && self.perms(user, meta).includes('edit'); },
      _reqView(meta, r, user) { return { instructionHidden: !self._canSeeInstruction(user, r) }; },
      // 대화의 skill 묶음(.skill)·첨부도 office 문서 첨부로(2026-12-01 — 그 전 NO_ATTACH)
      addAttachment(docId, attachment, user) { return self.addAttachment(user, docId, attachment); },
      async createRequest(docId, body, user, { chat = null } = {}) {
        const r = await self.createRequest(user, docId, { text: body?.instruction || '', mode: chat?.mode || 'edit', chat, attachments: body?.attachments || [], runSettings: body?.options?.runSettings || null, target: body?.target || null, facts: body?.options?.facts ?? null });
        return r.example ? { request: r, route: 'example', queued: false } : { request: r, route: 'queue', queued: true };
      },
      cancelRequest(docId, rid, user) { return self.cancelRequest(user, docId, rid); },
      retryRequest(docId, rid, user) { return self.retryRequest(user, docId, rid); },
    };
  }

  /**
   * 앞 대화 읽기(AI 가 필요할 때 — office MCP 의 read(view='chat', id=요청 번호), HWPX v3 와 같은 꼴이라 이어 읽기 안내 글도 그대로).
   * 그 요청의 지시를 볼 수 있는 사람(요청한 사람의 실행기·관리자)만
   */
  readChat(user, agent, { doc, rid, cursor = null }) {
    return this._run(async () => {
      await this._meta(user, doc);
      const meta = this.adaptMeta(this.store.peekMeta(doc));
      const r = (meta?.requests || []).find((q) => q.rid === Number(rid));
      if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      if (!this._canSeeInstruction(user, r)) throw new ServiceError('FORBIDDEN', '그 요청의 대화를 읽을 수 없습니다', 403);
      const h = this.chat.readHistory(meta, r, user, { cursor });
      if (!h) return { text: '이 요청은 대화에서 온 것이 아닙니다', earlier: 0, more: false };
      return h;
    });
  }

  /** office MCP 가 부를 때마다 보는 문서 종류·첨부 목록(읽기 권한) — 제안·요청 전체를 꾸리는 view() 보다 가볍게 */
  docInfo(user, id) {
    return this._run(async () => {
      const meta = await this._meta(user, id);
      return { id: meta.id, kind: meta.kind, title: meta.title, attachments: (meta.attachments || []).map((a) => this._attView(a)) };
    });
  }

  async pptxSkillAid(user, id, rid) {
    const meta = await this._meta(user, id);
    const r = (meta.requests || []).find(row => row.rid === Number(rid));
    if (r && Object.hasOwn(r, 'pptxContext') && !this._canSeeInstruction(user, r)) return null;
    // [hwpx-cowork 2026-12-15] 지금 이 문서에 지정된 skill 이 먼저(같은 요청의 앞 호출이 skill_assign 한 것도 — 요청을 만들 때 적어 둔 aid 는 그때 지정이 없으면 null), 없으면 요청 때 것
    return (await this.chat.assignedSkillAid(id, user)) || r?.pptxContext?.aid || null;
  }

  /** [2026-12-29] 튜토리얼 연습 문서의 예시 답변(server/tutorial-office.js) — 그 문서의 요청은 실행기·서버 AI 로 가지 않는다 */
  get examples() { return (this._examples ||= createOfficeExamples(this)); }

  _assertOn() {
    if (!this.enabled) throw new ServiceError('OFFICE_OFF', 'DOCX·PPTX·PDF 문서 기능이 꺼져 있습니다(config.office.enabled)', 404);
  }

  async _run(fn) {
    this._assertOn();
    try { return await fn(); } catch (e) { throw asServiceError(e); }
  }

  perms(user, meta) { return this.service.library.docPerms(user, meta); }

  async _meta(user, id, perm = 'read') {
    // PC 폴더의 아직 열지 않은 office 파일은 그 id 로 처음 부를 때 등록하고, 등록된 PC 폴더 문서는 PC 파일이 밖에서 바뀌었는지 먼저 본다(2026-12-02 — HWPX local.ensure 와 같은 뜻)
    if (this.local?.ensureOffice) await this.local.ensureOffice(id, user);
    let meta;
    try { meta = await this.store.get(id); } catch (e) { if (e instanceof OfficeError && e.status === 404) throw new ServiceError('NO_DOC', `문서가 없습니다: ${clip(id, 64)}`, 404); throw e; }
    const perms = this.perms(user, meta);
    // 볼 수 없는 문서는 없는 것처럼(HWPX 의 assertDocRead 와 같음)
    if (!perms.includes('read')) throw new ServiceError('NO_DOC', `문서가 없습니다: ${clip(id, 64)}`, 404);
    if (perm !== 'read' && !perms.includes(perm)) throw new ServiceError('FORBIDDEN', perm === 'delete' ? '이 문서를 지울 권한이 없습니다' : '이 문서를 고칠 권한이 없습니다', 403);
    return meta;
  }

  /** 화면·API 에 내보내는 꼴 — 제안의 ops 는 싣지 않는다(크다), 서버 경로 없음 */
  view(meta, user) {
    const perms = this.perms(user, meta);
    return {
      id: meta.id, kind: meta.kind, title: meta.title, name: meta.name, version: meta.version, summary: meta.summary || '',
      ...(meta.ext && meta.kind === 'md' ? { ext: meta.ext } : {}),
      createdAt: meta.createdAt, updatedAt: meta.updatedAt || meta.createdAt, createdBy: meta.createdBy || meta.by || null,
      space: meta.space || 'public', spaceOwner: meta.spaceOwner || null, folderId: meta.folderId || null,
      perms,
      // 이 문서만 따로 정한 접근 목록(HWPX 요약과 같은 꼴 — 목록은 '관리' 권한이 있을 때만)
      access: meta.access?.acl ? (perms.includes('manage') ? { custom: true, acl: meta.access.acl.map((e) => ({ name: e.name, perms: [...e.perms] })) } : { custom: true }) : { custom: false },
      editable: !!OFFICE_KINDS[meta.kind]?.apply,
      ...officeTutorialView(meta),   // [2026-12-29] 튜토리얼 연습 문서의 칸(HWPX 요약과 같은 이름) — 보통 문서에는 없다
      // AI 요청을 받는 종류인가(Markdown·HTML 은 GenOffice AI 도구가 없어 받지 않는다 — office-store OFFICE_KINDS)
      ai: officeAiOn(meta.kind),
      // PC 폴더 문서(2026-12-02 — HWPX 요약의 local 과 같은 꼴: { state, path?(주인·관리자만), syncedAt })
      ...(meta.local && this.local ? { local: this.local.docView(meta, user) } : {}),
      proposals: (meta.proposals || []).map((p) => ({
        pid: p.pid, rid: p.rid ?? null, by: p.by, at: p.at, tool: p.tool, mode: p.mode, reason: p.reason || '', status: p.status,
        actions: perms.includes('edit') ? officeReviewActions(p.status) : [],
        author: p.author || null, changes: p.changes || [], appliedAt: p.appliedAt || null, log: p.log || [],
      })),
      // 남의 요청 지시는 관리자·요청한 사람만 본다(HWPX _reqView 의 instructionHidden 과 같은 규칙) — AI 답(aiSummary)은 공유
      requests: (meta.requests || []).map((r) => {
        const { claim, pptxContext, docContext, agencySaveHash, errorSource, ...rest } = r;
        if (errorSource && r.status === 'failed' && this._canSeeInstruction(user, r)) rest.error = withSource(r.error, errorSource);   // 2026-12-29 AI 회사가 보낸 원문은 요청한 사람·관리자에게만(server/provider-error.js)
        rest.resultAttachments = resultIds(meta, r.rid);
        return this._canSeeInstruction(user, r) ? { ...rest, textHidden: false } : { ...rest, text: null, textHidden: true, clarifications: undefined, attachments: [], options: undefined, target: rest.target ? { ...rest.target, text: undefined } : undefined };
      }),
      memos: meta.memos || [],
      // 첨부(요청에 붙이는 자료 — 문서를 볼 수 있는 사람이 본다, HWPX 첨부함과 같음)
      attachments: (meta.attachments || []).map((a) => this._attView(a)),
    };
  }

  // ---------------------------------------------------------------- 첨부(2026-12-01 — HWPX 문서의 첨부와 같은 뜻: AI 요청에 붙이는 자료)

  _attView(a) {
    return { aid: a.aid, name: a.name, size: a.size, kind: a.kind, mime: a.mime, by: a.by || null, at: a.at || null,
      text: a.text ? { chars: a.text.chars, truncated: !!a.text.truncated } : null, ...(a.error ? { error: a.error } : {}),
      ...(a.result ? { result: true, rid: a.rid ?? null } : {}) };
  }

  _attOf(meta, aid) {
    const a = (meta.attachments || []).find((x) => x.aid === String(aid));
    // [hwpx-cowork] 2026-12-11 오류 자리 — 있는 첨부 id(이름)를 함께
    if (!a) { const have = (meta.attachments || []).map((x) => `${x.aid}(${clip(x.name, 30)})`); throw new ServiceError('NO_ATTACHMENT', `첨부가 없습니다: ${clip(aid, 40)} — 이 문서의 첨부: ${have.length ? someOf(have, 8) : '없음'}`, 404); }
    return a;
  }

  /** [2026-12-11] 들어오는 파일 검사 — 문서 서비스의 것(디스크 하한 포함, server/service.js _guardUpload)을 쓰고, 없으면(시험 받침) 같은 검사만 */
  async _guardUpload(name, bytes, opts = {}) {
    if (typeof this.service?._guardUpload === 'function') return this.service._guardUpload(name, bytes, opts);
    try { return await inspectUpload(name, bytes, { limits: guardLimitsFor(this.cfg, GUARD_LIMITS), ...opts }); }
    catch (e) { if (e instanceof GuardError) throw new ServiceError(e.code, e.message, e.status); throw e; }
  }

  /** 첨부 올리기 — 문서를 볼 수 있으면(HWPX 첨부와 같음 — 질문 요청에도 붙인다). 크기·개수 한도도 HWPX 설정(config.attachments) 그대로 */
  addAttachment(user, id, { name, bytes, skillArchiveSha }) {
    return this._run(async () => {
      if (!bytes?.length) throw new ServiceError('EMPTY', '빈 파일입니다');
      const max = attachMaxBytes(this.cfg);
      if (bytes.length > max) throw new ServiceError('TOO_LARGE', `파일이 너무 큽니다(한 파일 최대 ${sizeText(max)})`, 413);
      name = (await this._guardUpload(String(name || 'file'), bytes))?.name || name;   // [2026-12-11] 종류·내용 꼴·묶음 한도·디스크(server/upload-guard.js) · [2026-12-14] 실제 문서 종류로 바꾼 이름
      await this._meta(user, id, 'read');
      const aid = await this.store.update(id, (m) => {
        m.attachments = m.attachments || [];
        if (m.attachments.length >= (this.cfg.attachments?.maxPerDoc || 100)) throw new ServiceError('TOO_MANY', '첨부는 문서당 100개까지입니다', 409);
        m.nextAid = (m.nextAid || 0) + 1;
        return `a${m.nextAid}`;
      });
      const entry = await this.attach.save(id, aid, String(name || 'file'), bytes);   // 글 뽑기는 차례 밖에서
      entry.by = user.name; entry.at = nowIso();
      if (skillArchiveSha) entry.skillArchiveSha = skillArchiveSha;
      await this.store.update(id, (m) => { m.attachments = [...(m.attachments || []), entry]; return null; });
      this._broadcast(id, { action: 'attachment', aid, by: user.name });
      return this._attView(entry);
    });
  }

  /**
   * 실행기 결과 파일 올리기(2026-12-02 — HWPX 의 upload_result_file 과 같은 뜻: POST /api/office/:id/requests/:rid/files).
   * 맡은 요청·시도·실행기 세션이 맞을 때만(_working). 이 문서 첨부로 저장하고(by = AI 이름, rid, result) — 그 aid 를 op 의 'attachment:<aid>' 로 쓴다.
   * 같은 시도에 같은 내용·이름이면 있던 첨부를 돌려준다(되풀이 호출로 첨부가 쌓이지 않게)
   */
  agentUpload(user, agent, { doc, rid, name, bytes, source = null }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      const { by, r } = await this._working(user, agent, doc, rid, { session, attempt });
      if (!bytes?.length) throw new ServiceError('EMPTY', '빈 파일입니다');
      const max = attachMaxBytes(this.cfg);
      if (bytes.length > max) throw new ServiceError('TOO_LARGE', `파일이 너무 큽니다(한 파일 최대 ${sizeText(max)})`, 413);
      name = (await this._guardUpload(String(name || 'file'), bytes))?.name || name;   // [2026-12-11] 종류·내용 꼴·묶음 한도·디스크(server/upload-guard.js) · [2026-12-14] 실제 문서 종류로 바꾼 이름
      const sha = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
      const attemptNo = Number(r.attempt) || 1;
      // 같은 내용이 동시에 두 번 오면 하나만 저장한다(검사와 저장 사이가 갈라져 있어 — 같은 열쇠는 처리 중인 것을 기다려 그 결과를 쓴다)
      const key = `${doc}|${rid}|${attemptNo}|${sha}|${String(name || 'file')}`;
      this._uploadsInFlight ||= new Map();
      const pending = this._uploadsInFlight.get(key);
      if (pending) return { ...(await pending), reused: true };
      const guard = meta => this._workingRequest(meta, rid, user, session, attemptNo);
      const job = this._agentUploadSave({ doc, rid, name, bytes, by, attemptNo, sha, guard, source });
      this._uploadsInFlight.set(key, job);
      try { return await job; } finally { this._uploadsInFlight.delete(key); }
    });
  }

  /**
   * 웹 파일 받기(office MCP save_result_file — 2026-12-09 사용자 지시: 웹 검색·웹 파일 첨부는 모든 AI 경로에서. HWPX save_result_file(server/work-files.js save)과 같은 뜻).
   * url = 공개 http·https 파일 주소(2026-12-11 부터 실행기가 그 PC 에서 받는다 — 서버에 닿은 url 은 WEB_FETCH_OFF, 관리자 opt-in 만 서버가 받음) 또는 file = ChatGPT 파일 참조.
   * rid 가 있으면 맡은 요청·시도·세션 확인 뒤 그 요청의 결과 첨부(agentUpload — 같은 시도에 같은 주소면 받지 않고 있던 것), 없으면 문서 첨부(읽기 권한 — 사람이 직접 시킨 일).
   * 받기는 차례(_run) 밖에서 — 느린 웹 받기 동안 이 서버의 다른 office 일을 막지 않는다. 받은 aid 는 op 의 파일 칸 'attachment:<aid>'·read 에 쓴다
   */
  async saveResultFile(user, agent, { doc, rid = null, url = null, file = null, fileName = null }, { session = null, attempt = null } = {}) {
    const src = fileSource({ url, file }, this.cfg);
    if (src.web && !webFetchOn(this.cfg)) throw new ServiceError('WEB_FETCH_OFF', WEB_FETCH_OFF, 403);   // [2026-12-11] 서버는 웹 주소에 닿지 않는다(server/work-files.js)
    const use = (aid) => `op 의 파일 칸에 'attachment:${aid}'(그림 넣기·applyTemplate 등) — 글은 read(view='attachment', id='${aid}'), DOCX·PPTX·XLSX·PDF 의 꼴은 read(view=…, attachment='${aid}')`;
    const done = (saved) => ({ ...saved, ...(src.web ? { source_url: src.source } : {}), use: use(saved.aid) });
    if (rid != null) {
      const { meta, r } = await this._run(() => this._working(user, agent, doc, rid, { session, attempt }));
      const attemptNo = Number(r.attempt) || 1;
      const same = (meta.attachments || []).find((a) => a.result && a.rid === Number(rid) && a.attempt === attemptNo && a.source === src.sourceFileId);
      if (same) return { ...done(this._attView(same)), duplicate: true };
    } else await this._run(() => this._meta(user, doc, 'read'));
    const got = await fetchSourceFile(src, { file, fileName, maxBytes: attachMaxBytes(this.cfg), download: this.download });
    if (got.page) return got.page;   // [2026-12-10] 파일이 아닌 페이지 — 첨부 링크 후보(저장 없음, work-files.js 와 같게)
    let saved;
    try {
      saved = rid != null
        ? await this.agentUpload(user, agent, { doc, rid, name: got.name, bytes: got.bytes, source: src.sourceFileId }, { session, attempt })
        : await this.addAttachment(user, doc, { name: got.name, bytes: got.bytes });
    } catch (e) { throw withSourceUrl(e, got); }   // [2026-12-11] 오류 자리 — 내용 꼴로 거절되면 받은 주소를(work-files.js 와 같게)
    return { ...done(saved), ...(got.fetchedUrl ? { fetched_url: got.fetchedUrl } : {}) };   // [2026-12-09] 404 라 다른 꼴 주소로 받았을 때(work-files.js 와 같게)
  }

  /**
   * AI 가 새 파일을 만든다(2026-12-03 — 사용자 지시 'create_* 를 AI 에'): GenOffice create_docx·create_xlsx·create_pptx 그대로 → 이 요청의 결과 파일(첨부).
   * 이 문서는 바꾸지 않고, 문서함에는 사람이 결과 파일의 [열기]로 올린다(AI 가 문서함에 문서를 만들지 않는다). 편집 요청에서만.
   * 받는 칸은 종류별 내용 칸만(서버 경로를 주는 from·spec_dir·outline·out 은 받지 않는다), 그림 등 파일 칸은 'attachment:<첨부 id>'
   */
  async agentCreateFile(user, agent, { doc, rid, format, name, args = {} }, { session = null, attempt = null } = {}) {
    const fmt = String(format || '').toLowerCase();
    const allow = CREATE_ARGS[fmt];
    if (!allow) throw new ServiceError('BAD_FORMAT', `format 은 docx·xlsx·pptx 가운데 하나입니다(받은 값 ${quote(format, 20)})`, 400);
    const w = await this._run(() => this._working(user, agent, doc, rid, { session, attempt }));
    if (w.r.mode === 'ask') throw new ServiceError('ASK_MODE', '질문 요청에서는 파일을 만들지 않습니다 — 답만 finish 의 summary 로 남기세요', 409);
    if (w.r.mode === 'review') throw new ServiceError('REVIEW_MODE', '검토 요청에서는 메모만 남깁니다 — 파일을 만들지 않습니다', 409);
    const given = Object.fromEntries(Object.entries(args && typeof args === 'object' ? args : {}).filter(([k, v]) => allow.includes(k) && v != null));
    const need = CREATE_SOURCE[fmt];
    if (need.filter((k) => given[k] != null).length !== 1) {
      // [2026-12-11] 오류 자리 — 받은 내용 칸과(둘 이상이면 무엇이 겹쳤는지) 이 종류가 받지 않아 버린 칸을 함께
      const gotKeys = need.filter((k) => given[k] != null); const dropped = Object.keys(args && typeof args === 'object' ? args : {}).filter((k) => !allow.includes(k));
      throw new ServiceError('BAD_ARGS', `${fmt} 파일은 ${need.join('·')} 가운데 하나로 내용을 준다(받은 내용 칸: ${gotKeys.length ? gotKeys.join('·') : '없음'}${dropped.length ? ` · ${fmt} 가 받지 않는 칸: ${someOf(dropped, 6)}` : ''})`, 400);
    }
    const title = officeTitle(name, `.${fmt}`) || '새 문서';
    const meta = await this.store._load(doc);
    // markdown·html 안의 그림: GenOffice 는 office 저장 폴더에서 돌아 상대 경로로 다른 문서 파일까지 읽는다 → 그림 자리는 data:·http(s)·'attachment:<첨부 id>'(그림 첨부 → data:)만
    for (const k of ['markdown', 'html']) if (typeof given[k] === 'string') given[k] = this._createInlineImages(meta, given[k], k);
    const payload = this.store._resolveAttachments(meta, given);
    const tmp = path.join(this.store._docDir(doc), 'tmp', `create-${crypto.randomBytes(6).toString('hex')}.${fmt}`);
    let env; let bytes;
    try {
      await fsp.mkdir(path.dirname(tmp), { recursive: true });
      try { env = await this.store._mcp(fmt).call(`create_${fmt}`, { ...payload, out: tmp, force: true }); }
      catch (e) { throw new ServiceError(e.code && /^[A-Z_]+$/.test(e.code) ? e.code : 'CREATE_FAILED', clip(String(e.message || e).replace(/[A-Za-z]:[\\/][^\s"']+/g, '<경로>'), 600), 400); }
      bytes = await fsp.readFile(tmp);
    } finally { await fsp.rm(tmp, { force: true }); }
    const saved = await this.agentUpload(user, agent, { doc, rid, name: `${title}.${fmt}`, bytes }, { session, attempt });
    const audit = fmt === 'pptx' && env?.detail?.audit ? env.detail.audit : null;
    return { ...saved, created: `${title}.${fmt}`, ...(audit ? { audit } : {}), note: '결과 파일로 남겼다 — 사람이 내려받거나 [열기]로 문서함에 올린다' };
  }

  /** create_file 의 markdown·html 그림 자리 — 'attachment:<id>' 는 그 그림 첨부의 data: 로 바꾸고, 그 밖의 파일 경로는 거절한다 */
  _createInlineImages(meta, src, kind) {
    const swapped = src.replace(/attachment:([A-Za-z0-9_-]{1,64})/g, (_, aid) => {
      const { entry, file } = this.store._attachmentFile(meta, aid);
      const mime = /^image\//.test(entry.mime || '') ? entry.mime : ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' })[path.extname(file).toLowerCase()];
      if (entry.kind !== 'image' || !mime) throw new ServiceError('BAD_ATTACHMENT', `첨부 ${aid}(${clip(entry.name, 60)}) 는 그림이 아닙니다`, 400);
      return `data:${mime};base64,${readFileSync(file).toString('base64')}`;
    });
    const refs = kind === 'markdown'
      ? [...swapped.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g), ...swapped.matchAll(/^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm), ...swapped.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?([^"'\s>]+)/gi)]
      : [...swapped.matchAll(/\b(?:src|xlink:href|poster|data)\s*=\s*["']?([^"'\s>]+)/gi), ...swapped.matchAll(/url\(\s*["']?([^"')\s]+)/gi)];
    const bad = refs.map((m) => m[1]).find((u) => !/^(?:https?:|data:|#|mailto:)/i.test(u));
    if (bad) throw new ServiceError('BAD_PATH', `${kind} 의 그림·파일 자리(${clip(bad, 80)})에 서버 경로를 쓸 수 없습니다 — 그림은 'attachment:<첨부 id>'·data:·http(s) 주소로`, 400);
    return swapped;
  }

  async _agentUploadSave({ doc, rid, name, bytes, by, attemptNo, sha, guard, source = null }) {
    {
      const meta0 = await this.store.get(doc);
      guard(meta0);
      const same = (meta0.attachments || []).find((a) => a.result && a.rid === Number(rid) && a.attempt === attemptNo && a.sha === sha && a.name === String(name || 'file'));
      if (same) return { ...this._attView(same), reused: true, use: `op 의 파일 칸에 'attachment:${same.aid}'` };
      const aid = await this.store.update(doc, (m) => {
        guard(m);
        m.attachments = m.attachments || [];
        if (m.attachments.length >= (this.cfg.attachments?.maxPerDoc || 100)) throw new ServiceError('TOO_MANY', '첨부는 문서당 100개까지입니다', 409);
        m.nextAid = (m.nextAid || 0) + 1;
        return `a${m.nextAid}`;
      });
      const entry = await this.attach.save(doc, aid, String(name || 'file'), bytes);
      // source = 웹 파일 받기의 받은 곳 열쇠(saveResultFile — 같은 시도에 같은 주소는 다시 받지 않는다)
      Object.assign(entry, { by, at: nowIso(), result: true, rid: Number(rid), attempt: attemptNo, sha, ...(source ? { source } : {}) });
      try {
        await this.store.update(doc, m => {
          guard(m);
          m.attachments = [...(m.attachments || []), entry];
        });
      } catch (e) {
        this.attach.remove(doc, entry);
        throw e;
      }
      this._broadcast(doc, { action: 'attachment', aid, by, rid: Number(rid) });
      return { ...this._attView(entry), use: `op 의 파일 칸에 'attachment:${aid}'` };
    }
  }

  /** 첨부 원본(받기) — 문서를 볼 수 있으면 */
  attachmentFile(user, id, aid) {
    return this._run(async () => {
      const meta = await this._meta(user, id, 'read');
      const entry = this._attOf(meta, aid);
      let bytes; try { bytes = this.attach.bytes(id, entry); } catch (e) { if (e?.code === 'ATTACH_TOO_BIG') throw new ServiceError(e.code, e.message, 413); throw new ServiceError('NO_FILE', '첨부 파일이 없습니다', 404); }
      return { entry, bytes };
    });
  }

  /** [2026-12-11] 첨부 내려받기 자리 — 라우트가 파일에서 흘려 보낸다(큰 첨부를 메모리에 올리지 않는다) */
  attachmentPath(user, id, aid) {
    return this._run(async () => {
      const meta = await this._meta(user, id, 'read');
      const entry = this._attOf(meta, aid);
      return { entry, file: this.attach.filePath(id, entry) };
    });
  }

  /** 첨부 지우기 — 올린 사람·문서 관리 권한(HWPX deleteAttachment 와 같은 뜻). 그 첨부를 붙인 요청에는 '지워짐'으로 남는다 */
  deleteAttachment(user, id, aid) {
    return this._run(async () => {
      const meta = await this._meta(user, id, 'read');
      const entry = this._attOf(meta, aid);
      if (entry.by !== user.name && !this.perms(user, meta).includes('manage') && user.role !== 'admin') throw new ServiceError('FORBIDDEN', '올린 사람·문서 관리자만 첨부를 지울 수 있습니다', 403);
      await this.store.update(id, (m) => {
        m.attachments = (m.attachments || []).filter((a) => a.aid !== entry.aid);
        for (const r of m.requests || []) for (const a of r.attachments || []) if (a.aid === entry.aid) a.deleted = true;
        return null;
      });
      this.attach.remove(id, entry);
      this._broadcast(id, { action: 'attachment', aid: entry.aid, removed: true, by: user.name });
      return { ok: true };
    });
  }

  /**
   * AI 가 첨부를 읽는다(read(view='attachment', id=aid) — HWPX read(view='attachment') 와 같은 뜻: 문서를 볼 수 있으면 그 문서의 첨부).
   * 그림은 그림 그대로, 그 밖은 뽑은 글(from·max_chars 로 나눠 — 남으면 next_from)
   */
  readAttachment(user, { doc, aid, from = 0, max_chars = ATTACH_READ_CHARS } = {}) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const entry = this._attOf(meta, aid);
      if (entry.kind === 'image') {
        let bytes; try { bytes = this.attach.bytes(doc, entry); } catch (e) { if (e?.code === 'ATTACH_TOO_BIG') throw new ServiceError(e.code, e.message, 413); throw new ServiceError('NO_FILE', '첨부 파일이 없습니다', 404); }
        const image = imageForModel(bytes, entry.mime);
        if (!image) throw new ServiceError('BAD_IMAGE', '이 그림 형식은 미리 볼 수 없습니다.', 400);
        return { image: { data: image.bytes.toString('base64'), mimeType: image.mime }, aid: entry.aid, name: entry.name };
      }
      const full = await this.attach.fullText(doc, entry);
      if (full.text == null) return { aid: entry.aid, name: entry.name, kind: entry.kind, text: null, error: full.error || entry.error || '이 첨부에서 글을 뽑지 못했습니다' };
      const start = Math.max(0, Math.trunc(Number(from) || 0));
      const next = Math.min(full.text.length, start + Math.max(1, Math.min(200000, Number(max_chars) || ATTACH_READ_CHARS)));
      return { aid: entry.aid, name: entry.name, kind: entry.kind, text: full.text.slice(start, next), from: start, next_from: next < full.text.length ? next : null, chars: full.text.length,
        ...(full.sheets ? { sheets: full.sheets } : {}) };
    });
  }

  /**
   * 첨부를 문서로 읽는다(2026-12-02 — read(view=…, attachment=aid)): 첨부가 DOCX·PPTX·XLSX·PDF 면 그 종류의 GenOffice 읽기 도구를 그 파일에 그대로 부른다.
   * 뽑은 글(readAttachment)로는 PPTX 의 테마·마스터·레이아웃·자리·서식을 볼 수 없어 '원본처럼 고쳐 줘'를 못 했다. 결과의 서버 경로는 첨부 이름으로 바꾼다
   * @param {{doc:string, aid:string, tool:string, args?:object}} o tool = slides_read·slides_audit·docs_read·docs_check·sheet_read·sheet_check·pdf_read·info
   */
  readAttachmentDoc(user, { doc, aid, tool, args = {}, resource = null }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const entry = this._attOf(meta, aid);
      // [hwpx-cowork 2026-12-15] PPT 기관 서식 skill 묶음(.skill) 첨부는 그 안의 예시 PPTX(resource — 빼면 pptx/example-1.pptx)를 읽는다(HWPX 의
      // .skill 첨부 보기 = 묶음 안 예시 문서와 같은 뜻). 실제 평가: 세 기관 모두 read(view='slides', attachment=<.skill>) 가 NOT_OFFICE 라 묶음을 내려받아 스크립트로 풀었다
      const skill = /\.skill$/i.test(entry.name || '');
      let skillOf = null;
      if (skill) { try { skillOf = await readOfficeSkill(this.attach.bytes(doc, entry)); } catch (e) { throw new ServiceError('NOT_OFFICE', `첨부 ${entry.aid}(${clip(entry.name, 60)}) 는 PPT·Word 기관 서식 skill 묶음이 아닙니다(${clip(e?.message || e, 80)}) — read(view='attachment', id='${entry.aid}') 로 글을 읽는다`, 400); } }
      const kind = skill ? skillOf.kind : officeKindOf(entry.name);
      const allowed = kind ? [...(OFFICE_KINDS[kind].read || [])] : [];
      if (!allowed.length) throw new ServiceError('NOT_OFFICE', `첨부 ${entry.aid}(${clip(entry.name, 60)}) 는 DOCX·PPTX·XLSX·PDF 가 아닙니다 — read(view='attachment', id='${entry.aid}') 로 글을 읽는다`, 400);
      if (!allowed.includes(tool)) throw new ServiceError('BAD_VIEW', `첨부 ${entry.aid} 는 ${kind.toUpperCase()} 라 이 보기(${clip(tool, 30)})를 쓸 수 없습니다(쓸 수 있는 도구: ${allowed.join(', ')})`, 400);
      let file, tmp = null, shown = entry.name;
      if (skill) {
        const bundle = skillOf.bundle;
        const res = resource == null || resource === '' ? `${kind}/example-1.${kind}` : String(resource);
        const no = exampleNo(kind, res);
        let bytes; try { bytes = await bundle.example(no); } catch { throw new ServiceError('NO_RESOURCE', `skill 묶음 ${entry.aid} 에 예시 ${clip(res, 40)} 가 없습니다(예시 ${bundle.manifest.examples.length}개 — ${kind}/example-1.${kind}…)`, 400); }
        tmp = path.join(this.store.dir, 'tmp', `skill-${crypto.randomBytes(6).toString('hex')}.${kind}`);
        await fsp.mkdir(path.dirname(tmp), { recursive: true });
        await fsp.writeFile(tmp, bytes);
        file = tmp; shown = `${entry.name} 안 ${kind}/example-${no}.${kind}`;
      } else {
        try { file = this.attach.filePath(doc, entry); } catch { file = null; }
        if (!file || !existsSync(file)) throw new ServiceError('NO_FILE', '첨부 파일이 없습니다', 404);
      }
      let env;
      try { env = await this.store.readFile(kind, tool, args, file); }
      finally { if (tmp) await fsp.rm(tmp, { force: true }).catch(() => {}); }
      // GenOffice 결과의 서버 경로 → 첨부 이름(서버 폴더를 AI 에 보이지 않는다 — office-store _scrub 과 같은 셈)
      const pat = (p) => new RegExp(p.split(/[\\/]+/).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]+'), 'gi');
      const fileRe = pat(file); const rootRe = pat(this.store.dir);
      const baseName = tmp ? path.basename(tmp) : null;   // 묶음 예시를 푼 임시 파일 이름(GenOffice 요약이 파일 이름만 싣는다)
      const walk = (v) => (typeof v === 'string' ? ((s) => (baseName ? s.split(baseName).join(shown) : s))(v.replace(fileRe, shown)).replace(rootRe, '')
        : Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
      return { attachment: { id: entry.aid, name: entry.name, kind, ...(skill ? { resource: shown.slice(entry.name.length + 3) } : {}) }, ...walk(env) };
    });
  }

  /**
   * [hwpx-cowork 2026-12-16] PPT 쪽 그림 미리보기(read(view='preview'))가 그릴 PPTX 바이트 — 이 문서(aid 없음) · PPTX 첨부 · PPT 기관 서식 skill 묶음 첨부의 예시 PPTX.
   * → { bytes, source(글 머리) }
   */
  previewPptxBytes(user, { doc, aid = null, resource = null }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      if (aid == null || aid === '') {
        if (meta.kind !== 'pptx') throw new ServiceError('INVALID_VIEW', `쪽 그림 미리보기는 PPTX 문서에서 쓴다(이 문서는 ${String(meta.kind || '').toUpperCase()})`, 400);
        return { bytes: await this.store.withDoc(doc, (_m, io) => fsp.readFile(io.work)), source: '문서' };
      }
      const entry = this._attOf(meta, String(aid).replace(/^attachment:/, ''));
      if (/\.skill$/i.test(entry.name || '')) {
        let bundle; try { bundle = await readPptxSkill(this.attach.bytes(doc, entry)); }
        catch { throw new ServiceError('NOT_OFFICE', `첨부 ${entry.aid}(${clip(entry.name, 40)})는 PPT 기관 서식 skill 묶음이 아닙니다`, 400); }
        const res = resource == null || resource === '' ? 'pptx/example-1.pptx' : String(resource);
        const no = /^\d+$/.test(res) ? Number(res) : Number(/(?:^|example-)(\d+)(?:\.pptx)?$/.exec(res)?.[1]);
        let bytes; try { bytes = await bundle.example(no); } catch { throw new ServiceError('NO_RESOURCE', `skill 묶음 ${entry.aid} 에 예시 ${clip(res, 40)} 가 없습니다(예시 ${bundle.manifest.examples.length}개 — pptx/example-1.pptx…)`, 400); }
        return { bytes, source: `첨부 ${entry.aid}(${clip(entry.name, 40)}) 안 pptx/example-${no}.pptx` };
      }
      if (officeKindOf(entry.name) !== 'pptx') throw new ServiceError('INVALID_VIEW', `첨부 ${entry.aid}(${clip(entry.name, 40)})는 PPTX 가 아닙니다 — 쪽 그림 미리보기는 PPTX 첨부·PPT 기관 서식 skill 묶음 첨부에서 쓴다`, 400);
      return { bytes: this.attach.bytes(doc, entry), source: `첨부 ${entry.aid}(${clip(entry.name, 40)})` };
    });
  }

  readObjects(user, { doc, aid, view, id, from, maxRows }) {
    // DOCX의 패키지와 편집기 블록 번호를 읽는 동안 같은 문서의 저장이 끼어들지 않게 한다.
    return this._run(() => this.store._tx(doc, async () => {
      const meta = await this._meta(user, doc);
      const entry = aid == null ? null : this._attOf(meta, String(aid).replace(/^attachment:/, ''));
      // [2026-12-16] PPT 기관 서식 skill 묶음 첨부는 그 안 예시 PPTX 의 그림·차트(readAttachmentDoc 과 같은 뜻 — 실제 평가에서 AI 가 pictures 로 불렀다)
      if (entry && agencySkillOn() && /\.skill$/i.test(entry.name || '')) {
        let got; try { got = await readOfficeSkill(this.attach.bytes(doc, entry)); }
        catch { throw new ServiceError('INVALID_VIEW', `첨부 ${entry.aid}(${clip(entry.name, 40)})는 PPT·Word 기관 서식 skill 묶음이 아닙니다`); }
        const tmp = path.join(this.store.dir, 'tmp', `skill-${crypto.randomBytes(6).toString('hex')}.${got.kind}`);
        await fsp.mkdir(path.dirname(tmp), { recursive: true });
        await fsp.writeFile(tmp, await got.bundle.example(1));
        try { return await readOfficeObjects(tmp, got.kind, view, id, { from, maxRows, ...(got.kind === 'docx' ? { readBlocks: async () => { const env = await this.store._mcp('docx').call('docs_read', { file: tmp, max_chars: 1 }); return env.detail?.items || []; } } : {}) }); }
        finally { await fsp.rm(tmp, { force: true }).catch(() => {}); }
      }
      const kind = entry ? officeKindOf(entry.name) : meta.kind;
      if (!OFFICE_AI_KINDS.includes(kind)) throw new ServiceError('INVALID_VIEW', `DOCX·PPTX·XLSX 문서에서 그림과 차트를 조회할 수 있습니다(${entry ? `첨부 ${entry.aid}(${clip(entry.name, 40)})` : '이 문서'}는 ${String(kind || '알 수 없는 종류').toUpperCase()}).`);
      const file = entry ? this.attach.filePath(doc, entry) : await this.store.filePath(doc);
      return readOfficeObjects(file, kind, view, id, { from, maxRows, readBlocks: async () => {
        const env = await this.store._mcp(kind).call('docs_read', { file, max_chars: 1 });
        return env.detail?.items || [];
      } });
    }));
  }

  // [hwpx-cowork] 2026-12-21 office 실시간 알림: 허브 방(문서 ID)에 가벼운 알림 { type:'office', doc, what, action, version? } — 문서 글·제안 내용은 싣지 않는다
  //   (받은 탭이 지금처럼 REST 로 다시 읽는다). what = 다시 읽을 갈래(proposals·requests·version·attachments·meta·memos). 알림이 실패해도 본 동작은 그대로
  _broadcast(id, msg) {
    try {
      this._cancelSavedNote(id);
      this.hub?.broadcast?.(id, { type: 'office', doc: id, what: OFFICE_WHAT[msg?.action] || 'meta', ...msg });
    } catch { /* 알림 실패는 무시 */ }
  }

  // [hwpx-cowork] 2026-12-21 빠짐 막기: 저장소가 meta 를 저장할 때마다(office-store _save → afterSave — 반영·되돌리기·요청·임대·기관 서식 적용·PC 파일 맞춤 모두)
  //   잠깐(SAVED_NOTE_MS) 모았다가 { what:'meta' } 하나를 보낸다. 그 사이 위의 자세한 알림(_broadcast)이 나가면 이것은 거둔다(겹친 알림을 줄인다)
  _savedNote(meta) {
    try {
      const id = meta?.id;
      if (!id || !this.hub?.broadcast) return;
      this._noteTimers ||= new Map();
      clearTimeout(this._noteTimers.get(id));
      const t = setTimeout(() => {
        this._noteTimers.delete(id);
        try { this.hub.broadcast(id, { type: 'office', doc: id, what: 'meta', action: 'meta', version: Number.isInteger(meta.version) ? meta.version : undefined }); } catch { /* 알림 실패는 무시 */ }
      }, SAVED_NOTE_MS);
      t.unref?.();
      this._noteTimers.set(id, t);
    } catch { /* 알림 실패는 무시 */ }
  }
  _cancelSavedNote(id) { const t = this._noteTimers?.get(id); if (t) { clearTimeout(t); this._noteTimers.delete(id); } }

  /**
   * [hwpx-cowork] 2026-12-21 허브(WebSocket /ws?doc=) 구독 권한 — office 문서 읽기 권한(_meta 의 'read' 와 같은 docPerms)과 같다. 동기(업그레이드 처리기에서 부른다).
   * 꺼진 서버·office ID 가 아닌 것·없는 문서·볼 수 없는 문서·목록에서 숨긴 PC 폴더 문서는 false
   */
  canWatch(user, id) {
    try {
      if (!this.enabled || !user || !/^o[0-9a-f]{12}$/.test(String(id || ''))) return false;
      const meta = this.store.peekMeta(id);
      if (!meta || !this._listed(meta)) return false;
      return this.perms(user, meta).includes('read');
    } catch { return false; }
  }

  // ---------------------------------------------------------------- 문서

  list(user) {
    return this._run(async () => {
      // PC 폴더(2026-12-02): 훑은 결과로 — 파일이 사라진 문서는 숨기고, 아직 열지 않은 office 파일도 문서로 싣는다(그 id 로 부르면 그때 등록 — _meta)
      if (this.local) await this.local.scan();
      const metas = (await this.store.list()).filter((m) => this._listed(m));
      for (const m of this.local?.officePseudoMetas?.() || []) metas.push(m);
      return metas.filter((m) => this.perms(user, m).includes('read')).map((m) => this.view(m, user));
    });
  }

  /** 올리기 — 자리(target {space, folderId?})에 'write' 권한이 있어야 한다(HWPX 올리기와 같음) */
  upload(user, { name, bytes, target = null }) {
    return this._run(async () => {
      let text = !officeKindOf(name) && this.textFiles && !!textFileExt(name);
      if (!officeKindOf(name) && !text) throw new ServiceError('KIND', `지원하지 않는 파일입니다(${OFFICE_EXTS.join('·')}): ${clip(name, 80)}`);
      const lib = this.service.library;
      let loc = lib.resolveTarget(user, target || { space: 'private' });
      // 글 파일은 PC 폴더(휴대폰 문서 폴더)와 잇지 않는다 — 폴더 훑기가 office 종류만 알아 이은 문서가 고아가 된다. 그 자리면 내 문서함 맨 위로
      if (text && loc.folderId && lib.folder(loc.folderId)?.local) loc = lib.resolveTarget(user, { space: 'private' });
      lib.assertAt(user, loc, 'write', '이 폴더에 문서를 올릴 권한이 없습니다');
      const g = await this._guardUpload(String(name || ''), bytes, { names: false });   // [2026-12-11] 내용 꼴·묶음 한도·디스크(종류는 위 office 목록)
      // [2026-12-14] 이름과 내용이 다른 실제 문서: office 종류면 그 종류로(예: .xlsx 이름의 Word 문서 → .docx), 아니면 실제 종류를 알린다(한/글 문서는 한글 문서로 올린다)
      if (g?.name && g.name !== String(name || '')) {
        const real = path.extname(g.name).slice(1).toUpperCase();
        if (!officeKindOf(g.name)) throw new ServiceError('KIND', `「${clip(name, 80)}」은 실제로 ${real} 문서입니다 — ${/^HWPX?$/.test(real) ? '한글 문서(HWP·HWPX)로 올려 주세요' : `여기서 여는 종류(${OFFICE_EXTS.join('·')})가 아닙니다`}`);
        name = g.name; text = false;   // 실제 office 문서 — 글 파일(텍스트 모드)로 열지 않는다(검증 지적: .txt 이름의 DOCX)
      }
      // PC 폴더 안이면 그 폴더에 실제 파일을 만들고 그 파일과 이어진 문서로(2026-12-02 — HWPX createDocument 와 같은 뜻. 그 전에는 LOCAL_ONLY 로 거절)
      const folder = loc.folderId ? lib.folder(loc.folderId) : null;
      if (folder?.local) return this._createLocal(user, folder, loc, { name, bytes });
      const made = await this.store.create({ name, bytes, by: user.name, text });
      return this._placed(user, made.id, loc);
    });
  }

  /**
   * PC 폴더 안에 office 문서 만들기(올리기·새 문서 — 2026-12-02): 그 폴더에 파일을 쓰고(같은 이름이 있으면 '이름 (2)') 그 파일과 이어진 문서로 등록한다.
   * 제목 = 실제 파일 이름. GenOffice 가 못 여는 파일이면 쓴 파일을 지우고 거절한다(OPEN 422)
   */
  async _createLocal(user, folder, loc, { name, bytes }) {
    const local = this.local;
    if (!local?.createFile) throw new ServiceError('LOCAL_OFF', 'PC 폴더 연결이 꺼져 있습니다', 409);
    const made = local.createFile(folder, name, bytes, 1);
    let meta;
    try {
      meta = await this.store.create({
        id: made.id, name: made.fileName, title: made.title, bytes, by: user.name,
        extra: { space: loc.space, spaceOwner: loc.owner, folderId: loc.folderId, createdBy: user.name, requests: [], nextRid: 1, local: made.local },
      });
    } catch (e) { local.dropFile(made); throw e; }
    local.adopted(meta);
    this._broadcast(meta.id, { action: 'created', id: meta.id, by: user.name });
    return this.view(meta, user);
  }

  /** 막 만든 문서를 문서함 자리에 둔다(올리기·새 문서) */
  async _placed(user, id, loc) {
    const meta = await this.store.update(id, (m) => {
      m.space = loc.space; m.spaceOwner = loc.owner; m.folderId = loc.folderId; m.createdBy = user.name;
      m.requests = []; m.nextRid = 1;
    });
    this._broadcast(id, { action: 'created', id, by: user.name });
    return this.view(meta, user);
  }

  /**
   * 새 문서 POST /api/office/new { kind, title, space?, owner?, folderId? } — 자리에 '작성' 권한(HWPX createBlankDocument 와 같은 뜻).
   * 같은 자리에 같은 제목(한글·office 문서 모두)이 있으면 '제목 (2)'·'(3)'…(HWPX 새 문서와 같은 규칙).
   * PC 폴더 안이면 그 폴더에 파일로 만든다(2026-12-02 — 그 전에는 LOCAL_ONLY 로 거절)
   */
  createBlank(user, { kind, title, target = null }) {
    return this._run(async () => {
      const k = String(kind || '').toLowerCase();
      if (!Object.hasOwn(OFFICE_BLANK, k) || !officeBlankAvailable(k)) throw new ServiceError('KIND', `새로 만들 수 없는 종류입니다: ${clip(kind, 20)}`);
      const lib = this.service.library;
      const loc = lib.resolveTarget(user, target || { space: 'private' });
      lib.assertAt(user, loc, 'write', '이 자리에 문서를 만들 권한이 없습니다');
      const ext = OFFICE_KINDS[k].ext;
      const base = officeTitle(title, ext) || '새 문서';
      const here = (m) => { const l = lib.locOf(m); return l.space === loc.space && (l.owner || null) === (loc.owner || null) && (l.folderId || null) === (loc.folderId || null); };
      // PC 폴더의 아직 열지 않은 파일(HWPX·office)도 같은 자리의 제목으로 센다
      const pc = this.local ? [...(this.local.pseudoMetas?.() || []), ...(this.local.officePseudoMetas?.() || [])] : [];
      const taken = new Set([...this.service._peekDocs(), ...this.store.peekAll(), ...pc].filter(here).map((m) => String(m.title || '').trim()));
      let name = base;
      for (let i = 2; taken.has(name); i++) name = `${[...base].slice(0, 100 - String(i).length - 3).join('').trim()} (${i})`;
      const bytes = await OFFICE_BLANK[k](name);
      const folder = loc.folderId ? lib.folder(loc.folderId) : null;
      if (folder?.local) return this._createLocal(user, folder, loc, { name: `${name}${ext}`, bytes });
      const made = await this.store.create({ name: `${name}${ext}`, bytes, title: name, by: user.name });
      return this._placed(user, made.id, loc);
    });
  }

  get(user, id) {
    return this._run(async () => {
      const meta = await this._meta(user, id);
      if (officeExampleDoc(meta)) this.examples.resume(meta, user);   // [2026-12-29] 서버를 다시 켜 멈춘 예시 답변을 잇는다
      return this.view(meta, user);
    });
  }

  /** 작업 파일 경로(내려받기·편집기 열기) */
  filePath(user, id) { return this._run(async () => { await this._meta(user, id); return this.store.filePath(id); }); }
  /** 편집기 그림 폴더(Markdown·HTML) — 없는 종류는 null */
  assetsDir(user, id) { return this._run(async () => { await this._meta(user, id); return this.store.assetsDir(id); }); }
  /** 편집기 세션의 그림 폴더를 저장소로(편집기 저장 직후 — 수정 권한) */
  syncAssets(user, id, fromDir) { return this._run(async () => { await this._meta(user, id, 'edit'); return this.store.syncAssets(id, fromDir); }); }

  /** 편집기 저장(사람) */
  /** 편집기 저장 — baseVersion(편집기가 연 판)이 지금 판과 다르면 CONFLICT(409, 덮어쓰지 않음) */
  save(user, id, bytes, { baseVersion } = {}) {
    return this._run(async () => {
      await this._meta(user, id, 'edit');
      const meta = await this.store.replaceFile(id, bytes, user.name, { baseVersion });
      this._broadcast(id, { action: 'saved', version: meta.version, by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  remove(user, id) {
    return this._run(async () => {
      const local = this.local;
      // PC 폴더의 아직 열지 않은 office 파일(등록 전): 등록하지 않고 파일만 지운다(휴지통으로 — HWPX deleteDocument 와 같음, 2026-12-02)
      if (local?.isOfficePseudo?.(id) && !this.store.has(id)) {
        local.removePseudo(id, user);
        this._broadcast(id, { action: 'deleted', id, by: user.name });
        return { ok: true };
      }
      const meta = await this._meta(user, id, 'delete');
      // PC 폴더 문서는 PC 파일도 지운다(Windows 휴지통 — 다른 프로그램이 잡고 있으면 409 로 멈추고 문서도 지우지 않는다)
      if (meta.local && local?.linked(meta)) local.trashDocFile(meta);
      await this.store.remove(id);
      this._broadcast(id, { action: 'deleted', id, by: user.name });
      return { ok: true };
    });
  }

  // ── 문서함 관리(2026-11-30 오후 — 사용자 지적 '문서함에서 office 문서의 권한·삭제·수정이 모두 안 된다').
  //    HWPX 문서와 같은 규칙·같은 문서함 자리(server/service.js renameDocument·moveDocument·setDocAccess 와 같은 뜻) ──

  /** 이름 바꾸기 — 수정 또는 관리 권한(HWPX renameDocument 의 canEdit·canConfigure 와 같은 뜻 — 폴더 관리자도 된다). 받는 파일 이름도 이 제목을 쓴다 */
  rename(user, id, title) {
    return this._run(async () => {
      const m0 = await this._meta(user, id, 'read');
      const perms = this.perms(user, m0);
      if (!perms.includes('edit') && !perms.includes('manage')) throw new ServiceError('FORBIDDEN', '이 문서의 이름을 바꿀 권한이 없습니다', 403);
      const name = officeTitle(title, officeExt(m0) || '');
      if (!name) throw new ServiceError('BAD_TITLE', '문서 이름을 적어 주세요');
      const local = this.local;
      const after = await this.store.update(id, (m) => {
        if (m.title === name) return;
        // PC 폴더 문서는 PC 파일 이름도 함께 바꾼다(제목 = 파일 이름 — 파일 이름에 못 쓰는 글자는 _ 로, 2026-12-02 — HWPX renameDocument 와 같음)
        const next = m.local && local?.linked(m) ? local.renameFile(m, name) : name;
        (m.log ||= []).push({ at: nowIso(), by: user.name, action: 'rename', detail: `${m.title} → ${next}` });
        m.title = next;
      });
      this._broadcast(id, { action: 'renamed', title: after.title, by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  /** 옮기기 — 문서 '관리' 권한 + 옮길 자리의 '작성' 권한. 개인 문서함으로 옮기면 따로 정한 접근 목록에서 주인을 뺀다 */
  move(user, id, target) {
    return this._run(async () => {
      const m0 = await this._meta(user, id, 'read');
      if (!this.perms(user, m0).includes('manage')) throw new ServiceError('FORBIDDEN', '이 문서를 옮길 권한이 없습니다(올린 사람·폴더 관리자·관리자)', 403);
      const lib = this.service.library;
      const loc = lib.resolveTarget(user, target || {});
      lib.assertAt(user, loc, 'write', '옮길 폴더에 문서를 둘 권한이 없습니다');
      const dest = loc.folderId ? lib.folder(loc.folderId) : null;
      // PC 폴더(2026-12-02 — HWPX moveDocument 와 같은 규칙): PC 폴더끼리는 파일을 옮기고, 문서함 문서를 PC 폴더로 옮기면 그 폴더에 파일로 쓰고 잇는다.
      // PC 폴더 문서를 서버 문서함으로는 옮기지 않는다(파일이 기준이라 — 서버에 두려면 사본을 올린다)
      const local = this.local;
      const at = lib.locOf(m0);
      const single = !!m0.local && !!local?.single?.(m0) && loc.space === 'private' && loc.owner === at.owner;   // PC 에서 연 파일(2026-12-22 — HWPX moveDocument 와 같음)
      if (m0.local && local?.linked(m0) && !single && !dest?.local) throw new ServiceError('LOCAL_ONLY', local.single?.(m0) ? 'PC에서 연 파일은 내 개인 문서함 안에서만 옮깁니다(다른 문서함에 두려면 사본을 올리세요)' : 'PC 폴더의 문서는 PC 폴더 안에서만 옮깁니다(서버 문서함에 두려면 사본을 올리세요)', 409);
      if (dest?.local && !local) throw new ServiceError('LOCAL_OFF', 'PC 폴더 연결이 꺼져 있습니다', 409);
      await this.store.withDoc(id, async (m, io) => {
        const prev = lib.locOf(m);
        if (prev.space === loc.space && prev.owner === loc.owner && prev.folderId === loc.folderId) return;
        if (dest?.local) {
          if (m.local && local.linked(m)) local.moveDocFile(m, dest);
          else local.attach(m, dest, readFileSync(io.work), OFFICE_KINDS[m.kind].ext);
        }
        m.space = loc.space;
        if (loc.space === 'private') m.spaceOwner = loc.owner; else delete m.spaceOwner;
        if (loc.folderId) m.folderId = loc.folderId; else delete m.folderId;
        if (m.access?.acl && loc.space === 'private') m.access = { acl: normAcl(m.access.acl, { everyone: false, skip: loc.owner }) };
        (m.log ||= []).push({ at: nowIso(), by: user.name, action: 'move', detail: `${prev.space}/${prev.folderId || '-'} → ${loc.space}/${loc.folderId || '-'}` });
        await io.save();
      });
      this._broadcast(id, { action: 'access', by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  /** 접근 권한 { inherit: true } | { acl: [{ name, perms }] } — 문서 '관리' 권한 */
  setAccess(user, id, body) {
    return this._run(async () => {
      const m0 = await this._meta(user, id, 'read');
      if (!this.perms(user, m0).includes('manage')) throw new ServiceError('FORBIDDEN', '이 문서의 권한을 바꿀 권한이 없습니다(올린 사람·폴더 관리자·관리자)', 403);
      const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const loc = this.service.library.locOf(m0);
      let next;
      if (b.inherit === true) next = null;
      else if (b.acl !== undefined) next = { acl: normAcl(b.acl, { strict: true, everyone: loc.space === 'public', skip: loc.space === 'private' ? loc.owner : null }) };
      else throw new ServiceError('BAD_ACL', '{ inherit: true } 또는 { acl: [...] } 를 보내세요');
      await this.store.update(id, (m) => {
        if (next) m.access = next; else delete m.access;
        (m.log ||= []).push({ at: nowIso(), by: user.name, action: 'access', detail: next ? `이 문서만 따로(${next.acl.length}줄)` : '폴더 권한 따름' });
      });
      this._broadcast(id, { action: 'access', by: user.name });
      return this.view(await this.store.get(id), user);
    });
  }

  /** 폴더 안 office 문서 수(볼 수 없는 문서도 — 폴더 지우기 검사, 동기) */
  folderDocCount(fid) {
    if (!this.enabled) return 0;
    // PC 폴더의 아직 열지 않은 office 파일도 세고, 파일이 사라진 PC 폴더 문서(목록에서 숨은 것)는 세지 않는다(2026-12-02 — HWPX folderDocCount 와 같음)
    const pc = (this.local?.officePseudoMetas?.() || []).filter((m) => m.folderId === fid).length;
    return pc + this.store.peekAll().filter((m) => this._listed(m) && this.service.library.locOf(m).folderId === fid).length;
  }

  /**
   * [hwpx-cowork 2026-12-15] AI 가 dry_run_id + patch 로 고쳐 다시 낸 뒤 앞 제안 거두기 — 이 요청(rid)의 대기 제안만, 반영·거절된 것은 그대로.
   * 요청의 남은 수와 열린 화면도 사람의 거절처럼 갱신한다. 돌려주는 것 = 거둔 번호
   */
  async withdrawProposals(doc, rid, pids, by) {
    const meta = await this.store.get(doc);
    const mine = new Set((meta.proposals || []).filter((p) => p.rid === Number(rid) && p.status === 'pending').map((p) => p.pid));
    const out = [];
    for (const pid of pids) {
      if (!mine.has(pid)) continue;
      try { await this.store.reject(doc, pid, by); out.push(pid); } catch { /* 그새 반영·거절됨 */ }
    }
    if (out.length) {
      await this._settleRequest(doc, Number(rid));
      const after = await this.store.get(doc);
      for (const pid of out) this._broadcast(doc, { action: 'proposal', pid, status: 'rejected', version: after.version, by });
    }
    return out;
  }

  /** 제안 [반영]·[거절]·[되돌리기] — 사람(수정 권한) */
  proposalAction(user, id, pid, action, expected) {
    return this._run(async () => {
      await this._meta(user, id, 'edit');
      if (!['apply', 'reject', 'undo'].includes(action)) throw new ServiceError('BAD_ACTION', `모르는 동작: ${clip(action, 20)}`);
      const p = await this.store[action](id, Number(pid), user.name, expected);
      await this._settleRequest(id, p.rid);
      const meta = await this.store.get(id);
      this._broadcast(id, { action: 'proposal', pid: p.pid, status: p.status, version: meta.version, by: user.name });
      return this.view(meta, user);
    });
  }

  // ---------------------------------------------------------------- AI 요청

  /** 요청 만들기(사람) — HWPX 요청과 같은 뜻: 수정 권한, 글은 지시 */
  /** [hwpx-cowork] 2026-12-22 이 요청에서 고른 자료(options.facts) — 고르지 않았으면 null */
  requestFacts(id, rid) { try { return this.store.peekMeta(id)?.requests?.find((q) => q.rid === Number(rid))?.options?.facts || null; } catch { return null; } }
  _canSeeInstruction(user, r) { return !!user && (user.role === 'admin' || r.by === user.name); }

  /** chat = { thread, turn, mode, memo } — 대화 한 차례에서 온 요청(server/chat.js send → 이 서비스의 chatFacade.createRequest) */
  // attachments = 이 문서 첨부 aid 목록(HWPX 요청의 attachments 와 같은 뜻 — 2026-12-01), runSettings = 이 요청의 실행기·모델·추론 강도
  // (HWPX 요청의 options.runSettings 와 같은 검사 server/ai-run.js requestSettings — 그 실행기만 맡는다)
  // target = 요청할 때 편집기에서 고른 곳(normalizeTarget — 없으면 문서 전체, 2026-12-03)
  // skills = AI 작업 탭(요청 창)에서 고른 skill id(2026-12-15 — HWPX 요청 창과 같은 길: chat.requestSkills → r.skills·묶음 첨부, 지침은 요청 내용 chat.instructions)
  createRequest(user, id, { text, mode = 'edit', chat = null, attachments = [], runSettings = null, target = null, skills = null, facts = null, tutorialStep = null } = {}) {
    return this._run(async () => {
      if (!MODES.includes(mode)) mode = 'edit';
      const src = normFacts(facts);   // [hwpx-cowork] 2026-12-22 자료(HWPX 요청의 options.facts 와 같은 값)
      if (src === undefined) throw new ServiceError('BAD_FACTS', `자료(options.facts) 값이 올바르지 않습니다: ${clip(facts, 40)} — 받는 값: auto · ${Object.keys(FACTS).join(' · ')}`);
      const meta0 = await this._meta(user, id, mode === 'ask' ? 'read' : 'edit');
      const example = officeExampleDoc(meta0);   // [2026-12-29] 튜토리얼 연습 문서 — 예시 답변으로만(고른 실행기·자료는 쓰지 않는다)
      if (example) runSettings = null;
      const tgt = normalizeTarget(meta0.kind, target);
      const t = String(text || '').trim();
      const pptx = agencySkillOn() && AGENCY_KINDS.has(meta0.kind);   // PPT·Word 기관 서식(요청 내용 칸 이름은 pptxContext 그대로 — 저장된 요청과 같게)
      let picked = null;
      if (!chat && Array.isArray(skills) && skills.length && this.chat?.requestSkills) { try { picked = await this.chat.requestSkills(id, user, skills.map(String).slice(0, 8)); } catch { picked = null; } }
      const pickedSkills = picked?.skills?.length ? picked.skills : null;
      const docInstructions = (pptx || pickedSkills) && !chat ? this.chat.docContextFor(meta0, { by: user.name, ...(pickedSkills ? { skills: pickedSkills } : {}) })?.instructions : null;
      const assigned = pptx && !chat ? await this.chat.docSkillAttachments(id, user) : [];
      const aids = [...new Set([...(Array.isArray(attachments) ? attachments : []).map(String), ...assigned, ...(picked?.attachments || [])])];
      if (aids.length > 20) throw new ServiceError('TOO_MANY', '첨부는 한 요청에 20개까지입니다');
      // 지시가 비어도 첨부가 있으면 받는다(HWPX '요청'처럼 — 첨부를 보고 처리)
      if (!t && !aids.length) throw new ServiceError('EMPTY', '지시를 적어 주세요');
      if (!officeAiOn(meta0.kind)) throw new ServiceError('NO_AI', `${meta0.kind === 'md' ? 'Markdown' : meta0.kind.toUpperCase()} 문서는 아직 AI 요청을 받지 않습니다 — 편집기에서 고치세요`);
      if (mode !== 'ask' && !OFFICE_KINDS[meta0.kind]?.apply) throw new ServiceError('READ_ONLY', `${meta0.kind.toUpperCase()} 문서는 지금 읽기·질문만 됩니다`);
      const attMeta = assigned.length || picked?.attachments?.length ? await this._meta(user, id) : meta0;
      const info = aids.map((aid) => { const a = this._attOf(attMeta, aid); return { aid: a.aid, name: a.name, kind: a.kind }; });
      const assignedAid = pptx && this.chat.assignedSkillAid(id, user);
      const pptxContext = pptx ? { aid: aids.includes(assignedAid) ? assignedAid : null, instructions: docInstructions || null } : null;
      const run = runSettings ? this.service.aiRun?.requestSettings(user, runSettings) : null;
      if (runSettings && !run) throw new ServiceError('BAD_AI_RUN', '이 서버에서는 실행기 모델·추론 강도를 지정할 수 없습니다', 400);
      if (run && !OFFICE_RUN_KINDS.includes(run.kind)) throw new ServiceError('BAD_AI_RUN', 'DOCX·PPTX·XLSX 요청은 Codex·Claude Code·Gemini CLI·Antigravity·API 실행기만 맡습니다', 400);
      const r = await this.store.update(id, (m) => {
        m.requests = m.requests || []; m.nextRid = m.nextRid || m.requests.length + 1;
        const req = { rid: m.nextRid++, by: user.name, text: clip(t, 8000), mode, status: 'pending', at: nowIso(), attempt: 1, proposals: [],
          ...(info.length ? { attachments: info } : {}), ...(run || (src && !example) ? { options: { ...(run ? { runSettings: run } : {}), ...(src ? { facts: src } : {}) } } : {}), ...(tgt ? { target: tgt } : {}),
          ...(chat && typeof chat === 'object' ? { chat: { thread: String(chat.thread || ''), turn: String(chat.turn || ''), mode, memo: !!chat.memo } } : {}),
          ...(pickedSkills ? { skills: pickedSkills } : {}), ...(example ? officeExampleFields(tutorialStep) : {}) };
        m.requests.push(pptxContext ? { ...req, pptxContext } : !pptx && docInstructions ? { ...req, docContext: { instructions: docInstructions } } : req);
        return { ...req };
      });
      this._broadcast(id, { action: 'request', rid: r.rid, status: r.status, by: user.name });
      if (example) { this.examples.start(id, r, user); return r; }   // 실행기에 알리지 않는다
      // 실행기 깨우기: 그 종류(지정 없으면 office 를 맡는 종류마다)의 실행기 연결 하나씩에 'office_request'(HWPX 의 ai_request 와 다른 이름 —
      // 채널 에이전트·HWPX 처리는 이 이름을 모른다). 실행기는 30초마다도 본다
      this._notifyRequest(id, r);
      return r;
    });
  }

  /** 다시 요청(같은 지시로) — 끝난(done·failed·cancelled) 요청을 대기로. 요청한 사람·관리자만(HWPX retryRequest 와 같은 뜻) */
  retryRequest(user, id, rid, answer = null) {
    return this._run(async () => {
      await this._meta(user, id, 'read');
      const r = await this.store.update(id, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (!this._canSeeInstruction(user, x)) throw new ServiceError('FORBIDDEN', '요청한 사람·관리자만 다시 요청할 수 있습니다', 403);
        if (answer !== null) {
          if (!recordAnswer(x, answer, user)) return { request: { ...x }, alreadyAnswered: true };
        } else if (!['done', 'failed', 'cancelled'].includes(x.status)) throw new ServiceError('STATE', `끝난 요청만 다시 요청합니다(지금: ${x.status})`, 409);
        x.log = [...(x.log || []), { at: nowIso(), by: user.name, action: answer ? 'answer' : 'retry', from: x.status }];
        // 시도 번호를 올린다 — 앞 시도의 연결(expected_attempt)은 ATTEMPT_CHANGED 로 멈춘다(HWPX retryRequest 와 같은 뜻)
        x.attempt = (Number(x.attempt) || 1) + 1; delete x.takeovers;
        x.status = 'pending'; delete x.handledBy; delete x.claimedAt; delete x.doneAt; delete x.aiSummary; delete x.error; delete x.errorSource; delete x.claim;
        if (officeExampleDoc(m)) Object.assign(x, officeExampleFields(x.tutorialStep));
        return { request: { ...x }, example: officeExampleDoc(m) };
      });
      if (!r.alreadyAnswered) {
        this._broadcast(id, { action: 'request', rid: r.request.rid, status: r.request.status, by: user.name });
        if (r.example) this.examples.start(id, r.request, user); else this._notifyRequest(id, r.request);
      }
      const { claim, ...view } = r.request;
      return { request: view };
    });
  }

  _notifyRequest(id, r) {
    if (r.example) return;   // 튜토리얼 연습 문서의 요청
    const run = r.options?.runSettings;
    for (const kind of run ? [run.kind] : OFFICE_RUN_KINDS) {
      try { this.service.agents?.deliver?.(r.by, 'office_request', { docId: id, rid: r.rid }, { runKind: kind }); } catch { /* 실행기는 대기열도 확인한다 */ }
    }
  }

  askRequest(user, agent, { doc, rid, question, options }, { session, attempt }) {
    return this._run(async () => {
      const meta0 = await this._meta(user, doc);
      let asked = null;
      const item = await this.store.update(doc, (m) => {
        const r = m.requests?.find(q => q.rid === rid);
        if (!r || !this._holds(r, user, session)) throw new ServiceError('NOT_OWNER', '현재 요청을 맡은 실행기만 질문할 수 있습니다', 403);
        if (Number(attempt) !== (r.attempt || 1)) throw new ServiceError('ATTEMPT_CHANGED', '요청의 시도 번호가 바뀌었습니다', 409);
        if (r.status === 'working' && this._claimExpired(r.claim)) throw new ServiceError('CLAIMED', '요청을 다시 맡은 뒤 질문해 주세요', 409);
        const it = askQuestion(r, { question, options }, attempt, user.name);
        asked = { ...r };
        return it;
      });
      this._broadcast(doc, { action: 'request', rid, status: 'awaiting_answer', by: this.service.authorName(user, agent) });
      this._otelEnd(doc, meta0.kind, asked);   // 이 시도는 질문으로 끝
      return questionReceipt(item);
    });
  }

  cancelRequest(user, id, rid) {
    return this._run(async () => {
      const meta0 = await this._meta(user, id, 'read');
      const r = await this.store.update(id, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (!this.perms(user, m).includes('edit') && !(x.mode === 'ask' && x.by === user.name)) throw new ServiceError('FORBIDDEN', '이 요청을 취소할 수 없습니다', 403);
        if (x.clarifications?.length && !this._canSeeInstruction(user, x)) throw new ServiceError('FORBIDDEN', '요청자·관리자만 취소할 수 있습니다', 403);
        if (!['pending', 'working', 'awaiting_answer'].includes(x.status)) throw new ServiceError('REQUEST_CLOSED', '끝난 요청입니다', 409);
        x.status = 'cancelled'; x.doneAt = nowIso(); delete x.claim;
        return { ...x };
      });
      this._broadcast(id, { action: 'request', rid: r.rid, status: r.status, by: user.name });
      this._otelEnd(id, meta0.kind, r);
      return r;
    });
  }

  /** 텔레메트리(server/telemetry.js — 기본 끔, 2026-12-03): 요청 시도 하나의 끝(완료·실패·취소·질문·이어받기 한도). 꺼져 있으면 아무것도 안 함 */
  _otelEnd(doc, kind, r, extra) { if (r) traceOfficeRequestEnd(this.service?.telemetry, doc, kind, r, extra); }

  /** 요청의 제안이 모두 처리됐으면 끝난 요청의 '남은 제안' 표시만 맞춘다(상태는 AI 가 finish 로 정함) */
  async _settleRequest(id, rid) {
    if (rid == null) return;
    await this.store.update(id, (m) => {
      const r = (m.requests || []).find((q) => q.rid === rid);
      if (!r) return null;
      r.open = (m.proposals || []).filter((p) => p.rid === rid && p.status === 'pending').length;
      return null;
    });
  }

  // ── 맡기·선점(2026-12-01 — HWPX 요청과 같은 뜻: 시도 번호 attempt, 맡은 시간 claim.expires(config.agents.leaseMinutes, 기본 15분),
  //    맡은 시간이 끝난 처리 중 요청은 다른 연결이 이어받고 그 횟수가 config.agents.maxTakeovers(기본 3)를 넘으면 실패로 닫는다) ──

  _leaseMs() { const m = Number(this.cfg?.agents?.leaseMinutes); return Math.round((m > 0 ? m : 15) * 60000); }
  _maxTakeovers() { const n = this.cfg?.agents?.maxTakeovers; return Number.isInteger(n) && n >= 0 ? n : 3; }
  _claimExpired(c, now = Date.now()) { const t = Date.parse(c?.expires || ''); return !(t > now); }
  _newClaim(user, agent, session, now = Date.now()) {
    return { session: String(session || `${user.name}|${agent || ''}`), agent: agent || null, by: user.name, at: new Date(now).toISOString(), expires: new Date(now + this._leaseMs()).toISOString() };
  }
  /** 이 연결(같은 사용자·같은 세션)이 맡은 요청인가 */
  _holds(r, user, session) { return !!(r.claim && session && r.claim.session === String(session) && r.by === user.name); }

  /**
   * AI(에이전트)가 요청을 맡는다 — doc·rid 를 주면 그 요청, 아니면 그 사용자의 가장 오래된 대기 요청(맡은 시간이 끝난 처리 중 요청 포함). 없으면 null.
   * kind = 그 MCP 서버의 종류(docx·pptx·xlsx — 종류마다 따로인 MCP 서버, server/office-mcp.js). 실행기 REST 는 종류 없이(모든 종류)
   * runKind = 맡는 실행기 종류(모델을 지정한 요청은 그 종류의 실행기만, HWPX claimNextRequest 와 같은 규칙 — MCP 직접 연결은 종류 없음 → 지정 요청은 건너뜀)
   * session = 맡은 연결의 세션(X-Hwpx-Agent-Session — 실행기가 띄운 모델의 연결도 같은 값이라 이어 처리한다)
   * 돌려주는 것: { doc, kind, rid } — 요청 내용은 brief() 가 만든다
   */
  claimNext(user, agent = null, { runKind = null, session = null, kind = null, doc = null, rid = null, expectedAttempt = null } = {}) {
    return this._run(async () => {
      const by = this.service.authorName(user, agent);
      const now = Date.now();
      // [2026-12-29] 튜토리얼 연습 문서의 요청은 서버의 예시 답변만 끝낸다 — 대기열에 보이지 않고, 짚어 불러도 맡을 수 없다
      if (doc && officeExampleDoc(this.store.peekMeta(doc))) { await this._meta(user, doc); throw new ServiceError('REQUEST_CLOSED', '튜토리얼 연습 문서의 요청은 미리 준비한 예시 답변으로 처리합니다 — 이 요청은 그만두세요', 409); }
      const docs = (await this.store.list()).filter((m) => !officeExampleDoc(m) && this.perms(user, m).includes('read') && OFFICE_AI_KINDS.includes(m.kind) && (!kind || m.kind === kind) && (!doc || m.id === doc));
      if (doc && !docs.length) throw new ServiceError('NO_DOC', `문서가 없습니다: ${clip(doc, 64)}`, 404);
      const cands = [];
      for (const m of docs) for (const r of m.requests || []) {
        if (rid != null && r.rid !== Number(rid)) continue;
        // 이 연결이 이미 맡은 처리 중 요청은 그 요청을 짚어 부를 때만(맡은 시간 늘리기) — 인자 없는 맡기는 대기·맡은 시간이 끝난 요청만(HWPX claimNextRequest 와 같음)
        if (r.status === 'pending' || (r.status === 'working' && (this._claimExpired(r.claim, now) || (rid != null && this._holds(r, user, session))))) cands.push({ m, r });
        else if (rid != null) throw new ServiceError(r.status === 'working' ? 'CLAIMED' : 'REQUEST_CLOSED', r.status === 'working' ? `요청 #${r.rid} 은 다른 연결이 맡아 처리 중입니다 — 이 요청은 그만두세요` : `요청 #${r.rid} 상태는 ${r.status}입니다`, 409);
      }
      if (rid != null && !cands.length) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      cands.sort((a, b) => String(a.r.at).localeCompare(String(b.r.at)));
      for (const { m, r } of cands) {
        // 실행기는 그 사용자(토큰 주인)가 맡긴 요청만 맡는다 — 남의 지시는 그 사람의 AI 몫이고, 지시 글도 남에게 보이지 않는다
        if (r.by !== user.name) { if (rid != null) throw new ServiceError('NOT_OWNER', `요청 #${r.rid} 은 ${r.by} 님의 요청입니다 — 이 요청은 그만두세요`, 403); continue; }
        if (r.options?.runSettings && r.options.runSettings.kind !== runKind && !this._holds(r, user, session)) { if (rid != null) throw new ServiceError('AI_RUN_REQUIRED', '모델을 지정한 요청은 해당 실행기만 맡을 수 있습니다', 409); continue; }
        if (r.mode !== 'ask' && !this.perms(user, m).includes('edit')) continue;
        const got = await this.store.update(m.id, (meta) => {
          const x = (meta.requests || []).find((q) => q.rid === r.rid);
          if (!x) return null;
          if (expectedAttempt != null && expectedAttempt !== (Number(x.attempt) || 1)) {
            if (rid == null) return null;
            throw new ServiceError('ATTEMPT_CHANGED', `요청 #${rid}의 시도가 바뀌었습니다(지금 ${x.attempt || 1})`, 409);
          }
          const t = Date.now();
          if (x.status === 'working' && this._holds(x, user, session)) {   // 같은 연결이 다시 부름 = 맡은 시간 늘리기
            x.claim = { ...x.claim, expires: new Date(t + this._leaseMs()).toISOString() };
            return { ...x, renew: true };
          }
          if (!(x.status === 'pending' || (x.status === 'working' && this._claimExpired(x.claim, t)))) return null;
          const takeover = x.status === 'working';
          if (takeover && (x.takeovers || 0) >= this._maxTakeovers()) {
            x.status = 'failed'; x.doneAt = nowIso(); delete x.claim;
            x.error = `처리 도중 ${(x.takeovers || 0) + 1}번 멈췄습니다(완료·실패 보고 없이 맡은 시간이 끝남). 같은 일을 되풀이하지 않도록 자동으로 다시 맡지 않습니다 — 원인을 확인한 뒤 다시 요청해 주세요`;
            return { ...x, closed: true };
          }
          if (takeover) x.takeovers = (x.takeovers || 0) + 1;
          x.status = 'working'; x.handledBy = by; x.claimedAt = nowIso(); x.attempt = Number(x.attempt) || 1;
          x.claim = this._newClaim(user, agent, session, t);
          if (runKind) x.runKind = String(runKind).slice(0, 40); else delete x.runKind;   // 텔레메트리의 실행기 종류(server/telemetry.js)
          return { ...x };
        });
        if (!got) { if (rid != null) throw new ServiceError('CLAIMED', '그 사이 다른 연결이 이 요청을 맡았습니다 — 이 요청은 그만두세요', 409); continue; }
        if (got.closed) {
          this._broadcast(m.id, { action: 'request', rid: got.rid, status: got.status, by: '서버' });
          this._otelEnd(m.id, m.kind, got, { endReason: 'lease_expired' });
          if (rid != null) throw new ServiceError('REQUEST_CLOSED', got.error, 409);
          continue;
        }
        if (!got.renew) this._broadcast(m.id, { action: 'request', rid: got.rid, status: got.status, by });
        return { doc: m.id, kind: m.kind, rid: got.rid, by: got.by ?? null, attempt: got.attempt, expires: got.claim?.expires || null, runSettings: got.options?.runSettings || null };   // by: 실행기가 본인 요청일 때만 개인 지침을 쓴다(2026-12-02)
      }
      return null;
    });
  }

  /** 맡은 시간 늘리기(실행기 REST — 모델이 오래 생각할 때) — 이 연결이 맡은 처리 중 요청만 */
  renew(user, { doc, rid, session = null, attempt = null }) {
    return this._run(async () => {
      await this._meta(user, doc);
      const r = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        if (x.status !== 'working') throw new ServiceError('REQUEST_CLOSED', `요청 #${rid} 은 처리 중이 아닙니다(${x.status})`, 409);
        if (attempt != null && Number(attempt) !== (Number(x.attempt) || 1)) throw new ServiceError('ATTEMPT_CHANGED', `요청 #${rid} 이 다시 요청되어 시도 번호가 바뀌었습니다`, 409);
        if (!this._holds(x, user, session)) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 이 연결이 맡은 요청이 아닙니다`, 409);
        x.claim = { ...x.claim, expires: new Date(Date.now() + this._leaseMs()).toISOString() };
        return { status: x.status, attempt: x.attempt || 1, expires: x.claim.expires };
      });
      return r;
    });
  }

  /** 맡은 요청 확인(NOT_OWNER·REQUEST_CLOSED·ATTEMPT_CHANGED — HWPX MCP 와 같은 오류 이름). renew = 맡은 시간 늘리기(쓰기 때) */
  async _working(user, agent, id, rid, { session = null, attempt = null, renew = false } = {}) {
    const meta = await this._meta(user, id);
    const r = this._workingRequest(meta, rid, user, session, attempt);
    if (renew) await this.store.update(id, m => {
      const x = this._workingRequest(m, rid, user, session, attempt);
      x.claim.expires = new Date(Date.now() + this._leaseMs()).toISOString();
      return null;
    });
    return { meta, r, by: this.service.authorName(user, agent) };
  }

  _workingRequest(meta, rid, user, session, attempt) {
    const r = meta.requests?.find(q => q.rid === Number(rid));
    if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
    if (r.status !== 'working') throw new ServiceError('REQUEST_CLOSED', `요청 #${rid} 은 처리 중이 아닙니다(${r.status}) — 이 요청은 그만두세요`, 409);
    if (attempt != null && Number(attempt) !== (Number(r.attempt) || 1)) throw new ServiceError('ATTEMPT_CHANGED', `요청 #${rid} 이 다시 요청되어 시도 번호가 바뀌었습니다(지금 ${r.attempt || 1}) — 이 요청은 그만두세요`, 409);
    // 같은 사용자·같은 연결 세션이 맡은 요청만(실행기가 띄운 모델의 연결은 실행기와 같은 세션). 맡은 시간이 끝나 다른 연결이 이어받았으면 NOT_OWNER
    if (!this._holds(r, user, session)) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 ${r.handledBy || r.by} 이(가) 맡았습니다 — 이 요청은 그만두세요`, 409);
    return r;
  }

  /**
   * AI 의 GenOffice 도구 한 번(문서 = doc). 요청(rid)을 주면 그 요청에 묶고, 묻기 요청이면 편집 도구를 막는다.
   * 결과는 GenOffice 꼴 그대로(MCP content)
   */
  tool(user, agent, { doc, rid = null, name, args = {} }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      let by = this.service.authorName(user, agent);
      let mode = 'edit';
      const guard = rid == null ? null : m => this._workingRequest(m, rid, user, session, attempt);
      if (rid != null) { const w = await this._working(user, agent, doc, rid, { session, attempt, renew: name.endsWith('_apply') }); by = w.by; mode = w.r.mode; }
      else await this._meta(user, doc, name.endsWith('_apply') ? 'edit' : 'read');
      const err = (code, message) => ({ isError: true, content: [{ type: 'text', text: JSON.stringify({ status: 'error', error: code, message }) }] });
      if (mode === 'ask' && name.endsWith('_apply') && !args.dry_run) return err('ASK_MODE', '질문 요청에서는 문서를 고치지 않습니다 — 답만 finish 의 summary 로 남기세요');
      // AI 는 변경 추적을 반영·거절하지 않는다(2026-12-01 사용자 지시 — GenOffice 의 accept_changes·reject_changes 를 묶음에 넣으면 남의 제안까지 반영·거절됐다).
      // 반영·거절은 사람이 제안 카드에서 한다(서버 저장소의 [반영]·[거절]은 이 길을 거치지 않는다). 검사만(dry_run)도 막는다
      if (name === 'docs_apply') {
        let ops = args.ops;
        if (typeof ops === 'string') { try { ops = JSON.parse(ops); } catch { ops = null; } }
        const bad = Array.isArray(ops) ? ops.findIndex((o) => ['accept_changes', 'reject_changes'].includes(o?.op)) : -1;
        if (bad >= 0) return err('DECISION_OP', `ops[${bad}] ${ops[bad].op}: 변경 추적의 반영·거절은 사람이 합니다 — AI 는 이 op 를 쓸 수 없습니다`);
      }
      // 메모 op 만 든 묶음(add_comment·reply_comment·resolve_comment·addComment)은 제안이 아니라 바로 메모로(HWPX 의 AI 메모와 같음).
      // 검토 요청은 메모만 남긴다(server/chat.js 의 검토 모드와 같은 뜻)
      if (name.endsWith('_apply') && !args.dry_run) {
        const meta0 = await this.store.get(doc);
        const memoOnly = commentOnly(meta0.kind, args.ops);
        if (mode === 'review' && !memoOnly) return err('REVIEW_MODE', '검토 요청에서는 메모 op(add_comment·reply_comment·resolve_comment, PPTX addComment)만 씁니다 — 본문은 고치지 않습니다');
        if (memoOnly) {
          const done = await this.store.applyComments(doc, { tool: name, ops: args.ops, by, rid: rid == null ? null : Number(rid), guard });
          this._broadcast(doc, { action: 'memo', version: done.version, rid, by });
          return { content: [{ type: 'text', text: JSON.stringify({ status: 'ok', command: name, summary: `${done.memos} comment(s) added to the document (no proposal — comments are left directly)`, detail: done }) }] };
        }
      }
      const out = await callOfficeTool(this.store, name, { ...args, doc }, { by, rid: rid == null ? null : Number(rid), guard });
      if (name.endsWith('_apply') && !out.isError && !args.dry_run) {
        const pid = JSON.parse(out.content[0].text)?.detail?.proposal?.pid;
        if (pid != null) {
          if (rid != null) {
            await this.store.update(doc, (m) => {
              const r = (m.requests || []).find((q) => q.rid === Number(rid));
              if (r) { r.proposals = [...new Set([...(r.proposals || []), pid])]; r.open = (m.proposals || []).filter((p) => p.rid === r.rid && p.status === 'pending').length; }
              return null;
            });
          }
          const meta = await this.store.get(doc);
          this._broadcast(doc, { action: 'proposal', pid, status: 'pending', version: meta.version, rid, by });
        }
      }
      return out;
    });
  }

  /** [hwpx-cowork 2026-12-15] 이 시도의 done 을 한 번 되돌린다(점검 알림 — 시도마다 한 번). 이미 되돌렸으면 false(그 done 은 끝낸다) */
  bounceDone(user, agent, { doc, rid, summary = '' }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      await this._working(user, agent, doc, rid, { session, attempt });
      return this.store.update(doc, (m) => {
        const x = this._workingRequest(m, rid, user, session, attempt);
        const at = Number(x.attempt) || 1;
        if (x.doneBouncedAttempt === at) return false;
        x.doneBouncedAttempt = at; x.doneBounced = { attempt: at, summary: clip(summary, 4000) };
        return true;
      });
    });
  }

  /** 요청 끝(AI) — summary = 공유 요약(답). 제안이 없어도 끝낼 수 있다(질문·검토). failed = 실패로 닫기 */
  finish(user, agent, { doc, rid, summary = '', failed = false }, { session = null, attempt = null } = {}) {
    return this._run(async () => {
      const { by, meta } = await this._working(user, agent, doc, rid, { session, attempt });
      const r = await this.store.update(doc, (m) => {
        const x = this._workingRequest(m, rid, user, session, attempt);
        // [hwpx-cowork 2026-12-15] 기관 서식 점검이 이 시도의 done 을 한 번 되돌린 뒤 모델이 멈추면(실행기가 실패로 닫으면) 그 done 요약으로 완료한다 —
        // HWPX server/format-check-service.js _completeBounced 와 같은 뜻
        if (failed && x.doneBounced && x.doneBounced.attempt === (Number(x.attempt) || 1)) { failed = false; summary = x.doneBounced.summary; }
        delete x.doneBounced;
        x.status = failed ? 'failed' : 'done'; x.doneAt = nowIso(); x.aiSummary = clip(summary, 4000); x.handledBy = by;
        if (failed && !x.error) x.error = clip(summary, 400);
        delete x.claim;
        x.open = (m.proposals || []).filter((p) => p.rid === x.rid && p.status === 'pending').length;
        return { ...x };
      });
      this._broadcast(doc, { action: 'request', rid: r.rid, status: r.status, by });
      this._otelEnd(doc, meta?.kind, r);
      const { claim: _c, ...out } = r;
      return out;
    });
  }

  /**
   * 요청 내용(task 응답) — HWPX v3 task 와 같은 칸(2026-12-01): 지시·대상(문서 전체)·문서 얼개(map — 종류별 GenOffice 읽기 결과, server/office-mcp.js 가 만든다)·
   * 할 일(todo)·첨부 목록(글은 read(view='attachment'))·대화 맥락(앞 대화는 보내기를 켠 차례만)·이미 낸 결과
   */
  async brief(user, { doc, rid, map = null, more = null, todo = '' }) {
    const meta = await this._meta(user, doc);
    const r = (meta.requests || []).find((q) => q.rid === Number(rid));
    if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
    const hidden = !this._canSeeInstruction(user, r);
    let chat = null;
    if (r.chat && !hidden) { try { chat = this.chat.contextFor(this.adaptMeta(this.store.peekMeta(doc)), r); } catch { chat = null; } }
    if (!r.chat && !hidden && AGENCY_KINDS.has(meta.kind) && agencySkillOn()) {
      chat = r.pptxContext ? (r.pptxContext.instructions ? { instructions: r.pptxContext.instructions, mode: r.mode } : null) : this.chat.docContextFor(meta, r);
    } else if (!r.chat && !hidden && r.docContext?.instructions) chat = { instructions: r.docContext.instructions, mode: r.mode };
    const atts = (r.attachments || []).map((a) => {
      const e = (meta.attachments || []).find((x) => x.aid === a.aid);
      return dropEmpty({ id: a.aid, name: a.name, kind: a.kind, size: e?.size, chars: e?.text?.chars ?? null, deleted: e ? null : true });
    });
    // 이 요청에 붙지 않은 문서 첨부(앞 요청에 올린 자료 — 2026-12-02: 운영 o61374b670cbf #3 '첨부의 원본 테마…'는 앞 요청 #2 의 PPTX 를 가리켰는데
    // 요청 내용에 그 첨부가 없어 AI 가 '첨부를 찾을 수 없다'로 실패했다). 이름·종류·어느 요청에 붙었는지만 — 읽기는 read
    const mine = new Set((r.attachments || []).map((a) => a.aid));
    const firstReq = (aid) => (meta.requests || []).find((q) => (q.attachments || []).some((a) => a.aid === aid))?.rid ?? null;
    const others = (meta.attachments || []).filter((a) => !mine.has(a.aid)).map((a) => dropEmpty({ id: a.aid, name: a.name, kind: a.kind, size: a.size, chars: a.text?.chars ?? null, request: firstReq(a.aid) }));
    const props = (meta.proposals || []).filter((p) => p.rid === r.rid && !['rejected', 'undone'].includes(p.status));
    const files = resultIds(meta, r.rid);
    return dropEmpty({
      surface: 'office', kind: meta.kind, doc_id: doc, request_id: r.rid, attempt: Number(r.attempt) || 1, title: meta.title, status: r.status, mode: r.mode,
      ...(hidden ? { instruction_hidden: true } : { instruction: r.text || '', clarifications: answeredQuestions(r) }),
      // 숨긴 요청(남의 지시)이면 고른 글도 지시처럼 숨긴다
      target: hidden && r.target?.text ? { ...targetBrief(r.target), text: undefined } : targetBrief(r.target),
      chat: chat ? dropEmpty({ thread: chat.thread, mode: chat.mode, instructions: chat.instructions || null, history: chat.history?.length ? chat.history : null,
        earlier: !chat.history?.length && chat.earlier ? chat.earlier : null }) : null,
      attachments: atts,
      doc_attachments: others.length ? others : null,
      existing: props.length || (r.comments || []).length || files.length ? { proposals: props.length, memos: (r.comments || []).length, files, note: "이어받은 요청은 proposals와 attachments 보기에서 이미 낸 결과를 확인한다" } : null,
      summary: meta.summary || null, map, more, todo,
    });
  }

  /**
   * 편집기 이동용 얼개(답의 인용 링크 — 2026-12-03): PPTX 는 GenOffice 슬라이드 id(s_n — 파일 이름에서 나와 차례와 다를 수 있다) ↔ 편집기 차례.
   * 다른 종류는 이동에 얼개가 필요 없다(DOCX 블록 번호·XLSX 칸 주소를 편집기가 바로 안다)
   */
  async outline(user, id) {
    const meta = await this._meta(user, id, 'read');
    if (meta.kind !== 'pptx') return { kind: meta.kind, version: meta.version };
    const env = await this.store.read(id, 'slides_read', {});
    const pages = Array.isArray(env?.detail?.pages) ? env.detail.pages : [];
    return { kind: 'pptx', version: meta.version, slides: pages.filter((p) => Number.isInteger(p?.index) && typeof p?.id === 'string').map((p) => ({ index: p.index, id: p.id })) };
  }

  /** 이 문서의 제안 목록(read view='proposals') — 요청 번호를 주면 그 요청의 것만 */
  async proposalList(user, { doc, rid = null }) {
    const meta = await this._meta(user, doc);
    return (meta.proposals || []).filter((p) => rid == null || p.rid === Number(rid)).map((p) => dropEmpty({
      pid: p.pid, rid: p.rid ?? null, status: p.status, mode: p.mode, tool: p.tool, reason: p.reason || null, changes: (p.changes || []).length, at: p.at,
    }));
  }

  // ---------------------------------------------------------------- 실행기(server/worker.js office 갈래 — REST, 2026-12-01)

  /** 실행기가 맡은 요청의 상태만 { status, mine, attempt } — 처리 중 취소 확인·끝난 뒤 확인 */
  agentState(user, { doc, rid, session = null, detail = false }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const r = (meta.requests || []).find((q) => q.rid === Number(rid));
      if (!r) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      return { status: r.status, ...(r.clarifications?.length ? { askedAttempt: r.clarifications.at(-1).attempt } : {}), mine: this._holds(r, user, session), attempt: Number(r.attempt) || 1,
        // [2026-12-23] 실행기 세션(server/runner-sessions.js): 어느 대화의 차례인가 · 끝난 요청의 답(요청한 사람 본인에게만)
        ...(detail && r.by === user.name ? { thread: r.chat?.thread || null, title: meta.title || null, answer: ['done', 'failed'].includes(r.status) ? r.aiSummary || withSource(r.error, r.errorSource) || null : null } : {}) };
    });
  }

  /** 실행기가 처리하지 못했을 때(모델이 끝내기 없이 끝남·실행 실패) — 그 실행기 세션이 맡은 처리 중 요청만 실패로 */
  agentFail(user, agent, { doc, rid, session = null, attempt = null, error = '', source = null }) {
    return this._run(async () => {
      const meta = await this._meta(user, doc);
      const x0 = (meta.requests || []).find((q) => q.rid === Number(rid));
      if (!x0) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
      if (x0.status !== 'working') return { status: x0.status, changed: false };
      if (!this._holds(x0, user, session)) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 이 실행기가 맡은 요청이 아닙니다`, 409);
      const r = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x || x.status !== 'working' || !this._holds(x, user, session) || (attempt != null && Number(attempt) !== (x.attempt || 1))) return null;
        x.status = 'failed'; x.doneAt = nowIso(); x.error = clip(String(error || '실행기가 요청을 처리하지 못했습니다'), 400); delete x.claim;
        const said = cleanSource(source); if (said) x.errorSource = said; else delete x.errorSource;
        x.open = (m.proposals || []).filter((p) => p.rid === x.rid && p.status === 'pending').length;
        return { ...x };
      });
      if (r) { this._broadcast(doc, { action: 'request', rid: r.rid, status: r.status, by: this.service.authorName(user, agent) }); this._otelEnd(doc, meta.kind, r); }
      return { status: r ? r.status : 'unknown', changed: !!r };
    });
  }

  /** 실행기가 잰 사용량·모델(HWPX 실행기의 complete_request usage 와 같은 뜻) — 요청한 사람의 실행기만, 그 시도의 값으로 덮는다 */
  agentUsage(user, { doc, rid, attempt = null, usage = null, model = null, execution = null }) {
    return this._run(async () => {
      const meta0 = await this._meta(user, doc);
      let att = null;
      const out = await this.store.update(doc, (m) => {
        const x = (m.requests || []).find((q) => q.rid === Number(rid));
        if (!x) throw new ServiceError('NOT_FOUND', `요청 #${rid} 이 없습니다`, 404);
        att = Number(attempt) || Number(x.attempt) || 1;
        if (x.by !== user.name) throw new ServiceError('NOT_OWNER', `요청 #${rid} 은 ${x.by} 님의 요청입니다`, 403);
        if (attempt && x.clarifications?.some(q => q.attempt === attempt)) {
          if (usage) saveQuestionUsage(x, attempt, user.name, { usage, model });
          return { ok: true };
        }
        if (attempt != null && Number(attempt) !== (Number(x.attempt) || 1)) throw new ServiceError('ATTEMPT_CHANGED', '요청의 시도 번호가 바뀌었습니다', 409);
        const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : 0);
        if (usage && typeof usage === 'object') x.usage = { input: num(usage.input), output: num(usage.output), ...(usage.cacheRead != null ? { cacheRead: num(usage.cacheRead) } : {}), ...(usage.cacheWrite != null ? { cacheWrite: num(usage.cacheWrite) } : {}), attempt: Number(x.attempt) || 1 };
        if (model) x.model = clip(String(model), 200);
        if (execution) x.execution = clip(String(execution), 40);
        return { ok: true };
      });
      if (usage && typeof usage === 'object') this.service?.telemetry?.usage?.({ docId: doc, kind: meta0.kind, rid: Number(rid), attempt: att, usage, model });
      return out;
    });
  }
}

/** 비었거나 null 인 칸을 뺀다(HWPX brief 의 dropEmpty 와 같은 뜻) */
function dropEmpty(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length)));
}
