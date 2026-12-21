// [hwpx-cowork] 2026-12-18 기관서식 샘플 30개 평가 — 학습(skill_save) 입력 꼴을 받아 준다(거절 36번 중 다음 셋이 대부분이었다):
//  ① frame.basis.observed·suggested 를 글 배열로 줌(12건) → 이어 붙여 받는다
//  ② 날짜 말고 다른 글도 든 문단을 slots type:'date' 로 줌(11건 BAD_DATE_FORMAT — AI 는 모두 type 을 빼고 다시 냈다) → 글 자리로 등록하고 알린다
//  ③ peers 에 칸 안 범위 's0/p13/n4..n5'(01·24) · 빈 목록 [](17·24) → 칸 안 문단 차례로 풀고, 빈 목록은 peers 없음
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { expandPeerRefs } from '../engine/agency/same-look.js';

test('peers 풀기: 칸 안 범위는 같은 칸 안 문단 차례로, 다른 칸에 걸친 범위는 거절', () => {
  assert.deepEqual(expandPeerRefs(['s0/p13/n4..n5', 's0/p3/n1..s0/p3/n2']).refs, ['s0/p13/n4', 's0/p13/n5', 's0/p3/n1', 's0/p3/n2']);
  assert.match(expandPeerRefs(['s0/p8/n0..s0/p9/n1']).why, /같은 칸/);
  assert.match(expandPeerRefs(['s0/p3/n5..n2']).why, /앞이다/);
});

test('임시 서버: 학습 입력 꼴 받아 주기 — basis 글 배열 · 날짜 아닌 글이 섞인 날짜 자리 · 칸 안 peers 범위 · 빈 peers', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(makeAgency('A').bytes), '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid = s.thread.turns.at(-1).rid; await m.task(ex.id, rid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식',
    styles: [
      { name: '가상A 큰 항목', from: 's0/p2', peers: ['s0/p6', 's0/p11'] },
      { name: '가상A 작은 항목', from: 's0/p3', peers: [] },
      { name: '가상A 표 항목', from: 's0/p13/n3', peers: ['s0/p13/n6', 's0/p13/n9..n9'] },
      { name: '가상A 표 값', from: 's0/p13/n4', peers: ['s0/p13/n4..n5'] },
    ],
    slots: [{ name: '시행 일정', at: 's0/p12', type: 'date' }],
    frame: { regions: [{ from: 's0/p0', name: '머리' }, { from: 's0/p2', name: '본문' }],
      basis: { kind: 'example', observed: ['가상기관 보고 작성 사례 한 건.', '표 하나와 글머리 세 단계.'], suggested: ['주제에 맞게 장을 고른다.'] } },
  }], { rid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed || saved).slice(0, 900));
  const out = saved.skills?.[0];
  assert.ok(out?.saved, JSON.stringify(saved).slice(0, 600));
  assert.match(JSON.stringify(out.notes || []), /날짜 자리 「시행 일정」\(s0\/p12\)는 날짜 하나만 든 문단이 아니어서 글 자리로 등록했다/);
  const md = (await m.call('read_skill_resource', { doc_id: ex.id, attachment_id: out.file.aid, resource: 'SKILL.md' }));
  assert.match(JSON.stringify(md), /가상기관 보고 작성 사례 한 건\. 표 하나와 글머리 세 단계\./);
});
