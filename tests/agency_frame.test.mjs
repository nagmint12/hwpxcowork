// 문서 틀(2026-12-13 — engine/agency/frame.js · server/agency-frame.js · engine/agency/xml-insert.js). 사용자 지시('기관 서식 프롬프트·skill 재설계'):
//   한/글 문서는 위에서 아래로 이어진 한 장의 긴 종이 — 0수준 영역으로 자르고 영역 안은 1·2·3 수준. skill 은 그 틀과, 그대로 내고 모두 반영하면 예시가 다시 지어지는
//   예시 답변(edit ops)을 담는다. 쓰는 AI 는 그 ops 에서 시작해 글만 바꾼다.
// 모의 AI 는 이 흐름을 못 하므로 'AI 가 낼 op' 를 시험이 MCP v3 로 대신 낸다. 임시 서버(빈 포트·임시 data)만 쓴다.
//  ① 엔진: 영역 나누기(서버가 고른 곳·AI 가 준 곳) · 수준 · ops 꼴 · 틀린 영역 주소의 오류 자리
//  ② 서버: skill_save {frame} → 묶음 agency/frame.json · manifest.frame · SKILL.md '문서 틀' 줄 · 영수증 → 빈 새 문서에 지정 → 요청 내용 frame(짧은 틀은 예시 답변째)
//     → read(view='frame') 의 ops 를 그대로 내고 모두 반영 = 예시와 같은 문단 차례·글·개체(되살리기)
//  ③ XML 원문 길: read(view='frame', detail:true) 의 xml 을 그대로 → 같은 결과 · 글을 고친 xml · 없는 번호는 오류(BAD_XML)
//  ④ 같은 호출의 글 넣기와 예시 범위 넣기는 낸 차례대로 놓인다(op 하나 = 제안 하나)
//  ⑤ dry_run 으로 한 번에(2026-12-14 — 실제 AI 검증에서 드러난 틈): 스타일 들이기(apply_now)는 dry_run 에서도 먼저 반영돼 글 넣기가 거절되지 않는다 · 되풀이하면 다시 들이지 않는다
//  ⑥ 수준: 주석(※·*)은 바로 앞 글의 아래 수준이고 1수준이 되지 않는다 · 학습 초안의 역할 이름 = 틀의 수준
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import { buildFrame, frameLines, frameDraft, frameOpsFor, paragraphLevels } from '../engine/agency/frame.js';
import { checkInsertXml } from '../engine/agency/xml-insert.js';
import { Section } from '../engine/section.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { AGENCY_BUILTIN_SKILLS, AGENCY_VIEW_LINE } from '../server/chat-skills.js';
import { skillGuide } from '../server/agency-skill.js';

setAgencySkill(true);

/** 보이는 본문 문단의 [글, 개체] 차례(메모만 든 빈 문단은 뺀다 — 요청의 작업 기록 메모 문단) */
function bodyRows(doc) {
  const out = [];
  for (const sec of doc.sections) for (const p of sec.bodyParas) {
    if (!Section.visibleParagraph(p)) continue;
    const text = Section.text(p, 'final');
    const objs = p.anchors.filter((a) => Section.isObject(a) && Section.visibleObject(a)).map((a) => a.name).join(',');
    const memo = p.anchors.some((a) => a.inner === 'hp:fieldBegin');
    if (memo && !text.trim() && !objs) continue;
    const nested = []; const walk = (q) => { for (const c of q.children || []) { if (!Section.visibleParagraph(c)) continue; nested.push(Section.text(c, 'final')); walk(c); } }; walk(p);
    out.push({ text, objs, nested: nested.join('|') });
  }
  return out;
}

