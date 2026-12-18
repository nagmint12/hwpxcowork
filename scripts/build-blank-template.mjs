// Reproduce the blank university standard document from the tutorial's verified styles.
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { defineStyle } from '../engine/formatting.js';
import { elements, removeElements } from '../engine/page-layout.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// [hwpx-cowork] 2026-12-10 참고문헌 항목 스타일 '&참고문헌'(표준서식 v5 템플릿 skill/hwpx-standard-report/assets/표준서식_템플릿.hwpx 와 같은 값 — 서식명세 §2).
// 바탕글 글꼴(KoPubWorld바탕체 Light) 10pt, 왼쪽 정렬, 내어쓰기 20pt, 줄 간격 160%, 문단 아래 2pt, 다음 문단도 같은 스타일.
// APA 스타일의 국문 진하게·영문 기울임은 스타일이 아니라 글자 서식(runs)으로 준다. 글꼴·크기는 템플릿 값 그대로 따로 준다
function addReferenceStyle(doc) {
  const { id } = defineStyle(doc, {
    name: '&참고문헌', baseStyle: '바탕글',
    format: { char: { font: 'KoPubWorld바탕체 Light', sizePt: 10 }, paragraph: { align: 'LEFT', lineSpacing: { type: 'PERCENT', value: 160 }, indentPt: -20, leftMarginPt: 0, spaceBeforePt: 0, spaceAfterPt: 2 } },
  });
  const tag = elements(doc.header.xml, 'hh:style').find(el => el.attrs.id === id);
  doc.header.xml = doc.header.xml.replace(tag.xml, x => x.replace(/\bengName="[^"]*"/, 'engName="Reference"').replace(/\bnextStyleIDRef="\d+"/, `nextStyleIDRef="${id}"`));
}
export async function buildBlankTemplate() {
  const doc = await HwpxDoc.load(await fs.readFile(path.join(root, 'tutorial', '결과보고서.hwpx')));
  const sec = doc.sections[1] || doc.sections[0];
  const head = sec.xml.slice(0, sec.xml.indexOf('>', sec.xml.indexOf('<hs:sec')) + 1);
  let prop = elements(sec.xml, 'hp:secPr')[0].xml;
  prop = removeElements(prop, 'hp:masterPage').replace(/masterPageCnt="\d+"/, 'masterPageCnt="0"').replace(/(<hp:startNum\b[^>]*\bpage=")\d+"/, '$10"');
  const style = doc.header.style({ name: '바탕글' });
  if (!style) throw new Error('원본에 바탕글 스타일이 없습니다.');
  // [hwpx-cowork] 2026-12-10 사용자 지시: 바탕글 = 표준서식 원본 그대로(KoPubWorld바탕체 Light 11pt — 표준서식 템플릿·서식명세와 같은 글자 모양 번호, 차례1·차례2 와 같은 모양).
  // 그 전에는 바탕글만 Noto Sans KR 10pt 로 바꾼 새 글자 모양을 더했다.
  const charPr = style.charPr;
  addReferenceStyle(doc);   // 있던 글자·문단 모양 번호를 바꾸지 않게 맨 끝에 더한다
  // 빈 문단의 첫 입력은 제어 run의 글자 모양을 물려받을 수 있다.
  const para = `<hp:p id="0" paraPrIDRef="${style.paraPr}" styleIDRef="${style.styleId}" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${charPr}">${prop}<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl></hp:run><hp:run charPrIDRef="${charPr}"><hp:t/></hp:run></hp:p>`;
  doc.sections = [new Section(head + para + '</hs:sec>', 0)];
  doc._rewriteSectionFiles();
  for (const name of [...doc.container.files.keys()]) if (/^(BinData\/|Preview\/)|^Contents\/(masterpage|chart)/i.test(name)) doc.container.remove(name);
  let hpf = removeElements(doc.container.getText('Contents/content.hpf'), 'opf:item', e => /^(BinData\/|Preview\/)|^Contents\/(masterpage|chart)/i.test(e.attrs.href || ''));
  for (const tag of ['dc:title', 'dc:subject', 'dc:creator', 'dc:description', 'dc:lastsaveby', 'dc:date']) hpf = removeElements(hpf, tag);
  doc.container.setText('Contents/content.hpf', hpf);
  doc.container.setText('META-INF/container.rdf', '<?xml version="1.0" encoding="UTF-8"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2011/meta#Section"/></rdf:Description></rdf:RDF>');
  doc.container.setText('settings.xml', '<?xml version="1.0" encoding="UTF-8"?><ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app"><ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/></ha:HWPApplicationSetting>');
  doc.header.xml = doc.header.xml.replace(/<hh:trackChanges\b[\s\S]*?<\/hh:trackChanges>/g, '<hh:trackChanges itemCnt="0"/>').replace(/<hh:trackChangeAuthors\b[\s\S]*?<\/hh:trackChangeAuthors>/g, '<hh:trackChangeAuthors itemCnt="0"/>');
  return doc.save();
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bytes = await buildBlankTemplate();
  await fs.writeFile(path.join(root, 'server', 'templates', 'blank.hwpx'), bytes);
  process.stdout.write(`표준서식 빈 문서: ${bytes.length}B\n`);
}
