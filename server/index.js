// HWPX 공동 검토 서버: 웹 UI + REST API + WebSocket + MCP(Streamable HTTP) + 편집기(/studio/)
import http from 'node:http';
import { desktopService } from './desktop-service.js';
import { clearStaleSocket } from './desktop-pipe.js';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { loadConfig, userByToken, tokenFromRequest, isPersonalMode, browserSessionEnabled, BROWSER_SESSION_TTL_RANGE } from './config.js';
import { createBrowserSessions, isSessionToken } from './browser-sessions.js';
import { TutorialStore as Store } from './tutorial-store.js';
import { Hub } from './hub.js';
import { Service, ServiceError } from './service.js';
import { AiProposer } from './ai.js';
import { createMcpServer, agentFromRequest } from './mcp.js';
import { mcpToolset } from './mcp2.js';
import { KINDS, PRESETS } from './memotext.js';
import { installAgentRoutes } from './routes/agents.js';
import { installCollabRoutes } from './routes/collab.js';
import { installConnectionRoutes } from './routes/connections.js';
import { installDriveRoutes } from './routes/drive.js';
import { createWorkerPackage } from './worker-package.js';
import { installAdminRoutes, aiCredits } from './routes/admin.js';
import { installDocWorkers } from './doc-workers.js';   // [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 무거운 문서 일은 작업자가
import { createUploadSpool } from './upload-spool.js';
import { createHealth } from './health.js';   // [hwpx-cowork] 2026-12-21 관리자 [상태] — GET /api/admin/health
import { installDocumentRoutes } from './routes/documents.js';
import { installTutorialRoutes } from './routes/tutorial.js';
import { installLibraryRoutes } from './routes/library.js';
import { createRuntimeControl } from './runtime-control.js';
import { createOAuthService } from './oauth.js';
import { openAiClaimSession } from './mcp-session.js';
import { createMcpEvents } from './mcp-events.js';
import { handleModernMcp, isModernRequest } from './mcp-modern.js';
import { automationStatus } from './automation-status.js';
import { createWorkFiles } from './work-files.js';
import { createPersonalAi } from './personal-ai.js';
import { createTutorial } from './tutorial.js';
import { installMotionRoutes } from './motion-themes.js';
import { createNewDocStyles, installNewDocStyleRoutes } from './new-doc-style.js';   // [hwpx-cowork] 2026-12-10 새 문서 기본 스타일 목록(사용자별 + 서버 기본)
import { createChat } from './chat.js';
import { installChatRoutes } from './routes/chat.js';
import { installAgencyRoutes } from './routes/agency.js';   // 기관 서식 skill 확인·템플릿·예시 만들기(2026-12-03 — config.experiments.agencySkill 일 때만)
import { installFormatRoutes } from './routes/formats.js';   // [2026-12-10] 관리자 [기관 서식 모음](서식 색인 — 기관 서식 기능이 켜졌을 때만)
import { createFormatIndex } from './format-index.js';
import { agencySkillOn } from './agency-flag.js';
import { createAgencyEval } from './agency-eval-service.js';   // [hwpx-cowork] 2026-12-19 L6 기관 서식 엔진 평가(자식 프로세스 — 기관 서식 켬일 때만)
import { installOfficeRoutes } from './routes/office.js';   // DOCX·PPTX·PDF(GenOffice) — config.office.enabled 일 때만 동작(2026-11-30)
import { createAiRun } from './ai-run.js';
import { createAiSessions, installAiSessionRoutes } from './ai-sessions.js';
import { seedManualsOnce } from './manual-seed.js';
import { seedExampleDocs } from './example-docs.js';
import { installReleaseDownloads } from './release-downloads.js';
import { compressedStatic } from './static-compress.js';
import { tokenGate, noteFailure, throttleMessage } from './token-throttle.js';   // [hwpx-cowork] 2026-12-14 틀린 토큰 1분 30회 제한
import { jsonCompression } from './json-compress.js';
import { installClientLog } from './client-log.js';
import { createJournal, installProcessDiagnostics } from './recovery-state.js';
import { createLocalFolders } from './local-folders.js';
import { installLocalRoutes } from './routes/local.js';
import { withAiDebug, debugRecord, debugError, currentAiDebug, createAiDebug, debugServiceState } from './ai-debug.js';
import { createTelemetry } from './telemetry.js';
import { pdfConvertAvailable, pdfOcrAvailable } from './pdf-convert.js';
import { pdfPptxEngines, pdfToPptx } from './pdf-pptx.js';   // [hwpx-cowork] 2026-12-29 PDF → PPTX
import { attachmentBody, UPLOAD_TIMEOUT_MS, attachMaxBytes } from './upload-limits.js';   // [2026-12-11] 첨부 한 파일 최대(관리자 [기능 설정] — 재시작 없이)·받기 예산
import { startHangulProbe } from './format-check-hangul.js';   // [hwpx-cowork] 2026-12-10 서식 점검의 한/글 대조 — 한/글이 있는지 시작 때 뒤에서 잰다

// URL.pathname 은 공백·한글을 %xx 로 남긴다 — 포터블을 '새 폴더'·한글 경로에 풀어도 되게 fileURLToPath 로 푼다
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));
const cfg = loadConfig(root);
const runtimeJournal = createJournal(process.env.HWPX_COWORK_RUNTIME_DIR || path.join(cfg.dataDir, 'runtime'), { secrets: cfg.users.map(u => u.token) });
installProcessDiagnostics({ journal: runtimeJournal });
const oauth = createOAuthService({ config: cfg });
const store = new Store(cfg.dataDir);
// 문서 캐시 한도(2026-12-18 — server/store.js DocCache): config.server.docCacheMb·docCacheDocs·docCacheIdleMin, 없으면 기본 2048MB·64개·30분
store.cache.configure(cfg.server || {});
const hub = new Hub({ onConnectionError: error => runtimeJournal.write('websocket-connection-error', { code: error.code, name: error.name }) });
// 브라우저 로그인 세션(2026-12-06): 공용·함께 쓰기 서버에서 웹 로그인 시 최대 2시간 만료 세션 토큰을 발급·검증한다
const browserSessions = createBrowserSessions({ config: cfg });
hub.checkSession = (session) => browserSessions.isSessionValid(session);
const sweepBrowserSessions = () => { browserSessions.prune(); hub.closeExpiredSessions(); };
const browserSessionSweepMs = Math.min(15_000, Math.max(500, Math.floor(browserSessions.ttlMs() / 2)));
const browserSessionTimer = setInterval(sweepBrowserSessions, browserSessionSweepMs);
browserSessionTimer.unref();
const ai = new AiProposer(cfg);
if (cfg.ai.forcedOff) ai.reason = 'HWPX_COWORK_AI=off(환경 변수로 끔)';
const service = new Service({ store, hub, config: cfg, ai });
// [hwpx-cowork] 2026-12-14 평가 뒤 고침(4-4) — 서버 PC 글꼴 이름표를 시작 때 모으기 시작한다(첫 서식 점검이 '모으는 중'으로 글꼴 항목 없이 나가지 않게 — 뒤에서, 16개씩)
setTimeout(() => { import('./format-check-service.js').then((m) => m.serverFontNames(cfg)).catch(() => {}); }, 5000).unref?.();
// AI 작업 텔레메트리(server/telemetry.js — 기본 끔, config.telemetry·HWPX_COWORK_OTEL_ENDPOINT): HWPX·office 요청 시도·MCP 도구 호출·사용량을 OTLP/HTTP 로
service.telemetry = createTelemetry(cfg.telemetry, { serviceVersion: pkg.version });
// 개인 AI 키: 각자 웹에서 등록한 키로 그 사람의 요청을 서버가 처리(server/personal-ai.js)
const personalAi = createPersonalAi({ config: cfg });
service.personalAi = personalAi;
// 문서 대화(채팅 — server/chat.js, 2026-11-29): 대화 한 차례 = AI 요청 하나. 요청 내용(brief)이 앞 대화·지침을 service.chat.contextFor 로 싣는다
const chat = createChat({ config: cfg, service });
service.chat = chat;
// 튜토리얼: 임시 연습 문서·완료 저장·관리자 API 공유(server/tutorial.js)
const tutorial = createTutorial({ service, config: cfg, pdf: { hwpxOn: pdfConvertAvailable, pptx: pdfPptxEngines().length ? pdfToPptx : null } });
// 연결별 모델·추론 강도(웹에서 정하고 내 PC 실행기·채널 에이전트가 읽는다 — server/ai-run.js)
const aiRun = createAiRun({ config: cfg });
service.aiRun = aiRun;
// AI 세션(2026-12-23): 파일마다 이어지는 대화·작업 폴더의 설정과 목록(세션은 실행기 PC 에 있다 — server/ai-sessions.js)
service.aiSessions = createAiSessions({ config: cfg, agents: () => service.agents });
service.workFiles = createWorkFiles({ config: cfg, service });
const mcpEvents = createMcpEvents({ config: cfg, service, hub, oauth });
service.tutorialChatGPTReady = () => mcpEvents.hasTutorialSubscriber();
service.tutorialChatGPTDelivery = (docId, rid, attempt) => mcpEvents.tutorialRequestStatus(docId, rid, attempt);
// 이 프로세스의 표식: 시험 받침이 '내가 띄운 서버'인지 확인한다(남은 옛 서버와 섞이지 않게, §6.0)
const NONCE = crypto.randomBytes(8).toString('hex');
// [hwpx-cowork] 2026-12-19 L6 기관 서식 엔진 평가: skill_save·skill_update 뒤 뒤에서 한 번(대기열·자식 하나) — REST(routes/agency.js)·MCP read(view='skill_eval')
if (agencySkillOn()) service.agencyEval = createAgencyEval({ config: cfg, chat, instance: NONCE });
// PC 폴더 연결(개인용 앱 — config.local.enabled): 이 PC 의 폴더를 관리자의 개인 문서함에 비추고, 고친 문서를 그 파일에 쓴다(server/local-folders.js)
if (cfg.local.enabled) service.local = createLocalFolders({ config: cfg, service, instanceId: NONCE });
// 응답 연결이 끊겨도 이미 실행 중인 저장·AI·MCP 작업은 마친 뒤 재시작한다.
const activeOperations = new Set();
const activeRequests = new Set();
let draining = false;
function trackOperation(fn) {
  const pending = Promise.resolve().then(fn);
  activeOperations.add(pending);
  pending.then(() => activeOperations.delete(pending), () => activeOperations.delete(pending));
  return pending;
}
const restartControl = createRuntimeControl({ onPrepareRestart: prepareShutdown });
service.trackOperation = trackOperation;

