// 관리자: 사용자(이름·역할·접속 토큰) 관리와 AI 응답 크기 한도.
// config 파일을 판(revision) 검사 뒤 원자적으로 고치고(admin-settings.js 와 같은 판), 실행 중인 설정에도 바로 반영한다(재시작 없음).
// 토큰은 관리자가 직접 정한다(시험용이면 짧아도 됨). 비워 두면 무작위로 만든다. 만들거나 바꿀 때 한 번만 돌려주고, 목록에는 끝 4자리만 보인다.
import { discoverThemes, motionPolicy } from './motion-themes.js';
import { attachMaxBytes, ATTACH_MAX_DEFAULT, ATTACH_MAX_MB_RANGE, openMaxBytes } from './upload-limits.js';   // [2026-12-11] 첨부 한 파일 최대(기능 설정)
import crypto from 'node:crypto';
import fs from 'node:fs';
import { ServiceError } from './service.js';
import { readConfigFile, checkConfigRevision, writeConfigFile } from './admin-settings.js';
import { LIMIT_DEFAULTS, LIMIT_RANGE, SELF_ISSUE_ROLES, SELF_ISSUE_MAX_RANGE, normalizeSelfIssue, isPersonalMode, BROWSER_SESSION_TTL_RANGE, BROWSER_SESSION_DEFAULTS, normalizeBrowserSession, browserSessionEnabled } from './config.js';

export const ROLES = ['admin', 'editor', 'viewer'];
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const newToken = () => crypto.randomBytes(24).toString('base64url');
const tokenHint = (t) => (t ? `…${String(t).slice(-4)}` : '(없음)');
// 직접 정하는 토큰: HTTP 머리글(Authorization: Bearer)·주소(/mcp/t/<토큰>)·환경 변수에 그대로 쓰이므로 영문·숫자와 일부 기호만, 4~200자
export const TOKEN_RE = /^[A-Za-z0-9._~!@$*+=:,-]{4,200}$/;
// 이름: 제어·줄 구분·양방향 제어·BOM 글자를 빼고 공백을 줄인다(작성자 표기·요청 주인 비교에 그대로 쓰인다)
const badCp = (c) => c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x200e || c === 0x200f || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff;
const cleanUserName = (s) => [...String(s ?? '')].filter((ch) => !badCp(ch.codePointAt(0))).join('').replace(/\s+/g, ' ').trim();
const fail = (code, message, status = 400) => new ServiceError(code, message, status);

/** 응답 크기 안내(관리자 화면에 그대로 보인다) — 2026-12-28 다시 확인(Claude Code 2.1.358 실측 — artifacts/runner-limits-20261228/REPORT.md) */
export const LIMIT_GUIDE = Object.freeze({
  model: 'Claude Opus 5.6·5.5: 대화(컨텍스트) 1M 토큰, 한 번 출력 최대 128K 토큰 — 대화 전체로는 넉넉하다.',
  client: 'Claude Code 는 도구 결과 글이 문턱을 넘으면 대화에 싣지 않고 파일로 돌린다(미리보기 2KB 만 모델에 간다). 문턱은 보통 50,000자인데, 이 서버의 도구는 문턱을 여기서 정한 값과 같게 알린다(50,000~500,000자 — 500,000자가 Claude Code 의 상한). 그래서 이 값까지는 결과가 그대로 모델에 닿는다(새로 맺는 연결부터).',
  codex: 'Codex 실행기는 결과 하나를 10만 토큰(약 13만 9천 자)까지 모델에 싣고 넘으면 가운데를 줄인다(실행기 PC 의 환경 변수 HWPX_COWORK_CODEX_TOOL_OUTPUT_TOKENS 로 바꾼다).',
  chars: '한글이 섞인 JSON 은 대략 1.4자 = 1토큰(2026-12 실행 기록에서 0.7토큰/자 안팎). 100,000자 ≈ 7만 토큰, 300,000자 ≈ 21만 토큰.',
  recommend: '값을 올리면 긴 문서의 틀·서식 자료가 한 번에 닿고, 낮추면 서버가 나눠 준다(이어 읽기). 사용 중인 AI 클라이언트의 도구 결과 한도가 더 작으면 낮춘다.',
});

