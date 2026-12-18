const PX_PER_MM = 96 / 25.4;
const MIN_LABEL_SPACING_PX = 30;
const MIN_TICK_SPACING_PX = 3.5;
const MIN_LABEL_STEP_MM = 10;

export interface RulerScale {
  labelStepMm: number;
  tickStepMm: number;
}
/** 주어진 값 이상인 가장 가까운 `1·2·5 × 10ⁿ` 단계를 고른다. */
export function niceStepCeil(value: number): number {
  const safeValue = Number.isFinite(value) && value > 0 ? value : 1;
  const exponent = Math.floor(Math.log10(safeValue));
  const power = 10 ** exponent;
  const normalized = safeValue / power;

  if (normalized <= 1) return power;
  if (normalized <= 2) return 2 * power;
  if (normalized <= 5) return 5 * power;
  return 10 * power;
}

export interface RulerTick {
  /** 용지 왼쪽 끝에서 잰 자리(mm) */
  mm: number;
  /** 숫자 눈금·중간 눈금·작은 눈금 */
  kind: 'label' | 'middle' | 'minor';
  /** 숫자 눈금의 글(cm). 본문 시작이 0, 왼쪽 여백 쪽은 0에서 멀어질수록 커진다. */
  label?: string;
}

/**
 * [hwpx-cowork] 2026-11-24 눈금자의 0 은 본문이 시작하는 자리다(한/글 2022 눈금자와 같게 — 종전에는 용지 끝이 0 이라
 * 왼쪽 여백 10mm 문서의 본문 시작이 '1'로 보였다). 가로는 본문 왼쪽 끝, 세로는 본문 위 끝(위 여백 + 머리말 아래).
 * 눈금은 0 에서 양쪽으로 같은 간격으로 놓고, 여백 쪽 숫자는 0 에서 멀어질수록 커진다(음수 기호 없음).
 * originMm = 용지 끝에서 본문 시작까지(mm), pageWidthMm = 그 방향의 용지 길이(mm). 돌려주는 mm 는 용지 끝 기준.
 */
export function rulerTicks(pageWidthMm: number, originMm: number, scale: RulerScale): RulerTick[] {
  const step = scale.tickStepMm;
  if (!(step > 0) || !(pageWidthMm > 0)) return [];
  const origin = Number.isFinite(originMm) ? Math.min(Math.max(originMm, 0), pageWidthMm) : 0;
  const labelEvery = Math.max(1, Math.round(scale.labelStepMm / step));
  const middleEvery = Math.max(1, Math.round(labelEvery / 2));
  const first = Math.ceil(-origin / step - 1e-9);
  const last = Math.floor((pageWidthMm - origin) / step + 1e-9);
  const ticks: RulerTick[] = [];
  for (let k = first; k <= last; k++) {
    const n = Math.abs(k);
    const mm = origin + k * step;
    if (n % labelEvery === 0) {
      const cm = Math.round((n * step) / 10 * 1000) / 1000;
      ticks.push({ mm, kind: 'label', label: `${cm}` });
    } else if (n % middleEvery === 0) {
      ticks.push({ mm, kind: 'middle' });
    } else {
      ticks.push({ mm, kind: 'minor' });
    }
  }
  return ticks;
}

/** 가로 눈금자(0 = 본문 왼쪽 끝) — `rulerTicks` 와 같다. */
export const horizontalRulerTicks = rulerTicks;

/** 가로·세로 눈금자가 공유하는 화면 밀도 기반 표시 단계. */
export function resolveRulerScale(zoom: number): RulerScale {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const pixelsPerMm = PX_PER_MM * safeZoom;
  return {
    labelStepMm: niceStepCeil(Math.max(
      MIN_LABEL_STEP_MM,
      MIN_LABEL_SPACING_PX / pixelsPerMm,
    )),
    tickStepMm: niceStepCeil(MIN_TICK_SPACING_PX / pixelsPerMm),
  };
}