const app = express();
const pipeSession = process.env.HWPX_COWORK_DESKTOP_PIPE ? JSON.parse(process.env.HWPX_COWORK_DESKTOP_PIPE) : null;
if (pipeSession && (!cfg.local.enabled || cfg.personal?.app !== true)) throw Error('개인용 앱에서만 직접 연결을 열 수 있습니다.');
const desktop = pipeSession && desktopService({ session: pipeSession, cfg, service, version: pkg.version, trackOperation, isDraining: () => draining });
if (desktop) app.use((req, res, next) => desktop.authorize(req) ? next() : res.sendStatus(403));
if (desktop) app.get('/api/local/document-events', desktop.events);
app.disable('x-powered-by');
installReleaseDownloads(app, { root });
app.use((req, res, next) => {
  const readOnly = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const apiPath = /^\/(api(?:\/|$)|mcp(?:\/|$))/.test(req.path);
  const statusRead = readOnly && ['/api/config', '/api/me', '/api/admin/server'].includes(req.path);
  if (draining && (!readOnly || (apiPath && !statusRead))) {
    return res.status(503).set('Retry-After', '2').json({ error: 'SERVER_RESTARTING', message: '서버를 재시작하고 있습니다. 잠시 후 다시 저장하세요.' });
  }
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    // 본문 업로드를 받는 중인 요청도 포함한다. 작업 자체의 수명은 trackOperation이 따로 지킨다.
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    activeRequests.add(pending);
    const done = () => { activeRequests.delete(pending); release(); };
    res.once('finish', done); res.once('close', done);
  }
  next();
});
// 파일 바이트를 받는 경로는 JSON 해석을 건너뛴다(.json 첨부가 객체로 바뀌지 않게). 수정본 저장(PUT drafts/mine)도 HWPX 바이트
const jsonParser = express.json({ limit: '20mb', verify(req, res, bytes) {
  if (/^\/mcp(?:\/|$)/.test(req.path)) req.aiDebugRaw = Buffer.from(bytes);
} });
// v0.4 실시간 밀어 넣기(PUT /live)도 편집기 내보내기 HWPX 바이트
const RAW_ROUTES = [/^\/api\/docs\/?$/, /^\/api\/docs\/[^/]+\/attachments\/?$/, /^\/api\/docs\/[^/]+\/upload\/?$/, /^\/api\/docs\/[^/]+\/drafts\/mine\/?$/, /^\/api\/docs\/[^/]+\/live\/?$/, /^\/api\/docs\/[^/]+\/requests\/[^/]+\/files\/?$/];
RAW_ROUTES.push(/^\/api\/drive\/files\/?$/);
RAW_ROUTES.push(/^\/api\/chat\/skills\/import\/?$/);   // 문서 대화 skill 가져오기(.skill·SKILL.md 바이트)
RAW_ROUTES.push(/^\/api\/chat\/skills\/[^/]+\/macros\/\d+\/apply\/?$/);   // [hwpx-cowork] 2026-12-04 표 꼴 단추 — 지금 문서 HWPX 바이트
app.use((req, res, next) => (req.method === 'POST' || req.method === 'PUT') && RAW_ROUTES.some((re) => re.test(req.path))
  ? next() : jsonParser(req, res, next));
app.use(oauth.middleware);
// GitHub Pages 에 끼워 연 화면(web/pages-host.js 가 X-Hwpx-Host: github-pages 를 붙인다 — deploy/github-pages/app.html)에서는
// 개인 API 키·두레이 토큰을 저장하지 않는다(2026-11-18 사용자 결정 — 누구나 여는 공개 페이지라 위험, GitHub 페이지에만 적용). 서버 주소로 직접 연 화면은 그대로
// 2026-12-21 저장 전 모델 목록(POST /api/me/ai/models)도 넣은 키를 실어 오므로 같은 막음 — Pages 화면은 키 칸을 보이지 않는다
const PAGES_SECRET_ROUTES = [['PUT', '/api/me/ai'], ['POST', '/api/me/ai/models'], ['PUT', '/api/drive/connection']];
app.use((req, res, next) => {
  if (String(req.get('x-hwpx-host') || '').toLowerCase() === 'github-pages' && PAGES_SECRET_ROUTES.some(([m, p]) => req.method === m && req.path === p)) {
    return res.status(403).set('Cache-Control', 'no-store').json({ error: 'PAGES_NO_SECRETS', message: 'GitHub 페이지에서는 API 키·토큰을 저장하지 않습니다. 서버 주소에서 직접 열어 저장하세요.' });
  }
  next();
});

// 큰 JSON 응답(제안·요청·메모 목록 등)은 br/gzip 으로 보낸다(server/json-compress.js — 압축은 스레드 풀에서, 1KB 아래·압축을 받지 않는 요청은 그대로)
app.use('/api', jsonCompression());

// ── 인증 ──
function resolveRequestAuth(suppliedToken) {
  const user = userByToken(cfg, suppliedToken);
  if (user) return { user, authKind: 'token', session: null, expired: false, reason: null };
  if (isSessionToken(suppliedToken)) {
    const res = browserSessions.resolve(suppliedToken);
    if (res?.user) return { user: res.user, authKind: 'session', session: res.session, expired: false, reason: null };
    return { user: null, authKind: null, session: null, expired: true, reason: res?.reason || 'SESSION_EXPIRED' };
  }
  return { user: null, authKind: null, session: null, expired: false, reason: null };
}
// [hwpx-cowork] 2026-12-14 틀린 토큰 시도 제한(server/token-throttle.js): 막힌 접속지는 토큰을 확인하지 않고 429
function tooManyTokenTries(res, sec) {
  return res.status(429).set({ 'Retry-After': String(sec), 'Cache-Control': 'no-store' }).json({ error: 'TOO_MANY_TOKEN_ATTEMPTS', message: throttleMessage(sec) });
}
function auth(req, res, next) {
  const supplied = tokenFromRequest(req);
  const gate = tokenGate(req, supplied);
  if (gate.blocked) return tooManyTokenTries(res, gate.blocked);
  const resolved = resolveRequestAuth(supplied);
  if (!resolved.user) {
    if (supplied) noteFailure(gate);
    if (resolved.expired) {
      return res.status(401).set('Cache-Control', 'no-store').json({
        error: 'SESSION_EXPIRED',
        message: '로그인 시간이 만료되었습니다. 다시 로그인해 주세요.',
      });
    }
    return res.status(401).json({ error: 'unauthorized', message: '토큰이 올바르지 않습니다' });
  }
  req.user = resolved.user;
  req.authKind = resolved.authKind;
  req.browserSession = resolved.session;
  next();
}
const wrap = (fn) => (req, res) => trackOperation(() => fn(req, res)).catch((e) => {
  if (e instanceof ServiceError) return res.status(e.status).json({ error: e.code, message: e.message, ...(e.extra || {}) });
  if (e?.code === 'BAD_ARG') return res.status(400).json({ error: e.code, message: e.message });   // 저장소 인자 검사(문서 id·번호)
  console.error(e); res.status(500).json({ error: 'internal', message: e.message });
});
const raw = express.raw({ type: () => true, limit: '300mb' });
// [2026-12-11] 첨부 본문: 한도는 부를 때마다 설정에서(관리자가 바꾸면 다음 올리기부터) + 한꺼번에 받는 큰 첨부의 합 예산(server/upload-limits.js)
const spool = createUploadSpool(cfg.dataDir);   // [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 올리는 본문은 메모리에 쌓지 않고 디스크로
const rawAttachment = attachmentBody(cfg, { spool });
const rawDocument = spool.middleware(300 * 1024 * 1024, raw);
let docWorkers = null;
const bodyBytes = (req) => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
const safeDecode = (s, d) => { try { return decodeURIComponent(s); } catch { return d; } };

