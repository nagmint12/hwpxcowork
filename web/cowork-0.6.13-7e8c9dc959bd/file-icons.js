// [hwpx-cowork] 문서 종류 아이콘(문서함 목록 맨 왼쪽·새 문서 창 — 2026-12-01 사용자 지시 '파일 형식이 그 종류로 보이게').
// 한컴·Microsoft·Adobe 의 제품 아이콘(상표)은 쓰지 않는다 — 접힌 모서리 종이 + 종류 색 띠 + 확장자 글자로 직접 그린 일반 아이콘.
// 사용자가 따로 만든 아이콘으로 바꿀 때는 TYPES 의 그림만 바꾸면 된다(부르는 쪽은 fileIcon(kind)·docKind(d) 만 쓴다).

/** 종류 → 띠 글자·색(흰 글자와 대비 4.5:1 이상)·종이 위 무늬 */
const TYPES = {
  hwpx: { label: 'HWPX', color: '#1565c0', motif: 'lines' },
  hwp: { label: 'HWP', color: '#0d47a1', motif: 'lines' },
  docx: { label: 'DOCX', color: '#3949ab', motif: 'lines' },
  pptx: { label: 'PPTX', color: '#c4410c', motif: 'slide' },
  xlsx: { label: 'XLSX', color: '#1e7a3c', motif: 'grid' },
  pdf: { label: 'PDF', color: '#c62828', motif: 'lines' },
  md: { label: 'MD', color: '#455a64', motif: 'lines' },
  html: { label: 'HTML', color: '#8e24aa', motif: 'code' },
};
const FALLBACK = { label: 'FILE', color: '#607080', motif: 'lines' };

const MOTIF = {
  lines: (c) => `<path d="M7.5 5.5h7M7.5 8.5h11M7.5 11.5h11" stroke="${c}" stroke-width="1.2" stroke-linecap="round" opacity=".45"/>`,
  slide: (c) => `<rect x="7.5" y="4.5" width="11" height="7.5" rx="1" fill="none" stroke="${c}" stroke-width="1.2" opacity=".55"/><path d="M9.5 9.5l2-2 1.5 1.5 1.5-1.5 2 2" fill="none" stroke="${c}" stroke-width="1" stroke-linejoin="round" opacity=".55"/>`,
  grid: (c) => `<path d="M7.5 4.5h11v8h-11zM7.5 8.5h11M11.2 4.5v8M14.9 4.5v8" fill="none" stroke="${c}" stroke-width="1" opacity=".55"/>`,
  code: (c) => `<path d="M10 5.5l-2.5 3 2.5 3M16 5.5l2.5 3-2.5 3M14 5l-2 7" fill="none" stroke="${c}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>`,
};

const cache = new Map();
/** 종류 아이콘 SVG 글(꾸밈 — aria-hidden, 이름은 옆 글이 말한다) */
export function fileIcon(kind) {
  const k = TYPES[kind] ? kind : '';
  if (cache.has(k)) return cache.get(k);
  const t = TYPES[k] || FALLBACK;
  const fit = t.label.length >= 4 ? ' textLength="15.5" lengthAdjust="spacingAndGlyphs"' : '';
  const svg = `<svg class="ftype" data-ftype="${k || 'file'}" viewBox="0 0 26 30" width="26" height="30" aria-hidden="true" focusable="false">`
    + `<path d="M6 1h11.5L24 7.5V27a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2z" fill="#fff" stroke="${t.color}" stroke-width="1.3"/>`
    + `<path d="M17.5 1v4.5a2 2 0 0 0 2 2H24" fill="none" stroke="${t.color}" stroke-width="1.3"/>`
    + MOTIF[t.motif](t.color)
    + `<rect x="1" y="15" width="19.5" height="9.5" rx="2" fill="${t.color}"/>`
    + `<text x="10.75" y="22.3" text-anchor="middle" font-family="Arial, 'Segoe UI', sans-serif" font-size="6.6" font-weight="700" fill="#fff"${fit}>${t.label}</text>`
    + '</svg>';
  cache.set(k, svg);
  return svg;
}

/** 문서함 줄의 종류: office 문서는 그 종류, 한글 문서는 파일 이름(.hwp 로 올린 것은 HWP) */
export function docKind(d) {
  if (d?.office) return String(d.office);
  return /\.hwp$/i.test(String(d?.fileName || '')) ? 'hwp' : 'hwpx';
}

/** 새 문서 창의 종류 이름(한글은 늘, 나머지는 서버가 만들 수 있다고 알린 것만 — /api/office/config 의 create) */
export const NEW_DOC_KINDS = [
  { kind: 'hwpx', label: '한글', ext: '.hwpx' },
  { kind: 'docx', label: 'Word', ext: '.docx' },
  { kind: 'pptx', label: 'PowerPoint', ext: '.pptx' },
  { kind: 'xlsx', label: 'Excel', ext: '.xlsx' },
  { kind: 'md', label: 'Markdown', ext: '.md' },
  { kind: 'html', label: 'HTML', ext: '.html' },
];
