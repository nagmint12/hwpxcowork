// [hwpx-cowork 2026-12-18 사용자 지시 '워드도 hwpx 처럼 편집되게, 기관서식기능도 동일하게'] 시험 — 합성 예시(실문서 아님):
//   ① /mcp/docx 의 HWPX 꼴 op(replace 블록·일부·표 칸 · insert · format · replace_all · delete_paragraphs · move_paragraphs)
//   ② 학습 = 늘 새 skill(같은 이름이면 「이름 (2)」) · skill 확인 창(format docx) · 템플릿 열기
//   ③ 학습 초안 skill_draft → skill_save {frame} → 빈 문서에 지정 → 요청 내용 format·frame → 예시 답변 그대로 내면 예시가 다시 지어진다
//   ④ 쓴 문서에 applyTemplate — 같은 이름 다른 스타일은 「이름_이전」으로 남긴다 · insert {style} 이 지정 skill 의 역할 스타일을 들인다
//   ⑤ 요청 창 skill · 지시가 가리킨 skill(skill_refs) · check(남은 예시 글) · dry_run_id + patch
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OFFICE_BLANK } from '../../../server/office.js';
import { GenofficeMcp } from '../runtime.mjs';
import { startServer } from '../../../tests/helpers/server.mjs';

const post = body => ({ method: 'POST', body });
const MD = `# 2026년 지난 사업 결과 보고

## 1. 추진 배경

- 지역 경제 활성화를 위한 기반 조성 필요
- 관계 기관 협력 체계 마련

본 사업은 지역 주민의 삶의 질을 높이기 위해 추진하였다.

## 2. 추진 결과

| 구분 | 내용 | 기간 |
|---|---|---|
| 1단계 | 기초 조사 | 3월 |
| 2단계 | 시범 운영 | 6월 |

본 보고는 담당자 홍길동이 작성하였다.
`;
/** 합성 예시 DOCX — 제목 · 장 제목 · 글머리 · 본문(기관 본문 스타일) · 표 · 머리말·꼬리말 · A4 */
export async function makeDocxExample(dir) {
  const out = path.join(dir, 'example.docx');
  const mcp = new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(dir, '.g') });
  try {
    await mcp.call('create_docx', { out, force: true, markdown: MD });
    await mcp.call('docs_apply', { file: out, force: true, ops: [
      { op: 'define_style', styleId: 'GovBody', name: '기관 본문', basedOn: 'Normal', paragraph: { firstLineIndent: 400, spaceAfter: 120 }, run: { fontSize: 11 } },
      { op: 'applyStyle', target: { blockIndexes: [4, 7] }, styleId: 'GovBody' },
      { op: 'set_page_setup', paper: 'A4', margins: { top: '20mm', bottom: '15mm', left: '20mm', right: '20mm' } },
      { op: 'set_header_footer', kind: 'header', text: '○○기관 내부 문서' },
    ] });
  } finally { await mcp.close(); }
  return fs.readFileSync(out);
}

async function setup(t, tag) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `docx-parity-${tag}-`));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const example = await makeDocxExample(tmp);
  const srv = await startServer({ config: { office: { enabled: true }, experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const api = srv.api('a'), auth = { Authorization: 'Bearer ' + srv.tokens.a };
  const upload = async (name, bytes) => (await fetch(srv.base + '/api/office', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body: bytes })).json();
  const mcp = new Client({ name: `docx-parity-${tag}`, version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + '/mcp/docx?agent=Codex'), { requestInit: { headers: { ...auth, 'X-Hwpx-Agent-Session': `docx-parity-${tag}` } } });
  await mcp.connect(transport); t.after(async () => { await transport.terminateSession().catch(() => {}); await mcp.close(); });
  const raw = (name, args) => mcp.callTool({ name, arguments: args });
  const call = async (name, args) => { const x = await raw(name, args); assert.ok(!x.isError, x.content[0].text); return JSON.parse(x.content[0].text); };
  const texts = async (id) => { const r = await call('read', { doc_id: id, view: 'full' }); const items = r.detail?.items || r.items; assert.ok(Array.isArray(items), JSON.stringify(r).slice(0, 300)); return items.map((b) => String(b.text || '')); };
  const file = async (id) => Buffer.from(await (await fetch(srv.base + '/api/office/' + id + '/file', { headers: auth })).arrayBuffer());
  return { tmp, example, srv, api, auth, upload, raw, call, texts, file, mcp };
}
/** 실제 Word 로 열어 보기용 — DOCX_PARITY_OUT=<폴더> 면 결과 파일을 남긴다(artifacts/docx-agency-20261218/tools/word-open-test.ps1) */
const keep = (name, bytes) => { const d = process.env.DOCX_PARITY_OUT; if (d) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, name), bytes); } };
const xmlOf = async (bytes, part) => (await (await JSZip.loadAsync(bytes)).file(part)?.async('string')) || '';

