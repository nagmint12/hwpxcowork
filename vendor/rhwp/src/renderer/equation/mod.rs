//! 한컴 수식 스크립트 파싱 및 렌더링
//!
//! 수식 스크립트(버전 6.0)를 토큰화하고 AST로 변환한 뒤 SVG로 렌더링한다.
//! 참조: openhwp/docs/hwpx/appendix-i-formula.md
//!
//! 명령 분기는 [`dispatch`] 가 가족으로 분류하고, [`parser`] 가 같은 핸들러로
//! 소비한다. 동작은 바꾸지 않는다. 모듈 지도는 `README.md`, 매뉴얼은
//! `mydocs/manual/equation_module.md`.

mod accent_outline;
mod advance_contract;
pub mod ast;
mod box_types;
mod brace_outline;
mod brace_recovery;
pub(crate) mod brace_stretch;
mod cache;
#[cfg(target_arch = "wasm32")]
pub mod canvas_render;
pub(crate) mod declared_frame;
pub(crate) mod dispatch;
mod dot_geometry;
mod font_frame_22;
mod font_frame_metrics;
mod font_style_runs;
mod fraction_sup_frame;
mod hancom_eqn_metrics;
mod hancom_frame;
pub mod hancom_glyphs;
pub(crate) mod inline_box;
pub(crate) mod integral_outline;
pub(crate) mod multiplication_outline;
pub(crate) mod negation_geometry;
mod not_equal_geometry;
mod operator_outline;
mod script_fraction_frame;
pub use integral_outline::Command as GlyphOutlineCommand;
pub use negation_geometry::NegationGeometry;
pub(crate) mod document_script;
pub mod layout;
mod legacy_coordinate_plane;
mod legacy_glyphs;
pub(crate) mod legacy_hwpeq;
mod logical_font_frame;
pub mod parser;
mod radical_line_frame;
pub(crate) mod radical_outline;
mod relation_outline;
mod round_stretch;
mod stored_alignment_metrics;
pub mod svg_render;
pub mod symbols;
pub mod tokenizer;
mod uncached_flow_metrics;
mod variable_outline;

/// 한글 수식은 수학 글꼴의 누락 글리프 대신 본문 명조 계열을 사용한다.
pub(crate) const CJK_EQUATION_FONT_FAMILY: &str = "Haansoft Batang, 한컴바탕, Batang, 바탕, serif";

pub(crate) fn text_has_cjk(text: &str) -> bool {
    text.chars().any(|ch| {
        matches!(ch,
        '\u{3000}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}' | '\u{AC00}'..='\u{D7AF}')
    })
}

/// 기본 글자보다 낮은 저장 수식 상자는 압축된 표시 프레임이다.
/// 일반 수식 높이에는 줄 여백이 포함될 수 있으므로 기존 글꼴 비율을 유지한다.
/// 압축 프레임에서는 배치 기준선과 모든 출력 backend가 같은 세로 비율을 쓴다.
pub(crate) fn stored_vertical_scale(height: f64, intrinsic_height: f64, font_size: f64) -> f64 {
    if height > 0.0 && height < font_size && intrinsic_height > 0.0 {
        height / intrinsic_height
    } else {
        1.0
    }
}

/// A Hancom linear glyph run paints at natural size while the stored object
/// advance still owns the following text. This is also observed after Hancom Save.
pub(crate) fn stored_horizontal_scale(width: f64, layout: &layout::LayoutBox) -> f64 {
    if hancom_glyphs::is_linear(layout) || layout.width <= 0.0 || width <= 0.0 {
        1.0
    } else {
        width / layout.width
    }
}

/// 원본 HFT 표시 face를 실제로 사용하는 수식만 같은 Print 종이 프레임으로 보낸다.
pub(crate) fn uses_original_hft_glyphs(layout: &layout::LayoutBox) -> bool {
    hancom_glyphs::used_font_families(layout).contains(legacy_glyphs::FONT_FAMILY)
}

/// 원본 HFT 단일 글줄의 표시 기준선을 논리 줄 프레임 안에 둔다.
/// 독립 한컴2024 정상 저장·Print의 네 크기·28개 문자/숫자/연산자와
/// A4/A5 대조에서 확인했다. 현대 face의 줄 프레임을 재사용하지 않는다.
/// 저장 개체 크기나 호스트 기준선은 그대로 두고 표시 글줄만 발행한다.
pub(crate) fn publish_original_hft_print_line(
    equation: &mut crate::renderer::render_tree::EquationNode,
) {
    let value = &mut equation.layout_box;
    let fs = value.font_size;
    if legacy_glyphs::is_line(value, fs) {
        if let Some((height, _)) = layout::legacy_logical_frame(value, fs) {
            // HFT 논리 줄의 높이는 기존 측정 프레임이 소유한다. glyph의
            // 자연 text 기준선(80%)과 저장 호스트의 84% 기준선을 구분한다.
            value.y += height * 0.8 - value.baseline;
            // Native/Canvas가 읽는 layout과 SVG/PDF가 읽는 표시 조각을
            // 같은 원점에서 함께 발행한다. 캐시된 이전 SVG를 남기지 않는다.
            equation.svg_content =
                svg_render::render_equation_svg(value, &equation.color_str, equation.font_size);
        }
    }
}

