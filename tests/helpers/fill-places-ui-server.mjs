// [hwpx-cowork] 2026-12-22 자료 고르기·채울 곳 화면 시험(tests/ui_fill_places.py)용 임시 서버: 빈 포트·임시 data·AI 끔(MCP 로 흉내). 실제 AI·운영 서버·data/ 를 쓰지 않는다.
//   첫 줄 JSON { base, tokens, doc, word } · stdin 에 'work'(가장 오래된 대기 요청을 MCP v3 로 맡아 가상 글을 쓰고 끝냄 → {rid, facts}) · 닫히면 끈다
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './server.mjs';
import { connectV3 } from './mcp3.mjs';
import { loadDoc, saveDoc } from './agency-fixtures.mjs';
import { OFFICE_BLANK, officeBlankAvailable } from '../../server/office.js';

const srv = await startServer({ ai: 'off', config: { tutorial: { enabled: false }, office: { enabled: true } } });
const doc0 = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
doc0.insertFinalParagraphsAfter(0, 0, ['가상 사업 안내', ...Array.from({ length: 45 }, (_, i) => `안내 본문 ${i + 1}번째 줄 — 쪽을 넘기려고 넣은 가상 글이다.`)]); doc0.acceptAll();
const doc = await uploadDoc(srv.base, srv.tokens.a, saveDoc(doc0), '채울 곳 시험.hwpx');
let word = null;
if (officeBlankAvailable('docx')) word = (await srv.api('a')('/api/office?space=private', { method: 'POST', body: await OFFICE_BLANK.docx(), headers: { 'x-file-name': 'w.docx', 'Content-Type': 'application/octet-stream' } })).id;
const m = await connectV3(srv, 'a', { session: 'uiFillPlaces' });
const say = (x) => process.stdout.write(`${JSON.stringify(x)}\n`);
say({ base: srv.base, tokens: srv.tokens, doc: doc.id, word });
const ops = [
  { op: 'insert', after: 's0/p46', paragraphs: [{ text: '접수는 [[접수 시작일]]부터 [[접수 마감일]]까지이며 누리집에서 신청한다.' }, { text: '문의: 가상부 ○○○과(전화 ○○○-○○○○)' }, { text: '이 문장은 채울 곳 이름이 아주 길 때를 보려고 넣은 가상 글로 [[신청 자격을 확인할 수 있는 담당 부서의 이름과 누리집 주소]]을 적는다.' }, { text: '결과는 [[접수 마감일]] 다음 날 알린다.' }] },
  { op: 'table', after: 's0/p46', rows: [['구분', '내용'], ['담당자', '○○○'], ['예산', '[[총사업비]]']] }];
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  if (line.trim() !== 'work') return;
  try { const list = await srv.api('a')(`/api/docs/${doc.id}/requests`); const r = (list.requests || list).find((x) => x.status === 'pending');
    const b = await m.task(doc.id, r.rid); const ask = r.chat?.mode === 'ask';
    if (ask) await m.finish(doc.id, r.rid, { summary: '가상 문서입니다.' }); else await m.edit(doc.id, ops, { rid: r.rid, attempt: b.attempt, done: '안내문을 썼습니다. 접수 기간·담당자·총사업비를 채워 주세요.' });
    say({ rid: r.rid, facts: r.options?.facts || null, todo: /자료\(요청자가 고름\)[^—]*/u.exec(b.todo)?.[0] || null }); } catch (e) { say({ error: String(e.message || e) }); }
});
rl.on('close', async () => { try { await m.close(); await srv.stop(); } finally { process.exit(0); } });
