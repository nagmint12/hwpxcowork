// 기관 서식 용지·여백·쪽 번호 매크로(2026-12-04 사용자 지시 — '구역 1 용지·여백'·'구역 1 쪽 번호'가 매크로에 있어야 한다, 19.999 가 아니라 정확하게).
//  ① 값: 한/글이 20·15·10mm 로 보이는 여백 = 5669·4251·2834 HWPUNIT. 사람에게는 20·15·10(A4), 실행 값은 HWPUNIT 그대로.
//  ② 임시 서버(빈 포트·임시 data·모의 AI): 그 값으로 만든 예시 → skill_save → 단추 목록·실행 값(JSON)·확인 화면 글·SKILL.md op
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { setAgencySkill } from '../server/agency-flag.js';
import { paperOf, pageNumbersOf } from '../server/agency-skill.js';
import { friendlyMm, huOfMm, pageNumberLabel, pageNumberValue, pageSetupLabel, pageSetupValue } from '../server/agency-macros.js';

// 한/글 2022 의 A4 세로 · 여백 왼쪽·오른쪽 20 · 위·아래 15 · 머리말·꼬리말 10 · 제본 0mm (HWPUNIT)
const EXACT = { width: 59528, height: 84188, margins: { left: 5669, right: 5669, top: 4251, bottom: 4251, header: 2834, footer: 2834, gutter: 0 } };
const LABEL = 'A4 세로 · 여백 왼쪽 20 · 오른쪽 20 · 위 15 · 아래 15 · 머리말 10 · 꼬리말 10 · 제본 0 (mm)';