/// 수식 스크립트와 BaseUnit에서 레이아웃이 소비할 intrinsic HWPUNIT 크기를 계산한다.
pub fn intrinsic_size_hwp(script: &str, font_size: u32) -> (u32, u32) {
    let font_size_px = super::hwpunit_to_px(font_size.max(1) as i32, super::DEFAULT_DPI);
    let tokens = document_script::tokenize(script);
    let ast = parser::EqParser::for_document(tokens).parse();
    let layout = layout::EqLayout::new(font_size_px).layout(&ast);
    (
        super::px_to_hwpunit(layout.width, super::DEFAULT_DPI).max(1) as u32,
        super::px_to_hwpunit(layout.height, super::DEFAULT_DPI).max(1) as u32,
    )
}

/// Legacy edits must produce the logical HFT frame used by their painter.
/// The modern editor's existing sizing contract remains unchanged.
pub(crate) fn edited_size_hwp(equation: &crate::model::control::Equation) -> (u32, u32) {
    if !uses_legacy_hft_metrics(equation) {
        return intrinsic_size_hwp(&equation.script, equation.font_size);
    }
    let ast = parser::EqParser::new(tokenizer::tokenize(&equation.script)).parse();
    let layout = layout::EqLayout::for_equation(equation, super::DEFAULT_DPI).layout(&ast);
    (
        super::px_to_hwpunit(layout.width, super::DEFAULT_DPI).max(1) as u32,
        super::px_to_hwpunit(layout.height, super::DEFAULT_DPI).max(1) as u32,
    )
}

/// 수학 글꼴 HYhwpEQ에는 한글 cmap이 없으므로 한글은 본문 대체 글꼴로 그린다.
/// 일반 수식의 저장 프레임과 보호된 크기는 유지한다. 독립 한컴 출력에서
/// 확인한 글자 줄·윗줄·단일 위첨자·BOX의 낡은 캐시만 논리 상자로 재발행한다.
/// 보호된 크기와 한글 대체가 없는 수식은 저장 상자 계약을 유지한다.
/// legacy HFT 글리프 메트릭 선택 자체는 이 물리 상자의 재조판 증거가 아니다.
/// 대체 경로는 폭·높이·기준선을 같은 AST에서 얻어 측정과 paint가 함께 소비한다.
/// [hwpx-cowork] 2026-11-04 한/글 2022 실측(var-sweep equation s2): 한/글은 열 때 수식을 다시 재지 않는다 —
/// 한글 글자가 든 수식도 조판 크기는 기록값 `hp:sz` 그대로다(글자는 상자 밖으로 넘쳐 그려짐). 종전 이 함수는
/// HYhwpEQ·protect=0·한글 음절이면 AST 로 폭·높이를 다시 재어(`평균 = {합계} over {개수}` sz 2550 → 5520)
/// 엔진만 뒤 글을 밀었다. 기준선은 `sz.height × baseLine%`(음수·1 이하는 85 — 한/글은 1 이하를 다시 재지만
/// 그 셈은 아직 엔진 제 크기와 맞지 않아 85 로 둔다).
/// [hwpx-cowork] 2026-11-04 보탬: 예외 — baseLine 이 0·1 이면 한/글은 열 때 script·baseUnit·font 로 크기와
/// 기준선을 다시 재어 써 넣는다(sz 기록값·protect·자리와 무관, s3 '다시 재기'). 이때만 AST 로 다시 잰다
/// (종전 한글 대체 경로와 같은 셈 — 한/글 2658×2580 / 엔진 근사).
pub(crate) fn flow_metrics_hwp(equation: &crate::model::control::Equation) -> (u32, u32, i32) {
    cache::flow_metrics(equation, compute_flow_metrics_hwp)
}

