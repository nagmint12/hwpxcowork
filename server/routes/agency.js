// [hwpx-cowork] 2026-12-03 기관 서식 skill 화면 경로(사용자 지시 — 'skill 작성은 사용자에게 신뢰를 얻는 것도 중요하다').
// config.experiments.agencySkill 일 때만 server/index.js 가 단다(꺼지면 경로가 없다 — 기능 전과 같음).
//   GET  /api/chat/skills/:sid/agency      배운 것 확인: 예시 문서(가린 사본)·역할 스타일·구성 요소·칸 자리·가린 개인정보·용지·예시 요청·만든 예시
//   POST /api/chat/skills/:sid/template    { example? } → 묶음의 예시 문서를 내 개인 문서함에 '[템플릿] 이름' 문서로 — 사람이 저장된 예시를 직접 열어 본다
//   POST /api/chat/skills/:sid/sample      { prompt, label? } → 내 개인 문서함에 빈 새 문서 + 그 문서 대화에 이 skill 로 요청 — 실제로 만든 예시 확인
//   POST /api/docs/:id/attachments/from-doc { doc } → 문서함의 다른 문서(읽을 수 있는 것)를 이 문서의 첨부로 — 여러 예시로 배우기
// 예시 문서는 저장할 때 가린 사본(server/agency-skill.js maskPersonal)이다. 이 경로들은 그 사본을 그대로 보여 줄 뿐 새로 가리지 않는다.
import { openSkillArchive } from '../skill-archive.js';
import { TableLookSchema } from '../agency-look.js';
import { lookSummary } from '../../engine/agency/table-look.js';
import { HwpxDoc } from '../../engine/doc.js';
import { containerFromBytesSync } from '../../engine/toc.js';
import { pageNumberLabel, pageNumberValue, pageSetupLabel, pageSetupValue } from '../agency-macros.js';
import { ServiceError } from '../service.js';
import { fillAgencyTemplate, slotsForExample } from '../agency-example.js';
import { readPptxSkill, pptxResource } from '../pptx-skill-format.js';
import { readDocxSkill, docxResource } from '../docx-skill-format.js';   // [hwpx-cowork 2026-12-18] Word 기관 서식
import { FRAME_REGION_MAX } from '../../engine/agency/frame.js';
import { skillFrameOf } from '../agency-frame.js';   // [hwpx-cowork] 2026-12-22 문서 구조의 영역 번호·수준 = 쓰는 AI 와 서식 평가가 보는 틀
import { learningEvidence, compareLearning } from '../agency-inspection.js';
import { positionOf, renderDocPage } from '../mcp2/preview.js';
import { pptxSlideImage } from '../pptx-preview.js';
import { pptxMacroView } from '../../integrations/genoffice/pptx-agency.mjs';

const EX_RE = /^agency\/example(?:-(\d+))?\.hwpx$/;
const clip = (s, n) => { const a = [...String(s ?? '')]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };
const safeBase = (s) => String(s || '').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '문서';
// [hwpx-cowork] 2026-12-05 구판 스킬 확인 화면의 예시 HWPX 반복 압축 해제 방지(아카이브 sha 기준 LRU)
const statsCache = new Map();
function cachedExampleStats(sha, resource, readFn) {
  const key = sha ? `${sha}:${resource}` : null;
  if (key && statsCache.has(key)) { const v = statsCache.get(key); statsCache.delete(key); statsCache.set(key, v); return Promise.resolve(v); }
  return readFn().then((bytes) => {
    const s = exampleStats(bytes);
    if (key) { statsCache.set(key, s); if (statsCache.size > 64) statsCache.delete(statsCache.keys().next().value); }
    return s;
  });
}

