// [hwpx-cowork] 2026-12-29 PDF → PPTX 를 손으로 돌려 보기(우리 엔진 engine/pdf2/pptx.js).
// 쓰는 법: node scripts/pdf2pptx.mjs <입력.pdf> <출력.pptx> [--pages 0,1,2] [--ocr auto|paddle] [--engine <engine/pdf2 사본 폴더>]
// 운영 서버·문서함은 건드리지 않는다(파일만 읽고 쓴다).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf('--' + name); return i >= 0 ? args.splice(i, 2)[1] : null; };
const pages = flag('pages'), engine = flag('engine'), ocr = flag('ocr');
const [input, output] = args;
if (!input || !output) { console.error('쓰는 법: node scripts/pdf2pptx.mjs <입력.pdf> <출력.pptx> [--pages 0,1] [--engine <폴더>]'); process.exit(2); }
const dir = engine ? path.resolve(engine) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'engine', 'pdf2');
const { pdfToPptx } = await import(pathToFileURL(path.join(dir, 'pptx.js')).href);
const { bytes, stats } = await pdfToPptx(new Uint8Array(fs.readFileSync(input)), { ...(pages ? { pages: pages.split(',').map(Number) } : {}), ...(ocr ? { ocr } : {}) });
fs.writeFileSync(output, bytes);
console.log(JSON.stringify({ out: output, size: bytes.length, ...stats }));
