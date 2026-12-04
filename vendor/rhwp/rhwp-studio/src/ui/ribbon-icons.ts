// HWPX Cowork 도구 상자용 24 × 24 선 아이콘. 둘째 경로는 강조색을 따른다.
const sheet = 'M5 3h9l5 5v13H5z M14 3v5h5';
const box = 'M3 5h18v14H3z';
const grid = 'M2.5 4.5h19v15h-19z M3 10h18 M9 5v14';
const lens = 'M15.5 15.5 21 21 M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z';
const image = 'M3 5h18v14H3z M3 16l5-5 4 4 4-6 5 7';
const lines = 'M4 5h16 M4 10h12 M4 15h16 M4 20h9';
const memo = 'M3 4h18v12H10l-5 4v-4H3z';
const bend = 'M5 9h9a6 6 0 0 1 0 12';

const paths = {
  aiRequest: [memo, 'm12 6 1.2 3.2L16.5 10.5l-3.3 1.2L12 15l-1.2-3.3-3.3-1.2 3.3-1.3z'],
  newDoc: [sheet, 'M8 14h8 M12 10v8'],
  folder: ['M2 18V5h7l2 3h9v3', 'M2 19l3-8h17l-3 8z'],
  save: ['M3 3h14l4 4v14H3z M7 3v6h9V3', 'M7 21v-8h10v8 M13 5v2'],
  saveAs: ['M3 20V3h13l4 4v4 M7 3v6h8V3', 'm11 17 7-7 3 3-7 7-4 1z'],
  print: ['M6 9V3h12v6 M6 17H3V9h18v8h-3', 'M6 14h12v7H6z M17 11h1'],
  export: ['M13 3H5v18h14v-6', 'M11 13 21 3 M15 3h6v6'],
  paste: ['M8 5H4v16h16V5h-4 M9 3h6v4H9z', 'M8 11h8 M8 15h6'],
  cut: ['M4 4l14 15 M20 4 6 19', 'M7.5 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M22.5 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0'],
  copy: ['M4 15V3h11v3', 'M8 8h12v13H8z M11 12h6 M11 16h4'],
  brush: ['m9 13 8-10 4 4-10 8', 'M10 14c-7-2-4 5-8 6 5 3 12-1 8-6z'],
  undo: [bend, 'm9 4-5 5 5 5'],
  redo: ['M19 9h-9a6 6 0 0 0 0 12', 'm15 4 5 5-5 5'],
  find: [lens, 'M6 9a4 4 0 0 1 4-3'],
  replace: ['M13 9a5 5 0 1 1-10 0 5 5 0 0 1 10 0 M12 13l4 4', 'M5 19h15m-3-3 3 3-3 3'],
  go: ['M4 4h9 M4 9h6 M4 14h6 M4 19h9', 'M12 12h9m-4-4 4 4-4 4'],
  zoom: [lens, 'M7 10h6 M10 7v6'],
  fitPage: ['M4 8V3h5 M15 3h5v5 M4 16v5h5 M15 21h5v-5', 'M8 6h8v12H8z'],
  fitWidth: ['M3 5v14 M21 5v14', 'M6 12h12 M9 9l-3 3 3 3m6-6 3 3-3 3'],
  marks: ['M12 5H8a4 4 0 0 0 0 8h4 M12 5v16 M16 5v16', 'M8 4h12'],
  grid: [box, 'M9 5v14 M15 5v14 M3 10h18 M3 14h18'],
  table: [grid, 'M9 14h12 M15 10v9'],
  image: [image, 'M10 8h.1'],
  shape: ['M3 4h11v11H3z', 'M21 15a6 6 0 1 1-12 0 6 6 0 0 1 12 0z'],
  textbox: [box, 'M7 9h10 M12 9v7 M10 16h4'],
  chart: ['M3 3v18h19', 'M7 17v-5h3v5 M12 17V6h3v11 M17 17V9h3v8'],
  equation: ['M3 16h3l3 4 3-15h9', 'M14 11l5 6 M19 11l-5 6'],
  symbol: ['M4 18v2h6v-3a6 6 0 1 1 4 0v3h6v-2', 'M8 10a4 4 0 0 1 4-4'],
  link: ['m9 15-2 2a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0', 'm15 9 2-2a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0 M8 14l8-6'],
  bookmark: ['M6 3h12v18l-6-4-6 4z', 'M9 7h6'],
  style: ['M3 4h18v16H3z M3 9h18', 'M7 16l2-4 2 4m3-3h4m-4 3h3'],
  char: ['m3 18 6-14 6 14 M5 13h8', 'M13 21h8 M17 18l3-7'],
  para: [lines, 'M15 11h6m-3-3 3 3-3 3'],
  outline: ['M3 5h2v3H3z M6 12h2v3H6z M9 18h2v3H9z', 'M9 6h12 M12 13h9 M15 19h6'],
  numbering: ['M3 4h2v5 M3 9h4 M3 15q4-4 4 0l-4 4h4', 'M10 6h11 M10 17h11'],
  bullets: ['M3 5h2v2H3z M3 11h2v2H3z M3 17h2v2H3z', 'M9 6h12 M9 12h12 M9 18h12'],
  levelUp: ['M3 4h18 M10 10h11 M10 15h8 M3 20h18', 'm7 9-4 3 4 3'],
  levelDown: ['M3 4h18 M10 10h11 M10 15h8 M3 20h18', 'm3 9 4 3-4 3'],
  paper: [sheet, 'M8 17h8 M9 15v2m3-3v3m3-2v2'],
  portrait: ['M6 2.5h12v19H6z', 'M9 7h6 M9 11h6 M9 15h4'],
  landscape: ['M2.5 6h19v12h-19z', 'M6 10h12 M6 14h8'],
  margins: ['M4 2.5h16v19H4z', 'M8 6h8v12H8z'],
  border: ['M4 3h16v18H4z M7 6h10v12H7z', 'M9 10h6 M9 14h4'],
  master: ['M3 17V3h12 M7 6h13v15H7z', 'M10 10h7 M10 13h7 M10 17h4'],
  header: ['M5 3h14v18H5z', 'M5 7h14 M8 5h8 M8 13h7'],
  footer: ['M5 3h14v18H5z', 'M5 16h14 M8 19h8 M8 8h7'],
  pageNum: [sheet, 'm10 11-1 7m5-7-1 7m-6-5h9m-9 3h9'],
  hide: ['M4 12s3-6 8-6 8 6 8 6-3 6-8 6-8-6-8-6z', 'M4 20 20 4'],
  columns: ['M3 4h18v16H3z', 'M7 8h3m4 0h3M7 12h3m4 0h3M7 16h3m4 0h3'],
  pageBreak: ['M5 9V3h14v6 M5 16v5h14v-5', 'M2 12h4m3 0h5m3 0h5'],
  section: ['M4 3h12l4 4v14H4z', 'M8 7h5 M8 11h8m-8 4h3m2 0h3m-8 3h5'],
  cell: [grid, 'M12 13h6v4h-6z'],
  addRow: [grid, 'M13 15h6m-3-3v6'],
  delRow: [grid, 'M13 15h6'],
  merge: ['M2 5h20v14H2z', 'M4 12h5m-2-2 2 2-2 2m13-2h-5m2-2-2 2 2 2'],
  split: ['M2 5h20v14H2z', 'M12 5v14 M9 12H5m2-2-2 2 2 2m8-2h4m-2-2 2 2-2 2'],
  sum: ['M19 4H6l7 8-7 8h13', 'M19 4v3 M19 17v3'],
  crop: ['M5 2v16h17 M2 6h16v16', 'M9 14l12-12'],
  effects: [image, 'm17 3 .8-2 .8 2 2.4.8-2.4.8-.8 2-.8-2-2-.8z'],
  rotateRight: ['M19.4 15a8 8 0 1 1-.8-8L20 9', 'M20 4v5h-5'],
  rotateLeft: ['M4.6 15a8 8 0 1 0 .8-8L4 9', 'M4 4v5h5'],
  flip: ['M2 17l7-11v11z M15 6l7 11h-7z', 'M12 3v3m0 3v5m0 3v4'],
  flipVertical: ['M6 2l11 7H6z M17 15 6 22v-7z', 'M3 12h3m3 0h5m3 0h4'],
  front: ['M3 3h12v12H3z M8 18v3h13V9h-3', 'M6 7h6 M6 10h4'],
  back: ['M3 3h12v4 M3 3v12h4 M9 9h12v12H9z', 'M12 13h6 M12 16h4'],
  memo: [memo, 'M8 10h8 M12 6v8'],
  delete: ['M4 6h16 M6 6l1 15h10l1-15 M9 6V3h6v3', 'M10 10v7 M14 10v7'],
  prev: [memo, 'm13 7-4 3 4 3'],
  next: [memo, 'm10 7 4 3-4 3'],
  track: [sheet, 'm8 17 1-4 7-7 3 3-7 7z'],
  accept: [sheet, 'm8 14 3 3 6-7'],
  reject: [sheet, 'm9 11 6 6m0-6-6 6'],
  history: ['M4 12a8 8 0 1 0 2-5 M3 4v5h5', 'M12 7v6l4 2'],
  compare: ['M2 4h9v16H2z M14 4h8v16h-8z', 'M5 8h3 M5 12h3 M17 9h2 M17 14h2'],
  toc: [sheet, 'M8 11h5m3 0h.1M8 14h4m4 0h.1M8 17h6m2 0h.1'],
  refresh: ['M4 9a8 8 0 0 1 14-3l2 3 M20 15A8 8 0 0 1 6 18l-2-3', 'M20 4v5h-5 M4 20v-5h5'],
  options: ['M3 6h5m4 0h9 M3 12h11m4 0h3 M3 18h3m4 0h11', 'M8 4h4v4H8z M14 10h4v4h-4z M6 16h4v4H6z'],
} as const;

