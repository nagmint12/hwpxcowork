// tests/fill_places.test.mjs — 2026-12-22 한 줄 지시의 근거 자료: ① 요청의 자료 고르기(options.facts) ② AI 가 비워 둔 채울 곳 목록(server/fill-places.js).
// 임시 서버(빈 포트·임시 data·모의 AI)만. 문서·지시는 모두 가상.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { OFFICE_BLANK, officeBlankAvailable } from '../server/office.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { FACTS, normFacts, factsLine, BLANK_PLACE_LINE, PLACE_MARK, findMarks, knownText, writtenTexts, writtenMarks, placesOf } from '../server/fill-places.js';

const blank = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const textsDoc = (texts) => { const doc = loadDoc(blank()); doc.insertFinalParagraphsAfter(0, 0, texts); if (doc.changes().length) doc.acceptAll(); return saveDoc(doc); };
const chunks = (t) => findMarks(t).map((m) => m.chunk);

test('찾기: 이름 붙은 자리·빈 자리·이어진 날짜는 세고 글머리·체크 칸·붙임 이름·법령 이력·서명란은 세지 않는다', () => {
  assert.deepEqual(chunks('시행일은 [시행일], 담당은 [담당 부서] 이다'), ['[시행일]', '[담당 부서]']);
  assert.deepEqual(chunks('접수기간 : 20○○. ○. ○.(○) ~ ○. ○.'), ['○○. ○. ○.(○) ~ ○. ○'.replace(/^○○/, '○○')]);
  assert.equal(findMarks('전화 ○○○-○○○○-○○○○').length, 1);
  assert.deepEqual(chunks('{{사업명}} 안내'), ['{{사업명}}']);
  assert.deepEqual(chunks('모집 인원 ○명'), ['○']);
  for (const t of ['○ 사업 개요', '○사업개요', '[ ] 동의함 [√] 해당', '[붙임 1] 신청서', '[별지 제1호서식]', '[시행 2026. 1. 1.]', '○○시장 (직인)', '□ 추진 배경', '해당란에 ○표', 'BOOK 과 XML', '[1] 참고'])
    assert.deepEqual(chunks(t), [], t);
});

test('화면의 단추·메뉴 이름은 채울 곳이 아니다 — 사용법을 쓴 글에서도 진짜 자리는 남는다(12-23)', () => {
  for (const t of ['설치 파일을 실행한 뒤 [다음]→[설치]→[마침]을 눌러 설치한다.', '창이 뜨면 [추가 정보]→[실행]을 눌러야 한다.', '한 번 막힌 뒤 [시스템 설정]→[개인정보 보호 및 보안]에서 [그래도 열기]를 누른다.',
    '오른쪽 클릭)→[열기]로 실행한다.', '앱 메뉴의 [외부 접속 열기…]로 연다.', '[AI]→[실행기 관리…] 메뉴에서 실행기를 추가한다.', '제안마다 [반영] 또는 거절을 고른다.', '[신청하기] 버튼을 클릭한다.', '[가상] 2026년 특별 업무보고'])
    assert.deepEqual(chunks(t), [], t);
  // 같은 문장의 진짜 자리·값의 이름·절차 그림의 화살표는 그대로 센다
  assert.deepEqual(chunks('[기관명] 누리집에서 [신청하기]를 누른다'), ['[기관명]']);
  assert.deepEqual(chunks('[접수 누리집]에서 [신청하기]를 누르고 [제출 기한]까지 낸다'), ['[접수 누리집]', '[제출 기한]']);
  assert.deepEqual(chunks('대표전화로 걸어 [내선번호]를 누르면 연결된다'), ['[내선번호]']);
  assert.deepEqual(chunks('[접수 부서] → [처리 부서] → 결과 통보'), ['[접수 부서]', '[처리 부서]']);
  assert.deepEqual(chunks('신청서 접수 → [담당 부서] 검토'), ['[담당 부서]']);
  assert.deepEqual(chunks('[지원 분야]를 선택하여 [시행일]까지 신청한다'), ['[지원 분야]', '[시행일]']);
});

