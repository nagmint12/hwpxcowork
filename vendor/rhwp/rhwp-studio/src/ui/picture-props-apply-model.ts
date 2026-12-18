import type { CellPathLike, PictureProperties, ShapeProperties } from '@/core/types';

export type PicturePropsObjectType = 'image' | 'shape' | 'line' | 'group' | 'ole';

export type PicturePropsPatch = Record<string, unknown>;

export interface PicturePropsApplyTargetContext {
  sec: number;
  para: number;
  ci: number;
  headerFooter?: {
    outerParaIdx: number;
    outerControlIdx: number;
  };
  cellPath?: CellPathLike;
  innerControlIdx: number;
}

export type PicturePropsApplyTarget =
  | {
      kind: 'cell-shape';
      sec: number;
      para: number;
      cellPath: CellPathLike;
      innerControlIdx: number;
    }
  | {
      kind: 'body-shape';
      sec: number;
      para: number;
      ci: number;
    }
  | {
      kind: 'header-footer-picture';
      sec: number;
      outerParaIdx: number;
      outerControlIdx: number;
      para: number;
      ci: number;
    }
  | {
      kind: 'cell-picture';
      sec: number;
      para: number;
      cellPath: CellPathLike;
      innerControlIdx: number;
    }
  | {
      kind: 'body-picture';
      sec: number;
      para: number;
      ci: number;
    };

interface RawRotationControl {
  value: string;
  disabled: boolean;
}

interface RawFlipControl {
  value: boolean;
  disabled: boolean;
}

interface RawBoxValues {
  left: string;
  top: string;
  right: string;
  bottom: string;
}

export interface PicturePropsApplyForm {
  common: {
    sizeProtect: boolean;
    width: string;
    height: string;
    treatAsChar: boolean;
    textWrap: string;
    horzRelTo: string;
    horzAlign: string;
    horzOffset: string;
    vertRelTo: string;
    vertAlign: string;
    vertOffset: string;
    restrictInPage: boolean;
    allowOverlap: boolean;
    description: string;
    /** [hwpx-cowork] 2026-12-03 본문 위치(textFlow) — 칸이 꺼져 있으면 없음 */
    textFlow?: string;
    /** [hwpx-cowork] 2026-12-03 개체와 조판 부호를 항상 같은 쪽에(keepWithAnchor) — 칸이 꺼져 있으면 없음 */
    keepWithAnchor?: boolean;
  };
  transform: {
    rotation?: RawRotationControl;
    horzFlip?: RawFlipControl;
    vertFlip?: RawFlipControl;
  };
  outerMargin: {
    left?: string;
    top?: string;
    right?: string;
    bottom?: string;
  };
  caption: {
    present: boolean;
    activeIndex: number;
    size: string;
    gap: string;
    includeMargin: boolean;
  };
  line: {
    color?: string;
    width?: string;
    type?: string;
    end?: string;
    arrowStart?: string;
    arrowEnd?: string;
    arrowStartSize?: string;
    arrowEndSize?: string;
  };
  shapeTextBox: {
    marginLeft?: string;
    marginTop?: string;
    marginRight?: string;
    marginBottom?: string;
    verticalAlign?: string;
  };
  shapeCorner: {
    customChecked: boolean;
    customValue?: string;
    activeIndex: number;
  };
  shapeFill: {
    imageChecked?: boolean;
    noneChecked?: boolean;
    solidChecked?: boolean;
    gradientChecked?: boolean;
    solidColors?: { face: string; pattern: string };
    patternType?: string;
    gradientType?: string;
    gradientAngle?: string;
    gradientCenterX?: string;
    gradientCenterY?: string;
    gradientBlur?: string;
    transparency?: string;
  };
  shapeShadow: {
    present: boolean;
    activeIndex: number;
    color: string;
    offsetX: string;
    offsetY: string;
  };
  image: {
    scale?: { x: string; y: string; explicitX?: boolean; explicitY?: boolean };
    crop?: RawBoxValues;
    padding?: RawBoxValues;
    effectControlsPresent: boolean;
    selectedEffect?: string;
    brightness?: string;
    contrast?: string;
    transparency?: string;
  };
}