// Clipboard input is browser-only on local and remote clients alike. Legacy
// configurations must never start an OS clipboard watcher or a Python helper.
app.post('/api/clipboard/read-native', auth, (_req, res) => {
  res.set('Cache-Control', 'no-store').status(410).json({ ok: false, reason: 'BROWSER_CLIPBOARD_ONLY' });
});


// MCP에서 발급한 파일 하나·요청 한 시도에만 유효한 만료 링크. 사용자 토큰은 URL에 넣지 않는다.
app.get('/api/work-files/:ticket', wrap(async (req, res) => {
  const { entry, bytes } = await service.workFiles.resolve(req.params.ticket);
  res.setHeader('Content-Type', entry.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(entry.name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.send(bytes);
}));

// ── 편집기 빌드 상태(§1.1): 요청마다 본다(서버를 켠 채 npm run build:studio 해도 바로 반영) ──
function studioInfo() {
  const built = fs.existsSync(path.join(cfg.studioDir, 'index.html'));
  let buildInfo = null;
  if (built) { try { buildInfo = JSON.parse(fs.readFileSync(path.join(cfg.studioDir, 'cowork-build.json'), 'utf-8')); } catch { buildInfo = null; } }
  return { mode: cfg.studio.mode, built, buildInfo };
}
// local: 언제나 같은 출처 /studio/(빌드가 없으면 그 주소가 503 + 빌드 안내), remote: config.studioUrl(cowork 플러그인 없음)
const studioUrlOf = (st) => (st.mode === 'remote' ? cfg.studioUrl : '/studio/');

// 로그인 화면의 체험 토큰 안내(2026-11-17): 체험이 켜져 있고 이름이 곧 토큰인 testN 계정이 있을 때만 'test1 ~ test100' 꼴, 없으면 null(안내 없음).
// 예전에는 화면이 'test1 ~ test100' 을 늘 보여 체험 계정이 없는 설치(개인용·새 공동 서버)에서도 없는 토큰을 안내했다. 이름만 보이고 다른 토큰은 내보내지 않는다
function tutorialLoginHint() {
  try {
    const c = tutorial.conf(); if (!c.on) return null;
    const nums = (cfg.users || []).filter((u) => /^test\d+$/.test(u.name) && u.token === u.name && (c.everyone || c.users.has(u.name)))
      .map((u) => Number(u.name.slice(4))).sort((a, b) => a - b);
    if (!nums.length) return null;
    return nums.length === 1 ? `test${nums[0]}` : `test${nums[0]} ~ test${nums.at(-1)}`;
  } catch { return null; }
}

// ── 공개 정보 ──
app.get('/api/config', (req, res) => {
  const studio = studioInfo();
  res.json({
    name: pkg.name, version: pkg.version, studioUrl: studioUrlOf(studio), publicUrl: cfg.publicUrl,
    aiEnabled: !!ai.enabled, aiMock: !!ai.mock, aiReason: ai.reason || null, aiModel: ai.mock ? 'mock' : cfg.ai.model, aiProvider: ai.provider, aiGateway: ai.gateway, allowAgentApply: cfg.allowAgentApply,
    // 제안 '기준에 바로 적용'을 관리자 아닌 사람도 쓰는지(config.changeRequests.allowDirectApply, 기본 false — routes/collab.js 가 막는다)
    allowDirectApply: cfg.changeRequests?.allowDirectApply === true,
    attachments: { maxBytes: attachMaxBytes(cfg), maxPerDoc: cfg.attachments.maxPerDoc }, presets: PRESETS, kinds: KINDS,
    nonce: NONCE, studio,
    // mcp3: MCP v3(작업 도구 — server/mcp2.js)와 요청 내용 REST(GET …/requests/:rid/brief)를 이 서버가 안다. MCP 는 v3 하나다(2026-12-03) — mcp2 는 false(v2 를 따로 주지 않는다),
    // mcpDefault 는 늘 'v3'. runnerRest: 실행기 제어 REST(POST /api/agent/requests/claim · …/requests/:rid/start·finish·usage — server/routes/documents.js)를 안다 — 이 판 실행기가 붙기 전에 확인한다
    // contentFormatWorkflow: 내용·형식 나눠 처리(실험)를 받는가 — config.experiments.contentFormat(기본 끔, 2026-11-16). 꺼져 있으면 편집기가 그 선택 칸을 보이지 않는다
    // adminFeatures: 관리자 [기능 설정] 탭(GET/PATCH /api/admin/features)을 이 서버가 안다(2026-11-18 — 옛 서버면 탭을 숨긴다)
    // chat: 문서 대화(AI 작업 창의 '대화' 탭 — /api/chat·/api/docs/:id/chat, 2026-11-29). 이 칸을 모르는 옛 서버면 편집기가 탭을 숨긴다
    features: { toolProgress: 1 /* 2026-12-28 오래 걸리는 MCP 도구의 진행 알림 — server/tool-progress.js. 받는 쪽이 고정 시간 대신 알림을 보고 기다린다 */, motionThemes: true, aiSessions: 1 /* 2026-12-23 이어지는 AI 대화·작업 폴더 — server/ai-sessions.js */, requestFacts: 1 /* 2026-12-22 요청의 자료 고르기·채울 곳 — server/fill-places.js */, newDocStyle: 1 /* 2026-12-10 새 문서 기본 스타일 목록 — server/new-doc-style.js */, contentFormatWorkflow: cfg.experiments?.contentFormat === true, ...(cfg.experiments?.agencySkill === true ? { agencySkill: true, formatIndex: 1 /* 2026-12-10 관리자 [기관 서식 모음] — /api/admin/formats */, formatBundle: 1 /* [hwpx-cowork] 2026-12-20 '서식묶음'(기관 서식) 이름·표준서식 지정·서식묶음으로 새 문서 — 웹이 새 UI 를 켤지 고른다 */, ...(service.agencyEval?.available ? { skillEval: true /* 2026-12-19 L6 엔진 평가 — /api/skills/:id/evaluation */ } : {}) } : {}), mcp2: true /* 호환 표지(2026-12-03): v2 를 고른 예전 클라이언트(0.7.2 이하 앱의 실행기 관리 창·11-16~21 브리지)도 붙게 — 실제 연결은 v3 */, mcp3: true, mcpDefault: 'v3', runnerRest: 1, adminFeatures: true, requestRunSettings: true, hwpImport: true, ...(pdfConvertAvailable() ? { pdfConvert: 'hwpx' } : {}), ...(pdfOcrAvailable() ? { pdfOcr: 'paddle' /* 2026-12-21 PDF 열기 창의 'OCR 로 글자 읽기'(머리글 x-pdf-ocr: 1) — server/pdf-convert.js */ } : {}), ...(service.office?.enabled && pdfPptxEngines().length ? { pdfPptx: pdfPptxEngines() /* 2026-12-29 PDF → PPTX 로 바꿔 열기(쓸 수 있는 길 genoffice·pdf2) — POST /api/office x-convert: pptx, server/pdf-pptx.js */ } : {}), pdfPages: 1 /* 2026-12-08 PDF 쪽 그림 → HWPX(x-convert: pages, server/pdf-pages.js) — 변환이 실패한 PDF 의 마지막 길 */, chat: true, undoRequest: 'reopen', browserSession: true, adminHealth: true /* 2026-12-21 관리자 [상태] 탭 — GET /api/admin/health */ },
    // 브라우저 로그인 세션 만료 설정(2026-12-06): 공용·함께 쓰기 서버만 활성화(혼자 쓰기 제외), 최대 120분(2시간)
    browserSession: { enabled: browserSessionEnabled(cfg), ttlMinutes: cfg.accounts?.browserSession?.ttlMinutes ?? BROWSER_SESSION_TTL_RANGE[1], maxTtlMinutes: BROWSER_SESSION_TTL_RANGE[1] },
    // 로그인 화면의 [개인 토큰 발급받기](POST /api/self-token) — 관리자가 [기능 설정]에서 켰을 때만(config.accounts.selfIssue, 바로 적용).
    // 혼자 쓰기(개인용 설치)에서는 켜 있어도 받지 않는다(2026-12-02 0.7.1 — admin-accounts.js issueSelf)
    selfIssue: cfg.accounts?.selfIssue?.enabled === true && !isPersonalMode(cfg),
    // personal: 혼자 쓰기(개인용 설치 — config.personal.app, server/config.js isPersonalMode). 문서함 위 표시가 '이름 · 역할' 대신 '혼자 쓰기'가 된다.
    // 이 칸을 모르는 옛 서버면 화면은 예전 표시 그대로
    personal: isPersonalMode(cfg),
    local: !!service.local,   // PC 폴더 연결(개인용 앱)이 켜져 있는가
    tutorialLogin: tutorialLoginHint(),   // 로그인 화면 체험 토큰 안내 글(없으면 null)
    oauth: oauth.status(),
    mcpEvents: { enabled: mcpEvents.enabled(), protocolVersion: '2026-07-28', event: 'ai_request.created' },
  });
});
// 브라우저 로그인 세션 발급·종료(2026-12-06): 원래 접속 토큰으로만 새 세션을 발급한다(세션 토큰으로 새 세션 발급 불가).
// 2026-12-10: 만료는 마지막 활동 기준 — 웹이 사용자 입력이 있을 때 /api/auth/session/touch 로 알리면 지금 + 설정 시간(최대 2시간)으로 밀린다
app.post('/api/auth/session', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const supplied = typeof req.body?.token === 'string' && req.body.token.trim()
    ? req.body.token.trim()
    : tokenFromRequest(req);
  if (!supplied) return res.status(401).json({ error: 'unauthorized', message: '토큰이 올바르지 않습니다' });
  const gate = tokenGate(req, supplied);
  if (gate.blocked) return tooManyTokenTries(res, gate.blocked);
  if (isSessionToken(supplied)) {
    return res.status(401).json({ error: 'ACCESS_TOKEN_REQUIRED', message: '브라우저 세션은 연장할 수 없습니다. 접속 토큰으로 다시 로그인해 주세요.' });
  }
  const user = userByToken(cfg, supplied);
  if (!user) { noteFailure(gate); return res.status(401).json({ error: 'unauthorized', message: '토큰이 올바르지 않습니다' }); }
  if (!browserSessions.enabled()) {
    return res.json({ mode: 'token', token: supplied, createdAt: null, expiresAt: null, ttlMinutes: null, user: { name: user.name, role: user.role } });
  }
  const issued = browserSessions.issue(user);
  res.json({ mode: 'session', token: issued.token, createdAt: issued.createdAt, expiresAt: issued.expiresAt, ttlMs: issued.ttlMs, ttlMinutes: issued.ttlMinutes, user: { name: user.name, role: user.role } });
}));
app.post('/api/auth/session/touch', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const supplied = tokenFromRequest(req);
  if (!supplied || !isSessionToken(supplied)) return res.json({ mode: 'token', expiresAt: null });   // 영구 토큰(혼자 쓰기 등)은 만료가 없다
  const r = browserSessions.touch(supplied);
  if (!r?.user) return res.status(401).json({ error: r?.reason || 'SESSION_EXPIRED', message: '로그인 시간이 만료되어 로그아웃되었습니다. 다시 로그인해 주세요.' });
  res.json({ mode: 'session', expiresAt: r.session.expiresAtIso, lastActiveAt: new Date(r.session.lastActiveAt).toISOString(), ttlMinutes: r.session.ttlMinutes });
}));
app.post('/api/auth/logout', wrap(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const supplied = tokenFromRequest(req);
  if (supplied && isSessionToken(supplied)) {
    browserSessions.revoke(supplied);
    hub.closeExpiredSessions();
  }
  res.json({ ok: true });
}));
installClientLog(app, { auth, dir: process.env.HWPX_COWORK_RUNTIME_DIR || path.join(cfg.dataDir, 'runtime') });
app.get('/api/me', auth, (req, res) => {
  // 개인 AI 설정 파일이 망가져도 로그인은 된다(화면은 토큰 확인에 /api/me 를 쓴다)
  let personal; try { personal = personalAi.status(req.user); } catch (e) { personal = { configured: false, active: false, error: e.message }; }
  // 체험 계정은 관리자 API만 사용하며, 개인 키·개인 실행기를 대체 경로로 쓰지 않는다.
  if (tutorial.isUser(req.user.name)) personal = service.tutorialAiStatus(req.user.name);
  // tutorial은 메뉴 사용 여부. tutorialAuto는 이전 클라이언트의 자동 시작 호환용이다.
  const tour = tutorial.canUse(req.user.name);
  // serverAi: 이 계정이 공용 서버 AI 를 쓸 수 있는가(켜져 있고 허용된 계정 — 관리자 화면 '사용자' 탭의 서버 AI 칸)
  const session = req.browserSession ? { createdAt: req.browserSession.createdAtIso, expiresAt: req.browserSession.expiresAtIso, ttlMinutes: req.browserSession.ttlMinutes } : null;
  res.set('Cache-Control', 'no-store').json({ name: req.user.name, role: req.user.role, authKind: req.authKind || 'token', session, features: { motionThemes: true }, personalAi: personal, serverAi: service.aiOn && service.serverAiAllowed(req.user.name), ...(tutorial.isUser(req.user.name) ? { tutorialApiOnly: true } : {}), ...(tour ? { tutorial: true, tutorialIntroRequired: tutorial.introFor(req.user), tutorialAsk: tutorial.askFor(req.user), tutorialAi: service.tutorialAiStatus(req.user.name), ...(tutorial.autoFor(req.user.name) ? { tutorialAuto: true } : {}) } : {}) });
});
installMotionRoutes({ app, auth, wrap, config: cfg });
service.newDocStyle = createNewDocStyles({ dataDir: cfg.dataDir, service });   // service.createBlankDocument 가 새 문서 바이트를 여기서 받는다
installNewDocStyleRoutes({ app, auth, wrap, styles: service.newDocStyle });
installTutorialRoutes({ app, auth, wrap, tutorial });

