import { lcsPairs } from '../refmap.js';
import { clamp, play, tr, travelMs } from './geometry.js';

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ko', { granularity: 'grapheme' }) : null;
export const graphemes = text => segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text);
const MAX_LCS_CELLS = 480 * 480;

// 표시 순서의 공통 부분을 먼저 짝짓는다. 순서가 바뀐 글자는 남은 같은 글자와 한 번씩만 짝짓는다.
export function matchGlyphs(before, after) {
  const same = (a, b) => a.text === b.text;
  let head = 0, tail = 0;
  const common = Math.min(before.length, after.length);
  while (head < common && same(before[head], after[head])) head++;
  while (tail < common - head && same(before.at(-1-tail), after.at(-1-tail))) tail++;
  const pairs = Array.from({ length: head }, (_, i) => [i, i]);
  if ((before.length-head-tail) * (after.length-head-tail) <= MAX_LCS_CELLS) {
    const middle = lcsPairs(before.slice(head, before.length-tail), after.slice(head, after.length-tail), same);
    for (const [i, j] of middle) pairs.push([head+i, head+j]);
  }
  for (let k = tail; k > 0; k--) pairs.push([before.length-k, after.length-k]);
  const used = new Set(pairs.map(([i]) => i));
  const byNew = new Map(pairs.map(([i, j]) => [j, i]));
  const spare = new Map();
  before.forEach((g, i) => {
    if (used.has(i)) return;
    if (!spare.has(g.text)) spare.set(g.text, []);
    spare.get(g.text).push(i);
  });
  for (const ids of spare.values()) ids.reverse();
  after.forEach((g, j) => {
    if (byNew.has(j)) return;
    const i = spare.get(g.text)?.pop();
    if (i != null) { byNew.set(j, i); used.add(i); }
  });
  return { byNew, removed: before.filter((_, i) => !used.has(i)) };
}

// 같은 시각 줄인지 판정: 글씨 크기가 섞인 한 줄(예: 10pt+24pt)도 줄바꿈으로 오인하지 않고 한 기준선으로 묶는다.
export function sameVisualLine(a, b) {
  if (!a || !b) return false;
  const aBot = a.y + a.h, bBot = b.y + b.h;
  const overlap = Math.min(aBot, bBot) - Math.max(a.y, b.y);
  const minH = Math.min(a.h, b.h);
  if (!(minH > 0)) return Math.abs(a.y - b.y) < 3;
  return overlap > minH * 0.25 && Math.abs(aBot - bBot) <= Math.max(8, minH * 0.75);
}

// 시각 줄 단위로 공통 바닥(lineBottom)·줄 높이(lineH)를 계산해 글씨 크기가 달라도 밑줄이 한 직선으로 정렬되게 한다.
function annotateVisualLines(glyphs) {
  const lines = [];
  for (const g of glyphs) {
    const line = lines.at(-1);
    const prev = line?.at(-1);
    if (prev && sameVisualLine(prev, g) && g.x >= prev.x - Math.max(2, prev.w * 0.5)) {
      line.push(g);
    } else {
      lines.push([g]);
    }
  }
  for (const line of lines) {
    let top = Infinity, bot = -Infinity;
    for (const g of line) {
      if (g.y < top) top = g.y;
      if (g.y + g.h > bot) bot = g.y + g.h;
    }
    const lineH = Math.max(1, bot - top);
    for (const g of line) { g.lineTop = top; g.lineBottom = bot; g.lineH = lineH; }
  }
  return glyphs;
}

export function typingTimes(glyphs, speed = 1) {
  let total = 0;
  const starts = glyphs.map((g, i) => {
    const start = total;
    total += /[.!?。！？,，]/u.test(g.text) ? 110 : /\s/u.test(g.text) ? 67 : 48 + (i % 3) * 5;
    if (glyphs[i+1] && !sameVisualLine(g, glyphs[i+1])) total += 90;
    return start;
  });
  const scale = Math.min(1, 3400 / Math.max(1, total)) / speed;
  return { starts: starts.map(t => t * scale), duration: total * scale };
}

// 자동 반영 뒤 새 판만 보이는 경우, 두 문자열에 공통인 글자는 최종 위치에 두고 새 글자만 입력한다.
export function typingFromFinal(original, glyphs) {
  const old = graphemes(original).map(text => ({ text }));
  const before = [], byNew = new Map();
  for (const j of matchGlyphs(old, glyphs).byNew.keys()) {
    byNew.set(j, before.length);
    before.push(glyphs[j]);
  }
  return { before, glyphs, matches:{ byNew, removed:[] }, morph:false };
}

