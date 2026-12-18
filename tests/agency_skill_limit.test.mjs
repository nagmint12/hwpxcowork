// 기관 서식 skill 의 SKILL.md 한도(2026-12-11 — 30쪽 공고문 학습에서 서버가 적는 서식 자료 14,639자 + 지침 6,041자 = 20,680자가 20,000자 한도에 걸려
// AI 가 '톤앤매너를 줄이세요'를 따라 지침을 4,381자로 줄이며 장별 내용 지도를 잃었다). 지침(instructions) 몫은 20,000자 그대로, SKILL.md 전체는 40,000자
// (SKILL_LIMITS.agencyInstructions) — 저장·내보내기·가져오기·복사·요청 지침에서 잘리지 않아야 한다. 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { defineStyle, formatParagraphs } from '../engine/formatting.js';
import { cleanSkill, importSkillFile, SKILL_LIMITS, SkillError } from '../server/chat-skills.js';
import { CHAT_LIMITS, composeInstructions } from '../server/chat.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blankDoc = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const chars = (s) => [...s].length;

function example() {
  const doc = blankDoc();
  const title = defineStyle(doc, { name: '장 제목', baseStyle: '바탕글', format: { char: { bold: true } } }).id;
  doc.insertFinalParagraphsAfter(0, 0, ['1. 사업 개요', '  ○ 본문 한 줄입니다.', '2. 신청 방법', '  ○ 본문 두 줄입니다.']);
  formatParagraphs(doc, ['s0/p1', 's0/p3'], { styleId: title });
  return saveDoc(doc);
}
/** 장마다 다루는 내용을 적은 긴 지침(예시 글이 아닌 쓰는 법) — n 자 */
function longInstructions(n) {
  const head = '## 문서 뼈대\n';
  const lines = [];
  for (let i = 1; chars(head + lines.join('\n')) < n; i++) lines.push(`- ${i}장: 그 장에서 다루는 내용과 항목 차례를 적는다 — 개요·대상·기간·예산·절차 순서로 개조식, 끝맺음은 명사형.`);
  return [...(head + lines.join('\n'))].slice(0, n).join('');
}

test('한도: 보통 skill 지침 20,000자 · 기관 서식 지침 몫 100,000자 · SKILL.md 140,000자 · 요청 지침 148,000자(기관 서식이 들 때)', () => {
  // 2026-12-11 사용자 지시('2만 자 넘게 10만 자까지') — 처음 고침(지침 20,000 · SKILL.md 40,000 · 요청 48,000)에서 올림. 기관 서식이 없는 요청은 운영 값 24,000 그대로(독립 검증 지적)
  assert.equal(SKILL_LIMITS.instructions, 20000);
  assert.equal(SKILL_LIMITS.agencyOwn, 100000);
  assert.equal(SKILL_LIMITS.agencyInstructions, 140000);
  assert.ok(CHAT_LIMITS.agencyComposed >= SKILL_LIMITS.agencyInstructions + 8000, '기관 서식 SKILL.md 와 문서·대화 지침이 함께 들어간다');
  assert.equal(CHAT_LIMITS.instructions, 24000, '기관 서식이 없는 요청 지침 한도는 그대로');
  const t = 'ㄱ'.repeat(20001);
  assert.throws(() => cleanSkill({ name: 'x', instructions: t }), (e) => e instanceof SkillError && /20000자까지입니다\(지금 20001자\)/u.test(e.message));
  assert.equal(chars(cleanSkill({ name: 'x', instructions: t }, { max: SKILL_LIMITS.agencyInstructions }).instructions), 20001);
  // 기관 서식 skill(묶음·agency) 은 SKILL.md 가 잘리지 않고, 보통 skill 은 예전 한도(24,000)
  const agency = composeInstructions({ skills: [{ name: '긴 서식', scope: 'personal', archive: 'x.skill', agency: { format: 'hwpx' }, instructions: 'ㄴ'.repeat(139000) }] });
  assert.doesNotMatch(agency, /뒷부분을 줄였습니다/u);
  const plain = composeInstructions({ skills: [{ name: '보통', scope: 'personal', instructions: 'ㄴ'.repeat(19000) }, { name: '보통2', scope: 'personal', instructions: 'ㄷ'.repeat(19000) }, { name: '보통3', scope: 'personal', instructions: 'ㄹ'.repeat(19000) }] });
  assert.match(plain, /뒷부분을 줄였습니다/u);
  assert.ok(chars(plain) <= CHAT_LIMITS.instructions);
});

test('임시 서버: 지침 19,500자 + 서버 서식 자료 → 한 번에 저장 · 내보내기·가져오기·복사·요청 지침에서 잘리지 않음', { timeout: 240000 }, async (t) => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3SkillLimit' });
  t.after(() => m.close());
  const api = srv.api('a');
  const source = await uploadDoc(srv.base, srv.tokens.a, example());
  const instructions = longInstructions(19500);
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '긴 지침 서식', instructions, styles: [{ name: '장 제목', from: 's0/p1' }, { name: '본문', from: 's0/p2' }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned).slice(0, 2000));
  const sid = learned.skills[0].skill.id;
  const archive = Buffer.from((await api.res(`/api/chat/skills/${sid}/export`)).data);
  const zip = await JSZip.loadAsync(archive);
  const md = await zip.file(Object.keys(zip.files).find((f) => f.endsWith('SKILL.md'))).async('string');
  assert.ok(md.includes(instructions), '지침을 줄이지 않았다');
  assert.ok(md.includes('예시 자료(서버가 적음)'), '서버 서식 자료 절');
  assert.ok(chars(md) > SKILL_LIMITS.instructions + 500, `예전 한도(2만 자)를 넘는 SKILL.md — ${chars(md)}자`);
  const parsed = await importSkillFile('long.skill', archive);
  assert.equal(parsed.agency, true);
  assert.ok(chars(parsed.fields.instructions) > SKILL_LIMITS.instructions, `가져오기에서 SKILL.md 가 2만 자에서 잘리지 않는다(${chars(parsed.fields.instructions)}자)`);

  // 가져오기(웹 [skill 가져오기]) · 복사 — 2만 자 넘는 기관 서식 SKILL.md 도 그대로
  const imported = await api('/api/chat/skills/import', { method: 'POST', body: archive, headers: { 'x-file-name': 'long.skill' } });
  const importedId = imported.id || imported.skill?.id;
  assert.ok(importedId, JSON.stringify(imported).slice(0, 500));
  const copied = await api(`/api/chat/skills/${sid}/copy`, { method: 'POST', body: {} });
  for (const id of [importedId, copied.id || copied.skill?.id]) {
    const k = await api(`/api/chat/skills/${id}`);
    const text = k.instructions ?? k.skill?.instructions;
    assert.ok(text && text.includes(instructions), `skill ${id} 의 지침이 그대로`);
  }
});

test('한도를 넘으면: 서버 자료와 지침이 쓸 수 있는 자리를 알린다(지침 탓으로만 말하지 않는다)', async () => {
  const src = fs.readFileSync(path.join(root, 'server', 'agency-skill.js'), 'utf8');
  assert.doesNotMatch(src, /톤앤매너를 줄이세요/u);
  assert.match(src, /서식 자료는 서버 몫이라 instructions 는 \$\{room\}자까지 쓸 수 있다/u);
  assert.match(src, /서버가 붙이는 서식 자료는 따로 센다/u);
});
