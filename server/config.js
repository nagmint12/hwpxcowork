import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/** 응답 크기 한도 기본값과 범위(글자) */
export const LIMIT_DEFAULTS = Object.freeze({ mcpResponseChars: 100_000 });
export const LIMIT_RANGE = Object.freeze({ mcpResponseChars: [5000, 1000000] });
export function clampLimit(v, [min, max] = LIMIT_RANGE.mcpResponseChars) {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : LIMIT_DEFAULTS.mcpResponseChars;
}

/**
 * 개인 토큰 스스로 발급(2026-11-18 사용자 요청 — 관리자 [기능 설정]에서 켠다, 기본 끔).
 * 켜면 로그인 화면에서 누구나 이름을 넣고 자기 접속 토큰을 받는다(server/admin-accounts.js issueSelf).
 * role = 발급 계정의 역할(관리자는 고를 수 없다), max = 스스로 발급한 계정 수 한도(넘으면 받지 않는다)
 */
export const SELF_ISSUE_ROLES = Object.freeze(['editor', 'viewer']);
export const SELF_ISSUE_MAX_RANGE = Object.freeze([1, 1000]);
export const SELF_ISSUE_DEFAULTS = Object.freeze({ enabled: false, role: 'editor', max: 50 });
export function normalizeSelfIssue(v) {
  const o = obj(v); const max = Number(o.max);
  return {
    enabled: o.enabled === true,
    role: SELF_ISSUE_ROLES.includes(o.role) ? o.role : SELF_ISSUE_DEFAULTS.role,
    max: Number.isInteger(max) && max >= SELF_ISSUE_MAX_RANGE[0] && max <= SELF_ISSUE_MAX_RANGE[1] ? max : SELF_ISSUE_DEFAULTS.max,
  };
}

/**
 * 브라우저 로그인 세션 만료 설정(2026-12-06): 공용·함께 쓰기 서버에서 웹 로그인 시 서버가 만료 시각이 고정된
 * 세션 토큰을 발급하고, 지정한 시간이 지나면 해당 브라우저의 로그인이 자동으로 풀린다.
 * 최대 2시간(120분) 상한을 넘길 수 없으며, 혼자 쓰기(isPersonalMode)에는 적용하지 않는다.
 */
export const BROWSER_SESSION_TTL_RANGE = Object.freeze([1, 120]);
export const BROWSER_SESSION_DEFAULTS = Object.freeze({ ttlMinutes: 120 });
export const BROWSER_SESSION_MAX_MS = BROWSER_SESSION_TTL_RANGE[1] * 60 * 1000;
export function normalizeBrowserSession(v) {
  const o = obj(v);
  const raw = o.ttlMinutes;
  const n = typeof raw === 'boolean' || raw === null || raw === '' ? NaN : Math.trunc(Number(raw));
  const ttlMinutes = Number.isFinite(n) && n >= BROWSER_SESSION_TTL_RANGE[0]
    ? Math.min(BROWSER_SESSION_TTL_RANGE[1], n)
    : BROWSER_SESSION_DEFAULTS.ttlMinutes;
  return { ttlMinutes };
}
export const browserSessionEnabled = (cfg) => !isPersonalMode(cfg);
/**
 * 실제 적용할 브라우저 세션 만료 시간(ms).
 * 시험용 환경 변수 HWPX_COWORK_BROWSER_SESSION_TTL_MS(100ms~2시간) · 운영 환경 변수 HWPX_COWORK_BROWSER_SESSION_TTL_MINUTES(1~120분)가
 * 설정 파일보다 우선하지만, 어떤 경우에도 최대 2시간(BROWSER_SESSION_MAX_MS)을 넘지 않는다.
 */
export function browserSessionTtlMs(cfg, env = process.env) {
  const msEnv = Number(env?.HWPX_COWORK_BROWSER_SESSION_TTL_MS);
  if (Number.isFinite(msEnv) && msEnv >= 100) return Math.min(BROWSER_SESSION_MAX_MS, Math.trunc(msEnv));
  const minEnv = Number(env?.HWPX_COWORK_BROWSER_SESSION_TTL_MINUTES);
  if (Number.isFinite(minEnv) && minEnv >= BROWSER_SESSION_TTL_RANGE[0]) {
    return Math.min(BROWSER_SESSION_MAX_MS, Math.trunc(minEnv) * 60 * 1000);
  }
  const { ttlMinutes } = normalizeBrowserSession(cfg?.accounts?.browserSession);
  return Math.min(BROWSER_SESSION_MAX_MS, ttlMinutes * 60 * 1000);
}

