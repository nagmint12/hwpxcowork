// [hwpx-cowork] 2026-12-04 쪽 그림 보기 read(view='preview') — 검토 보기 갈래.
// AI 가 반영된 결과를 '글'이 아니라 실제 쪽 모습으로 보고 고치게 한다(겹친 글머리 '- -'·줄바꿈·빠진 로고·표 모양 — 글 읽기로는 안 보인다).
//   그리기: 편집기와 같은 엔진(rhwp WASM — vendor/rhwp/pkg)으로 문서 HWPX 를 열어 한 쪽을 SVG 로(renderPageSvg) → resvg(WASM)로 PNG.
//   둘 다 따로 스레드(이 파일이 worker 로도 돈다 — workerData.kind 'hwpx-page-preview')에서, 시간 제한을 두고. WASM 모듈은 주 스레드에서 한 번 컴파일해 넘긴다.
//   글꼴: SVG 의 글자는 글자마다 엔진이 잰 자리에 놓인다(줄 나눔·쪽 나눔은 엔진 조판 그대로). 서버 PC 에 그 글꼴이 없으면 대체 글꼴로 모양만 다르게 그린다.
//   대기 제안 반영 모습(status='pending'): 사본에 [모두 반영]과 같은 고르기로 반영해 본 바이트(page-estimate.js _simulateAll)를 그린다 — 문서·meta 는 바뀌지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const WORKER_KIND = 'hwpx-page-preview';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const pkgDir = () => path.resolve(root, process.env.HWPX_COWORK_ENGINE_PKG || path.join('vendor', 'rhwp', 'pkg'));

export const PREVIEW_WIDTH = 1000;
export const PREVIEW_WIDTH_DETAIL = 1600;
const MAX_SIDE = 4000;
const MAX_PNG_BYTES = 4 * 1048576;

/** read(view='guide', id='preview') — 물을 때만 읽는 안내(늘 실리는 도구 설명에는 몇 낱말만) */
export const PREVIEW_GUIDE = [
  "read(view='preview') — 문서의 한 쪽을 편집기 엔진으로 그린 PNG 그림(가로 1000px, detail:true 면 1600px).",
  "· 고르기: id='3'(쪽 번호, 1부터) 또는 at='s0/p12'(그 문단이 시작하는 쪽 — 표 열쇠·칸 주소·'s0/p3/n2' 도 그 본문 문단의 쪽). 둘 다 없으면 1쪽.",
  "· status='pending' = 이 문서의 대기 제안(비교안 제외)을 사본에 반영해 본 모습(문서는 바뀌지 않는다). 없으면 지금 반영된 문서 그대로. 실시간 문서는 AI 제안이 바로 반영되므로 보통 그대로 보면 된다. pending 의 at 은 지금 문서의 주소로 찾는다(넣기·지우기가 앞에 있으면 쪽이 어긋날 수 있다).",
  "· 언제: 마지막 edit 뒤 첫 쪽·표가 든 쪽을 보고 예시·지시와 다른 곳(글머리가 겹친 '- -'·'1. 1.', 이상한 줄바꿈, 빠진 로고·그림, 표 모양·넘침)을 찾아 고친다. 쪽마다 한 번 — 고칠 것이 없으면 다시 보지 않는다.",
  '· 한계: 글자는 엔진이 잰 자리에 그대로 놓인다(줄·쪽 나눔은 편집기와 같다). 서버 PC 에 없는 글꼴은 대체 글꼴로 그려 글자 모양·굵기는 다를 수 있다. 화면의 조판 부호·메모 말풍선·변경 추적 표시는 그리지 않는다.',
  "· 글로 확인할 것(자동 글머리·번호)은 read(view='text') 의 ⟪자동 …⟫ 표지가 더 빠르다.",
].join('\n');

