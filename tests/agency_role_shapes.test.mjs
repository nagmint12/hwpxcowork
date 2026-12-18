// 기관 서식 학습 — 역할 표본·스타일 정의 문단의 놓임 꼴 갈림과 표 꼴이 담지 못하는 칸 안 개체(2026-12-12 사용자 지시 — 30쪽 공고문 실험 8 평가 뒤 1·2번).
//  ① engine/agency/role-shapes.js: 한 역할의 표본에 앞 공백 수가 다른 문단이 섞였는가 · 스타일의 정의 문단이 같은 글머리 문단들 가운데 소수 꼴인가
//     (실험 8 — ※ 주석: 표본에 '앞 공백 1칸·내어쓰기 27pt' 와 '앞 공백 5칸·내어쓰기 52pt' 를 섞고 소수 꼴로 스타일을 정의 → 쓴 문서의 ※ 19문단이 어긋남)
//  ② engine/agency/table-look.js lookLostObjects: 표 꼴로 담으면 빠지는 칸 안 개체(접수 절차표의 칸 안 화살표 도형)
// 글은 지어낸 것이다. 모델·서버를 띄우지 않는다(저장 길의 영수증은 tests/agency_skill_shape_notes.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatParagraphs } from '../engine/formatting.js';
import { paraPlacement, placementGroups, placementText, roleSampleSplits, styleMinorityShapes, roleShapeNotes } from '../engine/agency/role-shapes.js';
import { extractTableLook, lookLostObjects } from '../engine/agency/table-look.js';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const settle = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };

// p1~p2: 앞 공백 1칸·내어쓰기 14pt 주석(표 아래 꼴) · p3~p7: 앞 공백 5칸·내어쓰기 30pt 주석(항목 아래 꼴 — 다수) · p8~p9: 장 제목(글머리 '1.') · p10: 글
function noteDoc() {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, [
    ' ※ 표 아래 주석 하나', ' ※ 표 아래 주석 둘',
    '     ※ 항목 아래 주석 하나', '     ※ 항목 아래 주석 둘', '     ※ 항목 아래 주석 셋', '     ※ 항목 아래 주석 넷', '     ※ 항목 아래 주석 다섯',
    '1. 첫 장 제목', '2. 둘째 장 제목', '글머리 없는 본문 글',
  ]);
  settle(doc);
  formatParagraphs(doc, ['s0/p1', 's0/p2'], { paragraph: { indentPt: -14 } });
  formatParagraphs(doc, ['s0/p3', 's0/p4', 's0/p5', 's0/p6'], { paragraph: { indentPt: -30 } });
  formatParagraphs(doc, ['s0/p7'], { paragraph: { indentPt: -32 } });   // 손으로 맞춘 예시 — 조금 다른 값도 같은 꼴
  formatParagraphs(doc, ['s0/p8'], { paragraph: { indentPt: -18 } });   // 제목: 앞 공백은 같고 내어쓰기만 다름
  return doc;
}

test('놓임 꼴: 앞 공백 수·내어쓰기·글머리 — 조금 다른 내어쓰기는 한 묶음', () => {
  const doc = noteDoc();
  const a = paraPlacement(doc, 's0/p1');
  assert.deepEqual({ lead: a.lead, indent: a.indent, marker: a.marker, body: a.body }, { lead: 1, indent: -14, marker: '※', body: true });
  assert.equal(paraPlacement(doc, 's0/p0'), null, '빈 문단은 꼴이 없다');
  const groups = placementGroups(['s0/p1', 's0/p2', 's0/p3', 's0/p4', 's0/p5', 's0/p6', 's0/p7'].map((r) => paraPlacement(doc, r)));
  assert.deepEqual(groups.map((g) => [g.lead, g.indent, g.refs.length]), [[5, -30, 5], [1, -14, 2]]);
  assert.equal(placementText(groups[0]), '앞 공백 5칸·내어쓰기 30pt');
  assert.equal(placementText({ lead: 0, indent: 10, left: 12 }), '앞 공백 0칸·첫 줄 들여쓰기 10pt·왼쪽 여백 12pt');
  // 앞머리에 탭이 든 문단은 공백만 든 문단과 따로 묶는다
  const tabbed = [{ ref: 'a', lead: 1, tab: true, indent: -14, left: 0 }, { ref: 'b', lead: 1, indent: -14, left: 0 }];
  assert.deepEqual(placementGroups(tabbed).map((g) => [g.refs, placementText(g)]), [[['a'], '앞 공백 1칸(탭 포함)·내어쓰기 14pt'], [['b'], '앞 공백 1칸·내어쓰기 14pt']]);
});

test('역할 표본: 앞 공백 수가 갈린 역할만 알린다 — 주소와 꼴, 하는 법', () => {
  const doc = noteDoc(); const docOf = () => doc;
  const specs = [
    { name: '참고 주석', samples: [{ at: ['s0/p1', 's0/p2', 's0/p3'] }] },          // 두 꼴이 섞임
    { name: '들여쓴 주석', samples: [{ at: ['s0/p3', 's0/p4', 's0/p7'] }] },        // 한 꼴(내어쓰기 30·32pt)
    { name: '장 제목', samples: [{ at: ['s0/p8', 's0/p9'] }] },                     // 앞 공백 같고 내어쓰기만 다름 — 알리지 않는다
  ];
  const splits = roleSampleSplits(docOf, specs);
  assert.deepEqual(splits.map((x) => x.name), ['참고 주석']);
  assert.deepEqual(splits[0].groups.map((g) => g.refs), [['s0/p1', 's0/p2'], ['s0/p3']]);
  const [note] = roleShapeNotes(splits, []);
  assert.match(note, /^writing_roles 「참고 주석」 표본 3문단의 놓임 꼴이 2가지로 갈린다 — 앞 공백 1칸·내어쓰기 14pt 2문단\(s0\/p1 · s0\/p2\) \/ 앞 공백 5칸·내어쓰기 30pt 1문단\(s0\/p3\)\. /u);
  assert.match(note, /꼴마다 역할·스타일을 따로 두고\(styles 의 from 을 그 꼴 문단으로\), 한 꼴만 쓸 것이면 표본을 그 꼴 문단으로 고른다$/u);
  assert.deepEqual(roleSampleSplits(docOf, [{ name: '없는 문단', samples: [{ at: ['s0/p999'] }] }]), [], '읽지 못하는 주소는 조용히 건너뛴다');
});

