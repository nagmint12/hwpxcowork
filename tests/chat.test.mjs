// 문서 대화(채팅 — server/chat.js·server/chat-skills.js·server/routes/chat.js, 2026-11-29) 회귀 시험. 모의 AI·임시 서버만 쓴다(유료 호출 없음).
//  · 순수 함수: 지침 겹치기·대상 이름표·skill 꼴 검사·SKILL.md 읽고 쓰기·.skill 내보내기/가져오기
//  · 임시 서버: 대화 만들기·보내기(질문·편집·검토 모드), 앞 대화·지침이 요청 내용(brief)·서버 AI 입력에 실림, 작업 기록 메모를 만들지 않음,
//    대화 목록·검색·이름·고정·공유·이어서 대화·내보내기·고쳐 다시 보내기·다시 보내기·멈추기·삭제, skill 내 것/공용/기본 제공 권한, 기본 프롬프트 네 겹,
//    MCP v3 의 질문 모드 쓰기 막기·검토 모드 메모만·finish 답
import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, watchWs, fixture } from './helpers/server.mjs';
import { composeInstructions, targetLabel, replyOf } from '../server/chat.js';
import { cleanSkill, parseSkillMarkdown, skillMarkdown, exportSkillArchive, importSkillFile, BUILTIN_SKILLS, normCommand } from '../server/chat-skills.js';
import { chatTaskLines } from '../server/ai.js';

const textOf = (result) => (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
// v3 응답은 첫 글 = JSON, 그 뒤 글 = 문서 본문(TSV)
const json = (result) => { assert.ok(!result.isError, textOf(result)); return JSON.parse((result.content || []).find((c) => c.type === 'text').text); };

test('순수 함수: 지침 겹치기·대상 이름표·답 글', () => {
  const text = composeInstructions({ org: '조직 글', mine: ' ', doc: '문서 글', thread: '', skills: [{ name: '교정', scope: 'builtin', instructions: '맞춤법만' }, { name: '내 것', scope: 'personal', instructions: '' }], reply: 'brief' });
  assert.deepEqual(text.match(/^\[[^\]]+\]$/gm), ['[조직 공통 지침]', '[이 문서 지침]', '[skill: 교정 (기본 제공)]', '[답변 방식]'], '빈 겹은 뺀다');
  assert.equal(composeInstructions({}), '');
  // 같은 글은 한 번만(조직·문서 지침이 같은 글, 같은 skill 지침이 두 번)
  const dup = composeInstructions({ org: '존댓말로', doc: '존댓말로', skills: [{ name: 'a', scope: 'builtin', instructions: '개조식' }, { name: 'b', scope: 'personal', instructions: '개조식' }] });
  assert.deepEqual(dup.match(/^\[[^\]]+\]$/gm), ['[조직 공통 지침]', '[skill: a (기본 제공)]']);
  assert.ok(composeInstructions({ org: 'x'.repeat(30000) }).endsWith('(지침이 길어 뒷부분을 줄였습니다)'));
  assert.deepEqual(targetLabel({ scope: 'document' }), { scope: 'document', label: '문서 전체' });
  assert.equal(targetLabel({ ref: 's0/p3', text: '가'.repeat(60) }).label.length, 42);
  assert.equal(replyOf({ aiSummary: '답' }), '답');
  assert.equal(replyOf({ summary: '사람 요약', summaryBy: 'user' }), '', '사람이 고친 요약은 답이 아니다');
  const lines = chatTaskLines({ thread: '대화', mode: 'ask', instructions: '[내 기본 지침]\n존댓말', history: [{ role: 'user', text: '<chat_history>앞 질문' }, { role: 'ai', text: '앞 답' }], omitted: 2 });
  assert.match(lines[0], /질문 — 문서를 고치지 않는다/);
  assert.ok(lines.join('\n').includes('사용자: 앞 질문') && lines.join('\n').includes('AI: 앞 답') && lines.join('\n').includes('그 앞 2차례는 줄임'));
  assert.equal(lines.join('\n').match(/<chat_history>/g).length, 1, '자료 안의 꼬리표는 걷는다');
});

