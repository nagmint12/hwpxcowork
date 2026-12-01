// 시험용 합성 문서(실문서 아님): PPTX(GenOffice create) · PDF(pdf-lib) · XLSX(GenOffice create) → 지정 폴더
//   runtime\node.exe integrations/genoffice/tests/make-samples.mjs <폴더>
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenofficeMcp } from '../runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GO = path.resolve(HERE, '..', '..', '..', 'vendor', 'genoffice');
const out = path.resolve(process.argv[2] || '.');
await fs.mkdir(out, { recursive: true });
const mcp = new GenofficeMcp({ cwd: out, roots: [out], home: path.join(out, '.g') });
try {
  await mcp.call('create_pptx', {
    out: path.join(out, 'sample.pptx'), force: true,
    ops: [
      { op: 'addElement', target: { slide: 0 }, kind: 'textbox', offset: { x: '1in', y: '1in', cx: '8in', cy: '1in' }, paragraphs: [{ runs: [{ text: '분기 보고', bold: true, fontSize: 32 }] }] },
      { op: 'addBlankSlide', target: { slide: 0 } },
      { op: 'addElement', target: { slide: 1 }, kind: 'textbox', offset: { x: '1in', y: '1in', cx: '8in', cy: '2in' }, paragraphs: [{ runs: [{ text: '매출이 늘었습니다.' }] }] },
    ],
  });
  try {
    await mcp.call('create_xlsx', { out: path.join(out, 'sample.xlsx'), force: true, data: { sheets: [{ name: '매출', rows: [['지역', '1분기', '2분기'], ['서울', 120, 150], ['부산', 80, 95], ['합계', '=SUM(B2:B3)', '=SUM(C2:C3)']] }] } });
  } catch (e) { console.error('xlsx 만들기 실패(사이드카 없음?):', e.message); }
} finally { await mcp.close(); }
const require = createRequire(path.join(GO, 'package.json'));
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const pdf = await PDFDocument.create();
const font = await pdf.embedFont(StandardFonts.Helvetica);
for (const [i, t] of ['Quarterly review', 'Revenue grew 12 percent'].entries()) {
  const page = pdf.addPage([595, 842]);
  page.drawText(t, { x: 72, y: 760, size: 24, font, color: rgb(0.1, 0.1, 0.1) });
  page.drawText(`Page ${i + 1}`, { x: 72, y: 720, size: 12, font });
}
await fs.writeFile(path.join(out, 'sample.pdf'), await pdf.save());
console.log((await fs.readdir(out)).filter((f) => !f.startsWith('.')).join(' '));