test('엔진: 영역은 문서를 빠짐없이 차례대로 나눈다 · 수준 · ops 꼴 · AI 가 준 영역 · 틀린 주소의 오류 자리', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const auto = buildFrame(doc, { roles: [] });
  assert.ok(auto.regions.length >= 2, '서버가 영역을 둘 이상으로 나눈다');
  // 빠짐없이·차례대로: 영역의 from 은 앞 영역의 to 바로 다음 문단
  const refs = doc.sections.flatMap((s) => s.bodyParas.filter((p) => Section.visibleParagraph(p)).map((p) => p.ref));
  assert.equal(auto.regions[0].from, refs[0]);
  assert.equal(auto.regions.at(-1).to, refs.at(-1));
  for (let i = 1; i < auto.regions.length; i++) assert.equal(refs.indexOf(auto.regions[i].from), refs.indexOf(auto.regions[i - 1].to) + 1, `영역 ${i + 1} 이 앞 영역에 이어진다`);
  // 구역 첫 문단은 예시 XML 을 옮기는 op + new_section(쪽 설정이 함께 든다)
  const first = auto.regions[0].ops[0];
  assert.equal(first.op, 'insert_document'); assert.equal(first.new_section, true); assert.equal(first.resource, 'agency/example.hwpx');
  // 역할이 없으면 글 문단도 예시 문단을 옮기는 op(스타일 없이 넣은 문단은 앞 문단 모양을 이어받는다) — 알림에 그 수
  assert.ok(auto.regions.every((r) => r.ops.every((o) => o.op === 'insert_document' || o.paragraphs.every((p) => p.text === '' || p.style))), '스타일 없는 글 insert 가 없다');
  assert.match(auto.notes.join(' '), /역할 스타일이 없는 글 문단 \d+개/);
  // 수준: 영역의 첫 내용이 0수준, 빈 줄에는 수준이 없다
  for (const r of auto.regions) assert.equal(r.levels[0].level, 0);
  // AI 가 준 영역(이름·표지) — 서버가 붙인 이름(예시 글)은 SKILL.md 줄에 싣지 않는다
  const given = buildFrame(doc, { roles: [], regions: [{ from: refs[0], name: '머리', note: '기관 이름과 제목' }, { from: 's0/p6', name: '본문 묶음', varies: true }, { from: 's0/p11', name: '맺음', optional: true }] });
  assert.deepEqual(given.regions.map((r) => r.name), ['머리', '본문 묶음', '맺음']);
  assert.equal(given.regions[1].varies, true); assert.equal(given.regions[2].optional, true);
  const lines = frameLines(given).join('\n');
  assert.match(lines, /「본문 묶음」 s0\/p6~p10 \[주제에 따라 이름·수가 바뀜\]/); assert.match(lines, /\[해당 없으면 뺌\]/); assert.match(lines, /기관 이름과 제목/);
  assert.match(frameLines(auto).join('\n'), /\(이름 없음\)/); assert.doesNotMatch(frameLines(auto).join('\n'), /가상기관/);
  // 오류: 표 칸 주소·거꾸로 된 차례는 자리와 함께
  assert.throws(() => buildFrame(doc, { regions: [{ from: 's0/p99', name: '없음' }] }), (e) => e.code === 'FRAME' && /frame\.regions\[0\]/.test(e.message) && /s0\/p0~p\d+/.test(e.message));
  assert.throws(() => buildFrame(doc, { regions: [{ from: 's0/p6', name: '뒤' }, { from: 's0/p2', name: '앞' }] }), (e) => e.code === 'FRAME' && /frame\.regions\[1\]/.test(e.message));
  // 초안: 자를 곳과 까닭
  const draft = frameDraft(doc);
  assert.ok(draft.regions.length >= 2 && draft.regions.every((r) => r.from && r.why));
  // 넣을 자리·첨부 id 채우기
  const ops = frameOpsFor(auto.regions[0].ops, { attachmentId: 'a7', after: 's0/p9' });
  assert.ok(ops.every((o) => o.after === 's0/p9') && ops.filter((o) => o.op === 'insert_document').every((o) => o.attachment_id === 'a7'));
});

