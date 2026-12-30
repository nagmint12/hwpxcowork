// [hwpx-cowork] 2026-12-28 디자인 쪽(카드뉴스·포스터·보고서 표지): 종이 전체를 덮는 바탕 위에 도형·그림·글을 얹은 쪽.
//   보통 쪽 해석(page.js structure)은 맞닿은 상자를 한 표로 묶는다 — 카드뉴스는 바탕 상자까지 묶여 쪽 크기 표가 되고, 그 표가 다음 쪽 표와 이어져
//   126행 × 112열(5쪽 높이) 표 하나가 되면서 떠 있는 개체가 한 쪽에 몰렸다. 여기서는 바탕·상자·도형을 PDF 그리기 차례 그대로 그리기 개체로 두고,
//   줄·칸이 고르게 찬 것만 표로, 옆에 다른 글이 없는 글 줄은 본문 문단으로, 나머지 글은 글상자로 만든다.
import { clusters, touches } from './vector.js';
import { buildLines } from './text.js';
import { structure, tidy, topOf, lineOf, drawnDots } from './page.js';

const width = b => b.x1 - b.x0, height = b => b.y1 - b.y0;
const meet = (a, b) => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const bbox = l => ({ x0: Math.min(...l.map(o => o.x0)), y0: Math.min(...l.map(o => o.y0)), x1: Math.max(...l.map(o => o.x1)), y1: Math.max(...l.map(o => o.y1)) });
const isWhite = c => /^#F[EF]F[EF]F[EF]$/i.test(c || '');
const plain = s => [...String(s || '').replace(/\s/g, '')].length;

/** 종이를 통째로 덮는 색 상자·그러데이션·그림이 있나(흰 상자는 세지 않는다 — 여러 프로그램이 흰 종이를 먼저 칠한다) */
export function hasCover(p) {
  const big = b => width(b) >= 0.97 * p.width && height(b) >= 0.97 * p.height;
  const paper = { x0: 0, y0: 0, x1: p.width, y1: p.height };
  return p.boxes.some(b => b.fill && !isWhite(b.fill) && (b.alpha ?? 1) >= 0.5 && big(meet(b, paper))) ||
    p.arts.some(a => a.grad && !a.grad.mask && big(meet(a.box, paper)));
}
/** 종이 왼쪽 끝에서 오른쪽 끝까지 닿고 위나 아래 끝에 붙은 색 띠 */
const hasBleed = p => p.boxes.some(b => b.fill && !isWhite(b.fill) && b.x0 <= 50 && b.x1 >= p.width - 50 && (b.y0 <= 50 || b.y1 >= p.height - 50) && height(b) >= 0.08 * p.height);
/** 디자인 문서: 쪽 절반 이상이 종이를 덮는 바탕을 가진 묶음 */
export function isDesignDoc(pages) { return pages.length > 0 && pages.filter(hasCover).length >= 0.5 * pages.length; }
/** [hwpx-cowork] 2026-12-29 발표 프로그램이 만든 PDF 인가(만든 프로그램 이름) — 슬라이드는 모든 것이 제자리인 매체라 흰 바탕이어도 디자인 문서로 푼다. 본문으로 흘리면 옆에 놓인 표·상자가 아래로 쌓여
 *  쪽이 넘치고(만족도 보고 16장 → 18쪽) 쪽을 두르는 둥근 틀이 내용 전체를 담은 표가 되어 옆으로 밀렸다(카드뉴스 11·15쪽) */
export const isSlideDoc = meta => /power\s?point|keynote|impress|google slides|한쇼|hanshow|\bcanva\b/i.test(`${meta?.Creator || ''} ${meta?.Producer || ''}`);
/** 정사각~4:5 종이인가 */
export const cardSheet = p => p.width > 0.78 * p.height && p.width < 1.3 * p.height;
/** [hwpx-cowork] 2026-12-30 카드뉴스 묶음(HWPX): 정사각~4:5 종이(가로 ÷ 세로 0.78~1.3 — A4 0.71·레터 0.77·가로 A4 1.41 은 아니다)이고, 쪽 절반 이상이 종이를 덮는 바탕·색 띠를 가졌거나 보통 해석이 쪽을 거의 덮는 표(가로·세로 0.9 넘게)를
 *  만든 것. 바탕이 색이 아니라 그림·테두리인 카드(카드뉴스 — 표가 쪽의 0.99 × 0.97)는 종이 크기 표 기준(0.97)에 23 HU 모자라 보통 문서로 풀렸고, 네 쪽의 표가 한 표로 이어져 개체가 옆 쪽으로 몰렸다.
 *  parse = 쪽 → 보통 해석 결과(쪽을 바꾸지 않게 사본으로 부른다) */
