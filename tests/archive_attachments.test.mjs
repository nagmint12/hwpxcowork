// 2026-12-09 압축 첨부(zip·tar·tar.gz·tgz·gz) 풀기 — server/archive.js(형식·안전·한도)와 server/archive-service.js(올릴 때·AI 가 받을 때·예전 압축·요청 첨부).
// 시험 자료는 모두 여기서 바이트로 만든다(zip 은 직접 조립: 저장 + deflateRawSync, CP949 이름은 바이트 배열, tar 는 512바이트 머리 조립, .doc 는 OLE 복합 파일 조립).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../server/store.js';
import { Service } from '../server/service.js';
import { createMcpServer } from '../server/mcp.js';
import { createWorkFiles } from '../server/work-files.js';
import { unpackArchive, archiveKind, decodeCp949, entryPath, archiveLimits } from '../server/archive.js';
import { wordDocText } from '../server/word-doc.js';
import { extractText } from '../server/attachments.js';
import { fixture } from './helpers/server.mjs';
import { makePng } from './helpers/image.mjs';

const HWPX = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));
const HWP = fs.readFileSync(fixture('hwp_import_min.hwp'));
const u8 = (s) => Buffer.from(s, 'utf8');
// '(국문)서식_똠햏.hwp' 의 CP949 바이트('똠' 8C63·'햏' C164 — 통합형 한글 확장 영역. Windows .NET 949 로 뽑은 값)
const CP949_NAME = Buffer.from([0x28, 0xB1, 0xB9, 0xB9, 0xAE, 0x29, 0xBC, 0xAD, 0xBD, 0xC4, 0x5F, 0x8C, 0x63, 0xC1, 0x64, 0x2E, 0x68, 0x77, 0x70]);

// ───────── 시험 자료 만들기 ─────────

/**
 * zip 조립. 항목: { name: string|Buffer, data: Buffer, method?: 0|8|n, utf8?: bool(비트 11), encrypt?: bool, crc?: 덮어쓸 CRC, usize?: 목록에 적을 크기(거짓말),
 *   unicodeName?: string(Info-ZIP 0x7075), raw?: 이미 압축한 바이트 } · zip64: 크기·위치를 zip64 확장과 EOCD64 로
 */
function makeZip(items, { zip64 = false } = {}) {
  const locals = []; const centrals = []; let off = 0;
  for (const it of items) {
    const nameBuf = Buffer.isBuffer(it.name) ? it.name : u8(it.name);
    const method = it.method ?? 8;
    const data = it.raw ?? (method === 8 ? zlib.deflateRawSync(it.data) : it.data);
    const crc = it.crc ?? (zlib.crc32(it.data) >>> 0);
    const usize = it.usize ?? it.data.length;
    const flags = (it.utf8 ? 0x800 : 0) | (it.encrypt ? 1 : 0);
    let extra = Buffer.alloc(0);
    if (it.unicodeName != null) {
      const un = u8(it.unicodeName); const h = Buffer.alloc(9);
      h.writeUInt16LE(0x7075, 0); h.writeUInt16LE(5 + un.length, 2); h[4] = 1; h.writeUInt32LE(zlib.crc32(nameBuf) >>> 0, 5);
      extra = Buffer.concat([extra, h, un]);
    }
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(zip64 ? 0xFFFFFFFF : data.length, 18); lh.writeUInt32LE(zip64 ? 0xFFFFFFFF : usize, 22);
    lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, data);
    let cextra = extra;
    if (zip64) {
      const z = Buffer.alloc(28); z.writeUInt16LE(0x0001, 0); z.writeUInt16LE(24, 2);
      z.writeBigUInt64LE(BigInt(usize), 4); z.writeBigUInt64LE(BigInt(data.length), 12); z.writeBigUInt64LE(BigInt(off), 20);
      cextra = Buffer.concat([z, extra]);
    }
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(zip64 ? 45 : 20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(zip64 ? 0xFFFFFFFF : data.length, 20); ch.writeUInt32LE(zip64 ? 0xFFFFFFFF : usize, 24);
    ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt16LE(cextra.length, 30); ch.writeUInt32LE(zip64 ? 0xFFFFFFFF : off, 42);
    centrals.push(ch, nameBuf, cextra);
    off += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals); const parts = [...locals, cd];
  if (zip64) {
    const z = Buffer.alloc(56); z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4); z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14);
    z.writeBigUInt64LE(BigInt(items.length), 24); z.writeBigUInt64LE(BigInt(items.length), 32); z.writeBigUInt64LE(BigInt(cd.length), 40); z.writeBigUInt64LE(BigInt(off), 48);
    const loc = Buffer.alloc(20); loc.writeUInt32LE(0x07064b50, 0); loc.writeBigUInt64LE(BigInt(off + cd.length), 8); loc.writeUInt32LE(1, 16);
    parts.push(z, loc);
  }
  const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(zip64 ? 0xFFFF : items.length, 8); e.writeUInt16LE(zip64 ? 0xFFFF : items.length, 10);
  e.writeUInt32LE(zip64 ? 0xFFFFFFFF : cd.length, 12); e.writeUInt32LE(zip64 ? 0xFFFFFFFF : off, 16);
  parts.push(e);
  return Buffer.concat(parts);
}

