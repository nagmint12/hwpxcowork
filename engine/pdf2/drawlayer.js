// [hwpx-cowork] 한/글이 인쇄한 PDF 의 그리기 차례로 쪽 꾸밈(바탕쪽·머리말·꼬리말)과 본문을 한 쪽 안에서 가른다.
//
// 한/글 2022(Hancom PDF 1.3) 실측 2026-12-17 — 시험지 artifacts/pdf2-draworder-20261217/probe/ · 실제 문서 시험 문서 6쪽:
//   한 쪽은 늘 이 차례로 그려진다(층 안에서 글 흐름은 문단 차례, 떠 있는 개체는 zOrder 차례).
//     [바탕쪽: 글 뒤 → 글 → 글 앞] [본문 글 뒤 개체] [머리말: 글 뒤 → 글 → 글 앞] [꼬리말: 글 뒤 → 글 → 글 앞]
//     [본문 글 흐름(글자처럼 표·그림 포함)] [각주] [본문 글 앞 개체]
//   흐르는 글(바탕쪽·머리말·꼬리말·본문)은 오림 상자가 종이 전체이고, 글상자·표 칸 안 글은 그 상자·칸으로 오린다.
//   PDF 에는 층 표지(구조 태그)가 없다 — 차례와 자리만 쓴다.
//
// 여기서 내는 것(쪽 꾸밈 가르기 splitFurniture 에 넘기는 근거):
//   bodyZ  = 본문 글 흐름이 시작하는 그리기 차례. 이보다 나중에 그린 것은 본문(본문 흐름·각주·본문 글 앞 개체)이다.
//   pre    = 본문 흐름보다 먼저 그린 흐르는 글 줄(바탕쪽·머리말·꼬리말 글) — 쪽 꾸밈이다(어느 층인지는 자리로).
//   hfZ    = 본문 글 상자보다 위에 있는 흐르는 글(= 머리말 글 — 바탕쪽 글은 본문 영역에서, 꼬리말 글은 아래에서 흐른다)이 시작하는 차례.
//            hfZ ≤ z < preEnd(마지막 쪽 꾸밈 글이 끝난 차례) 인 개체는 머리말·꼬리말 층(머리말 글 앞·꼬리말 글 뒤 개체)이다.
//   한 쪽만으로 정하지 못하는 것(남김): 바탕쪽 글 앞 / 본문 글 뒤 / 머리말 글 뒤 개체(그리는 차례가 이어져 있다) — 쪽 사이 되풀이로 가른다.

/** 한/글이 만든 PDF 인가(제작 프로그램 칸). 한/글 2014·2022 의 Hancom PDF 만 실측했다. */
export function isHancomPdf(meta) {
  if (process.env.PDF2_DRAW_ORDER === 'force') return true;     // 시험용: 제작 프로그램과 상관없이 켠다(다른 프로그램의 PDF 등)
  const s = `${meta?.Producer || ''} | ${meta?.Creator || ''}`;
  return /Hancom PDF/i.test(s) || /^\s*(Hwp|HANCOM OFFICE HANGUL)/i.test(String(meta?.Creator || ''));
}

const charsOf = o => (o?.chars || o?.parts || []).filter(c => c && c.c != null && !c.space);
const zOfChars = cs => { let z = Infinity; for (const c of cs) if (c.z != null && c.z < z) z = c.z; return z; };
/** 흐르는 글: 오림이 없거나 종이 전체(90% 넘게)를 오림 */
export const isFlowClip = (clip, W, H) => !clip || (clip.x1 - clip.x0 >= 0.9 * W && clip.y1 - clip.y0 >= 0.9 * H);

/** 쪽 항목(pageItems)의 그리기 차례(가장 이른 것). 글 조각은 글자, 그 밖은 원본 개체의 z. */
export function itemZ(it) {
  if (it.kind === 'seg') return zOfChars(charsOf(it.o));
  const o = it.o;
  if (o?.z != null) return o.z;
  if (o?.chars) return zOfChars(charsOf(o));
  return Infinity;
}

// 겹침: 1pt 넘게 겹쳐야 겹침이다(꼬리말 글 줄과 각주 끝 줄은 줄 상자끼리 맞닿는다 — 시험지 ord1)
const TOUCH = 100;
const overlap = (a, b) => a.x0 < b.x1 - TOUCH && b.x0 < a.x1 - TOUCH && a.y0 < b.y1 - TOUCH && b.y0 < a.y1 - TOUCH;
/** 본문 글 상자에 견준 띠: 위 = 머리말, 아래 = 꼬리말, 그 밖 = 바탕쪽 */
const bandBy = (u, bb) => (u.y1 <= bb.y0 + TOUCH ? 'top' : u.y0 >= bb.y1 - TOUCH ? 'bottom' : 'back');

