// tests/mcp_format_check.test.mjs — 서식 점검(2026-12-10, 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.3 · 설계 docs/MCP_REDESIGN_2026-11-16.md §39.3).
// ① 순수 함수(server/format-check.js · engine/agency/leftover.js): §2.3 의 네 문제(쪽 설정 뒤 넘치는 표 · 표지 표가 차지한 '[표 2]' · 남은 작성 안내 · 역할 없는 문단)를 모두 잡는다
// ② 임시 서버(빈 포트·임시 data·모의 AI): 영수증 check 한 줄 · read(view='check') · done/finish 는 이 요청이 새로 만든 넘침·글머리 겹침이 있으면 시도마다 한 번 되돌린다
//    (원래 있던 항목·대화 검토 모드·대기 제안 없는 done 은 되돌리지 않음, 되돌린 뒤 멈추면 그 요약으로 완료, 다시 요청하면 다시 한 번) · 요청 카드 요약 · REST · 한/글 대조(관리자만·가짜 실행기)
// 2026-12-10 독립 검토 고침의 시험도 여기에(다단 넘침 · 숨은 그림 주소 · '표 N' 단위 · BUSY 409 · 한/글에 넘기는 사본에서 매크로·바깥 연결 걷기)
// 문서는 모두 가상(tests/helpers/format-check-fixture.mjs) — 운영 data/·config.json 을 쓰지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { checkFixtureDoc, checkFixtureBytes } from './helpers/format-check-fixture.mjs';
import { formatCheck, checkLine, checkList, addSparse, markFresh, BLOCKING, FIX, hftFaces } from '../server/format-check.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { findLeftovers, leftoverKinds } from '../engine/agency/leftover.js';
import { hangulCompare, hangulSafeCopy, tocPages } from '../server/format-check-hangul.js';
import { ServiceError } from '../server/service-error.js';
import { scanPictures } from '../engine/picture.js';
import { readZipSync, writeZipSync } from '../engine/zip-sync.js';
import { HwpxContainer } from '../engine/container.js';
import { runnerRest } from './helpers/mcp3.mjs';
import { AiProposer } from '../server/ai.js';
import { createApiWorker } from '../server/worker.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { createPersonalAi } from '../server/personal-ai.js';
import { editPageLayout } from '../engine/page-layout.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { makeAgency, logoPng } from './helpers/agency-fixtures.mjs';
import { formatParagraphs } from '../engine/formatting.js';
import { LayoutChecker } from '../server/layout-check.js';

const DOC_TARGET = (ref = 's0/p0') => ({ ref, start: 0, end: 0, text: '', refs: [ref], scope: 'document' });
// 본문 130mm. fit:false — 레인 A(2026-12-10)부터 paper 는 기본으로 넘치는 표·그림을 본문 폭에 맞춘다(engine/fit-body.js); 넘침을 만들려고 끈다
const PAPER = { op: 'paper', section: 0, fit: false, width_mm: 190, height_mm: 260, margins: { left: 30, right: 30, top: 25, bottom: 25 } };
const kinds = (r) => r.items.map((x) => x.kind);

// ───────── 순수 함수 ─────────

test('남은 틀 글(engine/agency/leftover.js): 자리 표시·작성 안내를 찾고 보통 글은 지나간다', () => {
  for (const [text, kind] of [['작성자: OOO', 'placeholder'], ['기관: ○○○', 'placeholder'], ['{{기관명}} 귀하', 'placeholder'], ['동의 [ ]', 'placeholder'],
    ['장 제목(16pt)', 'guide'], ['제목(16pt, 굵게)', 'guide'], ['논문 제목의 둘째 줄은 중앙에 균형있게 표시', 'guide'], ['세부 내용을 기재', 'guide'], ['연구의 목적을 작성하십시오.', 'guide']]) {
    assert.equal(leftoverKinds(text)[0]?.kind, kind, text);
  }
  for (const text of ['연구 결과를 기재하였다.', '현황 표시', 'MOOO 사업', '본문은 10pt로 썼다', '(괄호 안 설명)', '표 1과 같다']) assert.deepEqual(leftoverKinds(text), [], text);
  assert.deepEqual(leftoverKinds('기관명: 가상대학교', { known: ['기관명:'] }).map((x) => [x.kind, x.match]), [['guide', '기관명:']], '학습 때 표시한 안내 문구');
  const found = findLeftovers([{ ref: 's0/p1', text: 'OOO 귀하' }, { ref: 's0/p2', text: '보통 글' }, { ref: 's0/p3', text: '장 제목(16pt)' }]);
  assert.deepEqual(found.map((x) => [x.ref, x.kind]), [['s0/p1', 'placeholder'], ['s0/p3', 'guide']]);
  assert.ok(found.every((x) => typeof x.match === 'string' && Number.isInteger(x.index) && x.why), '꼴: { ref, kind, match, index, why }');
});

