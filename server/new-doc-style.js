// [hwpx-cowork] 2026-12-10 새 문서 기본 스타일 목록(사용자 지시 — '사용자가 지정한 기본 스타일 목록을 그대로 쓰고 기본 글꼴은 그 목록의 바탕글로',
// '지금처럼 글꼴을 하나씩 지정하는 것은 말이 안 된다'). 결정: 사용자별 + 관리자가 정한 서버 기본, 둘 다 없으면 표준서식(server/templates/blank.hwpx).
// 고를 수 있는 것 = 지금 문서의 스타일 목록 — 그 문서의 머리(스타일·글자·문단·테두리 모양·글꼴·번호)와 본문이 가장 긴 구역의 쪽 설정을 그대로 두고
// 본문은 바탕글 빈 문단 하나로 바꾼 HWPX(templateFromDoc)를 저장해 둔다. 새 문서(문서함 [새 문서로 시작]·편집기 [새 문서]·MCP create_document)는 그 바이트로 만든다.
//   저장: <dataDir>/new-doc-style/<열쇠>.hwpx + .json(제목·문서 id·지정한 사람·때·바탕글 글꼴·크기·스타일 수·용지), 열쇠 = 'server' | 'u-' + 이름 sha256 앞 32자
//   GET    /api/me/new-doc-style            → { mine, server, standard, effective }
//   PUT    /api/me/new-doc-style  {docId}   → 그 문서(읽기 권한)의 스타일 목록을 내 기본으로
//   DELETE /api/me/new-doc-style            → 내 기본 지우기(서버 기본 → 표준서식)
//   PUT/DELETE /api/admin/new-doc-style     → 서버 기본(관리자만)
// [hwpx-cowork] 2026-12-20 사용자 지시 — 만든 서식묶음(기관 서식 skill)으로 새 문서 시작, 표준서식도 서식묶음 하나:
//   GET 응답에 bundles:[{id,name,version,description?}](기관 서식 켬일 때만) · 새 문서 style 'skill:<id>' = 그 서식묶음 예시 1 의 스타일 목록·쪽 설정만 든 빈 문서
//   (templateFromDoc — '문서 → 빈 틀'과 같은 길) + 그 문서에 그 서식묶음 지정(server/service.js createBlankDocument)
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { elements, removeElements } from '../engine/page-layout.js';
import { ServiceError } from './service.js';
import { writeFileAtomic } from './store.js';
import { removeFile } from './fs-safe.js';
import { agencySkillOn } from './agency-flag.js';
import { openSkillArchive } from './skill-archive.js';

const STANDARD_HWPX = fileURLToPath(new URL('./templates/blank.hwpx', import.meta.url));
export const NEW_DOC_STYLE_CHOICES = ['mine', 'server', 'standard'];
const MAX_TEMPLATE = 32 * 1024 * 1024;   // 머리·쪽 설정만 남긴 틀 — 머리에 든 그림(테두리 채우기)까지 넉넉히
const LANG_FACE = 'HANGUL';
export const BUNDLE_STYLE = /^skill:(.+)$/;   // [2026-12-20] 새 문서 style 'skill:<서식묶음 id>'
const EXAMPLE_RE = /^agency\/example(?:-(\d+))?\.hwpx$/;   // 묶음 안 예시(server/routes/agency.js EX_RE 와 같다)
const quoteVal = (v) => `「${[...String(v ?? '')].slice(0, 40).join('')}」`;

/** 문서의 바탕글(없으면 스타일 0) */
function normalStyle(doc) { return doc.header.style({ name: '바탕글' }) || doc.header.style({ id: 0 }); }

/** 바탕글 글자 모양의 한글 글꼴·크기(pt), 스타일 수, 용지(mm) — 화면에 보일 요약 */
export function describeTemplate(doc) {
  const st = normalStyle(doc);
  let face = null; let sizePt = null;
  if (st) {
    const cp = doc.header.block('charPr', st.charPr) || '';
    const h = /\bheight="(\d+)"/.exec(cp); if (h) sizePt = Number(h[1]) / 100;
    const ref = elements(cp, 'hh:fontRef')[0]?.attrs?.hangul;
    const group = elements(doc.header.xml, 'hh:fontface').find((g) => g.attrs.lang === LANG_FACE);
    if (group && ref != null) face = elements(group.xml, 'hh:font').find((f) => f.attrs.id === String(ref))?.attrs?.face ?? null;
  }
  let styles = 0; try { styles = doc.formattingCatalog().styles.length; } catch { styles = elements(doc.header.xml, 'hh:style').length; }
  let paper = null;
  const page = elements(doc.sections[0]?.xml || '', 'hp:pagePr')[0];
  if (page) {
    const w = Number(page.attrs.width); const hgt = Number(page.attrs.height);
    const land = page.attrs.landscape === 'NARROWLY' || page.attrs.landscape === 'LANDSCAPE';
    const mm = (v) => Math.round((v / 7200) * 25.4 * 10) / 10;
    if (w > 0 && hgt > 0) paper = { widthMm: mm(land ? hgt : w), heightMm: mm(land ? w : hgt) };
  }
  return { normal: st ? { name: '바탕글', face, sizePt } : null, styles, paper };
}

