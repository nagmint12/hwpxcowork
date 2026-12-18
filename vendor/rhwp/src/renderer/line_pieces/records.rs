//! [hwpx-cowork] 2026-11-28 줄 조각 K3a(구조 정리 1단계 — 결과 그대로): `composer/line_breaking.rs` 에서 옮긴 줄 조각 몫
//! (개체 분류 — 줄 조각 기록 거르기: 폭 없는 표지·본문 띠·`row_is_carved_from_box`·`supports_*_frame_controls`.
//! 모듈 자리는 `composer::line_breaking::piece_records`(`line_breaking.rs` 의 `#[path]`) — 몸통은 옮기기만 했다:
//! 보이는 범위를 그대로 두려고 `fn`→`pub(super) fn`, `pub(super)`→`pub(in crate::renderer::composer)`,
//! 몸통의 `super::`(composer)→`super::super::` 로만 적었다. 예전 이름은 `line_breaking` 의 glob 다시 내보내기가 살린다.

use super::*;

/// Controls that claim no inline advance and own no layout box of their own.
///
/// Structural section/column markers qualify because the caller's current
/// Frame already embodies their resolved page/column geometry. A field
/// (`ClickHere` and friends) qualifies for a different reason that reaches the
/// same place: it is a *marker pair* around ordinary paragraph text.
/// `inline_control_size_hwp` returns `None` for it, so `flow_inline_controls`
/// never emits a token for it and the fill measures it as nothing.
///
/// Fields have to be in this set, because the alternative is that a body
/// paragraph carrying one has **no layout owner at all**. That is the state
/// `hwp_doc_fill_fields` leaves behind: `set_field_text_at`
/// (`queries/field_query.rs`) replaces the field's text and shifts the stored
/// `LineSeg` offsets, but never calls `reflow_line_segs`, so a paragraph that
/// went from 9 bytes to 5,109 still carries the one record that described the
/// empty form. Nothing downstream re-wraps it if the frame declines to look.
/// **A property, not a list.** This used to enumerate three variants, and the
/// enumeration was the defect: `Bookmark`, `PageNumberPos`, `PageHide`,
/// `HiddenComment` and HWP3's `Hyperlink` are every bit as width-neutral as a
/// `Field`, and a body paragraph carrying one had no layout owner at all — it
/// fell to `compose_lines`' 45-character heuristic with no stored record, or
/// got no repair with a stale one. HWP5/HWPX hyperlinks escaped only by an
/// accident of parsing: `%hlk` becomes a `Control::Field` through a prefix
/// test. Fields were added to the list for exactly this reason once already;
/// the class was the thing to fix.
///
/// The property is: **contributes no inline width, and owns no layout box.**
///
/// - No inline width is `inline_control_size_hwp` returning `None` — the same
///   oracle `flow_inline_controls` uses, so a control the fill would measure as
///   nothing is a control the frame may ignore. That is one source of truth
///   rather than two lists that must be kept in step.
/// - No layout box of its own is the closed set below. It cannot come from the
///   width oracle, because a *floating* Picture, Shape or Table also returns
///   `None` there — they contribute no inline width precisely because they are
///   laid out elsewhere. A body frame carries no exclusion for them
///   (`models_exclusions()` is false), so it must decline and leave them with
///   their established owner; that is what `layout_picture_band` exists for.
///
/// Enumerating the controls that *have* geometry rather than the ones that do
/// not also fails in the safer direction. A control variant nobody has
/// classified is laid out as ordinary text by the frame, which is at worst the
/// same treatment its text would get anyway — where the previous shape left the
/// whole paragraph unowned.
pub(crate) fn control_is_width_neutral_marker(control: &Control) -> bool {
    inline_control_size_hwp(control).is_none() && !control_owns_a_layout_box(control)
}

/// Controls that resolve their own geometry, inline or floating, and therefore
/// have a layout owner that is not this frame.
///
/// `Header`/`Footer`/`Footnote`/`Endnote` are nested flows with their own
/// frames; the rest carry a `CommonObjAttr` box. `Footnote`/`Endnote` also
/// occupy a flow slot (`Control::is_logical_inline`).
pub(super) fn control_owns_a_layout_box(control: &Control) -> bool {
    matches!(
        control,
        Control::Table(_)
            | Control::Shape(_)
            | Control::Picture(_)
            | Control::Equation(_)
            | Control::Form(_)
            | Control::Header(_)
            | Control::Footer(_)
            | Control::Footnote(_)
            | Control::Endnote(_)
    )
}

