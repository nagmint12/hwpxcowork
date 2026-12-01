export function shapeDialog(doc, kind) {
  const selector = kind === 'char' ? '.dialog-wrap.cs-dialog' : kind === 'para' ? '.dialog-wrap.ps-dialog' : null;
  if (!selector) return null;
  return [...(doc?.querySelectorAll(selector) || [])].find(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) || null;
}

// 같은 동작이 요청 창·작업 패널·문서 옆 카드에 함께 있다. 실제로 누를 수 있는 사본을 먼저 가리킨다.
function visibleControl(doc, candidates) {
  const sized = candidates.filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  if (!doc?.elementFromPoint) return sized[0] || null;
  for (const el of sized) {
    const r = el.getBoundingClientRect();
    const hit = doc.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if (hit && el.contains(hit)) return el;
  }
  return sized[0] || null; // 화면 밖 후보는 튜토리얼이 해당 목록 안으로 스크롤한다.
}

export function proposalControl(doc, pid, action, rid) {
  if (!/^\d+$/.test(String(pid)) || !/^\d+$/.test(String(rid))) return null;
  const variants = action === 'apply' ? [['rs-live','rs-adopt','rs-apply'], ['rc-live','rc-adopt','rc-apply']] : action === 'undo' ? [['rs-undo'], ['rc-undo']] : [['rs-reject'], ['rc-reject']];
  const roots = [`.result[data-rid="${rid}"] [data-pid="${pid}"]`, `.rcard[data-kind="proposal"] [data-rid="${rid}"][data-pid="${pid}"]`];
  const candidates = new Set();
  for (let index = 0; index < roots.length; index++) for (const cls of variants[index]) {
    for (const el of doc?.querySelectorAll(`${roots[index]} button.${cls}:not(:disabled)`) || []) candidates.add(el);
  }
  return visibleControl(doc,[...candidates]);
}

// 요청별 일괄 반영 단추. 다른 요청 카드의 반영 단추로 초점이 넘어가지 않게 한다.
export function requestControl(doc, rid) {
  if (!/^\d+$/.test(String(rid))) return null;
  const selector = `.result[data-rid="${rid}"] .req-actions[data-rid="${rid}"] button.ra-adopt:not(:disabled)`;
  return visibleControl(doc,[...(doc?.querySelectorAll(selector) || [])]);
}
