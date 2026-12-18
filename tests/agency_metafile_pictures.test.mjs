// [hwpx-cowork] 2026-12-13 기관 서식 skill 이 예시 문서의 메타파일 그림(WMF·EMF)을 그대로 배우고 쓴다(실험 agency5 e5-cx-2 — 산업부 공고문 「평가 절차 흐름표」
// 칸의 화살표 BinData/image1.wmf(자리 표시 머리 없는 표준 WMF — 크기는 SetWindowExt 레코드) 를 skill_save 가 '머리 0100090000037c0b' 로 거절했다).
// 사용자 규칙: AI 실수가 아니라 서버 규칙 — 한/글 문서가 담은 그림이면 그대로 싣고, 크기는 파일 머리 → 없으면 예시 그림 요소의 크기.
// 쓰는 곳: skill_save(표 꼴 칸 그림·images) → 묶음 agency/images/image-n.wmf → 표 꼴(look) 칸 그림(server/service.js _cellMakers → engine/doc.js 칸 그림)·
// figure {image}(server/mcp2/service.js → proposeFigure image_base64 → _normFigure → engine insertPictureAfter). 시험 그림은 이 파일이 만든 바이트(실제 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { loadDoc, saveDoc, logoPng } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { metafileInfo, pictureFileInfo, imageInfo } from '../engine/picture.js';
import { validateImage } from '../server/image-integrity.js';
import { runSkillOp } from '../server/agency-skill.js';
import { agencyBundle, imageFileName } from '../server/agency-look.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

setAgencySkill(true);
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };

// ── 메타파일 바이트(MS-WMF 2.3·MS-EMF 2.3.4.2 꼴) ──
const rec = (fn, params) => { const b = Buffer.alloc(6 + params.length * 2); b.writeUInt32LE(3 + params.length, 0); b.writeUInt16LE(fn, 4); params.forEach((v, i) => b.writeInt16LE(v, 6 + i * 2)); return b; };
/** 표준 WMF(01 00 09 00 …) — ext 를 주면 SetWindowExt(논리 크기) 레코드, 아니면 크기 없는 파일 */
function wmf(ext = null) {
  // SetWindowOrg · (SetWindowExt) · SetBkColor · EOF
  const body = Buffer.concat([rec(0x020b, [0, 0]), ...(ext ? [rec(0x020c, [ext.h, ext.w])] : []), rec(0x0201, [-1, 0]), rec(0x0000, [])]);
  const head = Buffer.alloc(18);
  head.writeUInt16LE(1, 0); head.writeUInt16LE(9, 2); head.writeUInt16LE(0x0300, 4); head.writeUInt32LE((18 + body.length) / 2, 6); head.writeUInt32LE(5, 12);
  return Buffer.concat([head, body]);
}
/** 자리 표시 WMF(D7 CD C6 9A — 경계 상자·inch) */
function placeable(inner, right, bottom, inch) {
  const p = Buffer.alloc(22);
  p.writeUInt32LE(0x9ac6cdd7, 0); p.writeInt16LE(right, 10); p.writeInt16LE(bottom, 12); p.writeUInt16LE(inch, 14);
  let x = 0; for (let i = 0; i < 20; i += 2) x ^= p.readUInt16LE(i); p.writeUInt16LE(x, 20);
  return Buffer.concat([p, inner]);
}
/** EMF(01 00 00 00 … ' EMF' @40) — rclFrame 0.01mm 단위 */
function emf(w100, h100) {
  const h = Buffer.alloc(88);
  h.writeUInt32LE(1, 0); h.writeUInt32LE(88, 4); h.writeInt32LE(99, 16); h.writeInt32LE(49, 20); h.writeInt32LE(w100, 32); h.writeInt32LE(h100, 36);
  h.writeUInt32LE(0x464d4520, 40); h.writeUInt32LE(0x10000, 44); h.writeUInt32LE(88 + 20, 48); h.writeUInt32LE(2, 52); h.writeUInt16LE(1, 56);
  const eof = Buffer.alloc(20); eof.writeUInt32LE(14, 0); eof.writeUInt32LE(20, 4); eof.writeUInt32LE(16, 12); eof.writeUInt32LE(20, 16);
  return Buffer.concat([h, eof]);
}
const ARROW = wmf({ w: 263, h: 626 });   // e5 의 image1.wmf 와 같은 SetWindowExt(263×626) — 머리에 크기 없음
const BARE = wmf();                         // 크기 레코드도 없는 WMF
const SEAL = placeable(wmf(), 1440, 720, 1440);   // 1×0.5 inch → 96×48 px