/// [#6102] 자리차지(TopAndBottom) 비-TAC 표는 자기 레이아웃 상자를 갖지만
/// **줄 폭**은 소비하지 않는다 — 세로 밴드를 예약할 뿐 본문 프레임의 가로
/// 줄바꿈에는 폭-중립이다. 결재문서본문 계열(구역 첫 문단 + 자리차지 표
/// host)의 저장 `textpos` 가 실폭보다 길게 적혀 있을 때, 프레임이 표 컨트롤
/// 때문에 사양하면 검증(admission)조차 못 해 본문 첫 줄이 우단 밖까지
/// 그려진다(36360328 +75px — 한글 2020 은 재래핑한다). 어울림(Square)은
/// 배제 밴드가 줄 폭을 바꾸므로, 그림/도형 float 는 별도 계보
/// (`layout_picture_band`)가 소유하므로 계속 사양한다.
pub(super) fn control_is_line_width_neutral_float_table(control: &Control) -> bool {
    matches!(control, Control::Table(t)
        if !t.common.treat_as_char
            && matches!(t.common.text_wrap, crate::model::shape::TextWrap::TopAndBottom))
}

/// 자리차지(TopAndBottom)·글 뒤·글 앞 비-TAC 그림·도형은 자기 상자를 부동 개체 소유자가
/// 배치하고, 같은 문단 본문 줄의 **폭**은 바꾸지 않는다 — 표의 같은 계약
/// (`control_is_line_width_neutral_float_table`)과 같은 축이다. 어울림(Square)·
/// Tight·Through 는 배제 밴드가 줄 폭을 바꾸므로 들지 않는다(`layout_picture_band` 소유).
/// 캡션은 개체 상자의 일부라 줄과 무관하다.
pub(crate) fn control_is_line_width_neutral_float_object(control: &Control) -> bool {
    use crate::model::shape::TextWrap;
    let common = match control {
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        _ => return false,
    };
    !common.treat_as_char
        && matches!(
            common.text_wrap,
            TextWrap::TopAndBottom | TextWrap::BehindText | TextWrap::InFrontOfText
        )
}

/// 글자처럼 취급하지 않은 어울림(Square) 그림·도형 — 그림 밴드 프레임이 받는 부동 개체.
/// [hwpx-cowork] 2026-12-02 개체 속성 감사: 빈틈(TIGHT)·통과(THROUGH)도 어울림이다 — 한/글은 HWPX 의 TIGHT·THROUGH 를
/// 가져오기에서 어울림(0)으로 둔다( — `page_placement_list::PlacedWrap::from_text_wrap` 과 같은 판정, 표는
/// `Table::layout_text_wrap`). 한/글 2022 실측(artifacts/codes-audit-20261202/objprops wrap-kinds WR2: 빈틈 그림 + 아래 캡션 옆 글
/// 5줄 모두 x 286.7px = 어울림 WR1 과 같음). 종전에는 어울림만 받아 빈틈 그림 옆으로 글이 흐르지 않았다.
pub(crate) fn control_is_square_float_object(control: &Control) -> bool {
    let common = match control {
        Control::Picture(picture) => &picture.common,
        Control::Shape(shape) => shape.common(),
        _ => return false,
    };
    !common.treat_as_char
        && crate::renderer::page_placement_list::PlacedWrap::from_text_wrap(common.text_wrap)
            == crate::renderer::page_placement_list::PlacedWrap::Square
}

/// [#8399] 본문 줄에 배제 밴드를 거는 개체 — 비-TAC 그림(어울림이 아니면 밴드 계산이 사양한다)과
/// 어울림·Tight·Through 비-TAC 도형. [`layout_picture_band`] 가 이 밴드의 유일한 소유자다.
pub(crate) fn control_owns_body_band(control: &Control) -> bool {
    match control {
        Control::Picture(picture) => !picture.common.treat_as_char,
        Control::Shape(shape) => {
            crate::renderer::float_placement::shape_wraps_beside_text(shape.common())
        }
        _ => false,
    }
}