/** tar 머리 하나(512) + 자료(512 배수). opts: { type, prefix, ustar, base256 } */
function tarEntry(name, data = Buffer.alloc(0), { type = '0', prefix = '', ustar = true, base256 = false } = {}) {
  const h = Buffer.alloc(512);
  (Buffer.isBuffer(name) ? name : u8(name)).copy(h, 0, 0, 100);
  h.write('0000644\0', 100, 'latin1'); h.write('0000000\0', 108, 'latin1'); h.write('0000000\0', 116, 'latin1');
  if (base256) { h[124] = 0x80; h.writeUInt32BE(data.length, 132); }
  else h.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 'latin1');
  h.write('00000000000\0', 136, 'latin1');
  h[156] = type.charCodeAt(0);
  if (ustar) { h.write('ustar\0', 257, 'latin1'); h.write('00', 263, 'latin1'); }
  if (prefix) u8(prefix).copy(h, 345, 0, 155);
  h.fill(0x20, 148, 156);
  let sum = 0; for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const pad = Buffer.alloc((512 - (data.length % 512)) % 512);
  return Buffer.concat([h, data, pad]);
}
const tarEnd = () => Buffer.alloc(1024);
function paxData(records) {
  return Buffer.from(Object.entries(records).map(([k, v]) => {
    const body = ` ${k}=${v}\n`; let len = Buffer.byteLength(body) + 1;
    while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
    return `${len}${body}`;
  }).join(''), 'utf8');
}

/** gzip 하나(FNAME 머리 — Node gzipSync 는 이름을 넣지 않는다) */
function makeGzip(data, fname = null) {
  const head = Buffer.from([0x1f, 0x8b, 8, fname ? 8 : 0, 0, 0, 0, 0, 0, 3]);
  const tail = Buffer.alloc(8); tail.writeUInt32LE(zlib.crc32(data) >>> 0, 0); tail.writeUInt32LE(data.length >>> 0, 4);
  return Buffer.concat([head, fname ? Buffer.concat([Buffer.isBuffer(fname) ? fname : u8(fname), Buffer.from([0])]) : Buffer.alloc(0), zlib.deflateRawSync(data), tail]);
}

/** Word 97 .doc: OLE 복합 파일(512 섹터) — WordDocument(4096 이상 → 보통 섹터) + 1Table(작음 → 미니 스트림) */
function makeDoc(pieces /* [{ text, compressed }] */) {
  const SS = 512, END = 0xFFFFFFFE, FREE = 0xFFFFFFFF, FATSECT = 0xFFFFFFFD;
  const wd = Buffer.alloc(8192);
  wd.writeUInt16LE(0xA5EC, 0); wd.writeUInt16LE(0xC1, 2); wd.writeUInt16LE(0x0200, 0x0A);   // fWhichTblStm = 1Table
  let cp = 0; let at = 0x800; const cps = [0]; const fcs = [];
  for (const p of pieces) {
    if (p.compressed) { wd.write(p.text, at, 'latin1'); fcs.push(((at * 2) | 0x40000000) >>> 0); at += p.text.length; }
    else { wd.write(p.text, at, 'utf16le'); fcs.push(at); at += p.text.length * 2; }
    at = (at + 15) & ~15; cp += p.text.length; cps.push(cp);
  }
  wd.writeInt32LE(cp, 0x4C);
  const plc = Buffer.alloc(cps.length * 4 + pieces.length * 8);
  cps.forEach((c, i) => plc.writeUInt32LE(c, i * 4));
  fcs.forEach((fc, i) => plc.writeUInt32LE(fc, cps.length * 4 + i * 8 + 2));
  const clx = Buffer.concat([Buffer.from([0x02]), Buffer.from(Uint32Array.of(plc.length).buffer), plc]);
  const table = Buffer.concat([clx, Buffer.alloc(64 - (clx.length % 64))]);
  wd.writeUInt32LE(0, 0x1A2); wd.writeUInt32LE(clx.length, 0x1A6);
  // 섹터: 0 FAT · 1 디렉터리 · 2 미니 FAT · 3.. 미니 스트림 · 그 뒤 WordDocument
  const miniSectors = Math.ceil(table.length / SS); const miniStart = 3; const wdStart = miniStart + miniSectors; const wdSectors = wd.length / SS;
  const fat = Buffer.alloc(SS, 0xFF);
  fat.writeUInt32LE(FATSECT, 0); fat.writeUInt32LE(END, 4); fat.writeUInt32LE(END, 8);
  for (let i = 0; i < miniSectors; i++) fat.writeUInt32LE(i === miniSectors - 1 ? END : miniStart + i + 1, (miniStart + i) * 4);
  for (let i = 0; i < wdSectors; i++) fat.writeUInt32LE(i === wdSectors - 1 ? END : wdStart + i + 1, (wdStart + i) * 4);
  const miniFat = Buffer.alloc(SS, 0xFF); const mcount = table.length / 64;
  for (let i = 0; i < mcount; i++) miniFat.writeUInt32LE(i === mcount - 1 ? END : i + 1, i * 4);
  const dir = Buffer.alloc(SS);
  const dent = (i, name, type, start, size, child = FREE, right = FREE) => {
    const o = i * 128; dir.write(name, o, 'utf16le'); dir.writeUInt16LE((name.length + 1) * 2, o + 0x40); dir[o + 0x42] = type; dir[o + 0x43] = 1;
    dir.writeUInt32LE(FREE, o + 0x44); dir.writeUInt32LE(right, o + 0x48); dir.writeUInt32LE(child, o + 0x4C); dir.writeUInt32LE(start, o + 0x74); dir.writeUInt32LE(size, o + 0x78);
  };
  dent(0, 'Root Entry', 5, miniStart, table.length, 1);
  dent(1, 'WordDocument', 2, wdStart, wd.length, FREE, 2);
  dent(2, '1Table', 2, 0, clx.length);
  const head = Buffer.alloc(SS, 0);
  head.writeUInt32LE(0xE011CFD0, 0); head.writeUInt32LE(0xE11AB1A1, 4); head.writeUInt16LE(0x3E, 0x18); head.writeUInt16LE(3, 0x1A); head.writeUInt16LE(0xFFFE, 0x1C);
  head.writeUInt16LE(9, 0x1E); head.writeUInt16LE(6, 0x20); head.writeUInt32LE(1, 0x2C); head.writeUInt32LE(1, 0x30); head.writeUInt32LE(4096, 0x38);
  head.writeUInt32LE(2, 0x3C); head.writeUInt32LE(1, 0x40); head.writeUInt32LE(END, 0x44); head.writeUInt32LE(0, 0x48);
  for (let i = 0; i < 109; i++) head.writeUInt32LE(i === 0 ? 0 : FREE, 0x4C + i * 4);
  const mini = Buffer.concat([table, Buffer.alloc(miniSectors * SS - table.length)]);
  return Buffer.concat([head, fat, dir, miniFat, mini, wd]);
}
const DOC_BYTES = makeDoc([{ text: '한글 본문 첫 문단\rA\x07B\x07\x07' }, { text: 'Second \x13 HYPERLINK "x" \x14link\x15 end\r', compressed: true }]);

