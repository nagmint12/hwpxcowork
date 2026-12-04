// [hwpx-cowork] 2026-12-04 그림 목록 보기 read(view='images') — 사용자 지시('1쪽·6쪽 보도자료처럼 길이가 달라도, 마지막에 로고 그림이 들어가는 문서의 로고를 정확히 학습').
// 기관 서식 학습 AI 는 글 보기로 예시를 읽어 그림이 무엇인지 볼 수 없었다 → 고정 로고까지 '회차 그림'으로 빼고 skill 에 그림을 하나도 저장하지 않았다
// (실측 artifacts/agency-skill-macro-20261203/private/round5 — 문체부·교육부 끝 로고 띠 1×3 표). 이 보기는 판단 재료만 준다(고르는 것은 AI):
//   ① 그림마다 주소(skill images.from 꼴)·자리(본문 몇째 문단·어느 표 몇 행 몇 칸)·크기(mm)
//   ② 모양 지문(16×16 으로 줄인 회색조) — 같은 로고도 예시마다 파일 바이트가 다르다(다시 저장·다른 압축) → 바이트가 아니라 모양으로 견준다.
//      견주기 = 두 회색조의 상관(피어슨). 처음 쓴 9×8 dHash 는 글씨가 가는 작은 로고(공공누리 표시)에서 같은 그림을 16/64 비트 다르게 봐 놓쳤다
//   ③ 이 문서의 다른 HWPX 첨부(같은 서식의 다른 회차 예시)와 대조 — 문서 길이가 달라도(1쪽·6쪽) 모양·크기로 같은 그림을 찾는다(자리 번호로 찾지 않는다)
//   ④ 그림 모음 PNG 한 장(번호 붙은 작은 그림) — AI 가 로고인지 사진인지 직접 본다
// 그림 풀기·줄이기는 resvg(WASM)로, 따로 스레드에서(server/mcp2/preview.js 와 같은 틀). BMP 는 PNG 로 바꿔 넣는다(resvg 는 BMP 를 못 읽는다).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const WORKER_KIND = 'hwpx-picture-prints';
const require = createRequire(import.meta.url);
const MAX_PICTURES = 60;        // 한 문서에서 볼 그림 수
const MAX_SHEET = 30;           // 그림 모음에 넣을 수
const SAME_CORR = 0.85;         // 16×16 회색조 상관이 이 값 이상이고
const SAME_ASPECT = 0.2;        // 가로세로 비가 20% 안이면 '모양 같음'