export function isCardDoc(pages, parse) {
  if (!pages.length || !pages.every(cardSheet)) return false;
  const full = p => { let s; try { s = parse(p); } catch { return false; } return s.tables.some(t => width(t) >= 0.9 * p.width && height(t) >= 0.9 * p.height); };
  return pages.filter(p => isDesignPage(p) || full(p)).length >= 0.5 * pages.length;
}
/** [hwpx-cowork] 2026-12-30 바탕 띠까지 표가 된 인포그래픽 쪽(HWPX): 삽화가 많은 쪽(isInfographic)에서 종이 폭을 꽉 채운 표들이 종이 높이의 절반을 넘는다 — 띠·지도·막대가 칸이 되어 그림을 덮고, 종이 아래 끝에 닿은 표 뒤의
 *  받침 줄(1pt)이 갈 곳이 없어 빈 쪽이 하나 생겼다(인포그래픽 1 → 2쪽). s = 보통 해석 결과 */
export const isPosterPage = (p, s) => s.tables.reduce((n, t) => n + (width(t) >= 0.97 * p.width ? height(t) : 0), 0) >= 0.5 * p.height && isInfographic(p, s);
/** 해석이 쪽의 목록을 바꿔도 원본이 그대로이게 */
export const rawCopy = raw => ({ ...raw, chars: [...raw.chars], rules: [...raw.rules], boxes: [...raw.boxes], arts: [...raw.arts], images: [...raw.images], rot: [...raw.rot], diags: [...raw.diags], hatches: [...raw.hatches], shapes: [...raw.shapes] });
export const isDesignPage = p => hasCover(p) || hasBleed(p);
/** [hwpx-cowork] 2026-12-30 떨어진 상자들을 억지로 이은 표인가: 표 넓이의 1/3 넘게가 상자 사이의 틈(글도 칠도 없고 테두리가 두 변 아래인 칸)이다. 조직도·목표 체계도처럼 상자를 띄워 놓고 선으로 이은 그림이 이렇게 된다.
 *  칸마다 줄 하나씩 갈려 글이 겹친다(시험 문서 201쪽: 상자 50개 → 70행 33열). 실측: 쪽의 1/4 을 넘는 표 1,129개 가운데 틈이 1/3 을 넘는 것은 1% 남짓이고, 보통 표는 0.2 를 거의 넘지 않는다 */
export function looseTable(t) {
  let all = 0, gap = 0; for (const c of t.cells) { const a = (c.x1 - c.x0) * (c.y1 - c.y0), n = ['l', 'r', 't', 'b'].filter(k => c.borders?.[k]).length; all += a; if (!c.fill && !c.hatch && !c.texts?.length && n <= 2) gap += a; }
  return all > 0 && gap > all / 3;
}
/** [hwpx-cowork] 2026-12-30 세로 인포그래픽(PPTX 만): 삽화·도표가 쪽의 뜻을 나르는 쪽. 보통 해석은 맞닿은 색 상자를 쪽 크기 표로 묶어 도넛·사람 그림을 가리고 숫자를 칸에 밀어 넣었다.
 *  기준은 실측: 보고서 44개 660쪽 가운데 99% 가 곡선 도안 50개 아래. 쪽마다 같은 장식이 깔린 보고서(문해교육 기본계획 — 곡선 50~100)는 걸리지 않게, 곡선이 아주 많거나 해석이 쪽 크기 표로 뭉친 때만. s = 보통 해석 결과 */
