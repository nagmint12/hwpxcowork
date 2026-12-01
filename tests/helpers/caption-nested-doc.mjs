// 시험 받침(2026-11-27 — docs/MCP_REDESIGN_2026-11-16.md §23): 캡션이 있는 표 안의 표 안의 표 안의 표(4단).
//   A s0/p1#t0             2×1 「표 A 계획」 캡션 아래(BOTTOM)  — r1c0 안에 B
//     B s0/p1/n2#t0        2×1 「표 B 일정」 캡션 위(TOP)       — r1c0 안에 C
//       C s0/p1/n2/n2#t0   2×1 「표 C 장소」 캡션 위(TOP)       — r1c0 안에 D
//         D s0/p1/n2/n2/n2#t0 2×2 「표 D 비용」 캡션 위(TOP)
// 표·캡션은 엔진의 본문 표 넣기(insertTableAfter — 표준 캡션 '[표 N] 제목')로 만들고, 칸 안에는 표 XML 을 그대로 옮겨 넣는다(칸 안쪽 폭 − 2mm 에 맞춤).
// 캡션 글의 변경 추적 표식은 모두 수락해 둔다. 글은 모두 지어낸 것이다
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../../engine/doc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const CAP_NESTED = { A: 's0/p1#t0', B: 's0/p1/n2#t0', C: 's0/p1/n2/n2#t0', D: 's0/p1/n2/n2/n2#t0' };

const blank = () => HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const tblXml = (doc) => { const x = doc.sections[0].xml; return x.slice(x.indexOf('<hp:tbl '), x.lastIndexOf('</hp:tbl>') + '</hp:tbl>'.length); };

async function captioned(rows, caption, side) {
  const doc = await blank();
  doc.insertTableAfter(0, 0, { headerRows: 1, rows, caption }, { author: '시험' });
  doc.acceptAll();
  const s = doc.sections[0];
  if (side !== 'TOP') s.load(s.xml.replace(/<hp:caption side="TOP"/, `<hp:caption side="${side}"`));
  return doc;
}

