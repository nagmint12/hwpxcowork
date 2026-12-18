// 조판 부호 op(MCP v3 code — 2026-12-04, docs/MCP_REDESIGN_2026-11-16.md §31, engine/codes.js).
// 사용자 지시: 글자는 AI 가 친 글을 넣으면 되지만 조판 부호는 op 가 없으면 안 된다 — 머리말·꼬리말 등 모든 조판 부호를 넣고·고치고·지우는 op,
// 자주 쓰지 않는 기능의 자세한 꼴은 물을 때만(늘 보이는 도구 목록은 +400자 안).
// XML 꼴의 기준 = 한/글 2022 가 저장한 tests/fixtures/codes_hangul_codeonly.hwpx(새 번호·쪽 번호·감추기·머리말·꼬리말·책갈피·각주·미주·하이퍼링크)
// · hangul_v3_in2col_break.hwpx(구분선 있는 2단) · toc_source.hwpx(제목 차례 표시). 효과는 편집기 엔진(rhwp WASM)의 쪽 번호·쪽 글로 본다(한/글 COM 실측은 안 함)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';
import * as C from '../engine/codes.js';
import { parseOps, opsBrief, opsGuide, OPS_BRIEF_V3_BASE } from '../server/mcp2/ops.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const fixture = (name) => path.join(root, 'tests', 'fixtures', name);
const load = async (name) => HwpxDoc.load(fs.readFileSync(fixture(name)));
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const kindsOf = (doc, at) => C.listCodes(doc, at).map((c) => c.kind);
// 메모 본문(요청 메모의 '결과:' 줄 — 반영·되돌리기 때 서버가 고쳐 쓴다)은 빼고 견준다
const sectionXml = (doc) => doc.sections.map((s) => s.xml).join('\n').replace(/<hp:fieldBegin\b[^>]*type="MEMO"[\s\S]*?<\/hp:fieldBegin>/g, '<memo/>');
// 본문 글·조판 부호(제안 메모는 빼고 — 제안마다 서버가 메모를 단다)
const content = (doc) => JSON.stringify({ codes: C.codeLines(doc), text: doc.paragraphs().map((p) => `${p.ref} ${p.text}`) });

/** 빈 서식(blank.hwpx)에 본문 문단 4개 — 둘째부터 새 쪽(쪽 4개) */
async function fourPages() {
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  for (let i = 0; i < 3; i++) doc.insertFinalParagraphsAfter(0, i, [`본문${i + 2}`]);
  const s = doc.sections[0];
  s.load(s.xml.replace(/<hp:p (id="0" paraPrIDRef="[^"]*" styleIDRef="[^"]*") pageBreak="0"/g, '<hp:p $1 pageBreak="1"'));
  return doc;
}

