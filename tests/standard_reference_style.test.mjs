// node --test tests/standard_reference_style.test.mjs — 표준서식 참고문헌 스타일 '&참고문헌'(2026-12-10)
// 표준서식 v5 템플릿(skill/hwpx-standard-report/assets/표준서식_템플릿.hwpx)에 더한 참고문헌 항목 스타일을 새 문서 틀(server/templates/blank.hwpx)과
// 표준서식 스타일 들여오기(styles import:'standard')에도 같은 값으로 싣는다. APA 의 국문 진하게·영문 기울임은 스타일이 아니라 insert 의 runs 로 준다.
// 참고문헌 양식은 문서마다 다를 수 있어 서식 점검·검증기에는 넣지 않는다(사용자 결정) — 이 시험도 스타일이 있고 쓸 수 있는지만 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, root, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { receiptPids, assertSaved, proposalsOf } from './helpers/feat3-tbl-util.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { editPageLayout, standardStyleNames } from '../engine/page-layout.js';
import { buildBlankTemplate } from '../scripts/build-blank-template.mjs';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const SKILL_TEMPLATE = path.join(root, 'skill', 'hwpx-standard-report', 'assets', '표준서식_템플릿.hwpx');
const NAME = '&참고문헌';
const open = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const styleNamed = (doc, name) => doc.formattingCatalog().styles.find((s) => s.name === name);

/** 스타일의 값(번호와 무관한 것만): 정렬·줄 간격·내어쓰기·문단 아래·글꼴·크기·영문 이름·다음 스타일 */
function referenceLook(doc) {
  const h = doc.header.xml;
  const tag = h.match(/<hh:style [^>]*name="&amp;참고문헌"[^>]*\/>/)?.[0];
  assert.ok(tag, '&참고문헌 스타일이 있다');
  const at = (k) => tag.match(new RegExp(`\\b${k}="([^"]*)"`))[1];
  const para = h.match(new RegExp(`<hh:paraPr id="${at('paraPrIDRef')}"[ >][\\s\\S]*?</hh:paraPr>`))[0];
  const kase = para.match(/<hp:case[\s\S]*?<\/hp:case>/)[0];
  const char = h.match(new RegExp(`<hh:charPr id="${at('charPrIDRef')}"[ >][\\s\\S]*?</hh:charPr>`))[0];
  const fontId = char.match(/<hh:fontRef hangul="(\d+)"/)[1];
  const hangulFaces = h.match(/<hh:fontface lang="HANGUL"[\s\S]*?<\/hh:fontface>/)[0];
  const v = (k) => Number(kase.match(new RegExp(`<hc:${k} value="(-?\\d+)"`))[1]);
  return {
    engName: at('engName'), nextIsSelf: at('nextStyleIDRef') === at('id'),
    align: para.match(/horizontal="(\w+)"/)[1], lineSpacing: Number(kase.match(/<hh:lineSpacing type="PERCENT" value="(\d+)"/)[1]),
    left: v('left'), intent: v('intent'), prev: v('prev'), next: v('next'),
    font: hangulFaces.match(new RegExp(`<hh:font id="${fontId}" face="([^"]*)"`))[1], height: Number(char.match(/height="(\d+)"/)[1]),
    bold: /<hh:bold\/>/.test(char), italic: /<hh:italic\/>/.test(char),
  };
}
const V5_LOOK = { engName: 'Reference', nextIsSelf: true, align: 'LEFT', lineSpacing: 160, left: 0, intent: -2000, prev: 0, next: 200,
  font: 'KoPubWorld바탕체 Light', height: 1000, bold: false, italic: false };

test('새 문서 틀에 &참고문헌 — 표준서식 템플릿과 같은 값, 생성 스크립트와 파일이 같다', async () => {
  const bytes = fs.readFileSync(BLANK); const doc = open(bytes);
  assert.deepEqual(referenceLook(doc), V5_LOOK);
  // 생성 스크립트(scripts/build-blank-template.mjs)로 다시 만들면 항목 내용이 같다(파일만 고치고 스크립트를 빠뜨리지 않게)
  const [a, b] = await Promise.all([JSZip.loadAsync(bytes), JSZip.loadAsync(await buildBlankTemplate())]);
  assert.deepEqual(Object.keys(b.files), Object.keys(a.files));
  for (const name of Object.keys(a.files)) if (!a.files[name].dir) assert.equal(await b.file(name).async('string'), await a.file(name).async('string'), name);
  // 본문 빈 문단은 바탕글 그대로(참고문헌 스타일은 맨 끝 번호에 더했다)
  const first = doc.inspectFormatting('s0/p0'); const names = new Map(doc.formattingCatalog().styles.map((s) => [s.id, s.name]));
  assert.equal(names.get(first.styleId), '바탕글');
  assert.ok(Number(styleNamed(doc, NAME).id) > Number(styleNamed(doc, '차례2').id));
});