test('스타일 정의 문단: 같은 글머리 문단들 가운데 소수 꼴이면 알린다 — 다수 꼴을 다른 스타일이 담았으면 조용', () => {
  const doc = noteDoc(); const docOf = () => doc;
  const minor = styleMinorityShapes(docOf, [{ name: '서식 참고 주석', from: 's0/p1' }, { name: '서식 장 제목', from: 's0/p8' }, { name: '서식 본문', from: 's0/p10' }]);
  assert.equal(minor.length, 1, JSON.stringify(minor));
  assert.deepEqual({ name: minor[0].name, marker: minor[0].marker, total: minor[0].total, mine: minor[0].mine.refs.length, top: minor[0].top.refs.length },
    { name: '서식 참고 주석', marker: '※', total: 7, mine: 2, top: 5 });
  const [note] = roleShapeNotes([], minor);
  assert.match(note, /^styles 「서식 참고 주석」\(from s0\/p1 — 앞 공백 1칸·내어쓰기 14pt\)은 예시에서 '※' 로 시작하는 같은 크기 본문 문단 7개 가운데 2개의 꼴이다 — 가장 많은 꼴은 앞 공백 5칸·내어쓰기 30pt\(5개 — s0\/p3 · s0\/p4 · s0\/p5 · s0\/p6 …\)\. /u);
  // 다수 꼴 문단을 from 으로 한 스타일이 함께 있으면(꼴마다 스타일을 따로 둔 학습) 알리지 않는다
  assert.deepEqual(styleMinorityShapes(docOf, [{ name: '표 아래 주석', from: 's0/p1' }, { name: '들여쓴 주석', from: 's0/p4' }]), []);
  // 다수 꼴로 정의한 스타일·글머리 없는 문단·칸 안 주소가 아닌 것은 조용
  assert.deepEqual(styleMinorityShapes(docOf, [{ name: '들여쓴 주석', from: 's0/p4' }, { name: '본문', from: 's0/p10' }, { name: '이상한 주소', from: 'x' }]), []);
});

test('표 꼴이 담지 못하는 칸 안 개체: 도형·묶음 개체는 센다 — 묶음 안의 것은 그 묶음 하나로', () => {
  const doc = blank();
  doc.insertTableAfter(0, 0, { rows: [['접수 전', '', '신청'], ['연구자', '', '책임자']], headerRows: 0 });
  settle(doc);
  const key = doc.tables().at(-1).key;
  assert.deepEqual(lookLostObjects(doc, key, 'fixed'), { total: 0, cells: [], names: [] });
  // 가운데 칸(r0c1)에 묶음 도형(화살표 — 안에 다각형 둘), 아래 칸(r1c1)에 사각형을 넣는다(XML — 한/글에서 여는 용도가 아니다)
  const sec = doc.sections[0];
  const cells = sec.paras.filter((p) => p.parent && p.ref.startsWith('s0/p1/n'));
  const put = (p, shape) => { const xml = sec.xml.slice(p.start, p.end).replace(/<hp:run\b([^>]*)\/>|<hp:run\b([^>]*)>/, (m, a, b) => `<hp:run${a ?? b}>${shape}${a != null ? '</hp:run>' : ''}`); return xml; };
  const arrow = '<hp:container id="1" zOrder="1" numberingType="PICTURE"><hp:polygon id="2"><hp:pt x="0" y="0"/></hp:polygon><hp:polygon id="3"><hp:pt x="1" y="1"/></hp:polygon></hp:container>';
  const box = '<hp:rect id="4" zOrder="2" numberingType="PICTURE"></hp:rect>';
  // 뒤 칸부터 바꿔야 앞 칸의 자리가 밀리지 않는다
  let xml = sec.xml;
  for (const [p, shape] of [[cells[4], box], [cells[1], arrow]]) xml = xml.slice(0, p.start) + put(p, shape) + xml.slice(p.end);
  sec.load(xml);
  const lost = lookLostObjects(doc, key, 'fixed');
  assert.equal(lost.total, 2);
  assert.deepEqual(lost.cells, [{ at: 'r0c1', count: 1 }, { at: 'r1c1', count: 1 }]);
  assert.deepEqual(lost.names.sort(), [['묶음 도형', 1], ['사각형', 1]].sort());
  assert.deepEqual(lookLostObjects(doc, key, 'grid').total, 2, '자료 표 꼴에서도 같다');
  // 꼴 뽑기 자체는 그대로 된다(개체를 싣지 않을 뿐) — 저장 길이 뼈대로 돌린다(server/agency-skill.js)
  assert.equal(extractTableLook(doc, key, { kind: 'fixed' }).kind, 'fixed');
});
