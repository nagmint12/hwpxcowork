// [hwpx-cowork] 2026-12-04 쪽 그림 보기 read(view='preview') — 검토 보기 갈래.
// AI 가 반영된 결과를 '글'이 아니라 실제 쪽 모습으로 보고 고치게 한다(겹친 글머리 '- -'·줄바꿈·빠진 로고·표 모양 — 글 읽기로는 안 보인다).
//   그리기: 편집기와 같은 엔진(rhwp WASM — vendor/rhwp/pkg)으로 문서 HWPX 를 열어 쪽을 SVG 로(renderPageSvg) → resvg(WASM)로 PNG.
//   둘 다 따로 스레드(이 파일이 worker 로도 돈다 — workerData.kind 'hwpx-page-preview')에서, 시간 제한을 두고. WASM 모듈은 주 스레드에서 한 번 컴파일해 넘긴다.
//   글꼴: SVG 의 글자는 글자마다 엔진이 잰 자리에 놓인다(줄 나눔·쪽 나눔은 엔진 조판 그대로). 서버 PC 에 그 글꼴이 없으면 대체 글꼴로 모양만 다르게 그린다.
//   [hwpx-cowork] 2026-12-19 칠하기 보정(server/mcp2/preview-paint.js): 실은 글꼴에 없는 글꼴은 편집기처럼 계열 대체(명조 → Noto Serif KR, 그 밖 → 고딕),
//   굵은 꼴이 실려 있지 않은 굵게는 같은 색 획(글자 크기 × 0.02 — 엔진의 한/글 가짜 굵기 값)으로 합성한다. 자리는 엔진 SVG 그대로.
//   대기 제안 반영 모습(status='pending'): 사본에 [모두 반영]과 같은 고르기로 반영해 본 바이트(page-estimate.js _simulateAll)를 그린다 — 문서·meta 는 바뀌지 않는다.
// [hwpx-cowork] 2026-12-14 여러 쪽 보기(사용자 지시 — '모아 보기(기본)와 자세히 보기로 나누고, 범위를 지정해 보내고, 한 호출은 크기가 허용하는 한 장수 제한 없이 — 넘치면 나눠서'):
//   모아 보기(기본) = 쪽마다 가로 352px 회색 16단계, 6쪽(3×2)씩 한 장에 쪽 번호 띠를 붙여(쪽 배치·표 모양·빈자리·넘침). 자세히 보기(detail) = 쪽마다 컬러 가로 1000px 한 장(오타·글자 모양·작은 차이).
//   쪽 고르기 id = '3'·'9-12'·'1,3,5-7'·'20-'·'all'·'flagged'(쪽 사실표의 ⚠ 쪽)·'changed'(앞서 본 그림과 다른 쪽), at = 주소·주소 목록·'s0/p3..s0/p40'. 없으면 모든 쪽.
//   작업자 하나가 문서를 한 번 조판하고 명령(open → locate·facts·sigs → render)을 차례로 받는다. 한 호출 크기 = 그림 어림 토큰(cfg.preview.callTokens 60000)·
//   PNG 바이트(cfg.preview.callBytes 8MB)·시간(cfg.preview.totalMs 90초) — 장수 상한은 없고, 넘치면 앞쪽부터 담고 남은 쪽을 다음 호출 꼴로 알린다.
//   read(view='pages') = 그림 없는 쪽 사실표(server/mcp2/page-facts.js — 같은 작업자의 facts 명령).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { woff2ToSfnt, renameFamily } from '../woff2.js';
import { inlineSvgImages, paintFacts, prepareSvgForResvg } from './preview-paint.js';
import { agencySkillOn } from '../agency-flag.js';

const WORKER_KIND = 'hwpx-page-preview';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);
const pkgDir = () => path.resolve(root, process.env.HWPX_COWORK_ENGINE_PKG || path.join('vendor', 'rhwp', 'pkg'));

export const PREVIEW_WIDTH = 1000;   // 자세히 보기(쪽마다 컬러 한 장)
export const SHEET_TILE = 352;       // 모아 보기 쪽 칸 가로(px) — 3×2 한 장이 1094×1052(약 115만 화소, 모델이 줄이지 않는 크기 안)
const SHEET_TILE_H = Math.round(SHEET_TILE * Math.SQRT2);
const SHEET_COLS = 3; const SHEET_ROWS = 2;
const SHEET_GAP = 8; const SHEET_LABEL = 14;
const SHEET_BG = 11; const SHEET_EDGE = 4;   // 회색 16단계(0 = 검정, 15 = 흰색)
const MAX_SIDE = 4000;
const MAX_PNG_BYTES = 4 * 1048576;
export const CALL_LIMITS = Object.freeze({ tokens: 60000, bytes: 8 * 1048576 });
/** 그림 한 장의 어림 토큰(픽셀로 정해진다 — 115만 화소가 넘는 그림은 모델 쪽에서 줄여 약 1,600 에 머문다) */
export const imageTokens = (w, h) => Math.min(1600, Math.ceil((w * h) / 750));

/** read(view='guide', id='preview'|'pages') — 물을 때만 읽는 안내(늘 실리는 도구 설명에는 몇 낱말만) */
export const PREVIEW_GUIDE = [
  "read(view='preview') — 쪽을 편집기 엔진으로 그린 PNG. 보기 둘:",
  '· 모아 보기(기본): 쪽마다 가로 352px 회색 16단계, 6쪽(3×2)씩 한 장 — 칸 위 띠에 쪽 번호. 쪽 배치·표 모양·빈자리·넘침·줄맞춤을 여러 쪽 한꺼번에 본다(본문 글자는 겨우 보인다).',
  "· 자세히 보기(detail:true): 쪽마다 컬러 가로 1000px 한 장 — 오타·글자 모양·겹친 글머리('- -'·'1. 1.')·이상한 줄바꿈·작은 차이를 볼 때.",
  "· 쪽 고르기 id: '3' · '9-12'(9~12쪽, '9~12'·'9..12' 도) · '1,3,5-7' · '20-'(20쪽부터 끝까지) · 'all' · 'flagged'(read(view='pages') 의 ⚠ 쪽) · 'changed'(이 연결에서 앞서 본 그림과 다른 쪽). " +
    "또는 at='s0/p12'(그 문단이 시작하는 쪽 — 표 열쇠·칸 주소·'s0/p3/n2' 도) · at=[주소, …] · at='s0/p3..s0/p40'(두 문단 사이 쪽). 둘 다 없으면 모든 쪽.",
  "· 한 호출 크기: 쪽 수 제한은 없다 — 그림 어림 6만 토큰·PNG 8MB·90초 안에서 앞쪽부터 담고, 넘치면 응답 끝 '남은 쪽' 줄의 호출로 나머지를 받는다.",
  "· read(view='pages') = 그림 없는 쪽 사실표(쪽마다 채움·첫·끝 문단·표 수, ⚠ 본문 폭 넘침·짧은 마지막 줄·아래가 빈 쪽). id·at·dry_run_id·status 는 preview 와 같다.",
  "· 기본: 고친 뒤 pages 로 볼 쪽을 고르고 → 그 쪽을 모아 보기로 → 글자까지 볼 쪽만 자세히 보기. 다시 볼 때는 id='changed'.",
  "· status='pending' = 이 문서의 대기 제안(비교안 제외)을 사본에 반영해 본 모습(문서는 바뀌지 않는다). 없으면 지금 반영된 문서 그대로. 실시간 문서는 AI 제안이 바로 반영되므로 보통 그대로 보면 된다. pending 의 at 은 지금 문서의 주소로 찾는다(넣기·지우기가 앞에 있으면 쪽이 어긋날 수 있다).",
  "· dry_run_id='dr…' = 앞선 dry_run 결과를 저장 전에 사본에 반영해 본 모습(그대로 저장하거나 patch 로 고치기 전에 쪽 모습·그림·표 배치를 본다). dry_run_id 를 주면 status 는 생략한다.",
  "· 무엇을 보나: 예시·지시와 다른 곳(글머리가 겹친 '- -'·'1. 1.', 이상한 줄바꿈, 빠진 로고·그림, 표 모양·넘침, 거의 빈 쪽).",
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
// [hwpx-cowork] 2026-12-17 사용자 지시: 한컴 HFT 글꼴(HCI Poppy 등)은 서버에 없는 것이 정상 — 엔진이 그 run 을 '투영 TTF, Noto Serif KR'
// 차례로 내므로(vendor/rhwp hft_ttf.rs hft_paint_family) 서버 쪽 그림에도 Noto Serif KR 이 있어야 한다. 글꼴 파일을 따로 싣지 않고
// 편집기 묶음의 woff2(OFL — 고지 studio/dist/fonts/licenses/NotoCJKSerif-OFL.txt)를 처음 쓸 때 한 번 TTF 로 풀어 임시 폴더에 둔다
// (resvg 는 woff2 를 읽지 못한다, 풀기 한 벌 0.5~0.7초). 파일 이름에 woff2 해시를 넣어 편집기 판이 바뀌면 다시 푼다.
// 이름 기록은 'Noto Serif KR' 로 고쳐 쓴다(server/woff2.js renameFamily — 그 woff2 의 이름 기록이 'Noto Serif KR ExtraLight').
// 차례: 명조 체인에서 Noto Serif KR 은 Haansoft Batang 뒤라, 한컴바탕이 있는 서버에서 보통 명조 글은 예전처럼 한컴바탕이다.
// 서버 PC 에 Noto Serif KR 이 설치돼 있으면 그것(보통 굵기·굵게)
const notoSerifInstalled = (index) => { const r = index.get('notoserifkr-regular.otf') || index.get('notoserifkr-regular.ttf'); if (!r) return null; const b = index.get('notoserifkr-bold.otf') || index.get('notoserifkr-bold.ttf'); return b ? [r, b] : [r]; };
function studioWoff2Fonts(cfg, family, names) {
  const dir = path.join(cfg?.studioDir || path.join(root, 'studio', 'dist'), 'fonts');
  const cacheDir = path.join(os.tmpdir(), 'hwpx-cowork-fonts');
  const out = [];
  for (const name of names) {
    try {
      const bytes = fs.readFileSync(path.join(dir, `${name}.woff2`));
      const file = path.join(cacheDir, `${name}-${crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16)}-n1.ttf`);
      if (!fs.existsSync(file)) {
        fs.mkdirSync(cacheDir, { recursive: true });
        const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, renameFamily(woff2ToSfnt(bytes), family));
        try { fs.renameSync(tmp, file); } catch { try { fs.unlinkSync(tmp); } catch { /* 없음 */ } if (!fs.existsSync(file)) throw new Error('rename'); }
      }
      out.push(file);
    } catch { /* 편집기 묶음이 없거나 풀지 못하면 그 글꼴만 건너뛴다 */ }
  }
  return out;
}

