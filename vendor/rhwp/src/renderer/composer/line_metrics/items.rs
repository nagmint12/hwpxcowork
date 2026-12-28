//! [hwpx-cowork] 2026-11-28 줄 메트릭 K3b(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 메트릭 몫
//!
//! 모듈 자리는 `composer::line_breaking` 의 하위 모듈(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 이 파일에서만 보이던 구조체·칸·메서드 → `pub(super)`, 몸통의 `super::`(composer)→`super::super::` 로만 적었다.
//! 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// [hwpx-cowork] 2026-12-01 항목 하나의 글자 높이 근거: 원시 자리 `utf16_pos` 의 항목(글자·조판 부호·문단 끝 표지)은
/// 그 자리를 덮는 글자 모양 참조(`find_active_char_shape`)의 크기를 줄 높이에 낸다. 문단 단위 최댓값
/// [`paragraph_font_size_px`](항목을 가진 참조만 — 같은 규칙을 참조 쪽에서 셈)와 줄 단위 부호 항목
/// [`marker_item_char_font_sizes_with_storage`]가 이 규칙을 같이 쓴다.
pub(crate) fn item_font_size_px(para: &Paragraph, styles: &ResolvedStyleSet, utf16_pos: u32) -> Option<f64> {
    let id = find_active_char_shape(&para.char_shapes, utf16_pos);
    styles
        .char_styles
        .get(id as usize)
        .map(|style| style.font_size)
        .filter(|fs| *fs > 0.0)
}

/// 표시되지 않는 문단 끝 문자도 마지막 줄의 글자모양 높이를 소유한다.
/// 문자 수는 확장 제어를 포함한 원본 UTF-16 축이므로 표시 문자열 길이로 대신하지 않는다.
pub(crate) fn paragraph_end_font_size_px(para: &Paragraph, styles: &ResolvedStyleSet) -> f64 {
    let Some(end_pos) = para.char_count.checked_sub(1) else {
        return 0.0;
    };
    let id = find_active_char_shape(&para.char_shapes, end_pos);
    styles
        .char_styles
        .get(id as usize)
        .map(|style| style.font_size)
        .unwrap_or(0.0)
}

/// [#8167] 글자처럼 취급한 도형이 줄에서 차지하는 상자(HU) — 도형 크기에 바깥 여백을 더한다.
/// 한/글 저장 줄은 이 상자 높이를 줄 높이로 쓴다(samples HWPX 의 바깥 여백 있는 글자처럼
/// 사각형 78줄 전부 `vertsize = 높이 + 위 + 아래 여백`). 배치도 같은 상자로 줄 안 폭과
/// 기준선 자리를 센다(`tac_object_outer_margins_px`).
///
/// [hwpx-cowork] 2026-11-17 위/아래 캡션도 그 줄의 점유 높이다 — 그림(`picture_flow_extra_height_hu`)과 같은 규칙
/// (`tac_caption_extra_height_hu`). 한/글 2022 재저장 X08(글자처럼 차트 38268×17008, 아래 캡션 간격 850·10pt 한 줄)의
/// 그 줄 vertsize 18958 = 17008 + 850 + 1100(캡션 줄 높이, 마지막 줄 줄간격 제외), baseline 16114 = 0.85 × 18958.
/// 배치(`inline_shape_box_height`·`tac_object_box_height_px`)는 이미 같은 상자를 쓰고 있었다 — 줄 높이만 캡션을 빠뜨려
/// 뒤 문단이 캡션 몫(1950HU)만큼 올라오고 캡션이 다음 줄과 겹쳐 그려졌다. 왼/오른쪽 캡션은 높이를 늘리지 않는다.
pub(super) fn tac_shape_box_hu(shape: &crate::model::shape::ShapeObject) -> (i32, i32) {
    let common = shape.common();
    let margin = &common.margin;
    // [hwpx-cowork] 2026-11-25: 평행 그림자가 도형 상자 밖으로 나간 몫도 차지 상자(줄 폭·높이)에 든다.
    // 한/글 2022 실측(tacobj·tacobj2·tacobj3, 사각형 20000×3000 + 11pt): 오른아래 600 → 줄 4200·뒤 그림 x +1200,
    // 왼위 −600 → 4200·x +1200, 왼위 +600 → 3000·x 그대로.
    let (shadow_l, shadow_r, shadow_t, shadow_b) = shape.shadow_extent_hu();
    (
        // [hwpx-cowork] 2026-11-24 왼/오른 캡션 폭 + 간격도 줄의 폭(`tac_caption_extra_width_hu`).
        (shape.flow_width_hu() + i32::from(margin.left) + i32::from(margin.right))
            .saturating_add(tac_caption_extra_width_hu(shape.caption()))
            .saturating_add(shadow_l + shadow_r),
        (shape.flow_height_hu() + i32::from(margin.top) + i32::from(margin.bottom))
            .saturating_add(tac_caption_extra_height_hu(shape.caption()))
            .saturating_add(shadow_t + shadow_b),
    )
}