const HWP_PER_MM = 7200 / 25.4;

function numberOr(raw: string | undefined, fallback: number): number {
  return parseFloat(raw ?? '') || fallback;
}

function integerOr(raw: string | undefined, fallback: number): number {
  return parseInt(raw ?? '') || fallback;
}

function mmToHwp(raw: string | undefined): number {
  return Math.round(numberOr(raw, 0) * HWP_PER_MM);
}

/**
 * [Task #6758] 크기 칸의 표시값 — **이 모듈이 서식의 단일 소유자다.**
 *
 * 아래 `addChangedSize` 는 "사용자가 이 칸을 건드렸는가"를 표시값과 견줘 판정한다. 그래서
 * 다이얼로그가 칸을 채우는 서식과 여기 서식이 반드시 같아야 한다 — 갈라지면 판정이 늘
 * "바뀌었다"가 되어 #6758(무변경 확인이 치수를 200 으로 부풀림)이 되살아난다.
 * 두 벌을 두고 가드로 묶는 대신, 다이얼로그가 이 함수를 가져다 쓴다.
 */
export function displayedMm(hwp: number): string {
  return (hwp / HWP_PER_MM).toFixed(2);
}

export function displayedImageScale(current: number, original: number): string {
  return ((current / original) * 100).toFixed(2);
}

/**
 * [Task #6758] 크기 전용 — 사용자가 칸을 건드렸을 때만 패치에 싣는다.
 *
 * 종전에는 되돌린 HWPUNIT 과 모델 값을 비교했다(`addChanged`). 그런데 mm 2자리 표시는
 * 저장 단위를 잃는다 — 높이 1 HWPUNIT 은 `"0.00"` 으로 보이고 되돌리면 `0` 이라 모델의
 * `1` 과 달라져, **사용자가 아무것도 안 고쳐도 변경으로 판정돼** 패치에 실렸다. 그 `0` 이
 * 엔진의 최소 크기 클램프(`MIN_SHAPE_SIZE = 200`)에 걸려 가는 선이 200배로 두꺼워졌다.
 *
 * 한글 2024 는 같은 표시 정밀도를 쓰면서도 확인에서 치수를 그대로 둔다(#6758 실측).
 * 입력값이 표시값과 같으면 사용자가 건드리지 않은 것이므로 보내지 않는다.
 *
 * 비교는 **표시 정밀도로 정규화해서** 한다 — 문자열을 그대로 견주면 같은 값의 다른 표기
 * (`"10"` 과 `"10.00"`)가 변경으로 잡힌다.
 */
function untouchedMm(raw: string | undefined, current: number): boolean {
  // -1 HWPUNIT displays as "-0.00", but parsing the input normalizes it to zero.
  // Compare rounded numeric values so an untouched negative offset is preserved.
  return Number(numberOr(raw, 0).toFixed(2)) === Number(displayedMm(current));
}

function addChangedSize(
  patch: PicturePropsPatch,
  key: string,
  raw: string | undefined,
  current: number,
): void {
  if (untouchedMm(raw, current)) return;
  patch[key] = Math.max(0, mmToHwp(raw));
}

/**
 * [Task #6769] 위치 오프셋 전용 — 판정은 크기와 같고, 0 클램프만 두지 않는다.
 *
 * 오프셋도 같은 mm 2자리를 왕복하므로 무변경 확인에서 값이 흔들린다. 크기와 달리
 * 엔진 클램프가 없어 눈에 보이는 파손은 없지만, `horizontal_offset`/`vertical_offset`
 * 은 `shape_transform_fingerprint`(`object_ops/common.rs`)의 구성 요소다 — 1 HWPUNIT
 * 만 흔들려도 지문이 달라져 #6740 이 지키려던 한컴 원본 `raw_rendering` 이 지워진다.
 *
 * 음수 오프셋이 정당하므로 크기와 달리 `Math.max(0, ...)` 을 쓰지 않는다.
 */
