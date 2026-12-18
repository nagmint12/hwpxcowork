// 편집기용 최종본 사본의 빠른 길(engine/doc.js viewerBytes — 2026-11-24 문서 열기 속도)이 예전 길과 **같은 파일**을 내는가.
// 예전 길 = (await doc.viewerCopy({ tolerant: true })).save(): 저장 → 다시 읽기(문서 통째 해석) → 모두 수락 → 추적 끔 → 저장.
// 빠른 길 = 변경 추적 표식이 본문에 하나도 없고 머리글에 변경 항목도 없으면 사본을 뜨지 않고 추적 표시만 끈 머리글로 지금 부분들을 묶는다.
// 표식이 있는 문서는 빠른 길도 예전 길을 그대로 탄다. 두 길의 결과는 묶음 안 파일 차례와 바이트까지 같아야 한다 — 묶음 통째로도 같다
// (폴더 항목의 시각 4바이트만 뺀다: JSZip 이 묶을 때의 지금 시각을 적어 같은 문서를 두 번 저장해도 다르다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { HwpxDoc } from '../engine/doc.js';
import { HwpxContainer } from '../engine/container.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const list = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /\.hwpx$/i.test(n)).map((n) => path.join(dir, n)) : []);
const FILES = [...list(path.join(here, 'fixtures')), ...list(path.join(here, 'samples'))];
const fx = (name) => fs.readFileSync(path.join(here, 'fixtures', name));

async function parts(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const out = [];
  for (const [name, f] of Object.entries(zip.files)) if (!f.dir) out.push([name, Buffer.from(await f.async('uint8array'))]);
  return out;
}

// 묶음 안 폴더 항목(Contents/ …)의 시각을 0 으로 가린 사본(파일 항목의 시각은 1980-01-01 고정이라 그대로 견준다)
function maskDirDates(buf) {
  const b = Buffer.from(buf); let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  assert.ok(e >= 0, 'ZIP 끝 기록');
  const n = b.readUInt16LE(e + 10); let p = b.readUInt32LE(e + 16);
  for (let k = 0; k < n; k++) {
    assert.equal(b.readUInt32LE(p), 0x02014b50, 'ZIP 중앙 목록');
    const nl = b.readUInt16LE(p + 28); const xl = b.readUInt16LE(p + 30); const cl = b.readUInt16LE(p + 32); const lo = b.readUInt32LE(p + 42);
    if (b[p + 46 + nl - 1] === 0x2f) { b.writeUInt32LE(0, p + 12); b.writeUInt32LE(0, lo + 10); }
    p += 46 + nl + xl + cl;
  }
  return b;
}

/**
 * 같은 바이트로 문서 둘을 읽어 한쪽은 예전 길, 다른 쪽은 빠른 길 → 결과 파일과 두 문서에 남은 상태가 같은지 본다.
 * → { fast(빠른 길을 탔는가), want, got, a(예전 길을 탄 문서), b(빠른 길을 탄 문서) }
 */
async function bothWays(bytes, name) {
  const a = await HwpxDoc.load(bytes); const b = await HwpxDoc.load(bytes);
  const fast = b._noChangeMarks();
  const before = { header: b.header.xml, tracking: b.trackingEnabled() };
  const want = await (await a.viewerCopy({ tolerant: true })).save();
  const got = await b.viewerBytes({ tolerant: true });
  const pw = await parts(want); const pg = await parts(got);
  assert.deepEqual(pg.map(([n]) => n), pw.map(([n]) => n), `${name}: 묶음 안 파일 차례`);
  for (let i = 0; i < pw.length; i++) assert.ok(pw[i][1].equals(pg[i][1]), `${name}: ${pw[i][0]} 가 다르다(${pw[i][1].length}B / ${pg[i][1].length}B)`);
  assert.ok(maskDirDates(want).equals(maskDirDates(got)), `${name}: 묶음 바이트(폴더 시각 제외)가 다르다`);
  // 이 문서에 남는 것도 예전 길과 같다: 저장의 앞 단계가 고친 본문·컨테이너, 건너뛴 변경 목록. 추적 표시·머리글은 그대로다
  assert.equal(b.trackingEnabled(), before.tracking, `${name}: 추적 표시가 바뀌었다`);
  assert.equal(b.header.xml, before.header, `${name}: 머리글이 바뀌었다`);
  assert.equal(b.header.xml, a.header.xml, `${name}: 두 문서의 머리글`);
  assert.deepEqual(b.sections.map((s) => s.xml), a.sections.map((s) => s.xml), `${name}: 두 문서의 본문`);
  assert.deepEqual([...b.container.order], [...a.container.order], `${name}: 컨테이너 파일 차례`);
  for (const n of a.container.order) assert.ok(Buffer.from(a.container.getBytes(n)).equals(Buffer.from(b.container.getBytes(n))), `${name}: 컨테이너의 ${n}`);
  assert.deepEqual([b.lastTolerantSkips, b.lastTolerantDetail], [a.lastTolerantSkips, a.lastTolerantDetail], `${name}: lastTolerant*`);
  // 다음 저장도 같다
  assert.ok(maskDirDates(await a.save()).equals(maskDirDates(await b.save())), `${name}: 그 뒤의 저장`);
  return { fast, want, got, a, b };
}