test('styles import:\'standard\' 가 &참고문헌 도 들여온다', () => {
  const plain = open(fs.readFileSync(fixture('tool_memo_tracked.hwpx')));
  assert.ok(standardStyleNames(plain).some((s) => s.name === NAME));
  assert.ok(!styleNamed(plain, NAME));
  editPageLayout(plain, [{ op: 'styles', import: 'standard' }]);
  assert.deepEqual(referenceLook(plain), V5_LOOK);
});

test('표준서식 템플릿(skill)에 &참고문헌 과 예시 장(국문 진하게·영문 기울임)', { skip: !fs.existsSync(SKILL_TEMPLATE) && '공개 사본에는 skill 템플릿이 없다' }, () => {
  const doc = open(fs.readFileSync(SKILL_TEMPLATE));
  assert.deepEqual(referenceLook(doc), V5_LOOK);
  const style = styleNamed(doc, NAME);
  const entries = doc.paragraphs({ view: 'final' }).filter((p) => doc.inspectFormatting(p.ref).styleId === style.id);
  assert.equal(entries.length, 4);
  const marked = entries.map((p) => doc.inspectFormatting(p.ref).runs.filter((r) => r.char.bold || r.char.italic)
    .map((r) => `${r.char.bold ? 'b' : 'i'}:${[...p.text].slice(r.start, r.end).join('')}`));
  assert.deepEqual(marked, [['b:교육학연구, 54'], ['b:R을 이용한 메타분석'], ['i:Publication manual of the American Psychological Association'], ['i:Early Childhood Education Journal, 51']]);
});

test('새 문서에 참고문헌 쓰기: read 스타일 안내 → insert style·runs(진하게·기울임) → 저장', { timeout: 30000 }, async () => {
  const srv = await startServer(); let mcp;
  try {
    mcp = await connectV3(srv, 'a', { agent: 'reference-style-test' });
    const api = srv.api('a');
    const made = await mcp.call('create_document', { title: '참고문헌 시험', space: 'private' });
    const doc_id = made.id;
    const styles = JSON.stringify(await mcp.read(doc_id, { view: 'styles' }));
    assert.ok(styles.includes('&참고문헌 = 참고문헌 항목'), '스타일 보기의 표준서식 스타일 쓰임에 참고문헌');
    assert.ok(styles.includes('표준서식 스타일이 모두 있다'), '새 문서에는 &참고문헌 도 들어 있다');
    const guide = JSON.stringify(await mcp.read(doc_id, { view: 'guide', id: 'standard' }));
    assert.ok(guide.includes('&참고문헌') && guide.includes('APA'), '표준서식 지침에 참고문헌');
    const ko = [{ text: '권대훈(2016). 통제소재, 미래시간조망, 그릿(Grit)과 지연의 관계 분석. ' }, { text: '교육학연구, 54', char: { bold: true } }, { text: '(4), 21-43.' }];
    const en = [{ text: 'Kaspar, K. L., & Massey, S. L. (2023). Implementing social-emotional learning in the elementary classroom. ' }, { text: 'Early Childhood Education Journal, 51', char: { italic: true } }, { text: '(4), 641-650.' }];
    const rc = assertSaved(await mcp.edit(doc_id, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '참고문헌', style: '&본문 1.' }, { runs: ko, style: NAME }, { runs: en, style: NAME }] }]));
    for (const p of await proposalsOf(api, doc_id, receiptPids(rc))) if (p.status !== 'applied') await api(`/api/docs/${doc_id}/proposals/${p.pid}/apply`, { method: 'POST' });
    const saved = await HwpxDoc.load(await api(`/api/docs/${doc_id}/file?kind=working`));
    const names = new Map(saved.formattingCatalog().styles.map((s) => [s.id, s.name]));
    for (const [runs, want] of [[ko, 'b'], [en, 'i']]) {
      const text = runs.map((r) => r.text).join('');
      const para = saved.paragraphs({ nested: false }).find((p) => p.text === text);
      assert.ok(para, `저장된 항목: ${text.slice(0, 20)}`);
      const f = saved.inspectFormatting(para.ref);
      assert.equal(names.get(f.styleId), NAME);
      const marked = f.runs.filter((r) => r.char.bold || r.char.italic).map((r) => `${r.char.bold ? 'b' : 'i'}:${[...text].slice(r.start, r.end).join('')}`);
      assert.deepEqual(marked, [`${want}:${runs[1].text}`]);
    }
  } finally { await mcp?.close(); await srv.stop(); }
});