/**
 * 한 쪽의 차례 근거. items = pageItems(p) 결과(글 조각 seg 은 it.o.chars 에 글자 — 글자마다 clip·z).
 * known(it) = 되풀이 판정이 이미 쪽 꾸밈으로 본 글 조각인가(본문 흐름 앞머리에 붙은 머리말 줄을 떼어 낼 때만 쓴다).
 * 돌려줌 { bodyZ, hfZ, bodyBox, pre:Set(seg item), body:Set(seg item), runs } 또는 null(흐르는 글이 없음).
 */
export function drawLayers(p, items, { known = () => false } = {}) {
  const W = p.width, H = p.height;
  // 1) 흐르는 글 조각을 그린 차례로
  const flow = [];
  for (const it of items) {
    if (it.kind !== 'seg') continue;
    const cs = charsOf(it.o);
    if (!cs.length || !cs.every(c => isFlowClip(c.clip, W, H))) continue;
    const size = Math.max(...cs.map(c => c.size || 0)) || 1000;
    flow.push({ it, z: zOfChars(cs), zEnd: Math.max(...cs.map(c => c.z ?? -Infinity)), size, box: it.box, mid: (it.box.y0 + it.box.y1) / 2 });
  }
  if (!flow.length) return null;
  flow.sort((a, b) => a.z - b.z);
  // 2) 묶음(run): 앞 조각보다 반 줄 넘게 위로 되돌아가면 새 묶음(층이 바뀌었거나 다음 단)
  const runs = [];
  for (const f of flow) {
    const run = runs.at(-1), prev = run?.segs.at(-1);
    if (!run || f.mid < prev.mid - 0.5 * Math.min(f.size, prev.size)) runs.push({ segs: [f] });
    else run.segs.push(f);
  }
  const boxOf = segs => ({ x0: Math.min(...segs.map(s => s.box.x0)), y0: Math.min(...segs.map(s => s.box.y0)), x1: Math.max(...segs.map(s => s.box.x1)), y1: Math.max(...segs.map(s => s.box.y1)) });
  for (const r of runs) r.box = boxOf(r.segs);
  if (process.env.PDF2_ORDER_PAGE && Number(process.env.PDF2_ORDER_PAGE) === p.index + 1)
    runs.forEach((r, k) => console.error('묶음', k, r.segs.map(x => `${x.z}:${(x.mid / 100).toFixed(0)}:${x.it.text.slice(0, 10)}`).join(' | ').slice(0, 900)));
  // 3) 본문 흐름 = 가장 큰 묶음(조각이 가장 많은 것)과 그 뒤 모두 — 쪽 꾸밈 층은 늘 본문보다 먼저 그려진다.
  //    마지막 묶음으로 잡으면 본문 흐름 뒤에 그린 오림 없는 글(그림·도표 안 글 — 다른 프로그램이 만든 시험 PDF 16쪽)을 본문으로 잡는다.
  //    앞 묶음의 줄 대부분이 본문 높이 범위 안이면(다단의 앞 단, 단 수가 바뀌는 쪽의 위쪽) 본문에 넣는다.
  //    머리말(위)·꼬리말(아래) 글 묶음은 본문 높이 범위 밖이라 멈춘다.
  let b = 0;
  runs.forEach((r, k) => { if (r.segs.length > runs[b].segs.length) b = k; });
  let body = boxOf(runs.slice(b).flatMap(r => r.segs));
  while (b > 0) {
    const prev = runs[b - 1];
    const inside = prev.segs.filter(s => s.mid > body.y0 && s.mid < body.y1).length;
    if (inside * 2 <= prev.segs.length) break;
    b--; body = boxOf([...runs[b].segs, ...runs.slice(b + 1).flatMap(r => r.segs)]);
  }
  let bodySegs = runs.slice(b).flatMap(r => r.segs);
  // 층이 바뀌는 자리(위로 되돌아감)를 실제로 봤을 때만 판정한다. 본문 흐름 묶음에는 쪽 가운데(위·아래 12% 띠 밖)의 줄이 있어야 한다 —
  // 표만 있고 흐르는 본문 글이 없는 쪽(시험 문서 47·49·50쪽)은 쪽 번호가 유일한 흐르는 글이라 그것을 본문으로 잡았다.
  if (b === 0 || !bodySegs.some(x => x.mid > 0.12 * H && x.mid < 0.88 * H)) return null;
  // 본문 흐름 앞머리에 되풀이로 이미 쪽 꾸밈인 줄이 붙어 있으면(꼬리말 글이 없는 쪽의 머리말 글 — 위로 되돌아감이 없다) 떼어 낸다
  const lead = [];
  while (bodySegs.length > 1 && known(bodySegs[0].it) && bodySegs[0].box.y1 <= Math.min(...bodySegs.slice(1).map(s => s.box.y0))) lead.push(bodySegs.shift());
  if (!bodySegs.length) return null;
  const bodyZ = bodySegs[0].z;
  const bodyBox = boxOf(bodySegs);
  const preSegs = [...runs.slice(0, b).flatMap(r => r.segs), ...lead];
  // 쪽 꾸밈 글: 본문 글 상자와 겹치지 않는 것만(본문 영역 안에서 흐르는 바탕쪽 글은 자리로 정하지 않고 되풀이에 맡긴다)
  const pre = new Set(preSegs.filter(s => !overlap(s.box, bodyBox)).map(s => s.it));
  // 머리말 글: 본문 글 상자보다 위에서 흐르는 글(바탕쪽 글은 본문 영역 맨 위부터, 꼬리말 글은 아래에서 흐른다)
  const heads = preSegs.filter(s => s.box.y1 <= bodyBox.y0);
  const hfZ = heads.length ? Math.min(...heads.map(s => s.z)) : Infinity;
  // 마지막 쪽 꾸밈 글이 끝난 차례. 그 뒤 ~ 본문 첫 글 사이는 꼬리말 글 앞 개체일 수도, 본문 맨 앞의 글자처럼 표·그림일 수도 있다
  // (시험 문서 — 쪽 맨 위 표가 첫 본문 글줄보다 먼저 그려진다) → 개체를 쪽 꾸밈으로 정하는 것은 hfZ ~ preEnd 사이만.
  const preEnd = preSegs.length ? Math.max(...preSegs.map(s => s.zEnd)) : -Infinity;
  return { bodyZ, hfZ, preEnd, bodyBox, pre, body: new Set(bodySegs.map(s => s.it)), runs: runs.length, bodyRuns: runs.length - b };
}