function addChangedOffset(
  patch: PicturePropsPatch,
  key: string,
  raw: string | undefined,
  current: number,
): void {
  if (untouchedMm(raw, current)) return;
  patch[key] = mmToHwp(raw);
}

function hexToColorRef(hex: string): number {
  const value = hex.replace('#', '');
  const red = parseInt(value.substring(0, 2), 16);
  const green = parseInt(value.substring(2, 4), 16);
  const blue = parseInt(value.substring(4, 6), 16);
  return (blue << 16) | (green << 8) | red;
}

function addChanged(
  patch: PicturePropsPatch,
  key: string,
  next: unknown,
  current: unknown,
): void {
  if (next !== current) patch[key] = next;
}

function addAlways(patch: PicturePropsPatch, key: string, value: unknown): void {
  patch[key] = value;
}

function captionFromGrid(index: number): { direction: string; vertAlign: string } {
  const column = index % 3;
  const row = Math.floor(index / 3);
  if (column === 0) {
    return { direction: 'Left', vertAlign: row === 0 ? 'Top' : row === 1 ? 'Center' : 'Bottom' };
  }
  if (column === 2) {
    return { direction: 'Right', vertAlign: row === 0 ? 'Top' : row === 1 ? 'Center' : 'Bottom' };
  }
  return { direction: row <= 1 ? 'Top' : 'Bottom', vertAlign: 'Top' };
}

function appendCommonSize(
  patch: PicturePropsPatch,
  props: PictureProperties,
  form: PicturePropsApplyForm['common'],
): void {
  addChanged(patch, 'sizeProtect', form.sizeProtect, props.sizeProtect ?? false);
  if (form.sizeProtect) return;
  addChangedSize(patch, 'width', form.width, props.width);
  addChangedSize(patch, 'height', form.height, props.height);
}

function appendCommonPosition(
  patch: PicturePropsPatch,
  props: PictureProperties,
  form: PicturePropsApplyForm['common'],
): void {
  addChanged(patch, 'treatAsChar', form.treatAsChar, props.treatAsChar);
  if (form.treatAsChar) return;

  const textWrap = form.horzRelTo === 'TakePlace' ? 'TopAndBottom' : form.textWrap;
  addChanged(patch, 'textWrap', textWrap, props.textWrap);
  if (form.horzRelTo !== 'TakePlace') {
    addChanged(patch, 'horzRelTo', form.horzRelTo, props.horzRelTo);
  }
  addChanged(patch, 'horzAlign', form.horzAlign, props.horzAlign);
  addChangedOffset(patch, 'horzOffset', form.horzOffset, props.horzOffset);
  addChanged(patch, 'vertRelTo', form.vertRelTo, props.vertRelTo);
  addChanged(patch, 'vertAlign', form.vertAlign, props.vertAlign);
  addChangedOffset(patch, 'vertOffset', form.vertOffset, props.vertOffset);
  addChanged(patch, 'restrictInPage', form.restrictInPage, props.restrictInPage ?? true);
  addChanged(patch, 'allowOverlap', form.allowOverlap, props.allowOverlap ?? false);
  // [hwpx-cowork] 2026-12-03 본문 위치·같은 쪽(감사 picture.md '없음') — 엔진이 값을 준 경우만, 바뀐 때만.
  if (form.textFlow !== undefined && props.textFlow !== undefined) addChanged(patch, 'textFlow', form.textFlow, props.textFlow);
  if (form.keepWithAnchor !== undefined && props.keepWithAnchor !== undefined) {
    addChanged(patch, 'keepWithAnchor', form.keepWithAnchor, props.keepWithAnchor);
  }
}

