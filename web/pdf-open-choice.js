// [hwpx-cowork] 2026-12-08 PDF 를 고를 때(문서함 [파일 올리기] · 위쪽 막대 [파일 열기]) 어떻게 열지 묻는 창.
// 서버가 /api/config features.pdfConvert 를 알려 줄 때만(server/pdf-convert.js — PDF 가져오기를 켠 따로 빌드한 엔진으로 서버에서 바꾼다).
// [한글 문서(HWPX)로 바꾸기] = POST /api/docs 에 PDF 를 보내며 머리글 x-convert: hwpx → 편집 우선 HWPX 문서가 생긴다(원본 PDF 는 따로 남지 않는다).
// [PDF 그대로 보기] = 지금처럼 office(GenOffice) PDF 문서 — 그 판이 PDF 를 열 수 있을 때만 보인다. 꼴은 기관 서식 스타일 확인 창(agency-macro-menu.js confirmStylePlace)과 같다.
// 2026-12-08 오후: 변환 엔진이 실패하면(서버가 editable·fidelity 둘 다 못 바꾸면) 브라우저가 pdf.js 로 쪽을 그려 '쪽마다 그림 한 장'
// 한글 문서로 연다(x-convert: pages → server/pdf-pages.js) — 서버가 features.pdfPages 를 알려 줄 때만(그 전 서버면 지금 그대로).
// 2026-12-21 'OCR 로 글자 읽기' 칸(사용자 지시 — PDF 불러올 때 OCR 로 불러올지 개인이 고른다): 서버가 features.pdfOcr 를 알릴 때만 보이고,
// 고른 값은 이 브라우저에 사람마다 기억한다(localStorage hwpx.pdfOcr:<이름>). 켜면 변환 머리글 x-pdf-ocr: 1 — 서버가 글자를 그림(윤곽)으로 그린 PDF 의 글을
// PaddleOCR 한국어 모델로 읽어 글로 넣는다(engine/pdf2/ocrrows.js). 기본 끔.
// [hwpx-cowork] 2026-12-29 [PPTX로 바꾸기]: 서버가 features.pdfPptx 에 'pdf2'(우리 엔진)를 알릴 때 단추 하나. POST /api/office 에 PDF 를 보내며
// 머리글 x-convert: pptx → 쪽마다 슬라이드 한 장인 PPTX 문서(server/pdf-pptx.js). 처음에는 방식 1(GenOffice 변환기)·방식 2 두 단추였다 — 같은 날 사용자 결정으로 방식 2 만 남겼다.
import { state, api } from './util.js';

const feats = () => state.config?.features || {};
export const pdfConvertOn = () => !!(feats().pdfConvert || feats().pdfPages);
export const isPdfName = (name) => /\.pdf$/i.test(String(name || '').trim());
/** 파일 고르기 accept 에 더할 것 — 바꾸기가 켜졌는데 PDF 가 아직 목록에 없으면 ',.pdf' */
export const pdfAccept = (accept = '') => (pdfConvertOn() && !/(^|,)\.pdf(,|$)/i.test(String(accept)) ? ',.pdf' : '');

/** PPTX 로 바꿀 수 있나 — 서버가 우리 엔진(pdf2)을 알린 때 */
const pptxOn = () => { const on = feats().pdfPptx; return Array.isArray(on) && on.includes('pdf2'); };

const ocrKey = () => `hwpx.pdfOcr:${state.me?.name || ''}`;
/** 'OCR 로 글자 읽기'를 켰나(서버가 할 수 있고 이 사람이 켜 둔 때) */
export const pdfOcrOn = () => { if (!feats().pdfOcr) return false; try { return localStorage.getItem(ocrKey()) === '1'; } catch { return false; } };
const setPdfOcr = (on) => { try { if (on) localStorage.setItem(ocrKey(), '1'); else localStorage.removeItem(ocrKey()); } catch { /* 저장 못 함 — 이번만 */ } };