/** 쪽 그림에 쓸 글꼴 파일: 그림 글꼴(고딕 한 벌 — figureFonts) + 명조 하나 + 함초롬돋움(있으면) + Noto Serif KR(편집기 묶음 woff2 를 푼 것). config.preview.fontFiles 로 바꿀 수 있다 */
export async function previewFonts(cfg) {
  const given = cfg?.preview?.fontFiles;
  if (Array.isArray(given) && given.length) return given.map(String).filter((f) => fs.existsSync(f));
  if (cachedFonts) return cachedFonts;
  const { figureFonts, fontDirs, fontIndex } = await import('../figure-svg.js');
  const index = fontIndex(fontDirs());
  const pick = (names) => names.map((n) => index.get(n)).find(Boolean);
  const serif = pick(['hanbatang.ttf', 'hcrbatang.ttf', 'nanummyeongjo.ttf', 'notoserifkr-regular.otf', 'notoserifkr-regular.ttf', 'batang.ttc']);
  const dotum = pick(['handotum.ttf', 'hcrdotum.ttf']);
  const equation = ['hyhwpeq.ttf', 'hancomeqn.ttf'].map((n) => index.get(n)).filter(Boolean);   // [hwpx-cowork] 2026-12-30 한컴 수식 글꼴(설치돼 있으면) — 없으면 preview-paint.js equationText
  const notoSerif = notoSerifInstalled(index) || studioWoff2Fonts(cfg, 'Noto Serif KR', ['NotoSerifKR-Regular', 'NotoSerifKR-Bold']);
  cachedFonts = [...new Set([...figureFonts(cfg), ...(serif ? [serif] : []), ...(dotum ? [dotum] : []), ...notoSerif, ...equation])];
  return cachedFonts;
}

const fail = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

/**
 * 쪽 그림 작업자 하나(문서 한 번 조판). 명령: open → locate(positions)·facts()·sigs() → render(pages, mode, …).
 * 명령마다 시간 제한 — 넘으면 작업자를 끄고 PREVIEW_TIMEOUT. 쓰고 나면 close().
 */
export class PageWorker {
  static async open(bytes, { cfg = null, timeoutMs = 60000 } = {}) {
    const [engine, resvg] = await modules();
    const fonts = await previewFonts(cfg);
    let worker;
    try {
      worker = new Worker(new URL(import.meta.url), { workerData: { kind: WORKER_KIND, bytes: Buffer.from(bytes), fonts, engine, resvg, pkg: pkgDir() }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    } catch (e) { throw fail('PREVIEW_UNAVAILABLE', `쪽 그림을 그릴 수 없습니다: ${e.message}`); }
    const pw = new PageWorker(worker, fonts);
    try {
      const r = await pw.call({ type: 'open' }, { timeoutMs });
      pw.pages = r.pages; pw.infos = r.infos;
      return pw;
    } catch (e) { pw.close(); throw e; }
  }

  constructor(worker, fonts) {
    this.worker = worker; this.fonts = fonts.map((f) => path.basename(f)); this.dead = null; this.waiting = null;
    worker.on('message', (m) => {
      const w = this.waiting; if (!w) return;
      if (m?.type === 'image') { try { w.onImage?.(m); } catch { /* 받는 쪽 오류는 무시 */ } return; }
      this.waiting = null;
      if (m?.type === 'ok') w.resolve(m);
      else w.reject(fail(m?.code || 'PREVIEW_FAILED', m?.message || '쪽 그림을 그리지 못했습니다', { pages: m?.pages }));
    });
    worker.on('error', (e) => this.kill(fail('PREVIEW_FAILED', `쪽 그림을 그리지 못했습니다: ${e.message}`)));
    worker.on('exit', (code) => this.kill(fail('PREVIEW_FAILED', `쪽 그림 그리기가 끝나지 못했습니다(코드 ${code})`)));
  }

  call(cmd, { timeoutMs = 60000, onImage = null } = {}) {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.kill(fail('PREVIEW_TIMEOUT', `쪽 그림을 ${secText(timeoutMs)} 안에 그리지 못했습니다`)), Math.max(1, timeoutMs));
      this.waiting = { resolve: (m) => { clearTimeout(timer); resolve(m); }, reject: (e) => { clearTimeout(timer); reject(e); }, onImage };
      this.worker.postMessage(cmd);
    });
  }

  kill(e) {
    if (this.dead) return;
    this.dead = e;
    this.worker.terminate().catch(() => {});
    const w = this.waiting; this.waiting = null; w?.reject(e);
  }

  close() { this.kill(fail('PREVIEW_CLOSED', '쪽 그림 작업자를 닫았습니다')); }

  /** positions [{sec, para(엔진 물리 문단)}] → 쪽(0부터, 못 찾으면 -1) */
  async locate(positions, timeoutMs) { return (await this.call({ type: 'locate', positions }, { timeoutMs })).pages; }
  async facts(timeoutMs) { return (await this.call({ type: 'facts' }, { timeoutMs })).facts; }
  async sigs(timeoutMs) { return (await this.call({ type: 'sigs' }, { timeoutMs })).sigs; }
  /** pages(0부터) 를 mode('sheet' 모아 보기 | 'color' 쪽마다 컬러)로. onImage(m) = 그림마다 { png, width, height, pages, sigs, firsts, tokens }. → { rest, reason } */
  async render({ pages, mode = 'sheet', widthPx = PREVIEW_WIDTH, until, budget = CALL_LIMITS }, { timeoutMs, onImage }) {
    return this.call({ type: 'render', pages, mode, widthPx, until, budget: { tokens: budget.tokens, bytes: budget.bytes } }, { timeoutMs, onImage });
  }
}

