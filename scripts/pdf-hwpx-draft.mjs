// 로컬 PDF 가져오기 경로로 초안 한 개만 만든다. 서버·운영 문서함은 사용하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pdfToHwpx } from '../server/pdf-convert.js';

const [, , input, target] = process.argv;
if (!input || !target) throw new Error('node scripts/pdf-hwpx-draft.mjs <원본.pdf> <새 파일.hwpx>');
const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = path.resolve(root, process.env.HWPX_COWORK_PDF_ENGINE_PKG || 'vendor/rhwp-pdf/pkg');
const wasm = path.join(pkg, 'rhwp_bg.wasm');
// 전용 WASM이 같아도 최종 문단을 만드는 JS가 달라질 수 있다.
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const scripts = ['server/pdf-convert.js', 'server/pdf-convert-worker.js',
  'engine/pdf-flow.js', 'engine/pdf-flow-fragments.js', 'engine/pdf-flow-markers.js',
  'engine/pdf-flow-styles.js', 'engine/pdf-flow-tables.js', 'engine/pdf-flow-ink.js', 'engine/pdf-flow-textart.js',
  'engine/pdf-flow-panels.js'];
const fingerprint = () => ({
  wasm: sha256(wasm),
  scripts: Object.fromEntries(scripts.map(file => [file, sha256(path.join(root, file))])),
});
const before = fingerprint();
const { bytes, ...details } = await pdfToHwpx(fs.readFileSync(input), { layout: 'editable' });
if (JSON.stringify(before) !== JSON.stringify(fingerprint())) throw new Error('변환 중 PDF 엔진이 바뀌었습니다.');
fs.writeFileSync(target, bytes, { flag: 'wx' });
console.log(JSON.stringify({ ...details, pkg, ...before }));