test('Word — HWPX 꼴 op(replace·insert·format·replace_all·delete_paragraphs·move_paragraphs)', async t => {
  const { example, api, upload, call, raw, texts, file, mcp } = await setup(t, 'ops');
  const doc = await upload('보고.docx', example);
  const b = '/api/office/' + doc.id;
  const r = await api(b + '/requests', post({ text: '내용을 고쳐 줘' }));
  const task = await call('task', { doc_id: doc.id, request_id: r.rid });
  const ids = { doc_id: doc.id, request_id: r.rid, expected_attempt: task.attempt };
  const before = await texts(doc.id);
  assert.match(before[0], /지난 사업 결과 보고/);
  assert.match(before[5], /추진 결과/);
  // 틀린 op 는 자리와 함께
  const bad = await raw('edit', { ...ids, ops: [{ op: 'replace', at: 99, with: 'x' }] });
  assert.ok(bad.isError); assert.match(bad.content[0].text, /ops\[0\]/);
  // with 를 빠뜨린 replace_all 은 찾은 글을 지우지 않고 거절(지우기는 with:'' 를 밝힌다)
  const noWith = await raw('edit', { ...ids, ops: [{ op: 'replace_all', find: '추진' }] });
  assert.ok(noWith.isError); assert.match(noWith.content[0].text, /ops\[0\][^]*with 가 없다/);
  // 도구 설명의 edit 스키마에 HWPX 꼴 op·기관 서식 op 가 실린다(GenOffice docs_apply 의 ops = 배열|객체)
  const tools = (await mcp.listTools()).tools;
  const opsSchema = JSON.stringify(tools.find((x) => x.name === 'edit').inputSchema.properties.ops);
  for (const name of ['replace', 'replace_all', 'insert', 'format', 'delete_paragraphs', 'move_paragraphs', 'skill_save', 'insert_document', 'skill_assign']) assert.match(opsSchema, new RegExp(`"enum":\\[[^\\]]*"${name}"`), name);
  const out = await call('edit', { ...ids, ops: [
    { op: 'replace', at: 0, with: '2027년 신규 사업 계획' },
    { op: 'replace', at: 4, find: '추진하였다', with: '추진한다' },
    { op: 'replace', at: 6, row: 1, col: 1, with: '현황 조사' },
    { op: 'insert', after: 4, text: '새로 넣은 문단입니다.', style: '기관 본문' },
    { op: 'format', at: 8, style: '기관 본문' },
    { op: 'replace_all', find: '시범 운영', with: '본 운영' },
    { op: 'move_paragraphs', at: 3, after: 'start' },
    { op: 'delete_paragraphs', at: 'b2' },
  ] });
  assert.equal(out.status, 'ok', JSON.stringify(out));
  assert.ok(out.proposal != null, JSON.stringify(out));
  await api(b + '/proposals/' + out.proposal + '/apply', post({}));
  const after = await texts(doc.id);
  // move: 원래 3번(관계 기관…) 이 맨 앞, delete b2 = 그 뒤 차례의 2번(원래 1 '추진 배경')
  assert.match(after[0], /관계 기관 협력/, JSON.stringify(after));
  assert.match(after.join('\n'), /2027년 신규 사업 계획/);
  assert.match(after.join('\n'), /주민의 삶의 질을 높이기 위해 추진한다\./);
  assert.match(after.join('\n'), /새로 넣은 문단입니다\./);
  assert.match(after.join('\n'), /현황 조사/);
  assert.match(after.join('\n'), /본 운영/); assert.doesNotMatch(after.join('\n'), /시범 운영/);
  assert.doesNotMatch(after.join('\n'), /지난 사업 결과 보고/);
  const opsBytes = await file(doc.id); keep('ops.docx', opsBytes);
  const docXml = await xmlOf(opsBytes, 'word/document.xml');
  assert.match(docXml, /<w:pStyle w:val="GovBody"\/>(?:(?!<\/w:p>).)*새로 넣은 문단입니다/s, 'insert {style} = 그 스타일 문단');
});

test('Word 기관 서식 — 학습은 늘 새 skill · skill 확인 창 · 템플릿 열기', async t => {
  const { example, api, upload } = await setup(t, 'learn');
  const src = await upload('예시.docx', example);
  const learn = (def) => api('/api/office/' + src.id + '/agency-learn', post({ definition: def }));
  const first = await learn({ op: 'skill_save', name: '시험 Word 서식', mask: ['홍길동'], styles: [{ name: '장 제목', from: 'b1' }, { name: '본문', from: 'b4' }] });
  const second = await learn({ op: 'skill_save', name: '시험 Word 서식', mask: ['홍길동'] });
  assert.notEqual(second.skill.id, first.skill.id, '같은 이름 skill_save 는 새 skill');
  assert.equal(second.skill.name, '시험 Word 서식 (2)');
  const list = (await api('/api/office/' + src.id + '/agency-skill')).skills;
  assert.ok(list.every((k) => k.agency?.format === 'docx'), 'Word 문서에는 Word skill 만');
  assert.equal(list.find(k => k.id === first.skill.id).version, 1);
  const info = await api('/api/chat/skills/' + first.skill.id + '/agency');
  assert.equal(info.format, 'docx');
  assert.equal(info.examples.length, 1);
  assert.ok(info.examples[0].blocks >= 8, JSON.stringify(info.examples[0]));
  assert.deepEqual(info.styles.map((s) => s.name), ['장 제목', '본문']);
  assert.ok(info.masked.total >= 1, '홍길동을 가렸다');
  const tpl = await api('/api/chat/skills/' + first.skill.id + '/template', post({ example: 1 }));
  const office = await api('/api/office/' + tpl.doc.id);
  assert.equal(office.kind, 'docx');
});

test('Word 기관 서식 — 학습 초안 → frame → 빈 문서에 예시 답변 그대로 내면 예시가 다시 지어진다', async t => {
  const { example, api, upload, call, raw, texts, file } = await setup(t, 'frame');
  const src = await upload('예시.docx', example);
  const rl = await api('/api/office/' + src.id + '/requests', post({ text: '/서식학습 이 문서를 기관 서식으로 배워 줘' }));
  const tl = await call('task', { doc_id: src.id, request_id: rl.rid });
  const draft = await call('read', { doc_id: src.id, request_id: rl.rid, view: 'skill_draft' });
  assert.ok(draft.blocks >= 8, JSON.stringify(draft).slice(0, 300));
  assert.ok(draft.regions.length >= 2, JSON.stringify(draft.regions));
  assert.doesNotMatch(draft.skill_save.instructions, /지난 사업|홍길동|주민의 삶/, '초안 지침에 예시 글을 싣지 않는다');
  const regions = draft.skill_save.frame.regions.map((r, i) => (i === 1 ? { ...r, name: '사업 배경', note: '배경과 필요성' } : r));
  const saved = await call('edit', { doc_id: src.id, request_id: rl.rid, expected_attempt: tl.attempt, ops: [{ ...draft.skill_save, name: '틀 시험 Word 서식', mask: ['홍길동'], frame: { regions } }], done: '배웠습니다' });
  assert.ok(saved.file?.aid, '저장한 skill 묶음을 결과 파일로도');
  const sk = (await api('/api/office/' + src.id + '/agency-skill')).skills.find((k) => k.name === '틀 시험 Word 서식');
  assert.ok(sk, '저장됨');
  const dest = await upload('새 문서.docx', await OFFICE_BLANK.docx());
  await api('/api/office/' + dest.id + '/agency-skill', { method: 'PUT', body: { sid: sk.id } });
  const r = await api('/api/office/' + dest.id + '/requests', post({ text: '예시대로 만들어 줘' }));
  const task = await call('task', { doc_id: dest.id, request_id: r.rid });
  assert.equal(task.format, '기관 서식 「틀 시험 Word 서식」');
  assert.equal(task.frame?.regions[1]?.name, '사업 배경', JSON.stringify(task.frame));
  const fr = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'frame' });
  assert.equal(fr.basis, '학습 때 정한 영역');
  assert.equal(fr.regions[1].note, '배경과 필요성');
  assert.equal(fr.answer[0].op, 'applyTemplate');
  const one = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'frame', id: '2' });
  assert.equal(one.region.name, '사업 배경');
  const agency = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'agency' });
  assert.equal(agency.format, 'docx'); assert.ok(agency.example_blocks?.length >= 8);
  // 남은 예시 글 점검(쓰기 전 — 빈 문서라 0)
  const ck0 = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'check' });
  assert.equal(ck0.leftover_count, 0, JSON.stringify(ck0).slice(0, 300));
  const out = await call('edit', { doc_id: dest.id, request_id: r.rid, expected_attempt: task.attempt, ops: fr.answer });
  assert.match(JSON.stringify(out), /예시 글과 같아 그대로/);
  await api('/api/office/' + dest.id + '/proposals/' + out.proposal + '/apply', post({}));
  const want = (await texts(src.id)).map((s) => s.replace(/홍길동/g, '○○○'));
  const got = await texts(dest.id);
  assert.deepEqual(got, want, '예시 답변 그대로 = 예시 문서(가린 글)');
  keep('frame-blank.docx', await file(dest.id));
  // 남은 예시 글은 점검에 보인다(막지 않음)
  const ck = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'check' });
  assert.ok(ck.leftover_count > 0, JSON.stringify(ck).slice(0, 300));
  // 다른 영역 이름이 frame 에 없으면 거절 글에 자리
  const bad = await raw('read', { doc_id: dest.id, request_id: r.rid, view: 'frame', id: '99' });
  assert.ok(bad.isError);
});

