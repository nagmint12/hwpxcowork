// 문서함 다운로드(2026-12-30 사용자 지시 — 문서함에서 바로 받기, 여러 개는 ZIP 하나로).
// 파일은 문서 안 [한글로 저장]과 같은 주소(/api/docs/:id/file?kind=export — 문서 설정대로)에서, Word·PPT·Excel 등은 원본 그대로(/api/office/:id/file) 받는다.
// 그래서 권한 판정·내용이 문서를 열어 받는 것과 같다. ZIP 은 이 브라우저에서 묶는다 — 문서 파일은 이미 눌린 꼴이라 다시 누르지 않고 담기만 한다(STORE).
// 화면(web/app.js)은 받기 함수만 넘긴다: 여기에는 DOM 이 없어 Node 시험이 그대로 부른다(tests/library_download.test.mjs).

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** Windows 에서 쓸 수 있는 파일·폴더 이름(못 쓰는 글자는 _, 끝의 점·빈칸은 지움, 장치 이름은 앞에 _) */
export function safeName(name, fallback = '문서') {
  const s = String(name ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/[. ]+$/, '').trim();
  if (!s) return fallback;
  return /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s) ? `_${s}` : s;
}

/** 같은 자리에 같은 이름이 있으면 ' (2)' 를 붙인다(대소문자만 다른 이름도 같은 이름으로 본다). used = 쓴 경로 모음 */
export function uniquePath(dir, name, used) {
  const m = /^(.*?)(\.[A-Za-z0-9]{1,8})?$/s.exec(name); const stem = m[1] || name; const ext = m[1] ? m[2] || '' : '';
  for (let i = 1; ; i++) {
    const p = `${dir}${i === 1 ? name : `${stem} (${i})${ext}`}`; const k = p.normalize('NFC').toLowerCase();
    if (!used.has(k)) { used.add(k); return p; }
  }
}

/**
 * 고른 항목({ kind:'doc', doc } | { kind:'folder', folder }) → 받을 문서 [{ doc, dir }]. 폴더는 하위 폴더까지, 보이는 문서만.
 * dir = ZIP 안 자리('기획/2026/'), 같은 문서는 한 번만. 이름이 같은 폴더가 둘이면 뒤엣것에 ' (2)'
 */
export function downloadPlan(lib, items) {
  const folders = lib?.folders || []; const docs = lib?.docs || [];
  const out = []; const seen = new Set(); const usedDirs = new Set();
  const add = (doc, dir) => { if (!seen.has(doc.id)) { seen.add(doc.id); out.push({ doc, dir }); } };
  const walk = (f, parent, trail) => {
    if (trail.has(f.id)) return;
    const next = new Set(trail).add(f.id); const dir = `${uniquePath(parent, safeName(f.name, '폴더'), usedDirs)}/`;
    for (const d of docs) if (d.folderId === f.id) add(d, dir);
    for (const c of folders) if (c.parentId === f.id) walk(c, dir, next);
  };
  for (const it of items || []) if (it.kind === 'folder') walk(it.folder, '', new Set()); else if (it.doc) add(it.doc, '');
  return out;
}

/** 응답 머리글의 파일 이름(filename*=UTF-8''…), 없으면 '' */
export function headerFileName(headers) {
  const m = /filename\*=UTF-8''([^;]+)/i.exec(headers?.get?.('content-disposition') || '');
  try { return m ? decodeURIComponent(m[1]) : ''; } catch { return ''; }
}

const dosTime = (v) => {
  const d = v ? new Date(v) : new Date(); const t = Number.isNaN(d.getTime()) || d.getFullYear() < 1980 ? new Date(1980, 0, 1) : d;
  return [(t.getHours() << 11) | (t.getMinutes() << 5) | (t.getSeconds() >> 1), ((t.getFullYear() - 1980) << 9) | ((t.getMonth() + 1) << 5) | t.getDate()];
};

/** ZIP 묶기: add(경로, 바이트, 수정 시각) 을 부른 뒤 finish() → Blob. 이름은 UTF-8, 누르지 않고 담는다. 4GB·65,535개를 넘으면 던진다 */
export function zipWriter({ maxBytes = 0xffffffff, maxFiles = 0xffff } = {}) {
  const parts = []; const central = []; let at = 0; let dirSize = 0; let count = 0;
  const tooBig = () => Object.assign(new Error('한 번에 묶을 수 있는 크기(4GB)를 넘었습니다. 나누어 받아 주세요'), { code: 'ZIP_TOO_BIG' });
  return {
    get count() { return count; },
    add(path, bytes, when) {
      const name = new TextEncoder().encode(path); const [time, date] = dosTime(when); const crc = crc32(bytes);
      if (count >= maxFiles || at + 30 + name.length + bytes.length + dirSize + 46 + name.length + 22 > maxBytes) throw tooBig();
      const common = (v, o) => { v.setUint16(o, 20, true); v.setUint16(o + 2, 0x0800, true); v.setUint16(o + 4, 0, true); v.setUint16(o + 6, time, true); v.setUint16(o + 8, date, true); v.setUint32(o + 10, crc, true); v.setUint32(o + 14, bytes.length, true); v.setUint32(o + 18, bytes.length, true); v.setUint16(o + 22, name.length, true); };
      const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); common(h, 4);
      const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); common(c, 6); c.setUint32(42, at, true);
      parts.push(h.buffer, name, new Blob([bytes])); central.push(c.buffer, name);
      at += 30 + name.length + bytes.length; dirSize += 46 + name.length; count++;
    },
    finish() {
      const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, count, true); e.setUint16(10, count, true); e.setUint32(12, dirSize, true); e.setUint32(16, at, true);
      return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
    },
  };
}

/**
 * 받기: plan 의 문서를 하나씩 받아(서버가 문서마다 사본을 만든다 — 한꺼번에 부르지 않는다) 파일 하나 또는 ZIP 하나로.
 * fetchDoc(doc) → { bytes, headers }. single = 묶지 않고 그 파일 그대로. 받지 못한 문서는 빼고 failed 에 담는다(하나도 못 받으면 blob 없음).
 * → { blob, name, done, failed: [{ doc, error }], tracked: [doc](최종본을 만들지 못해 변경 추적 포함으로 받은 것) }
 */
export async function downloadDocs(plan, { fetchDoc, zipName, single = false, onStep = () => {} }) {
  const failed = []; const tracked = []; const used = new Set(); const zip = single ? null : zipWriter(); let one = null;
  for (const [i, { doc, dir }] of plan.entries()) {
    onStep(i + 1, plan.length);
    let got;
    try { got = await fetchDoc(doc); } catch (error) { failed.push({ doc, error }); continue; }
    const name = safeName(headerFileName(got.headers) || doc.fileName || `${doc.title}.hwpx`);
    if (got.headers?.get?.('X-Export-Fallback')) tracked.push(doc);
    if (single) { one = { blob: new Blob([got.bytes]), name }; break; }
    zip.add(uniquePath(dir, name, used), new Uint8Array(got.bytes), doc.updatedAt);
  }
  if (single) return { blob: one?.blob || null, name: one?.name || '', done: one ? 1 : 0, failed, tracked };
  return { blob: zip.count ? zip.finish() : null, name: `${safeName(zipName)}.zip`, done: zip.count, failed, tracked };
}
