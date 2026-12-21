// node --test tests/agency_skill_scenes.test.mjs — 2026-12-10 계획 §5.1-9·§5.4-3(레인 C 2차)
//  ① skill 안내를 장면별 절로: read(view='guide', id='skill:<장면>') 은 그 절만(통째의 절반 아래), 통째의 줄은 모두 어느 장면엔가 있다, id='skill' 은 그대로 모두
//  ② look 안내(표 꼴)는 같은 꼴을 $defs 에 한 번 — 받는 값(JSON Schema)은 그대로
//  ③ 요청 내용의 할 일이 지시에 맞는 장면 절 하나를 가리킨다(서식을 찾아·첨부한 서식으로 … 고쳐/써), 기관 서식이 꺼지면 기능 전 그대로
// 임시 서버(빈 포트·임시 data·모의 AI)와 가상 문서만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { checkFixtureBytes } from './helpers/format-check-fixture.mjs';
import { SKILL_GUIDE, SKILL_SCENES, skillGuide } from '../server/agency-skill.js';
import { skillScene, sceneTodo } from '../server/agency-scenes.js';
import { lookGuide } from '../server/mcp2/ops.js';
import { TableLookSchema } from '../server/agency-look.js';
import { setAgencySkill } from '../server/agency-flag.js';

