// HWPX 컨테이너(zip) 읽기/쓰기. mimetype 을 맨 앞에 무압축으로 두고 나머지는 deflate.
import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { quote } from './errors.js';   // [hwpx-cowork] 2026-12-11 오류 자리 — 한도를 넘은 자료 이름

const dec = new TextDecoder('utf-8');
const enc = new TextEncoder();
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
// [hwpx-cowork] 2026-12-30 JSZip 은 시각을 세계시로 적는다 — 이 PC 시간대의 1980-01-01 0시는 세계시로 1979년이라 zip 의 연도 칸(1980부터)이 넘쳐 2107-12-31 로 적혔다
const zipDate = () => new Date(Date.UTC(1980, 0, 1));

// JSZip은 읽은 ZipObject를 다시 생성할 때 압축 방식이 같으면 압축 데이터를 재사용한다.
// files는 공개 Map이고 getBytes도 가변 배열을 반환하므로 참조/수정 횟수만 비교하면 안 된다.
const compression = (name, bytes) => !bytes.length || name === 'mimetype' || name === 'version.xml' ? 'STORE' : 'DEFLATE';
const zipOut = () => ({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

/**
 * [hwpx-cowork] 2026-12-11 문서 묶음을 풀 때의 한도(공동 서버를 이상한 파일 하나로 멈추지 않게 — server/upload-guard.js 가 들어올 때 먼저 보고, 여기는 모든 길의 마지막 울타리).
 * 자료 수·자료 하나·합의 풀린 크기는 중앙 목록에서 풀기 전에 보고, 풀 때는 기록한 크기만큼만 푼다(넘으면 크기를 속인 압축 폭탄 — 거절).
 * 정상 HWPX 는 그림을 넣어도 이 값의 몇 분의 일이다.
 */
export const DOC_ZIP_LIMITS = Object.freeze({ files: 20000, entry: 512 * 1024 * 1024, total: 1536 * 1024 * 1024 });
const zipLimitError = (what) => Object.assign(new Error(`문서 묶음이 한도를 넘습니다(${what}) — 열지 않습니다`), { code: 'ZIP_LIMIT' });

/** JSZip 이 읽은 자료 하나를 기록한 크기만큼만 푼다(JSZip 은 크기를 보지 않고 끝까지 푼다). 꼴을 모르면 JSZip 에 맡긴다 */
async function boundedEntryBytes(entry, name = entry?.name ?? '') {
  const d = entry._data;
  const size = d?.uncompressedSize; const raw = d?.compressedContent; const magic = d?.compression?.magic;
  if (Number.isFinite(size) && raw instanceof Uint8Array) {
    if (magic === '\x00\x00') return raw.length > size ? raw.slice(0, size) : raw.slice();
    if (magic === '\x08\x00') {
      let out;
      try { out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }); }
      catch (e) { if (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw zipLimitError(`자료 ${quote(name, 60)} 가 기록한 ${size}바이트보다 크게 풀림`); throw e; }
      return new Uint8Array(out.buffer, out.byteOffset, out.length);
    }
  }
  const out = await entry.async('uint8array');
  if (Number.isFinite(size) && out.length > Math.max(size, 0) && out.length > DOC_ZIP_LIMITS.entry) throw zipLimitError(`자료 하나 ${quote(name, 60)} ${out.length}바이트, 한도 ${DOC_ZIP_LIMITS.entry}바이트`);
  return out;
}

export class HwpxContainer {
  /** @param {Map<string, Uint8Array>} files @param {string[]} order */
  constructor(files, order) { this.files = files; this.order = order; this.revision = 0; this._savedEntries = new Map(); }

  static async load(buffer) {
    // JSZip의 압축 데이터는 입력 버퍼를 참조할 수 있다. 호출자가 원본을 수정해도 안전하게 보관한다.
    const input = ArrayBuffer.isView(buffer)
      ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength).slice()
      : buffer instanceof ArrayBuffer ? buffer.slice(0) : Array.isArray(buffer) ? buffer.slice() : buffer;
    const zip = await JSZip.loadAsync(input);
    const files = new Map(); const order = [];
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir);
    // [2026-12-11] 풀기 전에 중앙 목록 크기로 한도를 보고(DOC_ZIP_LIMITS), 풀 때는 기록한 크기만큼만
    if (names.length > DOC_ZIP_LIMITS.files) throw zipLimitError(`자료 ${names.length}개, 한도 ${DOC_ZIP_LIMITS.files}개`);
    let total = 0;
    for (const name of names) {
      const size = zip.files[name]._data?.uncompressedSize;
      if (!Number.isFinite(size)) continue;
      if (size > DOC_ZIP_LIMITS.entry) throw zipLimitError(`자료 하나 ${quote(name, 60)} ${size}바이트, 한도 ${DOC_ZIP_LIMITS.entry}바이트`);
      if ((total += size) > DOC_ZIP_LIMITS.total) throw zipLimitError(`풀린 크기 합 ${total}바이트(${quote(name, 60)} 까지), 한도 ${DOC_ZIP_LIMITS.total}바이트`);
    }
    for (const name of names) { files.set(name, await boundedEntryBytes(zip.files[name], name)); order.push(name); }
    const container = new HwpxContainer(files, order);
    for (const name of names) container._savedEntries.set(name, { hash: digest(files.get(name)), entry: zip.files[name] });
    return container;
  }

  has(name) { return this.files.has(name); }
  getBytes(name) { return this.files.get(name); }
  getText(name) { const b = this.files.get(name); return b == null ? null : dec.decode(b); }
  setText(name, text) { if (!this.files.has(name)) this.order.push(name); this.files.set(name, enc.encode(text)); this.revision++; }
  setBytes(name, bytes) { if (!this.files.has(name)) this.order.push(name); this.files.set(name, bytes); this.revision++; }
  remove(name) { if (this.files.delete(name)) this.revision++; this.order = this.order.filter((n) => n !== name); }

  /** content.hpf(매니페스트) 순서를 따르는 구역 파일 목록. 없으면 이름순. */
  sectionNames() {
    const hpf = this.getText('Contents/content.hpf');
    const names = [];
    if (hpf) {
      const re = /<opf:item\b[^>]*href="([^"]+)"[^>]*>/g; let m;
      while ((m = re.exec(hpf))) if (/^Contents\/section\d+\.xml$/.test(m[1])) names.push(m[1]);
    }
    if (!names.length) {
      for (const n of this.order) if (/^Contents\/section\d+\.xml$/.test(n)) names.push(n);
      names.sort((a, b) => parseInt(a.match(/\d+/)[0], 10) - parseInt(b.match(/\d+/)[0], 10));
    }
    return names;
  }

  /**
   * 묶음 만들기(save·saveWith 공용) → { zip, hashes }. overrides(이름 → 바이트 또는 글)가 있으면 그 이름은 그 내용으로 싣는다
   * (이 컨테이너에 있는 이름만 — 없는 이름을 더하지 않는다). files·_savedEntries 는 여기서 바꾸지 않는다.
   */
  _pack(overrides) {
    const zip = new JSZip();
    const hashes = new Map();
    // 직접 files.set()으로 추가된 파일도 빠뜨리지 않으며 기존 파일 순서는 유지한다.
    const names = [...new Set(['mimetype', 'version.xml', ...this.order, ...this.files.keys()])];
    for (const name of names) {
      let bytes = this.files.get(name); if (bytes == null) continue;
      const over = overrides?.get(name);
      if (over != null) bytes = typeof over === 'string' ? enc.encode(over) : over;
      const hash = digest(bytes); hashes.set(name, hash);
      const saved = this._savedEntries.get(name);
      const reuse = saved?.hash === hash;
      // 새로 압축하는 배열은 스냅샷으로 분리한다. generateAsync 도중 원본이 바뀌어도
      // 저장 결과와 다음 저장의 비교 해시가 서로 어긋나지 않는다.
      zip.file(name, reuse ? new Uint8Array(0) : Uint8Array.from(bytes), { compression: compression(name, bytes), date: zipDate() });
      if (reuse) {
        // ZipObject를 유지해야 JSZip이 원래 압축 스트림/CRC를 재사용한다.
        // file()은 빈 자리와 상위 폴더를 먼저 만들고, 공개 files에서 entry를 교체한다.
        saved.entry.date = zipDate();
        saved.entry.options.compression = compression(name, bytes);
        zip.files[name] = saved.entry;
      }
    }
    return { zip, hashes };
  }

  async save() {
    const { zip, hashes } = this._pack();
    const output = await zip.generateAsync(zipOut());
    // 변경 파일도 이후 저장에서는 재압축하지 않는다. 여기서는 ZIP 목록만 읽고 압축을 풀지 않는다.
    const savedZip = await JSZip.loadAsync(Uint8Array.from(output));
    const savedEntries = new Map();
    for (const [name, hash] of hashes) savedEntries.set(name, { hash, entry: savedZip.files[name] });
    this._savedEntries = savedEntries;
    return output;
  }

  /**
   * [hwpx-cowork] (2026-11-24 문서 열기 속도) 일부 파일만 바꾼 **사본** 묶음: save() 와 같은 이름·차례·압축으로 묶되 overrides(Map: 이름 → 바이트 또는 글)의
   * 이름은 그 내용으로 싣는다. 이 컨테이너는 그대로다(files·_savedEntries — 다음 save() 가 무엇을 다시 압축할지는 바뀌지 않는다). 바꾸지 않은 파일은
   * 저장해 둔 압축 결과를 그대로 싣는다. 같은 내용을 '저장 → 다시 읽기 → 그 파일만 고쳐 저장'한 것과 같은 바이트가 나온다(tests/viewer_bytes.test.mjs).
   */
  async saveWith(overrides) {
    const { zip } = this._pack(overrides);
    return zip.generateAsync(zipOut());
  }
}
