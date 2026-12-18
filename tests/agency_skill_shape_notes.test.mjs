// 기관 서식 skill 저장·쓰기 — 임시 서버로 보는 한 줄기(2026-12-12 사용자 지시 — 30쪽 공고문 실험 8 평가 뒤 1·2·3번).
//  ① 칸 안 도형이 있는 표를 tables(표 꼴)로 주면 뼈대로 저장하고 무엇이 어느 칸에 있었는지 영수증에 알린다(표 꼴로 그리면 그 도형이 말없이 빠졌다)
//  ② 한 역할의 표본에 앞 공백 수가 다른 문단이 섞였거나, 스타일의 정의 문단이 같은 글머리 문단의 소수 꼴이면 영수증 notes 로 알린다(저장은 그대로)
//  ③ 그 skill 을 지정한 문서의 서식 점검: 앞 공백이 내어쓰기보다 넓은 문단(lead_hang) · 예시는 표 칸 안인 구역을 본문으로 풀어 씀(cell_share) — read(view='check', dry_run_id)
// 모델·유료 API 를 부르지 않는다(모의 AI). 임시 서버(빈 포트·임시 data)만 쓴다. 글은 지어낸 것이다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3, runnerRest } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';
import { formatParagraphs } from '../engine/formatting.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const settle = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const LONG = '가상 기관의 지어낸 안내 글이며 둘째 줄까지 이어지도록 길게 적은 문장으로, 실제 기관·사업과 관계가 없습니다.';

// 예시: p1~p2 표 아래 주석(앞 공백 1칸·내어쓰기 14pt) · p3~p7 항목 아래 주석(앞 공백 5칸·내어쓰기 30pt — 다수) · p8 절차표(가운데 칸에 화살표 도형) · p9~ 자료 표(글 대부분이 여기)
function exampleBytes() {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, [
    ' ※ 표 아래 주석 하나', ' ※ 표 아래 주석 둘',
    '     ※ 항목 아래 주석 하나', '     ※ 항목 아래 주석 둘', '     ※ 항목 아래 주석 셋', '     ※ 항목 아래 주석 넷', '     ※ 항목 아래 주석 다섯',
  ]);
  settle(doc);
  formatParagraphs(doc, ['s0/p1', 's0/p2'], { paragraph: { indentPt: -14 } });
  formatParagraphs(doc, ['s0/p3', 's0/p4', 's0/p5', 's0/p6', 's0/p7'], { paragraph: { indentPt: -30 } });
  doc.insertTableAfter(0, 7, { rows: [['접수 전', '', '신청']], headerRows: 0 });
  settle(doc);
  const flow = doc.tables().at(-1).key;                       // s0/p8#t0
  doc.insertTableAfter(0, Number(/\/p(\d+)/.exec(flow)[1]) + 1, { rows: [['항목', '내용'], ['조건', LONG.repeat(4)], ['범위', LONG.repeat(4)]], headerRows: 1 });
  settle(doc);
  const data = doc.tables().at(-1).key;
  // 절차표 가운데 칸에 묶음 도형(화살표)을 넣는다(XML — 한/글에서 여는 용도가 아니다)
  const sec = doc.sections[0];
  const mid = sec.paras.find((p) => p.ref === `${flow.replace(/#t\d+$/, '')}/n1`);
  const arrow = '<hp:container id="901" zOrder="1" numberingType="PICTURE"><hp:polygon id="902"><hp:pt x="0" y="0"/></hp:polygon></hp:container>';
  const xml = sec.xml.slice(mid.start, mid.end).replace(/<hp:run\b([^>]*)\/>|<hp:run\b([^>]*)>/, (m, a, b) => `<hp:run${a ?? b}>${arrow}${a != null ? '</hp:run>' : ''}`);
  sec.load(sec.xml.slice(0, mid.start) + xml + sec.xml.slice(mid.end));
  return { bytes: saveDoc(doc), flow, data };
}

