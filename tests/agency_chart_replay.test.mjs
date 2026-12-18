import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chartPartReport } from '../engine/chart-parts.js';
import { editPageLayout, elements } from '../engine/page-layout.js';
import { extractSnippet } from '../engine/agency/snippet.js';
import { editorEngine } from '../server/toc-engine.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { fixture, startServer, uploadDoc } from './helpers/server.mjs';

const single = fs.readFileSync(fixture('chart_hangul.hwpx'));
const two = fs.readFileSync(fixture('chart_hangul_two.hwpx'));
const cell = fs.readFileSync(fixture('chart_hangul_cell.hwpx'));

function chartData(bytes) {
  const doc = new (editorEngine().HwpDocument)(new Uint8Array(bytes));
  try {
    return JSON.parse(doc.listCharts()).map((_, i) => {
      const { chart: _index, ...data } = JSON.parse(doc.getChartDataByIndex(i));
      return data;
    });
  } finally { doc.free(); }
}

function chartSwitches(doc, parts = doc.sections.map(s => s.xml)) {
  return parts.flatMap(part => elements(part, 'hp:switch').flatMap(({ xml }) => {
    const chart = elements(xml, 'hp:chart')[0];
    if (!chart) return [];
    const fallback = elements(xml, 'hp:ole')[0];
    const binary = doc.binaryItem(fallback.attrs.binaryItemIDRef);
    return [{ chart, fallback, binary, part: Buffer.from(doc.container.getBytes(chart.attrs.chartIDRef)) }];
  }));
}

function masterChartSource() {
  const doc = loadDoc(single);
  editPageLayout(doc, [{ op: 'master_page', section: 0, text: '시험 바탕쪽' }]);
  const sec = doc.sections[0];
  const sw = sec.paras.flatMap(p => p.anchors).find(a => a.name === 'hp:switch');
  const name = 'Contents/masterpage0.xml';
  const xml = doc.container.getText(name);
  assert.ok(sw?.end && xml.includes('<hp:t>'));
  doc.container.setText(name, xml.replace('<hp:t>', sec.xml.slice(sw.start, sw.end) + '<hp:t>'));
  sec.load(sec.xml.slice(0, sw.start) + sec.xml.slice(sw.end));
  return doc;
}

test('한 차트 범위를 떼어 내면 선택한 한/글 차트와 그 대체 OLE만 남는다', () => {
  const original = loadDoc(two);
  const selected = chartSwitches(original)[1];
  const copy = loadDoc(extractSnippet(original, { from: 's0/p4' }).bytes);
  const charts = chartPartReport(copy);
  assert.deepEqual(charts.dangling, []);
  assert.deepEqual(charts.orphans, []);
  assert.equal(charts.parts.length, 1);
  const [actual] = chartSwitches(copy);
  assert.deepEqual(actual.part, selected.part);
  assert.deepEqual(actual.binary.bytes, selected.binary.bytes);
  assert.equal(chartPartReport(original).parts.length, 2);
});

