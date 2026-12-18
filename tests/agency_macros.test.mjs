import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { planSingleLineFit } from '../web/agency-macro-editor.js';
import { movedDrawingLines } from '../engine/agency/drawing-lines.js';
import { compileMacros, loadMacros } from '../server/agency-macros.js';

test('매크로 요청을 v3로 학습하고 다른 문서용 실행 자료를 AI 없이 읽는다', async () => {
  const s = await startServer({ ai: 'off', config: { experiments: { agencySkill: true } } });
  const a = s.api('a'), b = s.api('b');
  const client = new Client({ name: 'format-macro-test', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(s.base + '/mcp?v=3'), { requestInit: { headers: { Authorization: 'Bearer ' + s.tokens.a } } }));
    const call = async (name, args) => {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, r.content[0].text);
      return JSON.parse(r.content[0].text);
    };
    const { bytes } = makeAgency('A');
    const example = loadDoc(bytes), source = path.join(s.tmpDir, 'example.hwpx');
    fs.writeFileSync(source, bytes);
    const { id } = await uploadDoc(s.base, s.tokens.a, source);
    const table = example.tables().at(-1), pic = example.figures()[0];
    const macros = [
      { name: '현황표', kind: 'table', table: table.key, keep_rows: 1 },
      { name: '차례', kind: 'toc', from: 's0/p2', to: 's0/p3' },
      { name: '한 줄 맞춤', kind: 'fit_table' },
      { name: '그림 너비', kind: 'picture_width', figure: pic.ref + '#' + pic.n },
    ];
    const sent = await a('/api/docs/' + id + '/chat/send', { method: 'POST', body: {
      text: '이 표와 같은 서식을 만드는 매크로를 만들어 줘', mode: 'edit', route: 'queue', skills: ['b:agency-macro'] } });
    const rid = sent.thread.turns.at(-1).rid;
    const task = await call('task', { doc_id: id, request_id: rid });
    assert.match(JSON.stringify(task), /skill_save\.macros/);
    const edit = ops => call('edit', { doc_id: id, request_id: rid, expected_attempt: 1, ops });
    const save = { op: 'skill_save', name: '예시 기관', instructions: '사업 보고서의 표와 차례.', macros };
    const invalid = await edit([{ ...save, macros: [{ kind: 'table', table: 's0/p9999', name: '없는 표' }] }]);
    assert.ok(invalid.failed.length);
    assert.ok(!(await a('/api/chat/skills')).skills.some(k => k.name === save.name));
    const saved = await edit([save]), k = saved.skills[0].skill;
    // [hwpx-cowork] 2026-12-04 예시의 용지·쪽 번호 단추가 예전 매크로 앞에 온다(server/agency-macros.js deriveMacros) — 아래 번호는 예전 매크로 차례
    const P = saved.skills[0].macros.filter(m => m.kind === 'page_setup' || m.kind === 'page_number').length;
    assert.equal(P, 1, '빈 문서 예시 = 용지·여백 단추 하나');
    const url = (i, version = k.version) => '/api/chat/skills/' + k.id + '/macros/' + (P + i) + '?version=' + version;
    const read = async (i, version) => {
      const r = await fetch(s.base + url(i, version), { headers: { Authorization: 'Bearer ' + s.tokens.a } });
      assert.equal(r.status, 200);
      return loadDoc(Buffer.from(await r.arrayBuffer()));
    };
    const copy = await read(0);
    assert.equal(copy.sections.length, 1);
    assert.equal(copy.sections[0].bodyParas.length, 1);
    const [made] = copy.tables();
    assert.deepEqual(made.cells.map(c => [c.row, c.col, c.rowSpan, c.colSpan, c.text]), table.cells.map(c => [c.row, c.col, c.rowSpan, c.colSpan, c.row ? '' : c.text]));
    const tc = doc => doc._tableTarget(doc.tables().at(-1).key).t.cells.map(c => [c.width, c.height, c.header]);
    assert.deepEqual(tc(copy), tc(example));
    assert.equal((await read(1)).sections[0].bodyParas.length, 2);
    assert.equal((await a(url(3))).width, pic.width);
    assert.equal((await b.res(url(0))).status, 404);
    const changed = await edit([{ op: 'skill_update', skill: k.id, macros: [{ kind: 'fit_table', name: '다른 단추' }] }]);
    assert.equal(changed.skills[0].macros.length, P + 5);
    assert.equal((await a.res(url(0))).status, 409);
    const again = await read(0, changed.skills[0].skill.version);
    assert.deepEqual(tc(again), tc(example));
    const exp = await fetch(s.base + '/api/chat/skills/' + k.id + '/export', { headers: { Authorization: 'Bearer ' + s.tokens.a } });
    const imported = await b('/api/chat/skills/import', { method: 'POST', raw: true, body: Buffer.from(await exp.arrayBuffer()) });
    assert.deepEqual(imported.macros, changed.skills[0].macros);
    const other = loadDoc(fs.readFileSync(path.join(root, 'server/templates/blank.hwpx')));
    other.insertTableAfter(0, 0, { rows: [['항목', '수량'], ['일회성 금액', '42']], headerRows: 1 });
    other.acceptAll();
    const secondFile = path.join(s.tmpDir, 'second.hwpx');
    fs.writeFileSync(secondFile, saveDoc(other));
    const second = await uploadDoc(s.base, s.tokens.a, secondFile);
    const added = await call('edit', { doc_id: second.id, ops: [{ op: 'skill_update', skill: k.id,
      macros: [{ name: '추가 서식', kind: 'table', table: other.tables()[0].key }] }] });
    const v = added.skills[0].skill.version;
    assert.deepEqual(tc(await read(0, v)), tc(example));
    assert.deepEqual((await read(5, v)).tables()[0].cells.map(c => c.text), ['항목', '수량', '', '']);
    const resaved = await call('edit', { doc_id: second.id, ops: [{ op: 'skill_update', skill: k.id, instructions: '두 문서의 서식' }] });   // [2026-12-15] skill_save 는 늘 새 skill — 같은 skill 에 더하기는 skill_update
    assert.equal(resaved.skills[0].macros.length, P + 6);
    assert.deepEqual(tc(await read(0, resaved.skills[0].skill.version)), tc(example));
    const masked = await call('edit', { doc_id: second.id, ops: [{ op: 'skill_update', skill: k.id, mask: ['항목'],
      macros: [{ name: '가린 차례', kind: 'toc', from: other.tables()[0].ref, fill: [{ find: '수량', with: 'hello@example.com' }] }] }] });
    const maskedVersion = masked.skills[0].skill.version;
    assert.equal((await read(5, maskedVersion)).tables()[0].cells[0].text, '○○');
    assert.equal((await read(6, maskedVersion)).tables()[0].cells[1].text, '○○○@○○○');
    const file = await fetch(s.base + '/api/chat/skills/' + k.id + '/export', { headers: { Authorization: 'Bearer ' + s.tokens.a } });
    const entries = await loadMacros(Buffer.from(await file.arrayBuffer()));
    assert.equal(entries.at(-1).spec.fill[0].with, '○○○@○○○');
  } finally { await client.close(); await s.stop(); }
});

