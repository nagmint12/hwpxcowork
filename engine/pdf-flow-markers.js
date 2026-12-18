// PDF 글머리의 점유 폭과 보이는 도안의 경계는 서로 다르다. 앞 그림과 이어지는 글의
// 실제 좌표를 사용하고, PDF의 조각은 배경이 투명한 한 글자 크기 안에서만 합친다.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { add, all, attr, child, children, num, parse, remove, serialize } from './pdf-flow-styles.js';

let renderer;
async function renderIcon(parts, box, files) {
  const svg = [];
  for (const part of parts.sort((a, b) => num(a.node, 'zOrder') - num(b.node, 'zOrder'))) {
    const { node, x, y, w, h } = part;
    if (node.tagName === 'hp:pic') {
      const png = files.get(attr(child(node, 'hc:img'), 'binaryItemIDRef'));
      if (!png || png.length > 512000 || png.length < 24) return null;
      const b = Buffer.from(png.buffer, png.byteOffset, png.length);
      if (b.readUInt32BE() !== 0x89504e47 || b.readUInt32BE(16) * b.readUInt32BE(20) > 1048576) return null;
      svg.push('<image x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
        '" preserveAspectRatio="none" xlink:href="data:image/png;base64,' + b.toString('base64') + '"/>');
    } else {
      const style = child(node, 'hp:lineShape'), color = attr(style, 'color');
      if (!/^#[0-9a-f]{6}$/i.test(color) || attr(style, 'style') !== 'SOLID') return null;
      const pt = (name, axis) => num(child(node, 'hc:' + name + 'Pt'), axis);
      svg.push('<line x1="' + (x + pt('start', 'x')) + '" x2="' + (x + pt('end', 'x')) +
        '" y1="' + (y + pt('start', 'y')) + '" y2="' + (y + pt('end', 'y')) +
        '" stroke="' + color + '" stroke-linecap="round" stroke-width="' + num(style, 'width') + '"/>');
    }
  }
  renderer ??= (async () => {
    const m = await import('@resvg/resvg-wasm');
    await m.initWasm(readFileSync(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')));
    return m.Resvg;
  })();
  const Resvg = await renderer;
  const size = Math.min(512, Math.ceil(box.h / 10));
  // 넓게 한 번 그려 실제 알파 경계를 구한다. PNG의 투명 바깥 네모가 줄보다 커도
  // 안쪽 그림이 맞으면 원래 크기와 위치를 지킨다. 잉크가 밖으로 나갈 때만 균일 축소한다.
  function render(x, y, side, px) {
    const xml = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' + px +
      '" height="' + px + '" viewBox="' + [x, y, side, side].join(' ') + '">' + svg.join('') + '</svg>';
    const resvg = new Resvg(xml);
    let img;
    try {
      img = resvg.render();
      const pixels = img.pixels;
      let left = px, right = 0, top = px, bottom = 0;
      for (let i = 3; i < pixels.length; i += 4) {
        if (!pixels[i]) continue;
        const u = (i >> 2) % px, v = Math.floor((i >> 2) / px);
        left = Math.min(left, u); right = Math.max(right, u + 1);
        top = Math.min(top, v); bottom = Math.max(bottom, v + 1);
      }
      if (!right || !left || !top || right === px || bottom === px) return null;
      const step = side / px;
      return { left: x + left * step, top: y + top * step, right: x + right * step, bottom: y + bottom * step, png: img.asPng() };
    } finally { img?.free(); resvg.free(); }
  }
  const ink = render(box.x - box.h / 2, box.y - box.h / 2, box.h * 2, size * 2);
  if (!ink) return null;
  const pad = box.h / size * 2;
  const side = Math.max(box.h, ink.right - ink.left + 2 * pad, ink.bottom - ink.top + 2 * pad);
  const origin = (start, lo, hi) => Math.max(hi + pad - side, Math.min(start, lo - pad));
  return render(origin(box.x, ink.left, ink.right), origin(box.y, ink.top, ink.bottom), side, size)?.png;
}

export class Markers {
  constructor(styles) {
    this.styles = styles;
    this.container = styles.container;
    this.manifest = parse(this.container.getText('Contents/content.hpf'));
    this.files = new Map(all(this.manifest, 'opf:item').map(n => [attr(n, 'id'), this.container.getBytes(attr(n, 'href'))]));
    this.imageCount = 0;
  }

  character(line) {
    const first = children(line.p, 'hp:run').find(r => r.textContent.trim());
    const t = child(first, 'hp:t');
    const m = /^([•●○◦▪▫■□◆◇▶▷❍❑❏✓])\s+/u.exec(t?.textContent || '');
    if (!m || !line.p.textContent.slice(m[0].length).trim() || children(t).length) return;
    // 글자가 분리된 원본 span이 있어야 실제 목록 간격을 알 수 있다.
    const [start, body] = line.spans;
    if (!body || start.w > line.h || body.x <= line.x || body.x - line.x > 3 * line.h) return;
    const cp = num(first, 'charPrIDRef');
    const height = num(this.styles.chars.get(cp), 'height');
    if (!height) return;
    line.bullet = this.styles.bullet({ mark: m[1], cp, advance: body.x - line.x, height });
    t.textContent = t.textContent.slice(m[0].length);
    if (!t.textContent && children(first).length === 1) remove(first);
  }

  async decorate(lines, objects) {
    const parts = objects.filter(o => ['hp:pic', 'hp:line'].includes(o.node.tagName));
    const bars = objects.filter(o => o.node.tagName === 'hp:rect' && o.w > 0 && o.h > o.w * 3 && child(o.node, 'hc:fillBrush'));
    // 후보가 매우 많은 일러스트 페이지는 원본 도형을 그대로 둔다.
    if ((parts.length + bars.length) * lines.length > 2000000) return;
    for (const line of lines) {
      if (line.bullet || line.table || !line.p.textContent.trim()) continue;
      const { x, y, h } = line;
      const bar = bars.find(o => o.node.parentNode && o.x + o.w < x && x - o.x <= h &&
        o.y <= y + h / 2 && o.y + o.h >= y + h / 2 && o.h >= h && o.h < 2 * h && o.w < h / 3);
      if (bar) {
        const color = attr(child(child(bar.node, 'hc:fillBrush'), 'hc:winBrush'), 'faceColor');
        if (color && color !== 'none' && color !== '#FFFFFF') {
          line.rule = { bar, id: this.styles.leftBorder(color, bar.w) };
          continue;
        }
      }
      // 원본 글보다 왼쪽의 작은 조각만 사용한다. 사진·카드 배경·인접 줄은 그대로 둔다.
      const hits = parts.filter(o => o.node.parentNode && o.x >= x - 2 * h && o.x + o.w < x &&
        o.y >= y - h / 3 && o.y + o.h <= y + h * 4 / 3 && o.w <= 1.5 * h && o.h <= 1.5 * h);
      if (!hits.length || hits.length > 32 || (hits.length === 1 && hits[0].node.tagName === 'hp:line')) continue;
      const left = Math.min(...hits.map(o => o.x));
      const right = Math.max(...hits.map(o => o.x + o.w));
      const top = Math.min(...hits.map(o => o.y)), bottom = Math.max(...hits.map(o => o.y + o.h));
      if (right - left < h / 3 || bottom - top < h / 3 || x - left < h || x - right > h) continue;
      // 글자가 덧그려진 장 번호 배지, 카드 안 텍스트에 딸린 그림은 본문 목록이 아니다.
      if (lines.some(l => l !== line && l.x < right && l.end > left && l.y < bottom && l.y + l.h > top) ||
        parts.some(o => o.x < left && o.x + o.w > x && o.y < y && o.y + o.h > y + h && o.h < 5 * h)) continue;
      // 같은 열의 왼쪽 정렬선을 우선한다. 벡터 경로의 투명 외곽은 바깥으로 나갈 수 있다.
      const nearby = [...bars, ...parts].filter(o => o.w <= 1.5 * h && Math.abs(o.x - left) < h / 3).map(o => o.x);
      const origin = nearby.sort((a, b) => a - b)[Math.floor(nearby.length / 2)] ?? left;
      const data = await renderIcon(hits, { x: origin, y, h }, this.files);
      if (!data) continue;
      let id;
      do { id = 'flowIcon' + (++this.imageCount); } while (this.files.has(id) || this.container.has('BinData/' + id + '.png'));
      const href = 'BinData/' + id + '.png';
      this.container.setBytes(href, data);
      add(child(this.manifest.documentElement, 'opf:manifest'), 'opf:item', { id, href, 'media-type': 'image/png', isEmbeded: 1 });
      line.bullet = this.styles.bullet({ image: id, advance: x - origin, height: h });
      line.icon = true;
      line.x = origin;
      for (const o of hits) remove(o.node);
    }
  }

  save() {
    if (this.imageCount) this.container.setText('Contents/content.hpf', serialize(this.manifest));
  }
}

