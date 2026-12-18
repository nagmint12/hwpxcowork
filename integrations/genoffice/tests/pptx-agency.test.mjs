import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OFFICE_BLANK } from '../../../server/office.js';
import { startServer } from '../../../tests/helpers/server.mjs';
import { readPptxSkill } from '../../../server/pptx-skill-format.js';
import { insertPptxMacro, resolvePptxMacros } from '../pptx-agency.mjs';
import { DOMParser } from '@xmldom/xmldom';

const post = body => ({ method: 'POST', body });

test('기관 서식을 끈 서버는 PPT 학습·매크로 메뉴와 MCP 작업을 제공하지 않는다', async t => {
  const srv = await startServer({ config: { office: { enabled: true }, experiments: { agencySkill: false } } });
  t.after(() => srv.stop());
  const api = srv.api('a');
  assert.equal((await api('/api/office/config')).pptxAgency, undefined);
  const blank = await api('/api/office/new', post({ kind: 'pptx', title: '일반 발표' }));
  assert.equal((await api.res('/api/office/' + blank.id + '/agency-skill')).status, 404);
  const mcp = new Client({ name: 'pptx-off-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + '/mcp/pptx?agent=Codex'), { requestInit: { headers: { Authorization: 'Bearer ' + srv.tokens.a } } });
  await mcp.connect(transport);
  t.after(async () => { await transport.terminateSession().catch(() => {}); await mcp.close(); });
  const def = (await mcp.listTools()).tools.find(k => k.name === 'edit');
  assert.doesNotMatch(JSON.stringify(def), /skill_save|agency_macro/);
});
async function example() {
  const zip = await JSZip.loadAsync(await OFFICE_BLANK.pptx());
  const update = async (file, change) => zip.file(file, change(await zip.file(file).async('string')));
  const shape = (id, text, x) => `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="제목 ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="750000"/><a:ext cx="4200000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="17446C"/></a:solidFill></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="2800"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  await update('ppt/slides/slide1.xml', x => x.replace('</p:spTree>', shape(2, '기관 기획', 750000) + shape(3, '문의 010-</a:t></a:r><a:r><a:t>1234-5678', 6000000) + '</p:spTree>'));
  await update('ppt/slideLayouts/slideLayout1.xml', x => x.replace('name="Blank"', 'name="기관 기본"'));
  zip.file('docProps/thumbnail.jpeg', Buffer.from('PRIVATE_PREVIEW'));
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('PPTX 예시 → 개인 스킬 → 다른 PPT에 테마·요소·슬라이드 적용, 갱신·내보내기·되돌리기', async t => {
  const srv = await startServer({ config: { office: { enabled: true }, experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const api = srv.api('a'), auth = { Authorization: 'Bearer ' + srv.tokens.a };
  async function upload(url, name, bytes) {
    const res = await fetch(srv.base + url, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body: bytes });
    const v = await res.json(); assert.ok(res.ok, JSON.stringify(v)); return v;
  }
  async function bytes(url) {
    const r = await fetch(srv.base + url, { headers: auth }); assert.ok(r.ok, url); return Buffer.from(await r.arrayBuffer());
  }
  const original = await example(), src = await upload('/api/office', '기관.pptx', original);
  const dest = await upload('/api/office', '대상.pptx', await OFFICE_BLANK.pptx());
  const a = '/api/office/' + src.id, b = '/api/office/' + dest.id;
  const mcp = new Client({ name: 'pptx-agency-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + '/mcp/pptx?agent=Codex'), { requestInit: { headers: { ...auth, 'X-Hwpx-Agent-Session': 'pptx-agency-test' } } });
  await mcp.connect(transport); t.after(async () => { await transport.terminateSession().catch(() => {}); await mcp.close(); });
  const call = async (name, args) => {
    const r = await mcp.callTool({ name, arguments: args }); assert.ok(!r.isError, r.content[0].text); return JSON.parse(r.content[0].text);
  };
  const chat = await api(a + '/chat/send', post({ thread: 'main', text: '기관 PPT 학습', mode: 'edit', skills: ['b:agency-learn'] }));
  const task = await call('task', { doc_id: src.id, request_id: chat.request.rid });
  assert.match(task.chat.instructions, /PPTX/); assert.doesNotMatch(task.chat.instructions, /s0\/p/);
  const ids = { doc_id: src.id, request_id: task.request_id, expected_attempt: task.attempt };
  const save = { op: 'skill_save', name: '기관 발표', instructions: '표지에 부서를 표시한다.', macros: [{ name: '제목 상자', slide: 's_1', elements: ['e_2'] }] };
  assert.ok((await call('edit', { ...ids, ops: [save], dry_run: true })).dry_run);
  assert.equal((await api(a + '/agency-skill')).skills.length, 0);
  const saved = (await call('edit', { ...ids, ops: [save], done: '학습 완료' })).skill;
  assert.deepEqual(await bytes(a + '/file'), original);
  const sid = saved.id, info = await api('/api/chat/skills/' + sid + '/agency');
  assert.equal(info.examples[0].slides, 1); assert.ok(info.examples[0].layouts.includes('기관 기본')); assert.ok(info.masked.total > 0);
  assert.equal(info.examples[0].themes[0].accents.length, 6);
  assert.ok(info.examples[0].themes[0].bodyFont);
  const archived = await readPptxSkill(await bytes('/api/chat/skills/' + sid + '/export'));
  const zip = await JSZip.loadAsync(await archived.example(1));
  assert.doesNotMatch(await zip.file('ppt/slides/slide1.xml').async('string'), /1234/);
  assert.equal(zip.file('docProps/thumbnail.jpeg'), null);
  const bad = await api.res(a + '/agency-learn', post({ definition: { op: 'skill_update', skill: sid, macros: [{ name: '잘못된 요소', slide: 0, elements: ['e_999'] }] } }));
  assert.equal(bad.status, 400);
  const revised = await api(a + '/agency-learn', post({ definition: { op: 'skill_update', skill: sid, macros: [{ name: '표지 장', slide: 0 }] } }));
  assert.equal(revised.skill.version, 2); assert.equal(revised.macros.length, 2);
  const inaccessible = await srv.api('b').res(b + '/agency-skill', { method: 'PUT', body: { sid } }); assert.equal(inaccessible.status, 404);
  await api(b + '/agency-skill', { method: 'PUT', body: { sid } });
  const apply = async name => api(b + '/agency-macro', post({ skill: sid, version: 2, baseVersion: (await api(b)).version, ...(name ? { name, target: { slide: 0 } } : {}) }));
  await apply();
  assert.match(await (await JSZip.loadAsync(await bytes(b + '/file'))).file('ppt/slideLayouts/slideLayout1.xml').async('string'), /기관 기본/);
  const targetBefore = await bytes(b + '/file');
  const edited = await apply('제목 상자');
  const slidex = await (await JSZip.loadAsync(await bytes(b + '/file'))).file('ppt/slides/slide1.xml').async('string');
  assert.match(slidex, /기관 기획/); assert.match(slidex, /17446C/); assert.doesNotMatch(slidex, /문의/);
  await api(b + '/proposals/' + edited.proposals.at(-1).pid + '/undo', post({}));
  assert.deepEqual(await bytes(b + '/file'), targetBefore);
  const r = await api(b + '/requests', post({ text: '표지를 한 장 더 넣어 줘' }));
  await api(b + '/agency-skill', { method: 'PUT', body: { sid: null } });
  const t2 = await call('task', { doc_id: dest.id, request_id: r.rid });
  assert.match(t2.chat.instructions, /표지에 부서를/); assert.ok(t2.attachments.some(a => a.name.endsWith('.skill')));
  assert.equal((await call('read', { doc_id: dest.id, request_id: r.rid, view: 'agency' })).macros.length, 2);
  const proposed = await call('edit', { doc_id: dest.id, request_id: r.rid, expected_attempt: t2.attempt,
    ops: [{ op: 'agency_macro', name: '표지 장', target: { slide: 's_1' } }], done: '표지 삽입 제안' });
  assert.deepEqual(await bytes(b + '/file'), targetBefore);
  await api(b + '/proposals/' + proposed.proposal + '/apply', post({}));
  assert.match(await (await JSZip.loadAsync(await bytes(b + '/file'))).file('ppt/slides/slide2.xml').async('string'), /기관 기획/);
  const alone = await api(a + '/agency-learn', post({ definition: { ...save, name: '단독 매크로', macros_only: true } }));
  const imported = await upload('/api/chat/skills/import', '단독.skill', await bytes('/api/chat/skills/' + alone.skill.id + '/export'));
  assert.equal(imported.agency.format, 'pptx'); assert.equal(imported.macrosOnly, true); assert.equal(imported.macros[0].kind, 'pptx_elements');
  const sample = await api('/api/chat/skills/' + sid + '/template', post({ example: 1 }));
  assert.equal((await api('/api/office/' + sample.doc.id)).kind, 'pptx');
  const viaLibrary = await api(a + '/attachments/from-doc', post({ doc: dest.id }));
  const multiple = await api(a + '/agency-learn', post({ definition: { op: 'skill_save', name: '두 예시', examples: [viaLibrary.aid],
    macros: [{ name: '두 번째 예시의 두 번째 장', example: 2, slide: 1 }] } }));
  assert.equal(multiple.examples, 2);
  const swapped = await api(a + '/agency-learn', post({ definition: { op: 'skill_update', skill: multiple.skill.id, source: viaLibrary.aid } }));
  assert.equal(swapped.examples, 1);
  const swappedArchive = await readPptxSkill(await bytes('/api/chat/skills/' + multiple.skill.id + '/export'));
  assert.equal(swappedArchive.manifest.macros[0].example, 1);
  assert.equal(swappedArchive.manifest.examples[0].slides, 2);
  const generated = await api('/api/chat/skills/' + sid + '/sample', post({ prompt: '교육과정 운영 계획을 두 장으로 만들어 주세요.' }));
  assert.equal((await api('/api/office/' + generated.doc.id + '/agency-skill')).skill.id, sid);
  assert.ok(generated.request.rid);
});

test('레이아웃 좌표를 물려받은 제목 자리도 단독 매크로로 옮기면 원래 자리에 놓인다', async () => {
  const base = await OFFICE_BLANK.pptx(), zip = await JSZip.loadAsync(base);
  const title = (geometry, text) => `<p:sp><p:nvSpPr><p:cNvPr id="9" name="표지 제목"/><p:cNvSpPr/><p:nvPr><p:ph type="title" idx="1"/></p:nvPr></p:nvSpPr>${geometry}<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const append = async (part, content) => zip.file(part, (await zip.file(part).async('string')).replace('</p:spTree>', content + '</p:spTree>'));
  await append('ppt/slideLayouts/slideLayout1.xml', title('<p:spPr><a:xfrm><a:off x="600000" y="400000"/><a:ext cx="3400000" cy="570000"/></a:xfrm></p:spPr>', '레이아웃'));
  await append('ppt/slides/slide1.xml', title('<p:spPr/>', '기관 제목'));
  const src = await zip.generateAsync({ type: 'nodebuffer' });
  const [spec] = await resolvePptxMacros(src, [{ name: '표지 제목', example: 1, slide: 0, elements: ['e_9'] }]);
  const file = await JSZip.loadAsync(await insertPptxMacro(base, src, spec, { slide: 0 }));
  const part = await file.file('ppt/slides/slide1.xml').async('string');
  assert.match(part, /기관 제목/); assert.match(part, /x="600000" y="400000"/); assert.match(part, /cx="3400000" cy="570000"/);
});

test('그림 요소 매크로가 대상 그림과 같은 파일명을 쓸 때 두 그림의 원본 데이터를 보존한다', async () => {
  const path = 'ppt/slides/slide1.xml', relPath = 'ppt/slides/_rels/slide1.xml.rels';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nmQAAAABJRU5ErkJggg==', 'base64');
  const image = async (name, data) => {
    const zip = await JSZip.loadAsync(await OFFICE_BLANK.pptx());
    const pic = `<p:pic><p:nvPicPr><p:cNvPr id="8" name="${name}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="300000" y="500000"/><a:ext cx="900000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
    zip.file(path, (await zip.file(path).async('string')).replace('</p:spTree>', pic + '</p:spTree>'));
    zip.file(relPath, (await zip.file(relPath).async('string')).replace('</Relationships>', '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>'));
    const ct = await zip.file('[Content_Types].xml').async('string');
    if (!ct.includes('Extension="png"')) zip.file('[Content_Types].xml', ct.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>'));
    zip.file('ppt/media/image1.png', data);
    return zip.generateAsync({ type: 'nodebuffer' });
  };
  const other = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
  const src = await image('원본 로고', png), dst = await image('대상 로고', other);
  const [spec] = await resolvePptxMacros(src, [{ name: '기관 로고', example: 1, slide: 0, elements: ['e_8'] }]);
  const zip = await JSZip.loadAsync(await insertPptxMacro(dst, src, spec, { slide: 0 }));
  const doc = new DOMParser().parseFromString(await zip.file(path).async('string'), 'application/xml');
  const rels = new DOMParser().parseFromString(await zip.file(relPath).async('string'), 'application/xml');
  const targets = new Map(Array.from(rels.getElementsByTagName('Relationship'), r => [r.getAttribute('Id'), r.getAttribute('Target')]));
  const blips = Array.from(doc.getElementsByTagNameNS('*', 'blip'), x => targets.get(x.getAttribute('r:embed')));
  assert.equal(new Set(blips).size, 2);
  const readImage = target => zip.file('ppt/' + target.replace(/^\.\.\//, '')).async('nodebuffer');
  assert.deepEqual(await readImage(blips[0]), other);
  assert.deepEqual(await readImage(blips[1]), png);
});

test('표 매크로는 새 표를 넣거나 기존 표의 글·병합·크기를 유지하고 셀 꾸밈을 입힌다', async () => {
  const fixture = async (values, fill, merge) => {
    const zip = await JSZip.loadAsync(await OFFICE_BLANK.pptx());
    const cell = (value, attrs) => `<a:tc ${attrs}><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${value}</a:t></a:r></a:p></a:txBody><a:tcPr marL="24000"><a:solidFill><a:srgbClr val="${fill}"/></a:solidFill></a:tcPr></a:tc>`;
    const rows = values.map((row, i) => '<a:tr h="520000">' + row.map((v, j) => cell(v, merge && !i ? (j === 0 ? 'gridSpan="2"' : j === 1 ? 'hMerge="1"' : '') : '')).join('') + '</a:tr>').join('');
    const tbl = '<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="기관 표"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="720000" y="1900000"/><a:ext cx="4000000" cy="1100000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>' + values[0].map(() => '<a:gridCol w="1500000"/>').join('') + '</a:tblGrid>' + rows + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
    const path = 'ppt/slides/slide1.xml';
    zip.file(path, (await zip.file(path).async('string')).replace('</p:spTree>', tbl + '</p:spTree>'));
    return zip.generateAsync({ type: 'nodebuffer' });
  };
  const src = await fixture([['기관 제목', '구분'], ['예시 내용', '비고']], '13599B', false);
  const dst = await fixture([['심사 일정', '', '담당'], ['3월', '심사', '연구처'], ['4월', '보고', '기획처']], '647955', true);
  const [macro] = await resolvePptxMacros(src, [{ example: 1, name: '심사 표', slide: 0, elements: ['e_7'] }]);
  assert.equal(macro.tableLook, true);
  const inspect = async bytes => {
    const data = await (await JSZip.loadAsync(bytes)).file('ppt/slides/slide1.xml').async('string');
    return new DOMParser().parseFromString(data, 'application/xml');
  };
  const els = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
  const applied = await inspect(await insertPptxMacro(dst, src, macro, { slide: 0, el: 'e_7' }));
  assert.equal(els(applied, 'tbl').length, 1);
  assert.equal(els(applied, 'tr').length, 3);
  assert.equal(els(applied, 'tc').length, 9);
  assert.equal(els(applied, 'tc')[0].getAttribute('gridSpan'), '2');
  assert.equal(els(applied, 'tc')[1].getAttribute('hMerge'), '1');
  assert.deepEqual(els(applied, 't').map(n => n.textContent), els(await inspect(dst), 't').map(n => n.textContent));
  assert.deepEqual(els(applied, 'tcPr').map(n => els(n, 'srgbClr')[0]?.getAttribute('val')), Array(9).fill('13599B'));
  assert.equal(els(await inspect(await insertPptxMacro(dst, src, macro, { slide: 0 })), 'tbl').length, 2);
});
