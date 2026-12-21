# [hwpx-cowork] 2026-12-21 UI 글자 가운데 재기 — 300% 렌더링(device_scale_factor=3)에서 상자 안 글자·아이콘의 위·아래·왼쪽·오른쪽 여백.
# 쓰는 법(Playwright sync, 페이지는 device_scale_factor=3 으로 연다):
#   from tests.helpers.ui_center import measure, report     # 또는 sys.path 에 tests/helpers 를 넣고 import ui_center
#   m = measure(page, page.locator('[data-testid=cmp-skill-btn]'), out_dir='shots', name='skill')
#   print(report(m))    # skill: 위/아래 8.00/8.00 · 좌/우 9.67/9.67 · 차이 상하 +0.00 좌우 +0.00 (화면 px)
#   assert centered(m)  # 위아래·좌우 여백 차이가 모두 1px 이하
# 재는 법(docs/UI_TEXT_CENTERING.md):
#   - 상자: DOM 의 테두리 상자에서 테두리 두께를 뺀 안쪽(소수 px 그대로). 화면 그림의 가장자리를 상자로 보지 않는다
#     (요소 캡처는 소수 px 상자를 정수 px 로 넓혀 찍어 위아래가 최대 1px 틀린다).
#   - 글자: 그 안쪽에서 바탕(가장 흔한 색)과의 차이가 가장 진한 픽셀 차이의 50% 이상인 픽셀(글자·아이콘·배지)의 범위.
#     흐린 가장자리(안티에일리어싱)는 위아래 똑같이 반만 센다. 글자색이 둘 이상이면 text_color·bg_color 로 정해 준다.
#   - 여백은 화면 px(CSS px). 차이 = 아래 − 위 · 오른쪽 − 왼쪽 — 양수면 글자가 위·왼쪽에 붙음(dy·dx 는 그 절반 = 가운데에서 벗어난 거리).
#   - 덩어리(parts): 글자 노드 위 잉크는 '글자' 하나, 그 밖(::before 기호·SVG 아이콘)은 가로로 2.5px 넘게 떨어진 묶음마다 하나.
#     세로 가운데(cy, 양수 = 상자 가운데보다 아래)가 서로 1px 안이어야 한다(parts_aligned) — 낱말끼리(한글·영문)는 견주지 않는다.
#   - 확대 그림 <name>-x3.png(300% 렌더링 그대로)·<name>-zoom.png(그것을 3배, 빨강 = 상자 가운데, 파랑 = 글자 가운데)는 눈으로 본다.
import os
from io import BytesIO

_GEO = """e => { const cs = getComputedStyle(e); const r = e.getBoundingClientRect();
  const px = (v) => parseFloat(v) || 0;
  const rgb = (v) => (v.match(/[\\d.]+/g) || []).slice(0, 4).map(Number);
  let bg = rgb(cs.backgroundColor), n = e;
  while (bg.length === 4 && bg[3] === 0 && n.parentElement) { n = n.parentElement; bg = rgb(getComputedStyle(n).backgroundColor); }
  return { x: r.x, y: r.y, w: r.width, h: r.height, dpr: devicePixelRatio,
    bt: px(cs.borderTopWidth), bb: px(cs.borderBottomWidth), bl: px(cs.borderLeftWidth), br: px(cs.borderRightWidth),
    color: rgb(cs.color).slice(0, 3), bg: bg.slice(0, 3), justify: cs.justifyContent, align: cs.textAlign,
    radius: Math.min(px(cs.borderTopLeftRadius), r.width / 2, r.height / 2) }; }"""


