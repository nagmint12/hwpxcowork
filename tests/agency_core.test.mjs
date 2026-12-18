// 기관 서식 skill 핵심판(2026-12-03 — server/agency-skill.js · engine/agency/style-from.js · snippet.js, artifacts/agency-skill-macro-20261203/tracks/format/CORE.md).
// 모의 AI 는 이 흐름을 못 하므로 'AI 가 낼 op' 를 시험이 MCP v3 로 대신 낸다. 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다.
//  ① 학습: 가상기관 A 예시 → 대화(/서식학습) → skill_save(역할 스타일 5 · 구성 요소 범위 · 확정 문구) → 내 skill(SKILL.md · agency/example.hwpx)
//  ② 쓰기: 빈 새 문서 → 대화에서 그 skill → styles import · table {look}(제목 상자·자료 표 — 2026-12-03 사용자 지시로 끼워 넣기 대신 꼴) · figure {image}(로고)
//     · insert {style} · 표 칸 채우기·줄 더하기 → 결과의 표 선·배경·칸 너비·로고 바이트·스타일 값이 예시와 같은지(차이 수 0)
//  ③ 고치기: skill_update(append) → 새 판, 앞 판은 history 에 남음 · 질문 모드 거절(2026-12-03 MCP v3 하나 — v2 거절 시험은 뺐다)
// 결과 숫자는 AGENCY_CORE_OUT=<폴더> 이면 그 폴더에 result.hwpx·metrics.json 으로 남긴다(한/글 확인용)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { makeAgency, loadDoc, LOGO_A } from './helpers/agency-fixtures.mjs';
import { inspectFormatting, formattingCatalog } from '../engine/formatting.js';
import { parseOps, opsGuide, opsBrief } from '../server/mcp2/ops.js';
import { editSections, runSkillOp } from '../server/agency-skill.js';
import { agencyBundle, imageFileName, tablePictureInput } from '../server/agency-look.js';
import { readZipSync } from '../engine/zip-sync.js';
import { remapLayoutOps } from '../engine/page-layout.js';
import { extractSnippet, dropUnpairedFields } from '../engine/agency/snippet.js';
import { verifyStructure } from '../server/edit-verify.js';
import { docBytesSync } from '../engine/toc.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { Service } from '../server/service.js';

// 기관 서식 skill 은 config.experiments.agencySkill 로 켠다(server/agency-flag.js, 기본 끔) — 이 시험은 켠 상태(프로세스 안 함수 + 임시 서버 설정)
setAgencySkill(true);

