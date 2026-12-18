import JSZip from 'jszip';
import files, { putFile, restore, persist } from './files.js';
import { createRouter } from './router.js';
import { TutorialStore as Store } from '../../../server/tutorial-store.js';
import { editorEngine } from '../../../server/toc-engine.js';
import { Service } from '../../../server/service.js';
import { loadConfig } from '../../../server/config.js';
import { createTutorial } from '../../../server/tutorial.js';
import { createChat } from '../../../server/chat.js';
import { installTutorialRoutes } from '../../../server/routes/tutorial.js';
import { installLibraryRoutes } from '../../../server/routes/library.js';
import { installCollabRoutes } from '../../../server/routes/collab.js';
import { installDocumentRoutes } from '../../../server/routes/documents.js';
import { KINDS, PRESETS } from '../../../server/memotext.js';
import { seedExampleDocs, seedIds, retireExampleDocs, SEED_MARK } from '../../../server/example-docs.js';

const scope = new URL(self.registration.scope);
const user = { name: '내 문서', role: 'admin' };
const seedRoot = '/project';
const storageName = scope.pathname;
let opening;
let tail = Promise.resolve();
let resources;
let wasm;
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
async function create() {
  resources ||= seeds().catch(error => { resources = null; throw error; });
  await resources;
  await restore(storageName);
  // 2026-12-15 user request: the same tutorial menu as the Windows app (preset 'app' — report · AI report · agency format · AI connection · admin)
  // and the agency-format feature on, so the agency tutorial and its example document are available here too.
  const settings = { dataDir: '/personal', users: [user], ai: { enabled: false }, tutorial: { enabled: true, everyone: true, examples: true, introOnLogin: false, preset: 'app' }, changeRequests: { allowDirectApply: true },
    examples: { seed: true, space: 'public' }, experiments: { agencySkill: true } };   // 2026-12-15: the two examples go to the shared library (the first one a visitor sees)
  putFile(seedRoot + '/config.json', JSON.stringify(settings));
  const config = loadConfig(seedRoot);
  const store = new Store(config.dataDir);
  const hub = { broadcast(doc, event) { messages.push({ doc, event }); } };
  const service = new Service({ store, hub, config, ai: { enabled: false } });
  // 2026-12-15: the skill store (server/chat.js) — the agency tutorial's canned answers save and assign an agency-format skill (skill_save,
  // skill_assign), which need it. The chat tab itself stays off here (features: {} — no AI).
  service.chat = createChat({ config, service });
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
    if (seedIds(undefined, config).some(id => !before?.seeded?.[id])) {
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
  const tutorial = createTutorial({ service, config });
  const { app, dispatch } = createRouter(user);
  const ctx = { app, service, config, store, hub, tutorial, root: seedRoot, auth: null, raw: null, rawAttachment: null,
    wrap: handler => handler, bodyBytes: req => req.body, safeDecode: (value, fallback) => { try { return decodeURIComponent(value); } catch { return fallback; } },
    trackOperation: fn => fn() };
  const inactive = { configured: false, active: false };
  app.post('/api/docs', async (req, _res, next) => {
    if (/\.hwp$/i.test(ctx.safeDecode(req.headers['x-file-name'] || '', ''))) {
      const document = new (editorEngine().HwpDocument)(req.body);
      try { req.body = Buffer.from(document.exportHwpx()); } finally { document.free(); }
      req.headers['x-file-name'] += 'x';
    }
    next();
  });
  app.get('/api/config', (_req, res) => res.json({ name: 'HWPX Cowork', browserPersonal: true, studio: { mode: 'local', available: true, plugin: true }, studioUrl: new URL('studio/', scope).href,
    publicUrl: scope.href, aiEnabled: false, allowDirectApply: true, attachments: config.attachments, kinds: KINDS, presets: PRESETS, features: { pdfConvert: 'hwpx', pdfPages: 1 }, local: false }));   // 2026-12-18 PDF → HWPX(browser/pdf-convert.js) and the page-picture fallback
  app.get('/api/me', (_req, res) => res.json({ ...user, browserPersonal: true, tutorial: true, tutorialIntroRequired: false, tutorialAsk: tutorial.askFor(user), serverAi: false, personalAi: inactive }));
  app.get('/api/agent/status', (_req, res) => res.json({ sessions: [], me: { online: false, sessions: [] }, agents: {} }));
  app.get('/api/automation/status', (_req, res) => res.json({ connected: false, personalAi: inactive }));
  app.get('/api/me/ai', (_req, res) => res.json(inactive));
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
  installTutorialRoutes(ctx);
  installLibraryRoutes(ctx);
  ctx.collab = installCollabRoutes(ctx);
  installDocumentRoutes(ctx);
  // Only rehearsal documents can dispatch a prepared answer. An ordinary file has no AI provider or queue.
  return async (request, pathname) => {
    const target = /^\/api\/docs\/([\w-]+)\/(?:requests(?:\/\d+\/(?:retry|recover))?|memos\/[^/]+\/ask-ai)$/.exec(pathname);
    if (request.method === 'POST' && target && !service._meta(target[1]).tutorialSession) {
      return Response.json({ error: 'PAGES_AI_OFF', message: '준비된 예시 답변은 튜토리얼 문서에서 사용할 수 있습니다.' }, { status: 422 });
    }
    if (/^\/api\/(?:docs(?:\/|$)|tutorial\/(?:start|entry)|library\/docs)/.test(pathname)) await prepareEngine();
    return dispatch(request, pathname);
  };
}
async function handle(request, pathname) {
  let response;
  try {
    opening ||= create().catch(error => { opening = null; throw error; });
    const dispatch = await opening;
    try { response = await dispatch(request, pathname); }
    catch (error) {
      console.error('[pages]', pathname, error);
      response = Response.json({ error: error.code || 'PAGES_ERROR', message: error.message }, { status: error.status || 500 });
    }
    try { await persist(); }
    catch (error) { opening = null; messages = []; throw error; }
    if (messages.length) {
      const events = messages; messages = [];
      for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'hwpx-document-events', events });
    }
    return response;
  } catch (error) {
    console.error('[pages] storage', error);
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
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname + 'api/')) return;
  const origin = event.request.headers.get('origin');
  if (event.request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== scope.origin)) {
    event.respondWith(new Response(null, { status: 403 }));
    return;
  }
  const pathname = url.pathname.slice(scope.pathname.length - 1);
  const task = tail.then(() => handle(event.request, pathname));
  tail = task.then(() => {}, () => {});
  event.respondWith(task);
});