/** 엔진의 저장 손질(save 의 앞 단계)을 거치지 않고 묶음 안 파일만 바꾼 HWPX — '밖에서 온 파일'의 여러 상태를 만든다 */
async function rewrite(bytes, edit) {
  const c = await HwpxContainer.load(bytes);
  edit(c);
  return c.save();
}
const sectionNamesOf = (c) => c.order.filter((n) => /^Contents\/section\d+\.xml$/.test(n));

test('viewerBytes: 예전 길(viewerCopy → save)과 같은 파일', async () => {
  assert.ok(FILES.length >= 10, `시험 문서가 너무 적다(${FILES.length})`);
  let fast = 0; let slow = 0;
  for (const file of FILES) {
    const bytes = fs.readFileSync(file);
    try { await HwpxDoc.load(bytes); } catch { continue; }   // 엔진이 못 읽는 시험지는 이 시험의 대상이 아니다
    const r = await bothWays(bytes, path.basename(file));
    if (r.fast) fast++; else slow++;
  }
  // 두 갈래를 모두 지났는지(시험지에 변경 추적이 든 것과 없는 것이 다 있다)
  assert.ok(fast >= 3, `빠른 길을 탄 문서가 너무 적다(${fast})`);
  assert.ok(slow >= 3, `예전 길을 탄 문서(변경 추적 표식 있음)가 너무 적다(${slow})`);
});

test('viewerBytes: 추적이 켜져 있고 표식이 없는 문서 — 사본의 머리글만 추적 끔', async () => {
  const doc = await HwpxDoc.load(fx('tool_memo_tracked.hwpx'));
  // 표식을 모두 수락해 '추적 켬 + 표식 없음' 상태를 만든다(실시간 '고친 글만' 문서의 보통 상태)
  doc.acceptAll({ tolerant: true }); doc.setTracking(true);
  const bytes = await doc.save();
  const clean = await HwpxDoc.load(bytes);
  assert.equal(clean.trackingEnabled(), true);
  assert.equal(clean._noChangeMarks(), true, '수락 뒤에는 표식이 없어야 한다');
  const got = await HwpxDoc.load(await clean.viewerBytes({ tolerant: true }));
  assert.equal(got.trackingEnabled(), false, '사본은 추적이 꺼져 있어야 한다');
  assert.equal(clean.trackingEnabled(), true, '원래 문서의 추적 표시는 그대로여야 한다');
  assert.deepEqual(got.paragraphs({ view: 'final' }).map((p) => p.text), clean.paragraphs({ view: 'final' }).map((p) => p.text));
  assert.equal((await bothWays(bytes, '추적 켬·표식 없음')).fast, true);
});

test('viewerBytes: 추적 설정 요소가 없는 머리글 — 꺼진 설정을 더한 사본(예전 길과 같다)', async () => {
  let had = 0;
  const bytes = await rewrite(fx('toc_source.hwpx'), (c) => {
    const xml = c.getText('Contents/header.xml');
    const out = xml.replace(/<hh:trackchageConfig\b[^>]*\/>/, () => { had++; return ''; });
    c.setText('Contents/header.xml', out);
  });
  assert.equal(had, 1, '시험 문서에 추적 설정 요소가 있어야 한다');
  const r = await bothWays(bytes, '추적 설정 요소 없음');
  assert.equal(r.fast, true);
  assert.ok(!/<hh:trackchageConfig\b/.test(r.b.header.xml), '원래 문서의 머리글에는 여전히 없다');
  const got = await HwpxDoc.load(r.got);
  assert.match(got.header.xml, /<hh:trackchageConfig flags="56"\/><\/hh:head>/);
});

