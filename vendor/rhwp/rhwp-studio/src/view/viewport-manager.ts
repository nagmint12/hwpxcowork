import type { EventBus } from '@/core/event-bus';
import {
  CENTER_ZOOM_ANCHOR,
  normalizeZoomAnchor,
  type ZoomAnchor,
} from './zoom-anchor.ts';
import { MAX_DOCUMENT_ZOOM, MIN_DOCUMENT_ZOOM } from './page-arrangement.ts';
import {
  DEFAULT_PAGE_MOVEMENT,
  normalizePageMovementSettings,
  type PageMovementSettings,
} from './page-movement.ts';
import type { ZoomFitMode } from './zoom-fit.ts';
import { ZoomInputSettle, type ZoomInputSettleHost } from './zoom-input-settle.ts';

const ZOOM_SETTLE_EPSILON = 0.001;
const ZOOM_SMOOTHING_TIME_MS = 16;
const WHEEL_ZOOM_SENSITIVITY = 0.00625;
const MAX_WHEEL_DELTA_PX = 120;

export class ViewportManager {
  private scrollY = 0;
  private scrollX = 0;
  private viewportWidth = 0;
  private viewportHeight = 0;
  private zoom = 1.0;
  private container: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resolutionQuery: MediaQueryList | null = null;
  private resizeAnimationFrame: number | null = null;
  private syncedChromeResize = false;
  private scrollAnimationFrame: number | null = null;
  private zoomAnimationFrame: number | null = null;
  private zoomAnimationTimestamp: number | null = null;
  private zoomAnimating = false;
  private zoomTarget = 1.0;
  private zoomAnchor: ZoomAnchor = CENTER_ZOOM_ANCHOR;
  private zoomFitMode: ZoomFitMode = 'none';
  private pageMovement: PageMovementSettings = { ...DEFAULT_PAGE_MOVEMENT };
  private onScrollBound: () => void;
  private onWheelBound: (e: WheelEvent) => void;
  private onZoomAnimationFrameBound: (timestamp: number) => void;
  private onResizeObserverErrorBound: (e: ErrorEvent) => void;
  private eventBus: EventBus;
  private readonly zoomInputSettle: ZoomInputSettle;

  constructor(eventBus: EventBus, settleHost?: ZoomInputSettleHost, quietMs?: number) {
    this.eventBus = eventBus;
    this.zoomInputSettle = new ZoomInputSettle(
      generation => this.eventBus.emit('zoom-raster-ready', generation), settleHost, quietMs,
    );
    this.onScrollBound = this.onScroll.bind(this);
    this.onWheelBound = this.onWheel.bind(this);
    this.onZoomAnimationFrameBound = this.onZoomAnimationFrame.bind(this);
    this.onResizeObserverErrorBound = this.onResizeObserverError.bind(this);
  }

  /** 스크롤 컨테이너에 연결한다 */
  attachTo(container: HTMLElement): void {
    this.detach();
    this.container = container;
    container.addEventListener('scroll', this.onScrollBound, { passive: true });
    container.addEventListener('wheel', this.onWheelBound, { passive: false });

    // 크로미움은 이 경고를 실제 스크립트 예외가 아니라 window `error` 이벤트로 합성
    // 보고한다. 아래 콜백이 동기 DOM 변이를 하지 않아도(매크로태스크로 미룸) 대형
    // 문서 초기 렌더처럼 같은 프레임에 다른 요소들이 대량으로 리사이즈되면 여전히
    // 뜰 수 있는, 기능에 영향 없는 잡음이라 uncaught error 로 새지 않게 막는다.
    window.addEventListener('error', this.onResizeObserverErrorBound);

    this.resizeObserver = new ResizeObserver(this.onObservedResize);
    this.resizeObserver.observe(container);
    this.watchDisplayResolution();
    this.updateViewportSize();
  }

  private readonly onObservedResize = (): void => {
    // [hwpx-cowork] 2026-12-30 `syncChromeResize` 가 이미 맞춘 크기의 뒤늦은 알림은 다시 배치하지 않는다.
    const synced = this.syncedChromeResize;
    this.syncedChromeResize = false;
    if (synced && this.container?.clientWidth === this.viewportWidth
      && this.container.clientHeight === this.viewportHeight) return;
    this.scheduleResize();
  };

