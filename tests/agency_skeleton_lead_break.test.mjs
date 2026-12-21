// [hwpx-cowork] 2026-12-19 뼈대 첫 문단의 쪽 나눔(2차 작성 평가 18 — 「번호 제목 띠」 뼈대를 예시 첫 띠 문단(쪽 나눔 있음)에서 떠 넣은 띠 19개가 모두 새 쪽).
// 예시에서 같은 꼴이 쪽 중간에서도 시작하면 뼈대의 쪽 나눔을 빼고 넣고(영수증 lead_break), 늘 새 쪽이면 그대로 둔다. page_break_before 를 준 op 는 그 뜻대로.
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { leadBreakEvidence } from '../engine/agency/skeleton.js';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const last = (doc) => doc.sections[0].bodyParas.length - 1;
const final = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const pageBreakAt = (doc, i) => { const sec = doc.sections[0], p = sec.bodyParas[i]; return /\spageBreak="1"/.test(sec.xml.slice(p.start, sec.xml.indexOf('>', p.start))); };
function setPageBreak(doc, i) {
  const sec = doc.sections[0], p = sec.bodyParas[i];
  const end = sec.xml.indexOf('>', p.start), open = sec.xml.slice(p.start, end + 1);
  sec.load(sec.xml.slice(0, p.start) + open.replace(/\spageBreak="[^"]*"/, ' pageBreak="1"') + sec.xml.slice(end + 1));
}
// 띠(1×3 표) 셋: 첫째·셋째는 쪽 나눔, 둘째는 짧은 글 뒤 쪽 중간 / 구분 상자(1×1 표) 둘: 모두 쪽 나눔
function example() {
  const doc = loadDoc(blankBytes());
  const lines = (texts) => { doc.insertFinalParagraphsAfter(0, last(doc), texts); final(doc); };
  const table = (rows) => { doc.insertTableAfter(0, last(doc), { rows, headerRows: 0 }); final(doc); return last(doc); };
  lines(['가상 시행지침']);
  const box1 = table([['Ⅰ 사업 개요']]); setPageBreak(doc, box1);
  const band1 = table([['1', '추진 배경', '']]); setPageBreak(doc, band1);
  lines(['○ 짧은 본문 하나', '○ 짧은 본문 둘']);
  const band2 = table([['2', '용어 정의', '']]);
  lines(['○ 짧은 본문 셋']);
  const box2 = table([['Ⅱ 사업 대상']]); setPageBreak(doc, box2);
  const band3 = table([['1', '사업 유형', '']]); setPageBreak(doc, band3);
  lines(['○ 짧은 본문 넷']);
  return { bytes: saveDoc(doc), doc, refs: { box1: `s0/p${box1}`, band1: `s0/p${band1}`, band2: `s0/p${band2}`, band3: `s0/p${band3}` } };
}

test('예시의 같은 꼴 세기: 띠는 셋 중 둘이 쪽 나눔, 상자는 둘 다', () => {
  const ex = example();
  const band = leadBreakEvidence(ex.doc, ex.refs.band1);
  assert.equal(band.instances, 3); assert.equal(band.breaks, 2);
  assert.ok(band.refs.includes(ex.refs.band2), JSON.stringify(band));
  const box = leadBreakEvidence(ex.doc, ex.refs.box1);
  assert.equal(box.instances, 2); assert.equal(box.breaks, 2);
});

test('임시 서버: 쪽 중간에서도 시작하는 띠 뼈대는 쪽 나눔 없이, 늘 새 쪽인 상자 뼈대는 그대로', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const ex = example();
  const exDoc = await uploadDoc(srv.base, srv.tokens.a, ex.bytes, '가상 지침 예시.hwpx');
  const s = await A(`/api/docs/${exDoc.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상 지침', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(exDoc.id, lrid);
  const saved = await m.edit(exDoc.id, [{ op: 'skill_save', name: '가상 지침', instructions: '## 톤앤매너\n- 개조식',
    skeletons: [{ name: '번호 띠', from: ex.refs.band1, use: '절 제목' }, { name: '구분 상자', from: ex.refs.box1, use: '장 시작' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 800));

  const d = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '새 문서.hwpx');
  const D = `/api/docs/${d.id}`;
  const sid = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상 지침').id;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상 지침 서식으로 써 줘', mode: 'edit', route: 'queue', skills: [sid] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상 지침' }], { rid, attempt: 1 });
  const ops = [
    { op: 'skeleton', after: 's0/p0', name: '구분 상자', fill: [{ find: 'Ⅰ 사업 개요', with: 'Ⅰ 새 장' }] },
    { op: 'skeleton', after: 's0/p0', name: '번호 띠', page_break_before: true, fill: [{ find: '추진 배경', with: '첫 절' }] },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '○ 새 본문' }] },
    { op: 'skeleton', after: 's0/p0', name: '번호 띠', fill: [{ find: '추진 배경', with: '둘째 절' }] },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '○ 새 본문 둘' }] },
    { op: 'skeleton', after: 's0/p0', name: '번호 띠', page_break_before: false, fill: [{ find: '추진 배경', with: '셋째 절' }] },
  ];
  const dry = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, `dry_run: ${String(JSON.stringify(dry.apply_failed || dry.failed)).slice(0, 900)}`);

  const commit = await m.call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, dry_run_id: dry.dry_run_id });
  assert.ok(!commit.failed?.length, JSON.stringify(commit).slice(0, 800));
  // 저장 영수증(제안마다 result): 뺀 띠만 lead_break — 쪽 나눔을 준 띠·상자에는 없다
  const text = JSON.stringify(commit);
  assert.equal((text.match(/뼈대 첫 문단의 쪽 나눔은 빼고 넣었다 — 예시에서 같은 꼴 3개 중 2개만 새 쪽에서 시작한다/gu) || []).length, 1, `쪽 나눔을 뺀 띠는 영수증에 예시 근거와 함께: ${text.slice(0, 1500)}`);
  assert.equal((text.match(/뼈대 첫 문단의 쪽 나눔을 빼고 넣었다\(page_break_before:false\)/gu) || []).length, 1);
  const pending = (await A(`${D}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);
  for (const p of pending) { const res = await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); assert.equal(res.status, 200, `#${p.pid} ${JSON.stringify(res.data).slice(0, 400)}`); }
  const cur = loadDoc(Buffer.from((await A.res(`${D}/file?kind=working`)).data));
  const sec = cur.sections[0];
  const tableParas = sec.bodyParas.map((p, i) => ({ i, text: cur.tables().find((x) => x.key.startsWith(`s0/p${i}#`))?.cells.map((c) => c.text).join('|') })).filter((x) => x.text != null);
  const pb = (needle) => { const hit = tableParas.find((x) => x.text.includes(needle)); assert.ok(hit, `${needle} 표: ${JSON.stringify(tableParas)}`); return pageBreakAt(cur, hit.i); };
  assert.equal(pb('Ⅰ 새 장'), true, '늘 새 쪽인 상자 뼈대는 쪽 나눔 그대로');
  assert.equal(pb('첫 절'), true, 'page_break_before:true 면 새 쪽');
  assert.equal(pb('둘째 절'), false, '쪽 중간에서도 시작하는 띠 뼈대는 쪽 나눔 없이');
  assert.equal(pb('셋째 절'), false, 'page_break_before:false 면 늘 뺀다');
});
