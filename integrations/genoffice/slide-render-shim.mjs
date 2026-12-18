// [hwpx-cowork] 2026-12-16 PPT 쪽 그림 미리보기 — GenOffice 슬라이드 SVG 내보내기(apps/slides/src/renderer/export-svg.ts)를 브라우저 없이 쓰려는 최소 대역.
// export-svg 는 그림 자료를 `instanceof HTMLCanvasElement` 로 가르고 HTMLImageElement 의 currentSrc·naturalWidth 를 읽는다.
// 캔버스는 '2D 그리기 문맥이 없는 캔버스'로 둔다 — GenOffice 의 효과 도우미(konva-adapter)는 jsdom 처럼 문맥이 없으면 효과 없이 돌아가는 길이 있다.
// 그래도 실패한 요소는 slide-render-entry.mjs 가 효과를 걷어 다시 그린다(그린 것·걷은 것은 영수증 칸으로).
// 이 파일은 묶음의 맨 앞에서 읽힌다(GenOffice 코드는 고치지 않음). 서버 작업자 스레드 안에서만 쓰인다(전역 대역이 서버 본체에 닿지 않게).
if (typeof globalThis.HTMLCanvasElement === 'undefined') {
  globalThis.HTMLCanvasElement = class HTMLCanvasElement {
    constructor() { this.width = 0; this.height = 0; }
    getContext() { return null; }
    toDataURL() { return ''; }
  };
}
if (typeof globalThis.HTMLImageElement === 'undefined') {
  globalThis.HTMLImageElement = class HTMLImageElement {
    constructor(src = '', width = 0, height = 0) {
      this.src = src; this.currentSrc = src;
      this.naturalWidth = width; this.naturalHeight = height; this.width = width; this.height = height;
      this.complete = true;
    }
  };
}
if (typeof globalThis.Path2D === 'undefined') {
  globalThis.Path2D = class Path2D {
    addPath() {} closePath() {} moveTo() {} lineTo() {} bezierCurveTo() {} quadraticCurveTo() {} arc() {} arcTo() {} ellipse() {} rect() {} roundRect() {}
  };
}
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement: (tag) => (String(tag).toLowerCase() === 'canvas' ? new globalThis.HTMLCanvasElement() : {}),
  };
}
