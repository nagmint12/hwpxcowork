// [hwpx-cowork] 2026-12-21 S4 — 학습 초안(engine/agency/draft.js)이 꼴 여럿을 묶은 본문 역할의 문단을 peers 로 적는지 본다.
// 학습의 자동 표본(engine/agency/style-from.js rolePeers — 같은 글머리·같은 스타일·여백·글자 크기)이 그 역할 문단을 다 덮지 못하면 초안이 peers 로 적어야
// 초안을 고치지 않고 저장해도 예시의 그 문단들에 역할 스타일이 입혀진다(적지 않으면 바탕글로 남아 문서 틀이 꼴로 역할을 짐작했다 — 샘플 02·08).
// 예시는 시험이 메모리에서 만든 문서와 지어낸 글뿐이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { skillDraft } from '../engine/agency/draft.js';
import { rolePeers } from '../engine/agency/style-from.js';
import { expandPeerRefs } from '../engine/agency/same-look.js';
import { SkillSaveSchema } from '../server/agency-skill.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const blankDoc = () => HwpxDoc.load(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
async function docOf(lines) {
  const doc = await blankDoc();
  lines.forEach((t, i) => doc.insertParagraphAfter(0, i, t, { author: '시험' }));
  doc.acceptAll();
  return doc;
}
const fmt = (doc, ref, f) => doc.formatRange(ref, { start: 0, end: doc.inspectFormatting(ref).length, ...f });
const refsOf = (s) => [s.from, ...expandPeerRefs(s.peers || [], 400).refs];

test('글머리 없는 본문 역할의 꼴이 여럿(줄 간격·왼쪽 여백만 다름) — 자동 표본이 from 하나뿐이라 역할 문단을 모두 peers 로 적는다', async () => {
  const doc = await docOf(['지어낸 본문 첫째 문단입니다.', '지어낸 본문 둘째 문단입니다.', '지어낸 본문 셋째 문단입니다.', '지어낸 본문 넷째 문단입니다.']);
  fmt(doc, 's0/p2', { paragraph: { lineSpacing: { type: 'PERCENT', value: 130 } } });
  fmt(doc, 's0/p3', { paragraph: { leftMarginPt: 4 } });
  const { skill_save: s, candidates: c } = skillDraft(doc, {});
  assert.equal(SkillSaveSchema.safeParse(s).success, true, JSON.stringify(SkillSaveSchema.safeParse(s).error?.issues));
  const body = c.roles.find((r) => r.role === '본문');
  assert.ok(body && body.paragraphs === 4, JSON.stringify(c.roles));
  const st = s.styles.find((x) => x.name === body.style);
  assert.deepEqual(rolePeers(doc, st.from), [st.from], '글머리 없는 문단의 자동 표본은 from 하나');
  assert.deepEqual(refsOf(st).sort(), ['s0/p1', 's0/p2', 's0/p3', 's0/p4'], `peers: ${JSON.stringify(st.peers)}`);
});

test('꼴이 하나인 역할 · 자동 표본이 다 덮는 글머리 역할(줄 간격만 다름)은 예전처럼 peers 를 적지 않는다', async () => {
  // 한 꼴 — 같은 꼴 묶기가 덮는다
  const one = await docOf(['지어낸 본문 하나입니다.', '지어낸 본문 둘입니다.', '지어낸 본문 셋입니다.']);
  const a = skillDraft(one, {}).skill_save;
  assert.ok(a.styles.every((x) => !x.peers), JSON.stringify(a.styles));
  // 글머리 □ 문단 셋, 줄 간격만 다름 — rolePeers 는 줄 간격을 보지 않으므로 셋 모두 자동 표본
    const mk = await docOf(['□ 지어낸 항목 하나입니다.', '□ 지어낸 항목 둘입니다.', '□ 지어낸 항목 셋입니다.', '□ 지어낸 항목 넷입니다.', '□ 지어낸 항목 다섯입니다.', '지어낸 본문입니다.']);
  fmt(mk, 's0/p3', { paragraph: { lineSpacing: { type: 'PERCENT', value: 130 } } });
  fmt(mk, 's0/p4', { paragraph: { lineSpacing: { type: 'PERCENT', value: 150 } } });
  const { skill_save: b, candidates: c } = skillDraft(mk, {});
  const role = c.roles.find((r) => r.mark === '□' && /꼴 \d+가지/.test(r.why));   // 줄 간격만 다른 꼴 여럿을 묶은 □ 역할
  assert.ok(role && role.paragraphs >= 2, JSON.stringify(c.roles));
  const st = b.styles.find((x) => x.name === role.style);
  assert.ok(rolePeers(mk, st.from).length >= role.paragraphs, '자동 표본이 역할 문단을 덮는다');
  assert.equal(st.peers, undefined, `peers 를 적지 않는다: ${JSON.stringify(st)}`);
});
