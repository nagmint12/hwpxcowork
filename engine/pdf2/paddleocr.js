// [hwpx-cowork] 2026-12-21 PaddleOCR 한국어 글자 인식(사용자 지시 'PaddleOCR 한국어 모델(cls 끔)을 별도로 넣어줘 … PDF 불러올 때 개인이 선택').
// 모델: korean_PP-OCRv5_mobile_rec(PaddleOCR, Apache-2.0 — ONNX 변환본, vendor/paddleocr/korean/ — README 참고). 실행: onnxruntime-web(MIT, WASM —
// 네이티브 바이너리가 없어 서버·설치 앱·APK 에서 같다). 글자 찾기(det)·줄 뒤집힘 판정(cls)은 쓰지 않는다 — 줄은 PDF 윤곽에서 이미 알고(ocrrows.js),
// cls(중국어 모델)는 멀쩡한 한글 줄을 뒤집어 깨진 글을 냈다(artifacts/ocr-eval-20261221 — 끄면 글자 재현율 0.70 → 0.99).
// recognize(images) — images = [{ rgba: Uint8Array(RGBA), width, height }](흰 바탕 검은 글 한 줄, 높이는 아무거나 — 48 로 맞춘다)
//   → [{ text, score(글자 확률 평균), chars: [{ ch, x0, x1, p }] }] — x0·x1 = 그 글자를 낸 시간 칸의 입력 그림 x(px, 원래 폭 기준).
// 못 쓰면(모델·런타임 없음, 읽기 실패) paddleAvailable() = false, recognize 는 예외를 던진다(부르는 쪽이 예전 길로).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
/** 모델 폴더 — HWPX_COWORK_OCR_MODEL_DIR 이 있으면 그곳(묶은 앱 등) */
export const modelDir = () => path.resolve(process.env.HWPX_COWORK_OCR_MODEL_DIR || path.join(root, 'vendor', 'paddleocr', 'korean'));
const H = 48;                 // PP-OCRv5 인식 모델 입력 높이
const MAX_W = 3200;           // 한 줄 그림 최대 폭(px) — 넘으면 줄여 넣는다

let ortResolved;
function ortEntry() {
  if (ortResolved !== undefined) return ortResolved;
  try { ortResolved = createRequire(import.meta.url).resolve('onnxruntime-web'); } catch { ortResolved = null; }
  return ortResolved;
}
/** 모델과 런타임이 있는가(파일만 본다 — 띄우지 않는다) */
export function paddleAvailable() {
  const d = modelDir();
  return !!ortEntry() && fs.existsSync(path.join(d, 'rec.onnx')) && fs.existsSync(path.join(d, 'dict.txt'));
}

let loading = null;
async function load() {
  if (!loading) loading = (async () => {
    if (!paddleAvailable()) throw new Error('PaddleOCR 모델 또는 onnxruntime-web 이 없습니다');
    const entry = ortEntry();
    // 'onnxruntime-web' 의 node 진입점(ort.node.min.mjs) — wasm 은 그 dist 폴더에서 읽는다
    const ort = await import(pathToFileURL(entry.replace(/ort\.min\.js$/, 'ort.node.min.mjs')).href).catch(() => import('onnxruntime-web'));
    ort.env.wasm.numThreads = 1;            // 변환 작업자 하나 = 코어 하나(PC CPU 상한 — 동시에 다른 변환은 돌지 않는다)
    ort.env.logLevel = 'error';
    const d = modelDir();
    const session = await ort.InferenceSession.create(fs.readFileSync(path.join(d, 'rec.onnx')), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    // 글자 사전: 0 = blank, 1..N = dict 줄, N+1 = 빈칸(use_space_char)
    const dict = fs.readFileSync(path.join(d, 'dict.txt'), 'utf8').replace(/\r/g, '').split('\n');
    if (dict.at(-1) === '') dict.pop();
    const keys = ['', ...dict, ' '];
    return { ort, session, keys, input: session.inputNames[0], output: session.outputNames[0] };
  })().catch(e => { loading = null; throw e; });
  return loading;
}

/** RGBA 그림 → 높이 48·폭 비례로 줄이고 (x/255 − 0.5)/0.5 정규화한 CHW Float32 (겹선형 보간) */
function tensorOf(img) {
  const { width: w0, height: h0, rgba } = img;
  let W = Math.max(8, Math.round(w0 * H / h0));
  if (W > MAX_W) W = MAX_W;
  const out = new Float32Array(3 * H * W);
  const sx = w0 / W, sy = h0 / H;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(h0 - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), y1 = Math.min(h0 - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(w0 - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(fx), x1 = Math.min(w0 - 1, x0 + 1), tx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const a = rgba[(y0 * w0 + x0) * 4 + c], b = rgba[(y0 * w0 + x1) * 4 + c], d = rgba[(y1 * w0 + x0) * 4 + c], e = rgba[(y1 * w0 + x1) * 4 + c];
        const v = (a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty;
        // PaddleOCR 은 BGR 순서로 정규화하지만 흑백 글에서는 같다
        out[c * H * W + y * W + x] = (v / 255 - 0.5) / 0.5;
      }
    }
  }
  return { data: out, W };
}

/** 줄 그림들 → 글. 한 줄씩(폭이 제각각이라 묶지 않는다) */
export async function recognize(images) {
  const m = await load();
  const res = [];
  for (const img of images) {
    if (!img?.width || !img?.height) { res.push({ text: '', score: 0, chars: [] }); continue; }
    const { data, W } = tensorOf(img);
    const t = new m.ort.Tensor('float32', data, [1, 3, H, W]);
    const out = (await m.session.run({ [m.input]: t }))[m.output];
    const [, T, C] = out.dims, prob = out.data;
    const chars = [];
    let prev = 0, sum = 0;
    for (let i = 0; i < T; i++) {
      let best = 0, bp = -1;
      for (let k = 0; k < C; k++) { const v = prob[i * C + k]; if (v > bp) { bp = v; best = k; } }
      if (best !== 0 && best !== prev) chars.push({ ch: m.keys[best] ?? '', t0: i, t1: i, p: bp });
      else if (best !== 0 && best === prev && chars.length) { const c = chars.at(-1); c.t1 = i; c.p = Math.max(c.p, bp); }
      prev = best;
    }
    // 시간 칸 → 원래 그림 x(px)
    const k = img.width / T;
    for (const c of chars) { c.x0 = c.t0 * k; c.x1 = (c.t1 + 1) * k; sum += c.p; delete c.t0; delete c.t1; }
    res.push({ text: chars.map(c => c.ch).join(''), score: chars.length ? sum / chars.length : 0, chars });
  }
  return res;
}
