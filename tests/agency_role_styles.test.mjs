// 기관 서식 지정 때 편집기가 문서에 들일 역할 스타일(2026-12-07 사용자 지시 — 기본 세트 문서면 바탕글 다음 2번째부터,
// 스타일이 있는 문서면 확인 뒤 2번째부터·취소면 끝에). 서버는 역할 스타일 정의만 옮긴 나르개 HWPX 와 이름 차례를 준다
// (GET /api/docs/:id/agency-skill/:sid/styles — server/agency-macros.js roleStyleCarrier). 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { makeAgency, loadDoc } from './helpers/agency-fixtures.mjs';
import JSZip from 'jszip';
import { formattingCatalog } from '../engine/formatting.js';
import { setAgencySkill } from '../server/agency-flag.js';

const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };
const styleOf = (doc, name) => formattingCatalog(doc).styles.find((s) => s.name === name);
const tagOf = (xml, tag, id) => new RegExp(String.raw`<hh:${tag}\b[^>]*\bid="${id}"[^>]*>[\s\S]*?</hh:${tag}>`).exec(xml)?.[0] || '';
/** 스타일의 글자 크기·한글 글꼴 이름·문단 모양(id 를 뺀 속성) */
const look = (doc, name) => {
  const st = styleOf(doc, name); const h = doc.header.xml;
  const cp = tagOf(h, 'charPr', st.charPrId);
  const fontId = /<hh:fontRef [^>]*hangul="(\d+)"/.exec(cp)?.[1];
  const hangulFaces = /<hh:fontface [^>]*lang="HANGUL"[^>]*>([\s\S]*?)<\/hh:fontface>/.exec(h)?.[1] || '';
  const face = new RegExp(String.raw`<hh:font [^>]*\bid="${fontId}"[^>]*\bface="([^"]*)"`).exec(hangulFaces)?.[1];
  const pp = tagOf(h, 'paraPr', st.paraPrId).replace(/ id="\d+"/, '').replace(/IDRef="\d+"/g, 'IDRef');
  return { height: / height="(\d+)"/.exec(cp)?.[1], face, para: pp };
};

test('임시 서버: 기관 서식 역할 스타일 나르개 — 이름 차례·예시 값 그대로·바탕글 빼고 · 판·권한', { timeout: 240000 }, async () => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-role-styles-'));
  let client;
  try {
    const A = srv.api('a');
    const exBytes = makeAgency('A').bytes;
    const exFile = path.join(tmp, 'agency-a.hwpx'); fs.writeFileSync(exFile, exBytes);
    client = new Client({ name: 'agency-role-styles', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const d1 = await uploadDoc(srv.base, srv.tokens.a, exFile);
    const s = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '기관 서식 skill 을 만들어 줘', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid = s.thread.turns.at(-1).rid;
    await call('task', { doc_id: d1.id, request_id: rid });
    const out = json(await call('edit', { doc_id: d1.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상A 스타일', instructions: '## 톤앤매너\n- 개조식',
      styles: [{ name: '가상A 2수준', from: 's0/p3' }, { name: '가상A 1수준', from: 's0/p2' }] }] }));
    assert.ok(!out.failed?.length, JSON.stringify(out));
    const k = (await A('/api/chat/skills')).skills.find((x) => x.name === '가상A 스타일');
    const d2 = await uploadDoc(srv.base, srv.tokens.a, exFile, '새 보고서.hwpx');
    const url = `/api/docs/${d2.id}/agency-skill/${encodeURIComponent(k.id)}/styles`;
    const r = await A(`${url}?version=${k.version}`);
    assert.deepEqual(r.skill, { id: k.id, version: k.version });
    assert.deepEqual(r.names, ['가상A 2수준', '가상A 1수준'], '배운 차례 그대로(바탕글 없음)');
    const carrier = loadDoc(Buffer.from(r.hwpx, 'base64'));
    assert.equal(carrier.sections[0].bodyParas.length, 1, '나르개는 빈 문서 — 예시 본문을 싣지 않는다');
    assert.equal(carrier.figures().length, 0, '그림도 싣지 않는다');
    // 값은 묶음 예시(가린 사본 agency/example.hwpx)의 그 스타일 그대로 — 글자 크기·한글 글꼴·문단 모양 속성
    const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${encodeURIComponent(k.id)}/export`)).data));
    const exName = Object.keys(zip.files).find((n) => n.endsWith('agency/example.hwpx'));
    const example = loadDoc(await zip.file(exName).async('nodebuffer'));
    for (const n of r.names) assert.deepEqual(look(carrier, n), look(example, n), n);
    assert.notDeepEqual(look(carrier, r.names[0]).height, look(carrier, '바탕글').height, '역할 스타일은 바탕글과 다른 크기(시험 예시)');
    // 판이 다르면 409, 다른 사람의 문서는 403(편집 권한), 같은 판 다시 = 같은 결과(캐시)
    assert.equal((await A.res(`${url}?version=${k.version + 1}`)).status, 409);
    assert.deepEqual((await A(`${url}?version=${k.version}`)).names, r.names);
    const B = srv.api('b');
    assert.ok([403, 404].includes((await B.res(`${url}?version=${k.version}`)).status), '남의 문서');
  } finally {
    try { await client?.close(); } catch { /* 닫힘 */ }
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('꺼짐: 역할 스타일 경로가 없다', { timeout: 60000 }, async () => {
  setAgencySkill(false);
  const srv = await startServer({ ai: 'mock' });
  try {
    assert.equal((await srv.api('a').res('/api/docs/x/agency-skill/k1/styles?version=1')).status, 404);
  } finally { await srv.stop(); }
});
