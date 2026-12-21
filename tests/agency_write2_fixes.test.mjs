// [hwpx-cowork] 2026-12-19 기관서식 2차 작성 평가 뒤 서버 도구 고침(artifacts/agency-write2-20261219/REPORT.md):
//   ① 12-18 판 SKILL.md 에 남은 없앤 writing 칸 안내 → AI 에게 보일 때 지금 문장으로(server/retired-writing.js — 서버가 적던 문장만)
//   ② insert_document 에 새 table op 의 edits 를 주면 거절 글에 fill 의 table_edit 길(server/mcp2/ops.js KEY_WAYS)
//   ③ read 의 status 를 받지 않는 보기에 주면 BAD_ARGS(조용히 무시하지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import { retireWritingText } from '../server/retired-writing.js';
import { parseOps } from '../server/mcp2/ops.js';
import { checkFixtureBytes } from './helpers/format-check-fixture.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';

test('① 없앤 writing 안내만 지금 문장으로 바꾼다', () => {
  const old = '- 역할별 작성 관례(예시별 관찰과 근거 주소). 새 글의 앞 공백·끝 문장부호는 insert 문단의 writing:{attachment_id:<이 skill 첨부>, role, example?, fields?}, 새 표 주석의 끝 문장부호는 table의 notes_writing:{attachment_id, role, example?}으로 적용한다. 명시한 날짜에 writing.dates:[{find:"{{날짜}}",date:"2028-02-29"}]를 쓸 수 있다. 글머리와 끝맺음은 새 글을 쓸 때 문맥과 함께 참고한다. \'간격·공백\'(예시 합 관찰 수)의 새 쪽·앞뒤 빈 문단·번호 꼴·글자 벌림도 같은 writing 이 근거가 일치할 때 맞춘다(이 문서에 지정한 skill 이면 attachment_id 생략 가능).';
  const now = retireWritingText(old);
  assert.doesNotMatch(now, /writing/u, now);
  assert.match(now, /이 관찰대로 글에 쓴다\./u);
  assert.match(now, /그 역할 스타일로 넣은 문단에 서버가 근거가 일치할 때 맞추고/u);
  const blank = "  · 넣는 길: {text:'', style:<그 크기의 빈 줄 스타일>} 또는 {text:'', format:{char:{sizePt:n}}} 로 직접 넣어도 되고, 역할 문단에 writing:{role} 을 주면 서버가 모자란 수만큼 그 크기로 더한다 — 어느 길이든 결과는 같다.";
  assert.equal(retireWritingText(blank), "  · 넣는 길: 역할 스타일로 넣은 문단 앞뒤는 서버가 모자란 수만큼 그 크기로 더한다. 직접 넣을 때는 {text:'', style:<그 크기의 빈 줄 스타일>} 또는 {text:'', format:{char:{sizePt:n}}}.");
  const own = '역할 문단을 writing:{role}로 내면 서버가 넣는다(사람이 쓴 지침)';
  assert.equal(retireWritingText(own), own, '서버가 적던 문장이 아니면 그대로');
  assert.equal(retireWritingText('writing 없는 글'), 'writing 없는 글');
  assert.equal(retireWritingText(null), null);
});

test('② insert_document 의 edits 거절 글에 fill 의 table_edit 길', () => {
  const r = parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', edits: [{ op: 'delete_rows', rows: [1] }] }]);
  const msg = (r.errors || []).map((e) => e.error).join('\n');
  assert.match(msg, /edits/u, msg);
  assert.match(msg, /fill 항목에 \{op:'table_edit'/u, msg);
  const plain = parseOps([{ op: 'insert', after: 's0/p0', text: '가', edits: [] }]);
  assert.doesNotMatch((plain.errors || []).map((e) => e.error).join('\n'), /table_edit/u, '다른 op 의 같은 키에는 싣지 않는다');
});

test('③ status 를 받지 않는 read 보기는 BAD_ARGS', { timeout: 120000 }, async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3StatusView' });
  t.after(() => m.close());
  const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes());
  const bad = await m.raw('read', { doc_id: d.id, view: 'text', status: 'pending' });
  assert.equal(bad.isError, true, JSON.stringify(bad).slice(0, 400));
  assert.match(JSON.stringify(bad), /status 는 read\(view='proposals'/u);
  const ok = await m.raw('read', { doc_id: d.id, view: 'proposals', status: 'pending' });
  assert.notEqual(ok.isError, true, JSON.stringify(ok).slice(0, 400));
});