fn compute_flow_metrics_hwp(equation: &crate::model::control::Equation) -> (u32, u32, i32) {
    // [hwpx-cowork] 2026-11-04 한/글 2022 실측(var-sweep equation s3): baseLine 0·1 이면 한/글은 열 때
    // script·baseUnit·font 로 크기와 기준선을 다시 재어 써 넣는다(sz 기록값·protect·자리와 무관).
    if equation_remeasured_on_open(equation) {
        let ast = document_script::parse(equation);
        let layout = layout::EqLayout::for_equation(equation, super::DEFAULT_DPI).layout(&ast);
        return (
            super::px_to_hwpunit(layout.width, super::DEFAULT_DPI).max(1) as u32,
            super::px_to_hwpunit(layout.height, super::DEFAULT_DPI).max(1) as u32,
            super::px_to_hwpunit(layout.baseline, super::DEFAULT_DPI),
        );
    }
    if declared_frame::retains_unpositioned_host_frame(equation)
        || equation.retains_legacy_source_frame()
    {
        return (
            equation.common.width,
            equation.common.height,
            // [hwpx-cowork] 음수 baseLine 은 한/글이 85 로 고쳐 적는다(effective_baseline_percent).
            (equation.common.height as i32)
                .saturating_mul(i32::from(effective_baseline_percent(equation)))
                / 100,
        );
    }
    if let Some(intrinsic) = layout::EqLayout::legacy_flow_layout(equation, super::DEFAULT_DPI) {
        return (
            super::px_to_hwpunit(intrinsic.width, super::DEFAULT_DPI).max(1) as u32,
            super::px_to_hwpunit(intrinsic.height, super::DEFAULT_DPI).max(1) as u32,
            super::px_to_hwpunit(intrinsic.baseline, super::DEFAULT_DPI),
        );
    }
    // 표시 내용이 없는 구문과 유효한 빈 템플릿은 다르다. 정상 한컴 저장본의
    // 인자 없는 PILE은 범위 밖 기준선을 가진 무효 캐시를 남기지만, 호스트의
    // 빈 글줄은 여전히 점유한다. 캐시를 표시 상자의 크기로 보정하지 않는다.
    if !equation.common.size_protect
        && !(0..=100).contains(&equation.baseline)
        && matches!(document_script::parse(equation), ast::EqNode::Empty)
    {
        return (0, 0, 0);
    }
    if let Some(metrics) = uncached_flow_metrics::metrics(equation) {
        return metrics;
    }
    // [hwpx-cowork] 2026-11-04 한/글 2022 실측(var-sweep equation s2): 한/글은 열 때 수식을 다시 재지
    // 않는다 — HYhwpEQ·protect=0·한글 음절 수식도 조판 크기는 기록값 `hp:sz` 그대로다. 0.9.0 의
    // "HYhwpEQ 한글 대체면 AST 로 다시 잼" 갈래(logical_font_frame 포함)는 넣지 않는다.
    // [hwpx-cowork] 2026-11-09 0.9.0 의 «낡은 단순 수식 캐시를 논리 글꼴 프레임으로 재발행»
    // (`normalized_simple_math_metrics`)도 흐름 크기에는 쓰지 않는다 — 한/글 2022 는 열 때 저장 `hp:sz` 를
    // 그대로 조판한다: 조판 회귀 A 본문·다단·칸 글자처럼 수식 `{a+b} over {c}` sz 12000×6000(자연 높이 ≈2580)
    // 을 한/글 2022 가 다시 저장해도 sz 6000·줄 lh 6000 이고 다음 문단 vpos 10840(= 3960 + 6000 + 880).
    // 0.9.0 은 저장 줄이 있는 같은 문서를 2580 줄로 줄여 다음 문단을 3420HU 당겼다(생성본은 봉인된
    // 선언 프레임이라 6000). 폭 재측정 판정(`current_simple_math_advance_was_remeasured`)은 그대로 둔다.
    (
        equation.common.width,
        equation.common.height,
        // [hwpx-cowork] 음수·빈 baseLine 은 85(effective_baseline_percent).
        (f64::from(equation.common.height) * f64::from(effective_baseline_percent(equation))
            / 100.0)
            .round() as i32,
    )
}

/// 한/글이 열 때 다시 재는 수식(baseLine 0·1, 0 이상). 스크립트가 비면 다시 잴 것이 없으므로 sz 를 쓴다.
///
/// [hwpx-cowork] 2026-12-27 판(`version`)이 빈 옛 수식은 다시 재지 않는다 — 적힌 크기 그대로 줄에 앉고 기준선도 높이 × baseLine%(0·1 도 그 값)다(한/글 2022 시험지 `eqver` 여덟 꼴: 96868×32·baseLine 1 → 판이
/// 비면 줄 높이 32·기준선 0 으로 제 줄을 갖고, `Equation Version 60` 이면 975·839 로 다시 잰다. 공개 문서 `task1725` 문단 974).
pub(crate) fn equation_remeasured_on_open(equation: &crate::model::control::Equation) -> bool {
    (0..=1).contains(&equation.baseline) && !equation.script.trim().is_empty() && !equation.version_info.trim().is_empty()
}

/// [hwpx-cowork] 2026-11-04 한/글 baseLine 해석: 음수·빈 값은 85 로 고쳐 적고, 0·1 은 다시 잰다(엔진은 85).
/// 100 을 넘는 값(150·1000)도 그대로 쓴다 — 기준선이 줄 아래로 내려가 앞뒤 글이 줄 밖으로 내려간다.
pub(crate) fn effective_baseline_percent(equation: &crate::model::control::Equation) -> i16 {
    if (0..=1).contains(&equation.baseline) && equation.version_info.trim().is_empty() && !equation.script.trim().is_empty() {
        equation.baseline
    } else if equation.baseline <= 1 {
        85
    } else {
        equation.baseline
    }
}