// 개인 토큰 스스로 발급의 서버 전체 속도 한도: 공개 주소의 요청은 TCP 중계를 거쳐 모두 127.0.0.1 로 들어와 IP 별로 셀 수 없다(2026-11-12 확인)
export const SELF_ISSUE_RATE = Object.freeze({ windowMs: 10 * 60 * 1000, max: 10 });
// 사람 이름으로 쓸 수 없는 것: 문서함 '모든 사용자' 표시(*) — 글자·숫자가 하나는 있어야 한다
const nameHasLetter = (s) => /[\p{L}\p{N}]/u.test(s);

// serverAiStatus: () => { enabled, mock, restricted } — 공용 서버 AI 상태(service.serverAiStatus). 없으면 목록에 싣지 않는다
// knownNames: () => Set — 문서·문서함 기록에 남은 이름(지운 사용자 포함). 개인 문서함·권한이 이름으로 묶여 있어,
//   스스로 발급에서 그 이름을 다시 주면 지운 사람의 문서를 이어받는다 — 그런 이름은 발급하지 않는다
export function createAdminAccounts({ config, fsImpl = fs, serverAiStatus = null, knownNames = null, now = Date.now, onBrowserSessionChange = null }) {
  const file = config.configFile;
  const read = () => readConfigFile(file, fsImpl);
  const usersOf = (raw) => (Array.isArray(raw.users) ? raw.users.filter(object) : []);
  // 실행 중 설정에 반영: config.users 배열 자체를 고친다(userByToken 이 같은 배열을 본다 — 지운 토큰은 다음 요청부터 401)
  const applyUsers = (raw) => { config.users.splice(0, config.users.length, ...usersOf(raw).map((u) => ({ role: 'editor', ...u }))); };
  const admins = (list) => list.filter((u) => (u.role || 'editor') === 'admin').length;
  const find = (list, name) => {
    const i = list.findIndex((u) => u.name === name);
    if (i < 0) throw fail('NO_USER', `사용자가 없습니다: ${name}`, 404);
    return i;
  };
  const role = (v) => {
    if (!ROLES.includes(v)) throw fail('BAD_ROLE', `역할은 ${ROLES.join('·')} 중 하나입니다`);
    return v;
  };

  function users(current = read(), me = null) {
    return {
      // serverAi: 공용 서버 AI(서버의 API 키) 사용 허용 — 2026-11-10, 관리자도 따로 켠다
      // selfIssued: 로그인 화면에서 스스로 발급받은 계정(발급 시각) — 2026-11-18
      users: usersOf(current.raw).map((u) => ({ name: u.name, role: u.role || 'editor', tokenHint: tokenHint(u.token), serverAi: u.serverAi === true, me: !!me && u.name === me, ...(u.selfIssued ? { selfIssued: String(u.selfIssued) } : {}) })),
      roles: ROLES, revision: current.revision,
      ...(serverAiStatus ? { serverAi: serverAiStatus() } : {}),
    };
  }

  /** 사용자 목록을 고친다: change(list) 가 새 목록을 돌려준다(던지면 저장하지 않음) */
  function writeUsers(revision, change, me) {
    const current = read();
    checkConfigRevision(revision, current);
    const list = change(usersOf(current.raw).map((u) => ({ ...u })));
    if (!admins(list)) throw fail('LAST_ADMIN', '관리자가 한 명은 있어야 합니다', 409);
    const written = writeConfigFile(file, { ...current.raw, users: list }, revision, fsImpl);
    applyUsers(written.raw);
    return users(written, me);
  }

  /** 직접 정한 토큰(형식·중복 검사) 또는 비었으면 무작위 */
  const chooseToken = (given, list, owner) => {
    if (given === undefined || given === null || given === '') return newToken();
    if (typeof given !== 'string' || !TOKEN_RE.test(given)) throw fail('BAD_TOKEN', '토큰은 4~200자의 영문·숫자와 . _ ~ ! @ $ * + = : , - 만 쓸 수 있습니다');
    if (list.some((u) => u.name !== owner && u.token === given)) throw fail('TOKEN_TAKEN', '다른 사용자가 쓰는 토큰입니다', 409);
    return given;
  };

  function addUser({ name, role: r = 'editor', token: given } = {}, revision, me) {
    const clean = cleanUserName(name);
    if (!clean || [...clean].length > 40) throw fail('BAD_NAME', '이름은 1~40자로 입력해 주세요');
    let token;
    const out = writeUsers(revision, (list) => {
      if (list.some((u) => u.name === clean)) throw fail('NAME_TAKEN', `이미 있는 이름입니다: ${clean}`, 409);
      token = chooseToken(given, list, clean);
      return [...list, { name: clean, token, role: role(r) }];
    }, me);
    return { ...out, created: { name: clean, role: r, token } };
  }

  /** 역할·서버 AI 허용을 고친다(준 것만). serverAi 는 true 면 적고 false 면 항목을 지운다 */
  function updateUser(name, { role: r, serverAi } = {}, revision, me) {
    if (r === undefined && serverAi === undefined) throw fail('NO_CHANGE', '바꿀 항목(role·serverAi)이 없습니다');
    if (serverAi !== undefined && typeof serverAi !== 'boolean') throw fail('BAD_SERVER_AI', 'serverAi 는 true 또는 false 입니다');
    return writeUsers(revision, (list) => {
      const u = list[find(list, name)];
      if (r !== undefined) u.role = role(r);
      if (serverAi === true) u.serverAi = true; else if (serverAi === false) delete u.serverAi;
      return list;
    }, me);
  }

  function resetToken(name, revision, me, given) {
    let token;
    const out = writeUsers(revision, (list) => { const i = find(list, name); token = chooseToken(given, list, name); list[i].token = token; return list; }, me);
    return { ...out, issued: { name, token } };
  }

  function deleteUser(name, revision, me) {
    if (name === me) throw fail('SELF_DELETE', '지금 로그인한 자기 계정은 지울 수 없습니다', 409);
    return writeUsers(revision, (list) => { list.splice(find(list, name), 1); return list; }, me);
  }

  function limits(current = read()) {
    const saved = object(current.raw.limits) ? current.raw.limits : {};
    return {
      limits: { mcpResponseChars: config.limits?.mcpResponseChars ?? LIMIT_DEFAULTS.mcpResponseChars },
      saved: { mcpResponseChars: saved.mcpResponseChars ?? null },
      defaults: LIMIT_DEFAULTS, range: LIMIT_RANGE, guide: LIMIT_GUIDE, revision: current.revision,
    };
  }

  function saveLimits(next, revision) {
    if (!object(next) || !Object.keys(next).length || Object.keys(next).some((k) => !Object.hasOwn(LIMIT_DEFAULTS, k))) throw fail('INVALID_LIMITS', '바꿀 수 있는 항목은 mcpResponseChars 뿐입니다');
    const [min, max] = LIMIT_RANGE.mcpResponseChars;
    const v = Number(next.mcpResponseChars);
    if (!Number.isInteger(v) || v < min || v > max) throw fail('INVALID_LIMITS', `응답 글자 수는 ${min.toLocaleString()}~${max.toLocaleString()} 사이의 정수입니다`);
    const current = read();
    checkConfigRevision(revision, current);
    const written = writeConfigFile(file, { ...current.raw, limits: { ...(object(current.raw.limits) ? current.raw.limits : {}), mcpResponseChars: v } }, revision, fsImpl);
    config.limits = { ...(config.limits || {}), mcpResponseChars: v };
    return limits(written);
  }

  /** 서버 AI 가 쓸 키: useKeyOf = 관리자 이름(그 사람의 '내 AI 키') 또는 null(config.ai 의 키). 바로 적용 */
  function setServerAiKey(useKeyOf, revision, me) {
    const current = read();
    checkConfigRevision(revision, current);
    const ai = object(current.raw.ai) ? { ...current.raw.ai } : {};
    if (useKeyOf === null || useKeyOf === '') delete ai.useKeyOf;
    else {
      if (typeof useKeyOf !== 'string' || !usersOf(current.raw).some((u) => u.name === useKeyOf && u.role === 'admin')) throw fail('BAD_KEY_OWNER', '서버 AI 키는 관리자 계정의 "내 AI 키"만 쓸 수 있습니다');
      ai.useKeyOf = useKeyOf;
    }
    const written = writeConfigFile(file, { ...current.raw, ai }, revision, fsImpl);
    if (ai.useKeyOf) config.ai.useKeyOf = ai.useKeyOf; else delete config.ai.useKeyOf;
    return users(written, me);
  }

  // ── 기능 설정(2026-11-18): 개인 토큰 스스로 발급 · 브라우저 로그인 만료(2026-12-06) ──
  const themes = discoverThemes();
  const selfIssueOf = (raw) => normalizeSelfIssue(object(raw.accounts) ? raw.accounts.selfIssue : null);
  const browserSessionOf = (raw) => normalizeBrowserSession(object(raw.accounts) ? raw.accounts.browserSession : null);
  // personal: 혼자 쓰기(개인용 설치 — config.js isPersonalMode, 2026-12-02 0.7.1). 그때는 개인 토큰 스스로 발급을 켜지 못하고(saveFeatures)
  // 켜져 있던 설정도 쓰지 않는다(issueSelf·/api/config selfIssue) — 이 PC 에서 나만 쓰는 서버라 남에게 토큰을 줄 일이 없다
  function features(current = read()) {
    return {
      motionThemes: { ...motionPolicy(current.raw.motionThemes, themes), installed: themes.map(({id,name}) => ({id,name})) },
      selfIssue: { ...selfIssueOf(current.raw), issued: usersOf(current.raw).filter((u) => u.selfIssued).length },
      browserSession: { ...browserSessionOf(current.raw), active: browserSessionEnabled(config), defaults: { ...BROWSER_SESSION_DEFAULTS } },
      // [2026-12-11] 사용자 지시: 첨부 한 파일 최대(MB) — 지금 적용 값·저장된 값·기본·범위, 서버가 열어 읽는 한도(그보다 큰 첨부는 저장·내려받기만)
      attachments: { maxMb: Math.round(attachMaxBytes(config) / 1048576), savedMb: Number(current.raw.attachments?.maxBytes) > 0 ? Math.round(Number(current.raw.attachments.maxBytes) / 1048576) : null,
        defaultMb: ATTACH_MAX_DEFAULT / 1048576, openMb: Math.round(openMaxBytes(config) / 1048576),
        // [2026-12-14] 사용자 지시: 서버가 AI 대신 웹 주소의 파일을 받는가(config.attachments.webFetch — server/work-files.js webFetchOn, 끔이 기본)
        webFetch: config.attachments?.webFetch === true },
      roles: [...SELF_ISSUE_ROLES], range: { max: [...SELF_ISSUE_MAX_RANGE], browserSessionTtlMinutes: [...BROWSER_SESSION_TTL_RANGE], attachMaxMb: [...ATTACH_MAX_MB_RANGE] }, revision: current.revision,
      personal: isPersonalMode(config),
    };
  }

  /** next = { selfIssue?: { enabled?, role?, max? }, motionThemes?: { ... }, browserSession?: { ttlMinutes }, attachments?: { maxMb?, webFetch? } } — 준 것만 바꾼다. 바로 적용 */
  function saveFeatures(next, revision) {
    const s = object(next) && object(next.selfIssue) ? next.selfIssue : null;
    const bs = object(next) && object(next.browserSession) ? next.browserSession : null;
    const at = object(next) && object(next.attachments) ? next.attachments : null;
    const motion = next?.motionThemes;
    if (motion !== undefined) motionPolicy(motion, themes, true);
    if (!object(next) || Object.keys(next).some(k => !['selfIssue','motionThemes','browserSession','attachments'].includes(k)) ||
        (!s && !bs && !motion && !at) ||
        (next.attachments !== undefined && (!at || !Object.keys(at).length || Object.keys(at).some(k => !['maxMb', 'webFetch'].includes(k)))) ||
        (next.selfIssue !== undefined && (!s || !Object.keys(s).length || Object.keys(s).some(k => !['enabled','role','max'].includes(k)))) ||
        (next.browserSession !== undefined && (!bs || !Object.keys(bs).length || Object.keys(bs).some(k => k !== 'ttlMinutes')))) {
      throw fail('INVALID_FEATURES', '바꿀 수 있는 항목은 selfIssue·motionThemes·browserSession·attachments 입니다');
    }
    if (s?.enabled !== undefined && typeof s.enabled !== 'boolean') throw fail('INVALID_FEATURES', 'enabled 는 true 또는 false 입니다');
    if (s?.role !== undefined && !SELF_ISSUE_ROLES.includes(s.role)) throw fail('INVALID_FEATURES', '발급 계정의 역할은 편집자(editor) 또는 보기만(viewer)입니다');
    const [min, max] = SELF_ISSUE_MAX_RANGE;
    if (s?.max !== undefined && !(Number.isInteger(s.max) && s.max >= min && s.max <= max)) throw fail('INVALID_FEATURES', `발급 한도는 ${min}~${max} 사이의 정수입니다`);
    const [bsMin, bsMax] = BROWSER_SESSION_TTL_RANGE;
    if (bs?.ttlMinutes !== undefined && !(Number.isInteger(bs.ttlMinutes) && bs.ttlMinutes >= bsMin && bs.ttlMinutes <= bsMax)) {
      throw fail('INVALID_FEATURES', `브라우저 로그인 만료 시간은 ${bsMin}~${bsMax}분(최대 2시간) 사이의 정수입니다`);
    }
    const [amin, amax] = ATTACH_MAX_MB_RANGE;
    if (at?.maxMb !== undefined && !(Number.isInteger(at.maxMb) && at.maxMb >= amin && at.maxMb <= amax)) throw fail('INVALID_FEATURES', `첨부 한 파일 최대는 ${amin}~${amax}MB(최대 2GB) 사이의 정수입니다`);
    if (at?.webFetch !== undefined && typeof at.webFetch !== 'boolean') throw fail('INVALID_FEATURES', 'webFetch 는 true 또는 false 입니다');
    // 혼자 쓰기에서는 켜지 못한다(끄기·역할·한도는 받는다 — 예전에 켜 둔 설정을 끌 수 있게)
    if (s?.enabled === true && isPersonalMode(config)) throw fail('SELF_ISSUE_PERSONAL', '혼자 쓰기(이 PC에서 나만 쓰는 방식)에서는 개인 토큰 발급을 켤 수 없습니다. 함께 쓰기로 바꾸면 켤 수 있습니다.', 409);
    const current = read();
    checkConfigRevision(revision, current);
    const prevAccounts = object(current.raw.accounts) ? { ...current.raw.accounts } : {};
    if (s) prevAccounts.selfIssue = { ...selfIssueOf(current.raw), ...s };
    if (bs) prevAccounts.browserSession = { ...browserSessionOf(current.raw), ttlMinutes: bs.ttlMinutes };
    const prevAttach = object(current.raw.attachments) ? current.raw.attachments : {};
    const written = writeConfigFile(file, { ...current.raw, ...((s || bs) ? { accounts: prevAccounts } : {}), ...(motion ? { motionThemes: motion } : {}),
      ...(at ? { attachments: { ...prevAttach, ...(at.maxMb !== undefined ? { maxBytes: at.maxMb * 1048576 } : {}), ...(at.webFetch !== undefined ? { webFetch: at.webFetch } : {}) } } : {}) }, revision, fsImpl);
    // 첨부 한도: 같은 객체를 고친다(라우트·서비스·office 가 부를 때마다 읽는다 — server/upload-limits.js attachMaxBytes)
    //   서버 웹 파일 받기(2026-12-14)도 같은 객체 — save_result_file {url} 이 부를 때마다 읽는다(server/work-files.js·office.js webFetchOn)
    if (at) {
      if (!object(config.attachments)) config.attachments = {};
      if (at.maxMb !== undefined) config.attachments.maxBytes = at.maxMb * 1048576;
      if (at.webFetch !== undefined) config.attachments.webFetch = at.webFetch;
    }
    if (motion) config.motionThemes = motion;
    if (s || bs) {
      config.accounts = {
        ...(object(config.accounts) ? config.accounts : {}),
        ...(s ? { selfIssue: normalizeSelfIssue(prevAccounts.selfIssue) } : {}),
        ...(bs ? { browserSession: normalizeBrowserSession(prevAccounts.browserSession) } : {}),
      };
    }
    if (bs) { try { onBrowserSessionChange?.(); } catch { /* 세션 정리 알림 오류는 저장을 막지 않는다 */ } }
    return features(written);
  }

  // 최근 발급 시각(서버 전체 — SELF_ISSUE_RATE)
  const issuedAt = [];
  /**
   * 로그인하지 않은 사람이 부른다(POST /api/self-token). 켜져 있을 때만, 이름만 받고 토큰은 서버가 무작위로 만든다 —
   * 직접 정한 짧은 토큰은 외부 접속 때 추측될 수 있다(틀린 토큰 시도를 세지 않는다). 역할은 관리자가 정한 것(관리자는 없음).
   * → { name, role, token } — 토큰은 이 응답에 한 번만 실린다
   */
  function issueSelf({ name } = {}) {
    const s = normalizeSelfIssue(config.accounts?.selfIssue);
    // 혼자 쓰기(개인용 설치)에서는 예전에 켜 둔 설정이 남아 있어도 받지 않는다(2026-12-02 0.7.1)
    if (!s.enabled || isPersonalMode(config)) throw fail('SELF_ISSUE_OFF', '이 서버는 개인 토큰 발급을 받지 않습니다. 관리자에게 접속 토큰을 받으세요.', 403);
    const clean = cleanUserName(name);
    if (!clean || [...clean].length > 40 || !nameHasLetter(clean)) throw fail('BAD_NAME', '이름은 글자나 숫자가 들어간 1~40자로 입력해 주세요');
    const t = now();
    while (issuedAt.length && t - issuedAt[0] > SELF_ISSUE_RATE.windowMs) issuedAt.shift();
    if (issuedAt.length >= SELF_ISSUE_RATE.max) throw fail('SELF_ISSUE_BUSY', '발급 요청이 많습니다. 몇 분 뒤 다시 시도하세요.', 429);
    let known = null;
    try { known = knownNames?.() || null; } catch { known = null; }
    let token;
    const write = () => writeUsers(read().revision, (list) => {
      if (list.some((u) => u.name === clean) || known?.has(clean)) throw fail('NAME_TAKEN', '이미 쓰이는 이름입니다. 다른 이름을 넣어 주세요.', 409);
      if (list.filter((u) => u.selfIssued).length >= s.max) throw fail('SELF_ISSUE_FULL', '발급할 수 있는 계정 수를 다 썼습니다. 관리자에게 문의하세요.', 409);
      do token = newToken(); while (list.some((u) => u.token === token));
      return [...list, { name: clean, token, role: s.role, selfIssued: new Date(t).toISOString() }];
    }, null);
    // 그 사이 관리자가 설정을 고쳤으면(CONFIG_CHANGED) 새로 읽어 한 번 더
    try { write(); } catch (e) { if (e.code !== 'CONFIG_CHANGED') throw e; write(); }
    issuedAt.push(t);
    return { name: clean, role: s.role, token };
  }

  return { users, addUser, updateUser, resetToken, deleteUser, limits, saveLimits, setServerAiKey, features, saveFeatures, issueSelf };
}