/** 표 key 의 (row, col) 칸 첫 문단을 inner 표만 든 문단으로 바꾼다(칸 안쪽 폭 − 2mm 에 맞춰 열 폭을 비율대로) */
function putTableInCell(doc, key, row, col, innerXml) {
  const cell = doc.tables().find((t) => t.key === key).cells.find((c) => c.row === row && c.col === col);
  const r = doc.resolve(cell.refs[0]);
  const x = r.sec.xml.slice(r.p.start, r.p.end);
  const head = /^<hp:p\b[^>]*>/.exec(x)[0]; const char = (/charPrIDRef="(\d+)"/.exec(x) || [])[1] || '0';
  const tc = r.sec.xml.lastIndexOf('<hp:tc ', r.p.start); const tail = r.sec.xml.slice(tc, r.sec.xml.indexOf('</hp:tc>', tc));
  const inner = /<hp:cellMargin left="(\d+)" right="(\d+)"/.exec(tail);
  const w = Number(/<hp:cellSz width="(\d+)"/.exec(tail)[1]) - (inner ? Number(inner[1]) + Number(inner[2]) : 1020) - 566;
  const k = w / Number(/<hp:sz width="(\d+)"/.exec(innerXml)[1]);
  const fitted = innerXml.replace(/<hp:sz width="\d+"/, `<hp:sz width="${Math.round(w)}"`)
    .replace(/(<hp:caption\b[^>]*\blastWidth=")\d+"/, `$1${Math.round(w)}"`)
    .replace(/<hp:outMargin left="\d+" right="\d+" top="\d+" bottom="\d+"\/>/, '<hp:outMargin left="283" right="283" top="283" bottom="283"/>')
    .replace(/<hp:cellSz width="(\d+)"/g, (m, v) => `<hp:cellSz width="${Math.max(600, Math.round(Number(v) * k))}"`)
    .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
  r.sec.load(r.sec.xml.slice(0, r.p.start) + `${head}<hp:run charPrIDRef="${char}">${fitted}<hp:t/></hp:run></hp:p>` + r.sec.xml.slice(r.p.end));
}

/**
 * → HwpxDoc: 본문 그림 「그림 갑 본문」(본문 폭 150mm, 캡션 아래) + 표 「표 칸 그림」(2×1) 의 r1c0 칸 안 그림 「그림 을 칸 안」(칸 안쪽 폭 − 2mm, 캡션 아래).
 * 그림·캡션은 엔진 그림 넣기(insertPictureAfter — 표준 '[그림 N] 제목' 아래 캡션)로 만들고 칸 안에는 그 그림 문단 XML 을 옮겨 넣는다. png = 그림 파일 바이트
 */
export async function captionFigureDoc(png) {
  const doc = await blank();
  doc.insertPictureAfter(0, 0, { data: png, caption: '그림 갑 본문', widthMm: 150 }, { author: '시험' });
  doc.insertTableAfter(0, 1, { headerRows: 1, rows: [['칸 그림'], ['']], caption: '표 칸 그림' }, { author: '시험' });
  doc.acceptAll();
  const src = await blank();
  src.insertPictureAfter(0, 0, { data: png, caption: '그림 을 칸 안', widthMm: 150 }, { author: '시험' });
  src.acceptAll();
  const x = src.sections[0].xml; const p0 = x.lastIndexOf('<hp:p ', x.indexOf('<hp:pic ')); const pXml = x.slice(p0, x.indexOf('</hp:p>', x.indexOf('</hp:pic>')) + 7);
  // 그림 파일은 본문 그림과 같은 파일(같은 바이트)을 쓴다 — 옮긴 그림의 binaryItemIDRef 를 본문 그림 것으로
  const bin = /binaryItemIDRef="([^"]+)"/.exec(doc.sections[0].xml)[1];
  const key = doc.tables()[0].key;
  const cell = doc.tables()[0].cells.find((c) => c.row === 1 && c.col === 0);
  const r = doc.resolve(cell.refs[0]);
  const tc = r.sec.xml.lastIndexOf('<hp:tc ', r.p.start); const tail = r.sec.xml.slice(tc, r.sec.xml.indexOf('</hp:tc>', tc));
  const inner = /<hp:cellMargin left="(\d+)" right="(\d+)"/.exec(tail);
  const w = Number(/<hp:cellSz width="(\d+)"/.exec(tail)[1]) - (inner ? Number(inner[1]) + Number(inner[2]) : 1020) - 566;
  const cw = Number(/<hp:curSz width="(\d+)" height="(\d+)"/.exec(pXml)[1]); const ch = Number(/<hp:curSz width="(\d+)" height="(\d+)"/.exec(pXml)[2]);
  const h = Math.round((ch * w) / cw);
  const fitted = pXml.replace(/binaryItemIDRef="[^"]+"/, `binaryItemIDRef="${bin}"`).replace(/<hp:curSz width="\d+" height="\d+"\/>/, `<hp:curSz width="${w}" height="${h}"/>`)
    .replace(/<hp:sz width="\d+"([^>]*)height="\d+"/, `<hp:sz width="${w}"$1height="${h}"`).replace(/(<hp:caption\b[^>]*\blastWidth=")\d+"/, `$1${w}"`)
    .replace(/<hp:outMargin left="\d+"/, '<hp:outMargin left="0"').replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
  r.sec.load(r.sec.xml.slice(0, r.p.start) + fitted + r.sec.xml.slice(r.p.end));
  return { doc, table: key };
}

/** → HwpxDoc(위 그림 — A 아래, B·C·D 위 캡션). 바깥 표부터 넣는다(넣는 표 XML 에 칸 안 표가 없어야 열 폭 맞춤이 그 표 것만 고친다) */
export async function captionNestedDoc() {
  const a = await captioned([['계획'], ['']], '표 A 계획', 'BOTTOM');
  putTableInCell(a, CAP_NESTED.A, 1, 0, tblXml(await captioned([['일정'], ['']], '표 B 일정', 'TOP')));
  putTableInCell(a, CAP_NESTED.B, 1, 0, tblXml(await captioned([['장소'], ['']], '표 C 장소', 'TOP')));
  putTableInCell(a, CAP_NESTED.C, 1, 0, tblXml(await captioned([['항목', '금액'], ['다과', '120,000원']], '표 D 비용', 'TOP')));
  let n = 1910000001;
  for (const s of a.sections) s.load(s.xml.replace(/(<hp:tbl\b[^>]*?\sid=")\d+(")/g, (m, x, y) => `${x}${n++}${y}`));
  return a;
}
