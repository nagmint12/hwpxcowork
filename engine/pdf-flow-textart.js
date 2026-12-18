// [hwpx-cowork] 2026-12-16 PDF 의 90°·270° 돌린 글줄을 한/글 글맵시(직사각형)로 옮긴다.
// 한/글 2022 는 글상자를 돌려도 안의 한글을 세워 다시 흘리고(실측: 6자가 한 글자씩 세로로), 세로쓰기는 한글을 늘 세운다.
// 글자를 원본처럼 눕혀 두는 한/글 개체는 글맵시뿐이다 — 돌리면 글자도 함께 돈다(실측).
// 꼴은 한/글이 만든 글맵시를 [오른쪽으로 90도 회전]한 저장본 그대로다(원래 크기 14173 정사각 + scaMatrix,
// 회전 중심·rotMatrix·transMatrix·offset — artifacts/pdf-rotated-tab-20261216/README.md).
// 글맵시는 글자 윤곽의 잉크 상자를 개체 상자에 꽉 맞추므로 상자 = 원본 글자의 잉크 상자(pdf-flow-ink.js).
// 글맵시는 글꼴 하나·색 하나이므로 글꼴·색이 같은 run 끼리 한 개체로 묶는다.
// 한계(실측): 한/글 2022 글맵시는 fontStyle(굵게 등)을 그리기에 쓰지 않는다 — 원본이 굵은 글꼴이어도 보통 굵기로 그린다.
import { add, attr, child, children, num, set } from './pdf-flow-styles.js';

const ORG = 14173;
const compact = s => s.replace(/\s/gu, '');

function segmentsOf(page, p) {
  const out = [];
  for (const r of children(p, 'hp:run')) {
    const text = children(r, 'hp:t').map(t => t.textContent).join('');
    if (!text.trim()) continue;
    const id = num(r, 'charPrIDRef');
    const look = page.styles.textLook(id, compact(text)[0]);
    const last = out.at(-1);
    if (last && last.face === look.face && last.color === look.color) last.text += text;
    else out.push({ ...look, text });
  }
  return out;
}

// 그 글줄 상자 근처에서 같은 방향으로 놓인 글자를 글 차례로 모아, 글이 같을 때만 run 묶음마다 잉크를 합친다.
function inkBoxes(item, segments, glyphs, sign) {
  const t = Math.min(item.w, item.h) / 2;
  const near = glyphs.filter(g => {
    if (!g.ink || !compact(g.text)) return false;
    const len = Math.hypot(...g.dir) || 1;
    if (Math.abs(g.dir[0] / len) > 0.01 || Math.sign(g.dir[1]) !== sign) return false;
    const cx = (g.ink.x0 + g.ink.x1) / 2, cy = (g.ink.y0 + g.ink.y1) / 2;
    return cx >= item.x - t && cx <= item.x + item.w + t && cy >= item.y - t && cy <= item.y + item.h + t;
  }).sort((a, b) => sign * (a.origin[1] - b.origin[1]));
  const chars = [];
  for (const g of near) for (const c of compact(g.text)) chars.push({ c, g });
  const want = compact(segments.map(s => s.text).join(''));
  const seq = chars.map(x => x.c).join('');
  const at = seq.indexOf(want);
  if (at < 0 || seq.indexOf(want, at + 1) >= 0) return null;
  let k = at;
  return segments.map(s => {
    const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (let n = compact(s.text).length; n > 0; n--, k++) {
      const { ink } = chars[k].g;
      box.x0 = Math.min(box.x0, ink.x0); box.y0 = Math.min(box.y0, ink.y0);
      box.x1 = Math.max(box.x1, ink.x1); box.y1 = Math.max(box.y1, ink.y1);
    }
    return box;
  });
}

