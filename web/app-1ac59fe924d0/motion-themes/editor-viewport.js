const bridges = new WeakMap();

// 플러그인과 같은 공개 CommandServices를 사용한다. 문서가 바뀔 때마다 현재 뷰포트와 핸들을 다시 얻는다.
export function editorServices(frame) {
  const api = frame?.contentWindow?.rhwpStudio?.automation;
  if (!api || bridges.has(api)) return bridges.get(api);
  let bridge;
  const id = 'ext:cowork.viewport';
  api.registerCommand({id,label:'편집기 표시 위치',execute:services => { bridge=services; }});
  try { api.execute(id); } finally { api.unregisterCommand(id); }
  if (bridge) bridges.set(api,bridge);
  return bridge;
}

export function manualZoom(frame) {
  try {
    const view = editorServices(frame)?.getViewportManager();
    return view && view.getZoomFitMode?.() === 'none' ? view.getZoom() : null;
  } catch { return null; }
}

export function restoreManualZoom(frame, zoom) {
  if (!(Number.isFinite(zoom) && zoom>0)) return;
  try {
    const view = editorServices(frame)?.getViewportManager();
    if (view && (view.getZoom() !== zoom || view.getZoomFitMode?.() !== 'none')) view.setZoom(zoom);
  } catch { /* 해당 기능이 없는 편집기 */ }
}