test('그림 파일 판정: 메타파일은 metafile 을 켠 길만 받고, 크기는 머리·SetWindowExt·EMF rclFrame, 잘린 파일은 자리와 함께 거절', () => {
  assert.equal(imageInfo(ARROW), null, 'imageInfo(모델·브라우저로 보내는 그림 판정)는 래스터만 그대로');
  assert.throws(() => validateImage(ARROW), /머리가 PNG·JPEG·GIF·BMP 꼴이 아니거나 크기를 읽지 못함 — 머리 0100090000/, '기본(첨부 올리기 등)은 예전대로');
  assert.deepEqual(validateImage(ARROW, { metafile: true }), { ext: 'wmf', mime: 'image/wmf', width: 263, height: 626, metafile: true });
  assert.deepEqual(metafileInfo(SEAL), { ext: 'wmf', mime: 'image/wmf', width: 96, height: 48, metafile: true });
  assert.deepEqual(validateImage(emf(2540, 1270), { metafile: true }), { ext: 'emf', mime: 'image/emf', width: 96, height: 48, metafile: true });
  assert.equal(metafileInfo(BARE).width, 0, '크기를 모르면 0');
  assert.equal(pictureFileInfo(BARE), null, '크기를 정하지 못하면 null');
  assert.deepEqual(pictureFileInfo(BARE, { w: 7500, h: 15000 }), { ext: 'wmf', mime: 'image/wmf', width: 100, height: 200, metafile: true, sizeFrom: 'element' }, '그림 요소 크기(HU ÷ 75)');
  assert.throws(() => validateImage(ARROW.subarray(0, ARROW.length - 6), { metafile: true }), /WMF 끝 레코드\(META_EOF\)가 없음/);
  const longRec = Buffer.from(ARROW); longRec.writeUInt32LE(9999, 18);
  assert.throws(() => validateImage(longRec, { metafile: true }), /WMF 0번째 레코드\(18바이트 자리, 함수 0x20b\)의 길이\(19998바이트\)가 파일 끝을 넘음/);
  assert.throws(() => validateImage(emf(2540, 1270).subarray(0, 100), { metafile: true }), /EMF 머리의 파일 길이\(108바이트\)가 실제 100바이트보다 김/);
  assert.throws(() => validateImage(Buffer.from('not a picture at all'), { metafile: true }), /PNG·JPEG·GIF·BMP·WMF·EMF 꼴이 아니거나/);
  assert.equal(imageFileName('image-1.wmf'), true); assert.equal(imageFileName('image-2.EMF'), true); assert.equal(imageFileName('x.tiff'), false);
});

