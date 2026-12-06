// [hwpx-cowork] 2026-12-06 기관 서식 문장 본보기(사용자 지시 '실제 문장을 저장하는 옵션만 간단히, skill 을 쓸 때 켜고 끄기, 문장학습만도'):
// 저장(skill_save·skill_update sentences) · 묶음 manifest 에만(SKILL.md 에는 없음) · 문서 지정의 켜고 끄기 · 끄면 요청에 실리지 않음
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { SENTENCE_BUDGET, sentencesBlock } from '../server/agency-sentences.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const fixture = (texts) => { const doc = blank(); doc.insertFinalParagraphsAfter(0, 0, texts); return saveDoc(doc); };
const HEAD = '## 문장 본보기';

test('sentencesBlock: 빈 것은 빈 글, 역할마다 돌아가며 한 줄씩, 글자 예산 안', () => {
  assert.equal(sentencesBlock([]), '');
  assert.equal(sentencesBlock(null), '');
  assert.equal(sentencesBlock([{ role: '본문', lines: [] }]), '');
  const small = sentencesBlock([{ role: '본문', note: '~함 체', lines: ['가', '나'] }, { role: '제목', lines: ['다'] }]);
  assert.ok(small.startsWith(HEAD));
  assert.match(small, /- 본문 \(~함 체\)\n  · 가\n  · 나/);
  assert.match(small, /- 제목\n  · 다/);
  const long = 'ㄱ'.repeat(190);
  const big = sentencesBlock(Array.from({ length: 8 }, (_, i) => ({ role: `역할${i}`, lines: [long, long, long, long] })));
  assert.ok([...big].length <= SENTENCE_BUDGET, `${[...big].length} ≤ ${SENTENCE_BUDGET}`);
  // 돌아가며: 앞 역할이 예산을 다 먹지 않는다 — 넣은 역할마다 첫 줄부터
  const roles = big.split('\n').filter((l) => l.startsWith('- ')).length;
  assert.ok(roles >= 6, `역할 ${roles}개가 예산 안에 들어간다`);
});

test('문장만 배우기 → 묶음 manifest 에만 · 문서 지정에서 켜고 끄기 · 끄면 요청에 없음', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencySentences' });
  t.after(() => m.close());
  const A = srv.api('a');
  const source = await uploadDoc(srv.base, srv.tokens.a, fixture([
    '지역 상생을 위한 협력 체계를 마련함.',
    '담당자 연락처 010-1234-5678 로 문의 바람.',
    '1. 추진 배경',
  ]));
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '가상 문체', instructions: '## 톤앤매너\n- 개조식, ~함 체로 끝맺는다.',
    sentences: [{ role: '본문', at: ['s0/p1', 's0/p2'], note: '~함 체' }, { role: '제목', at: ['s0/p3'] }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const r0 = learned.skills[0];
  assert.deepEqual(r0.sentences, [{ role: '본문', lines: 2 }, { role: '제목', lines: 1 }]);
  assert.equal(r0.styles.length, 0, '문장만 — 역할 스타일 없음');
  const sid = r0.skill.id;

  // 묶음: manifest 에 글(전화는 가림), SKILL.md 에는 문장 글이 없다 · 문체만 절
  const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${sid}/export`)).data));
  const files = Object.keys(zip.files);
  const manifest = JSON.parse(await zip.file(files.find((f) => f.endsWith('agency/manifest.json'))).async('string'));
  assert.equal(manifest.sentences.length, 2);
  assert.equal(manifest.sentences[0].lines[0], '지역 상생을 위한 협력 체계를 마련함.');
  assert.ok(!JSON.stringify(manifest.sentences).includes('1234-5678'), '전화 번호는 가린 사본에서 읽는다');
  const md = await zip.file(files.find((f) => f.endsWith('SKILL.md'))).async('string');
  assert.ok(!md.includes('지역 상생을 위한'), 'SKILL.md 에는 문장 글을 싣지 않는다');
  assert.match(md, /문체\(톤앤매너\)만 담는다/);
  assert.ok(!/역할 스타일/.test(md), '서식 자료 절 없음');

  // 문서 지정 — 문장 본보기 켜짐이 기본
  const target = await uploadDoc(srv.base, srv.tokens.a, fixture(['새 보고서']), '새 보고서.hwpx');
  const D = `/api/docs/${target.id}`;
  const put = await A(`${D}/agency-skill`, { method: 'PUT', body: { sid } });
  assert.deepEqual(put.skill.sentences, { roles: 2, on: true });
  const ask = async (instruction) => {
    const rq = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction, target: { scope: 'document' }, route: 'queue' } });
    const rid = rq.request.rid;
    const brief = await m.task(target.id, rid);
    const text = JSON.stringify(brief) + (brief.$context || '');
    await m.finish(target.id, rid, { no_changes_reason: '시험' });
    return text;
  };
  const on = await ask('보고서를 써 줘');
  assert.ok(on.includes(HEAD), '켜면 요청에 문장 본보기');
  assert.ok(on.includes('지역 상생을 위한'), '본보기 글');
  assert.ok(on.includes('개조식'), 'skill 지침');

  // 끄기: skill 지정은 그대로, 문장만 빠진다
  const off = await A(`${D}/agency-skill`, { method: 'PUT', body: { sentences: false } });
  assert.equal(off.skill.id, sid);
  assert.deepEqual(off.skill.sentences, { roles: 2, on: false });
  const offText = await ask('다시 써 줘');
  assert.ok(!offText.includes(HEAD) && !offText.includes('지역 상생을 위한'), '끄면 요청에 없다');
  assert.ok(offText.includes('개조식'), 'skill 지침은 그대로');
  assert.equal((await A.res(`${D}/agency-skill`, { method: 'PUT', body: { sentences: 'no' } })).status, 400);
  // 다시 켜기
  assert.equal((await A(`${D}/agency-skill`, { method: 'PUT', body: { sentences: true } })).skill.sentences.on, true);

  // 고쳐 배우기: 지금 문서에서 더하기 → []는 지움
  const up = await m.edit(source.id, [{ op: 'skill_update', skill: sid, sentences: [{ role: '본문', at: ['s0/p1'] }], sentences_source: 'document' }]);
  assert.deepEqual(up.failed || [], [], JSON.stringify(up));
  assert.deepEqual(up.skills[0].sentences, [{ role: '본문', lines: 1 }]);
  const cleared = await m.edit(source.id, [{ op: 'skill_update', skill: sid, sentences: [] }]);
  assert.deepEqual(cleared.failed || [], [], JSON.stringify(cleared));
  assert.equal(cleared.skills[0].sentences, undefined);
  const now = await A(`${D}/agency-skill`);
  assert.equal(now.skill.id, sid);
  assert.equal(now.skill.sentences, undefined, '문장 없는 skill 은 켜고 끄기 칸이 없다');
  assert.ok(!(await ask('또 써 줘')).includes(HEAD));
});