/// [hwpx-cowork] 2026-11-04 한/글: 글자처럼 수식의 바깥 여백(음수는 0) — 몫 폭 = sz.width + 왼쪽 + 오른쪽,
/// 줄 높이 = sz.height + 위 + 아래, 기준선도 위 여백만큼 내려간다(var-sweep equation s1_4·s1_5 outMargin:
/// 0/56/500/2000 → 한/글 폭 2550/2625/3525/6525). 기본 56/56 이라 빠뜨리면 모든 수식 뒤 글이 112HU 당겨진다.
pub(crate) fn outer_margins_hwp(equation: &crate::model::control::Equation) -> (i32, i32, i32, i32) {
    let m = &equation.common.margin;
    (
        i32::from(m.left).max(0),
        i32::from(m.right).max(0),
        i32::from(m.top).max(0),
        i32::from(m.bottom).max(0),
    )
}

/// 줄 폭을 통째로 차지하는 개체의 폭 대신 쓰는 값(1m 남짓 — 한/글 용지의 최대보다 넓다).
const WIDER_THAN_ANY_LINE_HWP: i32 = 400_000;

/// 글자처럼 수식이 줄에서 차지하는 (폭, 높이, 기준선) — 바깥 여백 포함.
/// 기준선은 여백까지 든 상자 높이 × baseLine% 다(한/글 s1_4 outMargin 위·아래 500/2000: 기준선 2808/5433
/// = (2306+1000)×0.86 / (2306+4000)×0.86 — 위 여백 + sz.height×86% 가 아니다).
pub(crate) fn flow_occupied_metrics_hwp(
    equation: &crate::model::control::Equation,
) -> (i32, i32, i32) {
    let (w, h, measured_bl) = flow_metrics_hwp(equation);
    let (l, r, t, b) = outer_margins_hwp(equation);
    // [hwpx-cowork] 2026-12-02 개체 속성 감사: 위/아래 캡션도 글자처럼 수식의 차지 상자다(그림·도형과 같은 occupied_box 몫 —
    // `tac_caption_extra_height_hu` = 간격 + 캡션 줄). 기준점 = 캡션까지 든 차지 높이 × baseLine%. 한/글 2022 재저장 줄(objprops
    // num-textbox-shape-eq: 수식 2080×975·baseLine 86 + 아래 캡션 간격 850·세 줄 4000 → 줄 5825·기준선 5010 = 5825 × 86%).
    let (cap_top, cap_bottom) = caption_extra_hwp(equation);
    let occupied_h = (h as i32)
        .saturating_add(t)
        .saturating_add(b)
        .saturating_add(cap_top)
        .saturating_add(cap_bottom);
    let baseline = if equation_remeasured_on_open(equation) {
        // 다시 잰 기준선(상자 안) + 위 여백 (+ 위 캡션 몫 — 다시 재는 수식의 캡션 기준점은 미실측)
        measured_bl.saturating_add(t).saturating_add(cap_top)
    } else {
        occupied_h
            .saturating_mul(i32::from(effective_baseline_percent(equation)))
            .saturating_div(100)
    };
    // [hwpx-cowork] 2026-12-27 왼쪽·오른쪽 캡션의 폭과 간격도 줄에서 차지한다(그림·도형·표와 같은 몫 — 공개 문서 `task2070` 문단 399: 수식 뒤의 글이 다음 줄로 간다).
    let beside = crate::renderer::composer::tac_caption_extra_width_hu(equation.caption.as_ref());
    // [hwpx-cowork] 2026-12-28 줄 단위 수식은 줄 폭 전체다. 폭을 받지 않는 이 자리에서는 어떤 줄보다도 넓은 값을 주어, 줄 채움이 앞뒤 글과 다른 줄에 놓게 한다
    // (줄 폭을 아는 자리 — `relative_boxes`·`inline_sizes` — 는 그 폭을 쓴다. 시험지 `x11_rel` 줄_*).
    let width = if equation.takes_whole_line() { WIDER_THAN_ANY_LINE_HWP } else { (w as i32).saturating_add(l).saturating_add(r).saturating_add(beside) };
    (
        width,
        occupied_h,
        baseline,
    )
}