const paths = (r) => r.entries.map((e) => e.path);
const reasonOf = (r, p) => r.skipped.find((s) => s.path === p)?.reason;

// ───────── 형식 ─────────

test('zip: 저장·deflate, CRC 대조, UTF-8 표시·Info-ZIP 유니코드 이름·CP949 이름', () => {
  const zip = makeZip([
    { name: 'a.txt', data: u8('hello'), method: 0 },
    { name: 'dir/b.txt', data: u8('deflated '.repeat(50)) },
    { name: '보고서/요약.md', data: u8('# 요약'), utf8: true },
    { name: CP949_NAME, data: u8('cp949 이름') },
    { name: Buffer.from([0xC0, 0xDA, 0xB7, 0xE1, 0x2F, 0xC7, 0xA5, 0x2E, 0x63, 0x73, 0x76]), data: u8('x,y\n1,2'), unicodeName: '자료/표-유니코드.csv' },
    { name: 'dir/', data: Buffer.alloc(0), method: 0 },
  ]);
  assert.equal(archiveKind('x.zip', zip), 'zip');
  const r = unpackArchive('x.zip', zip);
  assert.equal(r.error, undefined);
  assert.deepEqual(paths(r), ['a.txt', 'dir/b.txt', '보고서/요약.md', '(국문)서식_똠햏.hwp', '자료/표-유니코드.csv']);
  assert.equal(r.entries[1].bytes.toString(), 'deflated '.repeat(50));
  assert.equal(r.entries[3].name, '(국문)서식_똠햏.hwp');
  assert.deepEqual(r.skipped, []);
});

test('CP949: 확장 영역(똠·햏·갂)까지 — Node TextDecoder(euc-kr)는 확장 영역을 깨뜨린다', () => {
  assert.equal(decodeCp949(CP949_NAME), '(국문)서식_똠햏.hwp');
  assert.equal(decodeCp949(Buffer.from([0x81, 0x41])), '갂');
  assert.equal(decodeCp949(Buffer.from([0xC6, 0x52])), '힣');
  assert.equal(decodeCp949(Buffer.from([0xB0, 0xA1, 0xA2, 0xE6])), '가€');
  // 실측 근거(이 시험이 지키는 것): Node 의 euc-kr 은 '똠'(8C63)을 풀지 못한다 — 바뀌면 이 우회를 다시 본다
  assert.notEqual(new TextDecoder('euc-kr').decode(Buffer.from([0x8C, 0x63])), '똠');
});

test('zip64: EOCD64·확장 0x0001 의 크기·위치', () => {
  const zip = makeZip([{ name: 'big/one.txt', data: u8('zip64 one') }, { name: 'two.txt', data: u8('zip64 two'), method: 0 }], { zip64: true });
  const r = unpackArchive('z.zip', zip);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.entries.map((e) => e.bytes.toString()), ['zip64 one', 'zip64 two']);
});

test('zip: 암호·지원하지 않는 방식·CRC 불일치는 사유와 함께 건너뛴다(나머지는 푼다)', () => {
  const zip = makeZip([
    { name: 'secret.txt', data: u8('x'), encrypt: true },
    { name: 'aes.txt', data: u8('x'), method: 99, raw: u8('????') },
    { name: 'b.bz2.txt', data: u8('x'), method: 12, raw: u8('BZh9') },
    { name: 'bad-crc.txt', data: u8('hello'), crc: 1234 },
    { name: 'ok.txt', data: u8('ok') },
  ]);
  const r = unpackArchive('x.zip', zip);
  assert.deepEqual(paths(r), ['ok.txt']);
  assert.equal(reasonOf(r, 'secret.txt'), '암호가 걸려 풀지 못함');
  assert.equal(reasonOf(r, 'aes.txt'), '암호가 걸려 풀지 못함');
  assert.equal(reasonOf(r, 'b.bz2.txt'), '지원하지 않는 압축 방식(bzip2)');
  assert.equal(reasonOf(r, 'bad-crc.txt'), '손상됨');
});

