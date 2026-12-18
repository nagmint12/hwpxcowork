import { editorServices } from './editor-viewport.js';

// 도구 메뉴·우클릭·단축키가 함께 쓰는 성공한 편집 명령을 본다. 같은 이력에 온 여러 갱신 알림은 한 번만 그린다.
export function observeEditorToc(services, show) {
  const input = services?.getInputHandler();
  const history = input?.history;
  if (!history?.peekUndoTop || !services.eventBus?.on) return null;
  let last = history.peekUndoTop();
  const seen = new WeakSet();
  if (last) seen.add(last);
  return services.eventBus.on('document-mutated', source => {
    try {
      const command = history.peekUndoTop();
      if (command === last) return;
      last = command;
      if (source !== 'input-handler-edit' || !command || history.canRedo() || seen.has(command)) return;
      const all = command.type === 'snapshot:updateAllTablesOfContents';
      if (!all && command.type !== 'snapshot:updateTableOfContents') return;
      seen.add(command);
      const fields = services.wasm.listTablesOfContents();
      if (!fields.length) return;
      const pos = input.getCursorPosition();
      const current = fields.find(r => r.sec === pos.sectionIndex && pos.paragraphIndex >= r.start && pos.paragraphIndex <= r.end);
      show(all ? fields : [current || fields[0]]);
    } catch { /* 표시 오류가 편집 명령에 전파되지 않게 한다. */ }
  });
}

// 내 수정본의 차례는 아직 서버 문단 주소가 없다. 현재 편집기의 물리 문단과 배율을 그대로 쓴다.
export function editorTocRows(view, fields) {
  const services = editorServices(view.frame), wasm = services.wasm;
  const vs = services.getInputHandler().virtualScroll;
  const zoom = services.getViewportManager().getZoom(), width = view.content.clientWidth;
  return fields.flatMap(r => wasm.getSelectionRects(r.sec, r.start, 0, r.end, wasm.getParagraphLength(r.sec, r.end)))
    .filter(r => r.width > 1 && r.height > 0)
    .map(r => ({ x: vs.getPageLeftResolved(r.pageIndex, width) + r.x * zoom, y: vs.getPageOffset(r.pageIndex) + r.y * zoom,
      w:r.width * zoom, h:r.height * zoom }));
}