// [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 같은 바이트(같은 판·같은 사본)의 쪽 그림·쪽 사실표를 이어 부르면('남은 쪽' 이어 받기·자세히 보기) 조판을 마친 작업자를
// 잠시(1분) 다시 쓴다. 열쇠 = 바이트 sha256(내용이 같을 때만), 쉬는 작업자는 2개까지, 쉬는 동안 프로세스를 붙잡지 않는다(unref). 쓰는 중인 작업자는 한 호출만 쓴다
const IDLE_MS = 60000, IDLE_MAX = 2;
const idleWorkers = new Map();   // sha → { pw, timer }
const bytesKey = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
async function takeWorker(bytes, opts) {
  const key = bytesKey(bytes);
  const got = idleWorkers.get(key);
  if (got) {
    idleWorkers.delete(key); clearTimeout(got.timer);
    if (!got.pw.dead) { got.pw.worker.ref?.(); return { pw: got.pw, key }; }
  }
  return { pw: await PageWorker.open(bytes, opts), key };
}
function giveBack(key, pw) {
  if (!pw) return;
  if (!key || pw.dead || pw.waiting) { pw.close(); return; }
  const old = idleWorkers.get(key);
  if (old && old.pw !== pw) { clearTimeout(old.timer); old.pw.close(); }
  pw.worker.unref?.();
  const timer = setTimeout(() => { const g = idleWorkers.get(key); if (g?.pw === pw) idleWorkers.delete(key); pw.close(); }, IDLE_MS);
  timer.unref?.();
  idleWorkers.set(key, { pw, timer });
  while (idleWorkers.size > IDLE_MAX) { const [k, g] = idleWorkers.entries().next().value; idleWorkers.delete(k); clearTimeout(g.timer); g.pw.close(); }
}

/**
 * HWPX 바이트의 한 쪽 → { png, page(0부터), pages, width, height, fonts(쓴 글꼴 파일 이름) } — 컬러 한 장(서식 묶음 미리보기 server/format-bundle.js 가 쓴다).
 * page(0부터) 또는 pos({ sec, para — 엔진 문단 번호(물리)}) 하나. 쪽 범위 밖이면 code 'PAGE_RANGE'(pages = 쪽 수)
 */
