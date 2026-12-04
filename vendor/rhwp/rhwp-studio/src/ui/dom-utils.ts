const SVG_ROOT = 'svg';

/** 메뉴·리본·명령 팔레트에서 연 선택창을 화면에 보이는 도구에 붙인다. */
export function commandPopupAnchor(command: string, source: unknown): HTMLElement | null {
  if (source instanceof HTMLElement && source.getClientRects().length) return source;
  const tool = document.querySelector<HTMLElement>(`#command-ribbon [data-cmd="${command}"]`);
  if (tool?.getClientRects().length) return tool;
  return document.getElementById('ribbon-tab-' + command.split(':')[0]);
}

/** SVG XML 문자열을 파싱해 대상 요소에 추가한다. */
export function appendSvgMarkup(parent: Element, svgMarkup: string): void {
  const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return;

  const root = parsed.documentElement;
  if (root.nodeName.toLowerCase() !== SVG_ROOT) return;

  parent.appendChild(document.importNode(root, true));
}

export function makeOption(value: string, label: string): HTMLOptionElement {
  const option = document.createElement('option');
  option.value = value;
  option.textContent = label;
  return option;
}