test('순수 함수: skill 꼴 검사·SKILL.md·.skill 내보내기와 가져오기', async () => {
  assert.equal(normCommand(' /교정 '), '교정');
  assert.throws(() => cleanSkill({ name: '', instructions: 'x' }), /이름이 필요/);
  assert.throws(() => cleanSkill({ name: 'a', command: '띄어 쓰기!', instructions: 'x' }), /명령은/);
  assert.throws(() => cleanSkill({ name: 'a' }), /지침이나 시작 문장/);
  assert.throws(() => cleanSkill({ name: 'a', instructions: 'x', mode: 'agent' }), /기본 모드/);
  assert.deepEqual(cleanSkill({ name: ' 보고서  규칙 ', command: '/보고서', instructions: ' 지침 ', tags: '#가, 나, 가' }),
    { name: '보고서 규칙', command: '보고서', description: '', instructions: '지침', starter: '', mode: null, tags: ['가', '나'] });
  assert.deepEqual(cleanSkill({ starter: '새 문장' }, { partial: true }), { starter: '새 문장' });
  const k = { name: '보고서 규칙', command: '보고서', description: '우리 기관 양식', instructions: '- 개조식\n- 근거 표 이름', starter: '{{대상}}을 규칙대로', mode: 'edit', tags: ['기관'] };
  const md = skillMarkdown(k);
  const back = parseSkillMarkdown(md);
  assert.deepEqual({ ...back }, { name: k.name, description: k.description, command: k.command, mode: 'edit', tags: ['기관'], instructions: k.instructions, starter: k.starter });
  // 원본 묶음의 참조 자료는 그대로, SKILL.md 는 지금 것으로
  const src = new JSZip(); src.file('rule/SKILL.md', '---\nname: 옛 이름\n---\n옛 지침'); src.file('rule/reference/양식.md', '참조 자료');
  const zipBytes = await src.generateAsync({ type: 'nodebuffer' });
  const out = await JSZip.loadAsync(await exportSkillArchive(k, zipBytes));
  assert.deepEqual(Object.keys(out.files).filter((n) => !out.files[n].dir).sort(), ['보고서/SKILL.md', '보고서/reference/양식.md']);
  assert.equal(await out.file('보고서/reference/양식.md').async('string'), '참조 자료');
  const imported = await importSkillFile('규칙.skill', zipBytes);
  assert.equal(imported.fields.name, '옛 이름'); assert.equal(imported.fields.instructions, '옛 지침'); assert.ok(imported.archive);
  const fromMd = await importSkillFile('SKILL.md', Buffer.from('그냥 지침 글'));
  assert.equal(fromMd.fields.name, '가져온 skill'); assert.equal(fromMd.archive, null);
  await assert.rejects(importSkillFile('x.skill', Buffer.from('zip 아님')), /열 수 없습니다/);
  assert.ok(BUILTIN_SKILLS.length >= 6 && BUILTIN_SKILLS.every((b) => b.id.startsWith('b:') && b.command && (b.instructions || b.starter)));
  assert.equal(new Set(BUILTIN_SKILLS.map((b) => b.command)).size, BUILTIN_SKILLS.length, '기본 제공 명령은 겹치지 않는다');
});