test('장면별 절: 그 절만 · 통째의 줄은 모두 어느 장면에 · 모르는 장면은 통째', () => {
  const scenes = Object.keys(SKILL_SCENES);
  assert.deepEqual(scenes, ['learn', 'write', 'convert', 'borrow', 'macro']);
  assert.equal(skillGuide('skill'), SKILL_GUIDE);
  assert.equal(skillGuide('skill:없는장면'), SKILL_GUIDE);
  const texts = Object.fromEntries(scenes.map((k) => [k, skillGuide(`skill:${k}`)]));
  for (const k of scenes) {
    assert.ok(texts[k].length < SKILL_GUIDE.length / 2, `${k} ${texts[k].length}자 < 통째 ${SKILL_GUIDE.length}자의 절반`);
    assert.match(texts[k], new RegExp(`id='skill:${k}'`), '머리에 장면 차례');
  }
  // 줄을 잃지 않았다: 통째의 줄(장면 차례 줄 빼고)은 모두 어느 장면엔가 있다
  const lines = SKILL_GUIDE.split('\n').filter((l) => l.trim() && !l.startsWith('장면별 안내:'));
  const missing = lines.filter((l) => !scenes.some((k) => texts[k].split('\n').includes(l)));
  assert.deepEqual(missing, [], '장면 어디에도 없는 줄');
  // 장면마다 그 일에 쓰는 꼴(사실·하는 법)
  assert.match(texts.learn, /skill_save/); assert.match(texts.learn, /writing_roles/); assert.match(texts.learn, /style_profile/); assert.match(texts.learn, /skill_update/);
  for (const k of ['write', 'convert']) {
    for (const re of [/\{op:'skill_assign'/, /import:\{attachment_id:<\.skill aid>, resource:'agency\/example\.hwpx'\}/, /빌려쓰기 원칙/, /표 만들기\(네 길\)/, /원문 보존/, /역할 스타일\(style\)로 넣은 새 문단은 서버가/,   // [2026-12-18] writing:{role} 을 없앴다 — 새 쪽·빈 줄은 역할 스타일 기본
       /경계: 이 skill 로 쓸 때 HWPX 파일을 새로 만들지 않는다/, /id='skill:learn'/])
      assert.match(texts[k], re, `${k}: ${re}`);
  }
  assert.match(texts.write, /\{op:'skeleton', after, attachment_id/); assert.match(texts.write, /new_section/); assert.match(texts.write, /\{op:'toc', create_if_missing/);
  assert.match(texts.convert, /page_setup:true/); assert.match(texts.convert, /outline_from/); assert.match(texts.convert, /「이름_이전」/);
  assert.match(texts.borrow, /only:\['이름'…\]/); assert.match(texts.borrow, /replace:true/);
  assert.match(texts.macro, /macros_only:true/); assert.match(texts.macro, /keep_rows/);
  // 되풀이 걷음: 예시 2–5 줄은 한 번, 로고 그림 줄은 쓰기 3 의 그림 줄에 합쳤다
  assert.equal(SKILL_GUIDE.split('예시 2–5').length - 1, 1);
  assert.equal((SKILL_GUIDE.match(/agency\/images/g) || []).length, 1);
});

test('look 안내: 같은 꼴은 $defs 에 한 번 — JSON Schema 는 같은 값을 받는다', () => {
  const g = lookGuide();
  assert.ok(g.length < 12000, `look 안내 ${g.length}자`);
  const schema = JSON.parse(g.slice(g.indexOf('{', g.indexOf('JSON Schema'))));
  assert.ok(schema.$defs && Object.keys(schema.$defs).length > 3);
  const full = z.toJSONSchema(TableLookSchema);
  // $ref 를 풀면 예전(풀어 쓴) 꼴과 같다
  const deref = (x) => (Array.isArray(x) ? x.map(deref) : x && typeof x === 'object'
    ? (x.$ref ? deref(schema.$defs[x.$ref.split('/').pop()]) : Object.fromEntries(Object.entries(x).filter(([k]) => k !== '$defs').map(([k, v]) => [k, deref(v)]))) : x);
  assert.deepEqual(deref(schema), JSON.parse(JSON.stringify(full)));
});

test('장면 고르기(순수): 지시 + 빈 문서 여부', () => {
  const cases = [
    ['한국대 학위논문 서식을 찾아 이 글을 그 서식으로 고쳐 줘', false, 'convert'],
    ['이 글을 가상학회 학술지 논문 양식에 맞게 바꿔 줘', false, 'convert'],
    ['첨부한 서식 파일로 이 보고서를 고쳐 줘', false, 'convert'],
    ['가상부 보도자료 서식으로 ○○ 행사 보도자료를 써 줘', true, 'write'],
    ['가상부 보도자료 서식으로 ○○ 행사 보도자료를 써 줘', false, 'write'],
    ['이 서식으로 고쳐 줘', true, 'write'],
    ['이 문서를 예시로 기관 서식을 배워 skill 로 저장해 줘', false, 'learn'],
    ['/서식학습 가상A 서식', false, 'learn'],
    ['가상B 서식의 표 꼴만 몇 개 가져와 줘', false, 'borrow'],
    ['이 표로 매크로를 만들어 줘', false, 'macro'],
    ['표준서식으로 바꿔 줘', false, null],
    ['이 문단 서식을 굵게 바꿔 줘', false, null],
    ['오타를 고쳐 줘', false, null],
    ['', false, null],
  ];
  for (const [instruction, blank, want] of cases) assert.equal(skillScene({ instruction, blank }), want, instruction);
  assert.equal(sceneTodo('convert'), "이 지시는 이미 쓴 글을 기관 서식으로 바꾸는 일이다(그 서식의 skill 이 없으면 서식을 배워 지정한 뒤) — 하는 법은 read(view='guide', id='skill:convert') 한 절이다.");
  assert.equal(sceneTodo('없음'), '');
});

async function briefTodo(srv, instruction, bytes) {
  const d = await uploadDoc(srv.base, srv.tokens.a, bytes, '장면.hwpx');
  const h = { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json' };
  const res = await fetch(`${srv.base}/api/docs/${d.id}/requests`, { method: 'POST', headers: h,
    body: JSON.stringify({ kind: 'instruct', route: 'queue', target: { ref: 's0/p0', start: 0, end: 0, text: '', refs: ['s0/p0'], scope: 'document' }, instruction }) });
  const rid = (await res.json()).request.rid;
  const m = await connectV3(srv, 'a', { session: `scene${rid}${d.id.slice(-4)}` });
  try {
    const brief = await m.task(d.id, rid);
    const g = await m.raw('read', { doc_id: d.id, view: 'guide', id: 'skill:convert' });
    const unknown = await m.raw('read', { doc_id: d.id, view: 'guide', id: 'nope-guide' });
    const text = (r) => (r.content || []).map((c) => c.text || '').join('\n');
    return { todo: String(brief.todo || ''), guide: text(g), unknown: text(unknown) };
  } finally { await m.close(); }
}

test('요청 내용: 할 일이 장면 절 하나를 가리킨다 · 기관 서식이 꺼지면 기능 전 그대로', { timeout: 180000 }, async (t) => {
  const bytes = checkFixtureBytes();
  const blank = fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
  await t.test('켬', async () => {
    setAgencySkill(true);
    const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
    try {
      const a = await briefTodo(srv, '한국대 학위논문 서식을 찾아 이 글을 그 서식으로 고쳐 줘', bytes);
      assert.match(a.todo, /read\(view='guide', id='skill:convert'\) 한 절이다/);
      assert.doesNotMatch(a.todo, /id='skill:(?:write|learn)'/);
      assert.equal(a.guide, skillGuide('skill:convert'));
      const b = await briefTodo(srv, '가상부 보도자료 서식으로 ○○ 행사 보도자료를 써 줘', blank);
      assert.match(b.todo, /id='skill:write'/);
      assert.doesNotMatch(b.todo, /기본은 표준서식/, '장면이 있으면 빈 문서의 표준서식 줄을 싣지 않는다');
      const c = await briefTodo(srv, '오타를 고쳐 줘', bytes);
      assert.doesNotMatch(c.todo, /skill:/);
    } finally { await srv.stop(); }
  });
  await t.test('끔', async () => {
    setAgencySkill(false);
    const srv = await startServer({ ai: 'mock' });
    try {
      const a = await briefTodo(srv, '한국대 학위논문 서식을 찾아 이 글을 그 서식으로 고쳐 줘', bytes);
      assert.doesNotMatch(a.todo, /skill:/);
      assert.equal(a.guide, a.unknown, "끄면 id='skill:convert' 는 모르는 id 와 같다");
    } finally { await srv.stop(); setAgencySkill(true); }
  });
});