/** 설치한 앱(Windows 앱이 띄운 서버 또는 설치 도우미로 만든 설정)인가 — 중앙 서버(운영)는 아니다 */
export const isInstalledApp = (config) => config?.installation?.guided === true || process.env.HWPX_COWORK_DESKTOP_MANAGED === '1';

/**
 * 혼자 쓰기(개인용 — 이 PC 에서 나만 쓰는 설치)인가(2026-12-02 0.7.1). 개인용 첫 설정(deploy/portable/personal.mjs personalConfig —
 * Windows 앱의 '혼자 쓰기'·설치 도우미 --mode personal·npm run personal)만 personal.app = true 이고, 함께 쓰기(sharedConfig)는 false,
 * 중앙 서버(운영)에는 그 칸이 없다. 로그인 화면·관리자 [기능 설정]이 개인 토큰 스스로 발급을 받지 않고, 문서함 위 표시가 '혼자 쓰기'가 된다(/api/config personal)
 */
export const isPersonalMode = (config) => config?.personal?.app === true;

export function installedTutorialConfig(config, root) {
  const tutorial = config.tutorial;
  const installedApp = isInstalledApp(config);
  // 예전 설치 도우미가 남긴 기본 설정을 실행 시 갱신한다. 별도 옵션을 둔 관리자의 설정은 그대로 읽는다.
  if (installedApp && tutorial?.enabled === false && Object.keys(tutorial).length === 1 &&
      fs.existsSync(path.join(root, 'tutorial', '결과보고서.hwpx'))) {
    // preset 'app'(2026-12-02 — 사용자 지시 '윈도우앱의 시작 튜토리얼은 지금 관리자의 설정과 같게 1·2·3·4 만'): 저장한 튜토리얼 구성이 없을 때의
    // 기본 구성을 결과보고서·AI로 보고서 만들기·AI 연결·관리자 참고 넷으로 줄인다(server/tutorial.js appTutorialDefinition)
    return { enabled: true, autoStart: false, introOnLogin: false, examples: true, preset: 'app' };
  }
  // 예전 판 앱이 튜토리얼 설정을 이미 고쳐 저장한 프로필(예: 튜토리얼 AI 고르기 — preset 칸이 없다)도 같은 간소 구성. preset 을 적어 두면(다른 값 포함) 그대로
  if (installedApp && tutorial && typeof tutorial === 'object' && !Array.isArray(tutorial) && !Object.hasOwn(tutorial, 'preset')) return { ...tutorial, preset: 'app' };
  return tutorial;
}

/**
 * 예시 문서 넣기 설정(server/example-docs.js — 2026-12-02 사용자 지시 '예전 Windows 앱에서 업데이트한 사람도 앱이 켜지면 예시 문서가 있게'):
 * 설치한 앱의 설정에 examples 칸이 없으면(예전 판이 만든 프로필) { seed: true } 로 읽는다. 넣기는 데이터 폴더의 표지로 한 번만 —
 * 같은 예시가 이미 있으면 넣지 않고, 사용자가 지운 뒤에는 다시 넣지 않는다. examples: { seed: false } 를 적으면 끈다. 중앙 서버(운영)는 그대로(칸이 없으면 없음)
 * [hwpx-cowork] 2026-12-30 사용자 지시('표준서식이 기본이고 보고서 서식이 추가된다'): 설치한 앱은 formats: true — 기본 보고서 서식(server/examples/seed.json 의 formats)을
 * 공용 기관 서식으로 한 번 넣는다. 설정에 formats 를 적으면 그대로 따른다. 중앙 서버(운영)는 examples.seed 를 켜도 formats 를 적지 않으면 서식은 넣지 않는다
 */
export function installedExamplesConfig(config) {
  if (!isInstalledApp(config)) return config.examples;
  if (!Object.hasOwn(config, 'examples')) return { seed: true, formats: true };
  const e = config.examples;
  return e?.seed === true && !Object.hasOwn(e, 'formats') ? { ...e, formats: true } : e;
}