// 내 AI 키(개인 키를 서버에 맡겨 서버가 내 요청을 처리): 키는 다시 내보내지 않는다(끝 4자리만). check 는 모델 정보 조회만(과금 없음)
app.get('/api/me/ai', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(personalAi.status(req.user))));
app.put('/api/me/ai', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(personalAi.save(req.user, req.body))));
app.delete('/api/me/ai', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(personalAi.remove(req.user))));
app.post('/api/me/ai/check', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await personalAi.check(req.user))));
app.get('/api/me/ai/models', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await personalAi.models(req.user))));
// 저장 전 모델 목록(2026-12-21 — 화면에 모델 ID 를 미리 적어 두지 않는다): 본문 = 저장과 같은 꼴(키 없으면 같은 곳의 저장된 키), 아무것도 저장하지 않는다
app.post('/api/me/ai/models', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await personalAi.previewModels(req.user, req.body || {}))));
// 내 키의 API 잔액·이번 달 사용량(GET 만 — 과금 없음). 키를 등록한 사람은 누구나 자기 것만
app.get('/api/me/ai/credits', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(await aiCredits(personalAi, cfg, req.user.name, req.query.refresh === '1', { ownOnly: true }))));
// 연결별 모델·추론 강도(server/ai-run.js): 웹에서 정하고, 내 PC 실행기·채널 에이전트가 읽어 쓴다. catalog = 실행기가 알려 주는 모델 목록
app.get('/api/me/ai-run', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(aiRun.view(req.user))));
app.put('/api/me/ai-run', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(aiRun.save(req.user, req.body || {}))));
app.put('/api/me/ai-run/catalog', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(aiRun.report(req.user, req.body || {}))));
installAiSessionRoutes({ app, auth, wrap, sessions: service.aiSessions });
app.get('/api/oauth/connections', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(oauth.connections(req.user))));
app.delete('/api/oauth/connections/:id', auth, wrap(async (req, res) => res.json({ revoked: oauth.disconnect(req.user, req.params.id) })));
app.get('/api/events/status', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(mcpEvents.status(req.user))));
app.get('/api/automation/status', auth, wrap(async (req, res) => res.set('Cache-Control', 'no-store').json(automationStatus({ user: req.user, service, events: mcpEvents, ai, config: cfg, personalAi }))));
// 사람 목록(V4 §1 — 문서 설정 창의 수정 권한 고르기): [{ name, role }] — 로그인한 사람 누구나, 토큰은 절대 싣지 않는다
app.get('/api/users', auth, (req, res) => res.json(service.listUsers()));