function appendTransform(
  patch: PicturePropsPatch,
  props: Pick<PictureProperties, 'rotationAngle' | 'horzFlip' | 'vertFlip'> | ShapeProperties,
  form: PicturePropsApplyForm['transform'],
): void {
  if (form.rotation && !form.rotation.disabled) {
    addChanged(patch, 'rotationAngle', integerOr(form.rotation.value, 0), props.rotationAngle ?? 0);
  }
  if (form.horzFlip && !form.horzFlip.disabled) {
    addChanged(patch, 'horzFlip', form.horzFlip.value, Boolean(props.horzFlip));
  }
  if (form.vertFlip && !form.vertFlip.disabled) {
    addChanged(patch, 'vertFlip', form.vertFlip.value, Boolean(props.vertFlip));
  }
}

function appendOuterMargin(
  patch: PicturePropsPatch,
  props: Partial<Pick<PictureProperties, 'outerMarginLeft' | 'outerMarginRight' | 'outerMarginTop' | 'outerMarginBottom'>>,
  form: PicturePropsApplyForm['outerMargin'],
): void {
  // [hwpx-cowork] 2026-12-02 mm 2자리 표시를 되돌린 값과 견주면 손대지 않은 칸도 1HU씩 바뀌어
  // 저장되고 서버에 가짜 편집으로 잡혔다(감사 그림 D5) — 크기·오프셋(#6758·#6769)과 같은 판정을 쓴다.
  if (form.left !== undefined) addChangedMm(patch, 'outerMarginLeft', form.left, props.outerMarginLeft ?? 0);
  if (form.right !== undefined) addChangedMm(patch, 'outerMarginRight', form.right, props.outerMarginRight ?? 0);
  if (form.top !== undefined) addChangedMm(patch, 'outerMarginTop', form.top, props.outerMarginTop ?? 0);
  if (form.bottom !== undefined) addChangedMm(patch, 'outerMarginBottom', form.bottom, props.outerMarginBottom ?? 0);
}

/** [hwpx-cowork] 2026-12-02 mm 2자리 표시 칸 공용 — 표시값 그대로면 싣지 않고, 고쳤으면 HWPUNIT(0 이상 선택). */
function addChangedMm(
  patch: PicturePropsPatch,
  key: string,
  raw: string | undefined,
  current: number,
  nonNegative = false,
): void {
  if (untouchedMm(raw, current)) return;
  const v = mmToHwp(raw);
  addChanged(patch, key, nonNegative ? Math.max(0, v) : v, current);
}

function appendCaption(
  patch: PicturePropsPatch,
  props: Partial<Pick<PictureProperties, 'hasCaption' | 'captionDirection' | 'captionVertAlign'
    | 'captionWidth' | 'captionSpacing' | 'captionIncludeMargin'>>,
  form: PicturePropsApplyForm['caption'],
): void {
  if (!form.present) return;
  const hasCaption = form.activeIndex >= 0 && form.activeIndex !== 4;
  const caption = hasCaption ? captionFromGrid(form.activeIndex) : null;
  // [hwpx-cowork] 2026-12-02 캡션이 이미 있으면 바뀐 칸만 싣는다(종전에는 늘 모든 칸 — 캡션 폭·간격이
  // mm 2자리 표시를 되돌리며 1HU씩 바뀌어 손대지 않은 [설정]이 가짜 편집이 됐다, 감사 그림 D5).
  // 엔진(picture.rs)은 hasCaption:true 일 때만 캡션 칸을 읽으므로 바뀐 칸이 있으면 hasCaption 도 함께 싣는다.
  if (!hasCaption || !props.hasCaption || !caption) {
    // 캡션 없음(가운데)은 종전 계약대로 늘 hasCaption:false 를 보낸다 — 캡션이 없는 개체에는 엔진이
    // 아무것도 바꾸지 않으므로 가짜 편집이 아니다(tests/picture-props-apply-model.test.ts).
    addAlways(patch, 'hasCaption', hasCaption);
    if (!hasCaption || !caption) return;
    addAlways(patch, 'captionDirection', caption.direction);
    addAlways(patch, 'captionVertAlign', caption.vertAlign);
    addAlways(patch, 'captionWidth', mmToHwp(form.size));
    addAlways(patch, 'captionSpacing', mmToHwp(form.gap));
    addAlways(patch, 'captionIncludeMargin', form.includeMargin);
    return;
  }
  const changed: PicturePropsPatch = {};
  addChanged(changed, 'captionDirection', caption.direction, props.captionDirection);
  addChanged(changed, 'captionVertAlign', caption.vertAlign, props.captionVertAlign);
  addChangedMm(changed, 'captionWidth', form.size, props.captionWidth ?? 0, true);
  addChangedMm(changed, 'captionSpacing', form.gap, props.captionSpacing ?? 0);
  addChanged(changed, 'captionIncludeMargin', form.includeMargin, Boolean(props.captionIncludeMargin));
  if (Object.keys(changed).length === 0) return;
  addAlways(patch, 'hasCaption', true);
  Object.assign(patch, changed);
}