/** OTLP 머리글 글(OTEL_EXPORTER_OTLP_HEADERS 꼴 'k=v,k2=v2' — 값은 URL 인코딩일 수 있다) → { k: v } */
export function parseOtlpHeaders(text) {
  const out = {};
  for (const part of String(text || '').split(',')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const k = part.slice(0, i).trim(); let v = part.slice(i + 1).trim();
    try { v = decodeURIComponent(v); } catch { /* 그대로 */ }
    if (k) out[k] = v;
  }
  return out;
}

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const TELEMETRY_SERVICE_NAME = 'hwpx-cowork';

/**
 * 텔레메트리 설정(server/telemetry.js — 2026-12-03, 기본 끔): AI 요청 시도·MCP 도구 호출·토큰 사용량을 OTLP/HTTP(JSON)로 보낸다.
 *   enabled(기본 false) · endpoint(수집기 바탕 주소 — `${endpoint}/v1/traces` 로 보냄, 이미 /v1/traces 로 끝나면 그대로) · headers({ 이름: 값 } — 인증 머리글 등)
 *   serviceName(기본 'hwpx-cowork') · content(기본 false — true 일 때만 지시·도구 인자·결과·요약 글을 싣는다) · maxAttrChars(속성 한 칸 글자 수 한도, 기본 4000)
 *   flushMs(모아 보내는 간격, 기본 5000)
 * 환경 변수가 설정을 이긴다: HWPX_COWORK_OTEL_ENDPOINT(주소 + 켬) > OTEL_EXPORTER_OTLP_ENDPOINT(주소만 — 켜지는 않는다) > endpoint,
 * OTEL_EXPORTER_OTLP_HEADERS 는 headers 위에 덮고, OTEL_SERVICE_NAME 은 serviceName, OTEL_SDK_DISABLED=true 면 끈다. 켰는데 주소가 없으면 끈다.
 */
export function normalizeTelemetry(v, env = process.env) {
  const o = obj(v);
  const int = (x, min, maxV, dflt) => { const n = Math.trunc(Number(x)); return Number.isFinite(n) && x !== null && x !== '' ? Math.min(maxV, Math.max(min, n)) : dflt; };
  const headers = {};
  const addHeaders = (h) => {
    for (const [k, val] of Object.entries(obj(h))) {
      if (!HEADER_NAME.test(k) || val == null || typeof val === 'object') continue;
      const s = String(val); if (/[\r\n]/.test(s)) continue;
      headers[k] = s;
    }
  };
  addHeaders(o.headers);
  if (env.OTEL_EXPORTER_OTLP_HEADERS) addHeaders(parseOtlpHeaders(env.OTEL_EXPORTER_OTLP_HEADERS));
  const own = String(env.HWPX_COWORK_OTEL_ENDPOINT || '').trim();
  const endpoint = (own || String(env.OTEL_EXPORTER_OTLP_ENDPOINT || '').trim() || (typeof o.endpoint === 'string' ? o.endpoint.trim() : '')).replace(/\/+$/, '');
  const off = /^(true|1)$/i.test(String(env.OTEL_SDK_DISABLED || '').trim());
  const serviceName = String(env.OTEL_SERVICE_NAME || '').trim() || (typeof o.serviceName === 'string' && o.serviceName.trim() ? o.serviceName.trim().slice(0, 200) : TELEMETRY_SERVICE_NAME);
  return {
    ...o,
    enabled: !off && (o.enabled === true || !!own) && /^https?:\/\//i.test(endpoint),
    endpoint, headers, serviceName,
    content: o.content === true,
    maxAttrChars: int(o.maxAttrChars, 64, 1000000, 4000),
    flushMs: int(o.flushMs, 100, 600000, 5000),
  };
}