const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const attrs = (tag) => Object.fromEntries([...String(tag).matchAll(/\s([\w:]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const firstTag = (xml, n) => (new RegExp(`<${n}\\b[^>]*>`).exec(xml) || [''])[0];
const bfDef = (doc, id) => String(doc.header.block('borderFill', id) || '').replace(/\sid="\d+"/, '');
function tableShape(doc, key, maxRows = 99) {
  const { sec, t } = doc._tableTarget(key); const xml = sec.xml.slice(t.start, t.end);
  const tbl = attrs(firstTag(xml, 'hp:tbl')); for (const k of ['id', 'instid', 'zOrder', 'rowCnt']) delete tbl[k]; tbl.borderFillIDRef = bfDef(doc, tbl.borderFillIDRef);
  const cells = [...xml.matchAll(/<hp:tc\b[^>]*>[\s\S]*?<\/hp:tc>/g)].map((m) => ({ tc: attrs(firstTag(m[0], 'hp:tc')), addr: attrs(firstTag(m[0], 'hp:cellAddr')), sz: attrs(firstTag(m[0], 'hp:cellSz')), margin: attrs(firstTag(m[0], 'hp:cellMargin')) }))
    .filter((c) => Number(c.addr.rowAddr) < maxRows).map((c) => ({ header: c.tc.header, border: bfDef(doc, c.tc.borderFillIDRef), addr: c.addr, sz: c.sz, margin: c.margin }));
  return { tbl, inMargin: attrs(firstTag(xml, 'hp:inMargin')), outMargin: attrs(firstTag(xml, 'hp:outMargin')), width: attrs(firstTag(xml, 'hp:sz')).width, cells };
}
function diffCount(a, b, out = []) {
  if (a && b && typeof a === 'object' && typeof b === 'object') { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diffCount(a[k], b[k], out); }
  else if (JSON.stringify(a) !== JSON.stringify(b)) out.push([a, b]);
  return out;
}
const picOf = (xml) => (/<hp:pic\b[\s\S]*?<\/hp:pic>/.exec(xml) || [''])[0];
const picGeom = (p) => { const g = (n) => { const a = attrs(firstTag(p, n)); delete a.id; delete a.instid; return a; }; return { sz: g('hp:sz'), curSz: g('hp:curSz'), orgSz: g('hp:orgSz'), pos: g('hp:pos') }; };
const valuesOf = (doc, ref) => { const f = inspectFormatting(doc, ref); const { spacingPct, ...c } = f.runs[0].char; return { para: f.paragraph, char: { ...c, spacingPct } }; };

test('켬: 첨부에서 스타일 들여오기 꼴을 받는다 · skill op 는 parseOps 밖(agentEdit 이 먼저 처리) · 절 편집', () => {
  // 2026-12-03 MCP 는 v3 하나 — 예전 연결(v2)의 거절 시험은 뺐다
  assert.equal(parseOps([{ op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx' } }]).errors.length, 0);
  assert.equal(parseOps([{ op: 'styles', import: { attachment_id: 'a1' } }]).errors.length, 0);
  assert.equal(parseOps([{ op: 'skill_save', name: 'x', instructions: 'y' }]).errors.length, 1, 'skill op 는 parseOps 가 모른다(server/mcp2/service.js _agentSkillEdit 이 먼저 뗀다)');
  const t = editSections('# x\n\n## 반드시 쓰는 문구\n- 붙임 꼴\n\n## 문서 뼈대\n- 1', { append: { section: '반드시 쓰는 문구', lines: ['문서 끝에 「끝.」'] } });
  assert.match(t, /- 붙임 꼴\n- 문서 끝에 「끝.」\n\n## 문서 뼈대/);
  assert.doesNotMatch(editSections(t, { remove: { section: '반드시 쓰는 문구', lines: ['붙임 꼴'] } }), /붙임 꼴/);
  assert.match(editSections('본문', { append: { section: '새 절', lines: ['줄'] } }), /## 새 절\n- 줄$/);
  // insert_document 의 from·to 는 원본 주소 — 앞 제안이 문단을 넣어 이 문서 주소가 밀려도 옮기지 않는다(after 만 옮긴다)
  const moved = remapLayoutOps([{ op: 'insert_document', after: 's0/p1', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p13', to: 's0/p13' }], (r) => r.replace(/p(\d+)$/, (m, n) => `p${Number(n) + 4}`));
  assert.deepEqual([moved.ops[0].after, moved.ops[0].from, moved.ops[0].to], ['s0/p5', 's0/p13', 's0/p13']);
});

test('켬: 쪽 구성 꼴에 apply_now · 범위 오류는 코드·꼴과 함께', () => {
  // 2026-12-03 MCP 는 v3 하나 — 예전 연결(v1·v2) 안내 글의 지문 비교는 뺐다(그 연결이 없다). 꺼짐의 글 지문은 tests/agency_off.test.mjs
  assert.match(opsGuide('page'), /apply_now/);
  const rev = parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p5', to: 's0/p2' }], { surface: 'v3' });
  assert.match(rev.errors[0].error, /거꾸로[\s\S]*꼴: \{op:'insert_document'/);
  // 2026-12-04 사용자 결정: skill 묶음 예시 범위 끼워 넣기는 현행대로 받는다(12-03 밤 잠시 거절했던 것을 되돌림 — 학습은 뼈대 중심)
  assert.deepEqual(parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p1' }]).errors, []);
  // 2026-12-10 서식 작업 1단계(§39.1): 여러 구역에 걸친 범위는 구역마다 잘라 잇는다(예전 '다른 구역' 거절) — 거꾸로 준 범위만 거절
  assert.deepEqual(parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p1', to: 's1/p2' }], { surface: 'v3' }).errors, []);
  assert.match(parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's1/p1', to: 's0/p2' }], { surface: 'v3' }).errors[0].error, /거꾸로|앞|순서|차례/);
  const doc = loadDoc(makeAgency('A').bytes);
  for (const [from, to, re] of [['s0/p5', 's0/p2', /거꾸로/], ['s0/p2', 's0/p99', /원본 본문 밖[\s\S]*p0\.\.p13/], ['s3/p0', 's3/p1', /구역 s3 가 없습니다/]]) {
    assert.throws(() => extractSnippet(doc, { from, to }), (e) => e.code === 'RANGE' && re.test(e.message) && /꼴: \{op:'insert_document'/.test(e.message));
  }
});

test('범위가 문단을 건너 이어진 필드의 한쪽만 담으면 그 표지를 뺀다(글은 남김) — 구조 검사 V1 통과', async () => {
  const x = '<hp:p><hp:run><hp:ctrl><hp:fieldBegin id="9" type="HYPERLINK" name=""><hp:parameters cnt="0" name=""/></hp:fieldBegin></hp:ctrl><hp:t>가</hp:t></hp:run></hp:p>'
    + '<hp:p><hp:run><hp:t>나</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="10" fieldid="10"/></hp:ctrl><hp:ctrl><hp:fieldBegin id="11" type="CLICK_HERE"/></hp:ctrl><hp:t>다</hp:t><hp:ctrl><hp:fieldEnd beginIDRef="11" fieldid="11"/></hp:ctrl></hp:run></hp:p>';
  const r = dropUnpairedFields(x);
  assert.equal(r.dropped, 2); assert.doesNotMatch(r.xml, /id="9"|beginIDRef="10"/); assert.match(r.xml, /id="11"[\s\S]*beginIDRef="11"/); assert.match(r.xml, /가[\s\S]*나[\s\S]*다/);
  // 실제 문서 꼴: 가상기관 A 의 s0/p2 에서 시작해 s0/p3 에서 끝나는 하이퍼링크 — s0/p2 만 떼어 끼워도 V1 통과
  const doc = loadDoc(makeAgency('A').bytes); const sec = doc.sections[0];
  const p2 = sec.bodyParas[2]; const p3 = sec.bodyParas[3];
  const r2 = sec.xml.indexOf('<hp:run', p2.start); const c2 = sec.xml.indexOf('>', r2) + 1;
  const r3 = sec.xml.indexOf('</hp:run>', p3.start);
  const xml = sec.xml.slice(0, c2) + '<hp:ctrl><hp:fieldBegin id="9001" type="HYPERLINK" name="" editable="0" dirty="0" zorder="-1" fieldid="9001"><hp:parameters cnt="0" name=""/></hp:fieldBegin></hp:ctrl>'
    + sec.xml.slice(c2, r3) + '<hp:ctrl><hp:fieldEnd beginIDRef="9001" fieldid="9001"/></hp:ctrl>' + sec.xml.slice(r3);
  sec.load(xml.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, ''));
  assert.equal((await verifyStructure(Buffer.from(docBytesSync(doc)), { before: new Set() })).ok, true, '원본은 짝이 맞다');
  const half = extractSnippet(doc, { from: 's0/p2', to: 's0/p2' });
  assert.equal(half.report.unpairedFieldsDropped, 1);
  assert.equal((await verifyStructure(half.bytes, { before: new Set() })).ok, true, '반만 담은 조각도 V1 통과');
  const both = extractSnippet(doc, { from: 's0/p2', to: 's0/p3' });
  assert.equal(both.report.unpairedFieldsDropped, 0, '둘 다 담으면 그대로');
  const target = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  target.insertDocumentAfter(0, 0, loadDoc(half.bytes));
  assert.equal((await verifyStructure(Buffer.from(docBytesSync(target)), { before: new Set() })).ok, true, '끼운 문서도 V1 통과');
  assert.match(target.text('s0/p1', 'final'), /추진 배경/, '글은 남는다');
});

test('임시 서버: 예시 → skill_save → 다른 문서에 skill 로 쓰기 → skill_update', { timeout: 240000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-core-'));
  const clients = []; const metrics = {};
  try {
    const A = srv.api('a');
    const { bytes: exBytes } = makeAgency('A');
    const exFile = path.join(tmp, 'agency-a.hwpx'); fs.writeFileSync(exFile, exBytes);
    const ex = loadDoc(exBytes);
    const [titleT, dataT] = ex.tables();
    const client = new Client({ name: 'agency-core', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });

    // ── ① 학습 ──
    const d1 = await uploadDoc(srv.base, srv.tokens.a, exFile);
    const s1 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 서식', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid1 = s1.thread.turns.at(-1).rid;
    const task1 = json(await call('task', { doc_id: d1.id, request_id: rid1 }));
    assert.match(JSON.stringify(task1), /skill_save/, '학습 지침(기본 제공 /서식학습)이 요청에 실린다');
    assert.match(textOf(await call('read', { doc_id: d1.id, view: 'guide', id: 'skill' })), /look:\{attachment_id:<\.skill aid>, name/);
    const styles = [
      { name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }, { name: '가상A 3수준', from: 's0/p4' }, { name: '가상A 참고', from: 's0/p5' },
      { name: '가상A 표 머리', from: dataT.cells[0].refs[0] },
    ];
    const instructions = ['# 가상A 서식', '', '## 역할과 스타일', '- 1수준 □ = 가상A 1수준 · 2수준 ○ = 가상A 2수준 · 3수준 - = 가상A 3수준 · 참고 ※ = 가상A 참고 · 표 머리 = 가상A 표 머리', '',
      '## 구성 요소', `- 제목 상자(로고 포함) = ${titleT.ref}..${titleT.ref} — 문서 맨 앞`, '', '## 표 규칙', `- 자료 표 = ${/^s\d+\/p\d+/.exec(dataT.ref)[0]}..${/^s\d+\/p\d+/.exec(dataT.ref)[0]} — 머리행 1, 위아래 굵은 선`, '',
      '## 반드시 쓰는 문구', '- 붙임이 있으면 「※ 세부 자료는 붙임 참조」', '', '## 쓰는 절차', '1. styles import 2. 제목 상자 insert_document 3. 글은 insert {style} 4. 표는 예시 표 범위를 넣고 칸 채우기'].join('\n');
    // 질문 모드에서는 거절
    const sAsk = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '물어보기', mode: 'ask', route: 'queue' } });
    const ridAsk = sAsk.thread.turns.at(-1).rid;
    await call('task', { doc_id: d1.id, request_id: ridAsk });
    const blocked = await call('edit', { doc_id: d1.id, request_id: ridAsk, expected_attempt: 1, ops: [{ op: 'skill_save', name: '안 됨', instructions: 'x' }] });
    assert.match(textOf(blocked), /고치지 않는 모드/);
    // 숫자 칸은 받지 않는다
    const bad = json(await call('edit', { doc_id: d1.id, request_id: rid1, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상A 서식', instructions, styles: [{ name: 'x', from: 's0/p2', sizePt: 15 }] }] }));
    assert.ok(bad.failed?.length && /sizePt|Unrecognized|알 수 없는|unrecognized/i.test(JSON.stringify(bad.failed)), JSON.stringify(bad));
    const saved = json(await call('edit', { doc_id: d1.id, request_id: rid1, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상A 서식', command: '가상a', description: '가상기관 A 보고서 서식', instructions, styles, tables: [{ name: '제목 상자', from: titleT.key, kind: 'fixed' }, { name: '자료 표', from: dataT.key }], images: [{ name: '로고', from: titleT.ref }] }], done: 'skill 을 저장했습니다.' }));
    assert.ok(!saved.failed?.length, JSON.stringify(saved));
    assert.equal(saved.completed, true, JSON.stringify(saved));
    const sk = saved.skills[0];
    assert.ok(sk.styled_paragraphs >= 5, `예시 사본의 역할 문단(과 같은 모양 문단)에 스타일을 입혀 둔다: ${sk.styled_paragraphs}`);
    assert.equal(sk.skill.version, 1); assert.equal(sk.skill.owner, '홍길동'); assert.equal(sk.styles.length, 5);
    assert.ok(sk.file?.aid, '결과 .skill 이 요청 결과 파일로 붙는다');
    metrics.save = { example_bytes: sk.example_bytes, archive_bytes: sk.archive_bytes, styles: sk.styles.length };
    const mine = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상A 서식');
    assert.ok(mine && mine.scope === 'personal' && mine.archive, JSON.stringify(mine));
    const exp = await A.res(`/api/chat/skills/${mine.id}/export`);
    const zip = await JSZip.loadAsync(Buffer.from(exp.data));
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
    assert.deepEqual(names, ['가상a/SKILL.md', '가상a/agency/example.hwpx', '가상a/agency/frame.json', '가상a/agency/images/image-1.png', '가상a/agency/looks.json', '가상a/agency/manifest.json']);
    const md = await zip.file('가상a/SKILL.md').async('string');
    assert.match(md, /## 예시 자료\(서버가 적음\)/); assert.match(md, /가상A 1수준」 ← s0\/p2/);
    assert.match(md, /HWPX 파일을 새로 만들지 않는다[^\n]*뼈대로 다루기 비효율적인 예시 범위[^\n]*insert_document \{attachment_id:<이 skill 첨부>, resource:'agency\/example\.hwpx', from, to, fill\}/);   // 2026-12-04 뼈대 중심 + 예시 범위 끼워 넣기 허용
    assert.match(md, /「제목 상자」 고정 [^\n]*look:\{attachment_id:<이 skill 첨부>, name:'제목 상자'\}/);
    assert.match(md, /「자료 표」 자료 표 3열[^\n]*look:\{attachment_id:<이 skill 첨부>, name:'자료 표'\}/);
    assert.match(md, /「로고」 [\d.]+×[\d.]+mm[^\n]*「제목 상자」 꼴의 칸 안에 있다/);
    assert.doesNotMatch(md, /「가상기관 A 주간 업무 보고」/, '예시 글을 옮기지 않는다(뼈대를 고르지 않으면 글 조각도 없다)');
    assert.match(md, /넣은 대기 제안\(뼈대·표·그림\) 안 주소는 아직 문서에 없다/);   // 2026-12-04 뼈대 fill·edits 를 함께 알린다
    // [hwpx-cowork] 2026-12-04 AI가 뼈대를 반영한 다음 실제 주소에서 표를 고칠 수도 있다.
    assert.match(md, /반영한 뒤에는 read로 실제 주소를 확인해 replace·table_edit로 후속 편집/);
    const exInSkill = loadDoc(await zip.file('가상a/agency/example.hwpx').async('nodebuffer'));
    const nameOf = (d, ref) => { const id = inspectFormatting(d, ref).styleId; return formattingCatalog(d).styles.find((x) => x.id === id)?.name; };
    assert.deepEqual(['s0/p2', 's0/p3', 's0/p4', 's0/p5', 's0/p6'].map((r) => nameOf(exInSkill, r)), ['가상A 1수준', '가상A 2수준', '가상A 3수준', '가상A 참고', '가상A 1수준'], '같은 글머리 문단(s0/p6 = 두 번째 □)도');
    assert.deepEqual(diffCount(valuesOf(ex, 's0/p6'), valuesOf(exInSkill, 's0/p6')), [], '모양은 그대로(styleIDRef 만)');
    const looks = JSON.parse(await zip.file('가상a/agency/looks.json').async('string'));

    // ── ② 쓰기: 빈 새 문서에서 그 skill ──
    const d2 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '새 보고서.hwpx');
    const D2 = `/api/docs/${d2.id}`;
    const s2 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 짧은 보고서를 써 줘', mode: 'edit', route: 'queue', skills: [mine.id] } });
    const rid2 = s2.thread.turns.at(-1).rid;
    const atts = (await A(`${D2}/attachments`)); const list = Array.isArray(atts) ? atts : atts.attachments;
    const skAtt = list.find((a) => /\.skill$/.test(a.name));
    assert.ok(skAtt, '쓴 skill 묶음이 문서 첨부로 붙는다');
    metrics.attach = { name: skAtt.name, size: skAtt.size };
    const skAid = String(skAtt.aid);
    // 같은 문서에서 같은 판 skill 을 다시 써도 첨부는 하나(로고가 든 묶음을 매번 다시 붙이지 않는다)
    await A(`${D2}/chat/send`, { method: 'POST', body: { text: '한 번 더', mode: 'ask', route: 'queue', skills: [mine.id] } });
    const again = await A(`${D2}/attachments`); metrics.sameVersionAttachments = (Array.isArray(again) ? again : again.attachments).filter((a) => /\.skill$/.test(a.name)).length;
    assert.equal(metrics.sameVersionAttachments, 1);
    await call('task', { doc_id: d2.id, request_id: rid2 });
    const R = { attachment_id: skAid, resource: 'agency/example.hwpx' };
    const L = (name) => ({ attachment_id: skAid, name });
    const applyAll = async () => { for (const p of (await A(`${D2}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) { const r = await A.res(`${D2}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(r.status, 200, JSON.stringify(r.data)); } };
    // 한 요청 안에서(사람의 반영 없이) 스타일 들여오기 → 다음 호출의 insert {style}: styles 의 apply_now 로 스타일 정의만 바로 들인다
    const e1 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'styles', import: R, apply_now: true }] }));
    assert.ok(!e1.failed?.length, JSON.stringify(e1));
    assert.ok(e1.saved.some((x) => x.status === 'applied'), `스타일 들여오기는 바로 반영: ${JSON.stringify(e1)}`);
    const styled = formattingCatalog(loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data))).styles.map((s) => s.name);
    assert.ok(styles.every((s) => styled.includes(s.name)), '사람이 반영하기 전에 역할 스타일이 문서에 있다(본문은 그대로)');
    // 제목 상자(고정 꼴 — 예시 칸 수 그대로, 제목 칸에 새 글) · 로고(그림) · 본문 · 자료 표(자료 꼴) — 한 호출에 문서 차례대로
    const tl = looks['제목 상자'];
    // [hwpx-cowork] 2026-12-04 가상 A 원본의 제목은 로고 오른쪽 칸이다. 원문 길이도 꼴에 보관하지 않는다.
    assert.deepEqual(tl.text_cells.map(x => x.at), ['r0c1']);
    assert.ok(tl.text_cells.every(x => !Object.hasOwn(x, 'chars')));
    const titleText = 'r0c1';
    const titleRows = Array.from({ length: tl.rows }, (_, r) => Array.from({ length: tl.cols }, (_, c) => (`r${r}c${c}` === titleText ? '2027년 협업 체계 개선 계획' : '')));
    const dataRows = [['구분', '현황', '목표'], ['절차 단계', '3단계', '2단계'], ['처리 기간', '10일', '5일'], ['협업 부서', '3곳', '8곳']];
    const e2 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
      { op: 'table', after: 's0/p0', rows: titleRows, header_rows: 0, look: L('제목 상자') },
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '□ 추진 배경', style: '가상A 1수준' }, { text: '○ 협업 절차를 한 곳에서 관리함', style: '가상A 2수준' }, { text: '- 대상 부서 8곳', style: '가상A 3수준' }, { text: '※ 세부 자료는 붙임 참조', style: '가상A 참고' }] },
      { op: 'table', after: 's0/p0', rows: dataRows, header_rows: 1, look: L('자료 표') }] }));
    assert.ok(!e2.failed?.length && !e2.apply_failed?.length, JSON.stringify(e2));
    await applyAll();
    let doc2 = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
    const newData = doc2.tables().find((t) => t.rows === 4 && t.cols === 3);
    assert.ok(newData, doc2.tables().map((t) => `${t.key} ${t.rows}x${t.cols}`).join(','));
    // 들어간 표는 예전처럼 칸 고치기·줄 더하기
    const e4 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
      { op: 'replace', at: { table: newData.key, row: 1, col: 1 }, find: '3단계', with: '4단계' },
      { op: 'table_edit', table: newData.key, ops: [{ op: 'insert_rows', row: 3, position: 'below', values: [['담당자', '1명', '2명']] }] }], done: '보고서를 썼습니다.' }));
    assert.ok(!e4.failed?.length, JSON.stringify(e4));
    await applyAll();
    const resultBytes = Buffer.from((await A.res(`${D2}/file?kind=working`)).data);
    doc2 = loadDoc(resultBytes);

    // 판정: 스타일 값(예시 문단 = 결과 문단), 제목 상자(칸 선·배경·너비), 로고(바이트·크기), 자료 표(머리행 선·배경·칸 너비 — 칸 글 모양은 꼴)
    const cat = formattingCatalog(doc2).styles.map((s) => s.name);
    for (const s of styles) assert.ok(cat.includes(s.name), `스타일 ${s.name} 이 결과 문서에`);
    const at = (t) => doc2.paragraphs({ nested: false }).find((p) => p.text === t).ref;
    const styleDiffs = [['s0/p2', '□ 추진 배경'], ['s0/p3', '○ 협업 절차를 한 곳에서 관리함'], ['s0/p4', '- 대상 부서 8곳'], ['s0/p5', '※ 세부 자료는 붙임 참조']].map(([e, t]) => diffCount(valuesOf(ex, e), valuesOf(doc2, at(t))).length);
    const tTitle = doc2.tables().find((t) => t.cells.some((c) => c.text.includes('2027년 협업 체계 개선 계획')));
    const cellBorders = (d, key, maxRows = 99) => tableShape(d, key, maxRows).cells.map((c) => ({ border: c.border, addr: c.addr, width: c.sz.width }));
    const titleDiff = diffCount(cellBorders(ex, titleT.key), cellBorders(doc2, tTitle.key)).length;
    // 로고는 제목 상자 칸 안(고정 꼴이 칸 안 그림을 기억해 서버가 함께 넣는다 — 따로 figure 를 내지 않았다)
    assert.equal(doc2.figures().length, 1, '로고 하나');
    // 예시에는 그림이 둘(문서 머리 12mm · 제목 상자 안 14mm) — 제목 상자 안 그림과 견준다
    const pic = doc2.figures()[0]; const exPic = ex.figures().find((f) => f.ref.startsWith(`${/^s\d+\/p\d+/.exec(titleT.ref)[0]}/`));
    assert.ok(pic.ref.startsWith(`${/^s\d+\/p\d+/.exec(tTitle.ref)[0]}/`), `로고가 제목 상자 칸 안: ${pic.ref}`);
    const finalData = doc2.tables().find((t) => t.cols === 3 && t.rows === 5);
    const dataDiff = diffCount(cellBorders(ex, dataT.key, 1), cellBorders(doc2, finalData.key, 1)).length;
    const headDiff = diffCount(valuesOf(ex, dataT.cells[0].refs[0]).char, valuesOf(doc2, finalData.cells[0].refs[0]).char).length;
    Object.assign(metrics, { styleDiffs, titleDiff, logoSame: sha(doc2.binaryItem(pic.binId).bytes) === sha(ex.binaryItem(exPic.binId).bytes), logoSize: [pic.width === exPic.width, pic.height === exPic.height], dataDiff, headDiff, finalRows: finalData.rows,
      cell11: doc2.text(finalData.cells.find((c) => c.row === 1 && c.col === 1).refs[0], 'final'), resultBytes: resultBytes.length });
    assert.deepEqual(styleDiffs, [0, 0, 0, 0], '역할 문단 = 예시 문단 모양');

    assert.equal(titleDiff, 0, '제목 상자 칸 선·배경·너비 같음'); assert.equal(metrics.logoSame, true, '로고 바이트 같음'); assert.deepEqual(metrics.logoSize, [true, true], `로고 크기 같음 ${pic.width}x${pic.height} / ${exPic.width}x${exPic.height}`);
    assert.equal(dataDiff, 0, '자료 표 머리행 선·배경·칸 너비 같음'); assert.equal(headDiff, 0, '표 머리 칸 글자 모양 같음');
    const nameIn = (d, ref) => { const id = inspectFormatting(d, ref).styleId; return formattingCatalog(d).styles.find((x) => x.id === id)?.name; };
    assert.equal(nameIn(doc2, finalData.cells[0].refs[0]), '가상A 표 머리', '꼴의 머리 칸에 역할 스타일 이름도');
    assert.equal(metrics.cell11, '4단계');

    // ── ③ 말로 고치기: 같은 문서 대화에서 skill_update ──
    const s3 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '앞으로 「가상A 서식」 보고서 끝에는 늘 「끝.」을 넣어 줘', mode: 'edit', route: 'queue' } });
    const rid3 = s3.thread.turns.at(-1).rid;
    await call('task', { doc_id: d2.id, request_id: rid3 });
    const up = json(await call('edit', { doc_id: d2.id, request_id: rid3, expected_attempt: 1, ops: [{ op: 'skill_update', skill: '가상A 서식', append: { section: '반드시 쓰는 문구', lines: ['문서 끝에 「끝.」을 넣는다'] } }], done: 'skill 을 고쳤습니다.' }));
    assert.ok(!up.failed?.length, JSON.stringify(up));
    assert.equal(up.skills[0].skill.version, 2); assert.equal(up.skills[0].skill.previous, 1);
    const k2 = await A(`/api/chat/skills/${mine.id}`);
    assert.match(k2.instructions, /## 반드시 쓰는 문구\n- 붙임이 있으면[^\n]*\n- 문서 끝에 「끝.」을 넣는다/);
    assert.equal((k2.instructions.match(/## 예시 자료\(서버가 적음\)/g) || []).length, 1, '서버 절은 한 번만');
    const hist = path.join(srv.dataDir, 'chat', 'skills', 'history');
    assert.ok(fs.existsSync(path.join(hist, `${mine.id}.v1.skill`)) && fs.existsSync(path.join(hist, `${mine.id}.v1.json`)), '앞 판이 남는다');
    // 기본 제공·남의 skill 은 고치지 않는다
    const s4 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '교정 skill 고쳐', mode: 'edit', route: 'queue' } });
    const rid4 = s4.thread.turns.at(-1).rid; await call('task', { doc_id: d2.id, request_id: rid4 });
    const no = json(await call('edit', { doc_id: d2.id, request_id: rid4, expected_attempt: 1, ops: [{ op: 'skill_update', skill: '/개조식', append: { section: 'x', lines: ['y'] } }] }));
    assert.match(JSON.stringify(no.failed), /기본 제공 skill 은 고칠 수 없습니다/);
    // 남(김검토)이 홍길동의 요청 번호로 skill 을 만들거나 덮지 못한다(NOT_OWNER) — 홍길동의 skill 은 그대로
    const clientB = new Client({ name: 'agency-core-b', version: '1' }); clients.push(clientB);
    await clientB.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.b}` } } }));
    const callB = (name, args) => clientB.callTool({ name, arguments: args });
    const bSave = await callB('edit', { doc_id: d2.id, request_id: rid4, expected_attempt: 1, ops: [{ op: 'skill_save', name: '남이 만든 skill', instructions: 'x' }] });
    assert.ok(bSave.isError && /NOT_OWNER/.test(textOf(bSave)), textOf(bSave));
    const bUpd = await callB('edit', { doc_id: d2.id, request_id: rid4, expected_attempt: 1, ops: [{ op: 'skill_update', skill: '가상A 서식', append: { section: 'x', lines: ['덮기'] } }] });
    assert.ok(bUpd.isError && /NOT_OWNER/.test(textOf(bUpd)), textOf(bUpd));
    assert.equal((await A(`/api/chat/skills/${mine.id}`)).version, 2, '홍길동의 skill 판 그대로');
    assert.ok(!(await A('/api/chat/skills')).skills.some((k) => k.name === '남이 만든 skill'), '홍길동의 내 skill 에 생기지 않는다');
    // 새 판은 크기가 달라 그 문서에 한 번 더 붙는다(판마다 한 번)
    await A(`${D2}/chat/send`, { method: 'POST', body: { text: '다시', mode: 'ask', route: 'queue', skills: [mine.id] } });
    const after = (await A(`${D2}/attachments`)); metrics.skillAttachmentsAfterUpdate = (Array.isArray(after) ? after : after.attachments).filter((a) => /\.skill$/.test(a.name)).length;
    assert.equal(metrics.skillAttachmentsAfterUpdate, 2);
    metrics.update = { version: 2, previous: 1 };
    // 결정 A2: 문서 대화에 '늘 쓰는 skill' 로 걸면 AI 작업 탭 요청(대화 차례 아님)에도 지침·묶음이 붙는다
    const before = await call('task', { doc_id: d1.id, request_id: (await A(`/api/docs/${d1.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '걸지 않은 문서', target: { scope: 'document' }, route: 'queue' } })).request.rid });
    assert.doesNotMatch(textOf(before), /가상A 서식/, '걸지 않은 문서는 예전 그대로');
    await A(`${D2}/chat/threads/main`, { method: 'PATCH', body: { settings: { skills: [mine.id] } } });
    const nAttList = (x) => (Array.isArray(x) ? x : x.attachments);
    const nAtt = (x) => nAttList(x).filter((a) => /\.skill$/.test(a.name)).length;
    const attBefore = nAtt(await A(`${D2}/attachments`));
    const rTab = (await A(`${D2}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '두 번째 문단을 다듬어 줘', target: { scope: 'document' }, route: 'queue' } })).request;
    const tabTask = textOf(await call('task', { doc_id: d2.id, request_id: rTab.rid }));
    assert.match(tabTask, /\[skill: 가상A 서식/, 'AI 작업 탭 요청에도 skill 지침');
    assert.ok((await A(`${D2}/requests`)).find((x) => x.rid === rTab.rid).attachments.length >= 1, '묶음이 요청 첨부로');
    metrics.a2 = { instructions: true, skillAttachmentsAdded: nAtt(await A(`${D2}/attachments`)) - attBefore };
    assert.equal(metrics.a2.skillAttachmentsAdded, 0, '이미 붙은 같은 판 묶음은 다시 붙이지 않는다');
    // 요청을 만들지 못하면(틀린 대상) 이번에 새로 붙인 묶음은 거둔다
    await A(`/api/docs/${d1.id}/chat/threads/main`, { method: 'PATCH', body: { settings: { skills: [mine.id] } } });
    const n1 = nAtt(await A(`/api/docs/${d1.id}/attachments`));
    const badReq = await A.res(`/api/docs/${d1.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: 'x', target: { ref: 's9/p99', start: 0, end: 1, text: 'x' }, route: 'queue' } });
    assert.ok(!badReq.ok, JSON.stringify(badReq.data));
    assert.equal(nAtt(await A(`/api/docs/${d1.id}/attachments`)), n1, '실패한 요청의 묶음 첨부가 남지 않는다');
    // 2차 실제 실행(보도자료)의 꼴 — 2026-12-03 재설계 뒤: 한 호출에 스타일 바로 들이기 + 같은 after 에 표 꼴·글 여럿 → 응답이 돌아오고 모두 반영된다(적은 차례대로)
    const d3 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '여러 덩어리.hwpx');
    const D3 = `/api/docs/${d3.id}`;
    const rid3m = (await A(`${D3}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로', mode: 'edit', route: 'queue', skills: [mine.id] } })).thread.turns.at(-1).rid;
    const sk3 = String(nAttList(await A(`${D3}/attachments`)).find((a) => /\.skill$/.test(a.name)).aid);
    await call('task', { doc_id: d3.id, request_id: rid3m });
    const R3 = { attachment_id: sk3, resource: 'agency/example.hwpx' };
    const L3 = (name) => ({ attachment_id: sk3, name });
    const tMulti = Date.now();
    const em = json(await call('edit', { doc_id: d3.id, request_id: rid3m, expected_attempt: 1, ops: [{ op: 'styles', import: R3, apply_now: true }] }));
    assert.ok(!em.failed?.length, JSON.stringify(em));
    const em2 = json(await call('edit', { doc_id: d3.id, request_id: rid3m, expected_attempt: 1, ops: [
      { op: 'table', after: 's0/p0', rows: titleRows, header_rows: 0, look: L3('제목 상자') },
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '□ 추진 배경', style: '가상A 1수준' }, { text: '○ 협업 절차', style: '가상A 2수준' }, { text: '※ 붙임 참조', style: '가상A 참고' }] },
      { op: 'table', after: 's0/p0', rows: dataRows, header_rows: 1, look: L3('자료 표') }] }));
    metrics.multiRange = { ms: Date.now() - tMulti, saved: em2.saved?.length };
    assert.ok(!em2.failed?.length && !em2.apply_failed?.length, JSON.stringify(em2));
    for (const p of (await A(`${D3}/proposals`)).filter((x) => x.status === 'pending')) { const r = await A.res(`${D3}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(r.status, 200, JSON.stringify(r.data)); }
    const doc3 = loadDoc(Buffer.from((await A.res(`${D3}/file?kind=working`)).data));
    assert.equal(doc3.tables().length, 2, '제목 상자·자료 표');
    assert.ok(['□', '○', '※'].every((m) => doc3.paragraphs().some((p) => p.text.trim().startsWith(m))), doc3.paragraphs().map((p) => p.text).join('|'));
    // 같은 after 의 넣기는 적은 차례대로(맨 앞 '_' = 빈 새 문서의 구역 정의 문단 — 표 넣기 제안은 그 자리에 합치지 않는다)
    const order3 = doc3.sections[0].bodyParas.map((p, i) => (/<hp:tbl\b/.test(doc3.sections[0].xml.slice(p.start, p.end)) ? 'T' : [...doc3.text(`s0/p${i}`, 'final').trim()][0] || '_')).join('');
    assert.equal(order3, '_T□○※T', order3);
    // [hwpx-cowork] 2026-12-11 마스터 캐시(server/master-docs.js — 묶음 sha256 열쇠): 옛 판 묶음으로 예시를 통째로 넣어 캐시를 데운 뒤,
    // skill_update 로 바뀐 새 판 묶음의 새 요청은 새 예시를 넣는다(옛 판의 마스터·조각 기억을 쓰지 않는다 — 검증 에이전트가 짚은 빈 시험)
    const exampleInto = async (label) => {
      const d = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), `${label}.hwpx`);
      const D = `/api/docs/${d.id}`;
      const rid = (await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상A 서식 예시를 그대로 넣어 줘', mode: 'edit', route: 'queue', skills: [mine.id] } })).thread.turns.at(-1).rid;
      const sk = String(nAttList(await A(`${D}/attachments`)).find((a) => /\.skill$/.test(a.name)).aid);
      await call('task', { doc_id: d.id, request_id: rid });
      const r = json(await call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: sk, resource: 'agency/example.hwpx' }] }));
      assert.ok(!r.failed?.length, JSON.stringify(r));
      for (const p of (await A(`${D}/proposals`)).filter((x) => x.status === 'pending')) { const res = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(res.status, 200, JSON.stringify(res.data)); }
      return loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data)).paragraphs({ nested: true }).map((p) => p.text).join('\n');
    };
    assert.match(await exampleInto('옛 판 예시'), /가상기관 A/, '옛 판 묶음의 예시 글(캐시를 데움)');
    // [hwpx-cowork] 2026-12-03 다른 문서에서 mask·slots만 고쳐도 저장본과 v3 결과 첨부는 새 판이고 기존 판은 보존한다.
    const beforeUpdate = fs.readFileSync(path.join(srv.dataDir, 'chat', 'skills', `${mine.id}.skill`));
    const changeTurn = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '「가상A 서식」에 저장해 둔 예시의 기관명을 가리고 붙임 칸을 마련해 줘', mode: 'edit', route: 'queue' } });
    const changeRid = changeTurn.thread.turns.at(-1).rid;
    await call('task', { doc_id: d2.id, request_id: changeRid });
    const update = async (fields, done) => {
      const result = json(await call('edit', { doc_id: d2.id, request_id: changeRid, expected_attempt: 1, ops: [{ op: 'skill_update', skill: mine.id, ...fields }], ...(done ? { done } : {}) }));
      assert.ok(!result.failed?.length, JSON.stringify(result));
      return result;
    };
    assert.equal((await update({ mask: ['가상기관 A'] })).skills[0].skill.version, 3);
    const changed = await update({ slots: [{ name: '붙임역할', at: 's0/p13/n1' }] }, '저장본 수정 완료');
    assert.equal(changed.completed, true);
    assert.equal(changed.skills[0].skill.version, 4);
    const current = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data));
    const updatedExample = loadDoc(await current.file('가상a/agency/example.hwpx').async('nodebuffer'));
    assert.equal(updatedExample.text('s0/p13/n1'), '{{붙임역할}}');
    assert.doesNotMatch(updatedExample.paragraphs({ nested: true }).map(p => p.text).join('\n'), /가상기관 A/);
    const updatedMd = await current.file('가상a/SKILL.md').async('string');
    assert.doesNotMatch(updatedMd + await current.file('가상a/agency/manifest.json').async('string'), /가상기관 A/);
    const resource = await call('read_skill_resource', { doc_id: d2.id, attachment_id: changed.skills[0].file.aid, resource: 'agency/example.hwpx', max_chars: 10000 });
    assert.ok(!resource.isError, textOf(resource));
    assert.match(textOf(resource), /붙임역할/);
    assert.doesNotMatch(textOf(resource), /가상기관 A/);
    assert.deepEqual(fs.readFileSync(path.join(hist, `${mine.id}.v2.skill`)), beforeUpdate);
    assert.doesNotMatch(await exampleInto('새 판 예시'), /가상기관 A/, 'skill_update 뒤 새 요청은 새 판 묶음의 예시(마스터 캐시가 옛 판을 주지 않는다)');
    if (process.env.AGENCY_CORE_OUT) {
      fs.mkdirSync(process.env.AGENCY_CORE_OUT, { recursive: true });
      fs.writeFileSync(path.join(process.env.AGENCY_CORE_OUT, 'result.hwpx'), resultBytes);
      fs.writeFileSync(path.join(process.env.AGENCY_CORE_OUT, 'example.hwpx'), exBytes);
      fs.writeFileSync(path.join(process.env.AGENCY_CORE_OUT, 'metrics.json'), JSON.stringify(metrics, null, 1));
    }
  } finally {
    for (const c of clients) await c.close().catch(() => {});
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// [hwpx-cowork] 2026-12-04 앞 판 사본에 남은 열 원문·설명·파일 이름도 마스킹 갱신 때 다시 검사한다.
test('구판 표 요약·칸 길이·그림 설명·보조 예시 이름을 새 판과 응답에 되싣지 않는다', async () => {
  const doc = loadDoc(makeAgency('A').bytes), [title, data] = doc.tables();
  const privateName = '가상검토자';
  let record;
  const service = { _read:(_id,fn)=>fn(), _engine:fn=>fn(), _load:()=>({doc,meta:{title:privateName}}),
    chat:{ findOwnSkill:()=>record, putSkillVersion:(_owner,fields,pack)=>{
      const skill={...fields,id:'k1',version:(record?.skill.version || 0)+1};
      record={skill,archive:pack.archive}; return skill;
    } } };
  const user={name:privateName,role:'editor'};
  const save = op => runSkillOp(service,'d1',{op},user);
  await assert.rejects(save({op:'skill_save',name:'보고서',instructions:'간결하게',mask:[privateName],tables:[{name:privateName,from:'s0/p999'}]}), e => e.code === 'PRIVATE_LABEL' && !e.message.includes(privateName));
  // [hwpx-cowork] 2026-12-04 앞 판에 이미 저장된 뼈대의 글 조각·복원 예도 새 가리기 대상이다.
  await save({op:'skill_save',name:'보고서',instructions:'간결하게',tables:[{name:'상자',from:title.key,kind:'fixed'},{name:'자료',from:data.key,note:privateName}],images:[{name:'로고',from:title.ref,note:privateName}],skeletons:[{name:'표 머리',from:title.ref,use:'보고서 첫 페이지'}]});
  const zip=await JSZip.loadAsync(record.archive), prefix='보고서/';
  const get=async (z,p)=>JSON.parse(await z.file(prefix+p).async('string'));
  const looks=await get(zip,'agency/looks.json'), mf=await get(zip,'agency/manifest.json');
  looks['자료'].columns=[privateName];
  looks['상자'].text_cells[0].chars=17;
  mf.tables[1].summary += privateName;
  Object.assign(mf.skeletons[0], { texts: [privateName], stripped: [privateName], restore: [{ at: 's0/p1', kind: 'bookmark', name: privateName }] });
  mf.examples.push({n:2,label:privateName});
  zip.file(prefix+'agency/manifest.json',JSON.stringify(mf));
  zip.file(prefix+'agency/looks.json',JSON.stringify(looks));
  zip.file(prefix+'agency/example-2.hwpx',await zip.file(prefix+'agency/example.hwpx').async('nodebuffer'));
  record.archive=await zip.generateAsync({type:'nodebuffer'});
  const result=await save({op:'skill_update',skill:'k1',mask:[privateName],images:[]});
  const updated=await JSZip.loadAsync(record.archive);
  const texts=await Promise.all(['SKILL.md','agency/manifest.json','agency/looks.json'].map(n=>updated.file(prefix+n).async('string')));
  assert.doesNotMatch(texts.join('')+JSON.stringify(result), /가상검토자|"columns"|"chars"/);
  const bundle=await agencyBundle({name:'보고서.skill'},record.archive);
  assert.ok((await bundle.image('로고')).asset.bytes.length, '유지한 상자에 쓰이는 그림은 새 판에서도 열린다');
  assert.equal(imageFileName('로고.png'),true);
  assert.equal(imageFileName('추가/로고.png'),false);
  const pictures=(await get(updated,'agency/manifest.json')).images;
  assert.equal(pictures.length,1);
});

// [hwpx-cowork] 2026-12-04 정상 묶음에서 같은 PNG를 두 번 읽고, 별도 제안 두 개에 바이트가 한 번만 저장되는지 확인한다.
test('칸마다 같은 그림을 저장하지 않고 동기·비동기 묶음이 같은 루트의 파일을 읽는다', async () => {
  const z = new JSZip();
  z.file('기관/SKILL.md','역할');
  z.file('기관/agency/manifest.json',JSON.stringify({images:[{name:'상징',file:'로고.png'}]}));
  z.file('기관/agency/images/로고.png',LOGO_A);
  z.file('다른/agency/images/로고.png','다른 파일');
  const data = await z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  const bundle = await agencyBundle({name:'기관.skill'},data);
  const one = (await bundle.image('상징')).asset, two = (await bundle.image('상징')).asset;
  assert.equal(one,two);
  assert.deepEqual(one.bytes,Buffer.from(LOGO_A));
  const cache = new Map(), put = async () => ({aid:'a'+(cache.size+1)});
  const item = {input:{table:{rows:[['','']]}},lookPictures:new Map([['그림 하나',one],['그림 둘',two]])};
  const first = await tablePictureInput(item,cache,put), second = await tablePictureInput(item,cache,put);
  assert.equal(cache.size,1);
  assert.deepEqual(first.table.pictureAids,{'그림 하나':'a1','그림 둘':'a1'});
  assert.deepEqual(first,second);
  assert.doesNotMatch(JSON.stringify(first),/iVBOR|image_data/);
  const ok = {files:4,entry:1024*1024,total:4*1024*1024};
  assert.ok(readZipSync(data,ok).files.has('기관/agency/images/로고.png'));
  assert.throws(()=>readZipSync(data,{...ok,files:3}),/한도/);
  assert.throws(()=>readZipSync(data,{...ok,entry:8}),/한도/);
  await assert.rejects(bundle.image('표지'),/그림 파일/);
  // [hwpx-cowork] 2026-12-04 직접 제안의 동기 자료 조회도 외부 묶음의 역할명·파일명을 오류에 그대로 넣지 않는다.
  const contact = 'review@example.invalid';
  z.file('기관/agency/manifest.json', JSON.stringify({skeletons:[{name:contact,file:'skeleton-1.hwpx'}]}));
  z.file('기관/' + contact + '.xml', '<item/>');
  const archive = await z.generateAsync({type:'nodebuffer'});
  const mock = {_att:()=>({aid:'a1',name:'기관.skill'}),attach:{bytes:()=>archive}};
  for (const op of [{op:'skeleton',name:'다른 이름',resource:'agency/skeletons/skeleton-1.hwpx'}, {op:'insert_document',resource:'agency/example.hwpx'}]) {
    assert.throws(() => Service.prototype._layoutDocument.call(mock, {id:'test',meta:{}}, 'a1', op),
      e => e.code === 'SKILL_RESOURCE' && !e.message.includes(contact));
  }
});

test('구성 요소 구판은 설명만 고쳐도 위치를 보존하고 예시 문장과 끼워 넣기 명령을 발행하지 않는다', async () => {
  const z = new JSZip(), dir = '구판/';
  z.file(dir+'SKILL.md','설명');
  z.file(dir+'agency/manifest.json',JSON.stringify({schema:1,parts:['- s0/p1..s0/p3(표 1): 「이전 사본 본문」']}));
  z.file(dir+'agency/example.hwpx', makeAgency('A').bytes);
  const old=await z.generateAsync({type:'nodebuffer'}); let archive;
  const user={name:'시험',role:'editor'};
  const service={_engine:fn=>fn(),chat:{findOwnSkill:()=>({skill:{name:'구판',id:'k1',version:1,instructions:'말투'},archive:old}),putSkillVersion:(_u,fields,pack)=>{archive=pack.archive;return {...fields,id:'k1',version:2};}}};
  await runSkillOp(service,'d1',{op:{op:'skill_update',skill:'k1',description:'보관 중'}},user);
  const saved=await JSZip.loadAsync(archive);
  const mf=JSON.parse(await saved.file(dir+'agency/manifest.json').async('string'));
  assert.equal(mf.schema,1); assert.deepEqual(mf.parts,['- s0/p1..s0/p3(표 1)']);
  const md=await saved.file(dir+'SKILL.md').async('string');
  assert.match(md,/서식고치기/);
  assert.doesNotMatch(md+JSON.stringify(mf),/이전 사본 본문|insert_document\s*\{[^}]*from:\s*'s\d/);   // 2026-12-04 끼워 넣기 일반 안내 줄은 있다 — 예전 판의 구체적 범위 명령만 다시 적지 않는다
});