// [hwpx-cowork] 2026-12-03 리본 그림은 편집 탭 기본 도구 상자와 같은 한컴 아이콘 묶음(icon_small_ko.svg — 다크는 _dark)의
// 18px 그림을 쓴다(사용자 지시 '원래 rhwp 리본과 같은 느낌'). 칸 = [열, 행](40px 격자, toolbar.css 의 calc(-40px * n) 과 같은 셈),
// 문자열은 toolbar.css 의 아이콘 클래스(조판·문단 부호는 CSS 글자 그림). 도구 상자가 글자 그림(.tb-icon-text)을 쓰는 명령은 같은 글자.
const sprites = {
  zoom: [4, 24], fitPage: [3, 24], fitWidth: [2, 24], ctrlMark: 'icon-ctrl-mark', paraMark: 'icon-para-mark', grid: 'icon-grid',
  transparentBorder: [11, 14], gridSettings: [5, 24], formMode: [1, 6], formatToolbar: [20, 4],
  table: 'icon-table', image: 'icon-image', shape: 'icon-shape', textbox: 'icon-textbox', chart: [6, 3], equation: [28, 0],
  symbol: 'icon-symbols', insertFile: [0, 6], link: 'icon-hyperlink', bookmark: [0, 4], footnote: 'icon-footnote', endnote: 'icon-endnote',
  manageStyles: [14, 4], char: 'icon-char-shape', para: 'icon-para-shape', paraNumShape: [8, 8], bulletShape: [9, 8], outlineShape: [11, 8],
  paper: 'icon-page-setup', margins: [0, 15], portrait: [8, 0], landscape: [9, 0], master: [5, 6], pageBorder: [10, 2],
  header: 'icon-header', footer: 'icon-footer', pageNum: [3, 4], newPageNum: [5, 5], hide: [12, 2], columns: [16, 4], section: [22, 2],
  pageBreak: [10, 0], columnBreak: [16, 0], sectionBreak: [17, 0],
  cellProps: [20, 1], addRow: [8, 14], delRow: [0, 14], merge: [2, 14], split: [13, 14], widthEqual: [4, 14], heightEqual: [5, 14],
  sum: [23, 2], avg: [11, 29], autoFill: [2, 28],
  objProps: 'icon-obj-props', crop: [10, 1], effects: [13, 18], replacePicture: [1, 3], savePicture: [1, 0], caption: [17, 3],
  front: [1, 18], back: [3, 18],
  memo: [19, 30], memoDelete: [18, 29], prev: [1, 25], next: [2, 25], memoAll: [28, 5], track: [11, 2], accept: [13, 3], reject: [15, 3],
  toc: [20, 4], refresh: [26, 2], tocMark: [0, 4], options: [20, 2],
  aiRequest: [28, 1], aiQuickReview: [27, 14], aiQuickRewrite: [27, 11],
} as const satisfies Record<string, readonly [number, number] | string>;
const glyphs = {
  numbering: '1.', levelUp: '⇤', levelDown: '⇥', rotateLeft: '↶', rotateRight: '↷', flip: '⇄', flipVertical: '⇅',
  history: '⧉', compare: '≍',
} as const;
export type RibbonIcon = keyof typeof paths | keyof typeof sprites | keyof typeof glyphs;