/**
 * 설정 읽기. 환경 변수(모두 선택):
 *   HWPX_COWORK_CONFIG       다른 config 파일 경로(시험·체험용 임시 config). 주면 그 파일이 꼭 있어야 한다 —
 *                            없으면 오류(새로 만들지 않는다). 그 파일 안의 상대 경로(dataDir)는 그 파일이 있는 폴더 기준.
 *   HWPX_COWORK_DATA_DIR     데이터 폴더(config.dataDir 대신)
 *   HWPX_COWORK_HOST·_PORT   듣는 주소·포트. PORT=0 이면 빈 포트 — 서버가 stdout 첫 줄에 'LISTENING <port>'
 *   HWPX_COWORK_STUDIO_DIR   편집기(rhwp-studio) 빌드 폴더(studio/dist 대신)
 *   HWPX_COWORK_ENGINE_PKG   서버 차례·/vendor/rhwp-core에 쓸 별도 엔진 패키지
 *   HWPX_COWORK_AI_MOCK=1    모의 AI
 *   HWPX_COWORK_AI=off       서버 AI 강제 끔
 *   HWPX_COWORK_AI_PROVIDER·_MODEL·_GATEWAY·_BASE_URL·_EFFORT  서버 AI 제공자·모델·연결 방식(direct|baze)·API 주소·추론 강도
 *   HWPX_COWORK_ATTACH_MAX_BYTES  첨부 한도(시험용)
 *   HWPX_COWORK_LOCAL=1      PC 폴더 연결 켜기(config.local.enabled 대신 — 개인용 앱), HWPX_COWORK_LOCAL_TRASH 지운 PC 파일을 옮길 폴더(시험용)
 *   HWPX_COWORK_OTEL_ENDPOINT     AI 작업 텔레메트리(OTLP/HTTP JSON) 수집기 주소 — 주면 config.telemetry 를 켠다(normalizeTelemetry)
 *   OTEL_EXPORTER_OTLP_ENDPOINT   표준 OTLP 바탕 주소(config.telemetry.endpoint 대신 — 이것만으로는 켜지 않는다)
 *   OTEL_EXPORTER_OTLP_HEADERS    표준 OTLP 머리글 'k=v,k2=v2'(config.telemetry.headers 위에 덮음)
 *   OTEL_SERVICE_NAME             표준 서비스 이름(config.telemetry.serviceName 대신) · OTEL_SDK_DISABLED=true 면 텔레메트리 끔
 */
