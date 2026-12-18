// [hwpx-cowork] 2026-12-16 PPT 쪽 그림 미리보기 — 사용자 지시 'PPT 쪽 그림 미리보기 설계해서 구현해줘'.
// /mcp/pptx 의 read(view='preview') 가 부른다. HWPX read(view='preview')(server/mcp2/preview.js) 와 같은 꼴:
//   id·slides = 장 범위('3'·'2-5'·'1,3,6-'·'all', 빼면 모두) · 기본 = 모아 보기(한 장에 12장까지 작은 컬러 그림, 번호 붙임) · detail=true = 장마다 960px 컬러
//   한 호출 크기 = 그림 어림 토큰(cfg.preview.callTokens 60000)·PNG 바이트(cfg.preview.callBytes 8MB)·시간(cfg.preview.totalMs 90초) — 장수 상한은 없고,
//   넘치면 앞 장부터 담고 남은 장을 다음 호출 꼴로 알린다.
// 그리기: GenOffice 슬라이드 앱의 배치(@genoffice/pptx-render — 서버 PC 글꼴 폭)와 PDF 내보내기의 SVG 길(export-svg)을 묶은
//   integrations/genoffice/electron-host/dist/slide-render.cjs(build.mjs 'slide-render') → resvg(WASM)로 PNG. GenOffice 앱(Electron)은 띄우지 않는다.
// 작업자 스레드 하나가 글꼴 색인·연 덱을 들고 있다가(마지막 호출 뒤 3분) 끈다. 명령마다 시간 제한 — 넘으면 작업자를 끄고 PREVIEW_TIMEOUT.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { CALL_LIMITS, parsePageSpec } from './mcp2/preview.js';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
// 작업자 본체는 따로 파일(묶은 앱에서도 server/ 기준 — pdf-convert.js 와 같은 꼴, scripts/bundle-server.mjs 가 *-worker.js 는 묶지 않는다)
const workerFile = path.join(HERE, '..', 'server', 'pptx-preview-worker.js');
/** 모아 보기 한 그림에 담는 장 수(작업자에 명령마다 넘긴다) */
const SHEET_PER = 12;
const IDLE_MS = 3 * 60 * 1000;

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/** slide-render 묶음 자리 — 시험 서버는 HWPX_GENOFFICE_SLIDE_RENDER(그 파일) 또는 HWPX_GENOFFICE_HOST_DIST(office-host.js 와 같은 폴더 변수) */
export function slideRenderPath() {
  if (process.env.HWPX_GENOFFICE_SLIDE_RENDER) return path.resolve(process.env.HWPX_GENOFFICE_SLIDE_RENDER);
  const dist = process.env.HWPX_GENOFFICE_HOST_DIST ? path.resolve(process.env.HWPX_GENOFFICE_HOST_DIST) : path.join(HERE, '..', 'integrations', 'genoffice', 'electron-host', 'dist');
  return path.join(dist, 'slide-render.cjs');
}
export const pptxPreviewAvailable = () => fs.existsSync(slideRenderPath());

/** 장 범위 글 → { all } | { slides:[1부터], from } | { error } (HWPX 쪽 범위와 같은 꼴 — 장 번호만) */
export function parseSlideSpec(spec) {
  const r = parsePageSpec(spec);
  if (!r) return { all: true };
  if (r.changed || r.flagged) return { error: "PPT 미리보기는 장 번호로 고른다 — '3'·'2-5'·'1,3,6-'·'all'" };
  if (r.error) return { error: r.error.replace(/쪽/g, '장').replace(/·'flagged'·'changed'/, '') };
  if (r.all) return { all: true };
  return { slides: r.pages, from: r.from };
}

const limitsOf = (cfg) => {
  const p = cfg?.preview || {};
  const pos = (v, d) => (Number(v) > 0 ? Number(v) : d);
  const totalMs = pos(p.totalMs, 90000);
  return { tokens: pos(p.callTokens, CALL_LIMITS.tokens), bytes: pos(p.callBytes, CALL_LIMITS.bytes), totalMs };
};