let resvgModule = null;
async function resvgWasm() {
  resvgModule ??= WebAssembly.compile(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
  try { return await resvgModule; } catch (e) { resvgModule = null; throw e; }
}

// ── 그림 바이트 → resvg 가 읽는 꼴 ──
const sniff = (b) => {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b.length > 6 && b.slice(0, 3).toString('latin1') === 'GIF') return 'image/gif';
  if (b.length > 54 && b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  return null;
};
/** 압축 없는 24·32비트 BMP → RGBA 배열(아니면 null) */
function decodeBmp(b) {
  const off = b.readUInt32LE(10); const hdr = b.readUInt32LE(14);
  const w = b.readInt32LE(18); const hRaw = b.readInt32LE(22); const bpp = b.readUInt16LE(28); const comp = hdr >= 40 ? b.readUInt32LE(30) : 0;
  if (!(w > 0 && w <= 8000 && hRaw !== 0 && Math.abs(hRaw) <= 8000) || ![24, 32].includes(bpp) || ![0, 3].includes(comp)) return null;
  const h = Math.abs(hRaw); const stride = Math.ceil((w * bpp) / 32) * 4; const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const row = off + (hRaw > 0 ? h - 1 - y : y) * stride;
    for (let x = 0; x < w; x++) {
      const s = row + x * (bpp / 8); const d = (y * w + x) * 4;
      if (s + 2 >= b.length) return null;
      rgba[d] = b[s + 2]; rgba[d + 1] = b[s + 1]; rgba[d + 2] = b[s]; rgba[d + 3] = 255;
    }
  }
  return { w, h, rgba };
}
const crcTable = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc32 = (buf) => { let c = -1; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
export function pngFromRgba({ w, h, rgba }) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
/** 그림 바이트 → { mime, bytes } (resvg 가 읽는 PNG·JPEG·GIF) | null */
export function drawable(bytes) {
  const b = Buffer.from(bytes); const mime = sniff(b);
  if (mime === 'image/bmp') { const d = decodeBmp(b); return d ? { mime: 'image/png', bytes: pngFromRgba(d) } : null; }
  return mime ? { mime, bytes: b } : null;
}

/** 두 모양 지문(16×16 회색조 — 16진 512자) 사이 상관(−1~1). 둘 다 거의 한 색이면 평균 밝기 차로(같으면 1) */
export function similarity(a, b) {
  if (!a || !b || a.length !== b.length) return -1;
  const x = Buffer.from(a, 'hex'); const y = Buffer.from(b, 'hex'); const n = x.length;
  let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += x[i]; my += y[i]; } mx /= n; my /= n;
  let sxy = 0, sxx = 0, syy = 0; for (let i = 0; i < n; i++) { const dx = x[i] - mx, dy = y[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  const flat = 4 * 4 * n;   // 표준편차 4 아래 = 거의 한 색
  if (sxx < flat || syy < flat) return sxx < flat && syy < flat && Math.abs(mx - my) < 12 ? 1 : 0;
  return sxy / Math.sqrt(sxx * syy);
}

/**
 * 그림들의 모양 지문 + (sheet 면) 번호 붙은 그림 모음 PNG — 따로 스레드에서. items = [{ bytes }], sheet = [{ index, label }]
 * → { hashes: [hex|null], png: Buffer|null, width, height }
 */
export async function pictureprints(items, { sheet = null, timeoutMs = 60000 } = {}) {
  const resvg = await resvgWasm();
  const prepared = items.map((it) => drawable(it.bytes));
  let fonts = [];
  if (sheet?.length) { try { const { previewFonts } = await import('./preview.js'); fonts = (await previewFonts(null)).slice(0, 2); } catch { fonts = []; } }
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), { workerData: { kind: WORKER_KIND, resvg, items: prepared.map((p) => (p ? { mime: p.mime, bytes: p.bytes } : null)), sheet, fonts }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    } catch (e) { reject(Object.assign(new Error(`그림을 풀 수 없습니다: ${e.message}`), { code: 'PREVIEW_UNAVAILABLE' })); return; }
    let done = false;
    const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); worker.terminate().catch(() => {}); fn(); };
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error(`그림 지문을 ${Math.round(timeoutMs / 1000)}초 안에 만들지 못했습니다`), { code: 'PREVIEW_TIMEOUT' }))), timeoutMs);
    worker.once('message', (m) => finish(() => (m?.ok ? resolve({ hashes: m.hashes, png: m.png ? Buffer.from(m.png) : null, width: m.width, height: m.height }) : reject(Object.assign(new Error(m?.message || '그림 지문을 만들지 못했습니다'), { code: 'PREVIEW_FAILED' })))));
    worker.once('error', (e) => finish(() => reject(Object.assign(new Error(`그림 지문을 만들지 못했습니다: ${e.message}`), { code: 'PREVIEW_FAILED' }))));
    worker.once('exit', (code) => finish(() => reject(Object.assign(new Error(`그림 지문 만들기가 끝나지 못했습니다(코드 ${code})`), { code: 'PREVIEW_FAILED' }))));
  });
}

