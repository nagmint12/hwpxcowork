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

export function installAgencyRoutes({ app, auth, wrap, chat, service }) {
  const nostore = (res) => res.set('Cache-Control', 'no-store');
  const fail = (code, message, status = 400) => new ServiceError(code, message, status);

  async function bundleOf(user, sid) {
    const got = chat.skillWithArchive(user, sid);
    if (!got.view.agency || !got.archive) throw fail('NOT_AGENCY', '기관 서식 skill(예시 묶음이 있는 것)이 아닙니다');
    if (got.view.agency.format === 'pptx') {
      if (!service.office?.enabled) throw fail('OFFICE_OFF', 'PPT 편집기를 사용할 수 없습니다.', 404);
      const pptx = await readPptxSkill(got.archive);
      return { ...got, pptx };
    }
    return { ...got, ...(await openBundle(got.archive)) };
  }
  const placeMine = (user) => ({ space: 'private', owner: user.name });

  app.get('/api/chat/skills/:sid/agency', auth, wrap(async (req, res) => {
    const b = await bundleOf(req.user, req.params.sid);
    if (b.pptx) {
      const { manifest } = b.pptx;
      const samples = [];
      for (const s of (b.skill.agency.samples || []).filter(s => s.by === req.user.name).slice(0, 10)) {
        try { const doc = await service.office.get(req.user, s.doc); samples.push({ doc: doc.id, title: doc.title, at: s.at, prompt: s.prompt }); } catch { /* 지웠거나 접근권이 바뀐 예시 */ }
      }
      return nostore(res).json({ ...b.view, format: 'pptx', examples: manifest.examples.map((e, i) => ({ ...e, n: i + 1, resource: pptxResource(i + 1) })),
        macros: manifest.macros, styles: [], parts: [], samples, prompts: b.view.agency.prompts, masked: { total: manifest.examples.reduce((n, e) => n + e.masked, 0) } });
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
      examples.push({ n: x.n, resource: x.resource, label: clip(String(label).replace(/\.hwpx?$/i, ''), 60), ...stats });
    }
    const masked = m.masked || {};
    const kinds = [masked.texts ? `본문 ${masked.texts}곳` : '', masked.meta ? `작성자 정보 ${masked.meta}개` : ''].filter(Boolean);
    // 만든 예시: 내가 만든 것 중 아직 있는(읽을 수 있는) 문서만
    const samples = (k.agency?.samples || []).filter((x) => x.by === req.user.name).filter((x) => {
      const meta = service._metaView(x.doc); return meta && service.library.canReadDoc(req.user, meta);
    }).slice(0, 10).map((x) => ({ doc: x.doc, title: service._metaView(x.doc)?.title || x.title, at: x.at, prompt: clip(x.prompt, 200) }));
    const view = b.view;
    nostore(res).json({
      id: k.id, name: k.name, command: k.command || null, version: k.version || 1, canEdit: b.canEdit,
      examples,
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

  app.post('/api/chat/skills/:sid/template', auth, wrap(async (req, res) => {
    const b = await bundleOf(req.user, req.params.sid);
    const want = Number(req.body?.example || 1);
    if (b.pptx) {
      const doc = await service.office.upload(req.user, { name: safeBase('[템플릿] ' + b.skill.name) + '.pptx', bytes: await b.pptx.example(want), target: placeMine(req.user) });
      return nostore(res).json({ doc: { id: doc.id, title: doc.title } });
    }
    const fields = req.body?.fields;
    const x = b.examples.find((e) => e.n === want) || (fields === undefined ? b.examples[0] : null);
    if (!x) throw fail('NO_EXAMPLE', '이 skill 묶음에 예시 문서가 없습니다', 404);
    const title = clip(`[템플릿] ${b.skill.name}${x.n > 1 ? ` 예시 ${x.n}` : ''}`, 80);
    const source = await x.read();
    const slots = slotsForExample(b.manifest.slots, x.n).filter(s => s.name && s.at);
    const bytes = fields === undefined ? source : fillAgencyTemplate(source, slots, fields);
    const doc = await service.createDocument({ fileName: `${safeBase(title)}.hwpx`, title, bytes, user: req.user, location: placeMine(req.user), note: `skill 「${b.skill.name}」 판 ${b.skill.version || 1} 예시` });
    nostore(res).json({ doc: { id: doc.id, title: doc.title } });
  }));

  app.post('/api/chat/skills/:sid/sample', auth, wrap(async (req, res) => {
    const prompt = String(req.body?.prompt || '').replace(/\r\n/g, '\n').trim();
    if (!prompt) throw fail('NO_TEXT', '예시 요청 글이 필요합니다');
    const b = await bundleOf(req.user, req.params.sid);
    const label = clip(String(req.body?.label || '').trim() || prompt.replace(/\s+/g, ' '), 30);
    if (b.pptx) {
      const office = service.office;
      const doc = await office.createBlank(req.user, { kind: 'pptx', title: clip(`[예시] ${b.skill.name} — ${label}`, 80), target: placeMine(req.user) });
      await office.chat.setDocAgencySkill(doc.id, req.user, b.skill.id);
      const sent = await office.chat.send(doc.id, req.user, { text: prompt, mode: 'edit', skills: [b.skill.id], thread: 'main' });
      chat.noteAgencySample(b.skill.id, req.user, { doc: doc.id, title: doc.title, prompt });
      return nostore(res).json({ doc: { id: doc.id, title: doc.title }, request: { rid: sent.request?.rid }, route: sent.route, queued: sent.queued, hint: sent.hint });
    }
    const doc = await service.createBlankDocument({ title: clip(`[예시] ${b.skill.name} — ${label}`, 80), user: req.user, location: placeMine(req.user) });
    let sent;
    try { sent = await chat.send(doc.id, req.user, { text: prompt, mode: 'edit', skills: [b.skill.id], thread: 'main' }); }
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
