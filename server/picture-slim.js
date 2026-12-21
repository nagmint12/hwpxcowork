// [hwpx-cowork] 2026-12-18 기관 서식 학습의 그림 줄이기(사용자 지시 '그림 줄이기를 BMP→PNG 변환부터. 그림 크기는 PNG 기준 1MB 를 최대로 한다').
//   slimPictures(docs, { maxBytes, timeoutMs }) → { bmp, scaled, unread } — 문서들의 BinData 그림 파일을 고쳐 쓴다:
//     ① BMP → PNG(무손실 — 실측: 8.4MB BMP → 0.08MB PNG)
//     ② 그래도(또는 원래) 1MB 넘는 그림 → 해상도를 줄인 1MB 안의 PNG(작업 스레드 server/picture-slim-worker.js — resvg)
//   그림 개체(자리·크기·캡션)는 그대로라 문서 모양은 같고 그림 파일만 가볍다. 읽지 못하는 그림(TIFF·WMF·깨진 파일)은 그대로 둔다.
//   샘플 30개 평가: 큰 BMP(로고 8.4MB·통계 그림 49장) 때문에 예시 8MB·뼈대 8MB·묶음 푼 크기 32MB 한도에 걸려 거절되거나(18·19·24·25)
//   회색 자리 그림(server/agency-skill.js shrinkLargePictures)으로 바뀌어 쓴 문서에 그림이 빠졌다(19 로고·24 선 그래프)
import { Worker } from 'node:worker_threads';
import { scan, attr, escapeAttr } from '../engine/xmlscan.js';
import { applyEdits } from '../engine/doc.js';

export const PICTURE_MAX_BYTES = 1048576;
const IMAGE_MIME = /^image\/(?:png|jpe?g|bmp|gif|webp)$/i;
const MANIFEST = 'Contents/content.hpf';

/** 한 문서의 그림 매니페스트 항목 → [{ href, bmp }](같은 파일은 한 번) */
function picturesOf(doc) {
  const hpf = doc.container.getText(MANIFEST) || '';
  const seen = new Map();
  for (const t of scan(hpf).filter((x) => x.name === 'opf:item' && x.attrStart != null)) {
    const href = attr(hpf, t, 'href') || ''; const mime = attr(hpf, t, 'media-type') || '';
    if (!href.startsWith('BinData/') || !IMAGE_MIME.test(mime) || seen.has(href)) continue;
    seen.set(href, { href, bmp: /bmp$/i.test(mime) || /\.bmp$/i.test(href) });
  }
  return [...seen.values()];
}

/** 그림 파일 href 를 새 PNG 로 바꾼다(매니페스트의 그 파일 항목 모두 — href·media-type) */
function replacePicture(doc, href, png) {
  const base = href.replace(/\.[^./]+$/u, '');
  let next = `${base}.png`; let i = 1;
  while (next !== href && doc.container.has(next)) next = `${base}-${i++}.png`;
  doc.container.setBytes(next, png);
  if (next === href) return;
  const hpf = doc.container.getText(MANIFEST) || '';
  const edits = [];
  for (const t of scan(hpf).filter((x) => x.name === 'opf:item' && x.attrStart != null)) {
    if ((attr(hpf, t, 'href') || '') !== href) continue;
    edits.push({ start: t.start, end: t.end, insert: hpf.slice(t.start, t.end)
      .replace(/(\shref=)(["'])[^"']*\2/, (_, prefix) => `${prefix}"${escapeAttr(next)}"`)
      .replace(/(\smedia-type=)(["'])[^"']*\2/, '$1"image/png"') });
  }
  if (edits.length) doc.container.setText(MANIFEST, applyEdits(hpf, edits));
  doc.container.remove(href);
}

/**
 * 문서들의 그림을 줄인다 → { bmp: BMP 를 PNG 로 바꾼 수, scaled: 해상도를 줄인 수, unread: 1MB 넘는데 읽지 못해 그대로 둔 수 }.
 * 할 일이 없으면 작업 스레드를 띄우지 않는다. timeoutMs 를 넘기면 그때까지 받은 그림만 바꾼다
 */
export async function slimPictures(docs, { maxBytes = PICTURE_MAX_BYTES, timeoutMs = 120000 } = {}) {
  const jobs = []; const where = new Map();
  (docs || []).filter(Boolean).forEach((doc, d) => {
    for (const { href, bmp } of picturesOf(doc)) {
      const bytes = doc.container.getBytes(href);
      if (!bytes?.length || (!bmp && bytes.length <= maxBytes)) continue;
      const key = `${d}|${href}`;
      where.set(key, { doc, href });
      jobs.push({ key, bytes: Buffer.from(bytes), bmp });
    }
  });
  const out = { bmp: 0, scaled: 0, unread: 0 };
  if (!jobs.length) return out;
  const results = await new Promise((resolve) => {
    const got = [];
    let worker;
    const finish = () => { clearTimeout(timer); worker?.terminate().catch(() => {}); resolve(got); };
    const timer = setTimeout(finish, timeoutMs);
    try {
      worker = new Worker(new URL('./picture-slim-worker.js', import.meta.url), { workerData: { jobs, maxBytes }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    } catch { finish(); return; }
    worker.on('message', (m) => { if (m?.done) finish(); else if (m?.key) got.push(m); });
    worker.on('error', finish);
    worker.on('exit', finish);
  });
  const done = new Set();
  for (const r of results) {
    const w = where.get(r.key);
    if (!w) continue;
    done.add(r.key);
    if (!r.bytes || !r.how) { out.unread++; continue; }
    replacePicture(w.doc, w.href, Buffer.from(r.bytes));
    if (r.how.includes('bmp')) out.bmp++;
    if (r.how.includes('scaled')) out.scaled++;
  }
  out.unread += jobs.filter((j) => !done.has(j.key)).length;
  return out;
}