test('Word 기관 서식 — 쓴 문서에 applyTemplate(같은 이름 다른 스타일은 「이름_이전」) · insert {style} 은 지정 skill 의 역할 스타일 · fill · dry_run_id + patch', async t => {
  const { example, api, upload, call, raw, texts, file, tmp } = await setup(t, 'used');
  const src = await upload('예시.docx', example);
  const sk = await api('/api/office/' + src.id + '/agency-learn', post({ definition: { op: 'skill_save', name: '쓴 문서 시험 서식', mask: ['홍길동'], styles: [{ name: '본문 역할', from: 'b4' }] } }));
  // 쓴 문서: '기관 본문' 이라는 이름의 다른 스타일이 이미 있다
  const used = path.join(tmp, 'used.docx');
  const g = new GenofficeMcp({ cwd: tmp, roots: [tmp], home: path.join(tmp, '.g2') });
  try {
    await g.call('create_docx', { out: used, force: true, markdown: '# 기존 문서\n\n기존 본문 글입니다.\n' });
    await g.call('docs_apply', { file: used, force: true, ops: [{ op: 'define_style', styleId: 'Mine', name: '기관 본문', basedOn: 'Normal', run: { fontSize: 16 } }] });
  } finally { await g.close(); }
  const dest = await upload('쓴 문서.docx', fs.readFileSync(used));
  await api('/api/office/' + dest.id + '/agency-skill', { method: 'PUT', body: { sid: sk.skill.id } });
  const r = await api('/api/office/' + dest.id + '/requests', post({ text: '이 서식으로 바꾸고 결과 범위를 넣어 줘' }));
  const task = await call('task', { doc_id: dest.id, request_id: r.rid });
  const ids = { doc_id: dest.id, request_id: r.rid, expected_attempt: task.attempt };
  // dry_run → patch(넣을 범위 바꾸기) → 저장
  const dry = await call('edit', { ...ids, dry_run: true, ops: [
    { op: 'applyTemplate' },
    { op: 'insert_document', from: 'b5', to: 'b6', after: 'end', fill: [{ find: '추진 결과', with: '추진 성과' }, { op: 'replace', at: 'b6', row: 1, col: 1, with: '현황 조사' }] },
    { op: 'insert', after: 'end', text: '역할 스타일로 넣은 글', style: '본문 역할' },
  ] });
  assert.ok(dry.dry_run_id, JSON.stringify(dry));
  const pv = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'full', id: dry.dry_run_id });
  assert.match(JSON.stringify(pv), /추진 성과/, 'dry_run 사본 읽기');
  const badPatch = await raw('edit', { ...ids, dry_run_id: dry.dry_run_id, patch: [{ op: 9, set: { from: 'b0' } }] });
  assert.ok(badPatch.isError);
  const out = await call('edit', { ...ids, dry_run_id: dry.dry_run_id, patch: [{ op: 1, merge: { to: 'b7' } }] });
  await api('/api/office/' + dest.id + '/proposals/' + out.proposal + '/apply', post({}));
  const got = (await texts(dest.id)).join('\n');
  assert.match(got, /기존 본문 글입니다/);
  assert.match(got, /추진 성과/); assert.match(got, /현황 조사/); assert.match(got, /○○○/, 'b7 까지(가린 글)');
  assert.match(got, /역할 스타일로 넣은 글/);
  const bytes = await file(dest.id); keep('used-template.docx', bytes);
  const styles = await xmlOf(bytes, 'word/styles.xml');
  assert.match(styles, /w:name w:val="기관 본문_이전"/, '문서의 같은 이름 다른 스타일은 「이름_이전」');
  assert.match(styles, /w:name w:val="기관 본문"/, '예시 스타일을 들였다');
  assert.match(styles, /w:name w:val="본문 역할"/, '역할 스타일을 들였다');
  const docXml = await xmlOf(bytes, 'word/document.xml');
  assert.match(docXml, /<w:pgMar [^>]*w:top="1134"/, '예시 여백(20mm)');
  assert.ok(await xmlOf(bytes, 'word/header1.xml') || /header/.test(await xmlOf(bytes, 'word/_rels/document.xml.rels')), '머리말');
});

