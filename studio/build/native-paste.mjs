// Also executed against the real WASM in native_paste_format.test.mjs.
export function pasteWithParagraphFormat(doc, Document, sec, para, path, offset, bytes) {
  // The core retains complete source styles/sections in a truly empty document.
  // Its decision also protects private clipboard ids and nonempty master pages.
  if (typeof doc.canAdoptDocumentFragment === 'function' && doc.canAdoptDocumentFragment(sec, para, path, offset)) {
    return doc.pasteDocumentFragment(sec, para, path, offset, bytes);
  }
  const cells = JSON.parse(path);
  const length = cells.length ? doc.getCellParagraphLengthByPath(sec, para, path) : doc.getParagraphLength(sec, para);
  const codes = JSON.parse(doc.getCodeControls(JSON.stringify({ sec, para, cellPath: cells })));
  if (offset === 0 && length === 0 && codes.length === 0) {
    // An empty destination has no paragraph formatting to retain. Import the
    // source's first paragraph before insertion, including its direct overrides.
    // Existing text/codes retain their destination paragraph formatting.
    // [hwpx-cowork] 2026-12-28 서식만 읽으므로 쪽 배치 없이 연다(그 길이 없는 옛 엔진은 보통 열기).
    // 이 바이트를 앞 단계가 열었을 때 읽어 둔 첫 문단 서식이 있으면 다시 열지 않는다(clipboard-page-setup.ts 의 noteFormat —
    // 1,002쪽 조각은 여는 데만 2.2초다).
    const known = Reflect.get(globalThis, '__hwpxFragmentFormats')?.get(bytes);
    const source = known ? null : typeof Document.openWithoutLayout === 'function' ? Document.openWithoutLayout(bytes) : new Document(bytes);
    try {
      const brush = known ? known.brush : source.exportFormatBrush(0, 0, '[]', 0);
      const info = known ? known.info : JSON.parse(source.getFormatBrushInfo(0, 0, '[]', 0));
      const targets = JSON.stringify([{ sec, para, path: cells.map(c => Array.isArray(c) ? c : [c.controlIndex, c.cellIndex, c.cellParaIndex]), start: 0, end: 0 }]);
      if (info.hasParagraphStyle) doc.applyFormatBrush(targets, brush, 'paragraphStyle');
      doc.applyFormatBrush(targets, brush, 'paragraph');
    } finally { source?.free(); }
  }
  return doc.pasteDocumentFragment(sec, para, path, offset, bytes);
}
