// 첨부한 한글 문서의 쪽을 이 문서처럼 본다 — read(view='preview'|'pages', id='a1'·'a1:3-5'), 그림 목록(images)은 HWP 첨부도
// 목적: 2026-12-29 네 경로 학습 실험 — 예시(HWP 첨부)의 쪽 모습을 보려던 호출이 거절되고, 거절 글이 권한 그림 목록도 HWP 라 다시 거절됐다(12-22·12-23 에도 같은 일)
// 추가: Claude 세션 50dd80e7
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { attachmentPages, parsePageSpec } from '../server/mcp2/preview.js';

const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'); const images = (r) => (r.content || []).filter((c) => c.type === 'image').length;
const HWP = path.join(import.meta.dirname, 'fixtures/hwp_import_min.hwp');

test('첨부 번호와 쪽 범위 나누기', () => {
  assert.deepEqual(attachmentPages('a1'), { aid: 'a1', rest: '' }); assert.deepEqual(attachmentPages('A12:3-5'), { aid: 'a12', rest: '3-5' }); assert.deepEqual(attachmentPages('a1 2'), { aid: 'a1', rest: '2' }); assert.deepEqual(attachmentPages('a1: all'), { aid: 'a1', rest: 'all' });
  for (const own of ['all', '3', '1,3', 'flagged', '', null, 'a1b']) assert.equal(attachmentPages(own), null, String(own));
  assert.equal(parsePageSpec('3,a1').aid, 'a1', '섞어 준 것은 예전처럼 안내');
});

test('임시 서버: 첨부 HWPX·HWP 의 쪽 그림·쪽 사실표·그림 목록, 한글 문서가 아닌 첨부와 없는 첨부는 알린다', { timeout: 90000 }, async (t) => {
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop()); const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'), '지금 문서.hwpx');
  const attach = async (name, bytes) => { const r = await fetch(`${srv.base}/api/docs/${doc.id}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body: bytes }); const j = await r.json(); assert.ok(r.ok, JSON.stringify(j)); return j.aid || j.attachment?.aid; };
  const aid = await attach('예시.hwpx', fs.readFileSync(path.join(import.meta.dirname, '../server/templates/blank.hwpx'))); const csv = await attach('자료.csv', Buffer.from('가,나\n1,2\n')); const m = await connectV3(srv, 'a'); t.after(() => m.close()); const read = (a) => m.raw('read', { doc_id: doc.id, ...a });
  const all = await read({ view: 'preview', id: aid }); assert.ok(!all.isError, textOf(all)); assert.ok(images(all) >= 1); assert.match(textOf(all), new RegExp(`첨부 ${aid} 「예시.hwpx」의 쪽`)); assert.doesNotMatch(textOf(all), /지금 반영된 문서|판 null/); assert.match(textOf(all), new RegExp(`id='${aid}:쪽', detail=true`), '다시 부를 호출도 첨부의 것');
  const one = await read({ view: 'preview', id: `${aid}:1`, detail: true }); assert.equal(images(one), 1); assert.match(textOf(one), /자세히 보기/);
  const facts = await read({ view: 'pages', id: aid }); assert.match(textOf(facts), /쪽 사실표 · 문서 \d+쪽 · 첨부/); const mine = await read({ view: 'pages' }); assert.match(textOf(mine), /지금 반영된 문서/, '첨부 번호가 없으면 이 문서');
  const over = await read({ view: 'preview', id: `${aid}:99` }); assert.ok(over.isError); assert.match(textOf(over), /쪽 범위 밖/);
  const notDoc = await read({ view: 'preview', id: csv }); assert.ok(notDoc.isError); assert.match(textOf(notDoc), /한글 문서\(HWP·HWPX\)가 아니라 쪽이 없다 — 내용은 read\(view='attachment'/);
  const none = await read({ view: 'preview', id: 'a99' }); assert.ok(none.isError); assert.match(textOf(none), /첨부 a99 가 이 문서에 없습니다/); const both = await read({ view: 'preview', id: aid, status: 'pending' }); assert.ok(both.isError); assert.match(textOf(both), /이 문서의 것입니다/);
  if (!fs.existsSync(HWP)) return t.diagnostic('HWP 시험 파일이 없어 HWP 첨부는 확인하지 않음');
  const hwp = await attach('예시 원본.hwp', fs.readFileSync(HWP)); const p = await read({ view: 'preview', id: `${hwp}:1` }); assert.ok(!p.isError, textOf(p)); assert.equal(images(p), 1); const pics = await read({ view: 'images', id: hwp }); assert.ok(!pics.isError, textOf(pics));
});