test('viewerBytes: 저장의 앞 단계가 문서를 고치는 파일(메모 zorder·남는 차트 부분·대체 갈래 캡션)도 같다', async () => {
  // ① zorder 없는 메모 시작(편집기·예전 내보내기가 쓴 메모) — 저장할 때 zorder 를 단다(memoZorderFix)
  let stripped = 0;
  const memo = await rewrite(fx('codes_hangul_all.hwpx'), (c) => {
    for (const n of sectionNamesOf(c)) {
      c.setText(n, c.getText(n).replace(/<hp:fieldBegin\b[^>]*\stype="MEMO"[^>]*>/g, (tag) => tag.replace(/\szorder="[^"]*"/, () => { stripped++; return ''; })));
    }
  });
  assert.ok(stripped >= 1, '시험 문서에 zorder 가 달린 메모가 있어야 한다');
  const m = await bothWays(memo, 'zorder 없는 메모');
  assert.equal(m.fast, true);
  const fixed = await HwpxDoc.load(m.got);
  assert.ok(fixed.sections.every((s) => !/<hp:fieldBegin\b(?![^>]*\szorder=)[^>]*\stype="MEMO"/.test(s.xml)), '사본의 메모에는 zorder 가 있다');

  // ② 아무도 안 가리키는 차트 부분 — 저장할 때 거둔다(pruneChartParts)
  const stray = await rewrite(fx('chart_hangul_two.hwpx'), (c) => { c.setText('Chart/chart9.xml', '<c:chartSpace xmlns:c="x"/>'); });
  assert.ok((await HwpxContainer.load(stray)).has('Chart/chart9.xml'));
  const s = await bothWays(stray, '남는 차트 부분');
  assert.equal(s.fast, true);
  assert.ok(!(await HwpxContainer.load(s.got)).has('Chart/chart9.xml'), '사본에는 남는 차트 부분이 없다');

  // ③ 대체 갈래(hp:default) 캡션 사본만 옛 글 — 저장할 때 첫 갈래 글로 맞춘다(syncSwitchCopies)
  const cap = await HwpxDoc.load(fx('chart_hangul_caption.hwpx'));
  cap.acceptAll({ tolerant: true });
  let swapped = 0;
  const stale = await rewrite(await cap.save(), (c) => {
    for (const n of sectionNamesOf(c)) {
      const xml = c.getText(n); const at = xml.lastIndexOf('시험 차트 캡션');
      if (at < 0 || xml.indexOf('시험 차트 캡션') === at) continue;
      c.setText(n, `${xml.slice(0, at)}옛 차트 캡션${xml.slice(at + '시험 차트 캡션'.length)}`); swapped++;
    }
  });
  assert.equal(swapped, 1, '시험 문서의 캡션이 두 갈래에 있어야 한다');
  const before = await HwpxDoc.load(stale);
  assert.ok(before.sections.some((sec) => sec.xml.includes('옛 차트 캡션')));
  const t = await bothWays(stale, '대체 갈래 캡션');
  assert.equal(t.fast, true);
  const synced = await HwpxDoc.load(t.got);
  assert.ok(synced.sections.every((sec) => !sec.xml.includes('옛 차트 캡션')), '사본의 대체 갈래 캡션은 첫 갈래 글이다');
});

test('viewerBytes: 머리글에만 변경 항목이 남은 문서는 예전 길 그대로', async () => {
  const doc = await HwpxDoc.load(fx('toc_source.hwpx'));
  assert.equal(doc._noChangeMarks(), true);
  doc.header.addChange('Insert', doc.header.ensureAuthor('시험'));
  const bytes = await doc.save();
  const r = await bothWays(bytes, '머리글에만 변경 항목');
  assert.equal(r.fast, false, '머리글에 변경 항목이 있으면 빠른 길을 타지 않는다');
});