test('Word 요청 창 skill 고르기 · 지시가 가리킨 skill(skill_refs) · skill_assign', async t => {
  const { example, api, upload, call } = await setup(t, 'refs');
  const src = await upload('예시.docx', example);
  const saved = await api('/api/office/' + src.id + '/agency-learn', post({ definition: { op: 'skill_save', name: '가나다 보고 서식', mask: ['홍길동'], instructions: '제목은 짧게 쓴다' } }));
  const dest = await upload('새 보고.docx', await OFFICE_BLANK.docx());
  const b = '/api/office/' + dest.id;
  const r1 = await api(b + '/requests', post({ text: '보고서를 만들어 줘', skills: [saved.skill.id] }));
  const t1 = await call('task', { doc_id: dest.id, request_id: r1.rid });
  assert.match(t1.chat?.instructions || '', /제목은 짧게 쓴다/, JSON.stringify(t1.chat));
  assert.ok((t1.attachments || []).some((a) => /\.skill$/.test(a.name)), '고른 skill 묶음이 요청 첨부로');
  assert.match(t1.todo, /이 요청에 고른 기관 서식 skill 「가나다 보고 서식」/);
  await call('finish', { doc_id: dest.id, request_id: r1.rid, expected_attempt: t1.attempt, summary: '끝' });
  const r2 = await api(b + '/requests', post({ text: '「가나다 보고 서식」 으로 바꿔 줘' }));
  const t2 = await call('task', { doc_id: dest.id, request_id: r2.rid });
  assert.equal(t2.skill_refs?.[0]?.skill, saved.skill.id, JSON.stringify(t2.skill_refs));
  const out = await call('edit', { doc_id: dest.id, request_id: r2.rid, expected_attempt: t2.attempt, ops: [{ op: 'skill_assign', skill: saved.skill.id }] });
  assert.equal(out.skill_assign.assigned.id, saved.skill.id);
  const r3 = await api(b + '/requests', post({ text: '둘째 문단을 고쳐 줘' }));
  const t3 = await call('task', { doc_id: dest.id, request_id: r3.rid });
  assert.equal(t3.format, '기관 서식 「가나다 보고 서식」');
});

test('Word — 기관 서식을 끈 서버: HWPX 꼴 글 고치기는 되고, 기관 서식 op·보기는 거절(우리 글)', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-parity-off-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const example = await makeDocxExample(tmp);
  const srv = await startServer({ config: { office: { enabled: true } } });
  t.after(() => srv.stop());
  const api = srv.api('a'), auth = { Authorization: 'Bearer ' + srv.tokens.a };
  const doc = await (await fetch(srv.base + '/api/office', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('보고.docx') }, body: example })).json();
  const mcp = new Client({ name: 'docx-parity-off', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + '/mcp/docx?agent=Codex'), { requestInit: { headers: { ...auth, 'X-Hwpx-Agent-Session': 'docx-parity-off' } } });
  await mcp.connect(transport); t.after(async () => { await transport.terminateSession().catch(() => {}); await mcp.close(); });
  const raw = (name, args) => mcp.callTool({ name, arguments: args });
  const call = async (name, args) => { const x = await raw(name, args); assert.ok(!x.isError, x.content[0].text); return JSON.parse(x.content[0].text); };
  const opsSchema = JSON.stringify((await mcp.listTools()).tools.find((x) => x.name === 'edit').inputSchema.properties.ops);
  assert.match(opsSchema, /"enum":\["replace"\]/); assert.doesNotMatch(opsSchema, /skill_save|insert_document/);
  const r = await api('/api/office/' + doc.id + '/requests', post({ text: '제목을 바꿔 줘' }));
  const task = await call('task', { doc_id: doc.id, request_id: r.rid });
  const ids = { doc_id: doc.id, request_id: r.rid, expected_attempt: task.attempt };
  const off = await raw('edit', { ...ids, ops: [{ op: 'skill_save', name: 'x' }] });
  assert.ok(off.isError); assert.match(off.content[0].text, /ops\[0\] skill_save: 기관 서식 기능이 꺼져 있다/);
  const out = await call('edit', { ...ids, ops: [{ op: 'replace', at: 0, with: '새 제목' }, { op: 'replace_all', find: '시범 운영', with: '본 운영' }] });
  await api('/api/office/' + doc.id + '/proposals/' + out.proposal + '/apply', post({}));
  const items = (await call('read', { doc_id: doc.id, view: 'full' })).detail.items.map((b) => b.text).join('\n');
  assert.match(items, /^새 제목/); assert.match(items, /본 운영/);
});

/**
 * 실제 Word 문서 5개 확인(2026-12-18)에서 본 꼴을 합성 예시에 — 문서 안 구역 나누기(가로 용지 + 그 구역 머리말의 고유 스타일) ·
 * 표로 끝나는 본문 · 같은 이름 글자 스타일 둘(값이 다름) · 홀짝 머리말·호환 설정 · 같은 장 제목 둘
 */