// ── 문서의 그림 목록(자리·크기) ──
const MM = (hu) => Math.round((hu * 25.4) / 720) / 10;
/**
 * doc → [{ addr(skill images.from 꼴 — 문단 안 둘째부터 '#n'), ref, n, mm:[w,h], where, body:{ index, total }, table?, bytes }]
 * where 예: '본문 1/26째 문단(첫 문단)' · '표 s0/p25#t1(1×3) 0행 2칸 — 본문 26/26째 문단(끝 문단)'
 */
export function pictureList(doc) {
  const figs = doc.figures().slice(0, MAX_PICTURES);
  const count = new Map(); for (const f of figs) count.set(f.ref, (count.get(f.ref) || 0) + 1);
  let tables = []; try { tables = doc.tables(); } catch { tables = []; }
  const totals = doc.sections.map((s) => s.bodyParas.length);
  const all = totals.reduce((a, b) => a + b, 0);
  const bodyOrdinal = (si, pi) => totals.slice(0, si).reduce((a, b) => a + b, 0) + pi;   // 구역을 이어 센 본문 차례(0부터)
  return figs.map((f) => {
    const m = /^s(\d+)\/p(\d+)/.exec(f.ref);
    const k = m ? bodyOrdinal(Number(m[1]), Number(m[2])) : null;
    const pos = k == null ? '머리말·꼬리말 등(본문 밖)' : `본문 ${k + 1}/${all}째 문단${k === 0 ? '(첫 문단)' : k === all - 1 ? '(끝 문단)' : ''}`;
    const t = f.ref.includes('/n') ? tables.find((x) => x.cells.some((c) => c.refs.includes(f.ref))) : null;
    const cell = t ? t.cells.find((c) => c.refs.includes(f.ref)) : null;
    const where = t ? `표 ${t.key}(${t.rows}×${t.cols}) ${cell.row}행 ${cell.col}칸 — ${pos}` : f.ref.includes('/n') ? `글상자 등 안 — ${pos}` : pos;
    const item = doc.binaryItem(f.binId);
    return { addr: count.get(f.ref) > 1 ? `${f.ref}#${f.n}` : f.ref, ref: f.ref, n: f.n, mm: [MM(f.width), MM(f.height)], where, body: k == null ? null : { index: k, total: all },
      table: t ? { key: t.key, rows: t.rows, cols: t.cols, row: cell.row, col: cell.col } : null, bytes: item?.bytes || null, mime: item?.mime || '' };
  });
}

const aspect = (mm) => (mm[1] > 0 ? mm[0] / mm[1] : 0);
const sameShape = (a, b) => a.hash && b.hash && similarity(a.hash, b.hash) >= SAME_CORR && Math.abs(aspect(a.mm) - aspect(b.mm)) <= SAME_ASPECT * Math.max(aspect(a.mm), aspect(b.mm), 0.01);

/**
 * 대상 문서와 견줄 문서들의 그림 목록·모양 지문·대조 → { lines(글), png(그림 모음) }.
 * target = { label, doc }, others = [{ label, doc }]
 */