/** 고른 PDF 들을 어떻게 열까 → 'hwpx' | 'view' | 'pptx' | null(취소). 한 번에 고른 PDF 는 한 번만 묻는다 */
// practice = 튜토리얼 연습(tutorial-modules/pdf-convert.js) — 안내 카드(.tour z-index 9000)가 이 창 위에 보이게 창을 그 아래에 둔다
export function askPdfOpen({ names, canView, practice = false }) {
  return new Promise((resolve) => {
    const list = (names || []).map((n) => String(n || '').split(/[\\/]/).pop());
    const back = document.createElement('div'); back.className = 'agency-style-backdrop'; if (practice) back.style.zIndex = '8990';
    const box = document.createElement('div'); box.className = 'agency-style-dialog'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'pdf-open-title'); box.dataset.testid = 'pdf-open-choice';
    const h = document.createElement('h2'); h.id = 'pdf-open-title'; h.textContent = 'PDF 열기';
    const p = document.createElement('p');
    p.textContent = list.length > 1 ? `PDF ${list.length}개를 어떻게 열까요?` : '이 PDF 를 어떻게 열까요?';
    const files = document.createElement('p'); files.className = 'agency-style-names';
    files.textContent = list.slice(0, 5).join(' · ') + (list.length > 5 ? ` 외 ${list.length - 5}개` : '');
    const note = document.createElement('p'); note.className = 'agency-style-note';
    note.textContent = (feats().pdfConvert
      ? '한글 문서로 바꾸면 본문은 이어지는 글로, 그 밖의 것은 쪽 위 제자리에 놓여 고칠 수 있습니다. 원본과 모양이 조금 다를 수 있고, 원본 PDF 는 따로 남지 않습니다.'
        + (feats().pdfPages ? ' 글로 바꾸지 못하는 PDF 는 쪽 모양 그대로 그림으로 넣습니다(글은 고칠 수 없습니다).' : '')
      : '한글 문서로 바꾸면 쪽마다 원본 모양 그대로 그림으로 들어갑니다(글은 고칠 수 없습니다). 원본 PDF 는 따로 남지 않습니다.')
      + (canView ? ' PDF 그대로 보기는 원본 그대로 보여 주지만 글을 고칠 수는 없습니다.' : '')
      + (pptxOn() ? ' 프레젠테이션(PPTX)으로 바꾸면 쪽마다 슬라이드 한 장이 됩니다.' : '');
    // OCR 칸 — 한글 문서로 바꿀 때만 쓰인다(PDF 그대로 보기에는 상관없다)
    let ocr = null;
    if (feats().pdfConvert && feats().pdfOcr) {
      const lab = document.createElement('label'); lab.className = 'pdf-open-ocr'; lab.dataset.testid = 'pdf-open-ocr';
      ocr = document.createElement('input'); ocr.type = 'checkbox'; ocr.checked = pdfOcrOn(); ocr.dataset.testid = 'pdf-open-ocr-check';
      const t = document.createElement('span'); t.className = 'pdf-open-ocr-text';
      const b = document.createElement('b'); b.textContent = 'OCR 로 글자 읽기';
      const s = document.createElement('small'); s.textContent = '글자가 그림(윤곽선)으로 그려진 PDF 의 글을 읽어 고칠 수 있는 글로 넣습니다. 바꾸는 데 시간이 더 걸립니다.';
      t.append(b, s); lab.append(ocr, t);
      box.append(lab);
    }
    // PPTX 단추 — 기존 단추 줄 위의 따로 줄(네 단추를 한 줄에 두면 창 폭을 넘는다)
    const pptx = [];
    if (pptxOn()) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'PPTX로 바꾸기'; b.dataset.testid = 'pdf-open-pptx';
      b.onclick = () => done('pptx');
      const r = document.createElement('div'); r.className = 'agency-style-actions'; r.append(b); box.append(r);
      pptx.push(b);
    }
    const row = document.createElement('div'); row.className = 'agency-style-actions';
    const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = '취소'; cancel.dataset.testid = 'pdf-open-cancel';
    const view = canView ? document.createElement('button') : null;
    if (view) { view.type = 'button'; view.textContent = 'PDF 그대로 보기'; view.dataset.testid = 'pdf-open-view'; }
    const hwpx = document.createElement('button'); hwpx.type = 'button'; hwpx.className = 'primary'; hwpx.textContent = '한글 문서(HWPX)로 바꾸기'; hwpx.dataset.testid = 'pdf-open-hwpx';
    const order = [cancel, view, hwpx].filter(Boolean);
    row.append(...order); box.prepend(h, p, files, note); box.append(row); back.append(box);   // 차례: 제목·글·파일·안내·(OCR 칸)·단추
    order.unshift(...pptx);
    if (ocr) order.unshift(ocr);   // Tab 차례: OCR 칸 → PPTX 단추 → 취소 → … → 바꾸기
    const before = document.activeElement;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); back.remove(); try { before?.focus?.(); } catch { /* 없음 */ } resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        const i = order.indexOf(document.activeElement);
        order[(i < 0 ? 0 : i + (e.shiftKey ? order.length - 1 : 1)) % order.length].focus();
      }
    };
    cancel.onclick = () => done(null); hwpx.onclick = () => { if (ocr) setPdfOcr(ocr.checked); done('hwpx'); }; if (view) view.onclick = () => done('view');
    back.addEventListener('mousedown', (e) => { if (e.target === back) done(null); });
    document.addEventListener('keydown', onKey, true);
    document.body.append(back); hwpx.focus();
  });
}

// ── PDF → 한글 문서(HWPX) 올리기: 서버 변환 → 실패하면 쪽 그림 ──
// 쪽 그림으로 넘어가지 않는 실패: 암호(pdf.js 도 못 연다)·크기 한도·다른 변환 중·권한·로그인
const NO_PAGES_FALLBACK = new Set(['PDF_LOCKED', 'TOO_LARGE', 'BUSY', 'FORBIDDEN', 'NOT_FOUND', 'SESSION_EXPIRED', 'UNAUTHORIZED']);
const fallbackOk = (err) => !!feats().pdfPages && !NO_PAGES_FALLBACK.has(err?.code) && err?.status !== 401 && err?.status !== 403 && err?.status !== 413;