test('읽기: 한/글이 저장한 문서의 조판 부호를 [부호 주소] 이름(값)으로 — 머리말·각주 안 글, 구역 정의는 고치지 못함', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx');
  const list = C.listCodes(doc);
  const at = (code) => list.find((c) => c.code === code);
  assert.deepEqual([at('s0/p0#c0').kind, at('s0/p0#c1').kind, at('s0/p0#c2').kind], ['section', 'columns', 'page_number']);
  assert.equal(at('s0/p0#c0').deletable, false);
  assert.equal(at('s0/p0#c1').deletable, false, '구역의 단 정의는 update 만');
  assert.deepEqual(at('s0/p8#c0').props, { num_type: 'PAGE', num: 1 });
  assert.deepEqual(at('s0/p1#c0').props, { hide: ['footer'] });
  assert.equal(at('s0/p2#c0').kind, 'footer'); assert.equal(at('s0/p2#c0').text, '꼬리'); assert.deepEqual(at('s0/p2#c0').refs, ['s0/p2/n0']);
  assert.equal(at('s0/p14#c0').kind, 'footnote'); assert.equal(at('s0/p14#c0').text, '각주 본문');
  assert.equal(at('s0/p64#c0').kind, 'hyperlink'); assert.equal(at('s0/p64#c0').props.url, 'https://example.invalid/'); assert.equal(at('s0/p64#c0').text, '링크');
  assert.equal(at('s0/p14/n0#c0').kind, 'auto_number', '각주 안 문단의 자동 번호도 보인다');
  const lines = C.codeLines(doc, 's0/p8');
  assert.deepEqual(lines, ['[s0/p8#c0] 새 번호(쪽 1) @2']);
  assert.match(C.codeLines(doc, 's0/p15').join('\n'), /^\[s0\/p15#c0\] 머리말\(양 쪽\) @0 「머리」 안 문단 s0\/p15\/n0$/);
  assert.throws(() => C.listCodes(doc, '이상한'), /읽을 범위를 모릅니다/);
});

test('엔진: 종류마다 넣기 — 한/글 XML 꼴 그대로, 저장·다시 열기 뒤에도 같은 부호', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx');
  const ref = 's0/p9';   // '가나다라' — 부호 없는 문단
  assert.equal(doc.text(ref), '가나다라');
  C.insertCode(doc, ref, { kind: 'new_number', num: 1 });
  C.insertCode(doc, ref, { kind: 'page_number', position: 'BOTTOM_RIGHT', format: 'ROMAN_SMALL', side_char: '-' });
  C.insertCode(doc, ref, { kind: 'page_hiding', hide: ['header', 'page_number'] });
  C.insertCode(doc, ref, { kind: 'header', text: '새 머리말', apply_to: 'ODD' });
  C.insertCode(doc, ref, { kind: 'footer', paragraphs: [{ text: '꼬리 1' }, { text: '꼬리 2' }] });
  C.insertCode(doc, ref, { kind: 'columns', count: 2, line: true });
  C.insertCode(doc, ref, { kind: 'bookmark', name: '책갈피1', find: '다라' });
  C.insertCode(doc, ref, { kind: 'hyperlink', url: 'https://ex.invalid/a?b=1&c=2', find: '가나' });
  C.insertCode(doc, ref, { kind: 'footnote', text: '새 각주', find: '다라' });
  C.insertCode(doc, ref, { kind: 'endnote', text: '새 미주' });
  C.insertCode(doc, ref, { kind: 'title_mark' });
  C.insertCode(doc, ref, { kind: 'auto_number', num_type: 'PAGE' });
  C.insertCode(doc, ref, { kind: 'page_start', on: 'ODD' });
  assert.equal(doc.text(ref), '가나다라', '글은 그대로');
  const xml = doc.resolve(ref).sec.xml.slice(doc.resolve(ref).p.start, doc.resolve(ref).p.end);
  // 한/글 2022 저장본의 꼴(codes_hangul_codeonly.hwpx·hangul_v3_in2col_break.hwpx)
  assert.ok(xml.includes('<hp:ctrl><hp:newNum num="1" numType="PAGE"/></hp:ctrl>'));
  assert.ok(xml.includes('<hp:ctrl><hp:pageNum pos="BOTTOM_RIGHT" formatType="ROMAN_SMALL" sideChar="-"/></hp:ctrl>'));
  assert.ok(xml.includes('<hp:ctrl><hp:pageHiding hideHeader="1" hideFooter="0" hideMasterPage="0" hideBorder="0" hideFill="0" hidePageNum="1"/></hp:ctrl>'));
  assert.ok(xml.includes('<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="1" sameGap="2268"><hp:colLine type="SOLID" width="0.12 mm" color="#000000"/></hp:colPr></hp:ctrl>'));
  assert.ok(xml.includes('<hp:ctrl><hp:bookmark name="책갈피1"/></hp:ctrl>'));
  assert.match(xml, /<hp:ctrl><hp:header id="\d+" applyPageType="ODD"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="42520" textHeight="4252" hasTextRef="0" hasNumRef="0"><hp:p id="0" paraPrIDRef="9" styleIDRef="13" /, '머리말 스타일·본문 폭·머리말 여백(한/글 저장본과 같은 값)');
  assert.match(xml, /<hp:footer id="\d+" applyPageType="BOTH"><hp:subList [^>]*vertAlign="BOTTOM"[^>]*>/);
  assert.match(xml, /<hp:fieldBegin id="(\d+)" type="HYPERLINK" name="" editable="0" dirty="1" zorder="-1" fieldid="627600491" metaTag=""><hp:parameters cnt="6" name=""><hp:integerParam name="Prop">0<\/hp:integerParam><hp:stringParam name="Command">https:\/\/ex\.invalid\/a\?b=1&amp;c=2;1;0;0<\/hp:stringParam>/);
  assert.match(xml, /<hp:footNote number="\d+" suffixChar="41" instId="\d+"><hp:subList [^>]*><hp:p id="0" paraPrIDRef="10" styleIDRef="14" [^>]*><hp:run charPrIDRef="3"><hp:ctrl><hp:autoNum num="\d+" numType="FOOTNOTE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="\)" supscript="0"\/><\/hp:autoNum><\/hp:ctrl><hp:t> 새 각주<\/hp:t>/);
  assert.match(xml, /<hp:t><hp:titleMark ignore="1"\/>/, '제목 차례 표시 = 글 머리 hp:t 안(toc_source.hwpx 꼴)');
  assert.ok(xml.includes('<hp:ctrl><hp:pageNumCtrl pageStartsOn="ODD"/></hp:ctrl>'));
  // 각주 번호(캐시)는 문서 차례로 다시 매긴다: p9 의 새 각주 = 1, 원래의 p14·p43 = 2·3
  const notes = C.listCodes(doc).filter((c) => c.kind === 'footnote').map((c) => [c.ref, c.label]);
  assert.deepEqual(notes, [['s0/p9', '각주 1'], ['s0/p14', '각주 2'], ['s0/p43', '각주 3']]);
  const want = C.codeLines(doc, ref);
  assert.equal(want.filter((l) => l.startsWith(`[${ref}#`)).length, 13, want.join('\n'));
  assert.equal(want.length, 15, '각주·미주 안 문단의 자동 번호 둘도 보인다');
  const again = await HwpxDoc.load(await doc.save());
  assert.deepEqual(C.codeLines(again, ref), want, '저장·다시 열기 뒤 같은 부호');
  assert.equal(again.text(ref), '가나다라');
  // [hwpx-cowork] 2026-12-13 이미 단 정의·제목 차례 표시가 있는 문단에 또 넣기 = 그 부호의 update(실험 agency5 e3pdf-cc-2 — 예전에는 CODE_EXISTS 로 거절).
  // 부호는 하나 그대로, 값은 넣으라고 준 값, 영수증 글에 update 로 한 것
  const cols = C.insertCode(again, ref, { kind: 'columns', count: 3 });
  assert.equal(cols.asUpdate, true); assert.match(cols.label, /insert 를 그 부호의 update 로/);
  assert.deepEqual(C.listCodes(again, ref).filter((c) => c.ref === ref && c.kind === 'columns').map((c) => [c.props.count, c.props.line]), [[3, true]], '단 정의는 하나 — 준 값만 바뀌고 구분선은 그대로');
  const mark = C.insertCode(again, ref, { kind: 'title_mark' });
  assert.equal(mark.same, true, '이미 제목 차례 표시면 그대로');
  assert.equal(C.listCodes(again, ref).filter((c) => c.ref === ref && c.kind === 'title_mark').length, 1);
});

