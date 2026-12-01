import { graphemes } from './text-transition.js';
import { editorServices } from './editor-viewport.js';

// 실제 그려진 쪽의 조판을 한 번 읽는다. charX, 줄 위치와 배율은 편집기 선택 영역과 같은 좌표계다.
export function editorTextLayout(v, region) {
  try {
    const svc = editorServices(v.frame);
    const vm = svc?.getViewportManager(), vs = svc?.getInputHandler()?.virtualScroll;
    const doc = svc?.wasm.borrowDocumentHandle();
    if (!vm || !vs || !doc?.getPageTextLayout) return [];
    const zoom = vm.getZoom(), width = v.content.clientWidth;
    const pages = region ? new Set(region.map(r => vs.getPageAtPoint(r.x+r.w/2,r.y+r.h/2)))
      : vs.getVisiblePages(vm.getScrollY(),v.box.clientHeight,vm.getScrollX(),v.box.clientWidth);
    const runs = [];
    for (const p of pages) {
      if (p < 0) continue;
      const left = vs.getPageLeftResolved(p,width), top = vs.getPageOffset(p);
      for (const run of JSON.parse(doc.getPageTextLayout(p)).runs) {
        if (!run.text || !run.charX || run.displayText && run.displayText !== run.text) continue;
        runs.push({run,x:left+run.x*zoom,y:top+run.y*zoom,w:run.w*zoom,h:run.h*zoom,zoom});
      }
    }
    return runs;
  } catch { return []; }
}

// 기준 주소가 없는 내 수정본의 삽입 문단도, 실측 영역 안에 제안의 실제 글이 있을 때에만 사용한다.
export function editorGlyphs(layout, area, value) {
  if (!value) return [];
  if (!area?.length || !layout?.length) return null;
  const expected = String(value).replace(/\s/gu,'');
  if (!expected) return null;
  const nearby = layout.filter(g => area.some(r => g.x+g.w >= r.x-2 && g.x <= r.x+r.w+2
    && g.y+g.h*.5 >= r.y-Math.max(2,g.h*.45) && g.y+g.h*.5 <= r.y+r.h+Math.max(2,g.h*.45)));
  const glyphs = [];
  // 렌더 트리가 내는 순서를 보존한다. 글자 크기가 다른 같은 줄을 y로 재정렬하면 단어 순서가 바뀐다.
  for (const {run,x,y,h,zoom} of nearby) {
    const style = {fontFamily:run.fontFamily,fontSize:run.fontSize*zoom+'px',fontWeight:run.bold?'bold':'normal',
      fontStyle:run.italic?'italic':'normal',color:run.textColor};
    let i=0;
    for (const part of graphemes(run.text)) {
      if (i >= run.charX.length) break;
      const start=run.charX[i]; i+=Array.from(part).length;
      const nextX = i < run.charX.length ? run.charX[i] : run.charX[run.charX.length - 1];
      const w=(nextX-start)*zoom;
      if (!(w>0)) continue;
      glyphs.push({text:part,x:x+start*zoom,y,w,h,style});
    }
  }
  const joined = glyphs.map(g => g.text.replace(/\s/gu,'')).join('');
  // 한 줄에 같은 구절이 둘 있으면 실제 범위 시작과 가장 가까운 것을 취한다.
  let best = null, distance = Infinity, index = 0;
  for (let i=0; i<glyphs.length; i++) {
    const g=glyphs[i], word=g.text.replace(/\s/gu,'');
    if (word && joined.startsWith(expected,index)) {
      let j=i, length=0;
      while (j<glyphs.length && length<expected.length) length+=glyphs[j++].text.replace(/\s/gu,'').length;
      const gap=Math.hypot(g.x-area[0].x,g.y-area[0].y);
      if (length===expected.length && gap<distance) { distance=gap; best=glyphs.slice(i,j); }
    }
    index+=word.length;
  }
  return best;
}

// 미주(hp:endNote)나 0폭 각주 커서처럼 편집기가 캐럿 폭(2px)만 돌려주는 경우,
// 해당 쪽의 실제 조판 런(getPageTextLayout)에서 같은 줄·문구의 실제 글자 영역을 복원한다.
export function editorNoteRects(v, caret, expectedText = '', zoom = 1) {
  if (!v || !caret) return [];
  const layout = editorTextLayout(v, [caret]);
  if (!layout.length) return [];
  const lineH = Math.max(caret.h, 8 * zoom);
  const sameRow = (a, b) => {
    const overlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return overlap > Math.min(a.h, b.h) * 0.25;
  };
  // 캐럿 아래쪽으로 4줄 범위까지 후보 런을 모은다(여러 줄 각주·미주 대응)
  const near = layout.filter(g => g.y + g.h >= caret.y - lineH * 0.4 && g.y <= caret.y + lineH * 5.5);
  if (!near.length) return [];
  const target = String(expectedText || '').trim();
  if (target) {
    const searchBand = {
      x: Math.min(...near.map(g => g.x)) - 2,
      y: caret.y - lineH * 0.3,
      w: Math.max(...near.map(g => g.x + g.w)) - Math.min(...near.map(g => g.x)) + 4,
      h: lineH * 5.5,
    };
    const matched = editorGlyphs(near, [searchBand], target);
    if (matched?.length) {
      const out = [];
      for (const g of matched) {
        const last = out.at(-1);
        if (last && sameRow(last, g) && g.x >= last.x - 4 * zoom) {
          const x1 = Math.min(last.x, g.x), y1 = Math.min(last.y, g.y);
          const x2 = Math.max(last.x + last.w, g.x + g.w), y2 = Math.max(last.y + last.h, g.y + g.h);
          last.x = x1; last.y = y1; last.w = x2 - x1; last.h = y2 - y1;
        } else {
          out.push({ x: g.x, y: g.y, w: g.w, h: g.h });
        }
      }
      if (out.length) return out;
    }
  }
  // 정확한 문구 일치가 없으면 캐럿과 같은 시각 줄의 런을 합쳐 표시한다.
  const rowRuns = near.filter(g => sameRow(g, caret) && g.x + g.w >= caret.x - 2 * zoom);
  if (!rowRuns.length) return [];
  const x1 = Math.max(caret.x, Math.min(...rowRuns.map(g => g.x)));
  const y1 = Math.min(...rowRuns.map(g => g.y));
  const x2 = Math.max(...rowRuns.map(g => g.x + g.w));
  const y2 = Math.max(...rowRuns.map(g => g.y + g.h));
  return x2 > x1 + 2 ? [{ x: x1, y: y1, w: x2 - x1, h: y2 - y1 }] : [];
}