test('임시 서버: 칸 안 도형 표는 뼈대로 · 표본 꼴 갈림·소수 꼴 스타일 알림 · 지정 문서의 서식 점검(lead_hang·cell_share)', { timeout: 300000 }, async (t) => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a', { session: 'skillNotes1' });
  t.after(async () => { await m.close(); await srv.stop(); setAgencySkill(false); });
  const A = srv.api('a');
  const made = exampleBytes();
  const ex = await uploadDoc(srv.base, srv.tokens.a, made.bytes, '가상 공고 예시.hwpx');

  // ── 학습: 두 꼴이 섞인 표본 + 소수 꼴로 정의한 스타일 + 칸 안 도형 표·자료 표 ──
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 기관 서식 skill 을 만들어 줘 — 가상 공고', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid;
  await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 공고', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상 공고 참고 주석', from: 's0/p1' }],
    writing_roles: [{ name: '가상 공고 참고 주석', samples: [{ at: ['s0/p1', 's0/p2', 's0/p3'] }] }],
    tables: [{ name: '접수 절차표', from: made.flow.replace(/#t\d+$/, '') }, { name: '자료 표', from: made.data.replace(/#t\d+$/, '') }] }], { rid: lrid, attempt: 1, done: '저장했습니다' });
  assert.deepEqual(saved.failed || [], [], JSON.stringify(saved).slice(0, 1500));
  // 고칠 수 있는 알림(표본 꼴 갈림 1 + 소수 꼴 스타일 1 + 역할 없는 본문 글 1 — 2026-12-14 예시에 역할 스타일 입히기: 역할이 없는 ※ 문단 넷)이 있어 완료를 한 번 미룬다 — 저장은 됐다(같은 호출의 done 으로 닫히면 알림을 보고 고칠 수 없다)
  assert.equal(saved.completed, false, JSON.stringify(saved).slice(0, 800));
  assert.match(saved.complete_note, /^요청을 아직 완료하지 않았습니다\(skill 은 저장됐다\) — 저장 영수증\(skills 의 notes\)에 고칠 수 있는 알림이 3건 있다/u);
  assert.equal(saved.skills[0].fixable_notes, 3);
  assert.match((saved.skills[0].notes || []).join('\n'), /역할 스타일이 없는 본문 글 문단/u);
  // 알림대로 고친다: 꼴마다 스타일을 따로(들여쓴 주석) + 표본을 한 꼴로 — 이번에는 닫히지 않았으므로 skill_update 가 받아들여지고, done 은 다시 미루지 않는다
  const fixed = await m.edit(ex.id, [{ op: 'skill_update', skill: '가상 공고',
    styles: [{ name: '가상 공고 참고 주석', from: 's0/p1' }, { name: '가상 공고 들여쓴 주석', from: 's0/p4' }],
    writing_roles: [{ name: '가상 공고 참고 주석', samples: [{ at: ['s0/p1', 's0/p2'] }] }] }], { rid: lrid, attempt: 1, done: '고쳐 저장했습니다' });
  assert.deepEqual(fixed.failed || [], [], JSON.stringify(fixed).slice(0, 1500));
  assert.equal(fixed.completed, true, JSON.stringify(fixed).slice(0, 800));
  assert.doesNotMatch((fixed.skills[0].notes || []).join('\n'), /놓임 꼴|가장 많은 꼴/u, '고친 판에는 꼴 알림이 없다');
  const out = saved.skills[0];
  const notes = (out.notes || []).join('\n');
  // ① 칸 안 도형 → 뼈대 + 알림(무엇이·어느 칸에)
  assert.match(notes, /표 「접수 절차표」\(s0\/p8\)은 칸 안에 개체가 있다\(묶음 도형 1개 — 칸 r0c1\) — 표 꼴은 칸 안 개체를 담지 못해 XML 뼈대 「접수 절차표」로 저장했다/u, notes);
  assert.ok(out.skeletons?.some((k) => k.name === '접수 절차표'), JSON.stringify(out.skeletons));
  assert.deepEqual((out.tables || []).map((x) => x.name), ['자료 표'], '도형 없는 표는 표 꼴 그대로');
  // ② 표본 꼴 갈림 · 소수 꼴 스타일
  assert.match(notes, /writing_roles 「가상 공고 참고 주석」 표본 3문단의 놓임 꼴이 2가지로 갈린다 — 앞 공백 1칸·내어쓰기 14pt 2문단\(s0\/p1 · s0\/p2\) \/ 앞 공백 5칸·내어쓰기 30pt 1문단\(s0\/p3\)/u, notes);
  assert.match(notes, /styles 「가상 공고 참고 주석」\(from s0\/p1 — 앞 공백 1칸·내어쓰기 14pt\)은 예시에서 '※' 로 시작하는 같은 크기 본문 문단 7개 가운데 2개의 꼴이다 — 가장 많은 꼴은 앞 공백 5칸·내어쓰기 30pt\(5개/u, notes);
  const skill = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상 공고');
  const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${skill.id}/export`)).data));
  const manifest = JSON.parse(await zip.file(Object.keys(zip.files).find((f) => f.endsWith('manifest.json'))).async('string'));
  assert.deepEqual(manifest.skeletons.map((k) => k.name), ['접수 절차표']);
  assert.deepEqual(manifest.tables.map((x) => x.name), ['자료 표']);
  const skel = await zip.file(Object.keys(zip.files).find((f) => /skeleton-1\.hwpx$/.test(f))).async('nodebuffer');
  assert.match(loadDoc(skel).sections[0].xml, /<hp:container\b/, '뼈대에는 칸 안 도형이 예시 그대로 있다');

  // 다시 저장: 꼴마다 스타일을 따로 두면(들여쓴 주석) 조용 · 표본을 한 꼴로 고르면 조용
  const s2 = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '다시 저장해 줘', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid2 = s2.thread.turns.at(-1).rid;
  await m.task(ex.id, rid2);
  const again = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 공고 둘', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상 공고 둘 표 아래 주석', from: 's0/p1' }, { name: '가상 공고 둘 들여쓴 주석', from: 's0/p4' }],
    writing_roles: [{ name: '가상 공고 둘 들여쓴 주석', samples: [{ at: ['s0/p3', 's0/p4', 's0/p5'] }] }] }], { rid: rid2, attempt: 1, done: '저장했습니다' });
  assert.deepEqual(again.failed || [], [], JSON.stringify(again).slice(0, 1500));
  assert.doesNotMatch((again.skills[0].notes || []).join('\n'), /놓임 꼴|가장 많은 꼴/u, '꼴마다 스타일을 둔 학습에는 알림이 없다');
  assert.equal(again.completed, true, '알림이 없으면 바로 완료');

  // 미룬 뒤 모델이 멈추면(끝내는 도구를 다시 부르지 않음) 실행기의 실패 닫기가 그 done 요약으로 완료한다 — 서식 점검 되돌림과 같은 길(_completeBounced)
  const s3 = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '한 번 더 저장해 줘', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const rid3 = s3.thread.turns.at(-1).rid;
  await m.task(ex.id, rid3);
  const held = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 공고 셋', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상 공고 셋 참고 주석', from: 's0/p1' }],
    writing_roles: [{ name: '가상 공고 셋 참고 주석', samples: [{ at: ['s0/p1', 's0/p3'] }] }] }], { rid: rid3, attempt: 1, done: '셋째 서식을 저장했습니다' });
  assert.equal(held.completed, false, JSON.stringify(held).slice(0, 600));
  const closed = await runnerRest(srv, 'a', 'skillNotes1').finish(ex.id, rid3, { status: 'failed', error: 'AI가 요청을 끝내는 도구를 부르지 않고 멈췄습니다', attempt: 1 });
  assert.equal(closed.status, 'done', JSON.stringify(closed).slice(0, 600));
  assert.ok((await A('/api/chat/skills')).skills.some((k) => k.name === '가상 공고 셋'), '미뤄도 skill 은 저장돼 있다');

  // ── 쓰기: 그 skill 을 지정한 새 문서에 주석을 앞 공백 5칸으로(소수 꼴 스타일로) + 글을 모두 본문으로 ──
  const W = await uploadDoc(srv.base, srv.tokens.a, saveDoc(blank()), '새 공고.hwpx');
  const turn = await A(`/api/docs/${W.id}/chat/send`, { method: 'POST', body: { text: '가상 공고 서식으로 새 공고를 써 줘', mode: 'edit', route: 'queue', skills: [skill.id] } });
  const rid = turn.thread.turns.at(-1).rid;
  await m.task(W.id, rid);
  const as = await m.edit(W.id, [{ op: 'skill_assign', skill: '가상 공고' }], { rid, attempt: 1 });
  assert.ok(!as.failed?.length, JSON.stringify(as));
  const aid = as.skills[0].attachment_id;
  const imp = await m.edit(W.id, [{ op: 'styles', import: { attachment_id: aid, resource: 'agency/example.hwpx' }, apply_now: true }], { rid, attempt: 1 });
  assert.ok(!imp.failed?.length, JSON.stringify(imp));
  const dry = await m.edit(W.id, [{ op: 'insert', after: 's0/p0', paragraphs: [
    ...Array.from({ length: 3 }, (_, i) => ({ text: `     ※ 주석 ${i + 1} — ${LONG}`, style: '가상 공고 참고 주석' })),
    ...Array.from({ length: 8 }, () => ({ text: LONG })),
  ] }], { rid, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length && dry.dry_run_id, JSON.stringify(dry).slice(0, 1200));
  const check = await m.read(W.id, { view: 'check', dry_run_id: dry.dry_run_id });
  const items = check.items || [];
  const lead = items.find((x) => x.kind === 'lead_hang');
  assert.ok(lead, JSON.stringify(check).slice(0, 2000));
  assert.match(lead.text, /^「가상 공고 참고 주석」 문단 3개의 글 앞 공백 5칸\(약 \d+pt\)이 내어쓰기 14pt 보다 넓다/u);
  assert.equal(lead.group, '서식 일치');
  const share = items.find((x) => x.kind === 'cell_share');
  assert.ok(share, JSON.stringify(check).slice(0, 2000));
  assert.match(share.text, /^구역 1 글의 0%만 표 칸 안에 있다\(본문 글 문단 11개\) — 서식 「가상[ -]공고」의 예시는 그 구역 글의 \d+%가 표 칸 안이다/u);   // 서식 이름은 지정한 skill 이름(못 읽으면 묶음 첨부 이름 '가상-공고')
  // 영수증의 한 줄에도 서식 일치로 센다(끝맺음은 막지 않는다)
  assert.match(String(dry.check || ''), /서식 일치 \d+/u, JSON.stringify(dry).slice(0, 600));
  const done = await m.call('edit', { doc_id: W.id, request_id: rid, expected_attempt: 1, dry_run_id: dry.dry_run_id, done: '썼습니다' });
  assert.equal(done.completed, true, JSON.stringify(done).slice(0, 800));
});