export function isInfographic(p, s) {
  const curved = p.arts.filter(a => a.subs?.some(z => z.segs.some(g => g.t === 'C'))).length, W = p.width, H = p.height;
  const big = Math.max(0, ...s.tables.map(t => (t.x1 - t.x0) * (t.y1 - t.y0) / (W * H)));
  // 값 동그라미·둥근 막대가 가득한 쪽(둥근 상자 + 도형 100개 넘게 — 보고서 660쪽에는 하나도 없다): 색이 적어도 인포그래픽(인포그래픽 셋: 동그라미 속 숫자가 표 칸에 눌려 깨졌다)
  const beads = p.shapes.length + p.boxes.filter(b => b.radius).length >= 100;
  // 표 넓이만 보면 곁의 띠 하나가 어느 쪽에 드느냐로 판정이 뒤집힌다(같은 쪽이 0.62 ↔ 0.55) — 쪽의 1/4 을 넘는 표가 떨어진 상자들을 이은 것이면 크기와 관계없이 도형으로 푼다
  const loose = s.tables.some(t => (t.x1 - t.x0) * (t.y1 - t.y0) >= 0.25 * W * H && looseTable(t));
  if (curved < 25 || !(curved >= 120 || big >= 0.6 || beads || loose)) return false;
  const vivid = c => { if (!/^#[0-9A-F]{6}$/i.test(c || '')) return false; const v = [1, 3, 5].map(q => parseInt(c.slice(q, q + 2), 16)); return Math.max(...v) - Math.min(...v) > 24; }, white = c => /^#F.F.F.$/i.test(c || '');
  if (new Set([...p.boxes, ...p.arts, ...p.shapes].map(o => o.fill).filter(vivid)).size < (beads ? 4 : 8)) return false;
  if (loose) return true;   // 상자 사이가 빈 그림이라 아래의 '칠한 넓이'로는 재지 못한다. 곡선 25개·색 8가지는 그대로 본다 — 틈 많은 보통 표(제안요청서·안내서)는 색이 4가지 아래다
  const G = 40, cell = [new Uint8Array(G * G), new Uint8Array(G * G)];
  const mark = (b, i) => { for (let y = Math.max(0, Math.floor(b.y0 / H * G)); y < Math.min(G, Math.ceil(b.y1 / H * G)); y++) for (let x = Math.max(0, Math.floor(b.x0 / W * G)); x < Math.min(G, Math.ceil(b.x1 / W * G)); x++) cell[i][y * G + x] = 1; };
  for (const b of p.boxes) if (b.fill && !white(b.fill)) mark(b, 0);
  for (const a of p.arts) mark(a.box, 1);
  return (cell[0].reduce((n, v) => n + v, 0) + cell[1].reduce((n, v) => n + v, 0)) / (G * G) >= 0.4;
}
/** 보통 해석이 쪽 크기 표를 만들었나 — 표지처럼 바탕까지 칸이 된 쪽 */
export function paperTable(s, W, H) { return s.tables.some(t => t.x1 - t.x0 >= 0.97 * W && t.y1 - t.y0 >= 0.97 * H); }

/**
 * 디자인 쪽 → { tables, lines, floats }(page.js structure 와 같은 꼴). flowText=false 면 본문 문단을 만들지 않는다(보통 문서에 낀 표지).
 */
export async function designStructure(page, { flowText = true, splitPaper = false, strict = false, cards = false } = {}) {
  // [hwpx-cowork] 2026-12-30 네 귀의 둥글기가 크게 다른 상자·둥근 도형으로 어림한 모양(수액 주머니·물방울)은 그린 윤곽 그대로 — 한 반지름의 둥근 사각형으로 두면 원이 되어 위쪽 글의 바탕이 사라졌다(인포그래픽). PPTX 는 부르는 쪽(pptx.js)이 먼저 바꾼다
  if (cards) {
    const one = o => o.src?.subs?.length === 1, odd = page.boxes.filter(b => b.uneven && one(b)), loose = page.shapes.filter(q => q.loose && one(q));
    if (odd.length) page.boxes = page.boxes.filter(b => !odd.includes(b)); if (loose.length) page.shapes = page.shapes.filter(q => !loose.includes(q));
    if (odd.length || loose.length) page.arts = [...page.arts, ...[...odd, ...loose].map(o => o.src)];
  }
  const W = page.width, H = page.height, paper = { x0: 0, y0: 0, x1: W, y1: H };
  // [hwpx-cowork] 2026-12-30 제목 뒤에 크게 깔린 장식 글자(162pt 'Q' 앞의 27pt '명칭의 의미')는 옆의 작은 글과 한 줄로 묶지 않는다 — 한 글상자가 되면 큰 글자의 줄 높이에 작은 글이 밀려 사라졌다(카드뉴스 2쪽).
  //   그 글자는 도형과 같은 그린 차례로 놓는다(decor — pptx.js: 뒤에 그린 이름표 상자가 위에 온다). PPTX 만
  const giant = new Set(splitPaper ? page.chars.filter(c => !c.space && c.size >= 6000 && page.chars.some(o => !o.space && o.size <= c.size / 3 && o.y - 0.35 * o.size > c.y - 0.85 * c.size && o.y - 0.35 * o.size < c.y + 0.25 * c.size && o.x < c.x + c.w + 0.3 * c.size && o.x + o.w > c.x - 0.3 * c.size)) : []);
  if (giant.size > 12) giant.clear();
  // 앞서 쪽 전체를 한 번 읽을 때 장식 글자 옆의 작은 글이 위 첨자로 적혔다('명칭의 의미' 가 1.5배 크기 첨자가 되어 위가 잘렸다) — 지우고 다시 읽는다
  if (cards) for (const c of page.chars) if (c.script) c.script = undefined;
  const lines = buildLines(giant.size ? page.chars.filter(c => !giant.has(c)) : page.chars, { ownSize: strict }); drawnDots(lines, page);
  page.spaceVotes = lines.reduce((v, l) => [v[0] + (l.spaceVotes?.[0] || 0), v[1] + (l.spaceVotes?.[1] || 0)], [0, 0]);
  const segs = lines.flatMap(l => l.segs.map(s => ({ l, s, x0: s.x0, x1: s.x1, y0: topOf(l), y1: l.y + 0.2 * l.size, cx: (s.x0 + s.x1) / 2, cy: l.y - 0.35 * l.size, n: plain(s.text) })));
  // strict(PPTX): 상자를 합칠 때 사이 차례에 그린 것을 모두 본다(tidy drawn)
  const seen = b => ({ x0: Math.min(b.x0, b.x1), y0: Math.min(b.y0, b.y1), x1: Math.max(b.x0, b.x1), y1: Math.max(b.y0, b.y1) });
  const drawn = strict ? [...page.arts.map(a => ({ ...(a.clip ? meet(a.box, a.clip) : a.box), z: a.z })), ...page.shapes.map(s => ({ ...s.box, z: s.z })), ...page.images.map(i => ({ ...(i.clip ? meet(i.box, i.clip) : i.box), z: i.z })), ...page.boxes.filter(b => b.fill).map(b => ({ ...seen(b), z: b.z }))] : null;
  const { rules, boxes } = tidy(page.rules, page.boxes, page.images, { drawn });
  const inside = (b, x, y, pad = 0) => x >= b.x0 - pad && x <= b.x1 + pad && y >= b.y0 - pad && y <= b.y1 + pad;
  // 1) 진짜 표: 종이 폭 상자를 뺀 선·상자 덩이 가운데 칸이 고르게 찬 것(막대그래프·정보 상자는 칸이 거의 비어 표가 아니다)
  const tables = [], used = new Set(), taken = new Set();
  const items = [...boxes.filter(b => width(b) < 0.97 * W).map(b => ({ x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, o: b, box: true })),
    ...rules.map(r => ({ x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1), o: r }))];
  const queue = clusters(items, 160), again = new Set();
  for (const list of queue) {
    const c = bbox(list), inText = segs.filter(t => inside(c, t.cx, t.cy, 60));
    if (list.length < 6 || inText.length < 6 || page.rot.some(r => inside(c, (r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2))) continue;
    const chars = new Set(inText.flatMap(t => t.s.chars));
    let s;
    try {
      s = structure({ index: page.index, width: W, height: H, chars: page.chars.filter(q => chars.has(q) || (q.space && inside(c, q.x, q.y))), rot: [], rules: list.filter(i => !i.box).map(i => i.o), boxes: list.filter(i => i.box).map(i => i.o),
        diags: [], hatches: [], shapes: [], arts: [], images: [] });
    } catch { continue; }
    const t = s.tables.length === 1 ? s.tables[0] : null;
    if (!t) continue;
    // [hwpx-cowork] 2026-12-30 쪽을 두르는 틀·종이 끝의 흰 띠·아래 띠가 안쪽 표와 이어져 종이 크기 표가 되면(시험 문서 17쪽: 아래 띠와 쪽 번호가 사라졌다) 쪽만 한 것들을 떼고 다시 본다(PPTX 만 — splitPaper)
    if (splitPaper && t.x1 - t.x0 >= 0.95 * W && t.y1 - t.y0 >= 0.95 * H) {
      const inner = list.filter(i => i.x1 - i.x0 < 0.9 * W && i.y1 - i.y0 < 0.9 * H);
      if (inner.length < list.length) { queue.push(...clusters(inner, 160)); continue; }
    }
    const full = t.cells.filter(k => k.texts.length).length, rows = t.ys.length - 1, cols = t.xs.length - 1;
    if (rows < 3 || cols < 2 || full < 0.6 * t.cells.length) continue;
    // [hwpx-cowork] 2026-12-30 안쪽에 그은 선이 셋 넘는데 하나도 칸의 테두리가 되지 못했으면(끝이 제각각인 막대·점 그래프의 줄기) 표가 아니다 — 표로 두면 줄기가 사라지고 흰 칸이 아래 글을 덮었다(카드뉴스 11쪽). HWPX 카드뉴스만
    if (cards && list.filter(i => !i.box && [[i.x0, i.x1, t.x0, t.x1], [i.y0, i.y1, t.y0, t.y1]].some(([a, b, lo, hi]) => b - a < 30 && a > lo + 100 && a < hi - 100)).length >= 3 &&
      !t.cells.some(k => (k.borders?.t && k.y0 > t.y0 + 100) || (k.borders?.b && k.y1 < t.y1 - 100) || (k.borders?.l && k.x0 > t.x0 + 100) || (k.borders?.r && k.x1 < t.x1 - 100))) continue;
    if (splitPaper && looseTable(t)) continue;   // [hwpx-cowork] 2026-12-30 떨어진 상자들(조직도)은 여기서도 표가 아니다 — 칸 수로는 찬 칸이 6할을 넘기도 한다(PPTX 만)
    // [hwpx-cowork] 2026-12-30 한 줄로 이어진 글이 칸 경계에서 갈라지면 그 경계는 표의 것이 아니다(카드 틀 + 점선 + 이름표가 표로 엮여 '기관 이|름' 처럼 갈라졌다 — 카드뉴스 14쪽).
    //   갈라진 자리에 그은 선이 없을 때만(좁은 열의 글은 여러 칸이 한 조각으로 읽히기도 한다 — 그때는 칸 사이에 선이 있다). 표 전체를 두르는 상자만 떼고 안쪽을 다시 본다. 뗄 상자가 없으면 그 표 그대로(PPTX 만)
    if (splitPaper) {
      const torn = inText.some(u => {
        if (u.n < 4) return false;
        const on = t.cells.filter(k => u.cy > k.y0 && u.cy < k.y1 && Math.min(k.x1, u.x1) - Math.max(k.x0, u.x0) > 0.8 * (u.l.size || 1000)).sort((a, b) => a.x0 - b.x0);
        return on.some((k, q) => q && !k.borders?.l && !on[q - 1].borders?.r);
      });
      const tw = t.x1 - t.x0, th = t.y1 - t.y0, inner = torn ? list.filter(o => !(o.x1 - o.x0 >= 0.85 * tw && o.y1 - o.y0 >= 0.85 * th)) : list;
      if (inner.length < list.length) { for (const l of clusters(inner, 160)) { again.add(l); queue.push(l); } continue; }
      if (again.has(list) && t.xs.length < 4) continue;                    // 떼어 낸 안쪽에서는 세 열이 넘는 것만 표다(카드 안의 제목·이름표·목록 판이 2열 표가 되었다)
    }
    // [hwpx-cowork] 2026-12-29 칸 경계를 넘는 곡선·사선·도형(30pt 넘는 것, 표 전체를 덮는 바탕은 빼고)이 얹혀 있으면 그래프다(눈금선 + 축 글이 표로 보인 것 — 표가 되면 흰 칸이 꺾은선을 덮고 눈금선은 사라졌다: 시험 문서 8쪽)
    const cuts = b => Math.max(b.x1 - b.x0, b.y1 - b.y0) > 3000 && !(b.x0 <= c.x0 + 100 && b.y0 <= c.y0 + 100 && b.x1 >= c.x1 - 100 && b.y1 >= c.y1 - 100) &&
      (t.xs.slice(1, -1).some(x => b.x0 < x - 200 && b.x1 > x + 200) || t.ys.slice(1, -1).some(y => b.y0 < y - 200 && b.y1 > y + 200)) && inside(c, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    if ([...page.arts.map(a => a.box), ...page.shapes.map(a => a.box), ...page.diags.map(d => ({ x0: Math.min(d.x0, d.x1), y0: Math.min(d.y0, d.y1), x1: Math.max(d.x0, d.x1), y1: Math.max(d.y0, d.y1) }))].some(cuts)) continue;
    t.design = true;
    t.z = Math.min(...list.map(i => i.o.z ?? 0));
    tables.push(t);
    // 표 넓이의 절반을 넘는 바탕 상자는 표 뒤 사각형으로도 둔다(칸 채움은 흰 칸을 빼므로 뒤 그림이 비친다)
    for (const i of list) if (!(i.box && i.o.fill && width(i.o) * height(i.o) >= 0.5 * width(c) * height(c))) used.add(i.o);
    for (const u of inText) taken.add(u);
    for (const l of s.lines) for (const q of l.segs) for (const u of inText) if (q.chars.some(ch => u.s.chars.includes(ch))) taken.delete(u);   // 표가 받지 못한 글
  }
  // 2) 나머지 벡터·그림: PDF 그리기 차례대로. 곡선 경로는 이어 그린 맞닿은 것끼리만 그림 한 장(차례가 바뀌면 앞뒤가 틀어진다)
  const draw = [];
  for (const b of boxes) if (!used.has(b)) draw.push({ kind: 'rect', ...b });
  for (const r of rules) if (!used.has(r)) draw.push({ kind: 'line', ...r });
  for (const d of page.diags) draw.push({ kind: 'line', ...d });
  // [hwpx-cowork] 2026-12-30 PPTX(strict)에는 빗금 개체가 없다 — 투명한 상자가 되어 빗금이 통째로 사라졌다. 그린 선 그대로 둔다
  if (strict) for (const h of page.hatches) for (const d of h.members) draw.push({ kind: 'line', ...d });
  else for (const h of page.hatches) draw.push({ kind: 'rect', x0: h.x0, y0: h.y0, x1: h.x1, y1: h.y1, fill: null, hatch: { style: h.style, color: h.color }, stroke: null, lw: 0, z: h.z });
  for (const s of page.shapes) draw.push({ kind: s.kind, ...s, x0: s.box.x0, y0: s.box.y0, x1: s.box.x1, y1: s.box.y1 });
  for (const a of page.arts) draw.push({ kind: 'art', x0: a.box.x0, y0: a.box.y0, x1: a.box.x1, y1: a.box.y1, z: a.z, path: a });
  for (const im of page.images) draw.push({ kind: 'image', ...im.box, z: im.z, image: im });
  draw.sort((a, b) => a.z - b.z);
  const floats = [];
  let run = [];                                                            // 지금 이어지는 그림 덩이들
  const span = d => ({ x0: Math.min(d.x0, d.x1), y0: Math.min(d.y0, d.y1), x1: Math.max(d.x0, d.x1), y1: Math.max(d.y0, d.y1) });
  for (const d of draw) {
    const b = span(d), out = b.x0 < -50 || b.y0 < -50 || b.x1 > W + 50 || b.y1 > H + 50;
    if (b.x1 < 0 || b.y1 < 0 || b.x0 > W || b.y0 > H || (width(b) < 30 && height(b) < 30)) continue;      // 종이 밖·점
    if (d.kind === 'image') {
      let im = d.image;
      if (im.bin && im.paper && (im.bin.box.x0 < -50 || im.bin.box.y0 < -50 || im.bin.box.x1 > W + 50 || im.bin.box.y1 > H + 50)) { const bin = await im.paper(); if (!bin) continue; im = { ...im, bin }; }
      run = [];
      if (im.bin) floats.push({ kind: 'image', ...im.bin.box, z: d.z, image: im });
      continue;
    }
    const src = d.kind === 'art' ? d.path : d.src, small = width(b) <= 1500 && height(b) <= 1500;
    const mk = mixOf(src), near = run.filter(g => g.mk === mk && touches(g, b, 100));   // 섞기 묶음은 저희끼리만(그린 뒤 한꺼번에 바꾼다)
    // 종이 밖으로 나간 도형은 종이만큼만 그린 그림으로(한/글은 종이 밖 개체를 안으로 밀어 넣는다)
    if (src && (d.kind === 'art' || (out && d.kind !== 'line') || (small && near.length && d.kind !== 'rect'))) {
      const item = { kind: 'art', path: { ...src, clipOn: 1 }, z: d.z };
      const vis = src.clip ? meet(b, src.clip) : b;
      if (width(vis) <= 0 && height(vis) <= 0) continue;
      if (near.length) {
        const g = near[0];
        for (const o of near.slice(1)) { g.items.push(...o.items); Object.assign(g, bbox([g, o])); run.splice(run.indexOf(o), 1); floats.splice(floats.indexOf(o), 1); }
        g.items.push(item); Object.assign(g, bbox([g, vis]));
      } else { const g = { kind: 'art', ...vis, z: d.z, items: [item], cut: paper, mk }; run.push(g); floats.push(g); }
      continue;
    }
    run = [];
    floats.push(out && d.kind === 'rect' ? { ...d, ...meet(b, paper), ...(d.radius || d.ring ? { whole: b } : {}) } : d);   // whole: 자르기 전 상자(PPTX 가 둥근 모서리를 제자리에)
  }
  if (strict && !cards) floats.splice(0, floats.length, ...gatherPieces(floats, paper));
  for (const f of floats) f.design = true;
  // 옅은 선·테두리(투명도)는 흰 종이와 섞은 색으로 — 한/글의 선에는 투명도가 없어 모눈 바탕(빈 네모 수백 개)이 짙은 격자가 되었다(카드뉴스 표지)
  //   옅은 채움은 바로 밑에서 그것을 통째로 품는 단색의 색과 섞는다 — 흰 종이와 섞으면 남색 바탕 위의 검은 그림자가 회색 상자가 되었다(시험 문서 제목)
  const hex = c => /^#[0-9A-F]{6}$/i.test(c || ''), blend = (c, base, a) => '#' + [1, 3, 5].map(q => Math.round(parseInt(base.slice(q, q + 2), 16) * (1 - a) + parseInt(c.slice(q, q + 2), 16) * a).toString(16).padStart(2, '0')).join('').toUpperCase();
  if (cards) floats.forEach((f, i) => {
    const a = f.alpha ?? f.src?.alpha ?? 1; if (!/^(rect|ellipse|polygon)$/.test(f.kind) || !hex(f.fill) || f.hatch || a >= 0.99) return;
    const holds = b => b && b.x0 <= f.x0 + 50 && b.y0 <= f.y0 + 50 && b.x1 >= f.x1 - 50 && b.y1 >= f.y1 - 50;
    for (let k = i - 1; k >= 0; k--) {
      const g = floats[k]; if (g.kind === 'line' || !holds(g)) continue; if (g.kind === 'image') return;                 // 사진 위면 그대로
      const p = (g.kind === 'art' ? g.items.map(q => q.path) : [g]).findLast(q => q && hex(q.fill) && !q.hatch && !q.grad && !q.pattern && (q.alpha ?? q.src?.alpha ?? 1) >= 0.99 && holds(q.box || q)); if (!p) continue;
      if (!isWhite(p.fill)) { f.fill = blend(f.fill, p.fill, a); f.alpha = 1; if (f.src) f.src = { ...f.src, alpha: 1, fill: f.fill }; } return;
    }
  });
  if (cards) for (const f of floats) {
    f.cards = true;
    const a = f.alpha ?? f.src?.alpha ?? 1, k = f.kind === 'line' ? 'color' : f.fill ? null : 'stroke';
    if (k && a < 0.99 && /^#[0-9A-F]{6}$/i.test(f[k] || '')) f[k] = '#' + [1, 3, 5].map(q => Math.round(255 - (255 - parseInt(f[k].slice(q, q + 2), 16)) * a).toString(16).padStart(2, '0')).join('').toUpperCase();
  }
  // 3) 글: 같은 높이에 다른 글(4자 넘는 것)이나 표가 없고 8자 이상인 조각 = 본문 문단. 나머지(번호·그래프 이름·단추 글)는 글상자
  const rest = [], free = segs.filter(t => !taken.has(t));
  const charZ = s => { const zs = s.chars.map(c => c.z).filter(z => z != null); return zs.length ? Math.min(...zs) : 9000; };
  for (const t of free) {
    const lap = o => Math.min(t.y1, o.y1) - Math.max(t.y0, o.y0) > 0.2 * Math.min(t.y1 - t.y0, o.y1 - o.y0);
    const one = lineOf(t.l, [t.s]);
    if (flowText && t.n >= 8 && !segs.some(o => o !== t && o.n > 4 && lap(o)) && !tables.some(lap)) { rest.push(one); continue; }
    floats.push(textBox(one, charZ(t.s)));
  }
  if (giant.size) for (const l of buildLines([...giant])) for (const g of l.segs) floats.push({ ...textBox(lineOf(l, [g]), charZ(g)), decor: true, ...(cards ? { back: true } : {}) });
  for (const r of page.rot) floats.push({ kind: 'textart', x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1, z: 9500, rot: r });
  return { tables, lines: rest.sort((a, b) => a.y - b.y), floats, design: true, cards };
}
const mixOf = p => p?.fades?.find(g => g.mix || g.ko) || null;
/** [hwpx-cowork] 2026-12-30 잘게 흩어진 삽화 조각을 아이콘·무늬 하나의 그림으로(PPTX 의 디자인 쪽, 조각이 150개 넘는 쪽만).
 *  조각마다 개체로 두면 한 쪽이 그림 1,907개(시험 문서)·점 2,755개(시험 문서)가 되어 고르기도 옮기기도 어렵고, 가는 조각은 PowerPoint 의 최소 굵기를 받아 로고가 뭉갰다(시험 문서).
 *  막대·큰 상자·큰 원·긴 선은 고칠 수 있는 도형으로 남긴다. 덩이의 차례 사이에 다른 개체가 그 자리에 끼면 그 앞뒤로 나눈다 — 겹침은 바뀌지 않는다 */
export function gatherPieces(floats, paper) {
  const long = f => Math.max(Math.abs(f.x1 - f.x0), Math.abs(f.y1 - f.y0)), span = f => ({ x0: Math.min(f.x0, f.x1), y0: Math.min(f.y0, f.y1), x1: Math.max(f.x0, f.x1), y1: Math.max(f.y0, f.y1) });
  const small = f => (f.kind === 'art' ? !f.mk && !(width(f) > 0.6 * width(paper) && height(f) > 0.3 * height(paper)) : !!f.src?.subs?.length && !f.hatch && !f.double && long(f) <= (f.kind === 'line' ? 3000 : f.kind === 'polygon' ? 4000 : 2000));
  const all = floats.map((f, i) => ({ f, i, z: f.z ?? 0, ...span(f) })), pieces = all.filter(o => small(o.f)); if (pieces.length < 150 || pieces.length > 15000) return floats;
  const inside = (o, b) => { const q = o.f.src?.box; return !q || (q.x0 >= b.x0 - 100 && q.y0 >= b.y0 - 100 && q.x1 <= b.x1 + 100 && q.y1 <= b.y1 + 100); };
  const gone = new Set(), made = [];
  const queue = [];
  // 되풀이 무늬: 같은 색의 아주 작은 도형(4pt 아래)이 이어서 30개 넘게 — 서로 떨어져 있어도 한 덩이
  const byZ = [...pieces].sort((a, b) => a.z - b.z); let run = [];
  const flush = () => { if (run.length >= 30) { queue.push({ list: run, dots: true }); for (const o of run) o.dot = true; } run = []; };
  const inkOf = o => (o.f.kind === 'art' ? (o.f.items.length === 1 ? o.f.items[0].path.fill : null) : o.f.fill);
  for (const o of byZ) { const tiny = long(o.f) <= 400 && !!inkOf(o), p = run.at(-1); if (!tiny || (p && inkOf(p) !== inkOf(o))) flush(); if (tiny) run.push(o); } flush();
  // 윤곽으로 그린 글: 글자마다 그림 하나 → 옆으로 이어진 것끼리 한 줄로(높이의 0.35 배 틈까지, 위아래 절반 넘게 겹칠 때)
  const glyph = o => o.f.kind === 'art' && !o.dot && o.y1 - o.y0 <= 3000 && o.x1 - o.x0 <= 6000 && o.f.items.every(q => q.path.fill && !q.path.stroke && !q.path.grad && !q.path.pattern && !q.path.veils && !q.path.fades);
  const letters = pieces.filter(glyph).map(o => { const h = Math.max(o.y1 - o.y0, 300); return { o, x0: o.x0 - 0.35 * h, x1: o.x1 + 0.35 * h, y0: (o.y0 + o.y1) / 2 - 0.25 * h, y1: (o.y0 + o.y1) / 2 + 0.25 * h }; });
  const words = letters.length >= 60 ? clusters(letters, 0).filter(g => g.length >= 3 && new Set(g.map(q => q.o.f.items[0].path.fill)).size <= 2) : [];
  for (const g of words) { const list = g.map(q => q.o); queue.push({ list, word: true }); for (const o of list) o.word = true; }
  for (const g of clusters(pieces.filter(o => !o.dot && !o.word), 30)) queue.push({ list: g });
  // 덩이를 놓을 차례: 자리가 닿는 다른 개체마다 원래의 위아래를 지킨다. 이미 묶어 옮긴 덩이는 옮겨 간 차례(placed)로 본다 — 원래 차례만 보면 두 덩이의 위아래가 뒤집혔다(2026-12-30 검증)
  //   지킬 차례가 없으면 거기서 나누고, 나눌 수도 없으면 조각 그대로 둔다. work = 견줌 횟수의 상한(한자리에 수천 개가 겹친 쪽에서 분 단위가 되지 않게 — 넘으면 남은 것은 조각 그대로)
  const placed = new Map(), now = o => placed.get(o) ?? o.z; let work = 1.2e8;
  while (queue.length) {
    const { list, dots, word } = queue.pop(), b = bbox(list), lo = Math.min(...list.map(o => o.z)), own = new Set(list);
    if (list.length < (dots ? 30 : word ? 2 : 4) || (!dots && !list.some(o => o.f.kind === 'art'))) continue;
    const near = all.filter(o => !own.has(o) && touches(o, b)); work -= all.length + near.length * list.length; if (work < 0) break;
    let over = -Infinity, below = Infinity, a = 0, c = 0;
    for (const o of near) for (const p of list) if (p.z !== o.z && touches(p, o)) { const e = now(o); if (p.z > o.z) { if (e > over) { over = e; a = o.z; } } else if (e < below) { below = e; c = o.z; } }
    if (over >= below) {
      const part = [a, c].map(t => [list.filter(o => o.z < t), list.filter(o => o.z > t)]).find(l => l[0].length && l[1].length); if (!part) continue;
      for (const l of part) { work -= dots || word ? 0 : l.length * l.length / 4; if (work < 0) break; for (const g of dots || word ? [l] : clusters(l, 30)) queue.push({ list: g, dots, word }); }
      continue;
    }
    const items = list.flatMap(o => (o.f.kind === 'art' ? o.f.items : inside(o, b) ? [{ kind: 'art', path: { ...o.f.src, clipOn: 1 }, z: o.z }] : null));
    if (items.includes(null) || !items.length) continue;
    const seen = new Set(), uniq = items.filter(q => { const s = q.path.z; if (seen.has(s)) return false; seen.add(s); return true; });
    const z = lo > over && lo < below ? lo : over > -Infinity ? over + Math.min(1e-4, (below - over) / 2) : below - 1e-4;
    for (const o of list) { gone.add(o.f); placed.set(o, z); } made.push({ kind: 'art', ...b, z, items: uniq, cut: paper });
  }
  return [...floats.filter(f => !gone.has(f)), ...made].sort((a, b) => (a.z ?? 0) - (b.z ?? 0));
}
const textBox = (one, z) => ({ kind: 'textbox', x0: one.x0, y0: topOf(one), x1: one.x1, y1: topOf(one) + Math.round(one.size * 1.2), z, line: one, design: true });
/** 본문 위 끝(쪽들의 다수결)보다 3pt 넘게 위에 있는 글 줄은 제자리 글상자로 — 문단으로 두면 높이 없는 줄에 눌려 다음 글과 겹친다(시험 문서 표지의 맨 윗줄) */
export function boxAbove(s, top) {
  const off = s.lines.filter(l => topOf(l) < top - 300);
  if (!off.length) return;
  s.lines = s.lines.filter(l => !off.includes(l));
  for (const l of off) for (const g of l.segs) s.floats.push({ ...textBox(lineOf(l, [g]), Math.min(...g.chars.map(c => c.z ?? 9000))), design: false });
}
/** 본문 왼쪽 여백보다 왼쪽에서 시작하는 글 줄은 글상자로(문단은 여백 밖으로 나갈 수 없다) */
export function boxOutside(s, left) {
  if (!s.design) return;
  const off = s.lines.filter(l => l.x0 < left - 30);
  s.lines = s.lines.filter(l => !off.includes(l));
  for (const l of off) s.floats.push(textBox(l, Math.min(...l.segs.flatMap(q => q.chars.map(c => c.z ?? 9000)))));
}