// ── 주 스레드: 모듈 한 번 컴파일 ──
let engineModule = null; let resvgModule = null;
async function modules() {
  engineModule ??= WebAssembly.compile(fs.readFileSync(path.join(pkgDir(), 'rhwp_bg.wasm')));
  resvgModule ??= WebAssembly.compile(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
  try { return [await engineModule, await resvgModule]; }
  catch (e) { engineModule = null; resvgModule = null; throw e; }
}

let cachedFonts = null;
/** 쪽 그림에 쓸 글꼴 파일: 그림 글꼴(고딕 한 벌 — figureFonts) + 명조 하나 + 함초롬돋움(있으면). config.preview.fontFiles 로 바꿀 수 있다 */
export async function previewFonts(cfg) {
  const given = cfg?.preview?.fontFiles;
  if (Array.isArray(given) && given.length) return given.map(String).filter((f) => fs.existsSync(f));
  if (cachedFonts) return cachedFonts;
  const { figureFonts, fontDirs, fontIndex } = await import('../figure-svg.js');
  const index = fontIndex(fontDirs());
  const pick = (names) => names.map((n) => index.get(n)).find(Boolean);
  const serif = pick(['hanbatang.ttf', 'hcrbatang.ttf', 'nanummyeongjo.ttf', 'notoserifkr-regular.otf', 'notoserifkr-regular.ttf', 'batang.ttc']);
  const dotum = pick(['handotum.ttf', 'hcrdotum.ttf']);
  cachedFonts = [...new Set([...figureFonts(cfg), ...(serif ? [serif] : []), ...(dotum ? [dotum] : [])])];
  return cachedFonts;
}

/**
 * HWPX 바이트의 한 쪽 → { png, page(0부터), pages, width, height, fonts(쓴 글꼴 파일 이름) }.
 * page(0부터) 또는 pos({ sec, para — 엔진 문단 번호(물리)}) 하나. 쪽 범위 밖이면 code 'PAGE_RANGE'
 */
export async function renderDocPage(bytes, { page = null, pos = null, widthPx = PREVIEW_WIDTH, cfg = null, timeoutMs = 60000 } = {}) {
  const [engine, resvg] = await modules();
  const fonts = await previewFonts(cfg);
  return new Promise((resolve, reject) => {
    const data = Buffer.from(bytes);
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), { workerData: { kind: WORKER_KIND, bytes: data, page, pos, widthPx, fonts, engine, resvg, pkg: pkgDir() }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    } catch (e) { reject(Object.assign(new Error(`쪽 그림을 그릴 수 없습니다: ${e.message}`), { code: 'PREVIEW_UNAVAILABLE' })); return; }
    let done = false;
    const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); worker.terminate().catch(() => {}); fn(); };
    const timer = setTimeout(() => finish(() => reject(Object.assign(new Error(`쪽 그림을 ${Math.round(timeoutMs / 1000)}초 안에 그리지 못했습니다`), { code: 'PREVIEW_TIMEOUT' }))), timeoutMs);
    worker.once('message', (m) => finish(() => {
      if (!m?.ok) { reject(Object.assign(new Error(m?.message || '쪽 그림을 그리지 못했습니다'), { code: m?.code || 'PREVIEW_FAILED', pages: m?.pages })); return; }
      resolve({ png: Buffer.from(m.png), page: m.page, pages: m.pages, width: m.width, height: m.height, fonts: fonts.map((f) => path.basename(f)) });
    }));
    worker.once('error', (e) => finish(() => reject(Object.assign(new Error(`쪽 그림을 그리지 못했습니다: ${e.message}`), { code: 'PREVIEW_FAILED' }))));
    worker.once('exit', (code) => finish(() => reject(Object.assign(new Error(`쪽 그림 그리기가 끝나지 못했습니다(코드 ${code})`), { code: 'PREVIEW_FAILED' }))));
  });
}

// ── 서비스 쪽: read(view='preview') ──
const ADDR = /^s(\d+)\/p(\d+)/;

/** at(문단·표 열쇠·칸 주소·칸 문단) → { sec, para(엔진 물리 문단 번호), ref } | null */
async function positionOf(doc, at) {
  if (at == null || at === '') return null;
  const one = Array.isArray(at) ? at[0] : at;
  const text = typeof one === 'object' && one ? String(one.table ?? '') : String(one);
  const m = ADDR.exec(text.trim());
  if (!m) return { error: `쪽을 찾을 주소가 올바르지 않습니다: ${text} — 's0/p12' 처럼 문단 주소(표 열쇠·칸 문단도 됨)` };
  const sec = doc.sections[Number(m[1])]; const rec = sec?.bodyParas[Number(m[2])];
  if (!rec) return { error: `문단이 없습니다: s${m[1]}/p${m[2]}` };
  const { physicalParas } = await import('../../engine/toc.js');
  const para = physicalParas(sec).findIndex((x) => x.rec === rec);
  return para < 0 ? { error: `문단의 엔진 자리를 찾지 못했습니다: s${m[1]}/p${m[2]}` } : { sec: sec.index, para, ref: `s${m[1]}/p${m[2]}` };
}

