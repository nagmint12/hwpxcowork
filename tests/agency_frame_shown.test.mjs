// [hwpx-cowork] 2026-12-22 문서 틀의 수준·영역 번호 — 점검에서 재현한 결함 둘(artifacts/agency-review-20261222/REPORT.md 1-1·1-2). 합성 문서만 쓴다.
//  ① 빈칸만 든 문단은 빈 줄이다: 수준을 매기지 않고, 뒤 글의 수준을 바꾸지 않는다(예전: 그런 문단마다 뒤 글이 한 수준씩 깊어졌다)
//  ② 저장된 SKILL.md 의 '문서 틀' 줄은 AI 에게 보일 때 지금 틀(read view='frame')의 번호·수준으로 바뀐다 — 저장된 글·묶음은 그대로, 사람이 고친 줄은 손대지 않는다
//  ③ 임시 서버: 요청 지침 · read_skill_resource · read(view='attachment') · [확인·예시]의 문서 구조가 모두 같은 번호를 쓴다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { insertCode } from '../engine/codes.js';
import { buildFrame, frameLines, frameSummary, paragraphLevels, refreshFrameLines, hasFrameLines, FRAME_VERSION } from '../engine/agency/frame.js';
import { currentSkillText, resetFrameCache } from '../server/agency-frame.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const docOf = (lines) => { const doc = blank(); lines.forEach((t, i) => doc.insertParagraphAfter(0, i, t, { author: '시험' })); if (doc.changes().length) doc.acceptAll(); return loadDoc(saveDoc(doc)); };
const ROW = /^ {2}(\d+)\. (?:「(.*?)」|\(이름 없음\)) (s\d+\/p\d+)(?=~p\d|\s|$)/gmu;
const rowsOf = (text) => [...String(text).matchAll(ROW)].map((m) => `${m[1]} ${m[2] ?? '-'} ${m[3]}`);

test('① 빈칸만 든 문단은 수준이 없고 뒤 글의 수준을 바꾸지 않는다 · 옮기는 op 는 그대로', () => {
  const lines = ['1. 영역 제목', '○ 항목 가', '   - 세부 가', '  ', '○ 항목 나', ' ', '   - 세부 나', '    ', '○ 항목 다', '※ 항목 다의 주석', '   ', '   - 세부 다'];
  const doc = docOf(lines);
  const lv = paragraphLevels(doc);
  assert.deepEqual(lines.map((_, i) => lv.get(`s0/p${i + 1}`) ?? null), [0, 1, 2, null, 1, null, 2, null, 1, 2, null, 2], '빈칸 문단 넷을 지나도 ○ 는 1수준 · - 는 2수준');
  const frame = buildFrame(doc, { roles: [], regions: [{ from: 's0/p0', name: '머리' }, { from: 's0/p1', name: '본문' }] });
  const body = frame.regions[1];
  assert.equal(Math.max(...body.levels.map((l) => l.level)), 2); assert.ok(body.levels.every((l) => Number.isInteger(l.level)), '수준 없는 줄은 수준 목록에 없다');
  assert.equal(body.stats.blanks, 4, '빈칸만 든 문단 = 빈 줄'); assert.equal(body.stats.paragraphs, 8);
  assert.doesNotMatch(frameLines(frame).join('\n'), /null|undefined|NaN/);
  // 빈칸까지 예시 그대로 옮긴다(12-19 — 빈 줄로 바꿔 적지 않는다)
  const covered = (n) => body.ops.some((o) => o.op === 'insert_document' && Number(/p(\d+)$/.exec(o.from)[1]) <= n && n <= Number(/p(\d+)$/.exec(o.to || o.from)[1]));
  for (const n of [4, 6, 8, 11]) assert.ok(covered(n), `s0/p${n} 은 예시 범위 넣기 안`);
});

// ② 예시: 본문 세 묶음 + 붙임. 셋째 묶음부터 머리말이 바뀐다 — 지금 엔진은 거기서 영역을 가른다(번호가 하나씩 밀린다)
const LINES = ['□ 첫째 조치', ' ○ 첫째 조치의 실행 내용', '   ', '□ 둘째 조치', ' ○ 둘째 조치의 실행 내용', '   ', '□ 셋째 조치', ' ○ 셋째 조치의 실행 내용', '□ 붙임 자료', ' ○ 붙임 자료의 목록'];
const SPEC = [{ from: 's0/p0', name: '조치', note: '조치마다 □ 하나', repeat: true }, { from: 's0/p9', name: '붙임', optional: true }];
function example() {
  const doc = docOf(LINES);
  insertCode(doc, 's0/p0', { kind: 'header', apply_to: 'BOTH', text: '머리 하나' });
  insertCode(doc, 's0/p7', { kind: 'header', apply_to: 'BOTH', text: '머리 둘' });
  return loadDoc(saveDoc(doc));
}
/** 12-19 앞에 저장한 꼴: 쪽 설정으로 가르지 않은 영역 둘 · page 칸 없음 · 판 1 · 부푼 수준 */
function oldFrame() {
  const f = buildFrame(docOf(LINES), { roles: [], regions: SPEC });
  assert.equal(f.regions.length, 2, '머리말이 바뀌지 않는 문서면 영역 둘');
  return { ...f, version: 1, regions: f.regions.map(({ page, ...r }) => ({ ...r, levels: r.levels.map((l) => (l.level > 1 ? { ...l, level: l.level + 3 } : l)) })) };
}
const HEAD = (n) => `- 문서 틀: 이 서식의 문서는 위에서 아래로 이어진 한 장의 긴 종이다 — 차례대로 자른 0수준 영역 ${n}개와 그 안의 수준별 역할(「」)은 예시에서 관찰한 것이다:`;
const mdOf = (frame, compact = false) => ['## 톤앤매너', '- 개조식으로 쓴다', '', '## 예시 자료(서버가 적음)', '- 묶음 안 예시', HEAD(frame.regions.length), ...frameLines(frame, { compact }), '- 용지·여백', '  · 구역 2'].join('\n');

