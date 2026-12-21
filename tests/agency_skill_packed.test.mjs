// [hwpx-cowork] 2026-12-20 기관 서식 skill 묶음의 예시·뼈대 = 압축한 HWPX(engine/zip-sync.js writeZipSync {deflate} · engine/toc.js docBytesPackedSync·packHwpxSync)
//  ① 압축 꼴로 써도 읽기(readZipSync 한도·JSZip·HwpxDoc)가 같은 자료를 돌려준다 — 줄지 않는 자료(PNG)는 STORE
//  ② 긴 문서: 무압축이면 8MB 를 넘는 본문 XML 의 예시도 학습된다(그림을 자리 그림으로 바꾸거나 빼지 않는다) · 묶음 안 예시·뼈대가 압축 꼴 · read(view='frame')
//  ③ 압축해도 8MB 를 넘으면(줄지 않는 그림이 대부분) 거절 글이 그림·글 몫을 사실로 적는다
// 문서는 시험이 만든 합성 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { HwpxContainer } from '../engine/container.js';
import { writeZipSync, readZipSync, DOC_READ_LIMITS } from '../engine/zip-sync.js';
import { docBytesSync, docBytesPackedSync, packHwpxSync } from '../engine/toc.js';
import { encodePng } from '../server/image-convert.js';
import { containerFromBytesSync as readContainer } from '../engine/toc.js';   // [hwpx-cowork] 2026-12-20 S6 조각 사례

const blank = () => HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
function noisePng(w, h, seed) {
  const rgba = Buffer.alloc(w * h * 4); let s = seed >>> 0;
  for (let i = 0; i < rgba.length; i++) { s = (Math.imul(s, 1103515245) + 12345) >>> 0; rgba[i] = (i & 3) === 3 ? 255 : (s >>> 16) & 255; }
  return encodePng({ width: w, height: h, rgba, alpha: false });
}
/** 되풀이가 적당히 섞인 긴 글(보통 문서 글처럼 압축된다) */
function longLines(n) {
  const words = ['마을기업', '지원', '사업', '신청', '자격', '요건', '심사', '기준', '운영', '보조금', '정산', '서류', '제출', '기간', '대상', '선정', '평가', '점검', '교육', '컨설팅'];
  let s = 7; const pick = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return words[(s >>> 16) % words.length]; };
  return Array.from({ length: n }, (_, i) => `${i + 1}. ${Array.from({ length: 24 }, pick).join(' ')}`);
}

test('writeZipSync {deflate}: 같은 자료를 읽고, 줄지 않는 자료와 mimetype 은 STORE', async () => {
  const xml = new TextEncoder().encode('<a>' + '가나다라마바사 '.repeat(20000) + '</a>');
  const png = noisePng(64, 64, 3);
  const files = new Map([['mimetype', new TextEncoder().encode('application/hwp+zip')], ['Contents/section0.xml', xml], ['BinData/image1.png', png], ['empty.txt', new Uint8Array(0)]]);
  const c = new HwpxContainer(files, ['Contents/section0.xml', 'mimetype', 'BinData/image1.png', 'empty.txt']);
  const stored = writeZipSync(c); const packed = writeZipSync(c, { deflate: true });
  assert.ok(packed.length < stored.length / 5, `압축 ${packed.length} · 무압축 ${stored.length}`);
  const back = readZipSync(packed, DOC_READ_LIMITS);
  for (const [k, v] of files) assert.deepEqual(Buffer.from(back.files.get(k)), Buffer.from(v), k);
  assert.equal(back.order[0], 'mimetype', 'mimetype 이 먼저');
  const z = await JSZip.loadAsync(packed);
  const method = (n) => z.files[n]._data.compression.magic;
  assert.equal(method('mimetype'), '\x00\x00'); assert.equal(method('BinData/image1.png'), '\x00\x00', '줄지 않는 PNG 는 STORE');
  assert.equal(method('Contents/section0.xml'), '\x08\x00');
  assert.equal(await z.file('Contents/section0.xml').async('string'), new TextDecoder().decode(xml));
  // 한도 안 읽기는 기록한 크기보다 크게 풀리는 자료를 거절한다(압축 꼴에서도 그대로)
  assert.throws(() => readZipSync(packed, { ...DOC_READ_LIMITS, entry: 1000 }), /한도/);
});

test('docBytesPackedSync·packHwpxSync: 문서 사본이 같은 글·같은 자료', async () => {
  const doc = await blank();
  doc.insertFinalParagraphsAfter(0, doc.sections[0].bodyParas.length - 1, longLines(200));
  const stored = Buffer.from(docBytesSync(doc)); const packed = Buffer.from(docBytesPackedSync(doc));
  assert.ok(packed.length < stored.length, `${packed.length} < ${stored.length}`);
  assert.deepEqual(Buffer.from(packHwpxSync(stored)), packed, '이미 만든 무압축 사본을 압축한 것과 같다');
  const a = await HwpxDoc.load(stored); const b = await HwpxDoc.load(packed);
  assert.deepEqual(b.paragraphs().map((p) => p.text), a.paragraphs().map((p) => p.text));
  assert.equal(b.header.xml, a.header.xml);
});