/** 편집 탭 도구 상자와 같은 그림(한컴 아이콘 칸 또는 도구 상자 글자 그림)인지 — 시험용 */
export function isToolboxIcon(icon: string): boolean {
  return Object.hasOwn(sprites, icon) || Object.hasOwn(glyphs, icon);
}

/** [hwpx-cowork] 2026-12-04 플러그인이 넘긴 그림 이름이 리본 그림 묶음에 있는지(없으면 리본이 기본 그림으로 바꾼다) */
export function hasRibbonIcon(icon: unknown): icon is RibbonIcon {
  return typeof icon === 'string' && (Object.hasOwn(sprites, icon) || Object.hasOwn(glyphs, icon) || Object.hasOwn(paths, icon));
}

export function createRibbonIcon(icon: RibbonIcon): HTMLElement | SVGSVGElement {
  if (Object.hasOwn(sprites, icon)) {
    const cell = sprites[icon as keyof typeof sprites];
    const span = document.createElement('span');
    span.setAttribute('aria-hidden', 'true');
    if (typeof cell === 'string') span.className = 'tb-sprite ' + cell;
    else {
      span.className = 'tb-sprite';
      span.style.backgroundPosition = `${-40 * cell[0]}px ${-40 * cell[1]}px`;
    }
    return span;
  }
  if (Object.hasOwn(glyphs, icon)) {
    const span = document.createElement('span');
    span.className = 'tb-icon-text';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = glyphs[icon as keyof typeof glyphs];
    return span;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of paths[icon as keyof typeof paths]) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