export async function compareImages(target, others, { sheet = true } = {}) {
  const lists = [target, ...others].map((d) => ({ ...d, pics: pictureList(d.doc) }));
  const flat = lists.flatMap((l, li) => l.pics.map((p, pi) => ({ li, pi, p })));
  const sheetItems = sheet ? lists[0].pics.slice(0, MAX_SHEET).map((p, i) => ({ index: i, label: String(i + 1) })) : null;
  let prints = { hashes: flat.map(() => null), png: null };
  try { prints = await pictureprints(flat.map((x) => ({ bytes: x.p.bytes || Buffer.alloc(0) })), { sheet: sheetItems }); }
  catch (e) { prints.error = e.message; }
  flat.forEach((x, k) => { x.p.hash = prints.hashes[k] || null; });
  const tp = lists[0].pics;
  const lines = [`${lists[0].label}의 그림 ${tp.length}개${tp.length >= MAX_PICTURES ? `(앞 ${MAX_PICTURES}개만)` : ''}${others.length ? ` — ${others.map((o) => o.label).join('·')}와 모양·크기로 대조(파일 바이트가 아니라 16×16 으로 줄인 모양 — 같은 로고도 문서마다 파일이 다르다)` : ''}`];
  if (prints.error) lines.push(`(모양 지문을 만들지 못해 대조는 크기로만 못 한다: ${prints.error})`);
  const everywhere = []; const onlyHere = [];
  tp.forEach((p, i) => {
    const hits = lists.slice(1).map((l) => {
      let best = null;
      for (const q of l.pics) if (sameShape(p, q)) { const d = -similarity(p.hash, q.hash); if (!best || d < best.d) best = { q, d }; }
      return best ? `${l.label} ${best.q.addr}(${best.q.where}, ${best.q.mm[0]}×${best.q.mm[1]}mm)` : null;
    });
    const found = hits.filter(Boolean);
    if (others.length && found.length === others.length) everywhere.push(i + 1); else if (others.length && !found.length) onlyHere.push(i + 1);
    lines.push(`[${i + 1}] ${p.addr} · ${p.where} · ${p.mm[0]}×${p.mm[1]}mm${p.hash ? '' : ' · 모양 지문 없음(그림 형식)'}${others.length ? ` · ${found.length ? '같은 모양: ' + found.join(' / ') : '다른 예시에 같은 모양 없음'}` : ''}`);
  });
  if (others.length) {
    if (everywhere.length) {
      // 모든 예시에 든 그림이 든 표 — 고정 로고 띠 후보
      const byTable = new Map();
      for (const no of everywhere) { const p = tp[no - 1]; if (p.table) { const k = p.table.key; if (!byTable.has(k)) byTable.set(k, { p, nos: [] }); byTable.get(k).nos.push(no); } }
      lines.push(`모든 예시에 같은 모양으로 든 그림: [${everywhere.join('][')}] — 회차가 바뀌어도 늘 들어가는 고정 그림(기관 로고·상징·띠)일 가능성이 높다(그림 모음에서 확인).`);
      for (const [key, { p, nos }] of byTable) lines.push(`· 표 ${key}(${p.table.rows}×${p.table.cols}) — 고정 그림 [${nos.join('][')}]이 든 표, ${p.where.replace(/^.* — /, '')}. 표째 저장하면 칸 그림도 함께 간다: tables:[{name, from:'${key}'}](고정 꼴) 또는 그 문단 범위를 skeletons 로.`);
    }
    if (onlyHere.length) lines.push(`이 문서에만 든 그림: [${onlyHere.join('][')}] — 그 회차의 사진·배너일 수 있다(그림 모음에서 확인 — 고정 그림이 아니면 skill 에 저장하지 않는다).`);
  }
  lines.push("표 밖 고정 그림은 images:[{name, from:'<주소>'}](skill_save·skill_update). 저장한 그림·표의 자리(예: 본문 끝 담당 부서 표 뒤 — 문서 길이와 무관)를 SKILL.md 에 적는다.");
  return { lines, png: prints.png, width: prints.width, height: prints.height };
}

/**
 * service.agentRead(view='images') 몸통 — item = 첨부 aid(그 HWPX), 없으면 이 문서. 견줄 문서 = 이 문서와 다른 HWPX 첨부들(대상 빼고).
 * → { content: [text, image?] }
 */
