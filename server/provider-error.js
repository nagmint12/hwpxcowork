// [hwpx-cowork] 2026-12-29 AI 회사가 보낸 오류를 그대로 전한다(사용자 지시 — '실제 원인이 보이게 고쳐주고 임의로 변경하지 않도록').
// 고치기 전에는 어떤 실패든 '키·모델·사용 한도를 확인하세요', '도구 규격 지원을 확인하세요', '개인 AI 처리에 실패했습니다' 로 바꿔 적어 까닭을 알 수 없었다.
// 실제 사례: Claude 400 'This model does not support assistant message prefill…', Antigravity 'Individual quota reached. … Resets in 2h44m6s.'
//
// 오류 하나를 둘로 나눠 든다:
//  · message — 문서를 보는 누구나 보는 글. 사실만 적는다(회사 · HTTP 상태 · 회사가 붙인 종류 이름). 짐작한 까닭은 적지 않는다
//  · source  — 회사가 보낸 글 그대로 { who, status?, type?, message, requestId? }. 요청 글 조각이 섞여 올 수 있어 지시를 볼 수 있는 사람(요청한 사람·관리자)에게만 보인다
//              (server/service.js _reqView · server/office.js · server/chat.js 가 withSource 로 붙인다). 글자를 바꾸는 곳은 비밀뿐이다 — 키·토큰·메일·조직 번호를 <…> 로 가린다
// CLI(Codex·Claude Code·Gemini·Antigravity)는 JSON 기록의 오류 칸만 쓴다. 그대로의 stderr 는 예전 규칙대로 AI 디버그 기록에만 남긴다(2026-12-13·12-19).
import { xmlSafe } from './memotext.js';

export const SOURCE_MAX = 2000;
/** HTTP 상태의 뜻(표준 — 까닭을 짐작한 말이 아니다). 까닭은 회사가 붙인 종류 이름과 원문이 말한다 */
const HTTP_MEANING = { 400: '요청 거절', 401: '인증 실패', 402: '결제 필요', 403: '권한 없음', 404: '찾을 수 없음', 408: '시간 초과', 413: '요청이 너무 큼', 422: '요청 거절', 429: '사용 한도', 503: '회사 서버 사용 불가', 504: '회사 서버 시간 초과', 529: '회사 서버 과부하' };
const NAME = /^[A-Za-z][\w./-]{0,79}$/;

// 키·토큰처럼 보이는가 — 숫자가 들었거나, 첫 글자 뒤에 대문자가 섞였거나, 별표로 가려진 것. 'authentication'·'cowork-editor' 같은 낱말은 아니다
const random = (s) => /\d|\*{3}/.test(s) || (/[a-z]/.test(s) && /[A-Z]/.test(s.slice(1)));
const HOME = '(?:[A-Za-z]:[\\\\/]|\\\\\\\\|\\/(?:home|Users|tmp|var|root|mnt|data|private)\\/)';
const QUOTED_PATH = new RegExp(`(['"])${HOME}[^'"\\n]*\\1`, 'g'); const PLAIN_PATH = new RegExp(`${HOME}[^\\s"'<>|]*`, 'g');
/** 비밀만 가린다(그 밖의 글자는 그대로). secrets = 이 연결이 쓰는 키·토큰, local = 사용자 PC 의 글(폴더 경로도 가린다 — 따옴표 안이면 빈칸이 든 이름까지) */
export function maskSecrets(text, { secrets = [], local = false } = {}) {
  let out = String(text ?? '');
  for (const s of secrets) if (typeof s === 'string' && s.length >= 6) out = out.split(s).join('<키>');
  const hide = (re, to) => { out = out.replace(re, (all, body) => (random(body) ? to : all)); };
  out = out.replace(/\b(Bearer|Basic)(\s+)([A-Za-z0-9._~+/=-]{8,})/gi, (all, kind, gap, body) => (random(body) ? `${kind}${gap}<토큰>` : all));
  hide(/\b(?:sk|gsk|xai|baze|ghp|gho|ghs|github_pat|xox[abprs])[-_]([A-Za-z0-9_*.-]{7,}[A-Za-z0-9_*])/gi, '<키>'); hide(/\bhwpxs?_([A-Za-z0-9_-]{8,})/g, '<키>'); hide(/\b(?:org|proj|wrkspc)[-_]([A-Za-z0-9]{12,})/g, '<조직>');
  out = out.replace(/\bAIza[A-Za-z0-9_*-]{8,}/g, '<키>').replace(/\bya29\.[A-Za-z0-9_-]{8,}/g, '<토큰>').replace(/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+){1,2}/g, '<토큰>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/g, '<메일>');
  return local ? out.replace(QUOTED_PATH, '$1<경로>$1').replace(PLAIN_PATH, '<경로>') : out;
}

