// 기관 서식 skill 핵심판(2026-12-03 — server/agency-skill.js · engine/agency/style-from.js · snippet.js, artifacts/agency-skill-macro-20261203/tracks/format/CORE.md).
// 모의 AI 는 이 흐름을 못 하므로 'AI 가 낼 op' 를 시험이 MCP v3 로 대신 낸다. 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다.
//  ① 학습: 가상기관 A 예시 → 대화(/서식학습) → skill_save(역할 스타일 5 · 구성 요소 범위 · 확정 문구) → 내 skill(SKILL.md · agency/example.hwpx)
//  ② 쓰기: 빈 새 문서 → 대화에서 그 skill → styles import · insert_document {resource, from, to}(로고 든 제목 상자·자료 표) · insert {style} · 표 칸 채우기·줄 더하기
//     → 결과의 표 모양·로고 바이트·크기·스타일 값이 예시와 같은지(차이 수 0)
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
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { inspectFormatting, formattingCatalog } from '../engine/formatting.js';
import { parseOps, opsGuide, opsBrief } from '../server/mcp2/ops.js';
import { editSections } from '../server/agency-skill.js';
import { remapLayoutOps } from '../engine/page-layout.js';
import { extractSnippet, dropUnpairedFields } from '../engine/agency/snippet.js';
import { verifyStructure } from '../server/edit-verify.js';
import { docBytesSync } from '../engine/toc.js';
import { setAgencySkill } from '../server/agency-flag.js';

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
  const rev = parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: 's0/p5', to: 's0/p2' }], { surface: 'v3' });
  assert.match(rev.errors[0].error, /거꾸로[\s\S]*꼴: \{op:'insert_document'/);
  assert.match(parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p1', to: 's1/p2' }], { surface: 'v3' }).errors[0].error, /다른 구역/);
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
    assert.match(textOf(await call('read', { doc_id: d1.id, view: 'guide', id: 'skill' })), /insert_document/);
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
    const saved = json(await call('edit', { doc_id: d1.id, request_id: rid1, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상A 서식', command: '가상a', description: '가상기관 A 보고서 서식', instructions, styles }], done: 'skill 을 저장했습니다.' }));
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
    assert.deepEqual(names, ['가상a/SKILL.md', '가상a/agency/example.hwpx', '가상a/agency/manifest.json']);
    const md = await zip.file('가상a/SKILL.md').async('string');
    assert.match(md, /## 예시 자료\(서버가 적음\)/); assert.match(md, /가상A 1수준」 ← s0\/p2/);
    assert.match(md, /HWPX 파일을 직접 만들거나 고쳐 올리지 않는다/);
    assert.match(md, /s0\/p1\.\.s0\/p1\(표 1 · 그림 1\): 「가상기관 A 주간 업무 보고」/, '구성 요소 범위의 글');
    assert.match(md, /fill:\[\{find:'가상기관 A 주간 업무 보고', with:'<새 글>'\}\]/);
    assert.match(md, /table \{after, like:\{attachment_id:<이 skill 첨부>, resource:'agency\/example\.hwpx', table:'s0\/p13'\}/);
    assert.match(md, /넣은 대기 제안\(상자·표\) 안 주소는 아직 문서에 없다/);
    const exInSkill = loadDoc(await zip.file('가상a/agency/example.hwpx').async('nodebuffer'));
    const nameOf = (d, ref) => { const id = inspectFormatting(d, ref).styleId; return formattingCatalog(d).styles.find((x) => x.id === id)?.name; };
    assert.deepEqual(['s0/p2', 's0/p3', 's0/p4', 's0/p5', 's0/p6'].map((r) => nameOf(exInSkill, r)), ['가상A 1수준', '가상A 2수준', '가상A 3수준', '가상A 참고', '가상A 1수준'], '같은 모양 문단(s0/p6 = 두 번째 □)도');
    assert.deepEqual(diffCount(valuesOf(ex, 's0/p6'), valuesOf(exInSkill, 's0/p6')), [], '모양은 그대로(styleIDRef 만)');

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
    const applyAll = async () => { for (const p of (await A(`${D2}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) { const r = await A.res(`${D2}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(r.status, 200, JSON.stringify(r.data)); } };
    // 한 요청 안에서(사람의 반영 없이) 스타일 들여오기 → 다음 호출의 insert {style}: styles 의 apply_now 로 스타일 정의만 바로 들인다
    const e1 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'styles', import: R, apply_now: true }, { op: 'insert_document', after: 's0/p0', ...R, from: titleT.ref, to: titleT.ref, fill: [{ find: '가상기관 A 주간 업무 보고', with: '2027년 협업 체계 개선 계획' }] }] }));
    assert.ok(!e1.failed?.length, JSON.stringify(e1));
    assert.ok(e1.saved.some((x) => x.status === 'applied'), `스타일 들여오기는 바로 반영: ${JSON.stringify(e1)}`);
    const styled = formattingCatalog(loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data))).styles.map((s) => s.name);
    assert.ok(styles.every((s) => styled.includes(s.name)), '사람이 반영하기 전에 역할 스타일이 문서에 있다(본문은 그대로)');
    await applyAll();   // 제목 상자(문단 넣기)는 사람이 반영 — 그 뒤 주소로 다음 넣기
    const e2 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'insert', after: 's0/p1', paragraphs: [
      { text: '□ 추진 배경', style: '가상A 1수준' }, { text: '○ 협업 절차를 한 곳에서 관리함', style: '가상A 2수준' }, { text: '- 대상 부서 8곳', style: '가상A 3수준' }, { text: '※ 세부 자료는 붙임 참조', style: '가상A 참고' }] }] }));
    assert.ok(!e2.failed?.length, JSON.stringify(e2));
    await applyAll();
    const e3 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'insert_document', after: 's0/p5', ...R, from: /^s\d+\/p\d+/.exec(dataT.ref)[0], to: /^s\d+\/p\d+/.exec(dataT.ref)[0] }] }));
    assert.ok(!e3.failed?.length, JSON.stringify(e3));
    await applyAll();
    let doc2 = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
    const newData = doc2.tables().find((t) => t.rows === 4 && t.cols === 3);
    assert.ok(newData, doc2.tables().map((t) => `${t.key} ${t.rows}x${t.cols}`).join(','));
    const e4 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
      { op: 'replace', at: { table: newData.key, row: 1, col: 1 }, find: '4단계', with: '3단계' },
      { op: 'table_edit', table: newData.key, ops: [{ op: 'insert_rows', row: 3, position: 'below', values: [['협업 부서', '3곳', '8곳']] }] }] }));
    assert.ok(!e4.failed?.length, JSON.stringify(e4));
    await applyAll();
    // 예시 표를 본보기로 새 표(table 의 like 가 첨부·skill 예시의 표 — 서버가 table_like 로): 줄이 예시보다 많다(머리 1 + 본문 5)
    const lastP = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data)).sections[0].bodyParas.length - 1;
    const likeRows = [['구분', '2026', '2027'], ...[1, 2, 3, 4, 5].map((i) => [`항목 ${i}`, `${i}`, `${i + 1}`])];
    const e5 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'table', after: `s0/p${lastP}`, like: { ...R, table: /^s\d+\/p\d+/.exec(dataT.ref)[0] }, rows: likeRows }], done: '보고서를 썼습니다.' }));
    assert.ok(!e5.failed?.length, JSON.stringify(e5));
    assert.match(JSON.stringify(e5.structure?.labels), /예시 표 s0\/p13#t0 모양\): 6×3/);
    await applyAll();
    const resultBytes = Buffer.from((await A.res(`${D2}/file?kind=working`)).data);
    doc2 = loadDoc(resultBytes);

    // 판정: 스타일 값(예시 문단 = 결과 문단), 제목 상자(표 모양·로고 바이트·크기), 자료 표(모양 — 늘린 줄 빼고)
    const cat = formattingCatalog(doc2).styles.map((s) => s.name);
    for (const s of styles) assert.ok(cat.includes(s.name), `스타일 ${s.name} 이 결과 문서에`);
    const styleDiffs = [['s0/p2', 's0/p2'], ['s0/p3', 's0/p3'], ['s0/p4', 's0/p4'], ['s0/p5', 's0/p5']].map(([e, r]) => diffCount(valuesOf(ex, e), valuesOf(doc2, r)).length);
    const tTitle = doc2.tables().find((t) => t.ref === 's0/p1');
    const titleDiff = diffCount(tableShape(ex, titleT.key), tableShape(doc2, tTitle.key)).length;
    const xp = (d, k) => { const { sec, t } = d._tableTarget(k); return picOf(sec.xml.slice(t.start, t.end)); };
    const pe = xp(ex, titleT.key); const pr = xp(doc2, tTitle.key);
    const bin = (d, p) => sha(d.binaryItem(/binaryItemIDRef="([^"]+)"/.exec(p)[1]).bytes);
    const finalData = doc2.tables().find((t) => t.cols === 3 && t.rows === 5);
    const dataDiff = diffCount(tableShape(ex, dataT.key), tableShape(doc2, finalData.key, 4)).length;
    const headDiff = diffCount(valuesOf(ex, dataT.cells[0].refs[0]), valuesOf(doc2, finalData.cells[0].refs[0])).length;
    Object.assign(metrics, { styleDiffs, titleDiff, logoSame: bin(ex, pe) === bin(doc2, pr), logoGeomDiff: diffCount(picGeom(pe), picGeom(pr)).length, dataDiff, headDiff, finalRows: finalData.rows,
      cell11: doc2.text(finalData.cells.find((c) => c.row === 1 && c.col === 1).refs[0], 'final'), resultBytes: resultBytes.length });
    assert.deepEqual(styleDiffs, [0, 0, 0, 0], '역할 문단 = 예시 문단 모양');
    assert.equal(titleDiff, 0, '제목 상자 표 모양 같음'); assert.equal(metrics.logoSame, true, '로고 바이트 같음'); assert.equal(metrics.logoGeomDiff, 0, '로고 크기·자리 같음');
    assert.equal(dataDiff, 0, '자료 표 선·배경·칸 너비·머리행 같음(늘린 줄 빼고)'); assert.equal(headDiff, 0, '표 머리 칸 글 모양 같음');
    const nameIn = (d, ref) => { const id = inspectFormatting(d, ref).styleId; return formattingCatalog(d).styles.find((x) => x.id === id)?.name; };
    assert.equal(nameIn(doc2, finalData.cells[0].refs[0]), '가상A 표 머리', '범위로 끼운 표의 머리 칸도 역할 스타일 이름이 따라온다');
    assert.equal(metrics.cell11, '3단계');
    // fill: 넣은 제목 상자 안 글이 바뀌고 모양은 그대로(위 titleDiff 0)
    assert.ok(tTitle.cells.some((c) => c.text.includes('2027년 협업 체계 개선 계획')) && !tTitle.cells.some((c) => c.text.includes('가상기관 A 주간')), JSON.stringify(tTitle.cells.map((c) => c.text)));
    // 예시 표 모양 새 표: 머리행·첫 본문 행의 선·배경·칸 너비·머리행 표시 = 예시, 머리 칸은 역할 스타일 이름까지
    const likeT = doc2.tables().find((t) => t.rows === 6 && t.cols === 3);
    assert.ok(likeT, doc2.tables().map((t) => `${t.rows}x${t.cols}`).join(','));
    const strip = (sh) => ({ ...sh, cells: sh.cells.map(({ sz, ...c }) => ({ ...c, width: sz.width })) });
    metrics.likeDiff = diffCount(strip(tableShape(ex, dataT.key, 2)), strip(tableShape(doc2, likeT.key, 2))).length;
    metrics.likeLastRowBorderSame = tableShape(ex, dataT.key).cells.filter((c) => c.addr.rowAddr === '3').map((c) => c.border).join('|') === tableShape(doc2, likeT.key).cells.filter((c) => c.addr.rowAddr === '5').map((c) => c.border).join('|');
    assert.equal(metrics.likeDiff, 0, `예시 표 모양 새 표 차이: ${metrics.likeDiff}`);
    assert.equal(metrics.likeLastRowBorderSame, true, '끝 줄(아래 굵은 선)도 예시 끝 줄 꼴');
    assert.equal(nameIn(doc2, likeT.cells[0].refs[0]), '가상A 표 머리');

    // ── ③ 말로 고치기: 같은 문서 대화에서 skill_update ──
    const s3 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '앞으로 이 서식 보고서 끝에는 늘 「끝.」을 넣어 줘', mode: 'edit', route: 'queue' } });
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
    const no = json(await call('edit', { doc_id: d2.id, request_id: rid4, expected_attempt: 1, ops: [{ op: 'skill_update', skill: '/교정', append: { section: 'x', lines: ['y'] } }] }));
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
    // 2차 실제 실행(보도자료)의 꼴: 한 호출에 스타일 바로 들이기 + 같은 after 에 범위 여럿 — 응답이 돌아오고 모두 반영된다
    const d3 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), '여러 범위.hwpx');
    const D3 = `/api/docs/${d3.id}`;
    const rid3m = (await A(`${D3}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로', mode: 'edit', route: 'queue', skills: [mine.id] } })).thread.turns.at(-1).rid;
    const sk3 = String(nAttList(await A(`${D3}/attachments`)).find((a) => /\.skill$/.test(a.name)).aid);
    await call('task', { doc_id: d3.id, request_id: rid3m });
    const R3 = { attachment_id: sk3, resource: 'agency/example.hwpx' };
    const ranges = [titleT.ref, 's0/p2', 's0/p3', 's0/p5', /^s\d+\/p\d+/.exec(dataT.ref)[0]];
    const tMulti = Date.now();
    const em = json(await call('edit', { doc_id: d3.id, request_id: rid3m, expected_attempt: 1, ops: [{ op: 'styles', import: R3, apply_now: true }, ...ranges.map((r) => ({ op: 'insert_document', after: 's0/p0', ...R3, from: r, to: r }))] }));
    metrics.multiRange = { ms: Date.now() - tMulti, labels: em.structure?.labels?.length };
    assert.ok(!em.failed?.length, JSON.stringify(em));
    assert.equal(metrics.multiRange.labels, ranges.length, JSON.stringify(em.structure));
    for (const p of (await A(`${D3}/proposals`)).filter((x) => x.status === 'pending')) { const r = await A.res(`${D3}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(r.status, 200, JSON.stringify(r.data)); }
    const doc3 = loadDoc(Buffer.from((await A.res(`${D3}/file?kind=working`)).data));
    assert.equal(doc3.tables().length, 2, '제목 상자·자료 표');
    assert.ok(['□', '○', '※'].every((m) => doc3.paragraphs().some((p) => p.text.trim().startsWith(m))), doc3.paragraphs().map((p) => p.text).join('|'));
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