test('임시 서버: 무압축이면 8MB 를 넘는 긴 예시도 학습되고 그림을 건드리지 않는다 · 묶음 안 예시·뼈대는 압축 꼴', { timeout: 600000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const doc = await blank();
  doc.insertPictureAfter(0, doc.sections[0].bodyParas.length - 1, { data: noisePng(300, 300, 11), widthMm: 60 });   // 256KB 넘는 그림 — 예전에는 자리 그림으로 바뀌었다
  if (doc.changes().length) doc.acceptAll();
  const head = doc.sections[0].bodyParas.length;
  doc.insertFinalParagraphsAfter(0, head - 1, ['□ 가상 큰 항목', '○ 가상 내용', ...longLines(26000)]);
  const stored = Buffer.from(docBytesSync(doc));
  assert.ok(stored.length > 8.5 * 1048576, `무압축 사본 ${stored.length} — 예전 한도 8MB 를 넘는 시험 문서`);
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(docBytesPackedSync(doc)), '긴 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid = s.thread.turns.at(-1).rid; await m.task(ex.id, rid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '긴 예시 시험', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '긴 시험 큰 항목', from: `s0/p${head}` }, { name: '긴 시험 내용', from: `s0/p${head + 1}` }],
    skeletons: [{ name: '머리 묶음', from: `s0/p${head}`, to: `s0/p${head + 1}`, use: '큰 항목과 내용' }] }], { rid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed || saved).slice(0, 900));
  const out = saved.skills[0];
  assert.ok(out.example_bytes < 8 * 1048576 && out.example_bytes < stored.length / 3, `압축한 예시 ${out.example_bytes}`);
  assert.equal(out.pictures_placeholder, undefined, '그림을 자리 그림으로 바꾸지 않는다');
  assert.equal(out.pictures_dropped, undefined, '그림을 빼지 않는다');
  const st = await A(`/api/docs/${ex.id}/requests/${rid}`);
  const res = await fetch(`${srv.base}/api/chat/skills/${st.agencySkill.id}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } });
  const bundle = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const entry = (re) => Object.values(bundle.files).find((f) => re.test(f.name));
  for (const re of [/agency\/example\.hwpx$/, /agency\/skeletons\/skeleton-1\.hwpx$/]) {
    const inner = await JSZip.loadAsync(await entry(re).async('nodebuffer'));
    assert.equal(inner.files['Contents/section0.xml']._data.compression.magic, '\x08\x00', `${re} 의 본문은 압축 꼴`);
    assert.equal(inner.files.mimetype._data.compression.magic, '\x00\x00');
  }
  const example = await HwpxDoc.load(await entry(/agency\/example\.hwpx$/).async('nodebuffer'));
  assert.ok(example.paragraphs().some((p) => p.text.startsWith('26000. ')), '예시 끝 문단까지 있다');
  const as = await m.edit(ex.id, [{ op: 'skill_assign', skill: st.agencySkill.id }]);
  assert.ok(!as.failed?.length, JSON.stringify(as).slice(0, 400));
  const frame = JSON.stringify(await m.read(ex.id, { view: 'frame' }));
  assert.match(frame, /영역/, '묶음 안 압축한 예시로 문서 틀을 읽는다');
});

test('임시 서버: 압축해도 8MB 를 넘으면 그림·글 몫을 적어 거절한다', { timeout: 600000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const doc = await blank();
  // 256KB 안(자리 그림으로 줄이는 문턱 아래)·1MB 안(해상도 줄이기 아래)의 잡음 그림 40장 ≈ 9MB — 압축해도 줄지 않는다
  for (let i = 0; i < 40; i++) doc.insertPictureAfter(0, doc.sections[0].bodyParas.length - 1, { data: noisePng(270, 270, 100 + i), widthMm: 40 });
  if (doc.changes().length) doc.acceptAll();
  const last = doc.sections[0].bodyParas.length;
  doc.insertFinalParagraphsAfter(0, last - 1, ['□ 가상 큰 항목']);
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(docBytesPackedSync(doc)), '그림 많은 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid = s.thread.turns.at(-1).rid; await m.task(ex.id, rid);
  // 지침이 그림 문단 범위를 가리켜 그 그림을 남기게 한다(쓰지 않는 문단의 그림 빼기에 걸리지 않게)
  const r = await m.edit(ex.id, [{ op: 'skill_save', name: '그림 많은 시험', instructions: `## 톤앤매너\n- 그림 차례는 s0/p0..s0/p${last - 1} 를 따른다`, styles: [{ name: '그림 시험 큰 항목', from: `s0/p${last}` }] }], { rid, attempt: 1, done: '저장' });
  const err = String(r.failed?.[0]?.error || '');
  assert.match(err, /압축해도 \d+\.\dMB로 skill 자료 하나의 한도 8MB 를 넘습니다/, err || JSON.stringify(r).slice(0, 600));
  assert.match(err, /그림 \d+장 \d+\.\dMB/);
  assert.match(err, /그림이 적은 쪽 범위만 든 예시나 그림을 줄인 예시/);
});

