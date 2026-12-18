import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { editPageLayout, elements, getPageLayout } from '../engine/page-layout.js';
import { defineStyle } from '../engine/formatting.js';
import { Section } from '../engine/section.js';
import { editorEngine } from '../server/toc-engine.js';
import { loadDoc, LOGO_A, LOGO_B, makeAgency, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const body = doc => doc.sections.map(s => s.bodyParas.map(p => Section.text(p, 'final')));

function example() {
  const doc = loadDoc(makeAgency('A').bytes);
  defineStyle(doc, { name: '배울 짝수 머리말', format: { char: { sizePt: 16, color: '#375B91' } } });
  const sec = doc.sections[0];
  sec.load(sec.xml.replace(/(<hp:header\b[^>]*\bapplyPageType=")BOTH/, '$1ODD'));
  editPageLayout(doc, [{ op: 'header', section: 0, apply_to: 'EVEN', text: '짝수 머리말', style: '배울 짝수 머리말' }]);
  doc.insertTableAfter(0, sec.bodyParas.length - 1, { rows: [['꼬리말 표 항목', '서식값']] });
  const owner = sec.bodyParas.at(-1);
  const table = elements(sec.xml.slice(owner.start, owner.end), 'hp:tbl')[0].xml;
  const xml = sec.xml.slice(0, owner.start) + sec.xml.slice(owner.end);
  const footer = elements(xml, 'hp:footer')[0];
  const at = footer.start + elements(footer.xml, 'hp:run')[0].start;
  sec.load(xml.slice(0, at) + `<hp:run charPrIDRef="0">${table}</hp:run>` + xml.slice(at));
  return doc;
}

function renderedPages(bytes) {
  const hwp = new (editorEngine().HwpDocument)(new Uint8Array(bytes));
  try {
    return Array.from({ length: hwp.pageCount() }, (_, i) => hwp.renderPageSvg(i))
      .map(svg => [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => m[1]).join('').replace(/\s+/gu, ''));
  } finally { hwp.free(); }
}

test('MCP v3의 예시 구역에서 머리말 그림·꼬리말 표·바탕쪽을 선택한 구역으로 옮긴다', async t => {
  const source = saveDoc(example());
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyPageParts' });
  t.after(() => m.close());
  const api = srv.api('a');
  const attach = (route, name, bytes) => api(`${route}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const primary = await uploadDoc(srv.base, srv.tokens.a, makeAgency('B').bytes);
  const extra = await attach(`/api/docs/${primary.id}`, 'example.hwpx', source);
  const learned = await m.edit(primary.id, [{ op: 'skill_save', name: '쪽 장식 서식', instructions: '구역에 있는 머리말과 꼬리말·바탕쪽을 쓴다.', examples: [extra.aid] }]);
  assert.deepEqual(learned.failed || [], []);
  const skill = learned.skills[0].skill.id;
  const bundle = (await api.res(`/api/chat/skills/${skill}/export`)).data;

  const target = blank();
  target.insertFinalParagraphsAfter(0, 0, ['첫 구역 본문', '둘째 구역 본문']);
  editPageLayout(target, [{ op: 'split_section', before_ref: 's0/p2' },
    { op: 'header', section: 0, text: '첫 구역 머리말' }, { op: 'master_page', section: 0, text: '첫 구역 바탕쪽' },
    { op: 'footer', section: 1, text: '교체될 꼬리말' }, { op: 'master_page', section: 1, text: '교체될 바탕쪽' },
    { op: 'section', section: 1, hide_first_footer: true },
    { op: 'page_number', section: 1, position: 'BOTTOM_RIGHT', start: 3 }]);
  const before = getPageLayout(target).sections;
  const uploaded = await uploadDoc(srv.base, srv.tokens.a, saveDoc(target));
  const route = `/api/docs/${uploaded.id}`;
  const attachment = await attach(route, 'running.skill', bundle);
  const pageParts = { attachment_id: attachment.aid, resource: 'agency/example-2.hwpx', section: 0 };
  const receipt = assertSaved(await m.edit(uploaded.id, [{ op: 'section', section: 1, page_parts_from: pageParts }]));
  const apply = action => api(`${route}/proposals/${receipt.structure.pid}/${action}`, { method: 'POST', body: {} });
  await apply('apply');
  const read = async () => Buffer.from((await api.res(route + '/file?kind=working')).data);
  const changed = await read();
  const copy = loadDoc(changed);
  const [left, right] = getPageLayout(copy).sections;
  assert.deepEqual(left, before[0]);
  assert.deepEqual(body(copy), body(target));
  assert.deepEqual(right.page_numbers, before[1].page_numbers);
  assert.deepEqual(right.headers.map(h => [h.applyPageType, h.text]), [['EVEN', '짝수 머리말'], ['ODD', '가상기관 A']]);
  assert.ok(right.headers.every(h => h.id !== left.headers[0].id));
  assert.equal(right.visibility.hideFirstFooter, '0');
  assert.equal(right.footers.length, 1);
  assert.match(right.footers[0].text, /꼬리말 표 항목/u);
  assert.equal(copy.tables().filter(table => table.ref.startsWith('s1/')).length, 1);
  const copiedHeaders = elements(copy.sections[1].xml, 'hp:header');
  const odd = copiedHeaders.find(h => h.attrs.applyPageType === 'ODD');
  const even = copiedHeaders.find(h => h.attrs.applyPageType === 'EVEN');
  const styleId = elements(even.xml, 'hp:p')[0].attrs.styleIDRef;
  assert.equal(copy.header.style({ name: '배울 짝수 머리말' })?.styleId, styleId);
  assert.equal(copy.header.charHeight(elements(even.xml, 'hp:run')[0].attrs.charPrIDRef), 1600);
  const headerImage = elements(odd.xml, 'hc:img')[0].attrs.binaryItemIDRef;
  assert.deepEqual(Buffer.from(copy.binaryItem(headerImage).bytes), LOGO_A);
  assert.deepEqual(Buffer.from(copy.binaryItem(right.master_pages[0].images[0]).bytes), LOGO_B);
  assert.notEqual(right.master_pages[0].id, left.master_pages[0].id);
  assert.match(renderedPages(changed).join(''), /꼬리말표항목/u);
  const view = await m.read(uploaded.id, { view: 'style_profile', at: 's1' });
  assert.deepEqual(view.sections.items[0].page_parts, {
    headers: ['EVEN', 'ODD'], footers: ['BOTH'], master_pages: [{ type: 'BOTH', page: 0, images: 1 }],
    anchors: [{ kind: 'header', paragraph: 0 }, { kind: 'footer', paragraph: 0 }, { kind: 'header', paragraph: 0 }],
    hide_first: { header: false, footer: false, master_page: false },
  });
  const guide = await m.call('read_skill_resource', { doc_id: uploaded.id, attachment_id: attachment.aid, resource: 'SKILL.md' });
  assert.match(guide.text, /page_parts_from:\{attachment_id:<이 skill 첨부>, resource:'agency\/example-2\.hwpx', section:0\}/u);
  await apply('undo');
  assert.deepEqual(getPageLayout(loadDoc(await read())).sections, before);

  const clearFooter = assertSaved(await m.edit(uploaded.id, [{ op: 'section', section: 1, page_parts_from: {
    ...pageParts, resource: 'agency/example.hwpx', parts: ['footer'],
  } }]));
  await api(`${route}/proposals/${clearFooter.structure.pid}/apply`, { method: 'POST', body: {} });
  const selective = getPageLayout(loadDoc(await read())).sections;
  assert.deepEqual(selective[0], before[0]);
  assert.deepEqual(selective[1], { ...before[1], visibility: { ...before[1].visibility, hideFirstFooter: '0' }, footers: [] });
});

function twoPages(paragraphs) {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, paragraphs);
  const sec = doc.sections[0];
  const at = sec.bodyParas.at(-1).start;
  sec.load(sec.xml.slice(0, at) + sec.xml.slice(at).replace('pageBreak="0"', 'pageBreak="1"'));
  return doc;
}

test('구역 중간의 머리말은 예시와 같은 문단부터 적용하고 대상 문단을 지정할 수 있다', async t => {
  const source = twoPages(['앞쪽 본문', '뒤쪽 본문']);
  editPageLayout(source, [{ op: 'header', section: 0, text: '두번째쪽머리말' }]);
  const sec = source.sections[0];
  const control = elements(sec.xml, 'hp:header')[0];
  const wrapper = elements(sec.xml, 'hp:ctrl').find(x => x.start < control.start && x.end > control.end);
  const at = sec.bodyParas[2].runs[0].start;
  sec.load(sec.xml.slice(0, wrapper.start) + sec.xml.slice(wrapper.end, at)
    + `<hp:run charPrIDRef="0">${wrapper.xml}</hp:run>` + sec.xml.slice(at));
  const reference = renderedPages(saveDoc(source));
  assert.equal(reference.length, 2);
  assert.doesNotMatch(reference[0], /두번째쪽머리말/u);
  assert.match(reference[1], /두번째쪽머리말/u);

  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3RunningPartAnchor' });
  t.after(() => m.close());
  const api = srv.api('a');
  const propose = async (paragraphs, anchors) => {
    const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(twoPages(paragraphs)));
    const route = `/api/docs/${d.id}`;
    const a = await api(`${route}/attachments`, { method: 'POST', body: saveDoc(source), headers: { 'x-file-name': 'two-pages.hwpx' } });
    const r = assertSaved(await m.edit(d.id, [{ op: 'section', section: 0, page_parts_from: { attachment_id: a.aid, section: 0, anchors } }]));
    return { id: d.id, route, pid: r.structure.pid };
  };
  for (const [paragraphs, anchors] of [[['대상 앞쪽', '대상 뒤쪽']], [['대상 앞쪽', '앞쪽 한 문단 더', '대상 뒤쪽'], [{ from: 2, to: 3 }]]]) {
    const { route, pid } = await propose(paragraphs, anchors);
    await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
    const actual = renderedPages(Buffer.from((await api.res(route + '/file?kind=working')).data));
    assert.equal(actual.length, 2);
    assert.doesNotMatch(actual[0], /두번째쪽머리말/u);
    assert.match(actual[1], /두번째쪽머리말/u);
  }
  const pending = await propose(['대상 앞쪽', '대상 뒤쪽']);
  const inserted = assertSaved(await m.edit(pending.id, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '번호를 미는 문단' }] }]));
  const [insertId] = receiptPids(inserted);
  await api(`${pending.route}/proposals/${insertId}/apply`, { method: 'POST', body: {} });
  const denied = await api.res(`${pending.route}/proposals/${pending.pid}/apply`, { method: 'POST', body: {} });
  assert.equal(denied.status, 409);
  assert.equal(denied.data.error, 'STALE');
});
