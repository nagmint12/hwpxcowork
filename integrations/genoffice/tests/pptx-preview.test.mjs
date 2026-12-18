// [hwpx-cowork 2026-12-16 사용자 지시 'PPT 쪽 그림 미리보기 설계해서 구현해줘'] 시험:
//   ① 장 범위 읽기 ② 그리기(모아 보기·자세히 보기·없는 장·한 호출 크기 넘침 → 남은 장 다시 부르기 꼴) ③ /mcp/pptx read(view='preview') — 문서·dry_run 사본·skill 묶음 첨부
// 그리기 묶음(electron-host/dist/slide-render.cjs)이 없으면 ②③ 은 건너뛴다(= 미검증). 시험용 빌드: build.mjs slide-render --out <폴더> + HWPX_GENOFFICE_SLIDE_RENDER=<폴더>/slide-render.cjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OFFICE_BLANK } from '../../../server/office.js';
import { parseSlideSpec, pptxPreview, pptxPreviewAvailable, slideRenderPath, _stopPptxPreviewWorker } from '../../../server/pptx-preview.js';
import { startServer } from '../../../tests/helpers/server.mjs';
import { GenofficeMcp } from '../runtime.mjs';

/** 합성 예시 4장(실문서 아님): 표지 · 차례 · 본문(표) · 끝 장 — pptx-agency-parity 시험의 예시와 같은 꼴(그 파일을 들이면 그 시험도 돈다) */
async function makeExample(dir) {
  const out = path.join(dir, 'example.pptx');
  const mcp = new GenofficeMcp({ cwd: dir, roots: [dir], home: path.join(dir, '.g') });
  const box = (slide, y, runs, cy = '1in') => ({ op: 'addElement', target: { slide }, kind: 'textbox', offset: { x: '1in', y, cx: '8in', cy }, paragraphs: [{ runs }] });
  try {
    await mcp.call('create_pptx', { out, force: true, ops: [
      box(0, '1in', [{ text: '지난 회차 사업 보고', bold: true, fontSize: 32, color: '#17446C' }]),
      { op: 'addBlankSlide', target: { slide: 0 } },
      box(1, '1in', [{ text: '차례', bold: true, fontSize: 28 }]),
      { op: 'addBlankSlide', target: { slide: 1 } },
      box(2, '0.5in', [{ text: '추진 결과', bold: true, fontSize: 28 }]),
      { op: 'addTable', target: { slide: 2 }, rows: 2, cols: 2, offset: { x: '1in', y: '3in', cx: '6in', cy: '1in' } },
      { op: 'addBlankSlide', target: { slide: 2 } },
      box(3, '2in', [{ text: '감사합니다', bold: true, fontSize: 40 }]),
    ] });
  } finally { await mcp.close(); }
  return fs.readFileSync(out);
}

const post = (body) => ({ method: 'POST', body });
const pngSize = (b64) => { const b = Buffer.from(b64, 'base64'); assert.equal(b.toString('latin1', 1, 4), 'PNG'); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length }; };
const skip = pptxPreviewAvailable() ? false : `PPT 쪽 그림 묶음 없음(${slideRenderPath()}) — 미검증`;

test('장 범위 읽기', () => {
  assert.deepEqual(parseSlideSpec(null), { all: true });
  assert.deepEqual(parseSlideSpec('all'), { all: true });
  assert.deepEqual(parseSlideSpec('3'), { slides: [3], from: null });
  assert.deepEqual(parseSlideSpec('1,3,5-6'), { slides: [1, 3, 5, 6], from: null });
  assert.deepEqual(parseSlideSpec('4-'), { slides: [], from: 4 });
  assert.match(parseSlideSpec('5-2').error, /장 범위/);
  assert.match(parseSlideSpec('changed').error, /장 번호/);
  assert.match(parseSlideSpec('0').error, /1부터/);
});

