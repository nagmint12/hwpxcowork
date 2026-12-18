// [2026-12-11 사용자 지시] read 의 id 는 첨부를 볼 수 있게 넓힌다 — HWP·HWPX 첨부 aid 면 text·layout·outline·map·tables·objects·styles·format 이 그 첨부 문서를 보인다.
// 운영 문서 mxhn1uuz3a075d(12-10): read(view='format', id='a3', at=…) 가 id 를 무시하고 빈 본문에서 찾아 NO_PARAGRAPH, read(view='text', id=<.skill 첨부>) 는 빈 본문을 돌려줬다.
// 한글 문서가 아닌 첨부는 지금 문서로 조용히 넘기지 않고 읽는 길을 알린다. HWP 첨부는 엔진이 HWPX 로 바꿔 읽는다(올릴 때 바꿔 두지 않아도 된다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import JSZip from 'jszip';

test('첨부 문서 보기: format·layout·outline·map·objects 도 HWP·HWPX 첨부로, 아닌 첨부는 읽는 길을 알린다', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'attachViews1' });
  t.after(() => m.close());
  const attach = async (id, name, bytes) => (await A(`/api/docs/${id}/attachments`, { method: 'POST', body: bytes, headers: { 'x-file-name': encodeURIComponent(name) } })).aid;
  const fails = async (args, code, pattern) => {
    await assert.rejects(m.read(d.id, args), (e) => { assert.equal(e.code, code, e.message); assert.match(e.message, pattern); return true; });
  };

  const d = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A.hwpx');
  const hwpx = await attach(d.id, '가상B 예시.hwpx', makeAgency('B').bytes);
  const hwp = await attach(d.id, '가상 예시.hwp', fs.readFileSync(fixture('hwp_import_min.hwp')));
  const txt = await attach(d.id, '메모.txt', Buffer.from('가상의 메모 글이다', 'utf8'));
  // [2026-12-11] .skill 은 SKILL.md 가 든 묶음만 올라간다(server/upload-guard.js) — 문서가 아닌 첨부의 안내를 보려는 자리라 가장 작은 묶음
  const skill = await attach(d.id, '가상 서식.skill', await new JSZip().file('가상 서식/SKILL.md', '# 가상 서식\n').generateAsync({ type: 'nodebuffer' }));

  // ① format: 첨부 문서의 문단 서식 — 첨부 글과 같은 문단, 맨 앞에 source(이 문서의 것이 아님)
  const srcText = await m.read(d.id, { view: 'text', id: hwpx });
  const line = srcText.split('\n').find((l) => /^\[s0\/p2\] /.test(l));
  assert.ok(line, '첨부 본문 보기에 s0/p2 가 있다');
  const fmt = await m.read(d.id, { view: 'format', id: hwpx, at: ['s0/p2'] });
  assert.equal(fmt.source.attachment, hwpx);
  assert.equal(fmt.source.name, '가상B 예시.hwpx');
  assert.equal(fmt.paragraphs[0].ref, 's0/p2');
  assert.ok(line.includes(fmt.paragraphs[0].text.slice(0, 10)), `첨부 문서의 글: ${fmt.paragraphs[0].text}`);
  const own = await m.read(d.id, { view: 'format', at: ['s0/p2'] });
  assert.equal(own.source, undefined, 'id 가 없으면 지금 문서 그대로');
  assert.notEqual(own.paragraphs[0].text, fmt.paragraphs[0].text, '지금 문서가 아니라 첨부 문서');
  // 범위 주소도 첨부 문서의 문단으로 푼다
  const range = await m.read(d.id, { view: 'format', id: hwpx, at: 's0/p0..p3' });
  assert.deepEqual(range.paragraphs.map((p) => p.ref), ['s0/p0', 's0/p1', 's0/p2', 's0/p3']);
  // ② HWP 첨부도(엔진이 HWPX 로 바꿔 읽는다)
  const hwpFmt = await m.read(d.id, { view: 'format', id: hwp, at: ['s0/p0'] });
  assert.equal(hwpFmt.source.attachment, hwp);
  assert.equal(hwpFmt.paragraphs[0].ref, 's0/p0');
  assert.match(await m.read(d.id, { view: 'text', id: hwp }), new RegExp(`^첨부 ${hwp} 「가상 예시.hwp」`));
  // ③ layout·outline·map·objects 도 첨부 문서로(머리 줄)
  for (const view of ['layout', 'outline', 'map', 'objects']) {
    assert.match(await m.read(d.id, { view, id: hwpx }), new RegExp(`^첨부 ${hwpx} 「가상B 예시.hwpx」`), view);
  }
  // ④ 한글 문서가 아닌 첨부: 지금 문서로 넘기지 않고 읽는 길을 알린다
  await fails({ view: 'text', id: txt }, 'BAD_ARGS', new RegExp(`read\\(view='attachment', id='${txt}'\\)`));
  await fails({ view: 'format', id: txt, at: ['s0/p0'] }, 'BAD_ARGS', /한글 문서\(HWP·HWPX\)가 아니라/);
  // [hwpx-cowork] 2026-12-15 사용자 지시 '.skill 첨부를 글 보기로 읽으면 read_skill_resource 로 — 호환되게'(예전 기대: BAD_ARGS + read_skill_resource 안내)
  { const r = await m.read(d.id, { view: 'text', id: skill }); assert.equal(r.resource, 'SKILL.md'); assert.match(r.via, /read_skill_resource/); }
  // ⑤ 없는 첨부 aid · 쪽 구성 보기에 첨부 aid
  await fails({ view: 'format', id: 'a99', at: ['s0/p0'] }, 'NO_ATTACHMENT', /첨부 a99 가 이 문서에 없습니다/);
  await fails({ view: 'text', id: 'a99' }, 'NO_ATTACHMENT', /read\(view='attachments'\)/);
  // [hwpx-cowork] 2026-12-13 쪽 구성 보기에 첨부 aid = 그 첨부의 쪽 구성(실험 agency5 e3-cc·e4-cc — 예전 기대: BAD_ARGS + style_profile 안내)
  { const pg0 = await m.read(d.id, { view: 'page', id: hwpx }); const pg = typeof pg0 === 'string' ? JSON.parse(pg0) : pg0;
    assert.equal(pg.source?.attachment, hwpx); assert.ok(Array.isArray(pg.sections) && pg.sections.length >= 1); }
  // ⑥ id 가 다른 뜻인 보기는 그대로: 표 열쇠(tables)·스타일 이름(styles)
  const ownTables = await m.read(d.id, { view: 'tables' });
  const key = /(s\d+\/p\d+#t\d+)/.exec(ownTables)?.[1];
  if (key) assert.match(await m.read(d.id, { view: 'tables', id: key }), /\t|▦/, '표 열쇠는 그 표');
  const style = await m.read(d.id, { view: 'styles', id: '바탕글' });
  assert.equal(typeof style, 'object');
});
