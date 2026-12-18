import { attr, scan } from '../xmlscan.js';

// 본문은 새 지면에서 다시 흐른다. 절대 너비 도형 안 글상자는 도형의 좌표계와 내부 폭을
// 그대로 옮기므로 그곳의 저장 줄(차례 탭을 포함)은 유효하다. 묶음 도형은 바깥 크기가 기준이다.
export function movedDrawingLines(xml) {
  const stack = [], lines = [];
  for (const t of scan(xml)) {
    if (t.type === 'text' || t.type === 'other') continue;
    if (t.type === 'close') {
      const el = stack.pop();
      if (el?.line) el.line.end = t.end;
      continue;
    }
    const parent = stack.at(-1);
    const el = { name: t.name };
    if (t.name === 'hp:sz' && parent) parent.fixed = attr(xml, t, 'widthRelTo') === 'ABSOLUTE' && Number(attr(xml, t, 'width')) > 0;
    if (t.name === 'hp:drawText' && Number(attr(xml, t, 'lastWidth')) > 0) {
      let owner = stack.length - 1;
      while (owner > 0 && stack[owner - 1].name === 'hp:container') owner--;
      el.owner = stack[owner];
    }
    if (t.name === 'hp:linesegarray') {
      const drawing = parent?.name === 'hp:p' && stack.at(-2)?.name === 'hp:subList' && stack.at(-3)?.name === 'hp:drawText' ? stack.at(-3) : null;
      el.line = { start: t.start, end: t.end, owner: drawing?.owner };
      lines.push(el.line);
    }
    if (t.type === 'open') stack.push(el);
  }
  let last = 0, out = '';
  for (const line of lines) {
    if (line.owner?.fixed) continue;
    out += xml.slice(last, line.start);
    last = line.end;
  }
  return out + xml.slice(last);
}
