#!/usr/bin/env node
// [hwpx-cowork] PDF → HWPX 새 엔진의 빠른 확인 도구 — Rust 빌드·한/글·운영 서버 없이 Node 만으로 돈다(수 초).
//   node scripts/pdf2hwpx-check.mjs <입력.pdf> <결과 폴더> [--pages 1-3] [--png 1,2] [--no-split] [--ocr]
// 하는 일: ① 새 엔진으로 변환 ② 이미 빌드된 편집기 엔진(vendor/rhwp/pkg — 다시 빌드하지 않는다)으로 조판
//          ③ PDF 에서 잰 글 줄마다 조판 결과의 같은 글 줄을 찾아 자리 차이(pt)를 잰다 ④ 고른 쪽을 PNG 로 그린다.
// 결과: <폴더>/out.hwpx · report.json(쪽 수·글 줄 대응·자리 오차·개체 수) · p<쪽>.png(조판 결과 그림)
// 한/글 2022 로 여는 마지막 확인은 scripts/pdf-hwpx-compare.py <pdf> <폴더>/out.hwpx (별도 데스크톱) 로 따로 한다.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
// --engine <폴더>: 운영 엔진(engine/pdf2) 대신 사본 엔진으로 돌린다(운영 파일은 저장 즉시 운영에 쓰이므로 고칠 때는 사본에서)
const engineDir = (() => { const i = process.argv.indexOf('--engine'); return i >= 0 ? process.argv[i + 1] : null; })();
const { pdfToHwpx } = await import(engineDir ? (await import('node:url')).pathToFileURL((await import('node:path')).resolve(engineDir, 'index.js')).href : '../engine/pdf2/index.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const valueOf = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const files = args.filter((a, i) => !a.startsWith('--') && !['--pages', '--png', '--hwpx', '--engine'].includes(args[i - 1]));
if (files.length < 2) { console.error('사용법: node scripts/pdf2hwpx-check.mjs <입력.pdf> <결과 폴더> [--pages 1-3] [--png 1,2] [--no-split]'); process.exit(2); }
const [input, outDir] = files;
const list = spec => { if (!spec) return null; const out = []; for (const part of spec.split(',')) { const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim()); for (let p = Number(m[1]); p <= Number(m[2] || m[1]); p++) out.push(p - 1); } return out; };
fs.mkdirSync(outDir, { recursive: true });

const t0 = Date.now();
const { bytes, stats, model } = await pdfToHwpx(fs.readFileSync(input), { pages: list(valueOf('--pages')), split: args.includes('--no-split') ? false : 'auto', wrap: args.includes('--keep-lines') ? 'keep' : 'auto', ...(args.includes('--ocr') ? { ocr: 'paddle' } : {}) });   // --ocr: PaddleOCR 로 윤곽 글자 읽기(2026-12-21)
fs.writeFileSync(path.join(outDir, 'out.hwpx'), bytes);
const tConvert = Date.now() - t0;