export async function renderDocPage(bytes, { page = null, pos = null, widthPx = PREVIEW_WIDTH, cfg = null, timeoutMs = 60000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const left = () => Math.max(1, deadline - Date.now());
  const { pw, key } = await takeWorker(bytes, { cfg, timeoutMs });   // [hwpx-cowork] 2026-12-14 같은 바이트면 조판한 작업자를 다시 쓴다(서식 묶음 검토의 쪽 넘기기)
  try {
    let at = page;
    if (pos) {
      const [pg] = await pw.locate([pos], left());
      if (!(pg >= 0)) throw fail('PAGE_RANGE', '그 문단이 놓인 쪽을 찾지 못했습니다(숨긴 문단일 수 있다)', { pages: pw.pages });
      at = pg;
    }
    if (!(Number.isInteger(at) && at >= 0 && at < pw.pages)) throw fail('PAGE_RANGE', `쪽 범위 밖입니다: ${Number.isInteger(at) ? at + 1 : at}쪽 — 이 문서는 ${pw.pages}쪽(1~${pw.pages})`, { pages: pw.pages });
    let img = null;
    await pw.render({ pages: [at], mode: 'color', widthPx, until: deadline, budget: { tokens: Infinity, bytes: Infinity } }, { timeoutMs: left(), onImage: (m) => { img ??= m; } });
    if (!img) throw fail('PREVIEW_TIMEOUT', `쪽 그림을 ${secText(timeoutMs)} 안에 그리지 못했습니다`);
    return { png: Buffer.from(img.png), page: at, pages: pw.pages, width: img.width, height: img.height, fonts: pw.fonts };
  } finally { giveBack(key, pw); }
}

// ── 서비스 쪽 ──
const ADDR = /^s(\d+)\/p(\d+)/;

/**
 * [hwpx-cowork] 2026-12-10 쪽 그림이 시간 안에 안 그려질 때(큰 문서 — 엔진이 문서 전체를 조판한다) 다시 그릴 사본: 그 구역의 ref 앞뒤 keep 문단만 남기고
 * (구역 첫 문단은 구역 정의라 남긴다) 다른 구역은 첫 문단만. → { bytes, ref(사본 안 주소), cut } | null(줄일 것이 없음)
 */
export async function trimAround(bytes, ref, keep = 30) {
  const { HwpxDoc } = await import('../../engine/doc.js');
  const { containerFromBytesSync, docBytesSync } = await import('../../engine/toc.js');
  const m = ADDR.exec(String(ref || 's0/p0')); const si = Number(m?.[1] ?? 0), pi = Number(m?.[2] ?? 0);
  const doc = new HwpxDoc(containerFromBytesSync(bytes));
  let cut = 0, nref = ref;
  for (const [k, sec] of doc.sections.entries()) {
    const paras = sec.bodyParas; if (paras.length < 2) continue;
    let a = 1, b = 0;   // 남길 본문 범위(첫 문단 p0 은 늘 남김)
    if (k === si) { a = Math.max(1, pi - keep); b = Math.min(paras.length - 1, pi + keep); }
    if (a === 1 && b === paras.length - 1) continue;
    const mid = b >= a ? sec.xml.slice(paras[a].start, paras[b].end) : '';
    cut += paras.length - 1 - (b >= a ? b - a + 1 : 0);
    sec.load(sec.xml.slice(0, paras[0].end) + mid + sec.xml.slice(paras.at(-1).end));
    if (k === si && pi > 0) nref = `s${si}/p${pi - a + 1}`;
  }
  return cut ? { bytes: Buffer.from(docBytesSync(doc)), ref: nref, cut } : null;
}

/** at(문단·표 열쇠·칸 주소·칸 문단) → { sec, para(엔진 물리 문단 번호), ref } | { error } | null */
export async function positionOf(doc, at) {
  if (at == null || at === '') return null;
  const one = Array.isArray(at) ? at[0] : at;
  const text = typeof one === 'object' && one ? String(one.table ?? one.at ?? '') : String(one);
  const m = ADDR.exec(text.trim());
  if (!m) return { error: `쪽을 찾을 주소가 올바르지 않습니다: ${text} — 's0/p12' 처럼 문단 주소(표 열쇠·칸 문단도 됨)` };
  const sec = doc.sections[Number(m[1])]; const rec = sec?.bodyParas[Number(m[2])];
  if (!rec) return { error: `문단이 없습니다: s${m[1]}/p${m[2]}${sec ? ` — 구역 ${m[1]} 은 p0~p${sec.bodyParas.length - 1}` : ` — 문서 구역은 s0~s${doc.sections.length - 1}`}` };
  const { physicalParas } = await import('../../engine/toc.js');
  const para = physicalParas(sec).findIndex((x) => x.rec === rec);
  return para < 0 ? { error: `문단의 엔진 자리를 찾지 못했습니다: s${m[1]}/p${m[2]}` } : { sec: sec.index, para, ref: `s${m[1]}/p${m[2]}` };
}

/** at → { list:[{sec, para, ref}], range } | { error } | null. 'a..b'(뒤는 's0/p40' 또는 'p40') = 두 문단 사이 쪽, 목록 = 문단마다 쪽 */
export async function positionsOf(doc, at) {
  if (at == null || at === '' || (Array.isArray(at) && !at.length)) return null;
  if (typeof at === 'string' && at.includes('..')) {
    const [a, b0] = at.split('..').map((s) => s.trim());
    const b = /^p\d+/.test(b0) && ADDR.exec(a) ? `s${ADDR.exec(a)[1]}/${b0}` : b0;
    const pa = await positionOf(doc, a); if (pa?.error) return pa;
    const pb = await positionOf(doc, b); if (pb?.error) return pb;
    if (!pa || !pb) return { error: `범위 주소가 올바르지 않습니다: ${at} — 's0/p3..s0/p40'` };
    return { list: [pa, pb], range: true };
  }
  const items = Array.isArray(at) ? at : [at];
  const list = [];
  for (const one of items) { const p = await positionOf(doc, one); if (p?.error) return p; if (p) list.push(p); }
  return list.length ? { list, range: false } : null;
}

/**
 * id → null(없음) | { all } | { changed } | { flagged } | { pages:[1부터], from(끝까지 열린 범위의 시작) } | { error }
 * '3' · '9-12' · '9~12' · '9..12' · '1,3,5-7' · '20-' · 'all' · 'flagged' · 'changed'
 */
// [hwpx-cowork] 2026-12-23 첨부 번호를 섞어 준 것('3,a1') — 2026-12-29 부터 첨부 하나의 쪽은 받는다(attachmentPages)
const ATT_PAGE = (aid) => `${aid} 는 첨부 번호입니다 — 첨부의 쪽은 id='${aid}'(모든 쪽)·'${aid}:3-5' 처럼 첨부 하나만 줍니다. 글·표는 read(view='text', id='${aid}'). `
  + `${agencySkillOn() ? `기관 서식 묶음(.skill)의 예시 글은 read(view='text', id='${aid}', resource='agency/example.hwpx'), 영역별 예시 답변은 read(view='frame', id='${aid}'). ` : ''}이 문서의 쪽은 id='3'·'9-12'·'all'`;
const badPart = (part) => `쪽 「${part}」을 읽지 못했습니다 — '3'·'9-12'·'1,3,5-7'·'20-'·'all'·'flagged'·'changed'`;
export function parsePageSpec(spec) {
  const s = String(spec ?? '').trim();
  if (!s) return null;
  if (/^(all|전체|모두|모든\s*쪽)$/i.test(s)) return { all: true };
  if (/^(changed|바뀐\s*쪽)$/i.test(s)) return { changed: true };
  if (/^(flagged|⚠|경고)$/i.test(s)) return { flagged: true };
  const pages = new Set(); let from = null;
  for (const part of s.split(',').map((x) => x.trim()).filter(Boolean)) {
    let m;
    if ((m = /^(\d+)$/.exec(part))) pages.add(Number(m[1]));
    else if ((m = /^(\d+)\s*(?:-|~|\.\.|–|부터)\s*(\d+)$/.exec(part))) {
      const a = Number(m[1]), b = Number(m[2]);
      if (b < a) return { error: `쪽 범위 「${part}」의 끝이 시작보다 앞입니다 — '${b}-${a}' 처럼` };
      if (b - a > 100000) return { error: `쪽 범위 「${part}」가 너무 넓습니다` };
      for (let k = a; k <= b; k++) pages.add(k);
    } else if ((m = /^(\d+)\s*(?:-|~|\.\.|부터)$/.exec(part))) from = from == null ? Number(m[1]) : Math.min(from, Number(m[1]));
    else if (/^a\d+(?::.*)?$/i.test(part)) return { error: badPart(part), aid: part.split(':')[0].toLowerCase() };   // PPT 장 그림도 이 함수를 쓴다(첨부는 attachment= 로 그린다) — 첨부 안내는 HWPX 의 두 보기만
    else return { error: badPart(part) };
  }
  if ([...pages].some((n) => n < 1) || from === 0) return { error: '쪽 번호는 1부터입니다' };
  return { pages: [...pages].sort((a, b) => a - b), from };
}

/** 글로 적는 시간·크기 — 1초 밑은 ms, MB 는 소수 한 자리까지 */
const secText = (ms) => (ms < 1000 ? `${Math.max(1, Math.round(ms))}ms` : `${Math.round(ms / 100) / 10}초`);
const mbText = (b) => `${Math.round(b / 104857.6) / 10}MB`;

/** 앞서 본 그림(이 연결) — 열쇠 = 문서·연결, 값 = 본 쪽 SVG 지문들. 2시간 */
const SEEN_MS = 2 * 3600 * 1000; const SEEN_MAX = 200; const SEEN_SIGS = 5000;
const seenStore = new Map();
function seenOf(key) {
  const now = Date.now();
  for (const [k, v] of seenStore) if (now - v.at > SEEN_MS) seenStore.delete(k);
  return seenStore.get(key) || null;
}
function markSeen(key, sigs) {
  if (!sigs.length) return;
  let v = seenStore.get(key);
  if (v) seenStore.delete(key);   // 쓸 때 뒤로 — 넘치면 가장 오래 쓰지 않은 연결부터 지운다
  else { if (seenStore.size >= SEEN_MAX) seenStore.delete(seenStore.keys().next().value); v = { at: 0, sigs: new Set() }; }
  seenStore.set(key, v);
  v.at = Date.now();
  for (const s of sigs) { v.sigs.delete(s); v.sigs.add(s); }
  while (v.sigs.size > SEEN_SIGS) v.sigs.delete(v.sigs.values().next().value);
}
export function _clearSeenForTest() { seenStore.clear(); }

/** 한 호출의 크기·시간 */
function limitsOf(cfg) {
  const p = cfg?.preview || {};
  const pos = (v, d) => (Number(v) > 0 ? Number(v) : d);
  const totalMs = pos(p.totalMs, 90000);
  return { tokens: pos(p.callTokens, CALL_LIMITS.tokens), bytes: pos(p.callBytes, CALL_LIMITS.bytes), totalMs, timeoutMs: Math.min(totalMs, pos(p.timeoutMs, 60000)) };
}

/**
 * [hwpx-cowork] 2026-12-29 첨부한 한글 문서(HWP·HWPX)와 기관 서식 묶음(.skill)의 예시도 쪽으로 본다 — id='a1'(모든 쪽) · 'a1:3-5'. 서식을 배우거나 본뜰 때 예시의 모습을 먼저 보려는 것은
 * 자연스러운데 없는 기능이었다(12-22 재시험 여섯 건 중 셋 · 12-23 학습 · 12-29 네 경로 학습 중 둘이 거절되고, 거절 글이 권한 그림 목록도 HWP 첨부라 또 거절됐다)
 */
export function attachmentPages(item) { const m = /^(a\d+)(?:\s*[:/]\s*|\s+|$)(.*)$/i.exec(String(item ?? '').trim()); return m ? { aid: m[1].toLowerCase(), rest: m[2].trim() } : null; }
/** id 와 at → { spec, aid }: 첨부면 그 뒤의 쪽 범위(없으면 모든 쪽, at 이 있으면 그 문단의 쪽) */
function specOf(item, at) { const att = attachmentPages(item); if (!att) return { spec: parsePageSpec(item), aid: null }; return { spec: parsePageSpec(att.rest || (at != null && at !== '' ? '' : 'all')), aid: att.aid }; }
async function attachmentSource(service, id, { at, status, dryRunId, user, view, aid }) {
  const { ServiceError } = await import('../service.js'); const { docBytesSync } = await import('../../engine/toc.js');
  if ((dryRunId != null && String(dryRunId).trim() !== '') || (status != null && status !== '')) throw new ServiceError('BAD_ARGS', `view='${view}' 에서 첨부 ${aid} 의 쪽은 id 만으로 봅니다 — dry_run_id·status 는 이 문서의 것입니다`);
  const { doc, label } = await service._attachedHangul(id, aid, user); const posList = await positionsOf(doc, at); if (posList?.error) throw new ServiceError('BAD_ARGS', posList.error);
  return { bytes: Buffer.from(docBytesSync(doc)), version: null, posList, state: `${label}의 쪽(주소는 첨부의 것)`, tail: '', tracked: doc.changes().length, copy: false, att: aid };
}
/** 응답 머리의 '어느 문서의 어느 판인가' · 다시 부를 호출의 id 앞머리 */
const whose = (src) => (src.att ? src.state : `판 ${src.version} · ${src.state}`); const idHead = (src) => (src.att ? `${src.att}:` : '');

/**
 * 볼 문서 바이트: 지금 반영된 문서 · status 'pending' = 대기 제안을 사본에 반영해 본 것 · dry_run_id = 그 dry_run 결과를 반영해 본 것.
 * → { bytes, version, posList, state, tail(다음 호출 인자), tracked, copy(사본인가) }
 */
async function pageSource(service, id, { at = null, status = null, dryRunId = null, user = null, view = 'preview', aid = null } = {}) {
  if (aid) return attachmentSource(service, id, { at, status, dryRunId, user, view, aid });
  const { ServiceError } = await import('../service.js');
  const { docBytesSync, containerFromBytesSync } = await import('../../engine/toc.js');
  const { lookupDryRun } = await import('./dry-run-store.js');
  const hasDryId = dryRunId != null && String(dryRunId).trim() !== '';
  const pending = status === 'pending';
  if (hasDryId && status != null && status !== '') throw new ServiceError('BAD_ARGS', `view='${view}' 에서 dry_run_id 와 status 는 함께 쓰지 않습니다`);
  if (status != null && status !== '' && !pending) throw new ServiceError('BAD_ARGS', `view='${view}' 의 status 는 'pending'(대기 제안을 반영해 본 모습)만 받습니다(받은 status ${JSON.stringify(status)})`);
  let dryEntry = null;
  if (hasDryId) {
    const found = lookupDryRun(service, id, dryRunId, { by: user?.name ?? null, allowCommitted: true });
    if (found.error) {
      const msg = found.error === 'OTHER_DOC' ? `dry_run_id ${dryRunId} 는 다른 문서의 결과입니다`
        : `dry_run_id ${dryRunId} 를 찾지 못했습니다(모르는 id 이거나 2시간이 지났거나 서버가 다시 켜졌습니다)`;
      throw new ServiceError('BAD_ARGS', msg);
    }
    dryEntry = found.entry;
  }
  // ① 한 시점의 문서 바이트·meta(문서 대기열 안 — 짧게)
  const snap = await service._read(id, async () => {
    const { doc, meta } = await service._loadView(id);
    const posList = hasDryId ? null : await positionsOf(doc, at);
    if (posList?.error) throw new ServiceError('BAD_ARGS', posList.error);
    const open = meta.proposals.filter((p) => p.status === 'pending' && p.gid == null);
    // [hwpx-cowork] 2026-12-21 C2 sig = 대기 제안을 모두 반영한 사본 기억의 상태 지문(server/page-estimate.js _pendingViewSim — 같은 대기열 안에서 센다)
    const sig = pending && open.length && typeof service._estimateState === 'function' ? service._estimateState(meta, null, open.map((p) => p.pid), '서버').sig : null;
    return { bytes: Buffer.from(docBytesSync(doc)), version: meta.version, posList, pendingPids: open.map((p) => p.pid), meta: pending && open.length ? structuredClone(meta) : null, tracked: doc.changes().length, sig };
  });
  // ② 대기 제안 또는 dry_run 결과를 사본에 반영해 본다(문서·meta 그대로)
  let bytes = snap.bytes; let applied = null; let failed = []; let posList = snap.posList;
  if (dryEntry) {
    if (dryEntry.appliedBytes && dryEntry.docVersion === snap.version) {
      bytes = Buffer.from(dryEntry.appliedBytes); applied = dryEntry.applied; failed = dryEntry.applyFailed || [];
    } else if (typeof service._simulateDryRun === 'function') {
      const sim = await service._simulateDryRun(id, dryEntry, user, { wantBytes: true });
      if (!sim.appliedBytes) throw new ServiceError('PREVIEW_FAILED', `dry_run('${dryEntry.id}') 사본을 만들지 못했습니다(${sim.error || '결과 없음'})`);
      bytes = Buffer.from(sim.appliedBytes); applied = sim.applied; failed = sim.applyFailed || [];
    } else throw new ServiceError('PREVIEW_FAILED', `dry_run('${dryEntry.id}') 사본 바이트가 없습니다`);
    if (at != null && at !== '') {
      const { HwpxDoc } = await import('../../engine/doc.js');
      posList = await positionsOf(new HwpxDoc(containerFromBytesSync(bytes)), at);
      if (posList?.error) throw new ServiceError('BAD_ARGS', posList.error);
    }
  } else if (pending && snap.pendingPids.length) {
    // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 반영 흉내 한도를 다른 흉내와 같게(설정 config.verify.pages · 대기 제안 수만큼 늘어 최대 75초 — page-estimate.js checkBudgetMs).
    // 예전 20초 고정은 대기 제안이 수백 건인 긴 쓰기에서 PREVIEW_FAILED 로 끝날 수 있었다. 한도는 남긴다(읽기 호출 하나가 끝없이 붙잡히지 않게)
    // 2026-12-15 한도는 서비스 메서드로(server/mcp2/service.js _pendingCheckBudgetMs — page-estimate.js 를 여기서 동적 import 하면 묶은 앱 서버의 모듈 실행 차례가 바뀐다)
    const budget = service._pendingCheckBudgetMs(snap.pendingPids.length);
    // [hwpx-cowork] 2026-12-21 C2 같은 상태(판·대기 제안·설정)면 앞서 반영해 본 사본(실패도)을 다시 쓴다 — 서비스 메서드(page-estimate.js 를 여기서 들이지 않는다)
    const sim = typeof service._pendingViewSim === 'function'
      ? await service._pendingViewSim(id, { bytes: snap.bytes, meta: snap.meta, pids: snap.pendingPids, sig: snap.sig, budget })
      : await service._simulateAll(id, { bytes: snap.bytes, meta: snap.meta, rid: null, pids: snap.pendingPids, steps: null, author: '서버', deadline: Date.now() + budget });
    if (sim.abort || !sim.after) throw new ServiceError('PREVIEW_FAILED', `대기 제안을 반영해 보지 못했습니다(${sim.abort || '결과 없음'}${sim.memo ? ' — 같은 상태에서 앞서 해 본 결과: 대기 제안이나 문서가 바뀌면 다시 해 본다' : ''}) — status 없이 지금 문서를 보세요`);
    bytes = Buffer.from(sim.after); applied = sim.applied; failed = sim.applyFailed || [];
  }
  const failText = failed.length ? ` — 반영 실패 ${failed.length}건(${failed.slice(0, 3).map((f) => f.pid != null ? `#${f.pid}` : `op ${f.op}`).join(', ')})은 빠짐` : '';
  const state = dryEntry
    ? `dry_run('${dryEntry.id}') 결과를 사본에 반영해 본 모습${dryEntry.committedAt ? '(저장됨)' : '(아직 저장 안 됨)'}${applied != null ? ` · 제안 ${applied}건` : ''}${failText}`
    : pending
      ? (snap.pendingPids.length ? `대기 제안 ${applied}건을 사본에 반영해 본 모습${failText}` : '대기 제안 없음 — 지금 문서 그대로')
      : `지금 반영된 문서${snap.pendingPids.length ? `(대기 제안 ${snap.pendingPids.length}건은 들지 않음 — 반영해 본 모습은 status='pending')` : ''}`;
  const tail = dryEntry ? `, dry_run_id='${dryEntry.id}'` : (pending ? ", status='pending'" : '');
  return { bytes, version: snap.version, posList, state, tail, tracked: snap.tracked, copy: Boolean(dryEntry || (pending && snap.pendingPids.length)) };
}

/** 고른 쪽(0부터) — 작업자 하나로. → { pages, outside(범위 밖 1부터), note } | { none: 글 } */
async function pickPages(pw, spec, posList, { left, docOf, seenKey }) {
  const N = pw.pages;
  const all = () => Array.from({ length: N }, (_, i) => i);
  if (!spec && !posList) return { pages: all() };
  if (posList) {
    const got = await pw.locate(posList.list.map((x) => ({ sec: x.sec, para: x.para })), left());
    const miss = posList.list.filter((_, i) => !(got[i] >= 0));
    if (miss.length) throw fail('PAGE_RANGE', `at ${miss.map((x) => x.ref).join(', ')}: 그 문단이 놓인 쪽을 찾지 못했습니다(숨긴 문단일 수 있다)`, { pages: N });
    if (posList.range) { const a = Math.min(got[0], got[1]), b = Math.max(got[0], got[1]); return { pages: Array.from({ length: b - a + 1 }, (_, i) => a + i) }; }
    return { pages: [...new Set(got)].sort((a, b) => a - b) };
  }
  if (spec.all) return { pages: all() };
  if (spec.flagged) {
    const { buildFacts } = await import('./page-facts.js');
    const f = buildFacts(await pw.facts(left()), await docOf());
    if (!f.flagged.length) return { none: `⚠ 쪽이 없습니다(문서 ${N}쪽) — 쪽 사실은 read(view='pages'), 모든 쪽 모아 보기는 id 없이` };
    return { pages: f.flagged.map((n) => n - 1), note: `⚠ 쪽(read(view='pages') 와 같은 셈): ${f.flagged.join(',')}` };
  }
  if (spec.changed) {
    const sigs = await pw.sigs(left());
    const seen = seenOf(seenKey);
    const pages = sigs.map((s, i) => (seen?.sigs.has(s) ? -1 : i)).filter((i) => i >= 0);
    if (!pages.length) return { none: `앞서 본 그림과 달라진 쪽이 없습니다(문서 ${N}쪽 모두 이 연결에서 본 그림과 같다)` };
    return { pages, note: seen ? `앞서 본 그림과 다른 쪽 ${pages.length}개(같은 쪽 ${N - pages.length}개는 뺐다)` : '이 연결에서 앞서 본 그림이 없어 모든 쪽' };
  }
  const want = new Set(spec.pages);
  if (spec.from != null) for (let k = spec.from; k <= N; k++) want.add(k);
  const inside = [...want].filter((n) => n >= 1 && n <= N).sort((a, b) => a - b);
  const outside = [...want].filter((n) => n > N).sort((a, b) => a - b);
  if (!inside.length) throw fail('PAGE_RANGE', `쪽 범위 밖입니다: ${compact(outside)}쪽 — 이 문서는 ${N}쪽(1~${N})`, { pages: N });
  return { pages: inside.map((n) => n - 1), outside };
}

const compact = (list) => {
  const a = [...new Set(list)].sort((x, y) => x - y); const out = [];
  for (let i = 0; i < a.length; i++) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(j > i ? `${a[i]}-${a[j]}` : `${a[i]}`); i = j; }
  return out.join(',');
};