test('그리기 — 모아 보기·자세히 보기·없는 장·한 호출 크기', { skip }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-preview-'));
  t.after(async () => { await _stopPptxPreviewWorker(); fs.rmSync(tmp, { recursive: true, force: true }); });
  const example = await makeExample(tmp);   // 4장: 표지 · 차례 · 본문(표) · 끝 장
  const sheet = await pptxPreview(example);
  assert.equal(sheet.content.length, 2, '4장은 모아 보기 그림 한 장');
  assert.match(sheet.content[0].text, /모두 4장 · 이번에 4장\(1-4\) · 모아 보기/);
  const s = pngSize(sheet.content[1].data);
  assert.ok(s.w > 1000 && s.h > 150 && s.h < 400, JSON.stringify(s));
  const detail = await pptxPreview(example, { spec: '2-3', detail: true });
  assert.equal(detail.content.length, 3);
  for (const c of detail.content.slice(1)) assert.equal(pngSize(c.data).w, 960);
  // 글이 실제로 그려진다 — 글 있는 장은 빈 덱의 빈 장보다 훨씬 크다
  const blank = await pptxPreview(await OFFICE_BLANK.pptx(), { detail: true });
  const title = await pptxPreview(example, { spec: '1', detail: true });
  assert.ok(pngSize(title.content[1].data).bytes > pngSize(blank.content[1].data).bytes * 2, '표지 글이 그려진다');
  const miss = await pptxPreview(example, { spec: '3,9' });
  assert.match(miss.content[0].text, /없는 장: 9 \(모두 4장\)/);
  assert.equal(miss.content.length, 2);
  const open = await pptxPreview(example, { spec: '9-' });   // 장 수를 넘는 열린 범위도 까닭을 알린다
  assert.match(open.content[0].text, /없는 장: 9 \(모두 4장\)/);
  // 한 호출 크기를 넘으면 앞 장부터 담고 남은 장을 다시 부르기 꼴로
  const small = await pptxPreview(example, { detail: true, cfg: { preview: { callTokens: 800 } }, again: (r) => `read(view='preview', slides='${r}', detail=true)` });
  assert.equal(small.content.length, 2, '첫 장은 늘 담는다');
  assert.match(small.content[0].text, /남은 장 3장\(2-4\) — 한 호출 크기.*read\(view='preview', slides='2-4', detail=true\)/s);
  await assert.rejects(pptxPreview(example, { spec: '3-1' }), (e) => e.code === 'BAD_ARGS');
});

