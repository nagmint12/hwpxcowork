// [hwpx-cowork] PDF → HWPX 변환 엔진의 한국어 글자 대응표(cMap)를 engine/pdf2/cmaps.js 로 만든다(생성물은 손으로 고치지 않는다).
//   node scripts/gen-pdf-cmaps.mjs [cmaps 폴더] [결과 파일]
// 유니코드 표(ToUnicode)가 없는 한국어 CID 글꼴(카드뉴스의 제목 글꼴)은 Adobe-Korea1-UCS2 가 있어야 글자를 읽는다. 파일로 두면 설치 앱·Pages 의
// 묶음 목록마다 따로 실어야 해서 JS 모듈(base64)로 둔다 — engine/pdf2/scene.js 가 pdf.js 에 넘긴다.
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const dir = path.resolve(process.argv[2] || path.join(root, 'vendor/genoffice/node_modules/pdfjs-dist/cmaps'));
const out = path.resolve(process.argv[3] || path.join(root, 'engine/pdf2/cmaps.js'));
const names = fs.readdirSync(dir).filter(n => /^(Adobe-Korea1-|KSC|UniKS-).*\.bcmap$/.test(n)).sort();
const license = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8').trim().split(/\r?\n/).map(l => `// ${l}`.trimEnd()).join('\n');
fs.writeFileSync(out, `// 생성물 — scripts/gen-pdf-cmaps.mjs 가 만든다. pdf.js(pdfjs-dist)의 한국어 cMap ${names.length}개(이름 → bcmap base64).\n${license}\n` +
  `export const CMAPS = {\n${names.map(n => `  '${n.replace(/\.bcmap$/, '')}': '${fs.readFileSync(path.join(dir, n)).toString('base64')}',`).join('\n')}\n};\n`);
console.log(`${names.length}개 · ${(fs.statSync(out).size / 1024).toFixed(0)}KB → ${path.relative(root, out)}`);