/**
 * PDF(ArrayBuffer)를 한글 문서로 올린다 → 서버의 문서 요약(+ asPages: 쪽 그림으로 만들었으면 true).
 * headers = 올릴 자리·파일 이름(x-file-name) 머리글. onStep(글) = 단추에 보일 진행 글('쪽 그림 3/20').
 */
export async function uploadPdfAsHwpx(body, headers, { onStep } = {}) {
  if (feats().pdfConvert) {
    try { return await api('/api/docs', { method: 'POST', body, raw: true, headers: { ...headers, 'x-convert': 'hwpx', ...(pdfOcrOn() ? { 'x-pdf-ocr': '1' } : {}) } }); }
    catch (err) { if (!fallbackOk(err)) throw err; }
  } else if (!feats().pdfPages) throw Object.assign(new Error('이 서버는 PDF 를 한글 문서로 바꾸지 못합니다'), { code: 'NOT_READY' });
  const pack = await renderPdfPages(body, { onStep });
  const doc = await api('/api/docs', { method: 'POST', body: pack, raw: true, headers: { ...headers, 'x-convert': 'pages' } });
  return { ...doc, asPages: true };
}

/**
 * PDF 를 PPTX 문서로 올린다 → 서버의 office 문서(+ converted { engine, pages, ms }).
 * 머리글 x-pdf-pptx-engine: pdf2 는 길이 둘이던 앞 판 서버가 다른 길을 고르지 않게 보낸다(새 서버는 pdf2 만 받는다).
 * where = 문서함 자리({ space, owner, folderId }) — genoffice-lib.js uploadOfficeBytes 와 같은 쿼리.
 */
export function uploadPdfAsPptx(body, where, name) {
  const q = where?.folderId ? `folderId=${encodeURIComponent(where.folderId)}` : `space=${where?.space === 'public' ? 'public' : 'private'}`;
  return api(`/api/office?${q}`, { method: 'POST', body, raw: true, headers: { 'x-file-name': encodeURIComponent(String(name || 'document.pdf')), 'x-convert': 'pptx', 'x-pdf-pptx-engine': 'pdf2' } });
}

let pdfjsLoad = null;
const pdfjs = () => (pdfjsLoad ??= import('/vendor/pdfjs/pdfjs.mjs').catch((e) => { pdfjsLoad = null; throw e; }));
const PAGE_LONG_PX = 2000;     // 쪽 긴 변 화소(A4 ≈ 170dpi) — 글이 읽히고 90쪽 문서도 수십 MB 안쪽
const JPEG_QUALITY = 0.9;

/** PDF → 쪽 그림 묶음(server/pdf-pages.js parsePagesPayload 의 꼴 — [4바이트 머리 길이][머리 JSON][JPEG…]) */
export async function renderPdfPages(bytes, { onStep } = {}) {
  let lib;
  try { lib = await pdfjs(); } catch (e) { throw Object.assign(new Error(`PDF 쪽을 그릴 도구(pdf.js)를 읽지 못했습니다: ${e?.message || e}`), { code: 'NOT_READY' }); }
  let doc;
  try {
    doc = await lib.getDocument({
      data: new Uint8Array(bytes.slice(0)), cMapUrl: '/vendor/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/vendor/pdfjs/standard_fonts/', wasmUrl: '/vendor/pdfjs/wasm/', isEvalSupported: false,
    }).promise;
  } catch (e) {
    const locked = e?.name === 'PasswordException';
    throw Object.assign(new Error(locked ? '암호가 걸린 PDF 는 열 수 없습니다' : `PDF 를 읽지 못했습니다: ${e?.message || e}`), { code: locked ? 'PDF_LOCKED' : 'BAD_FILE' });
  }
  try {
    const pages = []; const blobs = [];
    const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { alpha: false });
    for (let i = 1; i <= doc.numPages; i++) {
      onStep?.(`쪽 그림 ${i}/${doc.numPages}`);
      const page = await doc.getPage(i);
      const base = page.getViewport({ scale: 1 });   // pt(회전 반영)
      const scale = PAGE_LONG_PX / Math.max(base.width, base.height);
      const vp = page.getViewport({ scale });
      canvas.width = Math.max(1, Math.round(vp.width)); canvas.height = Math.max(1, Math.round(vp.height));
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' }).promise;
      const blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('쪽 그림을 만들지 못했습니다'))), 'image/jpeg', JPEG_QUALITY));
      pages.push({ w: +base.width.toFixed(3), h: +base.height.toFixed(3), px: [canvas.width, canvas.height], type: 'jpeg', len: blob.size });
      blobs.push(blob);
      page.cleanup?.();
      await new Promise((r) => setTimeout(r, 0));   // 화면이 멈추지 않게 쪽마다 한 번 쉰다
    }
    const head = new TextEncoder().encode(JSON.stringify({ v: 1, pages }));
    const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, head.length);
    return await new Blob([len, head, ...blobs]).arrayBuffer();
  } finally { doc.destroy?.(); }
}