// 큰 배율에서는 한 문장도 화면보다 길다. 문장 맨 앞 대신 실제 교체·삭제 지점을 보여 준다.
export function textFocus(before, after, matches) {
  const added = after.filter((_,j) => !matches.byNew.has(j));
  const changed = added.length ? added : matches.removed.length ? matches.removed : after.filter((g,j) => {
    const old = before[matches.byNew.get(j)];
    return old && Math.hypot(old.x-g.x,old.y-g.y) >= .65;
  });
  const first = changed[0];
  if (!first) return null;
  const row = changed.filter(g => sameVisualLine(first, g));
  const left = row.reduce((x,g) => Math.min(x,g.x),first.x);
  const right = row.reduce((x,g) => Math.max(x,g.x+g.w),first.x+first.w);
  const top = row.reduce((y,g) => Math.min(y,g.y),first.y);
  const bottom = row.reduce((b,g) => Math.max(b,g.y+g.h),first.y+first.h);
  return {x:left,y:top,w:right-left,h:bottom-top};
}

export const TEXT_CSS = `
.cfx-text-stage { position:absolute; left:0; top:0; width:0; height:0; pointer-events:none; z-index:3; }
.cfx-text-stage > * { position:absolute; display:block; box-sizing:border-box; pointer-events:none; margin:0; padding:0; border:0; }
.cfx-g > .cfx-wash.cfx-wash-text { z-index:4; }
.cfx-glyph-copy { white-space:pre; transform-origin:0 0; }
.cfx-writing-underline { left:0; top:0; height:1.5px; border-radius:2px; background:var(--cfx-writing-ink, var(--cfx-accent, rgb(var(--cfx-rgb,124,92,255)))); opacity:0; }
.cfx-cur.cfx-writing { width:1.5px; background:var(--cfx-accent, rgb(var(--cfx-rgb,124,92,255))); border-radius:1px; filter:none !important; }
.cfx-cur.cfx-writing > * { visibility:hidden; }
`;
// 이중 레이어(2026-11-30 사용자 지시 — "바탕색을 걷어내는 부분과 덮개 시각 레이어가 걷어내는 부분이 둘 다 필요"):
// 아래층 = 글자 가리개(문서 바탕색, cfx-text-stage — 글자마다 열린다), 위층 = 테마 덮개(cfx-wash-text — 아래 spans 를 따라 걷힌다).
// 덮개는 바뀌는 글자가 놓인 시각 줄 조각만 덮는다. 타이핑은 조각마다 글자가 나타나는 시각에 그 글자 오른쪽 끝까지 걷혀
// 앞머리가 캐럿 바로 앞(다음 글자 자리)을 지난다 → 아직 칠 자리 = 테마 덮개, 캐럿 앞 한 글자 = 바탕색, 친 글 = 실제 글.
// 모핑만 켰을 때는 조각마다 글자가 미끄러지는 시간(glide) 동안 왼쪽부터 걷힌다.
const PEEL_LEAD = 24;   // ms — 한 화면 틀(16.7ms)보다 조금 길게
export function coverSpans({ typing, added, changed, gone, timing, glide, lead, speed = 1 }) {
  const spans = [];
  // 빈칸 글자(줄 끝 줄바꿈 자리의 공백 등)는 덮개 자리에 넣지 않는다 — 그 상자는 줄 오른쪽 끝을 넘을 수 있다(실측 6.7px)
  const ink = g => !/^\s*$/u.test(g.text ?? '');
  const boxOf = (list, a, b) => {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (let k = a; k <= b; k++) {
      const g = list[k];
      if (!ink(g)) continue;
      const top = g.lineTop ?? g.y, bot = g.lineBottom ?? (g.y + g.h);
      x1 = Math.min(x1, g.x); y1 = Math.min(y1, top); x2 = Math.max(x2, g.x + g.w); y2 = Math.max(y2, bot);
    }
    return x1 === Infinity ? null : { x:x1, y:y1, w:Math.max(2, x2-x1), h:Math.max(4, y2-y1) };
  };
  // 같은 시각 줄이고 글자 사이가 가까우면 한 조각(줄이 바뀌거나 멀리 떨어진 새 글은 다른 조각)
  const cut = (list, near, flush) => {
    let a = 0;
    for (let i = 1; i < list.length; i++) {
      const p = list[i-1], c = list[i], gap = c.x - (p.x + p.w);
      if (!(sameVisualLine(p, c) && gap >= -Math.max(4, p.w * .6) && gap <= near(p))) { flush(a, i-1); a = i; }
    }
    if (list.length) flush(a, list.length-1);
  };
  if (typing && added.length) {
    cut(added, p => Math.max(28, (p.lineH ?? p.h) * 1.6), (a, b) => {
      const box = boxOf(added, a, b);
      if (!box) return;   // 빈칸뿐인 조각은 덮지 않는다
      // 덮개는 조각 첫 글자보다 PEEL_LEAD 먼저 걷히기 시작해 그 글자가 나타나는 순간 이미 그 글자 끝에 있다
      // (같은 시각에 시작하면 그 직후 몇 ms 의 프레임에서 첫 글자가 덮인 채 나타난다 — 실측 한 프레임 −12px)
      const typeAt = lead + timing.starts[a];
      const early = Math.min(PEEL_LEAD / speed, typeAt);
      const delayMs = typeAt - early;
      const finishMs = lead + (timing.starts[b+1] ?? timing.duration);
      const span = Math.max(1, finishMs - delayMs);
      const steps = []; let prev = -1;
      for (let k = a; k <= b; k++) {
        const off = clamp((timing.starts[k] - timing.starts[a] + early) / span, 0, .995);
        if (off <= prev + .001) continue;
        prev = off;
        steps.push({ offset:off, pct:clamp(((added[k].x + added[k].w - box.x) / box.w) * 100, 0, 100) });
      }
      // 타이핑 조각의 시간은 글자 시계 그대로(하한을 두면 1~2글자 조각이 늘어나 캐럿보다 한 글자 늦게 걷힌다 — 실측 −13.7px)
      spans.push({ ...box, delayMs, durMs:Math.max(1, finishMs - delayMs), steps, typing:true });
    });
  } else {
    const list = changed.length ? changed : gone;
    let n = 0;
    cut(list, p => Math.max(36, (p.lineH ?? p.h) * 2.2), (a, b) => {
      const box = boxOf(list, a, b);
      if (!box) return;
      spans.push({ ...box, delayMs:Math.min(n++, 6) * (44 / speed), durMs:Math.max(280, glide), steps:[], typing:false });
    });
  }
  return spans;
}