test('/mcp/pptx read(view=preview) — 문서 · dry_run 사본 · skill 묶음 첨부', { skip }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pptx-preview-mcp-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const example = await makeExample(tmp);
  const srv = await startServer({ config: { office: { enabled: true }, experiments: { agencySkill: true }, preview: { callTokens: 1000 } }, env: { HWPX_GENOFFICE_SLIDE_RENDER: slideRenderPath() } });
  t.after(() => srv.stop());
  const api = srv.api('a'), auth = { Authorization: 'Bearer ' + srv.tokens.a };
  const upload = async (name, bytes) => (await fetch(srv.base + '/api/office', { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) }, body: bytes })).json();
  const src = await upload('예시.pptx', example);
  const saved = await api('/api/office/' + src.id + '/agency-learn', post({ definition: { op: 'skill_save', name: '미리보기 시험 서식' } }));
  const dest = await upload('새 발표.pptx', await OFFICE_BLANK.pptx());
  const r = await api('/api/office/' + dest.id + '/requests', post({ text: '「미리보기 시험 서식」으로', skills: [saved.skill.id] }));
  const mcp = new Client({ name: 'pptx-preview', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + '/mcp/pptx?agent=Codex'), { requestInit: { headers: { ...auth, 'X-Hwpx-Agent-Session': 'pptx-preview' } } });
  await mcp.connect(transport); t.after(async () => { await transport.terminateSession().catch(() => {}); await mcp.close(); });
  const read = (args) => mcp.callTool({ name: 'read', arguments: args });
  const ok = (x) => { assert.ok(!x.isError, x.content.map((c) => c.text || '').join('\n')); return x; };

  const tools = (await mcp.listTools()).tools;
  const readDef = tools.find((x) => x.name === 'read');
  assert.ok(readDef.inputSchema.properties.view.enum.includes('preview'));
  assert.ok(readDef.inputSchema.properties.slides && readDef.inputSchema.properties.detail);
  assert.match(readDef.description, /view='preview' = 슬라이드 그림/);

  const task = JSON.parse(ok(await mcp.callTool({ name: 'task', arguments: { doc_id: dest.id, request_id: r.rid } })).content[0].text);
  const doc = ok(await read({ doc_id: dest.id, view: 'preview', detail: true }));
  assert.match(doc.content[0].text, /PPT 쪽 그림 — 문서 · 모두 1장/);
  assert.equal(doc.content[1].type, 'image');
  const docBytes = pngSize(doc.content[1].data).bytes;

  const dry = ok(await mcp.callTool({ name: 'edit', arguments: { doc_id: dest.id, request_id: r.rid, expected_attempt: task.attempt, dry_run: true, ops: [
    { op: 'addElement', target: { slide: 0 }, kind: 'textbox', offset: { x: '1in', y: '1in', cx: '8in', cy: '2in' }, paragraphs: [{ runs: [{ text: '미리보기로 보는 dry_run 글', fontSize: 40, bold: true }] }] },
  ] } }));
  const drId = JSON.parse(dry.content[0].text).dry_run_id || /dr[0-9a-f]{6,16}/.exec(JSON.stringify(dry))?.[0];
  assert.ok(drId, JSON.stringify(dry).slice(0, 400));
  assert.match(JSON.stringify(dry), /반영한 모습은 read\(view='preview', id='dr/);
  const dryView = ok(await read({ doc_id: dest.id, view: 'preview', id: drId, detail: true }));
  assert.match(dryView.content[0].text, new RegExp(`dry_run 사본 ${drId}`));
  assert.ok(pngSize(dryView.content[1].data).bytes > docBytes, 'dry_run 의 글이 사본 그림에 보인다');
  // 문서는 그대로(dry_run)
  assert.equal(pngSize(ok(await read({ doc_id: dest.id, view: 'preview', detail: true })).content[1].data).bytes, docBytes);

  const skillAid = ((await api('/api/office/' + dest.id)).attachments || []).find((x) => /\.skill$/i.test(x.name || ''))?.aid;
  assert.ok(skillAid);
  const att = ok(await read({ doc_id: dest.id, view: 'preview', attachment: skillAid, slides: '1-2' }));
  assert.match(att.content[0].text, new RegExp(`첨부 ${skillAid}\\(.*\\) 안 pptx/example-1\\.pptx · 모두 4장 · 이번에 2장\\(1-2\\)`));
  assert.doesNotMatch(att.content[0].text, /[A-Z]:\\|[\\/]tmp[\\/]/);
  // 한 호출 크기를 넘으면 남은 장 다시 부르기 꼴에 resource 도 실린다(다른 예시를 보다 넘쳤을 때 example-1 로 바뀌지 않게)
  const more = ok(await read({ doc_id: dest.id, view: 'preview', attachment: skillAid, resource: 'pptx/example-1.pptx', slides: '1-4', detail: true }));
  assert.match(more.content[0].text, /남은 장 \d장\(\d-4\).*"resource":"pptx\/example-1\.pptx"/s);
  const bad = await read({ doc_id: dest.id, view: 'preview', slides: '2-1' });
  assert.ok(bad.isError && /장 범위/.test(bad.content[0].text));
  const both = await read({ doc_id: dest.id, view: 'preview', id: drId, attachment: skillAid });
  assert.ok(both.isError && /함께 쓰지 않는다/.test(both.content[0].text));
});