test('엔진: 고치기·지우기 — 새 번호 0부터, 쪽 번호 로마자, 하이퍼링크는 글을 남기고, 각주 지우면 뒤 번호를 당긴다, 구역 정의는 지우지 못한다', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx');
  C.updateCode(doc, 's0/p8#c0', { num: 0 });
  assert.deepEqual(C.listCodes(doc, 's0/p8')[0].props, { num_type: 'PAGE', num: 0 });
  C.updateCode(doc, 's0/p0#c2', { format: 'ROMAN_CAPITAL' });
  assert.match(doc.sections[0].xml, /<hp:pageNum pos="BOTTOM_CENTER" formatType="ROMAN_CAPITAL" sideChar="-"\/>/, '다른 속성은 그대로');
  C.updateCode(doc, 's0/p1#c0', { hide: ['header', 'border'] });
  assert.deepEqual(C.listCodes(doc, 's0/p1')[0].props, { hide: ['header', 'border'] });
  C.updateCode(doc, 's0/p2#c0', { text: '바뀐 꼬리', apply_to: 'BOTH' });
  assert.deepEqual([C.listCodes(doc, 's0/p2')[0].text, C.listCodes(doc, 's0/p2')[0].props.apply_to], ['바뀐 꼬리', 'BOTH']);
  C.updateCode(doc, 's0/p14#c0', { text: '바뀐 각주' });
  assert.equal(C.listCodes(doc, 's0/p14')[0].text, '바뀐 각주');
  assert.match(doc.resolve('s0/p14/n0').sec.xml, /<hp:autoNum num="1" numType="FOOTNOTE">/, '각주 자동 번호는 남긴다');
  C.updateCode(doc, 's0/p64#c0', { url: 'https://new.invalid/' });
  assert.equal(C.listCodes(doc, 's0/p64')[0].props.url, 'https://new.invalid/');
  C.updateCode(doc, 's0/p57#c0', { count: 3, line: true });
  assert.deepEqual(C.listCodes(doc, 's0/p57')[0].props, { count: 3, type: 'NEWSPAPER', gap_mm: 0, line: true, layout: 'LEFT' });
  C.updateCode(doc, 's0/p0#c1', { count: 2 });   // 구역의 단 정의도 update 는 된다
  assert.equal(C.listCodes(doc, 's0/p0')[1].props.count, 2);
  // 지우기
  const before = doc.text('s0/p64');
  C.deleteCode(doc, 's0/p64#c0');
  assert.equal(doc.text('s0/p64'), before, '하이퍼링크 글은 남는다');
  assert.deepEqual(kindsOf(doc, 's0/p64'), []);
  assert.doesNotMatch(doc.sections[0].xml, /type="HYPERLINK"|fieldid="627600491"/, '시작·끝 부호 둘 다');
  C.deleteCode(doc, 's0/p14#c0');
  assert.deepEqual(C.listCodes(doc).filter((c) => c.kind === 'footnote').map((c) => c.label), ['각주 1'], '뒤 각주 번호를 당긴다(2 → 1)');
  C.deleteCode(doc, 's0/p8#c0');
  assert.deepEqual(kindsOf(doc, 's0/p8'), []);
  assert.equal(doc.text('s0/p8'), '가나다라');
  assert.throws(() => C.deleteCode(doc, 's0/p0#c0'), /지울 수 없습니다 — 구역 합치기는 merge_section/);
  assert.throws(() => C.deleteCode(doc, 's0/p0#c1'), /update\(count:1/);
  assert.throws(() => C.updateCode(doc, 's0/p11#c0', { name: 'x' }), /고칠 수 없습니다/, '누름틀 필드는 지우기만');
  assert.throws(() => C.resolveCode(doc, 's0/p9#c3'), /부호 #c3 이 없습니다/);
  // 다시 열어도 그대로
  const again = await HwpxDoc.load(await doc.save());
  assert.deepEqual(C.codeLines(again), C.codeLines(doc));
});

test('엔진: 잘못된 입력은 고치는 법과 함께 거절', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx');
  const check = (op) => { try { C.checkCodeOp(doc, op); return null; } catch (e) { return e.message; } };
  assert.match(check({ action: 'insert', kind: 'new_number', at: 's0/p9' }), /num 이\(가\) 필요합니다/);
  assert.match(check({ action: 'insert', kind: 'new_number', at: 's0/p9', num: 1, url: 'x' }), /url 을\(를\) 받지 않습니다 — 받는 값: num_type, num/);
  assert.match(check({ action: 'insert', kind: 'hyperlink', at: 's0/p9', url: 'https://a' }), /find\(링크를 걸 글\)가 필요합니다/);
  assert.match(check({ action: 'insert', kind: 'bookmark', at: 's0/p9', name: 'a', find: '없는 글' }), /없습니다\(지금 글: 「가나다라」\)/);
  assert.equal(check({ action: 'insert', kind: 'columns', at: 's0/p57', count: 2 }), null, '[hwpx-cowork] 2026-12-13 이미 단 정의가 있으면 그 부호의 update 로 받는다(e3pdf-cc-2)');
  assert.equal(C.checkCodeOp(doc, { action: 'insert', kind: 'columns', at: 's0/p57', count: 2 }).asUpdate, 's0/p57#c0');
  assert.match(check({ action: 'insert', kind: 'header', at: 's0/p9', paragraphs: [{ text: 'a', style: '없는 스타일' }] }), /「없는 스타일」 이 문서에 없습니다/);
  assert.match(check({ action: 'insert', kind: 'section', at: 's0/p9' }), /넣을 수 없습니다/);
  assert.match(check({ action: 'insert', kind: 'new_number', code: 's0/p8#c0', num: 1 }), /at\(넣을 문단 주소\)을 줍니다/);
  assert.match(check({ action: 'update', code: 's0/p8#c0' }), /바꿀 값이 없습니다/);
  assert.match(check({ action: 'update', code: 's0/p8#c0', kind: 'bookmark', name: 'a' }), /새 번호\(쪽 1\)\(kind 'new_number'\)입니다/);
  assert.match(check({ action: 'delete', code: 's0/p8#c0', num: 2 }), /delete 는 값\(num\)을 받지 않습니다/);
  assert.match(check({ action: 'delete', at: 's0/p8', code: 's0/p8#c0' }), /code 만으로 부호를 가리킵니다/);
  assert.equal(check({ action: 'update', code: 's0/p8#c0', num: 3 }), null);
  // 꼴 검사(zod): 모르는 kind·값의 범위
  const p = parseOps([{ op: 'code', action: 'insert', kind: 'nope', at: 's0/p1' }, { op: 'code', action: 'insert', kind: 'page_number', at: 's0/p1', format: 'ROMAN' }, { op: 'code', action: 'remove', code: 's0/p1#c0' }]);
  assert.equal(p.errors.length, 3);
  assert.match(p.errors[0].error, /^ops\[0\] code: kind/);
  assert.match(p.errors[0].error, /— 꼴: \{op:'code', action:'insert'\|'update'\|'delete'/, '오류 글 끝에 그 op 의 꼴');
});

test('엔진: 표 칸 안 문단에도 넣고·고치고·지운다', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx');
  const t = doc.tables()[0];
  const cell = t.cells[0].refs[0];
  assert.match(cell, /^s0\/p\d+\/n\d+$/);
  const text = doc.text(cell);
  C.insertCode(doc, cell, { kind: 'bookmark', name: '칸책갈피' });
  C.insertCode(doc, cell, { kind: 'footnote', text: '칸 각주' });
  const own = () => C.listCodes(doc, cell).filter((c) => c.ref === cell).map((c) => c.kind);
  assert.deepEqual(own(), ['bookmark', 'footnote']);
  assert.equal(doc.text(cell), text);
  C.updateCode(doc, `${cell}#c0`, { name: '바뀐 이름' });
  assert.equal(C.listCodes(doc, cell)[0].props.name, '바뀐 이름');
  C.deleteCode(doc, `${cell}#c0`);
  assert.deepEqual(own(), ['footnote']);
  const again = await HwpxDoc.load(await doc.save());
  assert.deepEqual(C.codeLines(again, cell), C.codeLines(doc, cell));
});