/** 예시: 1×2 표(0칸 = 화살표 WMF — 크기 없는 머리, 그림 요소 12×28mm) + 본문 그림(자리 표시 WMF 도장) */
function example() {
  const doc = loadDoc(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, ['평가 절차']);
  const { tableKey } = doc.insertTableAfter(0, 1, { rows: [['', '접수']], headerRows: 0 });
  doc.editTable(tableKey, [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ figure: { aid: 'a', widthMm: 12 } }] }], { images: () => logoPng(30, 70, 'diamond') });
  // 칸 그림 파일을 한/글 문서처럼 WMF 로(같은 그림 요소 — 크기는 그림 요소에만 있다)
  const sec = doc.sections[0];
  const old = /binaryItemIDRef="([^"]+)"/.exec(sec.xml)[1];
  const bin = doc._addBinary(BARE, { ext: 'wmf', mime: 'image/wmf' });
  sec.load(sec.xml.replace(`binaryItemIDRef="${old}"`, `binaryItemIDRef="${bin}"`));
  doc.removeUnusedBinary(old);
  const last = doc.sections[0].bodyParas.length - 1;
  doc.insertPictureAfter(0, last, { data: SEAL, widthMm: 20 });
  if (doc.changes().length) doc.acceptAll();
  const out = loadDoc(saveDoc(doc));
  const seal = out.figures().find((f) => !f.ref.includes('/n'));
  return { doc: out, tableKey: out.tables()[0].key, sealRef: seal.ref };
}

async function learn() {
  const ex = example();
  let record = null;
  const service = { _read: (_id, fn) => fn(), _engine: (fn) => fn(), _load: () => ({ doc: ex.doc, meta: { title: '예시' } }),
    chat: { findOwnSkill: () => record, putSkillVersion: (_owner, fields, pack) => { const skill = { ...fields, id: 'k1', version: (record?.skill.version || 0) + 1 }; record = { skill, archive: pack.archive }; return skill; } } };
  // e5-cx-2 와 같은 꼴의 호출: 고정 표 꼴(칸 그림 = WMF) + 그림
  await runSkillOp(service, 'd1', { op: { op: 'skill_save', name: '흐름', instructions: '절차는 표로 쓴다', tables: [{ name: '흐름표', from: ex.tableKey, kind: 'fixed' }], images: [{ name: '도장', from: ex.sealRef }] } }, { name: '시험 사용자', role: 'editor' });
  return { ex, archive: record.archive };
}

test('skill_save: 표 꼴 칸의 WMF·본문 WMF 그림을 그대로 묶음에 — 크기는 예시 그림 요소, 묶음 그림을 다시 열 수 있다', async () => {
  const { ex, archive } = await learn();
  const zip = await JSZip.loadAsync(archive);
  const mf = JSON.parse(await zip.file('흐름/agency/manifest.json').async('string'));
  const byName = Object.fromEntries(mf.images.map((im) => [im.name, im]));
  assert.deepEqual(Object.keys(byName).sort(), ['도장', '흐름표 그림1'].sort(), JSON.stringify(mf.images));
  assert.match(byName['흐름표 그림1'].file, /^image-\d+\.wmf$/); assert.match(byName['도장'].file, /^image-\d+\.wmf$/);
  assert.ok((await zip.file(`흐름/agency/images/${byName['흐름표 그림1'].file}`).async('nodebuffer')).equals(BARE), '그림 바이트 그대로(다시 그리지 않음)');
  assert.ok((await zip.file(`흐름/agency/images/${byName['도장'].file}`).async('nodebuffer')).equals(SEAL));
  const exPic = ex.doc.figures().find((f) => f.ref.includes('/n'));
  assert.ok(Math.abs(byName['흐름표 그림1'].width_mm - (exPic.width / 7200) * 25.4) < 0.003, `크기는 예시 그림 요소에서 — ${byName['흐름표 그림1'].width_mm}mm`);
  const looks = JSON.parse(await zip.file('흐름/agency/looks.json').async('string'));
  assert.equal(looks['흐름표'].cells[0][0].pictures[0].image, '흐름표 그림1');
  const bundle = await agencyBundle({ name: '흐름.skill' }, archive);
  const { asset } = await bundle.image('흐름표 그림1');
  assert.deepEqual([asset.ext, asset.file], ['wmf', '서식 그림.wmf']);
  assert.match(await zip.file('흐름/SKILL.md').async('string'), /「도장」/);
});