// 편집기가 합성한 글줄을 작게 보관한다. 이동·삭제 글자에는 원래 글꼴, 밑줄, 색이 그대로 남고
// 새 글자를 잠시 가리는 바탕도 표 셀이나 쪽의 실제 색을 따른다. 읽을 수 없는 캔버스는 조판 서식으로 그린다.
export function captureGlyphRuns(v, glyphs) {
  if (!glyphs?.length) return glyphs;
  const content = v.content.getBoundingClientRect(), box = v.box.getBoundingClientRect();
  const pages = [...v.content.querySelectorAll('canvas.document-page-canvas, canvas[data-rhwp-overlay-page]')]
    .map(canvas => ({canvas, rect:canvas.getBoundingClientRect()}))
    .filter(({rect}) => rect.width && rect.height && rect.right > box.left && rect.left < box.right && rect.bottom > box.top && rect.top < box.bottom)
    .sort((a,b) => Number(a.canvas.style.zIndex) - Number(b.canvas.style.zIndex));
  if (!pages.length) return glyphs;
  const runs = new Map();
  for (const g of glyphs) {
    const x = content.left + g.x, y = content.top + g.y;
    if (x+g.w <= box.left || x >= box.right || y+g.h <= box.top || y >= box.bottom) continue;
    if (!runs.has(g.style)) runs.set(g.style, []);
    runs.get(g.style).push(g);
  }
  for (const run of runs.values()) {
    const first = run[0], last = run.at(-1);
    const left = content.left + first.x, top = content.top + first.y;
    const width = last.x + last.w - first.x, height = first.h;
    if (!(width > 0 && height > 0)) continue;
    const scale = Math.min(2, v.doc.defaultView.devicePixelRatio || 1, 4096/width, 512/height);
    const canvas = v.doc.createElement('canvas');
    canvas.width = Math.ceil(width*scale); canvas.height = Math.ceil(height*scale);
    try {
      const ctx = canvas.getContext('2d', {willReadFrequently:true});
      ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height);
      for (const page of pages) {
        const r = page.rect, src = page.canvas;
        const x1=Math.max(left,r.left), x2=Math.min(left+width,r.right);
        const y1=Math.max(top,r.top), y2=Math.min(top+height,r.bottom);
        if (x2<=x1 || y2<=y1) continue;
        ctx.drawImage(src,(x1-r.left)*src.width/r.width,(y1-r.top)*src.height/r.height,
          (x2-x1)*src.width/r.width,(y2-y1)*src.height/r.height,(x1-left)*scale,(y1-top)*scale,(x2-x1)*scale,(y2-y1)*scale);
      }
      const pixels = ctx.getImageData(0,0,canvas.width,canvas.height);
      for (const g of run) {
        const x = Math.max(0,Math.round((g.x-first.x)*scale));
        const end = Math.min(canvas.width,Math.round((g.x-first.x+g.w)*scale));
        if (end > x) g.raster = () => glyphRaster(v.doc,pixels,x,end);
      }
    } catch { /* 캔버스의 픽셀 읽기가 제한된 문서 */ }
  }
  return glyphs;
}

function glyphRaster(doc, line, x1, x2) {
  const width = x2-x1, height = line.height;
  const counts = new Map();
  let paper = 0xffffff, max = 0;
  for (let y=0; y<height; y+=2) for (let x=x1; x<x2; x+=2) {
    const i = (y*line.width+x)*4, p = line.data;
    const rgb = p[i]*65536+p[i+1]*256+p[i+2];
    const count = (counts.get(rgb) || 0)+1;
    counts.set(rgb,count);
    if (count>max) { paper=rgb; max=count; }
  }
  const color = '#'+paper.toString(16).padStart(6,'0');
  return {paper:color, copy() {
    const canvas = doc.createElement('canvas');
    canvas.width=width; canvas.height=height;
    const ctx=canvas.getContext('2d'), copy=ctx.createImageData(width,height);
    let ink=false;
    for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
      const i=(y*line.width+x1+x)*4, j=(y*width+x)*4, p=line.data;
      if (p[i]*65536+p[i+1]*256+p[i+2]===paper) continue;
      copy.data.set(p.subarray(i,i+4),j); ink=true;
    }
    if (!ink) return null;
    ctx.putImageData(copy,0,0);
    return canvas;
  }};
}