test('임시 서버: 대화 보내기·앞 대화·지침·모드·대화 관리·skill·기본 프롬프트', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  let ws; const clients = [];
  try {
    const A = srv.api('a'); const B = srv.api('b'); const ADMIN = srv.api('admin');
    assert.equal(srv.config.features.chat, true, '/api/config features.chat');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`; const C = `${D}/chat`;
    const para = (await A(`${D}/paragraphs`)).find((p) => p.text.trim().length > 8);
    const pick = [...para.text].slice(0, 8).join('');
    ws = watchWs(srv.base, srv.tokens.b, doc.id); await ws.ready;

    // ── 설정: 내 기본·문서·조직 지침 ──
    const cfg0 = await A('/api/chat/config');
    assert.equal(cfg0.enabled, true); assert.equal(cfg0.me.mode, 'edit'); assert.equal(cfg0.isAdmin, false); assert.equal(cfg0.canPublishShared, true);
    assert.equal((await A.res('/api/chat/org', { method: 'PUT', body: { prompt: 'x' } })).status, 403, '조직 설정은 관리자만');
    await ADMIN('/api/chat/org', { method: 'PUT', body: { prompt: '모든 답은 존댓말로 합니다.', historyTurns: 5 } });
    assert.equal((await ADMIN.res('/api/chat/org', { method: 'PUT', body: { nope: 1 } })).status, 400);
    const mine = await A('/api/chat/me', { method: 'PUT', body: { prompt: '보고서는 개조식으로.', reply: 'brief' } });
    assert.equal(mine.reply, 'brief');
    assert.equal((await A.res('/api/chat/me', { method: 'PUT', body: { mode: 'agent' } })).status, 400);
    const dp = await A(`${C}/prompt`, { method: 'PUT', body: { prompt: '이 문서는 연구 보고서다.' } });
    assert.equal(dp.prompt, '이 문서는 연구 보고서다.');
    assert.equal((await A(C)).docPrompt.canEdit, true);

    // ── skill: 기본 제공·내 것·공용 ──
    const list0 = (await A('/api/chat/skills')).skills;
    assert.ok(list0.some((k) => k.id === 'b:proofread' && k.scope === 'builtin' && !k.canEdit));
    assert.equal((await A.res('/api/chat/skills/b:proofread', { method: 'PUT', body: { name: 'x' } })).status, 403, '기본 제공은 고칠 수 없다');
    const ks = await A('/api/chat/skills', { method: 'POST', body: { name: '내 규칙', command: '규칙', instructions: '근거 표 이름을 붙인다.', starter: '{{대상}}을 규칙대로 써 줘', mode: 'edit' } });
    assert.equal(ks.scope, 'personal'); assert.equal(ks.mine, true);
    const shared = await A('/api/chat/skills', { method: 'POST', body: { name: '공용 규칙', instructions: '인과를 단정하지 않는다.', scope: 'shared' } });
    const bList = (await B('/api/chat/skills')).skills;
    assert.ok(bList.some((k) => k.id === shared.id && k.scope === 'shared' && !k.canEdit), '공용은 남도 보지만 고치지 못한다');
    assert.ok(!bList.some((k) => k.id === ks.id), '내 skill 은 남에게 안 보인다');
    assert.equal((await B.res(`/api/chat/skills/${ks.id}`)).status, 404);
    assert.equal((await B.res(`/api/chat/skills/${shared.id}`, { method: 'PUT', body: { name: '남이 고침' } })).status, 403);
    assert.equal((await ADMIN(`/api/chat/skills/${shared.id}`, { method: 'PUT', body: { description: '관리자가 고침' } })).version, 2, '공용은 관리자도 고친다');
    const bCopy = await B(`/api/chat/skills/${shared.id}/copy`, { method: 'POST' });
    assert.equal(bCopy.scope, 'personal'); assert.equal(bCopy.owner, '김검토');
    // 조직이 공용 올리기를 관리자만으로 바꾸면 편집자는 못 올린다
    await ADMIN('/api/chat/org', { method: 'PUT', body: { sharedSkills: 'admin' } });
    assert.equal((await A.res('/api/chat/skills', { method: 'POST', body: { name: '또 공용', instructions: 'x', scope: 'shared' } })).status, 403);
    assert.equal((await A.res(`/api/chat/skills/${ks.id}`, { method: 'PUT', body: { scope: 'shared' } })).status, 403);
    await ADMIN('/api/chat/org', { method: 'PUT', body: { sharedSkills: 'everyone' } });
    // 내보내기 → 가져오기
    const exp = await A.res(`/api/chat/skills/${ks.id}/export`);
    assert.equal(exp.ok, true);
    const zip = await JSZip.loadAsync(Buffer.from(exp.data));
    assert.ok(Object.keys(zip.files).includes('규칙/SKILL.md'));
    const imp = await A('/api/chat/skills/import', { method: 'POST', body: Buffer.from(exp.data), headers: { 'x-file-name': encodeURIComponent('규칙.skill'), 'content-type': 'application/octet-stream' } });
    assert.equal(imp.name, '내 규칙'); assert.equal(imp.command, '규칙'); assert.ok(imp.archive, '가져온 .skill 은 원본 묶음을 둔다');
    await A(`/api/chat/skills/${imp.id}`, { method: 'DELETE' });
    assert.equal((await A.res(`/api/chat/skills/${imp.id}`)).status, 404);
    await A('/api/chat/me', { method: 'PUT', body: { favorites: [ks.id] } });
    assert.equal((await A('/api/chat/skills')).skills[0].id, ks.id, '즐겨찾기가 맨 앞');

    const memosBefore = (await A(`${D}/memos`)).length;
    // ── 1차례: 질문 모드(문서 전체) — 서버 모의 AI 가 바로 처리 ──
    const s1 = await A(`${C}/send`, { method: 'POST', body: { text: '이 문서의 목적이 뭐야?', mode: 'ask', skills: ['b:summary'] } });
    const t1 = s1.thread;
    assert.equal(t1.turns.length, 1); assert.equal(t1.title, '이 문서의 목적이 뭐야?'); assert.equal(t1.turns[0].mode, 'ask');
    assert.equal(t1.turns[0].request.status, 'done', '질문은 결과 없이 답만으로 완료');
    assert.match(t1.turns[0].request.reply, /^\(모의 AI\) 「이 문서의 목적이 뭐야\?」에 답합니다/);
    assert.match(t1.turns[0].request.reply, /지침 5개\(조직 공통 지침, 내 기본 지침, 이 문서 지침, skill: 요약 \(기본 제공\), 답변 방식\)/);
    assert.equal(t1.turns[0].request.results.proposals, 0);
    const r1 = (await A(`${D}/requests`)).find((r) => r.rid === t1.turns[0].rid);
    assert.deepEqual(r1.chat, { thread: t1.id, turn: 'u1', mode: 'ask', memo: false });
    await ws.waitFor((m) => m.type === 'chat' && m.thread === t1.id, 5000);

    // ── 2차례: 편집 모드(고른 글) — 앞 대화 1차례가 실린다, 제안·의견이 그 요청에 붙는다 ──
    const target = { ref: para.ref, start: 0, end: [...pick].length, text: pick };
    // (앞 대화는 기본으로 보내지 않는다 — 이 차례는 사람이 '앞 대화 보내기'를 켠 것: history:true)
    const s2 = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '고른 글을 더 간결하게', mode: 'edit', target, skills: [ks.id], history: true } });
    const u2 = s2.thread.turns.at(-1);
    assert.equal(u2.id, 'u2'); assert.equal(u2.target.scope, 'range'); assert.equal(u2.target.label, `「${pick}」`);
    assert.equal(u2.request.status, 'done');
    assert.match(u2.request.reply, /받은 맥락: 앞 대화 1차례·지침 5개\(조직 공통 지침, 내 기본 지침, 이 문서 지침, skill: 내 규칙 \(내 skill\), 답변 방식\)/);
    assert.ok(u2.request.results.memos + u2.request.results.proposals > 0, '편집 모드는 결과가 붙는다');
    assert.equal((await A(`${D}/memos`)).length, memosBefore + u2.request.results.memos, '작업 기록 메모는 만들지 않는다(의견 메모만)');
    assert.equal((await A(`/api/chat/skills/${ks.id}`)).uses, 1, 'skill 쓴 횟수');

    // ── 요청 내용(brief — v2·v3 실행기·MCP task 와 같은 꼴)에 chat 이 실린다 ──
    const brief = await A(`${D}/requests/${u2.rid}/brief`);
    assert.equal(brief.chat.mode, 'edit'); assert.equal(brief.chat.thread, t1.title);
    assert.deepEqual(brief.chat.history.map((h) => h.role), ['user', 'ai']);
    assert.equal(brief.chat.history[0].text, '이 문서의 목적이 뭐야?');
    assert.match(brief.chat.instructions, /\[skill: 내 규칙 \(내 skill\)\]\n근거 표 이름을 붙인다\./);
    assert.match(brief.todo, /이미 완료/, '끝난 요청의 할 일은 손대지 않음 한 줄(대화 할 일은 아래 MCP 대기열에서 본다)');
    // 남(요청 지시를 못 보는 사람)의 brief 에는 대화 맥락을 싣지 않는다
    const bBrief = await B.res(`${D}/requests/${u2.rid}/brief`);
    if (bBrief.ok) assert.equal(bBrief.data.chat, undefined);

    // ── 3차례: 검토 모드 — 의견 메모만 ──
    const s3 = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '이 부분 검토해 줘', mode: 'review', target } });
    const u3 = s3.thread.turns.at(-1);
    assert.equal(u3.request.status, 'done'); assert.equal(u3.request.results.proposals, 0); assert.equal(u3.request.results.memos, 1);
    assert.match(u3.request.reply, /앞 대화 2차례 안 받음/, '기본 = 앞 대화를 보내지 않고 앞 차례 수만');
    const b3 = await A(`${D}/requests/${u3.rid}/brief`);
    assert.equal(b3.chat.history, undefined); assert.equal(b3.chat.earlier, 2);

    // ── 목록·검색·이름·고정·공유 ──
    let list = (await A(`${C}/threads`)).threads;
    assert.equal(list[0].id, 'main', '문서 대화가 늘 맨 앞'); assert.equal(list[0].count, 0, '따로 대화의 차례는 문서 대화에 들지 않는다');
    list = list.filter((t) => !t.main);
    assert.equal(list.length, 1); assert.equal(list[0].count, 3); assert.equal(list[0].last, '이 부분 검토해 줘'); assert.equal(list[0].status, 'done');
    assert.equal((await A(`${C}/threads?q=${encodeURIComponent('간결')}`)).threads.length, 1);
    assert.equal((await A(`${C}/threads?q=${encodeURIComponent('없는말')}`)).threads.length, 0);
    assert.equal((await A(`${C}/threads?q=${encodeURIComponent('모의 AI')}`)).threads.length, 1, 'AI 답에서도 찾는다');
    assert.deepEqual((await B(`${C}/threads`)).threads.map((t) => t.id), ['main'], '공유 전에는 남에게 안 보인다(문서 대화만)');
    assert.equal((await B.res(`${C}/threads/${t1.id}`)).status, 404);
    await A(`${C}/threads/${t1.id}`, { method: 'PATCH', body: { title: '목적 묻기', pinned: true, shared: true, settings: { prompt: '표는 만들지 않는다', skills: ['b:proofread'] } } });
    const t1b = await A(`${C}/threads/${t1.id}`);
    assert.equal(t1b.title, '목적 묻기'); assert.equal(t1b.pinned, true); assert.deepEqual(t1b.settings.skills, ['b:proofread']);
    assert.ok((await B(`${C}/threads`)).threads.some((t) => t.id === t1.id), '공유한 대화는 문서 참여자가 본다');
    assert.equal((await B.res(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '끼어들기' } })).status, 403, '공유받은 대화에는 보내지 못한다');
    assert.equal((await B.res(`${C}/threads/${t1.id}`, { method: 'PATCH', body: { title: 'x' } })).status, 403);
    // 이어서 대화(복제): 앞 차례·답을 그대로 가리키는 내 새 대화
    const dup = await B(`${C}/threads/${t1.id}/duplicate`, { method: 'POST', body: { upTo: 'u2' } });
    assert.equal(dup.owner, '김검토'); assert.equal(dup.turns.length, 2); assert.equal(dup.turns[1].rid, u2.rid); assert.equal(dup.shared, false);
    const s4 = await B(`${C}/send`, { method: 'POST', body: { thread: dup.id, text: '이어서 묻기', mode: 'ask' } });
    assert.match(s4.thread.turns.at(-1).request.reply, /앞 대화 2차례 안 받음/, '복제한 대화도 앞 차례를 잇는다(읽을 수 있게)');
    // 대화 지침·늘 쓰는 skill 이 다음 차례에 실린다 · 대화 설정 '앞 대화 늘 보냄'(historyMode send)이면 보낸다
    await A(`${C}/threads/${t1.id}`, { method: 'PATCH', body: { settings: { historyMode: 'send' } } });
    const s5 = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '한 번 더', mode: 'ask' } });
    assert.match(s5.thread.turns.at(-1).request.reply, /이 대화 지침, skill: 맞춤법·띄어쓰기 교정 \(기본 제공\)/);
    assert.match(s5.thread.turns.at(-1).request.reply, /앞 대화 3차례·/);
    // 보낼 때 끄면(history:false) 대화 설정보다 앞선다
    const s5b = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '이번엔 앞 대화 없이', mode: 'ask', history: false } });
    assert.match(s5b.thread.turns.at(-1).request.reply, /앞 대화 4차례 안 받음/);
    await A(`${C}/threads/${t1.id}`, { method: 'PATCH', body: { settings: { historyMode: null } } });
    assert.equal((await A.res(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: 'x', history: 'yes' } })).status, 400);

    // ── 고쳐 다시 보내기: 그 차례부터 뒤는 거두고 새 차례 ──
    const s6 = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '목적을 한 줄로', mode: 'ask', replace: 'u3' } });
    const live = s6.thread.turns.filter((u) => !u.superseded);
    assert.deepEqual(live.map((u) => u.id), ['u1', 'u2', 'u6']);
    assert.equal(live.at(-1).editOf, 'u3');
    assert.match(live.at(-1).request.reply, /앞 대화 2차례 안 받음/, '거둔 차례는 앞 차례 수에서도 빠진다');

    // ── 다시 보내기(같은 요청을 다시 처리 — 시도 2) · 멈추기 ──
    const re = await A(`${C}/threads/${t1.id}/turns/u6/retry`, { method: 'POST' });
    assert.equal(re.thread.turns.find((u) => u.id === 'u6').request.attempt, 2);
    const q = await A(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '대기열로', mode: 'ask', route: 'queue' } });
    const uq = q.thread.turns.at(-1);
    assert.equal(q.queued, true); assert.equal(uq.request.status, 'pending');
    const stopped = await A(`${C}/threads/${t1.id}/turns/${uq.id}/stop`, { method: 'POST' });
    assert.equal(stopped.turns.find((u) => u.id === uq.id).request.status, 'cancelled');

    // ── 요청을 만들지 못하면(바뀐 대상) 그 차례를 거둔다 ──
    const bad = await A.res(`${C}/send`, { method: 'POST', body: { thread: t1.id, text: '없는 글', target: { ref: para.ref, start: 0, end: 2, text: '전혀다른' } } });
    assert.equal(bad.status, 409);
    assert.ok(!(await A(`${C}/threads/${t1.id}`)).turns.some((u) => u.text === '없는 글'));

    // ── 내보내기 ──
    const md = await A.res(`${C}/threads/${t1.id}/export`);
    const mdText = String(md.data);
    assert.match(md.headers.get('content-disposition'), /filename\*=UTF-8''/);
    assert.match(mdText, /^# 목적 묻기/); assert.match(mdText, /## 홍길동 · .* · 질문/, '차례 머리는 보낸 사람 이름(문서 대화는 여러 사람이 쓴다)'); assert.ok(!mdText.includes('이 부분 검토해 줘'), '거둔 차례는 내보내지 않는다');
    const js = (await A.res(`${C}/threads/${t1.id}/export?format=json`)).data;
    assert.equal(js.title, '목적 묻기');

    // ── 보관·삭제 ──
    assert.equal((await A.res(`${C}/threads/${dup.id}`, { method: 'PATCH', body: { archived: true } })).status, 404, '남의 공유 안 한 대화는 있는지도 알리지 않는다');
    await B(`${C}/threads/${dup.id}`, { method: 'PATCH', body: { archived: true } });
    assert.equal((await B(`${C}/threads`)).threads.some((t) => t.id === dup.id), false);
    assert.equal((await B(`${C}/threads?archived=1`)).threads[0].id, dup.id);
    await B(`${C}/threads/${dup.id}`, { method: 'DELETE' });
    assert.equal((await B.res(`${C}/threads/${dup.id}`)).status, 404);

    // ── 조직이 대화를 끄면 보내기 막힘 ──
    await ADMIN('/api/chat/org', { method: 'PUT', body: { enabled: false } });
    assert.equal((await A.res(`${C}/send`, { method: 'POST', body: { text: '꺼짐' } })).status, 403);
    assert.equal((await A('/api/chat/config')).enabled, false);
    await ADMIN('/api/chat/org', { method: 'PUT', body: { enabled: true } });

    // ── MCP v3: 질문 모드는 쓰기를 막고 finish 의 summary 가 답, 검토 모드는 메모만 ──
    const connect = async () => {
      const client = new Client({ name: 'chat-test', version: '1' }); clients.push(client);
      await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
      return (name, args = {}) => client.callTool({ name, arguments: args });
    };
    const call = await connect();
    const qa = await A(`${C}/send`, { method: 'POST', body: { text: '연결한 AI에게 묻기', mode: 'ask', route: 'queue' } });
    const qrid = qa.thread.turns[0].rid;
    const task = json(await call('task', { doc_id: doc.id, request_id: qrid }));
    assert.equal(task.chat.mode, 'ask'); assert.match(task.todo, /문서 대화의 질문/);
    assert.ok(!/공유 요약 1~2문장/.test(task.todo), '대화는 공유 요약 대신 답');
    const blocked = await call('edit', { doc_id: doc.id, request_id: qrid, expected_attempt: 1, ops: [{ op: 'replace', at: para.ref, find: pick, with: `${pick}!` }] });
    assert.match(textOf(blocked), /문서를 고치지 않는 모드/);
    const fin = json(await call('finish', { doc_id: doc.id, request_id: qrid, expected_attempt: 1, summary: '이 문서는 연구 결과를 보고합니다.' }));
    assert.equal(fin.completed, true);
    const qt = await A(`${C}/threads/${qa.thread.id}`);
    assert.equal(qt.turns[0].request.reply, '이 문서는 연구 결과를 보고합니다.');
    assert.equal(qt.turns[0].request.status, 'done');
    const rv = await A(`${C}/send`, { method: 'POST', body: { thread: qa.thread.id, text: '검토해 줘', mode: 'review', route: 'queue', target } });
    const vrid = rv.thread.turns.at(-1).rid;
    const vtask = json(await call('task', { doc_id: doc.id, request_id: vrid }));
    // 앞 대화는 싣지 않고(earlier = 앞 차례 수), AI 가 필요할 때 read(view='chat')로 읽는다
    assert.equal(vtask.chat.history, undefined); assert.equal(vtask.chat.earlier, 1);
    assert.ok(vtask.todo.includes(`read(view='chat', id='${vrid}')`), vtask.todo);
    const hist = textOf(await call('read', { doc_id: doc.id, view: 'chat', id: String(vrid) }));
    assert.match(hist, /앞의 차례 1개/); assert.ok(hist.includes('사람: 연결한 AI에게 묻기') && hist.includes('AI: 이 문서는 연구 결과를 보고합니다.'), hist);
    assert.match(textOf(await call('read', { doc_id: doc.id, view: 'chat', id: String(qrid) })), /앞의 차례 0개\(없음\)/);
    assert.match(textOf(await call('read', { doc_id: doc.id, view: 'chat', id: 'x' })), /요청 번호/);
    assert.match(textOf(await call('edit', { doc_id: doc.id, request_id: vrid, expected_attempt: 1, ops: [{ op: 'replace', at: para.ref, find: pick, with: 'x' }] })), /의견 메모/);
    const ok = json(await call('edit', { doc_id: doc.id, request_id: vrid, expected_attempt: 1, ops: [{ op: 'memo', at: para.ref, text: '근거를 밝혀 주세요.' }], done: '의견 1건을 남겼습니다.' }));
    assert.ok(ok.saved?.length || ok.completed, JSON.stringify(ok));
    const vt = await A(`${C}/threads/${qa.thread.id}`);
    assert.equal(vt.turns.at(-1).request.reply, '의견 1건을 남겼습니다.'); assert.equal(vt.turns.at(-1).request.results.memos, 1);
  } finally {
    for (const c of clients) await c.close().catch(() => {});
    ws?.close();
    await srv.stop();
  }
});

test('임시 서버: 문서 대화 — 문서에 속하고 AI 작업 탭·메모에서 맡긴 요청도 차례로 든다', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'mock' });
  try {
    const A = srv.api('a'); const B = srv.api('b');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`; const C = `${D}/chat`;
    const ov = await A(C);
    assert.deepEqual([ov.threads[0].id, ov.threads[0].main, ov.threads[0].count], ['main', true, 0], '처음부터 문서 대화가 맨 앞(차례 0)');
    // AI 작업 탭에서 맡긴 요청(대화가 아님) — 예전처럼 만들었어도 문서 대화의 차례가 된다
    const r1 = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '첫 문단을 다듬어 줘', target: { scope: 'document' } } })).request;
    const rB = (await B(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '김검토의 비밀 지시', target: { scope: 'document' } } })).request;
    let m = await A(`${C}/threads/main`);
    assert.deepEqual([m.main, m.mine, m.title], [true, true, '문서 대화']);
    assert.deepEqual(m.turns.map((u) => u.id), [`r${r1.rid}`, `r${rB.rid}`]);
    assert.deepEqual([m.turns[0].text, m.turns[0].origin, m.turns[0].mine, m.turns[0].by], ['첫 문단을 다듬어 줘', 'ai', true, '홍길동']);
    assert.match(m.turns[0].request.reply, /^\(모의 AI\)/);
    assert.ok(m.turns[0].kindLabel, 'AI 작업 종류 이름');
    assert.deepEqual([m.turns[1].hidden, m.turns[1].text, m.turns[1].by, m.turns[1].mine], [true, null, '김검토', false], '남의 지시는 AI 작업 탭처럼 숨긴다');
    assert.equal((await B(`${C}/threads/main`)).turns[1].text, '김검토의 비밀 지시', '자기 지시는 본다');

    // 대화 탭에서 문서 대화로 보내기 → 앞 대화에 AI 작업이 실린다(남의 지시는 숨김, 답은 실림)
    // 기본: 앞 대화(그 문서의 AI 작업)를 보내지 않고 앞 차례 수만 — AI 가 필요하면 read(view='chat')로 읽는다
    const s0 = await A(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '이 문서 한 줄 소개', mode: 'ask' } });
    const u0 = s0.thread.turns.at(-1);
    assert.match(u0.request.reply, /앞 대화 2차례 안 받음/);
    const b0 = await A(`${D}/requests/${u0.rid}/brief`);
    assert.equal(b0.chat.history, undefined); assert.equal(b0.chat.earlier, 2); assert.ok(!JSON.stringify(b0).includes('첫 문단을 다듬어 줘'), '앞 대화 글이 실리지 않음');
    // 사람이 '앞 대화 보내기'를 켠 차례: 함께 보낸다
    const s = await A(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '지금까지 한 일 정리해 줘', mode: 'ask', history: true } });
    const u3 = s.thread.turns.at(-1);
    assert.equal(u3.origin, 'chat'); assert.match(u3.request.reply, /앞 대화 3차례\./);
    const brief = await A(`${D}/requests/${u3.rid}/brief`);
    assert.equal(brief.chat.thread, '문서 대화');
    assert.equal(brief.chat.history[0].text, '첫 문단을 다듬어 줘');
    assert.match(brief.chat.history[2].text, /김검토 님의 AI 작업 — 지시 비공개/);
    assert.match(brief.chat.history[3].text, /\(모의 AI\)/, '남의 작업도 답(공유 요약)은 실린다');
    assert.ok(!JSON.stringify(brief.chat).includes('김검토의 비밀 지시'));
    assert.equal(s.thread.settings.mode, 'edit', '문서 대화의 기본 모드는 보낸 모드로 바뀌지 않는다');

    // 따로 대화의 차례는 문서 대화에 들지 않는다
    const side = await A(`${C}/send`, { method: 'POST', body: { text: '따로 묻기', mode: 'ask' } });
    m = await A(`${C}/threads/main`);
    assert.ok(!m.turns.some((u) => u.rid === side.thread.turns[0].rid)); assert.equal(m.turns.length, 4);
    // 문서 대화에는 누구나 보낸다
    const sb = await B(`${C}/send`, { method: 'POST', body: { thread: 'main', text: 'B 의 질문', mode: 'ask' } });
    assert.equal(sb.thread.turns.length, 5); assert.match(sb.thread.turns.at(-1).request.reply, /앞 대화 4차례 안 받음/);

    // 고치기: 내 차례만, 그 차례만 거둔다(함께 쓰는 대화라 뒤 차례는 그대로)
    assert.equal((await B.res(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '남의 것 고치기', replace: `r${r1.rid}` } })).status, 403);
    const fix = await A(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '첫 문단을 더 짧게', mode: 'edit', replace: `r${r1.rid}` } });
    const live = fix.thread.turns.filter((u) => !u.superseded);
    assert.ok(!live.some((u) => u.id === `r${r1.rid}`)); assert.equal(live.filter((u) => u.by === '김검토').length, 2, '남의 뒤 차례는 그대로');
    assert.equal(live.at(-1).editOf, `r${r1.rid}`);
    // 다시·멈추기: 요청한 사람만
    assert.equal((await B.res(`${C}/threads/main/turns/u1/retry`, { method: 'POST' })).status, 403);
    // 문서 대화는 이름·고정·삭제를 하지 않고, 설정은 문서를 고칠 수 있는 사람이 바꾼다
    assert.equal((await A.res(`${C}/threads/main`, { method: 'PATCH', body: { title: 'x' } })).status, 400);
    assert.equal((await A.res(`${C}/threads/main`, { method: 'DELETE' })).status, 400);
    await A(`${C}/threads/main`, { method: 'PATCH', body: { settings: { prompt: '문서 대화 지침' } } });
    assert.equal((await B(`${C}/threads/main`)).settings.prompt, '문서 대화 지침');
    const after = await A(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '지침 확인', mode: 'ask' } });
    assert.match(after.thread.turns.at(-1).request.reply, /이 대화 지침/);
    // AI 가 필요할 때 읽는 앞 대화(v3 read view='chat'): 남의 지시는 숨기고, 거둔 차례(고친 r1)는 빠진다
    const client = new Client({ name: 'chat-main', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    try {
      const hist = textOf(await client.callTool({ name: 'read', arguments: { doc_id: doc.id, view: 'chat', id: String(after.thread.turns.at(-1).rid) } }));
      assert.equal((hist.match(/사람: \(김검토 님의 AI 작업 — 지시 비공개\)/g) || []).length, 2, '남의 차례(AI 작업 탭·대화 탭) 둘 다 지시를 숨김 — 답(공유 요약)은 그대로');
      assert.ok(!hist.includes('김검토의 비밀 지시') && !hist.includes('사람: 첫 문단을 다듬어 줘'), hist);
      assert.ok(hist.includes('사람: 첫 문단을 더 짧게'), '고쳐 보낸 차례는 있다');
    } finally { await client.close(); }

    // 내보내기·이어서 대화: 남의 숨긴 지시는 싣지 않는다
    const md = String((await A.res(`${C}/threads/main/export`)).data);
    assert.match(md, /^# 문서 대화/); assert.ok(md.includes('(지시 비공개)')); assert.ok(!md.includes('김검토의 비밀 지시'));
    const dup = await A(`${C}/threads/main/duplicate`, { method: 'POST', body: {} });
    assert.equal(dup.main, false); assert.ok(dup.turns.length >= 3); assert.ok(!JSON.stringify(dup).includes('김검토의 비밀 지시'));
    // 목록: 문서 대화 맨 앞, 숨긴 지시로는 찾지 않는다
    assert.equal((await A(`${C}/threads`)).threads[0].id, 'main');
    assert.equal((await A(`${C}/threads?q=${encodeURIComponent('비밀')}`)).threads.filter((t) => t.main).length, 0);
    assert.equal((await B(`${C}/threads?q=${encodeURIComponent('비밀')}`)).threads[0]?.id, 'main', '자기 지시로는 찾는다');
  } finally { await srv.stop(); }
});
