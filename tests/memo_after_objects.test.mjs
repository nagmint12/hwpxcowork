// node --test tests/memo_after_objects.test.mjs — 개체만 든 문단의 메모 자리(2026-12-10 §5.6 안 2, engine/memo-anchor.js).
//  - 표 둘을 품은 문단(표지·양식 — tests/helpers/two-table-host.mjs)에 메모를 달아도 칸 문단 주소(/n)가 밀리지 않는다
//  - [2026-12-12] 마지막 개체가 표면 메모는 그 표의 마지막 칸 마지막 문단 끝(예전 기대 = 표 바로 뒤). 바꾼 근거 — 한/글 2022 실측
//    (artifacts/golden-mss-20261212/exp): 줄을 꽉 채운 글자처럼 취급 표·떠 있는 표 뒤의 메모는 한/글이 한 줄(19.5~24pt)을 더해 쪽이 늘었고,
//    마지막 칸 끝은 네 표 모두 줄 자리가 그대로였다. 칸 안 문단이 글 없이 표만 들었으면 한 겹 안으로
//  - 빈 hp:t 바로 뒤에 글 없는 메모를 두지 않는다(한/글이 열다가 멈춘 꼴 — CLAUDE.md), 개체 바로 뒤 빈 hp:t 는 메모 시작으로 바꾼다
//  - 두 번째 메모는 첫 메모 뒤, addMemos 는 addMemo 를 차례로 부른 것과 같은 자리, 지우면 칸 주소 그대로
//  - 글 있는 문단은 예전처럼 글을 감싼다 · 변경 추적으로 넣은 개체가 마지막이면 예전 빈 문단 길
import test from 'node:test';
import assert from 'node:assert/strict';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { twoTableHostBytes } from './helpers/two-table-host.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';

const open = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const kids = (doc, ref = 's0/p0') => doc.resolve(ref).p.children.map((c) => (c.container === 'hp:fieldBegin' ? '(메모)' : '') + Section.text(c, 'final'));
const at = (list, text) => list.findIndex((s) => s === text);
/** 문단 XML 에서 run 직속 차례(표·그림·메모 안은 건너뜀) — 'tbl t/ fieldBegin fieldEnd' 꼴 */
function order(doc, ref = 's0/p0') {
  const { sec, p } = doc.resolve(ref); const xml = sec.xml.slice(p.start, p.end);
  const out = []; let depth = 0; const re = /<(\/?)hp:(t|tbl|fieldBegin|fieldEnd|pic|rect|container)\b[^>]*?(\/?)>/g; let m;
  while ((m = re.exec(xml))) {
    const [, close, name, self] = m;
    if (name === 't' || name === 'fieldEnd') { if (!close && !depth) out.push(name === 't' && self ? 't/' : name); continue; }
    if (!close) { if (!depth) out.push(name); if (!self) depth++; } else depth--;
  }
  return out.join(' ');
}
/** 빈 hp:t 바로 뒤에 메모 시작이 오는 곳 수(한/글이 열다가 멈춘 꼴) */
const emptyTBeforeMemo = (doc) => doc.sections.reduce((n, s) => n + (s.xml.match(/<hp:t(?:\s[^>]*)?(?:\/>|><\/hp:t>)<hp:ctrl><hp:fieldBegin\b[^>]*type="MEMO"/g) || []).length, 0);
const reload = (doc) => HwpxDoc.load(doc.save());
/** 본문 문단 ref 아래 칸·글상자 문단 주소와 글(메모 문단은 셈에 없다) */
const nested = (doc, ref = 's0/p0') => doc.paragraphs({ nested: true }).filter((p) => p.ref.startsWith(ref + '/')).map((p) => p.ref + '=' + p.text);