test('MCP v3의 예시 범위와 뼈대는 편집 가능한 차트와 한/글 대체 개체를 함께 재현한다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyCharts' });
  t.after(() => m.close());
  const api = srv.api('a');
  const attach = (id, name, bytes) => api(`/api/docs/${id}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const source = await uploadDoc(srv.base, srv.tokens.a, two, '원본.hwpx');
  const second = await attach(source.id, 'cell-chart.hwpx', cell);
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '차트 예시 서식', instructions: '붙임에 차트 예시를 활용한다.', examples: [second.aid],
    skeletons: [{ name: '표 안 차트', example: 2, from: 's0/p0', use: '표 안의 차트와 주변 서식을 함께 배치한다.' }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const bundle = (await api.res(`/api/chat/skills/${sid}/export`)).data;

  const target = await uploadDoc(srv.base, srv.tokens.a, single, '기존 차트.hwpx');
  const route = `/api/docs/${target.id}`;
  const packed = await attach(target.id, 'charts.skill', bundle);
  const working = async () => Buffer.from((await api.res(`${route}/file?kind=working`)).data);
  const apply = async op => {
    const result = assertSaved(await m.edit(target.id, [op]));
    const [pid] = receiptPids(result);
    assert.equal((result.structure?.result ?? result.saved[0]?.result)?.[0]?.charts, 1);
    await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
    return pid;
  };
  const last = async () => loadDoc(await working()).sections[0].bodyParas.at(-1).ref;
  await apply({ op: 'insert_document', after: await last(), attachment_id: packed.aid, resource: 'agency/example.hwpx', from: 's0/p4' });
  const skeleton = await apply({ op: 'skeleton', after: await last(), attachment_id: packed.aid, name: '표 안 차트' });
  const bytes = await working();
  const result = loadDoc(bytes);
  const report = chartPartReport(result);
  assert.deepEqual(report.orphans, []);
  assert.deepEqual(report.dangling, []);
  assert.equal(new Set(report.refs).size, 3);
  assert.equal(result.tables().length, 1);
  const chartCell = result.tables()[0].cells.find(c => c.refs.some(ref => {
    const p = result.sections[0].paras.find(p => p.ref === ref);
    return /<hp:chart\b/.test(result.sections[0].xml.slice(p.start, p.end));
  }));
  assert.ok(chartCell);
  const expected = [chartSwitches(loadDoc(single))[0], chartSwitches(loadDoc(two))[1], chartSwitches(loadDoc(cell))[0]];
  const actual = chartSwitches(result);
  assert.equal(new Set(actual.map(({ chart }) => chart.attrs.id)).size, 3);
  for (const [i, { chart, fallback, binary, part }] of actual.entries()) {
    assert.equal(chart.attrs.id, fallback.attrs.id);
    assert.equal(binary.mime, 'application/ole');
    assert.deepEqual(part, expected[i].part);
    assert.deepEqual(binary.bytes, expected[i].binary.bytes);
    for (const tag of ['hp:sz', 'hp:pos', 'hp:outMargin']) {
      assert.deepEqual(elements(chart.xml, tag).map(e => e.attrs), elements(expected[i].chart.xml, tag).map(e => e.attrs));
    }
  }
  const native = [chartData(single)[0], chartData(two)[1], chartData(cell)[0]];
  assert.deepEqual(chartData(bytes), native);
  const exported = Buffer.from((await api.res(`${route}/file?kind=export`)).data);
  assert.deepEqual(chartData(exported), native);

  await api(`${route}/proposals/${skeleton}/undo`, { method: 'POST', body: {} });
  assert.deepEqual(chartData(await working()), native.slice(0, 2));
  await apply({ op: 'insert_document', after: await last(), attachment_id: packed.aid, resource: 'agency/example-2.hwpx' });
  const whole = await working();
  assert.deepEqual(chartData(whole), native);
  assert.equal(elements(loadDoc(whole).sections[0].xml, 'hp:secPr').length, 1);
});

test('원본 차트 부분이 없으면 같은 경로를 가진 대상 차트를 연결하지 않는다', () => {
  const source = loadDoc(single);
  const target = loadDoc(single);
  source.container.remove('Chart/chart1.xml');
  const before = saveDoc(target);
  assert.throws(() => target.insertDocumentAfter(0, target.sections[0].bodyParas.length - 1, source), { code: 'NO_CHART_PART' });
  assert.deepEqual(saveDoc(target), before);
});

test('MCP v3 바탕쪽 재현은 본문 차트와 별도로 차트 자료를 저장하고 되돌린다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyMasterChart' });
  t.after(() => m.close());
  const api = srv.api('a');
  const master = masterChartSource();
  const { id } = await uploadDoc(srv.base, srv.tokens.a, single);
  const route = '/api/docs/' + id;
  const attach = (name, bytes) => api(route + '/attachments', { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const source = await attach('master-chart.hwpx', saveDoc(master));
  const learned = await m.edit(id, [{ op: 'skill_save', name: '바탕쪽 차트 예시', source: source.aid, instructions: '바탕쪽에서 차트와 자료를 가져온다.' }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const archive = (await api.res('/api/chat/skills/' + sid + '/export')).data;
  const packed = await attach('master-chart.skill', archive);
  const receipt = assertSaved(await m.edit(id, [{
    op: 'section', section: 0, page_parts_from: { attachment_id: packed.aid, resource: 'agency/example.hwpx', section: 0, parts: ['master_page'] },
  }]));
  const [pid] = receiptPids(receipt);
  await api(route + '/proposals/' + pid + '/apply', { method: 'POST', body: {} });

  const stored = async (kind = 'working') => loadDoc(Buffer.from((await api.res(route + '/file?kind=' + kind)).data));
  const body = chartSwitches(loadDoc(single))[0];
  const original = chartSwitches(master, [master.container.getText('Contents/masterpage0.xml')])[0];
  for (const result of [await stored(), await stored('export')]) {
    const ms = elements(result.sections[0].xml, 'hp:masterPage')[0].attrs.idRef;
    const page = result.container.getText('Contents/' + ms + '.xml');
    const [background] = chartSwitches(result, [page]);
    const [sameBody] = chartSwitches(result);
    assert.deepEqual([background.part, sameBody.part], [original.part, body.part]);
    assert.deepEqual([background.binary.bytes, sameBody.binary.bytes], [original.binary.bytes, body.binary.bytes]);
    assert.equal(background.chart.attrs.id, background.fallback.attrs.id);
    assert.notEqual(background.chart.attrs.id, sameBody.chart.attrs.id);
    assert.notEqual(background.chart.attrs.chartIDRef, sameBody.chart.attrs.chartIDRef);
    assert.deepEqual(chartPartReport(result).dangling, []);
    assert.deepEqual(chartPartReport(result).orphans, []);
  }
  const saved = loadDoc(await master.save());
  assert.deepEqual(chartPartReport(saved).refs, ['Chart/chart1.xml']);
  assert.deepEqual(chartPartReport(saved).dangling, []);
  const roundTrip = loadDoc(await (await stored()).save());
  assert.deepEqual(chartPartReport(roundTrip).refs, ['Chart/chart1.xml', 'Chart/chart2.xml']);
  const profile = await m.read(id, { view: 'style_profile' });
  assert.equal(profile.sections.items[0].page_parts.master_pages[0].charts, 1);

  await api(route + '/proposals/' + pid + '/undo', { method: 'POST', body: {} });
  const restored = await stored();
  assert.deepEqual(elements(restored.sections[0].xml, 'hp:masterPage'), []);
  assert.deepEqual(chartSwitches(restored)[0].part, body.part);
  assert.deepEqual(chartPartReport(restored).parts, ['Chart/chart1.xml']);
  master.container.remove('Chart/chart1.xml');
  const incomplete = await attach('missing-chart.hwpx', saveDoc(master));
  const rejected = await m.edit(id, [{
    op: 'section', section: 0, page_parts_from: { attachment_id: incomplete.aid, section: 0, parts: ['master_page'] },
  }]);
  assert.match(rejected.failed[0].error, /NO_CHART_PART/u);
  assert.deepEqual(chartPartReport(await stored()), chartPartReport(restored));
  assert.deepEqual(elements((await stored()).sections[0].xml, 'hp:masterPage'), []);
});

test('같은 데이터의 차트도 각각 연결하며 대체 개체 가져오기 실패는 복구한다', () => {
  const source = loadDoc(two);
  const target = loadDoc(single);
  source.container.setBytes('Chart/chart2.xml', source.container.getBytes('Chart/chart1.xml'));
  const sec = source.sections[0];
  sec.load(sec.xml.replace(/(<hp:(?:chart|ole)\b[^>]*\bid=")\d+/g, (_match, open) => open + '0'));
  const after = target.sections[0].bodyParas.length - 1;
  const incomplete = loadDoc(saveDoc(source));
  incomplete.container.remove(incomplete.binaryItem('ole2').href);
  const before = saveDoc(target);
  assert.throws(() => target.insertDocumentAfter(0, after, incomplete), { code: 'NO_BINARY' });
  assert.deepEqual(saveDoc(target), before);

  assert.equal(target.insertDocumentAfter(0, after, source).report.charts, 2);
  const charts = chartSwitches(target);
  assert.equal(new Set(charts.map(({ chart }) => chart.attrs.chartIDRef)).size, 3);
  assert.equal(new Set(charts.map(({ chart }) => chart.attrs.id)).size, 3);
  assert.ok(charts.every(({ chart, fallback }) => chart.attrs.id === fallback.attrs.id));
  assert.deepEqual(charts[1].part, charts[2].part);
});
