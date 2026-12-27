// [hwpx-cowork] 2026-12-10 웹 파일 받기(save_result_file {url})가 파일이 아니라 웹 페이지(HTML)를 받았을 때 — 페이지 안의 첨부 링크 후보를 뽑는다
// (서식 작업 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-1: 게시판 글 주소를 준 실행이 있었다). 순수 함수 — 네트워크·파일 없음.
// 후보는 다시 받기 전에 save_result_file 이 webFileUrl 로 다시 검사한다(여기서도 공개 http·https 만 남긴다).
import { webFileUrl } from './work-file-download.js';
import { decodeCp949 } from './archive.js';

// [2026-12-10 검토] 후보로 보는 확장자 = 문서·서식·묶음 파일만(그림·.txt·.md 는 보통 기사·위키에도 흔해 페이지 결과로 저장 길을 막았다)
const FILE_EXT = /\.(hwpx?|hwt|hwtx|pdf|docx?|dotx?|xlsx?|xlsm|csv|pptx?|potx|odt|ods|odp|rtf|zip|7z|alz|egg|tar|tgz|gz)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|svg|webp|ico|avif|tiff?)$/i;
// 국내 게시판·CMS 의 내려받기 주소 꼴(확장자 없는 것) — md=down·download.do·fileDown·atchFileId·fileidx 따위.
// 주소에 'download' 낱말만 있는 것(내려받기 안내 페이지 등)은 넣지 않는다 — 스크립트 확장자가 붙은 내려받기 처리기·파일 열쇠 매개변수만
const DOWNLOAD_HINT = /(?:[?&](?:md|mode|act|action|cmd|func)=(?:down|download|filedown|file_down)(?:&|$)|\/(?:file_?)?down(?:load)?(?:_?file)?\.(?:do|php|jsp|aspx?|action|cgi)\b|filedown|file_down|filedownload|downloadfile|atchfileid|[?&](?:attach_?(?:no|id|file)|fileidx|file_?id|file_?no|fno|fsn|downfile)=)/i;
const SCAN = { bytes: 2 * 1048576, anchors: 10000, text: 2048, attrs: 4096 };
// [hwpx-cowork] 2026-12-11 오류 자리 — 내려받기 단추가 주소 없이 스크립트를 부르는 페이지(<a href="#" onclick="file_download('….hwpx', …)">)와 미리보기 화면.
// 실측(12-11): 정부 누리집 공지의 링크 후보가 미리보기 화면(…/viewer/skin/doc.html?fn=…) 하나뿐이라 모델이 주소를 14번 짐작했다(404·500·HTML 오류 페이지를 .hwpx 로 올림).
// 미리보기 화면 주소(받으면 HTML) — 파일 후보 뒤에 preview:true 로
const PREVIEW = /(?:^|[/_.-])(?:viewer|preview|docviewer|synap\w*|streamdocs)(?:[/_.-]|$)|\/skin\/doc\.html?$/i;
// 파일 이름 인자 없이 내려받기 함수만 부르는 꼴(fn_egov_downFile('FILE_0001','0') 따위) — 함수 이름 끝이 down·download·downFile·fileDown
const DOWN_FN = /(?:down(?:load)?(?:_?file)?|file_?down(?:load)?)$/i;
const VIEW_FN = /(?:pre)?view/i;
// [hwpx-cowork] 2026-12-24 내려받은 횟수를 세는 주소(받으면 {"status":"success","count":58} 같은 글) — 한 단추가 파일 주소와 함께 넘기면 파일 주소를 후보로 준다.
// 운영 my1l7xlh3e43f3: Jnit_boardDownload('/board/file/…/2023…170','/board/ajax/file/downloadCount.do?fileId=…','1') 에서 둘째 인자만 후보가 되어 .hwpx 받기가 3번 실패했다
const COUNTER = /(?:count|cnt|hits?)[^/]*$/i;
// 단추 글 앞머리의 파일 이름('운영계획.hwpx 다운로드 122 회' → '운영계획.hwpx')
const LABEL_FILE = /^(.{0,200}?\.(?:hwpx?|hwt|hwtx|pdf|docx?|dotx?|xlsx?|xlsm|csv|pptx?|potx|odt|ods|odp|rtf|zip|7z|alz|egg|tar|tgz|gz))(?=$|[\s(\[])/i;
// 함수가 페이지 안에 없을 때 살펴볼 같은 출처 스크립트 — 흔한 라이브러리는 빼고, 이름이 공용·파일·게시판 꼴인 것을 앞에
const LIB_JS = /(?:jquery|bootstrap|swiper|slick|gsap|lodash|moment|polyfill|analytics|gtag|\bga\.js|kakao|naver|facebook|swfobject|modernizr|html5shiv|respond)/i;
const HINT_JS = /(?:common|func|util|file|down|board|bbs|cmm|attach)/i;

/** 바이트가 HTML 문서인가(머리 2KB — BOM·공백·주석 뒤 <!doctype html>·<html>·<head>·<body>) */
export function looksLikeHtml(bytes, mime = '') {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const head = b.subarray(0, 2048).toString('latin1').replace(/^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
  if (/^<(?:!doctype\s+html|html[\s>]|head[\s>]|body[\s>])/.test(head)) return true;
  if (/^<!--/.test(head) && /<(?:!doctype\s+html|html[\s>])/.test(head)) return true;
  // MIME 이 text/html 인데 머리가 다른 꼴(앞에 스크립트·메타 몇 줄)일 때
  return /^text\/html\b/i.test(String(mime || '')) && /<(?:html|head|body|meta|title|script|a)[\s>]/.test(head);
}

const isKorean = (cs) => /^(euc-?kr|ks_c_5601|ksc5601|cp949|x-windows-949|ms949|uhc|windows-949)/i.test(String(cs || ''));
/** HTML 의 글자 인코딩: 응답 머리글 charset(받기 결과의 charset · mime 의 charset) → <meta charset>·http-equiv → 'euc-kr' | 'utf-8' */
function htmlCharset(head, { charset = '', mime = '' } = {}) {
  const hdr = charset || /charset\s*=\s*["']?([\w-]+)/i.exec(String(mime || ''))?.[1] || '';
  if (hdr) return isKorean(hdr) ? 'euc-kr' : 'utf-8';
  const meta = /<meta[^>]{0,400}?charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || '';
  return isKorean(meta) ? 'euc-kr' : 'utf-8';
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·' };
const unent = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENT[e.toLowerCase()] ?? m;
});
const plain = (s) => unent(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
const clip = (s, n) => { const a = [...String(s ?? '')]; return a.length > n ? `${a.slice(0, n - 1).join('')}…` : a.join(''); };
const attr = (attrs, name) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs)?.slice(1).find((x) => x != null);
/** 바이트 그대로의 주소 글(latin1) → 0x80 넘는 바이트·빈칸은 그 바이트대로 퍼센트 인코딩(EUC-KR 페이지의 생 한글 href 를 그 서버의 바이트로) */
const rawHref = (s) => unent(String(s)).trim().replace(/[\x80-\xff\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

/** 스크립트 인자의 %XX 풀기(UTF-8 → 안 되면 EUC-KR 바이트) — 보이는 이름에만 쓴다(script 글은 원래대로) */
function pctDecode(v) {
  const s = String(v);
  if (!/%[0-9a-f]{2}/i.test(s)) return s;
  try { return decodeURIComponent(s); } catch { /* UTF-8 아님 */ }
  if (/[^\x00-\xff]/.test(s)) return s;
  try { return decodeCp949(Buffer.from(s.replace(/%([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1')); } catch { return s; }
}

/** [2026-12-11] 스크립트 속 주소(location.href='…'·window.open('…') 따위의 인자) → 파일·내려받기 꼴·미리보기 주소면 링크 하나 */
function scriptUrl(raw, pageBase, label, { file = false } = {}) {   // file = 내려받기 함수의 파일 주소 인자(확장자·꼴이 없어도 후보)
  if (!/^(?:https?:\/\/|\/|\.\.?\/)|\?/i.test(raw)) return null;
  let u; try { u = new URL(rawHref(raw), pageBase); u.hash = ''; webFileUrl(u.href); } catch { return null; }
  if (IMAGE_EXT.test(u.pathname)) return null;
  const fromUrl = urlFileName(u);
  const fileArg = [...u.searchParams.values()].map((v) => v.split(/[\\/]/).pop()).find((v) => FILE_EXT.test(v)) || '';
  if (PREVIEW.test(u.pathname)) return { kind: 'preview', link: { name: clip(fileArg || label || fromUrl || u.pathname.split('/').pop(), 80), url: u.href, preview: true } };
  if (fromUrl) return { kind: 'ext', link: { name: clip(fromUrl, 80), url: u.href } };
  if (file || DOWNLOAD_HINT.test(u.pathname + u.search)) return { kind: fileArg || (file && FILE_EXT.test(label)) ? 'ext' : 'hint', link: { name: clip(fileArg || label || u.pathname.split('/').pop() || u.host, 80), url: u.href } };
  return null;
}

/**
 * [2026-12-11] 스크립트 내려받기 단추: onclick·href="javascript:" 를 바이트 차례로 한 번 훑는다 — 닫는 따옴표·'>' 는 다음 자리를 기억(pageLinks 와 같은 꼴).
 * ① 스크립트 속 주소(location.href='…'·함수 인자의 경로)가 파일·내려받기 꼴·미리보기면 보통 링크로(urls — 같은 주소는 seen 으로 한 번)
 * ② 함수가 문자열 인자를 받고 그 인자가 문서 파일 이름(FILE_EXT)이거나 함수 이름이 내려받기 꼴(DOWN_FN)이면 { name, script, label?, preview? }(주소 없음)
 */
function scriptButtons(s, text, pageBase, seenUrl) {
  const out = []; const urls = { ext: [], hint: [], preview: [] }; const seen = new Set();
  const re = /\bon(?:click|mousedown|mouseup)\s*=\s*(["'])|\bhref\s*=\s*(["'])\s*javascript:/gi;
  const nextQ = { '"': -1, "'": -1 }; let gt = -1; let n = 0;
  // 함수 이름은 낱말 경계에서만 시작하고 길이를 묶는다(a.a.a… 처럼 이름만 긴 글에서 자리마다 끝까지 훑어 제곱 시간이 걸렸다 — 2MB 8초)
  const call = /(?<![\w$.])([A-Za-z_$][\w$]{0,60}(?:\.[A-Za-z_$][\w$]{0,60}){0,6})\s*\(((?:[^()'"]|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")*)\)/g;
  const addUrl = (raw, label, opts) => {
    const hit = scriptUrl(raw, pageBase, label, opts);
    if (!hit || seenUrl.has(hit.link.url)) return !!hit;
    seenUrl.add(hit.link.url); urls[hit.kind].push(hit.link); return true;
  };
  for (let m = re.exec(s); m && n < SCAN.anchors && out.length < 60; m = re.exec(s)) {
    n++;
    const q = m[1] || m[2]; const from = m.index + m[0].length;
    if (nextQ[q] < from) { const at = s.indexOf(q, from); nextQ[q] = at < 0 ? Infinity : at; }
    const end = nextQ[q];
    if (end === Infinity || end - from > SCAN.attrs) continue;
    const value = unent(text(s.slice(from, end)));
    if (gt <= end) { const at = s.indexOf('>', end); gt = at < 0 ? Infinity : at; }
    let label = '';
    if (gt !== Infinity && gt - end <= SCAN.attrs) {
      const win = s.slice(gt + 1, gt + 1 + 512); const k = win.search(/<\/(?:a|button)\b|<(?:a|button|li|td|tr|div|p)[\s>]/i);
      label = plain(text(k < 0 ? win : win.slice(0, k)));
      // [hwpx-cowork] 2026-12-11 단추 글이 단추 안 블록에 든 꼴(<a href="javascript:anyboard.fileDown('30')"><p><img/>공고서.hwpx</p></a>)은 앞 칸에서 막혀
      //   빈 글이었다(검증예시5 — 후보 이름이 '30'·'31' 번호뿐이라 모델이 첫 번호를 골랐다). 빈 글이면 그 단추를 닫는 </a>·</button> 까지 —
      //   새 단추·목록·칸·줄을 지나지 않을 때만(그림 단추 옆의 다른 칸 글을 이름으로 잡지 않게)
      if (!label) {
        const wide = s.slice(gt + 1, gt + 1 + 1024); const close = wide.search(/<\/(?:a|button)\b/i);
        const stop = wide.search(/<(?:a|button)[\s>]|<\/(?:li|td|tr|div)\b/i);
        if (close > 0 && (stop < 0 || close < stop)) label = plain(text(wide.slice(0, close)));
      }
    }
    const fileLabel = clip(LABEL_FILE.exec(label)?.[1] || '', 80);   // 단추 글이(앞머리가) 파일 이름이면 후보 이름으로(30자로 자르지 않는다)
    label = fileLabel || clip(label, 30);
    for (const a of value.matchAll(/\blocation(?:\.href)?\s*=\s*(?:'([^']{1,600})'|"([^"]{1,600})")/g)) addUrl(a[1] ?? a[2], label);
    call.lastIndex = 0;
    for (const c of value.matchAll(call)) {
      const fn = c[1]; const last = fn.split('.').pop();
      if (/^(?:if|for|while|return|void|alert|confirm|function)$/.test(last)) continue;
      const args = [...c[2].matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map((a) => (a[1] ?? a[2]).replace(/\\(.)/g, '$1'));
      if (!args.length) continue;
      // [hwpx-cowork] 2026-12-24 내려받기 함수가 파일 주소와 횟수 주소를 함께 받으면 파일 주소만 — 인자가 모두 주소·짧은 번호일 때만(경로 조각 + 파일 번호 꼴은 아래 script 후보 그대로)
      const paths = DOWN_FN.test(last) ? args.map((a) => a.trim().replace(/\s+(?=;jsessionid=)/i, '')) : [];
      const isPath = (a) => /^(?:https?:\/\/[^/]+)?\/[^?#]*[^/?#](?:[?#].*)?$/i.test(a); const counts = (a) => { const q = a.replace(/[;?#].*$/, ''); return COUNTER.test(q) && !FILE_EXT.test(q); };   // discount-plan.hwpx·account.pdf 는 파일이다
      const files0 = paths.filter((a) => isPath(a) && !counts(a));
      if (files0.length === 1 && paths.some((a) => isPath(a) && counts(a)) && paths.every((a) => isPath(a) || /^\d{0,4}$/.test(a)) && addUrl(files0[0], label, { file: true })) continue;
      if (args.some((a) => addUrl(a, label))) continue;   // 인자가 주소면 그 주소가 후보(보통 링크)
      const files = args.map((a) => pctDecode(a).trim()).filter((a) => a.length <= 300 && FILE_EXT.test(a)).map((a) => a.split(/[\\/]/).pop());
      if (!files.length && !DOWN_FN.test(last)) continue;
      const key = `${fn}(${args.join('\u0000')})`;
      if (seen.has(key)) continue;
      seen.add(key);
      const name = files.find((f) => /[^\x00-\x7f]/.test(f)) || files[0] || label || args.join(', ');
      const shownLabel = label && label !== name ? label : '';
      out.push({ name: clip(name.normalize('NFC'), 80), script: clip(c[0].replace(/\s+/g, ' '), 400), ...(shownLabel ? { label: shownLabel } : {}),
        ...(VIEW_FN.test(last) && !/down/i.test(last) ? { preview: true } : {}), fn });
    }
  }
  return { buttons: out, urls };
}

/** [2026-12-11] 후보 스크립트 함수의 정의: 페이지 안에 있으면 그 앞부분(code), 없으면 in_page:false + 같은 출처 스크립트 파일 주소 몇 개(files) */
function scriptHelp(s, text, fns, base, pageBase) {
  const help = []; let missing = false;
  for (const fn of fns.slice(0, 4)) {
    const e = fn.split('.').pop().replace(/\$/g, '\\$');
    const def = new RegExp(`function\\s+${e}\\s*\\(|(?:^|[^\\w$.])${e}\\s*[:=]\\s*(?:async\\s+)?(?:function\\b|\\([^()]{0,200}\\)\\s*=>)`).exec(s);
    if (def) {
      const win = s.slice(def.index, def.index + 1200); const k = win.search(/<\/script/i);
      help.push({ function: fn, code: clip(text(k < 0 ? win : win.slice(0, k)).replace(/\s+/g, ' ').trim(), 600) });
    }
    else { help.push({ function: fn, in_page: false }); missing = true; }
  }
  if (!missing) return { help };
  let origin = ''; try { origin = new URL(base).origin; } catch { return { help }; }
  const files = []; const seen = new Set(); const open = /<script\b/gi; let gt = -1; let n = 0;
  for (let m = open.exec(s); m && n < 300; m = open.exec(s)) {
    n++;
    if (gt < m.index) { const at = s.indexOf('>', m.index); gt = at < 0 ? Infinity : at; }
    if (gt === Infinity) break;
    if (gt - m.index > 1024) continue;
    const src = attr(s.slice(m.index + 7, gt), 'src');
    if (!src) continue;
    let u; try { u = new URL(rawHref(src), pageBase); u.hash = ''; webFileUrl(u.href); } catch { continue; }
    if (u.origin !== origin || seen.has(u.href) || LIB_JS.test(u.pathname)) continue;
    seen.add(u.href); files.push(u.href);
  }
  files.sort((a, b) => Number(HINT_JS.test(new URL(b).pathname)) - Number(HINT_JS.test(new URL(a).pathname)));
  return { help, files: files.slice(0, 5) };
}

/** 주소 끝 조각의 파일 이름(풀 수 있으면 풀어서) */
function urlFileName(u) {
  const last = u.pathname.split('/').filter(Boolean).pop() || '';
  let name = last; try { name = decodeURIComponent(last); } catch { /* 그대로 */ }
  return FILE_EXT.test(name) ? name.normalize('NFC') : '';
}

/**
 * HTML 바이트 → { title, links:[{ name, url }], total } — 문서·서식 파일로 보이는 링크(확장자 · 내려받기 꼴 주소)만, 같은 주소는 한 번,
 * 차례는 문서 차례(확장자 링크 먼저). base = 그 페이지를 실제로 받은 주소(<base href> 가 있으면 그것). 공개 http·https 가 아닌 주소는 뺀다.
 * [2026-12-10 검토] 바이트 그대로(latin1 글 — 자리 = 바이트)에서 시작 태그만 앞으로 훑는다: '>'·'</a' 찾기는 다음 자리를 기억하거나 2KB 창 안에서만,
 * 훑는 글 2MB·링크 4천 개 상한(닫히지 않은 <a> 가 많은 큰 페이지에서 제곱 시간이 걸리던 정규식을 걷었다). 링크 글·제목은 그 문자셋(EUC-KR = decodeCp949)으로 푼다
 * [2026-12-11] 차례 = 확장자 링크 → 내려받기 꼴 링크 → 스크립트 단추({ name, script, label? } — url 없음) → 미리보기 화면({ …, preview:true }).
 * 스크립트 단추가 있으면 그 함수의 정의(script_functions)와, 페이지 안에 없을 때 같은 출처 스크립트 파일(script_files)을 함께 돌려준다
 */
export function pageLinks(bytes, { base, mime = '', charset = '', limit = 8 } = {}) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const s = b.subarray(0, SCAN.bytes).toString('latin1');
  const korean = htmlCharset(s.slice(0, 4096), { charset, mime }) === 'euc-kr';
  const text = (raw) => (korean ? decodeCp949(Buffer.from(raw, 'latin1')) : Buffer.from(raw, 'latin1').toString('utf8'));
  const tm = /<title\b[^>]{0,200}>/i.exec(s.slice(0, 65536));
  let title = '';
  if (tm) { const from = tm.index + tm[0].length; const win = s.slice(from, from + 1024); const k = win.search(/<\/title/i); title = clip(plain(text(k < 0 ? win : win.slice(0, k))), 80); }
  const bm = /<base\b[^>]{0,400}>/i.exec(s.slice(0, 65536));
  let pageBase = base;
  if (bm) { const h = attr(bm[0], 'href'); if (h) { try { pageBase = new URL(rawHref(h), base).href; } catch { /* 그대로 */ } } }
  const seen = new Set(); const byExt = []; const byHint = []; const previews = [];
  const open = /<a[\s>]/gi; let gt = -1; let anchors = 0;
  for (let m = open.exec(s); m && anchors < SCAN.anchors; m = open.exec(s)) {
    anchors++;
    if (gt < m.index) { gt = s.indexOf('>', m.index); if (gt < 0) break; }   // 닫는 '>' 가 더는 없으면 그 뒤 태그도 없다
    if (gt - m.index > SCAN.attrs) { open.lastIndex = m.index + 2; continue; }
    const attrs = s.slice(m.index + 2, gt);
    open.lastIndex = gt + 1;
    const win = s.slice(gt + 1, gt + 1 + SCAN.text);
    const close = win.search(/<\/?a[\s>]/i);
    const inner = close < 0 ? win : win.slice(0, close);
    const href = attr(attrs, 'href');
    if (!href || /^\s*(?:#|javascript:|mailto:|tel:|data:)/i.test(href)) continue;
    let u;
    try { u = new URL(rawHref(href), pageBase); u.hash = ''; webFileUrl(u.href); } catch { continue; }
    if (seen.has(u.href) || IMAGE_EXT.test(u.pathname)) continue;
    const label = plain(text(inner));
    const fromUrl = urlFileName(u);
    const dlRaw = /\bdownload(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/i.exec(attrs);
    const dlName = dlRaw ? plain(text(dlRaw[1] ?? dlRaw[2] ?? '')) : '';
    if (IMAGE_EXT.test(label) || IMAGE_EXT.test(dlName)) continue;
    const ext = !!fromUrl || FILE_EXT.test(label) || FILE_EXT.test(dlName);
    // [2026-12-11] 미리보기 화면은 단추 글이 '미리보기'여도 주소 인자의 파일 이름(?fn=a1.hwpx)으로 후보에 넣는다(preview 표시 — 받으면 HTML)
    const previewArg = PREVIEW.test(u.pathname) ? [...u.searchParams.values()].map((v) => v.split(/[\\/]/).pop()).find((v) => FILE_EXT.test(v)) || '' : '';
    if (!ext && !previewArg && !DOWNLOAD_HINT.test(u.pathname + u.search)) continue;
    seen.add(u.href);
    const name = clip(label || dlName || plain(text(attr(attrs, 'title') || '')) || fromUrl || u.pathname.split('/').pop() || u.host, 80);
    if (PREVIEW.test(u.pathname)) previews.push({ name: clip(FILE_EXT.test(name) || !previewArg ? name : `${name} — ${previewArg}`, 80), url: u.href, preview: true });   // [2026-12-11] 미리보기 화면은 파일이 아니다
    else (ext ? byExt : byHint).push({ name, url: u.href });
  }
  // [2026-12-11] 스크립트 단추 — 스크립트 속 주소는 보통 링크 뒤에, 주소 없는 단추는 같은 함수·인자를 한 번, 미리보기는 맨 뒤
  const { buttons, urls } = scriptButtons(s, text, pageBase, seen);
  // 파일 주소가 있는 링크(미리보기 빼고)와 같은 파일 이름의 단추(<a href="/f/a.hwp" onclick="track('a.hwp')">)는 빼고
  const known = new Set([...byExt, ...urls.ext].flatMap((l) => { try { return [l.name, urlFileName(new URL(l.url))]; } catch { return [l.name]; } }).filter(Boolean).map((x) => x.toLowerCase()));
  const scripted = buttons.filter((x) => !known.has(x.name.toLowerCase()));
  const all = [...byExt, ...urls.ext, ...byHint, ...urls.hint, ...scripted.filter((x) => !x.preview), ...previews, ...urls.preview, ...scripted.filter((x) => x.preview)];
  const links = all.slice(0, limit).map(({ fn, ...l }) => l);
  const out = { title, links, total: all.length };
  const fns = [...new Set(all.slice(0, limit).filter((l) => l.script).map((l) => l.fn))];
  if (fns.length) {
    const { help, files } = scriptHelp(s, text, fns, base, pageBase);
    out.script_functions = help;
    if (files?.length) out.script_files = files;
  }
  return out;
}

const SCRIPT_NOTE = ' url 없이 script 가 있는 항목은 그 파일(name)의 내려받기 단추가 부르는 자바스크립트다 — 주소를 짐작해 부르지 말고, script_functions 의 code(그 함수 정의)를 보거나'
  + ' in_page:false 면 script_files 의 스크립트를 웹 읽기 도구로 읽어(없으면 save_result_file {url: 그 스크립트, file_name:\'이름.txt\'} 로 받아 read) 그 함수가 만드는 내려받기 주소를 찾아 그 url 로 부른다.';
const PREVIEW_NOTE = ' preview:true 는 파일이 아니라 미리보기 화면이다(받으면 HTML 이 온다).';

/** save_result_file 의 결과(저장하지 않음) — 모델이 다음 호출을 바로 고르게 */
export function pageResult({ url, title, links, total, script_functions = null, script_files = null }) {
  const scripted = links.some((l) => l.script); const previews = links.some((l) => l.preview);
  return {
    saved: false, page: { url, ...(title ? { title } : {}) },
    links, ...(total > links.length ? { more_links: total - links.length } : {}),
    ...(script_functions?.length ? { script_functions } : {}), ...(script_files?.length ? { script_files } : {}),
    note: `이 주소는 파일이 아니라 웹 페이지다 — 아무것도 저장하지 않았다. links 가 페이지 안의 첨부 링크 후보(이름·주소)다: 맞는 것의 url 로 save_result_file 을 다시 부른다.${scripted ? SCRIPT_NOTE : ''}${previews ? PREVIEW_NOTE : ''}`,
  };
}
