// 시험 도우미: office 파일 내용을 GenOffice 로 읽어 한 줄 JSON 으로(모델 호출 없음)
//   runtime\node.exe integrations/genoffice/tests/read-office.mjs <파일>
// → pptx: { slides: ['쪽1 글', …] } · xlsx: { sheets: { 시트: [[값…]…] } } · pdf: { pages: ['글', …] } · docx: { blocks: ['글', …] }
import path from 'node:path';
import os from 'node:os';
import { GenofficeMcp } from '../runtime.mjs';

const file = path.resolve(process.argv[2]);
const dir = path.dirname(file);
const ext = path.extname(file).toLowerCase();
const m = new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(os.tmpdir(), 'hwpx-read-office') });
try {
  if (ext === '.pptx') {
    const r = await m.call('slides_read', { file, full: true });
    console.log(JSON.stringify({ slides: r.detail.pages.map((p) => p.elements.map((e) => e.text || '').join(' / ')) }));
  } else if (ext === '.xlsx') {
    const r = await m.call('sheet_read', { file });
    const sheets = {};
    for (const s of r.detail.sheets || [r.detail]) sheets[s.name || s.sheet || 'Sheet1'] = s.rows || s.values || s.cells || s;
    console.log(JSON.stringify({ sheets, raw: r.detail }));
  } else if (ext === '.pdf') {
    const r = await m.call('pdf_read', { file });
    console.log(JSON.stringify({ pages: (r.detail.pages || []).map((p) => p.text) }));
  } else {
    const r = await m.call('docs_read', { file });
    console.log(JSON.stringify({ blocks: r.detail.items.map((b) => b.text) }));
  }
} finally { await m.close(); }