/** 묶음 → { manifest, examples:[{ n, resource, file }] } */
async function openBundle(archive) {
  // [hwpx-cowork] 2026-12-04 확인·예시 열기도 v3와 같은 묶음 루트와 해제 한도를 쓴다.
  const zip = await openSkillArchive(archive, { bounded: true });
  const hasManifest = zip.resources.some(r => r.path === 'agency/manifest.json');
  const manifest = hasManifest ? JSON.parse((await zip.read('agency/manifest.json')).text) : {};
  // [hwpx-cowork] 2026-12-04 이전 판의 요약에는 원문 머리글이 있을 수 있다. 확인 응답은 구조값에서 다시 만든다.
  if (Array.isArray(manifest.tables) && manifest.tables.length) {
    const looks = zip.resources.some(r => r.path === 'agency/looks.json') ? JSON.parse((await zip.read('agency/looks.json')).text) : {};
    for (const t of manifest.tables) {
      const parsed = looks && Object.hasOwn(looks, t.name) && TableLookSchema.safeParse(looks[t.name]);
      t.summary = parsed?.success ? lookSummary(parsed.data) : '';
    }
  }
  const examples = zip.resources.flatMap(({ path }) => {
    const m = EX_RE.exec(path);
    return m ? [{ n: Number(m[1] || 1), resource: path, read: async () => (await zip.read(path)).bytes }] : [];
  }).sort((a, b) => a.n - b.n);
  return { manifest, examples };
}

/** 예시 문서 한 개의 크기 요약(문단·표·그림·구역) — 보기만 */
function exampleStats(bytes) {
  try {
    const doc = new HwpxDoc(containerFromBytesSync(bytes));
    let paragraphs = 0; let tables = 0; let pictures = 0;
    for (const sec of doc.sections) {
      paragraphs += sec.bodyParas.length;
      tables += (sec.xml.match(/<hp:tbl\b/g) || []).length;
      pictures += (sec.xml.match(/<hp:pic\b/g) || []).length;
    }
    return { paragraphs, tables, pictures, sections: doc.sections.length };
  } catch { return { paragraphs: 0, tables: 0, pictures: 0, sections: 0 }; }
}

