// 시험 받침(2026-12-10 서식 점검 — server/format-check.js): 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §2.3 의 네 문제를 담은 가상 문서.
//  ① 쪽 설정(19×26cm — 본문 130mm)을 바꾸면 옛 폭(150mm) 그대로인 자료 표가 본문을 넘는다(쪽 설정은 시험이 제안으로 낸다 — 이 문서는 A4)
//  ② 표지의 배치용 표(캡션 없음·번호 종류 '표')가 표 번호를 차지해 첫 자료 표 캡션이 '[표 2]' — 본문은 '표 1과 같다'
//  ③ 서식 파일의 작성 안내 문구('…중앙에 균형있게 표시'·'(16pt)')와 자리 표시(OOO)가 남음
//  ④ 역할 스타일 문서인데 역할 없는(바탕글) 글 문단 둘 + 자동 글머리와 글 앞 기호가 겹친 문단 하나
// 글은 모두 지어낸 것이다. 한/글에서 여는 용도가 아니다(표 번호 종류를 XML 로 바꿨다).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../../engine/toc.js';
import { formatParagraphs, styleDefinitions } from '../../engine/formatting.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const last = (doc) => doc.sections[0].bodyParas.length - 1;
const final = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };

export const FIX = {
  // 본문 글(차례대로 s0/p1 부터 — p0 은 틀의 첫 문단)
  lines: ['가상 연구 보고', '본 연구의 결과는 표 1과 같다.', '논문 제목의 둘째 줄은 중앙에 균형있게 표시', '장 제목(16pt)', '연구 방법은 설문과 면담을 함께 썼다.',
    '◦ 응답자는 모두 120명이다.', '결론은 다음과 같다.', '작성자: OOO', '자료는 기관 누리집에서 받았다.', '후속 연구가 필요하다.'],
};

export function checkFixtureDoc() {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  // 표지 배치용 표(캡션 없음) — 맨 앞
  doc.insertTableAfter(0, 0, { rows: [['가상 연구 보고'], ['가상대학교']], headerRows: 0 }); final(doc);
  const cover = doc.tables().at(-1).key;
  const at = last(doc);
  doc.insertFinalParagraphsAfter(0, at, FIX.lines); final(doc);
  const refs = FIX.lines.map((_, i) => `s0/p${at + 1 + i}`);
  // 자료 표(캡션 '연구 자료' — 번호 자동) 를 '결론은…' 앞에
  const before = refs[5];
  doc.insertTableAfter(0, Number(before.split('/p')[1]), { rows: [['구분', '값'], ['응답자', '120']], headerRows: 1, caption: '연구 자료' }); final(doc);
  const data = doc.tables().at(-1).key;
  // 표지 표의 번호 종류를 '표'로(한/글 기본 — 캡션 없이도 번호를 센다)
  const sec = doc.sections[0];
  const t0 = sec.xml.indexOf('<hp:tbl ');
  const open = sec.xml.slice(t0, sec.xml.indexOf('>', t0) + 1);
  sec.load(sec.xml.slice(0, t0) + open.replace(/numberingType="[^"]*"/, 'numberingType="TABLE"') + sec.xml.slice(t0 + open.length));
  // 역할 스타일: 글 문단 대부분에 '&본문1)'·'&◦ ', 둘(연구 방법·자료는)은 바탕글로 남긴다
  const styles = styleDefinitions(doc);
  const id = (name) => styles.find((s) => s.name.trim() === name.trim()).id;
  const texts = () => doc.paragraphs({ nested: false }).filter((p) => p.text.trim());
  const refOf = (t) => texts().find((p) => p.text === t).ref;
  formatParagraphs(doc, FIX.lines.filter((t) => ![FIX.lines[4], FIX.lines[8], FIX.lines[5]].includes(t)).map(refOf), { styleId: id('&본문1)') });
  formatParagraphs(doc, [refOf(FIX.lines[5])], { styleId: id('&◦') });
  return { doc, cover, data, refOf };
}
export const checkFixtureBytes = () => Buffer.from(docBytesSync(checkFixtureDoc().doc));