// ── v0.3 라우터(웨이브 1 이 채운다): 개인 에이전트(§2) · 수정본·변경 요청·메모 스레드(§3) ──
// 기존 문서 경로보다 먼저 끼운다 — 새 경로를 더하고, 필요하면 같은 경로(예: /file?reviews=1)를 먼저 받아 처리하거나 next() 로 넘긴다.
// installAgentRoutes 가 돌려주는 값(예: 에이전트 등록부)은 ctx.agents 로 collab 에 넘어간다.
const routeCtx = { app, service, hub, config: cfg, store, wrap, auth, raw, bodyBytes, safeDecode, pkg, root, restartControl, trackOperation, instanceId: NONCE };
// 문서함 접근 문(docs/LIBRARY_SPEC.md): /api/docs/:id 아래 모든 경로(collab·agents 라우터 것도)보다 먼저 — 볼 수 없는 문서는 없는 것처럼 404.
// 그 뒤 쓰기 권한(편집·삭제·관리)은 서비스가 문서마다 본다(canEdit·docPerms)
// PC 폴더의 아직 열지 않은 파일은 그 id 로 처음 부를 때 문서로 등록한다(local.ensure — 지우기는 등록하지 않고 파일만 지운다)
app.use('/api/docs/:id', auth, async (req, res, next) => {
  try {
    if (service.local && !(req.method === 'DELETE' && req.path === '/')) await trackOperation(() => service.local.ensure(req.params.id, req.user));
    service.assertDocRead(req.params.id, req.user);
  } catch (e) { return res.status(e.status || 404).json({ error: e.code || 'NO_DOC', message: e.message }); }
  next();
});
installLibraryRoutes(routeCtx);
installLocalRoutes(routeCtx);
installConnectionRoutes(routeCtx);
routeCtx.drive=installDriveRoutes({ ...routeCtx, rawAttachment: attachmentBody(cfg) });
// [hwpx-cowork] 2026-12-21 운영 상태 수집(server/health.js — 30초 표본, 메모리에만). MCP 세션 표·office 는 뒤에 생기므로 늦게 읽는다
const health = createHealth({ config: cfg, service, hub, browserSessions, instanceId: NONCE, docWorkers: () => docWorkers?.state() ?? null, mcpCount: () => mcpSessions.size, officeMcpCount: () => service.office?.mcpEndpoints?.sessionCount?.() ?? null, runtimeDir: process.env.HWPX_COWORK_RUNTIME_DIR || path.join(cfg.dataDir, 'runtime') });
installAdminRoutes({ ...routeCtx, browserSessions, onBrowserSessionChange: sweepBrowserSessions, health });
installChatRoutes({ ...routeCtx, chat });
if (agencySkillOn()) installAgencyRoutes({ ...routeCtx, chat });
if (agencySkillOn()) installFormatRoutes({ ...routeCtx, formats: (service.formatIndex = createFormatIndex({ config: cfg, chat })) });   // [2026-12-10] 서식 색인 — brief 의 format_sources(server/mcp2/service.js agentBrief)
service.office = installOfficeRoutes({ ...routeCtx, oauth, version: pkg.version });   // /api/office·/genoffice/docs, 종류별 AI MCP /mcp/docx·pptx·xlsx(server/office-mcp.js — HWPX /mcp 와 따로)
app.get('/api/worker-package', auth, wrap(async (req, res) => {
  const bytes = await createWorkerPackage(root);
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="hwpx-ai-worker.zip"', 'Cache-Control': 'no-store' }).send(bytes);
}));
app.get('/manual.md', (req, res) => res.type('text/markdown').sendFile(path.join(root, 'docs', 'DEPLOYMENT_AND_AI_GUIDE.md')));
// 설명서 안의 보조 자료만 허용한다. 임의 파일 경로를 받지 않는다.
app.get('/manual-resources/AGENT_SETUP.md', (req, res) => res.type('text/markdown').sendFile(path.join(root, 'docs', 'AGENT_SETUP.md')));
app.get('/manual-resources/MCP_EVENTS_GUIDE.md', (req, res) => res.type('text/markdown').sendFile(path.join(root, 'docs', 'MCP_EVENTS_GUIDE.md')));
app.get('/manual-resources/CHATGPT_WORK_FILES.md', (req, res) => res.type('text/markdown').sendFile(path.join(root, 'docs', 'CHATGPT_WORK_FILES.md')));
app.get('/manual-resources/AUTOMATIC_AI_GUIDE.md', (req, res) => res.type('text/markdown').sendFile(path.join(root, 'docs', 'AUTOMATIC_AI_GUIDE.md')));
app.get('/manual-resources/Caddyfile.example', (req, res) => res.type('text/plain').sendFile(path.join(root, 'deploy', 'Caddyfile.example')));
routeCtx.agents = (await installAgentRoutes(routeCtx)) ?? null;
routeCtx.collab = (await installCollabRoutes(routeCtx)) ?? null;

installDocumentRoutes({ ...routeCtx, rawAttachment, rawDocument });
docWorkers = installDocWorkers({ service, store, hub, config: cfg, crs: service.crs, live: service.live, agents: service.agents, chat, trackOperation });

