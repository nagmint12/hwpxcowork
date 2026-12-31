import JSZip from 'jszip';
import files, { putFile, restore, persist, onDirty } from './files.js';
import { createRouter, errorResponse } from './router.js';
import { createMcp } from './mcp.js';
import { TutorialStore as Store } from '../../../server/tutorial-store.js';
import { editorEngine } from '../../../server/toc-engine.js';
import { Service } from '../../../server/service.js';
import { loadConfig } from '../../../server/config.js';
import { createTutorial } from '../../../server/tutorial.js';
import { createChat } from '../../../server/chat.js';
import { createAiRun } from '../../../server/ai-run.js';
import { createAiSessions, installAiSessionRoutes } from '../../../server/ai-sessions.js';
import { createWorkFiles } from '../../../server/work-files.js';
import { createNewDocStyles, installNewDocStyleRoutes } from '../../../server/new-doc-style.js';
import { installMotionRoutes } from '../../../server/motion-themes.js';
import { createFormatIndex } from '../../../server/format-index.js';
import { automationStatus } from '../../../server/automation-status.js';
import { installAgentRoutes } from '../../../server/routes/agents.js';
import { installChatRoutes } from '../../../server/routes/chat.js';
import { installAgencyRoutes } from '../../../server/routes/agency.js';
import { installFormatRoutes } from '../../../server/routes/formats.js';
import { installTutorialRoutes } from '../../../server/routes/tutorial.js';
import { installLibraryRoutes } from '../../../server/routes/library.js';
import { installCollabRoutes } from '../../../server/routes/collab.js';
import { installDocumentRoutes } from '../../../server/routes/documents.js';
import { KINDS, PRESETS } from '../../../server/memotext.js';
import { pdfToPptx } from './pdf-pptx.js';
import { installOffice } from 'office:routes';   // PPT — --with-office 로 지을 때만(build-worker.mjs)
import { seedExampleDocs, seedIds, retireExampleDocs, exampleAvailable, EXAMPLES_DIR, SEED_MARK, seedFormats } from '../../../server/example-docs.js';

const scope = new URL(self.registration.scope);
const user = { name: '내 문서', role: 'admin', token: 'browser' };
// 2026-12-23 내 PC의 Claude Code·Codex 연결(deploy/web-connector). 연결 프로그램을 한 번도 켜지 않은 브라우저에서는 이 표지가 없고,
// 화면과 답이 연결을 만들기 전 판과 같다. 표지는 페이지(start.js)가 연결 주소를 받았을 때 남긴다.
const AI_MARK = '/personal/web-ai.json';
const aiOn = () => files.existsSync(AI_MARK);
const FONTS = ['NotoSansKR-Regular', 'NotoSansKR-Bold', 'NotoSerifKR-Regular', 'NotoSerifKR-Bold'];
const fontFile = name => seedRoot + '/fonts/' + name + '.ttf';
const seedRoot = '/project';
const storageName = scope.pathname;
let opening;
let resources;
let wasm;
let fonts;
let messages = [];

