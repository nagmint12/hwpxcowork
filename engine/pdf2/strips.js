// [hwpx-cowork] 2026-12-30 잘게 썰린 그림과 글자를 되돌린다(scene.js 가 쪽을 읽은 직후 부른다 — HWPX·PPTX 공통). 인터넷에서 모은 공공 보고서 PDF 두 개가 근거다.
import { toRgba } from './png.js';

const eq = (a, b) => (!a && !b) || (!!a && !!b && a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1);

/**
 * 그림 띠 잇기: 차트·지도 한 장을 높이 1화소 띠 수천 개로 그린 PDF(시험 문서 16쪽에 26,955개 — 결과 HWPX 의 그림 파일이 12,827개가 되어
 * 서버 올리기 한도 10,000개를 넘고 한/글이 여는 데 몇 분 걸렸다)의 띠를 원본 화소 그대로 한 장으로 잇는다.
 * 모두 맞을 때만: 사이에 다른 것을 그리지 않음(z 가 이어짐) · 오림 상자·투명도가 같음 · 기울지 않음 · 가림·도형 오림·섞기 없음 · 한 화소의 크기가 같고
 * 같은 화소 격자에 놓임 · 조각 높이 8화소 이하 · 16조각 이상. 사진 몇 장을 나란히 놓은 보통 문서는 걸리지 않는다.
 */
export function joinStrips(images) {
  const MIN = 16, THIN = 8, MAX_PX = 24e6, out = [];
  const geo = im => {
    const w = im.inline?.width || im.pw, h = im.inline?.height || im.ph, m = im.m;
    if (!w || !h || h > THIN || im.shape || im.mask || im.gray || im.inline?.mask || m[1] || m[2] || !(m[0] > 0) || !(m[3] < 0)) return null;
    return { w, h, px: m[0] / w, py: -m[3] / h, x: m[4], y: m[5] + m[3] };
  };
  let run = null;
  const flush = () => { if (run) out.push(...(run.list.length >= MIN ? [joined(run)] : run.list)); run = null; };
  for (const im of images) {
    const g = geo(im);
    if (!g) { flush(); out.push(im); continue; }
    if (run) {
      const r = run, c = (g.x - r.g.x) / r.g.px, y = (g.y - r.g.y) / r.g.py, near = v => Math.abs(v - Math.round(v)) < 0.1;
      const x0 = Math.min(r.c0, Math.round(c)), x1 = Math.max(r.c1, Math.round(c) + g.w), y0 = Math.min(r.r0, Math.round(y)), y1 = Math.max(r.r1, Math.round(y) + g.h);
      if (im.z - r.z === 1 && eq(im.clip, r.clip) && im.alpha === r.alpha && im.mc === r.mc && Math.abs(g.px / r.g.px - 1) < 0.002 && Math.abs(g.py / r.g.py - 1) < 0.002 && near(c) && near(y) && (x1 - x0) * (y1 - y0) <= MAX_PX) {
        r.list.push(im); r.at.push([Math.round(c), Math.round(y)]); Object.assign(r, { z: im.z, c0: x0, c1: x1, r0: y0, r1: y1 }); continue;
      }
      flush();
    }
    run = { list: [im], at: [[0, 0]], g, z: im.z, clip: im.clip, alpha: im.alpha, mc: im.mc, c0: 0, c1: g.w, r0: 0, r1: g.h };
  }
  flush();
  return out;
}
function joined(r) {
  const { px, py, x, y } = r.g, first = r.list[0], w = r.c1 - r.c0, h = r.r1 - r.r0, box = { x0: x + r.c0 * px, y0: y + r.r0 * py, x1: x + r.c1 * px, y1: y + r.r1 * py };
  const parts = r.list, at = r.at;
  return { mc: first.mc, box, m: [w * px, 0, 0, -h * py, box.x0, box.y1], id: `strips_${first.id || 'i'}_${first.z}`, inline: null, clip: first.clip, alpha: first.alpha, z: first.z, strips: parts.length,
    get: async () => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < parts.length; i++) {
        const q = toRgba(await parts[i].get());
        if (!q) continue;
        const X = at[i][0] - r.c0, Y = at[i][1] - r.r0;
        for (let v = 0; v < q.height && Y + v < h; v++) for (let u = 0; u < q.width && X + u < w; u++) {
          const s = (v * q.width + u) * 4, d = ((Y + v) * w + X + u) * 4, a = q.rgba[s + 3];
          if (!a) continue;
          if (a === 255 || !data[d + 3]) { data[d] = q.rgba[s]; data[d + 1] = q.rgba[s + 1]; data[d + 2] = q.rgba[s + 2]; data[d + 3] = a; continue; }
          const b = data[d + 3] * (255 - a) / 255, t = a + b;                      // 먼저 그린 띠 위에 반투명 띠
          for (let k = 0; k < 3; k++) data[d + k] = (q.rgba[s + k] * a + data[d + k] * b) / t;
          data[d + 3] = t;
        }
      }
      return { width: w, height: h, kind: 3, data };
    } };
}