test('경로 안전: 절대 경로·..·드라이브·제어 문자는 사유와 함께, 군더더기는 조용히 건너뛴다', () => {
  const zip = makeZip([
    { name: '../x.txt', data: u8('1') }, { name: '/abs.txt', data: u8('2') }, { name: 'C:\\x.txt', data: u8('3') },
    { name: 'a/../../y.txt', data: u8('4') }, { name: 'bad\u0001.txt', data: u8('5') },
    { name: '__MACOSX/._a.txt', data: u8('6') }, { name: 'sub/.DS_Store', data: u8('7') }, { name: 'Thumbs.db', data: u8('8') }, { name: 'desktop.ini', data: u8('9') }, { name: 'sub/._b.txt', data: u8('10') },
    { name: 'sub\\win.txt', data: u8('win') }, { name: './dot/./z.txt', data: u8('z') },
  ]);
  const r = unpackArchive('x.zip', zip);
  assert.deepEqual(paths(r), ['sub/win.txt', 'dot/z.txt']);
  assert.deepEqual(r.skipped.map((s) => s.path).sort(), ['../x.txt', '/abs.txt', 'C:/x.txt', 'a/../../y.txt', 'bad?.txt'].sort());
  assert.match(reasonOf(r, '/abs.txt'), /절대 경로/);
  assert.match(reasonOf(r, 'C:/x.txt'), /절대 경로/);
  assert.match(reasonOf(r, '../x.txt'), /'\.\.'/);
  assert.deepEqual(entryPath('a/b/'), { dir: true });
});

test('tar: ustar prefix·GNU 긴 이름(L)·pax(x·g)·base-256 크기, 링크·장치는 건너뛰고 폴더는 조용히', () => {
  const long = `${'긴폴더/'.repeat(20)}끝.txt`;
  const tar = Buffer.concat([
    tarEntry('docs/', Buffer.alloc(0), { type: '5' }),
    tarEntry('file.txt', u8('in prefix'), { prefix: 'deep/path' }),
    tarEntry('././@LongLink', Buffer.concat([u8(long), Buffer.from([0])]), { type: 'L' }),
    tarEntry('short-name', u8('long name body')),
    tarEntry('PaxHeaders/x', paxData({ path: '팍스/이름.txt' }), { type: 'x' }),
    tarEntry('ignored', u8('pax body')),
    tarEntry('b256.txt', u8('base256 size'), { base256: true }),
    tarEntry('link', Buffer.alloc(0), { type: '2' }),
    tarEntry('dev', Buffer.alloc(0), { type: '3' }),
    tarEntry('old-style.txt', u8('v7'), { ustar: false, type: '\0' }),
    tarEnd(),
  ]);
  assert.equal(archiveKind('t.tar', tar), 'tar');
  const r = unpackArchive('t.tar', tar);
  assert.equal(r.error, undefined);
  assert.deepEqual(paths(r), ['deep/path/file.txt', long, '팍스/이름.txt', 'b256.txt', 'old-style.txt']);
  assert.deepEqual(r.entries.map((e) => e.bytes.toString()), ['in prefix', 'long name body', 'pax body', 'base256 size', 'v7']);
  assert.equal(reasonOf(r, 'link'), '보통 파일이 아님(링크·장치)');
  assert.equal(reasonOf(r, 'dev'), '보통 파일이 아님(링크·장치)');
  // pax 전역(g) 은 뒤 항목 모두에 — 개별(x) 이 이긴다
  const g = Buffer.concat([tarEntry('g', paxData({ size: '3' }), { type: 'g' }), tarEntry('a.txt', u8('abc')), tarEnd()]);
  assert.deepEqual(unpackArchive('g.tar', g).entries.map((e) => e.bytes.toString()), ['abc']);
});

test('tar.gz·tgz·gz: gzip 안이 tar 면 tar 로, 아니면 파일 하나(이름 = FNAME, 없으면 .gz 뗀 이름)', () => {
  const tar = Buffer.concat([tarEntry('in/tar.txt', u8('tar in gz')), tarEnd()]);
  for (const name of ['x.tar.gz', 'x.tgz']) {
    const r = unpackArchive(name, makeGzip(tar));
    assert.equal(r.kind, 'gzip'); assert.deepEqual(paths(r), ['in/tar.txt'], name);
  }
  assert.deepEqual(paths(unpackArchive('data.gz', makeGzip(u8('single'), '원래이름.csv'))), ['원래이름.csv']);
  assert.deepEqual(paths(unpackArchive('report.txt.gz', makeGzip(u8('single')))), ['report.txt']);
  // FNAME 이 경로·탈출이면 끝 조각만(탈출이면 압축 이름으로)
  assert.deepEqual(paths(unpackArchive('safe.txt.gz', makeGzip(u8('x'), '../../evil.txt'))), ['safe.txt']);
  // gzip 머리가 아니면 압축으로 보지 않는다 / 손상된 gzip 은 사유
  assert.equal(archiveKind('x.gz', u8('plain')), null);
  const bad = makeGzip(u8('broken body')); bad[12] ^= 0xff; bad[13] ^= 0xff;
  assert.match(unpackArchive('x.gz', bad).error || '', /손상됨/);
});