test('효과(편집기 엔진 rhwp WASM): 쪽 번호 로마자·새 번호 1부터·머리말은 그 쪽부터·각주가 그려진다', async () => {
  const { HwpDocument } = await import('./helpers/rhwp.mjs');
  const doc = await fourPages();
  C.insertCode(doc, 's0/p0', { kind: 'page_number', format: 'ROMAN_SMALL' });
  C.insertCode(doc, 's0/p2', { kind: 'new_number', num: 1 });
  C.insertCode(doc, 's0/p1', { kind: 'header', text: '머리말글' });
  C.insertCode(doc, 's0/p1', { kind: 'footnote', text: '각주글', find: '본문' });
  const engine = new HwpDocument(new Uint8Array(await doc.save()));
  try {
    const pages = [];
    for (let i = 0; i < engine.pageCount(); i++) pages.push({ num: JSON.parse(engine.getPageInfo(i)).pageNumber, texts: [...engine.getPageRenderTree(i).matchAll(/"text":"([^"]*)"/g)].map((m) => m[1]) });
    assert.deepEqual(pages.map((p) => p.num), [1, 2, 1, 2], '셋째 쪽(새 번호 1)부터 다시 1');
    assert.deepEqual(pages.map((p) => p.texts.at(-1)), ['i', 'ii', 'i', 'ii'], '쪽 번호가 로마자 소문자로 그려진다');
    assert.ok(!pages[0].texts.includes('머리말글') && pages.slice(1).every((p) => p.texts.includes('머리말글')), '머리말은 넣은 문단의 쪽부터');
    assert.ok(pages[1].texts.some((x) => x.includes('각주글')), '각주 글이 그 쪽에 그려진다');
  } finally { engine.free(); }
  // [hwpx-cowork] 2026-12-04 시작값 0은 요청한 쪽의 실제 표시 번호에도 반영되어야 한다.
  C.updateCode(doc, C.listCodes(doc, 's0/p2').find(e => e.kind === 'new_number').code, { num: 0 });
  C.updateCode(doc, C.listCodes(doc, 's0/p0').find(e => e.kind === 'page_number').code, { format: 'DIGIT' });
  const zero = new HwpDocument(new Uint8Array(await doc.save()));
  try {
    assert.deepEqual(Array.from({ length: zero.pageCount() }, (_, i) => JSON.parse(zero.getPageInfo(i)).pageNumber), [1, 2, 0, 1]);
    assert.equal([...zero.getPageRenderTree(2).matchAll(/"text":"([^"]*)"/g)].at(-1)[1], '0');
  } finally { zero.free(); }
});

async function setup(t, doc) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-codes-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'codes.hwpx', bytes: Buffer.from(docBytesSync(doc)), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '조판 부호', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  return { store, service, docId, rid };
}
const pending = async (service, docId) => (await service.listProposals(docId)).filter((p) => p.status === 'pending');

// [hwpx-cowork] 2026-12-04 쪽 구성·표 편집 반영과 되돌리기를 경유해 사라지거나 이동한 안 문단의 대기 부호를 확인한다.
test('머리말 삭제를 되돌린 뒤 대기 부호를 반영하고, 표 앞에 행을 넣어도 원래 칸을 고친다', async t => {
  const base = await load('codes_hangul_codeonly.hwpx');
  const header = C.listCodes(base).find(e => e.kind === 'header');
  const table = base.tables()[0], cell = table.cells.find(c => c.row === 0 && c.col === 1);
  const { service, docId, rid, store } = await setup(t, base);
  const propose = async op => {
    const r = await service.agentEdit(docId, { rid, ops: [op] }, user, 'codex');
    assert.ok(!r.failed?.length, JSON.stringify(r.failed));
    return (await pending(service, docId)).at(-1).pid;
  };
  const add = (at, name) => propose({ op: 'code', action: 'insert', kind: 'bookmark', at, name });
  const apply = pid => service.applyProposal(docId, pid, user);
  const undo = pid => service.undoProposal(docId, pid, user);
  const inHeader = await add(header.refs[0], '되살린 자리');
  const remove = await propose({ op: 'code', action: 'delete', code: header.code });
  await apply(remove);
  assert.equal((await pending(service, docId)).find(q => q.pid === inHeader).lost, true);
  await undo(remove); await apply(inHeader);
  assert.equal(C.listCodes(await store.doc(docId), header.refs[0])[0].props.name, '되살린 자리');
  const inCell = await add(cell.refs[0], '원래 칸');
  const row = await propose({ op: 'table_edit', table: table.key, ops: [{ op: 'insert_rows', row: 0, position: 'above', values: [Array.from({ length: table.cols }, () => '새 칸')] }] });
  await apply(row);
  const moved = (await store.doc(docId)).tables()[0].cells.find(c => c.row === 1 && c.col === 1).refs[0];
  const waiting = async () => (await pending(service, docId)).find(q => q.pid === inCell).pageLayout.ops[0].at;
  assert.equal(await waiting(), moved);
  await undo(row);
  assert.equal(await waiting(), cell.refs[0]);
  await apply(inCell);
  assert.equal(C.listCodes(await store.doc(docId), cell.refs[0])[0].props.name, '원래 칸');
});

// [hwpx-cowork] 2026-12-04 같은 구역의 두 문단에 걸친 필드의 끝을 지울 수 없으면 시작과 글도 그대로 둔다.
test('여러 문단의 필드 끝이 추적 중이면 삭제를 거절하고 정상 짝은 함께 지운다', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx'), sec = doc.sections[0];
  const start = '<hp:ctrl><hp:fieldBegin id="9721" type="CROSSREF"/></hp:ctrl>';
  const end = '<hp:ctrl><hp:fieldEnd beginIDRef="9721"/></hp:ctrl>';
  const para = (inner, text) => '<hp:p><hp:run>' + inner + '<hp:t>' + text + '</hp:t></hp:run></hp:p>';
  const tracked = '<hp:t><hp:insertBegin Id="781"/></hp:t>' + end + '<hp:t><hp:insertEnd Id="781"/></hp:t>';
  const xml = sec.xml.replace('</hs:sec>', para(start, '앞') + para(tracked, '뒤') + '</hs:sec>');
  sec.load(xml);
  const code = C.listCodes(doc).find(c => c.props.type === 'CROSSREF').code;
  assert.throws(() => C.deleteCode(doc, code), e => e.code === 'OVERLAP');
  assert.ok(sec.xml === xml);
  sec.load(xml.replace(tracked, end)); C.deleteCode(doc, code);
  assert.ok(!sec.xml.includes('9721') && sec.xml.includes('<hp:t>뒤</hp:t>'));
});

// [hwpx-cowork] 2026-12-04 새 번호 0·변경·삭제 때 같은 종류 주석만 다시 센다. 한/글이 저장한 다른 번호는 건드리지 않는다.
test('각주 시작 번호 0·3·삭제가 각주 번호에만 적용된다', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx'), sec = doc.sections[0];
  sec.load(sec.xml.replace(/<hp:endNote number="\d+"/, '<hp:endNote number="43"'));
  const code = () => C.listCodes(doc, 's0/p9').find(c => c.kind === 'new_number').code;
  const foot = () => C.listCodes(doc).filter(c => c.kind === 'footnote').map(c => Number(c.label.split(' ').at(-1)));
  C.insertCode(doc, 's0/p9', { kind: 'new_number', num_type: 'FOOTNOTE', num: 0 });
  assert.deepEqual(foot(), [0, 1]);
  C.updateCode(doc, code(), { num: 3 });
  assert.deepEqual(foot(), [3, 4]);
  C.deleteCode(doc, code());
  assert.deepEqual(foot(), [1, 2]);
  assert.match(sec.xml, /<hp:endNote number="43"/);
});