// [hwpx-cowork] 2026-12-20 S6 매크로 조각(agency/macros/<n>.hwpx — server/agency-macros.js cleanFragment)도 압축한 HWPX. 한도 8MB = 압축한 크기(읽는 쪽 SKILL_ARCHIVE_LIMITS.entry 그대로)
test('매크로 조각: 무압축이면 8MB 를 넘는 차례 범위도 압축 꼴 조각으로 만든다(끝 문단까지 같은 글)', { timeout: 600000 }, async () => {
  const { compileMacros } = await import('../server/agency-macros.js');
  const doc = await blank();
  const head = doc.sections[0].bodyParas.length;
  const lines = longLines(27000);
  doc.insertFinalParagraphsAfter(0, head - 1, lines);
  if (doc.changes().length) doc.acceptAll();
  const last = doc.sections[0].bodyParas.length - 1;
  const [m] = compileMacros(doc, [{ name: '긴 차례', kind: 'toc', from: `s0/p${head}`, to: `s0/p${last}` }]);
  assert.ok(m.bytes.length < 8 * 1048576, `압축한 조각 ${m.bytes.length}`);
  const inner = await JSZip.loadAsync(m.bytes);
  assert.equal(inner.files['Contents/section0.xml']._data.compression.magic, '\x08\x00', '조각 본문은 압축 꼴');
  assert.equal(inner.files.mimetype._data.compression.magic, '\x00\x00');
  const xmlSize = inner.files['Contents/section0.xml']._data.uncompressedSize;
  assert.ok(xmlSize > 8 * 1048576, `조각 본문 XML ${xmlSize} — 예전(무압축) 한도 8MB 를 넘는 시험`);
  const back = await HwpxDoc.load(m.bytes);
  const texts = back.paragraphs().map((p) => p.text).filter(Boolean);
  assert.equal(texts[0], lines[0]); assert.equal(texts.at(-1), lines.at(-1));
});

test('매크로 조각: 새 묶음(압축 조각)과 앞 판 묶음(무압축 조각)을 같은 자료로 읽는다', async () => {
  const { compileMacros, writeMacros, loadMacros, macroPayload } = await import('../server/agency-macros.js');
  const doc = await blank();
  doc.insertTableAfter(0, 0, { rows: [['구분', '값'], ['가', '1'], ['나', '2']], headerRows: 1 }, { author: 't' });
  doc.insertFinalParagraphsAfter(0, doc.sections[0].bodyParas.length - 1, longLines(30));
  if (doc.changes().length) doc.acceptAll();
  const n = doc.sections[0].bodyParas.length;
  const entries = compileMacros(doc, [{ name: '표', kind: 'table', table: doc.tables()[0].key }, { name: '차례', kind: 'toc', from: `s0/p${n - 30}`, to: `s0/p${n - 1}` }]);
  const bundle = async (frag) => {
    const zip = new JSZip();
    zip.file('k/SKILL.md', '---\nname: 조각 시험\n---\n');
    writeMacros(zip, 'k', entries.map((e) => ({ ...e, bytes: frag(e.bytes) })), 0);
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  };
  const fresh = await bundle((b) => b);
  const legacy = await bundle((b) => Buffer.from(docBytesSync(new HwpxDoc(readContainer(b)))));   // 앞 판 꼴 = 같은 문서의 무압축 사본
  for (const [label, bytes] of [['새 묶음', fresh], ['앞 판 묶음', legacy]]) {
    const read = await loadMacros(bytes, { fragments: true });
    assert.deepEqual(read.map((e) => e.spec.name), ['표', '차례'], label);
    for (const [i, e] of read.entries()) {
      const pay = await macroPayload(bytes, i);
      assert.deepEqual(Buffer.from(pay.bytes), Buffer.from(e.bytes), `${label} ${i}`);
      const a = await HwpxDoc.load(entries[i].bytes); const b = await HwpxDoc.load(pay.bytes);
      assert.deepEqual(b.paragraphs().map((p) => p.text), a.paragraphs().map((p) => p.text), `${label} ${i} 글`);
      assert.equal(b.sections[0].xml, a.sections[0].xml, `${label} ${i} 본문 XML`);
    }
  }
  const z = await JSZip.loadAsync(legacy);
  assert.equal((await JSZip.loadAsync(await z.file('k/agency/macros/0.hwpx').async('nodebuffer'))).files['Contents/section0.xml']._data.compression.magic, '\x00\x00', '앞 판 꼴은 무압축 조각');
});