function appendBorder(
  patch: PicturePropsPatch,
  props: Pick<PictureProperties, 'borderColor' | 'borderWidth'> | ShapeProperties,
  form: PicturePropsApplyForm['line'],
): void {
  if (form.color !== undefined) addChanged(patch, 'borderColor', hexToColorRef(form.color), props.borderColor ?? 0);
  // [hwpx-cowork] 2026-12-02 굵기도 mm 2자리 표시 칸 — 손대지 않으면 싣지 않는다(감사 그림 D5 와 같은 원인).
  if (form.width !== undefined) addChangedMm(patch, 'borderWidth', form.width, props.borderWidth ?? 0, true);
}

/** [hwpx-cowork] 2026-12-02 그림 테두리 — 색·굵기에 선 종류·끝 모양을 더한다(종전에는 선 종류를 버려 선 없는 그림에
 *  테두리를 켤 수 없었다 — 감사 그림 D4). 엔진 picture.rs 가 lineType·lineEndShape 를 border_attr 비트로 받는다. */
function appendImageLine(
  patch: PicturePropsPatch,
  props: PictureProperties,
  form: PicturePropsApplyForm['line'],
): void {
  appendBorder(patch, props, form);
  if (props.lineType === undefined) return; // 옛 엔진(값을 안 돌려줌)에는 보내지 않는다
  if (form.type !== undefined) addChanged(patch, 'lineType', integerOr(form.type, 0), props.lineType);
  if (form.end !== undefined) addChanged(patch, 'lineEndShape', integerOr(form.end, 0), props.lineEndShape ?? 0);
}

function appendShapeLine(
  patch: PicturePropsPatch,
  props: ShapeProperties,
  form: PicturePropsApplyForm['line'],
  includeArrows: boolean,
): void {
  appendBorder(patch, props, form);
  if (form.type !== undefined) addChanged(patch, 'lineType', integerOr(form.type, 0), props.lineType ?? 1);
  if (form.end !== undefined) addChanged(patch, 'lineEndShape', integerOr(form.end, 0), props.lineEndShape ?? 0);
  if (!includeArrows) return;
  if (form.arrowStart !== undefined) addChanged(patch, 'arrowStart', integerOr(form.arrowStart, 0), props.arrowStart ?? 0);
  if (form.arrowEnd !== undefined) addChanged(patch, 'arrowEnd', integerOr(form.arrowEnd, 0), props.arrowEnd ?? 0);
  if (form.arrowStartSize !== undefined) addChanged(patch, 'arrowStartSize', integerOr(form.arrowStartSize, 0), props.arrowStartSize ?? 0);
  if (form.arrowEndSize !== undefined) addChanged(patch, 'arrowEndSize', integerOr(form.arrowEndSize, 0), props.arrowEndSize ?? 0);
}

