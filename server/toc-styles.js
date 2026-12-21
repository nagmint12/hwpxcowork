// [hwpx-cowork] 2026-12-21 차례 스타일 — 수준 1~9 의 스타일 고르기와, 차례 스타일이 없는 문서의 기본 차례 스타일(사용자 지시:
// '스타일이 없는 문서도 또는 차례가 없는 문서도 차례를 만들어 줘 하면 지정된 기본 차례 스타일을 적절히 적용').
// 기본 차례 스타일 = 표준서식 새 문서 틀(server/templates/blank.hwpx)의 차례제목·차례1·차례2. 문서에 같은 자리의 차례 스타일이 있으면 그것을 쓴다(덮어쓰지 않는다).
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, TOC_STYLE_NAMES } from '../engine/toc.js';
import { copyStyleDefinitionsFromSync } from '../engine/formatting.js';
import { scan, attr } from '../engine/xmlscan.js';

/** toc op styles 의 수준 열쇠(level1 … level9) */
export const TOC_LEVEL_KEYS = Array.from({ length: 9 }, (_, i) => `level${i + 1}`);

/**
 * 차례 문단 역할 → 스타일 id. 역할 = head(차례 제목 줄) · item(표·그림·수식 항목) · l1 … l9(수준). 수준 n 의 스타일을 주지 않았으면
 * 바로 위 수준의 것(예전 l2 → level2 || level1, l3 → level3 || level2 || level1 과 같은 규칙을 9까지)
 */
export function tocStylePick(ids) {
  const pick = { head: ids.title, item: ids.captions || ids.level1 };
  let last = null;
  for (let n = 1; n <= 9; n++) { last = ids[`level${n}`] || last; pick[`l${n}`] = last; }
  return pick;
}

let standard = null;
const standardDoc = () => (standard ||= new HwpxDoc(containerFromBytesSync(fs.readFileSync(new URL('./templates/blank.hwpx', import.meta.url)))));

/** 문서의 차례 스타일 자리(제목·1수준·2수준)마다 있는지 — 이름(TOC_STYLE_NAMES·'차례 n') 또는 영문 이름 'TOC n' */
function tocStyleSlots(doc) {
  const xml = doc.header.xml; const names = new Set(); const eng = new Set();
  for (const t of scan(xml)) if (t.name === 'hh:style' && t.type !== 'close') { names.add(attr(xml, t, 'name') ?? ''); eng.add(attr(xml, t, 'engName') ?? ''); }
  const has = (key, n) => (TOC_STYLE_NAMES[key] || []).some((x) => names.has(x)) || (n ? eng.has(`TOC ${n}`) : false);
  return { title: has('title', 0), level1: has('level1', 1), level2: has('level2', 2) };
}

/**
 * 차례 제목·1수준 스타일이 없으면 표준서식의 기본 차례 스타일을 들인다(빠진 자리만 — 차례제목·차례1·차례2). → 들인 스타일 이름 목록(없으면 []).
 * dryRun = 들일 것만 셈(문서는 그대로)
 */
export function ensureTocStyles(doc, { dryRun = false } = {}) {
  const has = tocStyleSlots(doc);
  if (has.title && has.level1) return [];
  const want = [...(has.title ? [] : [TOC_STYLE_NAMES.title[0]]), ...(has.level1 ? [] : [TOC_STYLE_NAMES.level1[0]]), ...(has.level2 ? [] : [TOC_STYLE_NAMES.level2[0]])];
  if (dryRun) return want;
  const res = copyStyleDefinitionsFromSync(doc, standardDoc(), { only: want });
  return res.added || [];
}
