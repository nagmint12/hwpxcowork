#!/usr/bin/env node
// [hwpx-cowork] PDF → HWPX 새 엔진(engine/pdf2) 실행기 — Rust 빌드 없이 Node 만으로 돈다.
//   node scripts/pdf2hwpx.mjs <입력.pdf> [출력.hwpx] [--pages 1-3,7] [--no-split] [--json]
// 운영 서버·문서함을 쓰지 않는다(파일 하나를 읽어 파일 하나를 쓴다).
import fs from 'node:fs';
import path from 'node:path';
// --engine <폴더>: 운영 엔진(engine/pdf2) 대신 사본 엔진으로 돌린다(운영 파일은 저장 즉시 운영에 쓰이므로 고칠 때는 사본에서)
const engineDir = (() => { const i = process.argv.indexOf('--engine'); return i >= 0 ? process.argv[i + 1] : null; })();
const { pdfToHwpx } = await import(engineDir ? (await import('node:url')).pathToFileURL((await import('node:path')).resolve(engineDir, 'index.js')).href : '../engine/pdf2/index.js');

const args = process.argv.slice(2);
const flags = new Set(args.filter(a => a.startsWith('--')));
const valueOf = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--pages' && args[i - 1] !== '--engine');
if (!files.length) {
  console.error('사용법: node scripts/pdf2hwpx.mjs <입력.pdf> [출력.hwpx] [--pages 1-3,7] [--no-split] [--json]');
  process.exit(2);
}
const input = files[0];
const output = files[1] || input.replace(/\.pdf$/i, '') + '.pdf2.hwpx';
let pages = null;
const spec = valueOf('--pages');
if (spec) {
  pages = [];
  for (const part of spec.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) { console.error('--pages 꼴: 1-3,7'); process.exit(2); }
    for (let p = Number(m[1]); p <= Number(m[2] || m[1]); p++) pages.push(p - 1);
  }
}
const t0 = Date.now();
const { bytes, stats } = await pdfToHwpx(fs.readFileSync(input), { pages, split: flags.has('--no-split') ? false : 'auto' });
fs.mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
fs.writeFileSync(output, bytes);
if (flags.has('--json')) console.log(JSON.stringify({ output, bytes: bytes.length, ...stats }));
else {
  console.log(`${path.basename(input)} → ${output}  (${(bytes.length / 1024).toFixed(0)} KB, ${Date.now() - t0} ms)`);
  console.log(`  쪽 ${stats.sourcePages} → ${stats.pages}(펼침쪽 ${stats.spreads} 나눔) · 문단 ${stats.paragraphs} · 표 ${stats.tables}(칸 ${stats.cells}, 대각선 칸 ${stats.diagonals}, 빗금 칸 ${stats.hatchCells})`);
  console.log(`  그리기 개체 ${stats.shapes} · 그림 ${stats.pictures}(파일 ${stats.bins}, 벡터 덩이 그림 ${stats.artImages}) · 글상자 ${stats.textBoxes} · 글맵시 ${stats.textArt} · 바탕쪽 ${stats.master} · 머리말·꼬리말 ${stats.headerItems}`);
  console.log(`  글꼴 ${stats.fonts.join(', ')}${stats.unknownFonts.length ? ` · 이름을 못 푼 글꼴 ${stats.unknownFonts.join(', ')}` : ''}`);
}