/** 오류 본문에서 회사가 적은 종류·글을 꺼낸다 — Claude {error:{type,message}} · OpenAI {error:{type,code,message}} · Gemini {error:{status,message}}(배열로도 온다) · 게이트웨이 {message}·{detail} */
export function readError(body) {
  let j = body;
  if (typeof body === 'string') { try { j = JSON.parse(body); } catch { j = null; } }
  if (Array.isArray(j)) j = j.find((x) => x?.error) || j[0];
  if (!j || typeof j !== 'object') {
    // JSON 이 아닌 답(앞단 프록시·게이트웨이): HTML 이면 제목, 글이면 앞부분
    const raw = typeof body === 'string' ? body.trim() : ''; if (!raw) return null;
    const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw)?.[1]; const plain = title ?? (/^\s*</.test(raw) ? '' : raw.slice(0, 20000));
    return plain.trim() ? { type: null, message: plain.replace(/\s+/g, ' ').trim(), max: 300 } : null;   // 자르는 것은 비밀을 가린 다음에(errorSource) — 먼저 자르면 끝에 걸친 키의 앞부분이 남는다
  }
  const e = j.error && typeof j.error === 'object' ? j.error : j; const text = [typeof j.error === 'string' ? j.error : null, e.message, j.message, j.detail].find((x) => typeof x === 'string' && x.trim());
  const names = [...new Set([e.type, e.status, e.code].filter((x) => typeof x === 'string' && NAME.test(x) && x !== 'error'))];
  return text || names.length ? { type: names.join('/') || null, message: text || null } : null;
}

/** 원문 칸 만들기 — 글이 없으면 null. 길면 자른 만큼을 적는다 */
export function errorSource({ who, status, type, message, requestId, max = SOURCE_MAX } = {}, mask = {}) {
  const text = xmlSafe(maskSecrets(message, mask)).trim(); if (!text) return null;
  const chars = [...text]; const cut = chars.length - max;
  return { who: String(who || 'AI').slice(0, 80), ...(Number.isInteger(status) ? { status } : {}), ...(typeof type === 'string' && type ? { type: type.slice(0, 160) } : {}),
    message: cut > 40 ? `${chars.slice(0, max).join('')} …(뒤 ${cut}자 생략)` : text, ...(typeof requestId === 'string' && NAME.test(requestId) ? { requestId } : {}) };
}

/** HTTP 로 받은 거절 → Error(message = 누구나 보는 글, source = 원문). message 의 'HTTP <상태>' 는 실행기가 다시 보낼 꼴을 고를 때 본다(server/api-*-agent.js) */
export function httpFailure(who, status, body, { requestId = null, secrets = [], label = '오류' } = {}) {
  const got = readError(body); const about = [HTTP_MEANING[status] || (status >= 500 ? '회사 서버 오류' : ''), got?.type].filter(Boolean).join(' · ');
  const source = errorSource({ ...got, who, status, requestId }, { secrets });
  return Object.assign(new Error(`${who} ${label} HTTP ${status}${about ? `(${about})` : ''}`), { code: 'API_HTTP', status, ...(source ? { source } : {}) });
}

/** 연결하지 못한 까닭(ENOTFOUND·ECONNREFUSED·UND_ERR_CONNECT_TIMEOUT …) — Node 가 적은 이름 그대로 */
export function connectionCause(e) {
  const code = [e?.cause?.code, e?.cause?.errors?.[0]?.code, e?.code, e?.cause?.name].find((x) => typeof x === 'string' && /^[A-Z][A-Za-z0-9_]{2,60}$/.test(x) && x !== 'Error' && x !== 'TypeError');
  return code ? `(${code})` : '';
}