test('수준: 주석(※·*)은 바로 앞 글의 아래 수준(2수준 이상)이고 겹침을 바꾸지 않는다 · 초안의 역할 이름은 틀의 수준', async () => {
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const lines = ['1. 영역 제목', '※ 제목 바로 아래 주석', '○ 항목 가', '※ 항목의 주석', '* 이어진 주석', '○ 항목 나', '   - 세부 항목', '※ 세부 항목의 주석'];
  lines.forEach((t, i) => doc.insertParagraphAfter(0, i, t, { author: '시험' }));
  doc.acceptAll();
  const lv = paragraphLevels(doc);
  const got = lines.map((_, i) => lv.get(`s0/p${i + 1}`));
  //            제목 주석 ○ 주석 주석 ○  -  주석
  assert.deepEqual(got, [0, 2, 1, 2, 2, 1, 2, 3], '주석은 1수준이 되지 않고, 주석 뒤의 ○ 는 앞 ○ 와 같은 수준으로 돌아온다');
  // 가상 기관 A: □ 제목 = 0수준(영역의 제목) → ○ 1수준 → - 2수준 — 틀의 수준과 초안의 역할 이름이 같다
  const a = loadDoc(makeAgency('A').bytes);
  const frame = buildFrame(a, { roles: [] });
  assert.ok(frame.regions.some((r) => r.levels.some((l) => l.level === 0 && l.mark === '□')), '□ 줄이 영역의 0수준');
});

test('수준: 영역이 본문 □ 로 시작하고 같은 꼴의 □ 가 되풀이되면 첫 □ 도 1수준(둘째 □ 가 ○ 와 같은 수준이 되지 않는다)', async () => {
  // [hwpx-cowork] 2026-12-14 보도자료 영역 '주요 내용'(첫 문단이 □) — 예전에는 첫 □ 0수준 · 둘째 □ 부터 1수준(첫 □ 아래 ○ 와 같음)
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const lines = ['□ 첫째 조치', ' ○ 첫째 조치의 실행', '   - 실행의 세부', '□ 둘째 조치', ' ○ 둘째 조치의 실행', '※ 둘째 조치의 주석', '□ 셋째 조치'];
  lines.forEach((t, i) => doc.insertParagraphAfter(0, i, t, { author: '시험' }));
  doc.acceptAll();
  const frame = buildFrame(doc, { roles: [], regions: [{ from: 's0/p0', name: '머리' }, { from: 's0/p1', name: '주요 내용' }] });
  const body = frame.regions[1];
  assert.deepEqual(body.flow.map((f) => [f.level, f.n]), [[1, 1], [2, 1], [3, 1], [1, 1], [2, 1], [3, 1], [1, 1]], '□ 1 · ○ 2 · - 3 · 주석 3 · □ 1');
  assert.ok(!body.levels.some((l) => l.level === 0), '머리가 없는 영역 — 0수준 없음');
  // 영역에 한 번 나오는 첫 글(제목)이 0수준인 것은 위 '주석' 시험(1. 영역 제목 = 0)과 가상 기관 A(□ 제목 = 0)가 본다
});