/// [hwpx-cowork] 2026-12-02 개체 속성 감사: 글자처럼 수식의 위/아래 캡션 몫(위, 아래) HU — 간격 + 캡션 줄 높이 합(마지막 줄 간격 뺌,
/// `tac_caption_extra_height_hu` — 그림·도형과 같은 셈). 옆 캡션·줄 없는 캡션은 (0, 0). 줄 짓기(`flow_occupied_metrics_hwp`)와
/// 그리기(`paragraph_layout` 의 글자처럼 수식 — 수식 원점·캡션 자리)가 이 값 하나를 쓴다.
pub(crate) fn caption_extra_hwp(equation: &crate::model::control::Equation) -> (i32, i32) {
    use crate::model::shape::CaptionDirection;
    let Some(caption) = equation.caption.as_ref() else {
        return (0, 0);
    };
    let extra = crate::renderer::composer::tac_caption_extra_height_hu(Some(caption));
    match caption.direction {
        CaptionDirection::Top => (extra, 0),
        CaptionDirection::Bottom => (0, extra),
        _ => (0, 0),
    }
}

/// [hwpx-cowork] 2026-11-25 · 2026-12-02 캡션: 줄 기준선에서 수식 잉크 위끝까지(px) — 위·아래 바깥 여백이나 위/아래 캡션이
/// 있으면 줄 기준선에 맞추는 것은 차지 상자의 기준점(`flow_occupied_metrics_hwp` 의 셋째 값)이고 수식은 그 상자에서 위 여백 + 위 캡션
/// 몫만큼 들어가 그린다(줄 구성 `equation_line_metrics` 와 같은 값). 둘 다 없으면 `None`(수식 자기 기준선 그대로). 한/글 2022 objprops:
/// 아래 캡션 수식 줄 5825·기준선 5010(= 5825 × 86%) → 수식 위 = 줄 위. 두 글자처럼 수식 그리기 자리가 이 값 하나를 쓴다.
pub(crate) fn occupied_ink_baseline_px(equation: &crate::model::control::Equation, dpi: f64) -> Option<f64> {
    let (_, _, top, bottom) = outer_margins_hwp(equation);
    let (cap_top, cap_bottom) = caption_extra_hwp(equation);
    if top <= 0 && bottom <= 0 && cap_top <= 0 && cap_bottom <= 0 {
        return None;
    }
    let (_, _, occupied_baseline) = flow_occupied_metrics_hwp(equation);
    Some(super::hwpunit_to_px(occupied_baseline - top - cap_top, dpi))
}

pub(crate) fn flow_occupied_width_hwp(equation: &crate::model::control::Equation) -> u32 {
    flow_occupied_metrics_hwp(equation).0.max(0) as u32
}

/// 글자 줄·단일 위첨자·윗줄 및 기존 BOX의 논리 프레임 계약.
/// 복합 수식의 자연 글리프 높이를 유효한 저장 프레임과 동일시하지 않는다.
pub(crate) fn normalized_simple_math_metrics(
    equation: &crate::model::control::Equation,
) -> Option<(u32, u32, i32)> {
    simple_math_frame_metrics(equation, false)
}

/// 개체 상자와 기준선은 이미 현재 논리 프레임이고, 호스트 줄 캐시만 낡은 경우를 구분한다.
/// 별도 선언 프레임·크기 보호·미지원 복합 구조는 현재 프레임으로 재해석하지 않는다.
pub(crate) fn has_current_simple_math_frame(equation: &crate::model::control::Equation) -> bool {
    current_simple_math_metrics(equation).is_some()
}

/// 현재 저장 상자를 보존해도, 검증된 전진폭으로 다시 측정한 줄은 가로 캐시를 재확인한다.
/// 높이 캐시가 달라졌다는 이유만으로 미지원 복합 수식의 가로 분할까지 무효화하지 않는다.
pub(crate) fn current_simple_math_advance_was_remeasured(
    equation: &crate::model::control::Equation,
) -> bool {
    current_simple_math_metrics(equation)
        .is_some_and(|(width, _, _)| width != equation.common.width)
}

fn current_simple_math_metrics(
    equation: &crate::model::control::Equation,
) -> Option<(u32, u32, i32)> {
    if declared_frame::retains_unpositioned_host_frame(equation)
        || equation.retains_legacy_source_frame()
    {
        return None;
    }
    simple_math_frame_metrics(equation, true).filter(|(_, height, baseline)| {
        *height == equation.common.height
            && (i64::from(*baseline) - i64::from(*height) * i64::from(equation.baseline) / 100)
                .abs()
                <= 1
    })
}

