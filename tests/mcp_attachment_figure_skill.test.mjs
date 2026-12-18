// [hwpx-cowork] 2026-12-15 국토부 실험의 실패 호출(사용자 지시 '그림 읽기와 skill 묶음 읽기를 적절한 내용으로 — skill 묶음 첨부를 글 보기로 읽으면 read_skill_resource 로'):
//   ① 첨부 한글 문서의 그림: read(view='figures'|'figure', id=<첨부 aid>, at=<그림 주소>) · id='a1:s0/p1' · 첨부 글 보기의 원본 안내가 그 꼴 · 본 문서에서 못 찾으면 첨부 길 안내
//   ② .skill 첨부: read(view='text', id=<.skill>) = read_skill_resource 결과(SKILL.md), resource=한글 문서·다른 보기 = 묶음 안 예시 문서 보기
// 글은 모두 지어낸 것이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const textsDoc = (texts) => { const doc = loadDoc(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); if (doc.changes().length) doc.acceptAll(); return saveDoc(doc); };
const DOC_TARGET = (ref = 's0/p0') => ({ ref, start: 0, end: 0, text: '', refs: [ref], scope: 'document' });
const textOf = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

test('임시 서버: 첨부 문서의 그림 목록·원본 · 첨부 글 보기의 원본 안내 · 본 문서에서 못 찾으면 첨부 길', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false }, experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'figAtt1' });
  t.after(() => m.close());
  const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['본문 하나']), 'w.hwpx');
  const pic = fs.readFileSync(path.join(root, 'tests', 'fixtures', 'hangul_trk_pic_insert_with_text.hwpx'));
  const att = await A(`/api/docs/${d.id}/attachments`, { method: 'POST', body: pic, headers: { 'x-file-name': 'pic.hwpx' } });
  const aid = att.aid;
  // 첨부 글 보기의 그림 원본 안내 = 첨부 aid 와 at
  const text = await m.read(d.id, { view: 'text', id: aid });
  assert.match(String(text), new RegExp(`read\\(view='figure', id='${aid}', at='s0/p1#1'\\)`), String(text).slice(0, 800));
  // 그림 목록
  const list = await m.read(d.id, { view: 'figures', id: aid });
  assert.equal(list.source.attachment, aid);
  assert.equal(list.figures[0].ref, 's0/p1');
  // 원본 — id + at · id='aid:주소' 둘 다
  for (const args of [{ id: aid, at: 's0/p1#1' }, { id: `${aid}:s0/p1` }]) {
    const r = await m.raw('read', { doc_id: d.id, view: 'figure', ...args });
    assert.ok(!r.isError, textOf(r));
    assert.ok(r.content.some((c) => c.type === 'image'), JSON.stringify(args));
    assert.match(textOf(r), new RegExp(`첨부 ${aid}`));
  }
  // 본 문서에는 그림이 없다 — 첨부 길을 알린다
  const miss = await m.raw('read', { doc_id: d.id, view: 'figure', id: 's0/p1#1' });
  assert.ok(miss.isError);
  assert.match(textOf(miss), new RegExp(`read\\(view='figure', id='${aid}', at='s0/p1#1'\\)`));
  // 첨부 aid 만 주고 그림 주소가 없으면 그 꼴을 알린다
  const noAt = await m.raw('read', { doc_id: d.id, view: 'figure', id: aid });
  assert.ok(noAt.isError);
  assert.match(textOf(noAt), /at 으로/);
});

test('임시 서버: .skill 첨부의 글 보기 = read_skill_resource · resource 한글 문서·다른 보기 = 묶음 안 예시 문서', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false }, experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'skillRead1' });
  t.after(() => m.close());
  const ex = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['가상 기관 보도자료', '□ 추진 배경', '○ 시험 결과를 정리함']), 'ex.hwpx');
  const rid = (await A(`/api/docs/${ex.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: '학습' } })).request.rid;
  await m.task(ex.id, rid);
  const saved = JSON.parse((await m.raw('edit', { doc_id: ex.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상 읽기 서식', description: '가상', instructions: '가상 기관 보도자료를 쓴다.', styles: [{ name: '가상 제목', from: 's0/p1' }, { name: '가상 장', from: 's0/p2' }, { name: '가상 본문', from: 's0/p3' }] }] })).content[0].text);
  const sid = saved.skill?.id || saved.skills?.[0]?.skill?.id;
  assert.ok(sid, JSON.stringify(saved).slice(0, 600));
  const archive = Buffer.from((await A.res(`/api/chat/skills/${sid}/export`)).data);
  const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['빈 문서']), 'w.hwpx');
  const sk = (await A(`/api/docs/${d.id}/attachments`, { method: 'POST', body: archive, headers: { 'x-file-name': 'gasang.skill' } })).aid;
  // 글 보기 = read_skill_resource(SKILL.md)와 같은 결과
  const same = JSON.parse(textOf(await m.raw('read_skill_resource', { doc_id: d.id, attachment_id: sk })));
  const viaRead = await m.read(d.id, { view: 'text', id: sk });
  assert.equal(viaRead.text, same.text);
  assert.equal(viaRead.resource, 'SKILL.md');
  assert.match(viaRead.via, /read_skill_resource/);
  const manifest = await m.read(d.id, { view: 'text', id: sk, resource: 'agency/manifest.json' });
  assert.equal(manifest.resource, 'agency/manifest.json');
  assert.ok(manifest.text.startsWith('{'));
  // 실패했던 호출 꼴: resource=예시 문서 + at → 그 예시 문서의 글 보기(주소는 예시의 것)
  const exText = await m.read(d.id, { view: 'text', id: sk, resource: 'agency/example.hwpx', at: ['s0/p2', 's0/p3'] });
  assert.match(String(exText), /추진 배경/);
  assert.match(String(exText), /gasang\.skill 안 agency\/example\.hwpx/);
  // 다른 보기는 resource 없이도 예시 문서
  const fmt = await m.read(d.id, { view: 'format', id: sk, at: 's0/p1' });
  assert.equal(fmt.source.attachment, sk);
  const styles = await m.read(d.id, { view: 'styles', id: sk });
  assert.match(String(styles), /가상 제목/);
  // 묶음에 없는 자료
  const none = await m.raw('read', { doc_id: d.id, view: 'format', id: sk, resource: 'agency/없는.hwpx' });
  assert.ok(none.isError);
  assert.match(textOf(none), /agency\/example\.hwpx/);
});