/// [hwpx-cowork] 2026-11-04 글자처럼 양식의 몫 = sz + 바깥 여백(음수 0) — 한/글 실측(var-sweep forms form1·2:
/// 줄 높이 = sz.height + 위 + 아래, 줄 폭 차지 = sz.width + 좌 + 우).
pub(super) fn form_occupied_size_hwp(form: &crate::model::control::FormObject) -> (i32, i32) {
    let m = &form.common.margin;
    (
        (form.width as i32)
            .saturating_add(i32::from(m.left).max(0))
            .saturating_add(i32::from(m.right).max(0)),
        (form.height as i32)
            .saturating_add(i32::from(m.top).max(0))
            .saturating_add(i32::from(m.bottom).max(0)),
    )
}

pub(super) fn inline_control_size_hwp(ctrl: &Control) -> Option<(i32, i32)> {
    match inline_control_size_hwp_with_storage(ctrl, &crate::storage::Unbounded) {
        Ok(value) => value,
        Err(never) => match never {},
    }
}

pub(crate) fn inline_control_size_hwp_with_storage<S: crate::storage::Storage>(
    ctrl: &Control,
    storage: &S,
) -> Result<Option<(i32, i32)>, S::Error> {
    Ok({
        let (width, height) = match ctrl {
            Control::Picture(pic) if pic.common.treat_as_char => {
                super::super::inline_picture_occupied_size_hu(pic)
            }
            Control::Shape(shape) if shape.common().treat_as_char => tac_shape_box_hu(shape),
            Control::Table(table) if table.common.treat_as_char => {
                // [#5785 후속] 선언 폭 우선 — 원시 열 합은 행별 구획이 다른 표에서 과대집계된다.
                let width = table.flow_width_hu_with_storage(storage)? as i32;
                (width, table.seat_height() as i32)
            }
            // [hwpx-cowork] 한/글 2022 실측: 수식·양식은 바깥 여백 포함, 한 축이 0이어도 나머지 축 점유.
            Control::Equation(eq) if eq.common.treat_as_char => {
                let (width, height, _) = crate::renderer::equation::flow_occupied_metrics_hwp(eq);
                (width, height)
            }
            Control::Form(form) if form.common.treat_as_char => form_occupied_size_hwp(form),
            _ => return Ok(None),
        };

        let keeps_one_axis = matches!(ctrl, Control::Form(_) | Control::Equation(_));
        if (width > 0 && height > 0) || (keeps_one_axis && (width > 0 || height > 0)) {
            Some((width.max(0), height.max(0)))
        } else {
            None
        }
    })
}