fn simple_math_frame_metrics(
    equation: &crate::model::control::Equation,
    include_current: bool,
) -> Option<(u32, u32, i32)> {
    // A valid legacy logical frame is shared by flow and HFT paint. Modern
    // simple-math cache normalization must not replace that stored owner;
    // editing refreshes the legacy frame before this query is called.
    if (uses_legacy_hft_metrics(equation)
        && equation.common.width > 0
        && equation.common.height > 0)
        || equation.common.size_protect
        || equation.attr & 1 != 0
        || equation.font_size == 0
        || !equation.font_name.eq_ignore_ascii_case("HYhwpEQ")
    {
        return None;
    }
    let ast = document_script::parse(equation);
    let intrinsic = layout::EqLayout::for_equation(equation, super::DEFAULT_DPI).layout(&ast);
    let fs = super::hwpunit_to_px(equation.font_size.max(1) as i32, super::DEFAULT_DPI);
    if intrinsic.width <= 0.0
        || math_layout_has_line_break(&intrinsic)
        || logical_font_frame::dyad_font_line(&intrinsic, fs)
    {
        // DYAD 글자 줄의 저장 높이는 표시 글리프보다 큰 예약 영역일 수 있다.
        // paint가 보존하는 그 영역을 일반 글자 캐시 재발행으로 줄이지 않는다.
        return None;
    }
    if let Some(metrics) = stored_alignment_metrics::metrics(equation, &intrinsic) {
        return Some(metrics);
    }
    let single_box_line =
        simple_box_height(&intrinsic, fs).is_some() && is_simple_box_expression(&intrinsic);
    let font_frame = logical_font_frame::metrics(&intrinsic, fs);
    if !single_box_line && font_frame.is_none() {
        return None;
    }
    let (height, baseline) = font_frame.unwrap_or((intrinsic.height, intrinsic.baseline));
    let height = super::px_to_hwpunit(height, super::DEFAULT_DPI).max(1) as u32;
    if equation.common.height < height || (!include_current && equation.common.height == height) {
        return None;
    }
    // 높이가 무효여도 미지원 구조의 폭까지 무효라고 추정하지 않는다.
    // 독립 한컴 전진폭을 확인한 일반 글자 줄만 paint와 같은 논리 폭으로 재발행한다.
    let width = if advance_contract::has_source_advances(&ast) {
        super::px_to_hwpunit(intrinsic.width, super::DEFAULT_DPI).max(1) as u32
    } else {
        equation.common.width
    };
    Some((
        width,
        height,
        super::px_to_hwpunit(baseline, super::DEFAULT_DPI),
    ))
}

fn math_layout_has_line_break(value: &layout::LayoutBox) -> bool {
    match &value.kind {
        layout::LayoutKind::Newline => true,
        layout::LayoutKind::Row(items) => items.iter().any(math_layout_has_line_break),
        layout::LayoutKind::Color { body, .. } | layout::LayoutKind::FontStyle { body, .. } => {
            math_layout_has_line_break(body)
        }
        _ => false,
    }
}

fn simple_box_height(value: &layout::LayoutBox, fs: f64) -> Option<f64> {
    match &value.kind {
        layout::LayoutKind::Decoration {
            kind: symbols::DecoKind::Box,
            body,
            ..
        } if (body.height - fs).abs() <= f64::EPSILON * fs * 4.0 => Some(value.height),
        layout::LayoutKind::Row(items) => items
            .iter()
            .filter_map(|item| simple_box_height(item, fs))
            .max_by(f64::total_cmp),
        layout::LayoutKind::Color { body, .. } | layout::LayoutKind::FontStyle { body, .. } => {
            simple_box_height(body, fs)
        }
        layout::LayoutKind::Decoration { body, .. }
        | layout::LayoutKind::Sqrt { body, .. }
        | layout::LayoutKind::Paren { body, .. } => simple_box_height(body, fs),
        layout::LayoutKind::Superscript { base, sup } => {
            simple_box_height(base, fs).or_else(|| simple_box_height(sup, fs))
        }
        layout::LayoutKind::Subscript { base, sub } => {
            simple_box_height(base, fs).or_else(|| simple_box_height(sub, fs))
        }
        layout::LayoutKind::SubSup { base, sub, sup } => simple_box_height(base, fs)
            .or_else(|| simple_box_height(sub, fs))
            .or_else(|| simple_box_height(sup, fs)),
        _ => None,
    }
}

/// BOX 여백을 소비하는 단일 표현식의 합성. 분수·배열·큰 연산자와
/// 다줄의 저장 논리 프레임을 공개 글꼴 자연 높이로 재정의하지 않는다.
fn is_simple_box_expression(value: &layout::LayoutBox) -> bool {
    match &value.kind {
        layout::LayoutKind::Row(items) => items.iter().all(is_simple_box_expression),
        layout::LayoutKind::Color { body, .. }
        | layout::LayoutKind::FontStyle { body, .. }
        | layout::LayoutKind::Decoration { body, .. }
        | layout::LayoutKind::Paren { body, .. } => is_simple_box_expression(body),
        layout::LayoutKind::Sqrt { body, index } => {
            is_simple_box_expression(body) && index.as_deref().is_none_or(is_simple_box_expression)
        }
        layout::LayoutKind::Superscript { base, sup } => {
            is_simple_box_expression(base) && is_simple_box_expression(sup)
        }
        layout::LayoutKind::Subscript { base, sub } => {
            is_simple_box_expression(base) && is_simple_box_expression(sub)
        }
        layout::LayoutKind::SubSup { base, sub, sup } => {
            is_simple_box_expression(base)
                && is_simple_box_expression(sub)
                && is_simple_box_expression(sup)
        }
        layout::LayoutKind::Text(_)
        | layout::LayoutKind::Number(_)
        | layout::LayoutKind::Symbol(_)
        | layout::LayoutKind::MathSymbol(_)
        | layout::LayoutKind::FontGlyph { .. }
        | layout::LayoutKind::HancomGlyphs(_)
        | layout::LayoutKind::Function(_)
        | layout::LayoutKind::Space(_)
        | layout::LayoutKind::Empty => true,
        _ => false,
    }
}