test('문서 ZIP(hwpx·docx·xlsx·pptx·skill)은 압축으로 보지 않는다', () => {
  for (const n of ['a.hwpx', 'a.docx', 'a.xlsx', 'a.pptx', 'a.skill']) assert.equal(archiveKind(n, HWPX), null, n);
  assert.equal(archiveKind('a.zip', HWPX), 'zip');   // 이름이 .zip 이면 푼다(사람이 그렇게 이름 지었다)
});

test('압축 폭탄: 목록 크기가 거짓이어도 풀면서 막는다(한도 넘김 → 건너뜀, 메모리 폭주 없음)', () => {
  const zeros = Buffer.alloc(64 * 1048576);
  const bomb = zlib.deflateRawSync(zeros, { level: 9 });
  const zip = makeZip([{ name: 'bomb.bin', data: zeros, raw: bomb, usize: 100 }, { name: 'small.txt', data: u8('small') }]);
  const lim = { maxFiles: 200, maxTotalBytes: 300 * 1048576, maxFileBytes: 1048576, maxDepth: 1 };
  const before = process.memoryUsage().arrayBuffers;
  const r = unpackArchive('bomb.zip', zip, lim);
  const grew = process.memoryUsage().arrayBuffers - before;
  assert.deepEqual(paths(r), ['small.txt']);
  assert.match(reasonOf(r, 'bomb.bin'), /파일 하나 크기 한도\(1MB\)/);
  assert.ok(grew < 40 * 1048576, `풀린 크기만큼 메모리를 쓰지 않는다(늘어난 ${grew}B)`);
  // 합계 한도: 세 번째 파일부터 건너뜀 / 파일 수 한도
  const each = Buffer.alloc(400 * 1024, 7);
  const r2 = unpackArchive('t.zip', makeZip([1, 2, 3].map((i) => ({ name: `f${i}.bin`, data: each }))), { ...lim, maxTotalBytes: 1048576 });
  assert.deepEqual(paths(r2), ['f1.bin', 'f2.bin']);
  assert.match(reasonOf(r2, 'f3.bin'), /풀린 크기 합계 한도/);
  const r3 = unpackArchive('n.zip', makeZip([1, 2, 3].map((i) => ({ name: `n${i}.txt`, data: u8(String(i)) }))), { ...lim, maxFiles: 2 });
  assert.deepEqual(paths(r3), ['n1.txt', 'n2.txt']);
  assert.match(reasonOf(r3, 'n3.txt'), /파일 수 한도\(2개\)/);
  // gzip 폭탄(파일 하나)
  const gz = makeGzip(Buffer.alloc(8 * 1048576));
  const r4 = unpackArchive('z.bin.gz', gz, lim);
  assert.deepEqual(paths(r4), []); assert.match(reasonOf(r4, 'z.bin'), /파일 하나 크기 한도/);
  // 설정으로 덮기
  assert.deepEqual(archiveLimits({ attachments: { maxBytes: 1000, archive: { maxFiles: 5 } } }), { maxFiles: 5, maxTotalBytes: 300 * 1048576, maxFileBytes: 1000, maxDepth: 1 });
});

test('압축 안의 압축은 한 단계만 더 푼다(그 안의 압축은 파일로)', () => {
  const level3 = makeZip([{ name: 'deepest.txt', data: u8('3') }]);
  const level2 = makeZip([{ name: 'two.txt', data: u8('2') }, { name: 'level3.zip', data: level3 }]);
  const tgz = makeGzip(Buffer.concat([tarEntry('t.txt', u8('t')), tarEnd()]));
  const outer = makeZip([{ name: 'one.txt', data: u8('1') }, { name: 'sub/level2.zip', data: level2 }, { name: 'pack.tgz', data: tgz }, { name: 'broken.zip', data: u8('PK\x03\x04 not really') }]);
  const r = unpackArchive('outer.zip', outer);
  assert.deepEqual(paths(r), ['one.txt', 'sub/level2.zip/two.txt', 'sub/level2.zip/level3.zip', 'pack.tgz/t.txt', 'broken.zip']);
  assert.deepEqual(r.entries[2].nested, {});
  assert.match(r.entries[4].nested.error, /손상됨/);
});

test('.doc(Word 97): OLE → 조각 표 → 본문 글(UTF-16·8비트 조각, 표 칸, 필드 결과)', async () => {
  const r = wordDocText(DOC_BYTES);
  assert.equal(r.text, '한글 본문 첫 문단\nA\tB\nSecond link end');
  const x = await extractText(DOC_BYTES, '.doc');
  assert.equal(x.text, r.text);
  assert.match(wordDocText(u8('not ole')).error, /\.doc 를 읽지 못했습니다/);
});

// ───────── 서비스 ─────────

async function setup({ maxPerDoc = 100 } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-archive-'));
  const users = [{ name: '작성자', token: 'test-only-archive-a', role: 'editor' }, { name: '관리자', token: 'test-only-archive-b', role: 'admin' }];
  const config = { users, publicUrl: 'https://files.example.test', attachments: { maxBytes: 4194304, maxPerDoc }, agents: { leaseMinutes: 15 }, allowAgentApply: true, experiments: { agencySkill: true } };
  const store = new Store(temp);
  const events = [];
  const service = new Service({ store, config, hub: { broadcast: (id, ev) => events.push(ev) }, ai: { enabled: false } });
  const user = { ...users[0], agentSession: 'archive-session' };
  const doc = await service.createDocument({ fileName: 'sample.hwpx', bytes: HWPX, user });
  return { service, store, users, user, doc, events, temp,
    close: () => { const r = path.resolve(temp); assert.ok(path.basename(r).startsWith('hwpx-archive-')); fs.rmSync(r, { recursive: true, force: true }); } };
}