/// [hwpx-cowork] 2026-11-30 mwoip 첫 갈림: 폭·높이가 없어도 줄에 놓인 항목인 조판 부호.
///
///   넘쳐도 줄에 넣는 첫 항목 자리는 줄의 첫 원시 자리뿐이다 —
///   그래서 이 부호 뒤의 넘치는 글자처럼 개체는 폭 판정을 받아 그 앞에서 줄이 끊긴다(부호만 든 줄은 글자 높이로 쌓인다).
/// - 빠짐: 구역 정의·단 정의 — 문단 앞머리의
///   구역·단 정의 부호는 줄의 첫 자리로 세지 않는다(그 뒤 넓은 표도 같은 줄). 머리말·꼬리말은 인라인 틀 입력이 따로 폭 0 토큰으로 둔다.
/// - 실측: 한/글 2022 줄 기록 `tests/fixtures/layout/probe_objects_tallline_hangul.json`(감추기 + 바깥 폭 단+2 표 → 줄
///   [0,8) 감추기만 · [8,…) 표; 표가 줄 첫 항목·폭 안 표·높이만 넘친 표는 한 줄)·`probe_objects_tallline2_hangul.json`
///   (새 번호·쪽 번호 위치·책갈피·감추기 둘 = 같은 규칙; 부호 뒤 긴 낱말·글은 빈 줄 없이 글자 단위) · 구역 첫 문단
///   [secd][cold][넓은 표][글] 변형( — 줄 0 = [0,24)).
/// 줄 짓기의 두 길(개체만 든 문단의 합성 줄 `line_build/reflow.rs`, 인라인 틀 입력 `line_breaking/inline_frame_input.rs`)과
/// 줄 높이(`typeset/paragraph/format.rs` 안내 줄 판정)가 이 한 판정을 쓴다.
pub(crate) fn control_is_zero_width_line_item(control: &Control) -> bool {
    matches!(
        control,
        Control::PageHide(_)
            | Control::PageNumberPos(_)
            | Control::PageNumCtrl(_)
            | Control::NewNumber(_)
            | Control::Bookmark(_)
            // [hwpx-cowork] upstream v0.9.2 #9518: 찾아보기 표지도 같은 폭 0 줄 항목이다 — 한/글 2022 
            // `indexmark_only_wide_table`(표지 + 단보다 넓은 TAC 표, 글 없음): 줄 0 = 표지만(글자 높이), 표는 다음 줄.
            | Control::IndexMark(_)
    )
}

pub(crate) fn inline_control_occupied_size_hwp_with_storage<S: crate::storage::Storage>(
    control: &Control,
    styles: &ResolvedStyleSet,
    dpi: f64,
    storage: &S,
) -> Result<Option<(i32, i32)>, S::Error> {
    Ok({
        if let Control::Table(table) = control {
            if let Some(measured) =
                super::super::measured_reflow_inline_table_with_storage(table, styles, dpi, storage)?
            {
                let Some(width) = i32::try_from(table.flow_width_hu_with_storage(storage)?)
                    .ok()
                    .map(|width| {
                        width
                            .saturating_add(i32::from(table.outer_margin_left))
                            .saturating_add(i32::from(table.outer_margin_right))
                            // [hwpx-cowork] 2026-11-24 왼/오른 캡션 폭 + 간격(`tac_caption_extra_width_hu`).
                            .saturating_add(tac_caption_extra_width_hu(table.caption.as_ref()))
                    })
                else {
                    return Ok(None);
                };
                // [hwpx-cowork] 2026-11-09 펼친 투명 래퍼는 외곽 프레임까지 줄이 소유한다.
                let height = px_to_hwpunit(
                    super::super::measured_inline_table_whole_height(table, &measured, styles, dpi),
                    dpi,
                )
                    .saturating_add(i32::from(table.outer_margin_top))
                    .saturating_add(i32::from(table.outer_margin_bottom));
                return Ok((width > 0 && height > 0).then_some((width, height)));
            }
        }

        let Some((mut width, mut height)) = inline_control_size_hwp_with_storage(control, storage)?
        else {
            return Ok(None);
        };
        if let Control::Table(table) = control {
            // 줄은 실제로 그리는 표를 담는다. 편집으로 셀 내용이 선언 높이를 넘으면 행이
            // 자라고, 행 합이 선언보다 작으면 한/글은 그 행 높이로 그리고 다음 줄을 잇는다
            // (선언 8160HU·행 합 7536HU 결재문서 표, 한/글 2020 Print). 선언값으로 줄을
            // 발행하면 뒤 내용이 그 차이만큼 내려간다.
            // [hwpx-cowork] 2026-11-20 같은 측정기 — 쪽 나눔 동안은 문서의 칸 줄 구성 기억을 쓴다.
            let measured = super::super::measure_tac_table_with_storage(table, styles, dpi, storage)?;
            // 위/아래 캡션도 인라인 개체가 소유하는 물리 상자다. 표 본체만
            // 발행하면 캡션 글줄에 다음 개체가 놓이고 저장 줄도 그 높이로 굳는다.
            // [hwpx-cowork] 2026-11-09 펼친 투명 래퍼는 외곽 프레임까지 줄이 소유한다.
            let measured_hu = (super::super::measured_inline_table_whole_height(table, &measured, styles, dpi)
                * 7200.0
                / dpi)
                .round() as i32;
            if measured_hu > 0 {
                height = measured_hu;
            }
            width = width
                .saturating_add(i32::from(table.outer_margin_left))
                .saturating_add(i32::from(table.outer_margin_right))
                // [hwpx-cowork] 2026-11-24 왼/오른 캡션 폭 + 간격(`tac_caption_extra_width_hu`).
                .saturating_add(tac_caption_extra_width_hu(table.caption.as_ref()));
            height = height
                .saturating_add(i32::from(table.outer_margin_top))
                .saturating_add(i32::from(table.outer_margin_bottom));
        }
        Some((width, height))
    })
}