const relative = (g, o) => ({ ...g, x:g.x-o.x, y:g.y-o.y });
const tip = (g, end = false) => ({ x:g.x + (end ? g.w : 0), y:(g.lineBottom ?? (g.y + g.h)) + 1 });

// 최종 문서 위에서 바뀐 글자만 가린다. 제자리의 글자는 원래 DOM/캔버스가 계속 그린다.
export function prepareTextTransition(parent, before, after, { origin = {x:0,y:0}, viewport, follow, typing = false, morph = false, speed = 1, matches } = {}) {
  if (!before || !after) return null;
  if (!typing && !morph) return null;
  before = annotateVisualLines(before.map(g => relative(g, origin)));
  after = annotateVisualLines(after.map(g => relative(g, origin)));
  const visible = g => !viewport || ((follow || (g.x+origin.x+g.w>viewport.x && g.x+origin.x<viewport.x+viewport.w)) &&
    g.y+origin.y+g.h>viewport.y && g.y+origin.y<viewport.y+viewport.h);
  const byNew = matches?.byNew || matchGlyphs(before, after).byNew;
  const kept = new Set(byNew.values());
  const removed = before.filter((_,i) => !kept.has(i));
  const doc = parent.ownerDocument, stage = doc.createElement('div');
  stage.className = 'cfx-text-stage'; stage.dataset.effect = typing ? 'typing' : 'morph';
  stage.setAttribute('aria-hidden', 'true');
  const visuals = new WeakMap();
  function visual(g) {
    if (g.raster && !visuals.has(g)) visuals.set(g,g.raster());
    return visuals.get(g);
  }
  function element(g, copy, kind) {
    const pixels = copy && visual(g)?.copy();
    const el = pixels || doc.createElement('span');
    el.dataset.motionGlyph = kind;
    Object.assign(el.style, { left:g.x+'px', top:g.y+'px', width:g.w+'px', height:g.h+'px' });
    if (copy) {
      el.className = 'cfx-glyph-copy';
      if (!pixels) {
        Object.assign(el.style, g.style);
        el.style.lineHeight = g.h+'px';
        el.textContent = g.text;
      }
    } else el.style.background = g.paper || visual(g)?.paper || 'var(--doc-paper,#fff)';
    return el;
  }
  const masks = [], copies = [], added = [], moves = [];
  const changed = [];
  after.forEach((g, j) => {
    if (!visible(g)) return;
    const source = before[byNew.get(j)];
    if (source && !morph) return;
    const prev = source && visible(source) ? source : null;
    if (prev && Math.hypot(prev.x-g.x,prev.y-g.y) < .65 && Math.abs(prev.w-g.w) < .65) return;
    changed.push(g);
    if (!prev) { added.push(g); return; }
    const mask = element(g, false, 'destination');
    masks.push(mask);
    const node = element(g, true, 'move');
    const dx = prev.x-g.x, dy = prev.y-g.y;
    const start = tr({x:dx,y:dy});
    node.style.transform = start;
    copies.push(node);
    moves.push({node, mask, start, distance:Math.hypot(dx,dy)});
  });
  // 긴 삽입은 같은 줄의 연속 글자를 한 가리개에 묶는다. 실제 글자 경계마다 한 칸씩 연다.
  const groups = [];
  for (const g of added) {
    const last = groups.at(-1), prev = last?.glyphs.at(-1);
    const paper = g.paper || visual(g)?.paper;
    if (added.length > 80 && prev && prev.y === g.y && prev.h === g.h && last.paper === paper && Math.abs(prev.x+prev.w-g.x)<.55) {
      last.glyphs.push(g);
    } else groups.push({glyphs:[g], paper});
  }
  for (const group of groups) {
    const first=group.glyphs[0], last=group.glyphs.at(-1);
    group.mask=element({...first, paper:group.paper, raster:null, w:last.x+last.w-first.x},false,'add');
    masks.push(group.mask);
  }
  const gone = morph ? removed.filter(g => visible(g) && g.text.trim()) : [];
  const exits = gone.map(g => element(g, true, 'remove'));
  if (!masks.length && !exits.length) return null;
  stage.append(...masks, ...copies, ...exits);
  parent.append(stage);
  const first = (typing && added[0]) || changed[0] || gone[0];
  const last = (typing && added.at(-1)) || changed.at(-1) || gone.at(-1);
  const start = tip(first), end = tip(last,true);
  // 글자 가리개(바탕색)와 같은 시계 — 테마 덮개(spans)도 이 값으로 걷는다(2026-11-30 이중 레이어)
  const timing = typingTimes(added, speed);
  const glide = clamp(360 + moves.reduce((max,m) => Math.max(max,m.distance),0) * .45, 360, 820) / speed;
  const lead = (exits.length || moves.length ? 125 : 45) / speed;
  const spans = coverSpans({ typing, added, changed, gone, timing, glide, lead, speed });
  let followFrame;
  const remove = () => { if (followFrame != null) doc.defaultView.cancelAnimationFrame(followFrame); stage.remove(); };
  return { start, end, remove, spans, duration: typing && added.length ? lead + timing.duration : Math.max(280, glide),
  // peel: 테마 덮개를 걷는 함수(선택). 글자 가리개를 여는 일과 같은 틱에 시작해야 캐럿과 덮개 앞머리가 맞는다
  async reveal(cursor, peel = null) {
    const jobs = [];
    let tracker = cursor;
    if (peel) { try { const job = peel(); if (job) jobs.push(Promise.resolve(job).catch(() => {})); } catch { /* 덮개만 실패 — 글자는 그대로 */ } }
    for (const node of exits) jobs.push(play(node, [{opacity:1}, {opacity:0,transform:'translateY(-.12em)'}], {duration:200/speed}));
    for (const m of moves) {
      jobs.push(play(m.node, [{ transform:m.start }, { transform:'none' }], {duration:glide}).then(() => { m.node.remove(); m.mask.remove(); }));
    }
    let index = 0;
    for (const {glyphs,mask} of groups) {
      const firstGlyph=glyphs[0];
      const delay=lead + (typing ? timing.starts[index] : Math.min(index,12)*12/speed);
      if (typing && glyphs.length>1) {
        const start=timing.starts[index], finish=timing.starts[index+glyphs.length] ?? timing.duration;
        const frames=glyphs.map((g,i) => ({offset:(timing.starts[index+i]-start)/(finish-start),
          clipPath:`inset(0 0 0 ${g.x+g.w-firstGlyph.x}px)`, easing:'steps(1,end)'}));
        frames.push({offset:1,clipPath:'inset(0 0 0 100%)'});
        // 지연 동안 첫 글자까지 미리 열리지 않도록 원래 CSS 가시성을 유지한다.
        jobs.push(play(mask,frames,{delay,duration:finish-start,easing:'linear',fill:'forwards'}));
      } else jobs.push(play(mask,[{opacity:1},{opacity:0}],{delay,duration:typing?1:250/speed,easing:'linear',fill:'both'}));
      index += glyphs.length;
    }
    if (typing && added.length) {
      // 글자가 실제로 나타나는 시각에 그 글자의 아래쪽으로 옮긴다. 줄 사이를 가로지르는 보간은 하지 않는다.
      const writingFrames = frame => {
        const keys = added.map((g,i) => ({ ...frame(g), offset:timing.starts[i]/timing.duration, easing:'steps(1,end)' }));
        return [...keys, { ...keys.at(-1), offset:1 }];
      };
      const writingTime = { delay:lead, duration:timing.duration, easing:'linear' };
      if (cursor) {
        cursor.classList.add('cfx-writing');
        const firstH = first.h;
        const firstBottom = first.lineBottom ?? (first.y + first.h);
        cursor.style.width = `${clamp(firstH * 0.08, 1.5, 2.8).toFixed(1)}px`;
        cursor.style.height = firstH+'px';
        cursor.style.marginTop = -(firstBottom - first.y + 1)+'px';
        jobs.push(play(cursor, writingFrames(g => {
          const b = g.lineBottom ?? (g.y + g.h);
          return {
            transform: tr(tip(g, true)),
            width: `${clamp(g.h * 0.08, 1.5, 2.8).toFixed(1)}px`,
            height: g.h+'px',
            marginTop: -(b - g.y + 1)+'px',
          };
        }), writingTime));
      }
      if (parent.dataset.fxTheme) {
        const line = doc.createElement('i'); line.className = 'cfx-writing-underline'; stage.append(line);
        jobs.push(play(line, writingFrames(g => ({
          transform: tr(tip(g)),
          width: g.w+'px',
          height: `${clamp((g.lineH ?? g.h) * 0.09, 1.5, 3.2).toFixed(1)}px`,
          opacity: 1,
        })), writingTime));
        tracker ||= line;
      }
    } else if (cursor) {
      jobs.push(play(cursor, [{transform:tr(start)}, {transform:tr(end)}], {duration:travelMs(start,end,'sweep')/speed}));
    }
    // 타이머와 합성기의 진행은 느린 기기에서 어긋날 수 있다. 확대 화면의 줄바꿈은
    // 실제로 그리는 캐럿이 가로 경계를 통과하는 프레임에서만 따라간다.
    const gap = viewport && Math.min(20,viewport.w*.08);
    let left = viewport?.x;
    const track = x => {
      if (x >= left+gap && x <= left+viewport.w-gap) return;
      const next = Math.max(0,x-viewport.w/2);
      if (Math.abs(next-left)>.5) left = follow(next) ?? next;
    };
    const crosses = follow && viewport && changed.some(g => g.x+origin.x < left+gap || g.x+origin.x+g.w > left+viewport.w-gap);
    if (crosses && tracker) {
      const frame = () => {
        if (!stage.isConnected || !tracker.isConnected) return;
        const position = tracker.getBoundingClientRect();
        if (tracker === cursor || position.width) track(position.left-stage.getBoundingClientRect().left+origin.x);
        followFrame = doc.defaultView.requestAnimationFrame(frame);
      };
      followFrame = doc.defaultView.requestAnimationFrame(frame);
    }
    try {
      await Promise.all(jobs);
      if (crosses && stage.isConnected) track(end.x+origin.x);
    } finally { remove(); }
    return end;
  } };
}