const ENGINE_NOTE = '편집기 엔진으로 그린 모습이다(글자 자리·줄 나눔·쪽 나눔은 엔진 조판 그대로). 서버 PC 에 없는 글꼴은 대체 글꼴로 그려 글자 모양·굵기는 다를 수 있다.';

/**
 * service.agentRead(view='preview') 몸통. item = 쪽(범위·'all'·'flagged'·'changed'), at = 그 쪽을 찾을 주소(목록·범위), status 'pending' = 대기 제안을 반영해 본 모습,
 * detail = 자세히 보기(쪽마다 컬러 1000px), session = 'changed' 의 열쇠(연결).
 * → { content: [text, image…] }
 */
export async function readPreview(service, id, { at = null, item = null, status = null, detail = null, dryRunId = null, user = null, session = null } = {}) {
  const { ServiceError } = await import('../service.js');
  const { spec, aid } = specOf(item, at);
  if (spec?.error) throw new ServiceError('BAD_ARGS', `view='preview' 의 id: ${spec.aid ? ATT_PAGE(spec.aid) : spec.error}`);
  if (spec && at != null && at !== '') throw new ServiceError('BAD_ARGS', "view='preview' 는 id(쪽)와 at(문단) 가운데 하나만 줍니다");
  const src = await pageSource(service, id, { at, status, dryRunId, user, view: 'preview', aid });
  const mode = detail === true ? 'color' : 'sheet';
  const lim = limitsOf(service.cfg);
  const deadline = Date.now() + lim.totalMs;
  const left = () => Math.max(1, deadline - Date.now());
  const seenKey = `${id}\u0001${session || user?.name || ''}${src.att ? `\u0001${src.att}` : ''}`;
  let docMemo = null;
  const docOf = async () => {
    if (docMemo) return docMemo;
    const { HwpxDoc } = await import('../../engine/doc.js'); const { containerFromBytesSync } = await import('../../engine/toc.js');
    return (docMemo = new HwpxDoc(containerFromBytesSync(src.bytes)));
  };
  const images = []; let pw = null; let pwKey = null; let trimmed = null; let picked; let done = { rest: [], reason: null };
  try {
    try {
      ({ pw, key: pwKey } = await takeWorker(src.bytes, { cfg: service.cfg, timeoutMs: Math.min(lim.timeoutMs, left()) }));
    } catch (e) {
      // [hwpx-cowork] 2026-12-10 시간 안에 조판하지 못하면 그 문단 앞뒤만 남긴 사본으로 한 쪽을 다시 그린다(§39.1 — 쪽 번호·앞쪽 흐름은 사본 기준).
      // 문단 하나(at) 또는 1쪽만 고른 읽기에서만 — 여러 쪽·쪽 번호로 고른 2쪽 넘는 쪽은 줄일 기준이 없어 그대로 오류
      const one = src.posList ? (src.posList.list.length === 1 && !src.posList.range) : (spec?.pages?.length === 1 && spec.pages[0] === 1 && spec.from == null);
      if (e.code !== 'PREVIEW_TIMEOUT' || !one || left() < 5000) throw e;
      trimmed = await trimAround(src.bytes, src.posList?.list[0]?.ref || 's0/p0');
      if (!trimmed) throw e;
      const { HwpxDoc } = await import('../../engine/doc.js'); const { containerFromBytesSync } = await import('../../engine/toc.js');
      const pos2 = src.posList ? await positionOf(new HwpxDoc(containerFromBytesSync(trimmed.bytes)), trimmed.ref) : null;
      if (left() < 5000) throw e;
      pw = await PageWorker.open(trimmed.bytes, { cfg: service.cfg, timeoutMs: Math.min(lim.timeoutMs, left()) }); pwKey = null;
      picked = { pages: [0] };
      if (pos2 && !pos2.error) { const [pg] = await pw.locate([{ sec: pos2.sec, para: pos2.para }], left()); if (pg >= 0) picked = { pages: [pg] }; }
    }
    picked ??= await pickPages(pw, spec, src.posList, { left, docOf, seenKey });
    if (picked.none) return { content: [{ type: 'text', text: `쪽 그림 · ${whose(src)}\n${picked.none}` }] };
    try {
      done = await pw.render({ pages: picked.pages, mode, widthPx: PREVIEW_WIDTH, until: deadline - 1500, budget: lim },
        { timeoutMs: left(), onImage: (m) => images.push(m) });
    } catch (e) {
      // 시간이 다 돼 작업자를 껐어도 그린 그림은 준다(남은 쪽은 다음 호출)
      if (e.code !== 'PREVIEW_TIMEOUT' || !images.length) throw e;
      const got = new Set(images.flatMap((m) => m.pages));
      done = { rest: picked.pages.filter((p) => !got.has(p)), reason: 'time' };
    }
    if (!images.length) throw fail('PREVIEW_TIMEOUT', `쪽 그림을 ${secText(lim.totalMs)} 안에 그리지 못했습니다`);
  } catch (e) {
    // [hwpx-cowork] 2026-12-11 오류 자리: 문단으로 쪽을 고른 읽기면 그 at 을 앞에
    if (e instanceof ServiceError) throw e;
    if (e.code === 'PAGE_RANGE') throw new ServiceError('PAGE_RANGE', e.message);
    throw new ServiceError(e.code || 'PREVIEW_FAILED', e.message, e.code === 'PREVIEW_UNAVAILABLE' ? 501 : 500);
  } finally { giveBack(pwKey, pw); }

  if (!trimmed) markSeen(seenKey, images.flatMap((m) => m.sigs || []));
  const N = pw.pages;
  const shown = images.flatMap((m) => m.pages).map((p) => p + 1);
  const one = src.posList && src.posList.list.length === 1 && !src.posList.range ? src.posList.list[0] : null;
  const how = mode === 'sheet'
    ? `모아 보기(회색 16단계 · 쪽마다 가로 ${SHEET_TILE}px · ${SHEET_COLS * SHEET_ROWS}쪽씩 한 장 — 칸 위 띠에 쪽 번호)`
    : `자세히 보기(컬러 · 쪽마다 가로 ${images[0]?.width ?? PREVIEW_WIDTH}px 한 장)`;
  const lines = [
    `쪽 ${compact(shown)}/${N}${one && !trimmed ? ` · [${one.ref}] 이 시작하는 쪽` : ''} · ${how} · ${whose(src)}`,
    images.length > 1 || mode === 'sheet' ? images.map((m, i) => `그림 ${i + 1} = 쪽 ${compact(m.pages.map((p) => p + 1))}`).join(' · ') : '',
    picked.note || '',
    `${ENGINE_NOTE}${src.tracked ? ' 처리하지 않은 변경 추적이 있어 지운 글도 보일 수 있다.' : ''}`,
  ];
  if (!trimmed) {
    // 쪽 → 첫 문단(다음에 at= 으로 고르게). 사본(dry_run·pending)이면 주소는 사본의 것
    try {
      const { physRefs } = await import('./page-facts.js');
      const R = physRefs(await docOf());
      const firsts = images.flatMap((m) => m.pages.map((p, k) => [p, m.firsts?.[k]]));
      const parts = firsts.filter(([, f]) => f).map(([p, f]) => `${p + 1} ${R.ref(f[0], f[1]) || '?'}${f[2] ? '(이어짐)' : ''}`);
      if (parts.length) lines.push(`쪽 → 첫 문단${src.copy ? '(사본 주소)' : src.att ? '(첨부 주소)' : ''}: ${parts.join(' · ')}`);
    } catch { /* 주소 잇기는 덤 */ }
  }
  if (trimmed) lines.push(`문서가 커서 ${Math.round(lim.timeoutMs / 1000)}초 안에 못 그려 [${src.posList?.list[0]?.ref || 's0/p0'}] 앞뒤 문단만 남긴 사본으로 다시 그렸다(본문 ${trimmed.cut}문단을 뺌 — 쪽 번호·앞쪽 흐름은 사본 기준). 다른 자리는 at 으로 고른다`);
  if (picked.outside?.length) lines.push(`범위 밖 쪽 ${compact(picked.outside)} 은 뺐다 — 이 문서는 ${N}쪽(1~${N})`);
  const rest = (done.rest || []).map((p) => p + 1);
  const detailTail = mode === 'color' ? ', detail=true' : '';
  if (rest.length) {
    const why = done.reason === 'time' ? `시간(${secText(lim.totalMs)}) 안에 다 그리지 못해` : `한 호출 크기(그림 어림 ${Math.round(lim.tokens / 1000)}천 토큰·PNG ${mbText(lim.bytes)})를 넘어`;
    lines.push(`남은 쪽 ${compact(rest)} — ${why} 앞쪽부터 담았다. 나머지: read(view='preview', id='${idHead(src)}${compact(rest)}'${detailTail}${src.tail})`);
  }
  if (mode === 'sheet' && !trimmed) lines.push(`자세히 보기(오타·글자 모양·작은 차이 — 컬러 가로 ${PREVIEW_WIDTH}px, 쪽마다 한 장): read(view='preview', id='${idHead(src)}쪽', detail=true${src.tail})`);
  return { content: [{ type: 'text', text: lines.filter(Boolean).join('\n') }, ...images.map((m) => ({ type: 'image', mimeType: 'image/png', data: Buffer.from(m.png).toString('base64') }))] };
}