test('§2.3 네 문제: 넘침(쪽 설정 뒤) · [표 2](표지 표) · 남은 안내 · 역할 없는 문단 — 고치는 길 한 줄씩', () => {
  const { doc, cover, data, refOf } = checkFixtureDoc();
  const before = formatCheck(doc, {});
  assert.deepEqual(before.items.filter((x) => x.group === 'overflow'), [], 'A4 에서는 표가 본문 안');
  editPageLayout(doc, [PAPER]);
  const r = formatCheck(doc, {});
  const by = (k) => r.items.filter((x) => x.kind === k);
  // ① 넘침: 두 표 모두 150 > 130
  assert.deepEqual(by('table_width').map((x) => x.ref).sort(), [cover, data].sort());
  assert.match(by('table_width')[0].text, /표 폭 150 > 본문 130mm/);
  assert.match(by('table_width')[0].fix, /table_edit \{table:'s0\/p\d+#t0', ops:\[\{op:'table', width_mm:130\}\]\}/);
  // ② 번호: 표지 표가 번호를 차지 · 본문 '표 1' 이 캡션 번호(2)에 없다
  assert.deepEqual(by('numbered_no_caption').map((x) => x.ref), [cover]);
  assert.match(by('numbered_no_caption')[0].fix, /caption:'제목'/);
  assert.equal(by('ref_mismatch')[0].ref, refOf('본 연구의 결과는 표 1과 같다.'));
  assert.match(by('ref_mismatch')[0].text, /'표 1' — 캡션 번호에 없다\(캡션: 2\)/);
  assert.equal(by('bullet_overlap')[0].ref, refOf('◦ 응답자는 모두 120명이다.'));
  // ③ 남은 틀 글 — 2026-12-18 서식 점검에서 뺐다(샘플 30개 평가: AI 가 이 경고를 따라 고친 결과물이 없고 진짜 경고를 가렸다, 사용자 지시). 판정 함수는 학습 초안이 쓴다
  assert.deepEqual(r.items.filter((x) => x.group === 'leftover'), []);
  // ④ 역할 없는 문단(문서 다수는 역할 스타일)
  assert.deepEqual(by('no_role')[0].refs, [refOf('연구 방법은 설문과 면담을 함께 썼다.'), refOf('자료는 기관 누리집에서 받았다.')]);
  // 셈·막는 항목·한 줄
  assert.deepEqual(r.counts, { overflow: 2, number: 3, format: 1 });
  assert.equal(r.blocking, 3, '넘침 2 + 글머리 겹침 1 — 캡션 없는 표·본문 표 N 은 보고만(2026-12-10 독립 검토)');
  assert.ok(!BLOCKING.has('numbered_no_caption') && !BLOCKING.has('ref_mismatch'));
  assert.ok(r.items.every((x) => x.text && x.fix), '항목마다 고치는 길');
  const line = checkLine(r, { rid: 7 });
  assert.match(line, /^넘침 2\(s0\/p\d+#t0 표 폭 150 > 본문 130mm …\) · 번호 3\(.+\) · 서식 일치 1 · 자세히 read\(view='check', id='7'\)$/);
  assert.equal(checkList(r)[0].group, '넘침');
});

test('한컴 HFT 글꼴은 서버에 없어도 「없는 글꼴」로 알리지 않는다(같은 계열 Noto 로 그림 — 2026-12-17 사용자 지시)', () => {
  const { doc } = checkFixtureDoc();
  const before = formatCheck(doc, { fonts: new Set(['함초롬바탕'.toLowerCase()]) }).items.filter((x) => x.kind === 'font_missing');
  assert.ok(before.length > 0, 'TTF 로 적힌 글꼴은 서버에 없으면 알림(대조군)');
  doc.header.xml = doc.header.xml.replace(/(<hh:font\b[^>]*\b)type="TTF"/g, '$1type="HFT"');
  assert.ok(hftFaces(doc).size > 0);
  const after = formatCheck(doc, { fonts: new Set(['함초롬바탕'.toLowerCase()]) }).items.filter((x) => x.kind === 'font_missing');
  assert.deepEqual(after, [], 'HFT 로 적힌 글꼴은 알리지 않는다');
});

test('지정한 서식(역할 이름·용지)이 있으면 그것으로 · 거의 빈 쪽은 넘침이지만 막지 않는다 · 글꼴', () => {
  const { doc } = checkFixtureDoc();
  const r = formatCheck(doc, { roles: new Set(['&본문1)']), paper: [PAPER], skill: '가상 서식', fonts: new Set(['함초롬바탕'.toLowerCase()]) });
  const noRole = r.items.find((x) => x.kind === 'no_role');
  assert.match(noRole.text, /서식 「가상 서식」의 역할 밖/);
  assert.equal(noRole.count, 3, '바탕글 둘 + 역할 밖 스타일(&◦) 하나');
  const paper = r.items.find((x) => x.kind === 'paper');
  assert.match(paper.text, /폭 210 → 190mm/);
  assert.match(paper.text, /위 20 → 25mm/);
  assert.ok(r.items.some((x) => x.kind === 'font_missing'), '서버 이름표에 없는 글꼴은 알림');
  assert.ok(r.items.filter((x) => x.kind === 'font_missing').every((x) => !BLOCKING.has(x.kind)));
  const withSparse = addSparse(r, [{ page: 3, fill: 0.05 }]);
  assert.equal(withSparse.items[0].kind, 'sparse_page', '쪽 채움 갈래(넘침 바로 뒤) — 2026-12-14 넘침에서 나눔');
  assert.equal(withSparse.blocking, r.blocking, '거의 빈 쪽은 done 을 되돌리지 않는다');
  assert.match(checkLine(withSparse), /^쪽 채움 1\(3쪽이 거의 비었다\(찬 비율 5%\)\)/);
});

test('본보기 문서(가상기관 A·C)는 항목이 없다 — 보통 문서에서 조용하다', () => {
  for (const k of ['A', 'C']) {
    const r = formatCheck(new HwpxDoc(containerFromBytesSync(makeAgency(k).bytes)), {});
    assert.equal(r.total, 0, `${k}: ${checkLine(r)}`);
    assert.equal(checkLine(r), null);
  }
});

test('한/글 대조: 쪽 수·차례 쪽 번호를 견준다(가짜 실행기 — 한/글을 띄우지 않는다)', async () => {
  const bytes = checkFixtureBytes();
  const same = await hangulCompare(bytes, { serverPages: 1, runner: async () => ({ open: true, pages: 1, pages_after_toc: 1, saved: false }) });
  assert.equal(same.same, true);
  const diff = await hangulCompare(bytes, { serverPages: 1, runner: async () => ({ open: true, pages: 2, pages_after_toc: 2, saved: false }) });
  assert.deepEqual(diff.items, ['쪽 수: 서버 어림 1쪽 · 한/글 2쪽']);
  await assert.rejects(hangulCompare(bytes, { runner: async () => ({ error: '열지 못함' }) }), /한\/글 대조 실패: 열지 못함/);
  assert.deepEqual(tocPages(checkFixtureDoc().doc), [], '차례 없는 문서');
});

// ───────── 임시 서버 ─────────

test('임시 서버: 영수증 check · read(view=check) · done·finish 한 번 되돌림 · 카드 요약 · REST', async (t) => {
  const srv = await startServer({ ai: 'mock', env: { HWPX_COWORK_HANGUL_CHECK: '0' }, config: { tutorial: { enabled: false } },
    users: [{ name: '관리자', role: 'admin' }, { name: '홍길동', role: 'editor' }, { name: '김검토', role: 'editor' }, { name: '박보기', role: 'viewer' }] });
  const viewer = srv.userList.find((u) => u.role === 'viewer');
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'formatCheck1' });
  t.after(() => m.close());
  const request = async (id, body) => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), ...body } })).request.rid;

  await t.test('edit(done): 쪽 설정이 표를 넘치게 하면 영수증 첫 줄이 넘침 — 첫 done 은 되돌리고 둘째 done 은 끝낸다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검.hwpx');
    const rid = await request(d.id, { instruction: '용지를 19×26cm 로 바꿔 줘' });
    await m.task(d.id, rid);
    const r = await m.edit(d.id, [PAPER], { rid, attempt: 1 });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 300));
    assert.match(r.check, /^넘침 2\(s0\/p\d+#t0 표 폭 150 > 본문 130mm …\) · 번호 3/);
    assert.match(r.check, new RegExp(`자세히 read\\(view='check', id='${rid}'\\)$`));
    assert.equal(r.pages?.format_check, undefined, '자세한 목록은 영수증에 싣지 않는다');
    // 자세히 보기: 대기 제안을 모두 반영한 사본
    const v = await m.read(d.id, { view: 'check', id: String(rid) });
    assert.match(v.basis, new RegExp(`요청 #${rid} 의 대기 제안을 모두 반영한 사본`));
    assert.deepEqual(v.counts, { 넘침: 2, 번호: 3, '서식 일치': 1 });
    assert.ok(v.items.every((x) => x.group && x.text && x.fix));
    assert.equal(v.hangul, undefined, '한/글이 없는 서버는 대조 단추를 보이지 않는다');
    // 요청 카드 요약(r.formatCheck)
    const req = (await A(`/api/docs/${d.id}/requests`)).find?.((x) => x.rid === rid) || (await A(`/api/docs/${d.id}/requests/${rid}`));
    assert.equal((req.request || req).formatCheck.n, 6);   // 2026-12-18 남은 틀 글 3 을 뺐다
    // REST [점검 보기]
    const rest = await A(`/api/docs/${d.id}/requests/${rid}/check`);
    assert.equal(rest.total, 6);
    // done: 처음은 되돌린다(저장은 됐다)
    const at = (t) => checkFixtureDoc().refOf(t);   // 받침 문서의 주소(쪽 설정은 문단을 옮기지 않는다)
    const first = await m.edit(d.id, [{ op: 'replace', at: at('결론은 다음과 같다.'), find: '다음과', with: '아래와' }], { rid, attempt: 1, done: '용지를 바꿨다' });
    assert.equal(first.completed, false, JSON.stringify(first).slice(0, 600));
    assert.match(first.complete_note, /서식 점검에 새 넘침·글머리 겹침이 생긴다/);
    assert.match(first.complete_note, /table_edit \{table:'s0\/p\d+#t0', ops:\[\{op:'table', width_mm:130\}\]\}/);
    assert.doesNotMatch(first.complete_note, /자동 글머리/, '원래 있던 글머리 겹침은 되돌림 글에 싣지 않는다');
    assert.match(first.complete_note, /같은 done 을 다시 주면(?:\(edit 의 done 만 또는 finish 의 summary\))? 완료된다/);   // [hwpx-cowork] 2026-12-13 done 만 = finish 를 괄호로 알림
    const second = await m.edit(d.id, [{ op: 'replace', at: at('후속 연구가 필요하다.'), find: '후속', with: '이후' }], { rid, attempt: 1, done: '용지를 바꿨다 — 표 폭은 사람이 정한다' });
    assert.equal(second.completed, true, JSON.stringify(second).slice(0, 300));
  });

  await t.test('finish(summary): 결과가 남은 요청도 같은 되돌림 — 한 번만', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검2.hwpx');
    const rid = await request(d.id, { instruction: '용지를 바꿔 줘' });
    await m.task(d.id, rid);
    const saved = await m.edit(d.id, [PAPER], { rid, attempt: 1 });
    assert.match(saved.check, /^넘침/);
    const first = await m.finish(d.id, rid, { summary: '용지를 바꿨다', expected_attempt: 1 });
    assert.equal(first.completed, false);
    assert.match(first.check, /^넘침 2/);
    const second = await m.finish(d.id, rid, { summary: '용지를 바꿨다', expected_attempt: 1 });
    assert.equal(second.completed, true);
  });

  await t.test('넘침·번호가 없으면 done 은 바로 끝난다 · 항목이 없으면 영수증에 check 칸이 없다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A.hwpx');
    const rid = await request(d.id, { instruction: '한 줄 고쳐 줘' });
    const brief = await m.task(d.id, rid);
    assert.ok(brief);
    const at = new HwpxDoc(containerFromBytesSync(makeAgency('A').bytes)).paragraphs({ nested: false }).find((p) => p.text.includes('신청 절차를 4단계에서'))?.ref;
    assert.ok(at, '고칠 문단');
    const r = await m.edit(d.id, [{ op: 'replace', at, find: '4단계', with: '네 단계' }], { rid, attempt: 1, done: '한 줄 고쳤다' });
    assert.equal(r.check, undefined, JSON.stringify(r).slice(0, 300));
    assert.equal(r.completed, true);
  });

  await t.test('한/글 대조 REST: 관리자만(편집자 403) · 한/글이 없는 서버는 404 NO_HANGUL', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검3.hwpx');
    const rid = await request(d.id, { instruction: '아무것' });
    const post = (who) => fetch(`${srv.base}/api/docs/${d.id}/requests/${rid}/check/hangul`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens[who]}` } });
    const ed = await post('a');
    assert.equal(ed.status, 403);
    assert.equal((await ed.json()).error, 'FORBIDDEN');
    const ad = await post('admin');
    assert.equal(ad.status, 404);
    assert.equal((await ad.json()).error, 'NO_HANGUL');
  });

  // 받침 문서에 쪽 설정(19×26cm)을 미리 반영한 것 — 표 두 개가 처음부터 넘친다
  const overflowingBytes = () => { const { doc } = checkFixtureDoc(); editPageLayout(doc, [PAPER]); return Buffer.from(docBytesSync(doc)); };
  const at = (t) => checkFixtureDoc().refOf(t);
  const reqOf = async (id, rid) => (await A(`/api/docs/${id}/requests`)).find((x) => x.rid === rid);

  await t.test('원래 있던 항목만 남은 done 은 되돌리지 않는다(오타 하나 · 메모만)', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, overflowingBytes(), '점검4.hwpx');
    const rid = await request(d.id, { instruction: '오타 하나 고쳐 줘' });
    await m.task(d.id, rid);
    const r = await m.edit(d.id, [{ op: 'replace', at: at('결론은 다음과 같다.'), find: '다음과', with: '아래와' }], { rid, attempt: 1, done: '오타를 고쳤다' });
    assert.equal(r.completed, true, JSON.stringify(r).slice(0, 400));
    assert.match(r.check, /^넘침 2/, '원래 있던 넘침은 영수증 한 줄에는 보인다');
    const v = await m.read(d.id, { view: 'check' });
    assert.ok(v.items.every((x) => !x.fresh), '지금 문서 기준 — 새로 생긴 항목 없음');
    const rid2 = await request(d.id, { instruction: '의견만 남겨 줘' });
    await m.task(d.id, rid2);
    const memo = await m.edit(d.id, [{ op: 'memo', at: at('후속 연구가 필요하다.'), text: '근거를 더하면 좋겠습니다' }], { rid: rid2, attempt: 1, done: '의견을 남겼다' });
    assert.equal(memo.completed, true, JSON.stringify(memo).slice(0, 400));
  });

  await t.test('대화 검토 모드 차례의 done 은 되돌리지 않는다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, overflowingBytes(), '점검5.hwpx');
    const target = { ref: at('후속 연구가 필요하다.'), start: 0, end: 2, text: '후속' };
    const sent = await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '이 부분 검토해 줘', mode: 'review', route: 'queue', target } });
    const rid = sent.thread.turns.at(-1).rid;
    await m.task(d.id, rid);
    const r = await m.edit(d.id, [{ op: 'memo', at: target.ref, text: '근거 문헌을 밝히면 좋겠습니다' }], { rid, attempt: 1, done: '검토 의견을 남겼다' });
    assert.equal(r.completed, true, JSON.stringify(r).slice(0, 400));
  });

  await t.test('되돌린 뒤 모델이 멈추면 실행기의 실패 닫기가 그 done 요약으로 완료한다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검6.hwpx');
    const rid = await request(d.id, { instruction: '용지를 바꿔 줘' });
    await m.task(d.id, rid);
    const first = await m.edit(d.id, [PAPER], { rid, attempt: 1, done: '용지를 19×26cm 로 바꿨다' });
    assert.equal(first.completed, false);
    // 모델이 여기서 멈춤 → 실행기(같은 세션)가 MCP_INCOMPLETE 로 실패 닫기를 보낸다
    const closed = await runnerRest(srv, 'a', 'formatCheck1').finish(d.id, rid, { status: 'failed', error: 'AI가 요청을 끝내는 도구를 부르지 않고 멈췄습니다', attempt: 1 });
    assert.equal(closed.status, 'done', JSON.stringify(closed));
    const req = await reqOf(d.id, rid);
    assert.equal(req.status, 'done');
    assert.match(JSON.stringify(req), /용지를 19×26cm 로 바꿨다/, '되돌린 done 의 요약');
    // 되돌린 요약이 없는 요청은 그대로 실패
    const rid2 = await request(d.id, { instruction: '아무것' });
    await m.task(d.id, rid2);
    const failed = await runnerRest(srv, 'a', 'formatCheck1').finish(d.id, rid2, { status: 'failed', error: '멈춤', attempt: 1 });
    assert.equal(failed.status, 'failed');
  });

  await t.test('다시 요청하면(새 시도) 되돌림을 다시 한 번 · 카드 요약은 새 시도에서 비운다 · 거절하면 요약이 낡아 빠진다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검7.hwpx');
    const rid = await request(d.id, { instruction: '용지를 바꿔 줘' });
    await m.task(d.id, rid);
    const b1 = await m.edit(d.id, [PAPER], { rid, attempt: 1, done: '용지를 바꿨다' });
    assert.equal(b1.completed, false);
    assert.equal((await reqOf(d.id, rid)).formatCheck.n > 0, true, '카드 요약');
    const f = await m.finish(d.id, rid, { error: '다른 사정으로 그만둔다', expected_attempt: 1 });
    assert.notEqual(f.completed, true);
    await A(`/api/docs/${d.id}/requests/${rid}/retry`, { method: 'POST' });
    const after = await reqOf(d.id, rid);
    assert.equal(after.attempt, 2);
    assert.equal(after.formatCheck, undefined, '새 시도에서는 지난 시도의 요약을 싣지 않는다');
    await m.task(d.id, rid);
    const pend = (await A(`/api/docs/${d.id}/proposals`)).filter((p) => p.rid === rid && p.status === 'pending');
    const b2 = pend.length
      ? await m.edit(d.id, [{ op: 'replace', at: at('후속 연구가 필요하다.'), find: '후속', with: '이후' }], { rid, attempt: 2, done: '용지를 바꿨다(2)' })
      : await m.edit(d.id, [PAPER], { rid, attempt: 2, done: '용지를 바꿨다(2)' });
    assert.equal(b2.completed, false, `새 시도도 한 번 되돌린다: ${JSON.stringify(b2).slice(0, 300)}`);
    assert.ok((await reqOf(d.id, rid)).formatCheck?.n > 0, '새 시도의 셈');
    // 이 요청의 대기 제안을 거절하면 카드 요약은 낡아 빠진다(다시 세면 다시 생긴다)
    const pend2 = (await A(`/api/docs/${d.id}/proposals`)).filter((p) => p.rid === rid && p.status === 'pending');
    for (const p of pend2) await A(`/api/docs/${d.id}/proposals/${p.pid}/reject`, { method: 'POST', body: {} });
    assert.equal((await reqOf(d.id, rid)).formatCheck, undefined, '거절 뒤 낡은 요약은 싣지 않는다');
  });

  await t.test('보기만 하는 사람: 점검 보기는 지난 셈만(반영 흉내 없음) · 한/글 대조 403', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검8.hwpx');
    const rid = await request(d.id, { instruction: '용지를 바꿔 줘' });
    await m.task(d.id, rid);
    await m.edit(d.id, [PAPER], { rid, attempt: 1 });
    const V = srv.api(viewer);
    const v = await V(`/api/docs/${d.id}/requests/${rid}/check`);
    assert.equal(v.basis, '지난 점검');
    assert.deepEqual(v.items, []);
    assert.ok(v.total > 0);
    const h = await fetch(`${srv.base}/api/docs/${d.id}/requests/${rid}/check/hangul`, { method: 'POST', headers: { Authorization: `Bearer ${viewer.token}` } });
    assert.equal(h.status, 403);
  });
});

test('독립 검토 고침(순수): 새로 생긴 항목 가르기 · 다단 쪽 기준 표 · 숨은 그림 주소 · 표 N 단위·손 캡션', () => {
  // 새로 생긴 항목: 주소만 밀린 같은 문제는 원래 것 — 새 넘침만 fresh
  const { doc } = checkFixtureDoc();
  const before = formatCheck(doc, {});
  editPageLayout(doc, [PAPER]);
  const after = markFresh(formatCheck(doc, {}), before);
  assert.equal(after.fresh_blocking, 2, '새 넘침 둘(글머리 겹침은 원래 있던 것)');
  assert.deepEqual(after.items.filter((x) => x.fresh).map((x) => x.kind), ['table_width', 'table_width']);
  assert.equal(markFresh(before, before).fresh_blocking, 0);
  assert.ok(checkList(after).some((x) => x.fresh === true));

  // 다단(2단): 글자처럼·단 기준 표는 단 폭과, 쪽 기준(단을 가로지름) 표는 다단 나누기 전 본문 폭과 견준다
  const cols = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  cols.insertTableAfter(0, 0, { rows: [['가', '나'], ['1', '2']], headerRows: 1 });
  const sec = cols.sections[0];
  sec.load(sec.xml.replace(/(<hp:colPr\b[^>]*\bcolCount=")\d+"/, '$12"'));
  assert.match(formatCheck(cols, {}).items.find((x) => x.kind === 'table_width')?.text || '', /표 폭 150 > 본문 75mm/, '글자처럼 취급한 표는 단 폭');
  sec.load(sec.xml.replace(/(<hp:tbl\b[\s\S]*?<hp:pos\b[^>]*?)treatAsChar="1"/, '$1treatAsChar="0"').replace(/(<hp:tbl\b[\s\S]*?<hp:pos\b[^>]*?)horzRelTo="\w+"/, '$1horzRelTo="PAGE"'));
  assert.deepEqual(formatCheck(cols, {}).items.filter((x) => x.kind === 'table_width'), [], '쪽 기준 표 150mm 는 본문 150mm 안');
  sec.load(sec.xml.replace(/(<hp:tbl\b[\s\S]*?<hp:pos\b[^>]*?)horzRelTo="\w+"/, '$1horzRelTo="COLUMN"'));
  assert.equal(formatCheck(cols, {}).items.filter((x) => x.kind === 'table_width').length, 1, '단 기준 표는 단 폭');

  // 숨은 그림(변경 추적으로 지운 것)을 먼저 거른 뒤 센다 — 같은 문단 둘째 그림의 주소는 '#1'
  const pics = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  pics.insertPictureAfter(0, 0, { data: logoPng(96, 96, 'ring'), widthMm: 30 });
  const ps = pics.sections[0]; const p0 = scanPictures(ps)[0];
  const wide = ps.xml.slice(p0.start, p0.end).replace(/<hp:curSz width="\d+"/, '<hp:curSz width="99000"');
  ps.load(ps.xml.slice(0, p0.end) + wide + ps.xml.slice(p0.end));
  const firstStart = scanPictures(ps)[0].start;
  pics._hiddenPicture = (pic) => pic.start === firstStart;
  assert.deepEqual(formatCheck(pics, {}).items.filter((x) => x.kind === 'picture_width').map((x) => x.ref), [`${p0.owner.ref}#1`]);

  // '표 N' 셈: 단위가 붙은 '표 3개'·손으로 쓴 캡션 문단 '<표 3> 제목' 은 참조로 보지 않는다
  const refs = checkFixtureDoc();
  const one = refs.doc.paragraphs({ nested: false }).find((p) => p.text === '자료는 기관 누리집에서 받았다.');
  refs.doc.insertFinalParagraphsAfter(0, Number(one.ref.split('/p')[1]), ['표 3개를 더 만들었다.', '<표 7> 손으로 쓴 제목']);
  const mm = formatCheck(refs.doc, {}).items.filter((x) => x.kind === 'ref_mismatch').map((x) => x.text);
  assert.ok(mm.every((t) => !/'표 3'|'표 7'/.test(t)), mm.join(' / '));
  assert.equal(mm.length, 1, '받침의 표 1 하나만');

  // 캡션 없는 번호 표의 고치는 길: 모델이 받는 table 꼴에 numbering 칸이 있을 때만(레인 A — 기관 서식 켬의 꼴) numbering:'none' 도 싣는다
  assert.doesNotMatch(FIX.numbered_no_caption('표', 's0/p1#t0'), /numbering/);
  setAgencySkill(true);
  try { assert.match(FIX.numbered_no_caption('표', 's0/p1#t0'), /table_edit \{table:'s0\/p1#t0', ops:\[\{op:'table', numbering:'none'\}\]\}/); }
  finally { setAgencySkill(false); }
});