test('비워 둔 자리는 [[이름]] — 흔한 한 겹 대괄호는 세지 않고, 예전 요청의 [이름]은 그대로 센다(12-23 사용자 지시)', () => {
  assert.deepEqual(chunks('시행일은 [[시행일]], 담당은 [[담당 부서]]이다'), ['[[시행일]]', '[[담당 부서]]']);
  // 이름이 제목·단추·법령 이름 같아도 두 겹이면 자리다. 빈 것과 스킬 지정([[skill:이름]])은 아니다
  for (const t of ['[[참고]]', '[[추진 방법]]', '[[저장]]을 누른다', '[[제3호 서식 번호]]']) assert.equal(chunks(t).length, 1, t);
  for (const t of ['[[ ]]', '[[skill:hwpx-standard-report]]']) assert.deepEqual(chunks(t), [], t);
  const list = (texts, o) => writtenMarks(texts, o).list.map((m) => m.chunk); const text = ['문의 [[전화번호]] · [담당 부서] · ○○○ · {{이름}}'];
  assert.deepEqual(list(text, { single: false }), ['[[전화번호]]', '○○○', '{{이름}}'], '새 요청');
  assert.deepEqual(list(text), ['[[전화번호]]', '[담당 부서]', '○○○', '{{이름}}'], '예전 요청');
  const paras = [{ ref: 's0/p1', text: text[0] }];
  const shown = placesOf(paras, [{ rid: 2, marks: writtenMarks(text, { single: false }) }]).get(2).map((x) => x.text);
  assert.equal(shown.length, 3); assert.equal(shown[0], '[[전화번호]]'); assert.ok(!shown.includes('[담당 부서]'), shown.join());
  assert.ok(placesOf(paras, [{ rid: 1, marks: writtenMarks(text) }]).get(1).some((x) => x.text === '[담당 부서]'));
  for (const line of [...Object.keys(FACTS).map(factsLine), BLANK_PLACE_LINE]) { assert.match(line, /\[\[채울 내용\]\]/); assert.doesNotMatch(line, /(?<!\[)\[[가-힣]/, line); }
  assert.equal(PLACE_MARK, 2);
});

test('이 요청이 쓴 것만: 예시에서 그대로 온 글 · 지시 글의 이름 · 바꾸기 전 글은 빼고, 비워 두라는 꼴(○○○로 둬)은 센다', () => {
  const list = (texts, o) => writtenMarks(texts, o).list.map((m) => m.chunk);
  assert.deepEqual(list(['담당자 ○○○', '문의 [전화번호]'], { known: knownText(['담당자 ○○○']) }), ['[전화번호]']);
  assert.deepEqual(list(['○○부는 [시행일]부터 시행한다'], { instruction: '○○부 보도자료를 써 줘' }), ['[시행일]']);
  assert.deepEqual(list(['과장 ○○○'], { instruction: '이름은 ○○○로 둬' }), ['○○○']);
  const t = writtenTexts({ op: 'insert_document', reason: '[이유]', fill: [{ find: '[원래]', with: '[새 자리]' }, { op: 'table_edit', ops: [{ op: 'insert_rows', values: [['[칸]', 'x']] }] }], runs: [{ text: '[시행' }, { text: '일]' }] });
  assert.deepEqual(t.sort(), ['[새 자리]', '[시행일]', '[칸]'].sort());
});

test('목록: 같은 표시는 한 줄 + 자리 수, 칸은 앞 칸 이름과, 사람이 채우면 사라진다', () => {
  const marks = writtenMarks(['시행일 [시행일]', '○○○', '[시행일] 이후']);
  const paras = [{ ref: 's0/p1', text: '시행일 [시행일]' }, { ref: 's0/p2/n1', text: '담당자' }, { ref: 's0/p2/n2', text: '○○○' }, { ref: 's0/p3', text: '[시행일] 이후' }, { ref: 's0/p4', text: '원래 있던 [다른 자리]' }];
  assert.deepEqual(placesOf(paras, [{ rid: 1, marks }]).get(1), [{ text: '[시행일]', refs: ['s0/p1', 's0/p3'], n: 2 }, { text: '담당자 · ○○○', refs: ['s0/p2/n2'], n: 1 }]);
  paras[0].text = '시행일 2027. 1. 1.'; paras[3].text = '2027. 1. 1. 이후'; paras[2].text = '홍길동';
  assert.equal(placesOf(paras, [{ rid: 1, marks }]).size, 0);
});

test('자료 값: 자동·빈 값은 없음, 모르는 값은 undefined, 한 줄은 요청자의 말로', () => {
  assert.equal(normFacts('auto'), null); assert.equal(normFacts(''), null); assert.equal(normFacts('web'), 'web'); assert.equal(normFacts('toString'), undefined);
  for (const v of Object.values(FACTS)) assert.match(v.line, /^자료\(요청자가 고름\): .*\[채울 내용\]/);
  assert.equal(factsLine(null), null);
});

test('요청 창·대화·다시 요청·이어받기: 고른 자료가 요청 내용까지 이어지고, 자동이면 요청 내용이 고르기 전과 같다', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false } } }); t.after(() => srv.stop());
  assert.equal(srv.config.features.requestFacts, 1);
  const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['사업 개요', '본문 글']), 'f.hwpx'); const D = `/api/docs/${d.id}`;
  const make = (options, extra = {}) => A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '사업 안내문을 써 줘', target: { scope: 'document' }, route: 'queue', ...(options ? { options } : {}), ...extra } });
  const brief = (rid) => A(`${D}/requests/${rid}/brief`);
  const same = (b, rid) => JSON.stringify(b).replaceAll(`request_id=${rid}`, 'request_id=N').replace(`"request_id":${rid}`, '"request_id":N').replace(/id='\d+'/g, "id='N'").replace(/"earlier":\d+/, '"earlier":0');
  const none = (await make()).request; const auto = (await make({ facts: 'auto' })).request;
  assert.equal(auto.options.facts, undefined);
  assert.equal(same(await brief(auto.rid), auto.rid), same(await brief(none.rid), none.rid), '자동 = 고르기 전과 바이트까지 같다');
  assert.ok(!JSON.stringify(await brief(none.rid)).includes('자료(요청자가 고름)'));
  // 요청 창
  const web = (await make({ facts: 'web' })).request; assert.equal(web.options.facts, 'web');
  assert.equal((await brief(web.rid)).todo.split(FACTS.web.line).length - 1, 1);
  // 모르는 값 · 글을 새로 쓰지 않는 종류
  const bad = await A.res(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: 'x', target: { scope: 'document' }, route: 'queue', options: { facts: 'internet' } } });
  assert.equal(bad.status, 400); assert.match(JSON.stringify(bad.data), /BAD_FACTS.*given|given.*BAD_FACTS/);
  const polish = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'polish', preset: 'concise', target: { ref: 's0/p2' }, route: 'queue', options: { facts: 'web' } } })).request;
  assert.equal(polish.options.facts, undefined, '다듬기에는 적지 않는다');
  // 다시 요청
  await A(`${D}/requests/${web.rid}/cancel`, { method: 'POST', body: {} });
  const again = await A(`${D}/requests/${web.rid}/retry`, { method: 'POST', body: {} });
  assert.equal((again.request || again).options.facts, 'web'); assert.ok((await brief(web.rid)).todo.includes(FACTS.web.line));
  // 대화
  const sent = await A(`${D}/chat/send`, { method: 'POST', body: { text: '안내문을 써 줘', mode: 'edit', facts: 'given', route: 'queue' } });
  assert.equal(sent.request.options.facts, 'given'); assert.ok((await brief(sent.request.rid)).todo.includes(FACTS.given.line));
  const asked = await A(`${D}/chat/send`, { method: 'POST', body: { text: '무슨 문서야?', mode: 'ask', facts: 'blank', route: 'queue' } });
  assert.ok(!(await brief(asked.request.rid)).todo.includes('자료(요청자가 고름)'), '질문에는 싣지 않는다');
  // 지시를 못 보는 사람(b)에게는 고른 자료도 보이지 않는다
  const seen = await srv.api('b')(`${D}/requests`); const other = (seen.requests || seen).find((r) => r.rid === web.rid);
  assert.equal(other.instructionHidden, true); assert.equal(other.options.facts, undefined);
  // 남은 제안 이어받기
  const m = await connectV3(srv, 'a', { session: 'factsRecover' }); t.after(() => m.close());
  await m.task(d.id, web.rid);
  await m.edit(d.id, [{ op: 'insert', after: 's0/p2', paragraphs: [{ text: '시행일은 [시행일]이다' }] }], { rid: web.rid, attempt: 2, done: '초안을 냈다' });
  const rec = await A(`${D}/requests/${web.rid}/recover`, { method: 'POST', body: {} });
  assert.equal((rec.request || rec).options.facts, 'web', '이어받은 요청에도');
});

