// Work가 fileParams로 전달한 파일과 웹 주소의 파일을 받는다. 토큰 전달·로컬 주소 접근·무제한 다운로드를 허용하지 않는다.
// 2026-12-09 사용자 지시: 모든 AI 경로가 웹에서 찾은 파일(서식·논문·자료)을 요청 첨부로 받을 수 있게 — http 공개 주소도 받는다(web: true).
//   막는 것은 서버를 지키는 것뿐이다: 내부·사설 주소(DNS 로 풀린 주소까지 publicLookup), 주소 안 계정 정보, 크기 상한.
import http from 'node:http';
import https from 'node:https';
import { callbackUrl, publicLookup } from './webhook-http.js';
import { decodeCp949 } from './archive.js';
import { quote } from '../engine/errors.js';

const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });
// 사이트가 클라이언트 이름 없는 요청을 막는 일이 많다 — 일반 이름만 싣는다(사용자·서버 정보 없음)
const USER_AGENT = 'Mozilla/5.0 (compatible; hwpx-cowork-file-fetch/1.0)';

// [hwpx-cowork] 2026-12-11 오류 자리 — 받기 실패 글에 어느 주소(되돌려 보낸 뒤의 실제 주소)가 무엇을 돌려줬는지(HTTP 상태·응답 페이지 제목)를 싣는다.
//   실측(12-11): 모델이 짐작한 주소 14개가 404·500·HTML 오류 페이지로 끝났는데 글에 주소·응답이 없어 같은 꼴을 되풀이했다
/** 오류 글에 넣는 주소(출처+경로+쿼리, 길면 줄임 — 조각은 없다) */
export function shortUrl(url) {
  const s = String(url?.href ?? url ?? '');
  return s.length > 160 ? `${s.slice(0, 159)}…` : s;
}
/** HTML 머리의 <title> 글(없으면 '') — 오류 응답 페이지·파일 대신 온 페이지를 알리는 데만(짧게) */
export function htmlTitle(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const s = b.subarray(0, 65536).toString('latin1');
  const m = /<title\b[^>]{0,200}>/i.exec(s);
  if (!m) return '';
  const win = s.slice(m.index + m[0].length, m.index + m[0].length + 600); const k = win.search(/<\/title/i);
  const raw = Buffer.from(k < 0 ? win : win.slice(0, k), 'latin1');
  const korean = /<meta[^>]{0,400}?charset\s*=\s*["']?(?:euc-?kr|ks_c_5601|cp949|x-windows-949|ms949)/i.test(s.slice(0, 4096));
  const text = (korean ? decodeCp949(raw) : raw.toString('utf8')).replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (x, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[e]).replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}
/** 주소 검사에 걸린 까닭(받은 값의 어느 부분인지) — 주소 전체는 싣지 않는다(서명 쿼리·계정 정보가 들 수 있다) */
function badUrlWhy(value, web) {
  if (typeof value !== 'string') return `주소가 글이 아님(${value === null ? 'null' : typeof value})`;
  if (value.length > 16384) return `주소가 너무 김(${value.length}자 — 16384자까지)`;
  let u; try { u = new URL(value.trim()); } catch { return `URL 꼴이 아님(받은 값 ${quote(value, 60)})`; }
  if (web ? !['http:', 'https:'].includes(u.protocol) : u.protocol !== 'https:') return `규약 ${quote(u.protocol, 20)} 은 받지 않음(${web ? 'http·https' : 'https'} 만)`;
  if (u.username || u.password) return '주소 안 계정 정보(사용자:암호@)는 받지 않음';
  if (!web && u.hash) return '조각(#…)이 붙은 주소는 받지 않음';
  return `호스트 ${quote(u.host, 80)} 는 공개 주소가 아님(localhost·사설·내부 이름)`;
}
// 연결 오류 코드 → 뜻(글에 코드와 함께)
const NET_WHY = { ENOTFOUND: '호스트 이름이 없음(DNS)', EAI_AGAIN: '이름 풀기 일시 실패', ECONNREFUSED: '연결 거부', ECONNRESET: '연결 끊김',
  ETIMEDOUT: '시간 넘김', ESOCKETTIMEDOUT: '시간 넘김', ABORT_ERR: '시간 넘김·취소', CERT_HAS_EXPIRED: '인증서 만료', DEPTH_ZERO_SELF_SIGNED_CERT: '인증서 오류',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: '인증서 사슬 오류', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: '인증서 사슬 오류', SELF_SIGNED_CERT_IN_CHAIN: '인증서 오류',
  ERR_TLS_CERT_ALTNAME_INVALID: '인증서의 이름이 다름', HPE_INVALID_HEADER_TOKEN: '사이트의 응답 머리글이 HTTP 규격에 맞지 않음' };
// [hwpx-cowork] 2026-12-11 다시 불러도 같은 연결 오류 — 사이트의 응답 꼴(HPE_*)·인증서·없는 호스트 이름. 실측(12-11 검증예시5): 행정안전부 누리집 파일 주소가
//   HPE_INVALID_HEADER_TOKEN·다른 누리집이 인증서 사슬 오류였는데 글이 '잠시 뒤 다시'를 권해 모델이 같은 파일을 세 번 불렀다 → 이 갈래는 잠깐 뒤 다시 묻지 않고, 글은 다른 주소를 찾게
const fixedNet = (code) => /^HPE_|CERT|_SIGNATURE$|^ERR_TLS_|^ERR_SSL_|^ENOTFOUND$/.test(String(code || ''));
/** 응답 전 연결 오류의 글 — 코드·뜻·주소와, 다시 부를지(잠깐 끊김) 다른 주소를 찾을지(사이트가 그렇다) */
function netFailText(e, url) {
  const code = e?.code ? ` ${e.code}${NET_WHY[e.code] ? ` — ${NET_WHY[e.code]}` : ''}` : '';
  const head = `파일을 내려받지 못했습니다(연결 오류${code} · ${shortUrl(url)}).`;
  if (fixedNet(e?.code)) return `${head} 이 오류는 그 사이트의 응답·인증서 때문이라 같은 주소를 다시 불러도 같다 — 같은 파일이 걸린 다른 주소(게시글 페이지·다른 누리집에 올린 같은 파일)를 찾아 부른다`;
  return `${head} 주소가 맞으면 잠시 뒤 다시 해 보세요`;
}

export function workDownloadUrl(value) {
  try {
    if (typeof value !== 'string' || value.length > 16384) throw new Error();
    const url = new URL(value);
    if (url.username || url.password || url.hash) throw new Error();
    callbackUrl(url.origin); // 긴 CDN 서명 쿼리는 허용하고 출처·주소 검사는 재사용한다.
    return url;
  }
  catch { throw fail('BAD_FILE_URL', `파일 다운로드 주소는 공개 HTTPS 주소여야 합니다 — ${badUrlWhy(value, false)}`); }
}

/** [2026-12-09] 웹 파일 주소: 공개 http·https(주소 안 계정 정보 없음). 조각(#…)은 떼고 받는다. 호스트 검사는 HTTPS 콜백과 같은 규칙 */
export function webFileUrl(value) {
  try {
    if (typeof value !== 'string' || value.length > 16384) throw new Error();
    const url = new URL(value.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    url.hash = '';
    callbackUrl(`https://${url.host}`); // localhost·사설 IP 글자 주소를 거른다(풀린 주소는 연결할 때 publicLookup)
    return url;
  }
  catch { throw fail('BAD_FILE_URL', `파일 주소는 공개 http·https 주소여야 합니다(내부·사설 주소는 받지 않습니다) — ${badUrlWhy(value, true)}`); }
}

/**
 * [2026-12-09] 404 때 다시 해 볼 주소들 — 같은 글자를 다른 바이트로 적은 꼴(사용자 보고: 한 대학원 누리집의 .hwp 가
 * 글자 그대로(NFC) 주소로는 404, 자모를 나눈(NFD) 주소로는 200 — macOS 에서 올린 파일 이름이 NFD 로 남는다. 반대 경우도 있다).
 * 경로·쿼리의 퍼센트 인코딩 덩어리만 풀어 NFD·NFC 로 바꿔 다시 인코딩하고(나머지 글자는 그대로), 두 번 인코딩된 주소(%25XX)는 한 번 푼다.
 * → 처음 주소와 다른 href 목록(차례 = NFD, NFC, 한 번 풂)
 */
export function addressVariants(url) {
  const runs = /(?:%[0-9A-Fa-f]{2})+/g;
  const recode = (s, form) => s.replace(runs, (m) => {
    let text;
    try { text = decodeURIComponent(m); } catch { return m; }   // UTF-8 이 아닌 바이트(EUC-KR 등)는 그대로
    const n = text.normalize(form);
    return n === text ? m : encodeURIComponent(n);
  });
  const out = [];
  const add = (pathname, search) => {
    const v = new URL(url.href);
    v.pathname = pathname; v.search = search;
    if (v.href !== url.href && !out.includes(v.href)) out.push(v.href);
  };
  for (const form of ['NFD', 'NFC']) add(recode(url.pathname, form), recode(url.search, form));
  if (/%25[0-9A-Fa-f]{2}/.test(url.pathname)) add(url.pathname.replace(/%25([0-9A-Fa-f]{2})/g, '%$1'), url.search);
  return out;
}

// 퍼센트 인코딩 글 → 바이트(%XX 가 아닌 글자는 그 글자의 latin1 바이트 — 머리글은 latin1 로 온다)
const pctBytes = (s) => Buffer.from(String(s).replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
const strictUtf8 = (b) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return null; } };
const isKoreanCharset = (cs) => /^(euc-?kr|ks_c_5601|cp949|x-windows-949|ms949|uhc)/i.test(String(cs || '').trim());

/**
 * Content-Disposition 의 파일 이름(filename* 우선). [2026-12-10] 국내 사이트의 꼴을 더 푼다(서식 작업 §5.4-1):
 * filename*=EUC-KR''%B0%A1… (RFC 5987 charset 이 한국어 인코딩) · filename="102_%EB%85%BC…" (따옴표 안 퍼센트 인코딩 — 한 대학원 누리집 실측) ·
 * UTF-8 바이트를 latin1 로 보낸 것 · EUC-KR 바이트 그대로 보낸 것. 앞뒤 따옴표·경로 조각은 걷는다
 */
export function dispositionName(header) {
  const h = String(header || '');
  // [2026-12-11] 제어 문자가 든 이름은 머리글이 깨진 것(행정안전부 누리집 — 글자마다 아래 바이트만 보냄)이라 버린다 → 이름은 file_name·주소에서(file-names.js fileNameFor)
  const tidy = (s) => { const n = String(s).replace(/^\s*"|"\s*$/g, '').split(/[\\/]/).pop().trim(); return n && !/[\u0000-\u001f\u007f]/.test(n) ? n : null; };
  const star = /filename\*\s*=\s*([^']*)'[^']*'([^;]+)/i.exec(h);
  if (star) {
    const bytes = pctBytes(star[2].trim().replace(/^"|"$/g, ''));
    const text = isKoreanCharset(star[1]) ? decodeCp949(bytes) : strictUtf8(bytes);
    if (text && !text.includes('�')) return tidy(text);
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(h);
  if (!plain) return null;
  const raw = (plain[2] ?? plain[1]).trim();
  // 따옴표 안이 퍼센트 인코딩이면 풀어 본다(UTF-8 → EUC-KR 차례 — 깨지지 않게 풀릴 때만)
  if (/%[0-9A-Fa-f]{2}/.test(raw)) {
    const b = pctBytes(raw);
    const text = strictUtf8(b) ?? (b.some((x) => x >= 0x80) ? decodeCp949(b) : null);
    if (text && !text.includes('�')) return tidy(text);
  }
  // 서버가 UTF-8 바이트를 latin1 로 보낸 경우(국내 사이트에 흔함)를 되살린다, 아니면 EUC-KR 바이트 그대로
  const bytes = Buffer.from(raw, 'latin1');
  if (bytes.some((x) => x >= 0x80)) {
    const utf = strictUtf8(bytes); if (utf) return tidy(utf);
    const kr = decodeCp949(bytes); if (!kr.includes('�')) return tidy(kr);
  }
  return tidy(raw);
}

/**
 * [2026-12-11] 받기 한 번 동안만 쓰는 쿠키 그릇(사용자 결정 — 한 호출 안에서만). 공공기관 사이트가 첫 요청에 쿠키를 주며 같은 주소로 되돌려 보내는
 * 봇 확인(307 + Set-Cookie — molit.go.kr, 12-10 운영 실행에서 save_result_file 6번이 되돌리기 한도로 실패)을 지나게 한다.
 * 쿠키는 그것을 준 호스트에만 다시 싣는다(Domain 속성으로 넓히지 않는다, Secure 쿠키는 https 에만). 받기 한 번이 끝나면 버린다 —
 * 파일·설정에 저장하지 않고, 사람·요청끼리 나누지 않으며, 도구 인자로 쿠키를 받는 길도 없다(값은 그 사이트의 응답에서만 온다).
 */
const COOKIE_MAX = 50;            // 한 번 받는 동안 모든 호스트를 합친 쿠키 수
const COOKIE_BYTES = 4096;        // Set-Cookie 한 줄
const COOKIE_HEADER_MAX = 8192;   // 보내는 Cookie 머리글
export function cookieJar() {
  const hosts = new Map();   // 호스트 → Map(이름 → { value, secure })
  const count = () => { let n = 0; for (const j of hosts.values()) n += j.size; return n; };
  return {
    take(url, setCookie) {
      const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
      const host = url.hostname.toLowerCase();
      for (const raw of list) {
        const s = String(raw);
        if (s.length > COOKIE_BYTES) continue;
        const [pair, ...attrs] = s.split(';');
        const eq = pair.indexOf('=');
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim(); const value = pair.slice(eq + 1).trim();
        if (!name || /[\s;,=\u0000-\u001f\u007f]/.test(name) || /[;\u0000-\u001f\u007f]/.test(value)) continue;
        const attr = new Map(attrs.map((a) => { const i = a.indexOf('='); return [(i < 0 ? a : a.slice(0, i)).trim().toLowerCase(), i < 0 ? '' : a.slice(i + 1).trim()]; }));
        let jar = hosts.get(host);
        const maxAge = attr.has('max-age') ? Number(attr.get('max-age')) : null;
        const expires = attr.has('expires') ? Date.parse(attr.get('expires')) : NaN;
        if ((maxAge != null && maxAge <= 0) || (maxAge == null && Number.isFinite(expires) && expires <= Date.now())) { jar?.delete(name); continue; }
        if (!jar) { jar = new Map(); hosts.set(host, jar); }
        if (!jar.has(name) && count() >= COOKIE_MAX) continue;
        jar.set(name, { value, secure: attr.has('secure') });
      }
    },
    header(url) {
      const jar = hosts.get(url.hostname.toLowerCase());
      if (!jar) return null;
      const parts = []; let size = 0;
      for (const [name, c] of jar) {
        if (c.secure && url.protocol !== 'https:') continue;
        const p = `${name}=${c.value}`;
        if (size + p.length + 2 > COOKIE_HEADER_MAX) break;
        parts.push(p); size += p.length + 2;
      }
      return parts.length ? parts.join('; ') : null;
    },
  };
}

export async function downloadWorkFile(value, { maxBytes = 52428800, request = null, signal, web = false } = {}) {
  const deadline = AbortSignal.timeout(web ? 60000 : 30000);
  const abort = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const check = web ? webFileUrl : workDownloadUrl;
  const tried = new Set();   // 웹 주소의 다른 꼴을 되풀이해 묻지 않게(받은 주소 href)
  let retried = false;       // 응답 전 연결 오류의 다시 묻기는 받기 한 번에 한 번만
  let lenient = false;       // [2026-12-11] 머리글 글자 오류 뒤 너그러운 해석으로 다시 받기(아래 HPE_INVALID_HEADER_TOKEN) — 받기 한 번에 한 번
  const jar = web ? cookieJar() : null;   // [2026-12-11] 이 받기 한 번 동안만(위 cookieJar)
  // 404·410 이면 같은 글자의 다른 꼴 주소(addressVariants)를 차례로 — 하나라도 받으면 그 결과(url = 실제로 받은 주소, fixedAddress 표시)
  async function variants(url, redirects, err) {
    for (const href of addressVariants(url)) {
      if (tried.has(href)) continue;
      try { return { ...(await get(href, redirects)), fixedAddress: true }; }
      catch (e) { if (!e.notFound) throw e; }
    }
    throw err;
  }
  async function get(destination, redirects = 0) {
    const url = check(destination);
    tried.add(url.href);
    const send = request || (url.protocol === 'http:' ? http.request : https.request);
    const cookie = jar?.header(url);
    return new Promise((resolve, reject) => {
      let answered = false;   // 응답 머리글을 받았는지 — 받은 뒤의 끊김은 다시 묻지 않는다
      let peeking = false;    // [2026-12-11] 오류 응답의 제목을 읽는 동안 — 그때의 끊김은 '중단'이 아니라 HTTP 상태로 알린다
      const req = send(url, { method: 'GET', agent: false, lookup: publicLookup, signal: abort, ...(lenient ? { insecureHTTPParser: true } : {}),
        // [2026-12-10] 웹 주소는 같은 출처의 Referer(그 주소의 출처 '/' — 새로 알리는 것 없음)를 싣는다: 국내 게시판 내려받기 주소(한 대학원 누리집
        //   …documents?md=down&… — 12-09 17:05 실행 실패)는 Referer 없는 요청에 404 를 주고 같은 출처 Referer 면 200 이었다(바로 걸기 막기). 리디렉션 뒤에는 새 주소의 출처
        headers: { Accept: 'application/octet-stream, */*', ...(web ? { 'User-Agent': USER_AGENT, Referer: `${url.origin}/` } : {}), ...(cookie ? { Cookie: cookie } : {}) } }, response => {
        answered = true;
        jar?.take(url, response.headers?.['set-cookie']);   // [2026-12-11] 되돌리기 응답의 쿠키도 담는다(같은 호스트로 다시 갈 때 싣는다)
        const broken = () => { if (!peeking) reject(fail('FILE_DOWNLOAD_FAILED', web ? `파일 다운로드가 중단되었습니다(${shortUrl(url)})` : '파일 다운로드가 중단되었습니다', 502)); };
        response.on('error', broken);
        response.on('aborted', broken);
        const status = response.statusCode;
        if ([301, 302, 303, 307, 308].includes(status)) {
          response.resume();
          // [2026-12-11] 되돌리기가 한도를 넘으면 그 사실대로 알린다(예전 '경로가 올바르지 않습니다'는 원인을 가렸다 — 같은 주소를 되풀이하는 쿠키 확인이었다)
          if (redirects >= (web ? 5 : 3)) return reject(fail('FILE_DOWNLOAD_FAILED', web ? `사이트가 받기를 ${redirects + 1}번 되돌려 보내 멈췄습니다(마지막 주소 ${shortUrl(url)}) — 로그인이나 브라우저 확인이 필요한 주소일 수 있습니다` : '파일 다운로드 경로가 올바르지 않습니다', 502));
          if (!response.headers.location) return reject(fail('FILE_DOWNLOAD_FAILED', web ? `파일 다운로드 경로가 올바르지 않습니다(HTTP ${status} 인데 되돌려 보낼 주소가 없음 · ${shortUrl(url)})` : '파일 다운로드 경로가 올바르지 않습니다', 502));
          let next;
          try { next = check(new URL(response.headers.location, url).href); }
          catch (e) { e.message = `${e.message} (${shortUrl(url)} 가 되돌려 보낸 곳)`; return reject(e); }
          return resolve(get(next.href, redirects + 1));
        }
        if (status !== 200) {
          // [2026-12-11] 웹 주소면 받은 주소와 응답 페이지 제목(HTML 이면 앞 16KB·1.5초까지만 읽고 나머지는 버림)을 글에 싣는다 — 코드·다시 받기 길은 그대로
          const answer = (title) => {
            const where = `HTTP ${status} · ${redirects ? '되돌려 보낸 뒤 주소 ' : ''}${shortUrl(url)}${title ? ` · 응답 페이지 ${quote(title, 60)}` : ''}`;
            const err = fail('FILE_DOWNLOAD_FAILED', web ? `파일을 내려받지 못했습니다(${where}). 주소가 파일을 직접 가리키는지 확인해 주세요 — 주소를 짐작해 바꾸지 말고, 파일이 걸린 페이지 주소를 주면 그 안의 링크 후보를 돌려준다` : '파일을 내려받지 못했습니다. Work에서 파일을 다시 전달해 주세요', 502);
            if (web && (status === 404 || status === 410)) { err.notFound = true; return resolve(variants(url, redirects, err)); }
            return reject(err);
          };
          if (!web) { response.resume(); return answer(''); }
          peeking = true;
          return peekTitle(response, answer);
        }
        if (Number(response.headers['content-length']) > maxBytes) {
          // 먼저 알린다 — destroy 가 곧바로 'aborted' 를 내면 '중단되었습니다'로 바뀌어 크기 초과를 알 수 없었다(2026-12-09)
          reject(fail('TOO_LARGE', '파일이 첨부 크기 제한을 넘습니다', 413));
          return response.destroy();
        }
        const parts = []; let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) {
            reject(fail('TOO_LARGE', '파일이 첨부 크기 제한을 넘습니다', 413));
            response.destroy(); req.destroy();
          } else parts.push(chunk);
        });
        response.on('end', () => {
          if (!size) return reject(fail('EMPTY', '빈 파일입니다'));
          const type = String(response.headers['content-type'] || '');
          // [2026-12-10] charset 은 따로 싣는다 — 머리글로만 EUC-KR 을 알리는 페이지의 링크 이름을 바르게 풀게(web-page-links.js)
          const charset = /;\s*charset\s*=\s*"?([\w-]+)/i.exec(type)?.[1] || null;
          resolve({ bytes: Buffer.concat(parts), mime: type.split(';')[0].trim(), ...(charset ? { charset } : {}),
            name: dispositionName(response.headers['content-disposition']), url: url.href });
        });
      });
      req.on('error', (e) => {
        if (e?.code === 'TOO_LARGE') return reject(e);
        const unsafe = e?.reason === 'unsafe_destination';   // publicLookup 이 내부·사설 주소로 풀린 이름을 막았다
        // [2026-12-09] 응답 전 연결 오류(끊김·시간 넘김·이름 풀기 일시 실패)는 웹 주소면 잠깐 뒤 한 번 다시 묻는다 —
        //   실제 AI 실행에서 같은 공개 주소가 첫 호출만 응답 전에 끊기고(52ms) 곧 다시 부른 호출은 받은 일. 그때 '내부·사설 주소' 안내가 원인을 가렸다.
        // [2026-12-11] 머리글 값에 규격 밖 글자(제어 문자 따위)를 싣는 사이트는 너그러운 해석으로 한 번 더 받는다 — 브라우저는 받는다.
        //   실측(12-11): 행정안전부 누리집 FileDown.do 가 Content-Disposition 파일 이름을 깨진 바이트(0x04·0x15…)로 보내 엄격한 해석이 거절, 너그러운 해석은 HWPX 를 끝까지 받았다.
        //   이 갈래만(머리글 글자 오류): 연결은 이 받기 하나만 쓰고(agent:false — 다른 응답과 섞일 연결이 없다) 크기 상한·받은 뒤 파일 검사는 그대로
        if (web && !answered && !unsafe && !lenient && e?.code === 'HPE_INVALID_HEADER_TOKEN' && !abort.aborted) {
          lenient = true;
          return resolve(get(url.href, redirects));
        }
        if (web && !answered && !unsafe && !retried && !fixedNet(e?.code) && !abort.aborted) {
          retried = true;
          return resolve(new Promise((r) => setTimeout(r, 500)).then(() => get(url.href, redirects)));
        }
        const why = unsafe ? `파일을 내려받지 못했습니다 — 내부·사설 주소는 받지 않습니다(${url.host} 가 내부·사설 주소로 풀림)` : netFailText(e, url);
        reject(fail('FILE_DOWNLOAD_FAILED', web ? why : '파일을 내려받지 못했습니다. 주소·만료 시간을 확인해 주세요', 502));
      });
      req.setTimeout(web ? 20000 : 10000, () => req.destroy());
      req.end();
    });
  }
  return get(value);
}

/** [2026-12-11] 오류 응답(200 아님)의 앞부분에서 <title> 을 읽고(HTML 일 때만, 16KB·1.5초까지) 나머지는 흘려 버린다 → done(제목 | '') 한 번 */
function peekTitle(response, done) {
  const type = String(response.headers?.['content-type'] || '');
  if (type && !/html|xml/i.test(type)) { response.resume(); return done(''); }
  const parts = []; let size = 0; let over = false;
  const end = () => {
    if (over) return;
    over = true; clearTimeout(timer);
    response.off('data', onData);
    response.resume();
    let title = ''; try { title = htmlTitle(Buffer.concat(parts)); } catch { /* 제목 없이 */ }
    done(title);
  };
  const onData = (chunk) => { parts.push(chunk); size += chunk.length; if (size >= 16384) end(); };
  const timer = setTimeout(end, 1500);
  response.on('data', onData);
  for (const ev of ['end', 'error', 'aborted', 'close']) response.on(ev, end);
}