def measure(page, locator, out_dir=None, name='el', text_color=None, bg_color=None, pad=3, inset=None, include=None):
    """locator 상자 안 글자의 여백(화면 px). 페이지 배율은 3 이어야 한다(300% 렌더링).
    inset = {'top'|'bottom'|'left'|'right': 화면 px} — 상자에서 뺄 부분(예: 위쪽 막대 탭은 아래 4px '발' 위에 글자를 세운다 — 11-30 사용자 지시).
    include = CSS 선택자 — 그 안 요소의 상자(바탕이 있는 배지 등 연한 색이라 픽셀로 안 잡히는 것)를 글자 범위에 더한다."""
    from PIL import Image
    el = locator.first
    el.scroll_into_view_if_needed()
    g = el.evaluate(_GEO)
    s = g['dpr']
    if abs(s - 3) > 1e-6:
        raise ValueError(f'300% 렌더링이 아닙니다(devicePixelRatio={s}) — new_page(device_scale_factor=3)')
    cx, cy = int(g['x']) - pad, int(g['y']) - pad          # 정수 화면 px 에서 자르면 그림 원점이 정확히 맞는다
    cw, ch = int(g['w']) + 2 * pad + 2, int(g['h']) + 2 * pad + 2
    im = Image.open(BytesIO(page.screenshot(clip={'x': cx, 'y': cy, 'width': cw, 'height': ch}))).convert('RGB')
    px = im.load()
    # 안쪽 상자(그림 좌표, 소수)
    L = (g['x'] - cx + g['bl']) * s; R = (g['x'] - cx + g['w'] - g['br']) * s
    T = (g['y'] - cy + g['bt']) * s; B = (g['y'] - cy + g['h'] - g['bb']) * s
    ins = inset or {}
    L += ins.get('left', 0) * s; R -= ins.get('right', 0) * s; T += ins.get('top', 0) * s; B -= ins.get('bottom', 0) * s
    ri = max(g['radius'] - max(g['bt'], g['bl']), 0) * s        # 안쪽 둥근 모서리 — 그 밖(바깥 바탕이 비치는 곳)은 글자로 세지 않는다
    def inside(x, y):
        X, Y = x + 0.5, y + 0.5
        cx0 = L + ri if X < L + ri else (R - ri if X > R - ri else None)
        cy0 = T + ri if Y < T + ri else (B - ri if Y > B - ri else None)
        return cx0 is None or cy0 is None or ((X - cx0) ** 2 + (Y - cy0) ** 2) ** 0.5 <= ri - 1.0
    area = [(x, y) for y in range(int(T) + 1, int(B) - 1) for x in range(int(L) + 1, int(R) - 1) if inside(x, y)]
    # 바탕 = 안쪽에서 가장 흔한 색, 글자 = 바탕과 가장 다른 색(계산 색은 oklch·color-mix 면 읽기 어려워 픽셀에서 정한다)
    from collections import Counter
    bg = tuple(bg_color) if bg_color else Counter(px[x, y] for x, y in area).most_common(1)[0][0]
    diff = lambda p: sum(abs(p[k] - bg[k]) for k in range(3))
    full = diff(tuple(text_color)) if text_color else max((diff(px[x, y]) for x, y in area), default=0)
    full = full or 1
    ink = [(x, y) for x, y in area if diff(px[x, y]) / full >= 0.5]
    if not ink:
        return {'name': name, 'ink': None, 'box': g}
    extra = []
    if include:
        for r in el.evaluate("(e, sel) => [...e.querySelectorAll(sel)].filter((c) => c.offsetParent).map((c) => { const b = c.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; })", include):
            extra.append(((r[0] - cx) * s, (r[1] - cy) * s, (r[2] - cx) * s, (r[3] - cy) * s))
    x0 = min(x for x, _ in ink); x1 = max(x for x, _ in ink) + 1
    y0 = min(y for _, y in ink); y1 = max(y for _, y in ink) + 1
    for a, b, c, d in extra:
        x0 = min(x0, a); y0 = min(y0, b); x1 = max(x1, c); y1 = max(y1, d)
    m = {'name': name, 'top': (y0 - T) / s, 'bottom': (B - y1) / s, 'left': (x0 - L) / s, 'right': (R - x1) / s, 'box': g}
    # 덩어리(아이콘·낱말) — 가로로 2.5px 넘게 떨어진 잉크 묶음마다 세로 가운데. 아이콘과 글자의 가운데가 같은 높이인지 본다.
    cols = sorted(set(x for x, _ in ink)); groups = [[cols[0], cols[0]]]
    for c in cols[1:]:
        if c - groups[-1][1] > 2.5 * s: groups.append([c, c])
        else: groups[-1][1] = c
    # 글자 노드 자리(DOM) — 그 위의 잉크 묶음은 '글자' 하나로 합친다. 낱말끼리는 글꼴 모양대로 높이가 달라(한글·영문 소문자 등) 견주지 않고,
    # 글자 노드가 아닌 잉크(::before 기호·SVG·그림 아이콘)만 글자 덩어리와 세로 가운데를 견준다.
    trs = el.evaluate("""e => { const out = []; const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.data.trim()) continue; const r = document.createRange(); r.selectNodeContents(n);
        for (const b of r.getClientRects()) if (b.width > 0 && b.height > 0) out.push([b.left, b.right]); } return out; }""")
    tx = [((l - cx) * s, (r - cx) * s) for l, r in trs]
    is_text = lambda a, b: any(a <= r and b + 1 >= l for l, r in tx)
    parts = []; text_ys = []; text_x = []
    for a, b in groups:
        ys = [y for x, y in ink if a <= x <= b]
        if tx and is_text(a, b):
            text_ys += [min(ys), max(ys)]; text_x += [a, b]; continue
        parts.append({'x': ((a - L) / s, (b + 1 - L) / s), 'top': (min(ys) - T) / s, 'bottom': (B - max(ys) - 1) / s,
                      'cy': ((min(ys) + max(ys) + 1) / 2 - (T + B) / 2) / s, 'icon': True})      # 양수 = 상자 가운데보다 아래
    if text_ys:
        parts.append({'x': ((min(text_x) - L) / s, (max(text_x) + 1 - L) / s), 'top': (min(text_ys) - T) / s, 'bottom': (B - max(text_ys) - 1) / s,
                      'cy': ((min(text_ys) + max(text_ys) + 1) / 2 - (T + B) / 2) / s, 'text': True})
        parts.sort(key=lambda q: q['x'][0])
    for a, b, c, d in extra:
        parts.append({'x': ((a - L) / s, (c - L) / s), 'top': (b - T) / s, 'bottom': (B - d) / s, 'cy': ((b + d) / 2 - (T + B) / 2) / s, 'dom': True})
    m['parts'] = parts
    m['dy'] = (m['bottom'] - m['top']) / 2       # 양수 = 글자가 위에 붙음
    m['dx'] = (m['right'] - m['left']) / 2       # 양수 = 글자가 왼쪽에 붙음
    # 일부러 왼쪽 맞춤인 줄(목록 항목·메뉴)은 좌우 여백을 견주지 않는다 — 그 뜻대로인지 눈으로 본다
    m['left_aligned'] = m['right'] - m['left'] > 8 and (g['justify'] in ('normal', 'flex-start', 'start', 'left') and g['align'] in ('start', 'left', '-webkit-left'))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
        im.save(os.path.join(out_dir, f'{name}-x3.png'))
        from PIL import ImageDraw
        z = 3
        big = im.resize((im.width * z, im.height * z), Image.NEAREST)
        d = ImageDraw.Draw(big)
        d.line([(0, (T + B) / 2 * z), (big.width, (T + B) / 2 * z)], fill=(230, 0, 0), width=2)
        d.line([(0, (y0 + y1) / 2 * z), (big.width, (y0 + y1) / 2 * z)], fill=(0, 90, 230), width=2)
        d.line([((L + R) / 2 * z, 0), ((L + R) / 2 * z, big.height)], fill=(230, 0, 0), width=1)
        d.line([((x0 + x1) / 2 * z, 0), ((x0 + x1) / 2 * z, big.height)], fill=(0, 90, 230), width=1)
        big.save(os.path.join(out_dir, f'{name}-zoom.png'))
        m['files'] = [os.path.join(out_dir, f'{name}-x3.png'), os.path.join(out_dir, f'{name}-zoom.png')]
    return m