function appendShapeTextBox(
  patch: PicturePropsPatch,
  props: ShapeProperties,
  form: PicturePropsApplyForm['shapeTextBox'],
): void {
  addChanged(patch, 'tbMarginLeft', mmToHwp(form.marginLeft), props.tbMarginLeft ?? 0);
  addChanged(patch, 'tbMarginRight', mmToHwp(form.marginRight), props.tbMarginRight ?? 0);
  addChanged(patch, 'tbMarginTop', mmToHwp(form.marginTop), props.tbMarginTop ?? 0);
  addChanged(patch, 'tbMarginBottom', mmToHwp(form.marginBottom), props.tbMarginBottom ?? 0);
  addChanged(patch, 'tbVerticalAlign', form.verticalAlign ?? 'Top', props.tbVerticalAlign ?? 'Top');
}

function appendShapeCorner(
  patch: PicturePropsPatch,
  props: ShapeProperties,
  form: PicturePropsApplyForm['shapeCorner'],
): void {
  let roundRate = 0;
  if (form.customChecked && form.customValue !== undefined) {
    roundRate = integerOr(form.customValue, 0);
  } else if (form.activeIndex === 1) {
    roundRate = 20;
  } else if (form.activeIndex === 2) {
    roundRate = 50;
  }
  addChanged(patch, 'roundRate', roundRate, props.roundRate ?? 0);
}

function shapeFillType(form: PicturePropsApplyForm['shapeFill']): string {
  if (form.solidChecked) return 'solid';
  if (form.gradientChecked) return 'gradient';
  return 'none';
}

function appendSolidFill(
  patch: PicturePropsPatch,
  form: PicturePropsApplyForm['shapeFill'],
): void {
  if (!form.solidColors) return;
  addAlways(patch, 'fillBgColor', hexToColorRef(form.solidColors.face));
  addAlways(patch, 'fillPatColor', hexToColorRef(form.solidColors.pattern));
  if (form.patternType !== undefined) {
    addAlways(patch, 'fillPatType', integerOr(form.patternType, -1));
  }
}

function appendGradientFill(
  patch: PicturePropsPatch,
  form: PicturePropsApplyForm['shapeFill'],
): void {
  if (form.gradientType !== undefined) addAlways(patch, 'gradientType', integerOr(form.gradientType, 1));
  if (form.gradientAngle !== undefined) addAlways(patch, 'gradientAngle', integerOr(form.gradientAngle, 0));
  if (form.gradientCenterX !== undefined) addAlways(patch, 'gradientCenterX', integerOr(form.gradientCenterX, 0));
  if (form.gradientCenterY !== undefined) addAlways(patch, 'gradientCenterY', integerOr(form.gradientCenterY, 0));
  if (form.gradientBlur !== undefined) addAlways(patch, 'gradientBlur', integerOr(form.gradientBlur, 0));
}

function appendShapeFill(
  patch: PicturePropsPatch,
  props: ShapeProperties,
  form: PicturePropsApplyForm['shapeFill'],
): void {
  if (form.imageChecked) return; // 그림 파일은 BinData와 채우기를 함께 적용한다.
  const fillType = shapeFillType(form);
  // [hwpx-cowork] 다른 속성을 고칠 때 불러온 그림 채우기를 비우지 않는다.
  if (props.fillType === 'image' && fillType === 'none' && !form.noneChecked) return;
  addChanged(patch, 'fillType', fillType, props.fillType ?? 'none');
  if (fillType === 'solid') appendSolidFill(patch, form);
  if (fillType === 'gradient') appendGradientFill(patch, form);
  if (form.transparency !== undefined && (fillType === 'solid' || fillType === 'gradient')) {
    addAlways(patch, 'fillAlpha', Math.round(integerOr(form.transparency, 0) * 255 / 100));
  }
}