// ── MCP (Streamable HTTP: 표준 세션 + 초기화 없는 옛 도구 호출) ──
// 주소: /mcp (Authorization: Bearer 토큰) · /mcp/t/<토큰> · /mcp/t/<토큰>/<에이전트이름> · ?agent=Claude
// HTTP 전송 세션과 작업 선점을 구분한다. OpenAI 호스트 작업 ID는 재연결에도 유지한다.
// 표준 세션은 요청 응답이 끝나도 유지하고 DELETE/30분 유휴/256개 상한에서 정리한다.
// 연결 종류: MCP 는 v3 하나다(2026-12-03 사용자 지시 — 예전 연결 v1·v2·lean 은 지웠다). 머리글 X-Hwpx-Mcp·주소 ?v=·?lean=·config.mcp.defaultSurface·
// 옛 실행기·브리지 이름(clientInfo 'hwpx-…')·세션 없는 한 번짜리 호출 모두 v3 로 연다. 도구 범위(tools=core|all)만 고른다.
const mcpSessions = new Map();
const MCP_SESSION_IDLE_MS = 30 * 60 * 1000;
const MCP_SESSION_MAX = 256;
function closeMcpSession(id) {
  const entry = mcpSessions.get(id);
  if (!entry) return;
  mcpSessions.delete(id);
  entry.server.close().catch((e) => console.error('[mcp] 세션 정리 실패:', e.message));
}
function sweepMcpSessions(now = Date.now()) {
  for (const [id, entry] of mcpSessions) if (now - entry.lastSeen >= MCP_SESSION_IDLE_MS) closeMcpSession(id);
}
const mcpSessionTimer = setInterval(sweepMcpSessions, 60000);
mcpSessionTimer.unref();
const mcpHttpError = (res, status, code, message) => res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
async function handleMcp(req, res, pathToken, pathAgent) {
  const sessionId = req.headers['mcp-session-id'];
  const suppliedToken = tokenFromRequest(req, pathToken);
  const oauthToken = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1].trim();
  const gate = tokenGate(req, suppliedToken);
  if (gate.blocked) return res.status(429).set('Retry-After', String(gate.blocked)).json({ jsonrpc: '2.0', error: { code: -32001, message: throttleMessage(gate.blocked) }, id: null });
  const user = userByToken(cfg, suppliedToken) || await oauth.resolveUser(oauthToken);
  if (!user) {
    if (suppliedToken) noteFailure(gate);
    oauth.challenge(res);
    return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: '토큰이 올바르지 않습니다' }, id: null });
  }
  // 에이전트 세션 id(§2.2 선점): 브리지가 X-Hwpx-Agent-Session 머리글로 보낸다(영문·숫자·_- 64자 이하, SSE ?session= 과 같은 값).
  // initialize에서는 없으면 새 선점 ID를 만든다. 초기화 없는 옛 호출은 mcp.js의 기본값을 유지한다.
  const rawSession = req.headers['x-hwpx-agent-session'];
  const agentSession = rawSession == null || String(rawSession).trim() === '' ? null : String(rawSession).trim();
  if (agentSession != null && !/^[A-Za-z0-9_-]{1,64}$/.test(agentSession)) {
    return res.status(400).json({ jsonrpc: '2.0', error: { code: -32602, message: 'X-Hwpx-Agent-Session 은 영문·숫자·_- 로 64자 이하여야 합니다' }, id: null });
  }
  const claimOwner = agentSession || openAiClaimSession(req.headers, user);
  if (isModernRequest(req)) {
    const principal = await oauth.eventPrincipal(oauthToken) || { user };
    // 2026-07-28 은 무상태 — 도구 범위를 요청마다 정한다
    return handleModernMcp({ req, res, user, principal, events: mcpEvents, service, version: pkg.version, agentName: agentFromRequest(req, pathAgent), agentSession: claimOwner, trackOperation, toolset: mcpToolset(req) });
  }
  if (!sessionId && req.method !== 'POST') return mcpHttpError(res, 405, -32000, 'Method not allowed (without MCP session: POST only)');
  sweepMcpSessions();
  if (sessionId) {
    const entry = mcpSessions.get(sessionId);
    // 다른 사용자 토큰으로 세션을 재사용할 수 없다. 존재 유무도 같은 404로 응답한다.
    if (!entry || entry.user !== user) return mcpHttpError(res, 404, -32001, 'Session not found');
    if (claimOwner && claimOwner !== entry.agentSession) return mcpHttpError(res, 400, -32602, 'Agent session does not match the initialized session');
    entry.lastSeen = Date.now();
    return entry.transport.handleRequest(req, res, req.body);
  }
  if (isInitializeRequest(req.body)) {
    while (mcpSessions.size >= MCP_SESSION_MAX) {
      const oldest = [...mcpSessions].reduce((a, b) => a[1].lastSeen <= b[1].lastSeen ? a : b);
      closeMcpSession(oldest[0]);
    }
    const id = crypto.randomUUID();
    const claimSession = claimOwner || crypto.randomUUID();
    // 도구 범위(tools=core|all)는 initialize 때 정해 그 세션 내내 쓴다. 연결은 언제나 v3
    const server = createMcpServer({ service, user, version: pkg.version, agentName: agentFromRequest(req, pathAgent), agentSession: claimSession, trackOperation, toolset: mcpToolset(req) });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => id,
      onsessionclosed: () => { mcpSessions.delete(id); },
    });
    transport.onclose = () => { mcpSessions.delete(id); };
    // 첫 await 전에 자리를 잡는다 — 동시 initialize에서도 상한을 넘지 않게.
    mcpSessions.set(id, { server, transport, user, agentSession: claimSession, lastSeen: Date.now() });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
      if (!transport.sessionId) closeMcpSession(id); // 초기화 검증에 실패한 연결은 남기지 않는다.
    } catch (e) { closeMcpSession(id); throw e; }
    return;
  }
  // initialize 없는 단발 tools/call(스크립트용 — 표준 MCP 클라이언트는 initialize 한다)은 응답이 닫히면 정리한다. 이 길도 v3 도구만 준다(2026-12-03 — 예전 도구 이름은 없는 도구)
  const server = createMcpServer({ service, user, version: pkg.version, agentName: agentFromRequest(req, pathAgent), agentSession: claimOwner, trackOperation, toolset: mcpToolset(req) });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close().catch(() => {}); server.close().catch(() => {}); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
const mcpErr = (res) => (e) => { console.error(e); if (!res.headersSent) res.status(500).end(); };
// GET SSE는 연결이 닫힐 때까지 SDK가 기다린다. 작업 drain에는 도구 실행만 포함하고
// 수신 스트림 자체는 마지막 전송 정리 단계에서 닫아 순환 대기를 피한다.
const recordedMcpHttp = (req, res, handle) => req.method !== 'POST' ? handle() : withAiDebug({
    directory: path.join(cfg.dataDir, 'runtime', 'ai-debug'),
    context: { route: 'mcp-http', rpcId: req.body?.id, tool: req.body?.params?.name,
      docId: req.body?.params?.arguments?.doc_id, requestId: req.body?.params?.arguments?.request_id, attempt: req.body?.params?.arguments?.expected_attempt },
    state: () => debugServiceState(service, req.body?.params?.arguments),
  }, async () => {
    debugRecord('http.mcp.body', req.aiDebugRaw ?? req.body);
    const trace = currentAiDebug(), json = res.json.bind(res);
    res.json = value => { trace.record('http.mcp.result', value, { status: res.statusCode }); return json(value); };
    await handle();
    debugRecord('http.mcp.finished', { status: res.statusCode });
  });
const mcpRoute = (req, res) => {
  const run = () => recordedMcpHttp(req, res, () => handleMcp(req, res, req.params.token, req.params.agent));
  return (req.method === 'GET' ? run() : trackOperation(run)).catch(mcpErr(res));
};
// 관리자 실험 MCP 경로(/mcp/admin-test — server/admin-mcp.js·experiments/mcp-lab)는 예전 연결(v1) 도구 위에 지은 것이라 2026-12-03 MCP 를 v3 하나로 하며 지웠다
// (사본 backups/mcp-v3-only_2026-12-03/server/admin-mcp.js·admin-mcp-stdio.js — 그 주소는 이제 /mcp 처럼 v3 로 답하지 않고 없는 경로다)
app.all('/mcp', mcpRoute);
app.all('/mcp/t/:token', mcpRoute);
app.all('/mcp/t/:token/:agent', mcpRoute);

// ── 정적 파일 ──
// .wasm 은 언제나 application/wasm(스트리밍 컴파일), .html 은 늘 새로 확인(no-cache)
function staticHeaders(res, file) {
  if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm');
  if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
}
// 편집기(rhwp-studio 자체 빌드, §1.1): 이름에 해시가 든 assets/ 는 1년 불변 캐시(다시 빌드하면 이름이 바뀌어 새로 받는다),
// 글꼴(fonts/, 이름에 해시 없음)은 30일, 나머지(index.html·init 스크립트·cowork-build.json)는 늘 새로 확인(no-cache).
// js·css·wasm 등은 compressedStatic 이 br/gzip 으로 보낸다. 빌드가 없으면 503 + 안내
const STUDIO_MISSING = '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>편집기 빌드 필요</title></head>'
  + '<body style="font-family:sans-serif;max-width:40em;margin:3em auto;line-height:1.6"><h1>편집기(rhwp-studio)가 아직 빌드되지 않았습니다</h1>'
  + '<p>서버 폴더에서 <code>npm run build:studio</code> 를 먼저 실행하세요. 빌드가 끝나면 이 페이지를 새로 고치면 됩니다(서버를 다시 켤 필요 없음).</p></body></html>';
