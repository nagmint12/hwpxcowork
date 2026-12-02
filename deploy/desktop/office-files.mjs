import path from 'node:path';
import { createHash } from 'node:crypto';
import { open, realpath } from 'node:fs/promises';

// Matches the request body limit of the existing HWPX upload route.
const maxHwpxBytes = 300 * 1024 * 1024;
// 2026-12-02: DOCX·PPTX·XLSX·PDF·Markdown·HTML(server/office.js OFFICE_EXTS)와 HWP 도 받는다 — 앱의 [파일 열기]·연결 프로그램·
// 두 번째 실행이 HWPX 만 받아 office 문서를 열 길이 없었다. 실제로 열 수 있는지(서버가 office·HWP 를 켰는지)는 편집기 importFiles 가 정한다.
const maxOfficeBytes = 100 * 1024 * 1024;   // server/routes/office.js 올리기 한도
export const OPENABLE_EXTENSIONS = ['hwpx', 'hwp', 'docx', 'pptx', 'xlsx', 'pdf', 'md', 'markdown', 'html', 'htm'];
const isHwpx = value => typeof value === 'string' && /\.hwpx?$/i.test(value);
export const isOpenable = value => typeof value === 'string' && OPENABLE_EXTENSIONS.includes(path.extname(value).slice(1).toLowerCase());

export function officeFileArguments(args, workingDirectory) {
  const paths = [];
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (['--mode', '--verification-profile', '--user-data-dir'].includes(value)) { index++; continue; }
    if (!value.startsWith('-') && isOpenable(value)) paths.push(path.resolve(workingDirectory, value));
  }
  return paths;
}

export async function openOfficeFile(filePath) {
  if (!path.isAbsolute(filePath) || !isOpenable(filePath)) throw Error('HWPX·Word·PowerPoint·Excel·PDF·Markdown·HTML 파일을 선택해 주세요.');
  const limit = isHwpx(filePath) ? maxHwpxBytes : maxOfficeBytes;
  const canonical = await realpath(filePath);
  const handle = await open(canonical, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size === 0) throw Error('내용이 있는 파일을 선택해 주세요.');
    if (info.size > limit) throw Error(`${limit / 1024 / 1024} MB 이하인 파일을 선택해 주세요.`);
    const source = createHash('sha256').update(canonical).digest('hex');
    return {
      name: path.basename(filePath), source, size: info.size,
      stream: () => handle.createReadStream({ start: 0, end: info.size - 1, highWaterMark: 1024 * 1024, autoClose: false }),
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