// [hwpx-cowork] 2026-12-04 머리말이 같은 문단에 둘이어도 선택한 안 문단만 꾸민다. 묶음 부호의 이웃과 미결 변경도 지킨다.
test('같은 문단의 두 머리말·공유 포장·변경 추적의 경계', async () => {
  const doc = await load('codes_hangul_codeonly.hwpx'), ref = 's0/p9';
  C.insertCode(doc, ref, { kind: 'header', text: '기존', find: '다' });
  C.insertCode(doc, ref, { kind: 'header', paragraphs: [{ runs: [{ text: '강', char: { bold: true } }, { text: '조' }] }] });
  const headers = () => C.listCodes(doc, ref).filter(e => e.kind === 'header');
  const bold = h => doc.inspectFormatting(h.refs[0]).runs.map(r => [r.text, r.char.bold]);
  assert.deepEqual(headers().map(bold), [[['강', true], ['조', false]], [['기존', false]]]);
  C.updateCode(doc, headers()[0].code, { paragraphs: [{ runs: [{ text: '서', char: { bold: true } }, { text: '식' }] }] });
  assert.deepEqual(headers().map(bold), [[['서', true], ['식', false]], [['기존', false]]]);
  const s = doc.sections[0];
  s.load(s.xml.replace('<hp:newNum num="1" numType="PAGE"/>', '<hp:newNum num="1" numType="PAGE"/><hp:bookmark name="이웃"/>'));
  const group = C.listCodes(doc, 's0/p8');
  assert.deepEqual(group.map(e => e.kind), ['new_number','bookmark']);
  C.deleteCode(doc, group[0].code);
  assert.equal(C.listCodes(doc, 's0/p8')[0].props.name, '이웃');
  const h = headers()[0], a = C.resolveCode(doc, h.code).entry.a;
  const xml = s.xml.slice(a.start, a.end).replace('<hp:t>서', '<hp:t><hp:insertBegin Id="42"/>서<hp:insertEnd Id="42"/>');
  s.load(s.xml.slice(0, a.start) + xml + s.xml.slice(a.end));
  const before = s.xml;
  assert.throws(() => C.deleteCode(doc, h.code), e => e.code === 'OVERLAP');
  assert.ok(s.xml === before, '거절 뒤 변경 표식·주변 문서 보존');
});

