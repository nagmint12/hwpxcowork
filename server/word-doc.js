// [hwpx-cowork] 2026-12-09 .doc(Word 97–2003 바이너리) 본문 글 뽑기 — Node 기본 기능만.
// 이 저장소에는 .doc 를 읽는 길이 없었다(GenOffice 의 file-parse 는 npm word-extractor 를 쓰지만 우리 루트 의존성·GenOffice CLI 묶음에는 없다).
// 길: OLE2 복합 파일(CFB) → WordDocument 스트림의 FIB(fWhichTblStm·ccpText·fcClx/lcbClx) → 0Table|1Table 스트림의 조각 표(Clx → PlcPcd)
//   → 조각마다 8비트(cp1252, fCompressed) 또는 UTF-16LE 글 → 본문(첫 ccpText 글자)만. 머리말·각주·글상자는 뽑지 않는다.
// 조판 부호: 문단 끝 \r → 줄바꿈, 표 칸·줄 끝 \x07 → 탭(줄 끝은 줄바꿈), 필드는 결과 글만(\x13 코드 \x14 결과 \x15), 개체 자리(\x01·\x08) 지움.
// 암호 문서·Word 6/95(FIB 꼴이 다름)는 글 없음 + 까닭.

const ENDOFCHAIN = 0xFFFFFFFE, FREESECT = 0xFFFFFFFF;

/** CFB(복합 파일) 읽기 → { stream(name) → Buffer|null } */
export function openCfb(buf) {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xE011CFD0 || buf.readUInt32LE(4) !== 0xE11AB1A1) throw new Error('OLE 복합 파일이 아닙니다');
  const ss = 1 << buf.readUInt16LE(0x1E); const mss = 1 << buf.readUInt16LE(0x20);
  if (ss !== 512 && ss !== 4096) throw new Error('섹터 크기가 올바르지 않습니다');
  const nFat = buf.readUInt32LE(0x2C), dirStart = buf.readUInt32LE(0x30), cutoff = buf.readUInt32LE(0x38);
  const miniFatStart = buf.readUInt32LE(0x3C), difatStart = buf.readUInt32LE(0x44), nDifat = buf.readUInt32LE(0x48);
  const sector = (n) => { const off = (n + 1) * ss; if (off + ss > buf.length) throw new Error('섹터가 파일 밖'); return buf.subarray(off, off + ss); };
  const maxSectors = Math.ceil(buf.length / ss) + 1;
  if (nFat > maxSectors) throw new Error('FAT 크기가 올바르지 않습니다');   // FAT 섹터 수는 파일의 섹터 수를 넘지 못한다(큰 배열 할당 막기)
  // FAT 섹터 목록: 머리의 109칸 + DIFAT 사슬
  const fatSectors = [];
  for (let i = 0; i < 109 && fatSectors.length < nFat; i++) { const v = buf.readUInt32LE(0x4C + i * 4); if (v !== FREESECT) fatSectors.push(v); }
  for (let d = difatStart, k = 0; d !== ENDOFCHAIN && d !== FREESECT && k < nDifat && k < maxSectors; k++) {
    const s = sector(d);
    for (let i = 0; i < ss / 4 - 1 && fatSectors.length < nFat; i++) { const v = s.readUInt32LE(i * 4); if (v !== FREESECT) fatSectors.push(v); }
    d = s.readUInt32LE(ss - 4);
  }
  const fat = new Uint32Array(fatSectors.length * (ss / 4));
  fatSectors.forEach((n, i) => { const s = sector(n); for (let j = 0; j < ss / 4; j++) fat[i * (ss / 4) + j] = s.readUInt32LE(j * 4); });
  const chain = (start, table, limit) => {
    const out = []; const seen = new Set();
    for (let n = start; n !== ENDOFCHAIN && n !== FREESECT; n = table[n]) {
      if (n >= table.length || seen.has(n) || out.length > limit) throw new Error('섹터 사슬이 올바르지 않습니다');
      seen.add(n); out.push(n);
    }
    return out;
  };
  const readChain = (start) => Buffer.concat(chain(start, fat, maxSectors).map(sector));
  const dir = readChain(dirStart);
  const entries = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = dir.readUInt16LE(off + 0x40);
    const type = dir[off + 0x42];
    if (!type) continue;
    const name = dir.subarray(off, off + Math.max(0, Math.min(64, nameLen) - 2)).toString('utf16le');
    entries.push({ id: off / 128, name, type, left: dir.readUInt32LE(off + 0x44), right: dir.readUInt32LE(off + 0x48), child: dir.readUInt32LE(off + 0x4C), start: dir.readUInt32LE(off + 0x74), size: dir.readUInt32LE(off + 0x78) });
  }
  const root = entries.find((e) => e.type === 5);
  let mini = null, miniFat = null;
  const miniParts = () => {
    if (mini) return;
    mini = root && root.start !== ENDOFCHAIN ? readChain(root.start).subarray(0, root.size) : Buffer.alloc(0);
    const mf = miniFatStart !== ENDOFCHAIN && miniFatStart !== FREESECT ? readChain(miniFatStart) : Buffer.alloc(0);
    miniFat = new Uint32Array(mf.length / 4); for (let i = 0; i < miniFat.length; i++) miniFat[i] = mf.readUInt32LE(i * 4);
  };
  // [2026-12-14] 뿌리 바로 아래 이름 — 문서 종류는 주 스트림(뿌리 아래)으로 가른다(끼워 넣은 개체는 하위 저장소 안에 같은 이름 스트림을 둔다: Word 개체를 품은 XLS)
  const byId = new Map(entries.map((e) => [e.id, e]));
  const rootNames = [];
  if (root) {
    const stack = [root.child]; const seen = new Set();
    while (stack.length && seen.size <= entries.length) {
      const e = byId.get(stack.pop());
      if (!e || seen.has(e.id)) continue;
      seen.add(e.id); rootNames.push(e.name); stack.push(e.left, e.right);
    }
  }
  return {
    names: entries.map((e) => e.name),
    rootNames,
    stream(name) {
      const e = entries.find((x) => x.type === 2 && x.name === name);
      if (!e) return null;
      if (e.size < cutoff) {
        miniParts();
        const parts = chain(e.start, miniFat, Math.ceil(mini.length / mss) + 1).map((n) => mini.subarray(n * mss, n * mss + mss));
        return Buffer.concat(parts).subarray(0, e.size);
      }
      return readChain(e.start).subarray(0, e.size);
    },
  };
}

