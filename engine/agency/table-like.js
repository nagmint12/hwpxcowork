// [hwpx-cowork] 다른 문서(예시·조각)의 표를 본보기로 새 표 만들기(2026-12-03 — DESIGN §3.3 table like 외부 원본, M0 시제품 p6 길 A).
// 지금 like 는 같은 문서의 표만 받는다(engine/doc.js _tableModel). 여기서는 원본 사본에서 insertTableAfter({like}) 로 표를 만들고,
// 그 표 문단 하나만 든 작은 문서를 target.insertDocumentAfter 로 옮긴다 — 모양 번호는 importFormattingRefs 가 target 정의로 옮긴다.
// 같은 크기면 칸마다 본보기 칸 모양, 다른 크기면 행 종류별 모양(지금 like 와 같은 규칙).
import { containerFromBytesSync, docBytesSync } from '../toc.js';

/**
 * @returns 새 표 열쇠(target 의 's{si}/p{after+1}#t0' 꼴)
 */
export function insertTableLikeExternal(target, si, after, source, likeKey, rows, { headerRows = 1, caption = '' } = {}) {
  const work = new source.constructor(containerFromBytesSync(docBytesSync(source)));
  const ws = work.sections[Number(/^s(\d+)/.exec(likeKey)?.[1] ?? 0)];
  const wsi = work.sections.indexOf(ws);
  work.insertTableAfter(wsi, ws.bodyParas.length - 1, { rows, headerRows, caption, like: likeKey });
  if (typeof work.changes === 'function' && work.changes().length) work.acceptAll();
  const s = work.sections[wsi]; const p = s.bodyParas.at(-1);
  const tableParaXml = s.xml.slice(p.start, p.end);
  const first = s.bodyParas[0];
  s.load(s.xml.slice(0, first.end) + tableParaXml + s.xml.slice(s.bodyParas.at(-1).end));
  for (const [i, o] of work.sections.entries()) if (i !== wsi) { const q = o.bodyParas; o.load(o.xml.slice(0, q[0].end) + o.xml.slice(q.at(-1).end)); }
  const before = new Set(target.tables().map((t) => t.key));
  target.insertDocumentAfter(si, after, work);
  const made = target.tables().filter((t) => !before.has(t.key));
  return (made.find((t) => t.ref === `s${si}/p${after + 1}`) || made[0])?.key ?? null;
}