// [hwpx-cowork] 2026-12-04 원래 문서의 주소로 제안한 뒤 앞에 다른 부호·안 문단을 넣어 실제 저장 경로에서 확인한다.
test('대기 부호가 순번과 칸 주소를 따라가며 새로 생긴 동형 부호는 구별한다', async t => {
  const source = await load('codes_hangul_codeonly.hwpx');
  const cell = source.tables()[0].cells[0].refs[0], host = cell.split('/n')[0];
  C.insertCode(source, cell, { kind: 'bookmark', name: '칸 원래' });
  const { store, service, docId, rid } = await setup(t, source);
  const propose = async op => {
    const r = await service.agentEdit(docId, { rid, ops: [op] }, user, 'codex');
    assert.ok(!r.failed?.length, JSON.stringify(r.failed));
    return (await pending(service, docId)).at(-1).pid;
  };
  const apply = pid => service.applyProposal(docId, pid, user);
  const change = await propose({ op: 'code', action: 'update', code: cell + '#c0', name: '옮긴 칸' });
  const section = await propose({ op: 'code', action: 'insert', at: host, kind: 'header', text: '추가 머리말' });
  await apply(section);
  await apply(change);
  let now = await store.doc(docId);
  assert.equal(C.listCodes(now, now.tables()[0].cells[0].refs[0])[0].props.name, '옮긴 칸');
  const upd = await propose({ op: 'code', action: 'update', code: 's0/p8#c0', num: 7 });
  await apply(await propose({ op: 'code', action: 'insert', at: 's0/p8', kind: 'bookmark', name: '앞자리' }));
  await apply(upd);
  now = await store.doc(docId);
  assert.deepEqual(C.listCodes(now, 's0/p8').map(e => e.props.num ?? e.props.name), ['앞자리', 7]);
  const del = await propose({ op: 'code', action: 'delete', code: 's0/p8#c1' });
  await apply(await propose({ op: 'code', action: 'insert', at: 's0/p8', kind: 'new_number', num: 7 }));
  await assert.rejects(apply(del), e => e.code === 'STALE');
  assert.equal(C.listCodes(await store.doc(docId), 's0/p8').filter(e => e.kind === 'new_number').length, 2);
});

// [hwpx-cowork] 2026-12-04 기관 서식이 꺼져도 같은 after의 일반 문단·부호 문단은 하나씩 반영한 순서에 영향받지 않는다.
test('일반 문단 사이의 부호 문단은 순방향·역방향 모두 op 순서', async t => {
  for (const reverse of [false, true]) {
    const { store, service, docId, rid } = await setup(t, await load('codes_hangul_codeonly.hwpx'));
    const ops = ['가','나','다','라'].map((text, i) => ({ op: 'insert', after: 's0/p6', paragraphs: [{ text, ...(i % 2 ? {} : { codes: [{ kind: 'bookmark', name: text }] }) }] }));
    const r = await service.agentEdit(docId, { rid, ops }, user, 'codex');
    assert.ok(!r.failed?.length, JSON.stringify(r.failed));
    const ps = await pending(service, docId);
    for (const p of reverse ? ps.reverse() : ps) await service.applyProposal(docId, p.pid, user);
    const doc = await store.doc(docId);
    assert.deepEqual([7,8,9,10].map(i => doc.text('s0/p' + i)), ['가','나','다','라']);
  }
});