/** service.agentRead(view='pages') 몸통 — 쪽 사실표(글). id·at 은 보일 쪽을 고른다(없으면 모두) */
export async function readPageFacts(service, id, { at = null, item = null, status = null, dryRunId = null, user = null } = {}) {
  const { ServiceError } = await import('../service.js');
  const { spec, aid } = specOf(item, at);
  if (spec?.error) throw new ServiceError('BAD_ARGS', `view='pages' 의 id: ${spec.aid ? ATT_PAGE(spec.aid) : spec.error}`);
  if (spec?.changed) throw new ServiceError('BAD_ARGS', "view='pages' 의 id 는 쪽 범위·'all'·'flagged' 다('changed' 는 view='preview' 에서)");
  if (spec && at != null && at !== '') throw new ServiceError('BAD_ARGS', "view='pages' 는 id(쪽)와 at(문단) 가운데 하나만 줍니다");
  const src = await pageSource(service, id, { at, status, dryRunId, user, view: 'pages', aid });
  const lim = limitsOf(service.cfg);
  const deadline = Date.now() + lim.totalMs;
  const left = () => Math.max(1, deadline - Date.now());
  const { HwpxDoc } = await import('../../engine/doc.js'); const { containerFromBytesSync } = await import('../../engine/toc.js');
  const { buildFacts, factsText } = await import('./page-facts.js');
  let pw = null; let pwKey = null; let facts; let pick = null; let picked = null;
  try {
    ({ pw, key: pwKey } = await takeWorker(src.bytes, { cfg: service.cfg, timeoutMs: Math.min(lim.timeoutMs, left()) }));
    facts = buildFacts(await pw.facts(left()), new HwpxDoc(containerFromBytesSync(src.bytes)));
    if (spec?.flagged) pick = new Set(facts.flagged);
    else if (spec || src.posList) { picked = await pickPages(pw, spec, src.posList, { left, docOf: null, seenKey: null }); pick = new Set(picked.pages.map((p) => p + 1)); }
  } catch (e) {
    if (e instanceof ServiceError) throw e;
    if (e.code === 'PAGE_RANGE') throw new ServiceError('PAGE_RANGE', e.message);
    throw new ServiceError(e.code || 'PREVIEW_FAILED', e.message, e.code === 'PREVIEW_UNAVAILABLE' ? 501 : 500);
  } finally { giveBack(pwKey, pw); }
  const head = [`쪽 사실표 · 문서 ${facts.pages.length}쪽 · ${whose(src)}${src.copy ? ' (주소는 사본의 것)' : ''}`];
  if (picked?.outside?.length) head.push(`범위 밖 쪽 ${compact(picked.outside)} 은 뺐다 — 이 문서는 ${facts.pages.length}쪽`);
  return { text: factsText(facts, { head, pick, tail: src.tail, idHead: idHead(src) }) };
}

