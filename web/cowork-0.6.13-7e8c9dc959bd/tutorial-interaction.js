// 앱 입력을 제한하지 않고 실제로 일어난 클릭·복사만 진행 판단에 전달합니다.
export function observeTutorialInput(document, { onClick, onClipboard = () => {} }) {
  document.addEventListener('click', onClick, true);
  document.addEventListener('copy', onClipboard);
  document.addEventListener('cut', onClipboard);
  return () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('copy', onClipboard);
    document.removeEventListener('cut', onClipboard);
  };
}

export function createTutorialDrag(bubble) {
  let drag = null;
  let position = null;
  const stop = () => {
    const pointerId = drag?.pointerId;
    drag = null;
    bubble.classList.remove('tour-dragging');
    if (pointerId != null && bubble.hasPointerCapture(pointerId)) bubble.releasePointerCapture(pointerId);
  };
  bubble.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || !bubble.classList.contains('tour-floating')
      || !event.target.closest('.tour-head') || event.target.closest('button')) return;
    const { left, top } = bubble.getBoundingClientRect();
    drag = { pointerId: event.pointerId, x: left - event.clientX, y: top - event.clientY };
    // 카드를 다시 그려도 살아 있는 상위 요소에서 포인터를 잡는다.
    bubble.setPointerCapture(event.pointerId);
    bubble.classList.add('tour-dragging');
    event.preventDefault();
  });
  bubble.addEventListener('pointermove', event => {
    if (drag?.pointerId === event.pointerId) position = { x: event.clientX + drag.x, y: event.clientY + drag.y };
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    bubble.addEventListener(type, event => { if (drag?.pointerId === event.pointerId) stop(); });
  }
  return {
    get position() { return position; },
    reset() { stop(); position = null; },
  };
}