/**
 * 쪽 항목마다 차례 판정을 단다: it.order = 'furn'(쪽 꾸밈으로 확정) | 'body'(본문으로 확정) | 없음(되풀이 판정에 맡김).
 *  - 본문 흐름보다 먼저 그린 흐르는 글(본문 글 상자 밖) → furn
 *  - 머리말 글이 시작한 뒤 마지막 쪽 꾸밈 글 전에 그린 개체 중 본문 글 상자 밖의 것 → furn(머리말 글 앞·꼬리말 글 뒤 개체)
 *  - 본문 흐름 글 → body. 본문 흐름 시작 뒤에 그린 개체 중 본문 글 상자와 겹치는 것 → body(글자처럼 표·그림·각주·본문 글 앞 개체)
 */
export function markDrawOrder(p, items, opts = {}) {
  const L = drawLayers(p, items, opts);
  if (!L) return null;
  let furn = 0, body = 0;
  for (const it of items) {
    delete it.order; delete it.orderBand;
    if (it.kind === 'seg' && L.pre.has(it)) { it.order = 'furn'; it.orderBand = bandBy(it.box, L.bodyBox); furn++; continue; }
    if (it.kind === 'seg' && L.body.has(it)) { it.order = 'body'; body++; continue; }
    const z = itemZ(it);
    if (!Number.isFinite(z)) continue;
    if (z >= L.bodyZ) { if (overlap(it.box, L.bodyBox)) { it.order = 'body'; body++; } }
    else if (z >= L.hfZ && z < L.preEnd && !overlap(it.box, L.bodyBox)) {
      // 머리말·꼬리말 층의 개체: 본문 글 상자 위면 머리말, 아래면 꼬리말, 옆이면 가운데 높이로
      const b = bandBy(it.box, L.bodyBox);
      it.order = 'furn'; it.orderBand = b !== 'back' ? b : (it.box.y0 + it.box.y1) / 2 < (L.bodyBox.y0 + L.bodyBox.y1) / 2 ? 'top' : 'bottom'; furn++;
    }
  }
  return { ...L, furn, bodyItems: body };
}
