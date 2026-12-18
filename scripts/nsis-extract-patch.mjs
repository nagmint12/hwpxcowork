// electron-builder 의 NSIS 압축 풀기 틀(extractAppPackage.nsh)에 우리 매크로 한 줄을 넣는다(2026-12-18).
//
// electron-builder 는 앱 7z 묶음을 임시 폴더($PLUGINSDIR\7z-out)에 푼 뒤 설치 폴더로 다시 복사한다(CopyFiles /SILENT —
// 진행 표시 없음). 파일이 1만 개가 넘으면 백신이 두 번 검사해 '막대가 두 번 찬 뒤 10분 멈춤'이 됐다(사용자 보고).
// 이 한 줄은 deploy/installer/update.nsh 의 coworkExtract7z 를 부른다 — 설치 폴더가 비어 있으면 그 자리에 바로 풀고
// (퍼센트 표시) 남은 복사를 건너뛰며, 비어 있지 않으면 electron-builder 의 원래 길로 간다.
//
// 찾을 글이 정확히 한 번 없으면 멈춘다(electron-builder 판이 바뀌면 틀을 다시 보고 맞춘다). 이미 넣었으면 그대로 둔다.
//   node scripts/nsis-extract-patch.mjs <패키징 도구 폴더>      (package-windows-desktop.mjs 가 부른다)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const MARK = '!insertmacro coworkExtract7z "${FILE}" ; [hwpx-cowork]';
const ANCHOR = /^!macro extractUsing7za FILE(\r?\n)(  Push \$OUTDIR\r?\n)/m;

// 틀 글을 받아 고친 글을 돌려준다(순수 — 시험용).
export function patchExtractTemplate(text) {
  if (text.includes(MARK)) return { text, changed: false };
  const hits = text.match(new RegExp(ANCHOR.source, 'gm')) || [];
  if (hits.length !== 1) throw new Error(`extractAppPackage.nsh 에서 'extractUsing7za' 시작을 ${hits.length}번 찾았습니다(정확히 1번이어야 합니다) — electron-builder 판이 바뀌었으면 틀을 다시 보고 맞추세요.`);
  const out = text.replace(ANCHOR, (_, eol, push) => `!macro extractUsing7za FILE${eol}  ${MARK} extract straight into the installation folder (scripts/nsis-extract-patch.mjs)${eol}${push}`);
  return { text: out, changed: true };
}

// 패키징 도구 폴더 안 app-builder-lib 의 틀 파일 자리
export function extractTemplatePath(toolsDir) {
  const req = createRequire(path.join(path.resolve(toolsDir), 'package.json'));
  const lib = path.dirname(req.resolve('app-builder-lib/package.json'));
  return path.join(lib, 'templates/nsis/include/extractAppPackage.nsh');
}

export function patchExtractTemplateFile(toolsDir) {
  const file = extractTemplatePath(toolsDir);
  const before = fs.readFileSync(file, 'utf8');
  const { text, changed } = patchExtractTemplate(before);
  if (changed) fs.writeFileSync(file, text);
  return { file, changed };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const dir = process.argv[2];
  if (!dir || process.argv.length > 3) { console.error('사용법: node scripts/nsis-extract-patch.mjs <패키징 도구 폴더>'); process.exit(2); }
  const r = patchExtractTemplateFile(dir);
  console.log(r.changed ? `고침: ${r.file}` : `이미 고쳐져 있음: ${r.file}`);
}