test('절대 너비 글상자의 내부 줄만 옮기고 지면에 따라 폭이 바뀌는 개체와 본문은 새로 조판한다', () => {
  const line = '<hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray>';
  const box = '<hp:rect><hp:drawText lastWidth="4000"><hp:subList><hp:p>' + line + '</hp:p></hp:subList></hp:drawText></hp:rect>';
  const group = type => '<hp:p><hp:run><hp:container>' + box + '<hp:sz width="5000" widthRelTo="' + type + '"/></hp:container></hp:run>' + line + '</hp:p>';
  assert.equal(movedDrawingLines(group('ABSOLUTE')), group('ABSOLUTE').replace('</hp:run>' + line, '</hp:run>'));
  assert.equal(movedDrawingLines(group('COLUMN')), group('COLUMN').replaceAll(line, ''));
});

test('별지 차례는 원래 용지를 한 번 적용하고 같은 run 안의 탭과 XML 특수문자를 보존한다', () => {
  const d = loadDoc(fs.readFileSync(path.join(root, 'server/templates/blank.hwpx')));
  d.insertParagraphAfter(0, 0, 'R&D 기본계획');
  d.acceptAll();
  const sec = d.sections[0], p = sec.bodyParas[1];
  const open = sec.xml.slice(p.start, sec.tokens[p.openTok].end);
  const content = sec.xml.slice(sec.tokens[p.openTok].end, p.end).replace('R&amp;D 기본계획', 'R&amp;D 기본계획<hp:tab width="1000" type="1" leader="3"/>1');
  sec.load((sec.xml.slice(0, p.start) + open.replace('pageBreak="0"', 'pageBreak="1"') + content + sec.xml.slice(p.end))
    .replace(/(<hp:margin [^>]*\bleft=")[0-9]+/, (_all, prefix) => prefix + '1111'));
  const spec = { name: '예시 차례', kind: 'toc', from: 's0/p1' };
  const [macro] = compileMacros(d, [{ ...spec, fill: [{ find: 'R&D', with: '교육 & 행정' }] }]);
  assert.equal(macro.page, 'source');
  const result = loadDoc(macro.bytes).sections[0];
  assert.match(result.xml, /<hp:margin [^>]*\bleft="1111"/);
  assert.doesNotMatch(result.xml, /pageBreak="1"/);
  assert.match(result.xml, /교육 &amp; 행정 기본계획<hp:tab [^>]+\/>1/);
  assert.throws(() => compileMacros(d, [{ ...spec, fill: [{ find: 'amp', with: 'x' }] }]), { code: 'FILL_NOT_FOUND' });
  assert.equal(compileMacros(d, [{ ...spec, page: 'destination' }])[0].page, undefined);
});

test('한 줄에 필요한 폭을 실제 WASM에서 재고 불가능한 표는 원본 폭을 보존한다', async () => {
  const pkg = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
  const { initSync, HwpDocument } = await import(pathToFileURL(path.join(pkg, 'rhwp.js')));
  initSync({ module: fs.readFileSync(path.join(pkg, 'rhwp_bg.wasm')) });
  const make = text => {
    const d = loadDoc(fs.readFileSync(path.join(root, 'server/templates/blank.hwpx')));
    d.insertTableAfter(0, 0, { rows: [[text, '수'], ['업무 계획', '3']], headerRows: 1 });
    d.acceptAll();
    d.editTable(d.tables()[0].key, [{ op: 'col_widths', widths: [1, 8] }]);
    return new HwpDocument(saveDoc(d));
  };
  const ref = [0, 1, 0];
  const w = (d, cell) => JSON.parse(d.getCellProperties(...ref, cell)).width;
  const rows = (d, i) => JSON.parse(d.getSelectionRectsInCell(...ref, i, 0, 0, 0, d.getCellParagraphLength(...ref, i, 0))).length;
  for (const [text, possible] of [['기관 사업 진행 현황', true], ['사업 추진 현황 '.repeat(24), false]]) {
    const d = make(text);
    try {
      const before = [w(d, 0), w(d, 1)];
      assert.ok(rows(d, 0) > 1);
      if (possible) {
        const p = planSingleLineFit(d, ref);
        assert.deepEqual([w(d, 0), w(d, 1)], before);
        d.resizeTableCells(...ref, JSON.stringify(p.cells.map(({ i, col }) => ({ cellIdx: i, widthDelta: p.desired[col] - w(d, i) }))));
        assert.equal(w(d, 0) + w(d, 1), before[0] + before[1]);
        assert.deepEqual([0, 1, 2, 3].map(i => rows(d, i)), [1, 1, 1, 1]);
        assert.equal(planSingleLineFit(d, ref), null);
      } else {
        assert.throws(() => planSingleLineFit(d, ref), /한 줄/);
        assert.deepEqual([w(d, 0), w(d, 1)], before);
      }
    } finally { d.free(); }
  }
});