// ── 작업 스레드 ──

/** 회색 16단계(4비트) PNG — 줄마다 None·Sub·Up 가운데 작은 것 */
const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'latin1'); data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length); return out;
}
export function grayPng4(w, h, g) {
  const stride = Math.ceil(w / 2); const raw = Buffer.alloc((stride + 1) * h);
  let prev = new Uint8Array(stride); const cur = new Uint8Array(stride); const sub = new Uint8Array(stride); const up = new Uint8Array(stride);
  const score = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] < 128 ? a[i] : 256 - a[i]; return s; };
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let i = 0; i < stride; i++) cur[i] = (g[o + 2 * i] << 4) | (2 * i + 1 < w ? g[o + 2 * i + 1] : 0);
    for (let i = 0; i < stride; i++) { sub[i] = (cur[i] - (i ? cur[i - 1] : 0)) & 255; up[i] = (cur[i] - prev[i]) & 255; }
    const c = [[0, cur], [1, sub], [2, up]].map(([f, a]) => [f, a, score(a)]).sort((a, b) => a[2] - b[2])[0];
    const at = y * (stride + 1); raw[at] = c[0]; raw.set(c[1], at + 1);
    prev = Uint8Array.from(cur);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 4; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// 쪽 번호 띠의 숫자(3×5 점, 두 배로)
const DIGITS = ['111101101101111', '010110010010111', '111001111100111', '111001111001111', '101101111001001', '111100111001111', '111100111101111', '111001001001001', '111101111101111', '111101111001111'];
function drawNumber(buf, W, x0, y0, text, level = 0) {
  let x = x0;
  for (const ch of text) {
    const bits = DIGITS[ch.charCodeAt(0) - 48];
    if (bits) for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (bits[r * 3 + c] === '1') for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) buf[(y0 + r * 2 + dy) * W + x + c * 2 + dx] = level;
    x += 8;
  }
}