const studioAssets = path.join(cfg.studioDir, 'assets') + path.sep;
const studioFonts = path.join(cfg.studioDir, 'fonts') + path.sep;
function studioHeaders(res, file) {
  staticHeaders(res, file);
  res.setHeader('Cache-Control', file.startsWith(studioAssets) ? 'public, max-age=31536000, immutable'
    : file.startsWith(studioFonts) ? 'public, max-age=2592000' : 'no-cache');
}
const studioCompressed = compressedStatic(cfg.studioDir, { setHeaders: studioHeaders });
const studioStatic = express.static(cfg.studioDir, { setHeaders: studioHeaders });
// [2026-12-13] 앱 묶음(scripts/package-portable.mjs)은 엔진 WASM 을 한 벌만 싣는다 — 편집기 빌드의 해시 이름 사본(assets/rhwp_bg-….wasm)을 빼고
// 그 이름과 sha256 을 studio 폴더의 cowork-engine-alias.json 에 적는다. 그 이름을 물으면 엔진 패키지(cfg.enginePkgDir)의 같은 바이트를 보낸다.
// sha256 이 다르면 잇지 않는다(404). 파일이 studio 폴더에 그대로 있으면(개발·운영 폴더) 이 길은 쓰이지 않는다.
let engineAliasMemo = null;
function studioEngineAlias(reqPath) {
  const list = path.join(cfg.studioDir, 'cowork-engine-alias.json');
  const wasm = path.join(cfg.enginePkgDir, 'rhwp_bg.wasm');
  let ls, ws;
  try { ls = fs.statSync(list); ws = fs.statSync(wasm); } catch { return false; }
  const key = `${ls.mtimeMs}:${ls.size}:${ws.mtimeMs}:${ws.size}`;
  if (engineAliasMemo?.key !== key) {
    const names = new Set();
    try {
      const files = JSON.parse(fs.readFileSync(list, 'utf8')).files || {};
      const sha = crypto.createHash('sha256').update(fs.readFileSync(wasm)).digest('hex');
      for (const [rel, want] of Object.entries(files)) if (want === sha && /^assets\/rhwp_bg-[\w-]+\.wasm$/.test(rel)) names.add(`/${rel}`);
    } catch { names.clear(); }
    engineAliasMemo = { key, names };
  }
  return engineAliasMemo.names.has(reqPath);
}
const engineAliasHeaders = (res, file) => { staticHeaders(res, file); res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); };
const engineAliasCompressed = compressedStatic(cfg.enginePkgDir, { setHeaders: engineAliasHeaders });
const engineAliasStatic = express.static(cfg.enginePkgDir, { setHeaders: engineAliasHeaders });
app.use('/studio', (req, res, next) => {
  if (!fs.existsSync(path.join(cfg.studioDir, 'index.html'))) return res.status(503).set('Cache-Control', 'no-store').type('html').send(STUDIO_MISSING);
  if ((req.method === 'GET' || req.method === 'HEAD') && studioEngineAlias(req.path) && !fs.existsSync(path.join(cfg.studioDir, req.path))) {
    req.url = '/rhwp_bg.wasm';
    return engineAliasCompressed(req, res, () => engineAliasStatic(req, res, next));
  }
  studioCompressed(req, res, () => studioStatic(req, res, next));
});
app.use('/studio', (req, res) => res.status(404).type('text/plain').send('Not found'));
// rhwp 는 고정 스냅샷(vendor/rhwp, v0.8.7)에서 내보낸다(node_modules/@rhwp 에 기대지 않음)
function staticDir(dir, opts = {}) {
  return [compressedStatic(dir, opts), express.static(dir, opts)];
}
app.use('/vendor/rhwp-editor', staticDir(path.join(root, 'vendor/rhwp/npm/editor'), { setHeaders: staticHeaders }));
app.use('/vendor/rhwp-core', staticDir(cfg.enginePkgDir, { setHeaders: staticHeaders }));
app.use('/vendor/vue.esm-browser.prod.js', express.static(path.join(root, 'node_modules/vue/dist/vue.esm-browser.prod.js')));
// [hwpx-cowork] 2026-12-08 PDF 쪽 그림 → HWPX(web 판 폴더 pdf-open-choice.js): 브라우저가 쪽을 그릴 pdf.js(서버가 글 뽑기에 쓰는 unpdf 의 작업자 없는 묶음)와
// 한글 글꼴을 싣지 않은 PDF 에 필요한 CMap·표준 글꼴·디코더(GenOffice PDF 보기 빌드의 pdf.js 자원 — 판이 달라도 꼴이 같다, 없으면 그 자원 없이 그린다)
app.use('/vendor/pdfjs/pdfjs.mjs', express.static(path.join(root, 'node_modules/unpdf/dist/pdfjs.mjs'), { setHeaders: staticHeaders }));
for (const part of ['cmaps', 'standard_fonts', 'wasm']) {
  const dir = path.join(root, 'integrations', 'genoffice', 'web-apps', 'pdf', 'dist', 'pdfjs', part);
  if (fs.existsSync(dir)) app.use(`/vendor/pdfjs/${part}`, express.static(dir, { setHeaders: staticHeaders }));
}
// 소개 화면(web/teaser·teaser3)이 빠진 배포 묶음에서는
// 첫 방문 이동(web/intro.js)과 '소개 영상' 링크는 next 주소(같은 사이트 경로만)로 바로 넘긴다
for (const intro of ['teaser', 'teaser3']) {
  if (fs.existsSync(path.join(root, 'web', intro, 'index.html'))) continue;
  app.get([`/${intro}`, `/${intro}/`, `/${intro}/index.html`], (req, res) => {
    const raw = typeof req.query.next === 'string' ? req.query.next : '/';
    const url = new URL(/^\/(?![/\\])/.test(raw) && !/[\\\x00-\x20]/.test(raw) ? raw : '/', 'http://local.invalid');
    url.searchParams.set('teaser', '0');
    res.set('Cache-Control', 'no-store').redirect(302, `${url.pathname}${url.search}`);
  });
}
// [hwpx-cowork] 2026-12-21 판 폴더(web/app-<해시 12자>/ — scripts/web-release.mjs 가 원본 web/ 에서 만드는 생성물)는 내용이 바뀌면 이름이 바뀐다
// → 1년 불변 캐시(모듈 120여 개를 열 때마다 다시 묻지 않는다). 옛 꼴 판 폴더(cowork-…, 손으로 고치던 폴더)와 루트 파일은 지금처럼 매번 확인한다.
const webBundleFile = /[\\/]app-[0-9a-f]{12}[\\/]/u;
const webHeaders = (res, file) => { if (webBundleFile.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); };
app.use('/', staticDir(path.join(root, 'web'), { setHeaders: webHeaders }));

// ── 본문 해석 오류(크기 초과 등)는 JSON 으로 ──
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (req.aiDebugRaw) {
    try { createAiDebug({ directory: path.join(cfg.dataDir, 'runtime', 'ai-debug'), context: { route: 'mcp-http', stage: 'body-parser' } })
      .record('http.mcp.rejected', req.aiDebugRaw, { error: debugError(err) }); }
    catch (loggingError) { return res.status(500).json({ error: loggingError.code, message: loggingError.message }); }
  }
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'TOO_LARGE', message: `파일·본문이 너무 큽니다(최대 ${Math.round((err.limit || attachMaxBytes(cfg)) / 1048576)}MB)` });
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'BAD_JSON', message: 'JSON 본문을 읽지 못했습니다' });
  console.error(err);
  res.status(err?.status || 500).json({ error: 'internal', message: err?.message || String(err) });
});

