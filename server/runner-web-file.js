// [hwpx-cowork] 2026-12-11 사용자 지시: 공동 서버는 AI 를 대신해 웹 주소에 접속하지 않는다 — 웹 파일은 실행기가 제 PC 에서 받아 올린다.
//   부르는 곳: 실행기 다리 server/bridge.js(Codex·Claude Code·Gemini CLI — save_result_file {url} 을 서버로 넘기지 않고 여기서),
//   개인 API 실행기 server/worker.js(같은 도구 호출을 여기서). 서버의 save_result_file {url} 은 거절한다(server/work-files.js WEB_FETCH_OFF).
//   받기 규칙은 서버가 받던 때와 같다(server/work-file-download.js — 공개 http·https 만: 이 PC 의 내부망·사설 주소는 막는다, 리디렉션마다 다시 검사,
//   크기·시간 한도, 받기 한 번 동안만 쓰는 쿠키, 404 면 같은 글자의 다른 꼴 주소). 웹 페이지면 첨부 링크 후보만(저장 없음 — web-page-links.js).
//   올릴 수 있는 종류만 올린다(server/file-types.js — 서버도 다시 본다). 압축은 올리지 않고 작업 폴더(in/web/)에 받아 둔다 — 명령 도구가 있는 실행기(Codex)가
//   거기서 풀어 필요한 파일만 upload_result_file 로 올린다(공동 서버는 풀지 않는다).
//   이 파일은 실행기 묶음(server/worker-package.js)에 실린다 — 서버 서비스 모듈을 들이지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { downloadWorkFile, shortUrl } from './work-file-download.js';
import { looksLikeHtml, pageLinks, pageResult } from './web-page-links.js';
import { sniffExt, fileNameFor } from './file-names.js';
import { attachRefusal, archiveName, ATTACH_TYPES_TEXT } from './file-types.js';

export const RUNNER_MAX_BYTES = 2048 * 1048576;   // [2026-12-11] 서버 첨부 한 파일 최대의 위끝(2GB — 관리자 [기능 설정]이 정한 값은 서버가 다시 본다)
const USE_NOTE = "aid 를 edit 의 attachment_id(styles import·insert_document·figure)나 read(view='attachment', id=aid)로 씁니다.";
const ARCHIVE_NOTE = `압축은 첨부로 올리지 않는다 — 이 PC 작업 폴더(path)에 받아 두었다. 풀어서 필요한 파일(올릴 수 있는 종류: ${ATTACH_TYPES_TEXT})만 upload_result_file 로 올린다`;
const ARCHIVE_NO_DIR = '압축 파일은 첨부로 올리지 않습니다 — 이 실행에는 압축을 풀 작업 폴더가 없습니다. 압축 안 파일을 따로 받는 주소를 찾아 그 주소로 받으세요';

const fail = (code, message) => Object.assign(new Error(message), { code, mine: true });

/** 작업 폴더에 쓸 이름(경로 문자·제어 문자·앞뒤 점을 걷는다) */
export function localName(name, fallback = 'web-file') {
  const s = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 120);
  // Windows 예약 이름(CON·NUL·COM1… — 확장자가 붙어도 장치를 가리킨다)은 앞에 '_' 를 붙인다
  return (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(s) ? `_${s}` : s) || fallback;
}

/** 압축인가: 이름(zip·tar·gz…) 또는 바이트(문서 꼴이 아닌 zip·gzip·tar) */
export function isArchiveFile(name, bytes) {
  if (archiveName(name)) return true;
  return ['.zip', '.gz', '.tar'].includes(sniffExt(bytes));
}

/**
 * save_result_file {url} 을 이 PC 에서 처리한다.
 * @param args { url, file_name? }
 * @param opts.upload (name, bytes) → 서버 응답(요청 결과 첨부 또는 문서 첨부 — 부르는 쪽이 REST 로)
 * @param opts.filesDir 작업 폴더(있으면 압축을 in/web/<sub>/ 에 받아 둔다), opts.sub = 하위 폴더 이름(문서 id 등)
 * @returns 서버 응답 + source_url(·fetched_url) | 웹 페이지의 첨부 링크 후보 {saved:false, page, links} | 압축 {saved:false, archive:true, path}
 */