/// [#8399] 줄 조각 `(column_start, segment_width)` 가 문단 상자보다 깎였는가(HWPUNIT).
///
/// 밴드 소유자가 낸 줄([`Paragraph::layout_float_band`])도 개체와 겹치지 않는 줄은 문단 상자
/// 그대로다 — 그 줄은 평범한 줄 배치를 따르고, 깎인 줄만 저장 줄 상자로 그린다. 허용 오차는
/// 격자 스냅(4HU)보다 넉넉하고 글자 한 칸보다 작다.
pub(crate) fn row_is_carved_from_box(
    column_start: i32,
    segment_width: i32,
    paragraph_box: &Range<i32>,
) -> bool {
    const BOX_TOLERANCE_HU: u32 = 200;
    segment_width > 0
        && (column_start.abs_diff(paragraph_box.start) > BOX_TOLERANCE_HU
            || column_start
                .saturating_add(segment_width)
                .abs_diff(paragraph_box.end)
                > BOX_TOLERANCE_HU)
}

/// 어울림(Square)·Tight·Through 비-TAC 도형. 이 배제 밴드는 [`layout_picture_band`] 가 편집과
/// XML 로드에서 줄로 발행한다. 줄이 하나도 없는 host(밴드가 본문 줄과 겹치지 않아 발행할 것이
/// 없던 경우)는 렌더 프레임이 전폭으로 채운다 — 이 도형 때문에 사양하면 같은 문단의 글자처럼 개체가
/// 줄 높이를 잃어 편집 직후·HWP 저장본과 HWPX 저장본의 배치가 갈린다.
pub(crate) fn control_is_float_shape_beside_text(control: &Control) -> bool {
    matches!(control, Control::Shape(shape)
        if crate::renderer::float_placement::shape_wraps_beside_text(shape.common()))
}

/// 글자 전진폭을 다시 측정한 수식의 첫 소유 줄만 저장 캐시 경계로 삼는다.
/// 상자 높이가 이미 현재 값이어도 같은 재측정 증거를 소비하며 저장 폭은 보존한다.
/// 앞쪽의 정상 줄과 각주 앵커까지 함께 재조판하면 무관한 문단 배치가 바뀐다.
pub(in crate::renderer::composer) fn remeasured_equation_start_row(para: &Paragraph) -> Option<usize> {
    let positions = super::super::find_render_inline_control_positions(para);
    para.controls
        .iter()
        .enumerate()
        .filter_map(|(index, control)| {
            let Control::Equation(equation) = control else {
                return None;
            };
            if !equation.common.treat_as_char
                || (crate::renderer::equation::flow_width_hwp(equation) == equation.common.width
                    && !crate::renderer::equation::current_simple_math_advance_was_remeasured(
                        equation,
                    ))
            {
                return None;
            }
            let position = *positions.get(index)?;
            let chars = para.text.chars().count();
            para.line_segs
                .iter()
                .enumerate()
                .rev()
                .find_map(|(row, _)| {
                    let (start, _) = super::super::utf16_range_to_text_range(
                        &para.char_offsets,
                        para.line_seg_text_start(row),
                        u32::MAX,
                        chars,
                    );
                    (start <= position).then_some(row)
                })
        })
        .min()
}

/// 글앞/글뒤 비-TAC 표는 종이층에 놓여 줄 폭도 세로 밴드도 소비하지 않는다.
/// 저장 줄 없는 문단에서 이 표만 가진 host 의 줄바꿈은 글자 폭이 정한다.
/// 같은 종이층의 글앞/글뒤 그림·도형도 줄 폭에 중립이라 함께 둘 수 있다.
pub(in crate::renderer::composer) fn supports_overlay_table_frame_controls(para: &Paragraph) -> bool {
    let is_overlay = |common: &crate::model::shape::CommonObjAttr| {
        !common.treat_as_char
            && matches!(
                common.text_wrap,
                crate::model::shape::TextWrap::InFrontOfText
                    | crate::model::shape::TextWrap::BehindText
            )
    };
    let mut overlay_tables = 0usize;
    for control in &para.controls {
        match control {
            Control::Table(table) if is_overlay(&table.common) => {
                overlay_tables += 1;
            }
            Control::Picture(pic) if is_overlay(&pic.common) => {}
            Control::Shape(shape) if is_overlay(shape.common()) => {}
            //
            // 머리말·꼬리말은 본문 바깥 별도 프레임이라 본문 줄 폭을 소비하지 않는다(`supports_tac_table_band_frame_controls` 와 같은 계약).
            Control::Header(_) | Control::Footer(_) => {}
            other if control_is_width_neutral_marker(other) => {}
            _ => return false,
        }
    }
    overlay_tables > 0
}

