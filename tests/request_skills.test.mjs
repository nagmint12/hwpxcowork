// AI 작업 탭(요청 창)에서 고른 skill(2026-12-15 사용자 지시 'AI 작업 메뉴에서도 대화처럼 skill 첨부') — server/service.js createRequest · server/chat.js requestSkills·docContextFor.
// 대화 차례와 같게: 요청에 skill 이름표(r.skills)가 적히고, 지침은 요청 내용(brief)의 chat.instructions, 묶음(.skill)은 문서 첨부로 함께 간다.
// 모의 AI·임시 서버만(유료 호출 없음). 기관 서식이 꺼진 서버·켜진 서버 둘 다 본다(꺼진 서버에서도 고른 skill 은 간다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

async function run(agency) {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: agency } } });
  try {
    const A = srv.api('a'); const B = srv.api('b');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`;
    const ks = await A('/api/chat/skills', { method: 'POST', body: { name: '보고서 규칙', command: '보고서규칙', instructions: '표 이름에 근거를 붙인다.' } });
    // 묶음(.skill)이 있는 skill — 내보내기 → 가져오기로 만든다
    const exp = await A.res(`/api/chat/skills/${ks.id}/export`);
    const arch = await A('/api/chat/skills/import', { method: 'POST', body: Buffer.from(exp.data), headers: { 'x-file-name': encodeURIComponent('묶음.skill'), 'content-type': 'application/octet-stream' } });
    assert.ok(arch.archive, '가져온 skill 은 묶음이 있다');

    // 고른 skill 없이 보낸 요청: r.skills 없음, (기관 서식 끔이면) 요청 내용에 chat 칸 없음 — 예전과 같다
    const plain = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '요약해 줘', target: { scope: 'document' }, attachments: [], route: 'queue' } });
    assert.equal(plain.request.skills, undefined);
    if (!agency) assert.equal((await A(`${D}/requests/${plain.request.rid}/brief`)).chat, undefined, '기관 서식 끔 + skill 없음 = 예전 요청 내용');

    // 고른 skill 둘(하나는 묶음 있음)
    const out = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '표를 정리해 줘', target: { scope: 'document' }, attachments: [], route: 'queue', skills: [ks.id, arch.id, 'k-없는-skill'] } });
    const r = out.request;
    assert.deepEqual(r.skills.map((k) => k.id), [ks.id, arch.id], '볼 수 있는 skill 만 차례대로');
    assert.equal(r.skills[0].name, '보고서 규칙'); assert.equal(r.skills[0].command, '보고서규칙');
    assert.equal(r.attachments.length, 1, '묶음 있는 skill 은 문서 첨부로 함께');
    const brief = await A(`${D}/requests/${r.rid}/brief`);
    assert.ok(brief.chat, '요청 내용에 지침 칸');
    assert.match(brief.chat.instructions, /\[skill: 보고서 규칙 \(내 skill\)\]\n표 이름에 근거를 붙인다\./);
    // 문서 대화(main)의 차례에도 고른 skill 이 보인다
    const main = await A(`${D}/chat/threads/main`);
    const turn = main.turns.find((u) => u.rid === r.rid);
    assert.deepEqual(turn.skills.map((k) => k.id), [ks.id, arch.id]);
    // 지시를 못 보는 사람에게는 skill 이름표도 싣지 않는다
    const others = await B.res(`${D}/requests`);
    if (others.ok) { const rb = (others.data.requests || others.data).find?.((x) => x.rid === r.rid); if (rb?.instructionHidden) assert.equal(rb.skills, undefined); }
    // 잘못된 꼴
    assert.equal((await A.res(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: 'x', target: { scope: 'document' }, route: 'queue', skills: [1] } })).status, 400);
    assert.equal((await A.res(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: 'x', target: { scope: 'document' }, route: 'queue', skills: Array(9).fill(ks.id) } })).status, 400);
    // 쓴 횟수 셈(대화 차례와 같게)
    const k2 = (await A('/api/chat/skills')).skills.find((x) => x.id === ks.id);
    assert.ok((k2.uses || 0) >= 1, 'skill 쓴 횟수');
  } finally { await srv.stop(); }
}

test('요청 창 skill — 기관 서식 끔', { timeout: 120000 }, () => run(false));
test('요청 창 skill — 기관 서식 켬', { timeout: 120000 }, () => run(true));