const server = http.createServer(app);
// [2026-12-11] 큰 첨부(최대 2GB)를 느린 회선으로 올려도 끊기지 않게 — 한 요청을 받는 시간(머리는 따로 headersTimeout 60초 그대로)
server.requestTimeout = UPLOAD_TIMEOUT_MS;
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (draining) { socket.destroy(); return; }
  let u; try { u = new URL(req.url, 'http://x'); } catch { socket.destroy(); return; }
  if (desktop && !desktop.authorize(req)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
  if (desktop && u.pathname === '/local/stdio') { desktop.upgrade(req, socket, head); return; }
  if (u.pathname !== '/ws') { socket.destroy(); return; }
  const wsToken = u.searchParams.get('token');
  const gate = tokenGate(req, wsToken);
  if (gate.blocked) { socket.end(`HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${gate.blocked}\r\nConnection: close\r\n\r\n`); return; }
  const resolved = resolveRequestAuth(wsToken); const user = resolved.user; const docId = u.searchParams.get('doc');
  if (!user && wsToken) noteFailure(gate);
  let meta = null; try { meta = docId ? store.peekMeta(docId) : null; } catch { meta = null; }   // 읽기 권한만 본다 — 읽기 전용 사본
  // [hwpx-cowork] 2026-12-21 office 문서(o…)도 같은 허브 방에 — HWPX meta 가 없을 때만, 읽기 권한은 office 문서 권한(server/office.js canWatch)
  const officeOk = !meta && !!user && !!docId && !!service.office?.canWatch?.(user, docId);
  if (!user || (!officeOk && (!meta || !service.canRead(user, meta)))) { socket.destroy(); return; }
  hub.wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, { docId, user, session: resolved.session }));
});
server.on('error', (e) => {
  runtimeJournal.write('http-server-error', { code: e.code, message: e.message });
  console.error(e.code === 'EADDRINUSE' ? `[hwpx-cowork] 포트 ${cfg.port} 를 이미 쓰고 있습니다(${cfg.host}). 다른 서버를 끄거나 HWPX_COWORK_PORT 를 바꾸세요.` : `[hwpx-cowork] 서버 오류: ${e.message}`);
  process.exit(1);
});
// 예시 문서(2026-12-02 — server/example-docs.js, config.examples.seed: 개인용 앱의 첫 설정): 문서함이 처음 열리기 전에 한 번만 넣는다.
// 알림 글은 listen 뒤에 찍는다 — 빈 포트로 띄운 서버의 stdout 첫 줄은 'LISTENING <port>' 여야 한다(시험 받침·실행기)
let exampleSeed = null;
try { exampleSeed = await seedExampleDocs({ service, config: cfg, kinds: 'hwpx' }); }
catch (e) { exampleSeed = { seeded: [], errors: [e.message] }; }
// [hwpx-cowork] 2026-12-22 문서 정보(meta.json)를 접속 받기 전에 한 번 읽어 둔다 — 첫 목록·첫 AI 훑기가 메인을 멈추지 않게(문서 715건 0.4~0.7초)
try { store.peekList(); } catch (e) { console.error('[저장소] 미리 읽기:', e.message); }
if (pipeSession) clearStaleSocket(pipeSession);   // [hwpx-cowork] 2026-12-31 비정상 종료 뒤 다시 켜질 때(Mac)
server.listen(pipeSession ? { path: pipeSession.socketPath } : { port: cfg.port, host: cfg.host }, () => {
  try { if (!docWorkers) service.warmStartup?.(); } catch { /* [hwpx-cowork] 2026-12-11 마스터 캐시 미리 데움(표준서식) — 실패해도 서버는 그대로 */ }
  if (!pipeSession && cfg.port === 0) {
    // 시험 받침(§6.0): 빈 포트로 띄우면 실제 포트를 stdout 첫 줄에, 이 프로세스 표식(nonce)을 둘째 줄에 알린다
    cfg.port = server.address().port;
    if (cfg.publicUrlAuto) cfg.publicUrl = `http://localhost:${cfg.port}`;
    console.log(`LISTENING ${cfg.port}`);
    console.log(`NONCE ${NONCE}`);
  }
  restartControl.markReady({ host: cfg.host, port: pipeSession ? null : cfg.port, nonce: NONCE, publicUrl: cfg.publicUrl });
  if (cfg.formatCheck?.hangul !== false) startHangulProbe().catch(() => {});
  if (pipeSession) console.log('[hwpx-cowork] 개인 문서함 · 로컬 stdio 연결');
  else {
    console.log(`[hwpx-cowork ${pkg.version}] http://${cfg.host}:${cfg.port}  (publicUrl ${cfg.publicUrl})`);
    console.log(`  MCP endpoint: ${cfg.publicUrl}/mcp  (Authorization: Bearer <token>)  또는 ${cfg.publicUrl}/mcp/t/<token>`);
  }
  if (service.telemetry?.enabled) { let h = ''; try { h = new URL(cfg.telemetry.endpoint).host; } catch { /* 주소 */ } console.log(`  텔레메트리: OTLP/HTTP → ${h}${cfg.telemetry.content ? ' (글 포함)' : ''}`); }
  console.log(`  서버 AI: ${ai.enabled ? (ai.mock ? '모의 AI' : '켜짐 (' + ai.agentName + ' · ' + cfg.ai.model + ')') : '꺼짐 — ' + ai.reason}`);
  // [hwpx-cowork] 2026-12-23 이 자리(요청 처리기 밖)에서 던지면 프로세스가 끝나고, 감독이 다시 띄워도 같은 자리에서 또 끝난다 — 문서·연결 파일을 못 읽어도 서버는 켜져 있게 한다(아래 PC 폴더도)
  try {
    const documents = store.peekList();
    console.log(`  사용자 ${cfg.users.length}명, 문서 ${documents.length}건, 데이터 ${cfg.dataDir}`);
    for (const doc of documents) for (const request of doc.requests || []) {
      if (request.finalReviewQueued) service.dispatchFinalReview(doc.id, request.rid);
    }
  } catch (e) { console.error('[저장소] 시작할 때 문서를 훑지 못했습니다:', e.message); }
  const st = studioInfo();
  if (st.mode === 'remote') console.log(`  편집기: ${cfg.studioUrl} (studio.mode=remote — cowork 플러그인 없음, 편집기 안 검토 기능은 꺼짐)`);
  else {
    console.log(st.built ? `  편집기: /studio/ (${cfg.studioDir}${st.buildInfo?.builtAt ? `, 빌드 ${st.buildInfo.builtAt}` : ''})` : '  편집기: 빌드가 없습니다 — npm run build:studio 를 먼저 실행하세요(그때까지 /studio/ 는 503)');
    if (cfg.studioUrlSet && /^https?:/i.test(cfg.studioUrl)) console.log(`  config.studioUrl(${cfg.studioUrl}) 은 쓰지 않습니다 — studio.mode=local 이라 /studio/ 를 씁니다(remote 일 때만 씀)`);
  }
  if (service.local) {
    try {
      const links = service.local.links();
      console.log(`  PC 폴더 연결: 켜짐 — ${links.length ? links.map((l) => l.path).join(', ') : '연결한 폴더 없음(문서함의 [PC 폴더 연결])'}`);
      service.local.scan().catch(() => {});   // 지난 실행에서 못 쓴 기록·그사이 밖에서 바뀐 파일을 맞춘다
    } catch (e) { console.error('[PC 폴더] 연결을 읽지 못했습니다:', e.message); }
  }
  if (cfg.configFile !== path.join(root, 'config.json')) console.log(`  설정 파일: ${cfg.configFile}`);
  if (exampleSeed?.seeded?.length) console.log(`  예시 문서: ${exampleSeed.seeded.map((x) => x.exampleId).join(', ')} 을(를) 개인 문서함에 넣었습니다`);
  if (exampleSeed?.retired?.length) console.log(`  앞 판 예시 문서: ${exampleSeed.retired.map((x) => x.exampleId).join(', ')} 을(를) 문서함에서 빼 ${exampleSeed.retired[0].to.split('/')[0]}/ 로 옮겼습니다(지우지 않음)`);
  for (const message of exampleSeed?.errors || []) console.error(`  예시 문서를 넣지 못했습니다: ${message}`);
  // [hwpx-cowork] 2026-12-29 PPTX 예시(server/examples/<id> 의 kind:'pptx')는 GenOffice 를 띄워야 해서 접속을 받은 뒤에 넣는다 — 첫 화면을 기다리게 하지 않는다
  if (exampleSeed) seedExampleDocs({ service, config: cfg, kinds: 'office' }).then((r) => {
    if (r?.seeded?.length) console.log(`  예시 문서: ${r.seeded.map((x) => x.exampleId).join(', ')} 을(를) 개인 문서함에 넣었습니다`);
    for (const message of r?.errors || []) console.error(`  예시 문서를 넣지 못했습니다: ${message}`);
  }).catch((e) => console.error('  예시 문서를 넣지 못했습니다:', e.message));
  // 이전 manuals.seed 설정과의 호환. 설명서는 이제 튜토리얼 메뉴에서 시작하므로 미리 배포하지 않는다.
  seedManualsOnce({ cfg, root, port: cfg.port, log: (m) => console.log(`  사용 설명서: ${m}`) })
    .catch((e) => console.error(`  사용 설명서를 넣지 못했습니다: ${e.message}`));
});

async function prepareShutdown({ reason = 'restart' } = {}) {
  runtimeJournal.write('drain-start', { reason, requests: activeRequests.size, operations: activeOperations.size, queues: store.queues.size });
  // 다른 편집기에도 마지막 자동 저장 기회를 준 뒤 새 쓰기 요청을 닫는다.
  hub.broadcastAll({ type: 'server', action: 'restarting', reason, delayMs: 1200 });
  await new Promise((resolve) => setTimeout(resolve, 1200));
  draining = true;
  await mcpEvents.close();
  for (;;) {
    // PC 폴더 문서: 아직 PC 파일에 쓰지 않은 기록을 지금 쓴다(문서 큐를 거친다 — 아래에서 함께 기다린다)
    if (service.local) await service.local.flush().catch((e) => console.error('[PC 폴더] 끄기 전 저장:', e.message));
    const pending = [...activeRequests, ...activeOperations, ...store.queues.values()];
    if (pending.length) await Promise.allSettled(pending);
    await new Promise((resolve) => setImmediate(resolve));
    if (!activeRequests.size && !activeOperations.size && !store.queues.size) break;
  }
  runtimeJournal.write('drain-work-complete', { reason });
  await docWorkers?.close();
  await service.agencyEval?.close?.();   // [hwpx-cowork] 2026-12-19 L6 도는 엔진 평가(자식 프로세스)를 끈다 — 평가는 판단 자료라 기다리지 않는다
  await service.telemetry?.close?.();   // (던지지 않는다) 남은 텔레메트리 구간을 보낸다(오래 걸리면 5초에서 그만)
  clearInterval(mcpSessionTimer);
  clearInterval(browserSessionTimer);
  health.close();
  routeCtx.agents?.closeAll();
  desktop?.close();
  // 긴 SSE·MCP·WS 연결은 저장이 끝난 다음 정리한다.
  const sessions = [...mcpSessions.values()]; mcpSessions.clear();
  await Promise.race([
    Promise.allSettled(sessions.map((entry) => entry.server.close())),
    new Promise((resolve) => setTimeout(resolve, 800)),
  ]);
  for (const ws of hub.wss.clients) ws.close(1001, 'Server restart');
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeIdleConnections?.();
  const forceTransports = setTimeout(() => {
    for (const ws of hub.wss.clients) ws.terminate();
    server.closeAllConnections?.();
  }, 800);
  await closed;
  clearTimeout(forceTransports);
  hub.wss.close();
  runtimeJournal.write('drain-complete', { reason });
}