/// 표 없이 글앞/글뒤 그림·도형만 가진 저장 줄 없는 host.
///
/// 같은 종이층 개체라 줄 폭에 중립이다. 개체 없는 저장 줄 없는 문단과 같이 글자만
/// 실제 폭 프레임으로 조판한다.
pub(in crate::renderer::composer) fn supports_overlay_shape_frame_controls(para: &Paragraph) -> bool {
    let is_overlay = |common: &crate::model::shape::CommonObjAttr| {
        !common.treat_as_char
            && matches!(
                common.text_wrap,
                crate::model::shape::TextWrap::InFrontOfText
                    | crate::model::shape::TextWrap::BehindText
            )
    };
    if !para.line_segs.is_empty() {
        return false;
    }
    let mut overlay_objects = 0usize;
    for control in &para.controls {
        match control {
            Control::Picture(pic) if is_overlay(&pic.common) => overlay_objects += 1,
            Control::Shape(shape) if is_overlay(shape.common()) => overlay_objects += 1,
            //
            Control::Header(_) | Control::Footer(_) => {}
            other if control_is_width_neutral_marker(other) => {}
            _ => return false,
        }
    }
    overlay_objects > 0
}

pub(in crate::renderer::composer) fn supports_cached_body_frame_controls(para: &Paragraph) -> bool {
    let remeasured = remeasured_equation_start_row(para).is_some();
    para.controls.iter().all(|control| {
        control_is_width_neutral_marker(control)
            || control_is_line_width_neutral_float_table(control)
            // Without stored rows, certified non-flow cell paint must not veto
            // the text frame. With stored rows its existing layout owner keeps
            // that geometry; this is not permission to rebuild a saved ladder.
            || (crate::renderer::para_has_no_stored_line_segs(para)
                && crate::model::border_paint::is_cell_frame_paint(control))
            //
            // 머리말·꼬리말은 본문 바깥 별도 프레임이라 본문 줄 폭을 소비하지 않는다(`supports_tac_table_band_frame_controls` 와 같은 계약).
            // 저장 줄 없는 문단(NO_LS, 특히 HWP5 계보 HWPX 의 `line_segs = []`)에서 사양하면 `CHARS_PER_LINE = 45` 폴백으로
            // 내려가 1줄 본문이 2줄로 쪼개진다(한/글 2022 실측: 1줄 유지). 저장 줄 있는 문단은 기존 저장 줄 소유를 보존.
            || (crate::renderer::para_has_no_stored_line_segs(para)
                && matches!(control, Control::Header(_) | Control::Footer(_)))
            || (remeasured && matches!(control, Control::Equation(eq) if eq.common.treat_as_char))
            // [hwpx-cowork] 2026-12-08 어림 정리 A3(heuristic-census): 각주·미주 부호는 줄 안 글자다 — 줄 자리·가로 조각 깎기 부호 분류
            // (`inline_flow::line_content_control`, 부호 종류로만 정해지고 저장 줄과 무관 — firstline DESIGN.md 실측 3). 사양하면 저장
            // 줄 없는 문단(HWP5 계보 HWPX)은 `try_compose_lines` 의 45자 줄(A1)로 남는다. 한/글 2022 실측: fl_ctrl footnote-text·
            // endnote-text 의 HWP5 계보 표지 사본(probe/h5) — 한/글 3줄(전폭 42520), 엔진 c14 4줄(45자). 종전 '수식 행을 다시 잰
            // 경우만' 조건을 걷는다(각주 본문 흐름은 각주 영역 소유자가 따로 놓고, 이 프레임은 부호 글자만 줄에 싣는다).
            || matches!(control, Control::Footnote(_) | Control::Endnote(_))
    })
}

/// The picture-band frame intentionally admits only its floating host, the
/// already-supported treat-as-character Equation flow, and width-neutral
/// markers. Other controls have their own layout owners and must leave this
/// transaction untouched.
/// [#7160] NO_LS 문단의 **글자처럼 취급 표** host 도 프레임이 받는다.
///
/// 배포용(ViewText) 문서는 저장 `LINE_SEG` 가 없어 45자 합성 줄바꿈이 유일한 소유자가 된다.
/// 표를 사양하면 그 합성 줄이 그대로 남아 `(단위 : 천원)` 한 줄이 세 줄로 쪼개지고, 표가
/// 자기 줄을 못 얻어 앞 글자 뒤에 붙는다(`distribution_doc.hwpx` 3쪽). TAC 표는 fill 이
/// 인라인 토큰으로 폭을 계상하므로 그림과 같은 축이다.
pub(in crate::renderer::composer) fn supports_tac_table_band_frame_controls(para: &Paragraph) -> bool {
    let mut tac_tables = 0usize;
    for control in &para.controls {
        match control {
            Control::Table(table) if table.common.treat_as_char => tac_tables += 1,
            Control::Picture(picture) if picture.common.treat_as_char => {}
            Control::Equation(equation) if equation.common.treat_as_char => {}
            // 머리말/꼬리말은 본문 바깥의 별도 프레임이다. 본문 줄의 너비·높이를
            // 소비하지 않으므로 NO_LS 인라인 표의 줄 구성에서 사양할 이유가 없다.
            Control::Header(_) | Control::Footer(_) => {}
            other if control_is_width_neutral_marker(other) => {}
            _ => return false,
        }
    }
    tac_tables == 1 || (tac_tables > 1 && crate::renderer::para_has_no_stored_line_segs(para))
}