test('한/글 대조: 동시에 둘이면 BUSY(409 ServiceError) · 실패는 HANGUL_FAILED(502) · 쪽 수는 차례 고치기 전과', async () => {
  const bytes = checkFixtureBytes();
  let release; const gate = new Promise((r) => { release = r; });
  const slow = hangulCompare(bytes, { runner: async () => { await gate; return { open: true, pages: 1, pages_after_toc: 3, saved: false }; }, serverPages: 1 });
  await assert.rejects(hangulCompare(bytes, { runner: async () => ({ open: true, pages: 1 }) }), (e) => e instanceof ServiceError && e.code === 'BUSY' && e.status === 409);
  release();
  const done = await slow;
  assert.equal(done.same, true, '차례를 새로 고친 뒤 쪽 수(3)가 아니라 고치기 전(1)과 견준다');
  await assert.rejects(hangulCompare(bytes, { runner: async () => ({ error: '열지 못함' }) }), (e) => e instanceof ServiceError && e.code === 'HANGUL_FAILED' && e.status === 502);
});

test('한/글에 넘기는 사본: 문서 매크로(Scripts/)·바깥 연결(UNC·URL·끼워 넣지 않은 항목)을 걷고 나머지는 그대로', async () => {
  const c = readZipSync(checkFixtureBytes());
  const hpfName = c.order.find((n) => /content\.hpf$/i.test(n));
  const files = new Map(c.files); const order = [...c.order];
  const add = (n, text) => { files.set(n, Buffer.from(text, 'utf8')); order.push(n); };
  add('Scripts/headerScripts', 'function OnDocument_New() {}');
  add('Scripts/sourceScripts', 'function OnDocument_Open() {}');
  let hpf = Buffer.from(files.get(hpfName)).toString('utf8');
  hpf = hpf.replace(/<\/opf:manifest>/, '<opf:item id="headerScripts" href="Scripts/headerScripts" media-type="application/x-javascript;charset=utf-16"/><opf:item id="far" href="\\\\evil\\share\\a.png" media-type="image/png" isEmbeded="0"/><opf:item id="web" href="http://example.invalid/a.png" media-type="image/png"/></opf:manifest>');
  files.set(hpfName, Buffer.from(hpf, 'utf8'));
  const secName = c.order.find((n) => /section0\.xml$/i.test(n));
  const secXml = Buffer.from(files.get(secName)).toString('utf8').replace('<hp:p ', '<hp:p data-link="\\\\evil\\share\\x" ');
  files.set(secName, Buffer.from(secXml, 'utf8'));
  const dirty = writeZipSync(new HwpxContainer(files, order));
  const { bytes, removed } = hangulSafeCopy(dirty);
  const out = readZipSync(bytes);
  assert.ok(!out.order.some((n) => /^Scripts\//.test(n)), '매크로 항목 없음');
  const outHpf = Buffer.from(out.files.get(hpfName)).toString('utf8');
  assert.doesNotMatch(outHpf, /Scripts\/|evil|example\.invalid/);
  assert.doesNotMatch(Buffer.from(out.files.get(secName)).toString('utf8'), /evil/);
  assert.ok(removed.length >= 5, removed.join(' / '));
  for (const n of c.order) if (n !== hpfName && n !== secName) assert.deepEqual(Buffer.from(out.files.get(n)), Buffer.from(c.files.get(n)), `${n} 그대로`);
  // 걷을 것이 없으면 바이트 그대로
  const clean = checkFixtureBytes();
  assert.equal(hangulSafeCopy(clean).bytes, clean);
  // 열리는 문서 그대로(엔진으로 다시 읽힌다)
  assert.ok(new HwpxDoc(containerFromBytesSync(bytes)).paragraphs({ nested: false }).length > 5);
});

// 가짜 OpenAI 응답(유료 API 를 부르지 않는다): 도구 호출들 또는 글
const fakeOpenAi = ({ calls = [], text = '' } = {}) => new Response(JSON.stringify({ status: 'completed', model: 'fake-gpt', usage: { input_tokens: 10, output_tokens: 2 },
  output: calls.length ? calls.map(([name, args], i) => ({ type: 'function_call', call_id: `call_${i}_${name}`, name, arguments: JSON.stringify(args) }))
    : [{ type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text }] }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });

test('되돌린 뒤 모델이 멈춤 → 개인 API 실행기(worker)도 실패가 아니라 그 done 요약으로 완료', { timeout: 60000 }, async () => {
  const srv = await startServer({ env: { HWPX_COWORK_HANGUL_CHECK: '0' }, config: { tutorial: { enabled: false } } }); let worker;
  try {
    const api = srv.api('a');
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), '점검w.hwpx');
    let calls = 0;
    const model = new AiProposer({ ai: { provider: 'openai', model: 'fake-gpt', gateway: 'baze', enabled: true } }, { key: 'fake-api-key', fetch: async (_url, init) => {
      if (init.method === 'GET') return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      calls++;
      if (calls === 1) return fakeOpenAi({ calls: [['edit', { ops: [PAPER], done: '용지를 19×26cm 로 바꿨습니다.' }]] });
      return fakeOpenAi({ text: '처리했습니다.' });   // 되돌림을 받고 끝내는 도구 없이 멈춤
    } });
    worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: model, agent: '개인 시험 API', log() {}, timing: { pollMs: 100 } });
    const request = (await api(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', target: DOC_TARGET(), instruction: '용지를 바꿔 줘', route: 'queue' } })).request;
    worker.start();
    const end = Date.now() + 40000; let view;
    while (Date.now() < end && !['done', 'failed'].includes((view = await api(`/api/docs/${d.id}/requests/${request.rid}`)).status)) await new Promise((r) => setTimeout(r, 100));
    assert.equal(view.status, 'done', view.error || '');
    assert.equal(view.aiSummary, '용지를 19×26cm 로 바꿨습니다.');
    assert.ok(view.formatCheckBounced?.summary, `되돌림 기록: ${JSON.stringify(view.formatCheck)}`);
    const end2 = Date.now() + 5000;
    while (worker.stats().completed < 1 && Date.now() < end2) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual([worker.stats().completed, worker.stats().failed], [1, 0]);
  } finally { await worker?.stop(); await srv.stop(); }
});