export function loadConfig(root) {
  const alt = process.env.HWPX_COWORK_CONFIG;
  let file;
  if (alt) {
    file = path.resolve(root, alt);
    if (!fs.existsSync(file)) throw new Error(`HWPX_COWORK_CONFIG 의 config 파일이 없습니다: ${file} (자동으로 만들지 않습니다)`);
  } else {
    file = path.join(root, 'config.json');
    if (!fs.existsSync(file)) fs.copyFileSync(path.join(root, 'config.example.json'), file);
  }
  let cfg;
  try {
    const text = fs.readFileSync(file, 'utf-8');
    cfg = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);   // 메모장이 붙인 BOM 은 건너뛴다
  } catch (e) { throw new Error(`config 파일을 읽지 못했습니다: ${file} — ${e.message}`); }
  cfg.root = root;
  cfg.configFile = file;
  cfg.tutorial = installedTutorialConfig(cfg, root);
  const examples = installedExamplesConfig(cfg);
  if (examples !== cfg.examples) cfg.examples = examples;   // 설치한 앱에서 칸이 없을 때만 — 중앙 서버 설정은 손대지 않는다
  cfg.dataDir = process.env.HWPX_COWORK_DATA_DIR ? path.resolve(root, process.env.HWPX_COWORK_DATA_DIR) : path.resolve(path.dirname(file), cfg.dataDir || 'data');
  cfg.host = process.env.HWPX_COWORK_HOST || cfg.host || '127.0.0.1';
  cfg.port = Number(process.env.HWPX_COWORK_PORT || (cfg.port ?? 8787));
  // publicUrl 을 적지 않았으면 포트에서 만든다(포트 0 이면 서버가 듣기 시작한 뒤 실제 포트로 다시 만든다)
  cfg.publicUrlAuto = !cfg.publicUrl;
  if (process.env.HWPX_COWORK_PUBLIC_URL) { cfg.publicUrl = process.env.HWPX_COWORK_PUBLIC_URL; cfg.publicUrlAuto = false; }
  cfg.publicUrl = (cfg.publicUrl || `http://localhost:${cfg.port}`).replace(/\/$/, '');
  // 편집기: local(기본) = 서버가 /studio/ 로 내보내는 자체 빌드(cowork 플러그인 포함), remote = studioUrl(플러그인 없음)
  cfg.studio = { mode: 'local', ...obj(cfg.studio) };
  if (cfg.studio.mode !== 'remote') cfg.studio.mode = 'local';
  cfg.studioDir = path.resolve(root, process.env.HWPX_COWORK_STUDIO_DIR || path.join('studio', 'dist'));
  cfg.enginePkgDir = path.resolve(root, process.env.HWPX_COWORK_ENGINE_PKG || path.join('vendor', 'rhwp', 'pkg'));
  cfg.studioUrlSet = typeof cfg.studioUrl === 'string' && cfg.studioUrl.trim() !== '';   // 파일에 적혀 있었는지(local 이면 무시한다고 알림)
  cfg.studioUrl = cfg.studioUrlSet ? cfg.studioUrl.trim() : 'https://edwardkim.github.io/rhwp/';
  cfg.allowAgentApply = cfg.allowAgentApply !== false;
  cfg.users = (cfg.users || []).map((u) => ({ role: 'editor', ...u }));
  const aiSection = obj(cfg.ai);
  const provider = process.env.HWPX_COWORK_AI_PROVIDER || aiSection.provider || 'anthropic';
  const anthropic = ['anthropic', 'claude'].includes(provider);
  // [hwpx-cowork] 2026-12-21 모델 기본값을 코드에 두지 않는다 — config.ai.model(또는 HWPX_COWORK_AI_MODEL)로 정한다(쓸 수 있는 ID 는 그 키의 모델 목록)
  // effort 기본(medium)은 Claude 만 — OpenAI·Gemini 는 적었을 때만 보낸다(추론이 없는 모델은 reasoning 을 거절한다)
  cfg.ai = { enabled: false, provider, keyFile: anthropic ? '~/.needs/anthropic_api_key.txt' : null, model: null, effort: anthropic ? 'medium' : null, maxProposals: 10, ...aiSection, provider };
  if (process.env.HWPX_COWORK_AI_MODEL) cfg.ai.model = process.env.HWPX_COWORK_AI_MODEL;
  // API 연결 방식(direct·baze)·기본 주소·추론 강도 — server/ai.js AI_GATEWAYS
  if (process.env.HWPX_COWORK_AI_GATEWAY) cfg.ai.gateway = process.env.HWPX_COWORK_AI_GATEWAY;
  if (process.env.HWPX_COWORK_AI_BASE_URL) cfg.ai.baseUrl = process.env.HWPX_COWORK_AI_BASE_URL;
  if (process.env.HWPX_COWORK_AI_EFFORT) cfg.ai.effort = process.env.HWPX_COWORK_AI_EFFORT;
  if (process.env.HWPX_COWORK_AI_MAX_TOKENS) {
    const n = Number(process.env.HWPX_COWORK_AI_MAX_TOKENS);
    if (Number.isInteger(n) && n >= 1024 && n <= 128000) cfg.ai.maxTokens = n;
  }
  // 서버 AI 우선순위(앞이 이긴다): HWPX_COWORK_AI=off(강제 끔: enabled·mock 모두 false) > HWPX_COWORK_AI_MOCK=1(모의)
  //   > config.ai.mock > config.ai.enabled(+키 파일). 시험 받침은 AI 를 끌 때 off 를 써서, 밖에서 받은 MOCK=1 이 있어도 꺼지게 한다.
  if (process.env.HWPX_COWORK_AI_MOCK === '1') cfg.ai.mock = true;
  if (/^(off|0|false)$/i.test(String(process.env.HWPX_COWORK_AI || '').trim())) { cfg.ai.enabled = false; cfg.ai.mock = false; cfg.ai.forcedOff = true; }
  // [2026-12-11] 사용자 지시: 첨부 한 파일 최대 기본 2GB(관리자 [기능 설정]에서 1MB~2GB — server/upload-limits.js·admin-accounts.js)
  cfg.attachments = { maxBytes: 2048 * 1048576, maxTextChars: 200000, maxPerDoc: 100, ...(cfg.attachments || {}) };
  // 시험용: 첨부 한도를 config.json 을 고치지 않고 낮춘다(413 경로 확인)
  if (Number(process.env.HWPX_COWORK_ATTACH_MAX_BYTES) > 0) cfg.attachments.maxBytes = Number(process.env.HWPX_COWORK_ATTACH_MAX_BYTES);
  if (cfg.ai.keyFile) cfg.ai.keyFile = cfg.ai.keyFile.replace(/^~(?=$|[\\/])/, os.homedir());
  // AI 에 보내는 응답 크기(관리자 → 서버 설정에서 바꿈): MCP 도구 한 번의 응답 글자 수 한도.
  // Claude Code 는 MCP 도구 결과가 2만 5천 토큰(MAX_MCP_OUTPUT_TOKENS 기본)을 넘으면 대화에 싣지 않고 파일로 돌린다 — 한글이 섞인 JSON 은 대략 2자 = 1토큰
  cfg.limits = { ...LIMIT_DEFAULTS, ...obj(cfg.limits) };
  cfg.limits.mcpResponseChars = clampLimit(cfg.limits.mcpResponseChars);
  // 계정 기능(관리자 → 기능 설정, 바로 적용): selfIssue = 로그인 화면의 개인 토큰 스스로 발급(기본 끔 — normalizeSelfIssue)
  // browserSession = 브라우저 로그인 세션 만료 시간(기본·최대 120분 = 2시간, 혼자 쓰기 제외 — normalizeBrowserSession)
  cfg.accounts = { ...obj(cfg.accounts) };
  cfg.accounts.selfIssue = normalizeSelfIssue(cfg.accounts.selfIssue);
  cfg.accounts.browserSession = normalizeBrowserSession(cfg.accounts.browserSession);
  // 개인 에이전트(§2.2): 요청 선점 lease(분), 요청자·관리자 아닌 사람도 맡을 수 있는지
  cfg.agents = { leaseMinutes: 15, othersCanTake: false, ...obj(cfg.agents) };
  cfg.agents.leaseMinutes = Number(cfg.agents.leaseMinutes) > 0 ? Number(cfg.agents.leaseMinutes) : 15;
  cfg.agents.othersCanTake = cfg.agents.othersCanTake === true;
  // 실험 기능(기본 끔). contentFormat = 내용·형식 나눠 처리(요청 options.workflow='content_format' — 사본에서 내용 단계·형식 단계를 따로 돌린다).
  // 2026-11-16 사용자 결정으로 쓰지 않는다: 형식 단계가 큰 문서에서 서버를 멈추게 했고 그 요청이 밤새 되풀이됐다(docs/MCP_REDESIGN_2026-11-16.md §2).
  // 끄면 편집기의 선택 칸이 사라지고, 그 방식의 새 요청·맡기는 받지 않으며, 남아 있던 그 방식의 요청은 실패로 닫는다(다시 요청하면 보통 방식).
  // 2026-12-03: 이 실험의 도구(get_edit_workspace·edit_workspace·publish_edit_workspace)는 예전 MCP 연결(v1)에만 있었다 — MCP 를 v3 하나로 하며 함께 지워
  // 다시 켤 수 없다(config.experiments.contentFormat·HWPX_COWORK_CONTENT_FORMAT 을 줘도 끔. 사본 backups/mcp-v3-only_2026-12-03/)
  cfg.experiments = { ...obj(cfg.experiments), contentFormat: false };
  // 기관 서식 skill(v3 실험 — server/agency-flag.js, 2026-12-03): 기본 끔. 서버 시작 때 읽는다(바꾸면 재시작)
  // 설치한 앱(Windows 앱·설치 도우미 — isInstalledApp)은 칸이 없으면 켬(2026-12-04 0.7.7 — 사용자 결정 '켜는 걸 기본으로'). false 를 적으면 끈다. 중앙 서버(운영)는 그대로
  cfg.experiments.agencySkill = cfg.experiments.agencySkill === true ||
    (cfg.experiments.agencySkill === undefined && isInstalledApp(cfg));
  // MCP 연결은 v3 하나다(2026-12-03 사용자 지시 — 예전 연결 v1·v2·lean 은 지웠다). 옛 설정 config.mcp.defaultSurface 가 'v1'·'v2' 여도 v3 로 연다
  // (값은 읽고 버린다 — 알리기만). server/index.js·server/mcp2.js 는 이 값을 보지 않는다
  cfg.mcp = { ...obj(cfg.mcp) };
  if (cfg.mcp.defaultSurface != null && !/^v?3$/i.test(String(cfg.mcp.defaultSurface).trim())) console.error(`[hwpx-cowork] config.mcp.defaultSurface "${String(cfg.mcp.defaultSurface).slice(0, 10)}" 는 더 쓰지 않습니다 — MCP 는 v3 만 지원합니다(v3 로 엽니다)`);
  cfg.mcp.defaultSurface = 'v3';
  // AI 작업 텔레메트리(server/telemetry.js — 2026-12-03, 기본 끔): OTLP/HTTP 수집기로 요청 시도·도구 호출·사용량. 환경 변수가 이긴다(normalizeTelemetry)
  cfg.telemetry = normalizeTelemetry(cfg.telemetry);
  // PC 폴더 연결(server/local-folders.js — 개인용 앱): 서버 PC 의 폴더를 관리자의 개인 문서함에 비춘다. 기본 끔(중앙 서버에서는 켜지 않는다).
  // HWPX_COWORK_LOCAL=1 로도 켠다. writeDelayMs = 고친 뒤 PC 파일에 쓰기까지 모으는 시간, trash = 'recycle'(Windows 휴지통, 기본)|'folder'(<dataDir>/local-trash)
  cfg.local = { enabled: false, ...obj(cfg.local) };
  cfg.local.enabled = cfg.local.enabled === true || process.env.HWPX_COWORK_LOCAL === '1';
  // 변경 요청(§3.3): 작성자가 반영하려면 다른 사람 승인이 몇 개 필요한지(0 이면 승인 없이)
  const crSection = cfg.changeRequests && typeof cfg.changeRequests === 'object' && !Array.isArray(cfg.changeRequests);
  cfg.changeRequests = { requireApprovals: 1, ...obj(cfg.changeRequests) };
  const ra = Number(cfg.changeRequests.requireApprovals);
  cfg.changeRequests.requireApprovals = Number.isInteger(ra) && ra >= 0 ? ra : 1;
  // 제안 '기준에 바로 적용'(REST apply·applyNow, §5.1): false(기본)면 관리자만 — 편집자는 '내 수정본에 반영' 뒤 변경 요청으로.
  // changeRequests 구역이 아예 없는 config(v0.2 때 만든 파일)는 v0.2 처럼 누구나(true) — v0.2 계약(api_v2·api_smoke)을 그대로 지킨다.
  // 그때 directApplyLegacy = true(서버가 시작할 때 한 줄 알림). MCP apply_proposal 은 따로 allowAgentApply 를 본다
  const da = cfg.changeRequests.allowDirectApply;
  cfg.changeRequests.directApplyLegacy = !crSection && typeof da !== 'boolean';
  cfg.changeRequests.allowDirectApply = typeof da === 'boolean' ? da : cfg.changeRequests.directApplyLegacy;
  return cfg;
}