  /**
   * [hwpx-cowork] 2026-12-30 문서 위의 도구 상자를 코드가 펼치거나 접은 직후 부른다. 크기 알림을 기다리지 않고 같은 프레임에
   * 배치와 스크롤을 맞춰, 글이 한 번 밀렸다가 돌아오는 화면이 보이지 않게 한다.
   */
  syncChromeResize(): void {
    if (!this.container) return;
    if (this.container.clientWidth === this.viewportWidth && this.container.clientHeight === this.viewportHeight) return;
    this.syncedChromeResize = true;
    this.updateViewportSize();
    this.eventBus.emit('viewport-resize', this.viewportWidth, this.viewportHeight);
  }

  /** [hwpx-cowork] 스크롤 영역의 위끝(화면 y) — 위쪽 도구 상자가 자리를 바꿨는지 볼 때 쓴다. */
  getScreenTop(): number {
    return this.container?.getBoundingClientRect().top ?? 0;
  }

  private readonly scheduleResize = (): void => {
    if (this.resizeAnimationFrame !== null) return;
    // ResizeObserver가 전달되는 프레임을 벗어난 뒤 새 배치와 화면 해상도를 함께 반영한다.
    this.resizeAnimationFrame = window.setTimeout(() => {
      this.resizeAnimationFrame = null;
      if (!this.container) return;
      this.updateViewportSize();
      this.eventBus.emit('viewport-resize', this.viewportWidth, this.viewportHeight);
    }, 0);
  };

  private watchDisplayResolution(): void {
    // [hwpx-cowork] 창 크기를 유지하고 다른 DPI의 모니터로 옮겨도 용지와 표면을 함께 다시 맞춘다.
    this.resolutionQuery?.removeEventListener('change', this.onResolutionChange);
    this.resolutionQuery = window.matchMedia?.(`(resolution: ${window.devicePixelRatio || 1}dppx)`) ?? null;
    this.resolutionQuery?.addEventListener('change', this.onResolutionChange);
  }

  private readonly onResolutionChange = (): void => {
    this.watchDisplayResolution();
    this.scheduleResize();
  };