// 편집기 엔진(이미 빌드된 것)으로 조판
const pkg = path.resolve(root, process.env.RHWP_PKG || path.join('vendor', 'rhwp', 'pkg'));
const E = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
globalThis.measureTextWidth ??= (font, text) => String(text).length * 10;
E.initSync({ module: fs.readFileSync(path.join(pkg, 'rhwp_bg.wasm')) });
const t1 = Date.now();
const d = new E.HwpDocument(new Uint8Array(bytes));
const pages = d.pageCount();
const PX = 0.75;          // 엔진 좌표(px, 96dpi) → pt
const norm = s => s.replace(/\s+/g, '');
const report = { input: path.basename(input), convertMs: tConvert, sourcePages: stats.sourcePages, logicalPages: stats.pages, enginePages: pages, stats, pages: [] };
let total = 0, found = 0;
const errs = [];
for (let i = 0; i < model.length; i++) {
  const m = model[i];
  const rec = { page: i + 1, source: m.source + 1, part: m.part, lines: m.lines.length, matched: 0, worst: [] };
  if (i < pages) {
    let runs = [];
    try { runs = JSON.parse(d.getPageTextLayout(i)).runs || []; } catch { runs = []; }
    // 조판 결과의 글 줄: 같은 높이의 run 을 왼쪽부터 잇는다
    const rows = new Map();
    for (const r of runs) { const k = Math.round(r.y); if (!rows.has(k)) rows.set(k, []); rows.get(k).push(r); }
    const engLines = [...rows.values()].map(rs => { rs.sort((a, b) => a.x - b.x); return { x: rs[0].x * PX, y: rs[0].y * PX, h: Math.max(...rs.map(r => r.h)) * PX, text: norm(rs.map(r => r.text).join('')), runs: rs }; });
    for (const l of m.lines) {
      total++;
      const key = norm(l.text).slice(0, 14);
      if (!key) { total--; continue; }
      const x = l.x / 100, top = (l.y - Math.round(0.85 * l.size)) / 100;
      // 같은 글로 시작하는 run 가운데 가장 가까운 것
      let best = null;
      for (const r of runs) {
        const t = norm(r.text);
        if (!t || !(t.startsWith(key.slice(0, Math.min(key.length, t.length))) )) continue;
        const dx = r.x * PX - x, dy = r.y * PX - top;
        const dist = Math.abs(dx) + Math.abs(dy);
        if (!best || dist < best.dist) best = { dx, dy, dist };
      }
      if (best && best.dist < 60) { found++; rec.matched++; errs.push(best); rec.worst.push({ text: l.text.slice(0, 24), dx: +best.dx.toFixed(2), dy: +best.dy.toFixed(2) }); }
      else rec.worst.push({ text: l.text.slice(0, 24), missing: true });
    }
    rec.worst = rec.worst.filter(w => w.missing || Math.abs(w.dx) > 1.5 || Math.abs(w.dy) > 1.5).slice(0, 12);
  }
  report.pages.push(rec);
}
const abs = k => errs.map(e => Math.abs(e[k])).sort((a, b) => a - b);
const pct = (a, f) => (a.length ? +a[Math.min(a.length - 1, Math.floor(f * a.length))].toFixed(2) : null);
report.summary = { pageCountSame: pages === model.length, lines: total, matched: found, coverage: total ? +(found / total * 100).toFixed(1) : null,
  dxMedian: pct(abs('dx'), 0.5), dx95: pct(abs('dx'), 0.95), dyMedian: pct(abs('dy'), 0.5), dy95: pct(abs('dy'), 0.95), within1pt: errs.length ? +(errs.filter(e => Math.abs(e.dx) <= 1 && Math.abs(e.dy) <= 1).length / errs.length * 100).toFixed(1) : null, layoutMs: Date.now() - t1 };

// 쪽 그림
const png = list(valueOf('--png'));
if (png?.length) {
  const { previewFonts } = await import(pathToFileURL(path.join(root, 'server', 'mcp2', 'preview.js')).href);
  const require = createRequire(import.meta.url);
  const R = await import(pathToFileURL(require.resolve('@resvg/resvg-wasm')).href);
  const api = R.initWasm ? R : R.default;
  try { await api.initWasm(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'))); } catch { /* 이미 준비됨 */ }
  const fontBuffers = (await previewFonts(null)).map(f => new Uint8Array(fs.readFileSync(f)));
  for (const p of png) {
    if (p >= pages) continue;
    const r = new api.Resvg(d.renderPageSvg(p), { font: { fontBuffers, defaultFontSize: 16 }, fitTo: { mode: 'width', value: 900 }, background: 'white' });
    const img = r.render();
    fs.writeFileSync(path.join(outDir, `p${p + 1}.png`), img.asPng());
    img.free(); r.free();
  }
}
fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
const s = report.summary;
console.log(`${report.input}: 변환 ${tConvert} ms · 조판 ${s.layoutMs} ms`);
console.log(`  쪽: PDF ${stats.sourcePages} → 논리 쪽 ${model.length} → 조판 ${pages} ${s.pageCountSame ? '(같음)' : '(다름 ⚠)'}`);
console.log(`  글 줄 ${s.lines} 가운데 ${s.matched} 대응(${s.coverage}%) · |dx| 가운데값 ${s.dxMedian}pt·95% ${s.dx95}pt · |dy| 가운데값 ${s.dyMedian}pt·95% ${s.dy95}pt · 1pt 안 ${s.within1pt}%`);
console.log(`  표 ${stats.tables}(칸 ${stats.cells}·대각선 ${stats.diagonals}·빗금 ${stats.hatchCells}) · 그리기 개체 ${stats.shapes} · 그림 ${stats.pictures}(파일 ${stats.bins}) · 글상자 ${stats.textBoxes} · 글맵시 ${stats.textArt} · 바탕쪽 ${stats.master} · 머리말·꼬리말 ${stats.headerItems}`);
const bad = report.pages.filter(p => p.matched < p.lines).slice(0, 8).map(p => `${p.page}쪽 ${p.matched}/${p.lines}`);
if (bad.length) console.log('  대응 못 한 줄이 있는 쪽: ' + bad.join(' · '));