/**
 * 공용 서버 AI(config.ai — 서버에 둔 API 키)를 계정별로 제한하는가(2026-11-10).
 * config.ai.restrictUsers 가 true·false 면 그대로, 없으면 서버 AI 가 실제 API 키를 들고 있을 때만 제한한다 —
 * 키가 든 연결은 쓰는 만큼 돈이 나가고, 모의 AI·키 없는 로컬 모델(noAuth)은 비용이 없다.
 * @param ai AiProposer(server/ai.js) — key 가 있으면 실제 키
 */
export function serverAiRestricted(cfg, ai) {
  const v = cfg?.ai?.restrictUsers;
  return typeof v === 'boolean' ? v : !!(ai && ai.key && !ai.mock);
}

/** 이 사람이 공용 서버 AI 를 쓸 수 있는가: 제한하지 않으면 누구나, 제한하면 users[].serverAi === true 인 계정만(관리자도 같다) */
export function serverAiAllowed(cfg, ai, name) {
  if (!serverAiRestricted(cfg, ai)) return true;
  return !!name && !!cfg?.users?.some((u) => u.name === name && u.serverAi === true);
}

export function userByToken(cfg, token) {
  if (!token) return null;
  return cfg.users.find((u) => u.token && u.token === token) || null;
}

/** 요청에서 토큰을 찾는다: Authorization: Bearer, ?token=, 경로 /t/<token> */
export function tokenFromRequest(req, pathToken) {
  if (pathToken) return pathToken;
  const h = req.headers['authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (m) return m[1].trim();
  const x = req.headers['x-api-key']; if (x) return String(x);
  try { const u = new URL(req.url, 'http://x'); const q = u.searchParams.get('token'); if (q) return q; } catch { /* ignore */ }
  return null;
}
