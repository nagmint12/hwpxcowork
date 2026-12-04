/**
 * [hwpx-cowork] 2026-12-03 골라 붙이기의 형식 고르기 규칙(DOM 없음 — 시험이 부른다). 창은 `paste-special-dialog.ts`.
 */
/** 클립보드에서 읽은 자료(형식 → 값) */
export interface ClipboardSnapshot {
  text?: string;
  html?: string;
  rtf?: string;
  images: File[];
}

export type PasteSpecialKind = 'keep' | 'text' | 'html' | 'rtf' | 'image';

/** 고를 수 있는 형식(클립보드에 든 것만) — DOM 없음, 시험이 부른다 */
export function pasteSpecialChoices(s: ClipboardSnapshot): Array<{ kind: PasteSpecialKind; label: string }> {
  const out: Array<{ kind: PasteSpecialKind; label: string }> = [];
  const any = !!(s.text || s.html || s.rtf || s.images.length);
  if (any) out.push({ kind: 'keep', label: '원본 형식 유지(붙이기와 같음)' });
  if (s.text) out.push({ kind: 'text', label: '서식 없는 텍스트' });
  if (s.html) out.push({ kind: 'html', label: 'HTML 형식' });
  if (s.rtf) out.push({ kind: 'rtf', label: 'RTF 형식' });
  if (s.images.length) out.push({ kind: 'image', label: '그림' });
  return out;
}

/** 고른 형식만 담은 클립보드 자료(형식 → 값, 그림 파일) — DOM 없음 */
export function pasteSpecialPayload(s: ClipboardSnapshot, kind: PasteSpecialKind): { data: Record<string, string>; images: File[] } {
  const data: Record<string, string> = {};
  const put = (type: string, v: string | undefined) => { if (v) data[type] = v; };
  switch (kind) {
    case 'keep': put('text/plain', s.text); put('text/html', s.html); put('text/rtf', s.rtf); return { data, images: s.images };
    case 'text': put('text/plain', s.text); return { data, images: [] };
    case 'html': put('text/plain', s.text); put('text/html', stripHancomModel(s.html ?? '')); return { data, images: [] };
    case 'rtf': put('text/plain', s.text); put('text/rtf', s.rtf); return { data, images: [] };
    case 'image': return { data, images: s.images };
  }
}

/**
 * HTML 형식으로 붙일 때 한/글 문서 모델(hwpjson)·편집기 내부 복사 표지를 뺀다 — 그것이 있으면 붙이기 처리기가 HTML 이 아니라
 * 문서 모델·내부 복사본을 쓴다. 한/글 문서 모델은 HTML 주석·스크립트 자리에 실린다(`extractHwpJsonModel`).
 */
function stripHancomModel(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/\sdata-rhwp[\w-]*="[^"]*"/gi, '');
}