test('안내 글: /서식학습 과 skill:learn 은 같은 관점으로 시작하고 frame 을 알린다 · skill:write 는 예시 답변에서 시작한다', () => {
  const learn = AGENCY_BUILTIN_SKILLS.find((k) => k.id === 'b:agency-learn').instructions;
  assert.ok(learn.startsWith(`- ${AGENCY_VIEW_LINE}`));
  for (const re of [/위에서 아래로 이어진 한 장의 긴 종이/, /0수준 영역/, /수준은 숫자로만 부른다/, /frame:\{regions:\[\{from, name, note\?, optional\?, varies\?, repeat\?\}\]\}/, /예시 답변/, /varies/, /optional/]) assert.match(learn, re);
  const guide = skillGuide('skill:learn');
  assert.ok(guide.includes(AGENCY_VIEW_LINE)); assert.match(guide, /frame:\{regions:\[\{from:'s0\/p0', name:'표지'/);
  const write = skillGuide('skill:write');
  for (const re of [/read\(view='frame'\) = 0수준 영역 차례/, /글만 새 내용으로 바꿔 낸다/, /optional 영역은 새 문서에 그 내용이 없으면 통째로 빼고/, /메모·핵심 문구·개요만 쓴 문서/]) assert.match(write, re);
  assert.match(skillGuide('skill:convert'), /문서에 없는 영역\(표지·차례·고정 상자처럼 예시에 늘 있는 것\)/);
});

test('임시 서버: skill_save {frame} → 묶음·SKILL.md·영수증 → 요청 내용 frame → 예시 답변을 그대로 내면 예시가 다시 지어진다 · XML 원문 길 · 낸 차례', { timeout: 300000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const clients = [];
  try {
    const A = srv.api('a');
    const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    const m = await connectV3(srv, 'a', { agent: '시험', session: 'frameTest1' }); clients.push(m);
    // ① 학습 — 초안에 frame 후보가 실린다
    const draft = await m.read(ex.id, { view: 'skill_draft' });
    assert.ok(draft.skill_save?.frame?.regions?.length >= 2, '초안 인자에 frame.regions');
    assert.ok(draft.candidates.frame.every((r) => r.from && r.why), '후보마다 자른 까닭');
    assert.match(draft.next, /frame\.regions/);
    const regions = [{ from: 's0/p0', name: '머리 상자', note: '기관 이름·제목 상자' }, { from: 's0/p2', name: '본문 묶음', varies: true, repeat: true, note: '□ 제목 아래 ○ · - · ※' }, { from: 's0/p11', name: '향후 계획과 표', optional: true }];
    const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A 틀', instructions: '## 톤앤매너\n- 개조식', frame: { regions },
      styles: [{ name: '가상A 틀 1수준', from: 's0/p2' }, { name: '가상A 틀 2수준', from: 's0/p3' }, { name: '가상A 틀 3수준', from: 's0/p4' }, { name: '가상A 틀 참고', from: 's0/p5' }] }]);
    const rec = saved.skills[0];
    assert.equal(rec.saved, true, JSON.stringify(saved).slice(0, 600));
    assert.equal(rec.frame.regions, 3); assert.deepEqual(rec.frame.names, ['1 머리 상자', '2 본문 묶음', '3 향후 계획과 표']); assert.equal(rec.frame.auto, undefined);
    const sid = rec.skill.id;
    const skill = await A(`/api/chat/skills/${sid}`);
    assert.match(skill.instructions, /- 문서 틀: 이 서식의 문서는 위에서 아래로 이어진 한 장의 긴 종이다 — 차례대로 자른 0수준 영역 3개/);
    // [hwpx-cowork] 2026-12-14 영역이 □ 로 시작하고 □ 가 영역 안에서 되풀이되면 첫 □ 도 1수준(예전 기대값 '0수준 「1수준」' 은 둘째 □ 를 ○ 와 같은 1수준에 둔 결함의 꼴)
    assert.match(skill.instructions, /2\. 「본문 묶음」 s0\/p2~p10 \[주제에 따라 이름·수가 바뀜 · 되풀이할 수 있음\] — 1수준 「1수준」×2 → 2수준 「2수준」×3 → 3수준 「3수준」×3 → 4수준 「참고」/);
    // 영역에 한 번 나오는 첫 □ 는 그 영역의 머리(0수준) 그대로
    assert.match(skill.instructions, /3\. 「향후 계획과 표」 s0\/p11~p13 \[해당 없으면 뺌\] — 0수준 「1수준」 → 1수준 「2수준」/);
    const bundle = await (await fetch(`${srv.base}/api/chat/skills/${sid}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer();
    const zip = await JSZip.loadAsync(Buffer.from(bundle));
    const frameFile = Object.keys(zip.files).find((n) => n.endsWith('agency/frame.json')); assert.ok(frameFile, '묶음에 agency/frame.json');
    const frame = JSON.parse(await zip.file(frameFile).async('string'));
    assert.equal(frame.regions.length, 3); assert.ok(frame.regions.every((r) => r.ops.length));
    const manifest = JSON.parse(await zip.file(Object.keys(zip.files).find((n) => n.endsWith('agency/manifest.json'))).async('string'));
    assert.deepEqual(manifest.frame.spec.map((r) => r.name), ['머리 상자', '본문 묶음', '향후 계획과 표']);
    assert.equal(manifest.frame.regions[1].ops, frame.regions[1].ops.length, 'manifest 에는 op 수만');
    const exampleInSkill = loadDoc(Buffer.from(await zip.file(Object.keys(zip.files).find((n) => n.endsWith('agency/example.hwpx'))).async('nodebuffer')));
    const want = bodyRows(exampleInSkill);

    // 틀린 영역 주소는 저장하지 않고 자리와 함께 알린다
    const bad = await m.raw('edit', { doc_id: ex.id, ops: [{ op: 'skill_save', name: '가상A 틀2', instructions: '## 톤앤매너\n- 개조식', frame: { regions: [{ from: 's0/p77', name: '없는 곳' }] }, styles: [{ name: '가상A 틀2 1수준', from: 's0/p2' }] }] });
    assert.match(JSON.stringify(bad), /frame\.regions\[0\]/);

    // ② 빈 새 문서 + 지정 → 요청 내용의 frame(짧은 틀 = 예시 답변째)
    const replay = async (name, how) => {
      const doc = await A('/api/library/docs', { method: 'POST', body: { title: name, space: 'private' } });
      await A(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { sid } });
      const rq = await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '「가상A 틀」 서식으로 다른 주제의 보고서를 써 줘', target: { scope: 'document' }, route: 'queue' } });
      const rid = rq.request.rid;
      const brief = await m.task(doc.id, rid);
      const ops = await how(doc.id, brief);
      const out = await m.edit(doc.id, ops, { rid, attempt: brief.attempt, done: '예시 답변을 그대로 냈습니다.' });
      assert.equal(out.failed, undefined, JSON.stringify(out.failed));
      for (const p of (await A(`/api/docs/${doc.id}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await A(`/api/docs/${doc.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
      const bytes = Buffer.from(await (await fetch(`${srv.base}/api/docs/${doc.id}/file?kind=working`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
      return { brief, out, rows: bodyRows(loadDoc(bytes)), docId: doc.id };
    };
    let outline;
    const a = await replay('틀 되살리기', async (docId, brief) => {
      assert.equal(brief.format, '기관 서식 「가상A 틀」');
      assert.equal(brief.frame.regions, 3); assert.ok(Array.isArray(brief.frame.answer), '짧은 틀은 예시 답변을 요청 내용에 그대로');
      assert.match(brief.todo, /이 서식에는 문서 틀이 있다/);
      outline = await m.read(docId, { view: 'frame' });
      assert.equal(outline.regions.length, 3); assert.equal(outline.regions[1].varies, true); assert.equal(outline.setup.ops[0].op, 'styles');
      const all = await m.read(docId, { view: 'frame', id: 'all' });
      assert.deepEqual(all.ops, brief.frame.answer.flatMap((r) => r.ops), '보기와 요청 내용의 예시 답변이 같다');
      assert.ok(all.ops.every((o) => o.after === 's0/p0'), '빈 새 문서의 넣을 자리');
      const one = await m.read(docId, { view: 'frame', id: '2' });
      assert.equal(one.regions[0].name, '본문 묶음'); assert.ok(one.regions[0].flow.length); assert.match(one.next, /id='3'/);
      return [...outline.setup.ops, ...all.ops];
    });
    assert.deepEqual(a.rows, want, '그대로 내고 모두 반영하면 예시와 같은 문단 차례·글·개체');
    assert.ok((a.out.notes || []).some((n) => /^ops\[0\] 의 스타일 들이기\(apply_now[^)]*\)를 먼저 반영했다/.test(String(n))), '들이기 + 그 스타일로 쓰는 글을 한 호출에 — 들이기를 먼저 반영');

    // ③ XML 원문 길 — detail:true 의 xml 을 그대로
    let xmlOps;
    const b = await replay('틀 되살리기 XML', async (docId) => {
      const all = await m.read(docId, { view: 'frame', id: 'all', detail: true });
      xmlOps = all.ops.filter((o) => o.op === 'insert_document');
      assert.ok(xmlOps.length && xmlOps.every((o) => typeof o.xml === 'string' && o.xml.startsWith('<hp:p') && !o.fill && !o.to), 'XML 원문 꼴');
      assert.ok(all.xml_images?.some((x) => Object.values(x.images).every((p) => /^BinData\//.test(p))), '그림은 묶음 예시 안 경로');
      assert.match(all.how, /xml 은 예시 문단의 XML 원문이다/);
      return [...outline.setup.ops, ...all.ops];
    });
    assert.deepEqual(b.rows, want, 'XML 원문을 그대로 내도 같은 결과');
    // 글을 고친 XML · 없는 번호
    const c = await replay('틀 XML 고침', async (docId) => {
      const first = { ...xmlOps[0], xml: xmlOps[0].xml.replace('가상기관 A 주간 업무 보고', '새 기관 월간 보고') };
      return [...outline.setup.ops, first];
    });
    assert.ok(c.rows.some((r) => r.nested.includes('새 기관 월간 보고')) && !c.rows.some((r) => r.nested.includes('가상기관 A 주간')), '고친 글이 들어간다');
    const exDoc = exampleInSkill;
    assert.throws(() => checkInsertXml(exDoc, '<hp:p id="0" paraPrIDRef="99999" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>글</hp:t></hp:run></hp:p>'), (e) => e.code === 'BAD_XML' && /paraPrIDRef 99999/.test(e.message));
    assert.throws(() => checkInsertXml(exDoc, '<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>글</hp:run></hp:p>'), (e) => e.code === 'BAD_XML' && /닫는 태그가 맞지 않습니다/.test(e.message));
    assert.throws(() => checkInsertXml(exDoc, '<hp:tbl></hp:tbl>'), (e) => e.code === 'BAD_XML' && /맨 바깥 요소는 <hp:p>/.test(e.message));

    // ④ 같은 호출의 글 넣기와 예시 범위 넣기는 낸 차례대로(op 하나 = 제안 하나)
    const d = await replay('낸 차례', async (docId) => {
      const all = await m.read(docId, { view: 'frame', id: 'all' });
      const box = all.ops.find((o) => o.op === 'insert_document');
      const one = (text) => ({ op: 'insert', after: 's0/p0', paragraphs: [{ text }] });
      return [...outline.setup.ops, one('첫째 글'), { ...box, new_section: undefined }, one('둘째 글'), { ...box, new_section: undefined }, one('셋째 글')].map((o) => JSON.parse(JSON.stringify(o)));
    });
    const seq = d.rows.map((r) => (r.objs ? '[표]' : r.text)).filter((t) => t === '[표]' || /째 글$/.test(t));
    assert.deepEqual(seq, ['첫째 글', '[표]', '둘째 글', '[표]', '셋째 글']);
    assert.ok(d.out.saved.filter((x) => x.result).length === 2, '예시 범위 넣기는 저마다 제안 하나');

    // ⑤ dry_run 으로 한 번에: 들이기(apply_now)는 dry_run 에서도 먼저 반영 → 글 넣기가 '스타일이 문서에 없습니다'로 거절되지 않는다. 본문은 그대로, 되풀이하면 다시 들이지 않는다
    {
      const doc = await A('/api/library/docs', { method: 'POST', body: { title: '틀 dry_run', space: 'private' } });
      await A(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { sid } });
      const rq = await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '「가상A 틀」 서식으로 다른 주제의 보고서를 써 줘', target: { scope: 'document' }, route: 'queue' } });
      const rid = rq.request.rid; const brief = await m.task(doc.id, rid);
      const all = await m.read(doc.id, { view: 'frame', id: 'all' });
      const ops = [...outline.setup.ops, ...all.ops];
      assert.ok(all.ops.some((o) => o.op === 'insert' && o.paragraphs.some((q) => q.style)), '역할 스타일로 쓰는 글 넣기가 있다');
      const dry = await m.edit(doc.id, ops, { rid, attempt: brief.attempt, dryRun: true });
      assert.equal(dry.failed, undefined, JSON.stringify(dry.failed ?? null).slice(0, 600));
      assert.match(String((dry.notes || [])[0]), /^dry_run 이지만 ops\[0\] 의 스타일 들이기\(apply_now/);
      const pend = (await A(`/api/docs/${doc.id}/proposals`)).filter((x) => x.status === 'pending');
      assert.equal(pend.length, 0, 'dry_run 은 글·표를 저장하지 않는다(대기 제안 없음)');
      const again = await m.edit(doc.id, ops, { rid, attempt: brief.attempt, dryRun: true });
      assert.equal(again.failed, undefined);
      assert.ok(!(again.notes || []).some((n) => /먼저 반영했다/.test(String(n))), '스타일이 이미 있으면 다시 들이지 않는다');
    }
  } finally {
    for (const c of clients) await c.close();
    await srv.stop();
  }
});