// ── 작업자 하나(글꼴 색인·연 덱을 들고 있다) ─────────────────────────────
/** 안내 글의 수 — 작은 한도도 0 으로 보이지 않게 */
const secs = (ms) => (ms >= 1000 ? `${Math.round(ms / 1000)}초` : `${ms}ms`);
const tokensText = (n) => (n >= 10000 ? `${Math.round(n / 1000) / 10}만 토큰` : n >= 1000 ? `${Math.round(n / 100) / 10}천 토큰` : `${n} 토큰`);
const bytesText = (b) => (b >= 1048576 ? `${Math.round(b / 104857.6) / 10}MB` : b >= 1024 ? `${Math.round(b / 1024)}KB` : `${b}바이트`);
let resvgModule = null;
let shared = null;          // { w: { worker, waiting, idle, dead } }

function startWorker() {
  // 컴파일이 실패하면 기억을 비워 다음 호출에 다시 해 본다(실패를 재시작까지 들고 있지 않게)
  resvgModule ??= Promise.resolve().then(() => WebAssembly.compile(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')))).catch((e) => { resvgModule = null; throw e; });
  return resvgModule.then((resvg) => {
    const worker = new Worker(workerFile, { workerData: { resvg, bundle: slideRenderPath() }, resourceLimits: { maxOldGenerationSizeMb: 1536 } });
    const w = { worker, waiting: null, idle: null, dead: false };
    worker.on('message', (m) => { const it = w.waiting; if (!it) return; w.waiting = null; if (m?.type === 'ok') it.resolve(m); else it.reject(fail(m?.code || 'PREVIEW_FAILED', m?.message || 'PPT 쪽 그림을 그리지 못했습니다')); });
    const die = (e) => { w.dead = true; if (shared?.w === w) shared = null; const it = w.waiting; w.waiting = null; it?.reject(fail('PREVIEW_FAILED', `PPT 쪽 그림을 그리지 못했습니다: ${e?.message || e}`)); };
    worker.on('error', die);
    worker.on('exit', (code) => { if (!w.dead) die(new Error(`작업자가 멈췄습니다(${code})`)); });
    worker.unref();
    return w;
  });
}

// 한 번에 한 명령(앞 명령이 끝난 뒤) — 글꼴 색인·덱을 같이 쓴다
let queue = Promise.resolve();
function callWorker(msg, timeoutMs) {
  const run = queue.then(() => runOnWorker(msg, timeoutMs));
  queue = run.catch(() => {});
  return run;
}

async function runOnWorker(msg, timeoutMs) {
  if (!shared || shared.w.dead) shared = { w: await startWorker() };
  const w = shared.w;
  clearTimeout(w.idle);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { w.dead = true; w.waiting = null; if (shared?.w === w) shared = null; w.worker.terminate().catch(() => {}); reject(fail('PREVIEW_TIMEOUT', `PPT 쪽 그림을 ${secs(timeoutMs)} 안에 그리지 못했습니다`)); }, timeoutMs);
      w.waiting = { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); } };
      w.worker.postMessage(msg);
    });
  } finally {
    if (!w.dead) { clearTimeout(w.idle); w.idle = setTimeout(() => { if (shared?.w === w) shared = null; w.dead = true; w.worker.terminate().catch(() => {}); }, IDLE_MS); w.idle.unref?.(); }
  }
}

/**
 * 웹 화면용 장 하나 PNG(2026-12-16 — [확인·예시] 슬라이드 미리보기·매크로 단추 그림). boxes = 매크로 요소 자리(장 비율) — 그 밖을 옅게 덮는다.
 * 같은 (덱·장·폭·자리)는 기억한 그림을 준다(최근 96장).
 * @returns {Promise<{png:Buffer, width:number, height:number, count:number}>}
 */
const oneCache = new Map();
export async function pptxSlideImage(bytes, { slide = 0, width = 820, boxes = null, timeoutMs = 20000 } = {}) {
  if (!pptxPreviewAvailable()) throw fail('PREVIEW_UNAVAILABLE', 'PPT 쪽 그림을 그릴 수 없습니다 — 서버에 PPT 쪽 그림 묶음(slide-render)이 없습니다');
  const key = crypto.createHash('sha256').update(bytes).digest('hex');
  const ck = `${key}|${slide}|${width}|${JSON.stringify(boxes || null)}`;
  if (oneCache.has(ck)) { const v = oneCache.get(ck); oneCache.delete(ck); oneCache.set(ck, v); return v; }
  const r = await callWorker({ type: 'one', key, bytes: Buffer.from(bytes), slide, width, boxes }, timeoutMs);
  const v = { png: Buffer.from(r.png), width: r.width, height: r.height, count: r.count };
  oneCache.set(ck, v); while (oneCache.size > 96) oneCache.delete(oneCache.keys().next().value);
  return v;
}

