// tests/mcp_format_bundle.test.mjs — 서식 묶음 edit {bundle:'format'}(2026-12-10 — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.4-4, 사용자 결정 3, server/format-bundle.js).
// 한 호출의 제안 = 묶음 하나: 반영·거절·되돌리기·다시 열기·[모두 반영]·[모두 되돌리기]·자동 반영·거두기가 묶음째로 도는지, 대기 주소 옮기기·STALE 이 묶음과 어긋나지 않는지,
// 저장 전 차례 반영 검사·검토 쪽 그림. 임시 서버(빈 포트·임시 data·모의 AI)만 — 운영 data/·config.json 을 쓰지 않는다. 문서는 모두 가상.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { requestItems, bundleLabel } from '../server/memotext.js';
import { checkFixtureBytes } from './helpers/format-check-fixture.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const accept = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const textsDoc = (texts) => { const doc = loadDoc(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); accept(doc); return saveDoc(doc); };
const DOC_TARGET = (ref = 's0/p0') => ({ ref, start: 0, end: 0, text: '', refs: [ref], scope: 'document' });
const BODY = ['□ 추진 배경', '○ 시험 결과를 정리함', '○ 대상 기관 12곳', '□ 주요 내용', '○ 신청 절차 줄임'];

test('서식 묶음: 묶음째 반영·거절·되돌리기', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'formatBundle1' });
  t.after(() => m.close());
  const request = async (id, body = {}) => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: '서식을 고쳐 줘', ...body } })).request.rid;
  const rawEdit = async (args) => JSON.parse((await m.raw('edit', args)).content[0].text);
  const props = async (id) => { const l = await A(`/api/docs/${id}/proposals`); return (Array.isArray(l) ? l : l.proposals).sort((a, b) => a.pid - b.pid); };
  const texts = async (id) => {
    const doc = loadDoc(Buffer.from(await (await fetch(`${srv.base}/api/docs/${id}/file?kind=working`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer()));
    return { doc, lines: doc.sections[0].bodyParas.map((p) => doc.text(p.ref, 'final')) };
  };
  const post = async (url, body) => {
    const res = await fetch(`${srv.base}${url}`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  };
  // 문서 하나 + 묶음 하나(글 바꾸기 · 문단 넣기 · 서식 · 스타일 짓기 — 바꿈 2·넣기 1·서식 1·쪽 구성 1)
  const setup = async (name, { more = [], extra = {} } = {}) => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), `${name}.hwpx`);
    const rid = await request(d.id);
    await m.task(d.id, rid);
    const r = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format', ...extra, ops: [
      { op: 'replace', at: 's0/p2', find: '시험 결과', with: '시범 운영 결과' },
      { op: 'insert', after: 's0/p3', text: '○ 새로 넣은 문단' },
      { op: 'format', at: 's0/p1', char: { bold: true } },
      { op: 'styles', define: [{ name: '묶음 제목', char: { bold: true, sizePt: 15 } }] },
      { op: 'replace', at: 's0/p5', find: '신청 절차', with: '신청 단계' },
      ...more,
    ] });
    return { d, rid, r };
  };

  await t.test('저장: 제안마다 같은 묶음 열쇠 · 영수증 bundle · 항목 하나(atomic)', async () => {
    const { d, r } = await setup('저장');
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 600));
    assert.equal(r.bundle.kind, 'format');
    const ps = await props(d.id);
    assert.equal(r.bundle.count, ps.length);
    assert.equal(ps.length, 4, '바꿈 2 · 넣기 1 · 쪽 구성 1(스타일 짓기 + 글자 서식 — 구조 op 는 한 제안)');
    const key = ps[0].formatBundle;
    assert.ok(key && ps.every((p) => p.formatBundle === key && p.bundle === key && p.status === 'pending'));
    const items = requestItems(ps);
    assert.equal(items.length, 1, '항목 하나');
    assert.equal(items[0].atomic, true);
    assert.equal(bundleLabel(ps), '새 문단 1 넣기 · 바꿈 2곳 · 쪽 구성·스타일 1');
  });

  await t.test('하나를 반영하면 묶음째 · 되돌리면 묶음째 · 다시 열기·거절도 묶음째', async () => {
    const { d } = await setup('하나씩');
    const before = (await texts(d.id)).lines;
    const ps = await props(d.id);
    const ap = await post(`/api/docs/${d.id}/proposals/${ps[2].pid}/apply`);
    assert.equal(ap.status, 200, JSON.stringify(ap.data));
    let now = await props(d.id);
    assert.ok(now.every((p) => p.status === 'applied'), now.map((p) => p.status).join());
    const { lines, doc } = await texts(d.id);
    assert.deepEqual(lines.slice(1), ['□ 추진 배경', '○ 시범 운영 결과를 정리함', '○ 대상 기관 12곳', '○ 새로 넣은 문단', '□ 주요 내용', '○ 신청 단계 줄임']);
    assert.ok(doc.formattingCatalog().styles.some((s) => s.name === '묶음 제목'), '스타일도 함께');
    const un = await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/undo`);
    assert.equal(un.status, 200, JSON.stringify(un.data));
    now = await props(d.id);
    assert.ok(now.every((p) => p.status === 'undone'), now.map((p) => p.status).join());
    assert.deepEqual((await texts(d.id)).lines, before, '되돌리면 처음 글 그대로');
    assert.equal((await post(`/api/docs/${d.id}/proposals/${ps[3].pid}/reopen`)).status, 200);
    assert.ok((await props(d.id)).every((p) => p.status === 'pending'));
    assert.equal((await post(`/api/docs/${d.id}/proposals/${ps[1].pid}/reject`)).status, 200);
    assert.ok((await props(d.id)).every((p) => p.status === 'rejected'));
  });

  await t.test('[모두 반영]·구성원 하나만 적은 반영 · [모두 되돌리기]가 묶음째', async () => {
    const { d, rid } = await setup('모두');
    const before = (await texts(d.id)).lines;
    const ps = await props(d.id);
    const res = await post(`/api/docs/${d.id}/requests/${rid}/resolve`, { apply: [ps[1].pid] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.counts.applied, ps.length, '구성원 하나만 적어도 묶음째');
    const undo = await post(`/api/docs/${d.id}/requests/${rid}/undo`);
    assert.equal(undo.status, 200, JSON.stringify(undo.data));
    assert.equal(undo.data.undone.length, ps.length);
    assert.ok((await props(d.id)).every((p) => p.status === 'pending'));
    assert.deepEqual((await texts(d.id)).lines, before);
    const both = await post(`/api/docs/${d.id}/requests/${rid}/resolve`, { apply: [ps[0].pid], reject: [ps[1].pid] });
    assert.equal(both.status, 400, '한 묶음을 반영·거절 두 목록에');
    const rest = await post(`/api/docs/${d.id}/requests/${rid}/resolve`, { apply: 'rest' });
    assert.equal(rest.data.counts.applied, ps.length);
  });

  await t.test('대기 주소 옮기기: 앞에 넣은 다른 제안을 먼저 반영해도 묶음은 옮겨진 자리에', async () => {
    const { d, rid } = await setup('주소');
    const other = await m.edit(d.id, [{ op: 'insert', after: 's0/p1', text: '○ 앞에 넣은 다른 제안' }], { rid, attempt: 1 });
    assert.equal(other.failed, undefined, JSON.stringify(other));
    const otherPid = other.saved[0].pid;
    assert.equal((await post(`/api/docs/${d.id}/proposals/${otherPid}/apply`)).status, 200);
    const ps = (await props(d.id)).filter((p) => p.formatBundle);
    assert.ok(ps.some((p) => p.ref === 's0/p3'), `옮겨진 주소: ${ps.map((p) => p.ref).join()}`);
    const ap = await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/apply`);
    assert.equal(ap.status, 200, JSON.stringify(ap.data));
    assert.deepEqual((await texts(d.id)).lines.slice(1), ['□ 추진 배경', '○ 앞에 넣은 다른 제안', '○ 시범 운영 결과를 정리함', '○ 대상 기관 12곳', '○ 새로 넣은 문단', '□ 주요 내용', '○ 신청 단계 줄임']);
  });

  await t.test('STALE: 뒤 구성원의 대상이 바뀌면 묶음 전체를 반영하지 않는다(앞 구성원도) · [모두 반영]은 묶음만 실패로 적는다', async () => {
    const { d, rid } = await setup('낡음');
    // 다른 요청이 같은 글을 먼저 고친다(같은 요청 안의 겹침은 저장 때 거절된다 — 글 범위 반영 검사)
    const rid2 = await request(d.id, { instruction: '다른 일' });
    await m.task(d.id, rid2);
    const other = await m.edit(d.id, [{ op: 'replace', at: 's0/p5', find: '신청 절차 줄임', with: '절차를 새로 짬' }], { rid: rid2, attempt: 1 });
    const otherPid = other.saved[0].pid;
    assert.equal((await post(`/api/docs/${d.id}/proposals/${otherPid}/apply`)).status, 200);
    const before = (await texts(d.id)).lines;
    const ps = (await props(d.id)).filter((p) => p.formatBundle);
    const ap = await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/apply`);
    assert.equal(ap.status, 409, JSON.stringify(ap.data));
    assert.equal(ap.data.error, 'BUNDLE_PARTIAL');
    assert.ok((await props(d.id)).filter((p) => p.formatBundle).every((p) => p.status === 'pending'), '구성원 모두 대기 그대로');
    assert.deepEqual((await texts(d.id)).lines, before, '앞 구성원(s0/p2 바꿈)도 반영되지 않았다');
    // 다른 대기 제안과 함께 [모두 반영] — 묶음은 사본에서 먼저 반영해 보고 묶음째 실패, 다른 것은 반영
    const plain = await m.edit(d.id, [{ op: 'replace', at: 's0/p3', find: '12곳', with: '열두 곳' }], { rid, attempt: 1 });
    const res = await post(`/api/docs/${d.id}/requests/${rid}/resolve`, { apply: 'rest' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const byPid = new Map(res.data.results.map((x) => [x.pid, x]));
    assert.equal(byPid.get(plain.saved[0].pid).ok, true);
    assert.ok(ps.every((p) => byPid.get(p.pid)?.ok === false && byPid.get(p.pid).code === 'BUNDLE_FAILED'), JSON.stringify(res.data.results));
    assert.match((await texts(d.id)).lines[3], /열두 곳/);
    assert.ok((await props(d.id)).filter((p) => p.formatBundle).every((p) => p.status === 'pending'));
  });

  await t.test('저장 전 검사: 차례대로 반영할 수 없는 묶음은 저장하지 않는다 · 비교안은 받지 않는다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '검사.hwpx');
    const rid = await request(d.id);
    await m.task(d.id, rid);
    const call = { doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format' };
    const alt = await rawEdit({ ...call, ops: [{ op: 'alternatives', at: 's0/p2', find: '시험', options: [{ text: '시범' }, { text: '실험' }] }] });
    assert.match(alt.failed?.[0]?.error || '', /비교안/);
    // [hwpx-cowork] 2026-12-13 지우기 + 같은 문단 바꾸기는 이제 받는다(같은 호출이 글을 새로 쓰는 문단은 지우지 않음 — 실험 agency5 e3-cc). 차례대로 반영할 수 없는 꼴은 지우기 + 같은 문단 서식
    const bad = await rawEdit({ ...call, ops: [{ op: 'delete_paragraphs', at: 's0/p2' }, { op: 'format', at: 's0/p2', char: { bold: true } }] });
    assert.ok(bad.failed?.length, JSON.stringify(bad).slice(0, 400));
    assert.equal((await props(d.id)).length, 0, '아무것도 저장하지 않았다');
    const dry = await rawEdit({ ...call, dry_run: true, ops: [{ op: 'replace', at: 's0/p2', find: '시험', with: '시범' }] });
    assert.equal(dry.bundle, 'format');
  });

  await t.test('거두기·수정본 반영: 묶음째 거두고, 수정본에 하나씩 넣지 않는다', async () => {
    const { d, rid } = await setup('거두기');
    const ps = await props(d.id);
    const ad = await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/adopt`, {});
    assert.ok(ad.status >= 400, JSON.stringify(ad.data));
    const w = await m.edit(d.id, [{ op: 'withdraw', pids: [ps[0].pid] }], { rid, attempt: 1 });
    assert.equal(w.withdrawn.count, ps.length, JSON.stringify(w));
    assert.equal((await props(d.id)).length, 0);
  });

  await t.test('자동 반영 문서: 완료하면 묶음째 반영', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '자동.hwpx');
    await A(`/api/docs/${d.id}/settings`, { method: 'PATCH', body: { aiApply: 'auto' } }).catch(() => null);
    const rid = await request(d.id);
    await m.task(d.id, rid);
    const r = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format', done: '서식을 묶어 고쳤습니다.', ops: [
      { op: 'replace', at: 's0/p2', find: '시험 결과', with: '시범 운영 결과' }, { op: 'format', at: 's0/p1', char: { bold: true } }] });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 500));
    const ps = await props(d.id);
    const settings = await A(`/api/docs/${d.id}`).catch(() => null);
    if (settings?.settings?.aiApply === 'auto' || ps.some((p) => p.status === 'applied')) assert.ok(ps.every((p) => p.status === 'applied'), ps.map((p) => p.status).join());
    else t.diagnostic('자동 반영 설정을 이 길로 켜지 못해 건너뜀');
  });

  await t.test('검토 쪽 그림: 반영 앞(지금 문서)·뒤(묶음만 반영해 본 사본)', async () => {
    const { d } = await setup('그림');
    const ps = await props(d.id);
    const get = async (side, page) => {
      const res = await fetch(`${srv.base}/api/docs/${d.id}/proposals/${ps[0].pid}/bundle-preview?side=${side}${page ? `&page=${page}` : ''}`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } });
      return { status: res.status, data: await res.json() };
    };
    const b = await get('before');
    if (b.status === 501) { t.diagnostic(`쪽 그림 엔진 없음: ${b.data.message}`); return; }
    assert.equal(b.status, 200, JSON.stringify(b.data).slice(0, 300));
    assert.equal(b.data.page, 1);
    assert.ok(Buffer.from(b.data.png, 'base64').subarray(1, 4).toString() === 'PNG');
    const a = await get('after', b.data.page);
    assert.equal(a.status, 200, JSON.stringify(a.data).slice(0, 300));
    assert.notEqual(a.data.png, b.data.png, '뒤 그림은 다르다');
    assert.deepEqual(a.data.pids, ps.map((p) => p.pid));
    assert.equal(a.data.failed.length, 0);
    assert.equal(a.data.state, 'pending');
    // 반영한 뒤(문서가 그대로): 앞 = 반영 전 사본 = 반영 전 앞 그림, 뒤 = 지금 문서 = 반영 전 뒤 그림
    await A(`/api/docs/${d.id}/proposals/${ps[0].pid}/apply`, { method: 'POST' });
    const b2 = await get('before'); const a2 = await get('after', b2.data.page);
    assert.equal(b2.status, 200, JSON.stringify(b2.data).slice(0, 300)); assert.equal(a2.status, 200, JSON.stringify(a2.data).slice(0, 300));
    assert.equal(b2.data.state, 'applied');
    assert.equal(b2.data.png, b.data.png, '반영한 묶음의 앞 그림 = 반영 전 문서');
    assert.equal(a2.data.png, a.data.png, '반영한 묶음의 뒤 그림 = 사본에 반영해 본 모습');
    const plain = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '보통.hwpx');
    const rid2 = await request(plain.id); await m.task(plain.id, rid2);
    const e = await m.edit(plain.id, [{ op: 'replace', at: 's0/p2', find: '시험', with: '시범' }], { rid: rid2, attempt: 1 });
    const res = await fetch(`${srv.base}/api/docs/${plain.id}/proposals/${e.saved[0].pid}/bundle-preview`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } });
    assert.equal(res.status, 400, '묶음이 아닌 제안');
  });
});