  /** 연결을 해제한다 */
  detach(): void {
    if (this.container) {
      this.container.removeEventListener('scroll', this.onScrollBound);
      this.container.removeEventListener('wheel', this.onWheelBound);
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.resolutionQuery?.removeEventListener('change', this.onResolutionChange);
    this.resolutionQuery = null;
    window.removeEventListener('error', this.onResizeObserverErrorBound);
    if (this.resizeAnimationFrame !== null) {
      clearTimeout(this.resizeAnimationFrame);
      this.resizeAnimationFrame = null;
    }
    if (this.scrollAnimationFrame !== null) {
      cancelAnimationFrame(this.scrollAnimationFrame);
      this.scrollAnimationFrame = null;
    }
    this.cancelPendingZoomRaster();
    this.cancelZoomAnimation();
    this.container = null;
  }

  /** ResizeObserver 잡음 window error 를 uncaught 로 전파하지 않도록 막는다. */
  private onResizeObserverError(e: ErrorEvent): void {
    if (e.message?.includes('ResizeObserver loop')) {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
  }

  private onScroll(): void {
    if (!this.container) return;
    this.scrollY = this.container.scrollTop;
    this.scrollX = this.container.scrollLeft;
    if (this.scrollAnimationFrame !== null) return;

    // 스크롤 중에는 최신 좌표만 다음 프레임에 반영해 렌더가 입력 이벤트를 막지 않게 한다.
    this.scrollAnimationFrame = requestAnimationFrame(() => {
      this.scrollAnimationFrame = null;
      this.eventBus.emit('viewport-scroll', this.scrollY, this.scrollX);
    });
  }

  /** Ctrl+휠: 브라우저 줌 대신 문서 줌 */
  private onWheel(e: WheelEvent): void {
    const deltaX = this.wheelDeltaPixels(e.deltaX, e.deltaMode);
    const deltaY = this.wheelDeltaPixels(e.deltaY, e.deltaMode);

    if (!e.ctrlKey && !e.metaKey) {
      if (deltaX !== 0 || deltaY !== 0) this.finishPendingZoomRaster();
      if (
        this.container
        && this.pageMovement.direction === 'horizontal'
        && this.pageMovement.wheelHorizontal
        && !e.shiftKey
      ) {
        // 트랙패드의 가로 우세 입력도 브라우저 native 스크롤에 맡기지 않는다.
        // 두 축을 더하면 대각선 제스처가 과속하므로 우세한 signed delta 하나만 쓴다.
        const horizontalDelta = Math.abs(deltaX) > Math.abs(deltaY)
          ? deltaX
          : deltaY;
        if (horizontalDelta !== 0) {
          e.preventDefault();
          this.setScrollLeft(this.container.scrollLeft + horizontalDelta);
        }
        return;
      }
      if (
        this.container
        && this.pageMovement.direction === 'vertical'
        && !e.shiftKey
        && deltaY !== 0
        && Math.abs(deltaY) >= Math.abs(deltaX)
      ) {
        e.preventDefault();
        this.setScrollTop(this.container.scrollTop + deltaY);
      }
      return;
    }
    e.preventDefault();

    const boundedDelta = Math.max(
      -MAX_WHEEL_DELTA_PX,
      Math.min(MAX_WHEEL_DELTA_PX, deltaY),
    );
    if (boundedDelta === 0) return;

    const rect = this.container?.getBoundingClientRect();
    const anchor = rect && rect.width > 0 && rect.height > 0
      ? normalizeZoomAnchor({
        x: (e.clientX - rect.left) / rect.width,
        y: (e.clientY - rect.top) / rect.height,
      })
      : CENTER_ZOOM_ANCHOR;

    const target = this.clampZoom(this.zoomTarget * Math.exp(-boundedDelta * WHEEL_ZOOM_SENSITIVITY));
    // min/max 바깥의 무효 입력으로 정착 timer를 연장하거나 새 raster를 만들지 않는다.
    if (target === this.zoomTarget) return;
    this.zoomInputSettle.input();
    this.applySmoothZoomTo(target, anchor, 'none');
  }

  private wheelDeltaPixels(delta: number, deltaMode: number): number {
    return deltaMode === 1
      ? delta * 16
      : deltaMode === 2
        ? delta * Math.max(this.viewportHeight, 1)
        : delta;
  }

  private updateViewportSize(): void {
    if (!this.container) return;
    this.viewportWidth = this.container.clientWidth;
    this.viewportHeight = this.container.clientHeight;
  }

  getScrollY(): number {
    return this.scrollY;
  }

  getScrollX(): number {
    return this.scrollX;
  }

  getViewportSize(): { width: number; height: number } {
    return { width: this.viewportWidth, height: this.viewportHeight };
  }

  setPageMovement(value: PageMovementSettings): void {
    this.pageMovement = normalizePageMovementSettings(value);
  }

  getZoom(): number {
    return this.zoom;
  }

  /** 지금 배율이 어떤 맞춤에서 나왔는지 — 수치로 바꾼 직후에는 'none' 이다. */
  getZoomFitMode(): ZoomFitMode {
    return this.zoomFitMode;
  }

  /**
   * 배율을 정한다. `fitMode` 는 이 배율이 어떤 맞춤 규칙에서 나왔는지다 — 기본값
   * 'none'(수치 지정)이라 휠·가로바·수치 명령은 저장된 맞춤을 자동으로 푼다.
   */
  setZoom(
    zoom: number,
    anchor: ZoomAnchor = CENTER_ZOOM_ANCHOR,
    fitMode: ZoomFitMode = 'none',
  ): void {
    this.cancelPendingZoomRaster();
    this.applyZoom(zoom, anchor, fitMode);
  }

  private applyZoom(zoom: number, anchor: ZoomAnchor, fitMode: ZoomFitMode): void {
    this.cancelZoomAnimation();
    this.zoomAnchor = normalizeZoomAnchor(anchor);
    this.zoom = this.clampZoom(zoom, fitMode);
    this.zoomTarget = this.zoom;
    this.updateZoomFitMode(fitMode);
    const generation = this.zoomInputSettle.generation;
    this.eventBus.emit('zoom-changed', this.zoom, this.zoomAnchor);
    this.zoomInputSettle.converge(generation);
  }

  smoothZoomBy(delta: number, anchor: ZoomAnchor = CENTER_ZOOM_ANCHOR): void {
    this.smoothZoomTo(this.zoomTarget + delta, anchor);
  }

  smoothZoomTo(
    zoom: number,
    anchor: ZoomAnchor = CENTER_ZOOM_ANCHOR,
    fitMode: ZoomFitMode = 'none',
  ): void {
    // 버튼/fit/명시 명령에는 wheel quiet 대기를 적용하지 않는다.
    this.cancelPendingZoomRaster();
    this.applySmoothZoomTo(zoom, anchor, fitMode);
  }

  private applySmoothZoomTo(zoom: number, anchor: ZoomAnchor, fitMode: ZoomFitMode): void {
    this.zoomAnchor = normalizeZoomAnchor(anchor);
    this.zoomTarget = this.clampZoom(zoom, fitMode);
    if (Math.abs(this.zoomTarget - this.zoom) <= ZOOM_SETTLE_EPSILON) {
      this.applyZoom(this.zoomTarget, this.zoomAnchor, fitMode);
      return;
    }
    this.updateZoomFitMode(fitMode);
    this.zoomAnimating = true;
    if (this.zoomAnimationFrame === null) {
      this.zoomAnimationFrame = requestAnimationFrame(this.onZoomAnimationFrameBound);
    }
  }

  isZoomAnimating(): boolean {
    return this.zoomAnimating;
  }

  isZoomRasterPending(): boolean { return this.zoomInputSettle.pending; }

  getZoomInputState(): { inputActive: boolean; rasterPending: boolean; zoomGeneration: number } {
    return {
      inputActive: this.zoomInputSettle.inputActive,
      rasterPending: this.zoomInputSettle.pending,
      zoomGeneration: this.zoomInputSettle.generation,
    };
  }

  isCurrentZoomRasterReady(generation: unknown): boolean {
    return generation === this.zoomInputSettle.generation && !this.zoomInputSettle.pending;
  }

  cancelPendingZoomRaster(): boolean {
    if (!this.zoomInputSettle.cancel()) return false;
    this.cancelZoomAnimation();
    return true;
  }

  finishPendingZoomRaster(): void {
    if (!this.zoomInputSettle.pending) return;
    this.cancelZoomAnimation();
    this.zoomInputSettle.flush();
  }

  private onZoomAnimationFrame(timestamp: number): void {
    if (!this.zoomAnimating) return;
    const generation = this.zoomInputSettle.generation;
    this.zoomAnimationFrame = null;
    const elapsed = this.zoomAnimationTimestamp === null
      ? 16
      : Math.max(1, Math.min(timestamp - this.zoomAnimationTimestamp, 50));
    this.zoomAnimationTimestamp = timestamp;

    const progress = 1 - Math.exp(-elapsed / ZOOM_SMOOTHING_TIME_MS);
    const nextZoom = this.zoom + (this.zoomTarget - this.zoom) * progress;
    const settled = Math.abs(this.zoomTarget - nextZoom) <= ZOOM_SETTLE_EPSILON;
    this.zoom = settled ? this.zoomTarget : nextZoom;
    if (settled) {
      this.zoomAnimating = false;
      this.zoomAnimationTimestamp = null;
    }
    this.eventBus.emit('zoom-changed', this.zoom, this.zoomAnchor);

    if (settled) this.zoomInputSettle.converge(generation);

    if (!settled && this.zoomAnimating && this.zoomAnimationFrame === null) {
      this.zoomAnimationFrame = requestAnimationFrame(this.onZoomAnimationFrameBound);
    }
  }

  private updateZoomFitMode(mode: ZoomFitMode): void {
    if (this.zoomFitMode === mode) return;
    this.zoomFitMode = mode;
    this.eventBus.emit('zoom-fit-mode-changed', mode);
  }

  private cancelZoomAnimation(): void {
    if (this.zoomAnimationFrame !== null) {
      cancelAnimationFrame(this.zoomAnimationFrame);
      this.zoomAnimationFrame = null;
    }
    this.zoomAnimationTimestamp = null;
    this.zoomAnimating = false;
    this.zoomTarget = this.zoom;
  }

  private clampZoom(zoom: number, fitMode: ZoomFitMode = 'none'): number {
    // [hwpx-cowork] 10–500%는 직접 입력 범위다. 한/글의 20 mm 용지 폭 맞춤은 963%도 적용한다.
    if (fitMode !== 'none' && Number.isFinite(zoom) && zoom > 0) return zoom;
    return Math.max(MIN_DOCUMENT_ZOOM, Math.min(MAX_DOCUMENT_ZOOM, zoom));
  }

  setScrollTop(y: number): void {
    if (this.container) {
      this.container.scrollTop = y;
      this.scrollY = this.container.scrollTop;
    }
  }

  setScrollLeft(x: number): void {
    if (this.container) {
      this.container.scrollLeft = x;
      this.scrollX = this.container.scrollLeft;
    }
  }
}