/** 가상기관 B 예시(쪽 번호 있음)의 용지·여백을 위 HWPUNIT 으로, 쪽 번호 장식 문자를 '-' 로 */
function exampleBytes() {
  const doc = loadDoc(makeAgency('B').bytes);
  const sec = doc.sections[0];
  let xml = sec.xml.replace(/<hp:pagePr\b[^>]*>/, (t) => t.replace(/\swidth="\d+"/, ` width="${EXACT.width}"`).replace(/\sheight="\d+"/, ` height="${EXACT.height}"`));
  xml = xml.replace(/<hp:margin\b[^>]*\/>/, (t) => Object.entries(EXACT.margins).reduce((s, [k, v]) => s.replace(new RegExp(`\\s${k}="\\d+"`), ` ${k}="${v}"`), t));
  xml = xml.replace(/<hp:pageNum\b[^>]*>/, (t) => t.replace(/\ssideChar="[^"]*"/, ' sideChar="-"'));
  sec.load(xml);
  return saveDoc(doc);
}

test('값: HWPUNIT 그대로 되살리고 사람에게는 한/글 표시(20·15·10, A4)', () => {
  const doc = loadDoc(exampleBytes());
  const [p] = paperOf(doc);
  assert.deepEqual(p.margins, { left: 19.999, right: 19.999, top: 14.997, bottom: 14.997, header: 9.998, footer: 9.998, gutter: 0 }, 'manifest 의 mm(소수 셋째 자리)');
  const v = pageSetupValue(p);
  assert.deepEqual({ width: v.width, height: v.height, margins: v.margins }, EXACT, 'mm → HWPUNIT 이 예시 값 그대로');
  assert.equal(v.landscape, false);
  assert.equal(pageSetupLabel(v), LABEL);
  // 반올림한 mm 로 셈하면 15·10mm 는 1HWPUNIT 어긋난다(그래서 실행 값은 HWPUNIT, SKILL.md op 는 소수 셋째 자리)
  assert.deepEqual([huOfMm(20), huOfMm(15), huOfMm(10)], [5669, 4252, 2835]);
  assert.deepEqual([friendlyMm(5669), friendlyMm(4251), friendlyMm(2834), friendlyMm(0), friendlyMm(4110)], ['20', '15', '10', '0', '14.5']);
  const [n] = pageNumbersOf(doc);
  const nv = pageNumberValue(n);
  assert.equal(nv.position, 'BOTTOM_CENTER');
  assert.equal(nv.side_char, '-');
  assert.equal(pageNumberLabel(nv), `가운데 아래 · 「- 1 -」 · ${nv.start ? nv.start + '부터' : '앞 구역에 이어 매김'}`);
  assert.equal(pageNumberLabel({ ...nv, start: 3 }), '가운데 아래 · 「- 1 -」 · 3부터');
  assert.equal(pageSetupValue({ section: 0, width_mm: 0, height_mm: 1 }), null, '읽을 수 없는 용지는 단추 없음');
});

test('임시 서버: 용지·여백·쪽 번호 단추 · 실행 값(HWPUNIT) · 확인 화면 · SKILL.md op', { timeout: 240000 }, async () => {
  setAgencySkill(true);
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-page-'));
  const client = new Client({ name: 'agency-page', version: '1' });
  try {
    const A = srv.api('a');
    const f = path.join(tmp, 'b.hwpx'); fs.writeFileSync(f, exampleBytes());
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const d = await uploadDoc(srv.base, srv.tokens.a, f);
    const s = await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '기관 서식 skill 을 만들어 줘', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid = s.thread.turns.at(-1).rid;
    await call('task', { doc_id: d.id, request_id: rid });
    const r = await call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상B 용지', instructions: '## 톤\n- 개조식' }] });
    assert.ok(!r.isError, JSON.stringify(r.content));
    const k = (await A('/api/chat/skills')).skills.find((x) => x.name === '가상B 용지');
    const pages = k.macros.map((m, i) => ({ ...m, i })).filter((m) => m.kind === 'page_setup' || m.kind === 'page_number');
    assert.deepEqual(pages.map((m) => [m.name, m.kind, m.section]), [['구역 1 용지·여백', 'page_setup', 0], ['구역 1 쪽 번호', 'page_number', 0]]);
    assert.equal(pages[0].label, LABEL, '단추 글은 한/글 표시');
    assert.match(pages[1].label, /^가운데 아래 · 「- 1 -」 · /);
    assert.ok(!JSON.stringify(k.macros).includes('19.99'), '단추 글에 19.999 같은 환산 값이 없다');
    const setup = await A(`/api/chat/skills/${k.id}/macros/${pages[0].i}?version=${k.version}`);
    assert.deepEqual({ kind: setup.kind, width: setup.width, height: setup.height, landscape: setup.landscape, margins: setup.margins }, { kind: 'page_setup', ...EXACT, landscape: false }, '실행 값 = 예시 HWPUNIT');
    const num = await A(`/api/chat/skills/${k.id}/macros/${pages[1].i}?version=${k.version}`);
    assert.deepEqual({ kind: num.kind, position: num.position, format: num.format, side_char: num.side_char }, { kind: 'page_number', position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' });
    assert.ok(Number.isInteger(num.start));
    // 확인 화면: 한/글 표시
    const info = await A(`/api/chat/skills/${k.id}/agency`);
    assert.equal(info.paper, LABEL);
    assert.match(info.pageNumbers, /^구역 1 가운데 아래 · 「- 1 -」 · /);
    // SKILL.md: 사람 글은 한/글 표시, AI 가 그대로 낼 op 는 HWPUNIT 이 돌아오는 소수 셋째 자리
    const full = (await A(`/api/chat/skills/${k.id}`)).instructions;
    assert.ok(full.includes(`한/글 표시 ${LABEL}`), full.slice(0, 2000));
    assert.ok(full.includes("{op:'paper', section:0, width_mm:210.002, height_mm:296.997, orientation:'portrait', margins:{left:19.999, right:19.999, top:14.997, bottom:14.997, header:9.998, footer:9.998, gutter:0}}"), 'op 는 정확한 값');
    assert.match(full, /쪽 번호\(예시 구역 1 그대로 — 가운데 아래 · 「- 1 -」 · [^)]*\): \{op:'page_number', section:0, position:'BOTTOM_CENTER'/);
  } finally {
    await client.close().catch(() => {});
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