// HTML 미리보기는 줄바꿈·강조 서식을 포함한 실제 글자 범위를 브라우저에 묻는다.
export function domGlyphs(element, relativeTo) {
  const doc = element.ownerDocument, origin = relativeTo.getBoundingClientRect();
  const walk = doc.createTreeWalker(element, 4), range = doc.createRange(), out = [];
  for (let text; (text=walk.nextNode());) {
    const parent = text.parentElement, cs = doc.defaultView.getComputedStyle(parent);
    let paper = 'transparent';
    for (let el=parent; el && ['transparent','rgba(0, 0, 0, 0)'].includes(paper); el=el.parentElement) paper = doc.defaultView.getComputedStyle(el).backgroundColor;
    const zoom = (parent.currentCSSZoom || 1) / (relativeTo.currentCSSZoom || 1);
    const style = {fontFamily:cs.fontFamily,fontWeight:cs.fontWeight,fontSize:parseFloat(cs.fontSize)*zoom+'px',
      fontStyle:cs.fontStyle,color:cs.color,letterSpacing:cs.letterSpacing,textDecoration:cs.textDecoration};
    let offset=0;
    for (const part of graphemes(text.data)) {
      range.setStart(text,offset); offset+=part.length; range.setEnd(text,offset);
      const r=range.getBoundingClientRect();
      if (r.width && r.height) out.push({text:part,x:r.left-origin.left,y:r.top-origin.top,w:r.width,h:r.height,style,paper});
    }
  }
  return out;
}
