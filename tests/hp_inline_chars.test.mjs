// [hwpx-cowork] 2026-12-15 hp:t 안 특수 부호(사용자 지시 '고정폭 빈칸 부호 2개도 정확히 따라할 수 있게 — 고정폭 빈칸·일반 공백·탭, 표 안의 탭·줄바꿈·문단 바꿈·문단 생성 모두'):
//   읽기 = 고정폭 빈칸 U+2007 · 묶음 빈칸 U+00A0 · 하이픈 U+00AD · 탭 · 줄바꿈 '\n'(engine/section.js INLINE_CHAR — 편집기 rhwp 와 같은 글자)
//   쓰기 = 같은 글자를 hp:fwSpace·hp:nbSpace·hp:hyphen·hp:tab·hp:lineBreak 요소로(engine/xmlscan.js escapeHpText·hpInlineXml)
//   보기 표지 = 찾기의 ' ⏎ '·' ¶ ' 는 원문 줄바꿈·칸 문단 경계, 쓰는 글의 ⏎ 는 문단 안 줄바꿈, ¶ 는 문단 나눔(server/mcp2/ops.js viewBreaks)
//   느슨한 찾기 = 글 그대로 맞는 자리가 없으면 빈칸 하나가 보통·고정폭·묶음 빈칸 모두와 맞는다(engine/xmlscan.js looseFind — doc.find)
// 글은 모두 지어낸 것이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';
import { numberHead, shownNumber } from '../engine/agency/spacing.js';
import { hpInlineXml, looseFind } from '../engine/xmlscan.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const FW = ' '; const NB = ' '; const SH = '­';
const para = (t) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`;

async function setup(t, paragraphs) {
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const sec = doc.sections[0]; const x = sec.xml;
  const ps = [...x.matchAll(/<hp:p\b[\s\S]*?<\/hp:p>/g)]; const end = ps.at(-1).index + ps.at(-1)[0].length;
  sec.load(x.slice(0, end) + paragraphs.map(para).join('') + x.slice(end));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-inline-chars-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'chars.hwpx', bytes: Buffer.from(docBytesSync(doc)), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '특수 부호', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  const edit = async (ops) => {
    const r = await service.agentEdit(docId, { rid, ops }, user, 'codex');
    assert.deepEqual(r.failed || [], [], JSON.stringify(r.failed));
    for (const p of (await service.listProposals(docId)).filter((q) => q.status === 'pending')) await service.applyProposal(docId, p.pid, user);
    return store.doc(docId);
  };
  const paraWith = async (needle) => { const d = await store.doc(docId); return d.paragraphs().find((p) => p.text.includes(needle)); };
  const xmlOf = async (ref) => { const d = await store.doc(docId); const r = d.resolve(ref); return r.sec.xml.slice(r.p.start, r.p.end); };
  return { store, service, docId, rid, edit, paraWith, xmlOf };
}

test('읽기: 고정폭·묶음 빈칸·하이픈은 글자, 탭·줄바꿈은 그대로 — 글 보기에도 보인다', async (t) => {
  const s = await setup(t, ['1.<hp:fwSpace/><hp:fwSpace/>제목 가<hp:nbSpace/>나<hp:tab/>다<hp:lineBreak/>라<hp:hyphen/>마']);
  const p = await s.paraWith('제목');
  assert.equal(p.text, `1.${FW}${FW}제목 가${NB}나\t다\n라${SH}마`);
  const view = await s.service.agentRead(s.docId, { view: 'text' }, user);
  const line = String(view.content?.[0]?.text ?? view.text).split('\n').find((l) => l.includes('제목'));
  assert.ok(line.includes(`1.${FW}${FW}제목 가${NB}나\t다 ⏎ 라${SH}마`), line);
});

test('바꾸기: 고정폭 빈칸을 그대로 적은 범위·새 글의 특수 글자는 요소로, 바꾸지 않은 자리는 원문 그대로', async (t) => {
  const s = await setup(t, ['1.<hp:fwSpace/><hp:fwSpace/>제목<hp:tab width="4000" leader="3" type="1"/>끝']);
  let p = await s.paraWith('제목');
  await s.edit([{ op: 'replace', at: p.ref, find: '제목', with: '새 제목' }]);
  p = await s.paraWith('새 제목');
  assert.equal(p.text, `1.${FW}${FW}새 제목\t끝`);
  let xml = await s.xmlOf(p.ref);
  assert.match(xml, /1\.<hp:fwSpace\/><hp:fwSpace\/>/);
  assert.match(xml, /<hp:tab width="4000" leader="3" type="1"\/>/, '바꾸지 않은 탭은 원래 너비·채움');
  await s.edit([{ op: 'replace', at: p.ref, find: `1.${FW}${FW}새 제목`, with: `2.${FW}${FW}바뀐 ${NB}제목${SH}` }]);
  p = await s.paraWith('바뀐');
  assert.equal(p.text, `2.${FW}${FW}바뀐 ${NB}제목${SH}\t끝`);
  xml = await s.xmlOf(p.ref);
  assert.match(xml, /2\.<hp:fwSpace\/><hp:fwSpace\/>바뀐 <hp:nbSpace\/>제목<hp:hyphen\/>/);
  assert.ok(!/[  ­]/.test(xml), '글자 그대로 남지 않는다');
});

test('느슨한 찾기: find 의 보통 빈칸이 고정폭·묶음 빈칸과 맞는다(글 그대로 맞는 자리가 없을 때만)', async (t) => {
  const s = await setup(t, ['3.<hp:fwSpace/><hp:fwSpace/>정책 과제<hp:nbSpace/>하나', '3.  정책 둘']);
  const p = await s.paraWith('과제');
  await s.edit([{ op: 'replace', at: p.ref, find: '3.  정책 과제 하나', with: `4.${FW}${FW}정책 과제${NB}하나` }]);
  assert.equal((await s.paraWith('과제')).text, `4.${FW}${FW}정책 과제${NB}하나`);
  // 글 그대로 맞는 자리가 있으면 그 자리(보통 빈칸 문단)
  const q = await s.paraWith('정책 둘');
  await s.edit([{ op: 'replace', at: q.ref, find: '3.  정책', with: '5.  정책' }]);
  assert.equal((await s.paraWith('정책 둘')).text, '5.  정책 둘');
  assert.deepEqual(looseFind(`a${FW}b a b`, 'a b').map((h) => h.at), [0, 4]);
  assert.deepEqual(looseFind('가 \n 나', '가\n나'), [{ at: 0, len: 5 }]);
});

test('보기 표지: 찾기의 ⏎ 는 원문 줄바꿈, 쓰는 글의 ⏎ 는 문단 안 줄바꿈, ¶ 는 문단 나눔 — 본문 넣기·바꾸기', async (t) => {
  const s = await setup(t, ['첫째 줄<hp:lineBreak/>둘째 줄', '본문 둘']);
  const p = await s.paraWith('첫째');
  await s.edit([{ op: 'replace', at: p.ref, find: '첫째 줄 ⏎ 둘째 줄', with: '첫째 줄 ⏎ 바뀐 둘째 줄' }]);
  const p2 = await s.paraWith('바뀐');
  assert.equal(p2.text, '첫째 줄\n바뀐 둘째 줄');
  assert.match(await s.xmlOf(p2.ref), /첫째 줄<hp:lineBreak\/>바뀐 둘째 줄|첫째 줄<hp:lineBreak\/>[\s\S]*바뀐 둘째 줄/);
  const q = await s.paraWith('본문 둘');
  await s.edit([{ op: 'insert', after: q.ref, paragraphs: [{ text: '넣은 첫 줄 ⏎ 넣은 둘째 줄 ¶ 다음 문단' }] }]);
  const a = await s.paraWith('넣은 첫 줄'); const b = await s.paraWith('다음 문단');
  assert.equal(a.text, '넣은 첫 줄\n넣은 둘째 줄');
  assert.equal(b.text, '다음 문단');
  assert.notEqual(a.ref, b.ref);
  assert.match(await s.xmlOf(a.ref), /넣은 첫 줄<hp:lineBreak\/>넣은 둘째 줄/);
});

test('표: 새 표 칸의 특수 글자·⏎(줄바꿈)·¶(칸 안 문단) · 칸 통째 바꾸기', async (t) => {
  const s = await setup(t, ['표 앞 문단']);
  const p = await s.paraWith('표 앞');
  let d = await s.edit([{ op: 'table', after: p.ref, rows: [['머리', '값'], [`1.${FW}${FW}칸 ⏎ 둘째 줄`, `가${NB}나\t다 ¶ 칸 둘째 문단`]] }]);
  const tb = d.tables()[0];
  const cell = (r, c) => tb.cells.find((x) => x.row === r && x.col === c);
  assert.equal(d.text(cell(1, 0).refs[0], 'final'), `1.${FW}${FW}칸\n둘째 줄`);
  assert.deepEqual(cell(1, 1).refs.map((ref) => d.text(ref, 'final')), [`가${NB}나\t다`, '칸 둘째 문단']);
  const r = d.resolve(tb.ref); const txml = r.sec.xml.slice(r.p.start, r.p.end);
  assert.match(txml, /1\.<hp:fwSpace\/><hp:fwSpace\/>칸<hp:lineBreak\/>둘째 줄/);
  assert.match(txml, /가<hp:nbSpace\/>나<hp:tab\/>다/);
  d = await s.edit([{ op: 'replace', at: { table: tb.key, row: 1, col: 0 }, whole: true, with: `새${FW}${FW}칸 ⏎ 줄 ¶ 새 문단` }]);
  const c2 = d.tables()[0].cells.find((x) => x.row === 1 && x.col === 0);
  assert.deepEqual(c2.refs.map((ref) => d.text(ref, 'final')), [`새${FW}${FW}칸\n줄`, '새 문단']);
});

test('쓰기 함수: hpInlineXml 은 탭·줄바꿈·고정폭·묶음 빈칸·하이픈·U+2028 을 요소로', () => {
  assert.equal(hpInlineXml(`1.${FW}${FW}a&b\tc\nd${NB}e${SH}f g`), '1.<hp:fwSpace/><hp:fwSpace/>a&amp;b<hp:tab/>c<hp:lineBreak/>d<hp:nbSpace/>e<hp:hyphen/>f<hp:lineBreak/>g');
});

test('기관 서식 번호 꼴: 고정폭 빈칸 둘을 센다(N.⌴⌴)', () => {
  const n = numberHead(`1.${FW}${FW}안전한 나라를 만들겠습니다.`);
  assert.equal(shownNumber(n), 'N.⌴⌴');
  assert.equal(n.end, 4);
});