pub(crate) fn supports_picture_band_frame_controls(para: &Paragraph) -> bool {
    let mut non_tac_pictures = 0usize;
    for control in &para.controls {
        match control {
            Control::Picture(picture) if !picture.common.treat_as_char => {
                non_tac_pictures += 1;
            }
            // 어울림 도형도 어울림 그림과 같은 부동 개체 하나다 — 자기 상자는 도형 소유자가
            // 배치하고, 이 프레임은 같은 문단의 글자·글자처럼 개체 줄을 짠다. 사양하면 저장 줄
            // 없는 문단이 합성 줄로 남아 글자처럼 그림의 줄 높이를 잃는다.
            square if control_is_square_float_object(square) => {
                non_tac_pictures += 1;
            }
            // 글자처럼 취급 그림은 fill 이 인라인 토큰으로 폭을 계상한다
            // (`inline_control_size_hwp`) — 사양하면 NO_LS 문단에서 인라인
            // 아이콘 폭이 통째로 빠져 후속 텍스트가 아이콘 위에 겹친다.
            Control::Picture(picture) if picture.common.treat_as_char => {}
            Control::Equation(equation) if equation.common.treat_as_char => {}
            //
            Control::Header(_) | Control::Footer(_)
                if crate::renderer::para_has_no_stored_line_segs(para) => {}
            other if control_is_width_neutral_marker(other) => {}
            _ => return false,
        }
    }
    non_tac_pictures <= 1
}

/// 저장 줄이 없는 글자처럼 그림 호스트 — 프레임 fill 이 유일한 소유자다.
pub(super) fn no_ls_inline_picture_host_fill(para: &Paragraph) -> bool {
    para.line_segs.is_empty() && supports_inline_picture_frame_controls(para)
}

// Captioned pictures and floating controls have separate layout owners. A
// caption-free inline picture instead consumes a real slot in this text flow,
// including at the paragraph end and alongside another inline picture.
// 줄 폭을 바꾸지 않는 부동 그림·도형은 자기 상자만 따로 배치되므로 이 흐름의 슬롯을
// 소비하지 않는다 — 투영(`inline_frame_input::project`)도 인라인 크기가 없는 개체를 건너뛴다.
// 사양하면 같은 문단의 글자처럼 그림이 줄 높이를 잃는다.
pub(super) fn supports_inline_picture_frame_controls(para: &Paragraph) -> bool {
    para.controls
        .iter()
        .any(|control| matches!(control, Control::Picture(picture) if picture.common.treat_as_char))
        && para.controls.iter().all(|control| match control {
            // [hwpx-cowork] 2026-11-24 위/아래 캡션이 있는 글자처럼 그림도 한/글 2022 에서는
            // 캡션 없는 인라인 그림과 똑같이 텍스트 흐름의 1슬롯(\u{FFFC})으로 줄을 나눈다
            // (`inline_picture_occupied_size_hu` 가 위/아래 캡션 높이를 이미 포함; 한/글 2022 COM
            // 실측: 20000HU 캡션 그림 옆 한글은 같은 줄, 42488HU 캡션 그림 뒤 "주:" 는 다음 줄).
            // 캡션 그림을 제외하면 레거시 토큰화가 그림 폭을 뒤 첫 글자('주')에 합산해 한 줄에 붙인다.
            Control::Picture(picture) if picture.common.treat_as_char => {
                picture.caption.as_ref().is_none_or(|cap| {
                    matches!(
                        cap.direction,
                        crate::model::shape::CaptionDirection::Top
                            | crate::model::shape::CaptionDirection::Bottom
                    )
                })
            }
            // [hwpx-cowork] X1: a single visible offset can contain several
            // raw object slots. Project the equation too so each slot can
            // wrap at its own boundary and contribute to its owning row.
            Control::Equation(equation) => equation.common.treat_as_char,
            float if control_is_line_width_neutral_float_object(float) => true,
            shape if control_is_float_shape_beside_text(shape) => true,
            Control::Picture(_) => false,
            other => control_is_width_neutral_marker(other),
        })
}