function appendShapeShadow(
  patch: PicturePropsPatch,
  form: PicturePropsApplyForm['shapeShadow'],
): void {
  if (!form.present) return;
  const shadowType = form.activeIndex > 0 ? form.activeIndex : 0;
  addAlways(patch, 'shadowType', shadowType);
  if (shadowType > 0) {
    addAlways(patch, 'shadowColor', hexToColorRef(form.color));
    addAlways(patch, 'shadowOffsetX', mmToHwp(form.offsetX));
    addAlways(patch, 'shadowOffsetY', mmToHwp(form.offsetY));
  } else {
    addAlways(patch, 'shadowOffsetX', 0);
    addAlways(patch, 'shadowOffsetY', 0);
  }
}

function appendOlePatch(
  patch: PicturePropsPatch,
  props: PictureProperties,
  shapeProps: ShapeProperties,
  form: PicturePropsApplyForm,
): void {
  appendOuterMargin(patch, props, form.outerMargin);
  appendCaption(patch, props, form.caption);
  appendShapeLine(patch, shapeProps, form.line, false);
}

function appendNonOleShapePatch(
  patch: PicturePropsPatch,
  shapeProps: ShapeProperties,
  form: PicturePropsApplyForm,
): void {
  appendShapeTextBox(patch, shapeProps, form.shapeTextBox);
  appendTransform(patch, shapeProps, form.transform);
  appendShapeLine(patch, shapeProps, form.line, true);
  appendShapeCorner(patch, shapeProps, form.shapeCorner);
  appendShapeFill(patch, shapeProps, form.shapeFill);
  appendShapeShadow(patch, form.shapeShadow);
  // [hwpx-cowork] 2026-12-02 도형·글상자의 여백/캡션 탭 — 종전에는 칸을 채우지도 보내지도 않았다(감사 그림 D6).
  // 엔진 setShapeProperties 는 같은 열쇠를 받는다(shape.rs apply_shape_caption_props). 엔진이 값을 돌려준 도형만.
  if (shapeProps.outerMarginLeft !== undefined) appendOuterMargin(patch, shapeProps, form.outerMargin);
  if (shapeProps.hasCaption !== undefined) appendCaption(patch, shapeProps, form.caption);
}

function addChangedImageScale(
  patch: PicturePropsPatch,
  key: 'width' | 'height',
  raw: string,
  current: number,
  original: number,
  explicit?: boolean,
): void {
  const percent = numberOr(raw, 100);
  // [hwpx-cowork] 표시용으로 반올림한 배율을 재적용하면 정확한 치수가 바뀐다.
  // 배율을 직접 고친 축만 계산해 기본 탭의 mm 입력을 보존한다.
  if (!explicit && percent === Number(displayedImageScale(current, original))) return;
  const scale = Math.max(1, Math.min(1000, percent));
  addChanged(patch, key, Math.round(original * scale / 100), current);
}

function appendImageScale(
  patch: PicturePropsPatch,
  props: PictureProperties,
  form: PicturePropsApplyForm,
): void {
  if (form.common.sizeProtect || !form.image.scale || !(props.originalWidth > 0)) return;
  const { x, y, explicitX, explicitY } = form.image.scale;
  addChangedImageScale(patch, 'width', x, props.width, props.originalWidth, explicitX);
  addChangedImageScale(patch, 'height', y, props.height, props.originalHeight, explicitY);
}

function appendImageBox(
  patch: PicturePropsPatch,
  values: RawBoxValues | undefined,
  keys: readonly [string, string, string, string],
  current: readonly [number, number, number, number],
): void {
  if (!values) return;
  // [hwpx-cowork] 2026-12-02 자르기·그림 여백도 표시값 그대로면 싣지 않는다(감사 그림 D5).
  addChangedMm(patch, keys[0], values.left, current[0], true);
  addChangedMm(patch, keys[1], values.top, current[1], true);
  addChangedMm(patch, keys[2], values.right, current[2], true);
  addChangedMm(patch, keys[3], values.bottom, current[3], true);
}