def report(m):
    if m.get('top') is None:
        return f"{m['name']}: 글자 없음"
    return (f"{m['name']}: 위/아래 {m['top']:.2f}/{m['bottom']:.2f} · 좌/우 {m['left']:.2f}/{m['right']:.2f} · "
            f"차이 상하 {m['bottom'] - m['top']:+.2f} 좌우 {m['right'] - m['left']:+.2f} (화면 px)" + (' · 왼쪽 맞춤 줄' if m.get('left_aligned') else '')
            + (' · 덩어리 세로 가운데 ' + ' / '.join(f"{q['cy']:+.2f}" for q in m['parts']) if len(m.get('parts') or []) > 1 else ''))


def centered(m, max_diff=1.0):
    """위·아래 여백 차이와 왼쪽·오른쪽 여백 차이가 모두 max_diff(화면 px) 이하인지. 기본 1px = 300% 렌더링에서 3 기기 픽셀."""
    if m.get('top') is None: return False
    return abs(m['bottom'] - m['top']) <= max_diff and (m.get('left_aligned') or abs(m['right'] - m['left']) <= max_diff)


def parts_aligned(m, max_diff=1.0):
    """아이콘·글자 덩어리들의 세로 가운데가 서로 max_diff(화면 px) 안인지."""
    cys = [q['cy'] for q in (m.get('parts') or [])]
    return len(cys) < 2 or max(cys) - min(cys) <= max_diff