test("② '문서 틀' 줄을 지금 틀의 번호·수준으로 — 절 밖의 글은 그대로 · 줄인 꼴은 줄인 꼴 · 사람이 고친 줄은 그대로", () => {
  const now = buildFrame(example(), { roles: [], regions: SPEC }); const old = oldFrame();
  assert.deepEqual(now.regions.map((r) => r.from), ['s0/p0', 's0/p7', 's0/p9'], '머리말이 바뀌는 s0/p7 에서 가른다');
  const saved = frameSummary(old).regions; const md = mdOf(old);
  assert.ok(hasFrameLines(md)); assert.equal(hasFrameLines('## 톤앤매너\n- 문서 틀을 본다'), false);
  const got = refreshFrameLines(md, now, saved);
  assert.deepEqual(rowsOf(got), now.regions.map((r) => `${r.n} ${r.named ? r.name : '-'} ${r.from}`), '번호·이름·자리가 지금 틀과 같다');
  assert.ok(rowsOf(md).some((x) => !rowsOf(got).includes(x)), '저장된 번호와 다른 자리가 있었다(시험지 확인)');
  assert.ok(got.includes(HEAD(now.regions.length)), '머리 줄은 영역 수만 바뀐다');
  assert.doesNotMatch(got, /[4-9]수준/, '부푼 수준이 남지 않는다');
  assert.match(got, /^## 톤앤매너\n- 개조식으로 쓴다\n\n## 예시 자료\(서버가 적음\)\n- 묶음 안 예시\n/); assert.match(got, /\n- 용지·여백\n {2}· 구역 2$/);
  assert.match(got, /「조치」 .*되풀이할 수 있음.* — 조치마다 □ 하나$/mu); assert.match(got, /「붙임」 .*해당 없으면 뺌/u);
  // 한도 때문에 줄인 글(수준 요약 없음)은 줄인 꼴 그대로
  const short = refreshFrameLines(mdOf(old, true), now, saved);
  assert.deepEqual(rowsOf(short), rowsOf(got)); assert.doesNotMatch(short, /수준 「/);
  // 같은 틀이면 같은 글
  const same = mdOf(now); assert.equal(refreshFrameLines(same, now, frameSummary(now).regions), same);
  // 사람이 이름·note·줄을 고친 글은 손대지 않는다
  for (const edited of [md.replace('「조치」', '「조치 묶음」'), md.replace('조치마다 □ 하나', '조치마다 □ 하나씩만'), md.replace(/\n {2}2\. .*/u, ''), md.replace(/( {2}2\. .*)/u, '$1 (꼭 넣는다)')]) {
    assert.notEqual(edited, md); assert.equal(refreshFrameLines(edited, now, saved), edited);
  }
  assert.equal(refreshFrameLines('- 문서 틀: 없음', now, []), '- 문서 틀: 없음');
});

async function oldBundle(ex, frame, { instructions = null } = {}) {
  const zip = new JSZip();
  zip.file('old/SKILL.md', `---\nname: 가상 조치 서식\ndescription: 시험\ntags: [기관 서식]\n---\n${instructions ?? mdOf(frame)}\n`);
  zip.file('old/agency/manifest.json', JSON.stringify({ kind: 'agency', v: 1, styles: [{ name: '가상 조치 1수준', from: 's0/p1', example: 1 }], frame: { ...frameSummary(frame), spec: SPEC } }));
  zip.file('old/agency/frame.json', JSON.stringify(frame));
  zip.file('old/agency/example.hwpx', saveDoc(ex));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

test('② currentSkillText: 지금 판으로 저장된 틀은 예시를 열지 않는다 · 읽지 못하는 묶음은 받은 글 그대로 · 두 번째부터는 기억', async () => {
  const ex = example(); const old = oldFrame(); const now = buildFrame(ex, { roles: [{ name: '가상 조치 1수준', blank: false }], regions: SPEC });
  const service = (counter) => ({ masters: null, _engine: (f) => f(), _skillDoc: () => { counter.n++; return ex; } });
  resetFrameCache();
  const a = { n: 0 }; const cur = mdOf(now); const curBytes = await oldBundle(ex, now);
  assert.equal(now.version, FRAME_VERSION); assert.equal(currentSkillText(service(a), cur, { bytes: curBytes }), cur); assert.equal(a.n, 0, '예시를 열지 않는다');
  const b = { n: 0 }; const bytes = await oldBundle(ex, old); let reads = 0; const lazy = () => { reads++; return bytes; };
  const text = mdOf(old); const got = currentSkillText(service(b), text, { sha: 'x'.repeat(64), bytes: lazy });
  assert.notEqual(got, text); assert.ok(b.n > 0); const opened = b.n;
  assert.equal(currentSkillText(service(b), text, { sha: 'x'.repeat(64), bytes: lazy }), got); assert.equal(b.n, opened, '기억한 글'); assert.equal(reads, 1, '묶음도 다시 읽지 않는다');
  assert.equal(currentSkillText(service({ n: 0 }), text, { bytes: Buffer.from('묶음이 아님') }), text);
  assert.equal(currentSkillText(service({ n: 0 }), text, { sha: 'y'.repeat(64), bytes: () => { throw new Error('파일 없음'); } }), text);
  assert.equal(currentSkillText(service({ n: 0 }), '지침', { bytes: lazy }), '지침'); assert.equal(reads, 1, '틀 줄이 없는 글은 묶음을 읽지 않는다');
  resetFrameCache();
});

test('③ 임시 서버: 예전에 저장한 skill — 지침·SKILL.md·첨부 글·문서 구조의 영역 번호가 read(view=frame) 과 같고 저장된 글은 그대로', { timeout: 240000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  let m = null;
  try {
    const A = srv.api('a'); const ex = example(); const old = oldFrame();
    const bytes = await oldBundle(ex, old);
    const imported = await A('/api/chat/skills/import', { method: 'POST', body: bytes, headers: { 'x-file-name': 'old.skill' } });
    const sid = imported.id; const stored = (await A(`/api/chat/skills/${sid}`)).instructions;
    assert.deepEqual(rowsOf(stored), ['1 조치 s0/p0', '2 붙임 s0/p9'], '들인 skill 의 지침은 저장된 번호');
    const doc = await A('/api/library/docs', { method: 'POST', body: { title: '틀 번호', space: 'private' } });
    await A(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { sid } });
    const rq = await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '「가상 조치 서식」 서식으로 새 보고서를 써 줘', target: { scope: 'document' }, route: 'queue' } });
    m = await connectV3(srv, 'a', { agent: '시험', session: 'frameShown1' });
    const brief = await m.task(doc.id, rq.request.rid);
    const outline = await m.read(doc.id, { view: 'frame' });
    const want = outline.regions.map((r) => `${r.n} ${r.from}`);
    assert.deepEqual(want, ['1 s0/p0', '2 s0/p7', '3 s0/p9'], '지금 엔진은 머리말이 바뀌는 자리에서 영역을 가른다');
    const short = (t) => rowsOf(t).map((x) => x.replace(/^(\d+) .* (s\d+\/p\d+)$/u, '$1 $2'));
    assert.deepEqual(short(brief.chat.instructions), want, '요청 지침');
    assert.match(brief.chat.instructions, new RegExp(`0수준 영역 ${want.length}개`));
    const aid = (await m.read(doc.id, { view: 'attachments' })).find?.((a) => /\.skill$/.test(a.name))?.aid ?? (await A(`/api/docs/${doc.id}/attachments`)).find((a) => /\.skill$/.test(a.name)).aid;
    const res = await m.call('read_skill_resource', { doc_id: doc.id, attachment_id: aid });
    assert.deepEqual(short(res.text), want, 'read_skill_resource 의 SKILL.md');
    const att = await m.read(doc.id, { view: 'attachment', id: aid });
    assert.deepEqual(short(typeof att === 'string' ? att : att.text), want, "read(view='attachment')");
    const info = await A(`/api/chat/skills/${sid}/agency`);
    assert.deepEqual(info.regions.map((r) => `${r.n} ${r.from}`), want, '[확인·예시] 문서 구조');
    assert.ok(info.regions.flatMap((r) => r.levels).every((l) => l.level <= 3));
    // 저장된 글·내보낸 묶음은 그대로
    assert.equal((await A(`/api/chat/skills/${sid}`)).instructions, stored);
    const exported = await JSZip.loadAsync(Buffer.from(await (await fetch(`${srv.base}/api/chat/skills/${sid}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer()));
    const md = await exported.file(Object.keys(exported.files).find((n) => n.endsWith('SKILL.md'))).async('string');
    assert.deepEqual(rowsOf(md), ['1 조치 s0/p0', '2 붙임 s0/p9']);
  } finally { if (m) await m.close(); await srv.stop(); }
});