test('서비스(v3 edit): 넣기·새 문단의 inline codes 가 제안 하나 → 반영 → 되돌리기는 원래 XML 그대로 · 거절은 문서 그대로', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t, await load('codes_hangul_codeonly.hwpx'));
  const original = content(await store.doc(docId));
  const ops = [
    { op: 'code', action: 'insert', kind: 'new_number', at: 's0/p9', num: 1, reason: '본문 시작' },
    { op: 'code', action: 'insert', kind: 'footnote', at: 's0/p10', find: '가나', text: '출처: 시험' },
    { op: 'insert', after: 's0/p6', paragraphs: [{ text: '제1장 서론', codes: [{ kind: 'new_number', num: 1 }, { kind: 'title_mark' }] }, { text: '그다음 글' }] },
    { op: 'code', action: 'update', code: 's0/p8#c0', num: 0 },
  ];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  const saved = await service.agentEdit(docId, { rid, ops }, user, 'codex');
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed));
  const props = await pending(service, docId);
  assert.equal(props.length, 1, '구조 묶음 제안 하나');
  const p = props[0];
  assert.equal(p.type, 'page_layout'); assert.equal(p.pageLayout.title, '조판 부호');
  assert.deepEqual(p.pageLayout.labels, [
    '조판 부호 넣기: 새 번호(1부터) — s0/p9',
    '조판 부호 넣기: 각주(「출처: 시험」) — s0/p10 「가나」 뒤',
    '문단 넣기(s0/p6 뒤): 문단 2개 · 조판 부호 2개 — 「제1장 서론」',
    '조판 부호 고치기: 새 번호(쪽 1)(0부터) — s0/p8#c0',
  ]);
  assert.equal(content(await store.doc(docId)), original, '대기 중에는 문서 그대로');
  const pre = sectionXml(await store.doc(docId));
  await service.applyProposal(docId, p.pid, user);
  let doc = await store.doc(docId);
  // 새 문단 2개가 p6 뒤에 들어가 그 뒤 주소가 2씩 밀린다(p8 → p10, p9 → p11, p10 → p12)
  assert.equal(doc.text('s0/p7'), '제1장 서론'); assert.equal(doc.text('s0/p8'), '그다음 글');
  assert.deepEqual(C.listCodes(doc, 's0/p7').map((c) => c.label), ['새 번호(쪽 1)', '제목 차례 표시']);
  assert.deepEqual(C.listCodes(doc, 's0/p10').map((c) => c.label), ['새 번호(쪽 0)']);
  assert.deepEqual(C.listCodes(doc, 's0/p11').map((c) => c.label), ['새 번호(쪽 1)']);
  assert.deepEqual(C.listCodes(doc, 's0/p12').filter((c) => c.ref === 's0/p12').map((c) => [c.kind, c.pos, c.text ?? null]), [['footnote', 2, '출처: 시험'], ['bookmark', 2, null]], '원래 책갈피(bm1, 글자 2 앞) 앞에 — 「가나」 바로 뒤');
  await service.undoProposal(docId, p.pid, user);
  assert.equal(sectionXml(await store.doc(docId)), pre, '되돌리면 반영 전 XML 과 같다');
  assert.equal(content(await store.doc(docId)), original);
  // 다시 내고 거절
  await service.agentEdit(docId, { rid, ops: [{ op: 'code', action: 'delete', code: 's0/p14#c0' }] }, user, 'codex');
  const q = (await pending(service, docId))[0];
  assert.deepEqual(q.pageLayout.labels, ['조판 부호 지우기: 각주 1 — s0/p14#c0']);
  await service.rejectProposal(docId, q.pid, user);
  assert.equal(content(await store.doc(docId)), original, '거절하면 문서 그대로');
});