// 서식 점검(레인 C — server/format-check*.js)과 함께: 점검은 그 요청의 대기 제안을 모두 반영한 사본에서 세고(markFresh — 새로 생긴 것만 되돌림 판정),
// 묶음도 [모두 반영]에 드는 항목이므로 같은 ops 를 묶음 없이 낸 것과 영수증 check·read(view='check')·done 되돌림이 같아야 한다
test('서식 묶음 + 서식 점검: 영수증 check·자세히 보기·done 되돌림이 묶음 없는 같은 호출과 같다', async (t) => {
  const srv = await startServer({ ai: 'mock', env: { HWPX_COWORK_HANGUL_CHECK: '0' }, config: { tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'formatBundleCheck' });
  t.after(() => m.close());
  const PAPER = { op: 'paper', section: 0, fit: false, width_mm: 190, height_mm: 260, margins: { left: 30, right: 30, top: 25, bottom: 25 } };
  const run = async (name, bundle) => {
    const d = await uploadDoc(srv.base, srv.tokens.a, checkFixtureBytes(), `${name}.hwpx`);
    const rid = (await A(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: '용지를 19×26cm 로 바꿔 줘' } })).request.rid;
    await m.task(d.id, rid);
    const r = JSON.parse((await m.raw('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, done: '용지를 바꿨습니다.', ...(bundle ? { bundle: 'format' } : {}),
      ops: [PAPER, { op: 'format', at: 's0/p1', char: { bold: true } }] })).content[0].text);
    const v = await m.read(d.id, { view: 'check', id: String(rid) });
    const req = (await A(`/api/docs/${d.id}/requests/${rid}`)).request || null;
    return { d, rid, r, v, req };
  };
  const plain = await run('보통', false);
  const bun = await run('묶음', true);
  assert.equal(bun.r.failed, undefined, JSON.stringify(bun.r).slice(0, 400));
  assert.equal(bun.r.bundle.kind, 'format');
  assert.match(bun.r.check || '', /^넘침/, JSON.stringify(bun.r).slice(0, 400));
  assert.equal(bun.r.check.replace(`id='${bun.rid}'`, 'id'), plain.r.check.replace(`id='${plain.rid}'`, 'id'), '영수증 check 한 줄이 같다');
  assert.equal(bun.r.completed, plain.r.completed, 'done 되돌림 판정이 같다');
  assert.equal(bun.r.completed, false, '새 넘침이 있는 첫 done 은 되돌린다');
  assert.deepEqual(bun.v.counts, plain.v.counts);
  assert.equal(bun.v.items.filter((x) => x.fresh).length, plain.v.items.filter((x) => x.fresh).length, '새로 생긴 항목 수가 같다');
  // 묶음을 반영한 뒤에는 지금 문서가 그 사본과 같다 — 점검을 다시 세어도 같은 갈래
  const l = await A(`/api/docs/${bun.d.id}/proposals`);
  const ps = (Array.isArray(l) ? l : l.proposals).filter((p) => p.formatBundle);
  assert.ok(ps.length >= 1);
  await A(`/api/docs/${bun.d.id}/proposals/${ps[0].pid}/apply`, { method: 'POST' });
  const after = await m.read(bun.d.id, { view: 'check' });
  assert.deepEqual(after.counts, bun.v.counts, '반영한 문서의 점검 = 반영 전 사본의 점검');
});