test('채울 곳: 반영 전 제안 → 반영 뒤 문서 자리 → 사람이 채우면 사라짐, 영수증·점검에는 없다', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false } } }); t.after(() => srv.stop());
  const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['사업 개요', '문의: [원래 있던 자리]', '본문']), 'p.hwpx'); const D = `/api/docs/${d.id}`;
  const m = await connectV3(srv, 'a', { session: 'fillPlaces1' }); t.after(() => m.close());
  const rid = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: { scope: 'document' }, instruction: '○○부 안내문을 써 줘' } })).request.rid;
  await m.task(d.id, rid);
  assert.deepEqual((await A(`${D}/fill-places`)).requests, {}, '낸 것이 없으면 비어 있다');
  const got = await m.raw('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, done: '안내문을 썼다', ops: [
    { op: 'insert', after: 's0/p3', paragraphs: [{ text: '○○부는 [[시행일]]부터 접수한다. [다음] 단추로 넘어간다' }, { text: '마감은 [[시행일]] 다음 날이다' }] },
    { op: 'replace', at: 's0/p2', find: '문의', with: '문의처' },
    { op: 'table', after: 's0/p3', rows: [['담당자', '○○○'], ['전화', '[[전화번호]]']] }] });
  assert.ok(!got.isError, JSON.stringify(got)); assert.ok(!/채울 곳|남은 틀/.test(JSON.stringify(got)), '영수증에 채울 곳을 싣지 않는다');
  assert.ok(!/채울 곳|남은 틀/.test(JSON.stringify(await m.raw('read', { doc_id: d.id, view: 'check' }))));
  assert.equal((await A(`${D}/requests/${rid}`)).status, 'done', '완료를 미루지 않는다');
  const p = (await A(`${D}/fill-places`)).requests[rid];
  assert.equal(p.items.length, 0); assert.deepEqual(p.pending.map((x) => [x.text, x.n]).sort(), [['[[시행일]]', 2], ['[[전화번호]]', 1], ['○○○', 1]].sort());
  assert.ok(p.pending.every((x) => x.pid && x.ref)); assert.equal(p.n, 4);
  await A(`${D}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  const q = (await A(`${D}/fill-places`)).requests[rid];
  assert.equal(q.pending.length, 0);
  assert.deepEqual(q.items.map((x) => [x.text, x.n]).sort(), [['[[시행일]]', 2], ['[[전화번호]]', 1], ['담당자 · ○○○', 1]].sort(), JSON.stringify(q));
  const at = q.items.find((x) => x.text === '[[시행일]]').refs; assert.equal(at.length, 2);
  // 사람이 한 곳을 채운다(사람 제안 → 반영)
  for (const [i, ref] of at.entries()) {
    await A(`${D}/proposals`, { method: 'POST', body: { type: 'replace', ref, find: '[[시행일]]', replace: '2027. 1. 4.', applyNow: true } });
    const left = (await A(`${D}/fill-places`)).requests[rid].items.find((x) => x.text === '[[시행일]]');
    assert.equal(left?.n ?? 0, 1 - i, '채운 자리는 빠진다');
  }
  // 권한: 문서를 볼 수 없는 사람에게는 요청 목록과 똑같이 문서가 없는 것처럼
  const mine = await A('/api/docs', { method: 'POST', body: textsDoc(['가상 개인 문서']), headers: { 'x-file-name': 'q.hwpx', 'x-space': 'private' } });
  assert.equal((await A.res(`/api/docs/${mine.id}/fill-places`)).status, 200);
  assert.equal((await srv.api('b').res(`/api/docs/${mine.id}/fill-places`)).status, 404);
  assert.equal((await fetch(`${srv.base}${D}/fill-places`)).status, 401);
});

test('기관 서식으로 쓰기: 예시에 있던 자리 표시는 빼고 새로 비운 자리·채우지 않은 칸 이름은 목록에, 고르지 않으면 비우는 꼴 한 줄·고르면 그 자료 줄만', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false }, experiments: { agencySkill: true } } }); t.after(() => srv.stop());
  const A = srv.api('a'); const m = await connectV3(srv, 'a', { session: 'fillAgency' }); t.after(() => m.close());
  const ex = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['가상 기관 보도자료', '발표일', '2026. 12. 1.', '□ 추진 배경', '○ 시험 결과를 정리함', '담당 과장 ○○○']), 'ex.hwpx');
  const rid = (await A(`/api/docs/${ex.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: { scope: 'document' }, instruction: '학습' } })).request.rid;
  await m.task(ex.id, rid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 채움 서식', description: '가상', instructions: '가상 기관 보도자료를 쓴다.', styles: [{ name: '가상 제목', from: 's0/p1' }, { name: '가상 장', from: 's0/p4' }, { name: '가상 본문', from: 's0/p5' }], slots: [{ name: '발표일', at: 's0/p3' }] }], { rid, attempt: 1 });
  const sid = saved.skill?.id || saved.skills?.[0]?.skill?.id; assert.ok(sid, JSON.stringify(saved).slice(0, 500));
  const d = await A('/api/library/docs', { method: 'POST', body: { title: '가상 새 문서' } }); const id = d.id || d.doc?.id;
  await A(`/api/docs/${id}/agency-skill`, { method: 'PUT', body: { sid } });
  const ask = async (options) => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: { scope: 'document' }, instruction: '가상 사업 보도자료를 써 줘', options } })).request.rid;
  const r1 = await ask({ facts: 'blank' }); const b1 = await A(`/api/docs/${id}/requests/${r1}/brief`);
  assert.ok(b1.frame, '문서 틀이 실린 요청'); assert.ok(b1.todo.includes(FACTS.blank.line)); assert.ok(!b1.todo.includes(BLANK_PLACE_LINE), '고른 요청에는 그 줄만');
  await A(`/api/docs/${id}/requests/${r1}/cancel`, { method: 'POST', body: {} });
  const r2 = await ask({}); const b2 = await m.task(id, r2); assert.equal(b2.todo.split(BLANK_PLACE_LINE).length - 1, 1);
  const aid = b2.attachments.find((a) => /\.skill$/.test(a.name)).id;
  await m.edit(id, [{ op: 'insert_document', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p6', after: 's0/p0', fill: [{ find: '가상 기관 보도자료', with: '가상 사업 보도자료' }, { find: '시험 결과를 정리함', with: '접수는 [[접수 시작일]]부터임' }] }], { rid: r2, attempt: 1, done: '썼다' });
  await A(`/api/docs/${id}/requests/${r2}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  const got = (await A(`/api/docs/${id}/fill-places`)).requests[r2]; const texts = got.items.map((x) => x.text);
  assert.ok(texts.includes('[[접수 시작일]]'), JSON.stringify(got)); assert.ok(!texts.some((x) => x.includes('과장')), '예시에서 그대로 온 담당 과장 ○○○ 는 세지 않는다');
  assert.ok(texts.some((x) => x === '○○○' || x.endsWith('· ○○○')), `채우지 않은 칸({{발표일}} → ○○○): ${JSON.stringify(got)}`);
});

test('PPT·Word: 고른 자료가 요청에 적히고 요청 내용 할 일에 한 줄, 자동이면 예전과 같다', { skip: officeBlankAvailable('docx') ? false : '빈 문서 생성기 묶음 없음', timeout: 120000 }, async (t) => {
  const srv = await startServer({ config: { office: { enabled: true } } }); t.after(() => srv.stop()); const A = srv.api('a');
  const doc = await A('/api/office?space=private', { method: 'POST', body: await OFFICE_BLANK.docx(), headers: { 'x-file-name': 'w.docx', 'Content-Type': 'application/octet-stream' } });
  const make = (body) => A(`/api/office/${doc.id}/requests`, { method: 'POST', body: { text: '안내문을 써 줘', mode: 'edit', ...body } });
  const claim = async (n) => (await (await fetch(`${srv.base}/api/office-agent/claim`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': `factsOffice${n}` }, body: JSON.stringify({ format: 2 }) })).json()).brief;
  const r0 = await make({ options: { facts: 'auto' } }); assert.equal(r0.options, undefined); const b0 = await claim(1);
  assert.equal(b0.request_id, r0.rid); assert.ok(!b0.todo.includes('자료('));
  const r1 = await make({ options: { facts: 'given' } }); assert.deepEqual(r1.options, { facts: 'given' });
  await A(`/api/office/${doc.id}/requests/${r0.rid}/cancel`, { method: 'POST', body: {} });
  const b1 = await claim(2); assert.equal(b1.request_id, r1.rid); assert.equal(b1.todo.split(FACTS.given.line).length - 1, 1);
  assert.equal((await A.res(`/api/office/${doc.id}/requests`, { method: 'POST', body: { text: 'x', options: { facts: 'x' } } })).status, 400);
});

test('표 칸에 대괄호만 든 것은 채울 값 — 제목 꼴로 빼지 않는다(12-22 재시험: 90곳 가운데 51곳만 목록에 나왔다)', () => {
  // 끝 낱말이 제목과 같은 것도 칸이면 자리, 본문 줄이면 제목. '편'으로 끝나는 전자우편은 어디서나 자리
  const n = (t, cell) => findMarks(t, { cell }).length; assert.deepEqual(['[지원 내용]', '[접수 방법]', '[제출용]'].map((t) => [n(t, true), n(t, false)]), [[1, 0], [1, 0], [1, 0]]); assert.equal(n('[전자우편]', false), 1); assert.equal(n('[서식 1]', true), 0);
  // 예시가 줄 전체 대괄호를 제목으로 쓰는 서식([보조금 반환]) — [서식 1]·[자치구용]만 있으면 그런 서식이 아니다
  assert.equal(knownText(['[서식 1]', '[자치구용]']).headline, false); const known = knownText(['[보조금 반환]', '[서식 1]']); assert.equal(known.headline, true);
  const ops = [{ op: 'table', rows: [['담당', '전화'], ['[담당 부서]', '[전화번호]'], ['계', '[배점]']] }, { op: 'insert', text: '[발행 연월]' }, { op: 'insert', text: '[사업비 정산]' }, { op: 'insert_document', fill: [{ op: 'replace', at: 's0/p9/n3', whole: true, with: '[지원 내용]' }, { find: '{{성명}}', with: '[담당자 확인]' }] }];
  const cells = new Set(); const slots = new Set(); const texts = writtenTexts(ops, [], '', { cells, slots }); assert.deepEqual([...slots], ['[담당자 확인]'], '예시의 자리를 채운 글 — 칸인지 모른다'); assert.deepEqual(writtenTexts({ op: 'table', rows: [['[보조금 정산]']] }, [], '', { cells: new Set(), slots }).length, 1); assert.deepEqual([...cells].sort(), ['[담당 부서]', '[배점]', '[전화번호]', '[지원 내용]'].sort());
  // 반영 전(제안): 칸에 쓴 것과 값의 이름은 자리, 본문의 제목 꼴은 뺀다
  assert.deepEqual(writtenMarks(texts, { known, cells }).list.map((m) => m.chunk), ['[담당 부서]', '[전화번호]', '[배점]', '[발행 연월]', '[지원 내용]']);
  // 반영 뒤(문서): 칸인지는 문서의 표로 가른다 — 예시의 칸을 채운 글([담당자 확인])도 칸이면 나온다
  const grid = ['s0/p1/n0', 's0/p1/n1', 's0/p1/n2', 's0/p1/n3', 's0/p9/n3', 's0/p9/n4']; const paras = [{ ref: 's0/p0', text: '[발행 연월]' }, { ref: 's0/p1/n0', text: '담당' }, { ref: 's0/p1/n1', text: '전화' }, { ref: 's0/p1/n2', text: '[담당 부서]' }, { ref: 's0/p1/n3', text: '[전화번호]' }, { ref: 's0/p5', text: '[사업비 정산]' }, { ref: 's0/p7/n0', text: '[사업비 정산]' }, { ref: 's0/p9/n3', text: '[지원 내용]' }, { ref: 's0/p9/n4', text: '[담당자 확인]' }];
  const got = (opt) => placesOf(paras, [{ rid: 1, marks: writtenMarks(texts, { known, cells, slots }), slots: false }], opt).get(1).map((x) => x.text);
  assert.deepEqual(got({ isCell: (r) => grid.includes(r) }), ['[발행 연월]', '[담당 부서]', '[전화번호]', '[지원 내용]', '[담당자 확인]'], '제목 상자(칸 하나짜리 표)의 글은 제목');
  // 사람이 만든 표의 같은 글은 AI 가 본문에 제목으로 쓴 글과 짝짓지 않는다 · 1×1 표에 쓴 글은 제목 상자
  const w = { cells: new Set(), slots: new Set() }; const own = writtenTexts([{ op: 'insert', text: '[접수 방법]' }, { op: 'table', rows: [['[추진 방법]']] }], [], '', w); assert.equal(w.cells.size, 0); assert.equal(placesOf([{ ref: 's0/p0', text: '[접수 방법]' }, { ref: 's0/p3/n1', text: '[접수 방법]' }], [{ rid: 1, marks: writtenMarks(own, w), slots: false }], { isCell: () => true }).size, 0);
});
