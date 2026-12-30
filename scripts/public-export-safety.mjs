import JSZip from 'jszip';

const isZip = (data) => data.length >= 4 && data.readUInt32LE(0) === 0x04034b50;
const utf16be = (text) => Buffer.from(text, 'utf16le').swap16();

const advancedTutorialDoc = 'tutorial/AI 활용 심화 — 연습 보고서.hwpx';
// (공개 저장소의 튜토리얼 문서는 이미 가상 이름이다 — 바꿔 넣을 이름이 있으면 여기에 적는다)
const neutralTutorialName = (text) => text;

// Keep the exercise's bibliography and the recorded AI comments in sync.
export function publicOnboardingText(relative, text) {
  if (relative === 'tutorial/ai-advanced-answers.json') return neutralTutorialName(text);
  return text;
}

// 2026-12-30 영문 약자처럼 짧은 이름은 부호화된 자료(글꼴 모양 표·data: 그림)의 긴 글에 우연히 나온다. 이름이 놓인 자리를 보고 가린다:
// 끊김 없이 120자 넘게 이어지고, 앞뒤 40자 안에 대문자·소문자·숫자가 모두 있으며 글자 셋에 하나 넘게 그 종류가 바뀌는 곳만 자료로 본다.
// 경로·이어 붙인 낱말(a-b-c)·같은 값이 늘어선 곳은 자료로 보지 않는다. 파일 이름으로 빼지 않으므로 같은 파일의 다른 자리에 적힌 이름은 그대로 걸린다.
const DATA_CHAR = /[A-Za-z0-9+/_=~-]/, SHORT_NAME = /^[A-Za-z]{2,5}$/;
const kindOf = (char) => (/[A-Z]/.test(char) ? 'A' : /[a-z]/.test(char) ? 'a' : /[0-9]/.test(char) ? '0' : '');
export function insideEncodedData(text, at, length) {
  let from = at, to = at + length;
  while (from > 0 && at - from < 4096 && DATA_CHAR.test(text[from - 1])) from--;
  while (to < text.length && to - at < 4096 && DATA_CHAR.test(text[to])) to++;
  if (to - from < 120) return false;
  const kinds = [...text.slice(Math.max(from, at - 40), Math.min(to, at + length + 40))].map(kindOf).filter(Boolean);
  const turns = kinds.filter((kind, i) => i && kind !== kinds[i - 1]).length;
  return new Set(kinds).size === 3 && turns * 3 >= kinds.length;
}
/** 남으면 안 되는 이름 찾기. terms = [[이름의 종류, 정규식]…]. 한글 이름·긴 이름·경로는 어디에 있든 잡고, 짧은 영문 약자만 부호화된 자료 속의 것을 거른다. */
export function findPrivateTerm(text, terms) {
  for (const [label, pattern] of terms) {
    for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '') + 'g'))) {
      if (match[0] && !(SHORT_NAME.test(match[0]) && insideEncodedData(text, match.index, match[0].length))) return { label, word: match[0], index: match.index };
    }
  }
  return null;
}

// Scan extracted bytes too: an archive's compressed bytes cannot establish that its contents are safe.
export async function inspectPublicBytes(data, { patterns = [], values = [], logoHashes = new Set(), hash, scrubAuthors = false } = {}, location = '', depth = 0) {
  const findings = [];
  const add = (category) => findings.push({ category, file: location });
  if (depth > 12) { add('archive-depth'); return { data, findings, changed: false }; }
  let changed = false;
  if (isZip(data)) {
    let zip;
    try { zip = await JSZip.loadAsync(data); } catch { add('archive-invalid'); return { data, findings, changed }; }
    const entries = Object.values(zip.files).filter((entry) => !entry.dir);
    const bodies = new Map();
    for (const entry of entries) {
      for (const pattern of patterns) if (new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')).test(entry.name)) add('archive-entry-name');
      let raw = await entry.async('nodebuffer');
      if (scrubAuthors && entry.name === 'Contents/content.hpf') {
        const text = raw.toString('utf8');
        const next = text.replace(/(<(?:\w+:)?meta\b[^>]*\bname=["'](?:creator|lastsaveby)["'][^>]*>)[^<]*(<\/(?:\w+:)?meta>)/g, '$1hwpx-cowork$2');
        if (text !== next) { raw = Buffer.from(next); changed = true; }
      }
      if (location === advancedTutorialDoc && entry.name === 'Contents/section1.xml') {
        const text = raw.toString('utf8');
        const next = neutralTutorialName(text);
        if (text !== next) { raw = Buffer.from(next); changed = true; }
      }
      const result = await inspectPublicBytes(raw, { patterns, values, logoHashes, hash, scrubAuthors }, `${location}!${entry.name}`, depth + 1);
      bodies.set(entry.name, result.data); findings.push(...result.findings); changed ||= result.changed;
    }
    if (changed) {
      const next = new JSZip();
      next.comment = zip.comment;
      for (const entry of entries) next.file(entry.name, bodies.get(entry.name), {
        date: entry.date, comment: entry.comment, unixPermissions: entry.unixPermissions, dosPermissions: entry.dosPermissions,
        createFolders: false,
        compression: entry.name === 'mimetype' || entry._data?.compression?.magic === '\x00\x00' ? 'STORE' : 'DEFLATE',
      });
      data = await next.generateAsync({ type: 'nodebuffer', compressionOptions: { level: 6 } });
    }
    // ZIP comments and other uncompressed container metadata are covered by the byte checks below.
  }
  if (hash && logoHashes.has(hash(data))) add('institution-logo');
  for (const encoding of ['utf8', 'utf16le']) {
    const text = data.toString(encoding);
    for (const pattern of patterns) if (new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')).test(text)) add('identifying-text');
  }
  for (const value of values) {
    if (!value) continue;
    if ([Buffer.from(value), Buffer.from(value, 'utf16le'), utf16be(value)].some((needle) => data.includes(needle))) add('private-value');
  }
  return { data, findings, changed };
}