/// 버전이 없는 기존 수식은 한컴에서 HFT 메트릭으로 출력된다.
/// 명시적인 현대 버전과 다른 글꼴은 기존 경로를 유지한다.
pub(crate) fn uses_legacy_hft_metrics(equation: &crate::model::control::Equation) -> bool {
    equation.version_info.trim().is_empty() && equation.font_name.eq_ignore_ascii_case("HYhwpEQ")
}

pub(crate) fn flow_width_hwp(equation: &crate::model::control::Equation) -> u32 {
    flow_metrics_hwp(equation).0
}

fn inline_horizontal_margins(equation: &crate::model::control::Equation) -> (i32, i32) {
    if equation.common.treat_as_char {
        (
            i32::from(equation.common.margin.left),
            i32::from(equation.common.margin.right),
        )
    } else {
        (0, 0)
    }
}

pub(crate) fn inline_advance_width_hwp(equation: &crate::model::control::Equation) -> i32 {
    let (left, right) = inline_horizontal_margins(equation);
    (flow_width_hwp(equation) as i32)
        .saturating_add(left)
        .saturating_add(right)
}

/// The composer reserves this slot including margins. Each painter consumes
/// its content box from those same margins; subsequent text keeps the slot advance.
pub(crate) fn inline_content_box(
    equation: &crate::model::control::Equation,
    slot: super::render_tree::BoundingBox,
    dpi: f64,
) -> super::render_tree::BoundingBox {
    let (left, right) = inline_horizontal_margins(equation);
    let left_px = super::hwpunit_to_px(left, dpi);
    let right_px = super::hwpunit_to_px(right, dpi);
    super::render_tree::BoundingBox::new(
        slot.x + left_px,
        slot.y,
        slot.width - left_px - right_px,
        slot.height,
    )
}

pub(crate) fn flow_height_hwp(equation: &crate::model::control::Equation) -> u32 {
    flow_metrics_hwp(equation).1
}

/// 줄 측정과 실제 인라인 원점이 같은 수식 기준선 거리를 소비한다.
/// 저장 기준선이 없는 입력만 실제 수식 메트릭으로 되돌아간다.
pub(crate) fn inline_baseline_px(
    equation: &crate::model::control::Equation,
    intrinsic: &layout::LayoutBox,
    dpi: f64,
) -> f64 {
    let (_, height, baseline) = flow_metrics_hwp(equation);
    // [hwpx-cowork] 2026-11-25 R4B2: 글자처럼 개체의 기준점 = 높이 × baseLine% 그대로(100 을 넘어도) — 글자처럼 개체 기준점
    // (y = 줄 위 + 줄 기준선 − 개체 기준점). 줄 구성(`flow_occupied_metrics_hwp`)은 이미 이 값으로
    // 줄 기준선을 세우는데 그리기만 `baseline <= height` 일 때로 막혀 자연 수식 기준선으로 물러나, baseLine 120 수식이
    // 285HU 아래에 그려졌다(probe_objects_tacobj ㄹ, 한/글 상자 y = 줄 위 17478 / 엔진 17763).
    if height > 0 && baseline > 0 {
        super::hwpunit_to_px(baseline, dpi)
    } else {
        intrinsic.baseline
            * stored_vertical_scale(
                super::hwpunit_to_px(height as i32, dpi),
                intrinsic.height,
                super::hwpunit_to_px(equation.font_size as i32, dpi),
            )
    }
}

/// 수식 노드가 소비하는 paint 조각. 측정 재생과 실제 paint가 같은 값을 공유한다.
#[derive(Debug, Clone)]
pub(crate) struct PaintParts {
    pub(crate) layout_box: layout::LayoutBox,
    pub(crate) color_str: String,
    pub(crate) svg_content: String,
}

/// 문서 스크립트를 paint 원점까지 배치한 상자와 SVG 조각으로 만든다.
pub(crate) fn paint_parts(equation: &crate::model::control::Equation, dpi: f64) -> PaintParts {
    cache::paint_parts(equation, dpi, compute_paint_parts)
}