/**
 * 실선으로 칠한 글자 묶기: 낱말을 굵기 0.06pt 가로 실선 수백 개로 훑어 칠한 PDF(시험 문서의 각주 — 한 쪽에 실선 9만 개)의 실선을 낱말마다
 * 채운 윤곽 하나로 묶는다(hair: 1). 예전에는 실선이 표 선 후보가 되어 정리가 끝나지 않았고, 끝나도 글자가 점선으로 부서졌다.
 * 모두 맞을 때만: 선만 있는 가로 선분 하나짜리 경로 · 굵기 0.12pt 이하 · 길이 15pt 이하 · 색·오림이 같음 · 이어서 그림 · 위에서 아래로 줄 간격이 굵기의 2배 이하로
 * 촘촘한 줄이 24줄 이상 · 묶음 높이 3~30pt. 글자로 읽지는 않는다 — glyphtext.js 가 글줄 안의 그림으로 놓는다(OCR 을 고르면 ocrrows.js 가 읽는다).
 */
export function joinHairlines(paths) {
  const seg = p => (p.stroke && !p.fill && !p.pattern && !p.dash && p.lw > 0 && p.lw <= 12 && (p.alpha ?? 1) >= 0.99 && p.subs.length === 1 && p.subs[0].segs.length === 1 && p.subs[0].segs[0].t === 'L'
    && p.box.y1 - p.box.y0 < 1 && p.box.x1 - p.box.x0 <= 1500);
  let any = 0; for (const p of paths) if (seg(p) && ++any >= 200) break;
  if (any < 200) return paths;
  const out = [];
  let run = null;
  const flush = () => {
    if (!run) return;
    const { list } = run, ys = [...new Set(list.map(p => Math.round(p.box.y0)))].sort((a, b) => a - b), lw = list[0].lw;
    const tight = ys.slice(1).filter((y, i) => y - ys[i] <= Math.max(2 * lw, lw + 2)).length, high = ys.at(-1) - ys[0];
    if (tight >= 24 && tight >= 0.8 * (ys.length - 1) && high >= 300 && high <= 3000) {
      let x0 = Infinity, x1 = -Infinity;
      const subs = list.map(p => {
        const a = p.box.x0, b = p.box.x1, t = p.box.y0 - 0.75 * lw, u = p.box.y0 + 0.75 * lw, c = [[a, t], [b, t], [b, u], [a, u]];   // 줄 사이가 비치지 않게 굵기의 1.5배로
        x0 = Math.min(x0, a); x1 = Math.max(x1, b);
        return { closed: true, segs: c.map((q, i) => ({ t: 'L', a: q, b: c[(i + 1) % 4] })) };
      });
      const f = list[0];
      out.push({ mc: f.mc, subs, box: { x0, x1, y0: ys[0] - 0.75 * lw, y1: ys.at(-1) + 0.75 * lw }, fill: f.stroke, pattern: 0, stroke: null, lw: 0, dash: null, alpha: 1, clip: f.clip, even: false, z: f.z, hair: 1, ...(f.clipSubs ? { clipSubs: f.clipSubs } : {}) });
    } else out.push(...list);
    run = null;
  };
  for (const p of paths) {
    if (!seg(p)) { flush(); out.push(p); continue; }
    const y = p.box.y0;
    // 낱말 안의 위아래 틈(받침 위 등)은 4pt 까지. 위로 돌아가면 다음 낱말. 맨 윗줄은 낱말 끝 글자의 획일 수 있어 옆으로는 60pt 까지 본다
    if (run && p.z - run.z === 1 && y >= run.y - 1 && y - run.y <= 400 && p.stroke === run.color && Math.abs(p.lw - run.lw) < 0.5 && eq(p.clip, run.clip) && p.box.x0 <= run.x1 + 6000 && p.box.x1 >= run.x0 - 6000) {
      run.list.push(p); run.z = p.z; run.y = y; run.x0 = Math.min(run.x0, p.box.x0); run.x1 = Math.max(run.x1, p.box.x1); continue;
    }
    flush();
    run = { list: [p], z: p.z, y, color: p.stroke, lw: p.lw, clip: p.clip, x0: p.box.x0, x1: p.box.x1 };
  }
  flush();
  return out;
}