test('표 둘 품은 문단: 메모는 마지막 표의 마지막 칸 끝 — 칸 주소가 밀리지 않는다 · 다시 열어도 같다 · 지우면 그대로', async () => {
  const doc = open(twoTableHostBytes());
  const before = kids(doc); const cells = nested(doc);
  const step4 = at(before, '4단계'); const title = before.findIndex((s) => s.includes('주간 업무 보고'));
  assert.ok(step4 > title && title >= 0, '둘째 표의 칸 문단');
  const lastCell = cells.at(-1).split('=')[0], lastText = cells.at(-1).slice(lastCell.length + 1);
  const id = doc.addMemo('s0/p0', { start: 0, end: 0, author: '시험', text: '작업 기록' });
  assert.deepEqual(kids(doc), before, '본문 문단 바로 아래 칸 문단 그대로(메모 문단은 마지막 칸 문단 아래)');
  assert.deepEqual(nested(doc), cells, '칸 문단 주소·글 모두 그대로');
  assert.equal(at(kids(doc), '4단계'), step4, '둘째 표 칸 번호 그대로');
  assert.match(order(doc), /tbl t\/ tbl$/, '표 뒤(같은 문단)에는 메모가 없다');
  assert.deepEqual(kids(doc, lastCell), ['(메모)작업 기록'], '마지막 칸 문단의 메모');
  assert.match(order(doc, lastCell), /fieldBegin fieldEnd$/, '마지막 칸 문단 끝');
  assert.equal(emptyTBeforeMemo(doc), 0);
  const m = doc.memos().find((x) => x.id === id);
  assert.deepEqual([m.ref, m.start, m.end], [lastCell, lastText.length, lastText.length]);

  // 두 번째 메모는 첫 메모 뒤(먼저 단 메모가 앞)
  const id2 = doc.addMemo('s0/p0', { author: '시험', text: '둘째 메모' });
  assert.deepEqual(kids(doc, lastCell), ['(메모)작업 기록', '(메모)둘째 메모']);
  assert.deepEqual(doc.memos().map((x) => x.id), [id, id2]);
  assert.deepEqual(nested(doc), cells);

  const again = await reload(doc);
  assert.deepEqual(nested(again), cells, '저장·다시 열기 뒤에도 같은 칸 번호');
  assert.deepEqual(again.memos().map((x) => [x.id, x.ref]), [[id, lastCell], [id2, lastCell]]);
  again.deleteMemo(id); again.deleteMemo(id2);
  assert.deepEqual(kids(again), before, '메모를 지우면 원래 칸 문단');
  assert.deepEqual(kids(again, lastCell), []);
});

test('마지막 칸 문단이 글 없이 표만 들었으면 한 겹 안 표의 마지막 칸 끝', () => {
  const doc = open(twoTableHostBytes());
  const lastCell = nested(doc).at(-1).split('=')[0];
  const { sec, p } = doc.resolve('s0/p0');
  const first = p.anchors.find((a) => a.name === 'hp:tbl');
  const cellP = doc.resolve(lastCell).p;
  const open0 = sec.xml.slice(cellP.start, sec.xml.indexOf('>', cellP.start) + 1);
  sec.load(sec.xml.slice(0, cellP.start) + open0 + `<hp:run charPrIDRef="0">${sec.xml.slice(first.start, first.end)}<hp:t/></hp:run></hp:p>` + sec.xml.slice(cellP.end));
  const cells = nested(doc);
  assert.equal(order(doc, lastCell), 'tbl t/', '칸 문단 = 안쪽 표 + 빈 hp:t');
  const id = doc.addMemo('s0/p0', { author: '시험', text: '안쪽' });
  assert.deepEqual(nested(doc), cells, '칸 문단 주소 그대로');
  assert.equal(order(doc, lastCell), 'tbl t/', '안쪽 표 뒤에도 메모가 없다');
  const m = doc.memos().find((x) => x.id === id);
  assert.equal(m.ref, cells.at(-1).split('=')[0], '안쪽 표의 마지막 칸 문단');
  assert.equal(emptyTBeforeMemo(doc), 0);
});