test('되돌린 뒤 모델이 멈춤 → 서버 AI(_runAiV2)도 그 done 요약으로 완료', { timeout: 60000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fc-ai-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const user = { name: '시험 사용자', role: 'admin' };
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'check.hwpx', bytes: checkFixtureBytes(), by: user.name }).id;
  let n = 0;
  service.personalAi = createPersonalAi({ config, fetchImpl: async () => (++n === 1 ? fakeOpenAi({ calls: [['edit', { ops: [PAPER], done: '용지를 바꿨습니다.' }]] }) : fakeOpenAi({ text: '처리했습니다.' })) });
  service.personalAi.save(user, { provider: 'openai', gateway: 'baze', model: 'fake-gpt', key: 'fake-api-key-fc' });
  const out = await service.createRequest(docId, { kind: 'instruct', route: 'server', target: { scope: 'document' }, instruction: '용지를 바꿔 줘' }, user);
  assert.equal(out.request.status, 'done', out.request.error || '');
  assert.equal(out.request.aiSummary, '용지를 바꿨습니다.');
  assert.ok(n >= 2, '되돌림 뒤 모델을 다시 불렀다');
});

// 2026-12-10 측정 12회: 표지·인준지·제목 쪽(찬 비율 2~10%)이 거의 빈 쪽으로 잡혔다 — 그 쪽과 다음 쪽이 모두 서식이 정한 자리(문서 첫 쪽·새 구역·쪽 나누기)에서
// 시작하면 서식대로 짧은 쪽이라 세지 않는다. 앞 쪽에서 넘친 몇 줄(다음 쪽이 새 장이어도)·다음 쪽으로 밀린 큰 그림은 그대로 센다(server/layout-worker.js dropIntendedSparse)
test('거의 빈 쪽: 서식이 정한 새 쪽(표지)은 세지 않고, 넘친 몇 줄·밀린 그림이 남긴 쪽은 센다', { timeout: 120000 }, async () => {
  const blank = () => new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
  const breakBefore = (doc, idx) => { const ps = doc.paragraphs({ nested: false }); formatParagraphs(doc, idx.map((i) => ps[i].ref), { paragraph: { pageBreakBefore: true } }); fin(doc); };
  const long = '가상 문단의 긴 글이다. '.repeat(30);
  // ① 표지(두 줄) → 쪽 나누기로 시작하는 본문
  const cover = fin(blank()); cover.insertFinalParagraphsAfter(0, 0, ['가상 표지 제목', '가상대학교', long, long]); fin(cover); breakBefore(cover, [3]);
  // ② 한 줄 문단 36개 — 끝 한 줄이 둘째 쪽으로 넘치고, 셋째 쪽은 쪽 나누기로 시작하는 새 장
  const over = fin(blank()); over.insertFinalParagraphsAfter(0, 0, [...Array.from({ length: 36 }, (_, i) => `가상 한 줄 ${i + 1}`), '다음 장 제목', long]); fin(over); breakBefore(over, [37]);
  // ③ 글 여섯 줄 뒤 큰 그림 — 그림이 다음 쪽으로 밀린다(첫 쪽 찬 비율 15% — 이 시험은 문턱 0.2 로 작업자의 판정만 본다)
  const pic = fin(blank()); pic.insertFinalParagraphsAfter(0, 0, ['앞 글 한 줄', '앞 글 둘', '앞 글 셋', '앞 글 넷', '앞 글 다섯', '뒤 글 한 줄']); fin(pic);
  pic.insertPictureAfter(0, 5, { data: logoPng(60, 160, 'diamond'), widthMm: 90 }); fin(pic);
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([cover, over, pic].map((d) => ({ bytes: new Uint8Array(docBytesSync(d)) })), { sparseBelow: 0.2, waitMs: 60000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [c, o, p] = r.results; const sparse = (x) => (x.fills || []).filter(([, f]) => f < 0.2).map(([pg]) => pg);
    assert.equal(c.pages, 2); assert.deepEqual(sparse(c), [], '표지 쪽은 서식이 정한 새 쪽'); assert.deepEqual(c.intendedShort, [0]);
    assert.equal(o.pages, 3); assert.deepEqual(sparse(o), [1], '넘친 한 줄만 있는 쪽은 센다(다음 쪽이 쪽 나누기여도)'); assert.equal(o.intendedShort, undefined);
    assert.equal(p.pages, 2); assert.deepEqual(sparse(p), [0], '큰 그림이 밀려 남은 쪽은 센다'); assert.equal(p.intendedShort, undefined);
  } finally { await lc.stop(); }
});

test('웹: 판 폴더와 루트 web/ 의 점검 화면 파일이 같다', () => {
  const live = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  const dir = /cowork-[\w.-]+\//.exec(live)?.[0];
  assert.ok(dir, '판 폴더');
  const a = fs.readFileSync(path.join(root, 'web', dir, 'format-check.js'), 'utf8');
  const b = fs.readFileSync(path.join(root, 'web', 'format-check.js'), 'utf8');
  assert.equal(a, b);
});
