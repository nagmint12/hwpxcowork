// 기관 서식 — 역할이 놓이는 구역(2026-12-11 30쪽 공고문 실험 r07: 예시는 첨부(RFP) 구역의 내용을 표 칸에 두는데,
// 쓰는 AI 가 본문 장의 역할(○ 15pt 항목·참고 주석 등) 문단 60개를 그 구역 본문에 썼다 — 서식 점검이 세지 못했다).
// 예시에서 정의 문단의 줄 꼴이 한 구역에만 있는 역할을 다른 구역에 쓰면 format 갈래 role_section(막지 않는다)
// — 문서는 튜토리얼 연습 보고서(가상 문서, 표지 구역 + 본문 구역)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { styleDefinitions, formatParagraphs } from '../engine/formatting.js';
import { formatCheck, exampleRoleSections } from '../server/format-check.js';
import { root } from './helpers/server.mjs';

const PRACTICE = fs.readFileSync(path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx'));
const styles = [{ name: '&본문 1.', from: 's1/p3' }, { name: '차례제목', from: 's0/p5' }, { name: '바탕글', from: 's0/p1' }];
const roles = new Set(styles.map((s) => s.name));
const kinds = (out, kind) => (out.items || out).filter((x) => x.kind === kind);

test('예시의 역할 구역: 정의 문단의 꼴이 한 구역에만 있는 역할만 담는다', async () => {
  const rs = exampleRoleSections(await HwpxDoc.load(PRACTICE), styles);
  assert.equal(rs.sections, 2);
  assert.deepEqual([...rs.only], [['&본문 1.', 1]]);
  // 차례제목(s0/p5)의 꼴은 본문 구역 제목(s1/p0)과 같다 — 여러 구역의 꼴은 담지 않는다. 바탕글(문서의 첫 스타일)도 담지 않는다
  // 예시 1이 아닌 역할·칸 안 주소·빈 문단은 세지 않는다
  const more = exampleRoleSections(await HwpxDoc.load(PRACTICE), [{ name: 'a', from: 's1/p3', example: 2 }, { name: 'b', from: 's1/p16/n0' }]);
  assert.equal(more, null);
});

test('다른 구역에 쓴 역할 문단은 role_section 으로 센다 — 주소·까닭·그 구역의 역할', async () => {
  const rs = exampleRoleSections(await HwpxDoc.load(PRACTICE), styles);
  const same = await HwpxDoc.load(PRACTICE);
  assert.deepEqual(kinds(formatCheck(same, { roles, roleSections: rs, skill: '시험 서식' }), 'role_section'), [], '예시 그대로면 없다');
  const d = await HwpxDoc.load(PRACTICE);
  const id = styleDefinitions(d).find((s) => s.name === '&본문 1.').id;
  formatParagraphs(d, ['s0/p1'], { styleId: id });
  const got = kinds(formatCheck(d, { roles, roleSections: rs, skill: '시험 서식' }), 'role_section');
  assert.equal(got.length, 1);
  assert.deepEqual(got[0].refs, ['s0/p1']);
  assert.match(got[0].text, /^「&본문 1\.」 문단 1개가 구역 1에 있다 — 서식 「시험 서식」의 예시는 이 역할을 구역 2에만 쓴다 — s0\/p1$/u);
  // 그 구역에 가를 역할이 없으면 역할 목록 없이 고치는 길만
  assert.match(got[0].fix, /^format \{at:\[주소…\], style:'역할 이름'\} — 예시의 그 구역이 같은 내용을 표 칸에 두면 그 꼴을 본뜬다\. 이 구역에 쓰는 것이 내용에 맞으면 그대로 둔다$/u);   // 2026-12-14 평가 뒤 고침(C3) — 판단 자료: 맞으면 그대로 둔다
  // 바탕글 문단(문서의 첫 스타일)은 세지 않는다 — 본문 구역의 바탕글 문단 6개가 있어도 위 항목 하나뿐
  // 구역 수가 예시와 다르면 세지 않는다
  assert.deepEqual(kinds(formatCheck(d, { roles, roleSections: { ...rs, sections: 3 } }), 'role_section'), []);
  // 지정 서식이 없으면(roles 없음) 세지 않는다
  assert.deepEqual(kinds(formatCheck(d, { roleSections: rs }), 'role_section'), []);
});