test('서비스(v3 edit): 문서 맞춤 오류는 그 op 의 실패로 · 같은 문단과 안 문단을 섞지 않음 · 대기 중 부호가 바뀌면 STALE', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t, await load('codes_hangul_codeonly.hwpx'));
  const bad = await service.agentEdit(docId, { rid, dryRun: true, ops: [
    { op: 'code', action: 'insert', kind: 'bookmark', at: 's0/p9', name: 'a', find: '없는 글' },
    { op: 'code', action: 'delete', code: 's0/p9#c4' },
    { op: 'insert', after: 's0/p6', paragraphs: [{ text: '제목', codes: [{ kind: 'bookmark', name: 'b', find: '없음' }] }] },
  ] }, user, 'codex');
  assert.deepEqual(bad.failed.map((f) => f.op), [0, 1, 2]);
  assert.match(bad.failed[0].error, /없습니다\(지금 글: 「가나다라」\)/);
  assert.match(bad.failed[1].error, /부호 #c4 이 없습니다/);
  assert.match(bad.failed[2].error, /find 「없음」 가 그 새 문단 글/);
  const t0 = (await store.doc(docId)).tables()[0];
  const host = /^s\d+\/p\d+/.exec(t0.cells[0].refs[0])[0];
  const mix = await service.agentEdit(docId, { rid, dryRun: true, ops: [
    { op: 'code', action: 'insert', kind: 'bookmark', at: host, name: 'a' },
    { op: 'code', action: 'insert', kind: 'bookmark', at: t0.cells[0].refs[0], name: 'b' },
  ] }, user, 'codex');
  assert.match(mix.failed?.[0]?.error || '', /같은 본문 문단.*함께 고칠 수 없습니다/);
  const twice = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'code', action: 'update', code: 's0/p8#c0', num: 2 }, { op: 'code', action: 'delete', code: 's0/p8#c0' }] }, user, 'codex');
  assert.match(twice.failed?.[0]?.error || '', /같은 부호\(s0\/p8#c0\)를 한 호출에서 두 번/);
  // 칸 안 문단 하나만(본문 문단과 섞지 않으면) 된다
  const cellOk = await service.agentEdit(docId, { rid, ops: [{ op: 'code', action: 'insert', kind: 'bookmark', at: t0.cells[0].refs[0], name: '칸' }] }, user, 'codex');
  assert.ok(!cellOk.failed?.length, JSON.stringify(cellOk.failed));
  // STALE: 지우기를 낸 뒤 그 부호를 다른 제안(사람)이 바꿈
  await service.agentEdit(docId, { rid, ops: [{ op: 'code', action: 'delete', code: 's0/p8#c0' }] }, user, 'codex');
  const [cellProp, del] = await pending(service, docId);
  await service.agentEdit(docId, { rid, ops: [{ op: 'code', action: 'update', code: 's0/p8#c0', num: 5 }] }, user, 'codex');
  const upd = (await pending(service, docId)).at(-1);
  await service.applyProposal(docId, upd.pid, user);
  await assert.rejects(service.applyProposal(docId, del.pid, user), (e) => e.code === 'STALE' && /조판 부호가 바뀌었거나/.test(e.message));
  await service.applyProposal(docId, cellProp.pid, user);
  assert.deepEqual(C.listCodes(await store.doc(docId), t0.cells[0].refs[0]).map((c) => c.label), ['책갈피(칸)']);
});

test('MCP v3: read(view=codes)·guide id=code · 늘 보이는 도구 목록에는 부호 종류별 값이 없다(게으른 안내)', { timeout: 120000 }, async (t) => {
  // 늘 보이는 op 목록에는 한 줄(150자 안), 종류별 값은 guide 에만
  const line = opsBrief().split('\n').find((l) => l.includes("op:'code'"));
  assert.ok(line && [...line].length <= 152, line);
  assert.equal(OPS_BRIEF_V3_BASE.split('\n').filter((l) => l.includes("op:'code'")).length, 1);
  assert.ok(!opsBrief().includes('new_number') && !opsBrief().includes('page_hiding'), '종류별 값은 늘 보이는 목록에 없다');
  for (const k of C.CODE_KINDS) assert.ok(opsGuide('code').includes(k), `guide 에 ${k}`);
  assert.ok(!opsGuide('page').includes('"code"'), "쪽 구성 guide(id='page')는 그대로");
  const srv = await startServer({ ai: 'off' });
  t.after(() => srv.stop());
  const d = await uploadDoc(srv.base, srv.tokens.a, fixture('codes_hangul_codeonly.hwpx'), '부호.hwpx');
  const listed = async (tools) => { const m = await connectV3(srv, 'a', { tools }); try { const list = await m.tools(); return JSON.stringify(list.map((x) => ({ name: x.name, description: x.description, inputSchema: x.inputSchema }))); } finally { await m.close(); } };
  // 2026-12-12: 예전에는 도구 목록 전체 글자 수를 12-04 값(core 11,561 · all 16,665)의 +400 안으로 막았으나, 그 뒤 다른 기능이
  // 목록을 키워 부호 op 의 몫을 재지 못하게 됐다 — 부호 종류별 값이 늘 보이는 목록에 없는지를 직접 본다.
  for (const tools of ['core', null]) {
    const text = await listed(tools);
    assert.ok(!text.includes('new_number') && !text.includes('page_hiding'), `${tools || 'all'} 도구 목록에 부호 종류별 값이 없다`);
  }
  const m = await connectV3(srv, 'a');
  try {
    const text = await m.read(d.id, { view: 'codes', at: 's0/p8' });
    assert.match(text, /^조판 부호 1개 — /);
    assert.match(text, /\[s0\/p8#c0\] 새 번호\(쪽 1\) @2/);
    const whole = await m.read(d.id, { view: 'codes' });
    assert.match(whole, /\[s0\/p15#c0\] 머리말\(양 쪽\) @0 「머리」/);
    // [hwpx-cowork] 2026-12-04 칸 주소·문단과 칸의 목록은 문서 전체로 넓어지지 않는다.
    const cell = { table: 's0/p3#t0', row: 0, col: 0 };
    assert.doesNotMatch(await m.read(d.id, { view: 'codes', at: cell }), /\[s0\/p15#|\[s0\/p8#/);
    assert.match(await m.read(d.id, { view: 'codes', at: [cell, 's0/p8'] }), /\[s0\/p8#c0\]/);
    const guide = await m.read(d.id, { view: 'guide', id: 'code' });
    assert.match(guide, /new_number\(새 번호로 시작\)/);
    await assert.rejects(m.read(d.id, { view: 'codes', at: 's0/p999' }), /문단을 찾을 수 없습니다/);
  } finally { await m.close(); }
});