// [2026-12-10 독립 검토 고침] 되돌리기 사본은 meta 밖 파일 · 통째/구성원별 길 구별 · 요청 없음 + 자동 반영 · 다른 편집 뒤 되돌리기 안내 ·
// 열쇠는 만들 때(저장 중 표시·방송) · 같은 거래의 수정본 반영 · [모두 반영]의 자리 기록을 사본 검사가 이어 받음
test('서식 묶음: 되돌리기 사본·자동 반영·저장 중 표시·[모두 반영] 판정(독립 검토 고침)', async (t) => {
  const { watchWs } = await import('./helpers/server.mjs');
  const srv = await startServer({ ai: 'mock', config: { tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'formatBundle3' });
  t.after(() => m.close());
  const request = async (id, ins = '서식') => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), instruction: ins } })).request.rid;
  const rawEdit = async (args) => JSON.parse((await m.raw('edit', args)).content[0].text);
  const props = async (id) => { const l = await A(`/api/docs/${id}/proposals`); return (Array.isArray(l) ? l : l.proposals).sort((a, b) => a.pid - b.pid); };
  const post = async (url, body) => {
    const res = await fetch(`${srv.base}${url}`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  const working = async (id) => Buffer.from(await (await fetch(`${srv.base}/api/docs/${id}/file?kind=working`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
  const docDir = (id) => path.join(srv.dataDir, 'docs', id);
  const metaOf = (id) => JSON.parse(fs.readFileSync(path.join(docDir(id), 'meta.json'), 'utf8'));
  const undoFiles = (id) => { try { return fs.readdirSync(path.join(docDir(id), 'undo')).filter((n) => /^b/.test(n)).sort(); } catch { return []; } };
  const lastDetail = (p) => p.log.filter((x) => x.action === 'undo').at(-1)?.detail;
  const OPS = [{ op: 'replace', at: 's0/p2', find: '시험 결과', with: '시범 운영 결과' }, { op: 'styles', define: [{ name: '묶음 제목', char: { bold: true } }] }, { op: 'replace', at: 's0/p5', find: '신청 절차', with: '신청 단계' }];
  const saveBundle = async (name, ops = OPS) => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), `${name}.hwpx`);
    const rid = await request(d.id); await m.task(d.id, rid);
    const r = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format', ops });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 500));
    return { d, rid, r, ps: await props(d.id) };
  };

  await t.test('사본은 meta 밖 파일(열쇠·기록 번호만) · 통째로 되돌리면 글·스타일이 같고 기록은 \'서식 묶음 복구\' · 다음 저장에서 지운다', async () => {
    const { d, ps } = await saveBundle('사본');
    const body = async () => { const doc = loadDoc(await working(d.id)); return { lines: doc.sections[0].bodyParas.map((x) => doc.text(x.ref, 'final')), styles: doc.formattingCatalog().styles.map((x) => x.name) }; };
    const b0 = await body();
    assert.equal((await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/apply`)).status, 200);
    const meta = metaOf(d.id);
    const anchor = meta.proposals.find((p) => p.bundleUndo);
    assert.ok(anchor, 'meta 에 사본 가리킴');
    assert.deepEqual(Object.keys(anchor.bundleUndo).sort(), ['afterRefs', 'key', 'version']);
    assert.equal(anchor.bundleUndo.version, meta.version);
    assert.ok(JSON.stringify(anchor.bundleUndo).length < 200, 'meta 에는 문서 사본이 없다(열쇠·기록 번호·주소 지문만)');
    assert.deepEqual(undoFiles(d.id), [`b${anchor.bundleUndo.key}.json`, `b${anchor.bundleUndo.key}.z`].sort());
    const un = await post(`/api/docs/${d.id}/proposals/${ps[1].pid}/undo`);
    assert.equal(un.status, 200, JSON.stringify(un.data));
    const now = await props(d.id);
    assert.ok(now.every((p) => p.status === 'undone' && lastDetail(p) === '서식 묶음 복구'), now.map((p) => `${p.status}:${lastDetail(p)}`).join());
    assert.deepEqual(await body(), b0, '통째로 되돌리면 글·스타일이 반영 전과 같다(작업 기록 메모는 상태에 맞게 다시 쓴다)');
    assert.deepEqual(undoFiles(d.id), [], '쓴 사본은 지운다');
    // 다시 열어 반영 → 사본 → 다른 반영(문서 바뀜) → 사본 파일·가리킴이 지워지고 구성원별 길(바꿈만이면 되돌려진다)
    assert.equal((await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/reopen`)).status, 200);
    const d2 = await saveBundle('사본2', [OPS[0], OPS[2]]);
    assert.equal((await post(`/api/docs/${d2.d.id}/proposals/${d2.ps[0].pid}/apply`)).status, 200);
    assert.equal(undoFiles(d2.d.id).length, 2);
    const rid2 = await request(d2.d.id, '다른 일'); await m.task(d2.d.id, rid2);
    const o = await m.edit(d2.d.id, [{ op: 'replace', at: 's0/p1', find: '추진 배경', with: '추진 배경과 목적' }], { rid: rid2, attempt: 1 });
    assert.equal((await post(`/api/docs/${d2.d.id}/proposals/${o.saved[0].pid}/apply`)).status, 200);
    assert.deepEqual(undoFiles(d2.d.id), [], '문서가 바뀐 저장에서 쓸 수 없게 된 사본을 지운다');
    assert.ok(!metaOf(d2.d.id).proposals.some((p) => p.bundleUndo));
    const un2 = await post(`/api/docs/${d2.d.id}/proposals/${d2.ps[0].pid}/undo`);
    assert.equal(un2.status, 200, JSON.stringify(un2.data));
    const after2 = await props(d2.d.id);
    assert.ok(after2.filter((p) => p.formatBundle).every((p) => p.status === 'undone' && lastDetail(p) === '복구'), '구성원별 길');
    assert.equal(after2.find((p) => p.pid === o.saved[0].pid).status, 'applied', '다른 반영은 그대로');
  });

  await t.test('다른 편집 뒤 쪽 구성 구성원이 막으면: 아무것도 바꾸지 않고 막는 구성원·까닭·그 뒤 반영·반영 전 기록을 알린다', async () => {
    const { d, ps } = await saveBundle('막힘');
    assert.equal((await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/apply`)).status, 200);
    const rid2 = await request(d.id, '다른 일'); await m.task(d.id, rid2);
    const o = await m.edit(d.id, [{ op: 'replace', at: 's0/p1', find: '추진 배경', with: '추진 배경과 목적' }], { rid: rid2, attempt: 1 });
    assert.equal((await post(`/api/docs/${d.id}/proposals/${o.saved[0].pid}/apply`)).status, 200);
    const before = await working(d.id);
    const un = await post(`/api/docs/${d.id}/proposals/${ps[0].pid}/undo`);
    assert.equal(un.status, 409);
    assert.equal(un.data.error, 'STALE');
    const layout = ps.find((p) => p.type === 'page_layout');
    assert.equal(un.data.blocking, layout.pid);
    assert.deepEqual(un.data.later, [o.saved[0].pid]);
    assert.ok(Number.isInteger(un.data.beforeVersion));
    assert.match(un.data.message, /막는 구성원 #\d+\(쪽 구성·스타일\)/);
    assert.match(un.data.message, /이력에서 묶음 반영 전 기록\(\d+\)으로 복구/);
    assert.ok((await props(d.id)).filter((p) => p.formatBundle).every((p) => p.status === 'applied'), '전부 아니면 없음');
    assert.ok(before.equals(await working(d.id)));
  });

  await t.test('요청 없음 + 자동 반영 문서: 다 저장한 뒤 묶음째 자동 반영 · 영수증 상태 · 바로 되돌리기가 통째로', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '자동-요청없음.hwpx');
    await A(`/api/docs/${d.id}/settings`, { method: 'PATCH', body: { aiApply: 'auto' } });
    const lines = async () => { const doc = loadDoc(await working(d.id)); return doc.sections[0].bodyParas.map((x) => doc.text(x.ref, 'final')); };
    const t0 = await lines();
    const r = await rawEdit({ doc_id: d.id, bundle: 'format', ops: OPS });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 500));
    assert.ok([...r.saved, r.structure].every((x) => x.status === 'applied'), JSON.stringify(r).slice(0, 500));
    const ps = await props(d.id);
    assert.ok(ps.every((p) => p.status === 'applied' && p.formatBundle && !p.bundleOpen), ps.map((p) => `${p.status}:${p.formatBundle}`).join());
    assert.equal(metaOf(d.id).proposals.filter((p) => p.bundleUndo).length, 1, '묶음째 반영 → 사본 하나');
    const un = await post(`/api/docs/${d.id}/proposals/${ps[2].pid}/undo`);
    assert.equal(un.status, 200, JSON.stringify(un.data));
    assert.ok((await props(d.id)).every((p) => lastDetail(p) === '서식 묶음 복구'));
    assert.deepEqual(await lines(), t0, '글이 반영 전으로');
  });

  await t.test('열쇠는 만들 때: 저장이 끝나면 구성원 모두 묶음 열쇠·저장 중 표시 없음 · 마지막에 제안 묶음 방송', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '방송.hwpx');
    const rid = await request(d.id); await m.task(d.id, rid);
    const ws = watchWs(srv.base, srv.tokens.a, d.id); await ws.ready; t.after(() => ws.close());
    const r = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format', ops: OPS });
    assert.equal(r.failed, undefined);
    const ps = await props(d.id);
    assert.ok(ps.length === 3 && ps.every((p) => p.formatBundle === ps[0].formatBundle && !p.bundleOpen && p.log[0].action === 'propose'));
    await ws.waitFor((x) => x.type === 'proposal' && x.action === 'batch' && x.count === 3);
    const seen = ws.msgs.filter((x) => x.type === 'proposal');
    assert.ok(seen.findIndex((x) => x.action === 'batch' && x.count === 3) === seen.length - 1 || seen.at(-1).action === 'batch', '저장 중 표시를 뗀 방송이 마지막');
  });

  await t.test('저장 중 표시: 2분 안이면 반영·거절을 받지 않고(BUNDLE_SAVING) 지나면 무시', async () => {
    await import('../server/service.js');   // 서비스가 먼저(서비스 ↔ 묶음 모듈이 서로 부른다 — 운영도 이 차례)
    const { formatBundleMethods, BUNDLE_OPEN_MS } = await import('../server/format-bundle.js');
    const now = new Date().toISOString(); const old = new Date(Date.now() - BUNDLE_OPEN_MS - 1000).toISOString();
    const meta = (open) => ({ proposals: [{ pid: 1, formatBundle: 'fk', status: 'pending', bundleOpen: open }, { pid: 2, formatBundle: 'fk', status: 'pending' }] });
    const svc = Object.create(formatBundleMethods);
    const m1 = meta(now);
    assert.throws(() => svc._bundleAssertClosed(m1, m1.proposals[1]), (e) => e.code === 'BUNDLE_SAVING');
    const unit = svc._bundleUnitApply({ meta: m1 }, m1.proposals[0], '사람', null);
    assert.equal(unit.ok, false); assert.equal(unit.code, 'BUNDLE_SAVING');
    const m2 = meta(old);
    assert.doesNotThrow(() => svc._bundleAssertClosed(m2, m2.proposals[0]));
  });

  await t.test('같은 resolve 에서 묶음 반영 뒤 수정본 반영(adopt)한 제안은 묶음 되돌리기가 되돌리지 않는다', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '섞음.hwpx');
    const rid = await request(d.id); await m.task(d.id, rid);
    const plain = await m.edit(d.id, [{ op: 'replace', at: 's0/p1', find: '추진 배경', with: '추진 배경과 목적' }], { rid, attempt: 1 });
    const r = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format', ops: [OPS[0], OPS[2]] });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 400));
    const bpid = r.saved[0].pid; const other = plain.saved[0].pid;
    const res = await post(`/api/docs/${d.id}/requests/${rid}/resolve`, { apply: [bpid], adopt: [other] });
    assert.equal(res.status, 200, JSON.stringify(res.data).slice(0, 400));
    const mid = await props(d.id);
    const adopted = (p) => !!(p.adopted || (p.adoptedBy && Object.keys(p.adoptedBy).length));
    assert.ok(adopted(mid.find((p) => p.pid === other)), JSON.stringify(mid.find((p) => p.pid === other)).slice(0, 300));
    assert.ok(!metaOf(d.id).proposals.some((p) => p.bundleUndo), '묶음 뒤 다른 상태가 바뀐 거래 — 사본을 남기지 않는다');
    const un = await post(`/api/docs/${d.id}/proposals/${bpid}/undo`);
    assert.equal(un.status, 200, JSON.stringify(un.data));
    const now = await props(d.id);
    assert.ok(now.filter((p) => p.formatBundle).every((p) => p.status === 'undone' && lastDetail(p) === '복구'));
    const o = now.find((p) => p.pid === other);
    assert.equal(o.status, 'pending'); assert.ok(adopted(o), '수정본 반영 기록이 남는다');
  });

  await t.test('[모두 반영]: 앞서 반영한 보통 제안이 겹쳐 무효로 표시한 구성원은 사본 검사도 같은 판정 → 묶음만 실패, 거래는 그대로', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(BODY), '자리기록.hwpx');
    const rid = await request(d.id); await m.task(d.id, rid);
    // 묶음: 앞 구성원(5번 문단) · 뒤 구성원(2번 문단 '결과를')
    const r = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, bundle: 'format', ops: [{ op: 'replace', at: 's0/p5', find: '신청 절차', with: '신청 단계' }, { op: 'replace', at: 's0/p2', find: '결과를', with: '성과를' }] });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 400));
    // 같은 요청의 보통 제안(REST — 겹침 저장 검사를 거치지 않는 길): '시험 결과' → '시험 결과 결과' (뒤 구성원과 겹친다 — 바뀐 글에도 '결과를'은 남는다)
    const p = await A(`/api/docs/${d.id}/proposals`, { method: 'POST', body: { type: 'replace', ref: 's0/p2', find: '시험 결과', replace: '시험 결과 결과', rid } });
    const res = await post(`/api/docs/${d.id}/requests/${rid}/resolve`, { apply: 'rest' });
    assert.equal(res.status, 200, JSON.stringify(res.data).slice(0, 500));
    const now = await props(d.id);
    assert.equal(now.find((x) => x.pid === p.pid).status, 'applied');
    assert.ok(now.filter((x) => x.formatBundle).every((x) => x.status === 'pending'), now.map((x) => `${x.pid}:${x.status}`).join());
    // 사본 검사가 바깥 자리 기록을 이어 받았다 — 실제 반영과 같은 판정 글(겹침), 새로 다시 잰 판정('처음 선택한 대상이 달라졌')이 아니다
    const fail = res.data.results.find((x) => x.pid === r.saved[1].pid);
    assert.match(fail.error, /겹치거나 원문이 달라졌/, fail.error);
  });
});
