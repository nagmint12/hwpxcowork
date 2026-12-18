// [hwpx-cowork] 2026-12-11 웹·결과 파일의 저장 이름(server/work-files.js 에서 옮김 — 실행기 쪽 웹 파일 받기 server/runner-web-file.js 도 같은 규칙을 쓴다).
//   들이는 모듈은 word-doc.js 하나(실행기 묶음 server/worker-package.js 가 함께 싣는다)
import { openCfb } from './word-doc.js';   // [2026-12-14] OLE 문서 종류 = 뿌리 아래 스트림 이름
export const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/bmp': '.bmp', 'image/x-ms-bmp': '.bmp', 'image/svg+xml': '.svg', 'image/webp': '.webp', 'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx', 'text/csv': '.csv', 'text/plain': '.txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/hwp+zip': '.hwpx', 'application/x-hwp': '.hwp', 'application/haansofthwp': '.hwp', 'application/vnd.hancom.hwp': '.hwp', 'application/vnd.hancom.hwpx': '.hwpx',
  'text/markdown': '.md', 'application/json': '.json', 'text/html': '.html' };
/** 문서 종류(확장자가 틀려도 이 종류로 바꿔 받는다 — server/upload-guard.js·fileNameFor) */
export const DOCUMENT_EXT = Object.freeze(['.hwp', '.hwpx', '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx']);
const OFFICE_ZIP = ['.docx', '.xlsx', '.pptx'];
/** 첫 바이트로 아는 종류(웹 주소에 확장자가 없을 때 — 예: download.do?id=…) */
export function sniffExt(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const head = b.subarray(0, 8).toString('latin1');
  if (head.startsWith('%PDF')) return '.pdf';
  if (head.startsWith('\x89PNG')) return '.png';
  if (head.startsWith('\xFF\xD8\xFF')) return '.jpg';
  if (head.startsWith('GIF8')) return '.gif';
  if (head.startsWith('BM')) return '.bmp';
  if (head.startsWith('\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1')) {
    // OLE 복합 문서: 한/글 5(HWP)는 FileHeader 스트림에 'HWP Document File' 이 있다.
    // [hwpx-cowork] 2026-12-14 사용자 지시(확장자와 상관없이 실제 문서면 받는다): Word·Excel·PowerPoint 97~2003 은 디렉터리의 스트림 이름(UTF-16LE)으로 가른다
    //   — 뿌리 저장소 바로 아래 스트림만 본다(끼워 넣은 개체의 하위 저장소에도 같은 이름이 있다: Word 개체를 품은 XLS 를 .doc 로 읽던 것, 검증 지적)
    let top;
    try { top = new Set(openCfb(b).rootNames); } catch { return null; }   // 읽지 못하는 OLE = 모름
    if (top.has('FileHeader') && b.includes(Buffer.from('HWP Document File', 'latin1'))) return '.hwp';
    if (top.has('WordDocument')) return '.doc';
    if (top.has('PowerPoint Document')) return '.ppt';
    if (top.has('Workbook') || top.has('Book')) return '.xls';
    return null;
  }
  if (head.startsWith('PK\x03\x04')) {
    const probe = b.subarray(0, Math.min(b.length, 1 << 20)).toString('latin1');
    if (probe.includes('application/hwp+zip') || probe.includes('Contents/section0.xml')) return '.hwpx';
    if (probe.includes('word/')) return '.docx';
    if (probe.includes('xl/')) return '.xlsx';
    if (probe.includes('ppt/')) return '.pptx';
    return '.zip';
  }
  // [2026-12-09] gzip·tar(압축 첨부 풀기가 이름의 종류로 길을 고른다 — 확장자 없는 주소에서 받은 것도)
  if (b[0] === 0x1f && b[1] === 0x8b) return '.gz';
  if (b.length >= 262 && b.subarray(257, 262).toString('latin1') === 'ustar') return '.tar';
  return null;
}

const extOf = name => /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ''))?.[0]?.toLowerCase() || null;
/** 저장 이름: 준 이름 > Content-Disposition > 주소 끝 조각(처음 있는 것 하나). 확장자가 없거나 사이트가 붙인 꼴(.do 등)이면 바이트·MIME 로 붙이고,
 *  이름의 확장자가 실제 바이트(HWP·HWPX·PDF)와 다르면 실제 종류로 바꾼다(첨부 읽기·스타일 들여오기가 확장자로 길을 고른다) */
export function fileNameFor({ given = null, header = null, url = null, mime = null, bytes = null }) {
  let fromUrl = null;
  if (url) { try { fromUrl = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() || ''); } catch { fromUrl = null; } }
  // [2026-12-09] 이름은 NFC 로 — macOS 에서 올린 파일의 이름·주소는 자모를 나눈 NFD 라 그대로 두면 첨부 목록·찾기에서 글자가 갈라진다
  const name = [given, header, fromUrl].map(x => (x == null ? '' : String(x).trim().normalize('NFC'))).find(Boolean) || '';
  const sniffed = sniffExt(bytes);
  const ext = extOf(name);
  if (ext && !/^.(do|php|jsp|aspx?|cgi)$/i.test(ext)) {
    // [2026-12-14] HWP·HWPX·PDF → 문서 종류 모두. 단 .docx·.xlsx·.pptx 끼리는 머리 훑기로 가르지 않는다(묶음 목록을 읽는 서버 검사가 가른다 — server/upload-guard.js)
    if (sniffed && DOCUMENT_EXT.includes(sniffed) && sniffed !== ext && !(OFFICE_ZIP.includes(sniffed) && OFFICE_ZIP.includes(ext))) return name.slice(0, -ext.length) + sniffed;
    return name;
  }
  const base = (ext ? name.slice(0, -ext.length) : name) || (url ? '웹파일' : '결과');
  return `${base}${sniffed || MIME_EXT[mime] || '.bin'}`;
}

