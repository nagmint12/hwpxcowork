// [hwpx-cowork] 2026-12-10 예시 문단으로 스타일 짓기(docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1-2 — 설계 docs/MCP_REDESIGN_2026-11-16.md §39.1).
// styles {define:[{name, from:{at, attachment_id?, resource?}}]} — 문단 모양(탭·문단 머리 번호·테두리 그대로 — 그 문단 모양 번호째), 글자 모양(같은 역할 문단의 대표 값),
// 언어별 글꼴·장평은 skill 학습의 역할 스타일과 같은 셈(engine/agency/style-from.js defineRoleStyles). 원본(이 문서 또는 첨부 HWPX·HWP)의 사본에 지은 뒤
// copyStyleDefinitionsFromSync 로 이 문서에 들인다 — 같은 이름에 값이 다르면 문서의 것을 「이름_이전」으로 남기고(지우지 않는다) 예시 값으로.
import { defineRoleStyles } from './style-from.js';
import { copyStyleDefinitionsFromSync, defineStyle } from '../formatting.js';
import { docBytesSync, containerFromBytesSync } from '../toc.js';

const clean = (v) => Object.fromEntries(Object.entries(v || {}).filter(([, x]) => x != null));

/**
 * items: [{ name, from:{at, attachment_id?, resource?}, char?, paragraph? }] (char·paragraph 는 예시 값 위에 덧입힘)
 * sourceOf(aid, {resource}) → 첨부 문서(읽기만). → 영수증 줄 글
 */
export function defineStylesFrom(doc, items, { sourceOf, importBinaries = true }) {
  const groups = new Map();
  for (const d of items) {
    const key = JSON.stringify([d.from.attachment_id ?? null, d.from.resource ?? null]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  const lines = [];
  for (const list of groups.values()) {
    const { attachment_id: aid, resource } = list[0].from;
    const src = aid ? sourceOf(aid, resource ? { resource } : {}) : doc;
    const copy = new doc.constructor(containerFromBytesSync(docBytesSync(src)));
    let made;
    try { made = defineRoleStyles(copy, list.map((d) => ({ name: d.name, from: d.from.at }))); }
    // [hwpx-cowork] 2026-12-11 오류 자리: 어느 원본(이 문서·첨부)에서 읽다가 막혔는지
    catch (e) { const err = new Error(`define 의 from(${aid ? `첨부 ${aid}${resource ? ` ${resource}` : ''}` : '이 문서'}): ${e.message}`); err.code = e.code || 'STYLE_FROM'; throw err; }
    const r = copyStyleDefinitionsFromSync(doc, copy, { only: list.map((d) => d.name), rename: true, importBinaries });
    for (const d of list) {
      const format = { ...(Object.keys(clean(d.char)).length ? { char: clean(d.char) } : {}), ...(Object.keys(clean(d.paragraph)).length ? { paragraph: clean(d.paragraph) } : {}) };
      if (Object.keys(format).length) defineStyle(doc, { name: d.name, type: 'PARA', format, update: true });
    }
    const where = aid ? `첨부 ${aid}${resource ? ` ${resource}` : ''}` : '이 문서';
    const names = made.map((m) => `「${m.name}」← ${m.from}${m.values?.char?.font ? `(${m.values.char.font}${m.values.char.sizePt ? ` ${m.values.char.sizePt}pt` : ''})` : ''}`).join(' · ');
    let line = `예시 문단으로 스타일 정의(${where}) ${names}`;
    if (r.renamed?.length) line += ` · 같은 이름 ${r.renamed.length}개는 예시 값으로 들이고 문서의 것은 「…_이전」으로 남김(${r.renamed.map((x) => `「${x.name}」→「${x.as}」`).slice(0, 6).join(' ')})`;
    if (r.kept?.some((x) => x.first)) line += ' · 문서의 첫 스타일 자리는 그대로(기본 스타일)';
    lines.push(line);
  }
  return lines.join(' · ');
}