test('쓰기(서비스 v3 edit): 표 꼴의 칸 WMF 와 figure {image} WMF 가 제안·반영까지 — BinData 는 .wmf·image/wmf, 크기는 꼴·예시', { timeout: 120000 }, async (t) => {
  const { ex, archive } = await learn();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-metafile-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const docId = store.create({ fileName: '새 공고.hwpx', bytes: blankBytes(), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '흐름 서식으로', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  const skAid = (await service.addAttachment(docId, { name: '흐름.skill', bytes: archive }, user)).aid;
  const ops = [
    { op: 'table', after: 's0/p0', rows: [['', '심사']], header_rows: 0, look: { attachment_id: skAid, name: '흐름표' } },
    { op: 'figure', after: 's0/p0', attachment_id: skAid, image: '도장' },
  ];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry.failed || dry.apply_failed));
  const out = await service.agentEdit(docId, { rid, ops }, user, 'codex');
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out.failed || out.apply_failed));
  for (const p of (await service.listProposals(docId)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await service.applyProposal(docId, p.pid, user);
  const doc = await store.doc(docId);
  const figs = doc.figures();
  assert.equal(figs.length, 2, figs.map((f) => f.ref).join(' '));
  const cellFig = figs.find((f) => f.ref.includes('/n')), bodyFig = figs.find((f) => !f.ref.includes('/n'));
  assert.ok(Buffer.from(doc.binaryItem(cellFig.binId).bytes).equals(BARE), '칸 그림 = 묶음의 WMF 그대로');
  assert.ok(Buffer.from(doc.binaryItem(bodyFig.binId).bytes).equals(SEAL), '본문 그림 = 묶음의 WMF 그대로');
  const hpf = doc.container.getText('Contents/content.hpf');
  assert.equal([...hpf.matchAll(/href="BinData\/[^"]+\.wmf" media-type="image\/wmf"/g)].length, 2, hpf);
  const exCell = ex.doc.figures().find((f) => f.ref.includes('/n'));
  assert.deepEqual([cellFig.width, cellFig.height], [exCell.width, exCell.height], '칸 그림 크기 = 예시 그림 요소(파일 머리에 크기가 없어도)');
  const exSeal = ex.doc.figures().find((f) => !f.ref.includes('/n'));
  assert.equal(bodyFig.width, exSeal.width, '본문 그림 폭 = 예시 폭');
  assert.ok(Math.abs(bodyFig.height - exSeal.height) <= 2, `높이는 파일 비율(96×48) — ${bodyFig.height} vs ${exSeal.height}`);
});

// [2026-12-15] 칸 안 새 표도 skill 의 표 꼴 이름(look {attachment_id, name})을 받는다 — 꼴 칸 그림(WMF)은 첨부로 올려 칸 안 표의 칸에(표 안의 표)
test('쓰기(서비스 v3 edit): 표 칸 안 새 표의 표 꼴 이름 — 꼴 JSON 으로 풀고 칸 WMF 그림까지, dry_run·저장·반영', { timeout: 120000 }, async (t) => {
  const { ex, archive } = await learn();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-metafile-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const src = loadDoc(blankBytes()); src.insertTableAfter(0, 0, { rows: [['절차', '그림']], headerRows: 0 });
  const docId = store.create({ fileName: '칸 안 꼴.hwpx', bytes: saveDoc(src), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '흐름 서식으로', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  const skAid = (await service.addAttachment(docId, { name: '흐름.skill', bytes: archive }, user)).aid;
  const outerCells = (await store.doc(docId)).tables()[0].cells;
  const at = outerCells[0].refs[0];
  // 같은 바깥 표의 다른 칸에 svg 그림도 한 호출에(검증 지적 — 꼴 그림 첨부 뒤 칸 svg 를 PNG 로 바꾸는 길을 건너뛰어 TABLE_SPEC 로 거절되던 조합)
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#3366cc"/></svg>';
  const ops = [{ op: 'table', after: at, rows: [['', '심사']], header_rows: 0, look: { attachment_id: skAid, name: '흐름표' }, edits: [{ op: 'fill', range: { row_from: 0, row_to: 0, col_from: 1, col_to: 1 }, color: '#EEEEEE' }] },
    { op: 'figure', after: outerCells[1].refs[0], svg }];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry).slice(0, 800));
  const out = await service.agentEdit(docId, { rid, ops }, user, 'codex');
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify(out).slice(0, 800));
  const pending = (await service.listProposals(docId)).filter((x) => x.status === 'pending');
  assert.ok(pending.length >= 1 && pending.every((p) => p.type === 'table_edit'), JSON.stringify(pending.map((p) => p.type)));
  const cellTable = pending.flatMap((p) => p.tableEdit.ops).flatMap((o) => o.paragraphs || []).find((e) => e.table).table;
  assert.equal(cellTable.look.kind, 'fixed', '꼴 이름 → 꼴 JSON'); assert.ok(cellTable.pictureAids?.['흐름표 그림1'], JSON.stringify(cellTable.pictureAids));
  for (const p of pending.sort((a, b) => a.pid - b.pid)) await service.applyProposal(docId, p.pid, user);
  const doc = await store.doc(docId);
  assert.ok(doc.figures().some((f) => f.ref.startsWith(outerCells[1].refs[0].replace(/\/n\d+$/, '/n')) && !Buffer.from(doc.binaryItem(f.binId).bytes).equals(BARE)), '칸(0, 1)의 svg 그림(PNG) — ' + doc.figures().map((f) => f.ref).join(' '));
  const inner = doc.tables().find((x) => x.key.includes('/n'));
  assert.ok(inner, doc.tables().map((x) => x.key).join(' '));
  const fig = doc.figures().find((f) => f.ref.startsWith(inner.key.replace(/#t\d+$/, '') + '/n'));
  assert.ok(fig, '칸 안 표의 칸 그림: ' + doc.figures().map((f) => f.ref).join(' '));
  assert.ok(Buffer.from(doc.binaryItem(fig.binId).bytes).equals(BARE), '꼴 칸 그림 = 묶음의 WMF 그대로');
  const exCell = ex.doc.figures().find((f) => f.ref.includes('/n'));
  assert.deepEqual([fig.width, fig.height], [exCell.width, exCell.height]);
  const { sec, t: tt } = doc._tableTarget(inner.key);
  const tcs = [...sec.xml.slice(tt.start, tt.end).matchAll(/<hp:tc\b[^>]*borderFillIDRef="(\d+)"/g)].map((m) => m[1]);
  const fillOf = (id) => new RegExp(`<hh:borderFill id="${id}"[\\s\\S]*?</hh:borderFill>`).exec(doc.header.xml)?.[0] || '';
  assert.match(fillOf(tcs[1]), /faceColor="#EEEEEE"/i, 'edits 의 칸 배경(칸(0, 1))');
});

test('figure: 크기를 정하지 못하는 WMF 는 까닭을 말하는 오류 · 올렸던 첨부는 거둔다', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-metafile-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'x.hwpx', bytes: blankBytes(), by: user.name }).id;
  await assert.rejects(service.proposeFigure(docId, { afterRef: 's0/p0', imageBase64: BARE.toString('base64'), fileName: '서식 그림.wmf' }, user),
    (e) => e.code === 'BAD_IMAGE' && /그림 크기가 파일에 적혀 있지 않은 WMF/.test(e.message));
  assert.equal((await service.listAttachments(docId)).length, 0, '실패한 그림의 첨부는 남기지 않는다');
  // 크기가 있는 WMF 는 image_base64 로도 들어간다(EMF 도)
  for (const bytes of [ARROW, emf(2540, 1270)]) {
    const p = await service.proposeFigure(docId, { afterRef: 's0/p0', imageBase64: bytes.toString('base64'), fileName: '그림' }, user);
    assert.ok(p.pid, JSON.stringify(p));
  }
});