/** .doc 바이트 → { text } | { text:null, error } */
export function wordDocText(buf) {
  let cfb;
  try { cfb = openCfb(buf); } catch (e) { return { text: null, error: `.doc 를 읽지 못했습니다: ${e.message}` }; }
  const wd = cfb.stream('WordDocument');
  if (!wd || wd.length < 0x1AA) return { text: null, error: 'Word 97–2003 문서(WordDocument 스트림)가 아닙니다' };
  if (wd.readUInt16LE(0) !== 0xA5EC) return { text: null, error: 'Word 97–2003 문서가 아닙니다' };
  const nFib = wd.readUInt16LE(2);
  if (nFib < 0xC1) return { text: null, error: 'Word 6/95 문서는 글을 뽑지 못합니다' };
  const flags = wd.readUInt16LE(0x0A);
  if (flags & 0x0100) return { text: null, error: '암호가 걸린 .doc 는 글을 뽑지 못합니다' };
  const table = cfb.stream(flags & 0x0200 ? '1Table' : '0Table');
  if (!table) return { text: null, error: '.doc 의 표 스트림(0Table/1Table)이 없습니다' };
  // FIB: FibBase 32 + csw(2) + fibRgW(14×2) + cslw(2) + fibRgLw(22×4) + cbRgFcLcb(2) → fibRgFcLcb 는 154 부터, fcClx 는 33번째 짝
  const ccpText = wd.readInt32LE(0x4C);
  const fcClx = wd.readUInt32LE(0x1A2), lcbClx = wd.readUInt32LE(0x1A6);
  if (!lcbClx || fcClx + lcbClx > table.length) return { text: null, error: '.doc 의 조각 표를 찾지 못했습니다' };
  const clx = table.subarray(fcClx, fcClx + lcbClx);
  let p = 0;
  // Prc(서식 묶음) 건너뛰기 — 길이는 부호 없이 읽는다(음수 길이로 제자리를 도는 파일 막기)
  while (p + 3 <= clx.length && clx[p] === 0x01) p += 3 + clx.readUInt16LE(p + 1);
  if (p >= clx.length || clx[p] !== 0x02) return { text: null, error: '.doc 의 조각 표가 올바르지 않습니다' };
  const lcb = clx.readUInt32LE(p + 1); const plc = clx.subarray(p + 5, p + 5 + lcb);
  const n = Math.floor((lcb - 4) / 12);
  if (n <= 0) return { text: '' };
  const cp = (i) => plc.readUInt32LE(i * 4);
  const cp1252 = new TextDecoder('windows-1252');
  let raw = '';
  const limit = ccpText > 0 ? ccpText : Infinity;
  for (let i = 0; i < n && cp(i) < limit; i++) {
    const start = cp(i), end = Math.min(cp(i + 1), limit);
    if (end <= start) continue;
    const pcd = plc.subarray((n + 1) * 4 + i * 8, (n + 1) * 4 + i * 8 + 8);
    const fc = pcd.readUInt32LE(2);
    const count = end - start;
    if (fc & 0x40000000) {
      const off = (fc & 0x3FFFFFFF) / 2;
      if (off + count > wd.length) return { text: null, error: '.doc 조각이 파일 밖을 가리킵니다' };
      raw += cp1252.decode(wd.subarray(off, off + count));
    } else {
      if (fc + count * 2 > wd.length) return { text: null, error: '.doc 조각이 파일 밖을 가리킵니다' };
      raw += wd.subarray(fc, fc + count * 2).toString('utf16le');
    }
  }
  return { text: cleanWordText(raw) };
}

/** Word 조판 부호를 글로 */
function cleanWordText(raw) {
  let out = ''; const fields = [];   // 필드 상태: 'code'(코드 — 버림) | 'result'(결과 — 남김)
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\x13') { fields.push('code'); continue; }
    if (c === '\x14') { if (fields.length) fields[fields.length - 1] = 'result'; continue; }
    if (c === '\x15') { fields.pop(); continue; }
    if (fields.includes('code')) continue;
    if (c === '\r' || c === '\x0b' || c === '\x0c') { out += '\n'; continue; }
    if (c === '\x07') {   // 칸 끝(다음이 또 \x07 이면 줄 끝)
      if (raw[i + 1] === '\x07') { out += '\n'; i++; } else out += '\t';
      continue;
    }
    if (c === '\x1e') { out += '-'; continue; }
    if (c === '\x01' || c === '\x08' || c === '\x1f' || c === '\x00' || c === '\x02' || c === '\x05') continue;
    out += c;
  }
  return out.replace(/\t\n/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}