export async function readImages(service, id, { item = null } = {}) {
  const { ServiceError } = await import('../service.js');
  const { HwpxDoc } = await import('../../engine/doc.js');
  const { containerFromBytesSync, docBytesSync } = await import('../../engine/toc.js');
  const snap = await service._read(id, async () => {
    const { doc, meta } = await service._loadView(id);
    return { bytes: Buffer.from(docBytesSync(doc)), atts: (meta.attachments || []).filter((a) => /\.hwpx$/i.test(a.name || '')).map((a) => ({ aid: a.aid ?? a.id, name: a.name })) };
  });
  const load = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
  const docs = [{ label: '이 문서', key: null, doc: load(snap.bytes) }];
  for (const a of snap.atts.slice(0, 6)) {
    try { const { bytes } = await service.getAttachment(id, a.aid); docs.push({ label: `첨부 ${a.aid}`, key: a.aid, doc: load(bytes) }); } catch { /* HWPX 가 아니면 건너뛴다 */ }
  }
  const target = item == null || item === '' ? docs[0] : docs.find((d) => d.key === String(item));
  if (!target) throw new ServiceError('BAD_ARGS', `view='images' 의 id 는 이 문서의 HWPX 첨부 aid 입니다(read view='attachments'): ${item}`);
  const others = docs.filter((d) => d !== target);
  const out = await compareImages(target, others);
  const content = [{ type: 'text', text: out.lines.join('\n') }];
  if (out.png) content.push({ type: 'text', text: `그림 모음(${out.width}×${out.height}px — 번호 = 위 목록의 [번호])` }, { type: 'image', mimeType: 'image/png', data: out.png.toString('base64') });
  return { content };
}

// ── 작업 스레드 ──
async function runWorker() {
  const { resvg, items, sheet, fonts } = workerData;
  try {
    const R = await import(pathToFileURL(require.resolve('@resvg/resvg-wasm')).href);
    const { initWasm, Resvg } = R.initWasm ? R : R.default;
    await initWasm(resvg);
    const uri = (it) => `data:${it.mime};base64,${Buffer.from(it.bytes).toString('base64')}`;
    const hashes = items.map((it) => {
      if (!it) return null;
      try {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="white"/><image width="16" height="16" preserveAspectRatio="none" href="${uri(it)}"/></svg>`;
        const r = new Resvg(svg, { imageRendering: 0 }); const img = r.render(); const px = img.pixels; img.free(); r.free();
        const g = Buffer.alloc(256); for (let i = 0; i < 256; i++) g[i] = Math.round(0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2]);
        return g.toString('hex');
      } catch { return null; }
    });
    let png = null; let width = 0; let height = 0;
    if (sheet?.length) {
      const cols = Math.min(5, sheet.length); const rows = Math.ceil(sheet.length / cols); const cw = 200; const ch = 150;
      width = cols * cw; height = rows * ch;
      const cells = sheet.map(({ index, label }, k) => {
        const it = items[index]; const x = (k % cols) * cw; const y = Math.floor(k / cols) * ch;
        const pic = it ? `<image x="${x + 8}" y="${y + 26}" width="${cw - 16}" height="${ch - 34}" preserveAspectRatio="xMidYMid meet" href="${uri(it)}"/>` : `<text x="${x + cw / 2}" y="${y + ch / 2}" font-size="14" text-anchor="middle" fill="#888">(그릴 수 없는 형식)</text>`;
        return `<rect x="${x + 2}" y="${y + 2}" width="${cw - 4}" height="${ch - 4}" fill="#fff" stroke="#bbb"/><text x="${x + 8}" y="${y + 20}" font-size="16" font-weight="bold" fill="#c00">[${label}]</text>${pic}`;
      }).join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#f4f4f4"/>${cells}</svg>`;
      const fontBuffers = []; for (const f of fonts || []) { try { fontBuffers.push(new Uint8Array(fs.readFileSync(f))); } catch { /* 없으면 숫자 없이 */ } }
      const r = new Resvg(svg, { font: { fontBuffers, defaultFontSize: 16 }, background: 'white' });
      const img = r.render(); png = img.asPng(); img.free(); r.free();
    }
    parentPort.postMessage({ ok: true, hashes, png, width, height });
  } catch (e) {
    parentPort.postMessage({ ok: false, message: String(e?.message || e).slice(0, 300) });
  }
}

if (!isMainThread && workerData?.kind === WORKER_KIND) await runWorker();