test('한/글 꼴 표 문단(표 뒤 빈 hp:t): 표 뒤는 그대로 두고 마지막 칸 끝에 — 빈 hp:t 바로 뒤 글 없는 메모는 만들지 않는다', () => {
  const doc = open(makeAgency('A').bytes);
  assert.equal(order(doc, 's0/p1'), 'tbl t/');
  const before = kids(doc, 's0/p1'); const cells = nested(doc, 's0/p1');
  const lastCell = cells.at(-1).split('=')[0];
  doc.addMemo('s0/p1', { author: '시험', text: '표 메모' });
  assert.equal(order(doc, 's0/p1'), 'tbl t/', '표 뒤 빈 hp:t 그대로');
  assert.deepEqual(kids(doc, 's0/p1'), before);
  assert.deepEqual(nested(doc, 's0/p1'), cells);
  assert.deepEqual(kids(doc, lastCell), ['(메모)표 메모']);
  assert.equal(emptyTBeforeMemo(doc), 0);
});

test('addMemos 는 addMemo 를 차례로 부른 것과 같은 자리 · 글 있는 문단은 글을 감싼다', () => {
  const one = open(twoTableHostBytes()); const many = open(twoTableHostBytes());
  one.addMemo('s0/p0', { author: '시험', text: '가' }); one.addMemo('s0/p0', { author: '시험', text: '나' });
  many.addMemos([{ ref: 's0/p0', author: '시험', text: '가' }, { ref: 's0/p0', author: '시험', text: '나' }]);
  assert.equal(order(many), order(one));
  assert.deepEqual(kids(many), kids(one));

  // 글 있는 문단: 메모 시작은 첫 글자 앞(예전대로 — 글이 표 앞이면 메모 문단도 표 칸 앞)
  const doc = open(makeAgency('A').bytes);
  const ref = doc.paragraphs().find((p) => p.text.length > 3 && !p.ref.includes('/n')).ref;
  doc.addMemo(ref, { author: '시험', text: '글 메모' });
  const m = doc.memos().at(-1);
  assert.equal(m.ref, ref); assert.ok(m.end > m.start, '붙은 글을 감싼다');
});

test('변경 추적으로 넣은 표가 마지막 개체면 예전 빈 문단 길(거절하면 개체째 빠지는 범위에 메모가 들지 않게)', () => {
  const doc = open(twoTableHostBytes());
  const { sec, p } = doc.resolve('s0/p0');
  const last = p.anchors.filter((a) => Section.isObject(a)).at(-1);
  const id = doc.header.addChange('Insert', doc.header.ensureAuthor('시험'), new Date(Date.UTC(2026, 11, 10)));
  sec.load(sec.xml.slice(0, last.start) + `<hp:t><hp:insertBegin Id="${id}" TcId="${id}"/></hp:t>` + sec.xml.slice(last.start, last.end)
    + `<hp:t><hp:insertEnd Id="${id}" TcId="${id}" paraend="0"/></hp:t>` + sec.xml.slice(last.end));
  assert.ok(doc.resolve('s0/p0').p.anchors.filter((a) => Section.isObject(a)).at(-1).ins, '넣음 추적 표');
  doc.addMemo('s0/p0', { author: '시험', text: '추적 문단 메모' });
  // 예전 길은 마지막 run 의 마지막 hp:t(넣음 끝 표식이 든 hp:t) 뒤 — 메모는 추적 범위 밖에 놓인다
  const x = doc.resolve('s0/p0'); const xml = x.sec.xml.slice(x.p.start, x.p.end);
  assert.ok(xml.lastIndexOf('<hp:insertEnd') < xml.lastIndexOf('type="MEMO"'), `넣음 끝 표식 뒤: ${order(doc)}`);
  assert.equal(emptyTBeforeMemo(doc), 0);
});