function textArt(page, frame, seg, box, angle) {
  const run = frame.node.parentNode;
  const W = Math.max(1, box.x1 - box.x0), H = Math.max(1, box.y1 - box.y0);
  const w = H, h = W;   // 돌리기 전: 글 방향 길이 × 두께
  const dx = Math.trunc((w - h) / 2);
  const rot = angle === 90
    ? { e1: 0, e2: -1, e3: Math.trunc(w / 2 + h / 2), e4: 1, e5: 0, e6: Math.trunc(h / 2 - w / 2) }
    : { e1: 0, e2: 1, e3: Math.trunc(w / 2 - h / 2), e4: -1, e5: 0, e6: Math.trunc(w / 2 + h / 2) };
  const id = page.nextId();
  const art = add(run, 'hp:textart', { id, zOrder: attr(frame.node, 'zOrder') || 0, numberingType: 'PICTURE',
    textWrap: attr(frame.node, 'textWrap') || 'IN_FRONT_OF_TEXT', textFlow: attr(frame.node, 'textFlow') || 'BOTH_SIDES',
    lock: 0, dropcapstyle: 'None', href: '', groupLevel: 0, instid: id, text: seg.text.trim() });
  add(art, 'hp:offset', { x: (-dx) >>> 0, y: dx });
  add(art, 'hp:orgSz', { width: ORG, height: ORG });
  add(art, 'hp:curSz', { width: w, height: h });
  add(art, 'hp:flip', { horizontal: 0, vertical: 0 });
  add(art, 'hp:rotationInfo', { angle, centerX: Math.trunc(W / 2), centerY: Math.trunc(H / 2), rotateimage: 1 });
  const ri = add(art, 'hp:renderingInfo');
  add(ri, 'hc:transMatrix', { e1: 1, e2: 0, e3: -dx, e4: 0, e5: 1, e6: dx });
  add(ri, 'hc:scaMatrix', { e1: +(w / ORG).toFixed(6), e2: 0, e3: 0, e4: 0, e5: +(h / ORG).toFixed(6), e6: 0 });
  add(ri, 'hc:rotMatrix', rot);
  add(art, 'hp:lineShape', { color: '#000000', width: 0, style: 'NONE', endCap: 'ROUND', headStyle: 'NORMAL', tailStyle: 'NORMAL',
    headfill: 0, tailfill: 0, headSz: 'SMALL_SMALL', tailSz: 'SMALL_SMALL', outlineStyle: 'INNER', alpha: 0 });
  add(add(art, 'hc:fillBrush'), 'hc:winBrush', { faceColor: seg.color, hatchColor: '#000000', alpha: 0 });
  add(art, 'hp:shadow', { type: 'NONE', color: '#B2B2B2', offsetX: 0, offsetY: 0, alpha: 0 });
  [[0, 0], [ORG, 0], [ORG, ORG], [0, ORG]].forEach(([x, y], i) => add(art, `hc:pt${i}`, { x, y }));
  const pr = add(art, 'hp:textartPr', { fontName: seg.face, fontStyle: '보통', fontType: 'TTF', textShape: 'RECTANGLE',
    lineSpacing: 120, charSpacing: 100, align: 'LEFT' });
  add(pr, 'hp:shadow', { type: 'NONE', color: '#000000', offsetX: 0, offsetY: 0, alpha: 0 });
  add(art, 'hp:sz', { width: W, widthRelTo: 'ABSOLUTE', height: H, heightRelTo: 'ABSOLUTE', protect: 0 });
  const pos = child(frame.node, 'hp:pos').cloneNode(true);
  art.appendChild(set(pos, { horzOffset: box.x0, vertOffset: box.y0 }));
  add(art, 'hp:outMargin', { left: 0, right: 0, top: 0, bottom: 0 });
  run.insertBefore(art, frame.node);
}

/** 90°·270° 돌린 글줄을 글맵시로 바꾸고, 바꾸지 못한 글줄을 돌려준다(다른 각도 등). */
export function rotatedTextArt(page, items, glyphs) {
  const rest = [];
  for (const item of items) {
    const angle = ((num(child(item.node, 'hp:rotationInfo'), 'angle') % 360) + 360) % 360;
    const segments = (angle === 90 || angle === 270) && child(item.node, 'hp:pos') ? segmentsOf(page, item.p) : [];
    if (!segments.length) { rest.push(item); continue; }
    let boxes = inkBoxes(item, segments, glyphs, angle === 90 ? 1 : -1);
    if (!boxes) {
      // 원본 글자 윤곽을 못 얻으면 PDF 글줄 상자(글자 크기 × 글 길이)로 — 글맵시가 잉크를 이 상자에 맞추므로 조금 크게 그려진다.
      page.stats.textartApprox += 1;
      segments.splice(0, segments.length, { ...segments[0], text: segments.map(s => s.text).join('') });
      boxes = [{ x0: item.x, y0: item.y, x1: item.x + item.w, y1: item.y + item.h }];
    }
    segments.forEach((seg, i) => textArt(page, item, seg, boxes[i], angle));
    page.stats.textart += segments.length;
  }
  return rest;
}