/// 줄 간격 기준(S)에 드는 글자처럼 개체의 높이. [hwpx-cowork] 2026-11-26 R5C: 글자처럼 개체가
/// affectLSpacing(공통 속성 비트 2)이면 그 차지 높이가 간격 기준, 개체 종류와 무관. 종전 엔진은 수식만 넣었다 —
/// 한/글 2022 값 probe_objects_r5cline r5c-affect2003(그림 2003, 180%): 간격 1600(틀 경로 줄 기록 종전 880 = 글자 1100 기준).
/// `occupied_height_hwp` = 그 개체가 줄에 든 차지 높이(줄 높이 계산과 같은 값).
pub(super) fn inline_control_spacing_height_hwp(control: &Control, occupied_height_hwp: i32) -> Option<i32> {
    let common = match control {
        Control::Equation(equation) => &equation.common,
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        Control::Table(table) => &table.common,
        _ => return None,
    };
    (common.treat_as_char && common.affect_line_spacing && occupied_height_hwp > 0)
        .then_some(occupied_height_hwp)
}

/// [hwpx-cowork] 글자처럼 취급한 그림이 줄에서 차지하는 높이 중 그림 본체 밖의 몫 — 바깥 여백(위·아래)과 위/아래 캡션
/// (간격 + 캡션 줄 높이, 캡션 마지막 줄의 줄간격은 빼고). 한/글은 이것을 그 줄의 높이로 저장한다
/// (testdata/매크로테스트용_저장: 그림 21260 + 캡션 간격 850 + 캡션 1000 + 아래 여백 283 = vertsize 23393, PDF 에서 캡션은
/// 그림 바로 아래 간격 850 뒤, 여백은 캡션 아래). 빠뜨리면 저장 줄 없는 그림 문단(편집기·AI 가 넣은 그림)이 1.9px 남짓
/// 작게 재어져, 한/글은 다음 쪽으로 넘기는 그림을 쪽 끝에 눌러 담는다. 왼/오른쪽 캡션은 높이를 늘리지 않는다.
pub(crate) fn picture_flow_extra_height_hu(pic: &crate::model::image::Picture) -> i32 {
    let margin = i32::from(pic.common.margin.top) + i32::from(pic.common.margin.bottom);
    margin.saturating_add(tac_caption_extra_height_hu(pic.caption.as_ref()))
}