const LIMIT = /quota|usage limit|rate.?limit|(?:hit|reached) your (?:[\w-]+ ){0,3}limit|limit (?:was |has been )?reached|out of (?:extra )?usage|RESOURCE_EXHAUSTED|too many requests|(?:HTTP|status|code|error)\s*:?\s*429\b|사용 한도/i;
/** CLI 가 적은 글이 사용 한도인가 → '' (아님) | '사용 한도에 도달했습니다(풀리는 때: 2h44m6s 뒤)'. 풀리는 때는 회사가 적은 것만 옮긴다 */
export function limitText(text) {
  const t = String(text || ''); if (!LIMIT.test(t)) return '';
  const at = /\b(?:resets?|try again)(?:\s+(in|at))?\s+(\d[^\n.|"]{0,40}|[A-Z][a-z]{2} \d[^\n.|"]{0,40})/i.exec(t); const epoch = /\|(\d{10})\b/.exec(t)?.[1];
  const two = (n) => String(n).padStart(2, '0'); const d = epoch ? new Date(Number(epoch) * 1000) : null;
  const when = at ? `${at[2].trim()}${/^in$/i.test(at[1] || '') ? ' 뒤' : ''}` : d ? `${d.getMonth() + 1}월 ${d.getDate()}일 ${two(d.getHours())}:${two(d.getMinutes())}` : '';
  return `사용 한도에 도달했습니다${when ? `(풀리는 때: ${when})` : ''}`;
}

/** 물러나며 여러 번 보낸 요청의 마지막 오류에 맨 처음 거절의 원문을 함께 — 물러난 꼴 때문에 생긴 마지막 거절이 처음 까닭을 가리지 않게 */
export function keepFirst(e, first) {
  if (!first?.message || first.message === e.source?.message) return e;
  return Object.assign(e, { source: e.source ? { ...e.source, message: `${e.source.message} (맨 처음 거절: ${first.message})` } : first });
}

/** 보는 사람이 원문까지 볼 수 있을 때의 오류 글 */
export function withSource(error, source) {
  const text = String(error || ''); const said = typeof source?.message === 'string' ? source.message.trim() : '';
  return !said || text.includes(said) ? error : `${text}${text ? ' — ' : ''}원문: ${said}`;
}

/** 실행기가 보낸 원문 칸(REST error_source)을 서버가 받는 꼴로 — 모르는 칸은 버리고, 비밀은 한 번 더 가린다 */
export function cleanSource(input, mask = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.message !== 'string') return null;
  return errorSource({ who: typeof input.who === 'string' ? xmlSafe(input.who) : 'AI', status: input.status, type: typeof input.type === 'string' && input.type.split('/').every((x) => NAME.test(x)) ? input.type : null, message: input.message.slice(0, SOURCE_MAX * 3), requestId: input.requestId }, mask);
}

const OWN = /^(?:API|AI|CODEX|CLAUDE|GOOGLE_CLI|SESSION|MCP|OFFICE|SERVER)_/; const SYSTEM = /^(?:E[A-Z0-9]+|ERR_\w+|UND_ERR\w*)$/;
/** 우리 코드가 적은 글인가 — 우리 종류 이름이 붙었거나, 시스템 표시(EPERM·syscall)도 다른 종류 이름(SyntaxError…)도 없는 보통 오류. 그 밖의 글에는 한글이 들었어도 파일 이름·지시 조각일 수 있다 */
const ours = (e, said) => /[가-힣]/.test(said) && (OWN.test(String(e?.code || '')) || (e?.name === 'Error' && e.syscall === undefined && e.errno === undefined && !SYSTEM.test(String(e.code || ''))));
const FACT_MAX = 480;   // 누구나 보는 글의 길이 — 서버는 500자까지 두고, REST 는 4,000자가 넘으면 받지 않는다(요청이 닫히지 않는다)
/** 실행기가 만난 오류 → { error: 누구나 보는 실패 글, source: 원문 | null }. 우리 글이 아니면 이름만 적고 글은 원문 칸에 둔다 */
export function runnerFailure(e, { secrets = [] } = {}) {
  const said = String(e?.message || '').trim(); const name = [e?.code, e?.name].find((x) => typeof x === 'string' && NAME.test(x)) || '오류'; const mask = { secrets, local: true };
  const own = ours(e, said); const central = /^HTTP \d{3}$/.test(said);   // 'HTTP 502' = 중앙 서버의 답(server/worker.js)
  const what = own ? maskSecrets(said, mask).replace(/[.\s]+$/, '') : central ? `중앙 서버 응답 ${said}` : `실행기 안에서 오류가 났습니다(${name})`;
  const full = [...(e?.cutOff && !what.includes(e.cutOff) ? `${what}(${e.cutOff})` : what)]; const long = full.length > FACT_MAX;
  return { error: long ? `${full.slice(0, FACT_MAX).join('')}…` : full.join(''),
    source: e?.source ? cleanSource(e.source, { secrets }) : !said || central || (own && !long) ? null : errorSource({ who: '실행기', type: name, message: said }, mask) };
}
