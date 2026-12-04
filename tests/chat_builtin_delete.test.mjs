// 기본 제공 skill 삭제·되살리기(2026-12-04 사용자 지시 '서버엔진이 기본적으로 제공하는 기본 skill을 삭제 가능하도록 해줘 (예: /공문체, /검토 등)').
//  · 관리자 삭제 = 서버 전체(<dataDir>/chat/builtins.json), 그 밖 = 나만 숨김(<dataDir>/chat/users/<해시>.builtins.json) — 둘 다 되살릴 수 있다
//  · 빠진 skill 은 목록·getSkill·resolveSkills(대화 차례·늘 쓰는 skill·A2 지침)에서 빠진다. 지난 차례는 저장된 이름 그대로, 이미 만든 요청의 지침은 그대로
//  · 삭제한 것이 없으면 목록 응답은 기능 전과 같다(파일을 만들지 않는다), 기관 서식 기본 skill 은 기능이 켜졌을 때만 지울 수 있다
// 모의 AI·임시 서버만 쓴다(유료 호출 없음).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const ids = (list) => list.map((k) => k.id);

test('임시 서버(기관 서식 켬): 관리자 삭제 = 모두에게서 · 편집자 삭제 = 나만 · 되살리기 · 지난 차례·요청 · 권한', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  try {
    const A = srv.api('a'); const B = srv.api('b'); const ADMIN = srv.api('admin');
    const chatDir = path.join(srv.dataDir, 'chat');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`; const C = `${D}/chat`;

    // ── 삭제 전: 목록에 모두 있고 빠진 목록은 비었고, 파일을 만들지 않는다 ──
    const base = (await A('/api/chat/skills')).skills;
    for (const id of ['b:official', 'b:review', 'b:translate', 'b:agency-learn', 'b:agency-relearn', 'b:agency-macro']) assert.ok(ids(base).includes(id), `처음 목록에 ${id}`);
    assert.deepEqual((await A('/api/chat/builtins/removed')).removed, []);
    assert.equal(fs.existsSync(path.join(chatDir, 'builtins.json')), false, '삭제 전에는 서버 전체 파일 없음');
    const before = JSON.stringify(await B('/api/chat/skills'));

    // ── 지난 차례: /검토 로 보낸 차례(삭제 전) ──
    const s1 = await A(`${C}/send`, { method: 'POST', body: { text: '이 문서 검토해 줘', mode: 'review', skills: ['b:review'], route: 'queue' } });
    const t1 = s1.thread; const u1 = t1.turns.at(-1);
    assert.deepEqual(u1.skills.map((k) => k.id), ['b:review']);
    const brief1 = await A(`${D}/requests/${u1.rid}/brief`);
    assert.match(brief1.chat.instructions, /\[skill: 내용 검토 의견 \(기본 제공\)\]/, '삭제 전 요청 지침에 /검토');

    // ── 권한·잘못된 id ──
    assert.equal((await A.res('/api/chat/skills/b:nope', { method: 'DELETE' })).status, 404, '모르는 기본 skill id');
    assert.equal((await A.res('/api/chat/skills/b:nope/restore', { method: 'POST' })).status, 404);
    assert.equal((await A.res('/api/chat/skills/b:review/restore', { method: 'POST' })).status, 404, '삭제하지 않은 것은 되살릴 것이 없다');
    assert.equal((await A.res('/api/chat/skills/b:review', { method: 'PUT', body: { name: 'x' } })).status, 403, '고치기는 여전히 막힘');

    // ── 편집자 A: /공문체 를 나만 숨김 ──
    const delA = await A('/api/chat/skills/b:official', { method: 'DELETE' });
    assert.deepEqual(delA, { deleted: 'b:official', builtin: 'me' });
    assert.ok(!ids((await A('/api/chat/skills')).skills).includes('b:official'), 'A 목록에서 빠짐');
    assert.ok(ids((await B('/api/chat/skills')).skills).includes('b:official'), 'B 에게는 그대로');
    assert.equal(JSON.stringify(await B('/api/chat/skills')), before, '남의 숨김은 B 의 목록을 바꾸지 않는다');
    assert.equal((await A.res('/api/chat/skills/b:official')).status, 404, 'A 는 getSkill 도 404');
    assert.equal((await B.res('/api/chat/skills/b:official')).status, 200);
    const remA = (await A('/api/chat/builtins/removed')).removed;
    assert.equal(remA.length, 1);
    assert.equal(remA[0].id, 'b:official'); assert.equal(remA[0].removedBy, 'me'); assert.equal(remA[0].canRestore, true); assert.equal(remA[0].command, '공문체');
    assert.deepEqual((await B('/api/chat/builtins/removed')).removed, []);
    assert.equal(fs.existsSync(path.join(chatDir, 'builtins.json')), false, '편집자 삭제는 서버 전체 파일을 쓰지 않는다');
    // 숨긴 것을 고른 보내기·늘 쓰는 skill 은 조용히 건너뛴다(차례 기록에도 없음)
    const s2 = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '다듬어 줘', mode: 'edit', skills: ['b:official'], route: 'queue' } });
    assert.deepEqual(s2.thread.turns.at(-1).skills, [], '숨긴 skill 은 차례에 붙지 않는다');
    // 다시 삭제해도 같은 답(한 번만 적힘)
    await A('/api/chat/skills/b:official', { method: 'DELETE' });
    assert.equal((await A('/api/chat/builtins/removed')).removed.length, 1);
    // 되살리기
    const resA = await A('/api/chat/skills/b:official/restore', { method: 'POST' });
    assert.equal(resA.restored, 'b:official'); assert.equal(resA.skill.id, 'b:official'); assert.equal(resA.skill.scope, 'builtin');
    assert.ok(ids((await A('/api/chat/skills')).skills).includes('b:official'), 'A 목록에 다시');
    assert.deepEqual((await A('/api/chat/builtins/removed')).removed, []);

    // ── 관리자: /검토 를 모두에게서 삭제 ──
    const delAdm = await ADMIN('/api/chat/skills/b:review', { method: 'DELETE' });
    assert.deepEqual(delAdm, { deleted: 'b:review', builtin: 'server' });
    const stored = JSON.parse(fs.readFileSync(path.join(chatDir, 'builtins.json'), 'utf8'));
    assert.deepEqual(stored.removed.map((x) => [x.id, x.by]), [['b:review', '관리자']]);
    for (const who of [A, B, ADMIN]) assert.ok(!ids((await who('/api/chat/skills')).skills).includes('b:review'), '모두의 목록에서 빠짐');
    assert.equal((await B.res('/api/chat/skills/b:review')).status, 404);
    assert.equal((await B.res('/api/chat/skills/b:review', { method: 'DELETE' })).status, 404, '이미 모두에게서 빠진 것을 편집자가 또 숨길 수 없다');
    assert.equal((await B.res('/api/chat/skills/b:review/copy', { method: 'POST' })).status, 404, '빠진 것은 복사도 안 됨');
    const remB = (await B('/api/chat/builtins/removed')).removed;
    assert.deepEqual(remB.map((x) => [x.id, x.removedBy, x.canRestore, x.by]), [['b:review', 'server', false, '관리자']], '편집자에게는 되살릴 수 없는 항목으로');
    assert.equal((await B.res('/api/chat/skills/b:review/restore', { method: 'POST' })).status, 403, '관리자가 지운 것은 관리자만 되살린다');
    assert.deepEqual((await ADMIN('/api/chat/builtins/removed')).removed.map((x) => [x.id, x.canRestore]), [['b:review', true]]);

    // 지난 차례는 저장된 이름 그대로 보이고, 이미 만든 요청의 지침도 그대로(대기열 요청이 계속 처리됨)
    const t1b = await A(`${C}/threads/${t1.id}`);
    const old = t1b.turns.find((u) => u.id === u1.id);
    assert.deepEqual(old.skills.map((k) => [k.id, k.name]), [['b:review', '내용 검토 의견']], '지난 차례의 skill 이름');
    const brief1b = await A(`${D}/requests/${u1.rid}/brief`);
    assert.match(brief1b.chat.instructions, /\[skill: 내용 검토 의견 \(기본 제공\)\]/, '이미 만든 요청의 지침은 그대로');
    // 대화의 늘 쓰는 skill 에 걸어 둔 것도 건너뛴다(새 차례 지침에 없음, 설정 저장 때 빠짐)
    const pinned = await A(`${C}/threads/${t1.id}`, { method: 'PATCH', body: { settings: { skills: ['b:review', 'b:summary'] } } });
    assert.deepEqual(pinned.settings.skills, ['b:summary'], '빠진 skill 은 늘 쓰는 skill 로 걸리지 않는다');
    const s3 = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '요약해 줘', mode: 'ask', skills: ['b:review'], route: 'queue' } });
    const u3 = s3.thread.turns.at(-1);
    assert.deepEqual(u3.skills.map((k) => k.id), ['b:summary']);
    const brief3 = await A(`${D}/requests/${u3.rid}/brief`);
    assert.doesNotMatch(brief3.chat.instructions, /내용 검토 의견/);
    assert.match(brief3.chat.instructions, /\[skill: 요약 \(기본 제공\)\]/);

    // 결정 A2(문서 대화 main 의 늘 쓰는 skill 이 AI 작업 탭 요청에도): 빠진 skill 은 싣지 않는다
    await A(`${C}/threads/main`, { method: 'PATCH', body: { settings: { skills: ['b:translate'] } } });
    const r1 = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '첫 문단을 다듬어 줘', target: { scope: 'document' }, route: 'queue' } })).request;
    assert.match(JSON.stringify(await A(`${D}/requests/${r1.rid}/brief`)), /영어로 번역/, '삭제 전 A2 지침에 /번역');
    await ADMIN('/api/chat/skills/b:translate', { method: 'DELETE' });
    assert.doesNotMatch(JSON.stringify(await A(`${D}/requests/${r1.rid}/brief`)), /영어로 번역/, '삭제 뒤 A2 지침에서 빠짐');
    assert.equal((await A(`${C}/threads/main`)).settings.skills.length, 1, '대화 설정의 id 는 그대로 둔다(되살리면 다시 쓰인다)');

    // ── 기관 서식 기본 skill 도 지울 수 있다(편집자 = 나만) ──
    assert.deepEqual(await A('/api/chat/skills/b:agency-learn', { method: 'DELETE' }), { deleted: 'b:agency-learn', builtin: 'me' });
    assert.ok(!ids((await A('/api/chat/skills')).skills).includes('b:agency-learn'));
    assert.ok(ids((await B('/api/chat/skills')).skills).includes('b:agency-learn'));
    assert.deepEqual((await A('/api/chat/builtins/removed')).removed.map((x) => x.id).sort(), ['b:agency-learn', 'b:review', 'b:translate'].sort());

    // ── 관리자 되살리기 → 모두에게 다시 ──
    const back = await ADMIN('/api/chat/skills/b:review/restore', { method: 'POST' });
    assert.equal(back.restored, 'b:review');
    for (const who of [A, B]) assert.ok(ids((await who('/api/chat/skills')).skills).includes('b:review'));
    await ADMIN('/api/chat/skills/b:translate/restore', { method: 'POST' });
    assert.match(JSON.stringify(await A(`${D}/requests/${r1.rid}/brief`)), /영어로 번역/, '되살리면 A2 지침에 다시');
    await A('/api/chat/skills/b:agency-learn/restore', { method: 'POST' });
    assert.equal(JSON.stringify(await B('/api/chat/skills')), before, '모두 되살리면 B 의 목록이 처음과 같다');
    assert.deepEqual((await ADMIN('/api/chat/builtins/removed')).removed, []);
  } finally { await srv.stop(); }
});

test('임시 서버(기관 서식 끔): 기관 서식 기본 skill id 는 모르는 id(404) · 일반 기본 skill 은 지워진다', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const A = srv.api('a');
    assert.equal((await A.res('/api/chat/skills/b:agency-learn', { method: 'DELETE' })).status, 404, '꺼진 기능의 skill 은 지울 것이 없다');
    assert.equal((await A.res('/api/chat/skills/b:agency-learn/restore', { method: 'POST' })).status, 404);
    await A('/api/chat/skills/b:proofread', { method: 'DELETE' });
    assert.ok(!ids((await A('/api/chat/skills')).skills).includes('b:proofread'));
    assert.deepEqual((await A('/api/chat/builtins/removed')).removed.map((x) => x.id), ['b:proofread']);
    assert.equal((await srv.api(null).res('/api/chat/builtins/removed')).status, 401, '로그인 필요');
  } finally { await srv.stop(); }
});
