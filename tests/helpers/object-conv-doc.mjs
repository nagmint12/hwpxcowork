// 시험 받침(2026-12-10 — docs/MCP_REDESIGN_2026-11-16.md §39.2 개체 관례): 표 20개 문서. 글은 모두 지어낸 것이다.
// 표마다 [본문 글][표(캡션 '[표 N] 자료 k')][빈 문단 × b] 꼴로 쌓는다 — 다수 18개는 캡션 왼쪽 위·표 뒤 빈 문단 2, 나머지 2개는 캡션 위·빈 문단 0.
// 캡션 자리는 엔진의 표 고치기(caption_position — 옆 캡션은 자리에 맞춰 표 폭을 줄인다)로 바꾸고, 변경 추적 표식은 모두 수락해 둔다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../../engine/doc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const blank = () => HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));

/** → HwpxDoc. spec = [{ side:'LEFT'|'TOP'|…, blanks:n }] (기본: LEFT·2 × 18 + TOP·0 × 2 — 섞어서) */
export async function objectConvDoc(spec = null) {
  const list = spec || Array.from({ length: 20 }, (_, i) => (i === 3 || i === 11 ? { side: 'TOP', blanks: 0 } : { side: 'LEFT', blanks: 2 }));
  const doc = await blank();
  const s = doc.sections[0];
  let at = 0;
  list.forEach((x, k) => {
    doc.insertParagraphAfter(0, at, `본문 문단 ${k + 1} — 가상 자료를 설명한다.`, { author: '시험' }); at++;
    doc.insertTableAfter(0, at, { headerRows: 1, rows: [['구분', '값'], [`항목 ${k + 1}`, String(10 + k)]], caption: `자료 ${k + 1}` }, { author: '시험' }); at++;
    for (let b = 0; b < x.blanks; b++) { doc.insertParagraphAfter(0, at, '', { author: '시험' }); at++; }
  });
  doc.acceptAll();
  // 캡션 자리
  const keys = doc.tables().map((t) => t.key);
  list.forEach((x, k) => { if (x.side !== 'TOP') doc.editTable(keys[k], [{ op: 'table', caption_position: x.side, ...(x.align ? { caption_align: x.align } : {}) }]); });
  void s;
  return doc;
}
