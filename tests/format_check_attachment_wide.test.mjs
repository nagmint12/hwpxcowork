// [hwpx-cowork] 2026-12-19 첨부 문서에도 있는 넘침은 그 문서대로 옮긴 것이다(2차 작성 평가 14 — 원 공고 HWPX 첨부의 법정 서식 표(글자처럼 취급, 높이 242 > 본문 240mm)를
// insert_document 로 그대로 옮겼는데 서식 점검이 '새 넘침'으로 막았다 — 한/글은 한 쪽에 그린다). 지켜야 할 것:
//   ① 문서의 HWPX 첨부에 같은 넘침(같은 종류·폭·본문 폭)이 있으면 세지 않는다(server/format-check-service.js attachmentWideLooks → ctx.wideLooks)
//   ② 첨부가 없으면 예전대로 막는 종류로 센다
// 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다. 문서는 시험지 틀에 엔진으로 직접 만든다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFixtureDoc } from './helpers/format-check-fixture.mjs';
import { saveDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { connectV3 } from './helpers/mcp3.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';

const PAPER = (w) => ({ op: 'paper', section: 0, fit: false, width_mm: w, height_mm: 260, margins: { left: 30, right: 30, top: 25, bottom: 25 } });
const wideDoc = (w = 190) => { const doc = checkFixtureDoc().doc; editPageLayout(doc, [PAPER(w)]); return saveDoc(doc); };
const overflow = (r) => (r.items || []).filter((x) => x.group === '넘침').map((x) => x.text);

test('첨부 문서에도 같은 넘침이면 세지 않는다', { timeout: 120000 }, async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AttachWide' });
  t.after(() => m.close());
  const api = srv.api('a');
  const attach = (id, name, bytes) => api(`/api/docs/${id}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });

  const plain = await uploadDoc(srv.base, srv.tokens.a, wideDoc());
  assert.ok(overflow(await m.read(plain.id, { view: 'check' })).length >= 1, '② 첨부가 없으면 예전대로 센다');

  const copied = await uploadDoc(srv.base, srv.tokens.a, wideDoc());
  await attach(copied.id, 'notice.hwpx', wideDoc());
  assert.deepEqual(overflow(await m.read(copied.id, { view: 'check' })), [], '① 첨부에 같은 넘침이 있으면 세지 않는다');

  const other = await uploadDoc(srv.base, srv.tokens.a, wideDoc(180));
  await attach(other.id, 'other-paper.hwpx', wideDoc(190));
  assert.ok(overflow(await m.read(other.id, { view: 'check' })).length >= 1, '첨부와 본문 폭이 다른 넘침은 센다');
});