// 양식만 있는 빈 문단도 그림과 같은 원시 인라인 슬롯을 프레임에 넘긴다.
// 떠 있는 양식이나 다른 개체의 배치 소유권은 기존 경로에 둔다.
pub(in crate::renderer::composer) fn supports_inline_form_frame_controls(para: &Paragraph) -> bool {
    para.controls
        .iter()
        .any(|control| matches!(control, Control::Form(form) if form.common.treat_as_char))
        && para.controls.iter().all(|control| match control {
            Control::Form(form) => form.common.treat_as_char,
            other => control_is_width_neutral_marker(other),
        })
}

// [hwpx-cowork] 2026-11-28 줄 조각 K5h(구조 정리 1단계 — 결과 그대로 K5h: `typeset/table/block/computed_host_frame.rs`(표 조각)
// `resolve_with` 의 앵커 줄 내림 `host_line_drop` 을 옮겼다. 그 자리의 형(`FormattedParagraph`·`FormattedTable` — `typeset` 안에서만
// 보임)은 여기서 이름 지을 수 없어, 몸통이 읽던 값 다섯(줄 수·줄 위·첫 줄 높이·표 바깥 상자 위·아래)을 부르는 쪽이 옮기기 전
// 몸통의 식 그대로 재어 넘긴다(모두 부작용 없는 셈이라 참 갈래 밖에서 미리 재도 값 같음). 아래 주석 두 단락은 옮긴 자리의 것 그대로.
// [hwpx-cowork] 2026-11-27 R8T compatlimit 원인 1: 호환 doNotAdjustEmptyAnchorLine(Hunmin·MS_WORD 묶음)이면
// 한/글은 빈 앵커 줄 흡수 특례(줄이 개체에 덮인 채 문단 위에 남음)를 하지 않는다. 앵커 줄은 보통 줄처럼
// 개체 바깥 상자와 겹치면 그 아래끝으로 가고(겹침 = 줄 상자 [위, 위 + 줄 높이] 가 상자와 걸침 — 그림 갈래
// `compatible_picture_successor` 와 같은 판정), 흐름은 그 줄 뒤에서 잇는다. 예외는 표 칸 안 목록뿐('tbl ')이고
// 이 블록 경로는 본문 흐름이다. 한/글 2022 값 probe_objects_compatlimith table-edge-0-0·1-0(Hunmin): 표 59400..63400,
// 앵커 줄 63400, 뒤 글 다음 쪽 / compatlimitw(MS_WORD) table-edge-*: 표 15852..20097, 앵커 줄 20097. 오프셋 2000(표 61400)은
// 줄 59400..60500 이 표 위에 들어가 제자리(같음). HWP201X(비트 끔, compatlimits)는 종전 흡수.
// [hwpx-cowork] 2026-11-27 줄 조각(2-b): 앵커 줄을 밀지 여부 = 빈 앵커 특례가 아님(줄 조각 `empty_anchor_line_stays` 거짓 — 본문 목록).
// 호환 비트는 그 함수의 이, 문단머리·겹침 허용·다른 개체는·· 이 본다(종전 호환 비트 직접 읽기를 바꿈).
#[allow(clippy::too_many_arguments)]
pub(crate) fn host_line_drop(
    para: &crate::model::paragraph::Paragraph,
    ctrl_idx: usize,
    styles: &crate::renderer::style_resolver::ResolvedStyleSet,
    stored: bool,
    line_count: usize,
    line_top: f64,
    line_h: f64,
    outer_box_top: f64,
    box_bottom: f64,
) -> f64 {
    if !crate::renderer::line_pieces::empty_anchor_line_stays(
        para,
        Some(ctrl_idx),
        styles,
        crate::renderer::line_pieces::AnchorList::Other,
    ) && !stored
        && line_count == 1
    {
        crate::renderer::float_placement::clear_topbottom_bands(
            &[outer_box_top..box_bottom],
            line_top,
            0.0,
            line_h,
        ) - line_top
    } else {
        0.0
    }
}