async function runWorker() {
  const { bytes, fonts, engine, resvg, pkg } = workerData;
  globalThis.measureTextWidth ??= (font, text) => String(text).length * 10;   // 조판은 엔진 안 글꼴 폭 표로 잰다(server/toc-engine.js 와 같은 스텁)
  let d = null; let N = null; let infos = []; let Resvg = null; let fontBuffers = null; let facts0 = null;
  const svgs = new Map(); const sigMemo = new Map(); let svgChars = 0;
  const svgOf = (p) => {
    if (svgs.has(p)) return svgs.get(p);
    const s = d.renderPageSvg(p);
    if (svgChars < 200e6) { svgs.set(p, s); svgChars += s.length; }
    return s;
  };
  const sigOf = (p) => { if (!sigMemo.has(p)) sigMemo.set(p, crypto.createHash('sha1').update(svgOf(p)).digest('hex').slice(0, 20)); return sigMemo.get(p); };
  let facts = null;
  const parasMemo = new Map(); let foreign = null;
  const parasOf = async (p) => {
    if (!parasMemo.has(p)) {
      // [hwpx-cowork] 2026-12-30 쪽 사실표(view='pages')와 같은 판정으로 — PDF 를 바꾼 문서는 앞 쪽 문단에 붙은 개체가 쪽마다 있어 모든 쪽이 's0/p0(이어짐)'으로 나왔다
      const { pageParas, foreignControl, paraFirsts } = await import('./page-facts.js'); foreign ??= foreignControl(paraFirsts(d)); parasMemo.set(p, pageParas(d, p, foreign));
    }
    return parasMemo.get(p);
  };
  const firstOf = async (p) => {
    const list = [...(await parasOf(p)).values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (!list.length) return null;
    const [sec, para, cs] = list[0];
    return [sec, para, cs > 0 || (p > 0 && (await parasOf(p - 1)).has(`${sec}/${para}`))];
  };
  const initResvg = async () => {
    if (Resvg) return;
    const R = await import(pathToFileURL(require.resolve('@resvg/resvg-wasm')).href);
    const api = R.initWasm ? R : R.default;
    await api.initWasm(resvg); Resvg = api.Resvg;
    fontBuffers = [];
    for (const f of fonts) { try { fontBuffers.push(new Uint8Array(fs.readFileSync(f))); } catch { /* 없는 글꼴은 건너뛴다 */ } }
    // [hwpx-cowork] 2026-12-19 칠할 글꼴 사실(이름·굵은 꼴) — 없는 글꼴의 계열 대체·합성 굵기(server/mcp2/preview-paint.js). 끄기 HWPX_PREVIEW_PAINT=0
    facts0 = process.env.HWPX_PREVIEW_PAINT === '0' ? null : paintFacts(fontBuffers);
  };
  /** resvg 로 칠할 SVG — 글자 자리는 엔진 그대로, 칠할 글꼴·합성 굵기만 편집기와 맞춘다 */
  const paintSvgOf = (p) => (facts0 ? prepareSvgForResvg(svgOf(p), facts0).svg : inlineSvgImages(svgOf(p)));
  const tileSize = (p) => { const i = infos[p]; const sc = Math.min(SHEET_TILE / i.w, SHEET_TILE_H / i.h); return [Math.max(40, Math.round(i.w * sc)), Math.max(40, Math.round(i.h * sc))]; };
  const sheetSize = (sizes) => {
    const cols = Math.min(SHEET_COLS, sizes.length); const rows = Math.ceil(sizes.length / cols);
    const cw = Math.max(...sizes.map((s) => s[0])) + 2; const ch = Math.max(...sizes.map((s) => s[1])) + 2;
    return { cols, cw, ch, W: SHEET_GAP + cols * (cw + SHEET_GAP), H: SHEET_GAP + rows * (SHEET_LABEL + ch + SHEET_GAP) };
  };
  const grayTile = (p) => {
    const [tw] = tileSize(p);
    const r = new Resvg(paintSvgOf(p), { font: { fontBuffers, defaultFontSize: 16 }, fitTo: { mode: 'width', value: tw }, background: 'white', shapeRendering: 2, textRendering: 1, imageRendering: 0 });
    const img = r.render(); const w = img.width, h = img.height; const px = img.pixels; img.free(); r.free();
    const g = new Uint8Array(w * h);
    for (let i = 0, o = 0; i < g.length; i++, o += 4) g[i] = Math.round(((px[o] * 299 + px[o + 1] * 587 + px[o + 2] * 114) / 1000) * 15 / 255);
    return { p, w, h, g };
  };
  const sheetOf = (tiles) => {
    const { cols, cw, ch, W, H } = sheetSize(tiles.map((t) => [t.w, t.h]));
    const buf = new Uint8Array(W * H).fill(SHEET_BG);
    tiles.forEach((t, i) => {
      const x0 = SHEET_GAP + (i % cols) * (cw + SHEET_GAP); const y0 = SHEET_GAP + Math.floor(i / cols) * (SHEET_LABEL + ch + SHEET_GAP);
      drawNumber(buf, W, x0 + 1, y0 + 2, String(t.p + 1));
      const by = y0 + SHEET_LABEL;
      for (let x = x0; x < x0 + t.w + 2; x++) { buf[by * W + x] = SHEET_EDGE; buf[(by + t.h + 1) * W + x] = SHEET_EDGE; }
      for (let y = by; y < by + t.h + 2; y++) { buf[y * W + x0] = SHEET_EDGE; buf[y * W + x0 + t.w + 1] = SHEET_EDGE; }
      for (let y = 0; y < t.h; y++) buf.set(t.g.subarray(y * t.w, (y + 1) * t.w), (by + 1 + y) * W + x0 + 1);
    });
    return { png: grayPng4(W, H, buf), width: W, height: H };
  };
  const colorPage = (p, widthPx) => {
    const svg = paintSvgOf(p);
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
    return { png, width, height };
  };

  const handle = async (cmd) => {
    if (cmd.type === 'open') {
      const E = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
      E.initSync({ module: engine });
      d = new E.HwpDocument(new Uint8Array(bytes));
      N = d.pageCount();
      infos = Array.from({ length: N }, (_, p) => { let i = {}; try { i = JSON.parse(d.getPageInfo(p)) || {}; } catch { i = {}; } return { w: Number(i.width) || 794, h: Number(i.height) || 1123, shown: i.pageNumber ?? p + 1, sec: i.sectionIndex ?? 0 }; });
      return { pages: N, infos };
    }
    if (cmd.type === 'locate') {
      return { pages: cmd.positions.map((pos) => { try { const r = JSON.parse(d.getPageOfPosition(pos.sec, pos.para)); return r?.ok ? r.page : -1; } catch { return -1; } }) };
    }
    if (cmd.type === 'facts') {
      if (!facts) { const { rawFacts } = await import('./page-facts.js'); facts = rawFacts(d); }
      return { facts };
    }
    if (cmd.type === 'sigs') return { sigs: Array.from({ length: N }, (_, p) => sigOf(p)) };
    if (cmd.type === 'render') {
      await initResvg();
      const pages = cmd.pages.filter((p) => Number.isInteger(p) && p >= 0 && p < N);
      const budget = cmd.budget || {}; const until = Number(cmd.until) || Infinity;
      let usedT = 0, usedB = 0, sent = 0; let reason = null; const done = new Set();
      const over = (t, b) => sent > 0 && (usedT + t > budget.tokens || usedB + b > budget.bytes);
      const late = () => Date.now() > until;
      const send = async (img, list) => {
        const firsts = []; for (const p of list) firsts.push(await firstOf(p));
        usedT += imageTokens(img.width, img.height); usedB += img.png.length; sent++;
        for (const p of list) done.add(p);
        parentPort.postMessage({ type: 'image', png: img.png, width: img.width, height: img.height, pages: list, sigs: list.map(sigOf), firsts, tokens: imageTokens(img.width, img.height) });
      };
      if (cmd.mode === 'sheet') {
        const per = SHEET_COLS * SHEET_ROWS;
        for (let i = 0; i < pages.length && !reason; i += per) {
          const group = pages.slice(i, i + per);
          const est = sheetSize(group.map(tileSize));
          if (over(imageTokens(est.W, est.H), 0)) { reason = 'budget'; break; }
          const tiles = [];
          for (const p of group) {
            if (late() && (sent > 0 || tiles.length > 0)) { reason = 'time'; break; }
            tiles.push(grayTile(p));
          }
          if (!tiles.length) break;
          const img = sheetOf(tiles);
          if (over(0, img.png.length)) { reason = 'budget'; break; }
          await send(img, tiles.map((t) => t.p));
        }
      } else {
        for (const p of pages) {
          if (late() && sent > 0) { reason = 'time'; break; }
          const img = colorPage(p, cmd.widthPx);
          if (over(imageTokens(img.width, img.height), img.png.length)) { reason = 'budget'; break; }
          await send(img, [p]);
        }
      }
      return { rest: pages.filter((p) => !done.has(p)), reason };
    }
    throw fail('PREVIEW_FAILED', `모르는 명령: ${cmd?.type}`);
  };

  parentPort.on('message', async (cmd) => {
    try { parentPort.postMessage({ type: 'ok', ...(await handle(cmd)) }); }
    catch (e) { parentPort.postMessage({ type: 'error', code: e?.code || 'PREVIEW_FAILED', message: String(e?.message || e).slice(0, 300), pages: N }); }
  });
}

// [2026-12-23] 최상위 await 를 쓰지 않는다: 답을 받은 쪽이 바로 terminate() 하는 순간 모듈 평가가 끝나면 Node 24 가 통째로 죽는다(V8 "Check failed: (location_) != nullptr" — 앱 묶음에서 그림 25장에 거의 늘 재현, server/figure-svg-worker.js — 이 꼴로 바꾼 뒤 360장에 0번)
if (!isMainThread && workerData?.kind === WORKER_KIND) void runWorker();