/** 시험용 — 작업자를 끈다 */
export async function _stopPptxPreviewWorker() {
  const w = shared?.w; shared = null;
  if (w) { w.dead = true; clearTimeout(w.idle); await w.worker.terminate().catch(() => {}); }
}

/**
 * PPTX 바이트 → MCP 결과 content([글, 그림…]).
 * @param {{ spec?:string, detail?:boolean, cfg?:object, source?:string(글 머리 — '문서'·'dry_run 사본 drXXXX'·'첨부 a1'), again?:(spec:string)=>string(남은 장 다시 부르기 꼴) }} o
 */
export async function pptxPreview(bytes, { spec = null, detail = false, cfg = null, source = '문서', again = null } = {}) {
  if (!pptxPreviewAvailable()) throw fail('PREVIEW_UNAVAILABLE', 'PPT 쪽 그림을 그릴 수 없습니다 — 서버에 PPT 쪽 그림 묶음(slide-render)이 없습니다. 글·위치는 view=\'slides\'·\'audit\' 로 본다');
  const want = parseSlideSpec(spec);
  if (want.error) throw fail('BAD_ARGS', want.error);
  const lim = limitsOf(cfg);
  const key = crypto.createHash('sha256').update(bytes).digest('hex');
  const r = await callWorker({ type: 'render', key, bytes: Buffer.from(bytes), want, mode: detail ? 'color' : 'sheet', per: SHEET_PER, lim: { tokens: lim.tokens, bytes: lim.bytes, ms: Math.max(1000, lim.totalMs - 2000) } }, lim.totalMs);
  const lines = [];
  const shown = r.shown.map((i) => i + 1);
  const range = (ns) => { const out = []; for (let i = 0; i < ns.length; i++) { let j = i; while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++; out.push(j > i ? `${ns[i]}-${ns[j]}` : `${ns[i]}`); i = j; } return out.join(','); };
  lines.push(`PPT 쪽 그림 — ${source} · 모두 ${r.count}장 · 이번에 ${shown.length}장(${range(shown) || '없음'}) · ${detail ? '자세히 보기(장마다 컬러 960px)' : `모아 보기(한 그림에 ${SHEET_PER}장까지, 칸 위 번호 = 장 번호)`}`);
  if (r.missing?.length) lines.push(`없는 장: ${range(r.missing)} (모두 ${r.count}장)`);
  for (const n of r.notes || []) {
    const parts = [];
    if (n.hidden) parts.push('숨긴 장');
    if (n.plain?.length) parts.push(`효과(그림자·빛·흐린 가장자리·그림 색 효과 등)를 빼고 그린 요소 ${n.plain.map((x) => x.id).join(', ')}`);
    if (n.skipped?.length) parts.push(`그리지 못한 요소 ${n.skipped.map((x) => x.id).join(', ')}`);
    if (n.noImage) parts.push(`그릴 수 없는 그림 꼴(EMF·WMF 등) ${n.noImage}개 — 빈 자리(점선)로`);
    if (parts.length) lines.push(`${n.slide + 1}장: ${parts.join(' · ')}`);
  }
  if (r.rest?.length) {
    const why = r.reason === 'time' ? '시간 안에 다 그리지 못해' : `한 호출 크기(그림 어림 ${tokensText(lim.tokens)}·PNG ${bytesText(lim.bytes)})를 넘어`;
    const restSpec = range(r.rest.map((i) => i + 1));
    lines.push(`남은 장 ${r.rest.length}장(${restSpec}) — ${why} 여기서 멈췄다. 이어 보기: ${again ? again(restSpec) : `read(view='preview', slides='${restSpec}')`}`);
  }
  lines.push("그림은 GenOffice 배치(서버 PC 글꼴)로 그린 것이다 — 없는 글꼴은 대체 글꼴로, PowerPoint 와 글자 폭·효과가 조금 다를 수 있다. 요소 id·위치는 view='slides', 넘침·겹침 판정은 view='audit'.");
  return { content: [{ type: 'text', text: lines.join('\n') }, ...r.images.map((m) => ({ type: 'image', mimeType: 'image/png', data: Buffer.from(m.png).toString('base64') }))] };
}