async function staticBytes(relative) {
  // Revalidate the shared template and engine when the worker starts a session after deployment.
  const response = await fetch(new URL(relative, scope), { cache: 'no-cache' });
  if (!response.ok) throw Error('편집기 자료를 읽지 못했습니다 (' + relative + ', ' + response.status + ')');
  return new Uint8Array(await response.arrayBuffer());
}
async function seeds() {
  const zip = await JSZip.loadAsync(await staticBytes('personal-seed.zip'));
  for (const entry of Object.values(zip.files)) {
    if (!entry.dir) putFile(seedRoot + '/' + entry.name, await entry.async('uint8array'));
  }
}
async function prepareEngine() {
  if (!wasm) wasm = staticBytes('studio/rhwp_bg.wasm').then(bytes => putFile(seedRoot + '/vendor/rhwp/pkg/rhwp_bg.wasm', bytes))
    .catch(error => { wasm = null; throw error; });
  await wasm;
}
/** 쪽 그림·AI 그림에 쓰는 글꼴 — AI 가 도구를 처음 부를 때 한 번만 받는다 */
async function prepareFonts() {
  fonts ||= Promise.all(FONTS.map(name => staticBytes('fonts/' + name + '.ttf').then(bytes => putFile(fontFile(name), bytes)))).catch(error => { fonts = null; throw error; });
  await fonts;
}
/** PPT 의 줄 나눔·쪽 그림에 쓰는 글꼴(고딕 둘) */
let sans;
async function prepareSans() {
  const names = FONTS.slice(0, 2);
  sans ||= Promise.all(names.map(name => files.existsSync(fontFile(name)) ? null : staticBytes('fonts/' + name + '.ttf').then(bytes => putFile(fontFile(name), bytes)))).catch(error => { sans = null; throw error; });
  await sans; return names.map(fontFile);
}
async function flushEvents() {
  if (!messages.length) return;
  const events = messages; messages = [];
  for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'hwpx-document-events', events });
}
/** 응답과 상관없이 뒤에서 바뀐 것(미룬 저장·AI 작업 기록)도 저장하고 알린다 */
let later = null;
const soon = () => { later ||= setTimeout(() => { later = null; persist().catch(error => { console.error('[pages] storage', error); setTimeout(soon, 5000); }); void flushEvents(); }, 300); };
function createHub() {
  const observers = new Set();
  return {
    agents: null, rooms: new Map(), wss: { clients: new Set() },
    onEvent(fn) { observers.add(fn); return () => observers.delete(fn); },
    broadcast(doc, event) { for (const fn of observers) try { fn(doc, event); } catch { /* 저장과 분리 */ } messages.push({ doc, event: { at: new Date().toISOString(), ...event } }); soon(); },
    broadcastAll(event) { messages.push({ doc: '*', event: { at: new Date().toISOString(), ...event } }); soon(); },
    presence(doc) { this.broadcast(doc, { type: 'presence', users: [user.name], agents: this.agentList() }); },
    agentList() { try { return this.agents?.presenceList?.() || []; } catch { return []; } },
    closeExpiredSessions() { return 0; },
  };
}
async function create() {
  resources ||= seeds().catch(error => { resources = null; throw error; });
  await resources;
  await restore(storageName);
  // 2026-12-15 user request: the same tutorial menu as the Windows app (preset 'app' — report · AI report · agency format · AI connection · admin)
  // and the agency-format feature on, so the agency tutorial and its example document are available here too.
  const settings = { dataDir: '/personal', users: [user], ai: { enabled: false }, tutorial: { enabled: true, everyone: true, examples: true, introOnLogin: false, preset: 'app' }, changeRequests: { allowDirectApply: true },
    examples: { seed: true, space: 'public', formats: true }, experiments: { agencySkill: true }, ...(WITH_OFFICE ? { office: { enabled: true } } : {}),
    figures: { fontFiles: FONTS.slice(0, 2).map(fontFile) }, preview: { fontFiles: FONTS.map(fontFile) }, formatCheck: { hangul: false } };   // 2026-12-15: the two examples go to the shared library (the first one a visitor sees)
  putFile(seedRoot + '/config.json', JSON.stringify(settings));
  const config = loadConfig(seedRoot);
  const store = new Store(config.dataDir);
  config.publicUrl = scope.href;
  const hub = createHub();
  const service = new Service({ store, hub, config, ai: { enabled: false } });
  // 2026-12-15: the skill store (server/chat.js) — the agency tutorial's canned answers save and assign an agency-format skill (skill_save,
  // skill_assign), which need it. The chat tab itself stays off here (features: {} — no AI).
  service.chat = createChat({ config, service });
  const trackOperation = async fn => { try { return await fn(); } finally { await persist(); void flushEvents(); } };
  service.trackOperation = trackOperation;
  service.aiRun = createAiRun({ config });
  service.aiSessions = createAiSessions({ config, agents: () => service.agents });
  service.workFiles = createWorkFiles({ config, service });
  service.newDocStyle = createNewDocStyles({ dataDir: config.dataDir, service });
  service.formatIndex = createFormatIndex({ config, chat: service.chat });
  // 2026-12-04 예시 문서(설치 앱과 같은 묶음, server/example-docs.js): 예시마다 이 브라우저에 한 번만 넣는다(표지 파일의 예시별 기록 — 지운 예시는 다시 넣지 않음).
  // 2026-12-15: 예전에는 표지 파일이 있으면 아무것도 넣지 않아, 앞 판에 들른 브라우저에는 새 예시(seed.json)가 들어가지 않았다 → 아직 넣지 않은 것만 넣는다
  // (넣을 것이 있을 때만 엔진을 미리 읽는다). 넣는 곳은 공용 문서함(settings.examples.space).
  const markFile = config.dataDir + '/' + SEED_MARK;
  const readMark = () => { try { return JSON.parse(files.readFileSync(markFile, 'utf8')); } catch { return null; } };
  try {
    // 2026-12-15 user request ('exactly the two example documents, the same as the Windows app'): an example an earlier version put in
    // (0.8.2 '[예시] 5페이지 논문작성') leaves the library — moved to /personal/examples-retired/<id>, not deleted (server/example-docs.js)
    const retired = retireExampleDocs({ service, config });
    if (retired.errors.length) console.warn('[pages] 앞 판 예시 문서', retired.errors);
    const before = readMark();
    // 2026-12-29 이 판에 없는 기능의 예시(PPTX — office 문서)는 세지 않는다: 세면 들어올 때마다 엔진을 미리 읽는다
    if (seedIds(undefined, config).some(id => !before?.seeded?.[id] && exampleAvailable(EXAMPLES_DIR, id, service))
      || seedFormats().some(f => !before?.formats?.[f.id])) {   // 2026-12-30 기본 보고서 서식(seed.json formats)
      await prepareEngine();
      const seeded = await seedExampleDocs({ service, config });
      if (seeded?.errors?.length) console.warn('[pages] 예시 문서', seeded.errors);
    }
    // 0.8.3 첫 판(5de1173)은 예시 둘을 개인 문서함에 넣었다 — 아직 개인 문서함 맨 위에 있으면 공용 문서함으로 한 번 옮긴다(표지 publicExamples)
    const mark = readMark();
    if (mark?.seeded && !mark.publicExamples) {
      const listed = new Set(seedIds(undefined, config));
      for (const [exampleId, entry] of Object.entries(mark.seeded)) {
        if (!listed.has(exampleId) || !entry?.id) continue;
        let meta = null;
        try { meta = service._metaView(entry.id); } catch { meta = null; }
        if (!meta) continue;
        const loc = service.library.locOf(meta);
        if (loc.space === 'private' && !loc.folderId) await service.moveDocument(entry.id, { space: 'public' }, user);
      }
      files.writeFileSync(markFile, JSON.stringify({ ...mark, publicExamples: true }, null, 1) + '\n');
    }
  } catch (error) { console.warn('[pages] 예시 문서를 넣지 못했습니다', error); }
  const tutorial = createTutorial({ service, config, pdf: { hwpxOn: () => true, pptx: WITH_OFFICE ? pdfToPptx : null } });   // 2026-12-30 PDF tutorial (PPTX only when the site is built with PPT)
  const { app, dispatch } = createRouter(user);
  const pass = (_req, _res, next) => next();
  const ctx = { app, service, config, store, hub, tutorial, chat: service.chat, root: seedRoot, auth: pass, raw: null, rawAttachment: null, rawDocument: null, pkg: { name: 'hwpx-cowork', version: APP_VERSION },
    wrap: handler => handler, bodyBytes: req => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)), safeDecode: (value, fallback) => { try { return decodeURIComponent(value); } catch { return fallback; } },
    trackOperation };
  const inactive = { configured: false, active: false, available: false };
  app.post('/api/docs', async (req, _res, next) => {
    if (/\.hwp$/i.test(ctx.safeDecode(req.headers['x-file-name'] || '', ''))) {
      const document = new (editorEngine().HwpDocument)(req.body);
      try { req.body = Buffer.from(document.exportHwpx()); } finally { document.free(); }
      req.headers['x-file-name'] += 'x';
    }
    next();
  });
  const base = { name: 'HWPX Cowork', version: APP_VERSION, browserPersonal: true, studio: { mode: 'local', available: true, plugin: true }, studioUrl: new URL('studio/', scope).href,
    publicUrl: scope.href, aiEnabled: false, allowDirectApply: true, attachments: config.attachments, kinds: KINDS, presets: PRESETS, local: false };
  // 2026-12-31 사용자 지시: 기관 서식(지정·뼈대·표 꼴·매크로)은 내 AI 를 연결하지 않아도 늘 켠다 — AI 가 있어야 하는 학습·매크로 만들기만 누를 때 연결을 안내한다
  const FEATURES = { pdfConvert: 'hwpx', pdfPages: 1, agencySkill: true, formatBundle: 1, ...(WITH_OFFICE ? { pdfPptx: ['pdf2'] } : {}) };   // 2026-12-18 PDF → HWPX(browser/pdf-convert.js) and the page-picture fallback
  const AI_FEATURES = { ...FEATURES, motionThemes: true, aiSessions: 1, requestFacts: 1, newDocStyle: 1, contentFormatWorkflow: false, formatIndex: 1, mcp2: true, mcp3: true, mcpDefault: 'v3', runnerRest: 1,
    requestRunSettings: true, hwpImport: true, chat: true, undoRequest: 'reopen' };
  app.get('/api/config', (_req, res) => res.json({ ...base, webAi: aiOn(), allowAgentApply: config.allowAgentApply, features: aiOn() ? AI_FEATURES : FEATURES }));
  app.get('/api/me', (_req, res) => { const { token, ...me } = user; res.json({ ...me, ...(aiOn() ? { authKind: 'token', features: { motionThemes: true } } : { browserPersonal: true }), tutorial: true, tutorialIntroRequired: false, tutorialAsk: tutorial.askFor(user), serverAi: false, personalAi: inactive }); });
  app.get('/api/me/ai', (_req, res) => res.json(inactive));
  app.post('/api/pages/ai', (_req, res) => { if (!aiOn()) files.writeFileSync(AI_MARK, JSON.stringify({ since: new Date().toISOString() }) + '\n'); res.json({ on: true }); });
  app.get('/api/pages/ping', (_req, res) => res.json({ ok: true }));   // 연결된 동안 서비스 워커가 쉬지 않게(browser/ai-bridge.js)
  app.get('/api/agent/status', (_req, res, next) => (aiOn() ? next() : res.json({ sessions: [], me: { online: false, sessions: [] }, agents: {} })));
  app.get('/api/automation/status', (_req, res) => res.json(aiOn() ? automationStatus({ user, service, events: { status: () => ({ enabled: false, subscriptions: [] }) }, ai: { enabled: false }, config }) : { connected: false, personalAi: inactive }));
  app.get('/api/users', (_req, res) => res.json(service.listUsers()));
  app.get('/api/me/ai-run', (_req, res) => res.json(service.aiRun.view(user)));
  app.put('/api/me/ai-run', (req, res) => res.json(service.aiRun.save(user, req.body || {})));
  app.put('/api/me/ai-run/catalog', (req, res) => res.json(service.aiRun.report(user, req.body || {})));
  app.get('/api/work-files/:ticket', async (req, res) => {
    const { entry, bytes } = await service.workFiles.resolve(req.params.ticket);
    res.set({ 'Content-Type': entry.mime, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`, 'X-Content-Type-Options': 'nosniff' }).send(bytes);
  });
  const slides = installOffice(ctx, { user, scope, aiOn, version: APP_VERSION, fonts: prepareSans, trackOperation });
  if (!slides) app.get('/api/office/config', (_req, res) => res.json({ enabled: false, kinds: [] }));
  app.post('/api/client-log', (_req, res) => res.status(204).end());
  // 2026-12-05 사용자 지시 '예시 문서가 이미 올라간 상태로 열리게': 넣은 예시 문서 번호 — start.js 가 이 브라우저의 첫 화면을 그 문서 탭으로 연다.
  // 표지 파일(예시를 넣은 기록)에 적힌 번호 중 지금도 문서함에 있는 것만 알린다(사용자가 지운 예시는 열지 않는다).
  app.get('/api/pages/example', (_req, res) => {
    let id = null;
    try {
      const mark = JSON.parse(files.readFileSync(config.dataDir + '/' + SEED_MARK, 'utf8'));
      const have = new Set(store.list().map(m => m.id));
      id = Object.values(mark?.seeded || {}).map(e => e?.id).find(x => x && have.has(x)) || null;
    } catch { id = null; }
    res.json({ id });
  });
  app.use('/api/docs/:id', (req, _res, next) => { service.assertDocRead(req.params.id, user); next(); });
  installAiSessionRoutes({ app, auth: pass, wrap: ctx.wrap, sessions: service.aiSessions });
  installNewDocStyleRoutes({ app, auth: pass, wrap: ctx.wrap, styles: service.newDocStyle });
  installMotionRoutes({ app, auth: pass, wrap: ctx.wrap, config });
  installTutorialRoutes(ctx);
  installLibraryRoutes(ctx);
  installChatRoutes(ctx);
  installAgencyRoutes(ctx);
  installFormatRoutes({ ...ctx, formats: service.formatIndex });
  ctx.agents = installAgentRoutes(ctx);
  ctx.collab = installCollabRoutes(ctx);
  installDocumentRoutes(ctx);
  const mcp = createMcp({ service, user, version: APP_VERSION, trackOperation });
  onDirty(soon);
  const LIGHT = /^\/api\/(?:config|me|users|pages|agent|automation|motion|office|client-log|folders|library(?!\/docs))(?:\/|$)/;
  // PPT 예시는 PPT 묶음을 켜야 해서 문서함이 열린 뒤에 넣는다(설치 앱과 같다)
  if (slides && seedIds(undefined, config).some(id => !readMark()?.seeded?.[id] && exampleAvailable(EXAMPLES_DIR, id, service))) setTimeout(() => void trackOperation(() => seedExampleDocs({ service, config, kinds: 'office' }))
    .then(made => { if (made?.errors?.length) console.warn('[pages] PPT 예시 문서', made.errors); if (made?.seeded?.length) hub.broadcastAll({ type: 'library' }); }).catch(error => console.warn('[pages] PPT 예시 문서', error)), 1500);
  return async (request, pathname) => {
    if (slides?.needsFonts(pathname)) await slides.prepare();
    if (slides && pathname === '/mcp/pptx') return slides.mcp(request);
    if (pathname === '/mcp') { await Promise.all([prepareEngine(), request.method === 'POST' ? prepareFonts() : null]); return mcp(request); }
    // 내 AI를 연결하기 전에는 준비된 예시 답변이 있는 튜토리얼 문서에서만 요청을 받는다
    const target = /^\/api\/docs\/([\w-]+)\/(?:requests(?:\/\d+\/(?:retry|recover))?|memos\/[^/]+\/ask-ai)$/.exec(pathname);
    if (!aiOn() && request.method === 'POST' && target && !service._meta(target[1]).tutorialSession) {
      return Response.json({ error: 'PAGES_AI_OFF', message: '내 AI를 쓰려면 왼쪽 위 메뉴의 [실행기 관리]에서 연결하세요. 준비된 예시 답변은 튜토리얼 문서에서 사용할 수 있습니다.' }, { status: 422 });
    }
    if (!LIGHT.test(pathname)) await prepareEngine();
    return dispatch(request, pathname);
  };
}
async function handle(request, pathname) {
  try {
    opening ||= create().catch(error => { opening = null; throw error; });
    const dispatch = await opening;
    let response;
    try { response = await dispatch(request, pathname); } catch (error) { response = errorResponse(error); }
    if (!/event-stream/.test(response.headers.get('content-type') || '')) {
      // 읽기는 저장이 실패해도 답한다 — 저장 공간이 모자랄 때도 문서를 열고 파일로 받을 수 있게
      if (['GET', 'HEAD'].includes(request.method)) await persist().catch(error => { console.error('[pages] storage', error); setTimeout(soon, 5000); }); else await persist();
    }
    void flushEvents();
    return response;
  } catch (error) {
    console.error('[pages] storage', pathname, error);
    return Response.json({ error: 'PAGES_STORAGE', message: '브라우저 문서함을 열거나 저장하지 못했습니다. ' + error.message }, { status: 503 });
  }
}
// 2026-12-04: a new worker takes over as soon as it is installed. Waiting left browsers that had the site open on the old worker
// until every tab of the site was gone (a fix could not reach them). Documents stay in the browser storage; each worker reads them
// on its first request. The page (start.js) reloads once when nothing is unsaved, or asks the user to reopen.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin || !(url.pathname.startsWith(scope.pathname + 'api/') || url.pathname === scope.pathname + 'mcp' || (WITH_OFFICE && url.pathname === scope.pathname + 'mcp/pptx'))) return;
  const origin = event.request.headers.get('origin');
  if (event.request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== scope.origin)) {
    event.respondWith(new Response(null, { status: 403 }));
    return;
  }
  const pathname = url.pathname.slice(scope.pathname.length - 1);
  event.respondWith(handle(event.request, pathname));
});