fn compute_paint_parts(equation: &crate::model::control::Equation, dpi: f64) -> PaintParts {
    let ast = document_script::parse(equation);
    let layout_box = layout_for_paint(equation, &ast, dpi);
    let color_str = svg_render::eq_color_to_svg(equation.color);
    let svg_content = svg_render::render_equation_svg(
        &layout_box,
        &color_str,
        super::hwpunit_to_px(equation.font_size as i32, dpi),
    );
    PaintParts {
        layout_box,
        color_str,
        svg_content,
    }
}

/// 줄이 소비한 수식 프레임에 공통 paint 원점을 연결한다.
/// DYAD 글자 줄은 이미 배치한 예약 프레임 안의 자연 glyph 원점을 유지한다.
pub(crate) fn layout_for_paint(
    equation: &crate::model::control::Equation,
    ast: &ast::EqNode,
    dpi: f64,
) -> layout::LayoutBox {
    let mut result = layout::EqLayout::for_equation(equation, dpi).layout(ast);
    if declared_frame::retains_unpositioned_host_frame(equation) {
        // 호스트의 기준선은 선언 상자를 배치한다. 상자 안의 자연 표시 원점을
        // 같은 기준선에 다시 맞추면 예약 높이가 큰 수식의 글리프가 내려간다.
        return result;
    }
    let fs = super::hwpunit_to_px(equation.font_size as i32, dpi);
    if uses_legacy_hft_metrics(equation) && layout::legacy_logical_frame(&result, fs).is_some() {
        // HFT 논리 글줄은 layout이 이미 내부 표시 원점을 확정했다.
        // 저장 기준선 비율은 바깥 호스트 상자가 소비하므로 이를 내부 glyph에
        // 다시 적용하면 기준선만 편집해도 같은 수식 프로그램이 이동한다.
        return result;
    }
    let scale = stored_vertical_scale(
        super::hwpunit_to_px(flow_height_hwp(equation) as i32, dpi),
        result.height,
        fs,
    );
    if scale == 1.0
        && equation.font_name.eq_ignore_ascii_case("HYhwpEQ")
        && logical_font_frame::dyad_font_line(&result, fs)
    {
        // bbox는 이미 저장 예약 프레임의 기준선으로 배치됐다. 자연 glyph를
        // 본문 기준선에 다시 맞추면 큰 예약 프레임 안의 위쪽 배치가 사라진다.
        return result;
    }
    result.y = inline_baseline_px(equation, &result, dpi) / scale - result.baseline;
    result
}

/// 측정한 한글 전진폭을 그대로 글자 원점에 적용한다. 글리프 자체 크기는 바꾸지 않는다.
/// CJK가 아닌 문자는 기존 추정 폭을 보존한다.
pub(crate) fn positioned_cjk_text(text: &str, font_size: f64, width: f64) -> Vec<(char, f64)> {
    let count = text
        .chars()
        .filter(|ch| text_has_cjk(&ch.to_string()))
        .count();
    let other_width: f64 = text
        .chars()
        .filter(|ch| !text_has_cjk(&ch.to_string()))
        .map(|ch| layout::estimate_text_width(&ch.to_string(), font_size, false))
        .sum();
    let advance = if count > 0 {
        (width - other_width) / count as f64
    } else {
        0.0
    };
    let mut x = 0.0;
    text.chars()
        .map(|ch| {
            let origin = x;
            x += if text_has_cjk(&ch.to_string()) {
                advance
            } else {
                layout::estimate_text_width(&ch.to_string(), font_size, false)
            };
            (ch, origin)
        })
        .collect()
}

#[cfg(test)]
mod r4b2_reference_point_tests {
    // [hwpx-cowork] 2026-11-25 R4B2: 그리기 기준점 = 줄 구성 기준점(baseLine 이 100 을 넘어도) — 글자처럼 개체 기준점.
    #[test]
    fn paint_baseline_uses_flow_reference_point_above_height() {
        let mut eq = crate::model::control::Equation::default();
        eq.common.treat_as_char = true;
        eq.common.width = 2550;
        eq.common.height = 2306;
        eq.baseline = 120;
        eq.font_size = 1100;
        eq.font_name = "HYhwpEQ".into();
        eq.script = "{a+b} over {c}".into();
        let (_, height, baseline) = super::flow_metrics_hwp(&eq);
        assert!(baseline > height as i32, "baseLine 120 기준점 {baseline} > 높이 {height}");
        let parts = super::paint_parts(&eq, crate::renderer::DEFAULT_DPI);
        let painted = super::inline_baseline_px(&eq, &parts.layout_box, crate::renderer::DEFAULT_DPI);
        let flow = crate::renderer::hwpunit_to_px(baseline, crate::renderer::DEFAULT_DPI);
        assert!((painted - flow).abs() < 1e-9, "그리기 {painted} / 줄 구성 {flow}");
    }
}