/// [hwpx-cowork] 2026-11-17 글자처럼 취급한 개체(그림·도형·차트·OLE)의 위/아래 캡션이 줄에서 차지하는 높이 — 캡션 간격 +
/// 캡션 줄 높이 합(줄마다 줄 높이 + 줄간격, 마지막 줄의 줄간격은 뺀다). 왼/오른쪽 캡션·줄 없는 캡션은 0. 그림 규칙
/// (`picture_flow_extra_height_hu`, 한/글 실측 21260 + 850 + 1000 + 283)을 도형 계열과 함께 쓰려고 떼어 냈다.
pub(crate) fn tac_caption_extra_height_hu(caption: Option<&crate::model::shape::Caption>) -> i32 {
    use crate::model::shape::CaptionDirection;
    caption.map_or(0, |cap| {
        if !matches!(cap.direction, CaptionDirection::Top | CaptionDirection::Bottom) {
            return 0;
        }
        // [hwpx-cowork] 2026-12-28 떠 있는 개체가 든 캡션은 그리기와 같은 흐름 계획의 높이다(한/글 2022 시험지 `x2_caption` 떠그림: 11,276 = 4,000 + 850 + 6,426).
        if cap.paragraphs.iter().flat_map(|p| &p.controls).any(|c| super::super::caption_float_common(c).is_some()) {
            if let Some(plan) = super::super::caption_float_plan(cap, crate::renderer::HWPUNIT_PER_INCH) {
                return i32::from(cap.spacing).saturating_add(plan.height.round() as i32);
            }
        }
        let segs: Vec<&LineSeg> = cap.paragraphs.iter().flat_map(|p| p.line_segs.iter()).collect();
        let lines: i32 = segs.iter().map(|s| s.line_height.saturating_add(s.line_spacing)).sum();
        let summed = lines - segs.last().map_or(0, |s| s.line_spacing);
        // [hwpx-cowork] upstream v0.9.2 #9393 계열: 캡션 문단의 앞 간격(과 문단 사이 간격)은 저장 vpos 에 적혀 있고
        // 한/글은 그것까지 캡션 높이로 줄에 싣는다 — 한/글 2022 156562368 4쪽 pi66: 줄 높이 26780 = 그림 24769 +
        // 캡션 간격 311 + 캡션 1700(앞 간격 500 = 저장 vpos 500 + 줄 높이 1200; 줄 높이 합만 재면 1200 → −500).
        // 저장 줄 끝(마지막 vpos + 줄 높이)을 쓰되 줄 높이 합보다 작으면(모두 vpos 0 인 합성 줄 등) 종전 값을 둔다.
        // 대조: 같은 문서 pi83(앞 간격 0) 한/글 25986 = 24403 + 283 + 1300 — 두 셈이 같다.
        let stored_extent = segs.last().map_or(0, |last| {
            let first_vpos = segs.first().map_or(0, |s| s.vertical_pos);
            last.vertical_pos
                .saturating_add(last.line_height)
                .saturating_sub(first_vpos.min(0))
        });
        let text = summed.max(stored_extent);
        if text > 0 {
            i32::from(cap.spacing).saturating_add(text)
        } else {
            0
        }
    })
}

/// [hwpx-cowork] 2026-11-24 글자처럼 취급한 개체의 왼/오른 캡션이 줄에서 차지하는 폭 — 캡션 폭 + 캡션 간격.
/// 한/글 2022(12.0.0.3146) COM 실측(tests/fixtures/layout/probe_objects_captalign_hangul.json, 단 폭 42520):
/// 가운데 정렬 문단의 그림(20000)·표(21000)는 캡션 폭 8503 + 간격 850 을 더한 상자 전체를 가운데에 두고
/// (오른 캡션: 그림 x 201·표 194px, 왼 캡션: 그림 326·표 319px — 개체만 가운데에 둔 엔진은 263.5·256.9),
/// 양쪽 정렬 문단의 왼 캡션 그림은 줄 시작 + 8503 + 850(238px)에 놓인다. 위/아래 캡션은 0(높이 쪽 —
/// `tac_caption_extra_height_hu`). 한/글이 개체에 잡는 자리(안쪽 크기 + 바깥 여백 4변 + 캡션 — 옆 캡션은 폭에, 위·아래
/// 캡션은 높이에)와 같은 상자다. 캡션 간격이 들어가는 것은 위 실측이 정한다.
pub(crate) fn tac_caption_extra_width_hu(caption: Option<&crate::model::shape::Caption>) -> i32 {
    use crate::model::shape::CaptionDirection;
    caption.map_or(0, |cap| {
        if matches!(cap.direction, CaptionDirection::Left | CaptionDirection::Right) {
            (cap.width as i32).max(0).saturating_add(i32::from(cap.spacing).max(0))
        } else {
            0
        }
    })
}

pub(super) fn flow_inline_baseline_hwp(control: &Control, _height_hwp: i32) -> Option<i32> {
    match control {
        // 현재 브랜치의 공통 수식 메트릭을 일반 흐름과 편집 프레임이 함께 소비한다.
        Control::Equation(equation) => {
            let baseline = crate::renderer::equation::flow_occupied_metrics_hwp(equation).2;
            (baseline > 0).then_some(baseline)
        }
        _ => None,
    }
}