/**
 * service.agentRead(view='preview') 몸통. item = 쪽 번호(1부터), at = 그 쪽을 찾을 주소, status 'pending' = 대기 제안을 반영해 본 모습, detail = 1600px.
 * → { content: [text, image] }
 */
export async function readPreview(service, id, { at = null, item = null, status = null, detail = null } = {}) {
  const { ServiceError } = await import('../service.js');
  const { docBytesSync } = await import('../../engine/toc.js');
  const pending = status === 'pending';
  if (status != null && status !== '' && !pending) throw new ServiceError('BAD_ARGS', "view='preview' 의 status 는 'pending'(대기 제안을 반영해 본 모습)만 받습니다");
  let pageNo = null;
  if (item != null && item !== '') {
    if (!/^\d+$/.test(String(item)) || Number(item) < 1) throw new ServiceError('BAD_ARGS', `view='preview' 의 id 는 쪽 번호(1부터)입니다: ${item}`);
    pageNo = Number(item);
  }
  if (pageNo != null && at != null && at !== '') throw new ServiceError('BAD_ARGS', "view='preview' 는 id(쪽 번호)와 at(문단) 가운데 하나만 줍니다");
  // ① 한 시점의 문서 바이트·meta(문서 대기열 안 — 짧게)
  const snap = await service._read(id, async () => {
    const { doc, meta } = await service._loadView(id);
    const pos = await positionOf(doc, at);
    if (pos?.error) throw new ServiceError('BAD_ARGS', pos.error);
    const open = meta.proposals.filter((p) => p.status === 'pending' && p.gid == null);
    return { bytes: Buffer.from(docBytesSync(doc)), version: meta.version, pos, pendingPids: open.map((p) => p.pid), meta: pending && open.length ? structuredClone(meta) : null, tracked: doc.changes().length };
  });
  // ② 대기 제안을 사본에 반영해 본다(문서·meta 그대로)
  let bytes = snap.bytes; let applied = null; let failed = [];
  if (pending && snap.pendingPids.length) {
    const sim = await service._simulateAll(id, { bytes: snap.bytes, meta: snap.meta, rid: null, pids: snap.pendingPids, steps: null, author: '서버', deadline: Date.now() + 20000 });
    if (sim.abort || !sim.after) throw new ServiceError('PREVIEW_FAILED', `대기 제안을 반영해 보지 못했습니다(${sim.abort || '결과 없음'}) — status 없이 지금 문서를 보세요`);
    bytes = Buffer.from(sim.after); applied = sim.applied; failed = sim.applyFailed || [];
  }
  // ③ 그리기
  let out;
  try {
    out = await renderDocPage(bytes, { page: pageNo != null ? pageNo - 1 : (snap.pos ? null : 0), pos: snap.pos ? { sec: snap.pos.sec, para: snap.pos.para } : null, widthPx: detail ? PREVIEW_WIDTH_DETAIL : PREVIEW_WIDTH, cfg: service.cfg });
  } catch (e) {
    if (e.code === 'PAGE_RANGE') throw new ServiceError('PAGE_RANGE', e.message);
    throw new ServiceError(e.code || 'PREVIEW_FAILED', e.message, e.code === 'PREVIEW_UNAVAILABLE' ? 501 : 500);
  }
  const state = pending
    ? (snap.pendingPids.length ? `대기 제안 ${applied}건을 사본에 반영해 본 모습${failed.length ? ` — 반영 실패 ${failed.length}건(${failed.slice(0, 3).map((f) => f.pid != null ? `#${f.pid}` : `op ${f.op}`).join(', ')})은 빠짐` : ''}` : '대기 제안 없음 — 지금 문서 그대로')
    : `지금 반영된 문서${snap.pendingPids.length ? `(대기 제안 ${snap.pendingPids.length}건은 들지 않음 — 반영해 본 모습은 status='pending')` : ''}`;
  const lines = [
    `쪽 ${out.page + 1}/${out.pages}${snap.pos ? ` · [${snap.pos.ref}] 이 시작하는 쪽` : ''} · 판 ${snap.version} · ${state} · ${out.width}×${out.height}px`,
    `편집기 엔진으로 그린 모습이다(글자 자리·줄 나눔·쪽 나눔은 엔진 조판 그대로). 서버 PC 에 없는 글꼴은 대체 글꼴(${out.fonts.join(', ') || '없음'})로 그려 글자 모양·굵기는 다를 수 있다.${snap.tracked ? ' 처리하지 않은 변경 추적이 있어 지운 글도 보일 수 있다.' : ''}`,
    out.pages > 1 ? `다른 쪽: read(view='preview', id='${out.page + 2 <= out.pages ? out.page + 2 : 1}')` : '',
  ].filter(Boolean);
  return { content: [{ type: 'text', text: lines.join('\n') }, { type: 'image', mimeType: 'image/png', data: out.png.toString('base64') }] };
}