const SAMPLE_ZIP = () => makeZip([
  { name: '자료/메모.txt', data: u8('압축 안의 글입니다'), utf8: true },
  { name: '자료/양식.hwpx', data: HWPX },
  { name: CP949_NAME, data: HWP },
  { name: '표.csv', data: u8('이름,값\n가,1'), utf8: true },
  { name: 'legacy.doc', data: DOC_BYTES },
  { name: '그림.png', data: makePng(4, 3), utf8: true },
  { name: '../escape.txt', data: u8('x') },
  { name: 'secret.txt', data: u8('x'), encrypt: true },
]);

/** 레거시(이 기능 전) 압축 첨부를 흉내 낸다: 파일만 저장하고 항목은 kind 'other'·text null·푼 표시 없음 */
async function legacyArchive(s, name, bytes) {
  return s.service._tx(s.doc.id, async () => {
    const meta = s.service._meta(s.doc.id);
    const aid = `a${++meta.seq.attachment}`;
    const entry = await s.service.attach.save(s.doc.id, aid, name, bytes);
    Object.assign(entry, { kind: 'other', text: null, by: s.user.name, at: new Date().toISOString() });
    meta.attachments.push(entry); s.store.saveMeta(meta);
    return aid;
  });
}

async function connect(s) {
  const client = new Client({ name: 'codex', version: 'test' });
  const server = createMcpServer({ service: s.service, user: s.users[0], agentName: 'Codex', agentSession: 'archive-session', toolset: 'core' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  return { call: async (name, args) => client.callTool({ name, arguments: args }), close: async () => { await client.close(); await server.close(); } };
}
const json = (r) => { assert.ok(!r.isError, r.content?.[0]?.text); return JSON.parse(r.content.find((c) => c.type === 'text').text); };

// [2026-12-11] 사용자 지시: 공동 서버는 압축을 풀지 않는다 — 압축·허용하지 않는 종류는 첨부로 받지 않고(415 BAD_FILE_TYPE),
//   실행기(Codex)가 제 PC 작업 폴더에서 풀어 필요한 파일만 올린다(server/runner-web-file.js — 시험 tests/runner_web_file.test.mjs).
//   이미 저장된 첨부는 그대로: 12-09~12-10 판이 푼 압축의 안 파일은 그 요청의 첨부로 펼쳐 보이고(_withArchiveFiles), 풀지 않은 예전 압축은 파일로만 남는다.
test('올리기: 압축·허용하지 않는 종류는 첨부로 받지 않는다(사람 첨부·AI 결과 파일 모두 415) — 허용 종류는 그대로', async () => {
  const s = await setup();
  try {
    const created = await s.service.createRequest(s.doc.id, { kind: 'instruct', instruction: '자료를 정리해 줘', route: 'queue', target: { ref: 's0/p1' } }, s.user);
    const rid = created.request.rid;
    for (const name of ['자료묶음.zip', '가짜.zip', 'old.tar.gz', 'a.tgz', 'b.7z', 'c.rar', 'run.exe', 'macro.xlsm', 'script.py', '확장자없음']) {
      const isBad = (e) => e.code === 'BAD_FILE_TYPE' && e.status === 415;
      await assert.rejects(s.service.addAttachment(s.doc.id, { name, bytes: SAMPLE_ZIP() }, s.user), isBad, name);
      await assert.rejects(s.service.addRequestFile(s.doc.id, { rid, sourceFileId: `local:${name}`, name, bytes: SAMPLE_ZIP() }, s.user, 'Codex'), isBad, name);
    }
    await assert.rejects(s.service.addAttachment(s.doc.id, { name: '자료묶음.zip', bytes: SAMPLE_ZIP() }, s.user), /압축 파일\(\.zip\)은 첨부로 올리지 않습니다 — 내 PC 에서 풀어/);
    assert.equal((await s.service.listAttachments(s.doc.id)).length, 0);
    assert.equal(s.events.filter((e) => e.type === 'attachment' && e.action === 'add').length, 0);
    for (const [name, bytes] of [['양식.hwpx', HWPX], ['서식.hwp', HWP], ['표.csv', u8('이름,값\n가,1')], ['메모.txt', u8('글')], ['legacy.doc', DOC_BYTES], ['그림.png', makePng(4, 3)]]) {
      const view = await s.service.addAttachment(s.doc.id, { name, bytes }, s.user);
      assert.equal(view.name, name); assert.equal(view.archive, undefined);
    }
    assert.equal((await s.service.listAttachments(s.doc.id)).length, 6);
  } finally { s.close(); }
});

test('예전 압축(풀지 않은 것): 읽어도·요청에 붙여도 서버는 풀지 않는다 — 파일로만 남고 실행기가 받아 푼다는 사실 한 줄', async () => {
  const s = await setup();
  const c = await connect(s);
  try {
    const aid = await legacyArchive(s, 'old.tar.gz', makeGzip(Buffer.concat([tarEntry('옛/a.txt', u8('옛 글 a')), tarEntry('옛/b.txt', u8('옛 글 b')), tarEnd()])));
    await Promise.all([s.service.attachmentText(s.doc.id, aid), s.service.attachmentText(s.doc.id, aid)]);
    const created = await s.service.createRequest(s.doc.id, { kind: 'instruct', instruction: '압축 안 자료를 참고해 줘', route: 'queue', target: { ref: 's0/p1' }, attachments: [aid] }, s.user);
    const rid = created.request.rid;
    const brief = json(await c.call('task', { doc_id: s.doc.id, request_id: rid }));
    assert.deepEqual(brief.attachments.map((a) => a.id), [aid]);
    assert.match(brief.todo, /풀지 않은 압축 첨부는 파일로만 있다 — 실행기가 download_attachment_file 로 작업 폴더에 받아 풀고/);
    assert.doesNotMatch(brief.todo, /서버가 풀어/);
    const list = await s.service.listAttachments(s.doc.id);
    assert.equal(list.length, 1, '안 파일이 새로 생기지 않는다');
    assert.equal(list[0].archive, undefined);
    assert.equal(s.service.requestFileAccess(s.doc.id, rid, aid, s.user).entry.aid, aid, '실행기가 받을 수 있다');
  } finally { await c.close(); s.close(); }
});

/** 12-09~12-10 판이 푼 압축을 흉내 낸다: 압축 항목(kind archive·archive.files·목록 글) + 안 파일(from.archive·path) */
async function unpackedArchive(s) {
  return s.service._tx(s.doc.id, async () => {
    const meta = s.service._meta(s.doc.id);
    const aid = `a${++meta.seq.attachment}`, innerAid = `a${++meta.seq.attachment}`, noteAid = `a${++meta.seq.attachment}`;
    const at = new Date().toISOString();
    const entry = await s.service.attach.save(s.doc.id, aid, '서식모음.zip', makeZip([{ name: '서식/본보기.hwpx', data: HWPX, utf8: true }, { name: '설명.txt', data: u8('설명 글'), utf8: true }]));
    const inner = await s.service.attach.save(s.doc.id, innerAid, '본보기.hwpx', HWPX);
    const note = await s.service.attach.save(s.doc.id, noteAid, '설명.txt', u8('설명 글'));
    Object.assign(inner, { by: s.user.name, at, from: { archive: aid, path: '서식/본보기.hwpx' } });
    Object.assign(note, { by: s.user.name, at, from: { archive: aid, path: '설명.txt' } });
    Object.assign(entry, { by: s.user.name, at, kind: 'archive', archive: { files: [innerAid, noteAid], skipped: [], at } });
    s.service.attach.writeText(s.doc.id, entry, `압축 서식모음.zip 안 파일 2개\n${innerAid}\t서식/본보기.hwpx\t\n${noteAid}\t설명.txt\t`);
    meta.attachments.push(entry, inner, note); s.store.saveMeta(meta);
    return { aid, inner: [innerAid, noteAid] };
  });
}

test('예전에 푼 압축(12-09~12-10 판): 안 파일은 그 압축이 붙은 요청의 첨부로 그대로 쓰인다(task·내려받기 권한·읽기·스타일 들여오기)', async () => {
  const s = await setup();
  const c = await connect(s);
  try {
    const { aid, inner } = await unpackedArchive(s);
    const created = await s.service.createRequest(s.doc.id, { kind: 'instruct', instruction: '압축 안 서식을 참고해 줘', route: 'queue', target: { ref: 's0/p1' }, attachments: [aid] }, s.user);
    const rid = created.request.rid;
    const list = await s.service.listAttachments(s.doc.id);
    assert.equal(list.length, 3, '다시 풀지 않는다');
    for (const x of inner) assert.deepEqual(list.find((a) => a.aid === x).usedBy, [rid], '압축이 붙은 요청에 쓰인다');
    const brief = json(await c.call('task', { doc_id: s.doc.id, request_id: rid }));
    assert.deepEqual(brief.attachments.map((a) => a.id), [aid, ...inner]);
    assert.equal(brief.attachments[1].from, `${aid}:서식/본보기.hwpx`);
    assert.match(brief.todo, /예전에 서버가 푼 압축 첨부의 안 파일은 따로 첨부로 있다/);
    assert.doesNotMatch(brief.todo, /풀지 않은 압축 첨부/);
    assert.equal(s.service.requestFileAccess(s.doc.id, rid, inner[0], s.user).entry.aid, inner[0]);
    const listing = await c.call('read', { doc_id: s.doc.id, view: 'attachment', id: aid });
    assert.match(listing.content[0].text, new RegExp(`${inner[0]}\\t서식/본보기\\.hwpx`));
    const dry = json(await c.call('edit', { doc_id: s.doc.id, request_id: rid, expected_attempt: 1, dry_run: true, ops: [{ op: 'styles', import: { attachment_id: inner[0] } }] }));
    assert.ok(!dry.failed?.length, JSON.stringify(dry).slice(0, 600));
  } finally { await c.close(); s.close(); }
});

test('save_result_file {url}: 공동 서버는 웹 주소에 닿지 않는다(기본 — WEB_FETCH_OFF, 받기 함수도 부르지 않음)', async () => {
  const s = await setup();
  const c = await connect(s);
  try {
    const created = await s.service.createRequest(s.doc.id, { kind: 'instruct', instruction: '자료 묶음을 받아 정리해 줘', route: 'queue', target: { ref: 's0/p1' } }, s.user);
    const rid = created.request.rid;
    let downloads = 0;
    s.service.workFiles = createWorkFiles({ config: s.service.cfg, service: s.service, download: async (url) => { downloads++; return { bytes: SAMPLE_ZIP(), mime: 'application/zip', name: null, url }; } });
    json(await c.call('task', { doc_id: s.doc.id, request_id: rid }));
    const r = await c.call('save_result_file', { doc_id: s.doc.id, request_id: rid, expected_attempt: 1, url: 'https://data.example.org/files/bundle.zip' });
    assert.ok(r.isError); assert.match(r.content[0].text, /WEB_FETCH_OFF/); assert.match(r.content[0].text, /실행기/);
    assert.equal(downloads, 0);
    assert.equal((await s.service.listAttachments(s.doc.id)).length, 0);
  } finally { await c.close(); s.close(); }
});

// ───────── 통합 검토에서 더한 시험(2026-12-09 지휘자 — artifacts/mcp-structure-release-20261209/harden-archive.mjs) ─────────
// 실패한 항목은 파일 수·합계에 들지 않는다 — 같은 압축 폭탄을 가리키는 항목이 수천 개면 동기 코드가 서버를 오래 붙잡는다(웹에서 받은 압축도 풀린다).
// 처리한 바이트(성공·실패 모두)를 세는 작업 한도가 그 뒤 항목을 풀지 않게 한다.
test('작업 한도: 한도를 넘는 항목 수천 개(거짓 크기)도 몇 개만 풀어 보고 멈춘다', () => {
  const small = { maxFiles: 50, maxTotalBytes: 2 * 1048576, maxFileBytes: 1048576, maxDepth: 1 };
  const bomb = zlib.deflateRawSync(Buffer.alloc(8 * 1048576));   // 8MB 의 0 → 수 KB
  const items = Array.from({ length: 4000 }, (_, i) => ({ name: `bomb-${i}.bin`, data: Buffer.alloc(0), raw: bomb, usize: 10 }));   // 목록에는 10바이트라고 적는다
  const zip = makeZip(items);
  const t0 = Date.now();
  const r = unpackArchive('many.zip', zip, small);
  const ms = Date.now() - t0;
  assert.deepEqual(r.entries, []);
  assert.ok(r.skipped.some((s) => /풀기 작업 한도/.test(s.reason)), JSON.stringify(r.skipped.slice(0, 8)));
  assert.ok(r.skipped.filter((s) => /크기 한도/.test(s.reason)).length <= 6, '한도를 넘겨 본 항목은 몇 개뿐');
  assert.equal(r.skipped.length + r.omitted, 4000);
  assert.ok(ms < 4000, `걸린 시간 ${ms}ms`);
});

test('작업 한도: 검사합이 틀린 저장(무압축) 항목 수천 개·한도를 넘는 gz 가 든 zip 도 멈춘다', () => {
  const small = { maxFiles: 50, maxTotalBytes: 2 * 1048576, maxFileBytes: 1048576, maxDepth: 1 };
  const blob = Buffer.alloc(900 * 1024, 7);
  const stored = Array.from({ length: 3000 }, (_, i) => ({ name: `s-${i}.bin`, data: blob, method: 0, crc: 1 }));   // CRC 가 틀려 모두 '손상됨' — 합계에 들지 않는다
  const r1 = unpackArchive('stored.zip', makeZip(stored), small);
  assert.deepEqual(r1.entries, []);
  assert.ok(r1.skipped.some((s) => /풀기 작업 한도/.test(s.reason)));
  assert.ok(r1.skipped.filter((s) => s.reason === '손상됨').length <= 8);
  // 안쪽 gz 가 합계 한도를 넘게 풀리는 것(파일 하나로 두면 한도를 넘어 버려진다)이 수백 개
  const gz = makeGzip(Buffer.alloc(6 * 1048576));
  const nested = Array.from({ length: 400 }, (_, i) => ({ name: `g-${i}.gz`, data: gz, method: 0 }));
  const t0 = Date.now();
  const r2 = unpackArchive('nested.zip', makeZip(nested), small);
  assert.ok(Date.now() - t0 < 4000);
  assert.ok(r2.skipped.some((s) => /풀기 작업 한도/.test(s.reason)), JSON.stringify(r2.skipped.slice(0, 6)));
  // 보통 압축은 그대로 풀린다(작업 한도는 합계 한도의 두 배 남짓)
  const ok = unpackArchive('ok.zip', makeZip([{ name: 'a.txt', data: u8('가') }, { name: 'b.bin', data: Buffer.alloc(500 * 1024, 1) }, { name: 'c.bin', data: Buffer.alloc(500 * 1024, 2), method: 0 }]), small);
  assert.deepEqual(ok.entries.map((e) => e.path), ['a.txt', 'b.bin', 'c.bin']); assert.deepEqual(ok.skipped, []);
});

test('.doc: 조각 표 앞 Prc 의 길이가 음수여도 멈추지 않고 사유를 돌려준다', () => {
  // makeDoc 의 1Table(미니 스트림 — 섹터 3 = 파일 2048번째 바이트)이 Clx 로 시작한다: 0x02(Pcdt) 를 0x01(Prc) + 길이 0xFFFD(부호 있는 -3)로 바꾼다
  const bad = Buffer.from(DOC_BYTES);
  assert.equal(bad[2048], 0x02);
  bad[2048] = 0x01; bad[2049] = 0xFD; bad[2050] = 0xFF;
  const r = wordDocText(bad);
  assert.equal(r.text, null); assert.match(r.error, /조각 표/);
});