/** 지침 글에서 범위(s0/p1..s0/p3)를 부른 줄의 이름 — '제목 상자 = s0/p1..' 의 '제목 상자'(없으면 그 줄 머리) */
function partName(instructions, si, lo) {
  const re = new RegExp(`s${si}/p${lo}(?![\\d#/])`);
  for (const line of String(instructions || '').split(/\r?\n/)) {
    if (!re.test(line) || /^\s*(?:→|- s\d)/.test(line)) continue;
    const head = line.replace(/^[\s\-*·•\d.)]+/, '').split(/\s*(?:=|:|：|—|\(|s\d+\/p\d+)/)[0].replace(/[「」*`]/g, '').trim();
    if (head) return clip(head, 30);
  }
  return '';
}

/** manifest.parts(서버가 적은 '- s0/p1..s0/p3(표 1): 「…」' 줄) → 화면용 */
function partsOf(manifest, instructions) {
  const out = [];
  for (const line of Array.isArray(manifest.parts) ? manifest.parts : []) {
    const m = /^- (?:예시\s*(\d+)\s*:?\s*)?s(\d+)\/p(\d+)\.\.s\d+\/p(\d+)\(([^)]*)\)/.exec(String(line));
    if (!m) continue;
    const si = Number(m[2]); const lo = Number(m[3]); const hi = Number(m[4]);
    out.push({ name: partName(instructions, si, lo) || m[5], example: Number(m[1] || 1), from: `s${si}/p${lo}`, to: `s${si}/p${hi}`, kind: m[5] });
  }
  return out;
}

// [hwpx-cowork] 2026-12-04 사람에게는 한/글 화면 값(A4 · 20·15·10mm — 19.999 같은 HWPUNIT 환산 값을 보이지 않는다, server/agency-macros.js pageSetupLabel)
function paperText(manifest) {
  const list = (Array.isArray(manifest.paper) ? manifest.paper : []).map(pageSetupValue).filter(Boolean);
  const p = list[0]; if (!p) return '';
  return pageSetupLabel(p) + (list.length > 1 ? ` (구역 ${list.length}개 — ${list.slice(1).map((q) => `구역 ${q.section + 1} ${pageSetupLabel(q)}`).join(' / ')})` : '');
}
function pageNumberText(manifest) {
  return (Array.isArray(manifest.pageNumbers) ? manifest.pageNumbers : []).map(pageNumberValue).filter(Boolean)
    .map((v) => `구역 ${v.section + 1} ${pageNumberLabel(v)}`).join(' / ');
}

function observedStructure(frame) {
  if (!Array.isArray(frame?.regions)) return [];
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
  const label = (s, limit) => typeof s === 'string' ? clip(s, limit) : '';
  return frame.regions.slice(0, FRAME_REGION_MAX).filter(Boolean).map((r, i) => ({
    n: i + 1, name: label(r.name, 100) || `영역 ${i + 1}`, named: r.named === true,
    from: label(r.from, 40), to: label(r.to, 40), note: label(r.note, 500),
    start: ['page', 'section'].includes(r.start) ? r.start : null,
    optional: r.optional === true, repeat: r.repeat === true, varies: r.varies === true,
    paragraphs: count(r.stats?.paragraphs), blocks: count(r.stats?.blocks),
    levels: (Array.isArray(r.levels) ? r.levels : []).filter(l => typeof l?.role === 'string').map(l => ({
      level: count(l.level), role: label(l.role, 120), count: count(l.count),
      ...(/^s\d+\/p\d+$/.test(l.at) ? { at: label(l.at, 40) } : {}),
    })),
  }));
}

function templateSlots(manifest, n) {
  return slotsForExample(manifest.slots, n).filter(s => typeof s.name === 'string' && s.name && s.at);
}

export function installAgencyRoutes({ app, auth, wrap, chat, service }) {
  const nostore = (res) => res.set('Cache-Control', 'no-store');
  const fail = (code, message, status = 400) => new ServiceError(code, message, status);

  async function bundleOf(req) {
    const { doc, version } = req.query;
    const got = chat.skillWithArchive(req.user, req.params.sid, { docId: doc, version: version == null ? undefined : Number(version) });
    if (!got.view.agency || !got.archive) throw fail('NOT_AGENCY', `기관 서식 skill(예시 묶음이 있는 것)이 아닙니다 — 「${String(got.view.name || '').slice(0, 40)}」(${got.view.id})`);
    if (got.view.agency.format === 'pptx') {
      if (!service.office?.enabled) throw fail('OFFICE_OFF', 'PPT 편집기를 사용할 수 없습니다.', 404);
      const pptx = await readPptxSkill(got.archive);
      return { ...got, pptx };
    }
    if (got.view.agency.format === 'docx') {
      if (!service.office?.enabled) throw fail('OFFICE_OFF', 'Word 편집기를 사용할 수 없습니다.', 404);
      const docx = await readDocxSkill(got.archive);
      return { ...got, docx };
    }
    return { ...got, ...(await openBundle(got.archive)) };
  }
  const placeMine = (user) => ({ space: 'private', owner: user.name });
  // [hwpx-cowork] 2026-12-22 저장된 요약(manifest.frame)은 저장 때 번호·수준이다 — 문서 구조와 판 비교는 지금 엔진이 읽는 틀로 보인다(같은 창의 서식 평가와 번호가 같게).
  // 틀을 저장하지 않은 예전 묶음은 예전처럼 비워 두고, 틀을 읽지 못하면 저장된 요약
  const structureOf = async (archive, m) => {
    if (!Array.isArray(m.frame?.regions)) return [];
    let frame = null; try { frame = (await skillFrameOf(service, archive))?.frame || null; } catch { frame = null; }
    return observedStructure(frame || m.frame);
  };

  // [hwpx-cowork] 2026-12-19 L6 기관 서식 엔진 평가(server/agency-eval-service.js — COMMON §11 계약). 평가 작업자를 쓸 수 있는 서버에서만 길을 단다
  //   GET  /api/skills/:sid/evaluation[?full=1]   { status:'none'|'queued'|'running'|'done'|'failed', skill:{id,name,version,sha256}, at?, ms?, stale?, error?, result?, review? }
  //   POST /api/skills/:sid/evaluation { force? }  → 202 { status }(같은 묶음의 결과가 있고 force 가 아니면 그 결과의 status)
  //   PUT  /api/skills/:sid/evaluation/review { overall, items:[{region, verdict, note?}] } → { review } — 선택 기능, skill 의 판을 올리지 않는다
  // 권한: 그 skill 을 볼 수 있는 사람이 읽고(남의 개인 skill 은 404), 고칠 수 있는 사람이 실행·사용자 평가 쓰기. 같은 길을 /api/chat/skills/:sid/evaluation 으로도 받는다
  const evals = service.agencyEval;
  if (evals?.available) {
    for (const base of ['/api/skills/:sid/evaluation', '/api/chat/skills/:sid/evaluation']) {
      app.get(base, auth, wrap(async (req, res) => nostore(res).json(evals.statusOf(req.user, req.params.sid, { full: req.query.full === '1' || req.query.full === 'true' }))));
      app.post(base, auth, wrap(async (req, res) => {
        const force = req.body?.force;
        if (force != null && typeof force !== 'boolean') throw fail('BAD_ARGS', `force 는 true·false 입니다(받은 값의 꼴: ${typeof force})`);
        nostore(res).status(202).json(evals.run(req.user, req.params.sid, { force: force === true }));
      }));
      app.put(`${base}/review`, auth, wrap(async (req, res) => nostore(res).json(evals.saveReview(req.user, req.params.sid, req.body || {}))));
    }
  }

  app.get('/api/chat/skills/:sid/agency', auth, wrap(async (req, res) => {
    const b = await bundleOf(req);
    if (b.pptx) {
      const { manifest } = b.pptx;
      const samples = [];
      for (const s of (b.skill.agency.samples || []).filter(s => s.by === req.user.name).slice(0, 10)) {
        try { const doc = await service.office.get(req.user, s.doc); samples.push({ doc: doc.id, title: doc.title, at: s.at, prompt: s.prompt }); } catch { /* 지웠거나 접근권이 바뀐 예시 */ }
      }
      return nostore(res).json({ ...b.view, format: 'pptx', examples: manifest.examples.map((e, i) => ({ ...e, n: i + 1, resource: pptxResource(i + 1) })),
        macros: manifest.macros, styles: [], parts: [], samples, prompts: b.view.agency.prompts, masked: { total: manifest.examples.reduce((n, e) => n + e.masked, 0) } });
    }
    if (b.docx) {
      const { manifest } = b.docx;
      const samples = [];
      for (const s of (b.skill.agency.samples || []).filter(s => s.by === req.user.name).slice(0, 10)) {
        try { const doc = await service.office.get(req.user, s.doc); samples.push({ doc: doc.id, title: doc.title, at: s.at, prompt: s.prompt }); } catch { /* 지웠거나 접근권이 바뀐 예시 */ }
      }
      const pg = manifest.examples[0]?.page;
      return nostore(res).json({ ...b.view, format: 'docx', examples: manifest.examples.map((e, i) => ({ ...e, n: i + 1, resource: docxResource(i + 1) })),
        macros: manifest.macros, styles: (manifest.roles || []).map((r) => ({ name: r.name, from: r.from || null, example: 1 })), parts: [], samples, prompts: b.view.agency.prompts,
        masked: { total: manifest.examples.reduce((n, e) => n + (e.masked || 0), 0) },
        ...(pg?.width_mm ? { paper: `${pg.width_mm}×${pg.height_mm}mm` } : {}) });
    }
    const k = b.skill; const m = b.manifest;
    const labels = Array.isArray(m.examples) ? m.examples : [];
    const examples = [];
    const archiveSha = k.archive?.sha || null;
    for (const x of b.examples) {
      const metaEx = labels.find((e) => Number(e.n) === x.n);
      const stats = metaEx?.stats && typeof metaEx.stats.paragraphs === 'number'
        ? metaEx.stats
        : await cachedExampleStats(archiveSha, x.resource, x.read);
      const label = metaEx?.label || (x.n === 1 ? m.source?.label : '') || '';
      const slots = templateSlots(m, x.n);
      const fields = [...new Set(slots.map(s => s.name))].map(name => ({
        name, type: slots.filter(s => s.name === name).every(s => s.type === 'date') ? 'date' : 'text',
      }));
      examples.push({ n: x.n, resource: x.resource, label: clip(String(label).replace(/\.hwpx?$/i, ''), 60), ...stats, fields });
    }
    const masked = m.masked || {};
    const kinds = [masked.texts ? `본문 ${masked.texts}곳` : '', masked.meta ? `작성자 정보 ${masked.meta}개` : ''].filter(Boolean);
    // 만든 예시: 내가 만든 것 중 아직 있는(읽을 수 있는) 문서만
    const samples = (k.agency?.samples || []).filter((x) => x.by === req.user.name).filter((x) => {
      const meta = service._metaView(x.doc); return meta && service.library.canReadDoc(req.user, meta);
    }).slice(0, 10).map((x) => ({ doc: x.doc, title: service._metaView(x.doc)?.title || x.title, at: x.at, prompt: clip(x.prompt, 200) }));
    const view = b.view;
    const regions = await structureOf(b.archive, m);
    nostore(res).json({
      id: k.id, name: k.name, command: k.command || null, version: k.version || 1, canEdit: b.canEdit,
      examples, regions, previousVersions: b.previousVersions, evidence: learningEvidence(m, regions, examples),
      basis: m.frame?.basis ? {
        kind: ['form', 'example', 'mixed'].includes(m.frame.basis.kind) ? m.frame.basis.kind : null,
        observed: clip(m.frame.basis.observed, 500), suggested: clip(m.frame.basis.suggested, 500),
      } : null,
      styles: (Array.isArray(m.styles) ? m.styles : []).map((s) => ({ name: s.name, from: s.from || null, example: s.example || 1, font: s.font || null, sizePt: s.sizePt || null })),
      parts: partsOf(m, k.instructions),
      // [hwpx-cowork] 2026-12-03 표 꼴·그림(끼워 넣기 대신 — 서버가 예시에서 뽑은 꼴)
      // [hwpx-cowork] 2026-12-04 XML 뼈대: 이름·언제 쓰는지·구성·뺀 조판 부호(글 조각은 싣지 않는다 — 예시 글은 템플릿 열기로 본다)
      skeletons: (Array.isArray(m.skeletons) ? m.skeletons : []).map((k) => ({ name: clip(String(k.name || ''), 40), use: clip(String(k.use || ''), 200), example: Number(k.example) || 1, from: k.from || null, to: k.to || null,
        paragraphs: Number(k.paragraphs) || 0, tables: Number(k.tables) || 0, pictures: Number(k.pictures) || 0, stripped: (Array.isArray(k.stripped) ? k.stripped : []).map((x) => clip(String(x), 60)).slice(0, 10) })),
      tables: (Array.isArray(m.tables) ? m.tables : []).map((t) => ({ name: t.name, kind: t.kind || null, summary: clip(String(t.summary || ''), 160), from: t.from || null, example: t.example || 1 })),
      images: (Array.isArray(m.images) ? m.images : []).map((im) => ({ name: im.name, size: im.width_mm && im.height_mm ? `${Math.round(im.width_mm * 10) / 10}×${Math.round(im.height_mm * 10) / 10}mm` : '', from: im.from || null, example: im.example || 1 })),
      slots: (Array.isArray(m.slots) ? m.slots : []).map((s) => (typeof s === 'string' ? s : s?.name)).filter(Boolean),
      prompts: view.agency?.prompts || [],
      masked: { total: (masked.texts || 0) + (masked.meta || 0), kinds },
      paper: paperText(m),
      pageNumbers: pageNumberText(m),
      samples,
    });
  }));

  app.get('/api/chat/skills/:sid/agency/compare', auth, wrap(async (req, res) => {
    const b = await bundleOf(req);
    if (b.pptx || b.docx) throw fail('WRONG_KIND', '한글 기관 서식에서만 판을 비교할 수 있습니다.');
    const latest = b.skill.version || 1;
    const old = chat.skillForComparison(req.user, b.skill.id, latest, Number(req.query.previous));
    const previous = await openBundle(old.archive);
    const project = async (k, m, archive) => ({
      name: k.name, version: k.version || 1, instructions: k.instructions, manifest: m,
      regions: await structureOf(archive, m), paper: paperText(m), numbering: pageNumberText(m),
    });
    nostore(res).json(compareLearning(await project(old, previous.manifest, old.archive), await project(b.skill, b.manifest, b.archive)));
  }));

  let rendering = 0;
  // [hwpx-cowork 2026-12-16] PPT 기관 서식 — 예시 장 미리보기(page = 장 번호, 1부터)와 매크로 단추 그림(GET …/agency/macro-thumb?name=)
  //  그리기는 /mcp/pptx read(view='preview') 와 같은 작업자(server/pptx-preview.js — GenOffice 배치 + resvg)
  async function pptxSlideJson(b, res, { example = 1, slide = 0, width = 820, boxes = null, extra = {} } = {}) {
    let bytes; try { bytes = await b.pptx.example(example); } catch { throw fail('NO_EXAMPLE', '해당 예시 문서가 없습니다.', 404); }
    try {
      const img = await pptxSlideImage(bytes, { slide, width, boxes });
      nostore(res).json({ version: b.skill.version || 1, example, page: slide + 1, pages: img.count, format: 'pptx', ...extra, png: img.png.toString('base64') });
    } catch (e) {
      if (e.code === 'PAGE_RANGE') throw fail('PAGE_RANGE', e.message);
      if (e.code === 'PREVIEW_TIMEOUT') throw fail('PREVIEW_TIMEOUT', '예시 장을 그리는 시간이 길어졌습니다. 다시 시도해 주세요.', 504);
      if (e.code === 'PREVIEW_UNAVAILABLE') throw fail('PREVIEW_UNAVAILABLE', e.message, 404);
      throw e;
    }
  }
  app.get('/api/chat/skills/:sid/agency/macro-thumb', auth, wrap(async (req, res) => {
    const b = await bundleOf(req);
    if (!b.pptx) throw fail('WRONG_KIND', 'PPT 기관 서식의 매크로에만 단추 그림이 있습니다.');
    const m = b.pptx.manifest.macros.find((x) => x.name === String(req.query.name ?? ''));
    if (!m) throw fail('NO_MACRO', `매크로 「${clip(String(req.query.name ?? ''), 40)}」가 없습니다(있는 매크로: ${b.pptx.manifest.macros.map((x) => x.name).slice(0, 12).join(', ') || '없음'})`, 404);
    const w = Number(req.query.w ?? 320);
    if (!Number.isSafeInteger(w) || w < 80 || w > 960) throw fail('BAD_ARGS', '그림 폭 w 는 80~960 입니다.');
    let bytes; try { bytes = await b.pptx.example(m.example ?? 1); } catch { throw fail('NO_EXAMPLE', '해당 예시 문서가 없습니다.', 404); }
    const v = await pptxMacroView(bytes, m);
    return pptxSlideJson(b, res, { example: m.example ?? 1, slide: v.slide, width: w, boxes: v.boxes, extra: { macro: m.name, kind: m.elements ? 'pptx_elements' : 'pptx_slide' } });
  }));

  app.get('/api/chat/skills/:sid/agency/preview', auth, wrap(async (req, res) => {
    const { at, page, example } = req.query;
    if (at != null && (typeof at !== 'string' || !at || at.length > 100 || page != null)) throw fail('BAD_ARGS', '문단 주소나 쪽 번호 중 하나를 지정하세요.');
    const n = Number(example ?? 1);
    const p = Number(page ?? 1);
    if (!Number.isSafeInteger(n) || n < 1 || !Number.isSafeInteger(p) || p < 1) throw fail('BAD_ARGS', '예시와 쪽은 1부터 시작합니다.');
    const b = await bundleOf(req);
    if (b.docx) throw fail('NO_PREVIEW', 'Word 예시는 [템플릿 열기]로 열어 확인합니다.', 400);
    if (b.pptx) {
      if (at != null) throw fail('BAD_ARGS', 'PPT 예시는 장 번호(page)로 봅니다.');
      if (n > b.pptx.manifest.examples.length) throw fail('NO_EXAMPLE', '해당 예시 문서가 없습니다.', 404);
      return pptxSlideJson(b, res, { example: n, slide: p - 1, width: 820 });
    }
    const x = b.examples?.find(x => x.n === n);
    if (!x) throw fail('NO_EXAMPLE', '해당 예시 문서가 없습니다.', 404);
    if (rendering >= 2) throw fail('PREVIEW_BUSY', '다른 예시를 그리고 있습니다. 잠시 후 다시 시도해 주세요.', 429);
    rendering++;
    try {
      const bytes = await x.read();
      const pos = at ? await positionOf(new HwpxDoc(containerFromBytesSync(bytes)), at) : null;
      if (pos?.error) throw fail('BAD_ARGS', pos.error);
      const img = await renderDocPage(bytes, { page: p - 1, pos, widthPx: 820, cfg: service.cfg, timeoutMs: 20000 });
      if (img.png.length > 4 * 1024 * 1024) throw fail('TOO_LARGE', '쪽 그림이 커서 미리볼 수 없습니다. 템플릿에서 확인해 주세요.', 413);
      nostore(res).json({ version: b.skill.version || 1, example: n, page: img.page + 1, pages: img.pages,
        at: pos?.ref || null, png: img.png.toString('base64') });
    } catch (e) {
      if (e.code === 'PAGE_RANGE') throw fail('PAGE_RANGE', e.message);
      if (e.code === 'PREVIEW_TIMEOUT') throw fail('PREVIEW_TIMEOUT', '예시 쪽을 그리는 시간이 길어졌습니다. 다시 시도해 주세요.', 504);
      throw e;
    } finally { rendering--; }
  }));

  app.post('/api/chat/skills/:sid/template', auth, wrap(async (req, res) => {
    const b = await bundleOf(req);
    const want = Number(req.body?.example ?? 1);
    if (b.pptx) {
      const doc = await service.office.upload(req.user, { name: safeBase('[템플릿] ' + b.skill.name) + '.pptx', bytes: await b.pptx.example(want), target: placeMine(req.user) });
      return nostore(res).json({ doc: { id: doc.id, title: doc.title } });
    }
    if (b.docx) {
      let bytes; try { bytes = await b.docx.example(want); } catch { throw fail('NO_EXAMPLE', `이 skill 묶음에 예시 ${want} 이 없습니다(예시 ${b.docx.manifest.examples.length}개)`, 404); }
      const doc = await service.office.upload(req.user, { name: safeBase('[템플릿] ' + b.skill.name) + '.docx', bytes, target: placeMine(req.user) });
      return nostore(res).json({ doc: { id: doc.id, title: doc.title } });
    }
    const fields = req.body?.fields;
    const x = b.examples.find((e) => e.n === want);
    if (!x) throw fail('NO_EXAMPLE', `이 skill 묶음에 예시 문서가 없습니다(받은 예시 ${want} — 있는 예시: ${b.examples.map((e) => e.n).join(', ') || '없음'})`, 404);
    const title = clip(`[템플릿] ${b.skill.name}${x.n > 1 ? ` 예시 ${x.n}` : ''}`, 80);
    const source = await x.read();
    const slots = templateSlots(b.manifest, x.n).filter(s => req.body?.partial !== true || Object.hasOwn(fields ?? {}, s.name));
    const bytes = fields === undefined ? source : fillAgencyTemplate(source, slots, fields, { expandParagraphs: req.body?.expandParagraphs === true });
    const doc = await service.createDocument({ fileName: `${safeBase(title)}.hwpx`, title, bytes, user: req.user, location: placeMine(req.user), note: `skill 「${b.skill.name}」 판 ${b.skill.version || 1} 예시` });
    nostore(res).json({ doc: { id: doc.id, title: doc.title } });
  }));

  app.post('/api/chat/skills/:sid/sample', auth, wrap(async (req, res) => {
    const prompt = String(req.body?.prompt || '').replace(/\r\n/g, '\n').trim();
    if (!prompt) throw fail('NO_TEXT', '예시 요청 글이 필요합니다');
    const b = await bundleOf(req);
    const label = clip(String(req.body?.label || '').trim() || prompt.replace(/\s+/g, ' '), 30);
    if (b.pptx || b.docx) {
      const office = service.office;
      const doc = await office.createBlank(req.user, { kind: b.docx ? 'docx' : 'pptx', title: clip(`[예시] ${b.skill.name} — ${label}`, 80), target: placeMine(req.user) });
      await office.chat.setDocAgencySkill(doc.id, req.user, b.skill.id);
      const sent = await office.chat.send(doc.id, req.user, { text: prompt, mode: 'edit', skills: [b.skill.id], thread: 'main' });
      chat.noteAgencySample(b.skill.id, req.user, { doc: doc.id, title: doc.title, prompt });
      return nostore(res).json({ doc: { id: doc.id, title: doc.title }, request: { rid: sent.request?.rid }, route: sent.route, queued: sent.queued, hint: sent.hint });
    }
    // 예시 문서는 skill 을 시험하는 문서 — 사람마다 다른 새 문서 기본 스타일(server/new-doc-style.js) 대신 늘 표준서식 틀에서 시작한다(2026-12-10)
    const doc = await service.createBlankDocument({ title: clip(`[예시] ${b.skill.name} — ${label}`, 80), user: req.user, location: placeMine(req.user), style: 'standard' });
    let sent;
    try {
      if (req.query.doc) await chat.setDocAgencySkill(doc.id, req.user, b.skill.id);
      sent = await chat.send(doc.id, req.user, { text: prompt, mode: 'edit', skills: [b.skill.id], thread: 'main' });
    }
    catch (e) { e.doc = { id: doc.id, title: doc.title }; throw e; }
    try { chat.noteAgencySample(b.skill.id, req.user, { doc: doc.id, title: doc.title, prompt }); } catch { /* 기록 실패는 문서·요청과 무관 */ }
    nostore(res).json({ doc: { id: doc.id, title: doc.title }, request: sent.request ? { rid: sent.request.rid, status: sent.request.status } : null, route: sent.route, queued: sent.queued, hint: sent.hint });
  }));

  app.post('/api/docs/:id/attachments/from-doc', auth, wrap(async (req, res) => {
    const src = String(req.body?.doc || '');
    const meta = src ? service._metaView(src) : null;
    if (!meta || !service.library.canReadDoc(req.user, meta)) throw fail('NO_DOC', '더할 문서가 없거나 읽을 권한이 없습니다', 404);
    if (src === req.params.id) throw fail('SAME_DOC', '이 문서는 이미 예시입니다 — 다른 문서를 고르세요');
    const { bytes } = await service.workingSnapshot(src);
    nostore(res).json(await service.addAttachment(req.params.id, { name: `${safeBase(meta.title)}.hwpx`, bytes: Buffer.from(bytes) }, req.user));
  }));
}