async function makeRealisticExample(dir) {
  const z = await JSZip.loadAsync(await makeDocxExample(dir));
  let doc = await z.file('word/document.xml').async('string');
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  // 가로 구역 — '본 사업은' 문단이 그 구역의 끝
  const para = /<w:p>(?:(?!<\/w:p>)[\s\S])*?본 사업은(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/.exec(doc)[0];
  const sect = '<w:sectPr><w:headerReference w:type="default" r:id="rIdHx2"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="1000" w:right="1000" w:bottom="1000" w:left="1000" w:header="500" w:footer="500" w:gutter="0"/></w:sectPr>';
  assert.match(para, /<\/w:pPr>/, '본문 문단에 pPr(기관 본문 스타일)');
  doc = doc.replace(para, para.replace('</w:pPr>', sect + '</w:pPr>'));
  // 같은 이름 글자 스타일 둘
  for (const [id, text] of [['DupA', '지역 경제'], ['DupB', '관계 기관']]) {
    const before = doc;
    doc = doc.replace(new RegExp(`<w:r>(<w:t[^>]*>${text})`), `<w:r><w:rPr><w:rStyle w:val="${id}"/></w:rPr>$1`);
    assert.notEqual(doc, before, `${text} 런에 글자 스타일`);
  }
  // 같은 장 제목 둘 · 표로 끝나는 본문
  doc = doc.replace('2. 추진 결과', '1. 추진 배경');
  doc = doc.replace(/<w:p>(?:(?!<\/w:p>)[\s\S])*?본 보고는(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/, '');
  assert.match(doc, /<\/w:tbl><w:sectPr/, '본문이 표로 끝난다');
  z.file('word/document.xml', doc);
  z.file('word/header2.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p><w:pPr><w:pStyle w:val="HdrTest"/></w:pPr><w:r><w:t>가로 구역 머리말</w:t></w:r></w:p></w:hdr>`);
  let styles = await z.file('word/styles.xml').async('string');
  styles = styles.replace('</w:styles>', '<w:style w:type="paragraph" w:customStyle="1" w:styleId="HdrTest"><w:name w:val="머리 시험"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>'
    + '<w:style w:type="character" w:customStyle="1" w:styleId="DupA"><w:name w:val="중복 글자"/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>'
    + '<w:style w:type="character" w:customStyle="1" w:styleId="DupB"><w:name w:val="중복 글자"/><w:rPr><w:sz w:val="30"/></w:rPr></w:style></w:styles>');
  z.file('word/styles.xml', styles);
  z.file('word/settings.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings ${W}><w:evenAndOddHeaders/><w:characterSpacingControl w:val="compressPunctuation"/><w:compat><w:doNotExpandShiftReturn/></w:compat></w:settings>`);
  const rels = await z.file('word/_rels/document.xml.rels').async('string');
  z.file('word/_rels/document.xml.rels', rels.replace('</Relationships>', '<Relationship Id="rIdHx2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/><Relationship Id="rIdSet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>'));
  const ct = await z.file('[Content_Types].xml').async('string');
  z.file('[Content_Types].xml', ct.replace('</Types>', '<Override PartName="/word/header2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'));
  return z.generateAsync({ type: 'nodebuffer' });
}
/** 문서·머리말·꼬리말의 스타일 가리킴(자리 차례) → 이름 + 부모 사슬까지 푼 값 */
async function styleRefs(bytes, parts) {
  const z = await JSZip.loadAsync(bytes);
  const x = await z.file('word/styles.xml').async('string');
  const st = new Map([...x.matchAll(/<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g)].map((m) => [/w:styleId="([^"]+)"/.exec(m[1])[1], m[2]]));
  const res = (id, d = 0) => { const b = st.get(id); if (!b || d > 20) return `(없음 ${id})`; const based = /<w:basedOn w:val="([^"]+)"/.exec(b); const own = b.replace(/<w:(name|basedOn|next|link|rsid|qFormat|uiPriority|semiHidden|unhideWhenUsed)\b[^>]*\/>/g, '').replace(/\s+/g, ''); return (based ? res(based[1], d + 1) + '>' : '') + own; };
  const names = Object.keys(z.files).filter((n) => parts.test(n)).sort();
  const text = (await Promise.all(names.map((n) => z.file(n).async('string')))).join('');
  return [...text.matchAll(/w:(?:pStyle|rStyle) w:val="([^"]+)"/g)].map((m) => ({ id: m[1], name: (/<w:name w:val="([^"]*)"/.exec(st.get(m[1]) || '') || [])[1], value: res(m[1]) }));
}

test('Word 기관 서식 — 실제 문서에서 본 꼴: 문서 안 구역 나누기·그 머리말 스타일·표로 끝나는 본문·같은 이름 스타일·문서 설정이 예시 답변으로 그대로', async t => {
  const { tmp, example, api, upload, call, texts, file } = await setup(t, 'real');
  const real = await makeRealisticExample(tmp);
  keep('real-example.docx', real);
  const src = await upload('실제 꼴 예시.docx', real);
  // 표로 끝나는 본문 — 서버 블록 번호 = GenOffice 번호(끝 빈 문단까지)
  const rl = await api('/api/office/' + src.id + '/requests', post({ text: '/서식학습 이 문서를 배워 줘' }));
  const tl = await call('task', { doc_id: src.id, request_id: rl.rid });
  const draft = await call('read', { doc_id: src.id, request_id: rl.rid, view: 'skill_draft' });
  assert.equal(draft.blocks, (await texts(src.id)).length, '초안 블록 수 = GenOffice 블록 수');
  const macroNames = draft.skill_save.macros.map((m) => m.name);
  assert.equal(new Set(macroNames).size, macroNames.length, `같은 장 제목이 둘이어도 매크로 이름은 겹치지 않는다: ${macroNames}`);
  const saved = await call('edit', { doc_id: src.id, request_id: rl.rid, expected_attempt: tl.attempt, ops: [{ ...draft.skill_save, name: '실제 꼴 Word 서식' }], done: '배웠습니다' });
  const sk = saved.skill;
  assert.ok(sk?.id, JSON.stringify(saved).slice(0, 300));
  const tpl = await api('/api/chat/skills/' + sk.id + '/template', post({ example: 1 }));
  const want = await texts(tpl.doc.id);
  const wantBytes = await file(tpl.doc.id);
  // 빈 문서에 예시 답변 그대로
  const dest = await upload('빈 문서.docx', await OFFICE_BLANK.docx());
  await api('/api/office/' + dest.id + '/agency-skill', { method: 'PUT', body: { sid: sk.id } });
  const r = await api('/api/office/' + dest.id + '/requests', post({ text: '예시대로 만들어 줘' }));
  const task = await call('task', { doc_id: dest.id, request_id: r.rid });
  const fr = await call('read', { doc_id: dest.id, request_id: r.rid, view: 'frame' });
  // [2026-12-19 실제 AI 확인] 틀에 예시의 구역 목록과 영역마다 그 안에서 끝나는 구역 — 쓰는 AI(Codex)가 구역 끝 블록을 빼서 가로 구역·그 머리말이 빠졌다
  assert.equal(fr.sections?.length, 2, JSON.stringify(fr.sections));
  assert.match(fr.sections[0].page, /^가로 297×210mm$/, '용지는 mm(1mm = 56.7 twip — 예전에는 cm 값을 mm 로 적었다)');
  assert.equal(fr.sections[0].header, '가로 구역 머리말');
  assert.ok(fr.regions.some((x) => x.section_ends?.some((e) => e.section === 1 && /^가로/.test(e.page))), '가로 구역이 끝나는 영역에 section_ends');
  assert.match(fr.how, /section_ends/);
  assert.match(JSON.stringify(draft), /용지 210×297mm/, '학습 초안의 용지도 mm');
  const out = await call('edit', { doc_id: dest.id, request_id: r.rid, expected_attempt: task.attempt, ops: fr.answer });
  await api('/api/office/' + dest.id + '/proposals/' + out.proposal + '/apply', post({}));
  assert.deepEqual(await texts(dest.id), want, '예시 답변 그대로 = 학습 사본(블록 수·글)');
  const got = await file(dest.id);
  keep('real-regen.docx', got);
  const doc = await xmlOf(got, 'word/document.xml'), wantDoc = await xmlOf(wantBytes, 'word/document.xml');
  assert.equal((doc.match(/<w:sectPr\b/g) || []).length, (wantDoc.match(/<w:sectPr\b/g) || []).length, '구역 수가 같다(문서 안 구역 나누기를 지우지 않는다)');
  assert.match(doc, /w:orient="landscape"/, '가로 구역 용지');
  // 머리말 스타일까지 — 자리마다 같은 이름·같은 값, 없는 스타일을 가리키지 않는다
  const HF = /^word\/(header|footer)\d+\.xml$/;
  const [hfGot, hfWant] = [await styleRefs(got, HF), await styleRefs(wantBytes, HF)];
  assert.ok(hfGot.some((x) => x.name === '머리 시험'), JSON.stringify(hfGot));
  assert.deepEqual(hfGot.map((x) => [x.name, x.value]), hfWant.map((x) => [x.name, x.value]), '머리말·꼬리말 스타일 = 예시');
  const BODY = /^word\/document\.xml$/;
  assert.deepEqual((await styleRefs(got, BODY)).map((x) => x.value), (await styleRefs(wantBytes, BODY)).map((x) => x.value), '본문 스타일 값 = 예시');
  // 예시 자체의 같은 이름 스타일은 「_이전」이 되지 않는다
  const st = await xmlOf(got, 'word/styles.xml');
  assert.doesNotMatch(st, /w:val="[^"]*_이전/, '예시 자기 스타일 이름을 바꾸지 않는다');
  assert.equal((st.match(/<w:name w:val="중복 글자"\/>/g) || []).length, 2);
  // 문서 설정 — 홀짝 머리말 · 호환 · 문장부호 압축(빈 문서라 들인다)
  const settings = await xmlOf(got, 'word/settings.xml');
  assert.match(settings, /<w:evenAndOddHeaders\/>/); assert.match(settings, /<w:doNotExpandShiftReturn\/>/); assert.match(settings, /compressPunctuation/);
  // 쓴 문서에 구역 나누기가 든 영역을 넣으면 앞 문서 글의 구역은 그 앞에서 닫는다(앞 글의 용지 그대로)
  const used = await upload('쓴 문서.docx', example);
  const before = await xmlOf(await file(used.id), 'word/document.xml');
  await api('/api/office/' + used.id + '/agency-skill', { method: 'PUT', body: { sid: sk.id } });
  const ru = await api('/api/office/' + used.id + '/requests', post({ text: '배경 영역을 뒤에 넣어 줘' }));
  const tu = await call('task', { doc_id: used.id, request_id: ru.rid });
  const region = (await call('read', { doc_id: used.id, request_id: ru.rid, view: 'frame', id: '2' })).region;
  const ou = await call('edit', { doc_id: used.id, request_id: ru.rid, expected_attempt: tu.attempt, ops: region.ops });
  assert.match(JSON.stringify(ou), /구역을 그 앞에서 닫았다/, JSON.stringify(ou).slice(0, 600));
  await api('/api/office/' + used.id + '/proposals/' + ou.proposal + '/apply', post({}));
  const after = await xmlOf(await file(used.id), 'word/document.xml');
  assert.equal((after.match(/<w:sectPr\b/g) || []).length, (before.match(/<w:sectPr\b/g) || []).length + 2, '넣은 구역 나누기 + 앞 글 구역 닫기');
  assert.match(after, /<w:type w:val="continuous"\/>/, '앞 글 구역 닫기는 이어서(새 쪽 아님)');
  keep('real-used.docx', await file(used.id));
});

/**
 * 실제 AI(Codex) 확인(2026-12-19)에서 나온 꼴 — 지정한 문서의 format(서버가 묶음 attachment 를 채움) · skill_assign 과 함께 낸 op 의 오류 번호 ·
 * 문서 설정 부품(settings.xml)이 없는 쓴 문서(GenOffice create_docx 의 꼴)에 applyTemplate
 */
test('Word 기관 서식 — 실제 AI 확인에서 나온 꼴: skill_assign·applyTemplate·format 한 호출 · 오류 op 번호 · 설정 없는 쓴 문서', async t => {
  const { api, upload, call, raw, texts, file, tmp } = await setup(t, 'liveai');
  const src = await upload('예시.docx', await makeRealisticExample(tmp));   // 문서 설정(홀짝 머리말·호환)이 있는 예시 — 실제 AI 확인과 같은 예시
  const sk = await api('/api/office/' + src.id + '/agency-learn', post({ definition: { op: 'skill_save', name: '실제 AI 확인 서식', styles: [{ name: '설명 본문', from: 'b4' }, { name: '절 제목', from: 'b1' }] } }));
  const used = path.join(tmp, 'used-nosettings.docx');
  const g = new GenofficeMcp({ cwd: tmp, roots: [tmp], home: path.join(tmp, '.g3') });
  try {
    await g.call('create_docx', { out: used, force: true, markdown: '# 기존 문서\n\n## 1. 개요\n\n기존 본문 글입니다.\n' });
    await g.call('docs_apply', { file: used, force: true, ops: [{ op: 'define_style', styleId: 'Mine', name: '기관 본문', basedOn: 'Normal', run: { fontSize: 13 } }, { op: 'applyStyle', target: { blockIndexes: [2] }, styleId: 'Mine' }] });
  } finally { await g.close(); }
  const usedBytes = fs.readFileSync(used);
  assert.equal(await xmlOf(usedBytes, 'word/settings.xml'), '', '시험 전제: 문서 설정 부품이 없다');
  const dest = await upload('설정 없는 쓴 문서.docx', usedBytes);
  const r = await api('/api/office/' + dest.id + '/requests', post({ text: '이 서식으로 바꿔 줘' }));
  const task = await call('task', { doc_id: dest.id, request_id: r.rid });
  const ids = { doc_id: dest.id, request_id: r.rid, expected_attempt: task.attempt };
  // 오류 op 번호는 AI 가 낸 차례(skill_assign 포함) — 예전에는 skill_assign 을 뺀 번호(ops[1])를 알렸다
  const bad = await raw('edit', { ...ids, dry_run: true, ops: [{ op: 'skill_assign', skill: sk.skill.id }, { op: 'applyTemplate' }, { op: 'format', at: 2, style: '없는 역할' }] });
  assert.ok(bad.isError);
  assert.match(bad.content[0].text, /ops\[2\] format/, bad.content[0].text);
  // 한 호출에 skill_assign · applyTemplate · format(역할 스타일) — 예전에는 서버가 채운 attachment 때문에 format 이 늘 거절됐다
  const out = await call('edit', { ...ids, ops: [{ op: 'skill_assign', skill: sk.skill.id }, { op: 'applyTemplate' }, { op: 'format', at: [1], style: '절 제목' }, { op: 'format', at: 2, style: '설명 본문' }] });
  assert.ok(out.proposal != null, JSON.stringify(out).slice(0, 400));
  assert.match(JSON.stringify(out), /조판 설정\([^)]*\)은 그대로 두었다/, '문서 설정이 없는 쓴 문서도 조판 설정 다름을 알린다');
  await api('/api/office/' + dest.id + '/proposals/' + out.proposal + '/apply', post({}));
  assert.match((await texts(dest.id)).join('\n'), /기존 본문 글입니다/);
  const bytes = await file(dest.id);
  const styles = await xmlOf(bytes, 'word/styles.xml');
  assert.match(styles, /w:name w:val="기관 본문_이전"/);
  const settings = await xmlOf(bytes, 'word/settings.xml');
  assert.match(settings, /<w:evenAndOddHeaders\/>/, '쪽 설정(홀짝 머리말)은 쓴 문서에도 들인다 — 설정 부품을 만들어서');
  assert.doesNotMatch(settings, /doNotExpandShiftReturn/, '조판 설정은 쓴 문서 것 그대로(들이지 않는다)');
  const rels = await xmlOf(bytes, 'word/_rels/document.xml.rels'); const ct = await xmlOf(bytes, '[Content_Types].xml');
  assert.match(rels, /relationships\/settings"/); assert.match(ct, /wordprocessingml\.settings\+xml/);
  keep('liveai-used-nosettings.docx', bytes);
});

/**
 * [2026-12-19 2차] 구역(쪽 구간)마다 다른 머리말·꼬리말·쪽 번호 시작 — 사용자 지시 '이런 구간은 영역으로 나눠 다룬다'(HWPX engine/agency/page-codes.js 와 같은 뜻).
 * 합성 3구역 예시: 1 표지(세로·머리말 A·첫 쪽 머리말·짝수 쪽 머리말·쪽 번호 꼴 lowerRoman) · 2 가로(머리말 참조 없음 = A 를 이음·쪽 번호 1부터) · 3 끝(세로·이음)
 */
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
async function sectDocx(body, stories = {}, settings = '') {
  const z = new JSZip();
  const names = Object.keys(stories);
  z.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>${names.map((h) => `<Override PartName="/word/${h}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${h.startsWith('footer') ? 'footer' : 'header'}+xml"/>`).join('')}${settings ? '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' : ''}</Types>`);
  z.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`);
  z.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((h) => `<Relationship Id="r_${h}" Type="${R_NS}/${h.startsWith('footer') ? 'footer' : 'header'}" Target="${h}.xml"/>`).join('')}${settings ? `<Relationship Id="r_set" Type="${R_NS}/settings" Target="settings.xml"/>` : ''}</Relationships>`);
  for (const [h, t] of Object.entries(stories)) z.file(`word/${h}.xml`, `<?xml version="1.0" encoding="UTF-8"?><w:${h.startsWith('footer') ? 'ftr' : 'hdr'} xmlns:w="${W_NS}"><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:${h.startsWith('footer') ? 'ftr' : 'hdr'}>`);
  if (settings) z.file('word/settings.xml', `<?xml version="1.0" encoding="UTF-8"?><w:settings xmlns:w="${W_NS}">${settings}</w:settings>`);
  z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${body}</w:body></w:document>`);
  return z.generateAsync({ type: 'nodebuffer' });
}
const P = (t, sect = '') => `<w:p>${sect ? `<w:pPr>${sect}</w:pPr>` : ''}<w:r><w:t>${t}</w:t></w:r></w:p>`;
const ref = (kind, type, id) => `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
const PORT = '<w:pgSz w:w="11906" w:h="16838"/>', LAND = '<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/>';
async function threeSectionExample() {
  return sectDocx(
    P('표지', `<w:sectPr>${ref('header', 'default', 'r_header1')}${ref('header', 'first', 'r_header2')}${ref('header', 'even', 'r_header3')}${PORT}<w:pgNumType w:fmt="lowerRoman"/><w:titlePg/></w:sectPr>`)
    + P('가로 본문') + P('가로 끝', `<w:sectPr><w:type w:val="nextPage"/>${LAND}<w:pgNumType w:start="1"/></w:sectPr>`)
    + P('마지막') + `<w:sectPr>${PORT}</w:sectPr>`,
    { header1: '예시 머리말 A', header2: '예시 첫 쪽 머리말', header3: '예시 짝수 쪽 머리말' }, '<w:evenAndOddHeaders/>');
}
const sectsOf = (xml) => [...xml.matchAll(/<w:sectPr\b(?:[^>]*\/>|[\s\S]*?<\/w:sectPr>)/g)].map((m) => m[0]);
const storyOf = async (z, xml, sect, type = 'default') => {
  const rid = new RegExp(`headerReference w:type="${type}" r:id="([^"]+)"`).exec(sect)?.[1]; if (!rid) return null;
  const rels = await z.file('word/_rels/document.xml.rels').async('string');
  const target = new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${rid}"`).exec(rels); const t = target?.[1] || target?.[2];
  return t ? (await z.file('word/' + t).async('string')).replace(/<[^>]+>/g, '') : '(관계 없음)';
};
test('Word 기관 서식 — 구역마다 다른 머리말·쪽 번호: applyTemplate 이 다른 구역을 덮지 않음 · 빈 문서 첫 내용의 유효한 머리말 · 틀의 구역 칸', async () => {
  const agency = await import('../docx-agency.mjs');
  const { applyDocxTemplate, insertDocxRange, openDocx, saveDocx, DocxImporter, docxExampleBlocks, docxFrame } = agency;
  const exBytes = await threeSectionExample();
  const run = async (targetBytes, steps) => {
    const target = await openDocx(targetBytes); const source = await openDocx(exBytes); const imp = new DocxImporter(target, source, {});
    const got = [];
    for (const s of steps) got.push(s.op === 'applyTemplate' ? await applyDocxTemplate({ source, target, importer: imp, styles: false }) : await insertDocxRange({ source, target, importer: imp, ...s }));
    const bytes = await saveDocx(target); const z = await JSZip.loadAsync(bytes); const xml = await z.file('word/document.xml').async('string');
    return { z, xml, sects: sectsOf(xml), got, bytes };
  };
  // ① 여러 구역이 있는 쓴 문서에 applyTemplate — 가로 구역(쪽 번호 5부터·제 머리말)은 그대로, 끝 구역만 예시 끝 구역으로
  const used = await sectDocx(P('대상 가로', `<w:sectPr>${ref('header', 'default', 'r_header1')}<w:type w:val="nextPage"/>${LAND}<w:pgNumType w:start="5"/></w:sectPr>`) + P('대상 부록', `<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="500" w:right="500" w:bottom="500" w:left="500" w:header="300" w:footer="300" w:gutter="0"/><w:pgNumType w:start="3"/></w:sectPr>`) + P('대상 세로') + `<w:sectPr>${ref('header', 'default', 'r_header2')}${PORT}</w:sectPr>`, { header1: '대상 가로 머리말', header2: '대상 세로 머리말' });
  const a = await run(used, [{ op: 'applyTemplate' }]);
  assert.equal(a.sects.length, 3); keep('sect-used-apply.docx', a.bytes);
  assert.match(a.sects[0], /orient="landscape"/, '문서가 원래 가진 가로 구역은 가로 그대로(예전: 예시 끝 구역으로 세로)');
  assert.match(a.sects[0], /pgNumType w:start="5"/, '그 구역의 쪽 번호 시작 그대로');
  assert.equal(await storyOf(a.z, a.xml, a.sects[0]), '대상 가로 머리말', '그 구역의 머리말 그대로');
  assert.match(a.sects[1], /pgNumType w:start="3"/, '끝 구역과 용지가 같은 중간 구역: 쪽 번호 새로 시작은 그 구역 것(예시 끝 구역의 쪽 번호 꼴로 지우지 않는다)');
  assert.doesNotMatch(a.sects[1], /w:top="500"/, '그 구역의 여백은 예시 끝 구역 것으로');
  assert.equal(await storyOf(a.z, a.xml, a.sects[2]), '예시 머리말 A', '끝 구역 = 예시 끝 구역의 유효한 머리말(예시 끝 구역은 참조 없이 A 를 잇는다 — 예전에는 옮기지 않았다)');
  assert.match(JSON.stringify(a.got[0].notes), /구역 1\(가로[^)]*\): 끝 구역과 용지가 달라/);
  // ② 빈 문서에 예시 범위(가로 구역 포함)를 넣은 뒤 applyTemplate — 넣은 가로 구역은 예시 구역 그대로(예전: 세로·쪽 번호 꼴이 예시 끝 구역 것으로)
  const blank = await sectDocx(`<w:p/><w:sectPr>${PORT}</w:sectPr>`);
  const b = await run(blank, [{ from: 'b0', to: 'b2' }, { op: 'applyTemplate' }]);
  keep('sect-insert-then-apply.docx', b.bytes);
  const land = b.sects.find((s) => /orient="landscape"/.test(s));
  assert.ok(land, '넣은 가로 구역이 남는다: ' + b.sects.join(' | '));
  assert.match(land, /pgNumType w:start="1"/);
  assert.match(JSON.stringify(b.got[1].notes), /예시에서 넣은 구역 2개는 그 예시 구역의 용지·머리말 그대로/);
  // ③ 빈 문서의 첫 내용으로 뒤 구역(가로 — 머리말을 앞 구역에서 잇는 꼴)만 넣으면 그 자리에 유효한 머리말이 선다 · 끄기 · 쓴 문서에는 세우지 않는다
  const c = await run(blank, [{ op: 'applyTemplate' }, { from: 'b1', to: 'b2' }]);
  keep('sect-blank-tail.docx', c.bytes);
  const cl = c.sects.find((s) => /orient="landscape"/.test(s));
  assert.equal(await storyOf(c.z, c.xml, cl), '예시 머리말 A', '넣은 첫 구역에 유효한 머리말 A(예전: 머리말 없음)');
  assert.equal(await storyOf(c.z, c.xml, cl, 'first'), '예시 첫 쪽 머리말');
  assert.match(JSON.stringify(c.got[1].notes), /유효한 예시 머리말·꼬리말 3개/);
  const off = await run(blank, [{ op: 'applyTemplate' }, { from: 'b1', to: 'b2', pageSetup: false }]);
  assert.doesNotMatch(off.sects.find((s) => /orient="landscape"/.test(s)), /headerReference/, 'page_setup:false 면 세우지 않는다');
  const wrote = await sectDocx(P('쓴 글') + `<w:sectPr>${ref('header', 'default', 'r_header1')}${PORT}</w:sectPr>`, { header1: '쓴 문서 머리말' });
  const w = await run(wrote, [{ from: 'b1', to: 'b2' }]);
  assert.doesNotMatch(w.sects.find((s) => /orient="landscape"/.test(s)), /headerReference/, '쓴 문서에 빌려 넣으면 예시 머리말을 세우지 않는다(문서 앞 구역 것을 잇는다)');
  // ④ 틀의 구역 칸 — 쪽 번호 시작·꼴 · 첫 쪽·짝수 쪽 머리말 · 앞 구역에서 잇는 머리말 · 구역 시작 종류 풀이 · 영역의 구역
  const ex = await docxExampleBlocks(exBytes);
  const fr = docxFrame(ex, [{ from: 'b0', name: '표지' }, { from: 'b1', name: '가로 본문' }, { from: 'b3', name: '끝' }]);
  assert.equal(fr.sections.length, 3);
  assert.deepEqual(fr.sections[0].first_page, { header: '예시 첫 쪽 머리말', footer: '(빈 꼬리말)' });
  assert.equal(fr.sections[0].even_pages.header, '예시 짝수 쪽 머리말');
  assert.equal(fr.sections[0].page_number_format, 'lowerRoman');
  assert.equal(fr.sections[1].page_number_start, 1);
  assert.equal(fr.sections[1].header, '(앞 구역 것) 예시 머리말 A');
  assert.equal(fr.sections[1].section_start, '새 쪽(nextPage)');
  assert.deepEqual(fr.regions.map((r) => r.section), [1, 2, 3], '영역 첫 블록이 든 구역');
});