/**
 * 문서 → 새 문서 틀(HWPX 바이트). 머리(header.xml)는 그대로(변경 추적 기록만 비움), 본문이 가장 긴 구역의 구역 정의(secPr — 바탕쪽은 뺌, 쪽 번호는 이어서)·
 * 단 정의(colPr)로 구역 하나, 본문 = 바탕글 빈 문단 하나(구역·단 정의는 글 없는 전용 run — 같은 run 에 빈 hp:t 를 두면 한/글이 용지를 초기화한다,
 * server/templates/README.md). 머리가 가리키는 그림(테두리 채우기)만 남기고 본문 그림·미리보기·바탕쪽·차트·문서 제목 메타데이터는 뺀다.
 * scripts/build-blank-template.mjs(표준서식 틀)과 같은 꼴
 */
export async function templateFromDoc(bytes) {
  const doc = await HwpxDoc.load(bytes);
  if (!doc.sections.length) throw new ServiceError('BAD_TEMPLATE', '구역이 없는 문서입니다', 400);
  let sec = doc.sections[0];
  for (const s of doc.sections) if (s.bodyParas.length > sec.bodyParas.length) sec = s;   // 본문이 가장 긴 구역(표지·간지 구역보다 본문 구역의 쪽 설정)
  const open = sec.xml.indexOf('<hs:sec');
  if (open < 0) throw new ServiceError('BAD_TEMPLATE', '구역 머리를 찾지 못했습니다', 400);
  const head = sec.xml.slice(0, sec.xml.indexOf('>', open) + 1);
  const secPr = elements(sec.xml, 'hp:secPr')[0];
  if (!secPr) throw new ServiceError('BAD_TEMPLATE', '구역 정의(용지)를 찾지 못했습니다', 400);
  const prop = removeElements(secPr.xml, 'hp:masterPage').replace(/masterPageCnt="\d+"/, 'masterPageCnt="0"').replace(/(<hp:startNum\b[^>]*\bpage=")\d+"/, '$10"');
  const colPr = elements(sec.xml, 'hp:colPr')[0]?.xml || '<hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/>';
  const style = normalStyle(doc);
  if (!style) throw new ServiceError('BAD_TEMPLATE', '스타일이 없는 문서입니다', 400);
  const para = `<hp:p id="0" paraPrIDRef="${style.paraPr}" styleIDRef="${style.styleId}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${style.charPr}">${prop}<hp:ctrl>${colPr}</hp:ctrl></hp:run><hp:run charPrIDRef="${style.charPr}"><hp:t/></hp:run></hp:p>`;
  doc.sections = [new Section(head + para + '</hs:sec>', 0)];
  doc._rewriteSectionFiles();
  // 머리가 가리키는 바이너리(테두리·배경 그림 채우기)는 남긴다
  const keepIds = new Set([...doc.header.xml.matchAll(/\bbinaryItemIDRef="([^"]+)"/g)].map((m) => m[1]));
  let hpf = doc.container.getText('Contents/content.hpf');
  const keepHref = new Set(elements(hpf, 'opf:item').filter((e) => keepIds.has(e.attrs.id)).map((e) => e.attrs.href));
  const drop = (name) => /^(BinData\/|Preview\/)|^Contents\/(masterpage|chart)/i.test(name) && !keepHref.has(name);
  for (const name of [...doc.container.files.keys()]) if (drop(name)) doc.container.remove(name);
  hpf = removeElements(hpf, 'opf:item', (e) => drop(e.attrs.href || ''));
  for (const tag of ['dc:title', 'dc:subject', 'dc:creator', 'dc:description', 'dc:lastsaveby', 'dc:date']) hpf = removeElements(hpf, tag);
  doc.container.setText('Contents/content.hpf', hpf);
  doc.container.setText('META-INF/container.rdf', '<?xml version="1.0" encoding="UTF-8"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2011/meta#Section"/></rdf:Description></rdf:RDF>');
  doc.container.setText('settings.xml', '<?xml version="1.0" encoding="UTF-8"?><ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>');
  doc.header.xml = doc.header.xml.replace(/<hh:trackChanges\b[\s\S]*?<\/hh:trackChanges>/g, '<hh:trackChanges itemCnt="0"/>').replace(/<hh:trackChangeAuthors\b[\s\S]*?<\/hh:trackChangeAuthors>/g, '<hh:trackChangeAuthors itemCnt="0"/>');
  const out = await doc.save();
  if (out.length > MAX_TEMPLATE) throw new ServiceError('TEMPLATE_TOO_BIG', '스타일 목록이 너무 큽니다(머리에 든 그림이 큼)', 413);
  return { bytes: out, info: describeTemplate(await HwpxDoc.load(out)) };
}

/**
 * 저장소. service = 문서 서비스(assertDocRead·workingSnapshot·_metaView) — 지정할 때 그 문서를 읽는다
 */
export function createNewDocStyles({ dataDir, service }) {
  const dir = path.join(dataDir, 'new-doc-style');
  const keyOf = (who) => (who === 'server' ? 'server' : `u-${createHash('sha256').update(String(who)).digest('hex').slice(0, 32)}`);
  const files = (who) => { const k = keyOf(who); return { bytes: path.join(dir, `${k}.hwpx`), meta: path.join(dir, `${k}.json`) }; };
  const readMeta = (who) => {
    try { return JSON.parse(fs.readFileSync(files(who).meta, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const readBytes = (who) => { try { return fs.readFileSync(files(who).bytes); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  let standardInfo = null;
  const standard = async () => (standardInfo ??= { title: '표준서식', ...describeTemplate(await HwpxDoc.load(fs.readFileSync(STANDARD_HWPX))) });
  const shown = (m) => (m ? { title: m.title, docId: m.docId, by: m.by, at: m.at, normal: m.normal, styles: m.styles, paper: m.paper } : null);

  /** 이 사람에게 쓰일 차례: 내 기본 → 서버 기본 → 표준서식 */
  async function view(user) {
    const mine = user?.name ? readMeta(user.name) : null; const server = readMeta('server');
    // [2026-12-20] 서식묶음 목록 — 기관 서식이 꺼진 서버는 칸을 싣지 않는다(응답이 기능 전과 같게)
    let bundles = null; if (agencySkillOn() && service?.chat?.formatBundles) { try { bundles = service.chat.formatBundles(user); } catch { bundles = []; } }
    return { mine: shown(mine), server: shown(server), standard: await standard(), effective: mine ? 'mine' : server ? 'server' : 'standard', ...(bundles ? { bundles } : {}) };
  }

  // [2026-12-20] 서식묶음 → 빈 문서 틀. 같은 묶음(sha)은 다시 만들지 않는다(8개까지 기억)
  const bundleCache = new Map();
  /** style 'skill:<id>' 의 바이트 → { bytes, skill:{id,name,version} }. 기관 서식이 꺼졌거나 볼 수 없는·예시가 없는 skill 이면 오류(문서를 만들기 전) */
  async function bundleBytes(user, sid) {
    if (!agencySkillOn() || !service?.chat?.skillWithArchive) throw new ServiceError('BAD_NEW_DOC_STYLE', `기관 서식 기능이 꺼진 서버입니다(받은 style: ${quoteVal('skill:' + sid)}) — mine·server·standard 중 하나를 고릅니다`, 400);
    let got;
    try { got = service.chat.skillWithArchive(user, sid); }
    catch (e) { if (e?.status === 404 || e?.code === 'NO_SKILL') throw new ServiceError('NO_FORMAT_BUNDLE', `기관 서식 ${quoteVal(sid)} 이 없거나 이 사람에게 보이지 않습니다(받은 style: ${quoteVal('skill:' + sid)})`, 404); throw e; }
    const k = got.skill; const v = got.view || {};
    const label = `${quoteVal(k.name)}(${k.id})`;
    if (!v.agency || !got.archive) throw new ServiceError('NOT_FORMAT_BUNDLE', `${label}은 예시 묶음이 든 기관 서식 skill 이 아닙니다 — 새 문서를 시작할 수 없습니다`, 400);
    if ((v.agency.format || 'hwpx') !== 'hwpx') throw new ServiceError('NOT_FORMAT_BUNDLE', `${label}은 ${String(v.agency.format).toUpperCase()} 기관 서식이라 한/글(HWPX) 새 문서를 만들지 않습니다`, 400);
    if (k.macrosOnly) throw new ServiceError('NOT_FORMAT_BUNDLE', `${label}은 매크로만 담은 묶음이라 예시 문서가 없습니다 — 새 문서를 시작할 수 없습니다`, 400);
    const sha = k.archive?.sha || null;
    let made = sha ? bundleCache.get(sha) : null;
    if (!made) {
      const zip = await openSkillArchive(got.archive, { bounded: true });
      const ex = zip.resources.map((r) => ({ path: r.path, m: EXAMPLE_RE.exec(r.path) })).filter((x) => x.m).sort((a, b) => Number(a.m[1] || 1) - Number(b.m[1] || 1))[0];
      if (!ex) throw new ServiceError('NO_EXAMPLE', `${label}의 묶음에 예시 문서가 없습니다 — 새 문서를 시작할 수 없습니다`, 404);
      made = await templateFromDoc((await zip.read(ex.path)).bytes);
      if (sha) { bundleCache.set(sha, made); while (bundleCache.size > 8) bundleCache.delete(bundleCache.keys().next().value); }
    }
    return { bytes: Buffer.from(made.bytes), skill: { id: k.id, name: k.name, version: k.version || 1 } };
  }

  /** 새 문서에 쓸 바이트. choice 를 주면 그것(없으면 오류), 주지 않으면 view 의 effective */
  function bytesFor(user, choice = null) {
    if (choice != null && !NEW_DOC_STYLE_CHOICES.includes(choice)) throw new ServiceError('BAD_NEW_DOC_STYLE', `style 은 mine·server·standard${agencySkillOn() ? "·'skill:<기관 서식 id>'" : ''} 중 하나입니다(받은 값: ${String(choice).slice(0, 40)})`, 400);   // [2026-12-20] 서식묶음은 bundleBytes
    const order = choice ? [choice] : ['mine', 'server', 'standard'];
    for (const c of order) {
      if (c === 'standard') return { kind: 'standard', bytes: fs.readFileSync(STANDARD_HWPX) };
      if (c === 'mine' && !user?.name) continue;
      const b = readBytes(c === 'mine' ? user.name : 'server');
      if (b) return { kind: c, bytes: b };
      if (choice) throw new ServiceError('NO_NEW_DOC_STYLE', c === 'mine' ? '내 새 문서 기본 스타일이 없습니다' : '서버 새 문서 기본 스타일이 없습니다', 404);
    }
    return { kind: 'standard', bytes: fs.readFileSync(STANDARD_HWPX) };
  }

  /** 문서 id 의 지금 작업본에서 틀을 만들어 who('server' 또는 사람 이름)의 기본으로 */
  async function setFromDoc(who, docId, user) {
    if (typeof docId !== 'string' || !docId) throw new ServiceError('BAD_NEW_DOC_STYLE', 'docId 가 필요합니다', 400);
    service.assertDocRead(docId, user);
    const meta = service._metaView(docId);
    if (!meta) throw new ServiceError('NO_DOC', '문서가 없습니다', 404);
    const { bytes } = await service.workingSnapshot(docId);
    const made = await templateFromDoc(bytes);
    fs.mkdirSync(dir, { recursive: true });
    const f = files(who);
    writeFileAtomic(f.bytes, Buffer.from(made.bytes));
    const m = { title: String(meta.title || meta.fileName || docId).slice(0, 200), docId, by: user.name, at: new Date().toISOString(), ...made.info };
    writeFileAtomic(f.meta, JSON.stringify(m));
    return shown(m);
  }

  function clear(who) { const f = files(who); for (const p of [f.meta, f.bytes]) removeFile(p); }

  return { view, bytesFor, bundleBytes, setFromDoc, clear, dir };
}

/** 길 — features.newDocStyle 은 index.js 의 /api/config 가 알린다 */
export function installNewDocStyleRoutes({ app, auth, wrap, styles }) {
  const no = (res) => res.set('Cache-Control', 'no-store');
  const admin = (req) => { if (req.user?.role !== 'admin') throw new ServiceError('FORBIDDEN', '관리자만 서버 기본을 정할 수 있습니다', 403); };
  app.get('/api/me/new-doc-style', auth, wrap(async (req, res) => no(res).json(await styles.view(req.user))));
  app.put('/api/me/new-doc-style', auth, wrap(async (req, res) => { await styles.setFromDoc(req.user.name, req.body?.docId, req.user); no(res).json(await styles.view(req.user)); }));
  app.delete('/api/me/new-doc-style', auth, wrap(async (req, res) => { styles.clear(req.user.name); no(res).json(await styles.view(req.user)); }));
  app.put('/api/admin/new-doc-style', auth, wrap(async (req, res) => { admin(req); await styles.setFromDoc('server', req.body?.docId, req.user); no(res).json(await styles.view(req.user)); }));
  app.delete('/api/admin/new-doc-style', auth, wrap(async (req, res) => { admin(req); styles.clear('server'); no(res).json(await styles.view(req.user)); }));
}