// ── 작업 스레드 ──
async function runWorker() {
  const { bytes, page, pos, widthPx, fonts, engine, resvg, pkg } = workerData;
  let pages = null;
  try {
    globalThis.measureTextWidth ??= (font, text) => String(text).length * 10;   // 조판은 엔진 안 글꼴 폭 표로 잰다(server/toc-engine.js 와 같은 스텁)
    const E = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
    E.initSync({ module: engine });
    const d = new E.HwpDocument(new Uint8Array(bytes));
    let svg; let at;
    try {
      pages = d.pageCount();
      at = page;
      if (pos) {
        const r = JSON.parse(d.getPageOfPosition(pos.sec, pos.para));
        if (!r?.ok) throw Object.assign(new Error('그 문단이 놓인 쪽을 찾지 못했습니다(숨긴 문단일 수 있다)'), { code: 'PAGE_RANGE' });
        at = r.page;
      }
      if (!(Number.isInteger(at) && at >= 0 && at < pages)) throw Object.assign(new Error(`쪽 범위 밖입니다: ${Number.isInteger(at) ? at + 1 : at}쪽 — 이 문서는 ${pages}쪽(1~${pages})`), { code: 'PAGE_RANGE' });
      svg = d.renderPageSvg(at);
    } finally { d.free?.(); }
    const R = await import(pathToFileURL(require.resolve('@resvg/resvg-wasm')).href);
    const { initWasm, Resvg } = R.initWasm ? R : R.default;
    await initWasm(resvg);
    const fontBuffers = [];
    for (const f of fonts) { try { fontBuffers.push(new Uint8Array(fs.readFileSync(f))); } catch { /* 없는 글꼴은 건너뛴다 */ } }
    const probe = new Resvg(svg, { font: { fontBuffers, defaultFontSize: 16 } });
    const w0 = probe.width, h0 = probe.height; probe.free();
    let px = Math.max(200, Math.min(Number(widthPx) || PREVIEW_WIDTH, MAX_SIDE, Math.floor((MAX_SIDE * w0) / Math.max(1, h0))));
    let png, width, height;
    for (let k = 0; k < 3; k++) {
      const r = new Resvg(svg, { font: { fontBuffers, defaultFontSize: 16 }, fitTo: { mode: 'width', value: px }, background: 'white', shapeRendering: 2, textRendering: 1, imageRendering: 0 });
      const img = r.render(); png = img.asPng(); width = img.width; height = img.height; img.free(); r.free();
      if (png.length <= MAX_PNG_BYTES) break;
      px = Math.floor(px * 0.7);   // 그림이 많은 쪽 — 크기 상한 안으로 줄인다
    }
    parentPort.postMessage({ ok: true, png, page: at, pages, width, height });
  } catch (e) {
    parentPort.postMessage({ ok: false, code: e?.code || 'PREVIEW_FAILED', message: String(e?.message || e).slice(0, 300), pages });
  }
}

if (!isMainThread && workerData?.kind === WORKER_KIND) await runWorker();