export async function saveWebFileOnRunner({ url, file_name = null } = {}, { upload, filesDir = null, sub = 'doc', download = downloadWorkFile, maxBytes = RUNNER_MAX_BYTES, signal } = {}) {
  if (typeof url !== 'string' || !url.trim()) throw fail('BAD_ARGS', 'url(웹 파일 주소)이 필요합니다');
  const source = url.trim();
  let got;
  try { got = await download(source, { maxBytes, web: true, signal }); }
  catch (e) { throw fail(e.code || 'FILE_DOWNLOAD_FAILED', String(e.message || e)); }
  // 웹 페이지(게시글 등)면 저장하지 않고 첨부 링크 후보를 돌려준다 — file_name 을 .html 로 주면 그 페이지를 받으려는 것(서버가 받던 때와 같다)
  const wantsPage = /\.html?$/i.test(String(file_name || '').trim());
  if (!wantsPage && !sniffExt(got.bytes) && looksLikeHtml(got.bytes, got.mime)) {
    const found = pageLinks(got.bytes, { base: got.url || source, mime: got.mime, charset: got.charset });
    if (found.links.length) return pageResult({ url: got.url || source, ...found });
  }
  const name = fileNameFor({ given: file_name, header: got.name, url: got.url || source, mime: got.mime, bytes: got.bytes });
  const where = { source_url: source, ...(got.fixedAddress ? { fetched_url: got.url } : {}) };
  if (isArchiveFile(name, got.bytes)) {
    if (!filesDir) throw fail('ARCHIVE_NOT_UPLOADED', ARCHIVE_NO_DIR);
    const dir = path.join(filesDir, 'in', 'web', localName(sub, 'doc'));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, localName(name));
    fs.writeFileSync(file, got.bytes);
    return { saved: false, archive: true, name, size: got.bytes.length, path: file, out_dir: path.join(filesDir, 'out'), ...where, note: ARCHIVE_NOTE };
  }
  const refused = attachRefusal(name);
  if (refused) throw fail('BAD_FILE_TYPE', `${refused} (받은 주소 ${shortUrl(got.url || source)})`);
  let saved;
  try { saved = await upload(name, got.bytes); }
  catch (e) {
    // [hwpx-cowork] 2026-12-11 오류 자리 — 서버가 내용 꼴로 거절하면(BAD_FILE_TYPE·UNSAFE_FILE) 어느 주소에서 받은 것인지를 붙인다. 파일 대신 웹 페이지(HTML)를 받았으면
    //   다음 길도: 실측(12-11) 모델이 주소를 짐작해 HTML 오류 페이지를 .hwpx 로 8번 올렸다
    if (e && ['BAD_FILE_TYPE', 'UNSAFE_FILE'].includes(e.code) && typeof e.message === 'string') {
      const html = looksLikeHtml(got.bytes, got.mime);
      e.message = `${e.message} (받은 주소 ${shortUrl(got.url || source)}${html ? ' — 이 주소는 파일이 아니라 웹 페이지를 준다: 주소를 짐작해 바꾸지 말고, 파일이 걸린 게시글 주소로 save_result_file 을 부르면 그 안의 링크·스크립트 단추 후보를 돌려준다' : ''})`;
    }
    throw e;
  }
  return { ...saved, ...where, use: USE_NOTE };
}

/** MCP 도구 결과 꼴(개인 API 실행기 server/worker.js 가 도구 호출 대신 돌려준다) — 오류는 isError 글 */
export async function runnerSaveToolResult(args, opts) {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await saveWebFileOnRunner(args, opts), null, 1) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: e.mine || e.code ? `오류(${e.code || 'FILE_ERROR'}): ${e.message}` : `오류(FILE_ERROR): 웹 파일을 받거나 올리지 못했습니다(${e.message})` }] };
  }
}
