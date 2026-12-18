// 긴 문서 반영 흉내 빠르게(2026-12-11 — 30쪽 공고문을 한 호출로 쓴 dry_run 반영 흉내가 72초라 검사·쪽 그림이 시간 한도로 멈췄다).
//  ① engine/header.js addItem 의 같은 내용 색인: 예전 셈(항목마다 머리 전체 훑기)과 번호·머리 글이 같다 — 종류가 섞인 차례·같은 내용·밖에서 머리를 고친 뒤도
//  ② engine/doc.js memoById: memos().find(m => m.id === id) 와 같다(없는 id·숫자 id 포함)
//  ③ engine/formatting.js formatRange·formatParagraphs: 스타일 찾기를 스타일 목록으로(같은 스타일·같은 오류)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Header } from '../engine/header.js';
import { scan, attr } from '../engine/xmlscan.js';
import { formatRange, inspectFormatting } from '../engine/formatting.js';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));

/** 예전 addItem(색인 없이 — 2026-12-10 판을 그대로 옮김): 같은 내용이면 그 번호, 아니면 가장 큰 번호 + 1 로 목록 끝에 */
function oldAddItem(h, listTag, tag, xml) {
  const norm = (s) => s.replace(new RegExp(`^(<hh:${tag}\\b[^>]*?\\bid=)["']\\d+["']`), '$1""');
  const want = norm(xml);
  const ids = scan(h.xml).filter(t => t.name === `hh:${tag}` && (t.type === 'open' || t.type === 'selfclose')).map(t => Number(attr(h.xml, t, 'id')));
  for (const id of ids) { const b = h.block(tag, id); if (b && norm(b) === want) return String(id); }
  const id = ids.length ? Math.max(...ids) + 1 : (['borderFill', 'numbering', 'bullet'].includes(tag) ? 1 : 0);
  const el = xml.replace(new RegExp(`^(<hh:${tag}\\b[^>]*?\\bid=)["']\\d+["']`), `$1"${id}"`);
  const close = `</hh:${listTag}>`;
  h.xml = h.xml.replace(close, () => el + close);
  const n = (h.xml.match(new RegExp(`<hh:${tag}\\b`, 'g')) || []).length;
  h.xml = h.xml.replace(new RegExp(`(<hh:${listTag}\\b[^>]*?\\bitemCnt=")\\d+(")`), `$1${n}$2`);
  return String(id);
}

const block = (h, tag, id) => h.block(tag, id);

test('① addItem 색인 = 예전 셈: 종류가 섞인 차례·같은 내용·밖에서 고친 머리', () => {
  const doc = loadDoc(blankBytes());
  const a = new Header(doc.header.xml); const b = new Header(doc.header.xml);
  const char0 = block(a, 'charPr', 0); const para0 = block(a, 'paraPr', 0); const border1 = block(a, 'borderFill', 1);
  assert.ok(char0 && para0 && border1, '시험 자료: 빈 문서 틀에 글자·문단 모양·테두리가 있다');
  const variant = (x, i) => x.replace(/(<hh:\w+\b[^>]*?\bid=)"\d+"/, '$1"0"').replace(/height="\d+"/, `height="${1000 + i * 100}"`).replace(/<hh:paraPr\b/, (m) => m);
  const steps = [];
  for (let i = 0; i < 12; i++) {
    steps.push(['charProperties', 'charPr', variant(char0, i % 5)]);          // 같은 내용이 되풀이된다(i % 5)
    steps.push(['paraProperties', 'paraPr', para0.replace(/(<hh:paraPr\b[^>]*?\bid=)"\d+"/, '$1"0"').replace(/<hh:align\b[^>]*horizontal="\w+"/, (m) => m.replace(/horizontal="\w+"/, `horizontal="${['LEFT', 'RIGHT', 'CENTER'][i % 3]}"`))]);
    steps.push(['borderFills', 'borderFill', border1.replace(/(<hh:borderFill\b[^>]*?\bid=)"\d+"/, '$1"0"').replace(/threeD="\d"/, `threeD="${i % 2}"`)]);
  }
  steps.push(['charProperties', 'charPr', char0.replace(/(<hh:charPr\b[^>]*?\bid=)"\d+"/, '$1"7"')]);   // 이미 있는 내용(번호만 다름) → 있는 번호
  steps.forEach(([list, tag, xml], i) => {
    assert.equal(a.addItem(list, tag, xml), oldAddItem(b, list, tag, xml), `${i}번째 ${tag} 번호`);
    assert.equal(a.xml, b.xml, `${i}번째 뒤 머리 글`);
    if (i === 20) {
      // 밖에서 머리를 고친다(서식 들이기의 스타일 자리 바꾸기·되돌리기와 같은 꼴) — 색인이 낡은 채 쓰이지 않아야 한다
      const extra = char0.replace(/(<hh:charPr\b[^>]*?\bid=)"\d+"/, '$1"999"').replace(/height="\d+"/, 'height="4321"');
      a.xml = a.xml.replace('</hh:charProperties>', () => extra + '</hh:charProperties>'); b.xml = a.xml;
      const same = extra.replace(/id="999"/, 'id="0"');
      assert.equal(a.addItem('charProperties', 'charPr', same), '999', '밖에서 더한 항목도 찾는다');
      assert.equal(oldAddItem(b, 'charProperties', 'charPr', same), '999');
    }
  });
  assert.ok(steps.length > 30);
});

test('② memoById = memos().find', () => {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'tool_memo_tracked.hwpx')));
  const all = doc.memos();
  assert.ok(all.length >= 1, '시험 자료에 메모가 있다');
  for (const m of all) assert.deepEqual(doc.memoById(m.id), all.find((x) => x.id === m.id));
  assert.equal(doc.memoById('없는 메모'), null);
  assert.equal(doc.memoById(null), null);
  if (/^\d+$/.test(all[0].id)) assert.equal(doc.memoById(Number(all[0].id)), all.find((x) => x.id === Number(all[0].id)) || null, '숫자 id 는 예전처럼 맞지 않는다');
});

test('③ formatRange 의 스타일 찾기: 같은 스타일·없는 스타일 오류', () => {
  const doc = loadDoc(blankBytes());
  const styles = doc.formattingCatalog().styles;
  const target = styles.find((s) => s.type === 'PARA' && s.id !== '0');
  const ref = 's0/p0';
  const out = formatRange(doc, ref, { start: 0, end: inspectFormatting(doc, ref).length, styleId: target.id });
  assert.equal(out.after.styleId, target.id);
  assert.throws(() => formatRange(doc, ref, { start: 0, end: out.after.length, styleId: '99999' }), (e) => e.code === 'NO_FORMAT' && /스타일 99999/.test(e.message));
});
