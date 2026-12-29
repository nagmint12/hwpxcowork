// [hwpx-cowork] 2026-12-23 학습한 AI 가 방금 저장한 서식을 되읽는 길(계획 문서 실험 — 세 번 거절): 지정하지 않은 학습 문서에서 read(view='frame', id='1'|없음)·read(view='skill_eval') 이
// 이 문서에서 배운 서식의 가장 나중 묶음을 읽는다. 첨부 번호로 쪽 그림을 부르면 없는 기능임과 대신 읽을 길을 알린다. 가상 자료 · 임시 서버 · 실제 AI 없음
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { parseSlideSpec } from '../server/pptx-preview.js';

const STYLES = [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }];
const INSTR = '# 가상A 서식\n\n## 역할과 스타일\n- 1수준 □ = 가상A 1수준 · 2수준 ○ = 가상A 2수준';
const textOf = (r) => (typeof r === 'string' ? r : r?.text ?? r?.content?.map?.((c) => c.text || '').join('\n') ?? JSON.stringify(r));

test('학습 문서에서 되읽기 · 첨부 번호의 쪽 그림', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, agencyEval: { auto: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-reads-')); const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const A = srv.api('a'); const read = async (doc, args) => { const r = await m.call('read', { doc_id: doc, ...args }).catch((e) => ({ isError: true, text: String(e.message || e) })); return { bad: !!r?.isError, text: textOf(r) }; };
  const up = async (name) => { const f = path.join(tmp, name); fs.writeFileSync(f, makeAgency('A').bytes); return uploadDoc(srv.base, srv.tokens.a, f); };
  const d = await up('a.hwpx');
  // 배우기 전 — 예전 글 그대로 거절
  const none = await read(d.id, { view: 'frame' }); assert.match(none.text, /NO_SKILL/); assert.match((await read(d.id, { view: 'skill_eval' })).text, /지정된 기관 서식 skill 이 없다/);
  const rid = (await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 서식', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } })).thread.turns.at(-1).rid;
  await m.task(d.id, rid); const s = await m.edit(d.id, [{ op: 'skill_save', name: '가상A 서식', instructions: INSTR, styles: STYLES }], { rid, attempt: 1 }); assert.equal(JSON.stringify(s.failed || []), '[]');
  const all = await read(d.id, { view: 'frame' }); assert.doesNotMatch(all.text, /NO_SKILL/); assert.match(all.text, /이 문서를 예시로 저장한 서식\(첨부 a1\)/);
  assert.doesNotMatch((await read(d.id, { view: 'frame', id: '1' })).text, /오류\(/);
  // 배운 스타일을 원본 문서에서 찾으면 묶음 안 예시 문서의 그 스타일을 돌려준다(다시 학습 실험 — NO_STYLE 로 거절되던 것)
  const st = await read(d.id, { view: 'styles', id: '가상A 1수준' }); assert.equal(st.bad, false, st.text); assert.match(st.text, /가상A 1수준/); assert.match(st.text, /"attachment":"a1"/); assert.match(st.text, /「가상A 서식」의 스타일이다/);
  assert.match((await read(d.id, { view: 'styles', id: '없는 스타일' })).text, /NO_STYLE.*view='styles', id='a1'/s); assert.doesNotMatch((await read(d.id, { view: 'styles', id: 'a1' })).text, /오류\(/); assert.match((await read(d.id, { view: 'styles', id: '9999' })).text, /NO_STYLE/);
  // 판을 올리면 가장 나중 묶음
  const s2 = await m.edit(d.id, [{ op: 'skill_update', skill: s.skills[0].skill.id, description: '고친 설명' }], { rid, attempt: 1 }); assert.equal(JSON.stringify(s2.failed || []), '[]');
  assert.match((await read(d.id, { view: 'frame' })).text, new RegExp(`첨부 ${s2.skills[0].file.aid}\\)`)); assert.notEqual(s2.skills[0].file.aid, 'a1');
  assert.match((await read(d.id, { view: 'skill_eval' })).text, /엔진 평가 — 「가상A 서식」/);
  // 쪽 그림에 첨부 번호
  // 2026-12-29 부터 첨부(묶음이면 그 예시 문서)의 쪽을 그린다. 다른 쪽 번호와 섞어 준 것만 안내
  const p = await read(d.id, { view: 'preview', id: 'a1' }); assert.equal(p.bad, false, p.text); assert.match(p.text, /첨부 a1 「[^」]+」 묶음의 예시 문서의 쪽/); assert.match((await read(d.id, { view: 'pages', id: 'a1' })).text, /쪽 사실표 · 문서 \d+쪽 · 첨부 a1/); const mix = await read(d.id, { view: 'preview', id: '2,a1' }); assert.match(mix.text, /a1 는 첨부 번호입니다/); assert.match(mix.text, /view='frame', id='a1'/);
  assert.match((await read(d.id, { view: 'preview', id: '가' })).text, /읽지 못했습니다/);
  // [hwpx-cowork] 2026-12-29 묶음의 쪽 구성·번호 점검도 그 안 예시 문서로(네 경로 실험 — read(view='page', id=<.skill>) 이 거절됐고 numbering 은 id 를 무시했다)
  const lay = await read(d.id, { view: 'page', id: 'a1' }); assert.equal(lay.bad, false, lay.text); assert.match(lay.text, /"attachment":"a1"/); assert.match(lay.text, /"resource":"agency\/example\.hwpx"/); assert.match(lay.text, /"sections":/);
  const num = await read(d.id, { view: 'numbering', id: 'a1' }); assert.equal(num.bad, false, num.text); assert.match(num.text, /^첨부 a1 「[^」]+」/); assert.match(num.text, /번호 점검 — 표 \d+/); assert.doesNotMatch((await read(d.id, { view: 'numbering' })).text, /첨부 a1/);
  // 안내한 길이 실제로 읽힌다
  for (const a of [{ view: 'text', id: 'a1' }, { view: 'text', id: 'a1', resource: 'agency/example.hwpx' }, { view: 'frame', id: 'a1' }]) assert.doesNotMatch((await read(d.id, a)).text, /오류\(/, JSON.stringify(a));
  // 표준서식을 지정하면 지정이 먼저 — 배운 서식으로 넘어가지 않는다
  await A(`/api/docs/${d.id}/agency-skill`, { method: 'PUT', body: { sid: 'standard' } }); assert.match((await read(d.id, { view: 'frame' })).text, /NO_SKILL/); assert.match((await read(d.id, { view: 'skill_eval' })).text, /지정된 기관 서식 skill 이 없다/);
  // 같은 기관 서식을 배운 적 없는 다른 문서는 예전대로
  assert.match((await read((await up('b.hwpx')).id, { view: 'frame' })).text, /NO_SKILL/);
  const other = await read((await up('c.hwpx')).id, { view: 'styles', id: '가상A 1수준' }); assert.match(other.text, /NO_STYLE/); assert.doesNotMatch(other.text, /배운 서식/);
});

test('PPT 장 그림의 오류 글에는 HWPX 첨부 안내를 싣지 않는다 · 기관 서식을 끈 서버의 안내에는 frame 이 없다', { timeout: 120000 }, async (t) => {
  assert.doesNotMatch(JSON.stringify(parseSlideSpec('a1')), /첨부 번호입니다|view='frame'/);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: false } } }); const m = await connectV3(srv, 'a'); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'learned-off-'));
  t.after(async () => { await m.close(); await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const f = path.join(tmp, 'a.hwpx'); fs.writeFileSync(f, makeAgency('A').bytes); const d = await uploadDoc(srv.base, srv.tokens.a, f);
  const r = textOf(await m.call('read', { doc_id: d.id, view: 'preview', id: '2,a1' }).catch((e) => String(e.message || e))); assert.match(r, /첨부 번호입니다/); assert.doesNotMatch(r, /view='frame'|\.skill/);
});