function appendImageEffects(
  patch: PicturePropsPatch,
  props: PictureProperties,
  form: PicturePropsApplyForm['image'],
): void {
  if (form.effectControlsPresent && form.selectedEffect !== undefined) {
    const effect = form.selectedEffect === 'Original' ? 'RealPic' : form.selectedEffect;
    addChanged(patch, 'effect', effect, props.effect ?? 'RealPic');
  }
  if (form.brightness !== undefined) {
    const brightness = Math.max(-100, Math.min(100, integerOr(form.brightness, 0)));
    addChanged(patch, 'brightness', brightness, props.brightness ?? 0);
  }
  if (form.contrast !== undefined) {
    const contrast = Math.max(-100, Math.min(100, integerOr(form.contrast, 0)));
    addChanged(patch, 'contrast', contrast, props.contrast ?? 0);
  }
  if (form.transparency !== undefined) {
    const transparency = Math.max(0, Math.min(100, integerOr(form.transparency, 0)));
    addChanged(patch, 'transparency', transparency, props.transparency ?? 0);
  }
}

function appendImagePatch(
  patch: PicturePropsPatch,
  props: PictureProperties,
  form: PicturePropsApplyForm,
): void {
  appendTransform(patch, props, form.transform);
  appendOuterMargin(patch, props, form.outerMargin);
  appendCaption(patch, props, form.caption);
  appendImageLine(patch, props, form.line);
  appendImageScale(patch, props, form);
  appendImageBox(
    patch,
    form.image.crop,
    ['cropLeft', 'cropTop', 'cropRight', 'cropBottom'],
    [props.cropLeft ?? 0, props.cropTop ?? 0, props.cropRight ?? 0, props.cropBottom ?? 0],
  );
  appendImageBox(
    patch,
    form.image.padding,
    ['paddingLeft', 'paddingTop', 'paddingRight', 'paddingBottom'],
    [props.paddingLeft ?? 0, props.paddingTop ?? 0, props.paddingRight ?? 0, props.paddingBottom ?? 0],
  );
  appendImageEffects(patch, props, form.image);
}

export function buildPicturePropsPatch(
  objectType: PicturePropsObjectType,
  props: PictureProperties,
  shapeProps: ShapeProperties | null,
  form: PicturePropsApplyForm,
): PicturePropsPatch {
  const patch: PicturePropsPatch = {};
  appendCommonSize(patch, props, form.common);
  appendCommonPosition(patch, props, form.common);
  addChanged(patch, 'description', form.common.description, props.description);

  if (objectType === 'image') {
    appendImagePatch(patch, props, form);
  } else if (shapeProps) {
    if (objectType === 'ole') appendOlePatch(patch, props, shapeProps, form);
    else appendNonOleShapePatch(patch, shapeProps, form);
  }
  return patch;
}

export function resolvePicturePropsApplyTarget(
  objectType: PicturePropsObjectType,
  context: PicturePropsApplyTargetContext,
): PicturePropsApplyTarget {
  if (objectType !== 'image') {
    if (context.cellPath) {
      return {
        kind: 'cell-shape',
        sec: context.sec,
        para: context.para,
        cellPath: context.cellPath,
        innerControlIdx: context.innerControlIdx,
      };
    }
    return {
      kind: 'body-shape',
      sec: context.sec,
      para: context.para,
      ci: context.ci,
    };
  }

  if (context.headerFooter) {
    return {
      kind: 'header-footer-picture',
      sec: context.sec,
      outerParaIdx: context.headerFooter.outerParaIdx,
      outerControlIdx: context.headerFooter.outerControlIdx,
      para: context.para,
      ci: context.ci,
    };
  }
  if (context.cellPath) {
    return {
      kind: 'cell-picture',
      sec: context.sec,
      para: context.para,
      cellPath: context.cellPath,
      innerControlIdx: context.innerControlIdx,
    };
  }
  return {
    kind: 'body-picture',
    sec: context.sec,
    para: context.para,
    ci: context.ci,
  };
}
